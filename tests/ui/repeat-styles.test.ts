import { describe, expect, it } from "vitest";
import { css, cssBlock, cssSection, selectors, uncommented } from "./styles-helpers";

// The repeat stylesheet section (marked "M7 recurrence" in styles.css); the visual pass (dark and light, wide and
// narrow) is done in real Obsidian. Its scoping, hygiene and place as the last block are checked with the other
// sections in layout-styles.test.ts.

const section = cssSection("M7 recurrence");
const bare = uncommented(section);
const all = uncommented(css);

describe("the repeat stylesheet section", () => {
	it("leaves the picker's controls the focus outline of every control, and gives the Repeat field one", () => {
		expect(cssBlock(".checkpoint-quick-add-modal .cp-repeat-button:focus-visible {")).toMatch(/outline:\s*2px solid var\(--cp-accent\)/);
		expect(bare).not.toMatch(/outline:\s*(none|0)/);
	});

	it("#218: a calendar entry's title sits beside its repeat icon, leaving the icon and the gap its room", () => {
		// The body wraps (a tall block puts the time on the next line): a title as wide as the body would drop below the
		// icon, out of a one-line short block.
		const icon = /\.cp-cal-repeat svg\s*\{[^}]*width:\s*(\d+)px/.exec(bare);
		const rule = /\.cp-cal-repeat \+ \.cp-cal-entry-text\s*\{([^}]*)\}/.exec(bare);
		expect(rule, "title after the repeat icon").not.toBeNull();
		const room = /max-width:\s*calc\(100% - (\d+)px\)/.exec(rule![1]!);
		// The icon, plus the body's 6 px gap.
		expect(Number(room?.[1])).toBe(Number(icon?.[1]) + 6);
	});

	it("#221: a title leaves the icons beside it their room: a note icon alone, and a repeat and a note icon", () => {
		const size = (cls: string) => Number(new RegExp(`\\.${cls} svg[^{]*\\{[^}]*width:\\s*(\\d+)px`).exec(bare)?.[1]);
		const room = (selector: string) => Number(new RegExp(`${selector.replace(/[.+]/g, "\\$&")}\\s*\\{[^}]*max-width:\\s*calc\\(100% - (\\d+)px\\)`).exec(bare)?.[1]);
		const [repeat, note] = [size("cp-cal-repeat") + 6, size("cp-cal-note") + 6];
		expect(room(".cp-cal-entry.has-note .cp-cal-entry-text")).toBe(note);
		expect(room(".cp-cal-entry.has-note .cp-cal-repeat + .cp-cal-entry-text")).toBe(repeat + note);
	});

	it("styles every part of the picker, the chip and the calendar states", () => {
		for (const cls of [
			".cp-repeat-presets",
			".cp-repeat-custom",
			".cp-repeat-head",
			".cp-repeat-every",
			".cp-repeat-days.is-faded",
			".cp-repeat-day.is-implied",
			".cp-repeat-day[aria-pressed=\"true\"]",
			".cp-repeat-month.is-faded",
			".cp-repeat-radio[aria-checked=\"true\"]",
			".cp-repeat-select",
			".cp-repeat-switch[aria-checked=\"true\"]",
			".cp-repeat-end",
			".cp-repeat-sum.is-problem",
			".cp-cal-entry.is-future",
			".cp-cal-repeat",
			".cp-cal-entry.is-noted",
			".cp-cal-note",
			".cp-day-line",
		]) {
			expect(bare, cls).toContain(cls);
		}
		// Future occurrences: faded, with a dashed edge.
		expect(section).toMatch(/\.cp-cal-entry\.is-future\s*\{[^}]*opacity:[^}]*border-left-style:\s*dashed/);
	});

	it("the row's repeat mark has no fill, and the typed and picked repeat pills are purple, from the theme variables", () => {
		expect(section).not.toMatch(/\.cp-meta-repeat[^{}]*\{[^}]*(background|color)/);
		expect(section).toMatch(/\.cp-qa-manual\[data-kind="recurrence"\]\s*\{[^}]*var\(--cp-purple-soft\)/);
	});

	it("restyles the popover's buttons with selectors one class stronger than its reset", () => {
		// `.checkpoint-view .cp-pop button` is (0,2,1); the picker's buttons are `.checkpoint-view .cp-pop .cp-opt` (0,3,0).
		const button = /\.cp-(opt|repeat-(back|day|radio|switch|end))(\[[^\]]*\]|\.is-[\w-]+|:[\w-]+)*$/;
		const found = selectors(all).filter((s) => button.test(s));
		expect(found.length).toBeGreaterThan(12);
		for (const sel of found) expect(sel).toMatch(/^\.checkpoint-(view|quick-add-modal) \.cp-pop /);
	});

	it("#247: the picker looks the same in the details and in Quick Add: each of its rules is for both", () => {
		const of = (scope: string) =>
			selectors(all)
				.filter((s) => s.startsWith(`${scope} `) && /\.cp-(opts?|stepper|month|repeat-(pop|presets|custom|head|back|every|days?|month|radio|select|switch|end|foot|sum))(?![\w-])/.test(s))
				.map((s) => s.slice(scope.length + 1))
				// The panel under the Repeat field is in Quick Add only.
				.filter((s) => !s.includes(".is-inline"))
				.sort();
		expect(of(".checkpoint-view").length).toBeGreaterThan(50);
		expect(of(".checkpoint-quick-add-modal")).toEqual(of(".checkpoint-view"));
	});
});
