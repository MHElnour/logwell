import { describe, expect, it } from "vitest";
import { type CalendarContext, layoutMonth, layoutWeek, monthGrid, weekDays } from "../../src/domain/calendar";
import { completedRows } from "../../src/domain/queries";
import { indexOccurrenceRecords, occurrenceRecordId } from "../../src/domain/recurrence";
import { writeRepeat } from "../../src/domain/repeat";
import type { OccurrenceOverride, OccurrenceRecord, Repeat, Task } from "../../src/domain/types";
import { at, day } from "../persistence/fixtures";
import { dateRange, done, movedDate, movesOf, noted, repeating, rule, series, skipped } from "./recurrence-fixtures";

// A repeating task shows every occurrence in the visible range (fixed mode), the current one first
// among them; done ones are marked, skipped ones are hidden, an after-completion series shows its next date only.

const BERLIN = "Europe/Berlin";

function ctxFor(records: OccurrenceRecord[] = [], today = "2026-10-05", notes: OccurrenceOverride[] = []): CalendarContext {
	const map = new Map<string, OccurrenceRecord>(records.map((r) => [occurrenceRecordId(r.taskId, r.occurrenceDate), r]));
	return { zone: BERLIN, today, now: `${today}T10:00:00.000Z`, weekStart: "MO", records: indexOccurrenceRecords(map), overrides: indexOccurrenceRecords(new Map(notes.map((o) => [occurrenceRecordId(o.taskId, o.occurrenceDate), o]))), movesOf: movesOf(...notes) };
}

/** Kinds by date over the days of a range, for one series. */
function kinds(t: Task, days: string[], ctx: CalendarContext): Record<string, string[]> {
	const layout = layoutWeek([t], days, ctx);
	const out: Record<string, string[]> = {};
	for (const d of days) {
		const all = (layout.allDay.get(d) ?? []).filter((e) => e.kind === "date").map((e) => String(e.occurrence));
		const timed = (layout.timed.get(d) ?? []).map((s) => `${String(s.occurrence)}@${Math.floor(s.startMin / 60)}:${String(s.startMin % 60).padStart(2, "0")}`);
		if (all.length + timed.length > 0) out[d] = [...all, ...timed];
	}
	return out;
}

const WEEK = weekDays("2026-10-05", "MO"); // Mon Oct 5 .. Sun Oct 11

