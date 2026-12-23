import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { LocalStorageRenameQueue } from "../../src/obsidian/renameQueue";
import { collectionsOf, CURRENT_SCHEMA_VERSION } from "../../src/persistence/schema";
import { MemoryRenameQueue, type NoteRename, type RenameQueuePort, type RenameTimers } from "../../src/app/ports";
import { NoteRenameTracker } from "../../src/app/noteRenames";
import { drainPromises } from "../helpers";
import { asSchema6, DB_PATH, day, descendant, emptyDbText, makeTask, withTask } from "../persistence/fixtures";
import { LINK_NOTE_LABEL, UNLINK_NOTE_LABEL } from "../../src/app/TaskService";
import { buildList, calendarTasks, linkedNotes } from "../../src/app/views";
import { layoutWeek } from "../../src/domain/calendar";
import { emptyFilter, noteOf, type StatusFilter } from "../../src/domain/queries";
import { indexOccurrenceRecords, projectOccurrences } from "../../src/domain/recurrence";
import type { DateSpec } from "../../src/domain/types";
import { dateRange, movedDate, rule } from "../domain/recurrence-fixtures";
import { type AppHarness, appHarness, expectDomainError, makeReadOnly, makeWritable, reopen, storeOverride, waitFor } from "./harness";
import { readHeader } from "../../src/persistence/serializer";

