import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isDomainError } from "../../src/domain/errors";
import { SAVE_DEBOUNCE_MS, SAVE_MAX_DELAY_MS, SAVE_RETRY_MS, type StoreEvent } from "../../src/persistence/CpbaseStore";
import { parseDbText, readHeader, revisionOf, serializeDb } from "../../src/persistence/serializer";
import { CURRENT_FORMAT } from "../../src/persistence/validate";
import { FakeClock, drainPromises } from "../helpers";
import { asSchema8, atSchema, BACKUP_ROOT, DB_PATH, descendant, descendants, emptyDbText, harness, type Harness, interceptWrite, JOURNAL_PATH, landUnseen, load, makeTask, withTask } from "./fixtures";
import { collectionsOf, HISTORY_LIMIT } from "../../src/persistence/schema";
import { bindFile, MemoryFileGateway } from "./memoryGateway";
import { chainFrom, type JournalEntry, replayJournal } from "../../src/persistence/journal";
import { BackupStore, dbBackupRoot, SNAPSHOT_INTERVAL_MS } from "../../src/persistence/backups";
import type { DbFile } from "../../src/persistence/gateway";

/** The first conflict event (throws when there is none). */
function conflictEvent(events: StoreEvent[]): Extract<StoreEvent, { type: "conflict" }> {
	const e = events.find((x) => x.type === "conflict");
	if (e?.type !== "conflict") throw new Error("no conflict event");
	return e;
}

describe("CpbaseStore: open and save", () => {
	it("opens a database and takes a session snapshot", async () => {
		const h = harness();
		await h.store.open();
		expect(h.store.readOnlyState).toBeNull();
		expect(h.store.data.categories.get("inbox")?.isInbox).toBe(true);
		const snaps = await h.fs.list(`${BACKUP_ROOT}/db-1/snapshots`);
		expect(snaps.some((p) => p.includes("/hourly-"))).toBe(true);
		expect(snaps.some((p) => p.includes("/daily-20261001T"))).toBe(true);
	});

	it("debounces saves by 300 ms and appends the journal before writing", async () => {
		const h = harness();
		await h.store.open();
		const before = h.dbText();
		h.addTask(makeTask("t1"));
		h.scheduler.advance(SAVE_DEBOUNCE_MS - 1);
		await drainPromises();
		expect(h.dbText()).toBe(before);
		h.scheduler.advance(1);
		await drainPromises();
		const after = load(h.dbText());
		expect(after.tasks.has("t1")).toBe(true);
		expect(after.meta.baseRevision).toBe("r-000000000000");
		expect(after.meta.history).toEqual(["r-000000000000"]);
		expect(after.meta.writtenBy).toBe("d-test");
		const journal = h.fs.files.get(JOURNAL_PATH) ?? "";
		expect(journal).toContain('"id":"t1"');
		expect(h.local.getLastWritten("db-1")).toBe(after.meta.revision);
	});

	it("never waits longer than 2 s in total", async () => {
		const h = harness();
		await h.store.open();
		const before = h.dbText();
		for (let i = 0; i < 9; i++) {
			h.addTask(makeTask(`t${i}`));
			h.scheduler.advance(200);
			await drainPromises();
		}
		expect(h.dbText()).toBe(before);
		h.addTask(makeTask("t9"));
		h.scheduler.advance(SAVE_MAX_DELAY_MS - 1800);
		await drainPromises();
		expect(load(h.dbText()).tasks.size).toBe(10);
	});

	it("ignores the modify event of its own write", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		await h.saveNow();
		h.events.length = 0;
		await h.store.handleExternalChange();
		expect(h.events).toEqual([]);
	});
});

describe("CpbaseStore: external changes", () => {
	it("fast-forwards a descendant version when nothing is pending", async () => {
		const h = harness();
		await h.store.open();
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("remote")).next, "r-remote"));
		await h.store.handleExternalChange();
		expect(h.store.data.tasks.has("remote")).toBe(true);
		expect(h.store.data.meta.revision).toBe("r-remote");
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);
		expect(h.events.some((e) => e.type === "loaded" && e.cause === "external")).toBe(true);
	});

	it("a fork with pending local edits keeps a conflict copy and loads theirs", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("mine"));
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
		await h.store.handleExternalChange();
		expect(h.store.data.tasks.has("theirs")).toBe(true);
		expect(h.store.data.tasks.has("mine")).toBe(false);
		const conflict = h.events.find((e) => e.type === "conflict");
		if (conflict?.type !== "conflict") throw new Error("no conflict event");
		expect(h.fs.files.get(conflict.path)).toContain('"id":"mine"');
		// The incoming version is never overwritten by the pending save.
		h.scheduler.advance(SAVE_MAX_DELAY_MS);
		await drainPromises();
		expect(load(h.dbText()).meta.revision).toBe("r-theirs");

		await h.store.restoreConflict(conflict.path);
		await h.store.resolveConflict(conflict.path);
		const written = load(h.dbText());
		expect(written.tasks.has("mine")).toBe(true);
		expect(written.meta.history).toContain("r-theirs");
		expect(await h.store.listConflicts()).toEqual([]);
	});

	it("an unrelated version is a fork even without pending edits", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("saved"));
		await h.saveNow();
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => d, "r-elsewhere"));
		await h.store.handleExternalChange();
		expect(h.events.some((e) => e.type === "conflict")).toBe(true);
		expect(h.store.data.tasks.has("saved")).toBe(false);
		const [copy] = await h.store.listConflicts();
		expect(h.fs.files.get(copy!.path)).toContain('"id":"saved"');
	});
});

describe("CpbaseStore: fault injection", () => {
	it("a truncated file loads the newest backup read-only and writes nothing", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		await h.saveNow();
		h.addTask(makeTask("t2"));
		await h.saveNow();
		const good = h.dbText();
		h.fs.files.set(DB_PATH, good.slice(0, Math.floor(good.length / 2)));
		const torn = h.dbText();

		const s2 = h.newStore();
		await s2.open();
		const ro = s2.readOnlyState;
		expect(ro?.reason).toBe("damaged");
		if (ro?.reason !== "damaged") return;
		expect(ro.failure).toBe("parse");
		expect(ro.recoveredFrom).not.toBeNull();
		// Snapshot + journal replay recovers both tasks.
		expect([...s2.data.tasks.keys()].sort()).toEqual(["t1", "t2"]);
		try {
			h.addTask(makeTask("t3"), s2);
			expect.unreachable();
		} catch (err) {
			expect(isDomainError(err, "ReadOnly")).toBe(true);
		}
		await s2.flush();
		expect(h.dbText()).toBe(torn);
		// A copy of the damaged file is kept for the conflict view.
		const conflicts = await s2.listConflicts();
		expect(conflicts.some((c) => h.fs.files.get(c.path) === torn)).toBe(true);

		await s2.restoreRecovered();
		expect(s2.readOnlyState).toBeNull();
		expect([...load(h.dbText()).tasks.keys()].sort()).toEqual(["t1", "t2"]);
	});

	it("a torn write during save is recovered from the journal", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		h.fs.failNextWrite((p) => p === DB_PATH, 120);
		await h.saveNow();
		expect(h.events.some((e) => e.type === "save-error")).toBe(true);

		const s2 = h.newStore();
		await s2.open();
		expect(s2.readOnlyState?.reason).toBe("damaged");
		expect(s2.data.tasks.has("t1")).toBe(true);
	});

	it("git merge markers open read-only", async () => {
		const base = emptyDbText();
		const h = harness(`<<<<<<< HEAD\n${base}=======\n${base}>>>>>>> branch\n`);
		h.local.knownDbId = "db-1";
		await h.store.open();
		const ro = h.store.readOnlyState;
		expect(ro?.reason === "damaged" && ro.failure).toBe("merge-markers");
	});

	it("#224: the copy kept of a marker file is a merge copy, on open and when the markers arrive while open", async () => {
		const base = emptyDbText();
		const merged = `<<<<<<< HEAD\n${base}=======\n${base}>>>>>>> branch\n`;
		const onOpen = harness(merged);
		onOpen.local.knownDbId = "db-1";
		await onOpen.store.open();
		expect((await onOpen.store.listConflicts()).map((c) => c.kind)).toEqual(["merge-copy"]);

		const whileOpen = harness();
		await whileOpen.store.open();
		whileOpen.fs.files.set(DB_PATH, merged);
		await whileOpen.store.handleExternalChange();
		expect((await whileOpen.store.listConflicts()).map((c) => c.kind)).toEqual(["merge-copy"]);
	});

	it("#224: Restore backup keeps the merge copy listed under Conflicts, so the merged file stays available", async () => {
		const base = emptyDbText();
		const h = harness();
		await h.store.open();
		h.fs.files.set(DB_PATH, `<<<<<<< HEAD\n${base}=======\n${base}>>>>>>> branch\n`);
		await h.store.handleExternalChange();
		await h.store.restoreRecovered();
		expect(h.store.readOnlyState).toBeNull();
		expect((await h.store.listConflicts()).map((c) => c.kind)).toEqual(["merge-copy"]);
	});

	it("#224: the copy kept of a cut-off file stays a plain conflict copy", async () => {
		const h = harness(emptyDbText().slice(0, 30));
		h.local.knownDbId = "db-1";
		await h.store.open();
		expect((await h.store.listConflicts()).map((c) => c.kind)).toEqual(["conflict"]);
	});

	it("a crash between the journal append and the file write leaves the old file valid", async () => {
		const h = harness();
		await h.store.open();
		const before = h.dbText();
		h.addTask(makeTask("t1"));
		h.fs.failNextWrite((p) => p === DB_PATH);
		await h.saveNow();
		expect(h.dbText()).toBe(before);
		const s2 = h.newStore();
		await s2.open();
		expect(s2.readOnlyState).toBeNull();
		// The in-memory store retries and succeeds.
		h.scheduler.advance(5000);
		await drainPromises();
		expect(load(h.dbText()).tasks.has("t1")).toBe(true);
	});

	it("a newer schema opens read-only and is never written", async () => {
		const text = atSchema(emptyDbText(), 99);
		const h = harness(text);
		await h.store.open();
		expect(h.store.readOnlyState).toEqual({ reason: "newer-schema", version: 99 });
		expect(h.store.data.categories.has("inbox")).toBe(true);
		expect(() => h.addTask(makeTask("t1"))).toThrow(/read-only/);
		await h.store.flush();
		expect(h.dbText()).toBe(text);
		expect(h.fs.writes.filter((p) => p === DB_PATH)).toEqual([]);
	});

	it("our last write missing from history is restored as a conflict copy", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("lost"));
		await h.saveNow();
		const lostRevision = load(h.dbText()).meta.revision;
		await h.store.close();
		// Another device's version that never saw our write replaces the file.
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => d, "r-other"));
		h.events.length = 0;

		const s2 = h.newStore();
		await s2.open();
		const lost = h.events.find((e) => e.type === "lost-revision");
		expect(lost).toMatchObject({ type: "lost-revision", revision: lostRevision });
		if (lost?.type !== "lost-revision" || lost.path === null) throw new Error("not restored");
		expect(h.fs.files.get(lost.path)).toContain('"id":"lost"');
		// Shown once.
		h.events.length = 0;
		await h.newStore().open();
		expect(h.events.some((e) => e.type === "lost-revision")).toBe(false);
	});
});

