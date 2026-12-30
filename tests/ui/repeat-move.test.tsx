// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { MoveScope } from "../../src/domain/recurrence";
import type { DateSpec, RepeatRule, Weekday } from "../../src/domain/types";
import { writeTask } from "../../src/ui/actions";
import { movedDate, rule } from "../domain/recurrence-fixtures";
import { storeOverride } from "../app/harness";
import { at, click, contextMenu, dateLine, day, dragTo, lastNotice, menuItem, openProp, pressKey, q, settle, timeLine, typeInto, undoDepth } from "./app-helpers";
import { item, openBoard, stubBoardRects } from "./board-helpers";
import { cal, entry, openCalendar, stubMonth, stubWeek } from "./calendar-helpers";
import { type M7Mount, mountM7, openDetails, rowFor, showInbox, taskById } from "./repeat-helpers";
import { useOldSeries } from "../app/old-series";

useOldSeries();

// Moving one date of a repeating task: the one way every entry point takes, what it asks, and what it says.
// The clock is Thursday 2026-10-01. "Gym" repeats every Friday at 18:00 from tomorrow, 2026-10-02.

const FRI = "2026-10-02";
const weekly = rule({ freq: "weekly" });

async function gym(scheduled: DateSpec = at(FRI, "18:00"), r: RepeatRule = weekly, setUp: (m: M7Mount, id: string) => Promise<unknown> = async () => undefined) {
	const m = await mountM7();
	const { task } = await m.h.app.tasks.create({ title: "Gym", scheduled, repeat: { rule: r } });
	await setUp(m, task.id);
	await settle();
	return { m, id: task.id };
}
const shows = (m: M7Mount, id: string) => m.h.app.effectiveSchedule(taskById(m, id));
const movesOf = (m: M7Mount, id: string) => [...m.h.app.queryContext().movesOf(id)];

/** How each view is told to move the current date; each says where that date goes, and the label its write runs under. */
const ENTRIES: { name: string; to: DateSpec; label: string; move: (m: M7Mount) => Promise<unknown> }[] = [
	{
		name: "the Scheduled field",
		to: at("2026-10-05", "18:00"),
		label: "Edit task",
		move: async (m) => {
			const row = await openProp(await openDetails(m, "Gym"), "scheduled");
			await typeInto(dateLine(row), "2026-10-05");
			await pressKey(dateLine(row), "Enter");
		},
	},
	{
		name: "a Schedule for… menu item",
		to: at("2026-10-08", "18:00"),
		label: "Edit task",
		move: async (m) => {
			menuItem(await contextMenu(m, rowFor(await showInbox(m), "Gym")), "Schedule for next week").run();
			await settle();
		},
	},
	{
		name: "Move… in the details",
		to: at("2026-10-06", "09:00"),
		label: "Edit task",
		move: async (m) => {
			const pane = await openDetails(m, "Gym", false);
			await click([...pane.querySelectorAll("button")].find((b) => b.textContent === "Move…"));
			await typeInto(dateLine(pane), "Oct 6");
			await typeInto(timeLine(pane), "9am");
			await click(q(pane, ".cp-pop-foot .cp-pop-ok"));
		},
	},
	{
		name: "a board drag in the Default sort",
		to: at("2026-10-05", "18:00"),
		label: "Move task",
		move: async (m) => {
			await openBoard(m, "Upcoming");
			const rects = stubBoardRects(m.root);
			await dragTo(item(m.root, "Gym"), rects.card("Gym"), rects.columns["2026-10-05"]!);
		},
	},
	{
		name: "a board drag under another sort",
		to: at("2026-10-05", "18:00"),
		label: "Edit task",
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
		label: "Move task",
		move: async (m) => {
			await openBoard(m, "Upcoming");
			item(m.root, "Gym").focus();
			await pressKey(item(m.root, "Gym"), "ArrowRight", { altKey: true });
		},
	},
	{
		name: "a drag in the week",
		to: at("2026-10-03", "19:00"),
		label: "Edit task",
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
		label: "Edit task",
		move: async (m) => {
			await openCalendar(m);
			await click([...cal(m.root).querySelectorAll("button")].find((b) => b.textContent === "Month"));
			stubMonth(m.root);
			await dragTo(entry(cal(m.root), "Gym", ".cp-cal-cell"), { x: 450, y: 50 }, { x: 150, y: 150 });
		},
	},
];

