import { type CalendarAction, type CalendarDecision, decide, eventName, type EventState, goneAtOnce, type LinkToStore } from "../domain/caldav/decision";
import { type EventPatch, readEvent, syncedValues } from "../domain/caldav/event";
import { isDomainError } from "../domain/errors";
import { sameJson } from "../domain/text";
import { type CalendarLink, type ID, type Instant, isRecord } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { removeCalendarLinks } from "./calendarSetup";
import { CommandQueue } from "./events";
import { type CalDavApi, CalDavError, type CalDavErrorKind, type CalendarWaitingPort, EVENTS_PER_READ, type SettingsPort, STOPS_ALL } from "./ports";
import type { AppStore } from "./store";
import type { TaskService } from "./TaskService";
import type { Tx } from "./tx";
import type { WriteResult } from "./writes";

// The calendar sync engine: one sync of the tasks with one calendar. What to do for one task is decided in
// src/domain/caldav/decision.ts; here it is read, written and sent. A sync lists the calendar, reads the events that
// differ, writes the task changes and the links in one command, then sends one request after another. No timer and no
// retry here: when a sync runs is the scheduler's.

/** The command that takes in what the calendar changed, with its Undo. */
export const CALENDAR_SYNC_LABEL = "Calendar sync";
/** The same for events that changed while the sync ran. A label of its own: a notice's Undo finds its entry by it. */
export const CALENDAR_LATE_LABEL = "Calendar sync, later changes";
/** What the server answered. Links only, never undoable. */
const CALENDAR_LINKS_LABEL = "Calendar sync links";
/** The answers of this many requests are saved together, so a sync that is cut off goes on from there. */
const ANSWERS_PER_SAVE = 25;
/** Deciding for this long lets the window draw first: the texts of a first sync take a while. */
const BUSY_MS = 10;

/** Why a sync ended when no request failed. After `calendar-gone` nothing was changed, after `not-saved` nothing more was sent. */
const STOPS = {
	"calendar-gone": "Calendar: the calendar is no longer on the server.",
	stopped: "Calendar: the sync stopped because the database was closed, cannot be written or is another one now.",
	"not-saved": "Calendar: the sync stopped because the database could not be saved.",
} as const;
type CalendarFailureKind = CalDavErrorKind | keyof typeof STOPS;

export interface CalendarSyncFailure {
	kind: CalendarFailureKind;
	message: string;
	/** How long the server asked to wait. */
	retryAfterSec: number | null;
	/** The task whose event failed while the others went on; null when the sync ended with it. */
	taskId: ID | null;
}

/** What the user is told of one task. */
export interface CalendarTaskNote {
	/** What the calendar had where Logwell won. */
	lost?: EventPatch["patch"];
	/** Its event was over several days and goes back to the length of the task. */
	rewritten?: true;
	/** Its event was deleted in the calendar and comes back. */
	putBack?: true;
	/** Its event was deleted in the calendar, so its scheduled date was cleared. */
	cleared?: true;
	/** Text the user wrote in the calendar was deleted with its event. */
	textDeleted?: true;
	/** Its event was left alone, and so was the task. True of every sync until the event changes. */
	left?: Extract<CalendarAction, { kind: "leave" }>["reason"];
}

export interface CalendarSyncResult {
	failures: CalendarSyncFailure[];
	/** Events made, changed or deleted in the calendar. */
	sent: number;
	/** The tasks the calendar changed, one entry per command: a second one when events changed while the sync ran. */
	changes: { taskIds: ID[]; write: WriteResult }[];
	notes: Map<ID, CalendarTaskNote>;
	/** Tasks whose events were gone many at once. Nothing is done for them until the user chose (`CalendarSyncOptions`). */
	waiting: ID[];
}

/** Whether the sync ended before it came to its end, so `waiting` may still name tasks that do not wait any more. */
export function wasCutOff({ failures }: Pick<CalendarSyncResult, "failures">): boolean {
	return failures.some(({ taskId }) => taskId === null);
}