describe("fixed schedules", () => {
	it("shows the current occurrence, then the future ones; the task's own scheduled (null) adds nothing", () => {
		const t = repeating(series("2026-10-05", rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] })));
		expect(kinds(t, WEEK, ctxFor())).toEqual({ "2026-10-05": ["current"], "2026-10-07": ["future"], "2026-10-09": ["future"] });
	});

	it("marks done ones, hides skipped ones; #264: a day left open is missed once the next one arrives", () => {
		const t = repeating(series("2026-10-01", rule()));
		const records = [done("2026-10-01"), done("2026-10-02"), skipped("2026-10-03", true)];
		const k = kinds(t, WEEK, ctxFor(records));
		// Records cover Oct 1-3 and today is Oct 5: Oct 4 is missed, Oct 5 the current one.
		expect(k["2026-10-05"]).toEqual(["current"]);
		expect(k["2026-10-06"]).toEqual(["future"]);
		const before = kinds(t, weekDays("2026-09-30", "MO"), ctxFor(records));
		expect(before).toMatchObject({ "2026-10-01": ["done"], "2026-10-02": ["done"], "2026-10-04": ["missed"] });
		expect(before["2026-10-03"]).toBeUndefined(); // skipped
	});

	it("a done occurrence is never past; an open overdue one is", () => {
		const t = repeating(series("2026-10-01", rule({ interval: 3 })));
		const layout = layoutWeek([t], ["2026-10-01", "2026-10-04", "2026-10-05"], ctxFor([done("2026-10-01")]));
		const entry = (d: string) => layout.allDay.get(d)![0] as { past: boolean; occurrence: string };
		expect(entry("2026-10-01")).toMatchObject({ occurrence: "done", past: false });
		expect(entry("2026-10-04")).toMatchObject({ occurrence: "current", past: true });
	});

	it("an ended series shows its records only", () => {
		const t = repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-04T10:00:00.000Z"));
		const days = weekDays("2026-09-30", "MO");
		const k = kinds(t, days, ctxFor([done("2026-10-01"), done("2026-10-02"), skipped("2026-10-03")]));
		expect(k).toEqual({ "2026-10-01": ["done"], "2026-10-02": ["done"] });
	});

	it("#221: a day the rule no longer gives shows for its note, all day, and is never past", () => {
		const t = repeating(series("2026-10-01", [["2026-10-01", rule()], ["2026-10-03", rule({ freq: "weekly", weekdays: ["FR"], time: "09:00", tz: BERLIN })]]));
		const days = weekDays("2026-09-30", "MO");
		// Friday Oct 2 is the last date that arrived; the note of Saturday Oct 3 was linked before the rule changed.
		const ctx = ctxFor([], "2026-10-04", [noted("2026-10-03")]);
		expect(kinds(t, days, ctx)).toEqual({ "2026-10-01": ["missed"], "2026-10-02": ["current"], "2026-10-03": ["noted"] });
		expect(layoutWeek([t], days, ctx).allDay.get("2026-10-03")![0]).toMatchObject({ occurrence: "noted", past: false });
	});

	it("#221: a skipped day stays hidden when it has a note", () => {
		const t = repeating(series("2026-10-05", rule()));
		expect(kinds(t, ["2026-10-05"], ctxFor([skipped("2026-10-05")], "2026-10-05", [noted("2026-10-05")]))).toEqual({});
	});

	describe("a task that no longer repeats", () => {
		const records = [done("2026-10-05"), skipped("2026-10-06"), done("2026-10-08")];
		const plain = (patch: Partial<Task> = {}) => repeating(null, { plannedDurationMin: 45, ...patch });

		it("#221: its done days and its days with a note stay on their dates, all day and never past; a skipped day stays hidden", () => {
			const ctx = ctxFor(records, "2026-10-11", [noted("2026-10-06"), noted("2026-10-07"), noted("2026-10-08")]);
			expect(kinds(plain(), WEEK, ctx)).toEqual({ "2026-10-05": ["done"], "2026-10-07": ["noted"], "2026-10-08": ["done"] });
			expect(layoutWeek([plain()], WEEK, ctx).allDay.get("2026-10-07")![0]).toMatchObject({ occurrence: "noted", past: false });
		});

		it.each([
			["a day", { kind: "date" as const, date: "2026-10-08" }, ["null", "done"]],
			["a time in another zone", { kind: "datetime" as const, local: "2026-10-07T22:00", tz: "America/New_York" }, ["done", "null@4:00"]],
		])("#221: a kept day on the date of its own schedule (%s) shows beside the task, and the month counts both", (_name, scheduled, both) => {
			const ctx = ctxFor(records, "2026-10-05", [noted("2026-10-07")]);
			expect(kinds(plain({ scheduled }), WEEK, ctx)).toEqual({ "2026-10-05": ["done"], "2026-10-07": ["noted"], "2026-10-08": both });
			const cell = layoutMonth([plain({ scheduled })], monthGrid("2026-10-05", "MO"), "2026-10", ctx).flat().find((c) => c.date === "2026-10-08")!;
			expect(cell).toMatchObject({ count: 2, more: 0 });
		});

		it("#221: its deadline shows beside its kept days", () => {
			const t = plain({ deadline: { kind: "date", date: "2026-10-08" } });
			const { allDay } = layoutWeek([t], WEEK, ctxFor(records));
			expect(allDay.get("2026-10-08")!.map((e) => e.kind).sort()).toEqual(["date", "deadline"]);
		});

		it("#221: its done days are Completed rows of their own, without a time", () => {
			const t = plain({ scheduled: { kind: "date", date: "2026-10-12" } });
			const rows = completedRows([], [{ task: t, record: records[0]! }], new Map([[t.id, t]]), { today: "2026-10-09", zone: BERLIN, upcomingDays: 14, weekStart: "MO", movesOf: movesOf() });
			expect(rows).toMatchObject([{ schedule: { kind: "date", date: "2026-10-05" }, occurrence: { date: "2026-10-05", status: "done" } }]);
		});
	});

	it("a date end stops the projection", () => {
		const t = repeating(series("2026-10-05", rule(), { kind: "date", date: "2026-10-07" }));
		expect(Object.keys(kinds(t, WEEK, ctxFor()))).toEqual(["2026-10-05", "2026-10-06", "2026-10-07"]);
	});
});

