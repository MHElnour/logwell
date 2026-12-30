import { describe, expect, it } from "vitest";
import { csvField, exportFolderName, toCsv } from "../../src/app/DataService";
import { isDomainError } from "../../src/domain/errors";
import type { RepeatRule } from "../../src/domain/types";
import { movedDate, rule } from "../domain/recurrence-fixtures";
import { makeReadOnly, appHarness, type AppHarness, storeOverride } from "./harness";
import { csvValues } from "../../e2e-tests/limits/csv";
import { useOldSeries } from "./old-series";

// One CSV per entity, RFC 4180, UTF-8 with a BOM.

describe("CSV writing", () => {
	it("quotes fields with a comma, a quote, CR or LF and doubles the quotes", () => {
		expect(csvField("plain")).toBe("plain");
		expect(csvField("a,b")).toBe('"a,b"');
		expect(csvField('say "hi"')).toBe('"say ""hi"""');
		expect(csvField("two\nlines")).toBe('"two\nlines"');
		expect(csvField("cr\rhere")).toBe('"cr\rhere"');
		expect(csvField("")).toBe("");
		expect(csvField(" spaced ")).toBe(" spaced ");
	});

	it("neutralizes cells a spreadsheet would read as a formula (CSV injection), but leaves numbers alone", () => {
		expect(csvField("=SUM(A1)")).toBe("'=SUM(A1)");
		expect(csvField("+1 call")).toBe("'+1 call");
		expect(csvField("@mention")).toBe("'@mention");
		expect(csvField("-cmd")).toBe("'-cmd");
		expect(csvField("\tTab")).toBe("'\tTab");
		expect(csvField("=a,b")).toBe('"\'=a,b"');
		expect(csvField("-5")).toBe("-5");
		expect(csvField("-0.5")).toBe("-0.5");
		expect(csvField("a=b")).toBe("a=b");
	});

	it("starts with a UTF-8 byte order mark, then the header, with CRLF line ends", () => {
		const text = toCsv(["a", "b"], [["1", "x,y"], ["2", ""]]);
		expect(text.charCodeAt(0)).toBe(0xfeff);
		expect(text.slice(1)).toBe('a,b\r\n1,"x,y"\r\n2,\r\n');
		expect(Buffer.from(text, "utf8").subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
	});

	it("names the export folder by the local time in the zone", () => {
		expect(exportFolderName(new Date("2026-10-05T12:34:00.000Z"), "Europe/Berlin")).toBe("Logwell export 2026-10-05 1434");
		expect(exportFolderName(new Date("2026-10-05T23:30:00.000Z"), "Asia/Tokyo")).toBe("Logwell export 2026-10-06 0830");
		expect(exportFolderName(new Date("2026-10-05T12:34:00.000Z"), "Not/AZone")).toMatch(/^Logwell export \d{4}-\d{2}-\d{2} \d{4}$/);
	});
});

async function populated(): Promise<AppHarness> {
	const h = await appHarness({ now: "2026-10-05T10:00:00.000Z" });
	const list = await h.app.categories.create('Work, "big"');
	await h.app.sections.create(list.id, "Doing");
	await h.app.tags.create("Home");
	const plain = (await h.app.tasks.create({ title: "Buy milk, eggs", categoryId: list.id, tagKeys: ["home"], scheduled: { kind: "datetime", local: "2026-10-06T09:00", tz: "Europe/Berlin" }, deadline: { kind: "date", date: "2026-10-09" } })).task;
	expect(plain.deadline).not.toBeNull();
	await h.app.tasks.create({ title: "Say \"hi\"\nnow" });
	const rep = (await h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule({ freq: "weekly", weekdays: ["MO", "FR"] }) } })).task;
	await h.app.tasks.complete(rep.id);
	await h.app.recurrence.skip(rep.id);
	return h;
}