/** What the user chose for tasks that wait: clear their dates, or make their events again. */
export interface CalendarChoice {
	kind: "clear" | "putBack";
	/** Those the user saw. One that began to wait since goes on waiting. */
	taskIds: readonly ID[];
}

export interface CalendarSyncOptions {
	choice?: CalendarChoice;
	/** Told before the first request that writes, and after each one that was answered. */
	onProgress?: (done: number, total: number) => void;
}

interface CalendarSyncDeps {
	store: AppStore;
	tasks: Pick<TaskService, "updateIn">;
	/** The display zone. */
	settings: Pick<SettingsPort, "zone">;
	api: CalDavApi;
	/** The id its links carry, and the address of its calendar. */
	connection: { id: ID; calendar: string };
	/** Where the tasks that wait for a choice are kept on this device. */
	waiting: CalendarWaitingPort;
}

/** A task as it was decided. The decision holds only while `task` and `link` are the records in the database. */
interface Item extends Pick<CalendarDecision, "taskId" | "task" | "link" | "event"> {
	action: CalendarAction;
}
/** One whose event was read, where that was needed. */
type DecidedItem = Item & Parameters<typeof goneAtOnce>[0][number];
type Request = Extract<CalendarAction, { kind: "create" | "sync" | "delete" }>;

/** A request to make. `task` and `link` are the records as stored with it, `before` the link it had until then. */
interface Outgoing extends Pick<Item, "taskId" | "task" | "event"> {
	link: CalendarLink;
	before: CalendarLink | null;
	request: Request;
}

/** What the link of a request holds once it was answered; null removes it. */
type Answer = Pick<Outgoing, "taskId" | "link"> & { next: LinkToStore | null };

/** Ends the sync with a failure that is none of the server's. What was done stays. */
class SyncStop extends Error {
	constructor(readonly kind: keyof typeof STOPS) {
		super(STOPS[kind]);
	}
}

/** Whether this went wrong with one event only, so the others can go on. */
function isOfOneEvent(err: unknown): err is CalDavError {
	return err instanceof CalDavError && !STOPS_ALL.has(err.kind);
}

function isDecided(item: Item): item is DecidedItem {
	return item.action.kind !== "read";
}

function isCurrent({ taskId, task, link }: Pick<Item, "taskId" | "task" | "link">, state: DbData): boolean {
	return (state.tasks.get(taskId) ?? null) === task && (state.calendarLinks.get(taskId) ?? null) === link;
}

/** The task ids this device stored; none when the value cannot be read. */
function readWaiting(stored: unknown): ID[] {
	const ids: unknown = isRecord(stored) && stored.v === 1 ? stored.taskIds : null;
	return Array.isArray(ids) ? ids.filter((id): id is ID => typeof id === "string") : [];
}

/** Whether the event is crossed out in the calendar. */
function isCancelled(event: EventState, zone: string): boolean {
	const read = event.state === "there" && event.text !== null ? readEvent(event.text, zone) : null;
	return read?.kind === "event" && read.cancelled;
}

export class CalendarSync {
	private readonly queue = new CommandQueue();
	private isStopped = false;
	/** The last complete list, with the version the calendar had before it was read. In memory only: a restart lists again. */
	private listed: { version: string | null; etags: ReadonlyMap<string, string> } | null = null;
	/** The database of the sync that runs. */
	private dbId: string | null = null;
	private waiting: ReadonlySet<ID> = new Set();
	/** The database `waiting` was loaded for: null for none that may be stored under, undefined before a load. */
	private waitingOf: string | null | undefined = undefined;
	/** The backup before the first link of this connection was made. */
	private isBackedUp = false;

	constructor(private readonly deps: CalendarSyncDeps) {}

