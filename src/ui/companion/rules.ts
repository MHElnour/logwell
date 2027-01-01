import type { Pin } from "../../app/pins";
import type { ID, Priority } from "../../domain/types";

// Who the companion visits, whether a visit is due and what it says next.

/** A task may be visited by itself once it has been pinned this long. */
const LONG_PINNED_MS = 2 * 3_600_000;
/** The least time between two visits that come by themselves. */
const VISIT_GAP_MS = 3_600_000;

export const oneOf = <T>(list: readonly T[], random = Math.random): T | undefined => list[Math.floor(random() * list.length)];

/** The task a visit goes to: one of those with the highest priority, at random. No priority ranks below low. */
export function visitTask<T extends { priority: Priority }>(tasks: readonly T[], random = Math.random): T | undefined {
	const rank = (task: T) => task.priority || 4;
	const highest = Math.min(...tasks.map(rank));
	return oneOf(tasks.filter((task) => rank(task) === highest), random);
}

/** The task a visit by itself goes to now; undefined when none is due. `now` and `lastVisit` are in milliseconds. */
export function dueTask<T extends { id: ID; priority: Priority }>(shown: readonly T[], pins: readonly Pin[], now: number, lastVisit: number | undefined, random = Math.random): T | undefined {
	if (lastVisit !== undefined && now - lastVisit < VISIT_GAP_MS) return undefined;
	const long = new Set(pins.filter((pin) => now - Date.parse(pin.at) >= LONG_PINNED_MS).map((pin) => pin.id));
	return visitTask(shown.filter((task) => long.has(task.id)), random);
}

/** Deals lines at random, none a second time before all were dealt. */
export function dealer(lines: readonly string[], random = Math.random): () => string {
	let left: string[] = [];
	return () => {
		if (left.length === 0) left = [...lines];
		return left.splice(Math.floor(random() * left.length), 1)[0]!;
	};
}
