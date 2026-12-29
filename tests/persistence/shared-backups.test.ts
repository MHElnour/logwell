import { describe, expect, it } from "vitest";
import { type CpbaseStore, holdsEditsMissingFrom } from "../../src/persistence/CpbaseStore";
import { BackupStore, DAILY_KEEP, DEVICE_KEEP, SNAPSHOT_INTERVAL_MS, SNAPSHOT_KEEP } from "../../src/persistence/backups";
import { collectionsOf, type DbData } from "../../src/persistence/schema";
import { chainTo, type JournalEntry, journalLine, lastStanding, parseJournal } from "../../src/persistence/journal";
import { readHeader, revisionOf, serializeDb } from "../../src/persistence/serializer";
import { drainPromises, FakeClock } from "../helpers";
import { asSchema8, atSchema, BACKUP_ROOT, day, descendant, descendants, emptyDbText, harness, type Harness, interceptWrite, JOURNAL_PATH, landUnseen, load, makeCalendarLink, makeSection, makeTag, makeTask, OLD_JOURNAL_PATH, OWN_FILES, withTask } from "./fixtures";
import { MemoryFileGateway } from "./memoryGateway";

// The backup folder when a sync tool carries it: other devices write and delete files there, and the edits saved on
// this device must still be recoverable here (issue 315).

const ROOT = `${BACKUP_ROOT}/db-1`;
const SNAPSHOTS = `${ROOT}/snapshots/`;

/** Saves each task on its own, a minute apart. An id already there is an edit of that task. */
async function save(h: Harness, ...ids: string[]): Promise<void> {
	for (const id of ids) {
		const now = h.clock.now().toISOString();
		const known = h.store.data.tasks.get(id);
		h.addTask(known === undefined ? makeTask(id, { createdAt: now, modifiedAt: now }) : { ...known, title: `Edited ${now}`, modifiedAt: now });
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

/** The header entry of a database text, as it is in the file. */
const revisionsIn = (text: string): Record<string, string> | undefined => (JSON.parse(text) as { deviceRevisions?: Record<string, string> }).deviceRevisions;
/** A database text with this value for the header entry, or without one, as 0.6.0 writes it. */
const withRevisions = (text: string, json: string | null): string => {
	const bare = text.replace(/"deviceRevisions":\{[^}]*\},/u, "");
	return json === null ? bare : bare.replace('"writtenBy"', `"deviceRevisions":${json},"writtenBy"`);
};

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
		{ name: "after this device's in its journal", path: JOURNAL_PATH, first: false },
		{ name: "before this device's in its journal", path: JOURNAL_PATH, first: true },
		{ name: "in the journal of a version up to 0.6.0", path: OLD_JOURNAL_PATH, first: false },
	])("#315: with merge markers and another device's entries $name, a damaged file shows this device's edits", async ({ path, first }) => {
		const { a, b } = await twoDevices("nothing");
		await a.store.close();
		if (path === OLD_JOURNAL_PATH) for (const h of [a, b]) asOlderVersion(h);
		// Both journals go on from the same revision.
		const both = [a.fs.files.get(path)!, b.fs.files.get(path.replace("d-test", "d-b"))!];
		if (first) both.reverse();
		a.fs.files.set(path, `<<<<<<< HEAD\n${both.join("=======\n")}>>>>>>> other\n`);
		a.fs.files.set(a.dbPath, damaged(b.dbText()));
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["mine1", "mine2"]);
	});

	it.each([
		{ name: "", clock: 0 },
		{ name: ", on a clock that is a day behind", clock: -24 * SNAPSHOT_INTERVAL_MS },
	])("#315: a damaged file shows what another device saved after this one's last edit$name", async ({ clock }) => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		const b = a.device("d-b", "backups");
		b.clock.advance(clock);
		await b.store.open();
		await saveHourly(b, "theirs", 5);
		a.clock.advance(6 * SNAPSHOT_INTERVAL_MS);
		a.fs.files.set(a.dbPath, damaged(b.dbText()));
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["mine", "theirs0", "theirs1", "theirs2", "theirs3", "theirs4"]);
		a.fs.files.set(a.dbPath, b.dbText());
		await a.store.handleExternalChange();
		expect(announced(a)).toEqual([]);
	});

	it("#315: a damaged file shows the newest of two versions that both went on from this device's last edit", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		const [b, c] = [a.device("d-b", "backups"), a.device("d-c", "backups")];
		for (const h of [b, c]) await h.store.open();
		await saveHourly(b, "older", 2);
		await saveHourly(c, "newer", 3);
		a.clock.advance(6 * SNAPSHOT_INTERVAL_MS);
		a.fs.files.set(a.dbPath, damaged(b.dbText()));
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["mine", "newer0", "newer1", "newer2"]);
	});

	it.each([
		{ last: "d-a", first: "d-z" },
		{ last: "d-z", first: "d-a" },
	])("#315: of two other devices that went on from the same version, the one that saved last ($last) is shown", async ({ last, first }) => {
		const h = harness();
		await h.store.open();
		const at = (id: string, minute: number): void => {
			const entry: JournalEntry = { rev: `r-${id}`, base: "r-000000000000", at: `2026-10-01T10:0${minute}:00.000Z`, ops: [{ c: "tasks", id, v: makeTask(id) }] };
			h.fs.files.set(`${ROOT}/devices/${id}.journal.ndjson`, `${JSON.stringify(entry)}\n`);
		};
		at(first, 1);
		at(last, 2);
		h.fs.files.set(h.dbPath, "garbage");
		await reopen(h);
		expect([...h.store.data.tasks.keys()]).toEqual([last]);
	});

	it("#315: a damaged file is recovered with one read for each line of versions, however many devices share the folder", async () => {
		const a = harness();
		await a.store.open();
		const others = [..."bcefghi"].map((id) => a.device(`d-${id}`, "backups"));
		for (const h of others) await h.store.open();
		// The others hand one file round. None of them sees what is saved here.
		await save(a, "mine");
		let text = others[0]!.dbText();
		for (let turn = 0; turn < 21; turn++) {
			const h = others[turn % others.length]!;
			for (const device of [a, ...others]) device.clock.advance(2 * SNAPSHOT_INTERVAL_MS);
			h.fs.files.set(h.dbPath, text);
			await h.store.handleExternalChange();
			await save(h, `t${turn}`);
			text = h.dbText();
		}
		expect(filesUnder(a, `${ROOT}/`).filter(([p]) => p.endsWith(".cpbase")).length).toBeGreaterThan(20);
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		a.fs.files.set(a.dbPath, "garbage");
		const read = a.fs.read.bind(a.fs);
		const reads: string[] = [];
		a.fs.read = async (p) => {
			if (p.startsWith(ROOT) && p.endsWith(".cpbase")) reads.push(p);
			return read(p);
		};
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["mine"]);
		expect(reads.length, reads.join()).toBe(2);
	});

	it("#315: journal entries written twice do not change where the device stands", () => {
		const entry = (rev: string, after?: string, own?: string): JournalEntry => ({ rev, base: null, at: "", ops: [], ...(after === undefined ? {} : { after }), ...(own === undefined ? {} : { own }) });
		const entries = [entry("r1"), entry("r2", "r1"), entry("other", "r2", "r1"), entry("r3", "other"), entry("r4", "r3")];
		for (let from = 0; from < 5; from++) {
			for (let to = from; to < 5; to++) {
				for (const hint of [null, ...entries.map((e) => e.rev)]) {
					expect(lastStanding([...entries.slice(0, to + 1), ...entries.slice(from)], hint)?.rev, `${from} to ${to}, ${hint}`).toBe("r4");
					// One line on its own, as a merge can leave it.
					expect(lastStanding([...entries.slice(0, to + 1), entries[from]!, ...entries.slice(to + 1)], hint)?.rev, `${from} after ${to}, ${hint}`).toBe("r4");
				}
			}
		}
	});

	it("#315: a journal damaged into a loop leads nowhere", () => {
		const entry = (rev: string, base: string): JournalEntry => ({ rev, base, at: "", ops: [] });
		expect(chainTo([entry("r-1", "r-2"), entry("r-2", "r-1")], "r-0", "r-2")).toBeNull();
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

describe("a device killed before its local storage reached the disk", () => {
	/** Puts the local storage back to what it is now, as a kill does that comes before it is written. */
	function forgetful(a: Harness): () => void {
		const before = new Map(a.local.lastWritten);
		return () => {
			a.local.lastWritten = new Map(before);
		};
	}
	const KILLS: { save: string; before: (a: Harness) => Promise<void>; edits: string[]; kept: string[] }[] = [
		{ save: "a save", before: async () => {}, edits: ["lost"], kept: ["lost", "one", "two"] },
		{ save: "a save that took the hourly snapshot", before: async (a) => void a.clock.advance(SNAPSHOT_INTERVAL_MS), edits: ["lost"], kept: ["lost", "one", "two"] },
		{
			save: "the first saves after loading another version",
			before: async (a) => {
				a.fs.files.set(a.dbPath, descendant(a.dbText(), (d) => withTask(d, makeTask("loaded")).next, "r-loaded"));
				await a.store.handleExternalChange();
			},
			edits: ["lost1", "lost2"],
			kept: ["loaded", "lost1", "lost2", "one", "two"],
		},
		{
			save: "saves before and after the hourly snapshot",
			before: async (a) => void a.clock.advance(SNAPSHOT_INTERVAL_MS - 150_000),
			edits: ["lost1", "lost2", "lost3", "lost4", "lost5"],
			kept: ["lost1", "lost2", "lost3", "lost4", "lost5", "one", "two"],
		},
	];

	it.each(KILLS.flatMap((k) => [0, 1, 3].map((opens) => ({ ...k, opens }))))("#315: after $save, and $opens quiet sessions: edits missing from another version are in the copy, told once", async ({ before, edits, kept, opens }) => {
		const a = harness();
		await a.store.open();
		await save(a, "one", "two");
		await before(a);
		const base = a.dbText();
		const kill = forgetful(a);
		await save(a, ...edits);
		kill();
		for (let i = 0; i < opens; i++) {
			await reopen(a);
			expect(announced(a)).toEqual([]);
			await a.store.close();
			a.clock.advance(24 * SNAPSHOT_INTERVAL_MS);
		}
		await arrive(a, descendant(base, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		await expectToldOnce(a, kept, "theirs");
	});

	it("#315: the edits of many tries on a full disk are logged once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const full = failingWrites(a, (p) => p.endsWith(".cpbase"));
		for (let i = 0; i < 10; i++) failJournalForOneSave(a);
		await save(a, ...Array.from({ length: 11 }, (_, i) => `e${i}`));
		full.restore();
		expect(a.fs.files.get(JOURNAL_PATH)!.split('"id":"e0"')).toHaveLength(2 + 1);
	});

	const theirs = (text: string): string => descendant(text, (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
	const failingWrites = (a: Harness, match: (path: string) => boolean) =>
		interceptWrite(a, match, () => {
			throw new Error("not writable");
		});
	const failJournalOnce = (a: Harness): void => a.fs.failNextWrite((p) => p === JOURNAL_PATH);
	/** Fails the entry of the next save, and the second try once the database file is written. */
	const failJournalForOneSave = (a: Harness): void => {
		failJournalOnce(a);
		failJournalOnce(a);
	};

	/** `act` returns the version that another device goes on from, and calls `remember` where local storage was last written. */
	it.each<{ name: string; act: (a: Harness, remember: () => void) => Promise<string>; shown?: string; kept: string[] }>([
		{
			name: "a last save whose journal entry could only be written after the database file",
			act: async (a, remember) => {
				await save(a, "one");
				remember();
				const text = a.dbText();
				failJournalOnce(a);
				await save(a, "two");
				return text;
			},
			kept: ["one", "two"],
		},
		{
			name: "two saves of a new session",
			act: async (a, remember) => {
				await save(a, "one");
				await a.store.close();
				await reopen(a);
				remember();
				const text = a.dbText();
				await save(a, "two", "three");
				return text;
			},
			kept: ["one", "three", "two"],
		},
		{
			name: "two saves of a session that opened before the one it replaced had written its last save",
			act: async (a, remember) => {
				await save(a, "one");
				const replaced = a.store;
				a.addTask(makeTask("two"));
				await reopen(a);
				await replaced.close();
				await a.store.handleExternalChange();
				remember();
				const text = a.dbText();
				await save(a, "three", "four");
				return text;
			},
			kept: ["four", "one", "three", "two"],
		},
		{
			name: "a save that failed once in the journal while the database file was gone",
			act: async (a, remember) => {
				await save(a, "one");
				remember();
				const text = a.dbText();
				a.fs.files.delete(a.dbPath);
				failJournalOnce(a);
				await save(a, "two");
				return text;
			},
			kept: ["one", "two"],
		},
		{
			name: "a last save that failed once in the journal and in the database file",
			act: async (a, remember) => {
				await save(a, "one");
				remember();
				failJournalOnce(a);
				const locked = failingWrites(a, (p) => p === a.dbPath);
				await save(a, "two");
				locked.restore();
				return a.dbText();
			},
			kept: ["one", "two"],
		},
		{
			name: "a save whose journal entry could not be written, and one more",
			act: async (a, remember) => {
				await save(a, "one");
				failJournalForOneSave(a);
				await save(a, "two");
				remember();
				const text = a.dbText();
				await save(a, "three");
				return text;
			},
			kept: ["one", "three", "two"],
		},
		{
			name: "a save whose journal entry was damaged later, and one more",
			act: async (a, remember) => {
				await save(a, "one", "two");
				remember();
				const text = a.dbText();
				await save(a, "three");
				const lines = a.fs.files.get(JOURNAL_PATH)!.split("\n");
				a.fs.files.set(JOURNAL_PATH, lines.map((line) => (line.includes(`"rev":"${revisionOf(text)}"`) ? line.slice(0, 40) : line)).join("\n"));
				return text;
			},
			// No full copy leads there any more, so the copy is the other version with the edit on top.
			kept: ["one", "theirs", "three", "two"],
		},
		{
			name: "a save whose journal entry could not be written, and a session that showed it",
			act: async (a, remember) => {
				await save(a, "one");
				remember();
				const text = a.dbText();
				failJournalForOneSave(a);
				await save(a, "two");
				return text;
			},
			shown: "two",
			kept: ["one", "two"],
		},
		{
			name: "two saves whose journal entries could only be written when the database closed",
			act: async (a, remember) => {
				const text = a.dbText();
				failJournalForOneSave(a);
				await save(a, "one");
				remember();
				for (let i = 0; i < 2; i++) failJournalOnce(a);
				await save(a, "two");
				await a.store.close();
				return text;
			},
			kept: ["one", "two"],
		},
		{
			name: "the first save after the update from 0.6.0, when the journal could not be started",
			act: async (a, remember) => {
				await save(a, "one");
				await a.store.close();
				asOlderVersion(a);
				failJournalOnce(a);
				await reopen(a);
				remember();
				const text = a.dbText();
				await save(a, "two");
				return text;
			},
			kept: ["one", "two"],
		},
		{
			name: "saves after a session that ended with a landed save kept in a copy",
			act: async (a, remember) => {
				await save(a, "one");
				landUnseen(a);
				await save(a, "two");
				const locked = failingWrites(a, (p) => p === a.dbPath);
				await a.store.close();
				locked.restore();
				await reopen(a);
				remember();
				const text = a.dbText();
				await save(a, "three", "four");
				return text;
			},
			kept: ["four", "one", "three", "two"],
		},
		{
			name: "saves after a cancelled quit that kept edits in a copy",
			act: async (a, remember) => {
				await save(a, "one");
				const text = a.dbText();
				const locked = failingWrites(a, (p) => p === a.dbPath);
				await save(a, "two");
				await a.store.flushBeforeQuit();
				locked.restore();
				remember();
				await save(a, "three", "four");
				return text;
			},
			kept: ["four", "one", "three", "two"],
		},
		{
			name: "a save that failed once in the journal and in the database file, and two more, with local storage at the failed one",
			act: async (a, remember) => {
				await save(a, "one");
				failJournalOnce(a);
				interceptWrite(a, (p) => p === a.dbPath, () => {
					throw new Error("not writable");
				}, 1);
				await save(a, "two");
				remember();
				await save(a, "three");
				const text = a.dbText();
				await save(a, "four");
				return text;
			},
			kept: ["four", "one", "three", "two"],
		},
		{
			name: "a save whose journal entry landed with an error and whose file write failed, and two more",
			act: async (a, remember) => {
				await save(a, "one");
				remember();
				const append = a.fs.append.bind(a.fs);
				a.fs.append = async (path, line) => {
					a.fs.append = append;
					await append(path, line);
					throw new Error("reported as failed");
				};
				interceptWrite(a, (p) => p === a.dbPath, () => {
					throw new Error("not writable");
				}, 1);
				await save(a, "two", "three");
				const text = a.dbText();
				await save(a, "four");
				return text;
			},
			kept: ["four", "one", "three", "two"],
		},
		{
			name: "a file put back to an older save and forth again, and one more save",
			act: async (a, remember) => {
				await save(a, "one");
				const older = a.dbText();
				await save(a, "two");
				const text = a.dbText();
				await arrive(a, older, "file replaced", true);
				await arrive(a, text, "file replaced", true);
				remember();
				await save(a, "three");
				return text;
			},
			kept: ["one", "three", "two"],
		},
		...["the journal entry", "the base"].map((failed) => ({
			name: `a replacement of all records, when ${failed} failed once`,
			act: async (a: Harness, remember: () => void) => {
				await save(a, "one");
				remember();
				const text = a.dbText();
				a.fs.failNextWrite((p) => p.startsWith(OWN_FILES) && (p === JOURNAL_PATH) === (failed === "the journal entry"));
				await a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), "pre-import");
				return text;
			},
			kept: ["imported"],
		})),
		{
			name: "two saves on a full disk, of which only the journal took the second",
			act: async (a, remember) => {
				await save(a, "one");
				failJournalForOneSave(a);
				const full = failingWrites(a, (p) => p.endsWith(".cpbase"));
				await save(a, "two", "three");
				full.restore();
				remember();
				return a.dbText();
			},
			kept: ["one", "three", "two"],
		},
	])("#315: after $name: edits missing from another version are in the copy, told once", async ({ act, shown, kept }) => {
		const a = harness();
		await a.store.open();
		let kill = (): void => {};
		const text = await act(a, () => {
			kill = forgetful(a);
		});
		kill();
		if (shown !== undefined) {
			await reopen(a);
			expect(a.store.data.tasks.has(shown)).toBe(true);
			await a.store.close();
		}
		await arrive(a, theirs(text), "file replaced", false);
		await expectToldOnce(a, kept, "theirs");
	});

	const CUTS: { cut: string; at: (text: string) => number }[] = [
		{ cut: "before its first byte", at: () => 0 },
		{ cut: "within its first line", at: () => 20 },
		{ cut: "after its first line", at: (text) => text.indexOf("\n") + 1 },
		{ cut: "within its last line", at: (text) => text.length - 20 },
	];

	it.each(CUTS.flatMap((c) => [{ ...c, killed: true, then: "the app is killed" }, { ...c, killed: false, then: "one more save follows" }]))(
		"#348: the journal is shortened, that write stops $cut and $then: edits missing from another version are in the copy, told once",
		async ({ at, killed }) => {
			const a = harness();
			await a.store.open();
			await save(a, "one");
			const kill = forgetful(a);
			const text = a.dbText();
			await save(a, "two");
			a.clock.advance(SNAPSHOT_INTERVAL_MS);
			const write = a.fs.write.bind(a.fs);
			let stopped = 0;
			a.fs.write = async (path, data) => {
				if (path !== JOURNAL_PATH) return write(path, data);
				a.fs.write = write;
				stopped++;
				a.fs.files.set(path, data.slice(0, at(data)));
				throw new Error("The write stopped.");
			};
			await save(a, "three");
			expect(stopped).toBe(1);
			if (!killed) await save(a, "four");
			kill();
			await arrive(a, theirs(text), "file replaced", false);
			await expectToldOnce(a, killed ? ["one", "three", "two"] : ["four", "one", "three", "two"], "theirs");
			await saveHourly(a, "later", 2);
			expect(filesUnder(a, OWN_FILES).filter(([p]) => !p.endsWith(".cpbase")).map(([p]) => p)).toEqual([JOURNAL_PATH]);
		},
	);

	it.each<{ name: string; left: (a: Harness) => void }>([
		{ name: "an earlier version left an empty journal", left: (a) => void a.fs.files.set(JOURNAL_PATH, "") },
		{ name: "the journal is gone", left: (a) => void a.fs.files.delete(JOURNAL_PATH) },
	])("#348: $name: edits missing from another version are in the copy, told once", async ({ left }) => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const kill = forgetful(a);
		const text = a.dbText();
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(a, "two");
		left(a);
		kill();
		await arrive(a, theirs(text), "file replaced", false);
		await expectToldOnce(a, ["one", "two"], "theirs");
	});

	const replaceNow = (a: Harness) => void a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("last")).next), null);
	it.each<{ name: string; before?: (a: Harness) => Promise<void>; act: (a: Harness) => void; kept: string[] }>([
		{
			name: "the first save after another version came",
			act: (a) => {
				a.addTask(makeTask("last"));
				void a.store.flush();
			},
			kept: ["last", "loaded", "one"],
		},
		{ name: "a replacement of all records after another version came", act: replaceNow, kept: ["last"] },
		{ name: "a replacement of all records after a save", before: (a) => save(a, "two"), act: replaceNow, kept: ["last"] },
	])("#348: the journal could not take $name, and the app was killed before the file was written: that is in the copy, told once", async ({ before, act, kept }) => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		a.fs.files.set(a.dbPath, descendant(a.dbText(), (d) => withTask(d, makeTask("loaded")).next, "r-loaded"));
		await a.store.handleExternalChange();
		await before?.(a);
		const text = a.dbText();
		const kill = forgetful(a);
		a.fs.failNextWrite((p) => p === JOURNAL_PATH);
		const write = a.fs.write.bind(a.fs);
		await new Promise<void>((killed) => {
			a.fs.write = async (path, data) => {
				if (path !== a.dbPath) return write(path, data);
				killed();
				await new Promise(() => undefined);
			};
			act(a);
		});
		a.fs.write = write;
		kill();
		expect(a.fs.files.get(JOURNAL_PATH)).not.toContain('"last"');
		await arrive(a, theirs(text), "file replaced", false);
		await expectToldOnce(a, kept, "theirs");
	});

	it("#348: the app was killed while the full copy of a replacement of all records was written: nothing is told, since nothing has them", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const write = a.fs.write.bind(a.fs);
		await new Promise<void>((killed) => {
			a.fs.write = async (path, data) => {
				if (!path.startsWith(OWN_FILES)) return write(path, data);
				a.fs.files.set(path, data.slice(0, data.indexOf("\n") + 40));
				killed();
				await new Promise(() => undefined);
			};
			void a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("last")).next), null);
		});
		a.fs.write = write;
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#348: the journal is gone, and a version of another device this one had open is left out by the next, which has every edit of this one: nothing is told", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const text = a.dbText();
		await a.store.close();
		await arrive(a, descendant(text, (d) => withTask(d, makeTask("loaded")).next, "r-loaded"), "file replaced", false);
		await a.store.close();
		a.fs.files.delete(JOURNAL_PATH);
		await arrive(a, theirs(text), "file replaced", false);
		expect(announced(a)).toEqual([]);
	});

	/** Two saves an hour apart, each in a full copy, and the file as the first of them left it. */
	const twoCopies = async (a: Harness): Promise<string> => {
		if (!a.store.isLoaded) await a.store.open();
		await saveHourly(a, "early", 1);
		const early = a.dbText();
		await saveHourly(a, "late", 1);
		return early;
	};
	it.each<{ when: string; before?: (a: Harness) => Promise<void>; putBack: (a: Harness, early: string) => Promise<void>; told?: string[] }>([
		{ when: "while Logwell is open", putBack: (a, early) => arrive(a, early, "file replaced", true) },
		{ when: "while Logwell is closed", putBack: async (a, early) => (await a.store.close(), arrive(a, early, "file replaced", false)) },
		{
			when: "while the app quits, and the quit is cancelled",
			putBack: async (a, early) => {
				a.addTask(makeTask("pending"));
				a.fs.files.set(a.dbPath, early);
				await a.store.flushBeforeQuit();
				a.clock.advance(1000);
			},
			told: ["early0", "late0", "pending"],
		},
		{
			// The full copy of that save is a "reload" one, so by its name it comes after the newer "hourly" one.
			when: "that was saved after another one came",
			before: async (a) => {
				await a.store.open();
				await arrive(a, descendant(a.dbText(), (d) => d, "r-loaded"), "file replaced", true);
			},
			putBack: async (a, early) => {
				expect(ownBases(a).map((p) => p.slice(OWN_FILES.length).split("-")[0])).toEqual(["hourly", "reload"]);
				await arrive(a, early, "file replaced", true);
			},
		},
	])("#348: the file is put back to an earlier version of this device $when, that is told and its copy handled, and then the journal is gone: nothing is told again", async ({ before, putBack, told = ["early0", "late0"] }) => {
		const a = harness();
		await before?.(a);
		const early = await twoCopies(a);
		await putBack(a, early);
		expect(announced(a)).toEqual([told]);
		for (const c of await a.store.listConflicts()) await a.store.resolveConflict(c.path);
		await a.store.close();
		a.fs.files.delete(JOURNAL_PATH);
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#348: only a quit told that the file was put back to an earlier version of this device, and then the journal is gone: the next start tells", async () => {
		const a = harness();
		const early = await twoCopies(a);
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, early);
		await a.store.flushBeforeQuit();
		expect(announced(a)).toEqual([["early0", "late0", "pending"]]);
		// Local storage is behind too, so only this device's full copies say where it stood.
		a.local.lastWritten.set("db-1", revisionOf(early)!);
		a.fs.files.delete(JOURNAL_PATH);
		await reopen(a);
		expect(announced(a)).toEqual([["early0", "late0"]]);
	});

	it("#348: the journal could not take a save before the app was killed, and a version of another device that has it was opened since: when the next one leaves it out, it is in the copy, told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		a.fs.files.set(a.dbPath, descendant(a.dbText(), (d) => withTask(d, makeTask("loaded")).next, "r-loaded"));
		await a.store.handleExternalChange();
		const before = a.dbText();
		const kill = forgetful(a);
		a.fs.failNextWrite((p) => p === JOURNAL_PATH);
		a.fs.failNextWrite((p) => p === JOURNAL_PATH);
		await save(a, "last");
		kill();
		expect(a.fs.files.get(JOURNAL_PATH)).not.toContain('"last"');
		await arrive(a, descendant(a.dbText(), (d) => d, "r-seen"), "file replaced", false);
		expect(announced(a)).toEqual([]);
		kill();
		await arrive(a, theirs(before), "file replaced", false);
		await expectToldOnce(a, ["last", "loaded", "one"], "theirs");
	});

	it.each<{ name: string; act: (a: Harness) => Promise<void> }>([
		{ name: "never saved", act: async () => {} },
		{
			name: "saved after another version came",
			act: async (a) => {
				a.fs.files.set(a.dbPath, descendant(a.dbText(), (d) => d, "r-loaded"));
				await a.store.handleExternalChange();
				a.clock.advance(60_000);
				await save(a, "mine");
			},
		},
	])("#348: a device that $name opens versions of other devices that leave each other out: nothing is told, and no full copy but that of the open version is read", async ({ act }) => {
		const a = harness();
		await a.store.open();
		await act(a);
		const text = a.dbText();
		await a.store.close();
		const read = a.fs.read.bind(a.fs);
		const copies: string[] = [];
		a.fs.read = async (path) => {
			if (path.startsWith(BACKUP_ROOT) && path.endsWith(".cpbase")) copies.push(path);
			return read(path);
		};
		for (const revision of ["r-one", "r-two", "r-three"]) {
			for (let open = 0; open < 2; open++) {
				await arrive(a, descendant(text, (d) => withTask(d, makeTask(revision)).next, revision), "file replaced", false);
				await a.store.close();
				expect(announced(a)).toEqual([]);
				expect(copies.splice(0).filter((p) => !p.includes(`~${revision}.`))).toEqual([]);
			}
		}
	});

	it("#348: an earlier version left an empty journal, then 0.6.0 saved here: its last edit is in the copy too, told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const text = a.dbText();
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(a, "two");
		a.fs.files.set(JOURNAL_PATH, "");
		const entry: JournalEntry = { rev: "r-older", base: revisionOf(a.dbText()), at: a.clock.now().toISOString(), ops: [{ c: "tasks", id: "older", v: makeTask("older") }] };
		a.fs.files.set(OLD_JOURNAL_PATH, `${JSON.stringify(entry)}\n`);
		a.local.setLastWritten("db-1", entry.rev);
		await arrive(a, theirs(text), "file replaced", false);
		await expectToldOnce(a, ["older", "one", "two"], "theirs");
	});

	const TRIMMED = `${OWN_FILES}journal.trimmed`;
	/** The app is killed while the shortened journal is put in place; returns what that left beside it. */
	async function stoppedTrim(a: Harness): Promise<string> {
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		const stopped = interceptWrite(a, (p) => p === JOURNAL_PATH, () => {
			a.fs.files.set(JOURNAL_PATH, "");
			throw new Error("The write stopped.");
		}, 1);
		await save(a, "two");
		expect(stopped.hits).toBe(1);
		return a.fs.files.get(TRIMMED)!;
	}

	it("#348: the write of the shortened journal stopped, and this device's full copies are gone: edits missing from another version are in the copy, told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const text = a.dbText();
		await stoppedTrim(a);
		for (const path of ownBases(a)) if (path.endsWith(".cpbase")) a.fs.files.delete(path);
		a.local.lastWritten.clear();
		await arrive(a, theirs(text), "file replaced", false);
		// The copy has what came since too, so keeping it drops nothing.
		await expectToldOnce(a, ["one", "theirs", "two"], "theirs");
	});

	it("#348: what shortening the journal leaves cannot be removed: nothing is raised, every save is logged and takes no copy, and the last edits are found", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const text = a.dbText();
		const remove = a.fs.remove.bind(a.fs);
		a.fs.remove = async (path) => {
			if (path === TRIMMED) throw new Error("The file is locked.");
			await remove(path);
		};
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(a, "two");
		const kill = forgetful(a);
		expect(a.fs.files.has(TRIMMED)).toBe(true);
		for (const id of ["three", "four"]) {
			await a.store.close();
			await reopen(a);
			const bases = ownBases(a).filter((p) => p.endsWith(".cpbase"));
			await save(a, id, `${id}2`);
			expect(ownBases(a).filter((p) => p.endsWith(".cpbase"))).toEqual(bases);
			expect(a.events.map((e) => e.type)).toEqual(["loaded", "saved", "saved"]);
		}
		kill();
		await arrive(a, theirs(text), "file replaced", false);
		await expectToldOnce(a, ["four", "four2", "one", "three", "three2", "two"], "theirs");
	});

	it("#348: what shortening the journal leaves cannot be written: the journal stays as it is and nothing is raised", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const locked = failingWrites(a, (p) => p === TRIMMED);
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(a, "two", "three");
		expect(locked.hits).toBe(1);
		expect(a.events.map((e) => e.type)).toEqual(["loaded", "saved", "saved", "saved"]);
		expect(a.fs.files.get(JOURNAL_PATH)).toContain('"id":"one"');
	});

	it.each<{ name: string; since: (a: Harness) => Promise<void> }>([
		{ name: "the journal went on", since: (a) => save(a, "three") },
		{ name: "the journal was shortened again", since: (a) => saveHourly(a, "h", 2) },
		{
			name: "an earlier version emptied the journal while it shortened it",
			since: async (a) => {
				await saveHourly(a, "h", 2);
				a.fs.files.set(JOURNAL_PATH, "");
			},
		},
	])("#348: what shortening the journal left once is back after $name: the last edits are found, told once", async ({ since }) => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const left = await stoppedTrim(a);
		await reopen(a);
		await save(a, "seen");
		const text = a.dbText();
		await since(a);
		const mine = [...a.store.data.tasks.keys()].sort();
		await a.store.close();
		a.fs.files.set(TRIMMED, left);
		a.local.lastWritten.clear();
		await arrive(a, theirs(text), "file replaced", false);
		await expectToldOnce(a, mine, "theirs");
		await save(a, "after");
		expect(a.fs.files.has(TRIMMED)).toBe(false);
	});

	it("#315: what was told is not told again, although the journal could not take it", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const loaded = descendant(a.dbText(), (d) => withTask(d, makeTask("loaded")).next, "r-loaded");
		await arrive(a, loaded, "file replaced", true);
		await save(a, "two");
		failJournalOnce(a);
		await arrive(a, loaded, "file replaced", true);
		expect(announced(a)).toEqual([["loaded", "one", "two"]]);
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#315: an imported database is found too", async () => {
		const a = harness();
		await a.store.open();
		const base = a.dbText();
		const kill = forgetful(a);
		await a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), "pre-import");
		kill();
		await arrive(a, descendant(base, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		await expectToldOnce(a, ["imported"], "theirs");
	});

	it("#315: what was told is not told again", async () => {
		const a = harness();
		await a.store.open();
		const base = a.dbText();
		await save(a, "mine");
		const kill = forgetful(a);
		await arrive(a, descendant(base, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", true);
		expect(announced(a)).toEqual([["mine"]]);
		kill();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});
});

