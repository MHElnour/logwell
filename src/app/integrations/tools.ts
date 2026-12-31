import { inCompletedScope } from "../../domain/completed";
import {
	type DateFilter,
	type Quadrant,
	type QueryContext,
	type StatusFilter,
	type TaskFilter,
	type TaskSort,
	dateSortValue,
	emptyFilter,
	inViewScope,
	isOverdue,
	passesFilter,
	priorityRank,
	quadrantOf,
	thisWeekRange,
} from "../../domain/queries";
import { QUADRANT_ORDER } from "../../domain/matrix";
import { describeRule } from "../../domain/recurrence";
import { shownRepeat } from "../../domain/repeat";
import { sectionsOfList } from "../../domain/sections";
import { compareSortKeys } from "../../domain/sortKey";
import { type TagNode, resolveTagName, tagLabel, tagNamesOf, tagTree, tagsByLabel } from "../../domain/tags";
import { categoryNameKey, isOpen, resolveListName, subtaskCounts, subtasksOf } from "../../domain/tasks";
import { normalizedText, utf8Base64 } from "../../domain/text";
import { dateSpecWallDate, isValidLocalDate, sameDateSpec } from "../../domain/time";
import {
	type Category,
	type DateSpec,
	type ID,
	INBOX_ID,
	INBOX_NAME,
	type Instant,
	type LocalDate,
	PRIORITIES,
	PRIORITY_NAME,
	type Priority,
	type RepeatEnd,
	type RepeatRule,
	type Section,
	type Tag,
	type Task,
	type TaskStatus,
	WEEKDAY_LONG,
	isRecord,
} from "../../domain/types";
import type { DbData } from "../../persistence/schema";
import type { CheckpointApp } from "../App";
import type { TaskIndex } from "../taskIndex";
import { type TaskSubset, sidebarCounts } from "../views";
import { type AccessKey, type KeyScope, type RateBucket, type ToolErrorCode, resolveKeyScope } from "./keys";
import {
	FIND_DATES,
	FIND_DETAILS,
	FIND_SORTS,
	FIND_STATUSES,
	FIND_VIEWS,
	MAX_LIMIT,
	MAX_QUERY_LENGTH,
	type McpToolDefinition,
	READ_TOOL_DEFINITIONS,
} from "./toolSchemas";

// Shared read tools over Logwell's services, domain rules and task index.

export const MAX_RESPONSE_BYTES = 32 * 1024;
export const OVERVIEW_LISTS_MAX_BYTES = 20 * 1024;
export const MAX_CHOICES_IN_ERROR = 50;
export const DEFAULT_LIMIT = 25;
export const MAX_SUBTASKS = 100;

/** Tool error codes that read tool calls can return. */
export const READ_TOOL_ERROR_CODES = [
	"invalid_input",
	"not_found",
	"rate_limited",
	"forbidden_scope",
] as const satisfies readonly ToolErrorCode[];

type ReadToolErrorCode = (typeof READ_TOOL_ERROR_CODES)[number];

const UTF8 = new TextEncoder();
const jsonBytes = (value: unknown): number => UTF8.encode(JSON.stringify(value)).length;

export interface ToolError {
	readonly code: ToolErrorCode;
	readonly message: string;
	readonly nextStep: string;
	readonly retryable: boolean;
	readonly details?: Record<string, unknown>;
}

export type ToolFailure = { readonly ok: false; readonly error: ToolError };
export type ToolCallResult<T> = { readonly ok: true; readonly data: T } | ToolFailure;

export interface ReadToolOptions {
	/** Set to false in tests to run the full-scan reference path without TaskIndex. */
	readonly useIndex?: boolean;
}

export interface OverviewListItem {
	readonly id: ID;
	readonly name: string;
	readonly openCount: number;
	readonly sections: { readonly id: ID; readonly name: string }[];
	readonly sectionsTruncated?: boolean;
	readonly totalSections?: number;
}

export interface OverviewTagItem {
	readonly key: string;
	readonly label: string;
	readonly openCount: number;
	readonly children: OverviewTagItem[];
	readonly childrenTruncated?: boolean;
	readonly totalChildren?: number;
}

export interface OverviewResult {
	readonly today: LocalDate;
	readonly displayZone: string;
	readonly weekStart: string;
	readonly readOnly: boolean;
	readonly counts: {
		readonly today: number;
		readonly overdue: number;
		readonly upcoming: number;
		readonly completed: number;
	};
	readonly lists: OverviewListItem[];
	readonly tags: OverviewTagItem[];
	readonly truncated: boolean;
	readonly listsTruncated?: boolean;
	readonly totalLists?: number;
	readonly tagsTruncated?: boolean;
	readonly totalTags?: number;
	readonly truncationHint?: string;
}

export interface TaskTagSummary {
	readonly key: string;
	readonly label: string;
}

export interface TaskSummaryItem {
	readonly id: ID;
	readonly title: string;
	readonly status: TaskStatus;
	readonly listId: ID;
	readonly listName: string;
	readonly sectionId: ID | null;
	readonly sectionName: string | null;
	readonly parentId: ID | null;
	readonly parentTitle: string | null;
	readonly priority: string;
	readonly schedule: DateSpec | null;
	readonly deadline: DateSpec | null;
	readonly isOverdue: boolean;
	readonly isRepeating: boolean;
	readonly tags: TaskTagSummary[];
}

export interface TaskDetailedItem extends TaskSummaryItem {
	readonly plannedDurationMin: number | null;
	readonly urgent: boolean;
	readonly important: boolean;
	readonly quadrant: Quadrant;
	readonly subtaskCount: number;
	readonly notePath: string | null;
	readonly repeatSummary: string | null;
	readonly currentOccurrence: LocalDate | null;
	readonly createdAt: Instant;
	readonly modifiedAt: Instant;
	readonly completedAt: Instant | null;
}

export interface FindTasksResult {
	readonly today: LocalDate;
	readonly displayZone: string;
	readonly readOnly: boolean;
	readonly items: (TaskSummaryItem | TaskDetailedItem)[];
	readonly hasMore: boolean;
	readonly nextCursor: string | null;
	readonly truncated: boolean;
	readonly truncationHint?: string;
}

export interface TaskRepeatDetail {
	readonly active: boolean;
	readonly summary: string;
	readonly currentOccurrence: LocalDate | null;
	readonly movedFrom: DateSpec | null;
	readonly rule: RepeatRule;
	readonly end: RepeatEnd;
}

