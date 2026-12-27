import { describe, expect, it } from "vitest";
import { BackupStore, DAILY_KEEP, DEVICE_KEEP, SNAPSHOT_INTERVAL_MS, SNAPSHOT_KEEP } from "../../src/persistence/backups";
import { collectionsOf } from "../../src/persistence/schema";
import { readHeader, revisionOf } from "../../src/persistence/serializer";
import { FakeClock } from "../helpers";
import { BACKUP_ROOT, descendant, descendants, emptyDbText, harness, type Harness, interceptWrite, JOURNAL_PATH, load, makeTask, OLD_JOURNAL_PATH, OWN_FILES, withTask } from "./fixtures";
import { MemoryFileGateway } from "./memoryGateway";

// The backup folder when a sync tool carries it: other devices write and delete files there, and the edits saved on
// this device must still be recoverable here (issue 315).

const ROOT = `${BACKUP_ROOT}/db-1`;
const SNAPSHOTS = `${ROOT}/snapshots/`;

/** Saves each task on its own, a minute apart. */
async function save(h: Harness, ...ids: string[]): Promise<void> {
	for (const id of ids) {
		h.addTask(makeTask(id));
		await h.saveNow();
		h.clock.advance(60_000);
	}
}

/** Saves one task an hour, so every save takes a snapshot. */
async function saveHourly(h: Harness, prefix: string, hours: number): Promise<void> {
	for (let i = 0; i < hours; i++) {
		h.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(h, `${prefix}${i}`);
	}
}

/** Ends the session and starts a new one on what the files hold then. */
async function reopen(h: Harness): Promise<void> {
	h.store = h.newStore();
	h.events.length = 0;
	await h.store.open();
}

/** The files `h` holds under a path. */
const filesUnder = (h: Harness, prefix: string): [string, string][] => [...h.fs.files].filter(([p]) => p.startsWith(prefix)).sort();
const ownBases = (h: Harness): string[] => filesUnder(h, OWN_FILES).map(([p]) => p).filter((p) => p !== JOURNAL_PATH);
const removeUnder = (h: Harness, prefix: string): void => {
	for (const [p] of filesUnder(h, prefix)) h.fs.files.delete(p);
};

/** The tasks in each copy the user was told about. */
const announced = (h: Harness): string[][] =>
	h.events.flatMap((e) => ((e.type === "conflict" || e.type === "lost-revision") ? [e.path === null ? [] : [...load(h.fs.files.get(e.path)!).tasks.keys()].sort()] : []));

const damaged = (text: string): string => `<<<<<<< HEAD\n${text}`;

/** How a version of another device reaches the database file. */
const ARRIVALS = ["file replaced", "file damaged, then valid"] as const;
type Arrival = (typeof ARRIVALS)[number];

async function arrive(h: Harness, text: string, arrival: Arrival, open: boolean): Promise<void> {
	h.events.length = 0;
	if (arrival === "file damaged, then valid") {
		h.fs.files.set(h.dbPath, damaged(text));
		await (open ? h.store.handleExternalChange() : reopen(h));
		expect(h.store.readOnlyState?.reason).toBe("damaged");
		open = true;
	}
	h.fs.files.set(h.dbPath, text);
	await (open ? h.store.handleExternalChange() : reopen(h));
	expect(h.dbText()).toBe(text);
	expect(h.store.readOnlyState).toBeNull();
}

/** The other version is loaded, one notice names the copy with this device's edits, and the next open says nothing. */
async function expectToldOnce(h: Harness, mine: string[], theirs: string): Promise<void> {
	expect(h.store.data.tasks.has(theirs)).toBe(true);
	expect(announced(h)).toEqual([mine]);
	await h.store.close();
	await reopen(h);
	expect(announced(h)).toEqual([]);
}

/** Two devices that both started from one database and saved different edits. */
async function twoDevices(shares: "nothing" | "backups"): Promise<{ a: Harness; b: Harness }> {
	const a = harness();
	const b = a.device("d-b", shares);
	await a.store.open();
	b.clock.advance(30_000);
	await b.store.open();
	await save(a, "mine1", "mine2");
	await save(b, "theirs1");
	return { a, b };
}

