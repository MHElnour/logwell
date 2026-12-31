import type { App } from "obsidian";
import type { CheckpointApp } from "../app/App";
import type { AccessKey, KeyAccess, KeyApp, KeyLists } from "../app/integrations/keys";
import { ACCESS_NAMES, APP_NAMES, APP_ORDER, type SetupTextPart, buildAppSetup } from "../app/integrations/setup";
import { listsInSidebarOrder } from "../domain/tasks";
import type { ID } from "../domain/types";
import type { AiAppsServer } from "./aiAppsServer";
import { el } from "./dom";
import { openFormModal } from "./formModal";
import { choose } from "./modals";

// Dialogs for creating, viewing setup steps, replacing and revoking AI access keys.
// A raw key secret lives only inside an open setup dialog closure and is written via textContent only.

export interface AiAppsDialogDeps {
	readonly app: App;
	readonly aiApps: AiAppsServer;
	readonly currentApp: () => CheckpointApp | null;
	readonly serverVersion: string;
	readonly accentClass: () => string;
	readonly refresh: () => void;
	readonly notify: (message: string) => void;
	readonly error: (err: unknown) => void;
	readonly openUrl: (url: string) => void;
}

const COPY_FAILED_MESSAGE = "Could not copy to the clipboard. Select the text and copy it manually.";

/** Returns the storable database id of the currently open app, or null when none or a damaged placeholder is open. */
export function openDbId(app: CheckpointApp | null): string | null {
	return app?.store.storableDbId() ?? null;
}

function appendParts(parent: HTMLElement, parts: readonly SetupTextPart[]): void {
	for (const part of parts) {
		if (typeof part === "string") {
			parent.append(part);
		} else if (part.kind === "bold") {
			el(parent, "strong", "", {}, part.text);
		} else {
			el(parent, "code", "", {}, part.text);
		}
	}
}

function clipboardOf(content: HTMLElement): Clipboard | undefined {
	const hostWin = (content as HTMLElement & { win?: Window }).win ?? window;
	return hostWin.navigator?.clipboard;
}

/** The app of the database `dbId` while it is still the open one. Otherwise says so, redraws and returns null. */
function appStillOpen(deps: AiAppsDialogDeps, dbId: string): CheckpointApp | null {
	const app = deps.currentApp();
	const currentDbId = openDbId(app);
	if (currentDbId === dbId) return app;
	deps.notify(currentDbId === null ? "No database is open. Nothing was saved." : "The active database changed. Nothing was saved.");
	deps.refresh();
	return null;
}

