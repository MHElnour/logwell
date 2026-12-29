import {
	type App,
	Platform,
	type Setting,
	type SettingDefinitionItem,
	type SettingGroupItem,
	SettingPage,
} from "obsidian";
import type { CheckpointApp } from "../app/App";
import { ACTIVITY_OUTCOME_LABELS } from "../app/integrations/keys";
import { formatKeySubtitle } from "../app/integrations/setup";
import { toolDisplayLabel } from "../app/integrations/tools";
import { type CheckpointSettings, displayZone } from "../app/settings";
import { type Clock, systemClock } from "../domain/ports";
import { wholeNumber } from "../domain/text";
import { todayIn } from "../domain/time";
import { accentClass } from "../ui/accent";
import { formatInstant } from "../ui/format";
import { limitHeldEnter } from "../ui/popoverKeys";
import { type AiAppsDialogDeps, confirmRevokeKey, openDbId, openNewKeyDialog, openSetupDialog } from "./aiAppsDialogs";
import { type AiAppsServer, MAX_AI_APPS_PORT, MIN_AI_APPS_PORT } from "./aiAppsServer";
import { el } from "./dom";

// Declarative "AI apps" settings page and its lazy "Recent activity" sub-page.
// Switch and port live in device-local storage (never plugin.settings); the page is hidden on mobile.

const INVALID_PORT_MESSAGE = `Use a whole number from ${MIN_AI_APPS_PORT} to ${MAX_AI_APPS_PORT}.`;

export interface AiAppsSettingsDeps {
	readonly app: App;
	readonly aiApps: AiAppsServer;
	readonly settings: () => CheckpointSettings;
	readonly currentApp: () => CheckpointApp | null;
	readonly serverVersion: string;
	readonly clock?: Clock;
	readonly refresh: () => void;
	readonly notify: (message: string) => void;
	readonly error: (err: unknown) => void;
	readonly openUrl?: (url: string) => void;
}

function statusDescriptor(aiApps: AiAppsServer, storedOn: boolean): { dot: "" | "is-live" | "is-bad"; text: string } {
	if (!storedOn) return { dot: "", text: "Off. Nothing can connect." };
	const st = aiApps.state;
	if (st.kind === "failed") {
		const lowered = st.reason[0]!.toLowerCase() + st.reason.slice(1);
		return { dot: "is-bad", text: `Could not start: ${lowered}` };
	}
	if (st.kind === "listening") {
		return { dot: "is-live", text: `On at 127.0.0.1:${st.port}, for this computer only.` };
	}
	return { dot: "", text: "Starting…" };
}

function renderStatus(descEl: HTMLElement, dot: "" | "is-live" | "is-bad", text: string): void {
	descEl.empty();
	el(descEl, "span", dot === "" ? "cp-settings-dot" : `cp-settings-dot ${dot}`);
	descEl.append(text);
	descEl.toggleClass("is-bad", dot === "is-bad");
}

/** Lazy sub-page that loads Recent activity only when the user opens it. */
class RecentActivityPage extends SettingPage {
	constructor(private readonly deps: AiAppsSettingsDeps) {
		super();
		this.title = "Recent activity";
	}

	override display(): void {
		this.containerEl.empty();
		const wrap = el(this.containerEl, "div", "cp-settings-page");
		const card = el(wrap, "div", "cp-settings-card");
		const dbId = openDbId(this.deps.currentApp());
		const entries = dbId === null ? [] : this.deps.aiApps.activity.list(dbId);

		if (entries.length === 0) {
			el(card, "div", "cp-settings-empty", {}, "Nothing yet.");
			return;
		}

		const clock = this.deps.clock ?? systemClock;
		const zone = displayZone(this.deps.settings());
		const today = todayIn(zone, clock);

		for (const entry of entries) {
			const row = el(card, "div", "cp-activity-row");
			el(row, "span", "cp-activity-time cp-settings-one-line", {}, formatInstant(entry.time, zone, today));
			el(row, "span", "cp-activity-tool cp-settings-one-line", {}, toolDisplayLabel(entry.tool));
			el(row, "span", "cp-activity-key cp-settings-one-line", { title: entry.keyName }, entry.keyName);
			const outcomeCls = entry.outcome === "ok" ? "cp-activity-outcome cp-settings-one-line" : "cp-activity-outcome cp-settings-one-line is-bad";
			el(row, "span", outcomeCls, {}, ACTIVITY_OUTCOME_LABELS[entry.outcome]);
		}
	}
}

