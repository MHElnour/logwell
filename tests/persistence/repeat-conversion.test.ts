import { describe, expect, it } from "vitest";
import { occurrenceRecordId } from "../../src/domain/recurrence";
import { readRepeat, type RepeatTask } from "../../src/domain/repeat";
import type { DateSpec, OccurrenceOverride, OccurrenceRecord, RepeatRule, SyncLink, Task } from "../../src/domain/types";
import { type ConvertedData, convertRepeats } from "../../src/persistence/repeatConversion";
import { createEmptyDb, type DbData } from "../../src/persistence/schema";
import { serializeDb } from "../../src/persistence/serializer";
import { validateDb } from "../../src/persistence/validate";
import { done, movedDate, noted, repeating, rule, series, skipped } from "../domain/recurrence-fixtures";
import { asSchema8, at, CALENDAR, day, frozenText, loadWithIssues, makeTask, recoveredFrom } from "./fixtures";

// A repeating task of an older file becomes a normal task, and each day it was done on a completed one.

const TODAY = "2026-10-05"; // a Monday
const NOW = `${TODAY}T10:00:00.000Z`;

interface Rows {
	tasks: readonly Task[];
	records?: readonly OccurrenceRecord[];
	overrides?: readonly OccurrenceOverride[];
	/** The tasks of one entry of the Trash. */
	trashed?: readonly Task[];
}

function db({ tasks, records = [], overrides = [], trashed = [] }: Rows): DbData {
	return {
		...createEmptyDb({ dbId: "db-1", revision: "r-000000000000", deviceId: "d-1", now: "2026-09-01T08:00:00.000Z" }),
		tasks: new Map(tasks.map((t) => [t.id, t])),
		occurrenceRecords: new Map(records.map((r) => [occurrenceRecordId(r.taskId, r.occurrenceDate), r])),
		occurrenceOverrides: new Map(overrides.map((o) => [occurrenceRecordId(o.taskId, o.occurrenceDate), o])),
		trash: new Map(trashed.length === 0 ? [] : [["b-1", { batchId: "b-1", deletedAt: "2026-10-04T08:00:00.000Z", tasks: [...trashed] }]]),
	};
}

const convert = (rows: Rows, now = NOW) => convertRepeats(db(rows), now, CALENDAR);
const one = (t: Task, records: readonly OccurrenceRecord[] = [], overrides: readonly OccurrenceOverride[] = [], now = NOW): RepeatTask => convert({ tasks: [t], records, overrides }, now).data.tasks.get(t.id)!;
/** The converted data as a file: the old collections are empty. */
const textOf = (data: ConvertedData): string => serializeDb({ ...data, occurrenceRecords: new Map(), occurrenceOverrides: new Map() } as unknown as DbData);
const allTasks = (data: ConvertedData): RepeatTask[] => [...data.tasks.values(), ...[...data.trash.values()].flatMap((e) => e.tasks)];

const ZONE = "Europe/Berlin";
const weekly = (weekdays: RepeatRule["weekdays"], patch: Partial<RepeatRule> = {}): RepeatRule => rule({ freq: "weekly", weekdays, ...patch });
const monthly = (n: number): RepeatRule => rule({ freq: "monthly", monthly: { kind: "day", day: n } });

