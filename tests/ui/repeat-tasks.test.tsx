// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { COMPLETE_OCCURRENCE_LABEL, SKIP_OCCURRENCE_LABEL } from "../../src/app/RecurrenceService";
import type { TaskInput } from "../../src/app/TaskService";
import type { RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import type { QuickAddModel } from "../../src/ui/quickadd/QuickAddModel";
import { setRepeat } from "../../src/ui/repeatActions";
import { rule } from "../domain/recurrence-fixtures";
import { at, click, contextMenu, day, lastNotice, menuItem, openProp, propRow, propValue, q, quickModel, settle, typeInto } from "./app-helpers";
import { type M7Mount, mountM7, openDetails, rowFor, showInbox, taskById } from "./repeat-helpers";

// What the screens do when a repeating task is completed or skipped, what they say about its repeat, and a repeat that
// starts in the past. The clock is Thursday 2026-10-01, 12:00 in Europe/Berlin.

const FRI = "2026-10-02";
const fridays = rule({ freq: "weekly", weekdays: ["FR"] });

/** "Gym" on every Friday, on `FRI` unless `input` says another date. */
async function gym(r: RepeatRule = fridays, input: Partial<TaskInput> = {}, end?: RepeatEnd, setUp: (m: M7Mount, id: string) => Promise<unknown> = async () => undefined) {
	const m = await mountM7();
	const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: day(FRI), ...input });
	await m.h.app.recurrence.setRepeat(task.id, r, end);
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
		const shown = await row(m);
		expect([q(shown, ".cp-meta-date").textContent, q<HTMLInputElement>(shown, ".cp-task-checkbox").checked]).toEqual(["Fri, Oct 9", false]);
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

	it.each(["Complete", "Skip this occurrence"])("%s from a menu opened before the task went on is refused, and resolves no later date", async (item) => {
		const { m, id } = await gym();
		const menu = await contextMenu(m, await row(m));
		await m.h.app.recurrence.complete(id, FRI);
		await settle();
		menuItem(menu, item).run();
		await settle();
		expect(m.host.messages).toEqual(["This task is not due on that date."]);
		expect([scheduled(m, id), copies(m, id).length]).toEqual([day("2026-10-09"), 1]);
	});

	it.each<[string, (m: M7Mount) => Promise<unknown>, string]>([
		["skipping", (m) => run(m, "Skip this occurrence"), "Skipped"],
		["completing", async (m) => click(q(await row(m), ".cp-task-checkbox")), "Completed"],
	])("%s the last date says that the series has ended", async (_name, resolve, said) => {
		const { m, id } = await gym(fridays, {}, { kind: "count", count: 1 });
		await resolve(m);
		expect(lastNotice(m)!.message).toBe(`${said} "Gym" for Tomorrow. The series has ended.`);
		expect([taskById(m, id).status, taskById(m, id).repeat]).toEqual(["completed", null]);
	});

	it("a plain task completes as before: no notice", async () => {
		const m = await mountM7();
		await m.h.app.tasks.create({ title: "Plain" });
		const section = await showInbox(m);
		await click(q(rowFor(section, "Plain"), ".cp-task-checkbox"));
		expect(m.notices).toEqual([]);
		expect(m.asked).toEqual([]);
	});
});

/** What the row and the details say about the repeat of "Gym". */
async function faces(m: M7Mount) {
	const mark = q(await row(m), ".cp-meta-repeat").getAttribute("aria-label");
	const pane = await openDetails(m, "Gym", false);
	const chip = q(pane, ".cp-due-chip").getAttribute("aria-label");
	await openDetails(m, "Gym");
	return {
		mark,
		chip,
		line: propValue(pane, "repeat"),
		canClearDate: propRow(pane, "scheduled").querySelector(".cp-prop-clear") !== null,
		hasDeadline: pane.querySelector('.cp-prop[data-prop="deadline"]') !== null,
	};
}

const option = (field: HTMLElement, label: string) => [...field.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith(label));
const button = (field: HTMLElement, label: string) => [...field.querySelectorAll("button")].find((b) => b.textContent === label);

/** The custom editor of the picker, opened on the repeat as it is. */
async function customEditor(m: M7Mount): Promise<HTMLElement> {
	const field = await openProp(await openDetails(m, "Gym"), "repeat");
	const custom = option(field, "Custom");
	if (custom !== undefined) await click(custom);
	return field;
}

/** What the custom editor names as the coming dates, without a change. */
const comingText = async (m: M7Mount): Promise<string> => q(await customEditor(m), ".cp-repeat-sum small").textContent;