describe("git merge of different records", () => {
	function hasGit(): boolean {
		try {
			execFileSync("git", ["--version"], { stdio: "ignore" });
			return true;
		} catch {
			return false;
		}
	}

	it.skipIf(!hasGit())("conflicts only on the header line, which the loader then detects", () => {
		let base = load(emptyDbText());
		for (const id of ["t1", "t3", "t5"]) base = withTask(base, makeTask(id)).next;
		const baseText = serializeDb(base);
		const ours = descendant(baseText, (d) => withTask(d, makeTask("t1", { title: "Ours" })).next, "r-ours");
		const theirs = descendant(baseText, (d) => withTask(d, makeTask("t5", { title: "Theirs" })).next, "r-theirs");

		const dir = mkdtempSync(join(tmpdir(), "cpbase-merge-"));
		const files = { ours: join(dir, "ours"), base: join(dir, "base"), theirs: join(dir, "theirs") };
		writeFileSync(files.ours, ours);
		writeFileSync(files.base, baseText);
		writeFileSync(files.theirs, theirs);
		let merged = "";
		try {
			// The default conflict style, so a personal Git setting does not add the base lines to the conflict.
			merged = execFileSync("git", ["-c", "merge.conflictStyle=merge", "merge-file", "-p", files.ours, files.base, files.theirs], { encoding: "utf8" });
		} catch (err) {
			// Exit code = number of conflicts; stdout holds the merged text.
			const e = err as { status: number; stdout: string };
			expect(e.status).toBe(1);
			merged = e.stdout;
		}
		expect(readFileSync(files.base, "utf8")).toBe(baseText);
		expect(parseDbText(merged)).toMatchObject({ ok: false, reason: "merge-markers" });

		// Only the header line is in conflict: taking either side gives a valid
		// database that has both record edits.
		const lines = merged.split("\n");
		const start = lines.findIndex((l) => l.startsWith("<<<<<<<"));
		const mid = lines.findIndex((l) => l.startsWith("======="));
		const end = lines.findIndex((l) => l.startsWith(">>>>>>>"));
		expect(mid - start).toBe(2);
		expect(end - mid).toBe(2);
		const resolved = [...lines.slice(0, start), lines[start + 1], ...lines.slice(end + 1)].join("\n");
		const data = load(resolved);
		expect(data.tasks.get("t1")?.title).toBe("Ours");
		expect(data.tasks.get("t5")?.title).toBe("Theirs");
	});
});

describe("restore errors", () => {
	// The errors "Restore" and "Keep mine" show when the chosen file is gone or unreadable.

	const SNAPSHOTS = `${BACKUP_ROOT}/db-1/snapshots`;
	const CONFLICTS = `${BACKUP_ROOT}/db-1/conflicts`;

	describe("restoreSnapshot and restoreConflict refuse a missing or unreadable file", () => {
		it("restoreSnapshot: a missing backup file", async () => {
			const h = harness();
			await h.store.open();
			await expect(h.store.restoreSnapshot(`${SNAPSHOTS}/gone.cpbase`)).rejects.toThrow("The backup file no longer exists.");
		});

		it("restoreSnapshot: an unreadable backup file", async () => {
			const h = harness();
			await h.store.open();
			h.fs.files.set(`${SNAPSHOTS}/bad.cpbase`, "not json");
			await expect(h.store.restoreSnapshot(`${SNAPSHOTS}/bad.cpbase`)).rejects.toThrow("The backup file cannot be read.");
		});

		it("restoreConflict: a missing conflict copy", async () => {
			const h = harness();
			await h.store.open();
			await expect(h.store.restoreConflict(`${CONFLICTS}/gone.cpbase`)).rejects.toThrow("The conflict copy no longer exists.");
		});

		it("restoreConflict: an unreadable conflict copy, which stays in the open list", async () => {
			const h = harness();
			await h.store.open();
			h.fs.files.set(`${CONFLICTS}/bad.cpbase`, "not json");
			await expect(h.store.restoreConflict(`${CONFLICTS}/bad.cpbase`)).rejects.toThrow("The conflict copy cannot be read.");
			expect(h.fs.files.has(`${CONFLICTS}/bad.cpbase`)).toBe(true);
		});
	});
});

describe("write, reload and recovery", () => {
	// Regression tests for the store's write, reload and recovery paths.

	function snapshotPaths(h: Harness, kind: string): string[] {
		return [...h.fs.files.keys()].filter((p) => p.startsWith(`${BACKUP_ROOT}/db-1/snapshots/${kind}-`));
	}

	function journalText(h: Harness): string {
		return h.fs.files.get(JOURNAL_PATH) ?? "";
	}

	describe("saves are compare-and-swap", () => {
		it("DbFile.write writes only when the current text is the expected one", async () => {
			const fs = new MemoryFileGateway();
			fs.files.set("a.cpbase", "old");
			const file = bindFile(fs, () => "a.cpbase");
			expect(await file.write("new", (t) => t === "other")).toEqual({ written: false, current: "old" });
			expect(fs.files.get("a.cpbase")).toBe("old");
			expect(await file.write("new", (t) => t === "old")).toEqual({ written: true });
			expect(fs.files.get("a.cpbase")).toBe("new");
		});

		it("a pending save never overwrites an external write whose modify event has not been handled", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("mine"));
			// Another device's write lands between the commit and the save.
			const theirs = descendant(h.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
			h.fs.files.set(DB_PATH, theirs);
			await h.saveNow();

			expect(h.dbText()).toBe(theirs);
			expect(h.store.data.tasks.has("theirs")).toBe(true);
			const conflict = conflictEvent(h.events);
			expect(h.fs.files.get(conflict.path)).toContain('"id":"mine"');
			expect(h.events.some((e) => e.type === "save-error")).toBe(false);

			// The late modify event is a no-op, and nothing is written later.
			h.events.length = 0;
			await h.store.handleExternalChange();
			h.scheduler.advance(SAVE_MAX_DELAY_MS * 3);
			await drainPromises();
			expect(h.events).toEqual([]);
			expect(h.dbText()).toBe(theirs);
		});
	});

	describe("a capped history is not a fork", () => {
		it("an idle device fast-forwards over more than 50 remote saves", async () => {
			const h = harness();
			await h.store.open();
			const remote = descendants(h.dbText(), HISTORY_LIMIT + 10, "b");
			expect(load(remote).meta.history).not.toContain(h.store.data.meta.revision);
			h.fs.files.set(DB_PATH, remote);
			await h.store.handleExternalChange();
			expect(h.events.some((e) => e.type === "conflict")).toBe(false);
			expect(h.store.data.meta.revision).toBe(load(remote).meta.revision);
			expect(await h.store.listConflicts()).toEqual([]);
		});

		it("does not fire when our last write scrolled out of a long remote history", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("ours"));
			await h.saveNow();
			await h.store.close();
			h.fs.files.set(DB_PATH, descendants(h.dbText(), HISTORY_LIMIT + 10, "b"));
			h.events.length = 0;
			const s2 = h.newStore();
			await s2.open();
			expect(h.events.some((e) => e.type === "lost-revision")).toBe(false);
			expect(await s2.listConflicts()).toEqual([]);
		});

		it("a proven fork is still a fork when the history is full", async () => {
			// A shared lineage longer than the cap, then both devices diverge.
			const shared = descendants(emptyDbText(), HISTORY_LIMIT + 5, "s");
			const h = harness(shared);
			await h.store.open();
			h.addTask(makeTask("mine"));
			await h.saveNow();
			h.events.length = 0;
			h.fs.files.set(DB_PATH, descendants(shared, 3, "t"));
			await h.store.handleExternalChange();
			const conflict = conflictEvent(h.events);
			expect(h.fs.files.get(conflict.path)).toContain('"id":"mine"');
		});

		it("still fires for a proven loss when the history is full", async () => {
			const shared = descendants(emptyDbText(), HISTORY_LIMIT + 5, "s");
			const h = harness(shared);
			await h.store.open();
			h.addTask(makeTask("lost"));
			await h.saveNow();
			await h.store.close();
			h.fs.files.set(DB_PATH, descendants(shared, 3, "t"));
			h.events.length = 0;
			await h.newStore().open();
			const lost = h.events.find((e) => e.type === "lost-revision");
			if (lost?.type !== "lost-revision" || lost.path === null) throw new Error("not restored");
			expect(h.fs.files.get(lost.path)).toContain('"id":"lost"');
		});
	});

	describe("journal replay after a failed write", () => {
		it("the last entry for a base is the one replayed", () => {
			const base = load(emptyDbText());
			const entries: JournalEntry[] = [
				{ rev: "r-x", base: "r-000000000000", at: "", ops: [{ c: "tasks", id: "t1", v: makeTask("t1") }] },
				{
					rev: "r-y",
					base: "r-000000000000",
					at: "",
					ops: [
						{ c: "tasks", id: "t1", v: makeTask("t1") },
						{ c: "tasks", id: "t2", v: makeTask("t2") },
					],
				},
				{ rev: "r-z", base: "r-y", at: "", ops: [{ c: "tasks", id: "t3", v: makeTask("t3") }] },
			];
			const chain = chainFrom(entries, "r-000000000000");
			expect(chain.map((e) => e.rev)).toEqual(["r-y", "r-z"]);
			expect([...replayJournal(base, chain, CURRENT_FORMAT).tasks.keys()].sort()).toEqual(["t1", "t2", "t3"]);
		});

		it("recovery keeps every edit made after a failed write", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("t1"));
			h.fs.failNextWrite((p) => p === DB_PATH);
			await h.saveNow();
			h.addTask(makeTask("t2"));
			await h.saveNow();
			h.addTask(makeTask("t3"));
			await h.saveNow();
			expect([...load(h.dbText()).tasks.keys()].sort()).toEqual(["t1", "t2", "t3"]);

			h.fs.files.set(DB_PATH, h.dbText().slice(0, 100));
			const s2 = h.newStore();
			await s2.open();
			expect(s2.readOnlyState?.reason).toBe("damaged");
			expect([...s2.data.tasks.keys()].sort()).toEqual(["t1", "t2", "t3"]);
		});
	});

	describe("commands during an external reload", () => {
		it("a command committed while the conflict copy is written is kept in the copy", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("mine"));
			h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
			const during = interceptWrite(h, (p) => p.includes("/conflicts/"), () => h.addTask(makeTask("during")), 1);
			await h.store.handleExternalChange();
			expect(during.hits).toBe(1);
			const conflict = conflictEvent(h.events);
			expect(h.fs.files.get(conflict.path)).toContain('"id":"during"');
			expect(await h.store.listConflicts()).toHaveLength(1);
		});
	});

	describe("damage that arrives while the app is open", () => {
		it("offers the in-memory state as the recovery and Restore backup writes it", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("saved"));
			await h.saveNow();
			h.addTask(makeTask("pending"));
			const good = h.dbText();
			const marked = `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`;
			h.fs.files.set(DB_PATH, marked);
			await h.store.handleExternalChange();

			const ro = h.store.readOnlyState;
			expect(ro?.reason).toBe("damaged");
			if (ro?.reason !== "damaged") return;
			expect(ro.recoveredFrom).not.toBeNull();
			expect(h.store.data.tasks.has("saved")).toBe(true);
			// Nothing is written while read-only.
			h.scheduler.advance(SAVE_MAX_DELAY_MS * 3);
			await drainPromises();
			expect(h.dbText()).toBe(marked);
			// The damaged text is kept.
			const conflicts = await h.store.listConflicts();
			expect(conflicts.some((c) => h.fs.files.get(c.path) === marked)).toBe(true);

			await h.store.restoreRecovered();
			expect(h.store.readOnlyState).toBeNull();
			expect(h.dbText()).not.toContain("<<<<<<<");
			expect([...load(h.dbText()).tasks.keys()].sort()).toEqual(["pending", "saved"]);
			expect(h.events.some((e) => e.type === "writable")).toBe(true);
		});
	});

	describe("repairs keep the original text", () => {
		function repairableText(): string {
			const data = load(emptyDbText());
			return serializeDb(withTask(data, makeTask("t1", { categoryId: "missing" })).next);
		}

		it("on open, a pre-repair snapshot holds the original text", async () => {
			const original = repairableText();
			const h = harness(original);
			await h.store.open();
			expect(h.events.some((e) => e.type === "repaired")).toBe(true);
			expect(load(h.dbText()).tasks.get("t1")?.categoryId).toBe("inbox");
			const pre = snapshotPaths(h, "pre-repair");
			expect(pre).toHaveLength(1);
			expect(h.fs.files.get(pre[0]!)).toBe(original);
		});

		it("on an external reload, a pre-repair snapshot holds the original text", async () => {
			const h = harness();
			await h.store.open();
			const incoming = descendant(h.dbText(), (d) => withTask(d, makeTask("t1", { categoryId: "missing" })).next, "r-remote");
			h.fs.files.set(DB_PATH, incoming);
			await h.store.handleExternalChange();
			expect(load(h.dbText()).tasks.get("t1")?.categoryId).toBe("inbox");
			const pre = snapshotPaths(h, "pre-repair");
			expect(pre).toHaveLength(1);
			expect(h.fs.files.get(pre[0]!)).toBe(incoming);
		});
	});

	describe("opening does not force a snapshot or reset the journal", () => {
		it("reopening an unchanged database adds no hourly snapshot", async () => {
			const h = harness();
			await h.store.open();
			await h.store.close();
			const before = snapshotPaths(h, "hourly");
			for (let i = 0; i < 5; i++) {
				h.clock.advance(60_000);
				const s = h.newStore();
				await s.open();
				await s.close();
			}
			expect(snapshotPaths(h, "hourly")).toEqual(before);
		});

		it("keeps a journal entry whose write never reached the file", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("unsaved"));
			h.fs.failNextWrite((p) => p === DB_PATH);
			await h.saveNow();
			// The app "crashes" here; the next start loads the old, valid file.
			h.clock.advance(60_000);
			await h.newStore().open();
			expect(journalText(h)).toContain('"id":"unsaved"');
		});
	});

	describe("the store refuses commits after close", () => {
		it("throws instead of dropping the change", async () => {
			const h = harness();
			await h.store.open();
			await h.store.close();
			try {
				h.addTask(makeTask("late"));
				expect.unreachable();
			} catch (err) {
				expect(isDomainError(err)).toBe(true);
			}
		});
	});

	describe("CRLF header", () => {
		it("readHeader accepts a CRLF header line", () => {
			const text = emptyDbText().replace(/\n/g, "\r\n");
			expect(readHeader(text)?.revision).toBe("r-000000000000");
		});

		it("a CRLF checkout of the same revision is a no-op", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("t1"));
			await h.saveNow();
			h.events.length = 0;
			h.fs.files.set(DB_PATH, h.dbText().replace(/\n/g, "\r\n"));
			await h.store.handleExternalChange();
			expect(h.events).toEqual([]);
			// The next save still goes through.
			h.addTask(makeTask("t2"));
			await h.saveNow();
			expect(load(h.dbText()).tasks.has("t2")).toBe(true);
		});
	});

	describe("no save retries against a deleted file", () => {
		it("stops without an error notice and keeps the changes pending", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("t1"));
			h.fs.files.delete(DB_PATH);
			await h.saveNow();
			expect(h.events.some((e) => e.type === "save-error")).toBe(false);
			expect(h.scheduler.pending).toBe(0);
			expect(h.store.isDirty).toBe(true);
			expect(h.fs.files.has(DB_PATH)).toBe(false);
		});

		it("keeps pending changes as a conflict copy when the session closes on a deleted file", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("t1"));
			h.fs.files.delete(DB_PATH);
			await h.store.close();
			const conflicts = await h.store.listConflicts();
			expect(conflicts).toHaveLength(1);
			const copy = await h.store.backupStore!.read(conflicts[0]!.path);
			expect(load(copy!).tasks.has("t1")).toBe(true);
			expect(h.fs.files.has(DB_PATH)).toBe(false);
		});
	});
});

