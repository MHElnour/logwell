import { describe, expect, it } from "vitest";
import { BackupStore, type SnapshotKind } from "../../src/persistence/backups";
import { MemoryFileGateway } from "./memoryGateway";
import { createEmptyDb, CURRENT_SCHEMA_VERSION } from "../../src/persistence/schema";
import { serializeDb } from "../../src/persistence/serializer";
import { FakeClock } from "../helpers";

// Listing backups must not read every backup file in full.

class CountingGateway extends MemoryFileGateway {
	reads: string[] = [];

	override async read(path: string): Promise<string | null> {
		this.reads.push(path);
		return super.read(path);
	}
}

function dbText(revision: string, writtenAt: string): string {
	return serializeDb(createEmptyDb({ dbId: "db-1", revision, deviceId: "d-1", now: writtenAt }));
}

function setup() {
	const fs = new CountingGateway();
	const clock = new FakeClock();
	return { fs, clock, backups: new BackupStore(fs, "root", clock, "d-test") };
}

describe("BackupStore listing", () => {
	it("lists snapshots and conflicts from their names, without reading the files", async () => {
		const { fs, clock, backups } = setup();
		await backups.writeSnapshot("hourly", dbText("r-older", "2026-10-01T08:00:00.000Z"));
		clock.advance(1000);
		await backups.writeSnapshot("pre-repair", dbText("r-newer", "2026-10-01T09:30:00.123Z"));
		await backups.writeSnapshot("daily", dbText("r-newer", "2026-10-01T09:30:00.123Z"));
		await backups.writeConflict(dbText("r-mine", "2026-10-01T09:45:00.000Z"), "r-mine");
		clock.advance(1000);
		await backups.writeConflict("<<<<<<< HEAD\nnot a database\n", "damaged");
		fs.reads = [];

		const snapshots = await backups.listSnapshots();
		const conflicts = await backups.listConflicts();
		expect(fs.reads).toEqual([]);

		expect(snapshots.map((s) => [s.kind, s.revision, s.writtenAt])).toEqual([
			// Newest first by file stamp. Same stamp: the "before" state ranks older.
			["daily", "r-newer", "2026-10-01T09:30:00.123Z"],
			["pre-repair", "r-newer", "2026-10-01T09:30:00.123Z"],
			["hourly", "r-older", "2026-10-01T08:00:00.000Z"],
		]);
		expect(snapshots.find((s) => s.kind === "daily")?.stamp).toBe("20261001T100001000Z");
		expect(snapshots.find((s) => s.kind === "hourly")?.stamp).toBe("20261001T100000000Z");
		expect(conflicts.map((c) => [c.revision, c.writtenAt, c.stamp])).toEqual([
			["", "", "20261001T100002000Z"],
			["r-mine", "2026-10-01T09:45:00.000Z", "20261001T100001000Z"],
		]);
	});

	it("still lists files with older names by reading their header", async () => {
		const { fs, backups } = setup();
		fs.files.set("root/snapshots/hourly-20261001T080000000Z.cpbase", dbText("r-legacy", "2026-10-01T08:00:00.000Z"));
		fs.files.set("root/conflicts/20261001T080000000Z-r-legacy.cpbase", dbText("r-legacy", "2026-10-01T08:00:00.000Z"));
		const [snap] = await backups.listSnapshots();
		const [conflict] = await backups.listConflicts();
		expect(snap).toMatchObject({ kind: "hourly", revision: "r-legacy", writtenAt: "2026-10-01T08:00:00.000Z", stamp: "20261001T080000000Z" });
		expect(conflict).toMatchObject({ revision: "r-legacy", writtenAt: "2026-10-01T08:00:00.000Z", stamp: "20261001T080000000Z" });
	});

	it("finds today's daily snapshot, and pruning keeps it apart from the other kinds", async () => {
		const { clock, backups } = setup();
		expect(await backups.hasDailySnapshot(clock.now())).toBe(false);
		await backups.writeSnapshot("daily", dbText("r-1", "2026-10-01T08:00:00.000Z"));
		expect(await backups.hasDailySnapshot(clock.now())).toBe(true);
		for (let i = 0; i < 12; i++) {
			clock.advance(60_000);
			await backups.writeSnapshot("hourly", dbText(`r-h${i}`, clock.now().toISOString()));
		}
		await backups.prune();
		const kinds = (await backups.listSnapshots()).map((s) => s.kind);
		expect(kinds.filter((k) => k === "hourly")).toHaveLength(10);
		expect(kinds.filter((k) => k === "daily")).toHaveLength(1);
	});

	it("still understands day-only daily names", async () => {
		const { fs, clock, backups } = setup();
		fs.files.set("root/snapshots/daily-2026-10-01.cpbase", dbText("r-today", "2026-10-01T08:00:00.000Z"));
		fs.files.set("root/snapshots/daily-2026-09-01.cpbase", dbText("r-old", "2026-09-01T08:00:00.000Z"));
		fs.files.set("root/snapshots/hourly-20260930T230000000Z.cpbase", dbText("r-yesterday", "2026-09-30T23:00:00.000Z"));
		expect(await backups.hasDailySnapshot(clock.now())).toBe(true);
		// A day-only stamp sorts as the start of its day.
		expect((await backups.listSnapshots()).map((s) => s.revision)).toEqual(["r-today", "r-yesterday", "r-old"]);
		// Pruning ranks them the same way: seven newer days push out the oldest one.
		for (let d = 25; d < 31; d++) fs.files.set(`root/snapshots/daily-2026-09-${d}.cpbase`, dbText(`r-${d}`, `2026-09-${d}T08:00:00.000Z`));
		await backups.prune();
		expect(fs.files.has("root/snapshots/daily-2026-09-01.cpbase")).toBe(false);
		expect(fs.files.has("root/snapshots/daily-2026-10-01.cpbase")).toBe(true);
		expect((await fs.list(backups.snapshotDir)).filter((p) => p.includes("/daily-"))).toHaveLength(7);
	});
});

