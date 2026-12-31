import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classify, judge, judged, slowestView, summarize } from "../../e2e-tests/limits/classify";
import { type Cell, formatCsv, parseCsv } from "../../e2e-tests/limits/csv";
import { deviceText } from "../../e2e-tests/limits/device";
import { EVERYTHING, generateDb } from "../../e2e-tests/limits/generate";
import { planFor } from "../../e2e-tests/limits/plan";
import { percentile } from "../perf/measure";
import { asSchema8, loadWithIssues } from "../persistence/fixtures";
import { compareBySortKey } from "../../src/domain/sortKey";
import { INBOX_ID } from "../../src/domain/types";
import { CURRENT_SCHEMA_VERSION, type DbData } from "../../src/persistence/schema";

// The limits harness (docs/development/performance.md): its generator must produce valid current-schema databases, and its CSV
// and result helpers must keep the matrix file intact. The e2e run itself is local only (e2e-tests/limits).

const TODAY = "2026-10-06";
const OPTS = { today: TODAY, zone: "Europe/Berlin", dbId: "limits-test-db" };
const NOW = "2026-10-06T08:00:00.000Z";

const load = (text: string) => loadWithIssues(text, NOW);

const matrixText = readFileSync(new URL("./limits-matrix.csv", import.meta.url), "utf8");
const matrix = parseCsv(matrixText);
const header = matrix[0]!.map((c) => c.v);
const col = (row: Cell[], name: string): string => row[header.indexOf(name)]!.v;
const rows = matrix.slice(1).map((r) => ({ dimension: col(r, "dimension"), step: Number(col(r, "step")), count: Number(col(r, "count")) }));

describe("limits matrix", () => {
	it("has 13 dimensions of 5 steps", () => {
		expect(rows).toHaveLength(65);
		expect(new Set(rows.map((r) => r.dimension)).size).toBe(13);
	});

	it("round-trips through the CSV helpers byte for byte", () => {
		expect(formatCsv(matrix)).toBe(matrixText);
	});

	it("has the percentile and repeat columns after render_ms, filled or empty in every row", () => {
		const added = ["open_p50", "open_p90", "save_p50", "save_p90", "render_p50", "render_p90", "repeats"];
		expect(header.slice(header.indexOf("render_ms") + 1, header.indexOf("ui_ok"))).toEqual(added);
		for (const row of matrix.slice(1)) {
			expect(row).toHaveLength(header.length);
			for (const name of added) expect(col(row, name)).toMatch(/^\d*$/);
		}
	});
});

