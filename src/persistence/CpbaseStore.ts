import { DomainError, refuseReadOnly } from "../domain/errors";
import { type Clock, type IdGenerator, nowInstant } from "../domain/ports";
import { utcDateOf } from "../domain/time";
import { type BackupStore, MERGE_COPY_LABEL, newerCopyLabel, SNAPSHOT_INTERVAL_MS, type BackupInfo, type SnapshotKind } from "./backups";
import type { DbFile, FileWriteResult } from "./gateway";
import { applyOps, chainThrough, chainTo, isLogged, type JournalEntry, type JournalOp, lastLinked, lastStanding, replayJournal, savedOnTop, savesUpTo, standingsUpTo } from "./journal";
import { type Migration, MIGRATIONS, planMigration, runMigrations } from "./migrations";
import {
	COLLECTIONS,
	type CollectionName,
	CURRENT_SCHEMA_VERSION,
	type DbCollections,
	type DbData,
	type DbMeta,
	HISTORY_LIMIT,
	collectionsOf,
	createEmptyDb,
	isCollectionName,
	isSafeId,
	linksStartOf,
	PLACEHOLDER_DB_ID,
	recordTimestamp,
	REVISIONS_START,
	schemaVersionOf,
	someTask,
	UNLINKED_SCHEMA_VERSION,
	withDeviceRevision,
} from "./schema";
import { type ParseFailure, RecordLineCache, parseDbText, readHeader, revisionOf, serializeDb, serializeRecord } from "./serializer";
import { fillDueDates, type LoadCalendar, moveSeriesNotes } from "./seriesNotes";
import { CollectionError, readRecord, validateDb } from "./validate";

// The single-file store (architecture.md, Saving, backups and recovery): load, debounced saves, self-write
// detection, external-change handling, recovery and conflict copies.

export const SAVE_DEBOUNCE_MS = 300;
export const SAVE_MAX_DELAY_MS = 2000;
export const SAVE_RETRY_MS = 5000;
/** Compare-and-swap failures in a row before the store reports them and backs off. */
const CAS_FAILURE_LIMIT = 3;
/** How often a final save starts again for edits made while it ran, so that a quit always ends. */
const FINAL_SAVE_LIMIT = 5;

export interface Scheduler {
	set(fn: () => void, ms: number): number;
	clear(handle: number): void;
}

/** Device-local state (App.saveLocalStorage in Obsidian). */
export interface StoreLocalState {
	/** The state this device must find again, as the last entry of its journal has it. */
	getLastWritten(dbId: string): string | null;
	setLastWritten(dbId: string, revision: string): void;
	/** The dbId last seen at this file path, for recovering a file whose header is destroyed. */
	getKnownDbId(): string | null;
	setKnownDbId(dbId: string): void;
}

/**
 * The state this device must find again: its last save, whether or not the write of the file succeeded, or the version
 * it took over after a notice. `own` is the last revision of this device that it holds, null when that is not known.
 */
interface Standing {
	revision: string;
	own: string | null;
	/** `DbMeta.linksStart` of it, null when it never had calendar links, undefined when that is not known. */
	linksStart?: string | null;
	/** An earlier state of this device with calendar links, which an older version of Logwell used here since then left behind without a word. */
	linked?: Standing;
}

/** A conflict copy of the version in memory: its path, the backups of its database, and the commit count it holds. */
interface ConflictCopy {
	path: string;
	backups: BackupStore;
	commits: number;
	/** Its header, which says what it holds. */
	meta: DbMeta;
	/** The header of the version its unsaved edits were made in; null when it has none. */
	editedFrom: DbMeta | null;
}

/** `recoveredFrom` value when the damage arrived while open and the open state is the recovery. */
const RECOVERED_IN_MEMORY = "in-memory";

type LoadedText = Extract<LoadResult, { kind: "ok" }>;

/** What is kept of a state that a version leaves out; null when nothing shows any more what it was. `partial` as in the event of its loss. */
interface Remains {
	content: string | null;
	partial?: true;
}

/** What a load changed, which makes the store write the file. */
type RewriteReason = Pick<LoadedText, "migratedFrom" | "issues">;

/** Why database text could not be loaded. */
type LoadFailure = ParseFailure | "invalid" | "unsupported";

/** The label a copy of an unreadable file is kept under: Git merge markers get their own, so the copy can be named for what it is. */
function damagedCopyLabel(failure: LoadFailure): string {
	return failure === "merge-markers" ? MERGE_COPY_LABEL : "damaged";
}

export type ReadOnlyState =
	| {
			reason: "damaged";
			failure: LoadFailure;
			detail: string;
			/** The snapshot path, RECOVERED_IN_MEMORY, or null when there is nothing to restore. */
			recoveredFrom: string | null;
	  }
	| { reason: "newer-schema"; version: number };

export type StoreEvent =
	| { type: "loaded"; cause: "open" | "external" | "replace" }
	| { type: "read-only"; state: ReadOnlyState }
	| { type: "writable" }
	/** `newer`: only a newer version of Logwell can read the copy. */
	| { type: "conflict"; path: string; newer?: true }
	/** close() could not save pending changes; they were kept as the conflict copy at `path`. */
	| { type: "pending-saved-as-conflict"; path: string }
	/**
	 * close() could neither save pending changes nor keep them as a conflict copy: they are
	 * gone. `message` is the reason. The store is closed, so nothing is retried.
	 */
	| { type: "edits-lost"; message: string }
	/** `partial`: the backups did not lead to that revision any more, so the copy can lack some of its changes. */
	| { type: "lost-revision"; revision: string; path: string | null; partial?: true }
	| { type: "repaired"; issues: string[] }
	/** Problems found on open and left as they are (nothing is written for them). */
	| { type: "noticed"; notes: string[] }
	/** The file was written in the newer schema, after a backup of it as it was. */
	| { type: "migrated"; from: number; to: number }
	| { type: "saved"; revision: string }
	| { type: "save-error"; message: string }
	/** A snapshot could not be written (after a save, or on open); the file is not affected and the next save tries again. */
	| { type: "backup-error"; message: string };

export interface StoreDeps {
	file: DbFile;
	backupsFor(dbId: string): BackupStore;
	clock: Clock;
	ids: IdGenerator;
	deviceId: string;
	local: StoreLocalState;
	scheduler: Scheduler;
	onEvent(event: StoreEvent): void;
	migrations?: readonly Migration[];
	/** The display zone and week start: a file from before schema 7 needs them to find the day a repeating task's note belongs to. */
	calendar(): LoadCalendar;
}

/** A full copy with the journal replayed on it, and the note links that the move to the days dropped. */
type ReplayedSnapshot = Pick<ReturnType<typeof moveSeriesNotes>, "data" | "dropped">;

/** What the backups hold, and the full copy it starts from. */
type RecoveredState = ReplayedSnapshot & { from: string };

export type LoadResult =
	| { kind: "ok"; data: DbData; issues: string[]; notes: string[]; migratedFrom: number | null }
	| { kind: "newer"; version: number; data: DbData | null }
	| { kind: "failed"; failure: LoadFailure; detail: string };

export interface LoadOptions {
	migrations?: readonly Migration[];
	/** A backup to import: the note of a repeating task goes to the day that was current when the text was written, not today. */
	asWritten?: boolean;
}

/**
 * Parses, migrates and validates database text. Pure apart from the clock value and the calendar settings, which only
 * say on which day the note of a repeating task goes (moveSeriesNotes).
 */
export function loadText(text: string, now: string, calendar: LoadCalendar, { migrations, asWritten = false }: LoadOptions = {}): LoadResult {
	const result = readText(text, now, migrations);
	if (result.kind !== "ok") return result;
	const { writtenAt } = result.data.meta;
	const { data, moved, dropped } = moveSeriesNotes(fillDueDates(result.data, result.migratedFrom), asWritten && utcDateOf(writtenAt) !== null ? writtenAt : now, calendar);
	// A move is part of the migration, but a repair in a file that should not hold such a note any more; a lost link is always told.
	return { ...result, data, issues: [...result.issues, ...(result.migratedFrom === null ? moved : []), ...dropped] };
}

/** `loadText` before `fillDueDates` and `moveSeriesNotes`: what a journal of the same file is replayed on. */
function readText(text: string, now: string, migrations: readonly Migration[] = MIGRATIONS): LoadResult {
	const parsed = parseDbText(text);
	if (!parsed.ok) return { kind: "failed", failure: parsed.reason, detail: parsed.detail };
	const version = parsed.raw.schemaVersion as number;
	const plan = planMigration(version, migrations);
	try {
		switch (plan.kind) {
			case "unsupported":
				return { kind: "failed", failure: "unsupported", detail: plan.detail };
			case "newer": {
				// Show what can be read, never write.
				let data: DbData | null = null;
				try {
					const v = validateDb({ ...parsed.raw, schemaVersion: CURRENT_SCHEMA_VERSION }, now).data;
					data = { ...v, meta: { ...v.meta, schemaVersion: version } };
				} catch {
					data = null;
				}
				return { kind: "newer", version, data };
			}
			case "current": {
				const v = validateDb(parsed.raw, now);
				return { kind: "ok", data: v.data, issues: v.issues, notes: v.notes, migratedFrom: null };
			}
			case "migrate": {
				const v = validateDb(runMigrations(parsed.raw, plan.steps), now);
				return { kind: "ok", data: v.data, issues: v.issues, notes: v.notes, migratedFrom: plan.from };
			}
		}
	} catch (err) {
		if (err instanceof CollectionError) return { kind: "failed", failure: "invalid", detail: err.message };
		throw err;
	}
}

/** The schema version a loaded text was written as. */
function writtenVersion({ migratedFrom, data }: LoadedText): number {
	return migratedFrom ?? schemaVersionOf(data);
}

export function newRevision(ids: IdGenerator): string {
	return `r-${ids().replace(/-/g, "").slice(0, 12)}`;
}

/** The part of a header that says which revisions a state holds. */
type Lineage = Pick<DbMeta, "revision" | "history" | "deviceRevisions">;

/** Whether the header names `revision` among those the state holds. When it does not, the state may still hold it (lineageRelation). */
function holdsRevision(file: Lineage, revision: string): boolean {
	return file.revision === revision || file.history.includes(revision) || [...file.deviceRevisions.values()].includes(revision);
}

