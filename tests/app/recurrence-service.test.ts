import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CheckpointApp } from "../../src/app/App";
import { buildList, sidebarCounts } from "../../src/app/views";
import type { TaskResult } from "../../src/app/TaskService";
import { emptyFilter, isOverdue, matchesOccurrenceDate } from "../../src/domain/queries";
import { COMPLETE_OCCURRENCE_LABEL, EDIT_REPEAT_LABEL, END_REPEAT_LABEL, REOPEN_OCCURRENCE_LABEL, REOPEN_SUBTASKS_LABEL, type RecurrenceResult, SKIP_OCCURRENCE_LABEL, STOP_REPEATING_LABEL } from "../../src/app/RecurrenceService";
import { comingDates, currentOccurrence, effectiveSchedule, explicitRule, indexOccurrenceRecords, occurrencesBetween, occurrenceSpec, projectOccurrences, remainingCount, ruleAt } from "../../src/domain/recurrence";
import type { MoveScope } from "../../src/domain/recurrence";
import { DomainError } from "../../src/domain/errors";
import { addDays, dateSpecDate, dateSpecDisplayLocal, wallClockOf } from "../../src/domain/time";
import type { DateSpec, OccurrenceRecord, RepeatEnd, RepeatRule, Task, WeekStart, Weekday } from "../../src/domain/types";
import { dateRange, movedDate, noted, rule } from "../domain/recurrence-fixtures";
import { sequentialIds } from "../helpers";
import { type AppHarness, FakeNotes, appHarness, expectDomainError, makeReadOnly, storeOverride } from "./harness";
import { useOldSeries } from "./old-series";

useOldSeries();

// RecurrenceService. Europe/Berlin;
// 2026-10-05 is a Monday. Every write is one run whose label is the store's undo label.
// The next date after a completion or a skip is date maths of the domain (tests/domain/recurrence.test.ts): these
// tests check what the services write for it (records, completedOn, endedAt, the label and Undo).

const NOW = "2026-10-05T10:00:00.000Z";

const setup = (iso = NOW): Promise<AppHarness> => appHarness({ now: iso });

async function plainTask(h: AppHarness, scheduled: DateSpec | null = null, patch: { deadline?: DateSpec } = {}): Promise<Task> {
	return (await h.app.tasks.create({ title: "Gym", scheduled, ...patch })).task;
}

async function repeatingTask(h: AppHarness, r: RepeatRule, anchor: string, end?: Parameters<AppHarness["app"]["recurrence"]["setRepeat"]>[3]): Promise<Task> {
	const t = await plainTask(h, { kind: "date", date: anchor });
	await h.app.recurrence.setRepeat(t.id, r, undefined, end);
	return h.app.store.state.tasks.get(t.id)!;
}

const timedIn = (local: string, tz: string): DateSpec => ({ kind: "datetime", local, tz });
const task = (h: AppHarness, id: string): Task => h.app.store.state.tasks.get(id)!;
const records = (h: AppHarness, id: string): OccurrenceRecord[] => [...(indexOccurrenceRecords(h.app.store.state.occurrenceRecords).get(id) ?? [])];
const current = (h: AppHarness, id: string): string | null => currentOccurrence(task(h, id), records(h, id), h.app.queryContext());

/** The result's label is the store's undo label, and undo puts every record back exactly. */
async function labelledAndUndoable(h: AppHarness, write: () => Promise<RecurrenceResult>, label: string): Promise<RecurrenceResult> {
	const before = { tasks: h.app.store.state.tasks, records: h.app.store.state.occurrenceRecords };
	const snapshot = (m: ReadonlyMap<string, unknown>) => JSON.stringify([...m].sort());
	const tasksBefore = snapshot(before.tasks);
	const recordsBefore = snapshot(before.records);
	const r = await write();
	expect(r.label).toBe(label);
	expect(r.wrote).toBe(true);
	expect(h.app.store.undoLabel).toBe(label);
	await h.app.store.undo();
	expect(snapshot(h.app.store.state.tasks)).toBe(tasksBefore);
	expect(snapshot(h.app.store.state.occurrenceRecords)).toBe(recordsBefore);
	return write();
}

describe("setRepeat: making a task repeat", () => {
	it("its scheduled date becomes the anchor and scheduled becomes null, in one undoable write", async () => {
		const h = await setup();
		const t = await plainTask(h, { kind: "date", date: "2026-10-09" });
		const r = await labelledAndUndoable(h, () => h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly" })), EDIT_REPEAT_LABEL);
		expect(r).toMatchObject({ wrote: true, deadlineCleared: false, seriesEnded: false });
		expect(task(h, t.id)).toMatchObject({
			scheduled: null,
			recurrence: { anchor: "2026-10-09", versions: [{ effectiveFrom: "2026-10-09", rule: rule({ freq: "weekly" }) }], end: { kind: "never" }, endedAt: null },
		});
		expect(current(h, t.id)).toBe("2026-10-09");
	});

	it("a timed date gives the rule its time and zone; a deadline is cleared and reported", async () => {
		const h = await setup();
		const t = await plainTask(h, { kind: "datetime", local: "2026-10-06T07:00", tz: "Europe/Berlin" }, { deadline: { kind: "date", date: "2026-10-20" } });
		const r = await h.app.recurrence.setRepeat(t.id, rule());
		expect(r.deadlineCleared).toBe(true);
		expect(task(h, t.id).deadline).toBeNull();
		expect(task(h, t.id).recurrence?.versions[0]?.rule).toMatchObject({ time: "07:00", tz: "Europe/Berlin" });
		expect(task(h, t.id).recurrence?.anchor).toBe("2026-10-06");
	});

	it("without a date the anchor is `from`, else today", async () => {
		const h = await setup();
		const a = await plainTask(h);
		await h.app.recurrence.setRepeat(a.id, rule(), "2026-10-12");
		expect(task(h, a.id).recurrence?.anchor).toBe("2026-10-12");
		const b = await plainTask(h);
		await h.app.recurrence.setRepeat(b.id, rule(), undefined, { kind: "count", count: 3 });
		expect(task(h, b.id).recurrence).toMatchObject({ anchor: "2026-10-05", end: { kind: "count", count: 3 } });
	});

	it("weekdays are stored Monday first without repeats", async () => {
		const h = await setup();
		const t = await plainTask(h);
		await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["FR", "MO", "FR"] }));
		expect(task(h, t.id).recurrence?.versions[0]?.rule.weekdays).toEqual(["MO", "FR"]);
	});

	it("a subtask cannot repeat; an invalid rule, end or start date is refused", async () => {
		const h = await setup();
		const parent = await plainTask(h);
		const sub = (await h.app.tasks.create({ title: "Pack", parentId: parent.id })).task;
		expect(await expectDomainError(h.app.recurrence.setRepeat(sub.id, rule()), "InvalidValue")).toBe("A subtask cannot repeat.");
		await expectDomainError(h.app.recurrence.setRepeat(parent.id, rule({ interval: 0 })), "InvalidValue");
		await expectDomainError(h.app.recurrence.setRepeat(parent.id, rule({ freq: "weekly", weekdays: ["MO"], afterCompletion: true })), "InvalidValue");
		await expectDomainError(h.app.recurrence.setRepeat(parent.id, rule(), undefined, { kind: "count", count: 0 }), "InvalidValue");
		await expectDomainError(h.app.recurrence.setRepeat(parent.id, rule(), "2026-02-30"), "InvalidValue");
		await expectDomainError(h.app.recurrence.setRepeat("missing", rule()), "NotFound");
		expect(task(h, parent.id).recurrence).toBeNull();
	});

	it("null on a task that does not repeat writes nothing", async () => {
		const h = await setup();
		const t = await plainTask(h);
		expect(await h.app.recurrence.setRepeat(t.id, null)).toMatchObject({ wrote: false, label: EDIT_REPEAT_LABEL });
		expect(h.app.store.undoLabel).toBe("Create task");
	});
});

describe("setRepeat: editing a series", () => {
	const mwf = rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"] });
	const tuth = rule({ freq: "weekly", weekdays: ["TU", "TH"] });

	it("#349: a rule that cannot be read is refused with its reason, on a task that repeats or not", async () => {
		const h = await setup();
		const t = await repeatingTask(h, mwf, "2026-09-28");
		const plain = await plainTask(h, { kind: "date", date: "2026-10-05" });
		const { state } = h.app.store;
		for (const { id } of [t, plain]) {
			await expectDomainError(h.app.recurrence.setRepeat(id, {} as RepeatRule), "InvalidValue", "That repeat is not available.");
			await expectDomainError(h.app.recurrence.setRepeat(id, rule({ time: "10:00", tz: "Nowhere/Else" })), "InvalidValue", "The time zone is not valid.");
			expect(h.app.recurrence.datesAfterEdit(id, {} as RepeatRule, { kind: "never" }, 3)).toBe("That repeat is not available.");
		}
		expect(h.app.store.state).toBe(state);
	});

	it("a new version from a date; dates before it follow the old rule and their records stay", async () => {
		const h = await setup();
		const t = await repeatingTask(h, mwf, "2026-09-28");
		await h.app.recurrence.complete(t.id); // Oct 5 done; Sep 28, Sep 30 and Oct 2 were missed
		const kept = records(h, t.id);
		await labelledAndUndoable(h, () => h.app.recurrence.setRepeat(t.id, tuth, "2026-10-12"), EDIT_REPEAT_LABEL);
		expect(task(h, t.id).recurrence?.versions.map((v) => [v.effectiveFrom, v.rule.weekdays])).toEqual([
			["2026-09-28", ["MO", "WE", "FR"]],
			["2026-10-12", ["TU", "TH"]],
		]);
		expect(records(h, t.id)).toEqual(kept);
		expect(current(h, t.id)).toBe("2026-10-07");
	});

	it("the default start is today, never before the anchor; the same date replaces, later versions are dropped", async () => {
		const h = await setup();
		const t = await repeatingTask(h, mwf, "2026-09-28");
		await h.app.recurrence.setRepeat(t.id, tuth, "2026-10-19");
		await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["SA"] }));
		expect(task(h, t.id).recurrence?.versions.map((v) => v.effectiveFrom)).toEqual(["2026-09-28", "2026-10-05"]);
		await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["SU"] }), "2026-10-05");
		expect(task(h, t.id).recurrence?.versions.map((v) => v.rule.weekdays)).toEqual([["MO", "WE", "FR"], ["SU"]]);
		await h.app.recurrence.setRepeat(t.id, rule({ freq: "daily" }), "2026-01-01");
		expect(task(h, t.id).recurrence?.versions).toEqual([{ effectiveFrom: "2026-09-28", rule: rule({ freq: "daily" }) }]);
	});

	it("the picker's explicit copy of an implicit weekly rule (no week start) is no change", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-10-09"); // weekdays null: Fridays
		const before = task(h, t.id).recurrence;
		const r = await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["FR"] }));
		expect(r.wrote).toBe(false);
		expect(task(h, t.id).recurrence).toBe(before);
	});

	it("an end-only edit through the picker changes the end and adds no version", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-10-09");
		const versions = task(h, t.id).recurrence?.versions;
		const r = await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["FR"] }), undefined, { kind: "count", count: 4 });
		expect(r.wrote).toBe(true);
		expect(task(h, t.id).recurrence?.end).toEqual({ kind: "count", count: 4 });
		expect(task(h, t.id).recurrence?.versions).toEqual(versions);
	});

	it("a monthly rule on the anchor's day, made explicit, is no change; a real change still adds a version", async () => {
		const h = await setup();
		const m = await repeatingTask(h, rule({ freq: "monthly" }), "2026-10-31");
		expect((await h.app.recurrence.setRepeat(m.id, rule({ freq: "monthly", monthly: { kind: "day", day: 31 } }))).wrote).toBe(false);
		const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-09-04");
		const r = await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["FR", "MO"] }));
		expect(r.wrote).toBe(true);
		expect(task(h, t.id).recurrence?.versions.map((v) => [v.effectiveFrom, v.rule.weekdays])).toEqual([
			["2026-09-04", null],
			["2026-10-05", ["MO", "FR"]],
		]);
	});

	it("an edit back to the previous rule on the same day leaves one version; A → B stays two", async () => {
		const h = await setup();
		const a = rule({ freq: "weekly" }); // Fridays (weekdays null)
		const b = rule({ freq: "weekly", weekdays: ["MO", "FR"] });
		const t = await repeatingTask(h, a, "2026-09-04");
		const original = task(h, t.id).recurrence?.versions;
		await h.app.recurrence.setRepeat(t.id, b);
		expect(task(h, t.id).recurrence?.versions.map((v) => v.effectiveFrom)).toEqual(["2026-09-04", "2026-10-05"]);
		await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["FR"] }));
		expect(task(h, t.id).recurrence?.versions).toEqual(original);
	});

	it("an unchanged rule writes nothing; a new end alone is a write", async () => {
		const h = await setup();
		const t = await repeatingTask(h, mwf, "2026-10-05");
		expect((await h.app.recurrence.setRepeat(t.id, mwf)).wrote).toBe(false);
		const r = await h.app.recurrence.setRepeat(t.id, mwf, undefined, { kind: "date", date: "2026-12-31" });
		expect(r.wrote).toBe(true);
		expect(task(h, t.id).recurrence?.end).toEqual({ kind: "date", date: "2026-12-31" });
		expect(task(h, t.id).recurrence?.versions).toHaveLength(1);
	});

	it("an ended series opens again with a new rule, unless its end is still reached", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		await h.app.recurrence.stop(t.id);
		await h.app.recurrence.setRepeat(t.id, rule({ interval: 2 }));
		expect(task(h, t.id)).toMatchObject({ status: "open", completedAt: null, recurrence: { endedAt: null } });
		const u = await repeatingTask(h, rule(), "2026-10-05", { kind: "count", count: 1 });
		await h.app.recurrence.complete(u.id);
		expect(task(h, u.id).status).toBe("completed");
		const r = await h.app.recurrence.setRepeat(u.id, rule({ interval: 2 }));
		expect(task(h, u.id).status).toBe("completed");
		expect(task(h, u.id).recurrence?.endedAt).not.toBeNull();
		expect(r.seriesEnded).toBe(false);
	});

	it("null: a plain task scheduled at its current occurrence (with the time), records kept", async () => {
		const h = await setup();
		const t = await plainTask(h, { kind: "datetime", local: "2026-10-01T07:30", tz: "Europe/Berlin" });
		await h.app.recurrence.setRepeat(t.id, rule());
		await h.app.recurrence.complete(t.id);
		const kept = records(h, t.id);
		await labelledAndUndoable(h, () => h.app.recurrence.setRepeat(t.id, null), EDIT_REPEAT_LABEL);
		expect(task(h, t.id)).toMatchObject({ recurrence: null, scheduled: { kind: "datetime", local: "2026-10-06T07:30", tz: "Europe/Berlin" } });
		expect(records(h, t.id)).toEqual(kept);
	});

	// A weekly task, made on Friday Oct 2 in the zone of its time and done that day, becomes daily on Tuesday Oct 6. "From
	// today" is from the date the new rule shows today, which from another zone is the day before or after it.
	it.each<[string, string, string, string, string, string[]]>([
		["shown the day before its own date", "07:00", "Europe/Berlin", "America/Los_Angeles", "2026-10-06T17:00:00.000Z", ["2026-10-07 current", "2026-10-08 future"]],
		["shown the day after its own date", "23:00", "America/New_York", "Europe/Berlin", "2026-10-06T08:00:00.000Z", ["2026-10-05 current", "2026-10-06 future", "2026-10-07 future", "2026-10-08 future"]],
		["in the display zone", "07:00", "Europe/Berlin", "Europe/Berlin", "2026-10-06T17:00:00.000Z", ["2026-10-06 current", "2026-10-07 future", "2026-10-08 future"]],
	])("#349: a rule changed today starts on its first date shown today, with a time %s", async (_name, time, tz, zone, now, expected) => {
		const h = await setup("2026-10-01T10:00:00.000Z");
		h.app.settings.zone = () => tz;
		const made = await h.app.tasks.create({ title: "Report", scheduled: { kind: "datetime", local: `2026-10-02T${time}`, tz }, repeat: { rule: rule({ freq: "weekly" }) } });
		await h.app.recurrence.complete(made.task.id);
		h.app.settings.zone = () => zone;
		h.clock.set(now);
		const ctx = h.app.queryContext();
		expect(ctx.today).toBe("2026-10-06");
		const daily = { ...task(h, made.task.id).recurrence!.versions[0]!.rule, freq: "daily" as const, weekdays: null };
		const preview = h.app.recurrence.datesAfterEdit(made.task.id, daily, { kind: "never" }, 2);
		await h.app.recurrence.setRepeat(made.task.id, daily);
		const days = projectOccurrences(task(h, made.task.id), records(h, made.task.id), "2026-10-03", "2026-10-08", ctx);
		// No date of the new rule is missed before it began, and the first one is today's.
		expect(days.map((o) => `${o.date} ${o.kind}`)).toEqual(expected);
		expect(dateSpecDate(days[0]!.spec, zone)).toBe("2026-10-06");
		expect(task(h, made.task.id).recurrence?.versions.map((v) => v.effectiveFrom)).toEqual(["2026-10-02", expected[0]!.slice(0, 10)]);
		expect(preview).toMatchObject({ dates: ["2026-10-06", "2026-10-07"] });
	});
});

describe("datesAfterEdit: the dates an edit of the repeat would lead to", () => {
	const never = { kind: "never" } as const;
	const weekly = (days: Weekday[]) => rule({ freq: "weekly", weekdays: days });
	const byId = (h: AppHarness, id: string) => comingDates({ id, recurrence: task(h, id).recurrence! }, records(h, id), 3, h.app.recurrence.context());

	it.each<{ name: string; make: (h: AppHarness) => Promise<Task>; rule: RepeatRule; end?: RepeatEnd; dates: string[]; last?: string }>([
		{ name: "a task without a date repeats from today", make: (h) => plainTask(h), rule: rule({ interval: 2 }), dates: ["2026-10-05", "2026-10-07", "2026-10-09"] },
		{ name: "a task with a date repeats from it", make: (h) => plainTask(h, { kind: "date", date: "2026-10-20" }), rule: weekly(["TH"]), dates: ["2026-10-22", "2026-10-29", "2026-11-05"] },
		{ name: "an interval keeps counting from the first date of the series", make: (h) => repeatingTask(h, rule(), "2026-09-30"), rule: rule({ interval: 3 }), dates: ["2026-10-04", "2026-10-06", "2026-10-09"] },
		{ name: "every 2 weeks keeps the weeks of the series", make: (h) => repeatingTask(h, weekly(["MO"]), "2026-09-28"), rule: rule({ freq: "weekly", interval: 2, weekdays: ["WE"] }), dates: ["2026-09-28", "2026-10-14", "2026-10-28"] },
		{ name: "a yearly repeat keeps the first date of the series", make: (h) => repeatingTask(h, rule({ freq: "monthly" }), "2026-03-14"), rule: rule({ freq: "yearly" }), dates: ["2026-09-14", "2027-03-14", "2028-03-14"] },
		{
			name: "days already done count toward the number of times",
			make: async (h) => {
				const t = await repeatingTask(h, rule(), "2026-10-05");
				await h.app.recurrence.complete(t.id);
				return task(h, t.id);
			},
			rule: rule(),
			end: { kind: "count", count: 3 },
			dates: ["2026-10-06", "2026-10-07"],
			last: "2026-10-07",
		},
		{
			name: "a moved date goes back to its day under a new rule",
			make: async (h) => {
				const t = await repeatingTask(h, weekly(["FR"]), "2026-10-09");
				await storeOverride(h, movedDate("2026-10-16", "2026-10-17", t.id));
				return task(h, t.id);
			},
			rule: weekly(["FR", "SA"]),
			dates: ["2026-10-09", "2026-10-10", "2026-10-16"],
		},
		{ name: "from completion: the date after doing it today", make: (h) => repeatingTask(h, rule(), "2026-10-01"), rule: rule({ freq: "weekly", interval: 2, afterCompletion: true }), dates: ["2026-10-19"] },
	])("#247: $name", async (c) => {
		const h = await setup();
		const t = await c.make(h);
		const { state } = h.app.store;
		const ahead = h.app.recurrence.datesAfterEdit(t.id, c.rule, c.end ?? never, 3);
		expect(ahead).toEqual({ dates: c.dates, last: c.last ?? null });
		expect(h.app.store.state).toBe(state);
		await h.app.recurrence.setRepeat(t.id, c.rule, undefined, c.end ?? never);
		expect(byId(h, t.id)).toEqual(ahead);
	});

	it("#247: an edit that would be refused gives the reason", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		expect(h.app.recurrence.datesAfterEdit(t.id, rule(), { kind: "date", date: "2026-10-01" }, 3)).toBe("Ends before its first date.");
	});
});

describe("complete", () => {
	it("#264: left for 4 days: today's date is done, the missed ones get no record, the next is tomorrow", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-01");
		const r = await labelledAndUndoable(h, () => h.app.recurrence.complete(t.id), COMPLETE_OCCURRENCE_LABEL);
		expect(r).toMatchObject({ date: "2026-10-05", seriesEnded: false });
		expect(records(h, t.id)).toEqual([{ taskId: t.id, occurrenceDate: "2026-10-05", status: "done", resolvedAt: NOW, auto: false, completedOn: "2026-10-05", due: { kind: "date", date: "2026-10-05" } }]);
		expect(current(h, t.id)).toBe("2026-10-06");
		expect(task(h, t.id).status).toBe("open");
	});

	it("an occurrence due today (or later) is simply done", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-10-05");
		await h.app.recurrence.complete(t.id);
		await h.app.recurrence.complete(t.id);
		expect(records(h, t.id).map((x) => [x.occurrenceDate, x.status, x.completedOn])).toEqual([
			["2026-10-05", "done", "2026-10-05"],
			["2026-10-12", "done", "2026-10-05"],
		]);
		expect(current(h, t.id)).toBe("2026-10-19");
	});

	it("every subtask comes back unchecked in the same write", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-10-05");
		const a = (await h.app.tasks.create({ title: "Shoes", parentId: t.id })).task;
		const b = (await h.app.tasks.create({ title: "Towel", parentId: t.id })).task;
		await h.app.tasks.complete(a.id);
		await labelledAndUndoable(h, () => h.app.recurrence.complete(t.id), COMPLETE_OCCURRENCE_LABEL);
		expect(task(h, a.id)).toMatchObject({ status: "open", completedAt: null });
		expect(task(h, b.id).status).toBe("open");
	});

	it("the last allowed occurrence ends the series: endedAt, the task completed", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05", { kind: "count", count: 2 });
		expect((await h.app.recurrence.complete(t.id)).seriesEnded).toBe(false);
		const r = await labelledAndUndoable(h, () => h.app.recurrence.complete(t.id), COMPLETE_OCCURRENCE_LABEL);
		expect(r.seriesEnded).toBe(true);
		expect(task(h, t.id)).toMatchObject({ status: "completed", completedAt: NOW, recurrence: { endedAt: NOW } });
		expect(records(h, t.id)).toHaveLength(2);
	});

	it("#264: 3 times, all left alone: the third is the one to complete, and it ends the series", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-09-20", { kind: "count", count: 3 });
		const r = await h.app.recurrence.complete(t.id);
		expect(r).toMatchObject({ date: "2026-09-22", seriesEnded: true });
		expect(records(h, t.id)).toHaveLength(1);
	});

	it("an end date passed ends the series with its last date", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05", { kind: "date", date: "2026-10-05" });
		expect((await h.app.recurrence.complete(t.id)).seriesEnded).toBe(true);
		expect(task(h, t.id).status).toBe("completed");
	});

	it("after completion: done today, the next date counts from today", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-01");
		const r = await h.app.recurrence.complete(t.id);
		expect(r).toMatchObject({ date: "2026-10-01" });
		expect(records(h, t.id)[0]).toMatchObject({ status: "done", completedOn: "2026-10-05" });
		expect(current(h, t.id)).toBe("2026-10-08");
	});

	it("after completion, the first occurrence done early then on time: the anchor stays (Oct 10 → Oct 8 → Oct 11)", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-10");
		await h.app.recurrence.complete(t.id); // done Oct 5
		expect(current(h, t.id)).toBe("2026-10-08");
		h.clock.set("2026-10-08T10:00:00.000Z");
		await h.app.recurrence.complete(t.id);
		expect(current(h, t.id)).toBe("2026-10-11");
		expect(task(h, t.id).recurrence?.anchor).toBe("2026-10-10");
		expect(task(h, t.id).recurrence?.anchoredAt).toBeUndefined();
	});

	it("refuses a task that does not repeat or an ended series", async () => {
		const h = await setup();
		const plain = await plainTask(h);
		await expectDomainError(h.app.recurrence.complete(plain.id), "InvalidValue");
		const t = await repeatingTask(h, rule(), "2026-10-05");
		await h.app.recurrence.stop(t.id);
		await expectDomainError(h.app.recurrence.complete(t.id), "InvalidValue");
		await expectDomainError(h.app.recurrence.skip(t.id), "InvalidValue");
	});
});

