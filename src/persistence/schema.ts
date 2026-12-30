import type { CalendarLink, Category, Checkin, FocusSession, Habit, Instant, OccurrenceOverride, OccurrenceRecord, OpaqueRecord, Section, SyncLink, Tag, Task, TrashEntry } from "../domain/types";
import { INBOX_ID, INBOX_NAME, isRecord, syncLinkId } from "../domain/types";
import { occurrenceRecordId } from "../domain/recurrence";

// The `.cpbase` data model. One JSON document with a header
// and one array per collection. In memory each collection is a Map by ID.

export const DB_FORMAT = "checkpoint-db";
/** The file extension of a database, without the dot (the form of `TFile.extension`). */
export const DB_EXTENSION = "cpbase";
/**
 * The newest schema this build reads. A database is written as this one from its first calendar link on, and as
 * `UNLINKED_SCHEMA_VERSION` before (`schemaVersionOf`).
 * v4 types `Task.recurrence` and `occurrenceRecords`. The bump exists so a schema 3 device
 * opens a database with repeating tasks read-only instead of completing a whole series.
 * v5 adds `syncLinks`, so a schema 4 device opens it read-only instead of
 * writing the file back without the TickTick links.
 * v6 allows the yearly repeat, so a schema 5 device opens it read-only instead of
 * dropping the yearly repeats it cannot read.
 * v7 adds `occurrenceOverrides`: each day of a repeating task links its own note, and the task none. A schema 6
 * device opens it read-only instead of writing the file back without the notes of the days.
 * v8 allows a moved date (`OccurrenceOverride.movedTo`, with or without a note) and keeps what a done or skipped date was
 * due (`OccurrenceRecord.due`), so a schema 7 device opens it read-only instead of dropping the moved dates.
 * v9 adds `calendarLinks`, so a schema 8 device opens it read-only instead of writing the file back without them.
 */
export const CURRENT_SCHEMA_VERSION = 9;
/**
 * The schema of a database that never held a calendar link. It is current too: such a file is neither migrated nor
 * rewritten, so updating the plugin changes no file and an older build still opens it.
 */
export const UNLINKED_SCHEMA_VERSION = 8;
export const HISTORY_LIMIT = 50;
/**
 * The `dbId` the store holds for a damaged database it never knew (no readable
 * header, no id remembered for the path). It names no database: nothing is
 * stored under it.
 */
export const PLACEHOLDER_DB_ID = "unknown";

/**
 * The id device-local state may be stored under, or null while the store holds only the placeholder of a
 * read-only damaged database: that id names no database.
 */
export function storableDbId(dbId: string, readOnly: boolean): string | null {
	return dbId === PLACEHOLDER_DB_ID && readOnly ? null : dbId;
}

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A dbId or revision that can be used as a file or folder name. Both come
 * from a synced file and end up in backup paths. Generated values (UUIDs,
 * "r-" + hex) always match.
 */
export function isSafeId(value: string): boolean {
	return SAFE_ID_RE.test(value);
}

export interface DbMeta {
	format: typeof DB_FORMAT;
	schemaVersion: number;
	dbId: string;
	revision: string;
	baseRevision: string | null;
	history: string[];
	/**
	 * Per device id, the last revision that device wrote that this state holds, the newest write last. Under
	 * REVISIONS_START, the revision the first of these saves was built on: every save since then is counted. Empty for a
	 * file no version after 0.6.0 has saved.
	 */
	deviceRevisions: ReadonlyMap<string, string>;
	/**
	 * Of a database that has had calendar links, the revision the first of an unbroken run of such versions was built
	 * on. An older version drops the links and this too, so two versions that share it differ only in links that were
	 * made or removed. Not in a file without them.
	 */
	linksStart?: string;
	writtenBy: string;
	writtenAt: Instant;
}

/** How many devices a header names; the one that has not saved for longest goes first, and the start before any. */
const DEVICE_REVISIONS_LIMIT = 32;

/** The key of the revision a header's `deviceRevisions` begin at. No device id has a colon (isSafeId). */
export const REVISIONS_START = "start:";

/** The `deviceRevisions` of a parsed header. It comes from a synced file, so an entry that is not a plain id and revision is left out. */
export function readDeviceRevisions(raw: unknown): ReadonlyMap<string, string> {
	const entries = isRecord(raw) ? Object.entries(raw) : [];
	const valid = entries.filter((e): e is [string, string] => (isSafeId(e[0]) || e[0] === REVISIONS_START) && typeof e[1] === "string" && isSafeId(e[1]));
	return new Map(valid.slice(-DEVICE_REVISIONS_LIMIT));
}

