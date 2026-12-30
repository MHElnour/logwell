// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { describeRule } from "../../src/domain/recurrence";
import { RepeatChip } from "../../src/ui/RepeatChip";
import {
	COMPLETE_OCCURRENCE_LABEL,
	REOPEN_OCCURRENCE_LABEL,
	SKIP_OCCURRENCE_LABEL,
	STOP_REPEATING_LABEL,
} from "../../src/app/RecurrenceService";
import { TOGGLE_COMPLETE_EVENT } from "../../src/ui/TaskList";
import { LINGER_MS } from "../../src/ui/useLingering";
import { movedDate } from "../domain/recurrence-fixtures";
import { storeOverride } from "../app/harness";
import { click, contextMenu, dayText, fakeTimers, lastNotice, menuItem, mountNode, openProp, pressKey, propRow, propValue, q, settle, sidebarItem, typeInto } from "./app-helpers";
import { openBoard } from "./board-helpers";
import { type M7Mount, FRIDAY, mountM7, openDetails, rowFor, rowsFor, showInbox, taskById, weeklyFriday } from "./repeat-helpers";
import { menuTitles as titles } from "./view-menu-helpers";
import { useOldSeries } from "../app/old-series";

useOldSeries();

// Repeating tasks in rows, cards and menus. The clock is Thursday
// 2026-10-01 12:00 in Europe/Berlin; 2026-10-09 is the Friday.

const dailyRule = { ...weeklyFriday.rule, freq: "daily" } as const;
const create = async (m: M7Mount, title: string, extra: Record<string, unknown> = {}) =>
	(await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: FRIDAY }, repeat: weeklyFriday, ...extra } as never)).task;
const dateOf = (row: HTMLElement) => row.querySelector(".cp-meta-date")?.textContent;
const checkbox = (row: HTMLElement) => q<HTMLInputElement>(row, ".cp-task-checkbox");
const completedToggle = (root: HTMLElement) => q<HTMLButtonElement>(root, ".cp-completed-toggle");

