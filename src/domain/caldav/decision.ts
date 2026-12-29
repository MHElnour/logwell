import { calendarDurationOf, moveSameMoment } from "../calendar";
import type { CalendarLink, DateSpec, ID, Instant } from "../types";
import {
	agreedValues,
	type CalendarTask,
	type EventPatch,
	eventPatch,
	type KnownValues,
	newEvent,
	type ParsedEvent,
	type ReadEvent,
	readEvent,
	readSyncedValues,
	shownAsNow,
	syncedValues,
	type SyncedValues,
	syncsToCalendar,
	updatedEvent,
	valuesIn,
} from "./event";

// What the calendar sync does for one task. Pure: no network, no storage, no clock. It decides only; the sync reads,
// writes and sends. The title, start and length can change on both sides; the ✓, the deadline line and free or busy
// are written by Logwell only.

/** The fields of a task that a change in the calendar can change. */
type TaskChange = EventPatch["patch"];

/** What is known of the event of a task. */
export type EventState =
	/** The list of the calendar does not hold it. Alone that never counts as deleted. */
	| { state: "unlisted" }
	/** The server itself says that it is not there. */
	| { state: "gone" }
	/** It is there at this version; its text is null until it was read. */
	| { state: "there"; etag: string; text: string | null };

/** A text to send, and the `base` of the link once the server took it, without `sent`. */
export interface EventToSend {
	text: string;
	base: SyncedValues;
}

/**
 * What the link holds from now on, all three together: without `sent` an older one goes. It is stored before the event
 * is sent or deleted, so a request that failed or whose answer was lost is decided anew and nothing is told of twice.
 */
export type LinkToStore = Pick<CalendarLink, "etag" | "base" | "sent">;

export type CalendarAction =
	| { kind: "nothing" }
	/** The link belongs to another connection: neither side nor the link is touched. */
	| { kind: "skip" }
	/** Ask the server for the event, then decide again. */
	| { kind: "read" }
	/** The event repeats or cannot be read: change neither side, keep the link and say so once. */
	| { kind: "leave"; reason: Exclude<ReadEvent["kind"], "event"> }
	/** Store `link`, then send. `putBack`: the user deleted the event, and it comes back with a notice. */
	| { kind: "create"; link: LinkToStore; send: EventToSend; putBack: boolean }
	/**
	 * Change the task by `patch`, then store `link`, then send. For the notice: `lost` is what the calendar had where
	 * Logwell won, `rewrite` says that the event was over several days and goes back to the length of the task.
	 */
	| { kind: "sync"; patch: TaskChange; lost: TaskChange; rewrite: boolean; link: LinkToStore; send: EventToSend | null; putBack: boolean }
	/** The event was deleted in the calendar: clear the scheduled date and remove the link. */
	| { kind: "clear" }
	/** Remove the link and change nothing else. */
	| { kind: "unlink" }
	/**
	 * Store `link`, then delete the event at this version, then remove the link. For the notice: `hadUserText` says that
	 * text the user wrote in the calendar goes with it.
	 */
	| { kind: "delete"; link: LinkToStore; etag: string; lost: TaskChange; hadUserText: boolean };

export interface CalendarDecision {
	taskId: ID;
	/** The task as it is now; null when it is in the Trash or gone. */
	task: CalendarTask | null;
	/** Its link. An empty `base` says that the values both sides agreed on are not known. */
	link: CalendarLink | null;
	event: EventState;
	/** The id of the connection that is synced. */
	connection: ID;
	/** The zone a time in UTC is read in when neither the task nor its link has one. */
	zone: string;
	now: Instant;
}

/** The UID of the event of a task. Made from the task, so an event whose link or answer was lost is found again. */
function eventUid(taskId: ID): string {
	return `logwell-${taskId}`;
}

/** The file name of the event of a task. A calendar app names its own events with bare ids, so ours has a prefix. */
export function eventName(taskId: ID): string {
	return `${eventUid(taskId)}.ics`;
}

function zoneOf(spec: DateSpec | null | undefined): string | null {
	return spec?.kind === "datetime" ? spec.tz : null;
}

