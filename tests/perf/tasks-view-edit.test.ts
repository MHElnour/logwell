// @vitest-environment happy-dom
import { createElement, render } from "preact";
import { describe, expect, it } from "vitest";
import { type TaskView, buildList, sidebarCounts } from "../../src/app/views";
import { emptyFilter } from "../../src/domain/queries";
import { type ID, INBOX_ID } from "../../src/domain/types";
import { TasksSection, initialTasksState } from "../../src/ui/TasksSection";
import { U1Host } from "../ui/app-helpers";
import { fakeLayout } from "../ui/virtual-layout";
import { countBigPasses, elapsedAsync, fastest, measured, measuredAsync, median, perfLog, tally } from "./measure";
import { LISTS, ROW, RUNS, TASKS, VIEWPORT, bigHarness, domCleanup, taskId } from "./view-edit-fixture";

// One task edit with the Tasks view open at 50,000 tasks (issue 41). The view rebuilds its list whenever the
// task map changes; with the task index, `buildList` filters only the view's candidates. This test measures the work
// one edit causes:
//   - the time of `buildList` (the open rows and the Completed group) for Inbox, Today and a list on the state
//     after an edit, and of `sidebarCounts`, with the index and without it (every task read);
//   - the number of full passes over the task map during the edit command and during the section's redraw,
//     counted by wrapping the Map iteration methods (a pass is an iteration of a map of 40,000+ entries),
//     with the source line that started each pass: the command copies the map once, the redraw reads none;
//   - how often the list's rows are put in order (`arrangeHierarchy` sorting its top-level rows): never with the index, which keeps each list's ids in sort order; once per build without it.
// Times are compared only with the same work measured in the same run (the view read through every task, the delete
// with no kept orders); the numbers are the result (CHECKPOINT_PERF_LOG=1). The pass and sort counts are exact.
//
// The whole app is not mounted: happy-dom mounting AppRoot with 50,000 tasks did not finish in minutes, so the
// redraw is measured on `TasksSection` alone (what the app re-renders per change for the visible view), with
// the real `buildList`, row memo and windowing. Redraw times in happy-dom are several times slower than in
// Chromium; the pass counts are exact.

// A view with the index is compared with the same view read through every task, measured in the same run (the fastest
// of several interleaved runs of each, so load hits both alike). Measured alone: Inbox about 0.5 of the full read
// (22,500 rows to make either way; no sort with the index), Today 0.15 (2,500 dated tasks are its candidates), a list
// 0.3, the sidebar counts 0.12. The Inbox holds half the tasks, so its only saving is the sort, which "rows ordered 0x"
// asserts exactly; on a slow CI runner its ratio has reached 1.09, so its ratio only catches a real slowdown.
const INBOX_RATIO = 1.5;
const TODAY_RATIO = 0.5;
const LIST_RATIO = 0.6;
const COUNTS_RATIO = 0.5;
// A bulk delete and its Undo with the orders kept, against the same without them.
const KEPT_RATIO = 4;
const NOISE_MS = 100;

const dom = domCleanup();

/**
 * Counts the sorts `arrangeHierarchy` makes of its top-level rows (arrays of 1,000+ tasks; its subtask
 * lists are short) while `fn` runs.
 */
async function countHierarchySorts<T>(fn: () => Promise<T> | T): Promise<{ result: T; sorts: number }> {
	const proto = Array.prototype as unknown as { sort: (...a: unknown[]) => unknown };
	const original = proto.sort;
	let sorts = 0;
	proto.sort = function (this: unknown[], ...args: unknown[]) {
		if (this.length >= 1_000 && (new Error().stack ?? "").includes("at arrangeHierarchy ")) sorts++;
		return original.apply(this, args);
	};
	try {
		return { result: await fn(), sorts };
	} finally {
		proto.sort = original;
	}
}

