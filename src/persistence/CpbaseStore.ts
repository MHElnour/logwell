import { DomainError, refuseReadOnly } from "../domain/errors";
import { type Clock, type IdGenerator, nowInstant } from "../domain/ports";
import { utcDateOf } from "../domain/time";
import { type BackupStore, MERGE_COPY_LABEL, SNAPSHOT_INTERVAL_MS, type BackupInfo, type SnapshotKind } from "./backups";
import type { DbFile, FileWriteResult } from "./gateway";
import { chainTo, type JournalEntry, type JournalOp, replayJournal } from "./journal";
import { type Migration, MIGRATIONS, planMigration, runMigrations } from "./migrations";
import {
	COLLECTIONS,
	CURRENT_SCHEMA_VERSION,
	type DbCollections,
	type DbData,
	type DbMeta,
	HISTORY_LIMIT,
	collectionsOf,
	createEmptyDb,
	isSafeId,
	PLACEHOLDER_DB_ID,
	recordId,
	withDeviceRevision,
} from "./schema";
import { type ParseFailure, RecordLineCache, parseDbText, readHeader, revisionOf, serializeDb, serializeRecord } from "./serializer";
import { convertRepeats, leftOutTexts } from "./repeatConversion";
import { type LoadCalendar, OLD_FORMAT, type OldDbData } from "./oldRepeats";
import { fillDueDates, moveSeriesNotes } from "./seriesNotes";
import { CollectionError, CURRENT_FORMAT, validateDb, type ValidatedDb } from "./validate";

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
 * it took over after a notice. `own` is the last revision of this device that it holds, null when it has none.
 */
interface Standing {
	revision: string;
	own: string | null;
}

/** A conflict copy of the version in memory: its path, the backups of its database, and the commit count it holds. */
interface ConflictCopy {
	path: string;
	backups: BackupStore;
	commits: number;
	/** Its header, which says what it holds. */
	meta: DbMeta;
}

/** `recoveredFrom` value when the damage arrived while open and the open state is the recovery. */
const RECOVERED_IN_MEMORY = "in-memory";

type LoadedText = Extract<LoadResult, { kind: "ok" }>;

/** What a load changed, which makes the store write the file. */
type RewriteReason = Pick<LoadedText, "migratedFrom" | "issues">;

/** An upgrade in memory that the file does not have yet. */
type PendingUpgrade = Pick<Extract<StoreEvent, { type: "migrated" }>, "from" | "leftOut">;

function upgradeOf({ migratedFrom: from, leftOut }: LoadedText): PendingUpgrade | null {
	return from === null ? null : { from, leftOut };
}

/** Whether a loaded version is written as it was migrated or repaired. */
function isRewritten({ migratedFrom, issues }: RewriteReason): boolean {
	return migratedFrom !== null || issues.length > 0;
}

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
	| { type: "conflict"; path: string }
	/** close() could not save pending changes; they were kept as the conflict copy at `path`. */
	| { type: "pending-saved-as-conflict"; path: string }
	/**
	 * close() could neither save pending changes nor keep them as a conflict copy: they are
	 * gone. `message` is the reason. The store is closed, so nothing is retried.
	 */
	| { type: "edits-lost"; message: string }
	/** `path`: the copy of what this device saved, or null when the backups do not lead to it. */
	| { type: "lost-revision"; revision: string; path: string | null }
	| { type: "repaired"; issues: string[] }
	/** Problems found on open and left as they are (nothing is written for them). */
	| { type: "noticed"; notes: string[] }
	/** The file was written in the newer schema, after a backup of it as it was. `leftOut`: what only that backup still has. */
	| { type: "migrated"; from: number; to: number; leftOut: string[] }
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

/** The records of a file with its repeating tasks up to date; per line, a note link that went (`dropped`), and what the current schema has no place for (`leftOut`). */
interface CurrentRepeats {
	data: DbData;
	dropped: string[];
	leftOut: string[];
}

/** A full copy with the journal replayed on it, and what of it went. */
type ReplayedSnapshot = Pick<CurrentRepeats, "data" | "dropped">;

/** What the backups hold, and the full copy it starts from. */
type RecoveredState = ReplayedSnapshot & { from: string };