export interface TaskDetailResult {
	readonly today: LocalDate;
	readonly displayZone: string;
	readonly readOnly: boolean;
	readonly task: TaskDetailedItem & {
		readonly subtasks: { readonly id: ID; readonly title: string; readonly status: TaskStatus }[];
		readonly noteExists: boolean;
		readonly repeat: TaskRepeatDetail | null;
	};
	readonly truncated: boolean;
	readonly truncationHint?: string;
}

function fail(code: ReadToolErrorCode, message: string, nextStep: string, details?: Record<string, unknown>): ToolFailure {
	return { ok: false, error: details === undefined ? { code, message, nextStep, retryable: false } : { code, message, nextStep, retryable: false, details } };
}

function checkInputObject(raw: unknown, allowed: ReadonlySet<string>): { ok: true; input: Record<string, unknown> } | ToolFailure {
	if (!isRecord(raw)) {
		return fail("invalid_input", "Arguments must be a JSON object.", "Pass an object matching the tool's input fields.");
	}
	const unknown = Object.keys(raw).filter((k) => !allowed.has(k));
	if (unknown.length > 0) {
		return fail("invalid_input", `Unknown field(s): ${unknown.join(", ")}.`, `Remove unknown fields. Allowed: ${[...allowed].join(", ")}.`, { unknown });
	}
	return { ok: true, input: raw };
}

type Checked<T> = { readonly ok: true; readonly value: T } | ToolFailure;

/** `raw` when it is one of `words`; `unset` when it was not passed. */
function readWord<W extends string, U extends W | null>(raw: unknown, words: readonly W[], unset: U, message: string, nextStep: string): Checked<W | U> {
	if (raw === undefined) return { ok: true, value: unset };
	const word = words.find((w) => w === raw);
	return word === undefined ? fail("invalid_input", message, nextStep) : { ok: true, value: word };
}

/** The different values named in the array `raw`, in the order first named; none when it was not passed. */
function readValues<T>(
	raw: unknown,
	valueOf: (item: unknown) => T | undefined,
	noun: "priority" | "quadrant",
	notAnArray: readonly [message: string, nextStep: string],
	nextStep: string,
): Checked<T[]> {
	if (raw === undefined) return { ok: true, value: [] };
	if (!Array.isArray(raw)) return fail("invalid_input", ...notAnArray);
	const values = new Set<T>();
	for (const item of raw) {
		const value = valueOf(item);
		if (value === undefined) return fail("invalid_input", `Unknown ${noun} "${String(item)}".`, nextStep);
		values.add(value);
	}
	return { ok: true, value: [...values] };
}

/** The names and IDs an error offers to choose from. */
const namedChoices = (items: readonly { readonly name: string; readonly id: ID }[]): string[] => items.slice(0, MAX_CHOICES_IN_ERROR).map((x) => `${x.name} (${x.id})`);

function resolveVisibleList(raw: unknown, visibleLists: readonly Category[]): { ok: true; list: Category } | ToolFailure {
	if (typeof raw !== "string" || normalizedText(raw) === "") {
		return fail("invalid_input", "List must be a non-empty list ID or name.", "Pass a list ID or name from logwell_get_overview.");
	}
	const text = normalizedText(raw);
	const byId = visibleLists.find((l) => l.id === text);
	if (byId !== undefined) return { ok: true, list: byId };

	const match = resolveListName(visibleLists, text);
	if (match.kind === "one") return { ok: true, list: match.list };
	if (match.kind === "several") {
		const choices = namedChoices(match.lists);
		return fail("invalid_input", `"${text}" matches several lists: ${choices.join(", ")}.`, "Use the exact list name or its ID.", { choices });
	}
	const choices = namedChoices(visibleLists);
	const available = choices.length === 0 ? "No lists are accessible to this key." : `Accessible lists: ${choices.join(", ")}.`;
	return fail("not_found", `No accessible list matches "${text}". ${available}`, "Call logwell_get_overview to see accessible lists.", { choices });
}

interface VisibleSection {
	readonly section: Section;
	readonly list: Category;
	readonly name: string;
}

const sectionChoices = (entries: readonly VisibleSection[]): string[] => namedChoices(entries.map((e) => ({ name: `${e.list.name} / ${e.name}`, id: e.section.id })));

type SectionMatch = { readonly kind: "none" } | { readonly kind: "section"; readonly section: Section; readonly list: Category };

function resolveVisibleSection(
	raw: unknown,
	list: Category | null,
	visibleLists: readonly Category[],
	state: DbData,
): { ok: true; match: SectionMatch } | ToolFailure {
	if (raw === null) return { ok: true, match: { kind: "none" } };
	if (typeof raw !== "string" || normalizedText(raw) === "") {
		return fail("invalid_input", 'Section must be "none", null, or a section ID or name.', "Pass a section ID or name from logwell_get_overview.");
	}
	const text = normalizedText(raw);
	if (text.toLowerCase() === "none") return { ok: true, match: { kind: "none" } };

	if (list !== null) {
		const sections = sectionsOfList(state.sections.values(), list.id);
		const byId = sections.find((s) => s.id === text);
		if (byId !== undefined) return { ok: true, match: { kind: "section", section: byId, list } };
		const match = resolveListName(sections, text);
		if (match.kind === "one") return { ok: true, match: { kind: "section", section: match.list, list } };
		if (match.kind === "several") {
			const choices = namedChoices(match.lists);
			return fail("invalid_input", `"${text}" matches several sections in ${list.name}: ${choices.join(", ")}.`, "Use the exact section name or ID.", { choices });
		}
		const choices = namedChoices(sections);
		const available = choices.length === 0 ? `${list.name} has no sections.` : `Sections in ${list.name}: ${choices.join(", ")}.`;
		return fail("not_found", `No section matches "${text}" in ${list.name}. ${available}`, "Pass a valid section name, ID, or \"none\".", { choices });
	}

	const allVisible: VisibleSection[] = [];
	for (const l of visibleLists) {
		for (const s of sectionsOfList(state.sections.values(), l.id)) {
			allVisible.push({ section: s, list: l, name: s.name });
		}
	}
	const byId = allVisible.find((entry) => entry.section.id === text);
	if (byId !== undefined) return { ok: true, match: { kind: "section", section: byId.section, list: byId.list } };

	// Exact case-insensitive name match across visible lists first (so two lists sharing "Calls" are reported as ambiguous).
	const exactKey = categoryNameKey(text);
	const exactMatches = allVisible.filter((entry) => entry.section.nameKey === exactKey);
	if (exactMatches.length === 1) {
		const only = exactMatches[0]!;
		return { ok: true, match: { kind: "section", section: only.section, list: only.list } };
	}
	if (exactMatches.length > 1) {
		const choices = sectionChoices(exactMatches);
		return fail("invalid_input", `"${text}" matches sections in several lists: ${choices.join(", ")}.`, "Pass list alongside section, or use the section ID.", { choices });
	}

	const loose = resolveListName(allVisible, text);
	if (loose.kind === "one") return { ok: true, match: { kind: "section", section: loose.list.section, list: loose.list.list } };
	if (loose.kind === "several") {
		const choices = sectionChoices(loose.lists);
		return fail("invalid_input", `"${text}" matches several sections: ${choices.join(", ")}.`, "Pass list alongside section, or use the section ID.", { choices });
	}
	const choices = sectionChoices(allVisible);
	const available = choices.length === 0 ? "No sections are accessible to this key." : `Accessible sections: ${choices.join(", ")}.`;
	return fail("not_found", `No accessible section matches "${text}". ${available}`, "Call logwell_get_overview to see accessible sections.", { choices });
}

