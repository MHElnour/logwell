import { describe, expect, it } from "vitest";
import { CALENDAR_LATE_LABEL, CALENDAR_SYNC_LABEL, type CalendarChoice, type CalendarSyncOptions, type CalendarSyncResult } from "../../src/app/CalendarSync";
import { eventName } from "../../src/domain/caldav/decision";
import { type ParsedEvent, readEvent, readSyncedValues, syncsToCalendar } from "../../src/domain/caldav/event";
import { isDomainError } from "../../src/domain/errors";
import { sameJson } from "../../src/domain/text";
import type { CalendarLink, DateSpec, ID, Task } from "../../src/domain/types";
import type { TaskPatch } from "../../src/app/TaskService";
import type { CalendarWaiting } from "../../src/app/ports";
import type { AppEvents } from "../../src/app/store";
import type { DbData } from "../../src/persistence/schema";
import { unmarked } from "../domain/caldav-fixtures";
import { at, day, load, makeTask } from "../persistence/fixtures";
import { type CalendarHarness, calendarHarness, type CalendarRequest, CONNECTION, type Fault, ZONE } from "./calendar-harness";
import { type AppHarness, loadFile, otherDevice } from "./harness";
import { seededRandom } from "./task-index-seed";

// Random steps on both sides of the calendar sync, with faults, stops and restarts between any two requests (#37). What
// the user does in the calendar has values that occur once, so it is known of each what became of it: Logwell took it, or
// a result said that it was lost. A failure names its seed: CHECKPOINT_CALENDAR_SEEDS=417-417 runs that one alone, and
// CHECKPOINT_CALENDAR_SEEDS=1-20000 many of them.

const [FIRST = 1, LAST = 400] = (process.env.CHECKPOINT_CALENDAR_SEEDS ?? "").split("-").filter(Boolean).map(Number);
const STEPS = 30;
const FAULTS: readonly Fault[] = ["lost before", "lost after", "late", "late", "refused", "password", "wait", "broken", "broken after", "changed", "offline"];
/** The command of the sync that stores what the server answered. */
const ANSWERS_LABEL = "Calendar sync links";
/** Its next dates are never one that a step sets. */
const REPEATS = { freq: "daily", interval: 40, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } as const;

type Field = "title" | "scheduled" | "plannedDurationMin";
/** One value the user gave an event in the calendar. */
interface Edit {
	field: Field;
	value: string | number | DateSpec;
	/** A sync gave it to the task. */
	taken: boolean;
	/** That is in the file. */
	isSaved: boolean;
	/** A result said that it was lost. */
	told: boolean;
	/** A sync may still take it although it was `told`. After a kill: the database did not hold yet that it was dealt with. */
	again: boolean;
	/** Logwell wrote another value over it. */
	over: boolean;
	/** The user did, during a sync that can have read it before. */
	isStale?: true;
}
/** The user deleted or cancelled an event. `told`: a result or a clear answered it, or nothing has to. */
interface Removal {
	told: boolean;
	/** Logwell put the event back. */
	back: boolean;
}

class Killed extends Error {}

/** The links with the first calendar, by task. */
function linksOf({ calendarLinks }: Pick<DbData, "calendarLinks">): ReadonlyMap<ID, CalendarLink> {
	return new Map([...calendarLinks.values()].filter(({ calendar }) => calendar === CONNECTION).map((link) => [link.taskId, link]));
}

function idOf(name: string): ID {
	return name.slice("logwell-".length, -".ics".length);
}

function says(text: string | null, field: Field): unknown {
	if (text === null) return undefined;
	const read = readEvent(text, ZONE) as ParsedEvent;
	return field === "title" ? read.summary.replace(/^✓ /u, "") : field === "scheduled" ? read.start : read.minutes;
}

/** Whether the link knows this value of the event, so a sync dealt with it. */
function knows(link: CalendarLink | undefined, { field, value }: Edit): boolean {
	return [link?.base, link?.sent].some((values) => values !== undefined && sameJson(readSyncedValues(values)?.task[field], value));
}

function isDelete({ sent }: CalendarLink): boolean {
	return sent !== undefined && sent.title === undefined;
}

