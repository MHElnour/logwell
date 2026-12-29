// @vitest-environment happy-dom
import { Platform, Plugin } from "obsidian";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { emptyDbText } from "../persistence/fixtures";
import { keydown, obsidianElement } from "../ui/app-helpers";
import { dialogs } from "./fake-dialog";
import { type FakeApp, fakeApp, fileOf, loadPlugin } from "./fake-vault";

// The focus commands, the start-focus command's selection, the recovery dialog's AbortSignal, the heartbeat across a
// session close, and the active timer kept per database.

// Obsidian's Notice records its message.
const ui = vi.hoisted(() => ({ notices: [] as string[] }));
vi.mock("obsidian", async (importOriginal) => {
	const original = await importOriginal<Record<string, unknown>>();
	const { FakeModal, FakeSetting } = await import("./fake-dialog");
	const Base = original.Notice as new (...args: unknown[]) => object;
	class RecordedNotice extends Base {
		constructor(message: unknown, ...rest: unknown[]) {
			super(message, ...rest);
			ui.notices.push(String(message));
		}
	}
	return { ...original, Modal: FakeModal, Setting: FakeSetting, Notice: RecordedNotice };
});

interface Cmd {
	id: string;
	name: string;
	hotkeys?: unknown;
	callback?: () => void;
	checkCallback?: (checking: boolean) => boolean;
}

const config = { rounds: 2, focusSec: 1500, breakSec: 300, longBreakSec: 900 };

