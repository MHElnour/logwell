// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIONS, repeatAction } from "../../e2e-tests/limits/actions";
import { csvValues } from "../../e2e-tests/limits/csv";
import { EVERYTHING } from "../../e2e-tests/limits/generate";
import { unmountAll } from "./app-helpers";
import { call, LIMIT_MS, mountLimits as mount, NEEDS_OBSIDIAN, reportLongTasks, showEverything, SMALL } from "./limits-helpers";

const [header = [], ...rows] = csvValues(readFileSync(join(__dirname, "../limits/limits-matrix.csv"), "utf8"));
/** The smallest size the matrix has of a dimension. */
const smallest = (dimension: string): number => Math.min(...rows.filter((row) => row[header.indexOf("dimension")] === dimension).map((row) => Number(row[header.indexOf("count")])));

beforeEach(showEverything);
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("the profiler's actions on the real app", () => {
	const marks = (): string[] => performance.getEntriesByType("mark").map((m) => m.name).filter((name) => name.startsWith("logwell:"));
	afterEach(() => {
		performance.clearMarks();
		Object.assign(window, { __limitsRecording: false });
	});

	// limits-pages, limits-controls and limits-changes run them with the data of the overview. Here are those that look
	// for something in other data too, and one of each kind of measurement, as a zoom in does them.
	const cases = ACTIONS.flatMap((action) => {
		if (action.id in NEEDS_OBSIDIAN) return [];
		const dimensions = action.needs ?? (["open", "save", "today"].includes(action.id) ? [action.data.dimension] : []);
		return dimensions.filter((d) => d !== "everything").map((dimension) => ({ id: action.id, action, dimension, count: smallest(dimension) }));
	});

	it.each(cases)("$id with $dimension: two repeats from changed data, and only the action is recorded", async ({ action, dimension, count }) => {
		reportLongTasks();
		const { h, g } = await mount(dimension, count);
		for (let i = 0; i < 2; i++) {
			const taskId = g.markers.completeTaskIds[i]!;
			const statusOf = () => h.app.store.state.tasks.get(taskId)!.status;
			let recorded = 0;
			const { ms } = await repeatAction(action, call, g, {
				path: "Limits.cpbase",
				taskId,
				timeoutMs: LIMIT_MS,
				close: () => Promise.resolve(unmountAll()),
				around: async (run) => {
					recorded++;
					expect(statusOf()).toBe(action.limit === "open" || action.limit === "save" ? "open" : "completed");
					Object.assign(window, { __limitsRecording: true });
					const result = await run();
					Object.assign(window, { __limitsRecording: false });
					return result;
				},
			});
			expect(ms).toBeGreaterThan(0);
			expect(recorded).toBe(1);
			expect(statusOf()).toBe(action.limit === "open" ? "open" : "completed");
		}
		expect(marks()).toEqual(["logwell:start", "logwell:end", "logwell:start", "logwell:end"]);
	}, 60_000);

	it("marks nothing while nothing is recorded", async () => {
		await mount("tasks_total", 100);
		await call("step", "sidebar", "Inbox", LIMIT_MS);
		expect(marks()).toEqual([]);
	});
});

