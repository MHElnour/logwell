// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Quadrant, quadrantOf } from "../../src/domain/queries";
import { QUADRANT_ORDER, quadrantFlags } from "../../src/domain/matrix";
import type { Task } from "../../src/domain/types";
import { MatrixSection, initialMatrixState } from "../../src/ui/MatrixSection";
import { VIRTUAL_THRESHOLD } from "../../src/ui/virtual";
import { appHarness } from "../app/harness";
import { type AppMount, U1Host, click, day, dragTo, fakeResizeObserver, focusedIndex, indexOfTaskId, keydown, mountApp, mountNode, pressFocused, pressKey, pressTab, releaseAt, rowOf, seedTasks, settle, taskId, undoDepth } from "./app-helpers";
import { cardsIn, completedToggle, matrix, openMatrix, quadrantEl } from "./matrix-helpers";
import { openViewMenu, pickItem } from "./view-menu-helpers";
import { cssBlock, cssSection } from "./styles-helpers";
import { type FakeLayout, fakeLayout } from "./virtual-layout";

// An Eisenhower matrix quadrant above VIRTUAL_THRESHOLD rows draws only the rows near its viewport. The app runs over the
// fake layout of virtual-layout.ts: rows 52 px with 4 px between them, group labels 30 px. In a wide pane each quadrant is
// a 400 px scroller; in a narrow one the quadrants grow to their full height and the section (900 px) scrolls.

const ROW = 52;
const STEP = ROW + 4;
const LABEL = 30;
const HEAD = 50;
const QUADRANT_VIEW = 400;
const SECTION_VIEW = 900;

let layout: FakeLayout | null = null;
let gapStyle: HTMLStyleElement | null = null;
afterEach(() => {
	layout?.restore();
	layout = null;
	gapStyle?.remove();
	gapStyle = null;
});

interface Mount extends AppMount {
	/** Narrow or wide from now on. */
	setNarrow: (on: boolean) => void;
	section: HTMLElement;
}

/** The fake layout of the matrix; `narrow` is read on every measure. `rowHeight` gives task i its card's height. */
function layOut(narrow: () => boolean, rowHeight: (i: number) => number = () => ROW): void {
	const gap = parseFloat(/row-gap:\s*([^;]+);/.exec(cssBlock(".checkpoint-view .cp-matrix-q .cp-task-rows"))?.[1] ?? "0");
	// What VirtualRows reads is the stylesheet's own gap.
	gapStyle = document.head.appendChild(document.createElement("style"));
	gapStyle.textContent = `.cp-matrix-q .cp-task-rows { row-gap: ${gap}px }`;
	layout = fakeLayout({
		floating: { selector: ".cp-matrix-ghost", position: cssBlock(".checkpoint-view .cp-matrix-ghost {").includes("position: fixed") ? "fixed" : "absolute" },
		viewport: (el) => {
			if (el.classList.contains("cp-matrix-q-body")) return narrow() ? undefined : QUADRANT_VIEW;
			return narrow() && el.classList.contains("cp-matrix-main") ? SECTION_VIEW : undefined;
		},
		height: (el) => {
			if (el.classList.contains("cp-task-row")) return rowHeight(indexOfTaskId(el.dataset.taskId));
			if (el.classList.contains("cp-matrix-group-label") || el.classList.contains("cp-completed-toggle")) return LABEL;
			if (el.classList.contains("cp-matrix-q-head")) return HEAD;
			return el.classList.contains("cp-matrix-header") ? 0 : undefined;
		},
		gap: (el) => (el.classList.contains("cp-task-rows") && el.closest(".cp-matrix-q") !== null ? gap : undefined),
	});
}

/** The app's matrix over `count` seeded tasks; `patch` puts task i in its quadrant and date group. */
async function mount(count: number, patch: (i: number) => Partial<Task>, opts: { narrow?: boolean; rowHeight?: (i: number) => number } = {}): Promise<Mount> {
	const h = await appHarness();
	seedTasks(h, count, patch);
	let narrow = opts.narrow === true;
	layOut(() => narrow, opts.rowHeight);
	const m = await mountApp({}, { harness: h });
	await openMatrix(m);
	return Object.assign(m, { setNarrow: (on: boolean) => void (narrow = on), section: m.root.querySelector<HTMLElement>(".cp-matrix-main")! });
}

