import { describe, expect, it } from "vitest";
import { exportFileName, mergeCollections } from "../../src/app/DataService";
import { buildBoard, buildList, globalSearch, linkedNotes, searchNoteContent, sidebarCounts } from "../../src/app/views";
import { RELOAD_LABEL } from "../../src/app/store";
import { emptyFilter } from "../../src/domain/queries";
import { matrixQuadrants } from "../../src/domain/matrix";
import { decide } from "../../src/domain/caldav/decision";
import { syncedValues } from "../../src/domain/caldav/event";
import { loadText } from "../../src/persistence/CpbaseStore";
import { serializeDb } from "../../src/persistence/serializer";
import { asOld, atSchema, BACKUP_ROOT, CALENDAR, day, DB_PATH, descendant, emptyDbText, load, makeCalendarLink, makeTask, oldText, withTask } from "../persistence/fixtures";
import { type AppHarness, appHarness, makeReadOnly } from "./harness";
import { CURRENT_SCHEMA_VERSION } from "../../src/persistence/schema";
import type { CalendarLink, SyncLink } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { done, series } from "../persistence/old-repeats-fixtures";
import { drainPromises } from "../helpers";

describe("views, export and import", () => {
	// FakeClock starts at 2026-10-01T10:00Z; the display zone is Europe/Berlin.
	const TODAY = "2026-10-01";

	describe("views", () => {
		it("Today = overdue + today, including deadlines; Upcoming groups tomorrow through the next 14 days by date", async () => {
			const h = await appHarness();
			const t = h.app.tasks;
			await t.create({ title: "Overdue", scheduled: { kind: "date", date: "2026-09-29" } });
			await t.create({ title: "Due today", deadline: { kind: "date", date: TODAY } });
			await t.create({ title: "Tonight", scheduled: { kind: "datetime", local: "2026-10-01T21:00", tz: "Europe/Berlin" } });
			await t.create({ title: "Friday", scheduled: { kind: "date", date: "2026-10-02" } });
			await t.create({ title: "Far", scheduled: { kind: "date", date: "2026-10-20" } });
			await t.create({ title: "Undated" });
			const ctx = h.app.queryContext();
			expect(ctx.today).toBe(TODAY);
			const today = buildList(h.app.store.state, { kind: "today" }, ctx, emptyFilter(), "").groups;
			expect(today.map((g) => [g.label, g.tone, g.entries.map((e) => e.task.title)])).toEqual([
				["Overdue", "overdue", ["Overdue"]],
				["Today", "today", ["Due today", "Tonight"]],
			]);
			const upcoming = buildList(h.app.store.state, { kind: "upcoming" }, ctx, emptyFilter(), "").groups;
			// No today, no overdue.
			expect(upcoming.map((g) => g.date)).toEqual(["2026-10-02"]);
			expect(upcoming.map((g) => g.tone)).toEqual(["tomorrow"]);
			expect(sidebarCounts(h.app.store.state, ctx)).toMatchObject({ today: 3, upcoming: 1 });
		});

		it.each([
			["every task", false],
			["the task index", true],
		])("sidebar counts read from %s: overdue only when asked for, and no lists count only the Trash", async (_name, indexed) => {
			const h = await appHarness();
			const t = h.app.tasks;
			const home = await h.app.categories.create("Home");
			await t.create({ title: "Overdue", categoryId: home.id, scheduled: { kind: "date", date: "2026-09-29" }, newTags: ["calls"] });
			await t.create({ title: "Friday", scheduled: { kind: "date", date: "2026-10-02" } });
			await t.complete((await t.create({ title: "Done", categoryId: home.id })).task.id);
			await t.delete((await t.create({ title: "Gone" })).task.id);
			const index = indexed ? t.lists : undefined;
			const count = (options?: Parameters<typeof sidebarCounts>[3]) => sidebarCounts(h.app.store.state, h.app.queryContext(), index, options);
			const all = { today: 1, upcoming: 1, categories: new Map([[home.id, 1], ["inbox", 1]]), tags: new Map([["calls", 1]]), completed: 1, trash: 1 };
			const one = { ...all, upcoming: 0, categories: new Map([[home.id, 1]]) };
			const none = { today: 0, upcoming: 0, categories: new Map(), tags: new Map(), completed: 0, trash: 1 };
			for (const [listIds, want] of [[undefined, all], [new Set([home.id]), one], [new Set<string>(), none]] as const) {
				expect(count({ listIds })).toStrictEqual(want);
				expect(count({ listIds, overdue: true })).toStrictEqual({ ...want, overdue: want.today });
			}
		});

		it("#125: a held overdue task completed a moment ago stays in Overdue, in the list and on the board", async () => {
			const h = await appHarness();
			const t = h.app.tasks;
			const late = (await t.create({ title: "Late", scheduled: { kind: "date", date: "2026-09-29" } })).task;
			await t.create({ title: "Lunch", scheduled: { kind: "date", date: TODAY } });
			await t.complete(late.id);
			const state = h.app.store.state;
			const ctx = h.app.queryContext();
			const held = new Set([late.id]);
			const groups = buildList(state, { kind: "today" }, ctx, emptyFilter(), "", held).groups;
			expect(groups.map((g) => [g.key, g.entries.map((e) => e.task.title)])).toEqual([
				["overdue", ["Late"]],
				["today", ["Lunch"]],
			]);
			const columns = buildBoard(state, { kind: "today" }, ctx, emptyFilter(), "", held);
			expect(columns.map((c) => [c.id, c.cards.map((card) => card.entry.task.title)])).toEqual([
				["overdue", ["Late"]],
				["today", ["Lunch"]],
			]);
			// Once the hold ends it leaves the rows for the Completed group, and the Overdue column goes.
			expect(buildList(state, { kind: "today" }, ctx, emptyFilter(), "").groups.map((g) => g.key)).toEqual(["today"]);
			expect(buildBoard(state, { kind: "today" }, ctx, emptyFilter(), "").map((c) => c.id)).toEqual(["today"]);
		});

		it("#126: a task dated tomorrow with a deadline today is due today in the Today view, the sidebar count and the matrix", async () => {
			const h = await appHarness();
			const task = (await h.app.tasks.create({ title: "Report", scheduled: { kind: "date", date: "2026-10-02" }, deadline: { kind: "date", date: TODAY } })).task;
			const state = h.app.store.state;
			const ctx = h.app.queryContext();
			const today = buildList(state, { kind: "today" }, ctx, emptyFilter(), "").groups;
			expect(today.map((g) => [g.key, g.entries.map((e) => e.task.title)])).toEqual([["today", ["Report"]]]);
			expect(sidebarCounts(state, ctx)).toMatchObject({ today: 1, upcoming: 0 });
			const matrix = matrixQuadrants([task], state.tasks, ctx).neither;
			expect(matrix.map((g) => [g.id, g.entries.map((e) => e.task.title)])).toEqual([["today", ["Report"]]]);
		});

		it("a scheduled subtask shows on its own date with the parent's title", async () => {
			const h = await appHarness();
			const parent = (await h.app.tasks.create({ title: "Trip" })).task;
			await h.app.tasks.create({ title: "Book hotel", parentId: parent.id, scheduled: { kind: "date", date: TODAY } });
			const today = buildList(h.app.store.state, { kind: "today" }, h.app.queryContext(), emptyFilter(), "").groups;
			expect(today).toHaveLength(1);
			expect(today[0]).toMatchObject({ label: "Today", tone: "today" });
			expect(today[0]!.entries).toMatchObject([{ task: { title: "Book hotel" }, parentTitle: "Trip" }]);
			const inbox = buildList(h.app.store.state, { kind: "inbox" }, h.app.queryContext(), emptyFilter(), "").groups;
			expect(inbox[0]!.entries.map((e) => [e.task.title, e.depth])).toEqual([
				["Trip", 0],
				["Book hotel", 1],
			]);
		});

		it("Today keeps a completed subtask under its parent only when the parent is in the view", async () => {
			const h = await appHarness();
			const T = h.app.tasks;
			const inView = (await T.create({ title: "Shown parent", scheduled: { kind: "date", date: TODAY } })).task;
			const hidden = (await T.create({ title: "Hidden parent" })).task;
			const a = (await T.create({ title: "Sub A", parentId: inView.id, scheduled: { kind: "date", date: TODAY } })).task;
			const b = (await T.create({ title: "Sub B", parentId: hidden.id, scheduled: { kind: "date", date: TODAY } })).task;
			await T.complete(a.id);
			await T.complete(b.id);
			const ctx = h.app.queryContext();
			const state = h.app.store.state;
			const open = buildList(state, { kind: "today" }, ctx, emptyFilter(), "").groups.flatMap((g) => g.entries.map((e) => e.task.title));
			expect(open).toEqual(["Shown parent", "Sub A"]);
			expect(buildList(state, { kind: "today" }, ctx, emptyFilter(), "").completed.map((e) => e.task.title)).toEqual(["Sub B"]);
		});

		it("buildList keeps a completed subtask under its open parent and a held task in place; Completed and Trash have no Completed group", async () => {
			const h = await appHarness();
			const T = h.app.tasks;
			const parent = (await T.create({ title: "Trip" })).task;
			const sub = (await T.create({ title: "Book", parentId: parent.id })).task;
			const solo = (await T.create({ title: "Solo" })).task;
			await T.complete(sub.id);
			await T.complete(solo.id);
			const ctx = h.app.queryContext();
			const s = h.app.store.state;
			const titles = (held?: Set<string>) =>
				buildList(s, { kind: "inbox" }, ctx, emptyFilter(), "", held).groups[0]!.entries.map((e) => `${e.task.title}${e.depth === 1 ? " (sub)" : ""}`);
			expect(titles()).toEqual(["Trip", "Book (sub)"]);
			expect(titles(new Set([solo.id]))).toEqual(["Trip", "Book (sub)", "Solo"]);
			expect(buildList(s, { kind: "inbox" }, ctx, emptyFilter(), "").completed.map((e) => e.task.title)).toEqual(["Solo"]);
			expect(buildList(s, { kind: "inbox" }, ctx, emptyFilter(), "", new Set([solo.id])).completed).toEqual([]);
			expect(buildList(s, { kind: "completed" }, ctx, emptyFilter(), "").completed).toEqual([]);
			expect(buildList(s, { kind: "trash" }, ctx, emptyFilter(), "").completed).toEqual([]);
		});

		it("sort by date orders by key date, undated last, subtasks with their parent", async () => {
			const h = await appHarness();
			const T = h.app.tasks;
			await T.create({ title: "None" });
			await T.create({ title: "Late", scheduled: { kind: "date", date: "2026-10-09" } });
			const soon = (await T.create({ title: "Soon", deadline: { kind: "date", date: "2026-10-02" } })).task;
			await T.create({ title: "Soon child", parentId: soon.id });
			const rows = buildList(h.app.store.state, { kind: "inbox" }, h.app.queryContext(), { ...emptyFilter(), sort: "date" }, "").groups[0]!.entries;
			expect(rows.map((e) => e.task.title)).toEqual(["Soon", "Soon child", "Late", "None"]);
		});

		it("search and filters combine with AND", async () => {
			const h = await appHarness();
			const study = await h.app.categories.create("Study");
			await h.app.tags.create("x");
			await h.app.tags.create("y");
			await h.app.tasks.create({ title: "Read Python book", categoryId: study.id, tagKeys: ["x"] });
			await h.app.tasks.create({ title: "read news", tagKeys: ["y"], urgent: true });
			await h.app.tasks.create({ title: "Write", notePath: "n.md" });
			const ctx = h.app.queryContext();
			const s = h.app.store.state;
			const titles = (f: ReturnType<typeof emptyFilter>, text = "") =>
				globalSearch(s, text || "e", ctx, f).tasks.map((e) => e.task.title).sort();
			expect(titles(emptyFilter(), "READ")).toEqual(["Read Python book", "read news"]);
			expect(titles({ ...emptyFilter(), categoryIds: [study.id] }, "read")).toEqual(["Read Python book"]);
			expect(titles({ ...emptyFilter(), tagKeys: ["x", "y"], tagMode: "any" }, "read")).toHaveLength(2);
			expect(titles({ ...emptyFilter(), tagKeys: ["x", "y"], tagMode: "all" }, "read")).toEqual([]);
			expect(titles({ ...emptyFilter(), hasNote: "yes" })).toEqual(["Write"]);
			expect(titles({ ...emptyFilter(), quadrants: ["urgent"] }, "read")).toEqual(["read news"]);
			expect(titles({ ...emptyFilter(), date: "none" }, "read")).toHaveLength(2);
			expect(globalSearch(s, "stud", ctx, emptyFilter()).categories.map((c) => c.name)).toEqual(["Study"]);
			const inView = buildList(s, { kind: "category", id: study.id }, ctx, emptyFilter(), "python").groups;
			expect(inView[0]!.entries).toHaveLength(1);
		});

		it("note-content search reads notes without storing them", async () => {
			const h = await appHarness();
			h.notes.files.set("n.md", "Contains the Needle somewhere");
			const { task } = await h.app.tasks.create({ title: "Hay", notePath: "n.md" });
			const links = linkedNotes(h.app.store.state.tasks);
			expect([...links]).toEqual([["n.md", [task.id]]]);
			const ids = await searchNoteContent(links, "needle", h.notes);
			expect([...ids]).toEqual([task.id]);
			const res = globalSearch(h.app.store.state, "needle", h.app.queryContext(), emptyFilter(), ids);
			expect(res.tasks.map((e) => e.task.id)).toEqual([task.id]);
			await h.saveNow();
			expect(h.dbText()).not.toContain("Needle");
		});

		it("linkedNotes keeps its result while the links are equal; an aborted search stops reading", async () => {
			const h = await appHarness();
			h.notes.files.set("n.md", "needle");
			h.notes.files.set("m.md", "needle");
			const a = (await h.app.tasks.create({ title: "A", notePath: "n.md" })).task;
			await h.app.tasks.create({ title: "B", notePath: "m.md" });
			const first = linkedNotes(h.app.store.state.tasks);
			await h.app.tasks.update(a.id, { title: "A2" });
			expect(linkedNotes(h.app.store.state.tasks, first)).toBe(first);
			await h.app.tasks.unlinkNote(a.id);
			const second = linkedNotes(h.app.store.state.tasks, first);
			expect(second).not.toBe(first);
			expect([...second.keys()]).toEqual(["m.md"]);
			h.notes.reads.length = 0;
			const stop = new AbortController();
			stop.abort();
			await searchNoteContent(first, "needle", h.notes, stop.signal);
			expect(h.notes.reads).toEqual([]);
		});
	});

	describe("export and import", () => {
		it("re-importing the export into an empty database reproduces identical records", async () => {
			const source = await appHarness();
			const cat = await source.app.categories.create("Study", "📖");
			await source.app.tags.create("learning");
			const section = await source.app.sections.create(cat.id, "Reading");
			await source.app.sections.create(cat.id, "Later");
			const parent = (await source.app.tasks.create({ title: "P", categoryId: cat.id, sectionId: section.id, tagKeys: ["learning"] })).task;
			await source.app.tasks.create({ title: "S", parentId: parent.id, deadline: { kind: "date", date: "2026-10-09" } });
			const gone = (await source.app.tasks.create({ title: "Gone" })).task;
			await source.app.tasks.delete(gone.id);
			const exported = source.app.data.exportJson();

			const target = await appHarness();
			const preview = target.app.data.previewImport(exported);
			if (!preview.ok) throw new Error(preview.message);
			expect(preview.preview.counts).toMatchObject({ categories: 2, sections: 2, tags: 1, tasks: 2, trash: 1 });
			await target.app.data.importReplace(preview.preview);
			expect(target.app.store.state.tasks.get(parent.id)?.sectionId).toBe(section.id);
			for (const c of ["categories", "sections", "tags", "tasks", "trash"] as const) {
				// Compared by ID; Map order is irrelevant.
				expect(target.app.store.state[c]).toEqual(source.app.store.state[c]);
			}
			const backups = await target.fs.list("plugin/backups/db-1/snapshots");
			expect(backups.some((p) => p.includes("/pre-import-"))).toBe(true);
			expect(exportFileName(new Date("2026-10-01T10:00:00Z"))).toBe("logwell-backup-2026-10-01.json");
		});

		it("merge by ID keeps the newer modifiedAt and lists overwrites first", async () => {
			const h = await appHarness();
			const a = (await h.app.tasks.create({ title: "A" })).task;
			const b = (await h.app.tasks.create({ title: "B" })).task;
			const exported = h.app.data.exportJson();
			h.clock.advance(1000);
			await h.app.tasks.update(a.id, { title: "A local newer" });
			const backupNewer = exported.replace('"title":"B"', '"title":"B backup newer"').replace(
				new RegExp(`("id":"${b.id}".*?"modifiedAt":")[^"]+`),
				"$12030-01-01T00:00:00.000Z",
			);
			const preview = h.app.data.previewImport(backupNewer);
			if (!preview.ok) throw new Error(preview.message);
			expect(preview.preview.changes.map((o) => [o.kind, o.label])).toEqual([["overwrite", "B backup newer"]]);
			await h.app.data.importMerge(preview.preview);
			expect(h.app.store.state.tasks.get(a.id)?.title).toBe("A local newer");
			expect(h.app.store.state.tasks.get(b.id)?.title).toBe("B backup newer");
		});

		it("the merge preview lists every record that changes, including Trash moves", async () => {
			const h = await appHarness();
			const t = (await h.app.tasks.create({ title: "T" })).task;
			const u = (await h.app.tasks.create({ title: "U" })).task;
			const bothLive = h.app.data.exportJson();
			h.clock.advance(1000);
			const localTrash = await h.app.tasks.delete(t.id);

			// The backup comes from another copy: T edited after our delete, U deleted there.
			const other = await appHarness();
			const p0 = other.app.data.previewImport(bothLive);
			if (!p0.ok) throw new Error(p0.message);
			await other.app.data.importReplace(p0.preview);
			other.clock.advance(5000);
			await other.app.tasks.update(t.id, { title: "T edited" });
			const otherTrash = await other.app.tasks.delete(u.id);
			const backup = other.app.data.exportJson();

			const preview = h.app.data.previewImport(backup);
			if (!preview.ok) throw new Error(preview.message);
			const listed = preview.preview.changes.map((c) => `${c.kind} ${c.collection} ${c.id}`).sort();
			expect(listed).toEqual(
				[
					`add tasks ${t.id}`,
					`remove tasks ${u.id}`,
					`remove trash ${localTrash.batchId}`,
					`add trash ${otherTrash.batchId}`,
				].sort(),
			);
			expect(preview.preview.changes.find((c) => c.id === u.id)?.label).toBe("U (moved to Trash)");

			// The preview matches what the merge actually does.
			const before = h.app.store.state;
			await h.app.data.importMerge(preview.preview);
			const after = h.app.store.state;
			const actual: string[] = [];
			for (const c of ["tasks", "trash", "categories", "tags"] as const) {
				const a = before[c] as ReadonlyMap<string, unknown>;
				const b = after[c] as ReadonlyMap<string, unknown>;
				for (const id of new Set([...a.keys(), ...b.keys()])) {
					if (!a.has(id)) actual.push(`add ${c} ${id}`);
					else if (!b.has(id)) actual.push(`remove ${c} ${id}`);
					else if (JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id))) actual.push(`overwrite ${c} ${id}`);
				}
			}
			expect(actual.sort()).toEqual(listed);
		});

		it("export is refused while the database is read-only", async () => {
			const h = await appHarness();
			await h.app.tasks.create({ title: "A" });
			await makeReadOnly(h);
			expect(() => h.app.data.exportJson()).toThrow(expect.objectContaining({ code: "ReadOnly" }));
		});

		it("refuses a backup from a newer schema", async () => {
			const h = await appHarness();
			const text = atSchema(h.app.data.exportJson(), CURRENT_SCHEMA_VERSION + 1);
			const r = h.app.data.previewImport(text);
			expect(r.ok).toBe(false);
			if (!r.ok) expect(r.message).toMatch(/Update the plugin/);
			expect(h.app.data.previewImport("not json").ok).toBe(false);
		});

		it.each(["importReplace", "importMerge"] as const)("#13: a backup from before done days kept their time brings it along (%s), and a later rule change leaves it", async (how) => {
			const source = await appHarness();
			const nine = rule({ freq: "weekly", weekdays: ["TH"], time: "09:00", tz: "Europe/Berlin" });
			const { task } = await source.app.tasks.create({ title: "Gym" });
			// As a version before schema 8 stored it: a series, and a record of its done day without the day's time.
			const data = source.store.data;
			const gym = { ...data.tasks.get(task.id)!, recurrence: series(TODAY, nine) };
			const backup = oldText(asOld(data, { tasks: [gym], records: [done(TODAY, TODAY, task.id)] }), 7);
			expect(backup).not.toContain('"due"');
			const h = await appHarness();
			const r = h.app.data.previewImport(backup);
			if (!r.ok) throw new Error(r.message);
			await h.app.data[how](r.preview);
			await h.app.recurrence.setRepeat(task.id, { ...nine, time: "18:00" });
			expect(h.app.store.state.tasks.get(`${task.id}-${TODAY}`)?.scheduled).toEqual({ kind: "datetime", local: `${TODAY}T09:00`, tz: "Europe/Berlin" });
		});

		it.each([
			["the backup's", "2026-10-02T09:00:00.000Z", "backup.ics"],
			["ours", "2026-09-30T09:00:00.000Z", "here.ics"],
		])("a merge takes the newer calendar link of a task: %s", async (_name, modifiedAt, event) => {
			const h = await appHarness();
			h.setCalendarLinks([makeCalendarLink("t1", { event: "backup.ics", modifiedAt })]);
			const backup = h.app.data.exportJson();
			h.setCalendarLinks([makeCalendarLink("t1", { event: "here.ics" }), makeCalendarLink("t2")]);
			const r = h.app.data.previewImport(backup);
			if (!r.ok) throw new Error(r.message);
			await h.app.data.importMerge(r.preview);
			expect([...load(h.dbText()).calendarLinks.values()].map((l) => l.event)).toEqual([event, "t2.ics"]);
		});

		it("#37: after a restore of an older backup, a merge still takes the calendar link that was made later", async () => {
			const h = await appHarness();
			h.setCalendarLinks([makeCalendarLink("t1", { event: "older.ics", modifiedAt: "2026-09-01T09:00:00.000Z" })]);
			await h.store.snapshot("pre-sync");
			const older = (await h.store.listSnapshots()).find((b) => b.path.includes("/pre-sync-"));
			h.setCalendarLinks([makeCalendarLink("t1", { event: "newer.ics", modifiedAt: "2026-09-20T09:00:00.000Z" })]);
			const newer = h.app.data.exportJson();
			await h.app.store.restoreSnapshot(older!.path);
			expect(h.app.store.state.calendarLinks.get("c-1:t1")?.event).toBe("older.ics");
			const r = h.app.data.previewImport(newer);
			if (!r.ok) throw new Error(r.message);
			await h.app.data.importMerge(r.preview);
			expect(h.app.store.state.calendarLinks.get("c-1:t1")?.event).toBe("newer.ics");
		});

		/** A task with a date, and a link that knows what its event said, with a send still open. */
		const calendarTask = (id: string) => makeTask(id, { title: "Call the bank", scheduled: day("2026-10-12") });
		const knownLink = (taskId: string, patch: Partial<CalendarLink> = {}) => {
			const base = syncedValues(calendarTask(taskId));
			return makeCalendarLink(taskId, { etag: "e1", base, sent: { ...base, mark: "2026-09-30T07:58:00.123Z" }, ...patch });
		};
		const forgotten = ({ sent: _sent, ...link }: CalendarLink): CalendarLink => ({ ...link, etag: null, base: {} });

		it("#37: a merge keeps what the links that were here know, and forgets it in the links that come from the backup", async () => {
			const later = "2026-10-01T09:30:00.000Z";
			const source = await appHarness();
			source.addTask(calendarTask("brought"));
			const newer = knownLink("replaced", { event: "newer.ics", modifiedAt: later });
			source.setCalendarLinks([knownLink("kept", { event: "older.ics", modifiedAt: "2026-09-01T09:00:00.000Z" }), knownLink("brought"), newer]);
			const h = await appHarness();
			h.setCalendarLinks([knownLink("kept"), knownLink("replaced")]);
			const r = h.app.data.previewImport(source.app.data.exportJson());
			if (!r.ok) throw new Error(r.message);
			await h.app.data.importMerge(r.preview);

			const links = h.app.store.state.calendarLinks;
			expect(links.get("c-1:kept")).toEqual(knownLink("kept"));
			expect(links.get("c-1:brought")).toEqual(forgotten(knownLink("brought")));
			expect(links.get("c-1:replaced")).toEqual(forgotten(newer));
			expect(load(h.dbText()).calendarLinks).toEqual(links);
			// Its event may be deleted since: the date it came with is never cleared for that.
			const link = links.get("c-1:brought")!;
			const action = decide({ taskId: "brought", task: h.app.store.state.tasks.get("brought")!, link, event: { state: "gone" }, zone: "Europe/Berlin", now: later });
			expect(action.kind).toBe("create");
		});

		it("#37: Replace all and a restore forget what a link knew, also when the backup holds the very same link", async () => {
			const h = await appHarness();
			h.setCalendarLinks([knownLink("t1")]);
			await h.store.snapshot("pre-sync");
			const same = (await h.store.listSnapshots()).find((b) => b.path.includes("/pre-sync-"))!;
			const r = h.app.data.previewImport(h.app.data.exportJson());
			if (!r.ok) throw new Error(r.message);
			await h.app.data.importReplace(r.preview);
			expect(h.app.store.state.calendarLinks.get("c-1:t1")).toEqual(forgotten(knownLink("t1")));
			h.setCalendarLinks([knownLink("t1")]);
			await h.app.store.restoreSnapshot(same.path);
			expect(h.app.store.state.calendarLinks.get("c-1:t1")).toEqual(forgotten(knownLink("t1")));
		});

		it.each<[name: string, backup: string, replace: (h: AppHarness, text: string) => Promise<void>]>([
			[
				"Replace all",
				"pre-import",
				async (h, text) => {
					const r = h.app.data.previewImport(text);
					if (!r.ok) throw new Error(r.message);
					await h.app.data.importReplace(r.preview);
				},
			],
			[
				"Restore",
				"pre-restore",
				async (h, text) => {
					const path = `${BACKUP_ROOT}/db-1/snapshots/daily-20260930T080000000Z.cpbase`;
					h.fs.files.set(path, text);
					await h.store.restoreSnapshot(path);
				},
			],
		])("%s with a backup from before calendar links drops them after a backup of them, and the file stays at schema 10", async (_name, kind, replace) => {
			const h = await appHarness();
			const old = h.app.data.exportJson();
			h.setCalendarLinks([makeCalendarLink("t1")]);
			await h.saveNow();
			await replace(h, old);
			expect(load(h.dbText())).toMatchObject({ meta: { schemaVersion: 10 }, calendarLinks: new Map() });
			const kept = (await h.fs.list(`${BACKUP_ROOT}/db-1/snapshots`)).filter((p) => p.includes(`/${kind}-`));
			expect(kept.map((p) => [...load(h.fs.files.get(p)!).calendarLinks.keys()])).toEqual([["c-1:t1"]]);
		});

		it("merge: a deletion newer than the last edit wins over the live copy", async () => {
			const h = await appHarness();
			const a = (await h.app.tasks.create({ title: "A" })).task;
			const before = loadText(h.app.data.exportJson(), "x", CALENDAR);
			h.clock.advance(1000);
			await h.app.tasks.delete(a.id);
			if (before.kind !== "ok") throw new Error("load");
			const merged = mergeCollections(h.app.store.state, before.data, h.app.store.now());
			expect(merged.tasks.has(a.id)).toBe(false);
			expect(merged.trash.size).toBe(1);
		});

		it("#104: merge keeps one section per name: a section deleted and created again here takes the backup's tasks", async () => {
			const h = await appHarness();
			const work = await h.app.categories.create("Work", "💼");
			const old = await h.app.sections.create(work.id, "Doing");
			const kept = (await h.app.tasks.create({ title: "Kept", categoryId: work.id, sectionId: old.id })).task;
			const purged = (await h.app.tasks.create({ title: "Purged", categoryId: work.id, sectionId: old.id })).task;
			const backup = h.app.data.exportJson();
			h.clock.advance(1000);
			await h.app.tasks.delete(purged.id);
			await h.app.tasks.emptyTrash();
			await h.app.sections.delete(old.id);
			const doing = await h.app.sections.create(work.id, "doing");

			const preview = h.app.data.previewImport(backup);
			if (!preview.ok) throw new Error(preview.message);
			expect(preview.preview.changes.some((c) => c.collection === "sections")).toBe(false);
			await h.app.data.importMerge(preview.preview);
			const sections = [...h.app.store.state.sections.values()].filter((s) => s.categoryId === work.id);
			expect(sections.map((s) => s.id)).toEqual([doing.id]);
			expect(h.app.store.state.tasks.get(purged.id)?.sectionId).toBe(doing.id);
			// The newer local edit (moved to No section when Doing was deleted) still wins.
			expect(h.app.store.state.tasks.get(kept.id)?.sectionId).toBeNull();
		});
	});

	describe("import: the preview is what gets applied", () => {
		/** A backup with task Z in Trash, deleted at 11:00. */
		function backupWithTrashedZ(): string {
			const z = makeTask("z1", { title: "Zed", modifiedAt: "2026-10-01T09:00:00.000Z" });
			const data = load(emptyDbText());
			const trash = new Map(data.trash);
			trash.set("b1", { batchId: "b1", deletedAt: "2026-10-01T11:00:00.000Z", tasks: [z] });
			return serializeDb({ ...data, trash });
		}

		/** Another device's write with Z live (an older edit), silently reloaded. */
		async function remoteWriteWithZLive(h: AppHarness): Promise<void> {
			const z = makeTask("z1", { title: "Zed", modifiedAt: "2026-10-01T09:00:00.000Z" });
			h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, z).next, "r-remote00001"));
			await h.store.handleExternalChange();
			expect(h.app.store.state.tasks.has("z1")).toBe(true);
		}

		it("merge refuses when the database changed after the preview; a new preview lists the change", async () => {
			const h = await appHarness();
			const pv = h.app.data.previewImport(backupWithTrashedZ());
			if (!pv.ok) throw new Error(pv.message);
			expect(pv.preview.changes.map((c) => `${c.kind} ${c.collection} ${c.id}`)).toEqual(["add trash b1"]);

			await remoteWriteWithZLive(h);
			await expect(h.app.data.importMerge(pv.preview)).rejects.toMatchObject({
				code: "StalePreview",
				message: "The database changed since the preview. Review the import again.",
			});
			// Nothing was applied: Z is still live, no Trash entry was added.
			expect(h.app.store.state.tasks.has("z1")).toBe(true);
			expect(h.app.store.state.trash.size).toBe(0);

			const again = h.app.data.previewImport(backupWithTrashedZ());
			if (!again.ok) throw new Error(again.message);
			expect(again.preview.changes.find((c) => c.id === "z1")).toMatchObject({ kind: "remove", label: "Zed (moved to Trash)" });
			await h.app.data.importMerge(again.preview);
			expect(h.app.store.state.tasks.has("z1")).toBe(false);
		});

		it("replace refuses when a local command changed the database after the preview", async () => {
			const h = await appHarness();
			const pv = h.app.data.previewImport(backupWithTrashedZ());
			if (!pv.ok) throw new Error(pv.message);
			const { task } = await h.app.tasks.create({ title: "Made while the preview was open" });
			await expect(h.app.data.importReplace(pv.preview)).rejects.toMatchObject({ code: "StalePreview" });
			expect(h.app.store.state.tasks.has(task.id)).toBe(true);
		});

		it("a save between preview and confirm does not make the preview stale", async () => {
			const h = await appHarness();
			await h.app.tasks.create({ title: "Pending save" });
			const pv = h.app.data.previewImport(backupWithTrashedZ());
			if (!pv.ok) throw new Error(pv.message);
			await h.saveNow(); // new revision in meta, same records
			await h.app.data.importMerge(pv.preview);
			expect(h.app.store.state.trash.has("b1")).toBe(true);
		});
	});

	describe("import: TickTick sync links merge by ID", () => {
		const link = (kind: SyncLink["kind"], logwellId: string, ttId: string, modifiedAt: string): SyncLink => ({
			kind,
			logwellId,
			ttId,
			ttProjectId: kind === "list" ? null : "p-1",
			etag: null,
			base: {},
			noteBySync: false,
			lastPulledAt: null,
			modifiedAt,
		});
		const OLD = "2026-10-05T08:00:00.000Z";
		const NEW = "2026-10-05T09:00:00.000Z";

		it("the newer modifiedAt wins either way, a backup-only link is added, and orphaned links survive the merge", async () => {
			const h = await appHarness();
			const a = (await h.app.tasks.create({ title: "A" })).task;
			const b = (await h.app.tasks.create({ title: "B" })).task;
			const exported = h.app.data.exportJson();
			// Local: task:A is older than the backup's, list:inbox newer; an orphan only here.
			await h.app.store.run("Local links", (tx) => {
				tx.put("syncLinks", link("task", a.id, "tt-a-local", OLD));
				tx.put("syncLinks", link("list", "inbox", "p-inbox-local", NEW));
				tx.put("syncLinks", link("task", "ghost-local", "tt-ghost-local", OLD));
			});
			// Backup: task:A newer, list:inbox older, task:B only here, and an orphan only here.
			const data = load(exported);
			const backupLinks = new Map<string, SyncLink>([
				[`task:${a.id}`, link("task", a.id, "tt-a-backup", NEW)],
				["list:inbox", link("list", "inbox", "p-inbox-backup", OLD)],
				[`task:${b.id}`, link("task", b.id, "tt-b-backup", OLD)],
				["task:ghost-backup", link("task", "ghost-backup", "tt-ghost-backup", OLD)],
			]);
			const backup = serializeDb({ ...data, syncLinks: backupLinks });

			const pv = h.app.data.previewImport(backup);
			if (!pv.ok) throw new Error(pv.message);
			const linkChanges = pv.preview.changes.filter((c) => c.collection === "syncLinks").map((c) => [c.kind, c.id]);
			expect(linkChanges).toEqual(
				expect.arrayContaining([
					["overwrite", `task:${a.id}`],
					["add", `task:${b.id}`],
					["add", "task:ghost-backup"],
				]),
			);
			expect(linkChanges).toHaveLength(3);
			await h.app.data.importMerge(pv.preview);

			const links = h.app.store.state.syncLinks;
			expect(links.get(`task:${a.id}`)?.ttId).toBe("tt-a-backup");
			expect(links.get("list:inbox")?.ttId).toBe("p-inbox-local");
			expect(links.get(`task:${b.id}`)?.ttId).toBe("tt-b-backup");
			expect(links.get("task:ghost-local")?.ttId).toBe("tt-ghost-local");
			expect(links.get("task:ghost-backup")?.ttId).toBe("tt-ghost-backup");
			expect(links.size).toBe(5);
			// Saved as merged.
			await h.saveNow();
			expect(load(h.dbText()).syncLinks.size).toBe(5);
		});
	});
});

