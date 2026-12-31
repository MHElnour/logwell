import { DomainError } from "../../domain/errors";
import { isRepeatingTask, ruleAtTimeOf } from "../../domain/repeatMoves";
import { tagDisplayLeaf, tagPrefixes } from "../../domain/tags";
import { plural } from "../../domain/text";
import { type WallTimeWarning, dateSpecWallDate, isValidDateSpec } from "../../domain/time";
import { type Category, type DateSpec, type ID, INBOX_ID, type RepeatEnd, type RepeatRule, type Section, type Tag, type Task } from "../../domain/types";
import type { DbData } from "../../persistence/schema";
import type { CheckpointApp } from "../App";
import { TagService } from "../CategoryService";
import { DST_WARNING_TEXT, type TaskPatch } from "../TaskService";
import type { Tx } from "../tx";
import { type AccessKey, type KeyScope, resolveKeyScope } from "./keys";
import {
	type Checked,
	MAX_RESPONSE_BYTES,
	PRIORITY_BY_NAME,
	type ToolCallResult,
	type ToolError,
	checkInputObject,
	fail,
	fitItems,
	fitWhole,
	jsonBytes,
	listsInScope,
	resolveVisibleList,
	resolveVisibleSection,
	resolveVisibleTag,
	resolveVisibleTask,
	shapeProblem,
} from "./toolInput";
import { type ORGANIZE_ACTIONS, TOOL_LABELS, type ToolName, inputSchemaOf } from "./toolSchemas";

// The tools that change something. Each turns a request into calls of the services, all in one command, so a request is
// one Undo step, whole or not at all. The rules are the services' own: what one refuses is passed on in its words.

/** The most wrong items an error names. */
export const MAX_PROBLEMS = 20;
const NOTHING_CHANGED = "Nothing was changed. ";
const NOTES_MAX_BYTES = 8 * 1024;
const TRUNCATION_HINT = "The answer reached its size limit, so some entries are left out of it. Everything was saved.";

// -- what is wrong ---------------------------------------------------------------------

/** Thrown to refuse an item, or the whole request, with this error. */
class Refusal extends Error {
	constructor(readonly error: ToolError) {
		super(error.message);
	}
}

const refuse = (...why: Parameters<typeof fail>): never => need(fail(...why));

function need<T>(checked: Checked<T>): T {
	if (!checked.ok) throw new Refusal(checked.error);
	return checked.value;
}

/** The error for what was thrown. What no one expected is thrown on. */
function errorOf(err: unknown): ToolError {
	if (err instanceof Refusal) return err.error;
	if (!(err instanceof DomainError)) throw err;
	if (err.code === "NotFound") return fail("not_found", err.message, "Read the lists or tasks again, then correct the request.").error;
	if (err.code === "ReadOnly") return fail("database_read_only", err.message, "Tell the user to open Logwell in Obsidian and follow its banner.").error;
	return fail("rule_violation", err.message, "Change the request to follow this rule, or ask the user.").error;
}

async function answer<T>(work: () => Promise<T>): Promise<ToolCallResult<T>> {
	try {
		return { ok: true, data: await work() };
	} catch (err) {
		const error = errorOf(err);
		return { ok: false, error: { ...error, message: NOTHING_CHANGED + error.message } };
	}
}

interface Problem extends Pick<ToolError, "code" | "message" | "nextStep"> {
	/** The place of the wrong item in the request: `tasks[2]`. */
	readonly item: string;
}

/** Refuses the request for its wrong items: the first of them that fit, and how many there are. */
function refuseItems(all: readonly Problem[]): never {
	const failure = (problems: readonly Problem[]) =>
		fail(all[0]!.code, `${plural(all.length, "item")} cannot be done; see details.problems.`, "Correct what is wrong and send the whole request again.", {
			total: all.length,
			problems,
		});
	const room = MAX_RESPONSE_BYTES - NOTHING_CHANGED.length - jsonBytes(failure([]));
	return need(failure(fitItems(all.slice(0, MAX_PROBLEMS), room, fitWhole).kept));
}

// -- a running request -----------------------------------------------------------------

interface TaskFields {
	readonly title?: string;
	readonly scheduled?: string | null;
	readonly deadline?: string | null;
	readonly duration_min?: number | null;
	readonly priority?: string;
	readonly urgent?: boolean;
	readonly important?: boolean;
}

