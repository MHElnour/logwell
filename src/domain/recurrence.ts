import { invalidValue } from "./errors";
import { clamp, plural, sameJson } from "./text";
import { civilOf, dateOf, dateSpecDate, dayNum, dayNumOf, isoWeekdayOfDay as isoWeekday, isValidLocalDate, isValidZone, monthLength, weekStartOfDay as weekStartNum, ZONE_SHIFT_DAYS } from "./time";
import type { DateSpec, LocalDate, MonthlyOn, RepeatEnd, RepeatFreq, RepeatRule, WeekStart, Weekday } from "./types";
import { MONTH_LONG, MONTH_SHORT, REPEAT_FREQS, WEEKDAYS, WEEKDAY_LONG, WEEKDAY_SHORT, WEEK_STARTS } from "./types";
import { isClockTime } from "./habits";

// The dates of one rule, its words and its checks. Pure: no Obsidian, no clock. Dates are day numbers internally (days
// since 1970-01-01, UTC arithmetic on calendar dates), so thousands of repeats resolve without Luxon.
//
// - Every period (weeks, months, years, every N days) counts from the anchor, never from the date before.
// - Yearly is every 12·N months on the anchor's month and day: a Feb 29 anchor falls on Feb 28 in other years, as a
//   monthly day 29 to 31 falls on a shorter month's last day.
// - A repeat that counts from completion goes on from the day it was done (`nextFromCompletion`), not to a date of its rule.

/** A rule with where it starts and ends. */
export interface RepeatSeries {
	rule: RepeatRule;
	/** The first day a date can fall on. The periods count from it, and a rule that names no day takes it from there. */
	anchor: LocalDate;
	end: RepeatEnd;
}

/** The largest interval a rule may have: every 999 days, weeks, months or years. */
export const MAX_INTERVAL = 999;

/** The interval the dates use: a whole number in 1..MAX_INTERVAL, whatever the rule says. */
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

// -- the dates of a rule -------------------------------------------------------------

/** The first day the rule gives on or after a day, which is never before the anchor. */
function ruleDayFrom({ rule, anchor: first }: RepeatSeries): (day: number) => number {
	const anchor = dayNum(first);
	const k = intervalOf(rule);
	if (rule.freq === "daily") return (n) => anchor + Math.ceil((n - anchor) / k) * k;
	if (rule.freq === "weekly") {
		const weekdays = rule.weekdays === null || rule.weekdays.length === 0 ? [isoWeekday(anchor)] : rule.weekdays.map((d) => WEEKDAY_ISO[d]);
		const origin = weekStartNum(anchor, rule.weekStart ?? "MO");
		return (n) => {
			let w = Math.floor((n - origin) / 7);
			let start = n;
			if (w % k !== 0) {
				w += k - (w % k);
				start = origin + 7 * w;
			}
			for (;;) {
				for (let d = start; d < origin + 7 * (w + 1); d++) if (weekdays.includes(isoWeekday(d))) return d;
				w += k;
				start = origin + 7 * w;
			}
		};
	}
	// Monthly and yearly: a yearly rule is every 12·k months in the anchor's month, on its day unless the rule names one.
	const step = monthStep(rule);
	const { mi, day } = monthIndexOf(anchor);
	return (n) => {
		// Each step's day is later than the one before it: the loop ends.
		for (let j = Math.max(0, Math.ceil((monthIndexOf(n).mi - mi) / step) * step); ; j += step) {
			const d = monthlyDay(mi + j, rule.monthly, day);
			if (d >= n) return d;
		}
	};
}

const LAST_DATE: LocalDate = "9999-12-31";

/**
 * The dates the rule gives from `from` on, strictly increasing, up to its end date; without one they go on. A count says
 * nothing here, and neither does `afterCompletion`.
 */
export function* seriesDates(series: RepeatSeries, from: LocalDate): Generator<LocalDate> {
	const next = ruleDayFrom(series);
	const last = dayNum(series.end.kind === "date" ? series.end.date : LAST_DATE);
	for (let d = next(dayNum(from < series.anchor ? series.anchor : from)); d <= last; d = next(d + 1)) yield dateOf(d);
}

/** The first of the `seriesDates`; null when the end date comes before. */
export function firstDate(series: RepeatSeries, from: LocalDate): LocalDate | null {
	const first = seriesDates(series, from).next();
	return first.done === true ? null : first.value;
}

/** The `seriesDates` in [from, to]. */
export function occurrencesBetween(series: RepeatSeries, from: LocalDate, to: LocalDate): LocalDate[] {
	const out: LocalDate[] = [];
	for (const date of seriesDates(series, from)) {
		if (date > to) break;
		out.push(date);
	}
	return out;
}

/** What a rule gives for a date: its wall time and zone, else date-only. */
export function ruleSpec(r: RepeatRule, date: LocalDate): DateSpec {
	return r.time !== null && r.tz !== null ? { kind: "datetime", local: `${date}T${r.time}`, tz: r.tz } : { kind: "date", date };
}

/**
 * The first day of a rule's own zone that the rule shows on `day` or later in the display zone. A time in another zone is
 * shown the day before or after its own date, so "from today" is from this date of the rule, not from the one that has
 * today's number.
 */
