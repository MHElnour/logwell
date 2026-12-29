// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { covers, itemOffsets, rangeIn, renderIndices, VIRTUAL_THRESHOLD, virtualHandle, windowPlan } from "../../src/ui/virtual";
import { render } from "preact";
import { useRef } from "preact/hooks";
import type { Task } from "../../src/domain/types";
import { VirtualRows, useScrollAnchor } from "../../src/ui/VirtualRows";
import { CalendarSection, initialCalendarState } from "../../src/ui/CalendarSection";
import { appHarness } from "../app/harness";
import { dragTo, fakeResizeObserver, focusedIndex, mountNode, pressFocused, pressKey, seedTasks, settle, taskId, U1Host } from "./app-helpers";
import { type FakeLayout, fakeLayout } from "./virtual-layout";

describe("windowing math", () => {
	// The windowing math behind VirtualRows.

	const uniform = (n: number, size: number, gap = 0) => itemOffsets(n, () => size, gap);

	describe("itemOffsets", () => {
		it("starts each item after the sizes and gaps before it", () => {
			const o = itemOffsets(3, (i) => [10, 20, 30][i]!, 4);
			expect([...o]).toEqual([0, 14, 38, 72]);
		});

		it("is a single zero for no items", () => {
			expect([...itemOffsets(0, () => 52, 8)]).toEqual([0]);
		});
	});

	describe("rangeIn", () => {
		const o = uniform(100, 50);

		it("finds the items that intersect the band", () => {
			expect(rangeIn(o, 0, 120)).toEqual({ start: 0, end: 3 });
			expect(rangeIn(o, 125, 260)).toEqual({ start: 2, end: 6 });
			// An item that only touches the band's top edge is outside it.
			expect(rangeIn(o, 100, 150)).toEqual({ start: 2, end: 3 });
		});

		it("clamps a band that reaches past either end", () => {
			expect(rangeIn(o, -500, 75)).toEqual({ start: 0, end: 2 });
			expect(rangeIn(o, 4900, 9000)).toEqual({ start: 98, end: 100 });
			expect(rangeIn(o, -100, 99999)).toEqual({ start: 0, end: 100 });
		});

		it("is empty for a band above or below every item", () => {
			const above = rangeIn(o, -900, -10);
			expect(above.end - above.start).toBe(0);
			const below = rangeIn(o, 6000, 7000);
			expect(below.end - below.start).toBe(0);
			expect(rangeIn(uniform(0, 50), 0, 100)).toEqual({ start: 0, end: 0 });
		});
	});

	describe("renderIndices", () => {
		it("adds pinned items outside the range, sorted and without duplicates", () => {
			expect(renderIndices({ start: 10, end: 13 }, [40, 11, 2, 40, -1, 99], 50)).toEqual([2, 10, 11, 12, 40]);
		});

		it("is only the pins for an empty range", () => {
			expect(renderIndices({ start: 5, end: 5 }, [7], 10)).toEqual([7]);
			expect(renderIndices({ start: 5, end: 5 }, [], 10)).toEqual([]);
		});
	});

	describe("windowPlan", () => {
		it("puts a spacer before, between and after the drawn items, so every item keeps its offset", () => {
			const o = uniform(10, 50);
			expect(windowPlan(o, 0, [3, 4, 8])).toEqual([
				{ kind: "spacer", after: 0, height: 150 },
				{ kind: "item", index: 3 },
				{ kind: "item", index: 4 },
				{ kind: "spacer", after: 5, height: 150 },
				{ kind: "item", index: 8 },
				{ kind: "spacer", after: 9, height: 50 },
			]);
		});

		it("needs no spacer when every item is drawn", () => {
			expect(windowPlan(uniform(3, 50), 0, [0, 1, 2])).toEqual([0, 1, 2].map((index) => ({ kind: "item", index })));
		});

		it("is one spacer of the full height when nothing is drawn", () => {
			expect(windowPlan(uniform(4, 50, 8), 8, [])).toEqual([{ kind: "spacer", after: 0, height: 4 * 50 + 3 * 8 }]);
		});

		it("subtracts the flex gaps a spacer adds around itself", () => {
			// Items of 40 with 8 px gaps: item 2 starts at 96. A spacer, its gap and item 2 must land there.
			const o = uniform(5, 40, 8);
			const plan = windowPlan(o, 8, [2]);
			expect(plan).toEqual([
				{ kind: "spacer", after: 0, height: 88 },
				{ kind: "item", index: 2 },
				{ kind: "spacer", after: 3, height: 88 },
			]);
			// Flow: spacer 88 + gap 8 = 96 (item 2's top); item 2 ends at 136, + gap 8 + spacer 88 = 232 = the full height.
			expect(88 + 8).toBe(o[2]);
			expect(o[3]! - 8 + 8 + 88).toBe(o[5]! - 8);
		});

		it("an empty list has no parts", () => {
			expect(windowPlan(uniform(0, 50), 0, [])).toEqual([]);
		});
	});

	describe("covers", () => {
		it("is true when the needed range lies inside the drawn one", () => {
			expect(covers({ start: 0, end: 30 }, { start: 5, end: 20 })).toBe(true);
			expect(covers({ start: 5, end: 30 }, { start: 4, end: 20 })).toBe(false);
			expect(covers({ start: 5, end: 30 }, { start: 6, end: 31 })).toBe(false);
		});

		it("an empty need is always covered; a need is never covered by an empty range", () => {
			expect(covers({ start: 3, end: 3 }, { start: 9, end: 9 })).toBe(true);
			expect(covers({ start: 3, end: 3 }, { start: 3, end: 4 })).toBe(false);
		});
	});
});

