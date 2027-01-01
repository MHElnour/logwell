import { readFileSync } from "node:fs";
import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { DEFAULT_SETTINGS } from "../src/app/settings";

export const DB_PATH = "Checkpoint.cpbase";

/**
 * The pristine empty database. Specs write it over the vault copy, so a
 * test-vault/ that was opened by hand (and changed) cannot leak into tests.
 */
const SEED_DB = readFileSync(new URL("./fixtures/seed.cpbase", import.meta.url), "utf8");
const SEED_SETTINGS: Record<string, unknown> = {
	...DEFAULT_SETTINGS,
	...(JSON.parse(readFileSync(new URL("./vault-config/logwell-data.json", import.meta.url), "utf8")) as Record<string, unknown>),
};

let initialTheme: "light" | "dark" | null = null;

/** Restores Obsidian and plugin state kept outside the vault so grouped specs cannot affect each other. */
async function restoreSharedState(): Promise<void> {
	// Capture the baseline theme once per worker.
	if (initialTheme === null) {
		initialTheme = await browser.execute(() => (document.body.classList.contains("theme-light") ? "light" : "dark"));
	}

	// Close any leftover modals (bounded Escape loop; zero wait when none are open).
	for (let i = 0; i < 5; i++) {
		const open = await browser.execute(() => document.querySelectorAll(".modal-container").length);
		if (open === 0) break;
		await browser.keys("Escape");
		await browser.pause(100);
	}
	await closeLeftoverMenus();
	await browser.releaseActions();

	// Ensure the plugin is enabled, restore patched globals/timers, settings, local storage, tabs and inline width.
	await browser.executeObsidian(async ({ app, plugins }, seedSettings) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const a = app as any;
		if (!("logwell" in plugins) && typeof a.plugins?.enablePlugin === "function") {
			await a.plugins.enablePlugin("logwell");
		}
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const plugin = (plugins as any).logwell;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const w = window as any;
		w.__cpMomentsOff?.();
		delete w.__cpMomentsOff;
		delete w.__cpMoments;

		const appLayer = plugin?.session?.app;
		if (appLayer !== undefined) {
			if (appLayer.focus?.timer?.() !== null) {
				if (appLayer.focus.timer().needsRecovery) await appLayer.focus.resolveRecovery("discard");
				else await appLayer.focus.stop();
			}
			if (w.__cpClock !== undefined) {
				appLayer.clock.now = w.__cpClock.original;
				delete w.__cpClock;
			}
		}
		if (plugin?.aiApps?.state?.kind === "listening") await plugin.aiApps.stop();

		// Restore plugin settings to the seeded defaults (except activeDatabasePath, managed below).
		if (plugin !== undefined) {
			const changed: string[] = [];
			const next = { ...plugin.settings };
			for (const [k, v] of Object.entries(seedSettings)) {
				if (k === "activeDatabasePath") continue;
				if (JSON.stringify(plugin.settings[k]) !== JSON.stringify(v)) {
					next[k] = v;
					changed.push(k);
				}
			}
			if (changed.length > 0) {
				plugin.settings = next;
				await plugin.saveSettings();
				for (const k of changed) await plugin.onSettingChanged(k);
			}
		}

		app.workspace.detachLeavesOfType("checkpoint-app");
		app.workspace.detachLeavesOfType("markdown");
		app.workspace.detachLeavesOfType("checkpoint-pinned-tasks");
		for (const el of Array.from(document.querySelectorAll<HTMLElement>(".cp-app"))) {
			el.style.width = "";
		}
	}, SEED_SETTINGS);

	// Restore theme only when changed (no pause when already matching).
	const themeMatches = await browser.execute(
		(m) => document.body.classList.contains(`theme-${m}`) && !document.body.classList.contains(`theme-${m === "light" ? "dark" : "light"}`),
		initialTheme,
	);
	if (!themeMatches) await setTheme(initialTheme);

	await setPageSize(1024, 800);
}

/**
 * Gives the page this size, whatever the size of the window: a tiling window manager keeps its own, and what fits
 * without scrolling must not depend on the monitor. Every test starts at 1024 by 800 (`freshDatabase`).
 */
export async function setPageSize(width: number, height: number): Promise<void> {
	await browser.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
	await browser.waitUntil(() => browser.execute((w, h) => window.innerWidth === w && window.innerHeight === h, width, height), {
		timeout: 5000,
		interval: 50,
		timeoutMsg: `the page is not ${width} by ${height}`,
	});
}

export interface FreshDatabaseOptions {
	/** Reset the vault copy to test-vault/ before seeding the database. Defaults to true. */
	vault?: boolean;
	/** Vault path for the seeded database file. Defaults to DB_PATH ("Checkpoint.cpbase"). */
	dbPath?: string;
}

/**
 * Resets the vault copy (unless `vault: false`) and opens a freshly seeded test
 * database with a new dbId. Call in `beforeEach` so tests are independent.
 */
