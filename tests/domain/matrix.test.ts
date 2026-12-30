import { describe, expect, it } from "vitest";
import { matrixQuadrants, QUADRANT_ORDER, quadrantFlags } from "../../src/domain/matrix";
import { matchesTaskDate, type QueryContext } from "../../src/domain/queries";
import type { Task } from "../../src/domain/types";
import { day, timed } from "../persistence/fixtures";
import { movesOf } from "./recurrence-fixtures";

describe("matrix", () => {
	const ctx: QueryContext = { today: "2026-10-01", zone: "Europe/Berlin", upcomingDays: 7, weekStart: "MO", movesOf: movesOf() };

	function task(id: string, patch: Partial<Task> = {}): Task {
		return {
			id,
			title: `Task ${id}`,
			descriptionNote: null,
			categoryId: "inbox",
			tagKeys: [],
			parentId: null,
			sectionId: null,
			scheduled: null,
			deadline: null,
			plannedDurationMin: null,
			urgent: false,
			important: false,
			priority: 0,
			status: "open",
			completedAt: null,
			recurrence: null,
			repeat: null,
			sortKey: id,
			createdAt: "2026-09-01T09:00:00.000Z",
			modifiedAt: "2026-09-01T09:00:00.000Z",
			...patch,
		};
	}

	function run(tasks: Task[]) {
		const byId = new Map(tasks.map((t) => [t.id, t]));
		return matrixQuadrants(tasks, byId, ctx);
	}
	const ids = (groups: { id: string; entries: { task: Task }[] }[], group: string) =>
		groups.find((g) => g.id === group)?.entries.map((e) => e.task.id) ?? [];

	describe("quadrant order and flags", () => {
		it("lists I to IV and maps each to its flags", () => {
			expect(QUADRANT_ORDER).toEqual(["urgent-important", "important", "urgent", "neither"]);
			expect(quadrantFlags("urgent-important")).toEqual({ urgent: true, important: true });
			expect(quadrantFlags("important")).toEqual({ urgent: false, important: true });
			expect(quadrantFlags("urgent")).toEqual({ urgent: true, important: false });
			expect(quadrantFlags("neither")).toEqual({ urgent: false, important: false });
		});
	});

	describe("date groups", () => {
		const cases: [string, string | null, string][] = [
			["yesterday", "2026-09-30", "overdue"],
			["today", "2026-10-01", "today"],
			["today + 1", "2026-10-02", "next7"],
			["today + 6", "2026-10-07", "next7"],
			["today + 7", "2026-10-08", "later"],
			["no date", null, "nodate"],
		];
		for (const [name, date, group] of cases) {
			it(`${name} goes to ${group}`, () => {
				const q = run([task("a", { scheduled: date === null ? null : day(date) })]);
				expect(ids(q.neither, group)).toEqual(["a"]);
				expect(q.neither).toHaveLength(1);
			});
		}

		it("#335: day 6 ends Next 7 days and day 7 starts Later in every quadrant of one layout, by schedule or deadline", () => {
			const borders = (q: string, flags: Partial<Task>) => [
				task(`${q}-s6`, { ...flags, scheduled: day("2026-10-07") }),
				task(`${q}-s7`, { ...flags, scheduled: day("2026-10-08") }),
				task(`${q}-d6`, { ...flags, deadline: timed("2026-10-07T23:59") }),
				task(`${q}-d7`, { ...flags, deadline: timed("2026-10-08T00:00") }),
			];
			const out = run(QUADRANT_ORDER.flatMap((q) => borders(q, quadrantFlags(q))));
			for (const q of QUADRANT_ORDER) {
				expect(out[q].map((g) => g.id), q).toEqual(["next7", "later"]);
				expect(ids(out[q], "next7"), q).toEqual([`${q}-s6`, `${q}-d6`]);
				expect(ids(out[q], "later"), q).toEqual([`${q}-s7`, `${q}-d7`]);
			}
		});

		it("a deadline-only task is grouped by its deadline", () => {
			const q = run([task("a", { deadline: day("2026-10-03") })]);
			expect(ids(q.neither, "next7")).toEqual(["a"]);
		});

		it("overdue by deadline only: schedule today, deadline yesterday is overdue", () => {
			const q = run([task("a", { scheduled: day("2026-10-01"), deadline: day("2026-09-30") })]);
			expect(ids(q.neither, "overdue")).toEqual(["a"]);
		});

		it("#126: a deadline of today puts a task in Today, as in the Today view, even when its date is later", () => {
			const q = run([
				task("a", { scheduled: day("2026-10-02"), deadline: day("2026-10-01") }),
				task("b", { scheduled: day("2026-10-09"), deadline: timed("2026-10-01T18:00") }),
				task("c", { scheduled: day("2026-10-02"), deadline: day("2026-10-03") }),
			]);
			expect(ids(q.neither, "today")).toEqual(["a", "b"]);
			expect(ids(q.neither, "next7")).toEqual(["c"]);
		});

		it("a timed schedule earlier today is not overdue", () => {
			const q = run([task("a", { scheduled: timed("2026-10-01T08:00") })]);
			expect(ids(q.neither, "today")).toEqual(["a"]);
		});

		it("completed tasks go to a final Completed group, whatever their date", () => {
			const q = run([
				task("a", { scheduled: day("2026-09-01"), status: "completed", completedAt: "2026-09-02T00:00:00.000Z" }),
				task("b", { scheduled: day("2026-10-01") }),
			]);
			expect(q.neither.map((g) => g.id)).toEqual(["today", "completed"]);
			expect(ids(q.neither, "completed")).toEqual(["a"]);
		});

		it("renders groups in order and drops empty ones", () => {
			const q = run([
				task("l", { scheduled: day("2026-12-01") }),
				task("n"),
				task("o", { scheduled: day("2026-09-01") }),
				task("t", { scheduled: day("2026-10-01") }),
				task("w", { scheduled: day("2026-10-04") }),
			]);
			expect(q.neither.map((g) => g.id)).toEqual(["overdue", "today", "next7", "later", "nodate"]);
			expect(run([]).neither).toEqual([]);
		});
	});

	describe("order inside a group", () => {
		it("scheduled first by time, then unscheduled; ties by createdAt then id; priority and sortKey ignored", () => {
			const q = run([
				task("u2", { deadline: day("2026-10-01"), createdAt: "2026-09-02T00:00:00.000Z", priority: 1, sortKey: "a" }),
				task("u1", { deadline: day("2026-10-01"), createdAt: "2026-09-01T00:00:00.000Z", priority: 3, sortKey: "z" }),
				task("late", { scheduled: timed("2026-10-01T15:00"), priority: 1 }),
				task("early", { scheduled: timed("2026-10-01T08:00"), priority: 3 }),
				task("allday", { scheduled: day("2026-10-01") }),
				task("tie-b", { scheduled: day("2026-10-01"), createdAt: "2026-09-01T10:00:00.000Z" }),
			]);
			expect(ids(q.neither, "today")).toEqual(["allday", "tie-b", "early", "late", "u1", "u2"]);
		});

		it("ties on createdAt fall back to id", () => {
			const q = run([task("b"), task("a")]);
			expect(ids(q.neither, "nodate")).toEqual(["a", "b"]);
		});
	});

	describe("quadrants", () => {
		it("puts each task in the quadrant of its flags, whatever its dates", () => {
			const q = run([
				task("i", { urgent: true, important: true, scheduled: day("2026-12-01") }),
				task("ii", { important: true, deadline: day("2026-09-01") }),
				task("iii", { urgent: true }),
				task("iv"),
			]);
			expect(q["urgent-important"].flatMap((g) => g.entries.map((e) => e.task.id))).toEqual(["i"]);
			expect(q.important.flatMap((g) => g.entries.map((e) => e.task.id))).toEqual(["ii"]);
			expect(q.urgent.flatMap((g) => g.entries.map((e) => e.task.id))).toEqual(["iii"]);
			expect(q.neither.flatMap((g) => g.entries.map((e) => e.task.id))).toEqual(["iv"]);
		});

		it("all four priorities share one quadrant", () => {
			const q = run([0, 1, 2, 3].map((p) => task(`p${p}`, { urgent: true, priority: p as 0 | 1 | 2 | 3 })));
			expect(q.urgent.flatMap((g) => g.entries)).toHaveLength(4);
			expect(q["urgent-important"]).toEqual([]);
		});

		it("a subtask sits in its own quadrant, flat, with the parent title", () => {
			const q = run([task("parent", { urgent: true, important: true }), task("child", { parentId: "parent", important: true })]);
			const entry = q.important[0]!.entries[0]!;
			expect(entry.task.id).toBe("child");
			expect(entry.depth).toBe(0);
			expect(entry.parentTitle).toBe("Task parent");
			expect(q["urgent-important"][0]!.entries[0]!.parentTitle).toBeNull();
		});
	});

	describe("Completed group", () => {
		const done = (id: string, completedAt: string, patch: Partial<Task> = {}) => task(id, { status: "completed", completedAt, ...patch });

		it("is last in each quadrant and ordered newest completedAt first", () => {
			const q = run([
				done("old", "2026-09-01T08:00:00.000Z", { urgent: true }),
				done("new", "2026-10-01T08:00:00.000Z", { urgent: true }),
				task("open", { urgent: true }),
			]);
			expect(q.urgent.map((g) => g.id)).toEqual(["nodate", "completed"]);
			expect(ids(q.urgent, "completed")).toEqual(["new", "old"]);
		});

		it("keeps a task completed a moment ago in its date group while it is held, then moves it", () => {
			const t = done("a", "2026-10-01T09:59:00.000Z", { scheduled: day("2026-09-30") });
			const byId = new Map([[t.id, t]]);
			const held = matrixQuadrants([t], byId, ctx, new Set(["a"]));
			expect(held.neither.map((g) => g.id)).toEqual(["overdue"]);
			const released = matrixQuadrants([t], byId, ctx, new Set());
			expect(released.neither.map((g) => g.id)).toEqual(["completed"]);
		});
	});
});

