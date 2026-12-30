import { DateTime, IANAZone } from "luxon";
import type { Clock } from "./ports";
import type { DateSpec, Instant, LocalDate, LocalDateTime, TimedDateSpec, WeekStart } from "./types";

// Time rules. Date-only values stay "YYYY-MM-DD" and
// are never turned into instants. Timed values are wall time plus an IANA
// zone; Luxon does every conversion.

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
/** Luxon format of a LocalDateTime wall time. */
const LOCAL_FORMAT = "yyyy-MM-dd'T'HH:mm";

// Luxon writes numbers in the device language's digits ("٢٠٢٦" on an Arabic (Egypt) device) unless told otherwise.
const LATIN_DIGITS = { numberingSystem: "latn" } as const;

/**
 * `dt` in a Luxon format, written with the digits 0 to 9 whatever language the device is set to (#100). Every format
 * with numbers goes through it: a stored or compared value would no longer read as a date, a shown one would mix scripts.
 * A `utcDay` or `NAME_LOCALE` date needs none: its English locale writes 0 to 9.
 */
export function formatLatin(dt: DateTime, format: string): string {
	return dt.toFormat(format, LATIN_DIGITS);
}

/** ISO text without its "-" and ":", the compact form of calendar files and backup file names. */
export function compactIso(iso: string): string {
	return iso.replace(/[-:]/g, "");
}

/** The clock time of `dt` in its own zone as "HH:mm". */
export function clockTimeOf(dt: DateTime): string {
	return formatLatin(dt, "HH:mm");
}

/** The wall time of `dt` as a LocalDateTime, "2026-10-12T10:00". */
export function wallTimeOf(dt: DateTime): LocalDateTime {
	return formatLatin(dt, LOCAL_FORMAT);
}

/** The date of a stored wall time: "2026-10-12" of "2026-10-12T10:00". */
export function wallDateOf(local: string): LocalDate {
	return local.slice(0, 10);
}

/** The "HH:mm" clock time of a stored wall time: "10:00" of "2026-10-12T10:00". */
export function wallClockOf(local: string): string {
	return local.slice(11, 16);
}

/** Minutes since midnight of a stored wall time: 600 for "2026-10-12T10:00". */
export function wallMinutesOf(local: string): number {
	return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
}

/** Minutes in a calendar day (a wall-clock day, whatever its DST length). */
export const DAY_MIN = 1440;

const DECIMAL_DIGIT_RE = /\p{Nd}/u;
const OTHER_DIGITS_RE = /(?![0-9])\p{Nd}/gu;

/**
 * `text` with the digits of other scripts ("٥", "۵", "৫") as 0 to 9, and nothing else changed. Unicode encodes each
 * script's digits as one run from 0 to 9, so a digit's value is its place in its run.
 */
export function latinDigits(text: string): string {
	return text.replace(OTHER_DIGITS_RE, (digit) => {
		const code = digit.codePointAt(0) ?? 0;
		let place = 0;
		while (DECIMAL_DIGIT_RE.test(String.fromCodePoint(code - place - 1))) place++;
		return String(place % 10);
	});
}

// Luxon's IANAZone.isValidZone builds an Intl.DateTimeFormat on every call (187 ms for 50,000 tasks at load).
// A zone name is either known to Intl or not for the life of the process, so the answer is cached.
const ZONE_CACHE_MAX = 2048;
const zoneValidity = new Map<string, boolean>();

/**
 * A zone said as its place, the last part of its name: "America/New_York" is "New York". A zone that is only a number
 * of hours from UTC is said as that: "Etc/UTC" is "UTC", and "Etc/GMT+3" is "UTC-3", since those names count the hours
 * west of UTC.
 */
export function zoneName(zone: string): string {
	const place = zone.split("/").pop() ?? zone;
	const hours = /^(?:UTC|GMT)(?:([+-])(\d+))?$/.exec(place);
	if (hours === null) return place.replace(/_/g, " ");
	const n = Number(hours[2] ?? 0);
	return n === 0 ? "UTC" : `UTC${hours[1] === "+" ? "-" : "+"}${n}`;
}

export function isValidZone(zone: string): boolean {
	if (zone.length === 0) return false;
	const known = zoneValidity.get(zone);
	if (known !== undefined) return known;
	const valid = IANAZone.isValidZone(zone);
	// Bounded: names come from files and settings, so an endless stream of bad ones must not grow the map.
	if (zoneValidity.size >= ZONE_CACHE_MAX) zoneValidity.clear();
	zoneValidity.set(zone, valid);
	return valid;
}

