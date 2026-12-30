import * as fc from "fast-check";
import { DateTime, Settings } from "luxon";
import { afterEach, describe, expect, it } from "vitest";
import { agreedValues, type CalendarTask, eventPatch, newEvent, type ReadEvent, readEvent, readSyncedValues, type ShownAs, shownAsNow, syncedValues, syncsToCalendar, updatedEvent, usualShownAs, valuesIn } from "../../src/domain/caldav/event";
import type { DateSpec, Task } from "../../src/domain/types";
import { day, makeTask, timed } from "../persistence/fixtures";

// A task as a calendar event and back (#37). The checks read the text with their own small reader below, so a mistake
// made the same way in the writer and in the reader still fails.

const NOW = "2026-12-27T12:00:00.000Z";
const LATER = "2026-12-28T08:30:15.000Z";
const BERLIN = "Europe/Berlin";

const task = (patch: Partial<Task> = {}): Task => makeTask("t1", { title: "Call the bank", scheduled: day("2027-01-05"), ...patch });

/** The logical lines of the text: folds joined. */
const unfold = (text: string): string[] => text.replace(/\r\n[ \t]/gu, "").split("\r\n").filter((l) => l !== "");

/** The lines directly in the event, without its alarms. */
function eventLines(text: string): string[] {
	const out: string[] = [];
	const open: string[] = [];
	for (const line of unfold(text)) {
		if (line.startsWith("BEGIN:")) open.push(line.slice(6));
		else if (line.startsWith("END:")) open.pop();
		else if (open.length === 2 && open[1] === "VEVENT") out.push(line);
	}
	return out;
}
const lineOf = (text: string, name: string): string | undefined => eventLines(text).find((l) => new RegExp(`^${name}[;:]`, "u").test(l));

function read(text: string, zone = BERLIN): Extract<ReadEvent, { kind: "event" }> {
	const e = readEvent(text, zone);
	if (e.kind !== "event") throw new Error(`expected an event, got ${JSON.stringify(e)}`);
	return e;
}

