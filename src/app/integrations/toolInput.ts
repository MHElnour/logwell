import { sectionsOfList } from "../../domain/sections";
import { resolveTagName, tagNamesOf, tagsByLabel } from "../../domain/tags";
import { categoryNameKey, listsInSidebarOrder, resolveListName } from "../../domain/tasks";
import { normalizedText } from "../../domain/text";
import { type Category, type ID, PRIORITIES, PRIORITY_NAME, type Priority, type Tag, type Task, isRecord } from "../../domain/types";
import type { DbData } from "../../persistence/schema";
import type { KeyScope, ToolErrorCode } from "./keys";

// What the tools that read and the ones that change share: the errors of a tool, checking its input, finding what it
// names among what the key may see, and keeping an answer inside the size limit.

export const MAX_RESPONSE_BYTES = 32 * 1024;
export const MAX_CHOICES_IN_ERROR = 50;

const UTF8 = new TextEncoder();
export const jsonBytes = (value: unknown): number => UTF8.encode(JSON.stringify(value)).length;

export interface ToolError {
	readonly code: ToolErrorCode;
	readonly message: string;
	readonly nextStep: string;
	readonly retryable: boolean;
	readonly details?: Record<string, unknown>;
}

export type ToolFailure = { readonly ok: false; readonly error: ToolError };
export type ToolCallResult<T> = { readonly ok: true; readonly data: T } | ToolFailure;

/** A value that was checked, or the error to answer with. */
export type Checked<T> = { readonly ok: true; readonly value: T } | ToolFailure;

export function fail(code: ToolErrorCode, message: string, nextStep: string, details?: Record<string, unknown>): ToolFailure {
	return { ok: false, error: details === undefined ? { code, message, nextStep, retryable: false } : { code, message, nextStep, retryable: false, details } };
}

export function checkInputObject(raw: unknown, schema: Record<string, unknown>): Checked<Record<string, unknown>> {
	const allowed = Object.keys(schema.properties as object);
	if (!isRecord(raw)) {
		return fail("invalid_input", "Arguments must be a JSON object.", "Pass an object matching the tool's input fields.");
	}
	const unknown = Object.keys(raw).filter((k) => !allowed.includes(k));
	if (unknown.length > 0) {
		return fail("invalid_input", `Unknown field(s): ${unknown.join(", ")}.`, `Remove unknown fields. Allowed: ${allowed.join(", ")}.`, { unknown });
	}
	return { ok: true, value: raw };
}

/** `raw` when it is one of `words`; `unset` when it was not passed. */
export function readWord<W extends string, U extends W | null>(raw: unknown, words: readonly W[], unset: U, message: string, nextStep: string): Checked<W | U> {
	if (raw === undefined) return { ok: true, value: unset };
	const word = words.find((w) => w === raw);
	return word === undefined ? fail("invalid_input", message, nextStep) : { ok: true, value: word };
}

export const PRIORITY_BY_NAME: ReadonlyMap<unknown, Priority> = new Map(PRIORITIES.map((p) => [PRIORITY_NAME[p], p]));

const TYPES: Readonly<Record<string, { readonly words: string; readonly has: (value: unknown) => boolean }>> = {
	string: { words: "text", has: (v) => typeof v === "string" },
	integer: { words: "a whole number", has: Number.isInteger },
	boolean: { words: "true or false", has: (v) => typeof v === "boolean" },
	array: { words: "a list", has: Array.isArray },
	object: { words: "an object", has: isRecord },
	null: { words: "null", has: (v) => v === null },
};

/**
 * What is wrong with the shape of `value`, the first thing only, or null: a type, a word, a field that is missing or
 * unknown. It reads what the input schemas use, where a `oneOf` lists objects told apart by their `kind`, and maybe null.
 * Whether a value makes sense (a range, a date) is for the services.
 */
