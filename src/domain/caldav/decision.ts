import { calendarDurationOf, moveSameMoment, plannedDurationOf } from "../calendar";
import type { CalendarLink, DateSpec, ID, Instant } from "../types";
import {
	type CalendarTask,
	type EventPatch,
	eventPatch,
	type KnownValues,
	newEvent,
	type ParsedEvent,
	type ReadEvent,
	readEvent,
	readSyncedValues,
	type ShownAs,
	shownAsNow,
	syncedValues,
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

/**
 * What the link holds from now on, all three together: without `sent` an older one goes. It is stored before the event
 * is sent or deleted, so a request that failed, was refused or got no answer is decided anew and nothing is told of twice.
 * Until the answer it keeps the version the request replaces (none for a new event), and `sent` has the mark that the
 * sent text has. Once the server took the text, `base` is what `sent` was, without the mark.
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
	/** Store `link`, then send the text `send`. `putBack`: the user deleted the event, and it comes back with a notice. */
	| { kind: "create"; link: LinkToStore; send: string; putBack: boolean }
	/**
	 * Change the task by `patch` and store `link` in one command, then send the text, if any. Apart, a stop between the
	 * two would make the next sync take the same change again, over an edit made since. For the notice: `lost` is what
	 * the calendar had where Logwell won, `rewrite` says that the event was over several days and goes back to the length of
	 * the task.
	 */
	| { kind: "sync"; patch: TaskChange; lost: TaskChange; rewrite: boolean; link: LinkToStore; send: string | null; putBack: boolean }
	/**
	 * The event was deleted in the calendar: clear the scheduled date and remove the link, in one command. It was cancelled
	 * only: store the link of `remove` in that command instead, then do what is left of `remove`.
	 */
	| { kind: "clear"; remove: DeleteAction | null }
	/** Remove the link and change nothing else. */
	| { kind: "unlink" }
	| DeleteAction;

/**
 * Store `link`, then delete the event at this version, then remove the link. For the notice: `hadUserText` says that text
 * the user wrote in the calendar goes with it. It is said once, not again while that delete has no answer.
 */
interface DeleteAction {
	kind: "delete";
	link: LinkToStore;
	etag: string;
	lost: TaskChange;
	hadUserText: boolean;
}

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
	/** To the millisecond: it is the mark of what is sent, by which two sends of one task are told apart. */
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

/**
 * What both sides last said together: one entry when that is known, two when it cannot be told whether a send arrived.
 * An entry is null when its values are not known. Whatever one entry calls a change is taken for one.
 */
type Agreed = readonly (KnownValues | null)[];

/** Whether the task, which syncs, says something else than the values its link knows. */
function changedHere(task: CalendarTask, known: KnownValues | null, field: keyof TaskChange): boolean {
	if (known === null) return true;
	switch (field) {
		case "title":
			return syncedValues(task).title !== known.task.title;
		case "scheduled":
			return !moveSameMoment(known.task.scheduled, task.scheduled as DateSpec, "UTC");
		case "plannedDurationMin":
			// The event of a day never said how long the task takes.
			if (known.task.scheduled?.kind === "date") return plannedDurationOf(task.plannedDurationMin) !== null;
			return calendarDurationOf(task.plannedDurationMin) !== calendarDurationOf(known.task.plannedDurationMin);
	}
}

/** What the calendar changed and `ours` does not say: the task, or what Logwell said last of one that is gone, if known. */
function changedThere(ours: CalendarTask | null, agreed: Agreed, event: ParsedEvent): TaskChange {
	if (ours === null) return {};
	const apart = eventPatch(ours, event).patch;
	const theirs: TaskChange[] = agreed.map((known) => (known === null ? apart : eventPatch(known.task, event).patch));
	return pick(Object.assign({}, ...theirs) as TaskChange, (field) => field in apart);
}

/** Whether they say nothing of an event. */
function isEmpty(values: LinkToStore["base"]): boolean {
	return Object.keys(values).every((field) => field === "mark");
}

/** Whether no event is expected at the server: a new one was sent, or the old one deleted, and no answer came. */
function isWithoutEvent({ base, sent }: LinkToStore): boolean {
	return sent !== undefined && (isEmpty(base) || isEmpty(sent));
}

/**
 * Whether the last send arrived, told by the event that is there; null when it cannot be told. A request arrives whole
 * or not at all, so its mark speaks for every field, whatever the calendar changed since.
 */
function hasArrived({ etag, base, sent }: LinkToStore, version: string, mark: string | null): boolean | null {
	// No send is open, or a delete, which leaves no event once it arrived.
	if (sent === undefined || isEmpty(sent)) return false;
	if (mark !== null) return mark === sent.mark;
	// A calendar app dropped the mark. The version that was to be replaced is still there, or there was none before.
	if (version === etag) return false;
	return etag === null && base.mark === undefined ? true : null;
}

/**
 * Whether the event can come from an older request than the one in `sent`, which was sent over the same version when the
 * older one was open. What that one said is not known any more.
 */
function canBeOlder({ etag, base }: LinkToStore, version: string, mark: string | null): boolean {
	return base.mark !== undefined && version !== etag && mark !== base.mark;
}

/**
 * What the link knows, given whether its last send arrived; null when that cannot be told. `isOlder`: when it did not
 * arrive, an older one may have.
 */
function agreedOn(link: LinkToStore, arrived: boolean | null, isOlder: boolean): Agreed {
	const base = isOlder ? null : readSyncedValues(link.base);
	if (link.sent === undefined || arrived === false) return [base];
	const sent = readSyncedValues(link.sent);
	return arrived ? [sent] : [base, sent];
}

/**
 * Whether the event of an open task comes back after it was deleted: its scheduled date is a newer wish than the
 * deletion, or it was finished when the event was deleted. In doubt it comes back: a date that is cleared may be the
 * only copy.
 */
function comesBack(task: CalendarTask, agreed: Agreed): boolean {
	return agreed.some((known) => known?.task.status === "completed" || changedHere(task, known, "scheduled"));
}

/** How the event shows now. In doubt it is the user's choice, which is never changed. */
function shownAsIn(event: ParsedEvent, agreed: Agreed): ShownAs {
	return agreed.some((known) => shownAsNow(event, known?.shownAs) === "chosen") ? "chosen" : event.shownAs;
}

function create({ taskId, link, now }: CalendarDecision, task: CalendarTask, putBack: boolean): CalendarAction {
	const base: LinkToStore["base"] = link?.sent !== undefined && link.etag === null ? { mark: "" } : {};
	return { kind: "create", link: { etag: null, base, sent: { ...syncedValues(task), mark: now } }, send: newEvent(task, eventUid(taskId), now), putBack };
}

/**
 * What `base` holds of an event that is read before something is sent over it. While an older request `isOpen`, the
 * event may be another one when this link is read.
 */
function valuesBefore(event: ParsedEvent, task: CalendarTask, shownAs: ShownAs, isOpen: boolean): LinkToStore["base"] {
	const values = valuesIn(event, task, shownAs);
	return isOpen ? { ...values, mark: event.mark ?? "" } : values;
}

/** Brings the task and its event, both there, to say the same. `isTold`: whatever the event says was told of before. */
function merge({ link, now }: CalendarDecision, task: CalendarTask, agreed: Agreed, etag: string, text: string, event: ParsedEvent, isTold: boolean, isOpen: boolean): CalendarAction {
	const theirs = isTold ? {} : changedThere(task, agreed, event);
	const takes = (field: keyof TaskChange): boolean => !agreed.some((known) => changedHere(task, known, field));
	const patch = pick(theirs, takes);
	const merged = { ...task, ...patch };
	const shownAs = shownAsIn(event, agreed);
	const next = updatedEvent(text, merged, now, shownAs, isOpen) ?? text;
	// Until the send is there the event says what it says now, a finished task without its ✓ included. When it may have
	// said that the task was finished, that is kept, or its deletion would clear the date.
	const status = agreed.some((known) => known?.task.status !== "open") ? "completed" : "open";
	const like = { ...(agreed[0]?.task ?? task), status } as const;
	// Cancelled, or with its delete open, it may well be gone when the link is read: that is no deletion by the user.
	const isExpected = !event.cancelled && !(isOpen && link !== null && isWithoutEvent(link));
	const before = isExpected ? valuesBefore(event, like, shownAs, isOpen) : {};
	return {
		kind: "sync",
		patch,
		lost: pick(theirs, (field) => !takes(field)),
		rewrite: !isTold && agreed.some((known) => known?.severalDays !== true && eventPatch(known?.task ?? task, event).rewrite),
		link: next === text ? { etag, base: syncedValues(merged, shownAs) } : { etag, base: before, sent: { ...syncedValues(merged, shownAs === "chosen" ? shownAs : undefined), mark: now } },
		send: next === text ? null : next,
		putBack: event.cancelled && !isTold,
	};
}

/** What to do for one task, its link and its event. */
export function decide(input: CalendarDecision): CalendarAction {
	const { task, link, event } = input;
	if (link !== null && link.calendar !== input.connection) return { kind: "skip" };
	const synced = task !== null && syncsToCalendar(task) ? task : null;
	if (link === null && synced === null) return { kind: "nothing" };
	// Before the event is read, and when it is gone, nothing tells whether a send arrived.
	const possible = link === null ? [null] : agreedOn(link, null, link.base.mark !== undefined);

	if (event.state !== "there") {
		// Finished tasks from before the first sync are not sent.
		if (link === null) return synced?.status === "open" ? create(input, synced, false) : { kind: "nothing" };
		if (event.state === "unlisted") return { kind: "read" };
		if (synced === null || synced.status === "completed") return { kind: "unlink" };
		if (isWithoutEvent(link)) return create(input, synced, false);
		return comesBack(synced, possible) ? create(input, synced, true) : { kind: "clear", remove: null };
	}

	// At the version of the link the event says what the link knows, or it is cancelled and its task finished, which leaves
	// it alone. So there is nothing to read unless the task changed or a request is open. An event to delete is always read:
	// the link does not know the text of the user in it.
	const [base] = possible;
	if (synced !== null && link !== null && link.sent === undefined && link.etag === event.etag && base) {
		const isSame = Object.entries(syncedValues(synced, base.shownAs)).every(([field, value]) => link.base[field] === value);
		if (isSame) return { kind: "nothing" };
	}
	if (event.text === null) return { kind: "read" };

	const zones = [task?.scheduled, ...possible.map((known) => known?.task.scheduled)].map(zoneOf);
	const read = readEvent(event.text, zones.find((zone) => zone !== null) ?? input.zone);
	if (read.kind !== "event") return { kind: "leave", reason: read.kind };
	const arrived = link !== null && hasArrived(link, event.etag, read.mark);
	const agreed = link === null ? possible : agreedOn(link, arrived, canBeOlder(link, event.etag, read.mark));
	// A request that named a version of the event, an update or a delete, is closed only by the answer of the server or by
	// an event with another version. That both sides say the same never closes it, for it can arrive after any later sync.
	// So while it is open something is sent over that version, whatever the task says: the answer gives a new version, and
	// the server refuses the older request from then on. What this version of the event says was told of when the request
	// was stored. A create has no version to name, so this does not cover it: one that comes late can leave an event behind.
	const isOpen = link?.sent !== undefined && link.etag === event.etag;
	const isDeleting = link?.sent !== undefined && isEmpty(link.sent);
	// Else a cancellation was told of when the user gave the task a date again, or when the send without an answer was stored.
	const isTold = isOpen || (read.cancelled && (link === null || (!isDeleting && isWithoutEvent(link) && arrived === false)));
	// The task was finished when the event was cancelled, and the link learned that.
	const isSeen = read.cancelled && link?.etag === event.etag;
	const isCleared = synced?.status === "open" && read.cancelled && !isTold && !isDeleting && !comesBack(synced, agreed);
	if (synced === null || isCleared) {
		// Of a task that is gone only its link tells what Logwell said.
		const last = [agreed.at(-1), readSyncedValues(link?.sent ?? {}), readSyncedValues(link?.base ?? {})].find((known) => known);
		const ours = task ?? last?.task ?? null;
		const like = agreed[0]?.task ?? ours;
		const says = like === null ? {} : valuesBefore(read, like, shownAsIn(read, agreed), isOpen);
		const remove: DeleteAction = { kind: "delete", link: { etag: event.etag, base: says, sent: {} }, etag: event.etag, lost: isTold ? {} : changedThere(ours, agreed, read), hadUserText: read.hasUserText && !(isOpen && isDeleting) };
		return isCleared ? { kind: "clear", remove } : remove;
	}
	if (read.cancelled && synced.status === "completed" && !isOpen) {
		if (link === null || isSeen) return { kind: "nothing" };
		// It stays as the user left it. The link stays too, or nobody would delete the event once the task needs none. It
		// keeps what both sides agreed on, for the cancellation can be taken off again.
		const [known, other] = agreed;
		const base = known && other === undefined ? syncedValues({ ...known.task, status: synced.status, deadline: synced.deadline }, known.shownAs) : {};
		return { kind: "sync", patch: {}, lost: {}, rewrite: false, link: { etag: event.etag, base }, send: null, putBack: false };
	}
	return merge(input, synced, agreed, event.etag, event.text, read, isTold || isSeen, isOpen);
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
