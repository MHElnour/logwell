import { describe, expect, it } from "vitest";
import type { Action } from "../../e2e-tests/limits/actions";
import { EVERYTHING, generateDb } from "../../e2e-tests/limits/generate";
import { runOverview } from "../../e2e-tests/limits/overview";
import type { Call } from "../../e2e-tests/limits/plan";
import type { Overview } from "../../e2e-tests/limits/report";

// The rounds of the profiler's overview, on a window that is only a list of what was done in it.

const data = generateDb("everything", EVERYTHING.small, { today: "2026-10-01", zone: "Europe/Berlin", dbId: "overview-db" });
const action = (id: string, limit: Action["limit"] = "render"): Action => ({ id, name: `Name of ${id}`, limit, data: { dimension: "everything", count: 1000 }, steps: () => (limit === "open" || limit === "save" ? [] : [{ label: id, kind: id, arg: "", counted: true }]) });

interface Window {
	/** What a step takes, in ms; 10 when it is not named. */
	takes?: Record<string, number>;
	/** What a step throws. */
	breaks?: Record<string, string>;
	/** What putting back the change of a step throws. */
	stays?: Record<string, string>;
	/** What each closing throws, the first one first. */
	closings?: (string | null)[];
}

async function overview(ids: readonly Action[], repeats: number, { takes = {}, breaks = {}, stays = {}, closings = [] }: Window = {}) {
	const steps: string[] = [];
	const saved: Overview[] = [];
	let changedBy: string | null = null;
	let opened = 0;
	const call = (async (method: string, ...args: unknown[]) => {
		if (method === "open") return { ms: 10, readOnly: false };
		if (method === "save") return 10;
		if (method === "reset") {
			const error = changedBy === null ? undefined : stays[changedBy];
			changedBy = null;
			if (error !== undefined) throw new Error(error);
			return true;
		}
		const kind = args[0] as string;
		steps.push(kind);
		if (breaks[kind] !== undefined) throw new Error(breaks[kind]);
		changedBy = kind;
		return { ms: takes[kind] ?? 10, stall: null, rafFallbacks: 0 };
	}) as Call;
	const failure = await runOverview({
		actions: ids,
		data,
		dataName: "everything:1000",
		about: "about",
		repeats,
		path: "Limits.cpbase",
		timeoutMs: 1000,
		call,
		close: () => {
			const error = closings.shift() ?? null;
			return error === null ? Promise.resolve() : Promise.reject(new Error(error));
		},
		reopen: () => Promise.resolve(void opened++),
		save: (result) => saved.push(structuredClone(result)),
		log: () => undefined,
	}).catch((error: Error) => error.message);
	const last = saved.at(-1)!;
	return { steps, saved, last, opened, failure, repeats: Object.fromEntries(last.measured.map((m) => [m.id, m.plain.length])) };
}

describe("the rounds of the overview", () => {
	it("does every action once per round, opens the database apart, and saves after every round", async () => {
		const { steps, saved, repeats, last } = await overview([action("open", "open"), action("save", "save"), action("a"), action("b")], 7);
		expect(steps.slice(0, 4)).toEqual(["a", "b", "a", "b"]);
		expect(repeats).toEqual({ open: 5, save: 7, a: 7, b: 7 });
		expect(saved.slice(0, 7).map((s) => s.rounds.done)).toEqual([1, 2, 3, 4, 5, 6, 7]);
		expect(last).toMatchObject({ data: "everything:1000", rounds: { done: 7, planned: 7 }, failed: [] });
	});

	it("measures an action that took over 2 s only 3 times", async () => {
		const { repeats } = await overview([action("slow"), action("edge"), action("fast")], 6, { takes: { slow: 2001, edge: 2000 } });
		expect(repeats).toEqual({ slow: 3, edge: 6, fast: 6 });
	});

	it.each([
		["with others after it", ["a", "b"]],
		["as the last one", ["b", "a"]],
	])("blames a change that cannot be put back on the action that made it, %s", async (_name, ids) => {
		const { last, repeats, opened } = await overview(ids.map((id) => action(id)), 2, { stays: { a: "the task did not come back" } });
		expect(last.failed).toEqual([{ name: "Name of a", error: "the task did not come back" }]);
		expect(repeats).toEqual({ b: 2 });
		expect(opened).toBe(1);
	});

	it("goes on after a call of the real client, and lists the action with it", async () => {
		const called = "the real TickTick client was called: listProjects";
		const { last, repeats, failure, opened } = await overview([action("sync"), action("a")], 2, { breaks: { sync: called }, closings: [called] });
		expect(last.failed).toEqual([{ name: "Name of sync", error: called }]);
		expect(repeats).toEqual({ a: 2 });
		expect(last.rounds.done).toBe(2);
		expect([failure, opened]).toEqual([undefined, 1]);
	});

	it("never drops what a closing found", async () => {
		const called = "the real TickTick client was called: listProjects";
		const during = await overview([action("a")], 1, { breaks: { a: "timed out" }, closings: [called] });
		expect(during.last.failed).toEqual([{ name: "Name of a", error: `timed out. Then: ${called}` }]);
		const atTheEnd = await overview([action("a")], 1, { closings: [called] });
		expect(atTheEnd.last.failed).toEqual([{ name: "Closing the database", error: called }]);
		expect(atTheEnd.repeats).toEqual({ a: 1 });
	});

	it("keeps what it has when the database cannot be opened again", async () => {
		const { last, failure } = await overview([action("a"), action("b")], 3, { breaks: { b: "timed out" }, closings: ["stuck", "stuck"] });
		expect(failure).toBe("stuck");
		expect(last).toMatchObject({ rounds: { done: 0, planned: 3 }, measured: [{ id: "a" }], failed: [{ name: "Name of b" }] });
	});
});
