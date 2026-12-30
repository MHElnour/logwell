import { describe, expect, it } from "vitest";
import { syncedValues } from "../../src/domain/caldav/event";
import { applyOps, type JournalOp } from "../../src/persistence/journal";
import { type DbData, UNLINKED_SCHEMA_VERSION } from "../../src/persistence/schema";
import { readHeader, serializeDb } from "../../src/persistence/serializer";
import { asSchema8, atSchema, BACKUP_ROOT, day, DB_PATH, descendant, emptyDbText, frozenText, harness, load, loadWithIssues, makeCalendarLink, makeTask, recoveredFrom, withTask } from "./fixtures";

// Which calendar event belongs to which task. A database is schema 8, as a build without calendar links writes it,
// until it holds its first link, and schema 9 from then on. A file of an older schema that arrives while Logwell is open
// is in external-versions.test.ts.

const NOW = "2026-10-05T10:00:00.000Z";
const VALUES = syncedValues(makeTask("t1", { scheduled: day("2026-10-12"), deadline: day("2026-10-15") }));
/** The same values as a send without an answer keeps them. */
const SENT = { ...VALUES, start: "2026-10-13", mark: "2026-10-07T07:58:00.123Z" };
const LINK = makeCalendarLink("t1", { etag: "e1", base: VALUES });

const linked = (data: DbData, links = [LINK]): DbData => ({ ...data, calendarLinks: new Map(links.map((l) => [l.taskId, l])) });
/** A database of schema 9 that holds the task of `LINK` and `links`. */
const linkedText = (links = [LINK]): string => serializeDb(linked(withTask(load(emptyDbText()), makeTask("t1")).next, links));
const put = (link = LINK): JournalOp => ({ c: "calendarLinks", id: link.taskId, v: link });
const remove = (link = LINK): JournalOp => ({ c: "calendarLinks", id: link.taskId, v: null });
/** The schema version in the header, and the ids of the tasks that have a calendar link (null: no such collection). */
const written = (text: string) => ({ version: readHeader(text)?.schemaVersion, links: (JSON.parse(text) as { calendarLinks?: { taskId: string }[] }).calendarLinks?.map((l) => l.taskId) ?? null });

describe("the schema version of what is written", () => {
	it.each([
		["a new database without a link", emptyDbText(), [], { version: 8, links: null }],
		["an existing database without a link", frozenText(8), [], { version: 8, links: null }],
		["a database from its first link on", frozenText(8), [[LINK]], { version: 9, links: ["t1"] }],
		["a database whose last link was removed", frozenText(8), [[LINK], []], { version: 9, links: [] }],
	])("%s has one version in the save, the snapshots, the conflict copy, the export and a recovered revision", async (_name, start, steps, expected) => {
		const h = harness(start);
		h.clock.set("2026-10-07T10:00:00.000Z");
		await h.store.open();
		const root = `${BACKUP_ROOT}/${h.store.data.meta.dbId}`;
		const forked = descendant(h.dbText(), (d) => d, "r-fork");
		h.addTask(makeTask("t1"));
		await h.saveNow();
		for (const links of steps) {
			h.setCalendarLinks(links);
			await h.saveNow();
		}
		expect(written(h.dbText())).toEqual(expected);
		expect(written(h.store.serialize())).toEqual(expected);
		expect(written((await h.store.recoverRevision(h.store.data.meta.revision))!)).toEqual(expected);
		await h.store.snapshot("pre-sync");
		expect(written(h.fs.files.get((await h.fs.list(`${root}/snapshots`)).find((p) => p.includes("/pre-sync-"))!)!)).toEqual(expected);
		h.addTask(makeTask("t2"));
		h.fs.files.set(DB_PATH, asSchema8(forked));
		await h.store.handleExternalChange();
		const [copy] = await h.store.listConflicts();
		expect(written(h.fs.files.get(copy!.path)!)).toEqual(expected);
	});

	it("a link not saved yet is in a snapshot and an export of schema 9", async () => {
		const h = harness();
		await h.store.open();
		h.setCalendarLinks([LINK]);
		expect(written(h.store.serialize())).toEqual({ version: 9, links: ["t1"] });
	});

	it("a failed save of the first link that may have reached the file keeps the retry at schema 9, the link removed meanwhile", async () => {
		const h = harness();
		await h.store.open();
		h.setCalendarLinks([LINK]);
		h.fs.failNextWrite((p) => p === DB_PATH, 400);
		await h.saveNow();
		h.setCalendarLinks([]);
		await h.saveNow();
		expect(written(h.dbText())).toEqual({ version: 9, links: [] });
	});

	it.each<[name: string, snapshot: string, saves: JournalOp[][], links: string[]]>([
		["a link added after a schema 8 snapshot", emptyDbText(), [[put()]], ["t1"]],
		["a link added and removed again after a schema 8 snapshot", emptyDbText(), [[put()], [remove()]], []],
		["the last link removed after a schema 9 snapshot", linkedText(), [[remove()]], []],
	])("%s is recovered as schema 9 from the journal", async (_name, snapshot, saves, links) => {
		const h = await recoveredFrom(snapshot, saves, NOW);
		expect(written(h.store.serialize())).toEqual({ version: 9, links });
		await h.store.restoreRecovered();
		expect(written(h.dbText())).toEqual({ version: 9, links });
	});

	it("a journal without links leaves a schema 8 snapshot at 8", () => {
		const data = load(emptyDbText());
		expect(applyOps(data, [{ c: "tasks", id: "t1", v: makeTask("t1") }]).meta.schemaVersion).toBe(UNLINKED_SCHEMA_VERSION);
	});
});

describe("links under the header of an older schema", () => {
	it.each([
		["found on open", true],
		["arriving while open", false],
	])("a schema 8 header over calendar links, %s, is written at once as 9 with the links, after a backup of the file as it was", async (_name, onOpen) => {
		const start = linkedText();
		const merged = atSchema(onOpen ? start : descendant(start, (d) => withTask(d, makeTask("t2")).next, "r-merged"), 8);
		const h = harness(onOpen ? merged : start);
		await h.store.open();
		if (!onOpen) {
			h.fs.files.set(DB_PATH, merged);
			await h.store.handleExternalChange();
		}
		// What the import preview names as the version of such a backup.
		expect(load(merged).meta.schemaVersion).toBe(9);
		expect(written(h.dbText())).toEqual({ version: 9, links: ["t1"] });
		expect(h.store.data.calendarLinks.get("t1")).toEqual(LINK);
		expect(h.events.flatMap((e) => (e.type === "repaired" ? e.issues : []))).toEqual(["The file holds calendar links but was marked as a version without them; the mark was corrected."]);
		const backups = (await h.fs.list(`${BACKUP_ROOT}/db-1/snapshots`)).filter((p) => p.includes("/pre-repair-"));
		expect(backups.map((p) => h.fs.files.get(p))).toEqual([merged]);
	});

	it("a schema 9 header without the collection loads clean and is not rewritten", async () => {
		const text = atSchema(linkedText([]), 9);
		expect(text).not.toContain("calendarLinks");
		const h = harness(text);
		await h.store.open();
		expect(h.events).toEqual([{ type: "loaded", cause: "open" }]);
		expect(h.dbText()).toBe(text);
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
		expect(h.store.data.calendarLinks.get("t1")!.base).toEqual({ ...VALUES, place: "Room 4" });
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
		expect(h.store.data.calendarLinks.has("gone")).toBe(true);
		expect(h.dbText()).toBe(text);
	});
});
