// The panel of pinned tasks in real Obsidian. Covered here: the command and the panel it opens, a pin from the task
// menu while no panel exists, the panel after the user moved it and the plugin was reloaded, and what depends on
// Obsidian's key scopes, background tabs and real layout. The rules of pinning and the panel's rows are covered in tests/ui.
import { browser, expect } from "@wdio/globals";
import {
	createRepeating,
	createTask,
	DAILY_RULE,
	freshDatabase,
	getTask,
	MOD_KEY,
	openNote,
	pickMenuItem,
	restoreMenus,
	showInbox,
	useDomMenus,
	visibleTasksSection,
	writeNote,
} from "../helpers";

const VIEW_TYPE = "checkpoint-pinned-tasks";
const PANEL = `.workspace-leaf-content[data-type="${VIEW_TYPE}"]`;

/** Where each panel is, and whether it is the active leaf. */
async function panels(): Promise<{ side: string; active: boolean; collapsed: boolean }[]> {
	return browser.executeObsidian(({ app }, type) => {
		return app.workspace.getLeavesOfType(type).map((leaf) => {
			const root = leaf.getRoot();
			const dock = root === app.workspace.leftSplit ? app.workspace.leftSplit : root === app.workspace.rightSplit ? app.workspace.rightSplit : null;
			return {
				side: dock === app.workspace.leftSplit ? "left" : dock === null ? "main" : "right",
				// eslint-disable-next-line @typescript-eslint/no-explicit-any
				active: (app.workspace as any).activeLeaf === leaf,
				collapsed: dock?.collapsed ?? false,
			};
		});
	}, VIEW_TYPE);
}

const panelTitles = () => browser.execute((panel) => Array.from(document.querySelectorAll(`${panel} .cp-task-title`)).map((el) => el.textContent ?? ""), PANEL);

async function waitForTitles(titles: string[]): Promise<void> {
	await browser.waitUntil(async () => (await panelTitles()).join("|") === titles.join("|"), {
		timeout: 5000,
		timeoutMsg: `the panel does not show ${titles.join(", ")}`,
	});
}

/** Picks an item in the menu of a row. */
async function pickFromMenu(row: ChainablePromiseElement, item: string): Promise<void> {
	await row.waitForDisplayed({ timeout: 5000 });
	const menus = await useDomMenus();
	try {
		await row.click({ button: "right" });
		await pickMenuItem(item);
	} finally {
		await restoreMenus(menus);
	}
}

/** Pins a task from its row in the Inbox of the app. */
async function pinInApp(id: string): Promise<void> {
	const section = await visibleTasksSection();
	await showInbox(section);
	await pickFromMenu(section.$(`.cp-task-row[data-task-id="${id}"] .cp-task-title`), "Pin");
}

const runCommand = (id: string) =>
	browser.executeObsidian(({ app }, command) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		(app as any).commands.executeCommandById(command);
	}, id);