describe("save retries, lineage and snapshots", () => {
	// Regression tests for save retries, recovered lineage, snapshot order, conflict copy
	// names, safe backup paths, reload snapshots and the explicit-replace paths.

	const revisionOf = (h: Harness): string => load(h.dbText()).meta.revision;

	/** Every stored path that is neither the database nor inside db-1's backup folder. */
	function strayPaths(h: Harness): string[] {
		return [...h.fs.files.keys()].filter((p) => p !== DB_PATH && (!p.startsWith(`${BACKUP_ROOT}/db-1/`) || p.includes("..")));
	}

	describe("a save that keeps failing compare-and-swap never stalls silently", () => {
		it("restoring while the file already holds our own revision keeps saving (incl. on close)", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("saved"));
			await h.saveNow();
			const good = h.dbText();
			h.fs.files.set(DB_PATH, `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`);
			await h.store.handleExternalChange();
			expect(h.store.readOnlyState?.reason).toBe("damaged");
			// `git checkout --ours`, then "Restore backup" before the modify event is handled.
			h.fs.files.set(DB_PATH, good);
			await h.store.restoreRecovered();
			await h.store.handleExternalChange(); // the late modify event
			expect(h.store.readOnlyState).toBeNull();
			expect(h.store.isDirty).toBe(false);
			h.addTask(makeTask("after"));
			await h.saveNow();
			expect(load(h.dbText()).tasks.has("after")).toBe(true);
			h.addTask(makeTask("on-close"));
			await h.store.close();
			expect(load(h.dbText()).tasks.has("on-close")).toBe(true);
		});

		it("a file that refuses every write surfaces one save error and keeps retrying", async () => {
			// Pathological: the compare-and-swap reports the current text (our own
			// revision) yet never writes. The store must neither loop nor go quiet.
			const h = harness(undefined, undefined, (file) => ({
				read: () => file.read(),
				write: async () => ({ written: false, current: (await file.read()) ?? "" }),
			}));
			await h.store.open();
			h.addTask(makeTask("x"));
			await h.saveNow();
			const errors = () => h.events.filter((e) => e.type === "save-error");
			expect(errors()).toHaveLength(1);
			expect(h.store.isDirty).toBe(true);
			expect(h.scheduler.pending).toBeGreaterThan(0);
			h.scheduler.advance(SAVE_RETRY_MS);
			await drainPromises();
			expect(errors()).toHaveLength(1);
			expect(h.scheduler.pending).toBeGreaterThan(0);
		});
	});

	describe("recovered history includes the replayed journal revisions", () => {
		async function threeSaves() {
			const a = harness();
			await a.store.open();
			const revs = [revisionOf(a)];
			const texts = [a.dbText()];
			for (const id of ["t1", "t2", "t3"]) {
				a.addTask(makeTask(id));
				await a.saveNow();
				revs.push(revisionOf(a));
				texts.push(a.dbText());
			}
			return { a, revs, texts };
		}

		it("recoverLatest and recoverRevision give a contiguous lineage", async () => {
			const { a, revs } = await threeSaves();
			const [r0, j1, j2, j3] = revs as [string, string, string, string];
			const latest = await a.store.recoverLatest();
			expect(latest?.data.meta).toMatchObject({ revision: j3, baseRevision: j2 });
			expect(latest?.data.meta.history.slice(-3)).toEqual([r0, j1, j2]);
			const j2Text = await a.store.recoverRevision(j2);
			expect(load(j2Text!).meta).toMatchObject({ revision: j2, baseRevision: j1, history: [r0, j1] });
		});

		it("an idle device on a replayed revision fast-forwards to the restored file", async () => {
			const { a, texts } = await threeSaves();
			// Device B synced the first journaled revision and is idle.
			const b = harness(texts[1]);
			await b.store.open();
			a.fs.files.set(DB_PATH, a.dbText().slice(0, 80));
			const a2 = a.newStore();
			await a2.open();
			await a2.restoreRecovered();
			b.fs.files.set(DB_PATH, a.dbText());
			b.events.length = 0;
			await b.store.handleExternalChange();
			expect(b.events.map((e) => e.type)).not.toContain("conflict");
			expect(b.store.data.tasks.has("t3")).toBe(true);
		});

		// replaceAll (import, keepMine, restoreSnapshot) keeps the current meta, so
		// its write extends the lineage like any save.
		it("restoreSnapshot continues the lineage, so an idle device fast-forwards", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("x"));
			await h.saveNow();
			const idle = harness(h.dbText());
			await idle.store.open();
			const [snap] = await h.store.listSnapshots();
			await h.store.restoreSnapshot(snap!.path);
			const meta = load(h.dbText()).meta;
			expect(meta.history.length).toBeLessThanOrEqual(HISTORY_LIMIT);
			idle.fs.files.set(DB_PATH, h.dbText());
			await idle.store.handleExternalChange();
			expect(idle.events.map((e) => e.type)).not.toContain("conflict");
			expect(idle.store.data.meta.revision).toBe(meta.revision);
		});
	});

	describe("recovery does not trust another device's clock", () => {
		it("picks the snapshot this device wrote last, not the newest header writtenAt", async () => {
			const base = load(emptyDbText());
			// Device B wrote the file with a clock 2 h ahead.
			const h = harness(serializeDb({ ...base, meta: { ...base.meta, revision: "r-bbbbbbbbbbbb", writtenAt: "2026-10-01T12:00:00.000Z" } }));
			await h.store.open();
			h.addTask(makeTask("a1"));
			await h.saveNow();
			h.clock.advance(61 * 60 * 1000);
			h.addTask(makeTask("a2"));
			await h.saveNow();
			h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
			const s2 = h.newStore();
			await s2.open();
			expect([...s2.data.tasks.keys()].sort()).toEqual(["a1", "a2"]);
		});

		it("lists snapshots by this device's file stamp", async () => {
			const fs = new MemoryFileGateway();
			const clock = new FakeClock();
			const backups = new BackupStore(fs, "root", clock, "d-test");
			const text = (revision: string, writtenAt: string) => {
				const d = load(emptyDbText());
				return serializeDb({ ...d, meta: { ...d.meta, revision, writtenAt } });
			};
			await backups.writeSnapshot("hourly", text("r-first", "2026-10-01T23:00:00.000Z"));
			clock.advance(1000);
			await backups.writeSnapshot("hourly", text("r-second", "2026-10-01T01:00:00.000Z"));
			await backups.writeSnapshot("daily", text("r-second", "2026-10-01T01:00:00.000Z"));
			const list = await backups.listSnapshots();
			expect(list.map((s) => s.revision)).toEqual(["r-second", "r-second", "r-first"]);
		});
	});

	describe("conflict copy name matches its content", () => {
		it("a commit during an idle-fork copy renames the copy to the new revision", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("x"));
			await h.saveNow();
			h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-other0000001"));
			interceptWrite(h, (p) => p.includes("/conflicts/"), () => h.addTask(makeTask("during")), 1);
			// The app can be killed at any moment, so the older copy goes only once the newer one is there.
			const remove = h.fs.remove.bind(h.fs);
			const kept: boolean[] = [];
			h.fs.remove = async (path) => {
				await remove(path);
				kept.push([...h.fs.files.keys()].some((p) => p.includes("/conflicts/") && load(h.fs.files.get(p)!).tasks.has("x")));
			};
			await h.store.handleExternalChange();
			expect(kept.length).toBeGreaterThan(0);
			expect(kept).not.toContain(false);
			const conflicts = await h.store.listConflicts();
			expect(conflicts).toHaveLength(1);
			const [c] = conflicts;
			const content = load(h.fs.files.get(c!.path)!);
			expect(c!.revision).toBe(content.meta.revision);
			expect(content.tasks.has("during")).toBe(true);
			expect(c!.path).toBe(conflictEvent(h.events).path);
		});
	});

	describe("file header values never reach a path unchecked", () => {
		it("a traversal dbId makes the file damaged and writes nothing", async () => {
			const h = harness(emptyDbText("../../../../outside"));
			await h.store.open();
			expect(h.store.readOnlyState?.reason).toBe("damaged");
			expect([...h.fs.files.keys()].filter((p) => p !== DB_PATH)).toEqual([]);
		});

		it("a traversal dbId falls back to the known database's backups", async () => {
			const h = harness(emptyDbText("..%2F../x/../../outside"));
			h.local.knownDbId = "db-1";
			await h.store.open();
			expect(h.store.readOnlyState?.reason).toBe("damaged");
			expect(strayPaths(h)).toEqual([]);
			expect((await h.store.listConflicts()).length).toBe(1);
		});

		it("an unsafe known dbId from local state is not used", async () => {
			const h = harness("<<<<<<< not a database");
			h.local.knownDbId = "../../outside";
			await h.store.open();
			expect([...h.fs.files.keys()].filter((p) => p !== DB_PATH)).toEqual([]);
		});

		it("an external file with a traversal dbId or revision goes read-only without new paths", async () => {
			for (const [dbId, revision] of [
				["../../../../outside", "r-ok0000000001"],
				["db-1", "../../../../outside"],
			] as const) {
				const h = harness();
				await h.store.open();
				const d = load(h.dbText());
				h.fs.files.set(DB_PATH, serializeDb({ ...d, meta: { ...d.meta, dbId, revision, history: [d.meta.revision] } }));
				await h.store.handleExternalChange();
				expect(h.store.readOnlyState?.reason).toBe("damaged");
				expect(strayPaths(h)).toEqual([]);
			}
		});

		it("BackupStore keeps every path inside its root", async () => {
			const fs = new MemoryFileGateway();
			const backups = new BackupStore(fs, "root/db-1", new FakeClock(), "d-test");
			const path = await backups.writeConflict("x", "../../../evil");
			expect(path.startsWith("root/db-1/conflicts/")).toBe(true);
			expect(path).not.toContain("..");
			await expect(backups.read("root/db-1/../../outside.cpbase")).rejects.toThrow();
			await expect(backups.read("elsewhere/file.cpbase")).rejects.toThrow();
			await expect(backups.resolveConflict("root/db-1/conflicts/../../../x.cpbase")).rejects.toThrow();
			expect(dbBackupRoot("root", "db-1")).toBe("root/db-1");
			expect(() => dbBackupRoot("root", "../outside")).toThrow();
			expect(() => dbBackupRoot("root", "")).toThrow();
		});
	});

	describe("snapshots after an external reload", () => {
		it("seven git pulls within minutes add a reload snapshot each and no hourly one", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("t0"));
			await h.saveNow();
			h.clock.advance(61 * 60 * 1000);
			h.addTask(makeTask("t1"));
			await h.saveNow();
			const hourly = async () => (await h.store.listSnapshots()).filter((s) => s.kind === "hourly").map((s) => s.path);
			const before = await hourly();
			expect(before).toHaveLength(2);
			for (let i = 0; i < 7; i++) {
				h.clock.advance(5 * 60 * 1000);
				h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => d, `r-pull${String(i).padStart(8, "0")}`));
				await h.store.handleExternalChange();
				h.addTask(makeTask(`p${i}`));
				await h.saveNow();
			}
			expect(await hourly()).toEqual(before);
			const reloads = (await h.store.listSnapshots()).filter((s) => s.kind === "reload");
			expect(reloads).toHaveLength(7);
		});

		it("#250: after 30 outside reloads, each followed by a save, a damaged file still recovers the last write", async () => {
			const h = harness();
			await h.store.open();
			for (let i = 0; i < 30; i++) {
				h.clock.advance(60_000);
				h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => d, `r-pull${String(i).padStart(8, "0")}`));
				await h.store.handleExternalChange();
				h.addTask(makeTask(`p${i}`));
				await h.saveNow();
			}
			h.addTask(makeTask("last"));
			await h.saveNow();
			expect((await h.store.listSnapshots()).filter((s) => s.kind !== "daily")).toHaveLength(10);
			h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
			const reopened = h.newStore();
			await reopened.open();
			expect(reopened.readOnlyState).toMatchObject({ reason: "damaged" });
			expect(reopened.data.tasks.size).toBe(31);
			expect(reopened.data.tasks.has("last")).toBe(true);
		});
	});

	describe("explicit replacement: commands that arrive meanwhile are never lost", () => {
		it("a commit during the pre-restore snapshot ends up in that snapshot", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("before"));
			await h.saveNow();
			interceptWrite(h, (p) => p.includes("/pre-restore-"), () => h.addTask(makeTask("during")), 1);
			await h.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-restore");
			const [pre] = (await h.store.listSnapshots()).filter((s) => s.kind === "pre-restore");
			const backup = load(h.fs.files.get(pre!.path)!);
			expect([...backup.tasks.keys()].sort()).toEqual(["before", "during"]);
			expect(h.store.data.tasks.size).toBe(0);
			h.scheduler.advance(SAVE_MAX_DELAY_MS);
			await drainPromises();
			expect(load(h.dbText()).tasks.size).toBe(0);
		});

		it("a commit during the replacing write is applied to the new state and saved", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("old"));
			await h.saveNow();
			interceptWrite(h, (p) => p === DB_PATH, () => h.addTask(makeTask("late")), 1);
			await h.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-restore");
			h.scheduler.advance(SAVE_MAX_DELAY_MS);
			await drainPromises();
			expect([...load(h.dbText()).tasks.keys()]).toEqual(["late"]);
		});

		it("a commit during restoreRecovered's write is saved", async () => {
			const h = harness();
			await h.store.open();
			h.addTask(makeTask("kept"));
			await h.saveNow();
			h.fs.files.set(DB_PATH, "<<<<<<< HEAD\nbroken\n");
			await h.store.handleExternalChange();
			interceptWrite(h, (p) => p === DB_PATH, () => h.addTask(makeTask("late")), 1);
			await h.store.restoreRecovered();
			h.scheduler.advance(SAVE_MAX_DELAY_MS);
			await drainPromises();
			expect([...load(h.dbText()).tasks.keys()].sort()).toEqual(["kept", "late"]);
		});
	});
});