const CARRIED: Record<string, (path: string) => boolean> = {
	nothing: () => false,
	"the journals": (p) => p.endsWith("journal.ndjson"),
	"the snapshots": (p) => p.startsWith(SNAPSHOTS),
	"the whole folder": () => true,
};

describe("a sync tool that carries the backup folder", () => {
	it.each(
		Object.keys(CARRIED).flatMap((carried) => ARRIVALS.flatMap((arrival) => [true, false].map((open) => ({ carried, arrival, open, state: open ? "open" : "closed" })))),
	)("#315: carrying $carried, $arrival while Logwell is $state: the copy named in the notice holds this device's edits", async ({ carried, arrival, open }) => {
		const { a, b } = await twoDevices("nothing");
		// The other device takes an hourly snapshot and starts its journal again.
		await saveHourly(b, "later", 2);
		if (!open) await a.store.close();
		a.clock.advance(3 * SNAPSHOT_INTERVAL_MS);
		for (const [p, text] of b.fs.files) if (p !== b.dbPath && CARRIED[carried]!(p)) a.fs.files.set(p, text);
		await arrive(a, b.dbText(), arrival, open);
		await expectToldOnce(a, ["mine1", "mine2"], "theirs1");
	});

	it.each(ARRIVALS)("#315: another device's snapshots push out all of this device's, %s: its edits are in the copy", async (arrival) => {
		const { a, b } = await twoDevices("backups");
		await a.store.close();
		const before = filesUnder(a, SNAPSHOTS).map(([p]) => p);
		// Fewer saves than a file's history holds: a longer absence cannot be told from an ordinary update.
		for (let day = 0; day < 8; day++) {
			b.clock.advance(24 * SNAPSHOT_INTERVAL_MS);
			await save(b, `day${day}`);
		}
		await saveHourly(b, "later", 12);
		expect(before.filter((p) => a.fs.files.has(p))).toEqual([]);
		a.clock.set(b.clock.now().toISOString());
		await arrive(a, b.dbText(), arrival, false);
		await expectToldOnce(a, ["mine1", "mine2"], "theirs1");
	});

	it.each([
		{ name: "this device's journal", path: JOURNAL_PATH },
		{ name: "the journal of a version up to 0.6.0", path: OLD_JOURNAL_PATH },
	])("#315: with merge markers and another device's entries in $name, a damaged file shows this device's edits", async ({ path }) => {
		const { a, b } = await twoDevices("nothing");
		await a.store.close();
		if (path === OLD_JOURNAL_PATH) for (const h of [a, b]) asOlderVersion(h);
		// Both journals go on from the same revision, and the other one comes last.
		const theirs = b.fs.files.get(path.replace("d-test", "d-b"))!;
		a.fs.files.set(path, `<<<<<<< HEAD\n${a.fs.files.get(path)}=======\n${theirs}>>>>>>> other\n`);
		a.fs.files.set(a.dbPath, damaged(b.dbText()));
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["mine1", "mine2"]);
	});

	it("#315: three devices keep one history and two bases each", async () => {
		const a = harness();
		const all = [a, a.device("d-b", "backups"), a.device("d-c", "backups")];
		for (const h of all) await h.store.open();
		for (let day = 0; day < 10; day++) for (const h of all) await saveHourly(h, `${day}-`, 24);
		const names = filesUnder(a, `${ROOT}/`).map(([p]) => p.slice(ROOT.length + 1));
		expect(names.filter((n) => n.startsWith("snapshots/"))).toHaveLength(SNAPSHOT_KEEP + DAILY_KEEP);
		for (const id of ["d-test", "d-b", "d-c"]) {
			const own = names.filter((n) => n.startsWith(`devices/${id}.`));
			expect(own.filter((n) => n.endsWith(".cpbase"))).toHaveLength(DEVICE_KEEP);
			expect(own).toHaveLength(DEVICE_KEEP + 1);
		}
		expect(names).toHaveLength(SNAPSHOT_KEEP + DAILY_KEEP + 3 * (DEVICE_KEEP + 1));
	});

	it("#315: a revision the history already holds is not written to it again by another device", async () => {
		const a = harness();
		await a.store.open();
		const history = filesUnder(a, SNAPSHOTS);
		const b = a.device("d-b", "backups");
		b.clock.advance(60_000);
		await b.store.open();
		expect(filesUnder(a, SNAPSHOTS)).toEqual(history);
	});
});

