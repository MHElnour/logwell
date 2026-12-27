// Repeating tasks in the real app: the calendar's occurrences under the real pointer, and the CSV export written
// into the vault. Series are seeded through the app services. Every DOM read is scoped to the visible Calendar or
// Data section (background tabs keep hidden copies). The drag uses the real pointer: keep the mouse off the
// Obsidian window while this runs.
import { browser, expect } from "@wdio/globals";
import {
	appToday,
	centerOf,
	clickUndoNotice,
	createRepeating,
	DAILY_RULE,
	domClick,
	dragPointer,
	freshDatabase,
	getTask,
	pickDate,
	plusDays,
	railButton,
	showInbox,
	visibleCalendar,
	visibleTasksSection,
	waitForNotice,
	waitForStableRect,
} from "../helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Rule {
	freq: string;
	interval: number;
	weekdays: string[] | null;
	monthly: unknown;
	afterCompletion: boolean;
}
interface Recurrence {
	anchor: string;
	versions: { effectiveFrom: string; rule: Rule }[];
	end: { kind: string };
	endedAt: string | null;
}
const recurrenceOf = async (id: string): Promise<Recurrence | null> => ((await getTask(id))?.recurrence ?? null) as Recurrence | null;

/** The entries of a task in the visible calendar, in the order of their days. */
const entriesOf = (id: string) =>
	browser.execute((taskId) => {
		const root = Array.from(document.querySelectorAll<HTMLElement>(".cp-calendar")).find((e) => e.offsetParent !== null);
		return Array.from(root?.querySelectorAll<HTMLElement>(`.cp-cal-entry[data-task-id="${taskId}"]`) ?? []).map((el) => ({
			date: el.closest("[data-date]")?.getAttribute("data-date") ?? "",
			classes: el.className,
			name: el.querySelector(".cp-sr-only")?.textContent ?? "",
			icon: el.querySelector(".cp-cal-repeat") !== null,
		}));
	}, id);

