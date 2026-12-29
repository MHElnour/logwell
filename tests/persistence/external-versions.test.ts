import { describe, expect, it } from "vitest";
import type { OccurrenceRecord, Recurrence, Section, SyncLink, Task } from "../../src/domain/types";
import { SNAPSHOT_INTERVAL_MS } from "../../src/persistence/backups";
import { applyOps, journalLine, parseJournal } from "../../src/persistence/journal";
import { CURRENT_SCHEMA_VERSION, type DbData, HISTORY_LIMIT, UNLINKED_SCHEMA_VERSION } from "../../src/persistence/schema";
import { movedDate, noted } from "../domain/recurrence-fixtures";
import { asSchema6, asSchema8, atSchema, BACKUP_ROOT, DB_PATH, descendant, descendants, emptyDbText, frozenText, type Harness, harness, interceptWrite, JOURNAL_PATH, load, makeCalendarLink, makeTask } from "./fixtures";

// A file an older device wrote, arriving through sync or git (applyExternal), is migrated and announced. When memory
// holds data that the older schema cannot hold, a conflict copy keeps it first: one row per such kind of data.

type OlderVersion = 2 | 3 | 4 | 5 | 6 | 7;

/** A descendant of `base` as a device of `version` writes it: without what that schema cannot hold. */
function asOlder(version: OlderVersion, base: string, revision: string): string {
	const strip = (d: DbData): DbData => {
		const tasks = new Map<string, Task>();
		for (const [id, t] of d.tasks) {
			if (version === 5 && t.recurrence?.versions.some((v) => v.rule.freq === "yearly")) continue;
			tasks.set(id, { ...t, ...(version === 2 ? { sectionId: null } : {}), ...(version === 3 ? { recurrence: null } : {}) });
		}
		return {
			...d,
			tasks,
			calendarLinks: new Map(),
			...(version === 2 ? { sections: new Map() } : {}),
			...(version === 3 ? { occurrenceRecords: new Map() } : {}),
			...(version === 4 ? { syncLinks: new Map() } : {}),
			...(version === 6 || version === 7 ? { occurrenceOverrides: new Map() } : {}),
		};
	};
	const written = asSchema8(descendant(base, strip, revision));
	if (version === 6) return asSchema6(written);
	const text = atSchema(written, version);
	// Schema 4 has no syncLinks collection at all.
	return version === 4 ? text.replace(',\n"syncLinks":[]\n}\n', "\n}\n") : text;
}

const NOW = "2026-10-05T10:00:00.000Z";
const section: Section = { id: "sec-1", categoryId: "inbox", name: "Triage", nameKey: "triage", sortKey: "a", createdAt: NOW, modifiedAt: NOW };
const daily: Recurrence = {
	anchor: "2026-10-01",
	versions: [{ effectiveFrom: "2026-10-01", rule: { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } }],
	end: { kind: "never" },
	endedAt: null,
};
const yearly: Recurrence = {
	anchor: "2026-03-14",
	versions: [{ effectiveFrom: "2026-03-14", rule: { freq: "yearly", interval: 2, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } }],
	end: { kind: "never" },
	endedAt: null,
};
const record: OccurrenceRecord = { taskId: "t1", occurrenceDate: "2026-10-01", status: "done", resolvedAt: NOW, auto: false, completedOn: "2026-10-01" };
const listLink: SyncLink = {
	kind: "list",
	logwellId: "inbox",
	ttId: "inbox118000001",
	ttProjectId: null,
	etag: null,
	base: {},
	noteBySync: false,
	lastPulledAt: NOW,
	modifiedAt: NOW,
};

function addSection(h: Harness): void {
	h.store.commit({ ...h.store.data, sections: new Map([[section.id, section]]) }, [{ c: "sections", id: section.id, v: section }]);
}

/** An older file arriving while memory holds what `seed` puts there. */
async function arriving(version: OlderVersion, seed: (h: Harness) => void, older = (base: string) => asOlder(version, base, "r-old-remote")): Promise<Harness> {
	const h = harness();
	await h.store.open();
	seed(h);
	await h.saveNow();
	h.fs.files.set(DB_PATH, older(h.dbText()));
	h.events.length = 0;
	await h.store.handleExternalChange();
	return h;
}