describe("an open repeating task", () => {
	it.each<[string, { rec: Task["recurrence"]; records?: OccurrenceRecord[]; overrides?: OccurrenceOverride[]; today?: string }, { on: DateSpec; rule: string; from?: DateSpec; fromDone?: true }]>([
		["is on the newest date that arrived; the missed ones leave nothing", { rec: series("2026-10-01", rule()) }, { on: day(TODAY), rule: "FREQ=DAILY" }],
		["whose date is done is on the next one", { rec: series("2026-09-28", weekly(["MO"])), records: [done(TODAY)] }, { on: day("2026-10-12"), rule: "FREQ=WEEKLY;BYDAY=MO" }],
		["with a rule that names no day repeats on the day it started", { rec: series("2026-09-28", weekly(null)) }, { on: day(TODAY), rule: "FREQ=WEEKLY;BYDAY=MO" }],
		["every 2 weeks keeps its weeks and the week start of its rule", { rec: series("2026-09-28", weekly(["MO"], { interval: 2, weekStart: "SU" })), records: [done("2026-09-28")] }, { on: day("2026-10-12"), rule: "FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO" }],
		["that has not started is on its first date, with its whole count", { rec: series("2026-11-01", rule(), { kind: "count", count: 4 }) }, { on: day("2026-11-01"), rule: "FREQ=DAILY;COUNT=4" }],
		["keeps its end date", { rec: series("2026-10-01", rule(), { kind: "date", date: "2026-10-20" }) }, { on: day(TODAY), rule: "FREQ=DAILY;UNTIL=20261020" }],
		["has what done, skipped and missed dates leave of a count", { rec: series("2026-10-01", rule(), { kind: "count", count: 10 }), records: [done("2026-10-01"), skipped("2026-10-02")] }, { on: day(TODAY), rule: "FREQ=DAILY;COUNT=6" }],
		["on the last date of a count repeats this once", { rec: series("2026-10-03", rule(), { kind: "count", count: 3 }) }, { on: day(TODAY), rule: "FREQ=DAILY;COUNT=1" }],
		["on its last date, some days ago, stays there", { rec: series("2026-09-28", rule(), { kind: "date", date: "2026-09-30" }) }, { on: day("2026-09-30"), rule: "FREQ=DAILY;UNTIL=20260930" }],
		["counting from completion is on its next date, with what is left of a count", { rec: series("2026-10-01", rule({ interval: 3, afterCompletion: true }), { kind: "count", count: 5 }), records: [done("2026-10-01", "2026-10-04")] }, { on: day("2026-10-07"), rule: "FREQ=DAILY;INTERVAL=3;COUNT=4", fromDone: true }],
		["with several rules takes the newest", { rec: series("2026-09-01", [["2026-09-01", rule()], ["2026-10-01", weekly(["FR", "SU"])]]) }, { on: day("2026-10-04"), rule: "FREQ=WEEKLY;BYDAY=FR,SU" }],
		["whose newest rule starts later stays on its date and goes on with that rule", { rec: series("2026-09-01", [["2026-09-01", rule()], ["2026-10-10", weekly(["MO"])]]) }, { on: day(TODAY), rule: "FREQ=WEEKLY;BYDAY=MO", from: day("2026-10-05") }],
		["on a date of an older rule, before the first one of the newest, keeps what is left of a count", { rec: series("2026-10-05", [["2026-10-05", rule()], ["2026-10-06", weekly(["FR"])]], { kind: "count", count: 4 }) }, { on: day(TODAY), rule: "FREQ=WEEKLY;BYDAY=FR;COUNT=4", from: day("2026-10-02") }],
		["at a time keeps the time and the zone", { rec: series("2026-10-01", rule({ time: "20:00", tz: "America/New_York" })) }, { on: at("2026-10-04", "20:00", "America/New_York"), rule: "FREQ=DAILY" }],
		["at a time the clock change skips keeps the time", { rec: series("2026-03-28", rule({ time: "02:30", tz: ZONE }), { kind: "date", date: "2026-04-10" }), today: "2026-03-29" }, { on: at("2026-03-29", "02:30"), rule: "FREQ=DAILY;UNTIL=20260410T215959Z" }],
		["at a time the clock change repeats keeps the time", { rec: series("2026-10-24", rule({ time: "02:30", tz: ZONE })), today: "2026-10-25" }, { on: at("2026-10-25", "02:30"), rule: "FREQ=DAILY" }],
		["on the 31st is on the last day of a shorter month", { rec: series("2026-08-31", monthly(31)) }, { on: day("2026-09-30"), rule: "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1" }],
		["that started on a 30th and names no day keeps the 30th", { rec: series("2026-01-30", rule({ freq: "monthly" })), today: "2026-02-28" }, { on: day("2026-02-28"), rule: "FREQ=MONTHLY;BYMONTHDAY=28,29,30;BYSETPOS=-1" }],
		["of February 29 on a February 28 stays one of February 29", { rec: series("2024-02-29", rule({ freq: "yearly" })), today: "2027-02-28" }, { on: day("2027-02-28"), rule: "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1" }],
		["of February 28 stays one of February 28", { rec: series("2023-02-28", rule({ freq: "yearly" })), today: "2027-02-28" }, { on: day("2027-02-28"), rule: "FREQ=YEARLY" }],
		["whose date was moved later keeps the move, and its rule", { rec: series(TODAY, weekly(["MO"])), overrides: [movedDate(TODAY, at("2026-10-07", "18:00"))], today: "2026-10-07" }, { on: at("2026-10-07", "18:00"), rule: "FREQ=WEEKLY;BYDAY=MO", from: day(TODAY) }],
		["whose date was moved earlier does not get that date again", { rec: series(TODAY, weekly(["MO"]), { kind: "count", count: 5 }), records: [done(TODAY)], overrides: [movedDate("2026-10-12", "2026-10-09")] }, { on: day("2026-10-09"), rule: "FREQ=WEEKLY;BYDAY=MO;COUNT=4", from: day("2026-10-12") }],
		["on a reopened date whose later ones are done to the end starts on the last one", { rec: { ...series("2026-10-01", rule(), { kind: "date", date: TODAY }), reopened: [{ date: "2026-10-03", on: TODAY }] }, records: ["01", "02", "04", "05"].map((d) => done(`2026-10-${d}`)) }, { on: day("2026-10-03"), rule: "FREQ=DAILY;UNTIL=20261005", from: day(TODAY) }],
		["on a reopened date does not get the later ones that are done again", { rec: { ...series("2026-10-01", rule(), { kind: "count", count: 10 }), reopened: [{ date: "2026-10-03", on: TODAY }] }, records: ["01", "02", "04", "05"].map((d) => done(`2026-10-${d}`)) }, { on: day("2026-10-03"), rule: "FREQ=DAILY;COUNT=6", from: day("2026-10-05") }],
	])("%s", (_name, { rec, records, overrides, today = TODAY }, { on, rule: text, from = on, fromDone }) => {
		const task = repeating(rec, { tagKeys: ["sport"] });
		const { recurrence: _old, ...rest } = task;
		const after = one(task, records, overrides, `${today}T10:00:00.000Z`);
		expect(after).toEqual({ ...rest, scheduled: on, repeat: { rule: text, start: from, ...(fromDone === undefined ? {} : { fromDone }) } });
		expect(readRepeat(after.repeat!)).not.toBeNull();
	});

	it("on the last date of an older rule is a plain open task on that date", () => {
		const rec = series("2026-09-01", [["2026-09-01", rule()], ["2026-10-06", weekly(["FR"])]], { kind: "date", date: "2026-10-06" });
		expect(one(repeating(rec))).toMatchObject({ status: "open", scheduled: day(TODAY), repeat: null });
	});
});