/** What a tool reads: the state, the task index and what the key may see. */
function readAccess(app: CheckpointApp, key: AccessKey, options: ReadToolOptions): { state: DbData; index: TaskIndex | undefined; scope: KeyScope } {
	const state = app.store.state;
	const index = options.useIndex === false ? undefined : app.tasks.lists;
	return { state, index, scope: resolveKeyScope(key, state, index) };
}

function resolveVisibleTag(raw: unknown, visibleTags: ReadonlyMap<string, Tag>): { ok: true; key: string } | ToolFailure {
	if (typeof raw !== "string" || normalizedText(raw) === "") {
		return fail("invalid_input", "Tag must be a non-empty tag key or name.", "Pass a tag key or name from logwell_get_overview.");
	}
	const text = normalizedText(raw);
	const resolved = resolveTagName(tagNamesOf(visibleTags), text);
	if (resolved !== null) return { ok: true, key: resolved };

	const choices = tagsByLabel(visibleTags)
		.slice(0, MAX_CHOICES_IN_ERROR)
		.map(({ tag, label }) => (label.toLowerCase() === tag.key ? label : `${label} (${tag.key})`));
	const available = choices.length === 0 ? "No tags are accessible to this key." : `Accessible tags: ${choices.join(", ")}.`;
	return fail("not_found", `No accessible tag matches "${text}". ${available}`, "Call logwell_get_overview to see accessible tags.", { choices });
}

// -- logwell_get_overview -------------------------------------------------------------

const OVERVIEW_FIELDS = new Set(["list"]);

function toOverviewTags(nodes: readonly TagNode[], visibleTags: ReadonlyMap<string, Tag>): OverviewTagItem[] {
	const items = nodes.map((node) => ({
		key: node.key,
		label: tagLabel(visibleTags, node.key),
		openCount: node.count,
		children: toOverviewTags(node.children, visibleTags),
	}));
	// Tags with open tasks first, preserving alphabetical order within each group.
	return [...items.filter((t) => t.openCount > 0), ...items.filter((t) => t.openCount === 0)];
}

type Fitted<T> = { readonly item: T; readonly truncated: boolean } | null;

/** The first of `items` that fit, joined by commas, inside `maxBytes`. The last one may be trimmed by `fit`. */
function fitItems<T>(items: readonly T[], maxBytes: number, fit: (item: T, maxBytes: number) => Fitted<T>): { kept: T[]; lastTrimmed: boolean } {
	const kept: T[] = [];
	let bytes = 0;
	for (const item of items) {
		const comma = kept.length > 0 ? 1 : 0;
		const fitted = fit(item, maxBytes - bytes - comma);
		if (fitted === null) break;
		kept.push(fitted.item);
		if (fitted.truncated) return { kept, lastTrimmed: true };
		bytes += jsonBytes(fitted.item) + comma;
	}
	return { kept, lastTrimmed: false };
}

const fitWhole = <T>(item: T, maxBytes: number): Fitted<T> => (jsonBytes(item) <= maxBytes ? { item, truncated: false } : null);

/** Fits an item inside `maxBytes`, trimming its `parts` if the whole item is too large. `withParts` writes it with fewer. */
function fitItem<T, P>(item: T, maxBytes: number, parts: readonly P[], withParts: (kept: P[]) => T): Fitted<T> {
	const whole = fitWhole(item, maxBytes);
	if (whole !== null || parts.length === 0) return whole;
	const base = jsonBytes(withParts([]));
	if (base > maxBytes) return null;
	return { item: withParts(fitItems(parts, maxBytes - base, fitWhole).kept), truncated: true };
}

const fitOverviewList = (item: OverviewListItem, maxBytes: number) =>
	fitItem(item, maxBytes, item.sections, (sections) => ({ ...item, sections, sectionsTruncated: true, totalSections: item.sections.length }));

const fitOverviewTag = (item: OverviewTagItem, maxBytes: number) =>
	fitItem(item, maxBytes, item.children, (children) => ({ ...item, children, childrenTruncated: true, totalChildren: item.children.length }));

