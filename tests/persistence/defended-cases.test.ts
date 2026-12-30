import { describe, expect, it } from "vitest";
import type { Task } from "../../src/domain/types";
import { BackupStore, DAILY_KEEP, DEVICE_KEEP, SNAPSHOT_INTERVAL_MS, SNAPSHOT_KEEP } from "../../src/persistence/backups";
import { SAVE_RETRY_MS } from "../../src/persistence/CpbaseStore";
import { chainTo, type JournalEntry, parseJournal } from "../../src/persistence/journal";
import { collectionsOf, CURRENT_SCHEMA_VERSION } from "../../src/persistence/schema";
import { readHeader, revisionOf } from "../../src/persistence/serializer";
import { drainPromises, FakeClock } from "../helpers";
import { asSchema8, atSchema, BACKUP_ROOT, descendant, descendants, emptyDbText, frozenText, harness, type Harness, interceptWrite, JOURNAL_PATH, landUnseen, load, makeCalendarLink, makeTask, OLD_JOURNAL_PATH, OWN_FILES, withTask } from "./fixtures";
import { MemoryFileGateway } from "./memoryGateway";

// The storage protects against one thing going wrong, and there is one section here for each such case: Obsidian is
// killed, a write fails, the file is replaced from outside, it is damaged, it is from a newer Logwell, or from an older
// one. The last sections hold what that relies on: the files of each device, and the names of the devices in the header.

const ROOT = `${BACKUP_ROOT}/db-1`;
const SNAPSHOTS = `${ROOT}/snapshots/`;
/** More saves than the history in a header holds. */
const LONG = 60;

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

const saveLong = (h: Harness): Promise<void> => save(h, ...Array.from({ length: LONG }, (_, i) => `theirs${i}`));

/** Starts a new session on what the files hold then. The one before it is gone, as after a kill, unless it was closed. */
async function reopen(h: Harness): Promise<void> {
	h.store = h.newStore();
	h.events.length = 0;
	await h.store.open();
}

/** A device that opened an empty database and saved these tasks. */
async function saved(...ids: string[]): Promise<Harness> {
	const a = harness();
	await a.store.open();
	await save(a, ...ids);
	return a;
}

const taskIds = (data: { tasks: ReadonlyMap<string, Task> }): string[] => [...data.tasks.keys()].sort();
const inFile = (h: Harness): string[] => taskIds(load(h.dbText()));

/** The files `h` holds under a path. */
const filesUnder = (h: Harness, prefix: string): [string, string][] => [...h.fs.files].filter(([p]) => p.startsWith(prefix)).sort();
const ownBases = (h: Harness): string[] => filesUnder(h, OWN_FILES).map(([p]) => p).filter((p) => p !== JOURNAL_PATH);
const removeUnder = (h: Harness, prefix: string): void => {
	for (const [p] of filesUnder(h, prefix)) h.fs.files.delete(p);
};

/** The tasks in each copy the user was told about. */
const announced = (h: Harness): string[][] =>
	h.events.flatMap((e) => (e.type === "conflict" || e.type === "lost-revision" || e.type === "pending-saved-as-conflict" ? [e.path === null ? [] : taskIds(load(h.fs.files.get(e.path)!))] : []));
const types = (h: Harness): string[] => h.events.map((e) => e.type);

/** What was told is not told again by the next session. */
async function expectQuietNext(h: Harness): Promise<void> {
	await h.store.close();
	await reopen(h);
	expect(announced(h)).toEqual([]);
}

/** The header entry of a database text that names the devices, as it is in the file. */
const revisionsIn = (text: string): Record<string, string> | undefined => (JSON.parse(text) as { deviceRevisions?: Record<string, string> }).deviceRevisions;
/** A database text with this value for that entry, or without one, as 0.6.0 writes it. */
const withRevisions = (text: string, json: string | null): string => {
	const bare = text.replace(/"deviceRevisions":\{[^}]*\},/u, "");
	return json === null ? bare : bare.replace('"writtenBy"', `"deviceRevisions":${json},"writtenBy"`);
};

/** Turns the files and the local storage of a device into what 0.6.0 left: one journal for all devices, and a header that names none. */
function asOlderVersion(h: Harness): void {
	const lines = parseJournal(h.fs.files.get(JOURNAL_PATH) ?? "").filter((e) => e.ops.length > 0);
	removeUnder(h, `${ROOT}/devices/`);
	h.fs.files.set(OLD_JOURNAL_PATH, lines.map(({ rev, base, at, ops }) => `${JSON.stringify({ rev, base, at, ops })}\n`).join(""));
	for (const [p, text] of h.fs.files) if (p.endsWith(".cpbase")) h.fs.files.set(p, withRevisions(text, null));
}

