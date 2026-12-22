// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { NoticeAction } from "../../src/obsidian/notices";
import { fakeApp, loadPlugin as loadFakePlugin } from "../obsidian/fake-vault";
import { DB_PATH, emptyDbText, load, makeTask, withTask } from "../persistence/fixtures";

const shown = vi.hoisted(() => ({ notices: [] as string[], actions: [] as { message: string; actions: NoticeAction[] }[] }));

vi.mock("obsidian", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	Notice: class {
		constructor(message: string) {
			shown.notices.push(message);
		}
	},
}));

vi.mock("../../src/obsidian/notices", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	actionNotice: (message: string, actions: NoticeAction[]) => {
		shown.actions.push({ message, actions });
		return { hide: () => undefined };
	},
}));

// Pending saves are flushed when the app quits. The plugin's onload
// runs against tests/app/obsidian-stub.ts (vitest.config.ts aliases "obsidian"), over the fake vault. A database is
// opened only when a test passes its text.

async function loadPlugin(database?: string) {
	const fake = fakeApp();
	if (database !== undefined) fake.files.set(DB_PATH, database);
	const plugin = await loadFakePlugin(fake, DB_PATH, { ready: database !== undefined });
	return { plugin, fake, registered: (plugin as unknown as { registered: unknown[] }).registered };
}

/**
 * A loaded plugin and its quit handler. `fire` quits and returns the tasks Obsidian would wait for; `sessionOf` makes a
 * fake database that logs what the quit does with it; `sessions` are the plugin's places for one.
 */
async function quitSetup(database?: string) {
	const { plugin, fake, registered } = await loadPlugin(database);
	const quit = fake.workspaceRefs.find((r) => r.name === "quit");
	if (quit === undefined) throw new Error("no quit handler");
	const fire = () => {
		const tasks: (() => Promise<unknown>)[] = [];
		quit.callback({ add: (fn: () => Promise<unknown>) => tasks.push(fn), addPromise: () => undefined });
		return tasks;
	};
	const log: string[] = [];
	const sessionOf = (name: string, { unfinished = true, flushRenames = () => void log.push(`renames of ${name}`) } = {}) => ({
		app: { noteRenames: { flushRenames } },
		store: {
			hasUnfinishedWork: unfinished,
			flushBeforeQuit: () =>
				new Promise<void>((resolve) => {
					setTimeout(() => {
						log.push(`save of ${name}`);
						resolve();
					}, 0);
				}),
		},
	});
	const sessions = plugin as unknown as Record<"session" | "closingSession" | "openingSession", ReturnType<typeof sessionOf> | null>;
	return { plugin, fake, registered, quit, fire, log, sessionOf, sessions };
}

