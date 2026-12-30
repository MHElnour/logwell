// @vitest-environment happy-dom
import { render } from "preact";
import { describe, expect, it, vi } from "vitest";
import * as views from "../../src/app/views";
import * as format from "../../src/ui/format";
import { useFocus } from "../../src/ui/hooks";
import * as rowMeta from "../../src/ui/rowMeta";
import * as virtual from "../../src/ui/virtual";
import { type AppMount, byLabel, click, drawn, fakeTimers, flushEffects, holdQueue, mountApp, mountNode, q, seedTasks, settle, typeInto, undoDepth } from "./app-helpers";
import { cal, weekDates } from "./calendar-helpers";
import { input as habitInput } from "./habits-helpers";
import * as queries from "../../src/domain/queries";
import type { ListEntry, QueryContext } from "../../src/domain/queries";
import { TaskRow } from "../../src/ui/TaskRow";
import { type SyncLink, syncLinkId } from "../../src/domain/types";
import { type Change } from "../../src/app/tx";
import * as calendarPage from "../../src/ui/CalendarSection";
import * as focusPage from "../../src/ui/FocusSection";
import * as habitsPage from "../../src/ui/HabitsSection";
import * as matrixPage from "../../src/ui/MatrixSection";
import * as searchPage from "../../src/ui/SearchSection";
import * as sidebar from "../../src/ui/Sidebar";
import { DEFAULT_SETTINGS } from "../../src/app/settings";
import { appHarness, makeReadOnly, makeWritable, storeOverride } from "../app/harness";
import { linkedList, syncHarness } from "../app/sync-harness";
import { movedDate } from "../domain/recurrence-fixtures";
import { makeCalendarLink } from "../persistence/fixtures";
import { useOldSeries } from "../app/old-series";

// One change re-renders the Tasks section once, and a row whose own inputs did not
// change is not re-rendered. The counters wrap the pure functions the renders call: buildList (once per
// Tasks section render that rebuilds its rows), globalSearch (once per change of what Search reads, only while
// Search is shown), the format helper TaskRow calls on every render of a dated row, and what a list does once for all
// its rows: the split into open and completed (isOpenEntry) and the places of a windowed list (itemOffsets). The Sidebar
// is drawn with every redraw of the app, and each page (its section) counts its own.

vi.mock("../../src/app/views", async (importActual) => {
	const actual = await importActual<typeof import("../../src/app/views")>();
	return { ...actual, buildList: vi.fn(actual.buildList), globalSearch: vi.fn(actual.globalSearch) };
});
vi.mock("../../src/ui/format", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/format")>();
	return { ...actual, rowDateText: vi.fn(actual.rowDateText) };
});
vi.mock("../../src/ui/rowMeta", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/rowMeta")>();
	return { ...actual, metaLine: vi.fn(actual.metaLine) };
});

vi.mock("../../src/ui/CalendarSection", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/CalendarSection")>();
	return { ...actual, CalendarSection: vi.fn(actual.CalendarSection) };
});
vi.mock("../../src/ui/FocusSection", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/FocusSection")>();
	return { ...actual, FocusSection: vi.fn(actual.FocusSection) };
});
vi.mock("../../src/ui/HabitsSection", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/HabitsSection")>();
	return { ...actual, HabitsSection: vi.fn(actual.HabitsSection) };
});
vi.mock("../../src/ui/MatrixSection", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/MatrixSection")>();
	return { ...actual, MatrixSection: vi.fn(actual.MatrixSection) };
});
vi.mock("../../src/ui/SearchSection", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/SearchSection")>();
	return { ...actual, SearchSection: vi.fn(actual.SearchSection) };
});
vi.mock("../../src/ui/Sidebar", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/Sidebar")>();
	return { ...actual, Sidebar: vi.fn(actual.Sidebar) };
});
vi.mock("../../src/ui/virtual", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/virtual")>();
	return { ...actual, itemOffsets: vi.fn(actual.itemOffsets) };
});
vi.mock("../../src/domain/queries", async (importActual) => {
	const actual = await importActual<typeof import("../../src/domain/queries")>();
	return { ...actual, isOpenEntry: vi.fn(actual.isOpenEntry) };
});