export function shapeProblem(value: unknown, schema: Record<string, unknown>, name = ""): string | null {
	const called = name === "" ? "It" : name;
	if (Array.isArray(schema.oneOf)) {
		const forms = schema.oneOf as { type: string; properties?: { kind: { const: string } } }[];
		const form = forms.find((f) => (f.type === "null" ? value === null : isRecord(value) && f.properties?.kind.const === value.kind));
		if (form !== undefined) return shapeProblem(value, form, name);
		return `${called} must have a kind, one of: ${forms.flatMap((f) => f.properties?.kind.const ?? []).join(", ")}.`;
	}
	const types = [schema.type].flat() as string[];
	if (!types.some((t) => TYPES[t]!.has(value))) return `${called} must be ${types.map((t) => TYPES[t]!.words).join(" or ")}.`;
	if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${called} must be one of: ${schema.enum.join(", ")}.`;
	if (Array.isArray(value)) return firstProblem(value, (item, i) => shapeProblem(item, schema.items as Record<string, unknown>, `${name}[${i}]`));
	if (!isRecord(value)) return null;
	const checked = checkInputObject(value, schema);
	if (!checked.ok) return `${checked.error.message} ${checked.error.nextStep}`;
	const fields = schema.properties as Record<string, Record<string, unknown>>;
	const path = (field: string) => (name === "" ? field : `${name}.${field}`);
	const missing = ((schema.required ?? []) as string[]).find((field) => value[field] === undefined);
	if (missing !== undefined) return `${path(missing)} is required.`;
	return firstProblem(Object.entries(value), ([field, v]) => shapeProblem(v, fields[field]!, path(field)));
}

function firstProblem<T>(items: readonly T[], problemOf: (item: T, i: number) => string | null): string | null {
	for (const [i, item] of items.entries()) {
		const problem = problemOf(item, i);
		if (problem !== null) return problem;
	}
	return null;
}

/** The lists the key may see, in sidebar order. */
export function listsInScope(state: DbData, scope: KeyScope): Category[] {
	return listsInSidebarOrder(state.categories.values()).filter((c) => scope.canSeeList(c.id));
}

/** The names and IDs an error offers to choose from. */
const namedChoices = (items: readonly { readonly name: string; readonly id: ID }[]): string[] => items.slice(0, MAX_CHOICES_IN_ERROR).map((x) => `${x.name} (${x.id})`);

export function resolveVisibleList(raw: unknown, visibleLists: readonly Category[]): Checked<Category> {
	if (typeof raw !== "string" || normalizedText(raw) === "") {
		return fail("invalid_input", "List must be a non-empty list ID or name.", "Pass a list ID or name from logwell_get_overview.");
	}
	const text = normalizedText(raw);
	const byId = visibleLists.find((l) => l.id === text);
	if (byId !== undefined) return { ok: true, value: byId };

	const match = resolveListName(visibleLists, text);
	if (match.kind === "one") return { ok: true, value: match.list };
	if (match.kind === "several") {
		const choices = namedChoices(match.lists);
		return fail("invalid_input", `"${text}" matches several lists: ${choices.join(", ")}.`, "Use the exact list name or its ID.", { choices });
	}
	const choices = namedChoices(visibleLists);
	const available = choices.length === 0 ? "No lists are accessible to this key." : `Accessible lists: ${choices.join(", ")}.`;
	return fail("not_found", `No accessible list matches "${text}". ${available}`, "Call logwell_get_overview to see accessible lists.", { choices });
}

/** What `section` asks for. A null `sectionId` means tasks without one. */
export interface SectionFilter {
	readonly sectionId: ID | null;
	readonly listId: ID | null;
}

const NO_SECTION: SectionFilter = { sectionId: null, listId: null };

/** Finds `raw` among the sections of `list`, or of every visible list without one: by ID, exact name, then loose name. */
export function resolveVisibleSection(raw: unknown, list: Category | null, visibleLists: readonly Category[], state: DbData): Checked<SectionFilter> {
	if (raw === null) return { ok: true, value: NO_SECTION };
	if (typeof raw !== "string" || normalizedText(raw) === "") {
		return fail("invalid_input", 'Section must be "none", null, or a section ID or name.', "Pass a section ID or name from logwell_get_overview.");
	}
	const text = normalizedText(raw);
	if (text.toLowerCase() === "none") return { ok: true, value: NO_SECTION };

	const entries = (list === null ? visibleLists : [list]).flatMap((l) =>
		sectionsOfList(state.sections.values(), l.id).map((section) => ({ section, list: l, name: section.name })),
	);
	type Entry = (typeof entries)[number];
	const found = ({ section }: Entry): Checked<SectionFilter> => ({ ok: true, value: { sectionId: section.id, listId: section.categoryId } });
	// Without a list, a section is offered with its list's name.
	const choicesOf = (from: readonly Entry[]) =>
		namedChoices(from.map((e) => ({ id: e.section.id, name: list === null ? `${e.list.name} / ${e.name}` : e.name })));

	const byId = entries.find((e) => e.section.id === text);
	if (byId !== undefined) return found(byId);

	// Exact names first, so that two lists which share a section name are both offered.
	const exactKey = categoryNameKey(text);
	const exact = entries.filter((e) => e.section.nameKey === exactKey);
	if (list === null && exact.length > 1) {
		const choices = choicesOf(exact);
		return fail("invalid_input", `"${text}" matches sections in several lists: ${choices.join(", ")}.`, "Pass list alongside section, or use the section ID.", { choices });
	}
	if (exact[0] !== undefined) return found(exact[0]);

	const loose = resolveListName(entries, text);
	if (loose.kind === "one") return found(loose.list);
	if (loose.kind === "several") {
		const choices = choicesOf(loose.lists);
		return fail(
			"invalid_input",
			`"${text}" matches several sections${list === null ? "" : ` in ${list.name}`}: ${choices.join(", ")}.`,
			list === null ? "Pass list alongside section, or use the section ID." : "Use the exact section name or ID.",
			{ choices },
		);
	}
	const choices = choicesOf(entries);
	if (list === null) {
		const available = choices.length === 0 ? "No sections are accessible to this key." : `Accessible sections: ${choices.join(", ")}.`;
		return fail("not_found", `No accessible section matches "${text}". ${available}`, "Call logwell_get_overview to see accessible sections.", { choices });
	}
	const available = choices.length === 0 ? `${list.name} has no sections.` : `Sections in ${list.name}: ${choices.join(", ")}.`;
	return fail("not_found", `No section matches "${text}" in ${list.name}. ${available}`, "Pass a valid section name, ID, or \"none\".", { choices });
}

export function resolveVisibleTag(raw: unknown, visibleTags: ReadonlyMap<string, Tag>): Checked<string> {
	if (typeof raw !== "string" || normalizedText(raw) === "") {
		return fail("invalid_input", "Tag must be a non-empty tag key or name.", "Pass a tag key or name from logwell_get_overview.");
	}
	const text = normalizedText(raw);
	const resolved = resolveTagName(tagNamesOf(visibleTags), text);
	if (resolved !== null) return { ok: true, value: resolved };

	const choices = tagsByLabel(visibleTags)
		.slice(0, MAX_CHOICES_IN_ERROR)
		.map(({ tag, label }) => (label.toLowerCase() === tag.key ? label : `${label} (${tag.key})`));
	const available = choices.length === 0 ? "No tags are accessible to this key." : `Accessible tags: ${choices.join(", ")}.`;
	return fail("not_found", `No accessible tag matches "${text}". ${available}`, "Call logwell_get_overview to see accessible tags.", { choices });
}

/** The task with the ID `raw`, which came in `field`. */
export function resolveVisibleTask(raw: unknown, field: string, state: DbData, scope: KeyScope): Checked<Task> {
	if (typeof raw !== "string" || normalizedText(raw) === "") {
		return fail("invalid_input", `${field} is required and must be a non-empty string.`, "Pass a task ID from logwell_find_tasks.");
	}
	const id = normalizedText(raw);
	const task = state.tasks.get(id);
	if (task === undefined || !scope.canSeeTask(task)) {
		return fail("not_found", `Task "${id}" was not found.`, "Call logwell_find_tasks to find accessible task IDs.");
	}
	return { ok: true, value: task };
}

type Fitted<T> = { readonly item: T; readonly truncated: boolean } | null;

/** The first of `items` that fit, joined by commas, inside `maxBytes`. The last one may be trimmed by `fit`. */
export function fitItems<T>(items: readonly T[], maxBytes: number, fit: (item: T, maxBytes: number) => Fitted<T>): { kept: T[]; lastTrimmed: boolean } {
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

export const fitWhole = <T>(item: T, maxBytes: number): Fitted<T> => (jsonBytes(item) <= maxBytes ? { item, truncated: false } : null);

/** Fits an item inside `maxBytes`, trimming its `parts` if the whole item is too large. `withParts` writes it with fewer. */
export function fitItem<T, P>(item: T, maxBytes: number, parts: readonly P[], withParts: (kept: P[]) => T): Fitted<T> {
	const whole = fitWhole(item, maxBytes);
	if (whole !== null || parts.length === 0) return whole;
	const base = jsonBytes(withParts([]));
	if (base > maxBytes) return null;
	return { item: withParts(fitItems(parts, maxBytes - base, fitWhole).kept), truncated: true };
}
