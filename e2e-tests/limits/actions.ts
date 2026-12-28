import type { LIMITS } from "./classify";
import type { Generated } from "./generate";
import { type Call, measureRound, type Step } from "./plan";

// The actions the profiler can zoom in on (docs/development/performance.md, "Find a bottleneck"). The one table: the
// command line, the run in Obsidian and the report all read it.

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
	/** From the starting view of a round to the measured step, which is the last one. */
	steps: (g: Generated) => Step[];
}

const on = (dimension: string, count: number): Action["data"] => ({ dimension, count });
/** The measured step, after the steps that lead to it. */
const path = (...clicks: readonly (readonly [kind: string, arg: string])[]): Step[] =>
	clicks.map(([kind, arg], i) => ({ label: `${kind} ${arg}`.trim(), kind, arg, counted: i === clicks.length - 1 }));
const bigList = (g: Generated) => ["sidebar", g.markers.bigListName] as const;
const IN_BIG_LIST = ["tasks_in_one_list", "sections_per_list", "subtasks_per_task"] as const;

export const ACTIONS: readonly Action[] = [
	{ id: "open", name: "Opening the database", limit: "open", data: on("tasks_total", 50_000), steps: () => [] },
	{ id: "save", name: "Completing a task", limit: "save", data: on("tasks_total", 50_000), steps: () => [] },
	{ id: "today", name: "Today", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Inbox"], ["sidebar", "Today"]) },
	{ id: "upcoming", name: "Upcoming", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Upcoming"]) },
	{ id: "inbox", name: "Inbox", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["sidebar", "Inbox"]) },
	{ id: "list", name: "A big list", limit: "render", data: on("tasks_in_one_list", 5000), needs: IN_BIG_LIST, steps: (g) => path(bigList(g)) },
	{ id: "board", name: "List to Board", limit: "render", data: on("tasks_in_one_list", 5000), needs: IN_BIG_LIST, steps: (g) => path(bigList(g), ["mode", "Board"]) },
	{ id: "calendar-week", name: "Calendar week", limit: "render", data: on("calendar_month", 2000), steps: () => path(["rail", "Calendar"]) },
	{ id: "calendar-month", name: "Calendar month", limit: "render", data: on("calendar_month", 2000), steps: () => path(["rail", "Calendar"], ["cal", "Month"]) },
	{ id: "habits", name: "Habits", limit: "render", data: on("checkins", 100_000), steps: () => path(["rail", "Habits"]) },
	{ id: "focus", name: "Focus", limit: "render", data: on("focus_sessions", 50_000), steps: () => path(["rail", "Focus"]) },
	{ id: "matrix", name: "Matrix", limit: "render", data: on("tasks_total", 50_000), steps: () => path(["rail", "Matrix"]) },
	{
		id: "details",
		name: "Task details",
		limit: "render",
		data: on("subtasks_per_task", 250),
		needs: ["subtasks_per_task", "title_length"],
		steps: (g) => (g.markers.longTaskId === null ? path(bigList(g), ["select", g.markers.parentTaskId ?? ""]) : path(["sidebar", "Inbox"], ["select", g.markers.longTaskId])),
	},
	{ id: "list-picker", name: "List picker", limit: "render", data: on("lists", 500), steps: () => path(["popoverOpen", ""], ["popover", "list"]) },
	{ id: "tag-picker", name: "Tag picker", limit: "render", data: on("tags", 1000), steps: () => path(["popoverOpen", ""], ["popover", "tags"]) },
];

/** Put around the measured part of a repeat, and around nothing else. */
export type Around = <T>(run: () => Promise<T>) => Promise<T>;
/** One repeat of what is measured. It gives the milliseconds the renderer's own clock took. */
export type Repeat = (around: Around) => Promise<number>;

export interface RepeatOptions {
	/** The path of the database in the vault. */
	path: string;
	/** The open task this repeat completes, so that it starts from changed data. */
	taskId: string;
	/** What one call may take. */
	timeoutMs: number;
	/** Closes the database, so that it can be opened again. */
	close: () => Promise<void>;
	around: Around;
}

/** One repeat of an action: a round as the limits harness does it, with `around` put around the measured part alone. */
export async function repeatAction(action: Action, call: Call, g: Generated, { path: file, taskId, timeoutMs, close, around }: RepeatOptions): Promise<number> {
	if (action.limit === "open") {
		await close();
		const open = await around(() => call<{ ms: number; readOnly: boolean }>("open", file, timeoutMs));
		if (open.readOnly) throw new Error("the database opened read-only");
		return open.ms;
	}
	const steps = action.steps(g);
	const target = steps.at(-1);
	const measured: Call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
		if (target === undefined && method === "save") {
			const [id, settleMs, timeout] = args;
			// Waiting for the completed row to leave its view belongs after the measured part, not in it.
			const saved = await around(() => call<T>("save", id, 0, timeout));
			await new Promise((resolve) => setTimeout(resolve, settleMs as number));
			return saved;
		}
		if (method === "step" && args[0] === target?.kind && args[1] === target?.arg) return around(() => call<T>(method, ...args));
		return call<T>(method, ...args);
	};
	let ms = 0;
	await measureRound(measured, steps, taskId, () => timeoutMs, {
		save: (saved) => void (ms = saved),
		step: (_step, stepMs) => void (ms = stepMs),
	});
	return ms;
}
