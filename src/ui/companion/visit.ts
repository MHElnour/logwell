import { type ComponentChild, h, render } from "preact";
import { clamp } from "../../domain/text";
import type { ID } from "../../domain/types";
import { CompanionArt, type Character, type Pose } from "./art";
import { LooseLeaf, Splash } from "./art/fx";
import { LINES } from "./lines";
import { CLIMB, FIDGETS, type Motion, WAVE } from "./motion";
import { dealer, oneOf } from "./rules";

// One visit of the companion to a pinned task, drawn in a layer over the panel's list. Every act (the climb, the stay,
// the joy, the fall, the way down) runs under one abort signal, and the next act stops the one before.

const STAY_MS = 5 * 60_000;
const LINE_MS = 5000;
/** Where it climbs: the far left, in front of the checkboxes. */
const LANE = 15;

/** Places its feet at a point. */
const move = (x: number, y: number, extra = "") => `translate(${x - 14}px, ${y - 28}px) ${extra}`.trim();
/** Turns it around its own middle, not around its feet. */
const spin = (deg: number) => `translate(0px, -14px) rotate(${deg}deg) translate(0px, 14px)`;
const frames = (...transforms: string[]): Keyframe[] => transforms.map((transform) => ({ transform }));
const between = (lo: number, hi: number) => Math.round(lo + Math.random() * (hi - lo));
const within = (x: number, y: number, box: { left: number; top: number; right: number; bottom: number }) =>
	x >= box.left - 2 && x <= box.right + 2 && y >= box.top - 2 && y <= box.bottom + 2;

export class Visit {
	/** The running act. The next one aborts it, and with it what it set going. */
	private act = new AbortController();
	private readonly win: Window;
	private readonly panel: HTMLElement;
	private readonly actor: HTMLElement;
	private readonly still: boolean;
	/** Set once it is on its way out: what happens to its task no longer counts. */
	private over = false;
	private seated = false;
	private near = false;
	private relax: number | undefined;
	/** Where its feet are, in the layer. */
	private x = 0;
	private y = 0;
	/** Its task's checkbox, in the layer. */
	private box = { left: 0, top: 0, right: 0, bottom: 0 };

	constructor(
		private readonly layer: HTMLElement,
		readonly who: Character,
		readonly task: ID,
		private readonly important: boolean,
	) {
		this.win = layer.ownerDocument.defaultView!;
		this.panel = layer.parentElement!;
		this.still = this.win.matchMedia("(prefers-reduced-motion: reduce)").matches;
		this.actor = layer.createDiv({ cls: `cp-companion is-${who}` });
		this.panel.addEventListener("pointermove", this.onMove);
		this.panel.addEventListener("pointerleave", this.relaxSoon);
		void this.arrive();
	}

	/** Removes it at once, with everything it set going. */
	end(): void {
		this.over = true;
		this.begin();
		this.deafen();
		render(null, this.actor);
		this.actor.remove();
		this.layer.style.removeProperty("height");
	}

	/** Sends it away, down the way it came. */
	leave(wave = false): void {
		if (this.over) return;
		this.over = true;
		void this.climbDown(wave);
	}

	/** Its task was completed. */
	async happy(): Promise<void> {
		if (this.over) return;
		this.over = true;
		this.deafen();
		this.begin();
		this.pose("happy");
		this.say(LINES.done);
		if (!this.still) this.play(this.actor, frames(move(this.x, this.y), move(this.x, this.y - 14), move(this.x, this.y)), 450);
		await this.wait(1500);
		void this.climbDown(false);
	}

	/** Puts it back on its checkbox, when that has moved. */
	settle(): void {
		if (!this.seated) return;
		const { x, y } = this.measure();
		if (x === this.x && y === this.y) return;
		this.bubble?.remove();
		this.place(x, y);
	}

