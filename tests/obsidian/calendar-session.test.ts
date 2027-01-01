// @vitest-environment happy-dom
import { Platform, Plugin, type SecretComponent } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection } from "../../src/app/calendarConnection";
import { type CalDavApi, CalDavError } from "../../src/app/ports";
import { eventName } from "../../src/domain/caldav/decision";
import { type CheckpointSettings, sanitizeSettings } from "../../src/app/settings";
import { DomainError } from "../../src/domain/errors";
import type { Task } from "../../src/domain/types";
import type CheckpointPlugin from "../../src/main";
import { CalDavHttp } from "../../src/obsidian/caldavHttp";
import type { CalendarLoginForm } from "../../src/obsidian/calendarFlow";
import type { ConnectedCalendar } from "../../src/obsidian/connectedCalendar";
import { createEmptyDb } from "../../src/persistence/schema";
import { serializeDb } from "../../src/persistence/serializer";
import { FakeCalendar } from "../app/calendar-harness";
import { FakeClock } from "../helpers";
import { atSchema, day, makeTask, timed } from "../persistence/fixtures";
import { dialogButton, dialogs } from "./fake-dialog";
import { type FakeApp, fakeApp, loadPlugin } from "./fake-vault";

// The calendar sync in the real plugin, with a calendar server in memory: the dialogs are pressed, the notices are read.

const shown = vi.hoisted(() => ({ notices: [] as { text: string; buttons: HTMLButtonElement[] }[], request: null as null | (() => Promise<never>) }));

vi.mock("obsidian", async (importOriginal) => {
	const { FakeModal, FakeSetting } = await import("./fake-dialog");
	return {
		...(await importOriginal<Record<string, unknown>>()),
		Modal: FakeModal,
		Setting: FakeSetting,
		requestUrl: () => shown.request!(),
		Notice: class {
			constructor(message: string | HTMLElement) {
				if (typeof message === "string") shown.notices.push({ text: message, buttons: [] });
				else shown.notices.push({ text: message.firstElementChild!.textContent, buttons: [...message.querySelectorAll("button")] });
			}
			hide() {}
		},
	};
});

const NOW = "2026-10-01T09:59:00.000Z";
const PASSWORD = "correct-horse-battery";
const FORM: CalendarLoginForm = { service: "nextcloud", address: "https://cloud.example.com", userName: "sam.taylor", secretId: "logwell-calendar" };
const METHODS: (keyof CalDavApi)[] = ["findHome", "listCalendars", "createCalendar", "calendarState", "listEvents", "readEvents", "createEvent", "updateEvent", "deleteEvent"];
const BANK = "bank";
const TASKS: Task[] = [
	makeTask(BANK, { title: "Call the bank", scheduled: timed("2026-10-06T10:00"), sortKey: "V1" }),
	makeTask("dentist", { title: "Book the dentist", scheduled: day("2026-10-07"), sortKey: "V2" }),
	makeTask("milk", { title: "Buy milk", sortKey: "V3" }),
];
const errands = (n: number): Task[] => Array.from({ length: n }, (_, i) => makeTask(`e${i}`, { title: `Errand ${i + 1}`, scheduled: day("2026-10-08"), sortKey: `V${i + 1}` }));

/** data.json, as the plugin saves it. */
let data: unknown = null;
let isDiskFull = false;
let commands: { id: string; checkCallback?: (checking: boolean) => boolean }[] = [];