interface RepeatInput extends Pick<RepeatRule, "freq"> {
	readonly interval?: number;
	readonly weekdays?: RepeatRule["weekdays"];
	readonly monthly?: RepeatRule["monthly"];
	readonly afterCompletion?: boolean;
	readonly end?: RepeatEnd;
}

const allDayRule = (r: RepeatInput): RepeatRule => ({
	freq: r.freq,
	interval: r.interval ?? 1,
	weekdays: r.weekdays ?? null,
	monthly: r.monthly ?? null,
	afterCompletion: r.afterCompletion ?? false,
	time: null,
	tz: null,
});

/** One request inside its command: finds what its items name as the items before left it, and collects what to answer. */
class Request {
	readonly problems: Problem[] = [];
	readonly notes: string[] = [];
	private readonly startScope: KeyScope;

	constructor(
		readonly app: CheckpointApp,
		key: AccessKey,
		readonly tx: Tx,
	) {
		this.startScope = resolveKeyScope(key, tx.base, app.tasks.lists);
	}

	/** Applies `apply` to each of `items`, which came in `field`, and returns how many it changed. A refused one is a problem. */
	each<T>(items: Iterable<T>, field: string, apply: (item: T, at: string) => boolean): number {
		let changed = 0;
		let i = 0;
		for (const item of items) {
			this.attempt(`${field}[${i++}]`, (at) => {
				if (apply(item, at)) changed++;
			});
		}
		return changed;
	}

	/** Does what the item at `at` asks. When that is refused, it is a problem. */
	attempt(at: string, apply: (at: string) => void): void {
		try {
			apply(at);
		} catch (err) {
			const { code, message, nextStep } = errorOf(err);
			this.problems.push({ item: at, code, message, nextStep });
		}
	}

	note(at: string, task: Task, text: string): void {
		this.notes.push(`${at} ("${task.title}"): ${text}`);
	}

	noteWarnings(at: string, task: Task, warnings: readonly WallTimeWarning[]): void {
		for (const warning of warnings) this.note(at, task, `${DST_WARNING_TEXT[warning]}.`);
	}

	/** The state now. The names of tags are remembered per map, and the map of a running command still changes: a copy. */
	private state(): DbData {
		const { tx } = this;
		const tags = tx.map("tags");
		return { ...tx.base, tasks: tx.map("tasks"), categories: tx.map("categories"), sections: tx.map("sections"), tags: tags === tx.base.tags ? tags : new Map(tags) };
	}

	/** What the key may see now. A key for chosen lists can make no lists or tags, so for it nothing new appears. */
	private scopeIn(state: DbData): KeyScope {
		return this.startScope.allLists ? resolveKeyScope({ lists: "all" }, state) : this.startScope;
	}

	needAllLists(): void {
		if (this.startScope.allLists) return;
		refuse("forbidden_scope", "This key sees only some lists, so it cannot create, change or delete lists and tags.", "Ask the user for an access key for all lists.");
	}

	task(raw: unknown, field = "The task ID"): Task {
		const state = this.state();
		return need(resolveVisibleTask(raw, field, state, this.scopeIn(state)));
	}

	list(raw: unknown): Category {
		const state = this.state();
		return need(resolveVisibleList(raw, listsInScope(state, this.scopeIn(state))));
	}

	/** The section `raw` of `list`, or of any list without one; null for none. */
	private sectionOrNone(raw: unknown, list: Category | null): Section | null {
		const state = this.state();
		const { sectionId } = need(resolveVisibleSection(raw, list, listsInScope(state, this.scopeIn(state)), state));
		return sectionId === null ? null : state.sections.get(sectionId)!;
	}

	section(raw: unknown, list: Category | null): Section {
		return this.sectionOrNone(raw, list) ?? refuse("invalid_input", "This needs a section.", "Pass a section ID or name from logwell_get_overview.");
	}

	tag(raw: unknown): Tag {
		const tags = this.scopeIn(this.state()).visibleTags();
		return tags.get(need(resolveVisibleTag(raw, tags)))!;
	}

	private date(raw: string | null | undefined, field: string): DateSpec | null | undefined {
		if (raw === undefined || raw === null) return raw;
		const spec: DateSpec = raw.includes("T") ? { kind: "datetime", local: raw, tz: this.app.settings.zone() } : { kind: "date", date: raw };
		if (isValidDateSpec(spec)) return spec;
		return refuse("invalid_input", `${field} must be YYYY-MM-DD, or YYYY-MM-DDTHH:mm in 24-hour time.`, "Send a date such as 2027-01-08 or 2027-01-08T15:30.");
	}