describe("the row", () => {
	it("shows the current occurrence's date on the first line and the repeat icon before the subtask count on the second", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		await m.h.app.tasks.create({ title: "Inbox zero", parentId: t.id });
		await m.h.app.tasks.create({ title: "Plan next week", parentId: t.id });
		await m.h.app.tasks.create({ title: "Plain" });
		const section = await showInbox(m);
		const row = rowFor(section, "Weekly review");
		expect(q(row, ".cp-meta-subtasks").textContent).toBe("0/2 subtasks");
		expect(dateOf(row)).toBe("Fri, Oct 9");
		expect(q(row, ".cp-task-top .cp-meta-date")).toBe(row.querySelector(".cp-meta-date"));
		// The icon comes before the subtask count; the date is not on the second line.
		const meta = [...q(row, ".cp-task-meta").children].map((c) => c.className.split(" ")[0]);
		expect(meta).toEqual(["cp-meta-repeat", "cp-meta-subtasks"]);
		// A task that does not repeat has no icon.
		expect(rowFor(section, "Plain").querySelector(".cp-meta-repeat")).toBeNull();
	});

	it("the repeat mark is the icon alone and its label says the rule (row and card)", async () => {
		const m = await mountM7();
		await create(m, "Gym", { repeat: { rule: weeklyFriday.rule, end: { kind: "count", count: 4 } } });
		await create(m, "Weekly review");
		const section = await showInbox(m);
		for (const [title, label] of [["Gym", "Repeats every Fri · ends after 4 times"], ["Weekly review", "Repeats every Fri"]] as const) {
			const mark = q(rowFor(section, title), ".cp-meta-repeat");
			expect(mark.querySelector('[data-icon="rotate-cw"]')).not.toBeNull();
			expect(mark.textContent).toBe("");
			expect(mark.getAttribute("role")).toBe("img");
			expect(mark.getAttribute("aria-label")).toBe(label);
			expect(mark.hasAttribute("title")).toBe(false);
			expect(mark.querySelector(".cp-meta-repeat-text")).toBeNull();
		}
		await openBoard(m, "Inbox");
		const card = [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-item")].find((i) => i.textContent?.includes("Gym"))!;
		expect(q(card, ".cp-meta-repeat").getAttribute("aria-label")).toBe("Repeats every Fri · ends after 4 times");
	});

	it("#135: the mark reads the rule in force on the day its row was drawn for, not the app's day", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const rec = t.recurrence!;
		const first = rec.versions[0]!;
		// A daily rule from November on: the app's day (October 1) still has the weekly one.
		const task = { ...t, recurrence: { ...rec, versions: [first, { ...first, effectiveFrom: "2026-11-06", rule: { ...first.rule, freq: "daily" as const } }] } };
		const root = mountNode(<RepeatChip host={m.host} task={task} today="2026-11-10" zone="Europe/Berlin" />);
		const label = root.querySelector(".cp-meta-repeat")!.getAttribute("aria-label")!;
		expect(label).toBe(`Repeats ${describeRule(task.recurrence, "2026-11-10")}`);
		expect(label).not.toBe("Repeats every Fri");
	});

	it("a board card shows the occurrence's date", async () => {
		const m = await mountM7();
		await create(m, "Weekly review");
		await openBoard(m, "Inbox");
		const item = [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-item")].find((i) => i.textContent?.includes("Weekly review"))!;
		expect(q(item, ".cp-meta-date").textContent).toBe("Fri, Oct 9");
	});

	it.each([
		["to another day", { kind: "date", date: "2026-10-10" }, "Moved from Fri, Oct 9"],
		["to a time on its own day", { kind: "datetime", local: "2026-10-09T18:00", tz: "Europe/Berlin" }, "Moved from Fri, Oct 9"],
	] as const)("#13: a current date moved %s has a mark before the repeat mark that names the old day (row and card)", async (_name, to, text) => {
		const m = await mountM7();
		const t = await create(m, "Gym");
		await create(m, "Piano");
		await m.h.app.tasks.update(t.id, { scheduled: to, occurrence: { date: FRIDAY, scope: "only" } });
		const section = await showInbox(m);
		const check = (el: HTMLElement) => {
			const mark = q(el, ".cp-meta-moved");
			expect(mark.querySelector('[data-icon="arrow-right"]')).not.toBeNull();
			expect(mark.title).toBe(text);
			expect(q(mark, ".cp-sr-only").textContent).toBe(text);
			expect(mark.nextElementSibling?.className).toBe("cp-meta-repeat");
		};
		check(rowFor(section, "Gym"));
		expect(rowFor(section, "Piano").querySelector(".cp-meta-moved")).toBeNull();
		await openBoard(m, "Inbox");
		const card = (title: string) => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-item")].find((i) => i.textContent?.includes(title))!;
		check(card("Gym"));
		expect(card("Piano").querySelector(".cp-meta-moved")).toBeNull();
	});
});

