// The property rows of the task details in the real app: each opens a popover in the browser's top layer, which has no
// layout in the unit tests. Every DOM read is scoped to the visible Tasks section (background tabs keep hidden copies).
import { browser, expect } from "@wdio/globals";
import { appToday, createCategory, createTask, domClick, freshDatabase, getTask, pickDate, plusDays, setAppWidth, showInbox, visibleTasksSection } from "../helpers";

type Property = "scheduled" | "deadline" | "duration" | "list" | "matrix";

const POPOVER = ".cp-details-pop";

describe("task details", () => {
	let section: WebdriverIO.Element;
	let id = "";

	beforeEach(async function () {
		await freshDatabase();
		id = await createTask("Call the bank");
		section = await visibleTasksSection();
		await setAppWidth(1300);
		section = await visibleTasksSection();
		await showInbox();
		await section.$(`.cp-task-row[data-task-id="${id}"] .cp-task-title`).click();
		await section.$(".cp-due-chip").waitForExist({ timeout: 5000, timeoutMsg: "the details did not open" });
		await domClick(section.$(".cp-due-chip"));
		await section.$(".cp-details-fields").waitForExist({ timeout: 5000, timeoutMsg: "the property rows did not open" });
	});

	afterEach(async function () {
		await setAppWidth(null);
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
		expect(await placement("duration")).toMatchObject({ gap: 4, right: 0, narrower: 0, isInside: true });
		await browser.keys("Escape");
		await waitClosed();
		expect(await focusedRow()).toBe("duration");

		await open("list");
		const list = await placement("list");
		expect(list).toMatchObject({ gap: 4, right: 0, isInside: true });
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

	it("#247: a date is entered in its popover, Tab goes through its parts, and × clears it", async function () {
		const tomorrow = plusDays(await appToday(), 1);
		await open("scheduled");
		await pickDate(section.$(`${POPOVER} input[type="date"]`), tomorrow);
		await browser.waitUntil(async () => ((await getTask(id))?.scheduled as { date?: string } | null)?.date === tomorrow, { timeout: 5000, timeoutMsg: "the date was not saved" });
		await expect(section.$(POPOVER)).toBeDisplayed();

		const focused = () => browser.execute(() => (document.activeElement as HTMLInputElement | null)?.type ?? "");
		expect(await focused()).toBe("date");
		await browser.keys("Tab");
		expect(await focused()).toBe("date");
		// The other parts of the date and those of the time: the focus never leaves the popover.
		for (let i = 0; i < 8; i++) {
			await browser.keys("Tab");
			expect(await focusedRow()).toBe("scheduled");
			expect(["date", "time"]).toContain(await focused());
		}
		await browser.keys("Escape");
		await waitClosed();

		await section.$('[data-prop="scheduled"]').moveTo();
		await section.$('[data-prop="scheduled"] .cp-prop-clear').click();
		await browser.waitUntil(async () => ((await getTask(id))?.scheduled ?? null) === null, { timeout: 5000, timeoutMsg: "the date was not cleared" });
		expect(await valueOf("scheduled")).toBe("None");
	});
});
