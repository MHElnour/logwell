// @vitest-environment happy-dom
import { Platform, SecretComponent } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection } from "../../src/app/calendarConnection";
import { EventBus } from "../../src/app/events";
import { DEFAULT_SETTINGS } from "../../src/app/settings";
import { pickPassword } from "../../src/obsidian/calendarDialogs";
import { NEW_CALENDAR_LOGIN } from "../../src/obsidian/calendarFlow";
import { type CalendarSettingsDeps, calendarSettingItems, calendarStatusView, type CalendarStatusView } from "../../src/obsidian/calendarSettings";
import type { CalendarOverview } from "../../src/obsidian/connectedCalendar";
import { CheckpointSettingTab } from "../../src/obsidian/SettingTab";
import { settle } from "../ui/app-helpers";
import { dialogButton, dialogs, type FakeModal } from "./fake-dialog";
import { FakeSetting } from "./fake-setting";

vi.mock("obsidian", async (importOriginal) => {
	const { FakeModal, FakeSetting } = await import("./fake-dialog");
	return { ...(await importOriginal<Record<string, unknown>>()), Modal: FakeModal, Setting: FakeSetting };
});

// The "Calendar sync" group of the settings tab.

const NOW = Date.parse("2026-10-01T10:00:00.000Z");
const MIN = 60_000;
const CONNECTION: CalendarConnection = { id: "c-1", service: "nextcloud", server: "https://cloud.example.com/", calendar: "https://cloud.example.com/dav/sam/1b2c/", name: "Logwell", userName: "sam", secretId: "logwell-calendar" };
const ICLOUD: CalendarConnection = { ...CONNECTION, id: "c-2", service: "icloud", server: "https://caldav.icloud.com/", calendar: "https://caldav.icloud.com/1/2/", userName: "sam@example.com" };
const SYNCED: CalendarOverview = { state: "on", tasks: 42, sending: null, stoppedAt: null, status: { lastSyncAt: NOW, error: null }, problem: null, waiting: 0 };
const ago = (ms: number, error: string | null = "x") => ({ lastSyncAt: NOW - ms, error });

const FIRST = ["Service", "Server address", "User name", "Password", "Connect"];
/** The rows of one connected calendar, as they read. */
const OWN = ['Calendar "Logwell"', "Sync with the calendar on this device", "Synced just now · 42 tasks"];
const SHARED = ["Add another calendar", "Check the calendars every", "What syncs"];

interface Row {
	name: string;
	desc?: string;
	visible?: () => boolean;
	render?: (setting: never) => (() => void) | undefined;
	control?: { key: string; disabled: () => boolean };
}

function setup({ connections = [], hasDatabase = true, overview = SYNCED, running = connections.length }: { connections?: CalendarConnection[]; hasDatabase?: boolean; overview?: CalendarOverview; running?: number } = {}) {
	const calendars = connections.slice(0, running).map((connection) => {
		const calendar = {
			connection,
			shown: overview,
			overview: () => calendar.shown,
			disconnect: vi.fn(async () => undefined),
			setOn: vi.fn(async () => undefined),
			syncNow: vi.fn(async () => undefined),
			stopFirstSync: vi.fn(),
			continueFirstSync: vi.fn(async () => undefined),
			changePassword: vi.fn(async () => undefined),
			connectAgain: vi.fn(async () => undefined),
			review: vi.fn(async () => undefined),
		};
		return calendar;
	});
	const host = { events: new EventBus<{ changed: undefined }>(), connect: vi.fn(async () => undefined), calendars };
	const form = { ...NEW_CALENDAR_LOGIN, isOpen: false };
	const refresh = vi.fn();
	const errors: unknown[] = [];
	const deps: CalendarSettingsDeps = {
		app: {} as never,
		settings: () => ({ ...DEFAULT_SETTINGS, calendars: connections }),
		host: () => (hasDatabase ? host : null),
		form,
		refresh,
		error: (err) => void errors.push(err),
		now: () => NOW,
	};
	const [group] = calendarSettingItems(deps) as unknown as [{ heading: string; visible: () => boolean; items: Row[] }];
	/** The row of the n-th calendar, counted from 0. */
	const rowOf = (name: string, n = 0) => group.items.find((row) => row.name === (n === 0 ? name : `${name} (${n + 1})`))!;
	const draw = (row: Row) => {
		const setting = new FakeSetting();
		const cleanup = row.render?.(setting as never);
		return Object.assign(setting, { cleanup });
	};
	const render = (name: string, n = 0) => draw(rowOf(name, n));
	const shown = () => group.items.filter((row) => row.visible?.() ?? true).map((row) => draw(row).name || row.name);
	return { group, host, calendars, form, refresh, errors, rowOf, render, shown };
}