/**
 * How `target` relates to a file's lineage, judged from the header alone.
 * `targetHistory` is target's own history (its ancestors), or [] if unknown.
 *
 * `history` is a sliding window of the file's last HISTORY_LIMIT ancestors, so
 * "target is not in history" is not by itself evidence of a fork:
 * - target is named in the header: the file descends from it.
 * - the window is shorter than the cap: it is the file's whole lineage, so
 *   target is not an ancestor. Proven fork.
 * - the window holds one of target's own ancestors but not target: if target
 *   were an ancestor of the file, it would lie between that shared ancestor and
 *   the file's revision, which is inside the window (the window is a contiguous
 *   run of the lineage). Proven fork.
 * - otherwise (a full window that shares nothing with target's history) target
 *   may have scrolled out after more than HISTORY_LIMIT saves elsewhere, or the
 *   fork may be older than the window: "unknown", and leavesOutEdits decides.
 */
function lineageRelation(file: Lineage, target: string, targetHistory: readonly string[]): "descendant" | "fork" | "unknown" {
	if (holdsRevision(file, target)) return "descendant";
	if (file.history.length < HISTORY_LIMIT) return "fork";
	const window = new Set([...file.history, file.revision]);
	return targetHistory.some((r) => window.has(r)) ? "fork" : "unknown";
}

/** A task of a state, live or in the Trash. */
function taskIn({ tasks, trash }: DbData): (id: string) => object | undefined {
	const trashed = new Map<string, object>();
	for (const e of trash.values()) for (const t of e.tasks) trashed.set(t.id, t);
	return (id) => tasks.get(id) ?? trashed.get(id);
}

/**
 * Whether `theirs` goes on from the newest of `saves` (newest first), judged by the records that save changed. True
 * when it holds one just as that save stamped it: no other can have made it. False when it has a record that a save
 * removed. Null when the records do not tell: one that is not there was never seen there, or was deleted since.
 */
function hasSeen(theirs: DbData, saves: readonly JournalEntry[]): boolean | null {
	const task = taskIn(theirs);
	/** Records that a newer save changed, and that `theirs` has with a later time. */
	const later = new Set<string>();
	for (const { at, ops } of saves) {
		let made = false;
		// Of two changes to one record in a save, the last is what it saved.
		for (const { c, id, v } of new Map(ops.map((op) => [`${op.c} ${op.id}`, op])).values()) {
			// A calendar link is no edit of the user, and a file from before them says nothing by lacking one.
			if (!isCollectionName(c) || c === "calendarLinks") continue;
			const there = v !== null && c === "tasks" ? task(id) : (theirs[c] as ReadonlyMap<string, object>).get(id);
			if (v === null) {
				// Entries leave the Trash by themselves in time.
				if (there !== undefined && c !== "trash") return false;
				continue;
			}
			const here = readRecord(c, v, id) as object | null;
			if (here === null) continue;
			if (there === undefined) return null;
			const stamp = recordTimestamp(here);
			// Edited since: what this save made of it is gone either way.
			if (recordTimestamp(there) > stamp) {
				later.add(`${c} ${id}`);
				continue;
			}
			if (serializeRecord(c, there) !== serializeRecord(c, here)) return null;
			// The later time was this save's own: the newer one undid it, and that was not seen there.
			if (later.has(`${c} ${id}`)) return false;
			const age = Date.parse(at) - Date.parse(stamp);
			if (age >= 0 && age <= SAVE_MAX_DELAY_MS) made = true;
		}
		if (made) return true;
	}
	return null;
}

/**
 * Whether `ours` holds a record that `theirs` lacks or has in an older version. This is for files saved by 0.6.0,
 * which name no device's last revision, when hasSeen cannot tell. What was deleted there counts as missing, since it
 * looks the same as what was never seen there.
 * - A record both have: ours was edited later. (Not every write stamps the record, and either side can have made such
 *   a write, so a difference at the same time says nothing.) A task is the same one in the Trash.
 * - A record without a time: any difference. No feature writes such records yet.
 * - A trash entry only ours has: it counts as long as theirs still shows one of its tasks. When they are gone there
 *   too, only something already deleted is missing.
 */
export function holdsEditsMissingFrom(ours: DbData, theirs: DbData): boolean {
	const taskThere = taskIn(theirs);
	const isLater = (c: CollectionName, here: object, there: object | undefined): boolean => {
		if (there === undefined) return true;
		const at = recordTimestamp(here);
		return at === "" ? serializeRecord(c, here) !== serializeRecord(c, there) : at > recordTimestamp(there);
	};
	for (const c of COLLECTIONS) {
		// The Trash is read below. Links are kept by the sync, which also removes them; they are no edits of the user.
		if (c === "trash" || c === "syncLinks" || c === "calendarLinks") continue;
		const recordsThere = theirs[c] as ReadonlyMap<string, object>;
		for (const [id, record] of ours[c] as ReadonlyMap<string, object>) {
			if (isLater(c, record, c === "tasks" ? taskThere(id) : recordsThere.get(id))) return true;
		}
	}
	for (const [id, entry] of ours.trash) {
		for (const t of entry.tasks) {
			const there = taskThere(t.id);
			if (there !== undefined && isLater("tasks", t, there)) return true;
		}
		const there = theirs.trash.get(id);
		if ((there !== undefined || entry.tasks.some((t) => theirs.tasks.has(t.id))) && isLater("trash", entry, there)) return true;
	}
	return false;
}

/** Whether two states have the same records, so that neither lacks anything the other has. */
function hasSameRecords(a: DbData, b: DbData): boolean {
	return COLLECTIONS.every((c) => {
		const there = b[c] as ReadonlyMap<string, object>;
		return a[c].size === there.size && [...(a[c] as ReadonlyMap<string, object>)].every(([id, record]) => {
			const other = there.get(id);
			return other !== undefined && serializeRecord(c, record) === serializeRecord(c, other);
		});
	});
}

/**
 * True when `data` holds what a file of schema `version` cannot have kept: a section or a task (live
 * or trashed) in a section before v3; a repeating task or an occurrence record before v4; a TickTick
 * link before v5; a yearly repeat before v6; the note of a repeating task's day before v7; a moved date of one before
 * v8 (not what a done date was due: loading an older file fills that in); a calendar link before v9.
 */
function holdsDataNewerThan(data: DbData, version: number): boolean {
	if (version < 3 && (data.sections.size > 0 || someTask(data, (t) => t.sectionId !== null))) return true;
	if (version < 4 && (data.occurrenceRecords.size > 0 || someTask(data, (t) => t.recurrence !== null))) return true;
	if (version < 5 && data.syncLinks.size > 0) return true;
	if (version < 6 && someTask(data, (t) => t.recurrence !== null && t.recurrence.versions.some((v) => v.rule.freq === "yearly"))) return true;
	if (version < 7 && data.occurrenceOverrides.size > 0) return true;
	if (version < 8 && [...data.occurrenceOverrides.values()].some((o) => o.movedTo !== undefined)) return true;
	if (version < 9 && data.calendarLinks.size > 0) return true;
	return false;
}

/** `data` with the edits of these entries, the newest first, on top, whether or not they go on from it. */
function withEdits(data: DbData, entries: readonly JournalEntry[]): DbData {
	return applyOps(data, [...entries].reverse().flatMap((e) => e.ops));
}

/** What the journal says of the calendar links of a state with this header. */
function linksEntry({ linksStart, schemaVersion }: Pick<DbMeta, "linksStart" | "schemaVersion">): Pick<JournalEntry, "linksStart"> {
	return { linksStart: linksStart ?? (schemaVersion > UNLINKED_SCHEMA_VERSION ? undefined : null) };
}

/** Whether a calendar link of `ours` is not in `theirs`. */
function lacksLinks(ours: DbData, theirs: DbData): boolean {
	return [...ours.calendarLinks.keys()].some((id) => !theirs.calendarLinks.has(id));
}

/**
 * True when `theirs`, written as schema `version`, lacks what `ours` holds since an older version made it or one before
 * it. One that has calendar links again since then lacks those of ours that were not made again. A link that was removed
 * is no loss.
 */
function wasDropped(ours: DbData, theirs: DbData, version: number): boolean {
	return holdsDataNewerThan(ours, version) || (ours.meta.linksStart !== theirs.meta.linksStart && lacksLinks(ours, theirs));
}

/** What the store last read from or wrote to the database file (the compare-and-swap base). */
type DiskState = { revision: string } | { text: string };

function diskStateOf(text: string): DiskState {
	const revision = revisionOf(text);
	return revision === null ? { text } : { revision };
}

export class CpbaseStore {
	private current: DbData | null = null;
	private readOnly: ReadOnlyState | null = null;
	private backups: BackupStore | null = null;
	private backupsDbId: string | null = null;
	private cache = new RecordLineCache();
	private pendingOps: JournalOp[] = [];
	private needsFullWrite = false;
	/** This device's journal may not lead to the file's revision from a base of its own; the next save starts from a new one. */
	private journalStale = false;
	private disk: DiskState | null = null;
	/** Counts commits, so an async step can tell whether one happened meanwhile. */
	private commits = 0;
	/** Compare-and-swap failures since the last successful write. */
	private casFailures = 0;
	private debounceHandle: number | null = null;
	private maxDelayHandle: number | null = null;
	private retryHandle: number | null = null;
	private io: Promise<unknown> = Promise.resolve();
	/** Jobs on the `io` chain that have not settled: the one running and those queued behind it. */
	private ioJobs = 0;
	/**
	 * The revisions of the write attempts since the last successful write. A
	 * write that threw may still have landed (a torn file whose header survived),
	 * and a retry can run before its modify event is handled, so each counts as our
	 * own write. A revision written successfully earlier does not: the file was
	 * put back to it. Cleared on success and on an external reload.
	 */
	private readonly attempted = new Set<string>();
	/**
	 * The header of the newest write attempt that is not known to have succeeded.
	 * It may have landed and been synced, so the retry continues from it and keeps
	 * it in history. Cleared with `attempted`.
	 */
	private attempt: DbMeta | null = null;
	/**
	 * The copies (this device's base and the shared snapshot) of the newest save
	 * attempt that is not known to have reached the file. The next attempt holds the
	 * same edits and more, so its copies replace these: however many tries fail,
	 * they leave one of each and push no other out. Cleared with `attempt`; from
	 * then on they stay.
	 */
	private unsaved: { base: string | null; snapshot: string | null } = { base: null, snapshot: null };
	private lastSnapshotAt: number | null = null;
	private closed = false;
	/**
	 * The conflict copy holding edits that were pending when the file turned
	 * damaged or newer-schema. They reached no file, so the next valid file is a
	 * fork, not a fast-forward. Cleared once that conflict is announced, or when
	 * Restore backup writes them.
	 */
	private unsavedCopy: ConflictCopy | null = null;
	/**
	 * The conflict copy of a version that is still in memory: a final save before a quit that was cancelled wrote it,
	 * or a try to take in another version that failed after it. The next try uses it, or replaces it when edits were added.
	 */
	private keptPending: ConflictCopy | null = null;
	/** The version in memory whose copy the journal announced last, so a try that failed is not logged again with every one after it. */
	private announcedCopy: Pick<ConflictCopy, "commits" | "meta"> | null = null;
	/** The file holds a version that could not be taken in, since what it replaces could not be kept. The next flush tries again. */
	private externalWaits = false;
	/**
	 * The app quits, until the user shows that it was cancelled: with an edit, or by handling a conflict copy. A notice
	 * raised meanwhile, also when the plugin is unloaded, goes away with the window, so what it tells does not count as told.
	 */
	private quitting = false;
	/** The text of a loaded version that a migration or a repair changed, until a snapshot holds it: the file is not written before. */
	private original: { result: RewriteReason; text: string } | null = null;
	/** The schema version the file still has while memory holds its migration; the save that writes it says so. */
	private upgradesFrom: number | null = null;

