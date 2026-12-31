// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { quadrantFlags } from "../../src/domain/matrix";
import type { Task } from "../../src/domain/types";
import { TOGGLE_COMPLETE_EVENT } from "../../src/ui/TaskList";
import { LINGER_MS } from "../../src/ui/useLingering";
import { VIRTUAL_THRESHOLD } from "../../src/ui/virtual";
import { appHarness } from "../app/harness";
import { type AppMount, click, contextMenu, day, fakeTimers, focusedIndex, indexOfTaskId, menuItem, mountApp, pressFocused, q, qa, restoreTimers, seedTasks, settle, sidebarItem, taskId, typeInto } from "./app-helpers";
import { openBoard } from "./board-helpers";
import { openMatrix } from "./matrix-helpers";
import { weeklyFriday } from "./repeat-helpers";
import { openViewMenu, pickItem } from "./view-menu-helpers";
import { type FakeLayout, fakeLayout } from "./virtual-layout";

// What stays when rows come and go. When the focused row leaves its list (completed, deleted, edited, undone, synced),
// the row that took its place gets the focus; when rows above the view arrive or leave, what the view shows stays where
// it is. The whole app runs over the fake layout of virtual-layout.ts, so the same cases run below and above the
// threshold where only the rows near the view are drawn.

let layout: FakeLayout | null = null;
const style = document.createElement("style");
afterEach(async () => {
	await restoreTimers();
	style.remove();
	document.querySelectorAll(".menu, .modal-container, .suggestion-container").forEach((e) => e.remove());
	layout?.restore();
	layout = null;
});

const VIEW = 520;
const SCROLLERS = ".cp-main:not(.is-board), .cp-matrix-q-body, .cp-board-col-body, .cp-cal-unscheduled";

interface Place {
	open: (m: AppMount) => Promise<unknown>;
	/** Where its rows are. */
	list: string;
	/** What scrolls them; `list` itself when left out. */
	scroller?: string;
	/** An edit that takes a task out of it; without one a move to another list does. */
	leave?: Partial<Task>;
	/** What gets the focus when the last row is gone. */
	control: string;
}

const places: Record<string, Place> = {
	"a list": { open: (m) => click(sidebarItem(m.root, "Inbox")), list: ".cp-tasks .cp-main", control: '.cp-tasks [aria-label="Quick add task"]' },
	"a board column": { open: (m) => openBoard(m, "Inbox"), list: ".cp-tasks .cp-board-col", scroller: ".cp-tasks .cp-board-col-body", control: ".cp-tasks .cp-board-add" },
	"the matrix": { open: openMatrix, list: '.cp-matrix-q[data-quadrant="neither"]', scroller: '.cp-matrix-q[data-quadrant="neither"] .cp-matrix-q-body', leave: quadrantFlags("urgent"), control: '.cp-matrix-q[data-quadrant="neither"] .cp-matrix-q-add' },
	search: {
		open: async (m) => {
			await click(m.root.querySelector('.cp-mode-bar [aria-label="Search"]'));
			await typeInto(q<HTMLInputElement>(m.root, '.cp-search input[type="search"]'), "Task");
		},
		list: ".cp-search .cp-main",
		leave: { title: "Something else" },
		control: '.cp-search input[type="search"]',
	},
	"the Unscheduled drawer": {
		open: async (m) => {
			await click(m.root.querySelector('.cp-mode-bar [aria-label="Calendar"]'));
			await click(qa(m.root, ".cp-calendar button").find((b) => /unscheduled/i.test(b.textContent + (b.getAttribute("aria-label") ?? ""))));
		},
		list: ".cp-cal-unscheduled",
		leave: { scheduled: day("2026-10-05") },
		control: ".cp-cal-unscheduled-close",
	},
};

async function mount(place: Place, count: number, patch: (i: number) => Partial<Task> = (i) => ({ title: `Task ${String(i).padStart(3, "0")}` }), rowHeight: (i: number) => number = () => 52, { gap = 0, snap }: { gap?: number; snap?: number } = {}): Promise<AppMount> {
	const h = await appHarness();
	seedTasks(h, count, patch);
	// The app reads from the styles what scrolls.
	style.textContent = `${SCROLLERS} { overflow-y: auto } .cp-board-scroll { overflow-x: auto }`;
	document.head.appendChild(style);
	layout = fakeLayout({
		gap: (el) => (el.matches(".cp-board-cards") ? gap : 0),
		snap,
		viewport: (el) => (el.matches(SCROLLERS) ? VIEW : undefined),
		height: (el) => (el.matches(".cp-task-row, .cp-board-item") ? rowHeight(indexOfTaskId(el.dataset.taskId)) : el.matches(".cp-main-header, .cp-search-box, .cp-add-bar") ? 40 : el.matches(".cp-task-list button, .cp-board-col-head") ? 30 : undefined),
	});
	fakeTimers();
	const m = await mountApp({}, { harness: h });
	await place.open(m);
	return m;
}

const item = (m: AppMount, place: Place, i: number) => q(m.root, `${place.list} :is(.cp-task-row, .cp-board-item)[data-task-id="${taskId(i + 1)}"]`);
/** The rows of a place that show, each with where its top is. */
const inView = (m: AppMount, place: Place) => {
	const view = q(m.root, place.scroller ?? place.list).getBoundingClientRect();
	return qa(m.root, `${place.list} :is(.cp-task-row, .cp-board-item)`).flatMap((r) => {
		const at = r.getBoundingClientRect();
		return at.bottom > view.top && at.top < view.bottom ? [`${indexOfTaskId(r.dataset.taskId)} at ${Math.round(at.top - view.top)}`] : [];
	});
};
/** Lets the check animation's hold of a completed row end. */
const holdEnds = async () => {
	await vi.advanceTimersByTimeAsync(LINGER_MS + 10);
	await settle();
};

