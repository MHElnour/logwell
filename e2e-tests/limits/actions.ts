import type { LIMITS, Took } from "./classify";
import { BIG_LIST_NAME, type Editable, EVERYTHING, type Generated } from "./generate";
import { type Call, measureRound, type Step } from "./plan";

// The actions the profiler measures (docs/development/performance.md, "Find a bottleneck"). The one table: the command
// line, the run in Obsidian and the report all read it.

export interface Action {
	/** What the command line calls it. */
	id: string;
	name: string;
	/** Which limit of classify.ts it is judged by. It also says what is measured: opening, one save, or the last step. */
	limit: keyof typeof LIMITS;
	/** The data used when none is asked for: the largest size of the matrix that this action depends on. */
	data: { dimension: string; count: number };
	/** The only dimensions that hold what this action clicks. Without it, every dimension does. */
	needs?: readonly string[];
	/** Judged as `smooth`, but its whole time is worth showing as well. */
	showsTotal?: boolean;
	/** From the starting view of a round to the measured step, which is the last one. */
	steps: (g: Generated) => Step[];
}

const on = (dimension: string, count: number): Action["data"] => ({ dimension, count });
const EVERYTHING_HEAVY = on("everything", EVERYTHING.heavy);
/** The measured step, after the steps that lead to it. */
const path = (...clicks: readonly (readonly [kind: string, arg: string])[]): Step[] =>
	clicks.map(([kind, arg], i) => ({ label: `${kind} ${arg}`.trim(), kind, arg, counted: i === clicks.length - 1 }));
const bigList = (g: Generated) => ["sidebar", g.markers.bigListName] as const;
const IN_BIG_LIST = ["tasks_in_one_list", "sections_per_list", "subtasks_per_task", "everything"] as const;
/** An action that changes data: only `everything` has the tasks for it. */
const changing = (id: string, name: string, limit: Action["limit"], steps: (edit: Editable, g: Generated) => Step[]): Action => ({
	id,
	name,
	limit,
	data: EVERYTHING_HEAVY,
	needs: ["everything"],
	steps: (g) => {
		if (g.markers.edit === null) throw new Error(`the data has no task for ${id}`);
		return steps(g.markers.edit, g);
	},
});

/** The note of the actions that need one. Ten blocks of different kinds; the first shows the task that is changed. */
export const NOTE_PATH = "Tasks of the week.md";
export const NOTE_TEXT = [
	`list: ${BIG_LIST_NAME}`,
	"list: Work",
	"list: Home",
	"list: Inbox",
	"scheduled: today",
	"scheduled: overdue",
	"scheduled: this week",
	"tag: work",
	"list: Work\npriority: high",
	"list: Work\nstatus: completed",
]
	.map((filters) => `\`\`\`logwell\n${filters}\n\`\`\`\n`)
	.join("\n");

/**
 * How each is done: a click on the real control, unless a comment says otherwise. The overview runs them in this order,
 * and completes a task before the first page, so every page is drawn from changed data.
 */
