// @vitest-environment happy-dom
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import { ChoiceField } from "../../src/ui/ChoiceField";
import { LinePopover } from "../../src/ui/LinePopover";
import { alignPopover, fitPopover, usePopoverFit } from "../../src/ui/popoverFit";
import { limitHeldEnter, popoverKeyDown } from "../../src/ui/popoverKeys";
import { type PopoverLayout, byLabel, click, datePop, dateTool, fakePopoverLayout, fakeResizeObserver, filterPill, flushEffects, keydown, mountApp, morePop, moreTool, mountNode, mountQuickForm, openChoice, popDay, pressFocused, q, rect, settle, text, unmountAll } from "./app-helpers";
import { css } from "./styles-helpers";

describe("the popover layer", () => {
	// Issue #85: the date popover and the more menu were cut off by the Quick Add window and by short
	// views. They now live in the top layer (when the Popover API exists), are placed from the add bar's
	// box in window coordinates, and only the window and the status bar limit them.

	const restores: (() => void)[] = [];

	/** Gives every element the Popover API for one test, recording the calls. */
	function fakePopoverApi(): { shown: HTMLElement[]; hidden: HTMLElement[] } {
		const calls = { shown: [] as HTMLElement[], hidden: [] as HTMLElement[] };
		const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
		proto.showPopover = function (this: HTMLElement) {
			calls.shown.push(this);
		};
		proto.hidePopover = function (this: HTMLElement) {
			calls.hidden.push(this);
		};
		restores.push(() => {
			delete proto.showPopover;
			delete proto.hidePopover;
		});
		return calls;
	}

	afterEach(() => {
		while (restores.length > 0) restores.pop()!();
		vi.restoreAllMocks();
	});

	const prop = (el: HTMLElement, name: string) => el.style.getPropertyValue(name);

	/** A short scrolling container around the form, as the Quick Add modal is. */
	function shortModal(): HTMLElement {
		const clip = document.createElement("div");
		clip.className = "fake-clip";
		// A scrolling ancestor, as the modal is (no stylesheet is applied in this environment).
		const real = window.getComputedStyle.bind(window);
		vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) =>
			el.classList.contains("fake-clip") ? ({ overflowY: "auto" } as CSSStyleDeclaration) : real(el, pseudo),
		);
		document.body.appendChild(clip);
		return clip;
	}

	function Pop({ gap }: { gap: number | undefined }) {
		const ref = useRef<HTMLDivElement>(null);
		usePopoverFit(ref, () => undefined, gap);
		return <div class="pop" ref={ref} />;
	}
	/** A popover of its own, in an anchor inside `parent`. */
	const mountPop = (parent: HTMLElement, gap?: number) =>
		mountNode(
			<div class="anchor">
				<Pop gap={gap} />
			</div>,
			parent,
		).querySelector<HTMLElement>(".pop")!;

	it("#247: a popover that changes size is fitted again, and is no longer watched once closed", () => {
		const sizes = fakeResizeObserver();
		const layout = fakePopoverLayout({ barTop: 500, popHeight: 200, windowHeight: 900 });
		const pop = mountPop(document.body);
		const fit = () => [pop.classList.contains("is-above"), prop(pop, "--cp-pop-max")];
		expect(fit()).toEqual([false, `${900 - 552 - 8 - 12}px`]);
		layout.popHeight = 400;
		sizes.resize(pop);
		expect(fit()).toEqual([true, `${500 - 8 - 12}px`]);
		render(null, pop.parentElement!.parentElement!);
		expect(sizes.watched()).toEqual([]);
	});

	it("#4: a popover above its anchor stays there when it gets shorter, as a picker does while its field is typed in", () => {
		const sizes = fakeResizeObserver();
		const layout = fakePopoverLayout({ barTop: 500, popHeight: 400, windowHeight: 900 });
		const pop = mountPop(document.body);
		expect(pop.classList.contains("is-above")).toBe(true);
		layout.popHeight = 100;
		sizes.resize(pop);
		expect(pop.classList.contains("is-above")).toBe(true);
	});

	it("#4: a popover is closed once its section is hidden, not when it only changes its size", async () => {
		const sizes = fakeResizeObserver();
		const layout = fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
		const { root } = await mountQuickForm();
		await click(dateTool(root));
		const pop = datePop(root)!;
		layout.popHeight = 400;
		sizes.resize(pop);
		await settle();
		expect(datePop(root)).toBe(pop);
		root.hidden = true;
		sizes.resize(pop);
		await settle();
		expect(datePop(root)).toBeNull();
	});

	it.each<{ name: string; from: string; shiftKey: boolean; to: string }>([
		{ name: "Tab goes to the next one", from: "b", shiftKey: false, to: "c" },
		{ name: "Shift+Tab goes to the one before", from: "b", shiftKey: true, to: "a" },
		{ name: "Tab with none after goes round to the first", from: "d", shiftKey: false, to: "a" },
		{ name: "Shift+Tab from the popover itself goes round to the last", from: "pop", shiftKey: true, to: "c" },
	])("#247: from an element that is no Tab stop, $name", (c) => {
		const root = mountNode(
			<div id="pop" tabIndex={-1} onKeyDown={(e) => popoverKeyDown(e, e.currentTarget, () => undefined)}>
				<button id="a">a</button>
				<button id="b" tabIndex={-1}>b</button>
				<button id="c">c</button>
				<button id="d" tabIndex={-1}>d</button>
			</div>,
		);
		const from = q(root, `#${c.from}`);
		from.focus();
		expect(keydown(from, "Tab", { shiftKey: c.shiftKey }).defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(q(root, `#${c.to}`));
	});

	describe("#85: only the window limits a top-layer popover", () => {
		it("a short modal around the bar does not shrink the date popover", async () => {
			fakePopoverApi();
			fakePopoverLayout({ barTop: 100, popHeight: 480, windowHeight: 900, clipBottom: 300 });
			const { root } = await mountQuickForm({ parent: shortModal() });
			dateTool(root).click();
			await settle();
			expect(prop(datePop(root)!, "--cp-pop-max")).toBe(`${900 - 152 - 8 - 12}px`);
			expect(datePop(root)!.classList.contains("is-above")).toBe(false);
		});

		it("any popover ignores an overflow:auto parent and uses the window height", () => {
			fakePopoverApi();
			fakePopoverLayout({ barTop: 200, popHeight: 480, windowHeight: 800, clipBottom: 260 });
			expect(prop(mountPop(shortModal()), "--cp-pop-max")).toBe(`${800 - 252 - 8 - 12}px`);
		});

		it("#247: a popover can stand closer to its anchor", () => {
			fakePopoverApi();
			fakePopoverLayout({ barTop: 200, popHeight: 480, windowHeight: 800 });
			const pop = mountPop(document.body, 4);
			expect([prop(pop, "--cp-pop-top"), prop(pop, "--cp-pop-max"), prop(pop, "--cp-pop-gap")]).toEqual(["256px", `${800 - 252 - 4 - 12}px`, "4px"]);
		});

		it("the status bar still limits the popover", async () => {
			fakePopoverLayout({ barTop: 100, popHeight: 480, windowHeight: 900, statusTop: 870 });
			const status = document.createElement("div");
			status.className = "status-bar";
			document.body.appendChild(status);
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			expect(prop(datePop(root)!, "--cp-pop-max")).toBe(`${870 - 152 - 8 - 12}px`);
		});
	});

	describe("#85: the in-place fallback keeps its container's limits", () => {
		it("without the Popover API a short modal still limits the date popover", async () => {
			fakePopoverLayout({ barTop: 100, popHeight: 480, windowHeight: 900, clipBottom: 420 });
			const { root } = await mountQuickForm({ parent: shortModal() });
			dateTool(root).click();
			await settle();
			expect(datePop(root)!.hasAttribute("popover")).toBe(false);
			expect(prop(datePop(root)!, "--cp-pop-max")).toBe(`${420 - 24}px`);
		});

		it("any in-place popover stops at an overflow:auto parent", () => {
			fakePopoverLayout({ barTop: 200, popHeight: 480, windowHeight: 800, clipBottom: 600 });
			expect(prop(mountPop(shortModal()), "--cp-pop-max")).toBe(`${600 - 252 - 8 - 12}px`);
		});
	});

	describe("#85: the top layer", () => {
		it("shows the popover once in the top layer, keeps it there across renders and hides it on close", async () => {
			const calls = fakePopoverApi();
			fakePopoverLayout({ barTop: 100, popHeight: 480, windowHeight: 900 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			expect(pop.getAttribute("popover")).toBe("manual");
			expect(calls.shown).toEqual([pop]);
			// Another render (the Duration tab) does not show it again.
			[...pop.querySelectorAll<HTMLElement>(".cp-segmented button")].find((t) => t.textContent === "Duration")!.click();
			await settle();
			expect(calls.shown).toHaveLength(1);
			dateTool(root).click();
			await settle();
			expect(datePop(root)).toBeNull();
			expect(calls.hidden).toEqual([pop]);
		});

		it("the more menu goes to the top layer the same way", async () => {
			const calls = fakePopoverApi();
			fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			const { root } = await mountQuickForm();
			moreTool(root).click();
			await settle();
			expect(calls.shown).toEqual([morePop(root)!]);
		});

		it("#336: the day gets the focus only once the popover around it is shown and placed", async () => {
			const { shown } = fakePopoverApi();
			fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			const { root } = await mountQuickForm();
			const seen: unknown[] = [];
			root.addEventListener("focusin", (e) => {
				const pop = datePop(root);
				if (pop?.contains(e.target as Node) === true) seen.push([(e.target as HTMLElement).dataset.date, shown.includes(pop), prop(pop, "--cp-pop-top")]);
			});
			await click(dateTool(root));
			expect(seen).toEqual([["2026-10-01", true, `${152 + 8}px`]]);
		});

		it("without the Popover API the popover stays in place, unchanged (no attribute, no window position)", async () => {
			fakePopoverLayout({ barTop: 100, popHeight: 480, windowHeight: 900 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			expect(pop.hasAttribute("popover")).toBe(false);
			expect(prop(pop, "--cp-pop-left")).toBe("");
			expect(prop(pop, "--cp-pop-top")).toBe("");
			expect(prop(pop, "--cp-pop-max")).toBe(`${900 - 152 - 8 - 12}px`);
		});

		it("a failing showPopover falls back to the in-place popover", () => {
			const calls = fakePopoverApi();
			vi.spyOn(HTMLElement.prototype, "showPopover").mockImplementation(() => {
				throw new Error("InvalidStateError");
			});
			const pop = mountPop(document.body);
			expect(pop.hasAttribute("popover")).toBe(false);
			render(null, pop.parentElement!.parentElement!);
			expect(calls.hidden).toEqual([]);
		});

		it("places the popover in window coordinates: right-aligned under the bar", async () => {
			fakePopoverApi();
			fakePopoverLayout({ barTop: 100, barRight: 900, popHeight: 480, windowHeight: 900, windowWidth: 1200 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			expect(prop(pop, "--cp-pop-left")).toBe(`${900 - 336}px`);
			expect(prop(pop, "--cp-pop-top")).toBe(`${152 + 8}px`);
		});

		it("opens above in window coordinates with a bottom offset", async () => {
			fakePopoverApi();
			fakePopoverLayout({ barTop: 600, popHeight: 480, windowHeight: 700 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			expect(pop.classList.contains("is-above")).toBe(true);
			expect(prop(pop, "--cp-pop-bottom")).toBe(`${700 - 600 + 8}px`);
		});
	});

	describe("#85: horizontal clamp", () => {
		it.each([
			["right-aligns to the anchor when it fits", { anchorRight: 900, width: 336, viewportWidth: 1200 }, 564],
			["never starts left of the 8 px margin", { anchorRight: 200, width: 336, viewportWidth: 1200 }, 8],
			["never ends right of the 8 px margin", { anchorRight: 1300, width: 336, viewportWidth: 1200 }, 1200 - 8 - 336],
			["a popover wider than the window starts at the margin", { anchorRight: 300, width: 400, viewportWidth: 320 }, 8],
			["stays right-aligned when that keeps it inside its surface", { anchorRight: 900, width: 180, viewportWidth: 1200, within: { surfaceLeft: 665, anchorLeft: 848 } }, 720],
			["may start on its surface's left edge", { anchorRight: 400, width: 180, viewportWidth: 1200, within: { surfaceLeft: 220, anchorLeft: 348 } }, 220],
			["is left-aligned to the anchor when right-aligned would leave its surface", { anchorRight: 334, width: 180, viewportWidth: 1024, within: { surfaceLeft: 233, anchorLeft: 261 } }, 261],
			["left-aligned, still never ends right of the 8 px margin", { anchorRight: 150, width: 180, viewportWidth: 240, within: { surfaceLeft: 20, anchorLeft: 90 } }, 240 - 8 - 180],
			["left-aligned, still never starts left of the 8 px margin", { anchorRight: 60, width: 180, viewportWidth: 1200, within: { surfaceLeft: 0, anchorLeft: 2 } }, 8],
			["from the start, is under the anchor's left edge when it fits in its page", { anchorRight: 373, width: 220, viewportWidth: 1024, fromStart: { anchorLeft: 312, pageLeft: 280, pageRight: 1024 } }, 312],
			["from the start, moves left only as far as the page's right edge asks", { anchorRight: 992, width: 220, viewportWidth: 1200, fromStart: { anchorLeft: 916, pageLeft: 280, pageRight: 1024 } }, 1024 - 220],
			["from the start, begins at the page's left edge where the page is narrower than it", { anchorRight: 405, width: 280, viewportWidth: 1024, fromStart: { anchorLeft: 340, pageLeft: 220, pageRight: 420 } }, 220],
			["from the start, still never starts left of the 8 px margin", { anchorRight: 60, width: 180, viewportWidth: 1200, fromStart: { anchorLeft: 2, pageLeft: 0, pageRight: 600 } }, 8],
			["from the start, still never ends right of the 8 px margin", { anchorRight: 1260, width: 220, viewportWidth: 1200, fromStart: { anchorLeft: 1200, pageLeft: 900, pageRight: 1400 } }, 1200 - 8 - 220],
		])("%s", (_name, box, left) => {
			expect(alignPopover(box)).toBe(left);
		});
	});

	describe("#344: a popover that stays inside its surface", () => {
		/** A field near the left of a surface that starts 200 px into the window: right-aligned, 180 px would leave it. */
		function mountAtLeftOf(surface: string, child: ComponentChildren): HTMLElement {
			fakePopoverApi();
			vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
				if (this.classList.contains("cp-pop")) return rect(0, 0, 180, 100);
				if (this.classList.contains(surface)) return rect(200, 0, 600, 700);
				if (this.matches(".cp-choice, .anchor")) return rect(220, 100, 290, 130);
				return rect(0, 0, 1000, 700);
			});
			// The plugin's own container around the surface starts at the window's edge.
			return mountNode(
				<div class={surface === "cp-root" ? undefined : "cp-root"}>
					<div class={surface}>{child}</div>
				</div>,
			);
		}

		it.each([
			["the Quick add window", "cp-root"],
			["the details panel", "cp-details-pane"],
			["the add bar's date popover", "cp-date-pop"],
		])("the card of a short list at the left of %s is left-aligned to its field", async (_name, surface) => {
			const root = mountAtLeftOf(
				surface,
				<div>
					<span id="label">List</span>
					<ChoiceField host={{ setIcon: () => undefined }} labelledBy="label" options={[{ id: "a", label: "Inbox" }]} value="a" onPick={() => undefined} />
				</div>,
			);
			await openChoice(q<HTMLButtonElement>(root, ".cp-choice-field"));
			expect(prop(q(root, ".cp-choice-pop"), "--cp-pop-left")).toBe("220px");
		});

		it("any other popover of a line stays right-aligned", async () => {
			const root = mountAtLeftOf(
				"cp-details-pane",
				<div class="anchor">
					<LinePopover titleId="t" onClose={() => undefined}>
						<button type="button">One</button>
					</LinePopover>
				</div>,
			);
			await settle();
			expect(prop(q(root, ".cp-line-pop"), "--cp-pop-left")).toBe(`${290 - 180}px`);
		});
	});

	it.each([
		["opens under its pill", 1024, 312],
		["stays inside the page where its pill is near the right edge", 500, 500 - 220],
	])("#381: a Search card %s", async (_name, pageRight, left) => {
		fakePopoverApi();
		// The page starts where the sidebar ends.
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			if (this.matches(".cp-filter-pop")) return rect(0, 0, 220, 100);
			if (this.matches(".cp-main")) return rect(220, 0, pageRight, 700);
			if (this.matches(".cp-filter-pill")) return rect(312, 238, 373, 268);
			return rect(0, 0, 1000, 700);
		});
		const m = await mountApp();
		await click(byLabel(m.root, "Search"));
		await openChoice(filterPill(m.root, "Status"));
		expect(prop(q(m.root, ".cp-filter-pop"), "--cp-pop-left")).toBe(`${left}px`);
	});

	describe("#85: following the anchor", () => {
		it("adds resize and capture-phase scroll listeners and removes them on unmount", async () => {
			fakePopoverApi();
			fakePopoverLayout({ barTop: 100, popHeight: 480, windowHeight: 900 });
			const winAdd = vi.spyOn(window, "addEventListener");
			const winRemove = vi.spyOn(window, "removeEventListener");
			const docAdd = vi.spyOn(document, "addEventListener");
			const docRemove = vi.spyOn(document, "removeEventListener");
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const resize = winAdd.mock.calls.find((c) => c[0] === "resize");
			const scroll = docAdd.mock.calls.find((c) => c[0] === "scroll");
			expect(resize).toBeDefined();
			expect(scroll).toBeDefined();
			expect(scroll![2]).toEqual(expect.objectContaining({ capture: true }));
			dateTool(root).click();
			await settle();
			expect(winRemove.mock.calls.some((c) => c[0] === "resize" && c[1] === resize![1])).toBe(true);
			expect(docRemove.mock.calls.some((c) => c[0] === "scroll" && c[1] === scroll![1] && (c[2] as AddEventListenerOptions).capture === true)).toBe(true);
		});

		it("a popover of a line that is gone hears no press or focus elsewhere", async () => {
			const onClose = vi.fn();
			mountNode(
				<div class="anchor">
					<LinePopover titleId="t" onClose={onClose}>
						<button>a</button>
					</LinePopover>
				</div>,
			);
			await flushEffects();
			unmountAll();
			document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			document.body.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
			await settle();
			expect(onClose).not.toHaveBeenCalled();
		});

		it("a scroll re-places the popover", async () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			expect(prop(pop, "--cp-pop-top")).toBe("160px");
			layout.barTop = 200;
			document.body.dispatchEvent(new Event("scroll"));
			expect(prop(pop, "--cp-pop-top")).toBe("260px");
		});

		it("closes the popover when a scroll takes its bar out of the window", async () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			layout.barTop = -200;
			document.body.dispatchEvent(new Event("scroll"));
			await settle();
			expect(datePop(root)).toBeNull();
		});

		it("a scroll that leaves the bar where it was does not re-fit the popover", async () => {
			fakePopoverApi();
			fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			const remove = vi.spyOn(pop.style, "removeProperty");
			document.body.dispatchEvent(new Event("scroll"));
			expect(remove).not.toHaveBeenCalled();
		});

		it("a re-fit keeps the popover body's scroll position", async () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			const body = pop.querySelector<HTMLElement>(".cp-pop-body")!;
			// The browser clamps the body's scroll position while the max height is reset; emulate that.
			let stored = 0;
			Object.defineProperty(body, "scrollTop", {
				configurable: true,
				get: () => stored,
				set: (v: number) => {
					stored = v;
				},
			});
			body.scrollTop = 120;
			const remove = pop.style.removeProperty.bind(pop.style);
			vi.spyOn(pop.style, "removeProperty").mockImplementation((name: string) => {
				if (name === "--cp-pop-max") stored = 0;
				return remove(name);
			});
			layout.barTop = 150;
			document.body.dispatchEvent(new Event("scroll"));
			expect(body.scrollTop).toBe(120);
			expect(prop(pop, "--cp-pop-top")).toBe("210px");
		});

		it("closes the popover when its bar scrolls out of its scroller, even inside the window", async () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900, clipBottom: 300 });
			const { root } = await mountQuickForm({ parent: shortModal() });
			dateTool(root).click();
			await settle();
			expect(datePop(root)).not.toBeNull();
			layout.barTop = 320;
			document.body.dispatchEvent(new Event("scroll"));
			await settle();
			expect(datePop(root)).toBeNull();
		});

		it("#247: a scroll reads the ancestors of the anchor only up to its nearest scroller", () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900, clipBottom: 600 });
			const pop = mountPop(shortModal());
			const styleReads = vi.spyOn(window, "getComputedStyle");
			styleReads.mockClear();
			layout.barTop = 150;
			document.body.dispatchEvent(new Event("scroll"));
			expect(prop(pop, "--cp-pop-top")).toBe("210px");
			const read = styleReads.mock.calls.map(([el]) => el);
			expect([read.at(-1)?.className, read.includes(document.body)]).toEqual(["fake-clip", false]);
		});

		it("a scroll inside the popover's own body does not re-place it", async () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 100, popHeight: 300, windowHeight: 900 });
			const { root } = await mountQuickForm();
			dateTool(root).click();
			await settle();
			const pop = datePop(root)!;
			layout.barTop = -200;
			pop.querySelector(".cp-pop-body")!.dispatchEvent(new Event("scroll"));
			await settle();
			expect(datePop(root)).not.toBeNull();
			expect(prop(pop, "--cp-pop-top")).toBe("160px");
		});
	});

	describe("#247: a popover of the task details shows whole wherever the window has room for it", () => {
		/** A popover of the details, in an anchor inside `parent`. */
		const mountDetailsPop = (parent: HTMLElement = document.body, onClose: () => void = () => undefined) =>
			mountNode(
				<div class="anchor">
					<LinePopover titleId="t" onClose={onClose}>
						<button>a</button>
					</LinePopover>
				</div>,
				parent,
			).querySelector<HTMLElement>(".cp-pop")!;
		const px = (el: HTMLElement, name: string) => Number.parseFloat(prop(el, name));
		/** Where a popover of the top layer shows in the window. */
		const shown = (pop: HTMLElement, layout: PopoverLayout) => {
			const height = Math.min(layout.popHeight, px(pop, "--cp-pop-max"));
			return { top: pop.classList.contains("is-above") ? layout.windowHeight - px(pop, "--cp-pop-bottom") - height : px(pop, "--cp-pop-top"), height };
		};
		const statusBar = () => document.body.appendChild(Object.assign(document.createElement("div"), { className: "status-bar" }));

		// The anchor is 52 px high; 4 px lie between it and the popover, and 12 px stay free at the ends of the window.
		it.each<{ name: string; barTop: number; popHeight: number; statusTop?: number; top: number; height: number }>([
			{ name: "below when it fits there", barTop: 100, popHeight: 300, top: 156, height: 300 },
			{ name: "below when it just fits there", barTop: 100, popHeight: 632, top: 156, height: 632 },
			{ name: "above when it fits only there", barTop: 600, popHeight: 400, top: 196, height: 400 },
			{ name: "laid over the line when it fits on neither side", barTop: 350, popHeight: 500, top: 288, height: 500 },
			{ name: "laid over the line, moved up only as far as needed", barTop: 100, popHeight: 640, top: 148, height: 640 },
			{ name: "laid over the line, above the status bar", barTop: 350, popHeight: 500, statusTop: 770, top: 258, height: 500 },
			{ name: "as high as the window when that is too short", barTop: 350, popHeight: 900, top: 12, height: 776 },
			{ name: "as high as the window lets it above the status bar", barTop: 350, popHeight: 900, statusTop: 770, top: 12, height: 746 },
		])("$name", ({ name: _name, top, height, ...place }) => {
			fakePopoverApi();
			if (place.statusTop !== undefined) statusBar();
			const layout = fakePopoverLayout({ ...place, windowHeight: 800 });
			expect(shown(mountDetailsPop(), layout)).toEqual({ top, height });
		});

		it("it goes back under its line when the window or its content lets it", () => {
			fakePopoverApi();
			const sizes = fakeResizeObserver();
			const layout = fakePopoverLayout({ barTop: 350, popHeight: 500, windowHeight: 800 });
			const pop = mountDetailsPop();
			expect(shown(pop, layout)).toEqual({ top: 288, height: 500 });
			layout.windowHeight = 1000;
			Object.defineProperty(window, "innerHeight", { value: 1000, configurable: true });
			window.dispatchEvent(new Event("resize"));
			expect(shown(pop, layout)).toEqual({ top: 406, height: 500 });
			layout.popHeight = 620;
			sizes.resize(pop);
			expect(shown(pop, layout)).toEqual({ top: 368, height: 620 });
			layout.popHeight = 300;
			sizes.resize(pop);
			expect(shown(pop, layout)).toEqual({ top: 406, height: 300 });
		});

		it("a scroll of the pane leaves it where it is over its line, and closes it only when the line is out of sight", () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 350, popHeight: 500, windowHeight: 800 });
			const onClose = vi.fn();
			const pop = mountDetailsPop(document.body, onClose);
			layout.barTop = 320;
			document.body.dispatchEvent(new Event("scroll"));
			expect([shown(pop, layout), onClose.mock.calls]).toEqual([{ top: 288, height: 500 }, []]);
			layout.barTop = -60;
			document.body.dispatchEvent(new Event("scroll"));
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("without the Popover API it is laid over its line inside its scroller", () => {
			fakePopoverLayout({ barTop: 250, popHeight: 500, windowHeight: 800, clipBottom: 600 });
			// Its top is at 600 - 12 - 500 = 88, and the line ends at 302.
			expect(prop(mountDetailsPop(shortModal()), "--cp-pop-gap")).toBe("-214px");
		});

		it("#247: Quick Add popovers cover the bar when they fit the window but neither side, and scroll only in a shorter window", async () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 430, popHeight: 497, windowHeight: 900 });
			const { root } = await mountQuickForm();
			await click(dateTool(root));
			expect(shown(datePop(root)!, layout)).toEqual({ top: 900 - 12 - 497, height: 497 });
			expect(prop(datePop(root)!, "--cp-pop-max")).toBe(`${900 - 24}px`);

			layout.windowHeight = 460;
			Object.defineProperty(window, "innerHeight", { value: 460, configurable: true });
			window.dispatchEvent(new Event("resize"));
			expect(shown(datePop(root)!, layout)).toEqual({ top: 12, height: 460 - 24 });

			layout.windowHeight = 900;
			layout.popHeight = 460;
			Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
			await click(moreTool(root));
			expect(shown(morePop(root)!, layout)).toEqual({ top: 900 - 12 - 460, height: 460 });
		});

		it("any other popover never covers its anchor: it takes the roomier side and scrolls", () => {
			fakePopoverApi();
			const layout = fakePopoverLayout({ barTop: 350, popHeight: 500, windowHeight: 800 });
			expect(shown(mountPop(document.body, 4), layout)).toEqual({ top: 406, height: 382 });
			layout.barTop = 400;
			document.body.dispatchEvent(new Event("scroll"));
			expect(shown(document.querySelector<HTMLElement>(".pop")!, layout)).toEqual({ top: 12, height: 384 });
		});
	});

	describe("short views and the footer", () => {
		it("the more menu is limited the same way as the date popover", async () => {
			fakePopoverLayout({ barTop: 100, popHeight: 400, windowHeight: 400 });
			const { root } = await mountQuickForm();
			await click(moreTool(root));
			expect(prop(morePop(root)!, "--cp-pop-max")).toBe(`${400 - 24}px`);
		});

		it("without layout (nothing measurable) no limit is set", async () => {
			const { root } = await mountQuickForm();
			await click(dateTool(root));
			expect(prop(datePop(root)!, "--cp-pop-max")).toBe("");
		});

		it("Clear and OK sit outside the scrolling body, so they stay visible", async () => {
			const { root } = await mountQuickForm();
			await click(dateTool(root));
			const pop = datePop(root)!;
			const body = pop.querySelector(".cp-pop-body")!;
			expect(body).not.toBeNull();
			expect(body.querySelector(".cp-quick")).not.toBeNull();
			expect(body.querySelector(".cp-cal")).not.toBeNull();
			const footer = pop.querySelector(".cp-pbtns")!;
			expect(body.contains(footer)).toBe(false);
			expect(footer.parentElement).toBe(pop);
			expect(footer.querySelector(".cp-pop-ok")).not.toBeNull();
			expect(footer.querySelector(".cp-pop-clear")).not.toBeNull();
		});
	});

	describe("#85: the stylesheet", () => {
		it("#247: the popover's height is limited only by the window, scrolls the body and pins the footer", () => {
			expect(css).toMatch(/\.cp-root \.cp-pop \{[^}]*max-height:\s*var\(--cp-pop-max,\s*none\)/);
			expect(css).not.toMatch(/min\(480px,\s*var\(--cp-pop-max/);
			expect(css).toMatch(/\.cp-pop-body[^{]*\{[^}]*overflow-y:\s*auto/);
			expect(css).toMatch(/\.cp-pop\.is-above[^{]*\{[^}]*bottom:/);
			expect(css).toMatch(/\.cp-more-pop[^{]*\{[^}]*overflow-y:\s*auto/);
		});

		it("#4: a popover that gets the focus from a press on its text shows no ring, in the page and in the Quick Add window", () => {
			expect(css).toMatch(/\.cp-root \.cp-pop:focus \{\s*outline: none;/);
		});

		it("resets the browser's popover styles and places a top-layer popover from the variables", async () => {
			const rule = css.match(/\.cp-root \.cp-pop\[popover\]\s*\{([^}]*)\}/);
			expect(rule).not.toBeNull();
			const body = rule![1]!;
			expect(body).toMatch(/position:\s*fixed/);
			expect(body).toMatch(/inset:\s*auto/);
			expect(body).toMatch(/margin:\s*0/);
			expect(body).toMatch(/top:\s*var\(--cp-pop-top\)/);
			expect(body).toMatch(/left:\s*var\(--cp-pop-left\)/);
			expect(css).toMatch(/\.cp-pop\[popover\]\.is-above[^{]*\{[^}]*bottom:\s*var\(--cp-pop-bottom\)/);
			// Padding and overflow are reset without beating the more menu's own padding and scrolling.
			const reset = css.match(/\.cp-root :where\(\.cp-pop\[popover\]\)\s*\{([^}]*)\}/);
			expect(reset).not.toBeNull();
			expect(reset![1]).toMatch(/padding:\s*0/);
			expect(reset![1]).toMatch(/overflow:\s*visible/);
		});
	});
});

// The date popover (about 480 px tall) must not be cut off at the bottom of short
// views and of the Quick Add modal, or OK would hide under Obsidian's status bar.

describe("Enter held down", () => {
	/** The browser presses a button on Enter, also while it repeats, unless the key was taken. */
	const enter = async (el: Element, repeat = false) => {
		const e = keydown(el, "Enter", { repeat });
		if (!e.defaultPrevented && el.tagName === "BUTTON") (el as HTMLElement).click();
		await settle();
		return !e.defaultPrevented;
	};
	const enterFocused = (repeat = false) => enter(document.activeElement!, repeat);

	it("#4: since before a popover opened presses no button and picks no day in it, and saves nothing around it", async () => {
		const m = await mountQuickForm();
		const tool = dateTool(m.root);
		tool.focus();
		await enter(tool);
		const day = () => popDay(m.root, "2026-10-08");
		for (const el of [q(datePop(m.root)!, ".cp-quick-btn"), day()]) {
			expect([await enter(el, true), datePop(m.root) !== null, day().className.includes("is-picked"), m.saved]).toEqual([false, true, false, []]);
		}
		await enter(day());
		expect(day().className).toContain("is-picked");
	});

	it("#4: goes on pressing the month arrow it was pressed on", async () => {
		const m = await mountQuickForm();
		await click(dateTool(m.root));
		const next = q(datePop(m.root)!, '[aria-label="Next month"]');
		next.focus();
		const title = () => text(datePop(m.root)!.querySelector(".cp-cal-title"));
		const seen = [title()];
		for (const repeat of [false, true, true]) {
			expect(await enter(next, repeat)).toBe(true);
			seen.push(title());
		}
		expect(new Set(seen).size).toBe(4);
	});

	it.each([["Date", dateTool, datePop], ["Priority, list, tags and note", moreTool, morePop]] as const)("#4: after a press that closed the popover does not open %s again", async (_name, tool, pop) => {
		const m = await mountQuickForm();
		tool(m.root).focus();
		await enterFocused();
		expect(pop(m.root)).not.toBeNull();
		await pressFocused("Escape");
		// The focus is back on the button; the key now down was pressed in the popover.
		expect([pop(m.root), document.activeElement]).toEqual([null, tool(m.root)]);
		expect([await enterFocused(true), pop(m.root)]).toEqual([false, null]);
		await enterFocused();
		expect(pop(m.root)).not.toBeNull();
	});

	describe("the control it was pressed on", () => {
		const mount = () => {
			const root = mountNode(
				<div>
					<button id="a" type="button" />
					<button id="b" type="button" />
					<input />
					<textarea />
				</div>,
			);
			const off = limitHeldEnter(root);
			const press = (sel: string, repeat: boolean) => !keydown(q(root, sel), "Enter", { repeat }).defaultPrevented;
			return { root, off, press };
		};

		it("#4: takes repeats, another one does not", () => {
			const { press } = mount();
			expect([press("#a", true), press("#a", false), press("#a", true), press("#b", true), press("#a", true)]).toEqual([false, true, true, false, true]);
		});

		it("#4: is forgotten when the key is let go or the focus was elsewhere meanwhile", () => {
			const { root, press } = mount();
			for (const end of [
				() => q(root, "#a").dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true })),
				() => (q(root, "#b").focus(), q(root, "#a").focus()),
			]) {
				q(root, "#a").focus();
				expect(press("#a", false)).toBe(true);
				end();
				expect(press("#a", true)).toBe(false);
			}
		});

		it("#4: letting go of another key does not end it", () => {
			const { root, press } = mount();
			press("#a", false);
			q(root, "#a").dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
			expect(press("#a", true)).toBe(true);
		});

		it("#4: acts once when it is a field, and goes on in a text of several lines", () => {
			const { press } = mount();
			expect([press("input", false), press("input", true), press("textarea", false), press("textarea", true)]).toEqual([true, false, true, true]);
		});
	});
});