/** The file changed on disk: another device deleted or wrote these tasks. */
async function deletedElsewhere(m: AppMount, indexes: number[]): Promise<void> {
	const data = m.h.store.data;
	const tasks = new Map(data.tasks);
	for (const i of indexes) tasks.delete(taskId(i + 1));
	m.h.store.commit({ ...data, tasks }, indexes.map((i) => ({ c: "tasks", id: taskId(i + 1), v: null })));
	m.h.app.store.notifyReloaded();
	await settle();
}
async function writtenElsewhere(m: AppMount, written: Task[]): Promise<void> {
	const data = m.h.store.data;
	const tasks = new Map(data.tasks);
	for (const t of written) tasks.set(t.id, t);
	m.h.store.commit({ ...data, tasks }, written.map((t) => ({ c: "tasks", id: t.id, v: t })));
	m.h.app.store.notifyReloaded();
	await settle();
}

const ways: Record<string, (m: AppMount, place: Place, i: number) => Promise<unknown>> = {
	"completed with the key": async () => {
		await pressFocused("Enter", { ctrlKey: true });
		await holdEnds();
	},
	"deleted from its menu": async (m) => {
		await pressFocused("F10", { shiftKey: true });
		menuItem(m.host.menus.at(-1), "Delete").run();
		await settle();
	},
	"edited out of the view": async (m, place, i) => {
		await m.h.app.tasks.update(taskId(i + 1), place.leave ?? { categoryId: (await m.h.app.categories.create(`Errands ${i}`)).id });
		await settle();
	},
	"deleted by another device": (m, _place, i) => deletedElsewhere(m, [i]),
};

const cases = Object.keys(places).flatMap((place) =>
	Object.keys(ways).flatMap((way) => [
		{ place, way, count: 6 },
		{ place, way, count: VIRTUAL_THRESHOLD + 50 },
	]),
);

describe("#335: the focused row leaves", () => {
	it.each(cases)("$place, $count rows, $way: the next row gets the focus, at the end the previous one", async ({ place, way, count }) => {
		const at = places[place]!;
		const m = await mount(at, count);
		item(m, at, 2).focus();
		await ways[way]!(m, at, 2);
		expect(focusedIndex()).toBe(3);
		expect(document.activeElement!.closest(at.list)).not.toBeNull();
		item(m, at, count - 1).focus();
		await ways[way]!(m, at, count - 1);
		expect(focusedIndex()).toBe(count - 2);
	});

	it.each(Object.keys(places))("%s: with no row left the focus goes to its own control", async (name) => {
		const at = places[name]!;
		const m = await mount(at, 1);
		item(m, at, 0).focus();
		await ways["edited out of the view"]!(m, at, 0);
		expect(document.activeElement).toBe(q(m.root, at.control));
	});

	it("several rows that leave at once count as one: the first one left after them gets the focus", async () => {
		const at = places["a list"]!;
		for (const count of [8, VIRTUAL_THRESHOLD + 50]) {
			const m = await mount(at, count);
			item(m, at, 2).focus();
			await deletedElsewhere(m, [1, 2, 3, 4]);
			expect(focusedIndex()).toBe(5);
			await deletedElsewhere(m, Array.from({ length: count - 5 }, (_, i) => i + 5));
			expect(focusedIndex()).toBe(0);
			await restoreTimers();
			layout?.restore();
		}
	});

	it("a group that goes with all its rows hands the focus to the next group", async () => {
		const at = places["the matrix"]!;
		const m = await mount(at, 4, (i) => ({ scheduled: i < 2 ? day("2026-10-01") : null }));
		item(m, at, 0).focus();
		await deletedElsewhere(m, [0, 1]);
		expect(focusedIndex()).toBe(2);
	});

	it("a list that falls to the threshold draws every row, and the next one gets the focus also when it was not drawn", async () => {
		const at = places["the matrix"]!;
		const m = await mount(at, VIRTUAL_THRESHOLD + 1);
		await layout!.scrollTo(q(m.root, `${at.list} .cp-matrix-q-body`), 5000);
		item(m, at, 100).focus();
		// Scrolled away: the focused row stays drawn, the rows around it do not.
		await layout!.scrollTo(q(m.root, `${at.list} .cp-matrix-q-body`), 0);
		expect(m.root.querySelector(`${at.list} [data-task-id="${taskId(102)}"]`)).toBeNull();
		await deletedElsewhere(m, [100]);
		expect(focusedIndex()).toBe(101);
	});

	it.each([
		{ side: "left", card: 0, scrolled: 600 },
		{ side: "right", card: 6, scrolled: 0 },
	])("a focused card out of sight to the $side leaves without moving the board", async ({ card, scrolled }) => {
		const board: Place = { open: (m) => openBoard(m, "Upcoming"), list: ".cp-tasks .cp-board", control: "" };
		const m = await mount(board, 14, (i) => ({ scheduled: day(`2026-10-0${2 + (i % 7)}`) }));
		const across = q(m.root, ".cp-board-scroll");
		item(m, board, card).focus();
		across.scrollLeft = scrolled;
		expect(across.scrollLeft).toBe(scrolled);
		await deletedElsewhere(m, [card]);
		expect(focusedIndex()).toBe(card + 7);
		expect(across.scrollLeft).toBe(scrolled);
	});

	it.each([6, VIRTUAL_THRESHOLD + 50])("%i rows: a focused row out of sight leaves without moving the view", async (count) => {
		const at = places["a list"]!;
		const m = await mount(at, count, (i) => ({ title: `Task ${i}${"!".repeat(i % 2)}` }));
		const main = q(m.root, at.list);
		const shown = () => inView(m, at);
		// Six rows fit, so the view of the short list is made longer than them by its Completed group.
		if (count === 6) {
			for (let i = 0; i < 20; i++) await m.h.app.tasks.create({ title: `Later ${i}` });
			await settle();
		}
		item(m, at, 1).focus();
		await layout!.scrollTo(main, 600);
		const before = shown();
		expect(main.scrollTop).toBe(600);
		await m.h.app.tasks.update(taskId(2), { categoryId: (await m.h.app.categories.create("Errands")).id });
		await settle();
		expect(focusedIndex()).toBe(2);
		expect(shown()).toEqual(before);
	});

	it("Undo of an added task gives the focus back to the list", async () => {
		const at = places["the matrix"]!;
		const m = await mount(at, 3);
		const added = await m.h.app.tasks.create({ title: "Added" });
		await settle();
		q(m.root, `${at.list} [data-task-id="${added.task.id}"]`).focus();
		await m.h.app.store.undo();
		await settle();
		expect(focusedIndex()).toBe(2);
	});

	it("a checkbox with the focus counts as its row", async () => {
		const at = places["the matrix"]!;
		const m = await mount(at, 3);
		const box = q<HTMLInputElement>(item(m, at, 0), "input");
		box.focus();
		await click(box);
		await holdEnds();
		expect(focusedIndex()).toBe(1);
	});

	it.each([
		["the parent's next subtask", 1, [1], 2],
		["at the last subtask, the next card", 2, [2], 3],
		["the card after a parent that went with its subtasks", 1, [0, 1, 2], 3],
	] as const)("a nested subtask: %s", async (_name, focused, gone, next) => {
		const at = places["a board column"]!;
		for (const count of [4, VIRTUAL_THRESHOLD + 50]) {
			const m = await mount(at, count, (i) => ({ parentId: i === 1 || i === 2 ? taskId(1) : null }));
			item(m, at, focused).focus();
			await deletedElsewhere(m, [...gone]);
			expect(focusedIndex()).toBe(next);
			await restoreTimers();
			layout?.restore();
		}
	});

	it("a column that goes with its last card hands the focus to the next column", async () => {
		const at = places["a board column"]!;
		const m = await mount({ ...at, open: (x) => openBoard(x, "Today") }, 2, (i) => ({ scheduled: day(i === 0 ? "2026-09-30" : "2026-10-01") }));
		item(m, at, 0).focus();
		await deletedElsewhere(m, [0]);
		expect(m.root.querySelectorAll(".cp-board-item")).toHaveLength(1);
		expect(focusedIndex()).toBe(1);
	});
});