describe("files of another device", () => {
	// Ids that start alike, so a name matched too loosely would hit.
	const OTHER_IDS = ["d-tes", "d-test2", "d-test-1"];

	it.each<{ name: string; act: (a: Harness) => Promise<unknown> }>([
		{ name: "hourly saves, which trim the folder and reset the journal", act: (a) => saveHourly(a, "h", 30) },
		{
			name: "restoring a snapshot",
			act: async (a) => a.store.restoreSnapshot((await a.store.listSnapshots())[0]!.path),
		},
		{
			name: "a save that fails 5 times",
			act: async (a) => {
				const failing = interceptWrite(a, (p) => p === a.dbPath, () => {
					throw new Error("file locked");
				});
				await a.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-import");
				for (let i = 0; i < 4; i++) await save(a, `try${i}`);
				failing.restore();
				await save(a, "landed");
			},
		},
		{
			name: "a damaged file and Restore backup",
			act: async (a) => {
				a.fs.files.set(a.dbPath, damaged(a.dbText()));
				await reopen(a);
				await a.store.restoreRecovered();
				await saveHourly(a, "h", 4);
			},
		},
		{
			name: "a conflict and Keep mine",
			act: async (a) => {
				a.fs.files.set(a.dbPath, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
				await a.store.handleExternalChange();
				const [copy] = await a.store.listConflicts();
				await a.store.restoreConflict(copy!.path);
				await a.store.resolveConflict(copy!.path);
				await saveHourly(a, "h", 4);
			},
		},
	])("#315: stay as they are through $name", async ({ act }) => {
		const a = harness();
		await a.store.open();
		for (const id of OTHER_IDS) {
			const other = a.device(id, "backups");
			await other.store.open();
			await save(other, "one", "two");
		}
		await save(a, "mine");
		const theirs = () => filesUnder(a, `${ROOT}/devices/`).filter(([p]) => !p.startsWith(OWN_FILES));
		const before = theirs();
		expect(before).toHaveLength(2 * OTHER_IDS.length);
		await act(a);
		expect(theirs()).toEqual(before);
		// This device did write its own.
		expect(ownBases(a).length).toBeGreaterThan(0);
	});

	it("#315: an id that cannot go in a file name is refused", () => {
		for (const id of ["", "..", "a/b", "a.b"]) expect(() => new BackupStore(new MemoryFileGateway(), ROOT, new FakeClock(), id)).toThrow("not valid");
	});
});

/** Makes the folder what 0.6.0 leaves: the history and one journal. */
function asOlderVersion(h: Harness): void {
	const journal = [...h.fs.files].find(([p]) => p.endsWith("journal.ndjson"))?.[1];
	if (journal === undefined || journal === "") throw new Error("nothing is journaled");
	removeUnder(h, `${ROOT}/devices/`);
	h.fs.files.set(OLD_JOURNAL_PATH, journal);
}

describe("the backup folder of a version up to 0.6.0", () => {
	it.each(ARRIVALS)("#315: %s before the first open after the update: the edits only its journal holds are in the copy, and its files stay", async (arrival) => {
		const { a, b } = await twoDevices("nothing");
		await a.store.close();
		asOlderVersion(a);
		const before = filesUnder(a, `${ROOT}/`);
		await arrive(a, b.dbText(), arrival, false);
		await expectToldOnce(a, ["mine1", "mine2"], "theirs1");
		const after = new Map(filesUnder(a, `${ROOT}/`));
		for (const [p, text] of before) expect(after.get(p), p).toBe(text);
	});

	it("#315: the first open writes a base before the journal goes on from it", async () => {
		const { a } = await twoDevices("nothing");
		await a.store.close();
		asOlderVersion(a);
		await reopen(a);
		expect(ownBases(a)).toHaveLength(1);
		await save(a, "mine3");
		// All that is shared goes.
		removeUnder(a, SNAPSHOTS);
		a.fs.files.delete(OLD_JOURNAL_PATH);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["mine1", "mine2", "mine3"]);
	});

	it("#315: when that base cannot be written, the next save starts from one", async () => {
		const { a } = await twoDevices("nothing");
		await a.store.close();
		asOlderVersion(a);
		a.fs.failNextWrite((p) => p.startsWith(OWN_FILES));
		await reopen(a);
		expect(a.events.map((e) => e.type)).toContain("backup-error");
		expect(ownBases(a)).toEqual([]);
		a.addTask(makeTask("mine3"));
		const order: string[] = [];
		interceptWrite(a, (p) => p.startsWith(OWN_FILES) || p === a.dbPath, (p) => order.push(p));
		await a.saveNow();
		expect(order[0]).toBe(ownBases(a)[0]);
		expect(order[1]).toBe(a.dbPath);
	});

	it.each(ARRIVALS)("#315: still used by another device in the same folder, %s: this device's edits are in the copy", async (arrival) => {
		const { a, b } = await twoDevices("nothing");
		// What the other device's 0.6.0 does to the shared files: its snapshots replace all others, its journal starts again.
		const olderDevice = (): void => {
			removeUnder(a, SNAPSHOTS);
			for (const [p, text] of filesUnder(b, SNAPSHOTS)) a.fs.files.set(p, text);
			a.fs.files.set(OLD_JOURNAL_PATH, b.fs.files.get(JOURNAL_PATH.replace("d-test", "d-b")) ?? "");
		};
		olderDevice();
		await save(a, "mine3");
		const journal = a.fs.files.get(OLD_JOURNAL_PATH);
		await saveHourly(a, "h", 2);
		// The other device's journal is not this device's to write.
		expect(a.fs.files.get(OLD_JOURNAL_PATH)).toBe(journal);
		await saveHourly(b, "later", 3);
		olderDevice();
		await a.store.close();
		await arrive(a, b.dbText(), arrival, false);
		await expectToldOnce(a, ["h0", "h1", "mine1", "mine2", "mine3"], "theirs1");
	});
});

