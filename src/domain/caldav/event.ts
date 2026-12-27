import { DEFAULT_DURATION_MIN, moveSameMoment } from "../calendar";
import { MAX_DURATION_MIN, requireTitle } from "../tasks";
import { collapseWhitespace, unixLineEnds, wholeNumber } from "../text";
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
import type { DateSpec, Instant, LocalDate, Task } from "../types";
import {
	applyTextEdits,
	escapeIcsText,
	formatIcsLine,
	type IcsComponent,
	type IcsLine,
	parseIcs,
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

const PRODID = "-//Logwell//Calendar Sync//EN";
const DONE_PREFIX = "✓ ";
const DONE_MARK = DONE_PREFIX.trim();
const DEADLINE_PREFIX = "Deadline: ";
const UTC_ZONES: ReadonlySet<string> = new Set(["UTC", "Etc/UTC"]);
const REPEAT_PROPS: ReadonlySet<string> = new Set(["RRULE", "RDATE", "EXRULE", "RECURRENCE-ID"]);
const DISALLOWED_EVENT_CHILDREN: ReadonlySet<string> = new Set(["VEVENT", "VCALENDAR", "VTIMEZONE"]);
const ICS_UTC_FORMAT = "yyyyMMdd'T'HHmmss'Z'";
const ICS_LOCAL_FORMAT = "yyyyMMdd'T'HHmmss";

const ICS_DATE_VALUE_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/u;
const ICS_DURATION_RE = /^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/u;

function propOf(component: IcsComponent, name: string): IcsLine | undefined {
	return component.properties.find((p) => p.name === name);
}

function hasRepeatProp(component: IcsComponent): boolean {
	return component.properties.some((p) => REPEAT_PROPS.has(p.name));
}

function hasRrule(component: IcsComponent): boolean {
	return propOf(component, "RRULE") !== undefined || component.children.some(hasRrule);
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

/** Longest valid IANA zone suffix of a TZID value (strips vendor prefixes like /example.org/x/). */
function resolveZone(raw: string): string | null {
	if (raw.length === 0) return null;
	if (isValidZone(raw)) return raw;
	let slash = raw.indexOf("/");
	while (slash !== -1) {
		const tail = raw.slice(slash + 1);
		if (isValidZone(tail)) return tail;
		slash = raw.indexOf("/", slash + 1);
	}
	return null;
}

function expectedSummary(task: CalendarTask): string {
	return task.status === "completed" ? `${DONE_PREFIX}${task.title}` : task.title;
}

function effectiveDurationMin(task: CalendarTask): number {
	return task.plannedDurationMin !== null && task.plannedDurationMin > 0 ? task.plannedDurationMin : DEFAULT_DURATION_MIN;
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
	return clock === null ? `${DEADLINE_PREFIX}${formattedDate}` : `${DEADLINE_PREFIX}${formattedDate}, ${clock}`;
}

function mergeDeadlineLine(existing: string | null, deadlineLine: string | null): string | null {
	if (existing === null) return deadlineLine;
	const lines = unixLineEnds(existing).split("\n");
	const idx = lines.findIndex((line) => line.startsWith(DEADLINE_PREFIX));
	if (deadlineLine === null) {
		if (idx === -1) return existing;
		lines.splice(idx, 1);
		return lines.length === 0 ? null : lines.join("\n");
	}
	if (idx !== -1) {
		if (lines[idx] === deadlineLine) return existing;
		lines[idx] = deadlineLine;
		return lines.join("\n");
	}
	return existing === "" ? deadlineLine : [deadlineLine, ...lines].join("\n");
}

interface EventSchedule {
	dtstartLine: string;
	dtendLine: string;
	desiredMinutes: number | null;
	vtimezone: { tz: string; fromYear: number; toYear: number } | null;
}

function buildSchedule(task: CalendarTask, scheduled: DateSpec): EventSchedule {
	if (scheduled.kind === "date") {
		return {
			dtstartLine: formatIcsLine("DTSTART", compactIso(scheduled.date), { VALUE: "DATE" }),
			dtendLine: formatIcsLine("DTEND", compactIso(addDays(scheduled.date, 1)), { VALUE: "DATE" }),
			desiredMinutes: null,
			vtimezone: null,
		};
	}
	const minutes = effectiveDurationMin(task);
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
			desiredMinutes: minutes,
			vtimezone: null,
		};
	}
	return {
		dtstartLine: formatIcsLine("DTSTART", formatLatin(startDt, ICS_LOCAL_FORMAT), { TZID: scheduled.tz }),
		dtendLine: formatIcsLine("DTEND", formatLatin(endDt, ICS_LOCAL_FORMAT), { TZID: scheduled.tz }),
		desiredMinutes: minutes,
		vtimezone: { tz: scheduled.tz, fromYear: startDt.year, toYear: endDt.year },
	};
}

