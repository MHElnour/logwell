// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { csvValues } from "../../e2e-tests/limits/csv";
import { type Generated, generateDb } from "../../e2e-tests/limits/generate";
import { type Call, measureRound, planFor } from "../../e2e-tests/limits/plan";
import { RENDERER_SRC } from "../../e2e-tests/limits/renderer";
import { LINGER_MS } from "../../src/ui/useLingering";
import { type AppHarness, appHarness } from "../app/harness";
import { mountApp } from "./app-helpers";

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