describe("#335: the focused row goes to another group of its list", () => {
	it.each(["the matrix", "a list"])("%s: into the open Completed group, the focus stays with the open rows, then goes to the group's toggle", async (name) => {
		const at = places[name]!;
		const m = await mount(at, 3, (i) => (i === 2 ? { status: "completed", completedAt: "2026-09-30T10:00:00Z" } : {}));
		if (name === "a list" && m.root.querySelector(`${at.list} .cp-completed-toggle`) === null) throw new Error("no Completed group");
		await click(q(m.root, `${at.list} .cp-completed-toggle`));
		item(m, at, 0).focus();
		await ways["completed with the key"]!(m, at, 0);
		expect(focusedIndex()).toBe(1);
		await holdEnds();
		await ways["completed with the key"]!(m, at, 1);
		expect(document.activeElement).toBe(q(m.root, `${at.list} .cp-completed-toggle`));
		// Reopening one of the completed rows keeps the place among those.
		const done = qa(m.root, `${at.list} .cp-completed-group .cp-task-row`);
		done[0]!.focus();
		const next = done[1]!.dataset.taskId;
		await pressFocused("Enter", { ctrlKey: true });
		expect((document.activeElement as HTMLElement).dataset.taskId).toBe(next);
	});

	it("out of a Completed group that goes with it, the focus goes to the open rows", async () => {
		const at = places["the matrix"]!;
		const m = await mount(at, 3, (i) => (i === 2 ? { status: "completed", completedAt: "2026-09-30T10:00:00Z", scheduled: day("2026-10-01") } : {}));
		await click(q(m.root, `${at.list} .cp-completed-toggle`));
		item(m, at, 2).focus();
		await pressFocused("Enter", { ctrlKey: true });
		expect(m.root.querySelector(`${at.list} .cp-completed-toggle`)).toBeNull();
		expect(focusedIndex()).toBe(1);
	});

	it("into another day, the focus stays at its place", async () => {
		const at = places["the matrix"]!;
		const m = await mount(at, 3, () => ({ scheduled: day("2026-10-01") }));
		item(m, at, 0).focus();
		await m.h.app.tasks.update(taskId(1), { scheduled: day("2026-10-20") });
		await settle();
		expect(focusedIndex()).toBe(1);
	});
});

/** Something on the page that is not part of the view. */
const elsewhere = (tag: string, cls = "") => {
	const el = document.body.appendChild(document.createElement(tag));
	el.className = cls;
	return el;
};

