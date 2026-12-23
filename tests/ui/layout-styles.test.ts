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
	["M7 recurrence", /^\.checkpoint-(view|quick-add-modal) /],
];

describe("stylesheet sections", () => {
	it("each is present once and closed before the next one opens, and the repeat section is the last block of the file", () => {
		const marks = sectionMarks();
		const names = marks.filter((m) => !m.end).map((m) => m.name);
		expect(new Set(names).size).toBe(names.length);
		marks.forEach((m, i) => {
			expect(m.end, m.name).toBe(i % 2 === 1);
			if (m.end) expect(marks[i - 1]!.name.startsWith(m.name), m.name).toBe(true);
		});
		expect(css.trimEnd().endsWith("/* == end M7 recurrence == */")).toBe(true);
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
		expect(q).toMatch(/\.cp-details-close\s*\{[^}]*display:\s*inline-flex/);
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
		for (const cls of [".cp-details-pane", ".cp-details-close", ".cp-sidebar-toggle", ".cp-sidebar-pane"]) expect(css).toContain(cls);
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

	it("#247: List/Board and Week/Month share one .cp-segmented style block and old switch styles are removed", () => {
		const bare = uncommented(css);
		const seg = cssBlock(".checkpoint-view .cp-segmented {");
		expect(seg).toMatch(/background:\s*var\(--cp-seg-bg\)/);
		const btn = cssBlock(".checkpoint-view .cp-segmented > button {");
		expect(btn).toMatch(/white-space:\s*nowrap/);
		expect(btn).toMatch(/height:\s*var\(--cp-control-h\)/);
		expect(cssBlock(".checkpoint-view .cp-segmented > button::after {")).toMatch(/var\(--cp-hit\)/);
		expect(cssBlock('.checkpoint-view .cp-segmented > button[aria-pressed="true"],')).toMatch(/background:\s*var\(--cp-seg-active\)/);
		for (const old of [".cp-mode-switch", ".cp-mode-button", ".cp-cal-mode", ".cp-cal-mode-btn"]) {
			expect(bare, old).not.toContain(old);
		}
		expect(bare).toContain(".cp-seg,");
		expect(bare).toContain(".cp-seg-tab");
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

describe("details date chip", () => {
	it("tomorrow in the details date chip is muted like later, not orange; late stays red", () => {
		expect(cssBlock(".checkpoint-view .cp-due-chip.is-tomorrow,\n.checkpoint-view .cp-due-chip.is-later {")).toMatch(/color:\s*var\(--text-muted\)/);
		expect(css).not.toMatch(/\.cp-due-chip\.is-tomorrow\s*\{[^}]*orange/);
		expect(cssBlock(".checkpoint-view .cp-due-chip.is-overdue {")).toMatch(/--cp-red-text/);
	});
});

describe("details pane", () => {
	it("#247: details pane is 340px inline on --cp-surface-pane, a min(360px, 94%) drawer from 561 to 1200px, and full width at 560px and below", () => {
		expect(px("--cp-details-w")).toBe(340);
		const pane = cssBlock(".checkpoint-view .cp-details-pane {");
		expect(pane).toMatch(/background:\s*var\(--cp-surface-pane\)/);
		expect(pane).toMatch(/overflow-x:\s*hidden/);
		const q1200 = cssBlock("@container cp-app (max-width: 1200px)");
		expect(q1200).toMatch(/\.cp-details-pane\s*\{[^}]*width:\s*min\(360px,\s*94%\)/);
		const q560 = cssBlock("@container cp-app (max-width: 560px)");
		expect(q560).toMatch(/\.cp-details-pane\s*\{[^}]*width:\s*100%/);
		expect(q560).toMatch(/\.cp-details-pane\s*\{[^}]*left:\s*0/);
		expect(css).toMatch(/\.cp-calendar \.cp-details-pane\s*\{[^}]*top:\s*var\(--cp-cal-drawer-top/);
	});

	it("#247: details top row keeps action buttons visible, shrinks the date chip with ellipsis, and keeps non-overlapping click areas", () => {
		expect(cssBlock(".checkpoint-view .cp-details-top-actions {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-due-chip {")).toMatch(/min-width:\s*0/);
		const textRule = cssBlock(".checkpoint-view .cp-due-chip-text {");
		expect(textRule).toMatch(/overflow:\s*hidden/);
		expect(textRule).toMatch(/text-overflow:\s*ellipsis/);
		expect(cssBlock(".checkpoint-view .cp-due-chip > .cp-icon {")).toMatch(/flex:\s*none/);
		const after = cssBlock(".checkpoint-view .cp-details-top-actions .cp-icon-button::after {");
		expect(after).toMatch(/width:\s*100%/);
		expect(after).toMatch(/height:\s*100%/);
		// Tablets carry is-mobile too, so the mobile block covers them.
		const mobile = cssBlock("body.is-mobile .checkpoint-view,\nbody.is-mobile .checkpoint-quick-add-modal,\nbody.is-mobile .checkpoint-icon-picker,\nbody.is-mobile .cp-theme {");
		const coarse = cssBlock(".checkpoint-view,", cssBlock("@media (pointer: coarse)"));
		for (const block of [mobile, coarse]) {
			expect(block).toMatch(/--cp-details-btn:\s*var\(--cp-hit\)/);
			expect(block).toMatch(/--cp-details-clear-btn:\s*var\(--cp-hit\)/);
		}
	});

	it("#247: details fields render as one card without clipping focus rings, stack date rows, and leave Quick Add's field grid unchanged", () => {
		const card = cssBlock(".checkpoint-view .cp-details-fields {");
		expect(card).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(card).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(card).toMatch(/flex-direction:\s*column/);
		expect(card).not.toMatch(/overflow:\s*hidden/);
		const field = cssBlock(".checkpoint-view .cp-details-fields > .cp-field {");
		expect(field).toMatch(/flex-direction:\s*row/);
		expect(field).toMatch(/border-bottom:/);
		expect(cssBlock(".checkpoint-view .cp-details-fields > .cp-field:last-child {")).toMatch(/border-bottom:\s*0/);
		expect(cssBlock(".checkpoint-view .cp-details-fields > .cp-date-field {")).toMatch(/flex-direction:\s*column/);
		const qa = cssBlock(".checkpoint-quick-add-modal .cp-quick-add-fields {");
		expect(qa).toMatch(/display:\s*grid/);
		expect(cssBlock(".checkpoint-quick-add-modal .cp-quick-add-all {")).toMatch(/container-name:\s*cp-qa-fields/);
		expect(cssBlock(".checkpoint-quick-add-modal .cp-quick-add-fields {\n\tgrid-template-columns: repeat(3")).toMatch(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
		expect(cssBlock("@container cp-qa-fields (max-width: 420px)")).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
		expect(cssBlock(".checkpoint-view .cp-details-foot {")).toMatch(/flex-wrap:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-list-button {")).toMatch(/min-width:\s*0/);
		expect(cssBlock(".checkpoint-view .cp-list-button > span:not(.cp-icon) {")).toMatch(/text-overflow:\s*ellipsis/);
	});

	/** The one rule that cuts a long name; its first selector finds it. */
	const CLIP = ".checkpoint-view .cp-also-linked .cp-link-button,";

	it.each([
		["a long subtask title", ".checkpoint-view .cp-details .cp-subtasks .cp-link-button"],
		["a long parent title", ".checkpoint-view .cp-parent-link .cp-link-button"],
		["a long path on the relink button", ".checkpoint-view .cp-description.is-missing .cp-description-actions .mod-cta"],
		["a long tag in its pill", ".checkpoint-view .cp-details .cp-tag-pill-name"],
		["a long new tag on its button", ".checkpoint-view .cp-details .cp-tag-entry button"],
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
		expect(cssBlock(".checkpoint-view .cp-description code {")).toMatch(/overflow-wrap:\s*anywhere/);
	});

	it("#247: a long tag keeps its pill inside the pane with the remove button whole, and a hint naming it breaks", () => {
		const pill = cssBlock(".checkpoint-view .cp-details .cp-tag-pill {");
		expect(pill).toMatch(/box-sizing:\s*border-box/);
		expect(pill).toMatch(/min-width:\s*0/);
		expect(pill).toMatch(/max-width:\s*100%/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-tag-remove {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-details .cp-tag-entry .cp-hint {")).toMatch(/overflow-wrap:\s*anywhere/);
	});

	it("#247: date and time inputs in the card get the one focus ring", () => {
		// The older time rule ties with a plain `input:focus-visible` and comes later, so the card names both types.
		const rule = cssBlock('.checkpoint-view .cp-details-fields .cp-date-inputs input[type="date"]:focus-visible,\n.checkpoint-view .cp-details-fields .cp-date-inputs input[type="time"]:focus-visible,');
		expect(rule).toMatch(/box-shadow:\s*none/);
	});

	it("#247: the card's four fields share one focus rule, which leaves the outline to the view's ring", () => {
		const head = [
			'.cp-date-inputs input[type="date"]',
			'.cp-date-inputs input[type="time"]',
			'> .cp-field > input[type="number"]',
			"> .cp-field > select.dropdown",
		]
			.map((s) => `.checkpoint-view .cp-details-fields ${s}:focus-visible`)
			.join(",\n");
		expect(cssBlock(`${head} {`)).not.toMatch(/outline/);
		expect(uncommented(css).match(/\.cp-details-fields[^{},]*:focus-visible/g)).toHaveLength(4);
		expect(cssBlock(".checkpoint-view :focus-visible,")).toMatch(/outline:\s*2px solid var\(--cp-accent\)/);
	});

	it("#247: the date row keeps the clear button's place and one height, with and without a date", () => {
		const size = cssBlock(".checkpoint-view .cp-details-fields .cp-date-inputs .cp-icon-button,\n.checkpoint-view .cp-details-fields .cp-date-inputs .cp-clear-slot {");
		expect(size).toMatch(/flex:\s*none/);
		expect(size).toMatch(/width:\s*var\(--cp-details-clear-btn\)/);
		expect(size).toMatch(/height:\s*var\(--cp-details-clear-btn\)/);
		expect(cssBlock(".checkpoint-view .cp-details-fields .cp-date-inputs {")).toMatch(/min-height:\s*var\(--cp-details-clear-btn\)/);
	});

	it("#247: the card's date, time, number and the older time input are drawn as one kind of field", () => {
		const look = cssBlock('.checkpoint-view .cp-date-inputs input[type="time"],\n.checkpoint-view .cp-details-fields .cp-date-inputs input[type="date"],\n.checkpoint-view .cp-details-fields > .cp-field > input[type="number"] {');
		expect(look).toMatch(/background:\s*var\(--background-modifier-form-field\)/);
		expect(uncommented(css).match(/background:\s*var\(--background-modifier-form-field\);\s*color:\s*var\(--text-normal\);\s*font-family:\s*inherit;\s*font-variant-numeric/g)).toHaveLength(1);
		for (const rule of [".checkpoint-view .cp-due-chip {", ".checkpoint-view .cp-details .cp-subtasks li {"]) {
			expect(cssBlock(rule), rule).toMatch(/border-radius:\s*var\(--cp-side-radius\)/);
		}
	});

	it("#247: the card's repeat button takes the room its label leaves, whatever the label's width", () => {
		const button = cssBlock(".checkpoint-view .cp-details-fields .cp-repeat-button {");
		expect(button).toMatch(/flex:\s*1 1 0;/);
		expect(button).toMatch(/min-width:\s*0/);
		expect(button).toMatch(/max-width:\s*max-content/);
		expect(button).toMatch(/margin-left:\s*auto/);
		expect(button).not.toMatch(/calc\(/);
		expect(cssBlock(".checkpoint-view .cp-details-fields .cp-pop.cp-repeat-pop.is-inline {")).toMatch(/flex:\s*1 0 100%/);
	});

	it("#247: the custom repeat's Never, On date, After switch is narrower in the card, to fit a 300 px pane", () => {
		expect(cssBlock(".checkpoint-view .cp-details-fields .cp-pop .cp-repeat-seg button {")).toMatch(/padding:\s*5px 6px/);
		expect(cssBlock(".checkpoint-view .cp-pop .cp-repeat-seg button,")).toMatch(/padding:\s*5px 10px/);
	});
});
