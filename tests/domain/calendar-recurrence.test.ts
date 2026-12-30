import { describe, expect, it } from "vitest";
import { completedRows } from "../../src/domain/queries";
import { done, movesOf, repeating, rule, series } from "./recurrence-fixtures";

const BERLIN = "Europe/Berlin";

describe("the Completed rows of done dates", () => {
	it("#221: the done days of a task that no longer repeats are rows of their own, without a time", () => {
		const record = done("2026-10-05");
		const t = repeating(null, { plannedDurationMin: 45, scheduled: { kind: "date", date: "2026-10-12" } });
		const rows = completedRows([], [{ task: t, record }], new Map([[t.id, t]]), { today: "2026-10-09", zone: BERLIN, upcomingDays: 14, weekStart: "MO", movesOf: movesOf() });
		expect(rows).toMatchObject([{ schedule: { kind: "date", date: "2026-10-05" }, occurrence: { date: "2026-10-05", status: "done" } }]);
	});

	it("orders done occurrences by resolvedAt even when a later resolution has an earlier date", () => {
		const t = repeating(series("2026-10-10", rule({ interval: 3, afterCompletion: true })));
		const late = { ...done("2026-10-10", "2026-10-05"), resolvedAt: "2026-10-05T10:00:00.000Z" };
		const early = { ...done("2026-10-08", "2026-10-08"), resolvedAt: "2026-10-08T10:00:00.000Z" };
		const ctx = { today: "2026-10-09", zone: BERLIN, upcomingDays: 14, weekStart: "MO" as const, movesOf: movesOf() };
		const rows = completedRows([], [{ task: t, record: late }, { task: t, record: early }], new Map([[t.id, t]]), ctx);
		expect(rows.map((r) => r.occurrence!.date)).toEqual(["2026-10-08", "2026-10-10"]);
	});
});