describe(`#41: one edit with the Tasks view at ${TASKS} tasks`, () => {
	it("times buildList for Inbox, Today and a list on the state after an edit, ordering no rows", async () => {
		const { h, lists } = await bigHarness();
		const views: { name: string; view: TaskView; text: string }[] = [
			{ name: "Inbox", view: { kind: "inbox" }, text: "" },
			// The search leaves every parent of a completed subtask out: those subtasks go to the Completed group.
			{ name: "Inbox searching", view: { kind: "inbox" }, text: "step" },
			{ name: "Today", view: { kind: "today" }, text: "" },
			{ name: "a list", view: { kind: "category", id: lists[1] as ID }, text: "" },
		];
		const ctx = h.app.queryContext();
		const index = h.app.tasks.lists;
		const times = new Map<string, number[]>();
		const scanTimes = new Map<string, number[]>();
		const rows = new Map<string, string>();
		const completed = new Map<string, number>();
		const sorts = new Map<string, number>();
		let counts: number[] = [];
		let scanCounts: number[] = [];
		for (let run = 0; run < RUNS + 1; run++) {
			// The edit command, then the view work its change triggers.
			await h.app.tasks.update(taskId(run * 1000 + 1), { title: `Edited ${run}` });
			const state = h.app.store.state;
			for (const { name, view, text } of views) {
				const { result: reference, ms: scanMs } = measured(() => buildList(state, view, ctx, emptyFilter(), text));
				const { result: list, ms } = measured(() => buildList(state, view, ctx, emptyFilter(), text, undefined, { index }));
				expect(list).toEqual(reference);
				const shown = list.groups.flatMap((g) => g.entries);
				rows.set(name, `${shown.length} rows (${shown.filter((e) => e.task.status === "completed").length} completed under a parent), ${list.completed.length} in the Completed group`);
				completed.set(name, list.completed.length);
				if (run > 0) times.set(name, [...(times.get(name) ?? []), ms]);
				if (run > 0) scanTimes.set(name, [...(scanTimes.get(name) ?? []), scanMs]);
			}
			const { result: reference, ms: scanMs } = measured(() => sidebarCounts(state, ctx));
			const { result: fromIndex, ms } = measured(() => sidebarCounts(state, ctx, index));
			expect(fromIndex).toEqual(reference);
			if (run > 0) counts = [...counts, ms];
			if (run > 0) scanCounts = [...scanCounts, scanMs];
		}
		// Outside the timed runs: the sort counter's stack reads would cost more than the sorts.
		for (const { name, view, text } of views) sorts.set(name, (await countHierarchySorts(() => buildList(h.app.store.state, view, ctx, emptyFilter(), text, undefined, { index }))).sorts);
		const report = [
			...views.map(
				({ name }) =>
					`${name} ${median(times.get(name) ?? []).toFixed(2)} ms with the index, ${median(scanTimes.get(name) ?? []).toFixed(2)} ms without (${rows.get(name)}; rows ordered ${sorts.get(name)}x)`,
			),
			`sidebar counts ${median(counts).toFixed(2)} ms with the index, ${median(scanCounts).toFixed(2)} ms without`,
		].join("; ");
		perfLog(`issue-41: buildList after one edit at ${TASKS} tasks: ${report}`);
		// The index reads only the view's candidates: the Inbox half the tasks, Today the dated tasks, a list its own.
		const state = h.app.store.state;
		expect(index.candidates(state, { kind: "inbox" })?.length, report).toBe(TASKS / 2);
		expect(index.candidates(state, { kind: "today" })?.length, report).toBe(TASKS / 20);
		expect(index.candidates(state, { kind: "category", id: lists[1] as ID })?.length, report).toBe(TASKS / LISTS);
		const ratio = (name: string) => fastest(times.get(name) ?? []) / fastest(scanTimes.get(name) ?? []);
		const ratios = `Inbox ${ratio("Inbox").toFixed(2)}, Today ${ratio("Today").toFixed(2)}, a list ${ratio("a list").toFixed(2)}, sidebar counts ${(fastest(counts) / fastest(scanCounts)).toFixed(2)} of the full read`;
		perfLog(`issue-41: fastest with the index over fastest without: ${ratios}`);
		expect(ratio("Inbox"), `${ratios}; ${report}`).toBeLessThan(INBOX_RATIO);
		expect(ratio("Today"), `${ratios}; ${report}`).toBeLessThan(TODAY_RATIO);
		expect(ratio("a list"), `${ratios}; ${report}`).toBeLessThan(LIST_RATIO);
		expect(fastest(counts) / fastest(scanCounts), `${ratios}; ${report}`).toBeLessThan(COUNTS_RATIO);
		// With the index no list sorts its rows (it walks the index's order); Today has no hierarchy.
		expect(Object.fromEntries(sorts), report).toEqual({ Inbox: 0, "Inbox searching": 0, Today: 0, "a list": 0 });
		// The Inbox and the list have completed tasks of their own; the search sends the 2,500 subtasks to the group too.
		expect(completed.get("Inbox"), report).toBe(2_500);
		expect(completed.get("Inbox searching"), report).toBe(2_500);
		expect(completed.get("a list"), report).toBe(1_250);
	}, 120_000);

	it("deletes a list of 25,000 tasks and restores it with the Inbox and the list viewed, at about the cost without kept orders", async () => {
		// Deleting a list moves its tasks to the Inbox in one event, and Undo moves them back: the index must not move
		// each task in the long orders of the Inbox and the list (that copies an array per task).
		const run = async (viewed: boolean) => {
			const { h, lists } = await bigHarness(true);
			const big = lists[0] as ID;
			const index = h.app.tasks.lists;
			const ctx = h.app.queryContext();
			const inbox: TaskView = { kind: "inbox" };
			const list: TaskView = { kind: "category", id: big };
			if (viewed) for (const view of [inbox, list]) buildList(h.app.store.state, view, ctx, emptyFilter(), "", undefined, { index });
			const deleteMs = await elapsedAsync(() => h.app.categories.delete(big));
			expect(index.verify(h.app.store.state)).toEqual([]);
			const inboxMs = await elapsedAsync(async () => buildList(h.app.store.state, inbox, ctx, emptyFilter(), "", undefined, { index }));
			const undoMs = await elapsedAsync(() => h.app.store.undo());
			expect(index.verify(h.app.store.state)).toEqual([]);
			const state = h.app.store.state;
			expect(buildList(state, list, ctx, emptyFilter(), "", undefined, { index })).toEqual(buildList(state, list, ctx, emptyFilter(), ""));
			expect(buildList(state, inbox, ctx, emptyFilter(), "", undefined, { index })).toEqual(buildList(state, inbox, ctx, emptyFilter(), ""));
			return { deleteMs, undoMs, inboxMs };
		};
		// The faster of two runs without kept orders is the cost to compare with (one slow run is a pause, not the cost).
		const [first, second] = [await run(false), await run(false)] as const;
		const plain = { deleteMs: Math.min(first.deleteMs, second.deleteMs), undoMs: Math.min(first.undoMs, second.undoMs), inboxMs: Math.min(first.inboxMs, second.inboxMs) };
		const kept = await run(true);
		const report = `delete ${kept.deleteMs.toFixed(0)} ms and Undo ${kept.undoMs.toFixed(0)} ms with the orders built (${plain.deleteMs.toFixed(0)} and ${plain.undoMs.toFixed(0)} ms without), then the Inbox ${kept.inboxMs.toFixed(0)} ms (${plain.inboxMs.toFixed(0)} ms)`;
		perfLog(`issue-41: bulk list delete at ${TASKS} tasks: ${report}`);
		// Moving 25,000 tasks one by one took about 800 ms each way, some 30 times the cost without kept orders. A flat
		// allowance covers timer noise and a collection pause in one run.
		expect(kept.deleteMs, report).toBeLessThan(plain.deleteMs * KEPT_RATIO + NOISE_MS);
		expect(kept.undoMs, report).toBeLessThan(plain.undoMs * KEPT_RATIO + NOISE_MS);
	}, 300_000);

	it("#72: the Undo of a new list checks that no task uses it through the task index, with no pass over the tasks", async () => {
		// Undo refuses to remove a list, section or tag that a task holds since the write. The tasks that hold the removed
		// list come from the task index (#215), built here by a read as the sidebar does on open.
		const { h } = await bigHarness(false);
		await h.app.categories.create("Errands");
		h.app.tasks.lists.openCount(INBOX_ID);
		const { result: undoMs, passes } = await countBigPasses(() => elapsedAsync(() => h.app.store.undo()));
		const checks = passes.filter((p) => p.includes("src/persistence/references.ts") || p.includes("src/persistence/schema.ts"));
		perfLog(`issue-72: Undo of a new list at ${TASKS} tasks: ${undoMs.toFixed(1)} ms, passes: ${tally(passes) || "none"}`);
		expect(checks, tally(passes)).toEqual([]);
	});

	it("reads Today from the index after a task is completed and saved, without building it again", async () => {
		const { h } = await bigHarness();
		const index = h.app.tasks.lists;
		const today: TaskView = { kind: "today" };
		buildList(h.app.store.state, today, h.app.queryContext(), emptyFilter(), "", undefined, { index });
		const rebuilds = index.rebuilds;
		const times: number[] = [];
		const scans: number[] = [];
		for (let run = 0; run < RUNS + 1; run++) {
			// Complete a task due today, then the save lands (a new state with the same tasks) before the view
			// redraws when the check animation ends.
			await h.app.tasks.complete(taskId(run * 20 + 1));
			const edited = h.app.store.state;
			await h.store.flush();
			expect(h.app.store.state).not.toBe(edited);
			const state = h.app.store.state;
			const ctx = h.app.queryContext();
			const { result: list, ms } = measured(() => buildList(state, today, ctx, emptyFilter(), "", undefined, { index }));
			const { result: reference, ms: scanMs } = measured(() => buildList(state, today, ctx, emptyFilter(), ""));
			expect(list).toEqual(reference);
			if (run > 0) times.push(ms);
			if (run > 0) scans.push(scanMs);
		}
		const report = `Today after complete and save: ${median(times).toFixed(2)} ms with the index, ${median(scans).toFixed(2)} ms without; index rebuilds ${index.rebuilds - rebuilds}`;
		perfLog(`issue-41: ${report}`);
		expect(index.rebuilds - rebuilds, report).toBe(0);
		expect(fastest(times) / fastest(scans), report).toBeLessThan(TODAY_RATIO);
	}, 120_000);

	for (const open of [
		{ name: "Inbox", view: { kind: "inbox" } },
		{ name: "Today", view: { kind: "today" } },
		{ name: "the date popover of the details", view: { kind: "inbox" }, selectedId: taskId(1), redrawPasses: 1 },
	] as { name: string; view: TaskView; selectedId?: ID; redrawPasses?: number }[]) {
		it(`counts the full passes over the tasks that one edit causes with ${open.name} open: the command, then the section's redraw`, async () => {
			const { h } = await bigHarness();
			const host = new U1Host(h);
			// Lists draw only the rows near the viewport (above 150 rows); happy-dom has no layout, so a fake one:
			// rows of 52 px in a 520 px scroller.
			dom.layout = fakeLayout({
				viewport: (el) => (el.classList.contains("cp-main") ? VIEWPORT : undefined),
				height: (el) => (el.classList.contains("cp-task-row") ? ROW : undefined),
			});
			const container = document.createElement("div");
			container.className = "cp-main";
			document.body.appendChild(container);
			dom.containers.push(container);
			const ui = { ...initialTasksState(), view: open.view, selectedId: open.selectedId ?? null };
			const draw = () =>
				render(
					createElement(TasksSection, {
						host,
						state: h.app.store.state,
						ctx: h.app.queryContext(),
						ui,
						setUi: () => undefined,
						visible: true,
						sidebarOpen: false,
						setSidebarOpen: () => undefined,
					}),
					container,
				);
			draw();
			await new Promise((r) => setTimeout(r, 150));
			expect(container.querySelectorAll(".cp-task-row").length).toBeGreaterThan(0);
			if (open.selectedId !== undefined) {
				for (const button of [".cp-due-chip", '[data-prop="scheduled"] .cp-prop-hit']) {
					container.querySelector<HTMLElement>(button)!.click();
					await new Promise((r) => setTimeout(r, 0));
				}
			}
			const hasPopover = () => container.querySelector(".cp-date-editor") !== null;
			expect(hasPopover()).toBe(open.selectedId !== undefined);

			const command: string[][] = [];
			const redraw: string[][] = [];
			const redrawMs: number[] = [];
			for (let run = 0; run < RUNS + 1; run++) {
				const edit = await countBigPasses(() => h.app.tasks.update(taskId(1), { title: `Edited ${run}` }));
				const { result: drawn, ms: drawnMs } = await measuredAsync(() =>
					countBigPasses(async () => {
						draw();
						await new Promise((r) => setTimeout(r, 0));
					}),
				);
				if (run > 0) {
					command.push(edit.passes);
					redraw.push(drawn.passes);
					redrawMs.push(drawnMs);
				}
			}
			// One more edit and redraw, untimed, to count how often the rows are ordered.
			await h.app.tasks.update(taskId(1), { title: `Edited ${RUNS + 1}` });
			const { sorts } = await countHierarchySorts(async () => {
				draw();
				await new Promise((r) => setTimeout(r, 0));
			});
			const commandPasses = median(command.map((p) => p.length));
			const redrawPasses = median(redraw.map((p) => p.length));
			perfLog(
				`issue-41: one edit at ${TASKS} tasks (${open.name} open): ${commandPasses} full passes in the edit command (${tally(command[0] ?? [])}); ` +
					`${redrawPasses} in the section redraw (${tally(redraw[0] ?? [])}); rows ordered ${sorts}x; redraw ${median(redrawMs).toFixed(0)} ms in happy-dom`,
			);
			expect(container.textContent).toContain(`Edited ${RUNS + 1}`);
			expect(hasPopover()).toBe(open.selectedId !== undefined);
			// The rows, the Completed group, the sidebar counts and the subtask counts read the task index, and the
			// lingering rows the store's changes since the last redraw: no pass over every task.
			// The details list the subtasks of their task with one; an open popover adds none.
			expect(redrawPasses, tally(redraw[0] ?? [])).toBe(open.redrawPasses ?? 0);
			expect(commandPasses).toBeLessThanOrEqual(20);
			// Inbox and Today sort no rows: the index keeps the order.
			expect(sorts).toBe(0);
		}, 120_000);
	}
});