	/** The line it is saying, if any. */
	private get bubble(): HTMLElement | null {
		return this.layer.querySelector<HTMLElement>(".cp-companion-bubble");
	}

	private begin(): void {
		this.act.abort();
		this.act = new AbortController();
		this.win.clearTimeout(this.relax);
		this.relax = undefined;
		this.near = this.seated = false;
	}

	private onStop(run: () => void): void {
		this.act.signal.addEventListener("abort", run, { once: true });
	}

	/** Resolves after `ms`, and never once the act is over, so what waits on it does not go on. */
	private wait(ms: number): Promise<void> {
		return new Promise((done) => {
			const timer = this.win.setTimeout(done, ms);
			this.onStop(() => this.win.clearTimeout(timer));
		});
	}

	private play(el: Element | null, keyframes: Keyframe[], duration: number, options?: KeyframeAnimationOptions): void {
		if (el === null) return;
		const animation = el.animate(keyframes, { duration, ...options });
		this.onStop(() => animation.cancel());
	}

	/** An element of the layer that goes with the act. */
	private make(cls: string): HTMLElement {
		const el = this.layer.createDiv({ cls });
		this.onStop(() => el.remove());
		return el;
	}

	private deafen(): void {
		this.panel.removeEventListener("pointermove", this.onMove);
		this.panel.removeEventListener("pointerleave", this.relaxSoon);
	}

	/** Reads where the checkbox is now, with the layer made as tall as the list. */
	private measure() {
		this.layer.style.removeProperty("height");
		this.layer.style.height = `${this.panel.scrollHeight}px`;
		const origin = this.layer.getBoundingClientRect();
		const box = this.panel.querySelector(`[data-task-id="${this.task}"] .cp-task-checkbox`)?.getBoundingClientRect();
		if (box) this.box = { left: box.left - origin.left, top: box.top - origin.top, right: box.right - origin.left, bottom: box.bottom - origin.top };
		return { x: (this.box.left + this.box.right) / 2, y: this.box.top, floor: this.panel.scrollTop + this.panel.clientHeight, width: origin.width };
	}

	private pose(pose: Pose): void {
		render(h(CompanionArt, { who: this.who, pose }), this.actor);
	}

	private parts({ ms, parts }: Motion): void {
		for (const [selector, transforms] of Object.entries(parts)) this.play(this.actor.querySelector(selector), frames(...transforms), ms, { easing: "ease-in-out" });
	}

	private place(x: number, y: number): void {
		this.x = x;
		this.y = y;
		this.actor.style.transform = move(x, y);
	}

	/** Moves its feet to a point, squashed and lifted in the middle of the way. */
	private async go(x: number, y: number, ms: number, squash = "", lift = 0): Promise<void> {
		const midway = move((this.x + x) / 2, (this.y + y) / 2 - lift, squash);
		this.play(this.actor, frames(move(this.x, this.y), midway, move(x, y)), ms, { easing: "ease-in-out" });
		this.place(x, y);
		await this.wait(ms);
	}

	private fade(from: number, to: number): Promise<void> {
		this.play(this.actor, [{ opacity: from }, { opacity: to }], 240, { fill: "forwards" });
		return this.wait(240);
	}

	private async fadeAway(): Promise<void> {
		await this.fade(1, 0);
		this.end();
	}

	/** Peeks over the bottom edge, climbs the lane and hops onto the checkbox. */
	private async arrive(): Promise<void> {
		this.begin();
		const to = this.measure();
		if (this.still) {
			this.pose("sit");
			this.place(to.x, to.y);
			await this.fade(0, 1);
		} else {
			this.pose("peek");
			this.place(LANE, to.floor + 26);
			await this.go(LANE, to.floor, 300);
			await this.wait(500);
			const [reach, pace] = CLIMB[this.who];
			const top = Math.min(to.floor, to.y + 18);
			const steps = Math.max(1, Math.round((to.floor - top) / reach));
			for (let i = 1; i <= steps; i++) {
				this.pose(i % 2 ? "climb1" : "climb2");
				const y = to.floor - ((to.floor - top) * i) / steps;
				await this.go(LANE, y, Math.min(pace, 4800 / steps), `rotate(${i % 2 ? -4 : 4}deg) scale(0.95, 1.06)`);
			}
			await this.go(to.x, to.y, 320, "scale(0.94, 1.09)", 20);
			this.pose("sit");
			this.play(this.actor, frames(move(to.x, to.y, "scale(1.16, 0.84)"), move(to.x, to.y)), 260);
			await this.wait(260);
		}
		void this.stay();
	}