describe("every way to move the current date asks once", () => {
	it.each(ENTRIES)("#13: $name: only this date", async ({ to, label, move }) => {
		const { m, id } = await gym();
		const before = [m.h.app.store.state.occurrenceOverrides, taskById(m, id).recurrence, undoDepth(m)] as const;
		m.answer.value = "only";
		await move(m);
		expect(m.asked).toHaveLength(1);
		expect(movesOf(m, id)).toEqual([[FRI, to]]);
		expect(taskById(m, id).recurrence).toEqual(before[1]);
		expect(m.notices).toEqual([{ message: expect.stringMatching(/^Moved "Gym" to (Mon|Tue|Thu|Sat), Oct \d at \d\d:00\.$/u) as string, label }]);
		expect(undoDepth(m)).toBe(before[2] + 1);
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect(movesOf(m, id)).toEqual([]);
		expect(shows(m, id)).toEqual(at(FRI, "18:00"));
	});

	it.each(ENTRIES)("#13: $name: this and all later dates", async ({ to, label, move }) => {
		const { m, id } = await gym();
		m.answer.value = "later";
		await move(m);
		expect(m.asked).toHaveLength(1);
		expect(movesOf(m, id)).toEqual([]);
		expect(shows(m, id)).toEqual(to);
		expect(taskById(m, id).recurrence!.anchor).toBe((to as { local: string }).local.slice(0, 10));
		expect(m.notices).toEqual([{ message: expect.stringMatching(/^"Gym" now repeats from (Mon|Tue|Thu|Sat), Oct \d\.$/u) as string, label }]);
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect(taskById(m, id).recurrence!.anchor).toBe(FRI);
		expect(shows(m, id)).toEqual(at(FRI, "18:00"));
	});

	it.each(ENTRIES)("#13: $name: Cancel writes nothing", async ({ move }) => {
		const { m } = await gym();
		const { state } = m.h.app.store;
		await move(m);
		expect(m.asked).toHaveLength(1);
		expect(m.h.app.store.state).toBe(state);
		expect([m.notices, m.host.messages]).toEqual([[], []]);
	});
});

