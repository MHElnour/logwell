import { type App, Platform, SecretComponent, type Setting, type SettingDefinitionItem, type SettingGroupItem } from "obsidian";
import { CALENDAR_SERVICES } from "../app/calendarConnection";
import type { CheckpointSettings } from "../app/settings";
import { capitalize, plural } from "../domain/text";
import { accentClass } from "../ui/accent";
import { formatAgo } from "../ui/format";
import { describePassword } from "./calendarDialogs";
import type { CalendarLoginForm } from "./calendarFlow";
import type { CalendarHost } from "./calendarHost";
import { goneText, UNTIL_DECIDED } from "./calendarNotices";
import type { CalendarProgress } from "./calendarScheduler";
import type { CalendarOverview, ConnectedCalendar } from "./connectedCalendar";
import { el } from "./dom";
import { syncMinutesControl } from "./syncScheduler";

// The "Calendar sync" group of the settings tab: the fields to connect a calendar, or the connected one with its status.
// The status row is drawn in place while the group is open; every other row again with `refresh()`.

export interface CalendarSettingsDeps {
	app: App;
	settings: () => CheckpointSettings;
	/** The calendar of the open database; null while none is open. */
	host: () => (Pick<CalendarHost, "events" | "connect"> & { calendars: readonly Pick<ConnectedCalendar, "overview" | "disconnect" | "setOn" | StatusAction>[] }) | null;
	/** What is typed so far. The rows write to it. */
	form: CalendarLoginForm;
	/** Draws the group again. */
	refresh: () => void;
	error: (err: unknown) => void;
	now: () => number;
}

type StatusAction = "syncNow" | "stopFirstSync" | "continueFirstSync" | "changePassword" | "connectAgain" | "review";
const ACTIONS: Record<StatusAction, { label: string; cta?: true }> = {
	syncNow: { label: "Sync now" },
	stopFirstSync: { label: "Stop" },
	continueFirstSync: { label: "Continue", cta: true },
	changePassword: { label: "Change password…", cta: true },
	connectAgain: { label: "Create it again…", cta: true },
	review: { label: "Review…", cta: true },
};

/** What the status row says. */
export interface CalendarStatusView {
	name: string;
	/** In red, before `desc`. */
	error?: string;
	desc?: string;
	progress?: CalendarProgress;
	action: StatusAction;
}

export function calendarStatusView({ tasks, sending, stoppedAt, status, problem, waiting }: CalendarOverview, now: number): CalendarStatusView {
	if (stoppedAt !== null) {
		return { name: "First sync stopped", desc: `${stoppedAt.sent} of ${stoppedAt.total} sent. Continue sends the rest; nothing is sent twice.`, action: "continueFirstSync" };
	}
	if (sending !== null) return { name: "Sending your tasks", desc: `${sending.sent} of ${sending.total} sent. You can keep working.`, progress: sending, action: "stopFirstSync" };
	const count = plural(tasks, "task");
	const name = status.lastSyncAt === null ? `Not synced yet · ${count}` : `Synced ${formatAgo(status.lastSyncAt, now)} · ${count}`;
	if (problem !== null) {
		const { reason, then, fix } = problem;
		return { name, error: fix === undefined ? `${capitalize(reason)}.` : `Sync stopped: ${reason}.`, desc: then, action: fix ?? "syncNow" };
	}
	if (status.error !== null) return { name, error: status.error, action: "syncNow" };
	if (waiting > 0) return { name, error: `${goneText(waiting)}.`, desc: UNTIL_DECIDED, action: "review" };
	return { name, action: "syncNow" };
}