export type LoadResult =
	| { kind: "ok"; data: DbData; issues: string[]; notes: string[]; migratedFrom: number | null; leftOut: string[] }
	| { kind: "newer"; version: number; data: DbData | null }
	| { kind: "failed"; failure: LoadFailure; detail: string };

/** What a text holds, in the form its schema version has it. */
type ReadText = (ValidatedDb<DbData> & { kind: "ok"; migratedFrom: null }) | (ValidatedDb<OldDbData> & { kind: "ok"; migratedFrom: number });

export interface LoadOptions {
	migrations?: readonly Migration[];
	/** A backup to import: a repeating task is on the day that was current when the text was written, not on today's. */
	asWritten?: boolean;
}

/**
 * Parses, migrates and validates database text. Pure apart from the clock value and the calendar settings, which only
 * say which day a repeating task of an older file is on (withCurrentRepeats).
 */
export function loadText(text: string, now: string, calendar: LoadCalendar, { migrations, asWritten = false }: LoadOptions = {}): LoadResult {
	const result = readText(text, now, migrations);
	if (result.kind !== "ok") return result;
	const { writtenAt } = result.data.meta;
	const { data, dropped, leftOut } = withCurrentRepeats(result, [], asWritten && utcDateOf(writtenAt) !== null ? writtenAt : now, calendar);
	return { ...result, data, issues: [...result.issues, ...dropped], leftOut };
}

/**
 * The records of a text that was read, with the entries of `chain` replayed on them, as the current schema has them. The
 * repeating tasks of an older file are converted last: its log goes on from the file as the older version wrote it.
 */
function withCurrentRepeats(read: ReadText, chain: readonly JournalEntry[], now: string, calendar: LoadCalendar): CurrentRepeats {
	if (read.migratedFrom === null) return { data: replayJournal(read.data, chain, CURRENT_FORMAT), dropped: [], leftOut: [] };
	const moved = moveSeriesNotes(fillDueDates(replayJournal(read.data, chain, OLD_FORMAT), read.migratedFrom), now, calendar);
	const { data, dropped } = convertRepeats(moved.data, now, calendar);
	const calendarLinks = new Map([...data.calendarLinks.values()].map((link) => [recordId("calendarLinks", link), link]));
	return { data: { ...data, calendarLinks }, dropped: moved.dropped, leftOut: leftOutTexts(dropped) };
}

/** `loadText` before `withCurrentRepeats`. */
function readText(text: string, now: string, migrations: readonly Migration[] = MIGRATIONS): ReadText | Exclude<LoadResult, { kind: "ok" }> {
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
					const v = validateDb({ ...parsed.raw, schemaVersion: CURRENT_SCHEMA_VERSION }, now, CURRENT_FORMAT).data;
					data = { ...v, meta: { ...v.meta, schemaVersion: version } };
				} catch {
					data = null;
				}
				return { kind: "newer", version, data };
			}
			case "current":
				return { kind: "ok", ...validateDb(parsed.raw, now, CURRENT_FORMAT), migratedFrom: null };
			case "migrate":
				return { kind: "ok", ...validateDb(runMigrations(parsed.raw, plan.steps), now, OLD_FORMAT), migratedFrom: plan.from };
		}
	} catch (err) {
		if (err instanceof CollectionError) return { kind: "failed", failure: "invalid", detail: err.message };
		throw err;
	}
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

/**
 * Whether a file with this header can lack edits of the state a device stands on (`history`: its ancestors, [] if
 * unknown). When it cannot be told, it does: a notice too many is better than a silent loss.
 */
