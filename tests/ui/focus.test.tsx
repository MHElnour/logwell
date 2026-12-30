// @vitest-environment happy-dom
import { render } from "preact";
import { describe, expect, it, vi } from "vitest";
import * as focusDomain from "../../src/domain/focus";
import type { FocusSetConfig } from "../../src/domain/focus";
import type { FocusSession } from "../../src/domain/types";
import { useFocus } from "../../src/ui/hooks";
import { type AppMount, U1Host, click, fakePopoverLayout, fakeResizeObserver, flushEffects, labelledBy, menuItem, mountApp, mountNode, pickerField, pickerRow, pickerTexts, pressFocused, pressKey, pressPlain, q, settle, unmountAll } from "./app-helpers";
import type { MenuSpec } from "../../src/ui/host";
import { type AppHarness, appHarness, makeReadOnly } from "../app/harness";
import { SetLine, stepFor } from "../../src/ui/focus/Controls";
import { FocusHost, type FocusHostUi } from "../../src/obsidian/focusHost";

describe("Focus page", () => {
	// The Focus page, the focus chip, the details total and the entry points.
	// The clock is the harness FakeClock (2026-10-01T10:00Z; Europe/Berlin
	// shows 12:00); the host's per-second tick is done by hand.

	const cfg = (rounds = 1, focusSec = 60): FocusSetConfig => ({ rounds, focusSec, breakSec: 60, longBreakSec: 60 });

	async function openFocus(m: AppMount): Promise<HTMLElement> {
		await click(m.root.querySelector('.cp-mode-bar [aria-label="Focus"]'));
		return m.root.querySelector<HTMLElement>(".cp-focus")!;
	}

	async function tickFor(m: Pick<AppMount, "h">, seconds: number): Promise<void> {
		for (let i = 0; i < seconds; i++) {
			m.h.clock.advance(1000);
			await m.h.app.focus.tick();
		}
		await settle();
	}

	/** Opens every collapsed set of the record. */
	async function openSets(page: HTMLElement): Promise<void> {
		for (const head of page.querySelectorAll('.cp-focus-set-head[aria-expanded="false"]')) await click(head);
	}

	const buttons = (el: ParentNode) => [...el.querySelectorAll<HTMLButtonElement>("button")];
	const buttonByText = (el: ParentNode, text: string) => buttons(el).find((b) => b.textContent?.trim() === text);
	async function pressButton(el: ParentNode, text: string): Promise<void> {
		const b = buttonByText(el, text);
		if (b === undefined) throw new Error(`no button "${text}"`);
		await click(b);
	}
	/** A stepper button by its aria-label ("Increase rounds"); these are controls, so aria-label is right. */
	function step(page: HTMLElement, label: string): HTMLButtonElement {
		const b = page.querySelector<HTMLButtonElement>(`.cp-focus-settings button[aria-label="${label}"]`);
		if (b === null) throw new Error(`no stepper button "${label}"`);
		return b;
	}
	/** The shown value of one setting, found through its group label. */
	function valueOf(page: HTMLElement, label: string): string {
		const group = [...page.querySelectorAll<HTMLElement>(".cp-focus-settings [role='group']")].find((g) => g.querySelector(".cp-focus-field-label")?.textContent === label);
		return group?.querySelector(".cp-focus-value")?.textContent ?? "";
	}
	/** The button of the "Focus on" card, and the task it names. */
	const focusOn = (page: HTMLElement) => q(page, ".cp-focus-task-button");
	const focusTask = (page: HTMLElement) => q(focusOn(page), ".cp-focus-task-value").textContent;
	/** Picks a task in the card; null for "No task". */
	async function pickTask(page: HTMLElement, id: string | null): Promise<void> {
		await click(focusOn(page));
		await click(pickerRow(page, id));
	}
	const text = (el: ParentNode, sel: string) => el.querySelector(sel)?.textContent?.trim();
	/** Text excluding nodes hidden by a selector (e.g. `.cp-sr-only` for visible text or `[aria-hidden="true"]` for screen readers). */
	const textWithout = (el: Element | null, skip: string): string => {
		if (el === null) return "";
		let out = "";
		for (const node of el.childNodes) {
			if (node.nodeType === Node.TEXT_NODE) out += node.textContent ?? "";
			else if (node.nodeType === Node.ELEMENT_NODE && !(node as Element).matches(skip)) out += textWithout(node as Element, skip);
		}
		return out;
	};
	const visibleText = (el: ParentNode, sel: string) => textWithout(el.querySelector(sel), ".cp-sr-only").trim();
	const srText = (el: ParentNode, sel: string) => textWithout(el.querySelector(sel), '[aria-hidden="true"]').trim();

	/** Runs a complete 1-round set of one minute on a task and returns after the record is written. */
	async function finishedRound(m: AppMount, taskId: string | null): Promise<void> {
		await m.h.app.focus.start(cfg(), taskId);
		await tickFor(m, 60);
	}

	describe("the page", () => {
		it("shows the idle ring with the remembered set values", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			expect(text(page, ".cp-focus-time")).toBe("25:00");
			expect(text(page, ".cp-focus-phase")).toBe("Ready");
			expect(text(page, ".cp-focus-round")).toBe("4 rounds");
			expect(buttonByText(page, "Start focus")).toBeDefined();
			expect(buttonByText(page, "Pause")).toBeUndefined();
		});

		it("#247: shows a visible Focus header with today's focused time, starting at 0m today and updating after a round is saved", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			const header = page.querySelector<HTMLElement>(".cp-main-header")!;
			expect(header).not.toBeNull();
			expect(text(header, ".cp-main-title")).toBe("Focus");
			expect(header.querySelector(".cp-main-title")?.classList.contains("cp-sr-only")).toBe(false);
			expect(text(header, ".cp-focus-today")).toBe("0m today");
			await finishedRound(m, null);
			expect(text(header, ".cp-focus-today")).toBe("1m today");
		});

		it("#247: a tick of the clock does not redraw the header, the overview or the record", async () => {
			const m = await mountApp();
			await finishedRound(m, null);
			const page = await openFocus(m);
			await m.h.app.focus.start(cfg(2, 60), null);
			await settle();
			const overviewSpy = vi.spyOn(focusDomain, "focusOverview");
			const historySpy = vi.spyOn(focusDomain, "focusHistoryTree");
			const mutated: string[] = [];
			const watch = (sel: string) => {
				const el = page.querySelector(sel)!;
				const obs = new MutationObserver(() => mutated.push(sel));
				obs.observe(el, { childList: true, characterData: true, attributes: true, subtree: true });
				return obs;
			};
			const observers = [watch(".cp-focus-header"), watch(".cp-focus-overview"), watch(".cp-focus-history")];
			await tickFor(m, 5);
			for (const obs of observers) obs.disconnect();
			expect(text(page, ".cp-focus-time")).toBe("0:55");
			expect(mutated).toEqual([]);
			expect(overviewSpy).not.toHaveBeenCalled();
			expect(historySpy).not.toHaveBeenCalled();
		});
	});

	describe("running a set", () => {
		it("Start is a user gesture: it calls focusGesture once", async () => {
			const m = await mountApp();
			const gesture = vi.spyOn(m.host, "focusGesture");
			const page = await openFocus(m);
			await pressButton(page, "Start focus");
			expect(gesture).toHaveBeenCalledTimes(1);
		});

		it("Start begins a set: the ring counts down, the settings lock and the controls change", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			await pressButton(page, "Start focus");
			expect(m.h.app.focus.timer()).not.toBeNull();
			expect(text(page, ".cp-focus-time")).toBe("25:00");
			await tickFor(m, 5);
			expect(text(page, ".cp-focus-time")).toBe("24:55");
			expect(text(page, ".cp-focus-round")).toBe("Round 1 of 4");
			// The settings panel gives way to a static summary line while the set runs.
			expect(page.querySelector(".cp-focus-settings")).toBeNull();
			expect(text(page, ".cp-focus-setline")).toBe("4 rounds · 25m focus · 5m break");
			expect(buttonByText(page, "Start focus")).toBeUndefined();
			expect(buttonByText(page, "Pause")).toBeDefined();
			expect(buttonByText(page, "Finish")).toBeDefined();
			expect(buttonByText(page, "Skip")).toBeUndefined();
			expect(buttonByText(page, "Stop")).toBeDefined();
		});

		it("Pause freezes the ring and Resume continues it", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			await pressButton(page, "Start focus");
			await tickFor(m, 10);
			await pressButton(page, "Pause");
			expect(m.h.app.focus.timer()?.state).toBe("paused");
			m.h.clock.advance(30_000);
			await settle();
			expect(text(page, ".cp-focus-time")).toBe("24:50");
			await pressButton(page, "Resume");
			expect(m.h.app.focus.timer()?.state).toBe("running");
			await tickFor(m, 5);
			expect(text(page, ".cp-focus-time")).toBe("24:45");
		});

		it("Finish moves a focus to its break; the label says Short break, and Skip break starts the next round", async () => {
			const m = await mountApp();
			await m.h.app.focus.start(cfg(2, 600), null);
			const page = await openFocus(m);
			await tickFor(m, 70);
			await pressButton(page, "Finish");
			expect(text(page, ".cp-focus-phase")).toBe("Short break");
			expect(m.h.app.store.state.focusSessions.size).toBe(1);
			// In a break the control says what it skips.
			expect(buttonByText(page, "Skip break")).toBeDefined();
			expect(buttonByText(page, "Skip")).toBeUndefined();
			await pressButton(page, "Skip break");
			expect(m.h.app.focus.timer()).toMatchObject({ phase: "focus", round: 2 });
		});

		it("Stop ends the set and saves the focus", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			await pressButton(page, "Start focus");
			await tickFor(m, 120);
			await pressButton(page, "Stop");
			expect(m.h.app.focus.timer()).toBeNull();
			expect([...m.h.app.store.state.focusSessions.values()][0]?.status).toBe("stopped");
			expect(buttonByText(page, "Start focus")).toBeDefined();
			// The record shows the stopped dot and a note, since it did not complete.
			await openSets(page);
			expect(text(page, ".cp-focus-round-status em")).toBe("Stopped early");
			expect(page.querySelector(".cp-focus-rec .cp-focus-status-dot")?.classList.contains("is-stopped")).toBe(true);
		});

		it("#247: the ring shows remaining time in every state, orders badge then time then marks, and hides the empty cap", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			const bar = () => page.querySelector<SVGCircleElement>(".cp-focus-ring-bar")!;
			const ratio = () => {
				const dash = Number(bar().getAttribute("stroke-dasharray"));
				const off = Number(bar().getAttribute("stroke-dashoffset"));
				return (dash - off) / dash;
			};
			// Badge, time, marks order inside face.
			expect([...page.querySelector(".cp-focus-face")!.children].map((c) => c.className)).toEqual(["cp-focus-phase-line", "cp-focus-time", "cp-focus-dots"]);
			// At rest: full ring.
			expect(ratio()).toBeCloseTo(1, 3);
			expect(bar().classList.contains("is-empty")).toBe(false);
			// Start of phase: full ring.
			await m.h.app.focus.start(cfg(1, 60), null);
			await settle();
			expect(ratio()).toBeCloseTo(1, 3);
			expect(bar().classList.contains("is-empty")).toBe(false);
			// Middle of phase: half ring.
			await tickFor(m, 30);
			expect(ratio()).toBeCloseTo(0.5, 2);
			expect(bar().classList.contains("is-empty")).toBe(false);
			// Paused keeps the same remaining arc and marks paused.
			await pressButton(page, "Pause");
			expect(ratio()).toBeCloseTo(0.5, 2);
			expect(page.querySelector(".cp-focus-ring-wrap")?.classList.contains("is-paused")).toBe(true);
			await pressButton(page, "Resume");
			// At 0 remaining (before tick finishes the round): empty ring with is-empty so no cap dot stays.
			m.h.clock.advance(30_000);
			await m.rerender();
			expect(ratio()).toBeCloseTo(0, 3);
			expect(bar().classList.contains("is-empty")).toBe(true);
			// Finished set: full ring with the check.
			await m.h.app.focus.tick();
			await settle();
			expect(ratio()).toBeCloseTo(1, 3);
			expect(bar().classList.contains("is-empty")).toBe(false);
			expect(page.querySelector(".cp-focus-check")).not.toBeNull();
		});

		it.each<[string, (m: AppMount, page: HTMLElement) => Promise<void>, string[], string]>([
			["at rest", async () => undefined, ["Start focus"], "Start focus"],
			[
				"after a finished set",
				async (m) => {
					await m.h.app.focus.start(cfg(1, 60), null);
					await tickFor(m, 60);
				},
				["Start again"],
				"Start again",
			],
			[
				"running focus round",
				async (m) => {
					await m.h.app.focus.start(cfg(2, 60), null);
					await settle();
				},
				["Pause", "Finish", "Stop"],
				"Pause",
			],
			[
				"paused focus round",
				async (m, page) => {
					await m.h.app.focus.start(cfg(2, 60), null);
					await settle();
					await pressButton(page, "Pause");
				},
				["Resume", "Finish", "Stop"],
				"Resume",
			],
			[
				"running break",
				async (m) => {
					await m.h.app.focus.start(cfg(2, 60), null);
					await tickFor(m, 60);
				},
				["Pause", "Skip break", "Stop"],
				"Pause",
			],
			[
				"paused break",
				async (m, page) => {
					await m.h.app.focus.start(cfg(2, 60), null);
					await tickFor(m, 60);
					await pressButton(page, "Pause");
				},
				["Resume", "Skip break", "Stop"],
				"Resume",
			],
			[
				"recovery banner waiting",
				async (m) => {
					await m.h.app.focus.open();
					await m.h.app.focus.start(cfg(1, 600), null);
					await tickFor(m, 30);
					m.h.clock.advance(5 * 60_000);
					await m.h.app.focus.open();
					await settle();
				},
				["Stop"],
				"",
			],
		])("#247: buttons in order when %s", async (_name, setup, expected, mainLabel) => {
			const m = await mountApp();
			const page = await openFocus(m);
			await setup(m, page);
			const ctls = [...page.querySelectorAll<HTMLButtonElement>(".cp-focus-controls .cp-focus-ctl")];
			expect(ctls.map((b) => b.textContent?.trim())).toEqual(expected);
			expect(ctls.filter((b) => b.classList.contains("is-main")).map((b) => b.textContent?.trim())).toEqual(mainLabel === "" ? [] : [mainLabel]);
		});

		it("shows the dots and the long-break phase", async () => {
			const m = await mountApp();
			await m.h.app.focus.start({ rounds: 5, focusSec: 60, breakSec: 60, longBreakSec: 120 }, null);
			const page = await openFocus(m);
			expect(page.querySelectorAll(".cp-focus-dot").length).toBe(5);
			expect(page.querySelectorAll(".cp-focus-dot.is-current").length).toBe(1);
			// Rounds 1-3 and their breaks, then the focus of round 4 and its long break.
			for (let r = 0; r < 3; r++) {
				await tickFor(m, 60);
				await tickFor(m, 60);
			}
			await tickFor(m, 60);
			expect(text(page, ".cp-focus-phase")).toBe("Long break");
			expect(page.querySelectorAll(".cp-focus-dot.is-done").length).toBe(4);
		});

		it("the ring keeps one tone class in a break and marks a paused timer", async () => {
			const m = await mountApp();
			await m.h.app.focus.start(cfg(2, 60), null);
			const page = await openFocus(m);
			const wrap = () => page.querySelector(".cp-focus-ring-wrap")!;
			await tickFor(m, 60);
			expect(text(page, ".cp-focus-phase")).toBe("Short break");
			expect(wrap().className).toBe("cp-focus-ring-wrap");
			await pressButton(page, "Pause");
			expect(text(page, ".cp-focus-phase")).toBe("Paused");
			expect(wrap().classList.contains("is-paused")).toBe(true);
			expect(wrap().classList.contains("is-break")).toBe(false);
		});

		it("a finished set shows the summary and Start for another", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			await m.h.app.focus.start(cfg(1, 60), null);
			await tickFor(m, 60);
			expect(m.h.app.focus.timer()).toBeNull();
			expect(text(page, ".cp-focus-summary")).toContain("1 round · 1m focused");
			expect(text(page, ".cp-focus-phase")).toBe("Set done");
			expect(page.querySelector(".cp-focus-check")).not.toBeNull();
			expect(page.querySelector(".cp-focus-time")).toBeNull();
			expect(buttonByText(page, "Start again")).toBeDefined();
			// The settings are back for the next set.
			expect(page.querySelector(".cp-focus-settings")).not.toBeNull();
		});
	});

	describe("set settings", () => {
		it("saves a change through setFocusConfig, clamped to the range", async () => {
			const m = await mountApp();
			const set = vi.fn(async () => undefined);
			m.host.setFocusConfig = set;
			const page = await openFocus(m);
			expect(valueOf(page, "Rounds")).toBe("4");
			expect(valueOf(page, "Focus")).toBe("25min");
			for (let i = 0; i < 6; i++) await click(step(page, "Increase rounds"));
			expect(valueOf(page, "Rounds")).toBe("8");
			// 4 to 8 is four commits; the two clicks at the top change nothing.
			expect(set).toHaveBeenCalledTimes(4);
			expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ rounds: 8 }));
			expect(step(page, "Increase rounds").getAttribute("aria-disabled")).toBe("true");
			await click(step(page, "Increase focus"));
			expect(set).toHaveBeenLastCalledWith({ rounds: 8, focusSec: 1800, breakSec: 300, longBreakSec: 900 });
			await pressButton(page, "Start focus");
			expect(m.h.app.focus.timer()?.config).toEqual({ rounds: 8, focusSec: 1800, breakSec: 300, longBreakSec: 900 });
		});

		it("steps by 5 minutes, and by 1 near the bottom of the range", async () => {
			const m = await mountApp();
			const set = vi.fn(async () => undefined);
			m.host.setFocusConfig = set;
			const page = await openFocus(m);
			for (let i = 0; i < 4; i++) await click(step(page, "Decrease focus"));
			expect(valueOf(page, "Focus")).toBe("5min");
			await click(step(page, "Decrease focus"));
			expect(valueOf(page, "Focus")).toBe("4min");
			for (let i = 0; i < 3; i++) await click(step(page, "Decrease focus"));
			expect(valueOf(page, "Focus")).toBe("1min");
			expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ focusSec: 60 }));
			expect(valueOf(page, "Long break")).toBe("15min");
			expect(text(page, ".cp-focus-settings .cp-focus-hint")).toBe("Long break: after round 4, in sets over 4");
		});

		it("starts on the chosen task (also none)", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Write report" })).task;
			await settle();
			const page = await openFocus(m);
			await click(focusOn(page));
			expect(pickerTexts(page)).toEqual(["No task", "Write report"]);
			await click(pickerRow(page, task.id));
			await pressButton(page, "Start focus");
			expect(m.h.app.focus.timer()?.taskId).toBe(task.id);
		});

		it.each<[string, { duration?: number; run?: boolean; saveRound?: boolean; pick?: boolean }, [string, string] | null]>([
			["without a task", { pick: false }, null],
			["picked task with a duration and no focus yet", { duration: 90, pick: true }, ["Planned: 1h 30m", "Focused: 0m"]],
			["picked task without a duration, after a saved round", { pick: true, saveRound: true }, ["Planned: —", "Focused: 1m"]],
			["running task with a duration and saved focus", { duration: 45, run: true, saveRound: true }, ["Planned: 45m", "Focused: 1m"]],
		])("#247: task card meta line (%s)", async (_name, opts, expected) => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Deep work", ...(opts.duration === undefined ? {} : { plannedDurationMin: opts.duration }) })).task;
			if (opts.saveRound) await finishedRound(m, task.id);
			if (opts.run) await m.h.app.focus.start(cfg(2, 60), task.id);
			await settle();
			const page = await openFocus(m);
			expect(text(page, ".cp-focus-task-label")).toBe("Focus on");
			if (opts.pick) await pickTask(page, task.id);
			const meta = page.querySelector(".cp-focus-task-meta");
			if (expected === null) {
				expect(meta).toBeNull();
			} else {
				expect(meta).not.toBeNull();
				expect([text(meta!, ".cp-focus-task-planned"), text(meta!, ".cp-focus-task-focused")]).toEqual(expected);
			}
		});

		const oneMinuteHost = (h: AppHarness) => Object.assign(new U1Host(h), { focusConfig: () => cfg(1, 60) });
		const startButton = (page: HTMLElement) => buttonByText(page, "Start again") ?? buttonByText(page, "Start focus");

		it.each<[string, (m: AppMount, page: HTMLElement, taskId: string) => Promise<void>]>([
			["a set runs to its end", async (m, page) => { await pressButton(page, "Start focus"); await tickFor(m, 60); }],
			["a set is stopped", async (m, page) => { await pressButton(page, "Start focus"); await tickFor(m, 5); await pressButton(page, "Stop"); }],
			[
				"a set ends while another page is shown",
				async (m, page) => {
					await pressButton(page, "Start focus");
					await click(m.root.querySelector('.cp-mode-bar [aria-label="Tasks"]'));
					await tickFor(m, 60);
					await openFocus(m);
				},
			],
			["the picked task is completed", async (m, _page, id) => { await m.h.app.tasks.complete(id); await settle(); }],
			["the picked task is moved to Trash", async (m, _page, id) => { await m.h.app.tasks.delete(id); await settle(); }],
		])("#239: the picked task goes back to No task when %s", async (_name, act) => {
			const m = await mountApp({}, { host: oneMinuteHost });
			const task = (await m.h.app.tasks.create({ title: "Write report" })).task;
			await settle();
			const page = await openFocus(m);
			await pickTask(page, task.id);
			expect(focusTask(page)).toBe("Write report");
			await act(m, page, task.id);
			expect(m.h.app.focus.timer()).toBeNull();
			expect(focusTask(page)).toBe("No task");
			expect(page.querySelector(".cp-focus-task")?.classList.contains("is-none")).toBe(true);
			await click(startButton(page));
			expect(m.h.app.focus.timer()?.taskId).toBeNull();
		});

		it("#239: a task picked after a set ended is kept and the next set starts on it", async () => {
			const m = await mountApp({}, { host: oneMinuteHost });
			const task = (await m.h.app.tasks.create({ title: "Write report" })).task;
			await settle();
			const page = await openFocus(m);
			await pressButton(page, "Start focus");
			await tickFor(m, 60);
			expect(m.h.app.focus.timer()).toBeNull();
			await pickTask(page, task.id);
			expect(focusTask(page)).toBe("Write report");
			await settle();
			expect(focusTask(page)).toBe("Write report");
			await click(startButton(page));
			expect(m.h.app.focus.timer()?.taskId).toBe(task.id);
		});

		it("#239: a picked task that is reopened shows again", async () => {
			const m = await mountApp({}, { host: oneMinuteHost });
			const task = (await m.h.app.tasks.create({ title: "Write report" })).task;
			await settle();
			const page = await openFocus(m);
			await pickTask(page, task.id);
			await m.h.app.tasks.complete(task.id);
			await settle();
			expect(focusTask(page)).toBe("No task");
			await m.h.app.store.undo();
			await settle();
			expect(focusTask(page)).toBe("Write report");
		});

		it("changing the task during a focus goes through startFocus (Split or Reassign), during a break it reassigns", async () => {
			const m = await mountApp();
			const a = (await m.h.app.tasks.create({ title: "A" })).task;
			const b = (await m.h.app.tasks.create({ title: "B" })).task;
			await m.h.app.focus.start(cfg(2, 60), a.id);
			const startFocus = vi.fn(async () => undefined);
			m.host.startFocus = startFocus;
			const page = await openFocus(m);
			await pickTask(page, b.id);
			expect(startFocus).toHaveBeenCalledWith(b.id);
			expect(m.h.app.focus.timer()?.taskId).toBe(a.id);
			await tickFor(m, 60);
			expect(m.h.app.focus.timer()?.phase).toBe("short-break");
			await pickTask(page, b.id);
			expect(m.h.app.focus.timer()?.taskId).toBe(b.id);
			expect(startFocus).toHaveBeenCalledTimes(1);
		});

		it("a cancelled change leaves the running task shown", async () => {
			const m = await mountApp();
			const a = (await m.h.app.tasks.create({ title: "A" })).task;
			const b = (await m.h.app.tasks.create({ title: "B" })).task;
			await m.h.app.focus.start(cfg(2, 60), a.id);
			m.host.startFocus = vi.fn(async () => undefined);
			const page = await openFocus(m);
			expect(focusTask(page)).toBe("A");
			await pickTask(page, b.id);
			expect(focusTask(page)).toBe("A");
		});

		it.each<["split" | "reassign", string[]]>([
			["split", ["split A", "running B"]],
			["reassign", ["running B"]],
		])("#4: a task picked during a round and answered with %s is the running task, and shown", async (answer, expected) => {
			const m = await mountApp();
			const a = (await m.h.app.tasks.create({ title: "A" })).task;
			const b = (await m.h.app.tasks.create({ title: "B" })).task;
			await m.h.app.focus.start(cfg(2, 120), a.id);
			await tickFor(m, 60);
			m.host.startFocus = async (id) => void (await m.h.app.focus[answer](id));
			const page = await openFocus(m);
			await pickTask(page, b.id);
			await settle();
			const { tasks, focusSessions } = m.h.app.store.state;
			const name = (id: string | null) => (id === null ? "none" : tasks.get(id)!.title);
			expect([...[...focusSessions.values()].map((s) => `${s.status} ${name(s.taskId)}`), `running ${name(m.h.app.focus.timer()!.taskId)}`]).toEqual(expected);
			expect(focusTask(page)).toBe("B");
		});

		it("#4: picking the running task again, or closing the picker, asks and changes nothing, in a round and in a break", async () => {
			const m = await mountApp();
			const a = (await m.h.app.tasks.create({ title: "A" })).task;
			await m.h.app.focus.start(cfg(2, 60), a.id);
			const startFocus = vi.fn(async () => undefined);
			m.host.startFocus = startFocus;
			const reassign = vi.spyOn(m.h.app.focus, "reassign");
			const page = await openFocus(m);
			for (const phase of ["focus", "short-break"]) {
				expect(m.h.app.focus.timer()?.phase).toBe(phase);
				await pickTask(page, a.id);
				await click(focusOn(page));
				await pressKey(pickerField(page), "Escape");
				expect([page.querySelector(".cp-picker-pop"), document.activeElement, focusTask(page)]).toEqual([null, focusOn(page), "A"]);
				await tickFor(m, 60);
			}
			expect([startFocus.mock.calls, reassign.mock.calls]).toEqual([[], []]);
		});

		it("#4: Enter that picked a task and is still down does not open the picker again", async () => {
			const m = await mountApp();
			await m.h.app.tasks.create({ title: "Menu task" });
			const page = await openFocus(m);
			await click(focusOn(page));
			await pressFocused("ArrowDown");
			await pressFocused("Enter");
			expect([page.querySelector(".cp-picker-pop"), document.activeElement]).toEqual([null, focusOn(page)]);
			expect((await pressFocused("Enter", { repeat: true })).defaultPrevented).toBe(true);
			expect((await pressFocused("Enter")).defaultPrevented).toBe(false);
		});

		it("#4: a click on the words Focus on opens the picker, and closes it again", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			const label = q(page, ".cp-focus-task-label");
			const isOpen = () => page.querySelector(".cp-picker-pop") !== null;
			await click(label);
			expect([isOpen(), document.activeElement, labelledBy(focusOn(page))]).toEqual([true, pickerField(page), "Focus on No task"]);
			// The press keeps the focus in the field until the click closes the picker.
			const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
			label.dispatchEvent(press);
			expect(press.defaultPrevented).toBe(true);
			await new Promise((r) => setTimeout(r, 0));
			await click(label);
			expect([isOpen(), document.activeElement]).toEqual([false, focusOn(page)]);
		});

		it.each([".cp-focus-task-planned", ".cp-focus-task-meta", ".cp-focus-task"])("#4: a press on %s, a part of the card that takes no focus, closes the picker and gives the focus back", async (part) => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Write report", plannedDurationMin: 30 })).task;
			const page = await openFocus(m);
			await pickTask(page, task.id);
			await click(focusOn(page));
			await pressPlain(q(page, part));
			expect([page.querySelector(".cp-picker-pop"), document.activeElement]).toEqual([null, focusOn(page)]);
		});

		it("#4: another section closes the picker, and it is still closed on the way back", async () => {
			const sizes = fakeResizeObserver();
			const m = await mountApp();
			const page = await openFocus(m);
			fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			await click(focusOn(page));
			const pop = q(page, ".cp-picker-pop");
			m.handle.current!.showSection("tasks");
			await settle();
			sizes.resize(pop);
			await settle();
			m.handle.current!.showSection("focus");
			await settle();
			expect([page.querySelector(".cp-picker-pop"), focusOn(page).getAttribute("aria-expanded")]).toEqual([null, "false"]);
		});

		it("#4: a task completed while the picker is open is not picked", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Write report" })).task;
			await settle();
			const page = await openFocus(m);
			await click(focusOn(page));
			await m.h.app.tasks.complete(task.id);
			await settle();
			await click(pickerRow(page, task.id));
			expect(focusTask(page)).toBe("No task");
			await m.h.app.store.undo();
			await settle();
			expect(focusTask(page)).toBe("No task");
		});

		it("#4: the running task stays shown after it is completed", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Write report" })).task;
			await m.h.app.focus.start(cfg(2, 60), task.id);
			const page = await openFocus(m);
			await m.h.app.tasks.complete(task.id);
			await settle();
			expect(focusTask(page)).toBe("Write report");
		});

		it("choosing No task during a focus goes through startFocus(null) too", async () => {
			const m = await mountApp();
			const a = (await m.h.app.tasks.create({ title: "A" })).task;
			await m.h.app.focus.start(cfg(2, 60), a.id);
			const startFocus = vi.fn(async () => undefined);
			m.host.startFocus = startFocus;
			const page = await openFocus(m);
			await pickTask(page, null);
			expect(startFocus).toHaveBeenCalledWith(null);
			expect(m.h.app.focus.timer()?.taskId).toBe(a.id);
			expect(focusTask(page)).toBe("A");
		});
	});

	describe("steppers", () => {
		it("one click commits once, and quick clicks on two fields build on each other", async () => {
			const m = await mountApp();
			const setConfig = vi.fn(async () => undefined);
			m.host.setFocusConfig = setConfig;
			const page = await openFocus(m);
			await click(step(page, "Increase rounds"));
			await settle();
			expect(setConfig).toHaveBeenCalledTimes(1);
			// Two clicks in the same tick, before the page re-renders.
			step(page, "Increase rounds").click();
			step(page, "Increase break").click();
			await settle();
			expect(setConfig).toHaveBeenCalledTimes(3);
			expect(setConfig).toHaveBeenLastCalledWith({ rounds: 6, focusSec: 1500, breakSec: 600, longBreakSec: 900 });
		});

		it("#247: the settings card holds the four settings without icon tiles and one hint line below", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			const fields = [...page.querySelectorAll<HTMLElement>(".cp-focus-settings .cp-focus-field")];
			expect(fields.length).toBe(4);
			expect(page.querySelector(".cp-focus-settings .cp-habit-icon")).toBeNull();
			expect(fields.map((f) => page.ownerDocument.getElementById(f.getAttribute("aria-labelledby")!)?.textContent)).toEqual(["Rounds", "Focus", "Break", "Long break"]);
			expect(text(page, ".cp-focus-settings > .cp-focus-hint")).toBe("Long break: after round 4, in sets over 4");
		});

		it("the stepper buttons draw their minus and plus with icons", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			expect(step(page, "Decrease rounds").querySelector(".cp-icon")?.getAttribute("data-icon")).toBe("minus");
			expect(step(page, "Increase rounds").querySelector(".cp-icon")?.getAttribute("data-icon")).toBe("plus");
			expect(step(page, "Decrease rounds").textContent).toBe("");
		});

		it("each setting is a labelled group and the buttons have labels", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			const groups = [...page.querySelectorAll<HTMLElement>(".cp-focus-settings [role='group']")];
			expect(groups.map((g) => g.querySelector(".cp-focus-field-label")?.textContent)).toEqual(["Rounds", "Focus", "Break", "Long break"]);
			for (const g of groups) {
				expect(g.hasAttribute("aria-label")).toBe(false);
				expect(page.ownerDocument.getElementById(g.getAttribute("aria-labelledby")!)).not.toBeNull();
			}
			expect([...page.querySelectorAll(".cp-focus-step")].every((b) => b.getAttribute("aria-label")?.match(/^(Decrease|Increase) /))).toBe(true);
		});
	});

	describe("selected task", () => {
		it("the handle reports the selection of the section on screen, null when nothing is selected", async () => {
			const m = await mountApp();
			const t = (await m.h.app.tasks.create({ title: "Pick me", scheduled: { kind: "date", date: "2026-10-01" } })).task;
			await settle();
			expect(m.handle.current!.selectedTaskId()).toBeNull();
			await click(m.root.querySelector(`.cp-tasks [data-task-id="${t.id}"]`));
			expect(m.handle.current!.selectedTaskId()).toBe(t.id);
			await click(m.root.querySelector('.cp-mode-bar [aria-label="Calendar"]'));
			expect(m.handle.current!.selectedTaskId()).toBeNull();
			await click(m.root.querySelector('.cp-mode-bar [aria-label="Tasks"]'));
			expect(m.handle.current!.selectedTaskId()).toBe(t.id);
		});
	});

	describe("accessibility", () => {
		it("announces phase changes only, never every second", async () => {
			const m = await mountApp();
			await m.h.app.focus.start(cfg(2, 60), null);
			const page = await openFocus(m);
			const live = page.querySelector<HTMLElement>('[role="status"][aria-live="polite"]')!;
			expect(live).not.toBeNull();
			const first = live.textContent;
			expect(first).toContain("Focus");
			const mutations: string[] = [];
			const observer = new MutationObserver(() => mutations.push(live.textContent ?? ""));
			observer.observe(live, { childList: true, characterData: true, subtree: true });
			await tickFor(m, 30);
			await settle();
			expect(mutations).toEqual([]);
			expect(live.textContent).toBe(first);
			await tickFor(m, 30);
			await settle();
			expect(live.textContent).toContain("Short break");
			observer.disconnect();
			expect(page.querySelector(".cp-focus-time")?.closest("[aria-live]")).toBeNull();
		});

		it("every icon button has an aria-label and container labels use aria-labelledby", async () => {
			const m = await mountApp();
			await finishedRound(m, null);
			const page = await openFocus(m);
			await openSets(page);
			expect(page.querySelectorAll("button.cp-icon-button").length).toBeGreaterThan(0);
			for (const b of page.querySelectorAll<HTMLButtonElement>("button.cp-icon-button")) {
				expect(b.getAttribute("aria-label")).toBeTruthy();
			}
			for (const el of page.querySelectorAll("section, [role='group'], ul")) expect(el.hasAttribute("aria-label")).toBe(false);
		});
	});

	describe("recovery banner", () => {
		/** Starts a ten-minute focus, "closes the app" after 30 s and reopens it ten minutes later. */
		async function interrupted(m: AppMount): Promise<void> {
			await m.h.app.focus.open();
			await m.h.app.focus.start(cfg(1, 600), null);
			await tickFor(m, 30);
			m.h.clock.advance(10 * 60_000);
			await m.h.app.focus.open();
		}

		it("shows Resume, Finish and Discard calling resolveRecovery", async () => {
			const m = await mountApp();
			await interrupted(m);
			const page = await openFocus(m);
			const banner = page.querySelector<HTMLElement>(".cp-focus-banner")!;
			expect(banner).not.toBeNull();
			expect(banner.textContent).toContain("10m");
			const spy = vi.spyOn(m.h.app.focus, "resolveRecovery");
			await pressButton(banner, "Finish");
			expect(spy).toHaveBeenCalledWith("finish");
			await settle();
			expect(page.querySelector(".cp-focus-banner")).toBeNull();
		});

		it("shows the shared warning banner with the shared buttons", async () => {
			const m = await mountApp();
			await interrupted(m);
			const page = await openFocus(m);
			const banner = page.querySelector<HTMLElement>(".cp-focus-banner")!;
			expect(banner.className.split(" ").sort()).toEqual(["cp-banner", "cp-banner-warning", "cp-focus-banner"]);
			expect(banner.getAttribute("role")).toBe("group");
			expect(page.querySelector(`[id="${banner.getAttribute("aria-labelledby")}"]`)!.textContent).toBe("The focus timer was interrupted");
			expect([...banner.querySelectorAll(".cp-banner-actions > button")].map((b) => [b.textContent, b.className])).toEqual([
				["Resume", "cp-bordered-button is-primary"],
				["Finish", "cp-bordered-button"],
				["Discard", "cp-bordered-button mod-warning"],
			]);
		});

		/** The window and status bar side on the same focus service, with the window left unanswered. */
		function focusHost(m: AppMount) {
			const ui = {
				notify: vi.fn(),
				actionNotice: vi.fn(),
				notifyUndo: vi.fn<FocusHostUi["notifyUndo"]>(),
				systemNotify: vi.fn(),
				requestNotifyPermission: vi.fn(),
				choose: vi.fn(async () => null),
				openFocusPage: vi.fn(async () => undefined),
				setStatus: vi.fn(),
				error: vi.fn(),
			};
			const focusSide = new FocusHost(ui, { play: vi.fn(), unlock: vi.fn() }, () => m.h.clock.now().toISOString());
			focusSide.attach(m.h.app.focus, "restored");
			return { focusSide, ui };
		}

		it.each([
			{ place: "the Focus page", windowAnswers: null },
			{ place: "the window", windowAnswers: "discard" },
		])("Discard in $place acts at once, with one Undo notice that brings the question back", async ({ windowAnswers }) => {
			const m = await mountApp();
			await interrupted(m);
			const page = await openFocus(m);
			const { focusSide, ui } = focusHost(m);
			const asked = vi.spyOn(m.host, "choose");
			const pageNotices = vi.spyOn(m.host, "notifyUndo");
			if (windowAnswers === null) {
				await pressButton(page.querySelector<HTMLElement>(".cp-focus-banner")!, "Discard");
			} else {
				ui.choose.mockResolvedValueOnce(windowAnswers as never);
				await focusSide.statusClick();
			}
			await settle();
			expect(asked).not.toHaveBeenCalled();
			expect(m.h.app.focus.timer()).toBeNull();
			expect(page.querySelector(".cp-focus-banner")).toBeNull();
			expect(ui.notifyUndo.mock.calls.map(([message]) => message)).toEqual(["Focus timer discarded"]);
			expect(pageNotices).not.toHaveBeenCalled();
			expect(m.h.app.store.state.focusSessions.size).toBe(0);

			const windows = ui.choose.mock.calls.length;
			expect(await ui.notifyUndo.mock.calls[0]![1]()).toBe(true);
			await settle();
			expect(ui.choose).toHaveBeenCalledTimes(windows + 1);
			expect(page.querySelector(".cp-focus-banner")).not.toBeNull();
			focusSide.detach();
		});
	});

	describe("overview and history", () => {
		it("#247: the overview shows Today and All time as neutral cards with focused time and pomo counts", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			expect(page.querySelector(".cp-focus-stats table")).toBeNull();
			const groups = () => [...page.querySelectorAll<HTMLElement>(".cp-focus-stat")];
			expect(groups().map((g) => g.getAttribute("role"))).toEqual(["group", "group"]);
			expect(groups().map((g) => page.ownerDocument.getElementById(g.getAttribute("aria-labelledby")!)?.textContent)).toEqual(["Today", "All time"]);
			for (const g of groups()) {
				expect(g.hasAttribute("aria-label")).toBe(false);
				expect(g.querySelector(".cp-icon")).toBeNull();
				expect([...g.classList].filter((c) => c.startsWith("cp-hue-"))).toEqual([]);
				expect(text(g, ".cp-focus-stat-time")).toBe("Focused: 0m");
				expect(text(g, ".cp-focus-stat-pomos")).toBe("0 pomos");
			}
			await finishedRound(m, null);
			for (const g of groups()) {
				expect(text(g, ".cp-focus-stat-time")).toBe("Focused: 1m");
				expect(text(g, ".cp-focus-stat-pomos")).toBe("1 pomo");
			}
			await finishedRound(m, null);
			for (const g of groups()) {
				expect(text(g, ".cp-focus-stat-time")).toBe("Focused: 2m");
				expect(text(g, ".cp-focus-stat-pomos")).toBe("2 pomos");
			}
		});

		it("groups by day, newest first, then by set, with range, task, time and status", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Write report" })).task;
			await finishedRound(m, task.id);
			m.h.clock.advance(24 * 3600_000);
			await finishedRound(m, null);
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			const days = [...page.querySelectorAll(".cp-focus-day")];
			expect(days.length).toBe(2);
			expect(text(days[0]!, ".cp-focus-day-name")).toBe("Today");
			expect(text(days[1]!, ".cp-focus-day-name")).toBe("Yesterday");
			// The day's focused total sits in the heading.
			expect(text(days[1]!, ".cp-focus-day-total")).toBe("1m");
			const set = days[1]!.querySelector(".cp-focus-set")!;
			expect(text(set, ".cp-focus-set-name")).toBe("Write report");
			expect(visibleText(set, ".cp-focus-set-count")).toBe("1/1 round");
			expect(srText(set, ".cp-focus-set-count")).toBe("1 of 1 round");
			expect(text(set, ".cp-focus-set-range")).toMatch(/^\d\d:\d\d–\d\d:\d\d$/);
			expect(text(set, ".cp-focus-set-end")).toBe("done");
			expect(text(set, ".cp-focus-set-sum")).toBe("1m");
			const round = set.querySelector(".cp-focus-rec")!;
			expect(text(round, ".cp-focus-round-name")).toBe("Round 1");
			expect(text(round, ".cp-focus-round-status")).toMatch(/^\d\d:\d\d–\d\d:\d\d · Completed$/);
			expect(text(round, ".cp-focus-round-time")).toBe("1m");
			expect(text(days[0]!, ".cp-focus-set-name")).toBe("No task");
			expect(days[0]!.querySelector(".cp-focus-set-name")?.classList.contains("is-none")).toBe(true);
		});

		it("shows the live title, and the saved title with (deleted) once the task is in Trash", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Old name" })).task;
			await finishedRound(m, task.id);
			await m.h.app.tasks.update(task.id, { title: "New name" });
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			expect(text(page, ".cp-focus-set-name")).toBe("New name");
			await m.h.app.tasks.delete(task.id);
			await settle();
			// The snapshot is the title when the round was saved.
			expect(text(page, ".cp-focus-set-name")).toBe("Old name (deleted)");
		});

		it("Include and Exclude a pending gap call includeGap, each with an Undo notice labelled as the store write", async () => {
			const m = await mountApp();
			await m.h.app.focus.open();
			await m.h.app.focus.start(cfg(1, 600), null);
			await tickFor(m, 30);
			m.h.clock.advance(5 * 60_000);
			await m.h.app.focus.open();
			await m.h.app.focus.resolveRecovery("finish");
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			const gap = page.querySelector<HTMLElement>(".cp-focus-gap")!;
			expect(gap.textContent).toContain("+5m unobserved, not counted");
			const spy = vi.spyOn(m.h.app.focus, "includeGap");
			const notify = vi.spyOn(m.host as unknown as { notifyUndo(message: string, label: string): void }, "notifyUndo");
			await pressButton(gap, "Include");
			expect(spy).toHaveBeenCalledWith(expect.any(String), 0, true);
			await settle();
			expect(text(page, ".cp-focus-round-time")).toBe("5m");
			expect(notify).toHaveBeenCalledTimes(1);
			expect(notify.mock.calls[0]![1]).toBe("Edit focus record");
			expect(m.h.app.store.undoLabel).toBe("Edit focus record");
			await pressButton(page.querySelector<HTMLElement>(".cp-focus-gap")!, "Exclude");
			expect(spy).toHaveBeenLastCalledWith(expect.any(String), 0, false);
			await settle();
			expect(notify).toHaveBeenCalledTimes(2);
			expect(notify.mock.calls[1]![1]).toBe(m.h.app.store.undoLabel);
		});

		it("Include and Exclude show an Undo notice labelled as the store write", async () => {
			const m = await mountApp();
			await m.h.app.focus.open();
			await m.h.app.focus.start(cfg(1, 600), null);
			await tickFor(m, 30);
			m.h.clock.advance(5 * 60_000);
			await m.h.app.focus.open();
			await m.h.app.focus.resolveRecovery("finish");
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			const notify = vi.spyOn(m.host as unknown as { notifyUndo(message: string, label: string): void }, "notifyUndo");
			await pressButton(page.querySelector<HTMLElement>(".cp-focus-gap")!, "Include");
			await settle();
			expect(notify).toHaveBeenCalledTimes(1);
			expect(notify.mock.calls[0]![1]).toBe("Edit focus record");
			expect(m.h.app.store.undoLabel).toBe("Edit focus record");
			await pressButton(page.querySelector<HTMLElement>(".cp-focus-gap")!, "Exclude");
			await settle();
			expect(notify).toHaveBeenCalledTimes(2);
			expect(notify.mock.calls[1]![1]).toBe(m.h.app.store.undoLabel);
		});

		it("the round menu offers Assign to task… when there is no task", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Later task" })).task;
			await finishedRound(m, null);
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			await click(page.querySelector(".cp-focus-rec .cp-icon-button"));
			const menu = m.host.menus.at(-1)!;
			expect(menuTitles(menu)).toEqual(["Assign to task…", "Delete record"]);
			menuItem(menu, "Assign to task…").run();
			await settle();
			await click(pickerRow(page, task.id));
			const rec = [...m.h.app.store.state.focusSessions.values()][0]!;
			expect(rec.taskId).toBe(task.id);
			expect(text(page, ".cp-focus-set-name")).toBe("Later task");
		});
	});

	const menuTitles = (menu: MenuSpec): string[] => menu.flatMap((i) => (i === "separator" ? [] : [i.title]));

	describe("focus record tree", () => {
		/** A finished 2-round set of 60 s rounds on a task. */
		async function twoRounds(m: AppMount, taskId: string | null): Promise<void> {
			await m.h.app.focus.start(cfg(2, 60), taskId);
			await tickFor(m, 60 + 60 + 60);
		}

		it("a set shows its rounds under a heading with the task, and each round has its dot", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Complete the long lesson on type hints" })).task;
			await twoRounds(m, task.id);
			const page = await openFocus(m);
			await openSets(page);
			const sets = page.querySelectorAll(".cp-focus-set");
			expect(sets.length).toBe(1);
			expect(text(sets[0]!, ".cp-focus-set-name")).toBe("Complete the long lesson on type hints");
			expect(visibleText(sets[0]!, ".cp-focus-set-count")).toBe("2/2 rounds");
			expect(srText(sets[0]!, ".cp-focus-set-count")).toBe("2 of 2 rounds");
			expect(text(sets[0]!, ".cp-focus-set-end")).toBe("done");
			expect(sets[0]!.querySelector(".cp-focus-set-task")).toBeNull();
			const rounds = [...sets[0]!.querySelectorAll(".cp-focus-rounds > li.cp-focus-rec")];
			expect(rounds.map((r) => text(r, ".cp-focus-round-name"))).toEqual(["Round 1", "Round 2"]);
			for (const r of rounds) {
				expect(r.querySelector(".cp-focus-status-dot")?.classList.contains("is-completed")).toBe(true);
				expect(r.querySelector(".cp-focus-round-task")).toBeNull();
			}
			expect(text(sets[0]!, ".cp-focus-set-sum")).toBe("2m");
		});

		it("#240: a set starts collapsed and its heading opens and closes it", async () => {
			const h = await appHarness();
			await h.app.focus.start(cfg(2, 60), null);
			await tickFor({ h }, 60 + 60 + 60);
			const m = await mountApp({}, { harness: h });
			const page = await openFocus(m);
			const head = page.querySelector<HTMLButtonElement>(".cp-focus-set-head")!;
			expect(head.getAttribute("aria-expanded")).toBe("false");
			expect(page.querySelector(".cp-focus-rounds")).toBeNull();
			// The heading keeps the summary when closed.
			expect(visibleText(page, ".cp-focus-set-count")).toBe("2/2 rounds");
			expect(srText(page, ".cp-focus-set-count")).toBe("2 of 2 rounds");
			await click(head);
			expect(head.getAttribute("aria-expanded")).toBe("true");
			expect(page.querySelectorAll(".cp-focus-rec").length).toBe(2);
			await click(head);
			expect(head.getAttribute("aria-expanded")).toBe("false");
			expect(page.querySelector(".cp-focus-rounds")).toBeNull();
		});

		it("#240: the running set starts open, and stays as it is when it finishes", async () => {
			const m = await mountApp();
			await m.h.app.focus.start(cfg(2, 60), null);
			await flushEffects();
			const page = await openFocus(m);
			await tickFor(m, 60);
			const head = page.querySelector<HTMLButtonElement>(".cp-focus-set-head")!;
			expect(head.getAttribute("aria-expanded")).toBe("true");
			expect(page.querySelectorAll(".cp-focus-rec").length).toBe(1);
			await tickFor(m, 120);
			expect(m.h.app.focus.timer()).toBeNull();
			expect(page.querySelector(".cp-focus-set-head")?.getAttribute("aria-expanded")).toBe("true");
			expect(page.querySelectorAll(".cp-focus-rec").length).toBe(2);
		});

		it("#240: a running set the user closed stays closed when it finishes", async () => {
			const m = await mountApp();
			await m.h.app.focus.start(cfg(2, 60), null);
			await flushEffects();
			const page = await openFocus(m);
			await tickFor(m, 60);
			await click(page.querySelector(".cp-focus-set-head"));
			expect(page.querySelector(".cp-focus-set-head")?.getAttribute("aria-expanded")).toBe("false");
			await tickFor(m, 120);
			expect(m.h.app.focus.timer()).toBeNull();
			expect(page.querySelector(".cp-focus-set-head")?.getAttribute("aria-expanded")).toBe("false");
		});

		it("rounds with different tasks show their own task and the heading shows none", async () => {
			const m = await mountApp();
			const a = (await m.h.app.tasks.create({ title: "Task A" })).task;
			const b = (await m.h.app.tasks.create({ title: "Task B" })).task;
			await m.h.app.focus.start(cfg(1, 120), a.id);
			await tickFor(m, 60);
			await m.h.app.focus.split(b.id);
			await tickFor(m, 60);
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			expect(text(page, ".cp-focus-set-name")).toBe("Several tasks");
			const own = [...page.querySelectorAll(".cp-focus-round-task")].map((e) => e.textContent);
			expect(own).toEqual(["Task A", "Task B"]);
			// One round that was split, shown with the stopped dot.
			const dots = [...page.querySelectorAll(".cp-focus-rec .cp-focus-status-dot")].map((d) => d.className);
			expect(dots[0]).toContain("is-stopped");
			expect(dots[1]).toContain("is-completed");
		});

		it("a record without a set id shows as a set of its own", async () => {
			const m = await mountApp();
			await finishedRound(m, null);
			const rec = [...m.h.app.store.state.focusSessions.values()][0]!;
			const { setId: _s, setRounds: _r, ...old } = rec;
			await m.h.app.store.run("Edit focus record", (tx) => tx.put("focusSessions", old as typeof rec));
			await settle();
			const page = await openFocus(m);
			expect(text(page, ".cp-focus-set-count")).toBe("1 round");
			expect(page.querySelectorAll(".cp-focus-set").length).toBe(1);
		});

		it("the running set reads in progress; a finished early round says so with the half dot", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			await pressButton(page, "Start focus");
			await tickFor(m, 120);
			await pressButton(page, "Finish");
			await openSets(page);
			const set = page.querySelector(".cp-focus-set")!;
			expect(text(set, ".cp-focus-set-end")).toBe("in progress");
			expect(set.classList.contains("is-end-active")).toBe(true);
			expect(text(set, ".cp-focus-round-status em")).toBe("Finished early");
			expect(set.querySelector(".cp-focus-status-dot")?.classList.contains("is-early")).toBe(true);
			expect(visibleText(set, ".cp-focus-set-count")).toBe("1/4 rounds");
			expect(srText(set, ".cp-focus-set-count")).toBe("1 of 4 rounds");
		});

		it("recovered and stopped rounds get their own dots", async () => {
			const m = await mountApp();
			await m.h.app.focus.open();
			await m.h.app.focus.start(cfg(1, 600), null);
			await tickFor(m, 30);
			m.h.clock.advance(5 * 60_000);
			await m.h.app.focus.open();
			await m.h.app.focus.resolveRecovery("finish");
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			expect(page.querySelector(".cp-focus-rec .cp-focus-status-dot")?.classList.contains("is-recovered")).toBe(true);
			expect(text(page, ".cp-focus-set-end")).toBe("recovered");
		});

		/**
		 * Seeds one finished set into a harness before the page opens: round i is a saved one-minute round with the
		 * overrides of rounds[i], numbered in order, `planned` rounds in the plan (null: records that do not know it).
		 */
		async function seedSet(h: AppHarness, rounds: Partial<FocusSession>[], planned: number | null = rounds.length): Promise<void> {
			await h.app.focus.start(cfg(), null);
			await tickFor({ h }, 60);
			const { setRounds: _plan, ...base } = [...h.app.store.state.focusSessions.values()][0]!;
			const at = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
			await h.app.store.run("Edit focus record", (tx) => {
				rounds.forEach((r, i) => {
					const id = i === 0 ? base.id : `seed-${i}`;
					const session: FocusSession = { ...base, ...(planned === null ? {} : { setRounds: planned }), id, setId: "seed-set", setRound: i + 1, startedAt: at(base.startedAt, i * 2), endedAt: at(base.endedAt, i * 2), ...r };
					tx.put("focusSessions", session);
				});
			});
		}
		const early: Partial<FocusSession> = { plannedSec: 600 };
		const rounds = (n: number, over: Partial<FocusSession> = {}) => Array.from({ length: n }, () => over);

		it.each<[string, Partial<FocusSession>[], string[]]>([
			["every round completed is one dot", rounds(3), ["is-completed"]],
			["a finished early round adds a dot between completed ones", [{}, early, {}], ["is-completed", "is-early"]],
			["a split round comes first and a completed one after it", [{ status: "split" }, {}], ["is-stopped", "is-completed"]],
			["a recovered round is its own dot", [{ status: "recovered" }], ["is-recovered"]],
		])("a set heading shows one dot per kind of round, in order of first appearance: %s", async (_name, list, expected) => {
			const h = await appHarness();
			await seedSet(h, list);
			const m = await mountApp({}, { harness: h });
			const page = await openFocus(m);
			const dots = [...page.querySelectorAll(".cp-focus-set-head .cp-focus-set-dots .cp-focus-status-dot")].map((d) => [...d.classList].filter((c) => c.startsWith("is-")));
			expect(dots).toEqual(expected.map((c) => [c]));
		});

		it.each<[string, (a: string, b: string) => Partial<FocusSession>[], string, boolean]>([
			["one task: its title", (a) => rounds(2, { taskId: a }), "Write report", false],
			["no task: No task, muted", () => rounds(2), "No task", true],
			["rounds on two tasks: Several tasks", (a, b) => [{ taskId: a }, { taskId: b }], "Several tasks", false],
		])("a set heading names what was worked on: %s", async (_name, list, title, none) => {
			const h = await appHarness();
			const a = (await h.app.tasks.create({ title: "Write report" })).task;
			const b = (await h.app.tasks.create({ title: "Call the bank" })).task;
			await seedSet(h, list(a.id, b.id));
			const m = await mountApp({}, { harness: h });
			const page = await openFocus(m);
			const name = page.querySelector(".cp-focus-set-name")!;
			expect(name.textContent).toBe(title);
			expect(name.classList.contains("is-none")).toBe(none);
			await openSets(page);
			const own = [...page.querySelectorAll(".cp-focus-round-task")].map((e) => e.textContent);
			expect(own).toEqual(title === "Several tasks" ? ["Write report", "Call the bank"] : []);
		});

		it.each<[string, number | null, number, string, string]>([
			["planned 4, reached 3", 4, 3, "3/4 rounds", "3 of 4 rounds"],
			["planned 1, reached 1", 1, 1, "1/1 round", "1 of 1 round"],
			["planned 8, reached 8", 8, 8, "8/8 rounds", "8 of 8 rounds"],
			["planned 12, reached 10", 12, 10, "10/12 rounds", "10 of 12 rounds"],
			["plan unknown, one record", null, 1, "1 round", "1 round"],
			["plan unknown, three rounds", null, 3, "3 rounds", "3 rounds"],
		])("#247: a set heading counts its rounds (shown and screen reader): %s", async (_name, planned, reached, shown, spoken) => {
			const h = await appHarness();
			await seedSet(h, rounds(reached), planned);
			const m = await mountApp({}, { harness: h });
			const page = await openFocus(m);
			expect(visibleText(page, ".cp-focus-set-count")).toBe(shown);
			expect(srText(page, ".cp-focus-set-count")).toBe(spoken);
		});

		it.each<[string, Partial<FocusSession>[], number | null, string, string, string]>([
			["done", rounds(2), 2, "is-end-done", "done", "done"],
			["stopped after round 7", [...rounds(6), { status: "stopped" }], 8, "is-end-stopped", "stopped", "stopped after round 7"],
			["stopped on single planned round", [{ status: "stopped" }], 1, "is-end-stopped", "stopped", "stopped"],
			["recovered", [{ status: "recovered" }], 1, "is-end-recovered", "recovered", "recovered"],
		])("#247: a set is marked by how it ended (shown, screen reader and title): %s", async (_name, list, planned, cls, shown, spoken) => {
			const h = await appHarness();
			await seedSet(h, list, planned);
			const m = await mountApp({}, { harness: h });
			const page = await openFocus(m);
			const set = page.querySelector(".cp-focus-set")!;
			expect(set.classList.contains(cls)).toBe(true);
			expect(visibleText(set, ".cp-focus-set-end")).toBe(shown);
			expect(srText(set, ".cp-focus-set-end")).toBe(spoken);
			const metaTitle = set.querySelector(".cp-focus-set-meta")?.getAttribute("title") ?? "";
			expect(metaTitle).toContain(spoken);
			expect(metaTitle).toMatch(/\d\d:\d\d–\d\d:\d\d/);
		});

		it("#247: a set heading reads out as one sentence for screen readers and puts the full summary in the meta title", async () => {
			const h = await appHarness();
			const a = (await h.app.tasks.create({ title: "Write report" })).task;
			await seedSet(h, [...rounds(6, { taskId: a.id }), { taskId: a.id, status: "stopped" }], 8);
			const m = await mountApp({}, { harness: h });
			const page = await openFocus(m);
			expect(srText(page, ".cp-focus-set-head")).toMatch(/^Write report, 7 of 8 rounds, \d\d:\d\d–\d\d:\d\d, stopped after round 7, 7m$/);
			expect(page.querySelector(".cp-focus-set-meta")?.getAttribute("title")).toMatch(/^7 of 8 rounds · \d\d:\d\d–\d\d:\d\d · stopped after round 7$/);
		});

		it("the sets of a day sit in one wrapper that carries the day line", async () => {
			const h = await appHarness();
			await seedSet(h, rounds(1));
			const m = await mountApp({}, { harness: h });
			const page = await openFocus(m);
			const wrapper = page.querySelector(".cp-focus-day > .cp-focus-sets")!;
			expect(wrapper.querySelectorAll(":scope > .cp-focus-set").length).toBe(1);
		});

		it("the legend lists four dots", async () => {
			const m = await mountApp();
			await finishedRound(m, null);
			const page = await openFocus(m);
			const legend = [...page.querySelectorAll(".cp-focus-legend span")].map((e) => [e.textContent, e.querySelector("i")?.className]);
			expect(legend).toEqual([
				["Completed", "cp-focus-status-dot is-completed"],
				["Finished early", "cp-focus-status-dot is-early"],
				["Stopped or split", "cp-focus-status-dot is-stopped"],
				["Recovered", "cp-focus-status-dot is-recovered"],
			]);
		});

		it("shows 50 rounds, whole sets only, and Show more adds the next page", async () => {
			const m = await mountApp();
			await finishedRound(m, null);
			const proto = [...m.h.app.store.state.focusSessions.values()][0]!;
			await m.h.app.store.run("Edit focus record", (tx) => {
				for (let i = 0; i < 54; i++) tx.put("focusSessions", { ...proto, id: `bulk-${i}`, setId: `bulk-set-${i}`, startedAt: new Date(Date.parse(proto.startedAt) - (i + 1) * 3600_000).toISOString() });
			});
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			expect(page.querySelectorAll(".cp-focus-rec").length).toBe(50);
			await pressButton(page, "Show more");
			await openSets(page);
			expect(page.querySelectorAll(".cp-focus-rec").length).toBe(55);
			expect(page.querySelector(".cp-focus-more")).toBeNull();
		});

		it("#240: Show more keeps each set's state", async () => {
			// Seeded before the page opens, so no set of it was ever the running one.
			const h = await appHarness();
			await h.app.focus.start(cfg(), null);
			await tickFor({ h }, 60);
			const proto = [...h.app.store.state.focusSessions.values()][0]!;
			await h.app.store.run("Edit focus record", (tx) => {
				for (let i = 0; i < 54; i++) tx.put("focusSessions", { ...proto, id: `bulk-${i}`, setId: `bulk-set-${i}`, startedAt: new Date(Date.parse(proto.startedAt) - (i + 1) * 3600_000).toISOString() });
			});
			const m = await mountApp({}, { harness: h });
			await settle();
			const page = await openFocus(m);
			const heads = () => [...page.querySelectorAll<HTMLButtonElement>(".cp-focus-set-head")];
			expect(heads().length).toBe(50);
			expect(heads().every((h) => h.getAttribute("aria-expanded") === "false")).toBe(true);
			const opened = heads()[0]!;
			await click(opened);
			await pressButton(page, "Show more");
			expect(heads().length).toBe(55);
			expect(opened.isConnected).toBe(true);
			expect(opened.getAttribute("aria-expanded")).toBe("true");
			expect(heads().filter((h) => h.getAttribute("aria-expanded") === "true")).toEqual([opened]);
		});
	});

	describe("round menu", () => {
		async function withTask(m: AppMount) {
			const task = (await m.h.app.tasks.create({ title: "Menu task" })).task;
			await finishedRound(m, task.id);
			await settle();
			return task;
		}
		const openMenu = async (page: HTMLElement, m: AppMount) => {
			await openSets(page);
			await click(page.querySelector(".cp-focus-rec .cp-icon-button"));
			return m.host.menus.at(-1)!;
		};

		it("with a task: Change task…, Remove task, then Delete record in warning style", async () => {
			const m = await mountApp();
			await withTask(m);
			const page = await openFocus(m);
			const menu = await openMenu(page, m);
			expect(menuTitles(menu)).toEqual(["Change task…", "Remove task", "Delete record"]);
			expect(menu.indexOf("separator")).toBe(2);
			expect(menuItem(menu, "Delete record").warning).toBe(true);
		});

		type Notify = { notifyUndo(message: string, label: string): void };

		it("Change task… picks another task and Remove task clears it, each with an Undo notice labelled as the store write", async () => {
			const m = await mountApp();
			await withTask(m);
			const other = (await m.h.app.tasks.create({ title: "Other" })).task;
			const notify = vi.spyOn(m.host as unknown as Notify, "notifyUndo");
			const page = await openFocus(m);
			menuItem(await openMenu(page, m), "Change task…").run();
			await settle();
			await click(pickerRow(page, other.id));
			expect([...m.h.app.store.state.focusSessions.values()][0]?.taskId).toBe(other.id);
			expect(notify).toHaveBeenCalledTimes(1);
			expect(notify.mock.calls[0]![1]).toBe("Assign focus record");
			expect(m.h.app.store.undoLabel).toBe("Assign focus record");
			menuItem(await openMenu(page, m), "Remove task").run();
			await settle();
			expect([...m.h.app.store.state.focusSessions.values()][0]?.taskId).toBeNull();
			expect(text(page, ".cp-focus-set-name")).toBe("No task");
			expect(notify).toHaveBeenCalledTimes(2);
			expect(notify.mock.calls[1]![1]).toBe(m.h.app.store.undoLabel);
			await expect(m.host.undoButtons.at(-1)!()).resolves.toBe(true);
			await settle();
			expect([...m.h.app.store.state.focusSessions.values()][0]?.taskId).toBe(other.id);
		});

		describe("the picker of a round", () => {
			const isOpen = (page: HTMLElement) => page.querySelector(".cp-picker-pop") !== null;
			/** A round on "Menu task", its picker open from the menu, beside "Quarterly report" with a subtask. */
			async function openPicker() {
				const m = await mountApp();
				const task = await withTask(m);
				const parent = (await m.h.app.tasks.create({ title: "Quarterly report" })).task;
				const sub = (await m.h.app.tasks.create({ title: "Collect the numbers", parentId: parent.id })).task;
				const page = await openFocus(m);
				menuItem(await openMenu(page, m), "Change task…").run();
				await settle();
				expect(isOpen(page)).toBe(true);
				const session = () => [...m.h.app.store.state.focusSessions.values()][0];
				return { m, task, sub, page, session, round: q(page, ".cp-focus-rec"), more: q(page, ".cp-focus-round-more") };
			}

			it("#4: offers the open tasks and subtasks, with the round's own task chosen, and assigns a subtask", async () => {
				const { m, sub, page, session, round, more } = await openPicker();
				expect(q(page, ".cp-picker-pop").parentElement).toBe(round);
				expect([document.activeElement, pickerField(page).placeholder]).toEqual([pickerField(page), "Find a task"]);
				expect(pickerTexts(page)).toEqual(["Quarterly report › Collect the numbers", "Menu task", "Quarterly report"]);
				expect(q(page, '.cp-picker-pop [aria-selected="true"] .cp-opt-label').textContent).toBe("Menu task");
				await click(pickerRow(page, sub.id));
				await settle();
				expect([session()?.taskId, m.h.app.store.undoLabel, isOpen(page), document.activeElement]).toEqual([sub.id, "Assign focus record", false, more]);
			});

			it("#4: its own task picked again writes nothing", async () => {
				const { m, task, page, session } = await openPicker();
				const assign = vi.spyOn(m.h.app.focus, "assign");
				await click(pickerRow(page, task.id));
				expect([assign.mock.calls, session()?.taskId, isOpen(page)]).toEqual([[], task.id, false]);
			});

			it("#4: Escape gives the focus back to the button of the menu", async () => {
				const { page, more } = await openPicker();
				await pressKey(pickerField(page), "Escape");
				expect([isOpen(page), document.activeElement]).toEqual([false, more]);
			});

			it.each([".cp-focus-round-name", ".cp-focus-round-more"])("#4: a press on the rest of the round (%s) closes it, as the menu opened it and not a part of the round", async (part) => {
				const { page, round } = await openPicker();
				q(round, part).dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
				await new Promise((r) => setTimeout(r, 0));
				await settle();
				expect(isOpen(page)).toBe(false);
			});

			it("#4: a record deleted meanwhile closes it", async () => {
				const { m, page, session } = await openPicker();
				await m.h.app.focus.deleteRecord(session()!.id);
				await settle();
				expect([isOpen(page), page.querySelector(".cp-focus-rec")]).toEqual([false, null]);
			});
		});

		it("Delete record removes it and the Undo notice carries the store's label; Undo brings it back", async () => {
			const m = await mountApp();
			await withTask(m);
			const notify = vi.spyOn(m.host as unknown as { notifyUndo(message: string, label: string): void }, "notifyUndo");
			const page = await openFocus(m);
			menuItem(await openMenu(page, m), "Delete record").run();
			await settle();
			expect(m.h.app.store.state.focusSessions.size).toBe(0);
			expect(page.querySelector(".cp-focus-set")).toBeNull();
			expect(notify).toHaveBeenCalledTimes(1);
			const label = notify.mock.calls[0]![1];
			expect(label).toBe("Delete focus record");
			expect(m.h.app.store.undoLabel).toBe(label);
			await expect(m.host.undoButtons.at(-1)!()).resolves.toBe(true);
			await settle();
			expect(m.h.app.store.state.focusSessions.size).toBe(1);
			expect(page.querySelectorAll(".cp-focus-set").length).toBe(1);
		});
	});

	describe("round menu while read-only", () => {
		it("offers no round actions", async () => {
			const m = await mountApp();
			await finishedRound(m, null);
			await settle();
			const page = await openFocus(m);
			await openSets(page);
			expect(page.querySelector(".cp-focus-rec .cp-focus-round-more")).not.toBeNull();
			await makeReadOnly(m.h);
			m.h.app.store.notifyStatus();
			await settle();
			expect(page.querySelector(".cp-focus-rec")).not.toBeNull();
			expect(page.querySelector(".cp-focus-rec .cp-focus-round-more")).toBeNull();
		});
	});

	describe("Finish", () => {
		it("shows beside Stop during a focus round only, and moves to the break with a completed record", async () => {
			const m = await mountApp();
			const page = await openFocus(m);
			expect(buttonByText(page, "Finish")).toBeUndefined();
			await pressButton(page, "Start focus");
			await tickFor(m, 120);
			const names = [...page.querySelectorAll(".cp-focus-controls .cp-focus-ctl")].map((e) => e.textContent?.trim());
			expect(names).toEqual(["Pause", "Finish", "Stop"]);
			await pressButton(page, "Finish");
			expect(m.h.app.focus.timer()?.phase).toBe("short-break");
			expect([...m.h.app.store.state.focusSessions.values()][0]?.status).toBe("completed");
			expect(buttonByText(page, "Finish")).toBeUndefined();
			const breakNames = [...page.querySelectorAll(".cp-focus-controls .cp-focus-ctl")].map((e) => e.textContent?.trim());
			expect(breakNames).toEqual(["Pause", "Skip break", "Stop"]);
		});

		it("is hidden while the recovery banner waits", async () => {
			const m = await mountApp();
			await m.h.app.focus.start(cfg(1, 600), null);
			await tickFor(m, 30);
			m.h.clock.advance(5 * 60_000);
			await m.h.app.focus.open();
			const page = await openFocus(m);
			expect(buttonByText(page, "Finish")).toBeUndefined();
		});
	});

	describe("task entry points", () => {
		it.each<{ name: string; plannedDurationMin: number | null; line: string }>([
			{ name: "without a planned duration", plannedDurationMin: null, line: "Focused: 1m" },
			{ name: "with a planned duration", plannedDurationMin: 90, line: "Focused: 1m of 1h 30m planned" },
		])("#247: the details say the time focused after the subtasks, $name, and nothing before any", async (c) => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Deep work", scheduled: { kind: "date", date: "2026-10-01" }, plannedDurationMin: c.plannedDurationMin })).task;
			await settle();
			await click(m.root.querySelector(".cp-tasks .cp-task-row .cp-task-title"));
			expect(m.root.querySelector(".cp-details .cp-focus-total")).toBeNull();
			await finishedRound(m, task.id);
			const total = m.root.querySelector(".cp-details-scroll > .cp-focus-total")!;
			expect(total.textContent).toBe(c.line);
			expect(total.querySelector("strong")?.textContent).toBe("1m");
			expect(total.previousElementSibling?.querySelector(".cp-add-subtask")).not.toBeNull();
		});

		it("a row shows a focus chip once the task has focus time, computing the totals once per state", async () => {
			const m = await mountApp();
			const one = (await m.h.app.tasks.create({ title: "Chip task", scheduled: { kind: "date", date: "2026-10-01" } })).task;
			await m.h.app.tasks.create({ title: "Plain task", scheduled: { kind: "date", date: "2026-10-01" } });
			await settle();
			const rows = () => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")];
			expect(m.root.querySelector(".cp-meta-focus")).toBeNull();
			await finishedRound(m, one.id);
			const chip = rows().find((r) => r.textContent?.includes("Chip task"))!.querySelector(".cp-meta-focus")!;
			expect(chip.querySelector('[aria-hidden="true"]:not([data-icon])')?.textContent?.trim()).toBe("1m");
			expect(chip.querySelector(".cp-sr-only")?.textContent).toBe("1m focused");
			expect(rows().find((r) => r.textContent?.includes("Plain task"))!.querySelector(".cp-meta-focus")).toBeNull();
		});

		it("the row menu has Start focus", async () => {
			const m = await mountApp();
			const task = (await m.h.app.tasks.create({ title: "Menu task", scheduled: { kind: "date", date: "2026-10-01" } })).task;
			await settle();
			const startFocus = vi.fn(async () => undefined);
			m.host.startFocus = startFocus;
			m.root.querySelector(".cp-tasks .cp-task-row")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
			await settle();
			menuItem(m.host.menus.at(-1), "Start focus").run();
			expect(startFocus).toHaveBeenCalledWith(task.id);
		});
	});

	describe("useFocus", () => {
		it("unsubscribes from the bus when the component unmounts", async () => {
			const m = await mountApp();
			const offs: ReturnType<typeof vi.fn>[] = [];
			const bus = m.h.app.focus.bus;
			const original = bus.on.bind(bus);
			Object.assign(bus, {
				on: (event: never, listener: never) => {
					const off = vi.fn(original(event, listener));
					offs.push(off);
					return off;
				},
			});
			const root = document.createElement("div");
			function Probe() {
				useFocus(m.host, true);
				return <span />;
			}
			render(<Probe />, root);
			await settle();
			expect(offs.length).toBeGreaterThan(0);
			expect(offs.every((o) => o.mock.calls.length === 0)).toBe(true);
			render(null, root);
			expect(offs.every((o) => o.mock.calls.length === 1)).toBe(true);
		});
	});
});