describe("note renames", () => {
	// Rename tracking: chained renames in quick succession, queued renames across reloads and the
	// memory-only rename queue.

	type Rename = [oldPath: string, newPath: string, isFolder: boolean];

	const CHAINS: { name: string; link: string; renames: [Rename, Rename]; final: string }[] = [
		{
			name: "file then file",
			link: "A.md",
			renames: [
				["A.md", "B.md", false],
				["B.md", "Folder/B.md", false],
			],
			final: "Folder/B.md",
		},
		{
			name: "file then folder",
			link: "Notes/A.md",
			renames: [
				["Notes/A.md", "Notes/B.md", false],
				["Notes", "Archive/Notes", true],
			],
			final: "Archive/Notes/B.md",
		},
		{
			name: "folder then file",
			link: "Notes/A.md",
			renames: [
				["Notes", "Archive", true],
				["Archive/A.md", "Archive/B.md", false],
			],
			final: "Archive/B.md",
		},
	];

	async function linkedTask(h: AppHarness, path: string): Promise<string> {
		h.notes.files.set(path, "");
		const { task } = await h.app.tasks.create({ title: "T" });
		await h.app.tasks.linkNote(task.id, path);
		return task.id;
	}

	const pathOf = (h: AppHarness, id: string) => h.app.store.state.tasks.get(id)?.descriptionNote?.path;

	describe("chained renames in quick succession", () => {
		for (const chain of CHAINS) {
			it(`writable: ${chain.name} applies both, in order`, async () => {
				const h = await appHarness();
				const id = await linkedTask(h, chain.link);
				// The second event arrives before the first rewrite has committed.
				const [first, second] = chain.renames.map(([o, n, f]) => h.app.noteRenames.rewriteNotePaths(o, n, f));
				expect([await first, await second]).toEqual([1, 1]);
				expect(pathOf(h, id)).toBe(chain.final);
			});

			it(`read-only: ${chain.name} is replayed in order once writable`, async () => {
				const h = await appHarness();
				const id = await linkedTask(h, chain.link);
				await h.saveNow();
				const saved = h.dbText();
				await makeReadOnly(h);
				const counts = await Promise.all(chain.renames.map(([o, n, f]) => h.app.noteRenames.rewriteNotePaths(o, n, f)));
				expect(counts).toEqual([0, 0]);
				await makeWritable(h, saved);
				await waitFor(() => pathOf(h, id) === chain.final);
			});
		}

		it("a rename accepted while writable that runs after the store turned read-only is queued, not thrown", async () => {
			const h = await appHarness();
			const id = await linkedTask(h, "A.md");
			await h.saveNow();
			const saved = h.dbText();
			// Hold the command queue with a slow command, so the rename runs later.
			let release!: () => void;
			const gate = new Promise<void>((r) => (release = r));
			h.store.replaceAll = () => gate;
			const blocker = h.app.store.replaceAll(collectionsOf(h.store.data), null);
			const first = h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false);
			await makeReadOnly(h);
			const second = h.app.noteRenames.rewriteNotePaths("B.md", "Folder/B.md", false);
			release();
			await blocker;
			expect([await first, await second]).toEqual([0, 0]);
			expect(pathOf(h, id)).toBe("A.md");
			await makeWritable(h, saved);
			await waitFor(() => pathOf(h, id) === "Folder/B.md");
		});
	});

	describe("queued renames survive a reload (per database)", () => {
		const linked = makeTask("t1", { descriptionNote: { path: "A.md", linkedAt: "2026-10-01T09:00:00.000Z" } });
		const supported = descendant(emptyDbText(), (d) => withTask(d, linked).next, "r-base00000001");
		const newer = supported.replace(`"schemaVersion":${CURRENT_SCHEMA_VERSION}`, `"schemaVersion":${CURRENT_SCHEMA_VERSION + 1}`);

		it("a rename seen while the schema was newer is applied after a plugin update and reload", async () => {
			const renames = new MemoryRenameQueue();
			const h = await appHarness({ initial: newer, renames });
			expect(h.app.store.readOnlyState?.reason).toBe("newer-schema");
			expect(await h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false)).toBe(0);
			expect(renames.load("db-1")).toEqual([{ oldPath: "A.md", newPath: "B.md", isFolder: false }]);

			// The plugin update: the same database now loads (modelled by a supported file).
			h.fs.files.set(DB_PATH, supported);
			const h2 = await reopen(h, renames);
			expect(h2.app.store.readOnlyState).toBeNull();
			expect(pathOf(h2, "t1")).toBe("B.md");
			expect(renames.load("db-1")).toEqual([]);
			await h2.saveNow(h2.store);
			expect(h2.dbText()).toContain('"path":"B.md"');
		});

		it("replay is idempotent: references already rewritten elsewhere stay as they are", async () => {
			const renames = new MemoryRenameQueue();
			renames.save("db-1", [
				{ oldPath: "A.md", newPath: "B.md", isFolder: false },
				{ oldPath: "B.md", newPath: "C.md", isFolder: false },
			]);
			// Another device already applied both renames.
			const done = descendant(supported, (d) => withTask(d, { ...linked, descriptionNote: { path: "C.md", linkedAt: linked.createdAt } }).next, "r-done00000001");
			const h = await appHarness({ initial: done, renames });
			const before = h.app.store.state;
			await h.app.noteRenames.resumeRenames();
			await drainPromises();
			expect(h.app.store.state).toBe(before);
			expect(renames.load("db-1")).toEqual([]);
			// Resuming twice changes nothing either.
			await h.app.noteRenames.resumeRenames();
			expect(pathOf(h, "t1")).toBe("C.md");
		});

		it("#134: a reloaded rename that fails is told through the session's error channel, not dropped silently", async () => {
			const renames = new MemoryRenameQueue();
			renames.save("db-1", [{ oldPath: "A.md", newPath: "B.md", isFolder: false }]);
			const h = await appHarness({ initial: supported, renames });
			const errors: unknown[] = [];
			h.app.store.bus.onListenerError = (err) => errors.push(err);
			vi.spyOn(h.app.store, "run").mockRejectedValueOnce(new Error("disk error"));
			await h.app.noteRenames.resumeRenames();
			expect(errors).toHaveLength(1);
			const message = (errors[0] as Error).message;
			expect(message).toContain("A.md");
			expect(message).toContain("B.md");
			expect(message).toContain("disk error");
			expect(pathOf(h, "t1")).toBe("A.md");
		});

		it("queues are kept per database", async () => {
			const renames = new MemoryRenameQueue();
			renames.save("db-other", [{ oldPath: "A.md", newPath: "X.md", isFolder: false }]);
			const h = await appHarness({ initial: supported, renames });
			await h.app.noteRenames.resumeRenames();
			expect(pathOf(h, "t1")).toBe("A.md");
			expect(renames.load("db-other")).toHaveLength(1);
		});
	});

	describe("LocalStorageRenameQueue", () => {
		it("round-trips per dbId through JSON, clears on empty and ignores malformed entries", () => {
			const storage = new Map<string, string>();
			const app = {
				loadLocalStorage: (k: string): unknown => (storage.has(k) ? JSON.parse(storage.get(k)!) : null),
				saveLocalStorage: (k: string, v: unknown) => (v === null ? storage.delete(k) : storage.set(k, JSON.stringify(v))),
			} as unknown as App;
			const q = new LocalStorageRenameQueue(app);
			q.save("db-1", [{ oldPath: "A.md", newPath: "B.md", isFolder: false }]);
			expect(new LocalStorageRenameQueue(app).load("db-1")).toEqual([{ oldPath: "A.md", newPath: "B.md", isFolder: false }]);
			expect(q.load("db-2")).toEqual([]);
			q.save("db-1", []);
			expect(storage.size).toBe(0);
			storage.set("logwell-pending-renames-db-3", JSON.stringify({ v: 1, renames: [{ oldPath: "A.md" }, 5, { oldPath: "X", newPath: "Y", isFolder: true }] }));
			expect(q.load("db-3")).toEqual([{ oldPath: "X", newPath: "Y", isFolder: true }]);
		});

		it("#137: a stored value it cannot read is ignored and kept, and reading never throws", () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
			const storage = new Map<string, unknown>([
				["logwell-pending-renames-db-1", "{not json"],
				["logwell-pending-renames-db-2", { v: 2, renames: [] }],
			]);
			const app = {
				loadLocalStorage: (k: string): unknown => {
					if (k.endsWith("db-3")) throw new Error("denied");
					return storage.get(k) ?? null;
				},
				saveLocalStorage: (k: string, v: unknown) => void (v === null ? storage.delete(k) : storage.set(k, v)),
			} as unknown as App;
			const q = new LocalStorageRenameQueue(app);
			for (const db of ["db-1", "db-2", "db-3"]) expect(q.load(db)).toEqual([]);
			expect(storage.size).toBe(2);
			warn.mockRestore();
		});
	});

	// Writes of the rename queue are throttled: rewriting the whole queue for every queued and
	// drained rename would make a folder rename (one event per child) cost O(n^2) bytes.

	/** A rename queue that counts what it is asked to write. */
	class CountingQueue extends MemoryRenameQueue {
		writes = 0;
		bytes = 0;

		override save(dbId: string, renames: readonly NoteRename[]): void {
			this.writes++;
			this.bytes += JSON.stringify(renames).length;
			super.save(dbId, renames);
		}
	}

	const burst = (h: AppHarness, n: number): Promise<number>[] =>
		Array.from({ length: n }, (_, i) => h.app.noteRenames.rewriteNotePaths(`Projects/Big/note ${i}.md`, `Archive/Big/note ${i}.md`, false));

	/** Timers the test fires by hand, so the throttle window is deterministic. */
	class ManualTimers implements RenameTimers {
		private fn: (() => void) | null = null;

		set(fn: () => void): unknown {
			this.fn = fn;
			return 1;
		}

		clear(): void {
			this.fn = null;
		}

		get active(): boolean {
			return this.fn !== null;
		}

		fire(): void {
			const fn = this.fn;
			this.fn = null;
			fn?.();
		}
	}

	/** A rename tracker over the harness's store that uses the given queue and timers. */
	function serviceWith(h: AppHarness, queue: CountingQueue, timers: RenameTimers): NoteRenameTracker {
		return new NoteRenameTracker(h.app.store, queue, timers);
	}

	/** What one entry costs when serialized, with slack. A linear total stays within a small multiple of n entries. */
	const ENTRY_BYTES = 120;

	describe("rename bursts persist O(1) times, not once per event", () => {
		const N = 2000;

		it("writable: a synchronous burst applies every rename and writes the queue at most twice, linear in bytes", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			const id = await linkedTask(h, "Projects/Big/note 1500.md");
			await Promise.all(burst(h, N));
			expect(pathOf(h, id)).toBe("Archive/Big/note 1500.md");
			expect(q.writes).toBeLessThanOrEqual(2);
			expect(q.bytes).toBeLessThanOrEqual(2 * N * ENTRY_BYTES);
			expect(q.load("db-1")).toEqual([]);
		});

		it("writable: a single rename that applies at once never touches storage", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			const id = await linkedTask(h, "A.md");
			expect(await h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false)).toBe(1);
			expect(pathOf(h, id)).toBe("B.md");
			expect(q.writes).toBe(0);
		});

		it("read-only: a synchronous burst is bounded to a couple of writes, and all of it is kept in order", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			await makeReadOnly(h);
			const counts = await Promise.all(burst(h, N));
			expect(counts.every((c) => c === 0)).toBe(true);
			await waitFor(() => q.load("db-1").length === N, 3000);
			expect(q.writes).toBeLessThanOrEqual(3);
			expect(q.bytes).toBeLessThanOrEqual(3 * N * ENTRY_BYTES);
			const saved = q.load("db-1");
			expect(saved[0]).toEqual({ oldPath: "Projects/Big/note 0.md", newPath: "Archive/Big/note 0.md", isFolder: false });
			expect(saved[N - 1]?.oldPath).toBe(`Projects/Big/note ${N - 1}.md`);
		});

		it("read-only: a burst spread over many event-loop turns writes once at once, then once per cooldown", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			const timers = new ManualTimers();
			const tasks = serviceWith(h, q, timers);
			await makeReadOnly(h);
			const n = 300;
			for (let i = 0; i < n; i++) {
				void tasks.rewriteNotePaths(`F/${i}.md`, `G/${i}.md`, false);
				await new Promise((r) => setImmediate(r));
			}
			// Quadratic persistence would be n writes of a growing list.
			expect(q.writes).toBe(1);
			expect(q.load("db-1")).toHaveLength(1);
			timers.fire();
			expect(q.writes).toBe(2);
			expect(q.load("db-1")).toHaveLength(n);
			expect(q.bytes).toBeLessThanOrEqual(2 * n * ENTRY_BYTES);
			// Nothing new arrived, so the next cooldown ends without a write.
			timers.fire();
			expect(q.writes).toBe(2);
			expect(timers.active).toBe(false);
		});

		it("flushRenames writes what the cooldown still holds back", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			const timers = new ManualTimers();
			const tasks = serviceWith(h, q, timers);
			await makeReadOnly(h);
			await Promise.all(Array.from({ length: 50 }, (_, i) => tasks.rewriteNotePaths(`F/${i}.md`, `G/${i}.md`, false)));
			expect(q.load("db-1")).toHaveLength(1); // the first write went out at once
			tasks.flushRenames();
			expect(q.load("db-1")).toHaveLength(50);
			expect(timers.active).toBe(false);
			const writes = q.writes;
			tasks.flushRenames();
			expect(q.writes).toBe(writes);
		});

		it("read-only then writable: the burst replays in order and the stored queue is cleared", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			const id = await linkedTask(h, "A.md");
			await h.saveNow();
			const saved = h.dbText();
			await makeReadOnly(h);
			void h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false);
			void h.app.noteRenames.rewriteNotePaths("B.md", "C.md", false);
			void h.app.noteRenames.rewriteNotePaths("C.md", "Folder/C.md", false);
			await waitFor(() => q.load("db-1").length === 3);
			await makeWritable(h, saved);
			await waitFor(() => pathOf(h, id) === "Folder/C.md");
			await waitFor(() => q.load("db-1").length === 0);
		});

		it("a burst queued while read-only survives a reload and replays in order", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			const id = await linkedTask(h, "A.md");
			await h.saveNow();
			await makeReadOnly(h);
			void h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false);
			void h.app.noteRenames.rewriteNotePaths("B.md", "C.md", false);
			void h.app.noteRenames.rewriteNotePaths("C.md", "D.md", false);
			await waitFor(() => q.load("db-1").length === 3);
			// The file is repaired and the plugin reloads.
			h.fs.files.set(DB_PATH, h.dbText().replace(/^<<<<<<< HEAD\n/, ""));
			const h2 = await reopen(h, q);
			expect(pathOf(h2, id)).toBe("D.md");
			expect(q.load("db-1")).toEqual([]);
		});
	});

	describe("renames waiting behind a running drain are saved when the plugin closes", () => {
		const chain: Rename[] = [
			["A.md", "B.md", false],
			["B.md", "C.md", false],
			["C.md", "Folder/C.md", false],
		];

		/** A writable burst whose first rename is stuck in the command queue, so none has been applied. */
		async function burstInProgress(q: CountingQueue) {
			const h = await appHarness({ renames: q });
			const id = await linkedTask(h, "A.md");
			await h.saveNow();
			const saved = h.dbText();
			let release!: () => void;
			const gate = new Promise<void>((r) => (release = r));
			h.store.replaceAll = () => gate;
			const blocker = h.app.store.replaceAll(collectionsOf(h.store.data), null);
			const results = chain.map(([o, n, f]) => h.app.noteRenames.rewriteNotePaths(o, n, f));
			await drainPromises();
			return { h, id, saved, release, blocker, results };
		}

		it("flushRenames stores every unapplied rename even though no save was wanted", async () => {
			const q = new CountingQueue();
			const { h, release, blocker, results } = await burstInProgress(q);
			expect(q.writes).toBe(0); // writable: nothing has been stored so far
			h.app.noteRenames.flushRenames();
			expect(q.load("db-1")).toEqual(chain.map(([oldPath, newPath, isFolder]) => ({ oldPath, newPath, isFolder })));
			release();
			await blocker;
			await Promise.all(results);
		});

		it("a plugin unload at that moment loses nothing: reopening replays them once, in order", async () => {
			const q = new CountingQueue();
			const { h, id, saved, release, blocker } = await burstInProgress(q);
			h.app.noteRenames.flushRenames();
			// The plugin unloads here: only what is in local storage and the file survives.
			const stored = q.load("db-1");
			const survivingQueue = new MemoryRenameQueue();
			survivingQueue.save("db-1", stored);
			release();
			await blocker;

			const h2 = await appHarness({ initial: saved, renames: survivingQueue });
			expect(pathOf(h2, id)).toBe("A.md");
			await h2.app.noteRenames.resumeRenames();
			expect(pathOf(h2, id)).toBe("Folder/C.md");
			expect(survivingQueue.load("db-1")).toEqual([]);
			// Replaying a rename that was in fact already applied changes nothing.
			survivingQueue.save("db-1", stored);
			await h2.app.noteRenames.resumeRenames();
			expect(pathOf(h2, id)).toBe("Folder/C.md");
		});

		it("never writes under the placeholder id", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ initial: "garbage, not a database\n", renames: q });
			void h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false);
			await drainPromises();
			h.app.noteRenames.flushRenames();
			expect(q.writes).toBe(0);
		});

		it("does not clobber renames an earlier session stored and this one has not loaded yet", async () => {
			const q = new CountingQueue();
			q.save("db-1", [{ oldPath: "X.md", newPath: "Y.md", isFolder: false }]);
			const h = await appHarness({ renames: q });
			h.app.noteRenames.flushRenames();
			expect(q.load("db-1")).toEqual([{ oldPath: "X.md", newPath: "Y.md", isFolder: false }]);
		});

		it("with nothing waiting and nothing stored, a flush writes nothing", async () => {
			const q = new CountingQueue();
			const h = await appHarness({ renames: q });
			h.app.noteRenames.flushRenames();
			expect(q.writes).toBe(0);
		});
	});

	describe("a failing rename-queue save never hangs a rename", () => {
		class ThrowingQueue extends MemoryRenameQueue {
			override save(): void {
				throw new Error("QuotaExceeded");
			}
		}

		it("read-only: callers still get 0 and the renames stay queued in memory", async () => {
			const h = await appHarness({ renames: new ThrowingQueue() });
			await makeReadOnly(h);
			const result = await Promise.race([
				h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false),
				new Promise<string>((r) => setTimeout(() => r("hung"), 1000)),
			]);
			expect(result).toBe(0);
		});
	});
});