export async function freshDatabase(opts: FreshDatabaseOptions = {}): Promise<void> {
	const targetDbPath = opts.dbPath ?? DB_PATH;
	await restoreSharedState();
	// Close the session first, so resetting the file is not seen as an external edit.
	await browser.executeObsidian(async ({ app, plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.setActiveDatabase("");
		// Clear plugin-owned device-local keys after closing so keys written during close are wiped too.
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const appId = typeof (app as any).appId === "string" ? ((app as any).appId as string) : "";
		for (const key of Object.keys(window.localStorage)) {
			const bare = appId !== "" && key.startsWith(`${appId}-`) ? key.slice(appId.length + 1) : key;
			if (bare.startsWith("logwell-") || bare.startsWith("checkpoint-")) {
				window.localStorage.removeItem(key);
			}
		}
	});
	if (opts.vault !== false) await obsidianPage.resetVault();
	// The page is 1024 px wide. Collapse Obsidian's side docks so the app gets
	// the full width (sidebar visible above the 800 px breakpoint, as on a laptop).
	await browser.executeObsidian(({ app }) => {
		app.workspace.leftSplit.collapse();
		app.workspace.rightSplit.collapse();
	});
	await browser.executeObsidian(async ({ app, plugins }, dbPath, seed) => {
		// A new dbId per test: backups, journal and "last written" state live
		// outside the vault and would otherwise leak between tests.
		const seeded = seed.replace(/"dbId":"[^"]+"/, `"dbId":"${crypto.randomUUID()}"`);
		const file = app.vault.getFileByPath(dbPath);
		if (file === null) await app.vault.create(dbPath, seeded);
		else await app.vault.process(file, () => seeded);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const plugin = (plugins as any).logwell;
		await plugin.setActiveDatabase(dbPath);
		await plugin.ready();
		// Count reloads so specs can tell a silent reload from an ignored self-write.
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const w = window as any;
		w.__cpReloads = 0;
		const store = plugin.session.app.store;
		const original = store.notifyReloaded.bind(store);
		store.notifyReloaded = () => {
			w.__cpReloads++;
			original();
		};
	}, targetDbPath, SEED_DB);
	await clearLeftoverNotices();
}

/**
 * Returns a per-file database reset function for vault-clean specs: the first call resets the vault
 * copy (`freshDatabase({ vault: true })`) so each spec file starts clean even when files share an
 * Obsidian worker, and later calls in the same file reset only the database (`{ vault: false }`).
 * Call once at file scope (`const resetDatabase = databaseOnlyReset();`).
 */
export function databaseOnlyReset(): () => Promise<void> {
	let first = true;
	return async () => {
		const vault = first;
		first = false;
		await freshDatabase({ vault });
	};
}

/** Removes notices a previous test left on screen: an Undo notice can cover the row or card the next test presses. */
async function clearLeftoverNotices(): Promise<void> {
	await browser.execute(() => {
		for (const el of Array.from(document.querySelectorAll(".notice"))) el.remove();
	});
}

/**
 * Closes a DOM menu a previous spec left open (the Lists and Tags menus show themselves
 * again after a pick, so a spec that ended mid-loop leaves one), so it cannot take focus or key
 * presses from the next spec. Add-bar popovers are Preact-owned and go with the view when the database is reset.
 */
export async function closeLeftoverMenus(): Promise<void> {
	await browser.execute(() => {
		for (const el of Array.from(document.querySelectorAll(".menu"))) el.remove();
	});
}

/** Flushes pending saves so the file on disk matches memory. */
export async function flush(): Promise<void> {
	await browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.session?.store.flush();
	});
}

export async function readVaultFile(path: string): Promise<string> {
	return browser.executeObsidian(async ({ app }, p) => app.vault.adapter.read(p), path);
}

export async function reloadCount(): Promise<number> {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return browser.execute(() => (window as any).__cpReloads as number);
}

export async function conflictCount(): Promise<number> {
	return browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const list = await (plugins as any).logwell.session.store.listConflicts();
		return list.length as number;
	});
}

/** Creates a task through the app service and returns its ID. */
export async function createTask(title: string, extra: Record<string, unknown> = {}): Promise<string> {
	return browser.executeObsidian(
		async ({ plugins }, t, x) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const r = await (plugins as any).logwell.session.app.tasks.create({ title: t, ...x });
			return r.task.id as string;
		},
		title,
		extra,
	);
}

/** The task record, or null when it does not exist. */
export async function getTask(id: string): Promise<Record<string, unknown> | null> {
	return browser.executeObsidian(({ plugins }, taskId) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const task = (plugins as any).logwell.session.app.store.state.tasks.get(taskId);
		return task === undefined ? null : JSON.parse(JSON.stringify(task));
	}, id);
}

export async function markdownCount(): Promise<number> {
	return browser.executeObsidian(({ app }) => app.vault.getMarkdownFiles().length);
}

export async function pause(ms: number): Promise<void> {
	await browser.pause(ms);
}

/** Opens Quick Add with the command and returns the modal (scope further queries to it). */
export async function openQuickAdd(): Promise<WebdriverIO.Element> {
	await browser.executeObsidian(({ app }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		(app as any).commands.executeCommandById("logwell:quick-add-task");
	});
	await browser.$(".checkpoint-quick-add-modal").waitForExist({ timeout: 5000, timeoutMsg: "Quick Add did not open" });
	const modals = await browser.$$(".checkpoint-quick-add-modal");
	for (const modal of modals) return modal;
	throw new Error("Quick Add did not open");
}

/** Every task in the active database, as plain objects. */
export async function allTasks(): Promise<Record<string, unknown>[]> {
	return browser.executeObsidian(({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const tasks = (plugins as any).logwell.session.app.store.state.tasks;
		return JSON.parse(JSON.stringify([...tasks.values()]));
	});
}

/** Creates a category through the app service and returns its ID. */
export async function createCategory(name: string, icon?: string | null, color?: string | null): Promise<string> {
	return browser.executeObsidian(
		async ({ plugins }, n, i, c) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const cat = await (plugins as any).logwell.session.app.categories.create(n, i ?? null, c === null || c === undefined ? undefined : c);
			return cat.id as string;
		},
		name,
		icon ?? null,
		color ?? null,
	);
}

/** Creates a tag through the app service and returns its normalized key. */
export async function createTag(raw: string, color?: string | null): Promise<string> {
	return browser.executeObsidian(
		async ({ plugins }, r, c) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const tag = await (plugins as any).logwell.session.app.tags.create(r, c === null || c === undefined ? undefined : c);
			return tag.key as string;
		},
		raw,
		color ?? null,
	);
}