const damaged = (text: string): string => `<<<<<<< HEAD\n${text}`;
/** Another version that goes on from `base`, with one task more. */
const theirs = (base: string): string => descendant(base, (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
const refuse = (): never => {
	throw new Error("disk full");
};
const isOwnCopy = (p: string): boolean => p.startsWith(OWN_FILES) && p.endsWith(".cpbase");
const isShared = (p: string): boolean => p.startsWith(SNAPSHOTS);

/** Puts `text` in the file, with Logwell open or closed. */
async function arrive(h: Harness, text: string, open: boolean): Promise<void> {
	h.events.length = 0;
	if (!open) await h.store.close();
	h.fs.files.set(h.dbPath, text);
	await (open ? h.store.handleExternalChange() : reopen(h));
}

const OPEN = [
	{ state: "open", open: true },
	{ state: "closed", open: false },
];

// -- 1 -----------------------------------------------------------------------

describe("Obsidian is killed", () => {
	/**
	 * Lets `steps` changes of a file through. The next one stops, halfway when it is `torn`, and nothing reaches the disk or
	 * the local storage after it. `behind`: the local storage had not written its last changes yet.
	 */
	function killAfter(h: Harness, steps: number, torn: boolean, behind: boolean): { readonly isDead: boolean; end(): void } {
		const plain = { write: h.fs.write.bind(h.fs), append: h.fs.append.bind(h.fs), remove: h.fs.remove.bind(h.fs) };
		const before = new Map(h.local.lastWritten);
		let left = steps;
		let kept: Map<string, string> | null = null;
		const step = async (act: () => Promise<void>, half: () => void): Promise<void> => {
			if (kept === null && left-- > 0) return act();
			if (kept === null) {
				kept = behind ? before : new Map(h.local.lastWritten);
				if (torn) half();
			}
			throw new Error("The app is gone.");
		};
		h.fs.write = (path, data) => step(() => plain.write(path, data), () => h.fs.files.set(path, data.slice(0, data.length / 2)));
		h.fs.append = (path, data) => step(() => plain.append(path, data), () => h.fs.files.set(path, (h.fs.files.get(path) ?? "") + data.slice(0, data.length / 2)));
		h.fs.remove = (path) => step(() => plain.remove(path), () => undefined);
		return {
			get isDead() {
				return kept !== null;
			},
			end() {
				Object.assign(h.fs, plain);
				if (kept !== null) h.local.lastWritten = kept;
			},
		};
	}

	const SAVES: { name: string; before?: (h: Harness) => Promise<void>; act: (h: Harness) => Promise<void>; from: string[]; to: string[] }[] = [
		{
			name: "a save",
			act: async (h) => {
				h.addTask(makeTask("edit"));
				await h.saveNow();
			},
			from: ["one", "two"],
			to: ["edit", "one", "two"],
		},
		{
			name: "a save that takes the hourly snapshot and shortens the log",
			before: async (h) => h.clock.advance(SNAPSHOT_INTERVAL_MS),
			act: async (h) => {
				h.addTask(makeTask("edit"));
				await h.saveNow();
			},
			from: ["one", "two"],
			to: ["edit", "one", "two"],
		},
		{
			name: "the first save on top of another device's version",
			before: (h) => arrive(h, theirs(h.dbText()), true),
			act: async (h) => {
				h.addTask(makeTask("edit"));
				await h.saveNow();
			},
			from: ["one", "theirs", "two"],
			to: ["edit", "one", "theirs", "two"],
		},
		{
			name: "a replacement of all records",
			act: (h) => h.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), "pre-import"),
			from: ["one", "two"],
			to: ["imported"],
		},
		{
			name: "the last save, when the database closes",
			act: async (h) => {
				h.addTask(makeTask("edit"));
				await h.store.close();
			},
			from: ["one", "two"],
			to: ["edit", "one", "two"],
		},
	];

	it.each(SAVES.flatMap((s) => [false, true].flatMap((torn) => [false, true].map((behind) => ({ ...s, torn, behind, how: torn ? "halfway through" : "before" })))))(
		"$how any step of $name (local storage behind: $behind): what was saved is there, and what was logged too",
		async ({ before, act, from, to, torn, behind }) => {
			for (let steps = 0; ; steps++) {
				const a = await saved("one", "two");
				await before?.(a);
				const lastLogged = (): string | undefined => parseJournal(a.fs.files.get(JOURNAL_PATH)!).at(-1)?.rev;
				const last = lastLogged();
				const kill = killAfter(a, steps, torn, behind);
				await act(a).catch(() => undefined);
				await drainPromises();
				if (!kill.isDead) {
					expect(steps).toBeGreaterThan(1);
					break;
				}
				kill.end();
				const at = `step ${steps}`;
				// The last line is another one: the save, or an older one when the log was cut short while it was shortened. That
				// comes after the file was written.
				const isLogged = lastLogged() !== last;
				await reopen(a);
				if (a.store.readOnlyState !== null) {
					expect(a.store.readOnlyState, at).toMatchObject({ reason: "damaged" });
					expect(taskIds(a.store.data), at).toEqual(isLogged ? to : from);
					await a.store.restoreRecovered();
				}
				const now = taskIds(a.store.data);
				if (now.join() !== to.join()) {
					expect(now, at).toEqual(from);
					expect(announced(a), at).toEqual(isLogged ? [to] : []);
				} else expect(announced(a), at).toEqual([]);
				await expectQuietNext(a);
				// The log goes on, also after a torn line.
				await save(a, "next");
				a.fs.files.set(a.dbPath, damaged(a.dbText()));
				await reopen(a);
				expect(taskIds(a.store.data), at).toEqual([...now, "next"].sort());
			}
		},
	);

	it.each([false, true])("at any step of the upgrade of an older file (halfway: %s): it is there as it was or upgraded, with a backup of it as it was", async (torn) => {
		for (let steps = 0; ; steps++) {
			const text = frozenText(8);
			const a = harness(text);
			const kill = killAfter(a, steps, torn, false);
			await a.store.open().catch(() => undefined);
			if (!kill.isDead) break;
			kill.end();
			const backups = [...a.fs.files].filter(([p]) => p.includes("/pre-migration-")).map(([, copy]) => copy);
			if (a.dbText() !== text) expect(backups, `step ${steps}`).toContain(text);
			await reopen(a);
			if (a.store.readOnlyState !== null) await a.store.restoreRecovered();
			expect(collectionsOf(a.store.data), `step ${steps}`).toEqual(collectionsOf(load(text)));
			expect(load(a.dbText()).meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
			expect(announced(a)).toEqual([]);
		}
	});

	it("a line of the log that a crash cut short is skipped, and the next one starts on its own", async () => {
		const a = await saved("one");
		await a.store.close();
		a.fs.files.set(JOURNAL_PATH, `${a.fs.files.get(JOURNAL_PATH)!}{"rev":"r-torn","ba`);
		await reopen(a);
		await save(a, "two");
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect(taskIds(a.store.data)).toEqual(["one", "two"]);
	});

	it("full copies that a crash cut short, with complete names, are neither used nor push a whole one out", async () => {
		const a = await saved("one", "two");
		for (let i = 0; i < 3; i++) {
			await a.store.close();
			const stamp = a.clock.now().toISOString().replace(/[-:.]/gu, "");
			a.fs.files.set(`${OWN_FILES}hourly-${stamp}~${stamp}~${revisionOf(a.dbText())}.cpbase`, a.dbText().slice(0, -40));
			a.clock.advance(60_000);
			await reopen(a);
			await save(a, `again${i}`);
		}
		expect(ownBases(a).length).toBeLessThanOrEqual(DEVICE_KEEP);
		removeUnder(a, SNAPSHOTS);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect(taskIds(a.store.data)).toEqual(["again0", "again1", "again2", "one", "two"]);
	});

	it("after a save, with the local storage behind, and then three quiet sessions a day apart: the save is still known, and in a copy when a file lacks it", async () => {
		const a = await saved("one");
		const before = a.dbText();
		const behind = new Map(a.local.lastWritten);
		await save(a, "edit");
		a.local.lastWritten = behind;
		for (let i = 0; i < 3; i++) {
			await reopen(a);
			expect(announced(a)).toEqual([]);
			await a.store.close();
			a.clock.advance(24 * SNAPSHOT_INTERVAL_MS);
		}
		a.fs.files.set(a.dbPath, theirs(before));
		await reopen(a);
		expect(announced(a)).toEqual([["edit", "one"]]);
		await expectQuietNext(a);
	});

	it("while a file without our last save is taken over: it is told before the log says that this device goes on", async () => {
		const a = await saved("one");
		const before = a.dbText();
		await save(a, "edit");
		a.fs.files.set(a.dbPath, theirs(before));
		const append = a.fs.append.bind(a.fs);
		const toldBy: number[] = [];
		a.fs.append = async (path, data) => {
			toldBy.push(announced(a).length);
			await append(path, data);
		};
		await reopen(a);
		expect(toldBy).toEqual([1]);
	});

	it.each([
		{ name: "the first save after the update from 0.6.0", before: async (a: Harness) => { await a.store.close(); asOlderVersion(a); await reopen(a); } },
		{ name: "the first save of a session", before: async (a: Harness) => { await a.store.close(); await reopen(a); } },
	])("after $name was logged, with the local storage behind: the edit is in a copy, told once", async ({ before }) => {
		const a = await saved("one");
		await before(a);
		// Another device went on from it, so the log of this one does not lead there from its own last save.
		await arrive(a, theirs(a.dbText()), false);
		expect(announced(a)).toEqual([]);
		const behind = new Map(a.local.lastWritten);
		a.fs.failNextWrite((p) => p === a.dbPath);
		await save(a, "edit");
		a.local.lastWritten = behind;
		await reopen(a);
		expect(announced(a)).toEqual([["edit", "one", "theirs"]]);
		await expectQuietNext(a);
	});
});

// -- 2 -----------------------------------------------------------------------

describe("a write fails", () => {
	const TARGETS: { target: string; match: (h: Harness) => (p: string) => boolean; told: string | null }[] = [
		{ target: "the database file", match: (h) => (p) => p === h.dbPath, told: "save-error" },
		{ target: "the log", match: () => (p) => p === JOURNAL_PATH, told: null },
		{ target: "this device's full copy", match: () => isOwnCopy, told: "backup-error" },
		{ target: "the shared snapshot", match: () => isShared, told: "backup-error" },
	];
	/** Fails every write of a matching path, appends included, until `restore`. */
	function failing(h: Harness, match: (p: string) => boolean): { restore(): void } {
		const append = h.fs.append.bind(h.fs);
		const writes = interceptWrite(h, match, refuse);
		h.fs.append = async (path, line) => (match(path) ? refuse() : append(path, line));
		return {
			restore() {
				writes.restore();
				h.fs.append = append;
			},
		};
	}
	const TRIES = [1, 4];

	it.each(TARGETS.flatMap((t) => TRIES.map((tries) => ({ ...t, tries }))))("$target, $tries times, and then works: every edit is saved, no copy is left and the log leads to the last one", async ({ match, told, tries }) => {
		const a = await saved("one");
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		const down = failing(a, match(a));
		const edits = Array.from({ length: tries }, (_, i) => `edit${i}`);
		await save(a, ...edits);
		if (told !== null) expect(types(a)).toContain(told);
		expect(taskIds(a.store.data)).toEqual([...edits, "one"]);
		down.restore();
		a.scheduler.advance(SAVE_RETRY_MS);
		await drainPromises();
		expect(a.store.isDirty).toBe(false);
		expect(inFile(a)).toEqual([...edits, "one"]);
		await save(a, "last");
		expect(await a.store.listConflicts()).toEqual([]);
		expect(ownBases(a).length).toBeLessThanOrEqual(DEVICE_KEEP);
		await expectQuietNext(a);
		removeUnder(a, SNAPSHOTS);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect(taskIds(a.store.data)).toEqual([...edits, "last", "one"]);
	});

	const ENDS: { end: string; act: (a: Harness) => Promise<void> }[] = [
		{ end: "the database closes", act: (a) => a.store.close() },
		{ end: "Obsidian quits", act: (a) => a.store.flushBeforeQuit() },
		{ end: "Obsidian quits and closes the database after it", act: async (a) => { await a.store.flushBeforeQuit(); await a.store.close(); } },
	];
	it.each(ENDS)("the database file, until $end: the edits are in one copy, told, and not again", async ({ act }) => {
		const a = await saved("one");
		const down = failing(a, (p) => p === a.dbPath);
		await save(a, "edit1", "edit2");
		await act(a);
		down.restore();
		const copies = await a.store.listConflicts();
		expect(copies.map((c) => taskIds(load(a.fs.files.get(c.path)!)))).toEqual([["edit1", "edit2", "one"]]);
		expect([...new Set(a.events.flatMap((e) => (e.type === "pending-saved-as-conflict" ? [e.path] : [])))]).toEqual([copies[0]!.path]);
		await reopen(a);
		expect(announced(a)).toEqual([]);
		expect(taskIds(a.store.data)).toEqual(["one"]);
	});

	it.each([
		{ name: "single edits", act: (a: Harness) => save(a, "edit1", "edit2"), kept: ["edit1", "edit2", "one"] },
		{ name: "a replacement of all records", act: (a: Harness) => a.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), null), kept: ["imported"] },
	])("the database file, until the app is killed: the next start keeps $name in a copy, told once", async ({ act, kept }) => {
		const a = await saved("one");
		const down = failing(a, (p) => p === a.dbPath);
		await act(a);
		down.restore();
		await reopen(a);
		expect(announced(a)).toEqual([kept]);
		await expectQuietNext(a);
		expect(await a.store.listConflicts()).toHaveLength(1);
	});

	it.each(ENDS)("everything, until $end: it says that the edits are lost", async ({ act }) => {
		const a = await saved("one");
		const down = failing(a, () => true);
		await save(a, "edit");
		await act(a);
		down.restore();
		expect(types(a)).toContain("edits-lost");
		expect(inFile(a)).toEqual(["one"]);
	});

	it("the database file reports an error although it landed: nothing is unsaved, and a retry goes on from it", async () => {
		const a = await saved("one");
		landUnseen(a);
		await save(a, "landed");
		const landed = revisionOf(a.dbText());
		await save(a, "next");
		expect(readHeader(a.dbText())?.history).toContain(landed);
		expect(inFile(a)).toEqual(["landed", "next", "one"]);
		await expectQuietNext(a);
	});

	it("the log, for one save that is in the file: its entry goes with the next one, so what follows can be restored", async () => {
		const a = await saved("one");
		for (let i = 0; i < 2; i++) a.fs.failNextWrite((p) => p === JOURNAL_PATH);
		await save(a, "two");
		await a.store.close();
		await reopen(a);
		await save(a, "three");
		removeUnder(a, SNAPSHOTS);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect(taskIds(a.store.data)).toEqual(["one", "three", "two"]);
	});

	it("the copy of this device's version, when another one arrives: the file is not loaded, and the retry looks at it again", async () => {
		const a = await saved("mine");
		const other = theirs(emptyDbText());
		const down = failing(a, (p) => p.includes("/conflicts/"));
		await arrive(a, other, true);
		expect(taskIds(a.store.data)).toEqual(["mine"]);
		expect(types(a)).toEqual(["save-error"]);
		// The window losing focus must not end the retries.
		await a.store.flush();
		expect(types(a)).toEqual(["save-error", "save-error"]);
		expect(a.dbText()).toBe(other);
		down.restore();
		a.scheduler.advance(SAVE_RETRY_MS);
		await drainPromises();
		expect(announced(a)).toEqual([["mine"]]);
		expect(taskIds(a.store.data)).toEqual(["theirs"]);
		await expectQuietNext(a);
	});

	it.each([
		{ name: "is of this version", make: (text: string) => text },
		{ name: "has to be upgraded", make: asSchema8 },
	])("the copy of this device's version, when the file it opens lacks it and $name: the open fails and writes nothing, and the next one tells", async ({ make }) => {
		const a = await saved("mine");
		await a.store.close();
		const other = make(theirs(emptyDbText()));
		a.fs.files.set(a.dbPath, other);
		const down = failing(a, (p) => p.includes("/conflicts/"));
		await expect(reopen(a)).rejects.toThrow("disk full");
		await a.store.close();
		expect(a.dbText()).toBe(other);
		down.restore();
		await reopen(a);
		expect(announced(a)).toEqual([["mine"]]);
		await expectQuietNext(a);
	});

	it("the copy of what this device saved in another database, when that one comes back without it: it is not loaded until there is one", async () => {
		const a = await saved("mine");
		await arrive(a, emptyDbText("db-2"), false);
		await save(a, "one");
		const down = failing(a, (p) => p.startsWith(`${ROOT}/conflicts/`));
		await arrive(a, theirs(emptyDbText()), true);
		expect(types(a)).toEqual(["save-error"]);
		expect(taskIds(a.store.data)).toEqual(["one"]);
		down.restore();
		a.scheduler.advance(SAVE_RETRY_MS);
		await a.store.flush();
		expect(announced(a)).toEqual([["one"], ["mine"]]);
		await expectQuietNext(a);
	});
});