/** Makes the files and the local storage what 0.6.0 leaves: the history and one journal, and no word on whose revision is whose. */
function asOlderVersion(h: Harness): void {
	const journal = [...h.fs.files].find(([p]) => p.endsWith("journal.ndjson"))?.[1];
	if (journal === undefined || journal === "") throw new Error("nothing is journaled");
	removeUnder(h, `${ROOT}/devices/`);
	h.fs.files.set(OLD_JOURNAL_PATH, journal);
	for (const [p, text] of h.fs.files) h.fs.files.set(p, withRevisions(text, null));
}

describe("two devices with one copied id that share the backup folder", () => {
	it.each([
		{ name: "in one hour", hours: 0 },
		{ name: "with the journal trimmed on the way", hours: 2 },
	])("#315: 60 saves of the other one, $name, without this one's last edit: that is told", async ({ hours }) => {
		const a = harness();
		await a.store.open();
		await save(a, "common");
		const twin = a.device("d-test", "backups");
		await twin.store.open();
		await save(a, "mine");
		await a.store.close();
		for (let i = 0; i < 60; i++) {
			if (i === 30) twin.clock.advance(hours * SNAPSHOT_INTERVAL_MS);
			await save(twin, `theirs${i}`);
		}
		a.clock.set(twin.clock.now().toISOString());
		await arrive(a, twin.dbText(), "file replaced", false);
		expect(announced(a)).toHaveLength(1);
	});
});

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
		a.fs.failNextWrite((p) => p.startsWith(OWN_FILES) && p.endsWith(".cpbase"));
		await reopen(a);
		expect(a.events.map((e) => e.type)).toContain("backup-error");
		expect(ownBases(a)).toEqual([]);
		a.addTask(makeTask("mine3"));
		const order: string[] = [];
		interceptWrite(a, (p) => (p.startsWith(OWN_FILES) && p !== JOURNAL_PATH) || p === a.dbPath, (p) => order.push(p));
		await a.saveNow();
		expect(order[0]).toBe(ownBases(a)[0]);
		expect(order[1]).toBe(a.dbPath);
	});

	it("#315: 0.6.0 used again for one save on a device that had this version: that edit is in the copy when 60 saves elsewhere left it out", async () => {
		const { a, b } = await twoDevices("nothing");
		b.fs.files.set(b.dbPath, a.dbText());
		await b.store.handleExternalChange();
		await a.store.close();
		// What 0.6.0 does: it saves without naming the devices, and remembers its save in the local storage.
		a.fs.files.set(a.dbPath, withRevisions(descendant(a.dbText(), (d) => withTask(d, makeTask("again")).next, "r-again"), null));
		a.local.setLastWritten("db-1", "r-again");
		await reopen(a);
		expect(announced(a)).toEqual([]);
		await a.store.close();
		await save(b, ...Array.from({ length: 60 }, () => "busy"));
		await arrive(a, b.dbText(), "file replaced", false);
		await expectToldOnce(a, ["again", "mine1", "mine2"], "busy");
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
		const lastSaved = revisionOf(a.dbText())!;
		const failing = interceptWrite(a, (p) => p === a.dbPath, fail);
		await a.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-import");
		for (let i = 0; i < 11; i++) await save(a, `try${i}`);
		expect(failing.hits).toBe(12);
		expect(ownBases(a)).toHaveLength(2);
		expect(ownBases(a)).toContain(base);
		removeUnder(a, SNAPSHOTS);
		const text = await a.store.recoverRevision(lastSaved);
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
		expect(ownBases(a)).toHaveLength(DEVICE_KEEP);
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

	it("#315: a damaged file shown from an older snapshot, then another version: the last edits are in the copy, not the state that was shown", async () => {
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
		expect(announced(a)).toEqual([["mine", "shown0"]]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#315: with all full copies gone, the edits its journal has on top of the file are in the copy", async () => {
		const a = await closed();
		const text = a.dbText();
		await reopen(a);
		interceptWrite(a, (p) => p === a.dbPath, () => {
			throw new Error("file locked");
		}, 1);
		await save(a, "logged");
		for (const p of [...a.fs.files.keys()]) if (p.startsWith(`${ROOT}/`) && p.endsWith(".cpbase")) a.fs.files.delete(p);
		await arrive(a, text, "file replaced", false);
		await expectToldOnce(a, ["logged", "mine1", "mine2"], "mine1");
	});

	it("#315: a newer-schema file of another database, with edits pending at the close: what was saved here before is still looked for", async () => {
		const a = harness();
		await a.store.open();
		const start = a.dbText();
		await save(a, "one", "two");
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, emptyDbText("db-2", "r-other").replace(/"schemaVersion":\d+/u, '"schemaVersion":99'));
		await a.store.handleExternalChange();
		await a.store.close();
		await arrive(a, descendant(start, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		await expectToldOnce(a, ["one", "two"], "theirs");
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

	it.each([
		{ name: "", saveAfter: false, told: [["theirs"]] },
		{ name: ", and so is an edit saved here after it", saveAfter: true, told: [["mine3", "theirs"]] },
	])("#315: a version of another device, taken over after a notice, is gone on the next open$name: it is in the copy", async ({ saveAfter, told }) => {
		const a = harness();
		await a.store.open();
		const older = a.dbText();
		await save(a, "mine1", "mine2");
		a.fs.files.set(a.dbPath, theirs());
		await a.store.handleExternalChange();
		if (saveAfter) await save(a, "mine3");
		await a.store.close();
		await arrive(a, older, "file replaced", false);
		expect(announced(a)).toEqual(told);
	});

	it("#315: a version of another device, taken over after a notice, is gone on the next open with an older edit of this device: that edit is in the copy", async () => {
		const a = harness();
		await a.store.open();
		const older = a.dbText();
		await save(a, "mine1");
		const taken = descendant(a.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
		await save(a, "mine2");
		a.fs.files.set(a.dbPath, taken);
		await a.store.handleExternalChange();
		await a.store.close();
		a.fs.files.set(a.dbPath, older);
		await reopen(a);
		expect(announced(a)).toEqual([["mine1", "theirs"]]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it.each<{ name: string; between?: (a: Harness) => Promise<void> }>([
		{ name: "after a save" },
		{
			name: "when the backups hold a later one of another device",
			between: async (a) => {
				const b = a.device("d-b", "backups");
				b.clock.advance(SNAPSHOT_INTERVAL_MS);
				await b.store.open();
				await save(b, "theirs");
			},
		},
		{
			name: "after edits that could not be written were kept as a copy",
			between: async (a) => {
				await reopen(a);
				const locked = interceptWrite(a, (p) => p === a.dbPath, () => {
					throw new Error("file locked");
				});
				await save(a, "e1");
				await a.store.close();
				locked.restore();
			},
		},
	])("#315: the same version coming back $name loads without a notice", async ({ between }) => {
		const a = await closed();
		const text = a.dbText();
		await between?.(a);
		await arrive(a, text, "file damaged, then valid", false);
		expect(announced(a)).toEqual([]);
	});

	it("#315: with the local storage lost, edits shown from the backups and missing from the file that comes back are in the copy", async () => {
		const a = harness();
		await a.store.open();
		const older = a.dbText();
		await save(a, "mine");
		await a.store.close();
		const renewed = a.device("d-new", "everything");
		renewed.local.setKnownDbId("db-1");
		renewed.fs.files.set(renewed.dbPath, damaged(older));
		await renewed.store.open();
		renewed.fs.files.set(renewed.dbPath, older);
		await renewed.store.handleExternalChange();
		expect(announced(renewed)).toEqual([["mine"]]);
	});
});

describe("a copy of missing edits that cannot be written at first", () => {
	const theirs = () => descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");

	it.each<{ name: string; file: () => string }>([
		{ name: "has nothing to rewrite", file: theirs },
		{ name: "has a record to repair", file: () => theirs().replace('"title":"Task theirs"', '"title":""') },
		{ name: "is of an older schema", file: () => atSchema(theirs(), 7) },
	])("#348: when the file $name, the open fails and writes nothing, and the next one tells", async ({ file }) => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		const text = file();
		a.fs.files.set(a.dbPath, text);
		a.fs.failNextWrite((p) => p.startsWith(`${ROOT}/conflicts/`));
		await expect(reopen(a)).rejects.toThrow();
		// A version that arrives before the plugin closes this store is not taken in over the one not checked.
		const later = descendant(text, (d) => d, "r-later");
		a.fs.files.set(a.dbPath, later);
		await a.store.handleExternalChange();
		await a.store.close();
		expect(a.dbText()).toBe(later);
		a.fs.files.set(a.dbPath, text);
		await reopen(a);
		await expectToldOnce(a, ["mine"], "theirs");
	});

	it("#348: after an open that failed, a version with a record to repair is not written over, and the next open tells", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		a.fs.files.set(a.dbPath, theirs());
		a.fs.failNextWrite((p) => p.startsWith(`${ROOT}/conflicts/`));
		await expect(reopen(a)).rejects.toThrow();
		const later = descendant(theirs(), (d) => d, "r-later").replace('"title":"Task theirs"', '"title":""');
		a.fs.files.set(a.dbPath, later);
		await a.store.handleExternalChange();
		expect(a.dbText()).toBe(later);
		await reopen(a);
		await expectToldOnce(a, ["mine"], "theirs");
	});

	it("#348: a version of another database is not taken in before a copy holds what it leaves out, and an edit made during that check is in the copy of the open one", async () => {
		const a = harness();
		await a.store.open();
		const other = theirs();
		await save(a, "mine");
		await a.store.close();
		a.fs.files.set(a.dbPath, emptyDbText("db-2"));
		await reopen(a);
		await save(a, "one");
		a.fs.files.set(a.dbPath, other);
		const locked = interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), () => {
			throw new Error("The file is locked.");
		});
		await a.store.handleExternalChange();
		expect(a.events.filter((e) => e.type !== "saved")).toEqual([{ type: "loaded", cause: "open" }, { type: "save-error", message: "The file is locked." }]);
		expect([...a.store.data.tasks.keys()]).toEqual(["one"]);
		locked.restore();
		interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), () => a.addTask(makeTask("typed")), 1);
		await a.saveNow();
		expect(a.dbText()).toBe(other);
		expect(announced(a)).toEqual([["one", "typed"], ["mine"]]);
		expect(filesUnder(a, `${BACKUP_ROOT}/db-2/conflicts/`)).toHaveLength(1);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});
});

describe("another version that arrives while Logwell is open", () => {
	it.each<{ name: string; newer: (a: Harness, b: Harness) => Promise<void>; kept: string[] }>([
		{ name: "saved here", newer: (a) => save(a, "mine"), kept: ["mine", "old"] },
		{
			name: "loaded from another device",
			newer: async (a, b) => {
				await save(b, "theirs");
				a.fs.files.set(a.dbPath, b.dbText());
				await a.store.handleExternalChange();
			},
			kept: ["old", "theirs"],
		},
		{ name: "60 saves later", newer: (a) => save(a, ...Array.from({ length: 60 }, () => "mine")), kept: ["mine", "old"] },
	])("#315: put back to an older one, the newer one, $name, is in a copy, told once", async ({ newer, kept }) => {
		const a = harness();
		await a.store.open();
		await save(a, "old");
		const older = a.dbText();
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await newer(a, b);
		expect(announced(a)).toEqual([]);
		await arrive(a, older, "file replaced", true);
		await expectToldOnce(a, kept, "old");
	});

	it("#348: that leaves out the last save here: no backup of the version before it is read", async () => {
		const a = harness();
		await a.store.open();
		const before = a.dbText();
		await save(a, "mine");
		const read = a.fs.read.bind(a.fs);
		const copies: string[] = [];
		a.fs.read = async (path) => {
			if (path.startsWith(SNAPSHOTS)) copies.push(path);
			return read(path);
		};
		expect(await a.store.backupStore!.hasSnapshotOf(revisionOf(before)!)).toBe(true);
		await arrive(a, descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", true);
		expect(copies).toEqual([]);
		await expectToldOnce(a, ["mine"], "theirs");
	});

	it("#315: of another database, which leaves out edits saved in it here before: they are told once, beside the copy of the one that was open", async () => {
		const a = harness();
		await a.store.open();
		const theirs = descendant(a.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
		await save(a, "mine1", "mine2");
		await a.store.close();
		a.fs.files.set(a.dbPath, emptyDbText("db-2"));
		await reopen(a);
		a.fs.files.set(a.dbPath, theirs);
		await a.store.handleExternalChange();
		expect(announced(a)).toEqual([[], ["mine1", "mine2"]]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});
});

describe("edits whose write to the database file failed until the app was killed", () => {
	/** Fails every write of the database file; `restore` ends that. */
	const lock = (a: Harness) =>
		interceptWrite(a, (p) => p === a.dbPath, () => {
			throw new Error("file locked");
		});
	const theirs = (text: string): string => descendant(text, (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
	/** Fails the next writes of a conflict copy. */
	const failCopies = (a: Harness, times: number): void =>
		void interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), () => {
			throw new Error("file locked");
		}, times);

	const BEFORE: { name: string; before: (a: Harness) => Promise<void>; kept: string[] }[] = [
		{ name: "after a save", before: (a) => save(a, "saved"), kept: ["e1", "e2", "saved"] },
		{ name: "with no save of this device before", before: async () => {}, kept: ["e1", "e2"] },
		{
			name: "after loading a version of another device",
			before: async (a) => {
				await save(a, "saved");
				a.fs.files.set(a.dbPath, descendant(a.dbText(), (d) => withTask(d, makeTask("loaded")).next, "r-loaded"));
				await a.store.handleExternalChange();
			},
			kept: ["e1", "e2", "loaded", "saved"],
		},
	];
	const THEN: { then: string; file: (text: string) => string; arrival: Arrival }[] = [
		{ then: "the file is as it was", file: (text) => text, arrival: "file replaced" },
		{ then: "another device went on from the file", file: theirs, arrival: "file replaced" },
		{ then: "another device went on, after a damaged file", file: theirs, arrival: "file damaged, then valid" },
	];
	it.each(BEFORE.flatMap((b) => THEN.map((t) => ({ ...b, ...t }))))("#315: $name, $then: they are in the copy, told once", async ({ before, kept, file, arrival }) => {
		const a = harness();
		await a.store.open();
		await before(a);
		const locked = lock(a);
		await save(a, "e1", "e2");
		locked.restore();
		await arrive(a, file(a.dbText()), arrival, false);
		expect(announced(a)).toEqual([kept]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
		await save(a, "after");
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it.each([
		{ name: "the file is whole again", restore: false },
		{ name: "Restore backup finds it whole again", restore: true },
	])("#315: Logwell stayed open, the file was damaged, and $name with another version: they are in the copy, told once", async ({ restore }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const locked = lock(a);
		await save(a, "e1");
		locked.restore();
		const text = theirs(a.dbText());
		a.fs.files.set(a.dbPath, damaged(text));
		await a.store.handleExternalChange();
		a.fs.files.set(a.dbPath, text);
		await (restore ? a.store.restoreRecovered() : a.store.handleExternalChange());
		await expectToldOnce(a, ["e1", "saved"], "theirs");
	});

	const newer = (text: string): string => atSchema(descendant(text, (d) => d, "r-newer"), 99);
	const pendingWhen: { state: string; file: (text: string) => string }[] = [
		{ state: "the file was damaged", file: damaged },
		{ state: "a newer version of the file came", file: newer },
		{ state: "a newer version of another database came", file: () => newer(emptyDbText("db-2", "r-other")) },
	];

	it.each(
		pendingWhen.flatMap((p) => [
			{ ...p, then: "the file is as it was", next: (text: string) => text, shown: "saved" },
			{ ...p, then: "another device went on from the file", next: theirs, shown: "theirs" },
		]),
	)("#348: not saved yet when $state, the app was killed, and $then: the copy made then is told once", async ({ file, next, shown }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const text = a.dbText();
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, file(text));
		await a.store.handleExternalChange();
		expect(a.store.readOnlyState).not.toBeNull();
		const copies = (await a.store.listConflicts()).filter((c) => c.kind === "conflict");
		await arrive(a, next(text), "file replaced", false);
		expect((await a.store.listConflicts()).filter((c) => c.kind === "conflict")).toEqual(copies);
		await expectToldOnce(a, ["pending", "saved"], shown);
	});

	it("#348: not saved yet when the file was damaged, and the journal cannot be written before the app is killed: the copy made then is told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const text = a.dbText();
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, damaged(text));
		a.fs.failNextWrite((p) => p === JOURNAL_PATH);
		await a.store.handleExternalChange();
		await arrive(a, text, "file replaced", false);
		await expectToldOnce(a, ["pending", "saved"], "saved");
	});

	it("#348: a replacement of all records not saved yet when the file was damaged, and the app was killed: the copy made then is told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const text = a.dbText();
		const locked = lock(a);
		await a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), "pre-import");
		locked.restore();
		a.fs.files.set(a.dbPath, damaged(text));
		await a.store.handleExternalChange();
		await arrive(a, text, "file replaced", false);
		await expectToldOnce(a, ["imported"], "saved");
	});

	const KILLED: { when: string; landed: boolean }[] = [
		{ when: "just before the copy was written", landed: false },
		{ when: "just after the copy was written", landed: true },
	];
	/** Damages the file, and kills the app while what is not saved is kept as a copy. Local storage loses what it was told since. */
	async function killedWhileKept(a: Harness, landed: boolean): Promise<void> {
		const lastWritten = new Map(a.local.lastWritten);
		const write = a.fs.write.bind(a.fs);
		const append = a.fs.append.bind(a.fs);
		const remove = a.fs.remove.bind(a.fs);
		a.fs.write = async (path, data) => {
			if (!path.startsWith(`${ROOT}/conflicts/`)) return write(path, data);
			if (landed) await write(path, data);
			a.fs.write = a.fs.append = a.fs.remove = async () => {
				throw new Error("The app was killed.");
			};
			throw new Error("The app was killed.");
		};
		a.fs.files.set(a.dbPath, damaged(a.dbText()));
		await a.store.handleExternalChange();
		expect(filesUnder(a, `${ROOT}/conflicts/`)).toHaveLength(landed ? 1 : 0);
		Object.assign(a.fs, { write, append, remove });
		a.local.lastWritten = lastWritten;
	}

	it.each(KILLED)("#348: not saved yet when the file was damaged, and the app was killed $when: the edits are in a copy, told once", async ({ landed }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const text = a.dbText();
		a.addTask(makeTask("pending"));
		await killedWhileKept(a, landed);
		await arrive(a, text, "file replaced", false);
		expect(filesUnder(a, `${ROOT}/conflicts/`)).toHaveLength(1);
		await expectToldOnce(a, ["pending", "saved"], "saved");
	});

	it.each(KILLED)("#348: a replacement of all records not saved yet when the file was damaged, and the app was killed $when: it is in a copy, told once", async ({ landed }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const text = a.dbText();
		const locked = lock(a);
		await a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), "pre-import");
		locked.restore();
		await killedWhileKept(a, landed);
		await arrive(a, text, "file replaced", false);
		await expectToldOnce(a, ["imported"], "saved");
	});

	it("#348: a replacement of all records that had landed after all, an edit not saved yet when the file was damaged, and the app was killed: the edit is in a copy 60 saves later, told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		landUnseen(a);
		await a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), "pre-import");
		const text = a.dbText();
		expect(load(text).tasks.has("imported")).toBe(true);
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, damaged(text));
		await a.store.handleExternalChange();
		await arrive(a, descendants(text, 60, "b"), "file replaced", false);
		await expectToldOnce(a, ["imported", "pending"], "imported");
	});

	it.each<{ name: string; left: (text: string) => string }>([
		{ name: "the app was killed while it was written, which left the start of it", left: (text) => text.slice(0, text.indexOf("\n") + 20) },
		{ name: "a sync tool put another version in its place", left: () => theirs(emptyDbText()) },
	])("#348: a copy of the missing edits is there, but $name: the next open tells a sound one", async ({ left }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		await a.store.close();
		const broken = await a.store.backupStore!.writeConflict(a.dbText(), a.store.data.meta.revision);
		a.fs.files.set(broken, left(a.dbText()));
		a.clock.advance(1000);
		await arrive(a, theirs(emptyDbText()), "file replaced", false);
		await expectToldOnce(a, ["saved"], "theirs");
	});

	it("#348: a repaired file not saved yet when it was damaged, and the app was killed before the copy was written: nothing is told", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved", "other");
		await a.store.close();
		const text = a.dbText().replace('"title":"Task other"', '"title":""');
		a.fs.files.set(a.dbPath, text);
		const locked = lock(a);
		await reopen(a);
		locked.restore();
		expect(a.store.hasUnfinishedWork).toBe(true);
		await killedWhileKept(a, false);
		a.fs.files.set(a.dbPath, text);
		await reopen(a);
		expect(a.store.data.tasks.size).toBe(2);
		expect(announced(a)).toEqual([]);
	});

	it("#348: edits whose copy cannot be written: the tries log it once, beside the entry of each save", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		a.addTask(makeTask("pending"));
		const full = interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), () => {
			throw new Error("The disk is full.");
		});
		a.fs.files.set(a.dbPath, theirs(emptyDbText()));
		await a.store.handleExternalChange();
		for (let i = 0; i < 3; i++) await a.saveNow();
		expect(full.hits).toBe(4);
		full.restore();
		await a.saveNow();
		const saves = 4;
		expect(a.fs.files.get(JOURNAL_PATH)!.split("\n").filter((line) => line.includes('"id":"pending"'))).toHaveLength(saves + 1);
		await expectToldOnce(a, ["pending", "saved"], "theirs");
	});

	it.each(
		[
			{ state: "the file is damaged", file: damaged, locked: false, shown: "saved" },
			{ state: "the file cannot be written", file: (text: string) => text, locked: true, shown: "saved" },
			{ state: "another version came", file: theirs, locked: false, shown: "theirs" },
			{ state: "another version came that has a record to repair", file: (text: string) => theirs(text).replace('"title":"Task theirs"', '"title":""'), locked: false, shown: "theirs" },
		].flatMap((c) => [
			{ ...c, unload: false, then: "" },
			{ ...c, unload: true, then: " and the plugin is unloaded" },
		]),
	)("#348: the app quits$then with an edit not saved while $state: the next start tells of it once, with the same copy", async ({ file, locked, shown, unload }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const sound = a.dbText();
		const writes = locked ? lock(a) : null;
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, file(sound));
		if (file === damaged) await a.store.handleExternalChange();
		await a.store.flushBeforeQuit();
		a.clock.advance(1000);
		if (unload) await a.store.close();
		writes?.restore();
		const copies = (await a.store.listConflicts()).map((c) => c.path).filter((p) => !a.fs.files.get(p)!.startsWith("<"));
		expect(copies).toHaveLength(1);
		if (file === damaged) a.fs.files.set(a.dbPath, sound);
		await reopen(a);
		expect(a.events.flatMap((e) => (e.type === "lost-revision" ? [e.path] : []))).toEqual(copies);
		await expectToldOnce(a, ["pending", "saved"], shown);
		expect((await a.store.listConflicts()).map((c) => c.path).filter((p) => !a.fs.files.get(p)!.startsWith("<"))).toEqual(copies);
	});

	it.each<{ name: string; quit: (a: Harness, other: string) => void; unload?: (a: Harness, other: string) => void; kept?: string[] }>([
		{ name: "its copy cannot be written at once", quit: (a, other) => (a.fs.files.set(a.dbPath, other), failCopies(a, 1)) },
		{ name: "its copy cannot be written until the unload", quit: (a, other) => (a.fs.files.set(a.dbPath, other), failCopies(a, 2)) },
		{ name: "the file is gone until the unload", quit: (a) => void a.fs.files.delete(a.dbPath), unload: (a, other) => void a.fs.files.set(a.dbPath, other) },
		{
			name: "one more edit comes while its copy is written",
			quit: (a, other) => {
				a.fs.files.set(a.dbPath, other);
				interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), () => a.addTask(makeTask("during")), 1);
			},
			kept: ["during", "pending", "saved"],
		},
	])("#348: the app quits with an edit not saved while another version comes, and $name: what is told until the plugin is unloaded is told on the next start, once", async ({ quit, unload, kept = ["pending", "saved"] }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const other = theirs(a.dbText());
		a.addTask(makeTask("pending"));
		quit(a, other);
		await a.store.flushBeforeQuit();
		a.clock.advance(1000);
		unload?.(a, other);
		await a.store.close();
		expect(a.dbText()).toBe(other);
		await reopen(a);
		await expectToldOnce(a, kept, "theirs");
	});

	it.each<{ name: string; act: (a: Harness, copy: string) => Promise<void> }>([
		{
			name: "keeps theirs, of which there is a full copy by then",
			act: async (a, copy) => {
				const bases = ownBases(a);
				await a.store.resolveConflict(copy);
				expect(ownBases(a)).toEqual(bases);
			},
		},
		{
			name: "keeps theirs, and another version leaves out that one",
			act: async (a, copy) => {
				await a.store.resolveConflict(copy);
				await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("another")).next, "r-another"), "file replaced", true);
				expect(announced(a)).toEqual([["saved", "theirs"]]);
			},
		},
		{
			name: "keeps theirs, and closes the database while the copy is moved",
			act: async (a, copy) => {
				const moved = interceptWrite(a, (p) => p.includes("/resolved/"), () => void a.store.close(), 1);
				await a.store.resolveConflict(copy);
				expect(moved.hits).toBe(1);
			},
		},
		{ name: "keeps mine", act: async (a, copy) => (await a.store.restoreConflict(copy), a.store.resolveConflict(copy)) },
		{
			name: "makes another edit, and is told of that one too",
			act: async (a) => {
				await save(a, "next");
				await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("another")).next, "r-another"), "file replaced", true);
				expect(announced(a)).toEqual([["next", "saved", "theirs"]]);
			},
		},
	])("#348: a quit told of a conflict copy and was cancelled, and the user $name: the next start tells nothing", async ({ act }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const other = theirs(a.dbText());
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, other);
		await a.store.flushBeforeQuit();
		expect(announced(a)).toEqual([["pending", "saved"]]);
		a.clock.advance(1000);
		await act(a, (await a.store.listConflicts())[0]!.path);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it.each<{ name: string; before: (a: Harness) => Promise<void>; told: string[] }>([
		{
			name: "an edit is in no file yet",
			before: async (a) => {
				lock(a);
				a.addTask(makeTask("last"));
			},
			told: ["last", "saved0"],
		},
		{
			name: "a damaged file is open, shown from a backup without the last save",
			before: async (a) => {
				await save(a, "last");
				await a.store.close();
				// Shortened since, and the full copy that has the edit is gone.
				a.fs.files.set(JOURNAL_PATH, parseJournal(a.fs.files.get(JOURNAL_PATH)!).map((e) => journalLine({ ...e, base: null, ops: [] })).join(""));
				a.fs.files.set(a.dbPath, damaged(a.dbText()));
				await reopen(a);
				expect([...a.store.data.tasks.keys()]).toEqual(["saved0"]);
			},
			// No backup shows what the edit was, so the notice names no copy.
			told: [],
		},
	])("#348: a quit was cancelled while $name, and the user handles an older conflict copy: the app is killed, and the next start still tells", async ({ before, told }) => {
		const a = harness();
		await a.store.open();
		await saveHourly(a, "saved", 1);
		await a.store.close();
		await reopen(a);
		const other = theirs(a.dbText());
		const older = await a.store.backupStore!.writeConflict(emptyDbText(), "older");
		await before(a);
		await a.store.flushBeforeQuit();
		await a.store.resolveConflict(older);
		a.fs.files.set(a.dbPath, other);
		await reopen(a);
		expect(announced(a)).toEqual([told]);
	});

	it("#348: a quit told of a conflict copy and was cancelled, and that copy is handled in the closed store after the next one saved: a version without that save is told, once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const other = theirs(a.dbText());
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, other);
		await a.store.flushBeforeQuit();
		const [copy] = await a.store.listConflicts();
		const closed = a.store;
		await closed.close();
		const later = descendant(other, (d) => d, "r-later");
		a.fs.files.set(a.dbPath, later);
		await reopen(a);
		await save(a, "last");
		await closed.resolveConflict(copy!.path);
		expect(await a.store.listConflicts()).toEqual([]);
		await a.store.close();
		await arrive(a, descendant(later, (d) => d, "r-final"), "file replaced", false);
		await expectToldOnce(a, ["last", "saved", "theirs"], "theirs");
	});

	/** A quit tells of a conflict copy of the edits "last" and "saved" and is cancelled, and the database is closed. `came`: when the other version did. `meanwhile` runs before the database is closed. */
	const closedAfterQuit = async (a: Harness, came: "before" | "after" = "before", meanwhile?: (a: Harness) => Promise<void>): Promise<{ closed: CpbaseStore; copy: string; other: string }> => {
		await a.store.open();
		await save(a, "saved");
		const other = theirs(a.dbText());
		a.addTask(makeTask("last"));
		if (came === "before") a.fs.files.set(a.dbPath, other);
		await a.store.flushBeforeQuit();
		if (came === "after") await arrive(a, other, "file replaced", true);
		expect(announced(a)).toEqual([["last", "saved"]]);
		const closed = a.store;
		await meanwhile?.(a);
		await closed.close();
		a.clock.advance(1000);
		return { closed, copy: (await closed.listConflicts())[0]!.path, other };
	};

	it.each<{ name: string; came: "before" | "after"; next?: (other: string) => string }>([
		{ name: "the quit found the other version", came: "before" },
		{ name: "the other version came after the quit", came: "after" },
		{ name: "the file has a newer version by then", came: "before", next: (other) => descendant(other, (d) => withTask(d, makeTask("newer")).next, "r-newer") },
	])("#348: a quit told of a conflict copy and was cancelled, and that copy is handled in the closed store, and $name: the next open tells nothing", async ({ came, next }) => {
		const a = harness();
		const { closed, copy, other } = await closedAfterQuit(a, came);
		if (next !== undefined) a.fs.files.set(a.dbPath, next(other));
		await closed.resolveConflict(copy);
		await reopen(a);
		expect(announced(a)).toEqual([]);
		expect(await a.store.listConflicts()).toEqual([]);
		// This device goes on from the other version.
		await a.store.close();
		await arrive(a, descendant(other, (d) => d, "r-later"), "file replaced", false);
		expect(announced(a)).toEqual([]);
	});

	it.each([
		{ when: "before", first: true },
		{ when: "after", first: false },
	])("#348: a quit told of a conflict copy and was cancelled, then two versions of 0.6.0 came, the second one with the database closed, and that copy is handled in the closed store $when a version without the save before the quit: that save is told, once", async ({ first }) => {
		const a = harness();
		const next = (revision: string): void => void a.fs.files.set(a.dbPath, withRevisions(descendant(a.dbText(), (d) => d, revision), null));
		const { closed, copy } = await closedAfterQuit(a, "before", async () => {
			next("r-loaded");
			await a.store.handleExternalChange();
		});
		next("r-next");
		if (first) await closed.resolveConflict(copy);
		a.fs.files.set(a.dbPath, descendant(emptyDbText(), (d) => withTask(d, makeTask("another")).next, "r-another"));
		if (!first) await closed.resolveConflict(copy);
		await reopen(a);
		await expectToldOnce(a, ["saved", "theirs"], "another");
	});

	it.each<{ name: string; since: (a: Harness, copied: string, other: string) => Promise<unknown>; kept: string[] }>([
		{
			name: "the next session told of it again, and went on from a newer version",
			since: (a, _copied, other) => arrive(a, descendant(other, (d) => withTask(d, makeTask("newer")).next, "r-newer"), "file replaced", false),
			kept: ["newer", "saved", "theirs"],
		},
		{
			name: "the next session opened a version that has those edits",
			since: (a, copied) => arrive(a, descendant(copied, (d) => withTask(d, makeTask("newer")).next, "r-newer"), "file replaced", false),
			kept: ["last", "newer", "saved"],
		},
	])("#348: a quit told of a conflict copy and was cancelled, $name, and that copy is handled in the closed store: a version without them is told, once", async ({ since, kept }) => {
		const a = harness();
		const { closed, copy, other } = await closedAfterQuit(a);
		await since(a, a.fs.files.get(copy)!, other);
		await closed.resolveConflict(copy);
		expect(await a.store.listConflicts()).toEqual([]);
		await a.store.close();
		await arrive(a, descendant(other, (d) => d, "r-later"), "file replaced", false);
		await expectToldOnce(a, kept, "theirs");
	});

	it.each<{ name: string; meanwhile?: (a: Harness) => Promise<void>; since: (a: Harness, other: string) => void }>([
		{ name: "the file is gone for a moment", since: (a) => void a.fs.files.delete(a.dbPath) },
		{ name: "the file is damaged after its header", since: (a) => void a.fs.files.set(a.dbPath, a.dbText().replaceAll("\n", "\n<<<<<<< HEAD\n")) },
		{
			name: "the file is busy",
			since: (a) => {
				const read = a.fs.read.bind(a.fs);
				a.fs.read = async (path) => {
					if (path !== a.dbPath) return read(path);
					a.fs.read = read;
					throw new Error("The file is busy.");
				};
			},
		},
		{
			name: "it shows another database of a newer schema, in which this device saved, and the file is back",
			meanwhile: async (a) => {
				a.local.setLastWritten("db-2", "r-saved-there");
				a.fs.files.set(a.dbPath, atSchema(emptyDbText("db-2", "r-other"), 99));
				await a.store.handleExternalChange();
				expect(a.store.data.meta.dbId).toBe("db-2");
			},
			since: (a, other) => void a.fs.files.set(a.dbPath, other),
		},
	])("#348: a quit told of a conflict copy and was cancelled, and that copy is handled in the closed store while $name: it is moved, and the journal stays as it is, so the next open tells again, once", async ({ meanwhile, since }) => {
		const a = harness();
		const { closed, copy, other } = await closedAfterQuit(a, "before", meanwhile);
		since(a, other);
		const journal = a.fs.files.get(JOURNAL_PATH);
		await closed.resolveConflict(copy);
		expect(await closed.listConflicts()).toEqual([]);
		expect(a.fs.files.get(JOURNAL_PATH)).toBe(journal);
		a.fs.files.set(a.dbPath, other);
		await reopen(a);
		await expectToldOnce(a, ["last", "saved"], "theirs");
	});

	it("#348: a conflict copy is handled while the last save before a quit is written: a version without that save is told, once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const before = a.dbText();
		const older = await a.store.backupStore!.writeConflict(emptyDbText(), "older");
		a.addTask(makeTask("last"));
		const write = a.fs.write.bind(a.fs);
		let handled: Promise<void> | undefined;
		a.fs.write = async (path, data) => {
			if (path === a.dbPath) {
				handled ??= a.store.resolveConflict(older);
				await drainPromises();
			}
			await write(path, data);
		};
		await a.store.flushBeforeQuit();
		await handled;
		expect(await a.store.listConflicts()).toEqual([]);
		await a.store.close();
		await arrive(a, theirs(before), "file replaced", false);
		await expectToldOnce(a, ["last", "saved"], "theirs");
	});

	it("#348: a copy told when another database came is not told again when the first one is back", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const text = a.dbText();
		a.addTask(makeTask("pending"));
		await arrive(a, emptyDbText("db-2", "r-other"), "file replaced", true);
		expect(announced(a)).toEqual([["pending", "saved"]]);
		await a.store.close();
		await arrive(a, text, "file replaced", false);
		expect(announced(a)).toEqual([]);
	});

	it("#315: once they are in a copy, a damaged file shows the version without them", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const locked = lock(a);
		await save(a, "e1");
		locked.restore();
		await reopen(a);
		expect(announced(a)).toEqual([["e1", "saved"]]);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["saved"]);
	});

	it("#315: the file was gone and is back as it was: they are in the copy, told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const text = a.dbText();
		a.fs.files.delete(a.dbPath);
		await save(a, "e1", "e2");
		await arrive(a, text, "file replaced", false);
		await expectToldOnce(a, ["e1", "e2", "saved"], "saved");
	});

	it.each([
		{ name: "a save", file: (text: string) => text, kept: ["e1", "e2", "saved"] },
		{ name: "a save, and the file was replaced", file: () => theirs(emptyDbText()), kept: ["e1", "e2", "saved"] },
	])("#315: local storage that lost what it was told after $name: the copy still has the last edit", async ({ file, kept }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		const { lastWritten } = a.local;
		a.local.lastWritten = new Map(lastWritten);
		const locked = lock(a);
		await save(a, "e1", "e2");
		locked.restore();
		a.local.lastWritten = lastWritten;
		await arrive(a, file(a.dbText()), "file replaced", false);
		expect(announced(a)).toEqual([kept]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it.each<{ name: string; act: (a: Harness) => Promise<void> }>([
		{
			name: "a write that failed after the whole file landed",
			act: async (a) => {
				a.fs.failNextWrite((p) => p === a.dbPath, 1_000_000);
				await save(a, "e1");
			},
		},
		{
			name: "a write that failed after the whole file landed, and the file was damaged and came back",
			act: async (a) => {
				a.fs.failNextWrite((p) => p === a.dbPath, 1_000_000);
				await save(a, "e1");
				const text = a.dbText();
				a.fs.files.set(a.dbPath, damaged(text));
				await a.store.handleExternalChange();
				a.fs.files.set(a.dbPath, text);
				await a.store.handleExternalChange();
				expect(announced(a)).toEqual([]);
			},
		},
		{
			name: "a write that failed after the whole file landed, and another device went on from it",
			act: async (a) => {
				a.fs.failNextWrite((p) => p === a.dbPath, 1_000_000);
				await save(a, "e1");
				a.fs.files.set(a.dbPath, theirs(a.dbText()));
				await a.store.handleExternalChange();
				expect(announced(a)).toEqual([]);
			},
		},
		{
			name: "a write that failed, and the one after it",
			act: async (a) => {
				a.fs.failNextWrite((p) => p === a.dbPath);
				await save(a, "e1", "e2");
			},
		},
		{
			name: "a save refused because the file had changed",
			act: async (a) => {
				a.fs.files.set(a.dbPath, theirs(a.dbText()));
				await save(a, "e1");
				expect(announced(a)).toEqual([["e1", "saved"]]);
				await save(a, "e2");
			},
		},
		{
			name: "a save refused because the file had changed, with no save after it",
			act: async (a) => {
				a.fs.files.set(a.dbPath, theirs(a.dbText()));
				await save(a, "e1");
				expect(announced(a)).toEqual([["e1", "saved"]]);
			},
		},
		{
			name: "edits kept as a copy when the database closed",
			act: async (a) => {
				const locked = lock(a);
				await save(a, "e1");
				await a.store.close();
				locked.restore();
				expect(a.events.filter((e) => e.type === "pending-saved-as-conflict")).toHaveLength(1);
			},
		},
		{
			name: "edits kept as a copy when the database closed, whose write had landed after all",
			act: async (a) => {
				landUnseen(a);
				await save(a, "e1");
				const locked = lock(a);
				await a.store.close();
				locked.restore();
				expect(a.events.filter((e) => e.type === "pending-saved-as-conflict")).toHaveLength(1);
			},
		},
		{
			name: "edits kept as a copy when the file was damaged and the database closed",
			act: async (a) => {
				const locked = lock(a);
				await save(a, "e1");
				locked.restore();
				const text = a.dbText();
				a.fs.files.set(a.dbPath, damaged(text));
				await a.store.handleExternalChange();
				await a.store.close();
				a.fs.files.set(a.dbPath, text);
				expect(a.events.filter((e) => e.type === "pending-saved-as-conflict")).toHaveLength(1);
			},
		},
		{
			name: "edits written by Restore backup after the file was damaged",
			act: async (a) => {
				a.fs.files.set(a.dbPath, damaged(a.dbText()));
				await save(a, "e1");
				await a.store.restoreRecovered();
				expect(a.store.data.tasks.has("e1")).toBe(true);
			},
		},
	])("#315: $name: nothing is told on the next open, nor after 60 saves elsewhere", async ({ act }) => {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		await act(a);
		const told = a.events.filter((e) => e.type === "lost-revision");
		expect(told).toEqual([]);
		await reopen(a);
		expect(announced(a)).toEqual([]);
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await save(b, ...Array.from({ length: 60 }, () => "busy"));
		await arrive(a, b.dbText(), "file replaced", false);
		expect(announced(a)).toEqual([]);
	});
});

describe("Restore backup", () => {
	/** A damaged file of which the backups hold an older state only: this device's own files are gone. */
	async function shownWithoutLastEdit(): Promise<{ a: Harness; saved: string }> {
		const a = harness();
		await a.store.open();
		await saveHourly(a, "shown", 1);
		await save(a, "mine");
		await a.store.close();
		const saved = a.dbText();
		removeUnder(a, OWN_FILES);
		a.fs.files.set(a.dbPath, damaged(saved));
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["shown0"]);
		return { a, saved };
	}

	it("#315: of a state without this device's last edit says so once", async () => {
		const { a } = await shownWithoutLastEdit();
		const last = a.local.getLastWritten("db-1");
		await a.store.restoreRecovered();
		expect(a.events.filter((e) => e.type === "lost-revision")).toEqual([{ type: "lost-revision", revision: last, path: null }]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#348: of a state that has the last edit of this device more than 50 saves of 0.6.0 ago says nothing", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		const theirs = withRevisions(descendants(a.dbText(), 60, "b"), null);
		await arrive(a, theirs, "file replaced", true);
		a.fs.files.set(a.dbPath, damaged(theirs));
		await a.store.handleExternalChange();
		await a.store.restoreRecovered();
		expect(announced(a)).toEqual([]);
	});

	it("#348: says so before the file is written, so an app killed right after that write has told it", async () => {
		const { a } = await shownWithoutLastEdit();
		let told: string[] = [];
		const write = interceptWrite(a, (p) => p === a.dbPath, () => {
			told = a.events.map((e) => e.type);
		});
		await a.store.restoreRecovered();
		expect(write.hits).toBe(1);
		expect(told).toContain("lost-revision");
	});

	it("#348: when the file is damaged in another way by then, the backup is restored and both damaged texts have a copy", async () => {
		const { a, saved } = await shownWithoutLastEdit();
		const other = damaged(damaged(saved));
		a.fs.files.set(a.dbPath, other);
		a.clock.advance(1000);
		await a.store.restoreRecovered();
		expect(a.store.readOnlyState).toBeNull();
		expect([...load(a.dbText()).tasks.keys()]).toEqual(["shown0"]);
		expect(filesUnder(a, `${ROOT}/conflicts/`).map(([, text]) => text)).toEqual([damaged(saved), other]);
	});

	it.each([true, false])("#348: on two devices, of one state: the version of the other one has the same records, so nothing is told, nor once an edit follows it (Logwell open: %s)", async (open) => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		const b = a.device("d-b", "nothing");
		b.local.setKnownDbId("db-1");
		for (const [path, text] of filesUnder(a, `${ROOT}/`)) b.fs.files.set(path, text);
		const broken = damaged(a.dbText());
		for (const h of [a, b]) {
			h.fs.files.set(h.dbPath, broken);
			await reopen(h);
			await h.store.restoreRecovered();
		}
		expect(revisionOf(a.dbText())).not.toBe(revisionOf(b.dbText()));
		if (!open) await a.store.close();
		await arrive(a, b.dbText(), "file replaced", open);
		expect(announced(a)).toEqual([]);
		await a.store.close();
		await save(b, "theirs");
		await arrive(a, b.dbText(), "file replaced", false);
		expect(announced(a)).toEqual([]);
		await save(b, "mine");
		await arrive(a, b.dbText(), "file replaced", true);
		expect(announced(a)).toEqual([]);
	});

	it("#315: says nothing when the file is whole again by then", async () => {
		const { a, saved } = await shownWithoutLastEdit();
		a.fs.files.set(a.dbPath, saved);
		await a.store.restoreRecovered();
		expect([...a.store.data.tasks.keys()].sort()).toEqual(["mine", "shown0"]);
		expect(a.events.filter((e) => e.type === "lost-revision")).toEqual([]);
	});

	it.each([
		{ name: "found in the backups", open: false },
		{ name: "that was open, with an edit no file has", open: true },
	])("#315: of the last state, $name, says nothing", async ({ open }) => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		a.fs.files.set(a.dbPath, damaged(a.dbText()));
		if (open) await save(a, "pending");
		else await reopen(a);
		await a.store.restoreRecovered();
		expect(a.events.filter((e) => e.type === "lost-revision")).toEqual([]);
		await a.store.close();
		await reopen(a);
		expect(a.store.data.tasks.size).toBe(open ? 2 : 1);
		expect(announced(a)).toEqual([]);
	});
});

