import { describe, expect, it } from "vitest";
import { css, cssBlock, cssSection, sectionMarks, selectors, uncommented } from "./styles-helpers";

// The stylesheet as a whole: its sections, the app breakpoints, the list column and the row parts. With thresholds
// that are too small for the pane widths, an app width of about 960 px with the details open squeezes the list
// column to about 200 px. happy-dom has no layout, so these tests read the stylesheet. The e2e spec ui.e2e.ts checks
// the real widths.

const px = (name: string): number => Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(css)![1]);
const containerQueries = (name: string): number[] =>
	[...css.matchAll(new RegExp(`@container ${name} \\(max-width: (\\d+)px\\)`, "g"))].map((m) => Number(m[1]));
const MIN_LIST = 440;

/** The sections the UI tests read, with the selectors every rule of the section starts with. */
const SECTIONS: [string, RegExp][] = [
	["M3 calendar", /^\.checkpoint-view/],
	["Release B windowed lists", /^\.checkpoint-view /],
	["M5 focus", /^(\.checkpoint-view |\.status-bar-item\.cp-focus-status)/],
	["M6 habits", /^\.checkpoint-(view|habit-dialog)/],
	["#4 dashboard block", /^(\.checkpoint-view ?|\.cm-embed-block )\.cp-block\b/],
	["Issue #6 TickTick sync", /^\.checkpoint-(view|tt-dialog)/],
	["M7 recurrence", /^\.(cp-root|checkpoint-(view|quick-add-modal)) /],
	["Settings cards", /^\.cp-settings-/],
];

