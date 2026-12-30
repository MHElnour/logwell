import { calendarDurationOf, moveSameMoment } from "../calendar";
import { isDurationMinutes, requireTitle } from "../tasks";
import { collapseWhitespace, normalizedText, wholeNumber } from "../text";
import {
	addDays,
	compactIso,
	dateSpecDisplayLocal,
	dateSpecWallDate,
	DAY_MIN,
	daysBetween,
	formatLatin,
	instantInZone,
	instantOf,
	isInstant,
	isValidDateSpec,
	isValidLocalDate,
	isValidZone,
	pad2,
	resolveWallTime,
	utcDay,
	wallClockOf,
	wallDateOf,
	wallTimeOf,
	wallTimeToDateTime,
	yearMonthOf,
	zoneTransitions,
} from "../time";
import { MONTH_LONG, type DateSpec, type Instant, type LocalDate, type Task, type TimedDateSpec } from "../types";
import {
	applyTextEdits,
	cleanIcsText,
	escapeIcsText,
	formatIcsLine,
	type IcsComponent,
	type IcsLine,
	parseIcs,
	splitRawIcsLines,
	type TextEdit,
	unescapeIcsText,
} from "./ics";

// A task as a calendar event (iCalendar text, RFC 5545) and back. Pure: no network, no storage, no clock.
// A stored event belongs to the user as much as to Logwell: an update changes only the lines Logwell owns and
// leaves every other line exactly as it was.

/** The task fields an event is made from. */
export type CalendarTask = Pick<Task, "title" | "status" | "scheduled" | "deadline" | "plannedDurationMin" | "recurrence">;

/** How the time of an event shows to others: as its text says, or "chosen" once the user set it, which Logwell never changes. */
export type ShownAs = "free" | "busy" | "chosen";

/** What an event says, before it is compared with a task. */
export type ReadEvent =
	| {
			kind: "event";
			uid: string;
			/** The title as stored, a leading ✓ included. */
			summary: string;
			/** The start. A day-only event is `date`. */
			start: DateSpec;
			/** The length in elapsed minutes; null for a day-only event and for one with no length. */
			minutes: number | null;
			/** A day-only event over more than one day, or a timed one longer than a day. */
			multiDay: boolean;
			shownAs: Exclude<ShownAs, "chosen">;
			/** It still stands in the calendar, crossed out. To Logwell it is deleted. */
			cancelled: boolean;
			/** Its description says more than our deadline line, or it has a place or a link. That text is nowhere else. */
			hasUserText: boolean;
			/** The mark of the last send of Logwell that is in it; null when it has none or a damaged one. */
			mark: string | null;
	  }
	/** The event repeats (or one date of it was changed): it is never read into a task and never rewritten. */
	| { kind: "repeats" }
	/** Not one readable event. `reason` is for the log, never shown as is. */
	| { kind: "unreadable"; reason: string };

export interface EventPatch {
	/** Only the task fields that change. */
	patch: Partial<Pick<Task, "title" | "scheduled" | "plannedDurationMin">>;
	/** The task cannot hold what the event says (several days), so the event goes back to what the task says. */
	rewrite: boolean;
}

/** One readable event. */
export type ParsedEvent = Extract<ReadEvent, { kind: "event" }>;

const PRODID = "-//Logwell//Calendar Sync//EN";
/** Every text that is sent has the time of its send in it, so an event tells which send it comes from. */
const MARK_PROP = "X-LOGWELL-SENT";
const DONE_PREFIX = "✓ ";
const DONE_MARK = DONE_PREFIX.trim();
const LEADING_MARKS_RE = new RegExp(`${DONE_MARK}\\uFE0F?\\s*`, "guy");
const DEADLINE_PREFIX = "Deadline: ";
const MAX_ZONE_LEN = 64;
const MAX_SEQUENCE = 2_147_483_647;
const UTC_ZONES: ReadonlySet<string> = new Set(["UTC", "Etc/UTC"]);
const REPEAT_PROPS: ReadonlySet<string> = new Set(["RRULE", "RDATE", "EXRULE", "RECURRENCE-ID"]);
const UNIQUE_EVENT_PROPS: ReadonlySet<string> = new Set(["UID", "DTSTART", "DTEND", "DURATION", "SUMMARY"]);
const DISALLOWED_EVENT_CHILDREN: ReadonlySet<string> = new Set(["VEVENT", "VCALENDAR", "VTIMEZONE"]);
/** The properties that hold only what the user typed: Logwell never writes them. */
const USER_TEXT_PROPS: ReadonlySet<string> = new Set(["LOCATION", "URL"]);
const ICS_LOCAL_FORMAT = "yyyyMMdd'T'HHmmss";
const ICS_UTC_FORMAT = `${ICS_LOCAL_FORMAT}'Z'`;

