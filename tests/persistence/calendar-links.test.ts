import { describe, expect, it } from "vitest";
import { decide, type EventState } from "../../src/domain/caldav/decision";
import { newEvent, syncedValues } from "../../src/domain/caldav/event";
import type { JournalOp } from "../../src/persistence/journal";
import { collectionsOf, CURRENT_SCHEMA_VERSION, type DbData, recordId } from "../../src/persistence/schema";
import { readHeader, serializeDb } from "../../src/persistence/serializer";
import { asSchema8, atSchema, BACKUP_ROOT, day, DB_PATH, descendant, emptyDbText, harness, type Harness, load, loadWithIssues, makeCalendarLink, makeTask, recoveredFrom, withTask } from "./fixtures";

// Which calendar event belongs to which task. A file of an older schema that arrives while Logwell is open is in
// external-versions.test.ts.

const NOW = "2026-10-05T10:00:00.000Z";
const VALUES = syncedValues(makeTask("t1", { scheduled: day("2026-10-12"), deadline: day("2026-10-15") }));
/** The same values as a send without an answer keeps them. */
const SENT = { ...VALUES, start: "2026-10-13", mark: "2026-10-07T07:58:00.123Z" };
const LINK = makeCalendarLink("t1", { etag: "e1", base: VALUES });

/** The event of the same task in another calendar. */
const ELSEWHERE = { ...LINK, calendar: "c-0" };
/** `LINK` after its database was replaced: which event it is, and nothing of what the event said. */
const FORGOTTEN = { ...LINK, etag: null, base: {} };

const linked = (data: DbData, links = [LINK]): DbData => ({ ...data, calendarLinks: new Map(links.map((l) => [recordId("calendarLinks", l), l])) });
/** A database that holds the task of `LINK` and `links`. */
const linkedText = (links = [LINK]): string => serializeDb(linked(withTask(load(emptyDbText()), makeTask("t1")).next, links));
const put = (link = LINK, id = recordId("calendarLinks", link)): JournalOp => ({ c: "calendarLinks", id, v: link });
const remove = (id = recordId("calendarLinks", LINK)): JournalOp => ({ c: "calendarLinks", id, v: null });
/** The keys of the calendar links. */
const linkedIn = (text: string) => [...load(text).calendarLinks.keys()];