describe("a repeating task that is over", () => {
	it.each<[string, Task, OccurrenceRecord[], string | null]>([
		["stopped", repeating(series("2026-10-01", rule(), { kind: "never" }, "2026-10-03T07:00:00.000Z")), [done("2026-10-01")], "2026-10-03T07:00:00.000Z"],
		["ended by its count", repeating(series("2026-10-01", rule(), { kind: "count", count: 1 }, "2026-10-01T09:00:00.000Z")), [done("2026-10-01")], "2026-10-01T09:00:00.000Z"],
		["at its end, but not completed yet: when its last day was", repeating(series("2026-10-01", rule(), { kind: "count", count: 2 })), [done("2026-10-02", "2026-10-03"), done("2026-10-01")], "2026-10-03T09:00:00.000Z"],
	])("%s is a completed plain task", (_name, task, records, completedAt) => {
		const { recurrence: _old, ...rest } = task;
		const { data } = convert({ tasks: [task], records });
		expect(data.tasks.get("t1")).toEqual({ ...rest, repeat: null, status: "completed", completedAt });
		expect(data.tasks.size).toBe(1 + records.length);
	});
});

describe("a subtask of a repeating task", () => {
	const daily = repeating(series("2026-10-01", rule()));
	const over = repeating(series("2026-10-01", rule(), { kind: "count", count: 2 }));
	const checked = (on: string): Task => makeTask("sub", { parentId: "t1", status: "completed", completedAt: `${on}T10:00:00.000Z`, modifiedAt: `${on}T10:00:00.000Z` });

	it.each<[string, Rows, boolean]>([
		["checked for a missed date is unchecked", { tasks: [daily, checked("2026-10-04")] }, true],
		["checked for the current date stays checked", { tasks: [daily, checked(TODAY)] }, false],
		["checked early, after the day before was done, stays checked", { tasks: [daily, checked("2026-10-04")], records: [done("2026-10-04")] }, false],
		["checked stays checked when the repeat is over", { tasks: [over, checked("2026-10-01")], records: [done("2026-10-01"), done("2026-10-02")] }, false],
		["checked for a missed date is unchecked in the Trash too", { tasks: [], trashed: [daily, checked("2026-10-04")] }, true],
	])("%s", (_name, rows, isUnchecked) => {
		const before = [...rows.tasks, ...(rows.trashed ?? [])].find((t) => t.id === "sub")!;
		const { recurrence: _old, ...rest } = before;
		expect(allTasks(convert(rows).data).find((t) => t.id === "sub")).toEqual({ ...rest, repeat: null, ...(isUnchecked ? { status: "open", completedAt: null } : {}) });
	});
});