/**
 * A real "YYYY-MM-DD" day in years 0000 to 9999: the one date-only validator. Plain arithmetic, no
 * Luxon, because a load checks every stored date (20,000 check-ins and more).
 */
export function isValidLocalDate(value: unknown): value is LocalDate {
	return typeof value === "string" && LOCAL_DATE_RE.test(value) && dateOf(dayNum(value)) === value;
}

/** A stored instant: a non-empty string that Date.parse reads. */
export function isInstant(value: unknown): value is Instant {
	return typeof value === "string" && value.length > 0 && !Number.isNaN(Date.parse(value));
}

function isValidLocalDateTime(value: string): value is LocalDateTime {
	return LOCAL_DATE_TIME_RE.test(value) && DateTime.fromISO(value, { zone: "UTC" }).isValid;
}

export function isValidDateSpec(spec: unknown): spec is DateSpec {
	if (typeof spec !== "object" || spec === null) return false;
	const s = spec as Record<string, unknown>;
	if (s.kind === "date") return typeof s.date === "string" && isValidLocalDate(s.date);
	if (s.kind === "datetime") {
		return (
			typeof s.local === "string" &&
			isValidLocalDateTime(s.local) &&
			typeof s.tz === "string" &&
			isValidZone(s.tz)
		);
	}
	return false;
}

/** Whether two schedule values name the same moment: same kind, same date, or same local time and zone. */
export function sameDateSpec(a: DateSpec | null, b: DateSpec | null): boolean {
	if (a === b) return true;
	if (a === null || b === null || a.kind !== b.kind) return false;
	return a.kind === "date" ? a.date === (b as typeof a).date : a.local === (b as typeof a).local && a.tz === (b as typeof a).tz;
}

/** Today's date in the given zone. */
export function todayIn(zone: string, clock: Clock): LocalDate {
	return DateTime.fromJSDate(clock.now(), { zone }).toISODate() ?? "";
}

/** The ISO string of an epoch time in milliseconds. */
export function instantOf(ms: number): Instant {
	return new Date(ms).toISOString();
}

/** The current instant on the clock, floored to the whole minute ("…T10:42:00.000Z"). */
export function minuteInstant(clock: Clock): Instant {
	return instantOf(Math.floor(clock.now().getTime() / 60_000) * 60_000);
}

/** The instant `ms` from now on the clock, as an ISO string; negative `ms` is in the past. */
export function instantFromNow(clock: Clock, ms: number): Instant {
	return new Date(clock.now().getTime() + ms).toISOString();
}

/** A number as two digits, "07". */
export function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