describe("skip", () => {
	it("records skipped (not automatic) and advances", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-10-05");
		const r = await labelledAndUndoable(h, () => h.app.recurrence.skip(t.id), SKIP_OCCURRENCE_LABEL);
		expect(r).toMatchObject({ date: "2026-10-05", seriesEnded: false });
		expect(records(h, t.id)).toEqual([{ taskId: t.id, occurrenceDate: "2026-10-05", status: "skipped", resolvedAt: NOW, auto: false, completedOn: "2026-10-05", due: { kind: "date", date: "2026-10-05" } }]);
		expect(current(h, t.id)).toBe("2026-10-12");
	});

	it("after completion, an overdue occurrence skipped today counts from today", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-01");
		await h.app.recurrence.skip(t.id);
		expect(records(h, t.id)[0]).toMatchObject({ occurrenceDate: "2026-10-01", completedOn: "2026-10-05" });
		expect(current(h, t.id)).toBe("2026-10-08");
	});

	it("after completion, an on-time skip is unchanged (the date plus the interval)", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-05");
		await h.app.recurrence.skip(t.id);
		expect(current(h, t.id)).toBe("2026-10-08");
	});

	it("a skip can end a counted series", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05", { kind: "count", count: 1 });
		expect((await h.app.recurrence.skip(t.id)).seriesEnded).toBe(true);
		expect(task(h, t.id).status).toBe("completed");
	});
});

describe("reopen", () => {
	it("#264: removes the record: with today done, yesterday is the current overdue occurrence, until the next day arrives", async () => {
		const h = await setup("2026-10-04T10:00:00.000Z");
		const t = await repeatingTask(h, rule(), "2026-10-01");
		await h.app.recurrence.complete(t.id); // Oct 4
		h.clock.set(NOW);
		await h.app.recurrence.complete(t.id); // Oct 5
		const r = await labelledAndUndoable(h, () => h.app.recurrence.reopen(t.id, "2026-10-04"), REOPEN_OCCURRENCE_LABEL);
		expect(r).toMatchObject({ date: "2026-10-04" });
		expect(records(h, t.id).map((x) => x.occurrenceDate)).toEqual(["2026-10-05"]);
		expect(task(h, t.id).recurrence?.reopened).toEqual([{ date: "2026-10-04", on: "2026-10-05" }]);
		expect(current(h, t.id)).toBe("2026-10-04");
		h.clock.set("2026-10-06T10:00:00.000Z");
		expect(current(h, t.id)).toBe("2026-10-06");
	});

	it("#264: reopening today's date writes no mark and changes no task", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-01");
		await h.app.recurrence.complete(t.id);
		const before = task(h, t.id);
		await h.app.recurrence.reopen(t.id, "2026-10-05");
		expect(task(h, t.id)).toBe(before);
		expect(current(h, t.id)).toBe("2026-10-05");
	});

	it("#264: a day the rule no longer gives is refused, since it would vanish", async () => {
		const h = await setup("2026-10-03T10:00:00.000Z");
		const t = await repeatingTask(h, rule(), "2026-10-01");
		await h.app.recurrence.complete(t.id); // Saturday Oct 3
		await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["MO"] }));
		expect(await expectDomainError(h.app.recurrence.reopen(t.id, "2026-10-03"), "InvalidValue")).toBe("This task no longer repeats on that date.");
		expect(records(h, t.id)).toHaveLength(1);
	});

	it("#264: the first day of a finished 3 times series opens it again and stays until it is done", async () => {
		const h = await setup("2026-10-01T10:00:00.000Z");
		const t = await repeatingTask(h, rule(), "2026-10-01", { kind: "count", count: 3 });
		for (const day of ["01", "02", "03"]) {
			h.clock.set(`2026-10-${day}T10:00:00.000Z`);
			await h.app.recurrence.complete(t.id);
		}
		expect(task(h, t.id).status).toBe("completed");
		h.clock.set(NOW);
		await labelledAndUndoable(h, () => h.app.recurrence.reopen(t.id, "2026-10-01"), REOPEN_OCCURRENCE_LABEL);
		expect(task(h, t.id)).toMatchObject({ status: "open", recurrence: { endedAt: null } });
		h.clock.set("2026-11-05T10:00:00.000Z");
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		expect(current(h, t.id)).toBe("2026-10-01");
		expect((await h.app.recurrence.complete(t.id)).seriesEnded).toBe(true);
	});

	it("refuses a record before a moved series' start (history), but not an early after-completion one", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-01");
		await h.app.recurrence.complete(t.id); // Oct 5
		h.clock.set("2026-10-05T11:00:00.000Z");
		await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-08" } });
		expect(await expectDomainError(h.app.recurrence.reopen(t.id, "2026-10-05"), "InvalidValue")).toBe("That occurrence is before the series' start date.");
		expect(records(h, t.id)).toHaveLength(1);
		const ac = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-10");
		await h.app.recurrence.complete(ac.id); // Oct 10 done Oct 5 → Oct 8, before the anchor
		await h.app.recurrence.complete(ac.id); // Oct 8 done early
		expect((await h.app.recurrence.reopen(ac.id, "2026-10-08")).wrote).toBe(true);
	});

	it("refuses a date without a record", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-01");
		await expectDomainError(h.app.recurrence.reopen(t.id, "2026-10-01"), "NotFound");
	});

	it("a series ended by its count opens again", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05", { kind: "count", count: 1 });
		await h.app.recurrence.complete(t.id);
		await h.app.recurrence.reopen(t.id, "2026-10-05");
		expect(task(h, t.id)).toMatchObject({ status: "open", completedAt: null, recurrence: { endedAt: null } });
		expect(current(h, t.id)).toBe("2026-10-05");
	});

	it("#221: a done day of a count set below the days already done would open nothing: it is refused and its record stays", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-03");
		for (const date of ["2026-10-03", "2026-10-04", "2026-10-05"]) await h.app.recurrence.complete(t.id, date);
		await h.app.recurrence.setRepeat(t.id, rule(), undefined, { kind: "count", count: 2 });
		const { state } = h.app.store;
		expect(h.app.recurrence.canReopen(t.id, "2026-10-03")).toBe(false);
		await expectDomainError(h.app.recurrence.reopen(t.id, "2026-10-03"), "InvalidValue", "The repeat has moved on, so this day cannot be reopened.");
		expect(h.app.store.state).toBe(state);
	});

	it("#221: a day done early is reopened as a coming one", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		await h.app.recurrence.complete(t.id);
		await h.app.recurrence.complete(t.id);
		await h.app.recurrence.reopen(t.id, "2026-10-05");
		expect((await h.app.recurrence.reopen(t.id, "2026-10-06")).wrote).toBe(true);
		expect([h.app.tasks.dayKind(t.id, "2026-10-05"), h.app.tasks.dayKind(t.id, "2026-10-06")]).toEqual(["current", "future"]);
	});

	it("a series stopped with Stop repeating stays stopped", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		await h.app.recurrence.complete(t.id);
		await h.app.recurrence.stop(t.id);
		const { state } = h.app.store;
		expect(h.app.recurrence.canReopen(t.id, "2026-10-05")).toBe(false);
		await expectDomainError(h.app.recurrence.reopen(t.id, "2026-10-05"), "InvalidValue", "This repeat was stopped. Reopen the task to change its done days.");
		expect(h.app.store.state).toBe(state);
		await h.app.tasks.reopen(t.id);
		expect(h.app.recurrence.canReopen(t.id, "2026-10-05")).toBe(true);
	});
});

describe("stop", () => {
	it("ends the series now: completed, history kept; a second stop writes nothing", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-04");
		await h.app.recurrence.complete(t.id);
		const r = await labelledAndUndoable(h, () => h.app.recurrence.stop(t.id), STOP_REPEATING_LABEL);
		expect(r.seriesEnded).toBe(true);
		expect(task(h, t.id)).toMatchObject({ status: "completed", completedAt: NOW, recurrence: { endedAt: NOW } });
		expect(records(h, t.id)).toHaveLength(1);
		expect((await h.app.recurrence.stop(t.id)).wrote).toBe(false);
		const plain = await plainTask(h);
		await expectDomainError(h.app.recurrence.stop(plain.id), "InvalidValue");
	});
});

describe("sequences: after completion (user decision, undo after each step)", () => {
	const at = (h: AppHarness, day: string) => h.clock.set(`${day}T10:00:00.000Z`);

	/** Runs a step, checks the next date, undoes it (back to `before`), and runs it again. */
	async function step(h: AppHarness, id: string, write: () => Promise<RecurrenceResult>, next: string | null, before: string | null): Promise<void> {
		await write();
		expect(current(h, id)).toBe(next);
		await h.app.store.undo();
		expect(current(h, id)).toBe(before);
		await write();
		expect(current(h, id)).toBe(next);
	}

	it("after completion: early done, skip, reopen the skip, reopen the done one", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-10");
		expect(current(h, t.id)).toBe("2026-10-10");
		await step(h, t.id, () => h.app.recurrence.complete(t.id), "2026-10-08", "2026-10-10"); // done Oct 5
		at(h, "2026-10-08");
		await step(h, t.id, () => h.app.recurrence.skip(t.id), "2026-10-11", "2026-10-08");
		// The anchor stays where the user set it.
		expect(task(h, t.id).recurrence).toMatchObject({ anchor: "2026-10-10", versions: [{ effectiveFrom: "2026-10-10" }] });
		// The base falls back to the Oct 10 record done on Oct 5.
		await step(h, t.id, () => h.app.recurrence.reopen(t.id, "2026-10-08"), "2026-10-08", "2026-10-11");
		// No record left: the next date is the anchor.
		await step(h, t.id, () => h.app.recurrence.reopen(t.id, "2026-10-10"), "2026-10-10", "2026-10-08");
		expect(records(h, t.id)).toEqual([]);
	});

	it("after completion: reopening an older record does not move the next date", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-10");
		await h.app.recurrence.complete(t.id); // Oct 10 done on Oct 5 → Oct 8
		at(h, "2026-10-08");
		await h.app.recurrence.skip(t.id); // Oct 8 skipped → Oct 11
		await step(h, t.id, () => h.app.recurrence.reopen(t.id, "2026-10-10"), "2026-10-11", "2026-10-11");
	});

	it("after completion: a missed occurrence done late has no catch-up (Oct 8 done on Oct 20 → Oct 23)", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-10");
		await h.app.recurrence.complete(t.id); // → Oct 8
		at(h, "2026-10-20");
		await step(h, t.id, () => h.app.recurrence.complete(t.id), "2026-10-23", "2026-10-08");
		expect(records(h, t.id).map((x) => [x.occurrenceDate, x.status, x.auto, x.completedOn])).toEqual([
			["2026-10-08", "done", false, "2026-10-20"],
			["2026-10-10", "done", false, "2026-10-05"],
		]);
	});

});

describe("endExhaustedSeries (the open and hourly sweep)", () => {
	/** Records written outside the service, as sync or an import delivers them. */
	function deliver(h: AppHarness, ...list: OccurrenceRecord[]): void {
		const map = new Map(h.store.data.occurrenceRecords);
		for (const r of list) map.set(`${r.taskId}:${r.occurrenceDate}`, r);
		h.store.commit({ ...h.store.data, occurrenceRecords: map }, list.map((r) => ({ c: "occurrenceRecords" as const, id: `${r.taskId}:${r.occurrenceDate}`, v: r })));
	}
	const rec = (taskId: string, date: string): OccurrenceRecord => ({
		taskId,
		occurrenceDate: date,
		status: "done",
		resolvedAt: "2026-10-04T09:00:00.000Z",
		auto: false,
		completedOn: date,
	});

	it("ends a series whose dates up to its end date are all resolved", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-02", { kind: "date", date: "2026-10-04" });
		deliver(h, rec(t.id, "2026-10-02"), rec(t.id, "2026-10-03"), rec(t.id, "2026-10-04"));
		expect(task(h, t.id).status).toBe("open");
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(1);
		expect(task(h, t.id)).toMatchObject({ status: "completed", completedAt: NOW, recurrence: { endedAt: NOW } });
		expect(h.app.store.undoLabel).not.toBe(END_REPEAT_LABEL);
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
	});

	it("a series moved past its end date loses the end, so the sweep leaves it alone", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05", { kind: "date", date: "2026-10-10" });
		const r = await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-12" } });
		expect(r.reanchored).toEqual({ date: "2026-10-12", endCleared: true });
		expect(task(h, t.id).recurrence?.end).toEqual({ kind: "never" });
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		expect(current(h, t.id)).toBe("2026-10-12");
	});

	it("ends a series whose count is reached by delivered records", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-02", { kind: "count", count: 2 });
		deliver(h, rec(t.id, "2026-10-02"), rec(t.id, "2026-10-03"));
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(1);
		expect(task(h, t.id)).toMatchObject({ status: "completed", recurrence: { endedAt: NOW } });
	});

	it("leaves a live series, an overdue last occurrence and a stopped series alone", async () => {
		const h = await setup();
		const live = await repeatingTask(h, rule(), "2026-10-01");
		// End date passed but its last occurrence (Oct 3) is still open: it stays, overdue, to be completed.
		const overdue = await repeatingTask(h, rule(), "2026-10-02", { kind: "date", date: "2026-10-03" });
		deliver(h, rec(overdue.id, "2026-10-02"));
		const stopped = await repeatingTask(h, rule(), "2026-10-01", { kind: "count", count: 1 });
		await h.app.recurrence.stop(stopped.id);
		deliver(h, rec(stopped.id, "2026-10-01"));
		const before = [live, overdue, stopped].map((t) => task(h, t.id));
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		expect([live, overdue, stopped].map((t) => task(h, t.id))).toEqual(before);
		expect(current(h, overdue.id)).toBe("2026-10-03");
	});

	it("writes nothing when nothing is exhausted: no undo entry, no changed event", async () => {
		const h = await setup();
		await repeatingTask(h, rule(), "2026-10-01");
		const label = h.app.store.undoLabel;
		const events: string[] = [];
		h.app.store.bus.on("changed", (e) => events.push(e.label));
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		expect(events).toEqual([]);
		expect(h.app.store.undoLabel).toBe(label);
	});
});

