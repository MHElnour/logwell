import type { CalendarWaiting, CalendarWaitingPort } from "../app/ports";
import { type ID, isOneOf, isRecord } from "../domain/types";
import { LocalStorageByDb, type LocalStorageHost } from "./localJson";

// What this device alone keeps of the calendar sync, in the vault's local storage per database.

/** Whether this device syncs. `paused`: the user stopped the first sync, and nothing runs until "Continue". */
export type CalendarSwitch = "off" | "on" | "paused";

/** One value per connected calendar and database: `{ v: 1, calendars: { <connection id>: value } }`. */
class LocalStorageByCalendar {
	private readonly stored: LocalStorageByDb<{ v: 1; calendars: Record<ID, unknown> }>;

	/** `readSingle` reads what 0.8.0 stored, which had one calendar: of which connection it is, and its value. */
	constructor(
		app: LocalStorageHost,
		name: string,
		what: string,
		private readonly readSingle: (stored: Record<string, unknown>) => Record<ID, unknown>,
	) {
		this.stored = new LocalStorageByDb(app, name, what);
	}

	load(dbId: string): Record<ID, unknown> {
		const stored = this.stored.load(dbId);
		if (!isRecord(stored)) return {};
		return isRecord(stored.calendars) ? stored.calendars : this.readSingle(stored);
	}

	/** null removes the value, and the entry with the last one. */
	save(dbId: string, connection: ID, value: unknown): void {
		const { [connection]: _before, ...others } = this.load(dbId);
		const calendars = value === null ? others : { ...others, [connection]: value };
		this.stored.save(dbId, Object.keys(calendars).length === 0 ? null : { v: 1, calendars });
	}
}

/**
 * "Sync with the calendar on this device" (`logwell-calendar-device-<dbId>`), kept for the connection it was set for:
 * one made later on another device finds it off here, for only one device may sync. Off is no value, and so is all while
 * `dbId` is null.
 */
export class LocalStorageCalendarDevice {
	private readonly switches: LocalStorageByCalendar;

	constructor(
		app: LocalStorageHost,
		private readonly dbId: () => string | null,
	) {
		this.switches = new LocalStorageByCalendar(app, "logwell-calendar-device-", "calendar sync switch", ({ connection, state }) => ({ [String(connection)]: state }));
	}

	get(connection: ID): CalendarSwitch {
		const dbId = this.dbId();
		const state = dbId === null ? null : this.switches.load(dbId)[connection];
		return isOneOf(["on", "paused"] as const, state) ? state : "off";
	}

	set(connection: ID, state: CalendarSwitch): void {
		const dbId = this.dbId();
		if (dbId !== null) this.switches.save(dbId, connection, state === "off" ? null : state);
	}

	/** Turns it off for every connection but these. Whether it was on or paused for another one. */
	turnOffOthers(connections: readonly ID[]): boolean {
		const dbId = this.dbId();
		const others = dbId === null ? [] : Object.keys(this.switches.load(dbId)).filter((id) => !connections.includes(id));
		for (const id of others) this.set(id, "off");
		return others.length > 0;
	}
}

/** The tasks that wait for a choice about one calendar (`logwell-calendar-waiting-<dbId>`). */
export class LocalStorageCalendarWaiting implements CalendarWaitingPort {
	private readonly waiting: LocalStorageByCalendar;

	/** `first`: the first connection in the settings. What 0.8.0 stored is of that one. */
	constructor(
		app: LocalStorageHost,
		private readonly connection: ID,
		first: ID,
	) {
		this.waiting = new LocalStorageByCalendar(app, "logwell-calendar-waiting-", "tasks waiting for a choice about the calendar", (stored) => ({ [first]: stored }));
	}

	load(dbId: string): unknown {
		return this.waiting.load(dbId)[this.connection];
	}

	save(dbId: string, waiting: CalendarWaiting | null): void {
		this.waiting.save(dbId, this.connection, waiting);
	}
}