describe("stylesheet sections", () => {
	it("each is present once and closed before the next one opens, and the settings cards section is the last block of the file", () => {
		const marks = sectionMarks();
		const names = marks.filter((m) => !m.end).map((m) => m.name);
		expect(new Set(names).size).toBe(names.length);
		marks.forEach((m, i) => {
			expect(m.end, m.name).toBe(i % 2 === 1);
			if (m.end) expect(marks[i - 1]!.name.startsWith(m.name), m.name).toBe(true);
		});
		expect(css.trimEnd().endsWith("/* == end Settings cards == */")).toBe(true);
	});

	it.each(SECTIONS)("%s: every rule is scoped, with no !important, no :has, no lookbehind and no hard-coded colors", (name, scope) => {
		const bare = uncommented(cssSection(name));
		expect(bare).not.toBe("");
		expect(selectors(bare).filter((s) => !scope.test(s))).toEqual([]);
		expect(bare).not.toMatch(/!important/);
		expect(bare).not.toMatch(/:has\(/);
		expect(bare).not.toMatch(/\(\?<[=!]/);
		expect(bare).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(bare).not.toMatch(/\b(rgba?|hsla?)\(/);
	});
});

describe("compatibility", () => {
	it("#246: a grid gap is written as gap, because the compatibility check reads column-gap as multi-column layout", () => {
		expect(uncommented(css)).not.toContain("column-gap");
	});
});

describe("app breakpoints", () => {
	it("the old 900 and 600 px thresholds are gone", () => {
		expect(containerQueries("cp-app")).not.toContain(900);
		expect(containerQueries("cp-app")).not.toContain(600);
	});

	it("the details pane is a drawer below 1200 px, so the list keeps at least 440 px", () => {
		const side = px("--cp-side-w");
		const details = px("--cp-details-w");
		expect(containerQueries("cp-app")).toContain(1200);
		expect(side + details + MIN_LIST).toBeLessThanOrEqual(1200);
		const q = cssBlock("@container cp-app (max-width: 1200px)");
		expect(q).toMatch(/\.cp-details-pane\s*\{[^}]*position:\s*absolute/);
		// Its close button is there at every width.
		expect(uncommented(css)).not.toMatch(/\.cp-details-close[^{}]*\{[^}]*display/);
	});

	it("#247: the phone bottom bar shows at 560 px and below with 44 px targets", () => {
		expect(containerQueries("cp-app")).toContain(560);
		const q = cssBlock("@container cp-app (max-width: 560px)");
		expect(q).toMatch(/\.cp-phone-nav\s*\{[^}]*display:\s*flex/);
		expect(q).toMatch(/\.cp-phone-nav \.cp-icon-button\s*\{[^}]*width:\s*var\(--cp-hit\)/);
		expect(q).toMatch(/\.cp-phone-nav \.cp-icon-button\s*\{[^}]*height:\s*var\(--cp-hit\)/);
	});

	it("#247: at phone width only the bottom bar keeps room for Obsidian's bar, not the page above it too", () => {
		const q = cssBlock("@container cp-app (max-width: 560px)");
		expect(q).toMatch(/\.cp-app-row\s*\{[^}]*--cp-status-bar-room:\s*0px/);
		expect(q).toMatch(/\.cp-phone-nav\s*\{[^}]*var\(--cp-status-bar-room\)/);
	});

	it("#247: the click areas of the page icons in the sidebar do not overlap", () => {
		expect(css).toMatch(/\.cp-mode-bar \.cp-icon-button::after\s*\{[^}]*width:\s*100%/);
	});

	it("the sidebar collapses behind the menu button below 800 px", () => {
		expect(containerQueries("cp-app")).toContain(800);
		const q = cssBlock("@container cp-app (max-width: 800px)");
		expect(q).toMatch(/\.cp-sidebar-pane\s*\{[^}]*display:\s*none/);
		expect(q).toMatch(/is-sidebar-open \.cp-sidebar-pane\s*\{[^}]*position:\s*absolute/);
		expect(q).toMatch(/\.cp-sidebar-toggle\s*\{[^}]*display:\s*inline-flex/);
	});

	it("keeps the mechanics the e2e specs use", () => {
		for (const cls of [".cp-details-pane", ".cp-sidebar-toggle", ".cp-sidebar-pane"]) expect(css).toContain(cls);
	});
});

describe("list column", () => {
	it("cannot collapse below a readable width inside the inline layout", () => {
		expect(cssBlock(".checkpoint-view .cp-main {")).toMatch(/min-width:\s*min\(440px,\s*100%\)/);
	});

	it("is a size container, so rows adapt to the list width and not the window", () => {
		const main = cssBlock(".checkpoint-view .cp-main {");
		expect(main).toMatch(/container-type:\s*inline-size/);
		expect(main).toMatch(/container-name:\s*cp-list/);
	});

	it("a row has no fixed height and keeps a minimum hit height", () => {
		const row = cssBlock(".checkpoint-view .cp-task-row {");
		expect(row).toMatch(/min-height:\s*var\(--cp-hit\)/);
		expect(row).not.toMatch(/(^|[\s;])height:/);
		expect(css).not.toContain("--cp-row-h");
		// The matrix frames the same row as a card and the drag ghost copies it: both take the row's natural height.
		expect(cssBlock(".checkpoint-view .cp-matrix-q .cp-task-row {")).not.toMatch(/(^|[\s;])height:/);
		expect(cssBlock(".checkpoint-view .cp-matrix-ghost {")).not.toMatch(/(^|[\s;])height:/);
		for (const token of ["--cp-row-pad-y", "--cp-row-date-size", "--cp-row-meta-size", "--cp-row-meta-icon"]) expect(css, token).toContain(`${token}: `);
	});

	it("the title shrinks to an ellipsis and the date never shrinks, so the date stays inside the row", () => {
		const t = cssBlock(".checkpoint-view .cp-task-title {");
		expect(t).toMatch(/min-width:\s*0/);
		expect(t).toMatch(/text-overflow:\s*ellipsis/);
		expect(t).toMatch(/overflow:\s*hidden/);
		expect(cssBlock(".checkpoint-view .cp-task-body {")).toMatch(/min-width:\s*0/);
		expect(cssBlock(".checkpoint-view .cp-task-top > .cp-meta-date {")).toMatch(/flex:\s*none/);
	});

	it("the second line wraps and nothing is hidden by width", () => {
		const meta = cssBlock(".checkpoint-view .cp-task-meta {");
		expect(meta).toMatch(/flex-wrap:\s*wrap/);
		expect(meta).toMatch(/min-width:\s*0/);
		expect(meta).not.toMatch(/overflow:\s*hidden/);
		// No mark is hidden when the list narrows: no container query on the list, no `display: none` on a mark.
		expect(containerQueries("cp-list")).toEqual([]);
		expect(uncommented(css)).not.toMatch(/(\.cp-meta-[\w-]+|\.cp-task-meta)[^{}]*\{[^}]*display:\s*none/);
	});

	it("#247: calm task rows have no visible rest border, matching 1px selected border, quiet hover, and shared Matrix/Trash row styling", () => {
		const bare = uncommented(css);
		const row = cssBlock(".checkpoint-view .cp-task-row {");
		expect(row).toMatch(/border:\s*1px solid transparent/);
		expect(row).toMatch(/border-radius:\s*var\(--cp-row-radius\)/);
		expect(row).not.toMatch(/border-bottom/);
		expect(cssBlock(".checkpoint-view .cp-task-row:hover {")).toMatch(/background:\s*var\(--background-modifier-hover\)/);
		const sel = cssBlock(".checkpoint-view .cp-task-row.is-selected {");
		expect(sel).toMatch(/background:\s*var\(--cp-active-bg\)/);
		expect(sel).toMatch(/border-color:\s*var\(--cp-accent-border\)/);
		const matrixRow = cssBlock(".checkpoint-view .cp-matrix-q .cp-task-row {");
		expect(matrixRow).not.toMatch(/border-color|background/);
		expect(bare).not.toContain(".cp-matrix-q .cp-task-row.is-selected");
		// Trash shares the row's own rules instead of a copy.
		expect(bare).toMatch(/\.cp-trash-entry,\s*\.checkpoint-view \.cp-task-row \{/);
		expect(bare).toMatch(/\.cp-trash-entry:hover,\s*\.checkpoint-view \.cp-task-row:hover \{/);
		expect(cssBlock(".checkpoint-view .cp-trash-entry {")).not.toMatch(/border|padding/);
	});

	it("#247: every switch shares one .cp-segmented style block, with 44 px touch targets, and old switch styles are removed", () => {
		const bare = uncommented(css);
		const seg = cssBlock(".cp-root .cp-segmented {");
		expect(seg).toMatch(/background:\s*var\(--cp-seg-bg\)/);
		const btn = cssBlock(".cp-root .cp-segmented > button {");
		expect(btn).toMatch(/white-space:\s*nowrap/);
		expect(btn).toMatch(/height:\s*var\(--cp-control-h\)/);
		expect(cssBlock(".cp-root .cp-segmented > button::after,")).toMatch(/var\(--cp-hit\)/);
		expect(cssBlock('.cp-root .cp-segmented > button[aria-pressed="true"],')).toMatch(/background:\s*var\(--cp-seg-active\)/);
		for (const old of [".cp-mode-switch", ".cp-mode-button", ".cp-cal-mode", ".cp-cal-mode-btn"]) {
			expect(bare, old).not.toContain(old);
		}
		// In a popover the switch is as high as a field, which is a full touch target on touch and mobile.
		expect(cssBlock(".cp-root .cp-pop .cp-segmented {")).toMatch(/height:\s*var\(--cp-details-field\)/);
		expect(cssBlock(".cp-root .cp-pop .cp-segmented > button::after {")).toMatch(/inset:\s*-2px 0/);
		for (const touch of ["body.is-mobile .cp-root,", "@media (pointer: coarse) {"]) {
			expect(cssBlock(touch), touch).toMatch(/--cp-details-field:\s*var\(--cp-hit\)/);
		}
		// The Date / Duration switch of Quick Add sits in its own header outside the scrolling body; the repeat editor's switches have none.
		expect(cssBlock(".cp-root .cp-date-pop-head {")).toMatch(/flex:\s*0 0 auto/);
	});
});

describe("view header", () => {
	it("the title does not shrink, so 'Today' is never cut to 'To…'", () => {
		const t = cssBlock(".checkpoint-view .cp-main-title {");
		expect(t).toMatch(/flex:\s*0 0 auto/);
		// A very long list name may still ellipsize, but only against the whole header width.
		expect(t).toMatch(/max-width:\s*100%/);
	});

	it("the search field shrinks to 120 px and the header wraps before anything else shrinks", () => {
		const s = cssBlock(".checkpoint-view .cp-view-search {");
		expect(s).toMatch(/min-width:\s*120px/);
		expect(s).toMatch(/flex:\s*1 1 120px/);
		expect(cssBlock(".checkpoint-view .cp-main-header {")).toMatch(/flex-wrap:\s*wrap/);
	});
});

describe("Data page", () => {
	it("#261: the export and import buttons wrap, so none runs off a narrow screen", () => {
		expect(cssBlock(".checkpoint-view .cp-data-actions")).toContain("flex-wrap: wrap");
	});
});

describe("task checkbox", () => {
	// Obsidian's check mark is a :after offset by -1px, which assumes a 1 px border.
	it("offsets the check mark by the border width so it is centered", () => {
		const own = cssBlock(".checkpoint-view .cp-task-checkbox:checked:after");
		expect(own).toMatch(/top:\s*calc\(-1 \* var\(--cp-cb-border\)\)/);
		expect(own).toMatch(/inset-inline-start:\s*calc\(-1 \* var\(--cp-cb-border\)\)/);
		expect(cssBlock(".checkpoint-view .cp-task-checkbox {")).toMatch(/border-width:\s*var\(--cp-cb-border\)/);
		expect(own).not.toContain("!important");
	});
});

describe("completed titles", () => {
	it("a completed title is not struck through in a row, a card or the details subtask list, only faint", () => {
		for (const rule of [
			".checkpoint-view .cp-task-row.is-completed .cp-task-title {",
			".checkpoint-view .cp-board-item.is-completed .cp-board-title {",
			".checkpoint-view .cp-subtasks li.is-completed .cp-link-button {",
		]) {
			const block = cssBlock(rule);
			expect(block, rule).not.toMatch(/text-decoration/);
			expect(block, rule).toMatch(/color:\s*var\(--text-(faint|muted)\)/);
		}
	});
});

describe("task row tag", () => {
	it("is tinted text, not a pill, and ellipsized when longer than the line", () => {
		const rule = cssBlock(".checkpoint-view .cp-meta-tag {");
		expect(rule).toMatch(/color:\s*var\(--cp-hue-text/);
		expect(rule).not.toMatch(/background|border/);
		expect(cssBlock(".checkpoint-view .cp-task-meta > * {")).toMatch(/text-overflow:\s*ellipsis/);
	});
});

describe("group headings", () => {
	it("a past date's heading and its overdue label are red", () => {
		expect(cssBlock(".checkpoint-view .cp-task-group > .cp-group-heading.is-overdue {")).toMatch(/color:\s*var\(--cp-red-text\)/);
		expect(cssBlock(".checkpoint-view .cp-group-heading .cp-group-overdue {")).toMatch(/color:\s*var\(--cp-red-text\)/);
	});
});

describe("details pane", () => {
	it("#247: the details pane scrolls its middle only, is a min(360px, 94%) drawer from 561 to 1200px, and full width at 560px and below", () => {
		const pane = cssBlock(".checkpoint-view .cp-details-pane {");
		// Its middle scrolls; the top line and the footer stay.
		expect(pane).toMatch(/overflow:\s*hidden/);
		expect(cssBlock(".checkpoint-view .cp-details-scroll {")).toMatch(/overflow-x:\s*hidden;\s*overflow-y:\s*auto/);
		expect(cssBlock(".checkpoint-view .cp-details-scroll {")).toMatch(/scrollbar-width:\s*none/);
		for (const fixed of [".cp-details-top", ".cp-details-foot"]) expect(cssBlock(`.checkpoint-view ${fixed} {`), fixed).toMatch(/flex:\s*none/);
		const q1200 = cssBlock("@container cp-app (max-width: 1200px)");
		expect(q1200).toMatch(/\.cp-details-pane\s*\{[^}]*width:\s*min\(360px,\s*94%\)/);
		const q560 = cssBlock("@container cp-app (max-width: 560px)");
		expect(q560).toMatch(/\.cp-details-pane\s*\{[^}]*width:\s*100%/);
		expect(q560).toMatch(/\.cp-details-pane\s*\{[^}]*left:\s*0/);
		expect(css).toMatch(/\.cp-calendar \.cp-details-pane\s*\{[^}]*top:\s*var\(--cp-cal-drawer-top/);
	});

	it("#247: details top row keeps action buttons visible, shrinks the date chip with ellipsis, and keeps non-overlapping click areas", () => {
		expect(cssBlock(".checkpoint-view .cp-details-top-actions {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-due-chip {")).toMatch(/min-width:\s*0/);
		const textRule = cssBlock(".checkpoint-view .cp-due-chip-text {");
		expect(textRule).toMatch(/overflow:\s*hidden/);
		expect(textRule).toMatch(/text-overflow:\s*ellipsis/);
		expect(cssBlock(".checkpoint-view .cp-due-chip > .cp-icon {")).toMatch(/flex:\s*none/);
		const after = cssBlock(".checkpoint-view .cp-details .cp-icon-button::after {");
		expect(after).toMatch(/width:\s*100%/);
		expect(after).toMatch(/height:\s*100%/);
		// Tablets carry is-mobile too, so the mobile block covers them.
		const mobile = cssBlock("body.is-mobile .cp-root,\nbody.is-mobile .checkpoint-icon-picker,\nbody.is-mobile .cp-theme {");
		const coarse = cssBlock(".cp-root,", cssBlock("@media (pointer: coarse)"));
		for (const block of [mobile, coarse]) {
			for (const size of ["btn", "field", "tool", "clear-btn", "action", "line"]) expect(block, size).toMatch(new RegExp(`--cp-details-${size}:\\s*var\\(--cp-hit\\)`));
			expect(block).toMatch(/--cp-details-row:\s*max\(var\(--cp-hit\),/);
			// What shows on hover is always there on a touch screen.
			expect(block).toMatch(/--cp-details-quiet:\s*1/);
		}
	});

	const BOXES = ".checkpoint-view .cp-details-fields,\n.checkpoint-view .cp-subtasks li,\n.checkpoint-view .cp-note-card {";

	it("#349: a long value of a property, such as a repeat with the zone of its time, stays on one line and is cut with an ellipsis", () => {
		expect(cssBlock(".checkpoint-view .cp-details .cp-prop-hit,")).toMatch(/white-space:\s*nowrap/);
		const value = cssBlock(".checkpoint-view .cp-prop-value {");
		for (const cut of [/flex:\s*1 1 0/, /min-width:\s*0/, /overflow:\s*hidden/, /text-overflow:\s*ellipsis/]) expect(value).toMatch(cut);
		expect(value).not.toMatch(/white-space/);
	});

	it("#247: a property is one line of a card: one height for all, one column for the values, and a popover the card does not cut", () => {
		expect(cssBlock(".checkpoint-view .cp-prop {")).toMatch(/[\s;]height:\s*var\(--cp-details-row\)/);
		// The hairline is inside the line's height, and the button gives way to it.
		expect(cssBlock(".checkpoint-view .cp-prop {")).toMatch(/box-sizing:\s*border-box/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-prop-hit {")).toMatch(/[\s;]height:\s*100%/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-quiet-row {\n\twidth")).toMatch(/[\s;]height:\s*var\(--cp-details-row\)/);
		// The popover of a line is inside it: the card must not cut it.
		expect(cssBlock(BOXES)).not.toMatch(/overflow/);
		expect(cssBlock(".checkpoint-view .cp-prop-label {")).toMatch(/flex:\s*none;\s*width:\s*var\(--cp-details-label\)/);
		expect(cssBlock(".checkpoint-view .cp-details {")).toMatch(/--cp-details-label:\s*[\d.]+em/);
		const value = cssBlock(".checkpoint-view .cp-prop-value {");
		for (const cut of [/min-width:\s*0/, /overflow:\s*hidden/, /text-overflow:\s*ellipsis/]) expect(value).toMatch(cut);
	});

	it("#247: the subtasks stand one under another, each as high as a property's line", () => {
		expect(cssBlock(".checkpoint-view .cp-subtasks {")).toMatch(/flex-direction:\s*column/);
		const box = cssBlock(".checkpoint-view .cp-subtasks li {");
		expect(box).toMatch(/box-sizing:\s*border-box/);
		expect(box).toMatch(/[\s;]height:\s*var\(--cp-details-row\)/);
	});

	it("#247: a field of a popover has the view's focus ring, inside it, and one that is wrong the same in red", () => {
		const ring = (state: string) => cssBlock(`.cp-root .cp-pop .cp-details-field${state} {`);
		expect(ring(":focus-within")).toMatch(/outline:\s*2px solid var\(--cp-accent\);\s*outline-offset:\s*-2px/);
		expect(ring(".is-bad")).toMatch(/outline:\s*2px solid var\(--text-error\);\s*outline-offset:\s*-2px/);
	});

	it("#247: the clear button has a place of its own that the value does not reach, and shows on hover and focus", () => {
		expect(cssBlock(".checkpoint-view .cp-prop.has-clear .cp-prop-hit {")).toMatch(/padding-right:\s*calc\(var\(--cp-details-clear-btn\) \+ 8px\)/);
		const clear = cssBlock(".checkpoint-view .cp-prop > .cp-prop-clear {");
		expect(clear).toMatch(/position:\s*absolute/);
		expect(clear).toMatch(/opacity:\s*var\(--cp-details-quiet\)/);
		expect(cssBlock(".checkpoint-view .cp-prop:hover > .cp-prop-clear,\n.checkpoint-view .cp-prop:focus-within > .cp-prop-clear {")).toMatch(/opacity:\s*1/);
	});

	it("#247: a line's popover is as wide as its line, and a long option ends in an ellipsis", () => {
		const pop = cssBlock(".checkpoint-view .cp-pop.cp-line-pop {");
		expect(pop).toMatch(/width:\s*var\(--cp-pop-anchor-w, 100%\)/);
		expect(pop).toMatch(/flex-direction:\s*column/);
		const label = cssBlock(".cp-root .cp-opt-label {");
		for (const cut of [/min-width:\s*0/, /overflow:\s*hidden/, /text-overflow:\s*ellipsis/]) expect(label).toMatch(cut);
	});

	it("#247: Quick Add's All fields is one line per field, without a field grid", () => {
		const bare = uncommented(css);
		const fields = cssBlock(".checkpoint-quick-add-modal .cp-quick-add-fields {");
		expect(fields).not.toMatch(/grid-template-columns/);
		expect(containerQueries("cp-qa-fields")).toEqual([]);
		expect(bare).not.toContain(".cp-field-row");
		const line = cssBlock(".checkpoint-quick-add-modal .cp-quick-add-fields > .cp-field {");
		expect(line).toMatch(/display:\s*flex/);
		expect(line).toMatch(/flex-wrap:\s*nowrap/);
		const repeat = cssBlock(".checkpoint-quick-add-modal .cp-quick-add-fields > .cp-repeat-field {");
		expect(repeat).toMatch(/display:\s*grid/);
		expect(repeat).toMatch(/grid-template-columns:\s*auto minmax\(0,\s*1fr\)/);
		expect(cssBlock(".checkpoint-quick-add-modal .cp-pop.cp-repeat-pop.is-inline {")).toMatch(/grid-column:\s*1 \/ -1/);
		expect(cssBlock(".checkpoint-quick-add-modal .cp-field-control {")).toMatch(/flex-wrap:\s*nowrap/);
		expect(cssBlock(".checkpoint-quick-add-modal .cp-field-date .cp-field-control {")).toMatch(/flex-wrap:\s*wrap/);
	});

	it("#247: All fields keeps Obsidian's dropdown arrow on List and hides the picker button of a disabled time", () => {
		const shared = cssBlock('.checkpoint-quick-add-modal .cp-quick-add-fields input:is([type="date"], [type="time"], [type="number"], [type="text"]),');
		expect(shared).not.toMatch(/(^|[\s;])padding:/);
		const select = cssBlock(".checkpoint-quick-add-modal .cp-quick-add-fields select.dropdown {");
		expect(select).not.toMatch(/(^|[\s;])padding:/);
		expect(select).not.toMatch(/padding-(right|inline-end):/);
		// Hover and focus never wipe Obsidian's arrow background-image.
		expect(cssBlock('.checkpoint-quick-add-modal .cp-quick-add-fields select.dropdown:focus,')).not.toMatch(/(^|[\s;])background:/);
		expect(cssBlock('.checkpoint-quick-add-modal .cp-quick-add-fields input:is([type="date"], [type="time"]) {')).toMatch(/width:\s*auto/);
		expect(cssBlock('.checkpoint-quick-add-modal .cp-quick-add-fields input[type="time"]:disabled::-webkit-calendar-picker-indicator {')).toMatch(/display:\s*none/);
	});

	it("#247: the card of the add bar shows that it has the focus", () => {
		expect(cssBlock(".cp-root .cp-qa-card:focus-within {")).toMatch(/border-color:\s*var\(--cp-accent-border\)/);
	});

	it("#247: Quick Add chips keep a 44 px remove target on touch, yield the hint before the name, and drop dead compact rules", () => {
		const bare = uncommented(css);
		expect(bare).not.toContain(".is-compact");
		const mobile = cssBlock("body.is-mobile .cp-root,\nbody.is-mobile .checkpoint-icon-picker,\nbody.is-mobile .cp-theme {");
		const coarse = cssBlock(".cp-root,", cssBlock("@media (pointer: coarse)"));
		for (const block of [mobile, coarse]) {
			const h = Number(/--cp-qa-chip-h:\s*(\d+)px/.exec(block)?.[1]);
			const reach = Number(/--cp-qa-chip-reach:\s*(\d+)px/.exec(block)?.[1]);
			const gap = Number(/--cp-qa-chip-gap:\s*(\d+)px/.exec(block)?.[1]);
			expect(h - 2 + 2 * reach).toBeGreaterThanOrEqual(44);
			expect(gap).toBeGreaterThanOrEqual(2 * reach);
		}
		const labelShrink = Number(/flex:\s*0\s+(\d+)\s+auto/.exec(cssBlock(".cp-root .cp-qa-chip-label,"))?.[1]);
		const hintShrink = Number(/flex:\s*0\s+(\d+)\s+auto/.exec(cssBlock(".cp-root .cp-qa-chip-hint {"))?.[1]);
		expect(hintShrink).toBeGreaterThan(labelShrink * 100);
	});

	it("#247: in a popover the rows and Back align left, only a choice is a block, and the month rules are in one place", () => {
		const row = cssBlock(".cp-root .cp-pop .cp-pop-row,");
		expect(row).toMatch(/justify-content:\s*flex-start/);
		const rowHeader = css.slice(css.indexOf(".cp-root .cp-pop .cp-pop-row,"), css.indexOf("{", css.indexOf(".cp-root .cp-pop .cp-pop-row,")));
		expect(rowHeader).toContain(".cp-pop-back");
		expect(rowHeader).not.toContain(".cp-pop-choice");
		expect(cssBlock(".cp-root .cp-pop .cp-pop-choice {")).toMatch(/display:\s*block/);
		// All month rules live in one .cp-month set, with no duplicate standalone .cp-cal-head / .cp-cal-day rules.
		const bare = uncommented(css);
		expect(bare).not.toMatch(/\.(cp-root|checkpoint-(view|quick-add-modal))\s+\.cp-cal-(head|wd)(?![\w-])/);
		expect(bare).not.toMatch(/\.(cp-root|checkpoint-(view|quick-add-modal))\s+\.cp-pop\s+\.cp-cal-(day|nav)(?![\w-])/);
	});

	it("#247: the lengths of the Duration popover share its width, also with a larger font", () => {
		expect(cssBlock(".checkpoint-view .cp-duration {")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
		const btn = cssBlock(".checkpoint-view .cp-line-pop .cp-duration .cp-dur-btn {");
		expect(btn).toMatch(/min-width:\s*0/);
		expect(btn).toMatch(/white-space:\s*nowrap/);
		// The Minutes input gives way by the rule of every field of a popover.
		expect(cssBlock(".cp-root .cp-pop .cp-details-field input:is([type=\"text\"], [type=\"time\"]) {")).toMatch(/min-width:\s*0/);
	});

	it("#247: the foot's two buttons are one height with their words on one line, and Delete stands at the far edge", () => {
		const shared = cssBlock(".checkpoint-view .cp-details .cp-tint-button,\n.checkpoint-view .cp-details .cp-delete-button {");
		expect(shared).toMatch(/[\s;]height:\s*var\(--cp-details-btn\)/);
		expect(shared).toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-delete-button {\n\tmargin-left")).toMatch(/margin-left:\s*auto/);
	});

	it("#247: a subtask's title has the normal weight, also where Obsidian makes buttons heavier", () => {
		expect(cssBlock(".checkpoint-view .cp-subtasks .cp-link-button {")).toMatch(/font-weight:\s*var\(--font-normal\)/);
	});

	it("#247: no rule is left for the old class names of the pane", () => {
		expect(css).not.toMatch(/cp-focus-total-word|cp-foot\b|cp-list-button/);
	});

	it("#247: a finished task's box is filled with the accent, stronger on hover, with its mark in the color on an accent", () => {
		const box = cssBlock(".checkpoint-view .cp-task-checkbox {");
		expect(box).toMatch(/--checkbox-color:\s*var\(--cp-accent\);/);
		expect(box).toMatch(/--checkbox-color-hover:\s*color-mix\(in srgb, var\(--cp-accent\) 85%, var\(--text-normal\)\)/);
		expect(box).toMatch(/--checkbox-marker-color:\s*var\(--text-on-accent\)/);
	});

	/** The one rule that cuts a long name; its first selector finds it. */
	const CLIP = ".checkpoint-view .cp-details .cp-link-button,";

	it.each([
		["the title of a subtask, a parent or a task with the same note", ".checkpoint-view .cp-details .cp-link-button"],
		["a long path on the relink button", ".checkpoint-view .cp-tint-button > span:not(.cp-icon)"],
		["a long tag in its pill", ".checkpoint-view .cp-details .cp-tag-pill-name"],
	])("#247: %s ends in an ellipsis on one line", (_name, selector) => {
		const rule = cssBlock(CLIP);
		const start = css.indexOf(CLIP);
		expect(selectors(css.slice(start, css.indexOf("{", start) + 1))).toContain(selector);
		// Block, because Obsidian lays a button out as a centred flex box, which has no ellipsis.
		expect(rule).toMatch(/display:\s*block/);
		expect(rule).toMatch(/min-width:\s*0/);
		expect(rule).toMatch(/max-width:\s*100%/);
		expect(rule).toMatch(/overflow:\s*hidden/);
		expect(rule).toMatch(/white-space:\s*nowrap/);
		expect(rule).toMatch(/text-overflow:\s*ellipsis/);
	});

	it("#247: Subtask of and the parent's title share one line", () => {
		const line = cssBlock(".checkpoint-view .cp-parent-link {");
		expect(line).toMatch(/display:\s*flex/);
		expect(line).toMatch(/white-space:\s*nowrap/);
	});

	it("#247: a missing note's long path breaks inside the pane", () => {
		expect(cssBlock(".checkpoint-view .cp-description.is-missing p {")).toMatch(/overflow-wrap:\s*anywhere/);
	});

	it("#247: a long tag keeps its pill inside the pane with the remove button whole, and a hint naming it breaks", () => {
		const pill = cssBlock(".checkpoint-view .cp-tag-pill {");
		expect(pill).toMatch(/box-sizing:\s*border-box/);
		expect(pill).toMatch(/min-width:\s*0/);
		expect(pill).toMatch(/max-width:\s*100%/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-tag-remove {")).toMatch(/flex:\s*none/);
		const hint = cssBlock(".checkpoint-view .cp-details-field-hint {");
		expect(hint).toMatch(/overflow-wrap:\s*anywhere/);
	});

	it("#247: the tag pills of the details wrap, centered on their line, by rules of their own", () => {
		const line = cssBlock(".checkpoint-view .cp-details .cp-tag-pills {");
		expect(line).toMatch(/display:\s*flex/);
		expect(line).toMatch(/flex-wrap:\s*wrap/);
		expect(line).toMatch(/align-items:\s*center/);
	});

	it("#268: the fold button lies over the # slot of its row, and a long name is cut before the hidden count", () => {
		const row = cssBlock(".checkpoint-view .cp-tag-row {");
		expect(row).toMatch(/position:\s*relative/);
		expect(row).not.toMatch(/flex-wrap/);
		const fold = cssBlock(".checkpoint-view .cp-tag-fold {");
		expect(fold).toMatch(/position:\s*absolute/);
		expect(fold).toMatch(/height:\s*100%/);
		expect(cssBlock(".checkpoint-view .cp-sidebar-item.has-hidden .cp-sidebar-label {")).toMatch(/flex:\s*0 1 auto/);
		expect(cssBlock(".checkpoint-view .cp-tag-hidden {")).toMatch(/flex:\s*none/);
	});

	it("#268: a child list keeps the list's gap under its parent, and the first line still starts under the parent's #", () => {
		expect(cssBlock(".checkpoint-view .cp-tag-children {")).toMatch(/margin-top:\s*2px/);
		const first = cssBlock(".checkpoint-view .cp-tag-children > .cp-tag-node:first-child::before {");
		expect(first).toMatch(/top:\s*calc\(\(var\(--cp-side-icon\) - var\(--cp-side-row\)\) \/ 2 - 2px\)/);
		const tree = cssSection("0.3.0 tag tree");
		expect(tree.match(/solid var\(--background-modifier-border-hover\)/g)).toHaveLength(2);
		expect(tree).not.toMatch(/var\(--background-modifier-border\)/);
		// Tags have one level of children.
		expect(tree).not.toContain(".cp-tag-children .cp-tag-children");
	});

	it("#268: a sidebar row centres the capital height of its texts, and a long name is cut without cutting its descenders", () => {
		const trimmed = ".checkpoint-view .cp-sidebar-label,\n.checkpoint-view .cp-tag-hidden,\n.checkpoint-view .cp-sidebar-item .cp-count {";
		expect(cssBlock(trimmed)).toMatch(/text-box:\s*trim-both cap alphabetic;/);
		const label = cssBlock(".checkpoint-view .cp-sidebar-label {");
		expect(label).toMatch(/overflow-x:\s*clip;/);
		expect(label).toMatch(/overflow-y:\s*visible;/);
		expect(label).not.toMatch(/overflow:\s*hidden/);
		expect(label).toMatch(/text-overflow:\s*ellipsis/);
		expect(label).toMatch(/white-space:\s*nowrap/);
	});

	it("#247: the title has no round corners, which would cut into its first letters on a phone", () => {
		expect(cssBlock(".checkpoint-view .cp-details-title {")).toMatch(/border-radius:\s*0;/);
	});

	it("#247: the date editor fits a narrow pane and a touch screen, and its last line stays in sight", () => {
		const month = ".cp-root .cp-pop .cp-month";
		// Only the window limits its height; what is over scrolls, under the line with OK.
		expect(cssBlock(".cp-root .cp-pop {")).toMatch(/max-height:\s*var\(--cp-pop-max, none\)/);
		expect(cssBlock(".cp-root .cp-pop-foot {")).toMatch(/position:\s*sticky;[^}]*bottom:\s*0;/);
		// Each quick pick is at least as wide as its words, on one line.
		expect(cssBlock(".checkpoint-view .cp-date-editor .cp-quick {")).toMatch(/grid-auto-columns:\s*minmax\(max-content, 1fr\)/);
		expect(cssBlock(".checkpoint-view .cp-date-editor-pop .cp-date-editor .cp-quick-btn {")).toMatch(/white-space:\s*nowrap/);
		// 32 px and nothing around it, or 36 px and 4 px around it where a field is 44 px high.
		const day = cssBlock(`${month} .cp-cal-day {`);
		expect(day).toMatch(/--cp-day-room:\s*calc\(\(var\(--cp-details-field\) - 32px\) \/ 3\)/);
		expect(day).toMatch(/[\s;]height:\s*calc\(32px \+ var\(--cp-day-room\)\)/);
		expect(cssBlock(".cp-root .cp-month .cp-cal-day::after {")).toMatch(/inset:\s*calc\(-1 \* var\(--cp-day-room\)\)/);
		expect(cssBlock(`${month} .cp-cal-nav button {`)).toMatch(/width:\s*var\(--cp-details-tool\);\s*height:\s*var\(--cp-details-tool\)/);
		for (const button of [".checkpoint-view .cp-pop .cp-pop-foot .cp-small-action {", ".cp-root .cp-pop .cp-pop-foot .cp-pop-ok {"])
			expect(cssBlock(button), button).toMatch(/[\s;]height:\s*var\(--cp-details-btn\)/);
	});

	it.each([".cp-root .cp-repeat-custom {", ".cp-root .cp-opts {"])(
		"#247: the grid %s has one column no wider than the picker, so a long rule cannot widen it",
		(head) => {
			expect(cssBlock(head)).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
		},
	);

	it("#247: a section's heading and its actions share one line", () => {
		const heading = cssBlock(".checkpoint-view .cp-details .cp-section-heading {");
		expect(heading).toMatch(/display:\s*flex/);
		expect(heading).toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-small-action {")).toMatch(/flex:\s*none/);
	});

	it("#247: a button of the pane keeps its own padding on a tablet, where Obsidian's rule for buttons wins over two classes", () => {
		const own = ["cp-due-chip", "cp-prop-hit", "cp-quiet-row", "cp-small-action", "cp-tint-button", "cp-link-button", "cp-tag-remove", "cp-add-tag", "cp-delete-button", "cp-prop-clear"];
		const rules = [...uncommented(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /(^|[\s;])padding:/.test(m[2]!)).flatMap((m) => selectors(`${m[1]!}{`));
		for (const name of own) {
			const strongest = rules.filter((s) => new RegExp(`\\.${name}(:not\\([^)]*\\))?$`).test(s)).map((s) => s.match(/\.[\w-]+/g)!.length);
			expect(Math.max(0, ...strongest), name).toBeGreaterThanOrEqual(3);
		}
	});
});

describe("board and matrix styles", () => {
	it("#247: board columns and Add section share --cp-board-col-w (280px), quiet surface, full height, and CSS dots", () => {
		const bare = uncommented(css);
		expect(px("--cp-board-col-w")).toBe(280);
		expect(cssBlock(".checkpoint-view .cp-board-scroll {")).toMatch(/align-items:\s*stretch/);
		expect(cssBlock(".checkpoint-view .cp-board-scroll {")).toMatch(/gap:\s*14px/);
		const col = cssBlock(".checkpoint-view .cp-board-col {");
		expect(col).toMatch(/flex:\s*0 0 var\(--cp-board-col-w\)/);
		expect(col).toMatch(/width:\s*var\(--cp-board-col-w\)/);
		expect(col).toMatch(/background:\s*var\(--cp-surface-pane\)/);
		expect(col).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		const addCol = cssBlock(".checkpoint-view .cp-board-add-col {");
		expect(addCol).toMatch(/flex:\s*0 0 var\(--cp-board-col-w\)/);
		expect(addCol).toMatch(/width:\s*var\(--cp-board-col-w\)/);
		// Dot drawn in CSS with the semantic colors; titles stay normal text color.
		expect(cssBlock(".checkpoint-view .cp-board-col-head::before {")).toMatch(/border-radius:\s*50%/);
		expect(cssBlock(".checkpoint-view .cp-board-col.is-overdue {")).toMatch(/--cp-board-dot:\s*var\(--cp-red\)/);
		expect(cssBlock(".checkpoint-view .cp-board-col.is-today {")).toMatch(/--cp-board-dot:\s*var\(--cp-blue\)/);
		expect(cssBlock(".checkpoint-view .cp-board-col.is-tomorrow {")).toMatch(/--cp-board-dot:\s*var\(--cp-orange\)/);
		const title = cssBlock(".checkpoint-view .cp-board-col-title {");
		expect(title).toMatch(/font-size:\s*14px/);
		expect(title).toMatch(/font-weight:\s*600/);
		expect(title).toMatch(/color:\s*var\(--text-normal\)/);
		expect(bare).not.toMatch(/\.cp-board-col\.is-(overdue|today|tomorrow)\s+\.cp-board-col-title/);
	});

	it("#335: the copy of a dragged card is fixed, so it neither scrolls away from the pointer nor makes a scroller longer", () => {
		for (const ghost of [".checkpoint-view .cp-matrix-ghost {", ".checkpoint-view .cp-board-ghost,"]) expect(cssBlock(ghost)).toMatch(/position: fixed;\s*top: 0;\s*left: 0;/);
	});

	it("#247: board cards use --cp-surface, --cp-card-shadow, a single selected border, first-line checkbox, aligned subtasks, and a foot hairline that a nested subtask does not have", () => {
		expect(css).toContain("--cp-card-shadow: 0 1px 2px var(--background-modifier-box-shadow);");
		const card = cssBlock(".checkpoint-view .cp-board-card {");
		expect(card).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(card).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(card).toMatch(/box-shadow:\s*var\(--cp-card-shadow\)/);
		expect(cssBlock(".checkpoint-view .cp-board-ghost,")).toMatch(/box-shadow:\s*var\(--cp-popover-shadow\)/);
		expect(cssBlock(".checkpoint-view .cp-board-card:hover {")).toMatch(/border-color:\s*var\(--background-modifier-border-hover\)/);
		expect(cssBlock(".checkpoint-view .cp-board-card.is-selected {")).toMatch(/border-color:\s*var\(--cp-accent-border\)/);
		const item = cssBlock(".checkpoint-view .cp-board-item {");
		expect(item).not.toMatch(/(^|[\s;])border:/);
		expect(cssBlock(".checkpoint-view .cp-board-item.is-selected {")).toMatch(/background:\s*var\(--cp-active-bg\)/);
		expect(cssBlock(".checkpoint-view .cp-board-item.is-selected {")).not.toMatch(/border-color/);
		expect(cssBlock(".checkpoint-view .cp-board-line {")).toMatch(/align-items:\s*flex-start/);
		const title = cssBlock(".checkpoint-view .cp-board-title {");
		expect(title).toMatch(/font-size:\s*13\.5px/);
		expect(title).toMatch(/font-weight:\s*500/);
		expect(cssBlock(".checkpoint-view .cp-board-foot {")).toMatch(/border-top:/);
		expect(cssBlock(".checkpoint-view .cp-board-item.is-sub > .cp-board-meta {")).not.toMatch(/border-top:/);
		// A subtask's checkbox starts where the parent's title text does: the item's side padding (12px), less the
		// subtask's border (1px) and padding (8px), is the 3px beside the checkbox and its gap.
		expect(item).toMatch(/padding:\s*10px 12px/);
		const sub = cssBlock(".checkpoint-view .cp-board-item.is-sub {");
		expect(sub).toMatch(/padding:\s*6px 8px/);
		expect(sub).toMatch(/border:\s*1px solid transparent/);
		expect(cssBlock(".checkpoint-view .cp-board-subs {")).toMatch(/padding:\s*4px 6px 6px calc\(var\(--cp-cb\) \+ var\(--size-4-2\) \+ 3px\)/);
		// Cards have no fold arrow: nothing sits before the checkbox or is sized for one.
		expect(uncommented(css)).not.toContain("board-chevron");
		// The new section input keeps horizontal room for its focus ring.
		expect(cssBlock(".checkpoint-view .cp-section-add-field.is-board {")).toMatch(/padding:\s*0 3px/);
	});

	it("#247: a card's foot is one line: it does not wrap, the date keeps its size at the right and the list name is cut", () => {
		expect(cssBlock(".checkpoint-view .cp-board-foot {")).toMatch(/flex-wrap:\s*nowrap/);
		const date = cssBlock(".checkpoint-view .cp-board-foot > .cp-meta-date {");
		expect(date).toMatch(/flex:\s*none/);
		expect(date).toMatch(/margin-left:\s*auto/);
		expect(cssBlock(".checkpoint-view .cp-task-meta > * {")).toMatch(/min-width:\s*0/);
		expect(cssBlock(".checkpoint-view .cp-meta-list-name {")).toMatch(/text-overflow:\s*ellipsis/);
	});

	it("#247: a card's tags and marks and a subtask's meta line start at the title's text, one indent for every card", () => {
		const head = ".checkpoint-view .cp-board-tags,";
		const indented = css.slice(css.indexOf(head), css.indexOf("{", css.indexOf(head)));
		expect(indented).toContain(".cp-board-marks");
		expect(indented).toContain(".cp-board-item.is-sub > .cp-board-meta");
		expect(cssBlock(head)).toMatch(/padding-left:\s*calc\(var\(--cp-cb\) \+ var\(--size-4-2\)\)/);
	});

	it.each<[string, string, RegExp[]]>([
		["drop target column", ".checkpoint-view .cp-board-col.is-drop-target {", [/border-color:\s*var\(--cp-accent\)/, /background:/]],
		["refused drop column", ".checkpoint-view .cp-board-col.is-refused {", [/border-color:\s*var\(--cp-red\)/, /cursor:\s*not-allowed/]],
		["column drop line", ".checkpoint-view .cp-board-col.is-column-drop-before::before,", [/background:\s*var\(--cp-accent\)/]],
	])("#247: board %s keeps its distinct look", (_name, head, patterns) => {
		const block = cssBlock(head);
		for (const p of patterns) expect(block).toMatch(p);
	});

	it("#247: matrix quadrants use --cp-surface-elevated, 3px top bar, one soft badge rule, shared count, one header rule, and calm group headings", () => {
		const bare = uncommented(css);
		// Only one .cp-matrix-header rule.
		expect(bare.match(/\.checkpoint-view \.cp-matrix-header\s*\{/g)).toHaveLength(1);
		expect(cssBlock(".checkpoint-view .cp-matrix-grid {")).toMatch(/gap:\s*14px/);
		const q = cssBlock(".checkpoint-view .cp-matrix-q {");
		expect(q).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		expect(q).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(q).toMatch(/overflow:\s*hidden/);
		const bar = cssBlock(".checkpoint-view .cp-matrix-q::before {");
		expect(bar).toMatch(/height:\s*3px/);
		expect(bar).toMatch(/background:\s*var\(--cp-q\)/);
		expect(cssBlock(".checkpoint-view .cp-matrix-q-head {")).toMatch(/border-bottom:/);
		// One soft .cp-q-badge rule, no solid matrix override and no unused .cp-q-badge.cp-q1 rules.
		expect(bare.match(/\.cp-q-badge\s*\{/g)).toHaveLength(1);
		expect(bare).not.toContain(".cp-matrix-q .cp-q-badge");
		expect(bare).not.toContain(".cp-q-badge.cp-q1");
		const badge = cssBlock(".checkpoint-view .cp-q-badge {");
		expect(badge).toMatch(/background:\s*var\(--cp-q-soft/);
		expect(badge).toMatch(/color:\s*var\(--cp-q-text/);
		const title = cssBlock(".checkpoint-view .cp-matrix-q-title {");
		expect(title).toMatch(/font-size:\s*13\.5px/);
		expect(title).toMatch(/font-weight:\s*600/);
		expect(title).toMatch(/color:\s*var\(--text-normal\)/);
		expect(title).toMatch(/text-overflow:\s*ellipsis/);
		const sub = cssBlock(".checkpoint-view .cp-matrix-q-sub {");
		expect(sub).toMatch(/font-size:\s*11\.5px/);
		expect(sub).toMatch(/text-overflow:\s*ellipsis/);
		// Shared count rule across list groups, board columns and matrix quadrants.
		const count = cssBlock(".checkpoint-view .cp-group-count,");
		expect(count).toMatch(/color:\s*var\(--text-faint\)/);
		expect(count).toMatch(/font-variant-numeric:\s*tabular-nums/);
		const countHead = css.slice(css.indexOf(".checkpoint-view .cp-group-count,"), css.indexOf("{", css.indexOf(".checkpoint-view .cp-group-count,")));
		expect(countHead).toContain(".cp-board-col-count");
		expect(countHead).toContain(".cp-matrix-q-count");
		// Non-uppercase matrix group headings matching lists, with Completed left-aligned alongside them.
		const label = cssBlock(".checkpoint-view .cp-matrix-group-label {");
		expect(label).not.toMatch(/text-transform:\s*uppercase/);
		expect(label).toMatch(/font-size:\s*13px/);
		expect(label).toMatch(/padding:\s*8px 6px 4px/);
		expect(cssBlock(".checkpoint-view .cp-completed-toggle {")).toMatch(/justify-content:\s*flex-start/);
		const completedToggle = cssBlock(".checkpoint-view .cp-matrix-group.is-completed .cp-completed-toggle {");
		expect(completedToggle).not.toMatch(/text-transform:\s*uppercase/);
		expect(completedToggle).toMatch(/padding:\s*8px 6px 4px/);
		// Quadrant drop target draws its inner frame on top of the header divider via outline, not inset shadow.
		const dropTarget = cssBlock(".checkpoint-view .cp-matrix-q.is-drop-target {");
		expect(dropTarget).toMatch(/border-color:\s*var\(--cp-q\)/);
		expect(dropTarget).toMatch(/outline:\s*1px solid var\(--cp-q\)/);
		expect(dropTarget).toMatch(/outline-offset:\s*-2px/);
		expect(dropTarget).not.toMatch(/box-shadow/);
	});

	it("#247: board and matrix head buttons share one rule, keep non-overlapping 44px touch targets, and use no backdrop-filter", () => {
		const bare = uncommented(css);
		expect(bare).not.toContain("backdrop-filter");
		expect(bare).not.toContain(".cp-matrix-q-add");
		const mobile = cssBlock("body.is-mobile .cp-root,\nbody.is-mobile .checkpoint-icon-picker,\nbody.is-mobile .cp-theme {");
		const coarse = cssBlock(".cp-root,", cssBlock("@media (pointer: coarse)"));
		for (const block of [mobile, coarse]) {
			expect(block).toMatch(/--cp-head-btn:\s*var\(--cp-hit\)/);
		}
		const headBtn = ".checkpoint-view .cp-board-col-head .cp-icon-button,";
		const headBtnHeader = css.slice(css.indexOf(headBtn), css.indexOf("{", css.indexOf(headBtn)));
		expect(headBtnHeader).toContain(".cp-matrix-q-head .cp-icon-button");
		expect(cssBlock(headBtn)).toMatch(/width:\s*var\(--cp-head-btn\)/);
		const headHover = ".checkpoint-view .cp-board-col-head .cp-icon-button:hover,";
		const headHoverHeader = css.slice(css.indexOf(headHover), css.indexOf("{", css.indexOf(headHover)));
		expect(headHoverHeader).toContain(".cp-matrix-q-head .cp-icon-button:hover");
		const headAfter = cssBlock(".checkpoint-view .cp-board-col-head .cp-icon-button::after,");
		expect(headAfter).toMatch(/width:\s*100%/);
		expect(headAfter).toMatch(/height:\s*100%/);
	});
});

describe("shared bordered button and dialog form styles", () => {
	it("#247: .cp-bordered-button replaces .cp-cal-btn with hairline border, --cp-surface, --cp-control-h and 44px touch target", () => {
		const bare = uncommented(css);
		expect(bare).not.toContain(".cp-cal-btn");
		const btn = cssBlock(".checkpoint-view .cp-bordered-button {");
		expect(btn).toMatch(/border:\s*var\(--border-width\) solid var\(--background-modifier-border\)/);
		expect(btn).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(btn).toMatch(/height:\s*var\(--cp-control-h\)/);
		expect(btn).toMatch(/white-space:\s*nowrap/);
		const after = cssBlock(".checkpoint-view .cp-bordered-button::after,");
		expect(after).toMatch(/width:\s*max\(100%, var\(--cp-hit\)\)/);
		expect(after).toMatch(/height:\s*max\(100%, var\(--cp-hit\)\)/);
		const primary = cssBlock(".checkpoint-view .cp-bordered-button.is-primary {");
		expect(primary).toMatch(/border-color:\s*var\(--cp-accent-border\)/);
		expect(primary).toMatch(/background:\s*var\(--cp-accent-soft\)/);
		expect(primary).toMatch(/color:\s*var\(--cp-accent-text\)/);
		const warn = cssBlock(".checkpoint-view .cp-bordered-button.mod-warning {");
		expect(warn).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(warn).toMatch(/color:\s*var\(--cp-red-text\)/);
		expect(warn).toMatch(/font-weight:\s*var\(--font-medium\)/);
		expect(bare).not.toContain(".checkpoint-view .cp-bordered-button:focus-visible");
		expect(cssBlock(".checkpoint-view .cp-toggle-chip.is-on {")).not.toContain("border-color");
	});

	it("#247: dialog form styles live once on .checkpoint-icon-picker with no duplicate swatch, label, error or action rules", () => {
		const bare = uncommented(css);
		const label = cssBlock(".checkpoint-icon-picker .cp-form-label,\n.checkpoint-prompt .setting-item-name {");
		expect(label).toMatch(/color:\s*var\(--text-muted\)/);
		expect(label).toMatch(/font-size:\s*12px/);
		expect(label).toMatch(/font-weight:\s*600/);
		expect(bare.match(/\.checkpoint-prompt \.setting-item-name/g)).toHaveLength(1);
		const error = cssBlock(".checkpoint-icon-picker .cp-form-error {");
		expect(error).toMatch(/color:\s*var\(--cp-red-text\)/);
		expect(cssBlock(".checkpoint-icon-picker .cp-dialog-actions {")).toMatch(/justify-content:\s*flex-end/);
		const swatch = cssBlock(".checkpoint-icon-picker .cp-color-choice {");
		expect(swatch).toMatch(/box-sizing:\s*border-box/);
		expect(swatch).toMatch(/var\(--cp-swatch-size,\s*24px\)/);
		expect(cssBlock(".checkpoint-icon-picker .cp-color-choice.is-default {")).toMatch(/linear-gradient/);
		expect(cssBlock('.checkpoint-icon-picker .cp-color-choice[aria-pressed="true"] {')).toMatch(/border-color:\s*var\(--text-normal\)/);
		// Touch swatches get a full 44 px target centered outside the 2 px border without overlapping neighbours.
		const mobileSwatch = cssBlock("body.is-mobile .checkpoint-icon-picker .cp-color-choice::after,\nbody.is-mobile .checkpoint-habit-dialog .cp-habit-icon-button::after,");
		expect(mobileSwatch).toMatch(/width:\s*max\(100%, var\(--cp-hit\)\)/);
		expect(mobileSwatch).toMatch(/height:\s*max\(100%, var\(--cp-hit\)\)/);
		expect(cssBlock("body.is-mobile .checkpoint-icon-picker .cp-color-row {")).toMatch(/gap:\s*max\(var\(--size-4-2\),\s*10px\)/);
		const coarseSection = cssBlock("@media (pointer: coarse) {\n\t.checkpoint-icon-picker .cp-color-row");
		expect(coarseSection).toMatch(/gap:\s*max\(var\(--size-4-2\),\s*10px\)/);
		expect(coarseSection).toMatch(/width:\s*max\(100%, var\(--cp-hit\)\)/);
		// Field rules reach text/search/time inputs and selects only (never checkboxes), and invalid stays red when focused.
		expect(bare).not.toContain(".checkpoint-icon-picker :is(input, select)");
		const focusSel = '.checkpoint-icon-picker input:is([type="text"], [type="search"], [type="time"]):focus,\n.checkpoint-icon-picker select:focus {';
		const invalidSel = '.checkpoint-icon-picker input:is([type="text"], [type="search"], [type="time"])[aria-invalid="true"],\n.checkpoint-icon-picker select[aria-invalid="true"] {';
		expect(cssBlock(focusSel)).toMatch(/box-shadow:\s*none/);
		expect(cssBlock('.checkpoint-icon-picker input:is([type="text"], [type="search"], [type="time"]):focus-visible,\n.checkpoint-icon-picker select:focus-visible {')).toMatch(/outline:\s*2px solid var\(--cp-accent\)/);
		expect(cssBlock(invalidSel)).toMatch(/border-color:\s*var\(--cp-red\)/);
		expect(bare.indexOf(invalidSel)).toBeGreaterThan(bare.indexOf(focusSel));
		// Destructive dialog buttons use .mod-destructive (not .mod-warning) and come after .mod-cta so Revoke stays red.
		const ctaSel = ".checkpoint-icon-picker .cp-dialog-actions button.mod-cta,";
		const destSel = ".checkpoint-icon-picker .cp-dialog-actions button.mod-destructive,";
		expect(cssBlock(destSel)).toMatch(/background:\s*var\(--cp-red\)/);
		expect(bare.indexOf(destSel)).toBeGreaterThan(bare.indexOf(ctaSel));
		expect(bare).not.toMatch(/\.checkpoint-icon-picker[^}]*\.mod-warning/);
		// Dialog button touch target is declared once unconditionally.
		expect(cssBlock(".checkpoint-icon-picker .cp-dialog-actions button::after,\n.checkpoint-icon-picker .setting-item-control button::after,")).toMatch(/height:\s*max\(100%, var\(--cp-hit\)\)/);
		expect(bare).not.toContain("body.is-mobile .checkpoint-icon-picker .cp-dialog-actions button::after");
		// Icon picker None button keeps hover and 44 px touch height.
		expect(cssBlock(".checkpoint-icon-picker .cp-icon-none:hover {")).toMatch(/background:\s*var\(--background-modifier-hover\)/);
		expect(cssBlock("body.is-mobile .checkpoint-icon-picker .cp-icon-none {")).toMatch(/height:\s*var\(--cp-hit\)/);
		expect(cssBlock("@media (pointer: coarse) {\n\t.checkpoint-icon-picker .cp-icon-none {")).toMatch(/height:\s*var\(--cp-hit\)/);
		// No second copy of labels, errors, actions, inputs or swatches remains.
		for (const dup of [
			".cp-new-list-label",
			".cp-habit-label",
			".cp-new-list-error",
			".cp-habit-form-error",
			".cp-new-list-actions",
			".cp-habit-actions",
			".cp-tt-actions",
			".cp-new-list-name",
			".checkpoint-new-list .cp-color-row",
			".checkpoint-tag-dialog .cp-color-row",
			".checkpoint-habit-dialog .cp-color-row",
			".checkpoint-new-list .cp-color-choice",
			".checkpoint-tag-dialog .cp-color-choice",
			".checkpoint-habit-dialog .cp-color-choice",
		]) {
			expect(bare, dup).not.toContain(dup);
		}
	});
});

describe("Search styles", () => {
	it("#247: Search input is 38px full-width hairline, result rows show colored icons, and archived tag is faint plain text", () => {
		const input = cssBlock('.checkpoint-view .cp-search-box input[type="search"] {');
		expect(input).toMatch(/width:\s*100%/);
		expect(input).toMatch(/height:\s*38px/);
		expect(input).toMatch(/border:\s*var\(--border-width\) solid var\(--background-modifier-border\)/);
		expect(input).toMatch(/border-radius:\s*8px/);
		const row = cssBlock(".checkpoint-view .cp-search-row {");
		expect(row).toMatch(/background:\s*transparent/);
		expect(row).toMatch(/color:\s*var\(--text-normal\)/);
		expect(cssBlock(".checkpoint-view .cp-search-row-icon {")).toMatch(/color:\s*var\(--cp-hue/);
		const habitLi = cssBlock(".checkpoint-view .cp-search-habits li {");
		expect(habitLi).toMatch(/display:\s*flex/);
		expect(habitLi).toMatch(/align-items:\s*center/);
		expect(habitLi).toMatch(/gap:\s*var\(--size-4-2\)/);
		const tag = cssBlock(".checkpoint-view .cp-search-tag {");
		expect(tag).toMatch(/color:\s*var\(--text-faint\)/);
		expect(tag).not.toMatch(/background|border-radius|padding|margin-left/);
	});
});

describe("Data and Trash styles", () => {
	it("#247: Data uses a 720px two-column card grid collapsing below 640px, inline backup rows, and non-wrapping Trash actions", () => {
		const grid = cssBlock(".checkpoint-view .cp-data-grid {");
		expect(grid).toMatch(/max-width:\s*720px/);
		expect(grid).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
		expect(cssBlock("@container cp-data (max-width: 640px)")).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
		expect(cssBlock(".checkpoint-view .cp-data-section.is-wide {")).toMatch(/grid-column:\s*1 \/ -1/);
		const card = cssBlock(".checkpoint-view .cp-data-section {");
		expect(card).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		expect(card).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(cssBlock(".checkpoint-view .cp-data-section h3 {")).toMatch(/font-size:\s*14px/);
		expect(cssBlock(".checkpoint-view .cp-data-section h3 {")).toMatch(/font-weight:\s*600/);
		expect(cssBlock(".checkpoint-view .cp-data-section .cp-hint {")).toMatch(/font-size:\s*12\.5px/);
		expect(cssBlock(".checkpoint-view .cp-backup-list li {")).toMatch(/flex-wrap:\s*wrap/);
		const info = cssBlock(".checkpoint-view .cp-backup-info {");
		expect(info).toMatch(/flex:\s*1 1 140px/);
		expect(info).toMatch(/flex-direction:\s*column/);
		const name = cssBlock(".checkpoint-view .cp-backup-name {");
		expect(name).toMatch(/overflow:\s*hidden/);
		expect(name).toMatch(/text-overflow:\s*ellipsis/);
		expect(name).toMatch(/white-space:\s*nowrap/);
		const time = cssBlock(".checkpoint-view .cp-backup-time {");
		expect(time).toMatch(/overflow:\s*hidden/);
		expect(time).toMatch(/text-overflow:\s*ellipsis/);
		expect(time).toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-backup-actions,")).toMatch(/flex-wrap:\s*nowrap/);
		// Trash stacks buttons under single-line ellipsized text on narrow panes using its own container (not cp-list).
		expect(cssBlock(".checkpoint-view .cp-trash {")).toMatch(/container-name:\s*cp-trash/);
		const narrowTrash = cssBlock("@container cp-trash (max-width: 500px)");
		expect(narrowTrash).toMatch(/flex-direction:\s*column/);
		expect(narrowTrash).toMatch(/align-items:\s*stretch/);
		expect(narrowTrash).toMatch(/\.cp-trash-text \.cp-task-title[\s\S]*text-overflow:\s*ellipsis/);
		expect(narrowTrash).toMatch(/\.cp-trash-entry \.cp-hint[\s\S]*text-overflow:\s*ellipsis/);
		expect(cssBlock(".checkpoint-view .cp-trash-entry {")).not.toMatch(/border|padding/);
	});
});

describe("dialog styles", () => {
	it("writes the larger touch area once, plus the rule for a coarse pointer", () => {
		expect(uncommented(css).match(/width:\s*max\(100%, var\(--cp-hit\)\)/g)).toHaveLength(2);
	});

	it("#247: shared .cp-segmented reaches dialogs, icon grid uses 36px/44px cells, and choice cards use the Logwell accent", () => {
		const bare = uncommented(css);
		expect(bare).toContain(".checkpoint-icon-picker .cp-segmented");
		expect(cssBlock(".checkpoint-icon-picker .cp-segmented.is-even,")).toMatch(/display:\s*flex/);
		const grid = cssBlock(".checkpoint-icon-picker .cp-icon-grid {");
		expect(grid).toMatch(/minmax\(var\(--cp-icon-cell\),\s*1fr\)/);
		// A search draws many icons: they scroll in the grid, and what follows it stays in reach.
		expect(grid).toMatch(/max-height:\s*220px;\s*overflow-y:\s*auto;\s*padding:\s*var\(--size-2-2\)/);
		const mobile = cssBlock("body.is-mobile .cp-root,\nbody.is-mobile .checkpoint-icon-picker,\nbody.is-mobile .cp-theme {");
		const coarse = cssBlock(".cp-root,", cssBlock("@media (pointer: coarse)"));
		for (const block of [mobile, coarse]) {
			expect(block).toMatch(/--cp-icon-cell:\s*var\(--cp-hit\)/);
		}
		const choice = cssBlock(".checkpoint-choice .cp-choice-option {");
		expect(choice).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		expect(choice).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(cssBlock(".checkpoint-choice .cp-choice-option:hover {")).toMatch(/--cp-accent-border/);
		expect(cssBlock(".checkpoint-choice .cp-choice-option:focus-visible {")).toMatch(/var\(--cp-accent\)/);
		expect(bare).not.toMatch(/\.checkpoint-choice[^{]*\{[^}]*--interactive-accent/);
		const imp = cssBlock(".checkpoint-import .checkpoint-import-counts {");
		expect(imp).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		expect(imp).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
	});
});

describe("banners, notices, empty states and Matrix header", () => {
	it("#247: banners use a 3px colored left edge with soft fill, Undo notice button is bordered with currentColor, empty states use 32px icon and 13px text, and Matrix header stays on one row", () => {
		const banner = cssBlock(".checkpoint-view .cp-banner {");
		expect(banner).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		const warn = cssBlock(".checkpoint-view .cp-banner-warning {");
		expect(warn).toMatch(/border-left:\s*3px solid var\(--cp-orange\)/);
		expect(warn).toMatch(/background:\s*var\(--cp-orange-soft\)/);
		expect(cssBlock(".checkpoint-view .cp-banner-actions {")).toMatch(/flex-wrap:\s*wrap/);
		const err = cssBlock(".checkpoint-view .cp-banner-error {");
		expect(err).toMatch(/border-left:\s*3px solid var\(--cp-red\)/);
		expect(err).toMatch(/background:\s*var\(--cp-red-soft\)/);

		const undo = cssBlock(".checkpoint-notice-actions .cp-notice-undo {");
		expect(undo).toMatch(/border:\s*var\(--border-width\) solid color-mix\(in srgb,\s*currentColor/);
		expect(undo).toMatch(/background:\s*color-mix\(in srgb,\s*currentColor/);
		expect(undo).toMatch(/color:\s*inherit/);
		const mobileUndo = cssBlock("body.is-mobile .checkpoint-notice-actions .cp-notice-undo {");
		expect(mobileUndo).toMatch(/height:\s*auto/);
		expect(mobileUndo).toMatch(/min-width:\s*44px/);
		expect(mobileUndo).toMatch(/min-height:\s*44px/);
		const coarseUndo = cssBlock("@media (pointer: coarse) {\n\t.checkpoint-notice-actions .cp-notice-undo {");
		expect(coarseUndo).toMatch(/height:\s*auto/);
		expect(coarseUndo).toMatch(/min-width:\s*44px/);
		expect(coarseUndo).toMatch(/min-height:\s*44px/);

		expect(cssBlock(".checkpoint-view .cp-empty-state .cp-empty-icon svg {")).toMatch(/width:\s*32px;\s*height:\s*32px/);
		expect(cssBlock(".checkpoint-view .cp-empty-text {")).toMatch(/font-size:\s*13px/);

		const matrixHead = cssBlock(".checkpoint-view .cp-matrix-header {");
		expect(matrixHead).toMatch(/flex-wrap:\s*nowrap/);
		const matrixTitle = cssBlock(".checkpoint-view .cp-matrix-header .cp-main-title {");
		expect(matrixTitle).toMatch(/flex:\s*0 1 auto/);
		expect(matrixTitle).toMatch(/min-width:\s*0/);
	});
});
