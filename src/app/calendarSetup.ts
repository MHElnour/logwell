import { syncsToCalendar } from "../domain/caldav/event";
import { calendarLinkId, type ID, type Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import type { AppStore } from "./store";

// What connecting a calendar reads of the tasks, and what is done to the links of one that is not connected any
// more. The sync itself is CalendarSync.ts.

/** The open tasks, by what a first sync does with them. */
export interface FirstSyncCounts {
	/** They get an event. */
	sent: number;
	undated: number;
	repeating: number;
}

export function countFirstSync(tasks: Iterable<Task>): FirstSyncCounts {
	const counts: FirstSyncCounts = { sent: 0, undated: 0, repeating: 0 };
	for (const task of tasks) {
		if (task.status !== "open") continue;
		counts[syncsToCalendar(task) ? "sent" : task.repeat !== null ? "repeating" : "undated"]++;
	}
	return counts;
}

/** How many tasks have their event, of all that are to get one. */
export function sentSoFar({ tasks, calendarLinks }: Pick<DbData, "tasks" | "calendarLinks">, connection: ID): { sent: number; total: number } {
	let sent = 0;
	let total = 0;
	for (const task of tasks.values()) {
		if (!syncsToCalendar(task)) continue;
		const link = calendarLinks.get(calendarLinkId(connection, task.id));
		// Finished tasks are not sent, but one that has an event keeps it.
		if (link === undefined && task.status !== "open") continue;
		total++;
		if (link !== undefined && link.sent === undefined) sent++;
	}
	return { sent, total };
}

/** The tasks that have an event through this connection. */
export function countLinked({ calendarLinks }: Pick<DbData, "calendarLinks">, connection: ID): number {
	let count = 0;
	for (const link of calendarLinks.values()) if (link.calendar === connection) count++;
	return count;
}

/** Forgets which event belongs to which task in the calendar of this connection. The tasks and the events stay. Not undoable. */
export function removeCalendarLinks(store: AppStore, connection: ID): Promise<void> {
	return store.run(
		"Forget calendar links",
		(tx) => {
			for (const [id, link] of tx.base.calendarLinks) if (link.calendar === connection) tx.remove("calendarLinks", id);
		},
		{ undoable: false },
	);
}
