import * as chrono from "chrono-node";
import { DateTime } from "luxon";
import type { Component } from "chrono-node";
import { monthDayText, ordinal, weekdayOf } from "../domain/recurrence";
import { addDays, dateOf, dateSpecDate, dayNum, dayNumOf, isoWeekdayOf, isValidDateSpec, isValidLocalDate, monthLength, pad2, resolveWallTime, shiftMonth, wallTimeOf, weekStartOf, yearMonthOf, type WallTimeWarning, type YearMonth } from "../domain/time";
import { WEEKDAY_LONG, WEEKDAY_SHORT, WEEKDAYS, type DateSpec, type LocalDate, type Weekday, type WeekStart } from "../domain/types";
import { CLOCK_PATTERN, DAY_NUMBER_PATTERN, DAY_PART_PATTERN, DURATION_UNIT_PATTERN, dayNumber, isSpaceChar, MASK_CHAR, MONTH_PATTERN, monthWord, PERIOD_PATTERN, RANGE_JOIN_PATTERN, WEEKDAY_FULL_PATTERN, WEEKDAY_PATTERN, weekdayWord, wordBoundaryBefore } from "./text";
import type { DateLocale, Span } from "./types";

// Date and time recognition. chrono finds the spans and reports
// which components it is sure of; this file turns them into wall times in the
// configured zone with Luxon. chrono's own conversion to an instant is never
// used: it only knows fixed offsets, so a date across a DST change would get
// the wrong hour.

const DEFAULT_EVENING_TIME = "20:00";
const TONIGHT_RE = /\btonight\b/iu;
const STOP_LIST = new Set(["may", "sun", "sat", "march", "second", "now"]);
// An amount of time without `for`: a planned duration's units ("2h", "30 min"), or seconds, days or weeks ("3 days"),
// after an optional `at`.
const BARE_DURATION_RE = new RegExp(`^(at\\s+)?\\d+(?:\\.\\d+)?\\s*(?:(${DURATION_UNIT_PATTERN})|s|secs?|seconds?|d|days?|w|wks?|weeks?)$`, "iu");
// "the week", "a day" ("3 times a day"): a period, not a date.
const VAGUE_UNIT_RE = /^(?:the\s+|a\s+)?(?:day|week|month|year)$/iu;
// A day-part word anywhere in a date: the text's own day parts plus the three dates only (noon, midnight, tonight).
const DATE_DAY_PART_RE = new RegExp(`\\b(?:noon|midnight|tonight|${DAY_PART_PATTERN})\\b`, "iu");
/** One or two digits alone: a day of the month, or an hour as chrono reads it. */
const BARE_NUMBER_RE = /^\d{1,2}$/u;
const SHIFT_WORD_LIST = ["next", "last", "past", "previous", "coming"] as const;
const SHIFT_WORDS = `(?:${SHIFT_WORD_LIST.join("|")})`;
const SHIFT_WORD_RE = new RegExp(`\\b${SHIFT_WORDS}\\b`, "iu");
// "this friday" also names its week: a range's end with it, or with a shift word, is never moved a week.
const THIS_WORD_RE = /\bthis\b/iu;
// "0H:MM" with a leading-zero two-digit hour (01-09) is written 24-hour style and is certain.
// No lookbehind (iOS): the character before is matched and ignored.
const LEADING_ZERO_TIME_RE = /(?:^|[^\d:.])0[1-9]:[0-5]\d(?!\d)/u;
const PAST_WORD_RE = /^(?:last|past|previous)\b/iu;
// A fraction of a quarter ("in half a quarter", "in 1.5 quarters"): chrono counts its days, but a time counted in
// quarters names no day, as a whole number of quarters does not.
const FRACTION_OF_QUARTER_RE = /(?:\bhalf(?:\s+an?)?|\d\.\d+)\s*(?:quarters?|qtr)\b/iu;

export type DateOutcome =
	| { status: "applied" | "suggestion"; date: DateSpec; warning?: WallTimeWarning }
	/** `notice`: a weekday that is not the day's (`Friday 15th`); such a choice blocks saving until one is chosen. */
	| { status: "choice"; alternatives: { label: string; value: DateSpec }[]; notice?: string };

/** An applied date offered as a suggestion instead, with its warning; any other outcome as it is. */
export function asSuggestion(o: DateOutcome): DateOutcome {
	if (o.status !== "applied") return o;
	return o.warning === undefined ? { status: "suggestion", date: o.date } : { status: "suggestion", date: o.date, warning: o.warning };
}

/** A date that is title text where it stands: offered, and a choice of days (`Friday 15th`) blocks nothing. */
const asOffer = (o: DateOutcome): DateOutcome => (o.status === "choice" ? { status: "choice", alternatives: o.alternatives } : asSuggestion(o));

export interface DateCandidate {
	/** "end": a repeat's end (`until Dec 1`); the parser makes it a deadline when nothing repeats. */
	kind: "scheduled" | "deadline" | "end";
	/** Includes the lead word (LEADS) that directly precedes the date text. */
	span: Span;
	/** Where the date text itself starts (after the lead word). */
	textStart: number;
	/** The lead word counts only when the input repeats (`ending`, `starting` …): without a repeat it is title text. */
	repeatOnly: boolean;
	/** The lead word the span widened over (LEADS), or null. */
	lead: { words: string; kind: LeadKind } | null;
	/** The date's own text makes a deadline (`end of March`, `within 3 days`), whatever leads it. */
	ownDeadline?: true;
	/** A deadline whose text starts with the day or the time (`Oct 12 EOD`, `5pm end of month`): a repeat, which has no deadline, starts then. */
	startsRepeat?: true;
	/** How the date moves past a start it falls before as a repeat's end (`rollEnd`); null when it keeps its reading. */
	rolls: RollKind | null;
	/** A number inside the span that is title text (`Oct 31 1200 at 5pm`): the title keeps it. */
	number?: Span;
	outcome: DateOutcome;
	/** A certain hour: "alone" for one time with no day of its own ("at 5pm"), "dated" for any other; absent without one. */
	time?: "alone" | "dated";
	/**
	 * A date range (`Oct 12 to Dec 1`) read as two dates, when both sides name a day. When the input types a repeat
	 * (`DateEnv.repeatRange`) they are its start (kind "scheduled") and end (kind "end"), and `led` says a start word
	 * (`starting`, `from` …) leads it: the parser uses it only next to a typed repeat it keeps, as start and end words
	 * count only after a repeat. Without one they are the task's schedule and deadline (end kind "deadline").
	 */
	range?: {
		led: boolean;
		start: DateCandidate;
		end: DateCandidate;
		/** A start that is a choice: the end for each of its alternatives, in order (`end` is the first's). */
		endByChoice?: readonly DateOutcome[];
	};
}

/** What a lead word directly before a date makes of it: a deadline, a joined time, a repeat end or the start. */
type LeadKind = "deadline" | "time" | "end" | "schedule";

interface Lead {
	words: string;
	kind: LeadKind;
	/** Only next to a repeat: these are also everyday words ("the movie ending", "the starting lineup"). */
	repeatOnly?: true;
}

/**
 * The lead words before a date (`by` and the other deadline words, `at` joining a time, `scheduled for` and `scheduled
 * on`, read as a bare date is, and a repeat's start and end words), lower case, single spaces.
 * The span widens over the lead word; "time" joins only a date whose hour is certain. Without a repeat, `until`
 * makes a deadline (the parser turns the "end" into one) and the words marked `repeatOnly` lead nothing.
 */
const LEADS: readonly Lead[] = [
	{ words: "by", kind: "deadline" },
	{ words: "due", kind: "deadline" },
	{ words: "due by", kind: "deadline" },
	{ words: "due on", kind: "deadline" },
	{ words: "deadline", kind: "deadline" },
	{ words: "deadline:", kind: "deadline" },
	{ words: "before", kind: "deadline" },
	{ words: "at", kind: "time" },
	{ words: "until", kind: "end" },
	{ words: "till", kind: "end", repeatOnly: true },
	{ words: "ending on", kind: "end", repeatOnly: true },
	{ words: "ending", kind: "end", repeatOnly: true },
	{ words: "ends on", kind: "end", repeatOnly: true },
	// "every mon, wed to Oct 26": after a repeat, as in a range ("from Oct 12 to Dec 1"), these lead its end.
	{ words: "to", kind: "end", repeatOnly: true },
	{ words: "through", kind: "end", repeatOnly: true },
	{ words: "starting on", kind: "schedule", repeatOnly: true },
	{ words: "starting", kind: "schedule", repeatOnly: true },
	{ words: "starts on", kind: "schedule", repeatOnly: true },
	{ words: "beginning", kind: "schedule", repeatOnly: true },
	{ words: "from", kind: "schedule", repeatOnly: true },
	{ words: "on", kind: "schedule", repeatOnly: true },
	{ words: "scheduled for", kind: "schedule" },
	{ words: "scheduled on", kind: "schedule" },
];

/** The lead words that make two bare weekdays a start and an end (`starting Monday to Friday`); `from` and `on` do not. */
const PAIRS_WEEKDAYS: ReadonlySet<string> = new Set(["starting", "starting on", "starts on", "beginning"]);

interface LeadFound {
	start: number;
	words: string;
	kind: LeadKind;
	repeatOnly: boolean;
}

/** The lead word that ends right before `index` (over spaces), the longest when several fit; null when none does. */
export function leadBefore(s: string, index: number): LeadFound | null {
	let best: LeadFound | null = null;
	for (const lead of LEADS) {
		let at = index;
		const words = lead.words.split(" ");
		for (let w = words.length - 1; w >= 0 && at !== -1; w--) at = wordBefore(s, at, words[w]!);
		if (at !== -1 && (best === null || at < best.start)) best = { start: at, words: lead.words, kind: lead.kind, repeatOnly: lead.repeatOnly === true };
	}
	return best;
}

/** The first real date with this month and day ("MM-DD") on or after `from`, in its year or the 8 years after it (the next Feb 29). */
function monthDayOnOrAfter(monthDay: string, from: LocalDate): LocalDate | null {
	const firstYear = Number(from.slice(0, 4));
	for (let year = firstYear; year <= firstYear + 8; year++) {
		const date = `${String(year).padStart(4, "0")}-${monthDay}`;
		if (isValidLocalDate(date) && date >= from) return date;
	}
	return null;
}

/** The first date on or after `from` whose day of the month is `day` (1 to 31): this month's, else a later month's. */
function dayOnOrAfter(day: number, from: LocalDate): LocalDate | null {
	const month = yearMonthOf(from);
	for (let k = 0; k <= 2; k++) {
		const { year, month: m } = shiftMonth(month, k);
		if (day > monthLength(year, m)) continue;
		const date = dateOf(dayNumOf(year, m, day));
		if (date >= from) return date;
	}
	return null;
}

/** A repeat's end that rolled to more than a year after its start is a suggestion ("Use as end date?"), not applied. */
export function rollsPastYear(from: LocalDate, to: LocalDate): boolean {
	return dayNum(to) - dayNum(from) > 366;
}

/** How an end typed without its year moves past a start: a bare weekday by weeks, a month and day by years. */
export type RollKind = "week" | "year";

/**
 * The first date on or after `from` that reads as `end` does: the same weekday (`by` "week") or the same month and
 * day (`by` "year", the next real one: Feb 29 waits for a leap year). The one rule for an end before its start, in a
 * typed range (`splitRange`) and for a separate end (`bindEnds`); null when no such date exists.
 */
export function rollEnd(end: LocalDate, from: LocalDate, by: RollKind): LocalDate | null {
	if (end >= from) return end;
	if (by === "week") return dateOf(dayNum(end) + 7 * Math.ceil((dayNum(from) - dayNum(end)) / 7));
	return monthDayOnOrAfter(end.slice(5), from);
}