	constructor(private readonly deps: StoreDeps) {}

	// -- state ---------------------------------------------------------------

	get data(): DbData {
		if (this.current === null) throw new Error("Database is not loaded");
		return this.current;
	}

	/** False until `open` has loaded a database (or a placeholder); `data` throws until then. */
	get isLoaded(): boolean {
		return this.current !== null;
	}

	get readOnlyState(): ReadOnlyState | null {
		return this.readOnly;
	}

	get isDirty(): boolean {
		return this.pendingOps.length > 0 || this.needsFullWrite;
	}

	/**
	 * Whether a quit must wait for this store. `isDirty` is not enough: it is false while a save is still
	 * writing, and when edits the file could not take are kept in a conflict copy not announced yet.
	 * Every write of the database file has to go through `enqueue` to be counted here.
	 */
	get hasUnfinishedWork(): boolean {
		return this.isDirty || this.ioJobs > 0 || this.unsavedCopy !== null;
	}

	get backupStore(): BackupStore | null {
		return this.backups;
	}

	private now(): string {
		return nowInstant(this.deps.clock);
	}

	/** Reads database text with this store's clock and migrations. */
	private load(text: string): LoadResult {
		return loadText(text, this.now(), this.deps.calendar(), { migrations: this.deps.migrations });
	}

	private emit(event: StoreEvent): void {
		this.deps.onEvent(event);
	}

	private enqueue<T>(fn: () => Promise<T>): Promise<T> {
		this.ioJobs++;
		const run = this.io.then(fn, fn);
		const done = () => void this.ioJobs--;
		this.io = run.then(done, done);
		return run;
	}

	private setReadOnly(state: ReadOnlyState): void {
		this.readOnly = state;
		this.clearTimers();
		this.emit({ type: "read-only", state });
	}

	private attachBackups(dbId: string): void {
		if (this.backupsDbId !== dbId) {
			this.backups = this.deps.backupsFor(dbId);
			this.backupsDbId = dbId;
		}
		this.deps.local.setKnownDbId(dbId);
	}

	private replaceData(data: DbData): void {
		this.current = data;
		this.keptPending = null;
		this.announcedCopy = null;
		// The line cache is keyed by record identity, so a reload starts fresh.
		this.cache = new RecordLineCache();
	}

	// -- open ------------------------------------------------------------------

	/** A store whose open failed did not finish the check of what it loaded, so it takes nothing in and writes nothing. */
	open(): Promise<void> {
		return this.enqueue(async () => {
			try {
				await this.openNow();
			} catch (err) {
				this.closed = true;
				throw err;
			}
		});
	}

	private async openNow(): Promise<void> {
		const text = await this.deps.file.read();
		if (text === null) throw new Error("The database file could not be read.");
		const result = this.load(text);
		switch (result.kind) {
			case "ok": {
				this.attachBackups(result.data.meta.dbId);
				this.replaceData(result.data);
				this.disk = diskStateOf(text);
				this.readOnly = null;
				await this.backupBeforeRewrite(result, text);
				const lost = await this.checkLostRevision(result.data, writtenVersion(result));
				for (const event of lost) this.emit(event);
				if (lost.length > 0) await this.goOnFrom(result.data.meta);
				// Not sooner: a save makes the file this device's own, and the next open looks for nothing before it.
				this.needsFullWrite = this.mayRewrite(result);
				this.upgradesFrom = result.migratedFrom;
				this.reportRepairs(result.issues);
				if (result.notes.length > 0) this.emit({ type: "noticed", notes: result.notes });
				if (this.needsFullWrite) await this.saveNow();
				// The session-start snapshot is not forced: it is skipped when unchanged.
				else await this.snapshotIfDue(this.serialize(), false);
				break;
			}
			case "newer": {
				const header = readHeader(text);
				this.disk = diskStateOf(text);
				this.replaceData(result.data ?? this.placeholderDb(header?.dbId ?? PLACEHOLDER_DB_ID));
				this.setReadOnly({ reason: "newer-schema", version: result.version });
				break;
			}
			case "failed":
				await this.enterDamaged(text, result.failure, result.detail);
				break;
		}
		this.emit({ type: "loaded", cause: "open" });
	}

	/** Whether a loaded version is written as it was migrated or repaired. A quit leaves that to the next open, which has to look for what the file lacks. */
	private mayRewrite({ migratedFrom, issues }: RewriteReason): boolean {
		return !this.quitting && (migratedFrom !== null || issues.length > 0);
	}

	/** Keep the original text before a migrated or repaired version is written. */
	private async backupBeforeRewrite(result: RewriteReason, text: string): Promise<void> {
		if (result.migratedFrom !== null) await this.requireBackups().writeSnapshot("pre-migration", text);
		else if (result.issues.length > 0) await this.requireBackups().writeSnapshot("pre-repair", text);
	}

	private placeholderDb(dbId: string): DbData {
		return createEmptyDb({ dbId, revision: "r-none", deviceId: this.deps.deviceId, now: this.now() });
	}

	/** Load the newest valid backup, keep a copy of the damaged file, go read-only. */
	private async enterDamaged(text: string, failure: LoadFailure, detail: string): Promise<void> {
		// A dbId names the backup folder, so only a safe one is used.
		const safe = (id: string | null | undefined): string | null => (id != null && isSafeId(id) ? id : null);
		const dbId = safe(readHeader(text)?.dbId) ?? safe(this.deps.local.getKnownDbId());
		this.disk = { text };
		let recoveredFrom: string | null = null;
		let repairs: string[] = [];
		if (dbId !== null) {
			this.attachBackups(dbId);
			await this.requireBackups().writeConflict(text, damagedCopyLabel(failure));
			const recovered = await this.recoverLatest();
			if (recovered !== null) {
				this.replaceData(recovered.data);
				recoveredFrom = recovered.from;
				repairs = recovered.dropped;
			}
		}
		if (recoveredFrom === null) this.replaceData(this.placeholderDb(dbId ?? PLACEHOLDER_DB_ID));
		this.setReadOnly({ reason: "damaged", failure, detail, recoveredFrom });
		this.reportRepairs(repairs);
	}

	/** Says what was repaired in the records now in memory; nothing when there was nothing to repair. */
	private reportRepairs(issues: string[]): void {
		if (issues.length > 0) this.emit({ type: "repaired", issues });
	}

	private requireBackups(): BackupStore {
		if (this.backups === null) throw new Error("Backups are not attached");
		return this.backups;
	}

	// -- recovery --------------------------------------------------------------

	/**
	 * What to show for a file that cannot be read: a state that holds the one
	 * this device stands on, else the newest valid copy. The journal is
	 * replayed on either. Copies stamped in the future rank last, so a backward
	 * clock correction loses nothing.
	 */
	async recoverLatest(): Promise<RecoveredState | null> {
		const backups = this.requireBackups();
		const last = this.backupsDbId === null ? null : await this.standing(this.backupsDbId);
		const holding = last === null ? null : await this.recoverHolding([last.revision]);
		if (holding !== null) return holding;
		for (const { path, chain } of backups.newestContentFirst(await backups.allSources(), null)) {
			const text = await backups.read(path);
			const replayed = text === null ? null : this.replaySnapshot(text, chain);
			if (replayed !== null) return { ...replayed, from: path };
		}
		return null;
	}

	/**
	 * The newest state in the backup folder that holds the first of `revisions` that any state there holds, whichever
	 * device wrote it. Newest by time, except that a state which goes on from another one is newer than it whatever the
	 * clocks of the two devices say.
	 */
	private async recoverHolding(revisions: readonly string[]): Promise<RecoveredState | null> {
		const backups = this.requireBackups();
		let best: (RecoveredState & { rank: number }) | null = null;
		/** Every revision a copy read so far holds. An older state than one of these cannot hold more, so it is not read. */
		const seen = new Set<string>();
		const copies = backups.newestContentFirst(await backups.allSources(), revisions[0] ?? null);
		const skipped: typeof copies = [];
		const read = async ({ path, chain }: (typeof copies)[number]): Promise<void> => {
			const text = await backups.read(path);
			const header = text === null ? null : readHeader(text);
			if (text === null || header === null) return;
			// Judged from the header, so only a copy that will do is loaded.
			const holds = new Set([...header.history, header.revision, ...header.deviceRevisions.values(), ...chain.map((e) => e.rev)]);
			const rank = revisions.findIndex((r) => holds.has(r));
			if (rank !== -1 && (best === null || rank < best.rank || (rank === best.rank && holds.has(best.data.meta.revision)))) {
				const replayed = this.replaySnapshot(text, chain);
				if (replayed === null) return;
				best = { ...replayed, from: path, rank };
			}
			for (const r of holds) seen.add(r);
		};
		for (const copy of copies) {
			if (seen.has(copy.chain.at(-1)?.rev ?? copy.revision)) skipped.push(copy);
			else await read(copy);
		}
		// The revision can have left the capped history of a newer state, and still be in that of an older one.
		for (const copy of skipped) if (best === null) await read(copy);
		return best;
	}

