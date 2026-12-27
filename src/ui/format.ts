import { dateTone as dayTone } from "../app/views";
import { NAME_LOCALE, clockTimeOf, dateSpecDate, dateSpecDisplayLocal, daysBetween, formatLatin, instantInZone, utcDay, wallClockOf, wallDateOf } from "../domain/time";
import { type OccurrenceContext, movedFrom, occurrenceSpec } from "../domain/recurrence";
import type { DateSpec, LocalDate, OccurrenceRecord, Priority, Task, WeekStart } from "../domain/types";
import { plural } from "../domain/text";

// Display formatting. Date-only values are shown as-is; timed values in the
// display zone.

export function formatDate(date: LocalDate, today: LocalDate): string {
	const diff = daysBetween(today, date);
	if (diff === 0) return "Today";
	if (diff === 1) return "Tomorrow";
	if (diff === -1) return "Yesterday";
	return absoluteDate(date, today);
}

/** The date itself, also where `formatDate` says "Today": "Fri, Oct 9", or with its year when that is not this one. */
export function absoluteDate(date: LocalDate, today: LocalDate): string {
	const sameYear = date.slice(0, 4) === today.slice(0, 4);
	return utcDay(date).toFormat(sameYear ? "EEE, MMM d" : "MMM d, yyyy");
}

/** The date in full, "Wed, Dec 23, 2026": what a date line holds, which reads it back. */
export function fullDate(date: LocalDate): string {
	return utcDay(date).toFormat("EEE, MMM d, yyyy");
}

/** The day in words and its time when it has one: "Today 19:00"; the details write `at` as ", ". */
export function formatDateSpec(spec: DateSpec, zone: string, today: LocalDate, at = " "): string {
	const date = formatDate(dateSpecDate(spec, zone), today);
	const local = dateSpecDisplayLocal(spec, zone);
	return local === null ? date : `${date}${at}${wallClockOf(local)}`;
}

/** The date itself and its time when it has one: "Wed, Dec 30 18:00"; in a sentence, with `at` as " at ". */
export function absoluteDateSpec(spec: DateSpec, zone: string, today: LocalDate, at = " "): string {
	const local = dateSpecDisplayLocal(spec, zone);
	const date = absoluteDate(dateSpecDate(spec, zone), today);
	return local === null ? date : `${date}${at}${wallClockOf(local)}`;
}

/**
 * What a date of a repeating task that was moved alone says of where it was: "Moved from Thu, Dec 31", with the time it had
 * when it shows another one now. Null for a date that was not moved.
 */
export function movedText(task: Task, date: LocalDate, ctx: OccurrenceContext, records: readonly OccurrenceRecord[]): string | null {
	const from = movedFrom(task, date, ctx, records);
	if (from === null) return null;
	const { zone, today } = ctx;
	const isSameTime = specInputs(from, zone).time === specInputs(occurrenceSpec(task, date, ctx, records), zone).time;
	return `Moved from ${isSameTime ? absoluteDate(dateSpecDate(from, zone), today) : absoluteDateSpec(from, zone, today)}`;
}

/** What an Undo that cannot be done says. */
export const NOTHING_TO_UNDO = "Nothing to undo.";

/** What the Undo command and Cmd/Ctrl+Z say: "Undone: Move task", or `NOTHING_TO_UNDO` when nothing was undone (null). */
export function undoneText(label: string | null): string {
	return label === null ? NOTHING_TO_UNDO : `Undone: ${label}`;
}

/** Why the list of a subtask cannot be chosen. */
export const SUBTASK_LIST_TEXT = "A subtask stays in its parent's list";

/** What the Data page calls a copy of a database file that Git left with merge markers. */
export const MERGE_COPY_NAME = "Version-control merge copy";

/**
 * What the notice, the banner and the Data page say about a database file that Git merged from two computers.
 * `canRestore`: a valid backup is loaded, so Restore backup is offered.
 */
export function mergeCopyAdvice(canRestore: boolean): string {
	const head = "Git merged this database from two computers, so the file has merge markers and is read-only.";
	const elsewhere = "If the row is missing, add the line *.cpbase merge=binary -text to .gitattributes at the repository root.";
	return canRestore
		? `${head} Add the Git sync setting (Settings > Logwell > Database > Git sync), commit it, and Git carries it to the other computer, which can show this notice once more, only for the pull that brings the line in. Restore backup then keeps this computer's version; the merged file stays in Conflicts. ${elsewhere}`
		: `${head} Add the Git sync setting (Settings > Logwell > Database > Git sync), commit it, and Git carries it to the other computer, which can show this notice once more, only for the pull that brings the line in. No valid backup was found, so nothing is written until the file is replaced by a version without markers. ${elsewhere}`;
}