describe("DataService.exportCsv", () => {
	useOldSeries();

	it("writes one file per entity, in a fixed order, each with a BOM and a header row", async () => {
		const h = await populated();
		const files = h.app.data.exportCsv(h.app.queryContext());
		expect(files.map((f) => f.name)).toEqual(["tasks.csv", "lists.csv", "sections.csv", "tags.csv", "occurrences.csv", "focus-sessions.csv", "habits.csv", "check-ins.csv"]);
		for (const f of files) {
			expect(f.content.charCodeAt(0)).toBe(0xfeff);
			expect(f.content.endsWith("\r\n")).toBe(true);
			expect(csvValues(f.content.slice(1))[0]!.length).toBeGreaterThan(2);
		}
	});

	it("TickTick sync links change no CSV file (they are sync bookkeeping, not content)", async () => {
		const h = await populated();
		const before = h.app.data.exportCsv(h.app.queryContext());
		const task = [...h.app.store.state.tasks.values()][0]!;
		await h.app.store.run("Add sync links", (tx) => {
			const at = "2026-10-05T10:00:00.000Z";
			tx.put("syncLinks", { kind: "task", logwellId: task.id, ttId: "tt-1", ttProjectId: "p-1", etag: "e1", base: { title: "ab12" }, noteBySync: false, lastPulledAt: null, modifiedAt: at });
			tx.put("syncLinks", { kind: "list", logwellId: task.categoryId, ttId: "p-1", ttProjectId: null, etag: null, base: {}, noteBySync: false, lastPulledAt: at, modifiedAt: at });
			tx.put("syncLinks", { kind: "task", logwellId: "orphan", ttId: "tt-2", ttProjectId: "p-1", etag: null, base: {}, noteBySync: false, lastPulledAt: null, modifiedAt: at });
		});
		expect(h.app.store.state.syncLinks.size).toBe(3);
		expect(h.app.data.exportCsv(h.app.queryContext())).toEqual(before);
	});

	it("tasks.csv has one row per task with the documented columns, quoted values reading back exactly", async () => {
		const h = await populated();
		const rows = csvValues(h.app.data.exportCsv(h.app.queryContext()).find((f) => f.name === "tasks.csv")!.content.slice(1));
		const [header, ...body] = rows;
		expect(header).toEqual([
			"id", "title", "list", "section", "tags", "parentId", "scheduled", "scheduledTz", "deadline", "deadlineTz", "plannedDurationMin", "urgent", "important", "priority", "status", "completedAt", "repeat", "repeatJson", "nextOccurrence", "sortKey", "createdAt", "modifiedAt", "note",
		]);
		expect(body).toHaveLength(3);
		for (const r of body) expect(r).toHaveLength(header!.length);
		const col = (r: string[], name: string) => r[header!.indexOf(name)];
		const milk = body.find((r) => col(r, "title") === "Buy milk, eggs")!;
		expect(col(milk, "list")).toBe('Work, "big"');
		expect(col(milk, "tags")).toBe("Home");
		expect(col(milk, "scheduled")).toBe("2026-10-06T09:00");
		expect(col(milk, "scheduledTz")).toBe("Europe/Berlin");
		expect(col(milk, "deadline")).toBe("2026-10-09");
		expect(col(milk, "urgent")).toBe("false");
		expect(col(milk, "status")).toBe("open");
		expect(col(milk, "repeat")).toBe("");
		expect(body.some((r) => col(r, "title") === 'Say "hi"\nnow')).toBe(true);
	});

	it("a repeating task: scheduled is empty, the rule is described and kept as JSON, the next occurrence is derived", async () => {
		const h = await populated();
		const rows = csvValues(h.app.data.exportCsv(h.app.queryContext()).find((f) => f.name === "tasks.csv")!.content.slice(1));
		const header = rows[0]!;
		const gym = rows.find((r) => r[header.indexOf("title")] === "Gym")!;
		const col = (name: string) => gym[header.indexOf(name)]!;
		expect(col("scheduled")).toBe("");
		expect(col("repeat")).toBe("every Mon, Fri");
		const json = JSON.parse(col("repeatJson")) as { anchor: string; versions: { rule: { weekdays: string[] } }[] };
		// Made on Thu Oct 1 for Mondays and Fridays: the series starts on the first of them, Fri Oct 2 (seriesAnchor).
		expect(json.anchor).toBe("2026-10-02");
		expect(json.versions[0]!.rule.weekdays).toEqual(["MO", "FR"]);
		// Done Oct 2 (Fri, the first), then Mon Oct 5 skipped.
		const records = h.app.store.state.occurrenceRecords.size;
		expect(records).toBeGreaterThan(0);
		expect(col("nextOccurrence")).toBe("2026-10-12");
	});

	it("occurrences.csv lists every record with its task title; the other entities are present", async () => {
		const h = await populated();
		const files = h.app.data.exportCsv(h.app.queryContext());
		const occ = csvValues(files.find((f) => f.name === "occurrences.csv")!.content.slice(1));
		expect(occ[0]).toEqual(["taskId", "task", "trashed", "occurrenceDate", "status", "resolvedAt", "auto", "completedOn", "note", "due", "dueTz"]);
		expect(occ.slice(1).map((r) => [r[1], r[2], r[3], r[4]])).toEqual([
			["Gym", "false", "2026-10-05", "done"],
			["Gym", "false", "2026-10-09", "skipped"],
		]);
		expect(csvValues(files.find((f) => f.name === "lists.csv")!.content.slice(1)).length).toBeGreaterThanOrEqual(3); // header, Inbox, Work
		expect(csvValues(files.find((f) => f.name === "sections.csv")!.content.slice(1)).slice(1)[0]![3]).toBe("Doing");
		expect(csvValues(files.find((f) => f.name === "tags.csv")!.content.slice(1)).slice(1)[0]![1]).toBe("Home");
	});

	it("occurrences.csv keeps the rows of a series in the Trash, with its title from the trash entry and trashed true", async () => {
		const h = await populated();
		const gym = [...h.app.store.state.tasks.values()].find((t) => t.title === "Gym")!;
		await h.app.tasks.delete(gym.id);
		const occ = csvValues(h.app.data.exportCsv(h.app.queryContext()).find((f) => f.name === "occurrences.csv")!.content.slice(1));
		expect(occ.slice(1).map((r) => [r[1], r[2], r[3], r[4]])).toEqual([
			["Gym", "true", "2026-10-05", "done"],
			["Gym", "true", "2026-10-09", "skipped"],
		]);
	});

	it("#221: the note column is a done or skipped day's own note, and in tasks.csv the note of the current day", async () => {
		const h = await appHarness({ now: "2026-10-05T10:00:00.000Z" });
		const { task } = await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-03" }, repeat: { rule: rule() } });
		await h.app.tasks.linkNote(task.id, "Saturday.md", "2026-10-03");
		await h.app.tasks.linkNote(task.id, "Monday.md", "2026-10-05");
		await h.app.recurrence.complete(task.id, "2026-10-03");
		await h.app.recurrence.skip(task.id, "2026-10-04");
		const files = h.app.data.exportCsv(h.app.queryContext());
		const column = (file: string, name: string) => {
			const [header, ...rows] = csvValues(files.find((f) => f.name === file)!.content.slice(1));
			return rows.map((r) => r[header!.indexOf(name)]);
		};
		expect(column("occurrences.csv", "occurrenceDate")).toEqual(["2026-10-03", "2026-10-04"]);
		expect(column("occurrences.csv", "note")).toEqual(["Saturday.md", ""]);
		expect(column("tasks.csv", "note")).toEqual(["Monday.md"]);
	});

	it("#13: due and dueTz are what a done or skipped date was due, moved or not, occurrenceDate stays its own date, and nextOccurrence is the day the current one is due", async () => {
		const h = await appHarness({ now: "2026-10-05T10:00:00.000Z" });
		const { task } = await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-03" }, repeat: { rule: rule({ interval: 2 }) } });
		await storeOverride(h, movedDate("2026-10-03", { kind: "datetime", local: "2026-10-04T18:30", tz: "Europe/Berlin" }, task.id));
		await h.app.recurrence.complete(task.id, "2026-10-03");
		await h.app.recurrence.skip(task.id, "2026-10-05");
		await storeOverride(h, movedDate("2026-10-07", "2026-10-08", task.id));
		const files = h.app.data.exportCsv(h.app.queryContext());
		const [header, ...rows] = csvValues(files.find((f) => f.name === "occurrences.csv")!.content.slice(1));
		expect(rows.map((r) => [r[header!.indexOf("occurrenceDate")], r[header!.indexOf("due")], r[header!.indexOf("dueTz")]])).toEqual([["2026-10-03", "2026-10-04T18:30", "Europe/Berlin"], ["2026-10-05", "2026-10-05", ""]]);
		const [names, row] = csvValues(files.find((f) => f.name === "tasks.csv")!.content.slice(1));
		expect(row![names!.indexOf("nextOccurrence")]).toBe("2026-10-08");
	});

	it("#264: nextOccurrence is the date that is current today in the display zone, not in UTC", async () => {
		// 22:30 UTC on Oct 5 is already Oct 6 in Berlin: the date of Oct 5 was missed.
		const h = await appHarness({ now: "2026-10-05T22:30:00.000Z" });
		await h.app.tasks.create({ title: "Water", scheduled: { kind: "date", date: "2026-10-01" }, repeat: { rule: rule() } });
		const [header, row] = csvValues(h.app.data.exportCsv(h.app.queryContext()).find((f) => f.name === "tasks.csv")!.content.slice(1));
		expect(row![header!.indexOf("nextOccurrence")]).toBe("2026-10-06");
	});

	it("exports focus sessions, habits and check-ins", async () => {
		const h = await populated();
		const habit = await h.app.habits.create({
			name: "Read, daily",
			icon: null,
			color: null,
			timeOfDay: "evening",
			reminder: null,
			goal: { type: "binary", target: 1, unit: null, period: "day" },
			schedule: { kind: "daily" },
		});
		await h.app.habits.toggle(habit.id, "2026-10-05", true);
		await h.app.store.run("Add session", (tx) => {
			tx.put("focusSessions", {
				id: "f1",
				deviceId: "d1",
				taskId: null,
				taskTitleSnapshot: "Deep, work",
				plannedSec: 1500,
				status: "completed",
				segments: [{ start: "2026-10-05T08:00:00.000Z", end: "2026-10-05T08:25:00.000Z" }],
				unobserved: [],
				splitFrom: null,
				startedAt: "2026-10-05T08:00:00.000Z",
				endedAt: "2026-10-05T08:25:00.000Z",
				finalizedAt: "2026-10-05T08:25:00.000Z",
			});
		});
		const files = h.app.data.exportCsv(h.app.queryContext());
		const habits = csvValues(files.find((f) => f.name === "habits.csv")!.content.slice(1));
		expect(habits[1]![1]).toBe("Read, daily");
		const checkins = csvValues(files.find((f) => f.name === "check-ins.csv")!.content.slice(1));
		expect(checkins).toHaveLength(2);
		expect(checkins[1]![2]).toBe("Read, daily");
		expect(checkins[1]![3]).toBe("2026-10-05");
		const focus = csvValues(files.find((f) => f.name === "focus-sessions.csv")!.content.slice(1));
		expect(focus[1]!.slice(0, 10)).toEqual(["f1", "d1", "", "Deep, work", "1500", "completed", "2026-10-05T08:00:00.000Z", "2026-10-05T08:25:00.000Z", "2026-10-05T08:25:00.000Z", "1500"]);
		expect(JSON.parse(focus[1]![14]!)).toHaveLength(1);
	});

	it("#311: rows that share a sort key, or a creation time, are in the order of their ids", async () => {
		const h = await populated();
		const habit = await h.app.habits.create({ name: "Read", icon: null, color: null, timeOfDay: "anytime", reminder: null, goal: { type: "binary", target: 1, unit: null, period: "day" }, schedule: { kind: "daily" } });
		const { tasks, categories, sections } = h.app.store.state;
		const first = <T>(records: ReadonlyMap<string, T>, i = 0) => [...records.values()][i]!;
		const shared = { createdAt: "2026-10-01T08:00:00.000Z", modifiedAt: "2026-10-01T08:00:00.000Z", sortKey: "V" };
		await h.app.store.run("Test setup", (tx) => {
			for (const id of ["c", "a", "b"]) {
				tx.put("tasks", { ...first(tasks), ...shared, id });
				tx.put("categories", { ...first(categories, 1), ...shared, id });
				tx.put("sections", { ...first(sections), ...shared, id });
				tx.put("habits", { ...habit, ...shared, id });
				tx.put("checkins", { id, habitId: habit.id, date: "2026-10-01", value: 1, note: null, createdAt: shared.createdAt, modifiedAt: shared.modifiedAt, deletedAt: null });
			}
		});
		const files = new Map(h.app.data.exportCsv(h.app.queryContext()).map((f) => [f.name, f.content]));
		for (const name of ["tasks.csv", "lists.csv", "sections.csv", "habits.csv", "check-ins.csv"]) {
			const ids = csvValues(files.get(name)!.slice(1)).map((row) => row[0]!);
			expect(ids.filter((id) => id.length === 1), name).toEqual(["a", "b", "c"]);
		}
	});

	it("is refused while the database is read-only", async () => {
		const h = await appHarness();
		await makeReadOnly(h);
		expect(() => h.app.data.exportCsv(h.app.queryContext())).toThrow(/read-only/);
		try {
			h.app.data.exportCsv(h.app.queryContext());
		} catch (err) {
			expect(isDomainError(err, "ReadOnly")).toBe(true);
		}
	});
});