	/**
	 * A full copy's content with the entries of `chain` replayed on top, or null when it cannot be loaded. The
	 * journal goes on from the copy as it was written, so the notes of repeating tasks move to their days after it:
	 * a note linked or unlinked in an older version is replayed as it happened. `dropped` names the links that went.
	 */
	private replaySnapshot(text: string, chain: readonly JournalEntry[]): ReplayedSnapshot | null {
		const loaded = readText(text, this.now(), this.deps.migrations);
		if (loaded.kind !== "ok") return null;
		const data = fillDueDates(replayJournal(loaded.data, chain), loaded.migratedFrom);
		return moveSeriesNotes({ ...data, meta: this.replayedMeta(data.meta, schemaVersionOf(loaded.data), chain) }, this.now(), this.deps.calendar());
	}

	/**
	 * The header after replaying `chain` on top of `base`, a copy of schema
	 * `version`. Every replayed revision goes into history: lineageRelation relies
	 * on history being a contiguous run of the lineage.
	 */
	private replayedMeta(base: DbMeta, version: number, chain: readonly JournalEntry[]): DbMeta {
		const revision = chain.at(-1)?.rev;
		if (revision === undefined) return base;
		const ancestors = [...base.history, base.revision, ...chain.slice(0, -1).map((e) => e.rev)];
		let run: Pick<DbMeta, "revision" | "linksStart"> = base;
		let reached = version;
		for (const { rev, ops } of chain) {
			if (ops.some((op) => op.c === "calendarLinks" && op.v !== null)) reached = Math.max(reached, CURRENT_SCHEMA_VERSION);
			run = { revision: rev, linksStart: linksStartOf(run, reached) };
		}
		return {
			...base,
			revision,
			linksStart: run.linksStart,
			baseRevision: ancestors[ancestors.length - 1] ?? null,
			history: ancestors.slice(-HISTORY_LIMIT),
			deviceRevisions: chain.reduce<Pick<DbMeta, "revision" | "deviceRevisions">>(
				(before, e) => ({ revision: e.rev, deviceRevisions: e.by === undefined ? before.deviceRevisions : withDeviceRevision(before, e.by, e.rev) }),
				base,
			).deviceRevisions,
		};
	}

	/** The full copies from which the journal leads to exactly one of `targets`, in their order and the newest first, with the entries that do. Each is read when it is asked for. */
	private async *copiesLeadingTo(...targets: string[]): AsyncGenerator<{ target: string; text: string; chain: JournalEntry[] }> {
		const backups = this.requireBackups();
		const { copies, journal } = await backups.allSources();
		for (const target of targets) {
			for (const copy of copies) {
				const chain = chainTo(journal, copy.revision, target);
				const text = chain === null ? null : await backups.read(copy.path);
				if (chain !== null && text !== null) yield { target, text, chain };
			}
		}
	}

	/**
	 * The state of `revision` with what `incoming`, written as schema `version`, dropped of it although it goes on from
	 * it (moved dates, calendar links). `kept` when that state was read and everything of it is there; null when it dropped nothing as
	 * far as the journal and the headers tell, so on most opens no copy is read. An older Logwell makes such a version when
	 * it restores a backup that this one wrote into the shared folder. `content` is null when nothing shows any more what
	 * it was.
	 */
	private async droppedOf(incoming: DbData, version: number, { revision, own, linksStart }: Standing): Promise<Remains | "kept" | null> {
		if (incoming.meta.revision === revision) return null;
		// Without links there is nothing that schema 8 could not hold too; since the same start, no version dropped them.
		if (version >= UNLINKED_SCHEMA_VERSION && (linksStart === null || (linksStart !== undefined && linksStart === incoming.meta.linksStart))) return null;
		// With another start the links are gone whatever is found, so an earlier state of this device can stand in for this one.
		const stood = own === null || typeof linksStart !== "string" ? [] : standingsUpTo(await this.requireBackups().readJournal(), revision);
		let ours: DbData | null = null;
		for await (const { target, text, chain } of this.copiesLeadingTo(revision, ...stood.map((e) => e.rev).filter((r) => r !== revision))) {
			const state = this.replaySnapshot(text, chain)?.data;
			if (state === undefined) continue;
			if (target === revision) return wasDropped(state, incoming, version) ? { content: serializeDb(state) } : "kept";
			ours = withEdits(state, stood.slice(0, stood.findIndex((e) => e.rev === target)));
			break;
		}
		// No copy of it is left. What the journal and an earlier copy still have is kept beside what came since.
		ours ??= withEdits({ ...incoming, calendarLinks: new Map(), occurrenceOverrides: new Map() }, savesUpTo((await this.requireBackups().allSources()).journal, revision));
		const moved = version < 8 ? [...ours.occurrenceOverrides].filter(([, o]) => o.movedTo !== undefined) : [];
		if (moved.length === 0 && !lacksLinks(ours, incoming)) return typeof linksStart === "string" ? { content: null } : null;
		const occurrenceOverrides = new Map([...incoming.occurrenceOverrides, ...moved.map(([id, o]) => [id, { ...o, ...incoming.occurrenceOverrides.get(id) }] as const)]);
		const left = applyOps({ ...incoming, occurrenceOverrides, calendarLinks: new Map([...incoming.calendarLinks, ...ours.calendarLinks]) }, []);
		return { content: serializeDb(left), partial: true };
	}

	/**
	 * The newest version with calendar links that the one with this header goes on from, whichever device saved it. One
	 * before the state this device stands on (`last`) was looked for when it came to stand there, unless an older version
	 * of Logwell brought it there.
	 */
	private async lastLinkedBefore({ history, revision: shown }: DbMeta, last: Standing | null): Promise<Standing | undefined> {
		const { journal } = await this.requireBackups().allSources();
		const linked = new Map(journal.filter((e) => typeof e.linksStart === "string").map((e) => [e.rev, e.linksStart]));
		const seen = last === null || last.linksStart === undefined ? -1 : [...history, shown].lastIndexOf(last.revision);
		const revision = history.slice(seen + 1).reverse().find((r) => linked.has(r));
		return revision === undefined ? undefined : { revision, own: null, linksStart: linked.get(revision) };
	}

	/** The content of a specific revision from the backups; when no copy leads to exactly that one, a later state that holds it. */
	async recoverRevision(target: string): Promise<string | null> {
		for await (const { text, chain } of this.copiesLeadingTo(target)) {
			const data = this.replaySnapshot(text, chain)?.data;
			// The replayed header's revision is the revision the replay reached.
			if (data?.meta.revision === target) return chain.length === 0 ? text : serializeDb(data);
		}
		const holding = await this.recoverHolding([target]);
		return holding === null ? null : serializeDb(holding.data);
	}

	/**
	 * What this device's journal has up to `target` after the newest version that `incoming` holds and that leads there, on
	 * top of `incoming`. Null when none does. It stands in for copies that are gone.
	 */
	private async replayOn(incoming: DbData, target: string): Promise<string | null> {
		const entries = await this.requireBackups().readJournal();
		const { revision, history } = incoming.meta;
		const from = [...history, revision].reverse().find((r) => chainTo(entries, r, target) !== null);
		const replayed = from === undefined ? null : this.replaySnapshot(serializeDb(incoming), chainThrough(entries, from, target));
		return replayed === null ? null : serializeDb(replayed.data);
	}

	/**
	 * What is left of the state `revision` of this device when nothing leads to it any more: the newest one before it
	 * that can be rebuilt, or else `incoming`, with the edits that the journal has since then. What `incoming` goes on
	 * from is not missing there.
	 */
	private async remainsOf(incoming: DbData, revision: string): Promise<string | null> {
		const stood = standingsUpTo(await this.requireBackups().readJournal(), revision);
		const there = stood.findIndex((e) => holdsRevision(incoming.meta, e.rev));
		const missing = there === -1 ? stood : stood.slice(0, there);
		const found = missing.length === 0 ? null : await this.recoverHolding(missing.map((e) => e.rev));
		const since = found === null ? missing : missing.slice(0, Math.max(0, missing.findIndex((e) => holdsRevision(found.data.meta, e.rev))));
		const left = withEdits(found?.data ?? incoming, since);
		return hasSameRecords(left, incoming) ? null : serializeDb(left);
	}

	/**
	 * Whether loading `incoming` drops edits: the one decision, on open and for a change while open. `state` is the
	 * state it replaces and `ours` its content, or null when that is not known.
	 * - The history proves that it descends from that state, or that it does not. The second also covers a state of
	 *   another device that this one had loaded and that is taken back. Nothing is dropped when the records are the
	 *   same, as when two devices each restored one backup, or when ours only upgraded a version that it goes on from.
	 * - Else the header names the last revision of this device that it holds. Another one than our last: ours is missing.
	 * - Else (0.6.0 saved one of the two, or this device has not saved since the update) the records tell: those of our
	 *   last saves, then all.
	 */
	private async leavesOutEdits(incoming: DbData, ours: DbData | null, state: Standing, history: readonly string[]): Promise<boolean> {
		const relation = lineageRelation(incoming.meta, state.revision, history);
		if (relation === "descendant") return false;
		if (relation === "fork") return ours === null || !(hasSameRecords(ours, incoming) || (await this.isUpgradeOnly(ours, incoming.meta)));
		const there = incoming.meta.deviceRevisions.get(this.deps.deviceId);
		// Ours can also be the older one: this device went back to it and has a later save of its own in a copy.
		if (state.own !== null && there !== undefined) return there !== state.own && !savedOnTop(await this.requireBackups().readJournal(), state.own, there);
		if (ours !== null && there === undefined) {
			// The names in a header are complete from their start on. A state that holds the start of the other one's was
			// named in from there on too, so a save it names came after it; and one that names none since its own start,
			// which the other holds, has none that could be missing.
			const named = state.own !== null && (state.own === state.revision || ours.meta.deviceRevisions.has(this.deps.deviceId));
			const [older, newer] = named ? [incoming.meta, ours.meta] : [ours.meta, incoming.meta];
			const start = older.deviceRevisions.get(REVISIONS_START);
			if (start !== undefined && holdsRevision(newer, start)) return named;
		}
		const seen = hasSeen(incoming, savesUpTo((await this.requireBackups().allSources()).journal, state.revision));
		return seen === null ? ours !== null && holdsEditsMissingFrom(ours, incoming) : !seen;
	}

