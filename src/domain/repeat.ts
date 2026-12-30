import { type ComingDates, describeRule, explicitRule, occurrencesBetween, newestRule, nextFromCompletion, ownDayShownFrom, ownToday, periodsAfter, repeatRuleProblem, ruleAt, ruleSpec, singleVersionRecurrence } from "./recurrence";
import { addDays, compactIso, DAY_MS, dayNum, dayNumOf, dateSpecDate, dateSpecWallDate, instantDay, instantOf, isValidLocalDate, wallClockOf, wallMinutesOf, wallMomentAt, wallTimeMs, yearMonthOf, monthLength } from "./time";
import { type DateSpec, type Instant, type LocalDate, type MonthlyOn, type Recurrence, type Repeat, type RepeatEnd, type RepeatFreq, type RepeatRule, REPEAT_FREQS, type Task, WEEK_STARTS, WEEKDAYS, type Weekday, type WeekStart } from "./types";

// The repeat of a task as the calendar standard writes it (RRULE, RFC 5545), and the dates it gives. Pure: no clock.
//
// Logwell reads and writes a closed set of rules. Any other one is refused: a rule that is only nearly understood would
// give wrong dates. Each rule has one text, so two devices that write the same repeat write the same record.
//
// - Daily, weekly on named weekdays, monthly on a day, the last day or the Nth weekday, yearly on the day of `start`,
//   each every 1 to 999 periods. A day from the 29th on falls on the last day of a shorter month, February 29 on February
//   28 in other years; the standard would leave those months out, so the text names the days it can fall on and takes
//   the last one.
// - Counting from completion (`fromDone`) names no days: they follow from the day it was last done.
// - An end is part of the rule. COUNT is how many dates are left, the one of `start` included.
//
// `start` is the date of the rule the task stands for now, wherever the task is shown. The next date, the count and the
// coming dates come from it alone, so moving one date never changes the later ones.

/** A repeat as the picker and the texts use it. */
export interface RepeatParts {
	/** With the time and zone of the repeat. A yearly rule on February 29 has that day of the month. */
	rule: RepeatRule;
	end: RepeatEnd;
}

// -- the days of a rule ------------------------------------------------------------

const LEAP_DAY = 29;
/** A day of the month that not every month has: the last one there is of the days up to it. */
const clampedDay = (day: number): string => `BYMONTHDAY=${[28, 29, 30, 31].filter((d) => d <= day).join(",")};BYSETPOS=-1`;
const FEBRUARY_29 = `BYMONTH=2;${clampedDay(LEAP_DAY)}`;

function monthlyText(on: MonthlyOn): string {
	if (on.kind === "lastDay") return "BYMONTHDAY=-1";
	if (on.kind === "nth") return `BYDAY=${on.n}${on.weekday}`;
	return on.day <= 28 ? `BYMONTHDAY=${on.day}` : clampedDay(on.day);
}

const NTHS = [1, 2, 3, 4, -1] as const;
/** Every monthly form by its text: what is not here is not read. */
const MONTHLY_FORMS: ReadonlyMap<string, MonthlyOn> = new Map(
	[
		{ kind: "lastDay" } as const,
		...Array.from({ length: 31 }, (_, i) => ({ kind: "day" as const, day: i + 1 })),
		...NTHS.flatMap((n) => WEEKDAYS.map((weekday) => ({ kind: "nth" as const, n, weekday }))),
	].map((on) => [monthlyText(on), on]),
);

/** Whether a yearly rule from `date` is the one of February 29: from that day, or from the February 28 it falls on in another year. */
function isLeapDayRule(rule: RepeatRule, date: LocalDate): boolean {
	if (date.endsWith("-02-29")) return true;
	const { year, month } = yearMonthOf(date);
	return date.endsWith("-02-28") && monthLength(year, month) === 28 && rule.monthly?.kind === "day" && rule.monthly.day === LEAP_DAY;
}

/** `rule` with the days it takes from its first `date` named, so that it can start on a later one: also a yearly one on February 29. */
export function namedRule(rule: RepeatRule, date: LocalDate): RepeatRule {
	if (rule.freq !== "yearly" || rule.afterCompletion) return explicitRule(rule, date);
	return { ...rule, monthly: isLeapDayRule(rule, date) ? { kind: "day", day: LEAP_DAY } : null };
}

function daysText(rule: RepeatRule): string[] {
	if (rule.afterCompletion || rule.freq === "daily") return [];
	if (rule.freq === "yearly") return rule.monthly === null ? [] : [FEBRUARY_29];
	if (rule.freq === "monthly") return rule.monthly === null ? [] : [monthlyText(rule.monthly)];
	// Which day a week starts on says something only when weeks are left out. Monday is the standard's own.
	const weekStart = rule.interval > 1 && rule.weekStart !== undefined && rule.weekStart !== "MO" ? [`WKST=${rule.weekStart}`] : [];
	return [...weekStart, `BYDAY=${WEEKDAYS.filter((d) => rule.weekdays?.includes(d)).join(",")}`];
}

