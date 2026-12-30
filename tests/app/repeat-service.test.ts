import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DUPLICATE_TASK_LABEL, EDIT_TASK_LABEL, MOVE_TASK_LABEL, REOPEN_TASK_LABEL, type TaskInput, type TaskPatch } from "../../src/app/TaskService";
import { COMPLETE_OCCURRENCE_LABEL, EDIT_REPEAT_LABEL, type RecurrenceResult, SKIP_OCCURRENCE_LABEL, STOP_REPEATING_LABEL } from "../../src/app/RecurrenceService";
import { writeRepeat } from "../../src/domain/repeat";
import type { ComingDates } from "../../src/domain/recurrence";
import { compareTasksBySortKey } from "../../src/domain/tasks";
import type { DateSpec, Repeat, RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { at, day, load, makeTask, timed } from "../persistence/fixtures";
import { type AppHarness, appHarness, expectDomainError } from "./harness";

// What the services do with a task that keeps its repeat itself (`Task.repeat`). Which date comes next, and what a move
// or a new rule makes of the repeat, is in tests/domain/repeat-moves.test.ts: these tests check what is written, in how
// many writes, and what Undo brings back. Europe/Berlin; 2026-10-05 is a Monday.

const NOW = "2026-10-05T10:00:00.000Z";
const NOTE = { path: "Gym.md", linkedAt: "2026-10-01T08:00:00.000Z" };
const never: RepeatEnd = { kind: "never" };
const mondays: RepeatRule = rule({ freq: "weekly", weekdays: ["MO"] });
const weekly = (start: string, end: RepeatEnd = never): Repeat => writeRepeat(mondays, end, start);

/** A task on every Monday, on the date `start` stands for unless `scheduled` says another one. */
const gym = (start = "2026-10-05", patch: Partial<Task> = {}): Task =>
	makeTask("gym", { title: "Gym", scheduled: day(start), repeat: weekly(start), descriptionNote: NOTE, ...patch });

/** An app that has these tasks, at `NOW`; nothing in it can be undone yet. */
async function withTasks(...tasks: Task[]): Promise<AppHarness> {
	const h = await appHarness({ now: NOW });
	await h.app.store.run("Seed", (tx) => tasks.forEach((t) => tx.put("tasks", t)), { undoable: false });
	return h;
}

const all = (h: AppHarness): Task[] => [...h.app.store.state.tasks.values()];
const task = (h: AppHarness, id = "gym"): Task => h.app.store.state.tasks.get(id)!;
/** The tasks a command added. */
const added = (h: AppHarness, ...known: string[]): Task[] => all(h).filter((t) => !known.includes(t.id));

/**
 * Runs one command, and checks that it is one write under `label` that Undo takes back whole, and that what it wrote is
 * the same after the file was saved and read again. Returns its result, with the command done.
 */
async function undoable<T>(h: AppHarness, label: string, write: () => Promise<T>): Promise<T> {
	const before = all(h);
	await write();
	expect(h.app.store.undoLabel).toBe(label);
	await h.app.store.undo();
	expect(all(h)).toEqual(before);
	expect(h.app.store.canUndo).toBe(false);
	const result = await write();
	await h.store.flush();
	expect(new Set(load(h.dbText()).tasks.values())).toEqual(new Set(all(h)));
	return result;
}

describe("completing a repeating task", () => {
	const pack = makeTask("pack", { title: "Pack", parentId: "gym", status: "completed", completedAt: "2026-10-05T08:00:00.000Z" });
	const shoes = makeTask("shoes", { title: "Shoes", parentId: "gym" });

	it.each<[string, string, (h: AppHarness) => Promise<unknown>]>([
		["with its checkbox", COMPLETE_OCCURRENCE_LABEL, (h) => h.app.tasks.complete("gym")],
		["with its checkbox, subtasks included", COMPLETE_OCCURRENCE_LABEL, (h) => h.app.tasks.complete("gym", { includeSubtasks: true })],
		["on the date its row showed", COMPLETE_OCCURRENCE_LABEL, (h) => h.app.recurrence.complete("gym", "2026-10-05")],
		["inside another command", "Sync", (h) => h.app.store.run("Sync", (tx) => h.app.tasks.completeOneIn(tx, "gym"))],
	])("%s: leaves a completed copy, goes on with unchecked subtasks, in one write", async (_name, label, write) => {
		const h = await withTasks(gym(), pack, shoes);
		await undoable(h, label, () => write(h));
		expect(task(h)).toEqual(gym("2026-10-12", { descriptionNote: null, modifiedAt: NOW }));
		expect(added(h, "gym", "pack", "shoes")).toEqual([
			{ ...gym(), id: expect.any(String) as string, repeat: null, status: "completed", completedAt: NOW, modifiedAt: NOW, repeatOf: { taskId: "gym", date: "2026-10-05" } },
		]);
		expect([task(h, "pack"), task(h, "shoes")]).toEqual([{ ...pack, status: "open", completedAt: null, modifiedAt: NOW }, shoes]);
	});

	it("says which date was done, and asks nothing about open subtasks", async () => {
		const h = await withTasks(gym(), shoes);
		expect(await h.app.tasks.complete("gym")).toEqual({ kind: "done", completed: 1, label: COMPLETE_OCCURRENCE_LABEL, seriesEnded: false });
		expect(await h.app.recurrence.complete("gym")).toEqual({ wrote: true, label: COMPLETE_OCCURRENCE_LABEL, date: "2026-10-12", seriesEnded: false, deadlineCleared: false } satisfies RecurrenceResult);
	});

	it("done twice in a row leaves two copies, each of its own date", async () => {
		const h = await withTasks(gym());
		await Promise.all([h.app.tasks.complete("gym"), h.app.tasks.complete("gym")]);
		expect(added(h, "gym").map((t) => t.repeatOf?.date)).toEqual(["2026-10-05", "2026-10-12"]);
		expect(task(h).scheduled).toEqual(day("2026-10-19"));
	});

	it("on its last date is completed itself, with its note and the subtasks left as they are", async () => {
		const last = gym("2026-10-05", { repeat: weekly("2026-10-05", { kind: "count", count: 1 }) });
		const h = await withTasks(last, pack, shoes);
		const r = await undoable(h, COMPLETE_OCCURRENCE_LABEL, () => h.app.tasks.complete("gym"));
		expect(r).toMatchObject({ seriesEnded: true });
		expect(all(h)).toEqual([{ ...last, repeat: null, status: "completed", completedAt: NOW, modifiedAt: NOW, repeatOf: { taskId: "gym", date: "2026-10-05" } }, pack, shoes]);
	});

	it("a task that started to repeat after the click is not completed as a plain one", async () => {
		const h = await withTasks(gym("2026-10-05", { repeat: null }));
		const starts = h.app.store.run("Edit repeat", (tx) => tx.put("tasks", gym()));
		const message = await expectDomainError(h.app.tasks.complete("gym"), "InvalidValue");
		await starts;
		expect(message).toBe("This task repeats now; complete it again.");
		expect(all(h)).toEqual([gym()]);
	});
});

describe("skipping a date of a repeating task", () => {
	it("goes on to the next date, leaves no copy and unchecks the subtasks, in one write", async () => {
		const h = await withTasks(gym(), makeTask("pack", { parentId: "gym", status: "completed", completedAt: NOW }));
		const r = await undoable(h, SKIP_OCCURRENCE_LABEL, () => h.app.recurrence.skip("gym", "2026-10-05"));
		expect(r).toEqual({ wrote: true, label: SKIP_OCCURRENCE_LABEL, date: "2026-10-05", seriesEnded: false, deadlineCleared: false });
		expect(added(h, "pack")).toEqual([gym("2026-10-12", { descriptionNote: null, modifiedAt: NOW })]);
		expect(task(h, "pack").status).toBe("open");
	});

	it("on its last date completes it, as no completed day of the repeat, and leaves the subtasks as they are", async () => {
		const pack = makeTask("pack", { parentId: "gym", status: "completed", completedAt: "2026-10-05T08:00:00.000Z" });
		const h = await withTasks(gym("2026-10-05", { repeat: weekly("2026-10-05", { kind: "date", date: "2026-10-11" }) }), pack);
		expect(await undoable(h, SKIP_OCCURRENCE_LABEL, () => h.app.recurrence.skip("gym"))).toMatchObject({ seriesEnded: true });
		expect(all(h)).toEqual([gym("2026-10-05", { repeat: null, status: "completed", completedAt: NOW, modifiedAt: NOW }), pack]);
	});
});

describe("a row that is out of date", () => {
	it.each(["complete", "skip"] as const)("cannot %s the date the task has moved on to", async (action) => {
		const h = await withTasks(gym("2026-10-12", { scheduled: day("2026-10-14") }));
		for (const shown of ["2026-10-05", "2026-10-14"]) {
			expect(await expectDomainError(h.app.recurrence[action]("gym", shown), "InvalidValue")).toBe("This task is not due on that date.");
		}
		expect(h.app.store.canUndo).toBe(false);
		// A date that was moved alone is still the date of the rule it stands for.
		expect((await h.app.recurrence[action]("gym", "2026-10-12")).date).toBe("2026-10-12");
	});
});

describe("changing the repeat", () => {
	const RESULT: RecurrenceResult = { wrote: true, label: EDIT_REPEAT_LABEL, date: null, seriesEnded: false, deadlineCleared: false };

	it("starts the new rule on the date the task shows, in one write", async () => {
		const h = await withTasks(gym("2026-10-05", { scheduled: day("2026-10-07") }));
		const fridays = rule({ freq: "weekly", weekdays: ["FR"] });
		expect(await undoable(h, EDIT_REPEAT_LABEL, () => h.app.recurrence.setRepeat("gym", fridays, { kind: "count", count: 4 }))).toEqual(RESULT);
		expect(all(h)).toEqual([gym("2026-10-09", { repeat: writeRepeat(fridays, { kind: "count", count: 4 }, "2026-10-09"), modifiedAt: NOW })]);
	});

	it("takes the week start of the setting for a rule every 2 weeks", async () => {
		const h = await withTasks(gym());
		h.app.settings.weekStart = () => "SU";
		await h.app.recurrence.setRepeat("gym", { ...mondays, interval: 2 });
		expect(task(h).repeat?.rule).toBe("FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO");
	});

	it("to the same rule and end writes nothing", async () => {
		const h = await withTasks(gym());
		expect(await h.app.recurrence.setRepeat("gym", mondays, never)).toEqual({ ...RESULT, wrote: false });
		expect(h.app.store.canUndo).toBe(false);
	});

	it("to an end that leaves it no date is refused", async () => {
		const h = await withTasks(gym());
		expect(await expectDomainError(h.app.recurrence.setRepeat("gym", mondays, { kind: "date", date: "2026-10-01" }), "InvalidValue")).toBe("Ends before its first date.");
		expect(all(h)).toEqual([gym()]);
	});

	it("to Never keeps the date the task is on, its note and its subtasks", async () => {
		const pack = makeTask("pack", { parentId: "gym", status: "completed", completedAt: NOW });
		const h = await withTasks(gym("2026-10-05", { scheduled: day("2026-10-07") }), pack);
		expect(await undoable(h, EDIT_REPEAT_LABEL, () => h.app.recurrence.setRepeat("gym", null))).toEqual(RESULT);
		expect(all(h)).toEqual([gym("2026-10-05", { scheduled: day("2026-10-07"), repeat: null, modifiedAt: NOW }), pack]);
	});

	it("Stop repeating completes the task where it is, as no completed day of the repeat", async () => {
		const h = await withTasks(gym());
		expect(await undoable(h, STOP_REPEATING_LABEL, () => h.app.recurrence.stop("gym"))).toEqual({ ...RESULT, label: STOP_REPEATING_LABEL, seriesEnded: true });
		expect(all(h)).toEqual([gym("2026-10-05", { repeat: null, status: "completed", completedAt: NOW, modifiedAt: NOW })]);
	});
});

describe("moving a repeating task", () => {
	const WEDNESDAY = day("2026-10-07");
	const other = makeTask("other", { sortKey: "b" });

	it.each<[string, TaskPatch]>([
		["without a question", { scheduled: WEDNESDAY }],
		["alone", { scheduled: WEDNESDAY, occurrence: { date: "2026-10-05", scope: "only" } }],
	])("moves only this date when it is moved %s", async (_name, patch) => {
		const h = await withTasks(gym(), other);
		const r = await undoable(h, EDIT_TASK_LABEL, () => h.app.tasks.update("gym", patch));
		expect(r).toEqual({ task: gym("2026-10-05", { scheduled: WEDNESDAY, modifiedAt: NOW }), warnings: [], changed: true });
		expect(all(h)).toEqual([r.task, other]);
	});

	it("dropped at another place moves only this date, in the same write", async () => {
		const h = await withTasks(gym(), other);
		await undoable(h, MOVE_TASK_LABEL, () => h.app.tasks.place("gym", ["other", "gym"], { scheduled: WEDNESDAY }));
		expect(task(h)).toEqual(gym("2026-10-05", { scheduled: WEDNESDAY, sortKey: task(h).sortKey, modifiedAt: NOW }));
		expect(task(h).sortKey > "b").toBe(true);
	});

	it("moves the repeat too when every later one goes along, and says where it is now", async () => {
		const until = gym("2026-10-05", { repeat: weekly("2026-10-05", { kind: "date", date: "2026-10-06" }) });
		const h = await withTasks(until);
		const to = at("2026-10-07", "23:30", "America/New_York");
		const r = await undoable(h, EDIT_TASK_LABEL, () => h.app.tasks.update("gym", { scheduled: to, occurrence: { date: "2026-10-05", scope: "later" } }));
		// 23:30 in New York is on the next day here.
		expect(r.reanchored).toEqual({ date: "2026-10-08", endCleared: true });
		expect(all(h)).toEqual([gym("2026-10-05", { scheduled: to, repeat: { rule: "FREQ=WEEKLY;BYDAY=WE", start: to }, modifiedAt: NOW })]);
	});

	it.each<[string, Task, TaskPatch]>([
		["the date it is on", gym("2026-10-05", { scheduled: WEDNESDAY }), { scheduled: WEDNESDAY }],
		["the date it is on, with every later one", gym(), { scheduled: day("2026-10-05"), occurrence: { date: "2026-10-05", scope: "later" } }],
	])("to %s writes nothing", async (_name, t, patch) => {
		const h = await withTasks(t);
		expect(await h.app.tasks.update("gym", patch)).toEqual({ task: t, warnings: [], changed: false });
		expect(h.app.store.canUndo).toBe(false);
	});

	it("back to its own date and time undoes a move of only this date", async () => {
		const h = await withTasks(gym("2026-10-05", { scheduled: WEDNESDAY }));
		await h.app.tasks.update("gym", { scheduled: day("2026-10-05") });
		expect(all(h)).toEqual([gym("2026-10-05", { modifiedAt: NOW })]);
	});

	it("every later one takes the day it was moved to alone, when it stays there", async () => {
		const h = await withTasks(gym("2026-10-05", { scheduled: WEDNESDAY }));
		await h.app.tasks.update("gym", { scheduled: WEDNESDAY, occurrence: { date: "2026-10-05", scope: "later" } });
		expect(task(h).repeat).toEqual({ rule: "FREQ=WEEKLY;BYDAY=WE", start: WEDNESDAY });
	});

	it("to a time the clock change skips is put on the next one, and told", async () => {
		const h = await withTasks(gym());
		const r = await h.app.tasks.update("gym", { scheduled: timed("2027-03-28T02:30") });
		expect(r).toMatchObject({ task: { scheduled: timed("2027-03-28T03:30") }, warnings: ["dst-gap"] });
	});

	it("without a date it no longer repeats", async () => {
		const h = await withTasks(gym());
		await undoable(h, EDIT_TASK_LABEL, () => h.app.tasks.update("gym", { scheduled: null }));
		expect(all(h)).toEqual([gym("2026-10-05", { scheduled: null, repeat: null, modifiedAt: NOW })]);
	});

	it.each<[string, TaskPatch, string]>([
		["a date it has moved on from", { scheduled: WEDNESDAY, occurrence: { date: "2026-09-28", scope: "only" } }, "This task is not due on that date."],
		["a coming date", { scheduled: WEDNESDAY, occurrence: { date: "2026-10-12", scope: "only" } }, "This task is not due on that date."],
		["a date to none", { scheduled: null, occurrence: { date: "2026-10-05", scope: "only" } }, "The date is not valid."],
	])("%s is refused", async (_name, patch, message) => {
		const h = await withTasks(gym());
		expect(await expectDomainError(h.app.tasks.update("gym", patch), "InvalidValue")).toBe(message);
		expect(all(h)).toEqual([gym()]);
	});
});

describe("other edits of a repeating task", () => {
	it("change the task and leave its repeat alone", async () => {
		const h = await withTasks(gym(), makeTask("pack", { parentId: "gym" }));
		const home = await h.app.categories.create("Home");
		await h.app.tasks.update("gym", { title: "Swim", categoryId: home.id, plannedDurationMin: 30, urgent: true });
		expect(task(h)).toEqual(gym("2026-10-05", { title: "Swim", categoryId: home.id, plannedDurationMin: 30, urgent: true, sortKey: task(h).sortKey, modifiedAt: NOW }));
		expect(task(h, "pack").categoryId).toBe(home.id);
	});

	it.each<[string, (h: AppHarness) => Promise<unknown>, string]>([
		["a deadline", (h) => h.app.tasks.update("gym", { deadline: day("2026-10-09") }), "A repeating task has no deadline."],
		["a place under another task", (h) => h.app.tasks.setParent("gym", "trip"), "A repeating task cannot be a subtask."],
	])("%s is refused", async (_name, write, message) => {
		const h = await withTasks(gym(), makeTask("trip"));
		expect(await expectDomainError(write(h), "InvalidValue")).toBe(message);
		expect(task(h)).toEqual(gym());
	});

	it("deleted and restored it repeats as before, and its completed days stay", async () => {
		const h = await withTasks(gym());
		await h.app.tasks.complete("gym");
		const before = all(h);
		const { batchId } = await h.app.tasks.delete("gym");
		expect(all(h)).toEqual(before.filter((t) => t.id !== "gym"));
		await h.app.tasks.restore(batchId);
		expect(new Set(all(h))).toEqual(new Set(before));
	});
});

describe("a completed day of a repeat", () => {
	const DAY = { taskId: "gym", date: "2026-09-28" };
	const done = gym("2026-09-28", { id: "done", repeat: null, status: "completed", completedAt: "2026-09-28T09:00:00.000Z", repeatOf: DAY });

	it("opens again as a normal task beside the repeating one, which stays as it is", async () => {
		const h = await withTasks(gym(), done, makeTask("next", { sortKey: "b" }));
		await undoable(h, REOPEN_TASK_LABEL, () => h.app.tasks.reopen("done"));
		const { sortKey } = task(h, "done");
		expect(all(h)).toEqual([gym(), { ...done, status: "open", completedAt: null, sortKey, modifiedAt: NOW }, makeTask("next", { sortKey: "b" })]);
		expect(gym().sortKey < sortKey && sortKey < "b").toBe(true);
	});

	it("opened again, a task dropped between the two changes no other completed day", async () => {
		const others = ["a", "z"].map((id) => ({ ...done, id }));
		const h = await withTasks(gym(), done, ...others, makeTask("next", { sortKey: "b" }));
		await h.app.tasks.reopen("done");
		const shown = () => ["gym", "done", "next"].map((id) => task(h, id)).sort(compareTasksBySortKey).map((t) => t.id);
		const [first, second] = shown();
		await h.app.tasks.place("next", [first!, "next", second!]);
		expect(shown()).toEqual([first, "next", second]);
		expect(others.map((t) => task(h, t.id))).toEqual(others);
	});

	it("completed again is completed as a plain task", async () => {
		const h = await withTasks(gym(), { ...done, status: "open", completedAt: null });
		await undoable(h, "Complete task", () => h.app.tasks.complete("done"));
		expect(all(h)).toEqual([gym(), { ...done, completedAt: NOW, modifiedAt: NOW }]);
	});
});

describe("a duplicate", () => {
	it("of a repeating task repeats too, on the same date", async () => {
		const h = await withTasks(gym("2026-10-05", { scheduled: day("2026-10-07") }));
		const copy = await undoable(h, DUPLICATE_TASK_LABEL, () => h.app.tasks.duplicate("gym"));
		expect(copy).toEqual(gym("2026-10-05", { id: copy.id, scheduled: day("2026-10-07"), descriptionNote: { ...NOTE, linkedAt: NOW }, sortKey: copy.sortKey, createdAt: NOW, modifiedAt: NOW }));
	});

	it("of a completed day, or of a task with one as its subtask, is no day of the repeat", async () => {
		const repeatOf = { taskId: "old", date: "2026-09-28" };
		const h = await withTasks(makeTask("trip", { status: "completed", completedAt: NOW, repeatOf }), makeTask("pack", { parentId: "trip", repeatOf }));
		await undoable(h, DUPLICATE_TASK_LABEL, () => h.app.tasks.duplicate("trip"));
		const copies = added(h, "trip", "pack");
		expect(copies).toHaveLength(2);
		expect(copies.filter((t) => "repeatOf" in t)).toEqual([]);
		expect([task(h, "trip"), task(h, "pack")].map((t) => t.repeatOf)).toEqual([repeatOf, repeatOf]);
	});
});

describe("making a task repeat", () => {
	const plain = (patch: Partial<Task> = {}): Task => makeTask("gym", { title: "Gym", ...patch });

	it.each<[string, Partial<Task>, RepeatRule, DateSpec, string]>([
		["from the date it has", { scheduled: day("2026-10-08") }, rule(), day("2026-10-08"), "FREQ=DAILY"],
		["from the first date the rule gives from there on", { scheduled: day("2026-10-08") }, mondays, day("2026-10-12"), "FREQ=WEEKLY;BYDAY=MO"],
		["from the first day of the month it names", { scheduled: day("2026-10-08") }, rule({ freq: "monthly", monthly: { kind: "day", day: 3 } }), day("2026-11-03"), "FREQ=MONTHLY;BYMONTHDAY=3"],
		["at the time it has", { scheduled: at("2026-10-08", "09:00", "America/New_York") }, rule(), at("2026-10-08", "09:00", "America/New_York"), "FREQ=DAILY"],
		["from today without a date", {}, rule({ interval: 3, afterCompletion: true }), day("2026-10-05"), "FREQ=DAILY;INTERVAL=3"],
		["from the date it is overdue on", { scheduled: day("2026-10-01") }, rule(), day("2026-10-01"), "FREQ=DAILY"],
	])("starts it %s, in one write", async (_name, patch, r, start, text) => {
		const h = await withTasks(plain({ ...patch, descriptionNote: NOTE }));
		expect(await undoable(h, EDIT_REPEAT_LABEL, () => h.app.recurrence.setRepeat("gym", r))).toMatchObject({ wrote: true, deadlineCleared: false });
		const repeat: Repeat = { rule: text, start, ...(r.afterCompletion ? { fromDone: true } : {}) };
		expect(all(h)).toEqual([plain({ descriptionNote: NOTE, scheduled: start, repeat, modifiedAt: NOW })]);
	});

	it("clears its deadline and says so", async () => {
		const h = await withTasks(plain({ deadline: day("2026-10-20") }));
		expect(await undoable(h, EDIT_REPEAT_LABEL, () => h.app.recurrence.setRepeat("gym", rule(), { kind: "count", count: 3 }))).toMatchObject({ deadlineCleared: true });
		expect(all(h)).toEqual([plain({ scheduled: day("2026-10-05"), repeat: { rule: "FREQ=DAILY;COUNT=3", start: day("2026-10-05") }, modifiedAt: NOW })]);
	});

	it("no repeat on a task that has none writes nothing", async () => {
		const h = await withTasks(plain());
		expect(await h.app.recurrence.setRepeat("gym", null)).toMatchObject({ wrote: false, label: EDIT_REPEAT_LABEL });
		expect(all(h)).toEqual([plain()]);
	});

	it("a completed day of another repeat is open again and no longer that day, until Undo", async () => {
		const done = plain({ scheduled: day("2026-10-02"), status: "completed", completedAt: "2026-10-02T09:00:00.000Z", repeatOf: { taskId: "old", date: "2026-10-02" } });
		const h = await withTasks(done);
		await undoable(h, EDIT_REPEAT_LABEL, () => h.app.recurrence.setRepeat("gym", rule()));
		expect(all(h)).toEqual([plain({ scheduled: day("2026-10-02"), repeat: writeRepeat(rule(), never, "2026-10-02"), modifiedAt: NOW })]);
		await h.app.store.undo();
		expect(all(h)).toEqual([done]);
	});

	it.each<[string, Task, RepeatRule, RepeatEnd | undefined, string]>([
		["a subtask", plain({ parentId: "trip" }), rule(), undefined, "A subtask cannot repeat."],
		["a rule that cannot be", plain(), rule({ interval: 0 }), undefined, "Repeat every 1 to 999."],
		["an end that leaves it no date", plain(), rule(), { kind: "date", date: "2026-10-04" }, "Ends before its first date."],
		["an end before the first weekday of the rule", plain(), mondays, { kind: "date", date: "2026-10-04" }, "Ends before its first date."],
		["a count of none", plain(), rule(), { kind: "count", count: 0 }, "End after 1 to 999 times."],
	])("is refused for %s", async (_name, t, r, end, message) => {
		const h = await withTasks(makeTask("trip"), t);
		expect(await expectDomainError(h.app.recurrence.setRepeat("gym", r, end), "InvalidValue")).toBe(message);
		expect(task(h)).toEqual(t);
	});
});

describe("creating a repeating task", () => {
	const fridays: RepeatRule = rule({ freq: "weekly", weekdays: ["FR"] });
	const create = (h: AppHarness, input: Partial<TaskInput>, r: RepeatRule, end?: RepeatEnd) => h.app.tasks.create({ title: "Gym", ...input, repeat: { rule: r, end } });

	it.each<[string, Partial<TaskInput>, RepeatRule, RepeatEnd | undefined, DateSpec, string]>([
		["on the typed date", { scheduled: day("2026-10-08") }, rule(), undefined, day("2026-10-08"), "FREQ=DAILY"],
		["at the typed time", { scheduled: at("2026-10-08", "09:00") }, rule(), undefined, at("2026-10-08", "09:00"), "FREQ=DAILY"],
		["at the time and zone of the rule", {}, rule({ time: "09:00", tz: "Europe/Berlin" }), undefined, at("2026-10-05", "09:00"), "FREQ=DAILY"],
		["on today without a date", {}, rule(), undefined, day("2026-10-05"), "FREQ=DAILY"],
		["on today, which may also be where it ends", {}, rule(), { kind: "date", date: "2026-10-05" }, day("2026-10-05"), "FREQ=DAILY;UNTIL=20261005"],
		["with a linked note", { notePath: "Gym.md" }, fridays, undefined, day("2026-10-09"), "FREQ=WEEKLY;BYDAY=FR"],
	])("puts it %s, in one write", async (_name, input, r, end, start, text) => {
		const h = await withTasks();
		await h.app.tasks.create({ title: "Read" });
		const known = all(h).map((t) => t.id);
		const result = await create(h, input, r, end);
		expect(h.app.store.undoLabel).toBe("Create task");
		expect(added(h, ...known)).toEqual([result.task]);
		expect(result.task).toMatchObject({ scheduled: start, repeat: { rule: text, start }, deadline: null, descriptionNote: input.notePath === undefined ? null : { path: input.notePath } });
		await h.app.store.undo();
		expect(all(h).map((t) => t.id)).toEqual(known);
	});

	it("takes the week start of the setting for a rule every 2 weeks", async () => {
		const h = await withTasks();
		h.app.settings.weekStart = () => "SU";
		const { task: made } = await create(h, {}, { ...mondays, interval: 2 });
		expect(made.repeat?.rule).toBe("FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO");
	});

	it.each<[string, Partial<TaskInput>, RepeatRule, RepeatEnd | undefined, string]>([
		["a deadline", { deadline: day("2026-10-09") }, rule(), undefined, "A repeating task has no deadline."],
		["a subtask", { parentId: "trip" }, rule(), undefined, "A subtask cannot repeat."],
		["a rule that cannot be", {}, rule({ interval: 0 }), undefined, "Repeat every 1 to 999."],
		["an end before the typed date", { scheduled: day("2026-10-08") }, rule(), { kind: "date", date: "2026-10-07" }, "Ends before its first date."],
		["an end yesterday, without a date", {}, rule(), { kind: "date", date: "2026-10-04" }, "Ends before its first date."],
		["an end before the first weekday of the rule", {}, fridays, { kind: "date", date: "2026-10-07" }, "Ends before its first date."],
		["an end before the day of a typed time", { scheduled: at("2026-10-08", "09:00", "America/New_York") }, rule(), { kind: "date", date: "2026-10-07" }, "Ends before its first date."],
	])("is refused for %s, and writes nothing", async (_name, input, r, end, message) => {
		const h = await withTasks(makeTask("trip"));
		expect(await expectDomainError(create(h, input, r, end), "InvalidValue")).toBe(message);
		expect(all(h)).toEqual([makeTask("trip")]);
		expect(h.app.store.canUndo).toBe(false);
	});
});

describe("a task that does not repeat", () => {
	it.each<[string, (h: AppHarness) => Promise<unknown>]>([
		["be completed on a date of a repeat", (h) => h.app.recurrence.complete("trip", "2026-10-05")],
		["be skipped", (h) => h.app.recurrence.skip("trip")],
		["stop repeating", (h) => h.app.recurrence.stop("trip")],
	])("cannot %s", async (_name, write) => {
		const h = await withTasks(makeTask("trip"));
		expect(await expectDomainError(write(h), "InvalidValue")).toBe("This task does not repeat.");
		expect(all(h)).toEqual([makeTask("trip")]);
	});
});

describe("the dates a change of the repeat would lead to", () => {
	it.each<[string, Task, RepeatRule, RepeatEnd, ComingDates | string]>([
		["of a repeating task, with its last one", gym(), mondays, { kind: "count", count: 4 }, { dates: ["2026-10-05", "2026-10-12", "2026-10-19"], last: "2026-10-26" }],
		["of a task that would start to repeat", makeTask("gym"), rule(), never, { dates: ["2026-10-05", "2026-10-06", "2026-10-07"], last: null }],
		["or why it is refused", gym(), mondays, { kind: "date", date: "2026-10-01" }, "Ends before its first date."],
		["or why a subtask is refused", makeTask("gym", { parentId: "trip" }), rule(), never, "A subtask cannot repeat."],
	])("#247: are given %s, and nothing is written", async (_name, t, r, end, expected) => {
		const h = await withTasks(makeTask("trip"), t);
		const before = h.app.store.state;
		expect(h.app.recurrence.datesAfterEdit("gym", r, end, 3)).toEqual(expected);
		expect(h.app.store.state).toBe(before);
	});
});

describe("a repeating task of an older file", () => {
	const GYM = "4f5a6b7c-8d9e-4fa0-b1c2-d3e4f5a6b7c8";

	it.each<[string, string, (h: AppHarness) => Promise<unknown>]>([
		["completed", COMPLETE_OCCURRENCE_LABEL, (h) => h.app.recurrence.complete(GYM)],
		["given another repeat", EDIT_REPEAT_LABEL, (h) => h.app.recurrence.setRepeat(GYM, rule())],
		["moved", EDIT_TASK_LABEL, (h) => h.app.tasks.update(GYM, { scheduled: day("2026-10-20") })],
	])("is %s, and Undo brings it back as the update left it, not further", async (_name, label, write) => {
		const h = await appHarness({ now: "2026-10-08T10:00:00.000Z", initial: readFileSync("tests/fixtures/schema-v8.cpbase", "utf8") });
		expect(task(h, GYM).repeat).not.toBeNull();
		expect(h.app.store.canUndo).toBe(false);
		await undoable(h, label, () => write(h));
	});
});
