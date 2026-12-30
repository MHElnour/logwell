import * as fc from "fast-check";
import { DateTime } from "luxon";
import { describe, expect, it, vi } from "vitest";
import { type CalendarContext, calendarDurationOf, type DayItem, dayHours, dayItems, type DrawnBlock, type FoldedWindow, layoutMonth, layoutWeek, type MonthCell, monthGrid, type TimedSegment, weekDays, type WeekStart } from "../../src/domain/calendar";
import { isDeadlineMissed } from "../../src/domain/queries";
import type { Task } from "../../src/domain/types";
import { day, timed } from "../persistence/fixtures";
import { dateOf, dayNum, fmtMin, weekStartOf, weekStartOfDay } from "../../src/domain/time";
import { movesOf, rule, series } from "./recurrence-fixtures";

describe("calendar layout", () => {
	function task(id: string, patch: Partial<Task> = {}): Task {
		return {
			id,
			title: `Task ${id}`,
			descriptionNote: null,
			categoryId: "inbox",
			tagKeys: [],
			parentId: null,
			sectionId: null,
			scheduled: null,
			deadline: null,
			plannedDurationMin: null,
			urgent: false,
			important: false,
			priority: 0,
			status: "open",
			completedAt: null,
			recurrence: null,
			repeat: null,
			sortKey: id,
			createdAt: "2026-10-01T09:00:00.000Z",
			modifiedAt: "2026-10-01T09:00:00.000Z",
			...patch,
		};
	}

	// 2026-10-02 is a Friday; the week Mon Sep 28 .. Sun Oct 4 crosses a month.
	const ctx: CalendarContext = { zone: "Europe/Berlin", today: "2026-10-02", now: "2026-10-02T10:00:00.000Z", weekStart: "MO", records: new Map(), overrides: new Map(), movesOf: movesOf() };
	const WEEK = weekDays("2026-10-02", "MO");

	function seg(layoutTasks: Task[], day: string, c: CalendarContext = ctx, days = WEEK): TimedSegment[] {
		return layoutWeek(layoutTasks, days, c).timed.get(day) ?? [];
	}

	describe("week helpers", () => {
		it("weekStartOf honors MO, SU and SA", () => {
			// Friday 2026-10-02
			expect(weekStartOf("2026-10-02", "MO")).toBe("2026-09-28");
			expect(weekStartOf("2026-10-02", "SU")).toBe("2026-09-27");
			expect(weekStartOf("2026-10-02", "SA")).toBe("2026-09-26");
			// The start day itself maps to itself.
			expect(weekStartOf("2026-09-28", "MO")).toBe("2026-09-28");
			expect(weekStartOf("2026-09-27", "SU")).toBe("2026-09-27");
			expect(weekStartOf("2026-09-26", "SA")).toBe("2026-09-26");
			// A Sunday belongs to the Monday-start week that began six days earlier.
			expect(weekStartOf("2026-10-04", "MO")).toBe("2026-09-28");
		});

		it("weekDays returns 7 consecutive dates across a month boundary", () => {
			expect(weekDays("2026-10-02", "MO")).toEqual([
				"2026-09-28",
				"2026-09-29",
				"2026-09-30",
				"2026-10-01",
				"2026-10-02",
				"2026-10-03",
				"2026-10-04",
			]);
		});

		it("weekDays crosses a year boundary for every week start", () => {
			// Friday 2027-01-01
			expect(weekDays("2027-01-01", "MO")).toEqual([
				"2026-12-28",
				"2026-12-29",
				"2026-12-30",
				"2026-12-31",
				"2027-01-01",
				"2027-01-02",
				"2027-01-03",
			]);
			expect(weekDays("2027-01-01", "SU")[0]).toBe("2026-12-27");
			expect(weekDays("2027-01-01", "SU")[6]).toBe("2027-01-02");
			expect(weekDays("2027-01-01", "SA")[0]).toBe("2026-12-26");
			expect(weekDays("2027-01-01", "SA")[6]).toBe("2027-01-01");
		});

		it("handles a leap day", () => {
			expect(weekDays("2028-02-29", "MO")).toContain("2028-03-01");
			expect(weekStartOf("2028-03-01", "SU")).toBe("2028-02-27");
		});
	});

	describe("monthGrid", () => {
		function check(anchor: string, ws: WeekStart): string[][] {
			const grid = monthGrid(anchor, ws);
			const flat = grid.flat();
			for (const row of grid) expect(row).toHaveLength(7);
			for (let i = 1; i < flat.length; i++) {
				const prev = new Date(`${flat[i - 1]}T00:00:00Z`).getTime();
				const cur = new Date(`${flat[i]}T00:00:00Z`).getTime();
				expect(cur - prev).toBe(86_400_000);
			}
			// Covers the whole month.
			const ym = anchor.slice(0, 7);
			const inMonth = flat.filter((d) => d.startsWith(ym));
			expect(inMonth[0]).toBe(`${ym}-01`);
			expect(inMonth.length).toBeGreaterThanOrEqual(28);
			return grid;
		}

		it("October 2026 with Monday start is 5 whole weeks from Sep 28 to Nov 1", () => {
			const grid = check("2026-10-15", "MO");
			expect(grid).toHaveLength(5);
			expect(grid[0]?.[0]).toBe("2026-09-28");
			expect(grid[4]?.[6]).toBe("2026-11-01");
		});

		it("February 2026 starts on a Sunday: SU start is exactly 4 whole weeks, MO start 5", () => {
			const su = check("2026-02-10", "SU");
			expect(su).toHaveLength(4);
			expect(su[0]?.[0]).toBe("2026-02-01");
			expect(su[3]?.[6]).toBe("2026-02-28");
			const mo = check("2026-02-10", "MO");
			expect(mo).toHaveLength(5);
			expect(mo[0]?.[0]).toBe("2026-01-26");
			expect(mo[4]?.[6]).toBe("2026-03-01");
		});

		it("August 2026 (starts on Saturday) needs 6 rows with Monday start", () => {
			const grid = check("2026-08-31", "MO");
			expect(grid).toHaveLength(6);
			expect(grid[0]?.[0]).toBe("2026-07-27");
			expect(grid[5]?.[6]).toBe("2026-09-06");
		});

		it("SA start honors the week start and crosses a year boundary", () => {
			const grid = check("2026-12-01", "SA");
			expect(grid[0]?.[0]).toBe("2026-11-28");
			expect(grid.flat()).toContain("2026-12-31");
			const jan = check("2027-01-05", "SA");
			expect(jan[0]?.[0]).toBe("2026-12-26");
		});
	});

	describe("dayHours", () => {
		it("a normal day has 1440 minutes and no marks", () => {
			expect(dayHours("2026-10-02", "Europe/Berlin")).toEqual({
				date: "2026-10-02",
				lengthMin: 1440,
				skipped: null,
				repeated: null,
			});
		});

		it("America/New_York spring forward 2026-03-08: 23 h, 02:00-03:00 skipped", () => {
			expect(dayHours("2026-03-08", "America/New_York")).toEqual({
				date: "2026-03-08",
				lengthMin: 1380,
				skipped: { startMin: 120, endMin: 180 },
				repeated: null,
			});
		});

		it("America/New_York fall back 2026-11-01: 25 h, 01:00-02:00 repeated", () => {
			expect(dayHours("2026-11-01", "America/New_York")).toEqual({
				date: "2026-11-01",
				lengthMin: 1500,
				skipped: null,
				repeated: { startMin: 60, endMin: 120 },
			});
		});

		it("Europe/Berlin 2026-03-29 skips 02:00-03:00 and 2026-10-25 repeats 02:00-03:00", () => {
			const spring = dayHours("2026-03-29", "Europe/Berlin");
			expect(spring.lengthMin).toBe(1380);
			expect(spring.skipped).toEqual({ startMin: 120, endMin: 180 });
			expect(spring.repeated).toBeNull();
			const fall = dayHours("2026-10-25", "Europe/Berlin");
			expect(fall.lengthMin).toBe(1500);
			expect(fall.skipped).toBeNull();
			expect(fall.repeated).toEqual({ startMin: 120, endMin: 180 });
		});

		it("days next to a transition are normal", () => {
			expect(dayHours("2026-03-07", "America/New_York").lengthMin).toBe(1440);
			expect(dayHours("2026-03-09", "America/New_York").lengthMin).toBe(1440);
			expect(dayHours("2026-11-02", "America/New_York").skipped).toBeNull();
		});

		it("Asia/Tokyo has no DST, ever", () => {
			for (const d of ["2026-03-08", "2026-03-29", "2026-10-25", "2026-11-01"]) {
				expect(dayHours(d, "Asia/Tokyo")).toEqual({ date: d, lengthMin: 1440, skipped: null, repeated: null });
			}
		});

		it("derives 30-minute shifts from the offsets (Australia/Lord_Howe)", () => {
			// Spring forward: Sunday 2026-10-04 at 02:00 the clock jumps to 02:30.
			const spring = dayHours("2026-10-04", "Australia/Lord_Howe");
			expect(spring.lengthMin).toBe(1410);
			expect(spring.skipped).toEqual({ startMin: 120, endMin: 150 });
			expect(spring.repeated).toBeNull();
			// Fall back: Sunday 2026-04-05 at 02:00 the clock returns to 01:30.
			const fall = dayHours("2026-04-05", "Australia/Lord_Howe");
			expect(fall.lengthMin).toBe(1470);
			expect(fall.repeated).toEqual({ startMin: 90, endMin: 120 });
			expect(fall.skipped).toBeNull();
		});

		it.each([
			["America/Santiago", "2026-09-05", "2026-09-06"],
			["America/Havana", "2026-03-07", "2026-03-08"],
		])("the day before a gap at local midnight is a normal day (%s %s)", (zone, before, gapDay) => {
			// Midnight of the gap day does not exist, so this day runs 24 h to the first instant of the next one.
			expect(dayHours(before, zone)).toEqual({ date: before, lengthMin: 1440, skipped: null, repeated: null });
			// The gap day itself reports the missing hour from 00:00, and is 23 h long.
			const gap = dayHours(gapDay, zone);
			expect(gap.lengthMin).toBe(1380);
			expect(gap.skipped).toEqual({ startMin: 0, endMin: 60 });
			expect(gap.repeated).toBeNull();
		});

		it("a fall-back at local midnight stays in the day before (America/Santiago 2026-04-04)", () => {
			const d = dayHours("2026-04-04", "America/Santiago");
			expect(d.lengthMin).toBe(1500);
			expect(d.repeated).toEqual({ startMin: 1380, endMin: 1440 });
			expect(d.skipped).toBeNull();
		});

		it("a gap at midnight is reported from 00:00 (America/Sao_Paulo 2018-11-04)", () => {
			const d = dayHours("2018-11-04", "America/Sao_Paulo");
			expect(d.lengthMin).toBe(1380);
			expect(d.skipped).toEqual({ startMin: 0, endMin: 60 });
		});
	});

	describe("layoutWeek placement", () => {
		it("keys allDay, timed and hours by every day, with empty arrays for empty days", () => {
			const layout = layoutWeek([], WEEK, ctx);
			expect(layout.days).toEqual(WEEK);
			expect([...layout.allDay.keys()]).toEqual(WEEK);
			expect([...layout.timed.keys()]).toEqual(WEEK);
			for (const d of WEEK) {
				expect(layout.allDay.get(d)).toEqual([]);
				expect(layout.timed.get(d)).toEqual([]);
			}
			expect(layout.hours.map((h) => h.date)).toEqual(WEEK);
		});

		it("places a timed task on its start column and wall minute", () => {
			const t = task("a", { scheduled: timed("2026-10-02T19:00"), plannedDurationMin: 45 });
			const [s] = seg([t], "2026-10-02");
			expect(s).toMatchObject({
				date: "2026-10-02",
				startMin: 1140,
				endMin: 1185,
				durationMin: 45,
				noDuration: false,
				continued: false,
				column: 0,
				columns: 1,
			});
			expect(s?.task).toBe(t);
		});

		it("places date-only tasks in the all-day row and never moves them across zones", () => {
			const t = task("d", { scheduled: day("2026-10-03") });
			for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) {
				const layout = layoutWeek([t], WEEK, { ...ctx, zone });
				expect(layout.allDay.get("2026-10-03")).toEqual([{ kind: "date", task: t, date: "2026-10-03", past: false, occurrence: null, day: null, deadline: null }]);
				expect(layout.timed.get("2026-10-03")).toEqual([]);
			}
		});

		it("converts a task stored in another zone to the display zone", () => {
			// 19:00 in New York (EDT, UTC-4) is 01:00 on the next day in Berlin (CEST, UTC+2).
			const t = task("ny", { scheduled: timed("2026-10-02T19:00", "America/New_York"), plannedDurationMin: 30 });
			expect(seg([t], "2026-10-02")).toEqual([]);
			const [s] = seg([t], "2026-10-03");
			expect(s?.startMin).toBe(60);
			expect(s?.endMin).toBe(90);
		});

		it("shortcuts the same-zone case without changing the result", () => {
			const t = task("same", { scheduled: timed("2026-10-02T09:15", "UTC"), plannedDurationMin: 15 });
			const [s] = seg([t], "2026-10-02", { ...ctx, zone: "UTC" });
			expect(s?.startMin).toBe(555);
		});

		it("gives a task with no duration 30 minutes and flags it", () => {
			const t = task("n", { scheduled: timed("2026-10-02T08:00") });
			const [s] = seg([t], "2026-10-02");
			expect(s).toMatchObject({ startMin: 480, endMin: 510, durationMin: 30, noDuration: true });
		});

		it("splits a block that crosses midnight into two segments", () => {
			const t = task("late", { scheduled: timed("2026-10-02T23:30"), plannedDurationMin: 60 });
			const [first] = seg([t], "2026-10-02");
			const [second] = seg([t], "2026-10-03");
			expect(first).toMatchObject({ startMin: 1410, endMin: 1440, durationMin: 60, continued: false });
			expect(second).toMatchObject({ date: "2026-10-03", startMin: 0, endMin: 30, durationMin: 60, continued: true });
		});

		it("drops the continued segment when the next day is outside the visible days", () => {
			const t = task("sun", { scheduled: timed("2026-10-04T23:30"), plannedDurationMin: 60 });
			const layout = layoutWeek([t], WEEK, ctx);
			expect(layout.timed.get("2026-10-04")).toHaveLength(1);
			expect([...layout.timed.keys()]).toEqual(WEEK);
		});

		it("shows the continued part of a block that started the day before the visible days", () => {
			const t = task("pre", { scheduled: timed("2026-09-27T23:00"), plannedDurationMin: 120 });
			const [s] = seg([t], "2026-09-28");
			expect(s).toMatchObject({ startMin: 0, endMin: 60, continued: true, durationMin: 120 });
		});

		it("splits a block longer than a day across several days", () => {
			const t = task("long", { scheduled: timed("2026-09-30T12:00"), plannedDurationMin: 3000 });
			expect(seg([t], "2026-09-30")[0]).toMatchObject({ startMin: 720, endMin: 1440, continued: false });
			expect(seg([t], "2026-10-01")[0]).toMatchObject({ startMin: 0, endMin: 1440, continued: true });
			expect(seg([t], "2026-10-02")[0]).toMatchObject({ startMin: 0, endMin: 840, continued: true });
			expect(seg([t], "2026-10-03")).toEqual([]);
		});

		it("an absurd duration does not blow up", () => {
			const t = task("huge", { scheduled: timed("2026-09-28T00:00"), plannedDurationMin: 1_000_000_000 });
			const layout = layoutWeek([t], WEEK, ctx);
			for (const d of WEEK) expect(layout.timed.get(d)).toHaveLength(1);
		});

		it("a block at 01:30 for 60 min on a fall-back day has height 60", () => {
			const zone = "America/New_York";
			const days = ["2026-11-01"];
			const c = { zone, today: "2026-11-01", now: "2026-11-01T00:00:00.000Z", weekStart: "MO" as const, records: new Map(), overrides: new Map(), movesOf: movesOf() };
			const t = task("fb", { scheduled: timed("2026-11-01T01:30", zone), plannedDurationMin: 60 });
			const [s] = seg([t], "2026-11-01", c, days);
			expect(s).toMatchObject({ startMin: 90, endMin: 150 });
			expect(layoutWeek([t], days, c).hours[0]?.repeated).toEqual({ startMin: 60, endMin: 120 });
		});

		describe("endLocal: the real end of the whole block in the display zone (DST)", () => {
			const zone = "America/New_York";
			const run = (t: Task, day: string) => {
				const c = { zone, today: day, now: "2026-01-01T00:00:00.000Z", weekStart: "MO" as const, records: new Map(), overrides: new Map(), movesOf: movesOf() };
				return layoutWeek([t], [day], c).timed.get(day) ?? [];
			};

			it("is plain wall arithmetic on a normal day", () => {
				const t = task("n", { scheduled: timed("2026-10-02T19:00"), plannedDurationMin: 45 });
				expect(seg([t], "2026-10-02")[0]?.endLocal).toBe("19:45");
			});

			it("spring forward: 01:30 + 60 min ends at 03:30, not 02:30", () => {
				const t = task("s", { scheduled: timed("2026-03-08T01:30", zone), plannedDurationMin: 60 });
				const [s] = run(t, "2026-03-08");
				expect(s).toMatchObject({ startMin: 90, endMin: 150, endLocal: "03:30" });
			});

			it("spring forward: a block spanning the skipped hour (01:00 + 120 min) ends at 04:00", () => {
				const t = task("s2", { scheduled: timed("2026-03-08T01:00", zone), plannedDurationMin: 120 });
				expect(run(t, "2026-03-08")[0]?.endLocal).toBe("04:00");
			});

			it("fall back: 00:30 + 120 min ends at 01:30 (second occurrence), not 02:30", () => {
				const t = task("f", { scheduled: timed("2026-11-01T00:30", zone), plannedDurationMin: 120 });
				const [s] = run(t, "2026-11-01");
				expect(s).toMatchObject({ startMin: 30, endMin: 150, endLocal: "01:30" });
			});

			it("fall back: a block that starts in the second occurrence of the repeated hour", () => {
				// 06:30Z is 01:30 EST, the second 01:30 of the day.
				const t = task("f2", { scheduled: { kind: "datetime", local: "2026-11-01T06:30", tz: "UTC" }, plannedDurationMin: 60 });
				const [s] = run(t, "2026-11-01");
				expect(s).toMatchObject({ startMin: 90, endMin: 150, endLocal: "02:30" });
				// 20 minutes from 01:50 EST ends at 02:10, both occurrences of 01:xx are in the same wall rows.
				const t2 = task("f3", { scheduled: { kind: "datetime", local: "2026-11-01T06:50", tz: "UTC" }, plannedDurationMin: 20 });
				expect(run(t2, "2026-11-01")[0]).toMatchObject({ startMin: 110, endLocal: "02:10" });
			});

			it("a midnight block on a spring-forward day splits and both halves carry the block's end", () => {
				// 23:30 EST on Mar 7 + 180 min = 02:30 EST = 03:30 EDT on Mar 8.
				const t = task("m", { scheduled: timed("2026-03-07T23:30", zone), plannedDurationMin: 180 });
				const days = ["2026-03-07", "2026-03-08"];
				const c = { zone, today: "2026-03-07", now: "2026-01-01T00:00:00.000Z", weekStart: "MO" as const, records: new Map(), overrides: new Map(), movesOf: movesOf() };
				const layout = layoutWeek([t], days, c);
				expect(layout.timed.get("2026-03-07")?.[0]).toMatchObject({ startMin: 1410, endMin: 1440, continued: false, endLocal: "03:30" });
				expect(layout.timed.get("2026-03-08")?.[0]).toMatchObject({ startMin: 0, continued: true, endLocal: "03:30" });
			});

			it("a midnight block on a fall-back day splits and both halves carry the block's end", () => {
				// 23:30 EDT on Oct 31 + 180 min = 02:30 EDT = 01:30 EST on Nov 1.
				const t = task("m2", { scheduled: timed("2026-10-31T23:30", zone), plannedDurationMin: 180 });
				const days = ["2026-10-31", "2026-11-01"];
				const c = { zone, today: "2026-10-31", now: "2026-01-01T00:00:00.000Z", weekStart: "MO" as const, records: new Map(), overrides: new Map(), movesOf: movesOf() };
				const layout = layoutWeek([t], days, c);
				expect(layout.timed.get("2026-10-31")?.[0]?.endLocal).toBe("01:30");
				expect(layout.timed.get("2026-11-01")?.[0]).toMatchObject({ continued: true, endLocal: "01:30" });
			});

			it("converts from the task's zone: 19:00 New York on Oct 2 is 01:00 Berlin, +30 min ends 01:30", () => {
				const t = task("c", { scheduled: timed("2026-10-02T19:00", zone), plannedDurationMin: 30 });
				expect(seg([t], "2026-10-03")[0]?.endLocal).toBe("01:30");
			});

			it("no-duration blocks end 30 minutes after the start", () => {
				const t = task("nd", { scheduled: timed("2026-10-02T08:00") });
				expect(seg([t], "2026-10-02")[0]?.endLocal).toBe("08:30");
			});
		});

		it("places subtasks like any task", () => {
			const parent = task("p", { scheduled: day("2026-10-02") });
			const sub = task("s", { parentId: "p", scheduled: timed("2026-10-02T10:00") });
			const layout = layoutWeek([parent, sub], WEEK, ctx);
			expect(layout.allDay.get("2026-10-02")).toHaveLength(1);
			expect(layout.timed.get("2026-10-02")).toHaveLength(1);
		});

		it("ignores tasks outside the visible days and tasks with neither date", () => {
			const layout = layoutWeek(
				[
					task("far", { scheduled: day("2026-12-01") }),
					task("none"),
					task("farT", { scheduled: timed("2026-12-01T10:00") }),
					task("farD", { deadline: day("2026-12-01") }),
				],
				WEEK,
				ctx,
			);
			for (const d of WEEK) {
				expect(layout.allDay.get(d)).toEqual([]);
				expect(layout.timed.get(d)).toEqual([]);
			}
		});

		it("accepts any iterable of tasks", () => {
			const layout = layoutWeek(new Set([task("a", { scheduled: day("2026-10-02") })]), WEEK, ctx);
			expect(layout.allDay.get("2026-10-02")).toHaveLength(1);
		});
	});

	describe("ordering inside a day", () => {
		it("orders all-day entries as date entries then deadlines, each by sort key", () => {
			const layout = layoutWeek(
				[
					task("b", { sortKey: "B", deadline: day("2026-10-02") }),
					task("z", { sortKey: "Z", scheduled: day("2026-10-02") }),
					task("a", { sortKey: "A", deadline: day("2026-10-02") }),
					task("m", { sortKey: "M", scheduled: day("2026-10-02") }),
				],
				WEEK,
				ctx,
			);
			const got = layout.allDay.get("2026-10-02")?.map((e) => `${e.kind}:${e.task.id}`);
			expect(got).toEqual(["date:m", "date:z", "deadline:a", "deadline:b"]);
		});

		it("orders timed segments by start, then longer first, then sort key", () => {
			const onDay = "2026-10-02";
			const got = seg(
				[
					task("late", { sortKey: "A", scheduled: timed(`${onDay}T11:00`), plannedDurationMin: 60 }),
					task("shortB", { sortKey: "B", scheduled: timed(`${onDay}T09:00`), plannedDurationMin: 30 }),
					task("long", { sortKey: "C", scheduled: timed(`${onDay}T09:00`), plannedDurationMin: 90 }),
					task("shortA", { sortKey: "A", scheduled: timed(`${onDay}T09:00`), plannedDurationMin: 30 }),
				],
				onDay,
			).map((s) => s.task.id);
			expect(got).toEqual(["long", "shortA", "shortB", "late"]);
		});
	});

	describe("overlap columns", () => {
		const onDay = "2026-10-02";
		function block(id: string, startMin: number, len: number): Task {
			const h = String(Math.floor(startMin / 60)).padStart(2, "0");
			const m = String(startMin % 60).padStart(2, "0");
			return task(id, { scheduled: timed(`${onDay}T${h}:${m}`), plannedDurationMin: len });
		}
		function cols(tasks: Task[]): Record<string, [number, number]> {
			const out: Record<string, [number, number]> = {};
			for (const s of seg(tasks, onDay)) out[s.task.id] = [s.column, s.columns];
			return out;
		}

		it("disjoint blocks each get one column", () => {
			expect(cols([block("a", 60, 30), block("b", 120, 30), block("c", 600, 60)])).toEqual({
				a: [0, 1],
				b: [0, 1],
				c: [0, 1],
			});
		});

		it("two overlapping blocks get 2 columns", () => {
			expect(cols([block("a", 60, 60), block("b", 90, 60)])).toEqual({ a: [0, 2], b: [1, 2] });
		});

		it("a chain A-B, B-C (A and C disjoint) uses 2 columns, A and C sharing column 0", () => {
			expect(cols([block("a", 0, 60), block("b", 30, 60), block("c", 60, 60)])).toEqual({
				a: [0, 2],
				b: [1, 2],
				c: [0, 2],
			});
		});

		it("touching blocks (end == start) do not overlap", () => {
			expect(cols([block("a", 60, 60), block("b", 120, 60)])).toEqual({ a: [0, 1], b: [0, 1] });
		});

		it("a cluster of 4 reuses columns greedily", () => {
			// a 0-120 | b 30-60 | c 60-150 | d 120-180
			// a col0; b col1; c: col0 busy until 120, col1 free at 60 -> col1; d: col0 free at 120 -> col0
			expect(cols([block("a", 0, 120), block("b", 30, 30), block("c", 60, 90), block("d", 120, 60)])).toEqual({
				a: [0, 2],
				b: [1, 2],
				c: [1, 2],
				d: [0, 2],
			});
		});

		it("separate clusters have independent column counts", () => {
			expect(
				cols([block("a", 0, 60), block("b", 30, 60), block("c", 45, 60), block("x", 300, 60), block("y", 600, 30)]),
			).toEqual({ a: [0, 3], b: [1, 3], c: [2, 3], x: [0, 1], y: [0, 1] });
		});

		it("a segment that lies inside a longer one shares the cluster", () => {
			expect(cols([block("long", 0, 600), block("s1", 60, 30), block("s2", 200, 30)])).toEqual({
				long: [0, 2],
				s1: [1, 2],
				s2: [1, 2],
			});
		});

		it("property: overlapping segments never share a column, and column < columns", async () => {
			const input = fc.array(
				fc.record({ start: fc.integer({ min: 0, max: 1439 }), len: fc.integer({ min: 1, max: 600 }) }),
				{ minLength: 0, maxLength: 30 },
			);
			await fc.assert(
				fc.property(input, (items) => {
					const tasks = items.map((it, i) => block(`t${i}`, it.start, it.len));
					const segments = seg(tasks, onDay);
					for (const s of segments) {
						expect(s.column).toBeGreaterThanOrEqual(0);
						expect(s.column).toBeLessThan(s.columns);
					}
					for (let i = 0; i < segments.length; i++) {
						for (let j = i + 1; j < segments.length; j++) {
							const a = segments[i] as TimedSegment;
							const b = segments[j] as TimedSegment;
							if (a.startMin < b.endMin && b.startMin < a.endMin) expect(a.column).not.toBe(b.column);
						}
					}
				}),
				{ numRuns: 200 },
			);
		});
	});

	describe("#339: a crowded group of overlapping blocks", () => {
		const onDay = "2026-10-02";
		const at = (id: string, start: string, len: number, patch: Partial<Task> = {}) => task(id, { scheduled: timed(`${onDay}T${start}`), plannedDurationMin: len, ...patch });
		const many = (prefix: string, count: number, start: string, len: number) => Array.from({ length: count }, (_, i) => at(`${prefix}${i}`, start, len));
		const isFold = (item: DayItem): item is FoldedWindow => "folded" in item;
		const itemsOf = (tasks: Task[], date = onDay, isNarrow = false) => dayItems(layoutWeek(tasks, WEEK, ctx).groups.get(date) ?? [], isNarrow);
		const startOf = (item: DayItem) => (isFold(item) ? item.startMin : item.segment.startMin);
		/** What a day draws, in order: the blocks as "id column/columns", a "+k" as "+k hh:mm: ids of its list". */
		const drawn = (tasks: Task[], date = onDay, isNarrow = false) =>
			itemsOf(tasks, date, isNarrow).map((item) => (isFold(item) ? `+${item.folded.length} ${fmtMin(item.startMin)}: ${item.segments.map((s) => s.task.id).join(" ")}` : `${item.segment.task.id} ${item.segment.column}/${item.columns}${item.isCrowded ? " crowded" : ""}`));

		it.each<[number, string[], string[]]>([
			[1, ["t0 0/1"], ["t0 0/1"]],
			[2, ["t0 0/2", "t1 1/2"], ["t0 0/2", "t1 1/2"]],
			[3, ["t0 0/3", "t1 1/3", "t2 2/3"], ["t0 0/1 crowded", "+2 09:00: t0 t1 t2"]],
			[4, ["t0 0/4", "t1 1/4", "t2 2/4", "t3 3/4"], ["t0 0/1 crowded", "+3 09:00: t0 t1 t2 t3"]],
			[5, ["t0 0/3 crowded", "t1 1/3 crowded", "t2 2/3 crowded", "+2 09:00: t0 t1 t2 t3 t4"], ["t0 0/1 crowded", "+4 09:00: t0 t1 t2 t3 t4"]],
		])("%i at once: a wide day draws up to 4, else three and a +k; a narrow one up to 2, else one and a +k", (count, wide, narrow) => {
			const tasks = many("t", count, "09:00", 60);
			expect(drawn(tasks)).toEqual(wide);
			expect(drawn(tasks, onDay, true)).toEqual(narrow);
		});

		it("a narrow day counts what is side by side, not what is in the group", () => {
			// Three blocks in one group, never more than two at once.
			const chain = [at("a", "09:00", 60), at("b", "09:30", 60), at("c", "10:00", 60)];
			expect(drawn(chain, onDay, true)).toEqual(["a 0/2", "b 1/2", "c 0/2"]);
		});

		it("leaves the other groups of the day as they are", () => {
			expect(drawn([at("a", "07:00", 60), ...many("t", 5, "09:00", 60), at("b", "12:00", 60), at("c", "12:30", 60)])).toEqual([
				"a 0/1", "t0 0/3 crowded", "t1 1/3 crowded", "t2 2/3 crowded", "+2 09:00: t0 t1 t2 t3 t4", "b 0/2", "c 1/2",
			]);
		});

		it("a block over the whole day makes one group of it, with a +k only in the hours that fold", () => {
			expect(drawn([at("long", "00:00", 1440), ...many("a", 4, "09:00", 30), at("b", "12:00", 30), ...many("c", 5, "15:15", 30)])).toEqual([
				"long 0/3 crowded",
				"a0 1/3 crowded", "a1 2/3 crowded", "+2 09:00: a0 a1 a2 a3",
				"b 1/3 crowded",
				"c0 1/3 crowded", "c1 2/3 crowded", "+3 15:15: c0 c1 c2 c3 c4",
			]);
			// Narrow: the long one has the one drawn column, and the same hours fold whole.
			expect(drawn([at("long", "00:00", 1440), ...many("a", 4, "09:00", 30), at("b", "12:00", 30)], onDay, true)).toEqual([
				"long 0/1 crowded", "+4 09:00: a0 a1 a2 a3", "+1 12:00: b",
			]);
		});

		it("a +k holds what starts less than an hour after its first block, and the next one begins with the first after that", () => {
			const tasks = [...many("a", 4, "09:10", 180), at("b", "10:09", 60), at("c", "10:10", 60), at("d", "11:09", 30)];
			expect(drawn(tasks)).toEqual([
				"a0 0/3 crowded", "a1 1/3 crowded", "a2 2/3 crowded", "+2 09:10: a0 a1 a2 a3 b", "+2 10:10: c d",
			]);
		});

		it("two crowded groups inside one hour get a +k each", () => {
			expect(drawn([...many("a", 5, "09:00", 30), ...many("b", 6, "09:30", 30)]).filter((d) => d.startsWith("+"))).toEqual(["+2 09:00: a0 a1 a2 a3 a4", "+3 09:30: b0 b1 b2 b3 b4 b5"]);
		});

		it("a +k comes before everything of a later group, however soon that starts", () => {
			expect(drawn([...many("a", 5, "09:00", 15), at("b", "09:15", 60), ...many("c", 5, "10:15", 15)])).toEqual([
				"a0 0/3 crowded", "a1 1/3 crowded", "a2 2/3 crowded", "+2 09:00: a0 a1 a2 a3 a4",
				"b 0/1",
				"c0 0/3 crowded", "c1 1/3 crowded", "c2 2/3 crowded", "+2 10:15: c0 c1 c2 c3 c4",
			]);
		});

		it("blocks over midnight fold on each day by itself, the next one from 00:00", () => {
			const tasks = many("t", 5, "23:00", 120);
			expect(drawn(tasks).at(-1)).toBe("+2 23:00: t0 t1 t2 t3 t4");
			expect(drawn(tasks, "2026-10-03").at(-1)).toBe("+2 00:00: t0 t1 t2 t3 t4");
			expect(itemsOf(tasks, "2026-10-03").filter(isFold)[0]!.segments.every((s) => s.continued)).toBe(true);
		});

		it("dates of repeating tasks fold like plain tasks, each with its own day", () => {
			const daily = series(onDay, rule({ time: "09:00", tz: "Europe/Berlin" }));
			const tasks = Array.from({ length: 5 }, (_, i) => task(`t${i}`, { recurrence: daily, plannedDurationMin: 60 }));
			for (const date of ["2026-10-02", "2026-10-03"]) {
				expect(drawn(tasks, date).at(-1)).toBe("+2 09:00: t0 t1 t2 t3 t4");
				expect(itemsOf(tasks, date).filter(isFold)[0]!.segments.map((s) => s.day)).toEqual(Array(5).fill(date));
			}
		});

		it("the month's cells and counts do not change", () => {
			const [[cell]] = layoutMonth(many("t", 12, "09:00", 60), [[onDay]], "2026-10", ctx) as [[MonthCell]];
			expect([cell.count, cell.more, cell.shown.map((e) => e.task.id)]).toEqual([12, 9, ["t0", "t1", "t10"]]);
		});

		it.each([
			["wide", false, 4, 3],
			["narrow", true, 2, 1],
		])("property: in a %s day every block is drawn or in exactly one +k, which lists all of its hour; the +k of a group start an hour apart", async (_name, isNarrow, most, few) => {
			const input = fc.array(fc.record({ start: fc.integer({ min: 0, max: 1439 }), len: fc.integer({ min: 1, max: 400 }) }), { maxLength: 60 });
			await fc.assert(
				fc.property(input, (blocks) => {
					const layout = layoutWeek(blocks.map((b, i) => at(`t${i}`, fmtMin(b.start), b.len)), WEEK, ctx);
					for (const date of WEEK) {
						const all = layout.timed.get(date)!;
						const items = dayItems(layout.groups.get(date)!, isNarrow);
						const folds = items.filter(isFold);
						const blocks = items.filter((i): i is DrawnBlock => !isFold(i));
						const blocksDrawn = blocks.map((b) => b.segment);
						const listed = folds.flatMap((f) => f.segments);
						expect(new Set(listed).size).toBe(listed.length);
						expect(new Set([...blocksDrawn, ...listed])).toEqual(new Set(all));
						expect(new Set(blocksDrawn).size).toBe(blocksDrawn.length);
						for (const f of folds) {
							expect(f.folded).toEqual(f.segments.filter((s) => !blocksDrawn.includes(s)));
							expect(f.folded.length).toBeGreaterThan(0);
							expect(f.startMin).toBe(f.segments[0]!.startMin);
							for (const s of f.segments) expect(s.startMin - f.startMin).toBeLessThan(60);
						}
						// A group is a run of blocks that overlap: the next one starts at or after the end of all before it.
						const groupOf = new Map<TimedSegment, number>();
						let end = -1;
						let group = 0;
						for (const s of all) {
							if (s.startMin >= end) group++;
							end = Math.max(end, s.endMin);
							groupOf.set(s, group);
						}
						for (const [i, f] of folds.entries()) {
							const before = folds[i - 1];
							if (before === undefined || groupOf.get(before.segments[0]!) !== groupOf.get(f.segments[0]!)) continue;
							expect(f.startMin - before.startMin).toBeGreaterThanOrEqual(60);
						}
						for (const b of blocks) expect([b.columns <= most, b.segment.column < b.columns, !b.isCrowded || b.columns === few]).toEqual([true, true, true]);
						// Both forms have their +k at the same hours where both fold: an open list can stay.
						const others = dayItems(layout.groups.get(date)!, !isNarrow).filter(isFold);
						for (const f of folds) {
							const same = others.find((o) => o.segments[0] === f.segments[0]);
							if (same !== undefined) expect([same.startMin, same.segments]).toEqual([f.startMin, f.segments]);
						}
						// In the order of the day: a +k stands at its own start.
						const starts = items.map(startOf);
						expect(starts).toEqual([...starts].sort((a, b) => a - b));
					}
				}),
				{ numRuns: 300 },
			);
		});
	});

	describe("past and missed", () => {
		// now = 2026-10-02T10:00Z = 12:00 Berlin
		function timedPast(patch: Partial<Task>): boolean | undefined {
			return seg([task("t", patch)], "2026-10-02")[0]?.past;
		}

		it("a timed task that ended 1 minute ago is past", () => {
			expect(timedPast({ scheduled: timed("2026-10-02T11:00"), plannedDurationMin: 59 })).toBe(true);
		});

		it("a running timed task is not past", () => {
			expect(timedPast({ scheduled: timed("2026-10-02T11:00"), plannedDurationMin: 90 })).toBe(false);
		});

		it("a task ending exactly now is not past yet (end < now)", () => {
			expect(timedPast({ scheduled: timed("2026-10-02T11:00"), plannedDurationMin: 60 })).toBe(false);
		});

		it("a future timed task is not past", () => {
			expect(timedPast({ scheduled: timed("2026-10-02T15:00"), plannedDurationMin: 30 })).toBe(false);
		});

		it("a timed task with no duration uses the 30 minute default for its end", () => {
			// ends 11:30 Berlin, before now 12:00
			expect(timedPast({ scheduled: timed("2026-10-02T11:00") })).toBe(true);
			// ends 12:30 Berlin, after now
			expect(timedPast({ scheduled: timed("2026-10-02T12:00") })).toBe(false);
		});

		it("the end instant is computed in the task's own zone", () => {
			// 06:00 New York (EDT) = 10:00Z = now; with 30 minutes it ends after now.
			expect(timedPast({ scheduled: timed("2026-10-02T06:00", "America/New_York"), plannedDurationMin: 30 })).toBe(false);
			// 05:00 New York = 09:00Z, 30 minutes: ended 30 minutes ago.
			expect(timedPast({ scheduled: timed("2026-10-02T05:00", "America/New_York"), plannedDurationMin: 30 })).toBe(true);
		});

		it("both segments of a split block share the block's past flag", () => {
			const t = task("split", { scheduled: timed("2026-10-01T23:30"), plannedDurationMin: 60 });
			const layout = layoutWeek([t], WEEK, ctx);
			expect(layout.timed.get("2026-10-01")?.[0]?.past).toBe(true);
			expect(layout.timed.get("2026-10-02")?.[0]?.past).toBe(true);
		});

		it("date-only entries are past when the date is before today", () => {
			const layout = layoutWeek(
				[
					task("y", { scheduled: day("2026-10-01") }),
					task("t", { scheduled: day("2026-10-02") }),
					task("n", { scheduled: day("2026-10-03") }),
				],
				WEEK,
				ctx,
			);
			const past = (d: string) => (layout.allDay.get(d)?.[0] as { past: boolean }).past;
			expect(past("2026-10-01")).toBe(true);
			expect(past("2026-10-02")).toBe(false);
			expect(past("2026-10-03")).toBe(false);
		});

		it("completed entries are never past or missed", () => {
			const done = {
				status: "completed" as const,
				completedAt: "2026-10-01T10:00:00.000Z",
			};
			const layout = layoutWeek(
				[
					task("d", { ...done, scheduled: day("2026-10-01"), deadline: day("2026-09-30") }),
					task("t", { ...done, scheduled: timed("2026-10-02T08:00"), plannedDurationMin: 30 }),
				],
				WEEK,
				ctx,
			);
			expect(layout.allDay.get("2026-10-01")).toEqual([
				expect.objectContaining({ kind: "date", past: false }),
			]);
			expect(layout.allDay.get("2026-09-30")).toEqual([
				expect.objectContaining({ kind: "deadline", missed: false }),
			]);
			expect(layout.timed.get("2026-10-02")?.[0]?.past).toBe(false);
		});
	});

	describe("deadline entries", () => {
		it("a date deadline shows in the all-day row on its date", () => {
			const t = task("d", { deadline: day("2026-10-05") });
			const days = weekDays("2026-10-05", "MO");
			const layout = layoutWeek([t], days, ctx);
			expect(layout.allDay.get("2026-10-05")).toEqual([{ kind: "deadline", task: t, date: "2026-10-05", missed: false, occurrence: null, day: null }]);
		});

		it("a datetime deadline shows in the all-day row on its display-zone date", () => {
			// 23:30 in New York on Oct 2 is 05:30 on Oct 3 in Berlin.
			const t = task("dt", { deadline: timed("2026-10-02T23:30", "America/New_York") });
			const layout = layoutWeek([t], WEEK, ctx);
			expect(layout.allDay.get("2026-10-02")).toEqual([]);
			expect(layout.allDay.get("2026-10-03")).toEqual([
				{ kind: "deadline", task: t, date: "2026-10-03", missed: false, occurrence: null, day: null },
			]);
			expect(layout.timed.get("2026-10-03")).toEqual([]);
		});

		it("missed matches isDeadlineMissed for date and datetime deadlines", () => {
			const cases: Task[] = [
				task("yd", { deadline: day("2026-10-01") }),
				task("td", { deadline: day("2026-10-02") }),
				task("fd", { deadline: day("2026-10-03") }),
				task("ydt", { deadline: timed("2026-10-01T09:00") }),
				task("tdt", { deadline: timed("2026-10-02T09:00") }),
				task("done", { deadline: day("2026-10-01"), status: "completed", completedAt: "2026-10-01T10:00:00.000Z" }),
				// Deadline instant is on Oct 1 in New York but Oct 2 in Berlin: not missed in Berlin.
				task("zone", { deadline: timed("2026-10-01T20:00", "America/New_York") }),
			];
			const layout = layoutWeek(cases, WEEK, ctx);
			const entries = [...layout.allDay.values()].flat();
			expect(entries).toHaveLength(cases.length);
			for (const e of entries) {
				expect(e.kind).toBe("deadline");
				if (e.kind !== "deadline") continue;
				expect(e.missed).toBe(isDeadlineMissed(e.task, { today: ctx.today, zone: ctx.zone, upcomingDays: 0, weekStart: "MO", movesOf: movesOf() }));
			}
			const missed = entries.filter((e) => e.kind === "deadline" && e.missed).map((e) => e.task.id);
			expect(missed.sort()).toEqual(["yd", "ydt"]);
		});

		it("a task with a schedule and a deadline yields both entries", () => {
			const t = task("both", { scheduled: timed("2026-10-02T09:00"), plannedDurationMin: 30, deadline: day("2026-10-04") });
			const layout = layoutWeek([t], WEEK, ctx);
			expect(layout.timed.get("2026-10-02")).toHaveLength(1);
			expect(layout.allDay.get("2026-10-04")).toEqual([{ kind: "deadline", task: t, date: "2026-10-04", missed: false, occurrence: null, day: null }]);
		});

		// Today is 2026-10-02 in Berlin.
		it.each([
			{ name: "both dates without a time", scheduled: day("2026-10-03"), deadline: day("2026-10-03"), on: "2026-10-03", missed: false },
			{ name: "a time and a deadline without one", scheduled: timed("2026-10-03T09:00"), deadline: day("2026-10-03"), on: "2026-10-03", missed: false },
			{ name: "a date and a deadline with a time", scheduled: day("2026-10-03"), deadline: timed("2026-10-03T17:00"), on: "2026-10-03", missed: false },
			{ name: "two times", scheduled: timed("2026-10-03T09:00"), deadline: timed("2026-10-03T17:00"), on: "2026-10-03", missed: false },
			{ name: "a deadline that is the same day only in the display zone", scheduled: day("2026-10-03"), deadline: timed("2026-10-02T23:30", "America/New_York"), on: "2026-10-03", missed: false },
			{ name: "a missed deadline", scheduled: day("2026-10-01"), deadline: day("2026-10-01"), on: "2026-10-01", missed: true },
		])("#83: $name on one day make one entry that carries the deadline, counted once", ({ scheduled, deadline, on, missed }) => {
			const t = task("same", { scheduled, deadline });
			const week = layoutWeek([t], WEEK, ctx);
			const all = [...[...week.allDay.values()].flat(), ...[...week.timed.values()].flat()];
			expect(all).toHaveLength(1);
			expect(all[0]).toMatchObject({ date: on, deadline: { missed } });
			expect(week[scheduled.kind === "date" ? "allDay" : "timed"].get(on)).toEqual(all);
			const cell = layoutMonth([t], monthGrid("2026-10-15", "MO"), "2026-10", ctx).flat().find((c) => c.date === on);
			expect(cell).toMatchObject({ count: 1, more: 0, shown: [{ deadline: { missed } }] });
		});

		it.each([
			{ name: "a deadline that is another day in the display zone", scheduled: day("2026-10-02"), deadline: timed("2026-10-02T23:30", "America/New_York"), minutes: null, on: "2026-10-03" },
			{ name: "a deadline on the day a block runs into past midnight", scheduled: timed("2026-10-02T23:00"), deadline: day("2026-10-03"), minutes: 120, on: "2026-10-03" },
		])("#83: $name keeps its own entry", ({ scheduled, deadline, minutes, on }) => {
			const week = layoutWeek([task("two", { scheduled, deadline, plannedDurationMin: minutes })], WEEK, ctx);
			expect(week.allDay.get(on)?.map((e) => e.kind)).toEqual(["deadline"]);
			expect(week.allDay.get("2026-10-02")?.every((e) => e.kind === "date" && e.deadline === null)).toBe(true);
			expect([...week.timed.values()].flat().every((s) => s.deadline === null)).toBe(true);
		});
	});

	describe("layoutMonth", () => {
		const grid = monthGrid("2026-10-15", "MO");
		const month = "2026-10";

		function cell(cells: ReturnType<typeof layoutMonth>, d: string) {
			const found = cells.flat().find((c) => c.date === d);
			if (found === undefined) throw new Error(`no cell ${d}`);
			return found;
		}

		it("returns a cell per grid date with the same shape", () => {
			const cells = layoutMonth([], grid, month, ctx);
			expect(cells).toHaveLength(grid.length);
			cells.forEach((row, i) => expect(row.map((c) => c.date)).toEqual(grid[i]));
			expect(cell(cells, "2026-10-10")).toEqual({ date: "2026-10-10", inMonth: true, count: 0, shown: [], more: 0 });
		});

		it("marks leading and trailing days as not in the month", () => {
			const cells = layoutMonth([], grid, month, ctx);
			expect(cell(cells, "2026-09-28").inMonth).toBe(false);
			expect(cell(cells, "2026-09-30").inMonth).toBe(false);
			expect(cell(cells, "2026-10-01").inMonth).toBe(true);
			expect(cell(cells, "2026-10-31").inMonth).toBe(true);
			expect(cell(cells, "2026-11-01").inMonth).toBe(false);
		});

		it("shows the first 3 and counts the rest as '+k more'", () => {
			const onDay = "2026-10-08";
			const tasks = [
				task("d1", { sortKey: "1", scheduled: day(onDay) }),
				task("d2", { sortKey: "2", scheduled: day(onDay) }),
				task("t1", { sortKey: "3", scheduled: timed(`${onDay}T08:00`) }),
				task("t2", { sortKey: "4", scheduled: timed(`${onDay}T09:00`) }),
				task("dl", { sortKey: "5", deadline: day(onDay) }),
			];
			const c = cell(layoutMonth(tasks, grid, month, ctx), onDay);
			expect(c.count).toBe(5);
			expect(c.shown).toHaveLength(3);
			expect(c.more).toBe(2);
			expect(c.shown.map((e) => e.task.id)).toEqual(["d1", "d2", "t1"]);
		});

		it("orders date entries, then timed by start, then deadlines", () => {
			const onDay = "2026-10-08";
			const tasks = [
				task("dl", { sortKey: "A", deadline: day(onDay) }),
				task("t2", { sortKey: "B", scheduled: timed(`${onDay}T09:00`) }),
				task("t1", { sortKey: "C", scheduled: timed(`${onDay}T08:00`) }),
				task("d", { sortKey: "D", scheduled: day(onDay) }),
			];
			const c = cell(layoutMonth(tasks, grid, month, ctx, 10), onDay);
			expect(c.shown.map((e) => e.task.id)).toEqual(["d", "t1", "t2", "dl"]);
			expect(c.more).toBe(0);
			expect(c.count).toBe(4);
		});

		it("honors maxTitles", () => {
			const onDay = "2026-10-08";
			const tasks = [1, 2, 3].map((i) => task(`d${i}`, { sortKey: String(i), scheduled: day(onDay) }));
			expect(cell(layoutMonth(tasks, grid, month, ctx, 2), onDay)).toMatchObject({ count: 3, more: 1 });
			expect(cell(layoutMonth(tasks, grid, month, ctx, 2), onDay).shown).toHaveLength(2);
			expect(cell(layoutMonth(tasks, grid, month, ctx, 0), onDay)).toMatchObject({ count: 3, more: 3, shown: [] });
		});

		it("does not repeat the continued part of a block that crossed midnight", () => {
			const t = task("late", { scheduled: timed("2026-10-08T23:30"), plannedDurationMin: 90 });
			const cells = layoutMonth([t], grid, month, ctx);
			expect(cell(cells, "2026-10-08").count).toBe(1);
			expect(cell(cells, "2026-10-09").count).toBe(0);
		});

		it("places entries in the leading and trailing out-of-month cells too", () => {
			const t = task("lead", { scheduled: day("2026-09-29") });
			expect(cell(layoutMonth([t], grid, month, ctx), "2026-09-29")).toMatchObject({ inMonth: false, count: 1 });
		});

		it("exposes a timed segment as the entry for a timed task", () => {
			const t = task("t", { scheduled: timed("2026-10-08T08:00"), plannedDurationMin: 45 });
			const [entry] = cell(layoutMonth([t], grid, month, ctx), "2026-10-08").shown;
			expect(entry).toMatchObject({ startMin: 480, endMin: 525, durationMin: 45 });
		});
	});

	describe("range pre-check (performance) never drops an entry that is visible", () => {
		// Reference: the same tasks laid out over a window 40 days wider on each side, then read back
		// on the visible week. The wide window makes the cheap pre-check irrelevant for these tasks.
		const wide = weekDays("2026-10-02", "MO");
		const first = wide[0] as string;
		const last = wide[6] as string;
		const addD = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
		const bigWindow = Array.from({ length: 87 }, (_, i) => addD(first, i - 40));

		it("matches a wide-window layout for tasks around the edges, in every zone pair and with multi-day blocks", () => {
			const zones = ["Pacific/Pago_Pago", "Pacific/Kiritimati", "UTC", "Europe/Berlin", "America/Los_Angeles"];
			const tasks: Task[] = [];
			let n = 0;
			for (const tz of zones) {
				for (let off = -6; off <= 6; off++) {
					for (const dayBase of [first, last]) {
						for (const time of ["00:10", "11:30", "23:50"]) {
							for (const dur of [null, 30, 1500, 3 * 1440, 10 * 1440]) {
								tasks.push(
									task(`e${n++}`, {
										scheduled: timed(`${addD(dayBase, off)}T${time}`, tz),
										plannedDurationMin: dur,
										deadline: dur === 30 ? timed(`${addD(dayBase, off)}T${time}`, tz) : null,
									}),
								);
							}
						}
					}
				}
			}
			for (const zone of zones) {
				const c = { ...ctx, zone };
				const narrow = layoutWeek(tasks, wide, c);
				const reference = layoutWeek(tasks, bigWindow, c);
				for (const d of wide) {
					expect(narrow.timed.get(d), `timed ${zone} ${d}`).toEqual(reference.timed.get(d));
					expect(narrow.allDay.get(d), `allDay ${zone} ${d}`).toEqual(reference.allDay.get(d));
				}
			}
		});

		it("matches a wide-window layout for repeating tasks of other zones, at both ends of the week", () => {
			const zones = ["Etc/GMT+12", "Pacific/Kiritimati", "UTC", "Europe/Berlin"];
			const tasks = zones.flatMap((tz) =>
				["00:10", "11:30", "23:50"].flatMap((time) =>
					// Every third day from three first days: each day of the week starts one of them, and long ones reach into it.
					["2026-08-01", "2026-08-02", "2026-08-03"].flatMap((anchor) =>
						[null, 1500, 3 * 1440].map((plannedDurationMin) =>
							task(`${tz} ${time} ${anchor} ${plannedDurationMin}`, { scheduled: timed(`${anchor}T${time}`, tz), plannedDurationMin, recurrence: series(anchor, rule({ interval: 3, time, tz })) }),
						),
					),
				),
			);
			for (const zone of zones) {
				const c = { ...ctx, zone };
				const narrow = layoutWeek(tasks, wide, c);
				const reference = layoutWeek(tasks, bigWindow, c);
				for (const d of wide) {
					expect(reference.timed.get(d)?.length).toBeGreaterThan(0);
					expect(narrow.timed.get(d), `timed ${zone} ${d}`).toEqual(reference.timed.get(d));
				}
			}
		});
	});
});