const body = (m: AppMount, q: Quadrant) => quadrantEl(m.root, q).querySelector<HTMLElement>(".cp-matrix-q-body")!;
const cardOf = (m: AppMount, i: number) => rowOf(matrix(m.root), i);
/** The card's top inside its quadrant's content. */
const contentTop = (m: AppMount, q: Quadrant, i: number) => cardOf(m, i)!.getBoundingClientRect().top - body(m, q).getBoundingClientRect().top + body(m, q).scrollTop;
const inView = (el: HTMLElement, scroller: HTMLElement) => {
	const r = el.getBoundingClientRect();
	const s = scroller.getBoundingClientRect();
	return r.top >= s.top && r.bottom <= s.bottom;
};
const taskIn = (m: AppMount, i: number) => m.h.app.store.state.tasks.get(taskId(i + 1))!;
/** 300 overdue cards, then 300 without a date, all in quadrant I. */
const twoGroups = (i: number): Partial<Task> => ({ ...quadrantFlags("urgent-important"), scheduled: i < 300 ? day("2026-09-30") : null });
/** Quadrant I holds cards 0 to 399, quadrant II cards 400 to 799. */
const twoQuadrants = (i: number): Partial<Task> => quadrantFlags(i < 400 ? "urgent-important" : "important");

describe("#335: at the threshold", () => {
	it("a quadrant draws every card in the plain markup; one more card windows it", async () => {
		const m = await mount(VIRTUAL_THRESHOLD, () => quadrantFlags("neither"));
		expect(cardsIn(m.root, "neither")).toHaveLength(VIRTUAL_THRESHOLD);
		const box = quadrantEl(m.root, "neither").querySelector<HTMLElement>(".cp-task-rows")!;
		expect([...box.attributes].map((a) => a.name)).toEqual(["class", "role", "aria-labelledby"]);
		expect([...box.children].every((c) => c.matches(".cp-task-row"))).toBe(true);
		expect(box.querySelector("[aria-setsize], [aria-posinset]")).toBeNull();
		await m.h.app.tasks.create({ title: "One more" });
		await settle();
		expect(cardsIn(m.root, "neither").length).toBeLessThan(40);
		expect(quadrantEl(m.root, "neither").querySelector(".cp-matrix-q-count")!.textContent).toBe(String(VIRTUAL_THRESHOLD + 1));
	});

	it("the groups of a quadrant count together, and each quadrant for itself", async () => {
		const m = await mount(260, (i) => (i < 160 ? { ...quadrantFlags("urgent"), scheduled: i < 80 ? day("2026-09-30") : null } : quadrantFlags("important")));
		expect(cardsIn(m.root, "urgent").length).toBeLessThan(60);
		expect(cardsIn(m.root, "important")).toHaveLength(100);
	});
});

