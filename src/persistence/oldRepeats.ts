import { completedDate } from "../domain/completed";
import type { QueryContext } from "../domain/queries";
import { nextFromCompletion, periodsAfter, type RepeatSeries, ruleSpec, seriesDates } from "../domain/recurrence";
import { compareSortKeys } from "../domain/sortKey";
import { addDays, dateSpecDate, instantDay, ZONE_SHIFT_DAYS } from "../domain/time";
import type { DateSpec, ID, Instant, LocalDate, OccurrenceOverride, OccurrenceRecord, Recurrence, ReopenedDate, RepeatRule, Task } from "../domain/types";
import type { DbData } from "./schema";

// Repeating tasks as files up to schema 8 store them, and where one stands: which of its dates is current. Only what the
// conversion to normal tasks (`repeatConversion.ts`, `seriesNotes.ts`) asks. The dates of a rule are those of
// `domain/recurrence.ts`.
//
// - A version is in force from its effectiveFrom until the next version; the first one is in force from the anchor
//   whatever its effectiveFrom. Every version counts its periods from the anchor.
// - Fixed mode: a date has arrived when the day it shows in the display zone is today or earlier. The current one is the
//   newest arrived date, unless it has a record; then a reopened date that still holds, else the first later date without
//   a record. So an unresolved date is missed as soon as the next one arrives, and the last date of a series stays current
//   until it is resolved. A record resolved before a move of the series (`anchoredAt`) of a date the rules do not give is
//   history: it is no arrived date.
// - Moved dates (`movedTo`): one date shown on another day. Its record, its count and the end date go by the date it was
//   moved from. It arrives on its own day or on the day it was moved to, whichever is first, and is missed once a later
//   date arrived and the day it was moved to is not ahead. "Later" goes by the day it was moved to, once that has come, so
//   a date moved far ahead of its day never holds back the dates between them. A series whose last date was left behind
//   that way does not end before it is resolved. A move is ignored when the rules no longer give its date and nothing is
//   recorded there.
// - After completion: the next date is the day of the most recently resolved record plus the interval, early or late; the
//   anchor before any record. When that date has a record already, it moves on by whole intervals to the first free one.
//   A moved series (`anchoredAt`) counts only from records resolved after the move. A later version applies from its own
//   start only, so there a date before it is raised to it. The open date stays current until a fixed date after it
//   arrives: a later after-completion version never replaces it.
// - Ends: `endedAt`, a completed task, a count reached or no date left before the end date. A missed date uses one of the
//   count's times.

/** What the dates of an old file depend on besides the clock: the display zone and the "Week starts on" setting. */
export type LoadCalendar = Pick<QueryContext, "zone" | "weekStart">;

/** The day the app would show, and its calendar. */
export type OldContext = LoadCalendar & Pick<QueryContext, "today">;

/** What one task has in the old collections, each in the order of its dates. */
export interface TaskDays {
	records: readonly OccurrenceRecord[];
	overrides: readonly OccurrenceOverride[];
}

export const NO_DAYS: TaskDays = { records: [], overrides: [] };

/** The stored id of a record, and of what a day has of its own: one of each per task and date. */
export function occurrenceRecordId(taskId: ID, date: LocalDate): string {
	return `${taskId}:${date}`;
}

const byDate = (a: { occurrenceDate: LocalDate }, b: { occurrenceDate: LocalDate }): number => compareSortKeys(a.occurrenceDate, b.occurrenceDate);

/** The days of every task that has any. */
export function daysByTask({ occurrenceRecords, occurrenceOverrides }: Pick<DbData, "occurrenceRecords" | "occurrenceOverrides">): ReadonlyMap<ID, TaskDays> {
	const byTask = new Map<ID, { records: OccurrenceRecord[]; overrides: OccurrenceOverride[] }>();
	const daysOf = (taskId: ID) => {
		let days = byTask.get(taskId);
		if (days === undefined) byTask.set(taskId, (days = { records: [], overrides: [] }));
		return days;
	};
	for (const r of occurrenceRecords.values()) daysOf(r.taskId).records.push(r);
	for (const o of occurrenceOverrides.values()) daysOf(o.taskId).overrides.push(o);
	for (const { records, overrides } of byTask.values()) {
		records.sort(byDate);
		overrides.sort(byDate);
	}
	return byTask;
}