/** Minutes from midnight as HH:mm; 24:00 and beyond wrap to the next day's clock. */
export function fmtMin(min: number): string {
	const m = ((min % 1440) + 1440) % 1440;
	return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

/** The language of month and weekday names: English everywhere, whatever the device is set to. */
export const NAME_LOCALE = "en";

/** A date at midnight UTC with English names, for formatting ("Oct 9", "Friday"); UTC, so no day shifts. Accepts "YYYY-MM" too. */
export function utcDay(date: string): DateTime {
	return DateTime.fromISO(date, { zone: "UTC", locale: NAME_LOCALE });
}

export function addDays(date: LocalDate, days: number): LocalDate {
	return DateTime.fromISO(date, { zone: "UTC" }).plus({ days }).toISODate() ?? date;
}

export function daysBetween(from: LocalDate, to: LocalDate): number {
	const a = DateTime.fromISO(from, { zone: "UTC" });
	const b = DateTime.fromISO(to, { zone: "UTC" });
	return Math.round(b.diff(a, "days").days);
}

export type WallTimeWarning = "dst-gap" | "dst-ambiguous";

export interface ResolvedWallTime {
	/** The wall time that will be stored. Differs from the input only in a DST gap. */
	local: LocalDateTime;
	warning: WallTimeWarning | null;
}

/**
 * Resolves a wall time in a zone.
 * - A time inside a spring-forward gap moves to the first valid time.
 * - A repeated fall-back time is stored as typed and means the first of the
 *   two (`wallTimeToDateTime`); this only adds the warning.
 */
export function resolveWallTime(local: LocalDateTime, tz: string): ResolvedWallTime {
	const dt = DateTime.fromISO(local, { zone: tz });
	if (!dt.isValid) throw new RangeError(`Invalid wall time ${local} in ${tz}`);
	const roundTrip = wallTimeOf(dt);
	if (roundTrip !== local) {
		return { local: roundTrip, warning: "dst-gap" };
	}
	const offsets = dt.getPossibleOffsets();
	return { local, warning: offsets.length > 1 ? "dst-ambiguous" : null };
}

/**
 * A wall time as a moment in its zone. A time in the hour that happens twice when the clock goes back is the first of
 * the two: Luxon alone picks the one with the offset the zone has today, so the answer would change with the season.
 */
export function wallTimeToDateTime(local: LocalDateTime, tz: string): DateTime {
	const dt = DateTime.fromISO(local, { zone: tz });
	// Only a time soon after the clock went back can be the second one; looking for the first costs more than the reading.
	const wentBack = dt.isValid && dt.zone.offset(dt.toMillis() - DAY_MS) > dt.offset;
	return wentBack ? (dt.getPossibleOffsets()[0] ?? dt) : dt;
}

// Conversions between zones. Luxon's zone math (Intl formatting per call) was 40% of a
// save at 50,000 tasks. Both functions are pure, so:
//  - a stored zone equal to the display zone needs no conversion: the wall time is the answer, unless it lies in a
//    spring-forward gap (Luxon moves it forward). A day on which the zone's offset is constant over the whole window
//    its wall times can map to has no gap and no fold, so there the wall time is exact. That is decided once per
//    (zone, day) and cached; any other day takes the Luxon path;
//  - every other conversion is memoized by (wall time, zone, display zone).
// Only IANA names that Intl accepts are cached or fast-pathed; "local", "system" and fixed offsets follow the device
// and always go through Luxon.

const DAY_CACHE_MAX = 32_768;
const CONVERSION_CACHE_MAX = 65_536;
const HOUR_MS = 3_600_000;

interface Converted {
	date: LocalDate;
	local: LocalDateTime;
}

/**
 * (zone|day) -> the zone's UTC offset in minutes when it is the same from 36 h before the day to 60 h after it, else
 * null (also for a day that does not exist and for an offset with seconds, as some zones had long ago).
 */
const steadyDays = new Map<string, number | null>();
const conversions = new Map<string, Converted>();
/** (zone|instant) -> the instant's local day in the zone, or null when it does not parse. */
const instantDays = new Map<string, LocalDate | null>();
/** (zone|fromYear|toYear) -> offset changes over those years. */
const zoneTransitionCache = new Map<string, readonly ZoneTransition[]>();

/** Empties the zone, day and conversion caches (tests). */
export function resetTimeCaches(): void {
	zoneValidity.clear();
	steadyDays.clear();
	conversions.clear();
	instantDays.clear();
	zoneTransitionCache.clear();
}

export function timeCacheSizes(): { zones: number; days: number; conversions: number; instantDays: number; transitions: number } {
	return { zones: zoneValidity.size, days: steadyDays.size, conversions: conversions.size, instantDays: instantDays.size, transitions: zoneTransitionCache.size };
}

function steadyOffset(date: string, tz: string): number | null {
	const key = `${tz}|${date}`;
	const known = steadyDays.get(key);
	if (known !== undefined) return known;
	const steady = computeSteadyDay(date, tz);
	if (steadyDays.size >= DAY_CACHE_MAX) steadyDays.clear();
	steadyDays.set(key, steady);
	return steady;
}

function computeSteadyDay(date: string, tz: string): number | null {
	const y = Number(date.slice(0, 4));
	const m = Number(date.slice(5, 7));
	const d = Number(date.slice(8, 10));
	// setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999.
	const start = new Date(0);
	start.setUTCFullYear(y, m - 1, d);
	if (start.getUTCFullYear() !== y || start.getUTCMonth() !== m - 1 || start.getUTCDate() !== d) return null;
	const zone = IANAZone.create(tz);
	const first = zone.offset(start.getTime() - 36 * HOUR_MS);
	if (!Number.isInteger(first)) return null;
	// Every 12 h up to 60 h after midnight: a wall time of the day maps to an instant at most 36 h from its midnight.
	for (let h = -24; h <= 60; h += 12) if (zone.offset(start.getTime() + h * HOUR_MS) !== first) return null;
	return first;
}

/** The UTC offset in minutes of `local` in `tz` when it is certainly itself there (no gap, no fold, a real calendar time), else null. */
function exactOffset(local: string, tz: string): number | null {
	if (!LOCAL_DATE_TIME_RE.test(local) || !isValidZone(tz)) return null;
	if (Number(local.slice(11, 13)) > 23 || Number(local.slice(14, 16)) > 59) return null;
	return steadyOffset(wallDateOf(local), tz);
}

/** `wallTimeToDateTime(local, tz).toMillis()` without Luxon on most days; NaN when the time or the zone is not valid. */
export function wallTimeMs(local: LocalDateTime, tz: string): number {
	const offset = exactOffset(local, tz);
	if (offset === null) return wallTimeToDateTime(local, tz).toMillis();
	return dayNum(local) * DAY_MS + (wallMinutesOf(local) - offset) * 60_000;
}

/** The date and the minute of the day that a time in ms shows in `zone`, without Luxon on most days; null when either is not valid. */
export function wallMomentAt(ms: number, zone: string): { date: LocalDate; minute: number } | null {
	if (Number.isNaN(ms)) return null;
	const offset = isValidZone(zone) ? steadyOffset(dateOf(Math.floor(ms / DAY_MS)), zone) : null;
	if (offset === null) {
		const dt = DateTime.fromMillis(ms, { zone });
		return dt.isValid ? { date: wallDateOf(wallTimeOf(dt)), minute: dt.hour * 60 + dt.minute } : null;
	}
	const wallMs = ms + offset * 60_000;
	const day = Math.floor(wallMs / DAY_MS);
	return { date: dateOf(day), minute: Math.floor((wallMs - day * DAY_MS) / 60_000) };
}

function convert(spec: TimedDateSpec, displayZone: string): Converted {
	const cacheable = isValidZone(spec.tz) && isValidZone(displayZone);
	const key = cacheable ? `${spec.local}|${spec.tz}|${displayZone}` : "";
	if (cacheable) {
		const known = conversions.get(key);
		if (known !== undefined) return known;
	}
	const dt = wallTimeToDateTime(spec.local, spec.tz).setZone(displayZone);
	const result: Converted = { date: dt.toISODate() ?? wallDateOf(spec.local), local: wallTimeOf(dt) };
	if (cacheable) {
		if (conversions.size >= CONVERSION_CACHE_MAX) conversions.clear();
		conversions.set(key, result);
	}
	return result;
}

/**
 * An instant as a DateTime in `zone`: ISO text with "Z" or an offset (a stored instant, a TickTick date). Invalid when
 * the text or the zone is. One Luxon parse: cache the result when it is read per task.
 */
export function instantInZone(instant: string, zone: string): DateTime {
	return DateTime.fromISO(instant, { setZone: true }).setZone(zone);
}

/**
 * The local day an instant falls on in `zone`, or null when the instant does not parse. Memoized for IANA
 * names, like `convert`: the Completed group asks for it once per completed task on every render.
 */
export function instantDay(instant: Instant, zone: string): LocalDate | null {
	const cacheable = isValidZone(zone);
	const key = cacheable ? `${zone}|${instant}` : "";
	if (cacheable) {
		const known = instantDays.get(key);
		if (known !== undefined) return known;
	}
	const dt = instantInZone(instant, zone);
	const day = dt.isValid ? dt.toISODate() : null;
	if (cacheable) {
		if (instantDays.size >= CONVERSION_CACHE_MAX) instantDays.clear();
		instantDays.set(key, day);
	}
	return day;
}

/** The UTC calendar day of an instant (a Date or ISO text), or null when it does not parse; uncached, for per-save and per-export paths. */
export function utcDateOf(at: Date | Instant): LocalDate | null {
	const ms = typeof at === "string" ? Date.parse(at) : at.getTime();
	return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}

/** The calendar date a spec is written with, in its own zone. */
export function dateSpecWallDate(spec: DateSpec): LocalDate {
	return spec.kind === "date" ? spec.date : wallDateOf(spec.local);
}

/** The calendar date a spec falls on, seen from the display zone. */
export function dateSpecDate(spec: DateSpec, displayZone: string): LocalDate {
	if (spec.kind === "date") return spec.date;
	if (spec.tz === displayZone && exactOffset(spec.local, spec.tz) !== null) return wallDateOf(spec.local);
	return convert(spec, displayZone).date;
}

/** The wall time a timed spec shows in the display zone, or null for date-only. */
export function dateSpecDisplayLocal(spec: DateSpec, displayZone: string): LocalDateTime | null {
	if (spec.kind === "date") return null;
	if (spec.tz === displayZone && exactOffset(spec.local, spec.tz) !== null) return spec.local;
	return convert(spec, displayZone).local;
}

/**
 * A string that orders specs chronologically in the display zone. Date-only
 * values sort before timed values on the same day.
 */
export function dateSpecSortValue(spec: DateSpec, displayZone: string): string {
	return spec.kind === "date" ? spec.date : (dateSpecDisplayLocal(spec, displayZone) ?? spec.local);
}

/** 1 = Monday … 7 = Sunday of a date: the same arithmetic as `isoWeekdayOfDay`, no Luxon. */
export function isoWeekdayOf(date: LocalDate): number {
	return isoWeekdayOfDay(dayNum(date));
}

// Day-number helpers (days since 1970-01-01), shared by the calendar, habit and recurrence engines, which
// avoid Luxon in their hot loops. Proleptic Gregorian calendar, exact for every day of years 0000 to 9999
// (Date.UTC would read years 0-99 as 1900-1999). Divisions use Math.floor, so days before 1970 and before
// year 0 stay exact.

export const DAY_MS = 86_400_000;

/**
 * Display and stored wall dates of one instant differ by at most 2 days: the zone offsets span UTC-12 to UTC+14,
 * 26 hours. A range check on stored dates widens by this much on both sides.
 */
export const ZONE_SHIFT_DAYS = 2;

/**
 * The day number of year `y`, month `m` (1 = January), day `d`. A month outside 1-12 or a day outside
 * the month rolls over, so `dayNumOf(y, m + 1, 1) - dayNumOf(y, m, 1)` is the length of month `m`.
 */
export function dayNumOf(y: number, m: number, d: number): number {
	if (m < 1 || m > 12) {
		y += Math.floor((m - 1) / 12);
		m -= Math.floor((m - 1) / 12) * 12;
	}
	// Years start on 1 March, so the leap day is the last day of the year.
	if (m <= 2) y -= 1;
	const era = Math.floor(y / 400);
	const yoe = y - era * 400;
	const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
	const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
	return era * 146_097 + doe - 719_468;
}

/** The number of days in month `m` (1 = January) of year `y`; a month outside 1-12 rolls over as in `dayNumOf`. */
export function monthLength(y: number, m: number): number {
	return dayNumOf(y, m + 1, 1) - dayNumOf(y, m, 1);
}

/** The year, month (1 = January) and day of a day number. */
export function civilOf(n: number): { y: number; m: number; d: number } {
	const z = n + 719_468;
	const era = Math.floor(z / 146_097);
	const doe = z - era * 146_097;
	const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
	const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
	const mp = Math.floor((5 * doy + 2) / 153);
	const m = mp < 10 ? mp + 3 : mp - 9;
	return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d: doy - Math.floor((153 * mp + 2) / 5) + 1 };
}