// -- the end -----------------------------------------------------------------------

const LAST_MOMENT = (dayNumOf(9999, 12, 31) + 1) * DAY_MS - 1000;

/** With a time the last day ends in UTC, as the standard asks: at its last second, so the time itself can change. */
function endText(end: RepeatEnd, tz: string | null): string[] {
	if (end.kind === "never") return [];
	if (end.kind === "count") return [`COUNT=${end.count}`];
	if (tz === null) return [`UNTIL=${compactIso(end.date)}`];
	const ms = Math.min(wallTimeMs(`${end.date}T23:59`, tz) + 59_000, LAST_MOMENT);
	return [`UNTIL=${compactIso(instantOf(ms)).replace(".000", "")}`];
}

const UNTIL_RE = /^(\d{4})(\d{2})(\d{2})(?:T([01]\d|2[0-3])([0-5]\d)([0-5]\d)Z)?$/;

/** The last day a repeat from `start` can fall on, or null when `text` is no end for it. */
function readUntil(text: string, start: DateSpec): LocalDate | null {
	const [, y, m, d, hour, minute, second] = UNTIL_RE.exec(text) ?? [];
	const date = `${y}-${m}-${d}`;
	if (!isValidLocalDate(date) || (hour !== undefined) !== (start.kind === "datetime")) return null;
	if (start.kind === "date") return date;
	const time = (Number(hour) * 60 + Number(minute)) * 60_000 + Number(second) * 1000;
	const last = wallMomentAt(dayNum(date) * DAY_MS + time, start.tz);
	if (last === null) return null;
	return last.minute >= wallMinutesOf(start.local) ? last.date : addDays(last.date, -1);
}

const NUMBER_RE = /^[1-9]\d*$/;

function readEnd(until: string | undefined, count: string | undefined, start: DateSpec): RepeatEnd | null {
	if (until !== undefined && count !== undefined) return null;
	if (count !== undefined) return NUMBER_RE.test(count) ? { kind: "count", count: Number(count) } : null;
	if (until === undefined) return { kind: "never" };
	const date = readUntil(until, start);
	return date === null ? null : { kind: "date", date };
}

// -- text to rule and back ---------------------------------------------------------

/**
 * The repeat of `rule` and `end` from `date` on, which has to be one of its dates. A weekly rule every 2 weeks or more
 * needs its week start: without one it is read as Monday.
 */
export function writeRepeat(rule: RepeatRule, end: RepeatEnd, date: LocalDate): Repeat {
	const named = namedRule(rule, date);
	const interval = rule.interval > 1 ? [`INTERVAL=${rule.interval}`] : [];
	const text = [`FREQ=${rule.freq.toUpperCase()}`, ...interval, ...daysText(named), ...endText(end, rule.tz)].join(";");
	const start = ruleSpec(singleVersionRecurrence(date, rule), date);
	return rule.afterCompletion ? { rule: text, start, fromDone: true } : { rule: text, start };
}

/** The parts of an RRULE by name; null when it is not a list of different parts. */
function partsOf(text: string): Map<string, string> | null {
	const parts = new Map<string, string>();
	for (const part of text.split(";")) {
		const [name, value, more] = part.split("=");
		if (!name || !value || more !== undefined || parts.has(name)) return null;
		parts.set(name, value);
	}
	return parts;
}

/** The weekdays of a BYDAY; null when one is unknown, comes twice or has a number. */
function readWeekdays(text: string): Weekday[] | null {
	const days = text.split(",");
	const known = WEEKDAYS.filter((d) => days.includes(d));
	return known.length === days.length ? known : null;
}

function parse({ rule: text, start, fromDone }: Repeat): RepeatParts | null {
	const parts = partsOf(text);
	if (parts === null) return null;
	const take = (name: string): string | undefined => {
		const value = parts.get(name);
		parts.delete(name);
		return value;
	};
	const freqText = take("FREQ");
	const freq: RepeatFreq | undefined = REPEAT_FREQS.find((f) => f.toUpperCase() === freqText);
	const interval = take("INTERVAL") ?? "1";
	const end = readEnd(take("UNTIL"), take("COUNT"), start);
	if (freq === undefined || !NUMBER_RE.test(interval) || end === null) return null;
	const time = start.kind === "datetime" ? { time: wallClockOf(start.local), tz: start.tz } : { time: null, tz: null };
	const rule: RepeatRule = { freq, interval: Number(interval), weekdays: null, monthly: null, afterCompletion: fromDone === true, ...time };
	if (!rule.afterCompletion && freq === "weekly") {
		const weekStart = (take("WKST") ?? "MO") as WeekStart;
		const weekdays = readWeekdays(take("BYDAY") ?? "");
		if (!WEEK_STARTS.includes(weekStart) || weekdays === null) return null;
		rule.weekdays = weekdays;
		if (rule.interval > 1) rule.weekStart = weekStart;
	} else if (!rule.afterCompletion && (freq === "monthly" || freq === "yearly")) {
		const days = [...parts].map(([name, value]) => `${name}=${value}`).sort().join(";");
		const monthly = freq === "monthly" ? MONTHLY_FORMS.get(days) : days === FEBRUARY_29 ? { kind: "day" as const, day: LEAP_DAY } : null;
		if (monthly === undefined) return null;
		if (monthly !== null) {
			rule.monthly = { ...monthly };
			parts.clear();
		}
	}
	return parts.size > 0 || repeatRuleProblem(rule) !== null ? null : { rule, end };
}

