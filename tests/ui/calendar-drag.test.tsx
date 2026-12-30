// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { movedDate, noted, rule } from "../domain/recurrence-fixtures";
import { escapeRegExp } from "../helpers";
import { storeOverride } from "../app/harness";
import { type AppMount, at, byLabel, click, day, dragTo, keydown, mountApp, pointer, recordNotices, rect, releaseAt, settle, taskOf } from "./app-helpers";
import { cal, cell, crowd, dayWidth, entries, entry, foldButtons, foldList, foldRow, openCalendar, stubMonth, stubWeek } from "./calendar-helpers";
import { recordChoices } from "./repeat-helpers";
import { css, cssBlock, cssSection } from "./styles-helpers";
import { useOldSeries } from "../app/old-series";

// Calendar drag and drop. happy-dom has no layout, so the day columns,
// all-day cells and month cells get fake rectangles: column i is x 100 i to 100 i + 100, minute m of a
// column is y = m * 48 / 60 (HOUR_PX), the all-day row is y -100 to -50, the sticky header ends at -50.

afterEach(() => {
	vi.useRealTimers();
});

const y = (min: number) => (min * 48) / 60;
/** Column center x for the i-th visible day (Mon 2026-09-28 is 0). */
const colX = (i: number) => 100 * i + 50;

type Pt = { x: number; y: number };
const down = (el: Element, p: Pt, init?: { button?: number; pointerType?: string }) => el.dispatchEvent(pointer("pointerdown", p.x, p.y, init));
const move = (el: Element, p: Pt) => el.dispatchEvent(pointer("pointermove", p.x, p.y));
const up = (el: Element, p: Pt) => el.dispatchEvent(pointer("pointerup", p.x, p.y));
const details = (m: AppMount) => cal(m.root).querySelector(".cp-details");
const ghost = (m: AppMount) => cal(m.root).querySelector<HTMLElement>(".cp-cal-ghost");

async function seed(m: AppMount) {
	const T = m.h.app.tasks;
	await T.create({ title: "Dentist", scheduled: day("2026-10-01") });
	await T.create({ title: "Standup", scheduled: at("2026-10-01", "19:00"), plannedDurationMin: 45 });
	await T.create({ title: "Quick call", scheduled: at("2026-10-02", "09:00") });
	await T.create({ title: "Report", deadline: day("2026-10-03") });
	await settle();
}

async function weekReady(m: AppMount) {
	await seed(m);
	await openCalendar(m);
	stubWeek(m.root);
}

/** Thursday 2026-10-01 is column 3 of the Monday-first week, Friday 4, Saturday 5. */
const THU = 3;
const FRI = 4;
const SAT = 5;