describe("the Unscheduled drawer", () => {
	// Issue 66: the calendar's Unscheduled drawer draws only the rows near its viewport once it lists more than
	// VIRTUAL_THRESHOLD tasks, with the Tasks lists' windowing (TaskList, VirtualRows). These tests run the calendar over a
	// fake block layout (virtual-layout.ts): rows 52 px, the drawer a 520 px scroller (ten rows).

	const ROW = 52;
	const VIEWPORT = 520;

	let layout: FakeLayout | null = null;
	afterEach(() => {
		layout?.restore();
		layout = null;
	});

	/** The calendar with its Unscheduled drawer open over `count` undated tasks ("Task 0".."Task n-1"). */
	async function mount(count: number, patch?: (i: number) => Partial<Task>) {
		const h = await appHarness();
		seedTasks(h, count, patch);
		const host = new U1Host(h);
		const root = mountNode(null);
		layout = fakeLayout({
			viewport: (el) => (el.classList.contains("cp-cal-unscheduled") ? VIEWPORT : undefined),
			height: (el) => (el.classList.contains("cp-task-row") ? ROW : undefined),
		});
		const initial = { ...initialCalendarState(h.app.queryContext().today), unscheduledOpen: true };
		const draw = async (ui = initial) => {
			render(<CalendarSection host={host} state={h.app.store.state} ctx={h.app.queryContext()} ui={ui} setUi={() => undefined} visible={true} />, root);
			await settle();
		};
		await draw();
		const drawer = root.querySelector<HTMLElement>(".cp-cal-unscheduled")!;
		return { h, root, drawer, initial, draw };
	}

	type Mount = Awaited<ReturnType<typeof mount>>;
	const rows = (m: Mount) => [...m.drawer.querySelectorAll<HTMLElement>(".cp-task-row")];
	const rowOf = (m: Mount, i: number) => m.drawer.querySelector<HTMLElement>(`.cp-task-row[data-task-id="${taskId(i + 1)}"]`);

	describe("#66: the Unscheduled drawer's rows", () => {
		it(`draws only the rows near its viewport above ${VIRTUAL_THRESHOLD} tasks, and further rows as it scrolls`, async () => {
			const m = await mount(400);
			// The header still counts every task.
			expect(m.root.querySelector(".cp-cal-unscheduled-toggle")?.textContent).toContain("400");
			expect(rowOf(m, 0)).not.toBeNull();
			expect(rows(m).length).toBeGreaterThan(0);
			expect(rows(m).length).toBeLessThan(60);
			await layout!.scrollTo(m.drawer, 200 * ROW);
			await settle();
			expect(rowOf(m, 200)).not.toBeNull();
			expect(rowOf(m, 1)).toBeNull();
			expect(rows(m).length).toBeLessThan(60);
		});

		it("#335: another tag in the view menu does not move the drawer to where its rows are then", async () => {
			const m = await mount(600, (i) => ({ tagKeys: i < 300 ? [] : ["x"] }));
			await m.draw({ ...m.initial, filter: { ...m.initial.filter, tagKeys: ["x"] } });
			await layout!.scrollTo(m.drawer, 100 * ROW);
			expect(rowOf(m, 400)).not.toBeNull();
			await m.draw();
			expect(m.drawer.scrollTop).toBe(100 * ROW);
			expect(rowOf(m, 100)).not.toBeNull();
		});

		it(`draws every row at ${VIRTUAL_THRESHOLD} tasks, as before`, async () => {
			const m = await mount(VIRTUAL_THRESHOLD);
			expect(rows(m)).toHaveLength(VIRTUAL_THRESHOLD);
		});

		it("walks the windowed rows with ArrowDown, drawing each one it reaches", async () => {
			const m = await mount(400);
			rowOf(m, 0)!.focus();
			for (let i = 1; i <= 60; i++) {
				await pressFocused("ArrowDown");
				if (focusedIndex() !== i) throw new Error(`ArrowDown ${i}: focus is on ${focusedIndex()}`);
			}
			expect(rows(m).length).toBeLessThan(60);
		});

		it("drags a row drawn after a scroll out of the drawer, by its task", async () => {
			const m = await mount(400);
			await layout!.scrollTo(m.drawer, 200 * ROW);
			await settle();
			const row = rowOf(m, 205)!;
			await dragTo(row, { x: 650, y: 100 }, { x: 300, y: 200 }, false);
			expect(m.root.querySelector(".cp-calendar")!.classList.contains("is-dragging")).toBe(true);
			await pressKey(row, "Escape");
		});
	});
});

