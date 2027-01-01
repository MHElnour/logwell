import { isPinned, PIN_LIMIT_TEXT, withoutPin, withPin } from "../app/pins";
import { type CompleteResult, DELETE_TASK_LABEL, DST_WARNING_TEXT, DUPLICATE_TASK_LABEL, EDIT_TASK_LABEL, MOVE_TASK_LABEL, type TaskPatch } from "../app/TaskService";
import { nowInstant } from "../domain/ports";
import { addDays } from "../domain/time";
import { plural } from "../domain/text";
import { quadrantOf } from "../domain/queries";
import { isRepeatingTask } from "../domain/repeatMoves";
import { type ID, PRIORITIES, type Priority, type Task } from "../domain/types";
import { PRIORITY_NAME } from "./format";
import { ICON, categoryText } from "./icons";
import { QUADRANT_LIST } from "./matrix/quadrants";
import type { MenuItemSpec, MenuSpec, UiHost } from "./host";
import {
	completeOccurrence,
	notifyMoved,
	requestRepeatEdit,
	resolveMove,
	skipOccurrence,
	stopRepeating,
} from "./repeatActions";
import { moveToDate } from "../domain/calendar";
import { attempt } from "./writeNotice";

// Task actions shared by list rows and the details pane.

/**
 * Completes a task; with open subtasks it asks first ("Complete all (N)" or Cancel) and then completes them
 * too. The result of the last write and the undo mark taken right before it (for its notice), or null when the
 * user cancelled. Errors are the caller's.
 */
async function completeAsking(host: UiHost, task: Task): Promise<{ result: CompleteResult; mark: number } | null> {
	const { tasks, store } = host.app;
	let mark = store.undoMark();
	let result = await tasks.complete(task.id);
	if (result.kind === "needs-confirmation") {
		const n = result.openSubtasks;
		const ok = await host.choose("Complete task", `"${task.title}" has ${plural(n, "open subtask")}.`, [{ label: `Complete all (${n})`, value: true, cta: true }]);
		if (ok !== true) return null;
		mark = store.undoMark();
		result = await tasks.complete(task.id, { includeSubtasks: true });
	}
	return { result, mark };
}

/**
 * Complete or reopen, with the prompt for open subtasks: "Complete all (N)" or Cancel. `task` is the record the row drew,
 * which says which date of a repeating task is meant. What completing a task gave (`completeAsking`); null when it was
 * reopened, completed a date of its repeat or was cancelled. Errors are the caller's.
 */
export async function completeOrReopen(host: UiHost, task: Task): ReturnType<typeof completeAsking> {
	if (task.status === "completed") {
		await host.app.tasks.reopen(task.id);
		return null;
	}
	// A repeating task completes the date it is on and stays; its subtasks come back unchecked, so there is nothing to
	// confirm. The notice (Undo, "Complete occurrence") says what was done.
	if (isRepeatingTask(task)) {
		await completeOccurrence(host, task);
		return null;
	}
	return completeAsking(host, task);
}

/** `completeOrReopen` with no notice of its own; errors go to the host. */
export async function toggleComplete(host: UiHost, task: Task): Promise<void> {
	await attempt(host, () => completeOrReopen(host, task));
}

/** Pins the task to the panel, or says that it is full; errors go to the host. */
export async function pinTask(host: UiHost, task: Task): Promise<void> {
	const pins = withPin(host.settings().pinnedTasks, host.app.store.state.tasks, task.id, nowInstant(host.app.clock));
	if (pins === null) {
		host.notify(PIN_LIMIT_TEXT);
		return;
	}
	await attempt(host, () => host.savePins(pins));
}

export async function unpinTask(host: UiHost, task: Task): Promise<void> {
	const pins = withoutPin(host.settings().pinnedTasks, host.app.store.state.tasks, task.id);
	await attempt(host, () => host.savePins(pins));
}

/** Starts a focus timer on the task; errors go to the host. */
export function startFocus(host: UiHost, task: Task): void {
	void host.startFocus(task.id).catch((err: unknown) => host.error(err));
}

/** Disclosed parent deletion, then an Undo notice. */
export async function deleteTask(host: UiHost, task: Task): Promise<boolean> {
	const subs = host.app.tasks.subtaskCount(task.id);
	if (subs > 0) {
		const ok = await host.choose(
			"Delete task",
			`Move "${task.title}" to Trash? This also moves ${plural(subs, "subtask")} to Trash.`,
			[{ label: "Move to trash", value: true, warning: true }],
		);
		if (ok !== true) return false;
	}
	return attempt(host, async () => {
		const mark = host.app.store.undoMark();
		await host.app.tasks.delete(task.id);
		host.notifyUndo(`Moved "${task.title}" to Trash.`, DELETE_TASK_LABEL, mark);
		return true;
	}, false);
}

