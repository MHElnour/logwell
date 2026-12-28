// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIONS, repeatAction } from "../../e2e-tests/limits/actions";
import { csvValues } from "../../e2e-tests/limits/csv";
import { type Generated, generateDb } from "../../e2e-tests/limits/generate";
import { type Call, measureRound, planFor } from "../../e2e-tests/limits/plan";
import { RENDERER_SRC } from "../../e2e-tests/limits/renderer";
import { LINGER_MS } from "../../src/ui/useLingering";
import { type AppHarness, appHarness } from "../app/harness";
import { mountApp, unmountAll } from "./app-helpers";

// The renderer side of the limits harness is a string that no type check sees. Here it runs against the real app, so a
// selector that no longer matches, or a step that starts on its own result, fails without opening Obsidian.

// The day of the app harness's clock, so the generated Today view has rows.
const TODAY = "2026-10-01";
const LIMIT_MS = 5000;

const [header = [], ...rows] = csvValues(readFileSync(join(__dirname, "../limits/limits-matrix.csv"), "utf8"));
const at = (row: string[], name: string): string => row[header.indexOf(name)] ?? "";
/** The first, and so smallest, row of each different views_to_check (a later entry of a Map wins, hence the reverse). */
const plans = [...new Map([...rows].reverse().map((r) => [at(r, "views_to_check"), { views: at(r, "views_to_check"), dimension: at(r, "dimension"), count: Number(at(r, "count")) }])).values()];

/** The renderer as `browser.execute` runs it: the body of a function. Throws when it does not parse. */
const renderer = (): Script => new Script(`(function () {${RENDERER_SRC}})()`);

const call: Call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
	const methods = (window as unknown as { __limits: Record<string, (...a: unknown[]) => unknown> }).__limits;
	return (await methods[method]!(...args)) as T;
};

beforeEach(() => {
	// happy-dom lays nothing out: an element counts as shown unless it, or a parent, is hidden.
	vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
		return (this.closest("[hidden]") === null ? [{}] : []) as unknown as DOMRectList;
	});
});
afterEach(() => vi.restoreAllMocks());

async function mount(dimension: string, count: number): Promise<{ h: AppHarness; g: Generated }> {
	const g = generateDb(dimension, count, { today: TODAY, zone: "Europe/Berlin", dbId: "limits-renderer-db" });
	const h = await appHarness({ initial: g.text });
	await mountApp({}, { harness: h });
	Object.assign(window, { app: { plugins: { plugins: { logwell: { session: { app: h.app, store: h.store } } } } } });
	renderer().runInThisContext();
	return { h, g };
}

const has = (selector: string): boolean => document.querySelector(selector) !== null;
const tasksTitle = (): string | null | undefined => document.querySelector(".cp-tasks .cp-main-title")?.textContent;

function expectStartingView(): void {
	expect(document.querySelector(".cp-tasks")!.closest("[hidden]")).toBeNull();
	expect(tasksTitle()).toBe("Today");
	expect(has(".cp-tasks .cp-board")).toBe(false);
	expect(has(".cp-details-pane")).toBe(false);
	expect(has(".cp-more-pop")).toBe(false);
	expect(has(".cp-calendar .cp-cal-week")).toBe(true);
	expect(has(".cp-calendar .cp-cal-month")).toBe(false);
}