// Known limitation: merge by ID compares records by their timestamp and never
// removes what only the other side lacks, so a removal is not carried by a merge. A task purged from Trash
// comes back from an older backup, a completed day of a repeat too. There are no tombstones; this test pins
// the behavior so a later change is deliberate.

describe("merge import and removed records", () => {
	it("an older backup brings back a purged task and a purged completed day of a repeating task", async () => {
		const h = await appHarness({ now: "2026-10-05T10:00:00.000Z" });
		const t = (await h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-10-05" }, repeat: { rule: rule() } })).task;
		const gone = (await h.app.tasks.create({ title: "Gone" })).task;
		await h.app.tasks.complete(t.id);
		const backup = h.app.data.exportJson();

		const done = [...h.app.store.state.tasks.values()].find((x) => x.repeatOf?.taskId === t.id)!;
		await h.app.tasks.delete(done.id);
		await h.app.tasks.delete(gone.id);
		await h.app.tasks.emptyTrash();
		expect(h.app.store.state.tasks.has(done.id)).toBe(false);
		expect(h.app.store.state.tasks.has(gone.id)).toBe(false);

		const result = h.app.data.previewImport(backup);
		if (!result.ok) throw new Error(result.message);
		await h.app.data.importMerge(result.preview);
		expect(h.app.store.state.tasks.get(done.id)).toEqual(done);
		expect(h.app.store.state.tasks.has(gone.id)).toBe(true);
	});
});

// The import check against a queued external change, and routing the
// Data section's restore and conflict actions through the command queue.

describe("the import's stale-preview check runs where the replacement runs", () => {
	async function previewWithExternalChange(mode: "merge" | "replace") {
		const h = await appHarness();
		const backup = serializeDb(withTask(load(emptyDbText()), makeTask("imp")).next);
		const pv = h.app.data.previewImport(backup);
		if (!pv.ok) throw new Error(pv.message);
		// The modify event for another device's write is queued in the store just
		// before the user confirms.
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("remote")).next, "r-remote000001"));
		const ext = h.store.handleExternalChange();
		const confirm = mode === "merge" ? h.app.data.importMerge(pv.preview) : h.app.data.importReplace(pv.preview);
		const [, outcome] = await Promise.allSettled([ext, confirm]);
		await drainPromises();
		return { h, outcome };
	}

	for (const mode of ["merge", "replace"] as const) {
		it(`${mode}: refuses with StalePreview and keeps the external change`, async () => {
			const { h, outcome } = await previewWithExternalChange(mode);
			expect(outcome.status).toBe("rejected");
			expect((outcome as PromiseRejectedResult).reason).toMatchObject({ code: "StalePreview" });
			expect([...h.app.store.state.tasks.keys()]).toEqual(["remote"]);
			expect([...load(h.dbText()).tasks.keys()]).toEqual(["remote"]);
		});
	}

	it("a refused import writes no backup snapshot and leaves the store usable", async () => {
		const { h } = await previewWithExternalChange("merge");
		expect((await h.store.listSnapshots()).filter((s) => s.kind === "pre-import")).toHaveLength(0);
		await h.app.tasks.create({ title: "still works" });
		await h.store.flush();
		expect([...load(h.dbText()).tasks.values()].map((t) => t.title).sort()).toEqual(["Task remote", "still works"]);
	});
});

