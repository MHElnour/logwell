import type { DateSpec, Instant, Task } from "../types";

// A task as a calendar event (iCalendar text, RFC 5545) and back. Pure: no network, no storage, no clock.
// A stored event belongs to the user as much as to Logwell: an update changes only the lines Logwell owns and
// leaves every other line exactly as it was.

/** The task fields an event is made from. */
export type CalendarTask = Pick<Task, "title" | "status" | "scheduled" | "deadline" | "plannedDurationMin" | "recurrence">;

/** What an event says, before it is compared with a task. */
export type ReadEvent =
	| {
			kind: "event";
			uid: string;
			/** The title as stored, a leading ✓ included. */
			summary: string;
			/** The start. A day-only event is `date`. */
			start: DateSpec;
			/** The length in elapsed minutes; null for a day-only event and for one with no length. */
			minutes: number | null;
			/** A day-only event over more than one day, or a timed one longer than a day. */
			multiDay: boolean;
	  }
	/** The event repeats (or one date of it was changed): it is never read into a task and never rewritten. */
	| { kind: "repeats" }
	/** Not one readable event. `reason` is for the log, never shown as is. */
	| { kind: "unreadable"; reason: string };

export interface EventPatch {
	/** Only the task fields that change. */
	patch: Partial<Pick<Task, "title" | "scheduled" | "plannedDurationMin">>;
	/** The task cannot hold what the event says (several days), so the event goes back to what the task says. */
	rewrite: boolean;
}

/** Whether the task has an event: it has a scheduled date and does not repeat. A deadline alone never makes one. */
export function syncsToCalendar(_task: CalendarTask): boolean {
	throw new Error("Not built yet.");
}

/** The text of a new event. Throws a RangeError for a task that does not sync. */
export function newEvent(_task: CalendarTask, _uid: string, _now: Instant): string {
	throw new Error("Not built yet.");
}

/**
 * The stored event changed to what the task says. The same string when it already says it; null when it is not one
 * readable event, repeats, or the task does not sync.
 */
export function updatedEvent(_text: string, _task: CalendarTask, _now: Instant): string | null {
	throw new Error("Not built yet.");
}

/** Reads one stored event. Never throws. `zone` is the zone a time in UTC, or without a zone, is read in. */
export function readEvent(_text: string, _zone: string): ReadEvent {
	throw new Error("Not built yet.");
}

/** What the event changes on the task. */
export function eventPatch(_task: CalendarTask, _event: Extract<ReadEvent, { kind: "event" }>): EventPatch {
	throw new Error("Not built yet.");
}