interface Said {
	name: string;
	rule?: RepeatRule;
	input?: Partial<TaskInput>;
	end?: RepeatEnd;
	/** How many dates were skipped since it started. */
	skips?: number;
	/** What the date chip of the details says, after "Date and details: ". */
	chip: string;
	/** What the Repeat row of the details says. */
	line: string;
	mark: string;
	coming: string;
}

const SAID: Said[] = [
	{ name: "a weekday", chip: "Tomorrow · every Fri", line: "Every Friday", mark: "Repeats every Fri", coming: "Next Oct 2, 9, 16 …" },
	{ name: "a time", input: { scheduled: at(FRI, "18:00") }, chip: "Tomorrow, 18:00 · every Fri", line: "Every Friday", mark: "Repeats every Fri at 18:00", coming: "Next Oct 2, 9, 16 …" },
	{
		name: "a time of another zone",
		rule: { ...fridays, time: "23:00", tz: "America/New_York" },
		chip: "Sat, Oct 3, 05:00 · every Fri", line: "Every Friday, 23:00 New York time", mark: "Repeats every Fri at 23:00 New York time",
		coming: "Next Oct 3, 10, 17 …",
	},
	{ name: "a number of times", end: { kind: "count", count: 10 }, chip: "Tomorrow · every Fri", line: "Every Friday · ends after 10 times", mark: "Repeats every Fri · ends after 10 times", coming: "Next Oct 2, 9, 16 … Dec 4" },
	{ name: "a last day", end: { kind: "date", date: "2026-12-31" }, chip: "Tomorrow · every Fri", line: "Every Friday · ends Dec 31", mark: "Repeats every Fri · ends Dec 31", coming: "Next Oct 2, 9, 16 … Dec 25" },
	{ name: "the last weekday of a month", rule: rule({ freq: "monthly", monthly: { kind: "nth", n: -1, weekday: "FR" } }), input: { scheduled: day("2026-10-30") }, chip: "Fri, Oct 30 · monthly on the last Friday", line: "Monthly · last Fri", mark: "Repeats monthly on the last Friday", coming: "Next Oct 30, Nov 27, Dec 25 …" },
	{ name: "February 29, on it", rule: rule({ freq: "yearly" }), input: { scheduled: day("2028-02-29") }, chip: "Feb 29, 2028 · yearly on Feb 29", line: "Yearly · Feb 29 (or Feb 28)", mark: "Repeats yearly on Feb 29", coming: "Next Feb 29, 2028, Feb 28, 2029, Feb 28, 2030 …" },
	{ name: "February 29, on the 28th of another year", rule: rule({ freq: "yearly" }), input: { scheduled: day("2028-02-29") }, skips: 1, chip: "Feb 28, 2029 · yearly on Feb 29", line: "Yearly · Feb 29 (or Feb 28)", mark: "Repeats yearly on Feb 29", coming: "Next Feb 28 in 2029, 2030, 2031" },
	{ name: "a count from completion", rule: rule({ interval: 3, afterCompletion: true }), chip: "Tomorrow · 3 days after done", line: "3 days after done", mark: "Repeats 3 days after done", coming: "If done today, next Oct 4" },
];

