import { type ListEntry, type QueryContext, type Quadrant, type StatusFilter, type TaskFilter, type ViewScope, arrangeHierarchy, completedRows, inViewScope, matchesTaskDate, quadrantOf, statusAccepts, thisWeekRange } from "./queries";
import { sectionsOfList } from "./sections";
import { categoryNameKey, resolveListName } from "./tasks";
import { isUnderTag, resolveTagNames, tagNamesOf } from "./tags";
import type { Category, ID, LocalDate, Priority, Section, Tag, Task } from "./types";

// The filters of a `logwell` block and the matcher behind it. Pure: it reads the state it is given and never writes.

/** A span of days as `YYYY-MM-DD`, both days included; one day has `from` equal to `to`. */
export interface BlockDateRange {
	from: LocalDate;
	to: LocalDate;
}

/** The values `due:` and `scheduled:` accept: a word, or a typed date or range (`DD-MM-YYYY`). */
export type BlockDate = "today" | "overdue" | "this-week" | "next-7-days" | BlockDateRange;

/** The filters a block holds. A key that is absent (or had an error) leaves its field undefined. */
export interface BlockFilters {
	/** `status:`; undefined lists open tasks, as `open` does. */
	status?: StatusFilter;
	/** A list name as typed (trimmed). */
	list?: string;
	/** A section name as typed; only set together with `list`. */
	section?: string;
	/** The tag names as typed, without a leading "#" or "@", repeats dropped; a task matches any of them. */
	tags?: string[];
	/** The deadline day. */
	due?: BlockDate;
	/** The schedule day. */
	scheduled?: BlockDate;
	/** One or more priorities (0 none, 1 high, 2 medium, 3 low); a task matches any of them. */
	priorities?: Priority[];
	/** One or more quadrants; a task matches any of them. */
	quadrants?: Quadrant[];
	/** `linked: this note`: the task's description note is the note holding the block. */
	linked?: boolean;
}

/** The part of the database the matcher reads. `DbData` satisfies it. */
export interface BlockQueryState {
	readonly tasks: ReadonlyMap<ID, Task>;
	readonly categories: ReadonlyMap<ID, Category>;
	readonly sections: ReadonlyMap<ID, Section>;
	readonly tags: ReadonlyMap<string, Tag>;
}

export type BlockQueryResult =
	/** A reference does not resolve (list, section or tag); `message` is shown in place of the list. */
	| { kind: "error"; message: string }
	/** The rows to draw: the list's default order, newest completed first for `status: completed`, or the open rows then the completed ones for `status: all`. May be empty ("No tasks found"). */
	| { kind: "ok"; entries: ListEntry[] };

/** A note path as the app stores it: forward slashes, no empty segments, no leading or trailing slash. */
function normalizeNotePath(path: string): string {
	return path
		.replace(/\\/g, "/")
		.split("/")
		.filter((segment) => segment !== "")
		.join("/");
}

/**
 * `due:` and `scheduled:` as the app's date filter (`TaskFilter.date`): today, overdue and next 7 days are its own criteria,
 * "this week" is its range from the first to the last day of the week that holds today, and a typed date or range is
 * its range too (both days included).
 */
function dateCriterion(value: NonNullable<BlockFilters["due"]>, ctx: QueryContext): Pick<TaskFilter, "date" | "from" | "to"> {
	if (typeof value === "object") return { date: "range", from: value.from, to: value.to };
	switch (value) {
		case "today":
			return { date: "today", from: null, to: null };
		case "overdue":
			return { date: "overdue", from: null, to: null };
		case "next-7-days":
			return { date: "next7", from: null, to: null };
		case "this-week": {
			const { start, end } = thisWeekRange(ctx);
			return { date: "range", from: start, to: end };
		}
	}
}

/** The filters resolved against a state, as a test for one task. */
export type BlockMatcher =
	| { kind: "error"; message: string }
	| {
			kind: "ok";
			/** True for a task with a status the block lists (open unless `status` says otherwise) that every filter accepts, whatever the other tasks are. */
			matches: (task: Task) => boolean;
	  };

/**
 * Runs `filters` over `state`. All filters combine with AND; only open tasks match, or only completed ones with
 * `status: completed`, or both with `status: all`. `notePath` is the path of the note that holds the block (for `linked: this note`). `ctx` is
 * `CheckpointApp.queryContext()`.
 *
 * Every task is tested on its own, as in the app's filtered views; the matches are then arranged like a
 * list (sort-key order, a matching subtask nested under its matching parent, any other subtask alone with
 * its parent's title). A `status: completed` block lists the Completed view's rows (`completedRows`): the matching
 * completed tasks, newest first and flat. `status: all` lists the open rows as above, then those. A `section` without a `list` is ignored (the parser
 * reports it).
 */
