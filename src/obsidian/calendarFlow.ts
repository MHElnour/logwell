import { CALENDAR_NAME, CALENDAR_SERVICES, type CalendarConnection } from "../app/calendarConnection";
import type { FirstSyncCounts } from "../app/calendarSetup";
import { type CalDavApi, type CalDavCalendar, CalDavError, type CalDavErrorKind } from "../app/ports";
import { serverAddress } from "../domain/caldav/address";
import type { IdGenerator } from "../domain/ports";

// From the filled in form to a calendar on the server. No Obsidian import: the dialogs and the server are passed in, so
// each step is tested with scripted answers. Nothing is stored here; the caller does it with the connection it gets.

/** What the user fills in. */
export interface CalendarLoginForm {
	service: string;
	address: string;
	userName: string;
	/** The name of the secret that holds the password. */
	secretId: string;
}

/** The form before anything is filled in. */
export const NEW_CALENDAR_LOGIN: Readonly<CalendarLoginForm> = { service: "nextcloud", address: "", userName: "", secretId: "" };

export interface ConnectDeps {
	api: Pick<CalDavApi, "findHome" | "listCalendars" | "createCalendar">;
	counts(): FirstSyncCounts;
	confirmUnencrypted(): Promise<boolean>;
	preview(counts: FirstSyncCounts): Promise<boolean>;
	/** For a server that makes no calendar. */
	pick: (calendars: readonly CalDavCalendar[]) => Promise<CalDavCalendar | null>;
	/** Throws when the database was closed or cannot be written. */
	assertWritable: () => void;
	ids: IdGenerator;
	notify: (message: string) => void;
}

const NO_SERVICE_TEXT = "No calendar service was found at this address. Copy the address from your calendar service's settings.";
const PROBLEM_TEXTS: Record<CalDavErrorKind, string> = {
	address: "This address cannot be used. Use one that starts with https://. One with http:// works only for this computer or your home network.",
	"no-password": "The secret you chose is empty. Choose one that holds your password.",
	unauthorized: "The server refused the user name or password. Check both. Some services need an app password.",
	network: "The server could not be reached. Check the address and your connection.",
	"rate-limited": "The server asks to wait. Try again in a few minutes.",
	server: "The server has a problem. Try again later.",
	"not-found": NO_SERVICE_TEXT,
	"bad-response": NO_SERVICE_TEXT,
	changed: "The server refused to make the calendar.",
	refused: "The server refused access to your calendars.",
};
export const NO_CALENDAR_TEXT = "Logwell cannot make a calendar on this server and found none that it can use. Make an empty one in your calendar app, then connect again.";

/** Null when the user cancelled or it failed, which was told then. Until the preview is confirmed nothing is changed on the server. */
export async function connectFlow(deps: ConnectDeps, form: CalendarLoginForm): Promise<CalendarConnection | null> {
	const address = serverAddress(CALENDAR_SERVICES[form.service]?.address ?? form.address);
	if (address === null) {
		deps.notify(PROBLEM_TEXTS.address);
		return null;
	}
	deps.assertWritable();
	if (!address.encrypted && !(await deps.confirmUnencrypted())) return null;
	try {
		const home = await deps.api.findHome(address.url);
		if (!(await deps.preview(deps.counts()))) return null;
		// The dialogs were open for a while.
		deps.assertWritable();
		const calendar = await makeCalendar(deps, home);
		if (calendar === null) return null;
		deps.assertWritable();
		return { id: deps.ids(), service: form.service, server: address.url, calendar: calendar.url, name: calendar.name, userName: form.userName, secretId: form.secretId };
	} catch (err) {
		if (!(err instanceof CalDavError)) throw err;
		deps.notify(PROBLEM_TEXTS[err.kind]);
		return null;
	}
}

/** A new calendar at a random address, or one the user chooses when the server makes none. */
async function makeCalendar({ api, ids, pick, notify }: ConnectDeps, home: string): Promise<CalDavCalendar | null> {
	try {
		return await api.createCalendar(home, ids(), CALENDAR_NAME);
	} catch (err) {
		if (!(err instanceof CalDavError && (err.kind === "refused" || err.status === 501))) throw err;
	}
	const calendars = await api.listCalendars(home);
	if (calendars.length > 0) return pick(calendars);
	notify(NO_CALENDAR_TEXT);
	return null;
}
