import { readFileSync } from "node:fs";
import { join } from "node:path";
import { categoryNameKey } from "../../src/domain/tasks";
import type { CalendarLink, DateSpec, ID, Section, Tag, Task } from "../../src/domain/types";
import { BackupStore, dbBackupRoot } from "../../src/persistence/backups";
import { CpbaseStore, type StoreDeps, type StoreEvent, loadText } from "../../src/persistence/CpbaseStore";
import type { DbFile } from "../../src/persistence/gateway";
import { MemoryFileGateway, bindFile } from "./memoryGateway";
import { type JournalOp, journalLine } from "../../src/persistence/journal";
import { type Migration, planMigration, runMigrations } from "../../src/persistence/migrations";
import { type DbData, HISTORY_LIMIT, createEmptyDb, recordId } from "../../src/persistence/schema";
import { parseDbText, serializeDb } from "../../src/persistence/serializer";
import { type LoadCalendar, type OccurrenceOverride, occurrenceRecordId, type OccurrenceRecord, OLD_FORMAT, type OldDbData, type OldTask } from "../../src/persistence/oldRepeats";
import { fillDueDates, moveSeriesNotes } from "../../src/persistence/seriesNotes";
import { validateDb } from "../../src/persistence/validate";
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
		repeat: null,
		sortKey: "V",
		createdAt: "2026-10-01T09:00:00.000Z",
		modifiedAt: "2026-10-01T09:00:00.000Z",
		...patch,
	};
}

/** A task of a file from before schema 9; it repeats only with a `recurrence` in `patch`. */
export function makeOldTask(id: string, patch: Partial<OldTask> = {}): OldTask {
	return { ...makeTask(id), recurrence: null, ...patch };
}

/** What an old file has besides its other records: tasks, the tasks of one entry of the Trash ("b1"), and the days of repeating ones. */
export interface OldRows {
	tasks?: readonly OldTask[];
	trashed?: readonly OldTask[];
	records?: readonly OccurrenceRecord[];
	overrides?: readonly OccurrenceOverride[];
}