describe("a database with calendar links", () => {
	it.each([
		["no link", [], []],
		["a link", [[LINK]], ["c-1:t1"]],
		["links of one task with two calendars", [[LINK, ELSEWHERE]], ["c-0:t1", "c-1:t1"]],
		["a link that was removed", [[LINK], []], []],
	])("with %s has the same ones in the save, the snapshots, the conflict copy, the export and a recovered revision", async (_name, steps, expected) => {
		const h = harness();
		await h.store.open();
		const forked = descendant(h.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-fork");
		h.addTask(makeTask("t1"));
		await h.saveNow();
		for (const links of steps) {
			h.setCalendarLinks(links);
			await h.saveNow();
		}
		expect(linkedIn(h.dbText())).toEqual(expected);
		expect(linkedIn(h.store.serialize())).toEqual(expected);
		expect(linkedIn((await h.store.recoverRevision(h.store.data.meta.revision))!)).toEqual(expected);
		await h.store.snapshot("pre-sync");
		expect(linkedIn(h.fs.files.get((await h.fs.list(`${BACKUP_ROOT}/db-1/snapshots`)).find((p) => p.includes("/pre-sync-"))!)!)).toEqual(expected);
		h.addTask(makeTask("t2"));
		h.fs.files.set(DB_PATH, forked);
		await h.store.handleExternalChange();
		const [copy] = await h.store.listConflicts();
		expect(linkedIn(h.fs.files.get(copy!.path)!)).toEqual(expected);
	});

	it("keeps them through a reload and gets them back from a backup", async () => {
		const h = harness(linkedText());
		await h.store.open();
		await h.store.snapshot("pre-sync");
		const [backup] = (await h.fs.list(`${BACKUP_ROOT}/db-1/snapshots`)).filter((p) => p.includes("/pre-sync-"));
		h.setCalendarLinks([makeCalendarLink("t2")]);
		await h.store.close();
		h.store = h.newStore();
		await h.store.open();
		expect([...h.store.data.calendarLinks.values()]).toEqual([makeCalendarLink("t2")]);
		await h.store.restoreSnapshot(backup!);
		expect([...load(h.dbText()).calendarLinks.values()]).toEqual([FORGOTTEN]);
	});

	it.each<[name: string, snapshot: string, saves: JournalOp[][], links: string[]]>([
		["a link added after a schema 8 snapshot", asSchema8(emptyDbText()), [[put()]], ["c-1:t1"]],
		["a link added and removed again after a schema 8 snapshot", asSchema8(emptyDbText()), [[put()], [remove()]], []],
		["a link added after a snapshot", linkedText([]), [[put()]], ["c-1:t1"]],
		["the last link removed after a snapshot", linkedText(), [[remove()]], []],
		["one of two links of a task removed after a snapshot", linkedText([LINK, ELSEWHERE]), [[remove()]], ["c-0:t1"]],
		// Schema 9 logged a link under its task alone.
		["a link added after a schema 9 snapshot", atSchema(linkedText([]), 9), [[put(LINK, "t1")]], ["c-1:t1"]],
		["a link removed and made again with another calendar after a schema 9 snapshot", atSchema(linkedText(), 9), [[remove("t1")], [put(ELSEWHERE, "t1")]], ["c-0:t1"]],
		["the last link removed after a schema 9 snapshot", atSchema(linkedText(), 9), [[remove("t1")]], []],
	])("%s is recovered from the journal", async (_name, snapshot, saves, links) => {
		const h = await recoveredFrom(snapshot, saves, NOW);
		expect(linkedIn(h.store.serialize())).toEqual(links);
		await h.store.restoreRecovered();
		expect(linkedIn(h.dbText())).toEqual(links);
		expect(readHeader(h.dbText())?.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
	});

	it("a file without the collection loads clean and is not rewritten", async () => {
		const text = atSchema(asSchema8(linkedText([])), CURRENT_SCHEMA_VERSION);
		const h = harness(text);
		await h.store.open();
		expect(h.events).toEqual([{ type: "loaded", cause: "open" }]);
		expect(h.dbText()).toBe(text);
	});
});

describe("#37: what a calendar link knew, after its database was replaced", () => {
	// An older version brings back old tasks and old links. Against those the event of today looks changed in the calendar,
	// and the sync would undo the restore.

	const OPEN = { ...LINK, sent: SENT };
	const linksIn = (text: string) => [...load(text).calendarLinks.values()];

	/** A damaged file with a backup that holds `links`, open and read-only. */
	async function damaged(links = [OPEN]): Promise<Harness> {
		const text = linkedText(links);
		const h = harness(text.slice(0, 200));
		h.fs.files.set(`${BACKUP_ROOT}/db-1/snapshots/hourly-20261001T080000000-${load(text).meta.revision}.cpbase`, text);
		await h.store.open();
		expect(h.store.readOnlyState?.reason).toBe("damaged");
		return h;
	}
	async function opened(text: string): Promise<Harness> {
		const h = harness(text);
		await h.store.open();
		return h;
	}

	it.each<[name: string, replaced: () => Promise<Harness>]>([
		[
			"Keep mine",
			async () => {
				const h = await opened(emptyDbText());
				const path = `${BACKUP_ROOT}/db-1/conflicts/conflict-20261001T080000000Z.cpbase`;
				h.fs.files.set(path, linkedText([OPEN]));
				await h.store.restoreConflict(path);
				return h;
			},
		],
		[
			"Restore backup after a damaged file",
			async () => {
				const h = await damaged();
				await h.store.restoreRecovered();
				return h;
			},
		],
	])("is forgotten by %s; the link keeps its task, connection, event and time", async (_name, replaced) => {
		const h = await replaced();
		expect([...h.store.data.calendarLinks.values()]).toEqual([FORGOTTEN]);
		expect(linksIn(h.dbText())).toEqual([FORGOTTEN]);
		expect(h.dbText()).not.toContain('"sent"');
		// The log does not bring it back.
		expect(linksIn((await h.store.recoverRevision(h.store.data.meta.revision))!)).toEqual([FORGOTTEN]);
	});

	it.each<[name: string, reloaded: () => Promise<Harness>]>([
		["opened again", () => opened(linkedText([OPEN]))],
		[
			"changed by another device",
			async () => {
				const h = await opened(linkedText([OPEN]));
				h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("theirs")).next, "r-theirs"));
				await h.store.handleExternalChange();
				expect(h.store.data.tasks.has("theirs")).toBe(true);
				return h;
			},
		],
		[
			"readable again before Restore backup",
			async () => {
				const h = await damaged();
				h.fs.files.set(DB_PATH, linkedText([OPEN]));
				await h.store.restoreRecovered();
				return h;
			},
		],
	])("stays when the file is %s", async (_name, reloaded) => {
		const h = await reloaded();
		expect(h.store.readOnlyState).toBeNull();
		expect([...h.store.data.calendarLinks.values()]).toEqual([OPEN]);
	});

	it("a database without links is written as it was", async () => {
		const text = linkedText([]);
		const h = await opened(emptyDbText());
		await h.store.replaceAll(collectionsOf(load(text)), null);
		const { meta } = load(h.dbText());
		expect(meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
		expect(h.dbText()).toBe(serializeDb({ ...load(text), meta }));
	});

	it("two devices that restore the same backup still have the same records", async () => {
		const a = await opened(linkedText([OPEN]));
		const b = a.device("d-b", "nothing");
		await b.store.open();
		b.clock.advance(60_000);
		for (const h of [a, b]) await h.store.replaceAll(collectionsOf(load(linkedText([OPEN]))), null);
		a.fs.files.set(DB_PATH, b.dbText());
		await a.store.handleExternalChange();
		expect(await a.store.listConflicts()).toEqual([]);
		expect([...a.store.data.calendarLinks.values()]).toEqual([FORGOTTEN]);
	});

	it("the next sync then keeps what the restore brought back: it sends it, and clears no date", async () => {
		const restored = makeTask("t1", { scheduled: day("2026-10-12"), deadline: day("2026-10-15") });
		const h = await opened(emptyDbText());
		await h.store.replaceAll(collectionsOf(load(serializeDb(linked(withTask(load(emptyDbText()), restored).next, [OPEN])))), null);
		const task = h.store.data.tasks.get("t1")!;
		const link = h.store.data.calendarLinks.get("c-1:t1")!;
		const decideFor = (event: EventState) => decide({ taskId: "t1", task, link, event, zone: "Europe/Berlin", now: NOW });
		const today = newEvent({ ...task, title: "Moved in the calendar", scheduled: day("2026-10-20") }, "logwell-t1", NOW);

		const differs = decideFor({ state: "there", etag: "e9", text: today });
		expect(differs).toMatchObject({ kind: "sync", lost: { title: "Moved in the calendar", scheduled: day("2026-10-20") } });
		expect((differs as { patch: object }).patch).toEqual({});
		expect((differs as { send: string }).send).toContain("20261012");
		expect(decideFor({ state: "gone" })).toMatchObject({ kind: "create", putBack: true });
	});
});