describe("#250: snapshot limits", () => {
	it("#250: keeps the newest 10 snapshots across every kind but daily", async () => {
		const { clock, backups } = setup();
		const kinds: SnapshotKind[] = ["pre-import", "hourly", "reload", "pre-restore", "pre-repair", "pre-migration", "pre-sync"];
		for (let i = 0; i < 14; i++) {
			clock.advance(1000);
			await backups.writeSnapshot(kinds[i % kinds.length]!, dbText(`r-${i}`, clock.now().toISOString()));
		}
		await backups.prune();
		expect((await backups.listSnapshots()).map((s) => s.revision)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4].map((i) => `r-${i}`));
	});

	it("#250: keeps the newest 7 daily snapshots by count, also after a long break and with day-only names", async () => {
		const { fs, clock, backups } = setup();
		for (let d = 1; d <= 5; d++) fs.files.set(`root/snapshots/daily-2026-09-0${d}.cpbase`, dbText(`r-old${d}`, `2026-09-0${d}T08:00:00.000Z`));
		for (let d = 0; d < 4; d++) {
			await backups.writeSnapshot("daily", dbText(`r-new${d}`, clock.now().toISOString()));
			clock.advance(24 * 3600 * 1000);
		}
		clock.set("2027-03-01T10:00:00.000Z");
		await backups.prune();
		expect((await backups.listSnapshots()).map((s) => s.revision)).toEqual(["r-new3", "r-new2", "r-new1", "r-new0", "r-old5", "r-old4", "r-old3"]);
	});

	it("#250: a copy made just before the clock went back a little stays when the pool is full", async () => {
		const { clock, backups } = setup();
		for (let i = 0; i < 12; i++) {
			await backups.writeSnapshot("hourly", dbText(`r-${i}`, clock.now().toISOString()));
			clock.advance(1000);
		}
		clock.advance(60_000);
		await backups.writeSnapshot("pre-import", dbText("r-import", clock.now().toISOString()));
		clock.advance(-30_000);
		await backups.prune();
		const left = await backups.listSnapshots();
		expect(left.map((s) => s.kind)).toEqual([...Array<string>(10).fill("hourly"), "pre-import"]);
	});

	it("#250: copies from a clock far ahead do not push out one made just before the clock went back a little", async () => {
		const { clock, backups } = setup();
		clock.set("2027-10-01T10:00:00.000Z");
		for (let i = 0; i < 10; i++) {
			await backups.writeSnapshot("hourly", dbText(`r-${i}`, clock.now().toISOString()));
			clock.advance(1000);
		}
		clock.set("2026-10-01T10:00:00.000Z");
		await backups.writeSnapshot("pre-import", dbText("r-import", clock.now().toISOString()));
		clock.advance(-2000);
		await backups.prune();
		const left = (await backups.listSnapshots()).map((s) => s.revision);
		expect(left).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0].map((i) => `r-${i}`).concat("r-import"));
	});

	it.each([
		{ name: "#250: a snapshot", write: (b: BackupStore) => b.writeSnapshot("hourly", dbText("r-1", "2026-10-01T08:00:00.000Z")) },
		{ name: "#332: a conflict copy", write: (b: BackupStore) => b.writeConflict(dbText("r-1", "2026-10-01T08:00:00.000Z"), "r-1") },
	])("$name that fails halfway leaves no broken file to be listed or counted", async ({ write }) => {
		const { fs, backups } = setup();
		fs.failNextWrite(() => true, 40);
		await expect(write(backups)).rejects.toThrow("Injected write fault");
		expect([...fs.files.keys()]).toEqual([]);
	});
});

