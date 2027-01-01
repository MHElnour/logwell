// @vitest-environment happy-dom
import { Plugin } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewHost } from "../../src/obsidian/host";
import { PINNED_VIEW_TYPE, PinnedTasksView } from "../../src/obsidian/PinnedTasksView";
import { NO_DATABASE_TEXT } from "../../src/ui/DashboardBlock";
import { emptyDbText } from "../persistence/fixtures";
import { settle } from "../ui/app-helpers";
import { fakeApp, loadPlugin } from "./fake-vault";

// What the plugin does for the panel of pinned tasks: when it opens it, the command and what the view draws.

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	// A view with its content element, as Obsidian hands it to a panel.
	ItemView: class {
		readonly containerEl = document.createElement("div");
		readonly contentEl = Object.assign(this.containerEl.appendChild(document.createElement("div")), {
			addClass(this: HTMLElement, ...names: string[]): void {
				this.classList.add(...names);
			},
		});
		readonly app: unknown;
		private readonly cleanups: (() => void)[] = [];
		register(cleanup: () => void): void {
			this.cleanups.push(cleanup);
		}
		/** Runs what was registered, as Obsidian does when it closes a view. */
		unload(): void {
			for (const cleanup of this.cleanups.splice(0)) cleanup();
		}
		constructor(leaf: { app: unknown }) {
			this.app = leaf.app;
		}
	},
}));

interface Cmd {
	id: string;
	name: string;
	hotkeys?: unknown;
	callback?: () => void;
}

const PIN = { id: "gone", at: "2026-10-01T09:00:00.000Z" };

async function setup({ panels = 0, open = true, settings }: { panels?: number; open?: boolean; settings?: object } = {}) {
	const commands: Cmd[] = [];
	vi.spyOn(Plugin.prototype, "addCommand").mockImplementation(((c: Cmd) => void commands.push(c)) as never);
	const save = vi.spyOn(Plugin.prototype, "saveData");
	if (settings !== undefined) vi.spyOn(Plugin.prototype, "loadData").mockResolvedValue(settings);
	const fake = fakeApp();
	const ensureSideLeaf = vi.fn(() => Promise.resolve({}));
	Object.assign(fake.app.workspace, { ensureSideLeaf, getLeavesOfType: (type: string) => (type === PINNED_VIEW_TYPE ? Array.from({ length: panels }, () => ({})) : []) });
	fake.files.set("A.cpbase", emptyDbText("db-a", "r-aaaaaaaaaaaa"));
	const plugin = await loadPlugin(fake, open ? "A.cpbase" : "", { ready: open });
	const host = () => new ViewHost(plugin, plugin.session!, null);
	return { fake, plugin, commands, ensureSideLeaf, save, host };
}