export function ownDayShownFrom(r: RepeatRule, day: LocalDate, zone: string): LocalDate {
	if (r.time === null || r.tz === null || r.tz === zone) return day;
	const last = dayNum(day) + ZONE_SHIFT_DAYS;
	for (let d = last - 2 * ZONE_SHIFT_DAYS; d < last; d++) if (dateSpecDate(ruleSpec(r, dateOf(d)), zone) >= day) return dateOf(d);
	return dateOf(last);
}

// -- whole periods ------------------------------------------------------------------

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
 * `date` plus `n` periods of `freq` (days, weeks, months or years), with the month-end clamp of the rules: Jan 31 plus
 * a month is Feb 28. `n` may be 0 or negative.
 */
export function periodsAfter(date: LocalDate, freq: RepeatFreq, n: number): LocalDate {
	return dateOf(plusInterval(dayNum(date), plainRule(freq), n));
}

/** The rule "every N <freq>" with no weekdays, day of the month, time or zone: the one literal of a plain rule. */
export function plainRule(freq: RepeatFreq, interval = 1): RepeatRule {
	return { freq, interval, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null };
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
 * A rule inside a sentence or a label, without its time and end: "every Fri", "3 days after done", "monthly on the 1st",
 * "yearly on Mar 14" (the repeat mark, notices, Quick Add's row, chip and pill). The repeat picker and the details'
 * Repeat row have a second wording, `shortRuleText` in `ui/repeat.ts`: a line of its own that follows the first day of
 * the week. Both read the rule through `explicitRule` and share the words below it.
 */
export function describeRule({ rule, anchor }: Pick<RepeatSeries, "rule" | "anchor">): string {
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

/** "ends Dec 31", "ends after 10 times", or null when it never ends. The year shows when it differs from `today`'s. */
export function describeEnd({ end }: Pick<RepeatSeries, "end">, today?: LocalDate): string | null {
	if (end.kind === "never") return null;
	if (end.kind === "count") return `ends after ${plural(end.count, "time")}`;
	return `ends ${monthDayYearText(end.date, today ?? end.date)}`;
}

// -- rules on another date ---------------------------------------------------------

/** Which one of its weekday `date` is in its month; the 5th is the last. */
export function nthOfMonth(date: LocalDate): Extract<MonthlyOn, { kind: "nth" }>["n"] {
	const n = Math.ceil(Number(date.slice(8, 10)) / 7);
	return n >= 5 ? -1 : (n as 1 | 2 | 3 | 4);
}

/**
 * The rule of a repeat that starts again on `to`, where its date `from` moves. One picked weekday becomes that of `to`.
 * Several stay when `to` is one of them; else only the weekday that moved changes. A day of the month that does not give
 * `to` becomes the one of `to`: its date, or its place among its weekday ("the 2nd Wednesday"). Every other rule counts
 * from the new first date.
 */
export function movedRule(r: RepeatRule, from: LocalDate, to: LocalDate): RepeatRule {
	if (r.afterCompletion) return r;
	const weekday = weekdayOf(to);
	if (r.freq === "weekly" && r.weekdays !== null) {
		if (r.weekdays.includes(weekday)) return r;
		const kept = r.weekdays.length === 1 ? [] : r.weekdays.filter((d) => d !== weekdayOf(from));
		return { ...r, weekdays: WEEKDAYS.filter((d) => d === weekday || kept.includes(d)) };
	}
	const m = r.freq === "monthly" ? r.monthly : null;
	const { mi, day } = monthIndexOf(dayNum(to));
	if (m === null || monthlyDay(mi, m, day) === dayNum(to)) return r;
	if (m.kind !== "nth") return { ...r, monthly: { kind: "day", day } };
	const isLast = m.n === -1 && day + 7 > daysInMonth(mi);
	return { ...r, monthly: { kind: "nth", n: isLast ? -1 : nthOfMonth(to), weekday } };
}

/** What a series has ahead of it, as the days its dates show in the display zone. */
export interface ComingDates {
	/** The current date and those after it. When the repeat counts from completion only the one that follows if the current date is done today. */
	dates: LocalDate[];
	/** The last date before the end; null without an end, and when the repeat counts from completion. */
	last: LocalDate | null;
}

/** What a move of one date takes along: nothing ("only" this date), or every "later" date too: the repeat starts again there. */
export type MoveScope = "only" | "later";

/** Why a subtask takes no repeat. */
export const SUBTASK_REPEAT_TEXT = "A subtask cannot repeat.";

// -- rules spelled out ------------------------------------------------------------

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
 * Why an end cannot be stored, or null when it can: a count of 1 to 999 and a real date. With `series`, the rule the end
 * would close and its anchor, also an end date that leaves it no date at all: before its anchor or before its first date
 * (every Friday from a Monday, ending on the Wednesday). The picker, Quick Add and the services all show this message.
 */
export function repeatEndProblem(end: RepeatEnd, series?: Pick<RepeatSeries, "rule" | "anchor">): string | null {
	if (end.kind === "never") return null;
	if (end.kind === "count") return Number.isInteger(end.count) && end.count >= 1 && end.count <= MAX_END_COUNT ? null : `End after 1 to ${MAX_END_COUNT} times.`;
	if (end.kind !== "date" || !isValidLocalDate(end.date)) return "The end date is not valid.";
	return series !== undefined && firstDate({ ...series, end }, series.anchor) === null ? "Ends before its first date." : null;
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
 * none, and its weeks start on Monday. Other rules carry no week start.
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