	/** The fields that new and changed tasks share, as the task service takes them; one that was left out is undefined. */
	fields(item: TaskFields): TaskPatch {
		return {
			title: item.title,
			scheduled: this.date(item.scheduled, "scheduled"),
			deadline: this.date(item.deadline, "deadline"),
			plannedDurationMin: item.duration_min,
			priority: PRIORITY_BY_NAME.get(item.priority),
			urgent: item.urgent,
			important: item.important,
		};
	}

	tagKeys(names: readonly string[] | undefined): string[] {
		return (names ?? []).map((name) => this.tag(name).key);
	}

	/** The list `list` and the section of it to put a task in; the section is undefined when none was named. */
	place(list: string, section: string | null | undefined): Pick<TaskPatch, "categoryId" | "sectionId"> {
		const into = this.list(list);
		return { categoryId: into.id, sectionId: section === undefined ? undefined : (this.sectionOrNone(section, into)?.id ?? null) };
	}
}

interface Change {
	/** How many items changed something. */
	readonly changed: number;
	readonly created?: readonly { readonly id: ID; readonly title: string }[];
}

/** The answer inside the size limit: notes and created tasks past it are left out, and it says so. */
function fitAnswer<T extends Change>(change: T, allNotes: readonly string[]) {
	const notes = fitItems(allNotes, NOTES_MAX_BYTES, fitWhole).kept;
	const build = (created: Change["created"], truncated: boolean) => ({
		...change,
		...(created === undefined ? {} : { created }),
		notes,
		truncated,
		...(truncated ? { truncationHint: TRUNCATION_HINT } : {}),
	});
	const { created } = change;
	const kept = created && fitItems(created, MAX_RESPONSE_BYTES - jsonBytes(build([], true)), fitWhole).kept;
	return build(kept, notes.length < allNotes.length || kept?.length !== created?.length);
}

/** Runs a request as one command. It is saved only when no item is wrong. */
function runRequest<T extends Change>(app: CheckpointApp, key: AccessKey, tool: ToolName, args: unknown, work: (request: Request, input: Record<string, unknown>) => T) {
	return answer(async () => {
		const input = need(checkInputObject(args, inputSchemaOf(tool)));
		return app.store.run(
			TOOL_LABELS[tool],
			(tx) => {
				const request = new Request(app, key, tx);
				const change = work(request, input);
				if (request.problems.length > 0) refuseItems(request.problems);
				app.tasks.lists.assertSyncedRoom(tx);
				return fitAnswer(change, request.notes);
			},
			{ source: { id: key.id, name: key.name } },
		);
	});
}

function requireList(input: Record<string, unknown>, field: string): unknown[] {
	const items = input[field];
	return Array.isArray(items) ? items : refuse("invalid_input", `${field} must be a list.`, `Pass ${field} as the input schema of this tool says.`);
}

/** Runs a tool whose input is one list. `apply` does one item, whose shape was checked, and returns whether it changed anything. */
function runList<T>(app: CheckpointApp, key: AccessKey, tool: ToolName, args: unknown, field: string, apply: (request: Request, item: T, at: string) => boolean, more: Omit<Change, "changed"> = {}) {
	const { items } = (inputSchemaOf(tool).properties as Record<string, { items: Record<string, unknown> }>)[field]!;
	return runRequest(app, key, tool, args, (request, input) => {
		const changed = request.each(requireList(input, field), field, (item, at) => {
			const problem = shapeProblem(item, items);
			if (problem !== null) refuse("invalid_input", problem, "Correct it as the input schema of this tool says.");
			return apply(request, item as T, at);
		});
		return { changed, ...more };
	});
}

// -- the tools -------------------------------------------------------------------------

interface NewSubtask extends TaskFields {
	readonly title: string;
	readonly tags?: readonly string[];
}

interface NewTask extends NewSubtask {
	readonly list?: string;
	readonly section?: string;
	readonly parent_id?: string;
	readonly repeat?: RepeatInput;
	readonly subtasks?: readonly NewSubtask[];
}