describe("renames while a database is damaged", () => {
	// A damaged database that was never known has the placeholder
	// id "unknown". Renames seen meanwhile must not be saved under it (it names no
	// database), and must follow the real id once the database loads.

	/** A queue that records every save, so a write under any id can be asserted. */
	class RecordingQueue implements RenameQueuePort {
		readonly entries = new Map<string, NoteRename[]>();
		readonly saves: { id: string; renames: NoteRename[] }[] = [];
		load(id: string): NoteRename[] {
			return (this.entries.get(id) ?? []).map((r) => ({ ...r }));
		}
		save(id: string, renames: readonly NoteRename[]): void {
			this.saves.push({ id, renames: renames.map((r) => ({ ...r })) });
			if (renames.length === 0) this.entries.delete(id);
			else this.entries.set(id, renames.map((r) => ({ ...r })));
		}
	}

	const GARBAGE = "garbage, not a database\n";
	const AB: NoteRename = { oldPath: "A.md", newPath: "B.md", isFolder: false };
	const BC: NoteRename = { oldPath: "B.md", newPath: "C.md", isFolder: false };

	const linked = makeTask("t1", { descriptionNote: { path: "A.md", linkedAt: "2026-10-01T09:00:00.000Z" } });
	const realDb = descendant(emptyDbText("db-real", "r-base00000001"), (d) => withTask(d, linked).next, "r-real00000001");
	const pathOf = (h: AppHarness) => h.app.store.state.tasks.get("t1")?.descriptionNote?.path;

	async function damagedUnknown(queue: RecordingQueue): Promise<AppHarness> {
		const h = await appHarness({ initial: GARBAGE, renames: queue });
		expect(h.store.readOnlyState?.reason).toBe("damaged");
		expect(h.store.data.meta.dbId).toBe("unknown");
		return h;
	}

	describe("renames while a never-known database is damaged", () => {
		it("are not written to storage under the placeholder id", async () => {
			const q = new RecordingQueue();
			const h = await damagedUnknown(q);
			expect(await h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false)).toBe(0);
			await h.app.noteRenames.rewriteNotePaths("B.md", "C.md", false);
			h.app.noteRenames.flushRenames();
			await drainPromises();
			expect(q.saves).toEqual([]);
			expect(q.entries.size).toBe(0);
		});

		it("are applied in order once the real database loads, after the real id's saved renames", async () => {
			const q = new RecordingQueue();
			// An earlier session saved A -> B for the real database.
			q.entries.set("db-real", [AB]);
			const h = await damagedUnknown(q);
			await h.app.noteRenames.rewriteNotePaths("B.md", "C.md", false); // waits: read-only
			expect(q.saves).toEqual([]);

			await makeWritable(h, realDb);
			await waitFor(() => pathOf(h) === "C.md");

			// Saved first (A -> B), then the in-memory one (B -> C): any other order leaves B.md.
			expect(q.saves.map((s) => s.id)).not.toContain("unknown");
			expect(q.entries.size).toBe(0);
		});

		it("without saved renames, the in-memory ones are applied to the real database", async () => {
			const q = new RecordingQueue();
			const h = await damagedUnknown(q);
			await h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false);
			await makeWritable(h, realDb);
			await waitFor(() => pathOf(h) === "B.md");
			expect(q.saves.map((s) => s.id)).not.toContain("unknown");
		});

		it("are saved under the real id when that database loads but cannot take them yet", async () => {
			const q = new RecordingQueue();
			const h = await damagedUnknown(q);
			await h.app.noteRenames.rewriteNotePaths("A.md", "B.md", false);
			await h.app.noteRenames.rewriteNotePaths("B.md", "C.md", false);

			// The file is repaired, but with a newer schema: loaded, still read-only.
			h.fs.files.set(DB_PATH, realDb.replace(`"schemaVersion":${CURRENT_SCHEMA_VERSION}`, `"schemaVersion":${CURRENT_SCHEMA_VERSION + 1}`));
			await h.store.handleExternalChange();
			expect(h.store.readOnlyState?.reason).toBe("newer-schema");
			expect(h.store.data.meta.dbId).toBe("db-real");
			h.app.store.notifyReloaded();
			await drainPromises();

			h.app.noteRenames.flushRenames();
			expect(q.saves.map((s) => s.id)).not.toContain("unknown");
			expect(q.entries.get("db-real")).toEqual([AB, BC]);
		});

		it("loading the real id's saved renames twice does not duplicate them", async () => {
			const q = new RecordingQueue();
			q.entries.set("db-real", [AB]);
			const h = await damagedUnknown(q);
			await h.app.noteRenames.resumeRenames(); // id still unknown: nothing is loaded
			await makeWritable(h, realDb);
			await waitFor(() => pathOf(h) === "B.md");
			await h.app.noteRenames.resumeRenames();
			h.app.store.notifyReloaded();
			await drainPromises();
			expect(pathOf(h)).toBe("B.md");
			expect(q.entries.size).toBe(0);
		});
	});

	describe("a known database keeps the existing behavior", () => {
		it("a damaged database whose id is known still persists under that id", async () => {
			const q = new RecordingQueue();
			const good = await appHarness({ renames: q });
			await good.store.close();
			// The same file path later turns damaged; the id is recovered from local state.
			const h2 = await appHarness({ initial: emptyDbText("db-known"), renames: q });
			h2.fs.files.set(DB_PATH, GARBAGE);
			await h2.store.handleExternalChange();
			expect(h2.store.readOnlyState?.reason).toBe("damaged");
			expect(h2.store.data.meta.dbId).toBe("db-known");
			await h2.app.noteRenames.rewriteNotePaths("A.md", "B.md", false);
			h2.app.noteRenames.flushRenames();
			expect(q.entries.get("db-known")).toEqual([AB]);
		});
	});
});

