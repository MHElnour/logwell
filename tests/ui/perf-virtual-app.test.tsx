// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { LINGER_MS } from "../../src/ui/useLingering";
import { type AppHarness, appHarness } from "../app/harness";
import { type AppMount, click, fakeTimers, mountApp, restoreTimers, rowOf, seedTasks, settle, sidebarItem, tagRow, taskId, typeInto } from "./app-helpers";
import { openViewMenu, pickItem } from "./view-menu-helpers";
import { type FakeLayout, fakeLayout } from "./virtual-layout";

// The windowed-list checks that need the whole Tasks
// section (lingering, Undo, new tasks, "Search this list", selection and details, the counts), with 2,000 Inbox
// tasks over the fake layout of virtual-layout.ts (rows 52 px, a 520 px viewport).

const ROW = 52;
const VIEWPORT = 520;
const COUNT = 2000;

let layout: FakeLayout | null = null;
afterEach(async () => {
	await restoreTimers();
	layout?.restore();
	layout = null;
});

interface Mount extends AppMount {
	main: HTMLElement;
}

async function mount(): Promise<Mount> {
	const h: AppHarness = await appHarness();
	seedTasks(h, COUNT);
	layout = fakeLayout({
		viewport: (el) => (el.classList.contains("cp-main") ? VIEWPORT : undefined),
		height: (el) => (el.classList.contains("cp-task-row") ? ROW : undefined),
	});
	const m = await mountApp({}, { harness: h });
	await click(sidebarItem(m.root, "Inbox"));
	return Object.assign(m, { main: m.root.querySelector<HTMLElement>(".cp-tasks .cp-main")! });
}

const rows = (m: Mount) => [...m.main.querySelectorAll<HTMLElement>(".cp-task-row")];

/** The row's top inside the list content (row 0 is at 0). */
const listTop = (m: Mount, el: HTMLElement) => el.getBoundingClientRect().top - m.main.querySelector(".cp-task-rows")!.getBoundingClientRect().top;

describe("the Tasks section with 2,000 rows", () => {
	it("draws a window of rows; the count pill still shows every task", async () => {
		const m = await mount();
		expect(m.root.querySelector(".cp-tasks .cp-main-title")!.textContent).toBe("Inbox");
		expect(rows(m).length).toBeLessThan(40);
		expect(m.root.querySelector(".cp-count-pill")!.textContent).toBe(String(COUNT));
	});

	it("a completed row lingers for its hold time, then leaves without moving the scroll position; Undo puts it back", async () => {
		fakeTimers();
		const m = await mount();
		await layout!.scrollTo(m.main, 1000 * ROW);
		const top = m.main.scrollTop;
		const row = rowOf(m.main, 1003)!;
		row.querySelector<HTMLInputElement>(".cp-task-checkbox")!.click();
		await settle();
		expect(m.h.app.store.state.tasks.get(taskId(1004))!.status).toBe("completed");
		// Held among the open rows, in place, for the check animation.
		expect(rowOf(m.main, 1003)).toBe(row);
		expect(row.classList.contains("is-completed")).toBe(true);
		expect(listTop(m, row)).toBe(1003 * ROW);
		await vi.advanceTimersByTimeAsync(LINGER_MS - 1);
		await settle();
		expect(rowOf(m.main, 1003)).toBe(row);
		await vi.advanceTimersByTimeAsync(1);
		await settle();
		expect(rowOf(m.main, 1003)).toBeNull();
		expect(m.main.scrollTop).toBe(top);
		expect(listTop(m, rowOf(m.main, 1004)!)).toBe(1003 * ROW);
		expect(await m.h.app.store.undo()).not.toBeNull();
		await settle();
		const back = rowOf(m.main, 1003)!;
		expect(back).not.toBeNull();
		expect(back.classList.contains("is-completed")).toBe(false);
		expect(listTop(m, back)).toBe(1003 * ROW);
		expect(m.main.scrollTop).toBe(top);
	});

	it("a new task goes to the end as today, and the scroll position is kept", async () => {
		const m = await mount();
		const { task } = await m.h.app.tasks.create({ title: "Fresh" });
		await settle();
		// The last row is always drawn, the one before it only near the view.
		expect(rowOf(m.main, COUNT - 1)).toBeNull();
		expect(m.main.scrollTop).toBe(0);
		await layout!.scrollTo(m.main, (COUNT + 1) * ROW);
		const fresh = m.main.querySelector<HTMLElement>(`.cp-task-row[data-task-id="${task.id}"]`)!;
		expect(fresh).not.toBeNull();
		expect(listTop(m, fresh)).toBe(COUNT * ROW);
		const { task: second } = await m.h.app.tasks.create({ title: "Fresher" });
		await settle();
		expect(m.main.querySelector(`.cp-task-row[data-task-id="${second.id}"]`)).not.toBeNull();
	});

	it("Search this list filters as today; a short result draws every row, plain", async () => {
		const m = await mount();
		const search = m.root.querySelector<HTMLInputElement>(".cp-tasks .cp-view-search")!;
		search.value = "Task 199";
		search.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		// "Task 199" and "Task 1990".."Task 1999".
		expect(rows(m).map((r) => r.querySelector(".cp-task-title")!.textContent.trim()).sort()).toEqual(
			["Task 199", ...Array.from({ length: 10 }, (_, i) => `Task 199${i}`)].sort(),
		);
		expect(m.main.querySelector(".cp-virtual-spacer")).toBeNull();
		search.value = "Task";
		search.dispatchEvent(new Event("input", { bubbles: true }));
		await settle();
		expect(rows(m).length).toBeLessThan(40);
		expect(m.main.querySelector(".cp-virtual-spacer")).not.toBeNull();
	});

	it("selecting a row far down opens its details; the row stays selected and in view, also after scrolling away and back", async () => {
		const m = await mount();
		await layout!.scrollTo(m.main, 1200 * ROW);
		const top = m.main.scrollTop;
		await click(rowOf(m.main, 1204));
		expect(m.root.querySelector(".cp-tasks")!.classList.contains("has-details")).toBe(true);
		expect(rowOf(m.main, 1204)!.classList.contains("is-selected")).toBe(true);
		expect(m.main.scrollTop).toBe(top);
		await layout!.scrollTo(m.main, 0);
		await layout!.scrollTo(m.main, top);
		expect(rowOf(m.main, 1204)!.classList.contains("is-selected")).toBe(true);
		expect(m.root.querySelectorAll(".cp-task-row.is-selected")).toHaveLength(1);
	});
});