describe("the bases of this device", () => {
	const fail = () => {
		throw new Error("disk full");
	};
	/** What a damaged file recovers to when nothing but this device's own files is left. */
	async function fromOwnFiles(a: Harness): Promise<string[]> {
		removeUnder(a, SNAPSHOTS);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect(a.store.readOnlyState).toMatchObject({ reason: "damaged" });
		return [...a.store.data.tasks.keys()].sort();
	}
	async function saved(): Promise<Harness> {
		const a = harness();
		await a.store.open();
		await save(a, "mine1", "mine2");
		return a;
	}

	it("#315: 12 failed full saves leave the base of the last saved state, and one copy of the tries", async () => {
		const a = await saved();
		const [base] = ownBases(a);
		const failing = interceptWrite(a, (p) => p === a.dbPath, fail);
		await a.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-import");
		for (let i = 0; i < 11; i++) await save(a, `try${i}`);
		expect(failing.hits).toBe(12);
		expect(ownBases(a)).toHaveLength(2);
		expect(ownBases(a)).toContain(base);
		removeUnder(a, SNAPSHOTS);
		const text = await a.store.recoverRevision(a.local.getLastWritten("db-1")!);
		expect([...load(text!).tasks.keys()]).toEqual(["mine1", "mine2"]);
	});

	it("#315: full saves whose shared copy fails too leave one copy of the tries", async () => {
		const a = await saved();
		interceptWrite(a, (p) => p === a.dbPath || p.startsWith(SNAPSHOTS), fail);
		a.fs.files.set(a.dbPath, descendant(a.dbText(), (d) => d, "r-outside00001"));
		await a.store.handleExternalChange();
		for (let i = 0; i < 6; i++) await save(a, `try${i}`);
		expect(ownBases(a)).toHaveLength(2);
	});

	it("#315: copies a crash cut short, with complete names, are neither taken for the base nor push it out", async () => {
		const a = await saved();
		for (let i = 0; i < 3; i++) {
			await a.store.close();
			// The name of a copy of the current state, a minute later than any other, and half its text.
			const stamp = a.clock.now().toISOString().replace(/[-:.]/g, "");
			a.fs.files.set(`${OWN_FILES}hourly-${stamp}~${stamp}~${revisionOf(a.dbText())}.cpbase`, a.dbText().slice(0, -40));
			a.clock.advance(60_000);
			await reopen(a);
			await save(a, `again${i}`);
		}
		expect(ownBases(a).length).toBeLessThanOrEqual(DEVICE_KEEP);
		expect(await fromOwnFiles(a)).toEqual(["again0", "again1", "again2", "mine1", "mine2"]);
	});

	it.each<{ name: string; match: (path: string) => boolean }>([
		{ name: "this device's", match: (p) => p.startsWith(OWN_FILES) && p.endsWith(".cpbase") },
		{ name: "the shared", match: (p) => p.startsWith(SNAPSHOTS) },
	])("#315: while $name copies cannot be written for hours, every saved edit stays recoverable and no copies pile up", async ({ match }) => {
		const a = await saved();
		interceptWrite(a, match, fail);
		await saveHourly(a, "h", 5);
		expect(a.events.some((e) => e.type === "backup-error")).toBe(true);
		expect(ownBases(a).length).toBeLessThanOrEqual(DEVICE_KEEP);
		expect(await fromOwnFiles(a)).toEqual(["h0", "h1", "h2", "h3", "h4", "mine1", "mine2"]);
	});

	it("#315: with its bases gone, the edit logged just before a crash is shown, not what another device saved after the same version", async () => {
		const a = await saved();
		const b = a.device("d-b", "backups");
		b.clock.advance(5 * 60_000);
		await b.store.open();
		await save(b, "theirs");
		a.fs.failNextWrite((p) => p === a.dbPath);
		a.addTask(makeTask("logged"));
		await a.saveNow();
		for (const p of ownBases(a)) a.fs.files.delete(p);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["mine1", "mine2", "logged"]);
	});

	it("#315: a replacement of all records whose copies all fail is not logged as a change of single ones", async () => {
		const a = await saved();
		interceptWrite(a, (p) => p.endsWith(".cpbase") && p !== a.dbPath, fail);
		await a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), null);
		expect(a.local.getLastWritten("db-1")).toBe(revisionOf(a.dbText()));
		// Nothing holds the replaced state, so no older one may be handed out under its revision.
		expect(await a.store.recoverRevision(revisionOf(a.dbText())!)).toBeNull();
	});

	it("#315: a base survives a clock that was far ahead for a while", async () => {
		const a = await saved();
		a.clock.advance(400 * 24 * SNAPSHOT_INTERVAL_MS);
		await saveHourly(a, "ahead", 3);
		a.clock.set("2026-10-01T12:00:00.000Z");
		await saveHourly(a, "after", 3);
		await save(a, "last");
		expect(await fromOwnFiles(a)).toEqual(["after0", "after1", "after2", "ahead0", "ahead1", "ahead2", "last", "mine1", "mine2"]);
	});
});

