import { type ComingDates, EVERY_WEEKDAY, FREQ_UNIT, describeEnd, describeRule, explicitRule, isEveryWeekday, monthDayText, monthDayYearText, normalizeRepeatRule, nthOfMonth, ordinal, plainRule, repeatEndProblem, repeatRuleProblem, singleVersionRecurrence, weekdayOf } from "../domain/recurrence";
import { dateSpecDisplayLocal, isValidLocalDate, zoneName } from "../domain/time";
import { canonical, plural, wholeNumber } from "../domain/text";
import {
	type LocalDate,
	type MonthlyOn,
	type RepeatEnd,
	type RepeatFreq,
	type RepeatRule,
	type WeekStart,
	type Weekday,
	WEEKDAYS,
	WEEKDAY_LONG,
	WEEKDAY_SHORT,
} from "../domain/types";

// What the repeat picker needs, as pure functions: the presets, the custom editor's draft and how a
// draft becomes a RepeatRule. The rule itself is checked and normalized by the domain (repeatRuleProblem,
// normalizeRepeatRule); nothing here decides what a valid rule is.

/** A rule with its end: what the picker returns and what the Quick Add model and the details pane keep. */
export interface RepeatChoice {
	rule: RepeatRule;
	end: RepeatEnd;
}

export const NEVER_END: RepeatEnd = { kind: "never" };

export const WEEKDAY_TWO_LETTER: Readonly<Record<Weekday, string>> = { MO: "Mo", TU: "Tu", WE: "We", TH: "Th", FR: "Fr", SA: "Sa", SU: "Su" };
export { WEEKDAY_LONG };

/** The weekdays in the order of a week that starts on `weekStart`. */
export function weekdaysFrom(weekStart: WeekStart): Weekday[] {
	const first = WEEKDAYS.indexOf(weekStart);
	return [...WEEKDAYS.slice(first), ...WEEKDAYS.slice(0, first)];
}

/**
 * The time of a rule with the place of its zone, "23:00 New York time", where the app shows that time as another one on
 * `on`; null where it shows the same time, and for a rule without a time. A rule in the zone of the app, the usual
 * case, costs one comparison.
 */
function timeElsewhere(rule: Pick<RepeatRule, "time" | "tz">, zone: string | undefined, on: LocalDate): string | null {
	if (zone === undefined || rule.time === null || rule.tz === null || rule.tz === zone) return null;
	const local = `${on}T${rule.time}`;
	return dateSpecDisplayLocal({ kind: "datetime", local, tz: rule.tz }, zone) === local ? null : `${rule.time} ${zoneName(rule.tz)} time`;
}

/**
 * The time of a timed rule is part of what it says: "every Mon at 17:00". With the zone of the app and a day, a time
 * from another zone is named with it: "every Mon at 23:00 New York time".
 */
export function withTime(text: string, rule: Pick<RepeatRule, "time" | "tz">, zone?: string, on?: LocalDate): string {
	return rule.time === null ? text : `${text} at ${(on === undefined ? null : timeElsewhere(rule, zone, on)) ?? rule.time}`;
}

/**
 * "every Fri", "every Mon at 17:00": the rule text of chips and notices. `anchor` is the first date of the series, which a
 * rule that names no weekday, day or date follows: an edit keeps it, whatever date is on screen. `zone` and `on`: see
 * withTime.
 */
export function ruleText({ rule }: Pick<RepeatChoice, "rule">, anchor: LocalDate, zone?: string, on: LocalDate = anchor): string {
	return withTime(describeRule(singleVersionRecurrence(anchor, rule)), rule, zone, on);
}

/** The text of a rule and, when it has one, its end: "every Fri · ends after 10 times". */
function withEnd(text: string, choice: RepeatChoice, today: LocalDate): string {
	const end = describeEnd(choice, today);
	return end === null ? text : `${text} · ${end}`;
}

/** The Repeat line of Quick Add: "every Fri · ends after 10 times", or "Never". `anchor`: see ruleText. */
export function repeatLine(choice: RepeatChoice | null, anchor: LocalDate, today: LocalDate): string {
	return choice === null ? "Never" : withEnd(ruleText(choice, anchor), choice, today);
}

// -- the short text of the task details and the picker ------------------------------------

/** The days in the order of a week that starts on `weekStart`, three or more in a row as a range: "Mon, Thu", "Mon–Sat". */
function dayList(days: readonly Weekday[], weekStart: WeekStart): string {
	const runs: Weekday[][] = [[]];
	for (const d of weekdaysFrom(weekStart)) {
		if (days.includes(d)) runs[runs.length - 1]!.push(d);
		else runs.push([]);
	}
	const nameOf = (d: Weekday) => WEEKDAY_SHORT[d];
	return runs.flatMap((run) => (run.length > 2 ? [`${nameOf(run[0]!)}–${nameOf(run[run.length - 1]!)}`] : run.map(nameOf))).join(", ");
}