const ICS_DATE_VALUE_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/u;
// Six digits a number at most: a longer length is no real one, and date arithmetic throws on a huge one.
const ICS_DURATION_RE = /^([+-])?P(?:(\d{1,6})W|(?:(\d{1,6})D)?(?:T(?:(\d{1,6})H)?(?:(\d{1,6})M)?(?:(\d{1,6})S)?)?)$/u;
const DEADLINE_LINE_RE = new RegExp(
	`^${DEADLINE_PREFIX}(?:[1-9]|[12]\\d|3[01]) (?:${MONTH_LONG.join("|")})(?: \\d{4})?(?:, (?:[01]\\d|2[0-3]):[0-5]\\d)?$`,
	"u",
);

function propOf(component: IcsComponent, name: string): IcsLine | undefined {
	return component.properties.find((p) => p.name === name);
}

function hasRepeatProp(component: IcsComponent): boolean {
	return component.properties.some((p) => REPEAT_PROPS.has(p.name));
}

function hasRrule(vtimezone: IcsComponent): boolean {
	return propOf(vtimezone, "RRULE") !== undefined || vtimezone.children.some((c) => propOf(c, "RRULE") !== undefined);
}

function formatOffset(minutes: number): string {
	const sign = minutes < 0 ? "-" : "+";
	const abs = Math.round(Math.abs(minutes));
	return `${sign}${pad2(Math.floor(abs / 60))}${pad2(abs % 60)}`;
}

function formatUtcInstant(instant: Instant): string {
	return formatLatin(instantInZone(instant, "UTC"), ICS_UTC_FORMAT);
}

function formatVtimezone(tz: string, fromYear: number, toYear: number): string {
	const list = zoneTransitions(tz, fromYear, toYear);
	const lines: string[] = [formatIcsLine("BEGIN", "VTIMEZONE"), formatIcsLine("TZID", tz)];
	for (let i = 0; i < list.length; i++) {
		const t = list[i]!;
		const next = i === 0 ? list[1] : undefined;
		const kind = t.toMin > t.fromMin || (t.toMin === t.fromMin && next !== undefined && next.toMin < next.fromMin) ? "DAYLIGHT" : "STANDARD";
		lines.push(
			formatIcsLine("BEGIN", kind),
			formatIcsLine("DTSTART", compactIso(t.local)),
			formatIcsLine("TZOFFSETFROM", formatOffset(t.fromMin)),
			formatIcsLine("TZOFFSETTO", formatOffset(t.toMin)),
			formatIcsLine("END", kind),
		);
	}
	lines.push(formatIcsLine("END", "VTIMEZONE"));
	return lines.join("");
}

/** Longest valid IANA zone suffix (at most 3 path parts); never passes oversized strings to `isValidZone`. */
function resolveZone(raw: string): string | null {
	if (raw.length <= MAX_ZONE_LEN && isValidZone(raw)) return raw;
	// One character past the limit, so a part counts as whole only with the "/" before it: the first part never does.
	const parts = raw.slice(-(MAX_ZONE_LEN + 1)).split("/");
	for (let n = Math.min(3, parts.length - 1); n > 0; n--) {
		const tail = parts.slice(-n).join("/");
		if (isValidZone(tail)) return tail;
	}
	return null;
}

/** The summary that says the title, that of the task if none is given, with the ✓ when `done`. */
function summaryOf(task: CalendarTask, done: boolean, title = cleanIcsText(task.title)): string {
	// A ✓ with no title after it gets no space: a server may trim one.
	return done ? `${DONE_PREFIX}${title}`.trimEnd() : title;
}

/** The ✓ a title starts with, each with the space after it. */
function leadingMarks(title: string): string[] {
	return title.match(LEADING_MARKS_RE) ?? [];
}

/** The title an event has: its summary as one line, without any ✓ in front that `title`, the one of its task, does not have itself. */
function titleIn(summary: string, title: string): string {
	const line = normalizedText(collapseWhitespace(cleanIcsText(summary)));
	const marks = leadingMarks(line);
	const added = marks.slice(0, Math.max(0, marks.length - leadingMarks(title).length));
	return line.slice(added.join("").length);
}