// Regression tests for future-stamped snapshots, close() with pending changes,
// rollbacks and a newer-schema file that becomes valid. The import check and
// the command-queue routing are in tests/app/review3.test.ts.

describe("a snapshot stamped in the future (clock jumped back) never outranks later ones", () => {
	async function clockJump(): Promise<Harness> {
		const h = harness();
		await h.store.open(); // S0 stamped 2026-10-01
		h.clock.set("2027-10-01T10:00:00.000Z"); // wrong clock
		h.addTask(makeTask("a1"));
		await h.saveNow(); // S1 stamped 2027, holds a1
		h.clock.set("2026-10-01T11:00:00.000Z"); // corrected
		h.addTask(makeTask("a2"));
		await h.saveNow();
		await h.store.close();
		const s2 = h.newStore();
		await s2.open();
		h.addTask(makeTask("a3"), s2);
		await h.saveNow(s2);
		await s2.close();
		return h;
	}

	it("recovery returns the latest data after the clock was corrected", async () => {
		const h = await clockJump();
		h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
		const s3 = h.newStore();
		await s3.open();
		expect([...s3.data.tasks.keys()].sort()).toEqual(["a1", "a2", "a3"]);
	});

	it("lists snapshots stamped later than now last", async () => {
		const h = await clockJump();
		const list = await h.store.listSnapshots();
		const stamps = list.map((s) => s.stamp);
		const future = stamps.filter((s) => s.startsWith("2027"));
		expect(future.length).toBeGreaterThan(0);
		expect(stamps.slice(-future.length)).toEqual(future);
	});

	it("takes the hourly snapshot after the clock went back instead of waiting for the old time", async () => {
		const h = harness();
		await h.store.open();
		h.clock.set("2027-10-01T10:00:00.000Z");
		h.addTask(makeTask("a1"));
		await h.saveNow();
		h.clock.set("2026-10-01T11:00:00.000Z");
		h.addTask(makeTask("a2"));
		await h.saveNow();
		const real = (await h.store.listSnapshots()).filter((s) => s.kind === "hourly" && s.stamp.startsWith("2026"));
		expect(real.map((s) => s.stamp.slice(0, 15))).toContain("20261001T110000");
	});

	it("still recovers from a future-stamped snapshot when its journal is the only chain to the last write", async () => {
		const h = harness();
		await h.store.open(); // S0 (old state)
		h.clock.set("2027-10-01T10:00:00.000Z");
		h.addTask(makeTask("a1"));
		await h.saveNow(); // hourly S1 (future) holds a1, journal reset
		h.clock.set("2026-10-01T10:05:00.000Z");
		// Snapshots can no longer be written, so a2 survives only in the journal on top of S1.
		const full = interceptWrite(
			h,
			(p) => p.includes("/snapshots/"),
			() => {
				throw new Error("disk full");
			},
		);
		h.addTask(makeTask("a2"));
		await h.saveNow();
		full.restore();
		h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
		const s2 = h.newStore();
		await s2.open();
		expect([...s2.data.tasks.keys()].sort()).toEqual(["a1", "a2"]);
	});

	it("future-stamped snapshots never push out real ones: they are the first to go", async () => {
		const fs = new MemoryFileGateway();
		const clock = new FakeClock("2027-10-01T10:00:00.000Z");
		const backups = new BackupStore(fs, "root", clock, "d-test");
		const text = (revision: string) => emptyDbText("db-1", revision);
		for (let i = 0; i < 12; i++) {
			await backups.writeSnapshot("hourly", text(`r-future${i}`));
			clock.advance(1000);
		}
		clock.set("2026-10-01T10:00:00.000Z");
		for (let i = 0; i < 12; i++) {
			await backups.writeSnapshot("hourly", text(`r-real${i}`));
			clock.advance(1000);
		}
		await backups.prune();
		const left = (await backups.listSnapshots()).map((s) => s.revision);
		expect(left).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((i) => `r-real${i}`));
	});
});

describe("close() keeps pending changes whenever the save left the store dirty", () => {
	it("writes the conflict copy and announces it even if the file was recreated meanwhile", async () => {
		let recreate: string | null = null;
		const wrap = (file: DbFile): DbFile => ({
			read: () => file.read(),
			write: async (content, expected) => {
				const r = await file.write(content, expected);
				if (!r.written && r.current === null && recreate !== null) h.fs.files.set(DB_PATH, recreate);
				return r;
			},
		});
		const h = harness(emptyDbText(), undefined, wrap);
		await h.store.open();
		h.addTask(makeTask("saved"));
		await h.saveNow();
		recreate = h.dbText();
		h.addTask(makeTask("pending"));
		h.fs.files.delete(DB_PATH);
		await h.store.close();
		const conflicts = await h.store.listConflicts();
		expect(conflicts).toHaveLength(1);
		expect(load(h.fs.files.get(conflicts[0]!.path)!).tasks.has("pending")).toBe(true);
		const e = h.events.find((x) => x.type === "pending-saved-as-conflict");
		expect(e).toEqual({ type: "pending-saved-as-conflict", path: conflicts[0]!.path });
	});

	it("announces the copy for a deleted file too, and nothing when everything was saved", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		h.fs.files.delete(DB_PATH);
		await h.store.close();
		expect(h.events.filter((x) => x.type === "pending-saved-as-conflict")).toHaveLength(1);

		const clean = harness();
		await clean.store.open();
		clean.addTask(makeTask("t1"));
		await clean.store.close();
		expect(clean.events.some((x) => x.type === "pending-saved-as-conflict")).toBe(false);
		expect(await clean.store.listConflicts()).toHaveLength(0);
	});
});

describe("only the revision just written is a self-write", () => {
	async function threeSaves() {
		const h = harness();
		await h.store.open();
		const texts: string[] = [];
		for (const id of ["t1", "t2", "t3"]) {
			h.addTask(makeTask(id));
			await h.saveNow();
			texts.push(h.dbText());
		}
		h.events.length = 0;
		return { h, texts: texts as [string, string, string] };
	}
	const types = (events: StoreEvent[]) => events.map((e) => e.type);

	it("#315: a rollback to an older own revision loads it, keeps the newer one as a conflict copy, and later saves go on from it", async () => {
		const { h, texts } = await threeSaves();
		h.fs.files.set(DB_PATH, texts[0]);
		await h.store.handleExternalChange();
		expect([...h.store.data.tasks.keys()]).toEqual(["t1"]);
		expect(types(h.events).filter((t) => t === "conflict")).toHaveLength(1);
		const [copy] = await h.store.listConflicts();
		expect([...load(h.fs.files.get(copy!.path)!).tasks.keys()]).toEqual(["t1", "t2", "t3"]);
		h.addTask(makeTask("t4"));
		await h.saveNow();
		expect([...load(h.dbText()).tasks.keys()].sort()).toEqual(["t1", "t4"]);
	});

	it("with pending edits the rollback keeps them in the conflict copy too", async () => {
		const { h, texts } = await threeSaves();
		h.addTask(makeTask("pending"));
		h.fs.files.set(DB_PATH, texts[0]);
		await h.store.handleExternalChange();
		expect(types(h.events)).toContain("conflict");
		expect([...h.store.data.tasks.keys()]).toEqual(["t1"]);
		const [c] = await h.store.listConflicts();
		expect(load(h.fs.files.get(c!.path)!).tasks.has("pending")).toBe(true);
	});

	it("a rollback that arrives before its modify event is not overwritten by the next save", async () => {
		const { h, texts } = await threeSaves();
		h.fs.files.set(DB_PATH, texts[1]);
		h.addTask(makeTask("pending"));
		await h.saveNow();
		expect(h.dbText()).toBe(texts[1]);
		expect(types(h.events)).toContain("conflict");
		expect([...h.store.data.tasks.keys()].sort()).toEqual(["t1", "t2"]);
	});

	it("the current revision is still a no-op", async () => {
		const { h } = await threeSaves();
		await h.store.handleExternalChange();
		expect(types(h.events)).toEqual([]);
		expect(h.store.data.tasks.size).toBe(3);
	});
});