function leavesOutEdits(file: Lineage, { revision, own }: Standing, history: readonly string[]): boolean {
	const relation = lineageRelation(file, revision, history);
	// Another device's version leaves the history in time. Then the file must name this device's own last save.
	if (relation === "unknown" && own !== revision) return own !== null && !holdsRevision(file, own);
	return relation !== "descendant";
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
 * The records of a replacement (a restore, an import, "Keep mine"), whose calendar links no longer say what their event
 * said. Beside older tasks and links the event of today looks changed in the calendar, and a sync would undo the
 * replacement. A link that is the very record in `held`, as a merge hands it on, stays as it is: it still says what it
 * and the calendar last agreed on. `modifiedAt` stays: which event a task has is no newer than it was, so a later import
 * still takes the newer link, and two devices that restore one backup hold the same records.
 */
function withForgottenCalendarLinks<T extends Pick<DbCollections, "calendarLinks">>(data: T, held?: DbCollections["calendarLinks"]): T {
	const calendarLinks = new Map(
		[...data.calendarLinks].map(([id, link]) => {
			if (link === held?.get(id)) return [id, link];
			const { sent: _sent, ...rest } = link;
			return [id, { ...rest, etag: null, base: {} }];
		}),
	);
	return { ...data, calendarLinks };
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
	/** The text of a loaded version that a migration or a repair changed, until a snapshot holds it: the file is not written before. */
	private original: { result: RewriteReason; text: string } | null = null;
	/** What the file is upgraded from while only memory holds its migration; the save that writes it says so. */
	private upgrade: PendingUpgrade | null = null;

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
				const lost = await this.checkLostRevision(result.data);
				if (lost !== null) {
					this.emit(lost);
					await this.goOnFrom(result.data.meta);
				}
				// Not sooner: a save makes the file this device's own, and the next open looks for nothing before it.
				this.needsFullWrite = isRewritten(result);
				this.upgrade = upgradeOf(result);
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
		const holding = last === null ? null : await this.recoverHolding(last.revision);
		if (holding !== null) return holding;
		for (const { path, chain } of backups.newestContentFirst(await backups.allSources(), null)) {
			const text = await backups.read(path);
			const replayed = text === null ? null : this.replaySnapshot(text, chain);
			if (replayed !== null) return { ...replayed, from: path };
		}
		return null;
	}

	/**
	 * The newest state in the backup folder that holds `revision`, whichever device wrote it. Newest by time, except that
	 * a state which goes on from another one is newer than it whatever the clocks of the two devices say.
	 */
	private async recoverHolding(revision: string): Promise<RecoveredState | null> {
		const backups = this.requireBackups();
		let best: RecoveredState | null = null;
		/** Every revision a copy read so far holds. An older state than one of these cannot hold more, so it is not read. */
		const seen = new Set<string>();
		const copies = backups.newestContentFirst(await backups.allSources(), revision);
		const skipped: typeof copies = [];
		const read = async ({ path, chain }: (typeof copies)[number]): Promise<void> => {
			const text = await backups.read(path);
			const header = text === null ? null : readHeader(text);
			if (text === null || header === null) return;
			// Judged from the header, so only a copy that will do is loaded.
			const holds = new Set([...header.history, header.revision, ...header.deviceRevisions.values(), ...chain.map((e) => e.rev)]);
			if (holds.has(revision) && (best === null || holds.has(best.data.meta.revision))) {
				const replayed = this.replaySnapshot(text, chain);
				if (replayed === null) return;
				best = { ...replayed, from: path };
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
		const { data, dropped, leftOut } = withCurrentRepeats(loaded, chain, this.now(), this.deps.calendar());
		return { data: { ...data, meta: this.replayedMeta(data.meta, chain) }, dropped: [...dropped, ...leftOut] };
	}

	/**
	 * The header after replaying `chain` on top of `base`. Every replayed revision goes
	 * into history: lineageRelation relies on history being a contiguous run of the lineage.
	 */
	private replayedMeta(base: DbMeta, chain: readonly JournalEntry[]): DbMeta {
		const revision = chain.at(-1)?.rev;
		if (revision === undefined) return base;
		const ancestors = [...base.history, base.revision, ...chain.slice(0, -1).map((e) => e.rev)];
		return {
			...base,
			revision,
			baseRevision: ancestors[ancestors.length - 1] ?? null,
			history: ancestors.slice(-HISTORY_LIMIT),
			deviceRevisions: chain.reduce((before, e) => (e.by === undefined ? before : withDeviceRevision(before, e.by, e.rev)), base.deviceRevisions),
		};
	}

	/** The full copies from which the journal leads to exactly `target`, the newest first, with the entries that do. Each is read when it is asked for. */
	private async *copiesLeadingTo(target: string): AsyncGenerator<{ text: string; chain: JournalEntry[] }> {
		const backups = this.requireBackups();
		const { copies, journal } = await backups.allSources();
		for (const copy of copies) {
			const chain = chainTo(journal, copy.revision, target);
			const text = chain === null ? null : await backups.read(copy.path);
			if (chain !== null && text !== null) yield { text, chain };
		}
	}

	/** The content of a specific revision from the backups; when no copy leads to exactly that one, a later state that holds it. */
	async recoverRevision(target: string): Promise<string | null> {
		for await (const { text, chain } of this.copiesLeadingTo(target)) {
			const data = this.replaySnapshot(text, chain)?.data;
			// The replayed header's revision is the revision the replay reached.
			if (data?.meta.revision === target) return chain.length === 0 ? text : serializeDb(data);
		}
		const holding = await this.recoverHolding(target);
		return holding === null ? null : serializeDb(holding.data);
	}

	/**
	 * Where this device stands; null when it has saved nothing. The last entry of its journal says so. Local storage
	 * is a hint: it can lose its last changes when the app is killed, so it counts only when the journal knows nothing of
	 * what it names. Then 0.6.0, which has no journal of its own, saved here last, or the journal could not take the entry.
	 */
	private async standing(dbId: string): Promise<Standing | null> {
		const backups = this.requireBackups();
		const entries = await backups.readJournal();
		const hint = this.deps.local.getLastWritten(dbId);
		if (hint !== null && !entries.some((e) => e.rev === hint)) {
			const state = { revision: hint, own: hint };
			// Logged, so that a later save is known to come after it although local storage may lag behind.
			await this.standOn(dbId, state, false);
			return state;
		}
		const last = entries.at(-1);
		return last === undefined ? null : { revision: last.rev, own: last.own === undefined ? last.rev : last.own };
	}

	/**
	 * Remembers a state this device goes on from without a save of its own. `told`: the user was told of what its journal
	 * has after that state, so the journal ends there.
	 */
	private async standOn(dbId: string, { revision, own }: Standing, told: boolean): Promise<void> {
		this.deps.local.setLastWritten(dbId, revision);
		try {
			await this.requireBackups().appendJournal({ rev: revision, base: told ? revision : null, at: this.now(), ops: [], own });
		} catch {
			// Local storage has it, and the next save logs it too. If the app is killed before that and local storage
			// is lost, the next open tells once more what was told.
		}
	}

	/** Goes on from a loaded version after the user was told of the edits it leaves out. */
	private async goOnFrom(meta: DbMeta): Promise<void> {
		// A version that names no device (0.6.0 saved it) can have any save of this one, so the last one still counts.
		const before = meta.deviceRevisions.size === 0 ? await this.standing(meta.dbId).catch(() => null) : null;
		await this.standOn(meta.dbId, { revision: meta.revision, own: meta.deviceRevisions.get(this.deps.deviceId) ?? before?.own ?? null }, true);
		try {
			// The version may never have been here before, and the next check needs its content.
			const text = await this.deps.file.read();
			if (text !== null && revisionOf(text) === meta.revision) await this.requireBackups().ensureBase(text);
		} catch {
			// The next save writes a base.
		}
	}

	/** The path of the conflict copy that waits for a choice and holds exactly this state, when there is a sound one. */
	private async conflictCopyOf(revision: string): Promise<string | null> {
		const backups = this.requireBackups();
		for (const { path, revision: held } of await backups.listConflicts()) {
			const text = held === revision ? await backups.read(path) : null;
			const loaded = text === null ? null : this.load(text);
			if (loaded?.kind === "ok" && loaded.data.meta.revision === revision) return path;
		}
		return null;
	}

	/** Whether `incoming` has every edit of the open version. */
	private async holdsEditsOf(open: DbData, incoming: DbData): Promise<boolean> {
		const { dbId, revision, history, deviceRevisions } = open.meta;
		// A version loaded without a notice holds what this device stands on, also when its header does not name this device.
		const own = deviceRevisions.get(this.deps.deviceId) ?? (await this.standing(dbId))?.own ?? null;
		return !leavesOutEdits(incoming.meta, { revision, own }, history) || hasSameRecords(open, incoming);
	}

	/**
	 * Checks a file about to be used for the state this device stands on, and keeps a copy of that one when the file
	 * leaves it out. What a copy already told of has (`copied`) is not looked for. Returns the event to emit, after which
	 * the caller goes on from the file (goOnFrom), so it is told once.
	 */
	private async checkLostRevision(incoming: DbData, copied: DbMeta | null = null): Promise<StoreEvent | null> {
		const { meta } = incoming;
		const state = await this.standing(meta.dbId);
		if (state === null || (copied !== null && holdsRevision(copied, state.revision))) return null;
		const { revision, own } = state;
		if (holdsRevision(meta, revision)) return null;
		const content = (await this.recoverRevision(revision)) ?? (own === null || own === revision ? null : await this.recoverRevision(own));
		const loaded = content === null ? null : this.load(content);
		const ours = loaded?.kind === "ok" ? loaded.data : null;
		const lineage = ours === null ? [] : [...ours.meta.history, ours.meta.revision];
		// Its own history: a later state that holds it also lists what came after it.
		const before = lineage.slice(0, Math.max(0, lineage.indexOf(revision)));
		if (!leavesOutEdits(meta, state, before) || (ours !== null && hasSameRecords(ours, incoming))) return null;
		return { type: "lost-revision", revision, path: content === null ? null : await this.keepLost(revision, content) };
	}

	/** Keeps a state that a version leaves out as a conflict copy and returns its path. When the app was killed before that was told, the copy is there already. */
	private async keepLost(revision: string, content: string): Promise<string> {
		const held = readHeader(content)?.revision;
		return (held === undefined ? null : await this.conflictCopyOf(held)) ?? this.requireBackups().writeConflict(content, revision);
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
		const retries = this.retryHandle !== null;
		this.clearTimers();
		// A retry with nothing to save is for a version in the file that could not be taken in. A save finds it by itself.
		return this.enqueue(() => (retries && !this.isDirty ? this.handleExternalNow() : this.saveNow()));
	}

	/**
	 * The last save before the app quits: like close(), edits that cannot be
	 * written are kept as a conflict copy, since no retry may run. The store stays
	 * open (a quit can be cancelled). Never rejects.
	 */
	flushBeforeQuit(): Promise<void> {
		this.clearTimers();
		return this.enqueue(() => this.saveOrKeepPending());
	}

	/** The header of the next write of what is in memory, on top of `prev`. */
	private nextMeta(prev: DbMeta): DbMeta {
		const revision = newRevision(this.deps.ids);
		return {
			...prev,
			revision,
			baseRevision: prev.revision,
			history: [...prev.history, prev.revision].slice(-HISTORY_LIMIT),
			deviceRevisions: withDeviceRevision(prev.deviceRevisions, this.deps.deviceId, revision),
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
			return backups.appendJournal({ rev: meta.revision, base, at: meta.writtenAt, ops: edits });
		};
		const done = (step: Promise<unknown>) => step.then(() => true, () => false);
		// This device's own copy first: the entry relies on it when nothing before it leads there, and no other device can
		// remove it.
		const based = !snapshotFirst || (await done(backups.writeBase("reload", content).then((path) => this.replaceUnsaved("base", path))));
		// The ops of a full write are not all it changed, so it is logged without them, and only once its copy is there.
		const logged = full ? based && (await done(log(null, []))) : await done(log(prev.revision, ops));
		const shareCopy = async (): Promise<void> => {
			await this.replaceUnsaved("snapshot", await backups.writeSnapshot(snapshotKind, content));
			if (snapshotKind === "hourly") this.lastSnapshotAt = this.deps.clock.now().getTime();
		};
		const journalOk = based && logged && (!snapshotFirst || (await done(shareCopy())));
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
		const { upgrade } = this;
		this.upgrade = null;
		if (upgrade !== null) this.emit({ type: "migrated", ...upgrade, to: meta.schemaVersion });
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
		try {
			await this.applyExternal(text);
			return true;
		} catch (err) {
			// It was taken in, and what failed came after that, for example a view that was told.
			if (this.disk !== disk) throw err;
			// The version can be of another database.
			this.backups = backups;
			this.backupsDbId = backupsDbId;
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
		const keepsOurs = placeholder || shownOnly || (sameDb && !this.isDirty && (await this.holdsEditsOf(this.current, incoming)));
		// A command can have come in meanwhile, so what is pending is looked at last.
		const replacesOurs = this.unsavedCopy !== null || !keepsOurs || !(placeholder || (sameDb && !this.isDirty));
		const conflicts: ConflictCopy[] = [];
		// Edits kept when the file turned unreadable are already in their copy (and
		// a newer-schema memory is not ours to copy).
		let copy: ConflictCopy | null = null;
		if (this.unsavedCopy !== null) conflicts.push(this.unsavedCopy);
		else if (replacesOurs) copy = await this.writeConflictCopy();
		this.attachBackups(incoming.meta.dbId);
		// The copy is of the state that was open. What this device stands on is another one when that state was only shown,
		// and when this is another database, which it saved in earlier.
		const copied = conflicts.length === 0 && copy === null ? null : (this.unsavedCopy?.meta ?? ours);
		const lost = this.readOnly === null && sameDb ? null : await this.checkLostRevision(incoming, copied);
		// No await from here to the replacement, so no command can slip in between and be lost.
		while (copy !== null && copy.commits !== this.commits) copy = await this.writeConflictCopy(copy.backups);
		if (copy !== null) conflicts.push(copy);
		this.clearTimers();
		this.pendingOps = [];
		this.needsFullWrite = isRewritten(result);
		this.original = this.needsFullWrite ? { result, text } : null;
		this.upgrade = upgradeOf(result);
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
		for (const { path } of conflicts) this.emit({ type: "conflict", path });
		if (lost !== null) this.emit(lost);
		this.reportRepairs(result.issues);
		try {
			this.emit({ type: "loaded", cause: "external" });
		} finally {
			// Ours is in a copy the user knows of, so this device goes on from the loaded version: the next open does not
			// report ours as lost.
			if (conflicts.length > 0 || lost !== null) await this.goOnFrom(incoming.meta);
			if (this.needsFullWrite) await this.saveNow();
		}
	}

	/**
	 * Saves the in-memory version (with pending edits) as a conflict copy, in the place of the one there is of it
	 * (`keptPending`). A copy that holds edits is never written over, since it can be all there is of them: the new one
	 * is there under a name of its own before the older one goes. A command committed while the copy is written is added.
	 * One can still come in before the caller goes on, so a caller that is about to drop this version looks at `commits`
	 * once more.
	 */
	private async writeConflictCopy(backups = this.requireBackups()): Promise<ConflictCopy> {
		for (;;) {
			const { commits, data, keptPending: older } = this;
			// One that holds every commit stays as it is, unless it was dismissed meanwhile.
			if (older?.commits === commits && (await backups.read(older.path).catch(() => null)) !== null) return older;
			// The name carries the revision, and with edits that is a new one each time. Its history names a write that failed,
			// whose edits it has too.
			const meta = this.isDirty ? { ...this.nextMeta(this.attempt ?? data.meta), baseRevision: data.meta.revision } : data.meta;
			const path = await backups.writeConflict(serializeDb({ ...data, meta }), meta.revision);
			const written = { path, backups, commits, meta };
			this.keptPending = written;
			// The edits are safe, so an older copy that cannot be removed is no error.
			if (older !== null && older.path !== path) await backups.removeCopy(older.path).catch(() => undefined);
			if (this.commits === commits) return written;
		}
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
			this.replaceData({ ...withForgottenCalendarLinks(collections, this.data.calendarLinks), meta: this.data.meta });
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
			// Told before the save: the file is this device's own from then on, and the next open looks for nothing before it.
			const lost = await this.checkLostRevision(shown);
			if (lost !== null) this.emit(lost);
			this.current = withForgottenCalendarLinks(this.data);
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
		this.reportRepairs([...loaded.issues, ...loaded.leftOut]);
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

	/** Moves a handled conflict copy to resolved. */
	resolveConflict(conflictPath: string): Promise<void> {
		return this.enqueue(() => this.requireBackups().resolveConflict(conflictPath));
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

	/** Says where pending edits were kept, so the next open need not look for them. */
	private async tellPendingKept(copy: ConflictCopy): Promise<void> {
		this.emit({ type: "pending-saved-as-conflict", path: copy.path });
		// A newer-schema file of another database can be shown by then, which has no place in the journal of this one.
		if (this.data.meta.dbId === this.backupsDbId) await this.goOnFrom(this.data.meta);
	}
}