/**
 * The options the date readers get: chrono's, plus today's date on the parse clock, for `impliedYear` and `OWN_PARSERS`,
 * the week start setting, for the end of a week, `DateEnv.dateField`, for `typedYear`, and `DateEnv.noRepeat`, for
 * `titleDay` and the end of a weekday with a number.
 */
interface ReaderOption extends chrono.ParsingOption {
	today: LocalDate;
	weekStart: WeekStart | undefined;
	dateField: boolean;
	noRepeat: boolean;
}

/** Today on the parse clock (`ReaderOption.today`); called with chrono's plain options (tests), chrono's own reference day. */
function readerToday(context: chrono.ParsingContext): LocalDate {
	const ref = context.createParsingComponents();
	return (context.option as Partial<ReaderOption>).today ?? `${String(ref.get("year") ?? 0).padStart(4, "0")}-${pad2(ref.get("month") ?? 0)}-${pad2(ref.get("day") ?? 0)}`;
}

/** The year of a month and day typed without one: that of the first such date on or after today (`impliedYear`). */
function implyYear(c: chrono.ParsingComponents, today: LocalDate): void {
	const date = monthDayOnOrAfter(`${pad2(c.get("month") ?? 0)}-${pad2(c.get("day") ?? 0)}`, today);
	if (date !== null) c.imply("year", Number(date.slice(0, 4)));
}

/** Takes the year a number was read as from a date, whose year is then that of its month and day (`implyYear`). */
function withoutYear(r: chrono.ParsingResult, today: LocalDate): void {
	for (const c of r.end == null ? [r.start] : [r.start, r.end]) {
		c.delete("year");
		c.imply("year", Number(today.slice(0, 4)));
		implyYear(c, today);
	}
}

// A two-digit number after a comma is never a year ("Jun 3, 25 people" is June 3 and "25 people"): the date ends
// before the comma.
const SHORT_YEAR_RE = /,\s*(\d{1,2})$/u;
const shortYear: chrono.Refiner = {
	refine(context, results) {
		for (const r of results) {
			const m = SHORT_YEAR_RE.exec(r.text);
			if (m === null || r.end != null || !r.start.isCertain("year") || (r.start.get("year") ?? 0) % 100 !== Number(m[1])) continue;
			withoutYear(r, readerToday(context));
			r.text = r.text.slice(0, m.index);
		}
		return results;
	},
};

/** An amount, not a day or a year: a currency sign after the number that is not the next number's (`2027€`, not `2027 $50`). */
const NO_AMOUNT = "(?!\\s*\\p{Sc}(?!\\d))";
/** The one rule for a number of four digits that is a year, beside any date: 2000 to 2099, and no amount. */
const YEAR = `20\\d{2}${NO_AMOUNT}`;
const YEAR_RE = new RegExp(`^${YEAR}`, "u");

/**
 * A date chrono read with four digits that are no year (`YEAR`) is read without them, and they are title text (`Pay rent
 * Oct 31 1200`, `Pay $1200 Oct 31`). When the number is part of the date's own word (`10/31/1200`), or only a month is
 * left (`Oct 1200`), there is no date. Not in a date field, which has no title: any year counts.
 */
const typedYear: chrono.Refiner = {
	refine(context, results) {
		if ((context.option as Partial<ReaderOption>).dateField === true) return results;
		const { text } = context;
		const none: chrono.ParsingResult[] = [];
		for (const r of results) {
			const m = [r.start, r.end].some((c) => c?.isCertain("year") === true) ? /(?:^|\D)(\d{4})(?!\d)/u.exec(r.text) : null;
			if (m === null || Number(m[1]) !== (r.end ?? r.start).get("year")) continue;
			const at = m.index + m[0].length - 4;
			if (YEAR_RE.test(text.slice(r.index + at)) && !/\p{Sc}$/u.test(text.slice(0, r.index + at))) continue;
			const before = r.text.slice(0, at);
			const after = r.text.slice(at + 4);
			if (!r.start.isCertain("day") || !(at === 0 ? /^\s+/u.test(after) : /[\s,]$/u.test(before) && !/\d/u.test(after))) {
				none.push(r);
				continue;
			}
			withoutYear(r, readerToday(context));
			if (at === 0) {
				r.index += 4 + (after.length - after.trimStart().length);
				r.text = after.trimStart();
			} else r.text = before.replace(/[\s,]+$/u, "");
		}
		if (none.length === 0) return results;
		// a shorter reading in the same word is none either (`31-Oct`), one that starts before it is its own (`end of March`)
		return results.filter((r) => !none.some((n) => r.index >= n.index && r.index < n.index + n.text.length));
	},
};

/**
 * The year of a month and day typed without one (#88, #12): the first year, from today's on, in which that date exists
 * and is on or after today on the parse clock. So today's month and day is today at any hour of the day, yesterday's
 * is next year's, and Feb 29 is the next leap day (at most 8 years on). chrono's own forward step compares instants, an
 * implied noon that has passed against a reference the host zone shifts, and would move today's date to next year or
 * drop a leap day as impossible. Runs after that step, right before chrono's filter of impossible dates; the year stays
 * implied, so a typed year is still the one certain year, and chrono's range merge after the filter still moves an end
 * before its start a year on, as it always did.
 */
const impliedYear: chrono.Refiner = {
	refine(context, results) {
		const today = readerToday(context);
		for (const r of results) {
			for (const c of r.end == null ? [r.start] : [r.start, r.end]) {
				if (c.isCertain("month") && c.isCertain("day") && !c.isCertain("year")) implyYear(c, today);
			}
		}
		return results;
	},
};

/** A reading of one time with no day of its own ("from 12", "at 5"); not a time range, which chrono keeps as it is. */
const timeOnly = (r: chrono.ParsedResult): boolean => r.end == null && r.start.isCertain("hour") && !r.start.isCertain("day") && !r.start.isCertain("weekday") && !r.start.isCertain("month");

/**
 * Of two readings over the same text, a date wins over a bare time, whatever their lengths: en-GB reads "from 12 Oct"
 * as the time "from 12" and the date "12 Oct", and chrono's own overlap removal would keep the longer time. Runs first,
 * once over the results.
 */
const dateOverTime: chrono.Refiner = {
	refine(_context, results) {
		// chrono hands the results in order: a date before a time overlaps it when it ends after the time starts (the
		// furthest end of the dates so far), one after it when it starts before the time ends.
		const kept: chrono.ParsingResult[] = [];
		let datesEnd = -1;
		for (let i = 0; i < results.length; i++) {
			const r = results[i]!;
			const end = r.index + r.text.length;
			let over = false;
			if (timeOnly(r)) {
				over = datesEnd > r.index;
				for (let j = i + 1; !over && j < results.length && results[j]!.index < end; j++) over = dayCertainOf(results[j]!.start);
			}
			if (!over) kept.push(r);
			if (dayCertainOf(r.start)) datesEnd = Math.max(datesEnd, end);
		}
		return kept;
	},
};

/**
 * What chrono reads in title text, left out before its refiners can join it to a date or a time beside it:
 * - `last day` or `last days` that is not the last day of a period (`last day of school`): it names no day, and chrono's
 *   is yesterday;
 * - a bare number right before the end or the last day of a period (`Pay invoice 23 end of March`, `Give Tom 20 at the
 *   end of the month`) or right after it (`Pay by end of month 20 euros`), or before a day that is one date with that
 *   end (`dayBeforeEnd`: `Pay invoice 23 tomorrow EOD`): chrono's is an hour. A time typed with `at`, a colon or am or
 *   pm stays one (`5pm end of month`).
 */
const titleText: chrono.Refiner = {
	refine(context, results) {
		const { text } = context;
		const today = readerToday(context);
		const isDay = (r: chrono.ParsingResult): boolean => results.some((end) => dayBeforeEnd(text, r, end, today) !== null);
		const gap = (a: chrono.ParsingResult, b: chrono.ParsingResult): string => text.slice(a.index + a.text.length, Math.max(a.index, b.index));
		const joins = (a: chrono.ParsingResult, b: chrono.ParsingResult): boolean => /^(?:,|\s*[-\u2013])?\s+$/u.test(gap(a, b));
		const besidePeriod = (r: chrono.ParsingResult): boolean =>
			BARE_NUMBER_RE.test(r.text) &&
			results.some((other) =>
				PERIOD_START_RE.test(other.text) ? joins(r, other) || joins(other, r) : /^(?:,|\s*[-\u2013])?\s+(?:on\s+)?$/iu.test(gap(r, other)) && isDay(other),
			);
		return results.filter((r) => !LAST_DAY_ALONE_RE.test(r.text) && !besidePeriod(r));
	},
};