describe("a missed date", () => {
	const at = (h: AppHarness, iso: string) => h.clock.set(iso);
	/** 00:01 on Oct 6 in Berlin: a row drawn a minute ago still shows Oct 5. */
	const AFTER_MIDNIGHT = "2026-10-05T22:01:00.000Z";
	const events = (h: AppHarness): string[] => {
		const seen: string[] = [];
		h.app.store.bus.on("changed", (e) => seen.push(e.label));
		return seen;
	};

	it.each([
		["complete", "done", COMPLETE_OCCURRENCE_LABEL],
		["skip", "skipped", SKIP_OCCURRENCE_LABEL],
	] as const)("#264: %s after midnight resolves the date the row showed, with Undo; today stays current", async (action, status, label) => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		at(h, AFTER_MIDNIGHT);
		expect(current(h, t.id)).toBe("2026-10-06");
		const r = await labelledAndUndoable(h, () => h.app.recurrence[action](t.id, "2026-10-05"), label);
		expect(r).toMatchObject({ date: "2026-10-05", seriesEnded: false });
		expect(records(h, t.id).map((x) => [x.occurrenceDate, x.status, x.completedOn])).toEqual([["2026-10-05", status, "2026-10-06"]]);
		expect(current(h, t.id)).toBe("2026-10-06");
	});

	it.each(["complete", "skip"] as const)("#264: a second %s of the same row (a double click) is refused and resolves nothing more", async (action) => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		const first = h.app.recurrence[action](t.id, "2026-10-05");
		const second = h.app.recurrence[action](t.id, "2026-10-05");
		await first;
		expect(await expectDomainError(second, "InvalidValue")).toBe("That date is already completed or skipped.");
		expect(records(h, t.id)).toHaveLength(1);
	});

	it.each([
		["a date past the current one", "2026-10-06"],
		["a date before the start", "2026-09-30"],
		["a date that is no date", "soon"],
	])("#264: refuses to complete or skip %s", async (_name, date) => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-01");
		for (const action of ["complete", "skip"] as const) {
			expect(await expectDomainError(h.app.recurrence[action](t.id, date), "InvalidValue")).toBe("This task is not due on that date.");
		}
		expect(records(h, t.id)).toEqual([]);
	});

	it("#264: Undo the next day of yesterday's completion: today is current and yesterday is missed", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		await h.app.recurrence.complete(t.id);
		at(h, "2026-10-06T10:00:00.000Z");
		await h.app.store.undo();
		expect(records(h, t.id)).toEqual([]);
		expect(current(h, t.id)).toBe("2026-10-06");
	});

	it("#264: opening or sweeping an overdue file writes nothing, and a read-only one still shows today", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-09-01");
		await h.app.tasks.create({ title: "Shoes", parentId: t.id });
		const seen = events(h);
		const before = h.app.store.state;
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
		expect(seen).toEqual([]);
		expect(h.app.store.state).toBe(before);
		await h.store.flush();
		await makeReadOnly(h);
		at(h, "2026-10-07T10:00:00.000Z");
		expect(h.app.effectiveSchedule(task(h, t.id))).toEqual({ kind: "date", date: "2026-10-07" });
		expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
	});

	it("#264: the schedule reader follows the day and the display zone without a write", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-01");
		const due = () => h.app.effectiveSchedule(task(h, t.id));
		expect(due()).toEqual({ kind: "date", date: "2026-10-05" });
		at(h, AFTER_MIDNIGHT);
		expect(due()).toEqual({ kind: "date", date: "2026-10-06" });
		expect(h.app.queryContext().schedule!(task(h, t.id))).toEqual({ kind: "date", date: "2026-10-06" });
		let zone = "Europe/Berlin";
		const settings = { zone: () => zone, noteFolder: () => "Task notes", upcomingDays: () => 14, weekStart: () => "MO" as WeekStart, eveningTime: () => "20:00" };
		const app = new CheckpointApp(h.store, h.clock, sequentialIds("z"), settings, new FakeNotes());
		expect(app.effectiveSchedule(task(h, t.id))).toEqual({ kind: "date", date: "2026-10-06" });
		zone = "America/New_York";
		expect(app.effectiveSchedule(task(h, t.id))).toEqual({ kind: "date", date: "2026-10-05" });
	});

	it("#264: a move to another date drops the marks of reopened days it no longer gives", async () => {
		const h = await setup("2026-10-04T10:00:00.000Z");
		const t = await repeatingTask(h, rule(), "2026-10-01");
		await h.app.recurrence.complete(t.id);
		at(h, NOW);
		await h.app.recurrence.complete(t.id);
		await h.app.recurrence.reopen(t.id, "2026-10-04");
		await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-08" } });
		expect(task(h, t.id).recurrence).not.toHaveProperty("reopened");
		expect(current(h, t.id)).toBe("2026-10-08");
	});

	describe("a new time on the current date", () => {
		const at9 = (date: string, tz = "Europe/Berlin"): DateSpec => ({ kind: "datetime", local: `${date}T09:00`, tz });
		const reschedule = async (h: AppHarness, id: string, scheduled: DateSpec) => (await h.app.tasks.update(id, { scheduled })).reanchored;
		const times = (h: AppHarness, id: string) => task(h, id).recurrence!.versions.map((v) => [v.effectiveFrom, v.rule.time]);

		it("#264: keeps the start and the end, so missed dates give no time back; earlier dates keep their old time", async () => {
			const h = await setup("2026-10-03T08:00:00.000Z");
			const t = await repeatingTask(h, rule(), "2026-10-01", { kind: "count", count: 3 });
			// The notice names the date the new time applies to.
			expect(await reschedule(h, t.id, at9("2026-10-03"))).toEqual({ date: "2026-10-03", endCleared: false });
			expect(task(h, t.id).recurrence).toMatchObject({ anchor: "2026-10-01", end: { kind: "count", count: 3 } });
			expect(task(h, t.id).recurrence).not.toHaveProperty("anchoredAt");
			expect(times(h, t.id)).toEqual([["2026-10-01", null], ["2026-10-03", "09:00"]]);
			expect(h.app.effectiveSchedule(task(h, t.id))).toEqual(at9("2026-10-03"));
			expect((await h.app.recurrence.complete(t.id)).seriesEnded).toBe(true);
		});

		// Daily from Monday Oct 5 in the zone of its time, with the first date done; on Tuesday Oct 6 the next one gets a new
		// time on the day it shows. Dates are days in the rule's zone and records, notes and moves are kept under them: where
		// the day shown has another number, the repeat goes on in its own zone at that moment's time. Where it has the same
		// one, the time and the zone are those entered. Nothing is kept under another date.
		it.each<[string, string, string, string, string, DateSpec, DateSpec]>([
			["shown the day before its own", "01:00", "Europe/Berlin", "America/New_York", "2026-10-07", { kind: "datetime", local: "2026-10-06T20:00", tz: "America/New_York" }, { kind: "datetime", local: "2026-10-07T02:00", tz: "Europe/Berlin" }],
			["shown the day after its own", "23:00", "America/New_York", "Europe/Berlin", "2026-10-06", { kind: "datetime", local: "2026-10-07T03:00", tz: "Europe/Berlin" }, { kind: "datetime", local: "2026-10-06T21:00", tz: "America/New_York" }],
			// 10:00 in New York shows at 16:00 of the same day in Berlin.
			["shown on the day with the number of its own", "10:00", "America/New_York", "Europe/Berlin", "2026-10-06", { kind: "datetime", local: "2026-10-06T17:00", tz: "Europe/Berlin" }, { kind: "datetime", local: "2026-10-06T17:00", tz: "Europe/Berlin" }],
			["in the display zone", "19:00", "Europe/Berlin", "Europe/Berlin", "2026-10-06", { kind: "datetime", local: "2026-10-06T20:00", tz: "Europe/Berlin" }, { kind: "datetime", local: "2026-10-06T20:00", tz: "Europe/Berlin" }],
		])("#349: a new time on the day a date shows, %s, changes only the time", async (_name, time, tz, zone, date, to, kept) => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			h.app.settings.zone = () => tz;
			const { id } = (await h.app.tasks.create({ title: "Pills", scheduled: { kind: "datetime", local: `2026-10-05T${time}`, tz }, repeat: { rule: rule() } })).task;
			await h.app.recurrence.complete(id);
			h.app.settings.zone = () => zone;
			h.clock.set("2026-10-06T15:00:00.000Z");
			expect([h.app.queryContext().today, current(h, id)]).toEqual(["2026-10-06", date]);
			await storeOverride(h, noted(date, "Notes/Pills.md", id));
			const stored = () => JSON.stringify([h.app.store.state.occurrenceRecords, h.app.store.state.occurrenceOverrides].map((m) => [...m].sort()));
			const before = stored();
			expect(h.app.recurrence.moveChoices(id, date, to).later).toBeNull();
			await h.app.tasks.update(id, { scheduled: to, occurrence: { date, scope: "later" } });
			expect(task(h, id).recurrence?.anchor).toBe("2026-10-05");
			expect(task(h, id).recurrence).not.toHaveProperty("anchoredAt");
			expect(ruleAt(task(h, id).recurrence!, date)).toMatchObject({ freq: "daily", tz: kept.kind === "datetime" ? kept.tz : null });
			expect([current(h, id), h.app.effectiveSchedule(task(h, id))]).toEqual([date, kept]);
			expect(stored()).toBe(before);
			// The same moment again is no change.
			const mark = h.app.store.undoMark();
			await h.app.tasks.update(id, { scheduled: to, occurrence: { date, scope: "later" } });
			expect(h.app.store.undoMark()).toBe(mark);
		});

		// Every day at 10:00 in New York shows at 16:00 of the same day in Berlin. Berlin sets its clocks back on Oct 25, New
		// York on Nov 1: a time kept in New York's zone would show an hour earlier in between. The mirror is every day at 16:00
		// in Berlin, which shows at 10:00 in New York.
		it.each<[string, string, string, string, string]>([
			["New York seen in Berlin", "10:00", "America/New_York", "Europe/Berlin", "17:00"],
			["Berlin seen in New York", "16:00", "Europe/Berlin", "America/New_York", "11:00"],
			["the zone of the app", "16:00", "Europe/Berlin", "Europe/Berlin", "17:00"],
		])("#349: a new time for every later date shows as entered on all of them, over a clock change: %s", async (_name, time, tz, zone, entered) => {
			const h = await setup("2026-10-19T10:00:00.000Z");
			h.app.settings.zone = () => zone;
			const { id } = (await h.app.tasks.create({ title: "Pills", scheduled: timedIn(`2026-10-19T${time}`, tz), repeat: { rule: rule() } })).task;
			await h.app.recurrence.complete(id);
			at(h, "2026-10-20T08:00:00.000Z");
			const before = JSON.stringify([...h.app.store.state.tasks]);
			await h.app.tasks.update(id, { scheduled: timedIn(`2026-10-20T${entered}`, zone), occurrence: { date: "2026-10-20", scope: "later" } });
			const dates = projectOccurrences(task(h, id), records(h, id), "2026-10-20", "2026-11-05", h.app.queryContext());
			expect(dates.map((o) => dateSpecDisplayLocal(o.spec, zone))).toEqual(dateRange("2026-10-20", "2026-11-05").map((d) => `${d}T${entered}`));
			// The date done before keeps its record and its time.
			expect(records(h, id)).toMatchObject([{ occurrenceDate: "2026-10-19", due: timedIn(`2026-10-19T${time}`, tz) }]);
			await h.app.store.undo();
			expect(JSON.stringify([...h.app.store.state.tasks])).toBe(before);
		});

		// Weekly on Monday 23:00 in New York from Sep 28, which Berlin shows on Tuesday 05:00; the date of Oct 5 is done on
		// Tuesday Oct 6. The date of Oct 19 is moved alone and has a note. Then the current date, Oct 12, gets a new time with
		// every later one, and later that day only the end of the repeat is changed. The new time starts on the date the
		// repeat shows today, the date a change of the repeat starts on too: the second edit changes the end and nothing else.
		it("#349: a new time for every later date and then a new end keep a date that was moved alone, with its note", async () => {
			const h = await setup("2026-09-27T10:00:00.000Z");
			const { id } = (await h.app.tasks.create({ title: "Gym", scheduled: timedIn("2026-09-28T23:00", "America/New_York"), repeat: { rule: rule({ freq: "weekly" }) } })).task;
			at(h, "2026-10-06T08:00:00.000Z");
			await h.app.recurrence.complete(id);
			expect([h.app.queryContext().today, current(h, id)]).toEqual(["2026-10-06", "2026-10-12"]);
			const moved = timedIn("2026-10-22T05:00", "Europe/Berlin");
			await h.app.tasks.update(id, { scheduled: moved, occurrence: { date: "2026-10-19", scope: "only" } });
			await h.app.tasks.linkNote(id, "Notes/Gym.md", "2026-10-19");
			const own = () => [...h.app.store.state.occurrenceOverrides.values()].map((o) => [o.occurrenceDate, o.movedTo, o.note?.path]);
			expect(own()).toEqual([["2026-10-19", moved, "Notes/Gym.md"]]);
			const stored = () => JSON.stringify([h.app.store.state.tasks, h.app.store.state.occurrenceRecords, h.app.store.state.occurrenceOverrides].map((m) => [...m].sort()));
			const versions = () => task(h, id).recurrence!.versions.map((v) => [v.effectiveFrom, v.rule.weekdays, v.rule.time, v.rule.tz]);
			const before = stored();

			// 04:00 on Tuesday Oct 13 in Berlin is 22:00 on Monday Oct 12 in New York.
			await h.app.tasks.update(id, { scheduled: timedIn("2026-10-13T04:00", "Europe/Berlin"), occurrence: { date: "2026-10-12", scope: "later" } });
			const timed = [
				["2026-09-28", null, "23:00", "America/New_York"],
				["2026-10-05", null, "22:00", "America/New_York"],
			];
			expect(versions()).toEqual(timed);
			expect(own()).toEqual([["2026-10-19", moved, "Notes/Gym.md"]]);
			const afterTime = stored();

			// The repeat picker hands back the rule it shows, with the new end.
			const { recurrence } = task(h, id);
			const { weekStart: _kept, ...shown } = explicitRule(ruleAt(recurrence!, current(h, id)!), recurrence!.anchor);
			const edit = await h.app.recurrence.setRepeat(id, shown, undefined, { kind: "count", count: 9 });
			expect(edit.wrote).toBe(true);
			expect(task(h, id).recurrence?.end).toEqual({ kind: "count", count: 9 });
			expect(versions()).toEqual(timed);
			expect(own()).toEqual([["2026-10-19", moved, "Notes/Gym.md"]]);
			expect(projectOccurrences(task(h, id), records(h, id), "2026-10-12", "2026-10-26", h.app.queryContext()).map((o) => [o.date, o.spec])).toEqual([
				["2026-10-12", timedIn("2026-10-12T22:00", "America/New_York")],
				["2026-10-19", moved],
				["2026-10-26", timedIn("2026-10-26T22:00", "America/New_York")],
			]);

			await h.app.store.undo();
			expect(stored()).toBe(afterTime);
			await h.app.store.undo();
			expect(stored()).toBe(before);
		});

		// Daily from Sunday Oct 4, never completed; on Tuesday Oct 6 the date that shows today gets a new time with every
		// later one. It starts on the first date the new time shows today. A date that shows yesterday keeps its time, and
		// an edit of the end alone, with the rule of the current date, leaves the new time where it is.
		it.each<[string, string, string, string, string, DateSpec, [string, string][]]>([
			// 01:00 in Berlin shows at 19:00 of the day before in New York: the missed date of Oct 6 shows on Monday.
			["shown the day before its own", "01:00", "Europe/Berlin", "America/New_York", "2026-10-07", timedIn("2026-10-06T20:00", "America/New_York"), [["2026-10-04", "01:00"], ["2026-10-07", "02:00"]]],
			// 23:00 in New York shows at 05:00 of the day after in Berlin: the date of Oct 5 shows today.
			["shown the day after its own", "23:00", "America/New_York", "Europe/Berlin", "2026-10-05", timedIn("2026-10-06T04:00", "Europe/Berlin"), [["2026-10-04", "23:00"], ["2026-10-05", "22:00"]]],
			["in the display zone", "19:00", "Europe/Berlin", "Europe/Berlin", "2026-10-06", timedIn("2026-10-06T20:00", "Europe/Berlin"), [["2026-10-04", "19:00"], ["2026-10-06", "20:00"]]],
		])("#349: a new time starts on the first date it shows today, for a time %s", async (_name, time, tz, zone, date, to, versions) => {
			const h = await setup("2026-10-03T10:00:00.000Z");
			h.app.settings.zone = () => tz;
			const { id } = (await h.app.tasks.create({ title: "Pills", scheduled: timedIn(`2026-10-04T${time}`, tz), repeat: { rule: rule() } })).task;
			h.app.settings.zone = () => zone;
			at(h, "2026-10-06T15:00:00.000Z");
			expect([h.app.queryContext().today, current(h, id)]).toEqual(["2026-10-06", date]);
			await h.app.tasks.update(id, { scheduled: to, occurrence: { date, scope: "later" } });
			expect(times(h, id)).toEqual(versions);
			// The current date is where it was put, and the date before the first one at the new time shows before today.
			expect([current(h, id), dateSpecDisplayLocal(h.app.effectiveSchedule(task(h, id))!, zone)]).toEqual([date, to.kind === "datetime" ? to.local : null]);
			const shows = (d: string) => dateSpecDate(occurrenceSpec(task(h, id), d, h.app.queryContext(), records(h, id)), zone);
			expect([shows(versions[1]![0]), shows(addDays(versions[1]![0], -1)) < "2026-10-06"]).toEqual(["2026-10-06", true]);
			const rec = task(h, id).recurrence!;
			await h.app.recurrence.setRepeat(id, explicitRule(ruleAt(rec, date), rec.anchor), undefined, { kind: "count", count: 30 });
			expect([times(h, id), task(h, id).recurrence!.end]).toEqual([versions, { kind: "count", count: 30 }]);
		});

		// 12:00 in New York shows at 18:00 in Berlin. Moved to 02:00 of the day after there, which is still Oct 6 in New
		// York, the repeat starts again on that day as for any other day: the date goes where it was put, and no date
		// before it comes back.
		it("#349: a date moved to another day than it shows, with every later one, starts the repeat again there", async () => {
			const h = await setup("2026-10-03T10:00:00.000Z");
			h.app.settings.zone = () => "America/New_York";
			const { id } = (await h.app.tasks.create({ title: "Pills", scheduled: timedIn("2026-10-04T12:00", "America/New_York"), repeat: { rule: rule() } })).task;
			h.app.settings.zone = () => "Europe/Berlin";
			at(h, "2026-10-06T15:00:00.000Z");
			const to = timedIn("2026-10-07T02:00", "Europe/Berlin");
			await h.app.tasks.update(id, { scheduled: to, occurrence: { date: "2026-10-06", scope: "later" } });
			expect([task(h, id).recurrence!.anchor, times(h, id), h.app.effectiveSchedule(task(h, id))]).toEqual(["2026-10-07", [["2026-10-07", "02:00"]], to]);
		});

		// Daily 01:00 in Berlin from Oct 5 shows at 19:00 of the day before in New York. The date of Oct 7 shows on Tuesday
		// Oct 6; 17:30 that day is 23:30 on Oct 6 in Berlin, the day of the date before it. The repeat cannot keep its date
		// there, and cannot start again on a day that is done or missed. Without a time that Tuesday is Oct 6 too.
		const at1730 = timedIn("2026-10-06T17:30", "America/New_York");
		const allDay: DateSpec = { kind: "date", date: "2026-10-06" };
		it.each<[string, string, boolean, DateSpec, string]>([
			["a new time that", "done", true, at1730, "In Berlin time this is on Oct 6, which is already completed or skipped."],
			["a new time that", "missed", false, at1730, "In Berlin time this is on Oct 6, and it has to stay after the date before it."],
			["a day without a time that", "done", true, allDay, "In Berlin time the date before it is on Oct 6, which is already completed or skipped."],
			["a day without a time that", "missed", false, allDay, "In Berlin time the date before it is on Oct 6, and it has to stay after that."],
		])("#349: %s the zone of the repeat has on the day of the %s date before it is refused with that reason, and can go to this date alone", async (_what, _name, isDone, to, reason) => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			h.app.settings.zone = () => "Europe/Berlin";
			const { id } = (await h.app.tasks.create({ title: "Pills", scheduled: timedIn("2026-10-05T01:00", "Europe/Berlin"), repeat: { rule: rule() } })).task;
			await h.app.recurrence.complete(id);
			h.app.settings.zone = () => "America/New_York";
			if (isDone) {
				at(h, "2026-10-05T20:00:00.000Z");
				await h.app.recurrence.complete(id);
			}
			at(h, "2026-10-06T15:00:00.000Z");
			expect([h.app.queryContext().today, current(h, id)]).toEqual(["2026-10-06", "2026-10-07"]);
			expect(h.app.recurrence.moveChoices(id, "2026-10-07", to)).toMatchObject({ only: null, later: reason });
			const { state } = h.app.store;
			await expectDomainError(h.app.tasks.update(id, { scheduled: to, occurrence: { date: "2026-10-07", scope: "later" } }), "InvalidValue", reason);
			expect(h.app.store.state).toBe(state);
			await h.app.tasks.update(id, { scheduled: to, occurrence: { date: "2026-10-07", scope: "only" } });
			expect([current(h, id), h.app.effectiveSchedule(task(h, id))]).toEqual(["2026-10-07", to]);
			expect(task(h, id).recurrence).toEqual(state.tasks.get(id)!.recurrence);
		});

		it("#264: a second change of the time replaces the first, and the old time again removes it", async () => {
			const h = await setup("2026-10-03T08:00:00.000Z");
			const t = await repeatingTask(h, rule(), "2026-10-01");
			const before = task(h, t.id).recurrence;
			await reschedule(h, t.id, at9("2026-10-03"));
			await reschedule(h, t.id, { kind: "datetime", local: "2026-10-03T18:00", tz: "Europe/Berlin" });
			expect(times(h, t.id)).toEqual([["2026-10-01", null], ["2026-10-03", "18:00"]]);
			await reschedule(h, t.id, { kind: "date", date: "2026-10-03" });
			expect(task(h, t.id).recurrence).toEqual(before);
		});

		it("#264: the weekday or day of the month the start gives stays (the 31st is not moved to the 28th)", async () => {
			const h = await setup("2026-02-28T08:00:00.000Z");
			const t = await repeatingTask(h, rule({ freq: "monthly" }), "2026-01-31");
			await reschedule(h, t.id, at9("2026-02-28"));
			await h.app.recurrence.complete(t.id);
			expect(current(h, t.id)).toBe("2026-03-31");
		});

		it("#264: an end date stays, and its last date keeps the new time", async () => {
			const h = await setup("2026-10-20T08:00:00.000Z");
			const t = await repeatingTask(h, rule(), "2026-10-01", { kind: "date", date: "2026-10-03" });
			expect(await reschedule(h, t.id, at9("2026-10-03"))).toEqual({ date: "2026-10-03", endCleared: false });
			expect(task(h, t.id).recurrence!.end).toEqual({ kind: "date", date: "2026-10-03" });
		});

		it("#264: a later rule change stays and takes the new time too", async () => {
			const h = await setup("2026-10-06T08:00:00.000Z");
			const t = await repeatingTask(h, rule({ freq: "weekly", weekdays: ["FR"] }), "2026-10-02");
			await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["TH"] }));
			expect(current(h, t.id)).toBe("2026-10-02");
			await reschedule(h, t.id, at9("2026-10-02"));
			expect(times(h, t.id)).toEqual([["2026-10-02", "09:00"], ["2026-10-06", "09:00"]]);
			expect(current(h, t.id)).toBe("2026-10-02");
			h.clock.set("2026-10-08T08:00:00.000Z");
			expect(h.app.effectiveSchedule(task(h, t.id))).toEqual(at9("2026-10-08"));
		});

		it.each([
			["tomorrow, with today done", rule(), "2026-10-04", "2026-10-06"],
			["in four days, before its first date", rule({ freq: "weekly", weekdays: ["FR"] }), "2026-10-09", "2026-10-09"],
			["in four days, with last week's done", rule({ freq: "weekly", weekdays: ["FR"] }), "2026-10-02", "2026-10-09"],
		])("#264: on a date that is still to come (%s), the new time is the repeat's time at once and a later end edit keeps it", async (_name, r, anchor, due) => {
			const h = await setup();
			const t = await repeatingTask(h, r, anchor);
			if (due !== anchor) await h.app.recurrence.complete(t.id);
			expect(current(h, t.id)).toBe(due);
			await reschedule(h, t.id, at9(due));
			// What the repeat picker and the repeat icon read, and what the picker hands back with a new end.
			const inForce = ruleAt(task(h, t.id).recurrence!, "2026-10-05");
			expect(inForce.time).toBe("09:00");
			const { weekStart: _none, ...shown } = inForce;
			await h.app.recurrence.setRepeat(t.id, shown, undefined, { kind: "count", count: 10 });
			expect(h.app.effectiveSchedule(task(h, t.id))).toEqual(at9(due));
		});

		it("#264: a zone that shows the date a day earlier keeps the start; the date that now shows today is current", async () => {
			const h = await setup("2026-10-03T08:00:00.000Z");
			const t = await repeatingTask(h, rule(), "2026-10-01");
			// 01:00 in Tokyo is 18:00 the day before in Berlin, so Oct 4 shows on Oct 3.
			const early: DateSpec = { kind: "datetime", local: "2026-10-03T01:00", tz: "Asia/Tokyo" };
			expect(await reschedule(h, t.id, early)).toEqual({ date: "2026-10-03", endCleared: false });
			expect(task(h, t.id).recurrence!.anchor).toBe("2026-10-01");
		});

		it("#264: another date, or a rule that counts from completion, moves the series as before", async () => {
			const h = await setup("2026-10-03T08:00:00.000Z");
			const fixed = await repeatingTask(h, rule(), "2026-10-01");
			await reschedule(h, fixed.id, at9("2026-10-04"));
			expect(task(h, fixed.id).recurrence).toMatchObject({ anchor: "2026-10-04", anchoredAt: h.clock.now().toISOString() });
			const after = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-01");
			await reschedule(h, after.id, at9("2026-10-01"));
			expect(task(h, after.id).recurrence).toMatchObject({ anchor: "2026-10-01", anchoredAt: h.clock.now().toISOString() });
		});
	});

	describe("dates resolved ahead of time", () => {
		/** Daily from Oct 4, 3 times: all three done on Oct 5 (Oct 6 a day early), then `date` reopened. */
		const reopenedOf3 = async (date: string) => {
			const h = await setup();
			const t = await repeatingTask(h, rule(), "2026-10-04", { kind: "count", count: 3 });
			await h.app.recurrence.complete(t.id, "2026-10-04");
			await h.app.recurrence.complete(t.id);
			await h.app.recurrence.complete(t.id);
			expect(task(h, t.id).status).toBe("completed");
			await h.app.recurrence.reopen(t.id, date);
			expect(current(h, t.id)).toBe(date);
			return { h, t };
		};

		it.each(["2026-10-04", "2026-10-05"])("#264: %s reopened stays current when a date already done arrives, and the sweep does not end the series", async (date) => {
			const { h, t } = await reopenedOf3(date);
			at(h, "2026-10-06T10:00:00.000Z");
			expect(current(h, t.id)).toBe(date);
			expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
			expect((await h.app.recurrence.complete(t.id)).seriesEnded).toBe(true);
			expect(records(h, t.id).map((r) => r.occurrenceDate)).toEqual(["2026-10-04", "2026-10-05", "2026-10-06"]);
		});

		it("#264: a ticked date is recorded before the series ends, never dropped", async () => {
			const { h, t } = await reopenedOf3("2026-10-04");
			// A file reopened without the mark: no date is left to do, but the row still shows Oct 4.
			await h.app.store.run("Test setup", (tx) => {
				const { reopened: _dropped, ...rec } = task(h, t.id).recurrence!;
				tx.put("tasks", { ...task(h, t.id), recurrence: rec });
			});
			at(h, "2026-10-06T10:00:00.000Z");
			expect(current(h, t.id)).toBeNull();
			expect(await h.app.recurrence.complete(t.id, "2026-10-04")).toMatchObject({ date: "2026-10-04", seriesEnded: true });
			expect(records(h, t.id)).toHaveLength(3);
		});

		it("#264: a ticked date that cannot be recorded is refused, and does not end the series", async () => {
			const h = await setup();
			const t = await repeatingTask(h, rule(), "2026-10-04", { kind: "count", count: 1 });
			await h.app.store.run("Test setup", (tx) =>
				tx.put("occurrenceRecords", { taskId: t.id, occurrenceDate: "2026-10-05", status: "done", resolvedAt: NOW, auto: false, completedOn: "2026-10-05" }),
			);
			expect(await expectDomainError(h.app.recurrence.complete(t.id, "2026-10-05"), "InvalidValue")).toBe("That date is already completed or skipped.");
			expect(await expectDomainError(h.app.recurrence.skip(t.id, "2026-10-04"), "InvalidValue")).toBe("This task is not due on that date.");
			expect(task(h, t.id).status).toBe("open");
			expect((await h.app.recurrence.complete(t.id)).seriesEnded).toBe(true);
		});

		it("#264: a date done before the series moved away from it does not make the new date missed", async () => {
			const h = await setup("2026-10-06T10:00:00.000Z");
			const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-10-09");
			await h.app.recurrence.complete(t.id);
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-07" } });
			for (const day of ["07", "09", "13"]) {
				at(h, `2026-10-${day}T10:00:00.000Z`);
				expect(current(h, t.id), day).toBe("2026-10-07");
			}
			at(h, "2026-10-14T10:00:00.000Z");
			expect(current(h, t.id)).toBe("2026-10-14");
		});
	});

	describe("a date that counts from completion", () => {
		const every3 = rule({ interval: 3, afterCompletion: true });
		const every10 = rule({ interval: 10, afterCompletion: true });

		it("#264: never done: a new interval keeps it due, however long it waits", async () => {
			const h = await setup("2026-10-06T10:00:00.000Z");
			const t = await repeatingTask(h, every3, "2026-10-01");
			await h.app.recurrence.setRepeat(t.id, every10);
			for (const day of ["06", "11", "30"]) {
				at(h, `2026-10-${day}T10:00:00.000Z`);
				expect(current(h, t.id), day).toBe("2026-10-01");
			}
		});

		it("#264: overdue after one was done: a new interval keeps it due, and the next one counts by it", async () => {
			const h = await setup("2026-10-01T10:00:00.000Z");
			const t = await repeatingTask(h, every3, "2026-10-01");
			await h.app.recurrence.complete(t.id);
			at(h, "2026-10-06T10:00:00.000Z");
			await h.app.recurrence.setRepeat(t.id, every10);
			at(h, "2026-10-11T10:00:00.000Z");
			expect(current(h, t.id)).toBe("2026-10-04");
			await h.app.recurrence.complete(t.id);
			expect(current(h, t.id)).toBe("2026-10-21");
		});

		// A date is a day in the zone of the task's time, and so is the day the next one counts from: the same moment gives
		// the same next date whatever zone the app shows.
		it.each<[string, DateSpec, string, string, string, DateSpec]>([
			// Tuesday 04:00 in Berlin is Monday 22:00 in New York.
			["a time shown the day after its own", timedIn("2026-10-05T23:00", "America/New_York"), "Europe/Berlin", "2026-10-06T02:00:00.000Z", "2026-10-05", timedIn("2026-10-07T23:00", "America/New_York")],
			// Monday 19:30 in New York is Tuesday 01:30 in Berlin.
			["a time shown the day before its own", timedIn("2026-10-06T01:00", "Europe/Berlin"), "America/New_York", "2026-10-05T23:30:00.000Z", "2026-10-06", timedIn("2026-10-08T01:00", "Europe/Berlin")],
			["a time in the display zone", timedIn("2026-10-05T23:00", "Europe/Berlin"), "Europe/Berlin", "2026-10-05T20:00:00.000Z", "2026-10-05", timedIn("2026-10-07T23:00", "Europe/Berlin")],
			// A day without a time has no zone of its own: it counts from today as the app shows it (Oct 6, 01:00 on Kiritimati).
			["no time", { kind: "date", date: "2026-10-05" }, "Pacific/Kiritimati", "2026-10-05T11:00:00.000Z", "2026-10-06", { kind: "date", date: "2026-10-08" }],
		])("#349: the next date counts from the completion day in the zone of the task's time, for %s", async (_name, first, zone, now, completedOn, next) => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			h.app.settings.zone = () => zone;
			const { id } = (await h.app.tasks.create({ title: "Water", scheduled: first, repeat: { rule: rule({ interval: 2, afterCompletion: true }) } })).task;
			at(h, now);
			await h.app.recurrence.complete(id);
			expect(records(h, id)).toMatchObject([{ occurrenceDate: (first.kind === "date" ? first.date : first.local).slice(0, 10), completedOn, resolvedAt: now }]);
			expect(h.app.effectiveSchedule(task(h, id))).toEqual(next);
		});

		// A repeat on fixed days is changed to count from completion after a date was done. The next date is that of a repeat
		// which counted from completion all along; the record of the date done is written in the same step as the change.
		it.each<[string, DateSpec, string, string, string, DateSpec]>([
			// Tuesday 04:00 in Berlin is Monday 22:00 in New York: three days after Monday.
			["a time shown the day after its own", timedIn("2026-10-05T22:00", "America/New_York"), "Europe/Berlin", "2026-10-06T02:00:00.000Z", "2026-10-05", timedIn("2026-10-08T22:00", "America/New_York")],
			// Monday 19:30 in New York is Tuesday 01:30 in Berlin: three days after Tuesday.
			["a time shown the day before its own", timedIn("2026-10-06T01:00", "Europe/Berlin"), "America/New_York", "2026-10-05T23:30:00.000Z", "2026-10-06", timedIn("2026-10-09T01:00", "Europe/Berlin")],
			["a time shown the day after its own, on the same day in both zones", timedIn("2026-10-05T22:00", "America/New_York"), "Europe/Berlin", "2026-10-06T10:00:00.000Z", "2026-10-06", timedIn("2026-10-09T22:00", "America/New_York")],
			["a time in the display zone", timedIn("2026-10-05T22:00", "Europe/Berlin"), "Europe/Berlin", "2026-10-05T20:30:00.000Z", "2026-10-05", timedIn("2026-10-08T22:00", "Europe/Berlin")],
			["no time", { kind: "date", date: "2026-10-05" }, "Pacific/Kiritimati", "2026-10-05T11:00:00.000Z", "2026-10-06", { kind: "date", date: "2026-10-09" }],
		])("#349: changed to count from completion, the next date counts from the completion day in the zone of the task's time, for %s", async (_name, first, zone, now, completedOn, next) => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			h.app.settings.zone = () => zone;
			const timed = first.kind === "date" ? {} : { time: wallClockOf(first.local), tz: first.tz };
			const create = async (r: RepeatRule) => (await h.app.tasks.create({ title: "Water", scheduled: first, repeat: { rule: r } })).task.id;
			const [id, other, always] = [await create(rule({ freq: "weekly" })), await create(rule({ freq: "weekly" })), await create(every3)];
			at(h, now);
			for (const t of [id, other, always]) await h.app.recurrence.complete(t);
			const stored = () => JSON.stringify([h.app.store.state.tasks, h.app.store.state.occurrenceRecords].map((m) => [...m].sort()));
			const [before, others] = [stored(), records(h, other)];

			const preview = h.app.recurrence.datesAfterEdit(id, { ...every3, ...timed }, { kind: "never" }, 1);
			await h.app.recurrence.setRepeat(id, { ...every3, ...timed });
			for (const t of [id, always]) expect(h.app.effectiveSchedule(task(h, t))).toEqual(next);
			expect(preview).toEqual(h.app.recurrence.datesAfterEdit(always, { ...every3, ...timed }, { kind: "never" }, 1));
			// Nothing else of the record changes, and no other task does.
			expect(records(h, id)).toEqual([{ ...records(h, always)[0]!, taskId: id }]);
			expect(records(h, id)).toMatchObject([{ completedOn, resolvedAt: now }]);
			expect(records(h, other)).toEqual(others);

			await h.app.store.undo();
			expect(stored()).toBe(before);
		});

		// Daily at 22:00 in New York, seen in Berlin; the first two dates are missed when the task is changed to count from
		// completion. A missed one completed afterwards is what the next date counts from, like any date done then.
		it.each<[string, DateSpec, string, string, string]>([
			["another zone", timedIn("2026-10-05T22:00", "America/New_York"), "2026-10-05", "2026-10-07", "2026-10-11T04:00"],
			["the display zone", timedIn("2026-10-06T04:00", "Europe/Berlin"), "2026-10-06", "2026-10-08", "2026-10-11T04:00"],
		])("#349: a missed date completed after the change counts from the completion day in the zone of the task's time, for %s", async (_name, first, missed, completedOn, next) => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			const { id } = (await h.app.tasks.create({ title: "Water", scheduled: first, repeat: { rule: rule() } })).task;
			at(h, "2026-10-07T10:00:00.000Z");
			const timed = first.kind === "date" ? {} : { time: wallClockOf(first.local), tz: first.tz };
			await h.app.recurrence.setRepeat(id, { ...every3, ...timed });
			// Thursday 04:30 in Berlin is Wednesday 22:30 in New York.
			at(h, "2026-10-08T02:30:00.000Z");
			await h.app.recurrence.complete(id, missed);
			expect(records(h, id)).toMatchObject([{ occurrenceDate: missed, completedOn }]);
			expect(dateSpecDisplayLocal(h.app.effectiveSchedule(task(h, id))!, "Europe/Berlin")).toBe(next);
		});

		it("#349: an edit of a repeat that already counts from completion keeps the day its record stores, so no date moves", async () => {
			// Done on Tuesday 04:00 in Berlin with 0.7.0, which stored that Tuesday; it was Monday in New York.
			const h = await setup("2026-10-04T10:00:00.000Z");
			const r = rule({ interval: 3, afterCompletion: true, time: "22:00", tz: "America/New_York" });
			const { id } = (await h.app.tasks.create({ title: "Water", scheduled: timedIn("2026-10-05T22:00", "America/New_York"), repeat: { rule: rule({ interval: 3, afterCompletion: true }) } })).task;
			at(h, "2026-10-06T02:00:00.000Z");
			await h.app.recurrence.complete(id);
			await h.app.store.run("Test setup", (tx) => tx.put("occurrenceRecords", { ...records(h, id)[0]!, completedOn: "2026-10-06" }));
			expect(current(h, id)).toBe("2026-10-09");
			await h.app.recurrence.setRepeat(id, r, undefined, { kind: "count", count: 9 });
			expect([current(h, id), records(h, id)[0]!.completedOn]).toEqual(["2026-10-09", "2026-10-06"]);
			await h.app.recurrence.setRepeat(id, { ...r, interval: 4 });
			expect([current(h, id), records(h, id)[0]!.completedOn]).toEqual(["2026-10-10", "2026-10-06"]);
		});

		// Only a repeat that counts from completion counts from the stored day. For every other one it is the day the app
		// shows, as up to 0.7.0, which the day a date was reopened on is compared with.
		it.each<[string, DateSpec, string, string, string]>([
			// Tuesday 02:00 in Berlin is Monday 20:00 in New York.
			["a time shown the day after its own", timedIn("2026-10-05T23:00", "America/New_York"), "Europe/Berlin", "2026-10-06T00:00:00.000Z", "2026-10-06"],
			// Monday 19:30 in New York is Tuesday 01:30 in Berlin.
			["a time shown the day before its own", timedIn("2026-10-06T01:00", "Europe/Berlin"), "America/New_York", "2026-10-05T23:30:00.000Z", "2026-10-05"],
			["a time in the display zone", timedIn("2026-10-05T23:00", "Europe/Berlin"), "Europe/Berlin", "2026-10-05T20:00:00.000Z", "2026-10-05"],
			["no time", { kind: "date", date: "2026-10-05" }, "Pacific/Kiritimati", "2026-10-05T11:00:00.000Z", "2026-10-06"],
		])("#349: a date of a repeat on fixed days stores the day the app shows when it is completed, for %s", async (_name, first, zone, now, completedOn) => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			h.app.settings.zone = () => zone;
			const { id } = (await h.app.tasks.create({ title: "Water", scheduled: first, repeat: { rule: rule() } })).task;
			at(h, now);
			await h.app.recurrence.complete(id);
			expect(records(h, id)).toMatchObject([{ completedOn, resolvedAt: now }]);
		});

		// Daily at 23:00 in New York, which Berlin shows at 05:00 of the day after. On Monday Oct 5 the date of that day is
		// done, and the missed one of Oct 3 is done and reopened, so it is current again. On Tuesday at 02:00 the date that
		// arrives that day is done: a later date resolved after the reopening, though in New York that moment is still Monday.
		it("#349: a reopened date of a repeat from another zone gives way to a later date completed on a later day here", async () => {
			const h = await setup("2026-09-30T10:00:00.000Z");
			h.app.settings.zone = () => "America/New_York";
			const { id } = (await h.app.tasks.create({ title: "Pills", scheduled: timedIn("2026-10-01T23:00", "America/New_York"), repeat: { rule: rule() } })).task;
			h.app.settings.zone = () => "Europe/Berlin";
			at(h, "2026-10-05T08:00:00.000Z");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.complete(id, "2026-10-03");
			await h.app.recurrence.reopen(id, "2026-10-03");
			expect([task(h, id).recurrence?.reopened, current(h, id)]).toEqual([[{ date: "2026-10-03", on: "2026-10-05" }], "2026-10-03"]);
			at(h, "2026-10-06T00:00:00.000Z");
			await h.app.recurrence.complete(id, "2026-10-05");
			expect(records(h, id)).toMatchObject([
				{ occurrenceDate: "2026-10-04", completedOn: "2026-10-05" },
				{ occurrenceDate: "2026-10-05", completedOn: "2026-10-06" },
			]);
			expect(current(h, id)).toBe("2026-10-06");
		});

		it.each<[string, string, Partial<RepeatRule>, string, boolean]>(
			(
				[
					["far east of UTC", "Pacific/Kiritimati", {}, "2026-10-06T10:00:00.000Z"],
					["far west of UTC", "Pacific/Pago_Pago", {}, "2026-10-06T10:00:00.000Z"],
					["a time shown the day after its own, in the hours the days differ", "Europe/Berlin", { time: "23:00", tz: "America/New_York" }, "2026-10-06T02:00:00.000Z"],
					["a time shown the day before its own, in the hours the days differ", "America/New_York", { time: "01:00", tz: "Europe/Berlin" }, "2026-10-05T23:30:00.000Z"],
				] as const
			).flatMap(([name, zone, timed, now]) => [[name, zone, timed, now, false] as [string, string, Partial<RepeatRule>, string, boolean], [`${name}, with a date reopened`, zone, timed, now, true] as [string, string, Partial<RepeatRule>, string, boolean]]),
		)("#349: \"If done today\" names the date a completion now gives, %s", async (_name, zone, timed, now, reopened) => {
			const h = await setup("2026-09-28T10:00:00.000Z");
			h.app.settings.zone = () => zone;
			// A day reopened while the task was daily keeps its mark when the task then counts from completion.
			const t = await repeatingTask(h, rule(timed), "2026-09-28");
			if (reopened) {
				at(h, "2026-10-02T10:00:00.000Z");
				await h.app.recurrence.complete(t.id);
				await h.app.recurrence.complete(t.id, "2026-09-30");
				await h.app.recurrence.reopen(t.id, "2026-09-30");
				expect(task(h, t.id).recurrence?.reopened).toHaveLength(1);
			}
			await h.app.recurrence.setRepeat(t.id, rule({ interval: 3, afterCompletion: true, ...timed }));
			at(h, now);
			const { recurrence } = task(h, t.id);
			const preview = h.app.recurrence.datesAfterEdit(t.id, ruleAt(recurrence!, current(h, t.id)!), recurrence!.end, 1);
			await h.app.recurrence.complete(t.id);
			const next = h.app.effectiveSchedule(task(h, t.id))!;
			expect(preview).toEqual({ dates: [dateSpecDate(next, zone)], last: null });
		});

		it("#264: changed to a fixed rule: it is missed when a fixed date arrives, and can still be completed", async () => {
			const h = await setup("2026-10-06T10:00:00.000Z");
			const t = await repeatingTask(h, every3, "2026-10-01");
			await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly", weekdays: ["FR"] }));
			expect(current(h, t.id)).toBe("2026-10-01");
			at(h, "2026-10-09T10:00:00.000Z");
			expect(current(h, t.id)).toBe("2026-10-09");
			await h.app.recurrence.complete(t.id, "2026-10-01");
			expect(current(h, t.id)).toBe("2026-10-09");
		});
	});

	describe("the subtasks of a missed date (the open and hourly sweep)", () => {
		async function withSubtask(h: AppHarness, anchor = "2026-10-04"): Promise<{ t: Task; sub: Task }> {
			const t = await repeatingTask(h, rule(), anchor);
			return { t, sub: (await h.app.tasks.create({ title: "Shoes", parentId: t.id })).task };
		}

		it("#264: a subtask checked for the missed date comes back unchecked, once, without Undo", async () => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			const { sub } = await withSubtask(h);
			const other = (await h.app.tasks.create({ title: "Towel", parentId: sub.parentId })).task;
			await h.app.tasks.complete(sub.id);
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			at(h, NOW);
			const seen = events(h);
			const untouched = task(h, other.id);
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(1);
			expect(task(h, sub.id)).toMatchObject({ status: "open", completedAt: null });
			expect(task(h, other.id)).toBe(untouched);
			expect(seen).toEqual([REOPEN_SUBTASKS_LABEL]);
			expect(h.app.store.undoLabel).not.toBe(REOPEN_SUBTASKS_LABEL);
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			expect(seen).toHaveLength(1);
		});

		it("#264: a subtask checked on the current day stays checked, also one checked right after midnight", async () => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			const { sub } = await withSubtask(h);
			at(h, "2026-10-04T22:01:00.000Z"); // 00:01 on Oct 5 in Berlin
			await h.app.tasks.complete(sub.id);
			at(h, NOW);
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			expect(task(h, sub.id).status).toBe("completed");
		});

		it("#264: a subtask checked early for the coming day, after today was done, stays checked when it arrives", async () => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			const { t, sub } = await withSubtask(h);
			await h.app.recurrence.complete(t.id);
			await h.app.tasks.complete(sub.id);
			for (const iso of ["2026-10-04T12:00:00.000Z", NOW]) {
				at(h, iso);
				expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			}
			expect(task(h, sub.id).status).toBe("completed");
			// That day passes too, untouched: now they belong to a missed date.
			at(h, "2026-10-06T10:00:00.000Z");
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(1);
		});

		it("#264: a plain parent, a stopped series and one that counts from completion are left alone", async () => {
			const h = await setup("2026-10-01T10:00:00.000Z");
			const plain = await plainTask(h);
			const stopped = await repeatingTask(h, rule(), "2026-10-01");
			const after = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-01");
			const subs: Task[] = [];
			for (const p of [plain, stopped, after]) {
				const sub = (await h.app.tasks.create({ title: "Sub", parentId: p.id })).task;
				await h.app.tasks.complete(sub.id);
				subs.push(sub);
			}
			await h.app.recurrence.stop(stopped.id);
			at(h, NOW);
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			expect(subs.map((x) => task(h, x.id).status)).toEqual(["completed", "completed", "completed"]);
		});

		it("#264: completing yesterday's date after midnight keeps a subtask already checked for today and unchecks yesterday's", async () => {
			const h = await setup();
			const { t, sub } = await withSubtask(h, "2026-10-05");
			const today = (await h.app.tasks.create({ title: "Towel", parentId: t.id })).task;
			await h.app.tasks.complete(sub.id);
			at(h, AFTER_MIDNIGHT);
			await h.app.tasks.complete(today.id);
			await h.app.recurrence.complete(t.id, "2026-10-05");
			expect(task(h, sub.id).status).toBe("open");
			expect(task(h, today.id).status).toBe("completed");
		});

		it("#264: a subtask checked for a reopened day is unchecked when the next day arrives, one checked for that day stays", async () => {
			const h = await setup();
			const { t, sub } = await withSubtask(h, "2026-10-04");
			await h.app.recurrence.complete(t.id, "2026-10-04");
			await h.app.recurrence.complete(t.id);
			await h.app.recurrence.reopen(t.id, "2026-10-04");
			await h.app.tasks.complete(sub.id);
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			at(h, "2026-10-06T10:00:00.000Z");
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(1);
			await h.app.tasks.complete(sub.id);
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			expect(task(h, sub.id).status).toBe("completed");
		});

		it("#264: a subtask checked early stays when an older day is reopened today", async () => {
			const h = await setup();
			const { t, sub } = await withSubtask(h, "2026-10-04");
			await h.app.recurrence.complete(t.id, "2026-10-04");
			await h.app.recurrence.complete(t.id);
			await h.app.tasks.complete(sub.id); // for Oct 6
			at(h, "2026-10-06T10:00:00.000Z");
			await h.app.recurrence.reopen(t.id, "2026-10-04");
			expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
			expect(task(h, sub.id).status).toBe("completed");
		});

		it("#264: completing a missed date once today is done keeps a subtask checked early for tomorrow", async () => {
			const h = await setup();
			const { t, sub } = await withSubtask(h, "2026-10-05");
			at(h, AFTER_MIDNIGHT);
			await h.app.recurrence.complete(t.id);
			await h.app.tasks.complete(sub.id);
			await h.app.recurrence.complete(t.id, "2026-10-05");
			expect(task(h, sub.id).status).toBe("completed");
			expect(current(h, t.id)).toBe("2026-10-07");
		});
	});
});

