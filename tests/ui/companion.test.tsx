// @vitest-environment happy-dom
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pin } from "../../src/app/pins";
import type { CheckpointSettings, Companion } from "../../src/app/settings";
import type { ID, Priority, RepeatRule } from "../../src/domain/types";
import { LINES } from "../../src/ui/companion/lines";
import { dealer, dueTask, visitTask } from "../../src/ui/companion/rules";
import { PinnedPanel } from "../../src/ui/PinnedTasks";
import { appHarness, type AppHarness } from "../app/harness";
import { click, fakeResizeObserver, fakeTimers, mountApp, mountNode, pointer, settle, text, U1Host } from "./app-helpers";

// The companion on the panel of pinned tasks: the button that chooses it, and its visit.

class CompanionHost extends U1Host {
	redraw: () => void = () => undefined;
	override async savePins(pins: CheckpointSettings["pinnedTasks"]) {
		await super.savePins(pins);
		this.redraw();
	}
	override async saveCompanion(companion: CheckpointSettings["companion"]) {
		await super.saveCompanion(companion);
		this.redraw();
	}
}

async function mount() {
	const m = await mountApp({}, { host: (h: AppHarness) => new CompanionHost(h) });
	const node = () => <PinnedPanel host={m.host} onOpenTask={() => undefined} />;
	const panel = mountNode(node());
	m.host.redraw = () => render(node(), panel);
	await settle();
	return { ...m, panel };
}

type Mounted = Awaited<ReturnType<typeof mount>>;

const button = (m: Pick<Mounted, "panel">) => m.panel.querySelector<HTMLButtonElement>('button[aria-label="Companion"]')!;
const options = (m: Pick<Mounted, "panel">) => [...m.panel.querySelectorAll<HTMLElement>('[role="option"]')];
const option = (m: Pick<Mounted, "panel">, label: string) => options(m).find((o) => text(o) === label)!;

describe("the companion button", () => {
	it("is in the header with no pins, and opens a card that ticks the chosen one", async () => {
		const m = await mount();
		expect(button(m).closest(".cp-pins-head")).not.toBeNull();
		expect(button(m).querySelector(".cp-icon")?.getAttribute("data-icon")).toBe("smile");
		await click(button(m));
		expect(options(m).map((o) => [text(o), o.getAttribute("aria-selected")])).toEqual([
			["Stub", "true"],
			["Acorn", "false"],
			["Drop", "false"],
			["Newt", "false"],
			["None", "false"],
		]);
		expect(options(m).map((o) => o.querySelectorAll("svg.cp-art").length)).toEqual([1, 1, 1, 1, 0]);
	});

	it("saves a pick and closes the card", async () => {
		const m = await mount();
		await click(button(m));
		await click(option(m, "Newt"));
		expect(m.host.companion).toBe("newt");
		expect(options(m)).toEqual([]);
		await click(button(m));
		expect(option(m, "Newt").getAttribute("aria-selected")).toBe("true");
	});

	it("shows the error of a save that failed", async () => {
		const m = await mount();
		m.host.saveCompanion = async () => {
			throw new Error("The disk is full.");
		};
		await click(button(m));
		await click(option(m, "Drop"));
		expect(m.host.messages).toEqual(["The disk is full."]);
	});
});

const ranked = (priorities: Priority[]) => priorities.map((priority, i) => ({ id: String(i), priority }));

describe("who a visit goes to", () => {
	it.each<[string, Priority[], number, string | undefined]>([
		["the highest priority", [3, 1, 2], 0, "1"],
		["a random one of several with it", [2, 0, 2], 0.9, "2"],
		["low before none", [0, 3], 0, "1"],
		["anyone when none has a priority", [0, 0, 0], 0.5, "1"],
		["nobody without a task", [], 0, undefined],
	])("is %s", (_, priorities, random, id) => {
		expect(visitTask(ranked(priorities), () => random)?.id).toBe(id);
	});
});

const HOUR = 3_600_000;
const NOW = Date.parse("2026-10-01T12:00:00.000Z");
const pinnedAgo = (ms: number, id = "0"): Pin => ({ id, at: new Date(NOW - ms).toISOString() });