	/**
	 * Syncs all tasks, after a sync that runs already. A failure is in the result; an error is thrown when the backup
	 * before the first sync cannot be made, and then nothing was changed.
	 */
	sync(options: CalendarSyncOptions = {}): Promise<CalendarSyncResult> {
		return this.queue.run(() => this.run(options));
	}

	/** The session is closing: the request that is out is finished and its answer stored, and nothing more is sent. */
	stop(): void {
		this.isStopped = true;
	}

	private async run(options: CalendarSyncOptions): Promise<CalendarSyncResult> {
		this.loadWaiting();
		this.dbId = this.deps.store.storableDbId();
		const result: CalendarSyncResult = { failures: [], sent: 0, changes: [], notes: new Map(), waiting: [...this.waiting] };
		try {
			await this.syncInto(result, options);
		} catch (err) {
			const stop = isDomainError(err, "ReadOnly") ? new SyncStop("stopped") : err;
			if (!(stop instanceof SyncStop || stop instanceof CalDavError)) throw err;
			this.addFailure(result, stop, null);
		}
		return result;
	}

	private async syncInto(result: CalendarSyncResult, { choice, onProgress }: CalendarSyncOptions): Promise<void> {
		const etags = await this.list();
		await this.forgetOtherLinks();
		const items = await this.compare(etags);
		await this.read(result, items.filter((item) => !isDecided(item)), items);
		await this.backUpOnce(items);
		const outgoing = await this.write(result, CALENDAR_SYNC_LABEL, items, (now) => this.admit(result, now, choice));

		let done = 0;
		const progress = (step: number): void => onProgress?.((done += step), outgoing.length);
		if (outgoing.length > 0) progress(0);
		const again = await this.send(result, outgoing, () => progress(1));
		if (again.length === 0) return;

		// Changed on one side since they were decided: once more from the start, and what changes yet again is left to the
		// next sync. So is an event that is gone now, for all that are gone have to be counted together.
		const second = again.map(({ taskId }) => this.look(this.deps.store.state, taskId, { state: "unlisted" }));
		await this.read(result, [...second], second);
		const every = new Set(second.map((item) => item.taskId));
		const late = await this.write(result, CALENDAR_LATE_LABEL, second, (now) => {
			const decided = now.filter(isDecided);
			const gone = new Set(goneAtOnce(decided, every));
			return decided.filter((item) => !gone.has(item));
		});
		// A task that got its date back before the delete was sent.
		const deleted = new Set(late.filter(({ request }) => request.kind === "delete").map(({ taskId }) => taskId));
		for (const { taskId } of again) if (!deleted.has(taskId)) this.keepText(result, taskId);
		await this.send(result, late, () => progress(1));
	}

	// -- reading ---------------------------------------------------------------------------------------------------

	/** The names and versions in the calendar, listed only when something in it changed since the last list. */
	private async list(): Promise<ReadonlyMap<string, string>> {
		const { api, connection } = this.deps;
		this.assertRunning();
		const state = await api.calendarState(connection.calendar);
		if (!state.exists) throw new SyncStop("calendar-gone");
		const { version } = state;
		if (this.listed === null || version === null || version !== this.listed.version) {
			this.assertRunning();
			const entries = await api.listEvents(connection.calendar);
			// The version from before the list: one read after it could hide a change made in between.
			this.listed = { version, etags: new Map(entries.map(({ name, etag }) => [name, etag])) };
		}
		return this.listed.etags;
	}

	/**
	 * The links of an earlier connection say nothing of this calendar, and their tasks would never sync: a restored backup
	 * has them, and another database when the calendar was connected again. They and the waiting for a choice go.
	 */
	private async forgetOtherLinks(): Promise<void> {
		const { store, connection } = this.deps;
		const isOther = ({ calendar }: CalendarLink): boolean => calendar !== connection.id;
		const others = new Set([...store.state.calendarLinks.values()].filter(isOther).map(({ taskId }) => taskId));
		if (others.size === 0) return;
		this.assertRunning();
		this.saveWaiting([...this.waiting].filter((taskId) => !others.has(taskId)));
		await removeCalendarLinks(store, isOther);
	}

