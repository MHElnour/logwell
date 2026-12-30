import { describe, expect, it } from "vitest";
import { type CalendarContext, layoutMonth, monthGrid } from "../../src/domain/calendar";
import { writeRepeat } from "../../src/domain/repeat";
import type { RepeatRule, Task } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { makeTask } from "../persistence/fixtures";
import { perfLog, timeBoth } from "./measure";
import { taskId } from "./view-edit-fixture";

// The calendar preview of repeating tasks: a month of 500 daily ones, left untouched for years and counted against the
// same month started today, and against a quarter as many, measured in the same run.

const COUNT = 500;
const ZONE = "Europe/Berlin";
const TODAY = "2026-10-05";
const GRID = monthGrid("2026-10-01", "MO");
// A flat allowance for timer noise.
const NOISE_MS = 25;
// Four times the tasks take well under ten times as long.
const GROWTH = 10;

const CTX: CalendarContext = { zone: ZONE, today: TODAY, now: "2026-10-05T10:00:00.000Z", weekStart: "MO" };

/** `count` daily repeating tasks from `start`, every second one with a time. */
function daily(start: string, count = COUNT): Task[] {
	return Array.from({ length: count }, (_, i) => {
		const r: RepeatRule = i % 2 === 0 ? rule() : rule({ time: "09:00", tz: ZONE });
		const repeat = writeRepeat(r, { kind: "never" }, start);
		return { ...makeTask(taskId(i), { plannedDurationMin: i % 2 === 0 ? null : 30 }), repeat, scheduled: repeat.start };
	});
}

const month = (tasks: Task[]) => layoutMonth(tasks, GRID, "2026-10", CTX).flat();
const entries = (tasks: Task[]) => month(tasks).reduce((n, c) => n + c.count, 0);

describe("the calendar preview of 500 daily repeating tasks", () => {
	it("takes no longer when they were left untouched for ten years", () => {
		const recent = daily(TODAY);
		const old = daily("2016-10-05");
		expect(entries(old)).toBeGreaterThan(COUNT * 25);
		const { small, large } = timeBoth(
			() => month(recent),
			() => month(old),
		);
		perfLog(`repeat preview: from today ${small.toFixed(1)} ms, from ten years ago ${large.toFixed(1)} ms`);
		expect(large, `${small.toFixed(1)} ms from today, ${large.toFixed(1)} ms from ten years ago`).toBeLessThan(small + NOISE_MS);
	});

	it("takes time that grows linearly with the tasks", () => {
		const quarter = daily(TODAY, COUNT / 4);
		const full = daily(TODAY);
		const { small, large } = timeBoth(
			() => month(quarter),
			() => month(full),
		);
		perfLog(`repeat preview, scale 125 -> 500: ${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`);
		expect(large, `${small.toFixed(1)} ms -> ${large.toFixed(1)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);
	});
});