describe("render passes", () => {
	useOldSeries();

	const builds = () => vi.mocked(views.buildList).mock.calls.length;
	const searches = () => vi.mocked(views.globalSearch).mock.calls.length;
	const rowRenders = () => vi.mocked(format.rowDateText).mock.calls.length;

	async function mountWithTasks(titles: string[]): Promise<{ m: AppMount; ids: string[] }> {
		const m = await mountApp();
		const ids: string[] = [];
		for (const title of titles) ids.push((await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: "2026-10-01" } })).task.id);
		await flushEffects();
		return { m, ids };
	}

	const rows = (m: AppMount) => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")];

	describe("render passes", () => {
		it("one edit renders the Tasks section once and only the changed row", async () => {
			const { m, ids } = await mountWithTasks(["A", "B", "C"]);
			expect(rows(m)).toHaveLength(3);
			const [b0, r0, s0] = [builds(), rowRenders(), searches()];
			await m.h.app.tasks.update(ids[1]!, { title: "B edited" });
			await flushEffects();
			expect(rows(m).map((r) => r.querySelector(".cp-task-title")!.textContent.trim())).toContain("B edited");
			expect(builds() - b0).toBe(1);
			expect(rowRenders() - r0).toBe(1);
			// The Search section is mounted but hidden: it searches nothing for the change (issue 41).
			expect(searches() - s0).toBe(0);
		});

		it("#41: Search reads the titles once per change while shown, and not again on a render without a change", async () => {
			const { m, ids } = await mountWithTasks(["Call the bank", "Buy milk", "Call mom"]);
			await click(m.root.querySelector('.cp-mode-bar [aria-label="Search"]'));
			const box = m.root.querySelector<HTMLInputElement>('.cp-search-box input[type="search"]')!;
			box.value = "call";
			box.dispatchEvent(new Event("input", { bubbles: true }));
			await flushEffects();
			const results = () => [...m.root.querySelectorAll<HTMLElement>(".cp-search .cp-task-row")];
			expect(results()).toHaveLength(2);
			const s0 = searches();
			await m.h.app.tasks.update(ids[1]!, { title: "Call the plumber" });
			await flushEffects();
			expect(results()).toHaveLength(3);
			expect(searches() - s0).toBe(1);
			// Selecting a result renders the section again; the tasks, query and filter are the same, so no search runs.
			const s1 = searches();
			await click(results()[0]);
			expect(m.root.querySelector(".cp-details-pane")).not.toBeNull();
			expect(searches() - s1).toBe(0);
			// A list renamed to match: Search reads the list names again.
			const s2 = searches();
			const list = await m.h.app.categories.create("Errands");
			await flushEffects();
			expect(m.root.querySelector(".cp-search")?.textContent).not.toContain("Call list");
			await m.h.app.categories.update(list.id, { name: "Call list" });
			await flushEffects();
			expect(searches() - s2).toBe(2);
			expect(m.root.querySelector(".cp-search")?.textContent).toContain("Call list");
		});

		it("#335: selecting one of many results splits off the completed ones and places the rows no second time", async () => {
			const h = await appHarness();
			seedTasks(h, 400, (i) => (i < 200 ? {} : { status: "completed", completedAt: "2026-09-30T10:00:00.000Z" }));
			const m = await mountApp({}, { harness: h });
			await click(m.root.querySelector('.cp-mode-bar [aria-label="Search"]'));
			await typeInto(m.root.querySelector<HTMLInputElement>('.cp-search-box input[type="search"]')!, "task");
			const counted = [vi.mocked(queries.isOpenEntry), vi.mocked(virtual.itemOffsets)];
			for (const f of counted) f.mockClear();
			await click(m.root.querySelector(".cp-search .cp-task-row"));
			expect(m.root.querySelector(".cp-search .cp-task-row.is-selected")).not.toBeNull();
			// The selected row, drawn again, asks once for itself.
			expect(counted.map((f) => f.mock.calls.length)).toEqual([1, 0]);
		});

		it("selecting a row re-renders only the row that was selected", async () => {
			const { m } = await mountWithTasks(["A", "B", "C"]);
			const r0 = rowRenders();
			await click(rows(m)[1]);
			expect(m.root.querySelector(".cp-details-pane")).not.toBeNull();
			expect(rowRenders() - r0).toBe(1);
			const r1 = rowRenders();
			await click(rows(m)[2]);
			// The row that lost the selection and the row that gained it.
			expect(rowRenders() - r1).toBe(2);
		});

		it("#221: selecting a done day renders only its row, and moving to another day only those two", async () => {
			const { m } = await mountWithTasks(["A"]);
			const rule = { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } as const;
			const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-09-28" }, repeat: { rule } });
			for (const date of ["2026-09-28", "2026-09-29", "2026-09-30"]) await m.h.app.recurrence.complete(task.id, date);
			m.handle.current!.showTasks({ kind: "completed" }, null);
			await flushEffects();
			const done = vi.mocked(rowMeta.metaLine).mock.calls;
			expect(rows(m)).toHaveLength(3);
			const r0 = done.length;
			await click(rows(m)[1]);
			expect(done.length - r0).toBe(1);
			const r1 = done.length;
			await click(rows(m)[2]);
			expect(done.length - r1).toBe(2);
		});

		it("showing Today when Today is already shown renders nothing", async () => {
			const { m } = await mountWithTasks(["A", "B", "C"]);
			const [b0, r0] = [builds(), rowRenders()];
			m.handle.current!.showSection("today");
			await settle();
			expect(builds() - b0).toBe(0);
			expect(rowRenders() - r0).toBe(0);
		});

		it("showing Today from another view still switches to Today", async () => {
			const { m } = await mountWithTasks(["A"]);
			await click(m.root.querySelector('.cp-mode-bar [aria-label="Calendar"]'));
			m.handle.current!.showSection("today");
			await settle();
			const shown = [...m.root.querySelectorAll<HTMLElement>(".cp-section")].filter((s) => !s.hidden);
			expect(shown).toHaveLength(1);
			expect(shown[0]!.querySelector(".cp-tasks")).not.toBeNull();
			expect(shown[0]!.querySelector(".cp-main-title")!.textContent).toBe("Today");
		});
	});

	describe("rows follow everything they draw", () => {
		const meta = (m: AppMount, nth: number) => rows(m)[nth]!.querySelector(".cp-task-meta")!.textContent;

		it("a renamed list, a recolored tag and a subtask count reach the rows that show them", async () => {
			const m = await mountApp();
			const list = await m.h.app.categories.create("Errands");
			const tag = await m.h.app.tags.create("urgent");
			const parent = await m.h.app.tasks.create({ title: "Parent", categoryId: list.id, tagKeys: [tag.key], scheduled: { kind: "date", date: "2026-10-01" } });
			await m.h.app.tasks.create({ title: "Sub 1", parentId: parent.task.id, scheduled: { kind: "date", date: "2026-10-01" } });
			const sub2 = await m.h.app.tasks.create({ title: "Sub 2", parentId: parent.task.id, scheduled: { kind: "date", date: "2026-10-01" } });
			await flushEffects();
			const parentRow = () => rows(m).findIndex((r) => r.querySelector(".cp-task-title")!.textContent.trim() === "Parent");
			expect(meta(m, parentRow())).toContain("Errands");
			expect(meta(m, parentRow())).toContain("0/2");
			await m.h.app.categories.update(list.id, { name: "Chores" });
			await flushEffects();
			expect(meta(m, parentRow())).toContain("Chores");
			await m.h.app.tasks.complete(sub2.task.id);
			await flushEffects();
			expect(meta(m, parentRow())).toContain("1/2");
			const pill = () => rows(m)[parentRow()]!.querySelector(".cp-meta-tag")!;
			const before = pill().className;
			await m.h.app.tags.setColor(tag.key, "purple");
			await flushEffects();
			expect(pill().className).not.toBe(before);
		});

		it("the sidebar counts and the Upcoming list follow a change of the week start", async () => {
			const m = await mountApp();
			let weekStart = "MO";
			(m.h.app as unknown as { settings: { weekStart: () => string } }).settings.weekStart = () => weekStart;
			// Every second week on Sunday and Monday, anchored on Sunday 2026-10-04 (a picked weekday, so the anchor stays) and
			// without a week start of its own.
			const rule = { freq: "weekly", interval: 2, weekdays: ["MO", "SU"], monthly: null, afterCompletion: false, time: null, tz: null };
			const t = (await m.h.app.tasks.create({ title: "Biweekly", scheduled: { kind: "date", date: "2026-10-04" }, repeat: { rule } } as never)).task;
			// The service stamps the setting on a new rule; drop it, so the setting decides the weeks (an older rule has none).
			for (const v of m.h.app.store.state.tasks.get(t.id)!.recurrence!.versions) delete (v.rule as { weekStart?: string }).weekStart;
			// Sunday Oct 4 and, in Monday weeks, Monday Oct 12 done.
			await m.h.app.tasks.complete(t.id);
			await m.h.app.tasks.complete(t.id);
			await m.rerender();
			await flushEffects();
			const upcoming = () => {
				const item = [...m.root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((i) => i.textContent.includes("Upcoming"))!;
				return item.querySelector(".cp-count")?.textContent ?? "0";
			};
			// Monday weeks: the next one is Sunday 2026-10-18, beyond the upcoming range.
			expect(upcoming()).toBe("0");
			weekStart = "SU";
			await m.rerender();
			await flushEffects();
			// Sunday weeks: Monday 2026-10-05 is in the week of the anchor and still open.
			expect(upcoming()).toBe("1");
		});

		it("a task's focused time reaches its row without the task record changing", async () => {
			const { m, ids } = await mountWithTasks(["A", "B"]);
			const session = (minutes: number) => ({
				id: "s1",
				deviceId: "d",
				taskId: ids[0]!,
				taskTitleSnapshot: "A",
				plannedSec: 1500,
				status: "completed" as const,
				segments: [{ start: "2026-10-01T08:00:00.000Z", end: new Date(Date.parse("2026-10-01T08:00:00.000Z") + minutes * 60_000).toISOString() }],
				unobserved: [],
				splitFrom: null,
				startedAt: "2026-10-01T08:00:00.000Z",
				endedAt: "2026-10-01T09:00:00.000Z",
				finalizedAt: "2026-10-01T09:00:00.000Z",
			});
			const task = m.h.app.store.state.tasks.get(ids[0]!);
			const focus = () => rows(m)[0]!.querySelector(".cp-meta-focus")?.textContent ?? "";
			expect(focus()).toBe("");
			await m.h.app.store.run("Edit focus record", (tx) => tx.put("focusSessions", session(25) as never));
			await flushEffects();
			const first = focus();
			expect(first).toContain("25");
			await m.h.app.store.run("Edit focus record", (tx) => tx.put("focusSessions", session(50) as never));
			await flushEffects();
			expect(focus()).toContain("50");
			expect(focus()).not.toBe(first);
			expect(m.h.app.store.state.tasks.get(ids[0]!)).toBe(task);
		});

		it("a repeating task's occurrence date follows the week start without the task record changing", async () => {
			const m = await mountApp();
			let weekStart = "MO";
			(m.h.app as unknown as { settings: { weekStart: () => string } }).settings.weekStart = () => weekStart;
			// Every second week on Sunday and Monday from Sunday 2026-10-04: once Sunday is done, the week start decides whether
			// Monday Oct 5 or Oct 12 is next.
			const rule = { freq: "weekly", interval: 2, weekdays: ["MO", "SU"], monthly: null, afterCompletion: false, time: null, tz: null };
			const t = (await m.h.app.tasks.create({ title: "Biweekly", scheduled: { kind: "date", date: "2026-10-04" }, repeat: { rule } } as never)).task;
			for (const v of m.h.app.store.state.tasks.get(t.id)!.recurrence!.versions) delete (v.rule as { weekStart?: string }).weekStart;
			await m.h.app.tasks.complete(t.id);
			await m.rerender();
			await flushEffects();
			await click([...m.root.querySelectorAll<HTMLElement>(".cp-sidebar-item")].find((i) => i.textContent.includes("Inbox")));
			await flushEffects();
			const task = m.h.app.store.state.tasks.get(t.id);
			const dateText = () => rows(m).find((r) => r.querySelector(".cp-task-title")!.textContent.includes("Biweekly"))!.querySelector(".cp-meta-date")!.textContent;
			const before = dateText();
			weekStart = "SU";
			await m.rerender();
			await flushEffects();
			expect(dateText()).not.toBe(before);
			expect(m.h.app.store.state.tasks.get(t.id)).toBe(task);
		});

		it("a change of the group's day redraws the row, and the same group day does not", async () => {
			const { m, ids } = await mountWithTasks(["A"]);
			const task = m.h.app.store.state.tasks.get(ids[0]!)!;
			const entry = { task, depth: 0, parentTitle: null, occurrence: null, schedule: task.scheduled } as ListEntry;
			const host = mountNode(null);
			const props = { host: m.host, state: m.h.app.store.state, entry, ctx: { today: "2026-10-01", zone: "Europe/Berlin" } as QueryContext, selected: false, showCategory: false, subtasks: undefined, onSelect: () => undefined };
			const draw = (groupDay: string | null) => render(<TaskRow {...props} groupDay={groupDay} />, host);
			draw(null);
			expect(host.querySelector(".cp-meta-date")!.textContent).toBe("Today");
			const r0 = rowRenders();
			draw(null);
			expect(rowRenders() - r0).toBe(0);
			draw("2026-10-01");
			expect(rowRenders() - r0).toBe(1);
			expect(host.querySelector(".cp-meta-date")).toBeNull();
		});

		it("the due date text follows a change of the display day", async () => {
			// Timed, so the row says its time under Today (an all-day task says nothing there).
			const m = await mountApp();
			await m.h.app.tasks.create({ title: "A", scheduled: { kind: "datetime", local: "2026-10-01T19:00", tz: "Europe/Berlin" } });
			await flushEffects();
			const date = () => rows(m)[0]!.querySelector(".cp-meta-date")!.textContent;
			const before = date();
			expect(before).toBeTruthy();
			// A day later: the same task is now overdue and reads differently.
			m.h.clock.advance(2 * 86_400_000);
			await m.rerender();
			await flushEffects();
			expect(date()).not.toBe(before);
		});
	});

	describe("a moved date of a repeating task", () => {
		it.each(["List", "Board"] as const)("#13: %s: a move redraws the row of its task alone, also when the task record does not change", async (mode) => {
			const { m } = await mountWithTasks(["Plain"]);
			const rule = { freq: "weekly", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null };
			const repeating = async (title: string) => (await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule } } as never)).task;
			const [gym] = [await repeating("Gym"), await repeating("Piano")];
			await flushEffects();
			if (mode === "Board") await click([...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-segmented button")].find((b) => b.textContent.includes("Board")));
			await flushEffects();
			const marks = () => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-meta-moved")].map((e) => e.textContent.trim());
			expect(marks()).toEqual([]);

			const r0 = rowRenders();
			await m.h.app.tasks.update(gym.id, { scheduled: { kind: "datetime", local: "2026-10-01T18:00", tz: "Europe/Berlin" }, occurrence: { date: "2026-10-01", scope: "only" } });
			await flushEffects();
			expect(marks()).toEqual(["Moved from Thu, Oct 1"]);
			expect(rowRenders() - r0).toBe(1);

			// The same move arriving with the database file: only the override changes.
			const task = m.h.app.store.state.tasks.get(gym.id);
			const r1 = rowRenders();
			await storeOverride(m.h, movedDate("2026-10-01", "2026-10-01", gym.id));
			await flushEffects();
			expect(m.h.app.store.state.tasks.get(gym.id)).toBe(task);
			expect(marks()).toEqual([]);
			expect(rowRenders() - r1).toBe(1);
		});
	});

	describe("board cards", () => {
		it("one edit re-renders only the changed card, and selecting a card re-renders the two it concerns", async () => {
			const { m, ids } = await mountWithTasks(["A", "B", "C"]);
			const board = [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-segmented button")].find((b) => b.textContent.includes("Board"))!;
			await click(board);
			await flushEffects();
			const cards = () => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-card")];
			expect(cards()).toHaveLength(3);
			const r0 = rowRenders();
			await m.h.app.tasks.update(ids[1]!, { title: "B edited" });
			await flushEffects();
			expect(cards().map((c) => c.querySelector(".cp-board-title")!.textContent.trim())).toContain("B edited");
			expect(rowRenders() - r0).toBe(1);
			const r1 = rowRenders();
			await click(cards()[0]!.querySelector(".cp-board-item"));
			expect(rowRenders() - r1).toBe(1);
			const r2 = rowRenders();
			await click(cards()[2]!.querySelector(".cp-board-item"));
			expect(rowRenders() - r2).toBe(2);
		});

		it("#135: a card shows its focused time, as the row does, and redraws when only that changes", async () => {
			const { m, ids } = await mountWithTasks(["A", "B"]);
			const board = [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-segmented button")].find((b) => b.textContent.includes("Board"))!;
			await click(board);
			await flushEffects();
			const session = (minutes: number) => ({
				id: "s1",
				deviceId: "d",
				taskId: ids[0]!,
				taskTitleSnapshot: "A",
				plannedSec: 1500,
				status: "completed" as const,
				segments: [{ start: "2026-10-01T08:00:00.000Z", end: new Date(Date.parse("2026-10-01T08:00:00.000Z") + minutes * 60_000).toISOString() }],
				unobserved: [],
				splitFrom: null,
				startedAt: "2026-10-01T08:00:00.000Z",
				endedAt: "2026-10-01T09:00:00.000Z",
				finalizedAt: "2026-10-01T09:00:00.000Z",
			});
			const card = (title: string) =>
				[...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-card")].find((c) => c.querySelector(".cp-board-title")!.textContent.trim() === title)!;
			const focus = () => card("A").querySelector(".cp-meta-focus")?.textContent ?? "";
			expect(focus()).toBe("");
			await m.h.app.store.run("Edit focus record", (tx) => tx.put("focusSessions", session(25) as never));
			await flushEffects();
			expect(focus()).toContain("25");
			await m.h.app.store.run("Edit focus record", (tx) => tx.put("focusSessions", session(50) as never));
			await flushEffects();
			expect(focus()).toContain("50");
			expect(card("B").querySelector(".cp-meta-focus")).toBeNull();
		});

		it("a card shows a change of its nested subtask", async () => {
			const m = await mountApp();
			const parent = await m.h.app.tasks.create({ title: "Parent", scheduled: { kind: "date", date: "2026-10-01" } });
			const sub = await m.h.app.tasks.create({ title: "Sub", parentId: parent.task.id, scheduled: { kind: "date", date: "2026-10-01" } });
			await flushEffects();
			const board = [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-segmented button")].find((b) => b.textContent.includes("Board"))!;
			await click(board);
			await flushEffects();
			const subTitles = () => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-subs .cp-board-title")].map((e) => e.textContent.trim());
			expect(subTitles()).toEqual(["Sub"]);
			await m.h.app.tasks.update(sub.task.id, { title: "Sub renamed" });
			await flushEffects();
			expect(subTitles()).toEqual(["Sub renamed"]);
		});
	});

	describe("useFocus", () => {
		it("does not re-render on mount when the timer did not change", async () => {
			const m = await mountApp();
			const root = document.createElement("div");
			let renders = 0;
			function Probe() {
				useFocus(m.host, true);
				renders++;
				return <span />;
			}
			render(<Probe />, root);
			await flushEffects();
			expect(renders).toBe(1);
			render(null, root);
		});

		it("still re-renders when the timer changed between the render and the subscription", async () => {
			const m = await mountApp();
			const root = document.createElement("div");
			let last: ReturnType<typeof useFocus> | null = null;
			function Probe() {
				last = useFocus(m.host, true);
				return <span />;
			}
			render(<Probe />, root);
			// Between the render and its effects: a timer starts.
			await m.h.app.focus.start({ rounds: 1, focusSec: 60, breakSec: 60, longBreakSec: 60 }, null);
			await flushEffects();
			expect(last!.timer).not.toBeNull();
			await m.h.app.focus.stop();
			render(null, root);
		});
	});
});

describe("rows and sync links", () => {
	// Performance: the "Not synced" chip reads links, and a write to links must redraw only the rows whose own
	// link (or whose list's link) changed, never every row.

	const rowRenders = () => vi.mocked(format.rowDateText).mock.calls.length;

	describe("rows and links", () => {
		it("a link write redraws only the row of that task, and a link of a task not shown redraws none", async () => {
			const m = await mountApp();
			const ids: string[] = [];
			for (const title of ["A", "B", "C"]) ids.push((await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: "2026-10-01" } })).task.id);
			const inboxLink = { kind: "list" as const, logwellId: "inbox", ttId: "p", ttProjectId: null, etag: null, base: {}, noteBySync: false, lastPulledAt: null, modifiedAt: "x" };
			const put = (link: typeof inboxLink | (Omit<typeof inboxLink, "kind"> & { kind: "task"; mode: "localOnly" })) =>
				m.h.app.store.run("test links", (tx) => void tx.put("syncLinks", link), { undoable: false });
			await put(inboxLink);
			await flushEffects();
			const rows = () => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")];
			expect(rows()).toHaveLength(3);
			const r0 = rowRenders();
			await put({ ...inboxLink, kind: "task", logwellId: ids[1]!, ttId: "t", mode: "localOnly" });
			await flushEffects();
			expect(rowRenders() - r0).toBe(1);
			expect(rows().filter((r) => r.querySelector(".cp-meta-notsynced") !== null)).toHaveLength(1);
			const r1 = rowRenders();
			await put({ ...inboxLink, kind: "task", logwellId: "00000000-0000-4000-8000-0000000000ff", ttId: "u", mode: "localOnly" });
			await flushEffects();
			expect(rowRenders() - r1).toBe(0);
			expect(m.h.app.store.state.syncLinks.has(syncLinkId("task", ids[1]!))).toBe(true);
			// A sync rewrites the list's link and the tasks' links without changing what the chip shows: no row is redrawn.
			const r2 = rowRenders();
			await put({ ...inboxLink, modifiedAt: "y" });
			await put({ ...inboxLink, kind: "task", logwellId: ids[0]!, ttId: "a" } as never);
			await put({ ...inboxLink, kind: "task", logwellId: ids[1]!, ttId: "t", mode: "localOnly", modifiedAt: "z" });
			await flushEffects();
			expect(rowRenders() - r2).toBe(0);
		});

		it("a write of the calendar links of shown tasks redraws no row", async () => {
			const m = await mountApp();
			const ids: string[] = [];
			for (const title of ["A", "B"]) ids.push((await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: "2026-10-01" } })).task.id);
			await flushEffects();
			const before = rowRenders();
			await m.h.app.store.run("test links", (tx) => ids.forEach((id) => tx.put("calendarLinks", makeCalendarLink(id))), { undoable: false });
			await flushEffects();
			expect(m.h.app.store.state.calendarLinks.size).toBe(2);
			expect(rowRenders() - before).toBe(0);
		});
	});
});