describe("a newer-schema database becomes writable again when the file is valid again", () => {
	it("an external change back to a current-schema file reloads it and clears read-only", async () => {
		const base = emptyDbText();
		const h = harness(atSchema(base, 99));
		await h.store.open();
		expect(h.store.readOnlyState?.reason).toBe("newer-schema");
		h.events.length = 0;
		h.fs.files.set(DB_PATH, descendant(base, (d) => withTask(d, makeTask("back")).next, "r-downgraded01"));
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState).toBeNull();
		expect(h.store.data.tasks.has("back")).toBe(true);
		expect(h.events.map((e) => e.type)).toEqual(expect.arrayContaining(["writable", "loaded"]));
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);
		h.addTask(makeTask("after"));
		await h.saveNow();
		expect([...load(h.dbText()).tasks.keys()].sort()).toEqual(["after", "back"]);
	});

	it("the same revision with the schema version lowered is not skipped as a self-write", async () => {
		const base = emptyDbText();
		const h = harness(atSchema(base, 99));
		await h.store.open();
		h.fs.files.set(DB_PATH, base);
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState).toBeNull();
	});

	it("a still-newer file stays read-only, shows what can be read, and is never written", async () => {
		const base = emptyDbText();
		const h = harness(atSchema(base, 99));
		await h.store.open();
		const other = atSchema(descendant(base, (d) => withTask(d, makeTask("theirs")).next, "r-newer0000001"), 100);
		h.fs.files.set(DB_PATH, other);
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState?.reason).toBe("newer-schema");
		expect(h.store.data.tasks.has("theirs")).toBe(true);
		expect(() => h.addTask(makeTask("t1"))).toThrow(/read-only/);
		await h.store.flush();
		h.scheduler.advance(60_000);
		expect(h.dbText()).toBe(other);
		expect(h.fs.writes.filter((p) => p === DB_PATH)).toEqual([]);
	});
});

// Regression tests for the store: retries after a write that threw, recovery that reads as few snapshots as it can,
// and close() with edits it cannot keep (it never rejects).

describe("a retry after a write that threw (header intact) is still our own write", () => {
	it("stays writable and saves the retry", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		h.fs.failNextWrite((p) => p === DB_PATH, 400); // torn: the header survives, the write throws
		await h.saveNow();
		expect(h.events.some((e) => e.type === "save-error")).toBe(true);
		await h.saveNow(); // the retry runs before the torn file's modify event is handled
		expect(h.store.readOnlyState).toBeNull();
		expect(h.events.some((e) => e.type === "read-only")).toBe(false);
		expect(load(h.dbText()).tasks.has("t1")).toBe(true);
		// the late modify event for the torn file changes nothing
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState).toBeNull();
		expect(h.store.data.tasks.has("t1")).toBe(true);
	});

	it("survives several failed attempts before one succeeds", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		h.fs.failNextWrite((p) => p === DB_PATH, 400);
		h.fs.failNextWrite((p) => p === DB_PATH, 400);
		await h.saveNow();
		await h.saveNow();
		await h.saveNow();
		expect(h.store.readOnlyState).toBeNull();
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);
		expect(load(h.dbText()).tasks.has("t1")).toBe(true);
	});

	it("a revision attempted before a successful write is an external change again (rollback)", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		h.fs.failNextWrite((p) => p === DB_PATH, 1_000_000); // the whole file lands, then the write throws
		await h.saveNow();
		const failedText = h.dbText();
		const failedRevision = revisionOf(failedText);
		h.addTask(makeTask("t2"));
		await h.saveNow(); // succeeds: the failed revision is no longer pending
		expect(revisionOf(h.dbText())).not.toBe(failedRevision);
		expect(h.store.data.tasks.has("t2")).toBe(true);
		h.fs.files.set(DB_PATH, failedText);
		await h.store.handleExternalChange();
		expect([...h.store.data.tasks.keys()]).toEqual(["t1"]);
	});
});

describe("recoverLatest reads only the copies it needs", () => {
	async function manySnapshots() {
		const h = harness();
		await h.store.open();
		for (const id of ["a", "b", "c", "d"]) {
			h.clock.advance(SNAPSHOT_INTERVAL_MS + 1000);
			h.addTask(makeTask(id));
			await h.saveNow();
		}
		// two more saves that live only in the journal on top of the newest snapshot
		h.addTask(makeTask("e"));
		await h.saveNow();
		h.addTask(makeTask("f"));
		await h.saveNow();
		await h.store.close();
		return h;
	}
	const copyReads = (spy: { mock: { calls: unknown[][] } }): number => spy.mock.calls.filter((c) => String(c[0]).endsWith(".cpbase")).length;

	it("reads one copy when the newest one is valid, and still reaches the last write", async () => {
		const h = await manySnapshots();
		expect((await h.store.listSnapshots()).length).toBeGreaterThanOrEqual(4);
		h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
		const spy = vi.spyOn(BackupStore.prototype, "read");
		try {
			const s2 = h.newStore();
			await s2.open();
			expect([...s2.data.tasks.keys()].sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
			expect(copyReads(spy)).toBe(1);
		} finally {
			spy.mockRestore();
		}
	});

	it("skips an unreadable newest copy and takes the next one", async () => {
		const h = await manySnapshots();
		h.fs.files.set((await h.store.listSnapshots())[0]!.path, "garbage");
		h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
		const spy = vi.spyOn(BackupStore.prototype, "read");
		try {
			const s2 = h.newStore();
			await s2.open();
			expect([...s2.data.tasks.keys()].sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
			expect(copyReads(spy)).toBe(2);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("close() with edits that cannot be kept", () => {
	// When close() cannot keep unsaved edits anywhere, it says so with its own event and still resolves. It is not
	// the generic save error, which promises a retry that a closed store never makes.

	function failConflictWrites(h: Harness): void {
		interceptWrite(
			h,
			(p) => p.includes("/conflicts/"),
			() => {
				throw new Error("disk full");
			},
		);
	}

	it("resolves and emits edits-lost with the reason when the file cannot be written and neither can the conflict copy", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		h.fs.failNextWrite((p) => p === DB_PATH);
		failConflictWrites(h);
		await expect(h.store.close()).resolves.toBeUndefined();
		const lost = h.events.filter((e) => e.type === "edits-lost");
		expect(lost).toHaveLength(1);
		expect(lost[0]).toMatchObject({ type: "edits-lost" });
		expect(lost[0]?.type === "edits-lost" && lost[0].message).toContain("disk full");
		expect(h.events.some((e) => e.type === "pending-saved-as-conflict")).toBe(false);
	});

	it("does not report 'could not be kept' as a save error (a closed store never retries)", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		h.fs.failNextWrite((p) => p === DB_PATH);
		failConflictWrites(h);
		await h.store.close();
		const saveErrors = h.events.filter((e) => e.type === "save-error");
		expect(saveErrors.some((e) => /could not be kept/i.test(e.message))).toBe(false);
		expect(h.scheduler.pending).toBe(0);
	});

	it("emits edits-lost when the final save throws on a concurrent change and the copy cannot be written", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => d, "r-other0000001"));
		failConflictWrites(h);
		await expect(h.store.close()).resolves.toBeUndefined();
		const lost = h.events.filter((e) => e.type === "edits-lost");
		expect(lost).toHaveLength(1);
		expect(lost[0]?.type === "edits-lost" && lost[0].message).toContain("disk full");
	});

	it("emits no edits-lost when the conflict copy is written, or when nothing was pending", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		h.fs.files.delete(DB_PATH);
		await h.store.close();
		expect(h.events.filter((e) => e.type === "pending-saved-as-conflict")).toHaveLength(1);
		expect(h.events.some((e) => e.type === "edits-lost")).toBe(false);

		const clean = harness();
		await clean.store.open();
		await clean.store.close();
		expect(clean.events.some((e) => e.type === "edits-lost")).toBe(false);
	});

	it("emits no edits-lost when the final save succeeds", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		await h.store.close();
		expect(h.events.some((e) => e.type === "edits-lost" || e.type === "save-error")).toBe(false);
	});
});

describe("a torn journal line", () => {
	it("#102: later entries stay readable and the next snapshot still resets the journal", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		await h.saveNow();
		// The app quits in the middle of an append: the last line has no end.
		const journal = h.fs.files.get(JOURNAL_PATH) ?? "";
		h.fs.files.set(JOURNAL_PATH, journal.slice(0, journal.length - 20));
		const s = h.newStore();
		await s.open();
		h.addTask(makeTask("t2"), s);
		await h.saveNow(s);
		h.addTask(makeTask("t3"), s);
		await h.saveNow(s);
		const backups = new BackupStore(h.fs, dbBackupRoot(BACKUP_ROOT, "db-1"), h.clock, "d-test");
		const ids = (await backups.readJournal()).flatMap((e) => e.ops.map((op) => op.id));
		expect(ids).toEqual(["t2", "t3"]);

		// The hourly snapshot covers every entry, so the journal keeps no edits.
		h.clock.advance(SNAPSHOT_INTERVAL_MS);
		h.addTask(makeTask("t4"), s);
		await h.saveNow(s);
		expect((await backups.readJournal()).flatMap((e) => e.ops.map((op) => op.id))).toEqual([]);

		// Damage after one more save recovers it from the snapshot and the journal.
		h.addTask(makeTask("t5"), s);
		await h.saveNow(s);
		h.fs.files.set(DB_PATH, h.dbText().slice(0, 100));
		const s2 = h.newStore();
		await s2.open();
		expect(s2.readOnlyState?.reason).toBe("damaged");
		expect([...s2.data.tasks.keys()].sort()).toEqual(["t1", "t2", "t3", "t4", "t5"]);
	});
});