export function getOverviewTool(
	app: CheckpointApp,
	key: AccessKey,
	rawInput: unknown = {},
	options: ReadToolOptions = {},
): ToolCallResult<OverviewResult> {
	const checked = checkInputObject(rawInput, OVERVIEW_FIELDS);
	if (!checked.ok) return checked;

	const { state, index, scope } = readAccess(app, key, options);
	const allVisibleLists = app.categories.list().filter((c) => scope.canSeeList(c.id));

	let targetLists = allVisibleLists;
	let targetListIds = scope.listIds;
	let isAll = scope.allLists;
	const singleListRequested = checked.input.list !== undefined;
	if (singleListRequested) {
		const resolved = resolveVisibleList(checked.input.list, allVisibleLists);
		if (!resolved.ok) return resolved;
		targetLists = [resolved.list];
		targetListIds = new Set([resolved.list.id]);
		isAll = false;
	}

	const ctx = app.queryContext();
	const readOnly = app.store.readOnlyState !== null;
	const weekStart = WEEKDAY_LONG[ctx.weekStart].toLowerCase();
	const sidebar = sidebarCounts(state, ctx, index, { listIds: isAll ? undefined : targetListIds, overdue: true });
	const counts = {
		today: sidebar.today,
		overdue: sidebar.overdue ?? 0,
		upcoming: sidebar.upcoming,
		completed: sidebar.completed,
	};

	const allListItems: OverviewListItem[] = targetLists.map((c) => ({
		id: c.id,
		name: c.name,
		openCount: sidebar.categories.get(c.id) ?? 0,
		sections: app.sections.inList(c.id).map((s) => ({ id: s.id, name: s.name })),
	}));

	const visibleTags = scope.visibleTags();
	const allTagItems = toOverviewTags(tagTree(visibleTags.values(), sidebar.tags), visibleTags);

	const hint = singleListRequested
		? "Response reached the size limit. Use logwell_find_tasks with list or section to inspect tasks in smaller pages."
		: "Pass list to inspect one list in detail, or use logwell_find_tasks to filter tasks.";
	// "[]" around the lists takes two bytes.
	const fittedLists = fitItems(allListItems, OVERVIEW_LISTS_MAX_BYTES - 2, fitOverviewList);
	const lists = fittedLists.kept;
	let listsTruncated = lists.length < allListItems.length;
	let anySectionsTruncated = fittedLists.lastTrimmed;

	const buildResult = (keptLists: OverviewListItem[], keptTags: OverviewTagItem[], lTrunc: boolean, tTrunc: boolean, secTrunc: boolean): OverviewResult => {
		const truncated = lTrunc || tTrunc || secTrunc;
		return {
			today: ctx.today,
			displayZone: ctx.zone,
			weekStart,
			readOnly,
			counts,
			lists: keptLists,
			tags: keptTags,
			truncated,
			...(lTrunc ? { listsTruncated: true, totalLists: allListItems.length } : {}),
			...(tTrunc ? { tagsTruncated: true, totalTags: visibleTags.size } : {}),
			...(truncated ? { truncationHint: hint } : {}),
		};
	};

	// Measure base size with worst-case truncation fields included so tags fit cleanly inside 32 KB.
	const baseBytes = jsonBytes(buildResult(lists, [], listsTruncated, true, anySectionsTruncated));
	const fittedTags = fitItems(allTagItems, MAX_RESPONSE_BYTES - baseBytes, fitOverviewTag);
	const tags = fittedTags.kept;
	let tagsTruncated = fittedTags.lastTrimmed || tags.length < allTagItems.length;

	let result = buildResult(lists, tags, listsTruncated, tagsTruncated, anySectionsTruncated);
	while (jsonBytes(result) > MAX_RESPONSE_BYTES && tags.length > 0) {
		const last = tags[tags.length - 1]!;
		if (last.children.length > 0) {
			tags[tags.length - 1] = {
				...last,
				children: last.children.slice(0, -1),
				childrenTruncated: true,
				totalChildren: last.totalChildren ?? last.children.length,
			};
		} else {
			tags.pop();
		}
		tagsTruncated = true;
		result = buildResult(lists, tags, listsTruncated, tagsTruncated, anySectionsTruncated);
	}
	while (jsonBytes(result) > MAX_RESPONSE_BYTES && lists.length > 0) {
		const last = lists[lists.length - 1]!;
		if (last.sections.length > 0) {
			lists[lists.length - 1] = {
				...last,
				sections: last.sections.slice(0, -1),
				sectionsTruncated: true,
				totalSections: last.totalSections ?? last.sections.length,
			};
			anySectionsTruncated = true;
		} else {
			lists.pop();
			listsTruncated = true;
		}
		result = buildResult(lists, tags, listsTruncated, tagsTruncated, anySectionsTruncated);
	}
	return { ok: true, data: result };
}

// -- logwell_find_tasks ---------------------------------------------------------------

const FIND_FIELDS = new Set([
	"view",
	"query",
	"list",
	"section",
	"tag",
	"status",
	"date",
	"from",
	"to",
	"priorities",
	"quadrants",
	"sort",
	"detail",
	"limit",
	"cursor",
]);

type FindView = (typeof FIND_VIEWS)[number];
type FindDate = DateFilter | "this_week";
const PRIORITY_BY_NAME: ReadonlyMap<unknown, Priority> = new Map(PRIORITIES.map((p) => [PRIORITY_NAME[p], p]));

interface FindRow {
	readonly task: Task;
	readonly sortPrimary: string;
}

interface FindKey {
	readonly p: string;
	readonly sk: string;
	readonly ca: string;
	readonly id: ID;
}

interface CursorPayload extends FindKey {
	readonly v: 1;
	readonly sort: TaskSort;
	readonly view: FindView | null;
}

function rowKey(row: FindRow): FindKey {
	return {
		p: row.sortPrimary,
		sk: row.task.sortKey,
		ca: row.task.createdAt,
		id: row.task.id,
	};
}

function encodeCursor(row: FindRow, sort: TaskSort, view: FindView | null): string {
	const payload: CursorPayload = {
		v: 1,
		sort,
		view,
		...rowKey(row),
	};
	return encodeBase64Url(JSON.stringify(payload));
}

function decodeCursor(raw: string, sort: TaskSort, view: FindView | null): CursorPayload | null {
	try {
		const decoded = decodeBase64Url(raw);
		const parsed: unknown = JSON.parse(decoded);
		if (!isRecord(parsed)) return null;
		if (parsed.v !== 1 || parsed.sort !== sort || parsed.view !== view) return null;
		if (
			typeof parsed.p !== "string" ||
			typeof parsed.sk !== "string" ||
			typeof parsed.ca !== "string" ||
			typeof parsed.id !== "string"
		) {
			return null;
		}
		return parsed as unknown as CursorPayload;
	} catch {
		return null;
	}
}