interface ReadRepeat extends RepeatParts {
	/** The rule on fixed days, ended by date only. */
	series: Recurrence;
}

const readCache = new WeakMap<Repeat, ReadRepeat | null>();

function read(repeat: Repeat): ReadRepeat | null {
	let out = readCache.get(repeat);
	if (out === undefined) {
		const parts = parse(repeat);
		out = null;
		if (parts !== null) {
			const date = dateSpecWallDate(repeat.start);
			const rule = { ...parts.rule, afterCompletion: false };
			// The rule names February 29 itself, so a repeat from that day that does not is another rule.
			const isOtherDay = rule.freq === "yearly" && !repeat.fromDone && isLeapDayRule(rule, date) !== (rule.monthly !== null);
			const series = singleVersionRecurrence(date, rule, parts.end.kind === "date" ? parts.end : undefined);
			if (!isOtherDay && occurrencesBetween(series, date, date, "MO").length === 1) out = { ...parts, series };
		}
		readCache.set(repeat, out);
	}
	return out;
}

/** The rule and the end of a repeat, or null when Logwell does not know the rule or `start` is none of its dates. */
export function readRepeat(repeat: Repeat): RepeatParts | null {
	const known = read(repeat);
	return known === null ? null : { rule: known.rule, end: known.end };
}

/** `readRepeat` of a stored repeat, which was checked when it was read from the file. */
export function requireRepeat(repeat: Repeat): ReadRepeat {
	const known = read(repeat);
	if (known === null) throw new RangeError(`Unknown repeat ${repeat.rule}`);
	return known;
}

/** A February 29: what the words of a yearly rule on that day take it from, also while the task stands on a February 28. */
const LEAP_DATE: LocalDate = "2000-02-29";

/** The date the words of a repeat take their month and day from: that of `start`, but February 29 for a rule on it. */
export function ruleDate(repeat: Repeat): LocalDate {
	const { rule } = requireRepeat(repeat);
	return rule.freq === "yearly" && rule.monthly !== null ? LEAP_DATE : dateSpecWallDate(repeat.start);
}

// -- dates -------------------------------------------------------------------------

const LAST_DATE: LocalDate = "9999-12-31";

const MOST_PERIODS = 32;

/** The first date a series on fixed days gives from `from` on; null when its end date comes before. */
export function firstDate(series: Recurrence, from: LocalDate): LocalDate | null {
	const first = seriesDates(series, from).next();
	return first.done === true ? null : first.value;
}

/** The dates a series on fixed days gives from `from` on, up to its end date; one without an end date never stops. */
export function* seriesDates(series: Recurrence, from: LocalDate): Generator<LocalDate> {
	const { freq, interval } = newestRule(series);
	const last = series.end.kind === "date" ? series.end.date : LAST_DATE;
	let start = from < series.anchor ? series.anchor : from;
	// Each look takes twice the periods of the one before it: the first date stays cheap, and so do many of them.
	for (let periods = 1; start <= last; periods = Math.min(2 * periods, MOST_PERIODS)) {
		const next = periodsAfter(start, freq, interval * periods);
		// A year of five digits would sort before the others.
		const to = next.length > last.length || next > last ? last : next;
		yield* occurrencesBetween(series, start, to, "MO");
		if (to === last) return;
		start = addDays(to, 1);
	}
}

/**
 * The dates of a repeat from `from` on, up to its end, with its time and zone. That of `start` is one of them: a preview
 * of the coming dates leaves it out, since the task itself shows it, on the day it is on.
 */
export function* repeatDates(repeat: Repeat, from: LocalDate): Generator<DateSpec> {
	const { series, end } = requireRepeat(repeat);
	let left = end.kind === "count" ? end.count - occurrencesBetween(series, series.anchor, addDays(from, -1), "MO").length : Infinity;
	if (left <= 0) return;
	for (const date of seriesDates(series, from)) {
		yield ruleSpec(series, date);
		if (--left <= 0) return;
	}
}