export function createTasksTool(app: CheckpointApp, key: AccessKey, args: unknown) {
	const created: { id: ID; title: string }[] = [];
	const create = (request: Request, item: NewTask, at: string, parentId: ID | null): ID => {
		const { task, warnings } = app.tasks.createIn(request.tx, {
			...request.fields(item),
			title: item.title,
			tagKeys: request.tagKeys(item.tags),
			repeat: item.repeat && { rule: allDayRule(item.repeat), end: item.repeat.end },
			// A subtask is always in the place of its parent.
			...(parentId === null ? request.place(item.list ?? INBOX_ID, item.section) : { parentId }),
		});
		request.noteWarnings(at, task, warnings);
		created.push({ id: task.id, title: task.title });
		return task.id;
	};
	const apply = (request: Request, item: NewTask, at: string): boolean => {
		const id = create(request, item, at, item.parent_id === undefined ? null : request.task(item.parent_id, "parent_id").id);
		request.each(item.subtasks ?? [], `${at}.subtasks`, (subtask, subtaskAt) => {
			create(request, subtask, subtaskAt, id);
			return true;
		});
		return true;
	};
	return runList(app, key, "logwell_create_tasks", args, "tasks", apply, { created });
}

interface TaskChange extends TaskFields {
	readonly task_id: string;
	readonly list?: string;
	readonly section?: string | null;
	readonly parent_id?: string | null;
	readonly add_tags?: readonly string[];
	readonly remove_tags?: readonly string[];
	readonly later_dates?: boolean;
	readonly repeat?: RepeatInput | null;
}

export function updateTasksTool(app: CheckpointApp, key: AccessKey, args: unknown) {
	return runList(app, key, "logwell_update_tasks", args, "changes", (request, change: TaskChange, at) => {
		const { tx } = request;
		const before = request.task(change.task_id);
		const { id } = before;
		const now = () => tx.get("tasks", id)!;

		if (change.repeat === null) app.recurrence.setRepeatIn(tx, id, null);
		if (change.parent_id !== undefined) app.tasks.setParentIn(tx, id, change.parent_id === null ? null : request.task(change.parent_id, "parent_id").id);

		const task = now();
		const added = request.tagKeys(change.add_tags);
		const removed = request.tagKeys(change.remove_tags);
		const { warnings, reanchored } = app.tasks.updateIn(tx, id, {
			...request.fields(change),
			...request.place(change.list ?? task.categoryId, change.section),
			tagKeys: added.length + removed.length === 0 ? undefined : [...task.tagKeys, ...added].filter((k) => !removed.includes(k)),
			occurrence: change.later_dates === true && isRepeatingTask(task) && typeof change.scheduled === "string" ? { date: dateSpecWallDate(task.repeat.start), scope: "later" } : undefined,
		});
		request.noteWarnings(at, now(), warnings);
		if (reanchored?.endCleared) request.note(at, now(), "The end date of the repeat was before the new date, so the repeat has no end now.");

		if (change.repeat) {
			const { repeat, scheduled } = now();
			// The time of the task. Where only the date it is on has moved, and not in this item, that is the time of its repeat.
			const timed = change.scheduled === undefined && repeat !== null ? repeat.start : scheduled;
			const rule = allDayRule(change.repeat);
			const { deadlineCleared } = app.recurrence.setRepeatIn(tx, id, timed === null ? rule : ruleAtTimeOf(rule, timed), change.repeat.end);
			if (deadlineCleared) request.note(at, now(), "The deadline was removed, because a repeating task has none.");
		}
		return now() !== before;
	});
}

interface StatusChange {
	readonly task_id: string;
	readonly state: "done" | "skipped" | "open";
	readonly occurrence_date?: string;
	readonly include_subtasks?: boolean;
}

export function setTasksDoneTool(app: CheckpointApp, key: AccessKey, args: unknown) {
	return runList(app, key, "logwell_set_tasks_done", args, "changes", (request, change: StatusChange, at) => {
		const { tx } = request;
		const task = request.task(change.task_id);
		if (change.state === "open") return app.tasks.reopenIn(tx, task.id) !== task;

		const date = change.occurrence_date;
		if (isRepeatingTask(task) && date === undefined) {
			const on = dateSpecWallDate(task.repeat.start);
			refuse("invalid_input", `This task repeats and is on ${on}.`, `Pass occurrence_date "${on}" if that is the date you mean.`);
		}
		if (isRepeatingTask(task) || change.state === "skipped") {
			const { seriesEnded } = change.state === "skipped" ? app.recurrence.skipIn(tx, task.id, date) : app.recurrence.completeIn(tx, task.id, date);
			if (seriesEnded) request.note(at, task, "That was its last date, so the repeat has ended.");
			return true;
		}
		const result = app.tasks.completeIn(tx, task.id, { includeSubtasks: change.include_subtasks });
		if (result.kind === "done") return result.completed > 0;
		return refuse("invalid_input", `${plural(result.openSubtasks, "subtask is", "subtasks are")} still open.`, "Pass include_subtasks true to finish them too, or finish them first.");
	});
}