/** The title to write over `summary`: the one of the task, or the event's own while the task has it cut to its limit. */
function titleToWrite(summary: string, task: CalendarTask): string {
	const title = summaryOf(task, false);
	const whole = titleIn(summary, title);
	return whole.length > title.length && requireTitle(whole) === title ? whole : title;
}

function formatDeadlineLine(task: CalendarTask, scheduled: DateSpec): string | null {
	if (task.deadline === null) return null;
	const scheduledYear = yearMonthOf(dateSpecWallDate(scheduled)).year;
	let date: LocalDate;
	let clock: string | null = null;
	if (task.deadline.kind === "date") {
		date = task.deadline.date;
	} else {
		const zone = scheduled.kind === "datetime" ? scheduled.tz : task.deadline.tz;
		const local = dateSpecDisplayLocal(task.deadline, zone) ?? task.deadline.local;
		date = wallDateOf(local);
		clock = wallClockOf(local);
	}
	const day = utcDay(date);
	const formattedDate = formatLatin(day, day.year === scheduledYear ? "d MMMM" : "d MMMM yyyy");
	return `${DEADLINE_PREFIX}${formattedDate}${clock === null ? "" : `, ${clock}`}`;
}

/** Replaces or removes all Logwell deadline lines in raw DESCRIPTION text while preserving every other piece and separator. */
function mergeDeadlineRaw(existingRaw: string, deadline: string | null): string | null {
	const rawDeadline = deadline === null ? null : escapeIcsText(deadline);
	const parts = splitRawIcsLines(existingRaw);
	const kept: typeof parts = [];
	let placed = false;

	for (const part of parts) {
		const said = unescapeIcsText(part.text);
		if (!DEADLINE_LINE_RE.test(said)) {
			kept.push(part);
		} else if (rawDeadline !== null && !placed) {
			// A server may escape it in its own way (a bare comma): a line that says the same stays as it is.
			kept.push(said === deadline ? part : { text: rawDeadline, sep: part.sep });
			placed = true;
		}
	}

	if (rawDeadline !== null && !placed) {
		if (existingRaw === "") return rawDeadline;
		kept.unshift({ text: rawDeadline, sep: "\\n" });
	}
	if (kept.length === 0) return null;
	return kept.map((part, i) => (i === kept.length - 1 ? part.text : `${part.text}${part.sep}`)).join("");
}

/** Whether the event holds text the user wrote in the calendar. */
function holdsUserText(vevent: IcsComponent): boolean {
	return vevent.properties.some(({ name, value }) => {
		const text = name === "DESCRIPTION" ? mergeDeadlineRaw(value, null) : USER_TEXT_PROPS.has(name) ? value : null;
		return text !== null && unescapeIcsText(text).trim() !== "";
	});
}

/** How Logwell writes the time of an event: a day does not take the whole day, a time does. */
export function usualShownAs(start: DateSpec): ParsedEvent["shownAs"] {
	return start.kind === "date" ? "free" : "busy";
}

/**
 * How the event shows now. `written` is what Logwell wrote or found last, undefined when that is not known. It is the
 * user's choice once it is neither that nor what Logwell writes for such an event.
 */
export function shownAsNow(event: Pick<ParsedEvent, "start" | "shownAs">, written: ShownAs | undefined): ShownAs {
	const isOurs = event.shownAs === usualShownAs(event.start) || event.shownAs === written;
	return written === "chosen" || !isOurs ? "chosen" : event.shownAs;
}

function formatShownAs(shownAs: ParsedEvent["shownAs"]): string {
	return formatIcsLine("TRANSP", shownAs === "free" ? "TRANSPARENT" : "OPAQUE");
}

/** Whether the text is a mark as Logwell writes it. One a calendar app has changed must not pass for the mark of another send. */
function isMark(text: string | undefined): text is Instant {
	return isInstant(text) && instantOf(Date.parse(text)) === text;
}

interface EventSchedule {
	dtstartLine: string;
	dtendLine: string;
	vtimezone: { tz: string; fromYear: number; toYear: number } | null;
}

