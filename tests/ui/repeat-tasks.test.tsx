// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMPLETE_OCCURRENCE_LABEL, SKIP_OCCURRENCE_LABEL, STOP_REPEATING_LABEL } from "../../src/app/RecurrenceService";
import { EDIT_TASK_LABEL, MOVE_TASK_LABEL, type TaskInput } from "../../src/app/TaskService";
import { writeRepeat } from "../../src/domain/repeat";
import type { DateSpec, RepeatEnd, RepeatRule, Task } from "../../src/domain/types";
import { writeTask } from "../../src/ui/actions";
import type { QuickAddModel } from "../../src/ui/quickadd/QuickAddModel";
import { setRepeat } from "../../src/ui/repeatActions";
import { rule } from "../domain/recurrence-fixtures";
import { at, click, contextMenu, dateLine, day, dragTo, lastNotice, menuItem, openProp, pressKey, propRow, propValue, q, quickModel, settle, typeInto, undoDepth } from "./app-helpers";
import { item, openBoard, stubBoardRects } from "./board-helpers";
import { cal, entries, entry, entryName, openCalendar, stubMonth, stubWeek } from "./calendar-helpers";
import { type M7Mount, mountM7, openDetails, rowFor, showInbox, taskById } from "./repeat-helpers";

// What the screens do with a task that keeps its repeat itself (`Task.repeat`): it is a normal task on its date, with the
// menu entries, the texts and the question of a repeating one. The clock is Thursday 2026-10-01, 12:00 in Europe/Berlin.

const FRI = "2026-10-02";
const fridays = rule({ freq: "weekly", weekdays: ["FR"] });

