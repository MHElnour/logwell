// Places an anchored popover (the add bar's date popover and more menu, the popovers of the task details) and fits it
// into the space it really has. The owner for every anchored plugin popover: never position one yourself.
//
// Where the Popover API exists, the popover goes to the browser's top layer without moving in the DOM
// (`popover="manual"` + `showPopover()`), so no modal, scroller or details pane can clip it, while its
// ancestry stays: Escape handling, the press-outside check, the `.cp-root .cp-pop` selectors
// and the `--cp-*` tokens all keep working. It is then placed with `position: fixed` from its anchor's (the
// parent element's) box in window coordinates: under it, right-aligned to it, kept 8 px inside the window. Only the
// window and Obsidian's status bar limit it. One that is to stay in its surface is left-aligned to its anchor where
// right-aligned it would hang out of the surface's left side. One that opens from the start of its anchor is
// left-aligned to it, and moves left as far as the page it is on (its main column) asks, never past the page's left
// side; the window's margins still hold. It gets a max height from the space below the anchor and
// flips above it when that is clearly roomier. Its body scrolls; the Clear / OK footer stays visible.
// A popover that may cover its anchor (those of the task details) and fits neither under nor above it is laid over it
// instead: moved up from its place under it only as far as it must, so that it scrolls only in a window that is too short.
// Any other keeps the side it opened on while that is the roomier one, also when what it holds gets shorter.
// Without the Popover API it stays where the stylesheet puts it (under the anchor, inside its container),
// so every clipping container around the anchor limits it too.

import { useLayoutEffect } from "preact/hooks";
import { clamp } from "../domain/text";

/** The space between a popover and its anchor, unless its owner asks for another. */
const POP_GAP = 8;
const POP_MARGIN = 12;
const POP_MIN_HEIGHT = 160;
/** The space kept between a popover and the left and right edges of the window. */
const POP_EDGE = 8;
/** What a popover can be asked to stay inside, the nearest one: the details pane, the date popover, else the plugin's own container. */
const SURFACES = ".cp-details-pane, .cp-date-pop, .cp-root";
/** The main column of a page, which a popover that opens from the start of its anchor stays inside. */
const PAGE = ".cp-main";

/** Where a popover stands when it is not simply right-aligned to its anchor. */
export type PopAlign = "in-surface" | "from-start";

interface FitInput {
	/** The anchor's box, in the same coordinates as the limits. */
	anchorTop: number;
	anchorBottom: number;
	/** The visible region the popover may use. */
	limitTop: number;
	limitBottom: number;
	/** The popover's height when it is not constrained by the available space. */
	natural: number;
	gap: number;
	/** Whether it may cover its anchor when it fits neither under nor above it. */
	canCover?: boolean;
	/** Whether it is above the anchor now and stays there, although it would fit under it again. */
	staysAbove?: boolean;
}

interface Fit {
	above: boolean;
	maxHeight: number;
	/** How far it is moved up from its place under the anchor, over the anchor; 0 when it does not cover it. */
	lift: number;
}

export function fitPopover(i: FitInput): Fit {
	const below = i.limitBottom - i.anchorBottom - i.gap - POP_MARGIN;
	const above = i.anchorTop - i.limitTop - i.gap - POP_MARGIN;
	const heightIn = (space: number) => Math.max(POP_MIN_HEIGHT, Math.floor(space));
	if (i.canCover === true && i.natural > Math.max(below, above)) {
		const top = Math.max(i.limitTop + POP_MARGIN, i.limitBottom - POP_MARGIN - i.natural);
		return { above: false, maxHeight: heightIn(i.limitBottom - i.limitTop - 2 * POP_MARGIN), lift: i.anchorBottom + i.gap - top };
	}
	const flip = above > below && (i.natural > below || i.staysAbove === true);
	return { above: flip, maxHeight: heightIn(flip ? above : below), lift: 0 };
}

/**
 * The popover's left edge: right-aligned to the anchor, or left-aligned to it where `within` is given and right-aligned
 * would start left of the surface. With `fromStart` it is left-aligned to the anchor, moved left where it would pass the
 * page's right side, and never past the page's left side. Always kept inside the window's 8 px margins.
 */