function isUnknown({ base, sent }: CalendarLink): boolean {
	return base.title === undefined && sent?.title === undefined;
}

class Simulation {
	readonly log: string[] = [];
	readonly wrong: string[] = [];
	private readonly edits = new Map<ID, Edit[]>();
	private readonly removals = new Map<ID, Removal>();
	/** Events that lost their link when the database went back to an older one, and creates that came late (limit a). */
	private readonly orphans = new Set<ID>();
	/** Those that have a link again which the file does not hold yet: without it they are as the restore left them. */
	private readonly linkedAgain = new Set<ID>();
	/** Creates that came late after the event of that task was deleted while its link is there: it takes what they say (limit d). */
	private readonly lateCreates = new Map<ID, string>();
	/**
	 * Updates and deletes without an answer that a restore outlived. `isClosed`: a sync then found both sides equal and
	 * closed the link over the version the request names, before or after it came. Once it is also `isTaken`, the next sync
	 * takes what it did for the user's doing (limit g).
	 */
	private readonly outlived = new Map<CalendarRequest, { isClosed: boolean; isTaken: boolean }>();
	private readonly lateDeletes = new Set<ID>();
	/** What a late update of that kind wrote. */
	private readonly lateUpdates = new Map<ID, string>();
	private readonly backups: string[] = [];
	/** Another device with the same database that does not sync the calendar. */
	private other: AppHarness | null = null;
	private count = 0;
	private isKilled = false;
	private isSyncing = false;
	private isArriving = false;
	/** Limit a in the second calendar: a restore can have left any of its events without a link. */
	private isRestored = false;

	private constructor(
		readonly c: CalendarHarness,
		private readonly random: () => number,
		private readonly hasOther: boolean,
	) {}

	static async start(seed: number): Promise<Simulation> {
		const random = seededRandom(seed);
		const tasks = [
			makeTask("t1", { title: "Call the bank", scheduled: at("2026-10-05", "10:00") }),
			makeTask("t2", { title: "Pay the rent", scheduled: day("2026-10-06") }),
			makeTask("t3", { title: "Buy milk", scheduled: at("2026-10-07", "12:00"), plannedDurationMin: 20 }),
			makeTask("t4", { title: "Clean the kitchen" }),
			makeTask("t5", { title: "Water the plants", scheduled: day("2026-10-08") }),
		];
		const c = await calendarHarness({ tasks, server: random() < 0.5 ? "radicale" : "nextcloud", calendars: 2 });
		await c.h.saveNow();
		c.server.givesVersions = random() < 0.8;
		const s = new Simulation(c, random, seed % 2 === 0);
		s.listen();
		c.server.onTaken = (request, before) => s.taken(request, before);
		s.backups.push(c.h.dbText());
		return s;
	}

	// -- what may happen -------------------------------------------------------------------------------------------

	private listen(): void {
		this.c.h.app.store.bus.on("changed", (change) => this.changed(change));
	}