// -- 3 -----------------------------------------------------------------------

describe("the file is replaced from outside", () => {
	/** `make` turns the file after "common" (`before`) and the one with this device's last save (`ours`) into the one that arrives. */
	type Version = { name: string; make: (before: string, ours: string) => string };
	const NAMES_OURS: Version[] = [
		{ name: "the next save of another device", make: (_, ours) => theirs(ours) },
		{ name: `the version of a device that saved ${LONG} times on top of ours`, make: (_, ours) => descendants(theirs(ours), LONG, "b") },
		{ name: "one of 0.6.0, which names no device, on top of ours", make: (_, ours) => withRevisions(theirs(ours), null) },
	];
	const LACKS_OURS: Version[] = [
		{ name: "the version of a device that never saw our last save", make: theirs },
		{ name: "one of another device that started from nothing", make: () => theirs(emptyDbText("db-1", "r-elsewhere")) },
		{ name: `the version of a device that saved ${LONG} times without our last save`, make: (before) => descendants(theirs(before), LONG, "b") },
		{ name: `one of 0.6.0 that saved ${LONG} times without our last save`, make: (before) => withRevisions(descendants(theirs(before), LONG, "b"), null) },
	];

	async function edited(): Promise<{ a: Harness; before: string }> {
		const a = await saved("common");
		const before = a.dbText();
		await save(a, "mine");
		return { a, before };
	}

	it.each(NAMES_OURS.flatMap((v) => OPEN.map((o) => ({ ...v, ...o }))))("by $name, with Logwell $state: it is loaded, and nothing is told", async ({ make, open }) => {
		const { a, before } = await edited();
		const text = make(before, a.dbText());
		await arrive(a, text, open);
		expect(taskIds(a.store.data)).toEqual(["common", "mine", "theirs"]);
		expect(announced(a)).toEqual([]);
		expect(a.dbText()).toBe(text);
		await expectQuietNext(a);
		expect(await a.store.listConflicts()).toEqual([]);
	});

	it.each(LACKS_OURS.flatMap((v) => OPEN.map((o) => ({ ...v, ...o }))))("by $name, with Logwell $state: it is loaded, and ours is in a copy, told once", async ({ make, open }) => {
		const { a, before } = await edited();
		const text = make(before, a.dbText());
		await arrive(a, text, open);
		expect(taskIds(a.store.data)).toContain("theirs");
		expect(announced(a)).toEqual([["common", "mine"]]);
		expect(a.dbText()).toBe(text);
		await expectQuietNext(a);
	});

	it.each([...NAMES_OURS, ...LACKS_OURS])("by $name, while a change is not saved yet: the version with that change is in a copy, told once", async ({ make }) => {
		const { a, before } = await edited();
		a.addTask(makeTask("unsaved"));
		await arrive(a, make(before, a.dbText()), true);
		expect(taskIds(a.store.data)).toContain("theirs");
		expect(taskIds(a.store.data)).not.toContain("unsaved");
		expect(announced(a)).toEqual([["common", "mine", "unsaved"]]);
		await expectQuietNext(a);
	});

	it("before the next save was written: that save does not overwrite it", async () => {
		const { a, before } = await edited();
		a.fs.files.set(a.dbPath, theirs(before));
		await save(a, "unsaved");
		expect(a.dbText()).toBe(theirs(before));
		expect(announced(a)).toEqual([["common", "mine", "unsaved"]]);
		await expectQuietNext(a);
	});

	it.each(OPEN)("by one that does not name ours but has exactly the same records, with Logwell $state: it is loaded, and nothing is told", async ({ open }) => {
		const { a } = await edited();
		const { meta, ...records } = load(a.dbText());
		const same = descendant(emptyDbText("db-1", "r-elsewhere"), (d) => ({ ...records, meta: d.meta }), "r-same");
		expect(readHeader(same)?.history).not.toContain(meta.revision);
		await arrive(a, same, open);
		expect(a.store.data.meta.revision).toBe("r-same");
		expect(announced(a)).toEqual([]);
		expect(await a.store.listConflicts()).toEqual([]);
	});

	it.each(OPEN)("by an older version of our own, with Logwell $state: the newer one is in a copy, told once, and saves go on", async ({ open }) => {
		const { a, before } = await edited();
		await arrive(a, before, open);
		expect(announced(a)).toEqual([["common", "mine"]]);
		await expectQuietNext(a);
		await save(a, "next");
		expect(inFile(a)).toEqual(["common", "next"]);
		await expectQuietNext(a);
	});

	it.each(OPEN)("by another database, with Logwell $state: what this device saved there earlier and is missing is told once", async ({ open }) => {
		const { a, before } = await edited();
		await arrive(a, emptyDbText("db-2", "r-other"), open);
		expect(announced(a)).toEqual(open ? [["common", "mine"]] : []);
		await arrive(a, theirs(before), open);
		expect(announced(a)).toContainEqual(["common", "mine"]);
		await expectQuietNext(a);
	});

	it("while the copy of our version is written, a command comes in: it is in the copy", async () => {
		const { a, before } = await edited();
		interceptWrite(a, (p) => p.includes("/conflicts/"), () => a.addTask(makeTask("typed")), 1);
		await arrive(a, theirs(before), true);
		expect(announced(a)).toEqual([["common", "mine", "typed"]]);
	});

	it.each(OPEN)(`by a version of 0.6.0 that has ours and names no device, and then by one that saved ${LONG} times without ours, with Logwell $state: ours is in a copy, told once`, async ({ open }) => {
		const { a, before } = await edited();
		await arrive(a, withRevisions(theirs(a.dbText()), null), open);
		expect(announced(a)).toEqual([]);
		await arrive(a, descendants(before, LONG, "b"), open);
		expect(announced(a)).toEqual([["common", "mine", "theirs"]]);
		await expectQuietNext(a);
	});

	describe("after this device went on from another device's version", () => {
		/** Our version had the save "mine", and the one this device took over after a notice does or does not have it. */
		async function tookOver(hasMine: boolean): Promise<{ a: Harness; taken: string }> {
			const { a, before } = await edited();
			const taken = hasMine ? theirs(a.dbText()) : theirs(before);
			if (hasMine) await save(a, "told");
			await arrive(a, taken, true);
			expect(announced(a)).toHaveLength(1);
			return { a, taken };
		}

		it.each([true, false].flatMap((hasMine) => OPEN.map((o) => ({ ...o, hasMine }))))(
			`by one that saved ${LONG} times on top of it, with Logwell $state (it has a save of ours: $hasMine): nothing is told`,
			async ({ hasMine, open }) => {
				const { a, taken } = await tookOver(hasMine);
				await arrive(a, descendants(taken, LONG, "b"), open);
				expect(announced(a)).toEqual([]);
				expect(taskIds(a.store.data)).toContain("theirs");
				await expectQuietNext(a);
			},
		);

		it.each(OPEN)(`by one that saved ${LONG} times without our own last save, with Logwell $state: the version we had is in a copy, told once`, async ({ open }) => {
			const { a } = await tookOver(true);
			await arrive(a, descendants(emptyDbText(), LONG, "c"), open);
			expect(announced(a)).toEqual([["common", "mine", "theirs"]]);
			await expectQuietNext(a);
		});

		it.each(OPEN)("a version of 0.6.0, by one without an older save of ours that it had, with Logwell $state: it is in a copy, told once", async ({ open }) => {
			const { a } = await edited();
			const taken = withRevisions(theirs(a.dbText()), null);
			await save(a, "told");
			await arrive(a, taken, true);
			expect(announced(a)).toEqual([["common", "mine", "told"]]);
			await arrive(a, descendants(emptyDbText(), LONG, "c"), open);
			expect(announced(a)).toEqual([["common", "mine", "theirs"]]);
			await expectQuietNext(a);
		});

		it.each(OPEN)("by one that forked from it, with Logwell $state: the version we had is in a copy, told once", async ({ open }) => {
			const { a } = await tookOver(true);
			await arrive(a, descendant(emptyDbText(), (d) => d, "r-fork"), open);
			expect(announced(a)).toEqual([["common", "mine", "theirs"]]);
			await expectQuietNext(a);
		});
	});

	it.each<{ name: string; choose: (h: Harness, path: string) => Promise<void> }>([
		{ name: "keeping mine", choose: async (h, path) => { await h.store.restoreConflict(path); await h.store.resolveConflict(path); } },
		{ name: "keeping theirs", choose: (h, path) => h.store.resolveConflict(path) },
		{ name: "no choice yet", choose: async () => {} },
	])(`and told, after $name: neither the next open nor ${LONG} more saves elsewhere tell it again`, async ({ choose }) => {
		for (const { open } of OPEN) {
			const { a, before } = await edited();
			await arrive(a, descendants(theirs(before), LONG, "b"), true);
			await choose(a, (await a.store.listConflicts())[0]!.path);
			const kept = (await a.store.listConflicts()).length;
			await expectQuietNext(a);
			const b = a.device("d-b", "nothing");
			await b.store.open();
			await saveLong(b);
			await arrive(a, b.dbText(), open);
			expect(announced(a)).toEqual([]);
			expect(await a.store.listConflicts()).toHaveLength(kept);
		}
	});

	it("by devices that take turns, each more than 50 saves long: nothing is ever told", async () => {
		const a = await saved("last-1");
		const all = [a, a.device("d-b", "nothing"), a.device("d-c", "nothing")];
		for (const h of all.slice(1)) await h.store.open();
		for (let turn = 0; turn < 7; turn++) {
			const h = all[turn % all.length]!;
			// One edits what another one made last, the way it goes with one shared list.
			await save(h, `last${turn - 1}`, ...Array.from({ length: LONG }, () => "busy"), `last${turn}`);
			const text = h.dbText();
			for (const [i, other] of all.entries()) {
				if (other === h) continue;
				other.clock.set(h.clock.now().toISOString());
				await arrive(other, text, (turn + i) % 2 === 0);
				expect(announced(other), `turn ${turn}, device ${i}`).toEqual([]);
				expect(other.dbText()).toBe(text);
			}
		}
	});

	it.each(OPEN)("by one without our calendar links, with Logwell $state: they are in the copy, told once", async ({ open }) => {
		const a = await saved("mine");
		const before = a.dbText();
		a.setCalendarLinks([makeCalendarLink("mine")]);
		await a.saveNow();
		await arrive(a, asSchema8(theirs(before)), open);
		const [copy] = await a.store.listConflicts();
		expect([...load(a.fs.files.get(copy!.path)!).calendarLinks.values()]).toEqual([makeCalendarLink("mine")]);
		expect(announced(a)).toEqual([["mine"]]);
		await expectQuietNext(a);
	});

	it("before the first open after the update from 0.6.0, by one without our last save: it is in a copy, told once, and the old files stay", async () => {
		const { a, before } = await edited();
		await a.store.close();
		asOlderVersion(a);
		const old = filesUnder(a, `${ROOT}/`);
		a.fs.files.set(a.dbPath, withRevisions(theirs(before), null));
		await reopen(a);
		expect(announced(a)).toEqual([["common", "mine"]]);
		await expectQuietNext(a);
		for (const [p, text] of old) expect(a.fs.files.get(p), p).toBe(text);
	});
});

