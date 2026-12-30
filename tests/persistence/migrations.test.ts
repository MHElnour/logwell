import { describe, expect, it } from "vitest";
import { loadText } from "../../src/persistence/CpbaseStore";
import { MIGRATIONS, type Migration, planMigration, runMigrations } from "../../src/persistence/migrations";
import { collectionsOf, CURRENT_SCHEMA_VERSION, type DbData, inboxCategory } from "../../src/persistence/schema";
import { parseDbText, serializeDb } from "../../src/persistence/serializer";
import { validateDb } from "../../src/persistence/validate";
import type { JournalOp } from "../../src/persistence/journal";
import { dateSpecWallDate } from "../../src/domain/time";
import type { OccurrenceRecord, Task } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { done, movedDate, noted, series, skipped } from "./old-repeats-fixtures";
import { atSchema, BACKUP_ROOT, CALENDAR, day, DB_PATH, emptyDbText, frozenText, type Harness, harness, interceptWrite, load, loadWithIssues, makeTask, oldText, readOld, recoveredFrom, timed } from "./fixtures";

// The frozen schema fixtures (tests/fixtures/schema-v*.cpbase) and the migration steps. A file from an older schema
// arriving while Logwell is open is in external-versions.test.ts.

const SNAPSHOTS = "plugin/backups/5c2e8a40-1b7d-4f3e-9a51-0d6c2f1e7b90/snapshots";
const NOW = "2026-10-05T10:00:00.000Z";

/** The text of an older fixture as the v3 serializer writes it: an empty sections collection after categories. */
const withEmptySections = (text: string): string => text.replace('\n],\n"tags":[', '\n],\n"sections":[],\n"tags":[');
/** The text of an older fixture as a later serializer writes it: an empty collection after the last one. */
const withLast = (text: string, collection: string): string => {
	if (!text.endsWith("\n}\n")) throw new Error("the fixture's last line changed");
	return `${text.slice(0, -"\n}\n".length)},\n"${collection}":[]\n}\n`;
};
/** As the v5 serializer writes it. */
const withEmptySyncLinks = (text: string): string => withLast(text, "syncLinks");
/**
 * Habits are typed without a schema bump (still v3). The frozen fixtures' one habit was written by the
 * opaque writer (sorted keys, an explicit `"archivedAt":null`); the typed writer puts it in its key order
 * and leaves the default out. Only this line changes; the fixtures stay frozen.
 */
const OPAQUE_HABIT =
	'{"id":"h-7c1a0000-0000-4000-8000-000000000001","archivedAt":null,"createdAt":"2026-10-01T09:00:00.000Z","modifiedAt":"2026-10-01T09:00:00.000Z","name":"Read","sortKey":"V","versions":';
const TYPED_HABIT =
	'{"id":"h-7c1a0000-0000-4000-8000-000000000001","name":"Read","sortKey":"V","createdAt":"2026-10-01T09:00:00.000Z","modifiedAt":"2026-10-01T09:00:00.000Z","versions":';
const withTypedHabits = (text: string): string => {
	if (!text.includes(OPAQUE_HABIT)) throw new Error("the fixture's habit line changed");
	return text.replace(OPAQUE_HABIT, TYPED_HABIT);
};
/** As the current serializer writes it, with the v9 collection. */
const atCurrent = (text: string) => withLast(atSchema(text, CURRENT_SCHEMA_VERSION), "calendarLinks");

const GYM = "4f5a6b7c-8d9e-4fa0-b1c2-d3e4f5a6b7c8";
const RENT = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
const NEWS = "6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e";
const PASSPORT = "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

/** The lines of a file but for its repeating tasks and their days: the upgrade leaves every other record as it was, byte for byte. */
const linesBesideRepeats = (text: string): string[] =>
	text
		.replace(/"occurrence(?:Records|Overrides)":\[[^\]]*\],\n/gu, "")
		.split("\n")
		.filter((line) => ![GYM, RENT, NEWS, PASSPORT].some((id) => line.startsWith(`{"id":"${id}`)))
		.map((line) => line.replace(/,$/u, ""));

/** The repeating tasks of the fixtures, and the completed tasks their done days are. */
const repeatsIn = (d: DbData): Task[] => [...d.tasks.values()].filter((t) => [GYM, RENT, NEWS, PASSPORT].some((id) => t.id.startsWith(id)));

/** Those the schema 9 fixture has, as far as `version` had them: no repeat before 4, no yearly one before 6, no notes of days before 7. */
const convertedAt = (version: number): Task[] =>
	repeatsIn(load(frozenText(9)))
		.filter((t) => version >= 6 || (version >= 4 && !t.id.startsWith(PASSPORT)))
		.map((t) => (version >= 7 ? t : { ...t, descriptionNote: null }));

interface Frozen {
	version: number;
	/** The text it serializes to once loaded, but for its repeating tasks: the version moved, later empty collections added, typed habits. */
	written: (text: string) => string;
	/** The typed values that version brought. */
	read: (data: DbData) => void;
}