describe("backups that do not lead to the last save any more", () => {
	const lostIn = (h: Harness) => h.events.flatMap((e) => (e.type === "lost-revision" ? [{ partial: e.partial, tasks: e.path === null ? null : [...load(h.fs.files.get(e.path)!).tasks.keys()].sort() }] : []));
	/** Loses every full copy that holds this task: the file, or all but its start, as a crash can leave it. */
	const loseCopiesWith = (h: Harness, id: string, cutShort: boolean): void => {
		for (const [path, text] of filesUnder(h, ROOT)) {
			if (!path.endsWith(".cpbase") || !text.includes(`"id":"${id}"`)) continue;
			if (cutShort) h.fs.files.set(path, text.slice(0, text.indexOf("\n") + 20));
			else h.fs.files.delete(path);
		}
	};
	/** Saves a task that reaches the database file and no backup. */
	async function saveUnseen(a: Harness, id: string): Promise<void> {
		const full = interceptWrite(a, (p) => p !== a.dbPath, () => {
			throw new Error("The folder is locked.");
		});
		// The entry of the save, the second try after it, and the first entry of the next session.
		for (let i = 0; i < 3; i++) a.fs.failNextWrite((p) => p === JOURNAL_PATH);
		await save(a, id);
		full.restore();
		expect(a.dbText()).toContain(`"id":"${id}"`);
		expect(a.fs.files.get(JOURNAL_PATH)).not.toContain(`"id":"${id}"`);
	}
	/** `forked` and `restored`: the tasks in the copy when another version came, and when Restore backup wrote what was shown. */
	const LOST: { name: string; act: (a: Harness) => Promise<void>; forked: string[]; restored: string[] | null }[] = [
		{
			name: "no backup took the last save",
			act: async (a) => {
				await save(a, "one", "two");
				await saveUnseen(a, "last");
			},
			forked: ["one", "two"],
			// What is shown has them.
			restored: null,
		},
		...[true, false].map((cutShort) => ({
			name: `the newest copies are ${cutShort ? "cut short" : "gone"} and only the journal has the last edits`,
			act: async (a: Harness) => {
				await save(a, "one");
				a.clock.advance(SNAPSHOT_INTERVAL_MS);
				await save(a, "two", "three");
				loseCopiesWith(a, "two", cutShort);
			},
			forked: ["theirs", "three", "two"],
			restored: ["three", "two"],
		})),
		{
			name: "the newest copies are gone, an earlier one is left and the journal has the last edits",
			act: async (a) => {
				await save(a, "one");
				await saveHourly(a, "h", 1);
				await save(a, "between");
				await saveHourly(a, "i", 1);
				await save(a, "last");
				loseCopiesWith(a, "i0", false);
			},
			forked: ["h0", "i0", "last", "one"],
			restored: ["h0", "i0", "last", "one"],
		},
	];
	async function worn(act: (a: Harness) => Promise<void>): Promise<{ a: Harness; theirs: string }> {
		const a = harness();
		await a.store.open();
		const theirs = descendant(a.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
		await act(a);
		return { a, theirs };
	}

	it.each(LOST)("#348: $name, and another version came: what is left is in a copy that is told as incomplete, once", async ({ act, forked }) => {
		const { a, theirs } = await worn(act);
		await arrive(a, theirs, "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: true, tasks: forked }]);
		await expectToldOnce(a, forked, "theirs");
	});

	it.each(LOST)("#348: $name, and Restore backup writes what is left: the rest is in a copy that is told as incomplete, once", async ({ act, restored }) => {
		const { a } = await worn(act);
		a.fs.files.set(a.dbPath, damaged(a.dbText()));
		await reopen(a);
		await a.store.restoreRecovered();
		expect(lostIn(a)).toEqual([restored === null ? { partial: undefined, tasks: null } : { partial: true, tasks: restored }]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#348: the app is killed before such a copy is told: the next open tells the same one, still as incomplete", async () => {
		const { a, theirs } = await worn(LOST.at(-1)!.act);
		a.fs.files.set(a.dbPath, theirs);
		const files = new Map(a.fs.files);
		const lastWritten = new Map(a.local.lastWritten);
		await reopen(a);
		const [copy] = filesUnder(a, `${ROOT}/conflicts/`);
		a.fs.files.clear();
		for (const [path, text] of [...files, copy!]) a.fs.files.set(path, text);
		a.local.lastWritten = lastWritten;
		a.clock.advance(1000);
		await reopen(a);
		expect(a.events.filter((e) => e.type === "lost-revision")).toMatchObject([{ path: copy![0], partial: true }]);
		expect(filesUnder(a, `${ROOT}/conflicts/`)).toHaveLength(1);
	});

	it("#348: no backup took the last save, and another device went on from an earlier one: the copy has this device's edits, not the other one's", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const early = a.dbText();
		await save(a, "two");
		await saveUnseen(a, "last");
		const b = a.device("d-b", "backups");
		b.fs.files.set(b.dbPath, early);
		await b.store.open();
		await saveHourly(b, "other", 1);
		a.clock.set(b.clock.now().toISOString());
		await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: true, tasks: ["one", "two"] }]);
	});

	/** Damages the file while what is not saved cannot be kept as a copy (`writable`: the paths that can be written), and kills the app. */
	async function killedWithout(a: Harness, writable: (path: string) => boolean = () => false): Promise<void> {
		const full = interceptWrite(a, (p) => !writable(p), () => {
			throw new Error("The disk is full.");
		});
		a.fs.files.set(a.dbPath, damaged(a.dbText()));
		await a.store.handleExternalChange();
		full.restore();
	}
	const imported = (a: Harness) => collectionsOf(withTask(load(emptyDbText()), makeTask("imported", { createdAt: a.clock.now().toISOString() })).next);
	const theirsNow = descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
	const isConflict = (p: string): boolean => p.startsWith(`${ROOT}/conflicts/`);

	it.each([
		{ name: "never written", copy: "none", lags: false },
		{ name: "never written, with local storage behind", copy: "none", lags: true },
		{ name: "cut short", copy: "cut short", lags: false },
		{ name: "cut short, with local storage behind", copy: "cut short", lags: true },
		{ name: "there", copy: "whole", lags: false },
	])("#348: a replacement of all records reached neither the file nor a backup, the app was killed, and its conflict copy is $name: what is left is told, once", async ({ copy, lags }) => {
		const a = harness();
		await a.store.open();
		await save(a, "one", "two");
		const text = a.dbText();
		const lastWritten = new Map(a.local.lastWritten);
		const full = interceptWrite(a, () => true, () => {
			throw new Error("The disk is full.");
		});
		await a.store.replaceAll(imported(a), null);
		full.restore();
		await killedWithout(a, copy === "none" ? () => false : isConflict);
		expect(a.dbText()).toBe(damaged(text));
		for (const [path, kept] of filesUnder(a, `${ROOT}/conflicts/`)) if (copy === "cut short") a.fs.files.set(path, kept.slice(0, kept.indexOf("\n") + 20));
		if (lags) a.local.lastWritten = lastWritten;
		a.clock.advance(1000);
		await arrive(a, theirsNow, "file replaced", false);
		expect(lostIn(a)).toEqual([copy === "whole" ? { partial: undefined, tasks: ["imported"] } : { partial: true, tasks: ["one", "two"] }]);
		await expectToldOnce(a, copy === "whole" ? ["imported"] : ["one", "two"], "theirs");
	});

	it("#348: an edit was not saved, its conflict copy was never written, and the newest full copies are gone: it is in what is left, from the journal, told once", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		await a.store.replaceAll(collectionsOf(a.store.data), "pre-import");
		a.addTask(makeTask("pending"));
		await killedWithout(a);
		loseCopiesWith(a, "one", false);
		await arrive(a, theirsNow, "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: true, tasks: ["one", "pending"] }]);
		await expectToldOnce(a, ["one", "pending"], "theirs");
	});

	it.each([
		{ name: "the version that came", inBackup: false },
		{ name: "a backup of another device", inBackup: true },
	])("#348: every full copy is gone, and $name has the first of the edits: the copy keeps what was made of that one there", async ({ inBackup }) => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const theirs = descendant(a.dbText(), (d) => withTask(d, { ...d.tasks.get("one")!, title: "Edited there", modifiedAt: "2026-10-01T10:30:00.000Z" }).next, "r-theirs");
		await a.store.replaceAll(collectionsOf(a.store.data), "pre-import");
		await save(a, "last");
		loseCopiesWith(a, "one", false);
		if (inBackup) a.fs.files.set(`${ROOT}/devices/d-b.hourly-20261001T110000000Z~20261001T110000000Z~r-theirs.cpbase`, theirs);
		await arrive(a, inBackup ? descendant(emptyDbText(), (d) => d, "r-another") : theirs, "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: true, tasks: ["last", "one"] }]);
		const [copy] = await a.store.listConflicts();
		expect(load(a.fs.files.get(copy!.path)!).tasks.get("one")!.title).toBe("Edited there");
	});

	const inAFullCopy = (a: Harness) => a.store.replaceAll(collectionsOf(a.store.data), "pre-import");
	/** Shortening the journal left the start of it out, up to the save of `id`. */
	const cutAfter = (a: Harness, id: string): void => {
		const entries = parseJournal(a.fs.files.get(JOURNAL_PATH)!);
		a.fs.files.set(JOURNAL_PATH, entries.slice(entries.findIndex((e) => e.ops.some((op) => op.id === id)) + 1).map(journalLine).join(""));
	};
	it.each<{ name: string; to: (zero: string) => string; then: (a: Harness) => Promise<void> | void; told: string[]; left: string[] }>([
		{ name: "another device's version", to: () => descendant(emptyDbText(), (d) => withTask(d, makeTask("loaded")).next, "r-loaded"), then: inAFullCopy, told: ["told", "zero"], left: ["final", "last"] },
		{ name: "an earlier version of its own", to: (zero) => zero, then: inAFullCopy, told: ["told", "zero"], left: ["final", "last", "zero"] },
		{ name: "one of its own that the journal has no save of any more", to: (zero) => zero, then: (a) => cutAfter(a, "zero"), told: ["told", "zero"], left: ["final", "last"] },
	])("#348: every full copy is gone after this device went on from $name: the copy has its edits up to there and since, not what was told then", async ({ to, then, told, left }) => {
		const a = harness();
		await a.store.open();
		await save(a, "zero");
		const zero = a.dbText();
		await save(a, "told");
		await arrive(a, to(zero), "file replaced", true);
		expect(announced(a)).toEqual([told]);
		for (const c of await a.store.listConflicts()) await a.store.resolveConflict(c.path);
		await then(a);
		await save(a, "last");
		await a.store.close();
		for (const [path] of filesUnder(a, ROOT)) if (path.endsWith(".cpbase")) a.fs.files.delete(path);
		await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("final")).next, "r-final"), "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: true, tasks: left }]);
	});

	it.each([
		{ name: "damaged", became: damaged },
		{ name: "one of a newer version", became: (text: string) => atSchema(descendant(text, (d) => d, "r-newer"), 99) },
	])("#348: no backup took the last save, the file is $name now, and the app was killed: the next open still finds that save", async ({ became }) => {
		const a = harness();
		await a.store.open();
		await save(a, "one");
		const full = interceptWrite(a, (p) => p !== a.dbPath, () => {
			throw new Error("The folder is locked.");
		});
		for (let i = 0; i < 2; i++) a.fs.failNextWrite((p) => p === JOURNAL_PATH);
		await save(a, "last");
		full.restore();
		expect(a.fs.files.get(JOURNAL_PATH)).not.toContain(`"id":"last"`);
		a.fs.files.set(a.dbPath, became(a.dbText()));
		await a.store.handleExternalChange();
		await arrive(a, theirsNow, "file replaced", false);
		await expectToldOnce(a, ["last", "one"], "theirs");
	});

	it.each([
		{ name: "this version", as: (e: JournalEntry): JournalEntry => e },
		{ name: "0.7.0", as: ({ rev, base, at, ops, own, after }: JournalEntry): JournalEntry => ({ rev, base, at, ops, own, after }) },
	])("#348: only a full copy from before this device went on from another version is left, and $name shortened the journal since: the edits told then are not in what is left", async ({ as }) => {
		const a = harness();
		await a.store.open();
		await save(a, "zero");
		await saveHourly(a, "told", 1);
		await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("loaded")).next, "r-loaded"), "file replaced", true);
		expect(announced(a)).toEqual([["told0", "zero"]]);
		for (const c of await a.store.listConflicts()) await a.store.resolveConflict(c.path);
		await saveHourly(a, "last", 1);
		await a.store.close();
		loseCopiesWith(a, "loaded", false);
		expect(filesUnder(a, ROOT).some(([path, text]) => path.startsWith(SNAPSHOTS) && text.includes(`"id":"told0"`))).toBe(true);
		const entries = parseJournal(a.fs.files.get(JOURNAL_PATH)!);
		expect(entries.every((e) => e.base === null)).toBe(true);
		a.fs.files.set(JOURNAL_PATH, entries.map((e) => journalLine(as(e))).join(""));
		await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("final")).next, "r-final"), "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: true, tasks: ["final", "last0"] }]);
	});

	it.each([
		{ name: "without a later edit, which was told", to: (ours: string) => descendant(ours, (d) => withTask(d, makeTask("loaded")).next, "r-loaded"), told: [["later", "zero0"]] },
		{ name: "60 saves of 0.6.0 on, with every edit", to: (_ours: string, later: string) => withRevisions(descendants(later, 60, "loaded"), null), told: [] },
	])("#348: this device went on from a version $name, and of the full copies only one from before is left: its edits are in what is left", async ({ to, told }) => {
		const a = harness();
		await a.store.open();
		await saveHourly(a, "zero", 1);
		const ours = a.dbText();
		await save(a, "later");
		await arrive(a, to(ours, a.dbText()), "file replaced", true);
		expect(announced(a)).toEqual(told);
		await saveHourly(a, "last", 1);
		await a.store.close();
		for (const [path, text] of filesUnder(a, ROOT)) if (path.endsWith(".cpbase") && revisionOf(text) !== revisionOf(ours)) a.fs.files.delete(path);
		await arrive(a, theirsNow, "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: true, tasks: ["last0", "zero0"] }]);
	});

	it("#348: another version has all that is left: the notice names no copy", async () => {
		const { a } = await worn(LOST[0]!.act);
		const { meta, ...records } = load(a.dbText());
		const tasks = new Map([...records.tasks].filter(([id]) => id !== "last"));
		await arrive(a, serializeDb({ ...records, tasks, meta: { ...meta, revision: "r-theirs", history: [], deviceRevisions: new Map() } }), "file replaced", false);
		expect(lostIn(a)).toEqual([{ partial: undefined, tasks: null }]);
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
		await reopen(a);
		await a.store.close();
		removeUnder(a, SNAPSHOTS);
		expect(ownBases(a)).toHaveLength(2);
		a.fs.files.delete(ownBases(a)[0]!);
		return { a, later };
	}

	it("#315: a file that goes back to before the edit brings that later version as the copy", async () => {
		const { a } = await movedOn(3);
		await arrive(a, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		await expectToldOnce(a, ["mine"], "theirs");
	});

	it("#315: the edit is found when it left the history of the newest copy, which goes on from the copies that hold it", async () => {
		const { a, later } = await movedOn(20);
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		// Versions of 0.6.0, which name no device's last revision.
		for (const [path, text] of filesUnder(a, OWN_FILES)) if (path !== JOURNAL_PATH) a.fs.files.set(path, withRevisions(text, null));
		const stamp = a.clock.now().toISOString().replace(/[-:.]/gu, "");
		a.fs.files.set(`${SNAPSHOTS}hourly-${stamp}~${stamp}~r-c0035.cpbase`, withRevisions(descendants(later, 35, "c"), null));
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

describe("more saves elsewhere than a file's history holds", () => {
	const LONG = 60;
	const saveMany = (h: Harness): Promise<void> => save(h, ...Array.from({ length: LONG }, (_, i) => `theirs${i}`));

	/** Both start with the task "common"; A then does `edit`, and the other device saves 60 times without having seen it. */
	async function longFork(edit: (a: Harness) => Promise<void>): Promise<{ a: Harness; text: string }> {
		const a = harness();
		await a.store.open();
		await save(a, "common");
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await edit(a);
		await saveMany(b);
		a.clock.set(b.clock.now().toISOString());
		return { a, text: b.dbText() };
	}

	it.each([
		{ state: "open", open: true, arrival: "file replaced" as const },
		{ state: "closed", open: false, arrival: "file replaced" as const },
		{ state: "open", open: true, arrival: "file damaged, then valid" as const },
		{ state: "closed", open: false, arrival: "file damaged, then valid" as const },
	])("#315: $arrival while Logwell is $state: an edit the other device never saw is in the copy, told once", async ({ open, arrival }) => {
		const { a, text } = await longFork((h) => save(h, "mine"));
		expect(readHeader(text)?.history).not.toContain("r-000000000000");
		if (!open) await a.store.close();
		await arrive(a, text, arrival, open);
		await expectToldOnce(a, ["common", "mine"], "theirs0");
	});

	it("#315: an edit of a task both have is kept too, on the first open after an update from 0.6.0", async () => {
		const { a, text } = await longFork((h) => save(h, "common"));
		await a.store.close();
		asOlderVersion(a);
		await arrive(a, withRevisions(text, null), "file replaced", false);
		expect(announced(a)).toEqual([["common"]]);
		const lost = a.events.find((e) => e.type === "lost-revision");
		expect(a.fs.files.get(lost?.type === "lost-revision" ? lost.path! : "")).toContain("Edited 2026");
	});

	/** The file another device has after it went on from this one's: as it wrote it, or as 0.6.0 does. */
	const WRITERS = [
		{ writer: "a device with this version", as: (text: string) => text },
		{ writer: "a device with 0.6.0", as: (text: string) => withRevisions(text, null) },
	];

	it.each(WRITERS.flatMap((w) => [true, false].map((open) => ({ ...w, open, state: open ? "open" : "closed" }))))(
		"#315: $writer had seen every edit, Logwell $state here: nothing is told",
		async ({ as, open }) => {
			const a = harness();
			await a.store.open();
			await save(a, "common", "mine");
			const b = a.device("d-b", "nothing");
			await b.store.open();
			await saveMany(b);
			await save(b, "mine");
			if (!open) await a.store.close();
			await arrive(a, as(b.dbText()), "file replaced", open);
			expect(readHeader(a.dbText())?.history).not.toContain(a.local.getLastWritten("db-1"));
			expect(announced(a)).toEqual([]);
			expect(await a.store.listConflicts()).toEqual([]);
		},
	);

	it.each(WRITERS.flatMap((w) => [true, false].map((open) => ({ ...w, open, state: open ? "open" : "closed" }))))(
		"#315: $writer never saw the last edit, Logwell $state here: it is in the copy, told once",
		async ({ as, open }) => {
			const { a, text } = await longFork((h) => save(h, "mine"));
			if (!open) await a.store.close();
			await arrive(a, as(text), "file replaced", open);
			await expectToldOnce(a, ["common", "mine"], "theirs0");
		},
	);

	it.each([
		{ names: ["d-b"], older: "none of them with 0.6.0" },
		{ names: ["d-b", "d-c"], older: "none of them with 0.6.0" },
		{ names: ["d-b", "d-c"], older: "the last one with 0.6.0", as: (text: string) => withRevisions(text, null) },
	])("#315: devices that take turns, $names.length besides this one, $older, never see a notice", async ({ names, as }) => {
		const a = harness();
		await a.store.open();
		const all = [a, ...names.map((id) => a.device(id, "nothing"))];
		for (const h of all.slice(1)) await h.store.open();
		for (let turn = 0; turn < 7; turn++) {
			const h = all[turn % all.length]!;
			// One edits what another one made last, the way it goes with one shared list.
			await save(h, `last${turn - 1}`, ...Array.from({ length: LONG }, () => "busy"), `last${turn}`);
			const older = as !== undefined && h === all.at(-1);
			const text = older ? as(h.dbText()) : h.dbText();
			for (const [i, other] of all.entries()) {
				if (other === h) continue;
				other.clock.set(h.clock.now().toISOString());
				// Every other time it was closed meanwhile.
				const open = (turn + i) % 2 === 0;
				if (!open) await other.store.close();
				await arrive(other, text, "file replaced", open);
				expect(announced(other), `turn ${turn}, ${other.dbPath} ${i}`).toEqual([]);
			}
		}
	});

	/** A task that carries an old date, as an import or a restored backup brings it. */
	const addOld = async (h: Harness, id: string): Promise<void> => {
		h.addTask(makeTask(id, { createdAt: "2020-01-01T10:00:00.000Z", modifiedAt: "2020-01-01T10:00:00.000Z" }));
		await h.saveNow();
		h.clock.advance(60_000);
	};

	it.each(WRITERS)("#315: $writer never saw this device's first save, of a task with an old date: it is in the copy, told once", async ({ as }) => {
		const a = harness();
		await a.store.open();
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await save(b, "common");
		a.fs.files.set(a.dbPath, b.dbText());
		await a.store.handleExternalChange();
		await addOld(a, "old");
		await saveMany(b);
		await a.store.close();
		a.clock.set(b.clock.now().toISOString());
		await arrive(a, as(b.dbText()), "file replaced", false);
		await expectToldOnce(a, ["common", "old"], "theirs0");
	});

	it("#315: an older edit of this device in a version of 0.6.0 it took over, missing 60 saves later: it is in the copy, told once", async () => {
		const a = harness();
		await a.store.open();
		const c = a.device("d-c", "nothing");
		await save(a, "mine1");
		const taken = withRevisions(descendant(a.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), null);
		await save(a, "mine2");
		await arrive(a, taken, "file replaced", true);
		expect(announced(a)).toEqual([["mine1", "mine2"]]);
		await a.store.close();
		await c.store.open();
		await saveMany(c);
		await arrive(a, c.dbText(), "file replaced", false);
		await expectToldOnce(a, ["mine1", "theirs"], "theirs0");
	});

	it.each([
		{ name: "an older task", gone: "common", told: [] },
		// Nothing in the file of 0.6.0 tells this from a task it never saw.
		{ name: "the task saved last here", gone: "mine", told: [["common", "mine"]] },
	])("#315: a device with 0.6.0 had seen every edit and deleted $name for good: $told.length notices", async ({ gone, told }) => {
		const a = harness();
		await a.store.open();
		await save(a, "common", "mine");
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await saveMany(b);
		await a.store.close();
		const text = descendant(b.dbText(), (d) => ({ ...d, tasks: new Map([...d.tasks].filter(([id]) => id !== gone)) }), "r-deleted");
		await arrive(a, withRevisions(text, null), "file replaced", false);
		expect(announced(a)).toEqual(told);
	});

	it("#315: a device with 0.6.0 had seen every edit, changed the last one and deleted an older task: nothing is told", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "common");
		// Two changes in one save, in the same moment, are the save that both have seen.
		const now = a.clock.now().toISOString();
		for (const title of ["first", "second"]) a.addTask(makeTask("twice", { title, createdAt: now, modifiedAt: now }));
		await a.saveNow();
		a.clock.advance(60_000);
		await save(a, "last");
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await saveMany(b);
		await save(b, "last");
		await a.store.close();
		const text = descendant(b.dbText(), (d) => ({ ...d, tasks: new Map([...d.tasks].filter(([id]) => id !== "common")) }), "r-deleted");
		await arrive(a, withRevisions(text, null), "file replaced", false);
		expect(announced(a)).toEqual([]);
	});

	it("#315: a record saved again as it was does not pass for an edit that a device with 0.6.0 has seen", async () => {
		const { a, text } = await longFork(async (h) => {
			await save(h, "mine");
			// What an undone change of it leaves.
			h.addTask(h.store.data.tasks.get("common")!);
			await h.saveNow();
		});
		await a.store.close();
		await arrive(a, withRevisions(text, null), "file replaced", false);
		await expectToldOnce(a, ["common", "mine"], "theirs0");
	});

	it("#315: an undone edit that a device with 0.6.0 has seen, but not that it was undone, is in the copy as it is here", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "common");
		const before = a.store.data.tasks.get("common")!;
		await save(a, "common");
		const b = a.device("d-b", "nothing");
		await b.store.open();
		a.addTask(before);
		await a.saveNow();
		await saveMany(b);
		await a.store.close();
		await arrive(a, withRevisions(b.dbText(), null), "file replaced", false);
		const [told] = a.events.filter((e) => e.type === "lost-revision");
		expect(load(a.fs.files.get(told!.path!)!).tasks.get("common")).toEqual(before);
	});

	it("#315: an edit made while such a file is compared is in a copy", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "common", "mine");
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await saveMany(b);
		const list = a.fs.list.bind(a.fs);
		a.fs.list = async (dir) => {
			a.fs.list = list;
			a.addTask(makeTask("typed"));
			return list(dir);
		};
		await arrive(a, withRevisions(b.dbText(), null), "file replaced", true);
		expect(announced(a)).toEqual([["common", "mine", "typed"]]);
	});

	it.each([
		{ name: "first save", older: false },
		{ name: "last save with 0.6.0", older: true },
	])("#315: this device's $name, of a task that another device changed later without having seen it, is in the copy", async ({ older }) => {
		const b = harness();
		await b.store.open();
		await save(b, "common");
		const a = b.device("d-a", "nothing");
		if (older) {
			// The names start on the other device, from a version that this one had with 0.6.0.
			b.fs.files.set(b.dbPath, withRevisions(b.dbText(), null));
			a.fs.files.set(a.dbPath, b.dbText());
			await reopen(b);
		}
		await a.store.open();
		a.clock.advance(60_000);
		await save(a, "common");
		if (older) {
			await a.store.close();
			asOlderVersion(a);
		}
		b.clock.advance(300_000);
		await saveMany(b);
		await save(b, "common");
		await arrive(a, b.dbText(), "file replaced", false);
		expect(announced(a)).toEqual([["common"]]);
	});

	it("#315: a deletion that a device with 0.6.0 never saw is kept too", async () => {
		const { a, text } = await longFork(async (h) => {
			h.store.commit({ ...h.store.data, tasks: new Map() }, [{ c: "tasks", id: "common", v: null }]);
			await h.saveNow();
		});
		await a.store.close();
		await arrive(a, withRevisions(text, null), "file replaced", false);
		await expectToldOnce(a, [], "common");
	});

	it("#315: this device's later saves, back after it went on from an older one of them, are no loss of that one", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "old");
		const older = a.dbText();
		await saveMany(a);
		const later = a.dbText();
		await arrive(a, older, "file replaced", true);
		expect(announced(a)).toHaveLength(1);
		await arrive(a, later, "file replaced", true);
		expect(announced(a)).toEqual([]);
	});

	it("#315: this device's later saves on top of another version, back after an older save of its own, leave that one's edit in a copy", async () => {
		const a = harness();
		await a.store.open();
		const start = a.dbText();
		await save(a, "old");
		const older = a.dbText();
		await arrive(a, descendant(start, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", true);
		await saveMany(a);
		const later = a.dbText();
		await arrive(a, older, "file replaced", true);
		await a.store.close();
		await arrive(a, later, "file replaced", false);
		expect(announced(a)).toEqual([["old"]]);
	});

	it("#315: after a version of 0.6.0 that had every edit, one of another device that has them too is no loss", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		const [b, c] = [a.device("d-b", "nothing"), a.device("d-c", "nothing")];
		for (const h of [b, c]) await h.store.open();
		await saveMany(c);
		await save(b, ...Array.from({ length: LONG }, (_, i) => `other${i}`));
		await a.store.close();
		await arrive(a, withRevisions(c.dbText(), null), "file replaced", false);
		await a.store.close();
		await arrive(a, b.dbText(), "file replaced", false);
		expect(announced(a)).toEqual([]);
	});

	it("#315: a save kept in a copy that had landed after all counts as this device's last, 60 saves later", async () => {
		const a = harness();
		const b = a.device("d-b", "nothing");
		await a.store.open();
		await b.store.open();
		await save(a, "mine");
		await save(b, "theirs");
		await arrive(a, b.dbText(), "file replaced", true);
		landUnseen(a);
		await save(a, "landed");
		const locked = interceptWrite(a, (p) => p === a.dbPath, () => {
			throw new Error("file locked");
		});
		await a.store.close();
		locked.restore();
		await reopen(a);
		await arrive(b, a.dbText(), "file replaced", true);
		await saveMany(b);
		await a.store.close();
		await arrive(a, descendant(b.dbText(), (d) => ({ ...d, tasks: new Map([...d.tasks].filter(([id]) => id !== "theirs")) }), "r-deleted"), "file replaced", false);
		expect(announced(a)).toEqual([]);
	});

	it.each<{ name: string; choose: (h: Harness, path: string) => Promise<void> }>([
		{ name: "keeping mine", choose: async (h, path) => { await h.store.restoreConflict(path); await h.store.resolveConflict(path); } },
		{ name: "keeping theirs", choose: (h, path) => h.store.resolveConflict(path) },
		{ name: "no choice yet", choose: async () => {} },
	])("#315: after $name, neither the next open nor 60 more saves elsewhere tell it again", async ({ choose }) => {
		for (const open of [true, false]) {
			const { a, text } = await longFork((h) => save(h, "mine"));
			await arrive(a, text, "file replaced", true);
			await choose(a, (await a.store.listConflicts())[0]!.path);
			const kept = (await a.store.listConflicts()).length;
			await a.store.close();
			await reopen(a);
			expect(announced(a)).toEqual([]);
			const b = a.device("d-b", "nothing");
			await b.store.open();
			await saveMany(b);
			if (!open) await a.store.close();
			await arrive(a, b.dbText(), "file replaced", open);
			expect(announced(a)).toEqual([]);
			expect(await a.store.listConflicts()).toHaveLength(kept);
		}
	});

	it("#315: a damaged file shows the later version, although this device's last edit left its history", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		const b = a.device("d-b", "backups");
		await b.store.open();
		// Hourly, so no journal leads from the edit to what is there now.
		await saveHourly(b, "theirs", LONG);
		a.clock.set(b.clock.now().toISOString());
		a.fs.files.set(a.dbPath, damaged(b.dbText()));
		await reopen(a);
		expect(a.store.data.tasks.size).toBe(LONG + 1);
	});
});