/** What became of a write: "same" when nothing changed (so there is no undo entry), "cancelled" when the user or a refused move stopped it. */
type WriteOutcome = "changed" | "same" | "cancelled" | "failed";

/**
 * The one write of a task's fields: one TaskService.update, or with `order` (its siblings after a drop) one `place`. A new
 * date for a repeating task is settled first (`resolveMove`), which can ask, and stops the whole write when it is not
 * taken. A change shows one Undo notice, bound to the write's own label:
 * that of a moved date, else `message`, else none.
 */
export async function writeTask(
	host: UiHost,
	task: Pick<Task, "id" | "title">,
	patch: TaskPatch,
	o: { order?: ID[]; message?: string } = {},
): Promise<WriteOutcome> {
	const { store, tasks } = host.app;
	const write = async (): Promise<WriteOutcome> => {
		let change: TaskPatch | null = patch;
		let order = o.order;
		if ((patch.scheduled ?? null) !== null) {
			change = await resolveMove(host, task.id, patch);
			if (change === null) return "cancelled";
			// A sibling can be gone by the time a question is answered.
			order = order?.filter((id) => id === task.id || store.state.tasks.has(id));
		}
		if (order === undefined && Object.keys(change).length === 0) return "same";
		const mark = store.undoMark();
		const result = await (order === undefined ? tasks.update(task.id, change) : tasks.place(task.id, order, change));
		for (const w of result.warnings) host.notify(DST_WARNING_TEXT[w]);
		if (result.changed === false) return "same";
		const label = order === undefined ? EDIT_TASK_LABEL : MOVE_TASK_LABEL;
		if (!notifyMoved(host, change, result, label, mark) && o.message !== undefined) host.notifyUndo(o.message, label, mark);
		return "changed";
	};
	return attempt(host, write, "failed" as const);
}

/** `writeTask`, resolving whether the task now has the values of `patch`: a field that hears false shows the stored ones again. */
export async function updateTask(host: UiHost, task: Task, patch: TaskPatch): Promise<boolean> {
	const outcome = await writeTask(host, task, patch);
	return outcome === "changed" || outcome === "same";
}

/** The pending second menu of a row, if any: one at a time, and cancellable when the app goes away. */
let rowSubmenuTimer: number | null = null;

/** Clears a pending second menu (the app root calls it on unmount). */
export function cancelRowSubmenu(): void {
	if (rowSubmenuTimer === null) return;
	window.clearTimeout(rowSubmenuTimer);
	rowSubmenuTimer = null;
}

/**
 * A second menu for a choice of the row menu. A native menu closes on a pick, so this one is shown on the next tick,
 * under `anchor` (the row or card the first menu came from), with the items of that moment. It is not shown when the
 * anchor has left the document by then.
 */
function showRowSubmenu(host: UiHost, anchor: HTMLElement, items: () => MenuSpec): void {
	cancelRowSubmenu();
	rowSubmenuTimer = window.setTimeout(() => {
		rowSubmenuTimer = null;
		if (!anchor.isConnected) return;
		const at = anchor.getBoundingClientRect();
		host.showMenu({ x: at.left + 24, y: at.bottom }, items());
	}, 0);
}

/** "Move to section…" opens a second menu: "No section" and the list's sections, the current one checked. */
export function moveToSection(host: UiHost, task: Task, anchor: HTMLElement): void {
	showRowSubmenu(host, anchor, () => {
		const current = host.app.store.state.tasks.get(task.id) ?? task;
		return [
			{ title: "No section", checked: current.sectionId === null, run: () => void updateTask(host, current, { sectionId: null }) },
			...host.app.sections.inList(current.categoryId).map((section) => ({
				title: section.name,
				checked: current.sectionId === section.id,
				run: () => void updateTask(host, current, { sectionId: section.id }),
			})),
		];
	});
}

/** "Move to list…" opens a second menu: the lists in sidebar order, the task's own checked. A subtask gets a notice. */
export function moveToCategory(host: UiHost, task: Task, anchor: HTMLElement): void {
	if (task.parentId !== null) {
		host.notify("A subtask always stays in its parent's list.");
		return;
	}
	showRowSubmenu(host, anchor, () => {
		const current = host.app.store.state.tasks.get(task.id) ?? task;
		return host.app.categories.list().map((list) => ({
			title: categoryText(list),
			checked: current.categoryId === list.id,
			run: () => void updateTask(host, current, { categoryId: list.id }),
		}));
	});
}