describe("a visit by itself", () => {
	it.each<[string, Priority[], number[], number | undefined, string | undefined]>([
		["is due for a task pinned two hours ago", [0], [2 * HOUR], undefined, "0"],
		["is not due a minute before that", [0], [2 * HOUR - 60_000], undefined, undefined],
		["waits while the last one is not an hour old", [0], [3 * HOUR], HOUR - 60_000, undefined],
		["comes again an hour after the last one", [0], [3 * HOUR], HOUR, "0"],
		["goes only to a task pinned long enough, whatever its priority", [1, 0], [HOUR, 3 * HOUR], undefined, "1"],
	])("%s", (_, priorities, ages, lastAgo, id) => {
		const pins = ages.map((ago, i) => pinnedAgo(ago, String(i)));
		const last = lastAgo === undefined ? undefined : NOW - lastAgo;
		expect(dueTask(ranked(priorities), pins, NOW, last, () => 0)?.id).toBe(id);
	});
});

describe("the lines", () => {
	it("are each said once before any is said again", () => {
		const deal = dealer(["a", "b", "c"], () => 0.7);
		const said = Array.from({ length: 6 }, deal);
		expect([said.slice(0, 3).sort(), said.slice(3).sort()]).toEqual([["a", "b", "c"], ["a", "b", "c"]]);
	});
});

// The visit, in the real panel on fake timers. Rectangles are made up: a 300 by 600 panel, a row every 40 px, and the
// checkbox of row `i` at 40, 60 + 40 * i, so it sits on the first one at translate(34px, 32px). With Math.random at 0
// it sits down after 6.2 seconds, says hello a second later and its next line 25 seconds after that.

const SIT_MS = 6200;
const ON_ROW = (i: number) => `translate(34px, ${32 + 40 * i}px)`;

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;

let panelShown = true;
let reducedMotion = false;
/** How far the rows have moved down since the visit began. */
let rowsMoved = 0;
/** Where a running animation has the companion, when that is not where its step ends. */
let drawnAt: [left: number, top: number] | null = null;

beforeEach(() => {
	panelShown = true;
	reducedMotion = false;
	rowsMoved = 0;
	drawnAt = null;
	vi.spyOn(Math, "random").mockReturnValue(0);
	Element.prototype.animate = (() => ({ cancel: () => undefined })) as unknown as Element["animate"];
	vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: reducedMotion && query.includes("reduce") }) as MediaQueryList);
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
		if (this.matches(".cp-pins")) return panelShown ? rect(0, 0, 300, 600) : rect(0, 0, 0, 0);
		if (this.matches(".cp-companion-layer")) return rect(0, 0, 300, 600);
		if (this.matches(".cp-companion-bubble")) return rect(67, 35, 140, 22);
		if (this.matches(".cp-companion")) {
			const at = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec((this as HTMLElement).style.transform)!;
			return rect(...(drawnAt ?? [Number(at[1]), Number(at[2])]), 28, 28);
		}
		const row = this.closest(".cp-task-row");
		if (this.matches(".cp-task-checkbox") && row) return rect(40, 60 + rowsMoved + 40 * [...document.querySelectorAll(".cp-pins .cp-task-row")].indexOf(row), 16, 16);
		return rect(0, 0, 0, 0);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

const DAILY: RepeatRule = { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null };

async function stage(tasks: [title: string, priority?: Priority][] = [["One"]], { who = "stub", pinnedFor = 0, repeats = false }: { who?: Companion; pinnedFor?: number; repeats?: boolean } = {}) {
	const h = await appHarness();
	const host = new CompanionHost(h);
	host.companion = who;
	for (const [title, priority] of tasks) {
		const { task } = await h.app.tasks.create({ title, priority, repeat: repeats ? { rule: DAILY } : null });
		host.pins = [...host.pins, { id: task.id, at: new Date(h.clock.now().getTime() - pinnedFor).toISOString() }];
	}
	fakeTimers();
	let shown: CompanionHost | null = host;
	const node = () => <PinnedPanel host={shown} onOpenTask={() => undefined} />;
	const panel = mountNode(node());
	const draw = () => render(node(), panel);
	host.redraw = draw;
	await settle();
	// The listeners the visit has on the panel.
	const pins = panel.querySelector<HTMLElement>(".cp-pins")!;
	const listening = new Set<unknown>();
	const add = pins.addEventListener.bind(pins);
	const remove = pins.removeEventListener.bind(pins);
	pins.addEventListener = (type: string, listener: EventListenerOrEventListenerObject) => {
		if (type.startsWith("pointer")) listening.add(listener);
		add(type, listener);
	};
	pins.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject) => {
		listening.delete(listener);
		remove(type, listener);
	};
	Object.defineProperty(pins, "clientHeight", { get: () => 600 });
	Object.defineProperty(pins, "scrollHeight", { get: () => 600 });
	const closeDatabase = async () => {
		shown = null;
		draw();
		await settle();
	};
	return { h, host, panel, pins, listening, closeDatabase, idle: vi.getTimerCount() };
}