	private changed({ label, changes = [], base }: AppEvents["changed"]): void {
		for (const { c, id: key, before, after } of changes) {
			const link = c === "calendarLinks" ? ((after ?? before) as CalendarLink) : undefined;
			if (link !== undefined && link.calendar !== CONNECTION) continue;
			const id = link?.taskId ?? key;
			if (c === "calendarLinks" && after !== undefined && this.orphans.delete(id)) this.linkedAgain.add(id);
			if (c === "calendarLinks" && label === CALENDAR_SYNC_LABEL && after !== undefined) {
				const { sent, etag } = after as CalendarLink;
				for (const [request, state] of this.outlived) {
					if (request.names[0] !== eventName(id)) continue;
					state.isClosed = sent === undefined && etag === request.etag;
					this.allowLate(request);
				}
			}
			// No link, or a delete is open, as the task needs no event or a request was answered. An event that comes back after
			// an Undo of that does so without a word (limit c).
			const task = this.c.h.app.store.state.tasks.get(id);
			const isNeeded = task?.status === "open" && syncsToCalendar(task);
			if (c === "calendarLinks" && (after === undefined || isDelete(after as CalendarLink)) && (!isNeeded || label === ANSWERS_LABEL)) this.settle(id);
			// A cancelled event comes back without a word when its task had no link, or was finished and is opened again (limit f).
			const isFinished = task?.status === "completed" && (after as CalendarLink | undefined)?.sent === undefined;
			if (c === "calendarLinks" && (before === undefined || isFinished) && this.isCancelled(id)) {
				for (const edit of this.editsOf(id)) if (!edit.taken && !edit.told) Object.assign(edit, { told: true, again: true });
				this.settle(id);
			}
			// Of a task in the Trash or gone, a restored link does not say what its event said, so nobody can tell what the user set.
			if (c === "calendarLinks" && after !== undefined && isDelete(after as CalendarLink) && !this.c.h.app.store.state.tasks.has(id) && isUnknown(before as CalendarLink)) {
				for (const edit of this.editsOf(id)) edit.told = true;
			}
			const isSync = label === CALENDAR_SYNC_LABEL || label === CALENDAR_LATE_LABEL;
			if (!label.startsWith(CALENDAR_SYNC_LABEL)) continue;
			if (c === "calendarLinks") continue;
			if (!isSync || c !== "tasks" || before === undefined || after === undefined) {
				this.wrong.push(`${label} changed ${c} ${id}, which it never may`);
				continue;
			}
			this.pulled(id, before as Task, after as Task);
		}
		const cleared = changes.filter((ch) => ch.c === "tasks" && (ch.after as Task | undefined)?.scheduled === null && label === CALENDAR_SYNC_LABEL).length;
		if (cleared >= 5 && this.choice?.kind !== "clear") this.wrong.push(`${cleared} dates cleared at once`);
		if (label.startsWith(CALENDAR_SYNC_LABEL) && base === undefined) this.wrong.push("a sync replaced the database");
	}

	/** A sync changed the task: only to what the user did in the calendar, and once. */
	private pulled(id: ID, before: Task, after: Task): void {
		for (const field of ["title", "scheduled", "plannedDurationMin"] as const) {
			const value = after[field];
			if (sameJson(before[field], value)) continue;
			this.log.push(`    ${id} ${field} <- ${JSON.stringify(value)}`);
			if (field === "scheduled" && value === null) {
				const removal = this.removals.get(id);
				// Of a task that waits, the user chose it, also when its event went with a delete by Logwell before a restore.
				if (this.choice?.kind === "clear" && this.waited.has(id)) this.settle(id);
				else if (removal === undefined && !this.lateDeletes.delete(id)) this.wrong.push(`the date of ${id} was cleared, but nobody removed its event`);
				else if (removal !== undefined) removal.told = true;
				continue;
			}
			const edit = [...this.editsOf(id)].reverse().find((e) => e.field === field && sameJson(e.value, value) && !e.taken && (!e.told || e.again));
			if (edit !== undefined) edit.taken = true;
			else if (![this.lateCreates, this.lateUpdates].some((late) => sameJson(says(late.get(id) ?? null, field), value))) this.wrong.push(`${id} got the ${field} ${JSON.stringify(value)}, which nobody set in the calendar since`);
		}
	}

	/** The server took a write of Logwell. */
	private taken(request: CalendarRequest, before: string | null): void {
		const { kind, names } = request;
		const id = idOf(names[0]!);
		const late = this.outlived.get(request);
		// A delete of an event that is gone does nothing.
		if (late !== undefined && before !== null) {
			late.isTaken = true;
			this.allowLate(request);
		}
		const now = this.c.server.events.get(names[0]!)?.text ?? null;
		for (const edit of this.editsOf(id)) if (sameJson(says(before, edit.field), edit.value) && !sameJson(says(now, edit.field), edit.value)) edit.over = true;
		const removal = this.removals.get(id);
		if (removal !== undefined && kind !== "delete") removal.back = true;
		if (!this.isArriving) this.kill(0.01);
	}

	/** What a sync may take of a request that a restore outlived (limit g). */
	private allowLate(request: CalendarRequest): void {
		const late = this.outlived.get(request)!;
		if (!late.isClosed || !late.isTaken) return;
		const id = idOf(request.names[0]!);
		if (request.kind === "delete") this.lateDeletes.add(id);
		else this.lateUpdates.set(id, request.text!);
	}

