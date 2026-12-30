import type { QueryContext } from "./queries";
import { invalidValue } from "./errors";
import { clamp, plural, sameJson } from "./text";
import { civilOf, dateOf, dateSpecDate, dateSpecDisplayLocal, dateSpecWallDate, dayNum, dayNumOf, instantDay, isoWeekdayOfDay as isoWeekday, isValidLocalDate, isValidZone, monthLength, sameDateSpec, wallClockOf, weekStartOfDay as weekStartNum, ZONE_SHIFT_DAYS, zoneName } from "./time";
import type {
	DateSpec,
	DescriptionNote,
	ID,
	Instant,
	LocalDate,
	MonthlyOn,
	OccurrenceOverride,
	OccurrenceRecord,
	Recurrence,
	ReopenedDate,
	RepeatEnd,
	RepeatFreq,
	RepeatRule,
	RepeatVersion,
	Task,
	WeekStart,
	Weekday,
} from "./types";
import { MONTH_LONG, MONTH_SHORT, REPEAT_FREQS, WEEKDAYS, WEEKDAY_LONG, WEEKDAY_SHORT, WEEK_STARTS } from "./types";
import { isClockTime } from "./habits";
import { compareSortKeys } from "./sortKey";
import { isActiveSeries } from "./tasks";

// The occurrence engine. Pure: no Obsidian, no clock. Occurrences are
// generated from the anchor per rule version, never chained from the previous one. Dates are day
// numbers internally (days since 1970-01-01, UTC arithmetic on calendar dates), so a view can resolve
// thousands of series without Luxon.
//
// Rules of the engine, in one place:
// - A version is in force from its effectiveFrom until the next version; the first one is in force from
//   the anchor whatever its effectiveFrom. Every version counts its period (weeks, months, years, every N
//   days) from the anchor, so editing a rule never shifts the dates of the versions before it.
// - A date that was done or skipped shows what it was due then, kept on its record (`recordSpec`): the rules only give
//   the dates without one, so no later change alters it.
// - Yearly is every 12·N months on the anchor's month and day: a Feb 29 anchor falls on Feb 28 in other
//   years, as a monthly day 29 to 31 falls on a shorter month's last day.
// - Fixed mode: a date has arrived when the day it shows in the display zone is today or earlier. The current
//   occurrence is the newest arrived date, unless it has a record; then a reopened date that still holds, else the
//   first later date without a record. So an unresolved date is missed as soon as the next one arrives. This is
//   derived from today: nothing is written, and the last date of a series stays current until it is resolved. A record
//   resolved before a move (`anchoredAt`) of a date the rules do not give is history: it is no arrived date.
// - Moved dates (`OccurrenceMoves`): one date shown on another day. Its record, its count and the end date go by the
//   date it was moved from. It arrives on its own day or on the day it was moved to, whichever is first, and is missed
//   once a later date arrived and the day it was moved to is not ahead. "Later" goes by the day it was moved to, once
//   that has come, so a date moved far ahead of its day never holds back the dates between them. A series whose last
//   date was left behind that way does not end before it is resolved. A move is ignored when the rules no longer give
//   its date and nothing is recorded there; a series that was stopped still gives its dates (`hasDate`).
// - After completion: the next date is the completion day plus
//   the interval, early or late. The base is the most recently resolved record (greatest resolvedAt, ties
//   by occurrenceDate): its completedOn (done) or its date (skipped). Before any record it is the anchor.
//   When that date already has a record (an early completion followed by another early one), it moves on
//   by whole intervals from the base to the first free date. The anchor is no floor: the first
//   occurrence done 5 days early gives a next date that may lie before the anchor. A series moved to
//   another date (`anchoredAt`) counts only from records resolved after the move; until one exists the
//   next date is the anchor (moved on by whole intervals if taken). A later version applies from its own
//   start only, so there a date before it is raised to it (and used as it is, unless taken). The open date stays
//   current until a fixed date after it arrives: a later after-completion version never replaces it.
// - Ends: `endedAt`, a completed task, a count reached (every record counts, or only those resolved
//   after `countFrom` when it is set) or no date left before
//   `end.date`. A missed date uses one of the count's times: the series allows its recorded dates and the first
//   ones without a record, up to the count (countLimit).

/** The largest interval a rule may have: every 999 days, weeks, months or years. */
export const MAX_INTERVAL = 999;

/** The interval the engine uses: a whole number in 1..MAX_INTERVAL, whatever is stored. */
function intervalOf(r: RepeatRule): number {
	const k = Math.floor(r.interval);
	return Number.isFinite(k) ? clamp(k, 1, MAX_INTERVAL) : MAX_INTERVAL;
}

/** The step in months of a monthly or yearly rule: a year is 12 months on the anchor's day, clamped like a month. */
function monthStep(r: RepeatRule): number {
	return intervalOf(r) * (r.freq === "yearly" ? 12 : 1);
}

/** "Every weekday": Monday to Friday. */
export const EVERY_WEEKDAY: readonly Weekday[] = ["MO", "TU", "WE", "TH", "FR"];

/** Whether the picked `days` are Monday to Friday, in any order. */
export const isEveryWeekday = (days: readonly Weekday[]): boolean => days.length === EVERY_WEEKDAY.length && EVERY_WEEKDAY.every((d) => days.includes(d));

/** The word for one step of a repeat: "every 2 weeks". */
export const FREQ_UNIT: Readonly<Record<RepeatFreq, string>> = { daily: "day", weekly: "week", monthly: "month", yearly: "year" };

/** The stored id of an occurrence record, and of what a day has of its own (`OccurrenceOverride`): one of each per task and date. */
export function occurrenceRecordId(taskId: ID, date: LocalDate): string {
	return `${taskId}:${date}`;
}

// -- day numbers -------------------------------------------------------------------

const WEEKDAY_ISO: Readonly<Record<Weekday, number>> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

/** Months since year 0 (year * 12 + month - 1) and the day of month. */
function monthIndexOf(n: number): { mi: number; day: number } {
	const { y, m, d } = civilOf(n);
	return { mi: y * 12 + m - 1, day: d };
}

function firstOfMonth(mi: number): number {
	return dayNumOf(Math.floor(mi / 12), mi - Math.floor(mi / 12) * 12 + 1, 1);
}

function daysInMonth(mi: number): number {
	const year = Math.floor(mi / 12);
	return monthLength(year, mi - year * 12 + 1);
}

// -- compiled series (cached per immutable Recurrence object) ----------------------------

interface Span {
	/** First day in force (inclusive). */
	from: number;
	/** First day of the next version (exclusive); Infinity for the last. */
	to: number;
	v: RepeatVersion;
	/** Weekly: bit n set when ISO weekday n is a repeat day. */
	mask: number;
}

interface Compiled {
	anchor: number;
	/** Day of month of the anchor (monthly without a form). */
	anchorDay: number;
	anchorMonth: number;
	/** Non-empty spans in date order. */
	spans: Span[];
	/** Last allowed day (inclusive); Infinity without a date end. */
	endDay: number;
}

const compiledCache = new WeakMap<Recurrence, Compiled>();

function compile(rec: Recurrence): Compiled {
	let c = compiledCache.get(rec);
	if (c !== undefined) return c;
	const anchor = dayNum(rec.anchor);
	const { mi, day } = monthIndexOf(anchor);
	const spans: Span[] = [];
	const versions = rec.versions;
	for (let i = 0; i < versions.length; i++) {
		const v = versions[i]!;
		const from = i === 0 ? anchor : Math.max(anchor, dayNum(v.effectiveFrom));
		const next = versions[i + 1];
		const to = next === undefined ? Infinity : Math.max(anchor, dayNum(next.effectiveFrom));
		if (to <= from) continue;
		let mask = 0;
		if (v.rule.freq === "weekly") {
			if (v.rule.weekdays === null || v.rule.weekdays.length === 0) mask = 1 << isoWeekday(anchor);
			else for (const w of v.rule.weekdays) mask |= 1 << (WEEKDAY_ISO[w] ?? 0);
			if (mask === 1) mask = 1 << isoWeekday(anchor);
		}
		spans.push({ from, to, v, mask });
	}
	const endDay = rec.end.kind === "date" ? dayNum(rec.end.date) : Infinity;
	c = { anchor, anchorDay: day, anchorMonth: mi, spans, endDay };
	compiledCache.set(rec, c);
	return c;
}

/** The day of a monthly occurrence in month `mi`. */
function monthlyDay(mi: number, monthly: MonthlyOn | null, anchorDay: number): number {
	const first = firstOfMonth(mi);
	const dim = daysInMonth(mi);
	if (monthly === null) return first + Math.min(anchorDay, dim) - 1;
	if (monthly.kind === "day") return first + Math.min(monthly.day, dim) - 1;
	if (monthly.kind === "lastDay") return first + dim - 1;
	const target = WEEKDAY_ISO[monthly.weekday];
	if (monthly.n === -1) {
		const last = first + dim - 1;
		return last - ((isoWeekday(last) - target + 7) % 7);
	}
	return first + ((target - isoWeekday(first) + 7) % 7) + 7 * (monthly.n - 1);
}

/** The first day of the anchor's week. A rule carries the week start it was made with; the setting is the fallback. */
const firstWeekOf = (c: Compiled, r: RepeatRule, weekStart: WeekStart): number => weekStartNum(c.anchor, r.weekStart ?? weekStart);

/** The first date >= n (n >= anchor) the fixed rule of `span` generates, ignoring the span's bounds. */
function ruleNext(c: Compiled, span: Span, n: number, weekStart: WeekStart): number {
	const r = span.v.rule;
	const k = intervalOf(r);
	if (r.freq === "daily") return c.anchor + Math.ceil((n - c.anchor) / k) * k;
	if (r.freq === "weekly") {
		const origin = firstWeekOf(c, r, weekStart);
		let w = Math.floor((n - origin) / 7);
		let start = n;
		if (w % k !== 0) {
			w += k - (w % k);
			start = origin + 7 * w;
		}
		for (;;) {
			const weekEnd = origin + 7 * w + 6;
			for (let d = start; d <= weekEnd; d++) if ((span.mask & (1 << isoWeekday(d))) !== 0) return d;
			w += k;
			start = origin + 7 * w;
		}
	}
	// Monthly and yearly: a yearly rule is every 12·k months in the anchor's month, on its day unless the rule names one.
	const step = monthStep(r);
	const off = monthIndexOf(n).mi - c.anchorMonth;
	let j = Math.max(0, Math.ceil(off / step) * step);
	// `n` is a finite day (the callers stop before a span's end), and each step's day is later: the loop ends.
	for (;;) {
		const d = monthlyDay(c.anchorMonth + j, r.monthly, c.anchorDay);
		if (d >= n) return d;
		j += step;
	}
}

/**
 * `base` plus `times` intervals (after completion), each computed from the base, never chained; months
 * and years keep the base's day where it exists (else the month's last day: Feb 29 + 1 year is Feb 28).
 */
function plusInterval(base: number, r: RepeatRule, times = 1): number {
	if (r.freq === "daily") return base + intervalOf(r) * times;
	if (r.freq === "weekly") return base + 7 * intervalOf(r) * times;
	const k = monthStep(r) * times;
	const { mi, day } = monthIndexOf(base);
	return firstOfMonth(mi + k) + Math.min(day, daysInMonth(mi + k)) - 1;
}

/**
 * `date` plus `n` periods of `freq` (days, weeks, months or years), with the engine's month-end clamp: Jan 31 plus
 * a month is Feb 28. `n` may be 0 or negative.
 */
export function periodsAfter(date: LocalDate, freq: RepeatFreq, n: number): LocalDate {
	return dateOf(plusInterval(dayNum(date), plainRule(freq), n));
}