describe("app redraws and sync links", () => {
	// A sync writes the links in commands of their own, right after what it pulled. Most of those writes alter no mark on
	// screen (an etag, the last pull), and then the app is not drawn again.

	const redraws = () => vi.mocked(sidebar.Sidebar).mock.calls.length;

	it("#341: a sync that pulls changes redraws the app once", async () => {
		const s = await syncHarness();
		const m = await mountApp({}, { harness: s.h });
		const { listId } = await linkedList(s);
		for (const title of ["Call the bank", "Buy milk", "Water the plants"]) await s.h.app.tasks.create({ title, categoryId: listId, scheduled: { kind: "date", date: "2026-10-01" } });
		await s.sync.sync();
		await flushEffects();
		for (const title of ["Call the bank", "Buy milk"]) s.tt.edit(s.ttIdOf(title), { title: `${title} today` });
		s.tick();
		const labels: string[] = [];
		s.h.app.store.bus.on("changed", (e) => labels.push(e.label));
		const before = redraws();
		expect((await s.sync.sync()).pulled).toBe(2);
		await flushEffects();
		// What it pulled, the links of that, the time of the pull.
		expect(labels).toHaveLength(3);
		expect(redraws() - before).toBe(1);
		const titles = [...m.root.querySelectorAll(".cp-tasks .cp-task-title")].map((t) => t.textContent.trim());
		expect(titles.sort()).toEqual(["Buy milk today", "Call the bank today", "Water the plants"]);
	});

	const link = (over: Partial<SyncLink> = {}): SyncLink => ({ kind: "task", logwellId: "t1", ttId: "tt1", ttProjectId: "p", etag: "a", base: {}, noteBySync: false, lastPulledAt: null, modifiedAt: "x", ...over });
	const change = (before: SyncLink | undefined, after: SyncLink | undefined): Change => ({ c: "syncLinks", id: "task:t1", before, after });
	const unseen = change(link(), link({ etag: "b", modifiedAt: "y" }));

	it.each<{ name: string; emit: (store: AppMount["h"]["app"]["store"]) => void; drawn: number }>([
		{ name: "link writes that alter no mark", emit: (s) => s.bus.emit("changed", { label: "x", changes: [unseen, unseen] }), drawn: 0 },
		{ name: "one link among them that alters a mark", emit: (s) => s.bus.emit("changed", { label: "x", changes: [unseen, change(link(), link({ mode: "localOnly" }))] }), drawn: 1 },
		{ name: "a link write together with another record", emit: (s) => s.bus.emit("changed", { label: "x", changes: [unseen, { c: "tasks", id: "t1", before: undefined, after: undefined }] }), drawn: 1 },
		{ name: "a change without a list of records", emit: (s) => s.bus.emit("changed", { label: "x" }), drawn: 1 },
		{ name: "a change of the status", emit: (s) => s.notifyStatus(), drawn: 1 },
	])("#341: $name: $drawn redraws", async ({ emit, drawn: expected }) => {
		const m = await mountApp();
		await flushEffects();
		const before = redraws();
		emit(m.h.app.store);
		await flushEffects();
		expect(redraws() - before).toBe(expected);
	});
});

