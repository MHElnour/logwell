import { categoryNameKey } from "../../src/domain/tasks";
import type { DateSpec, ID, Section, Tag, Task } from "../../src/domain/types";
import { BackupStore, dbBackupRoot } from "../../src/persistence/backups";
import { CpbaseStore, type StoreDeps, type StoreEvent, loadText } from "../../src/persistence/CpbaseStore";
import type { DbFile } from "../../src/persistence/gateway";
import { MemoryFileGateway, bindFile } from "./memoryGateway";
import type { JournalOp } from "../../src/persistence/journal";
import type { Migration } from "../../src/persistence/migrations";
import { type DbData, HISTORY_LIMIT, createEmptyDb } from "../../src/persistence/schema";
import { serializeDb } from "../../src/persistence/serializer";
import type { LoadCalendar } from "../../src/persistence/seriesNotes";
import { FakeClock, ManualScheduler, MemoryLocalState, sequentialIds, drainPromises } from "../helpers";

export const DB_PATH = "Checkpoint.cpbase";
export const BACKUP_ROOT = "plugin/backups";
/** The files only the harness's device ("d-test") writes, for the database "db-1". */
export const OWN_FILES = `${BACKUP_ROOT}/db-1/devices/d-test.`;
export const JOURNAL_PATH = `${OWN_FILES}journal.ndjson`;
/** The one journal of versions up to 0.6.0. */
export const OLD_JOURNAL_PATH = `${BACKUP_ROOT}/db-1/journal.ndjson`;

export function makeTask(id: string, patch: Partial<Task> = {}): Task {
	return {
		id,
		title: `Task ${id}`,
		descriptionNote: null,
		categoryId: "inbox",
		tagKeys: [],
		parentId: null,
		sectionId: null,
		scheduled: null,
		deadline: null,
		plannedDurationMin: null,
		urgent: false,
		important: false,
		priority: 0,
		status: "open",
		completedAt: null,
		recurrence: null,
		sortKey: "V",
		createdAt: "2026-10-01T09:00:00.000Z",
		modifiedAt: "2026-10-01T09:00:00.000Z",
		...patch,
	};
}

/** A tag record; the display name is the key unless `patch` names one. */
export function makeTag(key: string, patch: Partial<Tag> = {}): Tag {
	return { key, displayName: key, color: null, createdAt: "2026-10-01T09:00:00.000Z", modifiedAt: "2026-10-01T09:00:00.000Z", ...patch };
}

/** A section of the list `categoryId`, named after its id unless `patch` names it; its name key matches its name. */
export function makeSection(id: ID, categoryId: ID, patch: Partial<Section> = {}): Section {
	const name = patch.name ?? id;
	return { id, categoryId, name, nameKey: categoryNameKey(name), sortKey: "V", createdAt: "2026-10-01T09:00:00.000Z", modifiedAt: "2026-10-01T09:00:00.000Z", ...patch };
}

export function emptyDbText(dbId = "db-1", revision = "r-000000000000"): string {
	return serializeDb(
		createEmptyDb({ dbId, revision, deviceId: "d-other", now: "2026-10-01T08:00:00.000Z" }),
	);
}

/** The display zone and week start of the tests. */
export const CALENDAR: LoadCalendar = { zone: "Europe/Berlin", weekStart: "MO" };

/** Loads a database text at `now`, or throws; with the issues the load repaired and the version it came from. */
export function loadWithIssues(text: string, now = "2026-10-01T10:00:00.000Z", calendar = CALENDAR): { data: DbData; issues: string[]; migratedFrom: number | null } {
	const r = loadText(text, now, calendar);
	if (r.kind !== "ok") throw new Error(`load failed: ${JSON.stringify(r)}`);
	return { data: r.data, issues: r.issues, migratedFrom: r.migratedFrom };
}

/** A text without day notes as schema 6, which cannot hold them, writes it. */
export function asSchema6(text: string): string {
	const older = text.replace(/"schemaVersion":\d+/u, '"schemaVersion":6').replace('"occurrenceOverrides":[],\n', "");
	if (older.includes('"occurrenceOverrides"')) throw new Error("schema 6 has no notes of days");
	return older;
}

export function load(text: string): DbData {
	return loadWithIssues(text).data;
}

/** A date without a time, and a time in a zone (Europe/Berlin by default), as a task stores them. `timed` takes the whole local time. */
export const day = (date: string): DateSpec => ({ kind: "date", date });
export const timed = (local: string, tz = "Europe/Berlin"): DateSpec => ({ kind: "datetime", local, tz });
export const at = (date: string, time: string, tz = "Europe/Berlin"): DateSpec => timed(`${date}T${time}`, tz);

/** Another device's write that descends from `base` (history capped like the store does). */
export function descendant(base: string, change: (d: DbData) => DbData, revision: string): string {
	const data = change(load(base));
	return serializeDb({
		...data,
		meta: {
			...data.meta,
			revision,
			baseRevision: data.meta.revision,
			history: [...data.meta.history, data.meta.revision].slice(-HISTORY_LIMIT),
			writtenBy: "d-other",
		},
	});
}