/** "Gym" on every Friday, on `FRI` unless `input` says another date. */
async function gym(r: RepeatRule = fridays, input: Partial<TaskInput> = {}, end?: RepeatEnd, setUp: (m: M7Mount, id: string) => Promise<unknown> = async () => undefined) {
	const m = await mountM7();
	const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled: day(FRI), ...input });
	await m.h.app.recurrence.setRepeat(task.id, r, undefined, end);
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
	{
		name: "a drag in the month",
		to: at("2026-10-06", "18:00"),
		label: EDIT_TASK_LABEL,
		move: async (m) => {
			await openCalendar(m);
			await click([...cal(m.root).querySelectorAll("button")].find((b) => b.textContent === "Month"));
			stubMonth(m.root);
			await dragTo(entry(cal(m.root), "Gym", ".cp-cal-cell"), { x: 450, y: 50 }, { x: 150, y: 150 });
		},
	},
	{
		name: "a board drag under another sort",
		to: at("2026-10-05", "18:00"),
		label: EDIT_TASK_LABEL,
		move: async (m) => {
			await openBoard(m, "Upcoming");
			await click(m.root.querySelector('.cp-tasks [aria-label="View options"]'));
			menuItem(m.host.menus.at(-1), "Sort: by priority").run();
			await settle();
			const rects = stubBoardRects(m.root);
			await dragTo(item(m.root, "Gym"), rects.card("Gym"), rects.columns["2026-10-05"]!);
		},
	},
	{
		name: "a card moved with the keyboard",
		to: at("2026-10-03", "18:00"),
		label: MOVE_TASK_LABEL,
		move: async (m) => {
			await openBoard(m, "Upcoming");
			item(m.root, "Gym").focus();
			await pressKey(item(m.root, "Gym"), "ArrowRight", { altKey: true });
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
		expect(m.notices).toEqual([{ message: expect.stringMatching(/^Moved "Gym" to (Mon|Tue|Thu|Sat), Oct \d at \d\d:00\.$/u) as string, label }]);
		expect(undoDepth(m)).toBe(before[1] + 1);
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect(scheduled(m, id)).toEqual(at(FRI, "18:00"));
	});

	it.each(ENTRIES)("$name asks, and can move this and all later dates", async ({ to, label, move }) => {
		const { m, id } = await evening();
		m.answer.value = "later";
		await move(m);
		expect([scheduled(m, id), taskById(m, id).repeat!.start]).toEqual([to, to]);
		expect(m.notices).toEqual([{ message: expect.stringMatching(/^"Gym" now repeats from (Mon|Tue|Thu|Sat), Oct \d\.$/u) as string, label }]);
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

describe("a repeating task in the calendar", () => {
	const month = async (m: M7Mount) => {
		const root = await openCalendar(m);
		await click([...root.querySelectorAll("button")].find((b) => b.textContent === "Month"));
		return cal(m.root);
	};

	it("is one entry on its date, which can be moved, and a preview on each coming date, which cannot", async () => {
		const { m } = await gym();
		const [own, preview, ...more] = entries(await month(m), "Gym");
		expect(entryName(own!)).toBe("Gym, Fri Oct 2, all day, repeats");
		expect(entryName(preview!)).toBe("Gym, Fri Oct 9, all day, repeats, future occurrence");
		expect([own, preview].map((e) => ["is-repeat", "is-future", "is-fixed"].filter((c) => e!.classList.contains(c)))).toEqual([["is-repeat"], ["is-repeat", "is-future", "is-fixed"]]);
		expect([own, preview].map((e) => e!.querySelector(".cp-cal-repeat") !== null)).toEqual([true, true]);
		// The month grid goes on to Sunday Nov 1.
		expect(more).toHaveLength(3);
	});

	it("opens the task from a preview, as it is today", async () => {
		const { m } = await gym();
		await click(entries(await month(m), "Gym")[1]);
		const pane = q(m.root, ".cp-details");
		expect(q(pane, ".cp-due-chip").getAttribute("aria-label")).toBe("Date and details: Tomorrow · every Fri");
		expect(pane.querySelector(".cp-day")).toBeNull();
	});

	it("has no resize handle, as any repeating task", async () => {
		const { m } = await gym(fridays, { scheduled: at(FRI, "18:00"), plannedDurationMin: 60 });
		await openCalendar(m);
		expect(entry(cal(m.root), "Gym", ".cp-cal-daycol").querySelector(".cp-cal-resize")).toBeNull();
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

const pickOption = async (m: M7Mount, label: string) => {
	await click(option(await openProp(await openDetails(m, "Gym"), "repeat"), label));
	await settle();
};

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

// Versions before schema 9 kept a repeat as a series, with a record per day. Files hold neither any more.
describe("no way to make or change a repeat stores the older form", () => {
	const older = readFileSync("tests/fixtures/schema-v8.cpbase", "utf8");
	const preview = (m: M7Mount) => {
		const result = m.h.app.data.previewImport(older);
		if (!result.ok) throw new Error(result.message);
		return result.preview;
	};
	const plain = async () => {
		const m = await mountM7();
		await m.h.app.tasks.create({ title: "Gym", scheduled: day(FRI), notePath: "Gym.md" });
		await settle();
		return m;
	};
	const repeating = async () => (await gym(fridays, { notePath: "Gym.md" }, undefined, (m, id) => m.h.app.tasks.create({ title: "Shoes", parentId: id }))).m;
	const gymId = (m: M7Mount) => [...m.h.app.store.state.tasks.values()].find((t) => t.title === "Gym")!.id;

	it.each<[string, () => Promise<M7Mount>, (m: M7Mount) => Promise<unknown>]>([
		["a phrase in Quick Add", mountM7, (m) => quickAdd(m, "Gym every tue at 6pm starting oct 12 until dec 1")],
		["a repeat picked in Quick Add", mountM7, (m) => quickAdd(m, "Gym", (model) => model.setRepeat({ rule: rule({ afterCompletion: true }), end: { kind: "count", count: 3 } }))],
		["the picker, on a task without a repeat", plain, (m) => pickOption(m, "Daily")],
		["the picker, on a repeating task", repeating, (m) => pickOption(m, "Yearly")],
		["the picker, to Never", repeating, (m) => pickOption(m, "Never")],
		[
			"the custom editor",
			plain,
			async (m) => {
				const field = await customEditor(m);
				await click(button(field, "Ends after"));
				await click(button(field, "Done"));
			},
		],
		...ENTRIES.flatMap(({ name, move }) =>
			(["only", "later"] as const).map((answer): [string, () => Promise<M7Mount>, (m: M7Mount) => Promise<unknown>] => [
				`${name}, moving ${answer === "only" ? "only this date" : "every later date too"}`,
				async () => (await evening()).m,
				(m) => ((m.answer.value = answer), move(m)),
			]),
		),
		["Complete in the menu", repeating, (m) => run(m, "Complete")],
		["Skip this occurrence in the menu", repeating, (m) => run(m, "Skip this occurrence")],
		["Stop repeating in the menu", repeating, (m) => ((m.answer.value = true), run(m, "Stop repeating"))],
		["Duplicate", repeating, (m) => m.h.app.tasks.duplicate(gymId(m))],
		["another note", repeating, (m) => m.h.app.tasks.linkNote(gymId(m), "Plan.md")],
		["a completed day opened again and made to repeat", repeating, async (m) => (await run(m, "Complete"), m.h.app.recurrence.setRepeat(copies(m, gymId(m))[0]!.id, fridays))],
		["deleted and restored", repeating, async (m) => m.h.app.tasks.restore((await m.h.app.tasks.delete(gymId(m))).batchId)],
		["an older backup imported in place of everything", repeating, (m) => m.h.app.data.importReplace(preview(m))],
		["an older backup merged in", repeating, (m) => m.h.app.data.importMerge(preview(m))],
	])("%s", async (_name, setUp, write) => {
		const m = await setUp();
		const before = m.h.app.store.state;
		await write(m);
		await settle();
		const { state } = m.h.app.store;
		expect(state).not.toBe(before);
		const trashed = [...state.trash.values()].flatMap((entry) => entry.tasks);
		expect([...state.tasks.values(), ...trashed].filter((t) => t.recurrence !== null)).toEqual([]);
		expect([state.occurrenceRecords.size, state.occurrenceOverrides.size]).toEqual([0, 0]);
		await m.h.store.flush();
		expect(m.h.dbText()).toContain('"tasks":[');
		expect(m.h.dbText()).not.toMatch(/"(recurrence|occurrenceRecords|occurrenceOverrides|occurrenceDate)"/u);
	});
});