describe("fitPopover", () => {
	const base = { anchorTop: 100, anchorBottom: 152, limitTop: 0, limitBottom: 1000, natural: 480, gap: 8 };

	it.each([
		["opens below with no constraint beyond the 480 px cap when there is room", {}, { above: false, maxHeight: 1000 - 152 - 8 - 12 }],
		["limits the height to the space below the bar, minus the gap and a margin", { limitBottom: 500 }, { above: false, maxHeight: 500 - 152 - 8 - 12 }],
		["flips above the bar when the space below is too small and above has more", { anchorTop: 600, anchorBottom: 652, limitBottom: 700 }, { above: true, maxHeight: 600 - 0 - 8 - 12 }],
		["stays below when above is no better", { anchorTop: 60, anchorBottom: 112, limitBottom: 400 }, { above: false, maxHeight: 400 - 112 - 8 - 12 }],
		["never goes under a minimum height, even with almost no space", { anchorTop: 10, anchorBottom: 62, limitBottom: 80 }, { maxHeight: 160 }],
		["does not flip when the popover fits below", { natural: 200, anchorTop: 600, anchorBottom: 652, limitBottom: 900 }, { above: false }],
		["#4: stays above once it is there, when it gets short enough to fit below", { natural: 40, anchorTop: 600, anchorBottom: 652, limitBottom: 900, staysAbove: true }, { above: true, maxHeight: 600 - 0 - 8 - 12 }],
		["#4: goes below again when that side has become the roomier one", { natural: 40, anchorTop: 200, anchorBottom: 252, limitBottom: 900, staysAbove: true }, { above: false }],
	])("%s", (_name, patch, fit) => {
		expect(fitPopover({ ...base, ...patch })).toMatchObject(fit);
	});
});