describe("Recurrence", function () {
	beforeEach(async function () {
		await freshDatabase();
	});

	it("the calendar draws the current occurrence solid and the later ones faded", async function () {
		const today = await appToday();
		const id = await createRepeating("Calendar series", DAILY_RULE, { scheduled: { kind: "date", date: today } });
		const calendar = await visibleCalendar();
		const entries = () => entriesOf(id);
		await browser.waitUntil(async () => (await entries()).some((e) => e.date === today), { timeout: 6000, timeoutMsg: "no entry for today" });
		const current = (await entries()).find((e) => e.date === today)!;
		expect(current.classes).not.toContain("is-future");
		expect(current.classes).toContain("is-repeat");
		expect(current.icon).toBe(true);
		expect(current.name).toContain("repeats");
		for (const e of (await entries()).filter((x) => x.date > today)) {
			expect(e.classes).toContain("is-future");
			expect(e.name).toContain("future occurrence");
		}

		// Next week: every entry is a future occurrence.
		await domClick(calendar.$('[aria-label="Next week"]'));
		await browser.waitUntil(async () => (await entries()).length > 0 && (await entries()).every((e) => e.date > today), { timeout: 6000, timeoutMsg: "next week's entries did not render" });
		for (const e of await entries()) expect(e.classes).toContain("is-future");
	});

	it("#13: a coming date dragged to a free day moves alone and Undo puts it back, and one dragged onto the next date's day does not move", async function () {
		const today = await appToday();
		const id = await createRepeating("Gym", { ...DAILY_RULE, freq: "weekly", weekdays: ["MO", "TH"] }, { scheduled: { kind: "date", date: today } });
		const calendar = await visibleCalendar();
		const dates = async () => (await entriesOf(id)).map((e) => e.date);
		// In two weeks every date is a coming one, whatever day it is today.
		await domClick(calendar.$('[aria-label="Next week"]'));
		await domClick(calendar.$('[aria-label="Next week"]'));
		await browser.waitUntil(async () => (await dates()).length === 2 && (await dates()).every((date) => date > plusDays(today, 7)), { timeout: 6000, timeoutMsg: "the week after the next did not render" });
		const [monday, thursday] = (await dates()) as [string, string];
		const tuesday = plusDays(monday, 1);
		const before = await recurrenceOf(id);
		const cell = (date: string) => calendar.$(`.cp-cal-allday-cell[data-date="${date}"]`);
		const drag = async (from: string, to: string, opts: { release?: boolean } = {}) => {
			const entry = cell(from).$(`.cp-cal-entry[data-task-id="${id}"]`);
			await waitForStableRect(entry);
			await dragPointer(
				() => centerOf(entry),
				() => centerOf(cell(to)),
				opts,
			);
		};

		await drag(monday, tuesday);
		await waitForNotice('Moved "Gym" to');
		await browser.waitUntil(async () => (await dates()).join() === [tuesday, thursday].join(), { timeout: 5000, timeoutMsg: "the date did not move alone" });
		expect((await entriesOf(id))[0]!.name).toContain("moved from");
		expect(await recurrenceOf(id)).toEqual(before);
		await clickUndoNotice();
		await browser.waitUntil(async () => (await dates()).join() === [monday, thursday].join(), { timeout: 5000, timeoutMsg: "Undo did not put the date back" });

		// Held over the day of the next date, the day is marked as refused.
		await drag(monday, thursday, { release: false });
		await browser.waitUntil(async () => ((await cell(thursday).getAttribute("class")) ?? "").includes("is-drop-refused"), { timeout: 5000, timeoutMsg: "the day is not marked as refused" });
		await browser.keys("Escape");
		await browser.releaseActions();
		await drag(monday, thursday);
		await waitForNotice("Not possible: the next one is on");
		expect(await dates()).toEqual([monday, thursday]);
		expect(await recurrenceOf(id)).toEqual(before);
	});

	it("#13: Move… in the details moves only this date, and Move back returns it", async function () {
		const today = await appToday();
		const tomorrow = plusDays(today, 1);
		const id = await createRepeating("Gym", { ...DAILY_RULE, freq: "weekly" }, { scheduled: { kind: "date", date: today } });
		const before = await recurrenceOf(id);
		const current = () =>
			browser.executeObsidian(({ plugins }, taskId) => {
				const app = (plugins as any).logwell.session.app;
				return app.effectiveSchedule(app.store.state.tasks.get(taskId))?.date ?? null;
			}, id) as Promise<string | null>;
		const calendar = await visibleCalendar();
		const entry = calendar.$(`[data-date="${today}"] .cp-cal-entry[data-task-id="${id}"]`);
		await entry.waitForExist({ timeout: 6000, timeoutMsg: "no entry for today" });
		await domClick(entry);
		const day = calendar.$(".cp-day");
		await day.waitForExist({ timeout: 5000, timeoutMsg: "the details do not show the day" });

		await domClick(day.$("button=Move…"));
		const popover = day.$(".cp-date-editor");
		await popover.waitForDisplayed({ timeout: 5000, timeoutMsg: "the date popover did not open" });
		await pickDate(popover, tomorrow);
		// Nothing moves without Move.
		await browser.keys("Escape");
		await popover.waitForExist({ reverse: true, timeout: 5000, timeoutMsg: "the date popover stayed open" });
		expect(await current()).toBe(today);
		await domClick(day.$("button=Move…"));
		await popover.waitForDisplayed({ timeout: 5000, timeoutMsg: "the date popover did not open again" });
		await pickDate(popover, tomorrow);
		await domClick(popover.$("button=Move"));
		const option = browser.$$(".checkpoint-choice .cp-choice-option")[0]!;
		await option.waitForDisplayed({ timeout: 5000, timeoutMsg: "the question did not open" });
		expect(await option.getText()).toContain("Only this date");
		await domClick(option);
		await waitForNotice('Moved "Gym" to');
		await browser.waitUntil(async () => (await current()) === tomorrow, { timeout: 5000, timeoutMsg: "the date did not move" });
		expect(await recurrenceOf(id)).toEqual(before);
		await browser.waitUntil(async () => (await day.getText()).includes("Moved from"), { timeout: 5000, timeoutMsg: "the details do not say where the date came from" });

		await domClick(day.$("button=Move back"));
		await waitForNotice('Moved "Gym" back to');
		await browser.waitUntil(async () => (await current()) === today, { timeout: 5000, timeoutMsg: "the date did not move back" });
		await browser.waitUntil(async () => !(await day.getText()).includes("Moved from"), { timeout: 5000, timeoutMsg: "the details still show the move" });
	});

	it("#264: a daily task left alone for three days shows today, and a reopened yesterday comes back after it", async function () {
		const today = await appToday();
		const yesterday = plusDays(today, -1);
		const id = await createRepeating("Gym", DAILY_RULE, { scheduled: { kind: "date", date: plusDays(today, -3) } });
		const current = () =>
			browser.executeObsidian(({ plugins }, taskId) => {
				const app = (plugins as any).logwell.session.app;
				return app.effectiveSchedule(app.store.state.tasks.get(taskId))?.date ?? null;
			}, id) as Promise<string | null>;
		const records = () =>
			browser.executeObsidian(({ plugins }) => [...(plugins as any).logwell.session.app.store.state.occurrenceRecords.values()].map((r: any) => `${r.occurrenceDate} ${r.status}`).sort()) as Promise<string[]>;
		expect(await current()).toBe(today);
		expect(await records()).toEqual([]);

		// The calendar shows the days left open as missed, and today as the current one.
		await visibleCalendar();
		const classesOn = (date: string) =>
			browser.execute(
				(taskId, day) => {
					const root = Array.from(document.querySelectorAll<HTMLElement>(".cp-calendar")).find((e) => e.offsetParent !== null);
					return root?.querySelector(`[data-date="${day}"] .cp-cal-entry[data-task-id="${taskId}"]`)?.className ?? "";
				},
				id,
				date,
			);
		await browser.waitUntil(async () => (await classesOn(today)) !== "", { timeout: 6000, timeoutMsg: "no entry for today" });
		expect(await classesOn(today)).not.toContain("is-past");
		// Yesterday is in last week's grid on the first day of a week.
		const missed = await classesOn(yesterday);
		if (missed !== "") expect(missed).toContain("is-past");

		// Its row completes today, and Undo brings today back.
		const tasks = await visibleTasksSection();
		await showInbox(tasks);
		const box = () => tasks.$(`.cp-task-row[data-task-id="${id}"]:not([data-occurrence]) .cp-task-checkbox`);
		await box().waitForExist({ timeout: 6000, timeoutMsg: "no row for the repeating task" });
		await domClick(box());
		await waitForNotice('Completed "Gym"');
		expect(await records()).toEqual([`${today} done`]);
		expect(await current()).toBe(plusDays(today, 1));
		await clickUndoNotice();
		await browser.waitUntil(async () => (await records()).length === 0, { timeout: 5000, timeoutMsg: "Undo did not remove the record" });
		expect(await current()).toBe(today);

		// Yesterday done and reopened: today first, then yesterday, then tomorrow.
		await browser.executeObsidian(
			async ({ plugins }, taskId, day) => {
				const { recurrence } = (plugins as any).logwell.session.app;
				await recurrence.complete(taskId, day);
				await recurrence.reopen(taskId, day);
			},
			id,
			yesterday,
		);
		for (const next of [today, yesterday, plusDays(today, 1)]) {
			await browser.waitUntil(async () => (await current()) === next, { timeout: 5000, timeoutMsg: `the task did not move to ${next}` });
			if (next <= today) await browser.executeObsidian(({ plugins }, taskId) => (plugins as any).logwell.session.app.recurrence.complete(taskId), id);
		}
	});

	it("#221: a missed day gets a note from the calendar, is completed from its details, and keeps both after the repeat is set to Never", async function () {
		const today = await appToday();
		const yesterday = plusDays(today, -1);
		const id = await createRepeating("Gym", DAILY_RULE, { scheduled: { kind: "date", date: yesterday } });
		const stored = () =>
			browser.executeObsidian(({ plugins }) => {
				const { occurrenceRecords, occurrenceOverrides } = (plugins as any).logwell.session.app.store.state;
				return {
					records: [...occurrenceRecords.values()].map((r: any) => `${r.occurrenceDate} ${r.status}`),
					notes: [...occurrenceOverrides.values()].map((o: any) => `${o.occurrenceDate} ${o.note.path}`),
				};
			}) as Promise<{ records: string[]; notes: string[] }>;
		/** The entry of yesterday, in this week's grid or, on the first day of a week, in the last one's. */
		const openYesterday = async () => {
			const calendar = await visibleCalendar();
			const entry = () => calendar.$(`[data-date="${yesterday}"] .cp-cal-entry[data-task-id="${id}"]`);
			if (!(await calendar.$(`.cp-cal-dayhead[data-date="${yesterday}"]`).isExisting())) await domClick(calendar.$('[aria-label="Previous week"]'));
			await entry().waitForExist({ timeout: 6000, timeoutMsg: "no calendar entry for yesterday" });
			return { calendar, entry };
		};

		const { calendar, entry } = await openYesterday();
		await domClick(entry());
		const heading = calendar.$(".cp-day-line > span");
		await browser.waitUntil(async () => (await heading.getText()).endsWith("Missed"), { timeout: 5000, timeoutMsg: "the details do not show the missed day" });

		await domClick(calendar.$(".cp-description").$("span=Link existing note"));
		const input = browser.$(".prompt input.prompt-input");
		await input.waitForDisplayed({ timeout: 5000, timeoutMsg: "no note picker" });
		await input.setValue("Plan");
		// The list before the typed text was applied has a selected item too.
		await browser.waitUntil(async () => (await browser.$(".prompt .suggestion-item.is-selected").getText()) === "Plan.md", { timeout: 5000, timeoutMsg: "Plan.md is not the note to pick" });
		await browser.keys("Enter");
		await calendar.$(".cp-description.is-linked .cp-note-name").waitForExist({ timeout: 5000, timeoutMsg: "the note was not linked" });
		expect((await stored()).notes).toEqual([`${yesterday} Plan.md`]);
		await entry().$(".cp-cal-note").waitForExist({ timeout: 5000, timeoutMsg: "no note icon on the entry" });

		// The checkbox at the top of the details completes that day, and the details stay on it.
		await domClick(calendar.$(".cp-details-top .cp-task-checkbox"));
		await waitForNotice('Completed "Gym" for Yesterday');
		await browser.waitUntil(async () => (await heading.getText()).endsWith("Done"), { timeout: 5000, timeoutMsg: "the details left the completed day" });
		expect(await stored()).toEqual({ records: [`${yesterday} done`], notes: [`${yesterday} Plan.md`] });

		// Its Completed row opens the note without selecting the row.
		const tasks = await visibleTasksSection();
		await showInbox(tasks);
		const toggle = tasks.$(".cp-completed-toggle");
		await toggle.waitForExist({ timeout: 5000, timeoutMsg: "no Completed group" });
		if ((await toggle.getAttribute("aria-expanded")) !== "true") await domClick(toggle);
		const row = tasks.$(`.cp-task-row[data-task-id="${id}"][data-occurrence="${yesterday}"]`);
		await row.waitForExist({ timeout: 5000, timeoutMsg: "no Completed row for yesterday" });
		await domClick(row.$(".cp-meta-note button"));
		await browser.waitUntil(async () => (await browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path ?? null)) === "Plan.md", { timeout: 5000, timeoutMsg: "the note did not open" });

		// Never: the day stays in the calendar, done, with its note and without the repeat icon.
		await browser.executeObsidian(async ({ plugins }, taskId) => (plugins as any).logwell.session.app.recurrence.setRepeat(taskId, null), id);
		const kept = await openYesterday();
		await browser.waitUntil(async () => !(await kept.entry().$(".cp-cal-repeat").isExisting()), { timeout: 5000, timeoutMsg: "the kept day still has the repeat icon" });
		expect(await kept.entry().getAttribute("class")).toContain("is-completed");
		await domClick(kept.entry());
		await browser.waitUntil(async () => (await kept.calendar.$(".cp-day-line > span").getText()).endsWith("Done"), { timeout: 5000, timeoutMsg: "the details do not show the kept day" });
		expect(await kept.calendar.$(".cp-description .cp-note-name").getText()).toBe("Plan");
		expect(await kept.calendar.$(".cp-details-top .cp-task-checkbox").isEnabled()).toBe(false);
	});

	it("Data > Export CSV writes eight files into a new vault folder", async function () {
		await createRepeating("Export me", DAILY_RULE);
		await visibleTasksSection();
		await railButton("Data").then((b) => domClick(b));
		const data = await browser.$$(".cp-data").filter((el) => el.isDisplayed());
		const button = data[0]!.$("button=Export CSV");
		await button.waitForExist({ timeout: 5000, timeoutMsg: "no Export CSV button" });
		await domClick(button);
		const notice = await waitForNotice("Exported 8 files to Logwell export");
		const folder = notice.slice(notice.indexOf("to ") + 3).trim();
		const files = await browser.executeObsidian(({ app }, path) => {
			const f = app.vault.getFolderByPath(path);
			return f === null ? [] : f.children.map((c) => c.name).sort();
		}, folder);
		expect(files).toEqual(["check-ins.csv", "focus-sessions.csv", "habits.csv", "lists.csv", "occurrences.csv", "sections.csv", "tags.csv", "tasks.csv"]);
		const tasksCsv = await browser.executeObsidian(async ({ app }, path) => app.vault.adapter.read(`${path}/tasks.csv`), folder);
		expect(tasksCsv.startsWith("\uFEFF")).toBe(true);
		expect(tasksCsv).toContain("Export me");
	});
});
