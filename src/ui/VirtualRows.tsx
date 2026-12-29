import type { ComponentChildren } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type IndexRange, OVERSCAN_PX, ROW_BOXES, type VirtualHandle, covers, itemOffsets, rangeIn, registerVirtual, renderIndices, virtualHandle, windowPlan } from "./virtual";

// One listbox of task rows, or one board column's
// cards. Disabled, it renders `items.map(renderItem)` inside the listbox element, exactly as the plain markup did.
// Enabled, it draws only the items in or near the scroller's viewport and keeps every drawn item at its true offset
// with spacers, so the list looks and scrolls the same. Heights are measured after each render (a row is one or two
// lines; a card varies); an item never measured counts as the average of those that were.
//
// Pinned items stay drawn wherever they are: the one holding focus (so focus, and keys, survive scrolling it out of
// view), a dragged row (the pointer capture lives on it), one the keyboard is moving to, and the first and last item:
// Tab from a control outside the listbox is the browser's, and it can only reach what is drawn. Preact never moves a
// kept keyed child while the order of the kept ones is unchanged, so a pinned row keeps its element, its focus and
// its pointer capture while the window slides past it.

interface VirtualRowsProps<T> {
	/** Window the items; false renders every item, as plain markup would. */
	enabled: boolean;
	items: readonly T[];
	keyOf: (item: T) => string;
	/** Renders one item as exactly one keyed element (a TaskRow, a BoardCard). */
	renderItem: (item: T, index: number) => ComponentChildren;
	/** The listbox element's attributes, applied in this order (class, role, aria-labelledby). */
	box: Record<string, string>;
	/** The scrolling ancestor, found with `closest()`. */
	scroller: string;
	/**
	 * An ancestor of `scroller` that can scroll too (`closest()` selector), where a layout lets `scroller` grow to its
	 * full height instead of scrolling. The viewport is then what shows in both.
	 */
	outerScroller?: string;
	/** The height of an item before any item was measured, in px. */
	estimate: number;
	/** Keys always drawn: a dragged row, a card the keyboard moved here. */
	pinned?: readonly (string | null | undefined)[];
	/** Where another listbox comes right before or after this one. Default: nowhere, so both ends stay drawn. */
	joined?: Joined;
}

/**
 * The sides of a listbox where Tab goes on into another listbox, with no control in between. There
 * `onWindowedListKeyDown` draws the row the key goes to, so the end on that side need not stay drawn: a list of
 * hundreds of short groups would draw hundreds of rows.
 */
export interface Joined {
	before: boolean;
	after: boolean;
}

interface View {
	/** The scroller's viewport, in px from the listbox's top; `bottom` is above `top` when `scroller` is outside the outer one. */
	top: number;
	bottom: number;
}

interface Layout {
	keys: string[];
	offsets: Float64Array;
	gap: number;
	index: Map<string, number> | null;
}

const NO_RANGE: IndexRange = { start: 0, end: 0 };

const isSpacer = (el: Element) => el.classList.contains("cp-virtual-spacer");

/** What scrolls a listbox: its scroller and, when it has one, the outer scroller around that. */
interface Scrollers {
	inner: HTMLElement;
	outer: HTMLElement | null;
}

function scrollersOf(box: HTMLElement | null, props: { scroller: string; outerScroller?: string }): Scrollers | null {
	const inner = box?.closest<HTMLElement>(props.scroller) ?? null;
	if (inner === null) return null;
	return { inner, outer: props.outerScroller === undefined ? null : (inner.parentElement?.closest<HTMLElement>(props.outerScroller) ?? null) };
}

/** The viewport of the scrollers relative to `box`, or null while a scroller is hidden (a section not shown). */
function readView(box: HTMLElement, { inner, outer }: Scrollers): View | null {
	const height = inner.clientHeight;
	if (height <= 0) return null;
	const boxTop = box.getBoundingClientRect().top;
	const top = inner.getBoundingClientRect().top + inner.clientTop - boxTop;
	const view = { top, bottom: top + height };
	if (outer === null) return view;
	const outerHeight = outer.clientHeight;
	if (outerHeight <= 0) return null;
	const outerTop = outer.getBoundingClientRect().top + outer.clientTop - boxTop;
	return { top: Math.max(view.top, outerTop), bottom: Math.min(view.bottom, outerTop + outerHeight) };
}

