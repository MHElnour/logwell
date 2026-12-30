// Repeating tasks in the real app: the calendar's occurrences under the real pointer, and the CSV export written
// into the vault. The tasks are seeded through the app services. Every DOM read is scoped to the visible Calendar or
// Data section (background tabs keep hidden copies). The drag uses the real pointer: keep the mouse off the
// Obsidian window while this runs.
import { browser, expect } from "@wdio/globals";
import {
	allTasks,
	appToday,
	centerOf,
	clickUndoNotice,
	completeOccurrence,
	createRepeating,
	DAILY_RULE,
	domClick,
	dragPointer,
	freshDatabase,
	getTask,
	openViewMenu,
	pickMenuItem,
	plusDays,
	railButton,
	restoreMenus,
	showInbox,
	useDomMenus,
	visibleCalendar,
	visibleTasksSection,
	waitForNotice,
	waitForStableRect,
} from "../helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The date a repeating task is on. */
const dateOf = async (id: string) => ((await getTask(id))?.scheduled as { date: string } | null | undefined)?.date ?? null;

/** The completed days a repeating task has left behind. */
const completedDays = async (id: string) =>
	(await allTasks())
		.filter((t) => (t.repeatOf as { taskId: string } | undefined)?.taskId === id)
		.map((t) => ({ id: t.id as string, date: (t.scheduled as { date: string }).date, status: t.status as string }));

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

	it("#13: the date a task is on can be dragged to another day alone and Undo puts it back, and a coming date cannot be dragged", async function () {
		const date = plusDays(await appToday(), 14);
		const id = await createRepeating("Gym", { ...DAILY_RULE, freq: "weekly" }, { scheduled: { kind: "date", date } });
		const calendar = await visibleCalendar();
		const dates = async () => (await entriesOf(id)).map((e) => e.date).join();
		const nextWeek = () => domClick(calendar.$('[aria-label="Next week"]'));
		await nextWeek();
		await nextWeek();
		await browser.waitUntil(async () => (await dates()) === date, { timeout: 6000, timeoutMsg: "the week of the task did not render" });
		const before = (await getTask(id))!.repeat;
		const cell = (day: string) => calendar.$(`.cp-cal-allday-cell[data-date="${day}"]`);
		const drag = async (from: string, to: string) => {
			const entry = cell(from).$(`.cp-cal-entry[data-task-id="${id}"]`);
			await waitForStableRect(entry);
			await dragPointer(
				() => centerOf(entry),
				() => centerOf(cell(to)),
			);
		};
		/** Another day of the week that shows `day`. */
		const besides = async (day: string) => ((await cell(plusDays(day, 1)).isExisting()) ? plusDays(day, 1) : plusDays(day, -1));

		const other = await besides(date);
		await drag(date, other);
		const option = browser.$$(".checkpoint-choice .cp-choice-option")[0]!;
		await option.waitForDisplayed({ timeout: 5000, timeoutMsg: "the question did not open" });
		expect(await option.getText()).toContain("Only this date");
		await domClick(option);
		await waitForNotice('Moved "Gym" to');
		await browser.waitUntil(async () => (await dates()) === other, { timeout: 5000, timeoutMsg: "the date did not move" });
		expect((await getTask(id))!.repeat).toEqual(before);
		await clickUndoNotice();
		await browser.waitUntil(async () => (await dates()) === date, { timeout: 5000, timeoutMsg: "Undo did not put the date back" });

		const coming = plusDays(date, 7);
		await nextWeek();
		await browser.waitUntil(async () => (await dates()) === coming, { timeout: 6000, timeoutMsg: "the coming date did not render" });
		await drag(coming, await besides(coming));
		expect(await dates()).toBe(coming);
		expect(await dateOf(id)).toBe(date);
	});

	it("a daily task left alone for three days waits on its day, and once done goes on to today and leaves that day completed", async function () {
		const today = await appToday();
		const date = plusDays(today, -3);
		const id = await createRepeating("Gym", DAILY_RULE, { scheduled: { kind: "date", date } });
		expect(await dateOf(id)).toBe(date);

		const tasks = await visibleTasksSection();
		await showInbox(tasks);
		const box = tasks.$(`.cp-task-row[data-task-id="${id}"] .cp-task-checkbox`);
		await box.waitForExist({ timeout: 6000, timeoutMsg: "no row for the repeating task" });
		await domClick(box);
		await waitForNotice('Completed "Gym"');
		expect(await dateOf(id)).toBe(today);
		expect((await completedDays(id)).map((day) => [day.date, day.status])).toEqual([[date, "completed"]]);

		await clickUndoNotice();
		await browser.waitUntil(async () => (await completedDays(id)).length === 0, { timeout: 5000, timeoutMsg: "Undo did not remove the completed day" });
		expect(await dateOf(id)).toBe(date);
	});

	it("a completed day keeps its note path, and after the repeat is set to Never the calendar shows it with Show completed on", async function () {
		const today = await appToday();
		const id = await createRepeating("Gym", DAILY_RULE, { scheduled: { kind: "date", date: today }, notePath: "Plan.md" });
		await completeOccurrence(id, today);
		const done = (await completedDays(id))[0]!.id;

		const tasks = await visibleTasksSection();
		await showInbox(tasks);
		const toggle = tasks.$(".cp-completed-toggle");
		await toggle.waitForExist({ timeout: 5000, timeoutMsg: "no Completed group" });
		if ((await toggle.getAttribute("aria-expanded")) !== "true") await domClick(toggle);
		const row = tasks.$(`.cp-task-row[data-task-id="${done}"]`);
		await row.waitForExist({ timeout: 5000, timeoutMsg: "no Completed row for the day" });
		await expect(row.$('.cp-meta-note[aria-label="Has description note"]')).toBeExisting();
		expect(((await getTask(done))?.descriptionNote as { path: string } | null)?.path).toBe("Plan.md");

		await browser.executeObsidian(async ({ plugins }, taskId) => (plugins as any).logwell.session.app.recurrence.setRepeat(taskId, null), id);
		await visibleCalendar();
		// The calendar shows completed tasks only with "Show completed" on; the choice goes with the view, which the next reset closes.
		const menus = await useDomMenus();
		try {
			await openViewMenu(".cp-calendar");
			await pickMenuItem("Show completed");
		} finally {
			await restoreMenus(menus);
		}
		await browser.waitUntil(async () => (await entriesOf(done)).length === 1, { timeout: 6000, timeoutMsg: "no calendar entry for the completed day" });
		const entry = (await entriesOf(done))[0]!;
		expect(entry.date).toBe(today);
		expect(entry.classes).toContain("is-completed");
		expect(entry.icon).toBe(false);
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
