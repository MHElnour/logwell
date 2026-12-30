import { describe, expect, it } from "vitest";
import { type CalendarContext, layoutMonth, layoutWeek, monthGrid, weekDays } from "../../src/domain/calendar";
import { writeRepeat } from "../../src/domain/repeat";
import type { Repeat, Task } from "../../src/domain/types";
import { at, day } from "../persistence/fixtures";
import { dateRange, repeating, rule } from "./recurrence-fixtures";

// A repeating task shows its own entry on its date and the coming dates of its rule as previews; one that counts from
// completion shows its own entry only.

const BERLIN = "Europe/Berlin";

const ctxFor = (today = "2026-10-05"): CalendarContext => ({ zone: BERLIN, today, now: `${today}T10:00:00.000Z`, weekStart: "MO" });

/** What shows by date: "own" for the task's entry, "coming" for a preview, with the time of a timed one. */
function kinds(t: Task, days: string[], ctx: CalendarContext): Record<string, string[]> {
	const layout = layoutWeek([t], days, ctx);
	const kind = (coming: string | null) => (coming === null ? "own" : "coming");
	const out: Record<string, string[]> = {};
	for (const d of days) {
		const all = (layout.allDay.get(d) ?? []).filter((e) => e.kind === "date").map((e) => kind(e.coming));
		const timed = (layout.timed.get(d) ?? []).map((s) => `${kind(s.coming)}@${Math.floor(s.startMin / 60)}:${String(s.startMin % 60).padStart(2, "0")}`);
		if (all.length + timed.length > 0) out[d] = [...all, ...timed];
	}
	return out;
}

const WEEK = weekDays("2026-10-05", "MO"); // Mon Oct 5 .. Sun Oct 11

describe("a task that keeps its own repeat", () => {
	const kept = (repeat: Repeat, patch: Partial<Task> = {}): Task => ({ ...repeating(null), repeat, scheduled: repeat.start, ...patch });
	const threeDays = rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] });
	const mwf = writeRepeat(threeDays, { kind: "never" }, "2026-10-05");
	const NEXT_WEEK = weekDays("2026-10-12", "MO");
	const [own, coming] = [["own"], ["coming"]];

	it.each<[string, Task, string[], string, Record<string, string[]>]>([
		["is on its date, with the coming ones of the rule as previews", kept(mwf), WEEK, "2026-10-05", { "2026-10-05": own, "2026-10-07": coming, "2026-10-09": coming }],
		["shows the coming ones in a later week", kept(mwf), NEXT_WEEK, "2026-10-05", { "2026-10-12": coming, "2026-10-14": coming, "2026-10-16": coming }],
		["keeps the coming ones when its date moved alone", kept(mwf, { scheduled: day("2026-10-06") }), WEEK, "2026-10-05", { "2026-10-06": own, "2026-10-07": coming, "2026-10-09": coming }],
		["shows both when its date moved onto a coming one", kept(mwf, { scheduled: day("2026-10-07") }), WEEK, "2026-10-05", { "2026-10-07": [...own, ...coming], "2026-10-09": coming }],
		["shows no missed days", kept(mwf), WEEK, "2026-10-08", { "2026-10-05": own, "2026-10-09": coming }],
		["is only itself when it counts from completion", kept(writeRepeat(rule({ afterCompletion: true }), { kind: "never" }, "2026-10-05")), WEEK, "2026-10-05", { "2026-10-05": own }],
		["stops with its count", kept(writeRepeat(threeDays, { kind: "count", count: 2 }, "2026-10-05")), WEEK, "2026-10-05", { "2026-10-05": own, "2026-10-07": coming }],
		["has its time on the coming ones", kept(writeRepeat({ ...threeDays, time: "18:00", tz: BERLIN }, { kind: "date", date: "2026-10-07" }, "2026-10-05")), WEEK, "2026-10-05", { "2026-10-05": ["own@18:00"], "2026-10-07": ["coming@18:00"] }],
		[
			"shows a time of another zone on the day and time it has here",
			// 23:00 in New York is 05:00 of the next day in Berlin.
			kept(writeRepeat({ ...rule({ freq: "weekly", weekdays: ["MO"] }), time: "23:00", tz: "America/New_York" }, { kind: "never" }, "2026-10-05")),
			[...WEEK, ...NEXT_WEEK],
			"2026-10-05",
			{ "2026-10-06": ["own@5:00"], "2026-10-13": ["coming@5:00"] },
		],
		["stops at its end date", kept(writeRepeat(rule(), { kind: "date", date: "2026-10-07" }, "2026-10-05")), WEEK, "2026-10-05", { "2026-10-05": own, "2026-10-06": coming, "2026-10-07": coming }],
	])("%s", (_name, t, days, today, shown) => {
		expect(kinds(t, days, ctxFor(today))).toEqual(shown);
	});

	it("names each coming one by its date of the rule, and itself by none", () => {
		const layout = layoutWeek([kept(mwf)], WEEK, ctxFor());
		expect(WEEK.flatMap((d) => layout.allDay.get(d)!.map((e) => e.coming))).toEqual([null, "2026-10-07", "2026-10-09"]);
	});

	it("flags a preview whose time today is over like the task's own entry", () => {
		const t = kept(writeRepeat({ ...rule(), time: "08:00", tz: BERLIN }, { kind: "never" }, "2026-10-04"));
		const layout = layoutWeek([t], ["2026-10-04", "2026-10-05"], ctxFor());
		expect(["2026-10-04", "2026-10-05"].map((d) => layout.timed.get(d)!.map((s) => [s.coming, s.past]))).toEqual([[[null, true]], [["2026-10-05", true]]]);
	});

	it("shows a date moved before the rule's own, and the coming ones after that", () => {
		const t = kept(mwf, { scheduled: at("2026-10-05", "09:00"), repeat: writeRepeat(threeDays, { kind: "never" }, "2026-10-09") });
		expect(kinds(t, WEEK, ctxFor())).toEqual({ "2026-10-05": ["own@9:00"] });
		expect(Object.keys(kinds(t, NEXT_WEEK, ctxFor()))).toEqual(["2026-10-12", "2026-10-14", "2026-10-16"]);
	});
});