describe("#335: the focused row leaves while something is open over the view", () => {
	const OVERLAYS = ["modal-container", "menu", "suggestion-container", "cp-pop"];
	const at = places["the matrix"]!;
	/** How many observers of the page are running. */
	const observed = () => {
		const start = vi.spyOn(MutationObserver.prototype, "observe");
		const end = vi.spyOn(MutationObserver.prototype, "disconnect");
		return () => start.mock.contexts.filter((o, i) => start.mock.calls[i]![0] === document.body && !end.mock.contexts.includes(o)).length;
	};
	afterEach(() => void vi.restoreAllMocks());

	it.each(OVERLAYS.flatMap((cls) => [6, VIRTUAL_THRESHOLD + 50].map((count) => ({ cls, count }))))("a .$cls, $count rows: once it closes, the next row gets the focus", async ({ cls, count }) => {
		const m = await mount(at, count);
		item(m, at, 1).focus();
		const open = elsewhere("div", cls);
		await deletedElsewhere(m, [1]);
		expect(document.activeElement).toBe(document.body);
		// More comes and goes before it closes.
		await deletedElsewhere(m, [2]);
		expect(document.activeElement).toBe(document.body);
		open.remove();
		await settle();
		expect(focusedIndex()).toBe(3);
	});

	/** Opens a row's menu, which is on the page until the returned function closes it. */
	const rowMenu = async (m: AppMount, open: () => Promise<unknown>): Promise<() => void> => {
		const before = m.host.menus.length;
		await open();
		expect(m.host.menus).toHaveLength(before + 1);
		const menu = elsewhere("div", "menu");
		return () => {
			menu.remove();
			m.host.dismissMenu();
		};
	};
	const menuKey = () => pressFocused("F10", { shiftKey: true });
	const dialogWithFocus = () => {
		const dialog = elsewhere("div", "modal-container");
		dialog.appendChild(document.createElement("input")).focus();
		return dialog;
	};

	it.each<[string, (m: AppMount) => Promise<unknown>]>([
		["the menu key", menuKey],
		["a right click", (m) => contextMenu(m, document.activeElement as HTMLElement)],
	])("a dialog that has the focus, opened from the row's menu with %s: once it closes, the next row gets it", async (_name, openMenu) => {
		for (const name of ["the matrix", "a board column"]) {
			const place = places[name]!;
			const m = await mount(place, 4);
			item(m, place, 1).focus();
			(await rowMenu(m, () => openMenu(m)))();
			const dialog = dialogWithFocus();
			await deletedElsewhere(m, [1]);
			expect(document.activeElement).toBe(dialog.firstChild);
			dialog.remove();
			await settle();
			expect(focusedIndex()).toBe(2);
			await restoreTimers();
			layout?.restore();
		}
	});

	it.each([
		{ next: "the menu closed first", gap: async () => {} },
		{ next: "one dialog after the other", gap: async () => dialogWithFocus().remove() },
	])("the row still counts in a dialog that directly follows its menu: $next", async ({ gap }) => {
		const m = await mount(at, 4);
		item(m, at, 1).focus();
		(await rowMenu(m, menuKey))();
		await gap();
		const dialog = dialogWithFocus();
		await settle();
		await deletedElsewhere(m, [1]);
		dialog.remove();
		await settle();
		expect(focusedIndex()).toBe(2);
	});

	it.each([
		{ change: "is removed", act: (m: AppMount) => deletedElsewhere(m, [1]) },
		{ change: "stays", act: (m: AppMount) => deletedElsewhere(m, [3]) },
	])("a row whose menu closed long ago is not remembered: it $change while something else is open", async ({ act }) => {
		for (const later of ["menu", "modal-container"]) {
			const m = await mount(at, 5);
			item(m, at, 1).focus();
			(await rowMenu(m, menuKey))();
			await settle();
			// A click on nothing.
			(document.activeElement as HTMLElement).blur();
			const open = elsewhere("div", later);
			await act(m);
			open.remove();
			await settle();
			expect(document.activeElement).toBe(document.body);
			await restoreTimers();
			layout?.restore();
		}
	});

	it.each([
		{ had: "nothing", gone: "leaves", index: 1 },
		{ had: "nothing", gone: "stays", index: 3 },
		{ had: "a field", gone: "leaves", index: 1 },
	])("a menu opened with the pointer while $had has the focus, and the row $gone: the focus stays where it was", async ({ had, index }) => {
		const m = await mount(at, 5);
		const field = elsewhere("input");
		if (had === "a field") field.focus();
		const was = document.activeElement;
		const close = await rowMenu(m, () => contextMenu(m, item(m, at, 1)));
		await deletedElsewhere(m, [index]);
		close();
		await settle();
		expect(document.activeElement).toBe(was);
		field.remove();
	});

	it("nothing is watched any more once the menu of a row has closed", async () => {
		const watching = observed();
		const m = await mount(at, 3);
		item(m, at, 1).focus();
		const close = await rowMenu(m, menuKey);
		expect(watching()).toBe(0);
		close();
		await settle();
		expect(watching()).toBe(0);
	});

	it("a menu that opens the next one: the focus waits for the last", async () => {
		const m = await mount(at, 4);
		item(m, at, 1).focus();
		const first = elsewhere("div", "menu");
		await deletedElsewhere(m, [1]);
		let second: HTMLElement | null = null;
		setTimeout(() => (second = elsewhere("div", "menu")), 0);
		first.remove();
		await settle();
		expect(document.activeElement).toBe(document.body);
		second!.remove();
		await settle();
		expect(focusedIndex()).toBe(2);
	});

	it("a dialog that gives the focus to something itself: it stays there", async () => {
		const m = await mount(at, 4);
		const field = elsewhere("input");
		item(m, at, 1).focus();
		const dialog = elsewhere("div", "modal-container");
		await deletedElsewhere(m, [1]);
		dialog.remove();
		field.focus();
		await settle();
		expect(document.activeElement).toBe(field);
		field.remove();
	});

	it("nothing is watched before a row left, once it closed, in another view, or when the view is gone", async () => {
		const watching = observed();
		const list = places["a list"]!;
		const lose = async (m: AppMount, i: number) => {
			item(m, list, i).focus();
			const open = elsewhere("div", "menu");
			expect(watching()).toBe(0);
			await deletedElsewhere(m, [i]);
			expect(watching()).toBe(1);
			return open;
		};
		const m = await mount(list, 5);
		(await lose(m, 0)).remove();
		await settle();
		expect(watching()).toBe(0);
		const second = await lose(m, 1);
		await click(sidebarItem(m.root, "Today"));
		expect(watching()).toBe(0);
		second.remove();
		await list.open(m);
		(document.activeElement as HTMLElement).blur();
		const third = await lose(m, 2);
		await restoreTimers();
		expect(watching()).toBe(0);
		third.remove();
	});
});