	/** Whether `ours` is nothing but the upgrade of a version that `theirs` goes on from. The backup taken before the upgrade tells. */
	private async isUpgradeOnly(ours: DbData, theirs: Lineage): Promise<boolean> {
		const { baseRevision } = ours.meta;
		if (baseRevision === null || !holdsRevision(theirs, baseRevision)) return false;
		const before = (await this.listSnapshots()).find((s) => s.kind === "pre-migration" && s.revision === baseRevision);
		const text = before === undefined ? null : await this.requireBackups().read(before.path);
		const upgraded = text === null ? null : this.load(text);
		return upgraded?.kind === "ok" && hasSameRecords(ours, upgraded.data);
	}

	/**
	 * Where this device stands; null when it has saved nothing. The last entry of its journal says so. Local storage
	 * is a hint: it can lose its last changes when the app is killed, so it counts only when the journal knows nothing of
	 * what it names. Then 0.6.0, which has no journal of its own, saved here last, or the journal is gone. A save on top of
	 * that state which only a full copy has counts too: the journal is gone, or could not take it.
	 */
	private async standing(dbId: string): Promise<Standing | null> {
		const backups = this.requireBackups();
		const entries = await backups.readJournal();
		const hint = this.deps.local.getLastWritten(dbId);
		const last = lastStanding(entries, hint);
		backups.goOnAfter(last?.rev);
		const stateOf = ({ rev, own, linksStart }: JournalEntry): Standing => ({ revision: rev, own: own === undefined ? rev : own, linksStart });
		const earlier = lastLinked(entries, hint);
		const linked = earlier === null ? undefined : stateOf(earlier);
		let state: Standing | null = null;
		if (hint !== null && !isLogged(entries, hint)) state = { revision: hint, own: hint, linked };
		else if (last !== null) state = { ...stateOf(last), linked: earlier === last ? undefined : linked };
		const base = await backups.unloggedBase(entries, state !== null);
		const saved = base === null ? null : this.standingIn(base);
		if (base !== null && saved?.own === base.revision && (state === null || holdsRevision(base, state.revision))) state = { ...state, ...saved };
		if (state !== null && !isLogged(entries, state.revision)) await this.standOn(dbId, state, false);
		return state;
	}

	/**
	 * Remembers a state this device goes on from without a save of its own. `told`: the user was told of what its journal
	 * has after that state, so the journal ends there. Nothing changes when that was while the app quits.
	 */
	private async standOn(dbId: string, { revision, own, linksStart }: Standing, told: boolean, backups = this.requireBackups()): Promise<void> {
		if (told && this.quitting) return;
		this.deps.local.setLastWritten(dbId, revision);
		try {
			await backups.appendJournal({ rev: revision, base: told ? revision : null, at: this.now(), ops: [], own, linksStart });
		} catch {
			// Local storage has it, and the next save logs it too. If the app is killed before that and local storage
			// is lost, the next open tells once more what was told.
		}
	}

	/** The state with this header, as one this device stands on. */
	private standingIn(meta: Pick<DbMeta, "revision" | "deviceRevisions" | "linksStart" | "schemaVersion">): Standing {
		return { revision: meta.revision, own: meta.deviceRevisions.get(this.deps.deviceId) ?? null, ...linksEntry(meta) };
	}

	/** Goes on from a loaded version that was found to have everything this device stood on, so that is not looked for again. */
	private async settleOn(meta: DbMeta, before: Standing): Promise<void> {
		await this.standOn(meta.dbId, { ...this.standingIn(meta), own: meta.deviceRevisions.get(this.deps.deviceId) ?? before.own }, false);
	}

	/** Goes on from a loaded version after the user was told of the edits it leaves out. */
	private async goOnFrom(meta: DbMeta): Promise<void> {
		await this.standOn(meta.dbId, this.standingIn(meta), true);
		try {
			// The version may never have been here before, and the next check needs its content.
			const text = await this.deps.file.read();
			if (text !== null && revisionOf(text) === meta.revision) await this.requireBackups().ensureBase(text, !this.quitting);
		} catch {
			// The next save writes a base.
		}
	}

	/** Goes on in the database of a copy that was told, when this device does not go on from another version of it: from the one the edits were made in. */
	private async goOnBefore({ editedFrom, backups }: ConflictCopy): Promise<void> {
		if (editedFrom !== null) await this.standOn(editedFrom.dbId, this.standingIn(editedFrom), true, backups);
	}

	/** The conflict copy that waits for a choice and holds exactly this state, when there is a sound one. One of an older version of Logwell can lack its links. */
	private async conflictCopyOf({ revision, linksStart }: Pick<Standing, "revision" | "linksStart">): Promise<{ path: string; text: string } | null> {
		const backups = this.requireBackups();
		for (const { path, revision: held } of await backups.listConflicts()) {
			const text = held === revision ? await backups.read(path) : null;
			const loaded = text === null ? null : this.load(text);
			if (text === null || loaded?.kind !== "ok" || loaded.data.meta.revision !== revision) continue;
			if (typeof linksStart !== "string" || loaded.data.meta.linksStart === linksStart) return { path, text };
		}
		return null;
	}

	/**
	 * Checks a file about to be used, written as schema `version`, for the state
	 * this device stands on, and keeps a copy of that one when the file leaves it
	 * out, and the same for the state with links before it. What a copy already told
	 * of has (`copied`) is not looked for. Returns the events to emit, after which the
	 * caller goes on from the file (goOnFrom), so it is told once: only a loss is told,
	 * since our last revision may simply have scrolled out of the capped history after
	 * many saves on another device.
	 */
	private async checkLostRevision(incoming: DbData, version: number, copied: DbMeta | null = null): Promise<StoreEvent[]> {
		const { meta } = incoming;
		const state = await this.standing(meta.dbId);
		if (state === null) return [];
		const lost: StoreEvent[] = [];
		let settled = false;
		for (const s of [state, state.linked]) {
			if (s === undefined || (copied !== null && holdsRevision(copied, s.revision) && (typeof s.linksStart !== "string" || s.linksStart === copied.linksStart))) continue;
			const found = await this.checkState(incoming, version, s);
			if (typeof found === "object") lost.push(found);
			else settled ||= found === "newer";
		}
		// Not sooner: when a check fails, the next open has to make all of them again.
		if (settled && lost.length === 0) await this.settleOn(meta, state);
		return lost;
	}

	/**
	 * Checks a file for one state of this device: the event of its loss, once a copy keeps it, or whether the file `holds`
	 * it. A `newer` file holds it too, and this device can stand on that one, so the check need not be made again.
	 */
	private async checkState(incoming: DbData, version: number, state: Standing): Promise<StoreEvent | "holds" | "newer"> {
		const { meta } = incoming;
		const { revision, own } = state;
		if (holdsRevision(meta, revision)) {
			const dropped = await this.droppedOf(incoming, version, state);
			if (dropped !== null && dropped !== "kept") return this.keepLost(state, dropped);
			const there = meta.deviceRevisions.get(this.deps.deviceId);
			// A write that was taken for failed can have landed. And links made again are only compared once: later, one of
			// them can be removed on purpose, and the copy that was read now can be gone.
			return dropped === "kept" || (there !== undefined && there !== own) ? "newer" : "holds";
		}
		// The state can be another device's, without a copy of it here. Then only our own last revision matters.
		const theirs = own !== revision;
		const ownMissing = theirs && own !== null && !holdsRevision(meta, own);
		// Edits that no save has are in a copy made before they were dropped, which the user may not have been told of.
		const waiting = await this.conflictCopyOf(state);
		const whole =
			waiting?.text ?? (await this.recoverRevision(revision)) ?? (ownMissing ? await this.recoverRevision(own) : null) ?? (await this.replayOn(incoming, revision));
		if (whole === null && theirs && !ownMissing) return "newer";
		const found = whole ?? (await this.remainsOf(incoming, own ?? revision));
		const read = (text: string | null): DbData | null => {
			const loaded = text === null ? null : this.load(text);
			return loaded?.kind === "ok" ? loaded.data : null;
		};
		const later = read(found);
		// What was found can be a later state that an older version made, without the links of this one.
		const lacking = later !== null && holdsRevision(later.meta, revision) ? await this.droppedOf(later, schemaVersionOf(later), state) : null;
		const left = lacking === "kept" ? null : lacking;
		const content = left?.content ?? found;
		const ours = left === null ? later : read(content);
		const lineage = ours === null ? [] : [...ours.meta.history, ours.meta.revision];
		// Its own history: a later state that holds it also lists what came after it.
		const before = lineage.slice(0, Math.max(0, lineage.indexOf(revision)));
		// Which edits it has says nothing about what a version between the two could not hold.
		const dropped = ours !== null && wasDropped(ours, incoming, version);
		if (left?.content !== null && !dropped && !(await this.leavesOutEdits(incoming, ours, state, before))) return "newer";
		return this.keepLost(state, whole === null || left !== null ? { content, partial: true } : { content });
	}

	/** Keeps a state that a version leaves out as a conflict copy unless one waits already; the event says so. */
	private async keepLost(state: Standing, { content, partial }: Remains): Promise<StoreEvent> {
		const { revision } = state;
		const whole = await this.conflictCopyOf(state);
		if (whole !== null || content === null) return { type: "lost-revision", revision, path: whole?.path ?? null };
		// The app can have been killed before the copy was told of.
		const header = readHeader(content);
		const waiting = header === null ? null : await this.conflictCopyOf(header);
		const path = waiting?.text === content ? waiting.path : await this.requireBackups().writeConflict(content, revision);
		return { type: "lost-revision", revision, path, ...(partial && { partial }) };
	}

	// -- writes ----------------------------------------------------------------

	private assertWritable(): void {
		if (this.closed) {
			// A change after close would be silently lost.
			throw new DomainError("ReadOnly", "This database was closed. Open it again and retry.");
		}
		if (this.readOnly !== null) refuseReadOnly();
	}

	/** Applies a new in-memory state and schedules a save. */
	commit(next: DbData, ops: readonly JournalOp[]): void {
		this.assertWritable();
		this.current = next;
		this.commits++;
		if (ops.length === 0) return;
		// One that comes in while the last save runs is no sign of the user.
		if (this.ioJobs === 0) this.quitting = false;
		this.pendingOps.push(...ops);
		this.scheduleSave();
	}

	private scheduleSave(): void {
		if (this.closed) return;
		const { scheduler } = this.deps;
		if (this.debounceHandle !== null) scheduler.clear(this.debounceHandle);
		this.debounceHandle = scheduler.set(() => void this.flush(), SAVE_DEBOUNCE_MS);
		if (this.maxDelayHandle === null) {
			this.maxDelayHandle = scheduler.set(() => void this.flush(), SAVE_MAX_DELAY_MS);
		}
	}