describe("generateDb: every dimension at step 1 is a valid current-schema database", () => {
	for (const row of rows.filter((r) => r.step === 1)) {
		it(`${row.dimension} = ${row.count}`, () => {
			const g = generateDb(row.dimension, row.count, OPTS);
			const { data, issues } = load(g.text);
			expect(issues).toEqual([]);
			expect(data.meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
			expect(data.meta.dbId).toBe(OPTS.dbId);
			expect(g.sizeKb).toBeGreaterThan(0);
			// Every marker the harness clicks exists.
			expect(data.categories.get(g.markers.bigListId)?.name).toBe(g.markers.bigListName);
			// One task per repeat, 20 by default: open, on its own, and never one a step selects.
			const ids = g.markers.completeTaskIds;
			expect(ids.length).toBeGreaterThanOrEqual(20);
			expect(new Set(ids).size).toBe(ids.length);
			const parents = new Set([...data.tasks.values()].map((t) => t.parentId));
			const unfit = ids.filter((id) => {
				const t = data.tasks.get(id);
				return t === undefined || t.status !== "open" || t.parentId !== null || t.repeat !== null || parents.has(id) || id === g.markers.parentTaskId || id === g.markers.longTaskId;
			});
			expect(unfit).toEqual([]);
		});
	}
});

describe("generateDb: counts", () => {
	const count = (data: DbData, pred: (t: DbData["tasks"] extends ReadonlyMap<string, infer T> ? T : never) => boolean): number => [...data.tasks.values()].filter(pred).length;

	it("is deterministic for the same input and differs for another size", () => {
		expect(generateDb("tasks_total", 1000, OPTS).text).toBe(generateDb("tasks_total", 1000, OPTS).text);
		expect(generateDb("tasks_total", 1000, OPTS).text).not.toBe(generateDb("tasks_total", 1001, OPTS).text);
	});

	it("baseline is 500 tasks, 10 lists, 20 tags, 5 habits, 200 focus records", () => {
		// habits is the only dimension whose step 1 equals the baseline, and it also fixes the check-ins.
		const { data } = load(generateDb("habits", 5, OPTS).text);
		expect(data.tasks.size).toBe(500);
		expect([...data.categories.values()].filter((c) => !c.isInbox)).toHaveLength(10);
		expect(data.tags.size).toBe(20);
		expect(data.habits.size).toBe(5);
		expect(data.focusSessions.size).toBe(200);
		expect(data.checkins.size).toBe(5 * 60);
	});

	it("tasks_total sets the total, subtasks included", () => {
		const { data } = load(generateDb("tasks_total", 1000, OPTS).text);
		expect(data.tasks.size).toBe(1000);
		expect(count(data, (t) => t.parentId !== null)).toBeGreaterThan(0);
	});

	it("tasks_in_one_list puts N tasks in Big list on top of the baseline elsewhere", () => {
		const g = generateDb("tasks_in_one_list", 200, OPTS);
		const { data } = load(g.text);
		expect(count(data, (t) => t.categoryId === g.markers.bigListId)).toBe(200);
		expect(data.tasks.size).toBe(700);
	});

	it("lists makes N named lists", () => {
		const { data } = load(generateDb("lists", 50, OPTS).text);
		expect([...data.categories.values()].filter((c) => !c.isInbox)).toHaveLength(50);
		expect(data.tasks.size).toBe(500);
	});

	it("sections_per_list makes N sections in Big list, each used", () => {
		const g = generateDb("sections_per_list", 20, OPTS);
		const { data } = load(g.text);
		const sections = [...data.sections.values()].filter((s) => s.categoryId === g.markers.bigListId);
		expect(sections).toHaveLength(20);
		const used = new Set([...data.tasks.values()].map((t) => t.sectionId));
		for (const s of sections) expect(used.has(s.id)).toBe(true);
	});

	it("tags makes N tags, and tag_depth a chain of N levels", () => {
		expect(load(generateDb("tags", 100, OPTS).text).data.tags.size).toBe(100);
		const { data } = load(generateDb("tag_depth", 12, OPTS).text);
		const deepest = [...data.tags.keys()].sort((a, b) => b.split("/").length - a.split("/").length)[0]!;
		expect(deepest.split("/")).toHaveLength(12);
		expect(count(data, (t) => t.tagKeys.includes(deepest))).toBeGreaterThan(0);
	});

	it("subtasks_per_task gives one parent N subtasks", () => {
		const g = generateDb("subtasks_per_task", 50, OPTS);
		const { data } = load(g.text);
		expect(count(data, (t) => t.parentId === g.markers.parentTaskId!)).toBe(50);
		expect(data.tasks.get(g.markers.parentTaskId!)?.parentId).toBeNull();
	});

	it("repeating_tasks makes N repeating tasks with valid rules, some with completed days", () => {
		const { data } = load(generateDb("repeating_tasks", 100, OPTS).text);
		expect(count(data, (t) => t.repeat !== null)).toBe(100);
		expect(count(data, (t) => t.repeatOf !== undefined)).toBeGreaterThan(0);
	});

	it("calendar_month puts N timed tasks inside the current month", () => {
		const { data } = load(generateDb("calendar_month", 100, OPTS).text);
		const inMonth = count(data, (t) => t.scheduled?.kind === "datetime" && t.scheduled.local.startsWith("2026-10"));
		expect(inMonth).toBeGreaterThanOrEqual(100);
		expect(count(data, (t) => t.scheduled?.kind === "datetime" && t.scheduled.local.startsWith("2026-10") && t.completedAt !== null)).toBeLessThan(inMonth);
	});

	it("checkins and focus_sessions spread records over the past", () => {
		const c = load(generateDb("checkins", 1000, OPTS).text).data;
		expect(c.checkins.size).toBe(1000);
		const dates = [...c.checkins.values()].map((x) => x.date).sort();
		expect(dates[0]! < "2026-08-01").toBe(true);
		expect(dates[dates.length - 1]! <= TODAY).toBe(true);
		const f = load(generateDb("focus_sessions", 1000, OPTS).text).data;
		expect(f.focusSessions.size).toBe(1000);
		const days = new Set([...f.focusSessions.values()].map((s) => s.startedAt.slice(0, 10)));
		expect(days.size).toBeGreaterThan(30);
	});

	it("title_length adds one task with exactly N characters", () => {
		const g = generateDb("title_length", 10000, OPTS);
		const { data } = load(g.text);
		expect(data.tasks.get(g.markers.longTaskId!)?.title).toHaveLength(10000);
		expect(data.tasks.get(g.markers.longTaskId!)?.categoryId).toBe(INBOX_ID);
	});

	it("today, overdue and upcoming all have content", () => {
		const { data } = load(generateDb("tasks_total", 1000, OPTS).text);
		const on = (pred: (d: string) => boolean) => count(data, (t) => t.status === "open" && t.scheduled !== null && pred(t.scheduled.kind === "date" ? t.scheduled.date : t.scheduled.local.slice(0, 10)));
		expect(on((d) => d === TODAY)).toBeGreaterThan(10);
		expect(on((d) => d < TODAY)).toBeGreaterThan(10);
		expect(on((d) => d > TODAY)).toBeGreaterThan(10);
	});

	it.each([EVERYTHING.small, EVERYTHING.heavy])("everything of %i tasks is a valid database that holds what the profiler clicks", (total) => {
		const g = generateDb("everything", total, OPTS);
		const { data, issues } = load(g.text);
		expect(issues).toEqual([]);
		expect(count(data, (t) => t.repeatOf === undefined)).toBe(total);
		const edit = g.markers.edit!;
		const top = [...data.tasks.values()].filter((t) => t.categoryId === g.markers.bigListId && t.parentId === null).sort(compareBySortKey);
		expect(top.slice(0, 2).map((t) => t.id)).toEqual([edit.taskId, edit.repeatingId]);
		expect(data.tasks.get(edit.taskId)).toMatchObject({ status: "open", repeat: null, scheduled: null, deadline: null, tagKeys: [], priority: 0 });
		expect(data.tasks.get(edit.repeatingId)).toMatchObject({ status: "open", repeat: { rule: "FREQ=DAILY", start: { kind: "date", date: TODAY } } });
		expect(g.markers.completeTaskIds).not.toContain(edit.taskId);
		expect(g.markers.completeTaskIds).not.toContain(edit.repeatingId);
		expect(g.markers.completeTaskIds.length).toBeGreaterThan(50);
		expect(data.habits.get(edit.habitId)?.versions[0]).toMatchObject({ goal: { type: "binary" }, schedule: { kind: "daily" } });
		expect([...data.checkins.values()].filter((c) => c.habitId === edit.habitId && c.date === TODAY)).toEqual([]);
		expect(count(data, (t) => t.categoryId === edit.syncListId && t.status === "open" && t.parentId === null && t.repeat === null)).toBeGreaterThanOrEqual(100);
		expect(count(data, (t) => t.parentId === g.markers.parentTaskId!)).toBeGreaterThanOrEqual(5);
		expect(data.tags.get(g.markers.tagName.toLowerCase())?.displayName).toBe(g.markers.tagName);
	});

	it("everything at its heavy size is what performance.md says it is", () => {
		const g = generateDb("everything", EVERYTHING.heavy, OPTS);
		expect(g.summary).toMatchObject({ tasks: 50_000, lists: 100, tags: 200, habits: 20, checkins: 10_000, focusSessions: 5000 });
		const { data } = load(g.text);
		expect(count(data, (t) => t.parentId === g.markers.parentTaskId!)).toBe(100);
		expect(count(data, (t) => t.categoryId === g.markers.bigListId && t.parentId === null)).toBe(5000 + 3);
		expect(count(data, (t) => t.repeat !== null)).toBe(501);
		expect(count(data, (t) => t.scheduled?.kind === "datetime" && t.scheduled.local.startsWith("2026-10"))).toBeGreaterThan(600);
	});

	// A page that sorts by title is slower when many tasks share one, which is not how a real database looks.
	it("everything at its heavy size gives nearly every open task a title of its own", () => {
		const { data } = load(generateDb("everything", EVERYTHING.heavy, OPTS).text);
		const titles = [...data.tasks.values()].filter((t) => t.status === "open").map((t) => t.title);
		const uses = new Map<string, number>();
		for (const title of titles) uses.set(title, (uses.get(title) ?? 0) + 1);
		expect(titles.filter((title) => uses.get(title) === 1).length / titles.length).toBeGreaterThanOrEqual(0.95);
	});

	// The matrix compares its rows over time, so its databases must not change. One hash per dimension, over all its sizes,
	// of the text as schema 8 had it: that was the format when the results were measured. Its repeating tasks were stored in
	// another form, so those of `repeating_tasks` are the ones to measure next. Its focus records had a status that is gone
	// since; the generator writes `recovered` in its place, and nowhere else.
	it.each([
		["tasks_total", "1800ca85dc88d516"],
		["tasks_in_one_list", "2eb131bf1bb606ac"],
		["lists", "51c5c20359a5fcbc"],
		["sections_per_list", "6b1bdece5458a451"],
		["tags", "33efa78ef93a9258"],
		["tag_depth", "ba2ddf9a348a4ab8"],
		["subtasks_per_task", "a0cecf4e3f9296e4"],
		["repeating_tasks", "609299bb43072eb6"],
		["calendar_month", "7e37b9339db11fa6"],
		["habits", "96c27029dd4b25d4"],
		["checkins", "c14b4110e6d64aa5"],
		["focus_sessions", "26d7215be4b75ceb"],
		["title_length", "afe00e7f13abc19b"],
	])("the databases of %s are the ones the results in the matrix were measured with", (dimension, expected) => {
		const hash = createHash("sha256");
		for (const row of rows.filter((r) => r.dimension === dimension)) hash.update(asSchema8(generateDb(dimension, row.count, OPTS).text).replace('\n"habits":[', '\n"occurrenceRecords":[],\n"occurrenceOverrides":[],\n"habits":[').replaceAll('"status":"recovered"', '"status":"interrupted"'));
		expect(hash.digest("hex").slice(0, 16)).toBe(expected);
	});

	it("rejects an unknown dimension", () => {
		expect(() => generateDb("nope", 1, OPTS)).toThrow(/unknown dimension/i);
	});
});

describe("planFor", () => {
	it("counts every view its views_to_check names, the calendar week too", () => {
		const steps = planFor("Today, Upcoming, calendar week and month", generateDb("repeating_tasks", 100, OPTS));
		expect(steps.filter((s) => s.counted).map((s) => s.label)).toEqual(["Upcoming", "Today", "calendar week", "calendar month"]);
	});
});

describe("percentile", () => {
	// 20 values: 10, 20, ... 200.
	const twenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 10);

	it.each([
		["one value is every percentile", [7], 75, 7],
		["p50 of 20 values is the 10th smallest", twenty, 50, 100],
		["p75 of 20 values is the 15th smallest", twenty, 75, 150],
		["p90 of 20 values is the 18th smallest", twenty, 90, 180],
		["unsorted input is sorted by number", [100, 9, 30, 2], 75, 30],
		["an empty list gives 0", [], 75, 0],
	])("%s", (_name, values, p, expected) => {
		expect(percentile(values, p)).toBe(expected);
	});

	it("leaves the given list as it was", () => {
		const values = [3, 1, 2];
		percentile(values, 50);
		expect(values).toEqual([3, 1, 2]);
	});
});