describe("Pinned tasks", function () {
	beforeEach(async function () {
		await freshDatabase();
	});

	it("the command opens the panel in the right side panel", async function () {
		await runCommand("logwell:open-pinned-tasks");
		await browser.$(PANEL).waitForDisplayed({ timeout: 5000 });
		expect((await panels()).map((p) => [p.side, p.collapsed])).toEqual([["right", false]]);
		// The text is not visible while the side panel is still sliding open.
		await browser.waitUntil(async () => (await browser.$(PANEL).getText()).includes("Pin up to 5 tasks from a task's menu."), {
			timeout: 5000,
			timeoutMsg: "the empty panel does not say how to pin",
		});
	});

	it("pinning with no panel opens it without taking the focus, and the task is there", async function () {
		const id = await createTask("Call the bank");
		await pinInApp(id);
		await waitForTitles(["Call the bank"]);
		expect(await panels()).toEqual([{ side: "right", active: false, collapsed: false }]);
	});

	it("moved to the left side, it stays there with its task when the plugin is reloaded", async function () {
		const id = await createTask("Call the bank");
		await pinInApp(id);
		await waitForTitles(["Call the bank"]);
		// What dragging the panel to the other side leaves behind.
		await browser.executeObsidian(async ({ app }, type) => {
			const [old] = app.workspace.getLeavesOfType(type);
			const left = app.workspace.getLeftLeaf(false)!;
			await left.setViewState({ type });
			old!.detach();
			await app.workspace.revealLeaf(left);
		}, VIEW_TYPE);
		await browser.executeObsidian(async ({ app }) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const plugins = (app as any).plugins;
			await plugins.disablePlugin("logwell");
			await plugins.enablePlugin("logwell");
		});
		await waitForTitles(["Call the bank"]);
		expect((await panels()).map((p) => p.side)).toEqual(["left"]);
		// The command shows that one; it opens no second one.
		await runCommand("logwell:open-pinned-tasks");
		await browser.pause(300);
		expect((await panels()).map((p) => p.side)).toEqual(["left"]);
	});

	it("Ctrl or Cmd+Enter completes the focused row, which Obsidian's own hotkey would take", async function () {
		const id = await createTask("Call the bank");
		await pinInApp(id);
		await waitForTitles(["Call the bank"]);
		await browser.executeObsidian(({ app }, type) => {
			app.workspace.setActiveLeaf(app.workspace.getLeavesOfType(type)[0]!, { focus: true });
		}, VIEW_TYPE);
		await browser.execute((panel) => document.querySelector<HTMLElement>(`${panel} .cp-task-row`)!.focus(), PANEL);
		await browser.keys([MOD_KEY, "Enter"]);
		await browser.waitUntil(async () => (await getTask(id))?.status === "completed", { timeout: 5000, timeoutMsg: "the task was not completed" });
		await waitForTitles([]);
	});

	it("a picked companion climbs onto the checkbox, and a click there completes the task", async function () {
		const id = await createTask("Call the bank");
		await pinInApp(id);
		await waitForTitles(["Call the bank"]);
		await browser.$(`${PANEL} [aria-label="Companion"]`).click();
		// The fourth choice is Newt.
		await (await browser.$$(`${PANEL} [role="option"]`))[3]!.click();
		await browser.$(`${PANEL} .cp-companion .is-sit, ${PANEL} .cp-companion .is-talk`).waitForExist({ timeout: 15_000, timeoutMsg: "the companion did not sit down" });
		const offset = await browser.execute((panel) => {
			const box = (selector: string) => document.querySelector(`${panel} ${selector}`)!.getBoundingClientRect();
			const [companion, checkbox] = [box(".cp-companion"), box(".cp-task-checkbox")];
			return [companion.left + companion.width / 2 - (checkbox.left + checkbox.width / 2), companion.bottom - checkbox.top];
		}, PANEL);
		expect(offset.map((distance) => Math.abs(distance) <= 3)).toEqual([true, true]);
		await browser.$(`${PANEL} .cp-task-checkbox`).click();
		await browser.waitUntil(async () => (await getTask(id))?.status === "completed", { timeout: 5000, timeoutMsg: "the task was not completed" });
	});

	it("Edit repeat… opens the picker in an app tab that was behind another one", async function () {
		const id = await createRepeating("Water the plants", DAILY_RULE);
		await pinInApp(id);
		await waitForTitles(["Water the plants"]);
		// The app shows the task's details, and then a note is opened over it.
		await browser.$(`${PANEL} .cp-task-title`).click();
		await browser.$(".cp-details").waitForDisplayed({ timeout: 5000 });
		await writeNote("Shopping.md", "Milk\n");
		await openNote("Shopping.md");
		await pickFromMenu(browser.$(`${PANEL} .cp-task-title`), "Edit repeat…");
		await browser.$('[data-prop="repeat"] .cp-line-pop').waitForDisplayed({ timeout: 5000, timeoutMsg: "the Repeat popover did not open" });
	});
});