describe("edits waiting to be saved when the file turns unreadable", () => {
	it("#101: a damaged file repaired to the other side is a conflict, and Keep mine brings the edit back", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("saved"));
		await h.saveNow();
		const good = h.dbText();
		h.addTask(makeTask("pending"));
		h.fs.files.set(DB_PATH, `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`);
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState?.reason).toBe("damaged");

		// The merge is resolved to the other side, a descendant of the saved revision.
		h.fs.files.set(DB_PATH, descendant(good, (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState).toBeNull();
		expect(h.store.data.tasks.has("theirs")).toBe(true);
		const path = conflictEvent(h.events).path;
		expect(h.fs.files.get(path)).toContain('"id":"pending"');
		// One copy holds the edit; the damaged text is the other.
		expect((await h.store.listConflicts()).filter((c) => h.fs.files.get(c.path)?.includes('"id":"pending"'))).toHaveLength(1);

		await h.store.restoreConflict(path);
		expect([...load(h.dbText()).tasks.keys()].sort()).toEqual(["pending", "saved"]);
	});

	it("#101: a newer-schema file while an edit waits, then a valid file, is a conflict", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("saved"));
		await h.saveNow();
		const good = h.dbText();
		h.addTask(makeTask("pending"));
		const newer = atSchema(descendant(good, (d) => d, "r-newer"), 99);
		h.fs.files.set(DB_PATH, newer);
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState?.reason).toBe("newer-schema");
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);

		h.fs.files.set(DB_PATH, descendant(good, (d) => withTask(d, makeTask("back")).next, "r-back"));
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState).toBeNull();
		expect(h.store.data.tasks.has("back")).toBe(true);
		expect(h.fs.files.get(conflictEvent(h.events).path)).toContain('"id":"pending"');
	});

	it("#101: closing while the file is damaged points at the copy that holds the edit", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("saved"));
		await h.saveNow();
		const good = h.dbText();
		h.addTask(makeTask("pending"));
		h.fs.files.set(DB_PATH, `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`);
		await h.store.handleExternalChange();
		await h.store.close();
		const kept = h.events.find((e) => e.type === "pending-saved-as-conflict");
		if (kept?.type !== "pending-saved-as-conflict") throw new Error("the copy was not announced");
		expect(h.fs.files.get(kept.path)).toContain('"id":"pending"');
	});

	const damagedText = (good: string): string => `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`;
	const newerText = (good: string): string => atSchema(descendant(good, (d) => d, "r-newer"), 99);
	const theirsText = (good: string): string => descendant(good, (d) => withTask(d, makeTask("theirs")).next, "r-theirs");
	it.each([
		{ name: "a damaged file, with an edit waiting", arriving: damagedText, waiting: ["pending"] },
		{ name: "a damaged file, with nothing waiting", arriving: damagedText, waiting: [] },
		{ name: "a newer-schema file, with an edit waiting", arriving: newerText, waiting: ["pending"] },
		{ name: "a version that forks, with an edit waiting", arriving: theirsText, waiting: ["pending"] },
	])("#332: $name: an edit made at any moment while the copies are written is in the copy the user is told about", async ({ arriving, waiting }) => {
		let accepted = 0;
		// The edit comes after the n-th change of the backup folder, and that many turns of the promise queue later.
		for (let change = 0; change < 4; change++) {
			for (let turns = 0; turns < 30; turns++) {
				const h = harness();
				await h.store.open();
				h.addTask(makeTask("saved"));
				await h.saveNow();
				const good = h.dbText();
				for (const id of waiting) h.addTask(makeTask(id));
				h.fs.files.set(DB_PATH, arriving(good));
				let changes = 0;
				let taken = false;
				const editLater = async (): Promise<void> => {
					for (let i = 0; i < turns; i++) await Promise.resolve();
					// Once the store is read-only it refuses the edit, and the user is told.
					if (h.store.readOnlyState !== null || h.store.data.tasks.has("theirs")) return;
					h.addTask(makeTask("during"));
					taken = true;
				};
				const write = h.fs.write.bind(h.fs);
				h.fs.write = async (path, data) => {
					await write(path, data);
					if (path.includes("/conflicts/") && changes++ === change) void editLater();
				};
				await h.store.handleExternalChange();
				h.fs.write = write;
				await drainPromises();
				if (!taken) continue;
				accepted++;
				if (h.store.readOnlyState !== null) {
					h.fs.files.set(DB_PATH, theirsText(good));
					await h.store.handleExternalChange();
				}
				const copy = load(h.fs.files.get(conflictEvent(h.events).path)!);
				expect([...copy.tasks.keys()].sort(), `change ${change}, ${turns} turns`).toEqual(["during", ...waiting, "saved"].sort());
				const copies = (await h.store.listConflicts()).filter((c) => h.fs.files.get(c.path)?.includes('"id":"during"'));
				expect(copies).toHaveLength(1);
			}
		}
		expect(accepted).toBeGreaterThan(0);
	});

	it("#332: while the copy of the damaged file cannot be written, the edits are in one copy, brought up to date by each try", async () => {
		const h = harness();
		await h.store.open();
		h.fs.files.set(DB_PATH, "garbage");
		const full = interceptWrite(h, (p) => p.includes("-damaged"), () => {
			throw new Error("disk full");
		});
		const edits: string[] = [];
		/** What each conflict copy with an edit holds. It is there before the damaged text is tried: the app can be killed in between. */
		const copies = async () =>
			(await h.store.listConflicts()).map((c) => h.fs.files.get(c.path)!).filter((text) => text !== "garbage").map((text) => [...load(text).tasks.keys()]);
		for (let i = 1; i <= 4; i++) {
			h.clock.advance(SAVE_RETRY_MS);
			edits.push(`t${i}`);
			h.addTask(makeTask(`t${i}`));
			await h.store.handleExternalChange();
			expect(full.hits).toBe(i);
			expect(h.store.isDirty).toBe(true);
			expect(await copies()).toEqual([edits]);
		}
		full.restore();
		edits.push("t5");
		h.addTask(makeTask("t5"));
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState?.reason).toBe("damaged");
		expect(await copies()).toEqual([edits]);
		await h.store.close();
		const kept = h.events.find((e) => e.type === "pending-saved-as-conflict");
		expect([...load(h.fs.files.get(kept?.type === "pending-saved-as-conflict" ? kept.path : "")!).tasks.keys()]).toEqual(edits);
	});

	const foundBy = [
		{ way: "its modify event", find: (h: Harness) => h.store.handleExternalChange() },
		{ way: "the next save", find: (h: Harness) => h.store.flush() },
	];
	it.each([
		...foundBy.flatMap((by) => [
			{ name: "a damaged file, with an edit waiting,", arriving: damagedText, waiting: ["pending"], ...by },
			{ name: "a version that forks, with an edit waiting,", arriving: theirsText, waiting: ["pending"], ...by },
		]),
		{ name: "a damaged file, with nothing waiting,", arriving: damagedText, waiting: [], ...foundBy[0]! },
		{ name: "a version that forks, with nothing waiting,", arriving: (good: string) => theirsText(emptyDbText(load(good).meta.dbId)), waiting: [], ...foundBy[0]! },
	])("#332: $name is found by $way and its conflict copy cannot be written: the user is told, nothing is dropped or overwritten, and the retry takes it in", async ({ arriving, waiting, find }) => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("saved"));
		await h.saveNow();
		for (const id of waiting) h.addTask(makeTask(id));
		// The timer of the edit's own save is not what is looked at here.
		h.scheduler.timers.clear();
		const arrived = arriving(h.dbText());
		h.fs.files.set(DB_PATH, arrived);
		h.events.length = 0;
		const full = interceptWrite(h, (p) => p.includes("/conflicts/"), () => {
			throw new Error("disk full");
		});
		await find(h);
		// Each try is one timer away from the one before it, also when a flush came in between.
		for (let tries = 1; tries <= 3; tries++) {
			expect(full.hits).toBe(tries);
			expect(h.events).toEqual(Array.from({ length: tries }, () => ({ type: "save-error", message: "disk full" })));
			expect(h.dbText()).toBe(arrived);
			expect(h.store.isDirty).toBe(waiting.length > 0);
			expect([...h.store.data.tasks.keys()]).toEqual(["saved", ...waiting]);
			h.scheduler.advance(SAVE_RETRY_MS - 1);
			await drainPromises();
			expect(full.hits).toBe(tries);
			if (tries === 2) await h.store.flush();
			else h.scheduler.advance(1);
			await drainPromises();
			await drainPromises();
		}
		full.restore();
		h.scheduler.advance(SAVE_RETRY_MS);
		await h.store.flush();
		expect(h.store.isDirty).toBe(false);
		expect(h.scheduler.pending).toBe(0);
		expect(h.dbText()).toBe(arrived);
		expect(h.events.map((e) => e.type)).toContain(arriving === damagedText ? "read-only" : "conflict");
		const texts = (await h.store.listConflicts()).map((c) => h.fs.files.get(c.path)!);
		expect(texts.includes(arrived)).toBe(arriving === damagedText);
		const ours = texts.filter((text) => text !== arrived).map((text) => [...load(text).tasks.keys()].sort());
		expect(ours).toEqual(arriving === damagedText && waiting.length === 0 ? [] : [[...waiting, "saved"]]);
	});

	describe.each([
		{ name: "was repaired", kind: "pre-repair", version: (text: string) => descendant(text, (d) => withTask(d, makeTask("t1", { categoryId: "missing" })).next, "r-remote") },
		{ name: "was upgraded", kind: "pre-migration", version: (text: string) => asSchema8(descendant(text, (d) => withTask(d, makeTask("t1")).next, "r-remote")) },
	])("#332: a version that $name on reload, while no backup of its text can be written,", ({ kind, version }) => {
		async function arrives() {
			const h = harness();
			await h.store.open();
			const arrived = version(h.dbText());
			h.fs.files.set(DB_PATH, arrived);
			const full = interceptWrite(h, (p) => p.includes("/snapshots/"), () => {
				throw new Error("disk full");
			});
			await h.store.handleExternalChange();
			return { h, arrived, full };
		}

		it("is not overwritten before that backup is there, which is written once", async () => {
			const { h, arrived, full } = await arrives();
			h.addTask(makeTask("mine"));
			await h.saveNow();
			expect(h.events.filter((e) => e.type === "save-error")).toHaveLength(2);
			expect(h.dbText()).toBe(arrived);
			full.restore();
			h.scheduler.advance(SAVE_RETRY_MS);
			await h.store.flush();
			expect([...load(h.dbText()).tasks.keys()]).toEqual(["mine", "t1"]);
			for (const id of ["later1", "later2"]) {
				h.clock.advance(1000);
				h.addTask(makeTask(id));
				await h.saveNow();
			}
			const backups = (await h.store.listSnapshots()).filter((s) => s.kind === kind);
			expect(backups.map((s) => h.fs.files.get(s.path))).toEqual([arrived]);
		});

		it("leaves the edits made meanwhile where the next start finds them when the app is killed", async () => {
			const { h, arrived, full } = await arrives();
			const edits = ["mine1", "mine2", "mine3"];
			for (const id of edits) {
				h.addTask(makeTask(id));
				h.clock.advance(SAVE_RETRY_MS);
				h.scheduler.advance(SAVE_RETRY_MS);
				await h.store.flush();
			}
			expect(h.dbText()).toBe(arrived);
			full.restore();
			h.events.length = 0;
			h.store = h.newStore();
			await h.store.open();
			const lost = h.events.find((e) => e.type === "lost-revision");
			const path = lost?.type === "lost-revision" ? lost.path : null;
			expect((await h.store.listConflicts()).map((c) => c.path)).toEqual([path]);
			await h.store.restoreConflict(path!);
			expect([...load(h.dbText()).tasks.keys()]).toEqual([...edits, "t1"]);
		});

		it("does not hide what was saved before it from the next start, when nothing else can be written either", async () => {
			const h = harness();
			await h.store.open();
			const old = h.dbText();
			h.addTask(makeTask("saved"));
			await h.saveNow();
			h.fs.files.set(DB_PATH, version(h.dbText()));
			const full = interceptWrite(h, (p) => p !== DB_PATH, () => {
				throw new Error("disk full");
			});
			await h.store.handleExternalChange();
			h.addTask(makeTask("mine"));
			await h.saveNow();
			full.restore();
			h.fs.files.set(DB_PATH, descendant(old, (d) => d, "r-other"));
			h.events.length = 0;
			h.store = h.newStore();
			await h.store.open();
			const lost = h.events.find((e) => e.type === "lost-revision");
			const path = lost?.type === "lost-revision" ? lost.path : null;
			expect([...load(h.fs.files.get(path!)!).tasks.keys()]).toEqual(["saved"]);
		});
	});

	it("#332: a copy that cannot be written for another database that arrives leaves the open one in its own backup folder", async () => {
		const h = harness();
		// What this device saved in the other database is missing from the version that arrives.
		const other = harness(emptyDbText("db-2"));
		await other.store.open();
		for (const id of ["there1", "there2"]) {
			other.addTask(makeTask(id));
			await other.saveNow();
		}
		await h.store.open();
		h.addTask(makeTask("mine"));
		await h.saveNow();
		h.fs.files.set(DB_PATH, "garbage");
		await h.store.handleExternalChange();
		for (const [path, text] of other.fs.files) if (path !== DB_PATH) h.fs.files.set(path, text);
		h.local.setLastWritten("db-2", other.local.getLastWritten("db-2")!);
		h.fs.files.set(DB_PATH, descendant(emptyDbText("db-2"), (d) => d, "r-elsewhere"));
		h.fs.failNextWrite((p) => p.includes("/db-2/conflicts/"));
		await h.store.handleExternalChange();
		expect(h.events.at(-1)).toEqual({ type: "save-error", message: "Injected write fault" });
		expect(h.store.backupStore?.root).toBe(`${BACKUP_ROOT}/db-1`);
		h.scheduler.advance(SAVE_RETRY_MS);
		await h.store.flush();
		expect(h.store.data.meta.dbId).toBe("db-2");
		const kept = [...h.fs.files].filter(([p, text]) => p.includes("/conflicts/") && text !== "garbage").map(([p, text]) => [p.split("/")[2], [...load(text).tasks.keys()]]);
		expect(kept).toEqual([["db-1", ["mine"]], ["db-2", ["there1", "there2"]]]);
	});

	it("#101: Restore backup writes the edit, so a later valid file is no conflict", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("saved"));
		await h.saveNow();
		const good = h.dbText();
		h.addTask(makeTask("pending"));
		h.fs.files.set(DB_PATH, `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`);
		await h.store.handleExternalChange();
		await h.store.restoreRecovered();
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
		await h.store.handleExternalChange();
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);
		expect([...h.store.data.tasks.keys()].sort()).toEqual(["pending", "saved", "theirs"]);
	});
});

describe("a damaged file of a database this device never had", () => {
	it("#348: is damaged in another way while it is shown: no save is reported as failed or tried again, and nothing is written", async () => {
		const h = harness("garbage");
		await h.store.open();
		h.events.length = 0;
		h.fs.files.set(DB_PATH, "other garbage");
		await h.store.handleExternalChange();
		expect(h.events.map((e) => e.type)).toEqual(["read-only"]);
		expect(h.scheduler.pending).toBe(0);
		expect([...h.fs.files]).toEqual([[DB_PATH, "other garbage"]]);
		h.fs.files.set(DB_PATH, emptyDbText());
		await h.store.handleExternalChange();
		expect(h.store.readOnlyState).toBeNull();
	});
});

