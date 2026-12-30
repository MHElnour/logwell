import { DateTime } from "luxon";
import { type QueryContext, isDayMissed, isDeadlineMissed, isOpenWork } from "./queries";
import { type ProjectedKind, projectOccurrences } from "./recurrence";
import { upcomingDates } from "./repeat";
import { isRepeatingTask } from "./repeatMoves";
import { compareTasksBySortKey } from "./tasks";
import { clamp } from "./text";
import { addDays, clockTimeOf, DAY_MIN, findOffsetChangeMs, monthStart, shiftMonth, yearMonthOf, dateOf, dateSpecDate, dateSpecDisplayLocal, dateSpecWallDate, dayNum, daysBetween, fmtMin, wallClockOf, wallDateOf, wallMinutesOf, wallMomentAt, wallTimeMs, weekStartOf, ZONE_SHIFT_DAYS } from "./time";
import type { DateSpec, ID, LocalDate, OccurrenceOverride, OccurrenceRecord, Task, WeekStart } from "./types";

// Calendar layout. Pure: the caller filters
// the tasks (trash, filter bar); everything here places what it is given.
//
// Grid model: every day column has 24 wall-clock hour rows. A block sits
// at its start's wall time in the display zone and is as tall as its elapsed
// planned duration, so a 60 minute task is 60 minutes tall on a DST day too.

/** Lives in ./types; re-exported for the importers of this module. */
export type { WeekStart } from "./types";