describe("what the question says", () => {
	const move = (m: M7Mount, id: string, to: DateSpec, o?: Parameters<typeof writeTask>[3]) => writeTask(m.host, taskById(m, id), { scheduled: to }, o);

	it.each<{ name: string; start?: DateSpec; rule?: RepeatRule; end?: string; to: DateSpec; title: string; lines: string[]; setUp?: (m: M7Mount, id: string) => Promise<unknown> }>([
		{
			name: "a timed date to another day",
			to: at("2026-10-06", "18:00"),
			title: 'Move "Gym" to Tue, Oct 6 at 18:00?',
			lines: ["The next one stays on Fri, Oct 9 at 18:00.", "Repeats every Tue at 18:00 from Tue, Oct 6."],
		},
		{
			name: "an all-day date",
			start: day(FRI),
			to: day("2026-10-06"),
			title: 'Move "Gym" to Tue, Oct 6?',
			lines: ["The next one stays on Fri, Oct 9.", "Repeats every Tue from Tue, Oct 6."],
		},
		{
			name: "another time on its own day",
			to: at(FRI, "20:00"),
			title: 'Move "Gym" to Fri, Oct 2 at 20:00?',
			lines: ["The next one stays on Fri, Oct 9 at 18:00.", "Repeats every Fri at 20:00 from Fri, Oct 2."],
		},
		{
			name: "one weekday of several",
			start: day(FRI),
			rule: rule({ freq: "weekly", weekdays: ["MO", "FR"] }),
			to: day("2026-10-03"),
			title: 'Move "Gym" to Sat, Oct 3?',
			lines: ["The next one stays on Mon, Oct 5.", "Repeats every Mon, Sat from Sat, Oct 3."],
		},
		{
			name: "a yearly date is named by its new day",
			start: day(FRI),
			rule: rule({ freq: "yearly" }),
			to: day("2026-10-06"),
			title: 'Move "Gym" to Tue, Oct 6?',
			lines: ["The next one stays on Oct 2, 2027.", "Repeats yearly on Oct 6 from Tue, Oct 6."],
		},
		{
			name: "the last date of a repeat",
			start: day(FRI),
			end: "2026-10-04",
			to: day("2026-10-06"),
			title: 'Move "Gym" to Tue, Oct 6?',
			lines: ["The repeat stays as it is.", "Repeats every Tue from Tue, Oct 6."],
		},
		{
			name: "the next date is done already: the one after it is named",
			start: day(FRI),
			rule: rule({ freq: "weekly", weekdays: ["MO", "FR"] }),
			to: day("2026-10-03"),
			setUp: async (m, id) => {
				const { recurrence } = m.h.app;
				await recurrence.complete(id, FRI);
				await recurrence.complete(id, "2026-10-05");
				await recurrence.reopen(id, FRI);
			},
			title: 'Move "Gym" to Sat, Oct 3?',
			lines: ["The next one stays on Fri, Oct 9.", "Repeats every Mon, Sat from Sat, Oct 3."],
		},
		{
			name: "past the next date, which was moved: that alone is off",
			start: day(FRI),
			to: day("2026-10-08"),
			setUp: (m, id) => storeOverride(m.h, movedDate("2026-10-09", "2026-10-07", id)),
			title: 'Move "Gym" to Thu, Oct 8?',
			lines: ["Not possible: the next one is on Oct 7. (off)", "Repeats every Thu from Thu, Oct 8."],
		},
		{
			name: "onto its own next date: that alone is off",
			start: day(FRI),
			to: day("2026-10-09"),
			title: 'Move "Gym" to Fri, Oct 9?',
			lines: ["Not possible: the next one is on Oct 9. (off)", "Repeats every Fri from Fri, Oct 9."],
		},
	])("#13: $name", async (c) => {
		const { m, id } = await gym(c.start, c.rule, async (m, id) => {
			if (c.end !== undefined) await m.h.app.recurrence.setRepeat(id, weekly, undefined, { kind: "date", date: c.end });
			await c.setUp?.(m, id);
		});
		expect(await move(m, id, c.to)).toBe("cancelled");
		expect(m.asked).toEqual([{ title: c.title, message: "", buttons: ["Only this date", "This and all later dates"], lines: c.lines }]);
	});

	// The app shows Europe/Berlin and today is Thursday Oct 1. "Gym" is daily in another zone and its first date is done.
	it.each<{ name: string; first: DateSpec; date: string; to: DateSpec; kept: DateSpec; line: string }>([
		{
			// 01:00 in Tokyo is 18:00 of the day before here: the date of Oct 3 shows on Friday Oct 2.
			name: "shown the day before its own",
			first: at("2026-10-02", "01:00", "Asia/Tokyo"),
			date: "2026-10-03",
			to: at("2026-10-02", "20:00"),
			kept: at("2026-10-03", "03:00", "Asia/Tokyo"),
			line: "Repeats every day at 03:00 Tokyo time from Fri, Oct 2.",
		},
		{
			// 23:00 in New York is 05:00 of the day after here: the date of Oct 1 shows on Friday Oct 2.
			name: "shown the day after its own",
			first: at("2026-09-30", "23:00", "America/New_York"),
			date: "2026-10-01",
			to: at("2026-10-02", "03:00"),
			kept: at("2026-10-01", "21:00", "America/New_York"),
			line: "Repeats every day at 21:00 New York time from Fri, Oct 2.",
		},
		{
			// 10:00 in New York is 16:00 of the same day here: the date of Oct 2 shows on Friday Oct 2.
			name: "shown on the day with the number of its own",
			first: at("2026-10-01", "10:00", "America/New_York"),
			date: "2026-10-02",
			to: at("2026-10-02", "17:00"),
			kept: at("2026-10-02", "17:00"),
			line: "Repeats every day at 17:00 from Fri, Oct 2.",
		},
	])("#349: a new time on the day a date shows, $name, can go to every later date, changes only the time and is named as the repeat keeps it", async (c) => {
		const { m, id } = await gym(c.first, rule(), (m, id) => m.h.app.recurrence.complete(id));
		const { anchor } = taskById(m, id).recurrence!;
		m.answer.value = "later";
		await move(m, id, c.to);
		expect(m.asked[0]!.lines![1]).toBe(c.line);
		expect(taskById(m, id).recurrence?.anchor).toBe(anchor);
		expect(taskById(m, id).recurrence).not.toHaveProperty("anchoredAt");
		expect(shows(m, id)).toEqual(c.kept);
	});

	// 01:00 in Tokyo is 18:00 of the day before here: the date of Oct 3 shows on Friday Oct 2. 10:00 that day is 17:00 on
	// Oct 2 in Tokyo, the day of the date before it, which is done. So is that day without a time.
	it.each<[string, DateSpec, string]>([
		["a new time that", at("2026-10-02", "10:00"), "In Tokyo time this is on Oct 2, which is already completed or skipped. (off)"],
		["a cleared time, when", day("2026-10-02"), "In Tokyo time the date before it is on Oct 2, which is already completed or skipped. (off)"],
	])("#349: %s the zone of the repeat has on the day of the date before it can only go to this date, and the question says why", async (_name, to, reason) => {
		const { m, id } = await gym(at("2026-10-02", "01:00", "Asia/Tokyo"), rule(), (m, id) => m.h.app.recurrence.complete(id));
		const before = taskById(m, id).recurrence;
		m.answer.value = "only";
		await move(m, id, to);
		expect(m.asked[0]!.lines![1]).toBe(reason);
		expect(shows(m, id)).toEqual(to);
		expect(taskById(m, id).recurrence).toEqual(before);
	});

	it("#349: the question names the other weekday of a repeat from another zone as the day it shows", async () => {
		// Monday and Wednesday 23:00 in New York show here on Tuesday and Thursday 05:00.
		const { m, id } = await gym(at("2026-10-05", "23:00", "America/New_York"), rule({ freq: "weekly", weekdays: ["MO", "WE"] }));
		m.answer.value = "later";
		await move(m, id, at("2026-10-10", "05:00"));
		expect(m.asked[0]).toMatchObject({ title: 'Move "Gym" to Sat, Oct 10 at 05:00?', lines: ["Not possible: the next one is on Oct 8. (off)", "Repeats every Thu, Sat at 05:00 from Sat, Oct 10."] });
		expect(taskById(m, id).recurrence!.versions).toEqual([{ effectiveFrom: "2026-10-10", rule: expect.objectContaining({ weekdays: ["TH", "SA"], time: "05:00", tz: "Europe/Berlin" }) as unknown }]);
	});

	// The app shows Europe/Berlin. The day the date moves to is the one with its own number in the zone of the repeat.
	it.each<{ name: string; first: DateSpec; weekdays: Weekday[] | null; done: number; to: DateSpec; line: string; after: Partial<RepeatRule> }>([
		{
			// 01:00 in Tokyo is 18:00 of the day before here: Monday and Wednesday. The date of Oct 8 shows on Wednesday Oct 7.
			name: "on to the next day, two weekdays",
			first: at("2026-10-06", "01:00", "Asia/Tokyo"),
			weekdays: ["TU", "TH"],
			done: 1,
			to: at("2026-10-08", "18:00"),
			line: "Repeats every Mon, Thu at 18:00 from Thu, Oct 8.",
			after: { weekdays: ["MO", "TH"], time: "18:00", tz: "Europe/Berlin" },
		},
		{
			// 23:00 in New York is 05:00 of the day after here: Tuesday and Thursday. The date of Oct 7 shows on Thursday Oct 8.
			name: "back to the day before, two weekdays",
			first: at("2026-10-05", "23:00", "America/New_York"),
			weekdays: ["MO", "WE"],
			done: 1,
			to: at("2026-10-07", "05:00"),
			line: "Repeats every Tue, Wed at 05:00 from Wed, Oct 7.",
			after: { weekdays: ["TU", "WE"], time: "05:00", tz: "Europe/Berlin" },
		},
		{
			// The dates that show on Tuesday and Wednesday were missed.
			name: "on to the next day, every day",
			first: at("2026-09-30", "01:00", "Asia/Tokyo"),
			weekdays: null,
			done: 0,
			to: at("2026-10-02", "18:00"),
			line: "Repeats every day at 18:00 from Fri, Oct 2.",
			after: { weekdays: null, time: "18:00", tz: "Europe/Berlin" },
		},
	])("#349: a date moved by one day, $name: the question names the rule the repeat then has and the day it then starts on", async (c) => {
		const { m, id } = await gym(c.first, c.weekdays === null ? rule() : rule({ freq: "weekly", weekdays: c.weekdays }), async (m, id) => {
			for (let i = 0; i < c.done; i++) await m.h.app.recurrence.complete(id);
		});
		m.answer.value = "later";
		await move(m, id, c.to);
		expect(m.asked[0]!.lines![1]).toBe(c.line);
		expect(shows(m, id)).toEqual(c.to);
		expect(taskById(m, id).recurrence!.versions).toEqual([{ effectiveFrom: c.to.kind === "datetime" ? c.to.local.slice(0, 10) : c.to.date, rule: expect.objectContaining(c.after) as unknown }]);
	});

	it("#13: the rule named is the rule the repeat then has", async () => {
		const { m, id } = await gym(day("2026-10-14"), rule({ freq: "monthly", monthly: { kind: "nth", n: 2, weekday: "WE" } }));
		m.answer.value = "later";
		await move(m, id, day("2026-10-20"));
		expect(m.asked[0]!.lines![1]).toBe("Repeats monthly on the third Tuesday from Tue, Oct 20.");
		expect(taskById(m, id).recurrence!.versions).toEqual([{ effectiveFrom: "2026-10-20", rule: expect.objectContaining({ monthly: { kind: "nth", n: 3, weekday: "TU" } }) as unknown }]);
	});
});

