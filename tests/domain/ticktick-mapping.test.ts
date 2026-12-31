import { Settings } from "luxon";
import { describe, expect, it } from "vitest";
import {
	dateFromTt,
	dateToTt,
	fieldHashes,
	isSyncable,
	priorityFromTt,
	priorityToTt,
	pulledDatePatch,
	statusFromTt,
	statusToTt,
	syncDateOf,
	type SyncFields,
} from "../../src/domain/ticktick/mapping";
import type { TtTask } from "../../src/domain/ticktick/types";
import type { DateSpec } from "../../src/domain/types";
import { day, timed } from "../persistence/fixtures";
import recorded from "../fixtures/ticktick/recorded.json";

// The pure field mapping between Logwell and TickTick. Driven by responses recorded from
// the real API (tests/fixtures/ticktick/recorded.json).

type Recorded = { status: number; body?: unknown; results?: unknown[] };
const responses = recorded.responses as unknown as Record<string, Recorded>;

function task(key: string, index = 0): TtTask {
	const r = responses[key];
	if (r === undefined) throw new Error(`no recorded response ${key}`);
	const v = r.body !== undefined ? r.body : r.results?.[index];
	const t: unknown = Array.isArray(v) ? (v as unknown[])[index] : v;
	return t as TtTask;
}

describe("priority", () => {
	it.each([
		["high", 5, 1],
		["medium", 3, 2],
		["low", 1, 3],
		["none", 0, 0],
	] as const)("maps %s both ways: TickTick %i and Logwell %i", (_name, tt, logwell) => {
		expect(priorityFromTt(tt)).toBe(logwell);
		expect(priorityToTt(logwell)).toBe(tt);
	});

	it.each([2, 4, 7, -1, 99, undefined, Number.NaN])("reads an unknown or missing value (%s) as none", (value) => {
		expect(priorityFromTt(value)).toBe(0);
	});

	it("reads the recorded Call the bank task (5) as high", () => {
		expect(priorityFromTt(task("10-tasks/01-create-all-day-task").priority)).toBe(1);
	});
});

describe("status (and the won't do decision)", () => {
	it.each([
		["0 as open", 0, "open"],
		["2 as completed", 2, "completed"],
		["-1 (won't do) as completed", -1, "completed"],
		["a missing status as open", undefined, "open"],
		["an unknown status as open", 7, "open"],
	] as const)("reads %s", (_name, status, expected) => {
		expect(statusFromTt(status)).toBe(expected);
	});

	it.each([
		["open", 0],
		["completed", 2],
	] as const)("sends a Logwell %s task as %i", (status, expected) => {
		expect(statusToTt(status)).toBe(expected);
	});

	it.each([
		["won't do task", "probe/15-wontdo-set--1"],
		["task from the completed list", "10-tasks/09-list-completed-in-window"],
	])("reads the recorded %s as completed", (_name, key) => {
		expect(statusFromTt(task(key).status)).toBe("completed");
	});

	it("reads a reopened task as open although completedTime stays set", () => {
		const t = task("10-tasks/10-reopen-task-status-0");
		expect(t.completedTime).toBeDefined();
		expect(statusFromTt(t.status)).toBe("open");
	});
});

describe("isSyncable", () => {
	const normal = "10-tasks/01-create-all-day-task";

	it.each<[string, string, Partial<TtTask>, Partial<TtTask>, boolean]>([
		["syncs a normal task", normal, {}, {}, true],
		["syncs a checklist task", "probe/12-checklist-create", {}, { kind: "CHECKLIST" }, true],
		["does not sync a repeating task", "30-recurrence/01-create-weekly-repeating-task", {}, { repeatFlag: expect.stringContaining("RRULE") as string }, false],
		["does not sync a TickTick note", normal, { kind: "NOTE" }, { kind: "NOTE" }, false],
		["treats an empty repeatFlag as not repeating", normal, { repeatFlag: "" }, { repeatFlag: "" }, true],
	])("%s", (_name, key, patch, holds, syncable) => {
		const t = { ...task(key), ...patch };
		expect(t).toMatchObject(holds);
		expect(isSyncable(t)).toBe(syncable);
	});
});

describe("syncDateOf (push)", () => {
	const a = day("2026-10-08");
	const b = day("2026-10-12");

	it.each([
		["the deadline when both are set", a, b, b],
		["the deadline when there is no schedule", null, b, b],
		["the schedule when there is no deadline", a, null, a],
		["null with neither", null, null, null],
	])("is %s", (_name, scheduled, deadline, expected) => {
		expect(syncDateOf({ scheduled, deadline })).toEqual(expected);
	});
});

