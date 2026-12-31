import type { CalendarWaiting, CalendarWaitingPort } from "../app/ports";
import { type ID, isOneOf, isRecord } from "../domain/types";
import { LocalStorageByDb, type LocalStorageHost } from "./localJson";

// What this device alone keeps of the calendar sync, in the vault's local storage per database.

/** Whether this device syncs. `paused`: the user stopped the first sync, and nothing runs until "Continue". */
export type CalendarSwitch = "off" | "on" | "paused";

/**
 * "Sync with the calendar on this device" (`logwell-calendar-device-<dbId>`), kept with the connection it was set for:
 * one made later on another device finds it off here, for only one device may sync. Off is no entry, and so is all while
 * `dbId` or `connection` is null.
 */
export class LocalStorageCalendarDevice {
	private readonly switches: LocalStorageByDb<{ v: 1; connection: ID | null; state: CalendarSwitch }>;

	constructor(
		app: LocalStorageHost,
		private readonly dbId: () => string | null,
		private readonly connection: () => ID | null,
	) {
		this.switches = new LocalStorageByDb(app, "logwell-calendar-device-", "calendar sync switch");
	}

	get(): CalendarSwitch {
		const stored = this.stored();
		return stored?.connection === this.connection() && isOneOf(["on", "paused"] as const, stored?.state) ? stored.state : "off";
	}

	/** Whether it was on or paused for a connection, be it one that is gone. */
	isKept(): boolean {
		return this.stored() !== null;
	}

	set(state: CalendarSwitch): void {
		const dbId = this.dbId();
		if (dbId !== null) this.switches.save(dbId, state === "off" ? null : { v: 1, connection: this.connection(), state });
	}

	private stored(): Record<string, unknown> | null {
		const dbId = this.dbId();
		const stored = dbId === null ? null : this.switches.load(dbId);
		return isRecord(stored) ? stored : null;
	}
}

/** The tasks that wait for a choice (`logwell-calendar-waiting-<dbId>`). */
export class LocalStorageCalendarWaiting extends LocalStorageByDb<CalendarWaiting> implements CalendarWaitingPort {
	constructor(app: LocalStorageHost) {
		super(app, "logwell-calendar-waiting-", "tasks waiting for a choice about the calendar");
	}
}