export function calendarSettingItems(deps: CalendarSettingsDeps): SettingDefinitionItem[] {
	const { form } = deps;
	const connection = () => deps.settings().calendars[0];
	const isConnected = () => connection() !== undefined;
	const isNew = () => !isConnected();
	const calendar = () => deps.host()?.calendars[0];
	const isOn = () => (calendar()?.overview().state ?? "off") !== "off";
	const service = () => CALENDAR_SERVICES[form.service]!;
	const isFilledIn = () => (service().address !== null || form.address.trim() !== "") && form.userName.trim() !== "" && form.secretId !== "" && deps.host() !== null;
	/** Set by the Connect row, for the fields to enable its button. */
	let followForm = (): void => undefined;
	/** Runs what a button asks for, then draws the group again. */
	const run = (done: Promise<void> | undefined): void => void (done ?? Promise.resolve()).catch(deps.error).finally(deps.refresh);

	const textRow = (name: string, key: "address" | "userName", describe: () => string, visible: () => boolean): SettingGroupItem => ({
		name,
		visible,
		render: (setting: Setting) => {
			setting.setDesc(describe()).addText((text) => {
				text.inputEl.setAttribute("aria-label", name);
				text
					.setPlaceholder(key === "address" ? service().example : "")
					.setValue(form[key])
					.onChange((value) => {
						form[key] = value;
						followForm();
					});
			});
		},
	});

	const connectRows: SettingGroupItem[] = [
		{
			name: "Service",
			desc: "Any calendar service that supports CalDAV works with Other. Google Calendar is not supported yet.",
			visible: isNew,
			render: (setting: Setting) => {
				setting.addDropdown((dropdown) => {
					for (const [id, { name }] of Object.entries(CALENDAR_SERVICES)) dropdown.addOption(id, name);
					dropdown.setValue(form.service).onChange((value) => {
						form.service = value;
						deps.refresh();
					});
				});
			},
		},
		textRow("Server address", "address", () => "Copy it from your calendar service's settings.", () => isNew() && service().address === null),
		textRow("User name", "userName", () => service().userText, isNew),
		{
			name: "Password",
			visible: isNew,
			render: (setting: Setting) => {
				describePassword(deps.app, setting.descEl, form.service, accentClass(deps.settings()));
				setting.addComponent((at) =>
					new SecretComponent(deps.app, at).setValue(form.secretId).onChange((value) => {
						form.secretId = value;
						followForm();
					}),
				);
			},
		},
		{
			name: "Connect",
			desc: "Logwell shows what will be sent before anything happens.",
			visible: isNew,
			render: (setting: Setting) => {
				setting.addButton((button) => {
					button
						.setButtonText("Connect…")
						.setCta()
						.setDisabled(!isFilledIn())
						.onClick(() => {
							button.setDisabled(true);
							run(deps.host()?.connect({ ...form }));
						});
					followForm = () => void button.setDisabled(!isFilledIn());
				});
			},
		},
	];

	const connectedRows: SettingGroupItem[] = [
		{
			name: "Sync with the calendar on this device",
			desc: "Turn this on for one computer only. Changes from your other devices reach the calendar through it.",
			visible: isConnected,
			render: (setting: Setting) => {
				setting.addToggle((toggle) =>
					toggle
						.setValue(isOn())
						.setDisabled(calendar() === undefined)
						.onChange((value) => {
							void calendar()?.setOn(value).catch(deps.error);
							deps.refresh();
						}),
				);
			},
		},
		{
			name: "Calendar sync status",
			visible: () => isConnected() && isOn(),
			render: (setting: Setting) => statusRow(deps, setting, run),
		},
		{
			name: "Check the calendar every",
			desc: "Minutes, 5 to 60. Your Logwell edits are sent within a few seconds.",
			visible: isConnected,
			control: syncMinutesControl("calendarSyncMinutes", () => !isOn()),
		},
		{
			name: "What syncs",
			desc: "Tasks with a scheduled date, except repeating tasks. The deadline is shown in the event's description. Finish tasks in Logwell; the event then gets a ✓.",
			visible: isConnected,
		},
		{
			name: "Calendar",
			visible: isConnected,
			render: (setting: Setting) => {
				const connected = connection();
				if (connected === undefined) return;
				const { name, userName, server } = connected;
				const service = CALENDAR_SERVICES[connected.service]!;
				setting
					.setName(`Calendar "${name}"`)
					.setDesc(`${userName} · ${service.address === null ? server : service.name}`)
					.addButton((button) =>
						button
							.setButtonText("Disconnect…")
							.setDisabled(deps.host() === null)
							.onClick(() => run(calendar()?.disconnect())),
					);
			},
		},
	];
	return [{ type: "group", heading: "Calendar sync (beta)", visible: () => Platform.isDesktop, items: [...connectRows, ...connectedRows] }];
}

/** Draws the status now and at every change of it. Returns what ends that. */
function statusRow(deps: CalendarSettingsDeps, setting: Setting, run: (done: Promise<void> | undefined) => void): (() => void) | undefined {
	const host = deps.host();
	if (host === null) return undefined;
	let shown: StatusAction | null = null;
	const draw = (): void => {
		const calendar = host.calendars[0];
		if (calendar === undefined) return;
		const view = calendarStatusView(calendar.overview(), deps.now());
		setting.setName(view.name).setDesc("");
		const { descEl, controlEl } = setting;
		if (view.error !== undefined) el(descEl, "span", "cp-settings-error", {}, view.error);
		if (view.desc !== undefined) descEl.append(view.error === undefined ? view.desc : ` ${view.desc}`);
		if (view.progress !== undefined) {
			const { sent, total } = view.progress;
			el(descEl, "progress", "cp-settings-progress", { max: String(total), value: String(sent), "aria-label": "Tasks sent" });
		}
		// The button stays the same one while it does the same, so a click during a redraw is not lost.
		if (view.action === shown) return;
		const { action } = view;
		const hadFocus = controlEl.contains(controlEl.ownerDocument.activeElement);
		shown = action;
		setting.clear().addButton((button) => {
			const { label, cta } = ACTIONS[action];
			button.setButtonText(label).onClick(() => {
				const done = calendar[action]();
				if (done !== undefined) run(done);
			});
			if (cta === true) button.setCta();
			if (hadFocus) button.buttonEl.focus();
		});
	};
	draw();
	return host.events.on("changed", draw);
}
