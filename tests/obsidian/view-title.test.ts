// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

// Issue 20: with no database file loaded the view tab says "Logwell", the plugin's name.

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	FileView: class {
		file: { basename: string } | null = null;
		scope: unknown = null;
		app = { scope: {} };
		containerEl = document.createElement("div");
	},
	Scope: class {
		register(modifiers: string[], key: string, run: (evt: KeyboardEvent) => unknown): void {
			if (modifiers[0] === "Mod" && key === "Enter") modEnter = run;
		}
	},
}));
let modEnter: (evt: KeyboardEvent) => unknown = () => undefined;

async function makeView() {
	const { CheckpointView } = await import("../../src/obsidian/CheckpointView");
	return new CheckpointView({} as never, {} as never);
}

describe("view tab title", () => {
	it("says Logwell when no file is loaded", async () => {
		const view = await makeView();
		expect(view.getDisplayText()).toBe("Logwell");
	});

	it("shows the database name when a file is loaded", async () => {
		const view = await makeView();
		(view as unknown as { file: { basename: string } }).file = { basename: "Work" };
		expect(view.getDisplayText()).toBe("Work");
	});
});

describe("Cmd/Ctrl+Enter in the view", () => {
	it("#335: completes the focused row once per press, however long the key is held", async () => {
		const view = await makeView();
		const row = view.containerEl.appendChild(document.createElement("div"));
		row.className = "cp-task-row";
		row.tabIndex = 0;
		// Obsidian's own additions to every element.
		Object.assign(view.containerEl, { doc: document });
		Object.assign(row, { instanceOf: () => true });
		document.body.append(view.containerEl);
		row.focus();
		const toggled = vi.fn();
		row.addEventListener("cp-toggle-complete", toggled);
		const press = (repeat: boolean) => modEnter(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, repeat }));
		expect([press(false), press(true), press(true)]).toEqual([false, false, false]);
		expect(toggled).toHaveBeenCalledTimes(1);
		view.containerEl.remove();
	});
});