describe("week: move a timed block", () => {
	useOldSeries();

	it("#132: a task that starts repeating during the drag is not moved", async () => {
		const m = await mountApp();
		await weekReady(m);
		const id = taskOf(m, "Standup").id;
		const update = vi.spyOn(m.h.app.tasks, "update");
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: y(19 * 60 + 10) }, { x: colX(FRI), y: y(19 * 60 + 10) + 60 }, false);
		await m.h.app.recurrence.setRepeat(id, { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null });
		const series = taskOf(m, "Standup");
		up(block, { x: colX(FRI), y: y(19 * 60 + 10) + 60 });
		await settle();
		expect(update).not.toHaveBeenCalled();
		expect(taskOf(m, "Standup")).toBe(series);
	});

	it.each([
		{ name: "was deleted", change: (m: AppMount, id: string) => m.h.app.tasks.delete(id) },
		{ name: "stopped repeating", change: (m: AppMount, id: string) => m.h.app.recurrence.setRepeat(id, null) },
		{ name: "had that date completed", change: (m: AppMount, id: string) => m.h.app.recurrence.complete(id, "2026-10-01") },
	])("#13: a repeating task that $name during the drag is not moved", async ({ change }) => {
		const m = await mountApp();
		const { asked } = recordChoices(m.host);
		const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: at("2026-10-01", "19:00"), repeat: { rule: rule({ freq: "weekly" }) } });
		await openCalendar(m);
		stubWeek(m.root);
		const block = entry(cal(m.root), "Gym", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: y(19 * 60 + 10) }, { x: colX(FRI), y: y(19 * 60 + 10) }, false);
		await change(m, task.id);
		const { state } = m.h.app.store;
		up(block, { x: colX(FRI), y: y(19 * 60 + 10) });
		await settle();
		expect(m.h.app.store.state).toBe(state);
		expect([asked, m.host.messages]).toEqual([[], []]);
	});

	it("moves to another day and slot, keeps the duration, one update and one undo entry", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const undoNotice = vi.spyOn(m.host, "notifyUndo");
		const id = taskOf(m, "Standup").id;
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		// 60 px is 75 minutes: 19:00 + 75 = 20:15.
		await dragTo(block, { x: colX(THU), y: y(19 * 60 + 10) }, { x: colX(FRI), y: y(19 * 60 + 10) + 60 });
		expect(update).toHaveBeenCalledTimes(1);
		const after = taskOf(m, "Standup");
		expect(after.id).toBe(id);
		expect(after.scheduled).toEqual(at("2026-10-02", "20:15"));
		expect(after.plannedDurationMin).toBe(45);
		expect(undoNotice).toHaveBeenCalledWith('Moved "Standup".', "Edit task", expect.any(Number));
		expect(details(m)).toBeNull();
		await expect(m.host.undoButtons.at(-1)!()).resolves.toBe(true);
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-01", "19:00"));
	});

	it("shows the ghost with its time, dims the original and marks the target column while moving", async () => {
		const m = await mountApp();
		await weekReady(m);
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(FRI), y: 960 }, false);
		const g = ghost(m)!;
		expect(g.textContent).toBe("20:15–21:00");
		expect(g.closest<HTMLElement>(".cp-cal-daycol")!.dataset.date).toBe("2026-10-02");
		expect(g.style.getPropertyValue("--cp-start")).toBe("1215");
		expect(g.style.getPropertyValue("--cp-len")).toBe("45");
		expect(block.classList.contains("is-dragging")).toBe(true);
		expect(cell(cal(m.root), "daycol", "2026-10-02").classList.contains("is-drop-target")).toBe(true);
		expect(cal(m.root).classList.contains("is-dragging")).toBe(true);
		up(block, { x: colX(FRI), y: 960 });
		await settle();
		expect(ghost(m)).toBeNull();
		expect(cal(m.root).querySelector(".is-dragging")).toBeNull();
		expect(cal(m.root).querySelector(".is-drop-target")).toBeNull();
	});

	it("re-anchors a task stored in another zone to the display zone", async () => {
		const m = await mountApp();
		await seed(m);
		// 09:00 in New York (EDT) is 15:00 in Berlin on the same Thursday.
		await m.h.app.tasks.create({ title: "Overseas", scheduled: at("2026-10-01", "09:00", "America/New_York"), plannedDurationMin: 60 });
		await openCalendar(m);
		stubWeek(m.root);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const block = entry(cal(m.root), "Overseas", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: y(15 * 60 + 10) }, { x: colX(FRI), y: y(15 * 60 + 10) });
		expect(update).toHaveBeenCalledTimes(1);
		expect(taskOf(m, "Overseas").scheduled).toEqual(at("2026-10-02", "15:00"));
	});

	it("a drop that changes nothing writes nothing", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const undoNotice = vi.spyOn(m.host, "notifyUndo");
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		// Past the 4 px threshold but 5 px is 6 minutes, which snaps back to 19:00.
		await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(THU), y: 905 });
		expect(update).not.toHaveBeenCalled();
		expect(undoNotice).not.toHaveBeenCalled();
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-01", "19:00"));
		expect(details(m)).toBeNull();
	});

	it("clamps at 23:45", async () => {
		const m = await mountApp();
		await weekReady(m);
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(THU), y: 900 + 600 });
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-01", "23:45"));
	});

	it("either half of a split block moves the whole task", async () => {
		const m = await mountApp();
		await seed(m);
		await m.h.app.tasks.create({ title: "Night shift", scheduled: at("2026-10-01", "23:00"), plannedDurationMin: 120 });
		await openCalendar(m);
		stubWeek(m.root);
		const halves = entries(cal(m.root), "Night shift", ".cp-cal-daycol");
		expect(halves).toHaveLength(2);
		const continued = halves.find((b) => b.closest<HTMLElement>(".cp-cal-daycol")!.dataset.date === "2026-10-02")!;
		// Drag the Friday half to Saturday: the whole task moves one day.
		await dragTo(continued, { x: colX(FRI), y: 20 }, { x: colX(SAT), y: 20 });
		expect(taskOf(m, "Night shift").scheduled).toEqual(at("2026-10-02", "23:00"));
		expect(taskOf(m, "Night shift").plannedDurationMin).toBe(120);
	});

	it("Escape restores the original, does not reach a parent key handler and does not open the details", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const parentKeys = vi.fn();
		cal(m.root).addEventListener("keydown", parentKeys);
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(FRI), y: 960 }, false);
		expect(ghost(m)).not.toBeNull();
		const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
		block.dispatchEvent(esc);
		await settle();
		expect(parentKeys).not.toHaveBeenCalled();
		expect(ghost(m)).toBeNull();
		expect(block.classList.contains("is-dragging")).toBe(false);
		up(block, { x: colX(FRI), y: 960 });
		block.click();
		await settle();
		expect(update).not.toHaveBeenCalled();
		expect(details(m)).toBeNull();
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-01", "19:00"));
	});

	it("a press under the threshold still opens the details", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		down(block, { x: 350, y: 900 });
		move(block, { x: 352, y: 901 });
		up(block, { x: 352, y: 901 });
		block.click();
		await settle();
		expect(ghost(m)).toBeNull();
		expect(details(m)).not.toBeNull();
		expect(update).not.toHaveBeenCalled();
	});

	it("Enter and Space still open the details", async () => {
		const m = await mountApp();
		await weekReady(m);
		keydown(entry(cal(m.root), "Standup", ".cp-cal-daycol"), "Enter");
		await settle();
		expect(details(m)).not.toBeNull();
	});

	it("an unmount cancels an active drag", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(FRI), y: 960 }, false);
		m.unmount();
		up(block, { x: colX(FRI), y: 960 });
		await settle();
		expect(update).not.toHaveBeenCalled();
	});
});