export const ACTIONS: readonly Action[] = [
	{ id: "open", name: "Opening the database", limit: "open", data: on("tasks_total", 50_000), steps: () => [] },
	// Through the app's service, until the file is written.
	{ id: "save", name: "Saving a change", limit: "save", data: on("tasks_total", 50_000), steps: () => [] },

	// Pages.
	{ id: "today", name: "Today", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Inbox"], ["sidebar", "Today"]) },
	{ id: "upcoming", name: "Upcoming", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Upcoming"]) },
	{ id: "inbox", name: "Inbox", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Inbox"]) },
	{ id: "list", name: "A big list", limit: "render", data: on("tasks_in_one_list", 5000), needs: IN_BIG_LIST, steps: (g) => path(bigList(g)) },
	{ id: "tag", name: "A tag", limit: "render", data: EVERYTHING_HEAVY, steps: (g) => path(["tag", g.markers.tagName]) },
	{ id: "completed", name: "Completed", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Completed"]) },
	{ id: "trash", name: "Trash", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Trash"]) },
	{ id: "calendar-week", name: "Calendar week", limit: "render", data: on("calendar_month", 2000), steps: () => path(["rail", "Calendar"]) },
	{ id: "calendar-month", name: "Calendar month", limit: "render", data: on("calendar_month", 2000), steps: () => path(["rail", "Calendar"], ["cal", "Month"]) },
	{ id: "next-week", name: "Calendar, next week", limit: "render", data: on("calendar_month", 2000), steps: () => path(["rail", "Calendar"], ["next", "week"]) },
	{ id: "next-month", name: "Calendar, next month", limit: "render", data: on("calendar_month", 2000), steps: () => path(["rail", "Calendar"], ["cal", "Month"], ["next", "month"]) },
	{ id: "habits", name: "Habits", limit: "render", data: on("checkins", 100_000), steps: () => path(["rail", "Habits"]) },
	{ id: "focus", name: "Focus", limit: "render", data: on("focus_sessions", 50_000), steps: () => path(["rail", "Focus"]) },
	{ id: "matrix", name: "Matrix", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["rail", "Matrix"]) },
	{ id: "search", name: "Search", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["rail", "Search"]) },
	{ id: "data", name: "Data", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["rail", "Data"]) },

	// Inside a page.
	{ id: "board", name: "List to Board", limit: "render", data: on("tasks_in_one_list", 5000), needs: IN_BIG_LIST, steps: (g) => path(bigList(g), ["mode", "Board"]) },
	// In the view menu.
	{ id: "group-by-date", name: "Group a list by date", limit: "render", data: on("tasks_in_one_list", 5000), needs: IN_BIG_LIST, steps: (g) => path(bigList(g), ["viewMenu", ""], ["pick", "Group by…"], ["pick", "Date"]) },
	{
		id: "details",
		name: "Task details",
		limit: "render",
		data: on("subtasks_per_task", 250),
		needs: ["subtasks_per_task", "title_length", "everything"],
		steps: (g) => (g.markers.longTaskId === null ? path(bigList(g), ["select", g.markers.parentTaskId ?? ""]) : path(["sidebar", "Inbox"], ["select", g.markers.longTaskId])),
	},
	{ id: "list-picker", name: "List picker", limit: "render", data: on("lists", 500), steps: () => path(["popoverOpen", ""], ["popover", "list"]) },
	{ id: "tag-picker", name: "Tag picker", limit: "render", data: on("tags", 1000), steps: () => path(["popoverOpen", ""], ["popover", "tags"]) },
	{ id: "focus-picker", name: "Task picker of Focus", limit: "render", data: EVERYTHING_HEAVY, steps: () => path(["rail", "Focus"], ["focusPicker", ""]) },

	// Typing: the last letter, set with an input event. The add bar of a list is Quick Add with the same parser and marks.
	{ id: "type-search", name: "One letter in Search", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["rail", "Search"], ["typeSearch", "cal"]) },
	{ id: "focus-picker-letter", name: "One letter in the task picker of Focus", limit: "render", data: EVERYTHING_HEAVY, steps: () => path(["rail", "Focus"], ["focusPicker", ""], ["typePicker", "c"]) },
	{ id: "type-text", name: "One letter in Quick Add", limit: "render", data: EVERYTHING_HEAVY, steps: () => path(["typeTask", "Call the bank"]) },
	{ id: "type-marks", name: "One letter in Quick Add, with a date, a tag and a list", limit: "render", data: EVERYTHING_HEAVY, steps: () => path(["typeTask", "Call the bank tomorrow #work @Work"]) },

	// Changes, until the screen shows them. The first ones are made in the big list.
	changing("complete", "Complete a task", "render", (edit, g) => path(bigList(g), ["check", edit.taskId])),
	changing("complete-repeating", "Complete a repeating task", "render", (edit, g) => path(bigList(g), ["check", edit.repeatingId])),
	// In the details, on leaving the title.
	changing("rename", "Rename a task", "render", (edit, g) => path(bigList(g), ["select", edit.taskId], ["rename", "Call the bank about the card"])),
	// In the menu of the row, like the next two.
	changing("set-date", "Set a date", "render", (edit, g) => path(bigList(g), ["rowMenu", edit.taskId], ["pick", "Schedule for tomorrow"])),
	changing("set-priority", "Set a priority", "render", (edit, g) => path(bigList(g), ["rowMenu", edit.taskId], ["pick", "Priority: high"])),
	changing("delete", "Delete a task", "render", (edit, g) => path(bigList(g), ["rowMenu", edit.taskId], ["pick", "Delete"])),
	// Ctrl+Z, after a priority was set.
	changing("undo", "Undo", "render", (edit, g) => path(bigList(g), ["rowMenu", edit.taskId], ["pick", "Priority: high"], ["undo", ""])),
	// Enter in the add bar of Today.
	{ id: "add", name: "Add a task from Quick Add", limit: "render", data: EVERYTHING_HEAVY, steps: () => path(["addTask", "Call the bank"]) },
	// The pill of the habit in Today.
	changing("check-in", "Check in a habit", "render", (edit) => path(["habit", edit.habitId])),

	// Moving. A script scrolls, frame by frame; the real pointer drags.
	{ id: "scroll-list", name: "Scroll a long list", limit: "smooth", data: on("tasks_in_one_list", 5000), needs: IN_BIG_LIST, steps: (g) => path(bigList(g), ["scroll", "List"]) },
	{ id: "scroll-board", name: "Scroll a long board column", limit: "smooth", data: on("tasks_in_one_list", 5000), needs: IN_BIG_LIST, steps: (g) => path(bigList(g), ["mode", "Board"], ["scroll", "Board"]) },
	changing("drag-row", "Drag a task in a list", "smooth", (edit, g) => path(bigList(g), ["dragRow", edit.taskId])),
	{ id: "drag-day", name: "Drag a task to another day", limit: "smooth", data: on("calendar_month", 2000), needs: ["calendar_month", "everything"], steps: () => path(["rail", "Calendar"], ["cal", "Month"], ["dragDay", ""]) },

	// Notes, in reading view.
	changing("note", "Open a note with 10 task blocks", "render", () => path(["note", NOTE_PATH])),
	changing("note-complete", "Complete a task in that note", "render", (edit) => path(["note", NOTE_PATH], ["check", edit.taskId])),

	// Sync, with a TickTick inside the window. Last, because the list stays linked until the database is closed.
	{ ...changing("sync-same", "Sync with no change", "smooth", (edit) => path(["syncSame", edit.syncListId])), showsTotal: true },
	{ ...changing("sync-changes", "Sync with 100 changes", "smooth", (edit) => path(["syncChanges", edit.syncListId])), showsTotal: true },
];

/** Put around the measured part of a repeat, and around nothing else. */
export type Around = <T>(run: () => Promise<T>) => Promise<T>;
/** One repeat of what is measured. It gives what the renderer's own clock took. */
export type Repeat = (around: Around) => Promise<Took>;

export interface RepeatOptions {
	/** The path of the database in the vault. */
	path: string;
	/** The open task this repeat completes, so that it starts from changed data; null to complete none. */
	taskId: string | null;
	/** What one call may take. */
	timeoutMs: number;
	/** Closes the database, so that it can be opened again. */
	close: () => Promise<void>;
	around: Around;
}

/**
 * One repeat of an action: a round as the limits harness does it, with `around` put around the measured part alone. It
 * ends with what the action changed put back, so that a change that does not go back fails here, not in the next repeat.
 */
export async function repeatAction(action: Action, call: Call, g: Generated, { path: file, taskId, timeoutMs, close, around }: RepeatOptions): Promise<Took> {
	if (action.limit === "open") {
		await close();
		const open = await around(() => call<{ ms: number; readOnly: boolean }>("open", file, timeoutMs));
		if (open.readOnly) throw new Error("the database opened read-only");
		return { ms: open.ms, stall: null };
	}
	const steps = action.steps(g);
	const target = steps.at(-1);
	const took: Took = { ms: 0, stall: null };
	const measured: Call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
		if (target === undefined && method === "save") {
			const [id, settleMs, timeout] = args;
			// Waiting for the completed row to leave its view belongs after the measured part, not in it.
			took.ms = await around(() => call<number>("save", id, 0, timeout));
			await new Promise((resolve) => setTimeout(resolve, settleMs as number));
			return took.ms as T;
		}
		if (method === "step" && args[0] === target?.kind && args[1] === target?.arg) {
			const step = await around(() => call<Took>("step", ...args));
			Object.assign(took, { ms: step.ms, stall: step.stall });
			return step as T;
		}
		return call<T>(method, ...args);
	};
	await measureRound(measured, steps, taskId, () => timeoutMs, { save: () => undefined, step: () => undefined });
	await call("reset", timeoutMs);
	return took;
}