describe("the limits renderer on the real app", () => {
	it("is JavaScript that parses", () => {
		expect(renderer).not.toThrow();
	});

	it.each(plans)("$views: two rounds in a row, and no timed step starts on its own result", async ({ views, dimension, count }) => {
		const { h, g } = await mount(dimension, count);
		const steps = planFor(views, g);
		// The harness keeps a view's times by its label.
		expect(new Set(steps.map((s) => s.label)).size).toBe(steps.length);
		const seen: string[] = [];
		const saved: string[] = [];
		for (let round = 0; round < 2; round++) {
			const id = g.markers.completeTaskIds[round]!;
			await measureRound(call, steps, id, () => LIMIT_MS, {
				save: () => {
					expectStartingView();
					saved.push(h.app.store.state.tasks.get(id)!.status);
				},
				step: (step) => void seen.push(step.label),
			});
		}
		expect(saved).toEqual(["completed", "completed"]);
		expect(seen).toEqual([...steps, ...steps].map((s) => s.label));
		await call("reset", LIMIT_MS);
		expectStartingView();
	}, 60_000);

	it("throws for a step whose result is already on screen", async () => {
		await mount("tasks_total", 100);
		await expect(call("step", "sidebar", "Today", LIMIT_MS)).rejects.toThrow(/already on screen/);
		await call("step", "sidebar", "Inbox", LIMIT_MS);
		await expect(call("step", "sidebar", "Inbox", LIMIT_MS)).rejects.toThrow(/already on screen/);
		await expect(call("open", "Limits.cpbase", LIMIT_MS)).rejects.toThrow(/already open/);
	});

	it("waits for the just-completed row to leave before a save returns", async () => {
		const { h, g } = await mount("tasks_total", 100);
		// A task the harness completes that Today shows.
		const id = g.markers.completeTaskIds.find((x) => has(`.cp-tasks .cp-task-row[data-task-id="${x}"]`))!;
		await call("save", id, LINGER_MS, LIMIT_MS);
		expect(h.app.store.state.tasks.get(id)!.status).toBe("completed");
		expect(has(".is-just-completed")).toBe(false);
		expect(has(`.cp-tasks .cp-task-row[data-task-id="${id}"]`)).toBe(false);
	});
});

describe("the limits renderer's quiet start", () => {
	/** Work left behind: each piece blocks the window, and starts the next with a timer. Tells how many are to come. */
	function leaveWork(pieces: number): () => number {
		let left = pieces;
		const piece = (): void => {
			const start = performance.now();
			while (performance.now() - start < 60);
			if (--left > 0) window.setTimeout(piece, 50);
		};
		window.setTimeout(piece, 50);
		return () => left;
	}

	it("an open does not contain the work left behind", async () => {
		const setActiveDatabase = vi.fn(() => Promise.reject(new Error(`opened with ${left()} pieces to come`)));
		Object.assign(window, { app: { plugins: { plugins: { logwell: { setActiveDatabase } } } } });
		renderer().runInThisContext();
		const left = leaveWork(3);
		await expect(call("open", "Limits.cpbase", LIMIT_MS)).rejects.toThrow("opened with 0 pieces to come");
	});

	it("a save does not contain the work left behind", async () => {
		const { h, g } = await mount("tasks_total", 100);
		const complete = vi.spyOn(h.app.tasks, "complete");
		const left = leaveWork(3);
		let atStart = -1;
		complete.mockImplementation(() => {
			atStart = left();
			return Promise.reject(new Error("stop here"));
		});
		await expect(call("save", g.markers.completeTaskIds[0]!, 0, LIMIT_MS)).rejects.toThrow("stop here");
		expect(atStart).toBe(0);
	});

	it("a step does not contain the work left behind", async () => {
		await mount("tasks_total", 100);
		const left = leaveWork(3);
		let atClick = -1;
		document.addEventListener("click", () => (atClick = left()), { capture: true, once: true });
		await call("step", "sidebar", "Inbox", LIMIT_MS);
		expect(atClick).toBe(0);
	});

	it("fails instead of measuring when the window stays busy", async () => {
		await mount("tasks_total", 100);
		const left = leaveWork(8);
		await expect(call("step", "sidebar", "Inbox", 300)).rejects.toThrow(/did not become quiet/);
		expect(tasksTitle()).toBe("Today");
		await vi.waitFor(() => expect(left()).toBe(0), LIMIT_MS);
	});
});