/** Returns the declarative Obsidian settings group for AI apps (hidden on phones and tablets). */
export function aiAppsSettingItems(deps: AiAppsSettingsDeps): SettingDefinitionItem[] {
	const dialogDeps: AiAppsDialogDeps = {
		app: deps.app,
		aiApps: deps.aiApps,
		currentApp: deps.currentApp,
		serverVersion: deps.serverVersion,
		accentClass: () => accentClass(deps.settings()),
		refresh: deps.refresh,
		notify: deps.notify,
		error: deps.error,
		openUrl: deps.openUrl ?? ((url) => void window.open(url, "_blank", "noopener")),
	};

	const connectionRows: SettingGroupItem[] = [
		{
			name: "Allow AI apps on this computer",
			render: (setting: Setting) => {
				limitHeldEnter(setting.settingEl);
				const cfg = deps.aiApps.config.load();
				const status = statusDescriptor(deps.aiApps, cfg.on);
				renderStatus(setting.descEl, status.dot, status.text);

				setting.addToggle((toggle) => {
					toggle.setValue(cfg.on).onChange((nextOn) => {
						const latest = deps.aiApps.config.load();
						try {
							deps.aiApps.config.save({ on: nextOn, port: latest.port });
						} catch (err) {
							toggle.setValue(latest.on);
							deps.error(err);
							deps.refresh();
							return;
						}
						void deps.aiApps
							.syncFromStorage()
							.then(() => {
								deps.refresh();
								if (!nextOn) return;
								const stillOn = deps.aiApps.config.load().on;
								const activeDbId = openDbId(deps.currentApp());
								if (
									stillOn &&
									deps.aiApps.state.kind === "listening" &&
									activeDbId !== null &&
									deps.aiApps.keys.list(activeDbId).length === 0
								) {
									void openNewKeyDialog(dialogDeps, activeDbId);
								}
							})
							.catch((err: unknown) => {
								deps.error(err);
								deps.refresh();
							});
					});
				});
			},
		},
		{
			name: "Port",
			desc: "Change it only if another program uses this number. Then change it in your apps too.",
			render: (setting: Setting) => {
				limitHeldEnter(setting.settingEl);
				const cfg = deps.aiApps.config.load();
				setting.addText((text) => {
					text.setValue(String(cfg.port));
					const input = text.inputEl;
					input.type = "number";
					input.min = String(MIN_AI_APPS_PORT);
					input.max = String(MAX_AI_APPS_PORT);
					input.classList.add("cp-settings-port");
					input.setAttribute("aria-label", "Port");

					const commit = (): void => {
						const current = deps.aiApps.config.load();
						const parsed = wholeNumber(input.value.trim());
						if (parsed === null || parsed < MIN_AI_APPS_PORT || parsed > MAX_AI_APPS_PORT) {
							input.value = String(current.port);
							deps.notify(INVALID_PORT_MESSAGE);
							return;
						}
						if (parsed === current.port) return;
						try {
							deps.aiApps.config.save({ on: current.on, port: parsed });
						} catch (err) {
							input.value = String(current.port);
							deps.error(err);
							deps.refresh();
							return;
						}
						if (!current.on) {
							deps.refresh();
							return;
						}
						void deps.aiApps
							.syncFromStorage()
							.then(() => deps.refresh())
							.catch((err: unknown) => {
								deps.error(err);
								deps.refresh();
							});
					};

					input.addEventListener("keydown", (evt) => {
						if (evt.key === "Enter" && !evt.isComposing) {
							evt.preventDefault();
							commit();
						}
					});
					input.addEventListener("blur", commit);
				});
			},
		},
	];

	const dbApp = deps.currentApp();
	const dbId = openDbId(dbApp);
	const categories = dbApp?.store.state.categories;
	const keys = dbId === null ? [] : deps.aiApps.keys.list(dbId, categories);

	const keysHeadingRow: SettingGroupItem = {
		name: "Access keys",
		render: (setting: Setting) => {
			limitHeldEnter(setting.settingEl);
			setting
				.setName("Access keys")
				.setHeading()
				.setClass("cp-settings-heading")
				.addButton((btn) => {
					btn
						.setButtonText("New access key")
						.setDisabled(dbId === null)
						.onClick(() => {
							const activeDbId = openDbId(deps.currentApp());
							if (activeDbId === null) return;
							void openNewKeyDialog(dialogDeps, activeDbId);
						});
				});
		},
	};

	const keyRows: SettingGroupItem[] =
		dbId === null
			? [
					{
						name: "",
						render: (setting: Setting) => {
							setting.setClass("cp-settings-empty-row").setDesc("Open a database to see its keys. Each database has its own.");
						},
					},
				]
			: keys.length === 0
				? [
						{
							name: "",
							render: (setting: Setting) => {
								setting.setClass("cp-settings-empty-row").setDesc("No keys yet. An app needs one to connect.");
							},
						},
					]
				: keys.map((key) => ({
						name: key.name,
						render: (setting: Setting) => {
							limitHeldEnter(setting.settingEl);
							setting
								.setName(key.name)
								.setDesc(formatKeySubtitle(key, categories!))
								.setClass("cp-settings-key-row");
							setting.nameEl.classList.add("cp-settings-one-line");
							setting.descEl.classList.add("cp-settings-one-line");
							setting.addButton((btn) =>
								btn.setButtonText("Set up").onClick(() => {
									const activeDbId = openDbId(deps.currentApp());
									if (activeDbId === null) return;
									void openSetupDialog(dialogDeps, {
										key,
										secret: null,
										replaced: false,
										expectedDbId: activeDbId,
									});
								}),
							);
							setting.addButton((btn) =>
								btn
									.setButtonText("Revoke")
									.setDestructive()
									.onClick(() => {
										const activeDbId = openDbId(deps.currentApp());
										if (activeDbId === null) return;
										void confirmRevokeKey(dialogDeps, key, activeDbId);
									}),
							);
						},
					}));

	const pageItems: SettingDefinitionItem[] = [
		{
			type: "group",
			cls: "cp-settings-card",
			items: connectionRows,
		},
		// Obsidian would wrap the loose row in an unnamed group; naming it lets the styles undo the card look.
		{
			type: "group",
			cls: "cp-settings-heading-group",
			items: [keysHeadingRow],
		},
		{
			type: "group",
			cls: "cp-settings-card",
			items: keyRows,
		},
		{
			type: "group",
			cls: "cp-settings-card",
			items: [
				{
					type: "page",
					name: "Recent activity",
					desc: "What your AI apps asked for. The last 200 calls, kept on this computer.",
					page: () => new RecentActivityPage(deps),
				},
			],
		},
	];

	return [
		{
			type: "group",
			heading: "AI apps",
			visible: () => Platform.isDesktop,
			items: [
				{
					type: "page",
					name: "AI apps",
					desc: "Let AI apps on this computer read your tasks.",
					displayValue: () => {
						const cfg = deps.aiApps.config.load();
						if (!cfg.on) return "Off";
						return deps.aiApps.state.kind === "failed" ? "Not running" : "On";
					},
					status: () => (deps.aiApps.config.load().on && deps.aiApps.state.kind === "failed" ? "warning" : null),
					items: pageItems,
				},
			],
		},
	];
}