describe("week: resize", () => {
	const handle = (b: Element) => b.querySelector<HTMLElement>(".cp-cal-resize");

	it("sets the duration from the snapped end, keeps the start, and is one update", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const undoNotice = vi.spyOn(m.host, "notifyUndo");
		const h = handle(entry(cal(m.root), "Standup", ".cp-cal-daycol"))!;
		// The block ends at 19:45; drag the edge to 20:30, so the duration is 90.
		await dragTo(h, { x: colX(THU), y: y(19 * 60 + 45) - 2 }, { x: colX(THU), y: y(20 * 60 + 30) });
		expect(update).toHaveBeenCalledTimes(1);
		const after = taskOf(m, "Standup");
		expect(after.plannedDurationMin).toBe(90);
		expect(after.scheduled).toEqual(at("2026-10-01", "19:00"));
		expect(undoNotice).toHaveBeenCalledWith('Changed the length of "Standup".', "Edit task", expect.any(Number));
		expect(details(m)).toBeNull();
	});

	it("#132: a drop reads the task as it is at the drop, not as it was when the drag began", async () => {
		const m = await mountApp();
		await weekReady(m);
		const id = taskOf(m, "Standup").id;
		const h = handle(entry(cal(m.root), "Standup", ".cp-cal-daycol"))!;
		await dragTo(h, { x: colX(THU), y: y(19 * 60 + 45) - 2 }, { x: colX(THU), y: y(19 * 60 + 45) }, false);
		// A sync makes it an hour long while its edge is dragged back to 19:45.
		await m.h.app.tasks.update(id, { plannedDurationMin: 60 });
		await settle();
		up(h, { x: colX(THU), y: y(19 * 60 + 45) });
		await settle();
		expect(taskOf(m, "Standup").plannedDurationMin).toBe(45);
	});

	it("shows the ghost with the new range while resizing", async () => {
		const m = await mountApp();
		await weekReady(m);
		const h = handle(entry(cal(m.root), "Standup", ".cp-cal-daycol"))!;
		await dragTo(h, { x: colX(THU), y: y(19 * 60 + 45) - 2 }, { x: colX(THU), y: y(20 * 60 + 30) }, false);
		expect(ghost(m)!.textContent).toBe("19:00–20:30");
		expect(ghost(m)!.classList.contains("is-resize")).toBe(true);
		up(h, { x: colX(THU), y: y(20 * 60 + 30) });
		await settle();
	});

	it("is at least 15 minutes and clamps at 24:00", async () => {
		const m = await mountApp();
		await weekReady(m);
		const h = () => handle(entry(cal(m.root), "Standup", ".cp-cal-daycol"))!;
		await dragTo(h(), { x: colX(THU), y: y(19 * 60 + 45) - 2 }, { x: colX(THU), y: y(18 * 60) });
		expect(taskOf(m, "Standup").plannedDurationMin).toBe(15);
		stubWeek(m.root);
		await dragTo(h(), { x: colX(THU), y: y(19 * 60 + 15) - 2 }, { x: colX(THU), y: y(30 * 60) });
		expect(taskOf(m, "Standup").plannedDurationMin).toBe(5 * 60 + 0);
	});

	it("a block without a duration gains one", async () => {
		const m = await mountApp();
		await weekReady(m);
		expect(taskOf(m, "Quick call").plannedDurationMin).toBeNull();
		const h = handle(entry(cal(m.root), "Quick call", ".cp-cal-daycol"))!;
		// Drawn 30 minutes tall (09:00 to 09:30); drag the edge to 10:00.
		await dragTo(h, { x: colX(FRI), y: y(9 * 60 + 30) - 2 }, { x: colX(FRI), y: y(10 * 60) });
		expect(taskOf(m, "Quick call").plannedDurationMin).toBe(60);
		expect(taskOf(m, "Quick call").scheduled).toEqual(at("2026-10-02", "09:00"));
	});

	it("no half of a block that runs past midnight has a handle; the handle is decorative", async () => {
		const m = await mountApp();
		await seed(m);
		await m.h.app.tasks.create({ title: "Night shift", scheduled: at("2026-10-01", "23:00"), plannedDurationMin: 120 });
		await openCalendar(m);
		const halves = entries(cal(m.root), "Night shift", ".cp-cal-daycol");
		expect(halves).toHaveLength(2);
		for (const half of halves) expect(handle(half)).toBeNull();
		// A block that ends exactly at midnight does not continue: it keeps its handle.
		await m.h.app.tasks.create({ title: "Late", scheduled: at("2026-10-02", "23:00"), plannedDurationMin: 60 });
		await settle();
		expect(handle(entry(cal(m.root), "Late", ".cp-cal-daycol"))).not.toBeNull();
		const h = handle(entry(cal(m.root), "Standup", ".cp-cal-daycol"))!;
		expect(h.getAttribute("aria-hidden")).toBe("true");
		expect(h.hasAttribute("tabindex")).toBe(false);
		expect(h.hasAttribute("aria-label")).toBe(false);
		// Date entries and deadline flags have none either.
		expect(cal(m.root).querySelector(".cp-cal-allday-cell .cp-cal-resize")).toBeNull();
	});
});