describe("after completion", () => {
	it("shows only the next date, and the done ones (done early: the next date is earlier than the done record)", () => {
		const t = repeating(series("2026-10-10", rule({ interval: 3, afterCompletion: true })));
		// Due Oct 10, done on Oct 5: the next date is Oct 8 (completion day + 3), before the done record's date.
		const k = kinds(t, WEEK, ctxFor([done("2026-10-10", "2026-10-05")]));
		expect(k).toEqual({ "2026-10-08": ["current"], "2026-10-10": ["done"] });
		// Nothing is projected past the next date.
		expect(kinds(t, weekDays("2026-10-12", "MO"), ctxFor([done("2026-10-10", "2026-10-05")]))).toEqual({});
	});
});

describe("timed series and DST", () => {
	const nine = rule({ time: "09:00", tz: BERLIN });

	it("keeps 09:00 wall time across the European DST days (Oct 25 and Mar 29)", () => {
		const t = repeating(series("2026-10-23", nine));
		const days = dateRange("2026-10-23", "2026-10-29");
		const c = ctxFor([], "2026-10-23");
		const layout = layoutWeek([t], days, c);
		for (const d of days) expect(layout.timed.get(d)).toMatchObject([{ startMin: 540, endLocal: "09:30" }]);
		const spring = repeating(series("2026-03-27", nine));
		const sd = dateRange("2026-03-27", "2026-04-02");
		const sl = layoutWeek([spring], sd, ctxFor([], "2026-03-27"));
		for (const d of sd) expect(sl.timed.get(d)).toMatchObject([{ startMin: 540 }]);
	});

	it("shows a series stored in another zone at the display-zone wall time", () => {
		// 09:00 in New York is 15:00 in Berlin in October (both on summer time) and 15:00 again after Berlin
		// moves back on Oct 25 only when New York also did: here NY is still on summer time, Berlin is not.
		const t = repeating(series("2026-10-23", rule({ time: "09:00", tz: "America/New_York" })));
		const layout = layoutWeek([t], ["2026-10-23", "2026-10-26"], ctxFor([], "2026-10-23"));
		expect(layout.timed.get("2026-10-23")![0]!.startMin).toBe(15 * 60);
		expect(layout.timed.get("2026-10-26")![0]!.startMin).toBe(14 * 60);
	});

	it("#221: an entry carries its occurrence's own date, also when the display zone or midnight puts it on another day", () => {
		// 20:00 in New York is 02:00 the next day in Berlin; the block runs past the following midnight.
		const t = repeating(series("2026-10-05", rule({ freq: "weekly", weekdays: ["MO"], time: "20:00", tz: "America/New_York" })), { plannedDurationMin: 23 * 60 });
		const { timed } = layoutWeek([t], WEEK, ctxFor());
		expect([...timed.values()].flat().map((s) => [s.date, s.day])).toEqual([["2026-10-06", "2026-10-05"], ["2026-10-07", "2026-10-05"]]);
		const plain = repeating(null, { scheduled: { kind: "date", date: "2026-10-06" } });
		expect(layoutWeek([plain], WEEK, ctxFor()).allDay.get("2026-10-06")![0]!.day).toBeNull();
	});

	it("a timed occurrence is past once its end has passed, a done one never", () => {
		const t = repeating(series("2026-10-05", nine), { plannedDurationMin: 60 });
		const c = ctxFor([{ ...done("2026-10-05"), due: { kind: "datetime", local: "2026-10-05T09:00", tz: BERLIN } }], "2026-10-06");
		const layout = layoutWeek([t], ["2026-10-05", "2026-10-06"], { ...c, now: "2026-10-06T12:00:00.000Z" });
		expect(layout.timed.get("2026-10-05")![0]).toMatchObject({ occurrence: "done", past: false });
		expect(layout.timed.get("2026-10-06")![0]).toMatchObject({ occurrence: "current", past: true });
	});
});

describe("month grids", () => {
	function monthCounts(t: Task, anchor: string): Record<string, number> {
		const grid = monthGrid(anchor, "MO");
		const cells = layoutMonth([t], grid, anchor.slice(0, 7), ctxFor([], "2026-01-01")).flat();
		return Object.fromEntries(cells.filter((c) => c.count > 0 && c.inMonth).map((c) => [c.date, c.count]));
	}

	it("monthly on the 31st: February and April fall on their last day, never chained", () => {
		const t = repeating(series("2026-01-31", rule({ freq: "monthly" })));
		expect(monthCounts(t, "2026-02-01")).toEqual({ "2026-02-28": 1 });
		expect(monthCounts(t, "2026-03-01")).toEqual({ "2026-03-31": 1 });
		expect(monthCounts(t, "2026-04-01")).toEqual({ "2026-04-30": 1 });
		const leap = repeating(series("2027-12-31", rule({ freq: "monthly" })));
		expect(monthCounts(leap, "2028-02-01")).toEqual({ "2028-02-29": 1 });
	});

	it("a month cell counts the occurrence once, and shows it with its kind", () => {
		const t = repeating(series("2026-10-05", rule({ freq: "weekly", weekdays: ["MO"] })));
		const cells = layoutMonth([t], monthGrid("2026-10-01", "MO"), "2026-10", ctxFor()).flat();
		const mondays = cells.filter((c) => c.count > 0 && c.inMonth).map((c) => [c.date, (c.shown[0] as { occurrence: string }).occurrence]);
		expect(mondays).toEqual([["2026-10-05", "current"], ["2026-10-12", "future"], ["2026-10-19", "future"], ["2026-10-26", "future"]]);
	});
});