function buildSchedule(task: CalendarTask, scheduled: DateSpec): EventSchedule {
	if (scheduled.kind === "date") {
		return {
			dtstartLine: formatIcsLine("DTSTART", compactIso(scheduled.date), { VALUE: "DATE" }),
			dtendLine: formatIcsLine("DTEND", compactIso(addDays(scheduled.date, 1)), { VALUE: "DATE" }),
			vtimezone: null,
		};
	}
	const minutes = calendarDurationOf(task.plannedDurationMin);
	const resolvedStart = resolveWallTime(scheduled.local, scheduled.tz);
	const startDt = wallTimeToDateTime(resolvedStart.local, scheduled.tz);
	const endDt = startDt.plus({ minutes });
	const resolvedEnd = resolveWallTime(wallTimeOf(endDt), scheduled.tz);
	// Ambiguous fall-back wall times are written in UTC on both ends because calendar servers disagree on the offset.
	const useUtc = UTC_ZONES.has(scheduled.tz) || resolvedStart.warning === "dst-ambiguous" || resolvedEnd.warning === "dst-ambiguous";
	if (useUtc) {
		return {
			dtstartLine: formatIcsLine("DTSTART", formatLatin(startDt.toUTC(), ICS_UTC_FORMAT)),
			dtendLine: formatIcsLine("DTEND", formatLatin(endDt.toUTC(), ICS_UTC_FORMAT)),
			vtimezone: null,
		};
	}
	return {
		dtstartLine: formatIcsLine("DTSTART", formatLatin(startDt, ICS_LOCAL_FORMAT), { TZID: scheduled.tz }),
		dtendLine: formatIcsLine("DTEND", formatLatin(endDt, ICS_LOCAL_FORMAT), { TZID: scheduled.tz }),
		vtimezone: { tz: scheduled.tz, fromYear: startDt.year, toYear: endDt.year },
	};
}

type DateTimeValue = { kind: "datetime"; spec: TimedDateSpec; dt: ReturnType<typeof wallTimeToDateTime> };
type DateOnlyValue = { kind: "date"; date: LocalDate };
type ParsedDateValue = DateOnlyValue | DateTimeValue;

function parseIcsDateValue(line: IcsLine, fallbackZone: string): ParsedDateValue | null {
	const valueType = line.params.get("VALUE")?.toUpperCase();
	if (valueType !== undefined && valueType !== "DATE" && valueType !== "DATE-TIME") return null;

	const m = ICS_DATE_VALUE_RE.exec(line.value);
	if (m === null) return null;
	const date = `${m[1]}-${m[2]}-${m[3]}`;
	if (!isValidLocalDate(date)) return null;

	const hasTime = m[4] !== undefined;
	if (valueType === "DATE") return hasTime ? null : { kind: "date", date };
	if (!hasTime) return null;

	const wall = `${date}T${m[4]}:${m[5]}`;
	const hh = Number(m[4]);
	const mm = Number(m[5]);
	const ss = Number(m[6]);
	if (hh > 23 || mm > 59 || ss > 59) return null;

	const tzid = line.params.get("TZID");
	let dt: DateTimeValue["dt"];
	let spec: TimedDateSpec;
	if (m[7] === "Z") {
		if (tzid !== undefined || !isValidZone(fallbackZone)) return null;
		// The moment stays in UTC, so a length in days is 24 hours a day; only the date value is in the local zone.
		dt = instantInZone(`${wall}:${m[6]}Z`, "UTC");
		if (!dt.isValid) return null;
		const local = wallTimeOf(dt.setZone(fallbackZone));
		// In the second occurrence of a repeated fall-back hour, wall time in fallbackZone maps to the first hour instead.
		const isSame = dateSpecDisplayLocal({ kind: "datetime", local, tz: fallbackZone }, "UTC") === wall;
		spec = isSame ? { kind: "datetime", local, tz: fallbackZone } : { kind: "datetime", local: wall, tz: "UTC" };
	} else {
		const zone = tzid !== undefined ? resolveZone(tzid) : isValidZone(fallbackZone) ? fallbackZone : null;
		if (zone === null) return null;
		const base = wallTimeToDateTime(wall, zone);
		dt = ss > 0 ? base.plus({ seconds: ss }) : base;
		if (!dt.isValid) return null;
		spec = { kind: "datetime", local: wallTimeOf(dt), tz: zone };
	}
	return isValidDateSpec(spec) ? { kind: "datetime", spec, dt } : null;
}

interface ParsedDuration {
	negative: boolean;
	weeks: number;
	days: number;
	hours: number;
	mins: number;
	secs: number;
}