	/** Sits for five minutes: a line now and then, small movements in between, then goodbye. */
	private async stay(): Promise<void> {
		this.begin();
		this.seated = true;
		this.settle();
		const deal = dealer(this.important ? [...LINES.stay, LINES.important] : LINES.stay);
		const end = STAY_MS - LINE_MS;
		let at = 0;
		let line = 1000;
		let next = () => oneOf(LINES.hello)!;
		for (;;) {
			const stop = Math.min(line, end);
			const gap = between(6000, 14_000);
			if (at + gap < stop) {
				at += gap;
				await this.wait(gap);
				if (!this.still && !this.near && !this.layer.ownerDocument.hidden) this.parts(oneOf(FIDGETS[this.who])!);
				continue;
			}
			await this.wait(stop - at);
			if (stop === end) break;
			await this.talk(next());
			next = deal;
			at = line + LINE_MS;
			line += between(25_000, 50_000);
		}
		await this.talk(oneOf(LINES.goodbye)!);
		this.leave(true);
	}

	/** A line, unless the pointer is near or the window is hidden: its time passes all the same. */
	private async talk(text: string): Promise<void> {
		if (this.near || this.layer.ownerDocument.hidden) return this.wait(LINE_MS);
		const bubble = this.say(text);
		this.pose("talk");
		await this.wait(LINE_MS);
		bubble.remove();
		this.pose("sit");
	}

	/** A bubble beside its head, never wider than what is left of the panel. */
	private say(text: string): HTMLElement {
		const bubble = this.make("cp-companion-bubble");
		bubble.createSpan({ text });
		const left = this.x + 19;
		bubble.style.left = `${left}px`;
		bubble.style.top = `${Math.max(0, this.y - 25)}px`;
		bubble.style.maxWidth = `calc(100% - ${left + 6}px)`;
		return bubble;
	}

	private readonly onMove = (e: MouseEvent): void => {
		const origin = this.layer.getBoundingClientRect();
		const onBox = within(e.clientX - origin.left, e.clientY - origin.top, this.box);
		// Where its body is drawn now, also in the middle of a step.
		const body = this.actor.getBoundingClientRect();
		const dx = e.clientX - (body.left + body.right) / 2;
		const dy = e.clientY - (body.top + body.bottom) / 2;
		// The checkbox under it is for the task: the pointer there only counts as near.
		if (!onBox && Math.abs(dx) <= 13 && Math.abs(dy) <= 13) {
			const feet = { x: (body.left + body.right) / 2 - origin.left, y: body.bottom - origin.top };
			return void this.knock(dx < 0 ? 1 : -1, feet);
		}
		if (!this.seated) return;
		const bubble = this.bubble;
		const onBubble = bubble !== null && within(e.clientX, e.clientY, bubble.getBoundingClientRect());
		if (onBox || onBubble || Math.hypot(dx, dy) <= 36) this.look(dx, dy);
		else this.relaxSoon();
	};

	/** Stops talking and looks at the pointer with wide eyes. */
	private look(dx: number, dy: number): void {
		this.win.clearTimeout(this.relax);
		this.relax = undefined;
		this.near = true;
		this.bubble?.remove();
		this.pose("sit");
		if (!this.still) this.eyes(`translate(${clamp(dx * 0.06, -2, 2)}px, ${clamp(dy * 0.06, -2, 2)}px) scale(1.18)`);
	}