// -- 4 -----------------------------------------------------------------------

describe("the file is damaged", () => {
	const DAMAGE: { how: string; make: (text: string) => string; label: string }[] = [
		{ how: "cut short", make: (text) => text.slice(0, 200), label: "conflict" },
		{ how: "garbage", make: () => "garbage", label: "conflict" },
		{ how: "full of Git merge markers", make: damaged, label: "merge-copy" },
	];

	it.each(DAMAGE.flatMap((d) => OPEN.map((o) => ({ ...d, ...o }))))("$how, with Logwell $state: read-only, the last save is shown, and Restore backup writes it", async ({ make, label, open }) => {
		const a = await saved("one");
		await saveHourly(a, "h", 2);
		await save(a, "last");
		const bad = make(a.dbText());
		await arrive(a, bad, open);
		expect(a.store.readOnlyState).toMatchObject({ reason: "damaged" });
		expect(taskIds(a.store.data)).toEqual(["h0", "h1", "last", "one"]);
		expect(() => a.addTask(makeTask("refused"))).toThrow();
		await a.store.flush();
		expect(a.dbText()).toBe(bad);
		expect((await a.store.listConflicts()).map((c) => [c.kind, a.fs.files.get(c.path)])).toEqual([[label, bad]]);
		await a.store.restoreRecovered();
		expect(a.store.readOnlyState).toBeNull();
		expect(inFile(a)).toEqual(["h0", "h1", "last", "one"]);
		expect(announced(a)).toEqual([]);
		await expectQuietNext(a);
	});

	it.each(OPEN)("and valid again without our last save, with Logwell $state before: that save is in a copy, told once", async ({ open }) => {
		const a = await saved("common");
		const before = a.dbText();
		await save(a, "mine");
		await arrive(a, damaged(theirs(before)), open);
		await arrive(a, theirs(before), true);
		expect(a.store.readOnlyState).toBeNull();
		expect(announced(a)).toEqual([["common", "mine"]]);
		await expectQuietNext(a);
	});

	it.each(OPEN)("and valid again with our last save, with Logwell $state before: nothing is told", async ({ open }) => {
		const a = await saved("mine");
		const text = a.dbText();
		await arrive(a, damaged(text), open);
		await arrive(a, descendants(theirs(text), LONG, "b"), true);
		expect(taskIds(a.store.data)).toEqual(["mine", "theirs"]);
		expect(announced(a)).toEqual([]);
		await expectQuietNext(a);
	});

	it("while a change is not saved yet: the change is in a copy, told when a valid file is back", async () => {
		const a = await saved("mine");
		const text = a.dbText();
		a.addTask(makeTask("unsaved"));
		await arrive(a, "garbage", true);
		expect(taskIds(a.store.data)).toEqual(["mine", "unsaved"]);
		expect(announced(a)).toEqual([]);
		expect(a.store.hasUnfinishedWork).toBe(true);
		await arrive(a, text, true);
		expect(announced(a)).toEqual([["mine", "unsaved"]]);
		await expectQuietNext(a);
	});

	it("while a change is not saved yet, and Restore backup is used: the change is in the file, and nothing is told", async () => {
		const a = await saved("mine");
		a.fs.failNextWrite((p) => p === a.dbPath);
		await save(a, "tried");
		a.addTask(makeTask("unsaved"));
		await arrive(a, "garbage", true);
		await a.store.restoreRecovered();
		expect(inFile(a)).toEqual(["mine", "tried", "unsaved"]);
		expect(announced(a)).toEqual([]);
		await expectQuietNext(a);
	});

	it("while a change is not saved yet, and the database closes: the copy is told then, and not again", async () => {
		const a = await saved("mine");
		const text = a.dbText();
		a.fs.failNextWrite((p) => p === a.dbPath);
		await save(a, "tried");
		a.addTask(makeTask("unsaved"));
		await arrive(a, "garbage", true);
		await a.store.close();
		expect(announced(a)).toEqual([["mine", "tried", "unsaved"]]);
		a.fs.files.set(a.dbPath, text);
		await reopen(a);
		expect(announced(a)).toEqual([]);
	});

	it("and what another device saved after our last save is in the backups: that later version is shown, whatever its clock says", async () => {
		for (const behind of [0, 24 * SNAPSHOT_INTERVAL_MS]) {
			const a = await saved("mine");
			await a.store.close();
			const b = a.device("d-b", "backups");
			b.clock.advance(-behind);
			await b.store.open();
			await saveHourly(b, "theirs", LONG);
			a.clock.advance((LONG + 2) * SNAPSHOT_INTERVAL_MS);
			a.fs.files.set(a.dbPath, damaged(b.dbText()));
			await reopen(a);
			expect(a.store.data.tasks.size).toBe(LONG + 1);
		}
	});

	it("and nothing in the backups holds our last save: the newest valid copy is shown", async () => {
		const a = await saved("mine");
		await a.store.close();
		removeUnder(a, OWN_FILES);
		a.fs.files.set(a.dbPath, "garbage");
		const [newest] = await a.store.listSnapshots();
		await reopen(a);
		expect(a.store.readOnlyState).toMatchObject({ recoveredFrom: newest!.path });
	});

	it("and nothing in the backups holds our last save: Restore backup tells that before it writes the file", async () => {
		const a = await saved("shown");
		a.clock.advance(SNAPSHOT_INTERVAL_MS);
		await save(a, "copied", "mine");
		await a.store.close();
		removeUnder(a, OWN_FILES);
		await arrive(a, damaged(a.dbText()), false);
		let told: string[] = [];
		interceptWrite(a, (p) => p === a.dbPath, () => {
			told = types(a);
		});
		await a.store.restoreRecovered();
		expect(told).toContain("lost-revision");
		expect(inFile(a)).toEqual(["copied", "shown"]);
		await expectQuietNext(a);
	});

	it("and damaged in another way when Restore backup is used: the backup is restored, and both damaged texts have a copy", async () => {
		const a = await saved("one");
		const texts = [damaged(a.dbText()), damaged(damaged(a.dbText()))];
		await arrive(a, texts[0]!, false);
		a.fs.files.set(a.dbPath, texts[1]!);
		a.clock.advance(1000);
		await a.store.restoreRecovered();
		expect(a.store.readOnlyState).toBeNull();
		expect(inFile(a)).toEqual(["one"]);
		expect(filesUnder(a, `${ROOT}/conflicts/`).map(([, text]) => text)).toEqual(texts);
	});

	it("and whole again when Restore backup is used: that version is loaded and stays as it is", async () => {
		const a = await saved("one");
		const text = theirs(a.dbText());
		await arrive(a, damaged(text), false);
		a.fs.files.set(a.dbPath, text);
		await a.store.restoreRecovered();
		expect(a.dbText()).toBe(text);
		expect(a.store.readOnlyState).toBeNull();
		expect(announced(a)).toEqual([]);
	});

	it("and every backup is gone: it is read-only, and a valid file without our last save is told once, with no copy", async () => {
		const a = await saved("mine");
		await a.store.close();
		removeUnder(a, `${ROOT}/`);
		await arrive(a, "garbage", false);
		expect(a.store.readOnlyState).toMatchObject({ recoveredFrom: null });
		await arrive(a, theirs(emptyDbText()), true);
		expect(a.events.filter((e) => e.type === "lost-revision")).toMatchObject([{ path: null }]);
		await expectQuietNext(a);
	});
});