describe("the repeating branches of TaskService", () => {
	// The recurring branches of TaskService.

	const SETTINGS = { zone: () => "Europe/Berlin", noteFolder: () => "Task notes", upcomingDays: () => 14, weekStart: () => "MO" as WeekStart, eveningTime: () => "20:00" };

	async function daily(h: AppHarness, anchor = "2026-10-01"): Promise<Task> {
		return (await h.app.tasks.create({ title: "Stretch", scheduled: { kind: "date", date: anchor }, repeat: { rule: rule() } })).task;
	}

	describe("create with repeat (Quick Add, one write)", () => {
		it("the date becomes the anchor and scheduled is stored as null; one undo removes it", async () => {
			const h = await setup();
			const { task: t } = await h.app.tasks.create({
				title: "Gym",
				scheduled: { kind: "date", date: "2026-10-09" },
				repeat: { rule: rule({ freq: "weekly" }), end: { kind: "count", count: 10 } },
			});
			expect(t).toMatchObject({
				scheduled: null,
				recurrence: { anchor: "2026-10-09", versions: [{ effectiveFrom: "2026-10-09", rule: rule({ freq: "weekly" }) }], end: { kind: "count", count: 10 }, endedAt: null },
			});
			expect(h.app.store.undoLabel).toBe("Create task");
			await h.app.store.undo();
			expect(h.app.store.state.tasks.has(t.id)).toBe(false);
			expect(h.app.store.canUndo).toBe(false);
		});

		it("a timed date gives the rule its wall time and zone; without a date the anchor is today", async () => {
			const h = await setup();
			const timed = (await h.app.tasks.create({ title: "Run", scheduled: { kind: "datetime", local: "2026-10-06T06:45", tz: "Europe/Berlin" }, repeat: { rule: rule() } })).task;
			expect(timed.recurrence?.versions[0]?.rule).toMatchObject({ time: "06:45", tz: "Europe/Berlin" });
			expect(timed.recurrence?.anchor).toBe("2026-10-06");
			const undated = (await h.app.tasks.create({ title: "Read", repeat: { rule: rule() } })).task;
			expect(undated.recurrence).toMatchObject({ anchor: "2026-10-05", end: { kind: "never" } });
			const none = (await h.app.tasks.create({ title: "Plain", repeat: null })).task;
			expect(none.recurrence).toBeNull();
		});

		it("refuses a deadline, a parent or an invalid rule together with repeat", async () => {
			const h = await setup();
			await expectDomainError(h.app.tasks.create({ title: "x", deadline: { kind: "date", date: "2026-10-20" }, repeat: { rule: rule() } }), "InvalidValue", "A repeating task has no deadline.");
			const parent = (await h.app.tasks.create({ title: "Parent" })).task;
			await expectDomainError(h.app.tasks.create({ title: "x", parentId: parent.id, repeat: { rule: rule() } }), "InvalidValue", "A subtask cannot repeat.");
			await expectDomainError(h.app.tasks.create({ title: "x", repeat: { rule: rule({ interval: 0 }) } }), "InvalidValue");
			await expectDomainError(h.app.tasks.create({ title: "x", repeat: { rule: rule(), end: { kind: "count", count: -1 } } }), "InvalidValue");
		});
	});

	describe("complete and reopen on a repeating task", () => {
		it("complete delegates to the occurrence (no subtask confirmation) and carries its label", async () => {
			const h = await setup();
			const t = await daily(h, "2026-10-05");
			await h.app.tasks.create({ title: "Sub", parentId: t.id });
			expect(await h.app.tasks.complete(t.id)).toEqual({ kind: "done", completed: 1, label: "Complete occurrence", seriesEnded: false });
			expect(h.app.store.undoLabel).toBe("Complete occurrence");
			expect(task(h, t.id).status).toBe("open");
			expect(current(h, t.id)).toBe("2026-10-06");
		});

		it("a plain task keeps the old behaviour and label", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({ title: "Once" })).task;
			expect(await h.app.tasks.complete(t.id)).toEqual({ kind: "done", completed: 1, label: "Complete task" });
			expect(h.app.store.undoLabel).toBe("Complete task");
		});

		it("reopen of an ended series clears endedAt", async () => {
			const h = await setup();
			const t = await daily(h, "2026-10-05");
			await h.app.recurrence.stop(t.id);
			await h.app.tasks.reopen(t.id);
			expect(task(h, t.id)).toMatchObject({ status: "open", completedAt: null, recurrence: { endedAt: null, end: { kind: "never" } } });
			expect(current(h, t.id)).toBe("2026-10-05");
		});

		it("reopen of a series whose count is used up sets the end to never", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({ title: "Twice", scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: rule(), end: { kind: "count", count: 2 } } })).task;
			await h.app.tasks.complete(t.id);
			await h.app.tasks.complete(t.id);
			expect(task(h, t.id).status).toBe("completed");
			await h.app.tasks.reopen(t.id);
			expect(task(h, t.id).recurrence).toMatchObject({ endedAt: null, end: { kind: "never" } });
			expect(current(h, t.id)).toBe("2026-10-07");
		});
	});

	describe("schedule and deadline edits of a repeating task", () => {
		it("a deadline is refused", async () => {
			const h = await setup();
			const t = await daily(h);
			await expectDomainError(h.app.tasks.update(t.id, { deadline: { kind: "date", date: "2026-10-20" } }), "InvalidValue", "A repeating task has no deadline.");
			expect((await h.app.tasks.update(t.id, { deadline: null })).changed).toBe(false);
		});

		it("scheduled null stops repeating: a plain undated task, records kept", async () => {
			const h = await setup();
			const t = await daily(h);
			await h.app.tasks.complete(t.id);
			const kept = records(h, t.id);
			await h.app.tasks.update(t.id, { scheduled: null });
			expect(task(h, t.id)).toMatchObject({ recurrence: null, scheduled: null });
			expect(records(h, t.id)).toEqual(kept);
		});

		it("a date re-anchors the series there; scheduled stays null", async () => {
			const h = await setup();
			const t = await daily(h);
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-08" } });
			expect(task(h, t.id)).toMatchObject({ scheduled: null, recurrence: { anchor: "2026-10-08", versions: [{ effectiveFrom: "2026-10-08", rule: rule() }] } });
			expect(current(h, t.id)).toBe("2026-10-08");
		});

		it("a timed date gives the series its time; a date-only one makes it all-day; a new day starts the newest rule there", async () => {
			const h = await setup();
			const t = await daily(h);
			await h.app.recurrence.setRepeat(t.id, rule({ interval: 2 }), "2026-10-20");
			await h.app.tasks.update(t.id, { scheduled: { kind: "datetime", local: "2026-10-07T18:00", tz: "Europe/Berlin" } });
			expect(task(h, t.id).recurrence?.versions).toEqual([{ effectiveFrom: "2026-10-07", rule: rule({ interval: 2, time: "18:00", tz: "Europe/Berlin" }) }]);
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-07" } });
			expect(task(h, t.id).recurrence?.versions[0]?.rule).toMatchObject({ time: null, tz: null });
		});

		it("an after-completion series with history moves to a later date", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: rule({ interval: 3, afterCompletion: true }) } })).task;
			await h.app.tasks.complete(t.id);
			expect(current(h, t.id)).toBe("2026-10-08");
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-20" } });
			expect(current(h, t.id)).toBe("2026-10-20");
		});

		it("Schedule for today: an after-completion series moved earlier than its next date counts from today", async () => {
			const h = await setup();
			h.clock.set("2026-10-04T10:00:00.000Z");
			const t = (await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-04" }, repeat: { rule: rule({ interval: 3, afterCompletion: true }) } })).task;
			await h.app.tasks.complete(t.id); // done yesterday (Oct 4) → Oct 7
			h.clock.set(NOW);
			expect(current(h, t.id)).toBe("2026-10-07");
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-05" } });
			expect(task(h, t.id).recurrence).toMatchObject({ anchor: "2026-10-05", anchoredAt: NOW });
			expect(current(h, t.id)).toBe("2026-10-05");
			h.clock.set("2026-10-05T11:00:00.000Z");
			await h.app.tasks.complete(t.id);
			expect(current(h, t.id)).toBe("2026-10-08");
		});

		it("a timed move takes the picked time until the next record", async () => {
			const h = await setup();
			h.clock.set("2026-10-04T10:00:00.000Z");
			const t = (await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-04" }, repeat: { rule: rule({ interval: 3, afterCompletion: true }) } })).task;
			await h.app.tasks.complete(t.id);
			h.clock.set(NOW);
			await h.app.tasks.update(t.id, { scheduled: { kind: "datetime", local: "2026-10-05T18:00", tz: "Europe/Berlin" } });
			expect(effectiveSchedule(task(h, t.id), records(h, t.id), h.app.queryContext())).toEqual({
				kind: "datetime",
				local: "2026-10-05T18:00",
				tz: "Europe/Berlin",
			});
		});

		it("undo of a move restores the previous next date", async () => {
			const h = await setup();
			h.clock.set("2026-10-04T10:00:00.000Z");
			const t = (await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-04" }, repeat: { rule: rule({ interval: 3, afterCompletion: true }) } })).task;
			await h.app.tasks.complete(t.id);
			h.clock.set(NOW);
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-05" } });
			expect(current(h, t.id)).toBe("2026-10-05");
			await h.app.store.undo();
			expect(current(h, t.id)).toBe("2026-10-07");
			expect(task(h, t.id).recurrence?.anchoredAt).toBeUndefined();
		});

		it("making a task with old records repeat again stamps anchoredAt, so after completion starts from the new date", async () => {
			const h = await setup();
			h.clock.set("2026-10-01T10:00:00.000Z");
			const t = (await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule({ interval: 3, afterCompletion: true }) } })).task;
			await h.app.tasks.complete(t.id); // Oct 1 → Oct 4
			await h.app.recurrence.setRepeat(t.id, null); // a plain task on Oct 4, the record kept
			h.clock.set(NOW);
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-09" } });
			await h.app.recurrence.setRepeat(t.id, rule({ interval: 3, afterCompletion: true }));
			expect(task(h, t.id).recurrence).toMatchObject({ anchor: "2026-10-09", anchoredAt: NOW });
			expect(current(h, t.id)).toBe("2026-10-09");
		});

		it("the same date again changes nothing", async () => {
			const h = await setup();
			const t = await daily(h, "2026-10-07");
			expect((await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-07" } })).changed).toBe(false);
		});

		const ENDED = "This repeat has ended. Reopen the task to change its date.";

		it("#124: a new date for a stopped series is refused with a pointer to Reopen, and nothing is written", async () => {
			const h = await setup();
			const t = await daily(h);
			await h.app.recurrence.stop(t.id);
			const stopped = task(h, t.id);
			const label = h.app.store.undoLabel;
			const oct20 = { kind: "date" as const, date: "2026-10-20" };
			await expectDomainError(h.app.tasks.update(t.id, { scheduled: oct20 }), "InvalidValue", ENDED);
			await expectDomainError(h.app.tasks.update(t.id, { title: "Yoga", scheduled: oct20 }), "InvalidValue", ENDED);
			await expectDomainError(h.app.tasks.place(t.id, [t.id], { scheduled: oct20 }), "InvalidValue", ENDED);
			expect(task(h, t.id)).toBe(stopped);
			expect(h.app.store.undoLabel).toBe(label);
			// Other fields still change; Reopen makes it repeat again, and then a date moves it.
			expect((await h.app.tasks.update(t.id, { title: "Yoga" })).changed).toBe(true);
			await h.app.tasks.reopen(t.id);
			const r = await h.app.tasks.update(t.id, { scheduled: oct20 });
			expect(r.reanchored).toEqual({ date: "2026-10-20", endCleared: false });
			expect(task(h, t.id)).toMatchObject({ status: "open", recurrence: { anchor: "2026-10-20", endedAt: null } });
		});

		it("#124: a series that ended on its own, or ended but left open by a hand edit, refuses a new date too", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({ title: "Stretch", scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: rule(), end: { kind: "count", count: 1 } } })).task;
			await h.app.tasks.complete(t.id);
			expect(task(h, t.id)).toMatchObject({ status: "completed", recurrence: { endedAt: NOW } });
			await expectDomainError(h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-20" } }), "InvalidValue", ENDED);
			await h.app.store.run("Test setup", (tx) => tx.put("tasks", { ...task(h, t.id), status: "open", completedAt: null }), { undoable: false });
			await expectDomainError(h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-20" } }), "InvalidValue", ENDED);
			expect(task(h, t.id).recurrence?.anchor).toBe("2026-10-05");
		});
	});

	describe("subtasks, duplicate and trash", () => {
		it("a repeating task cannot become a subtask; a repeating parent can have subtasks", async () => {
			const h = await setup();
			const t = await daily(h);
			const parent = (await h.app.tasks.create({ title: "Parent" })).task;
			await expectDomainError(h.app.tasks.setParent(t.id, parent.id), "InvalidValue", "A repeating task cannot be a subtask.");
			const sub = (await h.app.tasks.create({ title: "Sub", parentId: t.id })).task;
			expect(sub.parentId).toBe(t.id);
		});

		it("duplicate starts the copy at the source's current occurrence with only the rule in force then", async () => {
			const h = await setup();
			const t = await daily(h, "2025-03-01");
			await h.app.tasks.complete(t.id); // today is done; the source is due tomorrow now
			// Every 3 days from Nov 1, counted from the source's anchor: Nov 3, 6, 9 for the source.
			await h.app.recurrence.setRepeat(t.id, rule({ interval: 3 }), "2026-11-01");
			const copy = await h.app.tasks.duplicate(t.id);
			expect(copy.recurrence).toEqual({
				anchor: "2026-10-06",
				versions: [{ effectiveFrom: "2026-10-06", rule: rule() }],
				end: { kind: "never" },
				endedAt: null,
			});
			// The later version is not copied: it would count from the copy's anchor (Nov 2, 5, 8), not Nov 3, 6, 9.
			expect(occurrencesBetween(task(h, t.id).recurrence!, "2026-11-01", "2026-11-09", "MO")).toEqual(["2026-11-03", "2026-11-06", "2026-11-09"]);
			expect(copy.status).toBe("open");
			expect(records(h, copy.id)).toEqual([]);
			expect(current(h, copy.id)).toBe("2026-10-06");
		});

		it("a 2025 daily series never completed: the copy starts today", async () => {
			const h = await setup();
			const t = await daily(h, "2025-03-01");
			const copy = await h.app.tasks.duplicate(t.id);
			expect(copy.recurrence?.anchor).toBe("2026-10-05");
			expect(current(h, copy.id)).toBe("2026-10-05");
			await h.app.recurrence.stop(t.id);
			expect((await h.app.tasks.duplicate(t.id)).recurrence?.anchor).toBe("2026-10-05");
		});

		it("an overdue weekly or monthly copy keeps the source's weekday and day of month", async () => {
			const h = await setup();
			const fridays = (await h.app.tasks.create({ title: "Review", scheduled: { kind: "date", date: "2025-03-07" }, repeat: { rule: rule({ freq: "weekly" }) } })).task;
			const copy = await h.app.tasks.duplicate(fridays.id);
			expect(copy.recurrence).toMatchObject({ anchor: "2026-10-09", versions: [{ effectiveFrom: "2026-10-09", rule: { weekdays: ["FR"] } }] });
			const rent = (await h.app.tasks.create({ title: "Rent", scheduled: { kind: "date", date: "2025-01-31" }, repeat: { rule: rule({ freq: "monthly" }) } })).task;
			const rentCopy = await h.app.tasks.duplicate(rent.id);
			expect(rentCopy.recurrence).toMatchObject({ anchor: "2026-10-31", versions: [{ rule: { monthly: { kind: "day", day: 31 } } }] });
		});

		it("delete and restore keep the records; purging removes them", async () => {
			const h = await setup();
			const t = await daily(h);
			await h.app.tasks.complete(t.id);
			expect(records(h, t.id)).toHaveLength(1);
			const entry = await h.app.tasks.delete(t.id);
			expect(records(h, t.id)).toHaveLength(1);
			await h.app.tasks.restore(entry.batchId);
			expect(records(h, t.id)).toHaveLength(1);
			const again = await h.app.tasks.delete(t.id);
			const other = await daily(h, "2026-10-05");
			await h.app.tasks.complete(other.id);
			await h.app.tasks.purge(again.batchId);
			expect(records(h, t.id)).toEqual([]);
			expect(records(h, other.id)).toHaveLength(1);
		});

		it("emptying the trash and the 30-day purge remove the records too", async () => {
			const h = await setup();
			const a = await daily(h);
			await h.app.tasks.complete(a.id);
			await h.app.tasks.delete(a.id);
			expect(await h.app.tasks.emptyTrash()).toBe(1);
			expect(records(h, a.id)).toEqual([]);
			const b = await daily(h);
			await h.app.tasks.complete(b.id);
			await h.app.tasks.delete(b.id);
			h.clock.set("2026-11-20T10:00:00.000Z");
			expect(await h.app.tasks.purgeExpired()).toBe(1);
			expect(records(h, b.id)).toEqual([]);
		});
	});

	describe("TaskService and repeating tasks", () => {
		it("complete queued behind a setRepeat refuses instead of ending the series", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({ title: "Gym" })).task;
			const repeat = h.app.recurrence.setRepeat(t.id, rule());
			const complete = h.app.tasks.complete(t.id);
			await repeat;
			await expectDomainError(complete, "InvalidValue", "This task repeats now; complete it again.");
			expect(task(h, t.id)).toMatchObject({ status: "open", recurrence: { endedAt: null } });
			expect(records(h, t.id)).toEqual([]);
		});

		it("a weekly repeat made by create or setRepeat carries the week start setting", async () => {
			const h = await setup();
			const a = (await h.app.tasks.create({ title: "A", repeat: { rule: rule({ freq: "weekly", interval: 2 }) } })).task;
			expect(a.recurrence?.versions[0]?.rule.weekStart).toBe("MO");
			const b = (await h.app.tasks.create({ title: "B" })).task;
			await h.app.recurrence.setRepeat(b.id, rule({ freq: "weekly", weekdays: ["SU"], weekStart: "SU" }));
			expect(task(h, b.id).recurrence?.versions[0]?.rule.weekStart).toBe("SU");
			const c = (await h.app.tasks.create({ title: "C", repeat: { rule: rule() } })).task;
			expect(c.recurrence?.versions[0]?.rule).not.toHaveProperty("weekStart");
		});

		it("update and place report a re-anchor with the new current date; a passed end date is removed", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: rule({ freq: "weekly" }), end: { kind: "date", date: "2026-10-20" } } })).task;
			const r = await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-07" } });
			expect(r.reanchored).toEqual({ date: "2026-10-07", endCleared: false });
			expect(h.app.store.undoLabel).toBe("Edit task");
			const p = await h.app.tasks.place(t.id, [t.id], { scheduled: { kind: "date", date: "2026-10-28" } });
			expect(p.reanchored).toEqual({ date: "2026-10-28", endCleared: true });
			expect(task(h, t.id).recurrence?.end).toEqual({ kind: "never" });
			const same = await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-28" } });
			expect(same.reanchored).toBeUndefined();
			const plain = await h.app.tasks.update(t.id, { title: "Gym class" });
			expect(plain.reanchored).toBeUndefined();
		});

		it("old records, then Never, then weekly ending after 5: open, dated, and 5 completions end it", async () => {
			const h = await setup();
			h.clock.set("2026-08-01T10:00:00.000Z");
			const t = (await h.app.tasks.create({ title: "Stretch", scheduled: { kind: "date", date: "2026-08-01" }, repeat: { rule: rule() } })).task;
			for (let i = 0; i < 34; i++) {
				h.clock.set(`2026-${i < 31 ? "08" : "09"}-${String(i < 31 ? i + 1 : i - 30).padStart(2, "0")}T10:00:00.000Z`);
				await h.app.tasks.complete(t.id);
			}
			expect(records(h, t.id)).toHaveLength(34);
			h.clock.set(NOW);
			await h.app.recurrence.setRepeat(t.id, null);
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-09" } });
			h.clock.set("2026-10-05T10:01:00.000Z");
			await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly" }), undefined, { kind: "count", count: 5 });
			expect(task(h, t.id)).toMatchObject({ status: "open", recurrence: { anchor: "2026-10-09", endedAt: null } });
			expect(current(h, t.id)).toBe("2026-10-09");
			for (let i = 0; i < 5; i++) {
				h.clock.set(`2026-10-${String(10 + i).padStart(2, "0")}T10:00:00.000Z`);
				const r = await h.app.tasks.complete(t.id);
				expect(r.kind === "done" && r.seriesEnded).toBe(i === 4);
			}
			expect(task(h, t.id).status).toBe("completed");
		});
	});

	describe("second-round fixes in TaskService and setRepeat", () => {
		it("a date move keeps a count end's progress (daily, ends after 5, 3 done, moved → 2 left)", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({ title: "Run", scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: rule(), end: { kind: "count", count: 5 } } })).task;
			for (let i = 0; i < 3; i++) {
				h.clock.set(`2026-10-05T1${i}:00:00.000Z`);
				await h.app.tasks.complete(t.id);
			}
			expect(remainingCount(task(h, t.id).recurrence!, records(h, t.id))).toBe(2);
			h.clock.set("2026-10-05T15:00:00.000Z");
			await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-12" } });
			expect(task(h, t.id).recurrence).not.toHaveProperty("countFrom");
			expect(remainingCount(task(h, t.id).recurrence!, records(h, t.id))).toBe(2);
		});

		it("Schedule for today on a series already due today writes nothing, whatever its anchor", async () => {
			const h = await setup();
			const t = await daily(h, "2026-10-01");
			expect(current(h, t.id)).toBe("2026-10-05");
			const label = h.app.store.undoLabel;
			const r = await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-05" } });
			expect(r.changed).toBe(false);
			expect(r.reanchored).toBeUndefined();
			expect(h.app.store.undoLabel).toBe(label);
			// A different time on the same day is a move.
			const timed = await h.app.tasks.update(t.id, { scheduled: { kind: "datetime", local: "2026-10-05T18:00", tz: "Europe/Berlin" } });
			expect(timed.changed).toBe(true);
		});

		it("making a task with old records repeat again stamps countFrom with anchoredAt", async () => {
			const h = await setup();
			const t = await daily(h, "2026-10-05");
			await h.app.tasks.complete(t.id);
			await h.app.recurrence.setRepeat(t.id, null);
			h.clock.set("2026-10-05T11:00:00.000Z");
			await h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly" }), undefined, { kind: "count", count: 2 });
			expect(task(h, t.id).recurrence).toMatchObject({ anchoredAt: "2026-10-05T11:00:00.000Z", countFrom: "2026-10-05T11:00:00.000Z" });
			expect(remainingCount(task(h, t.id).recurrence!, records(h, t.id))).toBe(2);
		});

		it("Done with an unchanged rule after a week-start change adds no version and moves no date", async () => {
			const h = await setup();
			const prefs = { weekStart: "MO" as WeekStart };
			const app = new CheckpointApp(h.store, h.clock, sequentialIds("w"), { ...SETTINGS, weekStart: () => prefs.weekStart }, new FakeNotes());
			const r = rule({ freq: "weekly", interval: 2, weekdays: ["SU", "MO"] });
			const t = (await app.tasks.create({ title: "Swim", scheduled: { kind: "date", date: "2026-09-06" }, repeat: { rule: r } })).task;
			expect(t.recurrence?.versions[0]?.rule.weekStart).toBe("MO");
			const before = occurrencesBetween(task(h, t.id).recurrence!, "2026-10-01", "2026-11-30", "MO");
			prefs.weekStart = "SU";
			const res = await app.recurrence.setRepeat(t.id, r);
			expect(res.wrote).toBe(false);
			expect(task(h, t.id).recurrence?.versions).toHaveLength(1);
			expect(occurrencesBetween(task(h, t.id).recurrence!, "2026-10-01", "2026-11-30", "SU")).toEqual(before);
		});

		it("a move that leaves no occurrence before the end date removes the end", async () => {
			const h = await setup();
			const t = (await h.app.tasks.create({
				title: "Standup",
				scheduled: { kind: "date", date: "2026-10-05" },
				repeat: { rule: rule({ freq: "weekly", weekdays: ["MO"] }), end: { kind: "date", date: "2026-10-21" } },
			})).task;
			const r = await h.app.tasks.update(t.id, { scheduled: { kind: "date", date: "2026-10-22" } });
			expect(r.reanchored).toEqual({ date: "2026-10-22", endCleared: true });
			expect(task(h, t.id).recurrence?.end).toEqual({ kind: "never" });
			expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
			// A move that keeps an occurrence before the end keeps the end.
			const u = (await h.app.tasks.create({
				title: "Review",
				scheduled: { kind: "date", date: "2026-10-05" },
				repeat: { rule: rule({ freq: "weekly", weekdays: ["MO"] }), end: { kind: "date", date: "2026-10-21" } },
			})).task;
			const kept = await h.app.tasks.update(u.id, { scheduled: { kind: "date", date: "2026-10-12" } });
			expect(kept.reanchored).toEqual({ date: "2026-10-12", endCleared: false });
		});

		it("a series with endedAt but left open (a hand edit) completes as a plain task", async () => {
			const h = await setup();
			const t = await daily(h, "2026-10-05");
			const broken = { ...task(h, t.id), recurrence: { ...task(h, t.id).recurrence!, endedAt: "2026-10-04T10:00:00.000Z" } };
			h.store.commit({ ...h.store.data, tasks: new Map([...h.store.data.tasks, [t.id, broken]]) }, [{ c: "tasks", id: t.id, v: broken }]);
			expect(await h.app.tasks.complete(t.id)).toEqual({ kind: "done", completed: 1, label: "Complete task" });
			expect(task(h, t.id).status).toBe("completed");
		});
	});
});

