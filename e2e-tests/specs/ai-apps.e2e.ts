import * as net from "node:net";
import { browser, expect } from "@wdio/globals";
import { domClick, freshDatabase } from "../helpers";

function findFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.once("error", reject);
		srv.listen(0, "127.0.0.1", () => {
			const addr = srv.address();
			const port = addr !== null && typeof addr === "object" ? addr.port : 0;
			srv.close((err) => {
				if (err) reject(err);
				else if (port <= 0) reject(new Error("Could not allocate a free loopback port."));
				else resolve(port);
			});
		});
	});
}

type SettingRowAction = "desc" | "open" | "toggle";

/** Reads or interacts with a non-heading Obsidian setting row by exact name. */
async function settingRow(name: string, action: "desc"): Promise<string | null>;
async function settingRow(name: string, action: "open" | "toggle"): Promise<boolean>;
async function settingRow(name: string, action: SettingRowAction): Promise<string | null | boolean> {
	return browser.execute(
		(target, mode) => {
			const rows = Array.from(document.querySelectorAll<HTMLElement>(".setting-item:not(.setting-item-heading)"));
			const row = rows.find((el) => el.querySelector(".setting-item-name")?.textContent?.trim() === target);
			if (mode === "desc") {
				return row?.querySelector(".setting-item-description")?.textContent?.trim() ?? null;
			}
			if (row === undefined) return false;
			if (mode === "open") {
				const targetEl = row.querySelector<HTMLElement>("button, .clickable-icon") ?? row;
				targetEl.click();
				return true;
			}
			const control = row.querySelector<HTMLElement>(".checkbox-container, input[type='checkbox']");
			if (control === null) return false;
			control.click();
			return true;
		},
		name,
		action,
	);
}

describe("AI apps settings in Obsidian", function () {
	let mainWindow = "";
	let originalPort = 27125;
	let freePort = 0;

	beforeEach(async function () {
		await freshDatabase();
		mainWindow = await browser.getWindowHandle();
		originalPort = await browser.executeObsidian(({ plugins }) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			return (plugins as any).logwell.aiApps.config.load().port as number;
		});
		freePort = await findFreePort();
		await browser.executeObsidian(async ({ plugins }, port) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const aiApps = (plugins as any).logwell.aiApps;
			aiApps.config.save({ on: false, port });
			await aiApps.syncFromStorage();
		}, freePort);
	});

	afterEach(async function () {
		const handles = await browser.getWindowHandles();
		if (handles.includes(mainWindow)) {
			await browser.switchToWindow(mainWindow);
		}
		await browser.executeObsidian(async ({ app, plugins }, port) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(app as any).setting?.close?.();
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const aiApps = (plugins as any).logwell.aiApps;
			aiApps.config.save({ on: false, port });
			await aiApps.syncFromStorage();
		}, originalPort);
		for (const handle of await browser.getWindowHandles()) {
			if (handle !== mainWindow) {
				await browser.switchToWindow(handle);
				await browser.closeWindow();
			}
		}
		const remaining = await browser.getWindowHandles();
		if (remaining.includes(mainWindow)) {
			await browser.switchToWindow(mainWindow);
		}
	});

	it("opens the AI apps settings page, turns the connection on and turns it off", async function () {
		const beforeHandles = new Set(await browser.getWindowHandles());

		await browser.executeObsidian(({ plugins }) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(plugins as any).logwell.openSettings();
		});

		// Obsidian 1.16 opens settings in a window of its own; older builds open a modal in the main window.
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
			{ timeout: 5000, timeoutMsg: "Obsidian settings did not open." },
		);

		if (settingsWindow !== null) {
			await browser.switchToWindow(settingsWindow);
		}

		await browser.waitUntil(async () => (await settingRow("AI apps", "desc")) !== null, {
			timeout: 5000,
			timeoutMsg: "The AI apps settings row did not appear.",
		});

		if (!(await settingRow("AI apps", "open"))) {
			throw new Error("Could not open the AI apps settings page.");
		}

		await browser.waitUntil(async () => (await settingRow("Allow AI apps on this computer", "desc")) !== null, {
			timeout: 5000,
			timeoutMsg: "The AI apps page did not open.",
		});
		expect(await settingRow("Allow AI apps on this computer", "desc")).toContain("Off. Nothing can connect.");

		if (!(await settingRow("Allow AI apps on this computer", "toggle"))) {
			throw new Error('Could not find toggle for setting "Allow AI apps on this computer".');
		}

		await browser.waitUntil(
			async () => {
				const desc = await settingRow("Allow AI apps on this computer", "desc");
				return desc !== null && desc.includes(`On at 127.0.0.1:${freePort}, for this computer only.`);
			},
			{ timeout: 5000, timeoutMsg: "The AI apps page did not report the server as on." },
		);

		// On first switch-on with no keys, the New access key modal may open; dismiss it if present.
		const newKeyDialog = browser.$(".cp-settings-dialog");
		if (await newKeyDialog.isExisting()) {
			const cancelBtn = newKeyDialog.$("button=Cancel");
			if (await cancelBtn.isExisting()) {
				await domClick(cancelBtn);
			} else {
				const closeBtn = newKeyDialog.$(".modal-close-button, .modal-header-button");
				if (await closeBtn.isExisting()) await domClick(closeBtn);
			}
		}

		if (!(await settingRow("Allow AI apps on this computer", "toggle"))) {
			throw new Error('Could not find toggle for setting "Allow AI apps on this computer".');
		}
		await browser.waitUntil(
			async () => {
				const desc = await settingRow("Allow AI apps on this computer", "desc");
				return desc !== null && desc.includes("Off. Nothing can connect.");
			},
			{ timeout: 5000, timeoutMsg: "The AI apps page did not report the server as off." },
		);
	});
});