describe("the last revision of each device in the header", () => {
	async function opened(text = emptyDbText()): Promise<Harness> {
		const h = harness(text);
		await h.store.open();
		return h;
	}

	it("#315: every save sets the entry of its own device and keeps the others", async () => {
		const a = await opened();
		await save(a, "one", "two");
		const mine = revisionOf(a.dbText());
		expect(revisionsIn(a.dbText())).toEqual({ "start:": "r-000000000000", "d-test": mine });
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await save(b, "three");
		expect(revisionsIn(b.dbText())).toEqual({ "start:": "r-000000000000", "d-test": mine, "d-b": revisionOf(b.dbText()) });
	});

	it("#315: a file without the entry is opened, shown and closed without a change, and read back the same", async () => {
		const text = emptyDbText();
		expect(revisionsIn(text)).toBeUndefined();
		const a = await opened(text);
		await a.store.close();
		expect(a.dbText()).toBe(text);
		expect(a.store.serialize()).toBe(text);
	});

	it("#315: a save after one of 0.6.0, which drops the entry, starts it again from that one", async () => {
		const a = await opened();
		await save(a, "one");
		a.fs.files.set(a.dbPath, withRevisions(descendant(a.dbText(), (d) => d, "r-older"), null));
		await a.store.handleExternalChange();
		await save(a, "two");
		expect(revisionsIn(a.dbText())).toEqual({ "start:": "r-older", "d-test": revisionOf(a.dbText()) });
	});

	it("#315: at most 32 entries are kept, the devices that saved last: the start goes first", async () => {
		const others = [["start:", "r-start"], ...Array.from({ length: 31 }, (_, i) => [`d-${i}`, `r-${i}`])];
		const a = await opened(withRevisions(emptyDbText(), JSON.stringify(Object.fromEntries(others))));
		await save(a, "one", "two");
		const kept = Object.keys(revisionsIn(a.dbText())!);
		expect(kept).toEqual([...others.slice(1).map(([id]) => id), "d-test"]);
		const b = a.device("d-20", "nothing");
		await b.store.open();
		await save(b, "three");
		expect(Object.keys(revisionsIn(b.dbText())!)).toEqual([...kept.filter((id) => id !== "d-20"), "d-20"]);
	});

	it.each([
		{ name: "a list", json: '["r-1"]', kept: { "start:": "r-000000000000" } },
		{ name: "null", json: "null", kept: { "start:": "r-000000000000" } },
		{ name: "a text", json: '"d-a"', kept: { "start:": "r-000000000000" } },
		{ name: "ids and revisions that cannot go in a file name", json: '{"../x":"r-1","d-a":"../r","":"r-1","d-b":"r-b"}', kept: { "d-b": "r-b" } },
		{ name: "revisions of another type", json: '{"d-a":5,"d-c":null,"d-d":["r-1"],"d-b":"r-b"}', kept: { "d-b": "r-b" } },
		{ name: "names every object has", json: '{"__proto__":"r-1","constructor":"r-2"}', kept: Object.fromEntries([["__proto__", "r-1"], ["constructor", "r-2"]]) },
	])("#315: with $name in it, the file opens, stays as it is, and a save writes what is valid", async ({ json, kept }) => {
		const text = withRevisions(emptyDbText(), json);
		const a = await opened(text);
		expect(a.events.map((e) => e.type)).toEqual(["loaded"]);
		expect(a.dbText()).toBe(text);
		await save(a, "one");
		expect(Object.entries(revisionsIn(a.dbText())!)).toEqual([...Object.entries(kept), ["d-test", revisionOf(a.dbText())]]);
	});

	it("#315: a snapshot and an import keep it, and the copy of pending edits names its own revision", async () => {
		const a = await opened();
		await save(a, "one");
		const before = revisionsIn(a.dbText());
		await a.store.snapshot("pre-sync");
		const [snapshot] = await a.store.listSnapshots();
		expect(revisionsIn(a.fs.files.get(snapshot!.path)!)).toEqual(before);
		await a.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-import");
		expect(revisionsIn(a.dbText())).toEqual({ ...before, "d-test": revisionOf(a.dbText()) });
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, descendant(emptyDbText(), (d) => d, "r-theirs"));
		await a.store.handleExternalChange();
		const [copy] = await a.store.listConflicts();
		expect(revisionsIn(a.fs.files.get(copy!.path)!)).toEqual({ ...before, "d-test": copy!.revision });
	});

	it.each([
		{ name: "another device's journal", path: `${ROOT}/devices/d-b.journal.ndjson`, entry: { "start:": "r-000000000000", "d-b": "r-2" }, start: "r-000000000000" },
		{ name: "the journal of a version up to 0.6.0, which names no writer", path: OLD_JOURNAL_PATH, entry: {}, start: "r-2" },
	])("#315: a state recovered with $name has the entry that belongs to it", async ({ path, entry, start }) => {
		const a = await opened();
		const lines = ["r-000000000000", "r-1"].map((base, i): JournalEntry => ({ rev: `r-${i + 1}`, base, at: "2026-10-01T10:00:00.000Z", ops: [{ c: "tasks", id: `t${i}`, v: makeTask(`t${i}`) }] }));
		a.fs.files.set(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["t0", "t1"]);
		expect(revisionsIn(a.store.serialize()) ?? {}).toEqual(entry);
		await a.store.restoreRecovered();
		expect(revisionsIn(a.dbText())).toEqual({ ...entry, "start:": start, "d-test": revisionOf(a.dbText()) });
	});
});

