import { type Clock, nowInstant } from "../domain/ports";
import { fileNameOf, joinPath } from "../domain/notes";
import { compactIso, utcDateOf } from "../domain/time";
import type { FileGateway } from "./gateway";
import { chainThrough, isLogged, type JournalEntry, journalLine, lastStanding, parseJournal } from "./journal";
import { CURRENT_SCHEMA_VERSION, DB_EXTENSION, isSafeId } from "./schema";
import { type HeaderInfo, parseDbText, readHeader, revisionOf } from "./serializer";

// Snapshot + journal backups and conflict copies in the plugin folder, never
// inside the vault proper. A sync tool can carry this folder too, so other
// devices may add and remove files here at any time.
//
// <root>/snapshots/hourly-<stamp><meta>.cpbase     session start, then hourly
// <root>/snapshots/reload-<stamp><meta>.cpbase     first save after an external reload
// <root>/snapshots/<reason>-<stamp><meta>.cpbase   pre-migration, pre-repair, pre-import, pre-restore, pre-sync
// <root>/snapshots/daily-<stamp><meta>.cpbase      one per (UTC) day
// <root>/devices/<deviceId>.journal.ndjson          mutations since that device's newest base
// <root>/devices/<deviceId>.<hourly|reload>-<stamp><meta>.cpbase   that device's bases: full copies its journal goes on from (BaseKind)
// <root>/devices/<deviceId>.journal.trimmed         that journal while it is shortened: there only until it is written over
// <root>/journal.ndjson                           the one journal of versions up to 0.6.0: read, never written
// <root>/conflicts/<stamp>-<label><meta>.cpbase    forked, damaged or lost versions waiting for a choice
// <root>/conflicts/resolved/<handled>-<name>       handled copies: the time of the choice, then the name above
//
// The snapshots are one history that all devices share. What a device needs to
// recover its own edits is under devices/: only the device a name starts with
// ever writes or removes the file. The files of an id no longer in use stay, and
// recovery reads them.
//
// Three groups have a limit: the daily snapshots (newest 7), all other snapshots
// together (newest 10) and the handled conflict copies (the 10 handled last). A
// conflict copy waiting for a choice is never removed by a limit. A device keeps
// its newest 2 bases, and never removes the one its journal goes on from.
//
// <meta> is "~<writtenAt>~<revision>" from the content's header, so listing
// needs no file reads. writtenAt is compacted like <stamp>. A name
// without <meta> (older files, or a header value that cannot go in a file
// name) is listed by reading its header.
//
// <stamp> is this device's clock at write time. Snapshots are ordered by it,
// never by the header's writtenAt, which may come from another device's clock.
// Older daily names carry only <YYYY-MM-DD>.
//
// A stamp later than the current time means the clock was corrected backwards
// after the snapshot was written. Such a snapshot ranks below every other
// one, in listings and recovery, so it cannot stay "newest" for as long as the
// wrong date lasts. The limits count such copies apart from the others.
//
// Header values come from a synced file, so none reaches a path unchecked:
// the dbId folder must be a safe id, labels are sanitized, and reads, moves and
// removals stay inside the root.

/** `pre-sync`: before the first sync of a list linked to TickTick. */
export type SnapshotKind = "hourly" | "daily" | "reload" | "pre-migration" | "pre-repair" | "pre-import" | "pre-restore" | "pre-sync";

const SNAPSHOT_KINDS: readonly SnapshotKind[] = ["hourly", "daily", "reload", "pre-migration", "pre-repair", "pre-import", "pre-restore", "pre-sync"];
/** Every kind but daily shares this limit. */
export const SNAPSHOT_KEEP = 10;
export const DAILY_KEEP = 7;
/** Full copies each device keeps for itself. */
export const DEVICE_KEEP = 2;
/** Entries that stay in the journal without their edits. Local storage can be this many saves behind. */
const JOURNAL_KEEP = 200;
/** Conflict copies in `resolved/`. */
const RESOLVED_KEEP = 10;
export const SNAPSHOT_INTERVAL_MS = 60 * 60 * 1000;

