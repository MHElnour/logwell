import { expect } from "vitest";
import { type CalDavApi, type CalDavCalendar, type CalDavEntry, CalDavError, type CalDavErrorKind, type CalDavEvent, type CalDavState, MemoryCalendarWaiting, MemoryRenameQueue } from "../../src/app/ports";
import { CalendarSync, type CalendarSyncOptions, type CalendarSyncResult } from "../../src/app/CalendarSync";
import { eventName } from "../../src/domain/caldav/decision";
import { newEvent, type ParsedEvent, readEvent, updatedEvent } from "../../src/domain/caldav/event";
import type { Clock } from "../../src/domain/ports";
import { type CalendarLink, calendarLinkId, type ID, type Task } from "../../src/domain/types";
import { edited, type EventEdit } from "../domain/caldav-fixtures";
import { type FakeClock, sequentialIds } from "../helpers";
import { day, makeTask, timed } from "../persistence/fixtures";
import { type AppHarness, appHarness, reopen } from "./harness";

// A real app store, calendar servers in memory and the calendar syncs between them (#37).

const CALENDAR_URL = "https://cloud.example.com/dav/calendars/sam/logwell/";
export const CONNECTION = "c-1";
export const ZONE = "Europe/Berlin";

/**
 * What goes wrong with one request.
 * - `lost before`, `lost after`: no answer; the server took it only in the second case.
 * - `late`: no answer; it reaches the server when the test calls `arrive`.
 * - `refused`, `password`, `wait`, `broken`: HTTP 403, 401, 429 and 500, and nothing was done.
 * - `no password`: the client has none to send, so the server never sees the request.
 * - `broken after`: HTTP 500 although the server took it.
 * - `changed`: somebody writes the event right before the request.
 * - `offline`: this and every later request get no answer, until `isOffline` is set back.
 */
export type Fault = "lost before" | "lost after" | "late" | "refused" | "password" | "no password" | "wait" | "broken" | "broken after" | "changed" | "offline";

const ANSWERS: Record<Exclude<Fault, "changed">, [CalDavErrorKind, { retryAfterSec?: number; maybePartial?: boolean }]> = {
	"lost before": ["network", { maybePartial: true }],
	"lost after": ["network", { maybePartial: true }],
	late: ["network", { maybePartial: true }],
	offline: ["network", { maybePartial: true }],
	refused: ["refused", {}],
	password: ["unauthorized", {}],
	"no password": ["no-password", {}],
	wait: ["rate-limited", { retryAfterSec: 120 }],
	broken: ["server", { maybePartial: true }],
	"broken after": ["server", { maybePartial: true }],
};
const IS_TAKEN: ReadonlySet<Fault> = new Set(["lost after", "broken after"]);

type RequestKind = "state" | "list" | "read" | "create" | "update" | "delete";
const WRITES: readonly RequestKind[] = ["create", "update", "delete"];
export interface CalendarRequest {
	kind: RequestKind;
	names: readonly string[];
	/** The text of a create or an update. */
	text: string | null;
	/** The version an update or a delete names. */
	etag?: string;
}

/** The user's own things in the same calendar. */
const FOREIGN: readonly (readonly [string, string])[] = [
	["6f1c2a34-0000-4000-8000-000000000001.ics", newEvent(makeTask("x", { title: "Dinner with Ann", scheduled: timed("2026-10-03T19:00") }), "6f1c2a34-0000-4000-8000-000000000001", "2026-09-01T08:00:00.000Z")],
	["buy-milk.ics", "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:buy-milk\r\nDTSTAMP:20260901T080000Z\r\nSUMMARY:Buy milk\r\nEND:VTODO\r\nEND:VCALENDAR\r\n"],
	// Named as Logwell names events, but of a task that is not in this database.
	["logwell-of-another-vault.ics", newEvent(makeTask("y", { title: "Water the plants", scheduled: day("2026-10-04") }), "logwell-of-another-vault", "2026-09-01T08:00:00.000Z")],
];

/** A calendar server in memory. It gives every version once, so a write that names an older one is refused. */
export class FakeCalendar implements CalDavApi {
	readonly events = new Map<string, { etag: string; text: string }>();
	/** Every request, in order, also those that failed. */
	readonly requests: CalendarRequest[] = [];
	/** What goes wrong with the n-th request from now on, counted from 1 (`failNext`). */
	private readonly faults = new Map<number, Fault>();
	/** Called when a request starts, before the server sees it. A throw leaves the request undone, as when the app is killed. */
	onRequest: ((request: CalendarRequest) => void | Promise<void>) | null = null;
	/** Called once the server took a write, before Logwell has the answer. `before`: the text of the event until then, if it was there. */
	onTaken: ((request: CalendarRequest, before: string | null) => void) | null = null;
	/** The address of the calendar. */
	url = CALENDAR_URL;
	/** The calendar is there. A server can go on answering for a deleted one. */
	exists = true;
	/** Whether the answer to a write has the new version of the event, and the state one of the calendar. */
	givesVersions = true;
	isOffline = false;
	/** The writes that got no answer and reach the server only with `arrive`. */
	readonly onTheirWay: { request: CalendarRequest; send: () => void }[] = [];
	private version = 0;