/** The `deviceRevisions` after `deviceId` saved `revision` on top of `prev`. */
export function withDeviceRevision(prev: Pick<DbMeta, "revision" | "deviceRevisions">, deviceId: string, revision: string): ReadonlyMap<string, string> {
	const before = prev.deviceRevisions.size === 0 ? [[REVISIONS_START, prev.revision] as const] : [...prev.deviceRevisions];
	const others = before.filter(([id]) => id !== deviceId);
	return new Map([...others, [deviceId, revision] as const].slice(-DEVICE_REVISIONS_LIMIT));
}

/** The `linksStart` of a parsed header, when it has a valid one. */
export function readLinksStart({ schemaVersion, linksStart }: Record<string, unknown>): Pick<DbMeta, "linksStart"> {
	return Number(schemaVersion) > UNLINKED_SCHEMA_VERSION && typeof linksStart === "string" && isSafeId(linksStart) ? { linksStart } : {};
}

/** The `linksStart` of a version of schema `version` saved on top of `prev`. */
export function linksStartOf(prev: Pick<DbMeta, "revision" | "linksStart">, version: number): string | undefined {
	return version > UNLINKED_SCHEMA_VERSION ? (prev.linksStart ?? prev.revision) : undefined;
}

export const HEADER_KEYS = [
	"format",
	"schemaVersion",
	"dbId",
	"revision",
	"baseRevision",
	"history",
	"deviceRevisions",
	"linksStart",
	"writtenBy",
	"writtenAt",
] as const satisfies readonly (keyof DbMeta)[];

export interface DbCollections {
	categories: ReadonlyMap<string, Category>;
	sections: ReadonlyMap<string, Section>;
	tags: ReadonlyMap<string, Tag>;
	tasks: ReadonlyMap<string, Task>;
	occurrenceRecords: ReadonlyMap<string, OccurrenceRecord>;
	occurrenceOverrides: ReadonlyMap<string, OccurrenceOverride>;
	habits: ReadonlyMap<string, Habit>;
	checkins: ReadonlyMap<string, Checkin>;
	focusSessions: ReadonlyMap<string, FocusSession>;
	savedFilters: ReadonlyMap<string, OpaqueRecord>;
	trash: ReadonlyMap<string, TrashEntry>;
	syncLinks: ReadonlyMap<string, SyncLink>;
	calendarLinks: ReadonlyMap<string, CalendarLink>;
}

export type CollectionName = keyof DbCollections;
export type RecordOf<C extends CollectionName> = DbCollections[C] extends ReadonlyMap<string, infer R> ? R : never;

export interface DbData extends DbCollections {
	meta: DbMeta;
}

/**
 * The schema version `data` is written as: 9 from its first calendar link on, also once the last one is gone, else 8. A
 * header that says more (a newer file shown read-only) keeps its number.
 */
export function schemaVersionOf(data: Pick<DbData, "meta" | "calendarLinks">): number {
	return Math.max(data.meta.schemaVersion, data.calendarLinks.size > 0 ? CURRENT_SCHEMA_VERSION : UNLINKED_SCHEMA_VERSION);
}

/** File order of the collections. */
export const COLLECTIONS: readonly CollectionName[] = [
	"categories",
	"sections",
	"tags",
	"tasks",
	"occurrenceRecords",
	"occurrenceOverrides",
	"habits",
	"checkins",
	"focusSessions",
	"savedFilters",
	"trash",
	"syncLinks",
	"calendarLinks",
];

export function isCollectionName(value: unknown): value is CollectionName {
	return typeof value === "string" && (COLLECTIONS as readonly string[]).includes(value);
}

interface CollectionSpec {
	/** Fixed key order on write; unknown keys follow in sorted order. */
	keyOrder: readonly string[];
	/** Fields equal to these values are left out on write and restored on read. */
	defaults: Readonly<Record<string, unknown>>;
	idOf(record: Record<string, unknown>): string;
}

const byField =
	(field: string) =>
	(r: Record<string, unknown>): string =>
		String(r[field]);
/** The id of a record of one day of a task. */
const byTaskDay = (r: Record<string, unknown>): string => occurrenceRecordId(String(r.taskId), String(r.occurrenceDate));