afterEach(() => {
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

describe("saving the pinned tasks", () => {
	it("keeps them in the plugin settings, and tells the open views", async () => {
		const { plugin, save, host } = await setup();
		const heard = vi.fn();
		plugin.events.on("session", heard);
		await host().savePins([PIN]);
		expect(plugin.settings.pinnedTasks).toEqual([PIN]);
		expect(save.mock.calls.at(-1)![0]).toMatchObject({ pinnedTasks: [PIN] });
		expect(heard).toHaveBeenCalledOnce();
	});

	it("opens the panel for a new pin when there is none, without taking the focus", async () => {
		const { ensureSideLeaf, host } = await setup();
		await host().savePins([PIN]);
		expect(ensureSideLeaf.mock.calls).toEqual([[PINNED_VIEW_TYPE, "right", { active: false, reveal: true }]]);
	});

	it("moves and reveals nothing when there is a panel", async () => {
		const { ensureSideLeaf, host } = await setup({ panels: 1 });
		await host().savePins([PIN]);
		expect(ensureSideLeaf).not.toHaveBeenCalled();
	});

	it("opens nothing for an unpin", async () => {
		const { plugin, ensureSideLeaf, host } = await setup();
		plugin.settings.pinnedTasks = [PIN, { ...PIN, id: "other" }];
		await host().savePins([PIN]);
		expect(ensureSideLeaf).not.toHaveBeenCalled();
	});

	it("keeps the pins as they were and opens nothing when the save fails", async () => {
		const { plugin, ensureSideLeaf, save, host } = await setup();
		save.mockRejectedValue(new Error("The disk is full."));
		await expect(host().savePins([PIN])).rejects.toThrow("The disk is full.");
		expect(plugin.settings.pinnedTasks).toEqual([]);
		expect(ensureSideLeaf).not.toHaveBeenCalled();
	});
});

describe("saving the companion", () => {
	it("keeps it in the plugin settings, tells the open views and opens no panel", async () => {
		const { plugin, save, ensureSideLeaf, host } = await setup();
		const heard = vi.fn();
		plugin.events.on("session", heard);
		await host().saveCompanion("drop");
		expect(plugin.settings.companion).toBe("drop");
		expect(save.mock.calls.at(-1)![0]).toMatchObject({ companion: "drop" });
		expect(heard).toHaveBeenCalledOnce();
		expect(ensureSideLeaf).not.toHaveBeenCalled();
	});
});

describe("opening the panel", () => {
	it("the command shows the one there is, or opens it on the right", async () => {
		const { commands, ensureSideLeaf } = await setup({ panels: 1 });
		const command = commands.find((c) => c.id === "open-pinned-tasks")!;
		expect([command.name, command.hotkeys]).toEqual(["Open pinned tasks", undefined]);
		command.callback!();
		await settle();
		expect(ensureSideLeaf.mock.calls).toEqual([[PINNED_VIEW_TYPE, "right", { active: true, reveal: true }]]);
	});

	it("does not happen at startup", async () => {
		const { plugin, ensureSideLeaf } = await setup({ settings: { pinnedTasks: [PIN] } });
		expect(plugin.settings.pinnedTasks).toEqual([PIN]);
		await settle();
		expect(ensureSideLeaf).not.toHaveBeenCalled();
	});
});

describe("the panel view", () => {
	async function openPanel(options: Parameters<typeof setup>[0] = {}) {
		const s = await setup(options);
		const view = new PinnedTasksView({ app: s.fake.app } as never, s.plugin);
		document.body.appendChild(view.containerEl);
		await view.onOpen();
		await settle();
		const close = async () => {
			await view.onClose();
			view.unload();
		};
		return { ...s, view, close };
	}

	it("is a panel that notes are not opened in, named Logwell pinned", async () => {
		const { view, close } = await openPanel();
		expect([view.navigation, view.getDisplayText(), view.getIcon(), view.getViewType()]).toEqual([false, "Logwell pinned", "square-check", PINNED_VIEW_TYPE]);
		expect([...view.contentEl.classList]).toEqual(expect.arrayContaining(["checkpoint-view", "cp-root", "cp-accent-theme"]));
		await close();
	});

	it("says there is no database until one is open, then shows what is pinned, and follows the settings", async () => {
		const { fake, plugin, view, close } = await openPanel({ open: false });
		expect(view.contentEl.textContent).toBe(NO_DATABASE_TEXT);
		await plugin.setActiveDatabase("A.cpbase");
		const { task } = await plugin.session!.app.tasks.create({ title: "Call the bank" });
		Object.assign(fake.app.workspace, { getLeavesOfType: () => [{}] });
		await new ViewHost(plugin, plugin.session!, null).savePins([{ ...PIN, id: task.id }]);
		await settle();
		expect(view.contentEl.querySelector(".cp-task-title")?.textContent).toBe("Call the bank");
		plugin.settings.accent = "blue";
		await plugin.onSettingChanged("accent");
		expect(view.contentEl.classList.contains("cp-accent-blue")).toBe(true);
		expect(view.contentEl.classList.contains("cp-accent-theme")).toBe(false);
		await close();
	});

	it("draws nothing and hears nothing once closed", async () => {
		const { plugin, view, close } = await openPanel();
		expect(view.contentEl.textContent).not.toBe("");
		await close();
		plugin.events.emit("session", undefined);
		expect(view.contentEl.textContent).toBe("");
	});
});