/** Completes a task through the app service. */
export async function completeTask(id: string, opts?: { includeSubtasks?: boolean }): Promise<void> {
	await browser.executeObsidian(
		async ({ plugins }, taskId, options) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const tasks = (plugins as any).logwell.session.app.tasks;
			if (options === null || options === undefined) await tasks.complete(taskId);
			else await tasks.complete(taskId, options);
		},
		id,
		opts ?? null,
	);
}

/** Orders tasks strictly ascending by `sortKey` in the given order using `TaskService.place`. */
export async function orderTasks(ids: string[]): Promise<void> {
	await browser.executeObsidian(async ({ plugins }, ordered) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const tasks = (plugins as any).logwell.session.app.tasks;
		for (let i = 1; i < ordered.length; i++) {
			await tasks.place(ordered[i], ordered.slice(0, i + 1));
		}
	}, ids);
}

/** Completes the date a repeating task is on, through the recurrence service. */
export async function completeOccurrence(id: string, date: string): Promise<void> {
	await browser.executeObsidian(
		async ({ plugins }, taskId, d) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			await (plugins as any).logwell.session.app.recurrence.complete(taskId, d);
		},
		id,
		date,
	);
}

/** Records a habit check-in on `date` (binary when `value` is omitted, count/quantity otherwise). */
export async function checkinHabit(habitId: string, date: string, value?: number): Promise<void> {
	await browser.executeObsidian(
		async ({ plugins }, id, d, v) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const habits = (plugins as any).logwell.session.app.habits;
			if (v === null || v === undefined) await habits.toggle(id, d, true);
			else await habits.add(id, d, v);
		},
		habitId,
		date,
		value ?? null,
	);
}

/** Seeds a finalized focus session record directly on the store queue. */
export async function seedFocusSession(record: Record<string, unknown>): Promise<void> {
	await browser.executeObsidian(async ({ plugins }, rec) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.session.app.store.run(
			"Finish focus",
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(tx: any) => {
				tx.put("focusSessions", rec);
			},
			{ undoable: false },
		);
	}, record);
}

/** Opens the Focus section and returns the visible `.cp-focus` (background tabs keep hidden copies). */
export async function visibleFocus(): Promise<WebdriverIO.Element> {
	await browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.openApp("focus");
	});
	let found: WebdriverIO.Element | undefined;
	await browser.waitUntil(
		async () => {
			found = undefined;
			for (const el of await browser.$$(".cp-focus")) if (await el.isDisplayed()) found = el;
			return found !== undefined;
		},
		{ timeout: 5000, timeoutMsg: "no visible Focus section" },
	);
	return found!;
}

/**
 * Starts a focus set at `startIso`, steps the plugin clock in 20 s increments
 * ticking the focus service up to `nowIso`, and pins the clock at `nowIso`.
 */
export async function startFocusAt(
	startIso: string,
	nowIso: string,
	taskId: string | null,
	config: { rounds: number; focusSec: number; breakSec: number; longBreakSec: number },
): Promise<void> {
	await browser.executeObsidian(
		async ({ plugins }, sIso, nIso, id, cfg) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const appLayer = (plugins as any).logwell.session.app;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const w = window as any;
			w.__cpClock ??= { original: appLayer.clock.now, offset: 0 };
			const startMs = Date.parse(sIso);
			const endMs = Date.parse(nIso);
			let cur = startMs;
			appLayer.clock.now = () => new Date(cur);
			const res = await appLayer.focus.start(cfg, id);
			if (res.kind !== "started") throw new Error("focus did not start");
			while (cur < endMs) {
				cur = Math.min(cur + 20_000, endMs);
				appLayer.clock.now = () => new Date(cur);
				await appLayer.focus.tick();
			}
		},
		startIso,
		nowIso,
		taskId,
		config,
	);
}

/** Stops the active focus timer and removes any session record that stopping it wrote. */
export async function stopAndRemoveActiveFocus(): Promise<void> {
	await browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const appLayer = (plugins as any).logwell.session.app;
		const before = new Set<string>([...appLayer.store.state.focusSessions.keys()]);
		if (appLayer.focus.timer() !== null) {
			if (appLayer.focus.timer().needsRecovery) await appLayer.focus.resolveRecovery("discard");
			else await appLayer.focus.stop();
		}
		for (const id of [...appLayer.store.state.focusSessions.keys()]) {
			if (!before.has(id)) await appLayer.focus.deleteRecord(id);
		}
	});
}

/** Creates or overwrites a markdown note in the sandbox vault copy (creating parent folders as needed). */
export async function writeNote(notePath: string, content: string): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, p, c) => {
			const slash = p.lastIndexOf("/");
			if (slash > 0) {
				const folder = p.slice(0, slash);
				if (app.vault.getAbstractFileByPath(folder) === null) await app.vault.createFolder(folder);
			}
			const existing = app.vault.getFileByPath(p);
			if (existing === null) await app.vault.create(p, c);
			else await app.vault.modify(existing, c);
		},
		notePath,
		content,
	);
}

export type NoteMode = "reading" | "live";

/** Opens a vault note in a new tab in reading view or Live Preview and makes that tab active. */
export async function openNote(notePath: string, mode: NoteMode = "reading"): Promise<void> {
	await browser.executeObsidian(
		async ({ app }, p, m) => {
			const file = app.vault.getFileByPath(p);
			if (file === null) throw new Error(`missing note ${p}`);
			const leaf = app.workspace.getLeaf("tab");
			await leaf.openFile(file, { state: m === "reading" ? { mode: "preview" } : { mode: "source", source: false } });
			app.workspace.setActiveLeaf(leaf, { focus: true });
		},
		notePath,
		mode,
	);
}