const ENDS_BEFORE = "Ends before its first date.";

describe("an end before the start is refused", () => {
	// #12: an end before the start is refused. A series whose end comes before its first
	// occurrence would be ended (completed, without Undo) by the hourly sweep right after it is written, so every writer
	// refuses it: Quick Add's create, the picker's setRepeat, and the picker itself (the check itself, repeatEndProblem,
	// is in tests/domain/recurrence.test.ts). Europe/Berlin; 2026-10-05 is a Monday.

	const friday: RepeatRule = rule({ freq: "weekly", weekdays: ["FR"] });

	describe("TaskService.create refuses a repeat that ends before its first date", () => {
		it("#12: an end date before the typed date writes nothing", async () => {
			const h = await setup();
			const before = h.app.store.state.tasks.size;
			await expectDomainError(h.app.tasks.create({ title: "Pills", scheduled: { kind: "date", date: "2026-10-20" }, repeat: { rule: rule(), end: { kind: "date", date: "2026-10-19" } } }), "InvalidValue", ENDS_BEFORE);
			expect(h.app.store.state.tasks.size).toBe(before);
		});

		it("#12: without a date the anchor is today: an end yesterday is refused, today is accepted and survives the sweep", async () => {
			const h = await setup();
			await expectDomainError(h.app.tasks.create({ title: "Pills", repeat: { rule: rule(), end: { kind: "date", date: "2026-10-04" } } }), "InvalidValue", ENDS_BEFORE);
			const { task } = await h.app.tasks.create({ title: "Pills", repeat: { rule: rule(), end: { kind: "date", date: "2026-10-05" } } });
			expect(task.recurrence).toMatchObject({ anchor: "2026-10-05", end: { kind: "date", date: "2026-10-05" }, endedAt: null });
			await h.app.recurrence.endExhaustedSeries();
			expect(h.app.store.state.tasks.get(task.id)?.status).toBe("open");
		});

		it("#12: an end on or after the anchor but before the first occurrence is refused (every Friday until Wednesday)", async () => {
			const h = await setup();
			const before = h.app.store.state.tasks.size;
			await expectDomainError(h.app.tasks.create({ title: "Gym", repeat: { rule: friday, end: { kind: "date", date: "2026-10-07" } } }), "InvalidValue", ENDS_BEFORE);
			await expectDomainError(
				h.app.tasks.create({ title: "Pay", repeat: { rule: rule({ freq: "monthly", monthly: { kind: "day", day: 15 } }), end: { kind: "date", date: "2026-10-14" } } }),
				"InvalidValue",
				ENDS_BEFORE,
			);
			expect(h.app.store.state.tasks.size).toBe(before);
			await h.app.recurrence.endExhaustedSeries();
			expect([...h.app.store.state.tasks.values()].filter((t) => t.status === "completed")).toEqual([]);
		});

		it("#12: a timed date anchors on its own wall date", async () => {
			const h = await setup();
			const scheduled = { kind: "datetime" as const, local: "2026-10-08T06:45", tz: "Europe/Berlin" };
			await expectDomainError(h.app.tasks.create({ title: "Run", scheduled, repeat: { rule: rule(), end: { kind: "date", date: "2026-10-07" } } }), "InvalidValue", ENDS_BEFORE);
			const { task } = await h.app.tasks.create({ title: "Run", scheduled, repeat: { rule: rule(), end: { kind: "date", date: "2026-10-08" } } });
			expect(task.recurrence?.anchor).toBe("2026-10-08");
		});
	});

	describe("RecurrenceService.setRepeat refuses a repeat that ends before its first date", () => {
		it("#12: making a dated task repeat with an end before its date is refused; the task stays as it was and the sweep leaves it", async () => {
			const h = await setup();
			const { task } = await h.app.tasks.create({ title: "Plain", scheduled: { kind: "date", date: "2026-10-20" } });
			await expectDomainError(h.app.recurrence.setRepeat(task.id, rule(), undefined, { kind: "date", date: "2026-10-15" }), "InvalidValue", ENDS_BEFORE);
			expect(h.app.store.state.tasks.get(task.id)).toMatchObject({ recurrence: null, status: "open", scheduled: { kind: "date", date: "2026-10-20" } });
			await h.app.recurrence.endExhaustedSeries();
			expect(h.app.store.state.tasks.get(task.id)?.status).toBe("open");
		});

		it("#12: making a task repeat every Friday until Wednesday is refused", async () => {
			const h = await setup();
			const { task } = await h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-10-05" } });
			await expectDomainError(h.app.recurrence.setRepeat(task.id, friday, undefined, { kind: "date", date: "2026-10-07" }), "InvalidValue", ENDS_BEFORE);
			expect(h.app.store.state.tasks.get(task.id)?.recurrence).toBeNull();
		});

		it("#12: a new end before an existing series' first occurrence is refused; one after it is kept", async () => {
			const h = await setup();
			const { task } = await h.app.tasks.create({ title: "Pills", scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: rule() } });
			await expectDomainError(h.app.recurrence.setRepeat(task.id, rule(), undefined, { kind: "date", date: "2026-10-01" }), "InvalidValue", ENDS_BEFORE);
			expect(h.app.store.state.tasks.get(task.id)?.recurrence?.end).toEqual({ kind: "never" });
			await h.app.recurrence.setRepeat(task.id, rule(), undefined, { kind: "date", date: "2026-10-10" });
			expect(h.app.store.state.tasks.get(task.id)?.recurrence?.end).toEqual({ kind: "date", date: "2026-10-10" });
		});

		it("#12: a rule change that leaves the kept end before the new first date is refused", async () => {
			const h = await setup();
			// Every Monday from Monday Oct 5, ending Oct 20; changed today to monthly on the 25th: no date before Oct 20.
			const { task } = await h.app.tasks.create({ title: "Gym", repeat: { rule: rule({ freq: "weekly", weekdays: ["MO"] }), end: { kind: "date", date: "2026-10-20" } } });
			await expectDomainError(h.app.recurrence.setRepeat(task.id, rule({ freq: "monthly", monthly: { kind: "day", day: 25 } })), "InvalidValue", ENDS_BEFORE);
			expect(h.app.store.state.tasks.get(task.id)?.recurrence?.versions).toHaveLength(1);
			await h.app.recurrence.setRepeat(task.id, rule({ freq: "monthly", monthly: { kind: "day", day: 15 } }));
			expect(h.app.store.state.tasks.get(task.id)?.recurrence?.versions.at(-1)?.rule.monthly).toEqual({ kind: "day", day: 15 });
		});

		it("#12: a stored count above 999 is kept by later edits; only a new count must be 1 to 999", async () => {
			const h = await setup();
			const { task } = await h.app.tasks.create({ title: "Pills", repeat: { rule: rule(), end: { kind: "count", count: 5 } } });
			await h.app.store.run("Seed", (tx) => {
				const t = tx.get("tasks", task.id)!;
				tx.put("tasks", { ...t, recurrence: { ...t.recurrence!, end: { kind: "count", count: 1500 } } });
			});
			await h.app.recurrence.setRepeat(task.id, rule({ interval: 2 }));
			await h.app.recurrence.setRepeat(task.id, rule({ interval: 3 }), undefined, { kind: "count", count: 1500 });
			expect(h.app.store.state.tasks.get(task.id)?.recurrence?.end).toEqual({ kind: "count", count: 1500 });
			await expectDomainError(h.app.recurrence.setRepeat(task.id, rule({ interval: 3 }), undefined, { kind: "count", count: 2000 }), "InvalidValue", "End after 1 to 999 times.");
		});
	});

	describe("Duplicate keeps an end only when the copy still has a date before it", () => {
		it("#12: a copy whose end comes before its first date never ends, and the sweep leaves it open", async () => {
			const h = await appHarness({ now: "2026-10-02T10:00:00.000Z" }); // Friday
			const { task } = await h.app.tasks.create({ title: "Gym", repeat: { rule: friday, end: { kind: "date", date: "2026-10-14" } } });
			h.clock.set("2026-10-12T10:00:00.000Z"); // Monday: the copy starts today, and its next Friday is after the end
			const copy = await h.app.tasks.duplicate(task.id);
			expect(copy.recurrence?.end).toEqual({ kind: "never" });
			await h.app.recurrence.endExhaustedSeries();
			expect(h.app.store.state.tasks.get(copy.id)?.status).toBe("open");
		});

		it("#12: a copy that still has a date before the end keeps it", async () => {
			const h = await appHarness({ now: "2026-10-02T10:00:00.000Z" });
			const { task } = await h.app.tasks.create({ title: "Gym", repeat: { rule: friday, end: { kind: "date", date: "2026-10-20" } } });
			h.clock.set("2026-10-12T10:00:00.000Z");
			const copy = await h.app.tasks.duplicate(task.id);
			expect(copy.recurrence?.end).toEqual({ kind: "date", date: "2026-10-20" });
		});
	});
});