// -- the rules of a series -----------------------------------------------------------

const LAST_DATE: LocalDate = "9999-12-31";

/** The rule in force on `date`: that of the last version from then or before, else the first one. */
export function ruleAt({ versions }: Recurrence, date: LocalDate): RepeatRule {
	return (versions.filter((v) => v.effectiveFrom <= date).at(-1) ?? versions[0]!).rule;
}

/** The days a version is in force, and the dates its rule gives. */
interface Span {
	from: LocalDate;
	last: LocalDate;
	series: RepeatSeries;
}

/** The versions that are in force on any day, in date order. A rule without a week start takes that of the setting. */
function spansOf({ anchor, versions, end }: Recurrence, { weekStart }: LoadCalendar): Span[] {
	return versions.flatMap(({ effectiveFrom, rule }, i) => {
		const from = i === 0 || effectiveFrom < anchor ? anchor : effectiveFrom;
		const next = versions[i + 1];
		const last = next === undefined ? LAST_DATE : addDays(next.effectiveFrom, -1);
		return last < from ? [] : [{ from, last, series: { rule: { ...rule, weekStart: rule.weekStart ?? weekStart }, anchor, end } }];
	});
}

/** The dates a version on fixed days gives from `from` on; none when it counts from completion. */
function* datesIn({ from: start, last, series }: Span, from: LocalDate): Generator<LocalDate> {
	if (series.rule.afterCompletion) return;
	for (const date of seriesDates(series, from < start ? start : from)) {
		if (date > last) return;
		yield date;
	}
}

/** The dates the rules on fixed days give before `to`, whatever is recorded. */
export function datesBefore(rec: Recurrence, to: LocalDate, ctx: LoadCalendar): LocalDate[] {
	const out: LocalDate[] = [];
	for (const span of spansOf(rec, ctx)) {
		for (const date of datesIn(span, span.from)) {
			if (date >= to) return out;
			out.push(date);
		}
	}
	return out;
}

/** Whether a record was resolved after `since` (always, without one). */
const isAfterMoment = (r: OccurrenceRecord, since: Instant | undefined): boolean => since === undefined || r.resolvedAt > since;

/** How many times a count end still allows: all records use one, or, for a task made to repeat again (`countFrom`), those resolved after that. */
export function timesLeft(count: number, { countFrom }: Recurrence, records: readonly OccurrenceRecord[]): number {
	return count - records.filter((r) => isAfterMoment(r, countFrom)).length;
}

/** The day a repeat counts from after completion: that of the record resolved last, a done one before a skipped one, then the later date. */
function countedFrom(records: readonly OccurrenceRecord[]): LocalDate | null {
	const order = (r: OccurrenceRecord) => `${r.resolvedAt} ${r.status === "done" ? 1 : 0} ${r.occurrenceDate}`;
	const last = records.reduce<OccurrenceRecord | null>((best, r) => (best === null || order(r) > order(best) ? r : best), null);
	return last === null ? null : (last.completedOn ?? last.occurrenceDate);
}

// -- where a series stands ------------------------------------------------------------

/** Where a series stands on a day. */
export interface Standing {
	/** The current date; null when nothing is left. */
	current: LocalDate | null;
	/** Whether the current date has arrived, and on which day: its own, or the one it was moved to when that is earlier. */
	arrivedOn: LocalDate | null;
	/** Whether `date` has no record and comes after the current one: only fixed dates do. */
	isComing: (date: LocalDate) => boolean;
}