	private eyes(transform: string): void {
		const eyes = this.actor.querySelector<SVGElement>(".c-eyes");
		if (eyes) eyes.style.transform = transform;
	}

	private readonly relaxSoon = (): void => {
		if (!this.near || this.relax !== undefined) return;
		this.relax = this.win.setTimeout(() => {
			this.near = false;
			this.relax = undefined;
			this.eyes("");
		}, 1000);
	};

	/** Falls to the bottom edge, away from the side the pointer came from. */
	private async knock(away: 1 | -1, from: { x: number; y: number }): Promise<void> {
		this.over = true;
		this.deafen();
		this.begin();
		if (this.still) return this.fadeAway();
		const { floor, width } = this.measure();
		const land = clamp(from.x + away * 50, LANE, width - 18);
		const fall = 520 + Math.max(0, floor - from.y) / 4;
		this.pose("tumble");
		const arc = { transform: move((from.x + land) / 2, from.y - 34, spin(180 * away)), offset: 0.35 };
		this.play(this.actor, [{ transform: move(from.x, from.y) }, arc, { transform: move(land, floor, spin(360 * away)) }], fall, { easing: "ease-in" });
		this.place(land, floor);
		await this.wait(fall);
		if (this.who === "drop") {
			// Bursts where it lands.
			render(null, this.actor);
			this.effect(h(Splash, null), land - 30, floor - 30, 480, "scale(0.4, 0.2)", "scale(1.1, 1.05)", "scale(1.5, 0.5)");
			await this.wait(480);
		} else if (this.who === "newt") {
			// Lands flat on all fours and runs out.
			this.pose("sit");
			this.play(this.actor, frames(move(land, floor, "scale(1.3, 0.66)"), move(land, floor)), 240);
			await this.wait(240);
			await this.descend(land, floor, 12, 115);
		} else {
			// One bounce, while its leaf comes loose and sails down.
			this.pose("bare");
			this.effect(h(LooseLeaf, null), land - 8, floor - 28, 760, "", "translate(15px, -4px) rotate(28deg)", "translate(-2px, 10px) rotate(-25deg)", "translate(6px, 20px)");
			this.play(this.actor, frames(move(land, floor, "scale(1.25, 0.72)"), move(land, floor - 14, "scale(0.92, 1.08)"), move(land, floor)), 310);
			await this.wait(460);
			await this.fade(1, 0);
		}
		this.end();
	}

	/** Draws what comes off it at a point, and takes it through the transforms, fading as it ends. */
	private effect(drawing: ComponentChild, x: number, y: number, duration: number, ...transforms: string[]): void {
		const el = this.make("cp-companion-fx");
		render(drawing, el);
		const keyframes = frames(...transforms.map((transform) => `translate(${x}px, ${y}px) ${transform}`));
		keyframes[keyframes.length - 1]!.opacity = 0;
		this.play(el, keyframes, duration, { fill: "forwards" });
	}

	/** Down in hops to below the bottom edge. */
	private async descend(x: number, floor: number, reach: number, ms: number): Promise<void> {
		const from = this.y;
		const out = floor + 34;
		const hops = Math.max(1, Math.round((out - from) / reach));
		for (let i = 1; i <= hops; i++) {
			this.pose(i % 2 ? "climb1" : "climb2");
			await this.go(x, from + ((out - from) * i) / hops, ms);
		}
	}

	/** Down the way it came and out, faster than it climbed. */
	private async climbDown(wave: boolean): Promise<void> {
		this.begin();
		if (this.still) return this.fadeAway();
		if (wave) {
			this.pose("leave");
			this.parts(WAVE);
			await this.wait(680);
		}
		await this.descend(LANE, this.measure().floor, 48, 200);
		this.end();
	}
}