describe("the Completed rows do not depend on date order", () => {
	it("orders done occurrences by resolvedAt even when a later resolution has an earlier date", () => {
		const t = repeating(series("2026-10-10", rule({ interval: 3, afterCompletion: true })));
		const late = { ...done("2026-10-10", "2026-10-05"), resolvedAt: "2026-10-05T10:00:00.000Z" };
		const early = { ...done("2026-10-08", "2026-10-08"), resolvedAt: "2026-10-08T10:00:00.000Z" };
		const ctx = { today: "2026-10-09", zone: BERLIN, upcomingDays: 14, weekStart: "MO" as const, movesOf: movesOf() };
		const rows = completedRows([], [{ task: t, record: late }, { task: t, record: early }], new Map([[t.id, t]]), ctx);
		expect(rows.map((r) => r.occurrence!.date)).toEqual(["2026-10-08", "2026-10-10"]);
	});
});

describe("a moved date in the calendar", () => {
	// Every Monday from Oct 5; today is Monday, Oct 5.
	const mondays = repeating(series("2026-10-05", rule({ freq: "weekly" })));

	it("#13: shows once, on the day it was moved to, by the date it was moved from", () => {
		const to = movedDate("2026-10-12", "2026-10-14");
		expect(kinds(mondays, dateRange("2026-10-05", "2026-10-18"), ctxFor([], "2026-10-05", [to]))).toEqual({ "2026-10-05": ["current"], "2026-10-14": ["future"] });
		const day = layoutWeek([mondays], ["2026-10-14"], ctxFor([], "2026-10-05", [to])).allDay.get("2026-10-14")!;
		expect(day).toMatchObject([{ day: "2026-10-12", date: "2026-10-14" }]);
	});

	it.each<[string, string, Record<string, string[]>]>([
		["out of the week", "2026-10-12", {}],
		["into the week, with a time", "2026-10-07T18:30", { "2026-10-07": ["future@18:30"] }],
	])("#13: a date moved %s", (_name, to, expected) => {
		const from = to < "2026-10-12" ? "2026-10-12" : "2026-10-05";
		const spec = to.includes("T") ? { kind: "datetime" as const, local: to, tz: BERLIN } : to;
		const shown = kinds(mondays, WEEK, ctxFor([], "2026-10-04", [movedDate(from, spec)]));
		expect(shown).toEqual(from === "2026-10-05" ? expected : { "2026-10-05": ["current"], ...expected });
	});

	it("#13: moved onto a day the repeat has, both show", () => {
		const daily = repeating(series("2026-10-05", rule()));
		const ctx = ctxFor([], "2026-10-05", [movedDate("2026-10-06", "2026-10-07")]);
		const all = layoutWeek([daily], ["2026-10-06", "2026-10-07"], ctx).allDay;
		expect(all.get("2026-10-06")).toEqual([]);
		expect(all.get("2026-10-07")!.map((e) => e.day).sort()).toEqual(["2026-10-06", "2026-10-07"]);
	});

	it("#13: a repeat stopped before the new day shows that day's note on the new day", () => {
		const stopped = repeating({ ...mondays.recurrence, endedAt: "2026-10-06T09:00:00.000Z" });
		const own = { ...noted("2026-10-05"), movedTo: { kind: "date" as const, date: "2026-10-08" } };
		expect(kinds(stopped, WEEK, ctxFor([], "2026-10-06", [own]))).toEqual({ "2026-10-08": ["noted"] });
	});

	it("#13: a day with a note and an ignored move keeps showing the note on its own date", () => {
		const tuesdays = repeating(series("2026-10-06", rule({ freq: "weekly" })));
		const own = { ...noted("2026-10-07"), movedTo: { kind: "date" as const, date: "2026-10-09" } };
		expect(kinds(tuesdays, WEEK, ctxFor([], "2026-10-05", [own]))).toEqual({ "2026-10-06": ["current"], "2026-10-07": ["noted"] });
	});
});

