import { isOpen } from "../domain/tasks";
import { isInstant } from "../domain/time";
import { type ID, type Instant, isRecord, type Task } from "../domain/types";

// The tasks pinned to the panel. The pins are ids in the plugin settings, so no task is written. A pin whose task is
// completed or gone is not shown but stays, so that Undo and Restore bring the task back; the next pin or unpin drops
// it. Tasks are looked up by id, never scanned.

export const MAX_PINS = 5;

export const PIN_LIMIT_TEXT = `You can pin up to ${MAX_PINS} tasks. Unpin one first.`;

export interface Pin {
	readonly id: ID;
	/** When the task was pinned. */
	readonly at: Instant;
}

type Tasks = Pick<ReadonlyMap<ID, Task>, "get">;

/** The stored pins, without what is malformed or names a task a second time. */
export function readPins(raw: unknown): Pin[] {
	const pins = new Map<ID, Pin>();
	for (const stored of Array.isArray(raw) ? (raw as unknown[]) : []) {
		if (!isRecord(stored)) continue;
		const { id, at } = stored;
		if (typeof id === "string" && id !== "" && isInstant(at) && !pins.has(id)) pins.set(id, { id, at });
	}
	return [...pins.values()];
}

export const isPinned = (pins: readonly Pin[], id: ID): boolean => pins.some((pin) => pin.id === id);

const openPins = (pins: readonly Pin[], tasks: Tasks): Pin[] =>
	pins.filter((pin) => {
		const task = tasks.get(pin.id);
		return task !== undefined && isOpen(task);
	});

/** The tasks the panel shows: the open ones, in the order they were pinned. */
export function pinnedTasks(pins: readonly Pin[], tasks: Tasks): Task[] {
	return openPins(pins, tasks)
		.slice(0, MAX_PINS)
		.map((pin) => tasks.get(pin.id)!);
}

/** The pins after `id` is pinned; null when there is no room for it. */
export function withPin(pins: readonly Pin[], tasks: Tasks, id: ID, at: Instant): Pin[] | null {
	const open = openPins(pins, tasks);
	if (isPinned(open, id)) return open;
	return open.length >= MAX_PINS ? null : [...open, { id, at }];
}

/** The pins after `id` is unpinned. */
export function withoutPin(pins: readonly Pin[], tasks: Tasks, id: ID): Pin[] {
	return openPins(pins, tasks).filter((pin) => pin.id !== id);
}