describe("Data section actions run on the command queue", () => {
	it("restoreSnapshot: a command issued right after runs on the restored state and is kept", async () => {
		const h = await appHarness();
		await h.app.tasks.create({ title: "old" });
		await h.store.flush();
		const [snap] = await h.store.listSnapshots();
		const changed: string[] = [];
		h.app.store.bus.on("changed", (e) => changed.push(e.label));
		const restore = h.app.store.restoreSnapshot(snap!.path);
		const create = h.app.tasks.create({ title: "after" });
		await Promise.all([restore, create]);
		await h.store.flush();
		expect([...load(h.dbText()).tasks.values()].map((t) => t.title)).toEqual(["after"]);
		expect(changed[0]).toBe("Reload");
	});

	it("restoreSnapshot clears the undo history", async () => {
		const h = await appHarness();
		await h.app.tasks.create({ title: "x" });
		await h.store.flush();
		const [snap] = await h.store.listSnapshots();
		expect(h.app.store.canUndo).toBe(true);
		await h.app.store.restoreSnapshot(snap!.path);
		expect(h.app.store.canUndo).toBe(false);
	});

	it("keepMine and keepTheirs resolve the conflict copy and notify status", async () => {
		const h = await appHarness();
		await h.app.tasks.create({ title: "mine" });
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-other0000001"));
		await h.store.handleExternalChange();
		const [c1] = await h.store.listConflicts();
		expect(c1).toBeDefined();
		let statuses = 0;
		h.app.store.bus.on("status", () => statuses++);
		await h.app.store.keepMine(c1!.path);
		expect([...h.app.store.state.tasks.values()].map((t) => t.title)).toEqual(["mine"]);
		expect(await h.store.listConflicts()).toHaveLength(0);
		expect(statuses).toBeGreaterThan(0);

		await h.app.tasks.create({ title: "more" });
		h.fs.files.set(DB_PATH, descendant(h.dbText(), (d) => withTask(d, makeTask("theirs2")).next, "r-other0000002"));
		await h.store.handleExternalChange();
		const [c2] = await h.store.listConflicts();
		await h.app.store.keepTheirs(c2!.path);
		expect(await h.store.listConflicts()).toHaveLength(0);
	});

	/** An open app with one waiting conflict copy (its task is "mine", the loaded version's "Task theirs") and one command to undo. */
	async function withConflict() {
		const h = await appHarness();
		await h.app.tasks.create({ title: "mine" });
		h.fs.files.set(DB_PATH, descendant(emptyDbText(), (d) => withTask(d, makeTask("theirs")).next, "r-other0000001"));
		await h.store.handleExternalChange();
		h.app.store.notifyReloaded();
		await h.app.tasks.create({ title: "since" });
		await h.store.flush();
		const [copy] = await h.store.listConflicts();
		const events: string[] = [];
		h.app.store.bus.on("changed", (e) => events.push(e.label));
		h.app.store.bus.on("status", () => events.push("status"));
		expect(h.app.store.canUndo).toBe(true);
		return { h, path: copy!.path, events, titles: () => [...h.app.store.state.tasks.values()].map((t) => t.title) };
	}

	it.each<{ name: string; lock: (h: AppHarness, path: string) => void }>([
		{
			name: "the handled copy cannot be written",
			lock: (h) => h.fs.failNextWrite((p) => p.includes("/resolved/")),
		},
		{
			name: "the waiting copy cannot be removed",
			lock: (h, path) => {
				const remove = h.fs.remove.bind(h.fs);
				h.fs.remove = async (p) => {
					if (p === path) throw new Error("Injected write fault");
					await remove(p);
				};
			},
		},
	])("#250: Keep mine tells the views and clears Undo when $name, and the error surfaces", async ({ lock }) => {
		const { h, path, events, titles } = await withConflict();
		lock(h, path);
		await expect(h.app.store.keepMine(path)).rejects.toThrow("Injected write fault");
		expect(titles()).toEqual(["mine"]);
		expect(events).toContain(RELOAD_LABEL);
		expect(h.app.store.canUndo).toBe(false);
		expect((await h.store.listConflicts()).map((c) => c.path)).toEqual([path]);
	});

	it("#250: Keep mine that is refused before anything is replaced tells nobody and keeps Undo", async () => {
		const { h, path, events, titles } = await withConflict();
		h.fs.failNextWrite((p) => p.includes("/pre-restore-"));
		await expect(h.app.store.keepMine(path)).rejects.toThrow("Injected write fault");
		expect(titles()).toEqual(["Task theirs", "since"]);
		expect(events).toEqual([]);
		expect(h.app.store.canUndo).toBe(true);
		expect((await h.store.listConflicts()).map((c) => c.path)).toEqual([path]);
	});

	it.each<{ name: string; handle: (h: AppHarness, path: string) => Promise<void> }>([
		{ name: "Keep mine", handle: (h, path) => h.app.store.keepMine(path) },
		{ name: "Keep theirs", handle: (h, path) => h.app.store.keepTheirs(path) },
	])("#250: a trim that fails does not reject $name, and the next handled copy trims again", async ({ handle }) => {
		const h = await appHarness();
		const dir = `${BACKUP_ROOT}/db-1/conflicts`;
		const handled = () => h.fs.list(`${dir}/resolved`);
		for (let i = 10; i < 22; i++) h.fs.files.set(`${dir}/resolved/202609${i}T080000000Z-r-${i}.cpbase`, "x");
		const copy = (revision: string) => h.store.backupStore!.writeConflict(emptyDbText("db-1", revision), revision);

		const remove = h.fs.remove.bind(h.fs);
		h.fs.remove = async (path) => {
			if (path.includes("/resolved/")) throw new Error("file busy");
			await remove(path);
		};
		await handle(h, await copy("r-first"));
		expect(await h.store.listConflicts()).toEqual([]);
		expect(await handled()).toHaveLength(13);

		h.fs.remove = remove;
		h.clock.advance(1000);
		await handle(h, await copy("r-second"));
		expect(await handled()).toHaveLength(10);
		expect((await handled()).slice(-2).map((p) => /r-(first|second)/.exec(p)?.[1])).toEqual(["first", "second"]);
	});

	it("restoreRecovered writes the recovered state and notifies", async () => {
		const h = await appHarness();
		await h.app.tasks.create({ title: "kept" });
		await h.store.flush();
		h.fs.files.set(DB_PATH, "<<<<<<< HEAD\nbroken\n");
		await h.store.handleExternalChange();
		expect(h.app.store.readOnlyState?.reason).toBe("damaged");
		await h.app.store.restoreRecovered();
		expect(h.app.store.readOnlyState).toBeNull();
		expect([...load(h.dbText()).tasks.values()].map((t) => t.title)).toEqual(["kept"]);
	});
});