describe("a done day", () => {
	const task = repeating(series("2026-10-01", rule({ time: "07:00", tz: ZONE })), { tagKeys: ["sport"], categoryId: "home", sectionId: "s-1", priority: 2, plannedDurationMin: 45, urgent: true });

	it("is a completed task with its own time, completion time and note, and the day of the repeat it was", () => {
		const { data, dropped } = convert({ tasks: [task], records: [{ ...done("2026-10-02", "2026-10-03"), due: at("2026-10-02", "06:15") }], overrides: [noted("2026-10-02", "Gym.md")] });
		const { recurrence: _old, ...rest } = task;
		expect(data.tasks.get("t1-2026-10-02")).toEqual({
			...rest,
			id: "t1-2026-10-02",
			repeat: null,
			scheduled: at("2026-10-02", "06:15"),
			descriptionNote: { path: "Gym.md", linkedAt: "2026-10-02T08:00:00.000Z" },
			status: "completed",
			completedAt: "2026-10-03T09:00:00.000Z",
			modifiedAt: "2026-10-03T09:00:00.000Z",
			repeatOf: { taskId: "t1", date: "2026-10-02" },
		});
		expect(dropped).toEqual({ notes: 0, moves: 0, days: 0 });
	});

	it("of a task that no longer repeats is one too, without its deadline", () => {
		const plain = makeTask("t1", { scheduled: day("2026-10-20"), deadline: day("2026-10-30"), descriptionNote: { path: "Plan.md", linkedAt: NOW } });
		const { data } = convert({ tasks: [plain], records: [done("2026-10-02"), skipped("2026-10-03")] });
		const { recurrence: _old, ...rest } = plain;
		expect([...data.tasks.values()]).toEqual([
			{ ...rest, repeat: null },
			{ ...rest, id: "t1-2026-10-02", repeat: null, scheduled: day("2026-10-02"), deadline: null, descriptionNote: null, status: "completed", completedAt: "2026-10-02T09:00:00.000Z", modifiedAt: "2026-10-02T09:00:00.000Z", repeatOf: { taskId: "t1", date: "2026-10-02" } },
		]);
	});

	it("of a task in the Trash is in the same entry of the Trash", () => {
		const { data } = convert({ tasks: [], records: [done("2026-10-02")], trashed: [task, makeTask("sub", { parentId: "t1" })] });
		expect(data.tasks.size).toBe(0);
		expect(data.trash.get("b-1")?.tasks.map((t) => [t.id, t.status, t.repeatOf])).toEqual([["t1", "open", undefined], ["sub", "open", undefined], ["t1-2026-10-02", "completed", { taskId: "t1", date: "2026-10-02" }]]);
	});

	it("goes with the open task when the Trash holds the same one", () => {
		const { data } = convert({ tasks: [task], records: [done("2026-10-02")], trashed: [task] });
		expect([...data.tasks.keys()]).toEqual(["t1", "t1-2026-10-02"]);
		expect(data.trash.get("b-1")?.tasks.map((t) => t.id)).toEqual(["t1"]);
	});

	it("that is a task already stays as it is", () => {
		const edited = makeTask("t1-2026-10-02", { title: "Gym with Tom" });
		expect(convert({ tasks: [task, edited], records: [done("2026-10-02")] }).data.tasks.get(edited.id)?.title).toBe("Gym with Tom");
	});
});

