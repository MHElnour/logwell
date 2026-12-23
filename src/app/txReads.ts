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

/** The moved dates as the command sees them, read anew on each call: the saved ones, with what it wrote itself on top. */
export function movesIn(tx: Tx): OccurrenceContext["movesOf"] {
	const saved = movesResolver(tx.base);
	return (taskId) => {
		const moves = new Map(saved(taskId));
		for (const { before, after } of tx.changesIn("occurrenceOverrides")) {
			const own = after ?? before;
			if (own?.taskId !== taskId) continue;
			if (after?.movedTo === undefined) moves.delete(own.occurrenceDate);
			else moves.set(own.occurrenceDate, after.movedTo);
		}
		return moves;
	};
}