describe("the row menu", () => {
	it("offers Skip this occurrence, Edit repeat… and Stop repeating after Complete, only for an open repeating task", async () => {
		const m = await mountM7();
		await create(m, "Weekly review");
		await m.h.app.tasks.create({ title: "Plain" });
		const section = await showInbox(m);
		const menu = await contextMenu(m, rowFor(section, "Weekly review"));
		const names = titles(menu);
		const at = names.indexOf("Complete");
		expect(names.slice(at, at + 4)).toEqual(["Complete", "Skip this occurrence", "Edit repeat…", "Stop repeating"]);
		expect(menuItem(menu, "Skip this occurrence").icon).toBe("skip-forward");
		expect(menuItem(menu, "Edit repeat…").icon).toBe("rotate-cw");
		expect(menuItem(menu, "Stop repeating").icon).toBe("ban");
		const clear = menuItem(menu, "Clear schedule (change the repeat instead)");
		expect(clear.disabled).toBe(true);
		// Scheduling still works: it re-anchors the series.
		expect(menuItem(menu, "Schedule for tomorrow").disabled).not.toBe(true);
		const plain = titles(await contextMenu(m, rowFor(section, "Plain")));
		for (const gone of ["Skip this occurrence", "Edit repeat…", "Stop repeating"]) expect(plain).not.toContain(gone);
		expect(plain).toContain("Clear schedule");
	});

	it("Skip this occurrence skips the date, moves the row on and shows an Undo notice with the store's label", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const section = await showInbox(m);
		menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Skip this occurrence").run();
		await settle();
		expect(lastNotice(m)).toEqual({ message: 'Skipped "Weekly review" for Fri, Oct 9.', label: SKIP_OCCURRENCE_LABEL });
		expect(m.h.app.store.undoLabel).toBe(SKIP_OCCURRENCE_LABEL);
		expect(dateOf(rowFor(section, "Weekly review"))).toBe("Fri, Oct 16");
		// The notice's own Undo, bound as the host binds it, reverts the skip.
		await expect(m.host.undoButtons.at(-1)!()).resolves.toBe(true);
		expect(m.h.app.store.undoLabel).not.toBe(SKIP_OCCURRENCE_LABEL);
		menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Skip this occurrence").run();
		await settle();
		expect(taskById(m, t.id).recurrence?.endedAt).toBeNull();
	});

	it("Edit repeat… opens the details pane on the task with its picker open", async () => {
		const m = await mountM7();
		await create(m, "Weekly review");
		const section = await showInbox(m);
		expect(section.querySelector(".cp-details")).toBeNull();
		menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Edit repeat…").run();
		await settle();
		const pane = q(section, ".cp-details");
		expect(q(propRow(pane, "repeat"), ".cp-repeat-pop")).not.toBeNull();
		expect(propValue(pane, "repeat")).toBe("Every Friday");
	});

	it("Stop repeating asks first; cancel changes nothing, confirm ends the series and keeps its history in Completed", async () => {
		fakeTimers();
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const section = await showInbox(m);
		const run = async () => menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Stop repeating").run();
		await run();
		await settle();
		expect(m.asked).toEqual([
			{ title: "Stop repeating", message: 'Stop repeating "Weekly review"? Its history stays in Completed.', buttons: ["Stop repeating"] },
		]);
		expect(taskById(m, t.id).recurrence?.endedAt).toBeNull();
		expect(m.notices).toEqual([]);
		m.answer.value = true;
		await run();
		await settle();
		expect(taskById(m, t.id).recurrence?.endedAt).not.toBeNull();
		expect(taskById(m, t.id).status).toBe("completed");
		expect(lastNotice(m)).toEqual({ message: 'Stopped repeating "Weekly review".', label: STOP_REPEATING_LABEL });
		expect(m.h.app.store.undoLabel).toBe(STOP_REPEATING_LABEL);
		// The stopped series is a completed task now, in Completed once its check animation ended: no chip.
		await vi.advanceTimersByTimeAsync(LINGER_MS);
		await settle();
		await click(completedToggle(section));
		expect(rowFor(section, "Weekly review").querySelector(".cp-meta-repeat")).toBeNull();
	});
});