describe("whether a version holds edits another one lacks", () => {
	const at = (time: string): string => `2026-10-01T${time}:00.000Z`;
	const task = (id: string, time: string, title = id) => makeTask(id, { title, modifiedAt: at(time) });
	type Records = Partial<Record<Exclude<keyof DbData, "meta">, [string, unknown][]>>;
	/** A database last written at 12:00 with these records. */
	const db = (records: Records): DbData => {
		const base = load(emptyDbText());
		return { ...base, ...Object.fromEntries(Object.entries(records).map(([c, r]) => [c, new Map(r)])), meta: { ...base.meta, writtenAt: at("12:00") } };
	};
	const tasks = (...list: ReturnType<typeof makeTask>[]): [string, unknown][] => list.map((t) => [t.id, t]);
	const trash = (time: string, ...list: ReturnType<typeof makeTask>[]): [string, unknown][] => [["b1", { batchId: "b1", deletedAt: at(time), tasks: list }]];
	/** What both have seen: the newest edit is from 11:30. */
	const seen = task("seen", "11:30");
	const tag = { ...makeTag("home"), modifiedAt: at("11:45") };
	const section = { ...makeSection("s1", "inbox"), modifiedAt: at("11:45") };
	const done = { taskId: "seen", occurrenceDate: "2026-10-01", status: "done", resolvedAt: at("11:45"), auto: false, completedOn: "2026-10-01", due: day("2026-10-01") };

	it.each<{ name: string; ours: Records; theirs: Records; held: boolean }>([
		{ name: "the same records", ours: { tasks: tasks(seen) }, theirs: { tasks: tasks(seen) }, held: false },
		{ name: "a task edited later here", ours: { tasks: tasks(seen, task("t", "10:01")) }, theirs: { tasks: tasks(seen, task("t", "10:00")) }, held: true },
		{ name: "a task edited later there", ours: { tasks: tasks(seen, task("t", "10:00")) }, theirs: { tasks: tasks(seen, task("t", "10:01")) }, held: false },
		{ name: "a difference at the same time, such as a followed note rename", ours: { tasks: tasks(task("t", "10:00")) }, theirs: { tasks: tasks(task("t", "10:00", "other")) }, held: false },
		{ name: "a task written after the last edit both have", ours: { tasks: tasks(seen, task("t", "11:45")) }, theirs: { tasks: tasks(seen) }, held: true },
		{ name: "a tag written after it", ours: { tasks: tasks(seen), tags: [["home", tag]] }, theirs: { tasks: tasks(seen) }, held: true },
		{ name: "a section written after it", ours: { tasks: tasks(seen), sections: [["s1", section]] }, theirs: { tasks: tasks(seen) }, held: true },
		{ name: "a day done after it", ours: { tasks: tasks(seen), occurrenceRecords: [["seen:2026-10-01", done]] }, theirs: { tasks: tasks(seen) }, held: true },
		{ name: "an older task that is not there, imported here or purged there", ours: { tasks: tasks(seen, task("t", "09:00")) }, theirs: { tasks: tasks(seen) }, held: true },
		{ name: "a link that a sync removed there", ours: { tasks: tasks(seen), syncLinks: [["task:t", { kind: "task", logwellId: "t", ttId: "tt", modifiedAt: at("11:45") }]] }, theirs: { tasks: tasks(seen) }, held: false },
		{ name: "a calendar link made here", ours: { tasks: tasks(seen), calendarLinks: [["seen", makeCalendarLink("seen", { modifiedAt: at("11:45") })]] }, theirs: { tasks: tasks(seen) }, held: false },
		{ name: "nothing in common", ours: { tasks: tasks(task("t", "09:00")), categories: [] }, theirs: { categories: [] }, held: true },
		{ name: "a task in the Trash there", ours: { tasks: tasks(seen, task("t", "11:45")) }, theirs: { tasks: tasks(seen), trash: trash("11:50", task("t", "11:45")) }, held: false },
		{ name: "a task edited here and in the Trash there with the older text", ours: { tasks: tasks(seen, task("t", "11:45")) }, theirs: { tasks: tasks(seen), trash: trash("11:50", task("t", "10:00")) }, held: true },
		{ name: "a task deleted here and still shown there", ours: { tasks: tasks(seen), trash: trash("11:45", task("t", "09:00")) }, theirs: { tasks: tasks(seen, task("t", "09:00")) }, held: true },
		{ name: "a deleted task purged there", ours: { tasks: tasks(seen), trash: trash("11:45", task("t", "09:00")) }, theirs: { tasks: tasks(seen) }, held: false },
		{ name: "a task edited here, then deleted, and still in the Trash there with the older text", ours: { tasks: tasks(seen), trash: trash("11:45", task("t", "11:40")) }, theirs: { tasks: tasks(seen), trash: trash("11:45", task("t", "09:00")) }, held: true },
		{ name: "a record without a time that differs", ours: { savedFilters: [["f", { id: "f", name: "a" }]] }, theirs: { savedFilters: [["f", { id: "f", name: "b" }]] }, held: true },
		{ name: "a record without a time that is the same", ours: { savedFilters: [["f", { id: "f", name: "a" }]] }, theirs: { savedFilters: [["f", { name: "a", id: "f" }]] }, held: false },
		{ name: "a record without a time that is not there", ours: { savedFilters: [["f", { id: "f" }]] }, theirs: {}, held: true },
	])("#315: $name: $held", ({ ours, theirs, held }) => {
		// The Inbox both start with is older than every edit here.
		expect(holdsEditsMissingFrom(db(ours), db(theirs))).toBe(held);
	});
});