describe("what has no place in the new form", () => {
	const rec = series("2026-10-01", rule());

	it.each<[string, Rows, { notes: number; moves: number; days: number }]>([
		["a note on a missed, a skipped and a coming day", { tasks: [repeating(rec)], records: [skipped("2026-10-02")], overrides: [noted("2026-10-01"), noted("2026-10-02"), noted("2026-10-09")] }, { notes: 3, moves: 0, days: 0 }],
		["coming days that were moved, one with a note", { tasks: [repeating(rec)], overrides: [movedDate("2026-10-08", "2026-10-20"), { ...movedDate("2026-10-09", "2026-10-21"), note: noted("2026-10-09").note }] }, { notes: 1, moves: 2, days: 0 }],
		["a note of a task in the Trash", { tasks: [], trashed: [repeating(rec)], overrides: [noted("2026-10-09")] }, { notes: 1, moves: 0, days: 0 }],
		["a done day and a note without their task", { tasks: [], records: [done("2026-10-02"), skipped("2026-10-03")], overrides: [noted("2026-10-02")] }, { notes: 1, moves: 0, days: 1 }],
		["not the note and the move of the day the task is on, nor those of a done day", { tasks: [repeating(rec)], records: [done("2026-10-02")], overrides: [noted("2026-10-02"), movedDate("2026-10-02", "2026-10-03"), { ...movedDate(TODAY, at(TODAY, "18:00")), note: noted(TODAY).note }] }, { notes: 0, moves: 0, days: 0 }],
	])("is counted: %s", (_name, rows, dropped) => {
		expect(convert(rows).dropped).toEqual(dropped);
	});

	it.each<[string, Task, OccurrenceRecord[]]>([
		["the task is on", repeating(rec), []],
		["a stopped task was on", repeating(series("2026-10-01", rule(), { kind: "never" }, NOW)), []],
	])("the note of the day %s stays on the task", (_name, task, records) => {
		expect(convert({ tasks: [task], records, overrides: [noted(TODAY, "Today.md")] })).toMatchObject({ dropped: { notes: 0 }, data: { tasks: new Map([["t1", expect.objectContaining({ descriptionNote: { path: "Today.md", linkedAt: `${TODAY}T08:00:00.000Z` } })]]) } });
	});
});

// -- whole files -------------------------------------------------------------------

const GYM = "11111111-1111-4111-8111-111111111111";
const RENT = "22222222-2222-4222-8222-222222222222";
const STOPPED = "33333333-3333-4333-8333-333333333333";
const REOPENED = "44444444-4444-4444-8444-444444444444";
const BIRTHDAY = "55555555-5555-4555-8555-555555555555";
const TRASHED = "66666666-6666-4666-8666-666666666666";
const SUBTASK = "77777777-7777-4777-8777-777777777777";

type Json = Record<string, unknown>;

