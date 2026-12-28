// Focus in the real app.
// Tasks are seeded through the app services. Every DOM read is scoped to the visible Focus section or
// Tasks section (background tabs keep hidden copies).
//
// Time: the plugin's clock is one shared object (`session.app.clock`), so the specs move it forward in
// steps of at most 20 s and call `focus.tick()` after each step. A bigger jump would be read as a sleep
// and open the recovery prompt. The recovery test is different on purpose: a reload cannot keep a patched
// clock (the bundle is evaluated again), so that test writes a stale active timer into local storage
// while the plugin is disabled and then enables it.
import { browser, expect } from "@wdio/globals";
import { appToday, createTask, domClick, freshDatabase, pickMenuItem, restoreMenus, seedFocusSession, useDomMenus, visibleFocus, visibleTasksSection } from "../helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface RecordRead {
	id: string;
	taskId: string | null;
	status: string;
	splitFrom: string | null;
	focusedSec: number;
	gaps: string[];
}

const CONFIG = { rounds: 1, focusSec: 60, breakSec: 60, longBreakSec: 60 };

/**
 * Moves the plugin clock forward by `seconds`, in steps, ticking the focus service after each.
 * The plugin's own 1 s heartbeat keeps running on the patched clock; its ticks only add real
 * milliseconds to the offset clock, never a gap larger than the 20 s steps.
 */
async function advanceClock(seconds: number): Promise<void> {
	await browser.executeObsidian(async ({ plugins }, secs) => {
		const app = (plugins as any).logwell.session.app;
		const w = window as any;
		w.__cpClock ??= { original: app.clock.now, offset: 0 };
		const state = w.__cpClock;
		let left = secs;
		while (left > 0) {
			const step = Math.min(left, 20);
			state.offset += step * 1000;
			app.clock.now = () => new Date(state.original.call(app.clock).getTime() + state.offset);
			await app.focus.tick();
			left -= step;
		}
	}, seconds);
}

/** Records the moments the focus service reports (focus-start, break-start, set-done). */
async function recordMoments(): Promise<void> {
	await browser.executeObsidian(({ plugins }) => {
		const w = window as any;
		w.__cpMoments = [] as string[];
		w.__cpMomentsOff?.();
		w.__cpMomentsOff = (plugins as any).logwell.session.app.focus.bus.on("moment", (m: string) => w.__cpMoments.push(m));
	});
}

async function moments(): Promise<string[]> {
	return browser.executeObsidian(() => [...((window as any).__cpMoments ?? [])] as string[]);
}

async function startSet(taskId: string | null, config = CONFIG): Promise<void> {
	await browser.executeObsidian(
		async ({ plugins }, cfg, id) => {
			const r = await (plugins as any).logwell.session.app.focus.start(cfg, id);
			if (r.kind !== "started") throw new Error("focus did not start");
		},
		config,
		taskId,
	);
}

async function records(): Promise<RecordRead[]> {
	return browser.executeObsidian(({ plugins }) => {
		const app = (plugins as any).logwell.session.app;
		const out = [...app.store.state.focusSessions.values()].map((s: any) => ({
			id: s.id as string,
			taskId: s.taskId as string | null,
			status: s.status as string,
			splitFrom: s.splitFrom as string | null,
			focusedSec: Math.round(
				(s.segments.reduce((sum: number, g: any) => sum + Date.parse(g.end) - Date.parse(g.start), 0) +
					s.unobserved.filter((g: any) => g.resolution === "included").reduce((sum: number, g: any) => sum + Date.parse(g.end) - Date.parse(g.start), 0)) /
					1000,
			),
			gaps: s.unobserved.map((g: any) => g.resolution as string),
			startedAt: s.startedAt as string,
		}));
		out.sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
		return out;
	}) as Promise<RecordRead[]>;
}

async function timerState(): Promise<{ phase: string; state: string; round: number; taskId: string | null; splitFrom: string | null; needsRecovery: boolean } | null> {
	return browser.executeObsidian(({ plugins }) => {
		const t = (plugins as any).logwell.session.app.focus.timer();
		return t === null ? null : { phase: t.phase, state: t.state, round: t.round, taskId: t.taskId, splitFrom: t.splitFrom, needsRecovery: t.needsRecovery };
	});
}