	/** Nobody has to be told of the removal: the task had no event for a while. */
	private settle(id: ID): void {
		const removal = this.removals.get(id);
		if (removal !== undefined) removal.told = true;
	}

	private isCancelled(id: ID): boolean {
		const text = this.c.server.events.get(eventName(id))?.text;
		return text !== undefined && (readEvent(text, ZONE) as ParsedEvent).cancelled;
	}

	private editsOf(id: ID): Edit[] {
		return this.edits.get(id) ?? [];
	}

	// -- a sync ----------------------------------------------------------------------------------------------------

	private choice: CalendarSyncOptions["choice"];
	/** The tasks the choice is for. */
	private waited: ReadonlySet<ID> = new Set();
	/** The events the sync asked for. */
	private readonly read = new Set<string>();

	/** Of the user, for all that wait. */
	private choose(): CalendarChoice {
		return { kind: this.chance(0.5) ? "clear" : "putBack", taskIds: (this.c.waiting.load("db-1") as CalendarWaiting | null)?.taskIds ?? [] };
	}

	async sync(options: CalendarSyncOptions = {}, isQuiet = false): Promise<CalendarSyncResult | null> {
		this.choice = options.choice;
		this.waited = new Set(options.choice?.taskIds);
		this.read.clear();
		const { server } = this.c;
		let isStopped = false;
		server.onRequest = async (request) => {
			this.log.push(`    ${request.kind} ${request.names.join(" ")}`);
			this.noteSaved();
			if (request.kind === "read") for (const name of request.names) this.read.add(name);
			if (isQuiet) return;
			this.kill(0.01);
			if (this.chance(0.01)) {
				this.log.push("    stop");
				isStopped = true;
				this.c.engine.stop();
			}
			if (this.chance(0.15)) await this.step(true);
			this.kill(0.01);
		};
		this.isSyncing = !isQuiet;
		try {
			const result = await this.c.sync(options);
			this.told(result);
			// Obsidian closes.
			if (isStopped) await this.restart(this.chance(0.5));
			await this.syncSecond();
			return result;
		} catch (err) {
			if (!(err instanceof Killed)) throw err;
			await this.restart(true);
			return null;
		} finally {
			this.isSyncing = false;
			server.onRequest = null;
			for (const [id, edits] of this.edits) this.edits.set(id, edits.filter((edit) => edit.isStale !== true || edit.taken));
		}
	}

	/** The second calendar, where nobody changes an event: it follows the tasks, and changes none. */
	private async syncSecond(): Promise<void> {
		const { waiting, ...result } = await this.c.sync({}, 1);
		expect(result).toMatchObject({ failures: [], changes: [] });
		// A restore brought tasks back whose events went with them.
		if (waiting.length > 0) expect(await this.c.sync({ choice: { kind: "putBack", taskIds: waiting } }, 1)).toMatchObject({ failures: [], changes: [], waiting: [] });
	}

	/** Every value that was written over, and every removed event that is back, was in this result or an earlier one. */
	private told(result: CalendarSyncResult): void {
		this.log.push(`    = ${JSON.stringify({ failures: result.failures.map((f) => f.kind), notes: [...result.notes], waiting: result.waiting })}`);
		for (const [id, note] of result.notes) {
			for (const edit of this.editsOf(id)) if (sameJson(note.lost?.[edit.field], edit.value)) edit.told = true;
			if (note.putBack === true) this.settle(id);
			if (note.left !== undefined) this.wrong.push(`the event of ${id} was left alone`);
		}
		this.checkTold();
	}

	private checkTold(): void {
		for (const [id, edits] of this.edits) for (const edit of edits) if (edit.over && !edit.taken && !edit.told) this.wrong.push(`the ${edit.field} ${JSON.stringify(edit.value)} of ${id} was lost without a word`);
		for (const [id, removal] of this.removals) if (removal.back && !removal.told) this.wrong.push(`the event of ${id} came back without a word`);
		for (const [id, removal] of this.removals) if (removal.back) this.removals.delete(id);
	}

	private noteSaved(): void {
		if (this.c.h.store.isDirty) return;
		this.linkedAgain.clear();
		for (const edits of this.edits.values()) for (const edit of edits) edit.isSaved = edit.taken;
	}