describe("hidden pages", () => {
	// Every page stays mounted while another one is shown. A hidden one is not drawn again for a change: it is drawn once
	// when it is shown, and that first drawing already has everything that happened meanwhile.

	const PAGES = ["Calendar", "Focus", "Habits", "Matrix", "Search"] as const;
	type Page = (typeof PAGES)[number];
	const draws = (): Record<Page, number> => ({
		Calendar: vi.mocked(calendarPage.CalendarSection).mock.calls.length,
		Focus: vi.mocked(focusPage.FocusSection).mock.calls.length,
		Habits: vi.mocked(habitsPage.HabitsSection).mock.calls.length,
		Matrix: vi.mocked(matrixPage.MatrixSection).mock.calls.length,
		Search: vi.mocked(searchPage.SearchSection).mock.calls.length,
	});
	const drawsSince = (before: Record<Page, number>) => Object.fromEntries(PAGES.map((p) => [p, draws()[p] - before[p]]));
	const button = (m: AppMount, page: Page | "Tasks") => byLabel(q(m.root, ".cp-mode-bar"), page)!;
	const shown = (m: AppMount) => q(m.root, ".cp-section:not([hidden])");

	/** Every page was opened, with a task selected where a page has details; Tasks is shown. */
	async function openedPages() {
		const m = await mountApp();
		const { app } = m.h;
		const { task } = await app.tasks.create({ title: "Call the bank", scheduled: { kind: "date", date: "2026-10-01" } });
		const habit = await app.habits.create(habitInput({ name: "Stretch", goal: { type: "binary", target: 1, unit: null, period: "day" } }));
		for (const page of PAGES) {
			await click(button(m, page));
			if (page === "Search") await typeInto(q<HTMLInputElement>(m.root, '.cp-search-box input[type="search"]'), "call");
			const entry = shown(m).querySelector(".cp-cal-entry, .cp-task-row");
			if (entry !== null) await click(entry);
		}
		await click(button(m, "Tasks"));
		await flushEffects();
		return { m, id: task.id, habitId: habit.id };
	}

	it("#341: a change draws no hidden page", async () => {
		const { m, id, habitId } = await openedPages();
		const before = draws();
		await m.h.app.tasks.update(id, { title: "Call the dentist" });
		await m.h.app.habits.toggle(habitId, "2026-10-01", true);
		await flushEffects();
		expect(q(m.root, ".cp-tasks .cp-task-title").textContent.trim()).toBe("Call the dentist");
		expect(drawsSince(before)).toEqual({ Calendar: 0, Focus: 0, Habits: 0, Matrix: 0, Search: 0 });
	});

	it.each(PAGES)("#341: a change draws %s once while it is shown, and no other page", async (page) => {
		const { m, id } = await openedPages();
		await click(button(m, page));
		await flushEffects();
		const before = draws();
		await m.h.app.tasks.update(id, { title: "Call the dentist" });
		await flushEffects();
		expect(drawsSince(before)).toEqual({ Calendar: 0, Focus: 0, Habits: 0, Matrix: 0, Search: 0, [page]: 1 });
	});

	type Opened = Awaited<ReturnType<typeof openedPages>>;
	const titles = (m: AppMount) => [...shown(m).querySelectorAll<HTMLElement>(".cp-cal-entry .cp-sr-only, .cp-task-row .cp-task-title")].map((e) => e.textContent.trim().split(",")[0]);
	const detailsTitle = (m: AppMount) => shown(m).querySelector<HTMLTextAreaElement>(".cp-details-title")?.value;
	const rename = ({ m, id }: Opened) => m.h.app.tasks.update(id, { title: "Call the dentist" });
	const renamed = (m: AppMount) => expect([titles(m), detailsTitle(m)]).toEqual([["Call the dentist"], "Call the dentist"]);

	it.each<{ name: string; change: (o: Opened) => Promise<unknown>; sees: Partial<Record<Page, (m: AppMount) => void>> }>([
		{ name: "a renamed task", change: rename, sees: { Calendar: renamed, Matrix: renamed, Search: renamed } },
		{
			name: "an undone change",
			change: async (o) => {
				await rename(o);
				await settle();
				await o.m.h.app.store.undo();
			},
			sees: { Calendar: (m) => expect([titles(m), detailsTitle(m)]).toEqual([["Call the bank"], "Call the bank"]) },
		},
		{
			name: "a deleted task",
			change: ({ m, id }) => m.h.app.tasks.delete(id),
			sees: Object.fromEntries((["Calendar", "Matrix", "Search"] as const).map((page) => [page, (m: AppMount) => expect(shown(m).querySelector(".cp-details")!.textContent).toContain("no longer available")])),
		},
		{
			name: "a file that became read-only, then was repaired with another content",
			change: async ({ m }) => {
				await m.h.saveNow();
				const saved = m.h.dbText();
				await makeReadOnly(m.h);
				m.h.app.store.notifyStatus();
				await settle();
				await makeWritable(m.h, saved.replaceAll("Call the bank", "Call the dentist"));
				m.h.app.store.notifyReloaded();
			},
			sees: { Calendar: renamed, Matrix: renamed, Search: renamed },
		},
		{
			name: "another first day of the week",
			change: async ({ m }) => {
				m.host.settings = () => ({ ...DEFAULT_SETTINGS, weekStart: "SU" });
				await m.rerender();
			},
			sees: { Calendar: (m) => expect(weekDates(m.root)[0]).toBe("2026-09-27") },
		},
		{
			name: "a new day",
			change: async ({ m }) => {
				m.h.clock.set("2026-10-02T08:00:00.000Z");
				await m.rerender();
			},
			sees: {
				Calendar: (m) => expect(cal(m.root).querySelector(".cp-cal-dayhead.is-today")!.getAttribute("data-date")).toBe("2026-10-02"),
				Matrix: (m) => expect(shown(m).textContent).toContain("Overdue"),
			},
		},
		{
			name: "another time zone",
			change: async ({ m }) => {
				(m.h.app as unknown as { settings: { zone: () => string } }).settings.zone = () => "America/New_York";
				await m.rerender();
			},
			// 10:00 UTC is 06:00 there.
			sees: { Calendar: (m) => expect(cal(m.root).querySelector<HTMLElement>(".cp-cal-now")!.style.getPropertyValue("--cp-start")).toBe("360") },
		},
		{ name: "a check-in", change: ({ m, habitId }) => m.h.app.habits.toggle(habitId, "2026-10-01", true), sees: { Habits: (m) => expect(q(shown(m), ".cp-habit-check").getAttribute("aria-pressed")).toBe("true") } },
		{ name: "a running timer", change: ({ m, id }) => m.h.app.focus.start({ rounds: 1, focusSec: 1500, breakSec: 300, longBreakSec: 900 }, id), sees: { Focus: (m) => expect(shown(m).textContent).toContain("Pause") } },
		{
			name: "a timer that ran out",
			change: async ({ m, id }) => {
				await m.h.app.focus.start({ rounds: 1, focusSec: 60, breakSec: 60, longBreakSec: 60 }, id);
				for (let i = 0; i < 61; i++) {
					m.h.clock.advance(1000);
					await m.h.app.focus.tick();
				}
			},
			sees: { Focus: (m) => expect([q(shown(m), ".cp-focus-today").textContent, shown(m).textContent.includes("Pause")]).toEqual(["1m today", false]) },
		},
		{
			name: "a timer that ran and was stopped",
			change: async ({ m, id }) => {
				await m.h.app.focus.start({ rounds: 1, focusSec: 1500, breakSec: 300, longBreakSec: 900 }, id);
				await settle();
				m.h.clock.advance(10 * 60_000);
				await m.h.app.focus.stop();
			},
			sees: { Focus: (m) => expect([q(shown(m), ".cp-focus-today").textContent, shown(m).querySelector(".cp-focus-history")!.textContent]).toEqual(["10m today", expect.stringContaining("Call the bank")]) },
		},
	])("#341: the first drawing of each page has $name from while it was hidden", async ({ change, sees }) => {
		const opened = await openedPages();
		const { m } = opened;
		await change(opened);
		await flushEffects();
		for (const page of PAGES) {
			button(m, page).click();
			await drawn();
			sees[page]?.(m);
			// Nothing is left to come: drawing everything again, its effects included, changes nothing.
			const first = shown(m).innerHTML;
			await flushEffects();
			await m.rerender();
			expect(shown(m).innerHTML).toBe(first);
		}
		expect(m.host.messages).toEqual([]);
	});

	it.each(["Calendar", "Matrix", "Search"] as const)("#341: %s shows the stored title after an edit that was saved and undone while it was hidden", async (page) => {
		const { m, id } = await openedPages();
		await click(button(m, page));
		const stored = () => m.h.app.store.state.tasks.get(id)!.title;
		const title = q<HTMLTextAreaElement>(shown(m), ".cp-details-title");
		// Leaving the page takes the focus from the field, which saves it: the save lands when the page is hidden.
		const release = holdQueue(m);
		title.focus();
		await typeInto(title, "Call the dentist");
		title.blur();
		await click(button(m, "Tasks"));
		release();
		await settle();
		expect(stored()).toBe("Call the dentist");
		await m.h.app.store.undo();
		await settle();
		button(m, page).click();
		await drawn();
		expect([detailsTitle(m), stored()]).toEqual(["Call the bank", "Call the bank"]);
		const steps = undoDepth(m);
		title.focus();
		title.blur();
		await settle();
		expect([stored(), undoDepth(m)]).toEqual(["Call the bank", steps]);
	});
});

