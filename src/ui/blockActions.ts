import type { Task } from "../domain/types";
import { plural } from "../domain/text";
import type { UiHost } from "./host";
import { completeOrReopen } from "./actions";
import { attempt } from "./writeNotice";

// What the checkbox of a dashboard block row does. The block sits in a note, often with the app closed,
// so unlike the app's own list it says what it did and offers Undo.

/**
 * Completes `task` through the task service and offers Undo under the label of that write. A task with
 * open subtasks asks first, as in the app. A repeating task completes the date it is on (its own notice).
 * A row still held after it was completed reopens. Errors go to the host.
 */
export async function completeBlockTask(host: UiHost, task: Task): Promise<void> {
	await attempt(host, async () => {
		const done = await completeOrReopen(host, task);
		if (done === null) return;
		const { result, mark } = done;
		if (result.kind !== "done" || result.completed === 0) return;
		const subs = result.completed - 1;
		host.notifyUndo(`Completed "${task.title}"${subs > 0 ? ` and ${plural(subs, "subtask")}` : ""}.`, result.label, mark);
	});
}