describe("#335: a windowed list inside an outer scroller", () => {
	// Two lists of 40 px rows, 4 px apart, each in an inner scroller, one below the other in a 400 px outer scroller.
	// `inner` is the inner scrollers' height; undefined lets them grow, so only the outer one scrolls.

	const ROW = 40;
	const STEP = ROW + 4;
	const COUNT = 500;
	const FULL = COUNT * STEP - 4;

	let layout: FakeLayout | null = null;
	afterEach(() => {
		layout?.restore();
		layout = null;
	});

	async function mount(opts: { inner?: number; outer?: string | null; enabled?: boolean; between?: number } = {}) {
		const now = { inner: opts.inner, enabled: opts.enabled !== false, between: opts.between ?? 0 };
		layout = fakeLayout({
			viewport: (el) => (el.classList.contains("t-outer") ? 400 : el.classList.contains("t-inner") ? now.inner : undefined),
			height: (el) => (el.classList.contains("t-row") ? ROW : el.classList.contains("t-between") ? now.between : undefined),
			gap: (el) => (el.classList.contains("t-box") ? 4 : undefined),
		});
		const root = mountNode(null);
		const list = (name: string) => (
			<div class="t-inner">
				<VirtualRows
					enabled={now.enabled}
					items={lists[name]!}
					keyOf={(k) => k}
					renderItem={(k) => (
						<div key={k} class="t-row" data-k={k} tabIndex={0} />
					)}
					box={{ class: "cp-task-rows t-box", style: "row-gap: 4px" }}
					scroller=".t-inner"
					outerScroller={opts.outer === null ? undefined : (opts.outer ?? ".t-outer")}
					estimate={ROW}
				/>
			</div>
		);
		/** What draws both lists holds their scrollers in place, as TaskList and the matrix do. */
		const Lists = () => {
			const ref = useRef<HTMLDivElement>(null);
			useScrollAnchor([now.enabled], () => [...ref.current!.querySelectorAll<HTMLElement>(".t-inner"), ref.current!]);
			return (
				<div class="t-outer" ref={ref}>
					<div class="t-column">
						{list("a")}
						<div class="t-between" />
						{list("b")}
					</div>
				</div>
			);
		};
		const draw = async () => {
			render(<Lists />, root);
			await settle();
		};
		await draw();
		const outer = root.querySelector<HTMLElement>(".t-outer")!;
		const [first, second] = [...root.querySelectorAll<HTMLElement>(".t-inner")] as [HTMLElement, HTMLElement];
		return { root, outer, first, second, draw, now };
	}
	const lists: Record<string, string[]> = Object.fromEntries(["a", "b"].map((name) => [name, Array.from({ length: COUNT }, (_, i) => `${name}${i}`)]));
	const drawn = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(".t-row")].map((r) => Number(r.dataset.k!.slice(1)));
	/** The two rows that are always drawn, for Tab from outside the list. */
	const ENDS = [0, COUNT - 1];
	const at = (root: HTMLElement, key: string) => root.querySelector<HTMLElement>(`[data-k="${key}"]`);

	it("draws only what the outer scroller shows when the inner one grows to its full height", async () => {
		const m = await mount();
		expect(layout!.contentHeight(m.outer)).toBe(2 * FULL);
		// 400 px of viewport and 600 px of overscan.
		expect(drawn(m.first)).toEqual([...Array.from({ length: Math.ceil(1000 / STEP) }, (_, i) => i), COUNT - 1]);
		// The second list is far below: only its ends are drawn until the outer scroller gets there.
		expect(drawn(m.second)).toEqual(ENDS);
		await layout!.scrollTo(m.outer, FULL + 100 * STEP);
		expect(drawn(m.first)).toEqual(ENDS);
		expect(drawn(m.second).length).toBeLessThan(45);
		expect(at(m.root, "b100")!.getBoundingClientRect().top).toBe(0);
		expect(at(m.root, "b109")!.getBoundingClientRect().top).toBe(9 * STEP);
		// Back up: the end of the first list.
		await layout!.scrollTo(m.outer, FULL - 400);
		expect(drawn(m.first)).toContain(COUNT - 2);
		expect(at(m.root, `a${COUNT - 1}`)!.getBoundingClientRect().bottom).toBe(400);
	});

	it("draws what shows in both when both scroll", async () => {
		const m = await mount({ inner: 3000 });
		expect(drawn(m.first).at(-2)).toBeLessThan(30);
		// The inner list scrolled, the outer one not: rows from 200 on, as many as the outer viewport holds.
		await layout!.scrollTo(m.first, 200 * STEP);
		expect(at(m.root, "a200")!.getBoundingClientRect().top).toBe(0);
		expect(drawn(m.first).length).toBeLessThan(45);
		// The outer one follows by 1,000 px: the rows that far down the inner viewport.
		await layout!.scrollTo(m.outer, 1000);
		expect(drawn(m.first)).toContain(200 + Math.ceil(1000 / STEP));
		expect(drawn(m.first)).toContain(200 + Math.floor(1400 / STEP));
		expect(drawn(m.first).length).toBeLessThan(45);
	});

	it("without the option the inner scroller alone decides, whatever is around it", async () => {
		const m = await mount({ outer: null });
		expect(drawn(m.first)).toHaveLength(COUNT);
		expect(drawn(m.second)).toHaveLength(COUNT);
	});

	it("keeps a focused row outside the outer viewport, and focuses a row that is not drawn", async () => {
		const m = await mount();
		const row = at(m.root, "a3")!;
		row.focus();
		await layout!.scrollTo(m.outer, FULL + 100 * STEP);
		expect(drawn(m.first)).toEqual([0, 3, COUNT - 1]);
		expect(document.activeElement).toBe(row);
		virtualHandle(m.second.querySelector(".t-box"))!.focusIndex(400);
		await settle();
		const target = at(m.root, "b400")!;
		expect(document.activeElement).toBe(target);
		expect(target.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
		expect(target.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
		// The rows around it are drawn too, as after any scroll.
		expect(drawn(m.second)).toContain(395);
		expect(drawn(m.second)).toContain(405);
	});

	it("follows a resize of either scroller", async () => {
		const sizes = fakeResizeObserver();
		const m = await mount({ inner: 300 });
		await layout!.scrollTo(m.first, 100 * STEP);
		expect(drawn(m.first)).toContain(100);
		// The inner scrollers grow to their full height: only the outer one scrolls from now on.
		m.now.inner = undefined;
		sizes.resize(m.first);
		await settle();
		expect(at(m.root, "a0")!.getBoundingClientRect().top).toBe(0);
		expect(drawn(m.first).length).toBeLessThan(45);
		// And back.
		await layout!.scrollTo(m.outer, 0);
		m.now.inner = 300;
		await layout!.scrollTo(m.first, 0);
		for (const el of [m.outer, m.first, m.second]) sizes.resize(el);
		await settle();
		expect(drawn(m.first)).toContain(1);
		expect(drawn(m.second)).toContain(1);
		expect(at(m.root, "b0")!.getBoundingClientRect().top).toBe(300);
		// Unmounted: nothing is watched any more.
		render(null, m.root);
		expect(sizes.watched()).toEqual([]);
	});

	it("draws its rows when what is above it shrinks and brings it into view without a scroll", async () => {
		const sizes = fakeResizeObserver();
		const m = await mount({ inner: 300, between: 3000 });
		expect(drawn(m.second)).toEqual(ENDS);
		m.now.between = 0;
		sizes.resize(m.root.querySelector(".t-column")!);
		await settle();
		expect(drawn(m.second)).toContain(1);
	});

	it("a scroll reads the outer scroller's place once per list, before anything is redrawn", async () => {
		const m = await mount();
		const rects = vi.spyOn(m.outer, "getBoundingClientRect");
		m.outer.scrollTop = 40;
		m.outer.dispatchEvent(new Event("scroll"));
		await settle();
		// Two lists, 40 px: nothing goes stale, so there is no redraw and no second read.
		expect(rects).toHaveBeenCalledTimes(2);
	});

	it("turning windowing on or off keeps the rows in view where they are", async () => {
		for (const inner of [undefined, 400]) {
			const m = await mount({ inner, enabled: false });
			const scroller = inner === undefined ? m.outer : m.first;
			await layout!.scrollTo(scroller, 300 * STEP + 10);
			const top = () => at(m.root, "a305")!.getBoundingClientRect().top;
			const before = top();
			m.now.enabled = true;
			await m.draw();
			expect(drawn(m.first).length).toBeLessThan(45);
			expect(top()).toBe(before);
			m.now.enabled = false;
			await m.draw();
			expect(drawn(m.first)).toHaveLength(COUNT);
			expect(top()).toBe(before);
			layout!.restore();
		}
	});

	it("turning windowing off puts the first visible row back when rows never drawn were taller than counted", async () => {
		// Every row from 100 to 199 is 60 px, but only rows of 40 px were measured.
		for (const inner of [undefined, 400]) {
			const m = await mount({ inner });
			layout!.restore();
			const now = m.now;
			layout = fakeLayout({
				viewport: (el) => (el.classList.contains("t-outer") ? 400 : el.classList.contains("t-inner") ? now.inner : undefined),
				height: (el) => (el.classList.contains("t-row") ? (/^a1\d\d$/.test(el.dataset.k!) ? 60 : ROW) : undefined),
				gap: (el) => (el.classList.contains("t-box") ? 4 : undefined),
			});
			await layout.scrollTo(inner === undefined ? m.outer : m.first, 300 * STEP);
			const before = at(m.root, "a302")!.getBoundingClientRect().top;
			now.enabled = false;
			await m.draw();
			expect(at(m.root, "a302")!.getBoundingClientRect().top).toBe(before);
			layout.restore();
		}
	});
});