export async function duplicateTask(host: UiHost, task: Task): Promise<Task | null> {
	return attempt(host, async () => {
		const mark = host.app.store.undoMark();
		const copy = await host.app.tasks.duplicate(task.id);
		host.notifyUndo(`Duplicated "${task.title}".`, DUPLICATE_TASK_LABEL, mark);
		return copy;
	}, null);
}

/** Changes only the priority. */
export async function setPriority(host: UiHost, task: Task, priority: Priority): Promise<void> {
	await attempt(host, () => host.app.tasks.setPriority(task.id, priority));
}

/** One menu item per priority, the current one checked. `title` names an item. */
export function priorityItems(host: UiHost, task: Task, title: (p: Priority) => string): MenuItemSpec[] {
	return PRIORITIES.map((p) => ({
		title: title(p),
		icon: ICON.flag,
		checked: task.priority === p,
		run: () => void setPriority(host, task, p),
	}));
}

/** The row context menu. `onOpen` returns its promise when opening takes a moment, as from outside the app page. */
export function taskMenu(host: UiHost, task: Task, today: string, onOpen: () => void | Promise<void>, anchor: HTMLElement): MenuSpec {
	const repeating = isRepeatingTask(task);
	// "Schedule for …" moves the date a repeating task is on, keeping its time and zone.
	const date = (d: string | null) => () =>
		void updateTask(host, task, {
			scheduled: d === null ? null : isRepeatingTask(task) ? moveToDate(task.scheduled, d, host.app.queryContext().zone) : { kind: "date", date: d },
		});
	const quadrant = quadrantOf(task);
	return [
		{ title: "Open details", icon: "panel-right", run: () => void onOpen() },
		{
			title: task.status === "open" ? "Complete" : "Reopen",
			icon: task.status === "open" ? "check" : "rotate-ccw",
			run: () => void toggleComplete(host, task),
		},
		// The three repeat actions follow Complete. Edit repeat… opens the details pane on the
		// task and its picker, so the editor is the one that holds the rule, the end and the Undo notice.
		...(isRepeatingTask(task)
			? [
					{ title: "Skip this occurrence", icon: "skip-forward", run: () => void skipOccurrence(host, task) },
					{
						title: "Edit repeat…",
						icon: ICON.repeat,
						run: () => {
							const opened = onOpen();
							// Asked once the task is shown: a pane still in front would take the request first.
							if (opened instanceof Promise) void opened.then(() => requestRepeatEdit(task.id));
							else requestRepeatEdit(task.id);
						},
					},
					{ title: "Stop repeating", icon: "ban", run: () => void stopRepeating(host, task) },
				]
			: []),
		{ title: "Start focus", icon: ICON.railFocus, run: () => startFocus(host, task) },
		...(task.status === "open"
			? [
					isPinned(host.settings().pinnedTasks, task.id)
						? { title: "Unpin", icon: ICON.unpin, run: () => void unpinTask(host, task) }
						: { title: "Pin", icon: ICON.pin, run: () => void pinTask(host, task) },
				]
			: []),
		"separator",
		{ title: "Schedule for today", icon: "calendar-check", run: date(today) },
		{ title: "Schedule for tomorrow", icon: "calendar-plus", run: date(addDays(today, 1)) },
		{ title: "Schedule for next week", icon: "calendar-range", run: date(addDays(today, 7)) },
		// A repeating task keeps a date: the repeat is changed in the Repeat row.
		{
			title: repeating ? "Clear schedule (change the repeat instead)" : "Clear schedule",
			icon: "calendar-x",
			disabled: repeating || task.scheduled === null,
			run: date(null),
		},
		"separator",
		...priorityItems(host, task, (p) => `Priority: ${PRIORITY_NAME[p]}`),
		"separator",
		{ title: "Move to list…", icon: "folder-input", disabled: task.parentId !== null, run: () => moveToCategory(host, task, anchor) },
		// Only for a top-level task of a list that has sections (a subtask follows its parent's section).
		...(task.parentId === null && host.app.sections.inList(task.categoryId).length > 0
			? [{ title: "Move to section…", icon: "layout-list", run: () => moveToSection(host, task, anchor) }]
			: []),
		...QUADRANT_LIST.map((q) => ({
			title: `Move to quadrant: ${q.title.toLowerCase()}`,
			checked: quadrant === q.id,
			run: () => void updateTask(host, task, { urgent: q.urgent, important: q.important }),
		})),
		"separator",
		{ title: "Duplicate", icon: "copy", run: () => void duplicateTask(host, task) },
		{ title: "Delete", icon: "trash-2", warning: true, run: () => void deleteTask(host, task) },
	];
}