describe("Tasks section memoization", () => {
	// The Tasks section builds its rows and its Completed group (one `buildList`) only when their inputs change:
	// selecting a row, which only moves `selectedId`, must not rebuild them.

	describe("Tasks section memoization", () => {
		it("does not rebuild the rows or the Completed group when only the selection changes", async () => {
			const m = await mountApp();
			await m.h.app.tasks.create({ title: "Ship it", scheduled: { kind: "date", date: "2026-10-01" } });
			await settle();
			const build = vi.mocked(views.buildList);
			const row = m.root.querySelector<HTMLElement>(".cp-tasks .cp-task-row .cp-task-title")!;
			expect(row.textContent.trim()).toBe("Ship it");
			const before = build.mock.calls.length;
			expect(before).toBeGreaterThan(0);
			await click(row);
			expect(m.root.querySelector(".cp-details-pane")).not.toBeNull();
			expect(build.mock.calls.length).toBe(before);
		});
	});
});

describe("render passes with the hold", () => {
	// Completing a task renders the Tasks section once (the row is held among the open rows in that same pass),
	// then once more when the 450 ms hold ends. Fake timers drive the hold; what they still hold is run before the
	// real timers return, so Preact's effect scheduling is not left waiting for the next test.

	const builds = () => vi.mocked(views.buildList).mock.calls.length;
	const rows = (m: AppMount) => [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")];

	describe("render passes with the hold on a completed row", () => {
		it("completing a task renders the Tasks section once, then once more when the hold ends", async () => {
			const m = await mountApp();
			const ids: string[] = [];
			for (const title of ["A", "B"]) ids.push((await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: "2026-10-01" } })).task.id);
			await settle();
			await new Promise((r) => setTimeout(r, 120));
			fakeTimers();
			const b0 = builds();
			await m.h.app.tasks.complete(ids[0]!);
			for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
			await vi.advanceTimersByTimeAsync(150);
			// The completed row is held among the open rows in the same pass.
			expect(builds() - b0).toBe(1);
			expect(rows(m)).toHaveLength(2);
			expect(rows(m).filter((r) => r.classList.contains("is-completed"))).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(450);
			expect(builds() - b0).toBe(2);
			expect(rows(m)).toHaveLength(1);
		});
	});
});
