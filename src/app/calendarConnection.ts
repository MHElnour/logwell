import { serverAddress } from "../domain/caldav/address";
import { type ID, isRecord } from "../domain/types";

// Which calendars the tasks sync with, as the settings keep them, and the services the settings offer.

/** A secret id as Obsidian allows it: lowercase letters, digits and single dashes. "" means none chosen. */
export function isSecretId(id: unknown): id is string {
	return typeof id === "string" && /^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/u.test(id);
}

/** How to get an app password from a service, step by step. */
export interface PasswordGuide {
	steps: readonly string[];
	note?: string;
}

interface CalendarService {
	name: string;
	/** What a sentence calls it, where `name` does not read well there. */
	shortName?: string;
	/** The address of its server; null when the user types one. */
	address: string | null;
	/** An example for the address field. */
	example: string;
	userText: string;
	/** What not to give as the password, said before `passwordText`. */
	passwordWarning?: string;
	passwordText: string;
	guide?: PasswordGuide;
}

const OWN_SERVER = { address: null, userText: "" };
const PASTE_STEP = 'Back here, press the button next to "Password", add a secret with a name such as logwell-calendar, and paste the password as its value.';

/** All that Logwell knows of one service. A connection to a service that is not here reads as none. */
export const CALENDAR_SERVICES: Readonly<Record<string, CalendarService>> = {
	icloud: {
		name: "iCloud",
		address: "https://caldav.icloud.com/",
		example: "",
		userText: "The email address of your Apple account.",
		passwordWarning: "Do not use your Apple account password.",
		passwordText: "Create an app-specific password and add it here.",
		guide: {
			steps: [
				"Sign in at account.apple.com.",
				'In "Sign-In and Security", select "App-Specific Passwords".',
				'Select "Generate an app-specific password" and name it Logwell.',
				"Copy the password that Apple shows.",
				PASTE_STEP,
			],
			note: "Your Apple account needs two-factor authentication for this. When you change your Apple account password, you need a new app password.",
		},
	},
	nextcloud: {
		name: "Nextcloud",
		example: "https://cloud.example.com",
		...OWN_SERVER,
		passwordText: "An app password is best, and needed if you use two-factor sign-in.",
		guide: {
			steps: [
				"Sign in to your Nextcloud in the browser and open your personal settings.",
				'Select "Security".',
				"At the end of the list of devices, create a new app password and name it Logwell.",
				"Copy it at once. Nextcloud shows it only once.",
				PASTE_STEP,
			],
		},
	},
	other: {
		name: "Other (CalDAV)",
		shortName: "CalDAV",
		example: "https://calendar.example.com",
		...OWN_SERVER,
		passwordText: "If your service offers app passwords, create one for Logwell.",
	},
};

/** How a notice or a dialog tells one connected calendar from another: by its service, as all can have one name. */
export function calendarLabel(service: string): string {
	const { name, shortName = name } = CALENDAR_SERVICES[service]!;
	return `${shortName} calendar`;
}

/** The calendar Logwell makes on the server. */
export const CALENDAR_NAME = "Logwell";

/** A connected calendar. The password is in Obsidian's secret storage. */
export interface CalendarConnection {
	/** Random. The calendar links in the database name the connection by it. */
	id: ID;
	/** A key of `CALENDAR_SERVICES`. */
	service: string;
	/** The address the user gave, and that of the calendar found or made there. */
	server: string;
	calendar: string;
	/** What the calendar is called on the server. */
	name: string;
	userName: string;
	/** The id of the secret that holds the password; "" = none. */
	secretId: string;
}

/** A stored connection; null when it is none or damaged. Its secret is none when the id cannot be one. */
export function readConnection(raw: unknown): CalendarConnection | null {
	if (!isRecord(raw)) return null;
	const { id, service, server, calendar, name, userName } = raw;
	const texts = [id, service, server, calendar, name, userName];
	if (!texts.every((text): text is string => typeof text === "string" && text !== "")) return null;
	const connection = { id, service, server, calendar, name, userName, secretId: isSecretId(raw.secretId) ? raw.secretId : "" } as CalendarConnection;
	const isUsable = Object.keys(CALENDAR_SERVICES).includes(connection.service) && [connection.server, connection.calendar].every((address) => serverAddress(address)?.url === address);
	return isUsable ? connection : null;
}