/** "1st" to "4th", or "last": which weekday of the month, in the picker and the short text. */
const nthText = (n: NthValue): string => (n === -1 ? "last" : ordinal(n));

/**
 * The rule in few words, without its time and end: "Every 3 days", "Every Wednesday", "Every 2 weeks · Mon–Sat",
 * "Monthly · last Fri", "2 weeks after done". `anchor`: see ruleText. The line of the picker and of the details' Repeat
 * row, beside `describeRule` for a rule inside a sentence or a label ("every Fri"): here the days follow the first day of
 * the week and a run of them is a range. Both read the rule through `explicitRule` and share its words.
 */
export function shortRuleText(choice: Pick<RepeatChoice, "rule">, anchor: LocalDate, weekStart: WeekStart): string {
	const rule = explicitRule(choice.rule, anchor);
	const { freq, interval, weekdays, monthly } = rule;
	if (rule.afterCompletion) return describeRule(singleVersionRecurrence(anchor, rule));
	const every = `Every ${interval === 1 ? FREQ_UNIT[freq] : plural(interval, FREQ_UNIT[freq])}`;
	if (freq === "daily") return every;
	if (freq === "weekly") {
		const days = weekdays ?? [];
		if (interval > 1) return `${every} · ${dayList(days, weekStart)}`;
		if (days.length === WEEKDAYS.length) return "Every day";
		if (isEveryWeekday(days)) return "Every weekday";
		return days.length === 1 ? `Every ${WEEKDAY_LONG[days[0]!]}` : `Weekly · ${dayList(days, weekStart)}`;
	}
	if (freq === "yearly") {
		// Feb 29 falls on Feb 28 in other years.
		const on = `${monthDayText(anchor)}${anchor.slice(5) === "02-29" ? " (or Feb 28)" : ""}`;
		return `${interval === 1 ? "Yearly" : every} · ${on}`;
	}
	const day = monthly?.kind === "nth" ? `${nthText(monthly.n)} ${WEEKDAY_SHORT[monthly.weekday]}` : monthly?.kind === "day" ? ordinal(monthly.day) : "last day";
	return `${interval === 1 ? "Monthly" : every} · ${day}`;
}

/**
 * The short text with its end, for the Repeat row of the task details: "Weekly · Mon, Thu · ends Mar 31", or "Never".
 * With the zone of the app, a time from another zone follows the rule: "Every Monday, 23:00 New York time".
 */
export function repeatRowText(choice: RepeatChoice | null, anchor: LocalDate, today: LocalDate, weekStart: WeekStart, zone?: string): string {
	if (choice === null) return "Never";
	const short = shortRuleText(choice, anchor, weekStart);
	const time = timeElsewhere(choice.rule, zone, today);
	return withEnd(time === null ? short : `${short}, ${time}`, choice, today);
}

/** How many of the next dates the picker names. */
export const SHOWN_DATES = 3;

/** Whether `date` is in the month of `from` a year later, or after it: its month and day alone would be read as an earlier date. */
const isYearLater = (date: LocalDate, from: LocalDate): boolean => date.slice(0, 7) >= `${Number(from.slice(0, 4)) + 1}${from.slice(4, 7)}`;

/**
 * The first dates of a repeat and its last one: "Next Dec 23, 24, 25 … Mar 31", with dots only when there are more, or
 * "If done today, next Jan 6, 2027" for one that counts from completion. A month is not repeated, and a year is only
 * named where a date without one would be read as an earlier date.
 */
export function nextDatesText({ dates, last }: ComingDates, today: LocalDate, isAfterCompletion: boolean): string {
	const first = dates[0];
	if (isAfterCompletion) return first === undefined ? "If done today, it ends" : `If done today, next ${monthDayYearText(first, today)}`;
	if (first === undefined) return "No dates left";
	const further = last !== null && !dates.includes(last) ? last : null;
	const day = first.slice(5);
	if (dates.length > 1 && [...dates, last ?? first].every((d) => d.slice(5) === day)) {
		const years = dates.map((d) => d.slice(0, 4)).join(", ");
		return `Next ${monthDayText(first)} in ${years}${further === null ? "" : ` … ${further.slice(0, 4)}`}`;
	}
	let before = today;
	let month = "";
	const named = (date: LocalDate): string => {
		const withYear = isYearLater(date, before);
		const text = withYear ? `${monthDayText(date)}, ${date.slice(0, 4)}` : date.slice(0, 7) === month ? String(Number(date.slice(8, 10))) : monthDayText(date);
		before = date;
		month = withYear ? "" : date.slice(0, 7);
		return text;
	};
	const list = dates.map(named).join(", ");
	month = "";
	if (further !== null) return `Next ${list} … ${named(further)}`;
	return last === null && dates.length === SHOWN_DATES ? `Next ${list} …` : `Next ${list}`;
}