describe("DataService.exportCsv of a task that keeps its own repeat", () => {
	it.each<[string, RepeatRule, string, string]>([
		["a weekday rule", rule({ freq: "weekly", weekdays: ["MO", "FR"] }), "2026-10-09", "every Mon, Fri"],
		["a yearly rule on February 29", rule({ freq: "yearly" }), "2028-02-29", "yearly on Feb 29"],
	])("%s: the rule is described and kept as JSON, scheduled and nextOccurrence are the date it is on", async (_name, r, from, words) => {
		const h = await appHarness({ now: "2026-10-05T10:00:00.000Z" });
		const { task } = await h.app.tasks.create({ title: "Gym", scheduled: { kind: "date", date: from } });
		await h.app.recurrence.makeRepeating(task.id, r);
		// Moved alone: the file shows where it is, the repeat keeps its own date.
		await h.app.tasks.update(task.id, { scheduled: { kind: "date", date: "2028-03-04" } });
		const rows = csvValues(h.app.data.exportCsv(h.app.queryContext()).find((f) => f.name === "tasks.csv")!.content.slice(1));
		const col = (name: string) => rows[1]![rows[0]!.indexOf(name)]!;
		expect([col("scheduled"), col("repeat"), col("nextOccurrence")]).toEqual(["2028-03-04", words, "2028-03-04"]);
		expect(JSON.parse(col("repeatJson"))).toEqual(h.app.store.state.tasks.get(task.id)!.repeat);
	});
});
