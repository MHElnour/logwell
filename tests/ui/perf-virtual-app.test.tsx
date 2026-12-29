// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { LINGER_MS } from "../../src/ui/useLingering";
import { type AppHarness, appHarness } from "../app/harness";
import { type AppMount, click, fakeResizeObserver, fakeTimers, focusedIndex, mountApp, pressFocused, pressTab, q, qa, restoreTimers, rowOf, seedTasks, settle, sidebarItem, tagRow, taskId, typeInto } from "./app-helpers";
import { openViewMenu, pickItem } from "./view-menu-helpers";
import { type FakeLayout, fakeLayout } from "./virtual-layout";

// The windowed-list checks that need the whole Tasks
// section (lingering, Undo, new tasks, "Search this list", selection and details, the counts), with 2,000 Inbox
// tasks over the fake layout of virtual-layout.ts (rows 52 px, a 520 px viewport); and those of Search.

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

describe("#339: a list in a section that is not shown", () => {
	const goTo = (m: AppMount, section: string) => click(m.root.querySelector(`.cp-mode-bar [aria-label="${section}"]`));
	let gap = 0;
	let hiddenReads: string[] = [];
	afterEach(() => {
		gap = 0;
		vi.restoreAllMocks();
	});

	/** Gives every listbox a row gap, and notes each question for a size or a style of something in a hidden section. */
	function watch(): void {
		hiddenReads = [];
		const note = (el: Element, what: string) => {
			if (el.closest("[hidden]") !== null) hiddenReads.push(`${what} of ${el.className}`);
		};
		const style = window.getComputedStyle.bind(window);
		vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
			note(el, "style");
			const real = style(el, pseudo);
			return el.classList.contains("cp-task-rows") ? new Proxy(real, { get: (t, k) => (k === "rowGap" ? `${gap}px` : (Reflect.get(t, k) as unknown)) }) : real;
		});
		const box = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!.value as (this: Element) => DOMRect;
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
			note(this, "box");
			return box.call(this);
		});
	}
	/** The space the list keeps from its first row to its last, which counts the gap once per row. */
	const listHeight = (m: Mount) => layout!.contentHeight(m.main.querySelector<HTMLElement>(".cp-task-rows")!);

	it("asks for no size and no style when the Calendar opens, nor on a change made there", async () => {
		const m = await mount();
		watch();
		await goTo(m, "Calendar");
		expect(m.main.closest("[hidden]")).not.toBeNull();
		await m.h.app.tasks.update(taskId(3), { title: "Renamed" });
		await settle();
		expect(hiddenReads).toEqual([]);
	});

	it("reads its gap when it is shown again, also one that changed in between", async () => {
		const m = await mount();
		watch();
		const before = listHeight(m);
		await goTo(m, "Calendar");
		gap = 6;
		await goTo(m, "Tasks");
		expect(listHeight(m)).toBeGreaterThanOrEqual(before + (COUNT - 40) * 6);
	});

	it("reads its gap when it is shown for the first time with the rows it got while hidden", async () => {
		const h = await appHarness();
		seedTasks(h, COUNT);
		layout = fakeLayout({
			viewport: (el) => (el.classList.contains("cp-main") ? VIEWPORT : undefined),
			height: (el) => (el.classList.contains("cp-task-row") ? ROW : undefined),
		});
		gap = 6;
		watch();
		const m = await mountApp({}, { harness: h });
		await goTo(m, "Calendar");
		await click(sidebarItem(m.root, "Inbox"));
		await goTo(m, "Tasks");
		const main = m.root.querySelector<HTMLElement>(".cp-tasks .cp-main")!;
		expect(listHeight(Object.assign(m, { main }))).toBeGreaterThanOrEqual(COUNT * ROW + (COUNT - 40) * 6);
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

describe("#335: Search with 5,000 results", () => {
	const HEAD = 30;
	const OPEN = 3000;
	const scroller = (m: AppMount) => q(m.root, ".cp-search .cp-main");
	const field = (m: AppMount) => q<HTMLInputElement>(m.root, '.cp-search input[type="search"]');
	const results = (m: AppMount) => qa(m.root, ".cp-search .cp-task-row");
	const resultOf = (m: AppMount, i: number) => rowOf(q(m.root, ".cp-search"), i);
	const topOf = (m: AppMount, i: number) => resultOf(m, i)!.getBoundingClientRect().top;

	/**
	 * Tasks 0 to 2,999 are open and the rest completed. Every title starts with "Call", every tenth goes on with "Call the
	 * bank"; "Call" is also in the names of 20 lists. `filters` is the height of the open filters.
	 */
	async function mountSearch(query = "call", filters = 200): Promise<AppMount> {
		const h = await appHarness();
		for (let i = 0; i < 20; i++) await h.app.categories.create(`Call ${i}`);
		seedTasks(h, 5000, (i) => ({
			title: `Call ${i % 10 === 0 ? "the bank" : "home"} ${String(i).padStart(4, "0")}`,
			...(i < OPEN ? {} : { status: "completed", completedAt: "2026-09-30T10:00:00.000Z" }),
			...(i === 5 ? { title: "Water the plants", descriptionNote: { path: "plants.md", linkedAt: "2026-09-30T10:00:00.000Z" } } : {}),
		}));
		layout = fakeLayout({
			viewport: (el) => (el.matches(".cp-main") ? VIEWPORT : undefined),
			height: (el) => (el.matches(".cp-task-row") ? ROW : el.matches(".cp-search-box > input, .cp-search .cp-group-heading, .cp-search-row, .cp-completed-toggle") ? HEAD : el.matches(".cp-filter-panel") ? filters : undefined),
		});
		const m = await mountApp({}, { harness: h });
		await click(q(m.root, '.cp-mode-bar [aria-label="Search"]'));
		await typeInto(field(m), query);
		return m;
	}

	it("draws only the results near the view, also in the opened Completed group, and each row says its place", async () => {
		const m = await mountSearch();
		expect(q(m.root, ".cp-search .cp-count-pill").textContent).toBe("4999");
		expect(results(m).length).toBeLessThan(100);
		const box = (n: number) => qa(m.root, ".cp-search .cp-task-rows")[n]!;
		const place = (el: Element) => [el.getAttribute("aria-posinset"), el.getAttribute("aria-setsize")];
		expect([place(box(0).firstElementChild!), place(box(0).lastElementChild!)]).toEqual([["1", "2999"], ["2999", "2999"]]);
		await click(q(m.root, ".cp-search .cp-completed-toggle"));
		expect(results(m).length).toBeLessThan(100);
		expect(box(1).getBoundingClientRect().height).toBe(2000 * ROW);
		await layout!.scrollTo(scroller(m), 1e9);
		expect(results(m).length).toBeLessThan(100);
		const last = box(1).lastElementChild!;
		expect(place(last)).toEqual(["2000", "2000"]);
		expect(last.previousElementSibling!.classList.contains("cp-task-row")).toBe(true);
	});

	it("each letter draws the rows of its own results, and the lists above that come and go move them", async () => {
		const m = await mountSearch("call");
		const start = () => q(m.root, ".cp-search .cp-task-rows").getBoundingClientRect().top;
		const withLists = start();
		for (const text of ["call ", "call t", "call th", "call t", "call"]) {
			await typeInto(field(m), text);
			const narrow = text.startsWith("call t");
			expect(results(m).length).toBeLessThan(100);
			expect(q(m.root, ".cp-search .cp-count-pill").textContent).toBe(narrow ? "500" : "4999");
			expect(qa(m.root, ".cp-search-row")).toHaveLength(narrow ? 0 : 20);
			// The 20 rows of the lists and their heading.
			expect(start()).toBe(withLists - (narrow ? 21 * HEAD : 0));
			// "the bank" sorts after "home", and the open results come first. All that show are drawn, one after the other.
			const first = narrow ? 0 : 1;
			const step = narrow ? 10 : 1;
			expect(resultOf(m, first)).toBe(results(m)[0]);
			for (let y = Math.max(0, start()), n = 0; y < VIEWPORT; y += ROW, n++) expect(topOf(m, first + n * step)).toBe(start() + n * ROW);
			expect(results(m).at(-1)).toBe(resultOf(m, 2990));
		}
	});

	it("a letter leaves a scrolled page where it is, with the results that are there now", async () => {
		const m = await mountSearch("call the");
		await layout!.scrollTo(scroller(m), 100 * ROW);
		const row = resultOf(m, 1000)!;
		expect(row).not.toBeNull();
		await typeInto(field(m), "call");
		expect(scroller(m).scrollTop).toBe(100 * ROW);
		expect(resultOf(m, 1000)).toBeNull();
		const shown = results(m).filter((r) => r.getBoundingClientRect().bottom > 0 && r.getBoundingClientRect().top < VIEWPORT);
		expect(shown.length).toBeGreaterThanOrEqual(VIEWPORT / ROW);
	});

	it("Tab goes from the field over the lists to the first result and back, the arrow keys walk on, and the last one reaches Completed", async () => {
		const m = await mountSearch("call the");
		field(m).focus();
		// The controls between the field and the results: the notes checkbox and the filter button.
		for (let i = 0; i < 3; i++) await pressTab();
		expect(focusedIndex()).toBe(0);
		for (let i = 1; i <= 40; i++) {
			await pressFocused("ArrowDown");
			expect(focusedIndex()).toBe(i * 10);
		}
		expect(results(m).length).toBeLessThan(100);
		await pressTab(true);
		expect(focusedIndex()).toBe(390);
		resultOf(m, 0)!.focus();
		for (let i = 0; i < 3; i++) await pressTab(true);
		expect(document.activeElement).toBe(field(m));
		resultOf(m, 2990)!.focus();
		await settle();
		await pressTab();
		expect(document.activeElement).toBe(q(m.root, ".cp-search .cp-completed-toggle"));
	});

	it("a note match that arrives later moves nothing that shows", async () => {
		fakeTimers();
		const m = await mountSearch("bank");
		m.h.notes.files.set("plants.md", "ask the bank for a watering can");
		await click(q(m.root, ".cp-search-box input[type=checkbox]"));
		await layout!.scrollTo(scroller(m), 1e9);
		await layout!.scrollTo(scroller(m), scroller(m).scrollTop - 100 * ROW);
		const [row] = results(m).filter((r) => r.getBoundingClientRect().top >= 0);
		const at = row!.getBoundingClientRect().top;
		expect(resultOf(m, 5)).toBeNull();
		await vi.advanceTimersByTimeAsync(400);
		await settle();
		expect(q(m.root, ".cp-search .cp-count-pill").textContent).toBe("501");
		expect(row!.getBoundingClientRect().top).toBe(at);
	});

	it("closing tall filters draws the results that come up", async () => {
		const sizes = fakeResizeObserver();
		const m = await mountSearch("call the", 2000);
		await click(q(m.root, '.cp-search [aria-label="Show filters"]'));
		await typeInto(field(m), "call th");
		await click(q(m.root, '.cp-search [aria-label="Hide filters"]'));
		sizes.resize(q(m.root, ".cp-search-box"));
		await settle();
		for (let i = 0; i < 9; i++) expect(resultOf(m, i * 10), `result ${i}`).not.toBeNull();
	});
});
