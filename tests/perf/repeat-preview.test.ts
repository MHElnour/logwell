import { describe, expect, it } from "vitest";
import { type CalendarContext, layoutMonth, monthGrid } from "../../src/domain/calendar";
import { singleVersionRecurrence } from "../../src/domain/recurrence";
import { writeRepeat } from "../../src/domain/repeat";
import type { RepeatRule, Task } from "../../src/domain/types";
import { movesOf, repeating, rule } from "../domain/recurrence-fixtures";
import { perfLog, timeBoth } from "./measure";
import { taskId } from "./view-edit-fixture";

// The calendar preview of tasks that keep their own repeat: a month of 500 daily ones, against the same month of 500
// daily series, the older form of a repeat, measured in the same run.

const COUNT = 500;
const ZONE = "Europe/Berlin";
const TODAY = "2026-10-05";
const GRID = monthGrid("2026-10-01", "MO");
// A flat allowance for timer noise.
const NOISE_MS = 25;

const CTX: CalendarContext = { zone: ZONE, today: TODAY, now: "2026-10-05T10:00:00.000Z", weekStart: "MO", records: new Map(), overrides: new Map(), movesOf: movesOf() };

/** 500 daily tasks from `start`, every second one with a time, as series or with their own repeat. */
function daily(form: "series" | "repeat", start: string): Task[] {
	return Array.from({ length: COUNT }, (_, i) => {
		const r: RepeatRule = i % 2 === 0 ? rule() : rule({ time: "09:00", tz: ZONE });
		const base = { id: taskId(i), plannedDurationMin: i % 2 === 0 ? null : 30 };
		if (form === "series") return repeating(singleVersionRecurrence(start, r), base);
		const repeat = writeRepeat(r, { kind: "never" }, start);
		return { ...repeating(null, base), repeat, scheduled: repeat.start };
	});
}

const month = (tasks: Task[]) => layoutMonth(tasks, GRID, "2026-10", CTX).flat();
const entries = (tasks: Task[]) => month(tasks).reduce((n, c) => n + c.count, 0);

describe("the calendar preview of 500 daily repeating tasks", () => {
	it.each<[string, string]>([
		["from today", TODAY],
		["left untouched for ten years", "2016-10-05"],
	])("%s takes no longer than a month of series does", (_name, start) => {
		const series = daily("series", TODAY);
		const own = daily("repeat", start);
		// The same entries: the date each is on and those to come.
		if (start === TODAY) expect(entries(own)).toBe(entries(series));
		expect(entries(own)).toBeGreaterThan(COUNT * 25);
		const { small: old, large: preview } = timeBoth(
			() => month(series),
			() => month(own),
		);
		perfLog(`repeat preview, ${start}: series ${old.toFixed(1)} ms, own repeat ${preview.toFixed(1)} ms`);
		expect(preview, `${old.toFixed(1)} ms of series, ${preview.toFixed(1)} ms of own repeats`).toBeLessThan(old + NOISE_MS);
	});
});