/** A stored event with `lines` in it, as another app would write it. */
const stored = (...lines: string[]): string =>
	["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Other//App//EN", "BEGIN:VEVENT", "UID:u1", "DTSTAMP:20261201T000000Z", ...lines, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
const updated = (text: string, t: CalendarTask): string => {
	const out = updatedEvent(text, t, LATER);
	if (out === null) throw new Error("expected an updated event");
	return out;
};

describe("which tasks have an event", () => {
	const weekly = { recurrence: {} as Task["recurrence"], scheduled: null };
	it.each<[string, Partial<Task>, boolean]>([
		["a scheduled day", {}, true],
		["a scheduled time", { scheduled: timed("2027-01-05T10:00", BERLIN) }, true],
		["a scheduled day and a deadline", { deadline: day("2027-01-09") }, true],
		["a completed scheduled task", { status: "completed", completedAt: NOW }, true],
		["a deadline alone", { scheduled: null, deadline: day("2027-01-09") }, false],
		["no date", { scheduled: null }, false],
		["a repeating task", weekly, false],
	])("%s", (_name, patch, expected) => {
		const t = task(patch);
		expect(syncsToCalendar(t)).toBe(expected);
		if (!expected) {
			expect(() => newEvent(t, "u1", NOW)).toThrow(RangeError);
			expect(updatedEvent(newEvent(task(), "u1", NOW), t, LATER)).toBeNull();
		}
	});
});

describe("a new event", () => {
	it("is one complete calendar with the id and the time it was written", () => {
		const text = newEvent(task(), "id-1", NOW);
		const lines = unfold(text);
		expect(lines[0]).toBe("BEGIN:VCALENDAR");
		expect(lines.at(-1)).toBe("END:VCALENDAR");
		expect(text.endsWith("\r\n")).toBe(true);
		expect(lines).toContain("VERSION:2.0");
		expect(lines.filter((l) => l.startsWith("PRODID:"))).toHaveLength(1);
		expect(lineOf(text, "UID")).toBe("UID:id-1");
		expect(lineOf(text, "DTSTAMP")).toBe("DTSTAMP:20261227T120000Z");
	});

	it("is an all-day event for a day, with no zone", () => {
		const text = newEvent(task({ scheduled: day("2026-12-31"), plannedDurationMin: 90 }), "u1", NOW);
		expect(lineOf(text, "DTSTART")).toBe("DTSTART;VALUE=DATE:20261231");
		expect(lineOf(text, "DTEND")).toBe("DTEND;VALUE=DATE:20270101");
		expect(text).not.toContain("VTIMEZONE");
	});

	it.each<[string, number | null, string]>([
		["the duration is its length", 90, "20270105T113000"],
		["no duration makes it 30 minutes", null, "20270105T103000"],
		["a whole day ends the next day", 1440, "20270106T100000"],
	])("carries the task's own zone for a time: %s", (_name, plannedDurationMin, end) => {
		const text = newEvent(task({ scheduled: timed("2027-01-05T10:00", BERLIN), plannedDurationMin }), "u1", NOW);
		expect(lineOf(text, "DTSTART")).toBe("DTSTART;TZID=Europe/Berlin:20270105T100000");
		expect(lineOf(text, "DTEND")).toBe(`DTEND;TZID=Europe/Berlin:${end}`);
		expect(unfold(text)).toContain("TZID:Europe/Berlin");
	});

	it("writes UTC as UTC, with no zone block", () => {
		const text = newEvent(task({ scheduled: timed("2027-01-05T10:00", "UTC") }), "u1", NOW);
		expect(lineOf(text, "DTSTART")).toBe("DTSTART:20270105T100000Z");
		expect(text).not.toContain("VTIMEZONE");
	});

	it.each<[string, DateSpec, string]>([
		["a day shows as free, so the whole day is not taken", day("2027-01-05"), "TRANSP:TRANSPARENT"],
		["a time shows as busy", timed("2027-01-05T10:00", BERLIN), "TRANSP:OPAQUE"],
	])("%s", (_name, scheduled, line) => {
		expect(lineOf(newEvent(task({ scheduled }), "u1", NOW), "TRANSP")).toBe(line);
	});

	it("escapes the characters that have a meaning in the format", () => {
		expect(lineOf(newEvent(task({ title: "Eggs, milk; C:\\new" }), "u1", NOW), "SUMMARY")).toBe("SUMMARY:Eggs\\, milk\\; C:\\\\new");
	});

	it("marks a completed task", () => {
		expect(lineOf(newEvent(task(), "u1", NOW), "SUMMARY")).toBe("SUMMARY:Call the bank");
		expect(lineOf(newEvent(task({ status: "completed", completedAt: NOW }), "u1", NOW), "SUMMARY")).toBe("SUMMARY:✓ Call the bank");
	});

	it.each<[string, Partial<Task>, string | undefined]>([
		["none", {}, undefined],
		["a day", { deadline: day("2027-01-09") }, "DESCRIPTION:Deadline: 9 January"],
		["a day in another year than the scheduled one", { deadline: day("2028-02-29") }, "DESCRIPTION:Deadline: 29 February 2028"],
		["a time", { deadline: timed("2027-01-09T17:00", BERLIN) }, "DESCRIPTION:Deadline: 9 January\\, 17:00"],
		[
			"a time in another zone, shown in the zone of the event",
			{ scheduled: timed("2027-01-05T10:00", "Asia/Tokyo"), deadline: timed("2027-01-09T17:00", BERLIN) },
			"DESCRIPTION:Deadline: 10 January\\, 01:00",
		],
	])("shows the deadline in the description only: %s", (_name, patch, expected) => {
		const text = newEvent(task(patch), "u1", NOW);
		expect(lineOf(text, "DESCRIPTION")).toBe(expected);
		expect(eventLines(text).some((l) => l.startsWith("DUE"))).toBe(false);
	});

	it.each<[string, string]>([
		["commas, semicolons and backslashes", "Eggs, milk; C:\\new"],
		["text that looks like calendar lines", "x\r\nEND:VEVENT\r\nBEGIN:VALARM"],
		["accents, emoji and other scripts over the line limit", "Büro 👩‍👩‍👧 日本語 مرحبا ".repeat(12).trim()],
	])("keeps the title whole: %s", (_name, title) => {
		const text = newEvent(task({ title }), "u1", NOW);
		expect(text.match(/^BEGIN:/gmu)).toHaveLength(2);
		for (const line of text.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
		expect(text.replace(/\r\n/gu, "")).not.toMatch(/[\r\n]/u);
		expect(text).not.toContain("\uFFFD");
		expect(read(text).summary).toBe(title.replace(/\r\n/gu, "\n"));
		expect(eventPatch(task({ title }), read(text)).patch).toEqual({});
	});
});

describe("zones and clock changes", () => {
	const realNow = Settings.now;
	afterEach(() => {
		Settings.now = realNow;
		Settings.resetCaches();
	});

	const ZONES = [BERLIN, "America/New_York", "Asia/Tokyo", "Asia/Kolkata", "Australia/Lord_Howe", "Africa/Casablanca", "America/Santiago", "Pacific/Apia", "UTC"];

	/** The offset in minutes the text's own zone block gives for a wall time. */
	function blockOffset(text: string, wall: string): number {
		const lines = unfold(text);
		let best: { start: string; to: string } | null = null;
		for (let i = 0; i < lines.length; i++) {
			if (lines[i] !== "BEGIN:STANDARD" && lines[i] !== "BEGIN:DAYLIGHT") continue;
			const block = lines.slice(i, lines.findIndex((l, j) => j > i && l.startsWith("END:")));
			const value = (name: string): string => block.find((l) => l.startsWith(`${name}:`))?.slice(name.length + 1) ?? "";
			expect(value("TZOFFSETFROM")).toMatch(/^[+-]\d{4}$/u);
			if (value("DTSTART") <= wall && (best === null || value("DTSTART") > best.start)) best = { start: value("DTSTART"), to: value("TZOFFSETTO") };
		}
		if (best === null) throw new Error(`no zone rule for ${wall}`);
		return (best.to.startsWith("-") ? -1 : 1) * (Number(best.to.slice(1, 3)) * 60 + Number(best.to.slice(3, 5)));
	}

	it.each(ZONES.filter((z) => z !== "UTC"))("describes %s right on every tenth day of a year", (zone) => {
		for (let d = 0; d < 365; d += 10) {
			const at = DateTime.fromISO("2027-01-01T12:00", { zone }).plus({ days: d });
			const text = newEvent(task({ scheduled: timed(at.toFormat("yyyy-MM-dd'T'HH:mm"), zone) }), "u1", NOW);
			expect(blockOffset(text, at.toFormat("yyyyMMdd'T'HHmmss"))).toBe(at.offset);
		}
	});

	it.each<[string, string, number]>([
		["starts before and ends after the clock goes back", "2027-10-31T01:30", 120],
		["ends in the hour that happens twice, the second time", "2027-10-31T02:30", 60],
		["crosses the clock going forward", "2027-03-28T01:30", 60],
		["starts in the hour that does not exist", "2027-03-28T02:30", 45],
	])("keeps the real length when an event %s", (_name, local, minutes) => {
		const t = task({ scheduled: timed(local, BERLIN), plannedDurationMin: minutes });
		const e = read(newEvent(t, "u1", NOW));
		expect(e.minutes).toBe(minutes);
		expect(eventPatch(t, e)).toEqual({ patch: {}, rewrite: false });
	});

	it.each(["2026-07-01", "2026-12-27"])("writes the first of the two hours when the clock goes back, also when today is %s", (today) => {
		Settings.now = () => Date.parse(`${today}T12:00:00Z`);
		Settings.resetCaches();
		const text = newEvent(task({ scheduled: timed("2027-10-31T02:30", BERLIN), plannedDurationMin: 60 }), "u1", NOW);
		// 02:30 happens twice, and calendar servers do not agree on which one a wall time means: both ends go in UTC.
		expect(lineOf(text, "DTSTART")).toBe("DTSTART:20271031T003000Z");
		expect(lineOf(text, "DTEND")).toBe("DTEND:20271031T013000Z");
		const endsInIt = newEvent(task({ scheduled: timed("2027-10-31T01:30", BERLIN), plannedDurationMin: 60 }), "u1", NOW);
		expect(lineOf(endsInIt, "DTSTART")).toBe("DTSTART:20271030T233000Z");
		expect(lineOf(endsInIt, "DTEND")).toBe("DTEND:20271031T003000Z");
	});

	it("changes nothing when a new event is read straight back, whatever the task", async () => {
		const scheduled = fc.oneof(
			fc.integer({ min: 0, max: 4000 }).map((n) => day(DateTime.utc(2024, 1, 1).plus({ days: n }).toFormat("yyyy-MM-dd"))),
			fc
				.tuple(fc.integer({ min: 0, max: 4000 * 1440 }), fc.constantFrom(...ZONES))
				.map(([m, zone]) => timed(DateTime.utc(2024, 1, 1).plus({ minutes: m }).toFormat("yyyy-MM-dd'T'HH:mm"), zone)),
		);
		const anyTask = fc.record({
			title: fc.string({ unit: "grapheme", minLength: 1, maxLength: 200 }).filter((s) => s.trim() !== "").map((s) => s.normalize("NFC").trim()),
			scheduled,
			plannedDurationMin: fc.option(fc.integer({ min: 1, max: 1440 })),
			status: fc.constantFrom("open" as const, "completed" as const),
			deadline: fc.option(scheduled),
		});
		await fc.assert(
			fc.property(anyTask, (patch) => {
				const t = task(patch);
				const text = newEvent(t, "u1", NOW);
				expect(eventPatch(t, read(text, t.scheduled?.kind === "datetime" ? t.scheduled.tz : BERLIN))).toEqual({ patch: {}, rewrite: false });
				expect(updatedEvent(text, t, LATER)).toBe(text);
			}),
			{ numRuns: 1500 },
		);
	});
});

describe("reading an event", () => {
	const NINES = "9".repeat(310);
	const lasting = (duration: string): string => stored("SUMMARY:Call the bank", "DTSTART;TZID=Europe/Berlin:20270105T100000", `DURATION:${duration}`);

	it.each<[string, string[], DateSpec, number | null, boolean]>([
		["a day", ["DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270106"], day("2027-01-05"), null, false],
		["a day with no end", ["DTSTART;VALUE=DATE:20270105"], day("2027-01-05"), null, false],
		["three days", ["DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270108"], day("2027-01-05"), null, true],
		["three days as a duration", ["DTSTART;VALUE=DATE:20270105", "DURATION:P3D"], day("2027-01-05"), null, true],
		["a time with a zone", ["DTSTART;TZID=Asia/Tokyo:20270105T090000", "DTEND;TZID=Asia/Tokyo:20270105T093000"], timed("2027-01-05T09:00", "Asia/Tokyo"), 30, false],
		["a zone in quotes", ['DTSTART;TZID="Asia/Tokyo":20270105T090000', "DURATION:PT1H15M"], timed("2027-01-05T09:00", "Asia/Tokyo"), 75, false],
		["a zone with a path before its name", ["DTSTART;TZID=/example.org/20260101/Asia/Tokyo:20270105T090000", "DURATION:PT1H"], timed("2027-01-05T09:00", "Asia/Tokyo"), 60, false],
		["a time in UTC, read in the zone given", ["DTSTART:20270105T090000Z", "DTEND:20270105T100000Z"], timed("2027-01-05T10:00", BERLIN), 60, false],
		["a time without a zone, read in the zone given", ["DTSTART:20270105T090000", "DTEND:20270105T100000"], timed("2027-01-05T09:00", BERLIN), 60, false],
		["an end in another zone", ["DTSTART;TZID=Europe/Berlin:20270105T100000", "DTEND;TZID=Asia/Tokyo:20270105T190000"], timed("2027-01-05T10:00", BERLIN), 60, false],
		["a time with no end", ["DTSTART;TZID=Europe/Berlin:20270105T100000"], timed("2027-01-05T10:00", BERLIN), null, false],
		["an end before the start", ["DTSTART;TZID=Europe/Berlin:20270105T100000", "DTEND;TZID=Europe/Berlin:20270105T090000"], timed("2027-01-05T10:00", BERLIN), null, false],
		["a length below zero", ["DTSTART;TZID=Europe/Berlin:20270105T100000", "DURATION:-PT30M"], timed("2027-01-05T10:00", BERLIN), null, false],
		["one day as a duration when the clock goes forward", ["DTSTART;TZID=Europe/Berlin:20270327T120000", "DURATION:P1D"], timed("2027-03-27T12:00", BERLIN), 1380, false],
		["24 hours as a duration when the clock goes forward", ["DTSTART;TZID=Europe/Berlin:20270327T120000", "DURATION:PT24H"], timed("2027-03-27T12:00", BERLIN), 1440, false],
		["one day as a duration on a start in UTC when the clock goes forward", ["DTSTART:20270327T110000Z", "DURATION:P1D"], timed("2027-03-27T12:00", BERLIN), 1440, false],
		["one day as a duration on a start in UTC when the clock goes back", ["DTSTART:20271030T080000Z", "DURATION:P1D"], timed("2027-10-30T10:00", BERLIN), 1440, false],
		["a time in UTC in the second of the two hours, which only UTC can name", ["DTSTART:20271031T013000Z", "DTEND:20271031T020000Z"], timed("2027-10-31T01:30", "UTC"), 30, false],
		["a time over more than a day", ["DTSTART;TZID=Europe/Berlin:20270105T100000", "DTEND;TZID=Europe/Berlin:20270107T110000"], timed("2027-01-05T10:00", BERLIN), 2940, true],
	])("%s", (_name, lines, start, minutes, multiDay) => {
		expect(readEvent(stored("SUMMARY:A", ...lines), BERLIN)).toEqual({ kind: "event", uid: "u1", summary: "A", start, minutes, multiDay, shownAs: "busy", cancelled: false, hasUserText: false, mark: null });
	});

	it.each<[string, string[], string]>([
		["free", ["TRANSP:TRANSPARENT"], "free"],
		["free, in small letters", ["TRANSP:transparent"], "free"],
		["busy", ["TRANSP:OPAQUE"], "busy"],
		["nothing, which means busy, for a whole day too", [], "busy"],
	])("reads how its time shows to others: %s", (_name, lines, shownAs) => {
		expect(read(stored("DTSTART;VALUE=DATE:20270105", ...lines)).shownAs).toBe(shownAs);
	});

	it.each<[string, string[], boolean]>([
		["cancelled", ["STATUS:CANCELLED"], true],
		["cancelled, in small letters", ["STATUS:cancelled"], true],
		["confirmed", ["STATUS:CONFIRMED"], false],
		["tentative", ["STATUS:TENTATIVE"], false],
		["no status", [], false],
	])("reads whether an event was cancelled: %s", (_name, lines, cancelled) => {
		expect(read(stored("DTSTART;VALUE=DATE:20270105", ...lines)).cancelled).toBe(cancelled);
	});

	it.each<[string, string[], boolean]>([
		["nothing", [], false],
		["only our deadline line", ["DESCRIPTION:Deadline: 9 January\\, 17:00"], false],
		["our deadline line, more than once", ["DESCRIPTION:Deadline: 9 January\\nDeadline: 1 May", "DESCRIPTION:Deadline: 9 January"], false],
		["our deadline line and text", ["DESCRIPTION:Deadline: 9 January\\nAsk for Lee"], true],
		["our deadline line, changed", ["DESCRIPTION:Deadline: 9 January (hard)"], true],
		["text only", ["DESCRIPTION:Ask for Lee"], true],
		["a blank description", ["DESCRIPTION: \\n\\n "], false],
		["our deadline line and blank lines", ["DESCRIPTION:\\nDeadline: 9 January\\n "], false],
		["text in the last of several descriptions", ["DESCRIPTION:Deadline: 9 January", "DESCRIPTION:", "DESCRIPTION:Ask for Lee"], true],
		["a place", ["LOCATION:Room 4"], true],
		["a blank place", ["LOCATION: "], false],
		["a link in the field for one", ["URL;VALUE=URI:https://example.com/room"], true],
		["a blank link", ["URL: "], false],
		["only the text of an alarm", ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder", "TRIGGER:-PT15M", "END:VALARM"], false],
	])("knows whether it holds text of the user: %s", (_name, lines, expected) => {
		expect(read(stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", ...lines)).hasUserText).toBe(expected);
	});

	it("reads the event's own lines, not those of its alarm", () => {
		const alarm = ["BEGIN:VALARM", "ACTION:DISPLAY", "SUMMARY:Alarm", "DURATION:PT5M", "TRIGGER:-PT15M", "END:VALARM"];
		expect(read(stored(...alarm, "SUMMARY:A", "DTSTART;TZID=Europe/Berlin:20270105T100000", "DURATION:PT1H"))).toMatchObject({ summary: "A", minutes: 60 });
	});

	it("reads a missing title as empty", () => {
		expect(read(stored("DTSTART;VALUE=DATE:20270105")).summary).toBe("");
	});

	it.each<[string, string]>([
		["a rule", stored("SUMMARY:A", "DTSTART;VALUE=DATE:20270105", "RRULE:FREQ=DAILY")],
		["extra dates", stored("SUMMARY:A", "DTSTART;VALUE=DATE:20270105", "RDATE;VALUE=DATE:20270109")],
		["one changed date", stored("SUMMARY:A", "DTSTART;VALUE=DATE:20270105", "RECURRENCE-ID;VALUE=DATE:20270105")],
	])("leaves an event that repeats alone: %s", (_name, text) => {
		expect(readEvent(text, BERLIN)).toEqual({ kind: "repeats" });
		expect(updatedEvent(text, task(), LATER)).toBeNull();
	});

	it.each<[string, string]>([
		["nothing", ""],
		["a web page", "<html><body>Sign in</body></html>"],
		["no event", "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"],
		["text that was cut off", stored("SUMMARY:A", "DTSTART;VALUE=DATE:20270105").slice(0, -30)],
		["no start", stored("SUMMARY:A")],
		["a day that does not exist", stored("DTSTART;VALUE=DATE:20270230")],
		["a time that does not exist", stored("DTSTART;TZID=Europe/Berlin:20270105T256100")],
		["a zone nobody knows", stored("DTSTART;TZID=Somewhere:20270105T100000")],
		["two starts", stored("DTSTART;VALUE=DATE:20270105", "DTSTART;VALUE=DATE:20270301")],
		["two ends", stored("DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270106", "DTEND;VALUE=DATE:20270107")],
		["two lengths", stored("DTSTART;TZID=Europe/Berlin:20270105T100000", "DURATION:PT1H", "DURATION:PT2H")],
		["an end and a length", stored("DTSTART;TZID=Europe/Berlin:20270105T100000", "DTEND;TZID=Europe/Berlin:20270105T110000", "DURATION:PT3H")],
		["two titles", stored("SUMMARY:A", "SUMMARY:B", "DTSTART;VALUE=DATE:20270105")],
		["two ids", stored("UID:u2", "DTSTART;VALUE=DATE:20270105")],
		["hours past any number", lasting(`PT${NINES}H`)],
		["minutes past any number", lasting(`PT${NINES}M`)],
		["seconds past any number", lasting(`PT${NINES}S`)],
		["days past any number", lasting(`P${NINES}D`)],
		["weeks past any number", lasting(`P${NINES}W`)],
		["days past any calendar", lasting("P999999999999D")],
		["a length below zero past any number", lasting(`-PT${NINES}H`)],
		["two unrelated events", `${stored("DTSTART;VALUE=DATE:20270105").replace("END:VCALENDAR\r\n", "")}BEGIN:VEVENT\r\nUID:u2\r\nDTSTART;VALUE=DATE:20270106\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`],
	])("never guesses: %s", (_name, text) => {
		expect(readEvent(text, BERLIN).kind).toBe("unreadable");
		expect(updatedEvent(text, task(), LATER)).toBeNull();
	});

	it.each<[string, (n: string) => string]>([
		["weeks", (n) => `P${n}W`],
		["days", (n) => `P${n}D`],
		["hours", (n) => `PT${n}H`],
		["minutes", (n) => `PT${n}M`],
		["seconds", (n) => `PT${n}S`],
	])("takes six digits of %s and not seven", (_name, duration) => {
		expect(read(lasting(duration("999999"))).minutes).toBeGreaterThan(0);
		expect(readEvent(lasting(duration("1000000")), BERLIN).kind).toBe("unreadable");
	});

	it("does not throw on a zone block with thousands of blocks in it", () => {
		const deep = [...Array<string>(20_000).fill("BEGIN:X"), ...Array<string>(20_000).fill("END:X")].join("\r\n");
		const text = stored("SUMMARY:A", "DTSTART;VALUE=DATE:20270105").replace("BEGIN:VEVENT", `BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\n${deep}\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT`);
		expect(() => updatedEvent(text, task({ scheduled: timed("2027-01-05T10:00", BERLIN) }), LATER)).not.toThrow();
	});

	it("never throws, whatever the text", async () => {
		const piece = fc.constantFrom("BEGIN:VCALENDAR", "BEGIN:VEVENT", "END:VEVENT", "END:VCALENDAR", "DTSTART:", "DTSTART;TZID=:1", "DTEND;VALUE=DATE:2027", "DURATION:P", "DURATION:-PT1H", "SUMMARY", ";:", " x", "RRULE:", "UID:1");
		await fc.assert(
			fc.property(fc.oneof(fc.string(), fc.array(fc.oneof(piece, fc.string())).map((l) => l.join("\r\n"))), (text) => {
				expect(["event", "repeats", "unreadable"]).toContain(readEvent(text, BERLIN).kind);
				updatedEvent(text, task(), LATER);
			}),
			{ numRuns: 2000 },
		);
	});
});

describe("what a changed event does to the task", () => {
	const at10 = timed("2027-01-05T10:00", BERLIN);
	const patchOf = (t: Task, ...lines: string[]) => eventPatch(t, read(stored(...lines)));
	const START = "DTSTART;TZID=Europe/Berlin:20270105T100000";

	it.each<[string, Partial<Task>, string[], Partial<Task>]>([
		["moving it moves the scheduled date and leaves the deadline", { scheduled: at10, deadline: day("2027-01-06") }, ["SUMMARY:Call the bank", "DTSTART;TZID=Europe/Berlin:20270108T140000", "DURATION:PT30M"], { scheduled: timed("2027-01-08T14:00", BERLIN) }],
		["the same moment in another zone is no move", { scheduled: at10 }, ["SUMMARY:Call the bank", "DTSTART;TZID=Asia/Tokyo:20270105T180000", "DURATION:PT30M"], {}],
		["a day becomes a time", { plannedDurationMin: 45 }, ["SUMMARY:Call the bank", START, "DURATION:PT45M"], { scheduled: at10 }],
		["a time becomes a day and the duration stays", { scheduled: at10, plannedDurationMin: 45 }, ["SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105"], { scheduled: day("2027-01-05") }],
		["a new length is the duration", { scheduled: at10, plannedDurationMin: 45 }, ["SUMMARY:Call the bank", START, "DURATION:PT2H"], { plannedDurationMin: 120 }],
		["30 minutes gives no duration to a task without one", { scheduled: at10 }, ["SUMMARY:Call the bank", START, "DURATION:PT30M"], {}],
		["another length gives a duration to a task without one", { scheduled: at10 }, ["SUMMARY:Call the bank", START, "DURATION:PT35M"], { plannedDurationMin: 35 }],
		["30 minutes is a change for a task with another duration", { scheduled: at10, plannedDurationMin: 45 }, ["SUMMARY:Call the bank", START, "DURATION:PT30M"], { plannedDurationMin: 30 }],
		["no length leaves the duration", { scheduled: at10, plannedDurationMin: 45 }, ["SUMMARY:Call the bank", START], {}],
		["a new title renames", {}, ["SUMMARY:Call Ann\\, today", "DTSTART;VALUE=DATE:20270105"], { title: "Call Ann, today" }],
		["a title over two lines becomes one", {}, ["SUMMARY:Call\\n  Ann", "DTSTART;VALUE=DATE:20270105"], { title: "Call Ann" }],
		["an empty title is ignored", {}, ["SUMMARY:  ", "DTSTART;VALUE=DATE:20270105"], {}],
		["only a ✓ is an empty title", { status: "completed", completedAt: NOW }, ["SUMMARY:✓ ", "DTSTART;VALUE=DATE:20270105"], {}],
		["the ✓ is not part of the name", { status: "completed", completedAt: NOW }, ["SUMMARY:✓ Call Ann", "DTSTART;VALUE=DATE:20270105"], { title: "Call Ann" }],
		["a ✓ the user typed completes nothing and is no name", {}, ["SUMMARY:✓ Call the bank", "DTSTART;VALUE=DATE:20270105"], {}],
		["a title that starts with ✓ itself is kept", { title: "✓ list" }, ["SUMMARY:✓ list", "DTSTART;VALUE=DATE:20270105"], {}],
		["a ✓ of the title's own stays while the task is open", { title: "✓ list" }, ["SUMMARY:✓ lists", "DTSTART;VALUE=DATE:20270105"], { title: "✓ lists" }],
		["a ✓ of the title's own stays with a space added after it", { title: "✓list" }, ["SUMMARY:✓ lists", "DTSTART;VALUE=DATE:20270105"], { title: "✓ lists" }],
		["our ✓ goes from a reopened task whose own title starts with one", { title: "✓ list" }, ["SUMMARY:✓ ✓ lists", "DTSTART;VALUE=DATE:20270105"], { title: "✓ lists" }],
		["a second ✓ beside ours is no part of the name", { status: "completed", completedAt: NOW }, ["SUMMARY:✓ ✓ Call the bank", "DTSTART;VALUE=DATE:20270105"], {}],
		["a second ✓ typed right before ours is no part of the name", { status: "completed", completedAt: NOW }, ["SUMMARY:✓✓ Call the bank", "DTSTART;VALUE=DATE:20270105"], {}],
		["a second ✓ beside ours is no part of a new name", { status: "completed", completedAt: NOW }, ["SUMMARY:✓ ✓ Call Ann", "DTSTART;VALUE=DATE:20270105"], { title: "Call Ann" }],
		["two ✓ on an open task are no part of the name", {}, ["SUMMARY:✓ ✓ Call the bank", "DTSTART;VALUE=DATE:20270105"], {}],
		["a second ✓ beside ours leaves the one of the title's own", { title: "✓ list", status: "completed", completedAt: NOW }, ["SUMMARY:✓ ✓ ✓ lists", "DTSTART;VALUE=DATE:20270105"], { title: "✓ lists" }],
		["only ✓ are an empty title", { status: "completed", completedAt: NOW }, ["SUMMARY:✓ ✓ ", "DTSTART;VALUE=DATE:20270105"], {}],
		["finishing a task whose own title starts with ✓ is no new title", { title: "✓ list", status: "completed", completedAt: NOW }, ["SUMMARY:✓ list", "DTSTART;VALUE=DATE:20270105"], {}],
		["reopening a task with two spaces in its title is no new title", { title: "Call  Ann" }, ["SUMMARY:✓ Call  Ann", "DTSTART;VALUE=DATE:20270105"], {}],
		["the second of the two hours is kept as that moment", { scheduled: at10 }, ["SUMMARY:Call the bank", "DTSTART:20271031T013000Z", "DURATION:PT30M"], { scheduled: timed("2027-10-31T01:30", "UTC") }],
		["a description changes nothing", { deadline: day("2027-01-09") }, ["SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", "DESCRIPTION:Deadline: 1 May"], {}],
	])("%s", (_name, before, lines, patch) => {
		expect(patchOf(task(before), ...lines)).toEqual({ patch, rewrite: false });
	});

	it.each<[string, Partial<Task>, string[], Partial<Task>]>([
		["several days", {}, ["DTSTART;VALUE=DATE:20270107", "DTEND;VALUE=DATE:20270110"], { scheduled: day("2027-01-07") }],
		["a time over more than a day keeps the duration", { scheduled: at10, plannedDurationMin: 45 }, [START, "DURATION:P2DT1H"], {}],
	])("takes the first day of an event over %s, and the event goes back", (_name, before, lines, patch) => {
		expect(patchOf(task(before), "SUMMARY:Call the bank", ...lines)).toEqual({ patch, rewrite: true });
	});
});

describe("changing a stored event", () => {
	const descriptions = (text: string): string[] => eventLines(text).filter((l) => l.startsWith("DESCRIPTION"));
	const withDescriptions = (...lines: string[]): string => stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", ...lines);
	const OTHER = [
		"ORGANIZER;CN=\"Lee; Ann: Office\":mailto:ann@example.com",
		"ATTENDEE;PARTSTAT=ACCEPTED;CN=Sam:mailto:sam@example.com",
		"LOCATION:Room 4\\, second floor with a name long enough that the other app folded",
		"  this line in its own place",
		"X-OTHER-APP;FOO=bar:keep  me ",
		"BEGIN:VALARM",
		"ACTION:DISPLAY",
		"DESCRIPTION:Deadline: not ours",
		"TRIGGER:-PT15M",
		"END:VALARM",
	];
	const foreign = stored("SUMMARY:Call the bank", "DTSTART;TZID=Europe/Berlin:20270105T100000", "DTEND;TZID=Europe/Berlin:20270105T103000", "SEQUENCE:4", ...OTHER);
	const at10 = timed("2027-01-05T10:00", BERLIN);

	it("is the same text when the task says the same", () => {
		expect(updated(foreign, task({ scheduled: at10 }))).toBe(foreign);
	});

	it("keeps every line of another app exactly, folds included", () => {
		const out = updated(foreign, task({ title: "Call Ann", scheduled: timed("2027-02-01T08:00", "Asia/Tokyo"), plannedDurationMin: 60, deadline: day("2027-02-03") }));
		expect(out).toContain(`${OTHER.join("\r\n")}\r\n`);
		expect(out).toContain("PRODID:-//Other//App//EN\r\n");
		expect(read(out)).toEqual({ kind: "event", uid: "u1", summary: "Call Ann", start: timed("2027-02-01T08:00", "Asia/Tokyo"), minutes: 60, multiDay: false, shownAs: "busy", cancelled: false, hasUserText: true, mark: LATER });
		expect(eventLines(out).filter((l) => /^(SUMMARY|DTSTART|DTEND|DESCRIPTION|SEQUENCE|DTSTAMP|LAST-MODIFIED)[;:]/u.test(l)).map((l) => l.split(/[;:]/u)[0]).sort()).toEqual(
			["DESCRIPTION", "DTEND", "DTSTAMP", "DTSTART", "LAST-MODIFIED", "SEQUENCE", "SUMMARY"],
		);
		expect(unfold(out)).toContain("TZID:Asia/Tokyo");
	});

	it("counts a new time as a new version and a new title not", () => {
		const moved = updated(foreign, task({ scheduled: day("2027-01-05") }));
		expect(lineOf(moved, "SEQUENCE")).toBe("SEQUENCE:5");
		expect(lineOf(moved, "DTSTAMP")).toBe("DTSTAMP:20261228T083015Z");
		expect(lineOf(moved, "LAST-MODIFIED")).toBe("LAST-MODIFIED:20261228T083015Z");
		expect(lineOf(updated(foreign, task({ title: "Call Ann", scheduled: at10 })), "SEQUENCE")).toBe("SEQUENCE:4");
	});

	it("replaces a length written as a duration", () => {
		const out = updated(stored("SUMMARY:Call the bank", "DTSTART;TZID=Europe/Berlin:20270105T100000", "DURATION:PT1H"), task({ scheduled: at10, plannedDurationMin: 20 }));
		expect(lineOf(out, "DURATION")).toBeUndefined();
		expect(read(out).minutes).toBe(20);
	});

	it("puts an event over several days back on one", () => {
		const out = updated(stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270109"), task());
		expect(read(out)).toMatchObject({ start: day("2027-01-05"), multiDay: false });
	});

	it.each<[string, DateSpec, string[]]>([
		["with a time", at10, ["DTSTART;TZID=Europe/Berlin:20270105T100000", "DURATION:P2DT1H"]],
		["on a day", day("2027-01-05"), ["DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270108"]],
	])("settles for a task %s that is longer than a day, and still puts back an event made longer", (_name, scheduled, lines) => {
		const t = task({ scheduled, plannedDurationMin: 2000 });
		const text = newEvent(t, "u1", NOW);
		expect(eventPatch(t, read(text))).toEqual({ patch: {}, rewrite: false });
		expect(updated(text, t)).toBe(text);
		const longer = stored("SUMMARY:Call the bank", ...lines);
		expect(eventPatch(t, read(longer))).toEqual({ patch: {}, rewrite: true });
		expect(updated(updated(longer, t), t)).toBe(updated(longer, t));
		expect(read(updated(longer, t)).minutes).toBe(read(text).minutes);
	});

	it("adds and removes the ✓", () => {
		const done = updated(foreign, task({ scheduled: at10, status: "completed", completedAt: NOW }));
		expect(read(done).summary).toBe("✓ Call the bank");
		expect(read(updated(done, task({ scheduled: at10 }))).summary).toBe("Call the bank");
	});

	describe("a title that is too long for a task", () => {
		const long = `${"a".repeat(499)}😀 and more\\, only in the calendar`;
		const cut = { scheduled: at10, title: "a".repeat(499) };
		const withTitle = (title: string): string => stored(`SUMMARY:${title}`, "DTSTART;TZID=Europe/Berlin:20270105T100000", "DTEND;TZID=Europe/Berlin:20270105T103000");
		const titleOf = (text: string): string | undefined => lineOf(text, "SUMMARY");

		it("is cut in the task and stays whole in the event", () => {
			const patch = eventPatch(task({ scheduled: at10 }), read(withTitle(long))).patch;
			expect(patch).toEqual({ title: cut.title });
			expect(updated(withTitle(long), task(cut))).toBe(withTitle(long));
			expect(eventPatch(task(cut), read(withTitle(long)))).toEqual({ patch: {}, rewrite: false });
		});

		it("stays whole when the ✓ is added or removed and when the event moves", () => {
			const done = updated(withTitle(long), task({ ...cut, status: "completed", completedAt: NOW }));
			expect(titleOf(done)).toBe(`SUMMARY:✓ ${long}`);
			expect(eventPatch(task({ ...cut, status: "completed", completedAt: NOW }), read(done)).patch).toEqual({});
			expect(titleOf(updated(done, task({ ...cut, scheduled: day("2027-01-08") })))).toBe(`SUMMARY:${long}`);
			const own = { title: `✓ ${"a".repeat(498)}`, status: "completed", completedAt: NOW } as const;
			expect(titleOf(updated(withTitle(`✓ ${long}`), task(own)))).toBe(`SUMMARY:✓ ✓ ${long}`);
		});

		it.each<[string, string, Partial<Task>, string]>([
			["changed in Logwell", long, { title: "Call Ann" }, "Call Ann"],
			["shortened in Logwell", long, { title: "a".repeat(400) }, "a".repeat(400)],
		])("follows the title of the task once that is another one: %s", (_name, before, patch, after) => {
			expect(titleOf(updated(withTitle(before), task({ ...cut, ...patch })))).toBe(`SUMMARY:${after}`);
		});
	});

	it("does not define a zone twice", () => {
		const own = newEvent(task({ scheduled: at10 }), "u1", NOW);
		const out = updated(own, task({ scheduled: timed("2027-01-07T10:00", BERLIN) }));
		expect(unfold(out).filter((l) => l === "TZID:Europe/Berlin")).toHaveLength(1);
	});

	it("describes the zone again when the event moves years ahead", () => {
		const own = newEvent(task({ scheduled: at10 }), "u1", NOW);
		const out = updated(own, task({ scheduled: timed("2031-07-07T10:00", BERLIN) }));
		expect(unfold(out).some((l) => l.startsWith("DTSTART:2031"))).toBe(true);
	});

	it.each<[string, string[], Partial<Task>, string | undefined]>([
		["added before the user's own text", ["DESCRIPTION:Bring the form\\nAsk for Lee"], { deadline: day("2027-01-09") }, "DESCRIPTION:Deadline: 9 January\\nBring the form\\nAsk for Lee"],
		["changed in its place", ["DESCRIPTION:Bring the form\\nDeadline: 1 May\\nAsk for Lee"], { deadline: day("2027-01-09") }, "DESCRIPTION:Bring the form\\nDeadline: 9 January\\nAsk for Lee"],
		["removed with the deadline", ["DESCRIPTION:Bring the form\\nDeadline: 1 May"], {}, "DESCRIPTION:Bring the form"],
		["removed with the whole description when nothing else is left", ["DESCRIPTION:Deadline: 1 May"], {}, undefined],
		["removed every time it is there", ["DESCRIPTION:Deadline: 1 May\\nDeadline: 2 May 2028\\, 17:00\\nBring the form"], {}, "DESCRIPTION:Bring the form"],
		["written once when it was there twice", ["DESCRIPTION:Deadline: 1 May\\nBring the form\\nDeadline: 2 May"], { deadline: day("2027-01-09") }, "DESCRIPTION:Deadline: 9 January\\nBring the form"],
		["not a line of the user's own that starts the same", ["DESCRIPTION:Deadline: ask Lee\\nDeadline: 1 May or later\\nDeadline: 9 Smarch"], {}, "DESCRIPTION:Deadline: ask Lee\\nDeadline: 1 May or later\\nDeadline: 9 Smarch"],
		["added above a line of the user's own that starts the same", ["DESCRIPTION:Deadline: ask Lee"], { deadline: day("2027-01-09") }, "DESCRIPTION:Deadline: 9 January\\nDeadline: ask Lee"],
		["added without touching how the rest is written", ['DESCRIPTION;ALTREP="cid:x";LANGUAGE=de:say \\"hi\\" 10\\:30\\NC:\\\\new'], { deadline: day("2027-01-09") }, 'DESCRIPTION;ALTREP="cid:x";LANGUAGE=de:Deadline: 9 January\\nsay \\"hi\\" 10\\:30\\NC:\\\\new'],
	])("keeps the user's description: the deadline line is %s", (_name, lines, patch, expected) => {
		expect(lineOf(updated(stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", ...lines), task(patch)), "DESCRIPTION")).toBe(expected);
	});

	const DAY = "DTSTART;VALUE=DATE:20270105";
	const TIME = "DTSTART;TZID=Europe/Berlin:20270105T100000";
	const FREE = "TRANSP:TRANSPARENT";
	const BUSY = "TRANSP:OPAQUE";
	it.each<[string, string[], DateSpec, ShownAs | undefined, ShownAs, string | undefined]>([
		["written free, still free", [DAY, FREE], at10, "free", "free", BUSY],
		["written busy, still busy", [TIME, BUSY], day("2027-01-05"), "busy", "busy", FREE],
		["written busy, the line dropped by a server", [TIME], day("2027-01-05"), "busy", "busy", FREE],
		["a day the calendar gave a time and left free", [TIME, FREE], at10, "free", "free", BUSY],
		["a time the calendar made a day and left busy", [DAY, BUSY], day("2027-01-05"), "busy", "busy", FREE],
		["a day the calendar gave a time and made busy", [TIME, BUSY], day("2027-01-05"), "free", "busy", FREE],
		["a day the user made busy", [DAY, BUSY], at10, "free", "chosen", BUSY],
		["a day the user made busy, moved to another day", [DAY, BUSY], day("2027-01-07"), "free", "chosen", BUSY],
		["a time the user made free", [TIME, FREE], timed("2027-01-05T11:00", BERLIN), "busy", "chosen", FREE],
		["chosen before, whatever it says now", [DAY, FREE], at10, "chosen", "chosen", FREE],
		["not known, a day that is free", [DAY, FREE], at10, undefined, "free", BUSY],
		["not known, a time that is busy", [TIME], day("2027-01-05"), undefined, "busy", FREE],
		["not known, a day that is busy", [DAY], at10, undefined, "chosen", undefined],
		["not known, a time that is free", [TIME, FREE], day("2027-01-05"), undefined, "chosen", FREE],
	])("changes free or busy only while the user has not chosen it: %s", (_name, lines, scheduled, written, now, line) => {
		const text = stored("SUMMARY:Call the bank", ...lines);
		expect(shownAsNow(read(text), written)).toBe(now);
		const out = updatedEvent(text, task({ scheduled }), LATER, written)!;
		expect(lineOf(out, "TRANSP")).toBe(line);
		expect(updatedEvent(out, task({ scheduled }), LATER, now === "chosen" ? "chosen" : usualShownAs(scheduled))).toBe(out);
	});

	it("takes the cancellation off an event of a task, as a new version, and leaves any other status alone", () => {
		const lines = ["SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", "SEQUENCE:4"];
		const out = updated(stored(...lines, "STATUS:CANCELLED"), task());
		expect(read(out).cancelled).toBe(false);
		expect([lineOf(out, "STATUS"), lineOf(out, "SEQUENCE"), lineOf(out, "DTSTAMP")]).toEqual([undefined, "SEQUENCE:5", "DTSTAMP:20261228T083015Z"]);
		expect(updated(out, task())).toBe(out);
		const tentative = stored(...lines, "STATUS:TENTATIVE");
		expect(updated(tentative, task())).toBe(tentative);
		expect(lineOf(updated(tentative, task({ title: "Call Ann" })), "STATUS")).toBe("STATUS:TENTATIVE");
	});

	describe("the mark of a send", () => {
		const lines = ["SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105"];
		const marksIn = (text: string): string[] => eventLines(text).filter((l) => l.startsWith("X-LOGWELL-SENT"));

		it("is the time of the send, once in every text that is sent", () => {
			const first = newEvent(task(), "u1", NOW);
			expect(marksIn(first)).toEqual([`X-LOGWELL-SENT:${NOW}`]);
			expect(marksIn(updated(first, task({ title: "Call Ann" })))).toEqual([`X-LOGWELL-SENT:${LATER}`]);
			expect(marksIn(updated(stored(...lines), task({ title: "Call Ann" })))).toEqual([`X-LOGWELL-SENT:${LATER}`]);
			expect(marksIn(updated(stored(...lines, `X-LOGWELL-SENT:${NOW}`, "X-LOGWELL-SENT:old"), task({ title: "Call Ann" })))).toEqual([`X-LOGWELL-SENT:${LATER}`]);
		});

		it.each<[string, string[]]>([
			["an older one", [`X-LOGWELL-SENT:${NOW}`]],
			["none", []],
			["a damaged one", ["X-LOGWELL-SENT:2026"]],
		])("alone is never a reason to send: %s", (_name, mark) => {
			const text = stored(...lines, "TRANSP:TRANSPARENT", ...mark);
			expect(updated(text, task())).toBe(text);
		});

		it.each<[string, string[], string | null]>([
			["whole", [`X-LOGWELL-SENT:${NOW}`], NOW],
			["none", [], null],
			["empty", ["X-LOGWELL-SENT:"], null],
			["cut short, still a time", ["X-LOGWELL-SENT:2026-12-27T12:00"], null],
			["in other letters", [`X-LOGWELL-SENT:${NOW.toLowerCase()}`], null],
			["something else", ["X-LOGWELL-SENT:yes"], null],
			["only on an alarm", ["BEGIN:VALARM", `X-LOGWELL-SENT:${NOW}`, "END:VALARM"], null],
		])("is read only while it is whole: %s", (_name, mark, expected) => {
			expect(read(stored(...lines, ...mark)).mark).toBe(expected);
		});
	});

	it("starts the version again at 1 when the stored one is no usable number", () => {
		const out = updated(stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", "SEQUENCE:99999999999999999999999"), task({ scheduled: at10 }));
		expect(lineOf(out, "SEQUENCE")).toBe("SEQUENCE:1");
	});

	it.each<[string, Partial<Task>, string]>([
		["inside a title", { title: "a\u0007b\u0000c\u000bd\u007fe\tf" }, "SUMMARY:abcde\tf"],
		["as the whole title of a completed task", { title: "\u0007\u0000", status: "completed", completedAt: NOW }, "SUMMARY:✓"],
		["after a space at the end of a completed task's title", { title: "Call \u0007", status: "completed", completedAt: NOW }, "SUMMARY:✓ Call"],
	])("leaves characters out that no calendar text may hold, and sees no change in that: %s", (_name, patch, summary) => {
		const t = task(patch);
		const text = newEvent(t, "u1", NOW);
		expect(lineOf(text, "SUMMARY")).toBe(summary);
		expect(eventPatch(t, read(text))).toEqual({ patch: {}, rewrite: false });
		expect(updatedEvent(text, t, LATER)).toBe(text);
	});

	it("settles after one update and keeps the user's own lines, whatever the description", async () => {
		const own = fc.constantFrom("Deadline: ask Lee", "Bring the form", "", "say \\\"hi\\\"", "a\\, b\\; c", "C:\\\\new", "Deadline:");
		const ours = fc.constantFrom("Deadline: 1 May", "Deadline: 29 February 2028\\, 09:05");
		const changed = fc.record({ deadline: fc.constantFrom(null, day("2027-01-09"), timed("2028-01-09T17:00", BERLIN)), scheduled: fc.constantFrom(day("2027-01-05"), at10), title: fc.constantFrom("Call the bank", "Call Ann") });
		await fc.assert(
			fc.property(fc.array(fc.oneof(own, ours), { maxLength: 6 }), changed, (lines, patch) => {
				const t = task(patch);
				const once = updated(stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", `DESCRIPTION:${lines.join("\\n")}`), t);
				expect(updatedEvent(once, t, LATER)).toBe(once);
				const isOurs = (l: string): boolean => /^Deadline: \d/u.test(l);
				const left = (lineOf(once, "DESCRIPTION") ?? "DESCRIPTION:").slice("DESCRIPTION:".length).replaceAll("\\\\", "\u0001").split("\\n").map((l) => l.replaceAll("\u0001", "\\\\"));
				expect(left.filter(isOurs)).toHaveLength(t.deadline === null ? 0 : 1);
				expect(left.filter((l) => !isOurs(l) && l !== "")).toEqual(lines.filter((l) => !isOurs(l) && l !== ""));
			}),
			{ numRuns: 1000 },
		);
	});

	it.each<[string, string]>([
		["alone", "DESCRIPTION:Deadline: 9 January, 17:00"],
		["between the user's own lines", "DESCRIPTION:Bring the form\\nDeadline: 9 January, 17:00\\nAsk for Lee"],
	])("leaves the deadline line as a server stored it when it says the same: %s", (_name, description) => {
		const deadline = timed("2027-01-09T17:00", BERLIN);
		const text = stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", description);
		expect(updated(text, task({ deadline }))).toBe(text);
		expect(lineOf(updated(text, task({ deadline, title: "Call Ann" })), "DESCRIPTION")).toBe(description);
	});

	it.each<[string, string[], Partial<Task>, string[]]>([
		["the first gets the deadline and the second stays", ["DESCRIPTION:Agenda", "DESCRIPTION:Notes"], { deadline: day("2027-01-09") }, ["DESCRIPTION:Deadline: 9 January\\nAgenda", "DESCRIPTION:Notes"]],
		["both lose a deadline the task no longer has", ["DESCRIPTION:Deadline: 9 January", "DESCRIPTION:Deadline: 1 May\\nNotes"], {}, ["DESCRIPTION:Notes"]],
		["only the first gets the deadline", ["DESCRIPTION:Deadline: 1 May\\nAgenda", "DESCRIPTION;LANGUAGE=de:Deadline: 2 May\\nNotes\\n"], { deadline: day("2027-01-09") }, ["DESCRIPTION:Deadline: 9 January\\nAgenda", "DESCRIPTION;LANGUAGE=de:Notes\\n"]],
		["one emptied goes away, one the other app left empty stays", ["DESCRIPTION:Agenda", "DESCRIPTION:", "DESCRIPTION:Deadline: 9 January", "DESCRIPTION:Deadline: 1 May\\n"], { deadline: day("2027-01-09") }, ["DESCRIPTION:Deadline: 9 January\\nAgenda", "DESCRIPTION:"]],
	])("settles in one update with more than one description: %s", (_name, lines, patch, expected) => {
		const t = task(patch);
		const once = updated(withDescriptions(...lines), t);
		expect(descriptions(once)).toEqual(expected);
		expect(updatedEvent(once, t, LATER)).toBe(once);
	});

	it("settles in one update, however many descriptions there are", async () => {
		const line = fc.constantFrom("Deadline: 1 May", "Deadline: 9 January", "Notes", "");
		const description = fc.array(line, { maxLength: 3 }).map((lines) => `DESCRIPTION:${lines.join("\\n")}`);
		await fc.assert(
			fc.property(fc.array(description, { maxLength: 4 }), fc.constantFrom(null, day("2027-01-09")), (lines, deadline) => {
				const t = task({ deadline });
				const once = updated(withDescriptions(...lines), t);
				expect(updatedEvent(once, t, LATER)).toBe(once);
			}),
			{ numRuns: 500 },
		);
	});

	it("writes the version and the time stamps once when they were there twice, and drops no other line", () => {
		const others = ["COMMENT:twice", "COMMENT:twice"];
		const text = stored("SUMMARY:Call the bank", "DTSTART;VALUE=DATE:20270105", "SEQUENCE:4", "LAST-MODIFIED:20261201T000000Z", ...others, "SEQUENCE:9", "DTSTAMP:20261202T000000Z", "LAST-MODIFIED:20261202T000000Z");
		const out = updated(text, task({ scheduled: day("2027-01-07") }));
		expect(eventLines(out).filter((l) => /^(SEQUENCE|DTSTAMP|LAST-MODIFIED)[;:]/u.test(l)).sort()).toEqual(["DTSTAMP:20261228T083015Z", "LAST-MODIFIED:20261228T083015Z", "SEQUENCE:5"]);
		expect(eventLines(out).filter((l) => l.startsWith("COMMENT"))).toEqual(others);
	});
});

describe("the values both sides agreed on, as a link keeps them", () => {
	const at10 = timed("2027-01-05T10:00", BERLIN);

	it.each<[string, Partial<Task>, Record<string, string>]>([
		["a day", {}, { title: "Call the bank", start: "2027-01-05", minutes: "30", status: "open", deadline: "", shownAs: "free" }],
		["a time, a length and a deadline", { scheduled: at10, plannedDurationMin: 45, deadline: day("2027-01-09") }, { title: "Call the bank", start: "2027-01-05T10:00 Europe/Berlin", minutes: "45", status: "open", deadline: "Deadline: 9 January", shownAs: "busy" }],
		["a completed task, its title without the ✓", { status: "completed", completedAt: NOW }, { title: "Call the bank", start: "2027-01-05", minutes: "30", status: "completed", deadline: "", shownAs: "free" }],
		["a title with a character no calendar text may hold", { title: "a\u0007b" }, { title: "ab", start: "2027-01-05", minutes: "30", status: "open", deadline: "", shownAs: "free" }],
	])("are one short text a field: %s", (_name, patch, values) => {
		expect(syncedValues(task(patch))).toEqual(values);
	});

	it.each<[string, Partial<Task>]>([
		["a day", { plannedDurationMin: 90 }],
		["a time", { scheduled: at10, deadline: day("2027-01-09") }],
		["a time in UTC, completed", { scheduled: timed("2027-01-05T10:00", "UTC"), status: "completed" }],
	])("read back as the task they were made from: %s", (_name, patch) => {
		const t = task(patch);
		const read = readSyncedValues(syncedValues(t, "chosen"))!;
		expect(read.shownAs).toBe("chosen");
		expect(read.task).toMatchObject({ title: t.title, status: t.status, scheduled: t.scheduled });
		expect(syncedValues({ ...read.task, deadline: t.deadline }, "chosen")).toEqual(syncedValues(t, "chosen"));
	});

	it.each<[string, Record<string, string | undefined>]>([
		["one is missing", { deadline: undefined }],
		["the day does not exist", { start: "2027-02-30" }],
		["the zone is no zone", { start: "2027-01-05T10:00 Somewhere" }],
		["the time has no zone", { start: "2027-01-05T10:00" }],
		["the length is no number", { minutes: "soon" }],
		["the length is nothing", { minutes: "0" }],
		["the status is no status", { status: "maybe" }],
		["how the time shows is not known", { shownAs: "red" }],
	])("are not known at all when %s", (_name, damage) => {
		const values = Object.fromEntries(Object.entries({ ...syncedValues(task()), ...damage }).filter((e): e is [string, string] => e[1] !== undefined));
		expect(readSyncedValues(values)).toBeNull();
	});

	it("are not known in a link without any, and a value of a later version does no harm", () => {
		expect(readSyncedValues({})).toBeNull();
		expect(readSyncedValues({ ...syncedValues(task()), place: "Room 4" })).not.toBeNull();
	});

	describe("when the answer to a send was lost", () => {
		const base = { scheduled: at10, plannedDurationMin: 45 };
		const sent = { title: "Call Ann", scheduled: timed("2027-01-06T15:00", BERLIN), plannedDurationMin: 90 };
		const known = (patch: Partial<Task>, shownAs?: ShownAs) => readSyncedValues(syncedValues(task(patch), shownAs))!;

		it.each<[string, Partial<Task>, Partial<Task>]>([
			["the event says all that was sent", sent, sent],
			["the event says nothing of it", base, base],
			["the calendar changed the title since", { ...sent, title: "Call Sam" }, { ...sent, title: "Call the bank" }],
			["the calendar moved it since", { ...sent, scheduled: day("2027-01-09") }, { ...sent, scheduled: at10 }],
			["the calendar changed the length since", { ...sent, plannedDurationMin: 20 }, { ...sent, plannedDurationMin: 45 }],
			["the calendar made it several days long since", { ...sent, plannedDurationMin: 4000 }, { ...sent, plannedDurationMin: 45 }],
		])("are the sent ones where the event says them, else the older ones: %s", (_name, says, agreed) => {
			expect(agreedValues(known(base), known(sent), read(newEvent(task(says), "u1", NOW)))).toEqual(known(agreed));
		});

		it("say how the time shows as it was sent once the event shows it so", () => {
			const wholeDay = day("2027-01-05");
			const shown = (scheduled: DateSpec) => agreedValues(known({ scheduled: wholeDay }), known({ scheduled: at10 }), read(newEvent(task({ scheduled }), "u1", NOW))).shownAs;
			expect([shown(at10), shown(wholeDay)]).toEqual(["busy", "free"]);
		});
	});

	it("say what a changed event says for its task, and that it is over several days", () => {
		const moved = stored("SUMMARY:✓ Call Ann", "DTSTART;VALUE=DATE:20270108", "DTEND;VALUE=DATE:20270111");
		const values = valuesIn(read(moved), task({ plannedDurationMin: 45 }), "free");
		expect(values).toEqual({ ...syncedValues(task({ title: "Call Ann", scheduled: day("2027-01-08"), plannedDurationMin: 45 })), days: "several" });
		expect(readSyncedValues(values)!.severalDays).toBe(true);
		expect(readSyncedValues(syncedValues(task()))!.severalDays).toBe(false);
	});
});