/** Pins the plugin clock to a fixed ISO instant, or passes `null` to restore the real clock. */
export async function setFixedClock(iso: string | null): Promise<void> {
	await browser.executeObsidian(({ plugins }, value) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const appLayer = (plugins as any).logwell.session.app;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const w = window as any;
		w.__cpClock ??= { original: appLayer.clock.now, offset: 0 };
		if (value === null || value === undefined) {
			appLayer.clock.now = w.__cpClock.original;
			delete w.__cpClock;
			return;
		}
		const fixedMs = Date.parse(value);
		appLayer.clock.now = () => new Date(fixedMs);
	}, iso);
}

// -- Tasks section and settings helpers ---------------------------------------------------------------------------

/** Opens the app and returns the visible Tasks section (background tabs keep hidden copies). */
export async function visibleTasksSection(): Promise<WebdriverIO.Element> {
	await browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.openApp("tasks");
	});
	let section: WebdriverIO.Element | undefined;
	await browser.waitUntil(
		async () => {
			for (const el of await browser.$$(".cp-tasks")) if (await el.isDisplayed()) section = el;
			return section !== undefined;
		},
		{ timeout: 5000, timeoutMsg: "no visible Tasks section" },
	);
	return section!;
}

/** The visible `.cp-app` container (background tabs keep hidden copies). */
export async function visibleApp(): Promise<WebdriverIO.Element> {
	let found: WebdriverIO.Element | undefined;
	await browser.waitUntil(
		async () => {
			found = undefined;
			for (const el of await browser.$$(".cp-app")) if (await el.isDisplayed()) found = el;
			return found !== undefined;
		},
		{ timeout: 5000, timeoutMsg: "no visible Logwell app" },
	);
	return found!;
}

/** Shows the Inbox list (it has no preset date, unlike Today). */
export async function showInbox(_section?: WebdriverIO.Element): Promise<void> {
	const app = await visibleApp();
	await app.$(".cp-sidebar").$(`.//*[normalize-space(text())="Inbox"]`).click();
}