type Stage = Awaited<ReturnType<typeof stage>>;

const pass = async (ms: number) => {
	await vi.advanceTimersByTimeAsync(ms);
	await settle();
};
const actor = (s: Stage) => s.panel.querySelector<HTMLElement>(".cp-companion");
const pose = (s: Stage) => actor(s)?.querySelector("svg")?.getAttribute("class")?.split(" is-")[1];
const spot = (s: Stage) => actor(s)!.style.transform;
const said = (s: Stage) => s.panel.querySelector(".cp-companion-bubble")?.textContent ?? null;
const layerContent = (s: Stage) => s.panel.querySelector(".cp-companion-layer")?.childElementCount ?? 0;
const checkbox = (s: Stage, title: string) =>
	[...s.panel.querySelectorAll(".cp-task-row")].find((row) => text(row.querySelector(".cp-task-title")).endsWith(title))!.querySelector<HTMLElement>(".cp-task-checkbox")!;

async function choose(s: Stage, label: string) {
	await click(button(s));
	await click(option(s, label));
}

/** Picks the one already chosen and waits until it sits. */
async function visit(s: Stage, label = "Stub") {
	await choose(s, label);
	await pass(SIT_MS);
}

async function move(s: Stage, x: number, y: number) {
	s.pins.dispatchEvent(pointer("pointermove", x, y));
	await settle();
}

/** Nothing of the visit is left: no drawing, listener or timer of its own. */
function expectGone(s: Stage, timers = s.idle) {
	expect([layerContent(s), s.listening.size, vi.getTimerCount()]).toEqual([0, 0, timers]);
}

describe("a visit from a pick", () => {
	it.each(["Stub", "Acorn", "Drop", "Newt"])("brings %s onto the checkbox of the task", async (label) => {
		const s = await stage();
		await choose(s, label);
		expect([pose(s), actor(s)!.classList.contains(`is-${label.toLowerCase()}`)]).toEqual(["peek", true]);
		await pass(SIT_MS);
		expect([pose(s), spot(s)]).toEqual(["sit", ON_ROW(0)]);
	});

	it("goes to the highest priority and follows its row when one above it leaves", async () => {
		const s = await stage([["One"], ["Two", 1]]);
		await visit(s);
		expect(spot(s)).toBe(ON_ROW(1));
		await s.host.savePins([s.host.pins[1]!]);
		await settle();
		expect(spot(s)).toBe(ON_ROW(0));
	});

	it("does not come with no pinned task", async () => {
		const s = await stage([]);
		await choose(s, "Newt");
		expectGone(s);
	});

	it("is hidden from assistive tools", async () => {
		const s = await stage();
		await visit(s);
		expect(actor(s)!.closest('[aria-hidden="true"]')).not.toBeNull();
	});

	it("says hello, then a line now and then, says goodbye and is gone after five minutes", async () => {
		const s = await stage();
		await visit(s);
		expect(said(s)).toBeNull();
		await pass(1000);
		expect([said(s), pose(s)]).toEqual([LINES.hello[0], "talk"]);
		await pass(5000);
		expect([said(s), pose(s)]).toEqual([null, "sit"]);
		await pass(20_000);
		expect(said(s)).toBe(LINES.stay[0]);
		await pass(295_000 - 26_000);
		expect(said(s)).toBe(LINES.goodbye[0]);
		await pass(15_000);
		expectGone(s);
	});

	it.each<[string, Priority, string]>([
		["has the line for an important task at high priority", 1, LINES.important],
		["does not call another task important", 2, LINES.stay.at(-1)!],
	])("%s", async (_, priority, line) => {
		vi.mocked(Math.random).mockReturnValue(0.999);
		const s = await stage([["One", priority]]);
		await visit(s);
		await pass(1000 + 50_000);
		expect(said(s)).toBe(line);
	});
});

