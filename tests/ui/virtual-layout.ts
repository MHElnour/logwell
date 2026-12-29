import { settle } from "./app-helpers";

// A tiny block layout for happy-dom, which has none, for the windowed-list tests.
// Every element stacks its children top to bottom; a rule gives the height of leaves (a row, a heading, a
// card); a spacer is as tall as its `--cp-virtual-h`; a scroller is as tall as its viewport and moves its content
// up by its scrollTop. Board columns sit side by side, 300 px wide with a 10 px gap, in a page 1000 px wide, and move
// left by the scrollLeft of what holds them. getBoundingClientRect, clientHeight, scrollHeight and scrollTop follow that layout, and focus() and scrollIntoView() scroll like a browser, until `restore()`.

export interface LayoutRules {
	/** The height of an element that is not a scroller, or undefined to sum its children. */
	height(el: HTMLElement): number | undefined;
	/** The viewport height of a scroller, or undefined for any other element. */
	viewport(el: HTMLElement): number | undefined;
	/** The space between an element's children (a flex column's `row-gap`); none by default. */
	gap?(el: HTMLElement): number | undefined;
	/** The step a scroller moves by, as a browser rounds a scroll position to the pixels of the screen; any position when left out. */
	snap?: number;
	/**
	 * Elements placed by their own `top`, `left` and `translate()` instead of in the stack: "fixed" ones on the page, "absolute"
	 * ones in their parent, which they scroll with and whose scroller they make longer when they reach past its end.
	 */
	floating?: { selector: string; position: "fixed" | "absolute" };
}

export interface FakeLayout {
	/** Sets a scroller's scrollTop (clamped like a browser) and fires its scroll event. */
	scrollTo(el: HTMLElement, top: number): Promise<void>;
	/** The height of everything inside a scroller. */
	contentHeight(el: HTMLElement): number;
	restore(): void;
}

const COLUMN_W = 300;
const COLUMN_GAP = 10;
const PAGE_W = 1000;