/** The rule "every N <freq>" with no weekdays, day of the month, time or zone: the one literal of a plain rule. */
export function plainRule(freq: RepeatFreq, interval = 1): RepeatRule {
	return { freq, interval, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null };
}

/** Whether a record was resolved after `since` (always, without one). */
function counts(r: OccurrenceRecord, since: string | undefined): boolean {
	return since === undefined || r.resolvedAt > since;
}

/**
 * How many records count toward a count end: all, or, for a task made to repeat again (`countFrom`),
 * only those resolved after that. A move (`anchoredAt`) does not restart the count.
 */
function countedRecords(rec: Recurrence, records: readonly OccurrenceRecord[]): number {
	if (rec.countFrom === undefined) return records.length;
	let n = 0;
	for (const r of records) if (counts(r, rec.countFrom)) n++;
	return n;
}

/** The record that wins a resolvedAt tie: done before skipped, then the later date. */
function winsTie(r: OccurrenceRecord, best: OccurrenceRecord): boolean {
	if (r.status !== best.status) return r.status === "done";
	return r.occurrenceDate > best.occurrenceDate;
}

/**
 * The base record: greatest resolvedAt; a tie (one write) prefers a done record, then the later date.
 * After a move of the series (`anchoredAt`), only records resolved after it count.
 */
function baseRecordOf(records: readonly OccurrenceRecord[], anchoredAt: string | undefined): OccurrenceRecord | null {
	let best: OccurrenceRecord | null = null;
	for (const r of records) {
		if (!counts(r, anchoredAt)) continue;
		if (best === null || r.resolvedAt > best.resolvedAt || (r.resolvedAt === best.resolvedAt && winsTie(r, best))) best = r;
	}
	return best;
}

/** The day a record was resolved (`completedOn`, done or manually skipped), else its date (the automatic skips of earlier versions). */
function baseDay(r: OccurrenceRecord): number {
	return r.completedOn !== null ? dayNum(r.completedOn) : dayNum(r.occurrenceDate);
}

/**
 * The day a date resolved at the moment `at` is stored with (`completedOn`): `today`, as the app shows it. Only for a rule
 * that counts from completion with a time it is the day of that moment in the zone of the time, where the dates of the
 * series are days: the next date counts from it. That is the rule last chosen, also for an older date of a repeat on fixed
 * days, else the one of the date.
 */
export function completionDay(rec: Recurrence, date: LocalDate, at: Instant, today: LocalDate): LocalDate {
	const newest = newestRule(rec);
	const { afterCompletion, tz } = newest.afterCompletion ? newest : ruleAt(rec, date);
	return (afterCompletion && tz !== null ? instantDay(at, tz) : null) ?? today;
}

/**
 * The record that a repeat on fixed days counts its next date from once it is changed to count from completion (`before` to
 * `after`), with the completion day such a repeat stores (`completionDay`): it was the day the app showed. Null when that is
 * the day it has. Stored with the change, so every device reads the same next date; no other change of a repeat does it.
 */
export function recountedRecord(before: Recurrence, after: Recurrence, records: readonly OccurrenceRecord[]): OccurrenceRecord | null {
	const { afterCompletion, tz } = newestRule(after);
	if (!afterCompletion || tz === null || newestRule(before).afterCompletion) return null;
	const base = baseRecordOf(records, after.anchoredAt);
	const day = base === null ? null : instantDay(base.resolvedAt, tz);
	if (base === null || base.completedOn === null || day === null || day === base.completedOn) return null;
	return isNearDay(day, base.completedOn) ? { ...base, completedOn: day } : null;
}

/** Whether two days can be the same moment in two zones. */
function isNearDay(a: LocalDate, b: LocalDate): boolean {
	return Math.abs(dayNum(a) - dayNum(b)) <= ZONE_SHIFT_DAYS;
}

/**
 * The day a record was resolved, as the display zone shows that moment now. `completedOn` is the day the app showed then,
 * or the day a repeat counts from (`completionDay`). It stands in for a moment that cannot be read or is not near it: a
 * time that was unreadable in the file is the oldest there is.
 */
function resolvedDay(record: OccurrenceRecord, zone: string): LocalDate | null {
	const day = instantDay(record.resolvedAt, zone);
	const stored = record.completedOn;
	return day === null || (stored !== null && !isNearDay(day, stored)) ? stored : day;
}

/** Whether a record was resolved on `day` of the display zone. A stored day far from it answers without reading the moment. */
export function resolvedOn(record: OccurrenceRecord, day: LocalDate, zone: string): boolean {
	if (record.completedOn !== null && !isNearDay(record.completedOn, day)) return false;
	return resolvedDay(record, zone) === day;
}

/** The records of a task in date order, with their day numbers. */
interface RecordedDays {
	days: readonly number[];
	/** The record of each day. */
	records: readonly OccurrenceRecord[];
	taken: ReadonlySet<number>;
}

const recordedCache = new WeakMap<readonly OccurrenceRecord[], RecordedDays>();

/** Cached only for frozen lists (the index's), since a caller may push into its own array. */
function recordedDays(records: readonly OccurrenceRecord[]): RecordedDays {
	let out = recordedCache.get(records);
	if (out === undefined) {
		const sorted = [...records].sort((a, b) => compareSortKeys(a.occurrenceDate, b.occurrenceDate));
		const days = sorted.map((r) => dayNum(r.occurrenceDate));
		out = { days, records: sorted, taken: new Set(days) };
		if (Object.isFrozen(records)) recordedCache.set(records, out);
	}
	return out;
}

/** What the records say about a series. */
interface Past extends RecordedDays {
	/** What after completion counts from: the day of the most recently resolved record; null before any record. */
	base: number | null;
	/** Whether the date of `days[k]` belongs to the series: false for one resolved before a move that its rules do not give. */
	isOwn: (k: number) => boolean;
}

function pastOf(c: Compiled, records: readonly OccurrenceRecord[], anchoredAt: string | undefined, weekStart: WeekStart): Past {
	const recorded = recordedDays(records);
	const best = baseRecordOf(records, anchoredAt);
	return {
		...recorded,
		base: best === null ? null : baseDay(best),
		isOwn: (k) => counts(recorded.records[k]!, anchoredAt) || isGiven(c, recorded.days[k]!, weekStart),
	};
}

/** Whether a date of the series in `span` has a record. */
function hasOwnIn(past: Past, span: Span): boolean {
	return past.days.some((d, k) => d >= span.from && d < span.to && past.isOwn(k));
}

/** The smallest `times` with base + times intervals > `d` (arithmetic: no walk over a long gap). */
function timesAfter(base: number, r: RepeatRule, d: number): number {
	let times: number;
	if (r.freq === "monthly" || r.freq === "yearly") times = Math.max(0, Math.floor((monthIndexOf(d).mi - monthIndexOf(base).mi) / monthStep(r)));
	else times = Math.max(0, Math.floor((d - base) / (r.freq === "weekly" ? 7 * intervalOf(r) : intervalOf(r))));
	// The estimate is at most one step short (the month-end clamp); finish exactly.
	while (plusInterval(base, r, times) <= d) times++;
	return times;
}

/**
 * The next date of a repeat counting from completion that was done on `doneOn`: whole intervals from that day, up to the
 * first date after `date`, the one it stood for.
 */
export function nextFromCompletion(r: RepeatRule, doneOn: LocalDate, date: LocalDate): LocalDate {
	const base = dayNum(doneOn);
	return dateOf(plusInterval(base, r, timesAfter(base, r, Math.max(base, dayNum(date)))));
}

/** The after-completion next date on or after `floor`, moved on by whole intervals past taken dates. */
function afterCompletionNext(c: Compiled, r: RepeatRule, past: Past, floor: number): number {
	// Without a base the anchor itself is the start, so a taken anchor moves on by whole intervals from it.
	const base = past.base ?? c.anchor;
	const times = past.base === null ? 0 : 1;
	let d = Math.max(plusInterval(base, r, times), floor);
	while (past.taken.has(d)) d = plusInterval(base, r, timesAfter(base, r, d));
	return d;
}

/** The dates the fixed rule of `span` gives in [from, to], strictly increasing. */
function* spanDates(c: Compiled, span: Span, from: number, to: number, weekStart: WeekStart): Generator<number> {
	const last = Math.min(to, span.to - 1, c.endDay);
	for (let n = Math.max(from, span.from); n <= last; ) {
		const d = ruleNext(c, span, n, weekStart);
		if (d > last) return;
		yield d;
		n = d + 1;
	}
}

/** How many dates of the fixed rule of `span` are at or before `d`, counted from the anchor's week or month: only a difference of two counts means anything. */
function ruleCount(c: Compiled, span: Span, d: number, weekStart: WeekStart): number {
	const r = span.v.rule;
	const k = intervalOf(r);
	if (r.freq === "daily") return Math.floor((d - c.anchor) / k) + 1;
	if (r.freq === "weekly") {
		const origin = firstWeekOf(c, r, weekStart);
		const w = Math.floor((d - origin) / 7);
		let perWeek = 0;
		let thisWeek = 0;
		for (let n = origin; n < origin + 7; n++) {
			if ((span.mask & (1 << isoWeekday(n))) === 0) continue;
			perWeek++;
			if (w % k === 0 && n + 7 * w <= d) thisWeek++;
		}
		return Math.ceil(w / k) * perWeek + thisWeek;
	}
	// One date per step of months; the one of `d`'s own month may still be ahead.
	const step = monthStep(r);
	const off = monthIndexOf(d).mi - c.anchorMonth;
	const ahead = off % step === 0 && monthlyDay(c.anchorMonth + off, r.monthly, c.anchorDay) > d;
	return Math.floor(off / step) + (ahead ? 0 : 1);
}

/** How many dates the fixed rules give at or before `d`: arithmetic, without generating them. */
function givenUpTo(c: Compiled, d: number, weekStart: WeekStart): number {
	let n = 0;
	for (const span of c.spans) {
		const last = Math.min(d, span.to - 1, c.endDay);
		if (!span.v.rule.afterCompletion && last >= span.from) n += ruleCount(c, span, last, weekStart) - ruleCount(c, span, span.from - 1, weekStart);
	}
	return n;
}

/**
 * The open date of each after-completion version, by the index of its span; null for a fixed one, when the next version
 * or the end date comes first, and while an earlier one is still open: only a fixed date between them starts another.
 * The first version has no floor (the anchor is not one for after completion); a later one starts at its own start.
 */
function afterDates(c: Compiled, past: Past, weekStart: WeekStart): (number | null)[] {
	let waiting = false;
	return c.spans.map((span, i) => {
		if (!span.v.rule.afterCompletion) {
			if (waiting && (spanDates(c, span, span.from, Infinity, weekStart).next().done !== true || hasOwnIn(past, span))) waiting = false;
			return null;
		}
		if (waiting) return null;
		const d = afterCompletionNext(c, span.v.rule, past, i === 0 ? -Infinity : span.from);
		if (d >= span.to || d > c.endDay) return null;
		waiting = true;
		return d;
	});
}

/** The dates without a record in the versions that reach `from`: fixed dates from there on, and the `afterDates`. */
function* openDates(c: Compiled, from: number, past: Past, after: readonly (number | null)[], weekStart: WeekStart): Generator<number> {
	for (const [i, span] of c.spans.entries()) {
		if (span.to <= from) continue;
		const d = after[i]!;
		if (d !== null) yield d;
		if (!span.v.rule.afterCompletion) for (const n of spanDates(c, span, from, Infinity, weekStart)) if (!past.taken.has(n)) yield n;
	}
}

function ownRecords(taskId: ID, records: readonly OccurrenceRecord[]): readonly OccurrenceRecord[] {
	return records.every((r) => r.taskId === taskId) ? records : records.filter((r) => r.taskId === taskId);
}

