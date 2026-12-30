import { LONG_MS } from "./analyze";

// The renderer side of the limits harness and the profiler: plain JavaScript, installed into Obsidian's window with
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
//  - a step whose result is already on screen throws before its click: the clock would measure nothing;
//  - a step that changes data, or leaves a page as a user would not find it, puts it back in the next reset.
// The two-frame wait is a floor on every step of one to two frames of the screen: about 17 to 33 ms at 60 Hz and
// half of that at 120 Hz. Query helpers only see the visible app view, because background tabs keep hidden copies.

export const RENDERER_SRC = `
const L = {
	rafFallbacks: 0,
	/** The steps taken since the last reset that have something to put back, the oldest first. */
	leftovers: [],
	/** The step between begin() and end(). */
	running: null,
	/** The task whose menu is open. */
	menuTask: null,
	/** The sync of the opened database, once a step asked for one. */
	sync: null,
};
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

/** Watches for stretches in which the window cannot react. The function it gives says how long the longest one was between two times, 0 when none came to ${LONG_MS} ms: the browser does not report those. */
const watchStalls = () => {
	const Observer = window.PerformanceObserver;
	if (Observer === undefined || !Observer.supportedEntryTypes.includes("longtask")) throw new Error("this window does not report long tasks");
	const tasks = [];
	const observer = new Observer((list) => tasks.push(...list.getEntries()));
	observer.observe({ type: "longtask" });
	return async (from, to) => {
		// A task is reported a moment after it ended.
		await frames(2);
		tasks.push(...observer.takeRecords());
		observer.disconnect();
		// Cut to the time asked for, as analyze.ts cuts the tasks of a recording.
		const inside = tasks.map((task) => Math.min(task.startTime + task.duration, to) - Math.max(task.startTime, from));
		return Math.max(0, ...inside.filter((ms) => ms >= ${LONG_MS}));
	};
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
const session = () => plugin().session;

/** Waits until the file holds every change. flush() resolving is not enough: the write may have failed and been re-queued (isDirty). */
const written = async (timeoutMs) => {
	const { store } = session();
	const start = performance.now();
	for (let tries = 0; store.isDirty; tries++) {
		if (performance.now() - start > timeoutMs || tries > 20) throw new Error("the save did not reach the file");
		await store.flush();
	}
	if (store.readOnlyState !== null) throw new Error("the store went read-only");
};
const undoNewest = async () => {
	if ((await session().app.store.undo()) === null) throw new Error("there is no change to undo");
	await frames(2);
};

/**
 * Obsidian redraws the tab bar after a tab is detached, then shrinks a copy of each closed header out of view. So
 * while the main area has more headers than tabs, that work would still share the thread with a timed step.
 */
const closedTabsGone = () => {
	let tabs = 0;
	window.app.workspace.iterateRootLeaves(() => { tabs++; });
	return document.querySelectorAll(".mod-root .workspace-tab-header").length <= tabs;
};

const RAIL_ROOT = { Tasks: ".cp-tasks", Calendar: ".cp-calendar", Habits: ".cp-habits", Focus: ".cp-focus", Matrix: ".cp-matrix", Search: ".cp-search", Data: ".cp-data" };

/** The open note, or null. */
const noteRoot = () => Array.from(document.querySelectorAll(".workspace-leaf.mod-active .markdown-preview-view")).find(shown) || null;
/** The row of a task in the open note, else in the app. */
const rowOf = (id) => Array.from((noteRoot() || appRoot()).querySelectorAll('.cp-task-row[data-task-id="' + id + '"]')).find(shown) || null;
const pickerField = () => q(".cp-focus .cp-picker-pop input");
const countPill = (page) => textOf(q(page + " .cp-count-pill"));
const menuItem = (title) => Array.from(document.querySelectorAll(".menu .menu-item")).find((el) => textOf(el.querySelector(".menu-item-title")) === title) || null;
const typeInto = (input, text) => {
	input.value = text;
	input.dispatchEvent(new Event("input", { bubbles: true }));
};
/** The middle of an element, in whole pixels, as the pointer needs it. */
const middleOf = (el) => {
	const r = el.getBoundingClientRect();
	return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
};
const inWindow = (el) => {
	const r = el.getBoundingClientRect();
	return r.top >= 0 && r.bottom <= window.innerHeight;
};

/** A scroll step moves this far in every frame, for this many frames: a fast turn of the wheel for a second. */
const SCROLL_PX = 120;
const SCROLL_FRAMES = 60;
/** How many tasks changed at the other end before a sync with changes. */
const SYNC_CHANGES = 100;

/**
 * A sync that never leaves the computer: the TickTick of the tests (sync-fake.ts) and a second engine of the running
 * one's class. The first sync links the list, which stays linked until the database is closed. The real client is made
 * to fail and to tell, so a request to it cannot go unseen.
 */
const makeSync = async (listId) => {
	const { app, sync, tickTickApi } = session();
	const real = [];
	for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(tickTickApi))) {
		if (name === "constructor") continue;
		tickTickApi[name] = () => {
			real.push(name);
			return Promise.reject(new Error("the real TickTick client was called"));
		};
	}
	const fake = new window.__limitsFake.FakeTickTick(app.clock);
	// An answer never comes in the task that asked for it, so the window can react between two requests, as with the real one.
	fake.onCall = () => new Promise((resolve) => setTimeout(resolve, 0));
	const engine = new sync.constructor(app.store, app.tasks, app.sections, app.settings, fake);
	const project = fake.addProject("Synced list");
	const made = { engine, fake, real };
	syncedWell(await engine.applyFirstSync(listId, project.id));
	made.tasks = fake.live(project.id).filter((t) => t.status === 0).slice(0, SYNC_CHANGES).map(({ id, title }) => ({ id, title }));
	if (made.tasks.length < SYNC_CHANGES) throw new Error("the synced list has only " + made.tasks.length + " tasks");
	return made;
};
const noRealRequest = () => {
	if (L.sync !== null && L.sync.real.length > 0) throw new Error("the real TickTick client was called: " + L.sync.real.join(", "));
};
const syncedWell = (result) => {
	if (!result.ok) throw new Error("the sync failed: " + JSON.stringify(result.failures));
};
/** Sets the titles at the other end. */
const editRemote = (titleOf) => L.sync.tasks.forEach((t) => L.sync.fake.edit(t.id, { title: titleOf(t.title) }));

const syncStep = (listId, changes) => {
	let result = null;
	let failure = null;
	return {
		what: "the sync",
		smooth: true,
		async before() {
			if (L.sync === null) L.sync = await makeSync(listId);
			// What was changed here since the last sync goes out before the measured one.
			syncedWell(await L.sync.engine.sync());
			if (changes) editRemote((title) => title + " (changed)");
		},
		click: () => void L.sync.engine.sync().then((r) => { result = r; }, (e) => { failure = e; }),
		done: () => result !== null || failure !== null,
		check() {
			if (failure !== null) throw failure;
			syncedWell(result);
			noRealRequest();
			const expected = changes ? SYNC_CHANGES : 0;
			if (result.pulled !== expected || result.pushed !== 0) throw new Error("the sync took in " + result.pulled + " and sent " + result.pushed + " changes, not " + expected + " and 0");
		},
		async leave() {
			if (!changes) return;
			editRemote((title) => title);
			syncedWell(await L.sync.engine.sync());
		},
	};
};

/**
 * One step: what it clicks, looked up now, and how to tell that its result is on screen. It may also have:
 *  - before: what has to be in place first, not timed;
 *  - check: throws when the result is not the one meant;
 *  - leave: puts back what the step changed, in the next reset;
 *  - smooth: the longest stretch without a reaction is measured as well;
 *  - from and to, in place of a click: where the pointer presses and lets go, between begin() and end().
 */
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
				done: () => textOf(q(".cp-tasks .cp-main-title")) === arg && q(".cp-tasks .cp-task-list, .cp-tasks .cp-board, .cp-trash, .cp-tasks .cp-main .cp-empty-state") !== null,
			};
		}
		case "tag": {
			const btn = need(
				Array.from(appRoot().querySelectorAll(".cp-sidebar .cp-tag-row .cp-sidebar-item")).find((b) => textOf(b.querySelector(".cp-sidebar-label")) === arg),
				"tag " + arg,
			);
			return { what: "tag " + arg, click: () => btn.click(), done: () => textOf(q(".cp-tasks .cp-main-title")) === "#" + arg && q(".cp-tasks .cp-task-list") !== null };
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
			return { what: "popover " + arg, click: () => row.click(), done: () => q(".cp-more-pop .cp-opts, .cp-more-pop .cp-pop-choices") !== null };
		}
		case "focusPicker": {
			const btn = need(q(".cp-focus .cp-focus-task-button"), "the button of the Focus on card");
			return {
				what: "the task picker",
				click: () => btn.click(),
				done: () => q(".cp-focus .cp-picker-pop .cp-opt") !== null,
				async leave(timeoutMs) {
					need(pickerField(), "the field of the task picker").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
					await waitFor(() => pickerField() === null, timeoutMs, "the task picker to close");
				},
			};
		}
		// One letter in the field, which is empty. The rows that match mark it.
		case "typePicker": {
			const input = need(pickerField(), "the field of the task picker");
			return { what: "the tasks with " + arg, click: () => typeInto(input, arg), done: () => q(".cp-focus .cp-picker-pop .cp-picker-match") !== null };
		}
		case "next": {
			const btn = need(q('.cp-calendar button[aria-label="Next ' + arg + '"]'), "the button for the next " + arg);
			const title = () => textOf(q(".cp-calendar .cp-cal-title"));
			const before = title();
			return {
				what: "the next " + arg,
				click: () => btn.click(),
				done: () => title() !== before,
				async leave(timeoutMs) {
					need(q(".cp-calendar .cp-cal-today"), "the Today button").click();
					await waitFor(() => title() === before, timeoutMs, "the calendar to come back to today");
				},
			};
		}
		case "check": {
			const box = need(rowOf(arg)?.querySelector("input.cp-task-checkbox"), "the checkbox of task " + arg);
			const date = () => textOf(rowOf(arg).querySelector(".cp-meta-date"));
			const before = date();
			// A repeating task stays, with its next date. Any other is shown as completed and leaves a moment later.
			const repeats = session().app.store.state.tasks.get(arg).repeat !== null;
			return {
				what: "the completed task " + arg,
				click: () => box.click(),
				done: () => (repeats ? date() !== before : rowOf(arg).classList.contains("is-completed")),
				async leave(timeoutMs) {
					if (!repeats) await waitFor(() => rowOf(arg) === null, timeoutMs, "the completed task to leave");
					await undoNewest();
				},
			};
		}
		case "habit": {
			const box = need(q('.cp-today-habits [data-habit-id="' + arg + '"] .cp-habit-check'), "habit " + arg);
			return { what: "the check-in", click: () => box.click(), done: () => box.getAttribute("aria-pressed") === "true", leave: undoNewest };
		}
		case "rename": {
			const input = need(q(".cp-tasks .cp-details-title"), "the title in the details");
			const id = need(q(".cp-tasks .cp-task-row.is-selected"), "the selected row").dataset.taskId;
			return {
				what: "the new title",
				async before() {
					typeInto(input, arg);
					await frames(2);
				},
				// Leaving the field saves the title. The event is sent, because a window without the focus fires none.
				click: () => input.dispatchEvent(new FocusEvent("blur")),
				done: () => textOf(rowOf(id).querySelector(".cp-task-title")) === arg,
				leave: undoNewest,
			};
		}
		case "rowMenu": {
			const row = need(rowOf(arg), "task row " + arg);
			return {
				what: "the menu of task " + arg,
				click() {
					L.menuTask = arg;
					const at = middleOf(row);
					row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
				},
				done: () => menuItem("Delete") !== null,
			};
		}
		case "viewMenu": {
			const btn = need(q('.cp-tasks [aria-label="View options"]'), "the View options button");
			return { what: "the view menu", click: () => btn.click(), done: () => menuItem("Group by…") !== null };
		}
		// An item of the menu that is open.
		case "pick": {
			const item = need(menuItem(arg), "menu item " + arg);
			const row = () => rowOf(L.menuTask);
			const groups = () => Array.from(appRoot().querySelectorAll(".cp-tasks .cp-task-list [data-group-key]")).filter(shown).map((el) => el.dataset.groupKey).join();
			const groupsBefore = groups();
			const results = {
				"Group by…": { done: () => menuItem("None") !== null },
				None: { done: () => groups() !== groupsBefore },
				Date: {
					done: () => groups() !== groupsBefore,
					async leave(timeoutMs) {
						for (const [kind, title] of [["viewMenu", ""], ["pick", "Group by…"], ["pick", "None"]]) {
							await goTo(kind, title, timeoutMs);
							// A menu is ready for a click only after a timer of its own.
							await new Promise((resolve) => setTimeout(resolve, 0));
						}
					},
				},
				"Schedule for tomorrow": { done: () => row().querySelector(".cp-meta-date") !== null, leave: undoNewest },
				"Priority: high": { done: () => row().querySelector(".cp-task-checkbox.cp-pri-1") !== null, leave: undoNewest },
				Delete: { done: () => row() === null, leave: undoNewest },
			};
			return { what: "the result of " + arg, click: () => item.click(), ...need(results[arg], "what " + arg + " does") };
		}
		case "undo": {
			// The change is the step before this one, so nothing is left to put back.
			const change = need(L.leftovers[L.leftovers.length - 1], "a change to undo");
			return {
				what: "the undone change",
				click() {
					L.leftovers.pop();
					appRoot().dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
				},
				done: () => !change.done(),
			};
		}
		// The last letter of a text, with the rest in place.
		case "typeSearch": {
			const input = need(q('.cp-search input[aria-label="Search tasks, lists and habits"]'), "the search field");
			let before = null;
			return {
				what: "the results of " + arg,
				async before(timeoutMs) {
					input.focus();
					typeInto(input, arg.slice(0, -1));
					await waitFor(() => countPill(".cp-search") !== null, timeoutMs, "the results before the last letter");
					before = countPill(".cp-search");
				},
				click: () => typeInto(input, arg),
				done: () => input.value === arg && countPill(".cp-search") !== before,
				async leave(timeoutMs) {
					typeInto(input, "");
					input.blur();
					await waitFor(() => countPill(".cp-search") === null, timeoutMs, "the search to be empty");
				},
			};
		}
		case "typeTask":
		case "addTask": {
			const input = need(q(".cp-tasks .cp-add-bar .cp-qa-input"), "the add bar");
			const drawn = () => textOf(q(".cp-tasks .cp-add-bar").querySelector(".cp-qa-mirror-text"));
			const put = async (text, timeoutMs) => {
				typeInto(input, text);
				await waitFor(() => drawn() === text, timeoutMs, "the text in the add bar");
			};
			if (kind === "typeTask") {
				return {
					what: "the marks in the text",
					async before(timeoutMs) {
						input.focus();
						await put(arg.slice(0, -1), timeoutMs);
					},
					click: () => typeInto(input, arg),
					done: () => drawn() === arg,
					async leave(timeoutMs) {
						await put("", timeoutMs);
						input.blur();
					},
				};
			}
			const before = countPill(".cp-tasks");
			return {
				what: "the added task",
				before: (timeoutMs) => put(arg, timeoutMs),
				click: () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
				done: () => input.value === "" && countPill(".cp-tasks") !== before,
				leave: undoNewest,
			};
		}
		case "scroll": {
			const scrollers = Array.from(appRoot().querySelectorAll(arg === "Board" ? ".cp-tasks .cp-board-col-body" : ".cp-tasks .cp-main")).filter(shown);
			const el = need(scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight)[0], "something to scroll");
			let left = SCROLL_FRAMES;
			const turn = () => {
				el.scrollTop += SCROLL_PX;
				if (--left > 0) requestAnimationFrame(turn);
			};
			return {
				what: "the scrolled " + arg,
				smooth: true,
				click: () => void requestAnimationFrame(turn),
				done: () => left === 0,
				check() {
					if (el.scrollTop < SCROLL_PX) throw new Error("the " + arg + " did not scroll");
				},
				leave: () => {
					el.scrollTop = 0;
				},
			};
		}
		case "dragRow": {
			const rows = () => Array.from(appRoot().querySelectorAll(".cp-tasks .cp-task-row")).filter(shown);
			need(rows()[0]?.dataset.taskId === arg ? rows()[4] : null, "task " + arg + " above four others");
			return {
				what: "the moved row",
				smooth: true,
				from: () => middleOf(rows()[0]),
				to: () => middleOf(rows()[4]),
				done: () => rows()[0].dataset.taskId !== arg,
				leave: undoNewest,
			};
		}
		case "dragDay": {
			const { tasks } = session().app.store.state;
			const dayOf = (el) => el.closest(".cp-cal-cell");
			// A repeating task asks before it moves.
			const entry = need(
				Array.from(appRoot().querySelectorAll(".cp-calendar .cp-cal-cell .cp-cal-entry")).find((el) => {
					const { repeat, status, scheduled } = tasks.get(el.dataset.taskId);
					return repeat === null && status === "open" && scheduled !== null && (scheduled.date || scheduled.local.slice(0, 10)) === dayOf(el).dataset.date && inWindow(el);
				}),
				"an entry of the month to move",
			);
			const day = dayOf(entry);
			const id = entry.dataset.taskId;
			return {
				what: "the moved entry",
				smooth: true,
				from: () => middleOf(entry),
				to: () => middleOf(day.nextElementSibling || day.previousElementSibling),
				done: () => day.querySelector('[data-task-id="' + id + '"]') === null,
				leave: undoNewest,
			};
		}
		case "note": {
			const { workspace } = window.app;
			return {
				what: "the note " + arg,
				click: () => void workspace.openLinkText(arg, "", "tab", { state: { mode: "preview" } }),
				// A block is drawn when it comes into view.
				done() {
					const blocks = Array.from(noteRoot().querySelectorAll(".cp-block"));
					const inView = blocks.filter((el) => el.getBoundingClientRect().top < window.innerHeight);
					return blocks[blocks.length - 1].getBoundingClientRect().bottom >= window.innerHeight && inView.every((el) => el.querySelector(".cp-block-head") !== null);
				},
				async leave(timeoutMs) {
					for (const leaf of workspace.getLeavesOfType("markdown")) leaf.detach();
					workspace.setActiveLeaf(workspace.getLeavesOfType("checkpoint-app")[0], { focus: true });
					await waitFor(() => appRoot() !== null && closedTabsGone(), timeoutMs, "the note to close");
				},
			};
		}
		case "syncSame":
			return syncStep(arg, false);
		case "syncChanges":
			return syncStep(arg, true);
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

/** A step looked up from a quiet window, with everything it needs in place. */
const prepare = async (kind, arg, timeoutMs) => {
	// The save of a change comes a moment after it, and must not fall into a step.
	await written(timeoutMs);
	await quiet(timeoutMs);
	const s = stepFor(kind, arg);
	if (s.before !== undefined) {
		await s.before(timeoutMs);
		await written(timeoutMs);
		await quiet(timeoutMs);
	}
	let done = false;
	try { done = s.done(); } catch (e) { /* What it looks for is not there yet. */ }
	if (done) throw new Error("already on screen before the click: " + s.what);
	L.rafFallbacks = 0;
	s.stalls = s.smooth ? watchStalls() : null;
	s.t0 = startClock();
	return s;
};
const finish = async (s, timeoutMs) => {
	await waitFor(s.done, timeoutMs, s.what);
	await frames(2);
	const ms = stopClock(s.t0);
	const { rafFallbacks } = L;
	const stall = s.stalls === null ? null : await s.stalls(s.t0, s.t0 + ms);
	if (s.check !== undefined) s.check();
	if (s.leave !== undefined) L.leftovers.push(s);
	return { ms, rafFallbacks, stall };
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
		L.leftovers = [];
		try { noRealRequest(); } finally { L.sync = null; }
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
		await quiet(timeoutMs);
		const t0 = startClock();
		const r = await session().app.tasks.complete(id);
		if (r.kind !== "done") throw new Error("complete did not finish: " + r.kind);
		await written(timeoutMs);
		const ms = stopClock(t0);
		// The completed row stays in its view for a moment and then leaves with a render of its own, which must not
		// fall into the next step.
		await new Promise((resolve) => setTimeout(resolve, settleMs));
		await frames(2);
		return ms;
	},

	/**
	 * Back to where every round starts: what the steps changed put back, the Today list, no popover, no selected task,
	 * the calendar on Week. Not timed. The board and month modes are kept per view, so they are switched back where they are.
	 */
	async reset(timeoutMs) {
		// A notice of an Undo can cover what the pointer presses next.
		for (const el of document.querySelectorAll(".notice")) el.remove();
		while (L.leftovers.length > 0) await L.leftovers.pop().leave(timeoutMs);
		await written(timeoutMs);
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

	/** One timed step of stepFor. stall is null unless the step is one that has to be smooth. */
	async step(kind, arg, timeoutMs) {
		const s = await prepare(kind, arg, timeoutMs);
		s.click();
		// Preact re-renders in a microtask after the click handler.
		await Promise.resolve();
		await Promise.resolve();
		return finish(s, timeoutMs);
	},

	/** A step made with the real pointer, which only WebDriver can move: begin(), then from() and to(), then end(). */
	async begin(kind, arg, timeoutMs) {
		L.running = await prepare(kind, arg, timeoutMs);
		return true;
	},
	from: () => L.running.from(),
	to: () => L.running.to(),
	end: (timeoutMs) => finish(L.running, timeoutMs),
};
return true;
`;