/** Opens the "New access key" modal, then shows the one-time setup screen on creation. */
export async function openNewKeyDialog(deps: AiAppsDialogDeps, expectedDbId: string): Promise<void> {
	const openApp = appStillOpen(deps, expectedDbId);
	if (openApp === null) return;

	const sidebarLists = listsInSidebarOrder(openApp.store.state.categories.values());

	type CreatedOutcome = { readonly key: AccessKey; readonly secret: string };

	const created = await openFormModal<CreatedOutcome>(
		deps.app,
		"New access key",
		"cp-settings-dialog",
		deps.accentClass(),
		(content, done, cancel) => {
			const form = el(content, "form", "cp-settings-form");
			el(
				form,
				"p",
				"cp-settings-intro",
				{},
				"Make one key for each AI app, so you can remove one without touching the others.",
			);

			let selectedApp: KeyApp = APP_ORDER[0]!;
			let typedName = false;
			let access: KeyAccess = "read";
			let scope: "all" | "some" = "all";
			const pickedIds = new Set<ID>();
			let submitting = false;
			let closed = false;

			// App
			const appRow = el(form, "div", "cp-settings-field");
			el(appRow, "span", "cp-settings-label", {}, "App");
			const appWrap = el(appRow, "span", "cp-settings-grow");
			const appSelect = el(appWrap, "select", "dropdown", { "aria-label": "App" });
			for (const appKey of APP_ORDER) {
				const opt = el(appSelect, "option", "", { value: appKey }, APP_NAMES[appKey]);
				if (appKey === selectedApp) opt.selected = true;
			}

			// Name
			const nameRow = el(form, "div", "cp-settings-field");
			el(nameRow, "span", "cp-settings-label", {}, "Name");
			const nameWrap = el(nameRow, "span", "cp-settings-grow");
			const nameInput = el(nameWrap, "input", "", {
				type: "text",
				maxlength: "60",
				"aria-label": "Name",
			});
			nameInput.value = APP_NAMES[selectedApp];

			// Access
			const accessRow = el(form, "div", "cp-settings-field");
			el(accessRow, "span", "cp-settings-label", {}, "Access");
			const accessWrap = el(accessRow, "span", "cp-settings-grow");
			const accessSelect = el(accessWrap, "select", "dropdown", { "aria-label": "Access" });
			for (const value of Object.keys(ACCESS_NAMES) as KeyAccess[]) {
				el(accessSelect, "option", "", { value }, ACCESS_NAMES[value]);
			}

			// Lists
			const listsRow = el(form, "div", "cp-settings-field");
			el(listsRow, "span", "cp-settings-label", {}, "Lists");
			const listsWrap = el(listsRow, "span", "cp-settings-grow");
			const scopeSelect = el(listsWrap, "select", "dropdown", { "aria-label": "Lists" });
			el(scopeSelect, "option", "", { value: "all" }, "All lists");
			el(scopeSelect, "option", "", { value: "some" }, "Only the lists I choose");

			const pickBox = el(form, "div", "cp-settings-pick");
			pickBox.hidden = true;
			for (const list of sidebarLists) {
				const row = el(pickBox, "label", "cp-settings-pick-row");
				const box = el(row, "input", "", { type: "checkbox" });
				box.addEventListener("change", () => {
					if (box.checked) pickedIds.add(list.id);
					else pickedIds.delete(list.id);
					syncCreateState();
				});
				el(row, "span", "cp-settings-one-line", {}, list.name);
			}

			const writeNote = el(
				form,
				"div",
				"cp-settings-note",
				{},
				"This app can also add, change and delete what it sees. Deleted tasks go to Trash, and you can undo its changes.",
			);
			writeNote.hidden = true;

			el(
				form,
				"div",
				"cp-settings-note",
				{},
				"A cloud AI app sends the tasks it reads to its provider. Logwell never sends note text to an AI app.",
			);

			const foot = el(form, "div", "cp-settings-foot");
			const cancelBtn = el(foot, "button", "", { type: "button" }, "Cancel");
			cancelBtn.addEventListener("click", cancel);
			const createBtn = el(foot, "button", "mod-cta", { type: "submit" }, "Create");

			const canSubmit = (): boolean =>
				!submitting && nameInput.value.trim() !== "" && (scope === "all" || pickedIds.size > 0);

			const syncCreateState = (): void => {
				createBtn.disabled = !canSubmit();
			};

			appSelect.addEventListener("change", () => {
				selectedApp = appSelect.value as KeyApp;
				if (!typedName) {
					nameInput.value = APP_NAMES[selectedApp];
					syncCreateState();
				}
			});

			nameInput.addEventListener("input", () => {
				typedName = true;
				syncCreateState();
			});

			accessSelect.addEventListener("change", () => {
				access = accessSelect.value as KeyAccess;
				writeNote.hidden = access === "read";
			});

			scopeSelect.addEventListener("change", () => {
				scope = scopeSelect.value === "some" ? "some" : "all";
				pickBox.hidden = scope === "all";
				listsRow.classList.toggle("has-pick", scope === "some");
				syncCreateState();
			});

			const submit = async (): Promise<void> => {
				if (!canSubmit() || closed) return;
				submitting = true;
				syncCreateState();
				try {
					if (appStillOpen(deps, expectedDbId) === null) {
						cancel();
						return;
					}
					const lists: KeyLists =
						scope === "all" ? "all" : sidebarLists.filter((c) => pickedIds.has(c.id)).map((c) => c.id);
					const result = await deps.aiApps.keys.create(expectedDbId, {
						name: nameInput.value.trim(),
						app: selectedApp,
						access,
						lists,
					});
					// If the dialog was dismissed before hashing finished, revoke the unseen key and stay quiet.
					if (closed) {
						deps.aiApps.keys.revoke(expectedDbId, result.key.id);
						return;
					}
					// Re-check database identity after the async hash before presenting the key.
					if (appStillOpen(deps, expectedDbId) === null) {
						deps.aiApps.keys.revoke(expectedDbId, result.key.id);
						cancel();
						return;
					}
					done(result);
				} catch (err) {
					if (closed) return;
					submitting = false;
					syncCreateState();
					deps.error(err);
				}
			};

			form.addEventListener("submit", (evt) => {
				evt.preventDefault();
				void submit();
			});

			syncCreateState();
			return {
				focus: () => appSelect.focus(),
				onClose: () => {
					closed = true;
				},
			};
		},
	);

	if (created === null) return;
	deps.refresh();
	await openSetupDialog(deps, {
		key: created.key,
		secret: created.secret,
		replaced: false,
		expectedDbId,
	});
}