describe("#250: handled conflict copies", () => {
	const RESOLVED = "root/conflicts/resolved";

	it("#250: keeps the 10 handled last, by the time they were handled, and all their content", async () => {
		const { fs, clock, backups } = setup();
		const paths: string[] = [];
		for (let i = 0; i < 13; i++) {
			paths.push(await backups.writeConflict(dbText(`r-${i}`, "2026-10-01T08:00:00.000Z"), `r-${i}`));
			clock.advance(1000);
		}
		const texts = paths.map((p) => fs.files.get(p));
		// Handled newest first, so the oldest copy is the one handled last.
		for (const path of [...paths].reverse()) {
			await backups.resolveConflict(path);
			clock.advance(1000);
		}
		const left = await fs.list(RESOLVED);
		expect(left.map((p) => p.split("/").at(-1)!.replace(/^[^-]+-/, ""))).toEqual(paths.slice(0, 10).reverse().map((p) => p.split("/").at(-1)));
		expect(left.map((p) => fs.files.get(p))).toEqual(texts.slice(0, 10).reverse());
		expect(await backups.listConflicts()).toEqual([]);
	});

	it("#250: an old copy handled now stays, and the ones handled longest ago go first", async () => {
		const { fs, backups } = setup();
		const old = "root/conflicts/20260101T080000000Z-r-old.cpbase";
		fs.files.set(old, dbText("r-old", "2026-01-01T08:00:00.000Z"));
		for (let i = 10; i < 21; i++) fs.files.set(`${RESOLVED}/202609${i}T080000000Z-20260901T080000000Z-r-${i}.cpbase`, "x");
		await backups.resolveConflict(old);
		const left = await fs.list(RESOLVED);
		expect(left).toHaveLength(10);
		expect(left.at(-1)).toBe(`${RESOLVED}/20261001T100000000Z-20260101T080000000Z-r-old.cpbase`);
		expect(left[0]).toBe(`${RESOLVED}/20260912T080000000Z-20260901T080000000Z-r-12.cpbase`);
	});

	it("#250: a locked copy handled several times pushes out no other copy and is kept once", async () => {
		const { fs, clock, backups } = setup();
		const handle = async (revision: string) => {
			await backups.resolveConflict(await backups.writeConflict(dbText(revision, "2026-10-01T08:00:00.000Z"), revision));
			clock.advance(1000);
		};
		for (let i = 0; i < 10; i++) await handle(`r-${i}`);
		const locked = await backups.writeConflict(dbText("r-locked", "2026-10-01T08:00:00.000Z"), "r-locked");
		const remove = fs.remove.bind(fs);
		fs.remove = async (path) => {
			if (path === locked) throw new Error("file locked");
			await remove(path);
		};
		for (let i = 0; i < 10; i++) {
			await expect(backups.resolveConflict(locked)).rejects.toThrow("file locked");
			clock.advance(1000);
		}
		fs.remove = remove;
		await backups.resolveConflict(locked);
		const left = (await fs.list(RESOLVED)).map((p) => /~(r-\w+)\.cpbase$/.exec(p)?.[1]);
		expect(left).toEqual([...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => `r-${i}`), "r-locked"]);
	});

	it("#250: a copy stamped in the future is listed after the others, like a snapshot", async () => {
		const { clock, backups } = setup();
		clock.set("2027-10-01T10:00:00.000Z");
		await backups.writeConflict(dbText("r-future", "2026-10-01T08:00:00.000Z"), "r-future");
		clock.set("2026-10-01T10:00:00.000Z");
		await backups.writeConflict(dbText("r-first", "2026-10-01T08:00:00.000Z"), "r-first");
		clock.advance(1000);
		await backups.writeConflict(dbText("r-second", "2026-10-01T08:00:00.000Z"), "r-second");
		expect((await backups.listConflicts()).map((c) => c.revision)).toEqual(["r-second", "r-first", "r-future"]);
	});

	it("#250: a copy waiting for a choice is never removed and does not count", async () => {
		const { clock, backups } = setup();
		const waiting: string[] = [];
		for (let i = 0; i < 15; i++) {
			waiting.push(await backups.writeConflict(dbText(`r-w${i}`, "2026-10-01T08:00:00.000Z"), `r-w${i}`));
			clock.advance(1000);
		}
		for (let i = 0; i < 12; i++) {
			await backups.resolveConflict(await backups.writeConflict(dbText(`r-h${i}`, "2026-10-01T08:00:00.000Z"), `r-h${i}`));
			clock.advance(1000);
		}
		await backups.prune();
		expect((await backups.listConflicts()).map((c) => c.path).reverse()).toEqual(waiting);
	});
});

