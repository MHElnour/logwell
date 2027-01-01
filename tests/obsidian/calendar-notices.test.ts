import { describe, expect, it, vi } from "vitest";
import type { CalendarSyncFailure, CalendarSyncResult, CalendarTaskNote } from "../../src/app/CalendarSync";
import { CALENDAR_LATE_LABEL, CALENDAR_SYNC_LABEL } from "../../src/app/CalendarSync";
import type { Task } from "../../src/domain/types";
import { CalendarNotices, type SyncStart } from "../../src/obsidian/calendarNotices";
import type { NoticeAction } from "../../src/obsidian/notices";
import { appHarness } from "../app/harness";
import { day, makeTask, timed } from "../persistence/fixtures";

// What is said of the result of a sync with the calendar.

const START: SyncStart = { mark: 7, choice: undefined, firstSent: null };
const TITLES = ["Call the bank", "Book the dentist", "Buy a birthday gift", "Water the plants"];
const IDS = TITLES.map((_, i) => `t${i}`);
const ANSWER = "HTTP 507 https://cloud.example.com/dav/calendars/sam/";

function result(patch: Partial<CalendarSyncResult> = {}): CalendarSyncResult {
	return { failures: [], sent: 0, changes: [], notes: new Map(), waiting: [], ...patch };
}
const notesOf = (note: CalendarTaskNote, ids = IDS.slice(0, 1)): CalendarSyncResult["notes"] => new Map(ids.map((id) => [id, note]));
const changed = (taskIds: string[], label = CALENDAR_SYNC_LABEL) => ({ taskIds, write: { wrote: true, label } });
const failed = (taskId: string): CalendarSyncFailure => ({ kind: "bad-response", message: ANSWER, retryAfterSec: null, taskId });

async function setup(patch: Partial<Task> = {}) {
	const h = await appHarness();
	TITLES.forEach((title, i) => h.addTask(makeTask(IDS[i]!, { title, scheduled: timed("2026-10-06T10:00"), plannedDurationMin: 30, ...patch })));
	const texts: string[] = [];
	const undos: [string, number][] = [];
	const offers: NoticeAction[] = [];
	const review = vi.fn(async () => undefined);
	const notices = new CalendarNotices({
		app: h.app,
		calendar: "iCloud calendar",
		notify: (message) => void texts.push(message),
		offer: (message, action) => {
			texts.push(message);
			offers.push(action);
		},
		notifyUndo: (message, label, mark) => {
			texts.push(message);
			undos.push([label, mark]);
		},
		review,
	});
	return { h, notices, texts, undos, offers, review };
}

