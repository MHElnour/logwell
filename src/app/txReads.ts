import { DomainError } from "../domain/errors";
import { type OccurrenceContext, movesResolver } from "../domain/recurrence";
import { compareSortKeys } from "../domain/sortKey";
import type { ID, OccurrenceRecord, Task } from "../domain/types";
import type { Tx } from "./tx";

// Reads of a command's state that the task and repeat services share.

/** The task, or NotFound when it is gone. */
export function requireTask(tx: Tx, id: ID): Task {
	const t = tx.get("tasks", id);
	if (t === undefined) throw new DomainError("NotFound", "The task no longer exists.");
	return t;
}

/** The records of one task, sorted by date (not by resolution; every engine reader is order-free). */
export function recordsOfTask(tx: Tx, taskId: ID): OccurrenceRecord[] {
	const out: OccurrenceRecord[] = [];
	for (const r of tx.map("occurrenceRecords").values()) if (r.taskId === taskId) out.push(r);
	return out.sort((a, b) => compareSortKeys(a.occurrenceDate, b.occurrenceDate));
}

/**
 * The moved dates as the command sees them, also those it wrote itself, read anew on each call. A map the command writes
 * to is copied: an index kept for it (`indexOccurrenceRecords`) would miss the writes after it.
 */
export function movesIn(tx: Tx): OccurrenceContext["movesOf"] {
	return (taskId) => {
		const all = tx.map("occurrenceOverrides");
		const occurrenceOverrides = all === tx.base.occurrenceOverrides ? all : new Map([...all].filter(([, o]) => o.taskId === taskId));
		return movesResolver({ occurrenceOverrides })(taskId);
	};
}