function parseIcsDuration(raw: string): ParsedDuration | null {
	const m = ICS_DURATION_RE.exec(raw);
	if (m === null) return null;
	const [, sign, weeks, days, hours, mins, secs] = m;
	if (weeks === undefined && days === undefined && hours === undefined && mins === undefined && secs === undefined) return null;
	if (raw.includes("T") && hours === undefined && mins === undefined && secs === undefined) return null;
	return {
		negative: sign === "-",
		weeks: Number(weeks ?? 0),
		days: Number(days ?? 0),
		hours: Number(hours ?? 0),
		mins: Number(mins ?? 0),
		secs: Number(secs ?? 0),
	};
}

type ReadWithComponent =
	| { kind: "event"; event: ParsedEvent; vevent: IcsComponent; calendar: IcsComponent }
	| Exclude<ReadEvent, { kind: "event" }>;

function readCalendar(text: string, zone: string): ReadWithComponent {
	const parsed = parseIcs(text);
	if (!parsed.ok) return { kind: "unreadable", reason: parsed.reason };

	const events = parsed.calendar.children.filter((c) => c.name === "VEVENT");
	if (events.length === 0) return { kind: "unreadable", reason: "No VEVENT component" };
	if (events.length > 1) {
		const uids = new Set(events.map((e) => propOf(e, "UID")?.value ?? ""));
		if (uids.size === 1 && !uids.has("") && events.some(hasRepeatProp)) return { kind: "repeats" };
		return { kind: "unreadable", reason: "Multiple VEVENT components" };
	}

	const vevent = events[0]!;
	if (vevent.children.some((c) => DISALLOWED_EVENT_CHILDREN.has(c.name))) {
		return { kind: "unreadable", reason: "Invalid component nesting" };
	}
	if (hasRepeatProp(vevent)) return { kind: "repeats" };

	const seen = new Set<string>();
	for (const prop of vevent.properties) {
		if (UNIQUE_EVENT_PROPS.has(prop.name)) {
			if (seen.has(prop.name)) return { kind: "unreadable", reason: `Duplicate ${prop.name}` };
			seen.add(prop.name);
		}
	}

	const uid = propOf(vevent, "UID")?.value ?? "";
	if (uid.length === 0) return { kind: "unreadable", reason: "Missing UID" };

	const dtstartProp = propOf(vevent, "DTSTART");
	if (dtstartProp === undefined) return { kind: "unreadable", reason: "Missing DTSTART" };
	const parsedStart = parseIcsDateValue(dtstartProp, zone);
	if (parsedStart === null) return { kind: "unreadable", reason: "Invalid DTSTART" };

	const dtendProp = propOf(vevent, "DTEND");
	const durationProp = propOf(vevent, "DURATION");
	if (dtendProp !== undefined && durationProp !== undefined) {
		return { kind: "unreadable", reason: "Both DTEND and DURATION present" };
	}

	let spanMin: number | null = null;
	if (dtendProp !== undefined) {
		const parsedEnd = parseIcsDateValue(dtendProp, zone);
		if (parsedEnd === null || parsedEnd.kind !== parsedStart.kind) {
			return { kind: "unreadable", reason: "Invalid DTEND" };
		}
		spanMin =
			parsedStart.kind === "date"
				? daysBetween(parsedStart.date, (parsedEnd as DateOnlyValue).date) * DAY_MIN
				: Math.round((parsedEnd as DateTimeValue).dt.diff(parsedStart.dt, "minutes").minutes);
	} else if (durationProp !== undefined) {
		const dur = parseIcsDuration(durationProp.value);
		if (dur === null) return { kind: "unreadable", reason: "Invalid DURATION" };
		if (!dur.negative) {
			const calDays = dur.weeks * 7 + dur.days;
			if (parsedStart.kind === "date") {
				spanMin = calDays * DAY_MIN + dur.hours * 60 + dur.mins + Math.round(dur.secs / 60);
			} else {
				const endDt = parsedStart.dt.plus({ days: calDays }).plus({ hours: dur.hours, minutes: dur.mins, seconds: dur.secs });
				spanMin = Math.round(endDt.diff(parsedStart.dt, "minutes").minutes);
			}
		}
	}

	const minutes = parsedStart.kind === "datetime" && spanMin !== null && spanMin > 0 ? spanMin : null;
	const multiDay = spanMin !== null && spanMin > DAY_MIN;

	const summaryProp = propOf(vevent, "SUMMARY");
	const summary = summaryProp === undefined ? "" : unescapeIcsText(summaryProp.value);
	const start: DateSpec = parsedStart.kind === "date" ? { kind: "date", date: parsedStart.date } : parsedStart.spec;
	const shownAs = propOf(vevent, "TRANSP")?.value.toUpperCase() === "TRANSPARENT" ? "free" : "busy";
	const cancelled = propOf(vevent, "STATUS")?.value.toUpperCase() === "CANCELLED";
	const mark = propOf(vevent, MARK_PROP)?.value;

	return {
		kind: "event",
		event: { kind: "event", uid, summary, start, minutes, multiDay, shownAs, cancelled, hasUserText: holdsUserText(vevent), mark: isMark(mark) ? mark : null },
		vevent,
		calendar: parsed.calendar,
	};
}