describe("plugin lifecycle", () => {
	it("a registered quit handler flushes pending saves", async () => {
		const { registered, quit, fire, log, sessionOf, sessions } = await quitSetup();
		expect(registered).toContain(quit);

		sessions.session = sessionOf("open");
		const tasks = fire();
		expect(tasks).toHaveLength(1);
		await tasks[0]!();
		// Held-back renames are queued before the store writes, and each happens once.
		expect(log).toEqual(["renames of open", "save of open"]);
	});

	it("#248: with everything saved Obsidian is not asked to wait, and queued note renames are still saved", async () => {
		const { fire, log, sessionOf, sessions } = await quitSetup();
		sessions.session = sessionOf("open", { unfinished: false });
		sessions.closingSession = sessionOf("closing", { unfinished: false });
		sessions.openingSession = sessionOf("opening", { unfinished: false });
		expect(fire()).toEqual([]);
		expect(log).toEqual(["renames of open"]);
	});

	it("#248: with no database open Obsidian is not asked to wait", async () => {
		const { fire } = await quitSetup();
		expect(fire()).toEqual([]);
	});

	it.each([
		{ place: "closingSession", name: "closing" },
		{ place: "openingSession", name: "opening" },
	] as const)("#248: only the $name database has work left: Obsidian waits for one task", async ({ place, name }) => {
		const { fire, log, sessionOf, sessions } = await quitSetup();
		sessions.session = sessionOf("open", { unfinished: false });
		sessions[place] = sessionOf(name);
		const tasks = fire();
		expect(tasks).toHaveLength(1);
		await tasks[0]!();
		expect(log).toContain(`save of ${name}`);
	});

	it("#248: note renames that cannot be saved say so and do not stop the last save", async () => {
		const { fire, log, sessionOf, sessions } = await quitSetup();
		sessions.session = sessionOf("open", {
			flushRenames: () => {
				throw new Error("storage is full");
			},
		});
		shown.notices.length = 0;
		const tasks = fire();
		expect(shown.notices.join()).toContain("storage is full");
		expect(tasks).toHaveLength(1);
		await tasks[0]!();
		expect(log).toEqual(["save of open"]);
	});

	it("#248: a task added just before the quit is in the file once the quit task is done, and the next quit has nothing to wait for", async () => {
		const { plugin, fake, fire } = await quitSetup(emptyDbText());
		const { store } = plugin.session!;
		const { next, ops } = withTask(store.data, makeTask("last"));
		store.commit(next, ops);
		const tasks = fire();
		expect(tasks).toHaveLength(1);
		await tasks[0]!();
		expect(load(fake.files.get(DB_PATH)!).tasks.has("last")).toBe(true);
		expect(fire()).toEqual([]);
	});

	it("#117: the quit task saves a database that is closing or opening too, and waits for each", async () => {
		const { fire, log, sessionOf, sessions } = await quitSetup();
		sessions.closingSession = sessionOf("closing");
		sessions.openingSession = sessionOf("opening");
		await fire()[0]!();
		expect(log.sort()).toEqual(["save of closing", "save of opening"]);

		// One session in two places is saved once.
		log.length = 0;
		sessions.session = sessions.openingSession = sessionOf("open");
		sessions.closingSession = null;
		const tasks = fire();
		expect(tasks).toHaveLength(1);
		await tasks[0]!();
		expect(log).toEqual(["renames of open", "save of open"]);
	});

	it("renames that arrive while the database is opening are applied once it is open", async () => {
		const { plugin } = await loadPlugin();
		plugin.settings.activeDatabasePath = "Checkpoint.cpbase";
		plugin.session = null;
		(plugin as unknown as { openingNow: boolean }).openingNow = true;
		plugin.forwardRename("A.md", "B.md", false);
		plugin.forwardRename("B.md", "Folder/B.md", false);

		const calls: unknown[][] = [];
		const session = {
			app: {
				noteRenames: {
					rewriteNotePaths: (...args: unknown[]) => {
						calls.push(args);
						return Promise.resolve(1);
					},
				},
			},
		} as unknown as NonNullable<typeof plugin.session>;
		await plugin.applyBufferedRenames(session);
		expect(calls).toEqual([
			["A.md", "B.md", false],
			["B.md", "Folder/B.md", false],
		]);
		await plugin.applyBufferedRenames(session);
		expect(calls).toHaveLength(2);
	});

	it("openHabits opens the Habits page, then selects the habit in the view openApp showed, not the active one", async () => {
		const { plugin } = await loadPlugin();
		const calls: string[] = [];
		const shownView = { showHabit: vi.fn((id: string, focus: boolean) => void calls.push(`showHabit ${id} ${focus}`)) };
		const activeView = { showHabit: vi.fn() };
		(plugin.app.workspace as unknown as { getActiveViewOfType: () => unknown }).getActiveViewOfType = () => activeView;
		plugin.openApp = vi.fn((section?: string) => {
			calls.push(`openApp ${section}`);
			return Promise.resolve(shownView as never);
		});
		await plugin.openHabits("h-1", true);
		expect(calls).toEqual(["openApp habits", "showHabit h-1 true"]);
		expect(activeView.showHabit).not.toHaveBeenCalled();
		calls.length = 0;
		await plugin.openHabits(null, false);
		expect(calls).toEqual(["openApp habits"]);
		// No view to show (no database): nothing is selected and nothing throws.
		calls.length = 0;
		plugin.openApp = vi.fn(() => Promise.resolve(null));
		await plugin.openHabits("h-2", false);
		expect(calls).toEqual([]);
	});

	it("the reminder's Undo runs the undo the host bound, and says so when there is nothing to undo", async () => {
		const { plugin } = await loadPlugin();
		const ui = (plugin.reminderHost as unknown as { ui: { notifyUndo(m: string, u: () => Promise<boolean>): void } }).ui;
		shown.notices.length = 0;
		shown.actions.length = 0;
		const results = [true, false];
		const undo = vi.fn(() => Promise.resolve(results.shift()!));
		ui.notifyUndo("Checked in Meditate.", undo);
		expect(shown.actions).toHaveLength(1);
		expect(shown.actions[0]!.message).toBe("Checked in Meditate.");
		const button = shown.actions[0]!.actions.find((a) => a.label === "Undo")!;
		// No session at all: the bound undo still decides (it acts on the database written to).
		plugin.session = null;
		await button.run();
		expect(undo).toHaveBeenCalledTimes(1);
		expect(shown.notices).toEqual([]);
		await button.run();
		expect(undo).toHaveBeenCalledTimes(2);
		expect(shown.notices).toEqual(["Nothing to undo."]);
	});
});