function endedByState(rec: Recurrence, records: readonly OccurrenceRecord[]): boolean {
	return rec.endedAt !== null || (rec.end.kind === "count" && countedRecords(rec, records) >= rec.end.count);
}

/**
 * The last day a count end allows: that of the last date without a record it still has a time for. Infinity without a
 * count, or when that day lies past `until` (no caller asks further). Found by arithmetic, so a long count costs nothing.
 */
function countLimit(c: Compiled, rec: Recurrence, past: Past, after: readonly (number | null)[], until: number, weekStart: WeekStart): number {
	if (rec.end.kind !== "count") return Infinity;
	const left = rec.end.count - countedRecords(rec, past.records);
	const next = after.filter((d) => d !== null);
	const resolved = past.days.filter((d) => isGiven(c, d, weekStart));
	const resolvedUpTo = (d: number) => firstWhere(0, resolved.length, (k) => resolved[k]! > d);
	const openUpTo = (d: number) => givenUpTo(c, d, weekStart) + next.filter((x) => x <= d).length - resolvedUpTo(d);
	if (openUpTo(until) < left) return Infinity;
	return firstWhere(Math.min(c.anchor, ...next), until, (d) => openUpTo(d) >= left);
}

/** The smallest whole number in [low, high) that passes `test`, else `high`; every number after one that passes must pass too. */
function firstWhere(low: number, high: number, test: (n: number) => boolean): number {
	while (low < high) {
		const mid = Math.floor((low + high) / 2);
		if (test(mid)) high = mid;
		else low = mid + 1;
	}
	return low;
}

/** The newest date in [from, to] of a fixed version that passes `accept`: searched back in growing steps, never from the anchor. */
function newestIn(c: Compiled, span: Span, from: number, to: number, weekStart: WeekStart, accept: (d: number) => boolean): number | null {
	for (let size = 8, last = Math.min(to, span.to - 1, c.endDay); last >= from; last -= size, size *= 8) {
		let found: number | null = null;
		for (const d of spanDates(c, span, Math.max(from, last - size + 1), last, weekStart)) if (accept(d)) found = d;
		if (found !== null) return found;
	}
	return null;
}

/** A repeating task as the engine reads it: its id finds its moved dates. */
type Series = Pick<Task, "id"> & { recurrence: Recurrence };

const NO_MOVED_DAYS: ReadonlyMap<number, LocalDate> = new Map();

/**
 * Whether the series has the date `d`: its rules give it, it is the open date of an after-completion version (`after`), or
 * it has a record. The one test of whether a move still holds; a stopped series keeps the dates its rules give.
 */
function hasDate(c: Compiled, past: Past, after: readonly (number | null)[], d: number, weekStart: WeekStart): boolean {
	return past.taken.has(d) || after.includes(d) || isGiven(c, d, weekStart);
}

/** The display-zone day of every moved date the series has, by the date it was moved from. */
function movedDays(moves: OccurrenceMoves, zone: string, isDate: (d: number) => boolean): ReadonlyMap<number, LocalDate> {
	if (moves.size === 0) return NO_MOVED_DAYS;
	const out = new Map<number, LocalDate>();
	for (const [date, spec] of moves) if (isDate(dayNum(date))) out.set(dayNum(date), dateSpecDate(spec, zone));
	return out;
}

/** Where a series stands today. */
interface Standing {
	current: number | null;
	arrived: (d: number) => boolean;
	/** The day `d` arrives: its own, or the one it was moved to when that is earlier. */
	arrivalOf: (d: number) => LocalDate;
	/** The dates without a record from `from` on that the end still allows (after-completion ones may lie before `from`). */
	open: (from: number) => Iterable<number>;
	/** Whether `d` is one of them. */
	isOpen: (d: number) => boolean;
	/** Whether `d` is open but no longer current, because a later date arrived. */
	isMissed: (d: number) => boolean;
	/** Whether a reopened date still holds: no later date arrived since, except one that was already resolved then. */
	holds: (m: ReopenedDate) => boolean;
	/** Whether a later date that has a record replaces `d` when it arrives. */
	isPassed: (d: number) => boolean;
	/** The last date without a record that the end allows; null when it never ends, or only past `until`. */
	last: () => number | null;
}

/** The one place that decides which date is current; null when the series ended. `until` is the last day the caller asks about. */
function standing(task: Series, records: readonly OccurrenceRecord[], ctx: OccurrenceContext, until = -Infinity): Standing | null {
	const rec = task.recurrence;
	if (endedByState(rec, records)) return null;
	const { weekStart, zone } = ctx;
	const c = compile(rec);
	const past = pastOf(c, records, rec.anchoredAt, weekStart);
	const { days, taken } = past;
	const after = afterDates(c, past, weekStart);
	const today = dayNum(ctx.today);
	const horizon = today + ZONE_SHIFT_DAYS;
	// A date resolved before the series moved is history: it settles its own day only, not the one it was moved to.
	const isMovable = (d: number) => (taken.has(d) ? counts(past.records[days.indexOf(d)]!, rec.anchoredAt) : hasDate(c, past, after, d, weekStart));
	const moved = movedDays(ctx.movesOf(task.id), zone, isMovable);
	const limit = countLimit(c, rec, past, after, Math.max(horizon, until, ...moved.keys()), weekStart);
	const last = Math.min(limit, horizon);
	const dayOf = (d: number) => ruleDay(rec, dateOf(d), zone);
	const arrivedOnOwnDay = (d: number) => d <= today - ZONE_SHIFT_DAYS || (d <= horizon && dayOf(d) <= ctx.today);
	/** Whether `d` was moved to a day that is still ahead. */
	const isAhead = (d: number) => (moved.get(d) ?? "") > ctx.today;
	const arrived = (d: number) => arrivedOnOwnDay(d) || (moved.has(d) && !isAhead(d));
	/** The day `d` is due: the one it was moved to, else its own. */
	const dueDay = (d: number) => moved.get(d) ?? dayOf(d);
	/** The day `d` counts as when it is compared with another date: the day it is due, but its own once that came first. */
	const placeOf = (d: number) => (isAhead(d) && arrivedOnOwnDay(d) ? dayOf(d) : dueDay(d));
	const arrivalOf = (d: number) => {
		const [own, due] = [dayOf(d), dueDay(d)];
		return due < own ? due : own;
	};
	/** Whether `x` comes after `d`: by date, and by the day they count as when one of them was moved. */
	const follows = (x: number, d: number) => {
		if (!moved.has(x) && !moved.has(d)) return x > d;
		const [a, b] = [placeOf(x), placeOf(d)];
		return a === b ? x > d : a > b;
	};
	/** The last of `dates` in that order; null for none. */
	const latest = (dates: Iterable<number>): number | null => {
		let found: number | null = null;
		for (const d of dates) if (found === null || follows(d, found)) found = d;
		return found;
	};
	const isAfter = (d: number) => ruleAt(rec, dateOf(d)).afterCompletion;
	/** Whether a record of `x` settles the earlier date `d` too; after completion only a fixed date does. */
	const passes = (x: number, d: number) => follows(x, d) && !(isAfter(d) && isAfter(x));
	const isOpen = (d: number) => d <= limit && (after.includes(d) || (!taken.has(d) && isGiven(c, d, weekStart)));
	function* open(from: number): Generator<number> {
		for (const d of openDates(c, from, past, after, weekStart)) {
			if (d > limit) return;
			yield d;
		}
	}
	// The moved dates are few and out of order, so they are looked at one by one, apart from the others.
	let k = days.length - 1;
	while (k >= 0 && (moved.has(days[k]!) || !(arrived(days[k]!) && past.isOwn(k)))) k--;
	const resolved = days[k] ?? -Infinity;
	const resolvedMoved = moved.size === 0 ? [] : days.filter((d, i) => moved.has(d) && arrived(d) && past.isOwn(i));
	const openMoved = [...moved.keys()].filter(isOpen);
	/** The arrived open date that no later arrived date made a missed one, among those that were not moved. */
	const due = (): number | null => {
		for (let i = c.spans.length - 1; i >= 0; i--) {
			const span = c.spans[i]!;
			if (span.v.rule.afterCompletion) {
				// Only a fixed date replaces it, so it stays due before a later date that counted from completion too.
				const d = after[i]!;
				if (d !== null && !moved.has(d) && d <= last && arrived(d)) return d;
				continue;
			}
			const isPast = resolved >= span.to;
			const d = newestIn(c, span, isPast ? span.from : Math.max(span.from, resolved + 1), last, weekStart, (n) => !taken.has(n) && !moved.has(n) && arrived(n));
			if (d !== null) return isPast ? null : d;
			if (resolved >= span.from && hasOwnIn(past, span)) return null;
		}
		return null;
	};
	const holds = (m: ReopenedDate) => {
		const d = dayNum(m.date);
		const isNew = (x: number) => follows(x, d) && arrived(x) && arrivalOf(x) > m.on;
		// The day a record stores is the day the app showed then, as `m.on` is: read in today's zone, the moment could be
		// on another day, and a change of the zone would change the current date.
		const resolvedThen = (r: OccurrenceRecord) => r.completedOn ?? instantDay(r.resolvedAt, zone) ?? "";
		if (days.some((x, i) => isNew(x) && resolvedThen(past.records[i]!) > m.on && past.isOwn(i))) return false;
		for (const x of open(dayNum(m.on) - ZONE_SHIFT_DAYS)) {
			if (x > horizon) break;
			if (isNew(x)) return false;
		}
		return !openMoved.some(isNew);
	};
	const waiting = ((): number | null => {
		const d = due();
		if (moved.size === 0) return d;
		const isPending = (x: number) => !resolvedMoved.some((r) => passes(r, x)) && !(moved.has(x) && resolved !== -Infinity && passes(resolved, x));
		return latest([...(d === null ? [] : [d]), ...openMoved.filter(arrived)].filter(isPending));
	})();
	const newest = latest([...(resolved === -Infinity ? [] : [resolved]), ...resolvedMoved, ...(waiting === null ? [] : [waiting])]);
	/** The first date after `newest` that was not moved. */
	const upcoming = (): number | null => {
		const from = newest === null ? -Infinity : moved.has(newest) ? dayNum(placeOf(newest)) - ZONE_SHIFT_DAYS : newest + 1;
		for (const d of open(from)) if (!moved.has(d) && (newest === null || follows(d, newest))) return d;
		return null;
	};
	/** The last date of the series while it has no record: moved dates can leave it behind, but never end the series before it. */
	const openLast = (): number | null => {
		const from = days.reduce((n, d, i) => (past.isOwn(i) ? d + 1 : n), -Infinity);
		let found: number | null = null;
		for (const d of open(from)) if (d >= from && (found === null || d > found)) found = d;
		return found;
	};
	const current = (): number | null => {
		if (waiting !== null) return waiting;
		const back = latest((rec.reopened ?? []).filter((m) => arrived(dayNum(m.date)) && isOpen(dayNum(m.date)) && holds(m)).map((m) => dayNum(m.date)));
		if (back !== null) return back;
		// The next one is the first to come due: a moved date still ahead may do so before the next of the others, or after it.
		let next = upcoming();
		for (const d of openMoved) if (isAhead(d) && (next === null || dueDay(d) < dueDay(next) || (dueDay(d) === dueDay(next) && d < next))) next = d;
		// Nothing left to come, so the open dates have an end. Without a moved date the last one is waiting above.
		return next ?? (moved.size === 0 ? null : openLast());
	};
	const now = current();
	return {
		current: now,
		arrived,
		arrivalOf,
		open,
		isOpen,
		isMissed: (d) => d !== now && newest !== null && !isAhead(d) && !follows(d, newest) && isOpen(d),
		holds,
		isPassed: (d) => days.some((x, i) => past.isOwn(i) && passes(x, d)),
		last: () => {
			if (limit !== Infinity) return limit;
			if (c.endDay === Infinity) return null;
			const given = c.spans.map((span) => (span.v.rule.afterCompletion ? null : newestIn(c, span, span.from, c.endDay, weekStart, (d) => !taken.has(d))));
			const left = [...given, ...after].filter((d) => d !== null);
			return left.length === 0 ? null : Math.max(...left);
		},
	};
}

