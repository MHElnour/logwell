import { type ID, type SyncLink, syncLinkId } from "../domain/types";
import type { Tx } from "./tx";

// The hold TickTick sync has on a task's description note: it writes only a note it created, until the user links or
// unlinks one, or the task starts to repeat.

/** `link` once TickTick sync lets go of the task's note (`noteBySync` false) and makes no new one (`noteBase` stays, emptied, as the mark). */
export function withoutSyncNote(link: SyncLink): SyncLink {
	const { noteItems: _items, ...rest } = link;
	return { ...rest, noteBySync: false, noteBase: "" };
}

/**
 * The user linked another note, or unlinked the one TickTick sync created. The sync stops writing that note and makes no
 * new one (`withoutSyncNote`). In the same command, so an Undo restores both.
 */
export function detachSyncNote(tx: Tx, taskId: ID): void {
	putSyncNote(tx, taskId, withoutSyncNote);
}

/** Rewrites the note fields of a link that still says the sync owns the task's note. */
export function putSyncNote(tx: Tx, taskId: ID, next: (link: SyncLink) => SyncLink): void {
	const link = tx.get("syncLinks", syncLinkId("task", taskId));
	if (link === undefined || !link.noteBySync) return;
	tx.put("syncLinks", { ...next(link), modifiedAt: tx.now });
}