describe("completing an occurrence", () => {
	it("the checkbox completes the date, keeps the row with its next date and says so with Undo; nothing to confirm for the subtasks", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const sub = (await m.h.app.tasks.create({ title: "Inbox zero", parentId: t.id })).task;
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Weekly review")));
		expect(m.asked).toEqual([]);
		expect(lastNotice(m)).toEqual({ message: 'Completed "Weekly review" for Fri, Oct 9.', label: COMPLETE_OCCURRENCE_LABEL });
		expect(m.h.app.store.undoLabel).toBe(COMPLETE_OCCURRENCE_LABEL);
		const row = rowFor(section, "Weekly review");
		expect(dateOf(row)).toBe("Fri, Oct 16");
		expect(checkbox(row).checked).toBe(false);
		expect(taskById(m, t.id).status).toBe("open");
		expect(taskById(m, sub.id).status).toBe("open");
	});

	it.each<[string, string, (m: M7Mount, row: HTMLElement) => Promise<unknown>]>([
		["the checkbox completes", "Completed", (_m, row) => click(checkbox(row))],
		["Skip this occurrence skips", "Skipped", async (m, row) => {
			menuItem(await contextMenu(m, row), "Skip this occurrence").run();
			await settle();
		}],
	])("#13: a row that shows a moved date: %s the date it was moved from, and the notice names the day shown", async (_name, verb, act) => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		await storeOverride(m.h, movedDate(FRIDAY, "2026-10-12", t.id));
		const section = await showInbox(m);
		expect(dateOf(rowFor(section, "Weekly review"))).toBe("Mon, Oct 12");
		await act(m, rowFor(section, "Weekly review"));
		expect(lastNotice(m)?.message).toBe(`${verb} "Weekly review" for Mon, Oct 12.`);
		expect([...m.h.app.store.state.occurrenceRecords.keys()]).toEqual([`${t.id}:${FRIDAY}`]);
		expect(dateOf(rowFor(section, "Weekly review"))).toBe("Fri, Oct 16");
	});

	it("#13: moving a date alone updates the count of Today in the sidebar", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review", { scheduled: { kind: "date", date: "2026-10-02" } });
		await showInbox(m);
		const today = () => sidebarItem(m.root, "Today").querySelector(".cp-count")?.textContent ?? "";
		expect(today()).toBe("");
		await storeOverride(m.h, movedDate("2026-10-02", "2026-10-01", t.id));
		await settle();
		expect(today()).toBe("1");
	});

	it("#264: a daily task left for days shows today; completing it writes one record and names today", async () => {
		const m = await mountM7();
		await create(m, "Stretch", { scheduled: { kind: "date", date: "2026-09-25" }, repeat: { rule: dailyRule } });
		const section = await showInbox(m);
		expect(dateOf(rowFor(section, "Stretch"))).toBe("Today");
		await click(checkbox(rowFor(section, "Stretch")));
		expect(lastNotice(m)).toEqual({ message: 'Completed "Stretch" for Today.', label: COMPLETE_OCCURRENCE_LABEL });
		expect(dateOf(rowFor(section, "Stretch"))).toBe("Tomorrow");
		expect([...m.h.app.store.state.occurrenceRecords.values()].map((r) => [r.occurrenceDate, r.status, r.auto])).toEqual([["2026-10-01", "done", false]]);
	});

	/** The row of a daily task drawn on Thursday Oct 1, when the clock has just passed midnight. */
	const staleRow = async () => {
		const m = await mountM7();
		await create(m, "Stretch", { scheduled: { kind: "date", date: "2026-09-25" }, repeat: { rule: dailyRule } });
		const section = await showInbox(m);
		expect(dateOf(rowFor(section, "Stretch"))).toBe("Today");
		m.h.clock.set("2026-10-01T22:05:00.000Z"); // 00:05 on Oct 2 in Berlin
		return { m, section, row: () => rowFor(section, "Stretch") };
	};
	const recorded = (m: M7Mount) => [...m.h.app.store.state.occurrenceRecords.values()].map((r) => [r.occurrenceDate, r.status, r.completedOn]);

	it("#264: after midnight the row shows the new day, and nothing is written", async () => {
		const { m, row } = await staleRow();
		const state = m.h.app.store.state;
		await m.rerender();
		expect(m.h.app.store.state).toBe(state);
		expect(dateOf(row())).toBe("Today");
		await click(checkbox(row()));
		expect(recorded(m)).toEqual([["2026-10-02", "done", "2026-10-02"]]);
	});

	it.each<[string, (m: M7Mount, row: HTMLElement) => Promise<unknown>, string]>([
		["the checkbox", (_m, row) => click(checkbox(row)), "done"],
		["Ctrl+Enter", (_m, row) => pressKey(row, "Enter", { ctrlKey: true }), "done"],
		["the key event the view sends", async (_m, row) => (row.dispatchEvent(new CustomEvent(TOGGLE_COMPLETE_EVENT)), settle()), "done"],
		["Complete in the menu", async (m, row) => (menuItem(await contextMenu(m, row), "Complete").run(), settle()), "done"],
		["Skip in the menu", async (m, row) => (menuItem(await contextMenu(m, row), "Skip this occurrence").run(), settle()), "skipped"],
	])("#264: a row drawn before midnight resolves the date it shows: %s", async (_name, act, status) => {
		const { m, section, row } = await staleRow();
		await act(m, row());
		expect(recorded(m)).toEqual([["2026-10-01", status, "2026-10-02"]]);
		expect(lastNotice(m)?.message).toContain('"Stretch" for Yesterday.');
		// The new day is still open.
		expect(dateOf(rowFor(section, "Stretch"))).toBe("Today");
	});

	it("the last allowed occurrence ends the series, and the notice says so", async () => {
		const m = await mountM7();
		const t = await create(m, "Once", { repeat: { rule: weeklyFriday.rule, end: { kind: "count", count: 1 } } });
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Once")));
		expect(lastNotice(m)?.message).toBe('Completed "Once" for Fri, Oct 9. The series has ended.');
		expect(taskById(m, t.id).status).toBe("completed");
	});

	it("a plain task completes as before: no notice", async () => {
		const m = await mountM7();
		await m.h.app.tasks.create({ title: "Plain" });
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Plain")));
		expect(m.notices).toEqual([]);
		expect(m.asked).toEqual([]);
	});
});