/** The day the app shows, and the zone it shows it in. */
export interface ShownDay {
	today: LocalDate;
	zone: string;
}

/** The first day of the rule that a coming date can have: one after `start`, and not before it shows today. */
function comingFrom({ rule, series }: ReadRepeat, { today, zone }: ShownDay): LocalDate {
	const following = addDays(series.anchor, 1);
	const upcoming = ownDayShownFrom(rule, today, zone);
	return following > upcoming ? following : upcoming;
}

/**
 * The coming dates of a repeat, as a preview shows them: those after `start` and not before today, from `from` on. A
 * repeat that counts from completion has none, since its next date follows from the day it is done.
 */
export function* upcomingDates(repeat: Repeat, at: ShownDay, from?: LocalDate): Generator<DateSpec> {
	const known = requireRepeat(repeat);
	if (known.rule.afterCompletion) return;
	const first = comingFrom(known, at);
	yield* repeatDates(repeat, from !== undefined && from > first ? from : first);
}

/** The moment a task is done, skipped or changed, and what the app shows then. */
export interface MoveMoment extends ShownDay {
	/** `today` is the day of this moment in `zone`. */
	now: Instant;
}

/**
 * The repeat on its next date, always one after `start`: the first that is today or later in the display zone, or,
 * counting from completion, the first that is whole intervals from now. The dates it passes are used up, on fixed days
 * the missed ones too. Null when no date is left.
 */
export function nextRepeat(repeat: Repeat, { now, today, zone }: MoveMoment): Repeat | null {
	const known = requireRepeat(repeat);
	const { rule, end, series } = known;
	let next: LocalDate | null;
	let passed = 1;
	if (rule.afterCompletion) {
		const doneOn = (rule.tz === null ? null : instantDay(now, rule.tz)) ?? today;
		next = nextFromCompletion(rule, doneOn, series.anchor);
		if (end.kind === "date" && next > end.date) return null;
	} else {
		next = firstDate(series, comingFrom(known, { today, zone }));
		if (next === null) return null;
		if (end.kind === "count") passed = occurrencesBetween(series, series.anchor, next, "MO").length - 1;
	}
	if (end.kind !== "count") return writeRepeat(rule, end, next);
	return end.count > passed ? writeRepeat(rule, { kind: "count", count: end.count - passed }, next) : null;
}

/**
 * The dates a repeating task has ahead (`ComingDates`): the day it is on, `shown`, then up to `n` in all of the coming
 * ones, and the last one before the end. Counting from completion only the one that follows if it is done at `at`.
 */
export function datesAhead(repeat: Repeat, shown: DateSpec, n: number, at: MoveMoment): ComingDates {
	const { rule, end } = requireRepeat(repeat);
	if (rule.afterCompletion) {
		const next = nextRepeat(repeat, at);
		return { dates: next === null ? [] : [dateSpecDate(next.start, at.zone)], last: null };
	}
	const on = dateSpecDate(shown, at.zone);
	const dates = [on];
	for (const spec of upcomingDates(repeat, at)) {
		if (dates.length >= n) break;
		const day = dateSpecDate(spec, at.zone);
		if (day !== on) dates.push(day);
	}
	if (end.kind === "never") return { dates, last: null };
	// The rule has a date in every stretch of its interval, so the last one is near an end date, however far that is.
	const near = end.kind === "date" ? periodsAfter(end.date, rule.freq, -(rule.interval + 1)) : undefined;
	let last = dates[dates.length - 1]!;
	for (const spec of upcomingDates(repeat, at, near)) last = dateSpecDate(spec, at.zone);
	return { dates, last };
}

// -- as the screens word it --------------------------------------------------------

export interface ShownRepeat extends RepeatParts {
	/** The date a rule that names no day takes it from. */
	anchor: LocalDate;
}

/** "every Mon, Fri": the rule of a repeat without its time and end, which the texts about the task give apart. */
export const describeRepeat = ({ rule, anchor }: ShownRepeat): string => describeRule(singleVersionRecurrence(anchor, rule));

/** The repeat a task has today as its words and the picker read it, in either form of a repeat; null when it has none. */
export function shownRepeat({ repeat, recurrence }: Pick<Task, "repeat" | "recurrence">, { today, zone }: ShownDay): ShownRepeat | null {
	if (repeat !== null) {
		const { rule, end } = requireRepeat(repeat);
		// A yearly rule takes its month and day from its date, February 29 included.
		return { rule: rule.freq === "yearly" ? { ...rule, monthly: null } : rule, end, anchor: ruleDate(repeat) };
	}
	if (recurrence === null) return null;
	// The rule in force today, not a later version that has not started.
	return { rule: ruleAt(recurrence, ownToday(recurrence, today, zone)), end: recurrence.end, anchor: recurrence.anchor };
}
