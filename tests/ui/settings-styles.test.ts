import { describe, expect, it } from "vitest";
import { cssBlock, cssSection, uncommented } from "./styles-helpers";

// The settings cards sit inside Obsidian's own setting rows and dialogs, so several rules only work when their
// selector is at least as specific as Obsidian's. happy-dom has no layout, so these tests read the stylesheet.

const section = uncommented(cssSection("Settings cards"));
const rule = (selector: string, text: string = section): string => cssBlock(`${selector} {`, text);
const rules = [...section.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
	selectors: m[1]!.split(",").map((s) => s.trim()),
	body: m[2]!,
}));
// Obsidian stacks a setting row below this card width.
const stacked = (): string => cssBlock("@container (max-width: 400px)", section);
const activityQuery = /@container \(max-width: (\d+)px\) \{\s*\.cp-settings-page \.cp-activity-row \{/;

describe("AI apps settings styles (#282)", () => {
	it.each([
		["switch, port field and buttons are centred against name and description", ".cp-settings-card .setting-item", ["align-items: center"]],
		["the heading row stays on one line", ".cp-settings-heading-group .setting-item.cp-settings-heading", ["flex-wrap: nowrap"]],
		["the heading name does not wrap", ".cp-settings-heading .setting-item-name", ["white-space: nowrap"]],
	])("%s", (_behavior, selector, declarations) => {
		const body = rule(selector);
		for (const declaration of declarations) expect(body).toContain(`${declaration};`);
	});

	it("at narrow width the tool name and time take their own width first and both columns can end in dots", () => {
		const narrow = cssBlock(activityQuery.exec(section)![0].split("{")[0]!, section);
		expect(rule(".cp-settings-page .cp-activity-row", narrow)).toContain(
			"grid-template-columns: fit-content(70%) minmax(0, 1fr);",
		);
	});

	it("uses the four activity columns only when the tool name column holds the longest tool name", () => {
		const wide = rule(".cp-settings-page .cp-activity-row");
		const px = (property: string): number[] =>
			[...new RegExp(`${property}: ([^;]+);`).exec(wide)![1]!.matchAll(/(\d+)px/g)].map((m) => Number(m[1]));
		const fixedColumns = px("grid-template-columns").reduce((sum, width) => sum + width, 0);
		const taken = fixedColumns + 3 * px("gap")[0]! + 2 * px("padding").at(-1)!;
		// "Read lists and counts" is about 121 px at the small interface font.
		expect(Number(activityQuery.exec(section)![1]) - taken).toBeGreaterThanOrEqual(121);
	});

	it("leaves the dialog's narrow layout at its own width", () => {
		expect(cssBlock("@container (max-width: 420px)", section)).toContain(".cp-settings-dialog .cp-settings-pick");
	});

	it("keeps a long key name inside the card when the row is stacked, so it ends in dots", () => {
		const info = rules.filter((r) => r.selectors.includes(".cp-settings-card .setting-item-info"));
		expect(info.map((r) => r.body).join("")).toContain("max-width: 100%;");
	});

	it.each([
		["the key row buttons move to a second line when they do not fit", ".cp-settings-card .setting-item-control", "flex-wrap: wrap"],
		["the key row buttons share a line equally while they fit", ".cp-settings-card .setting-item-control button", "flex: 1 1 0"],
	])("stacked: %s", (_behavior, selector, declaration) => {
		expect(rule(selector, stacked())).toContain(`${declaration};`);
	});
});