describe("#335: the focus is left alone", () => {
	const at = places["the matrix"]!;

	it("when it is in a field, or was taken off the row by a click on nothing", async () => {
		const m = await mount(at, 3);
		const field = elsewhere("input");
		item(m, at, 0).focus();
		field.focus();
		await deletedElsewhere(m, [0]);
		expect(document.activeElement).toBe(field);
		field.remove();
		item(m, at, 1).focus();
		(document.activeElement as HTMLElement).blur();
		await deletedElsewhere(m, [1]);
		expect(document.activeElement).toBe(document.body);
	});

	it("in a section that is not shown", async () => {
		const m = await mount(at, 3);
		item(m, at, 0).focus();
		// Hidden and changed at once, as by a command: the focus is still on the row then.
		const section = m.root.querySelector<HTMLElement>(".cp-matrix")!.parentElement!;
		section.hidden = true;
		await deletedElsewhere(m, [0]);
		expect(document.activeElement).toBe(document.body);
	});

	it("when another view takes the place of this one", async () => {
		const list = places["a list"]!;
		const m = await mount(list, 3);
		item(m, list, 0).focus();
		await click(sidebarItem(m.root, "Today"));
		expect(document.activeElement).toBe(document.body);
	});

	it("when a key moves the card: the focus goes along with it", async () => {
		const m = await mount(at, 3);
		item(m, at, 0).focus();
		await pressFocused("1");
		expect(focusedIndex()).toBe(0);
		expect(document.activeElement!.closest<HTMLElement>("[data-quadrant]")!.dataset.quadrant).toBe("urgent-important");
	});

	it("when a key moves the card to where it is not drawn yet: no other card gets the focus on the way", async () => {
		const m = await mount(at, VIRTUAL_THRESHOLD + 50, (i) => (i === 100 || i === 101 ? {} : quadrantFlags("urgent-important")));
		item(m, at, 100).focus();
		const focused: number[] = [];
		m.root.addEventListener("focusin", () => focused.push(focusedIndex()));
		await pressFocused("1");
		expect(focused).toEqual([100]);
	});
});

describe("#335: a card moved with a key into a long list that is scrolled away from its new place", () => {
	const COUNT = 300;
	const shows = (m: AppMount, scroller: string) => {
		const at = document.activeElement!.getBoundingClientRect();
		const view = q(m.root, scroller).getBoundingClientRect();
		return at.top >= view.top && at.bottom <= view.bottom;
	};

	it("the quadrant goes to it and stays there", async () => {
		const at = places["the matrix"]!;
		// It lands first in the quadrant; the cards it lands among were never drawn and are taller than those that were.
		const m = await mount({ ...at, open: openMatrix }, COUNT + 1, (i) => (i === COUNT ? { ...quadrantFlags("urgent"), createdAt: "2020-01-01T00:00:00Z" } : {}), (i) => (i > 20 && i < 60 ? 78 : 52));
		await layout!.scrollTo(q(m.root, at.scroller!), 6000);
		q(m.root, `[data-task-id="${taskId(COUNT + 1)}"]`).focus();
		await pressFocused("4");
		expect(focusedIndex()).toBe(COUNT);
		expect(document.activeElement!.closest(at.list)).not.toBeNull();
		expect(shows(m, at.scroller!)).toBe(true);
	});

	it("the board column goes to it and stays there", async () => {
		const column = '.cp-board-col[data-column="2026-10-03"] .cp-board-col-body';
		const m = await mount({ ...places["a board column"]!, open: (x) => openBoard(x, "Upcoming") }, COUNT, (i) => ({ priority: i === 20 ? 2 : i < 100 ? 3 : 1, scheduled: day(i === 20 ? "2026-10-02" : "2026-10-03") }));
		await pickItem(m, await openViewMenu(m, q(m.root, ".cp-tasks")), "Sort: by priority");
		await layout!.scrollTo(q(m.root, column), 12000);
		q(m.root, `[data-task-id="${taskId(21)}"].cp-board-item`).focus();
		await pressFocused("ArrowRight", { altKey: true });
		expect(focusedIndex()).toBe(20);
		expect(document.activeElement!.closest(column)).not.toBeNull();
		expect(shows(m, column)).toBe(true);
	});

	it.each([
		{ key: "ArrowUp", moves: -12 },
		{ key: "ArrowDown", moves: 12 },
	])("Alt+$key again and again: the board column scrolls along with the card", async ({ key, moves }) => {
		const at = places["a board column"]!;
		const m = await mount(at, COUNT);
		await layout!.scrollTo(q(m.root, at.scroller!), 6000);
		item(m, at, 118).focus();
		for (let i = 0; i < Math.abs(moves); i++) {
			await pressFocused(key, { altKey: true });
			expect(focusedIndex()).toBe(118);
			expect(shows(m, at.scroller!)).toBe(true);
		}
	});
});

describe("#335: a held Cmd/Ctrl+Enter", () => {
	it("completes one task, not every task the focus comes to", async () => {
		const at = places["the matrix"]!;
		const m = await mount(at, 3);
		item(m, at, 0).focus();
		await pressFocused("Enter", { ctrlKey: true });
		for (let i = 0; i < 3; i++) {
			await holdEnds();
			await pressFocused("Enter", { ctrlKey: true, repeat: true });
		}
		expect([...m.h.app.store.state.tasks.values()].filter((t) => t.status === "completed")).toHaveLength(1);
		expect(focusedIndex()).toBe(1);
	});
});