describe("dateToTt (push)", () => {
	it.each([
		["a date as local midnight of the display zone, start equal to due", day("2026-10-08"), "Europe/Moscow", "2026-10-08T00:00:00+0300", true],
		["a datetime as its wall time in its own zone, ignoring the display zone", timed("2026-10-08T09:30", "Europe/Moscow"), "America/New_York", "2026-10-08T09:30:00+0300", false],
	])("sends %s", (_name, spec, display, at, isAllDay) => {
		expect(dateToTt(spec, display)).toEqual({ startDate: at, dueDate: at, isAllDay, timeZone: "Europe/Moscow" });
	});

	it.each([
		["a date before the spring DST change", day("2026-03-07"), "America/New_York", "2026-03-07T00:00:00-0500"],
		["a date on the day of the spring change", day("2026-03-08"), "America/New_York", "2026-03-08T00:00:00-0500"],
		["a date after the spring change", day("2026-03-09"), "America/New_York", "2026-03-09T00:00:00-0400"],
		["a date on the day of the autumn change", day("2026-11-01"), "America/New_York", "2026-11-01T00:00:00-0400"],
		["a date after the autumn change", day("2026-11-02"), "America/New_York", "2026-11-02T00:00:00-0500"],
		["a datetime in a zone with a different offset on that day", timed("2026-07-01T18:00", "America/New_York"), "Europe/Moscow", "2026-07-01T18:00:00-0400"],
		["a wall time inside a spring-forward gap, moved to the first valid time", timed("2026-03-08T02:30", "America/New_York"), "Europe/Moscow", "2026-03-08T03:30:00-0400"],
	])("uses the offset of that day: %s", (_name, spec, display, dueDate) => {
		expect(dateToTt(spec, display).dueDate).toBe(dueDate);
	});

	it("keeps the day for a date whose midnight does not exist in the zone", () => {
		// Sao Paulo skipped 00:00 on 2018-11-04 (clocks went from 00:00 to 01:00).
		const sent = dateToTt(day("2018-11-04"), "America/Sao_Paulo");
		expect(dateFromTt({ ...sent, timeZone: "America/Sao_Paulo" }, "UTC")).toEqual(day("2018-11-04"));
	});
});

describe("dates on a device whose language writes other digits", () => {
	it("#100: a timed date goes up and comes down with the digits 0 to 9", () => {
		const before = Settings.defaultLocale;
		Settings.defaultLocale = "ar-EG";
		try {
			expect(dateToTt(timed("2026-10-21T07:45", "Europe/Moscow"), "UTC").dueDate).toBe("2026-10-21T07:45:00+0300");
			expect(dateFromTt({ dueDate: "2026-10-22T04:15:00.000+0000", isAllDay: false, timeZone: "Europe/Moscow" }, "UTC")).toEqual(timed("2026-10-22T07:15", "Europe/Moscow"));
		} finally {
			Settings.defaultLocale = before;
		}
	});
});

