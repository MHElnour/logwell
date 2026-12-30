import { describe, expect, it } from "vitest";
import { COMPLETE_OCCURRENCE_LABEL, type RecurrenceResult, SKIP_OCCURRENCE_LABEL } from "../../src/app/RecurrenceService";
import { writeRepeat } from "../../src/domain/repeat";
import type { Repeat, RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { day, load, makeTask } from "../persistence/fixtures";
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

	it("on its last date is completed itself, with its note and the subtasks unchecked", async () => {
		const last = gym("2026-10-05", { repeat: weekly("2026-10-05", { kind: "count", count: 1 }) });
		const h = await withTasks(last, pack);
		const r = await undoable(h, COMPLETE_OCCURRENCE_LABEL, () => h.app.tasks.complete("gym"));
		expect(r).toMatchObject({ seriesEnded: true });
		expect(all(h).map((t) => t.id)).toEqual(["gym", "pack"]);
		expect(task(h)).toEqual({ ...last, repeat: null, status: "completed", completedAt: NOW, modifiedAt: NOW, repeatOf: { taskId: "gym", date: "2026-10-05" } });
		expect(task(h, "pack").status).toBe("open");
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

	it("on its last date completes it, as no completed day of the repeat", async () => {
		const h = await withTasks(gym("2026-10-05", { repeat: weekly("2026-10-05", { kind: "date", date: "2026-10-11" }) }));
		expect(await undoable(h, SKIP_OCCURRENCE_LABEL, () => h.app.recurrence.skip("gym"))).toMatchObject({ seriesEnded: true });
		expect(all(h)).toEqual([gym("2026-10-05", { repeat: null, status: "completed", completedAt: NOW, modifiedAt: NOW })]);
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
