import { describe, expect, it } from "vitest";
import { occurrenceRecordId } from "../../src/persistence/oldRepeats";
import { addDays } from "../../src/domain/time";
import type { OccurrenceRecord, Task } from "../../src/domain/types";
import { type ConvertedData, convertRepeats } from "../../src/persistence/repeatConversion";
import { createEmptyDb, type DbData } from "../../src/persistence/schema";
import { serializeDb } from "../../src/persistence/serializer";
import { rule } from "../domain/recurrence-fixtures";
import { done, series } from "../persistence/old-repeats-fixtures";
import { taskId } from "../helpers";
import { CALENDAR, loadWithIssues, makeTask, oldText } from "../persistence/fixtures";
import { measured, perfLog, timeBoth } from "./measure";

// The upgrade of a large database to repeating tasks that are normal tasks: 50,000 tasks, 500 of them done every day for
// three years. It runs once, on opening, and its time grows with the number of tasks and done days, not with its square.

const TODAY = "2026-10-05";
const NOW = `${TODAY}T10:00:00.000Z`;
const DAYS = 3 * 365;
const GROWTH = 10;
// A flat allowance for timer noise and a garbage collection in a fast small run.
const NOISE_MS = 100;

function database(taskCount: number, repeatingCount: number): DbData {
	const anchor = addDays(TODAY, -DAYS);
	const tasks = new Map<string, Task>();
	const records = new Map<string, OccurrenceRecord>();
	for (let i = 0; i < taskCount; i++) {
		const id = taskId(i);
		tasks.set(id, makeTask(id, i < repeatingCount ? { recurrence: series(anchor, rule()) } : { scheduled: { kind: "date", date: addDays(TODAY, i % 90) } }));
		if (i >= repeatingCount) continue;
		for (let k = 0; k < DAYS; k++) {
			const date = addDays(anchor, k);
			records.set(occurrenceRecordId(id, date), done(date, date, id));
		}
	}
	return { ...createEmptyDb({ dbId: "perf", revision: "r-1", deviceId: "d-1", now: NOW }), tasks, occurrenceRecords: records };
}

const asFile = (data: ConvertedData): string => serializeDb({ ...data, occurrenceRecords: new Map(), occurrenceOverrides: new Map() });
const megabytes = (text: string): string => (Buffer.byteLength(text) / 1_000_000).toFixed(0);

describe("converting repeating tasks at 50,000 tasks", () => {
	it("grows linearly with the tasks and their done days", () => {
		const quarter = database(12_500, 125);
		const full = database(50_000, 500);
		// Fresh maps, so no index of the records is kept from an earlier run.
		const convert = (data: DbData) => convertRepeats({ ...data, occurrenceRecords: new Map(data.occurrenceRecords) }, NOW, CALENDAR);
		const { small, large } = timeBoth(() => convert(quarter), () => convert(full), 2);
		expect(large, `${small.toFixed(0)} ms -> ${large.toFixed(0)} ms`).toBeLessThan(small * GROWTH + NOISE_MS);

		const { data } = convert(full);
		expect(data.tasks.size).toBe(50_000 + 500 * DAYS);
		const before = oldText(full);
		const after = measured(() => asFile(data));
		perfLog(`repeat conversion, 12,500 -> 50,000 tasks: ${small.toFixed(0)} ms -> ${large.toFixed(0)} ms`);
		perfLog(`repeat conversion, file: ${megabytes(before)} MB -> ${megabytes(after.result)} MB, written in ${after.ms.toFixed(0)} ms`);
		if (process.env.CHECKPOINT_PERF_LOG) {
			const opened = [before, after.result].map((text) => measured(() => loadWithIssues(text, NOW)).ms);
			perfLog(`repeat conversion, opening the file: ${opened.map((ms) => ms.toFixed(0)).join(" ms -> ")} ms`);
		}
	}, 120_000);
});