describe("when nothing is asked", () => {
	it.each<{ name: string; day?: string; start?: DateSpec; rule?: RepeatRule; to: DateSpec; outcome: string; notice?: string; refusal?: string; setUp?: (m: M7Mount, id: string) => Promise<unknown> }>([
		{ name: "the date it shows", to: at(FRI, "18:00"), outcome: "same" },
		{ name: "the date it shows, seen from another zone", to: { kind: "datetime", local: "2026-10-02T09:00", tz: "America/Los_Angeles" }, outcome: "same" },
		{ name: "the day a coming date shows", day: "2026-10-09", to: at("2026-10-09", "18:00"), outcome: "same" },
		{ name: "a coming date moves alone", day: "2026-10-09", to: at("2026-10-12", "18:00"), outcome: "changed", notice: 'Moved "Gym" to Mon, Oct 12 at 18:00.' },
		{ name: "a coming date on the next one's day is refused", day: "2026-10-09", to: at("2026-10-16", "18:00"), outcome: "cancelled", refusal: "Not possible: the next one is on Oct 16." },
		{ name: "a coming date before the one before it is refused", day: "2026-10-09", to: at("2026-10-01", "18:00"), outcome: "cancelled", refusal: "It has to stay after the date before it, Oct 2." },
		{
			name: "a repeat that counts from completion: both choices are the same",
			start: day(FRI),
			rule: rule({ interval: 3, afterCompletion: true }),
			to: day("2026-10-06"),
			outcome: "changed",
			notice: '"Gym" now repeats from Tue, Oct 6.',
		},
		{
			name: "the current date where neither choice allows it",
			start: day("2026-09-28"),
			rule: rule({ freq: "weekly", weekdays: ["MO", "FR"] }),
			setUp: (m, id) => m.h.app.recurrence.complete(id, "2026-09-28"),
			to: day("2026-09-28"),
			outcome: "cancelled",
			refusal: "It has to stay after the date before it, Sep 28.",
		},
		{ name: "a repeat that has ended", start: day(FRI), setUp: (m, id) => m.h.app.recurrence.stop(id), to: day("2026-10-06"), outcome: "failed", refusal: "This repeat has ended. Reopen the task to change its date." },
	])("#13: $name", async (c) => {
		const { m, id } = await gym(c.start, c.rule, c.setUp);
		const depth = undoDepth(m);
		expect(await writeTask(m.host, taskById(m, id), { scheduled: c.to }, { day: c.day })).toBe(c.outcome);
		expect(m.asked).toEqual([]);
		expect(m.notices.map((n) => n.message)).toEqual(c.notice === undefined ? [] : [c.notice]);
		expect(m.host.messages).toEqual(c.refusal === undefined ? [] : [c.refusal]);
		expect(undoDepth(m)).toBe(depth + (c.outcome === "changed" ? 1 : 0));
	});

	it("#13: a plain task is asked nothing and gets no notice of its own", async () => {
		const m = await mountM7();
		const { task } = await m.h.app.tasks.create({ title: "Call", scheduled: day(FRI) });
		expect(await writeTask(m.host, task, { scheduled: day("2026-10-06") })).toBe("changed");
		expect([m.asked, m.notices]).toEqual([[], []]);
	});
});