describe("the repeats of a row", () => {
	const times = (n: number, ms: number) => Array<number>(n).fill(ms);

	it("summarizes as p50, p75 and p90, and a time never measured as nothing", () => {
		expect(summarize(Array.from({ length: 20 }, (_, i) => i + 1))).toEqual({ p50: 10, p75: 15, p90: 18 });
		expect(summarize([])).toBeNull();
	});

	it("a view with one very slow time does not win over a view that is slow every time", () => {
		const views = new Map([
			["Inbox", [...times(19, 40), 5000]],
			["Today", times(20, 120)],
			["Upcoming", times(20, 60)],
		]);
		expect(slowestView(views)).toEqual({ view: "Today", summary: { p50: 120, p75: 120, p90: 120 } });
	});

	it("works out each view on its own, never over all views together", () => {
		// Over both views together the 75th percentile would be 300, the 30th of 40 values; on its own "list" has 500.
		const views = new Map([
			["list", [...times(14, 10), ...times(6, 500)]],
			["board", times(20, 300)],
		]);
		expect(slowestView(views)).toEqual({ view: "list", summary: { p50: 10, p75: 500, p90: 500 } });
	});

	it("skips a view that was never measured", () => {
		expect(slowestView(new Map([["list", []], ["board", [5]]]))?.view).toBe("board");
		expect(slowestView(new Map([["list", []]]))).toBeNull();
		expect(slowestView(new Map())).toBeNull();
	});
});

