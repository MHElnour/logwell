import * as path from "node:path";
import { browser, expect } from "@wdio/globals";
import {
	habitRow,
	openNoteInReadingView,
	openQuickAdd,
	setLayout,
	setTheme,
	showSidebarView,
	startFocusAt,
	stopAndRemoveActiveFocus,
	visibleApp,
	visibleCalendar,
	visibleFocus,
	visibleHabits,
	visibleMatrix,
	visibleTasksSection,
} from "../helpers";
import {
	DOCS_HEIGHT,
	DOCS_WIDTH,
	SHOWCASE_APP_CANVAS_HEIGHT,
	SHOWCASE_APP_HEIGHT,
	SHOWCASE_APP_WIDTH,
	SHOWCASE_CANVAS_WIDTH,
	STANDALONE_FRAME_WIDTH,
	STANDALONE_VERTICAL_MARGIN,
	captureApp,
	captureNoteContent,
	captureStandaloneElement,
	clearDeviceMetrics,
	installScreenshotStyle,
	removeScreenshotStyle,
	renderShowcase,
	setSidebarVisible,
	setViewportMetrics,
	waitFrames,
	writePng,
} from "./capture";
import {
	BLOCK_DASHBOARD_NOTE,
	BLOCK_ERROR_NOTE,
	BLOCK_MEETING_NOTE,
	QUICK_ADD_SAMPLE_TEXT,
	SCREENSHOT_NOW,
	type SeededIds,
	seedScreenshotData,
	seedScreenshotHabits,
} from "./seed";

const DOCS_DIR = path.resolve("docs/images");
const SHOWCASE_DIR = path.resolve("docs/images/showcase");
const THEMES = ["light", "dark"] as const;

const FOCUS_CONFIG = { rounds: 4, focusSec: 1500, breakSec: 300, longBreakSec: 900 };

async function captureAppPair(
	name: string,
	options: {
		showcase?: "today" | "calendar" | "matrix" | "board" | "focus" | "habits";
		hideSidebarInDocs?: boolean;
		hideSidebarInShowcase?: boolean;
	} = {},
): Promise<void> {
	for (const theme of THEMES) {
		await setTheme(theme);
		await setSidebarVisible(!options.hideSidebarInDocs);
		await setViewportMetrics(DOCS_WIDTH, DOCS_HEIGHT);
		await waitFrames(3);
		const docsRaw = await captureApp(DOCS_WIDTH, DOCS_HEIGHT);
		writePng(path.join(DOCS_DIR, `${name}-${theme}.png`), docsRaw);

		if (options.showcase !== undefined) {
			await setSidebarVisible(!options.hideSidebarInShowcase);
			await setViewportMetrics(SHOWCASE_APP_WIDTH, SHOWCASE_APP_HEIGHT);
			await waitFrames(3);
			const appRaw = await captureApp(SHOWCASE_APP_WIDTH, SHOWCASE_APP_HEIGHT);
			const framed = await renderShowcase(appRaw, theme, options.showcase, {
				canvasWidth: SHOWCASE_CANVAS_WIDTH,
				canvasHeight: SHOWCASE_APP_CANVAS_HEIGHT,
				frameWidth: SHOWCASE_APP_WIDTH,
				frameHeight: SHOWCASE_APP_HEIGHT,
			});
			writePng(path.join(SHOWCASE_DIR, `${options.showcase}-${theme}.png`), framed);
		}
	}
	await setSidebarVisible(true);
}

async function closeDetailsIfOpen(): Promise<void> {
	await browser.execute(() => {
		const btn = document.querySelector<HTMLElement>('.cp-details button[aria-label="Close details"]');
		btn?.click();
	});
	await waitFrames(2);
}

async function clickListInSidebar(name: string): Promise<void> {
	await setSidebarVisible(true);
	const clicked = await browser.execute((target) => {
		const items = Array.from(document.querySelectorAll<HTMLElement>(".cp-sidebar .cp-sidebar-item"));
		const found = items.find(
			(el) => el.closest(".cp-tag-row") === null && el.querySelector(".cp-sidebar-label")?.textContent?.trim() === target,
		);
		if (found === undefined) return false;
		found.click();
		return true;
	}, name);
	if (!clicked) throw new Error(`List "${name}" not found in sidebar`);
	const app = await visibleApp();
	await browser.waitUntil(async () => (await app.$(".cp-main-title").getText()) === name, {
		timeout: 5000,
		timeoutMsg: `View did not switch to list "${name}"`,
	});
	await waitFrames(3);
}