describe("one write", () => {
	it("#13: a drop that also changes the section keeps it when the date stays, and drops it with Cancel", async () => {
		const { m, id } = await gym();
		const section = await m.h.app.sections.create(taskById(m, id).categoryId, "Later");
		const patch = { scheduled: at("2026-10-06", "18:00"), sectionId: section.id };
		await writeTask(m.host, taskById(m, id), patch, { message: "Moved." });
		expect(taskById(m, id).sectionId).toBeNull();
		await writeTask(m.host, taskById(m, id), { ...patch, scheduled: at(FRI, "18:00") }, { message: "Moved." });
		expect([taskById(m, id).sectionId, m.asked.length, m.notices]).toEqual([section.id, 1, [{ message: "Moved.", label: "Edit task" }]]);
	});

	it.each<{ name: string; scope: MoveScope; meanwhile: (m: M7Mount, id: string) => Promise<unknown>; outcome: string; message?: string }>([
		{ name: "the date was done", scope: "only", meanwhile: (m, id) => m.h.app.recurrence.complete(id, FRI), outcome: "failed", message: "A completed day cannot be moved." },
		{ name: "the task was deleted", scope: "later", meanwhile: (m, id) => m.h.app.tasks.delete(id), outcome: "failed" },
		{ name: "the task stopped repeating", scope: "only", meanwhile: (m, id) => m.h.app.recurrence.setRepeat(id, null), outcome: "failed", message: "This task does not repeat." },
		{ name: "another task was edited", scope: "only", meanwhile: (m) => m.h.app.tasks.create({ title: "Other" }), outcome: "changed" },
	])("#13: while the question is open $name: the write sees it, and its Undo takes back only the move", async ({ scope, meanwhile, outcome, message }) => {
		const { m, id } = await gym();
		let between = m.h.app.store.state;
		m.answer.value = async () => {
			await meanwhile(m, id);
			between = m.h.app.store.state;
			return scope;
		};
		expect(await writeTask(m.host, taskById(m, id), { scheduled: at("2026-10-06", "18:00") })).toBe(outcome);
		if (outcome === "failed") {
			expect(m.h.app.store.state).toBe(between);
			expect(m.host.messages).toHaveLength(1);
			if (message !== undefined) expect(m.host.messages).toEqual([message]);
			return;
		}
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect(movesOf(m, id)).toEqual([]);
		expect([...m.h.app.store.state.tasks.values()].map((t) => t.title)).toContain("Other");
	});

	it("#13: a second move while the question is open asks nothing and writes nothing; the next one asks again", async () => {
		const { m, id } = await gym();
		const move = (date: string) => writeTask(m.host, taskById(m, id), { scheduled: at(date, "18:00") });
		let second: string | null = null;
		m.answer.value = async () => {
			second = await move("2026-10-07");
			return "only";
		};
		expect([await move("2026-10-06"), second, m.asked.length]).toEqual(["changed", "cancelled", 1]);
		expect(movesOf(m, id)).toEqual([[FRI, at("2026-10-06", "18:00")]]);
		m.answer.value = null;
		await move("2026-10-07");
		expect(m.asked).toHaveLength(2);
	});

	it("#13: a sibling deleted while the question is open does not stop the drop", async () => {
		const { m, id } = await gym();
		const { task } = await m.h.app.tasks.create({ title: "Other" });
		m.answer.value = async () => {
			await m.h.app.tasks.delete(task.id);
			return "only";
		};
		expect(await writeTask(m.host, taskById(m, id), { scheduled: at("2026-10-06", "18:00") }, { order: [task.id, id] })).toBe("changed");
		expect(lastNotice(m)?.label).toBe("Move task");
	});
});

