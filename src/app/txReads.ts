import { DomainError } from "../domain/errors";
import type { ID, Task } from "../domain/types";
import type { Tx } from "./tx";

// Reads of a command's state that the task and repeat services share.

/** The task, or NotFound when it is gone. */
export function requireTask(tx: Tx, id: ID): Task {
	const t = tx.get("tasks", id);
	if (t === undefined) throw new DomainError("NotFound", "The task no longer exists.");
	return t;
}
