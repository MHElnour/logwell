import { type OccurrenceContext, movesResolver, occurrenceRecordId } from "../../src/domain/recurrence";
import type { DateSpec, OccurrenceOverride, OccurrenceRecord, Recurrence, RepeatEnd, RepeatRule, Task, WeekStart } from "../../src/domain/types";

/** The `movesOf` of a context over these overrides; none by default. */
export const movesOf = (...overrides: OccurrenceOverride[]): OccurrenceContext["movesOf"] =>
	movesResolver({ occurrenceOverrides: new Map(overrides.map((o) => [occurrenceRecordId(o.taskId, o.occurrenceDate), o])) });

/** What the engine reads to tell which date is current: `today` seen from `zone`, with these moved dates. */
export const on = (today: string, weekStart: WeekStart = "MO", zone = "Europe/Berlin", moves: OccurrenceOverride[] = []): OccurrenceContext => ({ today, zone, weekStart, movesOf: movesOf(...moves) });

export const rule = (patch: Partial<RepeatRule> = {}): RepeatRule => ({
	freq: "daily",
	interval: 1,
	weekdays: null,
	monthly: null,
	afterCompletion: false,
	time: null,
	tz: null,
	...patch,
});

/** A series from `anchor`; `rules` is one rule (in force from the anchor) or [effectiveFrom, rule] pairs. */
export function series(
	anchor: string,
	rules: RepeatRule | [string, RepeatRule][],
	end: RepeatEnd = { kind: "never" },
	endedAt: string | null = null,
): Recurrence {
	const versions = Array.isArray(rules) ? rules.map(([effectiveFrom, r]) => ({ effectiveFrom, rule: r })) : [{ effectiveFrom: anchor, rule: rules }];
	return { anchor, versions, end, endedAt };
}

export function repeating<R extends Recurrence | null>(recurrence: R, patch: Partial<Omit<Task, "recurrence">> = {}): Task & { recurrence: R } {
	return {
		id: "t1",
		title: "Gym",
		descriptionNote: null,
		categoryId: "inbox",
		tagKeys: [],
		parentId: null,
		sectionId: null,
		scheduled: null,
		deadline: null,
		plannedDurationMin: null,
		urgent: false,
		important: false,
		priority: 0,
		status: recurrence?.endedAt ? "completed" : "open",
		completedAt: recurrence?.endedAt ?? null,
		sortKey: "V",
		createdAt: "2026-09-01T09:00:00.000Z",
		modifiedAt: "2026-09-01T09:00:00.000Z",
		...patch,
		recurrence,
		repeat: null,
	};
}

export function done(date: string, completedOn: string = date, taskId = "t1"): OccurrenceRecord {
	return { taskId, occurrenceDate: date, status: "done", resolvedAt: `${completedOn}T09:00:00.000Z`, auto: false, completedOn };
}

export function skipped(date: string, auto = false, taskId = "t1"): OccurrenceRecord {
	return { taskId, occurrenceDate: date, status: "skipped", resolvedAt: `${date}T09:00:00.000Z`, auto, completedOn: null };
}

/** The note linked to one day of a repeating task. */
export function noted(date: string, path = `${date}.md`, taskId = "t1"): OccurrenceOverride {
	return { taskId, occurrenceDate: date, note: { path, linkedAt: `${date}T08:00:00.000Z` }, modifiedAt: `${date}T08:00:00.000Z` };
}

/** One date of a repeating task moved to `to`, a day or a whole spec, without a note. */
export function movedDate(date: string, to: string | DateSpec, taskId = "t1"): OccurrenceOverride {
	return { taskId, occurrenceDate: date, note: null, movedTo: typeof to === "string" ? { kind: "date", date: to } : to, modifiedAt: `${date}T08:00:00.000Z` };
}

/** Every date from `from` to `to`, inclusive. */
export function dateRange(from: string, to: string): string[] {
	const out: string[] = [];
	for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
		out.push(new Date(t).toISOString().slice(0, 10));
	}
	return out;
}