describe("a series that has ended but is still open (a hand-edited file or a sync)", () => {
	/** Logwell never leaves a series ended and open, but loads one. */
	const endedOpen = async (m: M7Mount, title: string) => {
		const t = await create(m, title);
		await m.h.app.store.run(
			"Test setup",
			(tx) => {
				const cur = tx.get("tasks", t.id)!;
				tx.put("tasks", { ...cur, recurrence: { ...cur.recurrence!, endedAt: "2026-09-30T10:00:00.000Z" } });
			},
			{ undoable: false },
		);
		return t;
	};

	it("#131: the checkbox completes it as a plain task, without an error", async () => {
		const m = await mountM7();
		const t = await endedOpen(m, "Weekly review");
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Weekly review")));
		expect(m.host.messages).toEqual([]);
		expect(taskById(m, t.id).status).toBe("completed");
		expect(m.h.app.store.undoLabel).toBe("Complete task");
		expect([...m.h.app.store.state.occurrenceRecords.values()]).toEqual([]);
	});

	it("#131: its menu offers Complete without the repeat actions, and Complete completes it", async () => {
		const m = await mountM7();
		const t = await endedOpen(m, "Weekly review");
		const section = await showInbox(m);
		const menu = await contextMenu(m, rowFor(section, "Weekly review"));
		const names = titles(menu);
		expect(names).toContain("Complete");
		for (const gone of ["Skip this occurrence", "Edit repeat…", "Stop repeating"]) expect(names).not.toContain(gone);
		menuItem(menu, "Complete").run?.();
		await settle();
		expect(m.host.messages).toEqual([]);
		expect(taskById(m, t.id).status).toBe("completed");
	});
});

