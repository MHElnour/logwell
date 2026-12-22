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

describe("Recurrence", function () {
	beforeEach(async function () {
		await freshDatabase();
	});

	it("the calendar draws the current occurrence solid and the later ones faded and dashed, and refuses a drag", async function () {
		const today = await appToday();
		const id = await createRepeating("Calendar series", DAILY_RULE, { scheduled: { kind: "date", date: today } });
		const calendar = await visibleCalendar();
		const entries = () =>
			browser.execute((taskId) => {
				const root = Array.from(document.querySelectorAll<HTMLElement>(".cp-calendar")).find((e) => e.offsetParent !== null);
				return Array.from(root?.querySelectorAll<HTMLElement>(`.cp-cal-entry[data-task-id="${taskId}"]`) ?? []).map((el) => ({
					date: el.closest("[data-date]")?.getAttribute("data-date") ?? "",
					classes: el.className,
					name: el.querySelector(".cp-sr-only")?.textContent ?? "",
					icon: el.querySelector(".cp-cal-repeat") !== null,
				}));
			}, id);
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
		const future = (await entries())[0]!;
		const target = (await entries())[1]!;
		expect(future.classes).toContain("is-future");
		expect(target.date).not.toBe(future.date);

		// A drag from one future entry to another day changes nothing and starts no drag.
		const before = await recurrenceOf(id);
		const grab = calendar.$(`.cp-cal-allday-cell[data-date="${future.date}"] .cp-cal-entry[data-task-id="${id}"]`);
		const drop = calendar.$(`.cp-cal-allday-cell[data-date="${target.date}"]`);
		await waitForStableRect(grab);
		await dragPointer(
			() => centerOf(grab),
			() => centerOf(drop),
		);
		await browser.pause(300);
		await expect(calendar.$(".cp-cal-ghost")).not.toExist();
		expect(await recurrenceOf(id)).toEqual(before);
		expect((await getTask(id))!.scheduled).toBeNull();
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
		const heading = calendar.$(".cp-day-heading > span");
		await browser.waitUntil(async () => (await heading.getText()).endsWith("Missed"), { timeout: 5000, timeoutMsg: "the details do not show the missed day" });

		await domClick(calendar.$(".cp-description").$("button=Link existing note"));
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
		await browser.waitUntil(async () => (await kept.calendar.$(".cp-day-heading > span").getText()).endsWith("Done"), { timeout: 5000, timeoutMsg: "the details do not show the kept day" });
		expect(await kept.calendar.$(".cp-description .cp-note-name").getText()).toBe("Plan");
		expect(await kept.calendar.$(".cp-details-top .cp-task-checkbox").isEnabled()).toBe(false);
	});

	it("Data > Export CSV writes eight files into a new vault folder", async function () {
		await createRepeating("Export me", DAILY_RULE);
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