/** Clicks a stepper button of the set settings ("Increase rounds"); a control, so it is found by its aria-label. */
async function stepSetting(focus: WebdriverIO.Element, label: string, times: number): Promise<void> {
	for (let i = 0; i < times; i++) await focus.$(`.cp-focus-settings button[aria-label="${label}"]`).click();
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** Clicks a modal button by its text with the DOM, so a floating notice cannot cover it. */
async function clickModalButton(text: string): Promise<void> {
	await browser.waitUntil(
		() =>
			browser.execute((t) => {
				const button = Array.from(document.querySelectorAll<HTMLElement>(".modal button")).find((b) => b.textContent?.trim() === t);
				if (button === undefined) return false;
				button.click();
				return true;
			}, text),
		{ timeout: 5000, timeoutMsg: `no modal button "${text}"` },
	);
}

describe("Focus", function () {
	// The round menu is an Obsidian Menu. On macOS it is native by default (no DOM to click), so the specs
	// ask for the DOM menu for the whole run.
	let wasNative: boolean | undefined;

	before(async function () {
		wasNative = await useDomMenus();
	});

	after(async function () {
		await restoreMenus(wasNative);
	});

	beforeEach(async function () {
		await freshDatabase();
	});

	it("a one-round set with a one-minute focus finishes: one record, a chip on the task, no break", async function () {
		const today = await appToday();
		const taskId = await createTask("Write chapter", { scheduled: { kind: "date", date: today } });
		await recordMoments();
		const focus = await visibleFocus();

		// The defaults are 4 rounds of 25 minutes: 3 steps down to one round; 4 steps of 5 and 4 of 1 down to one minute.
		await stepSetting(focus, "Decrease rounds", 3);
		await stepSetting(focus, "Decrease focus", 8);
		await focus.$(".cp-focus-task-button").click();
		await focus.$(`.cp-picker-pop [role="option"][id$="-option-${taskId}"]`).click();
		await focus.$("button=Start focus").click();

		await browser.waitUntil(async () => (await timerState()) !== null, { timeout: 5000, timeoutMsg: "the set did not start" });
		await expect(focus.$(".cp-focus-phase")).toHaveText("Focus", { ignoreCase: true });
		await expect(focus.$(".cp-focus-round")).toHaveText("Round 1 of 1", { ignoreCase: true });
		// The settings give way to a static summary line while the set runs.
		await expect(focus.$(".cp-focus-settings")).not.toExist();
		await expect(focus.$(".cp-focus-setline")).toHaveText("1 round · 1m focus · 5m break");

		await advanceClock(61);

		await expect(focus.$(".cp-focus-summary")).toBeDisplayed();
		expect(tidy(await focus.$(".cp-focus-summary").getText())).toContain("1 round · 1m focused");
		expect(await timerState()).toBeNull();
		// The set ends by itself: the last round has no break.
		expect(await moments()).toEqual(["focus-start", "set-done"]);

		const saved = await records();
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ taskId, status: "completed", focusedSec: 60 });
		await expect(focus.$(".cp-focus-set .cp-focus-set-name")).toHaveText("Write chapter");

		const tasks = await visibleTasksSection();
		const chip = tasks.$(`.cp-task-row[data-task-id="${taskId}"] .cp-meta-focus`);
		await chip.waitForExist({ timeout: 5000, timeoutMsg: "no focus chip on the task row" });
		await expect(chip).toHaveText(expect.stringContaining("1m"));
	});

	it("#4: a round gets a subtask from the task picker its menu opens, and Escape in that picker changes nothing", async function () {
		const report = await createTask("Quarterly report");
		const subtask = await createTask("Collect the numbers", { parentId: report });
		const today = await appToday();
		const [start, end] = [`${today}T08:00:00.000Z`, `${today}T08:25:00.000Z`];
		await seedFocusSession({
			id: "f0c00000-0000-4000-8000-000000000001",
			deviceId: "test-device",
			taskId: null,
			taskTitleSnapshot: "",
			plannedSec: 1500,
			status: "completed",
			segments: [{ start, end }],
			unobserved: [],
			splitFrom: null,
			setId: "50c00000-0000-4000-8000-000000000001",
			setRounds: 1,
			setRound: 1,
			startedAt: start,
			endedAt: end,
			finalizedAt: end,
		});
		const focus = await visibleFocus();
		await focus.$(".cp-focus-set-head").click();
		const more = focus.$(".cp-focus-rec .cp-focus-round-more");
		await more.waitForExist({ timeout: 5000, timeoutMsg: "the set did not open" });
		const picker = focus.$(".cp-focus-rec > .cp-picker-pop");
		/** Picks an item of the round's menu, and waits for the picker with the focus in its field. */
		const openPicker = async (item: string) => {
			// With the DOM: the button is invisible until the pointer is on the round, and a notice can lie over it.
			await domClick(more);
			await pickMenuItem(item);
			await picker.waitForDisplayed({ timeout: 5000, timeoutMsg: "the task picker did not open" });
			await browser.$(".menu").waitForExist({ reverse: true, timeout: 5000, timeoutMsg: "the menu stayed open" });
			// Nothing the menu does after it closed may close the picker.
			await browser.pause(500);
			await expect(picker).toBeDisplayed();
			await expect(picker.$('input[role="combobox"]')).toBeFocused();
		};
		const waitClosed = () => picker.waitForExist({ reverse: true, timeout: 5000, timeoutMsg: "the task picker stayed open" });

		await openPicker("Assign to task…");
		await picker.$(`[role="option"][id$="-option-${subtask}"]`).click();
		await waitClosed();
		await browser.waitUntil(async () => (await records())[0]?.taskId === subtask, { timeout: 5000, timeoutMsg: "the record did not get the subtask" });
		await expect(more).toBeFocused();

		const before = await records();
		await openPicker("Change task…");
		await browser.keys("Escape");
		await waitClosed();
		expect(await records()).toEqual(before);
		await expect(more).toBeFocused();
	});

	it("reloading the plugin while a focus runs asks what to do with the gap; Finish keeps it pending, Include counts it", async function () {
		const taskId = await createTask("Long job");
		await startSet(taskId, { rounds: 1, focusSec: 1500, breakSec: 300, longBreakSec: 900 });
		// "Obsidian was closed": disable the plugin, age the stored timer by 13 minutes (3 focused, then
		// 10 unobserved), enable it again.
		await browser.executeObsidian(async ({ app, plugins }) => {
			const plugin = (plugins as any).logwell;
			const parse = plugin.session.app.focus.constructor.parseTimer as (raw: unknown) => unknown;
			const key = `logwell-active-timer-${plugin.session.store.data.meta.dbId}`;
			await (app as any).plugins.disablePlugin("logwell");
			const raw = (app as any).loadLocalStorage(key);
			const timer = typeof raw === "string" ? JSON.parse(raw) : raw;
			const shift = (iso: string, ms: number) => new Date(Date.parse(iso) - ms).toISOString();
			const aged = 13 * 60_000;
			timer.startedAt = shift(timer.startedAt, aged);
			timer.segments = timer.segments.map((s: any) => ({ start: shift(s.start, aged), end: s.end === null ? null : shift(s.end, aged) }));
			timer.unobserved = timer.unobserved.map((g: any) => ({ ...g, start: shift(g.start, aged), end: shift(g.end, aged) }));
			timer.lastHeartbeat = shift(timer.lastHeartbeat, 10 * 60_000);
			// The aged JSON must still be a timer the plugin accepts, or the test would pass for the wrong reason.
			if (parse(timer) === null) throw new Error("the aged timer is not readable");
			(app as any).saveLocalStorage(key, timer);
			await (app as any).plugins.enablePlugin("logwell");
		});
		await browser.waitUntil(
			() => browser.executeObsidian(({ plugins }) => (plugins as any).logwell?.session?.app?.focus.timer()?.needsRecovery === true),
			{ timeout: 10000, timeoutMsg: "the recovered timer did not wait for an answer" },
		);

		// Dismiss the prompt; the banner on the Focus page still offers the choice.
		await clickModalButton("Decide later");
		const focus = await visibleFocus();
		const banner = focus.$(".cp-focus-banner");
		await expect(banner).toBeDisplayed();
		expect(await banner.getText()).toContain("10m");
		expect(await records()).toHaveLength(0);

		// One pending gap, and still no record.
		const gapsBefore = await browser.executeObsidian(({ plugins }) => (plugins as any).logwell.session.app.focus.timer().unobserved.length as number);
		expect(gapsBefore).toBe(1);

		await banner.$("button=Finish and save").click();
		await browser.waitUntil(async () => (await records()).length === 1, { timeout: 5000, timeoutMsg: "no record after Finish" });
		const [rec] = await records();
		expect(rec).toMatchObject({ status: "recovered", taskId, focusedSec: 180, gaps: ["pending"] });
		expect(await timerState()).toBeNull();

		// The set was the running one, so it is expected open; the guard keeps this spec about recovery.
		const head = focus.$(".cp-focus-set-head");
		if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
		await expect(focus.$(".cp-focus-rec .cp-focus-round-time")).toHaveText("3m");
		await focus.$(".cp-focus-gap").$("button=Include").click();
		await browser.waitUntil(async () => (await records())[0]?.gaps[0] === "included", { timeout: 5000 });
		await expect(focus.$(".cp-focus-rec .cp-focus-round-time")).toHaveText("13m");
		expect((await records())[0]!.focusedSec).toBeGreaterThanOrEqual(780);
	});
});