function readGap(box: HTMLElement): number {
	const gap = parseFloat(box.ownerDocument.defaultView?.getComputedStyle(box).rowGap ?? "");
	return Number.isFinite(gap) ? gap : 0;
}

function indexMap(layout: Layout): Map<string, number> {
	if (layout.index === null) layout.index = new Map(layout.keys.map((k, i) => [k, i]));
	return layout.index;
}

/** The drawn rows and cards of a scroller, and with them the headings and buttons of the groups. */
const ROWS = `${ROW_BOXES} > :not(.cp-virtual-spacer)`;
const HEADINGS = ".cp-task-group > :not(.cp-task-rows)";
const LANDMARKS = `${HEADINGS}, ${ROWS}`;

/** Something that shows in a scroller: where its top sits below the scroller's, and what is right before and after it. */
interface Landmark {
	el: Element;
	top: number;
	before: Element | null;
	after: Element | null;
}

/** A scroller and what shows in it, from the top. */
interface ScrollAnchor {
	scroller: HTMLElement;
	shown: Landmark[];
}

/** Still where it was among the others: one of its neighbours is the same. A row that was moved by itself has two new ones. */
const keptItsPlace = ({ el, before, after }: Landmark) => el.previousElementSibling === before || el.nextElementSibling === after;

/** The most the browser's own scroll anchoring leaves between where something was and where it puts it, in px. */
const BROWSER_ANCHOR_PX = 4;

/**
 * How far what a scroller shows still is from its place, at the position it was last set to: a browser rounds that to
 * the pixels of the screen. The next change makes up for it, or a part of a pixel for each would add up.
 */
const owed = new WeakMap<HTMLElement, { at: number; px: number }>();

/** What showed when a change began, while `useScrollAnchor` holds the view by it. */
const holding = new WeakSet<Element>();

function readAnchor(scroller: HTMLElement): ScrollAnchor | null {
	// At its top a scroller stays there, so that what comes in first shows; a browser's own scroll anchoring does the same.
	if (scroller.scrollTop <= 0) return null;
	const view = scroller.getBoundingClientRect();
	// The lists start in view: what is above them (a search field, the add bar) still shows, and stays where it is.
	const start = scroller.querySelector(`${HEADINGS}, ${ROW_BOXES} > *`);
	if (start === null || start.getBoundingClientRect().top >= view.top) return null;
	const debt = owed.get(scroller);
	const zero = view.top + (debt?.at === scroller.scrollTop ? debt.px : 0);
	const shown: ScrollAnchor["shown"] = [];
	for (const el of scroller.querySelectorAll(LANDMARKS)) {
		const r = el.getBoundingClientRect();
		if (r.bottom > view.top && r.top < view.bottom) shown.push({ el, top: r.top - zero, before: el.previousElementSibling, after: el.nextElementSibling });
	}
	return { scroller, shown };
}

/**
 * Keeps what a scrolled view shows where it is when the rows above it change: tasks arrive or leave there, or windowing
 * turns on or off (a row that was never drawn counts as the average height, and takes its real one when every row is
 * drawn). Called by the component that draws every listbox of the `scrollers` (an inner one before the one around it),
 * so that the places are read while the page still shows the last render, before the first listbox changes, and put
 * back once, after the last one did. `state` changes with the rows and with what is windowed. `view` names what the
 * user chose to see, as in `useRowFocus`: with another view, sort or search the scroll position stays instead, since a
 * row that is in both can be anywhere in the new one. The browser's own scroll anchoring does this only where the rows
 * that show stay in the page, and not every browser has it; after this it finds nothing left to correct.
 */