describe("#335: a wide pane", () => {
	it("draws only the cards near the view; scrolling draws the ones there at their true place, 4 px apart", async () => {
		const m = await mount(600, twoGroups);
		const q = "urgent-important";
		const full = 2 * (LABEL + 300 * STEP - 4);
		expect(cardsIn(m.root, q).length).toBeLessThan(30);
		expect(layout!.contentHeight(body(m, q))).toBe(full);
		expect(contentTop(m, q, 0)).toBe(LABEL);
		expect(contentTop(m, q, 1)).toBe(LABEL + STEP);
		await layout!.scrollTo(body(m, q), 200 * STEP);
		// The quadrant's first and last card stay, so that Tab from outside reaches them; the ones next to them do not.
		expect(contentTop(m, q, 0)).toBe(LABEL);
		expect(contentTop(m, q, 599)).toBe(full - ROW);
		for (const i of [1, 299, 300, 598]) expect(cardOf(m, i)).toBeNull();
		for (const i of [198, 200, 205]) expect(contentTop(m, q, i)).toBe(LABEL + i * STEP);
		await layout!.scrollTo(body(m, q), full);
		expect(contentTop(m, q, 599)).toBe(full - ROW);
		expect(layout!.contentHeight(body(m, q))).toBe(full);
	});

	it("each card tells its position and the size of its listbox", async () => {
		const m = await mount(600, twoGroups);
		await layout!.scrollTo(body(m, "urgent-important"), 296 * STEP);
		const set = (i: number) => [cardOf(m, i)!.getAttribute("aria-posinset"), cardOf(m, i)!.getAttribute("aria-setsize")];
		expect(set(299)).toEqual(["300", "300"]);
		expect(set(300)).toEqual(["1", "300"]);
	});

	it("ArrowDown walks into cards not drawn yet and on into the next group and the Completed group; ArrowUp comes back", async () => {
		const m = await mount(161, (i) => ({ ...quadrantFlags("urgent"), scheduled: i < 80 ? day("2026-09-30") : null, ...(i === 160 ? { status: "completed", completedAt: "2026-09-30T08:00:00.000Z" } : {}) }));
		await click(completedToggle(m.root, "urgent"));
		cardOf(m, 0)!.focus();
		for (let i = 1; i <= 160; i++) {
			await pressFocused("ArrowDown");
			if (focusedIndex() !== i) throw new Error(`ArrowDown ${i}: focus is on ${focusedIndex()}`);
			if (!inView(document.activeElement as HTMLElement, body(m, "urgent"))) throw new Error(`ArrowDown ${i}: the card is out of view`);
		}
		expect(cardsIn(m.root, "urgent").length).toBeLessThan(40);
		await pressFocused("ArrowDown");
		expect(focusedIndex()).toBe(160);
		await pressFocused("ArrowUp");
		expect(focusedIndex()).toBe(159);
	}, 60_000);

	it("Tab reaches the next card, and the next group's first card, when they are not drawn; Shift+Tab comes back", async () => {
		const m = await mount(600, twoGroups);
		const scroller = body(m, "urgent-important");
		cardOf(m, 5)!.focus();
		await layout!.scrollTo(scroller, 200 * STEP);
		expect((await pressTab()).defaultPrevented).toBe(true);
		expect(focusedIndex()).toBe(6);
		await layout!.scrollTo(scroller, 290 * STEP);
		cardOf(m, 299)!.focus();
		await layout!.scrollTo(scroller, 500 * STEP);
		expect(cardOf(m, 300)).toBeNull();
		await pressTab();
		expect(focusedIndex()).toBe(300);
		await layout!.scrollTo(scroller, 0);
		await pressTab(true);
		expect(focusedIndex()).toBe(299);
	});

	it("Tab from the + button reaches the first card and Shift+Tab from below the last one, wherever the quadrant is scrolled", async () => {
		const m = await mount(600, twoGroups);
		const add = (q: Quadrant) => quadrantEl(m.root, q).querySelector<HTMLElement>(".cp-matrix-q-add")!;
		const scroller = body(m, "urgent-important");
		for (const top of [0, 150 * STEP, 600 * STEP]) {
			await layout!.scrollTo(scroller, top);
			add("urgent-important").focus();
			await pressTab();
			expect(focusedIndex(), `Tab at ${top}`).toBe(0);
			await layout!.scrollTo(scroller, top);
			add("important").focus();
			await pressTab(true);
			expect(focusedIndex(), `Shift+Tab at ${top}`).toBe(599);
			expect(inView(cardOf(m, 599)!, scroller)).toBe(true);
			expect(contentTop(m, "urgent-important", 599)).toBe(2 * LABEL + 599 * STEP - 4);
		}
		expect(cardsIn(m.root, "urgent-important").length).toBeLessThan(40);
	});

	it("more lists in the view menu do not move a scrolled quadrant to where its cards are then", async () => {
		const h = await appHarness();
		const work = await h.app.categories.create("Work");
		seedTasks(h, 600, (i) => ({ ...quadrantFlags("urgent-important"), ...(i < 300 ? {} : { categoryId: work.id }) }));
		layOut(() => false);
		const m = await mountApp({}, { harness: h });
		await openMatrix(m);
		const pick = async (list: string) => pickItem(m, (await pickItem(m, await openViewMenu(m, matrix(m.root)), "Lists…"))!, list);
		await pick("Work");
		await layout!.scrollTo(body(m, "urgent-important"), 100 * STEP);
		expect(cardOf(m, 400)).not.toBeNull();
		await pick("Inbox");
		expect(cardsIn(m.root, "urgent-important")[0]).toBe(cardOf(m, 0));
		expect(body(m, "urgent-important").scrollTop).toBe(100 * STEP);
	});

	it("the selected card stays selected after scrolling away and back", async () => {
		const m = await mount(600, twoGroups);
		const scroller = body(m, "urgent-important");
		await layout!.scrollTo(scroller, 200 * STEP);
		await click(cardOf(m, 202));
		expect(matrix(m.root).classList.contains("has-details")).toBe(true);
		await layout!.scrollTo(scroller, 0);
		expect(cardOf(m, 202)).toBeNull();
		await layout!.scrollTo(scroller, 200 * STEP);
		expect(cardOf(m, 202)!.classList.contains("is-selected")).toBe(true);
		expect(matrix(m.root).querySelectorAll(".cp-task-row.is-selected")).toHaveLength(1);
	});
});

