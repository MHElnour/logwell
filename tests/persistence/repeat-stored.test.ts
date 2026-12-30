import { describe, expect, it } from "vitest";
import { writeRepeat } from "../../src/domain/repeat";
import type { Repeat, Task } from "../../src/domain/types";
import { serializeDb } from "../../src/persistence/serializer";
import { appHarness } from "../app/harness";
import { rule } from "../domain/recurrence-fixtures";
import { series } from "./old-repeats-fixtures";
import { day, emptyDbText, load, loadWithIssues, makeTask, recoveredFrom, timed } from "./fixtures";

// The repeat of a task (`repeat`) and the day of a repeat a completed task was (`repeatOf`) in the file: written, read
// and checked, in the Trash, a backup, an import and a log of changes too.

const NOW = "2026-10-05T10:00:00.000Z";
const WEEKLY = writeRepeat(rule({ freq: "weekly", weekdays: ["MO"] }), { kind: "count", count: 5 }, "2026-10-05");
const DAILY = writeRepeat(rule({ interval: 3, afterCompletion: true, time: "07:30", tz: "Europe/Berlin" }), { kind: "never" }, "2026-10-05");
const GYM = makeTask("gym", { title: "Gym", scheduled: day("2026-10-07"), repeat: WEEKLY });
const DONE = makeTask("done", { title: "Gym", scheduled: day("2026-09-28"), status: "completed", completedAt: NOW, repeatOf: { taskId: "gym", date: "2026-09-28" } });

/** A file with these tasks, live and in one entry of the Trash. */
function fileWith(tasks: readonly object[], trashed: readonly object[] = []): string {
	const data = load(emptyDbText());
	const trash = trashed.length === 0 ? [] : [["b-1", { batchId: "b-1", deletedAt: NOW, tasks: [...trashed] as Task[] }] as const];
	return serializeDb({ ...data, tasks: new Map((tasks as Task[]).map((t) => [t.id, t])), trash: new Map(trash) });
}

const tasksOf = (text: string): { tasks: Task[]; issues: string[] } => {
	const { data, issues } = loadWithIssues(text, NOW);
	return { tasks: [...data.tasks.values(), ...[...data.trash.values()].flatMap((e) => e.tasks)], issues };
};

