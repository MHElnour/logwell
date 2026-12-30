// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { COMPLETE_OCCURRENCE_LABEL, SKIP_OCCURRENCE_LABEL, STOP_REPEATING_LABEL } from "../../src/app/RecurrenceService";
import type { TaskInput } from "../../src/app/TaskService";
import type { RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { at, click, contextMenu, day, lastNotice, menuItem, q, settle } from "./app-helpers";
import { type M7Mount, mountM7, openDetails, rowFor, showInbox, taskById } from "./repeat-helpers";

// What the screens do with a task that keeps its repeat itself (`Task.repeat`): it is a normal task on its date, with the
// menu entries, the texts and the question of a repeating one. The clock is Thursday 2026-10-01, 12:00 in Europe/Berlin.

const FRI = "2026-10-02";
const fridays = rule({ freq: "weekly", weekdays: ["FR"] });

/** "Gym" on every Friday, on `FRI` unless `input` says another date. */
async function gym(r: RepeatRule = fridays, input: Partial<TaskInput> = {}, end?: RepeatEnd, setUp: (m: M7Mount, id: string) => Promise<unknown> = async () => undefined) {
	const m = await mountM7();
	const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: day(FRI), ...input });
	await m.h.app.recurrence.makeRepeating(task.id, r, end);
	await setUp(m, task.id);
	await settle();
	return { m, id: task.id };
}

const row = async (m: M7Mount) => rowFor(await showInbox(m), "Gym");
const scheduled = (m: M7Mount, id: string) => taskById(m, id).scheduled;
const copies = (m: M7Mount, id: string): Task[] => [...m.h.app.store.state.tasks.values()].filter((t) => t.id !== id && t.repeatOf !== undefined);
const run = async (m: M7Mount, item: string) => {
	menuItem(await contextMenu(m, await row(m)), item).run();
	await settle();
};

describe("completing a repeating task on screen", () => {
	it.each<[string, (m: M7Mount) => Promise<unknown>]>([
		["its checkbox", async (m) => click(q(await row(m), ".cp-task-checkbox"))],
		["its menu", (m) => run(m, "Complete")],
		["the checkbox of its details", async (m) => click(q(await openDetails(m, "Gym", false), ".cp-details-top .cp-task-checkbox"))],
	])("with %s: a completed copy stays, the task goes on and nothing is asked about the subtasks", async (_name, complete) => {
		const { m, id } = await gym(fridays, {}, undefined, (m, id) => m.h.app.tasks.create({ title: "Shoes", parentId: id }));
		await complete(m);
		expect(m.asked).toEqual([]);
		expect(scheduled(m, id)).toEqual(day("2026-10-09"));
		expect(copies(m, id).map((t) => [t.status, t.scheduled])).toEqual([["completed", day(FRI)]]);
		expect(lastNotice(m)).toEqual({ message: 'Completed "Gym" for Tomorrow.', label: COMPLETE_OCCURRENCE_LABEL });
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect([scheduled(m, id), copies(m, id)]).toEqual([day(FRI), []]);
	});

	it.each([
		["Complete", COMPLETE_OCCURRENCE_LABEL, 'Completed "Gym" for Tue, Oct 6.'],
		["Skip this occurrence", SKIP_OCCURRENCE_LABEL, 'Skipped "Gym" for Tue, Oct 6.'],
	])("%s of a date that was moved names the day the task showed", async (item, label, message) => {
		const { m, id } = await gym(fridays, {}, undefined, (m, id) => m.h.app.tasks.update(id, { scheduled: day("2026-10-06") }));
		await run(m, item);
		expect(lastNotice(m)).toEqual({ message, label });
		expect(scheduled(m, id)).toEqual(day("2026-10-09"));
	});

	it("says that the series has ended with the last date, and offers no repeat actions afterwards", async () => {
		const { m, id } = await gym(fridays, {}, { kind: "count", count: 1 });
		await run(m, "Skip this occurrence");
		expect(lastNotice(m)!.message).toBe('Skipped "Gym" for Tomorrow. The series has ended.');
		expect([taskById(m, id).status, taskById(m, id).repeat]).toEqual(["completed", null]);
	});
});

describe("the menu of a repeating task", () => {
	it("offers the repeat actions and no clearing of its schedule, as for any repeating task", async () => {
		const { m } = await gym(fridays, { scheduled: at(FRI, "18:00") });
		const menu = await contextMenu(m, await row(m));
		const titles = menu.flatMap((i) => (i === "separator" ? [] : [i.title]));
		expect(titles.slice(titles.indexOf("Complete"), titles.indexOf("Complete") + 4)).toEqual(["Complete", "Skip this occurrence", "Edit repeat…", "Stop repeating"]);
		expect(menuItem(menu, "Clear schedule (change the repeat instead)").disabled).toBe(true);
	});

	it("Stop repeating asks, then completes the task", async () => {
		const { m, id } = await gym();
		m.answer.value = true;
		await run(m, "Stop repeating");
		expect(m.asked.map((a) => a.title)).toEqual(["Stop repeating"]);
		expect([taskById(m, id).status, taskById(m, id).repeat, copies(m, id)]).toEqual(["completed", null, []]);
		expect(lastNotice(m)).toEqual({ message: 'Stopped repeating "Gym".', label: STOP_REPEATING_LABEL });
	});
});