describe("a moved date", () => {
	/** Every Monday from Oct 5; today is Monday, Oct 5, and that date was moved to Wednesday. */
	async function moved(to = "2026-10-07") {
		const h = await setup();
		const t = await repeatingTask(h, rule({ freq: "weekly" }), "2026-10-05");
		await storeOverride(h, movedDate("2026-10-05", to, t.id));
		return { h, id: t.id };
	}
	const rows = (h: AppHarness, kind: "today" | "upcoming", completed = false) => {
		const list = buildList(h.app.store.state, { kind }, h.app.queryContext(), emptyFilter("all"), "", undefined, { completed: true });
		return completed ? list.completed.map((e) => [e.occurrence?.date, e.schedule]) : list.groups.flatMap((g) => g.entries.map((e) => [g.date ?? g.key, e.schedule]));
	};

	it("#13: lists, counts and filters place it on the day it was moved to, never overdue before", async () => {
		const { h, id } = await moved();
		const wednesday = { kind: "date", date: "2026-10-07" };
		expect(rows(h, "today")).toEqual([]);
		expect(rows(h, "upcoming")).toEqual([["2026-10-07", wednesday]]);
		expect(sidebarCounts(h.app.store.state, h.app.queryContext()).today).toBe(0);
		h.clock.set("2026-10-06T10:00:00.000Z");
		expect(isOverdue(task(h, id), h.app.queryContext())).toBe(false);
		h.clock.set("2026-10-07T10:00:00.000Z");
		expect(rows(h, "today").map((r) => r[1])).toEqual([wednesday]);
		expect(sidebarCounts(h.app.store.state, h.app.queryContext()).today).toBe(1);
		h.clock.set("2026-10-08T10:00:00.000Z");
		expect(isOverdue(task(h, id), h.app.queryContext())).toBe(true);
	});

	it("#13: completed on its new day, the record keeps the date it was moved from and the Completed row its new day", async () => {
		const { h, id } = await moved();
		h.clock.set("2026-10-07T10:00:00.000Z");
		const r = await labelledAndUndoable(h, () => h.app.recurrence.complete(id), COMPLETE_OCCURRENCE_LABEL);
		expect(r).toMatchObject({ date: "2026-10-05", seriesEnded: false });
		expect(records(h, id)).toMatchObject([{ occurrenceDate: "2026-10-05", status: "done", completedOn: "2026-10-07" }]);
		expect(current(h, id)).toBe("2026-10-12");
		expect(rows(h, "today", true)).toEqual([["2026-10-05", { kind: "date", date: "2026-10-07" }]]);
		const day = { ...emptyFilter("completed"), date: "range" as const, from: "2026-10-07", to: "2026-10-07" };
		expect(matchesOccurrenceDate(records(h, id)[0]!, day, h.app.queryContext())).toBe(true);
		await h.app.recurrence.reopen(id, "2026-10-05");
		expect(h.app.effectiveSchedule(task(h, id))).toEqual({ kind: "date", date: "2026-10-07" });
	});

	it("#13: the day it was moved to is no date of its own to complete, skip or reopen", async () => {
		const { h, id } = await moved();
		for (const write of [h.app.recurrence.complete(id, "2026-10-07"), h.app.recurrence.skip(id, "2026-10-07")]) await expectDomainError(write, "InvalidValue", "This task is not due on that date.");
		await expectDomainError(h.app.recurrence.reopen(id, "2026-10-07"), "NotFound");
	});

	it("#13: the last date moved past the end date is not ended by the sweep; completing it ends the series", async () => {
		const { h, id } = await moved("2026-10-14");
		await h.app.recurrence.setRepeat(id, task(h, id).recurrence!.versions[0]!.rule, undefined, { kind: "date", date: "2026-10-06" });
		h.clock.set("2026-10-15T10:00:00.000Z");
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		expect(await h.app.recurrence.complete(id)).toMatchObject({ date: "2026-10-05", seriesEnded: true });
	});

	it("#13: the last date, moved before others that are done, is still to complete and only then ends the series", async () => {
		const h = await setup();
		const t = await repeatingTask(h, rule(), "2026-10-05");
		await h.app.recurrence.setRepeat(t.id, rule(), undefined, { kind: "date", date: "2026-10-07" });
		await storeOverride(h, movedDate("2026-10-07", "2026-10-05", t.id));
		await h.app.recurrence.complete(t.id, "2026-10-05");
		h.clock.set("2026-10-06T10:00:00.000Z");
		expect(await h.app.recurrence.complete(t.id, "2026-10-06")).toMatchObject({ seriesEnded: false });
		h.clock.set("2026-10-09T10:00:00.000Z");
		expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		expect(current(h, t.id)).toBe("2026-10-07");
		expect(await h.app.recurrence.complete(t.id)).toMatchObject({ date: "2026-10-07", seriesEnded: true });
	});

	it("#13: subtasks checked for a moved date stay checked until the next date arrives", async () => {
		const { h, id } = await moved();
		const sub = (await h.app.tasks.create({ title: "Pack the bag", parentId: id })).task;
		h.clock.set("2026-10-06T10:00:00.000Z");
		await h.app.tasks.complete(sub.id);
		h.clock.set("2026-10-11T10:00:00.000Z");
		expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(0);
		h.clock.set("2026-10-12T10:00:00.000Z");
		expect(await h.app.recurrence.reopenMissedSubtasks()).toBe(1);
	});
});