export function useScrollAnchor(state: readonly unknown[], scrollers: () => Iterable<HTMLElement>, view = ""): void {
	const last = useRef({ state, view });
	const anchors = useRef<ScrollAnchor[]>([]);
	const { state: before, view: lastView } = last.current;
	last.current = { state, view };
	if (lastView === view && (before.length !== state.length || before.some((s, i) => s !== state[i]))) {
		anchors.current = [...scrollers()].map(readAnchor).filter((a) => a !== null);
		for (const { shown } of anchors.current) for (const { el } of shown) holding.add(el);
	}
	useLayoutEffect(() => {
		for (const { scroller, shown } of anchors.current) {
			for (const { el } of shown) holding.delete(el);
			// The first one that is still there and in its place: the card at the top may be the one that left or was moved.
			const anchor = shown.find((s) => scroller.contains(s.el) && keptItsPlace(s));
			if (anchor === undefined) continue;
			let set = scroller.scrollTop;
			const putBack = (): boolean => {
				if (!scroller.contains(anchor.el)) return false;
				const from = scroller.scrollTop;
				const moved = anchor.el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.top;
				// Scrolled by something else since, such as the focus that went to a moved card. That one counts. The browser's
				// own scroll anchoring is not that: it leaves this in place, give or take what it rounds off.
				if (from !== set && Math.abs(moved) > BROWSER_ANCHOR_PX) return false;
				if (moved !== 0) scroller.scrollTop = from + moved;
				// Read back: a browser rounds it, and stops it at the end.
				set = scroller.scrollTop;
				const px = moved - (set - from);
				owed.set(scroller, { at: set, px: Math.abs(px) < 1 ? px : 0 });
				return set !== from;
			};
			const moved = putBack();
			for (const box of scroller.querySelectorAll(ROW_BOXES)) virtualHandle(box)?.follow(putBack, moved);
		}
		anchors.current = [];
	});
}