beforeEach(() => void (Platform.isDesktop = true));
afterEach(() => {
	Platform.isDesktop = false;
	document.body.replaceChildren();
});

const KEPT = "It is kept in Obsidian's secret storage, never in your vault.";
const PASTE_STEP = 'Back here, press the button next to "Password", add a secret with a name such as logwell-calendar, and paste the password as its value.';
const texts = (root: Element, selector: string) => [...root.querySelectorAll(selector)].map((node) => node.textContent);

describe("the group", () => {
	it("is in the settings tab, on computers only", () => {
		const tab = new CheckpointSettingTab({} as never, { manifest: { version: "0.5.0" }, settings: DEFAULT_SETTINGS } as never);
		const group = (tab.getSettingDefinitions() as unknown as { heading: string; visible: () => boolean }[]).find(({ heading }) => heading.startsWith("Calendar sync"))!;
		expect(group.visible()).toBe(true);
		Platform.isDesktop = false;
		expect(group.visible()).toBe(false);
	});

	it.each<[string, CalendarConnection[], string[]]>([
		["not connected", [], FIRST],
		["one calendar", [CONNECTION], [...OWN, ...SHARED]],
		["two calendars, each with its rows", [CONNECTION, ICLOUD], [...OWN, ...OWN, ...SHARED]],
	])("%s: shows only the rows for that", (_name, connections, rows) => {
		const s = setup({ connections });
		expect(s.shown()).toEqual(rows);
		// Obsidian tells the rows of a group apart by these names.
		expect(new Set(s.group.items.map(({ name }) => name)).size).toBe(s.group.items.length);
	});

	it("a calendar that is off here has no status; the minutes are disabled only when none is on", () => {
		const s = setup({ connections: [CONNECTION, ICLOUD] });
		const minutes = s.rowOf("Check the calendars every").control!;
		s.calendars[0]!.shown = { ...SYNCED, state: "off" };
		expect(s.shown()).toEqual([...OWN.slice(0, 2), ...OWN, ...SHARED]);
		expect(minutes).toMatchObject({ key: "calendarSyncMinutes" });
		expect(minutes.disabled()).toBe(false);
		s.calendars[1]!.shown = { ...SYNCED, state: "off" };
		expect(minutes.disabled()).toBe(true);
	});

	it.each([
		["without an open database", { hasDatabase: false }],
		["while a calendar does not run", { running: 1 }],
	])("%s it can still be read, and nothing be pressed", (_name, patch) => {
		const s = setup({ connections: [CONNECTION, ICLOUD], ...patch });
		const calendar = s.render("Calendar", 1);
		expect(calendar.name).toBe('Calendar "Logwell"');
		expect(calendar.buttons[0]!.disabled).toBe(true);
		expect(s.render("Sync with the calendar on this device", 1).toggle).toMatchObject({ value: false, disabled: true });
	});
});