export function formatDuration(min: number): string {
	const h = Math.floor(min / 60);
	const m = min % 60;
	if (h === 0) return `${m}m`;
	return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * Formats an instant in `zone`. With `today`, uses the relative day ("Today 20:41", "Yesterday 21:30",
 * "Tue, Dec 22 09:12"); without it, uses "Dec 22, 2026, 09:12".
 */
export function formatInstant(iso: string, zone: string, today?: LocalDate): string {
	const dt = instantInZone(iso, zone).setLocale(NAME_LOCALE);
	if (!dt.isValid) return iso;
	if (today === undefined) return dt.toFormat("MMM d, yyyy, HH:mm");
	return `${formatDate(formatLatin(dt, "yyyy-MM-dd"), today)} ${clockTimeOf(dt)}`;
}

/** "just now", "5 minutes ago", "2 hours ago", "3 days ago": how long before `nowMs` an instant was. */
export function formatAgo(thenMs: number, nowMs: number): string {
	const minutes = Math.floor(Math.max(0, nowMs - thenMs) / 60_000);
	if (minutes < 1) return "just now";
	const unit = (n: number, name: string) => `${plural(n, name)} ago`;
	if (minutes < 60) return unit(minutes, "minute");
	if (minutes < 1440) return unit(Math.floor(minutes / 60), "hour");
	return unit(Math.floor(minutes / 1440), "day");
}

/** A date and a time as entered: "YYYY-MM-DD" and "HH:mm", each "" for none. */
export interface DateInputs {
	date: string;
	time: string;
}

/** Splits a spec into the values of a date and a time input, in the display zone. */
export function specInputs(spec: DateSpec | null, zone: string): DateInputs {
	if (spec === null) return { date: "", time: "" };
	if (spec.kind === "date") return { date: spec.date, time: "" };
	const local = dateSpecDisplayLocal(spec, zone) ?? spec.local;
	return { date: wallDateOf(local), time: wallClockOf(local) };
}

/** Builds a spec from input values. A time makes it a timed value in the display zone. */
export function specFromInputs(date: string, time: string, zone: string): DateSpec | null {
	if (date === "") return null;
	if (time === "") return { kind: "date", date };
	return { kind: "datetime", local: `${date}T${time}`, tz: zone };
}

export { pad2 } from "../domain/time";

const WEEKDAY_INITIALS: Readonly<Record<WeekStart, string[]>> = {
	MO: ["M", "T", "W", "T", "F", "S", "S"],
	SU: ["S", "M", "T", "W", "T", "F", "S"],
	SA: ["S", "S", "M", "T", "W", "T", "F"],
};

/** Weekday initials in display order, from the week start: M T W T F S S for a Monday start. */
export function weekdayInitials(weekStart: WeekStart): string[] {
	return WEEKDAY_INITIALS[weekStart];
}

// -- Priority and row dates ----------------------------------------------------

export { PRIORITY_NAME } from "../domain/types";
/** The hue a priority takes: flag, checkbox border and fill. None has no hue. */
export const PRIORITY_HUE: Record<Priority, "red" | "yellow" | "blue" | null> = { 0: null, 1: "red", 2: "yellow", 3: "blue" };

export type DateTone = "overdue" | "today" | "tomorrow" | "later" | "none";

/**
 * The date a row or the details chip shows: the schedule, else the deadline. `schedule` is the effective
 * schedule (the current occurrence of a repeating task, whose own `scheduled` is null); without it the
 * task's own `scheduled` is used.
 */
export function dueSpecOf(task: Pick<Task, "scheduled" | "deadline">, schedule?: DateSpec | null): DateSpec | null {
	return (schedule === undefined ? task.scheduled : schedule) ?? task.deadline;
}

/** Color semantics of the design: overdue red, today blue, tomorrow orange, later faint. */
export function dateTone(spec: DateSpec | null, zone: string, today: LocalDate): DateTone {
	if (spec === null) return "none";
	return dayTone(dateSpecDate(spec, zone), today) ?? "later";
}

/**
 * A row's date: only the time when it is today and timed. Under a heading that names the spec's own day
 * (`groupDay`: a date group, Today), the day is not repeated: the time when timed, else nothing.
 */
export function rowDateText(spec: DateSpec, zone: string, today: LocalDate, groupDay: LocalDate | null = null): string {
	const local = dateSpecDisplayLocal(spec, zone);
	const day = dateSpecDate(spec, zone);
	if (day === groupDay) return local === null ? "" : wallClockOf(local);
	if (local !== null && day === today) return wallClockOf(local);
	return formatDateSpec(spec, zone, today);
}

/**
 * The details chip: "Today, 19:00 · 45m", or "No date". `opts.schedule` is the effective schedule and
 * `opts.repeat` the short rule text, so a repeating task reads "Fri, Oct 9 · every Fri".
 */
export function detailsDateText(
	task: Pick<Task, "scheduled" | "deadline" | "plannedDurationMin">,
	zone: string,
	today: LocalDate,
	opts: { schedule?: DateSpec | null; repeat?: string | null } = {},
): string {
	const spec = dueSpecOf(task, opts.schedule);
	const repeat = opts.repeat ?? null;
	const extras = [...(repeat === null ? [] : [repeat]), ...(task.plannedDurationMin === null ? [] : [formatDuration(task.plannedDurationMin)])];
	return [spec === null ? "No date" : formatDateSpec(spec, zone, today, ", "), ...extras].join(" · ");
}

/** The key of a list row: a Completed history row shares its task's id, so its date is part of the key. */
export function entryKey(entry: { task: Pick<Task, "id">; occurrence: { date: LocalDate } | null }): string {
	return entry.occurrence === null ? entry.task.id : `${entry.task.id}:${entry.occurrence.date}`;
}
