import { describe, expect, it } from "vitest";
import { cssBlock, cssSection, uncommented } from "./styles-helpers";

// The settings cards sit inside Obsidian's own setting rows and dialogs, so several rules only work when their
// selector is at least as specific as Obsidian's. happy-dom has no layout, so these tests read the stylesheet.

const section = uncommented(cssSection("Settings cards"));
const rule = (selector: string, text: string = section): string => cssBlock(`${selector} {`, text);
const narrow = cssBlock("@container (max-width: 420px)", section);

describe("AI apps settings styles (#282)", () => {
	it.each([
		[
			"divider lines reach the card edges, past Obsidian's inset divider",
			".cp-settings-card .setting-items > .setting-item:not(.setting-item-heading)::before",
			["left: 0", "right: 0"],
		],
		["switch, port field and buttons are centred against name and description", ".cp-settings-card .setting-item", ["align-items: center"]],
		[
			"the group around the Access keys heading is no card",
			".cp-settings-heading-group",
			["--setting-items-background: transparent", "--setting-items-border-width: 0"],
		],
		[
			"the heading spans the card width on one line",
			".cp-settings-heading-group .setting-item.cp-settings-heading",
			["padding: 0", "margin-bottom: 0", "flex-wrap: nowrap"],
		],
		["the heading name does not wrap", ".cp-settings-heading .setting-item-name", ["white-space: nowrap"]],
		["the keys card follows its heading closely", ".cp-settings-heading-group + .cp-settings-card", ["margin-top: 8px"]],
		["dialog text has one size", ".cp-settings-dialog .modal-content", ["font-size: var(--font-ui-small)"]],
		[
			"Revoke in a key row is a normal button",
			".cp-settings-card button.mod-destructive",
			["background-color: var(--interactive-normal)"],
		],
		["Revoke in a key row still reacts to hover", ".cp-settings-card button.mod-destructive:hover", ["background-color: var(--interactive-hover)"]],
	])("%s", (_behavior, selector, declarations) => {
		const body = rule(selector);
		for (const declaration of declarations) expect(body).toContain(`${declaration};`);
	});

	it("only the badge and the code are smaller than the dialog text, and no rule repeats its size", () => {
		const sized = [...section.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
			.filter((m) => m[1]!.includes(".cp-settings-dialog") && m[2]!.includes("font-size: var(--font-ui-small);"))
			.map((m) => m[1]!.trim());
		expect(sized).toEqual([".cp-settings-dialog .modal-content"]);
	});

	it("at narrow width the tool name and time take their own width first and both columns can end in dots", () => {
		expect(rule(".cp-settings-page .cp-activity-row", narrow)).toContain(
			"grid-template-columns: fit-content(70%) minmax(0, 1fr);",
		);
	});
});