/** The `'s` that makes a day before it title text (`titleDay`). */
const DAYS_OWN_RE = /^['\u2019]s(?![\p{L}\p{N}_])/iu;
/** The tag of a day with `'s`. */
const TITLE_DAY_TAG = "result/titleDay";
const isTitleDay = (r: chrono.ParsedResult): boolean => r.start.tags().has(TITLE_DAY_TAG);

/**
 * The one rule for a day or any other date with `'s` (`Friday's report`, `next week's menu`): it is title text and only
 * offered, and what is beside it is read without it (`readApart`, `takesPeriodEnd`). Not in a date field or beside a
 * typed repeat.
 */
const titleDay: chrono.Refiner = {
	refine(context, results) {
		if ((context.option as Partial<ReaderOption>).noRepeat !== true) return results;
		for (const r of results) if (!timeOnly(r) && DAYS_OWN_RE.test(context.text.slice(r.index + r.text.length))) r.start.addTag(TITLE_DAY_TAG);
		return results;
	},
};

/** For each index of `text`, how many opening brackets before it are still open (a stray closing one counts none). */
function openBrackets(text: string): Int32Array {
	const open = new Int32Array(text.length + 1);
	for (let i = 0, depth = 0; i < text.length; i++) {
		const ch = text.charAt(i);
		if (ch === "(" || ch === "（") depth++;
		else if ((ch === ")" || ch === "）") && depth > 0) depth--;
		open[i + 1] = depth;
	}
	return open;
}

/**
 * chrono's weekday reader takes a closing bracket after the weekday (`(by Friday)`): a date ends before one it did not
 * open when a bracket before the date is still open; a closing bracket with none open (`Friday) and stuff`) stays its.
 */
const closingBracket: chrono.Refiner = {
	refine(context, results) {
		let open: Int32Array | null = null;
		for (const r of results) {
			const m = /\s*[)）]$/u.exec(r.text);
			if (m === null || /[(（]/u.test(r.text)) continue;
			open ??= openBrackets(context.text);
			if ((open[r.index] ?? 0) > 0) r.text = r.text.slice(0, m.index);
		}
		return results;
	},
};

// The readers' own parsers, ahead of chrono's: of two readings of the same text and length the first is kept. Each reads
// a day on the parse clock (`readerToday`), certain, with its month and year implied.

/** A word boundary before a pattern, as group 1: no lookbehind (iOS), so the character is matched and left out. */
const BOUNDARY = "(^|[^\\p{L}\\p{N}_])";
const WORD_END = "(?![\\p{L}\\p{N}_])";
/** A month after the day (`Friday 15th October`, `on the 20th of May`) is chrono's date, not a day alone. */
const NO_MONTH_AFTER = `(?!\\s+(?:of\\s+)?${MONTH_PATTERN}${WORD_END})`;
/** A time as its digits start it: `5pm`, `5:30 pm`, `17:00`. */
const TIME_NUMBER = `(?:\\d{1,2}(?::\\d{2})?\\s*[ap]\\.?m${WORD_END}|\\d{1,2}:\\d{2})`;
/** A time right after a date: `at …`, `noon`, `midnight`, or its digits. */
const TIME_AFTER = `(?:at\\s|noon${WORD_END}|midnight${WORD_END}|${TIME_NUMBER})`;
/** The words in front of a period that make its last day a deadline (`Pay rent at the end of the month`). */
const END_OF = "(?:at\\s+)?(?:the\\s+)?end\\s+of";
/** The short word for the end of today, with its `at`, as `at the end of the day` has. */
const EOD = "(?:at\\s+)?eod";
/**
 * What a bare day number after a weekday (`Fri 16`) comes before: nothing, a token, punctuation that starts no time, a
 * time, the end of a day, or a dash and the end of any period.
 */
const BARE_DAY_END =
	`(?=\\s*(?:$|${MASK_CHAR}|[.,;:!?)\\]](?!\\d))` +
	`|\\s+(?:${TIME_AFTER}|(?:by\\s+)?(?:${EOD}|${END_OF}\\s+(?:the\\s+)?day)${WORD_END}|[-\\u2013]\\s+(?:by\\s+)?(?:${EOD}|${END_OF})${WORD_END}))`;
/** The day number after a weekday (`Friday 16th`, `Fri the 16th`, `Fri 16`). */
const WEEKDAY_DAY = `(?:(?:the\\s+)?${DAY_NUMBER_PATTERN}|\\d{1,2}${BARE_DAY_END})${WORD_END}`;
const WEEKDAY_DAY_RE = new RegExp(`${BOUNDARY}(?:on\\s+)?(${WEEKDAY_PATTERN})\\s+(${WEEKDAY_DAY})${NO_MONTH_AFTER}`, "iu");
/** The day number right after the end of a weekday (`end of Friday 16th`). */
const DAY_OF_WEEKDAY_RE = new RegExp(`^\\s+(${WEEKDAY_DAY})${NO_MONTH_AFTER}`, "iu");
const ON_THE_DAY_RE = new RegExp(`${BOUNDARY}(on\\s+(the\\s+${DAY_NUMBER_PATTERN}))${WORD_END}${NO_MONTH_AFTER}`, "iu");
/** The words in front of a period that make its last day a scheduled date; `on` is the date's own word, as in `on the 20th`. */
const LAST_DAY_OF = "(?:on\\s+)?(?:the\\s+)?last\\s+day\\s+of";
/**
 * A period, in seven groups: `next week` or `this` before a weekday, and the weekday (not `sat` or `sun`, everyday words);
 * `today` or `tomorrow`; `the`, `this` or `next` before a day, week, month or year, and that word; a month by its name,
 * and its year (`YEAR`: any other number is title text, `end of March 1200`), also after a dot or a comma (`Oct. 2027`,
 * `March, 2028`).
 */
const PERIOD = `(?:(next\\s+week\\s+|this\\s+)?(${WEEKDAY_FULL_PATTERN})|(today|tomorrow)|(?:(the|this|next)\\s+)?(day|week|month|year)|(${MONTH_PATTERN})(?:\\.?,?\\s+(${YEAR}))?)`;
/**
 * The end or the last day of a period, and `EOD`. Groups: 1 the boundary, 2 the phrase, 3 `end of` with its words (not
 * set for `last day of` and `EOD`), 4 to 10 the period's (`PERIOD`).
 */
const PERIOD_END_RE = new RegExp(`${BOUNDARY}(${EOD}|(?:(${END_OF})|${LAST_DAY_OF})\\s+${PERIOD})${WORD_END}`, "iu");
/** chrono's own reading of `last day` (`titleText`); the last day of a period is a longer one, of `OWN_PARSERS`. */
const LAST_DAY_ALONE_RE = /^last\s+days?$/iu;
/** A dash or an apostrophe right before a letter joins a word on (`March-April`, `week-long`, `year's`): the phrase would be cut in a word. */
const WORD_JOINED_RE = /^[-\u2013'\u2019]\p{L}/u;
/**
 * What the end or the last day of a period comes before, to count: nothing, a token, a time, or punctuation, a dash, a
 * slash, a bracket, a quote, an emoji and any other sign included, but not one that joins a word on (`WORD_JOINED_RE`).
 */
const PERIOD_AFTER_RE = new RegExp(`^(?:\\s*(?:$|${MASK_CHAR})|\\s+${TIME_AFTER}|\\s*[^\\p{L}\\p{N}_\\s])`, "iu");
/** How the text of the end or the last day of a period starts (`titleText`). */
const PERIOD_START_RE = new RegExp(`^(?:${EOD}${WORD_END}|(?:${END_OF}|${LAST_DAY_OF})\\s)`, "iu");
const endsPhrase = (after: string): boolean => PERIOD_AFTER_RE.test(after) && !WORD_JOINED_RE.test(after);
/** A weekday right after the end of this week, alone or with its day number, that the end gives way to (`takesPeriodEnd`). */
const WEEKDAY_AFTER_RE = new RegExp(`^\\s+(?:on\\s+)?(?:${WEEKDAY_FULL_PATTERN}${WORD_END}(?!\\s+\\d)|${WEEKDAY_PATTERN}\\s+${WEEKDAY_DAY})`, "iu");
/** A number that ends the text after a phrase: title text (`Pay rent end of month 1200`), when it does not go on the phrase (`goesOn`). */
const numberEnds = (after: string): boolean => {
	const m = /^\s+\d+(?![\p{L}\p{N}_])/u.exec(after);
	return m !== null && endsPhrase(after.slice(m[0].length));
};
/**
 * A number after a period, over any punctuation (group 1), that starts no time: a day of the month (2) or a year
 * (`YEAR`). With a currency sign on either side it is an amount (`end of month $2027`), and so is any other of four digits.
 */
const NUMBER_AFTER_RE = new RegExp(`^([^\\p{L}\\p{N}\\p{Sc}_${MASK_CHAR}]*)(?!${TIME_NUMBER})(?:(\\d{1,2}(?:st|nd|rd|th)?)${WORD_END}${NO_AMOUNT}|${YEAR}${WORD_END})`, "iu");
/** Another period joined on to a period with a slash (`end of March/April`, `end of month/quarter`). */
const PERIOD_JOINED_RE = new RegExp(`^\\s*/\\s*(?:${MONTH_PATTERN}|${PERIOD_PATTERN})${WORD_END}`, "iu");
/** Another month joined on to a month with a dash or an ampersand (`end of March & April`), not the date of a range (`end of October - Nov 5`). */
const MONTH_JOINED_RE = new RegExp(`^\\s*[-\\u2013&]\\s*${MONTH_PATTERN}${WORD_END}(?!\\.?,?\\s+\\d)`, "iu");
/**
 * Whether the text right after the end or the last day of a period belongs to the period, so that the phrase read is
 * not the whole one and is only offered: another period joined on, or a number that may be the day or the year meant.
 * A day follows only a `month` typed by its name with no year: over spaces always (`end of March 5 to Anna`), over
 * punctuation when nothing of the title follows it (`end of March, 5`), and so does a year after any period (`end of
 * month 2027`). Any other number is title text (`by end of month 200 euros`, `end of month - 3 pages`).
 */
function goesOn(after: string, month: boolean): boolean {
	if (PERIOD_JOINED_RE.test(after) || (month && MONTH_JOINED_RE.test(after))) return true;
	const m = NUMBER_AFTER_RE.exec(after);
	if (m === null || (m[2] !== undefined && !month)) return false;
	return endsPhrase(after.slice(m[0].length)) || (m[2] !== undefined && /^\.?\s+$/u.test(m[1]!));
}
/** chrono's own tag on a date it counted from today (`in 3 days`, `next week`). */
const RELATIVE_DATE_TAG = "result/relativeDate";
/** Only what joins the two sides of a range. */
const RANGE_JOIN_ONLY_RE = new RegExp(`^${RANGE_JOIN_PATTERN}$`, "iu");
/** The tag of a date that is title text where it stands (the end of a period in the middle of a title): only offered. */
const OFFERED_TAG = "result/offered";
/** Whether a reading is such a date; not a range that starts with one, which a date follows. */
const isOffered = (r: chrono.ParsingResult | chrono.ParsedResult): boolean => r.end == null && r.start.tags().has(OFFERED_TAG);
const NEXT_WEEKDAY_RE = new RegExp(`${BOUNDARY}(next\\s+weekday)${WORD_END}`, "iu");
/** Not `sat` or `sun`, which are also everyday words (`next week sun cream`), and not a weekday with its day number. */
const NEXT_WEEK_DAY_RE = new RegExp(`${BOUNDARY}(next\\s+week\\s+(${WEEKDAY_FULL_PATTERN}))${WORD_END}(?!\\s+${WEEKDAY_DAY})`, "iu");
/**
 * chrono reads it only with `the` (its `the day` moved past `tomorrow`) or with the one day counted (`a day after
 * tomorrow`); without, only the `tomorrow`.
 */
const DAY_AFTER_TOMORROW_RE = new RegExp(`${BOUNDARY}((?:(?:the|a|one|1)\\s+)?day\\s+after\\s+tomorrow)${WORD_END}`, "iu");
const THIS_DAY_PART_RE = new RegExp(`${BOUNDARY}(this\\s+(morning|afternoon))${WORD_END}`, "iu");
/** A weekday after `this`, `next` … is chrono's (`next Friday 16th` stays `next Friday`): the word right before `index`. */
const shiftedBefore = (s: string, index: number): boolean => ["this", ...SHIFT_WORD_LIST].some((w) => wordBefore(s, index, w) !== -1);
/** A date's own text that makes a deadline: chrono's `by …` and `within` days or weeks (`within 3 days`), or the end of a period. */
const OWN_DEADLINE_RE = new RegExp(`^(?:by\\s|within\\s+\\S+\\s+(?:days?|weeks?)${WORD_END}|${EOD}${WORD_END}|${END_OF}\\s)`, "iu");
/** The end of a period after the start of a date's own text, joined to a day or a time (`Friday EOD`, `5pm end of March`, `Saturday end of month`). */
const JOINED_END_RE = new RegExp(`[\\s,](?:${EOD}|${END_OF}\\s+${PERIOD})${WORD_END}`, "iu");
type PeriodKind = "day" | "named day" | "week" | "next week" | "longer";
/** The end of a period a date's text starts with, also after a time, with the groups of `PERIOD` (`periodEndOf`). */
const END_OF_PERIOD_TEXT_RE = new RegExp(`^(?:(?:at\\s+)?${CLOCK_PATTERN}[\\s,]+)?(?:${EOD}|${END_OF}\\s+${PERIOD})${WORD_END}`, "iu");
/**
 * Which end of a period a date's text starts with: of a day with no name (`EOD`, `end of the day`), of a named day (`end
 * of tomorrow`, `end of Friday`, with that weekday), of this week, or of next week, a month or a year; and how long that
 * phrase is, with a time before it (`5pm EOD`) and without one after it (`EOD 5pm`). Null when it starts with none.
 */
function periodEndOf(text: string): { of: PeriodKind; weekday?: Weekday; length: number } | null {
	const m = END_OF_PERIOD_TEXT_RE.exec(text);
	if (m === null) return null;
	const length = m[0].length;
	const unit = m[5]?.toLowerCase();
	if (unit === "week") return { of: m[4]?.toLowerCase() === "next" ? "next week" : "week", length };
	if (m[6] !== undefined || (unit !== undefined && unit !== "day")) return { of: "longer", length };
	const weekday = m[2] === undefined ? undefined : weekdayWord(m[2]);
	if (weekday !== undefined) return { of: "named day", weekday, length };
	return { of: m[3] === undefined ? "day" : "named day", length };
}
/** chrono's join of a weekday with the end of a period after it (`Friday EOD`, `(Friday, at the end of the day 5pm`), without an opening bracket: 1 the weekday's text, 2 what is between, 3 the end's. */
const WEEKDAY_BEFORE_END_RE = new RegExp(`^[(（\\s,]*(.*?[^\\s,)）])(,\\s*|\\s+)((?:${EOD}|${END_OF}\\s).*)$`, "iu");
/**
 * The words in front of a period, with nothing after them yet: a date right after them that is not their period's
 * (`end of weekend`, `start of next week`, `last day of last week`) is part of a phrase that is not read.
 */
const BEFORE_PERIOD_RE = new RegExp(`${BOUNDARY}(?:end|last\\s+day|start|beginning|first\\s+day)\\s+of\\s+(?:the\\s+)?$`, "iu");

/**
 * An own parser's result: the match without its boundary (group 1), on `date` with the day certain (and the `known`
 * components), its month and year implied; with `certain` "known", only the `known` components are certain, and with
 * "none", nothing is.
 */
function ownResult(context: chrono.ParsingContext, m: RegExpMatchArray, date: LocalDate, known: Partial<Record<Component, number>> = {}, certain: "day" | "known" | "none" = "day"): chrono.ParsingResult {
	const skip = (m[1] ?? "").length;
	const c = context.createParsingComponents(certain === "none" ? undefined : certain === "known" ? known : { day: Number(date.slice(8, 10)), ...known });
	if (certain === "none") for (const [k, v] of Object.entries(known) as [Component, number][]) c.imply(k, v);
	c.imply("day", Number(date.slice(8, 10)));
	c.imply("month", Number(date.slice(5, 7)));
	c.imply("year", Number(date.slice(0, 4)));
	return context.createParsingResult((m.index ?? 0) + skip, m[0].slice(skip), c);
}

const ownParser = (re: RegExp, extract: (context: chrono.ParsingContext, m: RegExpMatchArray, today: LocalDate) => chrono.ParsingResult | null): chrono.Parser => ({
	pattern: () => re,
	extract: (context, m) => extract(context, m, readerToday(context)),
});

/** chrono's numbering of a weekday: 0 = Sunday. */
const chronoWeekday = (date: LocalDate): number => isoWeekdayOf(date) % 7;

/** The one weekday `word` names; undefined for a plural (`Fridays`). */
const oneWeekday = (word: string): Weekday | undefined => (/days$/iu.test(word) ? undefined : weekdayWord(word));

/** The first `weekday` on or after `from`. */
const weekdayOnOrAfter = (weekday: Weekday, from: LocalDate): LocalDate => addDays(from, (WEEKDAYS.indexOf(weekday) + 8 - isoWeekdayOf(from)) % 7);

/**
 * `weekday` in the week after today's, a week from Monday to Sunday whatever the week start setting: the day chrono
 * reads for a weekday before `next week` (`Friday next week`).
 */
const nextWeekDay = (weekday: Weekday, today: LocalDate): LocalDate => addDays(weekStartOf(today, "MO"), 7 + WEEKDAYS.indexOf(weekday));

/**
 * The last day of the period a match of `PERIOD_END_RE` names, null when the phrase is not read:
 * - a week ends 6 days after its first day, by the week start setting; a month on its last day; a year on December 31;
 *   after `next` it is the one after this one;
 * - a month by its name is this year's, or next year's once this year's has ended; with its year it is that one, and
 *   not read once it has ended;
 * - a day has an end and no last day: `EOD`, `day`, `the day` and `today` are today, `tomorrow` the day after, a weekday
 *   the first one from today on, also after `this`, and after `next week` that day of next week (`nextWeekDay`).
 */
function periodEnd(m: RegExpMatchArray, today: LocalDate, weekStart: WeekStart): LocalDate | null {
	const [, , phrase, endOf, week, weekday, dayWord, which, unit, monthName, yearText] = m.map((group: string | undefined) => group?.toLowerCase());
	const { year, month } = yearMonthOf(today);
	const monthEnd = (ym: YearMonth): LocalDate => dateOf(dayNumOf(ym.year, ym.month, monthLength(ym.year, ym.month)));
	const next = which === "next" ? 1 : 0;
	if (unit === "week") return addDays(weekStartOf(today, weekStart), 6 + 7 * next);
	if (unit === "month") return monthEnd(shiftMonth({ year, month }, next));
	if (unit === "year") return monthEnd({ year: year + next, month: 12 });
	const named = monthName === undefined ? undefined : monthWord(monthName);
	if (named !== undefined) {
		const end = monthEnd({ year: yearText === undefined ? year : Number(yearText), month: named });
		if (end >= today) return end;
		return yearText === undefined ? monthEnd({ year: year + 1, month: named }) : null;
	}
	if (endOf === undefined && !phrase!.endsWith("eod")) return null;
	if (weekday !== undefined) {
		const day = oneWeekday(weekday);
		if (day === undefined) return null;
		return week?.startsWith("next") === true ? nextWeekDay(day, today) : weekdayOnOrAfter(day, today);
	}
	if (unit === "day" && which !== undefined && which !== "the") return null;
	return addDays(today, dayWord === "tomorrow" ? 1 : 0);
}

const OWN_PARSERS: readonly chrono.Parser[] = [
	// `Friday 16th`, `Fri the 16th`, `Fri 16`, with its `on`, as chrono's weekday has: that weekday and the first such day on
	// or after today; whether they agree is `readResult`'s. A day number no month has (`Monday 32nd`) is that weekday with
	// nothing certain, only offered.
	ownParser(WEEKDAY_DAY_RE, (context, m, today) => {
		const weekday = oneWeekday(m[2] ?? "");
		if (weekday === undefined || shiftedBefore(context.text, (m.index ?? 0) + (m[1] ?? "").length)) return null;
		const next = weekdayOnOrAfter(weekday, today);
		const typed = chronoWeekday(next);
		const dayText = m[3] ?? "";
		const day = dayNumber(dayText);
		if (day === null) return /\d$/u.test(dayText) ? null : ownResult(context, m, next, { weekday: typed }, "none");
		const date = dayOnOrAfter(day, today);
		return date === null ? null : ownResult(context, m, date, { weekday: typed });
	}),
	// `on the 20th`: the first 20th on or after today. The date's text holds its `on`, as en-GB's `on 1 Dec` does
	// (`OWN_LEAD_RE`): a day alone needs it.
	ownParser(ON_THE_DAY_RE, (context, m, today) => {
		const day = dayNumber(m[3] ?? "");
		const date = day === null ? null : dayOnOrAfter(day, today);
		return date === null ? null : ownResult(context, m, date);
	}),
	// The end of a period (a deadline, `OWN_DEADLINE_RE`) and the last day of a period: the period's last day. `EOD` and
	// `end of day` are read anywhere in the text. Every other phrase is read where the text ends or goes on with something
	// that is no title text (`PERIOD_AFTER_RE`) or with one last number, and anywhere after a deadline word (`by end of
	// month to Anna`); else, and when the period goes on after it (`goesOn`) or any phrase does in the same word
	// (`today's`), it is only offered (`OFFERED_TAG`), and the words stay.
	// Without the week start setting a week starts on Monday. The end of a weekday takes the weekday's day number
	// (`end of Friday 16th`), read as `Friday 16th` is; not beside a repeat.
	ownParser(PERIOD_END_RE, (context, found, today) => {
		const option = context.option as Partial<ReaderOption>;
		const end = periodEnd(found, today, option.weekStart ?? "MO");
		if (end === null) return null;
		const repeats = option.noRepeat === false && option.dateField !== true;
		const number = repeats || found[5] === undefined || found[4] !== undefined ? null : DAY_OF_WEEKDAY_RE.exec(context.text.slice((found.index ?? 0) + found[0].length));
		const typed = number === null ? null : dayNumber(number[1]!);
		const numbered = typed === null ? null : dayOnOrAfter(typed, today);
		const m = numbered === null ? found : Object.assign([...found], { 0: found[0] + number![0], index: found.index });
		const r = numbered === null ? ownResult(context, m, end) : ownResult(context, m, numbered, { weekday: chronoWeekday(end) });
		const anywhere = /eod$/iu.test(m[2] ?? "") || (m[7] === undefined && m[8]?.toLowerCase() === "day");
		const start = (m.index ?? 0) + (m[1] ?? "").length;
		const after = context.text.slice((m.index ?? 0) + m[0].length);
		// `5pm end of week Friday`: the weekday after the end is no title text.
		const weekday = m[3] !== undefined && m[8]?.toLowerCase() === "week" ? WEEKDAY_AFTER_RE.exec(after) : null;
		const day = weekday !== null && !(option.noRepeat === true && DAYS_OWN_RE.test(after.slice(weekday[0].length)));
		const counts = !goesOn(after, m[9] !== undefined && m[10] === undefined) && (day || endsPhrase(after) || numberEnds(after) || leadBefore(context.text, start)?.kind === "deadline");
		if (WORD_JOINED_RE.test(after) || (!anywhere && !counts)) r.start.addTag(OFFERED_TAG);
		return r;
	}),
	// `next weekday`: the next Monday to Friday after today.
	ownParser(NEXT_WEEKDAY_RE, (context, m, today) => {
		let date = addDays(today, 1);
		while (isoWeekdayOf(date) > 5) date = addDays(date, 1);
		return ownResult(context, m, date);
	}),
	// `next week Friday`: that weekday of next week, as chrono reads `Friday next week`. Only its weekday is certain, as in
	// chrono's own weekdays, so its date after it is the date (`next week Friday Oct 16`).
	ownParser(NEXT_WEEK_DAY_RE, (context, m, today) => {
		const weekday = oneWeekday(m[3] ?? "");
		if (weekday === undefined) return null;
		const date = nextWeekDay(weekday, today);
		return ownResult(context, m, date, { weekday: chronoWeekday(date) }, "known");
	}),
	// `day after tomorrow`, `the day after tomorrow`, `a day after tomorrow`: two days after today.
	ownParser(DAY_AFTER_TOMORROW_RE, (context, m, today) => ownResult(context, m, addDays(today, 2))),
	// `this morning`, `this afternoon`: today, with the half of the day a time after it takes (chrono's merge reads the tag).
	ownParser(THIS_DAY_PART_RE, (context, m, today) => {
		const part = (m[3] ?? "").toLowerCase();
		const r = ownResult(context, m, today);
		r.start.imply("meridiem", part === "morning" ? 0 : 1);
		r.start.addTag(`casualReference/${part}`);
		return r;
	}),
];

/** chrono's refiners that join two readings side by side: whether `first` and `second` are one, with the text between them. */
interface JoiningRefiner extends chrono.Refiner {
	shouldMergeResults(between: string, first: chrono.ParsingResult, second: chrono.ParsingResult, context: chrono.ParsingContext): boolean;
}

/**
 * Whether two readings side by side are never one date: beside the end or the last day of a period that is title text
 * where it stands (`OFFERED_TAG`), a day or a time is read alone (`Call Anna Saturday, end of October report`). Only a
 * range of two dates may still have it as a side (`Trip end of October to Nov 5`). Nor are the end of this week, a dash
 * and the weekday it gives way to a range (`takesPeriodEnd`: `end of week - Friday`), nor a time or another day and a day
 * with `'s` one time or a range (`titleDay`: `5pm tomorrow's call`, `Monday to Friday's party`).
 */
function readApart(text: string, between: string, first: chrono.ParsingResult, second: chrono.ParsingResult): boolean {
	if (periodEndOf(first.text)?.of === "week" && takesPeriodEnd(text, first.index + first.text.length, second, "week")) return true;
	if (isTitleDay(second) && (first.start.isOnlyTime() || RANGE_JOIN_ONLY_RE.test(between))) return true;
	return (isOffered(first) || isOffered(second)) && (first.start.isOnlyTime() || second.start.isOnlyTime() || !RANGE_JOIN_ONLY_RE.test(between));
}

/** One of chrono's refiners, that joins no two readings that stay apart (`readApart`); any other refiner as it is. */
function keepingApart(refiner: chrono.Refiner): chrono.Refiner {
	if (!("shouldMergeResults" in refiner)) return refiner;
	const own = refiner as JoiningRefiner;
	return Object.assign(Object.create(own) as JoiningRefiner, {
		shouldMergeResults: (...pair: Parameters<JoiningRefiner["shouldMergeResults"]>) => !readApart(pair[3].text, pair[0], pair[1], pair[2]) && own.shouldMergeResults(...pair),
	});
}

/**
 * chrono's casual English and en-GB readers with `OWN_PARSERS` ahead of chrono's parsers, and the refiners
 * `dateOverTime`, `typedYear`, `titleText` and `titleDay` first, `typedYear` again after chrono's reader of a year right
 * after a date (`10/5 2027`, found by what it reads), `shortYear` and `impliedYear` right before the filter of impossible
 * dates (the one refiner with a `strictMode` field), `closingBracket` near the end and `titleDay` again last, for the
 * dates chrono's joins made. en-GB reads a month name before a two-digit day as that day ("Oct 15", "Feb 29"), as English
 * does: its month-name-first reader is replaced by a copy that does not skip a day that looks like a year (the one parser
 * with a `shouldSkipYearLikeDate` field).
 * chrono's own refiner of `end of` before a period is left out, found by the tag it puts on what it reads (a minified
 * build keeps no names): `OWN_PARSERS` holds the one reader of that pattern, and wins over chrono's parser of `end of
 * month`, which reads the same text.
 * chrono's joins of two readings leave apart what is not one date (`keepingApart`); its date range merge stays as it is
 * otherwise. Clones: chrono's shared instances stay as they are.
 */
function buildChrono(base: chrono.Chrono): chrono.Chrono {
	const reader = base.clone();
	const readBy = (r: chrono.Refiner, text: string): chrono.ParsedResult[] => new chrono.Chrono({ parsers: reader.parsers, refiners: [r] }).parse(text);
	reader.refiners = reader.refiners.filter((r) => !readBy(r, "end of next month").some((found) => found.tags().has("refiner/ENEndOfPeriodRefiner")));
	const yearAfter = reader.refiners.findIndex((r) => readBy(r, "10/5 2027").some((found) => found.start.isCertain("year")));
	if (yearAfter !== -1) reader.refiners.splice(yearAfter + 1, 0, typedYear);
	reader.refiners = reader.refiners.map(keepingApart);
	const filter = reader.refiners.findIndex((r) => Object.hasOwn(r, "strictMode"));
	reader.refiners.splice(filter === -1 ? reader.refiners.length : filter, 0, shortYear, impliedYear);
	reader.refiners.unshift(dateOverTime, typedYear, titleText, titleDay);
	reader.refiners.push(closingBracket, titleDay);
	reader.parsers.unshift(...OWN_PARSERS);
	reader.parsers = reader.parsers.map((p) => (Object.hasOwn(p, "shouldSkipYearLikeDate") ? Object.assign(Object.create(Object.getPrototypeOf(p) as object) as chrono.Parser, p, { shouldSkipYearLikeDate: false }) : p));
	return reader;
}

/** The one date reader per locale, built once at load. */
export const DATE_READERS: Readonly<Record<DateLocale, chrono.Chrono>> = { en: buildChrono(chrono.en.casual), "en-GB": buildChrono(chrono.en.GB) };

export interface DateEnv {
	now: Date;
	zone: string;
	locale: DateLocale;
	/** What "tonight" means, "HH:mm" local time. */
	eveningTime?: string;
	/** The input types a repeat: a date range may be its start and end (`DateCandidate.range`). */
	repeatRange?: boolean;
	/** The text is a task's, no date field's, with no typed repeat (one that is title text is none): the rules for a task alone count. */
	noRepeat?: boolean;
	/** The week start setting: the day before it ends a week (`end of week`); default Monday. */
	weekStart?: WeekStart;
	/** The text is a date field's, a date and nothing else: any date counts, one that is over or with any year included. */
	dateField?: boolean;
}

export interface Resolved {
	value: DateSpec;
	warning?: WallTimeWarning;
}

/** Applies the DST rules to a value. Null for a value that is not a real date or time. */
export function resolveDateSpec(spec: DateSpec): Resolved | null {
	if (!isValidDateSpec(spec)) return null;
	if (spec.kind === "date") return { value: { kind: "date", date: spec.date } };
	try {
		const r = resolveWallTime(spec.local, spec.tz);
		const value: DateSpec = { kind: "datetime", local: r.local, tz: spec.tz };
		return r.warning ? { value, warning: r.warning } : { value };
	} catch {
		return null;
	}
}

function isoDate(dt: DateTime): LocalDate | null {
	const d = dt.toISODate();
	return d !== null && isValidLocalDate(d) ? d : null;
}

/** The reference time in the parse zone; throws for an invalid time or zone. The one reader of it. */
export function zoneNowOf(now: Date, zone: string): DateTime {
	const zoneNow = DateTime.fromJSDate(now, { zone });
	if (!zoneNow.isValid) throw new RangeError(`Invalid reference time or zone ${zone}`);
	return zoneNow;
}

/** Today's date on the parse clock (`zoneNow` is the reference time in the parse zone). The one reader of it. */
export function todayOf(zoneNow: DateTime): LocalDate {
	const today = isoDate(zoneNow);
	if (today === null) throw new RangeError("Invalid reference date");
	return today;
}

/**
 * The one reader of an amount of time typed without `for`: "planned" for a planned duration alone ("Gym 2h": no date
 * at all, and no chip), "other" for any other ("3 days", "at 2h": a weak date), else null.
 */
function bareDuration(text: string): "planned" | "other" | null {
	const m = BARE_DURATION_RE.exec(text.trim());
	if (m === null) return null;
	return m[1] === undefined && m[2] !== undefined ? "planned" : "other";
}

function isWeakText(text: string): boolean {
	const t = text.trim();
	return STOP_LIST.has(t.toLowerCase()) || /^\d+$/u.test(t) || bareDuration(t) !== null || VAGUE_UNIT_RE.test(t);
}

/**
 * Where the word `word` (lower case) directly before `index` starts, over at least one space, or -1: the one lookback
 * for a lead word (leadBefore; tokens.ts for the "on" of "on mondays").
 */
export function wordBefore(s: string, index: number, word: string): number {
	let j = index;
	while (j > 0 && isSpaceChar(s.charAt(j - 1))) j--;
	if (j === index) return -1;
	const start = j - word.length;
	if (start < 0 || s.slice(start, j).toLowerCase() !== word) return -1;
	return wordBoundaryBefore(s, start) ? start : -1;
}

/** The parse clock, read once per input. */
interface Clock {
	env: DateEnv;
	/** The instant chrono gets: its wall time on the computer's clock is the parse zone's (#88). */
	ref: Date;
	/** The wall times of `ref` on the computer's clock and of the reference time in the parse zone, as UTC, for spans. */
	refWall: DateTime;
	zoneNowWall: DateTime;
	today: LocalDate;
	nowLocal: string;
	/** 0 = Sunday, chrono's numbering. */
	todayWeekday: number;
}

/** What every parse call hands the reader: a forward reading, today for `impliedYear`, and the week start for the end of a week. */
const optionOf = (clock: Clock): ReaderOption => ({ forwardDate: true, today: clock.today, weekStart: clock.env.weekStart, dateField: clock.env.dateField === true, noRepeat: clock.env.noRepeat === true });

/** chrono's own tag on a result it counted from the reference instant with a time ("in 1 hour", "30 minutes ago"). */
const RELATIVE_TIME_TAG = "result/relativeDateAndTime";

/** A wall time as UTC, so spans between wall times are plain arithmetic and no zone moves a reading. */
const wallOf = (dt: DateTime): DateTime => DateTime.utc(dt.year, dt.month, dt.day, dt.hour, dt.minute);

/** The date, hour and minute of chrono's components, as a wall time (`wallOf`). Invalid for an impossible date. */
function componentsIn(c: chrono.ParsedComponents, zone: "utc"): DateTime {
	return DateTime.fromObject({ year: c.get("year") ?? 0, month: c.get("month") ?? 0, day: c.get("day") ?? 0, hour: c.get("hour") ?? 0, minute: c.get("minute") ?? 0 }, { zone });
}

/** Whether a reading's hour is the half of the day it says: am or pm, a day-part word, or a leading zero ("09:30"). */
const meridiemKnownOf = (r: chrono.ParsedResult): boolean => r.start.isCertain("meridiem") || DATE_DAY_PART_RE.test(r.text) || LEADING_ZERO_TIME_RE.test(r.text);

/**
 * One chrono result as a value: its date (on the parse clock) and what Quick Add makes of it. Null when unusable.
 * `fixed`: the day to use instead of chrono's, a certain one (a range's end moved past its start).
 */
function readResult(r: chrono.ParsedResult, clock: Clock, fixed?: LocalDate): { date: LocalDate; dayCertain: boolean; hourCertain: boolean; outcome: DateOutcome } | null {
	const { env, today, nowLocal, todayWeekday } = clock;
	const start = r.start;
	const dayKnown = fixed !== undefined || (start.isCertain("day") && !FRACTION_OF_QUARTER_RE.test(r.text));
	const dayCertain = dayKnown || start.isCertain("weekday");
	const hourCertain = start.isCertain("hour");
	// The wall time chrono read, as UTC: its fields are the date, hour and minute, whatever the zone.
	let wall = componentsIn(start, "utc");
	if (hourCertain && fixed === undefined && start.tags().has(RELATIVE_TIME_TAG)) {
		// "in 1 hour": chrono counted it on the computer's wall clock from `clock.ref`, whose wall time there stands for the
		// task's clock. When the computer has no such wall time (a DST gap), the clock it counted from is an hour on, so
		// the reading is too: the wall-clock span it counted is taken from the task's own clock instead (#88).
		wall = clock.zoneNowWall.plus(wall.toMillis() - clock.refWall.toMillis());
	}
	let date = fixed ?? (wall.isValid ? isoDate(wall) : null);
	if (date === null) return null;
	const hour = wall.isValid ? wall.hour : 0;
	const minute = wall.isValid ? wall.minute : 0;
	const weekday = start.get("weekday");

	// chrono's forwardDate puts "last friday" in the future; take the most recent past one.
	let looksBack = false;
	if (PAST_WORD_RE.test(r.text) && start.isCertain("weekday") && !dayKnown && weekday !== null) {
		date = addDays(today, -(((todayWeekday - weekday + 7) % 7) || 7));
		looksBack = true;
	}

	const mkTime = (d: LocalDate, h: number): DateSpec => ({
		kind: "datetime",
		local: `${d}T${pad2(h)}:${pad2(minute)}`,
		tz: env.zone,
	});
	// "tonight" without a time of its own is today at the evening setting.
	const tonight = !hourCertain && TONIGHT_RE.test(r.text);
	const mkValue = (d: LocalDate): DateSpec =>
		hourCertain
			? mkTime(d, hour)
			: tonight
				? { kind: "datetime", local: `${d}T${env.eveningTime ?? DEFAULT_EVENING_TIME}`, tz: env.zone }
				: { kind: "date", date: d };

	let outcome: DateOutcome | null = null;
	// "at 5": an hour with no half of the day is 05:00 or 17:00 (hour 12 lists noon before midnight, the preselected 12:00).
	const halves = hourCertain && hour >= 1 && hour <= 12 && !meridiemKnownOf(r) ? (hour === 12 ? [12, 0] : [hour, hour + 12]) : null;
	const hourLabel = (h: number): string => `${pad2(h)}:${pad2(minute)}`;
	const lowConfidence = r.end != null || isWeakText(r.text) || (!dayCertain && !hourCertain) || looksBack;
	// A weekday typed with a day number (`Friday 15th`, OWN_PARSERS): its day and weekday are certain, its month is not.
	const typedWeekday = fixed === undefined && weekday !== null && start.isCertain("weekday") && start.isCertain("day") && !start.isCertain("month") ? weekday : null;
	if (lowConfidence) {
		const res = resolveDateSpec(mkValue(date));
		if (!res) return null;
		outcome = res.warning
			? { status: "suggestion", date: res.value, warning: res.warning }
			: { status: "suggestion", date: res.value };
	} else if (typedWeekday !== null && typedWeekday !== chronoWeekday(date)) {
		// The day is another weekday: the user chooses that day or the nearest such weekday (at most 3 days away; when that
		// is before today, the one after it), and an hour with no half of the day stays a choice on each.
		const closest = addDays(date, ((typedWeekday - chronoWeekday(date) + 10) % 7) - 3);
		const nearest = closest < today ? addDays(closest, 7) : closest;
		const alternatives: { label: string; value: DateSpec }[] = [];
		for (const d of [date, nearest]) {
			const day = `${WEEKDAY_SHORT[weekdayOf(d)]}, ${monthDayText(d)}`;
			for (const h of halves ?? [null]) {
				const res = resolveDateSpec(h === null ? mkValue(d) : mkTime(d, h));
				if (!res) return null;
				alternatives.push({ label: h === null ? day : `${day}, ${hourLabel(h)}`, value: res.value });
			}
		}
		outcome = { status: "choice", alternatives, notice: `The ${ordinal(Number(date.slice(8, 10)))} is a ${WEEKDAY_LONG[weekdayOf(date)]}` };
	} else if (halves !== null) {
		// Without a certain day, each alternative is the next such time.
		const alt = (h: number): { label: string; value: DateSpec } => {
			let d = date;
			if (!dayCertain) {
				d = today;
				if (`${d}T${hourLabel(h)}` <= nowLocal) d = addDays(today, 1);
			}
			return { label: hourLabel(h), value: mkTime(d, h) };
		};
		outcome = { status: "choice", alternatives: halves.map(alt) };
	} else if (
		!hourCertain &&
		start.isCertain("weekday") &&
		!dayKnown &&
		!SHIFT_WORD_RE.test(r.text) &&
		weekday === todayWeekday
	) {
		// A weekday said on that weekday. chrono answers today or next week depending on the time of
		// day (it implies noon), so the answer is never trusted: the user chooses.
		outcome = {
			status: "choice",
			alternatives: [
				{ label: "Today", value: { kind: "date", date: today } },
				{ label: "Next week", value: { kind: "date", date: addDays(today, 7) } },
			],
		};
	} else {
		const res = resolveDateSpec(mkValue(date));
		if (!res) return null;
		outcome = res.warning
			? { status: "applied", date: res.value, warning: res.warning }
			: { status: "applied", date: res.value };
	}
	return { date, dayCertain, hourCertain, outcome };
}

/** A year that was typed, not assumed by chrono or chosen by `impliedYear`. */
const hasTypedYear = (c: chrono.ParsedComponents): boolean => c.isCertain("year");
const dayCertainOf = (c: chrono.ParsedComponents): boolean => c.isCertain("day") || c.isCertain("weekday");
/** A weekday with no day of the month (`Friday`, `next friday`). */
const weekdayOnly = (c: chrono.ParsedComponents): boolean => c.isCertain("weekday") && !c.isCertain("day");
/** The weekday of a reading of one. */
const weekdayIn = (r: chrono.ParsedResult): Weekday => WEEKDAYS[((r.start.get("weekday") ?? 0) + 6) % 7]!;
/** A weekday alone, with no word that says its week (`next Friday`, `this Friday`). */
const isBareWeekday = (r: chrono.ParsedResult): boolean => weekdayOnly(r.start) && !SHIFT_WORD_RE.test(r.text) && !THIS_WORD_RE.test(r.text);
/** Beside a repeat, a weekday after the end of next week and a comma stays a date of its own: that end is as any longer one. */
const kindIn = (of: PeriodKind, env: DateEnv): PeriodKind => (of === "next week" && env.noRepeat !== true ? "longer" : of);

/**
 * How a date typed as `text` moves past a start it falls before, as a repeat's end: a bare weekday by weeks (`until
 * friday`; one with `this`, `next`, `last` … names its week and keeps its reading), a month and day with no typed year
 * by years (`until Oct 1`); null when it keeps its reading.
 */
function rollKindOf(c: chrono.ParsedComponents, text: string): RollKind | null {
	if (hasTypedYear(c)) return null;
	if (weekdayOnly(c)) return SHIFT_WORD_RE.test(text) || THIS_WORD_RE.test(text) ? null : "week";
	return c.isCertain("month") && c.isCertain("day") ? "year" : null;
}

/** A lead word chrono itself put in a date's text (en-GB: "on 1 Dec", "from 12 Oct"). */
const OWN_LEAD_RE = /^(?:on|from)\s+/iu;

/**
 * The lead word before a date (`leadBefore`). chrono's own word stays part of the date (en-GB reads "on 1 Dec" with its
 * "on"): the lead words are looked for before the date itself, and the lead found where the date starts is that word.
 */
function leadOf(masked: string, r: chrono.ParsedResult): LeadFound | null {
	const own = OWN_LEAD_RE.exec(r.text);
	return leadBefore(masked, r.index + (own === null ? 0 : own[0].length));
}

/** The words chrono's range merge joins two dates with, each a possible split point. */
const RANGE_JOIN_RE = new RegExp(RANGE_JOIN_PATTERN, "giu");

const TIME_COMPONENTS: ReadonlySet<Component> = new Set(["hour", "minute", "second", "millisecond", "meridiem"]);

/** A copy of a reading with its own fields replaced; chrono's objects stay as they are. */
const readingWith = <T extends object>(base: T, fields: Partial<T>): T => Object.assign(Object.create(base) as T, fields);

/** A reading whose time components are `certain` and `get`'s, the rest its own. */
function withTime(r: chrono.ParsedResult, certain: (k: Component) => boolean, get: (k: Component) => number | null): chrono.ParsedResult {
	const own = r.start;
	const start = readingWith(own, {
		isCertain: (k: Component) => (TIME_COMPONENTS.has(k) ? certain(k) : own.isCertain(k)),
		get: (k: Component) => (TIME_COMPONENTS.has(k) ? get(k) : own.get(k)),
	});
	return readingWith(r, { start });
}

/** A weekday's reading with the day of `date`, another weekday: a choice of the two (`readResult`). */
function weekdayOn(r: chrono.ParsedResult, date: LocalDate): chrono.ParsedResult {
	const own = r.start;
	const on: Partial<Record<Component, number>> = { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) };
	return readingWith(r, { start: readingWith(own, { isCertain: (k: Component) => k === "day" || own.isCertain(k), get: (k: Component) => on[k] ?? own.get(k) }) });
}

/** A range's start with the time typed after its end (`Oct 20 to Oct 25 at 9am`), and the end with no time. */
function timeToStart(first: chrono.ParsedResult, to: chrono.ParsedResult): [chrono.ParsedResult, chrono.ParsedResult] {
	const meridiem = meridiemKnownOf(to);
	return [
		withTime(first, (k) => (k === "meridiem" ? meridiem : to.start.isCertain(k)), (k) => to.start.get(k)),
		withTime(to, () => false, () => null),
	];
}

/** `text` read alone, when it is one whole date that names a day and is no range; else null. */
function wholeDate(text: string, parser: chrono.Chrono, clock: Clock): chrono.ParsedResult | null {
	const found = parser.parse(text, clock.ref, optionOf(clock));
	const one = found.length === 1 ? found[0] : undefined;
	return one !== undefined && one.index === 0 && one.text.trimEnd() === text && one.end == null && dayCertainOf(one.start) ? one : null;
}

interface RangeSplit {
	start: { text: string; outcome: DateOutcome };
	joinAt: number;
	end: { at: number; text: string; outcome: DateOutcome };
	/** A start that is a choice: the end for each of its alternatives (`end.outcome` is the first's). */
	endByChoice?: DateOutcome[];
}

/**
 * chrono's merged range (`Oct 12 to Dec 1`) as two dates, each read again on its own, so the start keeps its own year
 * (the merge copies the end's onto it). An end with no typed year before the start moves forward as the merge moves it,
 * to the first such date on or after the start (`rollEnd`: a bare weekday by weeks, a month and day by years). A start
 * that is a choice (`Wednesday` said on a Wednesday) gets an end for each of its alternatives. Null unless both sides
 * name a day and the text splits at a join word into two whole dates; two bare weekdays (`Mon-Fri`: days of the week)
 * only with a start word (`startWord`: `starting`, `beginning`).
 * For a task (`task`: no typed repeat; the end is a deadline) two bare weekdays pair unless a dash joins them, a month
 * written once (`Oct 20-25`) gives the end its month, a start with a time of its own is no split, a time after the end
 * is the start's (`Oct 20 to Oct 25 at 9am`), and only a weekday end moves: a month and day end with no typed year is
 * in the start's year, the next one only for an earlier month (`Dec 28 to Jan 3`), and one before the start or on no
 * date in that year (`Oct 30 to Oct 2`, `Feb 28-29` in 2027) is never guessed (null), nor is an end before any of a
 * choice start's alternatives.
 */
function splitRange(r: chrono.ParsedResult, parser: chrono.Chrono, clock: Clock, startWord: boolean, task: boolean): RangeSplit | null {
	if (r.end == null || !dayCertainOf(r.start) || !dayCertainOf(r.end)) return null;
	const whole = (text: string): chrono.ParsedResult | null => wholeDate(text, parser, clock);
	const text = r.text.trimEnd();
	for (const m of text.matchAll(RANGE_JOIN_RE)) {
		const left = text.slice(0, m.index);
		const at = m.index + m[0].length;
		const right = text.slice(at);
		if (left === "" || right === "") continue;
		const dash = /^[-–]$/u.test(m[0].trim());
		const first = whole(left);
		let to = first === null ? null : whole(right);
		const dashDay = task && to === null && first?.start.isCertain("month") === true && dash && m[0].length === 1 && BARE_NUMBER_RE.test(right);
		if (dashDay) {
			// The day after the dash, in the start's month, as chrono's range read it; its text is the range's, as a bare
			// number alone is a weak date.
			to = readingWith(r, { index: r.index + at, start: r.end, end: undefined });
		}
		if (first === null || to === null) continue;
		if ((task ? dash : !startWord) && weekdayOnly(first.start) && weekdayOnly(to.start)) return null;
		// A task's range from a date and time (`Oct 8 3pm - Oct 9 4pm`) stays one suggestion.
		if (task && first.start.isCertain("hour")) return null;
		const [startRead, endRead] = task && to.start.isCertain("hour") ? timeToStart(first, to) : [first, to];
		const start = readResult(startRead, clock);
		const end = readResult(endRead, clock);
		if (start === null || end === null) return null;
		const rolls = rollKindOf(to.start, to.text);
		// A task's month and day end, as typed against the start (`placed`).
		const monthDay = task && (rolls === "year" || dashDay);
		const by = task && rolls === "year" ? null : rolls;
		const placed = (from: LocalDate): LocalDate | null => {
			const md = end.date.slice(5);
			const date = `${String(Number(from.slice(0, 4)) + (md.slice(0, 2) < from.slice(5, 7) ? 1 : 0)).padStart(4, "0")}-${md}`;
			return isValidLocalDate(date) && date >= from ? date : null;
		};
		// A start with its own year: a month and day end counts from the start, not from today.
		const fromStart = by === "year" && hasTypedYear(first.start);
		// The end for one start date (`end.outcome` itself when it stays); null when it cannot move.
		const endFrom = (from: LocalDate): DateOutcome | null => {
			if (by === null && !monthDay) return task && end.date < from ? null : end.outcome;
			// A task's month and day end (`monthDay`) is the one end with no roll kind left.
			const moved = by === null ? placed(from) : fromStart ? monthDayOnOrAfter(end.date.slice(5), from) : rollEnd(end.date, from, by);
			if (moved === null) return null;
			// The moved end is that day: a weekday is never the "today or next week" choice of a weekday said today. An end
			// more than a year past the start (`Feb 20 to Feb 29` said in 2027) is a suggestion, not applied.
			const outcome = moved === end.date ? end.outcome : (readResult(endRead, clock, moved)?.outcome ?? null);
			if (outcome === null || outcome.status !== "applied" || !rollsPastYear(from, moved)) return outcome;
			return asSuggestion(outcome);
		};
		const o = start.outcome;
		const froms = o.status === "choice" ? o.alternatives.map((a) => dateSpecDate(a.value, clock.env.zone)) : [start.date];
		const ends: DateOutcome[] = [];
		for (const from of froms) {
			// A repeat's month and day end moves a year for a later choice only when it moved for the first; otherwise it
			// keeps its reading, as with a start edited by hand (an end before the start is invalid). A task's end is
			// checked against every alternative.
			const e = task || ends.length === 0 || by === "week" || ends[0] !== end.outcome ? endFrom(from) : end.outcome;
			if (e === null) return null;
			ends.push(e);
		}
		return {
			start: { text: left, outcome: o },
			joinAt: m.index + (m[0].length - m[0].trimStart().length),
			end: { at, text: right, outcome: ends[0]! },
			...(o.status === "choice" ? { endByChoice: ends } : {}),
		};
	}
	return null;
}

/**
 * The start of a range with a side that is only a time (`Friday until midnight`), as that start reads typed alone. chrono
 * dates that time today, then moves a later weekday start back a week (or swaps the two) to keep the range in order, and can
 * read a day of the month as an hour (`Dec 1 until 5pm`). So is the start of a range that is no real date: chrono's range
 * gives a start with no month of its own the end's (`end of October to Nov 5`: November 31). Null when the range is
 * neither, the start alone is not one whole date ending at the join word, or it reads the same day as chrono's start.
 */
function startAlone(r: chrono.ParsedResult, masked: string, parser: chrono.Chrono, clock: Clock): chrono.ParsedResult | null {
	if (r.end == null || (dayCertainOf(r.start) && dayCertainOf(r.end) && componentsIn(r.start, "utc").isValid)) return null;
	const join = new RegExp(RANGE_JOIN_PATTERN, "iu").exec(r.text);
	if (join === null || join.index === 0) return null;
	const before = masked.slice(0, r.index + join.index);
	const last = parser.parse(before, clock.ref, optionOf(clock)).at(-1);
	if (last === undefined || last.end != null || !dayCertainOf(last.start) || last.index > r.index) return null;
	if (last.index + last.text.trimEnd().length !== before.trimEnd().length) return null;
	const chronoDay = componentsIn(r.start, "utc");
	const aloneDay = componentsIn(last.start, "utc");
	return chronoDay.isValid && aloneDay.isValid && isoDate(chronoDay) === isoDate(aloneDay) ? null : last;
}

/**
 * Whether the date `r` is the one the end of a period that stops at `end` gives way to: a date with its day right after
 * it, over spaces (`EOD Friday`, `end of month Oct 20`), and never another end of a period. The end of a day or of this
 * week (`of`) also takes one with `on` before it (`end of day on Friday`). The end of a day takes one after a comma, and
 * the end of this week a weekday after a comma or a dash, and that of next week a bare weekday after a comma, when the
 * phrase ends after the date (`EOD, Friday`, `end of week - Friday`) or when nothing after it matters (`anywhere`: the date
 * of the day the end names, `end of Friday, October 16 to Anna`; a weekday after a deadline word and the end of the week,
 * `by end of week, Friday to Anna`).
 */
function takesPeriodEnd(masked: string, end: number, r: chrono.ParsedResult, of: PeriodKind, anywhere = false): boolean {
	const between = masked.slice(end, r.index);
	const long = of === "next week" || of === "longer";
	const day = of === "day" || of === "named day" ? /^,\s*(?:on\s+)?$/iu : null;
	const mark = of === "week" && weekdayOnly(r.start) ? /^(?:,|\s*[-–])\s*(?:on\s+)?$/iu : of === "next week" && isBareWeekday(r) ? /^,\s*$/u : day;
	const marked = mark?.test(between) === true && (anywhere || endsPhrase(masked.slice(r.index + r.text.length)));
	const spaces = long ? /^\s+$/u.test(between) : /^\s+(?:on\s+)?$/iu.test(between);
	const own = OWN_LEAD_RE.exec(r.text);
	return (marked || spaces) && dayCertainOf(r.start) && !isTitleDay(r) && periodEndOf(r.text) === null && (own === null || (!long && /^on\s/iu.test(own[0])));
}

/** Whether the end of a period is this or next week's after a deadline word (`by end of week`), in a task with no repeat. */
const isWeekDeadline = (of: PeriodKind, lead: Pick<LeadFound, "kind"> | null, env: DateEnv): boolean => env.noRepeat === true && (of === "week" || of === "next week") && lead?.kind === "deadline";

/**
 * Whether the time of `r` is the next date's: `r` is the end of a day or of this week with a time beside it (`5pm EOD`,
 * `end of day 5pm`), right before the day it gives way to (`takesPeriodEnd`), which has no time of its own.
 */
function timeIsNexts(masked: string, r: chrono.ParsedResult, next: chrono.ParsedResult, env: DateEnv): boolean {
	const ended = r.end == null && r.start.isCertain("hour") && !isOffered(r) ? periodEndOf(r.text) : null;
	if (ended === null) return false;
	const of = kindIn(ended.of, env);
	return of !== "longer" && (of !== "next week" || isBareWeekday(next)) && next.end == null && !next.start.isCertain("hour") && takesPeriodEnd(masked, r.index + r.text.trimEnd().length, next, of, isWeekDeadline(of, leadOf(masked, r), env));
}

/** `sat` or `sun` alone, also everyday words: beside the end of a day they are the weekday only where the phrase ends. */
const isWeekendWord = (text: string): boolean => STOP_LIST.has(text.toLowerCase()) && weekdayWord(text) !== undefined;

/**
 * Whether a weekday beside the end of this week, on `end`, is no longer in what is left of the week (`today` to `end`):
 * the user is then asked which of the two days is meant, unless a word says which week it is (`next Friday end of week`).
 */
const isPastWeek = (day: chrono.ParsedResult, end: LocalDate, today: LocalDate): boolean =>
	!SHIFT_WORD_RE.test(day.text) && weekdayOnOrAfter(weekdayIn(day), today) > end;

/**
 * The one rule for a day right before the end of a day with no name (`Friday EOD`, `tomorrow, end of the day`, `on Oct 20
 * EOD`, `Friday by EOD`), and for a weekday right before the end of this week (`Friday end of week`): the day says which
 * day of the period is meant, and the two are one date on that day. Gives the day as it reads alone and where the text
 * of the two starts; null when they are not such a pair, and stay as chrono read them.
 * - The day is certain, with no time, not counted from today (`next week`, `in 3 days`) and not one that has passed
 *   (`last Friday`), after nothing, a deadline word, an end word or `on`; the end of a day may have its deadline word.
 * - A weekday before the end of this week is in what is left of the week (`isPastWeek`).
 * - Between the two are spaces, or a comma when the phrase ends after the end (`Friday, EOD report` are two parts).
 */
function dayBeforeEnd(text: string, day: chrono.ParsedResult, end: chrono.ParsedResult, today: LocalDate): { day: chrono.ParsedResult; start: number } | null {
	const ended = periodEndOf(end.text);
	if (ended === null || !(ended.of === "day" || (ended.of === "week" && weekdayOnly(day.start))) || end.start.tags().has(OFFERED_TAG)) return null;
	if (end.end != null || day.end != null || !dayCertainOf(day.start) || day.start.isCertain("hour") || periodEndOf(day.text) !== null) return null;
	if (day.start.tags().has(RELATIVE_DATE_TAG) || day.start.tags().has(OFFERED_TAG)) return null;
	// chrono's weekday can hold an opening bracket and the commas around it: they are not the day's.
	const skip = /[)）]/u.test(day.text) ? 0 : /^[\s,(（]*/u.exec(day.text)![0].length;
	let stop = day.text.length;
	while (stop > skip && (day.text.charAt(stop - 1) === "," || isSpaceChar(day.text.charAt(stop - 1)))) stop--;
	const alone = readingWith(day, { index: day.index + skip, text: day.text.slice(skip, stop) });
	if (PAST_WORD_RE.test(alone.text)) return null;
	if (ended.of === "week" && isPastWeek(alone, isoDate(componentsIn(end.start, "utc")) ?? "", today)) return null;
	const lead = leadOf(text, alone);
	if (lead !== null && lead.kind !== "deadline" && lead.kind !== "end" && lead.words !== "on") return null;
	const endLead = ended.of === "day" ? leadBefore(text, end.index) : null;
	const between = text.slice(day.index + stop, endLead?.kind === "deadline" ? endLead.start : end.index);
	const ends = endsPhrase(text.slice(end.index + ended.length));
	if (!(/^\s+$/u.test(between) && (ends || !isWeekendWord(alone.text))) && !(/^,\s*$/u.test(between) && ends)) return null;
	return { day: alone, start: lead?.words === "on" ? Math.min(lead.start, alone.index) : alone.index };
}

/** chrono's join of a weekday with the end of a period (`WEEKDAY_BEFORE_END_RE`) as the two again, each read alone; null for any other reading. */
function weekdayAndEnd(r: chrono.ParsedResult, parser: chrono.Chrono, clock: Clock): { day: chrono.ParsedResult; end: chrono.ParsedResult } | null {
	const m = r.end == null && r.start.isCertain("weekday") ? WEEKDAY_BEFORE_END_RE.exec(r.text.trimEnd()) : null;
	if (m === null) return null;
	const day = wholeDate(m[1]!, parser, clock);
	const end = wholeDate(m[3]!, parser, clock);
	if (day === null || end === null || !weekdayOnly(day.start)) return null;
	const stop = r.index + m[0].length;
	return { day: readingWith(day, { index: stop - m[1]!.length - m[2]!.length - m[3]!.length }), end: readingWith(end, { index: stop - m[3]!.length }) };
}

/** A number of four digits after a date, before more text: no year (`typedYear`), so title text. */
const NUMBER_AFTER_DATE_RE = /^,?\s+(\d{4}),?\s/u;

/**
 * A month and day with no year, a number that is title text and `next`, right after it: a time (`Oct 31 1200 at 5pm`), which is then
 * the date's, or the end of a day (`Oct 31 1200 EOD`), which `dayBeforeEnd` joins. Gives the reading over the number, with
 * the time, if any, and where the number is; null when the three are not such a phrase.
 */
function overNumber(masked: string, day: chrono.ParsedResult, next: chrono.ParsedResult, today: LocalDate): { reading: chrono.ParsedResult; timed: boolean; number: Span } | null {
	if (day.end != null || !day.start.isCertain("month") || !day.start.isCertain("day") || hasTypedYear(day.start) || day.start.isCertain("hour")) return null;
	const stop = day.index + day.text.trimEnd().length;
	const m = NUMBER_AFTER_DATE_RE.exec(masked.slice(stop));
	if (m === null) return null;
	const start = stop + m[0].indexOf(m[1]!);
	const number = { start, end: start + 4 };
	const reading = readingWith(day, { text: masked.slice(day.index, number.end) });
	if (dayBeforeEnd(masked, reading, next, today) !== null) return { reading, timed: false, number };
	if (!timeOnly(next) || !meridiemKnownOf(next) || !/^,?\s+(?:at\s+)?$/iu.test(masked.slice(number.end, next.index))) return null;
	const text = masked.slice(day.index, next.index + next.text.trimEnd().length);
	return { reading: readingWith(timeToStart(day, next)[0], { text }), timed: true, number };
}

/**
 * The readings with each day right before the end of a day or a week (`dayBeforeEnd`) as one date over both, with the
 * time after the end, if any (`Friday EOD 5pm`). The pair is two readings in a row, or chrono's join of a weekday with
 * the end, which reads the end's day with that weekday and so asks which one is meant. `days` holds the day of a joined
 * weekday typed on that weekday: today. A date right after the end takes the end instead (`takesPeriodEnd`: `Monday,
 * EOD Friday`), with the time beside the end (`timeIsNexts`: `5pm EOD Friday`), and the day stays a date of its own.
 * `numbers` holds the title text inside a reading (`overNumber`).
 */
function joinDayEnds(results: readonly chrono.ParsedResult[], masked: string, parser: chrono.Chrono, clock: Clock): { readings: chrono.ParsedResult[]; days: Map<chrono.ParsedResult, LocalDate>; numbers: Span[] } {
	const readings: chrono.ParsedResult[] = [];
	const numbers: Span[] = [];
	const days = new Map<chrono.ParsedResult, LocalDate>();
	const setDay = (joined: chrono.ParsedResult, day: chrono.ParsedResult): void => {
		const alone = readResult(day, clock)?.outcome;
		if (alone?.status === "choice" && alone.notice === undefined) days.set(joined, clock.today);
	};
	const rest = [...results];
	for (let i = 0; i < rest.length; i++) {
		const after = rest[i + 1];
		const over = after === undefined || clock.env.noRepeat !== true ? null : overNumber(masked, rest[i]!, after, clock.today);
		if (over !== null) numbers.push(over.number);
		if (over?.timed === true) {
			readings.push(over.reading);
			i++;
			continue;
		}
		const r = over?.reading ?? rest[i]!;
		if (after !== undefined && timeIsNexts(masked, r, after, clock.env)) {
			const [timed, bare] = timeToStart(after, r);
			setDay(timed, after);
			// The `at` of `at noon EOD Friday` is the time's, which the end no longer has.
			const lead = leadBefore(masked, bare.index);
			readings.push(lead?.kind === "time" ? readingWith(bare, { index: lead.start, text: masked.slice(lead.start, bare.index + bare.text.length) }) : bare);
			rest[i + 1] = timed;
			continue;
		}
		const merged = weekdayAndEnd(r, parser, clock);
		const day = merged?.day ?? r;
		const end = merged?.end ?? after;
		const ended = end === undefined ? null : periodEndOf(end.text);
		const next = merged === null ? rest[i + 2] : after;
		const taken = end !== undefined && ended !== null && next !== undefined && takesPeriodEnd(masked, end.index + ended.length, next, "longer");
		const pair = end === undefined || taken ? null : dayBeforeEnd(masked, day, end, clock.today);
		if (end === undefined || pair === null) {
			if (taken && merged !== null) readings.push(day, end);
			else readings.push(r);
			continue;
		}
		if (merged === null) i++;
		const joined = readingWith(pair.day, {
			index: pair.start,
			text: masked.slice(pair.start, end.index + end.text.trimEnd().length),
			start: (end.start.isCertain("hour") ? timeToStart(pair.day, end)[0] : pair.day).start,
		});
		setDay(joined, pair.day);
		readings.push(joined);
	}
	return { readings, days, numbers };
}

/** The `at` right before `EOD`, with nothing after it. */
const AT_EOD_RE = /^at\s+(?=eod$)/iu;

/**
 * `at EOD` as `EOD`, its `at` being the title's (`Look at EOD report`), unless the phrase ends after it (`endsPhrase`) or
 * with one last number.
 */
function withoutTitleAt(masked: string, c: DateCandidate): DateCandidate {
	const m = c.span.start === c.textStart ? AT_EOD_RE.exec(masked.slice(c.textStart, c.span.end)) : null;
	const after = masked.slice(c.span.end);
	if (m === null || endsPhrase(after) || numberEnds(after)) return c;
	const start = c.textStart + m[0].length;
	return { ...c, span: { start, end: c.span.end }, textStart: start };
}

export function findDates(masked: string, env: DateEnv): DateCandidate[] {
	const zoneNow = zoneNowOf(env.now, env.zone);
	const parser = DATE_READERS[env.locale];
	// chrono reckons in the computer's zone, so it gets an instant whose wall time there is the parse zone's: every
	// relative word, weekday and month and day then counts from the task's own clock, whatever the computer's zone (#88).
	const ref = zoneNow.setZone("system", { keepLocalTime: true }).toJSDate();
	const clock: Clock = { env, ref, refWall: wallOf(DateTime.fromJSDate(ref)), zoneNowWall: wallOf(zoneNow), today: todayOf(zoneNow), nowLocal: wallTimeOf(zoneNow), todayWeekday: zoneNow.weekday % 7 };
	const { readings, days, numbers } = joinDayEnds(parser.parse(masked, ref, optionOf(clock)), masked, parser, clock);

	const out: DateCandidate[] = [];
	for (const r of readings) {
		// A span that reaches into a mask, one introduced by "for" ("for 2 days" is not a date), or a duration without
		// `for` ("Gym 2h").
		if (r.text.includes(MASK_CHAR) || /^for\s/iu.test(r.text) || bareDuration(r.text) === "planned") continue;
		// A range with a side that is only a time: its start as typed alone, still only a suggestion (a choice keeps chrono's reading).
		const alone = startAlone(r, masked, parser, clock);
		const aloneRead = alone === null ? null : readResult(alone, clock);
		const fromAlone = alone !== null && !alone.text.includes(MASK_CHAR) && aloneRead !== null && aloneRead.outcome.status !== "choice" ? { head: alone, read: aloneRead } : null;
		const read = fromAlone?.read ?? readResult(r, clock, days.get(r));
		if (read === null) continue;
		const { dayCertain, hourCertain } = read;
		// Where the date's own text starts: the start read alone can begin before chrono's range (`Dec 1 until 5pm`).
		const head = fromAlone?.head ?? r;
		// A date that is title text where it stands (`isOffered`), or that comes right after the words in front of a
		// period, a part of a phrase that is not read: only offered, never split.
		const offered = isOffered(r) || BEFORE_PERIOD_RE.test(masked.slice(0, head.index));
		const titled = isTitleDay(r);
		let outcome = fromAlone === null && !offered && !titled ? read.outcome : asOffer(read.outcome);

		// The span: chrono's text, widened over a directly preceding lead word (LEADS). A time joins only a date whose hour
		// is certain; an end must be a date: an end word before a time alone (`until 5pm`) widens the span only next to a
		// repeat (repeatOnly), where the parser offers the two as a suggestion; without one the time is read on its own.
		let spanStart = head.index;
		let kind: DateCandidate["kind"] = "scheduled";
		let repeatOnly = false;
		const found = leadOf(masked, head);
		const lead = found !== null && (found.kind === "time" ? hourCertain : found.kind === "end" ? dayCertain : true) ? found : null;
		const timeEnd = lead === null && found?.kind === "end";
		const widened = lead ?? (timeEnd ? found : null);
		// The end of a period joined to the day or the time before it makes the date a deadline, not a date counted from it
		// (`2 days before end of month`) and not a range's.
		const joinedEnd = r.end == null && JOINED_END_RE.test(r.text) && !r.start.tags().has(RELATIVE_DATE_TAG);
		const ownDeadline = joinedEnd || OWN_DEADLINE_RE.test(head.text);
		// The end of a period right before a date with its day (`EOD Friday`, `end of month Oct 20`; `takesPeriodEnd`):
		// that date is the deadline, one date over both (with the period's own lead word, `by end of week Friday`).
		const prev = out.at(-1);
		const ended = prev === undefined || prev.range !== undefined ? null : periodEndOf(masked.slice(prev.textStart, prev.span.end));
		const of = ended === null ? null : kindIn(ended.of, env);
		const anywhere = ended?.weekday === weekdayOf(read.date) || (of !== null && isWeekDeadline(of, prev!.lead, env));
		const period = prev !== undefined && of !== null && prev.time === undefined && dayCertain && takesPeriodEnd(masked, prev.span.end, head, of, anywhere) ? prev : null;
		if (period !== null) {
			// `EOD sat`: the weekday, not a word, as in `sat EOD`.
			if (isWeekendWord(head.text) && ended!.of === "day" && endsPhrase(masked.slice(head.index + head.text.length))) outcome = readResult(readingWith(head, { text: masked.slice(period.textStart, head.index + head.text.length) }), clock, days.get(r))?.outcome ?? outcome;
			// `end of week Tuesday` typed on a Wednesday: a choice, as `Tuesday end of week` is.
			const last = env.noRepeat === true && ended!.of === "week" && weekdayOnly(head.start) && period.outcome.status !== "choice" ? dateSpecDate(period.outcome.date, env.zone) : null;
			if (last !== null && isPastWeek(head, last, clock.today)) outcome = readResult(weekdayOn(head, last), clock)?.outcome ?? outcome;
			// `end of next week, Friday`: that day of next week, as `end of next week Friday` is.
			if (of === "next week" && isBareWeekday(head)) outcome = readResult(head, clock, nextWeekDay(weekdayIn(head), clock.today))?.outcome ?? outcome;
			out.pop();
			spanStart = period.span.start;
			kind = "deadline";
		} else if (widened !== null) {
			spanStart = Math.min(widened.start, head.index);
			repeatOnly = timeEnd || (widened.repeatOnly && widened.start < head.index);
			// `at` and a date's own `on` keep a deadline by its own text one (`at 5pm end of month`, `on Friday EOD`).
			if (lead?.kind === "end") kind = "end";
			else if (lead?.kind === "deadline" || (ownDeadline && (lead?.kind === "time" || lead?.start === head.index))) kind = "deadline";
		} else if (ownDeadline) {
			kind = "deadline";
		}
		// chrono's text can end in spaces ("April 15, " before "for 3 times"); the span stops at the date.
		const rolls = rollKindOf(r.start, r.text);
		const number = numbers.find((n) => n.start > head.index && n.end < r.index + r.text.length);
		const candidate: DateCandidate = {
			kind,
			span: { start: spanStart, end: r.index + r.text.trimEnd().length },
			textStart: head.index,
			repeatOnly,
			lead: period !== null ? period.lead : widened === null ? null : { words: widened.words, kind: widened.kind },
			...(ownDeadline ? { ownDeadline: true as const } : {}),
			...(joinedEnd && kind === "deadline" && lead?.kind !== "deadline" && !OWN_DEADLINE_RE.test(head.text) ? { startsRepeat: true as const } : {}),
			rolls,
			...(number === undefined ? {} : { number }),
			outcome,
			...(hourCertain ? { time: timeOnly(r) ? ("alone" as const) : ("dated" as const) } : {}),
		};

		// Under a typed repeat, a range led by a start word (`starting`, `from` …) or by none may be the repeat's start
		// and end; the parser decides by where the repeat is. Without one, a range led by none, `from`, or a word read as
		// a bare date is (`scheduled for`) is the task's schedule and deadline. A range whose start is read alone stays one
		// suggestion.
		const task = env.repeatRange !== true;
		const pairs = fromAlone === null && period === null && !offered && !titled && (lead === null || (lead.kind === "schedule" && (!task || lead.words === "from" || !lead.repeatOnly)));
		const split = pairs ? splitRange(r, parser, clock, !task && lead !== null && PAIRS_WEEKDAYS.has(lead.words), task) : null;
		// Text beside or inside a phrase that is not read whole names no day that is over (`end of last month`, `Sep 10 to end
		// of the month`), and a range from the middle of one to the end of a period no day at all (`start of November to end of
		// November`): it is title text, with nothing to offer.
		const holdsEnd = PERIOD_END_RE.test(r.text);
		if (split === null && outcome.status === "suggestion" && read.date < clock.today && (offered || period !== null || holdsEnd)) continue;
		if (r.end != null && offered && holdsEnd) continue;
		if (split !== null) {
			candidate.range = {
				led: lead !== null,
				start: { kind: "scheduled", span: { start: spanStart, end: r.index + split.start.text.length }, textStart: r.index, repeatOnly: !task, lead: candidate.lead, rolls, outcome: split.start.outcome },
				// The end already moved past the start.
				end: { kind: task ? "deadline" : "end", span: { start: r.index + split.joinAt, end: r.index + split.end.at + split.end.text.length }, textStart: r.index + split.end.at, repeatOnly: !task, lead: null, rolls: null, outcome: split.end.outcome },
				...(split.endByChoice !== undefined ? { endByChoice: split.endByChoice } : {}),
			};
		}
		out.push(candidate);
	}
	return env.noRepeat === true ? out.map((c) => withoutTitleAt(masked, c)) : out;
}
