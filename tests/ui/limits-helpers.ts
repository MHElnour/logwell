import { Script } from "node:vm";
import { expect, vi } from "vitest";
import { type Action, ACTIONS, type Around, repeatAction } from "../../e2e-tests/limits/actions";
import { EVERYTHING, type Generated, generateDb } from "../../e2e-tests/limits/generate";
import type { Call } from "../../e2e-tests/limits/plan";
import { RENDERER_SRC } from "../../e2e-tests/limits/renderer";
import { SyncService } from "../../src/app/SyncService";
import type { MenuSpec } from "../../src/ui/host";
import { FakeTickTick } from "../app/fake-ticktick";
import { type AppHarness, appHarness } from "../app/harness";
import { mountApp, U1Host, unmountAll } from "./app-helpers";

// The renderer side of the limits harness and the profiler, on the real app without Obsidian. It is a string that no
// type check sees, so a selector that no longer matches, or a step that starts on its own result, fails here.

// The day of the app harness's clock, so the generated Today view has rows.
const OPTIONS = { today: "2026-10-01", zone: "Europe/Berlin", dbId: "limits-renderer-db" };
export const LIMIT_MS = 5000;
/** The small data of the overview. */
export const SMALL = generateDb("everything", EVERYTHING.small, OPTIONS);

/** The renderer as `browser.execute` runs it: the body of a function. Throws when it does not parse. */
export const renderer = (): Script => new Script(`(function () {${RENDERER_SRC}})()`);

export const call: Call = async <T>(method: string, ...args: unknown[]): Promise<T> => {
	const methods = (window as unknown as { __limits: Record<string, (...a: unknown[]) => unknown> }).__limits;
	return (await methods[method]!(...args)) as T;
};

/** happy-dom lays nothing out: an element counts as shown unless it, or a parent, is hidden. */
export function showEverything(): void {
	vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
		return (this.closest("[hidden]") === null ? [{}] : []) as unknown as DOMRectList;
	});
}

/** A host whose menus are on the page, as Obsidian draws them. */
class MenuHost extends U1Host {
	override showMenu(e: unknown, items: MenuSpec, onClose?: () => void): void {
		super.showMenu(e, items, onClose);
		const menu = document.body.appendChild(document.createElement("div"));
		menu.className = "menu";
		for (const item of items) {
			if (item === "separator") continue;
			const el = menu.appendChild(document.createElement("div"));
			el.className = "menu-item";
			el.appendChild(document.createElement("div")).className = "menu-item-title";
			el.firstElementChild!.textContent = item.title;
			el.addEventListener("click", () => {
				menu.remove();
				item.run();
			});
		}
	}
}

export interface LimitsMount {
	h: AppHarness;
	g: Generated;
	/** What stands for the client that would reach the real TickTick. */
	realClient: FakeTickTick;
	/** What the renderer finds as the plugin. Opening the database mounts the app again. */
	plugin: { session: unknown; setActiveDatabase: () => Promise<void>; ready: () => Promise<unknown>; openApp: () => Promise<unknown> };
}

export async function mountLimits(dimension: string, count: number): Promise<LimitsMount> {
	const g = generateDb(dimension, count, OPTIONS);
	const h = await appHarness({ initial: g.text });
	const app = () => mountApp({}, { harness: h, host: (harness) => new MenuHost(harness) });
	await app();
	const realClient = new FakeTickTick(h.clock);
	const session = { app: h.app, store: h.store, tickTickApi: realClient, sync: new SyncService(h.app.store, h.app.tasks, h.app.sections, h.app.settings, realClient) };
	const plugin = { session, setActiveDatabase: () => Promise.resolve(), ready: () => Promise.resolve(session), openApp: app };
	Object.assign(window, { app: { plugins: { plugins: { logwell: plugin } } }, __limitsFake: { FakeTickTick } });
	renderer().runInThisContext();
	return { h, g, realClient, plugin };
}