	constructor(
		private readonly clock: Clock & Pick<FakeClock, "advance">,
		/** What a delete of an event that is gone answers: 404 (Radicale), which is no failure, or 412 (Nextcloud). */
		readonly server: "radicale" | "nextcloud" = "radicale",
	) {
		for (const [name, text] of FOREIGN) this.put(name, text);
	}

	/** Something goes wrong with the n-th next request (1: the next one). */
	failNext(n: number, fault: Fault): void {
		this.faults.set(this.requests.length + n, fault);
	}

	clearFaults(): void {
		this.faults.clear();
		this.isOffline = false;
	}

	/** The requests that got no answer reach the server now. */
	arrive(): void {
		for (const { send } of this.onTheirWay.splice(0)) {
			try {
				send();
			} catch {
				// Refused by its version: nobody is there to read the answer.
			}
		}
	}

	/** The names in the writes since request `from`, in order, with what was done. */
	writes(from = 0): string[] {
		return this.requests.slice(from).filter((r) => WRITES.includes(r.kind)).map((r) => `${r.kind} ${r.names[0]}`);
	}

	// -- what the user does in a calendar app --------------------------------------------------------------------

	put(name: string, text: string): string {
		const etag = `"v${++this.version}"`;
		this.events.set(name, { etag, text });
		return etag;
	}

	/** The text of an event (throws when it is not there). */
	text(name: string): string {
		const event = this.events.get(name);
		if (event === undefined) throw new Error(`no event ${name}`);
		return event.text;
	}

	edit(name: string, change: EventEdit): void {
		this.put(name, edited(this.text(name), change));
	}

	cancel(name: string): void {
		this.edit(name, { more: ["STATUS:CANCELLED"] });
	}

	remove(name: string): void {
		if (this.events.delete(name)) this.version++;
	}

	/** Nothing that is not Logwell's was read or changed. */
	expectForeignUntouched(): void {
		for (const [name, text] of FOREIGN) expect(this.events.get(name)?.text, name).toBe(text);
		const names = new Set(FOREIGN.map(([name]) => name));
		expect(this.requests.flatMap((r) => r.names).filter((name) => names.has(name))).toEqual([]);
	}

	// -- the server ----------------------------------------------------------------------------------------------

	async findHome(server: string): Promise<string> {
		return `${server}dav/calendars/sam/`;
	}

	async listCalendars(): Promise<CalDavCalendar[]> {
		return [{ url: this.url, name: "Errands" }];
	}

	/** A new calendar in place of the one before: only what is not Logwell's is in it. */
	async createCalendar(home: string, address: string, name: string): Promise<CalDavCalendar> {
		this.url = `${home}${address}/`;
		this.exists = true;
		this.events.clear();
		for (const [event, text] of FOREIGN) this.put(event, text);
		return { url: this.url, name };
	}

	calendarState(calendar: string): Promise<CalDavState> {
		return this.answer(calendar, { kind: "state", names: [], text: null }, () => (this.exists ? { exists: true, version: this.givesVersions ? `s${this.version}` : null } : { exists: false }));
	}

	listEvents(calendar: string): Promise<CalDavEntry[]> {
		return this.answer(calendar, { kind: "list", names: [], text: null }, () => [...this.events].map(([name, { etag }]) => ({ name, etag })));
	}

	readEvents(calendar: string, names: readonly string[]): Promise<Map<string, CalDavEvent | null>> {
		return this.answer(calendar, { kind: "read", names, text: null }, () =>
			new Map(names.map((name) => {
				const event = this.events.get(name);
				return [name, event === undefined ? null : { name, ...event }];
			})),
		);
	}

	createEvent(calendar: string, name: string, text: string): Promise<string | null> {
		return this.answer(calendar, { kind: "create", names: [name], text }, () => {
			if (this.events.has(name)) throw new CalDavError("changed", "There is one with that name.");
			return this.versionOf(this.put(name, text));
		});
	}

	updateEvent(calendar: string, { name, etag }: CalDavEntry, text: string): Promise<string | null> {
		return this.answer(calendar, { kind: "update", names: [name], text, etag }, () => {
			if (this.events.get(name)?.etag !== etag) throw new CalDavError("changed", "It has another version.");
			return this.versionOf(this.put(name, text));
		});
	}

	deleteEvent(calendar: string, { name, etag }: CalDavEntry): Promise<void> {
		return this.answer(calendar, { kind: "delete", names: [name], text: null, etag }, () => {
			const event = this.events.get(name);
			if (event === undefined && this.server === "radicale") return;
			if (event?.etag !== etag) throw new CalDavError("changed", "It has another version.");
			this.remove(name);
		});
	}

	private versionOf(etag: string): string | null {
		return this.givesVersions ? etag : null;
	}