describe("dateFromTt (pull)", () => {
	const allDay = "10-tasks/01-create-all-day-task";

	it.each<[string, string, string, Partial<TtTask>, DateSpec]>([
		["an all-day task as the date in its own zone", allDay, "UTC", { dueDate: "2026-10-07T21:00:00.000+0000" }, day("2026-10-08")],
		["an all-day task the same in another display zone (the fallback is only for a missing zone)", allDay, "America/New_York", {}, day("2026-10-08")],
		["a timed task as wall time in its zone with that tz", "10-tasks/03-create-timed-task", "UTC", {}, timed("2026-10-08T10:00", "Europe/Moscow")],
		["a start-only task the same way", "probe/02-v7b-create-start-only", "UTC", {}, timed("2026-10-09T09:00", "Europe/Moscow")],
		["an all-day task of the weekly repeating probe", "30-recurrence/01-create-weekly-repeating-task", "UTC", {}, day("2026-10-08")],
	])("reads the recorded %s", (_name, key, display, holds, expected) => {
		const t = task(key);
		expect(t).toMatchObject(holds);
		expect(dateFromTt(t, display)).toEqual(expected);
	});

	it("keeps one instant for a span sent as start and due: the span is lost", () => {
		const t = task("probe/05-v7b-read-span");
		expect(t.startDate).toBe(t.dueDate);
		expect(dateFromTt(t, "UTC")).toEqual(timed("2026-10-09T10:00", "Europe/Moscow"));
	});

	it.each<[string, boolean, string, DateSpec]>([
		["an all-day task on the day of the autumn change", true, "2026-11-01T04:00:00.000+0000", day("2026-11-01")],
		["an all-day task after the autumn change", true, "2026-11-02T05:00:00.000+0000", day("2026-11-02")],
		["an all-day task on the day of the spring change", true, "2026-03-08T05:00:00.000+0000", day("2026-03-08")],
		["an all-day task after the spring change", true, "2026-03-09T04:00:00.000+0000", day("2026-03-09")],
		["a timed task on the fall-back day", false, "2026-11-01T14:30:00.000+0000", timed("2026-11-01T09:30", "America/New_York")],
	])("reads across the New York DST change: %s", (_name, isAllDay, dueDate, expected) => {
		expect(dateFromTt({ isAllDay, timeZone: "America/New_York", dueDate }, "UTC")).toEqual(expected);
	});

	it("uses the fallback zone when the task has no usable zone", () => {
		const t = { isAllDay: false, dueDate: "2026-10-07T21:00:00.000+0000" };
		expect(dateFromTt(t, "Europe/Moscow")).toEqual(timed("2026-10-08T00:00", "Europe/Moscow"));
		expect(dateFromTt({ ...t, timeZone: "Not/AZone" }, "Europe/Moscow")).toEqual(timed("2026-10-08T00:00", "Europe/Moscow"));
	});

	it.each<[string, () => Parameters<typeof dateFromTt>[0]]>([
		["a task without a date", () => task("10-tasks/04-create-subtask")],
		["an unparseable date", () => ({ dueDate: "next friday", timeZone: "Europe/Moscow" })],
	])("reads %s as null", (_name, tt) => {
		expect(dateFromTt(tt(), "UTC")).toBeNull();
	});

	it("returns a fresh value on every call (the memo is not shared)", () => {
		const t = task("10-tasks/01-create-all-day-task");
		const x = dateFromTt(t, "UTC");
		if (x === null || x.kind !== "date") throw new Error("expected a date");
		x.date = "1999-01-01";
		expect(dateFromTt(t, "UTC")).toEqual(day("2026-10-08"));
	});

	it("round-trips every date and datetime through the push format", () => {
		const specs: [DateSpec, string][] = [
			[day("2026-10-08"), "Europe/Moscow"],
			[day("2026-03-08"), "America/New_York"],
			[day("2026-11-01"), "America/New_York"],
			[day("2026-10-04"), "Pacific/Auckland"],
			[day("2026-12-31"), "Pacific/Kiritimati"],
			[timed("2026-10-08T09:30", "Europe/Moscow"), "UTC"],
			[timed("2026-11-01T01:30", "America/New_York"), "UTC"],
			[timed("2026-07-01T23:59", "America/New_York"), "Europe/Moscow"],
		];
		for (const [spec, display] of specs) {
			const sent = dateToTt(spec, display);
			expect(dateFromTt(sent, "UTC")).toEqual(spec);
		}
	});
});

describe("pulledDatePatch (pull)", () => {
	const a = day("2026-10-08");
	const b = day("2026-10-12");
	const c = day("2026-10-15");
	const nine = timed("2026-10-08T09:00", "Europe/Moscow");
	const ten = timed("2026-10-08T10:00", "Europe/Moscow");

	type Before = Parameters<typeof pulledDatePatch>[0];
	it.each<[string, Before, DateSpec | null, ReturnType<typeof pulledDatePatch>]>([
		["a new task gets the date as both schedule and deadline", null, a, { scheduled: a, deadline: a }],
		["a new task without a date has neither", null, null, { scheduled: null, deadline: null }],
		["with a deadline only, moves the deadline", { scheduled: null, deadline: b }, c, { deadline: c }],
		["with a schedule only, moves the schedule", { scheduled: a, deadline: null }, c, { scheduled: c }],
		["with both different, moves the deadline (the date that was sent) and leaves the schedule", { scheduled: a, deadline: b }, c, { deadline: c }],
		["with schedule equal to deadline, moves both", { scheduled: b, deadline: b }, c, { scheduled: c, deadline: c }],
		["equal timed dates, by wall time and zone, both move", { scheduled: nine, deadline: { ...nine } }, ten, { scheduled: ten, deadline: ten }],
		["the same wall time in another zone is not equal", { scheduled: timed("2026-10-08T09:00", "UTC"), deadline: nine }, ten, { deadline: ten }],
		["a date and a datetime on the same day are not equal", { scheduled: a, deadline: nine }, c, { deadline: c }],
		["an existing task given a timed date keeps the tz of the TickTick task", { scheduled: null, deadline: b }, ten, { deadline: ten }],
		["with no date on either side changes nothing", { scheduled: null, deadline: null }, null, {}],
		["a new date on a dateless task is both, like a new task", { scheduled: null, deadline: null }, a, { scheduled: a, deadline: a }],
		["#120: a date cleared in TickTick clears both dates that differ", { scheduled: a, deadline: b }, null, { scheduled: null, deadline: null }],
		["#120: a date cleared in TickTick clears a deadline alone", { scheduled: null, deadline: b }, null, { deadline: null }],
		["#120: a date cleared in TickTick clears both equal dates", { scheduled: b, deadline: b }, null, { scheduled: null, deadline: null }],
		["#120: a date cleared in TickTick clears a schedule alone", { scheduled: a, deadline: null }, null, { scheduled: null }],
		["omits a deadline that already holds the pulled date", { scheduled: a, deadline: b }, b, {}],
		["omits both dates that already hold the pulled date", { scheduled: b, deadline: b }, b, {}],
	])("%s", (_name, before, pulled, patch) => {
		expect(pulledDatePatch(before, pulled)).toEqual(patch);
	});
});