/** A file of schema `version` with done, skipped, moved, noted, ended, reopened and trashed days, as far as that version had them. */
function richText(version: number): string {
	const timed = rule({ freq: "weekly", weekdays: ["MO", "WE", "FR"], time: "07:00", tz: ZONE });
	const link: SyncLink = { kind: "task", logwellId: GYM, ttId: "tt-1", ttProjectId: "p-1", etag: null, base: {}, noteBySync: false, lastPulledAt: null, modifiedAt: NOW };
	const data = db({
		tasks: [
			repeating(series("2026-09-07", timed), { id: GYM, title: "Gym", tagKeys: ["sport"] }),
			repeating(series("2026-06-30", monthly(31), { kind: "count", count: 12 }), { id: RENT, title: "Rent" }),
			repeating(series("2026-09-01", rule(), { kind: "never" }, "2026-09-04T09:00:00.000Z"), { id: STOPPED, title: "News" }),
			repeating({ ...series("2026-09-28", rule()), reopened: [{ date: "2026-10-02", on: TODAY }] }, { id: REOPENED, title: "Read" }),
			...(version >= 6 ? [repeating(series("2024-02-29", rule({ freq: "yearly" })), { id: BIRTHDAY, title: "Birthday" })] : []),
			makeTask(SUBTASK, { parentId: GYM, status: "completed", completedAt: "2026-09-16T10:00:00.000Z" }),
		],
		trashed: [repeating(series("2026-09-01", rule()), { id: TRASHED, title: "Water plants" })],
		records: [
			...["2026-09-07", "2026-09-09", "2026-09-14"].map((d) => ({ ...done(d, d, GYM), ...(version >= 8 ? { due: at(d, "07:00") } : {}) })),
			skipped("2026-09-11", false, GYM),
			done("2026-06-30", "2026-07-02", RENT),
			done("2026-07-31", "2026-07-31", RENT),
			done("2026-09-01", "2026-09-01", STOPPED),
			...["2026-10-01", "2026-10-03", "2026-10-04", "2026-10-05"].map((d) => done(d, d, REOPENED)),
			...(version >= 6 ? [done("2024-02-29", "2024-02-29", BIRTHDAY), done("2025-02-28", "2025-02-28", BIRTHDAY)] : []),
			done("2026-09-02", "2026-09-02", TRASHED),
			done("2026-09-03", "2026-09-03", TRASHED),
		],
		overrides: version < 7 ? [] : [noted("2026-09-07", "Gym/1.md", GYM), noted("2026-09-16", "Gym/2.md", GYM), ...(version < 8 ? [] : [movedDate("2026-10-14", at("2026-10-15", "18:00"), GYM), movedDate(TODAY, at("2026-10-05", "19:00"), GYM)])],
	});
	const raw = JSON.parse(serializeDb({ ...data, tags: new Map([["sport", { key: "sport", displayName: "Sport", color: null, createdAt: NOW, modifiedAt: NOW }]]), syncLinks: new Map([[`task:${GYM}`, link]]) })) as Json;
	raw.schemaVersion = version;
	delete raw.calendarLinks;
	if (version < 7) {
		delete raw.occurrenceOverrides;
		for (const t of raw.tasks as Json[]) if (t.id === GYM) t.descriptionNote = { path: "Gym.md", linkedAt: "2026-09-07T08:00:00.000Z" };
	}
	if (version < 5) delete raw.syncLinks;
	return JSON.stringify(raw);
}

const DONE_DAY = /-\d{4}-\d{2}-\d{2}$/u;