// One row per frozen fixture: every older file must open unchanged.
const FROZEN: Frozen[] = [
	{
		version: 1,
		written: (t) => atCurrent(withEmptySyncLinks(withTypedHabits(withEmptySections(t)))),
		read: (d) => {
			expect(d.tasks.size).toBe(3);
			expect(d.trash.size).toBe(1);
			expect(d.tasks.get("0b9f6c1e-6a52-4c39-9a7c-5f2f0f4f8a11")?.descriptionNote?.path).toBe("Task notes/Python study plan.md");
			expect(d.habits.size).toBe(1);
			// v2's priority and color are defaults: 0 and null everywhere, trashed tasks included.
			for (const t of d.tasks.values()) expect(t.priority).toBe(0);
			for (const e of d.trash.values()) for (const t of e.tasks) expect(t.priority).toBe(0);
			for (const c of d.categories.values()) expect(c.color).toBeNull();
		},
	},
	{
		version: 2,
		written: (t) => atCurrent(withEmptySyncLinks(withTypedHabits(withEmptySections(t)))),
		read: (d) => {
			expect(d.categories.get("5e0d1c2b-3a49-4f58-8e67-7d6c5b4a3921")?.color).toBe("purple");
			expect([...d.tasks.values()].map((t) => t.priority).sort()).toEqual([0, 1, 1, 2, 3]);
			expect(d.trash.size).toBe(1);
			expect(d.sections.size).toBe(0);
			for (const t of d.tasks.values()) expect(t.sectionId).toBeNull();
			for (const e of d.trash.values()) for (const t of e.tasks) expect(t.sectionId).toBeNull();
		},
	},
	{
		version: 3,
		written: (t) => atCurrent(withEmptySyncLinks(withTypedHabits(t))),
		read: (d) => {
			// Tasks in and out of sections, subtasks and trashed tasks included.
			expect(d.sections.size).toBe(3);
			const sectionOf = (id: string) => d.tasks.get(id)?.sectionId;
			expect(sectionOf("0b9f6c1e-6a52-4c39-9a7c-5f2f0f4f8a11")).toBe("a1b2c3d4-0001-4a00-8000-00000000a001");
			expect(sectionOf("1c0a7d2f-7b63-4d4a-8b8d-6a3a1a5b9b22")).toBe("a1b2c3d4-0001-4a00-8000-00000000a001");
			expect(sectionOf("2d1b8e30-8c74-4e5b-9c9e-7b4b2b6cac33")).toBe("b2c3d4e5-0003-4b00-8000-00000000b003");
			expect(sectionOf("9c3d4e5f-6a7b-4c8d-ae9f-1a2b3c4d5e6f")).toBeNull();
			expect([...d.trash.values()].flatMap((e) => e.tasks)[0]?.sectionId).toBe("b2c3d4e5-0003-4b00-8000-00000000b003");
			expect(d.sections.get("a1b2c3d4-0002-4a00-8000-00000000a002")).toMatchObject({ categoryId: "5e0d1c2b-3a49-4f58-8e67-7d6c5b4a3921", name: "Week 2", nameKey: "week 2" });
		},
	},
	{
		version: 4,
		written: (t) => atCurrent(withEmptySyncLinks(t)),
		read: (d) => {
			expect(d.syncLinks.size).toBe(0);
			expect(repeatsIn(d)).toHaveLength(7);
		},
	},
	{
		version: 5,
		written: (t) => atCurrent(t),
		read: (d) => {
			// One link of each kind as typed values, unknown fields kept.
			expect(d.syncLinks.size).toBe(4);
			expect(d.syncLinks.get("list:inbox")).toEqual({
				kind: "list",
				logwellId: "inbox",
				ttId: "inbox118000001",
				ttProjectId: null,
				etag: null,
				base: {},
				noteBySync: false,
				lastPulledAt: "2026-10-07T07:55:00.000Z",
				modifiedAt: "2026-10-07T07:55:00.000Z",
			});
			expect(d.syncLinks.get("section:b2c3d4e5-0003-4b00-8000-00000000b003")).toMatchObject({ kind: "section", ttId: "6710c0de0000000000000003", ttProjectId: "inbox118000001" });
			expect(d.syncLinks.get("task:0b9f6c1e-6a52-4c39-9a7c-5f2f0f4f8a11")).toEqual({
				kind: "task",
				logwellId: "0b9f6c1e-6a52-4c39-9a7c-5f2f0f4f8a11",
				ttId: "6710c0de00000000000000a1",
				ttProjectId: "inbox118000001",
				etag: "x1y2z3w4",
				base: { note: "c4ca42", priority: "0b7e3d", title: "5d41c0" },
				noteBySync: true,
				lastPulledAt: null,
				modifiedAt: "2026-10-07T07:55:00.000Z",
				laterField: "kept",
			});
			// A link to a trashed task is kept.
			expect(d.syncLinks.has("task:3e2c9f41-9d85-4f6c-ad0f-8c5c3c7dbd44")).toBe(true);
		},
	},
	{
		version: 6,
		written: (t) => atCurrent(t),
		read: (d) => {
			expect(d.tasks.get(PASSPORT)?.repeat?.rule).toBe("FREQ=YEARLY");
		},
	},
	{
		version: 7,
		written: (t) => atCurrent(t),
		read: (d) => {
			// The notes of two days of one repeating task: a done one, and the one the task is on.
			expect(d.tasks.get(`${GYM}-2026-09-28`)?.descriptionNote).toEqual({ path: "Gym/2026-09-28.md", linkedAt: "2026-09-28T05:45:00.000Z" });
			expect(d.tasks.get(GYM)?.descriptionNote).toEqual({ path: "Gym/2026-10-07.md", linkedAt: "2026-10-06T18:00:00.000Z" });
		},
	},
	{
		version: 8,
		written: atCurrent,
		read: (d) => {
			// A done day with the time it was due, one with its day and one with neither.
			const due = (id: string) => d.tasks.get(id)?.scheduled;
			expect([due(`${GYM}-2026-09-28`), due(`${NEWS}-2026-09-20`), due(`${RENT}-2026-08-31`)]).toEqual([timed("2026-09-28T07:00"), day("2026-09-20"), day("2026-08-31")]);
		},
	},
	{
		version: 9,
		written: (t) => t,
		read: (d) => {
			// The events of a live task, unknown field kept, and of one in the Trash, whose server gave no version.
			expect([...d.calendarLinks]).toEqual([
				[
					"0b9f6c1e-6a52-4c39-9a7c-5f2f0f4f8a11",
					{
						taskId: "0b9f6c1e-6a52-4c39-9a7c-5f2f0f4f8a11",
						calendar: "c-4d1f9a2b7c60",
						event: "logwell-0b9f6c1e-6a52-4c39-9a7c-5f2f0f4f8a11.ics",
						etag: '"5f2a-61c0"',
						base: { title: "Study Spanish", start: "2026-10-02T19:00 Europe/Berlin", minutes: "45", status: "open", deadline: "Deadline: 9 October", shownAs: "busy" },
						modifiedAt: "2026-10-07T07:58:00.000Z",
						laterField: "kept",
					},
				],
				[
					"3e2c9f41-9d85-4f6c-ad0f-8c5c3c7dbd44",
					{ taskId: "3e2c9f41-9d85-4f6c-ad0f-8c5c3c7dbd44", calendar: "c-4d1f9a2b7c60", event: "logwell-3e2c9f41-9d85-4f6c-ad0f-8c5c3c7dbd44.ics", etag: null, base: {}, modifiedAt: "2026-10-07T07:58:00.000Z" },
				],
			]);
		},
	},
];