describe("fieldHashes", () => {
	const base: SyncFields = {
		title: "Call the bank",
		status: "open",
		priority: 1,
		date: day("2026-10-08"),
		parent: null,
		section: null,
		tags: [],
	};

	it("returns one short hex string per field", () => {
		const h = fieldHashes(base);
		expect(Object.keys(h).sort()).toEqual(["date", "parent", "priority", "section", "status", "tags", "title"]);
		for (const v of Object.values(h)) expect(v).toMatch(/^[0-9a-f]{8}$/u);
	});

	it("is stable: equal values hash equal, whatever the key order", () => {
		const reordered: SyncFields = {
			section: null,
			parent: null,
			date: day("2026-10-08"),
			priority: 1,
			status: "open",
			title: "Call the bank",
			tags: [],
		};
		expect(fieldHashes(reordered)).toEqual(fieldHashes(base));
		expect(fieldHashes({ ...base })).toEqual(fieldHashes(base));
	});

	it("is pinned (a change of the hash would make every linked task look edited)", () => {
		expect(fieldHashes(base)).toEqual({
			title: "2308506a",
			status: "1cef50d1",
			priority: "340ca71c",
			date: "8367f66e",
			parent: "77074ba4",
			section: "77074ba4",
			tags: "741638a5",
		});
	});

	it("changes only the hash of the field that changed", () => {
		const before = fieldHashes(base);
		const after = fieldHashes({ ...base, title: "Call the bank today" });
		expect(after.title).not.toBe(before.title);
		expect({ ...after, title: "" }).toEqual({ ...before, title: "" });
	});

	it("tells apart every value of a field", () => {
		const hashes = [
			fieldHashes({ ...base, date: null }).date,
			fieldHashes({ ...base, date: day("2026-10-08") }).date,
			fieldHashes({ ...base, date: day("2026-10-09") }).date,
			fieldHashes({ ...base, date: timed("2026-10-08T09:00", "Europe/Moscow") }).date,
			fieldHashes({ ...base, date: timed("2026-10-08T09:00", "UTC") }).date,
			fieldHashes({ ...base, date: timed("2026-10-08T09:01", "Europe/Moscow") }).date,
		];
		expect(new Set(hashes).size).toBe(hashes.length);
		expect(fieldHashes({ ...base, parent: null }).parent).not.toBe(fieldHashes({ ...base, parent: "" }).parent);
		expect(fieldHashes({ ...base, status: "open" }).status).not.toBe(fieldHashes({ ...base, status: "completed" }).status);
		expect(fieldHashes({ ...base, priority: 0 }).priority).not.toBe(fieldHashes({ ...base, priority: 3 }).priority);
	});

	it("hashes non-ASCII titles and equal dates built separately alike", () => {
		expect(fieldHashes({ ...base, title: "Café ☕" }).title).toBe(fieldHashes({ ...base, title: "Café ☕".normalize("NFC") }).title);
		expect(fieldHashes({ ...base, date: { kind: "date", date: "2026-10-08" } }).date).toBe(fieldHashes(base).date);
	});

	it("matches between a Logwell value and the same value read back from TickTick", () => {
		const fromTt = dateFromTt(dateToTt(day("2026-10-08"), "Europe/Moscow"), "UTC");
		expect(fieldHashes({ ...base, date: fromTt }).date).toBe(fieldHashes(base).date);
	});
});