describe("a device whose id was lost with its local storage", () => {
	it.each<{ name: string; before: (a: Harness) => Promise<void>; after?: (a: Harness) => void }>([
		{ name: "its files are the only ones", before: async () => {} },
		{
			name: "another device took a snapshot after its last base",
			before: async (a) => {
				const b = a.device("d-b", "backups");
				b.clock.set("2026-10-01T10:00:30.000Z");
				await b.store.open();
				await save(b, "theirs");
				await b.store.snapshot("pre-sync");
				a.clock.advance(60_000);
			},
		},
		{ name: "the history holds none of its snapshots", before: async () => {}, after: (a) => removeUnder(a, SNAPSHOTS) },
	])("#315: a damaged file shows its edits when $name, and its files stay", async ({ before, after }) => {
		const a = harness();
		await a.store.open();
		await save(a, "mine1");
		await before(a);
		await save(a, "mine2");
		await a.store.close();
		after?.(a);
		const orphans = filesUnder(a, OWN_FILES);
		const renewed = a.device("d-new", "everything");
		renewed.local.setKnownDbId("db-1");
		renewed.fs.files.set(renewed.dbPath, "garbage");
		await renewed.store.open();
		expect([...renewed.store.data.tasks.keys()]).toEqual(["mine1", "mine2"]);
		await renewed.store.restoreRecovered();
		await saveHourly(renewed, "h", 4);
		expect(filesUnder(a, OWN_FILES)).toEqual(orphans);
	});
});