describe("calendar links and a version that cannot hold them", () => {
	const LINK = makeCalendarLink("mine");
	const linksIn = (text: string) => [...load(text).calendarLinks.values()];
	/** The calendar links in each copy the user was told about. */
	const linksTold = (h: Harness) => h.events.flatMap((e) => (e.type === "conflict" || e.type === "lost-revision" ? [e.path === null ? [] : linksIn(h.fs.files.get(e.path)!)] : []));
	const unlinked = (d: DbData): DbData => ({ ...d, calendarLinks: new Map() });

	/** A device that saved the task "mine" and then its link, with the file from before the link. */
	async function linked(): Promise<{ a: Harness; before: string }> {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		const before = a.dbText();
		a.setCalendarLinks([LINK]);
		await a.saveNow();
		a.clock.advance(60_000);
		return { a, before };
	}

	/** What another device made of the file: `ours` with the link, `before` without it. */
	const VERSIONS: { version: string; make: (ours: string, before: string) => string }[] = [
		{ version: "dropped them", make: (ours) => asSchema8(descendant(ours, (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs")) },
		{ version: "never saw them", make: (_ours, before) => descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs") },
		{ version: "never saw them, 60 saves on", make: (_ours, before) => descendants(descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), 60, "b") },
		{ version: "never saw them, 60 saves on with 0.6.0", make: (_ours, before) => withRevisions(descendants(descendant(withRevisions(before, null), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), 60, "b"), null) },
	];

	it.each(VERSIONS.flatMap((v) => ARRIVALS.flatMap((arrival) => [true, false].map((open) => ({ ...v, arrival, open, state: open ? "open" : "closed" })))))(
		"$arrival while Logwell is $state, by one that $version: they are in the copy, told once",
		async ({ make, arrival, open }) => {
			const { a, before } = await linked();
			const theirs = make(a.dbText(), before);
			expect(readHeader(theirs)?.schemaVersion).toBe(8);
			if (!open) await a.store.close();
			await arrive(a, theirs, arrival, open);
			expect(linksTold(a)).toEqual([[LINK]]);
			await expectToldOnce(a, ["mine"], "theirs");
		},
	);

	/** A file of another device that this one, on an older build, wrote from its backups: it goes on from our last save, without the links. */
	async function sharedCopyWithoutLinks(links = [LINK]): Promise<Harness> {
		const { a } = await linked();
		a.setCalendarLinks(links);
		await a.saveNow();
		await a.store.close();
		a.clock.advance(60_000);
		const theirs = asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs"));
		const stamp = a.clock.now().toISOString().replace(/[-:.]/gu, "");
		a.fs.files.set(`${ROOT}/devices/d-b.hourly-${stamp}~${stamp}~r-theirs.cpbase`, theirs);
		a.fs.files.set(a.dbPath, damaged(theirs));
		await reopen(a);
		expect([...a.store.data.tasks.keys()].sort()).toEqual(["mine", "theirs"]);
		return a;
	}

	it("Restore backup of a state that went on from ours without the links keeps them in a copy, told once, and the version stays 9", async () => {
		const a = await sharedCopyWithoutLinks();
		await a.store.restoreRecovered();
		expect(linksTold(a)).toEqual([[LINK]]);
		expect(readHeader(a.dbText())?.schemaVersion).toBe(9);
		await expectToldOnce(a, ["mine"], "theirs");
	});

	it("Restore backup of such a state when the last link was removed before: the version stays 9 and nothing is told", async () => {
		const a = await sharedCopyWithoutLinks([]);
		await a.store.restoreRecovered();
		expect(readHeader(a.dbText())?.schemaVersion).toBe(9);
		expect(announced(a)).toEqual([]);
	});

	it("#348: a newer file that goes on from ours came, then an older one: ours is in a copy that can be read, beside that of the newer one, told once", async () => {
		const { a, before } = await linked();
		a.fs.files.set(a.dbPath, atSchema(descendant(a.dbText(), (d) => d, "r-newer"), 10));
		await a.store.handleExternalChange();
		await arrive(a, descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", true);
		const [view, ours, ...more] = a.events.flatMap((e) => (e.type === "conflict" || e.type === "lost-revision" ? [e] : []));
		expect(view).toMatchObject({ type: "conflict", newer: true });
		expect(linksIn(a.fs.files.get(ours!.path!)!)).toEqual([LINK]);
		expect(more).toEqual([]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("edits kept when a newer file came, then a file that cannot hold the links of the newer one: both are in a copy", async () => {
		const { a, before } = await linked();
		const other = makeCalendarLink("other");
		const newer = atSchema(descendant(a.dbText(), (d) => ({ ...withTask(d, makeTask("other")).next, calendarLinks: new Map([["other", other]]) }), "r-newer"), 10);
		a.addTask(makeTask("pending"));
		a.fs.files.set(a.dbPath, newer);
		await a.store.handleExternalChange();
		expect(a.store.readOnlyState?.reason).toBe("newer-schema");
		await arrive(a, descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", true);
		const told = a.events.filter((e) => e.type === "conflict");
		expect(told.map((e) => e.newer)).toEqual([undefined, true]);
		expect((await a.store.listConflicts()).map((c) => [c.path, c.kind]).sort()).toEqual([[told[0]!.path, "conflict"], [told[1]!.path, "newer-copy"]].sort());
		const [ours, view] = told.map((e) => a.fs.files.get(e.path)!);
		expect(linksIn(ours!)).toEqual([LINK]);
		expect([...load(ours!).tasks.keys()]).toEqual(["mine", "pending"]);
		// The copy of the newer file keeps its version, so only a build that knows it reads it.
		expect(readHeader(view!)?.schemaVersion).toBe(10);
		expect(view).toContain('"event":"other.ics"');
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});
});

describe("calendar links that a version without them dropped, unseen at first", () => {
	const linksIn = (text: string) => [...load(text).calendarLinks.keys()].sort();
	/** The links in each copy the user was told about; null for a notice without a copy. */
	const linksTold = (h: Harness) => h.events.flatMap((e) => (e.type === "conflict" || e.type === "lost-revision" ? [e.path === null ? null : linksIn(h.fs.files.get(e.path)!)] : []));
	const links = (h: Harness, ...ids: string[]) => h.setCalendarLinks([...h.store.data.calendarLinks.values(), ...ids.map((id) => makeCalendarLink(id))]);
	const unlinked = (d: DbData): DbData => ({ ...d, calendarLinks: new Map() });

	/** A device that saved the task "mine" and its link, and the file it wrote before that. */
	async function linked(): Promise<{ a: Harness; before: string }> {
		const a = harness();
		await a.store.open();
		await save(a, "first");
		const before = a.dbText();
		await saveHourly(a, "h", 1);
		await save(a, "mine");
		links(a, "mine");
		await a.saveNow();
		return { a, before };
	}

	/** What the file is after a device without calendar links saved it on top of ours, then one with them that made a link of its own. */
	async function linkedAgain(a: Harness, unseen = 0): Promise<string> {
		const older = asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-older"));
		const b = a.device("d-b", "nothing");
		b.fs.files.set(b.dbPath, older);
		await b.store.open();
		links(b, "theirs");
		await b.saveNow();
		await b.store.close();
		return descendants(b.dbText(), unseen, "c");
	}

	it.each([0, 60].flatMap((unseen) => ARRIVALS.flatMap((arrival) => [true, false].map((open) => ({ unseen, arrival, open, state: open ? "open" : "closed" })))))(
		"$arrival while Logwell is $state, by one that has other links by now, $unseen saves on: ours are in the copy, told once",
		async ({ unseen, arrival, open }) => {
			const { a } = await linked();
			const theirs = await linkedAgain(a, unseen);
			expect(readHeader(theirs)?.schemaVersion).toBe(9);
			if (!open) await a.store.close();
			await arrive(a, theirs, arrival, open);
			expect(linksTold(a)).toEqual([["mine"]]);
			await expectToldOnce(a, ["first", "h0", "mine"], "theirs");
		},
	);

	it.each([0, 60].flatMap((unseen) => [true, false].map((open) => ({ unseen, open, state: open ? "open" : "closed" }))))(
		"a link removed on another device that has them, while Logwell is $state, $unseen saves on: nothing is told",
		async ({ unseen, open }) => {
			const { a } = await linked();
			const b = a.device("d-b", "nothing");
			await b.store.open();
			b.setCalendarLinks([]);
			await b.saveNow();
			links(b, "first");
			await b.saveNow();
			if (!open) await a.store.close();
			await arrive(a, descendants(b.dbText(), unseen, "c"), "file replaced", open);
			expect(linksTold(a)).toEqual([]);
			expect([...a.store.data.calendarLinks.keys()]).toEqual(["first"]);
		},
	);

	it.each([true, false].flatMap((open) => [0, 3].flatMap((saves) => [false, true].map((removed) => ({ open, saves, removed, state: open ? "open" : "closed", then: removed ? "one is removed there on purpose" : "nothing changes" })))))(
		"#348: links dropped and made again on another device, with $saves saves here after them, come while Logwell is $state, and $then: nothing is told, however little the backups have by then",
		async ({ open, saves, removed }) => {
			const { a } = await linked();
			await save(a, ...Array.from({ length: saves }, (_, i) => `after${i}`));
			const older = asSchema8(descendant(a.dbText(), unlinked, "r-older"));
			const b = a.device("d-b", "nothing");
			b.fs.files.set(b.dbPath, older);
			await b.store.open();
			links(b, "mine", "first");
			await b.saveNow();
			if (!open) await a.store.close();
			await arrive(a, b.dbText(), "file replaced", open);
			expect(linksTold(a)).toEqual([]);
			await a.store.close();
			withoutCopies(a, false);
			if (removed) {
				b.setCalendarLinks([makeCalendarLink("first")]);
				await b.saveNow();
			}
			for (let i = 0; i < 3; i++) {
				await arrive(a, b.dbText(), "file replaced", false);
				expect(linksTold(a)).toEqual([]);
				await a.store.close();
			}
		},
	);

	it("#348: dropped links that this device has in a full copy of a later save, by one that has other links by now: they are in the copy, told once", async () => {
		const { a } = await linked();
		await saveHourly(a, "i", 1);
		const theirs = await linkedAgain(a);
		await a.store.close();
		await arrive(a, theirs, "file replaced", false);
		expect(linksTold(a)).toEqual([["mine"]]);
		await expectToldOnce(a, ["first", "h0", "i0", "mine"], "theirs");
	});

	it("#348: dropped links, and the app was killed before their copy was told of: that one is told, although no other backup has them any more", async () => {
		const { a } = await linked();
		await a.store.close();
		const files = new Map(a.fs.files);
		const lastWritten = new Map(a.local.lastWritten);
		const theirs = asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs"));
		await arrive(a, theirs, "file replaced", false);
		const [copy] = filesUnder(a, `${ROOT}/conflicts/`);
		a.fs.files.clear();
		for (const [path, text] of files) if (!path.endsWith(".cpbase")) a.fs.files.set(path, text);
		const lines = a.fs.files.get(JOURNAL_PATH)!.trimEnd().split("\n").map((line) => JSON.parse(line) as JournalEntry);
		a.fs.files.set(JOURNAL_PATH, lines.map((e) => `${JSON.stringify({ ...e, base: null, ops: [] })}\n`).join(""));
		a.fs.files.set(...copy!);
		a.local.lastWritten = lastWritten;
		a.clock.advance(1000);
		await arrive(a, theirs, "file replaced", false);
		expect(a.events.flatMap((e) => (e.type === "lost-revision" ? [e.path] : []))).toEqual([copy![0]]);
	});

	/** Uses an older version of Logwell here, which cannot read the file and the copies with links: it goes on from `before` and saves "later". */
	async function usedOlder(a: Harness, before: string, { logs = true } = {}): Promise<void> {
		await a.store.close();
		const older = a.device("d-test", "nothing");
		older.fs.files.set(older.dbPath, before);
		await older.store.open();
		older.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(older, "later");
		await older.store.close();
		a.clock.set(older.clock.now().toISOString());
		a.fs.files.set(a.dbPath, older.dbText());
		for (const [path, text] of filesUnder(older, SNAPSHOTS)) a.fs.files.set(path, text);
		a.local.setLastWritten("db-1", older.local.getLastWritten("db-1")!);
		if (!logs) return;
		const lines = (h: Harness) => h.fs.files.get(JOURNAL_PATH)!.trimEnd().split("\n").map((line) => JSON.parse(line) as JournalEntry);
		const [last] = lines(a).slice(-1);
		const added = lines(older).map((e, i) => ({ ...e, linksStart: undefined, after: i === 0 ? last!.rev : e.after }));
		a.fs.files.set(JOURNAL_PATH, a.fs.files.get(JOURNAL_PATH)! + added.map((e) => `${JSON.stringify(e)}\n`).join(""));
	}

	const OLDER = [
		{ version: "0.7.0", logs: true },
		{ version: "0.6.0, which logs elsewhere,", logs: false },
	];
	it.each(OLDER)("$version was used for a while on this device: the state with links is in a copy, told once on the next open", async ({ logs }) => {
		const { a, before } = await linked();
		await usedOlder(a, before, { logs });
		await reopen(a);
		expect(linksTold(a)).toEqual([["mine"]]);
		await expectToldOnce(a, ["first", "h0", "mine"], "later");
	});

	it.each(OLDER)("$version was used for a while on this device, then another version came: both states are in a copy, told once", async ({ logs }) => {
		const { a, before } = await linked();
		await usedOlder(a, before, { logs });
		a.fs.files.set(a.dbPath, descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
		await reopen(a);
		expect(announced(a).map((ids) => ids.join())).toEqual(["first,later", "first,h0,mine"]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it.each([true, false].flatMap((restore) => [true, false].map((dropped) => ({ restore, dropped, from: dropped ? "it without the links" : "an earlier one" }))))("0.7.0 was used on this device and went on from $from, and the file is damaged now (Restore backup: $restore): the state with links is in a copy, told once", async ({ restore, dropped }) => {
		const { a, before } = await linked();
		await usedOlder(a, dropped ? asSchema8(descendant(a.dbText(), unlinked, "r-older")) : before);
		const sound = a.dbText();
		a.fs.files.set(a.dbPath, damaged(sound));
		await reopen(a);
		expect(a.store.data.tasks.has("later")).toBe(true);
		if (restore) await a.store.restoreRecovered();
		else {
			a.fs.files.set(a.dbPath, sound);
			await a.store.handleExternalChange();
		}
		expect(linksTold(a)).toEqual([["mine"]]);
		await expectToldOnce(a, ["first", "h0", "mine"], "later");
	});

	it("#348: 0.7.0 was used after links were dropped, and links were made and dropped again elsewhere: both states with links are in a copy, told once", async () => {
		const { a } = await linked();
		await usedOlder(a, asSchema8(descendant(a.dbText(), unlinked, "r-older")));
		const b = a.device("d-b", "backups");
		await b.store.open();
		links(b, "first");
		await b.saveNow();
		await b.store.close();
		a.fs.files.set(a.dbPath, damaged(b.dbText()));
		await reopen(a);
		expect([...a.store.data.calendarLinks.keys()]).toEqual(["first"]);
		a.events.length = 0;
		a.fs.files.set(a.dbPath, asSchema8(descendant(b.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs")));
		await a.store.handleExternalChange();
		expect(linksTold(a)).toEqual([["first"], ["mine"]]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it.each([
		{ name: "the shortened journal still has them", logged: true, told: ["mine"] },
		{ name: "nothing has them any more", logged: false, told: [] },
	])("#348: 0.7.0 saved here without the links, no full copy has them, and another version came: $name, and the copy is told as incomplete, once", async ({ logged, told }) => {
		const { a, before } = await linked();
		const lines = a.fs.files.get(JOURNAL_PATH)!.trimEnd().split("\n").map((line) => JSON.parse(line) as JournalEntry);
		a.fs.files.set(JOURNAL_PATH, lines.map((e) => `${JSON.stringify({ ...e, base: null, ops: logged && e === lines.at(-1) ? e.ops : [] })}\n`).join(""));
		await usedOlder(a, asSchema8(descendant(a.dbText(), unlinked, "r-older")));
		for (const path of ownBases(a)) if (path.endsWith(".cpbase")) a.fs.files.delete(path);
		await arrive(a, descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		const lost = a.events.flatMap((e) => (e.type === "lost-revision" ? [{ partial: e.partial, links: linksIn(a.fs.files.get(e.path!)!) }] : []));
		expect(lost).toEqual([{ partial: undefined, links: [] }, { partial: true, links: told }]);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("#348: a state with links was found again after 0.7.0 was used here: links removed on purpose since then are not told once links are dropped and made again", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "first");
		const older = a.dbText();
		const b = a.device("d-b", "nothing");
		await b.store.open();
		links(b, "first", "removed");
		await b.saveNow();
		await save(a, "lost");
		await arrive(a, b.dbText(), "file replaced", true);
		expect(announced(a)).toEqual([["first", "lost"]]);
		await a.store.close();
		// 0.7.0 was opened on an earlier file, and says that it went on from there.
		const [last] = a.fs.files.get(JOURNAL_PATH)!.trimEnd().split("\n").slice(-1).map((line) => JSON.parse(line) as JournalEntry);
		const went: JournalEntry = { rev: revisionOf(older)!, base: revisionOf(older), at: a.clock.now().toISOString(), ops: [], own: revisionOf(older), after: last!.rev };
		a.fs.files.set(JOURNAL_PATH, `${a.fs.files.get(JOURNAL_PATH)!}${JSON.stringify(went)}\n`);
		a.local.setLastWritten("db-1", went.rev);
		b.setCalendarLinks([makeCalendarLink("first")]);
		await b.saveNow();
		await arrive(a, b.dbText(), "file replaced", false);
		expect(announced(a)).toEqual([]);
		await a.store.close();
		const c = a.device("d-c", "nothing");
		c.fs.files.set(c.dbPath, asSchema8(descendant(b.dbText(), unlinked, "r-older")));
		await c.store.open();
		links(c, "first");
		await c.saveNow();
		await arrive(a, c.dbText(), "file replaced", false);
		expect(announced(a)).toEqual([]);
	});

	it.each<{ name: string; act: (a: Harness, before: string) => Promise<void> }>([
		{ name: "another version came", act: async (a, before) => void a.fs.files.set(a.dbPath, descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs")) },
		{ name: "0.7.0 was used here", act: usedOlder },
		{
			name: "0.7.0 was used here, and a version that goes on from its last save came",
			act: async (a, before) => {
				await usedOlder(a, before);
				a.fs.files.set(a.dbPath, descendant(a.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
			},
		},
	])("#348: $name: the loss is told before the journal says that this device goes on, so an app killed right after that has told it", async ({ act }) => {
		const { a, before } = await linked();
		await act(a, before);
		const append = a.fs.append.bind(a.fs);
		const toldBy: number[] = [];
		a.fs.append = async (path, data) => {
			toldBy.push(announced(a).length);
			await append(path, data);
		};
		await reopen(a);
		expect(toldBy).toEqual([1]);
	});

	it("#348: dropped links that were told of and whose copy was dismissed: Restore backup later says nothing, however often", async () => {
		const { a } = await linked();
		await a.store.close();
		await arrive(a, asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs")), "file replaced", false);
		expect(linksTold(a)).toEqual([["mine"]]);
		for (const c of await a.store.listConflicts()) await a.store.resolveConflict(c.path);
		for (const open of [true, false]) {
			await save(a, `later${open}`);
			a.events.length = 0;
			a.fs.files.set(a.dbPath, damaged(a.dbText()));
			await (open ? a.store.handleExternalChange() : reopen(a));
			await a.store.restoreRecovered();
			expect(linksTold(a)).toEqual([]);
			expect(readHeader(a.dbText())?.schemaVersion).toBe(8);
		}
	});

	it("an older version was used, and the copy of the state with links cannot be written: the next open tells", async () => {
		const { a, before } = await linked();
		await usedOlder(a, before);
		const full = interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), () => {
			throw new Error("The disk is full.");
		});
		await expect(reopen(a)).rejects.toThrow("The disk is full.");
		full.restore();
		await reopen(a);
		expect(linksTold(a)).toEqual([["mine"]]);
	});

	it.each([
		{ name: "new here", saved: false },
		{ name: "that saved before the link", saved: true },
		{ name: "that 0.7.0 brought to that version", saved: false, went: true },
	])("Restore backup on a device $name, of a version that dropped another device's links: they are in a copy, and the version stays 9", async ({ saved, went = false }) => {
		const { a, before } = await linked();
		await a.store.close();
		a.clock.advance(60_000);
		const theirs = asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs"));
		const stamp = a.clock.now().toISOString().replace(/[-:.]/gu, "");
		a.fs.files.set(`${ROOT}/devices/d-b.hourly-${stamp}~${stamp}~r-theirs.cpbase`, theirs);
		const here = a.device("d-new", "backups");
		// The hint of a device whose last save was made before the link.
		if (saved) here.local.setLastWritten("db-1", revisionOf(before)!);
		if (went) {
			const entry: JournalEntry = { rev: "r-theirs", base: "r-theirs", at: a.clock.now().toISOString(), ops: [], own: null };
			here.fs.files.set(`${ROOT}/devices/d-new.journal.ndjson`, `${JSON.stringify(entry)}\n`);
		}
		// Cut short: the header still names the database, which this device may never have seen.
		here.fs.files.set(here.dbPath, theirs.slice(0, -20));
		await here.store.open();
		expect(here.store.data.tasks.has("theirs")).toBe(true);
		await here.store.restoreRecovered();
		expect(linksTold(here)).toEqual([["mine"]]);
		expect(readHeader(here.dbText())?.schemaVersion).toBe(9);
		await expectToldOnce(here, ["first", "h0", "mine"], "theirs");
	});

	it("an older version already kept a copy of our state without them in the shared folder: they are in a copy of their own, told once", async () => {
		const { a, before } = await linked();
		await a.store.close();
		const { revision } = a.store.data.meta;
		await a.store.backupStore!.writeConflict(asSchema8(serializeDb({ ...unlinked(load(a.dbText())), meta: { ...load(a.dbText()).meta, schemaVersion: 8, linksStart: undefined } })), revision);
		a.clock.advance(60_000);
		await arrive(a, descendant(before, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		expect(linksTold(a)).toEqual([["mine"]]);
		await expectToldOnce(a, ["first", "h0", "mine"], "theirs");
	});

	/** The backups lose what is in their full copies: the files, or all but the start of each, as a crash can leave them. */
	const withoutCopies = (h: Harness, cutShort: boolean): void => {
		for (const [path, text] of filesUnder(h, BACKUP_ROOT)) {
			if (!path.endsWith(".cpbase")) continue;
			if (cutShort) h.fs.files.set(path, text.slice(0, text.indexOf("\n") + 20));
			else h.fs.files.delete(path);
		}
	};

	it.each([
		{ name: "gone", cutShort: false, logged: true, told: ["mine"] },
		{ name: "cut short", cutShort: true, logged: true, told: ["mine"] },
		{ name: "gone, and the journal without its edits", cutShort: false, logged: false, told: null },
		{ name: "cut short, and the journal without its edits", cutShort: true, logged: false, told: null },
	])("a version without them came, and every full copy is $name: they are told once, with what the journal has of them", async ({ cutShort, logged, told }) => {
		const { a } = await linked();
		await a.store.close();
		withoutCopies(a, cutShort);
		if (!logged) {
			const lines = a.fs.files.get(JOURNAL_PATH)!.trimEnd().split("\n").map((line) => JSON.parse(line) as JournalEntry);
			a.fs.files.set(JOURNAL_PATH, lines.map((e) => `${JSON.stringify({ ...e, base: null, ops: [] })}\n`).join(""));
		}
		await arrive(a, asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs")), "file replaced", false);
		expect(linksTold(a)).toEqual([told]);
		// The copy has what came since too, so keeping it drops nothing.
		await expectToldOnce(a, told === null ? [] : ["first", "h0", "mine", "theirs"], "theirs");
	});

	it("#348: only the backup of a later version without them is left, and one with the same records that does not go on from ours came: the loss of the links is told as incomplete, once", async () => {
		const { a, before } = await linked();
		await a.store.close();
		withoutCopies(a, false);
		a.fs.files.set(JOURNAL_PATH, parseJournal(a.fs.files.get(JOURNAL_PATH)!).map((e) => journalLine({ ...e, base: null, ops: [] })).join(""));
		const later = asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-older"));
		a.fs.files.set(`${ROOT}/devices/d-b.hourly-20261001T200000000Z~20261001T200000000Z~r-older.cpbase`, later);
		await arrive(a, descendant(before, ({ meta }) => ({ ...load(later), meta }), "r-theirs"), "file replaced", false);
		expect(linksTold(a)).toEqual([[]]);
		expect(a.events.filter((e) => e.type === "lost-revision")).toMatchObject([{ partial: true }]);
		await expectToldOnce(a, ["first", "h0", "mine", "theirs"], "theirs");
	});

	it("#348: a version without them came, and only an earlier copy and the journal are left: those they have are told as incomplete, once", async () => {
		const { a } = await linked();
		await saveHourly(a, "i", 1);
		links(a, "first");
		await a.saveNow();
		await saveHourly(a, "j", 1);
		const last = makeCalendarLink("h0");
		a.store.commit({ ...a.store.data, calendarLinks: new Map([...a.store.data.calendarLinks, ["h0", last]]) }, [{ c: "calendarLinks", id: "h0", v: last }]);
		await a.saveNow();
		await a.store.close();
		for (const [path, text] of filesUnder(a, `${ROOT}/`)) if (path.endsWith(".cpbase") && text.includes('"id":"j0"')) a.fs.files.delete(path);
		await arrive(a, asSchema8(descendant(a.dbText(), (d) => withTask(unlinked(d), makeTask("theirs")).next, "r-theirs")), "file replaced", false);
		expect(linksTold(a)).toEqual([["h0", "mine"]]);
		expect(a.events.filter((e) => e.type === "lost-revision")).toMatchObject([{ partial: true }]);
		// The copy has what came since too, so keeping it drops nothing.
		await expectToldOnce(a, ["first", "h0", "i0", "j0", "mine", "theirs"], "theirs");
	});

	it("a device that never had links, and every full copy is gone: a version that goes on from it is taken with no notice", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		withoutCopies(a, false);
		await arrive(a, descendant(a.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"), "file replaced", false);
		expect(linksTold(a)).toEqual([]);
	});

	it.each([0, 60])("another device made the first link, %i saves on: opening its file reads no copy of an earlier state", async (unseen) => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		await a.store.close();
		const b = a.device("d-b", "nothing");
		await b.store.open();
		links(b, "mine");
		await b.saveNow();
		await arrive(a, descendants(b.dbText(), unseen, "c"), "file replaced", false);
		const { revision } = a.store.data.meta;
		await a.store.close();
		const read = a.fs.read.bind(a.fs);
		const copies: string[] = [];
		a.fs.read = async (path) => {
			if (path.startsWith(BACKUP_ROOT) && path.endsWith(".cpbase")) copies.push(path);
			return read(path);
		};
		await reopen(a);
		expect(copies.filter((p) => !p.includes(`~${revision}.`))).toEqual([]);
		expect(announced(a)).toEqual([]);
	});

	it.each([
		{ name: "reads one full copy of it, on the first of them only", gone: false, read: [1, 0, 0] },
		{ name: "stays on it while no full copy of it can be read", gone: true, read: [0, 0, 0] },
	])("#348: a device whose last save is of 0.7.0, which logged nothing about links, only looks at the saves of another one: it $name", async ({ gone, read }) => {
		const a = harness();
		await a.store.open();
		await saveHourly(a, "mine", 1);
		await a.store.close();
		a.fs.files.set(JOURNAL_PATH, parseJournal(a.fs.files.get(JOURNAL_PATH)!).map((e) => journalLine({ ...e, linksStart: undefined })).join(""));
		const logged = a.fs.files.get(JOURNAL_PATH);
		if (gone) removeUnder(a, SNAPSHOTS);
		if (gone) for (const p of ownBases(a)) a.fs.files.delete(p);
		const copies: string[] = [];
		const readFile = a.fs.read.bind(a.fs);
		a.fs.read = async (path) => {
			if (path.startsWith(BACKUP_ROOT) && path.endsWith(".cpbase")) copies.push(path);
			return readFile(path);
		};
		const counts: number[] = [];
		for (let i = 0; i < read.length; i++) {
			copies.length = 0;
			await arrive(a, descendant(a.dbText(), (d) => withTask(d, makeTask(`theirs${i}`)).next, `r-theirs${i}`), "file replaced", false);
			await a.store.close();
			counts.push(copies.length);
			expect(announced(a)).toEqual([]);
		}
		expect(counts).toEqual(read);
		if (gone) expect(a.fs.files.get(JOURNAL_PATH)).toBe(logged);
	});
});

describe("calendar links and edits that do not reach the database file", () => {
	const LINK = makeCalendarLink("pending");
	/** A device whose task "saved" is in the file; `change` adds a task and its link that are not. */
	async function opened(): Promise<{ a: Harness; change: () => void }> {
		const a = harness();
		await a.store.open();
		await save(a, "saved");
		return {
			a,
			change: () => {
				a.addTask(makeTask("pending"));
				a.setCalendarLinks([LINK]);
			},
		};
	}
	/** Whether a text holds both the task and its link; such a one is schema 9. */
	const holdsBoth = (text: string): boolean => {
		const { tasks, calendarLinks, meta } = load(text);
		const both = tasks.has("pending") && tasks.has("saved") && calendarLinks.has("pending");
		if (both) expect(meta.schemaVersion).toBe(9);
		return both;
	};
	const copiesWithBoth = async (a: Harness): Promise<string[]> => (await a.store.listConflicts()).filter((c) => c.kind === "conflict").map((c) => c.path).filter((p) => holdsBoth(a.fs.files.get(p)!));
	/** A version another device saved without having seen the change. */
	const theirs = (a: Harness): string => descendant(a.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
	const isDb = (a: Harness) => (path: string) => path === a.dbPath;

	it.each<{ name: string; end: (a: Harness) => Promise<unknown> }>([
		{ name: "closing", end: (a) => a.store.close() },
		{ name: "a quit", end: (a) => a.store.flushBeforeQuit() },
	])("the file cannot be written until $name: both are in one copy, told once", async ({ end }) => {
		const { a, change } = await opened();
		const broken = interceptWrite(a, isDb(a), () => {
			throw new Error("The file is locked.");
		});
		change();
		await a.saveNow();
		await end(a);
		broken.restore();
		const told = a.events.flatMap((e) => (e.type === "pending-saved-as-conflict" ? [e.path] : []));
		expect(await copiesWithBoth(a)).toEqual(told);
		expect(told).toHaveLength(1);
		await a.store.close();
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it.each(ARRIVALS)("the app is killed after the save was logged and before the file was written, then %s: both are in the copy", async (arrival) => {
		const { a, change } = await opened();
		const other = theirs(a);
		interceptWrite(a, isDb(a), () => {
			throw new Error("The app was killed.");
		}, 1);
		change();
		await a.saveNow();
		await arrive(a, other, arrival, false);
		expect(await copiesWithBoth(a)).toHaveLength(1);
		await expectToldOnce(a, ["pending", "saved"], "theirs");
	});

	it.each(ARRIVALS)("they were not saved yet when the file changed, %s: both are in the copy", async (arrival) => {
		const { a, change } = await opened();
		const other = theirs(a);
		change();
		await arrive(a, other, arrival, true);
		expect(await copiesWithBoth(a)).toHaveLength(1);
		await expectToldOnce(a, ["pending", "saved"], "theirs");
	});

	it("a link made while the copy of the open version is written is in the copy", async () => {
		const { a, change } = await opened();
		a.setCalendarLinks([makeCalendarLink("saved")]);
		await a.saveNow();
		const other = asSchema8(descendant(a.dbText(), (d) => ({ ...withTask(d, makeTask("theirs")).next, calendarLinks: new Map() }), "r-theirs"));
		interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), change, 1);
		await arrive(a, other, "file replaced", true);
		expect(await copiesWithBoth(a)).toHaveLength(1);
		await expectToldOnce(a, ["pending", "saved"], "theirs");
	});

	it("saved links whose copy cannot be written stay open and are told, and the retry takes the other version in beside their copy", async () => {
		const { a, change } = await opened();
		change();
		await a.saveNow();
		const other = asSchema8(descendant(a.dbText(), (d) => ({ ...withTask(d, makeTask("theirs")).next, calendarLinks: new Map() }), "r-theirs"));
		a.events.length = 0;
		const broken = interceptWrite(a, (p) => p.startsWith(`${ROOT}/conflicts/`), () => {
			throw new Error("The disk is full.");
		});
		a.fs.files.set(a.dbPath, other);
		await a.store.handleExternalChange();
		expect(a.events).toEqual([{ type: "save-error", message: "The disk is full." }]);
		expect(a.store.data.calendarLinks.get("pending")).toEqual(LINK);
		expect(a.dbText()).toBe(other);
		broken.restore();
		await a.saveNow();
		expect(await copiesWithBoth(a)).toHaveLength(1);
		await expectToldOnce(a, ["pending", "saved"], "theirs");
	});

	it("a link made while the last save is written is in the file when the app may go", async () => {
		const { a, change } = await opened();
		interceptWrite(a, isDb(a), change, 1);
		a.addTask(makeTask("first"));
		await a.store.flushBeforeQuit();
		expect(holdsBoth(a.dbText())).toBe(true);
	});
});

describe("a device whose file has calendar links and one whose file has none, with one backup folder", () => {
	/** A saved "mine" and its link, B saved "theirs" without having seen them, later. */
	async function eitherWay(): Promise<{ a: Harness; b: Harness }> {
		const a = harness();
		const b = a.device("d-b", "backups");
		await a.store.open();
		await b.store.open();
		await save(a, "mine");
		a.setCalendarLinks([makeCalendarLink("mine")]);
		await a.saveNow();
		b.clock.set(a.clock.now().toISOString());
		b.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(b, "theirs");
		a.clock.set(b.clock.now().toISOString());
		return { a, b };
	}
	const shown = (h: Harness) => ({ tasks: [...h.store.data.tasks.keys()], links: [...h.store.data.calendarLinks.keys()], version: h.store.data.meta.schemaVersion });
	async function damageAndReopen(h: Harness): Promise<void> {
		await h.store.close();
		h.fs.files.set(h.dbPath, damaged(h.dbText()));
		await reopen(h);
		expect(h.store.readOnlyState?.reason).toBe("damaged");
	}

	it("a damaged file shows each device its own last state, and Restore backup writes the version it had", async () => {
		const { a, b } = await eitherWay();
		for (const [h, state] of [
			[a, { tasks: ["mine"], links: ["mine"], version: 9 }],
			[b, { tasks: ["theirs"], links: [], version: 8 }],
		] as const) {
			await damageAndReopen(h);
			expect(shown(h)).toEqual(state);
			await h.store.restoreRecovered();
			expect(readHeader(h.dbText())?.schemaVersion).toBe(state.version);
			expect(announced(h)).toEqual([]);
		}
	});

	it("a device that only knows the state before the link is shown the one that goes on from it, with the link", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "common");
		const b = a.device("d-b", "backups");
		await b.store.open();
		await save(b, "last");
		a.fs.files.set(a.dbPath, b.dbText());
		await a.store.handleExternalChange();
		a.clock.advance(120_000);
		a.setCalendarLinks([makeCalendarLink("common")]);
		await a.saveNow();
		await damageAndReopen(b);
		expect(shown(b)).toEqual({ tasks: ["common", "last"], links: ["common"], version: 9 });
		await b.store.restoreRecovered();
		expect(readHeader(b.dbText())?.schemaVersion).toBe(9);
	});

	it("a database whose last link was removed is recovered as schema 9", async () => {
		const { a } = await eitherWay();
		a.setCalendarLinks([]);
		await a.saveNow();
		await damageAndReopen(a);
		expect(shown(a)).toEqual({ tasks: ["mine"], links: [], version: 9 });
		await a.store.restoreRecovered();
		expect(readHeader(a.dbText())?.schemaVersion).toBe(9);
	});

	it("links that changed are no lost edit: 60 saves of a device with 0.6.0 that has every task are taken with no notice", async () => {
		const a = harness();
		await a.store.open();
		await save(a, "mine");
		const link = makeCalendarLink("mine");
		a.setCalendarLinks([link]);
		await a.saveNow();
		const later = withRevisions(descendants(a.dbText(), 60, "b"), null);
		a.setCalendarLinks([{ ...link, etag: "e2", modifiedAt: a.clock.now().toISOString() }]);
		await a.saveNow();
		a.setCalendarLinks([]);
		await a.saveNow();
		await a.store.close();
		await arrive(a, later, "file replaced", false);
		expect(announced(a)).toEqual([]);
		expect([...a.store.data.calendarLinks.keys()]).toEqual(["mine"]);
	});
});
