import type { TickTickDevicePort, TickTickPending, TickTickPendingPort } from "../app/ports";
import { LocalStorageByDb, type LocalStorageHost } from "./localJson";

// What this device alone keeps of the TickTick sync, in the vault's local storage per database.

/**
 * "Sync with TickTick on this device" in the vault's local storage, per database
 * (`logwell-ticktick-device-<dbId>`). Only `true` reads as on; anything else is off and left alone. Turning
 * it off removes the entry. `dbId` is null while no real database is open: then it reads off and
 * `setEnabled` does nothing.
 */
export class LocalStorageTickTickDevice implements TickTickDevicePort {
	constructor(
		private readonly app: LocalStorageHost,
		private readonly dbId: () => string | null,
	) {}

	private key(): string | null {
		const id = this.dbId();
		return id === null ? null : `logwell-ticktick-device-${id}`;
	}

	isEnabled(): boolean {
		const key = this.key();
		return key !== null && this.app.loadLocalStorage(key) === true;
	}

	setEnabled(on: boolean): void {
		const key = this.key();
		if (key === null) return;
		this.app.saveLocalStorage(key, on ? true : null);
	}
}

/**
 * The tasks the sync created in TickTick and has not linked yet, in the vault's local storage per database
 * (`logwell-ticktick-pending-<dbId>`), so a restart neither sends them again nor imports their copies. An unreadable
 * value or another version is ignored with a warning and never deleted here; the next save overwrites it.
 */
export class LocalStorageTickTickPending extends LocalStorageByDb<TickTickPending> implements TickTickPendingPort {
	constructor(app: LocalStorageHost) {
		super(app, "logwell-ticktick-pending-", "TickTick tasks waiting to be linked");
	}
}