describe("a file from an older schema arriving externally", () => {
	it("is migrated and announced, with no conflict, when memory holds nothing that schema cannot hold", async () => {
		const h = await arriving(2, (h) => h.addTask(makeTask("t0")));
		expect(h.events).toContainEqual({ type: "migrated", from: 2, to: UNLINKED_SCHEMA_VERSION });
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);
		expect(h.store.data.meta.schemaVersion).toBe(UNLINKED_SCHEMA_VERSION);
		expect(h.store.readOnlyState).toBeNull();
	});

	const older = (base: string): string => asOlder(7, base, "r-old-remote");
	it.each<{ name: string; load: () => Promise<Harness>; to?: number }>([
		{
			name: "arrives after a quit that was cancelled",
			load: async () => {
				const h = harness();
				await h.store.open();
				await h.store.flushBeforeQuit();
				h.fs.files.set(DB_PATH, older(h.dbText()));
				await h.store.handleExternalChange();
				return h;
			},
		},
		{
			name: "is opened during a quit that is cancelled",
			load: async () => {
				const h = harness(older(emptyDbText()));
				await Promise.all([h.store.open(), h.store.flushBeforeQuit()]);
				return h;
			},
		},
		{
			name: "arrives while the file cannot be written",
			load: async () => {
				const h = harness();
				await h.store.open();
				h.fs.files.set(DB_PATH, older(h.dbText()));
				h.fs.failNextWrite((p) => p === DB_PATH);
				await h.store.handleExternalChange();
				return h;
			},
		},
		{
			name: "arrives while the file cannot be written, and a task is linked to a calendar before the next try",
			load: async () => {
				const h = harness();
				await h.store.open();
				h.addTask(makeTask("linked"));
				await h.saveNow();
				h.fs.files.set(DB_PATH, older(h.dbText()));
				h.fs.failNextWrite((p) => p === DB_PATH);
				await h.store.handleExternalChange();
				h.setCalendarLinks([makeCalendarLink("linked")]);
				return h;
			},
			to: CURRENT_SCHEMA_VERSION,
		},
	])("#348: a v7 file $name: its upgrade is told once, when the file and the backup are written", async ({ load, to = UNLINKED_SCHEMA_VERSION }) => {
		const h = await load();
		const upgrades = () => h.events.filter((e) => e.type === "migrated");
		const before = h.dbText();
		expect(before).toContain('"schemaVersion":7,');
		expect(upgrades()).toEqual([]);
		for (const id of ["next", "last"]) {
			h.addTask(makeTask(id));
			await h.saveNow();
			expect(h.dbText()).toContain(`"schemaVersion":${to},`);
			expect([...h.fs.files].filter(([p]) => p.includes("/pre-migration-")).map(([, text]) => text)).toContain(before);
			expect(upgrades()).toEqual([{ type: "migrated", from: 7, to }]);
		}
		await h.store.close();
		h.store = h.newStore();
		await h.store.open();
		expect(upgrades()).toHaveLength(1);
	});

	it("#348: a v7 file that arrives after a quit that was cancelled, and a v8 file after it: no upgrade is told, since the v7 file was never written over", async () => {
		const h = harness();
		await h.store.open();
		await h.store.flushBeforeQuit();
		const v7 = older(h.dbText());
		for (const text of [v7, descendant(v7, (d) => d, "r-upgraded-there")]) {
			h.fs.files.set(DB_PATH, text);
			await h.store.handleExternalChange();
		}
		h.addTask(makeTask("next"));
		await h.saveNow();
		expect(load(h.dbText()).tasks.has("next")).toBe(true);
		expect(h.events.filter((e) => e.type === "migrated")).toEqual([]);
	});

	it.each<[version: OlderVersion, held: string, seed: (h: Harness) => void, inCopy: string | null, after: (h: Harness) => void, older?: (base: string) => string]>([
		[2, "a section", addSection, '"name":"Triage"', (h) => expect(h.store.data.sections.size).toBe(0)],
		[
			2,
			"a task with a sectionId",
			(h) => {
				addSection(h);
				h.addTask(makeTask("t1", { sectionId: section.id }));
			},
			null,
			() => undefined,
		],
		[3, "a repeating task", (h) => h.addTask(makeTask("t1", { recurrence: daily })), '"anchor":"2026-10-01"', (h) => expect(h.store.data.tasks.get("t1")?.recurrence).toBeNull()],
		[
			3,
			"an occurrence record",
			(h) => {
				h.addTask(makeTask("t1"));
				h.store.commit({ ...h.store.data, occurrenceRecords: new Map([["t1:2026-10-01", record]]) }, [{ c: "occurrenceRecords", id: "t1:2026-10-01", v: record }]);
			},
			null,
			() => undefined,
		],
		[
			4,
			"a sync link",
			(h) => h.store.commit({ ...h.store.data, syncLinks: new Map([["list:inbox", listLink]]) }, [{ c: "syncLinks", id: "list:inbox", v: listLink }]),
			'"ttId":"inbox118000001"',
			(h) => {
				expect(h.store.data.syncLinks.size).toBe(0);
				expect(h.store.readOnlyState).toBeNull();
			},
		],
		[5, "a yearly repeat (#12)", (h) => h.addTask(makeTask("y1", { title: "Renew passport", recurrence: yearly })), '"freq":"yearly"', (h) => expect(h.store.data.tasks.has("y1")).toBe(false)],
		[
			5,
			"a yearly repeat in the Trash (#12)",
			(h) => {
				const entry = { batchId: "b1", deletedAt: NOW, tasks: [makeTask("y2", { title: "Renew passport", recurrence: yearly })] };
				h.store.commit({ ...h.store.data, trash: new Map([["b1", entry]]) }, [{ c: "trash", id: "b1", v: entry }]);
			},
			'"freq":"yearly"',
			() => undefined,
			(base) => atSchema(descendant(base, (d) => ({ ...d, trash: new Map() }), "r-old-remote"), 5),
		],
		[
			6,
			"the note of a day (#221)",
			(h) => {
				h.addTask(makeTask("t1", { recurrence: daily }));
				h.store.commit({ ...h.store.data, occurrenceOverrides: new Map([["t1:2026-10-01", noted("2026-10-01", "Gym.md")]]) }, [{ c: "occurrenceOverrides", id: "t1:2026-10-01", v: noted("2026-10-01", "Gym.md") }]);
			},
			'"path":"Gym.md"',
			(h) => expect(h.store.data.occurrenceOverrides.size).toBe(0),
		],
		[
			7,
			"a moved date (#13)",
			(h) => {
				h.addTask(makeTask("t1", { recurrence: daily }));
				const own = movedDate("2026-10-06", "2026-10-09");
				h.store.commit({ ...h.store.data, occurrenceOverrides: new Map([["t1:2026-10-06", own]]) }, [{ c: "occurrenceOverrides", id: "t1:2026-10-06", v: own }]);
			},
			'"movedTo":{"date":"2026-10-09","kind":"date"}',
			(h) => expect(h.store.data.occurrenceOverrides.size).toBe(0),
		],
		[7, "a calendar link", (h) => h.setCalendarLinks([makeCalendarLink("t1")]), '"event":"t1.ics"', (h) => expect(h.store.data.calendarLinks.size).toBe(0)],
	])("a v%i file keeps a conflict copy first when memory holds %s", async (version, _held, seed, inCopy, after, older) => {
		const h = await arriving(version, seed, older);
		const conflict = h.events.find((e) => e.type === "conflict");
		if (conflict?.type !== "conflict") throw new Error("no conflict event");
		if (inCopy !== null) expect(h.fs.files.get(conflict.path)).toContain(inCopy);
		expect(h.events).toContainEqual({ type: "migrated", from: version, to: UNLINKED_SCHEMA_VERSION });
		after(h);
	});

	it.each([
		{ name: "while Logwell is closed", damagedFirst: false, open: false },
		{ name: "after a damaged file it was opened on", damagedFirst: true, open: true },
		{ name: "after a damaged file it was opened on, while Logwell is closed", damagedFirst: true, open: false },
	])("#348: a v7 file that goes on from ours without a moved date, $name: the date is in the copy, told once", async ({ damagedFirst, open }) => {
		const h = harness();
		const reopen = async (): Promise<void> => {
			await h.store.close();
			h.store = h.newStore();
			h.events.length = 0;
			await h.store.open();
		};
		await h.store.open();
		h.addTask(makeTask("t1", { recurrence: daily }));
		const own = movedDate("2026-10-06", "2026-10-09");
		h.store.commit({ ...h.store.data, occurrenceOverrides: new Map([["t1:2026-10-06", own]]) }, [{ c: "occurrenceOverrides", id: "t1:2026-10-06", v: own }]);
		await h.saveNow();
		await h.store.close();
		const older = asOlder(7, h.dbText(), "r-old-remote");
		if (damagedFirst) {
			h.fs.files.set(DB_PATH, older.slice(0, 200));
			await reopen();
		}
		h.fs.files.set(DB_PATH, older);
		await (open ? h.store.handleExternalChange() : reopen());
		const copies = h.events.flatMap((e) => (e.type === "lost-revision" || e.type === "conflict" ? [e.path] : []));
		expect(copies).toHaveLength(1);
		expect(load(h.fs.files.get(copies[0]!)!).occurrenceOverrides.get("t1:2026-10-06")).toEqual(own);
		await reopen();
		expect(h.events.some((e) => e.type === "lost-revision")).toBe(false);
	});

	it("#348: a v7 file that goes on from ours, where a moved date was moved back, and only a full copy from before that is left: nothing is told", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1", { recurrence: daily }));
		const own = movedDate("2026-10-06", "2026-10-09");
		h.store.commit({ ...h.store.data, occurrenceOverrides: new Map([["t1:2026-10-06", own]]) }, [{ c: "occurrenceOverrides", id: "t1:2026-10-06", v: own }]);
		await h.saveNow();
		h.clock.advance(SNAPSHOT_INTERVAL_MS);
		h.addTask(makeTask("t2"));
		await h.saveNow();
		const { revision } = h.store.data.meta;
		h.store.commit({ ...h.store.data, occurrenceOverrides: new Map() }, [{ c: "occurrenceOverrides", id: "t1:2026-10-06", v: null }]);
		await h.saveNow();
		await h.store.close();
		h.fs.files.set(JOURNAL_PATH, parseJournal(h.fs.files.get(JOURNAL_PATH)!).map((e) => journalLine({ ...e, base: null, ops: [] })).join(""));
		expect([...h.fs.files.keys()].some((p) => p.endsWith(`~${revision}.cpbase`))).toBe(true);
		h.fs.files.set(DB_PATH, asOlder(7, h.dbText(), "r-old-remote"));
		h.store = h.newStore();
		h.events.length = 0;
		await h.store.open();
		expect(h.events.filter((e) => e.type === "lost-revision")).toEqual([]);
	});

	it("#348: Restore backup of a v7 copy that goes on from ours without a moved date: the date is in the copy, told once", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1", { recurrence: daily }));
		const own = movedDate("2026-10-06", "2026-10-09");
		h.store.commit({ ...h.store.data, occurrenceOverrides: new Map([["t1:2026-10-06", own]]) }, [{ c: "occurrenceOverrides", id: "t1:2026-10-06", v: own }]);
		await h.saveNow();
		await h.store.close();
		h.clock.advance(60_000);
		const older = asOlder(7, h.dbText(), "r-old-remote");
		const stamp = h.clock.now().toISOString().replace(/[-:.]/gu, "");
		h.fs.files.set(`${BACKUP_ROOT}/db-1/snapshots/hourly-${stamp}~${stamp}~r-old-remote.cpbase`, older);
		h.fs.files.set(DB_PATH, older.slice(0, -20));
		h.store = h.newStore();
		await h.store.open();
		expect(h.store.data.meta.revision).toBe("r-old-remote");
		h.events.length = 0;
		await h.store.restoreRecovered();
		const copies = h.events.flatMap((e) => (e.type === "lost-revision" ? [e.path] : []));
		expect(copies).toHaveLength(1);
		expect(load(h.fs.files.get(copies[0]!)!).occurrenceOverrides.get("t1:2026-10-06")).toEqual(own);
	});

	it("#348: a v7 file that goes on from ours without a moved date, and only the journal still has the date: it is in a copy of that file, told once", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1", { recurrence: daily }));
		const own = movedDate("2026-10-06", "2026-10-09");
		h.store.commit({ ...h.store.data, occurrenceOverrides: new Map([["t1:2026-10-06", own]]) }, [{ c: "occurrenceOverrides", id: "t1:2026-10-06", v: own }]);
		await h.saveNow();
		await h.store.close();
		const noted = { taskId: "t1", occurrenceDate: "2026-10-06", note: { path: "Notes/Day.md", linkedAt: "2026-10-02T09:00:00.000Z" }, modifiedAt: "2026-10-02T09:00:00.000Z" };
		const older = asOlder(7, h.dbText(), "r-old-remote").replace('"occurrenceOverrides":[]', `"occurrenceOverrides":[${JSON.stringify(noted)}]`);
		for (const path of [...h.fs.files.keys()]) if (path.startsWith(`${BACKUP_ROOT}/`) && path.endsWith(".cpbase")) h.fs.files.delete(path);
		h.fs.files.set(DB_PATH, older);
		h.events.length = 0;
		h.store = h.newStore();
		await h.store.open();
		const [lost, ...more] = h.events.filter((e) => e.type === "lost-revision");
		expect(more).toEqual([]);
		expect(lost).toMatchObject({ partial: true });
		expect(load(h.fs.files.get(lost!.path!)!).occurrenceOverrides.get("t1:2026-10-06")).toEqual({ ...noted, movedTo: own.movedTo });
		await h.store.close();
		h.events.length = 0;
		await h.newStore().open();
		expect(h.events.map((e) => e.type)).toEqual(["loaded"]);
	});

	const UPGRADED: { name: string; edit?: "with the upgrade" | "after it"; from?: string; told: string[][] }[] = [
		{ name: "nothing is told", told: [] },
		{ name: "an edit made since then is told, once", edit: "after it", told: [["mine", "t1"]] },
		{ name: "an edit saved with the upgrade is told, once", edit: "with the upgrade", told: [["mine", "t1"]] },
		{ name: "when it goes on from an older one, that is told, once", from: "r-made", told: [["t1"]] },
	];
	it.each(UPGRADED.flatMap((c) => [true, false].map((open) => ({ ...c, open, state: open ? "open" : "closed" }))))(
		"#348: a v7 file was upgraded here, and a device with version 0.5.0 goes on from the file as it was, while Logwell is $state: $name",
		async ({ edit, from = "r-before", told, open }) => {
			const timed: Recurrence = { ...daily, versions: [{ effectiveFrom: "2026-10-01", rule: { ...daily.versions[0]!.rule, time: "09:00", tz: "Europe/Berlin" } }] };
			const before = asOlder(7, descendant(emptyDbText(), (d) => ({ ...d, tasks: new Map([["t1", makeTask("t1", { recurrence: timed })]]), occurrenceRecords: new Map([["t1:2026-10-01", record]]) }), "r-made"), "r-before");
			// Changed as text, since loading it would upgrade it.
			const theirs = before.replace('"revision":"r-before"', '"revision":"r-theirs"').replace('"r-made"]', from === "r-made" ? '"r-made"]' : '"r-made","r-before"]').replace('"title":"Task t1"', '"title":"Renamed there"');
			const h = harness(before);
			if (edit === "with the upgrade") interceptWrite(h, (p) => p.includes("/pre-migration-"), () => h.addTask(makeTask("mine")), 1);
			await h.store.open();
			expect(load(h.dbText()).tasks.has("mine")).toBe(edit === "with the upgrade");
			expect(h.store.data.occurrenceRecords.get("t1:2026-10-01")?.due).toBeDefined();
			// Another device can have upgraded another version since, and share the backup folder.
			h.clock.advance(1000);
			await h.store.backupStore!.writeSnapshot("pre-migration", asOlder(7, emptyDbText(), "r-elsewhere"));
			if (edit === "after it") {
				h.addTask(makeTask("mine"));
				await h.saveNow();
			}
			const copies = (): string[][] => h.events.flatMap((e) => (e.type === "lost-revision" || e.type === "conflict" ? [[...load(h.fs.files.get(e.path!)!).tasks.keys()].sort()] : []));
			const reopen = async (): Promise<void> => {
				await h.store.close();
				h.store = h.newStore();
				h.events.length = 0;
				await h.store.open();
			};
			if (!open) await h.store.close();
			h.fs.files.set(DB_PATH, theirs);
			h.events.length = 0;
			await (open ? h.store.handleExternalChange() : reopen());
			expect(copies()).toEqual(told);
			expect(h.store.data.tasks.get("t1")?.title).toBe("Renamed there");
			await reopen();
			expect(copies()).toEqual([]);
		},
	);

	it("an ordinary current-schema descendant still fast-forwards with no conflict and no notice", async () => {
		const h = harness();
		await h.store.open();
		addSection(h);
		await h.saveNow();
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => applyOps(d, []), "r-cur-remote"));
		h.events.length = 0;
		await h.store.handleExternalChange();
		expect(h.events.some((e) => e.type === "conflict" || e.type === "migrated")).toBe(false);
	});
});