describe("how long a timed task takes on a calendar", () => {
	it.each<[string, number | null, number]>([
		["its planned length", 45, 45],
		["30 minutes with none", null, 30],
		["30 minutes for zero", 0, 30],
		["30 minutes for a length below zero", -15, 30],
	])("is %s", (_name, planned, minutes) => {
		expect(calendarDurationOf(planned)).toBe(minutes);
	});
});

describe("#339: the times of a timed entry", () => {
	const MIN = 60_000;
	/** [display zone, the first day of its week]: around both clock changes, by 30 minutes, at midnight, over the date line, and quiet weeks. */
	const WEEKS: [string, string][] = [
		["Europe/Berlin", "2026-03-23"],
		["Europe/Berlin", "2026-10-19"],
		["Europe/Berlin", "2026-06-08"],
		["America/New_York", "2026-03-02"],
		["America/New_York", "2026-10-26"],
		["Australia/Lord_Howe", "2026-03-30"],
		["Australia/Lord_Howe", "2026-09-28"],
		["America/Santiago", "2026-08-31"],
		["Africa/Cairo", "2026-04-20"],
		["Pacific/Apia", "2011-12-26"],
		["Asia/Kathmandu", "2026-12-28"],
		["UTC", "2026-10-19"],
		["UTC+3", "2026-10-19"],
	];
	const STORED = [...new Set(WEEKS.map(([zone]) => zone)), "Pacific/Kiritimati", "Etc/GMT+12", "Not/AZone", ""];

	interface Input {
		week: number;
		tz: number | null;
		dayOffset: number;
		minute: number;
		duration: number | null;
		nowOffset: number;
	}

	const taskAt = (local: string, tz: string, duration: number | null): Task => ({
		id: "t", title: "T", descriptionNote: null, categoryId: "inbox", tagKeys: [], parentId: null, sectionId: null,
		scheduled: timed(local, tz), deadline: null, plannedDurationMin: duration, urgent: false, important: false, priority: 0,
		status: "open", completedAt: null, recurrence: null, repeat: null, sortKey: "a", createdAt: "2026-01-01T00:00:00.000Z", modifiedAt: "2026-01-01T00:00:00.000Z",
	});
	const contextOf = (zone: string, now: string): CalendarContext => ({ zone, today: "2026-10-02", now, weekStart: "MO", records: new Map(), overrides: new Map(), movesOf: movesOf() });

	/** The same parts, each made with Luxon from the stored value. */
	function reference(local: string, tz: string, duration: number | null, days: string[], zone: string, now: string) {
		const read = DateTime.fromISO(local, { zone: tz });
		// Of an hour that happens twice Luxon alone picks one by today's offset; a stored time means the first.
		const start = read.isValid ? read.getPossibleOffsets()[0]! : read;
		const shown = start.setZone(zone);
		if (!shown.isValid) return [];
		// A time stored in the display zone shows as it is written, inside a skipped hour too.
		const written = DateTime.fromISO(local, { zone: "UTC" });
		const wall = tz === zone ? written : shown.setZone("UTC", { keepLocalTime: true });
		const length = duration ?? 30;
		const end = start.plus({ milliseconds: length * MIN });
		const parts = [];
		for (const date of days) {
			const midnight = DateTime.fromISO(date, { zone: "UTC" });
			const from = Math.round(wall.diff(midnight, "minutes").minutes);
			const to = from + length;
			if (from >= 1440 || to <= 0) continue;
			parts.push({ date, startMin: Math.max(0, from), endMin: Math.min(1440, to), continued: from < 0, past: end < DateTime.fromISO(now), endLocal: end.setZone(zone).toFormat("HH:mm") });
		}
		return parts;
	}

	it("are what Luxon gives, in every zone, over clock changes and midnight", async () => {
		const input: fc.Arbitrary<Input> = fc.record({
			week: fc.nat({ max: WEEKS.length - 1 }),
			tz: fc.option(fc.nat({ max: STORED.length - 1 })),
			dayOffset: fc.integer({ min: -4, max: 9 }),
			minute: fc.oneof(fc.integer({ min: 0, max: 1439 }), fc.integer({ min: 0, max: 239 })),
			duration: fc.option(fc.oneof(fc.integer({ min: 1, max: 600 }), fc.integer({ min: 601, max: 6000 }))),
			nowOffset: fc.integer({ min: -4000, max: 4000 }),
		});
		await fc.assert(
			fc.property(input, (i) => {
				const [zone, first] = WEEKS[i.week]!;
				const days = Array.from({ length: 7 }, (_, n) => dateOf(dayNum(first) + n));
				const local = `${dateOf(dayNum(first) + i.dayOffset)}T${fmtMin(i.minute)}`;
				const tz = i.tz === null ? zone : STORED[i.tz]!;
				const now = new Date(Date.parse(`${local}:00.000Z`) + i.nowOffset * MIN).toISOString();
				const { timed: placed } = layoutWeek([taskAt(local, tz, i.duration)], days, contextOf(zone, now));
				const parts = days.flatMap((date) => placed.get(date) ?? []).map(({ date, startMin, endMin, continued, past, endLocal }) => ({ date, startMin, endMin, continued, past, endLocal }));
				expect(parts).toEqual(reference(local, tz, i.duration, days, zone, now));
			}),
			{ numRuns: 4000 },
		);
	});

	it.each<[string, string, number, string, string, Partial<TimedSegment>]>([
		["in a skipped hour of the display zone, as written", "2026-03-29T02:30", 30, "Europe/Berlin", "2026-03-29", { startMin: 150, endLocal: "04:00" }],
		["in a skipped hour of another zone, moved on by it", "2026-03-29T02:30", 30, "UTC", "2026-03-29", { startMin: 90, endLocal: "02:00" }],
		["over a repeated hour, ending by elapsed time", "2026-10-25T01:45", 90, "Europe/Berlin", "2026-10-25", { startMin: 105, endMin: 195, endLocal: "02:15" }],
	])("%s", (_name, local, duration, zone, date, expected) => {
		const placed = layoutWeek([taskAt(local, "Europe/Berlin", duration)], [date], contextOf(zone, "2026-01-01T00:00:00.000Z"));
		expect(placed.timed.get(date)).toEqual([expect.objectContaining(expected)]);
	});

	it.each<[string, string]>([
		["the display zone", "Europe/Berlin"],
		["another zone", "America/New_York"],
	])("need no Luxon date per entry of %s", (_name, tz) => {
		const days = weekDays("2026-06-10", "MO");
		const made = (count: number): number => {
			const tasks = Array.from({ length: count }, (_, i) => taskAt(`2026-06-${10 + (i % 3)}T${fmtMin((i * 7) % 1440)}`, tz, 45));
			const spies = [vi.spyOn(DateTime, "fromISO"), vi.spyOn(DateTime, "fromMillis"), vi.spyOn(DateTime.prototype, "setZone")];
			layoutWeek(tasks, days, contextOf("Europe/Berlin", "2026-06-10T10:00:00.000Z"));
			const calls = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
			for (const spy of spies) spy.mockRestore();
			return calls;
		};
		expect(made(300)).toBe(made(1));
	});
});