	private kill(chance: number): void {
		if (!this.isSyncing || this.isKilled || !this.chance(chance)) return;
		this.isKilled = true;
		this.log.push("    killed");
		throw new Killed();
	}

	private async restart(killed: boolean): Promise<void> {
		this.noteSaved();
		this.log.push(killed ? "  restart after a kill" : "  restart");
		const links = linksOf(this.c.h.app.store.state);
		await this.c.restart({ killed });
		this.isKilled = false;
		this.listen();
		if (killed) this.wentBack(links, "kill");
	}

	/** The database is an older one now, or has records of one. Only a restore can leave an event without task and link. */
	private wentBack(links: ReadonlyMap<ID, CalendarLink>, why: "kill" | "reload" | "restore" | "merge"): void {
		const { state } = this.c.h.app.store;
		for (const id of new Set([...links.keys(), ...this.edits.keys(), ...this.removals.keys()])) {
			const link = linksOf(state).get(id);
			if (link === undefined) {
				if (why === "restore" || (why !== "merge" && this.linkedAgain.has(id))) this.orphans.add(id);
				this.settle(id);
			}
			if (why === "restore" || why === "merge") continue;
			const event = this.c.server.events.get(eventName(id));
			const text = event?.text ?? null;
			// Decided over this version of the event, with all it says.
			const isSent = link?.sent !== undefined && link.etag === event?.etag;
			// The answer is forgotten, so the cancelled event is on its way back again, without a word of what was set in it since.
			const isComingBack = link?.sent !== undefined && link.base.title === undefined && this.isCancelled(id);
			// The user wrote over the others since.
			this.edits.set(id, this.editsOf(id).filter((e) => e.over || sameJson(says(text, e.field), e.value)));
			for (const edit of this.editsOf(id)) {
				// The result of the sync that was cut off told nobody. What its link has, and what is gone, is not found anew.
				if (edit.over || isSent || knows(link, edit)) edit.told = true;
				else if (isComingBack && !edit.taken) Object.assign(edit, { told: true, again: true });
				else if (edit.taken || edit.told) Object.assign(edit, { taken: edit.isSaved, again: !edit.isSaved });
			}
			// The same for an event that was on its way back.
			if (link?.sent !== undefined || this.removals.get(id)?.back === true) this.settle(id);
		}
	}

	// -- the steps -------------------------------------------------------------------------------------------------

	private chance(p: number): boolean {
		return this.random() < p;
	}

	private pick<T>(from: readonly T[]): T | undefined {
		return from[Math.floor(this.random() * from.length)];
	}

	private anyDate(): DateSpec {
		const n = ++this.count;
		const date = `2026-11-${String(1 + (n % 28)).padStart(2, "0")}`;
		return this.chance(0.3) ? day(`20${27 + Math.floor(n / 28)}-${date.slice(5)}`) : at(`20${27 + Math.floor(n / 28)}-${date.slice(5)}`, `${String(this.pick([8, 9, 10, 14, 17])!).padStart(2, "0")}:00`);
	}