describe("#335: a second press right after a row left", () => {
	const presses: Record<string, () => Promise<unknown>> = {
		"Ctrl+Enter on the row": () => pressFocused("Enter", { ctrlKey: true }),
		"the key event the view sends": async () => (document.activeElement!.dispatchEvent(new CustomEvent(TOGGLE_COMPLETE_EVENT)), settle()),
	};
	// Not the completed day a repeating task leaves behind.
	const completed = (m: AppMount) => [...m.h.app.store.state.tasks.values()].filter((t) => t.status === "completed" && t.repeatOf === undefined).map((t) => t.title);
	const wait = async (ms: number) => {
		await vi.advanceTimersByTimeAsync(ms);
		await settle();
	};

	it.each(Object.keys(presses))("%s: the repeating task is completed once, and the task that took its place is not", async (name) => {
		const press = presses[name]!;
		const today: Place = { open: (m) => click(sidebarItem(m.root, "Today")), list: places["a list"]!.list, control: "" };
		const m = await mount(today, 4, (i) => ({ title: `Task ${i}`, scheduled: day("2026-10-01") }));
		const { task } = await m.h.app.tasks.create({ title: "Stretch", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: { ...weeklyFriday.rule, freq: "daily" } } } as never);
		await settle();
		q(m.root, `${today.list} [data-task-id="${task.id}"]`).focus();
		await press();
		expect([...m.h.app.store.state.tasks.values()].filter((t) => t.repeatOf?.taskId === task.id)).toHaveLength(1);
		const next = focusedIndex();
		expect(m.root.querySelector(`${today.list} [data-task-id="${task.id}"]`)).toBeNull();
		for (const ms of [80, LINGER_MS - 100]) {
			await wait(ms);
			await press();
			expect(completed(m), `${ms} ms`).toEqual([]);
		}
		expect(focusedIndex()).toBe(next);
		// Once it has been there for as long as a completed row stays, the key works as always.
		await wait(30);
		await press();
		expect(completed(m)).toEqual([`Task ${next}`]);
	});

	it.each([
		{ rows: "drawn", count: 6, gone: [1, 2] },
		{ rows: "not drawn yet", count: VIRTUAL_THRESHOLD + 100, gone: Array.from({ length: 80 }, (_, i) => i + 1) },
	])("the row that got the focus was $rows: only its own toggle waits", async ({ count, gone }) => {
		const at = places["a list"]!;
		const m = await mount(at, count);
		item(m, at, 1).focus();
		await deletedElsewhere(m, gone);
		const next = focusedIndex();
		expect(next).toBe(gone.at(-1)! + 1);
		await pressFocused("Enter", { ctrlKey: true });
		expect(completed(m)).toEqual([]);
		// Every other key works at once, and so does the toggle of the row it goes to.
		await pressFocused("ArrowDown");
		expect(focusedIndex()).toBe(next + 1);
		await pressFocused("Enter", { ctrlKey: true });
		expect(completed(m)).toEqual([m.h.app.store.state.tasks.get(taskId(next + 2))!.title]);
	});

	it("a row that takes the focus over twice waits from the second time on", async () => {
		const at = places["a list"]!;
		const m = await mount(at, 3);
		item(m, at, 0).focus();
		await deletedElsewhere(m, [0]);
		await wait(300);
		await pressFocused("ArrowDown");
		await deletedElsewhere(m, [2]);
		expect(focusedIndex()).toBe(1);
		await wait(200);
		await pressFocused("Enter", { ctrlKey: true });
		expect(completed(m)).toEqual([]);
	});

	/** What gets the focus in place of the only task of a quadrant. */
	const controls: Record<string, { focus: string; leaves: (m: AppMount) => Promise<unknown>; patch?: Partial<Task>; opened?: string }> = {
		"the Completed heading": { focus: ".cp-completed-toggle", leaves: async () => (await pressFocused("Enter", { ctrlKey: true }), holdEnds()) },
		"the + button": { focus: ".cp-matrix-q-add", leaves: (m) => deletedElsewhere(m, [0]) },
		"the Completed heading, of a card moved with a key": {
			patch: { ...quadrantFlags("urgent"), status: "completed", completedAt: "2026-09-30T10:00:00Z" },
			opened: '.cp-matrix-q[data-quadrant="urgent"] .cp-completed-toggle',
			focus: ".cp-completed-toggle",
			leaves: () => pressFocused("4"),
		},
	};
	/** Whether the browser would click the focused button for this key press. */
	const clicks = async (init: KeyboardEventInit) => !(await pressFocused("Enter", init)).defaultPrevented;
	const ctrl = { ctrlKey: true };

	it.each(Object.keys(controls))("%s that got the focus waits too, and for as long as the key is held", async (name) => {
		const { patch = {}, opened, focus, leaves } = controls[name]!;
		const at = places["the matrix"]!;
		const mounted = async () => {
			const m = await mount(at, 1, () => patch);
			if (opened !== undefined) await click(q(m.root, opened));
			q(m.root, `[data-task-id="${taskId(1)}"]`).focus();
			await leaves(m);
			expect(document.activeElement).toBe(q(m.root, `${at.list} ${focus}`));
			return m;
		};
		await mounted();
		// Held on: also when Ctrl is let go first.
		for (const ms of [30, 200, LINGER_MS, LINGER_MS]) {
			await wait(ms);
			expect(await clicks({ ...ctrl, repeat: true })).toBe(false);
			expect(await clicks({ repeat: true })).toBe(false);
		}
		// Let go and pressed anew after that, it does what it does on any button.
		expect(await clicks(ctrl)).toBe(true);
		expect(await clicks({ ...ctrl, repeat: true })).toBe(true);
		await restoreTimers();
		layout?.restore();

		await mounted();
		await wait(80);
		expect(await clicks(ctrl)).toBe(false);
		// This second press is held on past the wait.
		await wait(LINGER_MS);
		expect(await clicks({ ...ctrl, repeat: true })).toBe(false);
		await restoreTimers();
		layout?.restore();

		await mounted();
		expect(await clicks({})).toBe(true);
		await restoreTimers();
		layout?.restore();

		await mounted();
		expect((await pressFocused(" ")).defaultPrevented).toBe(false);
	});

	it("a key still held on the row that got the focus does not open it", async () => {
		const at = places["a list"]!;
		const m = await mount(at, 4);
		item(m, at, 1).focus();
		await deletedElsewhere(m, [1]);
		await wait(LINGER_MS + 10);
		await pressFocused("Enter", { repeat: true });
		expect(m.root.querySelector(".cp-details")).toBeNull();
		await pressFocused("Enter");
		expect(m.root.querySelector(".cp-details")).not.toBeNull();
	});

	it("a click on its checkbox works at once", async () => {
		const at = places["a list"]!;
		const m = await mount(at, 6);
		item(m, at, 1).focus();
		await deletedElsewhere(m, [1]);
		expect(focusedIndex()).toBe(2);
		await click(q(document.activeElement as HTMLElement, ".cp-task-checkbox"));
		expect(completed(m)).toEqual(["Task 002"]);
	});
});

