import { type App, SecretComponent, Setting } from "obsidian";
import { CALENDAR_NAME, CALENDAR_SERVICES, type CalendarConnection, calendarLabel, type PasswordGuide } from "../app/calendarConnection";
import type { FirstSyncCounts } from "../app/calendarSetup";
import type { CalDavCalendar } from "../app/ports";
import { plural, pluralWord } from "../domain/text";
import { goneText } from "./calendarNotices";
import { button, el } from "./dom";
import { openFormModal } from "./formModal";
import { choose } from "./modals";

// The dialogs of the calendar sync, in the look of the TickTick ones (`.checkpoint-tt-dialog`).

const SCOPE = "checkpoint-tt-dialog";
/** So many titles are named, then "and n more". */
const TITLES_SHOWN = 3;

/** Asks before the password goes over a connection that is not encrypted. */
export async function confirmUnencrypted(app: App, accent: string): Promise<boolean> {
	const message = "With http, your password and tasks are sent without encryption. That is usually fine for a server on this computer or your home network. For any other server, use an address that starts with https.";
	return (await choose(app, "This address uses http", message, [{ label: "Continue with http", value: true }], undefined, undefined, accent)) === true;
}

/** What connecting will do, with the number of tasks. */
export async function confirmConnect(app: App, { sent, undated, repeating }: FirstSyncCounts, accent: string): Promise<boolean> {
	const answer = await openFormModal<true>(app, "Connect to your calendar", SCOPE, accent, (content, done, cancel) => {
		el(content, "p", "", {}, `Logwell will make a new calendar named "${CALENDAR_NAME}" and use only that one. Your other calendars are never read or changed.`);
		const list = el(content, "ul");
		const first = el(list, "li");
		el(first, "b", "", {}, plural(sent, "task"));
		first.append(" will be sent");
		if (undated > 0) el(list, "li", "", {}, `${undated} ${undated === 1 ? "has no scheduled date and stays" : "have no scheduled date and stay"} in Logwell only`);
		if (repeating > 0) el(list, "li", "", {}, `${repeating} ${repeating === 1 ? "repeats and stays" : "repeat and stay"} in Logwell only`);
		el(content, "p", "cp-tt-lead", {}, "A backup of your tasks is taken first. Sync should be on for one computer only.");
		const actions = el(content, "div", "cp-dialog-actions");
		button(actions, "Cancel", false, cancel);
		const connect = button(actions, "Connect and send", true, () => done(true));
		return { focus: () => connect.focus() };
	});
	return answer === true;
}

/** For a server that makes no calendar: the user chooses one that is there. Null when dismissed. */
export function pickCalendar(app: App, calendars: readonly CalDavCalendar[], accent: string): Promise<CalDavCalendar | null> {
	return choose(
		app,
		"Choose a calendar",
		"Logwell cannot make a calendar on this server. Make an empty one for Logwell in your calendar app and choose it here. Your tasks are sent to it.",
		calendars.map((calendar) => ({ label: calendar.name, value: calendar, description: calendar.url })),
		undefined,
		undefined,
		accent,
	);
}

export async function confirmDisconnect(app: App, { name, service }: CalendarConnection, accent: string): Promise<boolean> {
	const message = `Syncing stops. Your tasks stay as they are, and the "${name}" calendar stays on the server. You can delete it in your calendar app.`;
	return (await choose(app, `Disconnect the ${calendarLabel(service)}?`, message, [{ label: "Disconnect", value: true, cta: true }], undefined, undefined, accent)) === true;
}

/** What to do for the tasks whose events are gone; null for later. */
export function reviewGone(app: App, service: string, titles: readonly string[], accent: string): Promise<"clear" | "putBack" | null> {
	return openFormModal<"clear" | "putBack">(app, goneText(titles.length, calendarLabel(service)), SCOPE, accent, (content, done, cancel) => {
		el(content, "p", "", {}, "They may have been deleted on purpose, or the server may have lost them.");
		const list = el(content, "ul");
		for (const title of titles.slice(0, TITLES_SHOWN)) el(list, "li", "", {}, title);
		if (titles.length > TITLES_SHOWN) el(list, "li", "", {}, `and ${titles.length - TITLES_SHOWN} more`);
		const actions = el(content, "div", "cp-dialog-actions");
		button(actions, "Decide later", false, cancel);
		button(actions, `Clear their scheduled ${pluralWord(titles.length, "date")}`, false, () => done("clear"));
		const back = button(actions, `Put the ${pluralWord(titles.length, "event")} back`, true, () => done("putBack"));
		return { focus: () => back.focus() };
	});
}

/** Draws the help under the password field, with a link to the steps where the service has them. */
export function describePassword(app: App, parent: HTMLElement, service: string, accent: string): void {
	const { name, passwordWarning, passwordText, guide } = CALENDAR_SERVICES[service]!;
	const help = el(parent, "span", "cp-settings-password-help");
	if (passwordWarning !== undefined) {
		el(help, "b", "cp-settings-error", {}, passwordWarning);
		help.append(" ");
	}
	help.append(`${passwordText} It is kept in Obsidian's secret storage, never in your vault.`);
	if (guide !== undefined) {
		help.append(" ");
		button(help, "Show me how", false, () => void showPasswordSteps(app, name, guide, accent)).classList.add("cp-link-button");
	}
}

function showPasswordSteps(app: App, name: string, { steps, note }: PasswordGuide, accent: string): Promise<null> {
	return openFormModal<never>(app, `Create an app password for ${name}`, SCOPE, accent, (content, _done, cancel) => {
		const list = el(content, "ol");
		for (const step of steps) el(list, "li", "", {}, step);
		if (note !== undefined) el(content, "p", "cp-tt-lead", {}, note);
		const actions = el(content, "div", "cp-dialog-actions");
		const close = button(actions, "Done", true, cancel);
		return { focus: () => close.focus() };
	});
}

/** Another secret for the password, or the same one after its text was changed. Null when dismissed. */
export function pickPassword(app: App, secretId: string, service: string, accent: string): Promise<string | null> {
	return openFormModal<string>(app, `Change password for the ${calendarLabel(service)}`, SCOPE, accent, (content, done, cancel) => {
		let chosen = secretId;
		const row = new Setting(content).setName("Password");
		describePassword(app, row.descEl, service, accent);
		row.addComponent((at) => new SecretComponent(app, at).setValue(chosen).onChange((value) => (chosen = value)));
		const actions = el(content, "div", "cp-dialog-actions");
		button(actions, "Cancel", false, cancel);
		const use = button(actions, "Use this password", true, () => done(chosen));
		return { focus: () => use.focus() };
	});
}