describe("a version loaded over a fork is not reported missing later", () => {
	it("#116: after Keep theirs, the next open reports no lost revision and writes no new copy", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("mine"));
		await h.saveNow();
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
		await h.store.handleExternalChange();
		await h.store.resolveConflict(conflictEvent(h.events).path);
		await h.store.close();
		h.events.length = 0;

		const s2 = h.newStore();
		await s2.open();
		expect(h.events.some((e) => e.type === "lost-revision")).toBe(false);
		expect(await s2.listConflicts()).toEqual([]);
		expect(s2.data.tasks.has("theirs")).toBe(true);
	});

	it("#116: with no choice made before quitting, the open copy is the only one", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("mine"));
		await h.saveNow();
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => d, "r-theirs"));
		await h.store.handleExternalChange();
		await h.store.close();
		h.events.length = 0;

		const s2 = h.newStore();
		await s2.open();
		expect(h.events.some((e) => e.type === "lost-revision")).toBe(false);
		expect(await s2.listConflicts()).toHaveLength(1);
	});

	it("#116: a revision lost while Logwell was closed is still reported", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("mine"));
		await h.saveNow();
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => d, "r-theirs"));
		await h.store.handleExternalChange();
		await h.store.close();
		// A later save of ours is replaced while Logwell is closed.
		const s2 = h.newStore();
		await s2.open();
		h.addTask(makeTask("later"), s2);
		await h.saveNow(s2);
		await s2.close();
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => d, "r-other"));
		h.events.length = 0;

		await h.newStore().open();
		expect(h.events.some((e) => e.type === "lost-revision")).toBe(true);
	});
});

describe("the retry after a write that threw but landed", () => {
	it("#139: keeps the landed revision in history, so a device that read it fast-forwards", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t1"));
		landUnseen(h);
		await h.saveNow();
		const landed = revisionOf(h.dbText());
		// Another device syncs the landed file and reads it.
		const other = h.newStore();
		await other.open();
		expect(other.data.meta.revision).toBe(landed);

		h.scheduler.advance(SAVE_RETRY_MS);
		await drainPromises();
		const retried = load(h.dbText()).meta;
		expect(retried.revision).not.toBe(landed);
		expect(retried.baseRevision).toBe(landed);
		expect(retried.history).toContain(landed);

		h.events.length = 0;
		await other.handleExternalChange();
		expect(h.events.some((e) => e.type === "conflict")).toBe(false);
		expect(other.data.meta.revision).toBe(retried.revision);
	});
});

describe("two sections with one name in a list", () => {
	function withSections(text: string, ...names: string[]): string {
		const data = load(text);
		const sections = new Map(data.sections);
		names.forEach((name, i) => {
			const id = `sec-${i + 1}`;
			sections.set(id, { id, categoryId: "inbox", name, nameKey: name.toLowerCase(), sortKey: `V${i}`, createdAt: data.meta.writtenAt, modifiedAt: data.meta.writtenAt });
		});
		return serializeDb({ ...data, sections });
	}

	it("#104: opening reports the duplicate but never rewrites the file or takes a backup", async () => {
		const text = withSections(emptyDbText(), "Doing", "Doing");
		const h = harness(text);
		for (const store of [h.store, h.newStore()]) {
			await store.open();
			await store.close();
		}
		expect(h.dbText()).toBe(text);
		expect([...h.fs.files.keys()].some((p) => p.includes("/pre-repair-"))).toBe(false);
		expect(h.events.some((e) => e.type === "repaired")).toBe(false);
		const noticed = h.events.filter((e) => e.type === "noticed");
		expect(noticed).toHaveLength(2);
		expect(noticed[0]?.type === "noticed" && noticed[0].notes.join(" ")).toContain('Section "Doing" has the same name');
	});

	it("#104: an outside change that still has the duplicate is reloaded without a rewrite", async () => {
		const h = harness();
		await h.store.open();
		const incoming = withSections(descendant(h.dbText(), (d) => d, "r-remote"), "Doing", "Doing");
		h.fs.files.set(DB_PATH, incoming);
		await h.store.handleExternalChange();
		expect(h.store.data.sections.size).toBe(2);
		expect(h.dbText()).toBe(incoming);
		h.scheduler.advance(SAVE_MAX_DELAY_MS);
		await drainPromises();
		expect(h.dbText()).toBe(incoming);
	});

	it("#104: an outside change that is repaired on reload says so", async () => {
		const h = harness();
		await h.store.open();
		h.events.length = 0;
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("t1", { categoryId: "missing" })).next, "r-remote"));
		await h.store.handleExternalChange();
		const repaired = h.events.find((e) => e.type === "repaired");
		expect(repaired?.type === "repaired" && repaired.issues.join(" ")).toContain("Task t1");
	});
});

describe("a handler of the reload that throws", () => {
	it("#118: the conflict is still announced and the repaired file still saved", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("mine"));
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("t1", { categoryId: "missing" })).next, "r-remote"));
		const push = h.events.push.bind(h.events);
		h.events.push = (...events: StoreEvent[]) => {
			const n = push(...events);
			if (events.some((e) => e.type === "loaded")) throw new Error("a view failed");
			return n;
		};
		await expect(h.store.handleExternalChange()).rejects.toThrow("a view failed");
		expect(h.events.some((e) => e.type === "conflict")).toBe(true);
		expect(h.events.some((e) => e.type === "repaired")).toBe(true);
		const saved = load(h.dbText());
		expect(saved.meta.revision).not.toBe("r-remote");
		expect(saved.tasks.get("t1")?.categoryId).toBe("inbox");
	});
});

describe("the last save before the app quits", () => {
	it("#117: a write that fails keeps the edits as a conflict copy, and a later close adds no second copy", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		h.fs.failNextWrite((p) => p === DB_PATH);
		await h.store.flushBeforeQuit();
		const kept = h.events.find((e) => e.type === "pending-saved-as-conflict");
		if (kept?.type !== "pending-saved-as-conflict") throw new Error("the edits were not kept");
		expect(h.fs.files.get(kept.path)).toContain('"id":"pending"');

		// Unload may still close the store; its save fails again.
		h.fs.failNextWrite((p) => p === DB_PATH);
		await h.store.close();
		expect(await h.store.listConflicts()).toHaveLength(1);
	});

	it("#332: an edit made after a cancelled quit is in the copy too when the next quit cannot save either", async () => {
		const h = harness();
		await h.store.open();
		for (const id of ["first", "second"]) {
			h.addTask(makeTask(id));
			h.fs.failNextWrite((p) => p === DB_PATH);
			h.clock.advance(1000);
			await h.store.flushBeforeQuit();
		}
		const copies = await h.store.listConflicts();
		expect(copies.map((c) => [...load(h.fs.files.get(c.path)!).tasks.keys()])).toEqual([["first", "second"]]);
	});

	describe.each<{ name: string; ends: StoreEvent["type"]; next: (h: Harness) => Promise<void> }>([
		{ name: "a damaged file arrives", ends: "read-only", next: (h) => (h.fs.files.set(DB_PATH, "garbage"), h.store.handleExternalChange()) },
		{ name: "the next quit cannot save either", ends: "pending-saved-as-conflict", next: (h) => h.store.flushBeforeQuit() },
	])("#332: after a cancelled quit whose edits are in a conflict copy, another edit is made and $name:", ({ ends, next }) => {
		async function quitAndEdit() {
			const h = harness();
			await h.store.open();
			interceptWrite(h, (p) => p === DB_PATH, () => {
				throw new Error("file locked");
			});
			h.addTask(makeTask("first"));
			await h.store.flushBeforeQuit();
			h.addTask(makeTask("second"));
			h.events.length = 0;
			return h;
		}
		/** The edits in each listed copy that can be read. */
		const copies = async (h: Harness) =>
			(await h.store.listConflicts()).map((c) => h.fs.files.get(c.path)!).filter((text) => parseDbText(text).ok).map((text) => [...load(text).tasks.keys()]);

		it("a new copy that fails halfway leaves the one there, and the next try replaces it", async () => {
			const h = await quitAndEdit();
			for (let i = 0; i < 12; i++) {
				h.fs.failNextWrite((p) => p.includes("/conflicts/"), 40);
				await next(h).catch(() => undefined);
				expect((await h.store.listConflicts()).length).toBe(1);
				expect(await copies(h)).toEqual([["first"]]);
			}
			await next(h);
			expect(await copies(h)).toEqual([["first", "second"]]);
		});

		it("the app being killed while the new copy is written leaves the one there", async () => {
			const h = await quitAndEdit();
			const write = h.fs.write.bind(h.fs);
			await new Promise<void>((killed) => {
				h.fs.write = async (path, data) => {
					if (!path.includes("/conflicts/")) return write(path, data);
					h.fs.files.set(path, data.slice(0, 40));
					killed();
					await new Promise(() => undefined);
				};
				void next(h);
			});
			h.fs.write = write;
			h.store = h.newStore();
			await h.store.open();
			expect(await copies(h)).toContainEqual(["first"]);
		});

		it("the older copy is only gone once the new one is there, and one that cannot be removed is no error", async () => {
			const h = await quitAndEdit();
			const [older] = await h.store.listConflicts();
			let there: string[][] = [];
			h.fs.remove = async (path) => {
				if (path !== older!.path) return;
				there = await copies(h);
				throw new Error("file locked");
			};
			await next(h);
			expect(there).toContainEqual(["first", "second"]);
			expect(h.events.map((e) => e.type)).toContain(ends);
		});
	});

	it.each<{ name: string; meanwhile: (h: Harness) => Promise<void>; holds: string[] }>([
		{
			name: "a save that succeeded",
			meanwhile: async (h) => {
				await h.saveNow();
				h.addTask(makeTask("second"));
			},
			holds: ["first", "second"],
		},
		{
			name: "an import that could not be saved",
			meanwhile: (h) => {
				h.fs.failNextWrite((p) => p === DB_PATH);
				return h.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), null);
			},
			holds: ["imported"],
		},
	])("#332: after a cancelled quit and $name, the next quit that cannot save keeps a copy of its own", async ({ meanwhile, holds }) => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("first"));
		h.fs.failNextWrite((p) => p === DB_PATH);
		await h.store.flushBeforeQuit();
		h.clock.advance(1000);
		await meanwhile(h);
		h.fs.failNextWrite((p) => p === DB_PATH);
		await h.store.flushBeforeQuit();
		const [newest, older] = await h.store.listConflicts();
		const { tasks, meta } = load(h.fs.files.get(newest!.path)!);
		expect([...tasks.keys()]).toEqual(holds);
		expect(meta.baseRevision).toBe(h.store.data.meta.revision);
		expect([...load(h.fs.files.get(older!.path)!).tasks.keys()]).toEqual(["first"]);
	});

	it("#332: a second quit with no new edit uses the copy of the first one, also when nothing can be written any more", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		h.fs.failNextWrite((p) => p === DB_PATH);
		await h.store.flushBeforeQuit();
		const [copy] = await h.store.listConflicts();
		interceptWrite(h, () => true, () => {
			throw new Error("disk full");
		});
		h.events.length = 0;
		await h.store.flushBeforeQuit();
		expect(h.events).toContainEqual({ type: "pending-saved-as-conflict", path: copy!.path });
		expect(h.events.map((e) => e.type)).not.toContain("edits-lost");
	});

	it("#332: after a cancelled quit whose copy was dismissed, the next quit that cannot save keeps the edits in a new one", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		interceptWrite(h, (p) => p === DB_PATH, () => {
			throw new Error("file locked");
		});
		await h.store.flushBeforeQuit();
		const [dismissed] = await h.store.listConflicts();
		await h.store.resolveConflict(dismissed!.path);
		h.events.length = 0;
		await h.store.flushBeforeQuit();
		const waiting = await h.store.listConflicts();
		expect(waiting.map((c) => [...load(h.fs.files.get(c.path)!).tasks.keys()])).toEqual([["pending"]]);
		expect(h.events).toContainEqual({ type: "pending-saved-as-conflict", path: waiting[0]!.path });
	});

	it.each([
		{ name: "in the file, and in no copy,", locked: false },
		{ name: "in the one conflict copy, when the file cannot be written,", locked: true },
	])("#332: an edit made at any moment while the quit saves is $name before the app may go", async ({ locked }) => {
		for (let at = 0; ; at++) {
			const h = harness();
			await h.store.open();
			// The quit's save also writes a snapshot, after the file.
			h.clock.advance(SNAPSHOT_INTERVAL_MS);
			h.addTask(makeTask("pending"));
			let changes = 0;
			const during = <A extends [string, ...unknown[]]>(apply: (...args: A) => Promise<void>) => async (...args: A): Promise<void> => {
				if (changes++ === at) h.addTask(makeTask("during"));
				if (locked && args[0] === DB_PATH) throw new Error("file locked");
				await apply(...args);
			};
			Object.assign(h.fs, { write: during(h.fs.write.bind(h.fs)), append: during(h.fs.append.bind(h.fs)), remove: during(h.fs.remove.bind(h.fs)) });
			await h.store.flushBeforeQuit();
			if (changes <= at) {
				expect(at).toBeGreaterThan(3);
				return;
			}
			const copies = (await h.store.listConflicts()).map((c) => [...load(h.fs.files.get(c.path)!).tasks.keys()]);
			expect(copies, `change ${at}`).toEqual(locked ? [["during", "pending"]] : []);
			if (!locked) expect([...load(h.dbText()).tasks.keys()], `change ${at}`).toEqual(["during", "pending"]);
			expect(h.events.some((e) => e.type === "edits-lost")).toBe(false);
		}
	});

	it("#332: a quit ends although an edit comes in with every save, and none is lost", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("t0"));
		const saves = interceptWrite(h, (p) => p === DB_PATH, () => h.addTask(makeTask(`t${saves.hits}`)));
		await h.store.flushBeforeQuit();
		const [copy] = await h.store.listConflicts();
		expect(load(h.fs.files.get(copy!.path)!).tasks.size).toBe(saves.hits + 1);
	});

	it("#117: a save that succeeds keeps no copy, and nothing pending writes nothing", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		await h.store.flushBeforeQuit();
		expect(load(h.dbText()).tasks.has("pending")).toBe(true);
		await h.store.flushBeforeQuit();
		expect(h.events.some((e) => e.type === "pending-saved-as-conflict" || e.type === "edits-lost")).toBe(false);
		expect(await h.store.listConflicts()).toEqual([]);
	});

	it("#117: when the copy cannot be written either, it says the edits are lost", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		h.fs.failNextWrite((p) => p === DB_PATH);
		h.fs.failNextWrite((p) => p.includes("/conflicts/"));
		await expect(h.store.flushBeforeQuit()).resolves.toBeUndefined();
		expect(h.events.some((e) => e.type === "edits-lost")).toBe(true);
	});
});

