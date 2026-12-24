import { type ComingDates, EVERY_WEEKDAY, describeEnd, describeRule, monthDayText, monthDayYearText, normalizeRepeatRule, nthOfMonth, ordinal, repeatEndProblem, repeatRuleProblem, seriesAnchor, singleVersionRecurrence, weekdayOf } from "../domain/recurrence";
import { isValidLocalDate } from "../domain/time";
import { canonical, wholeNumber } from "../domain/text";
import {
	type LocalDate,
	type MonthlyOn,
	type Recurrence,
	type RepeatEnd,
	type RepeatFreq,
	type RepeatRule,
	type WeekStart,
	type Weekday,
	WEEKDAYS,
	WEEKDAY_LONG,
	WEEKDAY_SHORT as WEEKDAY_ABBR,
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

/** A single-version series for `rule` from `anchor` (moved to the first picked weekday, as a new series is), so the domain's descriptions and checks can be used. */
export function recurrenceOf(choice: RepeatChoice, anchor: LocalDate): Recurrence {
	return singleVersionRecurrence(seriesAnchor(anchor, choice.rule), choice.rule, choice.end);
}

/** The time of a timed rule is part of what it says: "every Mon at 17:00". */
export function withTime(text: string, rule: Pick<RepeatRule, "time">): string {
	return rule.time === null ? text : `${text} at ${rule.time}`;
}

/**
 * The date a rule's text names. A yearly rule on an existing series follows the series' first date (`seriesAnchor`): a
 * rule change keeps the anchor, so "yearly on Jan 15" is what the engine schedules, whatever date is on screen. Every
 * other rule, and a new series, names `anchor`.
 */
function textAnchor(rule: Pick<RepeatRule, "freq">, anchor: LocalDate, seriesAnchor: LocalDate | undefined): LocalDate {
	return rule.freq === "yearly" && seriesAnchor !== undefined ? seriesAnchor : anchor;
}

/** "every Fri", "every Mon at 17:00": the short rule text of chips and notices. `seriesAnchor`: see textAnchor. */
export function ruleText(choice: RepeatChoice, anchor: LocalDate, seriesAnchor?: LocalDate): string {
	return withTime(describeRule(recurrenceOf(choice, textAnchor(choice.rule, anchor, seriesAnchor))), choice.rule);
}

/** The Repeat line of Quick Add: "every Fri · ends after 10 times", or "Never". */
export function repeatLine(choice: RepeatChoice | null, anchor: LocalDate, today: LocalDate): string {
	if (choice === null) return "Never";
	const end = describeEnd(choice, today);
	const text = ruleText(choice, anchor);
	return end === null ? text : `${text} · ${end}`;
}

// -- the short text of the task details and the picker ------------------------------------

/** The days in the order of a week that starts on `weekStart`, three or more in a row as a range: "Mon, Thu", "Mon–Sat". */
function dayList(days: readonly Weekday[], weekStart: WeekStart): string {
	const runs: Weekday[][] = [[]];
	for (const d of weekdaysFrom(weekStart)) {
		if (days.includes(d)) runs[runs.length - 1]!.push(d);
		else runs.push([]);
	}
	const nameOf = (d: Weekday) => WEEKDAY_ABBR[d];
	return runs.flatMap((run) => (run.length > 2 ? [`${nameOf(run[0]!)}–${nameOf(run[run.length - 1]!)}`] : run.map(nameOf))).join(", ");
}

/**
 * The rule in few words, without its time and end: "Every 3 days", "Every Wednesday", "Every 2 weeks · Mon–Sat",
 * "Monthly · last Fri", "2 weeks after done". A rule that names no weekday or day follows the series' first date
 * (`seriesAnchor`), and a new series `anchor`.
 */
export function shortRuleText({ rule }: RepeatChoice, anchor: LocalDate, weekStart: WeekStart, seriesAnchor?: LocalDate): string {
	const { freq, interval, weekdays, monthly } = rule;
	const start = seriesAnchor ?? anchor;
	if (rule.afterCompletion) return describeRule(singleVersionRecurrence(start, rule));
	if (freq === "daily") return interval === 1 ? "Every day" : `Every ${interval} days`;
	if (freq === "weekly") {
		const days = weekdays ?? [weekdayOf(start)];
		if (interval > 1) return `Every ${interval} weeks · ${dayList(days, weekStart)}`;
		if (days.length === WEEKDAYS.length) return "Every day";
		if (sameDays(days, EVERY_WEEKDAY)) return "Every weekday";
		return days.length === 1 ? `Every ${WEEKDAY_LONG[days[0]!]}` : `Weekly · ${dayList(days, weekStart)}`;
	}
	if (freq === "yearly") {
		// Feb 29 falls on Feb 28 in other years.
		const on = `${monthDayText(start)}${start.slice(5) === "02-29" ? " (or Feb 28)" : ""}`;
		return interval === 1 ? `Yearly · ${on}` : `Every ${interval} years · ${on}`;
	}
	const day =
		monthly?.kind === "nth"
			? `${NTH_OPTIONS.find((o) => o.n === monthly.n)?.label ?? ""} ${WEEKDAY_ABBR[monthly.weekday]}`
			: monthly?.kind === "lastDay"
				? "last day"
				: ordinal(monthly?.day ?? Number(start.slice(8, 10)));
	return interval === 1 ? `Monthly · ${day}` : `Every ${interval} months · ${day}`;
}

/** The short text with its end, for the Repeat row of the task details: "Weekly · Mon, Thu · ends Mar 31", or "Never". */
export function repeatRowText(choice: RepeatChoice | null, anchor: LocalDate, today: LocalDate, weekStart: WeekStart, seriesAnchor?: LocalDate): string {
	if (choice === null) return "Never";
	const end = describeEnd(choice, today);
	const text = shortRuleText(choice, anchor, weekStart, seriesAnchor);
	return end === null ? text : `${text} · ${end}`;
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

const sameDays = (a: readonly Weekday[], b: readonly Weekday[]) => a.length === b.length && a.every((d) => b.includes(d));

/** Which preset a value is, or "custom" when none is exactly it. Time, zone and the end do not matter. */
export function presetOf(choice: RepeatChoice | null, anchor: LocalDate): PresetId {
	if (choice === null) return "never";
	const r = choice.rule;
	if (r.afterCompletion || r.interval !== 1) return "custom";
	if (r.freq === "daily") return "daily";
	if (r.freq === "weekly") {
		if (r.weekdays === null) return "weekly";
		if (sameDays(r.weekdays, EVERY_WEEKDAY)) return "weekday";
		return r.weekdays.length === 1 && r.weekdays[0] === weekdayOf(anchor) ? "weekly" : "custom";
	}
	if (r.freq === "yearly") return "yearly";
	const m = r.monthly;
	if (m === null) return "monthly";
	return m.kind === "day" && m.day === Number(anchor.slice(8, 10)) ? "monthly" : "custom";
}

/** The small text of a preset: "Mon–Fri", "on Friday", "on the 9th", "on Oct 9". `seriesAnchor`: see textAnchor. */
export function presetHint(id: PresetId, anchor: LocalDate, seriesAnchor?: LocalDate): string | null {
	if (id === "weekday") return "Mon–Fri";
	if (id === "weekly") return `on ${WEEKDAY_LONG[weekdayOf(anchor)]}`;
	if (id === "monthly") return `on the ${ordinal(Number(anchor.slice(8, 10)))}`;
	if (id === "yearly") return `on ${monthDayText(textAnchor({ freq: "yearly" }, anchor, seriesAnchor))}`;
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
	const base = { interval: 1, afterCompletion: false, time: current?.rule.time ?? null, tz: current?.rule.tz ?? null };
	const end = current?.end ?? NEVER_END;
	if (id === "daily") return { rule: { ...base, freq: "daily", weekdays: null, monthly: null }, end };
	if (id === "weekday") return { rule: { ...base, freq: "weekly", weekdays: [...EVERY_WEEKDAY], monthly: null }, end };
	if (id === "weekly") return { rule: { ...base, freq: "weekly", weekdays: explicitFor === undefined ? null : [weekdayOf(explicitFor)], monthly: null }, end };
	// Yearly has no explicit form: it always follows the anchor's month and day.
	if (id === "yearly") return { rule: { ...base, freq: "yearly", weekdays: null, monthly: null }, end };
	const monthly = explicitFor === undefined ? null : ({ kind: "day", day: Number(explicitFor.slice(8, 10)) } as const);
	return { rule: { ...base, freq: "monthly", weekdays: null, monthly }, end };
}

// -- the custom editor's draft --------------------------------------------------------

export type MonthKind = MonthlyOn["kind"];
export type NthValue = 1 | 2 | 3 | 4 | -1;

export const NTH_OPTIONS: readonly { n: NthValue; label: string }[] = [
	{ n: 1, label: "1st" },
	{ n: 2, label: "2nd" },
	{ n: 3, label: "3rd" },
	{ n: 4, label: "4th" },
	{ n: -1, label: "last" },
];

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

/** The editor's starting point: the value being edited, or every week on the picked date. */
export function draftOf(value: RepeatChoice | null, anchor: LocalDate): RepeatDraft {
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
	draft.endKind = value.end.kind;
	if (value.end.kind === "date") draft.endDate = value.end.date;
	if (value.end.kind === "count") draft.endCount = String(value.end.count);
	return draft;
}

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
 * Why the draft cannot be saved (the domain's message for the rule, or for the end in a series from `anchor`), or null.
 * `kept`, the end the value being edited already stores, passes unchanged, as the services let it (a count above 999
 * from an older file is not refused by the picker it was opened in).
 */
export function draftProblem(d: RepeatDraft, anchor: LocalDate, weekStart: WeekStart = "MO", kept?: RepeatEnd): string | null {
	const rule = ruleOfDraft(d);
	const problem = repeatRuleProblem(rule);
	if (problem !== null) return problem;
	// An empty date field asks for a date; every other end check is the domain's.
	if (d.endKind === "date" && !isValidLocalDate(d.endDate)) return "Pick an end date.";
	const end = endOfDraft(d);
	if (end.kind === "count" && kept?.kind === "count" && kept.count === end.count) return null;
	return repeatEndProblem(end, recurrenceOf({ rule: normalizeRepeatRule(rule), end: NEVER_END }, anchor), weekStart);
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