/** Today's date in the plugin's zone, as the app computes it. */
export async function appToday(): Promise<string> {
	return browser.executeObsidian(({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (plugins as any).logwell.session.app.queryContext().today as string;
	});
}

/** Adds days to a YYYY-MM-DD date (calendar arithmetic, no zone involved). */
export function plusDays(date: string, days: number): string {
	const d = new Date(`${date}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
}

/** Changes a plugin setting the way the settings tab does and waits for the view to re-render. */
export async function setPluginSetting(key: string, value: unknown): Promise<void> {
	await browser.executeObsidian(
		async ({ plugins }, k, v) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const plugin = (plugins as any).logwell;
			plugin.settings = { ...plugin.settings, [k]: v };
			await plugin.saveSettings();
			await plugin.onSettingChanged(k);
		},
		key,
		value,
	);
	await browser.pause(300);
}

/**
 * Opens Logwell's settings and moves to the window that shows them. Obsidian 1.16 opens settings in a window of its
 * own, whose handle is returned; older builds open a modal in the main window, and the result is null.
 */
export async function openPluginSettings(): Promise<string | null> {
	const beforeHandles = new Set(await browser.getWindowHandles());

	await browser.executeObsidian(({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		(plugins as any).logwell.openSettings();
	});

	let settingsWindow: string | null = null;
	await browser.waitUntil(
		async () => {
			const handles = await browser.getWindowHandles();
			const added = handles.find((h) => !beforeHandles.has(h));
			if (added !== undefined) {
				settingsWindow = added;
				return true;
			}
			return browser.execute(() => document.querySelector(".vertical-tab-content, .setting-item") !== null);
		},
		{ timeout: 5000, timeoutMsg: "Obsidian settings did not open." },
	);

	if (settingsWindow !== null) await browser.switchToWindow(settingsWindow);
	return settingsWindow;
}

type SettingRowAction = "desc" | "open" | "toggle";

/** Reads or interacts with a non-heading Obsidian setting row by exact name. */
export async function settingRow(name: string, action: "desc"): Promise<string | null>;
export async function settingRow(name: string, action: "open" | "toggle"): Promise<boolean>;
export async function settingRow(name: string, action: SettingRowAction): Promise<string | null | boolean> {
	return browser.execute(
		(target, mode) => {
			const rows = Array.from(document.querySelectorAll<HTMLElement>(".setting-item:not(.setting-item-heading)"));
			const row = rows.find((el) => el.querySelector(".setting-item-name")?.textContent?.trim() === target);
			if (mode === "desc") {
				return row?.querySelector(".setting-item-description")?.textContent?.trim() ?? null;
			}
			if (row === undefined) return false;
			if (mode === "open") {
				const targetEl = row.querySelector<HTMLElement>("button, .clickable-icon") ?? row;
				targetEl.click();
				return true;
			}
			const control = row.querySelector<HTMLElement>(".checkbox-container, input[type='checkbox']");
			if (control === null) return false;
			control.click();
			return true;
		},
		name,
		action,
	);
}

/** The platform's Mod key as WebDriver names it. */
export const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

// -- Calendar helpers -----------------------------------------------------------------------

export type WeekStartSetting = "MO" | "SU" | "SA";

/** The display zone the app uses (the "Time zone" setting, or the device zone). */
export async function appZone(): Promise<string> {
	return browser.executeObsidian(({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (plugins as any).logwell.session.app.queryContext().zone as string;
	});
}

/** The "Week starts on" setting as the plugin holds it. */
export async function appWeekStart(): Promise<WeekStartSetting> {
	return browser.executeObsidian(({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (plugins as any).logwell.settings.weekStart as WeekStartSetting;
	});
}

/** The 7 dates of the week that holds `date`, honoring the week start (calendar arithmetic, no zone). */
export function weekDatesOf(date: string, weekStart: WeekStartSetting): string[] {
	const startIndex = { SU: 0, MO: 1, SA: 6 }[weekStart];
	const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
	const first = plusDays(date, -((dow - startIndex + 7) % 7));
	return Array.from({ length: 7 }, (_, i) => plusDays(first, i));
}

/** Opens the Calendar section and returns the visible `.cp-calendar` (background tabs keep hidden copies). */
export async function visibleCalendar(): Promise<WebdriverIO.Element> {
	await browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.openApp("calendar");
	});
	return waitForVisibleCalendar();
}

/** The visible `.cp-calendar`, waiting for it to show. */
export async function waitForVisibleCalendar(): Promise<WebdriverIO.Element> {
	let calendar: WebdriverIO.Element | undefined;
	await browser.waitUntil(
		async () => {
			calendar = undefined;
			for (const el of await browser.$$(".cp-calendar")) if (await el.isDisplayed()) calendar = el;
			return calendar !== undefined;
		},
		{ timeout: 5000, timeoutMsg: "no visible Calendar section" },
	);
	return calendar!;
}

/** A page button of the visible app by its label ("Tasks", "Calendar", "Search", "Data"). */
export async function railButton(label: string): Promise<WebdriverIO.Element> {
	let button: WebdriverIO.Element | undefined;
	await browser.waitUntil(
		async () => {
			button = undefined;
			for (const bar of await browser.$$(".cp-mode-bar, .cp-db-footer, .cp-phone-nav")) {
				if (await bar.isDisplayed()) {
					const found = await bar.$(`button[aria-label="${label}"]`).getElement();
					if (await found.isExisting()) button = found;
				}
			}
			return button !== undefined;
		},
		{ timeout: 5000, timeoutMsg: `no visible page button "${label}"` },
	);
	return button!;
}

// -- Matrix and drag helpers ----------------------------------------------------------------

/** Opens the Matrix section and returns the visible `.cp-matrix` (background tabs keep hidden copies). */
export async function visibleMatrix(): Promise<WebdriverIO.Element> {
	await browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.openApp("matrix");
	});
	return waitForVisibleMatrix();
}

/** The visible `.cp-matrix`, waiting for it to show. */
export async function waitForVisibleMatrix(): Promise<WebdriverIO.Element> {
	let matrix: WebdriverIO.Element | undefined;
	await browser.waitUntil(
		async () => {
			matrix = undefined;
			for (const el of await browser.$$(".cp-matrix")) if (await el.isDisplayed()) matrix = el;
			return matrix !== undefined;
		},
		{ timeout: 5000, timeoutMsg: "no visible Matrix section" },
	);
	return matrix!;
}

export interface ViewportPoint {
	x: number;
	y: number;
}

/** An element or the chainable promise `$()` returns. */
export type ElementLike = WebdriverIO.Element | ChainablePromiseElement;

/** The viewport rectangle of an element. */
export async function rectOf(el: ElementLike): Promise<{ left: number; top: number; right: number; bottom: number; width: number; height: number }> {
	const element = await el;
	return browser.execute((e) => {
		const r = (e as unknown as HTMLElement).getBoundingClientRect();
		return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
	}, element);
}

/** The center of an element in viewport coordinates, rounded to whole pixels. */
export async function centerOf(el: ElementLike): Promise<ViewportPoint> {
	const r = await rectOf(el);
	return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}

/**
 * Resolves once the element's rectangle is the same on two reads in a row, so no render or scroll is
 * still moving it. A condition wait, not a sleep.
 */
export async function waitForStableRect(el: ElementLike): Promise<void> {
	let last = "";
	await browser.waitUntil(
		async () => {
			const r = await rectOf(el);
			const key = [r.left, r.top, r.width, r.height].join(",");
			const same = key === last;
			last = key;
			return same;
		},
		{ timeout: 5000, interval: 50, timeoutMsg: "the element kept moving" },
	);
}

/** How long (ms) the real pointer must have been silent before a drag may start. */
const QUIET_MS = 300;

/**
 * Waits until no pointermove has reached the window for QUIET_MS. Pointer events that are not ours mean the
 * real mouse is moving over the window (logged: a trusted, button-less glide that starts while the window
 * is being created, or whenever a hand touches the mouse). Chromium drops pointer capture when such an
 * event arrives during a synthetic drag, which ends the drag. The first call installs the window-level
 * counter and parks the WebDriver pointer inside the window; a condition wait, not a sleep or a retry.
 */
export async function waitForQuietPointer(): Promise<void> {
	const installed = await browser.execute(() => {
		const w = window as unknown as { __cpLastMove?: number };
		if (w.__cpLastMove !== undefined) return true;
		w.__cpLastMove = performance.now();
		window.addEventListener("pointermove", () => (w.__cpLastMove = performance.now()), true);
		// Our synthetic moves use whole pixels; a real device reports fractions (and no button while we hold one).
		(w as unknown as { __cpForeign: number }).__cpForeign = 0;
		window.addEventListener(
			"pointermove",
			(e) => {
				if (!Number.isInteger(e.clientX) || !Number.isInteger(e.clientY)) (w as unknown as { __cpForeign: number }).__cpForeign++;
			},
			true,
		);
		return false;
	});
	if (!installed) await mouse().move({ x: 10, y: 10, duration: 0 }).perform();
	await browser.waitUntil(
		async () =>
			browser.execute((quiet) => performance.now() - ((window as unknown as { __cpLastMove: number }).__cpLastMove ?? 0) >= quiet, QUIET_MS),
		{ timeout: 20000, interval: 50, timeoutMsg: "the real mouse keeps moving over the test window; leave it alone while e2e runs" },
	);
}

const mouse = () => browser.action("pointer", { parameters: { pointerType: "mouse" } });

/**
 * Presses the mouse at `from`, moves to `to` in `steps` intermediate moves (so the 4 px drag threshold is
 * passed and the hit tests see the way) and releases there, unless `release` is false (then the mouse
 * stays down; finish with `releaseMouse`). Coordinates are viewport pixels.
 */
export async function dragPointer(
	from: ViewportPoint | (() => Promise<ViewportPoint>),
	to: ViewportPoint | ((from: ViewportPoint) => Promise<ViewportPoint>),
	opts: { steps?: number; release?: boolean } = {},
): Promise<void> {
	const steps = opts.steps ?? 6;
	// The whole gesture takes tens of milliseconds, not a quarter of a second: a real mouse move over the
	// window (the cursor is not ours) ends the drag, because Chromium releases pointer capture when an
	// event arrives with no button down. A short gesture leaves that far less time to happen.
	await waitForQuietPointer();
	// Measure immediately before pressing: a render or a scroll between an earlier measurement and the
	// press would leave the pointer on the wrong spot. Functions are called here, right before perform().
	const start = typeof from === "function" ? await from() : from;
	const end = typeof to === "function" ? await to(start) : to;
	await browser.execute(() => ((window as unknown as { __cpForeign: number }).__cpForeign = 0));
	const chain = mouse().move({ x: start.x, y: start.y, duration: 0 }).down({ button: 0 });
	for (let i = 1; i <= steps; i++) {
		chain.move({ x: Math.round(start.x + ((end.x - start.x) * i) / steps), y: Math.round(start.y + ((end.y - start.y) * i) / steps), duration: 8 });
	}
	if (opts.release !== false) chain.up({ button: 0 });
	// wdio releases all input sources after perform() unless told to skip; a held button must survive.
	await chain.perform(opts.release === false);
	if (opts.release !== false) await browser.releaseActions();
	const foreign = await browser.execute(() => (window as unknown as { __cpForeign: number }).__cpForeign);
	if (foreign > 0) {
		throw new Error(`the real mouse moved over the test window during the drag (${foreign} events); a drag cannot be tested while the cursor is touched`);
	}
}

/** Releases a mouse button that `dragPointer(..., { release: false })` left down. */
export async function releaseMouse(): Promise<void> {
	await mouse().up({ button: 0 }).perform();
}

// -- View menu helpers ---------------------------------------------------------------

/**
 * Turns Obsidian's native menus off, because on macOS WebDriver cannot see them, and returns the
 * previous value for `restoreMenus`. Keep it off for the whole test: the Lists and Tags menus show
 * themselves again after each pick.
 */
export async function useDomMenus(): Promise<boolean | undefined> {
	return browser.executeObsidian(({ app }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const vault = app.vault as any;
		const was = vault.getConfig("nativeMenus") as boolean | undefined;
		vault.setConfig("nativeMenus", false);
		return was;
	});
}

export async function restoreMenus(was: boolean | undefined): Promise<void> {
	await browser.executeObsidian(({ app }, value) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const vault = app.vault as any;
		// WebDriver turns undefined into null. Obsidian's setConfig(key, undefined) deletes the key (checked in 1.13.7),
		// and getConfig then falls back to its default; null would be stored as null.
		vault.setConfig("nativeMenus", value === null || value === undefined ? undefined : value);
	}, was);
}

/** Clicks the ⋯ "View options" button of the visible section (`.cp-tasks`, `.cp-calendar` or `.cp-matrix`). */
export async function openViewMenu(section: ".cp-tasks" | ".cp-calendar" | ".cp-matrix"): Promise<void> {
	const clicked = await browser.execute((sel) => {
		const root = Array.from(document.querySelectorAll<HTMLElement>(sel)).find((e) => e.offsetParent !== null);
		const button = root?.querySelector<HTMLElement>('[aria-label="View options"]');
		if (button === null || button === undefined) return false;
		button.click();
		return true;
	}, section);
	if (!clicked) throw new Error(`no View options button in ${section}`);
	await browser.waitUntil(async () => (await menuTitles()).length > 0, { timeout: 5000, timeoutMsg: "the view menu did not open" });
}

/** The titles of the open DOM menu. */
export async function menuTitles(): Promise<string[]> {
	return browser.execute(() => Array.from(document.querySelectorAll(".menu .menu-item-title")).map((e) => e.textContent ?? ""));
}

/**
 * Clicks the open menu's item with this title, waiting for it to appear.
 *
 * Obsidian's Menu.showAtPosition loads the menu (and pushes its key scope) in a setTimeout(0). A click that
 * lands before that timer has run hides the menu first, and the late load then leaves a scope on the key stack
 * that eats Enter and Escape. Yielding one macrotask first means that timer, which was queued
 * earlier, has run. A person cannot click that fast; a script can.
 */
export async function pickMenuItem(title: string): Promise<void> {
	await browser.execute(() => new Promise<void>((done) => void window.setTimeout(done, 0)));
	await browser.waitUntil(
		() =>
			browser.execute((t) => {
				const item = Array.from(document.querySelectorAll<HTMLElement>(".menu .menu-item")).find((e) => e.querySelector(".menu-item-title")?.textContent === t);
				if (item === undefined) return false;
				item.click();
				return true;
			}, title),
		{ timeout: 5000, timeoutMsg: `no menu item "${title}"` },
	);
}

/** Picks the open menu's item with this title with real keys: Down until it is the selected one, then Enter. */
export async function pickMenuItemWithKeys(title: string): Promise<void> {
	await browser.waitUntil(async () => (await menuTitles()).includes(title), { timeout: 5000, timeoutMsg: `no menu item "${title}"` });
	// The menu takes keys only once it has loaded (see `pickMenuItem`).
	await browser.execute(() => new Promise<void>((done) => void window.setTimeout(done, 0)));
	const isSelected = () => browser.execute((t) => document.querySelector(".menu .menu-item.selected .menu-item-title")?.textContent === t, title);
	// One round through the menu is enough: Down goes from the last item to the first.
	const count = (await menuTitles()).length;
	for (let i = 0; i < count && !(await isSelected()); i++) await browser.keys("ArrowDown");
	if (!(await isSelected())) throw new Error(`the arrow keys did not reach the menu item "${title}"`);
	await browser.keys("Enter");
}

// -- Board helpers ----------------------------------------------------------------------------

/** Clicks a view ("Today", "Upcoming", "Inbox") in the sidebar and waits until the Tasks section shows it. */
export async function showSidebarView(section: WebdriverIO.Element, label: string): Promise<void> {
	await (await visibleApp()).$(".cp-sidebar").$(`.//*[normalize-space(text())="${label}"]`).click();
	await browser.waitUntil(async () => (await section.$(".cp-main-title").getText()) === label, {
		timeout: 5000,
		timeoutMsg: `the ${label} view did not open`,
	});
}

/** Clicks the List or Board button of the layout switch and waits until the view shows that layout. */
export async function setLayout(section: WebdriverIO.Element, layout: "List" | "Board"): Promise<void> {
	await section.$(".cp-segmented").$(`button=${layout}`).click();
	await browser.waitUntil(async () => (await section.$(".cp-board").isExisting()) === (layout === "Board"), {
		timeout: 5000,
		timeoutMsg: `the view did not switch to ${layout}`,
	});
}

/** A board column of the section by id ("overdue", "today", a date, "none"). */
export function boardColumn(section: WebdriverIO.Element, id: string): ChainablePromiseElement {
	return section.$(`.cp-board-col[data-column="${id}"]`);
}

/** The task IDs of the open board cards of a column, top to bottom. */
export async function columnCardIds(section: WebdriverIO.Element, id: string): Promise<string[]> {
	const col = await boardColumn(section, id).getElement();
	return browser.execute(
		(el) => Array.from((el as unknown as HTMLElement).querySelectorAll<HTMLElement>(".cp-board-card")).map((c) => c.dataset.taskId ?? ""),
		col,
	);
}

/** The task IDs of the visible list rows, top to bottom. */
export async function listRowIds(section: WebdriverIO.Element): Promise<string[]> {
	const root = await section.getElement();
	return browser.execute(
		(el) => Array.from((el as unknown as HTMLElement).querySelectorAll<HTMLElement>(".cp-task-row")).map((r) => r.dataset.taskId ?? ""),
		root,
	);
}

/** Task IDs in the stored manual order (sortKey ascending), restricted to `ids`. */
export async function storedOrder(ids: string[]): Promise<string[]> {
	const tasks = await allTasks();
	return tasks
		.filter((t) => ids.includes(t.id as string))
		.sort((a, b) => ((a.sortKey as string) < (b.sortKey as string) ? -1 : (a.sortKey as string) > (b.sortKey as string) ? 1 : 0))
		.map((t) => t.id as string);
}

// -- Section helpers --------------------------------------------------------------------------

/** Creates a section through the app service and returns its ID. */
export async function createSectionDirect(categoryId: string, name: string): Promise<string> {
	return browser.executeObsidian(
		async ({ plugins }, c, n) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const s = await (plugins as any).logwell.session.app.sections.create(c, n);
			return s.id as string;
		},
		categoryId,
		name,
	);
}

/** The sections of one list, in stored order. */
export async function sectionsOf(categoryId: string): Promise<{ id: string; name: string }[]> {
	return browser.executeObsidian(({ plugins }, c) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const list = (plugins as any).logwell.session.app.sections.inList(c) as { id: string; name: string }[];
		return list.map((s) => ({ id: s.id, name: s.name }));
	}, categoryId);
}

