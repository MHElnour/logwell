import { EventBus } from "../app/events";
import { type TickTickDevicePort, TickTickError, type TickTickSecretPort } from "../app/ports";
import type { AppEvents } from "../app/store";
import { failureReason, type PendingTrash, type SyncFailure, type SyncResult, SYNC_OWN_LABELS } from "../app/syncModel";
import { hasLinkedList, isListSynced } from "../app/syncMarks";
import type { Change } from "../app/tx";
import { SyncScheduler, type SyncSchedulerDeps, type SyncStatus } from "./syncScheduler";

// The TickTick sync on this device: when it is active, which edits it pushes, and what it tells. When it runs is in
// `SyncScheduler`. No request is made unless the device switch is on, a token is set and a list is linked.

export { PUSH_DELAY_MS, type SyncStatus } from "./syncScheduler";
/** The notice for HTTP 429. */
export const RATE_LIMITED_TEXT = "TickTick: too many requests. Sync will try again at the next pull.";

export interface TickTickSchedulerDeps extends SyncSchedulerDeps<SyncResult> {
	sync: { sync(): Promise<SyncResult> };
	device: Pick<TickTickDevicePort, "isEnabled">;
	secret: TickTickSecretPort;
}

interface SchedulerEvents {
	/** Tasks missing from TickTick that wait for Move to trash or Keep, from the latest sync. */
	confirmations: readonly PendingTrash[];
	/** A sync ended: `status()` has changed. */
	status: SyncStatus;
}

/** The notice text of one failure: the list and the reason. */
export function failureText(f: SyncFailure): string {
	if (f.kind === "rate-limited") return RATE_LIMITED_TEXT;
	if (f.listName === null || f.message.includes(`"${f.listName}"`)) return f.message;
	return `TickTick sync stopped in "${f.listName}": ${failureReason(f.message)}`;
}

export class TickTickScheduler extends SyncScheduler<SyncResult> {
	readonly events = new EventBus<SchedulerEvents>();
	protected readonly syncedText = "TickTick: synced.";
	private pending: readonly PendingTrash[] = [];
	/** Warnings already shown in this session: each distinct one once, not on every sync. */
	private readonly warned = new Set<string>();

	constructor(protected override readonly deps: TickTickSchedulerDeps) {
		super(deps);
	}

	protected runSync(): Promise<SyncResult> {
		return this.deps.sync.sync();
	}

	/** The device switch is on, a token is set and at least one list is linked. */
	protected isSetUp(): boolean {
		const { store, device, secret } = this.deps;
		return device.isEnabled() && secret.get() !== null && hasLinkedList(store.state);
	}

	protected failureText(failure: SyncFailure): string {
		return failureText(failure);
	}

	/** A TickTick error reads like a reported failure. */
	protected override thrownText(err: unknown): string | null {
		return err instanceof TickTickError ? failureText({ listId: null, listName: null, kind: err.kind, message: err.message, retryAfterSec: err.retryAfterSec }) : null;
	}

	/** A problem that did not stop a sync (TickTick's tags could not be read) is told once per session. */
	private warn(r: SyncResult): void {
		for (const w of r.warnings) {
			if (this.warned.has(w)) continue;
			this.warned.add(w);
			this.deps.notify(w);
		}
	}

	/** A sync that did not run here (the first sync of a list, from its dialog) counts as this device's latest sync. */
	recordSync(result: SyncResult): void {
		if (this.disposed) return;
		this.recordStatus(result, this.deps.now());
		this.warn(result);
	}

	/** The tasks missing from TickTick that wait for confirmation, from the latest sync. */
	pendingConfirmations(): readonly PendingTrash[] {
		return this.pending;
	}

	/**
	 * A description note the sync keeps in step was edited (the session asks the sync engine which notes):
	 * pushed like a task edit, 5 s after the last one.
	 */
	noteEdited(): void {
		this.edited();
	}

	/** Whether a command that is not the sync's own touched a linked list. */
	protected matters(e: AppEvents["changed"]): boolean {
		return !SYNC_OWN_LABELS.has(e.label) && this.touchesSync(e.changes);
	}

	/** Whether a command touched a linked list: its tasks, sections or links. A reload or replacement may have. */
	private touchesSync(changes: readonly Change[] | undefined): boolean {
		if (changes === undefined) return true;
		const links = this.deps.store.state.syncLinks;
		const linked = (listId: unknown): boolean => typeof listId === "string" && isListSynced(links, listId);
		for (const ch of changes) {
			if (ch.c === "syncLinks") return true;
			if (ch.c === "categories" && linked(ch.id)) return true;
			if (ch.c !== "tasks" && ch.c !== "sections") continue;
			const before = ch.before as { categoryId: string } | undefined;
			const after = ch.after as { categoryId: string } | undefined;
			if (linked(before?.categoryId) || linked(after?.categoryId)) return true;
		}
		return false;
	}

	protected override report(r: SyncResult, manual: boolean): void {
		// A sync that stopped before the pull found nothing to confirm; the earlier list stays.
		if (r.ok || r.needsConfirmation.length > 0) {
			this.pending = r.needsConfirmation;
			this.events.emit("confirmations", this.pending);
		}
		this.warn(r);
		super.report(r, manual);
	}
}