export interface SetupDialogParams {
	readonly key: AccessKey;
	readonly secret: string | null;
	readonly replaced: boolean;
	readonly expectedDbId: string;
}

/**
 * Opens the app-specific setup instructions modal. When `secret` is non-null, shows it once with
 * copy buttons and clears copy-button references when the modal closes.
 */
export async function openSetupDialog(deps: AiAppsDialogDeps, params: SetupDialogParams): Promise<void> {
	const port = deps.aiApps.config.load().port;
	const guide = buildAppSetup({
		app: params.key.app,
		port,
		secret: params.secret,
		replaced: params.replaced,
		version: deps.serverVersion,
	});

	let wantReplace = false;
	const clearSecrets: (() => void)[] = [];
	try {
		await openFormModal<void>(
			deps.app,
			guide.title,
			"cp-settings-dialog",
			deps.accentClass(),
			(content, done) => {
				let firstAction: HTMLElement | null = null;
				const registerFirst = (node: HTMLElement): void => {
					if (firstAction === null) firstAction = node;
				};

				if (params.secret !== null) {
					const note = el(content, "div", "cp-settings-note");
					el(note, "strong", "", {}, "The key is shown only now.");
					note.append(
						params.replaced
							? " The old key no longer works. Finish these steps before you close this window."
							: " Finish these steps before you close this window.",
					);
				} else {
					const note = el(content, "div", "cp-settings-note is-row");
					el(note, "span", "", {}, "Logwell cannot show the key again.");
					const replaceBtn = el(note, "button", "", { type: "button" }, "Make a new key");
					replaceBtn.addEventListener("click", () => {
						wantReplace = true;
						done();
					});
					registerFirst(replaceBtn);
				}

				const list = el(content, "ol", "cp-settings-steps");
				for (const step of guide.steps) {
					const li = el(list, "li");
					const main = el(li, "div");
					appendParts(main, step.text);
					if (step.code !== undefined) {
						const box = el(li, "div", "cp-settings-code");
						el(box, "pre", "", { tabindex: "0" }, step.code);
					}
					if (step.subtext !== undefined) {
						const sub = el(li, "div", "cp-settings-sub");
						appendParts(sub, step.subtext);
					}
					if (step.download !== undefined) {
						const dlUrl = step.download.url;
						const dlBtn = el(li, "button", "cp-settings-step-btn", { type: "button" }, step.download.label);
						dlBtn.addEventListener("click", () => deps.openUrl(dlUrl));
						registerFirst(dlBtn);
					}
					if (step.copyText !== undefined && step.copyLabel !== undefined) {
						let copyPayload: string | null = step.copyText;
						const copyBtn = el(li, "button", "mod-cta cp-settings-step-btn", { type: "button" }, step.copyLabel);
						copyBtn.addEventListener("click", () => {
							if (copyPayload === null) return;
							const clip = clipboardOf(content);
							if (clip === undefined || typeof clip.writeText !== "function") {
								deps.notify(COPY_FAILED_MESSAGE);
								return;
							}
							void clip.writeText(copyPayload).then(
								() => deps.notify("Copied."),
								() => deps.notify(COPY_FAILED_MESSAGE),
							);
						});
						registerFirst(copyBtn);
						clearSecrets.push(() => {
							copyPayload = null;
						});
					}
				}

				el(content, "p", "cp-settings-footer-note", {}, guide.footer);

				const foot = el(content, "div", "cp-settings-foot");
				const doneBtn = el(foot, "button", "", { type: "button" }, "Done");
				doneBtn.addEventListener("click", () => done());
				registerFirst(doneBtn);

				return { focus: () => (firstAction ?? doneBtn).focus() };
			},
		);
	} finally {
		for (const clear of clearSecrets) clear();
	}

	if (wantReplace) {
		await confirmReplaceKey(deps, params.key, params.expectedDbId);
	}
}

