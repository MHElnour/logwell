// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ImportPreview } from "../../src/app/DataService";
import { COLLECTIONS, type CollectionName } from "../../src/persistence/schema";

// The Import backup preview: the counts table and the list of records a merge would change, in words.

const modals = vi.hoisted(() => ({ last: null as { contentEl: HTMLElement } | null }));

vi.mock("obsidian", async (importOriginal) => {
	const original = await importOriginal<Record<string, unknown>>();
	class FakeModal {
		contentEl = document.createElement("div");
		constructor(readonly app: unknown) {
			modals.last = this;
		}
		setTitle(): void {}
		open(): void {
			(this as unknown as { onOpen(): void }).onOpen();
		}
		close(): void {
			(this as unknown as { onClose(): void }).onClose();
		}
	}
	class FakeSetting {
		constructor(readonly el: unknown) {}
		addButton(cb: (b: Record<string, () => unknown>) => void): this {
			const btn: Record<string, () => unknown> = {};
			for (const k of ["setButtonText", "setCta", "setDestructive", "onClick"]) btn[k] = () => btn;
			cb(btn);
			return this;
		}
	}
	return { ...original, Modal: FakeModal, Setting: FakeSetting };
});

beforeAll(() => {
	// Obsidian's createEl, addClass and empty, which happy-dom does not have.
	const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
	proto.createEl = function (this: HTMLElement, tag: string, o: { cls?: string; text?: string } = {}) {
		const node = this.ownerDocument.createElement(tag);
		if (o.cls !== undefined) node.className = o.cls;
		if (o.text !== undefined) node.textContent = o.text;
		this.appendChild(node);
		return node;
	};
	proto.addClass = function (this: HTMLElement, c: string) {
		this.classList.add(c);
	};
	proto.empty = function (this: HTMLElement) {
		this.replaceChildren();
	};
});

const counts = Object.fromEntries(COLLECTIONS.map((c) => [c, 1])) as Record<CollectionName, number>;

/** The text and elements of the preview of a backup. */
async function show(over: Partial<ImportPreview>): Promise<HTMLElement> {
	const { showImportPreview } = await import("../../src/obsidian/ImportModal");
	const preview = { schemaVersion: 6, migratedFrom: null, counts, changes: [], issues: [], ...over } as unknown as ImportPreview;
	void showImportPreview({} as never, "backup.json", preview);
	return modals.last!.contentEl;
}

describe("import preview", () => {
	it("#137: names every collection in words, sections included, never by its key", async () => {
		const content = await show({ changes: [{ collection: "sections", id: "s1", label: "Doing", kind: "add" }] });
		const text = content.textContent ?? "";
		const cells = [...content.querySelectorAll(".checkpoint-import-counts td:first-child")].map((td) => td.textContent);
		expect(cells).toHaveLength(COLLECTIONS.length);
		expect(cells).toContain("Sections");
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
});