/** The one place that decides which date is current; null when the series ended. */
function standing(rec: Recurrence, days: TaskDays, ctx: OldContext): Standing | null {
	const { records } = days;
	const { today, zone } = ctx;
	if (rec.endedAt !== null || (rec.end.kind === "count" && timesLeft(rec.end.count, rec, records) <= 0)) return null;
	const spans = spansOf(rec, ctx);
	const endDate = rec.end.kind === "date" ? rec.end.date : LAST_DATE;
	const recordOn = new Map(records.map((r) => [r.occurrenceDate, r]));
	const isGiven = (d: LocalDate) => spans.some((span) => d >= span.from && d <= span.last && datesIn(span, d).next().value === d);
	/** Whether the date of `r` belongs to the series: not one resolved before a move that its rules do not give. */
	const isOwn = (r: OccurrenceRecord) => isAfterMoment(r, rec.anchoredAt) || isGiven(r.occurrenceDate);
	const hasOwnIn = (span: Span) => records.some((r) => r.occurrenceDate >= span.from && r.occurrenceDate <= span.last && isOwn(r));

	// The open date of each version that counts from completion: none when the next version or the end date comes first, and
	// while an earlier one is still open, as only a fixed date between them starts another.
	const base = countedFrom(records.filter((r) => isAfterMoment(r, rec.anchoredAt)));
	let isWaiting = false;
	const after = spans.map((span, i) => {
		const { rule, anchor } = span.series;
		if (!rule.afterCompletion) {
			if (isWaiting && (datesIn(span, span.from).next().done !== true || hasOwnIn(span))) isWaiting = false;
			return null;
		}
		if (isWaiting) return null;
		let d = base === null ? anchor : periodsAfter(base, rule.freq, rule.interval);
		if (i > 0 && d < span.from) d = span.from;
		while (recordOn.has(d)) d = nextFromCompletion(rule, base ?? anchor, d);
		if (d > span.last || d > endDate) return null;
		isWaiting = true;
		return d;
	});
	/** The dates without a record from `from` on, whatever a count allows. Those that count from completion may lie before it. */
	function* datesLeft(from: LocalDate): Generator<LocalDate> {
		for (const [i, span] of spans.entries()) {
			if (span.last < from) continue;
			const d = after[i]!;
			if (d !== null) yield d;
			for (const n of datesIn(span, from)) if (!recordOn.has(n)) yield n;
		}
	}

	const horizon = addDays(today, ZONE_SHIFT_DAYS);
	/** The day a date shows by its rule. */
	const dayOf = (d: LocalDate) => dateSpecDate(ruleSpec(ruleAt(rec, d), d), zone);
	// The day of every moved date the series has. One resolved before the series moved is history: it settles its own day only.
	const isMovable = (d: LocalDate) => {
		const record = recordOn.get(d);
		return record === undefined ? after.includes(d) || isGiven(d) : isAfterMoment(record, rec.anchoredAt);
	};
	const moved = new Map(days.overrides.flatMap(({ occurrenceDate: d, movedTo }) => (movedTo === undefined || !isMovable(d) ? [] : [[d, dateSpecDate(movedTo, zone)]])));
	/** The last date a count allows; one past every date that is asked about is not looked for. */
	const limit = ((): LocalDate => {
		if (rec.end.kind !== "count") return LAST_DATE;
		let left = timesLeft(rec.end.count, rec, records);
		const until = [horizon, ...moved.keys()].reduce((a, b) => (a > b ? a : b));
		for (const d of datesLeft("")) {
			if (d > until) break;
			if (--left === 0) return d;
		}
		return LAST_DATE;
	})();
	function* open(from: LocalDate): Generator<LocalDate> {
		for (const d of datesLeft(from)) {
			if (d > limit) return;
			yield d;
		}
	}
	const isOpen = (d: LocalDate) => d <= limit && (after.includes(d) || (!recordOn.has(d) && isGiven(d)));

	const arrivedOnOwnDay = (d: LocalDate) => dayOf(d) <= today;
	/** Whether `d` was moved to a day that is still ahead. */
	const isAhead = (d: LocalDate) => (moved.get(d) ?? "") > today;
	const arrived = (d: LocalDate) => arrivedOnOwnDay(d) || (moved.has(d) && !isAhead(d));
	/** The day `d` is due: the one it was moved to, else its own. */
	const dueDay = (d: LocalDate) => moved.get(d) ?? dayOf(d);
	/** The day `d` counts as when it is compared with another date: the day it is due, but its own once that came first. */
	const placeOf = (d: LocalDate) => (isAhead(d) && arrivedOnOwnDay(d) ? dayOf(d) : dueDay(d));
	const arrivalOf = (d: LocalDate) => {
		const [own, due] = [dayOf(d), dueDay(d)];
		return due < own ? due : own;
	};
	/** Whether `x` comes after `d`: by date, and by the day they count as when one of them was moved. */
	const follows = (x: LocalDate, d: LocalDate) => {
		if (!moved.has(x) && !moved.has(d)) return x > d;
		const [a, b] = [placeOf(x), placeOf(d)];
		return a === b ? x > d : a > b;
	};
	/** The last of `dates` in that order; null for none. */
	const latest = (dates: Iterable<LocalDate>): LocalDate | null => {
		let found: LocalDate | null = null;
		for (const d of dates) if (found === null || follows(d, found)) found = d;
		return found;
	};
	const isAfter = (d: LocalDate) => ruleAt(rec, d).afterCompletion;
	/** Whether a record of `x` settles the earlier date `d` too; after completion only a fixed date does. */
	const passes = (x: LocalDate, d: LocalDate) => follows(x, d) && !(isAfter(d) && isAfter(x));

	// The moved dates are few and out of order, so they are looked at one by one, apart from the others.
	const settled = records.filter((r) => arrived(r.occurrenceDate) && isOwn(r)).map((r) => r.occurrenceDate);
	const resolved = settled.filter((d) => !moved.has(d)).at(-1) ?? null;
	const resolvedMoved = settled.filter((d) => moved.has(d));
	const openMoved = [...moved.keys()].filter(isOpen);
	/** The arrived open date that no later arrived date made a missed one, among those that were not moved. */
	const due = (): LocalDate | null => {
		for (const [i, span] of [...spans.entries()].reverse()) {
			if (span.series.rule.afterCompletion) {
				// Only a fixed date replaces it, so it stays due before a later date that counted from completion too.
				const d = after[i]!;
				if (d !== null && !moved.has(d) && d <= limit && arrived(d)) return d;
				continue;
			}
			const isPast = resolved !== null && resolved > span.last;
			let found: LocalDate | null = null;
			for (const d of datesIn(span, isPast || resolved === null ? span.from : addDays(resolved, 1))) {
				if (d > limit || d > horizon) break;
				if (!recordOn.has(d) && !moved.has(d) && arrived(d)) found = d;
			}
			if (found !== null) return isPast ? null : found;
			if (resolved !== null && resolved >= span.from && hasOwnIn(span)) return null;
		}
		return null;
	};
	/** Whether a reopened date still holds: no later date arrived since, except one that was already resolved then. */
	const holds = ({ date, on }: ReopenedDate) => {
		const isNew = (x: LocalDate) => follows(x, date) && arrived(x) && arrivalOf(x) > on;
		// The day a record stores is the day the app showed then, as `on` is: read in today's zone, the moment could be on
		// another day, and a change of the zone would change the current date.
		const resolvedOn = (r: OccurrenceRecord) => r.completedOn ?? instantDay(r.resolvedAt, zone) ?? "";
		if (records.some((r) => isNew(r.occurrenceDate) && resolvedOn(r) > on && isOwn(r))) return false;
		for (const x of open(addDays(on, -ZONE_SHIFT_DAYS))) {
			if (x > horizon) break;
			if (isNew(x)) return false;
		}
		return !openMoved.some(isNew);
	};
	const waiting = ((): LocalDate | null => {
		const d = due();
		if (moved.size === 0) return d;
		const isPending = (x: LocalDate) => !resolvedMoved.some((r) => passes(r, x)) && !(moved.has(x) && resolved !== null && passes(resolved, x));
		return latest([...(d === null ? [] : [d]), ...openMoved.filter(arrived)].filter(isPending));
	})();
	const newest = latest([resolved, ...resolvedMoved, waiting].filter((d) => d !== null));
	/** The first date after `newest` that was not moved. */
	const upcoming = (): LocalDate | null => {
		for (const d of open(newest === null ? "" : addDays(placeOf(newest), -ZONE_SHIFT_DAYS))) if (!moved.has(d) && (newest === null || follows(d, newest))) return d;
		return null;
	};
	/** The last date of the series while it has no record: moved dates can leave it behind, but never end the series before it. */
	const openLast = (): LocalDate | null => {
		const lastOwn = records.filter(isOwn).at(-1)?.occurrenceDate ?? "";
		let found: LocalDate | null = null;
		for (const d of open(lastOwn)) if (d > lastOwn && (found === null || d > found)) found = d;
		return found;
	};
	const current = ((): LocalDate | null => {
		if (waiting !== null) return waiting;
		const back = latest((rec.reopened ?? []).filter((m) => arrived(m.date) && isOpen(m.date) && holds(m)).map((m) => m.date));
		if (back !== null) return back;
		// The next one is the first to come due: a moved date still ahead may do so before the next of the others, or after it.
		let next = upcoming();
		for (const d of openMoved) if (isAhead(d) && (next === null || dueDay(d) < dueDay(next) || (dueDay(d) === dueDay(next) && d < next))) next = d;
		// Nothing left to come, so the open dates have an end. Without a moved date the last one is waiting above.
		return next ?? (moved.size === 0 ? null : openLast());
	})();
	return {
		current,
		arrivedOn: current !== null && arrived(current) ? arrivalOf(current) : null,
		isComing: (d) => current !== null && d !== current && !isAfter(current) && !isAfter(d) && isOpen(d) && (newest === null || isAhead(d) || follows(d, newest)),
	};
}