/** Confirms replacing an existing key's secret, then shows the setup modal with the new secret. */
async function confirmReplaceKey(deps: AiAppsDialogDeps, key: AccessKey, expectedDbId: string): Promise<void> {
	const confirmed = await choose<boolean>(
		deps.app,
		`Make a new key for “${key.name}”?`,
		`The old key stops working at once. The name, access and lists stay the same. Then you change the key in ${APP_NAMES[key.app]}.`,
		[{ label: "Make a new key", value: true, cta: true }],
		"Cancel",
		undefined,
		deps.accentClass(),
	);

	if (confirmed !== true) {
		// Re-open the setup screen on Cancel so the user returns to the instructions.
		if (openDbId(deps.currentApp()) === expectedDbId) {
			const stillThere = deps.aiApps.keys.list(expectedDbId).find((k) => k.id === key.id);
			if (stillThere !== undefined) {
				await openSetupDialog(deps, { key: stillThere, secret: null, replaced: false, expectedDbId });
			}
		}
		return;
	}

	if (appStillOpen(deps, expectedDbId) === null) return;

	try {
		const replaced = await deps.aiApps.keys.replaceSecret(expectedDbId, key.id);
		if (replaced === null) {
			deps.notify("This key no longer exists.");
			deps.refresh();
			return;
		}
		deps.refresh();
		await openSetupDialog(deps, {
			key: replaced.key,
			secret: replaced.secret,
			replaced: true,
			expectedDbId,
		});
	} catch (err) {
		deps.error(err);
	}
}

/** Confirms revoking an access key so it stops working immediately. */
export async function confirmRevokeKey(deps: AiAppsDialogDeps, key: AccessKey, expectedDbId: string): Promise<void> {
	const confirmed = await choose<boolean>(
		deps.app,
		`Revoke “${key.name}”?`,
		`${APP_NAMES[key.app]} can no longer use your tasks with this key. This cannot be undone, but you can make a new key at any time.`,
		[{ label: "Revoke", value: true, cta: true, warning: true }],
		"Cancel",
		undefined,
		deps.accentClass(),
	);

	if (confirmed !== true) return;

	if (appStillOpen(deps, expectedDbId) === null) return;

	try {
		const removed = deps.aiApps.keys.revoke(expectedDbId, key.id);
		if (!removed) {
			deps.notify("This key no longer exists.");
			deps.refresh();
			return;
		}
		deps.notify(`Revoked “${key.name}”.`);
		deps.refresh();
	} catch (err) {
		deps.error(err);
	}
}