describe.each([
	["wide", false],
	["narrow", true],
] as const)("#335: moves in a %s pane", (_, narrow) => {
	const scrollerOf = (m: Mount, q: Quadrant) => (narrow ? m.section : body(m, q));

	it.each([
		["2", {}],
		["ArrowRight", { altKey: true }],
	])("the key %s moves a card far down another quadrant: drawn there, focused, in view, one Undo entry", async (key, init) => {
		const m = await mount(800, (i) => ({ ...twoQuadrants(i), createdAt: i === 0 ? "2026-09-30T00:00:00.000Z" : "2026-09-01T00:00:00.000Z" }), { narrow });
		// The newest card sorts last in its group: the end of quadrant I, then the end of quadrant II.
		await layout!.scrollTo(scrollerOf(m, "urgent-important"), 390 * STEP);
		const card = cardOf(m, 0)!;
		card.focus();
		const undo = undoDepth(m);
		await pressKey(card, key, init);
		const now = cardOf(m, 0)!;
		expect(now.closest<HTMLElement>(".cp-matrix-q")!.dataset.quadrant).toBe("important");
		expect(document.activeElement).toBe(now);
		expect(now.getAttribute("aria-posinset")).toBe("401");
		expect(inView(now, scrollerOf(m, "important"))).toBe(true);
		expect(undoDepth(m)).toBe(undo + 1);
		expect(cardsIn(m.root, "important").length).toBeLessThan(60);
		// The rows around it are drawn as well.
		expect(now.previousElementSibling!.classList.contains("cp-task-row")).toBe(true);
	});

	it("two quick keys build on each other", async () => {
		const m = await mount(800, twoQuadrants, { narrow });
		const card = cardOf(m, 3)!;
		card.focus();
		keydown(card, "ArrowRight", { altKey: true });
		keydown(card, "ArrowDown", { altKey: true });
		await settle();
		expect(quadrantOf(taskIn(m, 3))).toBe("neither");
		expect(focusedIndex()).toBe(3);
		expect(quadrantEl(m.root, "neither").contains(document.activeElement)).toBe(true);
	});

	it("a drag whose card scrolls out of view still drops: same task, one Undo entry", async () => {
		const m = await mount(800, twoQuadrants, { narrow });
		const card = cardOf(m, 2)!;
		const from = card.getBoundingClientRect();
		await dragTo(card, { x: 100, y: from.top + 5 }, { x: 100, y: from.top + 60 }, false);
		// In a narrow pane the wheel takes the page to the second quadrant; in a wide one the first scrolls under the pointer.
		const top = quadrantEl(m.root, "important").getBoundingClientRect().top;
		await layout!.scrollTo(scrollerOf(m, "urgent-important"), narrow ? top : 300 * STEP);
		expect(cardOf(m, 2)).toBe(card);
		expect(card.classList.contains("is-dragging")).toBe(true);
		expect(cardOf(m, 6)).toBeNull();
		const undo = undoDepth(m);
		const to = { x: 100, y: quadrantEl(m.root, "important").getBoundingClientRect().top + 20 };
		await releaseAt(card, to);
		expect(taskIn(m, 2)).toMatchObject({ id: taskId(3), urgent: false, important: true });
		expect(undoDepth(m)).toBe(undo + 1);
		await expect(m.host.undoButtons.at(-1)!()).resolves.toBe(true);
		expect(quadrantOf(taskIn(m, 2))).toBe("urgent-important");
	});
});