describe("description notes", () => {
	it("storage holds the path and link time, never the note text", async () => {
		const h = await appHarness();
		h.notes.files.set("Plan.md", "SECRET-BODY-TEXT with checklist\n- [ ] not a subtask");
		const { task } = await h.app.tasks.create({ title: "Plan things" });
		await h.app.tasks.linkNote(task.id, "Plan.md");
		await h.saveNow();
		const file = h.dbText();
		expect(file).toContain('"path":"Plan.md"');
		expect(file).not.toContain("SECRET-BODY-TEXT");
		// Checkboxes in the note never become subtasks.
		expect(h.app.store.state.tasks.size).toBe(1);
		for (const path of h.fs.files.keys()) expect(h.fs.files.get(path)).not.toContain("SECRET-BODY-TEXT");
	});

	// The free name for a taken one ("Plan ab (2)") is picked by the vault: "creates a note with its text at a free
	// name" in tests/obsidian/ticktick-vault-notes.test.ts.
	it("create names the note from the sanitized title in the note folder and links the path it got", async () => {
		const h = await appHarness();
		const { task } = await h.app.tasks.create({ title: "Plan: a/b" });
		const path = await h.app.tasks.createDescriptionNote(task.id);
		expect(path).toBe("Task notes/Plan ab.md");
		expect(h.app.store.state.tasks.get(task.id)?.descriptionNote?.path).toBe(path);
	});

	it("renames update references; renaming the task never renames the note", async () => {
		const h = await appHarness();
		h.notes.files.set("Plan.md", "");
		const { task } = await h.app.tasks.create({ title: "Plan", notePath: "Plan.md" });
		await h.app.tasks.update(task.id, { title: "Renamed" });
		expect(h.app.store.state.tasks.get(task.id)?.descriptionNote?.path).toBe("Plan.md");
		expect(await h.app.noteRenames.rewriteNotePaths("Plan.md", "Plan v2.md", false)).toBe(1);
		// Idempotent: the duplicate event of a folder rename is harmless.
		expect(await h.app.noteRenames.rewriteNotePaths("Plan.md", "Plan v2.md", false)).toBe(0);
		const t = h.app.store.state.tasks.get(task.id)!;
		expect(t.id).toBe(task.id);
		expect(t.descriptionNote?.path).toBe("Plan v2.md");
	});

	it("a folder rename rewrites every reference by prefix, including trashed tasks", async () => {
		const h = await appHarness();
		const a = (await h.app.tasks.create({ title: "A", notePath: "Notes/a.md" })).task;
		const b = (await h.app.tasks.create({ title: "B", notePath: "Notes/sub/b.md" })).task;
		await h.app.tasks.delete(b.id);
		await h.app.noteRenames.rewriteNotePaths("Notes", "Archive/Notes", true);
		expect(h.app.store.state.tasks.get(a.id)?.descriptionNote?.path).toBe("Archive/Notes/a.md");
		const trashed = [...h.app.store.state.trash.values()][0]!.tasks[0]!;
		expect(trashed.descriptionNote?.path).toBe("Archive/Notes/sub/b.md");
	});

	it("renames that arrive while read-only are replayed in order once writable", async () => {
		const h = await appHarness();
		const { task } = await h.app.tasks.create({ title: "Plan", notePath: "Notes/Plan.md" });
		await h.saveNow();
		const saved = h.dbText();
		await makeReadOnly(h);
		// A file rename, then a rename of its folder. Neither event comes again.
		expect(await h.app.noteRenames.rewriteNotePaths("Notes/Plan.md", "Notes/Plan v2.md", false)).toBe(0);
		expect(await h.app.noteRenames.rewriteNotePaths("Notes", "Archive", true)).toBe(0);
		expect(h.app.store.state.tasks.get(task.id)?.descriptionNote?.path).toBe("Notes/Plan.md");

		// The file is repaired outside Obsidian (another revision of the same database).
		const revision = readHeader(saved)!.revision;
		h.fs.files.set(DB_PATH, saved.replace(`"revision":"${revision}"`, '"revision":"r-repaired0001"'));
		await h.store.handleExternalChange();
		expect(h.app.store.readOnlyState).toBeNull();
		h.app.store.notifyStatus(); // DbSession does this on the store's "writable" event.
		await waitFor(() => h.app.store.state.tasks.get(task.id)?.descriptionNote?.path === "Archive/Plan v2.md");

		// Replaying is idempotent: a second status event changes nothing.
		const before = h.app.store.state;
		h.app.store.notifyStatus();
		await drainPromises();
		expect(h.app.store.state).toBe(before);
	});

	it("no note is created while read-only or for a missing task", async () => {
		const h = await appHarness();
		const { task } = await h.app.tasks.create({ title: "Plan" });
		await expect(h.app.tasks.createDescriptionNote("missing")).rejects.toMatchObject({ code: "NotFound" });
		await makeReadOnly(h);
		await expect(h.app.tasks.createDescriptionNote(task.id)).rejects.toMatchObject({ code: "ReadOnly" });
		expect(h.notes.writes).toEqual([]);
	});

	it("unlink leaves the file; a missing note does not block the task", async () => {
		const h = await appHarness();
		h.notes.files.set("Shared.md", "x");
		const a = (await h.app.tasks.create({ title: "A", notePath: "Shared.md" })).task;
		const b = (await h.app.tasks.create({ title: "B", notePath: "Shared.md" })).task;
		// Shared notes are shown as "Also linked from".
		expect(h.app.tasks.alsoLinkedFrom(a.id).map((l) => l.task.id)).toEqual([b.id]);
		await h.app.tasks.unlinkNote(a.id);
		expect(h.notes.files.has("Shared.md")).toBe(true);
		h.notes.files.delete("Shared.md");
		expect(h.app.tasks.noteExists("Shared.md")).toBe(false);
		await h.app.tasks.complete(b.id);
		expect(h.app.store.state.tasks.get(b.id)?.status).toBe("completed");
		expect(h.app.store.state.tasks.get(b.id)?.descriptionNote?.path).toBe("Shared.md");
	});

	it("suggests a relink only when exactly one note has the same basename", async () => {
		const h = await appHarness();
		const { task } = await h.app.tasks.create({ title: "A", notePath: "Old/Plan.md" });
		h.notes.files.set("New/Plan.md", "");
		expect(h.app.tasks.relinkSuggestion(task.id)).toBe("New/Plan.md");
		h.notes.files.set("Other/Plan.md", "");
		expect(h.app.tasks.relinkSuggestion(task.id)).toBeNull();
	});
});

