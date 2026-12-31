// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewHost } from "../../src/obsidian/host";

// The keys of the view, and which view is the one in front.

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	FileView: class {
		app = { scope: {} };
		contentEl = Object.assign(document.createElement("div"), {
			addClass(this: HTMLElement, ...names: string[]): void {
				this.classList.add(...names);
			},
			removeClasses: () => undefined,
			createDiv: () => document.createElement("div"),
		});
		onLoadFile = () => Promise.resolve();
	},
	Scope: class {
		keys: { mods: string[]; key: string }[] = [];
		register(mods: string[], key: string): void {
			this.keys.push({ mods, key });
		}
	},
}));

function makePlugin() {
	const undo = vi.fn(() => Promise.resolve(null));
	const front: { view: unknown } = { view: null };
	const plugin = {
		app: { workspace: { getActiveViewOfType: () => front.view } },
		settings: { activeDatabasePath: "Main.cpbase", accent: "theme" },
		session: { app: { store: { undo, readOnlyState: null } } },
		ready: () => Promise.resolve(),
	};
	return { plugin, undo, front };
}

async function openView(plugin: object, path: string) {
	const { CheckpointView } = await import("../../src/obsidian/CheckpointView");
	const view = new CheckpointView({} as never, plugin as never);
	const file = { path };
	Object.assign(view, { file });
	await view.onLoadFile(file as never);
	return view;
}

describe("Cmd/Ctrl+Z", () => {
	afterEach(() => document.body.replaceChildren());

	it("#4: is not taken from the hotkeys by the view", async () => {
		const view = await openView(makePlugin().plugin, "Old.cpbase");
		const { keys } = view.scope as unknown as { keys: { key: string }[] };
		expect(keys.map((k) => k.key)).not.toContain("Z");
	});

	it("#4: undoes nothing in the tab of a database that is not the active one", async () => {
		const { plugin, undo, front } = makePlugin();
		front.view = await openView(plugin, "Old.cpbase");
		const e = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
		document.body.dispatchEvent(e);
		expect([e.defaultPrevented, undo.mock.calls.length]).toEqual([false, 0]);
	});
});

it("gives the view the class its shared styles are written under", async () => {
	const view = await openView(makePlugin().plugin, "Old.cpbase");
	// The mock's own onLoadFile stands in front of the view's, so the draw is asked for here.
	(view as unknown as { renderApp(): void }).renderApp();
	expect([...view.contentEl.classList]).toEqual(expect.arrayContaining(["checkpoint-view", "cp-root"]));
});

it("#4: the page of a host is in front while its view is the active one; a dashboard block has none", async () => {
	const { ViewHost } = await import("../../src/obsidian/host");
	const { plugin, front } = makePlugin();
	const [a, b] = [await openView(plugin, "Old.cpbase"), await openView(plugin, "Old.cpbase")];
	const host = (view: typeof a | null): ViewHost => new ViewHost(plugin as never, {} as never, view);
	front.view = a;
	expect([host(a), host(b), host(null)].map((h) => h.isActive())).toEqual([true, false, false]);
	front.view = null;
	expect([host(a), host(null)].map((h) => h.isActive())).toEqual([false, false]);
});