describe.each([
	["wide", false],
	["narrow", true],
] as const)("#335: crossing the threshold while scrolled in a %s pane", (_, narrow) => {
	const q = "urgent-important";
	// 100 overdue cards, most of them two lines tall, then the cards without a date.
	const mixed = (count: number, extra: Partial<Task> = {}) =>
		mount(count, (i) => ({ ...quadrantFlags(q), scheduled: i < 100 ? day("2026-09-30") : null, ...(i === 150 ? extra : {}) }), { narrow, rowHeight: (i) => (i >= 20 && i < 80 ? 72 : ROW) });
	const scrollerOf = (m: Mount) => (narrow ? m.section : body(m, q));
	/** The cards of the matrix in view, each with where its top is. */
	const shown = (m: Mount) => {
		const view = scrollerOf(m).getBoundingClientRect();
		return [...matrix(m.root).querySelectorAll<HTMLElement>(".cp-task-row")].flatMap((r) => {
			const at = r.getBoundingClientRect();
			return at.bottom > view.top && at.top < view.bottom ? [`${indexOfTaskId(r.dataset.taskId)} at ${Math.round(at.top - view.top)}`] : [];
		});
	};
	/** Jumps far into the second group, so that cards of the first one are never drawn. */
	const jump = async (m: Mount) => {
		await layout!.scrollTo(scrollerOf(m), 1e9);
		// The end of quadrant I at the bottom of the view, then some cards up.
		const list = quadrantEl(m.root, q).getBoundingClientRect().bottom - scrollerOf(m).getBoundingClientRect().bottom;
		await layout!.scrollTo(scrollerOf(m), scrollerOf(m).scrollTop + (narrow ? list : 0) - 700);
	};

	it("a card moved out keeps the cards in view where they are, also when tall cards above were never drawn", async () => {
		const m = await mixed(VIRTUAL_THRESHOLD + 1);
		await jump(m);
		const before = shown(m);
		expect(before.length).toBeGreaterThan(5);
		expect(cardOf(m, 50)).toBeNull();
		await m.h.app.tasks.update(taskId(151), quadrantFlags("neither"));
		await settle();
		expect(cardsIn(m.root, q)).toHaveLength(VIRTUAL_THRESHOLD);
		expect(shown(m)).toEqual(before);
	});

	it("a card moved in keeps the cards in view where they are, also when it comes in above them", async () => {
		const m = await mixed(VIRTUAL_THRESHOLD + 1, { ...quadrantFlags("neither"), scheduled: day("2026-09-01") });
		expect(cardsIn(m.root, q)).toHaveLength(VIRTUAL_THRESHOLD);
		await jump(m);
		const before = shown(m);
		expect(before.length).toBeGreaterThan(5);
		await m.h.app.tasks.update(taskId(151), quadrantFlags(q));
		await settle();
		expect(cardsIn(m.root, q).length).toBeLessThan(60);
		expect(shown(m)).toEqual(before);
	});

	it("a group that goes with its last card, above the view, moves nothing", async () => {
		const m = await mount(VIRTUAL_THRESHOLD + 1, (i) => ({ ...quadrantFlags(q), scheduled: i === 150 ? day("2026-09-30") : null }), { narrow });
		await jump(m);
		const before = shown(m);
		await m.h.app.tasks.update(taskId(151), quadrantFlags("neither"));
		await settle();
		expect(quadrantEl(m.root, q).querySelector(".is-overdue")).toBeNull();
		expect(shown(m)).toEqual(before);
	});

	it("at the top a card that comes in first shows", async () => {
		const m = await mixed(VIRTUAL_THRESHOLD + 1, { ...quadrantFlags("neither"), scheduled: day("2026-09-01") });
		await m.h.app.tasks.update(taskId(151), quadrantFlags(q));
		await settle();
		expect(scrollerOf(m).scrollTop).toBe(0);
		expect(shown(m)[0]).toMatch(/^150 at /);
	});
});