	/** One step of the user, in Logwell or in the calendar. */
	async step(isDuringSync = false): Promise<void> {
		this.noteSaved();
		if (this.hasOther && this.chance(0.08)) return this.editElsewhere();
		if (this.chance(0.45)) return this.inCalendar();
		const { h } = this.c;
		const { app } = h;
		const act = this.random();
		const task = this.pick([...app.store.state.tasks.values()]);
		const say = (what: string): void => void this.log.push(`  ${what} ${task?.id ?? ""}`);
		try {
			if (act < 0.08) {
				const { id } = await app.tasks.create({ title: `Task ${++this.count}`, scheduled: this.anyDate() }).then((r) => r.task);
				this.log.push(`  new ${id}`);
			} else if (act < 0.14) {
				say("undo");
				await app.store.undo();
			} else if (act < 0.18) {
				const batch = this.pick([...app.store.state.trash.keys()]);
				if (batch === undefined) return;
				say(`trash ${batch}`);
				await (this.chance(0.7) ? app.tasks.restore(batch) : this.chance(0.5) ? app.tasks.purge(batch) : app.tasks.emptyTrash());
			} else if (act < 0.28) {
				say("save");
				await h.saveNow(h.store);
				if (this.chance(0.4)) this.backups.push(h.dbText());
			} else if (act < 0.31) {
				await this.replace();
			} else if (task === undefined) {
				return;
			} else if (act < 0.6) {
				const patch: TaskPatch = this.pick<TaskPatch>([{ title: `Task ${++this.count}` }, { scheduled: this.anyDate() }, { scheduled: this.anyDate() }, { scheduled: null }, { plannedDurationMin: 640 + ++this.count }, { deadline: day("2026-12-24") }])!;
				say(JSON.stringify(patch));
				await app.tasks.update(task.id, patch);
			} else if (act < 0.76) {
				say(task.status === "open" ? "finish" : "reopen");
				await (task.status === "open" ? app.tasks.complete(task.id) : app.tasks.reopen(task.id));
			} else if (act < 0.84) {
				say("delete");
				await app.tasks.delete(task.id);
			} else if (act < 0.9) {
				say("repeat");
				await app.recurrence.setRepeat(task.id, task.repeat === null ? REPEATS : null);
			} else if (act < 0.95) {
				say("requests arrive");
				this.arrive();
			} else if (!isDuringSync) {
				await this.restart(this.chance(0.5));
			}
		} catch (err) {
			// What the app refuses, such as an Undo over a later change.
			if (!isDomainError(err)) throw err;
			this.log.push(`    refused: ${err.message}`);
		}
	}

	private async replace(): Promise<void> {
		const { h } = this.c;
		const backup = this.pick(this.backups)!;
		const preview = h.app.data.previewImport(backup);
		if (!preview.ok) throw new Error(preview.message);
		const isMerge = this.chance(0.5);
		this.log.push(isMerge ? "  merge a backup" : "  restore a backup");
		this.isRestored ||= !isMerge;
		const links = linksOf(h.app.store.state);
		const { calendarLinks } = h.app.store.state;
		await (isMerge ? h.app.data.importMerge(preview.preview) : h.app.data.importReplace(preview.preview));
		if (!isMerge) for (const { request } of this.c.server.onTheirWay) if (request.kind !== "create") this.outlived.set(request, { isClosed: false, isTaken: false });
		if (isMerge) this.merged(calendarLinks, load(backup).calendarLinks);
		this.wentBack(links, isMerge ? "merge" : "restore");
	}

	/** Another device edits the file as it was saved last, and the file comes back. What this device had not saved is in a copy then. */
	private async editElsewhere(): Promise<void> {
		const { h } = this.c;
		this.noteSaved();
		if (this.other === null) this.other = await otherDevice(h, "d-b");
		else {
			this.other.clock.set(h.clock.now().toISOString());
			await loadFile(this.other, h.dbText());
		}
		const { app, store } = this.other;
		const task = this.pick([...app.store.state.tasks.values()]);
		if (task === undefined) return;
		const act = this.random();
		const patch: TaskPatch = act < 0.2 ? { title: `Task ${++this.count}` } : act < 0.5 ? { scheduled: this.anyDate() } : { scheduled: null };
		this.log.push(`  another device: ${act < 0.65 ? JSON.stringify(patch) : act < 0.85 ? "finish or reopen" : "delete"} ${task.id}${h.store.isDirty ? ", over changes that are not saved" : ""}`);
		if (act < 0.65) await app.tasks.update(task.id, patch);
		else if (act < 0.85) await (task.status === "open" ? app.tasks.complete(task.id) : app.tasks.reopen(task.id));
		else await app.tasks.delete(task.id);
		await this.other.saveNow(store);
		const isLost = h.store.isDirty;
		const links = linksOf(h.app.store.state);
		await loadFile(h, this.other.dbText());
		expect(h.dbText()).toBe(this.other.dbText());
		if (isLost) this.wentBack(links, "reload");
	}

	/** A merge hands on every link that was here as it is, unless the backup has a newer one of that task and calendar. */
	private merged(links: DbData["calendarLinks"], inBackup: DbData["calendarLinks"]): void {
		const now = this.c.h.app.store.state.calendarLinks;
		for (const [id, link] of links) {
			const isNewer = (inBackup.get(id)?.modifiedAt ?? "") > link.modifiedAt;
			if (now.get(id) !== link && !isNewer) this.wrong.push(`a merge changed or dropped the link of ${id}`);
		}
	}