describe("moving a date", () => {
	const day = (date: string): DateSpec => ({ kind: "date", date });
	const timed = (date: string, time: string, tz = "Europe/Berlin"): DateSpec => ({ kind: "datetime", local: `${date}T${time}`, tz });
	const at9 = { time: "09:00", tz: "Europe/Berlin" };
	const weekly = (weekdays: Weekday[] | null = null, patch: Partial<RepeatRule> = {}) => rule({ freq: "weekly", weekdays, ...patch });
	const move = (h: AppHarness, id: string, date: string, to: DateSpec, scope: MoveScope) => h.app.tasks.update(id, { scheduled: to, occurrence: { date, scope } });
	const own = (h: AppHarness, id: string, date: string) => h.app.store.state.occurrenceOverrides.get(`${id}:${date}`);
	const at = (h: AppHarness, today: string) => h.clock.set(`${today}T10:00:00.000Z`);
	const specText = (s: DateSpec) => (s.kind === "date" ? s.date : s.local);
	const shown = (h: AppHarness, id: string) => {
		const spec = h.app.effectiveSchedule(task(h, id));
		return spec === null ? null : specText(spec);
	};
	/** Every date drawn in the range, as the day (and time) it shows, with its kind unless that is "future". */
	const drawn = (h: AppHarness, id: string, from: string, to: string) => {
		return projectOccurrences(task(h, id), records(h, id), from, to, h.app.queryContext(), [...h.app.store.state.occurrenceOverrides.values()]).map(
			(o) => `${specText(o.spec)}${o.kind === "future" ? "" : ` ${o.kind}`}`,
		);
	};
	const written = (h: AppHarness) => JSON.stringify([h.app.store.state.tasks, h.app.store.state.occurrenceRecords, h.app.store.state.occurrenceOverrides].map((m) => [...m].sort()));
	/** Runs a write, undoes it, checks that everything is as it was, and runs it again. */
	async function undoable(h: AppHarness, write: () => Promise<TaskResult>, label = "Edit task"): Promise<TaskResult> {
		const before = written(h);
		expect((await write()).changed).toBe(true);
		expect(h.app.store.undoLabel).toBe(label);
		await h.app.store.undo();
		expect(written(h)).toBe(before);
		return write();
	}
	const refused = async (h: AppHarness, write: Promise<unknown>, message: string) => {
		const { state } = h.app.store;
		await expectDomainError(write, "InvalidValue", message);
		expect(h.app.store.state).toBe(state);
	};

	describe("only this date", () => {
		/** Every Monday at 09:00 from Oct 5; today is that Monday. */
		async function mondays() {
			const h = await setup();
			return { h, id: (await repeatingTask(h, weekly(["MO"], at9), "2026-10-05")).id };
		}

		it("#13: one date moves, the others and the repeat stay; Undo puts everything back", async () => {
			const { h, id } = await mondays();
			const repeat = task(h, id).recurrence;
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-07", "18:00"), "only"));
			expect(own(h, id, "2026-10-05")).toMatchObject({ note: null, movedTo: timed("2026-10-07", "18:00") });
			expect(task(h, id).recurrence).toBe(repeat);
			expect(drawn(h, id, "2026-10-01", "2026-10-20")).toEqual(["2026-10-07T18:00 current", "2026-10-12T09:00", "2026-10-19T09:00"]);
		});

		it("#13: a drop that moves the date and the place is one write with one Undo, also when only the date changes", async () => {
			const { h, id } = await mondays();
			const other = (await plainTask(h)).id;
			const place = (order: string[], date: string) => h.app.tasks.place(id, order, { scheduled: day(date), occurrence: { date: "2026-10-05", scope: "only" } });
			await undoable(h, () => place([other, id], "2026-10-07"), "Move task");
			const { sortKey } = task(h, id);
			await undoable(h, () => place([other, id], "2026-10-08"), "Move task");
			expect(task(h, id).sortKey).toBe(sortKey);
			expect(shown(h, id)).toBe("2026-10-08");
		});

		it.each([
			["later, before the next one arrived", "2026-10-07", "2026-10-11", "2026-10-07"],
			["later, once the next one arrived", "2026-10-07", "2026-10-12", "2026-10-12T09:00"],
			["later, on the day it is due", "2026-10-07", "2026-10-07", "2026-10-07"],
			["earlier, before the next one arrived", "2026-10-03", "2026-10-11", "2026-10-03"],
		])("#13: moved %s, to %s: on %s the task is due %s", async (_name, to, today, due) => {
			const { h, id } = await mondays();
			await move(h, id, "2026-10-05", day(to), "only");
			at(h, today);
			expect(shown(h, id)).toBe(due);
		});

		it("#13: a coming date moves while an older one is still open, and is due on its new day", async () => {
			const { h, id } = await mondays();
			await undoable(h, () => move(h, id, "2026-10-12", timed("2026-10-10", "09:00"), "only"));
			expect(shown(h, id)).toBe("2026-10-05T09:00");
			at(h, "2026-10-10");
			expect(drawn(h, id, "2026-10-01", "2026-10-20")).toEqual(["2026-10-05T09:00 missed", "2026-10-10T09:00 current", "2026-10-19T09:00"]);
		});

		it.each([
			["early", "2026-10-06"],
			["late", "2026-10-09"],
		])("#13: done %s and reopened, before and after the next one is done, it is due on its new day", async (_name, today) => {
			const { h, id } = await mondays();
			await move(h, id, "2026-10-05", day("2026-10-08"), "only");
			at(h, today);
			await h.app.recurrence.complete(id);
			expect(shown(h, id)).toBe("2026-10-12T09:00");
			await h.app.recurrence.reopen(id, "2026-10-05");
			expect(shown(h, id)).toBe("2026-10-08");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.complete(id);
			await h.app.recurrence.reopen(id, "2026-10-05");
			expect(shown(h, id)).toBe("2026-10-08");
		});

		it.each([
			["an end date", { kind: "date", date: "2026-10-12" }],
			["After 2 times", { kind: "count", count: 2 }],
		] as const)("#13: the last date (%s) moves past the end, is kept by the sweep, and ends the series when it is done", async (_name, end) => {
			const { h, id } = await mondays();
			await h.app.recurrence.setRepeat(id, weekly(["MO"], at9), undefined, end);
			await h.app.recurrence.complete(id);
			await undoable(h, () => move(h, id, "2026-10-12", day("2026-10-30"), "only"));
			expect(task(h, id).recurrence?.end).toEqual(end);
			at(h, "2026-10-31");
			expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
			expect(shown(h, id)).toBe("2026-10-30");
			expect(await h.app.recurrence.complete(id)).toMatchObject({ date: "2026-10-12", seriesEnded: true });
		});

		it("#13: in a repeat that counts from completion the date moves, and the next one still counts from the day it is done", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, rule({ interval: 3, afterCompletion: true }), "2026-10-05");
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-08", "18:00"), "only"));
			expect(shown(h, id)).toBe("2026-10-08T18:00");
			at(h, "2026-10-08");
			await h.app.recurrence.complete(id);
			expect(shown(h, id)).toBe("2026-10-11");
		});

		it("#13: the current date keeps its move when the repeat becomes daily around it, and its time can still change", async () => {
			const { h, id } = await mondays();
			await move(h, id, "2026-10-12", day("2026-10-14"), "only");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.setRepeat(id, rule(at9));
			expect(drawn(h, id, "2026-10-11", "2026-10-15")).toEqual(["2026-10-11T09:00", "2026-10-14", "2026-10-13T09:00", "2026-10-14T09:00", "2026-10-15T09:00"]);
			await move(h, id, "2026-10-12", timed("2026-10-14", "07:00"), "only");
			await move(h, id, "2026-10-13", timed("2026-10-13", "07:00"), "only");
			expect(own(h, id, "2026-10-12")?.movedTo).toEqual(timed("2026-10-14", "07:00"));
			expect(own(h, id, "2026-10-13")?.movedTo).toEqual(timed("2026-10-13", "07:00"));
		});

		it.each([
			["the same time and zone", timed("2026-10-05", "09:00")],
			["the same moment written in another zone", timed("2026-10-05", "03:00", "America/New_York")],
		])("#13: moved back to its own day and time (%s) the move is gone, and so is its record", async (_name, back) => {
			const { h, id } = await mondays();
			await move(h, id, "2026-10-05", timed("2026-10-07", "18:00"), "only");
			await undoable(h, () => move(h, id, "2026-10-05", back, "only"));
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
			expect(shown(h, id)).toBe("2026-10-05T09:00");
		});

		it("#13: a time the clock skips that day: moving back to the date's own time still clears the move", async () => {
			const h = await setup("2027-03-24T10:00:00.000Z");
			const { id } = await repeatingTask(h, weekly(["SU"], { time: "02:30", tz: "Europe/Berlin" }), "2027-03-28");
			await move(h, id, "2027-03-28", day("2027-03-30"), "only");
			await move(h, id, "2027-03-28", timed("2027-03-28", "02:30"), "only");
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
		});

		it.each<[string, (h: AppHarness, id: string, to: DateSpec) => Promise<TaskResult>]>([
			["alone", (h, id, to) => move(h, id, "2027-03-28", to, "only")],
			["with every later one", (h, id, to) => move(h, id, "2027-03-28", to, "later")],
			["without naming the date", (h, id, to) => h.app.tasks.update(id, { scheduled: to })],
		])("#13: the same time on the night the clock skips it is no change: %s", async (_name, change) => {
			const h = await setup("2027-03-24T10:00:00.000Z");
			const { id } = await repeatingTask(h, weekly(["SU"], { time: "02:30", tz: "Europe/Berlin" }), "2027-03-28");
			const { state } = h.app.store;
			expect((await change(h, id, timed("2027-03-28", "02:30"))).changed).toBe(false);
			expect(h.app.store.state).toBe(state);
		});

		it("#13: a moved date done on its new day, reopened there and moved back is as if nothing happened", async () => {
			const { h, id } = await mondays();
			await move(h, id, "2026-10-05", timed("2026-10-07", "18:00"), "only");
			at(h, "2026-10-07");
			await h.app.recurrence.complete(id);
			expect(drawn(h, id, "2026-10-01", "2026-10-12")).toEqual(["2026-10-07T18:00 done", "2026-10-12T09:00 current"]);
			await h.app.recurrence.reopen(id, "2026-10-05");
			expect(shown(h, id)).toBe("2026-10-07T18:00");
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-05", "09:00"), "only"));
			expect(drawn(h, id, "2026-10-01", "2026-10-12")).toEqual(["2026-10-05T09:00 current", "2026-10-12T09:00"]);
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
		});

		it("#13: the day and time it already has writes nothing, moved or not", async () => {
			const { h, id } = await mondays();
			expect((await move(h, id, "2026-10-05", timed("2026-10-05", "09:00"), "only")).changed).toBe(false);
			await move(h, id, "2026-10-05", day("2026-10-07"), "only");
			const { state } = h.app.store;
			expect((await move(h, id, "2026-10-05", day("2026-10-07"), "only")).changed).toBe(false);
			expect(h.app.store.state).toBe(state);
		});

		it("#13: the days are those of the display zone, not of the repeat's zone", async () => {
			const h = await setup();
			// 23:00 in New York shows on the next day in Berlin: Tuesdays, from Oct 6.
			const { id } = await repeatingTask(h, weekly(["MO"], { time: "23:00", tz: "America/New_York" }), "2026-10-05");
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-12", "09:00"), "only"));
			await refused(h, move(h, id, "2026-10-05", timed("2026-10-13", "09:00"), "only"), "Not possible: the next one is on Oct 13.");
			await refused(h, move(h, id, "2026-10-12", timed("2026-10-12", "09:00"), "only"), "It has to stay after the date before it, Oct 12.");
		});

		it("#13: Undo after another edit takes back that edit first, then the move", async () => {
			const { h, id } = await mondays();
			const before = written(h);
			await move(h, id, "2026-10-05", day("2026-10-07"), "only");
			const mark = h.app.store.undoMark();
			const moved = written(h);
			await h.app.tasks.update(id, { title: "Gym class" });
			await h.app.tasks.update(id, { priority: 1 });
			expect(h.app.store.undoMark()).toBeGreaterThan(mark);
			await h.app.store.undo();
			await h.app.store.undo();
			expect(written(h)).toBe(moved);
			await h.app.store.undo();
			expect(written(h)).toBe(before);
		});
	});

	describe("this and all later dates", () => {
		// A weekly task on two days, made in the zone of its time with its first date done; the second goes to another day
		// with every later one. The repeat is then in the display zone, and the day that stays is the one it shows there.
		it.each<[string, Weekday[], string, string, string, string, DateSpec, Weekday[], string[]]>([
			// Tuesday and Thursday 01:00 in Berlin show on Monday and Wednesday 19:00 in New York.
			["shown the day before their own", ["TU", "TH"], "2026-10-06T01:00", "Europe/Berlin", "America/New_York", "2026-10-08", timed("2026-10-09", "19:00", "America/New_York"), ["MO", "FR"], ["2026-10-09", "2026-10-12", "2026-10-16"]],
			// Monday and Wednesday 23:00 in New York show on Tuesday and Thursday 05:00 in Berlin.
			["shown the day after their own", ["MO", "WE"], "2026-10-05T23:00", "America/New_York", "Europe/Berlin", "2026-10-07", timed("2026-10-10", "05:00"), ["TU", "SA"], ["2026-10-10", "2026-10-13", "2026-10-17"]],
			["in the display zone", ["TU", "TH"], "2026-10-06T19:00", "Europe/Berlin", "Europe/Berlin", "2026-10-08", timed("2026-10-09", "19:00"), ["TU", "FR"], ["2026-10-09", "2026-10-13", "2026-10-16"]],
		])("#349: a move keeps the other weekday of a repeat on the day it shows, %s", async (_name, weekdays, local, tz, zone, date, to, moved, shown) => {
			const h = await setup("2026-10-04T10:00:00.000Z");
			h.app.settings.zone = () => tz;
			const { id } = (await h.app.tasks.create({ title: "Gym", scheduled: { kind: "datetime", local, tz }, repeat: { rule: rule({ freq: "weekly", weekdays }) } })).task;
			await h.app.recurrence.complete(id);
			h.app.settings.zone = () => zone;
			h.clock.set("2026-10-07T10:00:00.000Z");
			expect(current(h, id)).toBe(date);
			const before = records(h, id);
			await move(h, id, date, to, "later");
			expect(task(h, id).recurrence?.versions).toMatchObject([{ rule: { weekdays: moved, time: wallClockOf((to as { local: string }).local), tz: zone } }]);
			const ctx = h.app.queryContext();
			expect(projectOccurrences(task(h, id), records(h, id), shown[0]!, shown.at(-1)!, ctx).map((o) => dateSpecDate(o.spec, zone))).toEqual(shown);
			expect(records(h, id)).toEqual(before);
		});

		const first = (h: AppHarness, id: string, n: number) => occurrencesBetween(task(h, id).recurrence!, "2026-09-01", "2029-01-01", "MO").slice(0, n);

		it.each<[string, RepeatRule, string, string, string[]]>([
			["one of several weekdays", weekly(["MO", "WE", "FR"]), "2026-10-05", "2026-10-06", ["2026-10-06", "2026-10-07", "2026-10-09", "2026-10-13"]],
			["Monday to Tuesday of every weekday", weekly(["MO", "TU", "WE", "TH", "FR"]), "2026-10-05", "2026-10-06", ["2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-12"]],
			["every Monday, a picked weekday, to Wednesday", weekly(["MO"]), "2026-10-05", "2026-10-07", ["2026-10-07", "2026-10-14"]],
			["every Monday, the weekday of the first date, to Wednesday", weekly(), "2026-10-05", "2026-10-07", ["2026-10-07", "2026-10-14"]],
			["an earlier day", weekly(["MO"]), "2026-10-05", "2026-10-03", ["2026-10-03", "2026-10-10"]],
			["over New Year", weekly(), "2026-12-28", "2027-01-01", ["2027-01-01", "2027-01-08"]],
			["every 3 days", rule({ interval: 3 }), "2026-10-05", "2026-10-06", ["2026-10-06", "2026-10-09", "2026-10-12"]],
			["every 2 weeks", weekly(["MO"], { interval: 2 }), "2026-10-05", "2026-10-14", ["2026-10-14", "2026-10-28"]],
			["yearly", rule({ freq: "yearly" }), "2026-10-05", "2026-10-07", ["2026-10-07", "2027-10-07"]],
			["monthly on a picked day", rule({ freq: "monthly", monthly: { kind: "day", day: 5 } }), "2026-10-05", "2026-10-07", ["2026-10-07", "2026-11-07"]],
			["the 31st, a picked day, to the last day of a shorter month", rule({ freq: "monthly", monthly: { kind: "day", day: 31 } }), "2027-01-31", "2027-02-28", ["2027-02-28", "2027-03-31", "2027-04-30"]],
			["the 31st, the day of the first date, to the last day of a shorter month", rule({ freq: "monthly" }), "2027-01-31", "2027-02-28", ["2027-02-28", "2027-03-31", "2027-04-30"]],
			["the 31st, the day of the first date, to another day", rule({ freq: "monthly" }), "2027-01-31", "2027-02-02", ["2027-02-02", "2027-03-02"]],
			["the 2nd Tuesday to the 2nd Wednesday", rule({ freq: "monthly", monthly: { kind: "nth", n: 2, weekday: "TU" } }), "2026-10-13", "2026-10-14", ["2026-10-14", "2026-11-11"]],
			["the last Friday to the last Thursday", rule({ freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }), "2026-10-30", "2026-10-29", ["2026-10-29", "2026-11-26"]],
		])("#13: %s: the repeat starts again on the new day, and a date change that names no date does the same", async (_name, r, date, to, expected) => {
			const h = await setup(`${date}T10:00:00.000Z`);
			const { id } = await repeatingTask(h, r, date);
			const result = await undoable(h, () => move(h, id, date, day(to), "later"));
			expect(result.reanchored).toEqual({ date: to, endCleared: false });
			expect(shown(h, id)).toBe(to);
			expect(first(h, id, expected.length)).toEqual(expected);
			expect(task(h, id).recurrence).toMatchObject({ anchor: to, anchoredAt: `${date}T10:00:00.000Z` });
			const named = task(h, id).recurrence;
			await h.app.store.undo();
			await h.app.tasks.update(id, { scheduled: day(to) });
			expect(task(h, id).recurrence).toEqual(named);
		});

		it.each(["2026-10-10", "2026-10-06"])("#13: with an older date still open, the moved date stays the current one when it moves again (to %s)", async (to) => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-09-28");
			await undoable(h, () => move(h, id, "2026-10-05", day("2026-10-08"), "later"));
			expect(shown(h, id)).toBe("2026-10-08");
			await undoable(h, () => move(h, id, "2026-10-08", day(to), "later"));
			expect(drawn(h, id, "2026-09-01", addDays(to, 7))).toEqual([`${to} current`, addDays(to, 7)]);
			at(h, to);
			await h.app.recurrence.complete(id);
			expect(drawn(h, id, "2026-09-01", addDays(to, 7))).toEqual([`${to} done`, `${addDays(to, 7)} current`]);
		});

		it("#13: a later change to a repeat that counts from completion takes over at once, and moving a date keeps it", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await h.app.recurrence.complete(id);
			await undoable(h, () => move(h, id, "2026-10-12", timed("2026-10-20", "09:00"), "later"));
			await h.app.recurrence.setRepeat(id, rule({ interval: 2, afterCompletion: true, time: "18:00", tz: "Europe/Berlin" }));
			at(h, "2026-10-06");
			await h.app.recurrence.complete(id);
			expect(shown(h, id)).toBe("2026-10-08T18:00");
			await undoable(h, () => move(h, id, "2026-10-08", timed("2026-10-09", "18:00"), "later"));
			expect(shown(h, id)).toBe("2026-10-09T18:00");
			at(h, "2026-10-09");
			await h.app.recurrence.complete(id);
			expect(drawn(h, id, "2026-10-01", "2026-10-31")).toEqual(["2026-10-05T09:00 done", "2026-10-09T18:00 done", "2026-10-11T18:00 current", "2026-10-20T18:00 done"]);
		});

		it.each(["2026-10-12", "2026-10-09"])("#13: counting from completion, postponed and done early twice, the next date has the last picked time (postponed to %s)", async (to) => {
			const h = await setup();
			const { id } = await repeatingTask(h, rule({ interval: 3, afterCompletion: true, ...at9 }), "2026-10-05");
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-10", "09:00"), "later"));
			at(h, "2026-10-06");
			await h.app.recurrence.complete(id);
			expect(shown(h, id)).toBe("2026-10-09T09:00");
			await undoable(h, () => move(h, id, "2026-10-09", timed(to, "18:00"), "later"));
			at(h, "2026-10-07");
			await h.app.recurrence.complete(id);
			// Done on Oct 7, but Oct 10 is done already: the one after it.
			expect(shown(h, id)).toBe("2026-10-13T18:00");
		});

		it("#13: a day done ahead of time keeps its day and time when the next date moves before it", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await move(h, id, "2026-10-05", timed("2026-10-07", "09:00"), "later");
			await h.app.recurrence.complete(id);
			await undoable(h, () => h.app.tasks.update(id, { scheduled: timed("2026-10-06", "18:00") }));
			expect(drawn(h, id, "2026-10-01", "2026-10-14")).toEqual(["2026-10-06T18:00 current", "2026-10-07T09:00 done", "2026-10-13T18:00"]);
		});

		it.each([
			["2026-10-16", ["2026-10-05 done", "2026-10-07 done", "2026-10-16 current", "2026-10-21 done", "2026-10-23", "2026-10-30"]],
			["2026-10-22", ["2026-10-05 done", "2026-10-07 done", "2026-10-21 done", "2026-10-22 current", "2026-10-29"]],
		])("#13: a day done and reopened moves to %s after the repeat stopped counting from completion: no date appears that never existed", async (to, expected) => {
			const h = await setup();
			const { id } = await repeatingTask(h, rule({ interval: 2, afterCompletion: true }), "2026-10-05");
			await h.app.recurrence.complete(id);
			at(h, "2026-10-10");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.setRepeat(id, weekly(["WE"]));
			at(h, "2026-10-14");
			await h.app.recurrence.complete(id);
			at(h, "2026-10-21");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.reopen(id, "2026-10-14");
			expect(shown(h, id)).toBe("2026-10-14");
			await undoable(h, () => move(h, id, "2026-10-14", day(to), "later"));
			expect(drawn(h, id, "2026-10-01", "2026-10-31")).toEqual(expected);
		});

		it("#13: moved past the end date it keeps its date, and the end is removed and reported", async () => {
			const h = await setup("2026-10-26T10:00:00.000Z");
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05", { kind: "date", date: "2026-10-26" });
			expect((await undoable(h, () => move(h, id, "2026-10-26", day("2026-10-28"), "later"))).reanchored).toEqual({ date: "2026-10-28", endCleared: true });
			expect(task(h, id).recurrence?.end).toEqual({ kind: "never" });
			expect(shown(h, id)).toBe("2026-10-28");
			expect(await h.app.recurrence.endExhaustedSeries()).toBe(0);
		});

		it.each([
			["none done", 0, ["2026-10-07 current", "2026-10-14", "2026-10-21"]],
			["the first one done", 1, ["2026-09-21 done", "2026-10-07 current", "2026-10-14"]],
		])("#13: a count end keeps the times that were not done, and the missed days before the change use none up: %s", async (_name, count, expected) => {
			const h = await setup("2026-09-21T10:00:00.000Z");
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-09-21", { kind: "count", count: 3 });
			for (let i = 0; i < count; i++) await h.app.recurrence.complete(id);
			at(h, "2026-10-05");
			await undoable(h, () => move(h, id, "2026-10-05", day("2026-10-07"), "later"));
			expect(remainingCount(task(h, id).recurrence!, records(h, id))).toBe(3 - count);
			expect(drawn(h, id, "2026-09-01", "2026-12-31")).toEqual(expected);
		});

		it("#13: the rule chosen last goes on from the new day, not the one the moved date still had", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			at(h, "2026-10-08");
			await h.app.recurrence.setRepeat(id, weekly(["FR"], at9));
			expect(shown(h, id)).toBe("2026-10-05T09:00");
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-08", "09:00"), "later"));
			expect(shown(h, id)).toBe("2026-10-08T09:00");
			// Fridays by now: one picked weekday becomes the new one, whatever weekday the moved date had.
			expect(first(h, id, 3)).toEqual(["2026-10-08", "2026-10-15", "2026-10-22"]);
			expect(task(h, id).recurrence?.versions).toHaveLength(1);
		});

		it.each<[string, (h: AppHarness, id: string, to: DateSpec) => Promise<unknown>]>([
			["named", (h, id, to) => move(h, id, "2026-10-12", to, "later")],
			["not named", (h, id, to) => h.app.tasks.update(id, { scheduled: to })],
		])("#13: a new time on the same day leaves the day already done today at its own time (the date %s)", async (_name, change) => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await h.app.recurrence.complete(id);
			await undoable(h, () => change(h, id, timed("2026-10-12", "18:00")) as Promise<TaskResult>);
			expect(drawn(h, id, "2026-10-01", "2026-10-19")).toEqual(["2026-10-05T09:00 done", "2026-10-12T18:00 current", "2026-10-19T18:00"]);
			expect(task(h, id).recurrence?.anchor).toBe("2026-10-05");
		});

		it("#13: a note stays on its own day, all day, and no open date the repeat lost keeps a move", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await h.app.tasks.linkNote(id, "Plan.md", "2026-10-05");
			await move(h, id, "2026-10-05", timed("2026-10-06", "09:00"), "only");
			await move(h, id, "2026-10-12", timed("2026-10-13", "09:00"), "only");
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-07", "18:00"), "later"));
			expect([...h.app.store.state.occurrenceOverrides.values()]).toMatchObject([{ occurrenceDate: "2026-10-05", note: { path: "Plan.md" } }]);
			expect(own(h, id, "2026-10-05")).not.toHaveProperty("movedTo");
			expect(drawn(h, id, "2026-10-01", "2026-10-15")).toEqual(["2026-10-05 noted", "2026-10-07T18:00 current", "2026-10-14T18:00"]);
		});

		it("#13: moved onto a day of the repeat that was itself moved away, it lands on that day", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO", "WE", "FR"]), "2026-10-05");
			await move(h, id, "2026-10-09", day("2026-10-10"), "only");
			await undoable(h, () => move(h, id, "2026-10-05", day("2026-10-09"), "later"));
			expect(drawn(h, id, "2026-10-01", "2026-10-14")).toEqual(["2026-10-09 current", "2026-10-12", "2026-10-14"]);
		});

		it("#13: moved onto the day an earlier date was moved to and done, it is the current one there", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await h.app.recurrence.complete(id);
			await move(h, id, "2026-10-12", day("2026-10-08"), "only");
			at(h, "2026-10-08");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.setRepeat(id, rule());
			await undoable(h, () => h.app.tasks.update(id, { scheduled: day("2026-10-08") }));
			expect(drawn(h, id, "2026-10-01", "2026-10-10")).toEqual(["2026-10-05 done", "2026-10-08 current", "2026-10-09", "2026-10-10", "2026-10-08 done"]);
		});

		it("#13: a coming date that was moved to an earlier day than the new one goes back to its own day, so the moved date is the current one", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, rule({ interval: 7 }), "2026-10-05");
			await move(h, id, "2026-10-12", day("2026-10-08"), "only");
			await h.app.recurrence.setRepeat(id, rule());
			await undoable(h, () => move(h, id, "2026-10-05", day("2026-10-09"), "later"));
			expect(drawn(h, id, "2026-10-01", "2026-10-12")).toEqual(["2026-10-09 current", "2026-10-10", "2026-10-11", "2026-10-12"]);
		});

		it.each([
			["its own time", "09:00"],
			["another time", "18:00"],
		])("#13: a date moved ahead and current, back on its own day at %s, stays the current one with an older date open", async (_name, time) => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await move(h, id, "2026-10-12", timed("2026-10-10", "09:00"), "only");
			at(h, "2026-10-10");
			expect(shown(h, id)).toBe("2026-10-10T09:00");
			await undoable(h, () => h.app.tasks.update(id, { scheduled: timed("2026-10-12", time) }));
			expect(shown(h, id)).toBe(`2026-10-12T${time}`);
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
		});

		it("#13: the days done before it stay as they were and are no longer reopened", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await h.app.recurrence.complete(id);
			at(h, "2026-10-19");
			await undoable(h, () => move(h, id, "2026-10-19", timed("2026-10-21", "18:00"), "later"));
			expect(drawn(h, id, "2026-10-01", "2026-10-31")).toEqual(["2026-10-05T09:00 done", "2026-10-21T18:00 current", "2026-10-28T18:00"]);
			expect(h.app.recurrence.canReopen(id, "2026-10-05")).toBe(false);
		});

		it("#13: a day done ahead of time does not hide the new dates", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.complete(id);
			await h.app.recurrence.reopen(id, "2026-10-05");
			await undoable(h, () => move(h, id, "2026-10-05", day("2026-10-13"), "later"));
			at(h, "2026-10-13");
			expect(shown(h, id)).toBe("2026-10-13");
		});

		it("#13: the new day is taken in the zone it is given in", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await undoable(h, () => move(h, id, "2026-10-05", timed("2026-10-06", "20:00", "America/New_York"), "later"));
			expect(drawn(h, id, "2026-10-01", "2026-10-14")).toEqual(["2026-10-06T20:00 current", "2026-10-13T20:00"]);
			// 20:00 in New York is 02:00 the next day in Berlin.
			expect(h.app.recurrence.moveChoices(id, "2026-10-13", timed("2026-10-07", "09:00")).only).toBe("It has to stay after the date before it, Oct 7.");
		});

		it("#13: a rule or time changed afterwards counts from the new date, and the picker's copy of the rule is no change", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(null, { interval: 2 }), "2026-10-05");
			await move(h, id, "2026-10-05", day("2026-10-14"), "later");
			expect((await h.app.recurrence.setRepeat(id, weekly(["WE"], { interval: 2 }))).wrote).toBe(false);
			await h.app.tasks.update(id, { scheduled: timed("2026-10-14", "18:00") });
			expect(first(h, id, 3)).toEqual(["2026-10-14", "2026-10-28", "2026-11-11"]);
			await h.app.recurrence.setRepeat(id, rule({ interval: 5 }));
			expect(first(h, id, 3)).toEqual(["2026-10-14", "2026-10-19", "2026-10-24"]);
		});

		it.each<[string, (h: AppHarness, id: string, to: DateSpec) => Promise<TaskResult>]>([
			["named", (h, id, to) => move(h, id, "2026-10-12", to, "later")],
			["not named", (h, id, to) => h.app.tasks.update(id, { scheduled: to })],
		])("#13: a new time on the same day leaves a missed date on the day it was moved to (the date %s), a new day takes it away", async (_name, change) => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await move(h, id, "2026-10-05", timed("2026-10-07", "09:00"), "only");
			at(h, "2026-10-12");
			await undoable(h, () => change(h, id, timed("2026-10-12", "18:00")));
			expect(drawn(h, id, "2026-10-01", "2026-10-19")).toEqual(["2026-10-07T09:00 missed", "2026-10-12T18:00 current", "2026-10-19T18:00"]);
			await undoable(h, () => change(h, id, timed("2026-10-13", "18:00")));
			expect(drawn(h, id, "2026-10-01", "2026-10-20")).toEqual(["2026-10-13T18:00 current", "2026-10-20T18:00"]);
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
		});

		it("#13: a changed rule puts the coming dates it still has back on their own days; the current, missed and done ones keep theirs, and a changed end moves nothing", async () => {
			const h = await setup("2026-09-28T10:00:00.000Z");
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-09-28");
			await move(h, id, "2026-09-28", timed("2026-09-30", "09:00"), "only");
			at(h, "2026-10-05");
			await move(h, id, "2026-10-05", timed("2026-10-07", "09:00"), "only");
			await h.app.recurrence.complete(id);
			for (const date of ["2026-10-12", "2026-10-19", "2026-10-26"]) await move(h, id, date, timed(addDays(date, 1), "09:00"), "only");
			const moved = () => [...h.app.store.state.occurrenceOverrides.values()].map((o) => o.occurrenceDate).sort();
			const all = ["2026-09-28", "2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26"];
			for (const end of [{ kind: "count", count: 9 }, { kind: "date", date: "2026-10-13" }, { kind: "never" }] as const) {
				await h.app.recurrence.setRepeat(id, weekly(["MO"], at9), undefined, end);
				expect(moved(), end.kind).toEqual(all);
			}
			const before = written(h);
			await h.app.recurrence.setRepeat(id, weekly(["MO", "FR"], at9), "2026-10-26");
			expect(moved()).toEqual(all.slice(0, 4));
			await h.app.store.undo();
			expect(written(h)).toBe(before);
			await h.app.recurrence.setRepeat(id, weekly(["MO", "FR"], at9));
			expect(moved()).toEqual(all.slice(0, 3));
			expect(drawn(h, id, "2026-09-28", "2026-10-19")).toEqual(["2026-09-30T09:00 missed", "2026-10-07T09:00 done", "2026-10-09T09:00 current", "2026-10-13T09:00", "2026-10-16T09:00", "2026-10-19T09:00"]);
		});

		it("#13: a changed rule of a stopped repeat keeps the move of the date it stopped on", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await move(h, id, "2026-10-05", day("2026-10-07"), "only");
			await h.app.recurrence.stop(id);
			await h.app.recurrence.setRepeat(id, weekly(["MO", "FR"]));
			expect(drawn(h, id, "2026-10-01", "2026-10-09")).toEqual(["2026-10-07 current", "2026-10-09"]);
		});

		it("#13: starting again, the repeat clears the move of a coming date onto the new day, and a done day keeps its own", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO", "WE", "FR"]), "2026-10-05");
			await move(h, id, "2026-10-05", day("2026-10-06"), "only");
			await h.app.recurrence.complete(id);
			await move(h, id, "2026-10-09", day("2026-10-08"), "only");
			await h.app.tasks.update(id, { scheduled: day("2026-10-08") });
			expect([...h.app.store.state.occurrenceOverrides.values()].map((o) => o.occurrenceDate)).toEqual(["2026-10-05"]);
			expect(drawn(h, id, "2026-10-01", "2026-10-09")).toEqual(["2026-10-06 done", "2026-10-08 current", "2026-10-09"]);
		});

		it("#13: a removed move does not come back when a later rule gives its date again", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await move(h, id, "2026-10-12", day("2026-10-14"), "only");
			const before = written(h);
			await h.app.recurrence.setRepeat(id, weekly(["TU"]));
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
			await h.app.store.undo();
			expect(written(h)).toBe(before);
			await h.app.recurrence.setRepeat(id, weekly(["TU"]));
			await h.app.recurrence.setRepeat(id, weekly(["MO"]));
			expect(drawn(h, id, "2026-10-01", "2026-10-14")).toEqual(["2026-10-05 current", "2026-10-12"]);
		});

		it.each<[string, RepeatRule]>([
			["daily", rule({ interval: 2 })],
			["one weekday, that of the first date", weekly()],
			["one picked weekday", weekly(["MO"], { interval: 2 })],
			["a day of the month", rule({ freq: "monthly", monthly: { kind: "day", day: 5 } })],
			["the day of the first date", rule({ freq: "monthly" })],
			["yearly", rule({ freq: "yearly" })],
			["counting from completion", rule({ interval: 3, afterCompletion: true })],
		])("#13: moved twice it is as if moved once to the last day: %s", async (_name, r) => {
			await fc.assert(
				// Days up to the 28th: a day of the month that a month is too short for falls on its last day.
				fc.property(fc.integer({ min: 1, max: 23 }), fc.integer({ min: 1, max: 23 }), async (a, b) => {
					const h = await setup();
					const { id } = await repeatingTask(h, r, "2026-10-05");
					const [between, last] = [addDays("2026-10-05", a), addDays("2026-10-05", b)];
					await h.app.tasks.update(id, { scheduled: day(last) });
					const once = task(h, id).recurrence;
					await h.app.store.undo();
					await h.app.tasks.update(id, { scheduled: day(between) });
					await h.app.tasks.update(id, { scheduled: day(last) });
					expect(task(h, id).recurrence).toEqual(once);
				}),
				{ numRuns: 15 },
			);
		});

		it("#13: whatever is done, skipped, reopened, moved, waited for or edited: done days stay, a move lands and misses nothing, and Undo puts everything back", async () => {
			const weekday = fc.constantFrom<Weekday>("MO", "TU", "WE", "TH", "FR", "SA", "SU");
			const times = fc.constantFrom({ time: null, tz: null }, at9, { time: "23:00", tz: "America/New_York" });
			const rules = fc
				.oneof(
					fc.integer({ min: 1, max: 5 }).map((interval) => rule({ interval })),
					fc.integer({ min: 1, max: 5 }).map((interval) => rule({ interval, afterCompletion: true })),
					fc.record({ interval: fc.integer({ min: 1, max: 2 }), weekdays: fc.option(fc.uniqueArray(weekday, { minLength: 1 }), { nil: null }) }).map((r) => rule({ freq: "weekly", ...r })),
					fc.record({ monthly: fc.oneof(fc.constant(null), fc.constant({ kind: "lastDay" as const }), fc.integer({ min: 1, max: 31 }).map((d) => ({ kind: "day" as const, day: d })), fc.record({ kind: fc.constant("nth" as const), n: fc.constantFrom(1, 2, 3, 4, -1) as fc.Arbitrary<1>, weekday })) }).map((r) => rule({ freq: "monthly", ...r })),
					fc.constant(rule({ freq: "yearly" })),
				)
				.chain((r) => times.map((t) => ({ ...r, ...t })));
			const ends = fc.oneof({ weight: 3, arbitrary: fc.constant({ kind: "never" as const }) }, fc.integer({ min: 1, max: 6 }).map((count) => ({ kind: "count" as const, count })), fc.integer({ min: 0, max: 60 }).map((n) => ({ kind: "date" as const, date: addDays("2026-10-05", n) })));
			const offset = fc.integer({ min: -4, max: 20 });
			const steps = fc.array(
				fc.oneof(
					fc.record({ what: fc.constantFrom("complete" as const, "skip" as const, "reopen" as const), pick: fc.nat({ max: 5 }), offset: fc.constant(0), time: fc.constant(null) }),
					fc.record({ what: fc.constant("wait" as const), days: fc.integer({ min: 1, max: 12 }) }),
					fc.record({ what: fc.constant("rule" as const), rule: rules }),
					fc.record({ what: fc.constantFrom("only" as const, "later" as const, "later" as const, "schedule" as const), pick: fc.nat({ max: 3 }), offset, time: fc.constantFrom(null, "07:00", "18:00") }),
				),
				{ minLength: 1, maxLength: 12 },
			);
			await fc.assert(
				fc.property(rules, ends, steps, async (r, end, list) => {
					const h = await setup();
					const { id } = await plainTask(h, day("2026-10-05"));
					try {
						await h.app.recurrence.setRepeat(id, r, undefined, end);
					} catch (e) {
						expect(e).toMatchObject({ code: "InvalidValue", message: ENDS_BEFORE });
						return;
					}
					let today = "2026-10-05";
					let minute = 0;
					const tick = () => h.clock.set(`${today}T10:${String(++minute).padStart(2, "0")}:00.000Z`);
					const settled = new Map<string, DateSpec>();
					const ctx = () => h.app.queryContext();
					const specOf = (date: string) => occurrenceSpec(task(h, id), date, ctx(), records(h, id));
					const missed = () => projectOccurrences(task(h, id), records(h, id), "2026-09-01", "2027-12-31", ctx()).filter((o) => o.kind === "missed").map((o) => o.date);
					/** Runs a write, checks that Undo restores everything, and runs it again; false when it is refused for a reason that matches `reasons`, or changes nothing. */
					const write = async (run: () => Promise<unknown>, reasons?: RegExp): Promise<boolean> => {
						const before = written(h);
						const mark = h.app.store.undoMark();
						try {
							await run();
						} catch (e) {
							if (!(e instanceof DomainError) || e.code !== "InvalidValue" || reasons?.test(e.message) !== true) throw e;
							expect(written(h)).toBe(before);
							return false;
						}
						if (h.app.store.undoMark() === mark) return false;
						await h.app.store.undo();
						expect(written(h)).toBe(before);
						await run();
						return true;
					};
					for (const step of list) {
						tick();
						const cur = current(h, id);
						if (cur === null || task(h, id).status === "completed") return;
						if (step.what === "wait") {
							today = addDays(today, step.days);
							tick();
						} else if (step.what === "complete" || step.what === "skip") {
							const dates = [cur, ...missed()];
							const date = dates[step.pick % dates.length]!;
							const due = specOf(date);
							if (await write(() => h.app.recurrence[step.what === "skip" ? "skip" : "complete"](id, date))) settled.set(date, due);
						} else if (step.what === "reopen") {
							const date = [...settled.keys()][step.pick];
							if (date !== undefined && (await write(() => h.app.recurrence.reopen(id, date), /cannot be reopened|before the series' start|no longer repeats on that date/u))) settled.delete(date);
						} else if (step.what === "rule") await write(() => h.app.recurrence.setRepeat(id, step.rule), new RegExp(ENDS_BEFORE, "u"));
						else {
							const coming = projectOccurrences(task(h, id), records(h, id), today, "2027-12-31", ctx()).filter((o) => o.kind === "future").map((o) => o.date);
							const date = step.what === "only" ? ([cur, ...coming][step.pick] ?? cur) : cur;
							const target = addDays(step.what === "only" ? date : today, step.offset);
							const to: DateSpec = step.time === null ? day(target) : timed(target, step.time);
							const missedDays = () => missed().map((d) => [d, specOf(d)] as const);
							const before = missedDays();
							const isMoved = own(h, id, date)?.movedTo !== undefined;
							// A date that counts from completion starts the repeat again, even at a new time alone.
							const isFromCompletion = ruleAt(task(h, id).recurrence!, date).afterCompletion;
							// 23:00 in New York shows on the day after its own, so there the day with the date's number is another day.
							const showsLater = (d: string) => ruleAt(task(h, id).recurrence!, d).tz === "America/New_York";
							const isAway = showsLater(date);
							const isOwnDay = target === date && !isAway;
							const dayOf = (d: string) => dateSpecDate(specOf(d), "Europe/Berlin");
							// A done day is taken as its own, as the day it was due and as the one it had before it was moved.
							const isTaken = settled.has(target) || [...settled.keys()].some((d) => dayOf(d) === target || (showsLater(d) && addDays(d, 1) === target));
							const tooEarly = isTaken ? /^It has to stay after|^That date is already completed or skipped\.$/u : /^It has to stay after/u;
							const earlier = [...settled.keys(), ...missed()].filter((d) => d < date).sort().at(-1);
							const write1 = (reasons?: RegExp) => write(() => (step.what === "schedule" ? h.app.tasks.update(id, { scheduled: to }) : move(h, id, date, to, step.what === "only" ? "only" : "later")), reasons);
							if (step.what === "only") {
								// Onto a day done or skipped before is refused as well, and only then for that reason.
								const refusals = isTaken ? /^It has to stay after|^Not possible: the next one|^That date is already completed or skipped\.$/u : /^It has to stay after|^Not possible: the next one/u;
								if (await write1(refusals)) expect(specOf(date)).toEqual(to);
							} else if (step.what === "schedule" && isMoved && dayOf(date) === target) {
								// Moved alone before: a new time changes that date alone.
								const { recurrence } = task(h, id);
								await write1();
								expect(task(h, id).recurrence).toEqual(recurrence);
								expect(h.app.effectiveSchedule(task(h, id))).toEqual(to);
							} else if (!isOwnDay && settled.has(target)) expect(await write1(/^That date is already completed or skipped\.$|^In New York time \w+ \d+ is already completed or skipped\.$/u)).toBe(false);
							else if (step.what === "later" && !isOwnDay && earlier !== undefined && target <= dayOf(earlier)) expect(await write1(tooEarly)).toBe(false);
							else if (await write1(isTaken || step.what === "later" ? tooEarly : undefined)) {
								expect(task(h, id)).toMatchObject({ status: "open", recurrence: { endedAt: null } });
								// A new time alone: nothing before it changes.
								if (isOwnDay && !isMoved && !isFromCompletion) expect(missedDays().filter(([d]) => d < date)).toEqual(before.filter(([d]) => d < date));
								if (target < today) continue;
								expect(h.app.effectiveSchedule(task(h, id))).toEqual(to);
								expect(missed().filter((d) => !before.some(([b]) => b === d))).toEqual([]);
								// The next date has the picked time too. A reopened day from before comes back as it was.
								tick();
								const done = current(h, id)!;
								await h.app.recurrence.complete(id);
								const next = current(h, id);
								if (next !== null && next > done && own(h, id, next)?.movedTo === undefined) {
									const spec = specOf(next);
									expect(spec.kind === "date" ? null : wallClockOf(spec.local)).toBe(step.time);
								}
								await h.app.store.undo();
							}
						}
						for (const [date, due] of settled) expect(specOf(date)).toEqual(due);
						expect(records(h, id).map((x) => x.occurrenceDate).sort()).toEqual([...settled.keys()].sort());
					}
				}),
				{ numRuns: 200 },
			);
		}, 60_000);
	});

	// Dates of a series are days in the zone of its time, which the app can show a day before or after. A move by one day
	// can then put a date on the day that has its own number. It is a move like any other: the user sees what a repeat in
	// the zone of the app, or without a time, shows for the same move.
	describe("a repeat from another zone, moved by one day", () => {
		const [NEW_YORK, BERLIN] = ["America/New_York", "Europe/Berlin"];
		interface Shape {
			/** The zone of the app, and the first date as it shows there. */
			zone: string;
			first: string;
			weekdays: Weekday[] | null;
			/** The same first date and weekdays in the zone of the time. */
			away: { first: DateSpec; weekdays: Weekday[] | null };
		}
		// 01:00 in Berlin shows at 19:00 of the day before in New York, 23:00 in New York at 05:00 of the day after in Berlin.
		const before = (first: string, weekdays: Weekday[] | null, own: string, days: Weekday[] | null): Shape => ({ zone: NEW_YORK, first, weekdays, away: { first: timedIn(`${own}T01:00`, BERLIN), weekdays: days } });
		const after = (first: string, weekdays: Weekday[] | null, own: string, days: Weekday[] | null): Shape => ({ zone: BERLIN, first, weekdays, away: { first: timedIn(`${own}T23:00`, NEW_YORK), weekdays: days } });
		const REPEATS = ["from another zone", "in the zone of the app", "all day"] as const;
		const PREVIOUS = ["missed", "done", "skipped"] as const;

		/** The repeat with its first date missed, done or skipped, on the day (15:00 UTC) its second date shows; `to` is what a day is entered as. */
		async function started({ zone, first, weekdays, away }: Shape, repeats: (typeof REPEATS)[number], previous: (typeof PREVIOUS)[number], today: string) {
			const h = await setup(`${addDays(first.slice(0, 10), -1)}T15:00:00.000Z`);
			h.app.settings.zone = () => zone;
			const isAway = repeats === "from another zone";
			const scheduled = isAway ? away.first : repeats === "all day" ? day(first.slice(0, 10)) : timedIn(first, zone);
			const days = isAway ? away.weekdays : weekdays;
			const { id } = (await h.app.tasks.create({ title: "Gym", scheduled, repeat: { rule: days === null ? rule() : weekly(days) } })).task;
			if (previous !== "missed") await h.app.recurrence[previous === "done" ? "complete" : "skip"](id);
			h.clock.set(`${today}T15:00:00.000Z`);
			const to = (date: string) => (repeats === "all day" ? day(date) : timedIn(`${date}T${wallClockOf(first)}`, zone));
			/** What the app shows from the first date to `last`, by day. */
			const seen = (last: string) =>
				projectOccurrences(task(h, id), records(h, id), addDays(first.slice(0, 10), -2), addDays(last, 2), h.app.queryContext())
					.filter((o) => dateSpecDate(o.spec, zone) <= last)
					.map((o) => {
						if (o.spec.kind === "datetime") expect(dateSpecDisplayLocal(o.spec, zone)!.slice(10)).toBe(first.slice(10));
						return `${dateSpecDate(o.spec, zone)}${o.kind === "future" ? "" : ` ${o.kind}`}`;
					})
					.sort();
			return { h, id, to, seen };
		}

		const MOVES: [string, Shape, string, string, string[]][] = [
			["every day, on to the next day", before("2026-10-05T19:00", null, "2026-10-06", null), "2026-10-06", "2026-10-07", ["2026-10-07 current", "2026-10-08", "2026-10-09"]],
			["two weekdays, on to the next day", before("2026-10-05T19:00", ["MO", "WE"], "2026-10-06", ["TU", "TH"]), "2026-10-07", "2026-10-08", ["2026-10-08 current", "2026-10-12", "2026-10-15", "2026-10-19"]],
			["three weekdays, on to the next day", before("2026-10-05T19:00", ["MO", "WE", "FR"], "2026-10-06", ["TU", "TH", "SA"]), "2026-10-07", "2026-10-08", ["2026-10-08 current", "2026-10-09", "2026-10-12", "2026-10-15", "2026-10-16"]],
			["two weekdays, back to the day before", after("2026-10-06T05:00", ["TU", "TH"], "2026-10-05", ["MO", "WE"]), "2026-10-08", "2026-10-07", ["2026-10-07 current", "2026-10-13", "2026-10-14", "2026-10-20"]],
			["three weekdays, back to the day before", after("2026-10-06T05:00", ["TU", "TH", "SA"], "2026-10-05", ["MO", "WE", "FR"]), "2026-10-08", "2026-10-07", ["2026-10-07 current", "2026-10-10", "2026-10-13", "2026-10-14", "2026-10-17"]],
			// The clocks change on Oct 25 in Berlin and on Nov 1 in New York: between them the two are an hour closer.
			["two weekdays, on to the next day, in the week between two clock changes", before("2026-10-26T20:00", ["MO", "WE"], "2026-10-27", ["TU", "TH"]), "2026-10-28", "2026-10-29", ["2026-10-29 current", "2026-11-02", "2026-11-05", "2026-11-09"]],
			["two weekdays, back to the day before, in the week between two clock changes", after("2026-10-27T04:00", ["TU", "TH"], "2026-10-26", ["MO", "WE"]), "2026-10-29", "2026-10-28", ["2026-10-28 current", "2026-11-03", "2026-11-04", "2026-11-10"]],
		];
		it.each(MOVES.flatMap(([name, ...rest]) => REPEATS.flatMap((repeats) => PREVIOUS.map((previous) => [name, repeats, previous, ...rest] as const))))(
			"#349: %s, with every later date: a repeat %s, the date before it %s",
			async (_name, repeats, previous, shape, today, target, expected) => {
				const { h, id, to, seen } = await started(shape, repeats, previous, today);
				const date = current(h, id)!;
				await undoable(h, () => move(h, id, date, to(target), "later"));
				// The dates missed before the new day are gone; those done or skipped stay.
				const past = previous === "missed" ? [] : [`${shape.first.slice(0, 10)} ${previous}`];
				expect(seen(expected.at(-1)!.slice(0, 10))).toEqual([...past, ...expected]);
			},
		);

		// Every day, the first two dates missed and today's done: tomorrow's goes on to the day after. No date before it is left.
		it.each(REPEATS)("#349: tomorrow's date of a daily repeat goes to the day after with every later one, today's stays done: a repeat %s", async (repeats) => {
			const { h, id, to, seen } = await started(before("2026-10-04T19:00", null, "2026-10-05", null), repeats, "missed", "2026-10-06");
			await h.app.recurrence.complete(id);
			expect(seen("2026-10-07")).toEqual(["2026-10-04 missed", "2026-10-05 missed", "2026-10-06 done", "2026-10-07 current"]);
			await undoable(h, () => move(h, id, current(h, id)!, to("2026-10-08"), "later"));
			expect(seen("2026-10-09")).toEqual(["2026-10-06 done", "2026-10-08 current", "2026-10-09"]);
		});

		// Alone, the date goes there and the repeat stays as it is, the date before it included.
		const ALONE: [string, Shape, string, string, string[]][] = [
			["on to the next day", before("2026-10-05T19:00", ["MO", "WE"], "2026-10-06", ["TU", "TH"]), "2026-10-07", "2026-10-08", ["2026-10-08 current", "2026-10-12", "2026-10-14"]],
			["back to the day before", after("2026-10-06T05:00", ["TU", "TH"], "2026-10-05", ["MO", "WE"]), "2026-10-08", "2026-10-07", ["2026-10-07 current", "2026-10-13", "2026-10-15"]],
		];
		it.each(ALONE.flatMap(([name, ...rest]) => REPEATS.flatMap((repeats) => PREVIOUS.map((previous) => [name, repeats, previous, ...rest] as const))))(
			"#349: one date alone, %s: a repeat %s, the date before it %s",
			async (_name, repeats, previous, shape, today, target, expected) => {
				const { h, id, to, seen } = await started(shape, repeats, previous, today);
				const date = current(h, id)!;
				const { recurrence } = task(h, id);
				await undoable(h, () => move(h, id, date, to(target), "only"));
				expect(task(h, id).recurrence).toEqual(recurrence);
				expect(seen(expected.at(-1)!.slice(0, 10))).toEqual([`${shape.first.slice(0, 10)} ${previous}`, ...expected]);
			},
		);

		it.each(REPEATS.flatMap((repeats) => PREVIOUS.map((previous) => [repeats, previous] as const)))("#349: a date cannot move back onto the day of the one before it: a repeat %s, the date before it %s", async (repeats, previous) => {
			const { h, id, to } = await started(after("2026-10-06T05:00", null, "2026-10-05", null), repeats, previous, "2026-10-07");
			const date = current(h, id)!;
			const past = "It has to stay after the date before it, Oct 6.";
			const reasons = { only: past, later: previous === "missed" ? past : "That date is already completed or skipped." };
			expect(h.app.recurrence.moveChoices(id, date, to("2026-10-06"))).toMatchObject(reasons);
			for (const scope of ["only", "later"] as const) await refused(h, move(h, id, date, to("2026-10-06"), scope), reasons[scope]);
		});

		// The same after the Monday date was moved to Tuesday 19:00 alone and done: it still counts as the Monday too, and its
		// own number in Berlin, Oct 6, is no day it was on. The Thursday can go to the Wednesday, not to the Tuesday.
		it.each(REPEATS)("#349: a date can move alone to the day after the one before it, which was moved and done: a repeat %s", async (repeats) => {
			const { h, id, to, seen } = await started(before("2026-10-06T19:00", ["TU", "FR"], "2026-10-07", ["WE", "SA"]), repeats, "missed", "2026-10-06");
			await move(h, id, current(h, id)!, to("2026-10-05"), "only");
			await h.app.recurrence.complete(id);
			h.clock.set("2026-10-09T15:00:00.000Z");
			await refused(h, move(h, id, current(h, id)!, to("2026-10-06"), "only"), "It has to stay after the date before it, Oct 6.");
			await undoable(h, () => move(h, id, current(h, id)!, to("2026-10-07"), "only"));
			expect(seen("2026-10-13")).toEqual(["2026-10-05 done", "2026-10-07 current", "2026-10-13"]);
		});

		// The Thursday goes back to the Tuesday between them with every later date. That Tuesday is free, but the repeat would
		// start on it as Oct 6, the date in Berlin that shows on the Monday and is done.
		it("#349: a free day whose number is that of a done date in the zone of the repeat is refused with that reason", async () => {
			const { h, id, to } = await started(before("2026-10-05T19:00", ["MO", "TH"], "2026-10-06", ["TU", "FR"]), "from another zone", "done", "2026-10-08");
			const reason = "In Berlin time Oct 6 is already completed or skipped.";
			expect(h.app.recurrence.moveChoices(id, current(h, id)!, to("2026-10-06"))).toMatchObject({ only: null, later: reason });
			await refused(h, move(h, id, current(h, id)!, to("2026-10-06"), "later"), reason);
			await refused(h, h.app.tasks.update(id, { scheduled: to("2026-10-06") }), reason);
		});

		// That date was moved to the Wednesday alone and done there: the reason still names the zone of the repeat.
		it("#349: the reason names the zone of the repeat, also when the done date was moved", async () => {
			const { h, id, to } = await started(before("2026-10-05T19:00", ["MO", "TH"], "2026-10-06", ["TU", "FR"]), "from another zone", "missed", "2026-10-05");
			await move(h, id, current(h, id)!, to("2026-10-07"), "only");
			await h.app.recurrence.complete(id);
			await refused(h, move(h, id, current(h, id)!, to("2026-10-06"), "later"), "In Berlin time Oct 6 is already completed or skipped.");
		});

		// Every Tuesday and Friday 01:00 in Berlin shows on Monday and Thursday in New York. The Thursday goes back to the
		// Tuesday between them, which has the number of the Berlin day of the Monday date: it is free, that date shows on Monday.
		it.each(REPEATS.flatMap((repeats) => PREVIOUS.map((previous) => [repeats, previous] as const)))("#349: a date can move alone to the day after the one before it: a repeat %s, the date before it %s", async (repeats, previous) => {
			const { h, id, to, seen } = await started(before("2026-10-05T19:00", ["MO", "TH"], "2026-10-06", ["TU", "FR"]), repeats, previous, "2026-10-08");
			await undoable(h, () => move(h, id, current(h, id)!, to("2026-10-06"), "only"));
			expect(seen("2026-10-12")).toEqual([`2026-10-05 ${previous}`, "2026-10-06 current", "2026-10-12"]);
		});
	});

	describe("what a move may do", () => {
		const PAST = (d: string) => `It has to stay after the date before it, ${d}.`;
		const NEXT = (d: string) => `Not possible: the next one is on ${d}.`;

		const ONLY_CURRENT = "Only the current date can move with every later one.";
		it.each<[string, RepeatRule, string, string, string | null, string | null, number?]>([
			["between the date before and the next one", weekly(["MO"]), "2026-10-12", "2026-10-15", null, ONLY_CURRENT],
			["on the date before it", weekly(["MO"]), "2026-10-12", "2026-10-05", PAST("Oct 5"), ONLY_CURRENT],
			["before the date before it", weekly(["MO"]), "2026-10-12", "2026-10-02", PAST("Oct 5"), ONLY_CURRENT],
			["on the next one", weekly(["MO"]), "2026-10-12", "2026-10-19", NEXT("Oct 19"), ONLY_CURRENT],
			["after the next one", weekly(["MO"]), "2026-10-12", "2026-10-22", NEXT("Oct 19"), ONLY_CURRENT],
			["a daily date to the next day", rule(), "2026-10-07", "2026-10-08", NEXT("Oct 8"), ONLY_CURRENT],
			["the current date, the one before it done, between the two around it", weekly(["MO"]), "2026-10-12", "2026-10-15", null, null, 1],
			["the current date onto the done one before it", weekly(["MO"]), "2026-10-12", "2026-10-05", PAST("Oct 5"), "That date is already completed or skipped.", 1],
			["the current date before the done one before it", weekly(["MO"]), "2026-10-12", "2026-10-02", PAST("Oct 5"), PAST("Oct 5"), 1],
			["the current date after the next one", weekly(["MO"]), "2026-10-12", "2026-10-22", NEXT("Oct 19"), null, 1],
			["the first date to an earlier day", weekly(["MO"]), "2026-10-05", "2026-09-20", null, null],
			["a day the repeat does not have", weekly(["MO"]), "2026-10-13", "2026-10-15", "This task is not due on that date.", "This task is not due on that date."],
		])("#13: %s", async (_name, r, date, to, only, later, done = 0) => {
			const h = await setup();
			const { id } = await repeatingTask(h, r, "2026-10-05");
			for (let i = 0; i < done; i++) await h.app.recurrence.complete(id);
			expect(h.app.recurrence.moveChoices(id, date, day(to))).toEqual({ only, later, isSame: false });
			for (const [scope, reason] of [["only", only], ["later", later]] as const) {
				if (reason !== null) await refused(h, move(h, id, date, day(to), scope), reason);
				else await undoable(h, () => move(h, id, date, day(to), scope));
				if (reason === null) await h.app.store.undo();
			}
		});

		it("#13: a date cannot move alone onto a day done ahead of time before the repeat started again", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.complete(id);
			at(h, "2026-10-06");
			await h.app.tasks.update(id, { scheduled: day("2026-10-08") });
			const taken = "That date is already completed or skipped.";
			expect(h.app.recurrence.moveChoices(id, "2026-10-08", day("2026-10-12"))).toMatchObject({ only: taken, later: taken });
			await refused(h, move(h, id, "2026-10-08", day("2026-10-12"), "only"), taken);
		});

		it("#13: a new time on the same day is always possible, for a daily task too", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, rule(), "2026-10-05");
			expect(h.app.recurrence.moveChoices(id, "2026-10-05", timed("2026-10-05", "18:00"))).toEqual({ only: null, later: null, isSame: false });
			expect(h.app.recurrence.moveChoices(id, "2026-10-06", timed("2026-10-06", "18:00")).only).toBeNull();
		});

		it("#13: a neighbour that was moved holds both its days, so it can always go back", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await move(h, id, "2026-10-12", day("2026-10-15"), "only");
			const only = (date: string, to: string) => h.app.recurrence.moveChoices(id, date, day(to)).only;
			expect(only("2026-10-05", "2026-10-11")).toBeNull();
			expect(only("2026-10-05", "2026-10-12")).toBe(NEXT("Oct 12"));
			expect(only("2026-10-19", "2026-10-15")).toBe(PAST("Oct 15"));
			await move(h, id, "2026-10-12", day("2026-10-08"), "only");
			expect(only("2026-10-05", "2026-10-08")).toBe(NEXT("Oct 8"));
			expect(only("2026-10-19", "2026-10-12")).toBe(PAST("Oct 12"));
			expect(only("2026-10-12", "2026-10-12")).toBeNull();
		});

		it("#13: counting from completion, a new day is the same either way and a new time is not", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, rule({ interval: 3, afterCompletion: true, ...at9 }), "2026-10-05");
			expect(h.app.recurrence.moveChoices(id, "2026-10-05", timed("2026-10-07", "09:00"))).toEqual({ only: null, later: null, isSame: true });
			expect(h.app.recurrence.moveChoices(id, "2026-10-05", timed("2026-10-07", "10:00")).isSame).toBe(false);
			expect(h.app.recurrence.moveChoices(id, "2026-10-05", day("2026-10-07")).isSame).toBe(false);
		});

		const GONE = "The task no longer exists.";
		it.each<[string, (h: AppHarness, id: string) => unknown, string]>([
			["it was done", (h, id) => h.app.recurrence.complete(id), "A completed day cannot be moved."],
			["it was skipped", (h, id) => h.app.recurrence.skip(id), "A skipped day cannot be moved."],
			["midnight passed and it was missed", (h) => at(h, "2026-10-12"), "A missed day cannot be moved."],
			["the repeat was stopped", (h, id) => h.app.recurrence.stop(id), "This repeat has ended. Reopen the task to change its date."],
			["the task no longer repeats", (h, id) => h.app.recurrence.setRepeat(id, null), "This task does not repeat."],
			["the repeat no longer has the date", (h, id) => h.app.recurrence.setRepeat(id, weekly(["TU"])), "This task is not due on that date."],
			["the task was deleted", (h, id) => h.app.tasks.delete(id), GONE],
		])("#13: when %s while the question was open, both answers are refused and write nothing", async (_name, meanwhile, reason) => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			expect(h.app.recurrence.moveChoices(id, "2026-10-05", day("2026-10-07"))).toMatchObject({ only: null, later: null });
			await meanwhile(h, id);
			expect(h.app.recurrence.moveChoices(id, "2026-10-05", day("2026-10-07"))).toEqual({ only: reason, later: reason, isSame: false });
			const { state } = h.app.store;
			for (const scope of ["only", "later"] as const) await expectDomainError(move(h, id, "2026-10-05", day("2026-10-07"), scope), reason === GONE ? "NotFound" : "InvalidValue", reason);
			expect(h.app.store.state).toBe(state);
		});

		it("#13: the answer to a completion still in the queue is refused inside the command", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			const done = h.app.recurrence.complete(id);
			await expectDomainError(move(h, id, "2026-10-05", day("2026-10-07"), "only"), "InvalidValue", "A completed day cannot be moved.");
			await done;
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
		});

		it("#13: a move without a day to move to is refused, and writes nothing else of the edit either", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			for (const patch of [{ scheduled: null }, {}]) await refused(h, h.app.tasks.update(id, { title: "Gym class", ...patch, occurrence: { date: "2026-10-05", scope: "only" } }), "The date is not valid.");
		});
	});

	describe("a date change that does not name a date", () => {
		it.each([
			["another weekday", weekly(["MO"]), "2026-10-07", ["2026-10-07", "2026-10-14"]],
			["an earlier day", weekly(["MO"]), "2026-10-03", ["2026-10-03", "2026-10-10", "2026-10-17"]],
			["one of several weekdays", weekly(["MO", "FR"]), "2026-10-07", ["2026-10-07", "2026-10-09", "2026-10-14"]],
			["another day of the month", rule({ freq: "monthly", monthly: { kind: "day", day: 5 } }), "2026-10-07", ["2026-10-07", "2026-11-07"]],
		])("#13: %s: the series lands on the picked day and goes on from there", async (_name, r, to, expected) => {
			const h = await setup();
			const { id } = await repeatingTask(h, r, "2026-10-05");
			expect((await undoable(h, () => h.app.tasks.update(id, { scheduled: day(to) }))).reanchored).toEqual({ date: to, endCleared: false });
			expect(occurrencesBetween(task(h, id).recurrence!, "2026-10-01", "2026-12-01", "MO").slice(0, expected.length)).toEqual(expected);
		});

		it.each([
			["a fixed repeat", weekly(["MO"], at9)],
			["a repeat that counts from completion", weekly(null, { afterCompletion: true, ...at9 })],
		])("#13: a new day and time leave the days already done at their own time (%s), also after a second change", async (_name, r) => {
			const h = await setup();
			const { id } = await repeatingTask(h, r, "2026-10-05");
			await h.app.recurrence.complete(id);
			await undoable(h, () => h.app.tasks.update(id, { scheduled: timed("2026-10-14", "18:00") }));
			at(h, "2026-10-14");
			await h.app.recurrence.complete(id);
			await undoable(h, () => h.app.tasks.update(id, { scheduled: timed("2026-10-22", "20:00") }));
			expect(drawn(h, id, "2026-10-01", "2026-10-22")).toEqual(["2026-10-05T09:00 done", "2026-10-14T18:00 done", "2026-10-22T20:00 current"]);
			await undoable(h, () => h.app.tasks.update(id, { scheduled: day("2026-10-23") }));
			expect(drawn(h, id, "2026-10-01", "2026-10-23")).toEqual(["2026-10-05T09:00 done", "2026-10-14T18:00 done", "2026-10-23 current"]);
		});

		it("#13: on a date that was moved alone, the day it shows is no change and another day replaces the move", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await move(h, id, "2026-10-05", day("2026-10-07"), "only");
			expect((await h.app.tasks.update(id, { scheduled: day("2026-10-07") })).changed).toBe(false);
			await undoable(h, () => h.app.tasks.update(id, { scheduled: day("2026-10-05") }));
			expect(shown(h, id)).toBe("2026-10-05");
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
		});

		it.each<[string, RepeatRule, DateSpec, DateSpec]>([
			["another time", weekly(["MO"], at9), timed("2026-10-07", "09:00"), timed("2026-10-07", "18:00")],
			["no time", weekly(["MO"], at9), timed("2026-10-07", "09:00"), day("2026-10-07")],
			["another zone", weekly(["MO"], at9), timed("2026-10-07", "09:00"), timed("2026-10-07", "09:00", "Europe/London")],
			["another time again, on its own day", weekly(["MO"], at9), timed("2026-10-05", "11:00"), timed("2026-10-05", "18:00")],
			["another time, counting from completion", weekly(null, { afterCompletion: true, ...at9 }), timed("2026-10-07", "09:00"), timed("2026-10-07", "18:00")],
		])("#13: on a date that was moved alone, %s on the day it shows is a change of that date alone", async (_name, r, first, to) => {
			const h = await setup();
			const { id } = await repeatingTask(h, r, "2026-10-05");
			await move(h, id, "2026-10-05", first, "only");
			const { recurrence } = task(h, id);
			expect((await undoable(h, () => h.app.tasks.update(id, { scheduled: to }))).reanchored).toBeUndefined();
			expect(task(h, id).recurrence).toEqual(recurrence);
			expect(h.app.effectiveSchedule(task(h, id))).toEqual(to);
			await h.app.recurrence.complete(id);
			expect(shown(h, id)).toBe("2026-10-12T09:00");
		});

		it.each<[string, (h: AppHarness, id: string) => Promise<unknown>, string]>([
			["done", (h, id) => h.app.recurrence.complete(id), "2026-10-05"],
			["skipped", (h, id) => h.app.recurrence.skip(id), "2026-10-05"],
			["done on the day it was moved to", (h, id) => move(h, id, "2026-10-05", day("2026-10-06"), "only").then(() => h.app.recurrence.complete(id)), "2026-10-05"],
			["done ahead of time", (h, id) => h.app.recurrence.complete(id).then(() => h.app.recurrence.complete(id)).then(() => h.app.recurrence.reopen(id, "2026-10-05")), "2026-10-12"],
		])("#13: a day that is already %s is refused as the new day, whether the date is named or not", async (_name, resolve, target) => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-10-05");
			await resolve(h, id);
			const taken = "That date is already completed or skipped.";
			const date = current(h, id)!;
			for (const to of [day(target), timed(target, "18:00")]) {
				await refused(h, h.app.tasks.update(id, { scheduled: to }), taken);
				await refused(h, move(h, id, date, to, "later"), taken);
			}
		});

		it("#13: Never: a done day keeps the time it was due", async () => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"], at9), "2026-10-05");
			await h.app.recurrence.complete(id);
			await h.app.recurrence.setRepeat(id, null);
			expect(drawn(h, id, "2026-10-01", "2026-10-11")).toEqual(["2026-10-05T09:00 done"]);
		});

		it.each([
			["Never", (h: AppHarness, id: string) => h.app.recurrence.setRepeat(id, null), "2026-10-07"],
			["no date", (h: AppHarness, id: string) => h.app.tasks.update(id, { scheduled: null }), null],
		])("#13: %s: no open date keeps its move, so a new repeat follows its rule; a done one keeps its day", async (_name, stop, scheduled) => {
			const h = await setup();
			const { id } = await repeatingTask(h, weekly(["MO"]), "2026-09-28");
			at(h, "2026-09-29");
			await move(h, id, "2026-09-28", day("2026-09-30"), "only");
			await h.app.recurrence.complete(id);
			await move(h, id, "2026-10-05", day("2026-10-07"), "only");
			await move(h, id, "2026-10-12", day("2026-10-14"), "only");
			const before = written(h);
			await stop(h, id);
			expect(task(h, id).scheduled).toEqual(scheduled === null ? null : day(scheduled));
			expect([...h.app.store.state.occurrenceOverrides.values()].map((o) => o.occurrenceDate)).toEqual(["2026-09-28"]);
			await h.app.store.undo();
			expect(written(h)).toBe(before);
			await stop(h, id);
			await h.app.tasks.update(id, { scheduled: day("2026-10-05") });
			await h.app.recurrence.setRepeat(id, weekly(["MO"]));
			expect(drawn(h, id, "2026-09-28", "2026-10-12")).toEqual(["2026-09-30 done", "2026-10-05 current", "2026-10-12"]);
		});
	});
});
