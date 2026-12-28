// The renderer side of the limits harness: plain JavaScript, installed into Obsidian's window with
// `browser.execute(RENDERER_SRC)` and called as `window.__limits.<method>(...)`. It is a string on purpose: the
// e2e runner's TypeScript transform must not touch code that runs in another process, and every timing here is
// taken with `performance.now()` in the renderer, so WebDriver round trips never count.
//
// Rules shared by every step:
//  - an action starts from a quiet window, so it does not pay for work the action before it left behind;
//  - the clock starts right before the action (a click, or `setActiveDatabase`);
//  - it stops two animation frames after the expected DOM has appeared, so the layout and the first paint of the
//    render are inside the time (the first frame callback runs before that frame is painted, the second after);
//  - a step waits at most `timeoutMs`, then throws (the harness calls that row broke);
//  - a step whose result is already on screen throws before its click: the clock would measure nothing.
// The two-frame wait is a floor on every step of one to two frames of the screen: about 17 to 33 ms at 60 Hz and
// half of that at 120 Hz. Query helpers only see the visible app view, because background tabs keep hidden copies.

export const RENDERER_SRC = `
const L = { rafFallbacks: 0 };
// The clock of every timed action. While the profiler records (record.ts), marks say where the action starts and ends.
const startClock = () => {
	if (window.__limitsRecording) performance.mark("logwell:start");
	return performance.now();
};
const stopClock = (t0) => {
	const ms = performance.now() - t0;
	if (window.__limitsRecording) performance.mark("logwell:end");
	return ms;
};
const frame = () => new Promise((resolve) => {
	let done = false;
	const finish = () => { if (!done) { done = true; resolve(); } };
	requestAnimationFrame(finish);
	// A window that is hidden stops animation frames; do not hang on it, but count it so the result is flagged.
	setTimeout(() => { if (!done) { L.rafFallbacks++; finish(); } }, 1000);
});
const frames = async (n) => { for (let i = 0; i < n; i++) await frame(); };
const shown = (el) => el !== null && el !== undefined && el.getClientRects().length > 0;
const appRoot = () => Array.from(document.querySelectorAll(".cp-app")).find(shown) || null;
const q = (sel) => {
	const root = appRoot();
	return root === null ? null : Array.from(root.querySelectorAll(sel)).find(shown) || null;
};
const textOf = (el) => (el === null ? null : (el.textContent || "").trim());
const waitFor = async (cond, timeoutMs, what) => {
	const start = performance.now();
	for (;;) {
		let ok = false;
		try { ok = !!cond(); } catch (e) { ok = false; }
		if (ok) return;
		if (performance.now() - start > timeoutMs) throw new Error("timed out after " + Math.round(performance.now() - start) + " ms waiting for " + what);
		await frame();
	}
};
const timed = async (what, timeoutMs, action, cond) => {
	const t0 = startClock();
	action();
	// Preact re-renders in a microtask after the click handler.
	await Promise.resolve();
	await Promise.resolve();
	await waitFor(cond, timeoutMs, what);
	await frames(2);
	return stopClock(t0);
};

/**
 * Waits, not timed, until the window has reacted without a stall for QUIET_MS. A stall is a gap of more than STALL_MS
 * between two timers (a timer alone can be 16 ms late on Windows), or no animation frame for LATE_FRAME_MS.
 * It sees work on the window's thread, also a chain of timers that each start within QUIET_MS of the last piece, and
 * drawing that holds up the frames. It does not see a timer that fires later than that, pieces shorter than STALL_MS,
 * or work beside the window that holds up no frame, such as a file being written.
 */
const QUIET_MS = 120;
const STALL_MS = 20;
const LATE_FRAME_MS = 50;
const quiet = async (timeoutMs) => {
	const start = performance.now();
	let since = start;
	let last = start;
	let lastFrame = start;
	let watching = true;
	const onFrame = () => {
		lastFrame = performance.now();
		if (watching) requestAnimationFrame(onFrame);
	};
	requestAnimationFrame(onFrame);
	try {
		for (;;) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			const now = performance.now();
			if (now - last > STALL_MS || now - lastFrame > LATE_FRAME_MS) since = now;
			last = now;
			if (now - since >= QUIET_MS) return;
			if (now - start > timeoutMs) throw new Error("the window did not become quiet in " + Math.round(now - start) + " ms, last frame " + Math.round(now - lastFrame) + " ms ago");
		}
	} finally {
		watching = false;
	}
};
const need = (el, what) => { if (el === null || el === undefined) throw new Error("not found: " + what); return el; };
const plugin = () => window.app.plugins.plugins.logwell;

/**
 * Obsidian redraws the tab bar after a tab is detached, then shrinks a copy of each closed header out of view. So
 * while the main area has more headers than tabs, that work would still share the thread with a timed step.
 */
const closedTabsGone = () => {
	let tabs = 0;
	window.app.workspace.iterateRootLeaves(() => { tabs++; });
	return document.querySelectorAll(".mod-root .workspace-tab-header").length <= tabs;
};

const RAIL_ROOT = { Tasks: ".cp-tasks", Calendar: ".cp-calendar", Habits: ".cp-habits", Focus: ".cp-focus", Matrix: ".cp-matrix" };

/** One view step: what it clicks, looked up now, and how to tell that its result is on screen. */
const stepFor = (kind, arg) => {
	switch (kind) {
		case "sidebar": {
			const btn = need(
				Array.from(appRoot().querySelectorAll(".cp-sidebar .cp-sidebar-item")).find((b) => textOf(b.querySelector(".cp-sidebar-label")) === arg),
				"sidebar item " + arg,
			);
			return {
				what: "view " + arg,
				click: () => btn.click(),
				done: () => textOf(q(".cp-tasks .cp-main-title")) === arg && (q(".cp-task-list") !== null || q(".cp-board") !== null),
			};
		}
		case "mode": {
			const btn = need(Array.from(appRoot().querySelectorAll(".cp-tasks .cp-segmented button")).find((b) => textOf(b) === arg), "mode button " + arg);
			return {
				what: "mode " + arg,
				click: () => btn.click(),
				done: () => btn.getAttribute("aria-pressed") === "true" && (arg === "Board" ? q(".cp-board") !== null : q(".cp-task-list") !== null),
			};
		}
		case "rail": {
			const btn = need(appRoot().querySelector('.cp-mode-bar button[aria-label="' + arg + '"], .cp-db-footer button[aria-label="' + arg + '"]'), "section button " + arg);
			const root = need(RAIL_ROOT[arg], "root of " + arg);
			return { what: "section " + arg, click: () => btn.click(), done: () => q(root) !== null };
		}
		case "cal": {
			const btn = need(Array.from(appRoot().querySelectorAll(".cp-calendar .cp-segmented button")).find((b) => textOf(b) === arg), "calendar mode " + arg);
			return {
				what: "calendar " + arg,
				click: () => btn.click(),
				done: () => btn.getAttribute("aria-pressed") === "true" && q(arg === "Month" ? ".cp-cal-month" : ".cp-cal-week") !== null,
			};
		}
		case "select": {
			const row = need(
				Array.from(appRoot().querySelectorAll('.cp-task-row[data-task-id="' + arg + '"]')).find(shown) || null,
				"task row " + arg,
			);
			return {
				what: "details of " + arg,
				click: () => row.click(),
				done: () => q('.cp-task-row.is-selected[data-task-id="' + arg + '"]') !== null && q(".cp-details-pane .cp-details:not(.cp-empty-state)") !== null,
			};
		}
		case "popoverOpen": {
			const btn = need(q('.cp-qa-tool[data-tool="more"]'), "the add bar more button");
			return { what: "more popover", click: () => btn.click(), done: () => q(".cp-more-pop") !== null };
		}
		case "popover": {
			const row = need(q('.cp-more-pop .cp-pop-row[data-row="' + arg + '"]'), "popover row " + arg);
			return { what: "popover " + arg, click: () => row.click(), done: () => q(".cp-more-pop .cp-pop-choices") !== null };
		}
		default:
			throw new Error("unknown step " + kind);
	}
};

/** Takes a step that is not timed; nothing to do when its result is on screen already. */
const goTo = async (kind, arg, timeoutMs) => {
	const s = stepFor(kind, arg);
	if (s.done()) return;
	s.click();
	await waitFor(s.done, timeoutMs, s.what);
};

window.__limits = {
	startClock,
	stopClock,

	/** Closes the database and the app tabs, so memory does not pile up between rows. */
	async cleanup(timeoutMs = 10000) {
		const p = plugin();
		window.app.workspace.detachLeavesOfType("checkpoint-app");
		await p.setActiveDatabase("");
		await waitFor(closedTabsGone, timeoutMs, "the closed tabs to leave the tab bar");
		await frames(2);
		return true;
	},

	async prepareWindow() {
		window.app.workspace.leftSplit.collapse();
		window.app.workspace.rightSplit.collapse();
		let how = "none";
		try {
			window.require("@electron/remote").getCurrentWindow().setSize(1400, 900);
			how = "electron remote";
		} catch (e) {
			how = "unavailable: " + String(e && e.message ? e.message : e);
		}
		return how;
	},

	size() {
		return { w: window.innerWidth, h: window.innerHeight };
	},

	async fileIndexed(path, timeoutMs) {
		const start = performance.now();
		while (window.app.vault.getFileByPath(path) === null) {
			if (performance.now() - start > timeoutMs) throw new Error("Obsidian did not index " + path);
			await new Promise((r) => setTimeout(r, 50));
		}
		return true;
	},

	/** open_ms: setActiveDatabase until ready() and the first rendered Today view with its rail. */
	async open(path, timeoutMs) {
		const p = plugin();
		if (appRoot() !== null) throw new Error("the app is already open before the timed open");
		await quiet(timeoutMs);
		L.rafFallbacks = 0;
		const t0 = startClock();
		await p.setActiveDatabase(path);
		const session = await p.ready();
		if (session === null || session === undefined) throw new Error("no session after ready()");
		const readyMs = performance.now() - t0;
		await p.openApp("today");
		await waitFor(
			() => q(".cp-mode-bar") !== null && textOf(q(".cp-tasks .cp-main-title")) === "Today" && q(".cp-task-list") !== null,
			timeoutMs,
			"the first rendered view",
		);
		await frames(2);
		const ms = stopClock(t0);
		const store = session.app.store;
		return {
			ms,
			readyMs,
			tasks: store.state.tasks.size,
			readOnly: store.readOnlyState !== null,
			rafFallbacks: L.rafFallbacks,
		};
	},

	/** save_ms: complete one task through the app service and wait until the file write is done. */
	async save(id, settleMs, timeoutMs) {
		const session = plugin().session;
		await quiet(timeoutMs);
		const t0 = startClock();
		const r = await session.app.tasks.complete(id);
		if (r.kind !== "done") throw new Error("complete did not finish: " + r.kind);
		// flush() resolving is not enough: the write may have failed and been re-queued (isDirty).
		for (let tries = 0; session.store.isDirty; tries++) {
			if (performance.now() - t0 > timeoutMs || tries > 20) throw new Error("the save did not reach the file");
			await session.store.flush();
		}
		if (session.store.readOnlyState !== null) throw new Error("the store went read-only");
		const ms = stopClock(t0);
		// The completed row stays in its view for a moment and then leaves with a render of its own, which must not
		// fall into the next step.
		await new Promise((resolve) => setTimeout(resolve, settleMs));
		await frames(2);
		return ms;
	},

	/**
	 * Back to where every round starts: the Today list, no popover, no selected task, the calendar on Week. Not timed.
	 * The board and month modes are kept per view, so they are switched back where they are.
	 */
	async reset(timeoutMs) {
		await goTo("rail", "Tasks", timeoutMs);
		if (q(".cp-more-pop") !== null) {
			need(q('.cp-qa-tool[data-tool="more"]'), "the add bar more button").click();
			await waitFor(() => q(".cp-more-pop") === null, timeoutMs, "the popover to close");
		}
		const close = q(".cp-tasks .cp-details-close");
		if (close !== null) {
			close.click();
			await waitFor(() => q(".cp-tasks .cp-details-pane") === null, timeoutMs, "the details to close");
		}
		if (q(".cp-tasks .cp-board") !== null) await goTo("mode", "List", timeoutMs);
		if (appRoot().querySelector(".cp-calendar .cp-cal-month") !== null) {
			await goTo("rail", "Calendar", timeoutMs);
			await goTo("cal", "Week", timeoutMs);
			await goTo("rail", "Tasks", timeoutMs);
		}
		await goTo("sidebar", "Today", timeoutMs);
		await frames(2);
		return true;
	},

	/** One timed view step. kind: sidebar | mode | rail | cal | select | popoverOpen | popover. */
	async step(kind, arg, timeoutMs) {
		await quiet(timeoutMs);
		L.rafFallbacks = 0;
		const s = stepFor(kind, arg);
		if (s.done()) throw new Error("already on screen before the click: " + s.what);
		const ms = await timed(s.what, timeoutMs, s.click, s.done);
		return { ms, rafFallbacks: L.rafFallbacks };
	},
};
return true;
`;