describe("#335: dragging in a narrow pane, where the section scrolls", () => {
	const X = 100;
	/** What scrolls below 800 px, from the stylesheet: the drag asks which elements around the grid scroll. */
	const narrowStyle = () => {
		const rules = cssBlock("@container cp-app (max-width: 800px)", cssSection("M4 matrix"));
		gapStyle!.textContent += `.cp-matrix-main { ${cssBlock(".checkpoint-view .cp-matrix-main", rules)} }`;
	};
	const quadrantAt = (m: Mount, y: number) =>
		QUADRANT_ORDER.find((q) => {
			const r = quadrantEl(m.root, q).getBoundingClientRect();
			return y >= r.top && y < r.bottom;
		});
	const highlighted = (m: Mount) => matrix(m.root).querySelector<HTMLElement>(".is-drop-target")?.dataset.quadrant;

	/** 30 cards in quadrant I and 30 in II; card 2 is picked up 5 px below its top and held at `y`. */
	async function hold(y: number) {
		const m = await mount(60, (i) => quadrantFlags(i < 30 ? "urgent-important" : "important"), { narrow: true });
		narrowStyle();
		const card = cardOf(m, 2)!;
		await dragTo(card, { x: X, y: card.getBoundingClientRect().top + 5 }, { x: X, y }, false);
		const ghostTop = () => matrix(m.root).querySelector(".cp-matrix-ghost")!.getBoundingClientRect().top;
		return { m, card, ghostTop };
	}

	it("holding a card at the bottom edge scrolls the section to its end and stops there; the copy stays under the pointer", async () => {
		const frames: FrameRequestCallback[] = [];
		const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
		try {
			const y = SECTION_VIEW - 5;
			const { m, card, ghostTop } = await hold(y);
			const end = layout!.contentHeight(m.section) - SECTION_VIEW;
			const run = () => {
				const before = m.section.scrollTop;
				for (const cb of frames.splice(0)) cb(0);
				if (m.section.scrollTop !== before) m.section.dispatchEvent(new Event("scroll"));
			};
			run();
			run();
			expect(m.section.scrollTop).toBeGreaterThan(0);
			expect(ghostTop()).toBe(y - 5);
			for (let i = 0; i < 300; i++) run();
			await settle();
			expect(m.section.scrollTop).toBe(end);
			expect(ghostTop()).toBe(y - 5);
			expect(highlighted(m)).toBe(quadrantAt(m, y));
			await releaseAt(card, { x: X, y });
			expect(quadrantOf(taskIn(m, 2))).toBe(quadrantAt(m, y));
		} finally {
			raf.mockRestore();
		}
	});

	it("after the wheel, the copy and the highlighted quadrant are right before the pointer moves", async () => {
		const y = 400;
		const { m, card, ghostTop } = await hold(y);
		expect(ghostTop()).toBe(y - 5);
		expect(highlighted(m)).toBe("urgent-important");
		await layout!.scrollTo(m.section, quadrantEl(m.root, "important").getBoundingClientRect().top);
		expect(ghostTop()).toBe(y - 5);
		expect(highlighted(m)).toBe("important");
		await releaseAt(card, { x: X, y });
		expect(quadrantOf(taskIn(m, 2))).toBe("important");
		expect(undoDepth(m)).toBe(1);
	});
});

describe("#335: a narrow pane scrolled past the quadrant that crosses the threshold", () => {
	it.each([
		["falls to it", quadrantFlags("urgent-important"), quadrantFlags("neither")],
		["passes it", quadrantFlags("neither"), quadrantFlags("urgent-important")],
	])("keeps the cards of the quadrant in view where they are when the one above %s", async (_, from, to) => {
		// Quadrant I holds 150 cards and one that comes or goes, quadrant II 100.
		const m = await mount(251, (i) => (i < 150 ? quadrantFlags("urgent-important") : i < 250 ? quadrantFlags("important") : from), { narrow: true, rowHeight: (i) => (i >= 20 && i < 140 ? 72 : ROW) });
		const second = quadrantEl(m.root, "important");
		await layout!.scrollTo(m.section, second.getBoundingClientRect().top + 50 * STEP);
		const top = cardOf(m, 200)!.getBoundingClientRect().top;
		await m.h.app.tasks.update(taskId(251), to);
		await settle();
		expect(cardOf(m, 200)!.getBoundingClientRect().top).toBe(top);
	});
});