describe("#339: a crowded hour", () => {
	/** Five tasks at 21:00 on Thursday: "Crowd 1" to "Crowd 3" are drawn, the others are in the "+2". In narrow days only "Crowd 1" is. */
	async function crowdReady(isNarrow = false) {
		if (isNarrow) dayWidth(100);
		const m = await mountApp();
		await crowd(m, 5);
		await openCalendar(m);
		stubWeek(m.root);
		return m;
	}
	const NINE_PM = y(21 * 60);
	const noDrag = (m: AppMount) => expect([ghost(m), cal(m.root).classList.contains("is-dragging"), cal(m.root).querySelector(".is-dragging, .is-drop-target")]).toEqual([null, false, null]);

	describe.each([["wide", false], ["narrow", true]])("in %s days", (_form, isNarrow) => {
		it.each<[string, (m: AppMount) => Promise<Element> | Element]>([
			["the +k", (m) => foldButtons(m.root)[0]!],
			["a row of its list, of a task that is folded", async (m) => {
				await click(foldButtons(m.root)[0]);
				return foldRow(m.root, "Crowd 5");
			}],
			["a row of its list, of a task that is drawn", async (m) => {
				await click(foldButtons(m.root)[0]);
				return foldRow(m.root, "Crowd 1");
			}],
		])("a press on %s that moves the pointer drags and changes nothing", async (_name, target) => {
			const m = await crowdReady(isNarrow);
			const el = await target(m);
			const { state } = m.h.app.store;
			await dragTo(el, { x: colX(THU) + 40, y: NINE_PM + 8 }, { x: colX(SAT), y: y(9 * 60) }, false);
			noDrag(m);
			expect(el.querySelector(".cp-cal-resize")).toBeNull();
			await releaseAt(el, { x: colX(SAT), y: y(9 * 60) });
			noDrag(m);
			expect(m.h.app.store.state).toBe(state);
		});

		it.each(isNarrow ? ["Crowd 1"] : ["Crowd 1", "Crowd 2", "Crowd 3"])("the drawn block %s moves alone", async (name) => {
			const m = await crowdReady(isNarrow);
			const update = vi.spyOn(m.h.app.tasks, "update");
			await dragTo(entry(cal(m.root), name, ".cp-cal-daycol"), { x: colX(THU), y: NINE_PM + 10 }, { x: colX(FRI), y: NINE_PM + 10 - 48 });
			expect(update).toHaveBeenCalledTimes(1);
			expect(taskOf(m, name).scheduled).toEqual(at("2026-10-02", "20:00"));
			const others = ["Crowd 1", "Crowd 2", "Crowd 3", "Crowd 4", "Crowd 5"].filter((n) => n !== name);
			expect(others.map((n) => taskOf(m, n).scheduled)).toEqual(Array(4).fill(at("2026-10-01", "21:00")));
			// Four are left at that time: wide days draw them all again, narrow ones fold three.
			expect([foldButtons(m.root).length, cal(m.root).querySelectorAll(".cp-cal-daycol .cp-cal-entry").length]).toEqual(isNarrow ? [1, 2] : [0, 5]);
		});

		it("a drawn block is resized as ever", async () => {
			const m = await crowdReady(isNarrow);
			const handle = entry(cal(m.root), "Crowd 1").querySelector(".cp-cal-resize")!;
			await dragTo(handle, { x: colX(THU), y: y(22 * 60) - 2 }, { x: colX(THU), y: y(22 * 60 + 30) });
			expect([taskOf(m, "Crowd 1").plannedDurationMin, taskOf(m, "Crowd 2").plannedDurationMin]).toEqual([90, 60]);
		});
	});

	it.each<[string, (el: Element) => Promise<void>, string]>([
		["the drop", (el) => releaseAt(el, { x: colX(FRI), y: NINE_PM + 10 - 48 }), "2026-10-02T20:00"],
		["Escape", async (el) => {
			keydown(document.body, "Escape");
			await releaseAt(el, { x: colX(FRI), y: NINE_PM + 10 - 48 });
		}, "2026-10-01T21:00"],
	])("days that get narrow during a drag stay as they are until %s", async (_name, end, start) => {
		const days = dayWidth(200);
		const m = await crowdReady();
		const update = vi.spyOn(m.h.app.tasks, "update");
		// Narrow days fold this one: gone from the page, it would end the drag.
		const block = entry(cal(m.root), "Crowd 3");
		await dragTo(block, { x: colX(THU), y: NINE_PM + 10 }, { x: colX(FRI), y: NINE_PM + 10 - 48 }, false);
		await days.to(m.root, 100);
		expect([block.isConnected, foldButtons(m.root)[0]!.textContent, ghost(m) !== null]).toEqual([true, expect.stringContaining("+2"), true]);
		await end(block);
		noDrag(m);
		expect(update).toHaveBeenCalledTimes(start.endsWith("20:00") ? 1 : 0);
		expect(taskOf(m, "Crowd 3").scheduled).toMatchObject({ local: start });
		expect(["Crowd 1", "Crowd 2", "Crowd 4", "Crowd 5"].map((n) => taskOf(m, n).scheduled)).toEqual(Array(4).fill(at("2026-10-01", "21:00")));
		// Now they are narrow.
		expect(foldButtons(m.root)[0]!.textContent).toContain(start.endsWith("20:00") ? "+3" : "+4");
	});

	it("a task dropped on the +k goes to that day and time, also into the +k, and can be undone", async () => {
		const m = await crowdReady();
		const notices = recordNotices(m.host);
		await m.h.app.tasks.create({ title: "Quick call", scheduled: at("2026-10-02", "09:00"), plannedDurationMin: 30 });
		await settle();
		// The strip of the "+k" is the right end of the column.
		await dragTo(entry(cal(m.root), "Quick call"), { x: colX(FRI), y: y(9 * 60) + 4 }, { x: 100 * THU + 95, y: NINE_PM + 4 });
		expect(taskOf(m, "Quick call").scheduled).toEqual(at("2026-10-01", "21:00"));
		expect(entries(cal(m.root), "Quick call")).toEqual([]);
		expect(foldButtons(m.root)[0]!.textContent).toContain("+3");
		expect(notices.map((n) => n.message)).toEqual(['Moved "Quick call".']);
		await m.host.undoButtons.at(-1)!();
		expect(taskOf(m, "Quick call").scheduled).toEqual(at("2026-10-02", "09:00"));
	});

	it.each(["pointermove", "pointerup", "lostpointercapture"])("a block that folds into the +k while it is dragged ends the drag and writes nothing (%s)", async (next) => {
		const m = await crowdReady();
		const block = entry(cal(m.root), "Crowd 3");
		await dragTo(block, { x: colX(THU), y: NINE_PM + 10 }, { x: colX(FRI), y: NINE_PM + 10 }, false);
		expect(ghost(m)).not.toBeNull();
		// A sync brings a longer task at that time: it takes the first column, and the dragged block has none any more.
		await crowd(m, 1, { plannedDurationMin: 90 }, "Longer");
		expect([block.isConnected, entries(cal(m.root), "Crowd 3")]).toEqual([false, []]);
		const { state } = m.h.app.store;
		// The block is gone: what the pointer does next reaches only the page.
		document.dispatchEvent(pointer(next, colX(FRI), NINE_PM + 60));
		await settle();
		noDrag(m);
		document.dispatchEvent(pointer("pointerup", colX(FRI), NINE_PM + 60));
		await settle();
		expect(m.h.app.store.state).toBe(state);
		expect([foldList(m.root), details(m)]).toEqual([null, null]);
	});
});

describe("week: all-day entries and refused drops", () => {
	it("a date entry moves between all-day cells and stays date-only", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const pill = entry(cal(m.root), "Dentist", ".cp-cal-allday-cell");
		await dragTo(pill, { x: colX(THU), y: -75 }, { x: colX(SAT), y: -75 });
		expect(update).toHaveBeenCalledTimes(1);
		expect(taskOf(m, "Dentist").scheduled).toEqual(day("2026-10-03"));
		expect(details(m)).toBeNull();
	});

	it("marks the target all-day cell while moving", async () => {
		const m = await mountApp();
		await weekReady(m);
		const pill = entry(cal(m.root), "Dentist", ".cp-cal-allday-cell");
		await dragTo(pill, { x: colX(THU), y: -75 }, { x: colX(SAT), y: -75 }, false);
		expect(cell(cal(m.root), "allday-cell", "2026-10-03").classList.contains("is-drop-target")).toBe(true);
		expect(pill.classList.contains("is-dragging")).toBe(true);
		up(pill, { x: colX(SAT), y: -75 });
		await settle();
	});

	it("refuses a timed block on the all-day row", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(FRI), y: -75 }, false);
		expect(cell(cal(m.root), "allday-cell", "2026-10-02").classList.contains("is-drop-refused")).toBe(true);
		expect(ghost(m)).toBeNull();
		up(block, { x: colX(FRI), y: -75 });
		block.click();
		await settle();
		expect(update).not.toHaveBeenCalled();
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-01", "19:00"));
		expect(cal(m.root).querySelector(".is-drop-refused")).toBeNull();
	});

	it("refuses a date entry on the hour grid", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const pill = entry(cal(m.root), "Dentist", ".cp-cal-allday-cell");
		await dragTo(pill, { x: colX(THU), y: -75 }, { x: colX(FRI), y: 500 }, false);
		expect(cell(cal(m.root), "daycol", "2026-10-02").classList.contains("is-drop-refused")).toBe(true);
		up(pill, { x: colX(FRI), y: 500 });
		await settle();
		expect(update).not.toHaveBeenCalled();
		expect(taskOf(m, "Dentist").scheduled).toEqual(day("2026-10-01"));
	});

	it("deadline flags do not drag", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const flag = entry(cal(m.root), "Report", ".cp-cal-allday-cell");
		down(flag, { x: colX(SAT), y: -75 });
		move(flag, { x: colX(SAT) + 20, y: -75 });
		move(flag, { x: colX(SAT) + 100, y: -75 });
		await settle();
		expect(flag.classList.contains("is-dragging")).toBe(false);
		up(flag, { x: colX(SAT) + 100, y: -75 });
		flag.click();
		await settle();
		expect(update).not.toHaveBeenCalled();
		expect(details(m)).not.toBeNull();
	});
});