describe("#248: whether a quit has to wait for the store", () => {
	it.each<{ name: string; act: (h: Harness) => Promise<unknown> | void }>([
		{ name: "an open", act: () => undefined },
		{
			name: "a save",
			act: (h) => {
				h.addTask(makeTask("saved"));
				return h.saveNow();
			},
		},
		{ name: "a flush with nothing to write", act: (h) => h.store.flush() },
		{ name: "a job that was refused", act: (h) => expect(h.store.restoreRecovered()).rejects.toThrow("No recovered backup") },
	])("nothing is left to save after $name", async ({ act }) => {
		const h = harness();
		await h.store.open();
		await act(h);
		expect(h.store.hasUnfinishedWork).toBe(false);
	});

	it.each<{ name: string; act: (h: Harness) => Promise<unknown> | void }>([
		{ name: "an edit is not saved yet", act: (h) => h.addTask(makeTask("pending")) },
		{
			name: "a save failed",
			act: (h) => {
				h.fs.failNextWrite((p) => p === DB_PATH);
				h.addTask(makeTask("pending"));
				return h.saveNow();
			},
		},
		{
			name: "a second job is queued behind the one that finished",
			act: (h) => {
				const first = h.store.flush();
				void h.store.flush();
				return first;
			},
		},
	])("a quit waits while $name", async ({ act }) => {
		const h = harness();
		await h.store.open();
		await act(h);
		expect(h.store.hasUnfinishedWork).toBe(true);
	});

	it("a quit waits while the database is still opening", async () => {
		const h = harness();
		const opening = h.store.open();
		expect(h.store.hasUnfinishedWork).toBe(true);
		await opening;
		expect(h.store.hasUnfinishedWork).toBe(false);
	});

	it("a quit waits while a save is writing, when nothing is dirty any more but the file does not hold the edit yet", async () => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("pending"));
		const during: { dirty: boolean; unfinished: boolean }[] = [];
		interceptWrite(h, (p) => p === DB_PATH, () => during.push({ dirty: h.store.isDirty, unfinished: h.store.hasUnfinishedWork }));
		await h.saveNow();
		expect(during).toEqual([{ dirty: false, unfinished: true }]);
		expect(h.store.hasUnfinishedWork).toBe(false);
	});

	it("a quit waits while edits kept as a conflict copy are not announced yet", async () => {
		const h = harness();
		await h.store.open();
		const good = h.dbText();
		h.addTask(makeTask("pending"));
		h.fs.files.set(DB_PATH, `<<<<<<< HEAD\n${good}=======\n${good}>>>>>>> other\n`);
		await h.store.handleExternalChange();
		expect(h.store.isDirty).toBe(false);
		expect(h.store.hasUnfinishedWork).toBe(true);

		// The valid file is back and the copy is announced as a conflict.
		h.fs.files.set(DB_PATH, descendant(good, (d) => d, "r-theirs"));
		await h.store.handleExternalChange();
		expect(h.fs.files.get(conflictEvent(h.events).path)).toContain('"id":"pending"');
		expect(h.store.hasUnfinishedWork).toBe(false);
	});
});

describe("CpbaseStore: a failed backup", () => {
	it("#134: a snapshot that cannot be written after a good save is a backup error, not a save error, and the next save tries again", async () => {
		const h = harness();
		await h.store.open();
		h.clock.advance(SNAPSHOT_INTERVAL_MS);
		h.fs.failNextWrite((p) => p.includes("/snapshots/hourly-"));
		h.addTask(makeTask("saved"));
		await h.saveNow();

		expect(load(h.dbText()).tasks.has("saved")).toBe(true);
		expect(h.events.some((e) => e.type === "save-error")).toBe(false);
		expect(h.events.filter((e) => e.type === "backup-error")).toEqual([{ type: "backup-error", message: "Injected write fault" }]);

		const hourly = async () => (await h.fs.list(`${BACKUP_ROOT}/db-1/snapshots`)).filter((p) => p.includes("/hourly-")).length;
		const before = await hourly();
		h.addTask(makeTask("next"));
		await h.saveNow();
		expect(await hourly()).toBe(before + 1);
	});
});

describe("#250: a save that keeps failing leaves one extra snapshot", () => {
	const others = async (h: Harness) => (await h.store.listSnapshots()).filter((s) => s.kind !== "daily");
	const failFile = (h: Harness, times?: number) =>
		interceptWrite(
			h,
			(p) => p === DB_PATH,
			() => {
				throw new Error("file locked");
			},
			times,
		);

	/** An open store whose full save (after an import) failed `times` times, 5 s apart. */
	async function failingImport(times: number): Promise<Harness> {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("before"));
		await h.saveNow();
		h.clock.advance(1000);
		failFile(h, times);
		await h.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-import");
		for (let i = 1; i < times; i++) {
			h.clock.advance(SAVE_RETRY_MS);
			h.addTask(makeTask(`try${i}`));
			await h.saveNow();
		}
		expect(h.events.filter((e) => e.type === "save-error")).toHaveLength(times);
		return h;
	}

	it("#250: the copy made before an import survives 12 failed writes, and one copy of the tries is left", async () => {
		const h = await failingImport(12);
		const kinds = async () => (await others(h)).map((s) => s.kind);
		expect(await kinds()).toEqual(["hourly", "pre-import", "hourly"]);
		const [newest, preImport] = await others(h);
		expect(load(h.fs.files.get(newest!.path)!).tasks.size).toBe(11);
		expect([...load(h.fs.files.get(preImport!.path)!).tasks.keys()]).toEqual(["before"]);

		h.clock.advance(SAVE_RETRY_MS);
		await h.saveNow();
		expect(await kinds()).toEqual(["hourly", "pre-import", "hourly"]);
		expect((await others(h))[0]!.revision).toBe(revisionOf(h.dbText()));
	});

	it("#250: a snapshot whose save reached the file stays after the next full save", async () => {
		const h = await failingImport(2);
		h.clock.advance(SAVE_RETRY_MS);
		await h.saveNow();
		const saved = (await others(h))[0]!.path;
		h.clock.advance(1000);
		await h.store.replaceAll(collectionsOf(load(emptyDbText())), "pre-import");
		expect((await others(h)).map((s) => s.path)).toContain(saved);
	});

	it("#250: a try whose own snapshot cannot be written keeps the copy of the try before it", async () => {
		const h = await failingImport(2);
		const kept = (await others(h))[0]!.path;
		failFile(h, 1);
		h.fs.failNextWrite((p) => p.includes("/snapshots/"), 40);
		h.clock.advance(SAVE_RETRY_MS);
		await h.saveNow();
		expect((await others(h))[0]!.path).toBe(kept);
		expect(await others(h)).toHaveLength(3);
	});

	it("#250: a copy that cannot be removed fails neither the save nor the snapshot written for it", async () => {
		const h = await failingImport(2);
		h.fs.remove = async () => {
			throw new Error("file busy");
		};
		h.clock.advance(SAVE_RETRY_MS);
		await h.saveNow();
		expect(h.store.isDirty).toBe(false);
		expect(load(h.dbText()).tasks.has("try1")).toBe(true);
		expect(h.events.filter((e) => e.type === "save-error")).toHaveLength(2);
		// The snapshot counts as written, so the next save needs no other one.
		const written = h.fs.writes.filter((p) => p.includes("/snapshots/")).length;
		h.addTask(makeTask("next"));
		await h.saveNow();
		expect(h.fs.writes.filter((p) => p.includes("/snapshots/"))).toHaveLength(written);
	});

	it("#250: tries against a deleted file leave one copy too", async () => {
		const h = await failingImport(1);
		h.fs.files.delete(DB_PATH);
		for (let i = 0; i < 4; i++) {
			h.clock.advance(SAVE_RETRY_MS);
			await h.saveNow();
		}
		expect((await others(h)).map((s) => s.kind)).toEqual(["hourly", "pre-import", "hourly"]);
	});

	it.each<{ name: string; act: (h: Harness) => Promise<void> }>([
		{
			name: "a write that threw after the whole file landed, then the next save",
			act: async (h) => {
				h.fs.failNextWrite((p) => p === DB_PATH, 1_000_000);
				await h.saveNow();
				expect(load(h.dbText()).tasks.has("imported")).toBe(true);
				h.clock.advance(SAVE_RETRY_MS);
				await h.saveNow();
			},
		},
		{
			name: "a file damaged between tries, then Restore backup",
			act: async (h) => {
				h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
				await h.store.handleExternalChange();
				expect(h.store.readOnlyState).toMatchObject({ reason: "damaged" });
				h.clock.advance(1000);
				await h.store.restoreRecovered();
			},
		},
	])("#250: $name: the import is recoverable and no extra snapshot is left", async ({ act }) => {
		const h = harness();
		await h.store.open();
		h.addTask(makeTask("before"));
		await h.saveNow();
		h.clock.advance(1000);
		failFile(h, 1);
		await h.store.replaceAll(collectionsOf(withTask(load(emptyDbText()), makeTask("imported")).next), "pre-import");
		h.clock.advance(SAVE_RETRY_MS);
		await act(h);
		expect(h.store.isDirty).toBe(false);
		expect((await others(h)).map((s) => s.kind)).toEqual(["hourly", "pre-import", "hourly"]);
		expect((await others(h))[0]!.revision).toBe(revisionOf(h.dbText()));

		h.fs.files.set(DB_PATH, h.dbText().slice(0, 60));
		const reopened = h.newStore();
		await reopened.open();
		expect([...reopened.data.tasks.keys()]).toEqual(["imported"]);
	});

	it.each<{ name: string; arrive: (h: Harness) => Promise<void> }>([
		{ name: "its modify event", arrive: (h) => h.store.handleExternalChange() },
		{ name: "the next try finding it", arrive: (h) => h.saveNow() },
	])("#250: once another version is loaded through $name, the copy of the last try stays", async ({ arrive }) => {
		const h = await failingImport(2);
		h.clock.advance(SAVE_RETRY_MS);
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => d, "r-outside00001"));
		await arrive(h);
		expect(h.events.some((e) => e.type === "conflict")).toBe(true);
		const lastTry = (await others(h))[0]!.path;
		h.clock.advance(1000);
		h.addTask(makeTask("after"));
		await h.saveNow();
		expect(h.store.isDirty).toBe(false);
		expect((await others(h)).map((s) => s.path)).toContain(lastTry);
	});
});