describe("the repeat of a task in the file", () => {
	it.each<[string, Task]>([
		["a weekly repeat with a count, its date moved alone", GYM],
		["one that counts from completion, with a time", makeTask("water", { scheduled: timed("2026-10-05T07:30"), repeat: DAILY })],
		["a completed day of a repeat", DONE],
		["a completed day that was reopened", { ...DONE, status: "open", completedAt: null }],
	])("%s is read back as it was, in the Trash too", (_name, task) => {
		for (const text of [fileWith([task]), fileWith([], [task])]) {
			const { tasks, issues } = tasksOf(text);
			expect(tasks).toEqual([task]);
			expect(issues).toEqual([]);
			expect(serializeDb(loadWithIssues(text, NOW).data)).toBe(text);
		}
	});

	it("adds nothing to the line of a task without one", () => {
		expect(fileWith([makeTask("plain")])).not.toContain("repeat");
	});

	const unreadable = `Repeating task "Gym" had an unreadable repeat, which was removed; the task no longer repeats.`;
	it.each<[string, object, Partial<Task>, string]>([
		["a rule Logwell does not know", { ...GYM, repeat: { ...WEEKLY, rule: "FREQ=HOURLY" } }, {}, unreadable],
		["a start that is none of its dates", { ...GYM, repeat: { ...WEEKLY, start: day("2026-10-06") } }, {}, unreadable],
		["a start that is no date", { ...GYM, repeat: { ...WEEKLY, start: "2026-10-05" } }, {}, unreadable],
		["no start", { ...GYM, repeat: { rule: WEEKLY.rule } }, {}, unreadable],
		["a switch that is not readable", { ...GYM, repeat: { ...DAILY, fromDone: "yes" } }, {}, unreadable],
		["a text instead of a repeat", { ...GYM, repeat: "every Monday" }, {}, unreadable],
		["no date of its own", { ...GYM, scheduled: null }, { scheduled: null }, `Repeating task "Gym" had no date, so its repeat was removed.`],
		["a task that is completed", { ...GYM, status: "completed", completedAt: NOW }, { status: "completed", completedAt: NOW }, `Repeating task "Gym" was completed, so its repeat was removed.`],
	])("with %s it goes, the task keeps its date, and it is told", (_name, task, rest, issue) => {
		for (const text of [fileWith([task]), fileWith([], [task])]) expect(tasksOf(text)).toEqual({ tasks: [{ ...GYM, repeat: null, ...rest }], issues: [issue] });
	});

	it("stays when the task has one of the older form too, which goes", () => {
		expect(tasksOf(fileWith([{ ...GYM, recurrence: series("2026-10-05", rule()) }]))).toEqual({ tasks: [GYM], issues: [`Repeating task "Gym" had two repeats; the older one was removed.`] });
	});

	it("of the older form stays when the other one is not readable", () => {
		const older = series("2026-10-05", rule());
		expect(tasksOf(fileWith([{ ...GYM, scheduled: null, recurrence: older }])).tasks).toEqual([{ ...GYM, scheduled: null, repeat: null, recurrence: older }]);
	});

	it("goes with no deadline, as a repeating task has none", () => {
		expect(tasksOf(fileWith([{ ...GYM, deadline: day("2026-10-09") }]))).toEqual({ tasks: [GYM], issues: [`Repeating task "Gym" had a deadline, which was removed.`] });
	});

	it.each<[string, object, Task, string]>([
		["is not readable", { ...DONE, repeatOf: { taskId: "gym", date: "Monday" } }, DONE, `Task "Gym" had an unreadable link to the repeat it came from, which was removed.`],
		["is on a task that repeats itself", { ...GYM, repeatOf: { taskId: "gym", date: "2026-09-28" } }, GYM, `Repeating task "Gym" was also marked as a completed day of a repeat; the mark was removed.`],
	])("the day of a repeat goes, and it is told, when it %s", (_name, task, { repeatOf: _day, ...rest }, issue) => {
		expect(tasksOf(fileWith([task]))).toEqual({ tasks: [rest], issues: [issue] });
	});

	it("the day of a repeat stays when the repeating task is gone", () => {
		expect(tasksOf(fileWith([DONE]))).toEqual({ tasks: [DONE], issues: [] });
	});
});

describe("both fields on every way into the database", () => {
	const text = fileWith([GYM, DONE], [{ ...GYM, id: "old" }]);

	it.each<[string, "importMerge" | "importReplace"]>([
		["merged", "importMerge"],
		["put in place of all", "importReplace"],
	])("a backup %s brings them", async (_name, way) => {
		const h = await appHarness();
		const r = h.app.data.previewImport(text);
		if (!r.ok) throw new Error(r.message);
		await h.app.data[way](r.preview);
		await h.store.flush();
		const { tasks, trash } = load(h.dbText());
		expect([tasks.get("gym"), tasks.get("done"), trash.get("b-1")?.tasks]).toEqual([GYM, DONE, [{ ...GYM, id: "old" }]]);
	});

	it("a log of changes replayed on an older copy brings them, and a change of the repeat", async () => {
		const later: Repeat = { ...WEEKLY, start: day("2026-10-12") };
		const h = await recoveredFrom(
			fileWith([]),
			[[{ c: "tasks", id: "gym", v: GYM }], [{ c: "tasks", id: "gym", v: { ...GYM, repeat: later } }, { c: "tasks", id: "done", v: DONE }]],
			NOW,
		);
		expect([h.store.data.tasks.get("gym"), h.store.data.tasks.get("done")]).toEqual([{ ...GYM, repeat: later }, DONE]);
	});
});