describe("dates of a repeating task", () => {
	useOldSeries();

	// "Gym" repeats every Monday and Friday from Monday 2026-09-28, which is done: Friday Oct 2 is current, Monday Oct 5 comes.
	async function gym(time: string | null, mode: "Week" | "Month" = "Week") {
		const m = await mountApp();
		const choices = recordChoices(m.host);
		const notices = recordNotices(m.host);
		const spec = time === null ? day("2026-09-28") : at("2026-09-28", time);
		const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: spec, repeat: { rule: rule({ freq: "weekly", weekdays: ["MO", "FR"] }) } });
		await m.h.app.recurrence.complete(task.id, "2026-09-28");
		await openCalendar(m);
		if (mode === "Month") {
			await click([...cal(m.root).querySelectorAll("button")].find((b) => b.textContent === "Month"));
			stubMonth(m.root);
		} else stubWeek(m.root);
		const on = (date: string) => entries(cal(m.root), "Gym").find((e) => e.closest(`[data-date="${date}"]`) !== null)!;
		return { m, id: task.id, ...choices, notices, on, moves: () => [...m.h.app.queryContext().movesOf(task.id)] };
	}
	const refusedDays = (m: AppMount) => [...cal(m.root).querySelectorAll(".is-drop-refused")].map((e) => e.getAttribute("data-date"));
	const monthCell = (i: number) => ({ x: 100 * (i % 7) + 50, y: 100 * Math.floor(i / 7) + 50 });

	it("#13: a coming date moves alone, without a question; only its own entry is dimmed while dragged", async () => {
		const { m, asked, notices, on, moves } = await gym("18:00", "Month");
		const pill = on("2026-10-09");
		// Oct 9 is cell 11 of the Monday-first month that starts on Sep 28; Oct 7 is cell 9.
		await dragTo(pill, monthCell(11), monthCell(9), false);
		expect(entries(cal(m.root), "Gym").filter((e) => e.classList.contains("is-dragging"))).toEqual([pill]);
		await releaseAt(pill, monthCell(9));
		expect([asked, notices]).toEqual([[], [{ message: 'Moved "Gym" to Wed, Oct 7 at 18:00.', label: "Edit task" }]]);
		expect(moves()).toEqual([["2026-10-09", at("2026-10-07", "18:00")]]);
	});

	it("#13: a moved date is dragged from where it stands", async () => {
		const { m, id, on, answer, moves } = await gym("18:00");
		await storeOverride(m.h, movedDate("2026-10-02", at("2026-10-03", "10:00"), id));
		await settle();
		stubWeek(m.root);
		answer.value = "only";
		await dragTo(on("2026-10-03"), { x: colX(SAT), y: y(610) }, { x: colX(FRI), y: y(670) });
		expect(moves()).toEqual([["2026-10-02", at("2026-10-02", "11:00")]]);
	});

	it.each([
		{ name: "the month", time: null, mode: "Month" as const, from: "2026-10-05", points: [monthCell(7), monthCell(11), monthCell(8)] },
		{ name: "the month, a timed one", time: "18:00", mode: "Month" as const, from: "2026-10-05", points: [monthCell(7), monthCell(11), monthCell(8)] },
		{ name: "the all-day row", time: null, mode: "Week" as const, from: "2026-10-02", points: [{ x: colX(FRI), y: -75 }, { x: colX(0), y: -75 }, { x: colX(SAT), y: -75 }] },
		{ name: "the week grid", time: "18:00", mode: "Week" as const, from: "2026-10-02", points: [{ x: colX(FRI), y: y(1090) }, { x: colX(0), y: y(1090) }, { x: colX(SAT), y: y(1090) }] },
	])("#13: in $name a day the date cannot move to is refused while dragging, and the drop there only says why", async ({ time, mode, from, points }) => {
		const { m, asked, notices, on } = await gym(time, mode);
		const [start, bad, good] = points as [Pt, Pt, Pt];
		const { state } = m.h.app.store;
		const el = on(from);
		const choices = vi.spyOn(m.h.app.recurrence, "moveChoices");
		await dragTo(el, start, good, false);
		expect(refusedDays(m)).toEqual([]);
		expect(cal(m.root).querySelectorAll(".is-drop-target")).toHaveLength(1);
		move(el, bad);
		await settle();
		const day = mode === "Month" ? "2026-10-09" : "2026-09-28";
		expect(refusedDays(m)).toEqual([day]);
		expect(cal(m.root).querySelector(".is-drop-target, .cp-cal-ghost")).toBeNull();
		// The rule is asked once per target, not once per pointer move.
		const calls = choices.mock.calls.length;
		for (const dx of [1, 2, 3]) move(el, { x: bad.x + dx, y: bad.y });
		expect(choices.mock.calls.length).toBe(calls);
		await releaseAt(el, bad);
		expect(m.h.app.store.state).toBe(state);
		expect([asked, notices]).toEqual([[], []]);
		expect(m.host.messages).toEqual([mode === "Month" ? "Not possible: the next one is on Oct 9." : "It has to stay after the date before it, Sep 28."]);
	});

	it.each<{ name: string; date: string; from: Pt; setUp?: (m: AppMount, id: string) => Promise<unknown> }>([
		{ name: "a done day", date: "2026-09-28", from: { x: colX(0), y: -75 } },
		{ name: "a missed day", date: "2026-09-28", from: { x: colX(0), y: -75 }, setUp: (m, id) => m.h.app.recurrence.reopen(id, "2026-09-28").then(() => m.h.clock.set("2026-10-03T10:00:00.000Z")) },
		{ name: "a day kept for its note", date: "2026-10-03", from: { x: colX(SAT), y: -75 }, setUp: (m, id) => storeOverride(m.h, noted("2026-10-03", "Plan.md", id)) },
	])("#13: $name does not drag", async ({ date, from, setUp }) => {
		const { m, id, asked, on } = await gym(null);
		await setUp?.(m, id);
		await m.rerender();
		stubWeek(m.root);
		const { state } = m.h.app.store;
		const el = on(date);
		expect(el.classList.contains("is-fixed")).toBe(true);
		await dragTo(el, from, { x: colX(SAT - 1), y: -75 }, false);
		expect(cal(m.root).classList.contains("is-dragging")).toBe(false);
		await releaseAt(el, { x: colX(SAT - 1), y: -75 });
		expect(m.h.app.store.state).toBe(state);
		expect(asked).toEqual([]);
	});
});