describe("next 7 days", () => {
	// "Next 7 days" is today and the next six days in the filter, in task blocks and in the matrix.

	const ctx: QueryContext = { today: "2026-10-14", zone: "Europe/Berlin", upcomingDays: 7, weekStart: "MO", movesOf: movesOf() };

	function task(id: string, date: string): Task {
		return {
			id,
			title: id,
			descriptionNote: null,
			categoryId: "inbox",
			tagKeys: [],
			parentId: null,
			sectionId: null,
			scheduled: { kind: "date", date },
			deadline: null,
			plannedDurationMin: null,
			urgent: false,
			important: false,
			priority: 0,
			status: "open",
			completedAt: null,
			recurrence: null,
			repeat: null,
			sortKey: id,
			createdAt: "2026-09-01T09:00:00.000Z",
			modifiedAt: "2026-09-01T09:00:00.000Z",
		};
	}

	const tasks = [task("today", "2026-10-14"), task("d1", "2026-10-15"), task("d6", "2026-10-20"), task("d7", "2026-10-21")];
	const groupOfTask = (id: string): string | undefined => {
		const q = matrixQuadrants(tasks, new Map(tasks.map((t) => [t.id, t])), ctx).neither;
		return q.find((g) => g.entries.some((e) => e.task.id === id))?.id;
	};
	const inFilter = (id: string) => matchesTaskDate(tasks.find((t) => t.id === id)!, { date: "next7", from: null, to: null }, ctx);

	describe("Next 7 days means the same days everywhere (#40)", () => {
		it("today + 6 is in the matrix group and the filter", () => {
			expect(groupOfTask("d6")).toBe("next7");
			expect(inFilter("d6")).toBe(true);
		});
		it("today + 7 is in neither", () => {
			expect(groupOfTask("d7")).toBe("later");
			expect(inFilter("d7")).toBe(false);
		});
		it("today stays in the Today group and tomorrow starts Next 7 days", () => {
			expect(groupOfTask("today")).toBe("today");
			expect(groupOfTask("d1")).toBe("next7");
		});
	});
});