const TASK_SPEC: CollectionSpec = {
	keyOrder: [
		"id",
		"title",
		"descriptionNote",
		"categoryId",
		"tagKeys",
		"parentId",
		"sectionId",
		"scheduled",
		"deadline",
		"plannedDurationMin",
		"urgent",
		"important",
		"priority",
		"status",
		"completedAt",
		"recurrence",
		"sortKey",
		"createdAt",
		"modifiedAt",
	],
	defaults: {
		descriptionNote: null,
		tagKeys: [],
		parentId: null,
		sectionId: null,
		scheduled: null,
		deadline: null,
		plannedDurationMin: null,
		urgent: false,
		important: false,
		priority: 0,
		completedAt: null,
		recurrence: null,
	},
	idOf: byField("id"),
};

export const COLLECTION_SPECS: Readonly<Record<CollectionName, CollectionSpec>> = {
	categories: {
		keyOrder: ["id", "name", "icon", "color", "nameKey", "isInbox", "sortKey", "createdAt", "modifiedAt"],
		defaults: { icon: null, color: null, isInbox: false },
		idOf: byField("id"),
	},
	sections: {
		keyOrder: ["id", "categoryId", "name", "nameKey", "sortKey", "createdAt", "modifiedAt"],
		defaults: {},
		idOf: byField("id"),
	},
	tags: {
		keyOrder: ["key", "displayName", "color", "createdAt", "modifiedAt"],
		defaults: { color: null },
		idOf: byField("key"),
	},
	tasks: TASK_SPEC,
	// Typed in v4; v8 adds `due`. `auto: false` and `completedOn: null` are left out on write.
	occurrenceRecords: {
		keyOrder: ["taskId", "occurrenceDate", "status", "resolvedAt", "auto", "completedOn", "due"],
		defaults: { auto: false, completedOn: null },
		idOf: byTaskDay,
	},
	// Added in v7, keyed like `occurrenceRecords`. v8 adds `movedTo`; `note: null` is left out on write.
	occurrenceOverrides: {
		keyOrder: ["taskId", "occurrenceDate", "note", "movedTo", "modifiedAt"],
		defaults: { note: null },
		idOf: byTaskDay,
	},
	// Typed without a schema bump (v3). Nested values (versions) are written with sorted keys.
	habits: {
		keyOrder: ["id", "name", "icon", "color", "timeOfDay", "reminder", "archivedAt", "sortKey", "createdAt", "modifiedAt", "versions"],
		defaults: { icon: null, color: null, timeOfDay: "anytime", reminder: null, archivedAt: null },
		idOf: byField("id"),
	},
	checkins: {
		keyOrder: ["id", "habitId", "date", "value", "note", "createdAt", "modifiedAt", "deletedAt"],
		defaults: { note: null, deletedAt: null },
		idOf: byField("id"),
	},
	focusSessions: {
		keyOrder: [
			"id",
			"deviceId",
			"taskId",
			"taskTitleSnapshot",
			"plannedSec",
			"status",
			"segments",
			"unobserved",
			"splitFrom",
			"setId",
			"setRounds",
			"setRound",
			"startedAt",
			"endedAt",
			"finalizedAt",
			"modifiedAt",
		],
		defaults: { taskId: null, splitFrom: null, unobserved: [] },
		idOf: byField("id"),
	},
	savedFilters: { keyOrder: ["id"], defaults: {}, idOf: byField("id") },
	trash: { keyOrder: ["batchId", "deletedAt", "tasks"], defaults: {}, idOf: byField("batchId") },
	// Keyed `kind:logwellId`, derived like an occurrence record's key.
	syncLinks: {
		keyOrder: ["kind", "logwellId", "ttId", "ttProjectId", "etag", "base", "noteBySync", "noteBase", "noteItems", "lastPulledAt", "pendingDelete", "mode", "modifiedAt"],
		defaults: { ttProjectId: null, etag: null, base: {}, noteBySync: false, lastPulledAt: null, pendingDelete: false, mode: "sync" },
		idOf: (r) => syncLinkId(r.kind as SyncLink["kind"], String(r.logwellId)),
	},
	// Added in v9.
	calendarLinks: {
		keyOrder: ["taskId", "calendar", "event", "etag", "base", "sent", "modifiedAt"],
		defaults: { etag: null, base: {} },
		idOf: byField("taskId"),
	},
};

export function recordId(collection: CollectionName, record: unknown): string {
	return COLLECTION_SPECS[collection].idOf(record as Record<string, unknown>);
}