describe("Completed history rows", () => {
	async function twoDone(m: M7Mount) {
		const t = await create(m, "Weekly review");
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Weekly review")));
		await click(checkbox(rowFor(section, "Weekly review")));
		await click(completedToggle(section));
		return { t, section };
	}

	it("one row per done occurrence: the title and the date, checked, keyed by task and date, without the repeat chip", async () => {
		const m = await mountM7();
		const { section } = await twoDone(m);
		const rows = rowsFor(section, "Weekly review");
		// The open row, then the two history rows.
		expect(rows).toHaveLength(3);
		const history = rows.filter((r) => r.dataset.occurrence !== undefined);
		expect(history.map((r) => r.dataset.occurrence).sort()).toEqual([FRIDAY, "2026-10-16"]);
		expect(history.map((r) => q(r, ".cp-task-title").textContent).sort()).toEqual(["Weekly review · Fri, Oct 16", "Weekly review · Fri, Oct 9"]);
		expect(new Set(rows.map((r) => r.dataset.rowKey)).size).toBe(3);
		for (const r of history) {
			expect(r.classList.contains("is-completed")).toBe(true);
			expect(checkbox(r).checked).toBe(true);
			expect(r.querySelector(".cp-meta-repeat")).toBeNull();
			expect(r.querySelector(".cp-meta-date")).toBeNull();
		}
		expect(rows.filter((r) => r.dataset.occurrence === undefined)).toHaveLength(1);
	});

	it("the checkbox reopens that occurrence with an Undo notice", async () => {
		const m = await mountM7();
		const { section } = await twoDone(m);
		const oct9 = rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === FRIDAY)!;
		await click(checkbox(oct9));
		expect(lastNotice(m)).toEqual({ message: 'Reopened "Weekly review" for Fri, Oct 9.', label: REOPEN_OCCURRENCE_LABEL });
		expect(m.h.app.store.undoLabel).toBe(REOPEN_OCCURRENCE_LABEL);
		expect(rowsFor(section, "Weekly review").some((r) => r.dataset.occurrence === FRIDAY)).toBe(false);
		// Oct 9 is unresolved again and is the current occurrence.
		expect(dateOf(rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === undefined)!)).toBe("Fri, Oct 9");
	});

	it("the menu offers only Open details and Reopen", async () => {
		const m = await mountM7();
		const { section } = await twoDone(m);
		const oct9 = rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === FRIDAY)!;
		const menu = await contextMenu(m, oct9);
		expect(titles(menu)).toEqual(["Open details", "Reopen"]);
		menuItem(menu, "Reopen").run();
		await settle();
		expect(lastNotice(m)?.label).toBe(REOPEN_OCCURRENCE_LABEL);
	});

	it("#221: once the task no longer repeats its done days stay as history: no checkbox, menu item or key reopens them", async () => {
		const m = await mountM7();
		const { t, section } = await twoDone(m);
		await m.h.app.recurrence.setRepeat(t.id, null);
		await settle();
		const oct9 = rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === FRIDAY)!;
		expect(q(oct9, ".cp-task-title").textContent).toBe("Weekly review · Fri, Oct 9");
		expect(checkbox(oct9)).toMatchObject({ checked: true, disabled: true });
		const menu = await contextMenu(m, oct9);
		expect(menuItem(menu, "Reopen").disabled).toBe(true);
		const { state } = m.h.app.store;
		oct9.dispatchEvent(new CustomEvent(TOGGLE_COMPLETE_EVENT));
		await pressKey(oct9, "Enter", { ctrlKey: true });
		expect(m.h.app.store.state).toBe(state);
		expect(m.host.messages).toEqual([]);
	});

	it("a click opens the details of the series task", async () => {
		const m = await mountM7();
		const { t, section } = await twoDone(m);
		await click(rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === FRIDAY));
		expect(q(section, ".cp-details .cp-details-title")).not.toBeNull();
		expect(taskById(m, t.id).title).toBe("Weekly review");
	});

	it("#221: a done row opens the details on its day and is the only row marked; the open row goes back to the current day", async () => {
		const m = await mountM7();
		const { section } = await twoDone(m);
		const marked = () => rowsFor(section, "Weekly review").filter((r) => r.classList.contains("is-selected")).map((r) => r.dataset.occurrence);
		const heading = () => dayText(section);
		await click(rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === FRIDAY));
		expect([marked(), heading()]).toEqual([[FRIDAY], "Fri, Oct 9 · Done"]);
		await click(rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === undefined));
		expect([marked(), heading()]).toEqual([[undefined], "Fri, Oct 23"]);
	});

	describe("the note of a done day", () => {
		async function noted() {
			const m = await mountM7();
			const { t, section } = await twoDone(m);
			m.h.notes.files.set("Friday.md", "");
			await m.h.app.tasks.linkNote(t.id, "Friday.md", FRIDAY);
			await settle();
			const opened: [string, boolean][] = [];
			m.host.openNote = (path: string, split = false) => void opened.push([path, split]);
			const row = () => rowsFor(section, "Weekly review").find((r) => r.dataset.occurrence === FRIDAY)!;
			return { m, t, section, opened, row, button: () => q<HTMLButtonElement>(row(), ".cp-meta-note button") };
		}

		it("#221: its icon is a button named with the day; it opens the note and does not select the row", async () => {
			const { m, t, section, opened, button } = await noted();
			expect(button().getAttribute("aria-label")).toBe("Open note of Fri, Oct 9");
			expect(button().tabIndex).toBe(0);
			expect(section.querySelectorAll(".cp-meta-note")).toHaveLength(1);
			await click(button());
			button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
			expect(opened).toEqual([["Friday.md", false], ["Friday.md", true]]);
			// A renamed note opens under its new name.
			m.h.notes.rename("Friday.md", "Fri.md");
			await m.h.app.noteRenames.rewriteNotePaths("Friday.md", "Fri.md", false);
			await settle();
			await click(button());
			expect(opened.at(-1)).toEqual(["Fri.md", false]);
			expect(section.querySelector(".cp-details")).toBeNull();
			expect(taskById(m, t.id).title).toBe("Weekly review");
		});

		it.each(["Enter", " "])("#221: the key %j on the icon is not taken by the row", async (key) => {
			const { section, button } = await noted();
			const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
			button().dispatchEvent(e);
			await settle();
			// Not prevented: the browser clicks the button.
			expect(e.defaultPrevented).toBe(false);
			expect(section.querySelector(".cp-details")).toBeNull();
		});

		it("#221: a note that is gone is never created: the row opens its day, which offers to relink it", async () => {
			const { m, section, opened, button } = await noted();
			m.h.notes.delete("Friday.md");
			await click(button());
			expect(opened).toEqual([]);
			expect(dayText(section)).toBe("Fri, Oct 9 · Done");
			expect(q(section, ".cp-description").textContent).toContain("Description note not found");
		});
	});

	it("a weekly series done on three weeks keeps its three done rows when its rule is edited in the details", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review", { scheduled: { kind: "date", date: "2026-10-01" } });
		// Done on its day three weeks running: Thursday Oct 1, 8 and 15.
		await m.h.app.recurrence.complete(t.id);
		m.h.clock.set("2026-10-08T10:00:00Z");
		await m.h.app.recurrence.complete(t.id);
		m.h.clock.set("2026-10-15T10:00:00Z");
		await m.h.app.recurrence.complete(t.id);
		await m.rerender();
		const records = () =>
			[...m.h.app.store.state.occurrenceRecords.values()]
				.filter((r) => r.taskId === t.id)
				.map((r) => `${r.occurrenceDate}:${r.status}`)
				.sort();
		const done = ["2026-10-01:done", "2026-10-08:done", "2026-10-15:done"];
		expect(records()).toEqual(done);

		const pane = await openDetails(m, "Weekly review");
		await openProp(pane, "repeat");
		await click(q(pane, '.cp-repeat-pop [data-option="weekday"]'));
		expect(taskById(m, t.id).recurrence!.versions.map((v) => v.effectiveFrom)).toEqual(["2026-10-01", "2026-10-15"]);
		expect(records()).toEqual(done);
		const section = await showInbox(m);
		await click(completedToggle(section));
		const history = rowsFor(section, "Weekly review").filter((r) => r.dataset.occurrence !== undefined);
		expect(history.map((r) => r.dataset.occurrence).sort()).toEqual(["2026-10-01", "2026-10-08", "2026-10-15"]);
	});

	it("#304: Completed shows completed tasks and done occurrences in one plain list, while Search keeps its closed group", async () => {
		const m = await mountM7();
		m.h.clock.set("2026-10-01T10:00:00.000Z");
		const oldDone = (await m.h.app.tasks.create({ title: "Old done" })).task;
		await m.h.app.tasks.complete(oldDone.id);

		m.h.clock.set("2026-10-01T11:00:00.000Z");
		const rep = await create(m, "Weekly review");
		await m.h.app.recurrence.complete(rep.id);

		m.h.clock.set("2026-10-01T12:00:00.000Z");
		const newDone = (await m.h.app.tasks.create({ title: "New done" })).task;
		await m.h.app.tasks.complete(newDone.id);
		await m.h.app.tasks.create({ title: "Open done" });
		await settle();

		await click(sidebarItem(m.root, "Completed"));
		const completedTitles = [...m.root.querySelectorAll(".cp-tasks .cp-task-row .cp-task-title")].map((el) => el.textContent);
		expect(completedTitles).toEqual(["New done", "Weekly review · Fri, Oct 9", "Old done"]);
		expect(m.root.querySelector(".cp-tasks .cp-completed-group")).toBeNull();
		expect(m.root.querySelector(".cp-tasks .cp-completed-toggle")).toBeNull();
		expect(q(m.root, ".cp-tasks .cp-main-header .cp-count-pill").textContent).toBe("3");

		// Search with open and completed matches still puts completed rows in a closed group.
		await click(q(m.root, '.cp-mode-bar [aria-label="Search"]'));
		await typeInto(q<HTMLInputElement>(m.root, '.cp-search-box input[type="search"]'), "done");
		const openSearchTitles = [...m.root.querySelectorAll(".cp-search .cp-task-row")]
			.filter((r) => r.closest(".cp-completed-group") === null)
			.map((r) => q(r, ".cp-task-title").textContent);
		expect(openSearchTitles).toEqual(["Open done"]);
		const group = q(m.root, ".cp-search .cp-completed-group");
		const toggle = q<HTMLButtonElement>(group, ".cp-completed-toggle");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(q(group, ".cp-completed-count").textContent).toBe("2");
		await click(toggle);
		const closedTitles = [...group.querySelectorAll(".cp-task-row .cp-task-title")].map((el) => el.textContent);
		expect(closedTitles).toEqual(["New done", "Old done"]);
	});
});