export function fakeLayout(rules: LayoutRules): FakeLayout {
	const scrollTops = new WeakMap<HTMLElement, number>();
	const scrollLefts = new WeakMap<Element, number>();
	const saved = {
		rect: Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!,
		// happy-dom keeps clientHeight on HTMLElement and the others on Element.
		clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
		scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight"),
		scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop"),
		scrollLeft: Object.getOwnPropertyDescriptor(Element.prototype, "scrollLeft"),
	};
	const viewport = (el: HTMLElement) => rules.viewport(el);
	// Board columns sit side by side: together they are as tall as the tallest.
	const inline = (el: Element) => el.classList.contains("cp-board-col");
	const floats = (el: Element) => rules.floating !== undefined && el.matches(rules.floating.selector);
	const px = (value: string) => parseFloat(value) || 0;
	const placed = (el: HTMLElement) => {
		const [x, y] = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform)?.slice(1).map(Number) ?? [0, 0];
		const on = rules.floating!.position === "absolute" ? el.parentElement! : null;
		return { top: (on === null ? 0 : top(on)) + px(el.style.top) + y!, left: (on === null ? 0 : horizontal(on).left) + px(el.style.left) + x! };
	};
	const stacked = (parent: HTMLElement, stop: Element | null): number => {
		const gap = rules.gap?.(parent) ?? 0;
		let sum = 0;
		let row = 0;
		let first = true;
		for (const c of parent.children) {
			if (floats(c)) continue;
			if (!first) sum += gap;
			first = false;
			if (c === stop) break;
			if (inline(c)) row = Math.max(row, height(c as HTMLElement));
			else sum += height(c as HTMLElement);
		}
		return sum + row;
	};
	const contentHeight = (el: HTMLElement): number => stacked(el, null);
	/** All a scroller can show: its content, and an absolute element that reaches past it. */
	const scrollable = (el: HTMLElement): number => {
		let end = contentHeight(el);
		if (rules.floating?.position !== "absolute") return end;
		for (const f of el.querySelectorAll<HTMLElement>(rules.floating.selector)) end = Math.max(end, placed(f).top + height(f) - top(el) + scrollTopOf(el));
		return end;
	};
	const height = (el: HTMLElement): number => {
		if (el.hidden || el.style?.display === "none") return 0;
		const vp = viewport(el);
		if (vp !== undefined) return vp;
		const own = rules.height(el);
		if (own !== undefined) return own;
		if (el.classList.contains("cp-virtual-spacer")) return parseFloat(el.style.getPropertyValue("--cp-virtual-h")) || 0;
		return contentHeight(el);
	};
	const scrollTopOf = (el: HTMLElement) => scrollTops.get(el) ?? 0;
	const top = (el: HTMLElement): number => {
		const parent = el.parentElement;
		if (parent === null) return 0;
		if (floats(el)) return placed(el).top;
		const t = top(parent) - (viewport(parent) !== undefined ? scrollTopOf(parent) : 0);
		if (!inline(el)) return t + stacked(parent, el);
		// A column starts at the top of its row, after the stacked siblings before it.
		let before = 0;
		for (const c of parent.children) {
			if (c === el) break;
			if (!inline(c)) before += height(c as HTMLElement);
		}
		return t + before;
	};
	const horizontal = (el: HTMLElement): { left: number; width: number } => {
		if (el.classList.contains("cp-board-col") && el.parentElement !== null) {
			const cols = [...el.parentElement.children].filter((c) => c.classList.contains("cp-board-col"));
			return { left: cols.indexOf(el) * (COLUMN_W + COLUMN_GAP) - (scrollLefts.get(el.parentElement) ?? 0), width: COLUMN_W };
		}
		if (floats(el)) return { left: placed(el).left, width: px(el.style.width) };
		return el.parentElement === null ? { left: 0, width: PAGE_W } : horizontal(el.parentElement);
	};

	Object.defineProperty(Element.prototype, "getBoundingClientRect", {
		configurable: true,
		value: function (this: HTMLElement) {
			const t = top(this);
			const h = height(this);
			const { left, width } = horizontal(this);
			return { left, top: t, right: left + width, bottom: t + h, width, height: h, x: left, y: t, toJSON: () => ({}) } as DOMRect;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "clientHeight", {
		configurable: true,
		get(this: HTMLElement) {
			return viewport(this) ?? height(this);
		},
	});
	Object.defineProperty(Element.prototype, "scrollHeight", {
		configurable: true,
		get(this: HTMLElement) {
			return viewport(this) !== undefined ? Math.max(scrollable(this), viewport(this)!) : height(this);
		},
	});
	Object.defineProperty(Element.prototype, "scrollTop", {
		configurable: true,
		get(this: HTMLElement) {
			return scrollTopOf(this);
		},
		set(this: HTMLElement, v: number) {
			const vp = viewport(this);
			if (vp === undefined) return;
			const max = Math.max(0, scrollable(this) - vp);
			const to = Math.min(Math.max(0, v), max);
			scrollTops.set(this, rules.snap === undefined ? to : Math.round(to / rules.snap) * rules.snap);
		},
	});

	Object.defineProperty(Element.prototype, "scrollLeft", {
		configurable: true,
		get(this: Element) {
			return scrollLefts.get(this) ?? 0;
		},
		set(this: Element, v: number) {
			const cols = [...this.children].filter(inline).length;
			scrollLefts.set(this, Math.min(Math.max(0, v), Math.max(0, cols * (COLUMN_W + COLUMN_GAP) - COLUMN_GAP - PAGE_W)));
		},
	});

	/** Scrolls every scroller around an element just enough to show it, the nearest first. */
	const show = (el: HTMLElement) => {
		for (let s = el.parentElement; s !== null; s = s.parentElement) {
			const r = el.getBoundingClientRect();
			if (r.left < 0) s.scrollLeft += r.left;
			else if (r.right > PAGE_W) s.scrollLeft += r.right - PAGE_W;
			const vp = viewport(s);
			if (vp === undefined) continue;
			const sr = s.getBoundingClientRect();
			const before = s.scrollTop;
			if (r.top < sr.top) s.scrollTop = before - (sr.top - r.top);
			else if (r.bottom > sr.top + vp) s.scrollTop = before + (r.bottom - (sr.top + vp));
			// The event comes later, with the frame: what the focus interrupted is drawn first.
			const scrolled = s;
			if (s.scrollTop !== before) setTimeout(() => scrolled.dispatchEvent(new Event("scroll")), 0);
		}
	};
	const intoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView")!;
	Object.defineProperty(Element.prototype, "scrollIntoView", {
		configurable: true,
		writable: true,
		value: function (this: HTMLElement) {
			show(this);
		},
	});
	// Like a browser, focusing an element shows it, unless it has the focus already.
	const focus = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus")!;
	Object.defineProperty(HTMLElement.prototype, "focus", {
		configurable: true,
		writable: true,
		value: function (this: HTMLElement, opts?: FocusOptions) {
			const had = this.ownerDocument.activeElement === this;
			(focus.value as (o?: FocusOptions) => void).call(this, opts);
			if (!had && opts?.preventScroll !== true) show(this);
		},
	});

	return {
		async scrollTo(el, y) {
			el.scrollTop = y;
			el.dispatchEvent(new Event("scroll"));
			await settle();
		},
		contentHeight,
		restore() {
			Object.defineProperty(Element.prototype, "getBoundingClientRect", saved.rect);
			Object.defineProperty(HTMLElement.prototype, "focus", focus);
			Object.defineProperty(Element.prototype, "scrollIntoView", intoView);
			for (const [target, name, d] of [
				[HTMLElement.prototype, "clientHeight", saved.clientHeight],
				[Element.prototype, "scrollHeight", saved.scrollHeight],
				[Element.prototype, "scrollTop", saved.scrollTop],
				[Element.prototype, "scrollLeft", saved.scrollLeft],
			] as const) {
				if (d === undefined) delete (target as unknown as Record<string, unknown>)[name];
				else Object.defineProperty(target, name, d);
			}
		},
	};
}
