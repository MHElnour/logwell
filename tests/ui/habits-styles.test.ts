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

	it("#247: Today habits strip uses elevated surface, wraps pills cleanly, stretches binary check ::after over its pill only, and reaches 44px on touch without shadows or old row overrides", () => {
		const strip = cssBlock(".checkpoint-view .cp-today-habits {");
		expect(strip).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		expect(strip).toMatch(/border:\s*var\(--border-width\) solid var\(--background-modifier-border\)/);
		expect(strip).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(cssBlock(".checkpoint-view .cp-today-habits-pills {")).toMatch(/flex-wrap:\s*wrap/);
		const pill = cssBlock(".checkpoint-view .cp-habit-pill {");
		expect(pill).toMatch(/flex-wrap:\s*nowrap/);
		expect(pill).toMatch(/max-width:\s*100%/);
		expect(pill).toMatch(/min-height:\s*var\(--cp-habit-pill-h\)/);
		const done = cssBlock(".checkpoint-view .cp-habit-pill.is-done {");
		expect(done).toMatch(/background:\s*var\(--cp-green-soft\)/);
		expect(done).toMatch(/color:\s*var\(--cp-green-text\)/);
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

	it("#247: Today Habits board column matches task columns without orange tint, replaces the dot with its flame, and styles habit cards like task cards", () => {
		expect(bare).not.toMatch(/\.cp-board-col\.cp-board-habits\s*\{[^}]*background:/);
		expect(cssBlock(".checkpoint-view .cp-board-habits .cp-board-col-head::before {")).toMatch(/display:\s*none/);
		const card = cssBlock(".checkpoint-view .cp-habit-card {");
		expect(card).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(card).toMatch(/border:\s*var\(--border-width\) solid var\(--background-modifier-border\)/);
		expect(card).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(card).toMatch(/box-shadow:\s*var\(--cp-card-shadow\)/);
		expect(cssBlock(".checkpoint-view .cp-habit-card:hover {")).toMatch(/border-color:\s*var\(--background-modifier-border-hover\)/);
	});

	it("#247: week strip, habit rows, controls, groups, narrow layout and detail pane use the card hierarchy without changing Today pills", () => {
		const week = cssBlock(".checkpoint-view .cp-habit-week {");
		expect(week).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		expect(week).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(cssBlock(".checkpoint-view .cp-habit-day-ring {")).toMatch(/width:\s*32px;\s*height:\s*32px/);
		expect(cssBlock(".checkpoint-view .cp-habit-day.is-today {")).toMatch(/background:\s*var\(--cp-accent-soft\)/);
		expect(cssBlock(".checkpoint-view .cp-habit-day.is-today .cp-habit-ring-track {")).toMatch(/stroke:\s*color-mix\(in srgb,\s*var\(--text-normal\)\s*20%,\s*transparent\)/);
		expect(cssBlock(".checkpoint-view .cp-habit-day.is-selected {")).toMatch(/border-color:\s*var\(--cp-accent\)/);

		// Habits main padding matches .cp-main at desktop and narrow widths.
		const habitsMain = cssBlock(".checkpoint-view .cp-habits-main {", section.slice(section.indexOf("/* -- Page frame")));
		expect(habitsMain).toMatch(/padding:\s*28px var\(--size-4-8\)/);
		expect(cssBlock("@container cp-app (max-width: 800px)", section)).toMatch(/padding-top:\s*var\(--size-4-4\)/);
		expect(cssBlock("@container cp-app (max-width: 800px)", section)).toMatch(/padding-inline:\s*var\(--size-4-4\)/);

		const groupHead = cssBlock(".checkpoint-view .cp-habit-group-heading {");
		expect(groupHead).toMatch(/font-size:\s*12px/);
		expect(groupHead).toMatch(/font-weight:\s*600/);
		expect(groupHead).toMatch(/color:\s*var\(--text-muted\)/);

		expect(cssBlock(".checkpoint-view .cp-habit-list {")).toMatch(/gap:\s*8px/);
		const row = cssBlock(".checkpoint-view .cp-habit-row {");
		expect(row).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		expect(row).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		expect(row).toMatch(/grid-template-columns:\s*32px minmax\(0,\s*1fr\) auto/);
		const sel = cssBlock(".checkpoint-view .cp-habit-row.is-selected {");
		expect(sel).toMatch(/border-color:\s*var\(--cp-accent-border\)/);
		expect(sel).toMatch(/background:\s*var\(--cp-active-bg\)/);
		expect(sel).not.toMatch(/--cp-accent-soft/);
		expect(cssBlock(".checkpoint-view .cp-habit-icon {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-habit-icon {")).toMatch(/width:\s*32px;\s*height:\s*32px/);
		// Keep Today board card gap at 4px, limit 3px to the Habits page.
		expect(cssBlock(".checkpoint-view .cp-habit-what {")).toMatch(/gap:\s*4px/);
		expect(cssBlock(".checkpoint-view .cp-habits .cp-habit-what {")).toMatch(/gap:\s*3px/);
		// Button names start at the left and end with ellipsis instead of centering and clipping both ends.
		const habitName = cssBlock(".checkpoint-view .cp-habit-name {");
		expect(habitName).toMatch(/display:\s*block/);
		expect(habitName).toMatch(/text-overflow:\s*ellipsis/);
		expect(habitName).toMatch(/font-size:\s*14px;\s*font-weight:\s*500/);
		// Second line stays on one line; progress truncates while streak and reminder stay whole.
		const meta = cssBlock(".checkpoint-view .cp-habit-meta {");
		expect(meta).toMatch(/flex-wrap:\s*nowrap/);
		expect(meta).toMatch(/min-width:\s*0/);
		expect(meta).toMatch(/font-size:\s*12px/);
		expect(bare).not.toContain(".checkpoint-view .cp-habits .cp-habit-meta");
		const metaProgress = cssBlock(".checkpoint-view .cp-habit-meta .cp-habit-progress {");
		expect(metaProgress).toMatch(/min-width:\s*0/);
		expect(metaProgress).toMatch(/text-overflow:\s*ellipsis/);
		expect(metaProgress).toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-habit-streak {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-habit-streak {")).toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-habit-bell {")).toMatch(/flex:\s*none/);
		expect(cssBlock(".checkpoint-view .cp-habit-bell {")).toMatch(/white-space:\s*nowrap/);

		// The controls' own rules are the Habits page's look; only there do they carry a touch area.
		const check = cssBlock(".checkpoint-view .cp-habit-check {");
		expect(check).toMatch(/width:\s*28px;\s*height:\s*28px/);
		expect(check).toMatch(/border:\s*var\(--border-width\) solid var\(--background-modifier-border\)/);
		const plus = cssBlock(".checkpoint-view button.cp-habit-plus {");
		expect(plus).toMatch(/height:\s*28px/);
		expect(plus).toMatch(/background:\s*var\(--cp-surface\)/);
		const amount = cssBlock(".checkpoint-view .cp-habit-amount {");
		expect(amount).toMatch(/height:\s*28px/);
		expect(amount).toMatch(/background:\s*var\(--cp-surface\)/);
		const add = cssBlock(".checkpoint-view button.cp-habit-add {");
		expect(add).toMatch(/background:\s*var\(--cp-accent-soft\)/);
		expect(add).toMatch(/color:\s*var\(--cp-accent-text\)/);
		expect(cssBlock(".checkpoint-view .cp-habits .cp-habit-check,")).toMatch(/position:\s*relative/);

		// Narrow: only quantity rows push controls under the name; padding stays matched to .cp-main; week strip tightens below 400px.
		const narrow = section.slice(section.indexOf("@container cp-habits (max-width: 560px)"));
		expect(narrow).not.toContain(".cp-habits-main");
		expect(narrow).toMatch(/\.cp-habit-row\.has-amount \.cp-habit-ctl\s*\{\s*grid-column:\s*2/);
		expect(narrow).not.toMatch(/\.cp-habit-row \.cp-habit-ctl\s*\{/);
		const tiny = cssBlock("@container cp-habits (max-width: 400px)", section);
		expect(tiny).toMatch(/\.cp-habit-week[\s\S]*gap:\s*2px/);
		expect(tiny).toMatch(/\.cp-habit-day-ring[\s\S]*width:\s*28px/);
		expect(tiny).toMatch(/\.cp-habit-day-name[\s\S]*font-size:\s*10\.5px/);

		// Detail pane cards, 2-line wrapping title and single-line subtitle.
		expect(cssBlock(".checkpoint-view .cp-habit-detail {", section.slice(section.indexOf("/* -- Detail")))).toMatch(/background:\s*var\(--cp-surface-pane\)/);
		const detailTitle = cssBlock(".checkpoint-view .cp-habit-detail-title h3 {");
		expect(detailTitle).toMatch(/-webkit-line-clamp:\s*2/);
		expect(detailTitle).not.toMatch(/white-space:\s*nowrap/);
		expect(cssBlock(".checkpoint-view .cp-habit-detail-title p {")).toMatch(/text-overflow:\s*ellipsis/);
		expect(cssBlock(".checkpoint-view .cp-stat {")).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(cssBlock(".checkpoint-view .cp-stat-label {")).toMatch(/color:\s*var\(--text-faint\);\s*font-size:\s*11\.5px/);
		expect(cssBlock(".checkpoint-view .cp-stat-value {")).toMatch(/font-size:\s*18px;[\s\S]*?font-weight:\s*var\(--font-semibold\)/);
		expect(cssBlock(".checkpoint-view .cp-habit-history,\n.checkpoint-view .cp-habit-checkins {")).toMatch(/background:\s*var\(--cp-surface\)/);
	});

	it("#247: habit dialog aligns icon and name, uses hairline choice cards, fixes Period select height, and shares time field styling", () => {
		const nameRow = cssBlock(".checkpoint-habit-dialog .cp-habit-name-row {");
		expect(nameRow).toMatch(/align-items:\s*center/);
		const iconBtn = cssBlock(".checkpoint-habit-dialog .cp-habit-icon-button {");
		expect(iconBtn).toMatch(/width:\s*var\(--cp-control-h\)/);
		expect(iconBtn).toMatch(/height:\s*var\(--cp-control-h\)/);
		const segBtn = cssBlock(".checkpoint-habit-dialog .cp-habit-seg button {");
		expect(segBtn).toMatch(/display:\s*flex/);
		expect(segBtn).toMatch(/flex-direction:\s*column/);
		expect(segBtn).toMatch(/align-items:\s*flex-start/);
		expect(segBtn).toMatch(/border-radius:\s*8px/);
		const segOn = cssBlock('.checkpoint-habit-dialog .cp-habit-seg button[aria-pressed="true"] {');
		expect(segOn).toMatch(/border-color:\s*var\(--cp-accent-border\)/);
		expect(segOn).toMatch(/background:\s*var\(--cp-accent-soft\)/);
		expect(bare).not.toContain(".cp-habit-seg.is-four");
		const period = cssBlock(".checkpoint-habit-dialog .cp-habit-select select {");
		expect(period).toMatch(/height:\s*var\(--cp-control-h\)/);
		expect(period).toMatch(/padding:\s*0 32px 0 10px/);
		expect(period).not.toMatch(/padding:\s*9px/);
		expect(cssBlock(".checkpoint-habit-dialog .cp-habit-time {")).toMatch(/padding:\s*0 10px/);
		const formText = cssBlock(".checkpoint-habit-dialog .cp-habit-goal-text,\n.checkpoint-habit-dialog .cp-habit-rem-text {");
		expect(formText).toMatch(/font-size:\s*var\(--font-ui-small\)/);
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