	private scheduleRetry(): void {
		if (this.closed) return;
		if (this.retryHandle !== null) this.deps.scheduler.clear(this.retryHandle);
		this.retryHandle = this.deps.scheduler.set(() => void this.flush(), SAVE_RETRY_MS);
	}

	/** Tells the user that the database is not saved as it is in memory, and tries again later. */
	private saveFailed(err: unknown): void {
		this.emit({ type: "save-error", message: err instanceof Error ? err.message : String(err) });
		this.scheduleRetry();
	}

	private clearTimers(): void {
		const { scheduler } = this.deps;
		for (const h of [this.debounceHandle, this.maxDelayHandle, this.retryHandle]) if (h !== null) scheduler.clear(h);
		this.debounceHandle = null;
		this.maxDelayHandle = null;
		this.retryHandle = null;
	}

	/** Writes pending changes now (called on blur, visibility change and unload). */
	flush(): Promise<void> {
		this.clearTimers();
		// With edits pending, the save itself finds the version that waits.
		return this.enqueue(() => (this.externalWaits && !this.isDirty ? this.handleExternalNow() : this.saveNow()));
	}

	/**
	 * The last save before the app quits: like close(), edits that cannot be
	 * written are kept as a conflict copy, since no retry may run. The store stays
	 * open (a quit can be cancelled). What is told from now on is told again on the next open (`quitting`). Never rejects.
	 */
	flushBeforeQuit(): Promise<void> {
		this.clearTimers();
		this.quitting = true;
		return this.enqueue(() => this.saveOrKeepPending());
	}

	/** The header of the next write of what is in memory, on top of `prev`. A version once reached stays, whatever is removed later. */
	private nextMeta(prev: DbMeta): DbMeta {
		const revision = newRevision(this.deps.ids);
		const schemaVersion = schemaVersionOf({ meta: prev, calendarLinks: this.data.calendarLinks });
		return {
			...prev,
			schemaVersion,
			linksStart: linksStartOf(prev, schemaVersion),
			revision,
			baseRevision: prev.revision,
			history: [...prev.history, prev.revision].slice(-HISTORY_LIMIT),
			deviceRevisions: withDeviceRevision(prev, this.deps.deviceId, revision),
			writtenBy: this.deps.deviceId,
			writtenAt: this.now(),
		};
	}

	/** The compare-and-swap check: the file still holds what we last read or wrote. */
	private isOnDisk(text: string): boolean {
		const disk = this.disk;
		if (disk === null) return false;
		if ("text" in disk) return text === disk.text;
		const revision = revisionOf(text);
		// Our newest attempt is our own write, for example a torn one whose header survived.
		return revision !== null && (revision === disk.revision || this.attempted.has(revision));
	}

	private async saveNow(): Promise<void> {
		if (this.current === null || this.readOnly !== null || !this.isDirty) return;
		const backups = this.requireBackups();
		const ops = this.pendingOps;
		const full = this.needsFullWrite;
		// A full write, or a journal whose chain no longer leads to the file, starts from a full copy.
		const snapshotFirst = full || this.journalStale;
		// After an external reload it is a "reload" snapshot, so the Data page can
		// name the reason.
		const snapshotKind: SnapshotKind = this.journalStale ? "reload" : "hourly";
		this.pendingOps = [];
		this.needsFullWrite = false;

		const prev = this.attempt ?? this.current.meta;
		const meta = this.nextMeta(prev);
		const content = serializeDb({ ...this.current, meta }, this.cache);
		// Before the file is written, so that the next open looks for this save even when the app is killed on the way.
		let entered = false;
		const log = (base: string | null, edits: JournalOp[]) => {
			entered = true;
			return backups.appendJournal({ rev: meta.revision, base, at: meta.writtenAt, ops: edits, ...linksEntry(meta) });
		};
		const done = (step: Promise<unknown>) => step.then(() => true, () => false);
		// The ops of a full write are not all it changed, so it is logged without them, once its copy is there.
		const logged = full || (await done(log(prev.revision, ops)));
		const copy = async (): Promise<void> => {
			// This device's own copy first: recovery relies on it, and no other device can remove it.
			await this.replaceUnsaved("base", await backups.writeBase("reload", content));
			if (full) await log(null, []);
			await this.replaceUnsaved("snapshot", await backups.writeSnapshot(snapshotKind, content));
			if (snapshotKind === "hourly") this.lastSnapshotAt = this.deps.clock.now().getTime();
		};
		const copied = !snapshotFirst || (await done(copy()));
		const journalOk = logged && copied;
		const requeue = (): void => {
			this.pendingOps = [...ops, ...this.pendingOps];
			this.needsFullWrite = this.needsFullWrite || full;
			if (!journalOk) this.journalStale = true;
		};
		// What held the journal is often gone once the file was tried, and there may be no next save to write the entry with.
		const logAgain = () => done(backups.appendWaiting());
		let result: FileWriteResult;
		this.attempted.add(meta.revision);
		this.attempt = meta;
		try {
			// After the journal and this device's own copy: they hold the edits when this cannot be written.
			if (this.original !== null) await this.backupBeforeRewrite(this.original.result, this.original.text);
			this.original = null;
			// Not sooner: the next open would look for a save that can be in no file, and not for the one before it.
			this.deps.local.setLastWritten(meta.dbId, meta.revision);
			result = await this.deps.file.write(content, (text) => this.isOnDisk(text));
		} catch (err) {
			// The write can have landed all the same. Then nothing is unsaved.
			if ((await this.deps.file.read().catch(() => null)) !== content) {
				requeue();
				await logAgain();
				this.saveFailed(err);
				return;
			}
			result = { written: true };
		}
		if (!result.written) {
			requeue();
			await logAgain();
			// The file is gone. No retry; the plugin's delete or rename
			// handling decides and tells the user.
			if (result.current === null) return;
			// The file changed after our last read and its modify event is
			// still on its way. Handle it now; with our changes pending, it is a fork.
			if (!(await this.takeExternal(result.current))) return;
			this.casFailures++;
			// Our changes are still pending only when the file held one of our
			// own revisions, which is now the compare-and-swap base: try again. A
			// save must never stall silently, so repeated failures are reported once
			// and retried on a timer.
			if (this.readOnly !== null || !this.isDirty) return;
			if (this.casFailures < CAS_FAILURE_LIMIT) {
				await this.saveNow();
				return;
			}
			if (this.casFailures === CAS_FAILURE_LIMIT) {
				this.emit({ type: "save-error", message: "The database file changed before every save attempt. Your changes are kept in memory." });
			}
			this.scheduleRetry();
			return;
		}
		this.casFailures = 0;
		// A full write whose copy failed has no entry yet: the file holds it now.
		await (entered ? logAgain() : done(log(null, [])));
		this.attempted.clear();
		this.attempt = null;
		this.unsaved = { base: null, snapshot: null };
		this.keptPending = null;
		this.current = { ...this.current, meta };
		this.disk = { revision: meta.revision };
		if (snapshotFirst && journalOk) this.journalStale = false;
		if (!journalOk) this.journalStale = true;
		this.emit({ type: "saved", revision: meta.revision });
		const { upgradesFrom } = this;
		this.upgradesFrom = null;
		if (upgradesFrom !== null) this.emit({ type: "migrated", from: upgradesFrom, to: meta.schemaVersion });
		await this.snapshotIfDue(content, !journalOk);
	}

	/** Records a copy written for a save attempt and removes that of the attempt before. */
	private async replaceUnsaved(which: "base" | "snapshot", path: string): Promise<void> {
		const replaced = this.unsaved[which];
		this.unsaved[which] = path;
		// A copy that cannot be removed is no reason to fail the save.
		if (replaced !== null) await this.requireBackups().removeCopy(replaced).catch(() => undefined);
	}

	/** Keeps the backups up to date with `content`, which is what the database file holds. */
	private async snapshotIfDue(content: string, force: boolean): Promise<void> {
		const backups = this.requireBackups();
		const now = this.deps.clock.now();
		try {
			// A negative interval means the clock went back: do not wait for the old time.
			const elapsed = this.lastSnapshotAt === null ? null : now.getTime() - this.lastSnapshotAt;
			const due = force || elapsed === null || elapsed < 0 || elapsed >= SNAPSHOT_INTERVAL_MS;
			const header = due ? readHeader(content) : null;
			if (due) {
				// Set until the base is there: without one the next save must not rely on the journal alone.
				this.journalStale = true;
				await backups.ensureBase(content);
				this.journalStale = false;
				// The journal is truncated at a base, but only when the base covers its
				// newest readable entry: that entry's revision is the base's or one of its
				// ancestors. Edits that never reached the file survive until the next save.
				const entries = await backups.readJournal();
				const last = entries.at(-1);
				if (header !== null && last !== undefined && last.own === undefined && holdsRevision(header, last.rev)) await backups.trimJournal(entries);
			}
			await backups.pruneBases();
			if (due) {
				// The history needs no second copy of a revision, whichever device wrote the first.
				if (!(await backups.hasSnapshotOf(header?.revision ?? ""))) await backups.writeSnapshot("hourly", content);
				this.lastSnapshotAt = now.getTime();
			}
			if (!(await backups.hasDailySnapshot(now))) await backups.writeSnapshot("daily", content);
			await backups.prune();
		} catch (err) {
			this.emit({ type: "backup-error", message: err instanceof Error ? err.message : String(err) });
		}
	}

	// -- external changes ------------------------------------------------------

	/** Handles a `modify` event for the database file. */
	handleExternalChange(): Promise<void> {
		return this.enqueue(() => this.handleExternalNow());
	}

	private async handleExternalNow(): Promise<void> {
		if (this.current === null || this.closed) return;
		const text = await this.deps.file.read();
		if (text === null) return;
		await this.takeExternal(text);
	}

	/**
	 * Takes in text found in the file that this store did not write (a modify event, or a failed compare-and-swap). When
	 * what it replaces, or a damaged text, cannot be kept as a copy, nothing changes, the user is told, a retry follows
	 * and the result is false.
	 */
	private async takeExternal(text: string): Promise<boolean> {
		const { disk, backups, backupsDbId } = this;
		this.externalWaits = false;
		try {
			await this.applyExternal(text);
			return true;
		} catch (err) {
			// It was taken in, and what failed came after that, for example a view that was told.
			if (this.disk !== disk) throw err;
			// The version can be of another database.
			this.backups = backups;
			this.backupsDbId = backupsDbId;
			this.externalWaits = true;
			this.saveFailed(err);
			return false;
		}
	}