// -- 5 -----------------------------------------------------------------------

describe("the file is from a newer Logwell", () => {
	const newer = (text: string): string => atSchema(text, CURRENT_SCHEMA_VERSION + 1);

	it.each(OPEN)("with Logwell $state: what can be read is shown read-only, and it is never written", async ({ open }) => {
		const a = await saved("mine");
		const text = newer(theirs(a.dbText()));
		await arrive(a, text, open);
		expect(a.store.readOnlyState).toEqual({ reason: "newer-schema", version: CURRENT_SCHEMA_VERSION + 1 });
		expect(taskIds(a.store.data)).toEqual(["mine", "theirs"]);
		expect(() => a.addTask(makeTask("refused"))).toThrow();
		await a.store.flush();
		await a.store.close();
		expect(a.dbText()).toBe(text);
		expect(announced(a)).toEqual([]);
	});

	it.each(OPEN)("and then one this version can read, with Logwell $state before: it is loaded and can be written, and a save of ours it lacks is told once", async ({ open }) => {
		for (const lacksOurs of [false, true]) {
			const a = await saved("common");
			const before = a.dbText();
			await save(a, "mine");
			const text = theirs(lacksOurs ? before : a.dbText());
			await arrive(a, newer(text), open);
			await arrive(a, text, true);
			expect(a.store.readOnlyState).toBeNull();
			expect(announced(a)).toEqual(lacksOurs ? [["common", "mine"]] : []);
			await save(a, "next");
			expect(inFile(a)).toContain("next");
			await expectQuietNext(a);
		}
	});

	it.each([true, false])("while a change is not saved yet: it is in a copy, told when a readable file comes or the database closes (closes: %s), once", async (closes) => {
		const a = await saved("mine");
		const text = a.dbText();
		a.addTask(makeTask("unsaved"));
		await arrive(a, newer(theirs(text)), true);
		expect(announced(a)).toEqual([]);
		if (closes) await a.store.close();
		else await arrive(a, theirs(text), true);
		expect(announced(a)).toEqual([["mine", "unsaved"]]);
		if (closes) {
			a.fs.files.set(a.dbPath, theirs(text));
			await reopen(a);
			expect(announced(a)).toEqual([]);
		} else await expectQuietNext(a);
	});
});