beforeEach(() => {
	Platform.isDesktop = true;
	data = null;
	isDiskFull = false;
	commands = [];
	servers = [];
	shown.notices.length = 0;
	dialogs.last = null;
	vi.stubGlobal("createFragment", (build: (f: HTMLElement) => void) => {
		const f = document.createElement("div");
		build(f);
		return f;
	});
	vi.spyOn(Plugin.prototype, "loadData").mockImplementation(async () => data);
	vi.spyOn(Plugin.prototype, "saveData").mockImplementation(async (next) => {
		if (isDiskFull) throw new Error("disk full");
		data = JSON.parse(JSON.stringify(next));
	});
	vi.spyOn(Plugin.prototype, "addCommand").mockImplementation((command) => (commands.push(command as never), command));
});
afterEach(() => {
	Platform.isDesktop = false;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

let servers: { at: string; server: FakeCalendar }[] = [];

/** Every request of the plugin to an address that starts with `at` goes to `server`. */
function serve(server: FakeCalendar, at = "https://cloud."): FakeCalendar {
	servers.push({ at, server });
	const serverOf = (url: string) => servers.find((s) => url.startsWith(s.at))!.server;
	for (const m of METHODS) vi.spyOn(CalDavHttp.prototype, m).mockImplementation(((...args: [never]) => (serverOf(args[0])[m] as (...a: never[]) => unknown)(...args)) as never);
	return server;
}

function vault(tasks: readonly Task[] = TASKS, { isReal = false } = {}) {
	const fake = fakeApp();
	fake.files.set("A.cpbase", serializeDb({ ...createEmptyDb({ dbId: "db-a", revision: "r-aaaaaaaaaaaa", deviceId: "d-other", now: NOW }), tasks: new Map(tasks.map((task) => [task.id, task])) }));
	fake.secrets.set(FORM.secretId, PASSWORD);
	const server = new FakeCalendar(new FakeClock(NOW));
	return { fake, server: isReal ? server : serve(server) };
}

/** The connection of that calendar. */
const connectionOf = (plugin: CheckpointPlugin, n = 0) => plugin.settings.calendars[n];
const hostOf = (plugin: CheckpointPlugin) => plugin.session!.calendar;
/** The first connected calendar, or the n-th counted from 0. */
const calendarOf = (plugin: CheckpointPlugin, n = 0) => hostOf(plugin).calendars[n]!;
const stateOf = (plugin: CheckpointPlugin) => plugin.session!.app.store.state;
const texts = () => shown.notices.map(({ text }) => text);
/** Presses a button of the latest notice that has one with this text. */
const pressNotice = (label: string) => shown.notices.flatMap(({ buttons }) => buttons).filter((b) => b.textContent === label).at(-1)!.click();
/** Presses a button of the dialog that opens next, or is open. */
async function press(label: string): Promise<void> {
	await vi.waitFor(() => dialogButton(label));
	dialogButton(label).click();
}

/** Connects through the preview, and waits for the first sync. */
async function connect(plugin: CheckpointPlugin, form = FORM): Promise<void> {
	const connecting = hostOf(plugin).connect(form);
	await press("Connect and send");
	await connecting;
	await hostOf(plugin).idle();
}

async function connected(tasks?: readonly Task[]) {
	const { fake, server } = vault(tasks);
	const plugin = await loadPlugin(fake, "A.cpbase");
	await connect(plugin);
	return { fake, server, plugin, calendar: calendarOf(plugin) };
}

const SECOND_FORM: CalendarLoginForm = { ...FORM, service: "other", address: "https://calendar.example.org" };

/** Connects one more, on a server of its own. */
async function connectSecond(plugin: CheckpointPlugin): Promise<FakeCalendar> {
	const second = serve(new FakeCalendar(new FakeClock(NOW)), SECOND_FORM.address);
	await connect(plugin, SECOND_FORM);
	return second;
}

/** Answers "Disconnect" to the question. */
async function disconnect(calendar: ConnectedCalendar): Promise<void> {
	const done = calendar.disconnect();
	await press("Disconnect");
	await done;
}

/** As a sync leaves it: every task with a date has one event, and Logwell knows it. */
function expectAllSent(plugin: CheckpointPlugin, server: FakeCalendar, n = 0): void {
	const { tasks, calendarLinks } = stateOf(plugin);
	const dated = [...tasks.values()].filter((task) => task.scheduled !== null);
	expect([...server.events.keys()].filter((name) => /^logwell-(?!of-)/u.test(name)).sort()).toEqual(dated.map(({ id }) => eventName(id)).sort());
	const own = [...calendarLinks.values()].filter((link) => link.calendar === connectionOf(plugin, n)!.id);
	expect(own.map(({ taskId }) => taskId).sort()).toEqual(dated.map(({ id }) => id).sort());
}

/** The settings file came from another device, with these changes. */
async function settingsFromElsewhere(plugin: CheckpointPlugin, change: Record<string, unknown>): Promise<void> {
	data = { ...(data as object), ...change };
	await plugin.onExternalSettingsChange();
}

/** Obsidian is closed and opened again on this device, or opened on another one with the same files. */
async function open(fake: FakeApp): Promise<CheckpointPlugin> {
	const plugin = await loadPlugin(fake, "A.cpbase");
	await hostOf(plugin).idle();
	return plugin;
}

describe("a calendar from connecting to an Undo", () => {
	it("connects, sends the tasks, takes in a moved event and undoes it", async () => {
		const { fake, server } = vault();
		const plugin = await loadPlugin(fake, "A.cpbase");
		const connecting = hostOf(plugin).connect(FORM);
		await vi.waitFor(() => dialogButton("Connect and send"));
		expect(dialogs.last!.title).toBe("Connect to your calendar");
		expect([...dialogs.last!.contentEl.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["2 tasks will be sent", "1 has no scheduled date and stays in Logwell only"]);
		expect(server.requests).toEqual([]);
		dialogButton("Connect and send").click();
		await connecting;
		await hostOf(plugin).idle();
		expect(texts()).toEqual(["Nextcloud calendar: 2 tasks sent."]);
		expect(calendarOf(plugin).overview()).toMatchObject({ state: "on", tasks: 2, sending: null, problem: null, waiting: 0 });

		server.edit(eventName(BANK), { start: timed("2026-10-07T14:00"), end: timed("2026-10-07T14:30") });
		await calendarOf(plugin).syncNow();
		expect(stateOf(plugin).tasks.get(BANK)!.scheduled).toEqual(timed("2026-10-07T14:00"));
		expect(texts().slice(1)).toEqual(['"Call the bank" was changed in the Nextcloud calendar.']);
		pressNotice("Undo");
		await vi.waitFor(() => expect(stateOf(plugin).tasks.get(BANK)!.scheduled).toEqual(timed("2026-10-06T10:00")));
		server.expectForeignUntouched();
	});

	it("before a calendar is connected nothing is sent, stored or offered", async () => {
		const { fake, server } = vault();
		const plugin = await loadPlugin(fake, "A.cpbase");
		await hostOf(plugin).syncNow();
		expect(hostOf(plugin).calendars).toEqual([]);
		expect(server.requests).toEqual([]);
		expect([...fake.local.keys()].filter((key) => key.includes("calendar"))).toEqual([]);
		expect(commands.find(({ id }) => id === "sync-calendar-now")!.checkCallback!(true)).toBe(false);
	});
});

it("#382: with two calendars a change in one reaches the other, and disconnecting one leaves the other as it was", async () => {
	const { fake, server, plugin } = await connected(errands(7));
	const second = await connectSecond(plugin);
	expectAllSent(plugin, server);
	expectAllSent(plugin, second, 1);

	server.edit(eventName("e0"), { start: timed("2026-10-09T14:00"), end: timed("2026-10-09T14:30") });
	await hostOf(plugin).syncNow();
	expect(second.text(eventName("e0"))).toContain("20261009T140000");

	for (const { id } of errands(7)) second.remove(eventName(id));
	await hostOf(plugin).syncNow();
	await disconnect(calendarOf(plugin));
	await plugin.session!.store.flush();
	const requests = server.requests.length;
	// As one event alone it would count as deleted by the user; it still waits because it did before.
	for (const { id } of errands(7).slice(1)) second.put(eventName(id), server.text(eventName(id)));
	const again = await open(fake);
	expect(hostOf(again).calendars).toHaveLength(1);
	expect(calendarOf(again).overview()).toMatchObject({ state: "on", tasks: 7, waiting: 1 });
	expect(server.requests).toHaveLength(requests);
});

describe("connecting leaves nothing half done", () => {
	it("a cancel at the preview", async () => {
		const { fake, server } = vault();
		const plugin = await loadPlugin(fake, "A.cpbase");
		const connecting = hostOf(plugin).connect(FORM);
		await press("Cancel");
		await connecting;
		expect(plugin.settings.calendars).toEqual([]);
		expect([hostOf(plugin).calendars, server.requests, texts()]).toEqual([[], [], []]);
	});

	it("settings that cannot be saved", async () => {
		const { fake, server } = vault();
		const plugin = await loadPlugin(fake, "A.cpbase");
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		isDiskFull = true;
		await connect(plugin);
		expect(plugin.settings.calendars).toEqual([]);
		expect([hostOf(plugin).calendars, server.requests, texts()]).toEqual([[], [], ["disk full"]]);
	});

	it("a second click on Connect while the first is on its way", async () => {
		const { fake } = vault();
		const plugin = await loadPlugin(fake, "A.cpbase");
		const { opened } = dialogs;
		const connecting = hostOf(plugin).connect(FORM);
		await vi.waitFor(() => dialogButton("Connect and send"));
		void hostOf(plugin).connect(FORM);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(dialogs.opened).toBe(opened + 1);
		await press("Cancel");
		await connecting;
	});

	it("a calendar that is connected already", async () => {
		const { server, plugin } = await connected();
		const before = plugin.settings.calendars;
		vi.spyOn(CalDavHttp.prototype, "createCalendar").mockRejectedValue(new CalDavError("refused", "No calendar is made here."));
		const connecting = hostOf(plugin).connect(FORM);
		await press("Connect and send");
		await press(`Errands ${server.url}`);
		await connecting;
		expect(texts().at(-1)).toBe("This calendar is already connected.");
		expect(plugin.settings.calendars).toBe(before);
		expectAllSent(plugin, server);
	});

	it("a database that was switched while the preview was open", async () => {
		const { fake, server } = vault();
		const plugin = await loadPlugin(fake, "A.cpbase");
		const old = hostOf(plugin);
		const connecting = old.connect(FORM);
		await vi.waitFor(() => dialogButton("Connect and send"));
		await plugin.openActiveDatabase();
		dialogButton("Connect and send").click();
		await connecting;
		expect(plugin.settings.calendars).toEqual([]);
		expect(server.requests).toEqual([]);
	});
});

describe("Stop and Continue", () => {
	it("a stopped first sync stays stopped after a restart, and Continue sends each of the rest once", async () => {
		const { fake, server } = vault(errands(6));
		let plugin = await loadPlugin(fake, "A.cpbase");
		server.onRequest = ({ kind }) => {
			if (kind === "create" && server.writes().length === 2) calendarOf(plugin).stopFirstSync();
		};
		await connect(plugin);
		server.onRequest = null;
		expect(calendarOf(plugin).overview()).toMatchObject({ state: "paused", stoppedAt: { sent: 2, total: 6 } });
		expect(texts()).toEqual([]);
		await plugin.session!.close();
		plugin.session = null;

		plugin = await open(fake);
		expect(server.writes()).toHaveLength(2);
		expect(calendarOf(plugin).overview()).toMatchObject({ state: "paused", stoppedAt: { sent: 2, total: 6 } });
		await calendarOf(plugin).continueFirstSync();
		expect(new Set(server.writes()).size).toBe(6);
		expect(server.writes()).toHaveLength(6);
		expect(texts()).toEqual(["Nextcloud calendar: 6 tasks sent."]);
	});
});

describe("disconnecting", () => {
	it("keeps the tasks and the calendar, makes no request, and connecting again starts anew", async () => {
		const { fake, server, plugin, calendar } = await connected();
		const tasks = [...stateOf(plugin).tasks.values()];
		const requests = server.requests.length;
		const events = [...server.events.keys()];
		const first = connectionOf(plugin)!;
		await disconnect(calendar);
		expect(dialogs.last!.title).toBe("Disconnect the Nextcloud calendar?");
		expect(server.requests).toHaveLength(requests);
		expect([...server.events.keys()]).toEqual(events);
		expect([...stateOf(plugin).tasks.values()]).toEqual(tasks);
		expect(stateOf(plugin).calendarLinks.size).toBe(0);
		expect(data).toMatchObject({ calendars: [] });
		expect(sanitizeSettings({ ...(data as object), calendars: undefined }).calendars).toEqual([]);
		expect([...fake.local].filter(([key, value]) => key.includes("calendar") && value !== null)).toEqual([]);
		expect(texts().at(-1)).toBe("Calendar disconnected.");

		await connect(plugin);
		const second = connectionOf(plugin)!;
		expect(second.id).not.toBe(first.id);
		expect(second.calendar).not.toBe(first.calendar);
		expect(calendarOf(plugin).overview()).toMatchObject({ state: "on", tasks: 2 });
	});

	it("forgets the tasks that wait for a choice", async () => {
		const { fake, server, calendar } = await connected(errands(7));
		const waiting = () => fake.local.get("logwell-calendar-waiting-db-a");
		for (const { id } of errands(7)) server.remove(eventName(id));
		await calendar.syncNow();
		expect([calendar.overview().waiting, waiting()]).toEqual([7, expect.anything()]);
		await disconnect(calendar);
		expect(waiting()).toBeNull();
	});

	it.each<[string, string, (plugin: CheckpointPlugin) => void, string[]]>([
		["a cancel", "Cancel", () => undefined, []],
		["settings that cannot be saved", "Disconnect", () => void (isDiskFull = true), ["disk full"]],
		[
			"a database that cannot be written",
			"Disconnect",
			(plugin) => void vi.spyOn(plugin.session!.app.store, "readOnlyState", "get").mockReturnValue({ reason: "newer", message: "" } as never),
			[expect.stringContaining("read-only") as string],
		],
	])("%s changes nothing", async (_name, answer, arrange, expected) => {
		const { fake, plugin, calendar } = await connected();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const device = fake.local.get("logwell-calendar-device-db-a");
		const { calendars } = plugin.settings;
		shown.notices.length = 0;
		arrange(plugin);
		const done = calendar.disconnect();
		await press(answer);
		await done;
		expect(plugin.settings).toMatchObject({ calendars });
		expect(data).toMatchObject({ calendars });
		expect(fake.local.get("logwell-calendar-device-db-a")).toBe(device);
		expect(calendarOf(plugin).overview()).toMatchObject({ state: "on", tasks: 2 });
		expect(texts()).toEqual(expected);
	});

	it.each<[string, (plugin: CheckpointPlugin, calendar: ConnectedCalendar) => Promise<void>, string[]]>([
		["a calendar connected later", async (plugin, calendar) => (await disconnect(calendar), await connect(plugin)), ["Calendar disconnected.", "Nextcloud calendar: 2 tasks sent."]],
		[
			"one that is created again",
			async (plugin, calendar) => {
				const again = calendar.connectAgain();
				await press("Connect and send");
				await again;
				await hostOf(plugin).idle();
			},
			["Nextcloud calendar: 2 tasks sent."],
		],
	])("links that could not be removed harm nothing: every task syncs with %s", async (_name, replace, told) => {
		const { server, plugin, calendar } = await connected();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(plugin.session!.app.store, "run").mockRejectedValueOnce(new DomainError("ReadOnly", "The database cannot be written."));
		shown.notices.length = 0;
		await replace(plugin, calendar);
		expect(texts()).toEqual(["The database cannot be written.", ...told]);
		expect(stateOf(plugin).calendarLinks.size).toBe(4);
		expectAllSent(plugin, server);
	});

	it("removes only the calendar that was asked about, not one that came from another device meanwhile", async () => {
		const { plugin, calendar } = await connected();
		const done = calendar.disconnect();
		await vi.waitFor(() => dialogButton("Disconnect"));
		const other = { ...connectionOf(plugin)!, id: "made-elsewhere", name: "Work" };
		await settingsFromElsewhere(plugin, { calendars: [other] });
		shown.notices.length = 0;
		await press("Disconnect");
		await done;
		expect(plugin.settings.calendars).toEqual([other]);
		expect(texts()).toEqual([]);
	});

	it("while a request is out: its answer leaves no link behind, and nothing else is sent", async () => {
		const { server, plugin, calendar } = await connected();
		let release = (): void => undefined;
		server.onRequest = ({ kind }) => (kind === "create" ? new Promise<void>((resolve) => (release = resolve)) : undefined);
		const { app } = plugin.session!;
		await app.tasks.update("milk", { scheduled: day("2026-10-09") });
		const syncing = calendar.syncNow();
		await vi.waitFor(() => expect(server.requests.at(-1)).toMatchObject({ kind: "create", names: [eventName("milk")] }));
		const done = calendar.disconnect();
		const requests = server.requests.length;
		await press("Disconnect");
		await done;
		server.onRequest = null;
		release();
		await syncing;
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(server.requests).toHaveLength(requests);
		expect(plugin.settings.calendars).toEqual([]);
		expect(stateOf(plugin).calendarLinks.size).toBe(0);
	});

	it("while it waits for the sync of another calendar: it sends nothing", async () => {
		const { server, plugin } = await connected();
		const second = await connectSecond(plugin);
		let release = (): void => undefined;
		server.onRequest = () => new Promise<void>((resolve) => (release = resolve));
		const syncing = hostOf(plugin).syncNow();
		await vi.waitFor(() => expect(hostOf(plugin).calendars.map(({ scheduler }) => scheduler.busy)).toEqual([true, true]));
		const requests = second.requests.length;
		await disconnect(calendarOf(plugin, 1));
		server.onRequest = null;
		release();
		await syncing;
		await hostOf(plugin).idle();
		expect(second.requests).toHaveLength(requests);
		expect(stateOf(plugin).calendarLinks.size).toBe(2);
		expectAllSent(plugin, server);
	});
});

describe("links of an earlier connection", () => {
	/** An edit reaches the calendar, and no event is there twice. */
	async function expectSyncs(plugin: CheckpointPlugin, server: FakeCalendar): Promise<void> {
		await calendarOf(plugin).syncNow();
		await plugin.session!.app.tasks.update(BANK, { title: "Call the bank again" });
		await calendarOf(plugin).syncNow();
		expect(server.text(eventName(BANK))).toContain("Call the bank again");
		expectAllSent(plugin, server);
	}

	it("a restored backup from before the calendar was connected again", async () => {
		const { server, plugin, calendar } = await connected();
		const { store } = plugin.session!.app;
		await store.snapshot("daily");
		const daily = (await plugin.session!.store.listSnapshots()).find(({ kind }) => kind === "daily")!;
		await disconnect(calendar);
		await connect(plugin);
		await store.restoreSnapshot(daily.path);
		await expectSyncs(plugin, server);
	});

	it("a database whose calendar was connected again in another one", async () => {
		const { fake, server, plugin } = await connected();
		fake.files.set("B.cpbase", serializeDb(createEmptyDb({ dbId: "db-b", revision: "r-bbbbbbbbbbbb", deviceId: "d-other", now: NOW })));
		await plugin.setActiveDatabase("B.cpbase");
		await disconnect(calendarOf(plugin));
		await connect(plugin);
		await plugin.setActiveDatabase("A.cpbase");
		await calendarOf(plugin).setOn(true);
		await expectSyncs(plugin, server);
	});
});

const LOST = "Calendar sync stopped: the calendar is no longer connected.";

describe("a connection that goes away without Disconnect", () => {
	/** What a version without the calendar sync leaves of the settings. */
	const gone = { calendars: undefined, calendarConnection: undefined, calendarSecretId: undefined, calendarSyncMinutes: undefined };

	it.each<[string, (calendar: ConnectedCalendar) => unknown, string[]]>([
		["the sync was on", () => undefined, [LOST]],
		["the first sync was stopped", (calendar) => calendar.stopFirstSync(), [LOST]],
		["the sync was off here", (calendar) => calendar.setOn(false), []],
		["it was disconnected here", disconnect, []],
	])("%s", async (_name, arrange, expected) => {
		const { fake, plugin, calendar } = await connected();
		await arrange(calendar);
		shown.notices.length = 0;
		await settingsFromElsewhere(plugin, gone);
		await settingsFromElsewhere(plugin, gone);
		await open(fake);
		expect(texts()).toEqual(expected);
		expect(shown.notices.flatMap(({ buttons }) => buttons.map((b) => b.textContent))).toEqual(expected.map(() => "Open settings"));
	});

	it("while Obsidian was closed: told when it opens, once", async () => {
		const { fake, plugin } = await connected();
		await plugin.session!.close();
		plugin.session = null;
		data = { ...(data as object), ...gone };
		shown.notices.length = 0;
		await open(fake);
		await open(fake);
		expect(texts()).toEqual([LOST]);
	});
});

describe("a calendar that was deleted on the server", () => {
	it("is told, and can be made again for all tasks", async () => {
		const { server, plugin, calendar } = await connected();
		await connectSecond(plugin);
		const [before, second] = plugin.settings.calendars as [CalendarConnection, CalendarConnection];
		server.exists = false;
		await calendar.syncNow();
		expect(calendar.overview().problem).toMatchObject({ fix: "connectAgain" });
		expect(shown.notices.at(-1)!.buttons.map((b) => b.textContent)).toEqual(["Open settings"]);

		const cancelled = calendar.connectAgain();
		await press("Cancel");
		await cancelled;
		expect(connectionOf(plugin)).toBe(before);
		expect(stateOf(plugin).calendarLinks.size).toBe(4);

		const again = calendar.connectAgain();
		await press("Connect and send");
		await again;
		await hostOf(plugin).idle();
		const { id, ...rest } = connectionOf(plugin)!;
		expect(id).not.toBe(before.id);
		expect(rest).toMatchObject({ service: before.service, server: before.server, userName: before.userName });
		expect(connectionOf(plugin, 1)).toEqual(second);
		expect(stateOf(plugin).calendarLinks.size).toBe(4);
		expectAllSent(plugin, server);
		expect(server.events.has(eventName(BANK))).toBe(true);
		expect(calendarOf(plugin).overview().problem).toBeNull();
	});
});

describe("many events gone at once", () => {
	it.each<[string, string, number]>([
		["Clear their scheduled dates", "Scheduled date cleared on 7 tasks.", 0],
		["Put the events back", "Nextcloud calendar: 7 events put back.", 7],
	])("%s", async (label, notice, dated) => {
		const { server, plugin, calendar } = await connected(errands(7));
		for (const { id } of errands(7)) server.remove(eventName(id));
		await calendar.syncNow();
		expect(texts().at(-1)).toBe("7 events are gone from the Nextcloud calendar. Their tasks are unchanged until you decide.");
		pressNotice("Review…");
		await press("Decide later");
		expect(calendar.overview().waiting).toBe(7);
		const reviewing = calendar.review();
		await vi.waitFor(() => dialogButton(label));
		expect(dialogs.last!.title).toBe("7 events are gone from the Nextcloud calendar");
		expect([...dialogs.last!.contentEl.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Errand 1", "Errand 2", "Errand 3", "and 4 more"]);
		await press(label);
		await reviewing;
		expect(texts().at(-1)).toBe(notice);
		expect([...stateOf(plugin).tasks.values()].filter((task) => task.scheduled !== null)).toHaveLength(dated);
		expect(calendar.overview().waiting).toBe(0);
	});
});

describe("a choice whose sync fails", () => {
	it("is kept for the next one, then used up", async () => {
		const { server, plugin, calendar } = await connected(errands(7));
		const drop = () => errands(7).forEach(({ id }) => server.remove(eventName(id)));
		drop();
		await calendar.syncNow();
		server.failNext(1, "lost before");
		const reviewing = calendar.review();
		await press("Put the events back");
		await reviewing;
		expect(server.writes()).toHaveLength(7);
		shown.notices.length = 0;
		await calendar.syncNow();
		expect(texts()).toEqual(["Nextcloud calendar: 7 events put back."]);
		expectAllSent(plugin, server);
		drop();
		await calendar.syncNow();
		expect(calendar.overview().waiting).toBe(7);
		expect(texts().at(-1)).toBe("7 events are gone from the Nextcloud calendar. Their tasks are unchanged until you decide.");
	});
});

describe("the password", () => {
	it("one that is refused offers the settings; another one is used at once", async () => {
		const { server, plugin, calendar } = await connected();
		server.failNext(1, "password");
		await calendar.syncNow();
		expect(texts().at(-1)).toBe("Nextcloud calendar: the server refused the user name or password.");
		expect(shown.notices.at(-1)!.buttons.map((b) => b.textContent)).toEqual(["Open settings"]);
		expect(calendar.overview().problem).toMatchObject({ fix: "changePassword" });
		const changing = calendar.changePassword();
		await vi.waitFor(() => dialogButton("Use this password"));
		expect(dialogs.last!.title).toBe("Change password for the Nextcloud calendar");
		(dialogs.component as SecretComponent & { changed: (id: string) => void }).changed("another-secret");
		await press("Use this password");
		await changing;
		expect(connectionOf(plugin)!.secretId).toBe("another-secret");
		expect(calendar.overview().problem).toBeNull();
	});

	it("one that is not on this device: the notice and the status say so, and nothing is sent", async () => {
		const { fake, server } = vault(TASKS, { isReal: true });
		serve(server);
		const plugin = await loadPlugin(fake, "A.cpbase");
		await connect(plugin);
		vi.restoreAllMocks();
		fake.secrets.clear();
		shown.request = vi.fn(() => Promise.reject(new Error("no request is made")));
		shown.notices.length = 0;
		await calendarOf(plugin).syncNow();
		expect(texts()).toEqual(["Nextcloud calendar: no password is chosen on this device."]);
		expect(shown.notices[0]!.buttons.map((b) => b.textContent)).toEqual(["Open settings"]);
		expect(calendarOf(plugin).overview().problem).toMatchObject({ reason: "no password is chosen on this device" });
		expect(shown.request).not.toHaveBeenCalled();
	});

	it("is nowhere but in Obsidian's secret storage; the address and the user name are in the settings only", async () => {
		const logged: unknown[][] = [];
		for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
		// The real client first, with a server that repeats what it was sent.
		const { fake, server } = vault(errands(7), { isReal: true });
		const plugin = await loadPlugin(fake, "A.cpbase");
		const calendar = hostOf(plugin);
		const dialogTexts: string[] = [];
		shown.request = () => Promise.reject(new Error(`no answer from https://sam.taylor:${PASSWORD}@cloud.example.com`));
		await calendar.connect(FORM);
		shown.request = () => Promise.resolve({ status: 401, headers: {}, text: `${PASSWORD} for sam.taylor`, arrayBuffer: new ArrayBuffer(0) } as never);
		await calendar.connect(FORM);
		expect(texts()).toHaveLength(2);
		serve(server);
		await connect(plugin);
		for (const fault of ["password", "offline", "broken", "wait", "refused"] as const) {
			server.failNext(1, fault);
			await calendar.syncNow();
			server.clearFaults();
		}
		for (const { id } of errands(7)) server.remove(eventName(id));
		await calendar.syncNow();
		const reviewing = calendarOf(plugin).review();
		await vi.waitFor(() => dialogButton("Decide later"));
		dialogTexts.push(dialogs.last!.contentEl.textContent);
		await press("Put the events back");
		await reviewing;
		await plugin.session!.store.flush();

		const stored = JSON.stringify([data, [...fake.local], [...fake.files], [...fake.plugin.files]]);
		const outside = JSON.stringify([[...fake.local], [...fake.files], [...fake.plugin.files], texts(), logged, dialogTexts]);
		expect(stored).toContain("sam.taylor");
		expect(stored).not.toContain(PASSWORD);
		for (const secret of [PASSWORD, "sam.taylor", "cloud.example.com"]) expect(outside).not.toContain(secret);
	});
});

describe("one device syncs", () => {
	it("the one that did with 0.8.0 still does, and what waits for a choice goes on waiting", async () => {
		const { fake, server, plugin } = await connected(errands(7));
		await plugin.session!.close();
		plugin.session = null;
		const { calendars, ...others } = data as CheckpointSettings;
		// It keeps one calendar, which is saved beside the list for it, and drops the list.
		data = others;
		fake.files.set("A.cpbase", atSchema(fake.files.get("A.cpbase") as string, 9));
		fake.local.set("logwell-calendar-device-db-a", { v: 1, connection: calendars[0]!.id, state: "on" });
		fake.local.set("logwell-calendar-waiting-db-a", { v: 1, taskIds: ["e0"] });
		server.remove(eventName("e0"));
		const writes = server.writes().length;

		const updated = await open(fake);
		expect(updated.settings.calendars).toEqual(calendars);
		expect(calendarOf(updated).overview()).toMatchObject({ state: "on", tasks: 7, waiting: 1, problem: null });
		expect(server.writes()).toHaveLength(writes);
		await disconnect(calendarOf(updated));
		expect([...fake.local].filter(([key, value]) => key.includes("calendar") && value !== null)).toEqual([]);
	});

	it("another computer with the same files finds it off, and can be turned on", async () => {
		const { fake, server, plugin } = await connected();
		await plugin.session!.store.flush();
		const requests = server.requests.length;
		fake.local.clear();
		const other = await open(fake);
		expect(calendarOf(other).overview()).toMatchObject({ state: "off", tasks: 2 });
		expect(server.requests).toHaveLength(requests);
		await calendarOf(other).setOn(true);
		expect(server.requests.length).toBeGreaterThan(requests);
		expect(server.writes()).toHaveLength(2);
	});

	it("turned off, nothing runs and the command is gone; the calendar and the tasks stay", async () => {
		const { server, plugin, calendar } = await connected();
		const second = await connectSecond(plugin);
		const command = commands.find(({ id }) => id === "sync-calendar-now")!;
		const offText = (label: string) => `${label}: sync is off for this device. The calendar and your tasks stay as they are.`;
		await calendar.setOn(false);
		expect(texts().at(-1)).toBe(offText("Nextcloud calendar"));
		// The other one goes on.
		expect(command.checkCallback!(true)).toBe(true);
		await calendarOf(plugin, 1).setOn(false);
		expect(texts().at(-1)).toBe(offText("CalDAV calendar"));
		expect(command.checkCallback!(true)).toBe(false);
		const requests = [server.requests.length, second.requests.length];
		await hostOf(plugin).syncNow();
		expect([server.requests.length, second.requests.length]).toEqual(requests);
		expect(stateOf(plugin).calendarLinks.size).toBe(4);
	});

	it("a phone with the same files never syncs", async () => {
		const { fake, server, plugin } = await connected();
		await plugin.session!.store.flush();
		const requests = server.requests.length;
		Platform.isDesktop = false;
		const phone = await open(fake);
		await hostOf(phone).syncNow();
		expect(hostOf(phone).calendars).toEqual([]);
		expect(server.requests).toHaveLength(requests);
	});

	it("a calendar connected on another device ends the sync with the one before", async () => {
		const { server, plugin } = await connected();
		await settingsFromElsewhere(plugin, { calendars: [{ ...connectionOf(plugin)!, id: "another-connection" }] });
		expect(texts().at(-1)).toBe(LOST);
		const requests = server.requests.length;
		await hostOf(plugin).syncNow();
		expect(calendarOf(plugin).overview()).toMatchObject({ state: "off", tasks: 0 });
		expect(server.requests).toHaveLength(requests);
	});
});

describe("closing a database while a sync runs", () => {
	async function held() {
		const { fake, server } = vault();
		const plugin = await loadPlugin(fake, "A.cpbase");
		let release = (): void => undefined;
		const answer = new Promise<void>((resolve) => (release = resolve));
		server.onRequest = ({ kind }) => (kind === "create" ? answer : undefined);
		const connecting = hostOf(plugin).connect(FORM);
		await press("Connect and send");
		await connecting;
		await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
		return { fake, server, plugin, release };
	}

	it("a switch waits for the request that is out and links what was made", async () => {
		const { server, plugin, release } = await held();
		let isSwitched = false;
		const switching = plugin.openActiveDatabase().then(() => (isSwitched = true));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect([isSwitched, server.writes().length]).toEqual([false, 1]);
		server.onRequest = null;
		release();
		await switching;
		await hostOf(plugin).idle();
		// The next session goes on: each event was made once.
		expect(new Set(server.writes()).size).toBe(server.writes().length);
		expect(stateOf(plugin).calendarLinks.size).toBe(2);
	});

	it("unloading the plugin closes at once and sends nothing more", async () => {
		const { server, plugin, release } = await held();
		const session = plugin.session!;
		const close = vi.spyOn(session.store, "close");
		plugin.onunload();
		expect(close).toHaveBeenCalledOnce();
		release();
		await session.calendar.idle();
		expect(server.writes()).toHaveLength(1);
	});
});