type ParsedDateValue =
	| { kind: "date"; date: LocalDate }
	| { kind: "datetime"; spec: Extract<DateSpec, { kind: "datetime" }>; dt: ReturnType<typeof wallTimeToDateTime> };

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
	let zone: string | null;
	let dt: ReturnType<typeof wallTimeToDateTime>;
	if (m[7] === "Z") {
		if (tzid !== undefined || !isValidZone(fallbackZone)) return null;
		zone = fallbackZone;
		dt = instantInZone(`${date}T${m[4]}:${m[5]}:${m[6]}Z`, zone);
	} else {
		zone = tzid !== undefined ? resolveZone(tzid) : isValidZone(fallbackZone) ? fallbackZone : null;
		if (zone === null) return null;
		const base = wallTimeToDateTime(`${date}T${m[4]}:${m[5]}`, zone);
		dt = ss > 0 ? base.plus({ seconds: ss }) : base;
	}
	if (!dt.isValid) return null;
	const spec: Extract<DateSpec, { kind: "datetime" }> = { kind: "datetime", local: wallTimeOf(dt), tz: zone };
	return isValidDateSpec(spec) ? { kind: "datetime", spec, dt } : null;
}

function parseIcsDurationMin(raw: string): number | null {
	const m = ICS_DURATION_RE.exec(raw);
	if (m === null || m[1] === "-") return null;
	const [, , weeks, days, hours, mins, secs] = m;
	if (weeks === undefined && days === undefined && hours === undefined && mins === undefined && secs === undefined) return null;
	if (raw.includes("T") && hours === undefined && mins === undefined && secs === undefined) return null;
	const totalSec =
		((Number(weeks ?? 0) * 7 + Number(days ?? 0)) * DAY_MIN + Number(hours ?? 0) * 60 + Number(mins ?? 0)) * 60 + Number(secs ?? 0);
	return Math.round(totalSec / 60);
}