/** `count` further saves on another device, each a descendant of the previous one. */
export function descendants(base: string, count: number, prefix: string): string {
	let text = base;
	for (let i = 1; i <= count; i++) text = descendant(text, (d) => d, `r-${prefix}${String(i).padStart(4, "0")}`);
	return text;
}

export function withTask(data: DbData, task: Task): { next: DbData; ops: JournalOp[] } {
	const tasks = new Map(data.tasks);
	tasks.set(task.id, task);
	return { next: { ...data, tasks }, ops: [{ c: "tasks", id: task.id, v: task }] };
}

export interface Harness {
	fs: MemoryFileGateway;
	dbPath: string;
	clock: FakeClock;
	scheduler: ManualScheduler;
	local: MemoryLocalState;
	events: StoreEvent[];
	store: CpbaseStore;
	newStore(): CpbaseStore;
	dbText(): string;
	addTask(task: Task, store?: CpbaseStore): void;
	saveNow(store?: CpbaseStore): Promise<void>;
	/**
	 * Another device with the database text this one has now, and its own clock and local storage. `shares` says which
	 * files are the same ones: none, the backup folder, or also the database file (the same computer with its local
	 * storage cleared).
	 */
	device(id: string, shares: "nothing" | "backups" | "everything"): Harness;
}

/**
 * Runs `before` ahead of the next `times` writes to a path `match` accepts (every one by default); a throw from it
 * fails that write. `hits` counts the runs; `restore` puts the plain write back.
 */
export function interceptWrite(h: Harness, match: (path: string) => boolean, before: (path: string) => void, times = Infinity): { readonly hits: number; restore(): void } {
	const write = h.fs.write.bind(h.fs);
	let hits = 0;
	h.fs.write = async (path, data) => {
		if (hits < times && match(path)) {
			hits++;
			before(path);
		}
		await write(path, data);
	};
	return {
		get hits() {
			return hits;
		},
		restore() {
			h.fs.write = write;
		},
	};
}

/** The next write of the database file lands whole, but reports an error; the read after it fails too, so nothing tells that it landed. */
export function landUnseen(h: Harness): void {
	h.fs.failNextWrite((p) => p === h.dbPath, 1_000_000);
	const read = h.fs.read.bind(h.fs);
	interceptWrite(h, (p) => p === h.dbPath, () => {
		h.fs.read = async (p) => {
			if (p !== h.dbPath) return read(p);
			h.fs.read = read;
			throw new Error("The file is busy.");
		};
	}, 1);
}

export function harness(
	initial: string | null = emptyDbText(),
	migrations?: Migration[],
	wrapFile: (file: DbFile) => DbFile = (file) => file,
): Harness {
	const fs = new MemoryFileGateway();
	if (initial !== null) fs.files.set(DB_PATH, initial);
	return deviceHarness(fs, DB_PATH, "d-test", "", migrations, wrapFile);
}

function deviceHarness(fs: MemoryFileGateway, dbPath: string, deviceId: string, idPrefix: string, migrations: Migration[] | undefined, wrapFile: (file: DbFile) => DbFile): Harness {
	const clock = new FakeClock();
	const scheduler = new ManualScheduler();
	const local = new MemoryLocalState();
	const events: StoreEvent[] = [];
	const ids = sequentialIds(idPrefix);
	const deps = (): StoreDeps => ({
		file: wrapFile(bindFile(fs, () => dbPath)),
		backupsFor: (dbId) => new BackupStore(fs, dbBackupRoot(BACKUP_ROOT, dbId), clock, deviceId),
		clock,
		ids,
		deviceId,
		local,
		scheduler,
		calendar: () => CALENDAR,
		onEvent: (e) => events.push(e),
		...(migrations === undefined ? {} : { migrations }),
	});
	const h: Harness = {
		fs,
		dbPath,
		clock,
		scheduler,
		local,
		events,
		store: new CpbaseStore(deps()),
		newStore: () => new CpbaseStore(deps()),
		dbText: () => fs.files.get(dbPath) ?? "",
		addTask(task, store = h.store) {
			const { next, ops } = withTask(store.data, task);
			store.commit(next, ops);
		},
		async saveNow(store = h.store) {
			await store.flush();
			await drainPromises();
		},
		device(id, shares) {
			const otherFs = shares === "nothing" ? new MemoryFileGateway() : fs;
			const otherPath = shares === "backups" ? `${id}/${dbPath}` : dbPath;
			if (shares !== "everything") otherFs.files.set(otherPath, h.dbText());
			const other = deviceHarness(otherFs, otherPath, id, id.slice(-1), migrations, wrapFile);
			other.clock.set(clock.now().toISOString());
			return other;
		},
	};
	return h;
}