/** The label a conflict copy of a file with Git merge markers is written under. */
export const MERGE_COPY_LABEL = "merge-markers";

/** The label a conflict copy is written under when it is of a schema this version of Logwell cannot read. */
export const newerCopyLabel = (schemaVersion: number): string => `schema-${schemaVersion}`;
const NEWER_COPY_RE = /-schema-(\d+)$/;

export interface BackupInfo {
	path: string;
	/** `merge-copy`: a copy of a file that Git left with merge markers. `newer-copy`: one that only a newer version of Logwell can read. */
	kind: SnapshotKind | "conflict" | "merge-copy" | "newer-copy";
	/** From the file header; empty when the header is unreadable. */
	revision: string;
	writtenAt: string;
	/** Sortable creation stamp from the file name. */
	stamp: string;
}

/** Full copies, newest first, and the journal entries that may continue them. */
export interface RecoverySource {
	copies: BackupInfo[];
	journal: JournalEntry[];
}

/** What ordering and the limits need to know of a copy; all of it is in the file name. */
type BackupCopy = Pick<BackupInfo, "path" | "kind" | "stamp">;

/** An ISO instant with milliseconds as it is written in file names. */
function fileStamp(iso: string): string {
	return compactIso(iso).replace(".", "");
}

/** The backup folder of a database. Throws for a dbId that is not a safe folder name. */
export function dbBackupRoot(parent: string, dbId: string): string {
	if (!isSafeId(dbId)) throw new Error("The database id is not valid, so its backup folder cannot be used.");
	return joinPath(parent, dbId);
}