describe("#224: a copy of a file with Git merge markers", () => {
	it("is listed as a version-control merge copy, other damaged copies stay conflict copies", async () => {
		const { clock, backups } = setup();
		await backups.writeConflict("<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> other\n", "merge-markers");
		clock.advance(1000);
		await backups.writeConflict("{ cut off", "damaged");
		clock.advance(1000);
		await backups.writeConflict(dbText("r-mine", "2026-10-01T09:45:00.000Z"), "r-mine");

		const conflicts = await backups.listConflicts();
		expect(conflicts.map((c) => [c.kind, c.revision])).toEqual([
			["conflict", "r-mine"],
			["conflict", ""],
			["merge-copy", ""],
		]);
	});

	it("a copy of a version is listed as a newer one only while this version of Logwell cannot read its schema", async () => {
		const { fs, backups } = setup();
		for (const [i, label] of [`schema-${CURRENT_SCHEMA_VERSION + 1}`, `schema-${CURRENT_SCHEMA_VERSION}`, "schema-", "schema-99-x"].entries()) {
			fs.files.set(`root/conflicts/20261001T08000${i}000Z-${label}~20261001T080000000Z~r-1.cpbase`, "x");
		}
		expect((await backups.listConflicts()).map((c) => c.kind).reverse()).toEqual(["newer-copy", "conflict", "conflict", "conflict"]);
	});

	it("lists a merge copy whose name has no header values, and a conflict copy whose revision only starts like the label", async () => {
		const { fs, backups } = setup();
		fs.files.set("root/conflicts/20261001T080000000Z-merge-markers.cpbase", "<<<<<<< HEAD\n");
		fs.files.set("root/conflicts/20261001T080001000Z-merge-markers-2.cpbase", "x");
		const conflicts = await backups.listConflicts();
		expect(conflicts.map((c) => [c.stamp, c.kind])).toEqual([
			["20261001T080001000Z", "conflict"],
			["20261001T080000000Z", "merge-copy"],
		]);
	});
});
