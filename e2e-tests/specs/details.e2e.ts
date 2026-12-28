// The property rows of the task details in the real app: each opens a popover in the browser's top layer, which has no
// layout in the unit tests. Every DOM read is scoped to the visible Tasks section (background tabs keep hidden copies).
import { browser, expect } from "@wdio/globals";
import {
	DAILY_RULE,
	appToday,
	appZone,
	createCategory,
	createRepeating,
	createTask,
	databaseOnlyReset,
	domClick,
	getTask,
	pickDate,
	pickMenuItem,
	pickMenuItemWithKeys,
	plusDays,
	restoreMenus,
	showInbox,
	useDomMenus,
	visibleTasksSection,
} from "../helpers";

type Property = "scheduled" | "deadline" | "duration" | "list" | "matrix";

const POPOVER = ".cp-line-pop";

const resetDatabase = databaseOnlyReset();

describe("task details", () => {
	let section: WebdriverIO.Element;
	let id = "";

	beforeEach(async function () {
		await resetDatabase();
		id = await createTask("Call the bank");
		section = await visibleTasksSection();
		await showInbox();
		await section.$(`.cp-task-row[data-task-id="${id}"] .cp-task-title`).click();
		await section.$(".cp-due-chip").waitForExist({ timeout: 5000, timeoutMsg: "the details did not open" });
		await domClick(section.$(".cp-due-chip"));
		await section.$(".cp-details-fields").waitForExist({ timeout: 5000, timeoutMsg: "the property rows did not open" });
	});

	const valueOf = (prop: Property) => section.$(`[data-prop="${prop}"] .cp-prop-value`).getText();
	const open = async (prop: Property) => {
		await section.$(`[data-prop="${prop}"] .cp-prop-hit`).click();
		await section.$(`[data-prop="${prop}"] ${POPOVER}`).waitForDisplayed({ timeout: 5000, timeoutMsg: `the ${prop} popover did not open` });
	};
	const waitClosed = () => section.$(POPOVER).waitForExist({ reverse: true, timeout: 5000, timeoutMsg: "the popover stayed open" });
	const waitForTask = (field: string, value: unknown) =>
		browser.waitUntil(async () => (await getTask(id))?.[field] === value, { timeout: 5000, timeoutMsg: `${field} did not become ${String(value)}` });
	/** Where the popover stands, against its row and the window. */
	const placement = async (prop: Property) =>
		browser.execute(
			(row, sel) => {
				const line = row as unknown as HTMLElement;
				const a = line.getBoundingClientRect();
				const b = line.querySelector(sel)!.getBoundingClientRect();
				return { gap: Math.round(b.top - a.bottom), right: Math.round(a.right - b.right), narrower: Math.round(a.width - b.width), isInside: b.left >= 0 && b.bottom <= window.innerHeight };
			},
			await section.$(`[data-prop="${prop}"]`).getElement(),
			POPOVER,
		);
	const focusedRow = () => browser.execute(() => document.activeElement?.closest<HTMLElement>("[data-prop]")?.dataset.prop ?? "");

	it("#247: a row opens its popover 4 px under it, Escape gives the focus back, and a dialog closes it", async function () {
		await open("duration");
		// A row is inside the card's border: its popover reaches the card's edges, 1 px past the row on each side.
		expect(await placement("duration")).toMatchObject({ gap: 4, right: -1, narrower: -2, isInside: true });
		await browser.keys("Escape");
		await waitClosed();
		expect(await focusedRow()).toBe("duration");

		await open("list");
		const list = await placement("list");
		expect(list).toMatchObject({ gap: 4, right: -1, isInside: true });
		expect(list.narrower).toBeGreaterThan(40);
		await browser.executeObsidianCommand("command-palette:open");
		await browser.$(".modal-container .prompt").waitForDisplayed({ timeout: 5000, timeoutMsg: "the command palette did not open" });
		await waitClosed();
		await browser.keys("Escape");
		await browser.$(".modal-container .prompt").waitForExist({ reverse: true, timeout: 5000 });
	});

	it("#247: List and Matrix are picked from their popovers", async function () {
		const home = await createCategory("Home");
		await open("list");
		await section.$(`${POPOVER} [data-option="${home}"]`).click();
		await waitClosed();
		await waitForTask("categoryId", home);

		await open("matrix");
		await section.$(`${POPOVER} [data-option="important"]`).click();
		await waitClosed();
		await waitForTask("important", true);
	});

	for (const { name, isOpen } of [
		{ name: "the details closed", isOpen: false },
		{ name: "the details open on another task", isOpen: true },
	]) {
		it(`#247: "Edit repeat…" in a task's menu opens its Repeat popover, which stays open with the focus in it, with ${name}`, async function () {
			const repeating = await createRepeating("Water the plants", DAILY_RULE);
			if (!isOpen) {
				await domClick(section.$(".cp-details-close"));
				await section.$(".cp-details").waitForExist({ reverse: true, timeout: 5000, timeoutMsg: "the details stayed open" });
			}
			const title = section.$(`.cp-task-row[data-task-id="${repeating}"] .cp-task-title`);
			await title.waitForDisplayed({ timeout: 5000, timeoutMsg: "the repeating task is not in the list" });
			const menus = await useDomMenus();
			try {
				await title.click({ button: "right" });
				await pickMenuItem("Edit repeat…");
			} finally {
				await restoreMenus(menus);
			}
			await section.$(`[data-prop="repeat"] ${POPOVER}`).waitForDisplayed({ timeout: 5000, timeoutMsg: "the Repeat popover did not open" });
			// The menu gives the focus back when it closes, which must not close the popover.
			await browser.pause(500);
			await expect(section.$(`[data-prop="repeat"] ${POPOVER}`)).toBeDisplayed();
			expect(await browser.execute((sel) => document.activeElement?.closest(sel) != null, POPOVER)).toBe(true);
			expect(await section.$(".cp-details-title").getValue()).toBe("Water the plants");
		});
	}

	it("#4: \"Make subtask of…\" picked with the keys opens the task picker, where typing and Enter set the parent", async function () {
		await createTask("Annual budget");
		const report = await createTask("Quarterly report");
		const more = section.$(".cp-details-more");
		const picker = section.$(".cp-details-top > .cp-picker-pop");
		const menus = await useDomMenus();
		try {
			await more.click();
			await pickMenuItemWithKeys("Make subtask of…");
		} finally {
			await restoreMenus(menus);
		}
		await picker.waitForDisplayed({ timeout: 5000, timeoutMsg: "the task picker did not open" });
		await browser.$(".menu").waitForExist({ reverse: true, timeout: 5000, timeoutMsg: "the menu stayed open" });
		// Nothing the menu does after it closed may close the picker, and its Enter must not have picked the marked task.
		await browser.pause(500);
		await expect(picker).toBeDisplayed();
		await expect(picker.$('input[role="combobox"]')).toBeFocused();
		await expect(picker.$$('[role="option"]')).toBeElementsArrayOfSize(2);
		expect((await getTask(id))?.parentId).toBeNull();

		await browser.keys([..."quart"]);
		await expect(picker.$$('[role="option"]')).toBeElementsArrayOfSize(1);
		await expect(picker.$(`[role="option"][id$="-option-${report}"]`)).toBeDisplayed();
		await browser.keys("Enter");
		await waitClosed();
		await waitForTask("parentId", report);
		await expect(more).toBeFocused();
	});

	it("#247: List opens with the task's own list in view, also when it is the last of more than fit", async function () {
		let last = "";
		for (let i = 1; i <= 25; i++) last = await createCategory(`List ${i}`);
		await browser.executeObsidian(
			async ({ plugins }, taskId, categoryId) => {
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				await (plugins as any).logwell.session.app.tasks.update(taskId, { categoryId });
			},
			id,
			last,
		);
		await browser.waitUntil(async () => (await valueOf("list")) === "List 25", { timeout: 5000, timeoutMsg: "the List row did not show the new list" });
		await open("list");
		const shown = await browser.execute(
			(row, sel) => {
				const body = (row as unknown as HTMLElement).querySelector<HTMLElement>(`${sel} .cp-pop-body`)!;
				const option = body.querySelector('[aria-selected="true"]')!;
				const a = body.getBoundingClientRect();
				const b = option.getBoundingClientRect();
				return { option: option.querySelector(".cp-opt-label")!.textContent, scrolls: body.scrollHeight > body.clientHeight, isInside: b.top >= a.top - 1 && b.bottom <= a.bottom + 1 };
			},
			await section.$('[data-prop="list"]').getElement(),
			POPOVER,
		);
		expect(shown).toEqual({ option: "List 25", scrolls: true, isInside: true });
	});

	it("#247: a duration typed is saved by a press outside, with one step to undo, and one out of range is not", async function () {
		await open("duration");
		await browser.keys("20");
		await section.$(".cp-details-title").click();
		await waitClosed();
		await waitForTask("plannedDurationMin", 20);
		expect(await valueOf("duration")).toBe("20m");
		expect(await browser.execute(() => document.activeElement?.classList.contains("cp-details-title"))).toBe(true);
		await browser.executeObsidianCommand("logwell:undo-last-change");
		await waitForTask("plannedDurationMin", null);

		await open("duration");
		await browser.keys("5000");
		await section.$(`${POPOVER} [role="alert"]`).waitForDisplayed({ timeout: 5000, timeoutMsg: "nothing says that the duration is out of range" });
		await browser.keys("Enter");
		await expect(section.$(POPOVER)).toBeDisplayed();
		await browser.keys("Escape");
		await waitClosed();
		expect((await getTask(id))?.plannedDurationMin ?? null).toBeNull();
	});

	it("#247: Move… of a repeating task shows its whole popover in the window, over its line when it must, with the fields open", async function () {
		const repeating = await createRepeating("Water the plants", { ...DAILY_RULE, time: "08:00", tz: await appZone() });
		const title = section.$(`.cp-task-row[data-task-id="${repeating}"] .cp-task-title`);
		await title.waitForDisplayed({ timeout: 5000, timeoutMsg: "the repeating task is not in the list" });
		await title.click();
		const move = section.$("button=Move…");
		await move.waitForExist({ timeout: 5000, timeoutMsg: "the details do not show the day" });
		await expect(section.$(".cp-details-fields")).toBeDisplayed();
		const scrollTop = () => section.$(".cp-details-scroll").getProperty("scrollTop");
		await move.scrollIntoView({ block: "center" });
		const before = await scrollTop();
		await domClick(move);
		const popover = section.$(POPOVER);
		await popover.waitForDisplayed({ timeout: 5000, timeoutMsg: "the date popover did not open" });
		const shown = await browser.execute(
			(el) => {
				const pop = el as unknown as HTMLElement;
				const body = pop.querySelector(".cp-pop-body")!.getBoundingClientRect();
				const windowBottom = Math.min(window.innerHeight, document.querySelector(".status-bar")?.getBoundingClientRect().top || window.innerHeight);
				const isShown = (sel: string) => {
					const r = pop.querySelector(sel)!.getBoundingClientRect();
					return r.height > 0 && r.top >= Math.max(0, body.top) - 1 && r.bottom <= Math.min(windowBottom, body.bottom) + 1;
				};
				// The time stands above the last line, not behind it.
				const isTimeCovered = pop.querySelector(".cp-date-time")!.getBoundingClientRect().bottom > pop.querySelector(".cp-pop-foot")!.getBoundingClientRect().top;
				return { title: isShown(".cp-date-title"), time: isShown(".cp-date-time"), isTimeCovered, move: isShown(".cp-pop-ok") };
			},
			await popover.getElement(),
		);
		expect(shown).toEqual({ title: true, time: true, isTimeCovered: false, move: true });
		// Nor does the pane scroll under it.
		expect(await scrollTop()).toBe(before);
		await browser.keys("Escape");
		await waitClosed();
	});

	const scheduled = async () => (await getTask(id))?.scheduled as { date?: string; local?: string } | null | undefined;
	const waitForScheduled = (value: string | null) =>
		browser.waitUntil(async () => ((s) => (s?.date ?? s?.local ?? null) === value)(await scheduled()), { timeout: 5000, timeoutMsg: `the date did not become ${String(value)}` });

	it("#247: a date and a time are typed in the date popover, which stands in the window with OK in sight; Enter saves them", async function () {
		const tomorrow = plusDays(await appToday(), 1);
		await open("scheduled");
		expect(await placement("scheduled")).toMatchObject({ right: -1, narrower: -2, isInside: true });
		await expect(section.$(`${POPOVER} .cp-pop-foot .cp-pop-ok`)).toBeDisplayed();
		// The focus starts on today; a letter goes to the date line.
		expect(await browser.execute(() => document.activeElement?.classList.contains("cp-cal-day") === true)).toBe(true);
		await browser.keys([..."tomorrow 6pm"]);
		await browser.waitUntil(async () => (await section.$(`${POPOVER} .cp-date-time input`).getValue()) === "18:00", { timeout: 5000, timeoutMsg: "the typed time does not show" });
		expect(await scheduled()).toBeNull();
		await browser.keys("Enter");
		await waitClosed();
		await waitForScheduled(`${tomorrow}T18:00`);
		expect(await focusedRow()).toBe("scheduled");
	});

	it("#247: a day of the month waits for OK, Tab stays inside, Today saves at once, and × clears the date", async function () {
		const today = await appToday();
		const tomorrow = plusDays(today, 1);
		await open("scheduled");
		await pickDate(section.$(POPOVER), tomorrow);
		expect(await scheduled()).toBeNull();
		for (let i = 0; i < 14; i++) {
			await browser.keys("Tab");
			expect(await focusedRow()).toBe("scheduled");
		}
		await section.$(`${POPOVER} .cp-pop-foot .cp-pop-ok`).click();
		await waitClosed();
		await waitForScheduled(tomorrow);

		await open("scheduled");
		await section.$(POPOVER).$("button=Today").click();
		await waitClosed();
		await waitForScheduled(today);

		await section.$('[data-prop="scheduled"]').moveTo();
		await section.$('[data-prop="scheduled"] .cp-prop-clear').click();
		await waitForScheduled(null);
		expect(await valueOf("scheduled")).toBe("None");
	});
});
