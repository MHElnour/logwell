// @vitest-environment happy-dom
import * as http from "node:http";
import { Module, createRequire } from "node:module";
import { Platform, type SettingDefinitionGroup, type SettingDefinitionPage, type SettingPage } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_PREFIX } from "../../src/app/integrations/keys";
import { DEFAULT_AI_APPS_PORT } from "../../src/app/integrations/setup";
import { DEFAULT_SETTINGS } from "../../src/app/settings";
import { AI_APPS_STORAGE_KEY, AiAppsServer, type HttpModuleLike } from "../../src/obsidian/aiAppsServer";
import { type AiAppsSettingsDeps, aiAppsSettingItems } from "../../src/obsidian/aiAppsSettings";
import { CheckpointSettingTab } from "../../src/obsidian/SettingTab";
import { appHarness, makeReadOnly } from "../app/harness";
import { emptyDbText } from "../persistence/fixtures";
import { keydown, settle } from "../ui/app-helpers";
import { dialogs } from "./fake-dialog";
import { FakeSetting } from "./fake-setting";
import { fakeApp, fakeLocal, loadPlugin } from "./fake-vault";

vi.mock("obsidian", async (importOriginal) => {
	const original = await importOriginal<Record<string, unknown>>();
	const { FakeModal, FakeSetting: DialogFakeSetting } = await import("./fake-dialog");
	return {
		...original,
		Modal: FakeModal,
		Setting: DialogFakeSetting,
	};
});

const cleanups: (() => Promise<void> | void)[] = [];
const originalDesktop = Platform.isDesktop;

beforeEach(() => {
	Platform.isDesktop = true;
	dialogs.last = null;
	dialogs.opened = 0;
	dialogs.closed = 0;
	document.body.replaceChildren();
});