function addLine(vevent: IcsComponent, line: string): TextEdit {
	return { start: vevent.endLine.start, end: vevent.endLine.start, text: line };
}

/** Sets a property of ours, which an event holds once: extra copies are removed. */
function setProperty(edits: TextEdit[], vevent: IcsComponent, name: string, nextLine: string | null): void {
	let found = false;
	for (const prop of vevent.properties) {
		if (prop.name !== name) continue;
		edits.push({ start: prop.start, end: prop.end, text: found ? "" : (nextLine ?? "") });
		found = true;
	}
	if (!found && nextLine !== null) edits.push(addLine(vevent, nextLine));
}

/** The edits that leave the deadline line in the first DESCRIPTION only, or in none without a deadline. */
function descriptionEdits(vevent: IcsComponent, deadline: string | null): TextEdit[] {
	const found = vevent.properties.filter((p) => p.name === "DESCRIPTION");
	if (found.length === 0) {
		return deadline === null ? [] : [addLine(vevent, formatIcsLine("DESCRIPTION", escapeIcsText(deadline)))];
	}
	const edits: TextEdit[] = [];
	found.forEach((prop, i) => {
		const next = mergeDeadlineRaw(prop.value, i === 0 ? deadline : null);
		if (next === prop.value) return;
		// An extra description that held nothing but our line goes with it.
		const gone = next === null || (next === "" && i > 0);
		edits.push({ start: prop.start, end: prop.end, text: gone ? "" : formatIcsLine("DESCRIPTION", next, prop.paramText) });
	});
	return edits;
}

/**
 * What an event says for its task, one short text per field: the values both sides last agreed on, as a calendar link
 * keeps them. The title is without our ✓, `deadline` is the line in the description, `minutes` counts 30 for none.
 */
export type SyncedValues = Record<SyncedField, string> & {
	/** Set while the event is over several days and still has to go back to one. */
	days?: "several";
};
type SyncedField = "title" | "start" | "minutes" | "status" | "deadline" | "shownAs";

/** The values of an event that says what the task says. `shownAs` is how it shows when that is not as Logwell writes it. */
export function syncedValues(task: CalendarTask, shownAs?: ShownAs): SyncedValues {
	const scheduled = task.scheduled as DateSpec;
	return {
		title: summaryOf(task, false),
		start: scheduled.kind === "date" ? scheduled.date : `${scheduled.local} ${scheduled.tz}`,
		minutes: String(calendarDurationOf(task.plannedDurationMin)),
		status: task.status,
		deadline: formatDeadlineLine(task, scheduled) ?? "",
		shownAs: shownAs ?? usualShownAs(scheduled),
	};
}

function readStart(text: string): DateSpec | null {
	const [when = "", tz, ...rest] = text.split(" ");
	const spec: DateSpec = tz === undefined ? { kind: "date", date: when } : { kind: "datetime", local: when, tz };
	return rest.length === 0 && isValidDateSpec(spec) ? spec : null;
}

const CAN_READ_VALUE: Record<SyncedField, (text: string) => boolean> = {
	title: () => true,
	start: (text) => readStart(text) !== null,
	minutes: (text) => (wholeNumber(text) ?? 0) > 0,
	status: (text) => text === "open" || text === "completed",
	deadline: () => true,
	shownAs: (text) => text === "free" || text === "busy" || text === "chosen",
};

/** Whether one of the values is there but cannot be read. One that is missing is no damage. */
export function hasDamagedValue(values: Readonly<Record<string, string>>): boolean {
	return Object.entries(CAN_READ_VALUE).some(([field, canRead]) => values[field] !== undefined && !canRead(values[field]));
}