	/**
	 * Every task that needs something, and every one with a link, which `goneAtOnce` counts. Events are looked up by the
	 * name made from the task, so anything else in the calendar is never looked at.
	 */
	private async compare(etags: ReadonlyMap<string, string>): Promise<Item[]> {
		const { state } = this.deps.store;
		const items: Item[] = [];
		let drawnAt = performance.now();
		const add = (taskId: ID): void => {
			const etag = etags.get(eventName(taskId));
			const item = this.look(state, taskId, etag === undefined ? { state: "unlisted" } : { state: "there", etag, text: null });
			if (item.link !== null || item.action.kind !== "nothing") items.push(item);
		};
		for (const task of state.tasks.values()) {
			if (task.scheduled === null && !state.calendarLinks.has(task.id)) continue;
			add(task.id);
			if (performance.now() - drawnAt < BUSY_MS) continue;
			if (typeof window !== "undefined") await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
			drawnAt = performance.now();
		}
		// The links that are left name the events of tasks in the Trash or gone.
		for (const taskId of state.calendarLinks.keys()) if (!state.tasks.has(taskId)) add(taskId);
		return items;
	}

	/**
	 * What to do for one task in this state of the database. With a choice for an event that is gone, its link is taken to
	 * say what the task says, so its date is cleared, or nothing, so Logwell wins and the event comes back.
	 */
	private look(state: DbData, taskId: ID, event: EventState, choice?: CalendarChoice["kind"]): Item {
		const { store, settings, connection } = this.deps;
		const task = state.tasks.get(taskId) ?? null;
		const link = state.calendarLinks.get(taskId) ?? null;
		const item = { taskId, task, link, event };
		const base = choice === "clear" && task !== null ? syncedValues(task) : {};
		const known = link === null || choice === undefined ? link : this.linkTo(taskId, { etag: null, base }, link.modifiedAt);
		return { ...item, action: decide({ ...item, link: known, connection: connection.id, zone: settings.zone(), now: store.now() }) };
	}

	/** Asks the server for the events of `unread` and decides again, in place in `items`. One it cannot give stays undecided. */
	private async read(result: CalendarSyncResult, unread: readonly Item[], items: Item[]): Promise<void> {
		const places = new Map(items.map((item, i) => [item.taskId, i]));
		const taskIds = unread.map((item) => item.taskId);
		for (let i = 0; i < taskIds.length; i += EVENTS_PER_READ) {
			for (const [taskId, event] of await this.fetch(taskIds.slice(i, i + EVENTS_PER_READ))) {
				if (event instanceof CalDavError) this.addFailure(result, event, taskId);
				else items[places.get(taskId)!] = this.look(this.deps.store.state, taskId, event);
			}
		}
	}

	/**
	 * What the server says of the events of these tasks. When the request fails, they are asked for one by one, and one
	 * that fails alone has its error here. When all of two or more do, the server is at fault, and the sync ends.
	 */
	private async fetch(taskIds: readonly ID[]): Promise<Map<ID, EventState | CalDavError>> {
		const { api, connection } = this.deps;
		const each = new Map<ID, EventState | CalDavError>();
		this.assertRunning();
		try {
			const events = await api.readEvents(connection.calendar, taskIds.map(eventName));
			for (const taskId of taskIds) {
				const event = events.get(eventName(taskId));
				// Only null says that it is gone. Without any answer nothing is decided.
				if (event === undefined) throw new CalDavError("bad-response", "Calendar: the server left out an event.");
				each.set(taskId, event === null ? { state: "gone" } : { state: "there", etag: event.etag, text: event.text });
			}
			return each;
		} catch (err) {
			if (!isOfOneEvent(err)) throw err;
			if (taskIds.length === 1) return each.set(taskIds[0]!, err);
			for (const taskId of taskIds) each.set(taskId, (await this.fetch([taskId])).get(taskId)!);
			if ([...each.values()].every((event) => event instanceof CalDavError)) throw err;
			return each;
		}
	}