// -- presets ------------------------------------------------------------------------

export type PresetId = "never" | "daily" | "weekday" | "weekly" | "monthly" | "yearly" | "custom";

export const PRESET_IDS: readonly PresetId[] = ["never", "daily", "weekday", "weekly", "monthly", "yearly", "custom"];

/** Which preset a value is, or "custom" when none is exactly it. Time, zone and the end do not matter. */
export function presetOf(choice: RepeatChoice | null, anchor: LocalDate): PresetId {
	if (choice === null) return "never";
	const r = explicitRule(choice.rule, anchor);
	if (r.afterCompletion || r.interval !== 1) return "custom";
	if (r.freq === "daily" || r.freq === "yearly") return r.freq;
	if (r.freq === "weekly") {
		const days = r.weekdays ?? [];
		if (isEveryWeekday(days)) return "weekday";
		return days.length === 1 && days[0] === weekdayOf(anchor) ? "weekly" : "custom";
	}
	return r.monthly?.kind === "day" && r.monthly.day === Number(anchor.slice(8, 10)) ? "monthly" : "custom";
}

/** The small text of a preset: "Mon–Fri", "on Friday", "on the 9th", "on Oct 9". Yearly keeps the date a repeat that is edited starts from (`yearlyAnchor`). */
export function presetHint(id: PresetId, anchor: LocalDate, yearlyAnchor = anchor): string | null {
	if (id === "weekday") return "Mon–Fri";
	if (id === "weekly") return `on ${WEEKDAY_LONG[weekdayOf(anchor)]}`;
	if (id === "monthly") return `on the ${ordinal(Number(anchor.slice(8, 10)))}`;
	if (id === "yearly") return `on ${monthDayText(yearlyAnchor)}`;
	return null;
}

export const PRESET_LABEL: Readonly<Record<PresetId, string>> = {
	never: "Never",
	daily: "Daily",
	weekday: "Every weekday",
	weekly: "Weekly",
	monthly: "Monthly",
	yearly: "Yearly",
	custom: "Custom…",
};

/**
 * The value of a preset (null = Never). It keeps the time and zone of `current`, and its end. Weekly and Monthly
 * follow the anchor ("the anchor's weekday or day") unless `explicitFor` is given: then they name that date's
 * weekday and day, so the hint the picker shows and the rule it stores agree (the details pane, whose anchor is
 * the current occurrence and not the series' own first date).
 */
export function presetChoice(id: Exclude<PresetId, "custom">, current: RepeatChoice | null, explicitFor?: LocalDate): RepeatChoice | null {
	if (id === "never") return null;
	const plain = plainRule(id === "weekday" ? "weekly" : id);
	const rule: RepeatRule = { ...plain, weekdays: id === "weekday" ? [...EVERY_WEEKDAY] : null, time: current?.rule.time ?? null, tz: current?.rule.tz ?? null };
	// Yearly has no explicit form: it always follows the anchor's month and day.
	return { rule: explicitFor === undefined ? rule : explicitRule(rule, explicitFor), end: current?.end ?? NEVER_END };
}

// -- the custom editor's draft --------------------------------------------------------

export type MonthKind = MonthlyOn["kind"];
export type NthValue = 1 | 2 | 3 | 4 | -1;

export const NTH_OPTIONS: readonly { n: NthValue; label: string }[] = ([1, 2, 3, 4, -1] as const).map((n) => ({ n, label: nthText(n) }));

export interface RepeatDraft {
	/** Text, so a half-typed number is kept; it is read when the rule is built. */
	interval: string;
	freq: RepeatFreq;
	/** Picked weekdays (weekly). Empty means the anchor's weekday. */
	days: Weekday[];
	monthKind: MonthKind;
	/** The day of month of "On the 23rd". */
	monthDay: number;
	nthN: NthValue;
	nthWeekday: Weekday;
	after: boolean;
	endKind: RepeatEnd["kind"];
	endDate: string;
	endCount: string;
	/** Kept from the value being edited: the picker does not change them. */
	time: string | null;
	tz: string | null;
}

/**
 * The editor's starting point: the value being edited, or every week on the picked date. `end` is the end a repeat
 * without one of its own gets (a typed "until Dec 1" in Quick Add).
 */