describe("a whole file", () => {
	it.each<[string, string, number | null]>([
		...[3, 4, 5, 6, 7, 8].map((v): [string, string, null] => [`the released file of schema ${v}`, frozenText(v), null]),
		...[4, 5].map((v): [string, string, number] => [`a file of schema ${v} with days of every kind`, richText(v), 12]),
		...[6, 7, 8].map((v): [string, string, number] => [`a file of schema ${v} with days of every kind`, richText(v), 14]),
	])("%s: every done day becomes one completed task, the same on two computers", (_name, text, expected) => {
		const loaded = loadWithIssues(text, NOW).data;
		const first = convertRepeats(loaded, NOW, CALENDAR);
		const doneBefore = [...loaded.occurrenceRecords.values()].filter((r) => r.status === "done");
		const tasks = allTasks(first.data);
		const days = tasks.filter((t) => DONE_DAY.test(t.id));
		if (expected !== null) expect(doneBefore).toHaveLength(expected);
		expect(days).toHaveLength(doneBefore.length);
		expect(first.dropped.days).toBe(0);
		expect(new Set(days.map((t) => `${t.id} ${t.completedAt}`))).toEqual(new Set(doneBefore.map((r) => `${r.taskId}-${r.occurrenceDate} ${r.resolvedAt}`)));
		// Each names its repeat and its day, and no other task does.
		expect(tasks.flatMap((t) => (t.repeatOf === undefined ? [] : [`${t.repeatOf.taskId}-${t.repeatOf.date}`]))).toEqual(days.map((t) => t.id));
		expect(tasks).toHaveLength(loaded.tasks.size + [...loaded.trash.values()].flatMap((e) => e.tasks).length + doneBefore.length);
		// Later the same day, on another computer: the same text.
		const written = textOf(first.data);
		expect(textOf(convertRepeats(loadWithIssues(text, `${TODAY}T20:59:00.000Z`).data, `${TODAY}T20:59:00.000Z`, CALENDAR).data)).toBe(written);
		// Every record passes the checks of a load and every link holds: nothing is repaired.
		const { data: read, issues } = validateDb(JSON.parse(written) as Json, NOW);
		expect(issues).toEqual([]);
		expect([...read.tasks.keys()].sort()).toEqual([...first.data.tasks.keys()].sort());
		// A second conversion finds nothing to do.
		const asRead = (t: RepeatTask): Task => ({ ...t, recurrence: null });
		const converted: DbData = {
			...first.data,
			tasks: new Map([...first.data.tasks].map(([id, t]) => [id, asRead(t)])),
			trash: new Map([...first.data.trash].map(([id, e]) => [id, { ...e, tasks: e.tasks.map(asRead) }])),
			occurrenceRecords: new Map(),
			occurrenceOverrides: new Map(),
		};
		const again = convertRepeats(converted, "2027-01-01T10:00:00.000Z", CALENDAR);
		expect(textOf(again.data)).toBe(written);
		expect(again.dropped).toEqual({ notes: 0, moves: 0, days: 0 });
	});

	it("keeps the tasks as they stood, their subtasks and their links", () => {
		const { data, dropped } = convertRepeats(loadWithIssues(richText(8), NOW).data, NOW, CALENDAR);
		const task = (id: string) => ({ on: data.tasks.get(id)?.scheduled, repeat: data.tasks.get(id)?.repeat, status: data.tasks.get(id)?.status });
		expect(task(GYM)).toEqual({ on: at(TODAY, "19:00"), repeat: { rule: "FREQ=WEEKLY;BYDAY=MO,WE,FR", start: at(TODAY, "07:00") }, status: "open" });
		// 12 times, 2 done, August missed.
		expect(task(RENT)).toEqual({ on: day("2026-09-30"), repeat: { rule: "FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1;COUNT=9", start: day("2026-09-30") }, status: "open" });
		expect(task(STOPPED)).toEqual({ on: null, repeat: null, status: "completed" });
		expect(task(REOPENED)).toEqual({ on: day("2026-10-02"), repeat: { rule: "FREQ=DAILY", start: day("2026-10-05") }, status: "open" });
		expect(task(BIRTHDAY)).toEqual({ on: day("2026-02-28"), repeat: { rule: "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1", start: day("2026-02-28") }, status: "open" });
		expect(data.tasks.get(SUBTASK)).toMatchObject({ parentId: GYM, status: "open", completedAt: null });
		expect([...data.syncLinks.values()].map((l) => l.logwellId)).toEqual([GYM]);
		expect(dropped).toEqual({ notes: 1, moves: 1, days: 0 });
	});

	it("whose log was replayed on an older copy is converted after it", async () => {
		const task = repeating(series("2026-10-01", rule()));
		const record = done("2026-10-02");
		const h = await recoveredFrom(asSchema8(serializeDb(db({ tasks: [task] }))), [[{ c: "occurrenceRecords", id: "t1:2026-10-02", v: record }]], NOW);
		expect([...convertRepeats(h.store.data, NOW, CALENDAR).data.tasks.keys()]).toEqual(["t1", "t1-2026-10-02"]);
	});
});