describe("what is said of a sync", () => {
	it.each<[string, CalendarSyncResult, Partial<SyncStart>, string[]]>([
		["nothing happened: nothing", result({ sent: 3 }), {}, []],
		["the first sync is complete", result({ sent: 42 }), { firstSent: 42 }, ["iCloud calendar: 42 tasks sent."]],
		["the first sync had nothing to send", result(), { firstSent: 0 }, []],
		["one task changed", result({ changes: [changed(["t0"])] }), {}, ['"Call the bank" was changed in the iCloud calendar.']],
		["three tasks changed", result({ changes: [changed(IDS.slice(0, 3))] }), {}, ["iCloud calendar: 3 tasks changed."]],
		["an event deleted there", result({ changes: [changed(["t1"])], notes: notesOf({ cleared: true }, ["t1"]) }), {}, ['"Book the dentist" is no longer in the iCloud calendar. Its scheduled date was cleared.']],
		["the user chose to clear", result({ changes: [changed(IDS)], notes: notesOf({ cleared: true }, IDS) }), { choice: "clear" }, ["Scheduled date cleared on 4 tasks."]],
		["the user chose to put back", result({ notes: notesOf({ putBack: true }, ["t0", "t1"]) }), { choice: "putBack" }, ["iCloud calendar: 2 events put back."]],
		["one put back by itself", result({ notes: notesOf({ putBack: true }) }), {}, ['The event of "Call the bank" was no longer in the iCloud calendar and was put back, because the task changed in Logwell.']],
		["one over several days", result({ notes: notesOf({ rewritten: true }) }), {}, ['The event of "Call the bank" in the iCloud calendar was over several days. It is back to the length of the task.']],
		["text deleted with its event", result({ notes: notesOf({ textDeleted: true }) }), {}, ['The text you wrote in the event of "Call the bank" in the iCloud calendar was deleted with it.']],
		["one that repeats", result({ notes: notesOf({ left: "repeats" }) }), {}, ['The event of "Call the bank" in the iCloud calendar repeats, so Logwell leaves it alone.']],
		["more than three of a kind are one notice", result({ notes: notesOf({ putBack: true }, IDS) }), {}, ["iCloud calendar: 4 events put back."]],
		["more than three changed in both places", result({ notes: notesOf({ lost: { title: "x" } }, IDS) }), {}, ["iCloud calendar: 4 tasks changed in both places. Logwell's changes were kept."]],
		["events that are gone", result({ waiting: IDS }), {}, ["4 events are gone from the iCloud calendar. Their tasks are unchanged until you decide."]],
	])("%s", async (_name, outcome, start, expected) => {
		const { notices, texts } = await setup();
		expect(notices.tell(outcome, { ...START, ...start })).toBe(expected.length > 0);
		expect(texts).toEqual(expected);
	});

	it("each command of a sync has its own Undo, bound to its own label", async () => {
		const { notices, undos } = await setup();
		notices.tell(result({ changes: [changed(["t0"]), changed(["t1"], CALENDAR_LATE_LABEL)] }), START);
		expect(undos).toEqual([
			[CALENDAR_SYNC_LABEL, 7],
			[CALENDAR_LATE_LABEL, 7],
		]);
	});

	it.each<[string, CalendarSyncResult, number]>([
		["an event left alone", result({ notes: notesOf({ left: "repeats" }) }), 1],
		["an event the server refused", result({ failures: [failed("t0")] }), 1],
		["events that are gone", result({ waiting: IDS }), 1],
		["a task changed there", result({ changes: [changed(["t0"])] }), 2],
	])("%s: after two syncs told %i time(s)", async (_name, outcome, times) => {
		const { notices, texts } = await setup();
		notices.tell(outcome, START);
		notices.tell(outcome, START);
		expect(texts).toHaveLength(times);
	});

	it.each<[string, CalendarSyncResult, number]>([
		["one that waited on is told of once", result({ waiting: IDS }), 1],
		["once none waited, they are told of again", result(), 2],
		// It did not find out who still waits.
		["a sync that was cut off changes nothing", result({ failures: [{ ...failed("t0"), taskId: null }] }), 1],
	])("events gone in two syncs, with one between: %s", async (_name, between, times) => {
		const { notices, offers } = await setup();
		for (const outcome of [result({ waiting: IDS }), between, result({ waiting: IDS })]) notices.tell(outcome, START);
		expect(offers).toHaveLength(times);
	});

	it("an event that cannot be sent is told without the answer of the server", async () => {
		const { notices, texts } = await setup();
		notices.tell(result({ failures: [failed("t0")] }), START);
		expect(texts).toEqual(['The event of "Call the bank" in the iCloud calendar could not be synced. Logwell tries again at every sync.']);
	});

	it("a failure that ended the sync is left to the scheduler", async () => {
		const { notices, texts } = await setup();
		expect(notices.tell(result({ failures: [{ ...failed("t0"), taskId: null }] }), START)).toBe(false);
		expect(texts).toEqual([]);
	});

	it("'Review…' asks about the events that are gone", async () => {
		const { notices, offers, review } = await setup();
		notices.tell(result({ waiting: IDS }), START);
		expect(offers.map(({ label }) => label)).toEqual(["Review…"]);
		await offers[0]!.run();
		expect(review).toHaveBeenCalledOnce();
	});
});

describe("a task that changed in both places", () => {
	const LOST = { scheduled: timed("2026-10-07T14:00") };

	it("says what was kept and what the calendar had, and offers the calendar's", async () => {
		const { h, notices, texts, offers, undos } = await setup();
		notices.tell(result({ notes: notesOf({ lost: LOST }) }), START);
		expect(texts[0]).toMatch(/^"Call the bank" changed in both places\. Kept Logwell's .*Oct 6.*10:00; the iCloud calendar had .*Oct 7.*14:00\.$/u);
		expect(offers.map(({ label }) => label)).toEqual(["Use the calendar's"]);
		await offers[0]!.run();
		const { store } = h.app;
		expect(store.state.tasks.get("t0")?.scheduled).toEqual(LOST.scheduled);
		expect(texts[1]).toMatch(/^"Call the bank" moved to .*Oct 7.*14:00\.$/u);
		expect(undos).toHaveLength(1);
		const [label, mark] = undos[0]!;
		expect(await store.undoFor(mark, label)()).toBe(true);
		expect(store.state.tasks.get("t0")?.scheduled).toEqual(timed("2026-10-06T10:00"));
	});

	it("names title and length too", async () => {
		const { notices, texts } = await setup();
		notices.tell(result({ notes: notesOf({ lost: { title: "Call Ann", plannedDurationMin: 60 } }) }), START);
		expect(texts[0]).toContain('the iCloud calendar had "Call Ann", 1h');
	});

	it("a task that has no date any more", async () => {
		const { notices, texts } = await setup({ scheduled: null });
		notices.tell(result({ notes: notesOf({ lost: { scheduled: day("2026-10-07") } }) }), START);
		expect(texts[0]).toContain("Kept it without a scheduled date; the iCloud calendar had ");
	});

	it("a task that was deleted here: nothing to use", async () => {
		const { h, notices, texts, offers } = await setup();
		await h.app.tasks.delete("t0");
		notices.tell(result({ notes: notesOf({ lost: LOST }) }), START);
		expect(texts[0]).toMatch(/^"Call the bank" changed in the iCloud calendar, but it was deleted in Logwell\./u);
		expect(offers).toEqual([]);
	});
});