describe("the fields to connect", () => {
	it("offers the services; one with a known server asks for no address", () => {
		const s = setup();
		const { dropdown } = s.render("Service");
		expect(dropdown).toMatchObject({ value: "nextcloud", options: { icloud: "iCloud", nextcloud: "Nextcloud", other: "Other (CalDAV)" } });
		dropdown!.change("icloud");
		expect(s.refresh).toHaveBeenCalled();
		expect(s.shown()).toEqual(FIRST.filter((name) => name !== "Server address"));
		expect(s.render("Password").desc).toContain("app-specific password");
	});

	it("the password is Obsidian's secret field", () => {
		expect(setup().render("Password").secret).toBeInstanceOf(SecretComponent);
	});

	it.each([
		["icloud", `Do not use your Apple account password. Create an app-specific password and add it here. ${KEPT} Show me how`, ["Show me how"]],
		["nextcloud", `An app password is best, and needed if you use two-factor sign-in. ${KEPT} Show me how`, ["Show me how"]],
		["other", `If your service offers app passwords, create one for Logwell. ${KEPT}`, []],
	])("under the password of %s it says what to use", (service, text, buttons) => {
		const s = setup();
		s.form.service = service;
		const row = s.render("Password");
		expect(row.desc).toBe(text);
		expect(texts(row.descEl, "button")).toEqual(buttons);
	});

	const fill = (s: ReturnType<typeof setup>) => {
		s.render("Server address").text!.change("https://cloud.example.com");
		s.render("User name").text!.change("sam");
		s.render("Password").secret!.changed("logwell-calendar");
	};

	it.each<[string, CalendarConnection[], string[]]>([
		["the first calendar", [], ["Connect…"]],
		["one more", [CONNECTION], ["Cancel", "Connect…"]],
	])("%s: Connect waits until every field is filled in, takes what they hold and leaves them empty", async (_name, connected, buttons) => {
		const connections = [...connected];
		const s = setup({ connections });
		s.host.connect.mockImplementation(async () => void connections.push(ICLOUD));
		if (connected.length > 0) s.render("Add another calendar").buttons[0]!.click();
		const [address, user, password, connect] = ["Server address", "User name", "Password", "Connect"].map((name) => s.render(name));
		expect(connect!.buttons.map(({ text }) => text)).toEqual(buttons);
		const button = connect!.buttons.at(-1)!;
		const isDisabled = [button.disabled];
		address!.text!.change("https://cloud.example.com");
		isDisabled.push(button.disabled);
		user!.text!.change("sam");
		isDisabled.push(button.disabled);
		password!.secret!.changed("logwell-calendar");
		isDisabled.push(button.disabled);
		expect(isDisabled).toEqual([true, true, true, false]);
		button.click();
		expect(button.disabled).toBe(true);
		expect(s.host.connect).toHaveBeenCalledWith(expect.objectContaining({ service: "nextcloud", address: "https://cloud.example.com", userName: "sam", secretId: "logwell-calendar" }));
		await settle();
		expect(s.refresh).toHaveBeenCalled();
		expect(s.form).toMatchObject(NEW_CALENDAR_LOGIN);
		expect(s.rowOf("User name").visible!()).toBe(false);
	});

	it("the fields for one more take the place of their button; Cancel closes them, and a connect that connects nothing leaves them", async () => {
		const s = setup({ connections: [CONNECTION] });
		const [add] = s.render("Add another calendar").buttons;
		expect(add!.text).toBe("Add calendar…");
		add!.click();
		expect(s.refresh).toHaveBeenCalled();
		const open = [...OWN, ...FIRST, ...SHARED.slice(1)];
		expect(s.shown()).toEqual(open);
		fill(s);
		const [cancel, connect] = s.render("Connect").buttons;
		connect!.click();
		await settle();
		expect([s.shown(), s.render("User name").text!.value]).toEqual([open, "sam"]);
		cancel!.click();
		expect(s.shown()).toEqual([...OWN, ...SHARED]);
	});

	it("what is typed is still there when the group is drawn again", () => {
		const s = setup();
		s.render("User name").text!.change("sam");
		expect(s.render("User name").text!.value).toBe("sam");
	});
});