describe("timed repeats and DST", () => {
	const kept = (start: string, patch: Partial<Task> = {}, time = "09:00", tz = BERLIN): Task => {
		const repeat = writeRepeat(rule({ time, tz }), { kind: "never" }, start);
		return { ...repeating(null), repeat, scheduled: repeat.start, ...patch };
	};

	it.each<[string, string, string]>([
		["the autumn change (Oct 25)", "2026-10-23", "2026-10-29"],
		["the spring change (Mar 29)", "2026-03-27", "2026-04-02"],
	])("keeps 09:00 wall time across %s", (_name, from, to) => {
		const days = dateRange(from, to);
		const layout = layoutWeek([kept(from)], days, ctxFor(from));
		for (const d of days) expect(layout.timed.get(d)).toMatchObject([{ startMin: 540, endLocal: "09:30" }]);
	});

	it("shows a repeat stored in another zone at the display-zone wall time", () => {
		// 09:00 in New York is 15:00 in Berlin on Oct 23; on Oct 26 Berlin has moved back and New York has not.
		const layout = layoutWeek([kept("2026-10-23", {}, "09:00", "America/New_York")], ["2026-10-23", "2026-10-26"], ctxFor("2026-10-23"));
		expect(layout.timed.get("2026-10-23")![0]!.startMin).toBe(15 * 60);
		expect(layout.timed.get("2026-10-26")![0]!.startMin).toBe(14 * 60);
	});

	it("a preview carries its date of the rule, also when the display zone or midnight puts it on another day", () => {
		// Monday 20:00 in New York is 02:00 the next day in Berlin; the block runs past the following midnight.
		const repeat = writeRepeat(rule({ freq: "weekly", weekdays: ["MO"], time: "20:00", tz: "America/New_York" }), { kind: "never" }, "2026-10-05");
		const t: Task = { ...repeating(null), repeat, scheduled: repeat.start, plannedDurationMin: 23 * 60 };
		const { timed } = layoutWeek([t], [...WEEK, ...weekDays("2026-10-12", "MO")], ctxFor());
		expect([...timed.values()].flat().map((s) => [s.date, s.coming])).toEqual([["2026-10-06", null], ["2026-10-07", null], ["2026-10-13", "2026-10-12"], ["2026-10-14", "2026-10-12"]]);
	});
});

describe("month grids", () => {
	function monthCounts(start: string, anchor: string): Record<string, number> {
		const repeat = writeRepeat(rule({ freq: "monthly" }), { kind: "never" }, start);
		const t: Task = { ...repeating(null), repeat, scheduled: repeat.start };
		const cells = layoutMonth([t], monthGrid(anchor, "MO"), anchor.slice(0, 7), ctxFor("2026-01-01")).flat();
		return Object.fromEntries(cells.filter((c) => c.count > 0 && c.inMonth).map((c) => [c.date, c.count]));
	}

	it("monthly on the 31st: February and April show it on their last day, never chained", () => {
		expect(monthCounts("2026-01-31", "2026-02-01")).toEqual({ "2026-02-28": 1 });
		expect(monthCounts("2026-01-31", "2026-03-01")).toEqual({ "2026-03-31": 1 });
		expect(monthCounts("2026-01-31", "2026-04-01")).toEqual({ "2026-04-30": 1 });
		expect(monthCounts("2027-12-31", "2028-02-01")).toEqual({ "2028-02-29": 1 });
	});
});