// -- 6 -----------------------------------------------------------------------

describe("the file is from an older Logwell", () => {
	const VERSIONS = Array.from({ length: CURRENT_SCHEMA_VERSION - 1 }, (_, i) => i + 1);
	const backupsBeforeUpgrade = (h: Harness): string[] => [...h.fs.files].filter(([p]) => p.includes("/pre-migration-")).map(([, text]) => text);

	it.each(VERSIONS.flatMap((version) => OPEN.map((o) => ({ version, ...o }))))("schema $version, with Logwell $state: it is upgraded after a backup of it as it was, told once", async ({ version, open }) => {
		const text = frozenText(version);
		const a = open ? harness(emptyDbText(readHeader(text)!.dbId)) : harness(text);
		await a.store.open();
		if (open) await arrive(a, text, true);
		expect(backupsBeforeUpgrade(a)).toEqual([text]);
		expect(a.events.filter((e) => e.type === "migrated")).toEqual([{ type: "migrated", from: version, to: CURRENT_SCHEMA_VERSION }]);
		expect(load(a.dbText())).toEqual(a.store.data);
		expect(collectionsOf(a.store.data)).toEqual(collectionsOf(load(text)));
		await a.store.close();
		await reopen(a);
		expect(types(a)).not.toContain("migrated");
		expect(announced(a)).toEqual([]);
	});

	it.each(OPEN)("while that backup cannot be written, with Logwell $state: the file stays as it is until it can", async ({ open }) => {
		const a = await saved("mine");
		const text = asSchema8(theirs(a.dbText()));
		const down = interceptWrite(a, (p) => p.includes("/pre-migration-"), refuse);
		await arrive(a, text, open).catch(() => undefined);
		expect(a.dbText()).toBe(text);
		down.restore();
		if (open) {
			a.scheduler.advance(SAVE_RETRY_MS);
			await a.store.flush();
		} else await reopen(a);
		expect(backupsBeforeUpgrade(a)).toEqual([text]);
		expect(load(a.dbText()).meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
		expect(load(a.dbText()).meta.history).toContain("r-theirs");
	});

	it.each(OPEN)("and lacks our last save, with Logwell $state: it is upgraded, and ours is in a copy, told once", async ({ open }) => {
		const a = await saved("common");
		const before = a.dbText();
		await save(a, "mine");
		const text = asSchema8(theirs(before));
		await arrive(a, text, open);
		expect(announced(a)).toEqual([["common", "mine"]]);
		expect(backupsBeforeUpgrade(a)).toEqual([text]);
		expect(inFile(a)).toEqual(["common", "theirs"]);
		await expectQuietNext(a);
	});
});

// -- what these rely on ------------------------------------------------------

describe("the backup folder, when a sync tool carries it to other devices", () => {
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
				const failing = interceptWrite(a, (p) => p === a.dbPath, refuse);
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
				a.fs.files.set(a.dbPath, theirs(emptyDbText()));
				await a.store.handleExternalChange();
				const [copy] = await a.store.listConflicts();
				await a.store.restoreConflict(copy!.path);
				await a.store.resolveConflict(copy!.path);
				await saveHourly(a, "h", 4);
			},
		},
	])("the files of another device stay as they are through $name", async ({ act }) => {
		const a = harness();
		await a.store.open();
		for (const id of OTHER_IDS) {
			const other = a.device(id, "backups");
			await other.store.open();
			await save(other, "one", "two");
		}
		await save(a, "mine");
		const others = () => filesUnder(a, `${ROOT}/devices/`).filter(([p]) => !p.startsWith(OWN_FILES));
		const before = others();
		expect(before).toHaveLength(2 * OTHER_IDS.length);
		await act(a);
		expect(others()).toEqual(before);
		// This device did write its own.
		expect(ownBases(a).length).toBeGreaterThan(0);
	});

	it("an id that cannot go in a file name is refused", () => {
		for (const id of ["", "..", "a/b", "a.b"]) expect(() => new BackupStore(new MemoryFileGateway(), ROOT, new FakeClock(), id)).toThrow("not valid");
	});

	it("three devices keep one history and two bases each", async () => {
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

	it("a revision the history already holds is not written to it again by another device", async () => {
		const a = harness();
		await a.store.open();
		const history = filesUnder(a, SNAPSHOTS);
		const b = a.device("d-b", "backups");
		b.clock.advance(60_000);
		await b.store.open();
		expect(filesUnder(a, SNAPSHOTS)).toEqual(history);
	});

	it("snapshots of another device push out all of ours: what we saved is still in a copy, told once", async () => {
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
		await arrive(a, b.dbText(), false);
		expect(announced(a)).toEqual([["mine1", "mine2"]]);
		await expectQuietNext(a);
	});

	it.each([
		{ carried: "the journals", match: (p: string) => p.endsWith("journal.ndjson") },
		{ carried: "the snapshots", match: isShared },
		{ carried: "the whole folder", match: () => true },
	].flatMap((c) => OPEN.map((o) => ({ ...c, ...o }))))("$carried of another device arrive with its version, with Logwell $state: the copy holds what this device saved", async ({ match, open }) => {
		const { a, b } = await twoDevices("nothing");
		await saveHourly(b, "later", 2);
		a.clock.advance(3 * SNAPSHOT_INTERVAL_MS);
		for (const [p, text] of b.fs.files) if (p !== b.dbPath && match(p)) a.fs.files.set(p, text);
		await arrive(a, b.dbText(), open);
		expect(announced(a)).toEqual([["mine1", "mine2"]]);
		await expectQuietNext(a);
	});

	it("a damaged file is recovered with one read for each line of versions, however many devices share the folder", async () => {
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

	it("a log damaged into a loop leads nowhere", () => {
		const entry = (rev: string, base: string): JournalEntry => ({ rev, base, at: "", ops: [] });
		expect(chainTo([entry("r-1", "r-2"), entry("r-2", "r-1")], "r-0", "r-2")).toBeNull();
	});

	it("a log of 0.7.0, whose lines also name the entry before them, is read: a damaged file shows the last save, and a file without it is told", async () => {
		const a = await saved("one");
		const before = a.dbText();
		await save(a, "two");
		await a.store.close();
		const entries = parseJournal(a.fs.files.get(JOURNAL_PATH)!);
		a.fs.files.set(JOURNAL_PATH, entries.map((e, i) => `${JSON.stringify({ ...e, by: undefined, after: entries[i - 1]?.rev })}\n`).join(""));
		a.local.lastWritten.clear();
		await arrive(a, damaged(before), false);
		expect(taskIds(a.store.data)).toEqual(["one", "two"]);
		await arrive(a, theirs(before), true);
		expect(announced(a)).toEqual([["one", "two"]]);
		await expectQuietNext(a);
	});

	it("full copies outlast a clock that was far ahead for a while", async () => {
		const a = await saved("mine");
		a.clock.advance(400 * 24 * SNAPSHOT_INTERVAL_MS);
		await saveHourly(a, "ahead", 3);
		a.clock.set("2026-10-01T12:00:00.000Z");
		await saveHourly(a, "after", 3);
		expect(ownBases(a)).toHaveLength(DEVICE_KEEP);
		await save(a, "last");
		removeUnder(a, SNAPSHOTS);
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect(taskIds(a.store.data)).toEqual(["after0", "after1", "after2", "ahead0", "ahead1", "ahead2", "last", "mine"]);
	});
});

describe("the last save of each device, named in the header", () => {
	async function opened(text = emptyDbText()): Promise<Harness> {
		const h = harness(text);
		await h.store.open();
		return h;
	}

	it("every save sets the entry of its own device and keeps the others", async () => {
		const a = await opened();
		await save(a, "one", "two");
		const mine = revisionOf(a.dbText());
		expect(revisionsIn(a.dbText())).toEqual({ "d-test": mine });
		const b = a.device("d-b", "nothing");
		await b.store.open();
		await save(b, "three");
		expect(revisionsIn(b.dbText())).toEqual({ "d-test": mine, "d-b": revisionOf(b.dbText()) });
	});

	it("a file without the entry is opened, shown and closed without a change, and read back the same", async () => {
		const text = emptyDbText();
		expect(revisionsIn(text)).toBeUndefined();
		const a = await opened(text);
		await a.store.close();
		expect(a.dbText()).toBe(text);
		expect(a.store.serialize()).toBe(text);
	});

	it("a save after one of 0.6.0, which drops the entry, starts it again", async () => {
		const a = await opened();
		await save(a, "one");
		a.fs.files.set(a.dbPath, withRevisions(descendant(a.dbText(), (d) => d, "r-older"), null));
		await a.store.handleExternalChange();
		await save(a, "two");
		expect(revisionsIn(a.dbText())).toEqual({ "d-test": revisionOf(a.dbText()) });
	});

	it("at most 32 entries are kept, the devices that saved last, and not the start one of 0.7.0", async () => {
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
		{ name: "a list", json: '["r-1"]', kept: {} },
		{ name: "null", json: "null", kept: {} },
		{ name: "a text", json: '"d-a"', kept: {} },
		{ name: "ids and revisions that cannot go in a file name", json: '{"../x":"r-1","d-a":"../r","":"r-1","d-b":"r-b"}', kept: { "d-b": "r-b" } },
		{ name: "revisions of another type", json: '{"d-a":5,"d-c":null,"d-d":["r-1"],"d-b":"r-b"}', kept: { "d-b": "r-b" } },
		{ name: "names every object has", json: '{"__proto__":"r-1","constructor":"r-2"}', kept: Object.fromEntries([["__proto__", "r-1"], ["constructor", "r-2"]]) },
	])("with $name in it, the file opens, stays as it is, and a save writes what is valid", async ({ json, kept }) => {
		const text = withRevisions(emptyDbText(), json);
		const a = await opened(text);
		expect(a.events.map((e) => e.type)).toEqual(["loaded"]);
		expect(a.dbText()).toBe(text);
		await save(a, "one");
		expect(Object.entries(revisionsIn(a.dbText())!)).toEqual([...Object.entries(kept), ["d-test", revisionOf(a.dbText())]]);
	});

	it("a snapshot and an import keep it, and the copy of pending edits names its own revision", async () => {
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
		{ name: "another device's journal", path: `${ROOT}/devices/d-b.journal.ndjson`, entry: { "d-b": "r-2" } },
		{ name: "the journal of a version up to 0.6.0, which names no writer", path: OLD_JOURNAL_PATH, entry: {} },
	])("a state recovered with $name has the entry that belongs to it", async ({ path, entry }) => {
		const a = await opened();
		const lines = ["r-000000000000", "r-1"].map((base, i): JournalEntry => ({ rev: `r-${i + 1}`, base, at: "2026-10-01T10:00:00.000Z", ops: [{ c: "tasks", id: `t${i}`, v: makeTask(`t${i}`) }] }));
		a.fs.files.set(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
		a.fs.files.set(a.dbPath, "garbage");
		await reopen(a);
		expect([...a.store.data.tasks.keys()]).toEqual(["t0", "t1"]);
		expect(revisionsIn(a.store.serialize()) ?? {}).toEqual(entry);
		await a.store.restoreRecovered();
		expect(revisionsIn(a.dbText())).toEqual({ ...entry, "d-test": revisionOf(a.dbText()) });
	});
});