export function VirtualRows<T>(props: VirtualRowsProps<T>) {
	const { enabled, items } = props;
	const boxRef = useRef<HTMLDivElement>(null);
	const [view, setView] = useState<View | null>(null);
	// Bumped when a measured height or the gap changes: the offsets are computed again.
	const [version, setVersion] = useState(0);
	// Bumped to draw an item the keyboard is moving to.
	const [, setTick] = useState(0);
	const sizes = useRef(new Map<string, number>());
	/**
	 * What an item never drawn counts as. It is the average of the measured ones, taken again only while the start of the
	 * listbox shows: above a scrolled view, one row that grows would move everything by a bit for each item not drawn.
	 */
	const average = useRef<number | null>(null);
	const gap = useRef(0);
	const pending = useRef<{ key: string; pick?: (item: HTMLElement) => HTMLElement | null; options?: FocusOptions } | null>(null);
	const following = useRef<(() => void) | null>(null);
	/** The last render asked for another one, which can draw and measure more items. */
	const settling = useRef(false);
	/** What the last render drew: the item indexes and keys in DOM order, and the range around the viewport. */
	const drawn = useRef<{ indexes: number[]; keys: string[]; range: IndexRange }>({ indexes: [], keys: [], range: NO_RANGE });
	const keyOfRef = useRef(props.keyOf);
	keyOfRef.current = props.keyOf;
	const wasEnabled = useRef(false);
	/** The last render read the viewport itself (entryView): the effect stores it, replacing an older `view`. */
	const entered = useRef(false);

	// Turning windowing on (a column or list crossing the threshold): the plain items of the last render are still in
	// the DOM. Measure them and the gap before the first windowed layout, so it puts every item where it was (an
	// estimate there moves the content under a scrolled viewport), and read the viewport to draw the right rows at once.
	let entryView: View | null = null;
	if (enabled && !wasEnabled.current && boxRef.current !== null) {
		const box = boxRef.current;
		gap.current = readGap(box);
		const { keys } = drawn.current;
		let k = 0;
		for (const child of box.children) {
			const key = keys[k++];
			if (key === undefined) break;
			const h = child.getBoundingClientRect().height;
			if (h > 0) sizes.current.set(key, h);
		}
		const scrollers = scrollersOf(box, props);
		entryView = scrollers === null ? null : readView(box, scrollers);
	}
	wasEnabled.current = enabled;
	entered.current = entryView !== null;

	const layout = useMemo<Layout | null>(() => {
		if (!enabled) {
			average.current = null;
			return null;
		}
		const keys = items.map((item) => keyOfRef.current(item));
		const known = sizes.current;
		const from = entryView ?? view;
		if (average.current === null || from === null || from.top <= 0) {
			let sum = 0;
			for (const size of known.values()) sum += size;
			average.current = known.size > 0 ? sum / known.size : null;
		}
		const estimate = average.current ?? props.estimate;
		return { keys, offsets: itemOffsets(keys.length, (i) => known.get(keys[i]!) ?? estimate, gap.current), gap: gap.current, index: null };
	}, [enabled, items, version]);
	const layoutRef = useRef(layout);
	// The items changed: the drawn ones that `useScrollAnchor` holds the view by stay drawn for this render, wherever they
	// are now, so it can put the scroller back to them before the page shows. A listbox drawn before this one can have
	// changed already, so where the viewport is cannot tell which these are.
	const shownBefore: string[] = [];
	const lastItems = useRef(items);
	if (lastItems.current !== items) {
		lastItems.current = items;
		let k = 0;
		for (const child of boxRef.current?.children ?? []) {
			if (isSpacer(child)) continue;
			const key = drawn.current.keys[k++];
			if (key !== undefined && holding.has(child)) shownBefore.push(key);
		}
	}
	layoutRef.current = layout;

	/** The drawn element of an item, or null. */
	const elementAt = (index: number): HTMLElement | null => {
		const box = boxRef.current;
		const k = drawn.current.indexes.indexOf(index);
		if (box === null || k < 0) return null;
		let n = 0;
		for (const child of box.children) {
			if (isSpacer(child)) continue;
			if (n++ === k) return child as HTMLElement;
		}
		return null;
	};
	/** The position, among the drawn items, of the drawn item that holds `el`, or -1. */
	const drawnPosition = (el: Element | null): number => {
		const box = boxRef.current;
		if (box === null || el === null || !box.contains(el) || el === box) return -1;
		let child: Element = el;
		while (child.parentElement !== box) child = child.parentElement!;
		if (isSpacer(child)) return -1;
		let n = 0;
		for (const c of box.children) {
			if (c === child) return n;
			if (!isSpacer(c)) n++;
		}
		return -1;
	};
	/**
	 * True when the viewport `next` needs a redraw: the drawn range misses an item within half the overscan of it,
	 * or holds one beyond twice the overscan (the viewport left this listbox; its rows can go).
	 */
	const stale = (next: View): boolean => {
		const l = layoutRef.current;
		if (l === null) return false;
		const { range } = drawn.current;
		const near = rangeIn(l.offsets, next.top - OVERSCAN_PX / 2, next.bottom + OVERSCAN_PX / 2);
		const far = rangeIn(l.offsets, next.top - 2 * OVERSCAN_PX, next.bottom + 2 * OVERSCAN_PX);
		return !covers(range, near) || !covers(far, range);
	};

	// Scroll and resize: draw again once the viewport nears the drawn edge. The handle lets the drag and keyboard
	// code reach the items that are not drawn.
	useLayoutEffect(() => {
		const box = boxRef.current;
		const scrollers = scrollersOf(box, props);
		if (!enabled || box === null || scrollers === null) return;
		const { inner, outer } = scrollers;
		const check = () => {
			const next = readView(box, scrollers);
			if (next !== null && stale(next)) setView(next);
		};
		const win = box.ownerDocument.defaultView;
		inner.addEventListener("scroll", check, { passive: true });
		outer?.addEventListener("scroll", check, { passive: true });
		const ro = win !== null && typeof win.ResizeObserver === "function" ? new win.ResizeObserver(check) : null;
		ro?.observe(inner);
		// What is above the listbox can move it without a scroll or a render of its own, such as filters that open there.
		for (const el of inner.children) if (!el.contains(box)) ro?.observe(el);
		// Up to the outer scroller, also what lies in between: a list beside this one that grows moves this one there
		// without a scroll.
		if (outer !== null) for (let el = inner.parentElement; el !== null; el = el === outer ? null : el.parentElement) ro?.observe(el);
		const handle: VirtualHandle = {
			get count() {
				return layoutRef.current?.keys.length ?? 0;
			},
			get keys() {
				return layoutRef.current?.keys ?? [];
			},
			indexOfKey: (key) => {
				const l = layoutRef.current;
				return l === null ? -1 : (indexMap(l).get(key) ?? -1);
			},
			elementAt,
			indexOfElement: (el) => {
				const k = drawnPosition(el);
				return k < 0 ? -1 : (drawn.current.indexes[k] ?? -1);
			},
			focusIndex: (index, pick, options) => {
				const key = layoutRef.current?.keys[index];
				if (key === undefined) return;
				const el = elementAt(index);
				if (el !== null) {
					(pick?.(el) ?? el).focus(options);
					return;
				}
				pending.current = { key, pick, options };
				setTick((t) => t + 1);
			},
			follow: (putBack, moved) => {
				const next = moved ? readView(box, scrollers) : null;
				if (next === null && !settling.current) return;
				following.current = putBack;
				if (next !== null) setView(next);
			},
			get pendingKey() {
				return pending.current?.key ?? null;
			},
			geometry: () => {
				const l = layoutRef.current;
				const b = box.getBoundingClientRect();
				return {
					rectOf: (key) => {
						const i = l === null ? undefined : indexMap(l).get(key);
						if (l === null || i === undefined) return null;
						const top = b.top + l.offsets[i]!;
						return { top, bottom: b.top + l.offsets[i + 1]! - l.gap, left: b.left, width: b.width };
					},
				};
			},
		};
		const unregister = registerVirtual(box, handle);
		return () => {
			inner.removeEventListener("scroll", check);
			outer?.removeEventListener("scroll", check);
			ro?.disconnect();
			unregister();
		};
	}, [enabled]);

	// After every render: measure what was drawn, follow the viewport, and focus an item the keyboard asked for.
	useLayoutEffect(() => {
		const box = boxRef.current;
		const l = layoutRef.current;
		const scrollers = scrollersOf(box, props);
		if (!enabled || box === null || l === null || scrollers === null) return;
		// Nothing in a hidden section has a size, but asking for one makes the browser lay out the whole page at once. The
		// list is drawn again, and measured here, when the section is shown.
		if (box.closest("[hidden]") !== null) {
			pending.current = null;
			following.current = null;
			settling.current = false;
			return;
		}
		let changed = false;
		const g = readGap(box);
		if (Math.abs(g - gap.current) > 0.01) {
			gap.current = g;
			changed = true;
		}
		const known = sizes.current;
		const { keys, indexes } = drawn.current;
		let k = 0;
		for (const child of box.children) {
			if (isSpacer(child)) continue;
			const key = keys[k];
			const i = indexes[k++];
			if (key === undefined || i === undefined) break;
			// Zero: no layout (a hidden section); keep what was measured before.
			const h = child.getBoundingClientRect().height;
			if (h <= 0) continue;
			const used = l.offsets[i + 1]! - l.offsets[i]! - l.gap;
			if (!known.has(key) || Math.abs(known.get(key)! - h) > 0.5) known.set(key, h);
			if (Math.abs(used - h) > 0.5) changed = true;
		}
		const p = pending.current;
		if (p !== null) {
			const index = indexMap(l).get(p.key);
			const el = index === undefined ? null : elementAt(index);
			if (index === undefined || el !== null) pending.current = null;
			if (el !== null) (p.pick?.(el) ?? el).focus(p.options);
		}
		following.current?.();
		const next = readView(box, scrollers);
		const redraw = next !== null && (changed || view === null || entered.current || stale(next));
		if (changed) setVersion((v) => v + 1);
		if (redraw) setView(next);
		settling.current = changed || redraw;
		if (!settling.current) following.current = null;
	});

	if (!enabled || layout === null) {
		// Every item is drawn: recorded, so the render that turns windowing on can tell which row holds focus.
		const keys = items.map((item) => props.keyOf(item));
		drawn.current = { indexes: keys.map((_, i) => i), keys, range: { start: 0, end: keys.length } };
		return (
			<div {...props.box} ref={boxRef}>
				{items.map(props.renderItem)}
			</div>
		);
	}

	const shown = entryView ?? view;
	const range = shown === null ? NO_RANGE : rangeIn(layout.offsets, shown.top - OVERSCAN_PX, shown.bottom + OVERSCAN_PX);
	const pins: number[] = [];
	const pin = (key: string | null | undefined) => {
		if (key == null) return;
		const i = indexMap(layout).get(key);
		if (i !== undefined) pins.push(i);
	};
	if (props.joined?.before !== true) pins.push(0);
	if (props.joined?.after !== true) pins.push(layout.keys.length - 1);
	for (const key of props.pinned ?? []) pin(key);
	pin(pending.current?.key);
	// The item holding focus, read from the DOM of the last render (it is not committed again yet).
	const box = boxRef.current;
	const position = drawnPosition(box?.ownerDocument.activeElement ?? null);
	if (position >= 0) pin(drawn.current.keys[position]);
	for (const key of shownBefore) pin(key);
	const indexes = renderIndices(range, pins, layout.keys.length);
	drawn.current = { indexes, keys: indexes.map((i) => layout.keys[i]!), range };
	return (
		<div {...props.box} ref={boxRef}>
			{windowPlan(layout.offsets, layout.gap, indexes).map((part) =>
				part.kind === "item" ? (
					props.renderItem(items[part.index]!, part.index)
				) : (
					<div key={`\u0000${part.after}`} class="cp-virtual-spacer" aria-hidden="true" style={{ "--cp-virtual-h": `${part.height}px` }} />
				),
			)}
		</div>
	);
}