describe("damaged calendar links", () => {
	const older = { ...LINK, event: "older.ics", modifiedAt: "2026-09-01T09:00:00.000Z" };
	const REMOVED = "The calendar link of a task (t1) was damaged and has been removed.";
	const TWICE = "A task (t1) had two calendar links; the newer one was kept.";

	it.each<[name: string, links: unknown, kept: unknown[], issues: string[]]>([
		["no task id", [{ ...LINK, taskId: undefined }], [], ["A calendar link was damaged and has been removed."]],
		["an empty calendar", [{ ...LINK, calendar: "" }], [], [REMOVED]],
		["an event that is no text", [{ ...LINK, event: 5 }], [], [REMOVED]],
		["no object", ["t1", null, []], [], Array.from({ length: 3 }, () => "A calendar link was damaged and has been removed.")],
		["a version that is no text", [{ ...LINK, etag: 5 }], [{ ...LINK, etag: null }], ["The calendar link of a task (t1) had an unreadable event version, which was cleared."]],
		["synced values that are no list of texts", [{ ...LINK, base: { title: 5 } }], [{ ...LINK, base: {} }], ["The calendar link of a task (t1) had unreadable synced values, which were cleared."]],
		...[["day", { start: "2026-02-30" }], ["length", { minutes: "long" }], ["status", { status: "maybe" }], ["free or busy", { shownAs: "red" }]].map(([name, damage]): [string, unknown, unknown[], string[]] => [
			`a synced ${name as string} that cannot be read, with it the other synced values`,
			[{ ...LINK, base: { ...VALUES, ...(damage as object) } }],
			[{ ...LINK, base: {} }],
			["The calendar link of a task (t1) had unreadable synced values, which were cleared."],
		]),
		// Which of the two the event says is then not known, so the synced values would call Logwell's own write a change made in the calendar.
		...(
			[
				["that are no list of texts", "soon"],
				["with a day that cannot be read", { ...SENT, start: "2026-02-30" }],
				["with one missing", { ...SENT, title: undefined }],
				["without the mark of the send", VALUES],
				["with a damaged mark", { ...SENT, mark: "2026" }],
			] as const
		).map(([name, sent]): [string, unknown, unknown[], string[]] => [
			`sent values ${name}, with them the synced ones`,
			[{ ...LINK, sent }],
			[{ ...LINK, base: {} }],
			["The calendar link of a task (t1) had unreadable synced values, which were cleared."],
		]),
		["a synced day that cannot be read, with it the sent values", [{ ...LINK, base: { ...VALUES, start: "2026-02-30" }, sent: SENT }], [{ ...LINK, base: {} }], ["The calendar link of a task (t1) had unreadable synced values, which were cleared."]],
		[
			"a version that is no text while a send has no answer, with it the values",
			[{ ...LINK, etag: 5, sent: SENT }],
			[{ ...LINK, etag: null, base: {} }],
			["The calendar link of a task (t1) had an unreadable event version, which was cleared.", "The calendar link of a task (t1) had unreadable synced values, which were cleared."],
		],
		["a time that is none", [{ ...LINK, modifiedAt: "zzz" }], [{ ...LINK, modifiedAt: "1970-01-01T00:00:00.000Z" }], ["The calendar link of a task (t1) had an unreadable time; it was set to the oldest possible."]],
		["two links of one task, the newer one last", [older, LINK], [LINK], [TWICE]],
		["two links of one task, the newer one first", [LINK, older], [LINK], [TWICE]],
		["two links of one task with two calendars", [ELSEWHERE, LINK], [ELSEWHERE, LINK], []],
		["a collection that is no list", { t1: LINK }, [], ["The calendar links could not be read and have been removed."]],
	])("%s: the rest is kept, the repair is told and the database stays writable", async (_name, links, kept, issues) => {
		const sound = makeCalendarLink("t9");
		const list = Array.isArray(links) ? [...(links as unknown[]), sound] : links;
		const rest = Array.isArray(links) ? [...kept, sound] : kept;
		const h = harness(JSON.stringify({ ...(JSON.parse(linkedText()) as object), calendarLinks: list }));
		await h.store.open();
		expect(h.store.readOnlyState).toBeNull();
		expect([...h.store.data.calendarLinks.values()]).toEqual(rest);
		expect(h.events.flatMap((e) => (e.type === "repaired" ? e.issues : []))).toEqual(issues);
		h.addTask(makeTask("after"));
		await h.saveNow();
		const again = loadWithIssues(h.dbText());
		expect(again.issues).toEqual([]);
		expect([...again.data.calendarLinks.values()]).toEqual(rest);
	});

	it("synced values are written in one order, and one of a later version, or one that is missing, is no damage", async () => {
		const { status: _status, ...fewer } = VALUES;
		const text = linkedText([{ ...LINK, base: { ...VALUES, place: "Room 4" } }, makeCalendarLink("t2", { base: fewer })]);
		expect(text).toContain('"base":{"deadline":"Deadline: 15 October","minutes":"30","place":"Room 4","shownAs":"free","start":"2026-10-12","status":"open","title":"Task t1"}');
		const h = harness(text);
		await h.store.open();
		expect(h.events).toEqual([{ type: "loaded", cause: "open" }]);
		expect(h.dbText()).toBe(text);
		expect(h.store.data.calendarLinks.get("c-1:t1")!.base).toEqual({ ...VALUES, place: "Room 4" });
	});

	it("the values of a send without an answer are kept, beside the synced ones, alone, and when nothing was to be left", async () => {
		const links = [{ ...LINK, sent: SENT }, makeCalendarLink("t2", { sent: SENT }), makeCalendarLink("t3", { etag: "e3", base: VALUES, sent: {} }), makeCalendarLink("t4", { etag: "e4", base: { ...VALUES, mark: "" }, sent: SENT })];
		const text = linkedText(links);
		expect(text).toContain('"title":"Task t1"},"sent":{"deadline":"Deadline: 15 October","mark":"2026-10-07T07:58:00.123Z","minutes":"30","shownAs":"free","start":"2026-10-13"');
		const h = harness(text);
		await h.store.open();
		expect(h.events).toEqual([{ type: "loaded", cause: "open" }]);
		expect([...h.store.data.calendarLinks.values()]).toEqual(links);
		h.setCalendarLinks(links.map(({ sent: _sent, ...link }) => link));
		await h.saveNow();
		expect(h.dbText()).not.toContain('"sent"');
	});

	it("a damaged link in the journal does not stop the recovery", async () => {
		const h = await recoveredFrom(linkedText(), [[{ c: "calendarLinks", id: "t2", v: "damaged" }, { c: "tasks", id: "t2", v: makeTask("t2") }]], NOW);
		expect([...h.store.data.calendarLinks.values()]).toEqual([LINK]);
		expect(h.store.data.tasks.has("t2")).toBe(true);
	});

	it("a link whose task is gone stays, with no issue and no rewrite", async () => {
		const text = linkedText([makeCalendarLink("gone")]);
		const h = harness(text);
		await h.store.open();
		expect(h.events).toEqual([{ type: "loaded", cause: "open" }]);
		expect(h.store.data.calendarLinks.has("c-1:gone")).toBe(true);
		expect(h.dbText()).toBe(text);
	});
});
