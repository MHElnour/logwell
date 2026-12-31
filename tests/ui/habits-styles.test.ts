import { describe, expect, it } from "vitest";
import { escapeRegExp } from "../helpers";
import { css, cssBlock, cssSection, uncommented } from "./styles-helpers";

// The Habits stylesheet section; the visual pass (dark and light, 1400 / 980 / 560 px) is done in real Obsidian.
// Its scoping and hygiene are checked with the other sections in layout-styles.test.ts.

const section = cssSection("M6 habits");
const bare = uncommented(section);

describe("habits stylesheet section", () => {
	it("outlines every control of the page, the Today block, the column and the dialog on :focus-visible", () => {
		for (const scope of [".checkpoint-view .cp-habits", ".checkpoint-view .cp-today-habits", ".checkpoint-view .cp-board-habits", ".checkpoint-habit-dialog"]) {
			expect(section, scope).toMatch(new RegExp(`${escapeRegExp(scope)} :is\\(button, input, select\\):focus-visible`));
		}
		expect(section).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--cp-accent\)/);
	});

	it("makes the page a size container with the detail under the list at 980 px and the controls under the name at 560 px", () => {
		expect(section).toMatch(/\.cp-habits \{[^}]*container-type: inline-size/);
		expect(section).toMatch(/container-name: cp-habits/);
		expect(section).toContain("@container cp-habits (max-width: 980px)");
		expect(section).toContain("@container cp-habits (max-width: 560px)");
		expect(section).toContain("grid-template-columns: minmax(0, 1fr) var(--cp-details-w)");
	});

	it("shows the check-in log actions on hover and on keyboard focus", () => {
		expect(section).toMatch(/\.cp-habit-entry:focus-within \.cp-habit-entry-actions/);
	});

	it("honors the hidden attribute in the dialog with a rule stronger than, and after, every display rule", () => {
		const rule = ".checkpoint-habit-dialog .cp-habit-form [hidden]";
		expect(bare).toMatch(/\.checkpoint-habit-dialog \.cp-habit-form \[hidden\]\s*\{\s*display: none/);
		// The old two-class selector lost the tie to the later display rules.
		expect(bare).not.toMatch(/\.checkpoint-habit-dialog \[hidden\]/);
		const at = bare.indexOf(rule);
		for (const sel of [".checkpoint-habit-dialog .cp-habit-field {", ".checkpoint-habit-dialog .cp-habit-chips {", ".checkpoint-habit-dialog .cp-habit-select {", ".checkpoint-habit-dialog .cp-habit-goal-line {"]) {
			const i = bare.indexOf(sel);
			expect(i, sel).toBeGreaterThan(-1);
			expect(at, sel).toBeGreaterThan(i);
		}
		// Two classes and the attribute (0,3,0) against the two-class display rules (0,2,0).
		expect(rule.match(/\.|\[/gu)).toHaveLength(3);
	});

	it("#247: Today habits strip wraps pills cleanly, stretches binary check ::after over its pill only, and reaches 44px on touch without old row overrides", () => {
		expect(cssBlock(".checkpoint-view .cp-today-habits-pills {")).toMatch(/flex-wrap:\s*wrap/);
		const pill = cssBlock(".checkpoint-view .cp-habit-pill {");
		expect(pill).toMatch(/flex-wrap:\s*nowrap/);
		expect(pill).toMatch(/max-width:\s*100%/);
		expect(pill).toMatch(/min-height:\s*var\(--cp-habit-pill-h\)/);
		expect(cssBlock(".checkpoint-view .cp-habit-pill.is-binary {")).toMatch(/position:\s*relative/);
		// The check button is positioned on the Habits page only, so here its ::after spans the pill.
		for (const sel of [".checkpoint-view .cp-habit-check {", ".checkpoint-view .cp-habit-pill.is-binary .cp-habit-check {"]) {
			expect(cssBlock(sel), sel).not.toMatch(/position:/);
		}
		expect(cssBlock(".checkpoint-view .cp-habit-pill.is-binary .cp-habit-check::after {")).toMatch(/inset:\s*0/);
		// Only the binary check button stretches ::after inside the Today strip.
		const afters = [...bare.matchAll(/([^{}]*(?:\.cp-today-habits|\.cp-habit-pill)[^{}]*::after)/g)].map((m) => m[1]!.trim());
		expect(afters).toEqual([".checkpoint-view .cp-habit-pill.is-binary .cp-habit-check::after"]);
		// Touch targets reach 44px on phones and tablets (both are is-mobile) and coarse pointers.
		const all = uncommented(css);
		expect(all).toMatch(/body\.is-mobile[\s\S]*?--cp-habit-pill-h:\s*var\(--cp-hit\)/);
		expect(all).toMatch(/@media \(pointer: coarse\)[\s\S]*?--cp-habit-pill-h:\s*var\(--cp-hit\)/);
		// Old compact row overrides are removed.
		expect(bare).not.toContain(".cp-today-habits .cp-habit-row");
		expect(bare).not.toContain(".cp-habit-row.is-compact");
	});

	it("#247: the Today habits column shows its flame in place of the column dot", () => {
		expect(cssBlock(".checkpoint-view .cp-board-habits .cp-board-col-head::before {")).toMatch(/display:\s*none/);
	});

	it("#247: habit rows, controls and the narrow layout keep names on one line and reach narrow panes", () => {
		const narrowApp = cssBlock("@container cp-app (max-width: 800px)", section);
		expect(narrowApp).toMatch(/padding-top:\s*var\(--size-4-4\)/);
		expect(narrowApp).toMatch(/padding-inline:\s*var\(--size-4-4\)/);

		expect(cssBlock(".checkpoint-view .cp-habit-row {")).toMatch(/grid-template-columns:\s*\d+px minmax\(0,\s*1fr\) auto/);
		expect(cssBlock(".checkpoint-view .cp-habit-icon {")).toMatch(/flex:\s*none/);
		// Button names start at the left and end with ellipsis instead of centering and clipping both ends.
		const habitName = cssBlock(".checkpoint-view .cp-habit-name {");
		expect(habitName).toMatch(/display:\s*block/);
		expect(habitName).toMatch(/text-overflow:\s*ellipsis/);
		// Second line stays on one line; progress truncates while streak and reminder stay whole.
		const meta = cssBlock(".checkpoint-view .cp-habit-meta {");
		expect(meta).toMatch(/flex-wrap:\s*nowrap/);
		expect(meta).toMatch(/min-width:\s*0/);
		const metaProgress = cssBlock(".checkpoint-view .cp-habit-meta .cp-habit-progress {");
		expect(metaProgress).toMatch(/min-width:\s*0/);
		expect(metaProgress).toMatch(/text-overflow:\s*ellipsis/);
		expect(metaProgress).toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-habit-streak {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-habit-streak {")).toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-habit-bell {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-habit-bell {")).toMatch(/white-space:\s*nowrap/);

		// The touch area of a control needs it positioned; only the Habits page gives one.
		expect(cssBlock(".checkpoint-view .cp-habits .cp-habit-check,")).toMatch(/position:\s*relative/);

		// Narrow: only quantity rows push controls under the name; the week strip tightens below 400px.
		const narrow = section.slice(section.indexOf("@container cp-habits (max-width: 560px)"));
		expect(narrow).not.toContain(".cp-habits-main");
		expect(narrow).toMatch(/\.cp-habit-row\.has-amount \.cp-habit-ctl\s*\{\s*grid-column:\s*2/);
		expect(narrow).not.toMatch(/\.cp-habit-row \.cp-habit-ctl\s*\{/);
		const tiny = cssBlock("@container cp-habits (max-width: 400px)", section);
		expect(tiny).toMatch(/\.cp-habit-week[\s\S]*gap:\s*2px/);
		expect(tiny).toMatch(/\.cp-habit-day-ring[\s\S]*width:\s*28px/);
		expect(tiny).toMatch(/\.cp-habit-day-name[\s\S]*font-size:\s*10\.5px/);

		// The detail's title wraps to two lines; the line under it stays on one.
		const detailTitle = cssBlock(".checkpoint-view .cp-habit-detail-title h3 {");
		expect(detailTitle).toMatch(/-webkit-line-clamp:\s*2/);
		expect(detailTitle).not.toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-habit-detail-title p {")).toMatch(/text-overflow:\s*ellipsis/);
	});

	it("#247: habit dialog aligns icon and name, stacks each choice card's text and sizes its controls for touch", () => {
		const nameRow = cssBlock(".checkpoint-habit-dialog .cp-habit-name-row {");
		expect(nameRow).toMatch(/align-items:\s*center/);
		const iconBtn = cssBlock(".checkpoint-habit-dialog .cp-habit-icon-button {");
		expect(iconBtn).toMatch(/width:\s*var\(--cp-control-h\)/);
		expect(iconBtn).toMatch(/height:\s*var\(--cp-control-h\)/);
		const segBtn = cssBlock(".checkpoint-habit-dialog .cp-habit-seg button {");
		expect(segBtn).toMatch(/display:\s*flex/);
		expect(segBtn).toMatch(/flex-direction:\s*column/);
		expect(segBtn).toMatch(/align-items:\s*flex-start/);
		expect(bare).not.toContain(".cp-habit-seg.is-four");
		const period = cssBlock(".checkpoint-habit-dialog .cp-habit-select select {");
		expect(period).toMatch(/height:\s*var\(--cp-control-h\)/);
	});

	it("#305: check-in log keeps dates and amounts on one line with a wider date column and ellipsis on overflow", () => {
		const entry = cssBlock(".checkpoint-view .cp-habit-entry {");
		expect(entry).toMatch(/grid-template-columns:\s*82px minmax\(0, 1fr\) auto/);
		const day = cssBlock(".checkpoint-view .cp-habit-entry-day {");
		expect(day).toMatch(/white-space:\s*nowrap/);
		const value = cssBlock(".checkpoint-view .cp-habit-entry-value {");
		expect(value).toMatch(/min-width:\s*0/);
		expect(value).toMatch(/overflow:\s*hidden/);
		expect(value).toMatch(/text-overflow:\s*ellipsis/);
		expect(value).toMatch(/white-space:\s*nowrap/);
	});
});