// -- Group-by helpers --------------------------------------------------------------------------

/** Opens the view menu, then "Group by…", and picks one option (List mode). */
export async function setGroupBy(option: "None" | "Section" | "Date" | "List" | "Priority" | "Tag"): Promise<void> {
	await openViewMenu(".cp-tasks");
	await pickMenuItem("Group by…");
	// The second menu shows on the next tick; "Section" or "Date" are not in the first menu, "None" is not either.
	await browser.waitUntil(async () => (await menuTitles()).includes(option), { timeout: 5000, timeoutMsg: `the Group by menu has no ${option}` });
	await pickMenuItem(option);
	await browser.waitUntil(async () => (await menuTitles()).length === 0, { timeout: 5000, timeoutMsg: "the menu did not close" });
}

/** The keys of the list groups shown in the section, in order ("priority:1", "nodate", "section:none", …). */
export async function groupKeys(section: WebdriverIO.Element): Promise<string[]> {
	const root = await section.getElement();
	return browser.execute(
		(el) => Array.from((el as unknown as HTMLElement).querySelectorAll<HTMLElement>(".cp-task-list [data-group-key]")).map((g) => g.dataset.groupKey ?? ""),
		root,
	);
}

// -- Habits helpers ---------------------------------------------------------------------------

export interface HabitSeed {
	name: string;
	icon?: string | null;
	color?: string | null;
	timeOfDay?: "morning" | "afternoon" | "evening" | "anytime";
	reminder?: { time: string } | null;
	goal: { type: "binary" | "count" | "quantity"; target: number; unit: string | null; period: "day" | "week" };
	schedule?: { kind: "daily" } | { kind: "weekdays"; days: string[] } | { kind: "weekly" };
}