/** A file-name-safe label (for a revision from local state or from a file). */
function safeLabel(label: string): string {
	return label.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "copy";
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A stamp that sorts by local write time. An older day-only daily stamp sorts as the start of its day. */
function sortStamp(stamp: string): string {
	const day = DAY_RE.exec(stamp);
	return day === null ? stamp : `${day[1]}${day[2]}${day[3]}`;
}

/** The UTC day ("YYYY-MM-DD") of a stamp. */
function dayOf(stamp: string): string {
	return DAY_RE.test(stamp) ? stamp : `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
}

/** Of snapshots written in the same instant, one holding the state before a change ranks as older. */
function kindRank(kind: BackupInfo["kind"]): number {
	return kind.startsWith("pre-") ? 0 : 1;
}

const EXT = `.${DB_EXTENSION}`;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})Z$/;
const COMPACT_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/;
const SAFE_REVISION_RE = /^[A-Za-z0-9_-]{0,64}$/;

/** "~<writtenAt>~<revision>" for the content's header, or "" when a value cannot go in a file name. */
function metaSuffix(content: string): string {
	const header = readHeader(content);
	const writtenAt = header?.writtenAt ?? "";
	const revision = header?.revision ?? "";
	if (writtenAt !== "" && !ISO_RE.test(writtenAt)) return "";
	if (!SAFE_REVISION_RE.test(revision)) return "";
	return `~${fileStamp(writtenAt)}~${revision}`;
}

/** Splits a backup file name into its base and the header values encoded in it (null: not encoded). */
function splitName(path: string): { base: string; meta: { revision: string; writtenAt: string } | null } | null {
	const name = fileNameOf(path);
	if (!name.endsWith(EXT)) return null;
	const [base = "", compact, revision, ...extra] = name.slice(0, -EXT.length).split("~");
	if (compact === undefined || revision === undefined || extra.length > 0) return { base, meta: null };
	const m = COMPACT_RE.exec(compact);
	if (compact !== "" && m === null) return { base, meta: null };
	const writtenAt = m === null ? "" : `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z`;
	return { base, meta: { revision, writtenAt } };
}

/** The kinds of a base: `hourly` of what the database file holds, `reload` of a save that is still to be written there. */
export type BaseKind = "hourly" | "reload";

const JOURNAL_NAME = "journal.ndjson";

/** The stamp a conflict copy's name starts with: when it was written, or, in `resolved/`, when it was handled. */
function conflictStamp(path: string): string {
	return fileNameOf(path).split("-")[0] ?? "";
}

/** The kind and stamp in a snapshot's name, or in a device's copy after "<deviceId>." (no other part holds a "."). */
function parseSnapshotName(path: string): { kind: SnapshotKind; stamp: string } | null {
	const split = splitName(path);
	if (split === null) return null;
	const name = split.base.slice(split.base.indexOf(".") + 1);
	for (const kind of SNAPSHOT_KINDS) {
		if (name.startsWith(`${kind}-`)) return { kind, stamp: name.slice(kind.length + 1) };
	}
	return null;
}

export class BackupStore {
	constructor(
		private readonly fs: FileGateway,
		readonly root: string,
		private readonly clock: Clock,
		private readonly deviceId: string,
	) {
		if (!isSafeId(deviceId)) throw new Error("The id of this device is not valid, so it cannot name its backup files.");
	}

	get snapshotDir(): string {
		return joinPath(this.root, "snapshots");
	}

	get conflictDir(): string {
		return joinPath(this.root, "conflicts");
	}

	get deviceDir(): string {
		return joinPath(this.root, "devices");
	}

	/** The path of a file only this device writes and removes. An id holds no ".", so no other id's name starts like it. */
	private ownPath(name: string): string {
		return joinPath(this.deviceDir, `${this.deviceId}.${name}`);
	}

	get journalPath(): string {
		return this.ownPath(JOURNAL_NAME);
	}

	private async writeCopy(dir: string, path: string, content: string): Promise<string> {
		await this.fs.mkdir(this.root);
		await this.fs.mkdir(dir);
		try {
			await this.fs.write(path, content);
		} catch (err) {
			// A write that failed halfway leaves a broken file, which would be listed and count against the limit.
			await this.fs.remove(path).catch(() => undefined);
			throw err;
		}
		return path;
	}

	private copyName(kind: SnapshotKind, content: string): string {
		return `${kind}-${fileStamp(nowInstant(this.clock))}${metaSuffix(content)}${EXT}`;
	}

	async writeSnapshot(kind: SnapshotKind, content: string): Promise<string> {
		const path = await this.writeCopy(this.snapshotDir, joinPath(this.snapshotDir, this.copyName(kind, content)), content);
		if (kind === "daily") this.dailyDate = dayOf(parseSnapshotName(path)?.stamp ?? "");
		return path;
	}

	/** True when the shared history holds this revision as a full copy, whichever device wrote it. */
	async hasSnapshotOf(revision: string): Promise<boolean> {
		return (await this.listSnapshots()).some((s) => s.revision === revision && (s.kind === "hourly" || s.kind === "reload"));
	}

	/** This device's newest base, once this store wrote it or compared it with the content it should hold. */
	private base: { path: string; revision: string | null } | null = null;
	/** A base was written since the last clean-up, so the folder may hold too many. */
	private basesToTrim = false;

	/** Writes a full copy that only this device touches, for its journal to go on from. */
	async writeBase(kind: BaseKind, content: string): Promise<string> {
		const path = await this.writeCopy(this.deviceDir, this.ownPath(this.copyName(kind, content)), content);
		this.base = { path, revision: revisionOf(content) };
		this.basesToTrim = true;
		return path;
	}

	/**
	 * Makes sure this device has a base with this content. `asNewest`: as its newest one, which says where the device
	 * stands when the journal is gone (unloggedBase).
	 */
	async ensureBase(content: string, asNewest = false): Promise<void> {
		const revision = revisionOf(content);
		if (!asNewest && this.base !== null && this.base.revision === revision) return;
		const bases = await this.ownBases();
		for (const path of asNewest ? (await this.infoOf(bases)).slice(0, 1).map((b) => b.path) : bases) {
			// A crash can cut a copy short, and its name still looks complete.
			if (splitName(path)?.meta?.revision !== revision || (await this.fs.read(path)) !== content) continue;
			this.base = { path, revision };
			return;
		}
		await this.writeBase("hourly", content);
	}

	private async ownBases(): Promise<string[]> {
		return (await this.fs.list(this.deviceDir)).filter((p) => p.startsWith(this.ownPath("")) && parseSnapshotName(p) !== null);
	}

	/**
	 * The header of this device's newest base, when its journal can lack the save that made it: it could not take the
	 * entry, a crash emptied it, or it is gone (`savedHere`: this device is known to have saved here). The names tell
	 * whether to read one, so on most opens none is: an hourly base can also be of a version of another device, which no
	 * entry names.
	 */
	async unloggedBase(entries: readonly JournalEntry[], savedHere: boolean): Promise<HeaderInfo | null> {
		if (entries.length > 0) {
			const [newest] = await this.infoOf(await this.ownBases());
			if (newest?.kind !== "reload" || isLogged(entries, newest.revision)) return null;
		} else if (!savedHere && !(await this.fs.exists(this.journalPath))) return null;
		return this.newestBase();
	}

	/** The header of this device's newest base that a crash did not cut short. */
	private async newestBase(): Promise<HeaderInfo | null> {
		for (const { path } of await this.infoOf(await this.ownBases())) {
			const text = await this.fs.read(path);
			const header = text === null || !parseDbText(text).ok ? null : readHeader(text);
			if (header !== null) return header;
		}
		return null;
	}

	/**
	 * Removes this device's older bases. Call it only when the newest one holds what is in the database file: until
	 * then an older one can be all there is. The newest is known by its path, so a copy from a clock that was ahead
	 * needs no place of its own here. A clean-up that fails is no error; the next one tries again.
	 */
	async pruneBases(): Promise<void> {
		if (!this.basesToTrim) return;
		try {
			const older: BackupCopy[] = [];
			for (const path of await this.ownBases()) {
				const parsed = parseSnapshotName(path);
				if (parsed !== null && path !== this.base?.path) older.push({ path, ...parsed });
			}
			for (const c of older.sort(this.newestFirst).slice(DEVICE_KEEP - 1)) await this.fs.remove(c.path);
			this.basesToTrim = false;
		} catch {
			// See above.
		}
	}

	/** The date of a daily snapshot known to exist, so most saves need no folder listing. */
	private dailyDate: string | null = null;

	async hasDailySnapshot(date: Date): Promise<boolean> {
		const day = utcDateOf(date) ?? "";
		if (this.dailyDate === day) return true;
		const found = (await this.fs.list(this.snapshotDir)).some((p) => {
			const parsed = parseSnapshotName(p);
			return parsed?.kind === "daily" && dayOf(parsed.stamp) === day;
		});
		if (found) this.dailyDate = day;
		return found;
	}

	/** The header values of a backup file: from its name, or from its header for older names. */
	private async headerOf(path: string): Promise<{ revision: string; writtenAt: string }> {
		const encoded = splitName(path)?.meta;
		if (encoded != null) return encoded;
		const text = await this.fs.read(path);
		const header = text === null ? null : readHeader(text);
		return { revision: header?.revision ?? "", writtenAt: header?.writtenAt ?? "" };
	}

	/** True when the stamp lies after the current time: the clock went back since it was written. */
	isFutureStamp(stamp: string): boolean {
		return sortStamp(stamp) > fileStamp(nowInstant(this.clock));
	}

	/**
	 * Newest first by this device's write time; "before" states last on a
	 * tie; stamps from the future after everything else.
	 */
	private readonly newestFirst = (a: BackupCopy, b: BackupCopy): number => {
		const fa = this.isFutureStamp(a.stamp);
		if (fa !== this.isFutureStamp(b.stamp)) return fa ? 1 : -1;
		const sa = sortStamp(a.stamp);
		const sb = sortStamp(b.stamp);
		if (sa !== sb) return sa < sb ? 1 : -1;
		return kindRank(b.kind) - kindRank(a.kind);
	};

	/** The shared history. */
	async listSnapshots(): Promise<BackupInfo[]> {
		return this.infoOf(await this.fs.list(this.snapshotDir));
	}

	private async infoOf(paths: readonly string[]): Promise<BackupInfo[]> {
		const result: BackupInfo[] = [];
		for (const path of paths) {
			const parsed = parseSnapshotName(path);
			if (parsed === null) continue;
			result.push({ path, kind: parsed.kind, ...(await this.headerOf(path)), stamp: parsed.stamp });
		}
		return result.sort(this.newestFirst);
	}

	/** Everything in the backup folder: the history, the files of every device id and the journal of older versions. */
	async allSources(): Promise<RecoverySource> {
		const files = await this.fs.list(this.deviceDir);
		const journals: JournalEntry[][] = [];
		for (const path of [joinPath(this.root, JOURNAL_NAME), ...files.filter((p) => p.endsWith(".ndjson") && p !== this.journalPath)]) {
			journals.push(await this.readEntries(path));
		}
		// Of entries that go on from the same revision the last one counts: this device's own, then the one written last.
		const lastAt = (entries: JournalEntry[]): string => String(entries.at(-1)?.at ?? "");
		journals.sort((a, b) => (lastAt(a) < lastAt(b) ? -1 : 1));
		return {
			copies: await this.infoOf([...(await this.fs.list(this.snapshotDir)), ...files]),
			journal: [...journals.flat(), ...(await this.readJournal())],
		};
	}

	/**
	 * The copies of a source with the entries that go on from each (through `target` when they lead to it), the one
	 * whose entries end last first.
	 */
	newestContentFirst({ copies, journal }: RecoverySource, target: string | null): (BackupInfo & { chain: JournalEntry[] })[] {
		const withChain = copies.map((c) => {
			const chain = chainThrough(journal, c.revision, target);
			const at = chain.at(-1)?.at;
			return { ...c, chain, stamp: typeof at === "string" && ISO_RE.test(at) ? fileStamp(at) : c.stamp };
		});
		return withChain.sort(this.newestFirst);
	}

	/** Throws for a path outside this database's backup folder. */
	private assertInside(path: string): void {
		const segments = path.split("/");
		if (!path.startsWith(`${this.root}/`) || segments.includes("..") || segments.includes(".")) {
			throw new Error("The backup path is outside the backup folder.");
		}
	}

	async read(path: string): Promise<string | null> {
		this.assertInside(path);
		return this.fs.read(path);
	}

	/** True once this store knows the journal ends with a line break, so an append starts a line of its own. */
	private journalEndsLine = false;

	/** What trimJournal leaves of the journal. It is whole before the journal is written over, which a crash can cut short. */
	private get trimmedPath(): string {
		return this.ownPath("journal.trimmed");
	}
	/** False while a trim may be unfinished: this session's own, or one that the app was closed in. */
	private trimEnded = false;

	/**
	 * The text of a trim that stopped while the journal was written over, which left the start of it; null when none did.
	 * The file can also be an old one that could not be removed or that a sync tool brought back. An earlier version that
	 * stopped while it shortened a later journal leaves the start of that, so the newest base must not know a later save.
	 */
	private async unfinishedTrim(): Promise<string | null> {
		if (this.trimEnded) return null;
		const trimmed = await this.fs.read(this.trimmedPath);
		if (trimmed === null) {
			this.trimEnded = true;
			return null;
		}
		const journal = (await this.fs.read(this.journalPath)) ?? "";
		if (journal === trimmed || !trimmed.startsWith(journal)) return null;
		const last = (await this.newestBase())?.deviceRevisions.get(this.deviceId);
		return last === undefined || parseJournal(trimmed).some((e) => e.rev === last) ? trimmed : null;
	}

	/** The journal is whole. What is left of the trim says nothing any more, so one that cannot be removed is no error. */
	private async trimDone(): Promise<void> {
		this.trimEnded = true;
		await this.fs.remove(this.trimmedPath).catch(() => undefined);
	}

	/** Writes what a trim that stopped had still to write, so the journal can go on. */
	private async endTrim(): Promise<void> {
		const text = await this.unfinishedTrim();
		if (this.trimEnded) return;
		if (text !== null) await this.fs.write(this.journalPath, text);
		await this.trimDone();
	}

	/** Entries an append could not add. They go before the next one: a gap would hide what follows it. */
	private waiting: JournalEntry[] = [];
	/** This device's newest entry, waiting or not. */
	private newest: string | undefined;

	/** Says which entry of the journal is this device's newest, before it adds the first one of a session. */
	goOnAfter(revision: string | undefined): void {
		this.newest ??= revision;
	}

	/**
	 * Goes on after `revision` when that is what the journal ends with: the session this one replaced, after a reload of
	 * the plugin, can still have written its last save.
	 */
	async catchUp(revision: string): Promise<void> {
		if (revision === this.newest || this.waiting.length > 0) return;
		if (lastStanding(await this.readJournal(), revision)?.rev === revision) this.newest = revision;
	}

	/** Adds an entry to the journal. When that fails, the entry waits for the next append. */
	async appendJournal(added: JournalEntry): Promise<void> {
		const entry = { ...added, after: this.newest };
		this.newest = entry.rev;
		const last = this.waiting.at(-1);
		// The retry of a save that reached neither the journal nor the file holds its edits too and goes on from the same
		// version: however many tries a full disk refuses, the edits wait once.
		if (last !== undefined && last.ops.length > 0 && entry.base === last.rev && last.ops.every((op, i) => op === entry.ops[i])) {
			entry.base = last.base;
			last.ops = [];
		}
		this.waiting.push(entry);
		await this.appendWaiting();
	}

	/** Adds the entries that are not in the journal yet. */
	async appendWaiting(): Promise<void> {
		if (this.waiting.length === 0) return;
		await this.fs.mkdir(this.root);
		await this.fs.mkdir(this.deviceDir);
		await this.endTrim();
		let line = this.waiting.map(journalLine).join("");
		if (!this.journalEndsLine) {
			// A crash during an earlier append can leave a torn line without its end.
			const text = await this.fs.read(this.journalPath);
			if (text !== null && text !== "" && !text.endsWith("\n")) line = `\n${line}`;
		}
		this.journalEndsLine = false;
		await this.fs.append(this.journalPath, line);
		this.journalEndsLine = true;
		this.waiting = [];
	}

	/**
	 * Drops the edits from the journal, once they are in a base. The newest entries stay without them: the last one
	 * says where this device stands, and those before it that a revision in local storage is an old one. The last one
	 * keeps its edits, by which a version of another device can show that it has seen them (hasSeen). When that cannot
	 * be prepared, the journal stays as it is until the next time.
	 */
	async trimJournal(entries: readonly JournalEntry[]): Promise<void> {
		if (entries.length <= JOURNAL_KEEP && entries.every((e) => e.base === null)) return;
		const text = entries.slice(-JOURNAL_KEEP).map((e) => journalLine({ ...e, base: null, ops: e === entries.at(-1) ? e.ops : [] })).join("");
		this.trimEnded = false;
		try {
			await this.fs.write(this.trimmedPath, text);
		} catch {
			return;
		}
		await this.fs.write(this.journalPath, text);
		await this.trimDone();
	}

	/** This device's journal. */
	async readJournal(): Promise<JournalEntry[]> {
		return this.readEntries(this.journalPath, await this.unfinishedTrim());
	}

	private async readEntries(path: string, unfinished: string | null = null): Promise<JournalEntry[]> {
		const text = unfinished ?? (await this.fs.read(path));
		// The one journal of older versions says nothing about who wrote an entry.
		const id = path.startsWith(`${this.deviceDir}/`) ? (fileNameOf(path).split(".")[0] ?? "") : "";
		const by = isSafeId(id) ? id : undefined;
		return text === null ? [] : parseJournal(text).map((e) => ({ ...e, by }));
	}

	/** Writes a conflict copy. Its label is the revision it is kept for, or one that says what it is a copy of. */
	async writeConflict(content: string, label: string): Promise<string> {
		const name = `${fileStamp(nowInstant(this.clock))}-${safeLabel(label)}${metaSuffix(content)}${EXT}`;
		return this.writeCopy(this.conflictDir, joinPath(this.conflictDir, name), content);
	}

	/** Removes a snapshot or conflict copy that a newer copy of the same state replaced. */
	async removeCopy(path: string): Promise<void> {
		this.assertInside(path);
		await this.fs.remove(path);
	}

	async listConflicts(): Promise<BackupInfo[]> {
		const result: BackupInfo[] = [];
		for (const path of await this.fs.list(this.conflictDir)) {
			if (!path.endsWith(EXT)) continue;
			const stamp = conflictStamp(path);
			// The name is "<stamp>-<label>" before the header values (splitName's base).
			const base = splitName(path)?.base ?? "";
			const isNewer = Number(NEWER_COPY_RE.exec(base)?.[1] ?? 0) > CURRENT_SCHEMA_VERSION;
			const kind = base === `${stamp}-${MERGE_COPY_LABEL}` ? "merge-copy" : isNewer ? "newer-copy" : "conflict";
			result.push({ path, kind, ...(await this.headerOf(path)), stamp });
		}
		return result.sort(this.newestFirst);
	}

	/** Moves a handled conflict copy out of the open list, under the time it was handled, and trims the handled ones. */
	async resolveConflict(path: string): Promise<void> {
		this.assertInside(path);
		const text = await this.fs.read(path);
		if (text === null) return;
		const dir = joinPath(this.conflictDir, "resolved");
		await this.fs.mkdir(dir);
		const name = fileNameOf(path);
		const target = joinPath(dir, `${fileStamp(nowInstant(this.clock))}-${name}`);
		await this.fs.write(target, text);
		await this.fs.remove(path);
		try {
			const handled: BackupCopy[] = [];
			for (const p of await this.fs.list(dir)) {
				if (!p.endsWith(EXT)) continue;
				// Left by an earlier try that could not remove the waiting copy; it must not take the place of another one.
				const sameCopy = p !== target && p.endsWith(`-${name}`);
				if (sameCopy) await this.fs.remove(p);
				else handled.push({ path: p, kind: "conflict", stamp: conflictStamp(p) });
			}
			await this.trim(handled, RESOLVED_KEEP);
		} catch {
			// The copy is handled by now, so a clean-up that fails is no error. The next handled copy trims again.
		}
	}

	/** Applies the snapshot limits: daily snapshots have their own, every other kind shares one. */
	async prune(): Promise<void> {
		const daily: BackupCopy[] = [];
		const others: BackupCopy[] = [];
		for (const path of await this.fs.list(this.snapshotDir)) {
			const parsed = parseSnapshotName(path);
			if (parsed !== null) (parsed.kind === "daily" ? daily : others).push({ path, ...parsed });
		}
		await this.trim(daily, DAILY_KEEP);
		await this.trim(others, SNAPSHOT_KEEP);
	}

	/**
	 * Removes all but the newest `keep` copies. Copies stamped in the future are counted apart, so they never push
	 * out real ones. Of those the ones nearest to now are kept: a copy made just before the clock went back a little
	 * outlasts copies from a clock that was far ahead.
	 */
	private async trim(copies: readonly BackupCopy[], keep: number): Promise<void> {
		const sorted = [...copies].sort(this.newestFirst);
		const real = sorted.filter((c) => !this.isFutureStamp(c.stamp));
		const future = sorted.filter((c) => this.isFutureStamp(c.stamp));
		for (const c of [...real.slice(keep), ...future.slice(0, -keep)]) await this.fs.remove(c.path);
	}
}