describe("classify", () => {
	const m = (open_ms: number | null, save_ms: number | null, render_ms: number | null, failed = false) => classify({ open_ms, save_ms, render_ms, failed });
	const one = { open_ms: (v: number) => m(v, 10, 10), save_ms: (v: number) => m(10, v, 10), render_ms: (v: number) => m(10, 10, v) };

	it.each([
		["open_ms", 1000, "pass"],
		["open_ms", 1001, "slow"],
		["open_ms", 3000, "slow"],
		["open_ms", 3001, "broke"],
		["open_ms", 60_000, "broke"],
		["save_ms", 200, "pass"],
		["save_ms", 201, "slow"],
		["save_ms", 600, "slow"],
		["save_ms", 601, "broke"],
		["save_ms", 60_000, "broke"],
		["render_ms", 200, "pass"],
		["render_ms", 201, "slow"],
		["render_ms", 500, "slow"],
		["render_ms", 501, "broke"],
		["render_ms", 60_000, "broke"],
	] as const)("%s of %i is %s", (time, ms, result) => {
		expect(one[time](ms)).toBe(result);
	});

	it.each([
		[50, "pass"],
		[51, "slow"],
		[200, "slow"],
		[201, "broke"],
	] as const)("a stretch of %i ms without a reaction is %s", (ms, result) => {
		expect(judge(judged({ ms: 5000, stall: ms }), "smooth")).toBe(result);
	});

	it("is broke when any time is broke, whatever the others are", () => {
		expect(m(1001, 10, 501)).toBe("broke");
	});
	it("is broke on a failure, even with good times", () => {
		expect(m(10, 10, 10, true)).toBe("broke");
	});
	it("ignores a metric that was not measured", () => {
		expect(m(500, null, null)).toBe("pass");
	});
});

describe("the machine in the results", () => {
	it("is the processor and the memory in GB", () => {
		expect(deviceText()).toMatch(/^.+, \d+ GB$/);
	});
});
