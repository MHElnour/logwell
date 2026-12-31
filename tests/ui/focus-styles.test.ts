import { describe, expect, it } from "vitest";
import { css, cssBlock, cssSection, selectors } from "./styles-helpers";

// Keyboard focus is visible on the Focus page's small controls and on the status-bar item. The section's scoping and
// hygiene are checked with the other sections in layout-styles.test.ts.

const section = cssSection("M5 focus");

describe("focus stylesheet section", () => {
	it("outlines the gap buttons, the set head, the round menu and the status-bar item on :focus-visible with variables", () => {
		for (const sel of [
			".checkpoint-view .cp-focus-gap button:focus-visible",
			".checkpoint-view .cp-focus-set-head:focus-visible",
			".checkpoint-view .cp-focus-round-more:focus-visible",
			".status-bar-item.cp-focus-status:focus-visible",
		]) {
			expect(section).toContain(sel);
		}
		expect(section).toMatch(/:focus-visible[^{]*\{[^}]*outline:\s*2px solid var\(--/);
	});

	const rule = (sel: string): string => cssBlock(`${sel} {`, section);

	it("#247: the ring fits a narrow pane, hides an empty bar and keeps the phase on one line", () => {
		expect(rule(".checkpoint-view .cp-focus-ring")).toMatch(/width: min\(\d+px, 100%\)/);
		expect(rule(".checkpoint-view .cp-focus-ring-bar.is-empty")).toContain("opacity: 0");
		expect(rule(".checkpoint-view .cp-focus-phase-line")).toContain("white-space: nowrap");
	});

	it("the finished-set check is a disc as tall as the time, so the phase line does not move", () => {
		const check = rule(".checkpoint-view .cp-focus-check");
		expect(check).toContain("width: var(--cp-focus-face)");
		expect(check).toContain("height: var(--cp-focus-face)");
		expect(check).toContain("place-items: center");
		expect(rule(".checkpoint-view .cp-focus-time")).toContain("font-size: var(--cp-focus-face)");
	});

	it("#247: the timer's buttons take the touch height, stay on one line with an outline, and Pause and Resume share a width", () => {
		const row = rule(".checkpoint-view .cp-focus-controls");
		expect(row).toContain("display: flex");
		expect(row).toContain("align-items: center");
		const ctl = rule(".checkpoint-view .cp-focus-ctl");
		expect(ctl).toContain("height: var(--cp-focus-ctl-h)");
		expect(ctl).not.toContain("min-height:");
		expect(cssBlock(".checkpoint-view .cp-bordered-button {")).toContain("white-space: nowrap");
		expect(css).toContain("--cp-focus-ctl-h: var(--cp-hit);");
		expect(rule(".checkpoint-view .cp-focus-ctl:focus-visible")).toContain("outline-offset: 2px");
		expect(rule(".checkpoint-view .cp-focus-ctl.is-toggle")).toMatch(/min-width:\s*[\d.]+(?:px|em)/);
		for (const dead of [".cp-focus-ctl-disc", ".cp-focus-ctl-cap", "--cp-focus-main-disc", ".cp-focus-bar", "--cp-focus-tile", "--cp-cal-link-h"]) {
			expect(section, dead).not.toContain(dead);
		}
		expect(rule(".checkpoint-view .cp-focus-gap button")).toContain("min-height: var(--cp-link-h)");
		expect(cssBlock(".checkpoint-view .cp-completed-more,")).toContain("min-height: var(--cp-hit)");
	});

	it("#247: the task card and the recovery box fit a narrow pane, and the box keeps the shared banner's look", () => {
		expect(rule(".checkpoint-view .cp-focus-task")).toContain("width: min(420px, 100%)");
		expect(rule(".checkpoint-view .cp-focus-task-meta")).toContain("font-variant-numeric: tabular-nums");
		// The look is the shared warning banner's: this rule only limits the width, so no margin may widen it.
		const banner = rule(".checkpoint-view .cp-focus-banner");
		expect(banner).toContain("width: min(420px, 100%)");
		expect(banner).toContain("box-sizing: border-box");
		expect(banner).toContain("margin: 0");
		expect(banner).not.toMatch(/(border|background|padding)[a-z-]*:/);
		expect(section).not.toMatch(/cp-focus-banner-actions|\.cp-focus-banner p\b/);
	});

	it("#4: the button of the task card sets all of its look, stronger than a theme's button styles, and no select is styled", () => {
		const button = rule(".checkpoint-view .cp-focus-task .cp-focus-task-button[aria-haspopup]");
		for (const part of ["appearance: none", "height: auto", "padding:", "border: 0", "background: transparent", "box-shadow: none", "color:", "font: inherit", "text-transform: none"]) expect(button).toContain(part);
		expect(rule(".checkpoint-view .cp-focus-task-value")).toContain("text-overflow: ellipsis");
		expect(selectors(section).filter((s) => /\bselect\b/.test(s))).toEqual([]);
	});

	it("#4: a hovered row of the task picker looks like any other: only the marked one stands out", () => {
		const [hover, marked] = [".checkpoint-view .cp-pop .cp-picker-row:hover", ".checkpoint-view .cp-pop .cp-picker-row.is-marked"];
		expect(cssBlock(`${hover} {`)).toContain("background: none");
		expect(cssBlock(`${marked} {`)).toContain("background: var(--background-modifier-hover)");
		// As strong as the rule for every option, so the order decides.
		const at = [".cp-root .cp-pop .cp-opt:hover", hover, marked].map((s) => css.indexOf(`${s} {`));
		expect(at).toEqual([...at].sort((a, b) => a - b));
	});

	it("#4: a parent and a title share the row by their own widths, and a long parent gives way before the title", () => {
		const parent = cssBlock(".checkpoint-view .cp-picker-parent {");
		// The parent and the arrow are items of the label, not wrapped in one that is taken out of the layout.
		expect(css).not.toContain("display: contents");
		// So much more than the title that nothing is taken from it before the parent is at its smallest.
		expect(parent).toContain("flex: 0 999999 auto");
		expect(parent).toMatch(/min-width: [\d.]+em/);
		expect(cssBlock(".checkpoint-view .cp-picker-parent.is-short {")).toContain("flex: none");
		expect(cssBlock(".checkpoint-view .cp-picker-text {")).toMatch(/flex: 0 1 auto;\s*min-width: 0/);
	});

	it("#247: a set's dot stays centered on the day line and its card does not clip", () => {
		const line = rule(".checkpoint-view .cp-focus-sets::before");
		expect(line).toContain("left: calc(var(--cp-focus-axis) - var(--cp-focus-line-w) / 2)");
		expect(line).toContain("width: var(--cp-focus-line-w)");
		const dot = rule(".checkpoint-view .cp-focus-set-head::before");
		expect(dot).toContain("left: calc(var(--cp-focus-axis) - var(--cp-focus-rail) - var(--border-width) - var(--cp-focus-set-dot) / 2)");
		expect(dot).toContain("top: calc(50% - var(--cp-focus-set-dot) / 2)");
		expect(rule(".checkpoint-view .cp-focus-set-head")).toContain("position: relative");
		expect(rule(".checkpoint-view .cp-focus-sets")).toContain("padding-left: var(--cp-focus-rail)");
		const card = rule(".checkpoint-view .cp-focus-set");
		expect(card).not.toContain("padding");
		expect(card).not.toContain("overflow: hidden");
	});

	it("#247: set head keeps a single-line meta row spanning title and total, shrinking only the time, and legend is 2x2", () => {
		expect(section).not.toContain(".cp-focus-set-title");
		const name = rule(".checkpoint-view .cp-focus-set-name");
		expect(name).toContain("grid-column: 1");
		expect(name).toContain("grid-row: 1");
		const sum = rule(".checkpoint-view .cp-focus-set-sum");
		expect(sum).toContain("grid-column: 2");
		expect(sum).toContain("grid-row: 1");
		const twisty = rule(".checkpoint-view .cp-focus-set-twisty");
		expect(twisty).toContain("grid-column: 3");
		expect(twisty).toContain("grid-row: 1 / 3");
		const meta = rule(".checkpoint-view .cp-focus-set-meta");
		expect(meta).toContain("grid-column: 1 / 3");
		expect(meta).toContain("grid-row: 2");
		expect(meta).toContain("flex-wrap: nowrap");
		expect(meta).toContain("gap: 6px");
		expect(rule(".checkpoint-view .cp-focus-set-dots")).toContain("flex: none");
		const fixed = cssBlock(".checkpoint-view .cp-focus-set-count,", section);
		expect(fixed).toContain("flex: none");
		expect(fixed).toContain("white-space: nowrap");
		const range = rule(".checkpoint-view .cp-focus-set-range");
		expect(range).toContain("flex: 0 1 auto");
		expect(range).toContain("min-width: 0");
		expect(range).toContain("overflow: hidden");
		expect(range).toContain("text-overflow: ellipsis");
		const legend = rule(".checkpoint-view .cp-focus-legend");
		expect(legend).toContain("display: grid");
		expect(legend).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
	});

	it("a round and a set head share their padding, gap and last column", () => {
		for (const grid of [rule(".checkpoint-view .cp-focus-set-head"), rule(".checkpoint-view .cp-focus-rec")]) {
			expect(grid).toContain("var(--cp-focus-end-col)");
			expect(grid).toContain("gap: 0 var(--cp-focus-col-gap)");
		}
		expect(rule(".checkpoint-view .cp-focus-set-head")).toMatch(/padding: \d+px var\(--cp-focus-set-pad\)/);
		expect(rule(".checkpoint-view .cp-focus-rounds")).toContain("var(--cp-focus-set-pad)");
		const rec = rule(".checkpoint-view .cp-focus-rec");
		expect(rec).toContain("align-items: center");
		expect(rec).toContain("grid-template-columns: var(--cp-focus-dot) minmax(0, 1fr) auto var(--cp-focus-end-col)");
		expect(section).not.toContain(".cp-focus-rec::before");
		expect(section).not.toContain("--cp-dot-y");
	});

	it("#247: the overview cards sit two equal across and keep their figures on one line, without a dl layout", () => {
		expect(cssBlock(".checkpoint-view .cp-focus-stats,")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
		expect(rule(".checkpoint-view .cp-focus-stat .cp-stat-value,\n.checkpoint-view .cp-focus-stat .cp-stat-note")).toContain("white-space: nowrap");
		for (const old of ["cp-focus-stat-count", "border-spacing", "cp-focus-figs", "cp-focus-fig-value"]) {
			expect(section, old).not.toContain(old);
		}
	});

	it("#247: the settings card lays out four steppers in one row or two by two, with no icon tiles", () => {
		const grid = rule(".checkpoint-view .cp-focus-settings-grid");
		expect(grid).toContain("grid-template-columns: repeat(4, minmax(0, 1fr))");
		expect(section).toMatch(/@container cp-focus-timer \(max-width:\s*\d+px\)\s*\{[^}]*\.cp-focus-settings-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
		const stepper = rule(".checkpoint-view .cp-focus-stepper");
		expect(stepper).toContain("grid-template-columns: var(--cp-focus-step) minmax(0, 1fr) var(--cp-focus-step)");
		expect(stepper).toContain("align-items: center");
		const step = rule(".checkpoint-view .cp-focus-step");
		expect(step).toContain("display: grid");
		expect(step).toContain("place-items: center");
		expect(step).toContain("width: var(--cp-focus-step)");
		expect(step).toContain("height: var(--cp-focus-step)");
		const value = rule(".checkpoint-view .cp-focus-value");
		expect(value).toContain("text-align: center");
		expect(value).toContain("font-variant-numeric: tabular-nums");
		expect(section).not.toContain(".cp-focus-field .cp-habit-icon");
	});
});