/** The day number of a "YYYY-MM-DD" prefix. Plain arithmetic, no Luxon. */
export function dayNum(date: string): number {
	return dayNumOf(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)));
}

/** The "YYYY-MM-DD" date of a day number (years 0000 to 9999). */
export function dateOf(n: number): LocalDate {
	const { y, m, d } = civilOf(n);
	return `${String(y).padStart(4, "0")}-${m < 10 ? "0" : ""}${m}-${d < 10 ? "0" : ""}${d}`;
}

/** A calendar month: the year and the month, 1 to 12. */
export interface YearMonth {
	year: number;
	/** 1 to 12. */
	month: number;
}

/** The month of a "YYYY-MM-DD" date or a "YYYY-MM" month. */
export function yearMonthOf(date: string): YearMonth {
	return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
}

/** The month `delta` months after `ym` (before it when negative). Plain arithmetic, no Luxon. */
export function shiftMonth(ym: YearMonth, delta: number): YearMonth {
	const index = ym.year * 12 + (ym.month - 1) + delta;
	return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** The first day of a month, "YYYY-MM-01". */
export function monthStart(ym: YearMonth): LocalDate {
	return dateOf(dayNumOf(ym.year, ym.month, 1));
}

/** The ISO weekday number (1 = Monday) each week start begins on. */
export const WEEK_START_ISO: Readonly<Record<WeekStart, number>> = { MO: 1, SU: 7, SA: 6 };

/** 1 = Monday … 7 = Sunday of a day number; day 0 (1970-01-01) was a Thursday. */
export function isoWeekdayOfDay(n: number): number {
	return ((((n + 3) % 7) + 7) % 7) + 1;
}

/** The day number of the first day of the week that holds day `n`. */
export function weekStartOfDay(n: number, weekStart: WeekStart): number {
	return n - ((isoWeekdayOfDay(n) - WEEK_START_ISO[weekStart] + 7) % 7);
}

/** The first day of the week that contains `date`. */
export function weekStartOf(date: LocalDate, weekStart: WeekStart): LocalDate {
	return dateOf(weekStartOfDay(dayNum(date), weekStart));
}

interface ZoneTransition {
	/** Local wall time of the change as the clock read before it ("YYYY-MM-DDTHH:mm:ss"). */
	local: string;
	/** UTC offset in minutes before the change. */
	fromMin: number;
	/** UTC offset in minutes after the change. */
	toMin: number;
}

const TRANSITION_STEP_MS = 5 * DAY_MS;

/**
 * First epoch timestamp (aligned to `stepMs` from `fromMs`) in `(fromMs, toMs]` where `zone`'s UTC offset differs
 * from its offset at `fromMs`. Callers must ensure the offsets at the two ends differ.
 */
export function findOffsetChangeMs(zone: string, fromMs: number, toMs: number, stepMs = 1000): number {
	const offsetAt = isValidZone(zone)
		? ((tz) => (ms: number) => tz.offset(ms))(IANAZone.create(zone))
		: (ms: number) => DateTime.fromMillis(ms, { zone }).offset;
	const before = offsetAt(fromMs);
	let lo = 0;
	let hi = Math.ceil((toMs - fromMs) / stepMs);
	while (hi - lo > 1) {
		const mid = Math.floor((lo + hi) / 2);
		if (offsetAt(fromMs + mid * stepMs) === before) lo = mid;
		else hi = mid;
	}
	return fromMs + hi * stepMs;
}

function computeZoneTransitions(zone: string, fromYear: number, toYear: number): readonly ZoneTransition[] {
	const tz = IANAZone.create(zone);
	const scanStart = dayNumOf(fromYear, 1, 1) * DAY_MS - DAY_MS;
	const scanEnd = dayNumOf(toYear + 1, 1, 1) * DAY_MS + DAY_MS;
	const startWall = `${monthStart({ year: fromYear, month: 1 })}T00:00:00`;
	const endWall = `${monthStart({ year: toYear + 1, month: 1 })}T00:00:00`;

	let cursor = scanStart;
	let offset = tz.offset(cursor);
	let initialOffset = offset;
	const changes: ZoneTransition[] = [];

	while (cursor < scanEnd) {
		const next = Math.min(cursor + TRANSITION_STEP_MS, scanEnd);
		if (tz.offset(next) !== offset) {
			const atMs = findOffsetChangeMs(zone, cursor, next);
			const after = tz.offset(atMs);
			const local = formatLatin(DateTime.fromMillis(atMs + offset * 60_000, { zone: "UTC" }), `${LOCAL_FORMAT}:ss`);
			if (local < startWall) initialOffset = after;
			else if (local < endWall) changes.push({ local, fromMin: offset, toMin: after });
			cursor = atMs;
			offset = after;
		} else {
			cursor = next;
		}
	}

	if (changes.length === 0 || changes[0]!.local !== startWall) {
		changes.unshift({ local: startWall, fromMin: initialOffset, toMin: initialOffset });
	}
	return changes;
}

/**
 * Offset changes of an IANA zone across `fromYear`..`toYear` (inclusive): starts with the offset at the start of
 * `fromYear`, followed by every change with its pre-change wall time and before/after offsets in minutes.
 */
export function zoneTransitions(zone: string, fromYear: number, toYear: number): readonly ZoneTransition[] {
	if (!isValidZone(zone)) throw new RangeError(`Invalid zone ${zone}`);
	if (fromYear > toYear) return [];
	const key = `${zone}|${fromYear}|${toYear}`;
	const known = zoneTransitionCache.get(key);
	if (known !== undefined) return known;
	const result = computeZoneTransitions(zone, fromYear, toYear);
	if (zoneTransitionCache.size >= ZONE_CACHE_MAX) zoneTransitionCache.clear();
	zoneTransitionCache.set(key, result);
	return result;
}