	/** Decides what to do with the text for takeExternal. It sets `disk` once the text is taken in, and not before. */
	private async applyExternal(text: string): Promise<void> {
		if (this.current === null) return;
		const damaged = this.readOnly?.reason === "damaged" ? this.readOnly : null;
		// The damaged text we already handled.
		if (damaged !== null && this.disk !== null && "text" in this.disk && this.disk.text === text) return;
		// Self-write detection by header. An equal revision is a
		// no-op too, for example a CRLF checkout of our own write.
		// While read-only, a valid file is always loaded, even if it is ours. Only
		// the revision we just wrote or hold is a self-write: an older own revision
		// means the file was put back to it, and leaves out what we saved since.
		const revision = revisionOf(text);
		if (this.readOnly === null && revision !== null && (this.attempted.has(revision) || revision === this.current.meta.revision)) {
			// The file holds the revision we know, so it is the compare-and-swap
			// base from now on (for example `git checkout --ours` of a merge conflict
			// followed by "Restore backup"). Without this every later save would fail.
			this.disk = diskStateOf(text);
			return;
		}
		const result = this.load(text);
		if (this.readOnly?.reason === "newer-schema" && result.kind !== "ok") {
			// Never write; just show the newer content if it can be read. A file that
			// is valid again is loaded below and makes the store writable.
			if (result.kind === "newer" && result.data !== null) this.replaceData(result.data);
			this.disk = diskStateOf(text);
			this.emit({ type: "loaded", cause: "external" });
			return;
		}
		if (result.kind !== "ok") {
			// Keep the in-memory state (the newest valid one) and stop writing. The
			// pending edits are kept as a copy, announced when a valid file returns.
			// They are nowhere else, so their copy comes before that of the damaged text.
			let copy = this.isDirty ? await this.writeConflictCopy() : null;
			// A save that no backup took was only in the file, so its entry must not wait for the next save.
			await this.backups?.appendWaiting().catch(() => undefined);
			// A damaged file of an unknown database has no backup folder. Its text stays where it is, since it is not written.
			if (result.kind === "failed") await this.backups?.writeConflict(text, damagedCopyLabel(result.failure));
			// No await from the last look at what is pending to the read-only state, so
			// every command is in the copy or is refused.
			while (this.isDirty && copy?.commits !== this.commits) copy = await this.writeConflictCopy();
			if (copy !== null) this.unsavedCopy = copy;
			this.pendingOps = [];
			this.needsFullWrite = false;
			this.disk = diskStateOf(text);
			if (result.kind === "newer") {
				if (result.data !== null) this.replaceData(result.data);
				this.setReadOnly({ reason: "newer-schema", version: result.version });
				this.emit({ type: "loaded", cause: "external" });
			} else {
				// Damage while open: the state that was open is the newest
				// valid one, so it is what "Restore backup" writes (pending edits included).
				const recoveredFrom = damaged !== null ? damaged.recoveredFrom : RECOVERED_IN_MEMORY;
				this.setReadOnly({ reason: "damaged", failure: result.failure, detail: result.detail, recoveredFrom });
			}
			return;
		}

		const ours = this.current.meta;
		const incoming = result.data;
		// A placeholder (damaged on open, nothing recovered) has nothing worth keeping,
		// and neither has the read-only view of a newer-schema file.
		const placeholder = (damaged !== null && damaged.recoveredFrom === null) || this.readOnly?.reason === "newer-schema";
		// A state shown from the backups need not have been in this file. A device that knows where it stands looks for
		// that state instead (checkLostRevision, below).
		const shownOnly =
			damaged !== null &&
			damaged.recoveredFrom !== null &&
			damaged.recoveredFrom !== RECOVERED_IN_MEMORY &&
			(await this.standing(ours.dbId)) !== null;
		const sameDb = incoming.meta.dbId === ours.dbId;
		const keepsOurs = placeholder || shownOnly || (sameDb && !this.isDirty && !(await this.leavesOutEdits(incoming, this.current, this.standingIn(ours), ours.history)));
		// A command can have come in meanwhile, so what is pending is looked at last.
		const replacesOurs = this.unsavedCopy !== null || !keepsOurs || !(placeholder || (sameDb && !this.isDirty));
		// A file written by an older build after ours holds no calendar links, also when it descends from our revision, and
		// so does one rolled back to before the first link.
		const incomingVersion = writtenVersion(result);
		const conflicts: ConflictCopy[] = [];
		// Edits kept when the file turned unreadable are already in their copy (and
		// a newer-schema memory is not ours to copy, but for what the next file cannot hold).
		let copy: ConflictCopy | null = null;
		if (this.unsavedCopy !== null) conflicts.push(this.unsavedCopy);
		else if (replacesOurs) copy = await this.writeConflictCopy();
		// An older file cannot hold sections (before v3), repeating
		// tasks (before v4), TickTick links (before v5), yearly repeats (before v6), the notes of a repeating task's
		// days (before v7), moved dates (before v8) or calendar links (before v9), so replacing newer memory with it
		// would silently drop them. Keep them as a conflict copy first.
		const isCopied = copy !== null || (this.unsavedCopy !== null && this.readOnly?.reason !== "newer-schema");
		if (!isCopied && (this.readOnly?.reason === "newer-schema" ? holdsDataNewerThan(this.current, incomingVersion) : wasDropped(this.current, incoming, incomingVersion))) {
			// The view of a newer file attached no backups: its copy belongs with those of its own database.
			this.attachBackups(ours.dbId);
			copy = await this.writeConflictCopy();
		}
		this.attachBackups(incoming.meta.dbId);
		// The copy is of the state that was open. What this device stands on is another one when that state was only shown,
		// and when this is another database, which it saved in earlier. A copy of a newer version cannot be read here, so what
		// this device stands on needs one of its own.
		const kept = conflicts.length === 0 && copy === null ? null : (this.unsavedCopy?.meta ?? ours);
		const copied = kept !== null && kept.schemaVersion > CURRENT_SCHEMA_VERSION ? null : kept;
		const wasOpen = this.readOnly === null && sameDb;
		const lost = wasOpen ? [] : await this.checkLostRevision(incoming, incomingVersion, copied);
		// It has everything of ours, but its header does not say so: of the edits, or of links that were dropped and made again.
		const settles = wasOpen && (!holdsRevision(incoming.meta, ours.revision) || (ours.linksStart !== undefined && ours.linksStart !== incoming.meta.linksStart));
		// No await from here to the replacement, so no command can slip in between and be lost.
		while (copy !== null && copy.commits !== this.commits) copy = await this.writeConflictCopy(copy.backups);
		if (copy !== null) conflicts.push(copy);
		this.clearTimers();
		this.pendingOps = [];
		this.needsFullWrite = this.mayRewrite(result);
		this.original = result.issues.length > 0 || result.migratedFrom !== null ? { result, text } : null;
		this.upgradesFrom = result.migratedFrom;
		// The journal chain ends at our last revision, not at the loaded one.
		this.journalStale = true;
		this.replaceData(incoming);
		this.disk = diskStateOf(text);
		this.attempted.clear();
		this.attempt = null;
		this.unsaved = { base: null, snapshot: null };
		this.unsavedCopy = null;
		if (this.readOnly !== null) {
			this.readOnly = null;
			this.emit({ type: "writable" });
		}
		// The conflict copy is announced before anything that redraws the views, and
		// a repaired file is saved even when a handler of the reload throws.
		for (const { path, meta } of conflicts) this.emit({ type: "conflict", path, ...(meta.schemaVersion > CURRENT_SCHEMA_VERSION ? { newer: true } : {}) });
		for (const event of lost) this.emit(event);
		this.reportRepairs(result.issues);
		try {
			this.emit({ type: "loaded", cause: "external" });
		} finally {
			for (const c of conflicts) if (c.editedFrom?.dbId !== incoming.meta.dbId) await this.goOnBefore(c);
			// Ours is in a copy the user knows of, so this device goes on from the loaded version: the next open does not
			// report ours as lost.
			const ownThere = this.standingIn(incoming.meta).own;
			const before = settles ? await this.standing(ours.dbId).catch(() => null) : null;
			if (conflicts.length > 0 || lost.length > 0) await this.goOnFrom(incoming.meta);
			else if (before !== null) await this.settleOn(incoming.meta, before);
			else if (ownThere !== null) await this.requireBackups().catchUp(ownThere).catch(() => undefined);
			if (this.needsFullWrite) await this.saveNow();
		}
	}

	/**
	 * Saves the in-memory version (with pending edits) as a conflict copy, in the place of the one there is of it
	 * (`keptPending`). A copy that holds edits is never written over, since it can be all there is of them: the new one
	 * is there under a name of its own before the older one goes. A command committed while the copy is written is added.
	 * One can still come in before the caller goes on, so a caller that is about to drop this version looks at `commits`
	 * once more. A copy with unsaved edits is the state this device must find again, until the user is told of it or a
	 * save has them. The journal has it first, since nothing would lead to the copy when the app is killed right after.
	 */
	private async writeConflictCopy(backups = this.requireBackups()): Promise<ConflictCopy> {
		for (;;) {
			const { commits, data, keptPending: older } = this;
			// One that holds every commit stays as it is, unless it was dismissed meanwhile. A save can have been tried since.
			if (older?.commits === commits && (await backups.read(older.path).catch(() => null)) !== null) {
				if (older.editedFrom !== null) await this.logCopy(older, { base: null, ops: [] });
				return older;
			}
			const editedFrom = this.isDirty ? data.meta : null;
			const full = this.needsFullWrite;
			const known = this.announcedCopy?.commits === commits ? this.announcedCopy.meta : null;
			// The name carries the revision, and with edits that is a new one each time.
			const meta = editedFrom === null ? data.meta : (known ?? this.nextMeta(editedFrom));
			if (editedFrom !== null && known === null) {
				this.announcedCopy = { commits, meta };
				const before = this.attempt ?? editedFrom;
				// The ops of a full write are not all it changed, so only the copy has them. Without the copy, this device
				// stands on what it saved before.
				await this.logCopy({ meta, backups }, full ? { base: null, ops: [], own: this.standingIn(before).own, copy: true } : { base: before.revision, ops: [...this.pendingOps] });
			}
			const label = meta.schemaVersion > CURRENT_SCHEMA_VERSION ? newerCopyLabel(meta.schemaVersion) : meta.revision;
			const path = await backups.writeConflict(serializeDb({ ...data, meta }), label);
			const written = { path, backups, commits, meta, editedFrom };
			this.keptPending = written;
			if (editedFrom !== null) {
				this.deps.local.setLastWritten(meta.dbId, meta.revision);
				if (full) await this.logCopy(written, { base: null, ops: [] });
			}
			// The edits are safe, so an older copy that cannot be removed is no error.
			if (older !== null && older.path !== path) await backups.removeCopy(older.path).catch(() => undefined);
			if (this.commits === commits) return written;
		}
	}