describe("a schema 8 file arriving while memory is at schema 9", () => {
	const LINK = makeCalendarLink("t1");
	const unlinked = (d: DbData): DbData => ({ ...d, calendarLinks: new Map() });

	/** A saved database that held `LINK` (and holds `now` at the end), with the text of the file from before it. */
	async function atSchema9(now = [LINK]): Promise<{ h: Harness; before: string }> {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		await h.saveNow();
		const before = h.dbText();
		h.setCalendarLinks([LINK]);
		await h.saveNow();
		h.setCalendarLinks(now);
		await h.saveNow();
		h.events.length = 0;
		return { h, before };
	}
	const arrive = async (h: Harness, text: string): Promise<string[]> => {
		h.fs.files.set(DB_PATH, text);
		await h.store.handleExternalChange();
		return h.events.flatMap((e) => (e.type === "conflict" ? [h.fs.files.get(e.path)!] : []));
	};

	const FILES: [name: string, file: (ours: string, before: string) => string][] = [
		["a descendant of ours", (ours) => asSchema8(descendant(ours, unlinked, "r-remote"))],
		["a fork from before the link", (_ours, before) => descendant(before, (d) => d, "r-fork")],
		["a file whose lineage no longer shows ours", (ours) => descendants(asSchema8(descendant(ours, unlinked, "r-remote")), HISTORY_LIMIT + 10, "far")],
		["our own file from before the link", (_ours, before) => before],
		["another database", () => emptyDbText("db-2", "r-other")],
	];

	it.each(FILES.flatMap(([name, file]) => [[name, "nothing unsaved", file, false] as const, [name, "an unsaved edit", file, true] as const]))("%s, with %s: the links are kept in a conflict copy and the file is taken", async (name, _edit, file, pending) => {
		const { h, before } = await atSchema9();
		const text = file(h.dbText(), before);
		if (pending) h.addTask(makeTask("unsaved"));
		const copies = await arrive(h, text);
		expect(copies).toHaveLength(1);
		const copy = load(copies[0]!);
		expect([...copy.calendarLinks.values()]).toEqual([LINK]);
		expect(copy.meta.schemaVersion).toBe(9);
		expect(copy.tasks.has("unsaved")).toBe(pending);
		expect(h.store.data.meta.revision).toBe(load(text).meta.revision);
		expect(h.store.data.calendarLinks.size).toBe(0);
		expect(h.store.readOnlyState).toBeNull();
		expect(h.events.some((e) => e.type === "migrated" || e.type === "repaired")).toBe(false);
		expect(h.dbText()).toBe(text);
		// The copy was announced: the next open does not report the same version as lost.
		await h.newStore().open();
		expect(h.events.some((e) => e.type === "lost-revision")).toBe(false);
		expect(await h.store.listConflicts()).toHaveLength(name === "another database" ? 0 : 1);
	});

	it("takes a descendant with no conflict copy when no link is left", async () => {
		const { h } = await atSchema9([]);
		expect(h.store.data.meta.schemaVersion).toBe(9);
		expect(await arrive(h, asSchema8(descendant(h.dbText(), unlinked, "r-remote")))).toEqual([]);
		expect(h.store.data.meta).toMatchObject({ revision: "r-remote", schemaVersion: 8 });
	});

	it("keeps the links of the state that was open when a damaged file came between", async () => {
		const { h, before } = await atSchema9();
		await arrive(h, h.dbText().slice(0, 200));
		expect(h.store.readOnlyState?.reason).toBe("damaged");
		const copies = await arrive(h, before);
		expect([...load(copies[0]!).calendarLinks.values()]).toEqual([LINK]);
		expect(h.store.readOnlyState).toBeNull();
	});

	it("keeps the copy with the backups of its own database when a newer file of another one was open", async () => {
		const { h } = await atSchema9();
		const newer = descendant(emptyDbText("db-2", "r-other"), (d) => ({ ...d, calendarLinks: new Map([["t1", LINK]]) }), "r-newer");
		expect(await arrive(h, atSchema(newer, 10))).toEqual([]);
		expect(await arrive(h, emptyDbText("db-2", "r-other"))).toHaveLength(1);
		expect((await h.store.listConflicts()).map((c) => c.path)).toEqual(h.events.flatMap((e) => (e.type === "conflict" ? [e.path] : [])));
	});

	it("is taken and writable when it replaces a newer file that was shown read-only", async () => {
		const h = harness(atSchema(frozenText(9), 10));
		await h.store.open();
		const copies = await arrive(h, frozenText(8));
		expect(copies).toHaveLength(1);
		expect(copies[0]).toContain('"calendar":"c-4d1f9a2b7c60"');
		expect(h.store.readOnlyState).toBeNull();
		expect(h.store.data.calendarLinks.size).toBe(0);
	});
});