	// -- the command -----------------------------------------------------------------------------------------------

	/** Before the first link of the connection the database is backed up. When that fails, nothing is changed. */
	private async backUpOnce(items: readonly Item[]): Promise<void> {
		const isFirst = items.every((item) => item.link === null) && items.some(({ action }) => action.kind === "create" || action.kind === "sync");
		if (!isFirst || this.isBackedUp) return;
		this.assertRunning();
		await this.deps.store.snapshot("pre-sync");
		this.isBackedUp = true;
	}

	/**
	 * The decisions to carry out now: all but those that wait for the user. The ones that wait are stored first. Those the
	 * user chose for stay stored until a later sync finds that they are done, or an app that is killed before the
	 * database was saved would forget that they waited. One that waits and could not be read goes on waiting.
	 */
	private admit(result: CalendarSyncResult, now: readonly Item[], choice: CalendarChoice | undefined): readonly DecidedItem[] {
		const chosen = new Set(choice?.taskIds);
		const decided = now.filter(isDecided);
		const unread = new Set(now.filter((item) => !isDecided(item)).map((item) => item.taskId));
		const gone = new Set(goneAtOnce(decided, this.waiting));
		this.saveWaiting([...[...gone].map((item) => item.taskId), ...[...this.waiting].filter((taskId) => unread.has(taskId))]);
		result.waiting = [...this.waiting].filter((taskId) => !chosen.has(taskId) || unread.has(taskId));
		return decided.flatMap((item) => {
			if (!gone.has(item)) return [item];
			return chosen.has(item.taskId) ? [this.look(this.deps.store.state, item.taskId, item.event, choice?.kind)].filter(isDecided) : [];
		});
	}

	/**
	 * Writes the task changes and links of the items that `choose` lets through, all in one command, and returns the
	 * requests to make. A task or link that changed since it was decided is decided again inside the command, so no
	 * decision from an older state is written; one that has to be read for that waits for the next sync.
	 */
	private async write(result: CalendarSyncResult, label: string, items: readonly Item[], choose: (now: readonly Item[]) => readonly DecidedItem[]): Promise<Outgoing[]> {
		const { taskIds, notes, outgoing } = await this.deps.store.run(
			label,
			(tx) => {
				this.assertRunning();
				const done = { taskIds: [] as ID[], notes: [] as [ID, CalendarTaskNote][], outgoing: [] as Outgoing[] };
				const now = items.map((item) => (isCurrent(item, tx.base) ? item : this.look(tx.base, item.taskId, item.event)));
				for (const item of choose(now)) this.apply(tx, item, done);
				return done;
			},
			{ undoKeepsCalendarLinks: true },
		);
		if (taskIds.length > 0) result.changes.push({ taskIds, write: { wrote: true, label } });
		for (const [taskId, note] of notes) {
			const { lost, ...rest } = note;
			const before = result.notes.get(taskId);
			result.notes.set(taskId, { ...before, ...rest, ...(lost === undefined ? {} : { lost: { ...before?.lost, ...lost } }) });
		}
		return outgoing;
	}