async function clickTagInSidebar(name: string): Promise<void> {
	await setSidebarVisible(true);
	const clicked = await browser.execute((target) => {
		const items = Array.from(document.querySelectorAll<HTMLElement>(".cp-sidebar .cp-tag-row .cp-sidebar-item"));
		const found = items.find((el) => el.querySelector(".cp-sidebar-label")?.textContent?.trim() === target);
		if (found === undefined) return false;
		found.click();
		return true;
	}, name);
	if (!clicked) throw new Error(`Tag "${name}" not found in sidebar`);
	const app = await visibleApp();
	await browser.waitUntil(async () => (await app.$(".cp-main-title").getText()) === `#${name}`, {
		timeout: 5000,
		timeoutMsg: `View did not switch to tag "#${name}"`,
	});
	await waitFrames(3);
}

async function detachMarkdownLeaves(): Promise<void> {
	await browser.executeObsidian(({ app }) => {
		app.workspace.detachLeavesOfType("markdown");
	});
	await waitFrames(2);
}

describe("Screenshots", function () {
	let ids: SeededIds;

	before(async function () {
		ids = await seedScreenshotData();
		const tasks = await visibleTasksSection();
		await showSidebarView(tasks, "Today");
		await setViewportMetrics(DOCS_WIDTH, DOCS_HEIGHT);
		const fontInfo = await installScreenshotStyle();
		console.log(`[screenshots] Inter verified (${fontInfo.interFamily}); loaded fonts: ${fontInfo.fontsLoaded.length}`);
	});

	after(async function () {
		await removeScreenshotStyle();
		await clearDeviceMetrics();
	});

	it("today (docs + showcase)", async function () {
		const tasks = await visibleTasksSection();
		await setSidebarVisible(true);
		await showSidebarView(tasks, "Today");
		await setViewportMetrics(SHOWCASE_APP_WIDTH, SHOWCASE_APP_HEIGHT);
		await waitFrames(3);

		const check = await browser.execute(() => {
			const sidebar = document.querySelector<HTMLElement>(".cp-sidebar");
			const trash = Array.from(document.querySelectorAll<HTMLElement>(".cp-sidebar-item")).find(
				(el) => el.querySelector(".cp-sidebar-label")?.textContent?.trim() === "Trash",
			);
			const sidebarRect = sidebar?.getBoundingClientRect();
			const trashRect = trash?.getBoundingClientRect();
			const scroller = Array.from(document.querySelectorAll<HTMLElement>(".cp-tasks .cp-main-body, .cp-tasks .cp-scroll, .cp-tasks")).find(
				(el) => el.offsetParent !== null && getComputedStyle(el).overflowY !== "visible",
			);
			const rows = Array.from(document.querySelectorAll<HTMLElement>(".cp-tasks .cp-task-row")).map((r) =>
				(r.querySelector(".cp-task-title")?.textContent ?? "").trim(),
			);
			return {
				sidebarWidth: sidebarRect?.width ?? 0,
				sidebarOverflow: sidebar ? sidebar.scrollHeight - sidebar.clientHeight : 999,
				trashVisible: sidebarRect !== undefined && trashRect !== undefined && trashRect.bottom <= sidebarRect.bottom + 1,
				hasHabits: document.querySelector(".cp-today-habits") !== null,
				rows,
				mainOverflow: scroller ? scroller.scrollHeight - scroller.clientHeight : 0,
			};
		});
		expect(check.sidebarWidth).toBeGreaterThan(150);
		expect(check.sidebarOverflow).toBeLessThanOrEqual(1);
		expect(check.trashVisible).toBe(true);
		expect(check.hasHabits).toBe(false);
		expect(check.rows).toEqual([
			"Print shop invoice",
			"Renew library card",
			"Quarterly report",
			"Call the bank",
			"Read chapter 3",
			"Buy groceries",
			"Electricity bill",
			"Water plants",
		]);
		expect(check.mainOverflow).toBeLessThanOrEqual(1);

		await captureAppPair("today", { showcase: "today" });
	});

	it("quick-add (docs + showcase)", async function () {
		const tasks = await visibleTasksSection();
		await setSidebarVisible(true);
		await showSidebarView(tasks, "Today");

		for (const theme of THEMES) {
			await setTheme(theme);
			await setViewportMetrics(DOCS_WIDTH, DOCS_HEIGHT);
			await waitFrames(3);

			const modal = await openQuickAdd();
			try {
				const input = modal.$(".cp-quick-add-title");
				await input.setValue(QUICK_ADD_SAMPLE_TEXT);
				await browser.waitUntil(
					async () => (await modal.$$('.cp-qa-chip[data-status="applied"]').length) >= 4,
					{ timeout: 5000, timeoutMsg: "Expected 4 applied Quick Add chips" },
				);
				const suggestVisible = await browser.execute(() => document.querySelectorAll(".suggestion-container").length > 0);
				if (suggestVisible) {
					await browser.keys("Escape");
					await waitFrames(2);
				}
				await expect(modal.$$('.cp-qa-chip[data-status="applied"]')).toBeElementsArrayOfSize(4);
				await waitFrames(3);

				const qaCheck = await browser.execute(() => {
					const m = document.querySelector<HTMLElement>(".checkpoint-quick-add-modal");
					if (m === null) return null;
					const inp = m.querySelector<HTMLInputElement>(".cp-quick-add-title");
					const chips = Array.from(m.querySelectorAll<HTMLElement>('.cp-qa-chip[data-status="applied"]'));
					const tops = chips.map((c) => Math.round(c.getBoundingClientRect().top));
					return {
						chipCount: chips.length,
						rowSpread: Math.max(...tops) - Math.min(...tops),
						inputScrollWidth: inp?.scrollWidth ?? 0,
						inputClientWidth: inp?.clientWidth ?? 0,
					};
				});
				expect(qaCheck).not.toBeNull();
				expect(qaCheck!.chipCount).toBe(4);
				expect(qaCheck!.rowSpread).toBeLessThanOrEqual(2);
				expect(qaCheck!.inputScrollWidth).toBeLessThanOrEqual(qaCheck!.inputClientWidth);

				const docsRaw = await captureApp(DOCS_WIDTH, DOCS_HEIGHT);
				writePng(path.join(DOCS_DIR, `quick-add-${theme}.png`), docsRaw);

				const qaModal = await captureStandaloneElement(".checkpoint-quick-add-modal", STANDALONE_FRAME_WIDTH * 2);
				const frameHeight = Math.round((STANDALONE_FRAME_WIDTH * qaModal.height) / qaModal.width);
				const framed = await renderShowcase(qaModal.png, theme, "quick-add", {
					canvasWidth: SHOWCASE_CANVAS_WIDTH,
					canvasHeight: frameHeight + STANDALONE_VERTICAL_MARGIN * 2,
					frameWidth: STANDALONE_FRAME_WIDTH,
					frameHeight,
				});
				writePng(path.join(SHOWCASE_DIR, `quick-add-${theme}.png`), framed);
			} finally {
				await browser.keys("Escape");
				await browser.waitUntil(async () => !(await browser.$(".checkpoint-quick-add-modal").isExisting()), {
					timeout: 5000,
					timeoutMsg: "Quick Add modal did not close",
				});
				await waitFrames(2);
			}
		}
	});

	it("upcoming (docs)", async function () {
		const tasks = await visibleTasksSection();
		await setSidebarVisible(true);
		await showSidebarView(tasks, "Upcoming");
		await captureAppPair("upcoming");
	});

	it("completed (docs)", async function () {
		await visibleTasksSection();
		await clickListInSidebar("Completed");
		// Expand the collapsed Completed group so all 8+ finished tasks show newest first.
		const toggle = await browser.$(".cp-tasks .cp-completed-toggle");
		if ((await toggle.isExisting()) && (await toggle.getAttribute("aria-expanded")) !== "true") {
			await toggle.click();
			await waitFrames(3);
		}
		const rowCount = await browser.execute(() => document.querySelectorAll(".cp-tasks .cp-task-row").length);
		expect(rowCount).toBeGreaterThanOrEqual(8);
		await captureAppPair("completed");
	});

	it("tags (docs)", async function () {
		await visibleTasksSection();
		await clickTagInSidebar("Home");
		await captureAppPair("tags");
	});

	it("board (docs + showcase)", async function () {
		const tasks = await visibleTasksSection();
		try {
			// Docs board (1400 x 900, sidebar hidden): Work list with 4 columns (2, 4, 3, 3).
			await clickListInSidebar("Work");
			await setLayout(tasks, "Board");
			await setSidebarVisible(false);
			await setViewportMetrics(DOCS_WIDTH, DOCS_HEIGHT);
			await waitFrames(3);

			const workCheck = await browser.execute(() => {
				const board = document.querySelector<HTMLElement>(".cp-board");
				const cols = Array.from(document.querySelectorAll<HTMLElement>(".cp-board-col"))
					.filter((c) => c.querySelector(".cp-board-col-title") !== null)
					.map((c) => ({
						title: c.querySelector(".cp-board-col-title")?.textContent?.trim() ?? "",
						cards: c.querySelectorAll(".cp-board-card").length,
						right: c.getBoundingClientRect().right,
					}));
				const headerCount = Number(document.querySelector(".cp-main-header .cp-count, .cp-main-count")?.textContent?.trim() ?? "0");
				return {
					cols,
					boardWidth: board?.getBoundingClientRect().right ?? 0,
					headerCount,
				};
			});
			expect(workCheck.cols.map((c) => [c.title, c.cards])).toEqual([
				["No section", 2],
				["Planning", 4],
				["In progress", 3],
				["Review", 3],
			]);
			for (const theme of THEMES) {
				await setTheme(theme);
				await setSidebarVisible(false);
				await setViewportMetrics(DOCS_WIDTH, DOCS_HEIGHT);
				await waitFrames(3);
				const docsRaw = await captureApp(DOCS_WIDTH, DOCS_HEIGHT);
				writePng(path.join(DOCS_DIR, `board-${theme}.png`), docsRaw);
			}

			// Showcase board (1100 x 800, sidebar hidden): Home list with 3 columns (No section, House, Garden).
			await setSidebarVisible(true);
			await clickListInSidebar("Home");
			await setLayout(tasks, "Board");
			await setSidebarVisible(false);
			await setViewportMetrics(SHOWCASE_APP_WIDTH, SHOWCASE_APP_HEIGHT);
			await waitFrames(3);

			const homeCheck = await browser.execute(() =>
				Array.from(document.querySelectorAll<HTMLElement>(".cp-board-col"))
					.filter((c) => c.querySelector(".cp-board-col-title") !== null)
					.map((c) => [c.querySelector(".cp-board-col-title")?.textContent?.trim() ?? "", c.querySelectorAll(".cp-board-card").length]),
			);
			expect(homeCheck).toEqual([
				["No section", 2],
				["House", 3],
				["Garden", 2],
			]);
			for (const theme of THEMES) {
				await setTheme(theme);
				await setSidebarVisible(false);
				await setViewportMetrics(SHOWCASE_APP_WIDTH, SHOWCASE_APP_HEIGHT);
				await waitFrames(3);
				const appRaw = await captureApp(SHOWCASE_APP_WIDTH, SHOWCASE_APP_HEIGHT);
				const framed = await renderShowcase(appRaw, theme, "board", {
					canvasWidth: SHOWCASE_CANVAS_WIDTH,
					canvasHeight: SHOWCASE_APP_CANVAS_HEIGHT,
					frameWidth: SHOWCASE_APP_WIDTH,
					frameHeight: SHOWCASE_APP_HEIGHT,
				});
				writePng(path.join(SHOWCASE_DIR, `board-${theme}.png`), framed);
			}
		} finally {
			await setSidebarVisible(true);
			await setLayout(tasks, "List");
		}
	});

	it("task-details (docs)", async function () {
		const tasks = await visibleTasksSection();
		await setSidebarVisible(true);
		await showSidebarView(tasks, "Today");
		try {
			await tasks.$(`.cp-task-row[data-task-id="${ids.tasks.report}"]`).click();
			await browser.$(".cp-details").waitForDisplayed({ timeout: 5000 });
			await browser.waitUntil(
				() => browser.execute(() => (document.querySelector(".cp-details")?.textContent ?? "").includes("Keep the summary to one page")),
				{ timeout: 5000, timeoutMsg: "Linked description note did not load in details pane" },
			);
			await waitFrames(3);
			await captureAppPair("task-details");
		} finally {
			await closeDetailsIfOpen();
		}
	});

	it("repeat (docs)", async function () {
		const tasks = await visibleTasksSection();
		await setSidebarVisible(true);
		await showSidebarView(tasks, "Today");
		try {
			await tasks.$(`.cp-task-row[data-task-id="${ids.tasks.waterPlants}"]`).click();
			await browser.$(".cp-details").waitForDisplayed({ timeout: 5000 });

			const repeatRow = browser.$('.cp-details [data-prop="repeat"]');
			if (!(await repeatRow.isDisplayed())) {
				await browser.$(".cp-details .cp-due-chip").click();
				await repeatRow.waitForDisplayed({ timeout: 5000 });
			}
			await browser.$('.cp-details [data-prop="repeat"] button').click();
			await browser.$(".cp-repeat-pop").waitForDisplayed({ timeout: 5000 });
			await browser.execute(() => {
				const pop = document.querySelector<HTMLElement>(".cp-repeat-pop");
				const custom = Array.from(pop?.querySelectorAll<HTMLElement>("button, [role='option']") ?? []).find((el) =>
					(el.textContent ?? "").includes("Custom"),
				);
				custom?.click();
			});
			await browser.waitUntil(
				() => browser.execute(() => (document.querySelector(".cp-repeat-pop")?.textContent ?? "").includes("Never ends")),
				{ timeout: 5000, timeoutMsg: "Custom repeat editor did not open" },
			);
			await waitFrames(3);
			await captureAppPair("repeat");
		} finally {
			await browser.keys("Escape");
			await waitFrames(2);
			await closeDetailsIfOpen();
		}
	});

	it("calendar (week & month docs + week showcase)", async function () {
		const cal = await visibleCalendar();
		await setSidebarVisible(true);
		await waitFrames(3);

		const weekText = await cal.getText();
		expect(weekText).toContain("Oct");
		await captureAppPair("calendar-week", { showcase: "calendar", hideSidebarInShowcase: true });

		await cal.$(".cp-segmented").$("button=Month").click();
		await browser.waitUntil(async () => await cal.$(".cp-cal-month").isExisting(), {
			timeout: 5000,
			timeoutMsg: "Calendar did not switch to Month view",
		});
		await waitFrames(3);
		await captureAppPair("calendar-month");

		await cal.$(".cp-segmented").$("button=Week").click();
		await waitFrames(2);
	});

	it("matrix (docs + showcase)", async function () {
		await visibleMatrix();
		await setSidebarVisible(true);
		await waitFrames(3);
		const quadCounts = await browser.execute(() =>
			Array.from(document.querySelectorAll<HTMLElement>(".cp-matrix-q")).map((q) => q.querySelectorAll(".cp-task-row").length),
		);
		expect(quadCounts).toHaveLength(4);
		for (const n of quadCounts) expect(n).toBeGreaterThanOrEqual(2);

		await captureAppPair("matrix", { showcase: "matrix" });
	});

	it("focus-start and focus (docs + showcase)", async function () {
		const focus = await visibleFocus();
		await setSidebarVisible(true);
		await waitFrames(3);
		await captureAppPair("focus-start");

		// Deterministic focus round: started 10:12:45 UTC, clock pinned at 10:20:00 UTC -> 17:45 remaining.
		await startFocusAt("2026-10-06T10:12:45.000Z", SCREENSHOT_NOW, ids.tasks.report, FOCUS_CONFIG);
		try {
			await browser.waitUntil(async () => (await focus.$(".cp-focus-phase").getText()).toLowerCase().includes("focus"), {
				timeout: 5000,
				timeoutMsg: "Focus timer did not show Focus phase",
			});
			await waitFrames(3);
			await captureAppPair("focus", { showcase: "focus" });
		} finally {
			await stopAndRemoveActiveFocus();
			await waitFrames(2);
		}
	});

	it("task-block (dashboard, meeting, message docs + showcase)", async function () {
		await openNoteInReadingView(BLOCK_DASHBOARD_NOTE);
		await browser.waitUntil(
			() =>
				browser.execute(() => {
					const block = document.querySelector<HTMLElement>(".workspace-leaf.mod-active .markdown-reading-view .cp-block");
					return block !== null && block.querySelectorAll(".cp-task-row").length >= 4;
				}),
			{ timeout: 10000, timeoutMsg: "Dashboard task block did not render 4+ rows" },
		);
		for (const theme of THEMES) {
			await setTheme(theme);
			await waitFrames(3);
			const docsPng = await captureNoteContent(860, 36);
			writePng(path.join(DOCS_DIR, `block-dashboard-${theme}.png`), docsPng);

			const blockEl = await captureStandaloneElement(
				".workspace-leaf.mod-active .markdown-reading-view .cp-block",
				STANDALONE_FRAME_WIDTH * 2,
				DOCS_WIDTH,
				DOCS_HEIGHT,
			);
			const frameHeight = Math.round((STANDALONE_FRAME_WIDTH * blockEl.height) / blockEl.width);
			const framed = await renderShowcase(blockEl.png, theme, "task-block", {
				canvasWidth: SHOWCASE_CANVAS_WIDTH,
				canvasHeight: frameHeight + STANDALONE_VERTICAL_MARGIN * 2,
				frameWidth: STANDALONE_FRAME_WIDTH,
				frameHeight,
			});
			writePng(path.join(SHOWCASE_DIR, `task-block-${theme}.png`), framed);
		}
		await detachMarkdownLeaves();

		await openNoteInReadingView(BLOCK_MEETING_NOTE);
		await browser.waitUntil(
			() =>
				browser.execute(() => {
					const block = document.querySelector<HTMLElement>(".workspace-leaf.mod-active .markdown-reading-view .cp-block");
					return block !== null && block.querySelectorAll(".cp-task-row").length === 3;
				}),
			{ timeout: 10000, timeoutMsg: "Meeting task block did not render 3 rows" },
		);
		for (const theme of THEMES) {
			await setTheme(theme);
			await waitFrames(3);
			const docsPng = await captureNoteContent(860, 36);
			writePng(path.join(DOCS_DIR, `block-meeting-${theme}.png`), docsPng);
		}
		await detachMarkdownLeaves();

		await openNoteInReadingView(BLOCK_ERROR_NOTE);
		await browser.waitUntil(
			() =>
				browser.execute(() => {
					const msg = document.querySelector<HTMLElement>(".workspace-leaf.mod-active .markdown-reading-view .cp-block-msg.is-error");
					return msg !== null && (msg.textContent ?? "").includes("Wrok");
				}),
			{ timeout: 10000, timeoutMsg: "Error message task block did not render" },
		);
		for (const theme of THEMES) {
			await setTheme(theme);
			await waitFrames(3);
			const docsPng = await captureNoteContent(860, 36);
			writePng(path.join(DOCS_DIR, `block-message-${theme}.png`), docsPng);
		}
		await detachMarkdownLeaves();
	});

	it("today-habits and habits (docs + showcase)", async function () {
		await seedScreenshotHabits();

		const tasks = await visibleTasksSection();
		await closeDetailsIfOpen();
		await setSidebarVisible(true);
		await setViewportMetrics(DOCS_WIDTH, DOCS_HEIGHT);
		await showSidebarView(tasks, "Today");
		await browser.$(".cp-today-habits").waitForDisplayed({ timeout: 5000 });
		await expect(tasks.$$(".cp-habit-pill")).toBeElementsArrayOfSize(4);
		await waitFrames(3);

		// Confirm all 4 habit pills sit on one single row.
		const pillSpread = await browser.execute(() => {
			const pills = Array.from(document.querySelectorAll<HTMLElement>(".cp-today-habits .cp-habit-pill"));
			const tops = pills.map((p) => Math.round(p.getBoundingClientRect().top));
			return Math.max(...tops) - Math.min(...tops);
		});
		expect(pillSpread).toBeLessThanOrEqual(2);
		await captureAppPair("today-habits");

		const habits = await visibleHabits();
		await setSidebarVisible(true);
		// Docs habits (sidebar open) and showcase habits (sidebar hidden so the 2-column layout fits 1100x800).
		await habitRow(habits, "Stretch").click();
		await browser.waitUntil(
			() => browser.execute(() => (document.querySelector(".cp-habit-detail")?.textContent ?? "").includes("Stretch")),
			{ timeout: 5000, timeoutMsg: "Stretch habit detail did not open" },
		);
		const hasAddedLater = await browser.execute(() => (document.querySelector(".cp-habit-detail")?.textContent ?? "").includes("added later"));
		expect(hasAddedLater).toBe(false);
		await captureAppPair("habits", { showcase: "habits", hideSidebarInShowcase: true });
	});

	it("settings (docs)", async function () {
		const mainWindow = await browser.getWindowHandle();
		const beforeHandles = new Set(await browser.getWindowHandles());

		await browser.executeObsidian(({ plugins }) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(plugins as any).logwell.openSettings();
		});

		let settingsWindow: string | null = null;
		await browser.waitUntil(
			async () => {
				const handles = await browser.getWindowHandles();
				const added = handles.find((h) => !beforeHandles.has(h));
				if (added !== undefined) {
					settingsWindow = added;
					return true;
				}
				return browser.execute(() => document.querySelector(".vertical-tab-content, .setting-item") !== null);
			},
			{ timeout: 5000, timeoutMsg: "Obsidian settings did not open" },
		);

		try {
			for (const theme of THEMES) {
				// Switch theme on the main window where Obsidian's API lives.
				if (settingsWindow !== null) await browser.switchToWindow(mainWindow);
				await setTheme(theme);
				if (settingsWindow !== null) await browser.switchToWindow(settingsWindow);

				await browser.execute((m) => {
					document.body.classList.toggle("theme-light", m === "light");
					document.body.classList.toggle("theme-dark", m === "dark");
				}, theme);

				await installScreenshotStyle(`
					.vertical-tabs-container {
						width: 100vw !important;
						height: 100vh !important;
						max-width: none !important;
						max-height: none !important;
						border-radius: 0 !important;
					}
					.modal-bg, .mod-settings .modal-title {
						background: transparent !important;
					}
				`);
				await setViewportMetrics(1020, 700);

				const check = await browser.execute(() => {
					const nav = document.querySelector<HTMLElement>(".vertical-tab-header");
					const active = nav?.querySelector<HTMLElement>(".vertical-tab-nav-item.is-active");
					active?.scrollIntoView({ block: "end" });
					const content = document.querySelector<HTMLElement>(".vertical-tab-content");
					if (content !== null) content.scrollTop = 0;

					const navItems = Array.from(document.querySelectorAll<HTMLElement>(".vertical-tab-nav-item")).map((el) =>
						(el.textContent ?? "").trim(),
					);
					const text = (content?.textContent ?? "") + "\n" + navItems.join("\n");
					return {
						activeLabel: active?.textContent?.trim() ?? "",
						hasUserPath: /[A-Z]:\\Users\\/i.test(text) || /\/Users\//.test(text),
					};
				});
				expect(check.activeLabel).toBe("Logwell");
				expect(check.hasUserPath).toBe(false);

				await waitFrames(3);
				const png = await captureApp(1020, 700);
				writePng(path.join(DOCS_DIR, `settings-${theme}.png`), png);
			}
		} finally {
			if (settingsWindow !== null) {
				await removeScreenshotStyle();
				await clearDeviceMetrics();
				await browser.closeWindow();
				await browser.switchToWindow(mainWindow);
			} else {
				await browser.executeObsidian(({ app }) => {
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					(app as any).setting?.close?.();
				});
			}
		}
	});
});