describe("#335: focus after a move", () => {
	const done = { status: "completed", completedAt: "2026-09-30T08:00:00.000Z" } as const;
	const moves: [string, string, KeyboardEventInit][] = [
		["4", "4", {}],
		["Alt+ArrowRight", "ArrowRight", { altKey: true }],
	];

	it.each(moves)("a completed card sent with %s to a quadrant whose Completed group is closed: the focus goes to that group's toggle", async (_, key, init) => {
		const m = await mount(2, (i) => ({ ...quadrantFlags(i === 0 ? "urgent" : "neither"), ...done }));
		await click(completedToggle(m.root, "urgent"));
		cardOf(m, 0)!.focus();
		await pressFocused(key, init);
		expect(quadrantOf(taskIn(m, 0))).toBe("neither");
		expect(document.activeElement).toBe(completedToggle(m.root, "neither"));
		// Enter opens the group from there, and the card is in it.
		await click(document.activeElement);
		expect(cardsIn(m.root, "neither")).toContain(cardOf(m, 0));
	});

	it.each(moves)("a completed card sent with %s past the rows its new Completed group shows: the focus goes to the group's toggle", async (_, key, init) => {
		// Card 0 was completed first, so it is the last of the 31 in quadrant IV, which shows 20.
		const m = await mount(31, (i) => ({ ...quadrantFlags(i === 0 ? "urgent" : "neither"), ...done, completedAt: `2026-09-30T08:${String(i).padStart(2, "0")}:00.000Z` }));
		await click(completedToggle(m.root, "urgent"));
		await click(completedToggle(m.root, "neither"));
		cardOf(m, 0)!.focus();
		await pressFocused(key, init);
		expect(cardOf(m, 0)).toBeNull();
		expect(document.activeElement).toBe(completedToggle(m.root, "neither"));
	});

	it.each(moves)("a completed card sent with %s into an open Completed group that shows it keeps the focus", async (_, key, init) => {
		const m = await mount(2, (i) => ({ ...quadrantFlags(i === 0 ? "urgent" : "neither"), ...done }));
		await click(completedToggle(m.root, "urgent"));
		await click(completedToggle(m.root, "neither"));
		cardOf(m, 0)!.focus();
		await pressFocused(key, init);
		expect(quadrantEl(m.root, "neither").contains(cardOf(m, 0))).toBe(true);
		expect(document.activeElement).toBe(cardOf(m, 0));
	});

	it("a card completed and moved at once while Show completed is off: the focus goes to the + button of its new quadrant", async () => {
		const m = await mount(2, () => quadrantFlags("urgent"));
		await pickItem(m, await openViewMenu(m, matrix(m.root)), "Show completed");
		const card = cardOf(m, 0)!;
		card.focus();
		// Both keys before the page is drawn again.
		keydown(card, "Enter", { ctrlKey: true });
		keydown(card, "4");
		await settle();
		expect(taskIn(m, 0).status).toBe("completed");
		expect(quadrantOf(taskIn(m, 0))).toBe("neither");
		expect(cardOf(m, 0)).toBeNull();
		expect(document.activeElement).toBe(quadrantEl(m.root, "neither").querySelector(".cp-matrix-q-add"));
	});

	it("a card that lands in a closed Completed group does not take the focus when the group opens later", async () => {
		const m = await mount(2, (i) => ({ ...quadrantFlags(i === 0 ? "urgent" : "neither"), ...done }));
		await click(completedToggle(m.root, "urgent"));
		const card = cardOf(m, 0)!;
		card.focus();
		await pressKey(card, "4");
		expect(quadrantOf(taskIn(m, 0))).toBe("neither");
		const toggle = completedToggle(m.root, "neither")!;
		toggle.focus();
		await click(toggle);
		expect(cardOf(m, 0)).not.toBeNull();
		expect(document.activeElement).toBe(toggle);
	});
});