/** When a record was last edited, to compare two versions of it: modifiedAt, or the closest equivalent; "" when it has none. */
export function recordTimestamp(record: unknown): string {
	const r = record as Record<string, unknown>;
	for (const k of ["modifiedAt", "deletedAt", "finalizedAt", "resolvedAt", "createdAt"]) {
		const v = r[k];
		if (typeof v === "string") return v;
	}
	return "";
}

/** Whether a task, live or in a trash entry, matches `pred`. */
export function someTask(data: Pick<DbCollections, "tasks" | "trash">, pred: (task: Task) => boolean): boolean {
	for (const t of data.tasks.values()) if (pred(t)) return true;
	for (const e of data.trash.values()) if (e.tasks.some(pred)) return true;
	return false;
}

/** A `[]` or `{}` default matches any empty list or object. */
function isDefault(value: unknown, def: unknown): boolean {
	if (Array.isArray(def)) return Array.isArray(value) && value.length === 0;
	if (isRecord(def)) return isRecord(value) && Object.keys(value).length === 0;
	return value === def;
}

/** A fresh copy of a `[]` or `{}` default, so no two records share one. */
function freshDefault(def: unknown): unknown {
	if (Array.isArray(def)) return [];
	if (isRecord(def)) return {};
	return def;
}

function compactWith(spec: CollectionSpec, record: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(record)) {
		if (v === undefined) continue;
		if (k in spec.defaults && isDefault(v, spec.defaults[k])) continue;
		out[k] = v;
	}
	return out;
}

function expandWith(spec: CollectionSpec, record: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = { ...record };
	for (const [k, def] of Object.entries(spec.defaults)) {
		if (!(k in out) || out[k] === undefined) out[k] = freshDefault(def);
	}
	return out;
}

/** Leaves out default-valued fields. Trash entries compact their nested tasks too. */
export function compactRecord(collection: CollectionName, record: object): Record<string, unknown> {
	const r = compactWith(COLLECTION_SPECS[collection], record as Record<string, unknown>);
	if (collection === "trash" && Array.isArray(r.tasks)) {
		r.tasks = (r.tasks as Record<string, unknown>[]).map((t) => orderKeys(TASK_SPEC.keyOrder, compactWith(TASK_SPEC, t)));
	}
	return r;
}

/** Restores default-valued fields left out by compactRecord. */
export function expandRecord(collection: CollectionName, record: Record<string, unknown>): Record<string, unknown> {
	const r = expandWith(COLLECTION_SPECS[collection], record);
	if (collection === "trash" && Array.isArray(r.tasks)) {
		r.tasks = (r.tasks as unknown[]).map((t) =>
			typeof t === "object" && t !== null ? expandWith(TASK_SPEC, t as Record<string, unknown>) : t,
		);
	}
	return r;
}

export function orderKeys(keyOrder: readonly string[], record: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const k of keyOrder) if (k in record) out[k] = record[k];
	for (const k of Object.keys(record).sort()) if (!(k in out)) out[k] = record[k];
	return out;
}

/** Every collection as a map that can still be changed. */
export type MutableCollections = { [C in CollectionName]: Map<string, RecordOf<C>> };

export function emptyCollections(): MutableCollections {
	return {
		categories: new Map(),
		sections: new Map(),
		tags: new Map(),
		tasks: new Map(),
		occurrenceRecords: new Map(),
		occurrenceOverrides: new Map(),
		habits: new Map(),
		checkins: new Map(),
		focusSessions: new Map(),
		savedFilters: new Map(),
		trash: new Map(),
		syncLinks: new Map(),
		calendarLinks: new Map(),
	};
}

export function inboxCategory(now: Instant): Category {
	return {
		id: INBOX_ID,
		name: INBOX_NAME,
		icon: "📥",
		color: null,
		nameKey: "inbox",
		isInbox: true,
		sortKey: "0V",
		createdAt: now,
		modifiedAt: now,
	};
}

/** A new database: header plus the permanent Inbox. */
export function createEmptyDb(opts: { dbId: string; revision: string; deviceId: string; now: Instant }): DbData {
	const collections = emptyCollections();
	collections.categories.set(INBOX_ID, inboxCategory(opts.now));
	return {
		meta: {
			format: DB_FORMAT,
			schemaVersion: UNLINKED_SCHEMA_VERSION,
			dbId: opts.dbId,
			revision: opts.revision,
			baseRevision: null,
			history: [],
			deviceRevisions: new Map(),
			writtenBy: opts.deviceId,
			writtenAt: opts.now,
		},
		...collections,
	};
}

export function collectionsOf(data: DbData): DbCollections {
	const { meta: _meta, ...rest } = data;
	return rest;
}
