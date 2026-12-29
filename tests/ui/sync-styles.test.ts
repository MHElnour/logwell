import { describe, expect, it } from "vitest";
import { escapeRegExp } from "../helpers";
import { cssSection } from "./styles-helpers";

// The stylesheet section of the TickTick sync UI. Its scoping and hygiene are checked with the other sections in
// layout-styles.test.ts.

const section = cssSection("Issue #6 TickTick sync");

describe("TickTick sync stylesheet section", () => {
	it("gives the dialog's list rows a visible keyboard focus", () => {
		expect(section).toMatch(/\.cp-tt-option:focus-visible/);
		expect(section).toMatch(/\.cp-tt-titles:focus-visible/);
	});

	it("#247: frames TickTick list, count and title boxes as hairline cards on --cp-surface-elevated with a left-edged warning", () => {
		for (const sel of [".checkpoint-tt-dialog .cp-tt-options", ".checkpoint-tt-dialog .cp-tt-count", ".checkpoint-tt-dialog .cp-tt-titles"]) {
			expect(section, sel).toMatch(new RegExp(`${escapeRegExp(sel)}\\s*\\{[^}]*background:\\s*var\\(--cp-surface-elevated\\)`));
			expect(section, sel).toMatch(new RegExp(`${escapeRegExp(sel)}\\s*\\{[^}]*border-radius:\\s*var\\(--cp-card-radius\\)`));
		}
		expect(section).toMatch(/\.cp-tt-warn\s*\{[^}]*border-left:\s*3px solid var\(--cp-yellow\)/);
		expect(section).toMatch(/\.cp-tt-warn\s*\{[^}]*background:\s*var\(--cp-yellow-soft\)/);
	});
});