	private inCalendar(): void {
		const { server } = this.c;
		const name = this.pick([...server.events.keys()].filter((n) => /^logwell-(?!of-)/u.test(n)));
		if (name === undefined) return;
		const id = idOf(name);
		const act = this.random();
		const link = this.c.link(id);
		// No answer to the last request yet, and no event expected: this one can come back without a word.
		const isQuiet = link === undefined || (link.sent !== undefined && [link.base, link.sent].some((v) => v.title === undefined));
		const read = readEvent(server.text(name), ZONE) as ParsedEvent;
		// It can come back without a word of what is set in it. So can one that a sync has read and is about to write.
		const isTold = read.cancelled && (isQuiet || (this.isSyncing && this.read.has(name)));
		if (act < 0.15) {
			this.log.push(`  calendar: delete ${id}`);
			server.remove(name);
			this.removals.set(id, { told: isQuiet, back: false });
			// Gone by the hand of the user, with what they had set.
			this.wroteOver(id, () => true);
		} else if (act < 0.25) {
			this.log.push(`  calendar: cancel ${id}`);
			server.cancel(name);
			this.removals.set(id, { told: isQuiet || read.cancelled, back: false });
			// It can come back without a word of what was set in it before, too.
			if (isQuiet) for (const edit of this.editsOf(id)) if (!edit.taken && !edit.told) Object.assign(edit, { told: true, again: true });
		} else if (act < 0.3) {
			this.log.push(`  calendar: ${id} loses its mark`);
			server.put(name, unmarked(server.text(name)));
		} else if (act < 0.6) {
			const title = `Event ${++this.count}`;
			this.log.push(`  calendar: ${id} ${title}`);
			server.edit(name, { title });
			this.edited(id, "title", title, isTold);
		} else {
			const start = this.anyDate();
			const minutes = 31 + ++this.count;
			this.log.push(`  calendar: ${id} ${JSON.stringify(start)} ${minutes}`);
			server.edit(name, { start, end: start.kind === "date" ? day(start.date.replace(/\d\d$/u, (d) => String(Number(d) + 1).padStart(2, "0"))) : at(start.local.slice(0, 10), clockAfter(start.local.slice(11, 16), minutes)) });
			this.edited(id, "scheduled", start, isTold);
			if (start.kind === "datetime") this.edited(id, "plannedDurationMin", minutes, isTold);
			else this.dropOpen(id, "plannedDurationMin");
		}
	}

	/** `told`: the event is cancelled and can come back without a word, and then nobody is told of what was set in it. */
	private edited(id: ID, field: Field, value: Edit["value"], told: boolean): void {
		this.dropOpen(id, field);
		this.edits.set(id, [...this.editsOf(id), { field, value, taken: false, isSaved: false, told, again: told, over: false }]);
	}

	/** The user wrote over their own value, which nobody has to be told of. */
	private dropOpen(id: ID, field: Field): void {
		this.wroteOver(id, (e) => e.field === field && !e.taken && !e.told && !e.over);
	}

	private wroteOver(id: ID, which: (edit: Edit) => boolean): void {
		this.edits.set(id, this.editsOf(id).filter((edit) => {
			if (!which(edit)) return true;
			// A sync that runs can have read it before.
			if (this.isSyncing) Object.assign(edit, { told: true, again: true, isStale: true });
			return this.isSyncing;
		}));
	}

	private arrive(): void {
		const { server } = this.c;
		const creates = server.onTheirWay.filter(({ request }) => request.kind === "create").map(({ request }) => request);
		const before = new Set(server.events.keys());
		this.isArriving = true;
		server.arrive();
		this.isArriving = false;
		for (const { names, text } of creates) {
			const id = idOf(names[0]!);
			// Of two that come late the server takes the first.
			if (before.has(names[0]!) || server.events.get(names[0]!)?.text !== text) continue;
			const link = this.c.link(id);
			// Its delete can have been answered already, with only the link still to be removed. Or the sync that runs asked for
			// the event before, and was told that it is gone.
			if (link === undefined || isDelete(link) || (this.isSyncing && this.read.has(names[0]!))) this.orphans.add(id);
			if (this.removals.has(id) || (link !== undefined && isDelete(link))) this.lateCreates.set(id, text);
			this.settle(id);
		}
	}