	private async answer<T>(calendar: string, request: CalendarRequest, send: () => T): Promise<T> {
		expect(calendar).toBe(this.url);
		this.requests.push(request);
		const fault = this.faults.get(this.requests.length);
		// Time goes by, so no two sends have the same mark.
		this.clock.advance(250);
		await this.onRequest?.(request);
		const isWrite = WRITES.includes(request.kind);
		const take = (): T => {
			const before = this.events.get(request.names[0] ?? "")?.text ?? null;
			const out = send();
			if (isWrite) this.onTaken?.(request, before);
			return out;
		};
		if (fault === "offline") this.isOffline = true;
		if (fault === "changed") {
			const event = this.events.get(request.names[0] ?? "");
			if (isWrite && event !== undefined) this.put(request.names[0]!, event.text);
		}
		const failed = this.isOffline ? "offline" : fault;
		if (failed === undefined || failed === "changed") return take();
		if (isWrite && failed === "late") this.onTheirWay.push({ request, send: take });
		if (isWrite && IS_TAKEN.has(failed)) take();
		const [kind, options] = ANSWERS[failed];
		throw new CalDavError(kind, `Calendar: ${failed}.`, { ...options, maybePartial: isWrite && options.maybePartial === true });
	}
}

export interface CalendarHarness {
	/** The open app: replaced by a restart. */
	h: AppHarness;
	server: FakeCalendar;
	/** The sync of the open app. */
	readonly engine: CalendarSync;
	/** All of them; `server` is the first. */
	servers: FakeCalendar[];
	/** What this device keeps, also after a restart. */
	waiting: MemoryCalendarWaiting;
	/** With the n-th calendar, as in all that follows: 0 is the first. */
	sync(options?: CalendarSyncOptions, n?: number): Promise<CalendarSyncResult>;
	/** Obsidian is closed and opened again. `killed`: what was not saved is gone. */
	restart(options?: { killed?: boolean }): Promise<void>;
	/** The task with this id (throws when there is none). */
	task(id: ID): Task;
	link(id: ID, n?: number): CalendarLink | undefined;
	/** What the event of a task says, or null when it is not there (throws when it cannot be read). */
	event(id: ID, n?: number): ParsedEvent | null;
	/** The task and its event are there, say the same, and nothing is open between them. */
	expectAgreed(id: ID, n?: number): void;
}

/** `tasks` are in the database before the first sync. */
export async function calendarHarness({ tasks = [], server = "radicale", calendars = 1 }: { tasks?: readonly Task[]; server?: FakeCalendar["server"]; calendars?: number } = {}): Promise<CalendarHarness> {
	const h = await appHarness();
	for (const task of tasks) h.addTask(task);
	if (tasks.length > 0) await h.saveNow();
	const ids = sequentialIds("c");
	const connections = Array.from({ length: calendars }, (_, n) => ({ id: n === 0 ? CONNECTION : `c-${n + 1}`, calendar: n === 0 ? CALENDAR_URL : CALENDAR_URL.replace("logwell", `logwell-${n + 1}`) }));
	const servers = connections.map(({ calendar }) => Object.assign(new FakeCalendar(h.clock, server), { url: calendar }));
	const waitings = connections.map(() => new MemoryCalendarWaiting());
	const enginesOf = ({ app }: AppHarness): CalendarSync[] =>
		connections.map((connection, n) => new CalendarSync({ store: app.store, tasks: app.tasks, settings: { zone: () => ZONE }, api: servers[n]!, connection, waiting: waitings[n]! }));
	let engines = enginesOf(h);
	const c: CalendarHarness = {
		h,
		server: servers[0]!,
		get engine() {
			return engines[0]!;
		},
		servers,
		waiting: waitings[0]!,
		sync(options, n = 0) {
			h.clock.advance(60_000);
			return engines[n]!.sync(options);
		},
		async restart(options = {}) {
			for (const engine of engines) engine.stop();
			c.h = await reopen(c.h, new MemoryRenameQueue(), { ...options, ids });
			engines = enginesOf(c.h);
		},
		task(id) {
			const task = c.h.app.store.state.tasks.get(id);
			if (task === undefined) throw new Error(`no task ${id}`);
			return task;
		},
		link: (id, n = 0) => c.h.app.store.state.calendarLinks.get(calendarLinkId(connections[n]!.id, id)),
		event(id, n = 0) {
			const event = servers[n]!.events.get(eventName(id));
			if (event === undefined) return null;
			const read = readEvent(event.text, ZONE);
			if (read.kind !== "event") throw new Error(`the event of ${id} cannot be read`);
			return read;
		},
		expectAgreed(id, n = 0) {
			const link = c.link(id, n);
			const event = servers[n]!.events.get(eventName(id));
			expect(event, `the event of ${id}`).toBeDefined();
			expect(updatedEvent(event!.text, c.task(id), "2030-01-01T00:00:00.000Z", "chosen"), `the event of ${id}`).toBe(event!.text);
			expect(link, `the link of ${id}`).toMatchObject({ calendar: connections[n]!.id, event: eventName(id) });
			expect(link?.sent, `an open send of ${id}`).toBeUndefined();
			if (servers[n]!.givesVersions) expect(link?.etag, `the version of ${id}`).toBe(event!.etag);
		},
	};
	return c;
}