/** Where a task's series stands; null when it does not repeat, ended or is completed. */
export function standingOf(task: Task, days: TaskDays, ctx: OldContext): Standing | null {
	return task.recurrence === null || task.status === "completed" ? null : standing(task.recurrence, days, ctx);
}

/** What the current date `day` is due: what it was moved to, else what the rule gives. */
export function dueOn(rec: Recurrence, day: LocalDate, { overrides }: TaskDays): DateSpec {
	return overrides.find((o) => o.occurrenceDate === day)?.movedTo ?? ruleSpec(ruleAt(rec, day), day);
}

/** The date after the current one, `day`, once that is done now: what the series goes to, but for other dates that were moved alone or reopened. */
export function dateAfter(taskId: ID, rec: Recurrence, day: LocalDate, { records, overrides }: TaskDays, ctx: OldContext): LocalDate | null {
	// Resolved after every other record.
	const done: OccurrenceRecord = { taskId, occurrenceDate: day, status: "done", resolvedAt: "9999-12-31T23:59:59.999Z", auto: false, completedOn: ctx.today };
	const { reopened: _reopened, ...rest } = rec;
	return standing(rest, { records: [...records, done].sort(byDate), overrides: overrides.filter((o) => o.occurrenceDate === day) }, ctx)?.current ?? null;
}