describe("how a visit ends", () => {
	const phases: [string, number][] = [
		["climbing", 2000],
		["sitting", SIT_MS + 1500],
	];

	it.each(phases)("jumps for joy when its task is completed while it is %s, and leaves", async (_, ms) => {
		const s = await stage();
		await choose(s, "Stub");
		await pass(ms);
		await click(checkbox(s, "One"));
		expect([said(s), pose(s)]).toEqual([LINES.done, "happy"]);
		await pass(8000);
		expectGone(s);
	});

	it.each(phases)("#385: jumps for joy when the date of its repeating task is completed while it is %s, and leaves", async (_, ms) => {
		const s = await stage([["One"]], { repeats: true });
		await choose(s, "Stub");
		await pass(ms);
		await click(checkbox(s, "One"));
		expect([said(s), pose(s)]).toEqual([LINES.done, "happy"]);
		await pass(8000);
		expectGone(s);
	});

	const taskId = (s: Stage): ID => s.host.pins[0]!.id;
	/** Moves the date the task is on, and every later one with it. */
	const moveFrom = (s: Stage, ruleDate: string, date: string) => s.h.app.tasks.update(taskId(s), { scheduled: { kind: "date", date }, occurrence: { date: ruleDate, scope: "later" } });
	const complete = async (s: Stage) => {
		await s.h.app.tasks.complete(taskId(s));
		s.h.clock.advance(60_000);
	};

	it.each<[string, (s: Stage) => Promise<unknown>, (s: Stage) => Promise<unknown>]>([
		["its date is skipped", async () => undefined, (s) => s.h.app.tasks.recurrence.skip(taskId(s))],
		["its date alone is moved", async () => undefined, (s) => s.h.app.tasks.update(taskId(s), { scheduled: { kind: "date", date: "2026-10-05" } })],
		["its date is moved with every later one", async () => undefined, (s) => moveFrom(s, "2026-10-01", "2026-10-05")],
		["a completion is undone", complete, (s) => s.h.app.store.undo()],
		["a skip is undone", (s) => s.h.app.tasks.recurrence.skip(taskId(s)), (s) => s.h.app.store.undo()],
		[
			"it leaves a date that was completed before the visit",
			async (s) => {
				await complete(s);
				// Back to the date that was done.
				await moveFrom(s, "2026-10-02", "2026-10-01");
			},
			(s) => moveFrom(s, "2026-10-01", "2026-10-05"),
		],
	])("stays and does not say done when %s", async (_, before, act) => {
		const s = await stage([["One"]], { repeats: true });
		await before(s);
		await visit(s);
		await act(s);
		await settle();
		expect([said(s), pose(s)]).toEqual([null, "sit"]);
	});

	it.each(phases)("leaves when its task is unpinned while it is %s", async (_, ms) => {
		const s = await stage();
		await choose(s, "Stub");
		await pass(ms);
		await s.host.savePins([]);
		await settle();
		expect([said(s), pose(s)]).toEqual([null, "climb1"]);
		await pass(8000);
		expectGone(s);
	});

	it.each(phases)("leaves when None is picked while it is %s", async (_, ms) => {
		const s = await stage();
		await choose(s, "Stub");
		await pass(ms);
		await choose(s, "None");
		await pass(8000);
		expectGone(s, s.idle - 1);
	});

	it.each(phases)("is gone at once when the database closes while it is %s", async (_, ms) => {
		const s = await stage();
		await choose(s, "Stub");
		await pass(ms);
		await s.closeDatabase();
		expect([actor(s), s.listening.size, vi.getTimerCount()]).toEqual([null, 0, 0]);
	});

	it.each([
		["Stub", ".cp-companion-fx", 700],
		["Acorn", ".cp-companion .is-bare", 700],
		["Drop", ".cp-companion-fx", 700],
		["Newt", ".cp-companion .is-climb1", 950],
	])("knocks %s off when the pointer touches it", async (label, landed, ms) => {
		const s = await stage();
		await visit(s, label);
		await move(s, 50, 46);
		expect([pose(s), said(s)]).toEqual(["tumble", null]);
		await pass(ms);
		expect(s.panel.querySelector(landed)).not.toBeNull();
		await pass(3000);
		expectGone(s);
	});

	it("knocks it off where it is drawn, in the middle of a step too, and the fall starts there", async () => {
		const s = await stage();
		await visit(s);
		drawnAt = [100, 200];
		await move(s, 110, 214);
		// Down to the bottom edge, 50 px away from the side the pointer came from.
		expect([pose(s), spot(s)]).toEqual(["tumble", "translate(150px, 572px)"]);
	});

	it("knocks it off while it climbs too", async () => {
		const s = await stage();
		await choose(s, "Stub");
		await pass(300);
		await move(s, 15, 586);
		expect(pose(s)).toBe("tumble");
		await pass(3000);
		expectGone(s);
	});
});