	private apply(tx: Tx, { taskId, link: before, event, action }: DecidedItem, done: { taskIds: ID[]; notes: [ID, CalendarTaskNote][]; outgoing: Outgoing[] }): void {
		if (action.kind === "nothing" || action.kind === "skip") return;
		if (action.kind === "leave") {
			done.notes.push([taskId, { left: action.reason }]);
			return;
		}
		// By the rules of an edit by hand.
		const change = action.kind === "clear" ? { scheduled: null } : action.kind === "sync" ? action.patch : {};
		if (Object.keys(change).length > 0 && this.deps.tasks.updateIn(tx, taskId, change).changed === true) done.taskIds.push(taskId);

		const request = action.kind === "clear" ? action.remove : action.kind === "unlink" ? null : action;
		const link = this.putLink(tx, taskId, request?.link ?? null);
		const note: CalendarTaskNote = {
			...(request !== null && "lost" in request && Object.keys(request.lost).length > 0 ? { lost: request.lost } : {}),
			...(request?.kind === "sync" && request.rewrite ? { rewritten: true } : {}),
			...(request !== null && "putBack" in request && request.putBack ? { putBack: true } : {}),
			...(action.kind === "clear" ? { cleared: true } : {}),
			...(request?.kind === "delete" && request.hadUserText ? { textDeleted: true } : {}),
		};
		if (Object.keys(note).length > 0) done.notes.push([taskId, note]);
		if (request === null || link === null || (request.kind === "sync" && request.send === null)) return;
		done.outgoing.push({ taskId, task: tx.get("tasks", taskId) ?? null, link, before, event, request });
	}

	/** A whole new link, never one spread over the old: `etag`, `base` and `sent` only mean something together. */
	private linkTo(taskId: ID, { etag, base, sent }: LinkToStore, modifiedAt: Instant): CalendarLink {
		return { taskId, calendar: this.deps.connection.id, event: eventName(taskId), etag, base, ...(sent === undefined ? {} : { sent }), modifiedAt };
	}

	private putLink(tx: Tx, taskId: ID, known: LinkToStore | null): CalendarLink | null {
		if (known !== null) return tx.put("calendarLinks", this.linkTo(taskId, known, tx.now));
		tx.remove("calendarLinks", taskId);
		return null;
	}

	// -- sending ---------------------------------------------------------------------------------------------------

	/**
	 * Makes the requests one after another and stores the answers. Returns those to decide again: their task or link
	 * changed before their turn, or their event is another one than the server was told.
	 */
	private async send(result: CalendarSyncResult, outgoing: readonly Outgoing[], onAnswer: () => void): Promise<Outgoing[]> {
		const again: Outgoing[] = [];
		const answers: Answer[] = [];
		if (outgoing.length === 0) return again;
		// Not later with the other changes: an app that is killed in between would find its own delete in the calendar, take
		// it for one of the user and clear the date. Twice, for an edit can come in during the first save.
		const { host } = this.deps.store;
		await host.flush();
		if (host.isDirty) await host.flush();
		if (host.isDirty) throw new SyncStop("not-saved");
		try {
			for (const out of outgoing) {
				// From here to the request there is no await, so it is the task as it is when the request starts.
				this.assertRunning();
				if (!isCurrent(out, this.deps.store.state)) {
					again.push(out);
					continue;
				}
				try {
					const etag = await this.request(out);
					// What was sent, not what the task says now.
					const { mark: _mark, ...base } = out.link.sent ?? {};
					answers.push({ ...out, next: out.request.kind === "delete" ? null : { etag, base } });
					result.sent++;
				} catch (err) {
					if (!(err instanceof CalDavError)) throw err;
					if (err.kind === "changed") {
						this.keepText(result, out.taskId);
						again.push(out);
						continue;
					}
					// The server says that it did not do it. Without an answer that is not known, and the link keeps what was sent.
					if (!err.maybePartial) answers.push({ ...out, next: this.linkAfterRefusal(result, out) });
					if (!isOfOneEvent(err)) throw err;
					this.addFailure(result, err, out.taskId);
				}
				onAnswer();
				if (answers.length === ANSWERS_PER_SAVE) await this.saveAnswers(answers.splice(0));
			}
		} finally {
			await this.saveAnswers(answers);
		}
		return again;
	}

	/** Resolves with the new version of the event, or null when there is none or the server did not say. */
	private async request({ taskId, request }: Outgoing): Promise<string | null> {
		const { api, connection } = this.deps;
		const name = eventName(taskId);
		if (request.kind === "create") return api.createEvent(connection.calendar, name, request.send);
		// Never empty here: the event was read, and the link keeps the version it had.
		const entry = { name, etag: request.link.etag ?? "" };
		if (request.kind === "sync") return api.updateEvent(connection.calendar, entry, request.send ?? "");
		await api.deleteEvent(connection.calendar, entry);
		return null;
	}