describe.each(FROZEN)("the frozen v$version fixture", ({ version, written, read }) => {
	const text = frozenText(version);
	const loaded = () => {
		const r = loadText(text, "2026-10-07T10:00:00.000Z", CALENDAR);
		if (r.kind !== "ok") throw new Error(`fixture did not load: ${JSON.stringify(r)}`);
		return r;
	};

	it("loads with no issues and writes back what is no repeating task byte for byte (only the version and later empty collections change)", () => {
		const r = loaded();
		expect(r.issues).toEqual([]);
		expect(r.migratedFrom).toBe(version === CURRENT_SCHEMA_VERSION ? null : version);
		expect(linesBesideRepeats(serializeDb(r.data))).toEqual(linesBesideRepeats(written(text)));
	});

	it("has its repeating tasks as normal ones and each done day as a completed one", () => {
		const { data } = loaded();
		expect(new Set(repeatsIn(data))).toEqual(new Set(convertedAt(version)));
		expect(serializeDb(data)).not.toMatch(/"recurrence"|"occurrence/u);
	});

	it("reads its records as typed values", () => {
		read(loaded().data);
	});
});

describe("opening an older file", () => {
	it("writes a pre-migration snapshot of the original text first, then the current file, and notifies once", async () => {
		const text = frozenText(4);
		const h = harness(text);
		await h.store.open();
		expect(h.events.filter((e) => e.type === "migrated")).toEqual([{ type: "migrated", from: 4, to: CURRENT_SCHEMA_VERSION, leftOut: [] }]);
		expect(h.store.readOnlyState).toBeNull();
		const pre = (await h.fs.list(SNAPSHOTS)).filter((p) => p.includes("/pre-migration-"));
		expect(pre).toHaveLength(1);
		expect(h.fs.files.get(pre[0]!)).toBe(text);
		// The snapshot is written before the migrated file.
		const snapshotWrite = h.fs.writes.indexOf(pre[0]!);
		const dbWrite = h.fs.writes.indexOf(DB_PATH);
		expect(snapshotWrite).toBeGreaterThanOrEqual(0);
		expect(dbWrite).toBeGreaterThan(snapshotWrite);
		const out = h.fs.files.get(DB_PATH) ?? "";
		expect(out).toContain(`"schemaVersion":${CURRENT_SCHEMA_VERSION}`);
		// Apart from the header (new revision, history, writer), the later empty collections and the repeating tasks, the records are the v4 text's.
		expect(linesBesideRepeats(out).slice(1)).toEqual(linesBesideRepeats(atCurrent(withEmptySyncLinks(text))).slice(1));
	});

	it("a v1 file runs every step in one load: one snapshot, one notice from 1 to the current schema", async () => {
		const h = harness(frozenText(1));
		await h.store.open();
		expect(h.events.filter((e) => e.type === "migrated")).toEqual([{ type: "migrated", from: 1, to: CURRENT_SCHEMA_VERSION, leftOut: [] }]);
		expect((await h.fs.list(SNAPSHOTS)).filter((p) => p.includes("/pre-migration-"))).toHaveLength(1);
	});

	it("reopening the migrated file does not migrate, snapshot or notify again", async () => {
		const h = harness(frozenText(4));
		await h.store.open();
		const again = harness(h.fs.files.get(DB_PATH) ?? "");
		await again.store.open();
		expect(again.events.filter((e) => e.type === "migrated")).toEqual([]);
		expect((await again.fs.list(SNAPSHOTS)).filter((p) => p.includes("/pre-migration-"))).toEqual([]);
	});

	it("a current file opens with no write, no notice and no backup of a rewrite", async () => {
		const text = frozenText(CURRENT_SCHEMA_VERSION);
		const h = harness(text);
		await h.store.open();
		await h.store.close();
		expect(h.events).toEqual([{ type: "loaded", cause: "open" }]);
		expect(h.store.readOnlyState).toBeNull();
		expect(h.dbText()).toBe(text);
		expect(h.fs.writes).not.toContain(DB_PATH);
		expect((await h.fs.list(SNAPSHOTS)).filter((p) => p.includes("/pre-"))).toEqual([]);
	});

	it("a file with a newer schema (current + 1) opens read-only, shows what it can read and is never written", async () => {
		const newer = atSchema(frozenText(CURRENT_SCHEMA_VERSION), CURRENT_SCHEMA_VERSION + 1);
		const h = harness(newer);
		await h.store.open();
		expect(h.store.readOnlyState).toEqual({ reason: "newer-schema", version: CURRENT_SCHEMA_VERSION + 1 });
		expect(h.store.data.calendarLinks.size).toBe(2);
		await h.store.close();
		expect(h.dbText()).toBe(newer);
		expect(h.fs.writes).toEqual([]);
	});
});

describe("a database of a released version", () => {
	/** `text` as 0.7.0 writes it: its header names the last revision of each device. */
	const named = (text: string): string => text.replace('"writtenBy"', '"deviceRevisions":{"start:":"r-b1c2d3e4f5a6","d-a81f00000001":"r-c2d3e4f5a6b7"},"writtenBy"');
	const RELEASED = [
		...[1, 2, 3, 4, 5, 6, 7].map((version) => ({ name: `schema ${version}`, text: frozenText(version) })),
		{ name: "schema 8 of 0.6.0", text: frozenText(8) },
		{ name: "schema 8 of 0.7.0", text: named(frozenText(8)) },
	];
	const ROOT = SNAPSHOTS.replace("/snapshots", "");

	it.each(RELEASED)("$name: an edit writes it as schema 9, with every record and every backup as it was, and a backup restores", async ({ text }) => {
		const h = harness(text);
		h.clock.set(NOW);
		const before = loadWithIssues(text, NOW).data;
		const snapshot = `${SNAPSHOTS}/daily-20261001T080000000Z.cpbase`;
		const backups: [string, string][] = [
			[snapshot, text],
			[`${ROOT}/journal.ndjson`, `{"rev":"${before.meta.revision}","base":null,"at":"2026-10-01T08:00:00.000Z","ops":[]}\n`],
			[`${ROOT}/conflicts/20261001T080000000Z-r-1.cpbase`, text],
		];
		for (const [path, content] of backups) h.fs.files.set(path, content);
		await h.store.open();
		h.addTask(makeTask("new"));
		await h.saveNow();
		expect(h.dbText()).toContain(`"schemaVersion":${CURRENT_SCHEMA_VERSION},`);
		expect(h.dbText()).toContain('"calendarLinks":[]');
		const after = loadWithIssues(h.dbText(), NOW);
		expect(after.issues).toEqual([]);
		expect(collectionsOf(after.data)).toEqual({ ...collectionsOf(before), tasks: new Map([...before.tasks, ["new", makeTask("new")]]) });
		expect(backups.map(([path]) => [path, h.fs.files.get(path)])).toEqual(backups);
		expect(h.events.filter((e) => e.type === "conflict" || e.type === "lost-revision" || e.type === "read-only")).toEqual([]);
		await h.store.restoreSnapshot(snapshot);
		expect(collectionsOf(h.store.data)).toEqual(collectionsOf(before));
	});

	it.each(RELEASED)("$name: the first opening writes it as schema 9 after one backup of the old text, and tells it once; the next one, on another day, changes nothing", async ({ text }) => {
		const h = harness(text);
		h.clock.set(NOW);
		await h.store.open();
		const upgraded = h.dbText();
		const body = (t: string) => t.slice(t.indexOf("\n"));
		const { data, leftOut } = loadWithIssues(text, NOW);
		expect(body(upgraded)).toBe(body(serializeDb(data)));
		expect(upgraded).toContain('"schemaVersion":9,');
		const backups = () => [...h.fs.files].filter(([p]) => p.includes("/pre-")).map(([p, content]) => [p.includes("/pre-migration-"), content]);
		expect(backups()).toEqual([[true, text]]);
		expect(h.events.filter((e) => e.type !== "saved")).toEqual([{ type: "migrated", from: Number(/"schemaVersion":(\d)/u.exec(text)![1]), to: 9, leftOut }, { type: "loaded", cause: "open" }]);
		await h.store.close();
		h.events.length = 0;
		h.clock.set("2026-12-24T10:00:00.000Z");
		h.store = h.newStore();
		await h.store.open();
		await h.store.close();
		expect(h.events).toEqual([{ type: "loaded", cause: "open" }]);
		expect(h.dbText()).toBe(upgraded);
		expect(backups()).toEqual([[true, text]]);
	});

	it("names what only the backup still has, per kind that is there", () => {
		expect(loadWithIssues(frozenText(8), NOW).leftOut).toEqual(["1 link to a note of a day that was not completed.", "2 coming dates of repeating tasks that were moved on their own."]);
		expect(loadWithIssues(frozenText(7), NOW).leftOut).toEqual([]);
	});

	it("schema 8 of 0.7.0: when the backup of the old text cannot be written, the file stays as it is, and the next opening upgrades it", async () => {
		const text = named(frozenText(8));
		const h = harness(text);
		const full = interceptWrite(h, (p) => p.includes("/pre-migration-"), () => {
			throw new Error("The disk is full.");
		});
		await expect(h.store.open()).rejects.toThrow("The disk is full.");
		expect(h.dbText()).toBe(text);
		full.restore();
		h.store = h.newStore();
		await h.store.open();
		expect(h.events.filter((e) => e.type === "migrated")).toMatchObject([{ type: "migrated", from: 8, to: 9 }]);
		expect(load(h.dbText()).tasks.size).toBe(load(text).tasks.size);
	});

	it("schema 8 of 0.7.0: when the upgraded file cannot be written, it stays as it is, the upgraded tasks show, and the next try writes them", async () => {
		const text = named(frozenText(8));
		const h = harness(text);
		h.clock.set(NOW);
		const full = interceptWrite(h, (p) => p === DB_PATH, () => {
			throw new Error("The disk is full.");
		});
		await h.store.open();
		expect(h.dbText()).toBe(text);
		expect(h.events.map((e) => e.type)).toEqual(["save-error", "loaded"]);
		const shown = collectionsOf(loadWithIssues(text, NOW).data);
		expect(collectionsOf(h.store.data)).toEqual(shown);
		full.restore();
		await h.saveNow();
		expect(collectionsOf(load(h.dbText()))).toEqual(shown);
		expect(h.events.filter((e) => e.type === "migrated")).toMatchObject([{ from: 8, to: 9 }]);
	});

	it("schema 8 of 0.7.0: when the upgraded file is cut short, the upgraded tasks are recovered and written", async () => {
		const text = named(frozenText(8));
		const h = harness(text);
		h.clock.set(NOW);
		h.fs.failNextWrite((p) => p === DB_PATH, 900);
		await h.store.open();
		expect(h.dbText()).toHaveLength(900);
		const again = h.device("d-test", "everything");
		await again.store.open();
		expect(again.store.readOnlyState).toMatchObject({ reason: "damaged" });
		const shown = collectionsOf(loadWithIssues(text, NOW).data);
		expect(collectionsOf(again.store.data)).toEqual(shown);
		await again.store.restoreRecovered();
		expect(collectionsOf(load(again.dbText()))).toEqual(shown);
	});
});

// The steps that change records. The header-only steps (3 to 4, 5 to 6 and 7 to 8) are proved by the fixtures' byte round
// trips above.

describe("the migration steps", () => {
	it("there is one step from every version to the next, up to the current one", () => {
		expect(CURRENT_SCHEMA_VERSION).toBe(9);
		expect(MIGRATIONS.map((m) => m.from)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
	});

	describe("v1 to v2", () => {
		const step = MIGRATIONS.filter((m) => m.from === 1);

		it("adds priority 0 to every task (including trashed ones) and color null to every category, nothing else", () => {
			const parsed = parseDbText(frozenText(1));
			if (!parsed.ok) throw new Error("fixture unreadable");
			const migrated = runMigrations(parsed.raw, step);
			expect(migrated.schemaVersion).toBe(2);
			const tasks = migrated.tasks as Record<string, unknown>[];
			const trashed = (migrated.trash as { tasks: Record<string, unknown>[] }[]).flatMap((e) => e.tasks);
			expect(tasks.length + trashed.length).toBeGreaterThan(3);
			for (const t of [...tasks, ...trashed]) expect(t.priority).toBe(0);
			const cats = migrated.categories as Record<string, unknown>[];
			expect(cats.length).toBe(2);
			for (const c of cats) expect(c.color).toBeNull();
			const strip = (rows: Record<string, unknown>[], field: string) => rows.map(({ [field]: _x, ...rest }) => rest);
			const orig = parsed.raw as Record<string, unknown[]>;
			expect(strip(tasks, "priority")).toEqual(orig.tasks);
			expect(strip(cats, "color")).toEqual(orig.categories);
			expect(migrated.tags).toEqual(orig.tags);
			expect(migrated.habits).toEqual(orig.habits);
		});

		it("validates the new fields: a bad priority is rejected, a bad category color is cleared with an issue", () => {
			const v2 = atSchema(frozenText(1), 2);
			const badPriority = v2.replace('"status":"open"', '"priority":7,"status":"open"');
			expect(loadText(badPriority, "2026-10-01T10:00:00.000Z", CALENDAR).kind).toBe("failed");
			const badColor = v2.replace('"name":"Study"', '"name":"Study","color":"mauve"');
			const r = loadText(badColor, "2026-10-01T10:00:00.000Z", CALENDAR);
			if (r.kind !== "ok") throw new Error("did not load");
			expect(r.issues.join(" ")).toContain("mauve");
			expect(r.data.categories.get("5e0d1c2b-3a49-4f58-8e67-7d6c5b4a3921")?.color).toBeNull();
			const goodColor = v2.replace('"name":"Study"', '"name":"Study","color":"blue"');
			const g = loadText(goodColor, "2026-10-01T10:00:00.000Z", CALENDAR);
			if (g.kind !== "ok") throw new Error("did not load");
			expect(g.data.categories.get("5e0d1c2b-3a49-4f58-8e67-7d6c5b4a3921")?.color).toBe("blue");
			const goodPriority = v2.replace('"status":"open"', '"priority":2,"status":"open"');
			const p = loadText(goodPriority, "2026-10-01T10:00:00.000Z", CALENDAR);
			if (p.kind !== "ok") throw new Error("did not load");
			expect([...p.data.tasks.values()].some((t) => t.priority === 2)).toBe(true);
		});
	});

	describe("v2 to v3", () => {
		const step = MIGRATIONS.find((m) => m.from === 2)!;

		it("adds sectionId null to every task, trashed ones too, and changes nothing else", () => {
			const parsed = parseDbText(frozenText(2));
			if (!parsed.ok) throw new Error("fixture unreadable");
			const migrated = runMigrations(parsed.raw, [step]);
			expect(migrated.schemaVersion).toBe(3);
			const tasks = migrated.tasks as Record<string, unknown>[];
			const trashed = (migrated.trash as { tasks: Record<string, unknown>[] }[]).flatMap((e) => e.tasks);
			expect(tasks.length).toBe(5);
			expect(trashed.length).toBe(1);
			for (const t of [...tasks, ...trashed]) expect(t.sectionId).toBeNull();
			const strip = (rows: Record<string, unknown>[]) => rows.map(({ sectionId: _x, ...rest }) => rest);
			const orig = parsed.raw as Record<string, unknown[]>;
			expect(strip(tasks)).toEqual(orig.tasks);
			expect(migrated.categories).toEqual(orig.categories);
			expect(migrated.tags).toEqual(orig.tags);
			expect(migrated.habits).toEqual(orig.habits);
		});

		it("is idempotent: an existing sectionId is left alone and a second run changes nothing", () => {
			const raw = {
				schemaVersion: 2,
				tasks: [{ id: "a", sectionId: "s1" }, { id: "b" }],
				trash: [{ batchId: "x", tasks: [{ id: "c", sectionId: "s2" }, { id: "d" }] }],
			};
			const once = runMigrations(raw, [step]);
			expect(once.tasks).toEqual([{ id: "a", sectionId: "s1" }, { id: "b", sectionId: null }]);
			expect(once.trash).toEqual([{ batchId: "x", tasks: [{ id: "c", sectionId: "s2" }, { id: "d", sectionId: null }] }]);
			expect(runMigrations({ ...once, schemaVersion: 2 }, [step])).toEqual(once);
		});
	});

	describe("v6 to v7", () => {
		const GYM_NOTE = { path: "Gym.md", linkedAt: "2026-10-02T06:30:00.000Z" };
		const daily = { recurrence: series("2026-10-01", rule()), descriptionNote: GYM_NOTE };
		/** A schema 6 file with these tasks, trashed tasks and records. */
		const v6 = (tasks: Task[], trashed: Task[] = [], records: OccurrenceRecord[] = []): string => {
			const base = load(emptyDbText());
			const trash = trashed.length === 0 ? base.trash : new Map([["b1", { batchId: "b1", deletedAt: NOW, tasks: trashed }]]);
			const occurrenceRecords = new Map(records.map((r) => [`${r.taskId}:${r.occurrenceDate}`, r]));
			return oldText({ ...base, tasks: new Map(tasks.map((t) => [t.id, t])), trash, occurrenceRecords }, 6);
		};
		/** The tasks of a file as they are after the upgrade: their day and note. */
		const shown = (d: DbData): string[] => [...d.tasks.values()].map((t) => `${t.id} ${t.scheduled === null ? "no date" : dateSpecWallDate(t.scheduled)} ${t.descriptionNote?.path ?? "no note"}`);
		const days = (d: DbData): string[] => [...d.occurrenceOverrides].map(([id, o]) => `${id} ${o.note?.path ?? "no note"}`);

		it("#221: the note of a repeating task moves to its current day; a plain task keeps its own", () => {
			const r = readOld(v6([makeTask("t1", daily), makeTask("p", { descriptionNote: GYM_NOTE }), makeTask("t2", { recurrence: daily.recurrence })]), NOW);
			expect(r.issues).toEqual([]);
			expect(r.migratedFrom).toBe(6);
			expect([...r.data.occurrenceOverrides]).toEqual([["t1:2026-10-05", { taskId: "t1", occurrenceDate: "2026-10-05", note: GYM_NOTE, modifiedAt: GYM_NOTE.linkedAt }]]);
			expect(r.data.tasks.get("t1")).toEqual(makeTask("t1", { recurrence: daily.recurrence }));
			expect(r.data.tasks.get("p")?.descriptionNote).toEqual(GYM_NOTE);
		});

		it("#221: a trashed repeating task's note moves too", () => {
			const r = readOld(v6([], [makeTask("t1", daily)], [done("2026-10-05")]), NOW);
			expect(days(r.data)).toEqual(["t1:2026-10-06 Gym.md"]);
			expect(r.data.trash.get("b1")?.tasks[0]?.descriptionNote).toBeNull();
		});

		it.each([
			["just before midnight in Berlin", "2026-10-05T21:59:00.000Z", "Europe/Berlin", "2026-10-05"],
			["just after midnight in Berlin, still the day before in UTC", "2026-10-05T22:01:00.000Z", "Europe/Berlin", "2026-10-06"],
			["the same moment in New York", "2026-10-05T22:01:00.000Z", "America/New_York", "2026-10-05"],
			["the same moment in Auckland", "2026-10-05T22:01:00.000Z", "Pacific/Auckland", "2026-10-06"],
			["an unknown zone, read as UTC", "2026-10-05T22:01:00.000Z", "Nowhere/Land", "2026-10-05"],
			["an unreadable clock, the first date of the series", "", "Europe/Berlin", "2026-10-01"],
		])("#221: the day is the current one %s", (_name, now, zone, day) => {
			expect(days(readOld(v6([makeTask("t1", daily)]), now, { ...CALENDAR, zone }).data)).toEqual([`t1:${day} Gym.md`]);
		});

		it("#221: the note of an ended series stays on the last day it had", () => {
			const recurrence = series("2026-10-01", rule(), { kind: "never" }, "2026-10-03T10:00:00.000Z");
			const ended = makeTask("t1", { recurrence, descriptionNote: GYM_NOTE, status: "completed", completedAt: "2026-10-03T10:00:00.000Z" });
			expect(days(readOld(v6([ended]), NOW).data)).toEqual(["t1:2026-10-03 Gym.md"]);
		});

		it("#221: a second load, on another day, changes nothing", () => {
			const first = loadWithIssues(v6([makeTask("t1", daily)], [makeTask("t2", daily)]), NOW).data;
			const again = loadWithIssues(serializeDb(first), "2026-12-24T10:00:00.000Z");
			expect(again.migratedFrom).toBeNull();
			expect(again.issues).toEqual([]);
			expect(serializeDb(again.data)).toBe(serializeDb(first));
		});

		// Gym.md was linked on October 2.
		it.each([
			["the day's note linked earlier", "Day.md", "2026-10-01T06:00:00.000Z", "Gym.md", ['The repeating task "Task t1" had two notes on October 5: "Gym.md" stays linked, the link to "Day.md" was removed.']],
			["the day's note linked later", "Day.md", "2026-10-04T06:00:00.000Z", "Day.md", ['The repeating task "Task t1" had two notes on October 5: "Day.md" stays linked, the link to "Gym.md" was removed.']],
			["the day already has the same note", "Gym.md", "2026-10-01T06:00:00.000Z", "Gym.md", []],
		])("#221: a day that already has a note keeps the one linked last and the issue names the link that went: %s", (_name, path, linkedAt, stays, issues) => {
			const base = load(emptyDbText());
			const own = { taskId: "t1", occurrenceDate: "2026-10-05", note: { path, linkedAt }, modifiedAt: linkedAt };
			const r = readOld(oldText({ ...base, tasks: new Map([["t1", makeTask("t1", daily)]]), occurrenceOverrides: new Map([["t1:2026-10-05", own]]) }), NOW);
			expect(days(r.data)).toEqual([`t1:2026-10-05 ${stays}`]);
			expect(r.issues).toEqual(issues);
		});

		it.each([
			["later than the link", "2026-10-06T08:00:00.000Z", "2026-10-06T08:00:00.000Z"],
			["earlier than the link", "2026-09-30T08:00:00.000Z", GYM_NOTE.linkedAt],
		])("#13: a note left on a repeating task joins the move of its current day, on the date it was moved from, with the later time of the two: moved %s", (_name, movedAt, modifiedAt) => {
			// Oct 6 was moved back to Oct 5, so on Oct 5 it is the current one.
			const own = { ...movedDate("2026-10-06", { kind: "date" as const, date: "2026-10-05" }), modifiedAt: movedAt };
			const r = readOld(oldText({ ...load(emptyDbText()), tasks: new Map([["t1", makeTask("t1", daily)]]), occurrenceOverrides: new Map([["t1:2026-10-06", own]]) }), NOW);
			expect([...r.data.occurrenceOverrides]).toEqual([["t1:2026-10-06", { ...own, note: GYM_NOTE, modifiedAt }]]);
			expect(r.issues).toEqual([]);
		});

		it("#221: opening writes a pre-migration copy first and the task with its note on its current day after, in the file's own zone", async () => {
			const text = v6([makeTask("t1", daily)]);
			const h = harness(text);
			h.clock.set("2026-10-05T10:00:00.000Z");
			await h.store.open();
			const pre = [...h.fs.files].filter(([p]) => p.includes("/pre-migration-"));
			expect(pre.map(([, t]) => t)).toEqual([text]);
			expect(shown(load(h.dbText()))).toEqual(["t1 2026-10-05 Gym.md"]);
		});

		describe("a journal of the older version", () => {
			/** What a damaged file recovers to from a schema 6 snapshot and the changes journaled after it. */
			const recovered = async (task: Task, ops: JournalOp[][]): Promise<DbData> => (await recoveredFrom(v6([task]), ops, NOW)).store.data;
			const put = (t: Task): JournalOp => ({ c: "tasks", id: t.id, v: t });

			it("#221: a note linked after the snapshot moves to the current day", async () => {
				const data = await recovered(makeTask("t1", { recurrence: daily.recurrence }), [[put(makeTask("t1", daily))]]);
				expect(shown(data)).toEqual(["t1 2026-10-05 Gym.md"]);
			});

			it("#221: a note unlinked or changed after the snapshot does not come back", async () => {
				expect(shown(await recovered(makeTask("t1", daily), [[put(makeTask("t1", { recurrence: daily.recurrence }))]]))).toEqual(["t1 2026-10-05 no note"]);
				const other = { ...daily, descriptionNote: { path: "Other.md", linkedAt: "2026-10-01T06:00:00.000Z" } };
				expect(shown(await recovered(makeTask("t1", daily), [[put(makeTask("t1", other))]]))).toEqual(["t1 2026-10-05 Other.md"]);
			});

			it("#221: a completion journaled after the snapshot decides the current day", async () => {
				const record = done("2026-10-05");
				expect(shown(await recovered(makeTask("t1", daily), [[{ c: "occurrenceRecords", id: "t1:2026-10-05", v: record }]]))).toEqual(["t1 2026-10-06 Gym.md", "t1-2026-10-05 2026-10-05 no note"]);
			});
		});

		describe("a link dropped where a file is not simply opened", () => {
			const own = noted("2026-10-05", "Day.md");
			const TOLD = 'The repeating task "Task t1" had two notes on October 5: "Day.md" stays linked, the link to "Gym.md" was removed.';
			/** A text whose repeating task has a note of its own and another on its current day. */
			const twoNotes = () => oldText({ ...load(emptyDbText()), tasks: new Map([["t1", makeTask("t1", daily)]]), occurrenceOverrides: new Map([["t1:2026-10-05", own]]) });
			const told = (h: Harness) => h.events.flatMap((e) => (e.type === "repaired" ? e.issues : []));

			it.each([
				["a snapshot", "snapshots/hourly-20261005T080000000-r-1.cpbase", (h: Harness, path: string) => h.store.restoreSnapshot(path)],
				["a conflict copy", "conflicts/20261005T080000000-r-1.cpbase", (h: Harness, path: string) => h.store.restoreConflict(path)],
			])("#221: restoring %s names it", async (_name, file, restore) => {
				const h = harness();
				h.clock.set(NOW);
				await h.store.open();
				const path = `${BACKUP_ROOT}/db-1/${file}`;
				h.fs.files.set(path, twoNotes());
				await restore(h, path);
				expect(shown(h.store.data)).toEqual(["t1 2026-10-05 Day.md"]);
				expect(told(h)).toEqual([TOLD]);
			});

			it("#221: recovering a damaged file names it", async () => {
				const h = harness(null);
				h.clock.set(NOW);
				h.fs.files.set(DB_PATH, emptyDbText().slice(0, 200));
				h.fs.files.set(`${BACKUP_ROOT}/db-1/snapshots/hourly-20261005T080000000-r-000000000000.cpbase`, twoNotes());
				await h.store.open();
				expect(h.store.readOnlyState).toMatchObject({ reason: "damaged" });
				expect(shown(h.store.data)).toEqual(["t1 2026-10-05 Day.md"]);
				expect(told(h)).toEqual([TOLD]);
				await h.store.restoreRecovered();
				expect(told(h)).toEqual([TOLD]);
			});
		});

		it("#221: changes made after the migration are replayed on the migrated file", async () => {
			const h = harness(v6([makeTask("t1", daily)]));
			h.clock.set("2026-10-05T10:00:00.000Z");
			await h.store.open();
			h.addTask(makeTask("new"));
			await h.saveNow();
			h.fs.files.set(DB_PATH, h.dbText().slice(0, 200));
			const again = h.newStore();
			await again.open();
			expect(shown(again.data)).toEqual(["t1 2026-10-05 Gym.md", "new no date no note"]);
		});
	});

	it.each([
		["#13: a build of schema 7 finds a schema 8 file newer, so it opens it read-only and keeps the moved dates", 7],
		["a build of schema 8 finds a schema 9 file newer, so it opens it read-only and keeps the calendar links", 8],
	])("%s", (_name, build) => {
		const parsed = parseDbText(frozenText(build + 1));
		if (!parsed.ok) throw new Error("fixture unreadable");
		expect(planMigration(parsed.raw.schemaVersion as number, MIGRATIONS.filter((m) => m.from < build), build)).toEqual({ kind: "newer", version: build + 1 });
	});

	describe("v7 to v8", () => {
		const timedRule = rule({ time: "07:00", tz: "Europe/Berlin" });
		const later = rule({ time: "18:00", tz: "Europe/Berlin" });
		const at = (local: string) => ({ kind: "datetime" as const, local, tz: "Europe/Berlin" });
		const data = (): DbData => {
			const of = (id: string, recurrence: Task["recurrence"]) => makeTask(id, { recurrence });
			const records = [done("2026-10-01"), done("2026-10-03"), skipped("2026-10-04"), done("2026-10-01", "2026-10-01", "plain"), done("2026-10-01", "2026-10-01", "allday"), done("2026-10-01", "2026-10-01", "trashed"), done("2026-10-01", "2026-10-01", "gone")];
			const live = [of("t1", series("2026-10-01", [["2026-10-01", timedRule], ["2026-10-03", later]])), of("plain", null), of("allday", series("2026-10-01", rule()))];
			return {
				...load(emptyDbText()),
				tasks: new Map(live.map((t) => [t.id, t])),
				trash: new Map([["b1", { batchId: "b1", deletedAt: NOW, tasks: [of("trashed", series("2026-10-01", timedRule))] }]]),
				occurrenceRecords: new Map(records.map((x) => [`${x.taskId}:${x.occurrenceDate}`, x])),
			};
		};
		const v7 = () => oldText(data(), 7);
		const FILLED = {
			"t1:2026-10-01": at("2026-10-01T07:00"),
			"t1:2026-10-03": at("2026-10-03T18:00"),
			"t1:2026-10-04": at("2026-10-04T18:00"),
			"trashed:2026-10-01": at("2026-10-01T07:00"),
		};
		const filled = (d: DbData) => Object.fromEntries([...d.occurrenceRecords].flatMap(([id, x]) => (x.due === undefined ? [] : [[id, x.due]])));

		it("#13: a done or skipped day keeps the time its rule gave it then, in the Trash too; an all-day one, one of a task that no longer repeats and one without a task need none", () => {
			const r = readOld(v7(), NOW);
			expect(r.issues).toEqual([]);
			expect(filled(r.data)).toEqual(FILLED);
			expect(r.data.occurrenceRecords.size).toBe(7);
		});

		it("#13: a schema 8 file is taken as it is: a day without a time stays all day", () => {
			expect(filled(readOld(oldText(data())).data)).toEqual({});
		});

		it("#13: a damaged file recovered from a schema 7 snapshot and its journal has the times too, also of a day done after the snapshot", async () => {
			const h = await recoveredFrom(v7(), [[{ c: "occurrenceRecords", id: "t1:2026-10-05", v: done("2026-10-05") }]], NOW);
			const dueOf = (id: string) => h.store.data.tasks.get(id)?.scheduled;
			expect(["t1-2026-10-01", "t1-2026-10-03", "t1-2026-10-05", "allday-2026-10-01"].map(dueOf)).toEqual([at("2026-10-01T07:00"), at("2026-10-03T18:00"), at("2026-10-05T18:00"), day("2026-10-01")]);
			expect(h.store.data.trash.get("b1")?.tasks.find((t) => t.id === "trashed-2026-10-01")?.scheduled).toEqual(at("2026-10-01T07:00"));
		});
	});

	describe.each([
		{ from: 4, collection: "syncLinks", link: { kind: "list", logwellId: "inbox" } },
		// A sync tool that merges text can put links under the header of an older build.
		{ from: 8, collection: "calendarLinks", link: { taskId: "t1" } },
	])("the step from v$from", ({ from, collection, link }) => {
		const step = MIGRATIONS.find((m) => m.from === from)!;

		it(`adds an empty ${collection} collection and changes nothing else`, () => {
			const parsed = parseDbText(frozenText(from));
			if (!parsed.ok) throw new Error("fixture unreadable");
			expect(runMigrations(parsed.raw, [step])).toEqual({ ...parsed.raw, schemaVersion: from + 1, [collection]: [] });
		});

		it("is idempotent and keeps existing links", () => {
			const raw = { schemaVersion: from, tasks: [], [collection]: [link] };
			const once = runMigrations(raw, [step]);
			expect(once).toEqual({ ...raw, schemaVersion: from + 1 });
			expect(runMigrations({ ...once, schemaVersion: from }, [step])).toEqual(once);
		});
	});
});

describe("migration runner", () => {
	const steps: Migration[] = [
		{ from: 1, describe: "add field a", migrate: (raw) => ({ ...raw, a: true }) },
		{ from: 2, describe: "rename a to b", migrate: ({ a, ...raw }) => ({ ...raw, b: a }) },
	];

	it("plans steps in order up to the target", () => {
		const plan = planMigration(1, steps, 3);
		expect(plan.kind).toBe("migrate");
		if (plan.kind !== "migrate") return;
		expect(plan.steps.map((s) => s.from)).toEqual([1, 2]);
		expect(runMigrations({ schemaVersion: 1 }, plan.steps)).toEqual({ schemaVersion: 3, b: true });
	});

	it("reports newer, current and missing steps", () => {
		expect(planMigration(4, steps, 3)).toEqual({ kind: "newer", version: 4 });
		expect(planMigration(3, steps, 3)).toEqual({ kind: "current" });
		expect(planMigration(1, [steps[1]!], 3).kind).toBe("unsupported");
	});

	it("backs up the file before writing the migrated version", async () => {
		const v0 = atSchema(frozenText(1), 0);
		const toV1: Migration = {
			from: 0,
			describe: "test step",
			migrate: (raw) => ({ ...raw, tags: [...(raw.tags as object[]), { key: "migrated", displayName: "migrated", createdAt: "x", modifiedAt: "x" }] }),
		};
		const h = harness(v0, [toV1, ...MIGRATIONS]);
		await h.store.open();
		expect(h.events.find((e) => e.type === "migrated")).toEqual({ type: "migrated", from: 0, to: CURRENT_SCHEMA_VERSION, leftOut: [] });
		const pre = (await h.fs.list(SNAPSHOTS)).find((p) => p.includes("/pre-migration-"));
		expect(pre).toBeDefined();
		expect(h.fs.files.get(pre!)).toBe(v0);
		const out = h.fs.files.get(DB_PATH) ?? "";
		expect(out).toContain(`"schemaVersion":${CURRENT_SCHEMA_VERSION}`);
		expect(out).toContain('"key":"migrated"');
	});
});

describe("a yearly rule in the file", () => {
	it("#12: clears weekdays and a day of the month on a yearly rule, with an issue", () => {
		const raw = {
			format: "checkpoint-db",
			schemaVersion: CURRENT_SCHEMA_VERSION,
			dbId: "db-1",
			revision: "r-000000000001",
			categories: [inboxCategory(NOW)],
			tasks: [
				{
					id: "t1",
					title: "Renew passport",
					categoryId: "inbox",
					status: "open",
					sortKey: "V",
					createdAt: NOW,
					modifiedAt: NOW,
					recurrence: {
						anchor: "2026-03-14",
						versions: [
							{
								effectiveFrom: "2026-03-14",
								rule: { freq: "yearly", interval: 1, weekdays: ["MO"], monthly: { kind: "day", day: 3 }, afterCompletion: false, time: null, tz: null },
							},
						],
						end: { kind: "never" },
						endedAt: null,
					},
				},
			],
		};
		const { data, issues } = validateDb(raw, NOW);
		const rule = data.tasks.get("t1")?.recurrence?.versions[0]?.rule;
		expect(rule?.freq).toBe("yearly");
		expect(rule?.weekdays).toBeNull();
		expect(rule?.monthly).toBeNull();
		expect(issues).toHaveLength(2);
	});
});