/**
 * The day a repeating task stands on, whose note it shows: its current date. A series that ended stays on the last day it
 * had: the date that was current then if it had arrived, else the last one resolved since it started (again) or moved.
 */
export function noteDayOf(task: Task, rec: Recurrence, days: TaskDays, ctx: OldContext): LocalDate {
	const current = standingOf(task, days, ctx)?.current ?? null;
	if (current !== null) return current;
	const endedAt = rec.endedAt ?? task.completedAt;
	const today = (endedAt === null ? null : instantDay(endedAt, ctx.zone)) ?? ctx.today;
	const then = standing({ ...rec, endedAt: null }, days, { ...ctx, today });
	if (then !== null && then.arrivedOn !== null) return then.current!;
	const last = days.records.filter((r) => isAfterMoment(r, rec.anchoredAt ?? rec.countFrom)).at(-1);
	return last?.occurrenceDate ?? then?.current ?? rec.anchor;
}

/** The day the current date took over from a missed one; null when it has not arrived, or was already current the day before. */
function missedBefore(task: Task, days: TaskDays, ctx: OldContext): LocalDate | null {
	const now = standingOf(task, days, ctx);
	if (task.recurrence === null || now === null || now.arrivedOn === null) return null;
	const { reopened = [], ...rec } = task.recurrence;
	const eve = addDays(now.arrivedOn, -1);
	const before = standing({ ...rec, reopened: reopened.filter((m) => m.on <= eve) }, days, { ...ctx, today: eve })?.current ?? null;
	return before === null || before === now.current ? null : now.arrivedOn;
}

/** The checked subtasks among `tasks` that are left from a missed date of their parent: checked before the day the current one took over. */
export function checkedForMissed(tasks: ReadonlyMap<ID, Task>, daysOf: ReadonlyMap<ID, TaskDays>, ctx: OldContext): Set<Task> {
	const missed = new Map<ID, LocalDate | null>();
	const out = new Set<Task>();
	for (const sub of tasks.values()) {
		const parent = sub.parentId === null || sub.status === "open" ? undefined : tasks.get(sub.parentId);
		if (parent === undefined) continue;
		let day = missed.get(parent.id);
		if (day === undefined) missed.set(parent.id, (day = missedBefore(parent, daysOf.get(parent.id) ?? NO_DAYS, ctx)));
		const checkedOn = completedDate(sub, ctx.zone);
		if (day !== null && checkedOn !== null && checkedOn < day) out.add(sub);
	}
	return out;
}