// -- public reads --------------------------------------------------------------------

/** The version in force on `date`: the last with effectiveFrom <= date; the first one before that. */
function versionAt(rec: Recurrence, date: LocalDate): RepeatVersion {
	let found = rec.versions[0]!;
	for (const v of rec.versions) {
		if (v.effectiveFrom <= date) found = v;
		else break;
	}
	return found;
}

/** The rule in force on `date`. */
export function ruleAt(rec: Recurrence, date: LocalDate): RepeatRule {
	return versionAt(rec, date).rule;
}

/** The rule last chosen, in force from the last version on. */
export function newestRule(rec: Recurrence): RepeatRule {
	return rec.versions[rec.versions.length - 1]!.rule;
}

function* generate(c: Compiled, from: number, to: number, weekStart: WeekStart): Generator<number> {
	for (const span of c.spans) if (!span.v.rule.afterCompletion) yield* spanDates(c, span, from, to, weekStart);
}

/** Whether a fixed rule gives this date. */
function isGiven(c: Compiled, d: number, weekStart: WeekStart): boolean {
	return generate(c, d, d, weekStart).next().done !== true;
}

/**
 * Every fixed-schedule occurrence date in [from, to], strictly increasing. Rule-only: records, `end.count`
 * and `endedAt` are not applied (see projectOccurrences); `end.date` caps it. After-completion versions
 * generate nothing here: their single next date depends on the records (currentOccurrence).
 */
export function occurrencesBetween(rec: Recurrence, from: LocalDate, to: LocalDate, weekStart: WeekStart): LocalDate[] {
	if (to < from) return [];
	const out: LocalDate[] = [];
	for (const d of generate(compile(rec), dayNum(from), dayNum(to), weekStart)) out.push(dateOf(d));
	return out;
}

/** The moved dates of one task: what each was moved to, by the date it was moved from. */
export type OccurrenceMoves = ReadonlyMap<LocalDate, DateSpec>;

/** What a reading of a series depends on besides its records: today, the display zone, the week start and the moved dates. */
export type OccurrenceContext = Pick<QueryContext, "today" | "zone" | "weekStart" | "movesOf">;

/**
 * The current occurrence of a repeating task, or null when it does not repeat or the series ended
 * (`endedAt`, the task completed, the count reached, or no date left before `end.date`). `records` are
 * this task's records (others are ignored). Fixed mode: the newest date that has arrived, or the next one when that
 * is resolved; an unresolved date is missed once the next one arrives. After completion: the anchor before any record,
 * else the most recently resolved record's completedOn (done) or date (skipped) plus the interval, early or late.
 */
export function currentOccurrence(task: Task, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): LocalDate | null {
	const d = standingOf(task, records, ctx)?.current ?? null;
	return d === null ? null : dateOf(d);
}

/** `standing` of a task: null when it does not repeat or is completed. */
function standingOf(task: Task, records: readonly OccurrenceRecord[], ctx: OccurrenceContext, until?: number): Standing | null {
	if (task.recurrence === null || task.status === "completed") return null;
	return standing({ id: task.id, recurrence: task.recurrence }, ownRecords(task.id, records), ctx, until);
}

/**
 * Whether `date` can be completed or skipped: the current date, or a missed one. The same dates `projectOccurrences`
 * calls current or missed.
 */
export function isOpenOccurrence(task: Task, records: readonly OccurrenceRecord[], date: LocalDate, ctx: OccurrenceContext): boolean {
	if (!isValidLocalDate(date)) return false;
	const s = standingOf(task, records, ctx);
	const d = dayNum(date);
	return s !== null && (d === s.current || s.isMissed(d));
}

/**
 * The day the current date took over from a missed one: the day it arrived, in the display zone. Null when the current date has not
 * arrived, or was already current the day before (the date before it was resolved, or there is none).
 */
export function missedBeforeCurrent(task: Task, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): LocalDate | null {
	const s = standingOf(task, records, ctx);
	if (task.recurrence === null || s === null || s.current === null || !s.arrived(s.current)) return null;
	const day = s.arrivalOf(s.current);
	const eve = dateOf(dayNum(day) - 1);
	const rec: Recurrence = task.recurrence.reopened === undefined ? task.recurrence : { ...task.recurrence, reopened: task.recurrence.reopened.filter((m) => m.on <= eve) };
	const before = standingOf({ ...task, recurrence: rec }, records, { ...ctx, today: eve })?.current ?? null;
	return before === null || before === s.current ? null : day;
}

/**
 * The day a repeating task stands on, whose note it shows: its current date. A series that ended stays on the last day it
 * had: the date that was current then if it had arrived, else the last one resolved since it started (again) or moved.
 * Null only when the task does not repeat.
 */
export function noteDayOf(task: Task, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): LocalDate | null {
	const rec = task.recurrence;
	if (rec === null) return null;
	const current = currentOccurrence(task, records, ctx);
	if (current !== null) return current;
	const own = ownRecords(task.id, records);
	const endedAt = rec.endedAt ?? task.completedAt;
	const today = (endedAt === null ? null : instantDay(endedAt, ctx.zone)) ?? ctx.today;
	const s = standing({ id: task.id, recurrence: { ...rec, endedAt: null } }, own, { ...ctx, today });
	const last = s?.current ?? null;
	if (s !== null && last !== null && s.arrived(last)) return dateOf(last);
	const dates = own.filter((r) => counts(r, rec.anchoredAt ?? rec.countFrom)).map((r) => r.occurrenceDate).sort(compareSortKeys);
	return dates[dates.length - 1] ?? (last === null ? rec.anchor : dateOf(last));
}

/** What `r` gives for a date: its wall time and zone, else date-only. */
function specOf(r: RepeatRule, date: LocalDate): DateSpec {
	return r.time !== null && r.tz !== null ? { kind: "datetime", local: `${date}T${r.time}`, tz: r.tz } : { kind: "date", date };
}

/** What the rule in force gives for a date, whatever it was moved to; date-only for a task that no longer repeats. */
export function ruleSpec(rec: Recurrence | null, date: LocalDate): DateSpec {
	return rec === null ? { kind: "date", date } : specOf(ruleAt(rec, date), date);
}

/** The display-zone day the rule gives a date, whatever it was moved to; the date itself when the task no longer repeats. */
function ruleDay(rec: Recurrence | null, date: LocalDate, zone: string): LocalDate {
	return rec === null ? date : dateSpecDate(ruleSpec(rec, date), zone);
}

/**
 * The first day of a rule's own zone that the rule shows on `day` or later in the display zone. A time in another zone is
 * shown the day before or after its own date, so "from today" is from this date of the rule, not from the one that has
 * today's number.
 */
export function ownDayShownFrom(r: RepeatRule, day: LocalDate, zone: string): LocalDate {
	if (r.time === null || r.tz === null || r.tz === zone) return day;
	const last = dayNum(day) + ZONE_SHIFT_DAYS;
	for (let d = last - 2 * ZONE_SHIFT_DAYS; d < last; d++) if (dateSpecDate(specOf(r, dateOf(d)), zone) >= day) return dateOf(d);
	return dateOf(last);
}

/**
 * Today as a day of the series, to read the version in force today with (`ruleAt`, `describeRule`). A
 * version is in force from the day the app shows its first date, which for a time in another zone is the day before or
 * after `effectiveFrom`: so it is the day the newest version that has begun gives for today, the day a change of the
 * repeat made today starts on. `today` itself for every rule in the zone of the app or without a time.
 */
export function ownToday(rec: Recurrence, today: LocalDate, zone: string): LocalDate {
	for (let i = rec.versions.length - 1; i > 0; i--) {
		const v = rec.versions[i]!;
		const day = ownDayShownFrom(v.rule, today, zone);
		if (v.effectiveFrom <= day) return day;
	}
	return ownDayShownFrom(rec.versions[0]!.rule, today, zone);
}

/** What a done or skipped date was due then: the day, or the day and time, its record keeps. No rule changes it afterwards. */
export function recordSpec(record: OccurrenceRecord): DateSpec {
	return record.due ?? { kind: "date", date: record.occurrenceDate };
}

/** The record of `date`, among records that may be those of other tasks too. */
function recordOf(taskId: ID, date: LocalDate, records: readonly OccurrenceRecord[]): OccurrenceRecord | undefined {
	return records.find((r) => r.occurrenceDate === date && r.taskId === taskId);
}

const TAKEN_TEXT = "That date is already completed or skipped.";

/** Why `date` cannot be resolved once more: it is done or skipped already. Null when it is not. */
export function takenProblem(taskId: ID, date: LocalDate, records: readonly OccurrenceRecord[]): string | null {
	return recordOf(taskId, date, records) === undefined ? null : TAKEN_TEXT;
}

/**
 * The day and time a done or skipped date had, whatever day it was moved to. For one that was moved the rule says it, since
 * the record keeps the day it went to.
 */
function unmovedSpec(rec: Recurrence, record: OccurrenceRecord): DateSpec {
	const due = recordSpec(record);
	return dateSpecWallDate(due) === record.occurrenceDate ? due : ruleSpec(rec, record.occurrenceDate);
}

/** The display-zone day of that date: a time from another zone shows it the day before or after its own. */
function recordDay(rec: Recurrence, record: OccurrenceRecord, zone: string): LocalDate {
	return dateSpecDate(unmovedSpec(rec, record), zone);
}

/** Why no date can be moved to `day` of the display zone: one there is done or skipped already. Null when none is. */
function takenDayProblem(task: Series, day: LocalDate, records: readonly OccurrenceRecord[], zone: string): string | null {
	return records.some((r) => r.taskId === task.id && recordDay(task.recurrence, r, zone) === day) ? TAKEN_TEXT : null;
}

/** Why a repeat cannot start again on `to`: that day, or the date it would have there, is done or skipped already. Null when neither is. */
export function restartProblem(task: Series, to: DateSpec, records: readonly OccurrenceRecord[], zone: string): string | null {
	const taken = takenDayProblem(task, dateSpecDate(to, zone), records, zone);
	const own = recordOf(task.id, dateSpecWallDate(to), records);
	if (taken !== null || own === undefined) return taken;
	// It shows on another day than `to`, so the reason names it as the date it is.
	const spec = unmovedSpec(task.recurrence, own);
	return spec.kind === "datetime" ? `In ${zoneName(spec.tz)} time ${monthDayText(own.occurrenceDate)} is already completed or skipped.` : TAKEN_TEXT;
}

/** Tells whether a task has a date (`hasDate`); one that no longer repeats has only those done or skipped. */
function datesOf(task: Pick<Task, "id" | "recurrence">, records: readonly OccurrenceRecord[], weekStart: WeekStart): (date: LocalDate) => boolean {
	const rec = task.recurrence;
	if (rec === null) return (date) => recordOf(task.id, date, records) !== undefined;
	const c = compile(rec);
	const past = pastOf(c, ownRecords(task.id, records), rec.anchoredAt, weekStart);
	const after = afterDates(c, past, weekStart);
	return (date) => hasDate(c, past, after, dayNum(date), weekStart);
}

/** A change of a repeat's rule: the task before it, and the day the new rule is in force from. */
export interface RuleEdit {
	before: Task;
	from: LocalDate;
}

/**
 * The moved dates of `task` that it no longer has: a later rule could give one again, and with it the old move. After an
 * `edit` of its rule also those that were still to come then, from that day on: the new rule gives them their day.
 */
