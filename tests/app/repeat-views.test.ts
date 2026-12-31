import { describe, expect, it } from "vitest";
import { buildBoard, buildList, sidebarCounts } from "../../src/app/views";
import { type ListEntry, emptyFilter } from "../../src/domain/queries";
import { dateSpecWallDate } from "../../src/domain/time";
import type { RepeatRule, Task } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";
import { type AppHarness, appHarness } from "./harness";

// Through the app: the views list a repeating task once, on its own date, and each completed date of it as a completed
// task. Europe/Berlin; 2026-10-05 is a Monday.

const NOW = "2026-10-05T10:00:00.000Z";

const setup = (): Promise<AppHarness> => appHarness({ now: NOW });

async function series(h: AppHarness, title: string, r: RepeatRule, start: string): Promise<Task> {
	return (await h.app.tasks.create({ title, scheduled: { kind: "date", date: start }, repeat: { rule: r } })).task;
}

const row = (e: ListEntry) => [e.task.title, e.task.scheduled === null ? null : dateSpecWallDate(e.task.scheduled)];
const view = (h: AppHarness, kind: "upcoming" | "completed") => buildList(h.app.store.state, { kind }, h.app.queryContext(), emptyFilter(), "").groups;

describe("a repeating task in the views", () => {
	it("Upcoming shows it once, on its date, and on the next one after completing it", async () => {
		const h = await setup();
		const gym = await series(h, "Gym", rule({ freq: "weekly", weekdays: ["WE", "FR"] }), "2026-10-07");
		expect(view(h, "upcoming").map((g) => [g.date, g.entries.map(row)])).toEqual([["2026-10-07", [["Gym", "2026-10-07"]]]]);
		expect(sidebarCounts(h.app.store.state, h.app.queryContext())).toMatchObject({ today: 0, upcoming: 1 });
		await h.app.tasks.complete(gym.id);
		expect(view(h, "upcoming").map((g) => g.date)).toEqual(["2026-10-09"]);
	});

	it("the Completed view lists completed dates newest first with completed tasks; skipped ones never appear", async () => {
		const h = await setup();
		const a = await series(h, "Weekly review", rule({ freq: "weekly", weekdays: ["FR"] }), "2026-09-25");
		const plain = (await h.app.tasks.create({ title: "One-off" })).task;
		await h.app.tasks.complete(a.id);
		h.clock.set("2026-10-05T11:00:00.000Z");
		await h.app.tasks.complete(plain.id);
		h.clock.set("2026-10-05T12:00:00.000Z");
		await h.app.recurrence.skip(a.id);
		const [group] = view(h, "completed");
		expect(group!.entries.map(row)).toEqual([
			["One-off", null],
			["Weekly review", "2026-09-25"],
		]);
		// The repeating task itself is not a completed task.
		expect(h.app.store.state.tasks.get(a.id)!.status).toBe("open");
	});

	it("a view's Completed group: Today holds what was done today, Upcoming what was done ahead, a list its own", async () => {
		const h = await setup();
		const a = await series(h, "Overdue one", rule({ freq: "weekly" }), "2026-10-03");
		const b = await series(h, "Early", rule({ freq: "weekly", weekdays: ["FR"] }), "2026-10-09");
		await h.app.tasks.complete(a.id);
		await h.app.tasks.complete(b.id);
		const ctx = h.app.queryContext();
		const group = (kind: "today" | "upcoming" | "inbox") => buildList(h.app.store.state, { kind }, ctx, emptyFilter(), "").completed.map(row);
		expect(group("today")).toEqual([["Overdue one", "2026-10-03"]]);
		expect(group("upcoming")).toEqual([["Early", "2026-10-09"]]);
		expect(group("inbox")).toHaveLength(2);
		// The board's Upcoming column of that day lists the completed date under its own day.
		const col = buildBoard(h.app.store.state, { kind: "upcoming" }, ctx, emptyFilter(), "").find((c) => c.id === "2026-10-09");
		expect(col!.completed.map(row)).toEqual([["Early", "2026-10-09"]]);
	});

	// A weekly task was due last week and is completed now. The day it is completed on is read in the display zone, whatever
	// zone its time is in: it is in today's Completed group, and no longer in tomorrow's.
	it.each<[string, string, string, string, string]>([
		// Tuesday 04:00 in Berlin is still Monday in New York.
		["a time shown the day after its own", "2026-10-01T23:00", "America/New_York", "Europe/Berlin", "2026-10-06T02:00:00.000Z"],
		// Monday 19:30 in New York is already Tuesday in Berlin.
		["a time shown the day before its own", "2026-10-02T01:00", "Europe/Berlin", "America/New_York", "2026-10-05T23:30:00.000Z"],
		["a time in the display zone", "2026-10-01T23:00", "Europe/Berlin", "Europe/Berlin", "2026-10-06T02:00:00.000Z"],
	])("#349: an overdue date completed now is in today's Completed group, for %s", async (_name, local, tz, zone, now) => {
		const h = await setup();
		h.app.settings.zone = () => zone;
		const { task } = await h.app.tasks.create({ title: "Report", scheduled: { kind: "datetime", local, tz }, repeat: { rule: rule({ freq: "weekly" }) } });
		h.clock.set(now);
		await h.app.tasks.complete(task.id);
		const group = () => buildList(h.app.store.state, { kind: "today" }, h.app.queryContext(), emptyFilter(), "").completed.map((e) => [e.task.title, e.task.scheduled?.kind === "datetime" ? e.task.scheduled.local.slice(0, 10) : null]);
		expect(group()).toEqual([["Report", local.slice(0, 10)]]);
		h.clock.set(new Date(Date.parse(now) + 86_400_000).toISOString());
		expect(group()).toEqual([]);
	});
});