describe("#335: rows above the view arrive or leave", () => {
	/** Tasks of two heights, so that one never drawn does not count as what it is. */
	const uneven = (i: number) => (i % 7 < 2 ? 78 : 52);
	const scroller = (m: AppMount, at: Place) => q(m.root, at.scroller ?? at.list);
	/** `count` new tasks that come first in every list. */
	const first = (m: AppMount, count: number): Task[] => {
		const like = m.h.store.data.tasks.get(taskId(50))!;
		return Array.from({ length: count }, (_, i) => ({ ...like, id: taskId(5001 + i), title: `Task  ${i}`, sortKey: `U${String(i).padStart(4, "0")}`, createdAt: "2020-01-01T00:00:00Z" }));
	};
	const changes: Record<string, (m: AppMount) => Promise<void>> = {
		"one arrives": (m) => writtenElsewhere(m, first(m, 1)),
		"100 arrive": (m) => writtenElsewhere(m, first(m, 100)),
		"40 leave": (m) => deletedElsewhere(m, Array.from({ length: 40 }, (_, i) => i)),
	};
	const rows = Object.keys(places).flatMap((place) => [100, VIRTUAL_THRESHOLD + 100].flatMap((count) => Object.keys(changes).map((change) => ({ place, count, change }))));

	it.each(rows)("$place, $count rows, $change: the view shows the same rows at the same place", async ({ place, count, change }) => {
		const at = places[place]!;
		const m = await mount(at, count, undefined, uneven);
		await layout!.scrollTo(scroller(m, at), count * 52 * 0.8);
		const before = inView(m, at);
		expect(before.length).toBeGreaterThan(5);
		await changes[change]!(m);
		expect(inView(m, at)).toEqual(before);
	});

	it.each([100, VIRTUAL_THRESHOLD + 100])("%i rows: the row at the top of the view that goes to the start of the list does not take the view along", async (count) => {
		const at = places["a list"]!;
		const m = await mount(at, count);
		await layout!.scrollTo(scroller(m, at), 4000);
		const before = inView(m, at);
		const top = parseInt(before[0]!, 10);
		await writtenElsewhere(m, [{ ...m.h.store.data.tasks.get(taskId(top + 1))!, sortKey: "U" }]);
		expect(inView(m, at)).toEqual(expect.arrayContaining(before.slice(1)));
	});

	it.each([100, VIRTUAL_THRESHOLD + 100])("%i rows: a row that arrives among those in view moves only what is below it", async (count) => {
		const at = places["a list"]!;
		const m = await mount(at, count);
		await layout!.scrollTo(scroller(m, at), 4000);
		const before = inView(m, at);
		const [upper, lower] = [parseInt(before[1]!, 10), parseInt(before[2]!, 10)];
		await writtenElsewhere(m, [{ ...first(m, 1)[0]!, sortKey: `${m.h.store.data.tasks.get(taskId(upper + 1))!.sortKey}V` }]);
		expect(lower).toBe(upper + 1);
		expect(inView(m, at).slice(0, 3)).toEqual([...before.slice(0, 2), expect.stringMatching(/^5000 at /)]);
	});

	it("at its top a list shows what arrives first", async () => {
		const at = places["a list"]!;
		const m = await mount(at, VIRTUAL_THRESHOLD + 100);
		await writtenElsewhere(m, first(m, 100));
		expect(scroller(m, at).scrollTop).toBe(0);
		expect(inView(m, at)[0]).toMatch(/^5000 at /);
		expect(qa(m.root, `${at.list} .cp-task-row`).length).toBeLessThan(40);
	});

	const typeIn = async (m: AppMount, field: string, text: string) => typeInto(q<HTMLInputElement>(m.root, field), text);
	const above: Record<string, { open: (m: AppMount) => Promise<unknown>; list: string; shows: string; change: (m: AppMount) => Promise<unknown> }> = {
		"the search field, when a shorter text finds more": {
			open: async (m) => {
				await places.search!.open(m);
				await typeIn(m, '.cp-search input[type="search"]', "Task rare");
			},
			list: places.search!.list,
			shows: '.cp-search input[type="search"]',
			change: (m) => typeIn(m, '.cp-search input[type="search"]', "Task"),
		},
		"Search this list, when a shorter text finds more": {
			open: async (m) => {
				await places["a list"]!.open(m);
				await typeIn(m, ".cp-view-search", "Task rare");
			},
			list: places["a list"]!.list,
			shows: ".cp-view-search",
			change: (m) => typeIn(m, ".cp-view-search", "Task"),
		},
		"the add bar of Today, when overdue tasks arrive": {
			open: (m) => click(sidebarItem(m.root, "Today")),
			list: places["a list"]!.list,
			shows: ".cp-tasks .cp-add-bar",
			change: (m) => writtenElsewhere(m, first(m, 5).map((t) => ({ ...t, scheduled: day("2026-09-30") }))),
		},
	};

	it.each(Object.keys(above))("what shows above the list stays in view: %s", async (name) => {
		const { open, list, shows, change } = above[name]!;
		const m = await mount({ open, list, control: "" }, 300, (i) => ({ title: `Task ${i > 200 ? "rare" : "often"} ${i}`, scheduled: day("2026-10-01") }));
		await layout!.scrollTo(q(m.root, list), 30);
		const at = q(m.root, shows).getBoundingClientRect().top;
		await change(m);
		expect(q(m.root, list).scrollTop).toBe(30);
		expect(q(m.root, shows).getBoundingClientRect().top).toBe(at);
	});

	it("a gap between two rows at the top of the view still counts as the list", async () => {
		const at = places["a board column"]!;
		const m = await mount(at, 100, undefined, undefined, { gap: 8 });
		await layout!.scrollTo(scroller(m, at), 60 * 40 - 4);
		const before = inView(m, at);
		await writtenElsewhere(m, first(m, 3));
		expect(inView(m, at)).toEqual(before);
	});

	it.each([100, VIRTUAL_THRESHOLD + 100])("%i rows: what the browser rounds off does not add up over many changes", async (count) => {
		const at = places["a list"]!;
		const m = await mount(at, count, undefined, (i) => (i >= 5000 ? 44.4 : 52), { snap: 1 / 1.1 });
		await layout!.scrollTo(scroller(m, at), 4000);
		const row = item(m, at, parseInt(inView(m, at)[2]!, 10));
		const before = row.getBoundingClientRect().top;
		for (const [i, t] of first(m, 20).entries()) {
			await writtenElsewhere(m, [t]);
			expect(Math.abs(row.getBoundingClientRect().top - before), `after ${i + 1}`).toBeLessThan(0.5);
		}
		// A scroll starts anew: nothing is made up for that the user has seen and moved since.
		await layout!.scrollTo(scroller(m, at), 4200);
		const later = row.getBoundingClientRect().top;
		await writtenElsewhere(m, [{ ...first(m, 21)[20]!, title: "The last one" }]);
		expect(Math.abs(row.getBoundingClientRect().top - later)).toBeLessThan(0.5);
	});

	it("a change that moves nothing in view does not touch the scroll position: that would stop a scroll in progress", async () => {
		const at = places["a list"]!;
		const m = await mount(at, VIRTUAL_THRESHOLD + 100);
		const main = scroller(m, at);
		await layout!.scrollTo(main, 4000);
		const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
		const set = vi.fn();
		Object.defineProperty(main, "scrollTop", { configurable: true, get: () => own.get!.call(main) as number, set });
		const below = parseInt(inView(m, at)[3]!, 10);
		await m.h.app.tasks.update(taskId(below + 1), { title: "Renamed" });
		await deletedElsewhere(m, [below + 2]);
		expect(inView(m, at).length).toBeGreaterThan(5);
		expect(set).not.toHaveBeenCalled();
	});

	it.each([
		{ then: "every row is still drawn", count: 80, added: 60 },
		{ then: "the list passes the threshold", count: 100, added: 60 },
		{ then: "it was past it before", count: VIRTUAL_THRESHOLD + 50, added: 60 },
	])("a new group that comes in above the view leaves the same rows in view: $then", async ({ count, added }) => {
		const today: Place = { open: (m) => click(sidebarItem(m.root, "Today")), list: places["a list"]!.list, control: "" };
		const m = await mount(today, count, (i) => ({ title: `Task ${i}`, scheduled: day("2026-10-01") }));
		await layout!.scrollTo(scroller(m, today), 3000);
		const before = inView(m, today);
		expect(before.length).toBeGreaterThan(5);
		await writtenElsewhere(m, first(m, added).map((t) => ({ ...t, scheduled: day("2026-09-20") })));
		expect(inView(m, today)).toEqual(before);
	});

	it("a browser that also holds the view, and rounds it its own way, does not end that", async () => {
		const at = places["the matrix"]!;
		// Every row never drawn is taller than it counts, so the view is put back once more for those drawn next.
		const m = await mount(at, VIRTUAL_THRESHOLD + 200, undefined, (i) => (i < 250 ? 78 : 52));
		const body = scroller(m, at);
		await layout!.scrollTo(body, 14000);
		const row = item(m, at, parseInt(inView(m, at)[2]!, 10));
		const before = row.getBoundingClientRect().top;
		// Once the first change is laid out, it moves the view by its own part of a pixel.
		const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
		let reads = Infinity;
		Object.defineProperty(body, "scrollTop", {
			configurable: true,
			get: () => {
				if (reads-- === 0) own.set!.call(body, (own.get!.call(body) as number) - 0.9);
				return own.get!.call(body) as number;
			},
			set: (v: number) => {
				own.set!.call(body, v);
				if (reads === Infinity) reads = 1;
			},
		});
		await deletedElsewhere(m, Array.from({ length: 40 }, (_, i) => i));
		expect(reads).toBeLessThan(0);
		expect(Math.abs(row.getBoundingClientRect().top - before)).toBeLessThan(0.5);
	});

	it.each([
		{ moved: 0, rows: "the rows around it are drawn" },
		{ moved: 290, rows: "rows above it are drawn with it for the first time" },
	])("a row in view that grows moves only what is below it, in 1,000 rows: $rows", async ({ moved }) => {
		const at = places["a list"]!;
		const tall = new Set<number>();
		const m = await mount(at, 1000, undefined, (i) => (tall.has(i) ? 78 : 52));
		const main = scroller(m, at);
		await layout!.scrollTo(main, 1000 * 52 * 0.8);
		// The rows never drawn turn out taller than those that were.
		const drawnFrom = Math.min(...qa(main, ".cp-task-row").map((r) => indexOfTaskId(r.dataset.taskId)).filter((i) => i > 0));
		for (let i = 1; i < drawnFrom; i++) tall.add(i);
		// Up by less than it takes to draw more.
		await layout!.scrollTo(main, main.scrollTop - moved);
		const before = inView(m, at);
		const grows = parseInt(before[2]!, 10);
		tall.add(grows);
		await m.h.app.tasks.update(taskId(grows + 1), { plannedDurationMin: 30 });
		await settle();
		expect(inView(m, at).slice(0, 3)).toEqual(before.slice(0, 3));
	});

	it.each([100, VIRTUAL_THRESHOLD + 150])("%i rows: the focused row that is sorted to the top keeps the focus, and the view stays", async (count) => {
		const at = places["a list"]!;
		const m = await mount(at, count, () => ({ priority: 0 }));
		await pickItem(m, await openViewMenu(m, q(m.root, ".cp-tasks")), "Sort: by priority");
		await layout!.scrollTo(scroller(m, at), 4000);
		const before = inView(m, at);
		const row = parseInt(before[2]!, 10);
		item(m, at, row).focus();
		await m.h.app.tasks.update(taskId(row + 1), { priority: 1 });
		await settle();
		expect(focusedIndex()).toBe(row);
		expect(item(m, at, row).getBoundingClientRect().bottom).toBeLessThan(0);
		// The two above it, and from there on what came after it.
		expect(inView(m, at).slice(0, 2)).toEqual(before.slice(0, 2));
		expect(inView(m, at)[2]).toBe(before[2]!.replace(String(row), String(row + 1)));
	});
});