/** The 7 dates of the week that contains `anchor`. */
export function weekDays(anchor: LocalDate, weekStart: WeekStart): LocalDate[] {
	const first = weekStartOf(anchor, weekStart);
	return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

/**
 * The whole weeks that cover the month of `anchor`: as many rows as the month
 * needs (4 to 6; February 2026 with a Sunday start is exactly 4), and at least
 * `minWeeks`, with the weeks after it.
 */
export function monthGrid(anchor: LocalDate, weekStart: WeekStart, minWeeks = 0): LocalDate[][] {
	const month = yearMonthOf(anchor);
	const first = monthStart(month);
	const last = addDays(monthStart(shiftMonth(month, 1)), -1);
	const start = weekStartOf(first, weekStart);
	const rows = Math.max(minWeeks, Math.floor(daysBetween(start, last) / 7) + 1);
	return Array.from({ length: rows }, (_, r) => Array.from({ length: 7 }, (_, c) => addDays(start, r * 7 + c)));
}

export interface DayHours {
	date: LocalDate;
	lengthMin: number;
	skipped: { startMin: number; endMin: number } | null;
	repeated: { startMin: number; endMin: number } | null;
}

/**
 * The shape of one day's hour rows. Computed from the zone's UTC offsets,
 * not from a fixed clock time, so a 30 minute shift (Australia/Lord_Howe) works.
 */
export function dayHours(date: LocalDate, zone: string): DayHours {
	const start = DateTime.fromISO(date, { zone }).startOf("day");
	if (!start.isValid) throw new RangeError(`Invalid date ${date} or zone ${zone}`);
	const next = start.plus({ days: 1 }).startOf("day");
	const lengthMin = Math.round((next.toMillis() - start.toMillis()) / 60_000);
	// startOf("day") lands after a gap that covers local midnight.
	const startWall = start.hour * 60 + start.minute;
	let skipped: DayHours["skipped"] = startWall > 0 ? { startMin: 0, endMin: startWall } : null;
	let repeated: DayHours["repeated"] = null;

	const before = start.offset;
	const after = next.offset;
	if (before !== after) {
		// The first elapsed minute with the new offset; offsets are monotonic within a day.
		const startMs = start.toMillis();
		const hi = Math.round((findOffsetChangeMs(zone, startMs, next.toMillis(), 60_000) - startMs) / 60_000);
		// hi === lengthMin: the transition is the end of the day (the gap swallows the next
		// local midnight, so `next` is the first instant after the gap). This day is a plain
		// 24 h one; the gap belongs to the next day, which reports it from 00:00.
		if (hi < lengthMin) {
			const shift = after - before;
			const transitionWall = startWall + hi;
			if (shift > 0) skipped = { startMin: transitionWall, endMin: transitionWall + shift };
			else repeated = { startMin: transitionWall + shift, endMin: transitionWall };
		}
	}
	return { date, lengthMin, skipped, repeated };
}

export interface CalendarContext {
	zone: string;
	today: LocalDate;
	/** ISO instant. */
	now: string;
	/** The "Week starts on" setting; weekly repeats with an interval count weeks from it. */
	weekStart: WeekStart;
	/** The occurrence records by task (indexOccurrenceRecords), for the projection of repeating tasks. */
	records: ReadonlyMap<ID, readonly OccurrenceRecord[]>;
	/** What the days of repeating tasks have of their own, by task (indexOccurrenceRecords): a day with a note always shows. */
	overrides: ReadonlyMap<ID, readonly OccurrenceOverride[]>;
	/** The reader of the moved dates of a repeating task: each is placed on the day it was moved to. */
	movesOf: QueryContext["movesOf"];
	/** The reader behind `noteOf`, for the note icon of an occurrence; the layout does not use it. */
	note?: QueryContext["note"];
}

/** On the entry of a task's scheduled day when its deadline is that same day; null when it is not, or there is none. */
type OwnDeadline = { missed: boolean } | null;

/**
 * What an entry stands for is its `occurrence`. null for a plain task. A repeating task shows each occurrence: the
 * "current" one (the next to do), "future" ones after it, and "done" ones (struck through like a completed
 * task), which a task that no longer repeats keeps. Skipped occurrences are never shown, so "skipped" does not occur in a layout. "missed" is a date
 * left open that a later one took over from: drawn like a future occurrence with the overdue tint. "noted" is a date
 * that is no occurrence (any more) and shows for its own note: nothing is left to do on it, so it is never past.
 */
export type AllDayEntry =
	| { kind: "date"; task: Task; date: LocalDate; past: boolean; occurrence: ProjectedKind | null; day: LocalDate | null; deadline: OwnDeadline }
	| { kind: "deadline"; task: Task; date: LocalDate; missed: boolean; occurrence: null; day: null };

export interface TimedSegment {
	task: Task;
	date: LocalDate;
	startMin: number;
	endMin: number;
	durationMin: number;
	noDuration: boolean;
	continued: boolean;
	past: boolean;
	/** See AllDayEntry. */
	occurrence: ProjectedKind | null;
	/** The occurrence's own date, which the display zone or midnight can put on another `date`; null for a plain task. */
	day: LocalDate | null;
	/** Never on the continued part of a block: the scheduled day is the one it starts on. */
	deadline: OwnDeadline;
	/**
	 * "HH:mm" in the display zone: the real end (start instant plus the planned elapsed duration, 30
	 * minutes when none) of the whole block, the same on both halves of a split block. On a DST day
	 * this differs from `startMin + durationMin` as wall-clock arithmetic.
	 */
	endLocal: string;
	/** Its place among the columns of its group, a run of overlapping blocks. */
	column: number;
	/** How many columns its group has. */
	columns: number;
}

/** A block that the week draws. */
export interface DrawnBlock {
	segment: TimedSegment;
	/** How many columns share the width: those of its group, or of a crowded group the drawn ones. */
	columns: number;
	/** Its group has more columns than the day draws: the drawn ones leave room for the "+k" of a FoldedWindow. */
	isCrowded: boolean;
}

/** One "+k" of the week: the blocks of a crowded group that start less than an hour after the first of them. */
export interface FoldedWindow {
	date: LocalDate;
	/** The start of its first block. */
	startMin: number;
	/** All of them, the drawn ones too, in the order of the day. */
	segments: TimedSegment[];
	/** Those of them that are not drawn; at least 1. */
	folded: TimedSegment[];
}

export type DayItem = DrawnBlock | FoldedWindow;

export interface WeekLayout {
	days: LocalDate[];
	allDay: Map<LocalDate, AllDayEntry[]>;
	timed: Map<LocalDate, TimedSegment[]>;
	/** The blocks of `timed` in their groups, for `dayItems`. */
	groups: Map<LocalDate, TimedSegment[][]>;
	hours: DayHours[];
}

const DEFAULT_DURATION_MIN = 30;

/** The planned minutes of a task, or null when absent or not above 0. */
export function plannedDurationOf(minutes: number | null): number | null {
	return minutes !== null && minutes > 0 ? minutes : null;
}

/** How long a timed task takes on a calendar: its planned minutes, or 30 without any. */
export function calendarDurationOf(minutes: number | null): number {
	return plannedDurationOf(minutes) ?? DEFAULT_DURATION_MIN;
}

/** The days a block of a planned length can reach past its first: its whole days, plus one for the split of the first. */
function extraDaysOf(durationMin: number | null): number {
	const planned = plannedDurationOf(durationMin);
	return planned === null ? 0 : Math.ceil(planned / DAY_MIN) + 1;
}

/** The most columns a group is drawn with in full, and how many are drawn of a group with more. */
const COLUMN_LIMITS = { wide: { full: 4, crowded: 3 }, narrow: { full: 2, crowded: 1 } };
/** How long after its first block a "+k" still takes in others. */
const FOLD_MIN = 60;
const NO_RECORDS: readonly OccurrenceRecord[] = [];

function compareAllDay(a: AllDayEntry, b: AllDayEntry): number {
	if (a.kind !== b.kind) return a.kind === "date" ? -1 : 1;
	return compareTasksBySortKey(a.task, b.task);
}

function compareSegments(a: TimedSegment, b: TimedSegment): number {
	if (a.startMin !== b.startMin) return a.startMin - b.startMin;
	const la = a.endMin - a.startMin;
	const lb = b.endMin - b.startMin;
	if (la !== lb) return lb - la;
	return compareTasksBySortKey(a.task, b.task);
}

/**
 * Greedy interval colouring over segments sorted by start. A cluster is
 * a run of segments connected by overlaps; end == start does not overlap.
 */
function assignColumns(sorted: TimedSegment[]): TimedSegment[][] {
	const groups: TimedSegment[][] = [];
	let cluster: TimedSegment[] = [];
	let columnEnds: number[] = [];
	let clusterEnd = -1;
	const close = (): void => {
		for (const s of cluster) s.columns = columnEnds.length;
		if (cluster.length > 0) groups.push(cluster);
		cluster = [];
		columnEnds = [];
	};
	for (const s of sorted) {
		if (cluster.length > 0 && s.startMin >= clusterEnd) close();
		let col = columnEnds.findIndex((end) => end <= s.startMin);
		if (col === -1) {
			col = columnEnds.length;
			columnEnds.push(s.endMin);
		} else {
			columnEnds[col] = s.endMin;
		}
		s.column = col;
		clusterEnd = cluster.length === 0 ? s.endMin : Math.max(clusterEnd, s.endMin);
		cluster.push(s);
	}
	close();
	return groups;
}

/**
 * What the week draws of a day, in its order: every block, and of a crowded group the first columns and a "+k" for the
 * rest of each window, after the blocks that start with it. A narrow day folds sooner; the windows are the same.
 */
export function dayItems(groups: readonly TimedSegment[][], isNarrow: boolean): DayItem[] {
	const limits = isNarrow ? COLUMN_LIMITS.narrow : COLUMN_LIMITS.wide;
	const items: DayItem[] = [];
	for (const group of groups) {
		const isCrowded = group[0]!.columns > limits.full;
		const columns = isCrowded ? limits.crowded : group[0]!.columns;
		for (let from = 0; from < group.length; ) {
			const { date, startMin } = group[from]!;
			let to = from;
			while (to < group.length && group[to]!.startMin < startMin + FOLD_MIN) to++;
			const segments = group.slice(from, to);
			const folded = segments.filter((s) => s.column >= columns);
			const drawn = segments.filter((s) => s.column < columns).map((segment) => ({ segment, columns, isCrowded }));
			const first = drawn.filter((b) => b.segment.startMin === startMin);
			items.push(...first);
			if (folded.length > 0) items.push({ date, startMin, segments, folded });
			items.push(...drawn.slice(first.length));
			from = to;
		}
	}
	return items;
}

/**
 * Places tasks on the visible days. Tasks and subtasks are treated alike.
 * - `past`: a date-only entry is past when its date is before today; a
 *   timed entry is past when the end instant of the whole block (start plus
 *   duration, 30 minutes when none) is before `now`, so both halves of a split
 *   block agree. Completed tasks are never past or missed (the flag is a
 *   warning about open work).
 * - A timed task contributes to every visible day it covers, including the
 *   continued part of a block that started before the first visible day.
 * - A deadline on the scheduled day (both in the display zone) goes on that day's entry; any other deadline is an
 *   all-day entry of its own.
 */
export function layoutWeek(tasks: Iterable<Task>, days: LocalDate[], ctx: CalendarContext): WeekLayout {
	const allDay = new Map<LocalDate, AllDayEntry[]>();
	const timed = new Map<LocalDate, TimedSegment[]>();
	const groups = new Map<LocalDate, TimedSegment[][]>();
	for (const d of days) {
		allDay.set(d, []);
		timed.set(d, []);
	}
	const hours = days.map((d) => dayHours(d, ctx.zone));
	if (days.length === 0) return { days, allDay, timed, groups, hours };

	let minDay = days[0] as LocalDate;
	let maxDay = minDay;
	for (const d of days) {
		if (d < minDay) minDay = d;
		if (d > maxDay) maxDay = d;
	}
	const nowMs = DateTime.fromISO(ctx.now).toMillis();
	const queryCtx = { today: ctx.today, zone: ctx.zone, upcomingDays: 0, weekStart: ctx.weekStart, movesOf: ctx.movesOf };
	// Cheap pre-check for tasks far outside the visible days (most of a large store): compare the
	// stored date, with no Luxon call, before doing any zone math.
	const minNum = dayNum(minDay) - ZONE_SHIFT_DAYS;
	const maxNum = dayNum(maxDay) + ZONE_SHIFT_DAYS;

	// A timed block may start before the first day and still cover it: widen the lower bound by the
	// whole days of its duration (plus one for the split of the first day).
	const inRange = (local: string, durationMin: number | null): boolean => {
		const n = dayNum(local);
		return n <= maxNum && n + extraDaysOf(durationMin) >= minNum;
	};

	// Places one scheduled value: a plain task's own, or one occurrence of a repeating task. Returns the entry of its
	// own day, when that day is visible.
	const place = (task: Task, scheduled: DateSpec, occurrence: ProjectedKind | null, day: LocalDate | null): Exclude<AllDayEntry, { kind: "deadline" }> | TimedSegment | null => {
		let own: TimedSegment | null = null;
		// Open work only: a completed task, or a done occurrence or a note's day of a series that goes on, is never past.
		const done = occurrence === "done" || occurrence === "noted";
		if (scheduled.kind === "date") {
			const list = allDay.get(scheduled.date);
			if (list === undefined) return null;
			const entry = { kind: "date" as const, task, date: scheduled.date, past: isDayMissed(task, scheduled.date, ctx, done), occurrence, day, deadline: null };
			list.push(entry);
			return entry;
		}
		if (inRange(scheduled.local, task.plannedDurationMin)) {
			const startMs = wallTimeMs(scheduled.local, scheduled.tz);
			// In the display zone itself the stored wall time is the answer, also in a skipped hour.
			const shown = scheduled.tz === ctx.zone && !Number.isNaN(startMs) ? { date: wallDateOf(scheduled.local), minute: wallMinutesOf(scheduled.local) } : wallMomentAt(startMs, ctx.zone);
			if (shown !== null && shown.date <= maxDay) {
				const { date: startDate, minute: startMin } = shown;
				const planned = plannedDurationOf(task.plannedDurationMin);
				const noDuration = planned === null;
				const durationMin = calendarDurationOf(planned);
				// Segment i covers day startDate + i: the rest of the first day, then whole days.
				const firstLen = Math.min(durationMin, DAY_MIN - startMin);
				const count = 1 + Math.ceil(Math.max(0, durationMin - firstLen) / DAY_MIN);
				const lo = startDate >= minDay ? 0 : dayNum(minDay) - dayNum(startDate);
				let hi = count - 1;
				if (hi > 0) hi = Math.min(hi, dayNum(maxDay) - dayNum(startDate));
				let past = false;
				let endLocal: string | null = null;
				for (let i = lo; i <= hi; i++) {
					const date = i === 0 ? startDate : dateOf(dayNum(startDate) + i);
					const list = timed.get(date);
					if (list === undefined) continue;
					if (endLocal === null) {
						// Elapsed arithmetic on the instant, so DST days come out right.
						const endMs = startMs + durationMin * 60_000;
						past = isOpenWork(task, done) && endMs < nowMs;
						endLocal = fmtMin(wallMomentAt(endMs, ctx.zone)?.minute ?? startMin + durationMin);
					}
					const from = i === 0 ? startMin : 0;
					const length = i === 0 ? firstLen : Math.min(DAY_MIN, durationMin - firstLen - DAY_MIN * (i - 1));
					const segment: TimedSegment = {
						task,
						date,
						startMin: from,
						endMin: from + length,
						durationMin,
						noDuration,
						continued: i > 0,
						past,
						occurrence,
						day,
						deadline: null,
						endLocal,
						column: 0,
						columns: 1,
					};
					list.push(segment);
					if (i === 0) own = segment;
				}
			}
		}
		return own;
	};

	for (const task of tasks) {
		// A plain task, or one that keeps its own repeat: its own schedule. The one raw read of `scheduled` here, because nothing is derived.
		const own = task.recurrence === null && task.scheduled !== null ? place(task, task.scheduled, null, null) : null;
		if (isRepeatingTask(task)) {
			// The coming dates of its rule, as a preview: each is named by its date there, wherever the task is now.
			const last = dateOf(maxNum);
			for (const spec of upcomingDates(task.repeat, ctx, dateOf(minNum - extraDaysOf(task.plannedDurationMin)))) {
				const date = dateSpecWallDate(spec);
				if (date > last) break;
				place(task, spec, "future", date);
			}
		}
		const records = ctx.records.get(task.id) ?? NO_RECORDS;
		const overrides = ctx.overrides.get(task.id);
		if (task.recurrence !== null || records.length > 0 || overrides !== undefined) {
			// Every occurrence in range; of a task that no longer repeats, the days it keeps, also beside its own entry.
			// The window is widened like the zone pre-check and a timed block that started before the first day; a
			// skipped occurrence is not shown.
			const from = dateOf(minNum - extraDaysOf(task.plannedDurationMin));
			const to = dateOf(maxNum);
			for (const o of projectOccurrences(task, records, from, to, ctx, overrides)) {
				if (o.kind !== "skipped") place(task, o.spec, o.kind, o.date);
			}
		}
		const deadline = task.deadline;
		if (deadline !== null && (deadline.kind === "date" || inRange(deadline.local, null))) {
			const date = dateSpecDate(deadline, ctx.zone);
			const list = allDay.get(date);
			if (list === undefined) continue;
			const missed = isDeadlineMissed(task, queryCtx);
			if (own?.date === date) own.deadline = { missed };
			else list.push({ kind: "deadline", task, date, missed, occurrence: null, day: null });
		}
	}

	for (const list of allDay.values()) list.sort(compareAllDay);
	for (const [date, list] of timed) {
		list.sort(compareSegments);
		groups.set(date, assignColumns(list));
	}
	return { days, allDay, timed, groups, hours };
}

export interface MonthCell {
	date: LocalDate;
	inMonth: boolean;
	count: number;
	shown: (AllDayEntry | TimedSegment)[];
	more: number;
}

/**
 * Month cells. Each cell counts its distinct entries: date entries, timed
 * blocks (by their start day; the continued half of a block that crossed
 * midnight is the same entry) and deadlines on a day of their own. Titles are shown in that order.
 */
export function layoutMonth(
	tasks: Iterable<Task>,
	grid: LocalDate[][],
	month: string,
	ctx: CalendarContext,
	maxTitles = 3,
): MonthCell[][] {
	const layout = layoutWeek(tasks, grid.flat(), ctx);
	return grid.map((row) =>
		row.map((date) => {
			const allDay = layout.allDay.get(date) ?? [];
			const entries: (AllDayEntry | TimedSegment)[] = [
				...allDay.filter((e) => e.kind === "date"),
				...(layout.timed.get(date) ?? []).filter((s) => !s.continued),
				...allDay.filter((e) => e.kind === "deadline"),
			];
			const shown = entries.slice(0, Math.max(0, maxTitles));
			return {
				date,
				inMonth: date.startsWith(month),
				count: entries.length,
				shown,
				more: entries.length - shown.length,
			};
		}),
	);
}

// Drag helpers. Pure: the UI turns the pointer into a day delta and a minute delta (or
// a target date and slot); these build the value to store. Timed results are always local wall time
// in the display zone (a task stored in another zone is re-anchored); the task service then
// resolves DST gaps and reports the warning.

const DRAG_SNAP_MIN = 15;
const LAST_SLOT_MIN = DAY_MIN - DRAG_SNAP_MIN;

const snapSlot = (min: number): number => clamp(Math.floor(min / DRAG_SNAP_MIN + 0.5) * DRAG_SNAP_MIN, 0, LAST_SLOT_MIN);

const wallAt = (date: LocalDate, min: number): string => `${date}T${fmtMin(min)}`;

/** A timed value at `minute` of `date` in `zone`, snapped to 15 minutes and clamped to 00:00..23:45. */
export function slotSpec(date: LocalDate, minute: number, zone: string): DateSpec {
	return { kind: "datetime", local: wallAt(date, snapSlot(minute)), tz: zone };
}

/**
 * The start of a timed value moved by whole days and minutes, seen in the display zone, then
 * snapped and clamped inside the target day. Null for a date-only value (use `moveToDate`).
 */
export function moveTimed(spec: DateSpec, zone: string, dayDelta: number, minuteDelta: number): DateSpec | null {
	const shown = dateSpecDisplayLocal(spec, zone);
	if (shown === null) return null;
	return slotSpec(addDays(wallDateOf(shown), dayDelta), wallMinutesOf(shown) + minuteDelta, zone);
}

/** Month view and all-day cells. Date-only stays date-only; a timed value keeps its time of day in the display zone. */
export function moveToDate(spec: DateSpec, date: LocalDate, zone: string): DateSpec {
	if (spec.kind === "date") return { kind: "date", date };
	const shown = dateSpecDisplayLocal(spec, zone) ?? spec.local;
	return { kind: "datetime", local: `${date}T${wallClockOf(shown)}`, tz: zone };
}

/** True when `next` is the value `current` already shows (same date, or same wall time in the display zone): a no-op drop. */
export function moveSameMoment(current: DateSpec | null, next: DateSpec, zone: string): boolean {
	if (current === null || current.kind !== next.kind) return false;
	if (current.kind === "date" && next.kind === "date") return current.date === next.date;
	return dateSpecDisplayLocal(current, zone) === dateSpecDisplayLocal(next, zone);
}

/**
 * The planned duration after dragging the bottom edge to `rawEndMin` (minutes since midnight of
 * the start day): end snapped to 15 minutes, at least 15 minutes long, at most up to 24:00.
 * Not `clamp`: when the start is within 15 minutes of 24:00 the end stops at 24:00 (a shorter
 * block), so the day end wins over the 15-minute minimum; `clamp` would let the minimum win.
 */
export function resizedDuration(startMin: number, rawEndMin: number): number {
	const snapped = Math.floor(rawEndMin / DRAG_SNAP_MIN + 0.5) * DRAG_SNAP_MIN;
	const end = Math.min(DAY_MIN, Math.max(startMin + DRAG_SNAP_MIN, snapped));
	return end - startMin;
}

/** "10:15–11:00" for a drag ghost: the real end, so a DST day is right. Just the start when there is no duration. */
export function slotRange(local: string, durationMin: number | null, zone: string): string {
	const start = wallClockOf(local);
	const planned = plannedDurationOf(durationMin);
	if (planned === null) return start;
	const end = DateTime.fromISO(local, { zone }).plus({ minutes: planned });
	return `${start}–${end.isValid ? clockTimeOf(end) : fmtMin((wallMinutesOf(local) + planned) % DAY_MIN)}`;
}