describe("a seated companion", () => {
	it("is put back on its checkbox when the panel is resized", async () => {
		const observers = fakeResizeObserver();
		const s = await stage();
		await visit(s);
		rowsMoved = 20;
		observers.resize(s.pins);
		expect(spot(s)).toBe(ON_ROW(0.5));
	});
});

describe("the pointer near a seated companion", () => {
	it.each<[string, number, number]>([
		["close by", 75, 46],
		["on the checkbox under it", 48, 68],
		["over its bubble", 150, 45],
	])("stops its line and keeps it there when %s", async (_, x, y) => {
		const s = await stage();
		await visit(s);
		await pass(1000);
		await move(s, x, y);
		expect([said(s), pose(s), spot(s)]).toEqual([null, "sit", ON_ROW(0)]);
		await move(s, 290, 590);
		await pass(1100);
		expect(said(s)).toBeNull();
		await pass(24_000);
		expect(said(s)).toBe(LINES.stay[0]);
	});

	it("says nothing while the pointer stays", async () => {
		const s = await stage();
		await visit(s);
		await move(s, 75, 46);
		await pass(1000);
		expect(said(s)).toBeNull();
	});

	it("goes on when the pointer leaves the panel", async () => {
		const s = await stage();
		await visit(s);
		await move(s, 75, 46);
		s.pins.dispatchEvent(pointer("pointerleave", 400, 46));
		await pass(26_000);
		expect(said(s)).toBe(LINES.stay[0]);
	});

	it("leaves a click on the checkbox to the task", async () => {
		const s = await stage();
		await visit(s);
		await move(s, 48, 68);
		await click(checkbox(s, "One"));
		expect([...s.h.app.store.state.tasks.values()].map((task) => task.status)).toEqual(["completed"]);
		expect(said(s)).toBe(LINES.done);
	});
});

describe("when it comes by itself", () => {
	const LONG = { pinnedFor: 2 * HOUR };

	it("visits a task pinned long enough, and again only an hour later", async () => {
		const s = await stage([["One"]], LONG);
		expect(actor(s)).toBeNull();
		await pass(60_000);
		await pass(SIT_MS);
		expect(pose(s)).toBe("sit");
		const pins = s.host.pins;
		await s.host.savePins([]);
		await settle();
		await pass(8000);
		await s.host.savePins(pins);
		await settle();
		s.h.clock.advance(HOUR - 60_000);
		await pass(60_000);
		expect(actor(s)).toBeNull();
		s.h.clock.advance(60_000);
		await pass(60_000);
		expect(actor(s)).not.toBeNull();
	});

	it.each<[string, () => () => void]>([
		[
			"panel is not shown",
			() => {
				panelShown = false;
				return () => (panelShown = true);
			},
		],
		[
			"window is hidden",
			() => {
				const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
				return () => hidden.mockReturnValue(false);
			},
		],
	])("does not come while the %s", async (_, hide) => {
		const s = await stage([["One"]], LONG);
		const show = hide();
		await pass(5 * 60_000);
		expect(actor(s)).toBeNull();
		show();
		await pass(60_000);
		expect(actor(s)).not.toBeNull();
	});

	it("does not come while None is chosen", async () => {
		const s = await stage([["One"]], { ...LONG, who: "none" });
		await pass(5 * 60_000);
		expect(actor(s)).toBeNull();
	});
});

describe("with animations off", () => {
	it("fades in seated, talks, and fades out when touched", async () => {
		reducedMotion = true;
		const s = await stage();
		await choose(s, "Stub");
		expect([pose(s), spot(s)]).toEqual(["sit", ON_ROW(0)]);
		await pass(1300);
		expect(said(s)).toBe(LINES.hello[0]);
		await move(s, 50, 46);
		expect([said(s), spot(s)]).toEqual([null, ON_ROW(0)]);
		await pass(300);
		expectGone(s);
	});
});