	/** Makes a copy with unsaved edits the state this device must find again. An entry that cannot be written waits for the next one, and local storage has the revision. */
	private async logCopy({ meta, backups }: Pick<ConflictCopy, "meta" | "backups">, entry: Pick<JournalEntry, "base" | "ops" | "own" | "copy">): Promise<void> {
		await backups.appendJournal({ rev: meta.revision, at: meta.writtenAt, ...entry, ...linksEntry(meta) }).catch(() => undefined);
	}

	// -- explicit replacement --------------------------------------------------

	/**
	 * Replaces all records and writes immediately, taking a snapshot of the
	 * current state first when `backupKind` is given (import, restore). `check`
	 * may throw to cancel; it runs first, so a refused replacement writes nothing.
	 */
	replaceAll(collections: DbCollections, backupKind: SnapshotKind | null, check?: (current: DbData) => void): Promise<void> {
		return this.enqueue(async () => {
			this.assertWritable();
			// An external change queued ahead of this job has been applied by now,
			// so the caller's stale-state check sees what is really being replaced.
			check?.(this.data);
			if (backupKind !== null) {
				// A command committed while the backup is written is taken into a new
				// backup, so the replacement never drops it unseen. From the last check
				// to the replacement there is no await, so none can slip in.
				for (;;) {
					const seen = this.commits;
					await this.requireBackups().writeSnapshot(backupKind, this.serialize());
					if (this.commits === seen) break;
				}
			}
			this.replaceData({ ...collections, meta: this.data.meta });
			this.pendingOps = [];
			this.needsFullWrite = true;
			await this.saveNow();
			this.emit({ type: "loaded", cause: "replace" });
		});
	}

	/** A snapshot of the current state, taken before an action that writes much at once (`pre-sync`: the first TickTick sync). */
	snapshot(kind: SnapshotKind): Promise<void> {
		return this.enqueue(async () => {
			this.assertWritable();
			await this.requireBackups().writeSnapshot(kind, this.serialize());
		});
	}

	/** "Restore backup" from the damaged banner: write the recovered state as a new revision. */
	restoreRecovered(): Promise<void> {
		return this.enqueue(async () => {
			if (this.readOnly?.reason !== "damaged" || this.readOnly.recoveredFrom === null) {
				throw new DomainError("InvalidValue", "No recovered backup is available.");
			}
			// A file that changed meanwhile is taken in first: a valid one ends this, and can hold what no backup has.
			const text = await this.deps.file.read();
			if (text !== null && !this.isOnDisk(text)) {
				const taken = await this.takeExternal(text);
				if (!taken || this.readOnlyState?.reason !== "damaged") {
					this.emit({ type: "loaded", cause: "replace" });
					return;
				}
			}
			// Edits kept when the file turned unreadable are in what is shown.
			const shown = { ...this.data, meta: this.unsavedCopy?.meta ?? this.data.meta };
			const isShown = (s: Standing): boolean => holdsRevision(shown.meta, s.revision);
			// Told before the save: the file is this device's own from then on, and the next open looks for nothing before it.
			const last = await this.standing(this.data.meta.dbId);
			const states = [last ?? undefined, last?.linked, await this.lastLinkedBefore(shown.meta, last)].filter((s) => s !== undefined);
			// Loading a copy of an older version upgraded it, which brings nothing back that it could not hold.
			const { recoveredFrom } = this.readOnly;
			const source = recoveredFrom === RECOVERED_IN_MEMORY ? null : readHeader((await this.requireBackups().read(recoveredFrom)) ?? "");
			const version = source?.revision === shown.meta.revision ? source.schemaVersion : schemaVersionOf(shown);
			for (const s of states.filter((s, i) => states.findIndex((other) => other.revision === s.revision) === i)) {
				const found = await this.checkState(shown, version, s);
				if (typeof found === "object") this.emit(found);
			}
			// A database that had calendar links is not written as one that never did.
			if (states.some((s) => isShown(s) && typeof s.linksStart === "string")) this.current = { ...this.data, meta: { ...this.data.meta, schemaVersion: CURRENT_SCHEMA_VERSION } };
			this.readOnly = null;
			this.needsFullWrite = true;
			// The compare-and-swap base is the damaged text, so a file that changed
			// again meanwhile is handled as an external change instead.
			await this.saveNow();
			if (this.readOnly === null) {
				// The edits kept when the file turned unreadable are in the file now.
				this.unsavedCopy = null;
				this.emit({ type: "writable" });
			}
			this.emit({ type: "loaded", cause: "replace" });
		});
	}

	/** Replaces all records with those in the text of a backup file or conflict copy (`what` names it in the error), and says what was repaired in them. */
	private async restoreText(text: string | null, what: "backup file" | "conflict copy"): Promise<void> {
		if (text === null) throw new DomainError("NotFound", `The ${what} no longer exists.`);
		const loaded = this.load(text);
		if (loaded.kind !== "ok") throw new DomainError("InvalidValue", `The ${what} cannot be read.`);
		await this.replaceAll(collectionsOf(loaded.data), "pre-restore");
		this.reportRepairs(loaded.issues);
	}

	/** Restores a snapshot file (Data section). The current state is backed up first. */
	async restoreSnapshot(path: string): Promise<void> {
		const text = await this.requireBackups().read(path);
		await this.restoreText(text, "backup file");
	}

	/** Writes a conflict copy's records on top of the current revision. The current state is backed up first. */
	async restoreConflict(conflictPath: string): Promise<void> {
		const text = await this.requireBackups().read(conflictPath);
		await this.restoreText(text, "conflict copy");
	}

	/**
	 * Moves a handled conflict copy to resolved. The user is there then, so what a cancelled quit told counts as told from
	 * now on. A notice can outlive its store, and this device can have moved on since: a closed store that is not
	 * `stillAt` what the copy holds only moves the copy.
	 */
	resolveConflict(conflictPath: string): Promise<void> {
		return this.enqueue(async () => {
			const backups = this.requireBackups();
			const { closed } = this;
			const handled = closed && this.quitting ? await backups.read(conflictPath) : null;
			await backups.resolveConflict(conflictPath);
			if (!this.quitting) return;
			// Edits that are in no file yet, or a file that is not used, leave the place to what comes next.
			const settled = !this.isDirty && this.readOnly === null;
			if (closed && !(settled && (await this.stillAt(handled).catch(() => false)))) return;
			// The file can be a later version by now, and without a copy of this one nothing leads to what it has of this device.
			if (closed) await backups.ensureBase(this.serialize());
			this.quitting = false;
			if (settled) await this.goOnFrom(this.data.meta);
		});
	}

	/**
	 * Whether this device still stands on the state of this copy and the file leaves it out, as when the copy was told.
	 * Another session can have saved or told since, or opened a version that has it, which moves this device nowhere.
	 * While the file cannot be used, another session can be open that still has to look for that state.
	 */
	private async stillAt(copy: string | null): Promise<boolean> {
		const revision = copy === null ? null : revisionOf(copy);
		const file = this.load((await this.deps.file.read()) ?? "");
		if (revision === null || file.kind !== "ok" || holdsRevision(file.data.meta, revision)) return false;
		return (await this.standing(this.data.meta.dbId))?.revision === revision;
	}

	async listSnapshots(): Promise<BackupInfo[]> {
		return this.backups === null ? [] : this.backups.listSnapshots();
	}

	async listConflicts(): Promise<BackupInfo[]> {
		return this.backups === null ? [] : this.backups.listConflicts();
	}

	/** The current content as written to disk (used for export). */
	serialize(): string {
		return serializeDb(this.data, this.cache);
	}

	/** Writes what is pending; from now on commits throw. */
	async close(): Promise<void> {
		this.closed = true;
		this.clearTimers();
		await this.enqueue(() => this.saveOrKeepPending());
	}

	/** Saves what is pending, also what is committed meanwhile (a quit goes on taking edits); what cannot be saved is kept as a conflict copy. Never rejects. */
	private async saveOrKeepPending(): Promise<void> {
		for (let left = FINAL_SAVE_LIMIT; left > 0; left--) {
			const { commits } = this;
			try {
				await this.saveNow();
			} catch (err) {
				this.emit({ type: "save-error", message: `Saving failed: ${err instanceof Error ? err.message : String(err)}` });
			}
			// A newer edit gets a save of its own before anything is kept as a copy.
			if (this.commits !== commits && left > 1) continue;
			await this.keepPending();
			if (this.commits === commits) return;
		}
	}

	/** Keeps what a final save left pending as a conflict copy, and says so. Never rejects. */
	private async keepPending(): Promise<void> {
		// The last chance for journal entries that no save after them could write. Local storage has the revision too.
		await this.backups?.appendWaiting().catch(() => undefined);
		// Changes are still pending: the file was deleted (a save never recreates
		// a missing file) or could not be written. Keep them as a conflict copy
		// rather than dropping them when the session ends. This does not depend on
		// what the file holds now: a sync tool may have recreated it right after
		// the failed save.
		if (this.unsavedCopy !== null) {
			// Edits kept when the file turned unreadable never reached a file: say where they are.
			await this.tellPendingKept(this.unsavedCopy);
		} else if (this.current !== null && this.isDirty && this.backups !== null) {
			try {
				await this.tellPendingKept(await this.writeConflictCopy());
			} catch (err) {
				// This must never reject: a session switch and the quit wait for it.
				// Say plainly that the edits are gone instead. Not a save error: no
				// further attempt follows.
				this.emit({ type: "edits-lost", message: err instanceof Error ? err.message : String(err) });
			}
		}
	}

	/** Says where pending edits were kept. The next open need not look for them, unless only a quit told of them. */
	private async tellPendingKept(copy: ConflictCopy): Promise<void> {
		this.emit({ type: "pending-saved-as-conflict", path: copy.path });
		// A newer-schema file of another database can be shown by then, which has no place in the journal of this one.
		if (this.data.meta.dbId === this.backupsDbId) await this.goOnFrom(this.data.meta);
		else await this.goOnBefore(copy);
	}
}