function encodeBase64Url(text: string): string {
	return utf8Base64(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

function decodeBase64Url(token: string): string {
	const padded = token.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (token.length % 4)) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return new TextDecoder().decode(bytes);
}

function compareFindKeys(a: FindKey, b: FindKey, completedOrder: boolean): number {
	if (a.p !== b.p) {
		return completedOrder ? (a.p < b.p ? 1 : -1) : a.p < b.p ? -1 : 1;
	}
	if (a.sk !== b.sk) return a.sk < b.sk ? -1 : 1;
	if (a.ca !== b.ca) return a.ca < b.ca ? -1 : 1;
	return compareSortKeys(a.id, b.id);
}

function compareFindRows(a: FindRow, b: FindRow, completedOrder: boolean): number {
	return compareFindKeys(rowKey(a), rowKey(b), completedOrder);
}

function isAfterCursor(row: FindRow, cursor: CursorPayload, completedOrder: boolean): boolean {
	return compareFindKeys(rowKey(row), cursor, completedOrder) > 0;
}

function makeFindRow(task: Task, sort: TaskSort, completedOrder: boolean, ctx: QueryContext): FindRow {
	if (completedOrder) return { task, sortPrimary: task.completedAt ?? "" };
	if (sort === "date") return { task, sortPrimary: dateSortValue(task, ctx.zone) };
	return { task, sortPrimary: sort === "priority" ? String(priorityRank(task.priority)) : "" };
}

function formatSummaryItem(task: Task, state: DbData, ctx: QueryContext, visibleTags: ReadonlyMap<string, Tag>): TaskSummaryItem {
	const list = state.categories.get(task.categoryId);
	const section = task.sectionId === null ? undefined : state.sections.get(task.sectionId);
	const parent = task.parentId === null ? undefined : state.tasks.get(task.parentId);
	return {
		id: task.id,
		title: task.title,
		status: task.status,
		listId: task.categoryId,
		listName: list?.name ?? INBOX_NAME,
		sectionId: section?.id ?? null,
		sectionName: section?.name ?? null,
		parentId: task.parentId,
		parentTitle: parent?.title ?? null,
		priority: PRIORITY_NAME[task.priority],
		schedule: task.scheduled,
		deadline: task.deadline,
		isOverdue: isOverdue(task, ctx),
		isRepeating: task.repeat !== null,
		tags: task.tagKeys.filter((k) => visibleTags.has(k)).map((k) => ({ key: k, label: tagLabel(visibleTags, k) })),
	};
}

function formatDetailedItem(
	task: Task,
	state: DbData,
	ctx: QueryContext,
	visibleTags: ReadonlyMap<string, Tag>,
	getSubtaskCount: (id: ID) => number,
): TaskDetailedItem {
	const summary = formatSummaryItem(task, state, ctx, visibleTags);
	const own = shownRepeat(task);
	return {
		...summary,
		plannedDurationMin: task.plannedDurationMin,
		urgent: task.urgent,
		important: task.important,
		quadrant: quadrantOf(task),
		subtaskCount: getSubtaskCount(task.id),
		notePath: task.descriptionNote?.path ?? null,
		repeatSummary: own === null ? null : describeRule(own),
		// A repeating task stands for the date its repeat starts on, wherever it is now.
		currentOccurrence: task.repeat === null ? null : dateSpecWallDate(task.repeat.start),
		createdAt: task.createdAt,
		modifiedAt: task.modifiedAt,
		completedAt: task.completedAt,
	};
}

function pickCandidates(
	state: DbData,
	filter: TaskFilter,
	view: FindView | null,
	sectionId: ID | null | undefined,
	tagKey: string | null,
	dateMode: FindDate,
	scope: KeyScope,
	sort: TaskSort,
	index?: TaskIndex,
): { tasks: Iterable<Task>; presorted: boolean } {
	if (index === undefined) return { tasks: state.tasks.values(), presorted: false };

	const datedDate = dateMode === "overdue" || dateMode === "today" || dateMode === "next7" || dateMode === "this_week" || dateMode === "range";
	const within: TaskSubset | undefined = view === "today" || view === "upcoming" || datedDate ? "dated" : undefined;

	// Single-list manual-order queries reuse the index's maintained sort order when no narrower set beats it.
	if (
		filter.categoryIds.length === 1 &&
		sort === "manual" &&
		view !== "completed" &&
		within === undefined &&
		(sectionId === undefined || sectionId === null) &&
		tagKey === null &&
		filter.status !== "completed"
	) {
		const listId = filter.categoryIds[0]!;
		const listView = listId === INBOX_ID ? ({ kind: "inbox" } as const) : ({ kind: "category", id: listId } as const);
		const ordered = index.candidates(state, listView);
		if (ordered !== undefined) return { tasks: ordered, presorted: index.candidatesInOrder(listView) };
	}

	const candidates = index.filterCandidates(
		state,
		{
			categoryIds: filter.categoryIds,
			tagKeys: tagKey === null ? [] : [tagKey],
			tagMode: "any",
			status: filter.status,
			sectionId: sectionId ?? undefined,
			includeChildTags: true,
		},
		within,
	);
	if (candidates !== undefined) return { tasks: candidates, presorted: false };

	// Fallback to view candidates when the index's filterCandidates share threshold skipped an otherwise bounded view.
	if (view === "today" || view === "upcoming" || view === "inbox" || view === "completed") {
		const viewCandidates = index.candidates(state, { kind: view });
		if (viewCandidates !== undefined) return { tasks: viewCandidates, presorted: index.candidatesInOrder({ kind: view }) };
	}
	if (!scope.allLists && scope.listIds.size === 1) {
		const only = [...scope.listIds][0]!;
		const listView = only === INBOX_ID ? ({ kind: "inbox" } as const) : ({ kind: "category", id: only } as const);
		const ordered = index.candidates(state, listView);
		if (ordered !== undefined) return { tasks: ordered, presorted: index.candidatesInOrder(listView) };
	}
	return { tasks: state.tasks.values(), presorted: false };
}

interface FindInput {
	readonly view: FindView | null;
	readonly query: string;
	readonly status: StatusFilter;
	readonly date: FindDate;
	readonly from: LocalDate | null;
	readonly to: LocalDate | null;
	readonly priorities: Priority[];
	readonly quadrants: Quadrant[];
	readonly sort: TaskSort;
	readonly detail: (typeof FIND_DETAILS)[number];
	readonly limit: number;
	readonly cursor: CursorPayload | null;
}

/** Checks every input that needs no data. The first wrong one, in this order, is the error. */
function readFindInput(input: Record<string, unknown>): Checked<FindInput> {
	const view = readWord(input.view, FIND_VIEWS, null, 'view must be "today", "upcoming", "inbox", or "completed".', "Pass one of those views or omit view.");
	if (!view.ok) return view;

	let query = "";
	if (input.query !== undefined) {
		if (typeof input.query !== "string" || input.query.length > MAX_QUERY_LENGTH) {
			return fail("invalid_input", `query must be a string of at most ${MAX_QUERY_LENGTH} characters.`, "Shorten the search text.");
		}
		query = input.query;
	}

	const unsetStatus = view.value === "completed" ? "completed" : "open";
	const status = readWord(input.status, FIND_STATUSES, unsetStatus, 'status must be "open", "completed", or "all".', "Pass a valid status or omit it.");
	if (!status.ok) return status;

	const dateWords = 'date must be "any", "overdue", "today", "next7", "this_week", "none", or "range".';
	const date = readWord(input.date, FIND_DATES, "any", dateWords, "Pass a valid date filter.");
	if (!date.ok) return date;

	let from: LocalDate | null = null;
	let to: LocalDate | null = null;
	if (input.from !== undefined) {
		if (date.value !== "range") return fail("invalid_input", 'from is only valid when date is "range".', 'Set date to "range" or omit from.');
		if (!isValidLocalDate(input.from)) return fail("invalid_input", "from must be a valid YYYY-MM-DD date.", "Pass a date like 2026-12-24.");
		from = input.from;
	}
	if (input.to !== undefined) {
		if (date.value !== "range") return fail("invalid_input", 'to is only valid when date is "range".', 'Set date to "range" or omit to.');
		if (!isValidLocalDate(input.to)) return fail("invalid_input", "to must be a valid YYYY-MM-DD date.", "Pass a date like 2026-12-31.");
		to = input.to;
	}
	if (date.value === "range" && from === null && to === null) {
		return fail("invalid_input", 'date="range" requires from, to, or both.', "Pass from and/or to as YYYY-MM-DD dates.");
	}
	if (from !== null && to !== null && from > to) {
		return fail("invalid_input", `from (${from}) must be on or before to (${to}).`, "Swap or correct the date range.");
	}

	const priorities = readValues(
		input.priorities,
		(name) => PRIORITY_BY_NAME.get(name),
		"priority",
		['priorities must be an array of "none", "high", "medium", or "low".', "Pass an array of priority names."],
		'Use "high", "medium", "low", or "none".',
	);
	if (!priorities.ok) return priorities;

	const quadrantNames = 'Use "urgent-important", "important", "urgent", or "neither".';
	const quadrants = readValues(
		input.quadrants,
		(name) => QUADRANT_ORDER.find((q) => q === name),
		"quadrant",
		["quadrants must be an array of quadrant names.", quadrantNames],
		quadrantNames,
	);
	if (!quadrants.ok) return quadrants;

	const sort = readWord(input.sort, FIND_SORTS, "manual", 'sort must be "manual", "date", or "priority".', "Pass a valid sort value.");
	if (!sort.ok) return sort;

	const detail = readWord(input.detail, FIND_DETAILS, "short", 'detail must be "short" or "detailed".', 'Pass "short" or "detailed".');
	if (!detail.ok) return detail;

	let limit = DEFAULT_LIMIT;
	if (input.limit !== undefined) {
		if (typeof input.limit !== "number" || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > MAX_LIMIT) {
			return fail("invalid_input", `limit must be a whole number from 1 to ${MAX_LIMIT}.`, `Pass a limit between 1 and ${MAX_LIMIT}.`);
		}
		limit = input.limit;
	}

	let cursor: CursorPayload | null = null;
	if (input.cursor !== undefined) {
		if (typeof input.cursor !== "string" || input.cursor === "") {
			return fail("invalid_input", "cursor must be a non-empty string from a previous response.", "Omit cursor to start from the first page.");
		}
		cursor = decodeCursor(input.cursor, sort.value, view.value);
		if (cursor === null) {
			return fail("invalid_input", "Invalid or mismatched cursor.", "Omit cursor to start from the first page, or keep the same view and sort.");
		}
	}

	return {
		ok: true,
		value: {
			view: view.value,
			query,
			status: status.value,
			date: date.value,
			from,
			to,
			priorities: priorities.value,
			quadrants: quadrants.value,
			sort: sort.value,
			detail: detail.value,
			limit,
			cursor,
		},
	};
}

/** What `list`, `section` and `tag` name among what the key may see. */
interface FindPlace {
	readonly list: Category | null;
	/** Set when a section was asked for. A null `sectionId` means tasks without one. */
	readonly section: { readonly sectionId: ID | null; readonly listId: ID | null } | null;
	readonly tag: string | null;
}

/** Finds the list, section and tag, and refuses the Inbox view to a key without the Inbox. */
function findPlace(input: Record<string, unknown>, view: FindView | null, app: CheckpointApp, state: DbData, scope: KeyScope): Checked<FindPlace> {
	if (view === "inbox" && !scope.canSeeList(INBOX_ID)) {
		return fail("not_found", "Inbox is not accessible to this key.", "Call logwell_get_overview to see accessible lists.");
	}

	const visibleLists = app.categories.list().filter((c) => scope.canSeeList(c.id));
	let list: Category | null = null;
	if (input.list !== undefined) {
		const match = resolveVisibleList(input.list, visibleLists);
		if (!match.ok) return match;
		list = match.list;
	}

	let section: FindPlace["section"] = null;
	if (input.section !== undefined) {
		const found = resolveVisibleSection(input.section, list, visibleLists, state);
		if (!found.ok) return found;
		section = found.match.kind === "none" ? { sectionId: null, listId: null } : { sectionId: found.match.section.id, listId: found.match.list.id };
	}

	let tag: string | null = null;
	if (input.tag !== undefined) {
		const match = resolveVisibleTag(input.tag, scope.visibleTags());
		if (!match.ok) return match;
		tag = match.key;
	}

	return { ok: true, value: { list, section, tag } };
}

/** The tasks that match, in page order, from the cursor on. */
function collectRows(
	state: DbData,
	index: TaskIndex | undefined,
	scope: KeyScope,
	ctx: QueryContext,
	input: FindInput,
	place: FindPlace,
): FindRow[] {
	const { view, query, date, sort, cursor } = input;
	const { list, section, tag } = place;

	const filterDate: Pick<TaskFilter, "date" | "from" | "to"> =
		date === "this_week"
			? (() => {
					const { start, end } = thisWeekRange(ctx);
					return { date: "range" as const, from: start, to: end };
				})()
			: { date, from: input.from, to: input.to };

	const sectionListId = section?.listId ?? null;
	const categoryIds: ID[] =
		list !== null
			? [list.id]
			: sectionListId !== null
				? [sectionListId]
				: view === "inbox"
					? [INBOX_ID]
					: scope.allLists
						? []
						: [...scope.listIds];

	const filter: TaskFilter = {
		...emptyFilter(view === "completed" ? "completed" : input.status),
		...filterDate,
		categoryIds,
		priorities: input.priorities,
		quadrants: input.quadrants,
		sort,
	};

	const completedOrder = view === "completed" && sort === "manual";
	const { tasks: candidates, presorted } = pickCandidates(state, filter, view, section?.sectionId, tag, date, scope, sort, index);

	const rows: FindRow[] = [];
	const tagScope = tag === null ? null : ({ kind: "tag", key: tag } as const);
	const viewScope = view === "today" || view === "upcoming" || view === "inbox" ? ({ kind: view } as const) : null;

	for (const task of candidates) {
		if (!scope.canSeeTask(task)) continue;
		if (section !== null && task.sectionId !== section.sectionId) continue;
		if (tagScope !== null && !inViewScope(task, tagScope, ctx)) continue;
		if (viewScope !== null && !(isOpen(task) ? inViewScope(task, viewScope, ctx) : inCompletedScope(task, viewScope, ctx))) continue;
		if (!passesFilter(task, filter, query, ctx)) continue;
		rows.push(makeFindRow(task, sort, completedOrder, ctx));
	}

	if (!presorted || completedOrder || sort !== "manual") {
		rows.sort((a, b) => compareFindRows(a, b, completedOrder));
	}

	return cursor === null ? rows : rows.filter((r) => isAfterCursor(r, cursor, completedOrder));
}

/** One page of `rows`: as many as the limit and the size limit allow, and the cursor to go on from. */
function buildPage(
	rows: readonly FindRow[],
	input: FindInput,
	head: Pick<FindTasksResult, "today" | "displayZone" | "readOnly">,
	format: (task: Task) => TaskSummaryItem | TaskDetailedItem,
): FindTasksResult {
	const { sort, view, limit } = input;
	const hint = "Response reached the 32 KB limit. Pass nextCursor for the next page, or narrow your filter or use detail=\"short\".";
	const buildEnvelope = (
		items: (TaskSummaryItem | TaskDetailedItem)[],
		hasMore: boolean,
		nextCursor: string | null,
		truncated: boolean,
	): FindTasksResult => ({
		...head,
		items,
		hasMore,
		nextCursor,
		truncated,
		...(truncated ? { truncationHint: hint } : {}),
	});

	// Reserve budget for the envelope including a realistic cursor and truncationHint.
	const worstCursor = rows.length > 0 ? encodeCursor(rows[0]!, sort, view) : "";
	const envelopeBytes = jsonBytes(buildEnvelope([], true, worstCursor + "00000000", true));

	const items: (TaskSummaryItem | TaskDetailedItem)[] = [];
	const keptRows: FindRow[] = [];
	let itemsBytes = 0;
	let truncated = false;

	for (const row of rows.slice(0, limit)) {
		const formatted = format(row.task);
		const itemBytes = jsonBytes(formatted) + (items.length > 0 ? 1 : 0);
		if (items.length > 0 && envelopeBytes + itemsBytes + itemBytes > MAX_RESPONSE_BYTES) {
			truncated = true;
			break;
		}
		items.push(formatted);
		keptRows.push(row);
		itemsBytes += itemBytes;
	}

	let hasMore = truncated || rows.length > keptRows.length;
	let nextCursor = hasMore && keptRows.length > 0 ? encodeCursor(keptRows[keptRows.length - 1]!, sort, view) : null;
	let result = buildEnvelope(items, hasMore, nextCursor, truncated);

	while (jsonBytes(result) > MAX_RESPONSE_BYTES && items.length > 1) {
		items.pop();
		keptRows.pop();
		truncated = true;
		hasMore = true;
		nextCursor = encodeCursor(keptRows[keptRows.length - 1]!, sort, view);
		result = buildEnvelope(items, hasMore, nextCursor, truncated);
	}

	return result;
}

export function findTasksTool(
	app: CheckpointApp,
	key: AccessKey,
	rawInput: unknown = {},
	options: ReadToolOptions = {},
): ToolCallResult<FindTasksResult> {
	const checked = checkInputObject(rawInput, FIND_FIELDS);
	if (!checked.ok) return checked;
	const read = readFindInput(checked.input);
	if (!read.ok) return read;
	const input = read.value;

	const { state, index, scope } = readAccess(app, key, options);
	const found = findPlace(checked.input, input.view, app, state, scope);
	if (!found.ok) return found;

	const ctx = app.queryContext();
	// An empty key scope, or the impossible AND of view="completed" with status="open", returns no tasks.
	const nothing = scope.listIds.size === 0 || (input.view === "completed" && input.status === "open");
	const rows = nothing ? [] : collectRows(state, index, scope, ctx, input, found.value);

	const visibleTags = scope.visibleTags();
	// Counted only for detailed items without an index.
	let subtasks: ReturnType<typeof subtaskCounts> | null = null;
	const getSubtaskCount = (id: ID): number => {
		if (index !== undefined) return index.subtaskTotal(id);
		subtasks ??= subtaskCounts(state.tasks.values());
		return subtasks.get(id)?.total ?? 0;
	};
	const format = (task: Task) =>
		input.detail === "detailed"
			? formatDetailedItem(task, state, ctx, visibleTags, getSubtaskCount)
			: formatSummaryItem(task, state, ctx, visibleTags);

	const head = { today: ctx.today, displayZone: ctx.zone, readOnly: app.store.readOnlyState !== null };
	return { ok: true, data: buildPage(rows, input, head, format) };
}

// -- logwell_get_task -----------------------------------------------------------------

const GET_TASK_FIELDS = new Set(["task_id"]);

export function getTaskTool(
	app: CheckpointApp,
	key: AccessKey,
	rawInput: unknown = {},
	options: ReadToolOptions = {},
): ToolCallResult<TaskDetailResult> {
	const checked = checkInputObject(rawInput, GET_TASK_FIELDS);
	if (!checked.ok) return checked;
	const rawId = checked.input.task_id;
	if (typeof rawId !== "string" || normalizedText(rawId) === "") {
		return fail("invalid_input", "task_id is required and must be a non-empty string.", "Pass a task ID from logwell_find_tasks.");
	}

	const { state, index, scope } = readAccess(app, key, options);
	const task = state.tasks.get(normalizedText(rawId));
	if (task === undefined || !scope.canSeeTask(task)) {
		return fail("not_found", `Task "${normalizedText(rawId)}" was not found.`, "Call logwell_find_tasks to find accessible task IDs.");
	}

	const ctx = app.queryContext();
	const readOnly = app.store.readOnlyState !== null;
	const visibleTags = scope.visibleTags();

	const allSubtasks = index?.subtasksOf(state, task.id) ?? subtasksOf(state.tasks.values(), task.id);
	const detailed = formatDetailedItem(task, state, ctx, visibleTags, () => allSubtasks.length);

	const note = task.descriptionNote;
	const noteExists = note !== null && app.tasks.noteExists(note.path);

	let repeat: TaskRepeatDetail | null = null;
	if (task.repeat !== null) {
		// Always open. It moved when it is not where its repeat starts.
		const own = shownRepeat(task)!;
		const { start } = task.repeat;
		repeat = {
			active: true,
			summary: describeRule(own),
			currentOccurrence: dateSpecWallDate(start),
			movedFrom: sameDateSpec(task.scheduled, start) ? null : start,
			rule: own.rule,
			end: own.end,
		};
	}

	const buildTaskResult = (
		keptSubtasks: { readonly id: ID; readonly title: string; readonly status: TaskStatus }[],
		truncated: boolean,
	): TaskDetailResult => ({
		today: ctx.today,
		displayZone: ctx.zone,
		readOnly,
		task: {
			...detailed,
			subtasks: keptSubtasks,
			noteExists,
			repeat,
		},
		truncated,
		...(truncated
			? {
					truncationHint: `Showing ${keptSubtasks.length} of ${allSubtasks.length} subtasks to stay within the size limit. Use logwell_find_tasks to inspect remaining tasks.`,
				}
			: {}),
	});

	const cappedSubtasks = allSubtasks.slice(0, MAX_SUBTASKS).map((st) => ({ id: st.id, title: st.title, status: st.status }));
	const baseBytes = jsonBytes(buildTaskResult([], true));
	const subtasks = fitItems(cappedSubtasks, MAX_RESPONSE_BYTES - baseBytes, fitWhole).kept;
	let truncated = subtasks.length < allSubtasks.length;

	let result = buildTaskResult(subtasks, truncated);
	while (jsonBytes(result) > MAX_RESPONSE_BYTES && subtasks.length > 0) {
		subtasks.pop();
		truncated = true;
		result = buildTaskResult(subtasks, truncated);
	}

	return { ok: true, data: result };
}

// -- Dispatch metadata ----------------------------------------------------------------

export type ToolName =
	| "logwell_get_overview"
	| "logwell_find_tasks"
	| "logwell_get_task"
	| "logwell_create_task"
	| "logwell_update_task"
	| "logwell_set_task_done"
	| "logwell_move_repeat_date"
	| "logwell_trash_task"
	| "logwell_create_tag";

/** Short user-facing label for every tool name, shown in Recent activity. */
export const TOOL_LABELS: Readonly<Record<ToolName, string>> = {
	logwell_get_overview: "Read lists and counts",
	logwell_find_tasks: "Search tasks",
	logwell_get_task: "Read one task",
	logwell_create_task: "Create task",
	logwell_update_task: "Edit task",
	logwell_set_task_done: "Change task status",
	logwell_move_repeat_date: "Move repeat date",
	logwell_trash_task: "Move task to Trash",
	logwell_create_tag: "Create tag",
};

/** Returns the human-readable label for a tool name, falling back to the raw name if unknown. */
export function toolDisplayLabel(name: string): string {
	return Object.hasOwn(TOOL_LABELS, name) ? TOOL_LABELS[name as ToolName] : name;
}

const TOOL_SCOPES: ReadonlyMap<string, RateBucket> = new Map<ToolName, RateBucket>([
	["logwell_get_overview", "read"],
	["logwell_find_tasks", "read"],
	["logwell_get_task", "read"],
	["logwell_create_task", "write"],
	["logwell_update_task", "write"],
	["logwell_set_task_done", "write"],
	["logwell_move_repeat_date", "write"],
	["logwell_trash_task", "trash"],
	["logwell_create_tag", "write"],
]);

/** Looks up the permission and rate-limit scope for a Logwell tool name, or undefined if unknown. */
export function lookupToolScope(name: string): RateBucket | undefined {
	return TOOL_SCOPES.get(name);
}

/** Whether a key's permissions cover a tool's required scope. */
export function canKeyUseScope(key: Pick<AccessKey, "access" | "trash">, scope: RateBucket): boolean {
	if (scope === "read") return true;
	if (scope === "write") return key.access === "write";
	return key.access === "write" && key.trash;
}

/** Lists available tools for `key` in fixed order. Only the three read tools are currently enabled. */
export function listToolsForKey(key: Pick<AccessKey, "access" | "trash">): readonly McpToolDefinition[] {
	return READ_TOOL_DEFINITIONS.filter((tool) => {
		const scope = TOOL_SCOPES.get(tool.name);
		return scope !== undefined && canKeyUseScope(key, scope);
	});
}

/** Runs one of the read tools and returns its result alongside the affected task ID (when applicable). */
export function runReadTool(
	app: CheckpointApp,
	key: AccessKey,
	name: string,
	args: unknown,
): { readonly result: ToolCallResult<unknown>; readonly taskId: ID | null } {
	if (name === "logwell_get_overview") {
		return { result: getOverviewTool(app, key, args), taskId: null };
	}
	if (name === "logwell_find_tasks") {
		return { result: findTasksTool(app, key, args), taskId: null };
	}
	if (name === "logwell_get_task") {
		const result = getTaskTool(app, key, args);
		return { result, taskId: result.ok ? result.data.task.id : null };
	}
	return {
		result: fail("forbidden_scope", `Tool "${name}" is not available in this version of Logwell.`, "Call tools/list to see available tools."),
		taskId: null,
	};
}