/** Synced values as the task they say, with no deadline, and what they say of the event alone. */
export interface KnownValues {
	task: CalendarTask;
	shownAs: ShownAs;
	severalDays: boolean;
}

/** What the values say; null when not all of them are known. */
export function readSyncedValues(values: Readonly<Record<string, string>>): KnownValues | null {
	if (hasDamagedValue(values) || Object.keys(CAN_READ_VALUE).some((field) => values[field] === undefined)) return null;
	const { title, start, minutes, status, shownAs, days } = values as SyncedValues;
	return {
		task: { title, status: status as Task["status"], scheduled: readStart(start), deadline: null, plannedDurationMin: Number(minutes), recurrence: null },
		shownAs: shownAs as ShownAs,
		severalDays: days === "several",
	};
}

/** The values of an event as it is for `task`. The status and the deadline are the task's: the calendar never changes them. */
export function valuesIn(event: ParsedEvent, task: CalendarTask, shownAs: ShownAs): SyncedValues {
	const { patch, rewrite } = eventPatch(task, event);
	const values = syncedValues({ ...task, ...patch }, shownAs);
	return rewrite ? { ...values, days: "several" } : values;
}

/** What both sides agreed on when the answer to a send was lost: a field is as it was `sent` where the event says that, else as in `base`. */
export function agreedValues(base: KnownValues, sent: KnownValues, event: ParsedEvent): KnownValues {
	const { patch, rewrite } = eventPatch(sent.task, event);
	const taskWith = (field: keyof EventPatch["patch"]): CalendarTask => (field in patch ? base : sent).task;
	return {
		task: {
			...base.task,
			title: taskWith("title").title,
			scheduled: taskWith("scheduled").scheduled,
			plannedDurationMin: (rewrite ? base.task : taskWith("plannedDurationMin")).plannedDurationMin,
		},
		shownAs: event.shownAs === sent.shownAs ? sent.shownAs : base.shownAs,
		severalDays: base.severalDays,
	};
}

/** Whether the task has an event: it has a scheduled date and does not repeat. A deadline alone never makes one. */
export function syncsToCalendar(task: CalendarTask): boolean {
	return task.scheduled !== null && task.recurrence === null;
}

/** The text of a new event, marked with `now`. Throws a RangeError for a task that does not sync. */
export function newEvent(task: CalendarTask, uid: string, now: Instant): string {
	if (!syncsToCalendar(task)) throw new RangeError("Task does not sync to calendar.");
	const scheduled = task.scheduled as DateSpec;
	const schedule = buildSchedule(task, scheduled);
	const parts: string[] = [
		formatIcsLine("BEGIN", "VCALENDAR"),
		formatIcsLine("VERSION", "2.0"),
		formatIcsLine("PRODID", PRODID),
	];
	if (schedule.vtimezone !== null) {
		parts.push(formatVtimezone(schedule.vtimezone.tz, schedule.vtimezone.fromYear, schedule.vtimezone.toYear));
	}
	parts.push(
		formatIcsLine("BEGIN", "VEVENT"),
		formatIcsLine("UID", uid),
		formatIcsLine("DTSTAMP", formatUtcInstant(now)),
		formatIcsLine(MARK_PROP, now),
		schedule.dtstartLine,
		schedule.dtendLine,
		formatShownAs(usualShownAs(scheduled)),
		formatIcsLine("SUMMARY", escapeIcsText(summaryOf(task, task.status === "completed"))),
	);
	const deadlineLine = formatDeadlineLine(task, scheduled);
	if (deadlineLine !== null) parts.push(formatIcsLine("DESCRIPTION", escapeIcsText(deadlineLine)));
	parts.push(formatIcsLine("END", "VEVENT"), formatIcsLine("END", "VCALENDAR"));
	return parts.join("");
}

/**
 * The stored event changed to what the task says, marked with `now`, and no longer cancelled. The same string when it
 * already says it; null when it is not one readable event, repeats, or the task does not sync. `written` is how Logwell
 * wrote the time to show (`shownAsNow`).
 */
