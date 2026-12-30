// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { COMPLETE_OCCURRENCE_LABEL, SKIP_OCCURRENCE_LABEL, STOP_REPEATING_LABEL } from "../../src/app/RecurrenceService";
import { EDIT_TASK_LABEL, MOVE_TASK_LABEL, type TaskInput } from "../../src/app/TaskService";
import { writeRepeat } from "../../src/domain/repeat";
import type { DateSpec, RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import { writeTask } from "../../src/ui/actions";
import { rule } from "../domain/recurrence-fixtures";
import { at, click, contextMenu, dateLine, day, dragTo, lastNotice, menuItem, openProp, pressKey, q, settle, typeInto, undoDepth } from "./app-helpers";
import { item, openBoard, stubBoardRects } from "./board-helpers";
import { cal, entry, openCalendar, stubWeek } from "./calendar-helpers";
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

/** How a view is told to move the date a repeating task is on; each says where it goes, and the label its write runs under. */
const ENTRIES: { name: string; to: DateSpec; label: string; move: (m: M7Mount) => Promise<unknown> }[] = [
	{
		name: "the Scheduled field",
		to: at("2026-10-05", "18:00"),
		label: EDIT_TASK_LABEL,
		move: async (m) => {
			const field = await openProp(await openDetails(m, "Gym"), "scheduled");
			await typeInto(dateLine(field), "2026-10-05");
			await pressKey(dateLine(field), "Enter");
		},
	},
	{ name: "a Schedule for… menu item", to: at("2026-10-08", "18:00"), label: EDIT_TASK_LABEL, move: (m) => run(m, "Schedule for next week") },
	{
		name: "a board drag",
		to: at("2026-10-05", "18:00"),
		label: MOVE_TASK_LABEL,
		move: async (m) => {
			await openBoard(m, "Upcoming");
			const rects = stubBoardRects(m.root);
			await dragTo(item(m.root, "Gym"), rects.card("Gym"), rects.columns["2026-10-05"]!);
		},
	},
	{
		name: "a drag in the week",
		to: at("2026-10-03", "19:00"),
		label: EDIT_TASK_LABEL,
		move: async (m) => {
			await openCalendar(m);
			stubWeek(m.root);
			// 18:00 is y 864; 48 px is one hour.
			await dragTo(entry(cal(m.root), "Gym", ".cp-cal-daycol"), { x: 450, y: 870 }, { x: 550, y: 918 });
		},
	},
];

const evening = () => gym(fridays, { scheduled: at(FRI, "18:00") });

describe("moving the date of a repeating task on screen", () => {
	it.each(ENTRIES)("$name asks, and can move only this date", async ({ to, label, move }) => {
		const { m, id } = await evening();
		const before = [taskById(m, id).repeat, undoDepth(m)] as const;
		m.answer.value = "only";
		await move(m);
		expect(m.asked).toHaveLength(1);
		expect([scheduled(m, id), taskById(m, id).repeat]).toEqual([to, before[0]]);
		expect(m.notices).toEqual([{ message: expect.stringMatching(/^Moved "Gym" to (Mon|Thu|Sat), Oct \d at \d\d:00\.$/u) as string, label }]);
		expect(undoDepth(m)).toBe(before[1] + 1);
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect(scheduled(m, id)).toEqual(at(FRI, "18:00"));
	});

	it.each(ENTRIES)("$name asks, and can move this and all later dates", async ({ to, label, move }) => {
		const { m, id } = await evening();
		m.answer.value = "later";
		await move(m);
		expect([scheduled(m, id), taskById(m, id).repeat!.start]).toEqual([to, to]);
		expect(m.notices).toEqual([{ message: expect.stringMatching(/^"Gym" now repeats from (Mon|Thu|Sat), Oct \d\.$/u) as string, label }]);
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect(taskById(m, id).repeat!.start).toEqual(at(FRI, "18:00"));
	});

	it.each(ENTRIES)("$name writes nothing when the question is cancelled", async ({ move }) => {
		const { m } = await evening();
		const { state } = m.h.app.store;
		await move(m);
		expect(m.asked).toHaveLength(1);
		expect(m.h.app.store.state).toBe(state);
		expect(m.notices).toEqual([]);
	});

	const move = (m: M7Mount, id: string, to: DateSpec) => writeTask(m.host, taskById(m, id), { scheduled: to });

	it.each<{ name: string; rule?: RepeatRule; end?: RepeatEnd; to: DateSpec; title: string; lines: string[] }>([
		{ name: "another day", to: at("2026-10-06", "18:00"), title: 'Move "Gym" to Tue, Oct 6 at 18:00?', lines: ["The next one stays on Fri, Oct 9 at 18:00.", "Repeats every Tue at 18:00 from Tue, Oct 6."] },
		{ name: "another time on its own day", to: at(FRI, "20:00"), title: 'Move "Gym" to Fri, Oct 2 at 20:00?', lines: ["The next one stays on Fri, Oct 9 at 18:00.", "Repeats every Fri at 20:00 from Fri, Oct 2."] },
		{ name: "a yearly date, named by its new day", rule: rule({ freq: "yearly" }), to: day("2026-10-06"), title: 'Move "Gym" to Tue, Oct 6?', lines: ["The next one stays on Oct 2, 2027.", "Repeats yearly on Oct 6 from Tue, Oct 6."] },
		{ name: "the last date of a repeat", end: { kind: "count", count: 1 }, to: day("2026-10-06"), title: 'Move "Gym" to Tue, Oct 6?', lines: ["The repeat stays as it is.", "Repeats every Tue from Tue, Oct 6."] },
		{
			name: "a repeat counted from completion",
			rule: rule({ interval: 3, afterCompletion: true }),
			to: day("2026-10-06"),
			title: 'Move "Gym" to Tue, Oct 6?',
			lines: ["The repeat stays as it is.", "Repeats 3 days after done from Tue, Oct 6."],
		},
	])("says what each choice does: $name", async ({ rule: r = fridays, end, to, title, lines }) => {
		const { m, id } = await gym(r, to.kind === "date" ? {} : { scheduled: at(FRI, "18:00") }, end);
		await move(m, id, to);
		expect(m.asked).toEqual([{ title, message: "", buttons: ["Only this date", "This and all later dates"], lines }]);
	});

	it("does not ask when a moved date goes back to its own day, which both choices would do", async () => {
		const { m, id } = await gym(fridays, {}, undefined, (m, id) => m.h.app.tasks.update(id, { scheduled: day("2026-10-06") }));
		const { repeat } = taskById(m, id);
		expect(await move(m, id, day(FRI))).toBe("changed");
		expect(m.asked).toEqual([]);
		expect([scheduled(m, id), taskById(m, id).repeat]).toEqual([day(FRI), repeat]);
		expect(lastNotice(m)!.message).toBe('Moved "Gym" back to Fri, Oct 2.');
	});

	it("neither asks nor writes for the date the task shows", async () => {
		const { m, id } = await gym(fridays, {}, undefined, (m, id) => m.h.app.tasks.update(id, { scheduled: day("2026-10-06") }));
		const { state } = m.h.app.store;
		expect(await move(m, id, day("2026-10-06"))).toBe("same");
		expect(m.asked).toEqual([]);
		expect(m.h.app.store.state).toBe(state);
	});

	it("takes a date before the one it stands for, which moves nothing else", async () => {
		const { m, id } = await gym();
		m.answer.value = "only";
		expect(await move(m, id, day("2026-09-28"))).toBe("changed");
		expect([scheduled(m, id), taskById(m, id).repeat]).toEqual([day("2026-09-28"), writeRepeat(fridays, { kind: "never" }, FRI)]);
	});
});