type ReadWithComponent =
	| { kind: "event"; event: Extract<ReadEvent, { kind: "event" }>; vevent: IcsComponent; calendar: IcsComponent }
	| { kind: "repeats" }
	| { kind: "unreadable"; reason: string };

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

	const uid = propOf(vevent, "UID")?.value ?? "";
	if (uid.length === 0) return { kind: "unreadable", reason: "Missing UID" };

	const dtstartProp = propOf(vevent, "DTSTART");
	if (dtstartProp === undefined) return { kind: "unreadable", reason: "Missing DTSTART" };
	const parsedStart = parseIcsDateValue(dtstartProp, zone);
	if (parsedStart === null) return { kind: "unreadable", reason: "Invalid DTSTART" };

	const dtendProp = propOf(vevent, "DTEND");
	const durationProp = propOf(vevent, "DURATION");
	let spanMin: number | null = null;
	if (dtendProp !== undefined) {
		const parsedEnd = parseIcsDateValue(dtendProp, zone);
		if (parsedEnd === null || parsedEnd.kind !== parsedStart.kind) {
			return { kind: "unreadable", reason: "Invalid DTEND" };
		}
		spanMin =
			parsedStart.kind === "date"
				? daysBetween(parsedStart.date, (parsedEnd as Extract<ParsedDateValue, { kind: "date" }>).date) * DAY_MIN
				: Math.round((parsedEnd as Extract<ParsedDateValue, { kind: "datetime" }>).dt.diff(parsedStart.dt, "minutes").minutes);
	} else if (durationProp !== undefined) {
		spanMin = parseIcsDurationMin(durationProp.value);
		if (spanMin === null) return { kind: "unreadable", reason: "Invalid DURATION" };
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
	const existing = vevent.properties.filter((p) => p.name === name);
	if (existing.length === 0) {
		if (nextLine !== null) edits.push({ start: vevent.endLine.start, end: vevent.endLine.start, text: nextLine });
		return;
	}
	edits.push({ start: existing[0]!.start, end: existing[0]!.end, text: nextLine ?? "" });
	for (let i = 1; i < existing.length; i++) {
		edits.push({ start: existing[i]!.start, end: existing[i]!.end, text: "" });
	}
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
	const summaryChanged = currentSummary !== unixLineEnds(summaryText);

	const scheduleChanged =
		!moveSameMoment(scheduled, event.start, "UTC") ||
		event.multiDay ||
		(scheduled.kind === "datetime" && event.minutes !== schedule.desiredMinutes);

	const descProp = propOf(vevent, "DESCRIPTION");
	const currentDesc = descProp === undefined ? null : unescapeIcsText(descProp.value);
	const nextDesc = mergeDeadlineLine(currentDesc, formatDeadlineLine(task, scheduled));
	const descChanged = nextDesc !== currentDesc;

	if (!summaryChanged && !scheduleChanged && !descChanged) return text;

	const edits: TextEdit[] = [];
	if (summaryChanged) setProperty(edits, vevent, "SUMMARY", formatIcsLine("SUMMARY", escapeIcsText(summaryText)));

	if (scheduleChanged) {
		setProperty(edits, vevent, "DTSTART", schedule.dtstartLine);
		const hasDtend = propOf(vevent, "DTEND") !== undefined;
		const hasDuration = propOf(vevent, "DURATION") !== undefined;
		if (hasDtend) {
			setProperty(edits, vevent, "DTEND", schedule.dtendLine);
			if (hasDuration) setProperty(edits, vevent, "DURATION", null);
		} else if (hasDuration) {
			setProperty(edits, vevent, "DURATION", schedule.dtendLine);
		} else {
			edits.push({ start: vevent.endLine.start, end: vevent.endLine.start, text: schedule.dtendLine });
		}

		const seqProp = propOf(vevent, "SEQUENCE");
		const nextSeq = (seqProp === undefined ? 0 : (wholeNumber(seqProp.value) ?? 0)) + 1;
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
		setProperty(edits, vevent, "DESCRIPTION", nextDesc === null ? null : formatIcsLine("DESCRIPTION", escapeIcsText(nextDesc)));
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
export function eventPatch(task: CalendarTask, event: Extract<ReadEvent, { kind: "event" }>): EventPatch {
	const patch: EventPatch["patch"] = {};

	if (event.summary !== unixLineEnds(expectedSummary(task))) {
		const collapsed = collapseWhitespace(event.summary);
		const withoutCheck = collapsed.startsWith(DONE_PREFIX)
			? collapsed.slice(DONE_PREFIX.length)
			: collapsed === DONE_MARK
				? ""
				: collapsed;
		if (withoutCheck.length > 0) {
			const nextTitle = requireTitle(withoutCheck);
			if (nextTitle !== task.title) patch.title = nextTitle;
		}
	}

	if (!moveSameMoment(task.scheduled, event.start, "UTC")) {
		patch.scheduled = event.start;
	}

	if (!event.multiDay && event.minutes !== null && event.minutes <= MAX_DURATION_MIN) {
		if (event.minutes !== effectiveDurationMin(task)) patch.plannedDurationMin = event.minutes;
	}

	return { patch, rewrite: event.multiDay };
}