export function runBlockQuery(filters: BlockFilters, state: BlockQueryState, ctx: QueryContext, notePath: string): BlockQueryResult {
	const matcher = compileBlockQuery(filters, state, ctx, notePath);
	if (matcher.kind === "error") return matcher;
	const open: Task[] = [];
	const completed: Task[] = [];
	for (const task of state.tasks.values()) if (matcher.matches(task)) (task.status === "open" ? open : completed).push(task);
	// The open rows as an open block lists them, then the completed rows as a completed block does (one part is empty for the other statuses).
	const entries = arrangeHierarchy(open, state.tasks).concat(completedRows(completed, state.tasks));
	return { kind: "ok", entries };
}

/**
 * The same filters as a test for one task, so a caller can ask whether a changed record could enter or leave the
 * result without running the query. References (list, section, tag) resolve against `state`; a wrong one is an error.
 */
export function compileBlockQuery(filters: BlockFilters, state: BlockQueryState, ctx: QueryContext, notePath: string): BlockMatcher {
	// -- resolve the references first: a wrong name is an error even when no task would match --
	let listId: ID | null = null;
	let sectionId: ID | null = null;
	if (filters.list !== undefined) {
		const match = resolveListName(state.categories.values(), filters.list);
		if (match.kind === "none") return { kind: "error", message: `No list named \u201c${filters.list}\u201d.` };
		if (match.kind === "several") {
			const names = match.lists.map((l) => l.name).join(", ");
			return { kind: "error", message: `\u201c${filters.list}\u201d matches several lists: ${names}. Use the exact name.` };
		}
		const list = match.list;
		listId = list.id;
		if (filters.section !== undefined) {
			const sectionKey = categoryNameKey(filters.section);
			const found = sectionsOfList(state.sections.values(), list.id).find((s) => s.nameKey === sectionKey);
			if (found === undefined) return { kind: "error", message: `No section named \u201c${filters.section}\u201d in ${list.name}.` };
			sectionId = found.id;
		}
	}
	let tagKeys: string[] | null = null;
	if (filters.tags !== undefined) {
		// Each tag by its full key, its own name, or as the parent of tags (the filter then includes the children).
		const r = resolveTagNames(tagNamesOf(state.tags), filters.tags);
		if ("unknown" in r) return { kind: "error", message: `No tag named \u201c${r.unknown}\u201d.` };
		tagKeys = r.keys;
	}
	const selectedTags = tagKeys;

	// -- compile the rest into plain lookups --
	const listScope: ViewScope | null = listId === null ? null : { kind: "category", id: listId };
	const priorities = filters.priorities === undefined ? null : new Set(filters.priorities);
	const quadrants = filters.quadrants === undefined ? null : new Set(filters.quadrants);
	const note = filters.linked === true ? normalizeNotePath(notePath) : null;
	const due = filters.due === undefined ? null : dateCriterion(filters.due, ctx);
	const scheduled = filters.scheduled === undefined ? null : dateCriterion(filters.scheduled, ctx);
	const underTag = new Map<string, boolean>();
	/** Whether a task's tag is one of the selected tags or under one. Cached per tag: a few hundred keys serve every task. */
	const inTag = (taskKey: string, selected: readonly string[]): boolean => {
		let hit = underTag.get(taskKey);
		if (hit === undefined) {
			hit = selected.some((parent) => isUnderTag(taskKey, parent));
			underTag.set(taskKey, hit);
		}
		return hit;
	};

	const status = filters.status ?? "open";
	const matches = (task: Task): boolean => {
		if (!statusAccepts(status, task.status)) return false;
		if (listScope !== null && !inViewScope(task, listScope, ctx)) return false;
		if (sectionId !== null && task.sectionId !== sectionId) return false;
		if (priorities !== null && !priorities.has(task.priority)) return false;
		if (quadrants !== null && !quadrants.has(quadrantOf(task))) return false;
		if (selectedTags !== null && !task.tagKeys.some((k) => inTag(k, selectedTags))) return false;
		if (note !== null && (task.descriptionNote === null || normalizeNotePath(task.descriptionNote.path) !== note)) return false;
		// The app's own date rule on one date: the deadline for `due`, the schedule for `scheduled`.
		if (due !== null && !matchesTaskDate(task, due, ctx, "deadline")) return false;
		if (scheduled !== null && !matchesTaskDate(task, scheduled, ctx, "schedule")) return false;
		return true;
	};
	return { kind: "ok", matches };
}