describe("the list of actions", () => {
	it("gives each an id of its own", () => {
		expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
	});

	it("still has every action that the tests cannot run", () => {
		expect(Object.keys(NEEDS_OBSIDIAN).filter((id) => !ACTIONS.some((a) => a.id === id))).toEqual([]);
	});

	/** The kinds a type of the app's source lists, such as `kind: "today"` or `"calendar"`. */
	const kindsIn = (file: string, type: string, item: RegExp): string[] => {
		const declared = new RegExp(`export type ${type} =([\\s\\S]*?);\\n(?!\\t)`, "u").exec(readFileSync(join(__dirname, "../../src", file), "utf8"));
		return [...(declared?.[1] ?? "").matchAll(item)].map((m) => m[1]!);
	};
	const pages = kindsIn("ui/host.ts", "SectionId", /"(\w+)"/gu);
	const views = [...kindsIn("domain/queries.ts", "ViewScope", /kind: "(\w+)"/gu), ...kindsIn("app/views.ts", "TaskView", /kind: "(\w+)"/gu)];

	it("opens every page and every view of the sidebar", () => {
		// The app starts on the tasks, so every view stands for that page.
		expect(pages).toEqual(expect.arrayContaining(["tasks", "calendar", "data"]));
		expect(views).toEqual(expect.arrayContaining(["today", "category", "trash"]));
		const { markers } = SMALL;
		const opened = ACTIONS.flatMap((action) => {
			const last = action.steps(SMALL).at(-1);
			if (last?.kind === "tag") return ["tag"];
			if (last?.kind !== "sidebar" && last?.kind !== "rail") return [];
			return [last.arg === markers.bigListName ? "category" : last.arg.toLowerCase()];
		});
		expect([...pages, ...views].filter((id) => id !== "tasks" && !opened.includes(id))).toEqual([]);
	});
});

describe("the longest stretch without a reaction", { timeout: 60_000 }, () => {
	/** Scrolls for 60 frames of 5 ms or more, with these long tasks from its start on. */
	async function scroll(): Promise<{ ms: number; stall: number }> {
		vi.stubGlobal("requestAnimationFrame", (run: (now: number) => void) => setTimeout(() => run(performance.now()), 5));
		await mount("tasks_in_one_list", 200);
		await call("step", "sidebar", "Big list", LIMIT_MS);
		return call("step", "scroll", "List", LIMIT_MS);
	}

	it.each([
		["the longest of several", [[20, 60], [100, 90]], 90],
		["cut at the start of the action", [[-30, 100]], 70],
		["none when what is inside is short", [[-30, 75]], 0],
		["none when nothing is reported", [], 0],
	] as [string, [number, number][], number][])("is %s", async (_name, tasks, expected) => {
		reportLongTasks(...tasks);
		expect(Math.abs((await scroll()).stall - expected)).toBeLessThan(5);
	});

	it("is cut at the end of the action", async () => {
		reportLongTasks([200, 60_000]);
		const { ms, stall } = await scroll();
		expect(Math.abs(stall - (ms - 200))).toBeLessThan(5);
	});

	it("is not measured for a click, and never guessed when the window reports no long tasks", async () => {
		await expect(scroll()).rejects.toThrow(/does not report long tasks/);
		await expect(call("step", "sidebar", "Inbox", LIMIT_MS)).resolves.toMatchObject({ stall: null });
	});
});

// Two whole syncs of the real app: seconds, and more while every other test file runs beside it.
describe("the sync of the profiler", { timeout: 60_000 }, () => {
	it("fails when the real client is called, also after the last sync", async () => {
		reportLongTasks();
		const { h, g, realClient } = await mount("everything", EVERYTHING.small);
		const list = g.markers.edit!.syncListId;
		await call("step", "syncSame", list, LIMIT_MS);
		await call("reset", LIMIT_MS);
		await expect(realClient.listProjects()).rejects.toThrow("the real TickTick client was called");
		expect(realClient.calls).toEqual([]);
		await expect(call("step", "syncSame", list, LIMIT_MS)).rejects.toThrow("the real TickTick client was called: listProjects");
		Object.assign(window, { app: { ...(window as unknown as { app: object }).app, workspace: { detachLeavesOfType: () => undefined, iterateRootLeaves: () => undefined } } });
		await expect(call("cleanup", LIMIT_MS)).rejects.toThrow("the real TickTick client was called: listProjects");
		// It has closed and told: closing again is quiet, so the actions after it can go on.
		await expect(call("cleanup", LIMIT_MS)).resolves.toBe(true);
		// The list is linked, and nothing else of the app's own sync was touched.
		expect([...h.app.store.state.syncLinks.values()].filter((l) => l.kind === "list").map((l) => l.logwellId)).toEqual([list]);
	});
});