export function alignPopover(i: {
	anchorRight: number;
	width: number;
	viewportWidth: number;
	within?: { surfaceLeft: number; anchorLeft: number };
	fromStart?: { anchorLeft: number; pageLeft: number; pageRight: number };
}): number {
	const rightAligned = i.anchorRight - i.width;
	let left = i.within !== undefined && rightAligned < i.within.surfaceLeft ? i.within.anchorLeft : rightAligned;
	if (i.fromStart !== undefined) left = clamp(i.fromStart.anchorLeft, i.fromStart.pageLeft, i.fromStart.pageRight - i.width);
	return clamp(left, POP_EDGE, i.viewportWidth - POP_EDGE - i.width);
}

interface Limits {
	limitTop: number;
	limitBottom: number;
}

/** The region of the window the popover can use: the whole window above Obsidian's status bar. */
function windowLimits(doc: Document): Limits {
	let limitBottom = doc.defaultView?.innerHeight ?? Number.POSITIVE_INFINITY;
	// The status bar floats over the bottom of the window.
	const status = doc.querySelector(".status-bar");
	if (status !== null) {
		const top = status.getBoundingClientRect().top;
		if (top > 0 && top < limitBottom) limitBottom = top;
	}
	return { limitTop: 0, limitBottom };
}

const CLIPPING = new Set(["auto", "scroll", "hidden", "clip"]);

/** The boxes of the containers that clip the anchor (a modal, a scroller), nearest first; each is measured when it is asked for. */
function* clippingBoxes(anchor: HTMLElement): Generator<DOMRect, undefined> {
	const view = anchor.ownerDocument.defaultView;
	for (let el = anchor.parentElement; el !== null; el = el.parentElement) {
		const overflow = view?.getComputedStyle(el).overflowY ?? "";
		if (!CLIPPING.has(overflow)) continue;
		const r = el.getBoundingClientRect();
		// An ancestor without layout (zero height) clips nothing we can measure.
		if (r.height === 0) continue;
		yield r;
	}
}

/** An in-place popover (no top layer) is also cut off by every clipping container around its anchor. */
function inPlaceLimits(anchor: HTMLElement): Limits {
	const limits = windowLimits(anchor.ownerDocument);
	for (const r of clippingBoxes(anchor)) {
		limits.limitTop = Math.max(limits.limitTop, r.top);
		limits.limitBottom = Math.min(limits.limitBottom, r.bottom);
	}
	return limits;
}

/** Measures and applies the fit to a popover element inside its anchor. */
function applyPopoverFit(pop: HTMLElement, gap: number, canCover: boolean, align?: PopAlign): void {
	const anchor = pop.parentElement;
	if (anchor === null) return;
	const layered = pop.hasAttribute("popover");
	// Resetting the max height can clamp the scrolling body; its position is put back afterwards.
	const body = pop.querySelector<HTMLElement>(".cp-pop-body");
	const scrollTop = body?.scrollTop ?? 0;
	const a = anchor.getBoundingClientRect();
	// For a popover as wide as its anchor (the stylesheet decides); set first, as the width settles the height.
	pop.style.setProperty("--cp-pop-anchor-w", `${a.width}px`);
	// Measure the unconstrained size and the default placement.
	pop.style.removeProperty("--cp-pop-max");
	const wasAbove = pop.classList.contains("is-above");
	pop.classList.remove("is-above");
	const box = pop.getBoundingClientRect();
	if (box.height === 0 && a.height === 0) return; // no layout (not rendered)
	const doc = pop.ownerDocument;
	const limits = layered ? windowLimits(doc) : inPlaceLimits(anchor);
	const fit = fitPopover({ anchorTop: a.top, anchorBottom: a.bottom, ...limits, natural: box.height, gap, canCover, staysAbove: wasAbove && !canCover });
	/** From the anchor to the popover; negative when it covers the anchor. */
	const distance = gap - fit.lift;
	pop.style.setProperty("--cp-pop-gap", `${distance}px`);
	pop.style.setProperty("--cp-pop-max", `${fit.maxHeight}px`);
	pop.classList.toggle("is-above", fit.above);
	if (body !== null && body.scrollTop !== scrollTop) body.scrollTop = scrollTop;
	// In the top layer the popover is placed in window coordinates (see the stylesheet's `.cp-pop[popover]`).
	if (!layered) return;
	const view = doc.defaultView;
	const viewportWidth = view?.innerWidth ?? a.right;
	const surface = align === "in-surface" ? anchor.closest(SURFACES) : null;
	const within = surface === null ? undefined : { surfaceLeft: surface.getBoundingClientRect().left, anchorLeft: a.left };
	let fromStart: { anchorLeft: number; pageLeft: number; pageRight: number } | undefined;
	if (align === "from-start") {
		const page = anchor.closest(PAGE)?.getBoundingClientRect();
		fromStart = { anchorLeft: a.left, pageLeft: page?.left ?? 0, pageRight: page?.right ?? viewportWidth };
	}
	const left = alignPopover({ anchorRight: a.right, width: box.width, viewportWidth, within, fromStart });
	pop.style.setProperty("--cp-pop-left", `${left}px`);
	pop.style.setProperty("--cp-pop-top", `${a.bottom + distance}px`);
	pop.style.setProperty("--cp-pop-bottom", `${(view?.innerHeight ?? a.top) - a.top + distance}px`);
}