afterEach(async () => {
	Platform.isDesktop = originalDesktop;
	while (cleanups.length > 0) {
		await cleanups.pop()!();
	}
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

/** A new secret is hashed off the test's thread, so wait for the dialog that follows rather than a fixed time. */
async function dialogTitled(title: string) {
	await vi.waitFor(() => expect(dialogs.last?.title).toBe(title));
	return dialogs.last!;
}

type RenderRow = { name: string; desc?: string; visible?: boolean | (() => boolean); render?: (s: never, g: never) => void };

async function setup(options: {
	noDb?: boolean;
	readOnly?: boolean;
	damaged?: boolean;
	failPort?: boolean;
	clipboardFail?: boolean;
	failConfigSave?: boolean;
} = {}) {
	const h = await appHarness({ now: "2026-12-24T12:00:00.000Z" });
	const home = await h.app.categories.create("Home");
	const work = await h.app.categories.create("Work");
	if (options.damaged) {
		h.app.store.host.data.meta.dbId = "unknown";
		await makeReadOnly(h);
	} else if (options.readOnly) {
		await makeReadOnly(h);
	}

	const local = fakeLocal();
	let activeApp: typeof h.app | null = options.noDb ? null : h.app;
	const notices: string[] = [];
	const errors: unknown[] = [];
	const openedUrls: string[] = [];
	const copiedTexts: string[] = [];
	const refresh = vi.fn();
	const settingsSnapshot = { ...DEFAULT_SETTINGS, timeZone: "Europe/Berlin" };
	const settingsBefore = JSON.stringify(settingsSnapshot);

	// Always map requested bind ports to ephemeral port 0 so tests never touch fixed ports.
	let listenCount = 0;
	const loadHttp = (): HttpModuleLike =>
		({
			createServer: (opts: http.ServerOptions, listener?: http.RequestListener) => {
				const real = http.createServer(opts, listener);
				const realListen = Object.getOwnPropertyDescriptor(http.Server.prototype, "listen")?.value as
					| ((...a: unknown[]) => http.Server)
					| undefined;
				const baseListen =
					realListen ??
					(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(http.Server.prototype), "listen")!.value as (
						...a: unknown[]
					) => http.Server);
				real.listen = ((_port: number, host: string) => {
					listenCount++;
					if (options.failPort) {
						queueMicrotask(() => {
							const err = Object.assign(new Error("EADDRINUSE"), { code: "EADDRINUSE" });
							real.emit("error", err);
						});
						return real;
					}
					return baseListen.call(real, 0, host);
				}) as typeof real.listen;
				return real;
			},
		}) as unknown as HttpModuleLike;

	const storage = {
		loadLocalStorage: local.app.loadLocalStorage,
		saveLocalStorage: (k: string, v: unknown) => {
			if (options.failConfigSave && k === "logwell-ai-apps") throw new Error("disk full");
			local.app.saveLocalStorage(k, v);
		},
	};

	const server = new AiAppsServer(
		{
			storage,
			readyApp: () => Promise.resolve(activeApp),
			currentApp: () => activeApp,
			serverVersion: "0.5.0",
			clock: h.clock,
			notify: (msg) => notices.push(msg),
		},
		{ loadHttp },
	);
	cleanups.push(() => server.dispose());

	Object.defineProperty(window.navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: (text: string) => {
				if (options.clipboardFail) return Promise.reject(new Error("denied"));
				copiedTexts.push(text);
				return Promise.resolve();
			},
		},
	});

	const deps: AiAppsSettingsDeps = {
		app: {} as never,
		aiApps: server,
		settings: () => settingsSnapshot,
		currentApp: () => activeApp,
		serverVersion: "0.5.0",
		clock: h.clock,
		refresh,
		notify: (msg) => notices.push(msg),
		error: (err) => errors.push(err),
		openUrl: (url) => openedUrls.push(url),
	};

	const topGroup = () => aiAppsSettingItems(deps)[0] as SettingDefinitionGroup;
	const appsPage = () => (topGroup().items![0] as SettingDefinitionPage);
	const pageItems = () => appsPage().items!;

	const renderConnection = () => {
		const group = pageItems()[0] as SettingDefinitionGroup;
		const rows = group.items as unknown as RenderRow[];
		const sw = new FakeSetting();
		rows[0]!.render!(sw as never, {} as never);
		const port = new FakeSetting();
		rows[1]!.render!(port as never, {} as never);
		return { sw, port };
	};

	const keysHeadingGroup = () => pageItems()[1] as SettingDefinitionGroup;

	const renderKeysHeading = () => {
		const row = keysHeadingGroup().items![0] as unknown as RenderRow;
		const s = new FakeSetting();
		row.render!(s as never, {} as never);
		return s;
	};

	const renderKeysList = () => {
		const group = pageItems()[2] as SettingDefinitionGroup;
		const rows = (group.items ?? []) as unknown as RenderRow[];
		return rows.map((r) => {
			const s = new FakeSetting();
			r.render!(s as never, {} as never);
			return s;
		});
	};

	const openActivityPage = (): SettingPage => {
		const group = pageItems()[3] as SettingDefinitionGroup;
		const pageDef = group.items![0] as SettingDefinitionPage;
		const page = pageDef.page!();
		page.containerEl = document.createElement("div");
		document.body.appendChild(page.containerEl);
		page.display();
		return page;
	};

	return {
		h,
		home,
		work,
		local,
		server,
		notices,
		errors,
		openedUrls,
		copiedTexts,
		refresh,
		deps,
		topGroup,
		appsPage,
		renderConnection,
		keysHeadingGroup,
		renderKeysHeading,
		renderKeysList,
		openActivityPage,
		listenCount: () => listenCount,
		setActiveApp: (next: typeof h.app | null) => {
			activeApp = next;
		},
		expectPluginSettingsUnchanged: () => {
			expect(JSON.stringify(settingsSnapshot)).toBe(settingsBefore);
		},
	};
}