function pick(change: TaskChange, keep: (field: keyof TaskChange) => boolean): TaskChange {
	return Object.fromEntries(Object.entries(change).filter(([field]) => keep(field as keyof TaskChange)));
}

/** Whether the task, which syncs, says something else than the values its link knows. */
function changedHere(task: CalendarTask, known: KnownValues, field: keyof TaskChange): boolean {
	switch (field) {
		case "title":
			return syncedValues(task).title !== known.task.title;
		case "scheduled":
			return !moveSameMoment(known.task.scheduled, task.scheduled as DateSpec, "UTC");
		case "plannedDurationMin":
			return calendarDurationOf(task.plannedDurationMin) !== calendarDurationOf(known.task.plannedDurationMin);
	}
}

/** What the calendar changed and the task does not say. Without known values that is all the two differ in. */
function changedThere(task: CalendarTask | null, known: KnownValues | null, event: ParsedEvent): TaskChange {
	const apart = task === null ? null : eventPatch(task, event).patch;
	const theirs = known === null ? (apart ?? {}) : eventPatch(known.task, event).patch;
	return apart === null ? theirs : pick(theirs, (field) => field in apart);
}

function isEmpty(values: LinkToStore["base"]): boolean {
	return Object.keys(values).length === 0;
}

/** Whether no event is expected at the server: a new one was sent, or the old one deleted, and no answer came. */
function isWithoutEvent({ base, sent }: LinkToStore): boolean {
	return sent !== undefined && (isEmpty(base) || isEmpty(sent));
}

/** The values both sides agreed on before a send without an answer, and after it, the same without one. Null where they are not known. */
interface ReadLink {
	base: KnownValues | null;
	sent: KnownValues | null;
}

function readLink(link: LinkToStore): ReadLink {
	const base = readSyncedValues(link.base);
	return { base, sent: link.sent === undefined ? base : readSyncedValues(link.sent) };
}

/** The values both sides agreed on, told by an event that is there. */
function agreedOn(link: LinkToStore, { base, sent }: ReadLink, event: ParsedEvent): KnownValues | null {
	if (isEmpty(link.base)) return sent;
	return base === null || sent === null ? base : agreedValues(base, sent, event);
}

/**
 * Whether the event of an open task comes back after it was deleted: its scheduled date is a newer wish than the
 * deletion, or it was finished when the event was deleted. In doubt, after a send without an answer too, it comes back:
 * a date that is cleared may be the only copy.
 */
function comesBack(task: CalendarTask, { base, sent }: ReadLink): boolean {
	return [base, sent].some((known) => known === null || known.task.status === "completed" || changedHere(task, known, "scheduled"));
}

function create({ taskId, now }: CalendarDecision, task: CalendarTask, putBack: boolean): CalendarAction {
	const base = syncedValues(task);
	return { kind: "create", link: { etag: null, base: {}, sent: base }, send: { text: newEvent(task, eventUid(taskId), now), base }, putBack };
}

/** Brings the task and its event, both there, to say the same. */
function merge(input: CalendarDecision, task: CalendarTask, known: KnownValues | null, etag: string, text: string, event: ParsedEvent): CalendarAction {
	// What a cancelled event says is told once, and never when the user gave its task a date again.
	const isTold = event.cancelled && (input.link === null || isWithoutEvent(input.link));
	const theirs = isTold ? {} : changedThere(task, known, event);
	const takes = (field: keyof TaskChange): boolean => known !== null && !changedHere(task, known, field);
	const patch = pick(theirs, takes);
	const merged = { ...task, ...patch };
	const shownAs = shownAsNow(event, known?.shownAs);
	const next = updatedEvent(text, merged, input.now, shownAs) ?? text;
	const agreed = syncedValues(merged, shownAs === "chosen" ? shownAs : undefined);
	// Until the send is there the event says what it says now, a finished task without its ✓ included.
	const before = valuesIn(event, known?.task ?? task, shownAs);
	return {
		kind: "sync",
		patch,
		lost: pick(theirs, (field) => !takes(field)),
		rewrite: !isTold && known?.severalDays !== true && eventPatch(known?.task ?? task, event).rewrite,
		link: next === text ? { etag, base: syncedValues(merged, shownAs) } : { etag: null, base: event.cancelled ? {} : before, sent: agreed },
		send: next === text ? null : { text: next, base: agreed },
		putBack: event.cancelled && !isTold,
	};
}

