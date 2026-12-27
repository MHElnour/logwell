// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { ImportPreview } from "../../src/app/DataService";
import { COLLECTIONS, type CollectionName } from "../../src/persistence/schema";
import { dialogs } from "./fake-dialog";

// The Import backup preview: the counts table and the list of records a merge would change, in words.

vi.mock("obsidian", async (importOriginal) => {
	const { FakeModal, FakeSetting } = await import("./fake-dialog");
	return { ...(await importOriginal<Record<string, unknown>>()), Modal: FakeModal, Setting: FakeSetting };
});

const counts = Object.fromEntries(COLLECTIONS.map((c) => [c, 1])) as Record<CollectionName, number>;

/** The text and elements of the preview of a backup. */
async function show(over: Partial<ImportPreview>): Promise<HTMLElement> {
	const { showImportPreview } = await import("../../src/obsidian/ImportModal");
	const preview = { schemaVersion: 6, migratedFrom: null, counts, changes: [], issues: [], ...over } as unknown as ImportPreview;
	void showImportPreview({} as never, "backup.json", preview);
	return dialogs.last!.contentEl;
}

describe("import preview", () => {
	it("#137: names every collection in words, sections included, never by its key", async () => {
		const content = await show({ changes: [{ collection: "sections", id: "s1", label: "Doing", kind: "add" }] });
		const text = content.textContent ?? "";
		const cells = [...content.querySelectorAll(".checkpoint-import-counts td:first-child")].map((td) => td.textContent);
		expect(cells).toHaveLength(COLLECTIONS.length);
		expect(cells).toEqual(expect.arrayContaining(["Sections", "Calendar links"]));
		expect(cells.every((c) => /^[A-Z]/u.test(c ?? ""))).toBe(true);
		expect(text).toContain("Sections: Doing (new)");
		expect(text).not.toMatch(/\bsections\b/u);
	});

	it("#221: lists what was repaired in the backup without a click, and nothing for a sound one", async () => {
		const issue = 'The repeating task "Gym" had two notes on October 5: "Day.md" stays linked, the link to "Gym.md" was removed.';
		const content = await show({ issues: [issue] });
		expect(content.textContent).toContain("Repaired in this backup:");
		expect([...content.querySelectorAll(":scope > ul > li")].map((li) => li.textContent)).toEqual([issue]);
		expect((await show({})).textContent).not.toContain("Repaired");
	});

	it("#221: a long list of repairs is cut with the number left out", async () => {
		const items = [...(await show({ issues: Array.from({ length: 203 }, (_, i) => `Repair ${i}`) })).querySelectorAll(":scope > ul > li")];
		expect(items).toHaveLength(201);
		expect(items.at(-1)?.textContent).toBe("… and 3 more");
	});

	it("#247: puts the shared dialog token class and accent class on the modal element", async () => {
		const { showImportPreview } = await import("../../src/obsidian/ImportModal");
		const preview = { schemaVersion: 6, migratedFrom: null, counts, changes: [], issues: [] } as unknown as ImportPreview;
		void showImportPreview({} as never, "backup.json", preview, null, "cp-accent-orange");
		expect(dialogs.last!.modalEl.classList.contains("checkpoint-icon-picker")).toBe(true);
		expect(dialogs.last!.modalEl.classList.contains("cp-accent-orange")).toBe(true);
	});
});