describe("moving back", () => {
	const back = (m: M7Mount, id: string) => writeTask(m.host, taskById(m, id), { scheduled: at(FRI, "18:00"), occurrence: { date: FRI, scope: "only" } });
	const moved = (m: M7Mount, id: string) => storeOverride(m.h, movedDate(FRI, at("2026-10-06", "09:00"), id));

	it("#13: clears the move without a question; Undo moves the date again", async () => {
		const { m, id } = await gym(undefined, undefined, moved);
		expect(await back(m, id)).toBe("changed");
		expect([m.asked, m.notices]).toEqual([[], [{ message: 'Moved "Gym" back to Fri, Oct 2.', label: "Edit task" }]]);
		expect(shows(m, id)).toEqual(at(FRI, "18:00"));
		expect(await m.host.undoButtons.at(-1)!()).toBe(true);
		expect(shows(m, id)).toEqual(at("2026-10-06", "09:00"));
	});

	it.each<MoveScope>(["only", "later"])("#13: its own day, chosen as any other day with \"%s\", is the same", async (scope) => {
		const { m, id } = await gym(undefined, undefined, moved);
		m.answer.value = scope;
		expect(await writeTask(m.host, taskById(m, id), { scheduled: at(FRI, "18:00") })).toBe("changed");
		expect(movesOf(m, id)).toEqual([]);
		expect(m.notices.map((n) => n.message)).toEqual(['Moved "Gym" back to Fri, Oct 2.']);
	});
});