export function draftOf(value: RepeatChoice | null, anchor: LocalDate, end: RepeatEnd = NEVER_END): RepeatDraft {
	const day = Number(anchor.slice(8, 10));
	const draft: RepeatDraft = {
		interval: "1",
		freq: "weekly",
		days: [],
		monthKind: "day",
		monthDay: day,
		nthN: nthOfMonth(anchor),
		nthWeekday: weekdayOf(anchor),
		after: false,
		endKind: "never",
		endDate: "",
		endCount: "10",
		time: null,
		tz: null,
	};
	const ends = value === null || value.end.kind === "never" ? end : value.end;
	draft.endKind = ends.kind;
	if (ends.kind === "date") draft.endDate = ends.date;
	if (ends.kind === "count") draft.endCount = String(ends.count);
	if (value === null) return draft;
	const r = value.rule;
	draft.interval = String(r.interval);
	draft.freq = r.freq;
	draft.days = r.freq === "weekly" && r.weekdays !== null ? [...r.weekdays] : [];
	if (r.freq === "monthly" && r.monthly !== null) {
		draft.monthKind = r.monthly.kind;
		if (r.monthly.kind === "day") draft.monthDay = r.monthly.day;
		else if (r.monthly.kind === "nth") {
			draft.nthN = r.monthly.n;
			draft.nthWeekday = r.monthly.weekday;
		}
	}
	draft.after = r.afterCompletion;
	draft.time = r.time;
	draft.tz = r.tz;
	return draft;
}

/** Whether nothing was changed since the editor opened. */
export const sameDraft = (a: RepeatDraft, b: RepeatDraft): boolean => canonicalJson(a) === canonicalJson(b);

/** The rule a draft describes, before the domain checks it. One that counts from completion has no fixed days: the draft keeps the picked ones. */
function ruleOfDraft(d: RepeatDraft): RepeatRule {
	const monthly: MonthlyOn | null =
		d.freq !== "monthly" || d.after
			? null
			: d.monthKind === "day"
				? { kind: "day", day: d.monthDay }
				: d.monthKind === "lastDay"
					? { kind: "lastDay" }
					: { kind: "nth", n: d.nthN, weekday: d.nthWeekday };
	return {
		freq: d.freq,
		interval: wholeNumber(d.interval) ?? Number.NaN,
		weekdays: d.freq === "weekly" && !d.after && d.days.length > 0 ? [...d.days] : null,
		monthly,
		afterCompletion: d.after,
		time: d.time,
		tz: d.time === null ? null : d.tz,
	};
}

function endOfDraft(d: RepeatDraft): RepeatEnd {
	if (d.endKind === "date") return { kind: "date", date: d.endDate };
	if (d.endKind === "count") return { kind: "count", count: wholeNumber(d.endCount) ?? Number.NaN };
	return NEVER_END;
}

/**
 * Why the draft is no repeat that can be stored (the domain's messages), or null. Whether the end leaves the series a date
 * depends on the series, so `datesOf` answers it. `kept`, the end the value being edited already stores, passes
 * unchanged, as the services let it (a count above 999 from an older file is not refused by the picker it was opened in).
 */
export function draftProblem(d: RepeatDraft, kept?: RepeatEnd): string | null {
	const problem = repeatRuleProblem(ruleOfDraft(d));
	if (problem !== null) return problem;
	// An empty date field asks for a date; every other end check is the domain's.
	if (d.endKind === "date" && !isValidLocalDate(d.endDate)) return "Pick an end date.";
	const end = endOfDraft(d);
	return end.kind === "count" && kept?.kind === "count" && kept.count === end.count ? null : repeatEndProblem(end);
}

/** The value of a valid draft, in its stored form. */
export function choiceOfDraft(d: RepeatDraft): RepeatChoice {
	return { rule: normalizeRepeatRule(ruleOfDraft(d)), end: endOfDraft(d) };
}

/** Key-order-independent JSON (`canonical`), for comparing values that were built in different places. */
function canonicalJson(value: unknown): string {
	return JSON.stringify(canonical(value));
}

/**
 * True when the picker handed back what it was given: no edit. The editor builds a rule without the `weekStart` a stored
 * rule may carry, so a missing one is filled from `given` before comparing.
 */
export function sameChoice(returned: RepeatChoice | null, given: RepeatChoice | null): boolean {
	if (returned === null || given === null) return returned === given;
	const rule = returned.rule.weekStart === undefined && given.rule.weekStart !== undefined ? { ...returned.rule, weekStart: given.rule.weekStart } : returned.rule;
	return canonicalJson({ rule, end: returned.end }) === canonicalJson(given);
}