describe("week start", () => {
	// One week-start computation: the calendar's date-string version is the day-number owner (`weekStartOfDay`) in date form (#34).

	const STARTS: WeekStart[] = ["MO", "SU", "SA"];

	function dates(from: string, days: number): string[] {
		const first = dayNum(from);
		return Array.from({ length: days }, (_, i) => dateOf(first + i));
	}

	describe("weekStartOf agrees with weekStartOfDay", () => {
		const ranges: [string, number][] = [
			["0000-01-08", 800], // year 0 (the first days of 0000 start a week before the range), its leap day
			["1999-12-20", 40], // a century boundary
			["2023-12-25", 20], // a year boundary
			["2024-02-20", 20], // a leap day
			["2026-10-01", 21], // every weekday as a start, every week start
			["9999-12-01", 31], // the end of the supported range
		];

		for (const [from, days] of ranges) {
			it(`${from} for ${days} days, for each week start`, () => {
				for (const date of dates(from, days)) {
					for (const ws of STARTS) {
						expect(weekStartOf(date, ws), `${date} ${ws}`).toBe(dateOf(weekStartOfDay(dayNum(date), ws)));
					}
				}
			});
		}

		it("a week start day is its own week start, and the day before belongs to the week before", () => {
			for (const [date, ws] of [["2026-09-28", "MO"], ["2026-09-27", "SU"], ["2026-09-26", "SA"]] as const) {
				expect(weekStartOf(date, ws)).toBe(date);
				expect(weekStartOf(dateOf(dayNum(date) - 1), ws)).toBe(dateOf(dayNum(date) - 7));
			}
		});
	});
});