export function updatedEvent(text: string, task: CalendarTask, now: Instant, written?: ShownAs): string | null {
	if (!syncsToCalendar(task)) return null;
	const scheduled = task.scheduled as DateSpec;
	const fallbackZone = scheduled.kind === "datetime" ? scheduled.tz : "UTC";
	const read = readCalendar(text, fallbackZone);
	if (read.kind !== "event") return null;

	const { event, vevent, calendar } = read;
	const schedule = buildSchedule(task, scheduled);

	const summaryText = summaryOf(task, task.status === "completed", titleToWrite(event.summary, task));
	const summaryProp = propOf(vevent, "SUMMARY");
	const currentSummary = summaryProp === undefined ? null : unescapeIcsText(summaryProp.value);
	const summaryChanged = currentSummary !== summaryText;

	const scheduleChanged =
		!moveSameMoment(scheduled, event.start, "UTC") ||
		(scheduled.kind === "date" ? event.multiDay : event.minutes !== calendarDurationOf(task.plannedDurationMin));

	const edits = descriptionEdits(vevent, formatDeadlineLine(task, scheduled));

	const shownAs = usualShownAs(scheduled);
	if (event.shownAs !== shownAs && shownAsNow(event, written) !== "chosen") setProperty(edits, vevent, "TRANSP", formatShownAs(shownAs));
	if (event.cancelled) setProperty(edits, vevent, "STATUS", null);

	if (!summaryChanged && !scheduleChanged && edits.length === 0) return text;

	if (summaryChanged) {
		setProperty(edits, vevent, "SUMMARY", formatIcsLine("SUMMARY", escapeIcsText(summaryText), summaryProp?.paramText));
	}

	if (scheduleChanged) {
		setProperty(edits, vevent, "DTSTART", schedule.dtstartLine);
		setProperty(edits, vevent, "DTEND", schedule.dtendLine);
		setProperty(edits, vevent, "DURATION", null);

		if (schedule.vtimezone !== null) {
			const { tz, fromYear, toYear } = schedule.vtimezone;
			const vtzText = formatVtimezone(tz, fromYear, toYear);
			const existingVtz = calendar.children.find((c) => c.name === "VTIMEZONE" && propOf(c, "TZID")?.value === tz);
			if (existingVtz === undefined) {
				edits.push({ start: vevent.start, end: vevent.start, text: vtzText });
			} else if (!hasRrule(existingVtz)) {
				edits.push({ start: existingVtz.start, end: existingVtz.end, text: vtzText });
			}
		}
	}

	if (scheduleChanged || event.cancelled) {
		const seqProp = propOf(vevent, "SEQUENCE");
		const rawSeq = seqProp === undefined ? null : wholeNumber(seqProp.value);
		const nextSeq = rawSeq !== null && rawSeq < MAX_SEQUENCE ? rawSeq + 1 : 1;
		setProperty(edits, vevent, "SEQUENCE", formatIcsLine("SEQUENCE", String(nextSeq)));
	}

	const stamp = formatUtcInstant(now);
	setProperty(edits, vevent, "DTSTAMP", formatIcsLine("DTSTAMP", stamp));
	setProperty(edits, vevent, MARK_PROP, formatIcsLine(MARK_PROP, now));
	setProperty(edits, vevent, "LAST-MODIFIED", formatIcsLine("LAST-MODIFIED", stamp));

	return applyTextEdits(text, edits);
}

/** Reads one stored event. Never throws. `zone` is the zone a time in UTC, or without a zone, is read in. */
export function readEvent(text: string, zone: string): ReadEvent {
	const read = readCalendar(text, zone);
	return read.kind === "event" ? read.event : read;
}

/** What the event changes on the task. */
export function eventPatch(task: CalendarTask, event: ParsedEvent): EventPatch {
	const patch: EventPatch["patch"] = {};

	const cleanTitle = summaryOf(task, false);
	const cleanSummary = cleanIcsText(event.summary);
	if (cleanSummary !== cleanTitle && cleanSummary !== summaryOf(task, true)) {
		const title = titleIn(event.summary, cleanTitle);
		if (title !== "") {
			const nextTitle = requireTitle(title);
			if (nextTitle !== cleanTitle && nextTitle !== task.title) patch.title = nextTitle;
		}
	}

	if (!moveSameMoment(task.scheduled, event.start, "UTC")) {
		patch.scheduled = event.start;
	}

	if (!event.multiDay && event.minutes !== null && isDurationMinutes(event.minutes)) {
		if (event.minutes !== calendarDurationOf(task.plannedDurationMin)) {
			patch.plannedDurationMin = event.minutes;
		}
	}

	// A stored task can be longer than a day itself.
	return { patch, rewrite: event.multiDay && event.minutes !== calendarDurationOf(task.plannedDurationMin) };
}