/** The window's report of long tasks, which happy-dom does not have: these, each from so many ms after the watching starts. */
export function reportLongTasks(...tasks: (readonly [at: number, ms: number])[]): void {
	class LongTaskObserver {
		static readonly supportedEntryTypes = ["longtask"];
		private start = 0;
		observe(): void {
			this.start = performance.now();
		}
		disconnect(): void {}
		takeRecords = () => tasks.map(([at, duration]) => ({ startTime: this.start + at, duration }));
	}
	vi.stubGlobal("PerformanceObserver", LongTaskObserver);
}

const has = (selector: string): boolean => document.querySelector(selector) !== null;
const valueOf = (selector: string): string | undefined => document.querySelector<HTMLInputElement>(selector)?.value;
export const tasksTitle = (): string | null | undefined => document.querySelector(".cp-tasks .cp-main-title")?.textContent;

/** Where every round and every action starts. */
export function expectStartingView(): void {
	expect(document.querySelector(".cp-tasks")!.closest("[hidden]")).toBeNull();
	expect(tasksTitle()).toBe("Today");
	expect(has(".cp-tasks .cp-board")).toBe(false);
	expect(has(".cp-details-pane")).toBe(false);
	expect(has(".cp-more-pop")).toBe(false);
	expect(has(".menu")).toBe(false);
	expect(has(".cp-calendar .cp-cal-week")).toBe(true);
	expect(has(".cp-calendar .cp-cal-month")).toBe(false);
	expect(document.querySelector(".cp-calendar .cp-cal-title")?.textContent).toContain("Oct");
	expect(valueOf(".cp-tasks .cp-add-bar .cp-qa-input")).toBe("");
	expect(valueOf('.cp-search input[type="search"]')).toBe("");
}

/** The actions these tests cannot run, and why. */
export const NEEDS_OBSIDIAN: Readonly<Record<string, string>> = {
	"drag-row": "the real pointer and the places of the rows",
	"drag-day": "the real pointer and the places of the days",
	note: "a note in Obsidian",
	"note-complete": "a note in Obsidian",
};

/** The groups the actions are tested in, a file each, so that they run side by side. */
export function groupOf(action: Action): "pages" | "controls" | "changes" {
	const last = action.steps(SMALL).at(-1);
	if (action.needs?.length === 1) return "changes";
	return last === undefined || ["sidebar", "tag", "rail", "cal", "next"].includes(last.kind) ? "pages" : "controls";
}

/** What an action has to leave as it was. */
const dataOf = ({ app }: AppHarness): unknown => {
	const { tasks, checkins, occurrenceRecords, trash } = app.store.state;
	// By id: a deleted task that comes back is the last one of the map.
	const shownOf = [...tasks.values()].sort((a, b) => a.id.localeCompare(b.id)).map((t) => [t.id, t.title, t.status, t.scheduled, t.priority, t.sortKey]);
	return [shownOf, checkins.size, occurrenceRecords.size, trash.size];
};

/** Every action of a group one after the other, two rounds, as in the overview: each has to leave the app as the next one needs it. */
export async function runActions(group: ReturnType<typeof groupOf>): Promise<void> {
	const { h, g, realClient } = await mountLimits("everything", EVERYTHING.small);
	const actions = ACTIONS.filter((action) => groupOf(action) === group && !(action.id in NEEDS_OBSIDIAN));
	for (let round = 0; round < 2; round++) {
		for (const action of actions) {
			const before = dataOf(h);
			let recorded = 0;
			const around: Around = (run) => (recorded++, run());
			try {
				const took = await repeatAction(action, call, g, {
					path: "Limits.cpbase",
					taskId: action.limit === "save" ? g.markers.completeTaskIds[round]! : null,
					timeoutMs: LIMIT_MS,
					close: () => Promise.resolve(unmountAll()),
					around,
				});
				expect(took).toEqual({ ms: expect.any(Number) as number, stall: action.limit === "smooth" ? 0 : null });
				expect(took.ms).toBeGreaterThan(0);
				expect(recorded).toBe(1);
				await call("reset", LIMIT_MS);
				expectStartingView();
				if (action.limit !== "save") expect(dataOf(h)).toEqual(before);
				expect(h.store.isDirty).toBe(false);
			} catch (error) {
				throw new Error(`${action.id}, round ${round + 1}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
			}
		}
	}
	expect(realClient.calls).toEqual([]);
}