export function staleMoves(task: Pick<Task, "id" | "recurrence">, records: readonly OccurrenceRecord[], ctx: OccurrenceContext, edit?: RuleEdit): LocalDate[] {
	const moves = ctx.movesOf(task.id);
	if (moves.size === 0) return [];
	const isDate = datesOf(task, records, ctx.weekStart);
	const wasComing = (date: LocalDate) => edit !== undefined && date >= edit.from && (dayKindOf(edit.before, records, date, ctx, undefined) ?? "future") === "future";
	return [...moves.keys()].filter((date) => !isDate(date) || wasComing(date));
}

/** The spec of an open date the series has: what it was moved to, else what the rule gives. */
function openSpec(task: Pick<Task, "id" | "recurrence">, date: LocalDate, ctx: Pick<OccurrenceContext, "movesOf">): DateSpec {
	return ctx.movesOf(task.id).get(date) ?? ruleSpec(task.recurrence, date);
}

/**
 * The spec of one occurrence: what a done or skipped one was due (`recordSpec`), else what the date was moved to, else what
 * the rule gives. A move of a date the series no longer gives is ignored.
 */
export function occurrenceSpec(task: Pick<Task, "id" | "recurrence">, date: LocalDate, ctx: Pick<OccurrenceContext, "movesOf" | "weekStart">, records: readonly OccurrenceRecord[]): DateSpec {
	const record = recordOf(task.id, date, records);
	if (record !== undefined) return recordSpec(record);
	return ctx.movesOf(task.id).has(date) && datesOf(task, records, ctx.weekStart)(date) ? openSpec(task, date, ctx) : ruleSpec(task.recurrence, date);
}

/**
 * What `date` was before it was moved alone: what the rule gives it. Null when it was not moved, or is no date of the task
 * (any more). A move outlives completing the date. One done or skipped before the repeat last started again was given by a
 * rule that is gone, so only its day is known.
 */
export function movedFrom(task: Pick<Task, "id" | "recurrence">, date: LocalDate, ctx: Pick<OccurrenceContext, "movesOf" | "weekStart">, records: readonly OccurrenceRecord[]): DateSpec | null {
	const to = ctx.movesOf(task.id).get(date);
	if (to === undefined) return null;
	const record = recordOf(task.id, date, records);
	if (record === undefined && !datesOf(task, records, ctx.weekStart)(date)) return null;
	const shown = record === undefined ? to : recordSpec(record);
	if (record !== undefined && !counts(record, task.recurrence?.anchoredAt)) return dateSpecWallDate(shown) === date ? null : { kind: "date", date };
	const own = ruleSpec(task.recurrence, date);
	return sameDateSpec(own, shown) ? null : own;
}

/** The display-zone day of one occurrence, moved or not (`occurrenceSpec`). */
export function occurrenceDay(task: Pick<Task, "id" | "recurrence">, date: LocalDate, ctx: Pick<OccurrenceContext, "movesOf" | "weekStart" | "zone">, records: readonly OccurrenceRecord[]): LocalDate {
	return dateSpecDate(occurrenceSpec(task, date, ctx, records), ctx.zone);
}

/**
 * The occurrence date behind the schedule a row shows, among the open ones: the current date when it shows that, else the
 * date of that very day, else the one moved there. The day of the schedule itself when none of them shows it.
 */
export function occurrenceDateOf(task: Task, records: readonly OccurrenceRecord[], shown: DateSpec, ctx: OccurrenceContext): LocalDate {
	const day = dateSpecWallDate(shown);
	const moves = ctx.movesOf(task.id);
	const s = moves.size === 0 ? null : standingOf(task, records, ctx, dayNum(day));
	if (s === null) return day;
	const dates = [...(s.current === null ? [] : [dateOf(s.current)]), day, ...[...moves.keys()].reverse()];
	return dates.find((date) => sameDateSpec(openSpec(task, date, ctx), shown) && s.isOpen(dayNum(date))) ?? day;
}

/** When the task is due. `task.scheduled` when it does not repeat; the current occurrence when it does. */
export function effectiveSchedule(task: Task, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): DateSpec | null {
	if (task.recurrence === null) return task.scheduled;
	const date = currentOccurrence(task, records, ctx);
	return date === null ? null : openSpec(task, date, ctx);
}

/** True when the stored end applies: `endedAt` set, the count reached, or no date left before `end.date`. */
export function isSeriesEnded(task: Series, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): boolean {
	return (standing(task, records, ctx)?.current ?? null) === null;
}

/** How many occurrences a count end still allows; null without a count. */
export function remainingCount(rec: Recurrence, records: readonly OccurrenceRecord[]): number | null {
	return rec.end.kind === "count" ? Math.max(0, rec.end.count - countedRecords(rec, records)) : null;
}

// -- descriptions --------------------------------------------------------------------

const NTH: Readonly<Record<number, string>> = { 1: "first", 2: "second", 3: "third", 4: "fourth", [-1]: "last" };

/** "1st", "2nd", "3rd", "11th", "22nd", "31st". */
export function ordinal(n: number): string {
	const tens = n % 100;
	if (tens >= 11 && tens <= 13) return `${n}th`;
	const suffix = n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
	return `${n}${suffix}`;
}