/** `data` as a file from before schema 9 holds it, with these rows added. */
export function asOld(data: DbData, { tasks = [], trashed = [], records = [], overrides = [] }: OldRows = {}): OldDbData {
	const old = (task: Task): OldTask => ({ ...task, recurrence: null });
	const byDay = <T extends OccurrenceRecord | OccurrenceOverride>(rows: readonly T[]) => new Map(rows.map((r) => [occurrenceRecordId(r.taskId, r.occurrenceDate), r]));
	return {
		...data,
		tasks: new Map([...[...data.tasks.values()].map(old), ...tasks].map((t) => [t.id, t])),
		trash: new Map([...[...data.trash.values()].map((e) => ({ ...e, tasks: e.tasks.map(old) })), ...(trashed.length === 0 ? [] : [{ batchId: "b1", deletedAt: "2026-10-04T08:00:00.000Z", tasks: [...trashed] }])].map((e) => [e.batchId, e])),
		occurrenceRecords: byDay(records),
		occurrenceOverrides: byDay(overrides),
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

/** The link of a task to its calendar event. */
export function makeCalendarLink(taskId: ID, patch: Partial<CalendarLink> = {}): CalendarLink {
	return { taskId, calendar: "c-1", event: `${taskId}.ics`, etag: null, base: {}, modifiedAt: "2026-10-01T09:00:00.000Z", ...patch };
}

export function emptyDbText(dbId = "db-1", revision = "r-000000000000"): string {
	return serializeDb(
		createEmptyDb({ dbId, revision, deviceId: "d-other", now: "2026-10-01T08:00:00.000Z" }),
	);
}

/** The display zone and week start of the tests. */
export const CALENDAR: LoadCalendar = { zone: "Europe/Berlin", weekStart: "MO" };

/** Loads a database text at `now`, or throws; with the issues the load repaired and the version it came from. */
export function loadWithIssues(text: string, now = "2026-10-01T10:00:00.000Z"): { data: DbData; issues: string[]; migratedFrom: number | null; leftOut: string[] } {
	const r = loadText(text, now, CALENDAR);
	if (r.kind !== "ok") throw new Error(`load failed: ${JSON.stringify(r)}`);
	return { data: r.data, issues: r.issues, migratedFrom: r.migratedFrom, leftOut: r.leftOut };
}

/** A frozen database file as the version that ended at schema `version` wrote it (tests/fixtures). */
export function frozenText(version: number): string {
	return readFileSync(join(import.meta.dirname, "..", "fixtures", `schema-v${version}.cpbase`), "utf8");
}

/** `text` with another schema version in its header. */
export function atSchema(text: string, version: number): string {
	const out = text.replace(/"schemaVersion":\d+/u, `"schemaVersion":${version}`);
	if (!out.includes(`"schemaVersion":${version},`)) throw new Error("the text has no schema version");
	return out;
}

/** A text without calendar links as schema 8, which has no such collection, writes it. */
export function asSchema8(text: string): string {
	const older = atSchema(text, 8).replace(',\n"calendarLinks":[]\n}\n', "\n}\n");
	if (older.includes('"calendarLinks"')) throw new Error("schema 8 has no calendar links");
	return older;
}

/** The text of `data` in a file from before schema 9, which holds the single days of its repeating tasks. */
export function oldText(data: OldDbData, version = 8): string {
	if (version < 7 && data.occurrenceOverrides.size > 0) throw new Error(`schema ${version} has no notes or moves of days`);
	const collection = (name: "occurrenceRecords" | "occurrenceOverrides"): string => {
		// Default values were left out, and a note or a move had a time of change.
		const rows = [...data[name].values()].map((row) => `\n${JSON.stringify(name === "occurrenceRecords" ? row : { ...row, modifiedAt: "2026-10-01T08:00:00.000Z" }, (_key, v: unknown) => (v === null || v === false ? undefined : v))}`);
		return `"${name}":[${rows.join(",")}${rows.length === 0 ? "" : "\n"}],\n`;
	};
	const days = `${collection("occurrenceRecords")}${version < 7 ? "" : collection("occurrenceOverrides")}`;
	const written = ({ recurrence, ...task }: OldTask): Task => (recurrence === null ? task : { ...task, ...{ recurrence } });
	const tasks = new Map([...data.tasks].map(([id, t]) => [id, written(t)]));
	const trash = new Map([...data.trash].map(([id, e]) => [id, { ...e, tasks: e.tasks.map(written) }]));
	return atSchema(asSchema8(serializeDb({ ...data, tasks, trash })), version).replace('\n"habits":[', () => `\n${days}"habits":[`);
}

/** What an older file holds before its repeating tasks become normal ones, and what the read repaired. */
export function readOld(text: string, now = "2026-10-01T10:00:00.000Z", calendar = CALENDAR): { data: OldDbData; issues: string[]; migratedFrom: number } {
	const parsed = parseDbText(text);
	const plan = parsed.ok ? planMigration(parsed.raw.schemaVersion as number) : null;
	if (!parsed.ok || plan?.kind !== "migrate") throw new Error("not a file of an older schema");
	const { data, issues } = validateDb(runMigrations(parsed.raw, plan.steps), now, OLD_FORMAT);
	const moved = moveSeriesNotes(fillDueDates(data, plan.from), now, calendar);
	return { data: moved.data, issues: [...issues, ...moved.dropped], migratedFrom: plan.from };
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
	/** Puts these calendar links in the open database (none: removes every one) and leaves them unsaved. */
	setCalendarLinks(links: readonly CalendarLink[], store?: CpbaseStore): void;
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
		setCalendarLinks(links, store = h.store) {
			const { data } = store;
			const calendarLinks = new Map(links.map((l) => [recordId("calendarLinks", l), l]));
			const gone = [...data.calendarLinks.keys()].filter((id) => !calendarLinks.has(id));
			store.commit({ ...data, calendarLinks }, [...[...calendarLinks].map(([id, v]) => ({ c: "calendarLinks" as const, id, v })), ...gone.map((id) => ({ c: "calendarLinks" as const, id, v: null }))]);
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

/** An edit in a log: that of an older version can hold a day of a repeating task. */
export type LoggedOp = Omit<JournalOp, "c"> & { c: JournalOp["c"] | "occurrenceRecords" | "occurrenceOverrides" };

/** A store opened at `now` on a damaged file: it recovered `snapshot` and the saves journaled after it, one per list of ops. */
export async function recoveredFrom(snapshot: string, saves: readonly LoggedOp[][], now: string): Promise<Harness> {
	const h = harness(snapshot.slice(0, 200));
	h.clock.set(now);
	const { dbId, revision } = load(snapshot).meta;
	h.fs.files.set(`${BACKUP_ROOT}/${dbId}/snapshots/hourly-20261001T080000000-${revision}.cpbase`, snapshot);
	h.fs.files.set(`${BACKUP_ROOT}/${dbId}/journal.ndjson`, saves.map((ops, i) => journalLine({ rev: `r-${i + 1}`, base: i === 0 ? revision : `r-${i}`, at: now, ops: ops as JournalOp[] })).join(""));
	await h.store.open();
	if (h.store.readOnlyState?.reason !== "damaged" || h.store.data.meta.revision !== `r-${saves.length}`) throw new Error("the journal was not replayed");
	return h;
}