describe("#335: what the user picks opens where the last list was scrolled, wherever its rows are now", () => {
	const TOP = 20 * ROW;
	const section = (m: AppMount) => m.root.querySelector<HTMLElement>(".cp-tasks")!;
	const byPriority = async (m: AppMount) => pickItem(m, await openViewMenu(m, section(m)), "Sort: by priority");

	/** 3,000 Inbox tasks, then 200 in the list Work, all tagged #x; the later a task, the higher its priority. */
	async function mountWork(name: string): Promise<{ m: AppMount; main: HTMLElement }> {
		const h = await appHarness();
		const work = await h.app.categories.create("Work");
		const x = await h.app.tags.create("x");
		seedTasks(h, 3200, (i) => ({ tagKeys: [x.key], priority: i < 1600 ? 0 : i < 3100 ? 2 : 1, ...(i < 3000 ? {} : { categoryId: work.id }) }));
		layout = fakeLayout({
			viewport: (el) => (el.matches(".cp-main:not(.is-board), .cp-board-col-body") ? VIEWPORT : undefined),
			height: (el) => (el.matches(".cp-task-row, .cp-board-item") ? ROW : undefined),
		});
		const m = await mountApp({}, { harness: h });
		await click(sidebarItem(m.root, name));
		return { m, main: section(m).querySelector<HTMLElement>(".cp-main")! };
	}

	it.each<[name: string, list: string, pick: (m: AppMount) => Promise<unknown>]>([
		["another view that has the same rows", "Work", (m) => click(tagRow(m, "x"))],
		["another sort", "Inbox", byPriority],
		["a search in the list", "Inbox", (m) => typeInto(section(m).querySelector<HTMLInputElement>(".cp-view-search")!, "Task 2")],
	])("%s", async (_, list, pick) => {
		const { m, main } = await mountWork(list);
		await layout!.scrollTo(main, TOP);
		await pick(m);
		expect(main.scrollTop).toBe(TOP);
		// A change of the tasks still holds the view: a task that comes in above moves nothing that shows.
		const shown = () => [...main.querySelectorAll<HTMLElement>(".cp-task-row")].filter((r) => r.getBoundingClientRect().top >= 0 && r.getBoundingClientRect().bottom <= VIEWPORT);
		const [row] = shown();
		const at = row!.getBoundingClientRect().top;
		const above = main.querySelector<HTMLElement>(".cp-task-row")!;
		await m.h.app.tasks.delete(above.dataset.taskId!);
		await settle();
		expect(above.isConnected).toBe(false);
		expect([row!.getBoundingClientRect().top, main.scrollTop]).toEqual([at, TOP - ROW]);
	});

	it("a board column, with another sort", async () => {
		const { m } = await mountWork("Inbox");
		await click([...section(m).querySelectorAll<HTMLElement>(".cp-main-header button")].find((b) => b.textContent === "Board"));
		const body = section(m).querySelector<HTMLElement>(".cp-board-col-body")!;
		await layout!.scrollTo(body, TOP);
		await byPriority(m);
		expect(body.scrollTop).toBe(TOP);
	});
});