	// -- the end ---------------------------------------------------------------------------------------------------

	/** Nothing fails any more: after one sync, and the choice for what waits, both sides say the same. */
	async finish(): Promise<void> {
		const { c } = this;
		c.server.clearFaults();
		this.log.push("  the end");
		this.arrive();
		await this.restart(false);
		const first = await this.sync({}, true);
		if (first!.waiting.length > 0) await this.sync({ choice: this.choose() }, true);
		const from = c.server.requests.length;
		const fromSecond = c.servers[1]!.requests.length;
		const { state } = c.h.app.store;
		const last = await this.sync({}, true);
		if (this.wrong.length > 0) throw new Error(this.wrong.join("; "));
		expect(last).toMatchObject({ failures: [], sent: 0, changes: [], waiting: [] });
		expect(c.server.writes(from)).toEqual([]);
		expect(c.servers[1]!.writes(fromSecond)).toEqual([]);
		// A server that gives no versions is asked once more for each event that was sent.
		expect(c.h.app.store.state.tasks).toBe(state.tasks);
		if (c.server.givesVersions) expect(c.h.app.store.state).toBe(state);
		for (const server of c.servers) server.expectForeignUntouched();
		const ids = new Set([...state.tasks.keys(), ...[...state.calendarLinks.values()].map(({ taskId }) => taskId), ...c.servers.flatMap(({ events }) => [...events.keys()]).filter((n) => /^logwell-(?!of-)/u.test(n)).map(idOf)]);
		for (const id of ids) this.expectSettled(id);
		for (const [id, edits] of this.edits) for (const { field, value, taken, told } of edits) {
			const both = [state.tasks.get(id)?.[field], says(c.server.events.get(eventName(id))?.text ?? null, field)];
			if (!taken && !told) expect(both, `the ${field} of ${id}`).toContainEqual(value);
		}
	}

	private expectSettled(id: ID): void {
		const { c } = this;
		const task = c.h.app.store.state.tasks.get(id);
		const link = c.link(id);
		const event = c.event(id);
		if (task !== undefined && syncsToCalendar(task)) {
			// The event of a finished task can be deleted or cancelled by the user, and stays so.
			if (task.status === "completed" && ((event === null && link === undefined) || event?.cancelled === true)) return;
			c.expectAgreed(id);
			// A task finished before the second calendar had its event gets none there.
			if (task.status === "open" || c.link(id, 1) !== undefined) c.expectAgreed(id, 1);
			return;
		}
		expect([link, c.link(id, 1)], `the links of ${id}`).toEqual([undefined, undefined]);
		if (!this.orphans.has(id)) expect(event, `the event of ${id}`).toBeNull();
		if (!this.isRestored) expect(c.event(id, 1), `the second event of ${id}`).toBeNull();
	}

	async run(): Promise<void> {
		for (let i = 0; i < STEPS; i++) {
			if (this.chance(0.35)) {
				if (this.chance(0.4)) this.c.server.failNext(1 + Math.floor(this.random() * 6), this.pick(FAULTS)!);
				this.log.push("  sync");
				await this.sync(this.chance(0.3) ? { choice: this.choose() } : {});
				if (this.chance(0.5)) this.c.server.clearFaults();
			} else await this.step();
			if (this.wrong.length > 0) throw new Error(this.wrong.join("; "));
		}
		await this.finish();
	}
}

function clockAfter(time: string, minutes: number): string {
	const [h = 0, m = 0] = time.split(":").map(Number);
	const total = h * 60 + m + minutes;
	return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

describe("random steps on both sides", () => {
	it(`both sides agree in the end, and nothing is lost without a word (seeds ${FIRST} to ${LAST})`, async () => {
		for (let seed = FIRST; seed <= LAST; seed++) {
			const s = await Simulation.start(seed);
			await s.run().catch((err: unknown) => {
				throw new Error(`Seed ${seed}: ${err instanceof Error ? err.message : String(err)}\n${s.log.join("\n")}`, { cause: err });
			});
		}
	}, 3_600_000);
});