interface OrganizeChange {
	readonly action: (typeof ORGANIZE_ACTIONS)[number];
	readonly name?: string;
	readonly list?: string;
	readonly section?: string;
	readonly tag?: string;
	readonly parent?: string | null;
}

export function organizeTool(app: CheckpointApp, key: AccessKey, args: unknown) {
	return runList(app, key, "logwell_organize", args, "changes", (request, change: OrganizeChange) => {
		const { tx } = request;
		const { action } = change;
		const given = (field: "name" | "list" | "section" | "tag"): string =>
			change[field] ?? refuse("invalid_input", `${action} needs ${field}.`, `Pass ${field}.`);

		if (action === "create_section") {
			app.sections.createIn(tx, request.list(given("list")).id, given("name"));
			return true;
		}
		if (action === "rename_section") {
			const section = request.section(given("section"), change.list === undefined ? null : request.list(change.list));
			return app.sections.renameIn(tx, section.id, given("name")) !== section;
		}

		request.needAllLists();
		if (action === "create_list") {
			app.categories.createIn(tx, given("name"));
			return true;
		}
		if (action === "rename_list") {
			const list = request.list(given("list"));
			return app.categories.updateIn(tx, list.id, { name: given("name") }) !== list;
		}
		const parentKey = change.parent === undefined || change.parent === null ? null : request.tag(change.parent).key;
		if (action === "create_tag") {
			TagService.addIn(tx, given("name"), parentKey);
			return true;
		}
		const tag = request.tag(given("tag"));
		return TagService.editIn(tx, tag.key, {
			name: change.name ?? tagDisplayLeaf(tag),
			parentKey: change.parent === undefined ? (tagPrefixes(tag.key).at(-2) ?? null) : parentKey,
			color: tag.color,
		}).wrote;
	});
}

export function deleteTool(app: CheckpointApp, key: AccessKey, args: unknown) {
	return runRequest(app, key, "logwell_delete", args, (request, input) => {
		const { tx } = request;
		/** What `field` names, each ID or key once, with its place. */
		const named = (field: string, find: (raw: unknown) => string): Map<string, string> => {
			const places = new Map<string, string>();
			if (input[field] === undefined) return places;
			request.each(requireList(input, field), field, (raw, at) => {
				const id = find(raw);
				if (!places.has(id)) places.set(id, at);
				return true;
			});
			return places;
		};
		// All are found first: deleting one can take along or rename another.
		const tasks = named("tasks", (raw) => request.task(raw).id);
		const sections = named("sections", (raw) => request.section(raw, null).id);
		const lists = named("lists", (raw) => {
			request.needAllLists();
			return request.list(raw).id;
		});
		const tags = named("tags", (raw) => {
			request.needAllLists();
			return request.tag(raw).key;
		});

		let tasksToTrash = 0;
		let subtasksToTrash = 0;
		let tasksToInbox = 0;
		for (const [id, place] of tasks) {
			const { parentId } = tx.base.tasks.get(id)!;
			// It goes with its parent, as one entry in Trash.
			if (parentId !== null && tasks.has(parentId)) continue;
			request.attempt(place, () => {
				for (const task of app.tasks.deleteIn(tx, id).tasks) {
					if (task.parentId === null) tasksToTrash++;
					else subtasksToTrash++;
				}
			});
		}
		for (const [id, place] of sections) request.attempt(place, () => app.sections.deleteIn(tx, id));
		for (const [id, place] of lists) {
			request.attempt(place, () => {
				tasksToInbox += app.categories.deleteIn(tx, id);
			});
		}
		// A child tag before its parent, whose own delete gives the child another key.
		for (const [tagKey, place] of [...tags].sort(([a], [b]) => b.length - a.length)) request.attempt(place, () => TagService.deleteIn(tx, tagKey));
		return { changed: tasks.size + sections.size + lists.size + tags.size, tasksToTrash, subtasksToTrash, tasksToInbox };
	});
}

export function undoTool(app: CheckpointApp, key: AccessKey, args: unknown) {
	return answer(async () => {
		need(checkInputObject(args, inputSchemaOf("logwell_undo")));
		const undone = await app.store.undoOwn(key.id);
		return undone === null
			? refuse("rule_violation", "The newest change in Logwell was not made with this key, so nothing was undone.", "Tell the user that they can undo in Logwell.")
			: { undone };
	});
}