/** What to do for one task, its link and its event. */
export function decide(input: CalendarDecision): CalendarAction {
	const { task, link, event } = input;
	if (link !== null && link.calendar !== input.connection) return { kind: "skip" };
	const synced = task !== null && syncsToCalendar(task) ? task : null;
	if (link === null && synced === null) return { kind: "nothing" };
	const values = link === null ? { base: null, sent: null } : readLink(link);
	const { base, sent } = values;

	if (event.state !== "there") {
		// Finished tasks from before the first sync are not sent.
		if (link === null) return synced?.status === "open" ? create(input, synced, false) : { kind: "nothing" };
		if (event.state === "unlisted") return { kind: "read" };
		if (synced === null || synced.status === "completed") return { kind: "unlink" };
		if (isWithoutEvent(link)) return create(input, synced, false);
		return comesBack(synced, values) ? create(input, synced, true) : { kind: "clear" };
	}

	// At the version of the link the event says what the link knows, so there is nothing to read unless the task changed.
	// An event to delete is always read: the link does not know the text of the user in it.
	if (synced !== null && link !== null && link.etag === event.etag && base !== null) {
		const isSame = Object.entries(syncedValues(synced, base.shownAs)).every(([field, value]) => link.base[field] === value);
		if (isSame) return { kind: "nothing" };
	}
	if (event.text === null) return { kind: "read" };

	const read = readEvent(event.text, zoneOf(task?.scheduled) ?? zoneOf((base ?? sent)?.task.scheduled) ?? input.zone);
	if (read.kind !== "event") return { kind: "leave", reason: read.kind };
	const known = link === null ? null : agreedOn(link, values, read);
	if (synced === null) {
		if (read.cancelled) return { kind: "unlink" };
		const like = known?.task ?? task;
		const says = like === null ? {} : valuesIn(read, like, shownAsNow(read, known?.shownAs));
		return { kind: "delete", link: { etag: null, base: says, sent: {} }, etag: event.etag, lost: changedThere(task, known, read), hadUserText: read.hasUserText };
	}
	if (read.cancelled && synced.status === "completed") return { kind: link === null ? "nothing" : "unlink" };
	if (read.cancelled && link !== null && !isWithoutEvent(link) && !comesBack(synced, values)) return { kind: "clear" };
	return merge(input, synced, known, event.etag, event.text, read);
}

/** So many events gone at once look like a mistake or a broken calendar, not like a user who deleted them. */
const MANY_GONE = 5;
const LEAST_ALL_GONE = 2;

/**
 * The decisions that wait until the user chose: those of the open tasks whose events were deleted or cancelled, when
 * they are five or more, or all of at least two linked ones; else those of them that wait already, by the task ids in
 * `waiting`. Every other decision goes on. It takes the decisions of a whole sync, each event read, so that none that
 * may be gone is missing from the count.
 */
export function goneAtOnce<T extends Pick<CalendarDecision, "taskId" | "task" | "link"> & { action: Exclude<CalendarAction, { kind: "read" }> }>(decided: readonly T[], waiting: ReadonlySet<ID>): T[] {
	const linked = decided.filter(({ task, link, action }) => link !== null && !isOnItsWay(action) && action.kind !== "skip" && task?.status === "open" && syncsToCalendar(task));
	const gone = linked.filter(({ action }) => action.kind === "clear" || ("putBack" in action && action.putBack));
	const isAll = gone.length === linked.length && gone.length >= LEAST_ALL_GONE;
	return gone.length >= MANY_GONE || isAll ? gone : gone.filter(({ taskId }) => waiting.has(taskId));
}

/** Whether the event is sent once more, new or no longer cancelled, because the last send failed. */
function isOnItsWay(action: CalendarAction): boolean {
	return "putBack" in action && !action.putBack && isEmpty(action.link.base);
}