describe("unscheduled drawer rows", () => {
	async function withDrawer(m: AppMount) {
		await weekReady(m);
		await m.h.app.tasks.create({ title: "Write report", plannedDurationMin: 60 });
		await settle();
		await click(byLabel(cal(m.root), "Unscheduled"));
		stubWeek(m.root);
		return cal(m.root).querySelector<HTMLElement>(`.cp-cal-unscheduled .cp-task-row[data-task-id="${taskOf(m, "Write report").id}"]`)!;
	}

	it("drops onto an hour slot: timed schedule at the snapped slot, duration unchanged", async () => {
		const m = await mountApp();
		const row = await withDrawer(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const undoNotice = vi.spyOn(m.host, "notifyUndo");
		await dragTo(row, { x: 650, y: 100 }, { x: colX(FRI), y: y(12 * 60 + 35) }, false);
		expect(ghost(m)!.textContent).toBe("12:30–13:30");
		up(row, { x: colX(FRI), y: y(12 * 60 + 35) });
		await settle();
		expect(update).toHaveBeenCalledTimes(1);
		const t = taskOf(m, "Write report");
		expect(t.scheduled).toEqual(at("2026-10-02", "12:30"));
		expect(t.plannedDurationMin).toBe(60);
		expect(undoNotice).toHaveBeenCalledWith('Scheduled "Write report".', "Edit task", expect.any(Number));
	});

	it("drops onto an all-day cell: a date-only schedule", async () => {
		const m = await mountApp();
		const row = await withDrawer(m);
		await dragTo(row, { x: 650, y: 100 }, { x: colX(SAT), y: -75 });
		expect(taskOf(m, "Write report").scheduled).toEqual(day("2026-10-03"));
		expect(taskOf(m, "Write report").plannedDurationMin).toBe(60);
	});

	it("Escape during a drawer-row drag cancels only the drag: the drawer stays open", async () => {
		const m = await mountApp();
		const row = await withDrawer(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		await dragTo(row, { x: 650, y: 100 }, { x: colX(FRI), y: y(12 * 60) }, false);
		expect(ghost(m)).not.toBeNull();
		row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		await settle();
		expect(ghost(m)).toBeNull();
		expect(cal(m.root).querySelector(".cp-cal-unscheduled")).not.toBeNull();
		up(row, { x: colX(FRI), y: y(12 * 60) });
		await settle();
		expect(update).not.toHaveBeenCalled();
		// With no drag active, Escape closes the drawer as before.
		row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		await settle();
		expect(cal(m.root).querySelector(".cp-cal-unscheduled")).toBeNull();
	});

	it("dropping outside the grid does nothing, and the checkbox is not a drag handle", async () => {
		const m = await mountApp();
		const row = await withDrawer(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		await dragTo(row, { x: 650, y: 100 }, { x: 900, y: 100 });
		expect(update).not.toHaveBeenCalled();
		const box = row.querySelector("button, input")!;
		down(box, { x: 650, y: 100 });
		move(box, { x: colX(FRI), y: 500 });
		await settle();
		expect(ghost(m)).toBeNull();
	});
});

describe("month view", () => {
	async function monthReady(m: AppMount) {
		await seed(m);
		await openCalendar(m);
		const toggle = [...cal(m.root).querySelectorAll<HTMLButtonElement>(".cp-cal-header button")].find((b) => b.textContent === "Month")!;
		await click(toggle);
		stubMonth(m.root);
	}
	// October 2026 grid, Monday first: Sep 28 is cell 0, so Oct 1 is cell 3 and Oct 8 is cell 10.
	const cellCenter = (i: number) => ({ x: 100 * (i % 7) + 50, y: 100 * Math.floor(i / 7) + 50 });

	it("moves a date entry to another day", async () => {
		const m = await mountApp();
		await monthReady(m);
		const pill = entry(cal(m.root), "Dentist", ".cp-cal-cell");
		await dragTo(pill, cellCenter(3), cellCenter(10));
		expect(taskOf(m, "Dentist").scheduled).toEqual(day("2026-10-08"));
	});

	it("moves a timed entry and keeps its time of day", async () => {
		const m = await mountApp();
		await monthReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const pill = entry(cal(m.root), "Standup", ".cp-cal-cell");
		await dragTo(pill, cellCenter(3), cellCenter(10), false);
		expect(cell(cal(m.root), "cell", "2026-10-08").classList.contains("is-drop-target")).toBe(true);
		up(pill, cellCenter(10));
		await settle();
		expect(update).toHaveBeenCalledTimes(1);
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-08", "19:00"));
		expect(taskOf(m, "Standup").plannedDurationMin).toBe(45);
	});

	it("dropping on the same day writes nothing; deadline flags do not drag; a short press opens details", async () => {
		const m = await mountApp();
		await monthReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const pill = entry(cal(m.root), "Dentist", ".cp-cal-cell");
		await dragTo(pill, cellCenter(3), { x: cellCenter(3).x + 20, y: cellCenter(3).y });
		expect(update).not.toHaveBeenCalled();
		const flag = entry(cal(m.root), "Report", ".cp-cal-cell");
		down(flag, cellCenter(5));
		move(flag, cellCenter(6));
		move(flag, cellCenter(12));
		up(flag, cellCenter(12));
		flag.click();
		await settle();
		expect(update).not.toHaveBeenCalled();
		expect(details(m)).not.toBeNull();
	});

	it("Escape in the month restores everything", async () => {
		const m = await mountApp();
		await monthReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const pill = entry(cal(m.root), "Dentist", ".cp-cal-cell");
		await dragTo(pill, cellCenter(3), cellCenter(10), false);
		pill.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
		await settle();
		expect(cal(m.root).querySelector(".is-drop-target")).toBeNull();
		up(pill, cellCenter(10));
		pill.click();
		await settle();
		expect(update).not.toHaveBeenCalled();
		expect(details(m)).toBeNull();
	});
});

describe("off-grid and overlay drops", () => {
	it("a timed block released above the grid (header, toolbar, sticky rows) writes nothing", async () => {
		const m = await mountApp();
		await weekReady(m);
		const update = vi.spyOn(m.h.app.tasks, "update");
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		for (const to of [{ x: colX(FRI), y: -1500 }, { x: colX(FRI), y: -500 }, { x: colX(FRI), y: -60 }, { x: colX(FRI), y: 2500 }, { x: 900, y: 900 }]) {
			await dragTo(block, { x: colX(THU), y: 900 }, to, false);
			expect(ghost(m), JSON.stringify(to)).toBeNull();
			up(block, to);
			block.click();
			await settle();
		}
		expect(update).not.toHaveBeenCalled();
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-01", "19:00"));
	});

	for (const [name, sel] of [
		["the Unscheduled drawer", ".cp-cal-unscheduled"],
		["the details pane", ".cp-details-pane"],
	] as const) {
		it(`a drop whose point is over ${name} is refused (calendar)`, async () => {
			const m = await mountApp();
			await weekReady(m);
			await m.h.app.tasks.create({ title: "Write report", plannedDurationMin: 60 });
			await settle();
			await click(byLabel(cal(m.root), "Unscheduled"));
			await click(entry(cal(m.root), "Dentist", ".cp-cal-allday-cell"));
			stubWeek(m.root);
			const over = cal(m.root).querySelector<HTMLElement>(sel)!;
			expect(over).not.toBeNull();
			const doc = document as unknown as { elementFromPoint?: unknown };
			doc.elementFromPoint = () => over;
			try {
				const update = vi.spyOn(m.h.app.tasks, "update");
				const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
				await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(FRI), y: 960 }, false);
				expect(ghost(m)).toBeNull();
				up(block, { x: colX(FRI), y: 960 });
				await settle();
				const row = cal(m.root).querySelector<HTMLElement>(`.cp-cal-unscheduled .cp-task-row[data-task-id="${taskOf(m, "Write report").id}"]`)!;
				await dragTo(row, { x: 650, y: 100 }, { x: colX(FRI), y: y(12 * 60) });
				expect(update).not.toHaveBeenCalled();
			} finally {
				delete doc.elementFromPoint;
			}
		});
	}
});

describe("scrolling, notices and styles", () => {
	it("the dragged element survives the re-renders a drag causes (ghost state, is-dragging)", async () => {
		const m = await mountApp();
		await weekReady(m);
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		const h = block.querySelector<HTMLElement>(".cp-cal-resize")!;
		await dragTo(block, { x: colX(THU), y: 900 }, { x: colX(FRI), y: 960 }, false);
		expect(block.isConnected).toBe(true);
		expect(entry(cal(m.root), "Standup", ".cp-cal-daycol")).toBe(block);
		up(block, { x: colX(THU), y: 900 });
		await settle();
		await dragTo(h, { x: colX(THU), y: y(19 * 60 + 45) - 2 }, { x: colX(THU), y: y(20 * 60) }, false);
		expect(h.isConnected).toBe(true);
		up(h, { x: colX(THU), y: y(20 * 60) });
		await settle();
	});

	it("the vertical delta includes how far the grid scrolled during the drag", async () => {
		const m = await mountApp();
		await weekReady(m);
		const scroller = cal(m.root).querySelector<HTMLElement>(".cp-cal-scroller")!;
		scroller.scrollTop = 200;
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		down(block, { x: colX(THU), y: 900 });
		move(block, { x: colX(THU), y: 910 });
		// One hour of scrolling (48 px) with the pointer still at the same place: 19:00 moves to 20:00.
		scroller.scrollTop = 248;
		move(block, { x: colX(THU), y: 910 });
		up(block, { x: colX(THU), y: 910 });
		await settle();
		// 10 px is 12.5 minutes (snaps to 15), plus 60 from the scroll: 20:15.
		expect(taskOf(m, "Standup").scheduled).toEqual(at("2026-10-01", "20:15"));
	});

	it("a drop that the service resolves to the current value warns but offers no Undo", async () => {
		const m = await mountApp();
		await weekReady(m);
		const t = taskOf(m, "Standup");
		// What update returns when the patch normalizes to the stored value (nothing written, no undo entry).
		expect((await m.h.app.tasks.update(t.id, { plannedDurationMin: t.plannedDurationMin })).changed).toBe(false);
		const update = vi.spyOn(m.h.app.tasks, "update").mockResolvedValue({ task: t, warnings: ["dst-gap"], changed: false });
		const notify = vi.spyOn(m.host, "notify");
		const undoNotice = vi.spyOn(m.host, "notifyUndo");
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		await dragTo(block, { x: colX(THU), y: y(19 * 60 + 10) }, { x: colX(FRI), y: y(19 * 60 + 10) });
		expect(update).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith("Adjusted for daylight saving");
		expect(undoNotice).not.toHaveBeenCalled();
	});

	it("a drop into the gap from another day stores 03:30, warns, and does offer Undo", async () => {
		const m = await mountApp();
		m.h.clock.set("2026-03-28T08:00:00Z");
		await m.rerender();
		await m.h.app.tasks.create({ title: "Spring", scheduled: at("2026-03-28", "10:00"), plannedDurationMin: 60 });
		await openCalendar(m);
		await click(byLabel(cal(m.root), "Today"));
		stubWeek(m.root);
		const notify = vi.spyOn(m.host, "notify");
		const undoNotice = vi.spyOn(m.host, "notifyUndo");
		const block = entry(cal(m.root), "Spring", ".cp-cal-daycol");
		await dragTo(block, { x: colX(5), y: y(10 * 60 + 10) }, { x: colX(6), y: y(2 * 60 + 40) });
		expect(taskOf(m, "Spring").scheduled).toEqual(at("2026-03-29", "03:30"));
		expect(notify).toHaveBeenCalledWith("Adjusted for daylight saving");
		expect(undoNotice).toHaveBeenCalledTimes(1);
	});

	it("the ghost sits under the sticky header and the resize handle leaves room to move short blocks", () => {
		const z = (sel: string) => Number(new RegExp(`${escapeRegExp(sel)} \\{[^}]*?z-index: (\\d+)`).exec(css)?.[1]);
		expect(z(".checkpoint-view .cp-cal-ghost")).toBeLessThan(z(".checkpoint-view .cp-cal-sticky"));
		expect(z(".checkpoint-view .cp-cal-ghost")).toBeGreaterThan(2);
		expect(/\.cp-cal-entry \.cp-cal-resize \{[^}]*height: min\(8px, 33%\)/.test(css)).toBe(true);
	});

	it.each<[string, string, RegExp[]]>([
		[
			"drop target",
			".checkpoint-view .cp-cal-daycol.is-drop-target,",
			[/background-color:\s*var\(--cp-accent-soft-on\)/, /box-shadow:\s*inset 0 0 0 2px var\(--cp-accent\)/],
		],
		[
			"refused drop",
			".checkpoint-view .cp-cal-daycol.is-drop-refused,",
			[/background-color:\s*var\(--cp-red-soft\)/, /box-shadow:\s*inset 0 0 0 2px var\(--cp-red\)/, /cursor:\s*not-allowed/],
		],
		[
			"dashed preview",
			".checkpoint-view .cp-cal-ghost {",
			[/border:\s*2px dashed var\(--cp-accent\)/, /background:\s*var\(--cp-accent-soft\)/],
		],
		[
			"resize grip",
			".checkpoint-view .cp-cal-entry .cp-cal-resize::after {",
			[/background:\s*var\(--text-muted\)/],
		],
	])("#247: calendar drag %s keeps its distinct look", (_name, head, patterns) => {
		const block = cssBlock(head, cssSection("M4 drag"));
		for (const p of patterns) expect(block).toMatch(p);
	});
});

describe("ghost of a split block and autoscroll", () => {
	async function nightShift() {
		const m = await mountApp();
		await seed(m);
		await m.h.app.tasks.create({ title: "Night shift", scheduled: at("2026-10-01", "23:00"), plannedDurationMin: 120 });
		await openCalendar(m);
		stubWeek(m.root);
		const halves = entries(cal(m.root), "Night shift", ".cp-cal-daycol");
		const continued = halves.find((b) => b.closest<HTMLElement>(".cp-cal-daycol")!.dataset.date === "2026-10-02")!;
		const first = halves.find((b) => b !== continued)!;
		return { m, continued, first };
	}

	it("grabbing the continued half draws the ghost on the pointer's column, from midnight", async () => {
		const { m, continued } = await nightShift();
		await dragTo(continued, { x: colX(FRI), y: 20 }, { x: colX(SAT), y: 20 }, false);
		const g = ghost(m)!;
		expect(g.closest<HTMLElement>(".cp-cal-daycol")!.dataset.date).toBe("2026-10-03");
		expect(g.style.getPropertyValue("--cp-start")).toBe("0");
		expect(g.style.getPropertyValue("--cp-len")).toBe("60");
		up(continued, { x: colX(SAT), y: 20 });
		await settle();
		expect(taskOf(m, "Night shift").scheduled).toEqual(at("2026-10-02", "23:00"));
	});

	it("grabbing the first half still draws the ghost where the block starts", async () => {
		const { m, first } = await nightShift();
		await dragTo(first, { x: colX(THU), y: y(23 * 60 + 10) }, { x: colX(FRI), y: y(23 * 60 + 10) }, false);
		const g = ghost(m)!;
		expect(g.closest<HTMLElement>(".cp-cal-daycol")!.dataset.date).toBe("2026-10-02");
		expect(g.style.getPropertyValue("--cp-start")).toBe("1380");
		up(first, { x: colX(FRI), y: y(23 * 60 + 10) });
		await settle();
	});

	it("scrolling under a still pointer moves the ghost and the drop (scroll event), and the autoscroller is stopped after the drop", async () => {
		const m = await mountApp();
		await weekReady(m);
		const scroller = cal(m.root).querySelector<HTMLElement>(".cp-cal-scroller")!;
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		down(block, { x: colX(THU), y: 900 });
		move(block, { x: colX(THU), y: 910 });
		await settle();
		const before = ghost(m)!.style.getPropertyValue("--cp-start");
		scroller.scrollTop += 48;
		scroller.dispatchEvent(new Event("scroll"));
		await settle();
		expect(Number(ghost(m)!.style.getPropertyValue("--cp-start"))).toBe(Number(before) + 60);
		up(block, { x: colX(THU), y: 910 });
		await settle();
		scroller.scrollTop += 48;
		scroller.dispatchEvent(new Event("scroll"));
		await settle();
		expect(ghost(m)).toBeNull();
	});

	it("autoscrolls the week grid while the pointer rests near its bottom edge", async () => {
		const frames: FrameRequestCallback[] = [];
		const m = await mountApp();
		await weekReady(m);
		const scroller = cal(m.root).querySelector<HTMLElement>(".cp-cal-scroller")!;
		scroller.getBoundingClientRect = () => rect(0, 0, 700, 600);
		for (const [k, v] of [
			["scrollHeight", 2000],
			["clientHeight", 600],
		] as const) Object.defineProperty(scroller, k, { value: v, configurable: true });
		scroller.scrollTop = 100;
		window.requestAnimationFrame = (cb) => frames.push(cb);
		const block = entry(cal(m.root), "Standup", ".cp-cal-daycol");
		down(block, { x: colX(THU), y: 300 });
		move(block, { x: colX(THU), y: 310 });
		move(block, { x: colX(THU), y: 595 });
		const run = () => frames.splice(0).forEach((cb) => cb(0));
		run();
		run();
		expect(scroller.scrollTop).toBeGreaterThan(100);
		up(block, { x: colX(THU), y: 595 });
		await settle();
		const at0 = scroller.scrollTop;
		run();
		expect(scroller.scrollTop).toBe(at0);
	});
});