describe("the set line", () => {
	it("writes the minutes as every duration is written", () => {
		const root = mountNode(<SetLine minutes={{ rounds: 2, focusMin: 90, breakMin: 5, longBreakMin: 15 }} />);
		expect(root.textContent).toBe("2 rounds · 1h 30m focus · 5m break");
		unmountAll();
	});
});

describe("focus minutes stepper", () => {
	// Issue 23: stepping the focus minutes down from a value that is not a multiple of 5 lands on the multiple of 5 below.

	/** The value one click gives, within 1..120. */
	const down = (value: number) => Math.max(1, value - stepFor(value, -1, true));
	const up = (value: number) => Math.min(120, value + stepFor(value, 1, true));

	it("steps by 5, by 1 at or below 5, and down from a value that is not a multiple of 5 to the multiple below; a field that is not coarse steps by 1", () => {
		const steps: ["down" | "up", number, number][] = [
			["down", 7, 5],
			["down", 6, 5],
			["down", 9, 5],
			["down", 11, 10],
			["down", 5, 4],
			["down", 4, 3],
			["down", 1, 1],
			["down", 25, 20],
			["down", 10, 5],
			["up", 3, 4],
			["up", 4, 5],
			["up", 5, 10],
			["up", 7, 12],
		];
		for (const [way, from, to] of steps) expect((way === "down" ? down : up)(from), `${way} from ${from}`).toBe(to);
		expect(stepFor(6, -1, false)).toBe(1);
		expect(stepFor(6, 1, false)).toBe(1);
	});
});
