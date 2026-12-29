import { LINGER_MS } from "../../src/ui/useLingering";
import type { Generated } from "./generate";

// What a row of the matrix does in Obsidian: the steps of its views_to_check, and one round of them. renderer.ts does
// the clicking and limits.e2e.ts repeats the rounds. Nothing here needs WebDriver, so a test can run a round.

export interface Step {
	label: string;
	kind: string;
	arg: string;
	/** Counts towards render_ms (it is one of the row's views_to_check); the others only get you there. */
	counted: boolean;
}

/** The steps of a row, from its views_to_check text. A round starts on the Today list. */
export function planFor(views: string, g: Generated): Step[] {
	const big = g.markers.bigListName;
	const sidebar = (label: string, name = label, counted = true): Step => ({ label: name, kind: "sidebar", arg: label, counted });
	const openMore: Step = { label: "more popover", kind: "popoverOpen", arg: "", counted: false };
	switch (views) {
		case "Inbox, Today, Upcoming":
			return [sidebar("Inbox"), sidebar("Today"), sidebar("Upcoming")];
		case "that list, List and Board":
		case "that list, Board":
			return [sidebar(big, "list"), { label: "board", kind: "mode", arg: "Board", counted: true }];
		case "sidebar, list picker":
			return [sidebar("Inbox", "sidebar"), openMore, { label: "list picker", kind: "popover", arg: "list", counted: true }];
		case "sidebar tag tree, tag suggester":
			return [sidebar("Inbox", "sidebar tag tree"), openMore, { label: "tag suggester", kind: "popover", arg: "tags", counted: true }];
		case "sidebar tag tree":
			return [sidebar("Inbox", "sidebar tag tree")];
		case "details pane, list":
			return [sidebar(big, "list"), { label: "details pane", kind: "select", arg: g.markers.parentTaskId ?? "", counted: true }];
		case "Today, Upcoming, calendar week and month":
			return [
				sidebar("Upcoming"),
				sidebar("Today"),
				{ label: "calendar week", kind: "rail", arg: "Calendar", counted: true },
				{ label: "calendar month", kind: "cal", arg: "Month", counted: true },
			];
		case "calendar month and week":
			return [
				{ label: "calendar week", kind: "rail", arg: "Calendar", counted: true },
				{ label: "calendar month", kind: "cal", arg: "Month", counted: true },
			];
		case "Habits page, Today block":
			return [
				{ label: "habits page", kind: "rail", arg: "Habits", counted: true },
				{ label: "tasks", kind: "rail", arg: "Tasks", counted: false },
				sidebar("Inbox", "Inbox", false),
				sidebar("Today", "today block"),
			];
		case "Habits page, open time":
			return [{ label: "habits page", kind: "rail", arg: "Habits", counted: true }];
		case "Focus page history, open time":
			return [{ label: "focus page", kind: "rail", arg: "Focus", counted: true }];
		case "list row, details pane":
			return [sidebar("Inbox", "list row"), { label: "details pane", kind: "select", arg: g.markers.longTaskId ?? "", counted: true }];
		default:
			throw new Error(`No step plan for views_to_check "${views}"`);
	}
}

/** Calls `window.__limits.<method>(...args)` in the renderer. */
export type Call = <T>(method: string, ...args: unknown[]) => Promise<T>;

/** What a round reports, as it goes, so a round that fails keeps what it measured. */
export interface RoundReport {
	save(ms: number): void | Promise<void>;
	/** `n` counts the steps of the round from 1. */
	step(step: Step, ms: number, rafFallbacks: number, n: number): void | Promise<void>;
}

/**
 * One round of a row: back to the starting view (not timed), complete `taskId` and time its save, then time every step
 * once. Without a `taskId` nothing is completed. `left` gives the time the next action may take.
 */
export async function measureRound(call: Call, steps: readonly Step[], taskId: string | null, left: () => number, report: RoundReport): Promise<void> {
	await call("reset", left());
	if (taskId !== null) await report.save(await call<number>("save", taskId, LINGER_MS, left()));
	for (const [i, step] of steps.entries()) {
		const r = await call<{ ms: number; rafFallbacks: number }>("step", step.kind, step.arg, left());
		await report.step(step, r.ms, r.rafFallbacks, i + 1);
	}
}