describe("#335: a narrow pane", () => {
	it("draws only the cards the section shows; a quadrant far away draws only its first and last card", async () => {
		const m = await mount(800, twoQuadrants, { narrow: true });
		const quadrant = HEAD + LABEL + 400 * STEP - 4;
		expect(quadrantEl(m.root, "important").getBoundingClientRect().top).toBe(quadrant);
		expect(cardsIn(m.root, "urgent-important").length).toBeLessThan(35);
		expect(cardsIn(m.root, "important")).toEqual([cardOf(m, 400), cardOf(m, 799)]);
		await layout!.scrollTo(m.section, quadrant + HEAD + LABEL + 100 * STEP);
		expect(cardsIn(m.root, "urgent-important")).toEqual([cardOf(m, 0), cardOf(m, 399)]);
		expect(cardOf(m, 500)!.getBoundingClientRect().top).toBe(0);
		expect(cardOf(m, 501)!.getBoundingClientRect().top).toBe(STEP);
		expect(cardsIn(m.root, "important").length).toBeLessThan(50);
	});

	it("ArrowDown and Tab reach cards that are not drawn, and the section scrolls to them", async () => {
		const m = await mount(600, twoGroups, { narrow: true });
		cardOf(m, 0)!.focus();
		for (let i = 1; i <= 60; i++) await pressFocused("ArrowDown");
		expect(focusedIndex()).toBe(60);
		expect(inView(cardOf(m, 60)!, m.section)).toBe(true);
		await layout!.scrollTo(m.section, 500 * STEP);
		await pressTab();
		expect(focusedIndex()).toBe(61);
		expect(inView(cardOf(m, 61)!, m.section)).toBe(true);
	});

	it("crossing 800 px while open draws the right cards at once, both ways", async () => {
		const sizes = fakeResizeObserver();
		const m = await mount(800, twoQuadrants);
		const resized = async (narrow: boolean) => {
			m.setNarrow(narrow);
			// A browser drops the scroll position of what no longer scrolls.
			for (const el of [m.section, body(m, "urgent-important"), body(m, "important")]) {
				el.scrollTop = 0;
				sizes.resize(el);
			}
			await settle();
		};
		await layout!.scrollTo(body(m, "urgent-important"), 300 * STEP);
		await resized(true);
		expect(cardOf(m, 0)!.getBoundingClientRect().top).toBe(HEAD + LABEL);
		expect(cardOf(m, 14)).not.toBeNull();
		expect(cardOf(m, 300)).toBeNull();
		expect(cardsIn(m.root, "important")).toEqual([cardOf(m, 400), cardOf(m, 799)]);
		await resized(false);
		expect(cardOf(m, 0)!.getBoundingClientRect().top).toBe(HEAD + LABEL);
		expect(cardOf(m, 400)!.getBoundingClientRect().top).toBe(HEAD + QUADRANT_VIEW + HEAD + LABEL);
	});
});

describe("#335: 50,000 tasks", () => {
	it.each([
		["wide", false],
		["narrow", true],
	])("the matrix draws at most a few hundred cards in a %s pane", async (_, narrow) => {
		const h = await appHarness();
		seedTasks(h, 50_000, (i) => ({ ...quadrantFlags(QUADRANT_ORDER[i % 4]!), scheduled: i % 3 === 0 ? day("2026-10-20") : null }));
		layOut(() => narrow);
		// The section alone: the test DOM is slow at other sections' long option lists.
		const root = mountNode(<MatrixSection host={new U1Host(h)} state={h.app.store.state} ctx={h.app.queryContext()} ui={initialMatrixState()} setUi={() => undefined} visible={true} />);
		await settle();
		expect(quadrantEl(root, "neither").querySelector(".cp-matrix-q-count")!.textContent).toBe("12500");
		const drawn = matrix(root).querySelectorAll(".cp-task-row").length;
		expect(drawn).toBeGreaterThan(5);
		expect(drawn).toBeLessThan(300);
	}, 60_000);
});

describe("#335: the space between cards", () => {
	it("is a gap of the listbox, which the windowed layout reads, with the same 4 px after the last card", () => {
		const rows = cssBlock(".checkpoint-view .cp-matrix-q .cp-task-rows");
		for (const rule of ["display: flex", "flex-direction: column", "row-gap: 4px", "margin-bottom: 4px"]) expect(rows).toContain(rule);
		expect(cssBlock(".checkpoint-view .cp-matrix-q .cp-task-row {")).not.toContain("margin");
	});
});