	/** What the link says once the server refused the request: what it knew before the send, and of a new event nothing. */
	private linkAfterRefusal(result: CalendarSyncResult, { taskId, before, event, request }: Outgoing): LinkToStore | null {
		const { etag, base } = request.link;
		if (request.kind === "delete") {
			// Closed, the link would say that a crossed out event is as the task wants it. Open, the next sync deletes it, or
			// makes it whole again when its task has a date by then.
			if (isCancelled(event, this.deps.settings.zone())) return request.link;
			this.keepText(result, taskId);
		}
		// A create names no version, so only an older one that is open says something.
		if (request.kind === "create") return before?.sent !== undefined && before.etag === null ? before : null;
		// Over the same version nothing else was learned. An older request over it that is open can still arrive.
		if (before !== null && before.etag === etag) return before;
		// Without the version the next sync reads the event again and finds what it still has to send: the ✓ and the deadline
		// line in `base` are those of the task, whatever the event says. For a cancelled one the version says that it was told of.
		return { etag: Object.keys(base).length === 0 ? etag : null, base };
	}

	/** The event was not deleted after all, nor the text in it. */
	private keepText(result: CalendarSyncResult, taskId: ID): void {
		const { textDeleted: _text, ...rest } = result.notes.get(taskId) ?? {};
		if (Object.keys(rest).length > 0) result.notes.set(taskId, rest);
		else result.notes.delete(taskId);
	}

	/** Stores what the server answered, on each link that still is the one the request was made with. */
	private async saveAnswers(answers: readonly Answer[]): Promise<void> {
		if (answers.length === 0 || this.deps.store.readOnlyState !== null) return;
		try {
			await this.deps.store.run(
				CALENDAR_LINKS_LABEL,
				(tx) => {
					// By its content: a reload from outside makes new records of the same links.
					for (const { taskId, link, next } of answers) if (sameJson(tx.get("calendarLinks", taskId), link)) this.putLink(tx, taskId, next);
				},
				{ undoable: false },
			);
		} catch (err) {
			// Closed meanwhile: the links keep what was sent, and the next sync finds out what arrived.
			if (!isDomainError(err, "ReadOnly")) throw err;
		}
	}

	private addFailure(result: CalendarSyncResult, { kind, message, ...err }: CalDavError | SyncStop, taskId: ID | null): void {
		result.failures.push({ kind, message, retryAfterSec: "retryAfterSec" in err ? err.retryAfterSec : null, taskId });
	}

	private assertRunning(): void {
		const { store } = this.deps;
		if (this.isStopped || store.readOnlyState !== null || store.storableDbId() !== this.dbId) throw new SyncStop("stopped");
	}

	// -- the tasks that wait for a choice --------------------------------------------------------------------------

	/** Loads the tasks that wait when the open database is another one than they were loaded for. */
	private loadWaiting(): void {
		const dbId = this.deps.store.storableDbId();
		if (dbId === this.waitingOf) return;
		this.waitingOf = dbId;
		this.waiting = new Set(dbId === null ? [] : readWaiting(this.deps.waiting.load(dbId)));
	}

	/** A storage that fails keeps them in memory only. */
	private saveWaiting(taskIds: readonly ID[]): void {
		const isSame = taskIds.length === this.waiting.size && taskIds.every((taskId) => this.waiting.has(taskId));
		if (isSame || typeof this.waitingOf !== "string") return;
		this.waiting = new Set(taskIds);
		try {
			this.deps.waiting.save(this.waitingOf, taskIds.length === 0 ? null : { v: 1, taskIds: [...taskIds] });
		} catch (err) {
			console.warn("Logwell: could not save the tasks waiting for a choice about the calendar.", err);
		}
	}
}