/**
 * Attaches a popover to its anchor for as long as it is open: puts it in the top layer when the
 * Popover API exists, and fits it again when its own size changes, its window is resized or a scroll in
 * its document moves the anchor. When a scroll takes the anchor out of the window or out of the visible box of its
 * nearest clipping container (under a view's header, say), or when it is hidden with its section or its tab,
 * `onAnchorGone` is called (the caller closes the popover). Returns the detach function, which removes the listeners and hides it.
 * Only the element's own document and window are used, so pop-out windows work.
 */
function attachPopover(pop: HTMLElement, onAnchorGone: () => void, gap: number, canCover: boolean, align?: PopAlign): () => void {
	const doc = pop.ownerDocument;
	const view = doc.defaultView;
	let layered = false;
	if (typeof pop.showPopover === "function") {
		pop.setAttribute("popover", "manual");
		try {
			pop.showPopover();
			layered = true;
		} catch {
			// Not connected, or an engine that refuses it: the popover stays in place.
			pop.removeAttribute("popover");
		}
	}
	// Where the anchor was at the last fit: a scroll that did not move it needs no work.
	const placeOf = (r: DOMRect) => `${r.top},${r.bottom},${r.right}`;
	let placed = pop.parentElement === null ? "" : placeOf(pop.parentElement.getBoundingClientRect());
	const onResize = () => applyPopoverFit(pop, gap, canCover, align);
	const onScroll = (e: Event) => {
		// The popover's own body scrolling does not move it.
		if (pop.contains(e.target as Node)) return;
		const anchor = pop.parentElement;
		if (anchor === null) return;
		const a = anchor.getBoundingClientRect();
		const place = placeOf(a);
		if (place === placed) return;
		placed = place;
		const height = view?.innerHeight ?? Number.POSITIVE_INFINITY;
		const scroller = clippingBoxes(anchor).next().value;
		const outOfScroller = scroller !== undefined && (a.bottom <= scroller.top || a.top >= scroller.bottom);
		if (a.bottom < 0 || a.top > height || outOfScroller) {
			onAnchorGone();
			return;
		}
		applyPopoverFit(pop, gap, canCover, align);
	};
	view?.addEventListener("resize", onResize);
	doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
	// Content with a state of its own (the repeat editor) changes the height without a render of the popover.
	const onOwnSize = () => {
		const { width, height } = pop.getBoundingClientRect();
		// Hidden with what it stands in. It would come back without the focus, which the browser took from it.
		if (width === 0 && height === 0) onAnchorGone();
		else onResize();
	};
	const sizes = typeof view?.ResizeObserver === "function" ? new view.ResizeObserver(onOwnSize) : null;
	sizes?.observe(pop);
	return () => {
		sizes?.disconnect();
		view?.removeEventListener("resize", onResize);
		doc.removeEventListener("scroll", onScroll, { capture: true });
		if (!layered) return;
		try {
			pop.hidePopover();
		} catch {
			// Already hidden: removing the element from the document hides it.
		}
	};
}

/**
 * `attachPopover` for a component: attached while `ref` is mounted, and fitted after every render, because a tab or an
 * edit row changes the height. Fitting only touches the element's style, so it cannot cause another render. With
 * `canCover` it is laid over its anchor when it fits neither under nor above it. With `align` "in-surface" it does not
 * hang out of the left side of the surface its anchor is in; with "from-start" it opens under the start of its anchor
 * and stays inside the page's main column.
 */
export function usePopoverFit(ref: { current: HTMLElement | null }, onAnchorGone: () => void, gap: number = POP_GAP, canCover = false, align?: PopAlign): void {
	// Declared first: on open the popover must be in the top layer before it is measured.
	useLayoutEffect(() => {
		const el = ref.current;
		if (el === null) return;
		return attachPopover(el, onAnchorGone, gap, canCover, align);
	}, []);
	useLayoutEffect(() => {
		if (ref.current !== null) applyPopoverFit(ref.current, gap, canCover, align);
	});
}