/** "Oct 9", or with `long` "October 9" (an accessible name): the month and day of a date, always English. */
export function monthDayText(date: LocalDate, long = false): string {
	return `${(long ? MONTH_LONG : MONTH_SHORT)[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;
}

/** The month and day of a date, with the year when it is not `today`'s: "Mar 31", "Mar 31, 2028". */
export function monthDayYearText(date: LocalDate, today: LocalDate): string {
	const year = date.slice(0, 4);
	return year === today.slice(0, 4) ? monthDayText(date) : `${monthDayText(date)}, ${year}`;
}

/** The weekday of a date. */
export function weekdayOf(date: LocalDate): Weekday {
	return WEEKDAYS[isoWeekday(dayNum(date)) - 1]!;
}

/**
 * A rule inside a sentence or a label: "every Fri" (the repeat mark, notices, Quick Add's row, chip and pill). The repeat
 * picker and the details' Repeat row have a second wording, `shortRuleText` in `ui/repeat.ts`: a line of its own that
 * follows the first day of the week. Both read the rule through `explicitRule` and share the words below it.
 */
function describeVersion(rule: RepeatRule, anchor: LocalDate): string {
	const r = explicitRule(rule, anchor);
	const k = r.interval;
	if (r.afterCompletion) return `${plural(k, FREQ_UNIT[r.freq])} after done`;
	if (r.freq === "daily") return k === 1 ? "every day" : `every ${k} days`;
	if (r.freq === "yearly") {
		// The mark stays short; the repeat picker spells out the Feb 29 fallback.
		const on = `on ${monthDayText(anchor)}`;
		return k === 1 ? `yearly ${on}` : `every ${k} years ${on}`;
	}
	if (r.freq === "weekly") {
		const days = WEEKDAYS.filter((d) => r.weekdays?.includes(d));
		let list: string;
		if (days.length === 7) list = k === 1 ? "day" : "daily";
		else if (isEveryWeekday(days)) list = k === 1 ? "weekday" : "weekdays";
		else list = days.map((d) => WEEKDAY_SHORT[d]).join(", ");
		return k === 1 ? `every ${list}` : `every ${k} weeks, ${list}`;
	}
	const m = r.monthly;
	if (m !== null && m.kind === "nth") {
		const what = `on the ${NTH[m.n] ?? ""} ${WEEKDAY_LONG[m.weekday]}`;
		return k === 1 ? `monthly ${what}` : `every ${k} months ${what}`;
	}
	if (m !== null && m.kind === "lastDay") return k === 1 ? "monthly on the last day" : `every ${k} months on the last day`;
	// The mark stays short; the repeat picker spells out the month-end fallback.
	const on = `on the ${ordinal(m?.day ?? Number(anchor.slice(8, 10)))}`;
	return k === 1 ? `monthly ${on}` : `every ${k} months ${on}`;
}

/** "every Fri", "3 days after done", "monthly on the 1st", "yearly on Mar 14" (the repeat mark's label). `at` picks the version (default: the last). */
export function describeRule(rec: Recurrence, at?: LocalDate): string {
	const v = at === undefined ? rec.versions[rec.versions.length - 1]! : versionAt(rec, at);
	return describeVersion(v.rule, rec.anchor);
}

/** "ends Dec 31", "ends after 10 times", or null when it never ends. The year shows when it differs from `today`'s. */
export function describeEnd(rec: Pick<Recurrence, "end">, today?: LocalDate): string | null {
	const end = rec.end;
	if (end.kind === "never") return null;
	if (end.kind === "count") return `ends after ${plural(end.count, "time")}`;
	return `ends ${monthDayYearText(end.date, today ?? end.date)}`;
}

// -- writes, as plans ----------------------------------------------------------------

/**
 * The series of `task` after `date` was reopened (its record is already gone from `records`), with a mark
 * (`Recurrence.reopened`) when a later date would keep it missed: one that has arrived, or one resolved ahead of time.
 * The stored series itself when it needs none. Marks that no longer hold are dropped.
 */
export function reopenedSeries(task: Series, records: readonly OccurrenceRecord[], date: LocalDate, ctx: OccurrenceContext): Recurrence {
	const rec = task.recurrence;
	const s = standing(rec.endedAt === null ? task : { id: task.id, recurrence: { ...rec, endedAt: null } }, records, ctx);
	const d = dayNum(date);
	if (s === null || !s.isOpen(d) || !(s.isPassed(d) || (s.arrived(d) && s.current !== d))) return rec;
	const kept = (rec.reopened ?? []).filter((m) => m.date !== date && s.isOpen(dayNum(m.date)) && s.holds(m));
	return { ...rec, reopened: [...kept, { date, on: ctx.today }] };
}

/** A changed series without the reopened dates its rules no longer give. */
export function withoutStaleReopened(rec: Recurrence, weekStart: WeekStart): Recurrence {
	if (rec.reopened === undefined) return rec;
	const { reopened, ...rest } = rec;
	const kept = reopened.filter((m) => isGiven(compile(rec), dayNum(m.date), weekStart));
	if (kept.length === reopened.length) return rec;
	return kept.length === 0 ? rest : { ...rest, reopened: kept };
}

/** Which one of its weekday `date` is in its month; the 5th is the last. */
export function nthOfMonth(date: LocalDate): Extract<MonthlyOn, { kind: "nth" }>["n"] {
	const n = Math.ceil(Number(date.slice(8, 10)) / 7);
	return n >= 5 ? -1 : (n as 1 | 2 | 3 | 4);
}

/**
 * The rule of a series that starts again on `to`, where its date `from` moves. One picked weekday becomes that of `to`.
 * Several stay when `to` is one of them; else only the weekday that moved changes. A day of the month that does not give
 * `to` becomes the one of `to`: its date, or its place among its weekday ("the 2nd Wednesday"). Every other rule counts
 * from the new first date.
 */
export function movedRule(r: RepeatRule, from: LocalDate | null, to: LocalDate): RepeatRule {
	if (r.afterCompletion) return r;
	const weekday = weekdayOf(to);
	if (r.freq === "weekly" && r.weekdays !== null) {
		if (r.weekdays.includes(weekday)) return r;
		const kept = r.weekdays.length === 1 ? [] : r.weekdays.filter((d) => from === null || d !== weekdayOf(from));
		return { ...r, weekdays: WEEKDAYS.filter((d) => d === weekday || kept.includes(d)) };
	}
	const m = r.freq === "monthly" ? r.monthly : null;
	const { mi, day } = monthIndexOf(dayNum(to));
	if (m === null || monthlyDay(mi, m, day) === dayNum(to)) return r;
	if (m.kind !== "nth") return { ...r, monthly: { kind: "day", day } };
	const isLast = m.n === -1 && day + 7 > daysInMonth(mi);
	return { ...r, monthly: { kind: "nth", n: isLast ? -1 : nthOfMonth(to), weekday } };
}

/** `rule` at the time and zone of `spec`; all day when it has none. */
export function ruleAtTimeOf(rule: RepeatRule, spec: DateSpec): RepeatRule {
	return spec.kind === "datetime" ? { ...rule, time: wallClockOf(spec.local), tz: spec.tz } : { ...rule, time: null, tz: null };
}

/**
 * The rule of a repeat that starts again on `to`, where its date `from` moves: the one last chosen, on the day and at the
 * time of `to`. It is then in the zone of `to` (the display zone for a day without a time), where the picked weekdays of
 * a rule timed elsewhere show a day before or after their own: they are named as they show there, so the ones that stay
 * stay on their days. One shift serves all of them: that of the date that moves.
 *
 * A rule for every second week or more counts whole weeks. There a weekday that stays and shows in the week before or
 * after its own would come a whole week away under its new name, so the weekdays keep their names: a day off, as up to 0.7.0.
 */
export function restartedRule(rec: Recurrence, from: LocalDate | null, to: DateSpec, { zone, weekStart }: Pick<OccurrenceContext, "zone" | "weekStart">): RepeatRule {
	const r = explicitRule(newestRule(rec), rec.anchor);
	const own = from ?? rec.anchor;
	const shift = dayNum(dateSpecDate(specOf(r, own), to.kind === "datetime" ? to.tz : zone)) - dayNum(own);
	const named = ruleAtTimeOf(movedRule(r, from, dateSpecWallDate(to)), to);
	if (shift === 0 || r.freq !== "weekly" || r.weekdays === null) return named;
	const k = WEEKDAYS.length;
	const shown = (d: Weekday) => WEEKDAYS[(WEEKDAYS.indexOf(d) + shift + k) % k]!;
	const days = r.weekdays.map(shown);
	const there = { ...r, weekdays: WEEKDAYS.filter((d) => days.includes(d)) };
	const moved = movedRule(there, from === null ? null : dateOf(dayNum(from) + shift), dateSpecWallDate(to));
	const first = WEEKDAYS.indexOf(r.weekStart ?? weekStart);
	const leavesWeek = (d: Weekday) => {
		const place = ((WEEKDAYS.indexOf(d) - first + k) % k) + shift;
		return place < 0 || place >= k;
	};
	if (intervalOf(r) > 1 && r.weekdays.some((d) => leavesWeek(d) && moved.weekdays!.includes(shown(d)))) return named;
	return ruleAtTimeOf(moved, to);
}

/**
 * A new value for the date `date` of a series, as its rule keeps it. A time is entered in the display zone and kept there,
 * so it shows as entered on every later date, also over a clock change. Only where the date shows on a day with another
 * number than its own, a new time on that day is that moment written in the zone of the rule's time, while it still is on
 * the date there: the date stays the date it is, with its records, notes and moves. The moment the date has is no change,
 * so it is the rule's own value. Any other value is returned as it is.
 */
function timeOnOwnDay(rec: Recurrence, date: LocalDate, to: DateSpec, zone: string): DateSpec {
	const own = ruleSpec(rec, date);
	const shown = dateSpecDate(own, zone);
	if (to.kind === "date" || own.kind === "date" || own.tz === to.tz || dateSpecDate(to, zone) !== shown) return to;
	const local = dateSpecDisplayLocal(to, own.tz);
	if (local === null) return to;
	const there: DateSpec = { kind: "datetime", local, tz: own.tz };
	return sameDateSpec(there, own) || (shown !== date && dateSpecWallDate(there) === date) ? there : to;
}

/**
 * Whether `kept`, the new value of the date `date` as the repeat keeps it (`timeOnOwnDay`), leaves it the date it is: on the
 * same day of its own zone, and shown on the day the date shows. A time from another zone shows on another day than its
 * own: there a value on the day with the date's number is a move to another day. A date without a time is the day itself.
 */
function staysOnDate(rec: Recurrence, date: LocalDate, kept: DateSpec, zone: string): boolean {
	if (dateSpecWallDate(kept) !== date) return false;
	const own = ruleSpec(rec, date);
	return own.kind === "date" || dateSpecDate(kept, zone) === dateSpecDate(own, zone);
}

/** What moving the current date to a new value with every later one does to the repeat. */
export interface LaterMove {
	/** The new value as the repeat keeps it. */
	kept: DateSpec;
	/** Whether the date stays the date it is, so at most its time changes. */
	stays: boolean;
	/** Whether the repeat starts again on the new day (`restartedRule`), and gives no date before it. */
	isRestart: boolean;
}

/** What "This and all later dates" does for the current `date` moved to `to`: the write does it and the question says it. */
export function laterMove(task: Task & { recurrence: Recurrence }, records: readonly OccurrenceRecord[], date: LocalDate, to: DateSpec, ctx: OccurrenceContext): LaterMove {
	const kept = timeOnOwnDay(task.recurrence, date, to, ctx.zone);
	// Back on its own day it may be ahead again, with an older open date current: then the repeat starts there.
	const moves = new Map(ctx.movesOf(task.id));
	moves.delete(date);
	const stays = staysOnDate(task.recurrence, date, kept, ctx.zone) && currentOccurrence(task, records, { ...ctx, movesOf: () => moves }) === date;
	return { kept, stays, isRestart: !stays || ruleAt(task.recurrence, date).afterCompletion };
}

/** What a step from `date` to the one before or after it reads: the series, what is behind it, the open after-completion dates and the day number. */
function stepFrom(task: Series, records: readonly OccurrenceRecord[], date: LocalDate, { weekStart }: OccurrenceContext) {
	const c = compile(task.recurrence);
	const past = pastOf(c, ownRecords(task.id, records), task.recurrence.anchoredAt, weekStart);
	return { c, past, open: afterDates(c, past, weekStart), d: dayNum(date) };
}

/**
 * The date before `date` in the history of the task: the newest one the series gives or that was done or skipped, also in
 * an earlier repeat. Null when `date` is the first.
 */
function previousDateOf(task: Series, records: readonly OccurrenceRecord[], date: LocalDate, ctx: OccurrenceContext): LocalDate | null {
	const { c, past, open, d } = stepFrom(task, records, date, ctx);
	const given = c.spans.map((span) => (span.v.rule.afterCompletion ? null : newestIn(c, span, span.from, d - 1, ctx.weekStart, () => true)));
	const before = [...given, ...open, ...past.days].filter((x) => x !== null && x < d) as number[];
	return before.length === 0 ? null : dateOf(Math.max(...before));
}

/** The date after `date` that the end still allows, or that was done or skipped ahead of time; null when `date` is the last. */
export function nextDateOf(task: Series, records: readonly OccurrenceRecord[], date: LocalDate, ctx: OccurrenceContext): LocalDate | null {
	const { c, past, open: afterCompletion, d } = stepFrom(task, records, date, ctx);
	const given = generate(c, d + 1, Infinity, ctx.weekStart).next();
	const open = [given.done === true ? null : given.value, ...afterCompletion].filter((x) => x !== null && x > d) as number[];
	const s = open.length === 0 ? null : standing(task, past.records, ctx, Math.max(...open));
	const after = [...open.filter((x) => s?.isOpen(x)), ...past.days.filter((x, k) => x > d && past.isOwn(k))];
	return after.length === 0 ? null : dateOf(Math.min(...after));
}

/** The last day there is. */
const LAST_DAY = dayNum("9999-12-31");

/** What a series has ahead of it, as the days its dates show in the display zone. */
export interface ComingDates {
	/** The current date and those after it. When the repeat counts from completion only the one that follows if the current date is done today. */
	dates: LocalDate[];
	/** The last date before the end; null without an end, and when the repeat counts from completion. */
	last: LocalDate | null;
}

/**
 * The first `n` dates a series has ahead, and its last one. No dates when it is over. A long count or a far end costs nothing.
 * `now` is the moment "if done today" supposes; without it the completion counts from today as the app shows it.
 */
export function comingDates(task: Series, records: readonly OccurrenceRecord[], n: number, ctx: OccurrenceContext, now?: Instant): ComingDates {
	const own = ownRecords(task.id, records);
	const s = standing(task, own, ctx, LAST_DAY);
	const current = s?.current ?? null;
	if (s === null || current === null) return { dates: [], last: null };
	const dayOf = (d: number) => occurrenceDay(task, dateOf(d), ctx, own);
	if (newestRule(task.recurrence).afterCompletion) {
		// Resolved after every other record, so the next date counts from it.
		const completedOn = now === undefined ? ctx.today : completionDay(task.recurrence, dateOf(current), now, ctx.today);
		const done: OccurrenceRecord = { taskId: task.id, occurrenceDate: dateOf(current), status: "done", resolvedAt: "9999-12-31T23:59:59.999Z", auto: false, completedOn };
		const next = standing(task, [...own, done], ctx)?.current ?? null;
		return { dates: next === null ? [] : [dayOf(next)], last: null };
	}
	const isComing = (d: number) => d !== current && !s.isMissed(d);
	// The moved dates are out of order, so they are looked at apart from the others.
	const moved = [...ctx.movesOf(task.id).keys()].map(dayNum).filter((d) => s.isOpen(d) && isComing(d));
	const others: number[] = [];
	for (const d of s.open(Math.min(current, dayNum(dayOf(current))))) {
		if (others.length >= n || d > LAST_DAY) break;
		if (isComing(d) && !moved.includes(d)) others.push(d);
	}
	const last = s.last();
	return { dates: [dayOf(current), ...[...moved, ...others].map(dayOf).sort(compareSortKeys)].slice(0, n), last: last === null ? null : dayOf(last) };
}

/** What a move of one date takes along: nothing ("only" this date), or every "later" date too: the repeat starts again there. */
export type MoveScope = "only" | "later";

/** Per scope why a date cannot move there, or null when it can; `isSame` when both come to the same, so there is nothing to choose. */
export type MoveChoices = Readonly<Record<MoveScope, string | null>> & { readonly isSame: boolean };

/** Why a subtask takes no repeat. */
export const SUBTASK_REPEAT_TEXT = "A subtask cannot repeat.";

/** Why an ended series takes no new date: it repeats again only through Reopen. */
export const REPEAT_ENDED_TEXT = "This repeat has ended. Reopen the task to change its date.";

const UNMOVABLE: Readonly<Record<Exclude<ProjectedKind, "current" | "future">, string>> = {
	done: "A completed day cannot be moved.",
	skipped: "A skipped day cannot be moved.",
	missed: "A missed day cannot be moved.",
	noted: "This task is not due on that date.",
};

/**
 * Why a new time, or none, on the day a date shows cannot go to every later date, where the days the app shows give no
 * reason: in `tz`, the zone of the rule's time, it is on the day of the date before it, `previous`, or earlier. The repeat
 * cannot keep its date then (`timeOnOwnDay`), and that day is not free for it to start again on. Null when it is on a later
 * day there.
 */
function elsewhereProblem(taskId: ID, tz: string | null, to: DateSpec, previous: LocalDate | null, records: readonly OccurrenceRecord[]): string | null {
	if (tz === null || previous === null) return null;
	const there = to.kind === "date" ? to.date : dateSpecDate(to, tz);
	if (there > previous) return null;
	// A day without a time is the same day in every zone: there the reason is where the date before it is.
	const [what, date, after] = to.kind === "date" ? ["the date before it", previous, "that"] : ["this", there, "the date before it"];
	const reason = recordOf(taskId, date, records) === undefined ? `and it has to stay after ${after}` : "which is already completed or skipped";
	return `In ${zoneName(tz)} time ${what} is on ${monthDayText(date)}, ${reason}.`;
}

/**
 * The one rule of where one `date` of a repeating task can move: the current date or a coming one, to a day after the
 * date before it and, for that date alone, before the next one. Only the current date takes the later ones along. A
 * neighbour that was moved counts with both its days, so it can always go back. The same day at another time is always
 * possible. Days are those of the display zone.
 */
export function moveChoices(task: Task | undefined, records: readonly OccurrenceRecord[], date: LocalDate, to: DateSpec, ctx: OccurrenceContext): MoveChoices {
	const refused = (reason: string): MoveChoices => ({ only: reason, later: reason, isSame: false });
	if (task === undefined) return refused("The task no longer exists.");
	if (task.recurrence === null) return refused("This task does not repeat.");
	if (!isActiveSeries(task)) return refused(REPEAT_ENDED_TEXT);
	const kind = dayKindOf(task, records, date, ctx, undefined) ?? "noted";
	if (kind !== "current" && kind !== "future") return refused(UNMOVABLE[kind]);
	const rec = task.recurrence;
	const daysOf = (d: LocalDate) => {
		const record = recordOf(task.id, d, records);
		return [record === undefined ? ruleDay(rec, d, ctx.zone) : recordDay(rec, record, ctx.zone), occurrenceDay(task, d, ctx, records)].sort(compareSortKeys) as [LocalDate, LocalDate];
	};
	const previous = previousDateOf(task, records, date, ctx);
	const next = nextDateOf(task, records, date, ctx);
	const day = dateSpecDate(to, ctx.zone);
	const kept = timeOnOwnDay(rec, date, to, ctx.zone);
	const [, floor] = previous === null ? [null, null] : daysOf(previous);
	const [ceiling] = next === null ? [null] : daysOf(next);
	const early = floor !== null && day <= floor ? `It has to stay after the date before it, ${monthDayText(floor)}.` : null;
	const late = ceiling !== null && day >= ceiling ? `Not possible: the next one is on ${monthDayText(ceiling)}.` : null;
	const rule = newestRule(rec);
	const later = (): string | null => {
		if (kind === "future") return "Only the current date can move with every later one.";
		if (staysOnDate(rec, date, kept, ctx.zone)) return null;
		return (day === ruleDay(rec, date, ctx.zone) ? elsewhereProblem(task.id, ruleAt(rec, date).tz, to, previous, records) : null) ?? restartProblem({ id: task.id, recurrence: rec }, kept, records, ctx.zone) ?? early;
	};
	return {
		only: daysOf(date).includes(day) ? null : (early ?? late ?? takenDayProblem({ id: task.id, recurrence: rec }, day, records, ctx.zone)),
		later: later(),
		isSame: kind === "current" && rule.afterCompletion && ruleAt(rec, date) === rule && sameDateSpec(specOf(rule, dateSpecWallDate(kept)), to),
	};
}

/**
 * "missed": an unresolved date that is no longer current, because a later one arrived. "noted": a date the series does
 * not give (any more) that has its own note; it only shows the note, and is never completed, skipped, current or counted.
 */
export type ProjectedKind = "done" | "skipped" | "current" | "missed" | "future" | "noted";

/** One date of a task and what it is. */
interface DatedKind {
	date: LocalDate;
	kind: ProjectedKind;
}

export interface ProjectedOccurrence extends DatedKind {
	/** The day, or the day and time, it shows (`projectedSpec`). */
	spec: DateSpec;
}

/** The dates of a task in [from, to] without a record, by their own date, whatever they were moved to; `s` is where its series stands. */
function openDaysIn(task: Task, records: readonly OccurrenceRecord[], s: Standing | null, from: LocalDate, to: LocalDate, overrides: readonly OccurrenceOverride[]): DatedKind[] {
	const rec = task.recurrence;
	const out: DatedKind[] = [];
	if (rec !== null && s !== null) {
		const start = dayNum(from);
		const last = dayNum(to);
		const isAfter = (d: number) => ruleAt(rec, dateOf(d)).afterCompletion;
		const showsFuture = s.current !== null && !isAfter(s.current);
		for (const d of s.open(start)) {
			if (d > last) break;
			if (d < start) continue;
			const kind = d === s.current ? "current" : s.isMissed(d) ? "missed" : "future";
			if (kind !== "future" || (showsFuture && !isAfter(d))) out.push({ date: dateOf(d), kind });
		}
	}
	const noted = overrides.filter((o) => o.note !== null && o.taskId === task.id && o.occurrenceDate >= from && o.occurrenceDate <= to);
	if (noted.length > 0) {
		const shown = new Set(out.map((o) => o.date));
		for (const r of records) if (r.taskId === task.id) shown.add(r.occurrenceDate);
		for (const { occurrenceDate: date } of noted) if (!shown.has(date)) out.push({ date, kind: "noted" });
	}
	return out;
}

/**
 * A series' occurrences shown in [from, to] for the calendar, by date: records as done or skipped, the current occurrence,
 * the missed dates, and (fixed mode) the later dates the end still allows. An ended series shows its records only;
 * after completion shows its next date only. A date of `overrides` (what its days have of their own) with a note that is
 * none of these is "noted", so a day with a note stays on its date whatever happens to the repeat. A task that no longer
 * repeats keeps its records and those days. A date is in the range of the day it shows (`projectedSpec`).
 */
export function projectOccurrences(
	task: Task,
	records: readonly OccurrenceRecord[],
	from: LocalDate,
	to: LocalDate,
	ctx: OccurrenceContext,
	overrides: readonly OccurrenceOverride[] = [],
): ProjectedOccurrence[] {
	if (to < from) return [];
	const s = standingOf(task, records, ctx, dayNum(to));
	const isIn = (day: LocalDate) => day >= from && day <= to;
	const out: ProjectedOccurrence[] = [];
	for (const r of records) {
		if (r.taskId === task.id && isIn(r.due === undefined ? r.occurrenceDate : dateSpecWallDate(r.due))) out.push({ date: r.occurrenceDate, kind: r.status, spec: recordSpec(r) });
	}
	const open = openDaysIn(task, records, s, from, to, overrides);
	const moves = ctx.movesOf(task.id);
	for (const [date, spec] of moves) if (!isIn(date) && isIn(dateSpecWallDate(spec))) open.push(...openDaysIn(task, records, s, date, date, overrides));
	for (const o of open) {
		// None of these has a record, and only a noted one may be no date of the series: the others need no lookup.
		const spec = o.kind !== "noted" ? openSpec(task, o.date, ctx) : moves.has(o.date) ? projectedSpec(task, o, ctx, records) : { kind: "date" as const, date: o.date };
		if (isIn(dateSpecWallDate(spec))) out.push({ ...o, spec });
	}
	return out.sort((a, b) => compareSortKeys(a.date, b.date));
}

/**
 * What one projected date shows: its spec (`occurrenceSpec`). A day that only shows for its note is all day, on the day it
 * was moved to if it was: the repeat gives it no time.
 */
export function projectedSpec(task: Task, { date, kind }: DatedKind, ctx: Pick<OccurrenceContext, "movesOf" | "weekStart">, records: readonly OccurrenceRecord[]): DateSpec {
	const spec = occurrenceSpec(task, date, ctx, records);
	return kind === "noted" ? { kind: "date", date: dateSpecWallDate(spec) } : spec;
}

/** What one `day` of a task is, `own` being its override; null for a day the task does not have (any more). */
export function dayKindOf(task: Task, records: readonly OccurrenceRecord[], day: LocalDate, ctx: OccurrenceContext, own: OccurrenceOverride | undefined): ProjectedKind | null {
	if (!isValidLocalDate(day)) return null;
	const record = recordOf(task.id, day, records);
	if (record !== undefined) return record.status;
	return openDaysIn(task, records, standingOf(task, records, ctx, dayNum(day)), day, day, own === undefined ? [] : [own])[0]?.kind ?? null;
}

// -- copies --------------------------------------------------------------------------

/**
 * A rule whose "the anchor's weekday / day of month" is spelled out, so a new anchor keeps the dates:
 * weekly without weekdays → the anchor's weekday; monthly `monthly: null` → `{ kind: "day", day }` of
 * the anchor. After-completion rules are returned unchanged.
 */
export function explicitRule(r: RepeatRule, anchor: LocalDate): RepeatRule {
	if (r.afterCompletion) return r;
	if (r.freq === "weekly" && (r.weekdays === null || r.weekdays.length === 0)) return { ...r, weekdays: [weekdayOf(anchor)] };
	if (r.freq === "monthly" && r.monthly === null) return { ...r, monthly: { kind: "day", day: Number(anchor.slice(8, 10)) } };
	return r;
}

/**
 * The series of a copy ("Duplicate"): it starts at the source's current occurrence when that is today
 * or later, else at its first date on or after today (today in after-completion mode, or when the source
 * has no date left), so the copy is never overdue from day one. Only the rule in force then is kept
 * (later versions counted their periods from the source's anchor, so they would shift), with "the
 * anchor's weekday / day" spelled out; the end is kept (a passed end date becomes never); no history, not
 * ended, no `anchoredAt`, `countFrom`, reopened or moved dates: it follows the rule.
 */
export function restartedSeries(task: Task & { recurrence: Recurrence }, records: readonly OccurrenceRecord[], ctx: OccurrenceContext): Recurrence {
	const rec = task.recurrence;
	const { today, weekStart } = ctx;
	const cur = currentOccurrence(task, records, ctx);
	// Today as a date of the rule: the anchor is a day of the rule's own zone.
	const from = ownToday(rec, today, ctx.zone);
	let anchor = from;
	if (cur !== null && ruleDay(rec, cur, ctx.zone) >= today) anchor = cur;
	else if (!ruleAt(rec, from).afterCompletion) {
		const next = generate(compile(rec), dayNum(from), Infinity, weekStart).next();
		if (next.done !== true) anchor = dateOf(next.value);
	}
	// A yearly rule takes its month and day from the anchor: a copy of a Feb 29 series is anchored on its clamped
	// date (Feb 28), so it falls on Feb 28 in leap years too.
	const versions = [{ effectiveFrom: anchor, rule: explicitRule(ruleAt(rec, anchor), rec.anchor) }];
	// An end date that leaves the copy no date of its own is dropped: the sweep would end the copy at once.
	const end: RepeatEnd = rec.end.kind === "date" && repeatEndProblem(rec.end, { anchor, versions }, weekStart) !== null ? { kind: "never" } : rec.end;
	const { anchoredAt: _moved, countFrom: _counted, reopened: _reopened, ...rest } = rec;
	return { ...rest, anchor, versions, end, endedAt: null };
}

// -- indexes for views ---------------------------------------------------------------

/** A record of one day of a task. */
type DayRecord = OccurrenceRecord | OccurrenceOverride;

const indexCache = new WeakMap<ReadonlyMap<string, DayRecord>, ReadonlyMap<ID, readonly DayRecord[]>>();
const NO_RECORDS: readonly OccurrenceRecord[] = [];

/**
 * Records (or overrides) by task, each list sorted by occurrenceDate and frozen. Cached per (immutable) map. Date order
 * is not resolution order: an after-completion record done early can be dated before a record resolved
 * earlier. Order by `resolvedAt` where resolution order matters (history).
 */
export function indexOccurrenceRecords<R extends DayRecord>(map: ReadonlyMap<string, R>): ReadonlyMap<ID, readonly R[]> {
	// The index of a map holds that map's own records.
	const known = indexCache.get(map) as ReadonlyMap<ID, readonly R[]> | undefined;
	if (known !== undefined) return known;
	const byTask = new Map<ID, R[]>();
	for (const r of map.values()) {
		let list = byTask.get(r.taskId);
		if (list === undefined) {
			list = [];
			byTask.set(r.taskId, list);
		}
		list.push(r);
	}
	for (const list of byTask.values()) {
		list.sort((a, b) => compareSortKeys(a.occurrenceDate, b.occurrenceDate));
		Object.freeze(list);
	}
	indexCache.set(map, byTask);
	return byTask;
}

/** The records (or overrides) of one task, as the index has them. */
export function recordsOf<R extends DayRecord>(map: ReadonlyMap<string, R>, taskId: ID): readonly R[] {
	return indexOccurrenceRecords(map).get(taskId) ?? [];
}

const NO_MOVES: OccurrenceMoves = new Map();
const movesCache = new WeakMap<readonly OccurrenceOverride[], OccurrenceMoves>();

/** The reader behind `movesOf`: the moved dates of one task, from the index and kept with it. A task without any costs one lookup. */
export function movesResolver(state: { readonly occurrenceOverrides: ReadonlyMap<string, OccurrenceOverride> }): (taskId: ID) => OccurrenceMoves {
	const index = indexOccurrenceRecords(state.occurrenceOverrides);
	return (taskId) => {
		const own = index.get(taskId);
		if (own === undefined) return NO_MOVES;
		let moves = movesCache.get(own);
		if (moves === undefined) {
			moves = new Map(own.flatMap((o) => (o.movedTo === undefined ? [] : [[o.occurrenceDate, o.movedTo]])));
			movesCache.set(own, moves);
		}
		return moves;
	};
}

/** A per-call resolver of effectiveSchedule: a view resolves thousands of tasks against one index. */
export function scheduleResolver(
	state: { readonly occurrenceRecords: ReadonlyMap<string, OccurrenceRecord> },
	ctx: QueryContext,
): (task: Task) => DateSpec | null {
	const index = indexOccurrenceRecords(state.occurrenceRecords);
	const cache = new Map<Task, DateSpec | null>();
	return (task) => {
		if (task.recurrence === null) return task.scheduled;
		let spec = cache.get(task);
		if (spec === undefined) {
			spec = effectiveSchedule(task, index.get(task.id) ?? NO_RECORDS, ctx);
			cache.set(task, spec);
		}
		return spec;
	};
}

/**
 * A per-call resolver of the note a task shows: that of `day`, else a plain task's own or a repeating task's on the day
 * it stands on (`noteDayOf`). A task without a day note costs one lookup.
 */
export function noteResolver(
	state: { readonly occurrenceRecords: ReadonlyMap<string, OccurrenceRecord>; readonly occurrenceOverrides: ReadonlyMap<string, OccurrenceOverride> },
	ctx: OccurrenceContext,
): (task: Task, day?: LocalDate) => DescriptionNote | null {
	const records = indexOccurrenceRecords(state.occurrenceRecords);
	const overrides = indexOccurrenceRecords(state.occurrenceOverrides);
	const days = new Map<Task, LocalDate | null>();
	return (task, day) => {
		if (task.recurrence === null && day === undefined) return task.descriptionNote;
		if (!overrides.has(task.id)) return null;
		let shown = day ?? days.get(task);
		if (shown === undefined) {
			shown = noteDayOf(task, records.get(task.id) ?? NO_RECORDS, ctx);
			days.set(task, shown);
		}
		return shown === null ? null : (state.occurrenceOverrides.get(occurrenceRecordId(task.id, shown))?.note ?? null);
	};
}

// -- rule input (the services) --------------------------------------------------------

/** Why a rule cannot be stored, or null when it can (the services refuse with this message). */
export function repeatRuleProblem(rule: RepeatRule): string | null {
	if (!(REPEAT_FREQS as readonly unknown[]).includes(rule.freq)) return "That repeat is not available.";
	if (typeof rule.interval !== "number" || !Number.isInteger(rule.interval) || rule.interval < 1 || rule.interval > MAX_INTERVAL) {
		return `Repeat every 1 to ${MAX_INTERVAL}.`;
	}
	if (rule.weekStart !== undefined && !(WEEK_STARTS as readonly unknown[]).includes(rule.weekStart)) return "That week start is not available.";
	if (rule.freq === "weekly" && rule.weekdays !== null) {
		if (rule.weekdays.length === 0) return "Pick at least one weekday.";
		if (!rule.weekdays.every((d) => (WEEKDAYS as readonly unknown[]).includes(d))) return "That weekday is not available.";
	}
	const m = rule.freq === "monthly" ? rule.monthly : null;
	if (m !== null) {
		if (m.kind === "day") {
			if (!Number.isInteger(m.day) || m.day < 1 || m.day > 31) return "Pick a day of the month from 1 to 31.";
		} else if (m.kind === "nth") {
			if (![1, 2, 3, 4, -1].includes(m.n) || !(WEEKDAYS as readonly unknown[]).includes(m.weekday)) return "That day of the month is not available.";
		} else if (m.kind !== "lastDay") return "That day of the month is not available.";
	}
	if (rule.afterCompletion) {
		if (rule.freq === "weekly" && rule.weekdays !== null) return "Count from completion works only without picked weekdays.";
		if (m !== null && m.kind !== "day") return "Count from completion works only with a day of the month.";
	}
	if (rule.time !== null || rule.tz !== null) {
		if (rule.time === null || !isClockTime(rule.time)) return "The time is not valid.";
		if (rule.tz === null || !isValidZone(rule.tz)) return "The time zone is not valid.";
	}
	return null;
}

/** The most times a count end allows, like the largest interval. */
export const MAX_END_COUNT = 999;

/**
 * Why an end cannot be stored, or null when it can: a count of 1 to 999 and a real date. With `series` (the series the
 * end would close; its records and its own end are ignored), an end date that leaves the series no occurrence at all:
 * before its anchor or before its first date (every Friday from a Monday, ending on the Wednesday). Such a series would
 * be ended by the sweep as soon as it is written. The picker, Quick Add and the services all show this message.
 */
export function repeatEndProblem(end: RepeatEnd, series?: Pick<Recurrence, "anchor" | "versions">, weekStart: WeekStart = "MO"): string | null {
	if (end.kind === "never") return null;
	if (end.kind === "count") return Number.isInteger(end.count) && end.count >= 1 && end.count <= MAX_END_COUNT ? null : `End after 1 to ${MAX_END_COUNT} times.`;
	if (end.kind !== "date" || !isValidLocalDate(end.date)) return "The end date is not valid.";
	if (series === undefined) return null;
	const closed: Recurrence = { anchor: series.anchor, versions: series.versions, end, endedAt: null };
	const c = compile(closed);
	const none = pastOf(c, [], undefined, weekStart);
	const first = openDates(c, -Infinity, none, afterDates(c, none, weekStart), weekStart).next();
	return end.date < series.anchor || first.done === true ? "Ends before its first date." : null;
}

/**
 * Throws InvalidValue when `end` cannot be stored (repeatEndProblem); returns its stored form. `kept`, the end already
 * stored, passes unchanged: a count above 999 from an older file is not refused on the next edit.
 */
export function requireRepeatEnd(end: RepeatEnd, kept?: RepeatEnd): RepeatEnd {
	const stored: RepeatEnd = end.kind === "date" ? { kind: "date", date: end.date } : end.kind === "count" ? { kind: "count", count: end.count } : { kind: "never" };
	if (kept !== undefined && sameJson(stored, kept)) return stored;
	const problem = repeatEndProblem(end);
	if (problem !== null) invalidValue(problem);
	return stored;
}

/**
 * Throws InvalidValue when an end date leaves `series` no occurrence (repeatEndProblem): the sweep would end it at
 * once. A count is checked by requireRepeatEnd.
 */
export function requireEndInSeries(end: RepeatEnd, series: Pick<Recurrence, "anchor" | "versions">, weekStart: WeekStart): void {
	if (end.kind !== "date") return;
	const problem = repeatEndProblem(end, series, weekStart);
	if (problem !== null) invalidValue(problem);
}

/**
 * Throws InvalidValue when the rule cannot be stored; returns its stored form. A weekly rule takes
 * `weekStart` (the setting) unless it carries its own.
 */
export function requireRepeatRule(rule: RepeatRule, weekStart: WeekStart): RepeatRule {
	const problem = repeatRuleProblem(rule);
	if (problem !== null) invalidValue(problem);
	return normalizeRepeatRule(rule, weekStart);
}

/**
 * The stored form of a valid rule: weekdays deduplicated in Monday-first order, unused fields null. A
 * weekly rule keeps its own week start, else takes `weekStart` (the setting); without either it has
 * none (the engine then uses the setting it is given). Other rules carry no week start.
 */
export function normalizeRepeatRule(rule: RepeatRule, weekStart?: WeekStart): RepeatRule {
	const weekly = rule.freq === "weekly" && rule.weekdays !== null;
	const monthly = rule.freq === "monthly" ? rule.monthly : null;
	const ws = rule.freq === "weekly" ? (rule.weekStart ?? weekStart) : undefined;
	const out: RepeatRule = {
		freq: rule.freq,
		interval: rule.interval,
		weekdays: weekly ? WEEKDAYS.filter((d) => rule.weekdays!.includes(d)) : null,
		monthly: monthly === null ? null : monthly.kind === "day" ? { kind: "day", day: monthly.day } : monthly.kind === "lastDay" ? { kind: "lastDay" } : { kind: "nth", n: monthly.n, weekday: monthly.weekday },
		afterCompletion: rule.afterCompletion,
		time: rule.time,
		tz: rule.time === null ? null : rule.tz,
	};
	if (ws !== undefined) out.weekStart = ws;
	return out;
}

export interface StartedRecurrence {
	recurrence: Recurrence;
	/** True when the rule took its time and zone from the timed `scheduled` spec. */
	timeFromSpec: boolean;
}

/** A series with one version: `rule` from `anchor` on, ending as `end` says (never by default). */
export function singleVersionRecurrence(anchor: LocalDate, rule: RepeatRule, end: RepeatEnd = { kind: "never" }): Recurrence {
	return { anchor, versions: [{ effectiveFrom: anchor, rule }], end, endedAt: null };
}

/**
 * The anchor of a new series from its start date (a task made to repeat, or a repeat typed in Quick Add): a weekly rule with picked weekdays
 * starts on the first of them on or after `start`, so `every 2 weeks on Monday` made on a Wednesday first falls on the
 * coming Monday, not the one two weeks after it; every other rule starts on `start`. Quick Add, setRepeat and the
 * picker's checks all go through it.
 */
export function seriesAnchor(start: LocalDate, rule: RepeatRule): LocalDate {
	if (rule.freq !== "weekly" || rule.weekdays === null || rule.weekdays.length === 0) return start;
	const n = dayNum(start);
	for (let d = n; d < n + 7; d++) {
		const date = dateOf(d);
		if (rule.weekdays.includes(weekdayOf(date))) return date;
	}
	return start;
}

/**
 * "Make repeating" (Quick Add and setRepeat share it). The anchor is the date of `scheduled` in the
 * display zone, else `fallback`, moved to the first picked weekday by `seriesAnchor`. A timed spec gives the rule its wall time and zone when the rule has
 * none; the anchor is then the spec's own wall date, so the first occurrence is the scheduled moment.
 * The rule is normalized; validate it with repeatRuleProblem first.
 */
export function startRecurrence(
	scheduled: DateSpec | null,
	rule: RepeatRule,
	end: RepeatEnd | undefined,
	fallback: LocalDate,
	zone: string,
	weekStart?: WeekStart,
): StartedRecurrence {
	let r = normalizeRepeatRule(rule, weekStart);
	let anchor = fallback;
	let timeFromSpec = false;
	if (scheduled !== null) {
		if (scheduled.kind === "datetime" && r.time === null) {
			r = { ...r, time: wallClockOf(scheduled.local), tz: scheduled.tz };
			anchor = dateSpecWallDate(scheduled);
			timeFromSpec = true;
		} else {
			anchor = dateSpecDate(scheduled, zone);
		}
	}
	return {
		recurrence: singleVersionRecurrence(seriesAnchor(anchor, r), r, end),
		timeFromSpec,
	};
}