/** Creates a habit through the app service (as of the plugin clock's today) and returns its ID. */
export async function createHabit(seed: HabitSeed): Promise<string> {
	return browser.executeObsidian(async ({ plugins }, s) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const habit = await (plugins as any).logwell.session.app.habits.create({
			icon: null,
			color: null,
			timeOfDay: "anytime",
			reminder: null,
			schedule: { kind: "daily" },
			...s,
		});
		return habit.id as string;
	}, seed);
}

/** The active check-ins of a habit as `{ date, value }`, oldest first. */
export async function habitCheckins(id: string): Promise<{ date: string; value: number }[]> {
	return browser.executeObsidian(({ plugins }, habitId) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const list = (plugins as any).logwell.session.app.habits.index().active(habitId) as { date: string; value: number }[];
		return list.map((c) => ({ date: c.date, value: c.value }));
	}, id);
}

/** Opens the Habits section and returns the visible `.cp-habits` (background tabs keep hidden copies). */
export async function visibleHabits(): Promise<WebdriverIO.Element> {
	await browser.executeObsidian(async ({ plugins }) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (plugins as any).logwell.openApp("habits");
	});
	let found: WebdriverIO.Element | undefined;
	await browser.waitUntil(
		async () => {
			found = undefined;
			for (const el of await browser.$$(".cp-habits")) if (await el.isDisplayed()) found = el;
			return found !== undefined;
		},
		{ timeout: 5000, timeoutMsg: "no visible Habits section" },
	);
	return found!;
}