describe("the steps to an app password", () => {
	const showMeHow = (root: Element) => root.querySelector("button")!.click();
	const openSteps = (service: string): FakeModal => {
		const s = setup();
		s.form.service = service;
		showMeHow(s.render("Password").descEl);
		return dialogs.last!;
	};

	it.each([
		[
			"icloud",
			"Create an app password for iCloud",
			[
				"Sign in at account.apple.com.",
				'In "Sign-In and Security", select "App-Specific Passwords".',
				'Select "Generate an app-specific password" and name it Logwell.',
				"Copy the password that Apple shows.",
				PASTE_STEP,
			],
			["Your Apple account needs two-factor authentication for this. When you change your Apple account password, you need a new app password."],
		],
		[
			"nextcloud",
			"Create an app password for Nextcloud",
			[
				"Sign in to your Nextcloud in the browser and open your personal settings.",
				'Select "Security".',
				"At the end of the list of devices, create a new app password and name it Logwell.",
				"Copy it at once. Nextcloud shows it only once.",
				PASTE_STEP,
			],
			[],
		],
	])("Show me how opens those of %s", (service, title, steps, notes) => {
		const { contentEl, title: shownTitle } = openSteps(service);
		expect(shownTitle).toBe(title);
		expect(texts(contentEl, "ol > li")).toEqual(steps);
		expect(texts(contentEl, "p")).toEqual(notes);
		expect(texts(contentEl, "button")).toEqual(["Done"]);
		expect(texts(contentEl, "a")).toEqual([]);
	});

	it("Done closes the steps", () => {
		const { modalEl } = openSteps("icloud");
		dialogButton("Done").click();
		expect(modalEl.isConnected).toBe(false);
	});

	it("Change password offers them above itself and stays as it was", async () => {
		const picked = pickPassword({} as never, "logwell-calendar", "icloud", "");
		const change = dialogs.last!;
		expect(change.title).toBe("Change password for the iCloud calendar");
		showMeHow(change.contentEl);
		expect(dialogs.last!.title).toBe("Create an app password for iCloud");
		dialogButton("Done").click();
		expect(change.modalEl.isConnected).toBe(true);
		[...change.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Use this password")!.click();
		expect(await picked).toBe("logwell-calendar");
	});
});

describe("the connected calendar", () => {
	it.each([
		["the address of an own server", CONNECTION, "sam · https://cloud.example.com/"],
		["the name of a known service", { ...CONNECTION, service: "icloud", server: "https://caldav.icloud.com/" }, "sam · iCloud"],
	])("says whose it is and where: %s", (_name, connection, desc) => {
		const row = setup({ connections: [connection] }).render("Calendar");
		expect([row.name, row.desc]).toEqual(['Calendar "Logwell"', desc]);
	});

	it("Disconnect… and the switch do what they say, for their own calendar", async () => {
		const s = setup({ connections: [CONNECTION, ICLOUD] });
		const [first, second] = s.calendars;
		s.render("Calendar", 1).buttons[0]!.click();
		expect(second!.disconnect).toHaveBeenCalledOnce();
		const { toggle } = s.render("Sync with the calendar on this device", 1);
		expect(toggle).toMatchObject({ value: true, disabled: false });
		toggle!.change(false);
		expect(second!.setOn).toHaveBeenCalledWith(false);
		expect([first!.disconnect.mock.calls, first!.setOn.mock.calls]).toEqual([[], []]);
		await settle();
		expect(s.refresh).toHaveBeenCalledTimes(2);
	});
});

describe("the status", () => {
	it.each<[string, Partial<CalendarOverview>, CalendarStatusView]>([
		["syncing normally", {}, { name: "Synced just now · 42 tasks", action: "syncNow" }],
		["one task", { tasks: 1 }, { name: "Synced just now · 1 task", action: "syncNow" }],
		["not synced since Obsidian opened", { status: { lastSyncAt: null, error: null } }, { name: "Not synced yet · 42 tasks", action: "syncNow" }],
		["the first sync sends", { sending: { sent: 18, total: 42 } }, { name: "Sending your tasks", desc: "18 of 42 sent. You can keep working.", progress: { sent: 18, total: 42 }, action: "stopFirstSync" }],
		["the first sync was stopped", { state: "paused", stoppedAt: { sent: 18, total: 42 } }, { name: "First sync stopped", desc: "18 of 42 sent. Continue sends the rest; nothing is sent twice.", action: "continueFirstSync" }],
		[
			"a wrong password",
			{ status: ago(120 * MIN), problem: { reason: "the server refused the user name or password", then: "Your tasks are unchanged.", fix: "changePassword" } },
			{ name: "Synced 2 hours ago · 42 tasks", error: "Sync stopped: the server refused the user name or password.", desc: "Your tasks are unchanged.", action: "changePassword" },
		],
		[
			"a server that is not reachable",
			{ status: ago(20 * MIN), problem: { reason: "the server could not be reached", then: "Your changes are kept and sent at the next sync." } },
			{ name: "Synced 20 minutes ago · 42 tasks", error: "The server could not be reached.", desc: "Your changes are kept and sent at the next sync.", action: "syncNow" },
		],
		[
			"a calendar that was deleted",
			{ status: ago(1440 * MIN), problem: { reason: 'the "Logwell" calendar no longer exists on the server', then: "Your tasks and their dates are unchanged.", fix: "connectAgain" } },
			{ name: "Synced 1 day ago · 42 tasks", error: 'Sync stopped: the "Logwell" calendar no longer exists on the server.', desc: "Your tasks and their dates are unchanged.", action: "connectAgain" },
		],
		["many events gone at once", { status: ago(5 * MIN, null), waiting: 7 }, { name: "Synced 5 minutes ago · 42 tasks", error: "7 events are gone from the calendar.", desc: "Their tasks are unchanged until you decide.", action: "review" }],
		["an error of its own", { status: ago(5 * MIN, "no space left") }, { name: "Synced 5 minutes ago · 42 tasks", error: "no space left", action: "syncNow" }],
	])("%s", (_name, patch, view) => {
		expect(calendarStatusView({ ...SYNCED, ...patch }, NOW)).toEqual(view);
	});

	it.each<[string, Partial<CalendarOverview>, "syncNow" | "stopFirstSync" | "continueFirstSync" | "review"]>([
		["Sync now", {}, "syncNow"],
		["Stop", { sending: { sent: 1, total: 2 } }, "stopFirstSync"],
		["Continue", { state: "paused", stoppedAt: { sent: 1, total: 2 } }, "continueFirstSync"],
		["Review…", { waiting: 7 }, "review"],
	])("the button %s", (label, patch, action) => {
		const s = setup({ connections: [CONNECTION, ICLOUD], overview: { ...SYNCED, ...patch } });
		const [button] = s.render("Calendar sync status", 1).buttons;
		expect(button!.text).toBe(label);
		button!.click();
		expect(s.calendars.map((calendar) => calendar[action].mock.calls.length)).toEqual([0, 1]);
	});

	it("follows the sync while the settings are open; a button that stays is not replaced", () => {
		const s = setup({ connections: [CONNECTION], overview: { ...SYNCED, sending: { sent: 1, total: 42 } } });
		const row = s.render("Calendar sync status");
		const stop = row.controlEl.querySelector("button")!;
		const show = (patch: Partial<CalendarOverview>) => {
			s.calendars[0]!.shown = { ...SYNCED, ...patch };
			s.host.events.emit("changed", undefined);
		};
		show({ sending: { sent: 2, total: 42 } });
		expect(row.desc).toBe("2 of 42 sent. You can keep working.");
		expect(row.descEl.querySelectorAll("progress")).toHaveLength(1);
		expect(row.descEl.querySelector("progress")!.value).toBe(2);
		expect(row.controlEl.querySelector("button")).toBe(stop);
		show({});
		expect([row.name, row.desc, row.buttons.map(({ text }) => text)]).toEqual(["Synced just now · 42 tasks", "", ["Sync now"]]);
		row.cleanup!();
		show({ waiting: 7 });
		expect(row.desc).toBe("");
	});

	it("the focus stays on the button when it changes", () => {
		const s = setup({ connections: [CONNECTION], overview: { ...SYNCED, sending: { sent: 1, total: 42 } } });
		const row = s.render("Calendar sync status");
		document.body.append(row.settingEl);
		row.controlEl.querySelector("button")!.focus();
		s.calendars[0]!.shown = SYNCED;
		s.host.events.emit("changed", undefined);
		expect(document.activeElement).toBe(row.controlEl.querySelector("button"));
		row.settingEl.remove();
	});
});
