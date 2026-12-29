import { describe, expect, it } from "vitest";
import { escapeRegExp } from "../helpers";
import { css, cssBlock, cssSection, selectors, uncommented } from "./styles-helpers";

// The repeat stylesheet section (marked "M7 recurrence" in styles.css); the visual pass (dark and light, wide and
// narrow) is done in real Obsidian. Its scoping, hygiene and place as the last block are checked with the other
// sections in layout-styles.test.ts.

const section = cssSection("M7 recurrence");
const bare = uncommented(section);
const all = uncommented(css);

describe("the repeat stylesheet section", () => {
	const ring = /outline:\s*2px solid var\(--cp-accent\)/;

	it("#247: no control of the picker loses its focus ring; the number of a stepper shows its own around the field", () => {
		expect(cssBlock(".checkpoint-quick-add-modal .cp-repeat-button:focus-visible {")).toMatch(ring);
		expect(cssBlock(".checkpoint-view .cp-pop input:focus-visible,\n.checkpoint-quick-add-modal .cp-pop input:focus-visible {")).toMatch(ring);
		const withoutRing = [...all.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
			.filter((m) => /outline:\s*(none|0)/.test(m[2]!))
			.flatMap((m) => selectors(`${m[1]}{}`))
			.filter((s) => /\.cp-(opts?|stepper|month|segmented|switch|repeat-[\w-]+)(?![\w-])/.test(s));
		expect(withoutRing.filter((s) => !s.endsWith(".cp-pop .cp-stepper input:focus-visible") && !/\.cp-pop\.cp-repeat-pop:focus$/.test(s))).toEqual([]);
		expect(cssBlock(".checkpoint-view .cp-stepper label:focus-within::after {")).toMatch(ring);
	});

	it("#247: the switch of the picker and of the habit dialog share one style, each with its size", () => {
		expect(selectors(all).filter((s) => /switch/.test(s) && /::after/.test(s)).every((s) => s.includes(".cp-switch"))).toBe(true);
		expect(cssBlock(".checkpoint-view .cp-switch {")).toMatch(/--cp-switch-w:\s*30px;\s*--cp-switch-h:\s*18px;\s*--cp-switch-inset:\s*2px;/);
		expect(cssBlock(".checkpoint-habit-dialog .cp-habit-switch {")).toMatch(/--cp-switch-w:\s*40px;\s*--cp-switch-h:\s*24px;\s*--cp-switch-inset:\s*3px;\s*--cp-switch-off:\s*var\(--background-modifier-border\)/);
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
		const room = (selector: string) => Number(new RegExp(`${escapeRegExp(selector)}\\s*\\{[^}]*max-width:\\s*calc\\(100% - (\\d+)px\\)`).exec(bare)?.[1]);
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
			".cp-repeat-switch",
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

	it("the row's repeat mark has no fill, and the typed and picked repeat chips are neutral with purple icons", () => {
		expect(section).not.toMatch(/\.cp-meta-repeat[^{}]*\{[^}]*(background|color)/);
		expect(section).toMatch(/\.cp-qa-manual\[data-kind="recurrence"\] \.cp-qa-chip-icon\s*\{[^}]*var\(--cp-purple-text\)/);
		expect(section).toMatch(/\.cp-qa-span-applied\.cp-qa-tok-repeat\s*\{[^}]*var\(--cp-purple-soft\)/);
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
				.filter((s) => s.startsWith(`${scope} `) && /\.cp-(opts?|stepper|switch|month|repeat-(pop|presets|custom|head|back|every|days?|month|radio|select|switch|end|foot|sum))(?![\w-])/.test(s))
				.map((s) => s.slice(scope.length + 1))
				// The panel under the Repeat field is in Quick Add only.
				.filter((s) => !s.includes(".is-inline"))
				.sort();
		expect(of(".checkpoint-view").length).toBeGreaterThan(50);
		expect(of(".checkpoint-quick-add-modal")).toEqual(of(".checkpoint-view"));
	});
});
