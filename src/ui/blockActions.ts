import { isActiveSeries } from "../domain/tasks";
import type { DateSpec, Task } from "../domain/types";
import { plural } from "../domain/text";
import type { UiHost } from "./host";
import { completeAsking } from "./actions";
import { completeOccurrence } from "./repeatActions";

// What the checkbox of a dashboard block row does. The block sits in a note, often with the app closed,
// so unlike the app's own list it says what it did and offers Undo.

/**
 * Completes `task` through the task service and offers Undo under the label of that write. A task with
 * open subtasks asks first, as in the app. A repeating task completes the occurrence `shown` (its own notice);
 * one whose repeat has ended completes as a plain task.
 * A row still held after it was completed reopens. Errors go to the host.
 */
export async function completeBlockTask(host: UiHost, task: Task, shown: DateSpec | null = null): Promise<void> {
	const { tasks } = host.app;
	try {
		if (task.status === "completed") {
			await tasks.reopen(task.id);
			return;
		}
		if (isActiveSeries(task)) {
			await completeOccurrence(host, task, shown);
			return;
		}
		const done = await completeAsking(host, task);
		if (done === null) return;
		const { result, mark } = done;
		if (result.kind !== "done" || result.completed === 0) return;
		const subs = result.completed - 1;
		host.notifyUndo(`Completed "${task.title}"${subs > 0 ? ` and ${plural(subs, "subtask")}` : ""}.`, result.label, mark);
	} catch (err) {
		host.error(err);
	}
}