describe("the profiler's actions on the real app", () => {
	const marks = (): string[] => performance.getEntriesByType("mark").map((m) => m.name).filter((name) => name.startsWith("logwell:"));
	afterEach(() => {
		performance.clearMarks();
		Object.assign(window, { __limitsRecording: false });
	});

	it("each has an id of its own", () => {
		expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
	});

	/** The smallest size of every dimension the action allows, its own one first. */
	const cases = ACTIONS.flatMap((action) => {
		const dimensions = new Set([action.data.dimension, ...(action.needs ?? [])]);
		return [...dimensions].map((dimension) => ({ id: action.id, action, dimension, count: Math.min(...rows.filter((row) => at(row, "dimension") === dimension).map((row) => Number(at(row, "count")))) }));
	});

	it.each(cases)("$id with $dimension: two repeats from changed data, and only the action is recorded", async ({ action, dimension, count }) => {
		const { h, g } = await mount(dimension, count);
		// What opening asks of Obsidian: the app leaves the window, and comes back with the database.
		const plugin = { session: { app: h.app, store: h.store }, setActiveDatabase: () => Promise.resolve(), ready: () => Promise.resolve(plugin.session), openApp: () => mountApp({}, { harness: h }) };
		Object.assign(window, { app: { plugins: { plugins: { logwell: plugin } } } });
		for (let i = 0; i < 2; i++) {
			const taskId = g.markers.completeTaskIds[i]!;
			let recorded = 0;
			const ms = await repeatAction(action, call, g, {
				path: "Limits.cpbase",
				taskId,
				timeoutMs: LIMIT_MS,
				close: () => Promise.resolve(unmountAll()),
				around: async (run) => {
					recorded++;
					expect(h.app.store.state.tasks.get(taskId)!.status).toBe(action.limit === "render" ? "completed" : "open");
					Object.assign(window, { __limitsRecording: true });
					const result = await run();
					Object.assign(window, { __limitsRecording: false });
					return result;
				},
			});
			expect(ms).toBeGreaterThan(0);
			expect(recorded).toBe(1);
			expect(h.app.store.state.tasks.get(taskId)!.status).toBe(action.limit === "open" ? "open" : "completed");
		}
		expect(marks()).toEqual(["logwell:start", "logwell:end", "logwell:start", "logwell:end"]);
	}, 60_000);

	it("marks nothing while nothing is recorded", async () => {
		await mount("tasks_total", 100);
		await call("step", "sidebar", "Inbox", LIMIT_MS);
		expect(marks()).toEqual([]);
	});
});

describe("the limits renderer's cleanup", () => {
	const TIMEOUT_MS = 2000;

	/** A main area with one tab left in the workspace and `closing` headers Obsidian has not removed yet. */
	function tabBar(closing: number): HTMLElement[] {
		const header = (parent: Element): HTMLElement => {
			const el = parent.appendChild(document.createElement("div"));
			el.className = "workspace-tab-header";
			return el;
		};
		const split = (cls: string): HTMLElement => {
			const el = document.body.appendChild(document.createElement("div"));
			el.className = `limits-split ${cls}`;
			return el;
		};
		const main = split("mod-root");
		header(main);
		// A sidebar tab is not a tab of the main area.
		header(split("mod-left-split"));
		Object.assign(window, {
			app: {
				plugins: { plugins: { logwell: { setActiveDatabase: () => Promise.resolve() } } },
				workspace: { detachLeavesOfType: () => undefined, iterateRootLeaves: (cb: () => void) => cb() },
			},
		});
		renderer().runInThisContext();
		return Array.from({ length: closing }, () => header(main));
	}

	afterEach(() => document.querySelectorAll(".limits-split").forEach((el) => el.remove()));

	it("waits until every closed tab's header is gone", async () => {
		const closing = tabBar(2);
		let done = false;
		const cleanup = call("cleanup", TIMEOUT_MS).then(() => (done = true));
		for (const header of closing) {
			await new Promise((resolve) => setTimeout(resolve, 60));
			expect(done).toBe(false);
			header.remove();
		}
		await cleanup;
		expect(done).toBe(true);
	});

	it("fails when a closed tab's header stays", async () => {
		tabBar(1);
		await expect(call("cleanup", 50)).rejects.toThrow(/waiting for the closed tabs to leave the tab bar/);
	});
});