describe("a task that keeps its own repeat", () => {
	const kept = (repeat: Repeat, patch: Partial<Task> = {}): Task => ({ ...repeating(null), repeat, scheduled: repeat.start, ...patch });
	const threeDays = rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] });
	const mwf = writeRepeat(threeDays, { kind: "never" }, "2026-10-05");
	const NEXT_WEEK = weekDays("2026-10-12", "MO");
	const [own, future] = [["null"], ["future"]];

	it.each<[string, Task, string[], string, Record<string, string[]>]>([
		["is on its date, with the coming ones of the rule as future ones", kept(mwf), WEEK, "2026-10-05", { "2026-10-05": own, "2026-10-07": future, "2026-10-09": future }],
		["shows the coming ones in a later week", kept(mwf), NEXT_WEEK, "2026-10-05", { "2026-10-12": future, "2026-10-14": future, "2026-10-16": future }],
		["keeps the coming ones when its date moved alone", kept(mwf, { scheduled: day("2026-10-06") }), WEEK, "2026-10-05", { "2026-10-06": own, "2026-10-07": future, "2026-10-09": future }],
		["shows both when its date moved onto a coming one", kept(mwf, { scheduled: day("2026-10-07") }), WEEK, "2026-10-05", { "2026-10-07": [...own, ...future], "2026-10-09": future }],
		["shows no missed days", kept(mwf), WEEK, "2026-10-08", { "2026-10-05": own, "2026-10-09": future }],
		["is only itself when it counts from completion", kept(writeRepeat(rule({ afterCompletion: true }), { kind: "never" }, "2026-10-05")), WEEK, "2026-10-05", { "2026-10-05": own }],
		["stops with its count", kept(writeRepeat(threeDays, { kind: "count", count: 2 }, "2026-10-05")), WEEK, "2026-10-05", { "2026-10-05": own, "2026-10-07": future }],
		["has its time on the coming ones", kept(writeRepeat({ ...threeDays, time: "18:00", tz: BERLIN }, { kind: "date", date: "2026-10-07" }, "2026-10-05")), WEEK, "2026-10-05", { "2026-10-05": ["null@18:00"], "2026-10-07": ["future@18:00"] }],
		[
			"shows a time of another zone on the day and time it has here",
			// 23:00 in New York is 05:00 of the next day in Berlin.
			kept(writeRepeat({ ...rule({ freq: "weekly", weekdays: ["MO"] }), time: "23:00", tz: "America/New_York" }, { kind: "never" }, "2026-10-05")),
			[...WEEK, ...NEXT_WEEK],
			"2026-10-05",
			{ "2026-10-06": ["null@5:00"], "2026-10-13": ["future@5:00"] },
		],
	])("%s", (_name, t, days, today, shown) => {
		expect(kinds(t, days, ctxFor([], today))).toEqual(shown);
	});

	it("names each coming one by its date of the rule, and itself by none", () => {
		const layout = layoutWeek([kept(mwf)], WEEK, ctxFor());
		expect(WEEK.flatMap((d) => layout.allDay.get(d)!.map((e) => e.day))).toEqual([null, "2026-10-07", "2026-10-09"]);
	});

	it("does not call a coming one past, also when its time today is over", () => {
		const t = kept(writeRepeat({ ...rule(), time: "08:00", tz: BERLIN }, { kind: "never" }, "2026-10-04"));
		const layout = layoutWeek([t], ["2026-10-04", "2026-10-05"], ctxFor());
		expect(["2026-10-04", "2026-10-05"].map((d) => layout.timed.get(d)!.map((s) => [s.occurrence, s.past]))).toEqual([[[null, true]], [["future", true]]]);
	});

	it("shows a date moved before the rule's own, and the coming ones after that", () => {
		const t = kept(mwf, { scheduled: at("2026-10-05", "09:00"), repeat: writeRepeat(threeDays, { kind: "never" }, "2026-10-09") });
		expect(kinds(t, WEEK, ctxFor())).toEqual({ "2026-10-05": ["null@9:00"] });
		expect(Object.keys(kinds(t, NEXT_WEEK, ctxFor()))).toEqual(["2026-10-12", "2026-10-14", "2026-10-16"]);
	});
});