async function setup() {
	const commands: Cmd[] = [];
	vi.spyOn(Plugin.prototype, "addCommand").mockImplementation(((c: Cmd) => void commands.push(c)) as never);
	const fake = fakeApp();
	fake.files.set("A.cpbase", emptyDbText("db-a", "r-aaaaaaaaaaaa"));
	const plugin = await loadPlugin(fake, "A.cpbase");
	return { fake, plugin, commands, cmd: (id: string) => commands.find((c) => c.id === id)! };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("focus commands", () => {
	it("registers the four commands with the agreed names and no hotkeys", async () => {
		const { commands } = await setup();
		const focus = commands.filter((c) => /focus/.test(c.id));
		expect(focus.map((c) => [c.id, c.name])).toEqual([
			["open-focus", "Open focus"],
			["start-focus", "Start focus on selected task"],
			["toggle-focus", "Pause or resume focus"],
			["stop-focus", "Stop focus"],
		]);
		for (const c of focus) expect(c.hotkeys).toBeUndefined();
	});

	it("Pause or resume and Stop are unavailable without a timer", async () => {
		const { cmd } = await setup();
		expect(cmd("toggle-focus").checkCallback!(true)).toBe(false);
		expect(cmd("stop-focus").checkCallback!(true)).toBe(false);
	});

	it("both become available while a timer exists, and act", async () => {
		const { plugin, cmd } = await setup();
		const focus = plugin.session!.app.focus;
		await focus.start(config, null);
		expect(cmd("toggle-focus").checkCallback!(true)).toBe(true);
		expect(cmd("stop-focus").checkCallback!(true)).toBe(true);

		cmd("toggle-focus").checkCallback!(false);
		await vi.waitFor(() => expect(focus.timer()?.state).toBe("paused"));
		cmd("toggle-focus").checkCallback!(false);
		await vi.waitFor(() => expect(focus.timer()?.state).toBe("running"));

		cmd("stop-focus").checkCallback!(false);
		await vi.waitFor(() => expect(focus.timer()).toBeNull());
		expect(cmd("stop-focus").checkCallback!(true)).toBe(false);
	});
});

describe("the focus timer in the status bar", () => {
	it("#4: a press of Enter opens the Focus page once, however long the key is held", async () => {
		const bar = obsidianElement() as HTMLElement & { hide?: () => void; show?: () => void; setText?: () => void };
		Object.assign(bar, { hide: () => undefined, show: () => undefined, setText: () => undefined });
		vi.spyOn(Plugin.prototype, "addStatusBarItem").mockReturnValue(bar);
		(Platform as { isDesktop: boolean }).isDesktop = true;
		onTestFinished(() => void ((Platform as { isDesktop: boolean }).isDesktop = false));
		vi.spyOn(Plugin.prototype, "registerDomEvent").mockImplementation(((el: HTMLElement, type: string, run: EventListener) => el.addEventListener(type, run)) as never);
		const { plugin } = await setup();
		const open = vi.spyOn((plugin as unknown as { focusHost: { statusClick(): Promise<void> } }).focusHost, "statusClick").mockResolvedValue(undefined);
		for (const repeat of [true, false, true]) expect(keydown(bar, "Enter", { repeat }).defaultPrevented).toBe(true);
		expect(open).toHaveBeenCalledTimes(1);
	});
});

describe("start-focus command", () => {
	// It uses the selection from the app's state, and does nothing but say so when nothing is selected.
	async function withSelection(selected: string | null) {
		const s = await setup();
		(s.plugin as unknown as { appView: () => unknown }).appView = () => ({ selectedTaskId: () => selected });
		const start = vi.spyOn(s.plugin, "startFocus").mockResolvedValue(undefined);
		ui.notices.length = 0;
		return { start, run: () => s.cmd("start-focus").callback!() };
	}

	it("with nothing selected it shows a notice and starts nothing", async () => {
		const { start, run } = await withSelection(null);
		run();
		expect(ui.notices).toEqual(["Select a task first."]);
		expect(start).not.toHaveBeenCalled();
	});

	it("with a selected task it starts focus on it", async () => {
		const { start, run } = await withSelection("t-1");
		run();
		expect(ui.notices).toEqual([]);
		expect(start).toHaveBeenCalledWith("t-1");
	});
});

describe("FocusHostUi.choose in the plugin", () => {
	// The plugin's FocusHostUi.choose must hand its AbortSignal to the real ChoiceModal, so the recovery dialog closes
	// when the banner resolves the question. A mocked ui.choose cannot show that.
	it("aborting the signal closes the ChoiceModal once and resolves null", async () => {
		const { plugin } = await setup();
		dialogs.opened = 0;
		dialogs.closed = 0;
		const host = (plugin as unknown as { focusHost: { ui: { choose: (...a: unknown[]) => Promise<unknown> } } }).focusHost.ui;
		const abort = new AbortController();
		const result = host.choose("Title", "Message", [{ label: "Resume", value: "resume" }], "Decide later", abort.signal);
		expect(dialogs.opened).toBe(1);
		abort.abort();
		await expect(result).resolves.toBeNull();
		expect(dialogs.closed).toBe(1);
		// A second abort-after-close must not close again.
		abort.abort();
		expect(dialogs.closed).toBe(1);
	});
});

describe("closing a session while the heartbeat runs", () => {
	it("the plugin stops pointing at the old session before it closes, and the service stops ticking", async () => {
		const { plugin } = await setup();
		const old = plugin.session!;
		await old.app.focus.start(config, null);
		const seen: unknown[] = [];
		const realClose = old.close.bind(old);
		vi.spyOn(old, "close").mockImplementation(async () => {
			seen.push(plugin.session);
			await realClose();
		});
		const closeFocus = vi.spyOn(old.app.focus, "close");
		await plugin.openActiveDatabase();
		expect(seen).toEqual([null]);
		expect(closeFocus).toHaveBeenCalledTimes(1);
		await expect(old.app.focus.tick()).resolves.toBeUndefined();
	});

	it("unloading detaches the focus host", async () => {
		const { plugin } = await setup();
		const detach = vi.spyOn((plugin as unknown as { focusHost: { detach(): void } }).focusHost, "detach");
		plugin.onunload();
		expect(detach).toHaveBeenCalled();
	});
});

describe("active timer wiring", () => {
	it("is kept under logwell-active-timer-<dbId> and restored when the database opens again", async () => {
		const { fake, plugin } = await setup();
		await plugin.session!.app.focus.start(config, null);
		const stored = fake.app.loadLocalStorage("logwell-active-timer-db-a") as { v: number; sessionId: string } | null;
		expect(stored?.v).toBe(1);
		const sessionId = stored!.sessionId;

		const again = await loadPlugin(fake, "A.cpbase");
		expect(again.session!.focusOpened).not.toBe("none");
		expect(again.session!.app.focus.timer()?.sessionId).toBe(sessionId);
	});

	const timerOf = (fake: FakeApp, dbId: string) => fake.app.loadLocalStorage(`logwell-active-timer-${dbId}`) as { sessionId: string } | null;

	it("#115: a timer started after a damaged database got its real id back is kept under that id, never the placeholder", async () => {
		// The damaged-file notice is built with Obsidian's createFragment.
		vi.stubGlobal("createFragment", () => document.createDocumentFragment());
		const fake = fakeApp();
		const good = emptyDbText("db-a", "r-aaaaaaaaaaaa");
		// Damaged in its first line, on a device that never knew it: it opens read-only under the placeholder id.
		fake.files.set("A.cpbase", `<<<<<<< HEAD\n${good}`);
		const plugin = await loadPlugin(fake, "A.cpbase");
		const session = plugin.session!;
		expect(session.store.data.meta.dbId).toBe("unknown");
		// The good file is put back outside Obsidian.
		fake.files.set("A.cpbase", good);
		fake.fire("modify", fileOf("A.cpbase"));
		await vi.waitFor(() => expect(session.store.readOnlyState).toBeNull());
		await session.app.focus.start(config, null);
		const sessionId = session.app.focus.timer()!.sessionId;
		expect(timerOf(fake, "db-a")?.sessionId).toBe(sessionId);
		expect(timerOf(fake, "unknown")).toBeNull();

		// Obsidian restarts: the round is found and offered for recovery.
		plugin.onunload();
		const again = await loadPlugin(fake, "A.cpbase");
		expect(again.session!.focusOpened).toBe("recovery");
		expect(again.session!.app.focus.timer()?.sessionId).toBe(sessionId);
	});

	it("#115: a timer running when the file is replaced by another database is kept under that database's id from then on", async () => {
		const { fake, plugin } = await setup();
		const session = plugin.session!;
		await session.app.focus.start(config, null);
		fake.files.set("A.cpbase", emptyDbText("db-b", "r-bbbbbbbbbbbb"));
		fake.fire("modify", fileOf("A.cpbase"));
		await vi.waitFor(() => expect(session.store.data.meta.dbId).toBe("db-b"));
		await session.app.focus.pause();
		expect(timerOf(fake, "db-b")?.sessionId).toBe(session.app.focus.timer()!.sessionId);
		// Nothing is left under the old id for another database to pick up.
		expect(timerOf(fake, "db-a")).toBeNull();
	});
});