describe("edits missing from the version that ends a read-only state", () => {
	const theirs = () => descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
	async function closed(): Promise<Harness> {
		const a = harness();
		await a.store.open();
		await save(a, "mine1", "mine2");
		await a.store.close();
		return a;
	}

	it("#315: a file of an unknown database, then another version: the user is told once and gets the copy", async () => {
		const a = await closed();
		// The header is gone and this device does not know the file's path, so nothing could be recovered yet.
		a.local.knownDbId = null;
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect(a.store.data.tasks.size).toBe(0);
		a.fs.files.set(a.dbPath, theirs());
		await a.store.handleExternalChange();
		await expectToldOnce(a, ["mine1", "mine2"], "theirs");
	});

	it("#315: a newer-schema file, then another version: the user is told once and gets the copy", async () => {
		const a = await closed();
		a.fs.files.set(a.dbPath, theirs().replace(/"schemaVersion":\d+/u, '"schemaVersion":99'));
		await reopen(a);
		expect(a.store.readOnlyState?.reason).toBe("newer-schema");
		a.fs.files.set(a.dbPath, theirs());
		await a.store.handleExternalChange();
		await expectToldOnce(a, ["mine1", "mine2"], "theirs");
	});

	it("#315: a damaged file, then an older version without the last edit: the user is told once and gets the copy", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "theirs");
		const older = a.dbText();
		await save(a, "mine");
		await a.store.close();
		await arrive(a, older, "file damaged, then valid", false);
		await expectToldOnce(a, ["mine", "theirs"], "theirs");
	});

	it("#315: a damaged file shown from an older snapshot, then another version: the last edits are kept beside the state that was shown", async () => {
		const a = harness();
		await a.store.open();
		await saveHourly(a, "shown", 1);
		await save(a, "mine");
		await a.store.close();
		// This device's own files are out of reach while the damaged file opens.
		const own = filesUnder(a, OWN_FILES);
		removeUnder(a, OWN_FILES);
		a.fs.files.set(a.dbPath, damaged(theirs()));
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["shown0"]);
		for (const [p, text] of own) a.fs.files.set(p, text);
		a.fs.files.set(a.dbPath, theirs());
		await a.store.handleExternalChange();
		expect(announced(a)).toEqual([["shown0"], ["mine", "shown0"]]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#315: when no backup is left, the notice comes once and names no copy", async () => {
		const a = await closed();
		removeUnder(a, `${ROOT}/`);
		a.fs.files.set(a.dbPath, damaged(theirs()));
		await reopen(a);
		a.fs.files.set(a.dbPath, theirs());
		await a.store.handleExternalChange();
		expect(a.events.filter((e) => e.type === "lost-revision")).toMatchObject([{ path: null }]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#315: the same version coming back loads without a notice", async () => {
		const a = await closed();
		const text = a.dbText();
		await arrive(a, text, "file damaged, then valid", false);
		expect(announced(a)).toEqual([]);
	});
});

describe("edits held only by a later version", () => {
	async function movedOn(saves: number): Promise<{ a: Harness; later: string }> {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		const later = descendants(a.dbText(), saves, "b");
		a.fs.files.set(a.dbPath, later);
		// The base of this version replaces the journal that led to this device's own revision.
		await reopen(a);
		await a.store.close();
		expect(a.fs.files.get(JOURNAL_PATH)).toBe("");
		return { a, later };
	}

	it("#315: a file that goes back to before the edit brings that later version as the copy", async () => {
		const { a } = await movedOn(3);
		removeUnder(a, SNAPSHOTS);
		await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		await expectToldOnce(a, ["mine"], "theirs");
	});

	it("#315: many more saves elsewhere are no loss, although the edit's revision left the file's history", async () => {
		const { a, later } = await movedOn(40);
		await arrive(a, descendants(later, 30, "c"), "file replaced", false);
		expect(readHeader(a.dbText())?.history).not.toContain(a.local.getLastWritten("db-1"));
		expect(announced(a)).toEqual([]);
	});
});
