// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { MoveScope } from "../../src/domain/recurrence";
import { writeRepeat } from "../../src/domain/repeat";
import type { DateSpec, RepeatRule, Weekday } from "../../src/domain/types";
import { writeTask } from "../../src/ui/actions";
import { rule } from "../domain/recurrence-fixtures";
import { at, day, lastNotice, settle } from "./app-helpers";
import { type M7Mount, mountM7, taskById } from "./repeat-helpers";

// Moving the date of a repeating task: what it asks, what it says, and when it asks nothing.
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
const shows = (m: M7Mount, id: string) => taskById(m, id).scheduled;
/** What the task stores of a repeat by `r` that starts on `date`. */
const repeatOf = (r: RepeatRule, date: string) => writeRepeat(r, { kind: "never" }, date);

describe("what the question says", () => {
	const move = (m: M7Mount, id: string, to: DateSpec, o?: Parameters<typeof writeTask>[3]) => writeTask(m.host, taskById(m, id), { scheduled: to }, o);

	it.each<{ name: string; start?: DateSpec; rule?: RepeatRule; end?: string; to: DateSpec; title: string; lines: string[]; setUp?: (m: M7Mount, id: string) => Promise<unknown> }>([
		{
			name: "an all-day date",
			start: day(FRI),
			to: day("2026-10-06"),
			title: 'Move "Gym" to Tue, Oct 6?',
			lines: ["The next one stays on Fri, Oct 9.", "Repeats every Tue from Tue, Oct 6."],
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
			name: "the last date of a repeat",
			start: day(FRI),
			end: "2026-10-04",
			to: day("2026-10-06"),
			title: 'Move "Gym" to Tue, Oct 6?',
			lines: ["The repeat stays as it is.", "Repeats every Tue from Tue, Oct 6."],
		},
		{
			name: "onto its own next date: both choices are open",
			start: day(FRI),
			to: day("2026-10-09"),
			title: 'Move "Gym" to Fri, Oct 9?',
			lines: ["The next one stays on Fri, Oct 9.", "Repeats every Fri from Fri, Oct 9."],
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
	it.each<{ name: string; first: DateSpec; to: DateSpec; line: string }>([
		{
			// 01:00 in Tokyo is 18:00 of the day before here: the date of Oct 3 shows on Friday Oct 2.
			name: "shown the day before its own",
			first: at("2026-10-02", "01:00", "Asia/Tokyo"),
			to: at("2026-10-02", "20:00"),
			line: "Repeats every day at 20:00 from Fri, Oct 2.",
		},
		{
			// 23:00 in New York is 05:00 of the day after here: the date of Oct 1 shows on Friday Oct 2.
			name: "shown the day after its own",
			first: at("2026-09-30", "23:00", "America/New_York"),
			to: at("2026-10-02", "03:00"),
			line: "Repeats every day at 03:00 from Fri, Oct 2.",
		},
		{
			// 10:00 in New York is 16:00 of the same day here: the date of Oct 2 shows on Friday Oct 2.
			name: "shown on the day with the number of its own",
			first: at("2026-10-01", "10:00", "America/New_York"),
			to: at("2026-10-02", "17:00"),
			line: "Repeats every day at 17:00 from Fri, Oct 2.",
		},
	])("#349: a new time on the day a date of another zone shows, $name, goes to every later date as entered and is named so", async (c) => {
		const { m, id } = await gym(c.first, rule(), (m, id) => m.h.app.recurrence.complete(id));
		m.answer.value = "later";
		await move(m, id, c.to);
		expect(m.asked[0]!.lines![1]).toBe(c.line);
		expect([shows(m, id), taskById(m, id).repeat!.start]).toEqual([c.to, c.to]);
	});

	it("#349: the question names the other weekday of a repeat from another zone as the day it shows", async () => {
		// Monday and Wednesday 23:00 in New York show here on Tuesday and Thursday 05:00.
		const { m, id } = await gym(at("2026-10-05", "23:00", "America/New_York"), rule({ freq: "weekly", weekdays: ["MO", "WE"] }));
		m.answer.value = "later";
		await move(m, id, at("2026-10-10", "05:00"));
		expect(m.asked[0]).toMatchObject({ title: 'Move "Gym" to Sat, Oct 10 at 05:00?', lines: ["The next one stays on Thu, Oct 8 at 05:00.", "Repeats every Thu, Sat at 05:00 from Sat, Oct 10."] });
		expect(taskById(m, id).repeat).toEqual(repeatOf(rule({ freq: "weekly", weekdays: ["TH", "SA"], time: "05:00", tz: "Europe/Berlin" }), "2026-10-10"));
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
		const kept = rule({ freq: c.weekdays === null ? "daily" : "weekly", ...c.after });
		expect(taskById(m, id).repeat).toEqual(repeatOf(kept, c.to.kind === "datetime" ? c.to.local.slice(0, 10) : c.to.date));
	});

	it("#13: the rule named is the rule the repeat then has", async () => {
		const { m, id } = await gym(day("2026-10-14"), rule({ freq: "monthly", monthly: { kind: "nth", n: 2, weekday: "WE" } }));
		m.answer.value = "later";
		await move(m, id, day("2026-10-20"));
		expect(m.asked[0]!.lines![1]).toBe("Repeats monthly on the third Tuesday from Tue, Oct 20.");
		expect(taskById(m, id).repeat).toEqual(repeatOf(rule({ freq: "monthly", monthly: { kind: "nth", n: 3, weekday: "TU" } }), "2026-10-20"));
	});
});

describe("when nothing is asked", () => {
	it.each<{ name: string; to: DateSpec }>([
		{ name: "the date it shows", to: at(FRI, "18:00") },
		{ name: "the date it shows, seen from another zone", to: { kind: "datetime", local: "2026-10-02T09:00", tz: "America/Los_Angeles" } },
	])("#13: $name", async ({ to }) => {
		const { m, id } = await gym();
		const { state } = m.h.app.store;
		expect(await writeTask(m.host, taskById(m, id), { scheduled: to })).toBe("same");
		expect([m.asked, m.notices, m.host.messages]).toEqual([[], [], []]);
		expect(m.h.app.store.state).toBe(state);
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
		{ name: "the date was done", scope: "only", meanwhile: (m, id) => m.h.app.recurrence.complete(id, FRI), outcome: "failed", message: "This task is not due on that date." },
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
		expect(shows(m, id)).toEqual(at(FRI, "18:00"));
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
		expect([shows(m, id), taskById(m, id).repeat!.start]).toEqual([at("2026-10-06", "18:00"), at(FRI, "18:00")]);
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
