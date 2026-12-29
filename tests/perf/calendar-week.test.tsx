// @vitest-environment happy-dom
import { render } from "preact";
import { expect, it } from "vitest";
import { EVERYTHING, generateDb } from "../../e2e-tests/limits/generate";
import { calendarTasks } from "../../src/app/views";
import { type CalendarContext, layoutWeek, weekDays } from "../../src/domain/calendar";
import { emptyFilter } from "../../src/domain/queries";
import { indexOccurrenceRecords } from "../../src/domain/recurrence";
import { CalendarSection, initialCalendarState } from "../../src/ui/CalendarSection";
import { appHarness } from "../app/harness";
import { U1Host, qa, settle } from "../ui/app-helpers";
import { dayWidth } from "../ui/calendar-helpers";
import { fastest, measured, measuredAsync, perfLog } from "./measure";
import { domCleanup } from "./view-edit-fixture";

// The week at 50,000 tasks, with thousands of timed tasks in one week, most of them at the same hours (issue 339). What
// it draws is held by the hours of the week, not by the tasks: the counts are exact, the times only logged
// (CHECKPOINT_PERF_LOG=1).

const dom = domCleanup();

/** Per day: at most the drawn columns of blocks and one of "+k", with nothing shorter than a quarter of an hour. */
const maxPerDay = (columns: number) => (columns + 1) * 24 * 4;

it("#339: a week with thousands of overlapping tasks draws a bounded number of blocks", async () => {
	const h = await appHarness({ initial: generateDb("everything", EVERYTHING.heavy, { today: "2026-10-01", zone: "Europe/Berlin", dbId: "calendar-week" }).text });
	const { state } = h.app.store;
	const query = h.app.queryContext();
	const ctx: CalendarContext = { zone: query.zone, today: query.today, now: h.app.clock.now().toISOString(), weekStart: "MO", records: indexOccurrenceRecords(state.occurrenceRecords), overrides: indexOccurrenceRecords(state.occurrenceOverrides), movesOf: query.movesOf };
	const { dated } = calendarTasks(state, query, emptyFilter("open"), h.app.tasks.lists);
	const days = weekDays(query.today, "MO");
	const runs = Array.from({ length: 6 }, () => measured(() => layoutWeek(dated, days, ctx)));
	const placed = [...runs[0]!.result.timed.values()].reduce((sum, list) => sum + list.length, 0);
	expect(placed).toBeGreaterThan(2000);

	const draw = async (name: string, width: number, drawnColumns: number) => {
		dayWidth(width);
		const root = document.body.appendChild(document.createElement("div"));
		dom.containers.push(root);
		const { ms } = await measuredAsync(async () => {
			render(<CalendarSection host={new U1Host(h)} state={state} ctx={query} ui={initialCalendarState(query.today)} setUi={() => undefined} visible={true} />, root);
			await settle();
		});
		const columns = qa(root, ".cp-cal-daycol");
		expect(columns.length).toBe(7);
		for (const column of columns) expect(qa(column, ".cp-cal-entry, .cp-cal-folded-button").length).toBeLessThanOrEqual(maxPerDay(drawnColumns));
		const blocks = qa(root, ".cp-cal-daycol .cp-cal-entry").length;
		const folds = qa(root, ".cp-cal-folded-button");
		const folded = folds.reduce((sum, b) => sum + Number(b.querySelector("[aria-hidden]")!.textContent.slice(1)), 0);
		perfLog(`issue-339: ${name} week of ${placed} timed blocks: ${blocks} drawn and ${folds.length} "+k", layoutWeek ${fastest(runs.map((r) => r.ms)).toFixed(1)} ms (first ${runs[0]!.ms.toFixed(1)}), drawing ${ms.toFixed(0)} ms`);
		// Nothing is lost: what is not drawn is counted by a "+k".
		expect(blocks + folded).toBe(placed);
		expect(blocks).toBeLessThan(placed / 4);
	};
	await draw("wide", 200, 3);
	await draw("narrow", 100, 1);
}, 120_000);
