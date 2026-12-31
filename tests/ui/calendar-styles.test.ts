import { describe, expect, it } from "vitest";
import { HOUR_PX, LABEL_PEEK_PX, initialScrollTop } from "../../src/ui/calendar/geometry";
import { css, cssBlock, cssSection, uncommented } from "./styles-helpers";

// The calendar stylesheet section and the initial scroll it is drawn for. The section's scoping and hygiene are
// checked with the other sections in layout-styles.test.ts.

const MARK = "/* == M3 calendar == */";
const section = cssSection("M3 calendar");

describe("calendar stylesheet section", () => {
	it("gives entries and header controls the accent focus ring", () => {
		expect(section).toMatch(/\.cp-cal-entry:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--cp-accent\)/);
		expect(section).toMatch(/\.cp-cal-daynum:focus-visible/);
	});

	it("keeps the hour height in one place that matches the scroll math", () => {
		const m = /--cp-cal-hour:\s*(\d+)px/.exec(section);
		expect(Number(m?.[1])).toBe(HOUR_PX);
		expect(HOUR_PX).toBe(48);
	});

	it("keeps 7 week columns and scrolls horizontally inside the grid below 800 px", () => {
		const start = section.indexOf("@container cp-app (max-width: 800px)");
		expect(start).toBeGreaterThan(-1);
		const q = section.slice(start);
		expect(q).toMatch(/\.cp-cal-week-inner\s*\{[^}]*min-width:\s*\d+px/);
		expect(section).toMatch(/\.cp-cal-scroller\s*\{[^}]*overflow:\s*auto/);
		expect(section).toMatch(/\.cp-cal-sticky\s*\{[^}]*position:\s*sticky[^}]*top:\s*0/);
		expect(section).toMatch(/grid-template-columns:[^;]*repeat\(7,\s*minmax\(0,\s*1fr\)\)/);
	});

	it("truncates month titles and keeps a 7-column grid", () => {
		expect(section).toMatch(/\.cp-cal-cell\s*\{[^}]*min-width:\s*0/);
		expect(section).toMatch(/\.cp-cal-entry-text\s*\{[^}]*text-overflow:\s*ellipsis/);
	});

	it("below 1200 px the drawers start under the header and the unscheduled one yields to the details", () => {
		const start = section.indexOf("@container cp-app (max-width: 1200px)");
		expect(start).toBeGreaterThan(-1);
		const q = section.slice(start, section.indexOf("@container cp-app (max-width: 800px)"));
		expect(q).toMatch(/\.cp-cal-unscheduled\s*\{[^}]*position:\s*absolute[^}]*top:\s*var\(--cp-cal-drawer-top/);
		expect(q).toMatch(/\.cp-calendar \.cp-details-pane\s*\{[^}]*top:\s*var\(--cp-cal-drawer-top/);
		expect(q).toMatch(/\.cp-calendar\.has-details \.cp-cal-unscheduled\s*\{[^}]*display:\s*none/);
	});

	it("timed blocks keep a minimum height so 5 to 15 minute blocks stay clickable", () => {
		expect(section).toMatch(/\.cp-cal-daycol > \.cp-cal-entry\.is-block\s*\{[^}]*min-height:\s*20px/);
	});

	it("#339: a +k is as high as the shortest block, and fits the strip that the blocks of its group leave", () => {
		const px = (block: string, name: string) => Number(new RegExp(`(?:^|[\\s;{])${name}:\\s*(\\d+)px`).exec(block)?.[1]);
		const blocks = cssBlock(".checkpoint-view .cp-cal-daycol > .cp-cal-entry.is-block {", section);
		const more = cssBlock(".checkpoint-view .cp-cal-folded {", section);
		expect(px(more, "height")).toBe(px(blocks, "min-height"));
		expect(px(cssBlock(".checkpoint-view .cp-cal-daycol > .cp-cal-entry.is-crowded {", section), "--cp-cal-strip")).toBe(px(more, "width") + 2 * px(more, "right"));
		expect(blocks).toMatch(/left:\s*calc\(\(100% - var\(--cp-cal-strip, 0px\)\)/);
		expect(blocks).toMatch(/width:\s*calc\(\(100% - var\(--cp-cal-strip, 0px\)\)/);
	});

	it("#339: a +k lies no higher than a block, so that what comes later in the day is on top; only the keyboard focus raises it, and its list is above all", () => {
		const z = (selector: string) => /z-index:\s*(\d+)/.exec(cssBlock(`.checkpoint-view ${selector} {`, section))?.[1];
		expect(z(".cp-cal-folded-button")).toBe(z(".cp-cal-daycol > .cp-cal-entry.is-block"));
		expect(z(".cp-cal-folded-button:focus-visible")).toBe(z(".cp-cal-entry:focus-visible"));
		// The wrapper has none of its own: it would keep the list, where that is not in the top layer, down among the blocks.
		expect(z(".cp-cal-folded")).toBeUndefined();
	});

	it("styles the states the design calls for", () => {
		for (const sel of [".cp-cal-entry.is-noduration", ".cp-cal-entry.is-deadline", ".cp-cal-entry.is-past", ".cp-cal-entry.is-missed", ".cp-cal-entry.is-completed", ".cp-cal-now"]) {
			expect(section, sel).toContain(sel);
		}
		expect(section).toMatch(/\.cp-cal-entry\.is-noduration\s*\{[^}]*dashed/);
		expect(section).toMatch(/\.cp-cal-entry\.is-completed\s*\{[^}]*line-through/);
	});

	it("#218: a calendar entry's title sits beside its repeat icon, leaving the icon and the gap its room", () => {
		// The body wraps (a tall block puts the time on the next line): a title as wide as the body would drop below the
		// icon, out of a one-line short block.
		const icon = /\.cp-cal-repeat svg\s*\{[^}]*width:\s*(\d+)px/.exec(section);
		const room = /max-width:\s*calc\(100% - (\d+)px\)/.exec(cssBlock(".checkpoint-view .cp-cal-repeat + .cp-cal-entry-text {", section));
		// The icon, plus the body's 6 px gap.
		expect(Number(room?.[1])).toBe(Number(icon?.[1]) + 6);
	});

	it("#247: calendar header keeps non-wrapping buttons and compacts Unscheduled below 1160 px so 900 px stays on one row", () => {
		const btn = cssBlock(".checkpoint-view .cp-bordered-button {");
		expect(btn).toMatch(/white-space:\s*nowrap/);
		expect(btn).toMatch(/height:\s*var\(--cp-control-h\)/);
		const start = section.indexOf("@container cp-app (max-width: 1160px)");
		expect(start).toBeGreaterThan(-1);
		expect(start).toBeGreaterThan(section.indexOf("@container cp-app (max-width: 1200px)"));
		expect(start).toBeLessThan(section.indexOf("@container cp-app (max-width: 800px)"));
		const q1160 = section.slice(start, section.indexOf("@container cp-app (max-width: 800px)"));
		expect(q1160).toMatch(/\.cp-cal-unscheduled-label\s*\{[^}]*display:\s*none/);
		expect(q1160).toMatch(/\.cp-cal-header\s*\{[^}]*gap:/);
		expect(q1160).toMatch(/\.cp-cal-title\s*\{[^}]*font-size:/);
		expect(q1160).toMatch(/\.cp-cal-main\s*\{[^}]*padding:/);
		expect(section.slice(0, start)).toMatch(/\.cp-cal-header \.cp-segmented\s*\{[^}]*margin-left:\s*auto/);
		expect(section.slice(section.indexOf("@container cp-app (max-width: 800px)"))).toMatch(/\.cp-cal-header \.cp-segmented\s*\{[^}]*margin-left:\s*0/);
	});

	it("#247: at phone width the view menu stays on the title's row, and no icon button lies over the one beside it", () => {
		const phone = section.slice(section.indexOf("@container cp-app (max-width: 560px)"));
		expect(phone).toMatch(/\.cp-cal-nav,[^{]*\.cp-segmented,[^{]*\.cp-cal-unscheduled-toggle\s*\{\s*order:\s*1/);
		expect(phone).toMatch(/\.cp-cal-title\s*\{[^}]*flex:\s*0 0 calc\(100% - 2 \* var\(--cp-control-h\) - 12px\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-header .cp-icon-button::after {")).toMatch(/width:\s*calc\(100% \+ 4px\)/);
	});

	it("#247: week and month cards use --cp-card-radius, bordered header buttons, --cp-surface-pane drawer, and accent today styling with no blue", () => {
		const bare = uncommented(section);
		expect(bare).not.toContain("--cp-blue");
		expect(bare).not.toMatch(/\.cp-cal-daycol\.is-today\s*\{/);
		const btn = cssBlock(".checkpoint-view .cp-bordered-button {", css);
		expect(btn).toMatch(/border:\s*var\(--border-width\) solid var\(--background-modifier-border\)/);
		expect(btn).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-week,\n.checkpoint-view .cp-cal-month {", section)).toMatch(/border-radius:\s*var\(--cp-card-radius\)/);
		const dayhead = cssBlock(".checkpoint-view .cp-cal-dayhead {", section);
		expect(dayhead).not.toMatch(/flex-direction:\s*column/);
		expect(cssBlock(".checkpoint-view .cp-cal-dow {", section)).toMatch(/color:\s*var\(--text-faint\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-dayhead.is-today {", section)).toMatch(/background:\s*var\(--cp-accent-soft\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-dayhead.is-today .cp-cal-dow {", section)).toMatch(/color:\s*var\(--cp-accent-text\)/);
		const todayDom = cssBlock(".checkpoint-view .cp-cal-dayhead.is-today .cp-cal-dom {", section);
		expect(todayDom).toMatch(/background:\s*var\(--cp-accent\)/);
		expect(todayDom).toMatch(/color:\s*var\(--text-on-accent\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-sticky {", section)).toMatch(/background:\s*var\(--cp-surface\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-allday {", section)).toMatch(/background:\s*var\(--cp-surface-elevated\)/);
		const now = cssBlock(".checkpoint-view .cp-cal-now {", section);
		expect(now).toMatch(/border-top:\s*1px solid var\(--cp-accent\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-now::before {", section)).toMatch(/background:\s*var\(--cp-accent\)/);
		const selZ = Number(/z-index:\s*(\d+)/.exec(cssBlock(".checkpoint-view .cp-cal-entry.is-selected {", section))?.[1] ?? 1);
		const nowZ = Number(/z-index:\s*(\d+)/.exec(now)?.[1] ?? 0);
		expect(nowZ).toBeGreaterThan(selZ);
		expect(cssBlock(".checkpoint-view .cp-cal-cell.is-today {", section)).toMatch(/background:\s*var\(--cp-accent-soft\)/);
		const monthToday = cssBlock(".checkpoint-view .cp-cal-cell.is-today .cp-cal-daynum,", section);
		expect(monthToday).toMatch(/background:\s*var\(--cp-accent\)/);
		expect(monthToday).toMatch(/color:\s*var\(--text-on-accent\)/);
		expect(cssBlock(".checkpoint-view .cp-cal-daynum {", section)).toMatch(/margin-left:\s*auto/);
		expect(cssBlock(".checkpoint-view .cp-cal-unscheduled {", section)).toMatch(/background:\s*var\(--cp-surface-pane\)/);
	});

	it.each<[string, string, string, RegExp[], RegExp[]]>([
		[
			"all-day and month entry",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry {",
			[/--cp-cal-bg:\s*var\(--cp-surface\)/, /--cp-cal-edge:\s*var\(--cp-hue,\s*var\(--cp-accent\)\)/, /border:\s*var\(--border-width\) solid var\(--background-modifier-border\)/, /border-left:\s*3px solid var\(--cp-cal-edge\)/, /border-radius:\s*5px/],
			[/--cp-hue-soft/, /--cp-red-soft/],
		],
		[
			"timed block",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-block:not(.is-month) {",
			[/--cp-cal-bg:\s*var\(--cp-surface-elevated\)/, /--cp-cal-shadow:\s*var\(--cp-card-shadow\)/, /border-radius:\s*7px/],
			[/--shadow-s/],
		],
		[
			"deadline",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-deadline {",
			[/--cp-cal-edge:\s*var\(--cp-orange\)/, /color:\s*var\(--cp-orange-text\)/],
			[/999px/, /transparent/],
		],
		[
			"past and still open",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-past {",
			[/--cp-cal-edge:\s*var\(--cp-red\)/, /color:\s*var\(--text-muted\)/],
			[/--cp-cal-bg/, /--cp-red-soft/],
		],
		[
			"missed deadline",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-missed {",
			[/--cp-cal-edge:\s*var\(--cp-red\)/, /color:\s*var\(--cp-red-text\)/],
			[/--cp-cal-bg/, /--cp-red-soft/],
		],
		[
			"no duration",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-noduration {",
			[/border-style:\s*dashed/],
			[/--cp-cal-bg/],
		],
		[
			"coming date of a repeat",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-future {",
			[/opacity:\s*0\.55/, /border-left-style:\s*dashed/],
			[/--cp-cal-bg/],
		],
		[
			"completed",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-completed {",
			[/opacity:\s*0\.55/, /text-decoration:\s*line-through/],
			[/--cp-cal-bg/],
		],
		[
			"selected",
			"M3 calendar",
			".checkpoint-view .cp-cal-entry.is-selected {",
			[/outline:\s*1px solid var\(--cp-accent\)/],
			[/--cp-cal-bg/, /--cp-cal-edge/, /border-left/],
		],
	])("#247: entry look for %s uses neutral fill and left-edge color", (_name, secName, head, present, absent) => {
		const block = cssBlock(head, cssSection(secName));
		for (const p of present) expect(block).toMatch(p);
		for (const p of absent) expect(block).not.toMatch(p);
	});
	it("#247: calendar entries give text enough line height for descenders and share --cp-link-h across sections", () => {
		const entry = cssBlock(".checkpoint-view .cp-cal-entry {", section);
		expect(entry).toMatch(/line-height:\s*1\.4/);
		expect(cssBlock(".checkpoint-view .cp-cal-entry-time,", section)).toMatch(/line-height:\s*1\.2/);
		expect(cssBlock(".checkpoint-view .cp-cal-entry.is-month .cp-cal-entry-body {", section)).toMatch(/padding:\s*0 6px/);
		expect(css).toContain("--cp-card-shadow: 0 1px 2px var(--background-modifier-box-shadow);");
		expect(css).not.toContain("--cp-cal-link-h");
		expect(cssBlock(".checkpoint-view .cp-cal-more,", section)).toMatch(/min-height:\s*var\(--cp-link-h\)/);
	});
});

describe("initial scroll", () => {
	it("is 07:00 or one hour before now, whichever is later, only when today is visible", () => {
		expect(initialScrollTop(5 * 60, true)).toBe(7 * HOUR_PX - LABEL_PEEK_PX);
		expect(initialScrollTop(12 * 60, true)).toBe(11 * HOUR_PX - LABEL_PEEK_PX);
		expect(initialScrollTop(9 * 60 + 30, true)).toBe(8 * HOUR_PX - LABEL_PEEK_PX); // 08:30 snaps to 08:00
		expect(initialScrollTop(13 * 60 + 5, true)).toBe(12 * HOUR_PX - LABEL_PEEK_PX);
		expect(initialScrollTop(23 * 60, false)).toBe(7 * HOUR_PX - LABEL_PEEK_PX);
	});

	it("leaves room above the hour line for half its label, so the first visible label is not cut", () => {
		// The label is centred on its line by `top: -0.55em` at 11 px; half of it is about 6 px.
		expect(section).toMatch(/\.cp-cal-hour-label\s*\{[^}]*top:\s*-0\.55em/);
		expect(section).toMatch(/\.cp-cal-hour-label\s*\{[^}]*font-size:\s*11px/);
		expect(LABEL_PEEK_PX).toBeGreaterThanOrEqual(Math.ceil(11 * 0.55));
		expect(LABEL_PEEK_PX).toBeLessThan(HOUR_PX / 2);
	});

	it("keeps the 00:00 label inside the body at scroll 0 (it sits below its line, not above)", () => {
		const m = /\.cp-cal-hour-label:first-child\s*\{[^}]*top:\s*(\d+)px/.exec(section);
		expect(Number(m?.[1])).toBeGreaterThanOrEqual(0);
	});
});

describe("all-day overflow and short blocks (stylesheet)", () => {
	it("styles the +k more and Show less controls like the month's, with a focus ring", () => {
		expect(section).toMatch(/\.cp-cal-more,\s*\.checkpoint-view \.cp-cal-allday-more,\s*\.checkpoint-view \.cp-cal-allday-less\s*\{/);
		expect(section).toMatch(/\.cp-cal-allday-more:focus-visible/);
		expect(section).toMatch(/\.cp-cal-allday-less:focus-visible/);
	});

	it("keeps a short block to one line: a fixed one-line body, hidden overflow, ellipsized title", () => {
		const rule = /\.cp-cal-entry\.is-short \.cp-cal-entry-body\s*\{([^}]*)\}/.exec(section);
		expect(rule, "short block body rule").not.toBeNull();
		expect(rule![1]).toMatch(/height:\s*1\.4em/);
		// The time wraps out of the one-line box (hidden) instead of being cut mid-glyph.
		const body = cssBlock(".checkpoint-view .cp-cal-entry-body {", section);
		expect(body).toMatch(/overflow:\s*hidden/);
		expect(body).toMatch(/align-content:\s*flex-start/);
		expect(body).toMatch(/flex-wrap:\s*wrap/);
		expect(section).toMatch(/\.cp-cal-entry-text\s*\{[^}]*text-overflow:\s*ellipsis/);
	});

	it("keeps the hover feedback on a short block, whose body is only one line tall", () => {
		expect(section).toMatch(/\.cp-cal-entry\.is-short:hover\s*\{/);
		expect(section).toMatch(/\.cp-cal-entry\.is-short:hover \.cp-cal-entry-body\s*\{[^}]*background:\s*none/);
	});
});

describe("status bar room", () => {
	// Outside the calendar section: Obsidian's fixed status bar overlaps the bottom right of every section.
	const before = uncommented(css.slice(0, css.indexOf(MARK)));

	it("keeps the room inside each column, not on the body, so backgrounds reach the bottom edge", () => {
		expect(before).not.toMatch(/\.checkpoint-view \.cp-body\s*\{[^}]*padding-bottom/);
		expect(before).toMatch(/\.checkpoint-view \.cp-app\s*\{[^}]*--cp-status-bar-room:\s*calc\(/);
		const all = uncommented(css);
		for (const sel of ["cp-sidebar-pane", "cp-main", "cp-details-pane", "cp-cal-main", "cp-cal-unscheduled", "cp-matrix-main"]) {
			const m = new RegExp(`\\.checkpoint-view \\.${sel}\\s*\\{([^}]*)\\}`).exec(all);
			expect(m?.[1], sel).toMatch(/padding:[^;]*var\(--cp-status-bar-room\)/);
		}
	});

	it("uses theme variables only (Obsidian exposes no status bar height) and not in the mobile app, which has none", () => {
		const m = /--cp-status-bar-room:\s*([^;]+);/.exec(before);
		expect(m?.[1]).toContain("var(--");
		expect(before).toMatch(/body\.is-mobile \.checkpoint-view \.cp-app\s*\{[^}]*--cp-status-bar-room:\s*0px/);
	});

	it.each([
		["a phone whose bottom bar floats over the page", "body.is-phone.is-floating-nav .checkpoint-view .cp-app", "var(--view-bottom-spacing"],
		["a phone in full screen", "body.is-phone.auto-full-screen .checkpoint-view .cp-app", "var(--view-bottom-spacing"],
		["a tablet", "body.is-tablet .checkpoint-view .cp-app", "var(--safe-area-inset-bottom"],
	])("#261: on %s the same room keeps the end of a page above what covers it", (_name, selector, room) => {
		expect(cssBlock(selector)).toContain(`--cp-status-bar-room: ${room}`);
	});

	it("does not touch the container-query setup of .cp-app", () => {
		expect(before).toMatch(/\.checkpoint-view \.cp-app\s*\{[^}]*container-type:\s*inline-size/);
		expect(before).toMatch(/\.checkpoint-view \.cp-app\s*\{[^}]*container-name:\s*cp-app/);
		expect(before).not.toMatch(/\.cp-app\s*\{[^}]*padding/);
	});
});