describe("what a repeating task says about its repeat", () => {
	it.each(SAID)("$name: the mark, the details and the coming dates", async ({ rule: r = fridays, input = {}, end, skips = 0, mark, chip, line, coming }) => {
		const { m, id } = await gym(r, input, end);
		for (let i = 0; i < skips; i++) await run(m, "Skip this occurrence");
		expect(taskById(m, id).status).toBe("open");
		expect(await faces(m)).toEqual({ mark, chip: `Date and details: ${chip}`, line, canClearDate: false, hasDeadline: false });
		expect(await comingText(m)).toBe(coming);
	});

	it("names the date it is on first among the coming ones, and the weekday of that date in the presets", async () => {
		const { m } = await gym(fridays, {}, undefined, (m, id) => m.h.app.tasks.update(id, { scheduled: day("2026-10-06") }));
		const { mark, line } = await faces(m);
		expect([mark, line]).toEqual(["Repeats every Fri", "Every Friday"]);
		const field = await openProp(await openDetails(m, "Gym"), "repeat");
		expect(option(field, "Weekly")?.textContent).toBe("Weeklyon Tuesday");
		expect(await comingText(m)).toBe("Next Oct 6, 9, 16 …");
	});

	// A yearly repeat on Friday Oct 2 whose date moved alone to Tuesday Oct 6: the rule it has keeps its day, and a
	// new one starts on the day shown.
	const movedYearly = () => gym(rule({ freq: "yearly" }), {}, undefined, (m, id) => m.h.app.tasks.update(id, { scheduled: day("2026-10-06") }));

	it.each<[string, (field: HTMLElement) => Promise<unknown>, string]>([
		["nothing changed", async () => undefined, "Yearly · Oct 2"],
		["only the end changed", async (field) => click(button(field, "Ends after")), "Yearly · Oct 2"],
		["another interval", async (field) => typeInto(q<HTMLInputElement>(field, '[aria-label="Interval"]'), "2"), "Every 2 years · Oct 6"],
		["weeks instead", async (field) => click(button(field, "Week")), "Every Tuesday"],
	])("words the custom editor of a moved yearly date as it would be saved: %s", async (_name, change, text) => {
		const { m, id } = await movedYearly();
		const field = await customEditor(m);
		await change(field);
		expect(q(field, ".cp-repeat-sum div").textContent).toBe(text);
		await click(button(field, "Done"));
		await settle();
		const line = propValue(await openDetails(m, "Gym"), "repeat");
		expect(line.startsWith(text)).toBe(true);
		expect(taskById(m, id).status).toBe("open");
	});

	it.each<[string, RepeatRule, string]>([
		["a yearly repeat keeps its day", rule({ freq: "yearly" }), "Yearlyon Oct 2"],
		["another one would start on the day shown", fridays, "Yearlyon Oct 6"],
	])("hints the yearly preset on a moved date: %s", async (_name, r, hint) => {
		const { m } = await gym(r, {}, undefined, (m, id) => m.h.app.tasks.update(id, { scheduled: day("2026-10-06") }));
		const field = await openProp(await openDetails(m, "Gym"), "repeat");
		expect(option(field, "Yearly")?.textContent).toBe(hint);
	});

	it.each<[string, Partial<TaskInput>, RepeatRule, RepeatEnd | undefined, string]>([
		["a new rule", {}, rule({ freq: "daily" }), undefined, '"Gym" repeats every day.'],
		["a new end of a rule on February 29", { scheduled: day("2028-02-29") }, rule({ freq: "yearly" }), { kind: "count", count: 5 }, '"Gym" repeats yearly on Feb 29.'],
	])("the notice of %s words the repeat as the task has it", async (_name, input, next, end, message) => {
		const isLeap = input.scheduled !== undefined;
		const { m, id } = await gym(isLeap ? rule({ freq: "yearly" }) : fridays, input);
		if (isLeap) await run(m, "Skip this occurrence");
		await setRepeat(m.host, taskById(m, id), { rule: next, end: end ?? { kind: "never" } }, isLeap ? "2029-02-28" : FRI);
		await settle();
		expect(lastNotice(m)!.message).toBe(message);
	});
});

/** Quick Add with `text`, and with `pick` for what is picked by hand, in the app of `m`; returns the task it saved. */
async function quickAdd(m: M7Mount, text: string, pick: (model: QuickAddModel) => void = () => undefined): Promise<Task> {
	const { m: model } = await quickModel({ h: m.h });
	model.setInput(text);
	pick(model);
	expect(await model.submit()).toBe("saved");
	await settle();
	return [...m.h.app.store.state.tasks.values()].at(-1)!;
}

describe("a repeat that starts in the past", () => {
	const START = "2026-09-28";
	const everyThreeDays = { rule: rule({ interval: 3 }), end: { kind: "never" } } as const;

	it.each<[string, (m: M7Mount) => Promise<Task>]>([
		["typed in Quick Add", (m) => quickAdd(m, "Gym every 3 days starting sep 28 2026")],
		["picked in Quick Add", (m) => quickAdd(m, "Gym", (model) => (model.setDate(START), model.setRepeat(everyThreeDays)))],
		[
			"picked in the details of an overdue task",
			async (m) => {
				const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: day(START) });
				await settle();
				await setRepeat(m.host, task, everyThreeDays, START);
				await settle();
				return taskById(m, task.id);
			},
		],
	])("%s is overdue on that date, and once done goes on to the next one from today", async (_name, make) => {
		const m = await mountM7();
		const { id, ...saved } = await make(m);
		expect([saved.scheduled, saved.repeat]).toEqual([day(START), { rule: "FREQ=DAILY;INTERVAL=3", start: day(START) }]);
		expect(q(await row(m), ".cp-meta-date").classList.contains("is-overdue")).toBe(true);
		await run(m, "Complete");
		// Every 3 days from Sep 28: Oct 1 is today.
		expect(scheduled(m, id)).toEqual(day("2026-10-01"));
	});
});