/** The row of a habit on the Habits page, by its name. */
export function habitRow(scope: WebdriverIO.Element, name: string): ChainablePromiseElement {
	return scope.$(`.//div[contains(concat(" ", normalize-space(@class), " "), " cp-habit-row ")][.//*[contains(@class, "cp-habit-name")][normalize-space()="${name}"]]`);
}

// -- Recurrence helpers -----------------------------------------------------------------------

/** The texts of the notices on screen. */
export async function noticeTexts(): Promise<string[]> {
	return browser.execute(() => Array.from(document.querySelectorAll<HTMLElement>(".notice")).map((n) => n.textContent ?? ""));
}

/** Waits for a notice whose text contains `text` and returns the whole text. */
export async function waitForNotice(text: string): Promise<string> {
	let found = "";
	await browser.waitUntil(
		async () => {
			found = (await noticeTexts()).find((t) => t.includes(text)) ?? "";
			return found !== "";
		},
		{ timeout: 5000, timeoutMsg: `no notice with "${text}"` },
	);
	return found;
}

/** Clicks "Undo" on the newest notice that has one. */
export async function clickUndoNotice(): Promise<void> {
	await browser.waitUntil(
		() =>
			browser.execute(() => {
				const buttons = Array.from(document.querySelectorAll<HTMLElement>(".notice .checkpoint-notice-actions button")).filter((b) => b.textContent === "Undo");
				const last = buttons[buttons.length - 1];
				if (last === undefined) return false;
				last.click();
				return true;
			}),
		{ timeout: 5000, timeoutMsg: "no Undo notice" },
	);
}

/** The rule of the examples: every day. */
export const DAILY_RULE = { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } as const;

/** Creates a repeating task through the app service (it starts on its `scheduled` date, else today) and returns its ID. */
export async function createRepeating(
	title: string,
	rule: Record<string, unknown>,
	extra: Record<string, unknown> = {},
	end?: Record<string, unknown>,
): Promise<string> {
	return createTask(title, { ...extra, repeat: end === undefined ? { rule } : { rule, end } });
}

/** Clicks with the DOM, so a floating notice cannot cover the target. */
export async function domClick(el: WebdriverIO.Element | ChainablePromiseElement): Promise<void> {
	const element = await el;
	await browser.execute((e) => (e as unknown as HTMLElement).click(), element);
}

/** Picks a day in the month a date popover of the details shows. */
export async function pickDate(popover: ElementLike, date: string): Promise<void> {
	await domClick(popover.$(`.cp-cal-day[data-date="${date}"]`));
}

// -- Layout and theme helpers -----------------------------------------------------------------------

/**
 * Sets the width of the visible app container; null gives it back its own width. The layout uses container queries on
 * `.cp-app`, so narrowing that element is what a narrow tab does. (WebDriver window resizing is not supported by
 * Obsidian's Electron driver.) The app must be open.
 */
export async function setAppWidth(width: number | null): Promise<void> {
	await browser.execute((w) => {
		for (const el of Array.from(document.querySelectorAll<HTMLElement>(".cp-app"))) {
			if (el.offsetParent !== null) el.style.width = w === null ? "" : `${w}px`;
		}
	}, width);
	await browser.pause(200);
}

/**
 * Switches Obsidian to its light or dark theme: Obsidian's internal changeTheme ("moonstone" = light, "obsidian" =
 * dark; not in the public typings, so it is feature-detected), then the body classes the plugin's rules key on.
 * Obsidian can re-apply its own theme a moment later, even after the classes first match, so the switch counts only
 * once the classes hold at two checks 400 ms apart; otherwise it is forced again, at most 4 times, then it throws.
 */
export async function setTheme(mode: "light" | "dark"): Promise<void> {
	const holds = () =>
		browser.execute((m) => document.body.classList.contains(`theme-${m}`) && !document.body.classList.contains(`theme-${m === "light" ? "dark" : "light"}`), mode);
	for (let attempt = 0; attempt < 4; attempt++) {
		await browser.executeObsidian(({ app }, m) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const a = app as any;
			if (typeof a.changeTheme === "function") a.changeTheme(m === "light" ? "moonstone" : "obsidian");
			document.body.classList.toggle("theme-light", m === "light");
			document.body.classList.toggle("theme-dark", m === "dark");
		}, mode);
		await browser.pause(400);
		if (!(await holds())) continue;
		await browser.pause(400);
		if (await holds()) return;
	}
	throw new Error(`The ${mode} theme did not hold after 4 switches.`);
}