describe("the notes of a repeating task's days", () => {
	// Europe/Berlin; 2026-10-05 is a Monday, and the task repeats every day from Oct 1 unless a test says otherwise.

	const NOW = "2026-10-05T10:00:00.000Z";

	/** A daily task from Oct 1, with these notes linked to its days. */
	async function gym(notes: Record<string, string> = {}): Promise<{ h: AppHarness; id: string }> {
		const h = await appHarness({ now: NOW });
		const { task } = await h.app.tasks.create({ title: "Gym", scheduled: day("2026-10-01"), repeat: { rule: rule() } });
		for (const [date, path] of Object.entries(notes)) await h.app.tasks.linkNote(task.id, path, date);
		return { h, id: task.id };
	}
	/** Ends the daily repeat today, whatever is done with today. */
	const endToday = (h: AppHarness, id: string) => h.app.recurrence.setRepeat(id, rule(), undefined, { kind: "date", date: "2026-10-05" });
	/** Every linked day of a task as "date path". */
	const days = (h: AppHarness, id: string): string[] =>
		(indexOccurrenceRecords(h.app.store.state.occurrenceOverrides).get(id) ?? []).map((o) => `${o.occurrenceDate} ${o.note?.path}`);
	const task = (h: AppHarness, id: string) => h.app.store.state.tasks.get(id)!;
	const shown = (h: AppHarness, id: string) => noteOf(task(h, id), h.app.queryContext())?.path ?? null;
	/** What the calendar shows of the task from Oct 1 to Oct 7, by date. */
	const calendar = (h: AppHarness, id: string): Record<string, string> => {
		const of = <R extends { taskId: string; occurrenceDate: string }>(m: ReadonlyMap<string, R>) => [...m.values()].filter((r) => r.taskId === id);
		const { occurrenceRecords, occurrenceOverrides } = h.app.store.state;
		return Object.fromEntries(projectOccurrences(task(h, id), of(occurrenceRecords), "2026-10-01", "2026-10-07", h.app.queryContext(), of(occurrenceOverrides)).map((o) => [o.date, o.kind]));
	};
	/** What the Calendar section draws of the task from Oct 1 to Oct 7 with this status in its view menu, by date; "task" is its own schedule. */
	const drawn = (h: AppHarness, id: string, status: StatusFilter = "open"): Record<string, string> => {
		const { state } = h.app.store;
		const ctx = h.app.queryContext();
		const { dated } = calendarTasks(state, ctx, emptyFilter(status), h.app.tasks.lists);
		const records = indexOccurrenceRecords(state.occurrenceRecords);
		const { allDay } = layoutWeek(dated, dateRange("2026-10-01", "2026-10-07"), { ...ctx, now: h.app.store.now(), records, overrides: indexOccurrenceRecords(state.occurrenceOverrides) });
		return Object.fromEntries([...allDay].map(([date, entries]) => [date, entries.filter((e) => e.task.id === id).map((e) => e.occurrence ?? "task").join()] as const).filter(([, kinds]) => kinds !== ""));
	};
	/** The collections a note command writes, to compare before and after an Undo. */
	const written = (h: AppHarness) => {
		const { tasks, occurrenceRecords, occurrenceOverrides, syncLinks } = h.app.store.state;
		return JSON.stringify([tasks, occurrenceRecords, occurrenceOverrides, syncLinks].map((m) => [...(m as ReadonlyMap<string, unknown>)].sort(([a], [b]) => (a < b ? -1 : 1))));
	};
	/** Runs `write`, checks its Undo puts everything back, and runs it again. */
	async function undoable(h: AppHarness, write: () => Promise<unknown>, label?: string): Promise<void> {
		const before = written(h);
		await write();
		expect(written(h)).not.toBe(before);
		if (label !== undefined) expect(h.app.store.undoLabel).toBe(label);
		await h.app.store.undo();
		expect(written(h)).toBe(before);
		await write();
	}

	describe("linking", () => {
		it("#221: links, changes and unlinks the note of one day, each undoable; the other days never change", async () => {
			const { h, id } = await gym({ "2026-10-04": "Sunday.md" });
			await undoable(h, () => h.app.tasks.linkNote(id, "Monday.md", "2026-10-05"), LINK_NOTE_LABEL);
			expect(days(h, id)).toEqual(["2026-10-04 Sunday.md", "2026-10-05 Monday.md"]);
			await undoable(h, () => h.app.tasks.linkNote(id, "Monday 2.md", "2026-10-05"), LINK_NOTE_LABEL);
			expect(days(h, id)).toEqual(["2026-10-04 Sunday.md", "2026-10-05 Monday 2.md"]);
			await undoable(h, () => h.app.tasks.unlinkNote(id, "2026-10-05"), UNLINK_NOTE_LABEL);
			expect(days(h, id)).toEqual(["2026-10-04 Sunday.md"]);
			expect(task(h, id).descriptionNote).toBeNull();
			expect([...h.notes.writes, ...h.notes.files.keys()]).toEqual([]);
		});

		it("#221: without a day the command is about the day the task shows; a new day starts without a note", async () => {
			const { h, id } = await gym();
			await h.app.tasks.linkNote(id, "Monday.md");
			expect(days(h, id)).toEqual(["2026-10-05 Monday.md"]);
			expect(h.app.tasks.noteDay(id)).toBe("2026-10-05");
			expect(shown(h, id)).toBe("Monday.md");
			h.clock.set("2026-10-06T10:00:00.000Z");
			expect(h.app.tasks.noteDay(id)).toBe("2026-10-06");
			expect(shown(h, id)).toBeNull();
			await h.app.tasks.unlinkNote(id);
			expect(days(h, id)).toEqual(["2026-10-05 Monday.md"]);
		});

		it("#221: linking a day is an edit of the task; unlinking a day without a note writes nothing", async () => {
			const { h, id } = await gym();
			h.clock.advance(60_000);
			await h.app.tasks.linkNote(id, "Monday.md", "2026-10-05");
			expect(task(h, id).modifiedAt).toBe(h.app.store.now());
			const { state, undoLabel } = h.app.store;
			await h.app.tasks.unlinkNote(id, "2026-10-04");
			expect(h.app.store.state).toBe(state);
			expect(h.app.store.undoLabel).toBe(undoLabel);
		});

		it("#221: a done, skipped, missed, current or coming day takes a note; another date and a plain task's day are refused", async () => {
			const { h, id } = await gym();
			await h.app.recurrence.complete(id, "2026-10-01");
			await h.app.recurrence.skip(id, "2026-10-02");
			for (const d of ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-05", "2026-10-20"]) await h.app.tasks.linkNote(id, `${d}.md`, d);
			expect(days(h, id)).toHaveLength(5);
			for (const d of ["2026-09-30", "2026-02-30", "soon"]) await expectDomainError(h.app.tasks.linkNote(id, "x.md", d), "InvalidValue", "This task is not due on that date.");
			const plain = (await h.app.tasks.create({ title: "Plain" })).task;
			await expectDomainError(h.app.tasks.linkNote(plain.id, "x.md", "2026-10-05"), "InvalidValue", "This task does not repeat.");
			expect(days(h, id)).toHaveLength(5);
		});

		it("#221: no note is ever created for a day", async () => {
			const { h, id } = await gym();
			await expectDomainError(h.app.tasks.createDescriptionNote(id), "InvalidValue");
			expect(h.notes.files.size).toBe(0);
			expect(days(h, id)).toEqual([]);
		});

		it("#221: a relink is suggested for the note of the day asked for", async () => {
			const { h, id } = await gym({ "2026-10-04": "Old/Sunday.md", "2026-10-05": "Old/Monday.md" });
			h.notes.files.set("New/Sunday.md", "");
			expect(h.app.tasks.relinkSuggestion(id, "2026-10-04")).toBe("New/Sunday.md");
			expect(h.app.tasks.relinkSuggestion(id)).toBeNull();
		});

		it("#221: Also linked from names each other task once, a repeating one with its newest day", async () => {
			const { h, id } = await gym({ "2026-10-03": "Log.md", "2026-10-05": "Log.md" });
			const plain = (await h.app.tasks.create({ title: "Plain", notePath: "Log.md" })).task;
			const links = (of: string, on?: string) => h.app.tasks.alsoLinkedFrom(of, on).map((l) => [l.task.id, l.day]);
			expect(links(plain.id)).toEqual([[id, "2026-10-05"]]);
			expect(links(id)).toEqual([[plain.id, null]]);
			expect(links(id, "2026-10-04")).toEqual([]);
		});
	});

	describe("reading", () => {
		it("#221: what a day of the task is; null for a day it does not have", async () => {
			const { h, id } = await gym({ "2026-10-20": "Later.md" });
			await h.app.recurrence.complete(id, "2026-10-02");
			await endToday(h, id);
			const kind = (date: string) => h.app.tasks.dayKind(id, date);
			expect(["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-20", "2026-09-30", "nonsense"].map(kind)).toEqual(["missed", "done", "current", null, "noted", null, null]);
			expect(h.app.tasks.dayKind("nope", "2026-10-01")).toBeNull();
		});

		it("#221: search, the note filter and the linked notes read the current day; a Completed row its own day", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			await h.app.recurrence.complete(id, "2026-10-03");
			await h.app.recurrence.complete(id, "2026-10-04");
			const ctx = h.app.queryContext();
			const { state } = h.app.store;
			expect([...linkedNotes(state.tasks, ctx)]).toEqual([["Monday.md", [id]]]);
			const rows = (hasNote: "yes" | "no") => {
				const list = buildList(state, { kind: "inbox" }, ctx, { ...emptyFilter(), status: "all", hasNote }, "", undefined, { completed: true });
				return [...list.groups.flatMap((g) => g.entries), ...list.completed].map((e) => e.occurrence?.date ?? "open");
			};
			expect(rows("yes")).toEqual(["open", "2026-10-03"]);
			expect(rows("no")).toEqual(["2026-10-04"]);
			// The same context, once Monday is done and Tuesday, without a note, is current.
			await h.app.recurrence.complete(id);
			expect(noteOf(task(h, id), ctx)).toBeNull();
			expect(noteOf(task(h, id), ctx, "2026-10-05")?.path).toBe("Monday.md");
		});
	});

	describe("the days of the repeat", () => {
		it("#221: completing, skipping, missing and reopening a day leave its note where it is", async () => {
			const { h, id } = await gym({ "2026-10-04": "Sunday.md", "2026-10-05": "Monday.md" });
			const all = days(h, id);
			await undoable(h, () => h.app.recurrence.complete(id));
			expect(days(h, id)).toEqual(all);
			await undoable(h, () => h.app.recurrence.reopen(id, "2026-10-05"));
			expect(shown(h, id)).toBe("Monday.md");
			await undoable(h, () => h.app.recurrence.skip(id));
			expect(calendar(h, id)["2026-10-05"]).toBe("skipped");
			expect(days(h, id)).toEqual(all);
		});

		it("#221: a missed day with a note can be completed from its date, and keeps the note", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md" });
			expect(calendar(h, id)["2026-10-03"]).toBe("missed");
			await undoable(h, () => h.app.recurrence.complete(id, "2026-10-03"));
			expect(calendar(h, id)).toMatchObject({ "2026-10-03": "done", "2026-10-05": "current" });
			expect(days(h, id)).toEqual(["2026-10-03 Saturday.md"]);
		});

		it("#221: the repeat changes and today is no longer one of its dates: today's note stays and the day shows on its date with it", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			await undoable(h, () => h.app.recurrence.setRepeat(id, rule({ freq: "weekly", weekdays: ["WE"] })));
			expect(days(h, id)).toEqual(["2026-10-03 Saturday.md", "2026-10-05 Monday.md"]);
			expect(calendar(h, id)).toEqual({ "2026-10-01": "missed", "2026-10-02": "missed", "2026-10-03": "missed", "2026-10-04": "current", "2026-10-05": "noted", "2026-10-07": "future" });
			for (const write of [h.app.recurrence.complete(id, "2026-10-05"), h.app.recurrence.skip(id, "2026-10-05")]) await expectDomainError(write, "InvalidValue", "This task is not due on that date.");
			// The day still takes another note.
			await h.app.tasks.linkNote(id, "Monday 2.md", "2026-10-05");
			expect(days(h, id)).toContain("2026-10-05 Monday 2.md");
		});

		it("#221: the repeat is stopped: a missed day with a note stays visible on its date with it", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			await h.app.recurrence.complete(id, "2026-10-01");
			await undoable(h, () => h.app.recurrence.stop(id));
			expect(calendar(h, id)).toEqual({ "2026-10-01": "done", "2026-10-03": "noted", "2026-10-05": "noted" });
			expect(days(h, id)).toEqual(["2026-10-03 Saturday.md", "2026-10-05 Monday.md"]);
			expect(shown(h, id)).toBe("Monday.md");
			await expectDomainError(h.app.recurrence.complete(id, "2026-10-03"), "InvalidValue", "This repeat has ended.");
			await undoable(h, () => h.app.tasks.reopen(id));
			expect(calendar(h, id)).toMatchObject({ "2026-10-03": "missed", "2026-10-05": "current" });
		});

		it("#221: the days of a stopped repeat show in the calendar only with completed tasks shown, one kept for its note like the done ones", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md" });
			await h.app.recurrence.complete(id, "2026-10-01");
			expect(drawn(h, id)).toMatchObject({ "2026-10-01": "done", "2026-10-03": "missed" });
			await h.app.recurrence.stop(id);
			expect(drawn(h, id, "open")).toEqual({});
			expect(drawn(h, id, "all")).toEqual({ "2026-10-01": "done", "2026-10-03": "noted" });
			expect(drawn(h, id, "completed")).toEqual({ "2026-10-01": "done", "2026-10-03": "noted" });
		});

		it("#221: moving the repeat to another date moves no note", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			await undoable(h, () => h.app.tasks.update(id, { scheduled: day("2026-10-07") }));
			expect(calendar(h, id)).toEqual({ "2026-10-03": "noted", "2026-10-05": "noted", "2026-10-07": "current" });
			expect(shown(h, id)).toBeNull();
		});

		it("#221: a day kept for its note uses none of the times of a count end", async () => {
			const h = await appHarness({ now: NOW });
			const { task: t } = await h.app.tasks.create({ title: "Gym", scheduled: day("2026-10-05"), repeat: { rule: rule(), end: { kind: "count", count: 2 } } });
			await h.app.tasks.linkNote(t.id, "Monday.md", "2026-10-05");
			await h.app.tasks.update(t.id, { scheduled: day("2026-10-06") });
			expect(calendar(h, t.id)).toEqual({ "2026-10-05": "noted", "2026-10-06": "current", "2026-10-07": "future" });
		});
	});

	describe("the task itself", () => {
		it.each<[string, (h: AppHarness) => Promise<string>]>([
			["made to repeat", async (h) => {
				const { task: t } = await h.app.tasks.create({ title: "Gym", scheduled: day("2026-10-01"), notePath: "Gym.md" });
				await h.app.recurrence.setRepeat(t.id, rule());
				return t.id;
			}],
			["created repeating", async (h) => (await h.app.tasks.create({ title: "Gym", scheduled: day("2026-10-01"), notePath: "Gym.md", repeat: { rule: rule() } })).task.id],
		])("#221: an overdue task %s gives its note to the day it then shows, not to a day already missed", async (_name, make) => {
			const h = await appHarness({ now: NOW });
			const id = await make(h);
			expect(days(h, id)).toEqual(["2026-10-05 Gym.md"]);
			expect(shown(h, id)).toBe("Gym.md");
		});

		it("#221: a task made to repeat gives its note to its first day", async () => {
			const h = await appHarness({ now: NOW });
			const { task: t } = await h.app.tasks.create({ title: "Gym", scheduled: day("2026-10-07"), notePath: "Gym.md" });
			const { linkedAt } = t.descriptionNote!;
			h.clock.advance(60_000);
			await undoable(h, () => h.app.recurrence.setRepeat(t.id, rule()));
			expect(days(h, t.id)).toEqual(["2026-10-07 Gym.md"]);
			expect(h.app.store.state.occurrenceOverrides.get(`${t.id}:2026-10-07`)?.note?.linkedAt).toBe(linkedAt);
			expect(task(h, t.id).descriptionNote).toBeNull();
		});

		it("#221: a task created repeating with a note links it to its first day", async () => {
			const h = await appHarness({ now: NOW });
			const { task: t } = await h.app.tasks.create({ title: "Gym", notePath: "Gym.md", repeat: { rule: rule({ freq: "weekly", weekdays: ["WE"] }) } });
			expect(t.descriptionNote).toBeNull();
			expect(days(h, t.id)).toEqual(["2026-10-07 Gym.md"]);
		});

		it.each<[string, (h: AppHarness, id: string) => Promise<unknown>, string | null]>([
			["Never", (h, id) => h.app.recurrence.setRepeat(id, null), "2026-10-05"],
			["clearing its date", (h, id) => h.app.tasks.update(id, { scheduled: null }), null],
		])("#221: %s gives the current day's note back to the task; the other days keep theirs", async (_name, write, date) => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			await undoable(h, () => write(h, id));
			expect(task(h, id)).toMatchObject({ recurrence: null, scheduled: date === null ? null : day(date), descriptionNote: { path: "Monday.md" } });
			expect(days(h, id)).toEqual(["2026-10-03 Saturday.md"]);
			// Repeating again finds the other days' notes on their dates.
			await h.app.recurrence.setRepeat(id, rule(), "2026-10-05");
			expect(days(h, id)).toEqual(["2026-10-03 Saturday.md", "2026-10-05 Monday.md"]);
		});

		it("#221: Never on a day without a note leaves the task without one, and the other days' notes where they are", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md" });
			await undoable(h, () => h.app.recurrence.setRepeat(id, null));
			expect(task(h, id).descriptionNote).toBeNull();
			expect(days(h, id)).toEqual(["2026-10-03 Saturday.md"]);
		});

		it.each<[string, (h: AppHarness, id: string) => Promise<unknown>, string[]]>([
			["stopped on an open day, which hands its note over", (h, id) => h.app.recurrence.stop(id), []],
			["stopped once its day was done, which keeps its note", (h, id) => h.app.recurrence.complete(id).then(() => h.app.recurrence.stop(id)), ["2026-10-05 Monday.md"]],
			["done on its last day, which keeps its note", (h, id) => endToday(h, id).then(() => h.app.recurrence.complete(id)), ["2026-10-05 Monday.md"]],
			["skipped on its last day, which keeps its note", (h, id) => endToday(h, id).then(() => h.app.recurrence.skip(id)), ["2026-10-05 Monday.md"]],
		])("#221: Never leaves the task the note it shows, on a repeat %s", async (_name, end, kept) => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			await end(h, id);
			expect(task(h, id).status).toBe("completed");
			expect(shown(h, id)).toBe("Monday.md");
			await undoable(h, () => h.app.recurrence.setRepeat(id, null));
			expect(shown(h, id)).toBe("Monday.md");
			expect(days(h, id)).toEqual(["2026-10-03 Saturday.md", ...kept]);
			// Repeating again gives the task's link to the day it then shows; the kept day still has its own.
			await undoable(h, () => h.app.recurrence.setRepeat(id, rule()));
			expect(shown(h, id)).toBe("Monday.md");
			expect(days(h, id)).toEqual(expect.arrayContaining(["2026-10-03 Saturday.md", ...kept]));
		});

		it("#221: repeating again on a day that already links the same note is not refused and keeps the link", async () => {
			const { h, id } = await gym({ "2026-10-05": "Monday.md", "2026-10-06": "Monday.md" });
			await h.app.recurrence.complete(id);
			await h.app.recurrence.stop(id);
			await h.app.recurrence.setRepeat(id, null);
			// Oct 5 is done, so the repeat goes on with Oct 6.
			await undoable(h, () => h.app.recurrence.setRepeat(id, rule()));
			expect(h.app.tasks.noteDay(id)).toBe("2026-10-06");
			expect(days(h, id)).toEqual(["2026-10-05 Monday.md", "2026-10-06 Monday.md"]);
			expect(task(h, id).descriptionNote).toBeNull();
		});

		it("#221: repeating again from a day that kept another note is refused, and drops neither", async () => {
			const { h, id } = await gym({ "2026-10-05": "Monday.md", "2026-10-06": "Tuesday.md" });
			await h.app.recurrence.setRepeat(id, null);
			await h.app.tasks.update(id, { scheduled: day("2026-10-06") });
			const message = await expectDomainError(h.app.recurrence.setRepeat(id, rule()), "InvalidValue");
			expect(message).toContain("October 6 already has its own note");
			expect(task(h, id).descriptionNote?.path).toBe("Monday.md");
			expect(days(h, id)).toEqual(["2026-10-06 Tuesday.md"]);
			await h.app.tasks.unlinkNote(id);
			await h.app.recurrence.setRepeat(id, rule());
			expect(shown(h, id)).toBe("Tuesday.md");
		});

		it("#221: a copy takes the current day's note to its first day, and no other", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md", "2026-10-06": "Tuesday.md" });
			await h.app.tasks.duplicate(id);
			const copy = [...h.app.store.state.tasks.values()].find((t) => t.id !== id)!;
			expect(copy.descriptionNote).toBeNull();
			expect(days(h, copy.id)).toEqual(["2026-10-05 Monday.md"]);
			expect(days(h, id)).toHaveLength(3);
			await h.app.store.undo();
			expect(h.app.store.state.occurrenceOverrides.size).toBe(3);
		});

		it("#221: the Trash keeps the notes of the days until the task is deleted for good", async () => {
			const { h, id } = await gym({ "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			const other = (await h.app.tasks.create({ title: "Other", scheduled: day("2026-10-05"), repeat: { rule: rule() }, notePath: "Other.md" })).task;
			const { batchId } = await h.app.tasks.delete(id);
			expect(days(h, id)).toHaveLength(2);
			await h.app.tasks.restore(batchId);
			expect(shown(h, id)).toBe("Monday.md");
			await h.app.tasks.purge((await h.app.tasks.delete(id)).batchId);
			expect(days(h, id)).toEqual([]);
			expect(days(h, other.id)).toEqual(["2026-10-05 Other.md"]);
		});
	});

	describe("a moved date", () => {
		const own = (h: AppHarness, id: string, date: string) => h.app.store.state.occurrenceOverrides.get(`${id}:${date}`);
		const to = day("2026-10-09");

		it("#13: linking, changing and unlinking its note keeps the day it was moved to, each undoable", async () => {
			const { h, id } = await gym();
			await storeOverride(h, movedDate("2026-10-05", to, id));
			expect(shown(h, id)).toBeNull();
			await undoable(h, () => h.app.tasks.linkNote(id, "Monday.md"), LINK_NOTE_LABEL);
			expect(own(h, id, "2026-10-05")).toMatchObject({ note: { path: "Monday.md" }, movedTo: to });
			await undoable(h, () => h.app.tasks.linkNote(id, "Monday 2.md", "2026-10-05"), LINK_NOTE_LABEL);
			await undoable(h, () => h.app.tasks.unlinkNote(id), UNLINK_NOTE_LABEL);
			expect(own(h, id, "2026-10-05")).toMatchObject({ note: null, movedTo: to });
			// There is no note left to unlink: nothing is written.
			const { state } = h.app.store;
			await h.app.tasks.unlinkNote(id);
			expect(h.app.store.state).toBe(state);
		});

		it.each(["the note first", "the move first"])("#13: a note goes along with its date; %s cleared, then the other, the day's record is gone", async (first) => {
			const { h, id } = await gym({ "2026-10-05": "Monday.md" });
			const move = (scheduled: DateSpec) => h.app.tasks.update(id, { scheduled, occurrence: { date: "2026-10-05", scope: "only" } });
			const later: DateSpec = { kind: "datetime", local: "2026-10-05T18:00", tz: "Europe/Berlin" };
			await undoable(h, () => move(later));
			expect(shown(h, id)).toBe("Monday.md");
			expect(own(h, id, "2026-10-05")).toMatchObject({ note: { path: "Monday.md" }, movedTo: later });
			const clear = [() => h.app.tasks.unlinkNote(id), () => move(day("2026-10-05"))];
			if (first === "the move first") clear.reverse();
			await undoable(h, clear[0]!);
			expect(own(h, id, "2026-10-05")).toBeDefined();
			await undoable(h, clear[1]!);
			expect(own(h, id, "2026-10-05")).toBeUndefined();
		});

		it("#13: a note rename and Also linked from pass over a moved date without a note", async () => {
			const { h, id } = await gym({ "2026-10-03": "Log.md" });
			await storeOverride(h, movedDate("2026-10-05", to, id));
			const plain = (await h.app.tasks.create({ title: "Plain", notePath: "Log.md" })).task;
			expect(h.app.tasks.alsoLinkedFrom(plain.id).map((l) => [l.task.id, l.day])).toEqual([[id, "2026-10-03"]]);
			const before = own(h, id, "2026-10-05");
			await expect(h.app.noteRenames.rewriteNotePaths("Log.md", "Logs/Log.md", false)).resolves.toBe(2);
			expect(own(h, id, "2026-10-05")).toBe(before);
			expect(own(h, id, "2026-10-03")?.note?.path).toBe("Logs/Log.md");
		});

		it("#13: Never leaves the task on the day its date was moved to, with that date's note", async () => {
			const { h, id } = await gym({ "2026-10-05": "Monday.md" });
			await storeOverride(h, { ...own(h, id, "2026-10-05")!, movedTo: to });
			await undoable(h, () => h.app.recurrence.setRepeat(id, null));
			expect(task(h, id)).toMatchObject({ recurrence: null, scheduled: to, descriptionNote: { path: "Monday.md" } });
			expect(own(h, id, "2026-10-05")).toBeUndefined();
			expect(drawn(h, id)).toEqual({});
		});

		it("#13: a task made to repeat links its note to its first day, moved or not", async () => {
			const h = await appHarness({ now: NOW });
			const { task: t } = await h.app.tasks.create({ title: "Gym", scheduled: day("2026-10-07"), notePath: "Gym.md" });
			await storeOverride(h, movedDate("2026-10-07", to, t.id));
			await undoable(h, () => h.app.recurrence.setRepeat(t.id, rule({ freq: "weekly" })));
			expect(own(h, t.id, "2026-10-07")).toMatchObject({ note: { path: "Gym.md" }, movedTo: to });
		});

		it("#13: a copy follows the rule without the move; deleting the task for good removes its moved dates", async () => {
			const { h, id } = await gym();
			await storeOverride(h, movedDate("2026-10-05", to, id));
			await h.app.tasks.duplicate(id);
			const copy = [...h.app.store.state.tasks.values()].find((t) => t.id !== id)!;
			expect(h.app.effectiveSchedule(copy)).toEqual(day("2026-10-05"));
			expect(days(h, copy.id)).toEqual([]);
			await h.app.tasks.purge((await h.app.tasks.delete(id)).batchId);
			expect(h.app.store.state.occurrenceOverrides.size).toBe(0);
		});
	});

	describe("after Never", () => {
		/** Done on Oct 1 and 3, skipped on Oct 4, missed on Oct 2, and set to Never on Oct 5; Oct 2, 3 and 5 have a note. */
		async function never() {
			const { h, id } = await gym({ "2026-10-02": "Friday.md", "2026-10-03": "Saturday.md", "2026-10-05": "Monday.md" });
			await h.app.recurrence.complete(id, "2026-10-01");
			await h.app.recurrence.complete(id, "2026-10-03");
			await h.app.recurrence.skip(id, "2026-10-04");
			await h.app.recurrence.setRepeat(id, null);
			return { h, id };
		}
		const KEPT = { "2026-10-01": "done", "2026-10-02": "noted", "2026-10-03": "done" };

		it("#221: the done days and the days with a note stay in the calendar, whatever date the task has", async () => {
			const { h, id } = await never();
			expect(drawn(h, id)).toEqual({ ...KEPT, "2026-10-05": "task" });
			// Moved to a kept day, the task shows beside it.
			await h.app.tasks.update(id, { scheduled: day("2026-10-03") });
			expect(drawn(h, id)).toEqual({ ...KEPT, "2026-10-03": "task,done" });
			await h.app.tasks.update(id, { scheduled: null });
			expect(drawn(h, id)).toEqual(KEPT);
			expect(drawn(h, id, "completed")).toEqual({});
			const { state } = h.app.store;
			for (const index of [h.app.tasks.lists, undefined]) {
				const cal = calendarTasks(state, h.app.queryContext(), emptyFilter("open"), index);
				expect(cal.unscheduledCount).toBe(1);
				expect(cal.dated.map((t) => t.id)).toEqual([id]);
			}
			await h.app.tasks.update(id, { deadline: day("2026-10-20") });
			expect(drawn(h, id)).toEqual(KEPT);
			// The view menu still decides: the task is completed now, and in the Inbox.
			await h.app.tasks.complete(id);
			expect(drawn(h, id)).toEqual({});
			expect(drawn(h, id, "all")).toEqual(KEPT);
		});

		it("#221: a task without a date that never repeated is no calendar task", async () => {
			const { h } = await never();
			const plain = (await h.app.tasks.create({ title: "Plain", notePath: "Plain.md" })).task;
			expect(calendarTasks(h.app.store.state, h.app.queryContext(), emptyFilter("open"), h.app.tasks.lists).dated.map((t) => t.id)).not.toContain(plain.id);
		});

		it.each(["completed", "inbox"] as const)("#221: the done days stay rows of the %s view, with their notes", async (kind) => {
			const { h, id } = await never();
			const ctx = h.app.queryContext();
			const list = buildList(h.app.store.state, { kind }, ctx, emptyFilter("all"), "", undefined, { completed: true });
			const rows = [...list.groups.flatMap((g) => g.entries), ...list.completed].filter((e) => e.occurrence !== null);
			expect(rows.map((e) => [e.task.id, e.occurrence!.date, noteOf(e.task, ctx, e.occurrence!.date)?.path ?? null]).sort()).toEqual([[id, "2026-10-01", null], [id, "2026-10-03", "Saturday.md"]]);
		});

		it("#221: a kept day's note is linked, changed and unlinked on its own; the task keeps its note", async () => {
			const { h, id } = await never();
			await undoable(h, () => h.app.tasks.linkNote(id, "Thursday.md", "2026-10-01"), LINK_NOTE_LABEL);
			await undoable(h, () => h.app.tasks.linkNote(id, "Friday 2.md", "2026-10-02"), LINK_NOTE_LABEL);
			await undoable(h, () => h.app.tasks.unlinkNote(id, "2026-10-03"), UNLINK_NOTE_LABEL);
			expect(days(h, id)).toEqual(["2026-10-01 Thursday.md", "2026-10-02 Friday 2.md"]);
			expect(shown(h, id)).toBe("Monday.md");
			expect(noteOf(task(h, id), h.app.queryContext(), "2026-10-02")?.path).toBe("Friday 2.md");
			// Unlinked again, Oct 3 is a done day without a note: nothing to write.
			const { state } = h.app.store;
			await h.app.tasks.unlinkNote(id, "2026-10-03");
			expect(h.app.store.state).toBe(state);
			await h.app.tasks.unlinkNote(id);
			expect(shown(h, id)).toBeNull();
			expect(days(h, id)).toHaveLength(2);
		});

		it("#221: a day with neither a record nor a note takes none", async () => {
			const { h, id } = await never();
			await h.app.tasks.unlinkNote(id, "2026-10-02");
			for (const d of ["2026-10-02", "2026-10-05", "2026-10-06", "soon"]) await expectDomainError(h.app.tasks.linkNote(id, "x.md", d), "InvalidValue", "This task does not repeat.");
		});

		it("#221: a kept day's note is found by Also linked from and gets a relink suggestion", async () => {
			const { h, id } = await never();
			const other = (await h.app.tasks.create({ title: "Other", notePath: "Friday.md" })).task;
			const links = (of: string, on?: string) => h.app.tasks.alsoLinkedFrom(of, on).map((l) => [l.task.id, l.day]);
			expect(links(other.id)).toEqual([[id, "2026-10-02"]]);
			expect(links(id, "2026-10-02")).toEqual([[other.id, null]]);
			// Named once, by its own note first.
			await h.app.tasks.linkNote(id, "Friday.md");
			expect(links(other.id)).toEqual([[id, null]]);
			h.notes.files.set("Archive/Saturday.md", "");
			expect(h.app.tasks.relinkSuggestion(id, "2026-10-03")).toBe("Archive/Saturday.md");
		});

		it("#221: a done day is history: reopening it is refused and writes nothing", async () => {
			const { h, id } = await never();
			const { state } = h.app.store;
			await expectDomainError(h.app.recurrence.reopen(id, "2026-10-03"), "InvalidValue", "This task no longer repeats, so its done days cannot be reopened.");
			expect(h.app.store.state).toBe(state);
		});
	});

	it("#221: a renamed note or folder is followed on every day that links it, in the Trash too, and is no edit or undo step", async () => {
		const { h, id } = await gym({ "2026-10-03": "Notes/Log.md", "2026-10-05": "Notes/Log.md", "2026-10-06": "Other.md" });
		const trashed = (await h.app.tasks.create({ title: "Old", notePath: "Notes/Log.md", scheduled: day("2026-10-05"), repeat: { rule: rule() } })).task;
		await h.app.tasks.delete(trashed.id);
		const { undoLabel } = h.app.store;
		const modified = () => [...h.app.store.state.occurrenceOverrides.values()].map((o) => o.modifiedAt);
		const before = modified();
		h.clock.advance(60_000);
		expect(await h.app.noteRenames.rewriteNotePaths("Notes/Log.md", "Notes/Diary.md", false)).toBe(3);
		expect(await h.app.noteRenames.rewriteNotePaths("Notes", "Archive", true)).toBe(3);
		expect(days(h, id)).toEqual(["2026-10-03 Archive/Diary.md", "2026-10-05 Archive/Diary.md", "2026-10-06 Other.md"]);
		expect(days(h, trashed.id)).toEqual(["2026-10-05 Archive/Diary.md"]);
		expect(modified()).toEqual(before);
		expect(h.app.store.undoLabel).toBe(undoLabel);
	});

	it("#221: two devices that each link another day keep both when their backups are merged", async () => {
		const { h, id } = await gym({ "2026-10-03": "Saturday.md" });
		await h.saveNow();
		const there = await appHarness({ initial: h.dbText(), now: NOW });
		there.clock.advance(60_000);
		await there.app.tasks.linkNote(id, "Tuesday.md", "2026-10-06");
		await there.app.tasks.linkNote(id, "Saturday 2.md", "2026-10-03");
		await h.app.tasks.linkNote(id, "Monday.md", "2026-10-05");
		const r = h.app.data.previewImport(there.app.data.exportJson());
		if (!r.ok) throw new Error(r.message);
		await h.app.data.importMerge(r.preview);
		expect(days(h, id)).toEqual(["2026-10-03 Saturday 2.md", "2026-10-05 Monday.md", "2026-10-06 Tuesday.md"]);
	});

	it.each<[string, (backup: string) => string, string]>([
		["on the day that was current when it was written, seen from the display zone", (b) => b, "2026-10-06"],
		["also when another tool rewrote the file", (b) => JSON.stringify(JSON.parse(b), null, 2), "2026-10-06"],
		["on the current day when its time is unreadable", (b) => b.replace(/"writtenAt":"[^"]*"/u, '"writtenAt":"soon"'), "2026-10-20"],
	])("#221: a backup from before the days had notes is imported with the note %s", async (_name, as, date) => {
		// 22:30 UTC on Oct 5 is already Oct 6 in Berlin.
		const { h, id } = await gym();
		h.clock.set("2026-10-05T22:30:00.000Z");
		await h.app.tasks.create({ title: "Written now" });
		await h.saveNow();
		const backup = asSchema6(h.dbText()).replace('"title":"Gym"', '"title":"Gym","descriptionNote":{"path":"Gym.md","linkedAt":"2026-10-02T08:00:00.000Z"}');
		h.clock.set("2026-10-20T10:00:00.000Z");
		const r = h.app.data.previewImport(as(backup));
		if (!r.ok) throw new Error(r.message);
		await h.app.data.importReplace(r.preview);
		expect(days(h, id)).toEqual([`${date} Gym.md`]);
	});

	it("#221: the preview of a backup with two notes on one day says which link stays and which goes", async () => {
		const { h } = await gym({ "2026-10-05": "Day.md" });
		await h.saveNow();
		const clean = h.app.data.previewImport(h.dbText());
		if (!clean.ok) throw new Error(clean.message);
		expect(clean.preview.issues).toEqual([]);
		const r = h.app.data.previewImport(h.dbText().replace('"title":"Gym"', '"title":"Gym","descriptionNote":{"path":"Gym.md","linkedAt":"2020-01-01T08:00:00.000Z"}'));
		if (!r.ok) throw new Error(r.message);
		expect(r.preview.issues).toEqual(['The repeating task "Gym" had two notes on October 5: "Day.md" stays linked, the link to "Gym.md" was removed.']);
	});
});
