import { DEFAULT_DURATION_MIN, moveSameMoment, plannedDurationOf } from "../calendar";
import { isDurationMinutes, requireTitle } from "../tasks";
import { collapseWhitespace, wholeNumber } from "../text";
import {
	addDays,
	dateSpecDisplayLocal,
	dateSpecWallDate,
	DAY_MIN,
	daysBetween,
	formatLatin,
	instantInZone,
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
import { MONTH_LONG, type DateSpec, type Instant, type LocalDate, type Task } from "../types";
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

type ParsedEvent = Extract<ReadEvent, { kind: "event" }>;
type TimedDateSpec = Extract<DateSpec, { kind: "datetime" }>;

const PRODID = "-//Logwell//Calendar Sync//EN";
const DONE_PREFIX = "✓ ";
const DONE_MARK = DONE_PREFIX.trim();
const DEADLINE_PREFIX = "Deadline: ";
const MAX_ZONE_LEN = 64;
const MAX_SEQUENCE = 2_147_483_647;
const UTC_ZONES: ReadonlySet<string> = new Set(["UTC", "Etc/UTC"]);
const REPEAT_PROPS: ReadonlySet<string> = new Set(["RRULE", "RDATE", "EXRULE", "RECURRENCE-ID"]);
const UNIQUE_EVENT_PROPS: ReadonlySet<string> = new Set(["UID", "DTSTART", "DTEND", "DURATION", "SUMMARY"]);
const DISALLOWED_EVENT_CHILDREN: ReadonlySet<string> = new Set(["VEVENT", "VCALENDAR", "VTIMEZONE"]);
const ICS_LOCAL_FORMAT = "yyyyMMdd'T'HHmmss";
const ICS_UTC_FORMAT = `${ICS_LOCAL_FORMAT}'Z'`;

const ICS_DATE_VALUE_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/u;
const ICS_DURATION_RE = /^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/u;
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

function compactIso(iso: string): string {
	return iso.replace(/[-:]/gu, "");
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
	if (raw.length === 0) return null;
	if (raw.length <= MAX_ZONE_LEN && isValidZone(raw)) return raw;
	const cuts: number[] = [];
	let pos = raw.length;
	for (let n = 0; n < 3; n++) {
		const slash = raw.lastIndexOf("/", pos - 1);
		if (slash === -1) break;
		cuts.push(slash + 1);
		pos = slash;
	}
	for (let i = cuts.length - 1; i >= 0; i--) {
		const tail = raw.slice(cuts[i]);
		if (tail.length <= MAX_ZONE_LEN && isValidZone(tail)) return tail;
	}
	return null;
}

function expectedSummary(task: CalendarTask): string {
	const title = cleanIcsText(task.title);
	return task.status === "completed" ? `${DONE_PREFIX}${title}` : title;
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
function mergeDeadlineRaw(existingRaw: string | null, rawDeadline: string | null): string | null {
	if (existingRaw === null) return rawDeadline;
	const parts = splitRawIcsLines(existingRaw);
	const kept: typeof parts = [];
	let placed = false;

	for (const part of parts) {
		if (DEADLINE_LINE_RE.test(unescapeIcsText(part.text))) {
			if (rawDeadline !== null && !placed) {
				kept.push({ text: rawDeadline, sep: part.sep });
				placed = true;
			}
		} else {
			kept.push(part);
		}
	}

	if (rawDeadline !== null && !placed) {
		if (existingRaw === "") return rawDeadline;
		kept.unshift({ text: rawDeadline, sep: "\\n" });
	}
	if (kept.length === 0) return null;
	return kept.map((part, i) => (i === kept.length - 1 ? part.text : `${part.text}${part.sep}`)).join("");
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
	const minutes = plannedDurationOf(task.plannedDurationMin) ?? DEFAULT_DURATION_MIN;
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

	const hh = Number(m[4]);
	const mm = Number(m[5]);
	const ss = Number(m[6]);
	if (hh > 23 || mm > 59 || ss > 59) return null;

	const tzid = line.params.get("TZID");
	let dt: ReturnType<typeof wallTimeToDateTime>;
	let spec: TimedDateSpec;
	if (m[7] === "Z") {
		if (tzid !== undefined || !isValidZone(fallbackZone)) return null;
		const utcLocal = `${date}T${m[4]}:${m[5]}`;
		dt = instantInZone(`${utcLocal}:${m[6]}Z`, fallbackZone);
		if (!dt.isValid) return null;
		const local = wallTimeOf(dt);
		// In the second occurrence of a repeated fall-back hour, wall time in fallbackZone maps to the first hour instead.
		if (dateSpecDisplayLocal({ kind: "datetime", local, tz: fallbackZone }, "UTC") === utcLocal) {
			spec = { kind: "datetime", local, tz: fallbackZone };
		} else {
			dt = dt.toUTC();
			spec = { kind: "datetime", local: utcLocal, tz: "UTC" };
		}
	} else {
		const zone = tzid !== undefined ? resolveZone(tzid) : isValidZone(fallbackZone) ? fallbackZone : null;
		if (zone === null) return null;
		const base = wallTimeToDateTime(`${date}T${m[4]}:${m[5]}`, zone);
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

	return {
		kind: "event",
		event: { kind: "event", uid, summary, start, minutes, multiDay },
		vevent,
		calendar: parsed.calendar,
	};
}

function setProperty(edits: TextEdit[], vevent: IcsComponent, name: string, nextLine: string | null): void {
	const first = propOf(vevent, name);
	if (first === undefined) {
		if (nextLine !== null) edits.push({ start: vevent.endLine.start, end: vevent.endLine.start, text: nextLine });
		return;
	}
	edits.push({ start: first.start, end: first.end, text: nextLine ?? "" });
}

/** Whether the task has an event: it has a scheduled date and does not repeat. A deadline alone never makes one. */
export function syncsToCalendar(task: CalendarTask): boolean {
	return task.scheduled !== null && task.recurrence === null;
}

/** The text of a new event. Throws a RangeError for a task that does not sync. */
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
		schedule.dtstartLine,
		schedule.dtendLine,
		formatIcsLine("SUMMARY", escapeIcsText(expectedSummary(task))),
	);
	const deadlineLine = formatDeadlineLine(task, scheduled);
	if (deadlineLine !== null) parts.push(formatIcsLine("DESCRIPTION", escapeIcsText(deadlineLine)));
	parts.push(formatIcsLine("END", "VEVENT"), formatIcsLine("END", "VCALENDAR"));
	return parts.join("");
}

/**
 * The stored event changed to what the task says. The same string when it already says it; null when it is not one
 * readable event, repeats, or the task does not sync.
 */
export function updatedEvent(text: string, task: CalendarTask, now: Instant): string | null {
	if (!syncsToCalendar(task)) return null;
	const scheduled = task.scheduled as DateSpec;
	const fallbackZone = scheduled.kind === "datetime" ? scheduled.tz : "UTC";
	const read = readCalendar(text, fallbackZone);
	if (read.kind !== "event") return null;

	const { event, vevent, calendar } = read;
	const schedule = buildSchedule(task, scheduled);

	const summaryText = expectedSummary(task);
	const summaryProp = propOf(vevent, "SUMMARY");
	const currentSummary = summaryProp === undefined ? null : unescapeIcsText(summaryProp.value);
	const summaryChanged = currentSummary !== summaryText;

	const desiredMinutes = plannedDurationOf(task.plannedDurationMin) ?? DEFAULT_DURATION_MIN;
	const scheduleChanged =
		!moveSameMoment(scheduled, event.start, "UTC") ||
		event.multiDay ||
		(scheduled.kind === "datetime" && event.minutes !== desiredMinutes);

	const descProp = propOf(vevent, "DESCRIPTION");
	const currentDescRaw = descProp === undefined ? null : descProp.value;
	const deadlineLine = formatDeadlineLine(task, scheduled);
	const nextDescRaw = mergeDeadlineRaw(currentDescRaw, deadlineLine === null ? null : escapeIcsText(deadlineLine));
	const descChanged = nextDescRaw !== currentDescRaw;

	if (!summaryChanged && !scheduleChanged && !descChanged) return text;

	const edits: TextEdit[] = [];
	if (summaryChanged) {
		setProperty(edits, vevent, "SUMMARY", formatIcsLine("SUMMARY", escapeIcsText(summaryText), summaryProp?.params));
	}

	if (scheduleChanged) {
		setProperty(edits, vevent, "DTSTART", schedule.dtstartLine);
		setProperty(edits, vevent, "DTEND", schedule.dtendLine);
		setProperty(edits, vevent, "DURATION", null);

		const seqProp = propOf(vevent, "SEQUENCE");
		const rawSeq = seqProp === undefined ? null : wholeNumber(seqProp.value);
		const nextSeq = rawSeq !== null && rawSeq < MAX_SEQUENCE ? rawSeq + 1 : 1;
		setProperty(edits, vevent, "SEQUENCE", formatIcsLine("SEQUENCE", String(nextSeq)));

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

	if (descChanged) {
		setProperty(edits, vevent, "DESCRIPTION", nextDescRaw === null ? null : formatIcsLine("DESCRIPTION", nextDescRaw, descProp?.params));
	}

	const stamp = formatUtcInstant(now);
	setProperty(edits, vevent, "DTSTAMP", formatIcsLine("DTSTAMP", stamp));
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

	const cleanTitle = cleanIcsText(task.title);
	const cleanSummary = cleanIcsText(event.summary);
	if (cleanSummary !== cleanTitle && cleanSummary !== `${DONE_PREFIX}${cleanTitle}`) {
		const collapsed = collapseWhitespace(cleanSummary);
		const withoutCheck = collapsed.startsWith(DONE_PREFIX)
			? collapsed.slice(DONE_PREFIX.length)
			: collapsed === DONE_MARK
				? ""
				: collapsed;
		if (withoutCheck.length > 0) {
			const nextTitle = requireTitle(withoutCheck);
			if (nextTitle !== cleanTitle && nextTitle !== task.title) patch.title = nextTitle;
		}
	}

	if (!moveSameMoment(task.scheduled, event.start, "UTC")) {
		patch.scheduled = event.start;
	}

	if (!event.multiDay && event.minutes !== null && isDurationMinutes(event.minutes)) {
		if (event.minutes !== (plannedDurationOf(task.plannedDurationMin) ?? DEFAULT_DURATION_MIN)) {
			patch.plannedDurationMin = event.minutes;
		}
	}

	return { patch, rewrite: event.multiDay };
}
