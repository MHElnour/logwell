import { describe, expect, it } from "vitest";
import { css, cssBlock, cssSection, selectors } from "./styles-helpers";

// Keyboard focus is visible on the Focus page's small controls and on the status-bar item. The section's scoping and
// hygiene are checked with the other sections in layout-styles.test.ts.

const section = cssSection("M5 focus");

describe("focus stylesheet section", () => {
	it("outlines the gap buttons, the show-more button and the status-bar item on :focus-visible with variables", () => {
		for (const sel of [
			".checkpoint-view .cp-focus-gap button:focus-visible",
			".checkpoint-view .cp-focus-more:focus-visible",
			".status-bar-item.cp-focus-status:focus-visible",
		]) {
			expect(section).toContain(sel);
		}
		expect(section).toMatch(/:focus-visible[^{]*\{[^}]*outline:\s*2px solid var\(--/);
	});

	it("the status dots use the hues of the focus record and the keyboard outlines use theme variables", () => {
		expect(rule(".checkpoint-view .cp-focus-status-dot.is-completed")).toContain("background: var(--cp-green)");
		expect(rule(".checkpoint-view .cp-focus-status-dot.is-early")).toContain("background: var(--cp-blue)");
		expect(rule(".checkpoint-view .cp-focus-status-dot.is-stopped")).toContain("background: var(--cp-orange)");
		expect(rule(".checkpoint-view .cp-focus-status-dot.is-recovered")).toContain("background: var(--cp-purple)");
		expect(section).toContain("grid-template-columns: minmax(0, 1fr) 360px");
		expect(section).toContain(".checkpoint-view .cp-focus-set-head:focus-visible");
		expect(section).toContain(".checkpoint-view .cp-focus-round-more:focus-visible");
	});

	const rule = (sel: string): string => cssBlock(`${sel} {`, section);

	it("#247: the ring is 230 px with a 6 px stroke on a hairline track, uses one tone in every phase, and hides an empty bar", () => {
		expect(section).not.toContain("is-break");
		const stage = rule(".checkpoint-view .cp-focus-stage");
		expect(stage).toContain("--cp-focus-tone: var(--cp-accent);");
		expect(stage).toContain("--cp-focus-tone-soft: var(--cp-accent-soft);");
		expect(stage).toContain("--cp-focus-tone-text: var(--cp-accent-text);");
		expect(rule(".checkpoint-view .cp-focus-ring-wrap")).not.toContain("--cp-focus-tone");
		const ring = rule(".checkpoint-view .cp-focus-ring");
		expect(ring).toContain("width: min(230px, 100%)");
		expect(ring).toContain("--cp-focus-face: 46px");
		const track = rule(".checkpoint-view .cp-focus-ring-track");
		expect(track).toContain("stroke: var(--background-modifier-border)");
		expect(track).toContain("stroke-width: 6");
		const bar = rule(".checkpoint-view .cp-focus-ring-bar");
		expect(bar).toContain("stroke: var(--cp-focus-tone)");
		expect(bar).toContain("stroke-width: 6");
		expect(rule(".checkpoint-view .cp-focus-ring-bar.is-empty")).toContain("opacity: 0");
		const badge = rule(".checkpoint-view .cp-focus-phase-line");
		expect(badge).toContain("background: var(--cp-focus-tone-soft)");
		expect(badge).toContain("color: var(--cp-focus-tone-text)");
		expect(badge).toContain("text-transform: uppercase");
		expect(badge).toContain("font-size: 11px");
		expect(badge).toContain("font-weight: var(--font-semibold)");
		expect(badge).toContain("white-space: nowrap");
		expect(rule(".checkpoint-view .cp-focus-time")).toContain("font-weight: var(--font-semibold)");
		const dot = rule(".checkpoint-view .cp-focus-dot");
		expect(dot).toContain("width: 16px");
		expect(dot).toContain("height: 3px");
		expect(rule(".checkpoint-view .cp-focus-dot.is-done")).toContain("background: var(--cp-focus-tone)");
		expect(rule(".checkpoint-view .cp-focus-ctl.is-main")).toContain("background: var(--cp-focus-tone)");
		expect(rule(".checkpoint-view .cp-focus-summary-main")).toContain("color: var(--cp-focus-tone-text)");
		// A paused ring keeps the accent hue, dimmed.
		expect(rule(".checkpoint-view .cp-focus-ring-wrap.is-paused")).toContain("--cp-focus-tone: color-mix(in srgb, var(--cp-accent) 45%, transparent)");
	});

	it("the finished-set check is a disc as tall as the time, so the phase line does not move", () => {
		const check = rule(".checkpoint-view .cp-focus-check");
		expect(check).toContain("width: var(--cp-focus-face)");
		expect(check).toContain("height: var(--cp-focus-face)");
		expect(check).toContain("place-items: center");
		expect(rule(".checkpoint-view .cp-focus-time")).toContain("font-size: var(--cp-focus-face)");
	});

	it("#247: controls are a row of buttons sized by --cp-focus-ctl-h with accent primary, quiet bordered secondaries, and equal width for Pause and Resume", () => {
		const row = rule(".checkpoint-view .cp-focus-controls");
		expect(row).toContain("display: flex");
		expect(row).toContain("align-items: center");
		const ctl = rule(".checkpoint-view .cp-focus-ctl");
		expect(ctl).toContain("height: var(--cp-focus-ctl-h)");
		expect(ctl).not.toContain("min-height:");
		expect(ctl).not.toContain("height: 34px");
		expect(ctl).toContain("border: var(--border-width) solid var(--background-modifier-border)");
		expect(ctl).toContain("background: var(--cp-surface)");
		expect(ctl).toContain("white-space: nowrap");
		expect(css).toContain("--cp-focus-ctl-h: 34px;");
		const main = rule(".checkpoint-view .cp-focus-ctl.is-main");
		expect(main).toContain("background: var(--cp-focus-tone)");
		expect(main).toContain("color: var(--text-on-accent)");
		expect(rule(".checkpoint-view .cp-focus-ctl.is-toggle")).toMatch(/min-width:\s*[\d.]+(?:px|em)/);
		for (const dead of [".cp-focus-ctl-disc", ".cp-focus-ctl-cap", "--cp-focus-main-disc", ".cp-focus-bar", "--cp-focus-tile", "--cp-cal-link-h"]) {
			expect(section, dead).not.toContain(dead);
		}
		expect(rule(".checkpoint-view .cp-focus-gap button")).toContain("min-height: var(--cp-link-h)");
		expect(rule(".checkpoint-view .cp-focus-more")).toContain("min-height: var(--cp-link-h)");
	});

	it("#247: task card, recovery box and finished-set summary use the neutral card look", () => {
		const card = rule(".checkpoint-view .cp-focus-task");
		expect(card).toContain("width: min(420px, 100%)");
		expect(card).toContain("background: var(--cp-surface-elevated)");
		expect(card).toContain("border: var(--border-width) solid var(--background-modifier-border)");
		expect(card).toContain("border-radius: var(--cp-card-radius)");
		expect(rule(".checkpoint-view .cp-focus-task-label")).toContain("font-size: 11.5px");
		expect(rule(".checkpoint-view .cp-focus-task-meta")).toContain("border-top: var(--border-width) solid var(--background-modifier-border)");
		expect(rule(".checkpoint-view .cp-focus-task-meta")).toContain("font-variant-numeric: tabular-nums");
		// The look is the shared warning banner's: this rule only limits the width, so no margin may widen it.
		const banner = rule(".checkpoint-view .cp-focus-banner");
		expect(banner).toContain("width: min(420px, 100%)");
		expect(banner).toContain("box-sizing: border-box");
		expect(banner).toContain("margin: 0");
		expect(banner).not.toMatch(/(border|background|padding)[a-z-]*:/);
		expect(rule(".checkpoint-view .cp-focus-banner-title")).toContain("font-weight: var(--font-semibold)");
		expect(section).not.toMatch(/cp-focus-banner-actions|\.cp-focus-banner p\b/);
		const summary = rule(".checkpoint-view .cp-focus-summary");
		expect(summary).toContain("background: var(--cp-surface-elevated)");
		expect(summary).toContain("border: var(--border-width) solid var(--background-modifier-border)");
		expect(summary).toContain("border-radius: var(--cp-card-radius)");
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

	it("#247: a set card keeps a hairline border while its dot stays centered on the day line with a side-pane halo", () => {
		const line = rule(".checkpoint-view .cp-focus-sets::before");
		expect(line).toContain("left: calc(var(--cp-focus-axis) - var(--cp-focus-line-w) / 2)");
		expect(line).toContain("width: var(--cp-focus-line-w)");
		const dot = rule(".checkpoint-view .cp-focus-set-head::before");
		expect(dot).toContain("left: calc(var(--cp-focus-axis) - var(--cp-focus-rail) - var(--border-width) - var(--cp-focus-set-dot) / 2)");
		expect(dot).toContain("top: calc(50% - var(--cp-focus-set-dot) / 2)");
		expect(dot).toContain("box-shadow: 0 0 0 3px var(--cp-surface-pane)");
		expect(rule(".checkpoint-view .cp-focus-set-head")).toContain("position: relative");
		expect(rule(".checkpoint-view .cp-focus-sets")).toContain("padding-left: var(--cp-focus-rail)");
		const card = rule(".checkpoint-view .cp-focus-set");
		expect(card).toContain("background: var(--cp-surface-elevated)");
		expect(card).toContain("border: var(--border-width) solid var(--background-modifier-border)");
		expect(card).toContain("border-radius: var(--cp-card-radius)");
		expect(card).not.toContain("padding");
		expect(card).not.toContain("overflow: hidden");
		expect(rule(".checkpoint-view .cp-focus-set-name")).toContain("font-size: 13px");
		expect(rule(".checkpoint-view .cp-focus-set-name")).toContain("font-weight: var(--font-medium)");
		expect(rule(".checkpoint-view .cp-focus-set-meta")).toContain("font-size: 11.5px");
		expect(rule(".checkpoint-view .cp-focus-set-meta")).toContain("color: var(--text-faint)");
		expect(rule(".checkpoint-view .cp-focus-set-sum")).toContain("color: var(--cp-accent-text)");
		expect(cssBlock(".checkpoint-view .cp-focus-insights {\n\tdisplay: flex;", section)).toContain("background: var(--cp-surface-pane)");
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

	it("the status dot has one size and no halo, and the set head and legend do not restyle it", () => {
		const base = rule(".checkpoint-view .cp-focus-status-dot");
		expect(base).toContain("width: var(--cp-focus-dot)");
		expect(base).toContain("height: var(--cp-focus-dot)");
		expect(base).not.toContain("box-shadow");
		expect(selectors(section).filter((sel) => /(-set-dots|-legend) .*cp-focus-status-dot/.test(sel))).toEqual([]);
	});

	it("a round and a set head share their padding, gap and last column", () => {
		for (const grid of [rule(".checkpoint-view .cp-focus-set-head"), rule(".checkpoint-view .cp-focus-rec")]) {
			expect(grid).toContain("var(--cp-focus-end-col)");
			expect(grid).toContain("gap: 0 var(--cp-focus-col-gap)");
		}
		expect(rule(".checkpoint-view .cp-focus-set-head")).toContain("padding: 12px var(--cp-focus-set-pad)");
		expect(rule(".checkpoint-view .cp-focus-rounds")).toContain("var(--cp-focus-set-pad)");
		const rec = rule(".checkpoint-view .cp-focus-rec");
		expect(rec).toContain("align-items: center");
		expect(rec).toContain("grid-template-columns: var(--cp-focus-dot) minmax(0, 1fr) auto var(--cp-focus-end-col)");
		expect(section).not.toContain(".cp-focus-rec::before");
		expect(section).not.toContain("--cp-dot-y");
	});

	it("#247: the overview cards are two equal neutral hairline cards without tint or dl layout", () => {
		expect(rule(".checkpoint-view .cp-focus-stats")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
		const stat = rule(".checkpoint-view .cp-focus-stat");
		expect(stat).toContain("background: var(--cp-surface)");
		expect(stat).toContain("border: var(--border-width) solid var(--background-modifier-border)");
		expect(stat).toContain("border-radius: var(--cp-card-radius)");
		expect(rule(".checkpoint-view .cp-focus-stat .cp-stat-label")).toContain("font-size: 11.5px");
		expect(rule(".checkpoint-view .cp-focus-stat .cp-stat-label")).toContain("color: var(--text-faint)");
		expect(rule(".checkpoint-view .cp-focus-stat .cp-stat-value")).toContain("font-size: 18px");
		expect(rule(".checkpoint-view .cp-focus-stat .cp-stat-value")).toContain("font-weight: var(--font-semibold)");
		expect(rule(".checkpoint-view .cp-focus-stat .cp-stat-note")).toContain("font-size: 11.5px");
		expect(rule(".checkpoint-view .cp-focus-stat .cp-stat-note")).toContain("color: var(--text-muted)");
		for (const old of ["cp-focus-stat-count", "border-spacing", "cp-focus-figs", "cp-focus-fig-value"]) {
			expect(section, old).not.toContain(old);
		}
	});

	it("#247: the settings card lays out four steppers in one row or two by two, with no icon tiles", () => {
		const settings = rule(".checkpoint-view .cp-focus-settings");
		expect(settings).toContain("background: var(--cp-surface-elevated)");
		expect(settings).toContain("border: var(--border-width) solid var(--background-modifier-border)");
		expect(settings).toContain("border-radius: var(--cp-card-radius)");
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