describe("AI apps settings page (#282)", () => {
	it("is in Logwell's settings right after TickTick sync, visible on desktop and hidden on mobile", async () => {
		const tab = new CheckpointSettingTab({} as never, { manifest: { version: "0.5.0" }, settings: DEFAULT_SETTINGS } as never);
		const defs = tab.getSettingDefinitions() as unknown as SettingDefinitionGroup[];
		const headings = defs.map((g) => g.heading);
		const tickTickIdx = headings.indexOf("TickTick sync");
		const aiAppsIdx = headings.indexOf("AI apps");
		expect(tickTickIdx).toBeGreaterThanOrEqual(0);
		expect(aiAppsIdx).toBe(tickTickIdx + 1);

		const vis = defs[aiAppsIdx]!.visible as () => boolean;
		expect(vis()).toBe(true);
		Platform.isDesktop = false;
		expect(vis()).toBe(false);

		// Even with the stored switch on, loading the plugin and reading settings on mobile never loads Node http.
		const nodeHttp = createRequire(import.meta.url)("http") as typeof http;
		const createServerSpy = vi.spyOn(nodeHttp, "createServer");
		const mod = Module as unknown as { _load: (id: string, ...rest: unknown[]) => unknown };
		const origLoad = mod._load;
		const loadedHttp: string[] = [];
		const loadSpy = vi.spyOn(mod, "_load").mockImplementation((id: string, ...rest: unknown[]) => {
			if (id === "http" || id === "node:http") {
				loadedHttp.push(id);
				throw new Error(`Node ${id} must not be loaded on mobile`);
			}
			return origLoad.call(mod, id, ...rest);
		});

		const fake = fakeApp();
		fake.files.set("A.cpbase", emptyDbText("db-a", "r-aaaaaaaaaaaa"));
		fake.local.set(AI_APPS_STORAGE_KEY, { v: 1, on: true, port: DEFAULT_AI_APPS_PORT });
		const plugin = await loadPlugin(fake, "A.cpbase");
		await plugin.aiApps.syncFromStorage();
		await settle();
		const mobileTab = new CheckpointSettingTab(fake.app as never, plugin);
		const mobileDefs = mobileTab.getSettingDefinitions() as unknown as SettingDefinitionGroup[];
		const mobileAiGroup = mobileDefs.find((g) => g.heading === "AI apps")!;
		expect((mobileAiGroup.visible as () => boolean)()).toBe(false);
		expect(plugin.aiApps.state).toEqual({ kind: "off" });
		expect(loadedHttp).toEqual([]);
		expect(createServerSpy).not.toHaveBeenCalled();
		loadSpy.mockRestore();
		createServerSpy.mockRestore();
	});

	it("opening Logwell's settings while the switch is off starts nothing (no port, no timer, no Node module)", async () => {
		const h = await appHarness({ now: "2026-12-24T12:00:00.000Z" });
		const local = fakeLocal();
		const loadHttp = vi.fn(() => {
			throw new Error("should not load http while off");
		});
		const server = new AiAppsServer(
			{
				storage: local.app,
				readyApp: () => Promise.resolve(h.app),
				currentApp: () => h.app,
				serverVersion: "0.5.0",
				clock: h.clock,
			},
			{ loadHttp },
		);
		cleanups.push(() => server.dispose());

		const winTimeout = vi.spyOn(window, "setTimeout");
		const winInterval = vi.spyOn(window, "setInterval");

		const plugin = {
			aiApps: server,
			settings: { ...DEFAULT_SETTINGS },
			session: { app: h.app },
			manifest: { version: "0.5.0" },
		};
		const tab = new CheckpointSettingTab({} as never, plugin as never);
		const defs = tab.getSettingDefinitions() as unknown as SettingDefinitionGroup[];
		const aiGroup = defs.find((g) => g.heading === "AI apps")!;
		expect((aiGroup.visible as () => boolean)()).toBe(true);

		const pageDef = aiGroup.items![0] as SettingDefinitionPage;
		expect((pageDef.displayValue as () => string)()).toBe("Off");
		expect((pageDef.status as () => string | null)()).toBeNull();

		for (const item of pageDef.items ?? []) {
			const group = item as SettingDefinitionGroup;
			for (const row of (group.items ?? []) as unknown as RenderRow[]) {
				if (row.render !== undefined) {
					row.render(new FakeSetting() as never, {} as never);
				}
			}
		}

		expect(loadHttp).not.toHaveBeenCalled();
		expect(server.state).toEqual({ kind: "off" });
		expect(winTimeout).not.toHaveBeenCalled();
		expect(winInterval).not.toHaveBeenCalled();
	});

	it("puts the Access keys heading in a named group of its own, so it can be styled as a plain heading", async () => {
		const t = await setup();
		expect(t.keysHeadingGroup().cls).toBe("cp-settings-heading-group");
		expect(t.renderKeysHeading().name).toBe("Access keys");
	});

	it("draws the choices of New access key as Obsidian dropdowns", async () => {
		const t = await setup();
		t.renderKeysHeading().buttons[0]!.click();
		const selects = [...dialogs.last!.contentEl.querySelectorAll("select")];
		expect(selects.map((s) => s.className)).toEqual(["dropdown", "dropdown", "dropdown"]);
	});

	it.each([
		{ when: "as it opens", picks: [], access: "read", row: "Read only · All lists" },
		{ when: "with Read and write chosen", picks: ["write"], access: "write", row: "Read and write · All lists" },
		{ when: "back on Read only", picks: ["write", "read"], access: "read", row: "Read only · All lists" },
	])("New access key makes a $access key $when, and says what a writing app can do only then", async ({ picks, access, row }) => {
		const t = await setup();
		t.renderKeysHeading().buttons[0]!.click();
		const modal = dialogs.last!;
		const select = modal.contentEl.querySelector<HTMLSelectElement>("select[aria-label='Access']")!;
		const notes = () =>
			[...modal.contentEl.querySelectorAll<HTMLElement>(".cp-settings-note")].filter((n) => !n.hidden).map((n) => n.textContent);
		const sent = "A cloud AI app sends the tasks it reads to its provider. Logwell never sends note text to an AI app.";
		const writes = "This app can also add, change and delete what it sees. Deleted tasks go to Trash, and you can undo its changes.";

		expect([...select.options].map((o) => o.textContent)).toEqual(["Read only", "Read and write"]);
		expect(select.value).toBe("read");
		expect(notes()).toEqual([sent]);

		for (const pick of picks) {
			select.value = pick;
			select.dispatchEvent(new Event("change"));
		}
		expect(notes()).toEqual(access === "write" ? [writes, sent] : [sent]);

		modal.contentEl.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
		(await dialogTitled("Set up Claude Code")).close();

		expect(t.server.keys.list(t.h.app.store.storableDbId()).map((k) => k.access)).toEqual([access]);
		expect(t.renderKeysList()[0]!.desc).toBe(row);
	});

	it("toggles the switch via device-local storage, opens New access key on first switch-on, and never mutates plugin.settings", async () => {
		const t = await setup();
		expect(t.appsPage().displayValue && (t.appsPage().displayValue as () => string)()).toBe("Off");
		const { sw } = t.renderConnection();
		expect(sw.toggle!.value).toBe(false);
		expect(sw.desc).toContain("Off. Nothing can connect.");

		// Turning on with no keys opens the port and then opens New access key.
		sw.toggle!.change(true);
		await settle();
		expect(t.server.config.load().on).toBe(true);
		expect(t.server.state.kind).toBe("listening");
		expect(dialogs.last?.title).toBe("New access key");
		expect(t.refresh).toHaveBeenCalled();

		// Cancelling New access key leaves the switch on.
		dialogs.last!.close();
		expect(t.server.config.load().on).toBe(true);
		expect(t.server.state.kind).toBe("listening");
		expect((t.appsPage().displayValue as () => string)()).toBe("On");

		// Turning off closes the port immediately.
		t.renderConnection().sw.toggle!.change(false);
		await settle();
		expect(t.server.config.load().on).toBe(false);
		expect(t.server.state).toEqual({ kind: "off" });
		t.expectPluginSettingsUnchanged();
	});

	it("does not open New access key when server fails to start (port in use) and shows no second notice", async () => {
		const t = await setup({ failPort: true });
		t.renderConnection().sw.toggle!.change(true);
		await settle();

		expect(t.server.state.kind).toBe("failed");
		expect(dialogs.opened).toBe(0);
		expect(t.notices).toHaveLength(1);
		expect((t.appsPage().displayValue as () => string)()).toBe("Not running");
		expect((t.appsPage().status as () => string | null)()).toBe("warning");
		expect(t.renderConnection().sw.desc).toContain("already in use");
	});

	it("reverts the switch when saving config fails", async () => {
		const t = await setup({ failConfigSave: true });
		const { sw } = t.renderConnection();
		sw.toggle!.change(true);
		await settle();

		expect(t.errors).toHaveLength(1);
		expect(t.server.config.load().on).toBe(false);
		expect(sw.toggle!.value).toBe(false);
		expect(t.server.state).toEqual({ kind: "off" });
	});

	it("handles rapid on, off, on switching and ends listening", async () => {
		const t = await setup();
		await t.server.keys.create(t.h.app.store.storableDbId(), { name: "Existing", app: "claude-code" });
		const { sw } = t.renderConnection();
		sw.toggle!.change(true);
		sw.toggle!.change(false);
		sw.toggle!.change(true);
		await settle();
		await settle();

		expect(t.server.config.load().on).toBe(true);
		expect(t.server.state.kind).toBe("listening");
		expect(t.renderConnection().sw.desc).toContain("On at 127.0.0.1:");
	});

	it("#4: Enter that ends a composition saves no port, and Enter held down tells about a wrong one once", async () => {
		const t = await setup();
		const input = t.renderConnection().port.text!.inputEl;
		input.value = "80";
		expect(keydown(input, "Enter", { isComposing: true }).defaultPrevented).toBe(false);
		expect([input.value, t.notices]).toEqual(["80", []]);
		for (const repeat of [false, true, true]) keydown(input, "Enter", { repeat });
		expect(t.notices).toEqual(["Use a whole number from 1024 to 65535."]);
	});

	it("#4: Enter still down from a dialog presses no button of the page behind it", async () => {
		const t = await setup();
		await t.server.keys.create(t.h.app.store.storableDbId(), { name: "Existing", app: "claude-code" });
		const { sw } = t.renderConnection();
		for (const row of [sw, t.renderKeysHeading(), t.renderKeysList()[0]!]) {
			const button = row.settingEl.appendChild(document.createElement("button"));
			expect(keydown(button, "Enter", { repeat: true }).defaultPrevented).toBe(true);
			expect(keydown(button, "Enter").defaultPrevented).toBe(false);
		}
	});

	it("saves port only on Enter or blur, rejects invalid ports, ignores unchanged port, and does not start when off", async () => {
		const t = await setup();
		await t.server.keys.create(t.h.app.store.storableDbId(), { name: "Existing", app: "claude-code" });
		const { port } = t.renderConnection();
		const input = port.text!.inputEl;

		// Typing digits does not save or open a port.
		input.value = "2712";
		input.dispatchEvent(new Event("input"));
		await settle();
		expect(t.server.config.load().port).toBe(DEFAULT_AI_APPS_PORT);
		expect(t.listenCount()).toBe(0);

		// Invalid port on blur shows the message and restores the previous value.
		input.value = "80";
		input.dispatchEvent(new Event("blur"));
		await settle();
		expect(t.notices).toContain("Use a whole number from 1024 to 65535.");
		expect(input.value).toBe(String(DEFAULT_AI_APPS_PORT));
		expect(t.server.config.load().port).toBe(DEFAULT_AI_APPS_PORT);

		// Valid port while off saves without starting the server.
		input.value = "28125";
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		await settle();
		expect(t.server.config.load()).toEqual({ on: false, port: 28125 });
		expect(t.listenCount()).toBe(0);

		// Turn on, then confirming the same port does nothing (no restart).
		t.renderConnection().sw.toggle!.change(true);
		await settle();
		const countAfterOn = t.listenCount();
		const portWhileOn = t.renderConnection().port.text!.inputEl;
		portWhileOn.value = "28125";
		portWhileOn.dispatchEvent(new Event("blur"));
		await settle();
		expect(t.listenCount()).toBe(countAfterOn);

		// Changing port while on restarts on the new port.
		portWhileOn.value = "28126";
		portWhileOn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		await settle();
		expect(t.server.config.load().port).toBe(28126);
		expect(t.listenCount()).toBe(countAfterOn + 1);
		t.expectPluginSettingsUnchanged();
	});

	it("creates a key once on double click, shows the secret once, copies on click, and leaves zero secret traces after close", async () => {
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const t = await setup();

		// Open New access key dialog.
		t.renderKeysHeading().buttons[0]!.click();
		const modal = dialogs.last!;
		expect(modal.title).toBe("New access key");

		const appSelect = modal.contentEl.querySelector<HTMLSelectElement>("select[aria-label='App']")!;
		const nameInput = modal.contentEl.querySelector<HTMLInputElement>("input[aria-label='Name']")!;
		const scopeSelect = modal.contentEl.querySelector<HTMLSelectElement>("select[aria-label='Lists']")!;
		const createBtn = modal.contentEl.querySelector<HTMLButtonElement>("button[type='submit']")!;

		// Name follows chosen app until user types their own.
		expect(nameInput.value).toBe("Claude Code");
		appSelect.value = "vs-code";
		appSelect.dispatchEvent(new Event("change"));
		expect(nameInput.value).toBe("VS Code");
		nameInput.value = "My editor";
		nameInput.dispatchEvent(new Event("input"));
		appSelect.value = "claude-code";
		appSelect.dispatchEvent(new Event("change"));
		expect(nameInput.value).toBe("My editor");

		// Empty name disables Create.
		nameInput.value = "   ";
		nameInput.dispatchEvent(new Event("input"));
		expect(createBtn.disabled).toBe(true);
		nameInput.value = "My <script> key";
		nameInput.dispatchEvent(new Event("input"));
		expect(createBtn.disabled).toBe(false);

		// Choosing "Only the lists I choose" disables Create until at least one list is checked.
		scopeSelect.value = "some";
		scopeSelect.dispatchEvent(new Event("change"));
		expect(createBtn.disabled).toBe(true);
		const boxes = [...modal.contentEl.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
		expect(boxes.length).toBe(3); // Inbox, Home, Work in sidebar order
		boxes[1]!.checked = true;
		boxes[1]!.dispatchEvent(new Event("change"));
		expect(createBtn.disabled).toBe(false);

		// Double-clicking Create makes only ONE key.
		createBtn.click();
		createBtn.click();
		const setupModal = await dialogTitled("Set up Claude Code");

		const dbId = t.h.app.store.storableDbId()!;
		const keys = t.server.keys.list(dbId);
		expect(keys).toHaveLength(1);
		expect(keys[0]!.name).toBe("My <script> key");
		expect(keys[0]!.lists).toEqual([t.home.id]);

		// Setup dialog opens with the key shown once and a Copy command button.
		const pre = setupModal.contentEl.querySelector("pre")!;
		const secretMatch = new RegExp(`${KEY_PREFIX}[0-9a-f]{64}`).exec(pre.textContent ?? "");
		expect(secretMatch).not.toBeNull();
		const secret = secretMatch![0];

		// Key does not appear in any HTML attribute (id, data-*, title, aria-label).
		for (const el of setupModal.contentEl.querySelectorAll("*")) {
			for (const attr of [...el.attributes]) {
				expect(attr.value).not.toContain(secret);
			}
		}

		// Key is copied only when Copy command is clicked.
		expect(t.copiedTexts).toEqual([]);
		const copyBtn = [...setupModal.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Copy command")!;
		copyBtn.click();
		await settle();
		expect(t.copiedTexts).toHaveLength(1);
		expect(t.copiedTexts[0]).toContain(secret);
		expect(t.notices).toContain("Copied.");

		// Close setup dialog (e.g. via Escape / X): secret is nowhere in DOM, storage, notices or console,
		// and the copy button closure no longer holds the secret.
		setupModal.close();
		await settle();
		copyBtn.click();
		await settle();
		expect(t.copiedTexts).toHaveLength(1);
		expect(document.body.innerHTML).not.toContain(secret);
		expect(JSON.stringify([...t.local.store.entries()])).not.toContain(secret);
		expect(t.notices.join(" ")).not.toContain(secret);
		const allLogs = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls].flat().map(String).join(" ");
		expect(allLogs).not.toContain(secret);

		// Re-opening Set up from the key row hides the key, shows no Copy button, and offers Make a new key.
		const rows = t.renderKeysList();
		expect(rows).toHaveLength(1);
		expect(rows[0]!.name).toBe("My <script> key");
		expect(rows[0]!.desc).toBe("Claude Code · Read only · Home");
		rows[0]!.buttons.find((b) => b.text === "Set up")!.click();
		const revisit = dialogs.last!;
		expect(revisit.contentEl.textContent).toContain("<your key>");
		expect(revisit.contentEl.textContent).not.toContain(secret);
		expect([...revisit.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Copy command")).toBeUndefined();
		expect([...revisit.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Make a new key")).toBeDefined();
		revisit.close();
	});

	it("revokes the new key and shows nothing if New access key closes before creation finishes", async () => {
		const t = await setup();
		const dbId = t.h.app.store.storableDbId()!;
		t.renderKeysHeading().buttons[0]!.click();
		const modal = dialogs.last!;
		const createBtn = modal.contentEl.querySelector<HTMLButtonElement>("button[type='submit']")!;

		const digest = vi.spyOn(crypto.subtle, "digest");

		// Click Create and close the dialog (e.g. Escape) in the same tick, before async hashing completes.
		createBtn.click();
		modal.close();
		expect(digest).toHaveBeenCalledTimes(1);
		await digest.mock.results[0]!.value;
		await settle();

		expect(t.server.keys.list(dbId)).toEqual([]);
		expect(dialogs.opened).toBe(1);
		expect(t.notices).toEqual([]);
	});

	it("reports clipboard failure without leaking the key and opens the Claude Desktop download link", async () => {
		const t = await setup({ clipboardFail: true });
		t.renderKeysHeading().buttons[0]!.click();
		const newModal = dialogs.last!;
		const appSelect = newModal.contentEl.querySelector<HTMLSelectElement>("select[aria-label='App']")!;
		appSelect.value = "claude-desktop";
		appSelect.dispatchEvent(new Event("change"));
		newModal.contentEl.querySelector<HTMLButtonElement>("button[type='submit']")!.click();

		const setupModal = await dialogTitled("Set up Claude Desktop");
		const buttons = [...setupModal.contentEl.querySelectorAll("button")].map((b) => b.textContent);
		expect(buttons).toEqual(["Download extension", "Copy key", "Done"]);

		const stepItems = [...setupModal.contentEl.querySelectorAll("ol.cp-settings-steps > li")];
		expect(stepItems).toHaveLength(5);
		const step2 = stepItems[1]!;
		expect(step2.querySelectorAll("button")).toHaveLength(0);
		const step2Pre = step2.querySelector("pre")!;
		expect(step2Pre.textContent).toBe("claude://claude.ai/settings/desktop/extensions");
		const step2Sub = step2.querySelector(".cp-settings-sub")!;
		// The selectable address appears before the fallback path subtext.
		expect(Boolean(step2Pre.compareDocumentPosition(step2Sub) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

		const dlBtn = [...setupModal.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Download extension")!;
		dlBtn.click();
		expect(t.openedUrls).toEqual([
			"https://github.com/MHElnour/logwell/releases/download/0.5.0/logwell-claude-desktop.mcpb",
		]);

		const copyBtn = [...setupModal.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Copy key")!;
		copyBtn.click();
		await settle();
		expect(t.notices.some((n) => /could not copy/i.test(n))).toBe(true);
		expect(t.notices.join(" ")).not.toContain(KEY_PREFIX);
		setupModal.close();
	});

	it("replaces a secret after confirmation, revokes after confirmation, and handles already-gone keys", async () => {
		const t = await setup();
		const dbId = t.h.app.store.storableDbId()!;
		const created = await t.server.keys.create(dbId, { name: "Desktop", app: "claude-desktop", lists: [t.home.id] });

		// Set up -> Make a new key -> Cancel returns to the Set up dialog without changing the secret.
		t.renderKeysList()[0]!.buttons.find((b) => b.text === "Set up")!.click();
		const revisit0 = dialogs.last!;
		[...revisit0.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Make a new key")!.click();
		await settle();
		const cancelReplace = dialogs.last!;
		expect(cancelReplace.title).toBe("Make a new key for “Desktop”?");
		[...cancelReplace.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
		await settle();
		expect(dialogs.last!.title).toBe("Set up Claude Desktop");
		expect(await t.server.keys.verify(dbId, created.secret)).not.toBeNull();

		// Make a new key -> confirm -> old secret stops, metadata stays.
		[...dialogs.last!.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Make a new key")!.click();
		await settle();
		const confirmReplace = dialogs.last!;
		expect(confirmReplace.title).toBe("Make a new key for “Desktop”?");
		[...confirmReplace.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Make a new key")!.click();
		await dialogTitled("Set up Claude Desktop");

		expect(await t.server.keys.verify(dbId, created.secret)).toBeNull();
		const afterReplace = t.server.keys.list(dbId);
		expect(afterReplace).toHaveLength(1);
		expect(afterReplace[0]).toMatchObject({ id: created.key.id, name: "Desktop", app: "claude-desktop", lists: [t.home.id] });
		expect(dialogs.last!.title).toBe("Set up Claude Desktop");
		expect(dialogs.last!.contentEl.textContent).toContain("The old key no longer works.");
		dialogs.last!.close();

		// Revoke a key that was already deleted while the confirmation was open -> "This key no longer exists."
		t.renderKeysList()[0]!.buttons.find((b) => b.text === "Revoke")!.click();
		const confirmRevoke = dialogs.last!;
		expect(confirmRevoke.title).toBe("Revoke “Desktop”?");
		t.server.keys.revoke(dbId, created.key.id);
		[...confirmRevoke.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Revoke")!.click();
		await settle();
		expect(t.notices).toContain("This key no longer exists.");
	});

	it("changes nothing if the active database switches while New key, Make a new key or Revoke is open", async () => {
		const t = await setup();
		const db1 = t.h.app.store.storableDbId()!;
		const h2 = await appHarness({ now: "2026-12-24T12:00:00.000Z" });
		h2.app.store.host.data.meta.dbId = "db-other";

		// 1. Database switches while New access key is open -> no key created in either database.
		t.renderKeysHeading().buttons[0]!.click();
		const newModal = dialogs.last!;
		t.setActiveApp(h2.app);
		newModal.contentEl.querySelector<HTMLButtonElement>("button[type='submit']")!.click();
		await settle();
		expect(t.server.keys.list(db1)).toEqual([]);
		expect(t.server.keys.list("db-other")).toEqual([]);
		expect(t.notices.some((n) => /database/i.test(n))).toBe(true);

		// 2. Database switches while Make a new key confirmation is open -> old secret stays valid.
		t.setActiveApp(t.h.app);
		const created = await t.server.keys.create(db1, { name: "Code", app: "claude-code" });
		t.renderKeysList()[0]!.buttons.find((b) => b.text === "Set up")!.click();
		[...dialogs.last!.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Make a new key")!.click();
		await settle();
		t.setActiveApp(h2.app);
		[...dialogs.last!.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Make a new key")!.click();
		await settle();
		expect(await t.server.keys.verify(db1, created.secret)).not.toBeNull();

		// 3. Database switches while Revoke confirmation is open -> key stays intact.
		t.setActiveApp(t.h.app);
		t.renderKeysList()[0]!.buttons.find((b) => b.text === "Revoke")!.click();
		t.setActiveApp(h2.app);
		[...dialogs.last!.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Revoke")!.click();
		await settle();
		expect(t.server.keys.list(db1)).toHaveLength(1);
		expect(t.notices.filter((n) => n === "The active database changed. Nothing was saved.")).toHaveLength(3);
	});

	it("disables keys when no database or a damaged placeholder is open, and still allows keys on a read-only database", async () => {
		const noDb = await setup({ noDb: true });
		expect(noDb.renderKeysHeading().buttons[0]!.disabled).toBe(true);
		expect(noDb.renderKeysList()[0]!.desc).toContain("Open a database to see its keys");

		const damaged = await setup({ damaged: true });
		expect(damaged.renderKeysHeading().buttons[0]!.disabled).toBe(true);
		expect(damaged.renderKeysList()[0]!.desc).toContain("Open a database to see its keys");

		const ro = await setup({ readOnly: true });
		expect(ro.renderKeysHeading().buttons[0]!.disabled).toBe(false);
		const created = await ro.server.keys.create(ro.h.app.store.storableDbId(), { name: "Reader", app: "vs-code" });
		expect(ro.renderKeysList()[0]!.name).toBe(created.key.name);
	});

	it("loads Recent activity lazily only when opened, shows human labels, keeps revoked key names and formats times in display zone", async () => {
		const t = await setup();
		const dbId = t.h.app.store.storableDbId()!;
		const listSpy = vi.spyOn(t.server.activity, "list");

		// Rendering the main AI apps settings page never reads Recent activity.
		t.renderConnection();
		t.renderKeysHeading();
		t.renderKeysList();
		expect(listSpy).not.toHaveBeenCalled();

		// Empty Recent activity shows "Nothing yet." on open.
		const emptyPage = t.openActivityPage();
		expect(listSpy).toHaveBeenCalledTimes(1);
		expect(emptyPage.containerEl.textContent).toContain("Nothing yet.");

		// Seed entries including a revoked key and error outcomes.
		const created = await t.server.keys.create(dbId, { name: "Claude Desktop at home", app: "claude-desktop" });
		t.h.clock.set("2026-12-23T20:30:00.000Z");
		t.server.activity.record(dbId, {
			keyId: created.key.id,
			keyName: created.key.name,
			tool: "logwell_find_tasks",
			outcome: "rate_limited",
			taskId: null,
		});
		t.h.clock.set("2026-12-24T19:41:00.000Z");
		t.server.activity.record(dbId, {
			keyId: created.key.id,
			keyName: created.key.name,
			tool: "logwell_get_overview",
			outcome: "ok",
			taskId: null,
		});
		t.server.keys.revoke(dbId, created.key.id);

		listSpy.mockClear();
		const page = t.openActivityPage();
		expect(listSpy).toHaveBeenCalledTimes(1);
		const rows = [...page.containerEl.querySelectorAll(".cp-activity-row")];
		expect(rows).toHaveLength(2);
		expect(rows[0]!.textContent).toContain("Today 20:41");
		expect(rows[0]!.textContent).toContain("Read lists and counts");
		expect(rows[0]!.textContent).toContain("Claude Desktop at home");
		expect(rows[0]!.textContent).toContain("OK");
		expect(rows[1]!.textContent).toContain("Yesterday 21:30");
		expect(rows[1]!.textContent).toContain("Search tasks");
		expect(rows[1]!.textContent).toContain("Limit reached");
		expect(rows[1]!.textContent).not.toContain("logwell_find_tasks");
		expect(rows[1]!.textContent).not.toContain("rate_limited");
	});
});
