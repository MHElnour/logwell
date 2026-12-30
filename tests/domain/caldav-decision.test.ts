import { describe, expect, it } from "vitest";
import { type CalendarAction, type CalendarDecision, decide, eventName, type EventState, goneAtOnce } from "../../src/domain/caldav/decision";
import { type CalendarTask, newEvent, readEvent, syncedValues, updatedEvent } from "../../src/domain/caldav/event";
import type { CalendarLink, DateSpec, Task } from "../../src/domain/types";
import { day, makeCalendarLink, makeTask, timed } from "../persistence/fixtures";

// What the calendar sync does for one task (#37): each case of the rule is a row, then every combination of changes.

const NOW = "2026-12-27T12:00:00.000Z";
const LATER = "2026-12-28T08:30:15.000Z";
const LAST = "2026-12-28T09:00:00.000Z";
const BERLIN = "Europe/Berlin";
const AT_10 = timed("2027-01-05T10:00", BERLIN);
const AT_15 = timed("2027-01-06T15:00", BERLIN);
const AT_18 = timed("2027-01-07T18:00", BERLIN);

/** The task and its event as they were when both sides last said the same. */
const AGREED = makeTask("t1", { title: "Call the bank", scheduled: AT_10, plannedDurationMin: 45 });
const DONE = { status: "completed", completedAt: NOW } as const;
const textOf = (task: CalendarTask): string => newEvent(task, "logwell-t1", NOW);

const local = (spec: DateSpec): string => (spec.kind === "date" ? spec.date : spec.local).replace(/[-:]/gu, "");
/** The event text with other lines in place of its own, as a calendar app writes it back. */
function edited(text: string, { title, start, end, more = [] }: { title?: string; start?: DateSpec; end?: DateSpec; more?: string[] }): string {
	const dated = (name: string, spec: DateSpec): string => (spec.kind === "date" ? `${name};VALUE=DATE:${local(spec)}` : `${name};TZID=${spec.tz}:${local(spec)}00`);
	const [zones, ...event] = text.split(/(?=^BEGIN:VEVENT)/mu);
	let out = event.join("");
	if (title !== undefined) out = out.replace(/^SUMMARY:.*$/mu, `SUMMARY:${title}`);
	if (start !== undefined) out = out.replace(/^DTSTART;.*$/mu, dated("DTSTART", start));
	if (end !== undefined) out = out.replace(/^DTEND;.*$/mu, dated("DTEND", end));
	for (const line of more) {
		out = out.replace(new RegExp(`^${line.split(/[:;]/u)[0]}[:;].*\r\n`, "mu"), "").replace("END:VEVENT", `${line}\r\nEND:VEVENT`);
	}
	return `${zones}${out}`;
}

/** The text without the mark of a send, as a calendar app that drops what it does not know writes it back. */
const unmarked = (text: string): string => text.replace(/^X-LOGWELL-SENT:.*\r\n/mu, "");
/** The values of a send made at `LATER`, as its link keeps them until the answer. */
const sentOf = (task: CalendarTask): Record<string, string> => ({ ...syncedValues(task), mark: LATER });

const linkOf = (task: CalendarTask = AGREED, patch: Partial<CalendarLink> = {}): CalendarLink => makeCalendarLink("t1", { event: eventName("t1"), etag: "v1", base: syncedValues(task), ...patch });
const there = (text: string | null, etag = "v2"): EventState => ({ state: "there", etag, text });
const GONE: EventState = { state: "gone" };
const UNLISTED: EventState = { state: "unlisted" };

const decideFor = (task: Task | null, link: CalendarLink | null, event: EventState, more: Partial<CalendarDecision> = {}): CalendarAction =>
	decide({ taskId: "t1", task, link, event, connection: "c-1", zone: BERLIN, now: LATER, ...more });
const task = (patch: Partial<Task> = {}): Task => ({ ...AGREED, ...patch });
const synced = (action: CalendarAction): Extract<CalendarAction, { kind: "sync" }> => {
	if (action.kind !== "sync") throw new Error(`expected a sync, got ${JSON.stringify(action)}`);
	return action;
};
/** The action has these parts. `toMatchObject` takes any object for an empty one, so a change, a loss and a link are compared whole. */
const expectAction = (action: CalendarAction, expected: object, label?: string): void => {
	expect(action, label).toMatchObject(expected);
	for (const [part, value] of Object.entries(expected)) {
		const said = (action as unknown as Record<string, unknown>)[part];
		if (["patch", "lost", "link"].includes(part)) expect(said, label).toEqual(value);
		if (part === "remove") expectAction(said as CalendarAction, value as object, label);
	}
};
/** What the event would say after the action, or its text when nothing is sent. */
const summaryAfter = (action: CalendarAction, zone = BERLIN) => {
	const text = "send" in action ? action.send : null;
	return text === null ? null : readEvent(text, zone);
};

/** What the link holds once the server took what was sent, or at once when nothing is sent. */
const baseAfter = ({ link }: Extract<CalendarAction, { kind: "create" | "sync" }>): Record<string, string> =>
	Object.fromEntries(Object.entries(link.sent ?? link.base).filter(([field]) => field !== "mark"));

const NO_DATE = { scheduled: null };
const REPEATS = { repeat: { rule: "FREQ=DAILY", start: day("2027-01-05") } };
const cancelled = edited(textOf(AGREED), { more: ["STATUS:CANCELLED"] });
const cancelledOf = (text: string): string => edited(text, { more: ["STATUS:CANCELLED"] });
const repeating = edited(textOf(AGREED), { more: ["RRULE:FREQ=DAILY"] });
const unreadable = "<html>Sign in</html>";

describe("the event of a task is named after it", () => {
	it("with a prefix, and the event holds the same id", () => {
		expect(eventName("t1")).toBe("logwell-t1.ics");
		const action = decideFor(task(), null, UNLISTED);
		expect(summaryAfter(action)).toMatchObject({ uid: "logwell-t1" });
	});
});

describe("a task without a link", () => {
	it.each<[string, Task | null, EventState, CalendarAction["kind"]]>([
		["an open task gets an event", task(), UNLISTED, "create"],
		["an open task gets a new event after the old one was deleted", task(), GONE, "create"],
		["a finished task from before the first sync is not sent", task(DONE), UNLISTED, "nothing"],
		["a finished task whose event was deleted gets no new one", task(DONE), GONE, "nothing"],
		["a finished task whose event was cancelled stays as it is", task(DONE), there(cancelled), "nothing"],
		["a task without a date has none", task(NO_DATE), UNLISTED, "nothing"],
		["a repeating task has none", task(REPEATS), UNLISTED, "nothing"],
		["a task without a date leaves an event of its name alone", task(NO_DATE), there(textOf(AGREED)), "nothing"],
		["an event of its name is read first", task(), there(null), "read"],
		["an event of its name is linked", task(), there(textOf(AGREED)), "sync"],
		["an event of its name that repeats is left alone", task(), there(repeating), "leave"],
		["an event of its name that cannot be read is left alone", task(), there(unreadable), "leave"],
	])("%s", (_name, t, event, kind) => {
		expect(decideFor(t, null, event).kind).toBe(kind);
	});

	it("a new event says what the task says, is no return of a deleted one, and is in the link before it is sent", () => {
		expect(decideFor(task(), null, UNLISTED)).toEqual({ kind: "create", link: { etag: null, base: {}, sent: sentOf(AGREED) }, send: newEvent(AGREED, "logwell-t1", LATER), putBack: false });
	});

	it("an event that says the same is linked without a word, and nothing is sent", () => {
		expect(decideFor(task(), null, there(textOf(AGREED)))).toEqual({ kind: "sync", patch: {}, lost: {}, link: { etag: "v2", base: syncedValues(AGREED) }, send: null, rewrite: false, putBack: false });
	});

	it("Logwell wins where the event says something else, and what the calendar had is told", () => {
		const action = synced(decideFor(task(), null, there(edited(textOf(AGREED), { title: "Call Ann", start: AT_15, end: timed("2027-01-06T16:00", BERLIN) }))));
		expectAction(action, { patch: {}, lost: { title: "Call Ann", scheduled: AT_15, plannedDurationMin: 60 }, putBack: false });
		expect(baseAfter(action)).toEqual(syncedValues(AGREED));
		expect(summaryAfter(action)).toMatchObject({ summary: "Call the bank", start: AT_10, minutes: 45 });
	});

	it.each<[string, Task]>([
		["when the date was put back", task()],
		["when the task got another date and title", task({ title: "Call Ann", scheduled: AT_15 })],
	])("a cancelled event comes back as the task without a word: %s", (_name, t) => {
		const action = synced(decideFor(t, null, there(cancelled)));
		expectAction(action, { patch: {}, lost: {}, putBack: false, link: { etag: "v2", base: {}, sent: sentOf(t) } });
		expect(summaryAfter(action)).toMatchObject({ cancelled: false, summary: t.title, start: t.scheduled });
	});
});

describe("a task with a link", () => {
	it.each<[string, Task | null, EventState, CalendarAction["kind"]]>([
		["nothing changed", task(), there(null, "v1"), "nothing"],
		["the task was finished: its event is read to mark it", task(DONE), there(null, "v1"), "read"],
		["the task changed: its event is read to change it", task({ title: "Call Ann" }), there(null, "v1"), "read"],
		["the event changed: it is read", task(), there(null), "read"],
		["the event is not in the list: the server is asked for it", task(), UNLISTED, "read"],
		["the event of a finished task is not in the list: the server is asked for it", task(DONE), UNLISTED, "read"],
		["the event of a task in the Trash is not in the list: the server is asked for it", null, UNLISTED, "read"],
		["the event was deleted: the scheduled date is cleared", task(), GONE, "clear"],
		["the event was cancelled: the same as deleted", task(), there(cancelled), "clear"],
		["the event was deleted and the task renamed here: still cleared", task({ title: "Call Ann" }), GONE, "clear"],
		["the event was deleted and the task moved here: it comes back", task({ scheduled: AT_15 }), GONE, "create"],
		["the event was cancelled and the task moved here: it comes back", task({ scheduled: AT_15 }), there(cancelled), "sync"],
		["the event of a finished task was deleted: only the link goes", task(DONE), GONE, "unlink"],
		["the event of a finished task was cancelled: the link learns it", task(DONE), there(cancelled), "sync"],
		["the event of a finished task was deleted and the task moved here: only the link goes", task({ ...DONE, scheduled: AT_15 }), GONE, "unlink"],
		["the task has no date any more: its event is read first", task(NO_DATE), there(null, "v1"), "read"],
		["the task has no date any more and its event was read: it is deleted", task(NO_DATE), there(textOf(AGREED), "v1"), "delete"],
		["the task repeats now: its event is deleted", task(REPEATS), there(textOf(AGREED), "v1"), "delete"],
		["the task is in the Trash or gone: its event is read first", null, there(null, "v1"), "read"],
		["the task is in the Trash or gone and its event was read: it is deleted", null, there(textOf(AGREED), "v1"), "delete"],
		["the task has no date any more and the event changed: it is read first", task(NO_DATE), there(null), "read"],
		["the task is in the Trash and the event changed: it is read first", null, there(null), "read"],
		["the task has no date any more and the changed event was read: it is deleted", task(NO_DATE), there(textOf(AGREED)), "delete"],
		["the task has no date any more, nor an event: the link goes", task(NO_DATE), GONE, "unlink"],
		["the task repeats now and has no event: the link goes", task(REPEATS), GONE, "unlink"],
		["the task is in the Trash and has no event: the link goes", null, GONE, "unlink"],
		["the task is in the Trash and its event was cancelled: it is read first", null, there(null), "read"],
		["the task is in the Trash and its event was cancelled: it is deleted, so it does not stay crossed out", null, there(cancelled), "delete"],
		["the task has no date any more and its event was cancelled: it is deleted", task(NO_DATE), there(cancelled), "delete"],
		["the task repeats now and its event was cancelled: it is deleted", task(REPEATS), there(cancelled), "delete"],
	])("%s", (_name, t, event, kind) => {
		expect(decideFor(t, linkOf(), event).kind).toBe(kind);
	});

	it.each<[string, Task | null]>([
		["an open task", task()],
		["an open task changed here", task({ scheduled: AT_15 })],
		["a finished task", task(DONE)],
		["a task without a date", task(NO_DATE)],
		["a repeating task", task(REPEATS)],
		["a task in the Trash or gone", null],
	])("an event that repeats now or cannot be read changes neither side: %s", (_name, t) => {
		expect(decideFor(t, linkOf(), there(repeating))).toEqual({ kind: "leave", reason: "repeats" });
		expect(decideFor(t, linkOf(), there(unreadable))).toEqual({ kind: "leave", reason: "unreadable" });
	});

	it.each<[string, Task | null, EventState]>([
		["an open task, its event gone", task(), GONE],
		["an open task, its event changed", task(), there(textOf(AGREED))],
		["a task without a date", task(NO_DATE), there(null, "v1")],
		["a task in the Trash", null, there(null, "v1")],
	])("of another connection is never touched: %s", (_name, t, event) => {
		expect(decideFor(t, linkOf(AGREED, { calendar: "c-0" }), event)).toEqual({ kind: "skip" });
	});

	it("an event that comes back says what the task says, and the user is told", () => {
		const moved = task({ scheduled: AT_15 });
		expect(decideFor(moved, linkOf(), GONE)).toEqual({ kind: "create", link: { etag: null, base: {}, sent: sentOf(moved) }, send: newEvent(moved, "logwell-t1", LATER), putBack: true });
		const back = synced(decideFor(moved, linkOf(), there(cancelled)));
		expect(back.putBack).toBe(true);
		expect(summaryAfter(back)).toMatchObject({ cancelled: false, start: AT_15 });
	});

	describe("the cancelled event of a finished task", () => {
		const crossedOut = there(cancelledOf(edited(textOf(task(DONE)), { title: "✓ Call Sam", more: ["LOCATION:Room 4"] })));
		const first = decideFor(task(DONE), linkOf(task(DONE)), crossedOut);
		const link = linkOf(AGREED, "link" in first ? first.link : {});

		it("stays as the user left it, with its link, and is not read again", () => {
			expect(first).toEqual({ kind: "sync", patch: {}, lost: {}, rewrite: false, link: { etag: "v2", base: syncedValues(task(DONE)) }, send: null, putBack: false });
			expect(decideFor(task(DONE), link, there(null))).toEqual({ kind: "nothing" });
		});

		it.each<[string, Task, Record<string, string>, Record<string, string>]>([
			["the task was finished", task(DONE), syncedValues(AGREED), syncedValues(task(DONE))],
			["the task got a deadline", task({ ...DONE, deadline: day("2027-01-09") }), syncedValues(task(DONE)), syncedValues(task({ ...DONE, deadline: day("2027-01-09") }))],
			["the user had chosen free or busy", task(DONE), syncedValues(task(DONE), "chosen"), syncedValues(task(DONE), "chosen")],
		])("is not read again either when it was cancelled before the same sync: %s", (_name, t, before, base) => {
			const seen = synced(decideFor(t, linkOf(AGREED, { base: before }), there(cancelled)));
			expectAction(seen, { patch: {}, lost: {}, send: null, link: { etag: "v2", base } });
			expect(decideFor(t, linkOf(AGREED, seen.link), there(null))).toEqual({ kind: "nothing" });
		});

		it.each<[string, Task | null]>([
			["has no date any more", task({ ...DONE, ...NO_DATE })],
			["repeats", task({ ...DONE, ...REPEATS })],
			["goes to the Trash", null],
		])("is deleted when the task %s", (_name, t) => {
			expectAction(decideFor(t, link, crossedOut), { kind: "delete", etag: "v2", lost: { title: "Call Sam" }, hadUserText: true });
		});

		it("leaves an edit made here in place when the cancellation is taken off", () => {
			const movedHere = task({ ...DONE, scheduled: AT_15 });
			const before = linkOf(task(DONE));
			const text = textOf(task(DONE));
			const seen = synced(decideFor(movedHere, before, there(cancelledOf(text))));
			expectAction(seen, { patch: {}, lost: {}, send: null, link: { etag: "v2", base: syncedValues(task(DONE)) } });
			const known = linkOf(AGREED, seen.link);
			expect(decideFor(movedHere, known, there(cancelledOf(text)))).toEqual({ kind: "nothing" });
			const back = synced(decideFor(movedHere, known, there(text, "v3")));
			expectAction(back, { patch: {}, lost: {} });
			expect(summaryAfter(back)).toMatchObject({ start: AT_15 });
			// What the calendar changed is taken then, as if the event had not been cancelled in between.
			expectAction(decideFor(task(DONE), link, there(edited(text, { title: "✓ Call Sam" }), "v3")), { kind: "sync", patch: { title: "Call Sam" }, lost: {} });
		});

		it("keeps the doubt whether a send had arrived: Logwell wins when the cancellation is taken off, and that is told", () => {
			const moved = decideFor(task({ scheduled: AT_15 }), linkOf(), there(textOf(AGREED), "v1"));
			const movedDone = task({ ...DONE, scheduled: AT_15 });
			const text = unmarked(textOf(AGREED));
			const seen = synced(decideFor(movedDone, linkOf(AGREED, "link" in moved ? moved.link : {}), there(cancelledOf(text))));
			expectAction(seen, { patch: {}, lost: {}, send: null, link: { etag: "v2", base: {} } });
			expectAction(decideFor(movedDone, linkOf(AGREED, seen.link), there(text, "v3")), { kind: "sync", patch: {}, lost: { scheduled: AT_10 } });
		});

		it("comes back without a word when the task is opened again, as after a deletion", () => {
			const back = synced(decideFor(task(), link, crossedOut));
			expectAction(back, { patch: {}, lost: {}, rewrite: false, putBack: false, link: { etag: "v2", base: {}, sent: sentOf(AGREED) } });
			expect(summaryAfter(back)).toMatchObject({ cancelled: false, summary: "Call the bank", start: AT_10 });
			expectAction(decideFor(task(), null, GONE), { kind: "create", putBack: false });
		});
	});

	const renamedThere = edited(textOf(AGREED), { title: "Call Sam" });
	it.each<[string, string, CalendarTask, object, boolean]>([
		["as it was", textOf(AGREED), AGREED, {}, false],
		["renamed there", renamedThere, task({ title: "Call Sam" }), { title: "Call Sam" }, false],
		["with text of the user", edited(textOf(AGREED), { more: ["LOCATION:Room 4"] }), AGREED, {}, true],
	])("an event whose cancellation clears the date is deleted with it, so it does not stay crossed out: %s", (_name, text, says, lost, hadUserText) => {
		const remove = { kind: "delete", etag: "v2", link: { etag: "v2", base: syncedValues(says), sent: {} }, lost, hadUserText };
		const crossedOut = there(cancelledOf(text));
		expect(decideFor(task(), linkOf(), crossedOut)).toEqual({ kind: "clear", remove });
		// The link stored with the clearing: an answer that is lost, or an Undo, tells nothing again.
		const link = linkOf(AGREED, remove.link);
		expectAction(decideFor(task(NO_DATE), link, crossedOut), { kind: "delete", etag: "v2", lost: {}, hadUserText: false });
		expect(decideFor(task(NO_DATE), link, GONE)).toEqual({ kind: "unlink" });
		expectAction(decideFor(task(), link, crossedOut), { kind: "sync", patch: {}, lost: {}, putBack: false });
		expectAction(decideFor(task(), link, GONE), { kind: "create", putBack: false });
	});

	it("an event is deleted at the version it has now, and what the calendar had changed is told", () => {
		const deletedAt = (etag: string, says: CalendarTask, lost: object) => ({ kind: "delete", etag, link: { etag, base: syncedValues(says), sent: {} }, lost, hadUserText: false });
		expect(decideFor(task(NO_DATE), linkOf(), there(textOf(AGREED), "v1"))).toEqual(deletedAt("v1", AGREED, {}));
		const moved = there(edited(textOf(AGREED), { start: AT_15, end: timed("2027-01-06T15:45", BERLIN) }));
		expect(decideFor(task(NO_DATE), linkOf(), moved)).toEqual(deletedAt("v2", task({ scheduled: AT_15 }), { scheduled: AT_15 }));
		expect(decideFor(null, linkOf(), moved)).toEqual(deletedAt("v2", task({ scheduled: AT_15 }), { scheduled: AT_15 }));
		expect(decideFor(null, linkOf(), there(edited(textOf(AGREED), { more: ["DTSTAMP:20270101T000000Z"] })))).toEqual(deletedAt("v2", AGREED, {}));
	});

	const withText = edited(textOf(AGREED), { more: ["DESCRIPTION:Ask for Lee"] });
	const deadlineOnly = textOf(task({ deadline: day("2027-01-09") }));
	const created = { etag: null, base: {}, sent: sentOf(AGREED) };
	const deleting = { sent: {} };
	it.each<[string, Task | null, string, string, Partial<CalendarLink>, boolean]>([
		["our deadline line only", task(NO_DATE), deadlineOnly, "v2", {}, false],
		["text", task(NO_DATE), withText, "v2", {}, true],
		["text, at the version of the link", task(NO_DATE), withText, "v1", {}, true],
		["a place", task(REPEATS), edited(textOf(AGREED), { more: ["LOCATION:Room 4"] }), "v2", {}, true],
		["text, the task in the Trash", null, withText, "v2", {}, true],
		["text, the agreed values not known", null, withText, "v1", { base: {} }, true],
		["none, the agreed values not known", null, textOf(AGREED), "v1", { base: {} }, false],
		["text, after a create without an answer", task(NO_DATE), withText, "v2", created, true],
		["text, told of already when a delete without an answer was stored", task(NO_DATE), withText, "v1", deleting, false],
		["text, the event changed since a delete without an answer", task(NO_DATE), withText, "v2", deleting, true],
		["text, after another send without an answer", task(NO_DATE), withText, "v1", { sent: sentOf(AGREED) }, true],
		["text, the event cancelled", null, cancelledOf(withText), "v2", {}, true],
	])("an event is deleted whatever it holds, and says whether text of the user goes with it: %s", (_name, t, text, etag, link, hadUserText) => {
		expect(decideFor(t, linkOf(AGREED, link), there(null, etag))).toEqual({ kind: "read" });
		expectAction(decideFor(t, linkOf(AGREED, link), there(text, etag)), { kind: "delete", etag, hadUserText });
	});

	it("nothing is read for a finished task whose event says so already", () => {
		expect(decideFor(task(DONE), linkOf(task(DONE)), there(null, "v1"))).toEqual({ kind: "nothing" });
	});

	it("without a version the event is read, whatever the task", () => {
		for (const t of [task(), task(NO_DATE), null]) expect(decideFor(t, linkOf(AGREED, { etag: null }), there(null, "v1")).kind).toBe("read");
	});

	it("a move to the same moment in another zone is no change: only the link learns it", () => {
		const t = task({ scheduled: timed("2027-01-05T18:00", "Asia/Tokyo") });
		expect(decideFor(t, linkOf(), there(textOf(AGREED), "v1"))).toEqual({ kind: "sync", patch: {}, lost: {}, link: { etag: "v1", base: syncedValues(t) }, send: null, rewrite: false, putBack: false });
	});
});

describe("a link whose agreed values are not known", () => {
	const unknown = linkOf(AGREED, { base: {} });

	it("after a backup was restored the older task wins where the two differ, and what the calendar had is told", () => {
		const old = task({ title: "Call the old bank" });
		const action = synced(decideFor(old, unknown, there(edited(textOf(AGREED), { start: AT_15, end: timed("2027-01-06T15:45", BERLIN) }))));
		expectAction(action, { patch: {}, lost: { title: "Call the bank", scheduled: AT_15 } });
		expect(summaryAfter(action)).toMatchObject({ summary: "Call the old bank", start: AT_10 });
	});

	it.each<[string, Task | null, EventState, Partial<CalendarAction>]>([
		["an event deleted since comes back, or the restore would be undone", task(), GONE, { kind: "create", putBack: true }],
		["an event cancelled since comes back", task(), there(cancelled), { kind: "sync", putBack: true }],
		["the event of a finished task that was deleted stays deleted", task(DONE), GONE, { kind: "unlink" }],
		["an event at the version of the link is read too", task(), there(null, "v1"), { kind: "read" }],
		["an event of a task without a date is deleted, and its date is told", task(NO_DATE), there(textOf(AGREED)), { kind: "delete", lost: { scheduled: AT_10 } }],
		["an event of a task in the Trash is deleted", null, there(textOf(AGREED)), { kind: "delete", lost: {} }],
	])("%s", (_name, t, event, action) => {
		expectAction(decideFor(t, unknown, event), action);
	});
});

describe("a send whose answer was lost", () => {
	type Sending = Extract<CalendarAction, { link: unknown }>;
	const sending = (action: CalendarAction): Sending => {
		if (!("link" in action)) throw new Error(`expected something to send, got ${JSON.stringify(action)}`);
		return action;
	};
	/** The link as it is stored before the request. */
	const stored = (action: CalendarAction): CalendarLink => linkOf(AGREED, sending(action).link);
	const textOfSend = (action: CalendarAction): string => (sending(action) as { send: string }).send;
	const quiet = { patch: {}, lost: {}, rewrite: false, putBack: false };
	const DAY_LATER = timed("2027-01-06T10:45", BERLIN);

	const moved = decideFor(task({ scheduled: AT_15 }), linkOf(), there(textOf(AGREED), "v1"));
	it.each<[string, Task, string, object, DateSpec | null]>([
		["nothing more was changed", task({ scheduled: AT_15 }), textOfSend(moved), { ...quiet, link: { etag: "v2", base: syncedValues(task({ scheduled: AT_15 })) }, send: null }, null],
		["the date was put back: that goes out", task(), textOfSend(moved), quiet, AT_10],
		["the task was moved on: that goes out", task({ scheduled: AT_18 }), textOfSend(moved), quiet, AT_18],
		["the calendar renamed it: that is taken", task({ scheduled: AT_15 }), edited(textOfSend(moved), { title: "Call Sam" }), { ...quiet, patch: { title: "Call Sam" }, send: null }, null],
		["it had not arrived: it goes out again", task({ scheduled: AT_15 }), textOf(AGREED), quiet, AT_15],
		["it had not arrived and the date was put back: nothing goes out", task(), textOf(AGREED), { ...quiet, send: null }, null],
		["it had not arrived and the calendar renamed the event: both are kept", task({ scheduled: AT_15 }), edited(textOf(AGREED), { title: "Call Sam" }), { ...quiet, patch: { title: "Call Sam" } }, AT_15],
	])("is no change made in the calendar: %s", (_name, t, text, expected, sent) => {
		const action = synced(decideFor(t, stored(moved), there(text)));
		expectAction(action, expected);
		expect((summaryAfter(action) as { start?: DateSpec } | null)?.start ?? null).toEqual(sent);
	});

	const created = decideFor(task(), null, UNLISTED);
	const putBack = decideFor(task({ scheduled: AT_15 }), linkOf(), GONE);
	it.each<[string, CalendarAction, Task | null, EventState, object]>([
		["a create that failed is a plain create again", created, task(), GONE, { kind: "create", putBack: false }],
		["the list does not show it: the server is asked first", created, task(), UNLISTED, { kind: "read" }],
		["the return of a deleted event that failed is told of once", putBack, task({ scheduled: AT_15 }), GONE, { kind: "create", putBack: false }],
		["the return failed and the old date was put back: no reason to clear it", putBack, task(), GONE, { kind: "create", putBack: false }],
		["the event is there: nothing is left to do", created, task(), there(textOfSend(created)), { kind: "sync", ...quiet, send: null }],
		["the event is there and the calendar moved it: that is taken", created, task(), there(edited(textOfSend(created), { start: AT_15, end: timed("2027-01-06T15:45", BERLIN) })), { kind: "sync", ...quiet, patch: { scheduled: AT_15 }, send: null }],
		["the event is there and the date was cleared here: it is deleted", created, task(NO_DATE), there(textOfSend(created)), { kind: "delete", etag: "v2", lost: {} }],
		["the event is not there and the date was cleared here: only the link goes", created, task(NO_DATE), GONE, { kind: "unlink" }],
	])("of a new event: %s", (_name, before, t, event, expected) => {
		expectAction(decideFor(t, stored(before), event), expected);
	});

	it.each<[string, Task, CalendarLink | null, boolean]>([
		["after the clearing was undone", task(), null, false],
		["of a task that was moved here", task({ scheduled: AT_15 }), linkOf(), true],
		["after a backup was restored", task(), linkOf(AGREED, { base: {} }), true],
	])("of a cancelled event on its way back clears nothing and is told of once: %s", (_name, t, link, told) => {
		const first = synced(decideFor(t, link, there(cancelled)));
		expectAction(first, { putBack: told, link: { etag: "v2", base: {}, sent: sentOf(t) } });
		expect(decideFor(t, stored(first), there(cancelled))).toEqual({ ...first, putBack: false });
		const renamed = { ...t, title: "Call Ann" };
		const again = synced(decideFor(renamed, stored(first), there(cancelled, "v3")));
		expectAction(again, quiet);
		expect(summaryAfter(again)).toMatchObject({ summary: "Call Ann", start: t.scheduled, cancelled: false });
		expectAction(decideFor(t, stored(first), there(textOfSend(first), "v3")), { kind: "sync", ...quiet, send: null });
	});

	const movedThere = edited(textOf(AGREED), { start: AT_15, end: timed("2027-01-06T15:45", BERLIN) });
	const cleared = decideFor(task(NO_DATE), linkOf(), there(textOf(AGREED)));
	const clearedAfterMove = decideFor(task(NO_DATE), linkOf(), there(movedThere));
	it.each<[string, CalendarAction, Task | null, EventState, object]>([
		["the date was put back and the event is gone: it is made again", cleared, task(), GONE, { kind: "create", putBack: false }],
		["the task got another date and the event is gone: it is made again", cleared, task({ scheduled: AT_15 }), GONE, { kind: "create", putBack: false }],
		["the date was put back and the event is there: it is sent, or the delete could still arrive", cleared, task(), there(textOf(AGREED)), { kind: "sync", ...quiet, link: { etag: "v2", base: {}, sent: sentOf(AGREED) } }],
		["the date was put back and the event was cancelled before: it comes back without a word", decideFor(task(NO_DATE), linkOf(), there(cancelled)), task(), there(cancelled), { kind: "sync", ...quiet, putBack: false }],
		["the date was put back and the event was cancelled since: it comes back, and the user is told", cleared, task(), there(cancelled, "v3"), { kind: "sync", ...quiet, putBack: true, link: { etag: "v3", base: {}, sent: sentOf(AGREED) } }],
		["the date was put back and the event was moved and cancelled since: it comes back at its new date", cleared, task(), there(cancelledOf(movedThere), "v3"), { kind: "sync", patch: { scheduled: AT_15 }, lost: {}, putBack: true }],
		["the task has no date still and the event is gone: the link goes", cleared, task(NO_DATE), GONE, { kind: "unlink" }],
		["the task has no date still and the event is there: it is deleted, and no change is told of twice", clearedAfterMove, task(NO_DATE), there(movedThere), { kind: "delete", lost: {} }],
	])("of a delete: %s", (_name, before, t, event, expected) => {
		expectAction(decideFor(t, stored(before), event), expected);
	});

	it("of an event that goes back from several days to one is told of once", () => {
		const long = edited(textOf(AGREED), { end: timed("2027-01-07T10:00", BERLIN) });
		const first = synced(decideFor(task(), linkOf(), there(long)));
		expectAction(first, { patch: {}, lost: {}, rewrite: true });
		expect(decideFor(task(), stored(first), there(long))).toEqual({ ...first, rewrite: false, link: { ...first.link, base: { ...first.link.base, mark: NOW } } });
		// Made longer while something else was on its way: not told of yet.
		const renamed = decideFor(task({ title: "Call Ann" }), linkOf(), there(textOf(AGREED), "v1"));
		expectAction(decideFor(task({ title: "Call Ann" }), stored(renamed), there(edited(textOfSend(renamed), { end: DAY_LATER }))), { kind: "sync", rewrite: true, lost: {} });
	});

	it("of an event that goes back from several days to one is told of again when the mark is gone and the event is long still", () => {
		const long = edited(textOf(AGREED), { end: timed("2027-01-07T10:00", BERLIN) });
		const sent = decideFor(task(), linkOf(), there(long));
		expectAction(decideFor(task(), stored(sent), there(unmarked(long), "v3")), { kind: "sync", patch: {}, lost: {}, rewrite: true });
	});

	it("of a rename that had not arrived leaves a ✓ of the older title's own in place", () => {
		const list = task({ title: "✓ list" });
		const renamed = decideFor(task({ title: "Call Ann" }), linkOf(list), there(textOf(list), "v1"));
		expectAction(decideFor(list, stored(renamed), there(textOf(list))), { kind: "sync", ...quiet, send: null });
		expectAction(decideFor(list, stored(renamed), there(edited(textOf(list), { title: "Call Sam" }))), { kind: "sync", ...quiet, patch: { title: "Call Sam" }, send: null });
	});

	it("of a task longer than a day still lets the user know when the calendar makes the event longer", () => {
		const long = task({ plannedDurationMin: 2000 });
		const renamed = decideFor({ ...long, title: "Call Ann" }, linkOf(long), there(textOf(long), "v1"));
		const longer = edited(textOfSend(renamed), { end: timed("2027-01-09T10:00", BERLIN) });
		expectAction(decideFor({ ...long, title: "Call Ann" }, stored(renamed), there(longer)), { kind: "sync", patch: {}, lost: {}, rewrite: true });
	});

	// Whether the calendar had the newer value when the event was deleted cannot be known, so no date is cleared.
	it.each<[string, readonly [Task, ...Task[]], Task]>([
		["moved", [task({ scheduled: AT_15 })], task({ scheduled: AT_15 })],
		["moved, and the date was put back", [task({ scheduled: AT_15 })], task()],
		["moved, and the date was put back and sent, without an answer too", [task({ scheduled: AT_15 }), task()], task()],
		["finished, and the task was opened again", [task(DONE)], task()],
	])("clears no date of an event that was deleted after it: %s", (_name, [before, ...later], t) => {
		const over = there(textOf(AGREED), "v1");
		const sent = later.reduce((last, next) => decideFor(next, stored(last), over), decideFor(before, linkOf(), over));
		expectAction(decideFor(t, stored(sent), GONE), { kind: "create", putBack: true });
		expectAction(decideFor(t, stored(sent), there(cancelledOf(unmarked(textOfSend(sent))))), { kind: "sync", putBack: true });
	});

	it.each<[string, Task, Task]>([
		["the ✓ was sent first, then the task was opened again", task(), task(DONE)],
		["the ✓ was taken off first", task(DONE), task()],
	])("keeps the doubt whether an event said that its task was finished, also once more was sent: %s", (_name, agreed, before) => {
		const first = decideFor(before, linkOf(agreed), there(textOf(agreed), "v1"));
		const renamed = task({ title: "Call Ann" });
		const second = decideFor(renamed, stored(first), there(unmarked(textOfSend(first))), { now: LAST });
		expectAction(decideFor(renamed, stored(second), GONE), { kind: "create", putBack: true });
	});

	// A cancelled event can be read, so its mark tells what it said when it was cancelled.
	it.each<[string, Task, Task, boolean, CalendarAction["kind"]]>([
		["the move had arrived: its date is cleared", task({ scheduled: AT_15 }), task({ scheduled: AT_15 }), true, "clear"],
		["the move had arrived and the date was put back: the event comes back", task({ scheduled: AT_15 }), task(), true, "sync"],
		["the move had not arrived: the event comes back", task({ scheduled: AT_15 }), task({ scheduled: AT_15 }), false, "sync"],
		["the move had not arrived and the date was put back: it is cleared", task({ scheduled: AT_15 }), task(), false, "clear"],
		["the ✓ had arrived and the task was opened again: the event comes back", task(DONE), task(), true, "sync"],
		["the ✓ had not arrived and the task was opened again: the date is cleared", task(DONE), task(), false, "clear"],
		["a new title had arrived: the date is cleared", task({ title: "Call Ann" }), task({ title: "Call Ann" }), true, "clear"],
	])("of an event that was cancelled after it is judged by the mark: %s", (_name, before, t, arrived, kind) => {
		const sent = decideFor(before, linkOf(), there(textOf(AGREED), "v1"));
		const action = decideFor(t, stored(sent), there(cancelledOf(arrived ? textOfSend(sent) : textOf(AGREED)), "v3"));
		expectAction(action, kind === "clear" ? { kind } : { kind, putBack: true });
	});

	it.each<[string, (text: string) => string]>([
		["with its mark", (text) => text],
		["without a mark: it was never there before", unmarked],
	])("of a new event that is there and was cancelled: its date is cleared, %s", (_name, written) => {
		expectAction(decideFor(task(), stored(created), there(cancelledOf(written(textOfSend(created))))), { kind: "clear", remove: { lost: {}, hadUserText: false } });
		expectAction(decideFor(task(), stored(created), there(edited(written(textOfSend(created)), { title: "Call Sam" }))), { kind: "sync", patch: { title: "Call Sam" }, lost: {} });
	});

	describe("of a cancelled event on its way back", () => {
		const t = task({ scheduled: AT_15 });
		const back = decideFor(t, linkOf(), there(cancelled));
		it.each<[string, string, object]>([
			["it had arrived and was cancelled again: the date is cleared", cancelledOf(textOfSend(back)), { kind: "clear" }],
			["the same, the mark dropped: it cannot be told, so it comes back with a notice", unmarked(cancelledOf(textOfSend(back))), { kind: "sync", putBack: true }],
			["the calendar took the cancellation off itself: Logwell wins, and its date is told", textOf(AGREED), { kind: "sync", patch: {}, lost: { scheduled: AT_10 }, putBack: false }],
			["the same, the mark dropped", unmarked(textOf(AGREED)), { kind: "sync", patch: {}, lost: { scheduled: AT_10 }, putBack: false }],
			["it had arrived and the calendar moved it: that is taken", edited(textOfSend(back), { start: AT_18, end: timed("2027-01-07T18:45", BERLIN) }), { kind: "sync", patch: { scheduled: AT_18 }, lost: {} }],
		])("%s", (_name, text, expected) => {
			expectAction(decideFor(t, stored(back), there(text, "v3")), expected);
		});

		it("the task goes to the Trash first: the event is deleted, and nothing of it is told again", () => {
			for (const now of [null, task(NO_DATE)]) expectAction(decideFor(now, stored(back), there(cancelled)), { kind: "delete", lost: {} });
		});
	});

	it("of an event that was deleted, and is there again from the calendar's own trash: Logwell wins, and its date is told", () => {
		expectAction(decideFor(task({ scheduled: AT_15 }), stored(putBack), there(textOf(AGREED), "v3")), { kind: "sync", patch: {}, lost: { scheduled: AT_10 } });
	});

	// Only the answer of the server closes a request, or an event that shows that it was settled. While the event has the
	// version the request named, it can still arrive, however late: that both sides say the same proves nothing.
	const says = (action: CalendarAction, text: string): EventState => (sending(action).kind === "delete" ? GONE : there(text, "v2"));
	const finishedCancelled = decideFor(task({ scheduled: AT_15 }), linkOf(), there(cancelled, "v1"));
	describe.each<[string, CalendarAction, Task, string]>([
		["a move, and the date was put back", moved, task(), textOf(AGREED)],
		["a move, and a new title came with the old date", moved, task({ title: "Call Ann" }), textOf(AGREED)],
		["a move, sent once more", moved, task({ scheduled: AT_15 }), textOf(AGREED)],
		["a move of an event that had no mark, and the date was put back", moved, task(), unmarked(textOf(AGREED))],
		["a delete, undone", decideFor(null, linkOf(), there(textOf(AGREED), "v1")), task(), textOf(AGREED)],
		["a delete, undone, and the task was moved", decideFor(null, linkOf(), there(textOf(AGREED), "v1")), task({ scheduled: AT_15 }), textOf(AGREED)],
		["a delete after a move, both undone", decideFor(null, stored(moved), there(textOf(AGREED), "v1"), { now: NOW }), task(), textOf(AGREED)],
		["the return of a cancelled event, finished since", finishedCancelled, task({ ...DONE, scheduled: AT_15 }), cancelled],
		["the delete of a cancelled event whose date was cleared, undone", decideFor(null, linkOf(), there(cancelled, "v1")), task(), cancelled],
	])("stays open while the event has the version it named: %s", (_name, first, t, text) => {
		const second = synced(decideFor(t, stored(first), there(text, "v1"), { now: LAST }));
		const third = "2026-12-28T10:00:00.000Z";

		it("so there is something to send, whatever both sides say, and nothing is told of", () => {
			expect(decideFor(t, stored(first), there(null, "v1"))).toEqual({ kind: "read" });
			expectAction(second, quiet);
			expect(second.link).toMatchObject({ etag: "v1", sent: { ...syncedValues(t), mark: LAST } });
			expect(summaryAfter(second)).toMatchObject({ mark: LAST, cancelled: false, start: t.scheduled });
		});

		it("the second was answered: nothing is sent again, and the server refuses the first", () => {
			expect(decideFor(t, linkOf(AGREED, { etag: "v2", base: baseAfter(second) }), there(null, "v2"))).toEqual({ kind: "nothing" });
		});

		it("the second got no answer either: it arrived, or it is sent again", () => {
			const link = stored(second);
			expect(decideFor(t, link, there(second.send, "v2"))).toEqual({ kind: "sync", ...quiet, link: { etag: "v2", base: baseAfter(second) }, send: null });
			const again = synced(decideFor(t, link, there(text, "v1"), { now: third }));
			expect(again).toEqual({ ...second, link: { ...second.link, sent: { ...second.link.sent, mark: third } }, send: again.send });
			expect(summaryAfter(again)).toMatchObject({ ...summaryAfter(second), mark: third });
		});

		it.each<[string, (sent: string) => string]>([
			["as it was sent", (sent) => sent],
			["and the calendar app changed it, without its mark", (sent) => unmarked(edited(sent, { more: ["LOCATION:Room 4"] }))],
		])("the first arrived before the second, which was refused: what Logwell says goes out, %s", (_case, write) => {
			const event = says(first, write((first as { send: string }).send ?? ""));
			for (const link of [stored(second), stored(decideFor(t, stored(second), there(text, "v1"), { now: third }))]) {
				const next = decideFor(t, link, event);
				if (event === GONE) expectAction(next, { kind: "create", putBack: false });
				else {
					expectAction(next, { kind: "sync", patch: {}, putBack: false });
					expect(readEvent(synced(next).send ?? (event as { text: string }).text, BERLIN)).toMatchObject({ start: t.scheduled, cancelled: false });
				}
			}
		});
	});

	it("is not told from a change in the calendar by the date alone: it arrived, was sent again and the date was put back since", () => {
		// The first move arrives just before the second one, which says the same and is refused.
		const again = decideFor(task({ scheduled: AT_15 }), stored(moved), there(textOf(AGREED), "v1"), { now: LAST });
		expectAction(decideFor(task(), stored(again), there(textOfSend(moved), "v2")), { kind: "sync", patch: {}, lost: { scheduled: AT_15 } });
		// The mark of the event as it was before says that it is none of them, so a change of the calendar is taken.
		expectAction(decideFor(task({ scheduled: AT_15 }), stored(again), there(edited(textOf(AGREED), { title: "Call Sam" }), "v2")), { kind: "sync", patch: { title: "Call Sam" }, lost: {} });
	});

	it("of a new event that was sent twice: the first one arrived, and the calendar app dropped its mark", () => {
		const again = decideFor(task({ scheduled: AT_15 }), stored(created), GONE, { now: LAST });
		expectAction(again, { kind: "create", putBack: false });
		expectAction(decideFor(task({ scheduled: AT_15 }), stored(again), GONE), { kind: "create", putBack: false });
		expectAction(decideFor(task({ scheduled: AT_15 }), stored(again), there(unmarked(textOfSend(created)))), { kind: "sync", patch: {}, lost: { scheduled: AT_10 } });
	});

	it("of a new event that was sent twice, and its task went to the Trash: what the calendar changes is told until it is deleted", () => {
		const again = decideFor(task(), stored(created), GONE, { now: LAST });
		const remove = decideFor(null, stored(again), there(textOfSend(created), "v1"));
		expectAction(remove, { kind: "delete", etag: "v1", lost: {}, link: { etag: "v1", base: syncedValues(AGREED), sent: {} } });
		expectAction(decideFor(null, stored(remove), there(edited(textOfSend(created), { title: "Call Sam" }), "v2")), { kind: "delete", lost: { title: "Call Sam" } });
		expectAction(decideFor(null, stored(again), there(edited(textOfSend(created), { title: "Call Sam" }), "v2")), { kind: "delete", lost: { title: "Call Sam" } });
	});

	it("of a ✓ that arrived after all, just before the task was sent as open: a deletion then clears no date", () => {
		const first = decideFor(task(DONE), linkOf(), there(textOf(AGREED), "v1"));
		const second = decideFor(task(), stored(first), there(textOf(AGREED), "v1"), { now: LAST });
		const third = decideFor(task(), stored(second), there(textOfSend(first), "v2"));
		expectAction(third, { kind: "sync", patch: {}, lost: {} });
		expectAction(decideFor(task(), stored(third), GONE), { kind: "create", putBack: true });
	});

	it("of a delete over a move that arrived after all tells what the event said then", () => {
		const remove = decideFor(null, stored(moved), there(textOf(AGREED), "v1"), { now: LAST });
		const dragged = edited(textOfSend(moved), { start: AT_18, end: timed("2027-01-07T18:45", BERLIN) });
		expectAction(decideFor(null, stored(remove), there(dragged, "v3")), { kind: "delete", lost: { scheduled: AT_18 } });
		expectAction(decideFor(task(), stored(remove), there(dragged, "v3")), { kind: "sync", patch: {}, lost: { scheduled: AT_18 } });
	});

	it("is followed by a second one that is judged on its own", () => {
		const t = task({ scheduled: AT_18 });
		const second = synced(decideFor(t, stored(moved), there(textOfSend(moved), "v2"), { now: LAST }));
		expect(second.link).toEqual({ etag: "v2", base: syncedValues(task({ scheduled: AT_15 })), sent: { ...syncedValues(t), mark: LAST } });
		const link = stored(second);
		const draggedTo = (text: string, day: string): EventState => there(edited(text, { start: timed(`2027-01-${day}T09:00`, BERLIN), end: timed(`2027-01-${day}T09:45`, BERLIN) }), "v3");
		const dragged = timed("2027-01-11T09:00", BERLIN);
		// The mark of the first send says that the second did not arrive.
		expectAction(decideFor(t, link, there(textOfSend(moved), "v2")), { ...quiet, link: { etag: "v2", base: { ...syncedValues(task({ scheduled: AT_15 })), mark: LATER }, sent: sentOf(t) } });
		expectAction(decideFor(t, link, draggedTo(textOfSend(moved), "11")), { patch: {}, lost: { scheduled: dragged } });
		expectAction(decideFor(t, link, draggedTo(textOfSend(second), "11")), { patch: { scheduled: dragged }, lost: {} });
		expectAction(decideFor(t, link, draggedTo(unmarked(textOfSend(second)), "11")), { patch: {}, lost: { scheduled: dragged } });
	});

	it("of a task in the Trash tells what the calendar changed since, and in doubt what the task did not say last", () => {
		const text = textOfSend(moved);
		const dragged = { start: AT_18, end: timed("2027-01-07T18:45", BERLIN) };
		expectAction(decideFor(null, stored(moved), there(text)), { kind: "delete", lost: {} });
		expectAction(decideFor(null, stored(moved), there(unmarked(text))), { kind: "delete", lost: {} });
		for (const event of [edited(text, dragged), unmarked(edited(text, dragged)), edited(textOf(AGREED), dragged)]) {
			expectAction(decideFor(null, stored(moved), there(event)), { kind: "delete", lost: { scheduled: AT_18 } });
		}
	});

	it.each<[string, (sent: string) => string, "free" | "chosen"]>([
		["a new title only", (sent) => edited(sent, { title: "Call Sam" }), "free"],
		["a new title only, the mark dropped", (sent) => unmarked(edited(sent, { title: "Call Sam" })), "free"],
		["the time made a day before the send could arrive", () => edited(textOf(AGREED), { start: day("2027-01-05"), end: day("2027-01-06") }), "free"],
		["busy", (sent) => edited(sent, { more: ["TRANSP:OPAQUE"] }), "chosen"],
		["busy, the mark dropped: Logwell may have written it, but in doubt it stays", (sent) => unmarked(edited(sent, { more: ["TRANSP:OPAQUE"] })), "chosen"],
	])("knows whether the user chose free or busy since: %s", (_name, change, shownAs) => {
		const wholeDay = task({ scheduled: day("2027-01-05") });
		const sent = decideFor(wholeDay, linkOf(), there(textOf(AGREED), "v1"));
		const action = synced(decideFor(wholeDay, stored(sent), there(change(textOfSend(sent)))));
		expect(baseAfter(action).shownAs).toBe(shownAs);
	});

	it("leaves the deletion of an event clear the date when what was sent was not about it", () => {
		const renamed = task({ title: "Call Ann" });
		const link = stored(decideFor(renamed, linkOf(), there(textOf(AGREED), "v1")));
		expect(decideFor(renamed, link, GONE)).toEqual({ kind: "clear", remove: null });
		expectAction(decideFor(renamed, link, there(cancelled)), { kind: "clear", remove: { lost: {} } });
	});

	it.each<[string, CalendarAction, string]>([
		["a create that arrived", created, textOfSend(created)],
		["a delete that was refused, for the event had changed", cleared, edited(textOf(AGREED), { more: ["LOCATION:Room 4"] })],
	])("that was settled does not make a later deletion look like its own: %s", (_name, first, text) => {
		const renamed = task({ title: "Call Ann" });
		const second = synced(decideFor(renamed, stored(first), there(text, "v3"), { now: LAST }));
		expect(second.link).toEqual({ etag: "v3", base: syncedValues(AGREED), sent: { ...syncedValues(renamed), mark: LAST } });
		expect(decideFor(renamed, stored(second), GONE)).toEqual({ kind: "clear", remove: null });
	});
});

// Every change sent with its answer lost, then every edit of one field there, here or on both sides. What is expected
// follows from what really happened; the rules see only the link and the event.

const FIELD_NAMES = ["title", "scheduled", "plannedDurationMin"] as const;
type Field = (typeof FIELD_NAMES)[number];
type Values = Pick<Task, Field>;
interface LostAnswer {
	name: string;
	/** What both sides said, what was sent over it, and what each side says after an edit of its own. */
	agreed: Values;
	sent: Values;
	calendar: Values;
	here: Values;
}
const LOST_ANSWERS: readonly LostAnswer[] = [
	{
		name: "a time",
		agreed: { title: "Call the bank", scheduled: AT_10, plannedDurationMin: 45 },
		sent: { title: "Call Ann", scheduled: AT_15, plannedDurationMin: 90 },
		calendar: { title: "Call Sam", scheduled: AT_18, plannedDurationMin: 120 },
		here: { title: "Call Max", scheduled: day("2027-01-08"), plannedDurationMin: 15 },
	},
	{
		name: "a day that gets a time",
		agreed: { title: "Call the bank", scheduled: day("2027-01-05"), plannedDurationMin: 45 },
		sent: { title: "Call Ann", scheduled: day("2027-01-06"), plannedDurationMin: 90 },
		calendar: { title: "Call Sam", scheduled: AT_18, plannedDurationMin: 120 },
		here: { title: "Call Max", scheduled: AT_15, plannedDurationMin: 15 },
	},
];

describe.each(LOST_ANSWERS)("no edit is lost without a word after a lost answer: $name", ({ agreed, sent, calendar, here }) => {
	const only = (values: Values, field: Field): Partial<Values> => ({ [field]: values[field] });
	const FIRST: [string, readonly Field[]][] = [["the title", ["title"]], ["the start", ["scheduled"]], ["the length", ["plannedDurationMin"]], ["everything", FIELD_NAMES]];
	// The event of a day does not say the length, so a new length alone is never sent.
	const rows = FIRST.filter(([first]) => first !== "the length" || agreed.scheduled!.kind === "datetime").flatMap(([first, fields]) => [true, false].flatMap((arrived) => [true, false].map((marked) => ({ first, fields, arrived, marked }))));

	it.each(rows)("$first was sent, arrived: $arrived, the mark kept: $marked", ({ fields, arrived, marked }) => {
		const before = task(agreed);
		const moved = { ...before, ...Object.fromEntries(fields.map((f) => [f, sent[f]])) };
		const send = synced(decideFor(moved, linkOf(before), there(textOf(before), "v1")));
		const link = linkOf(before, send.link);
		const truth = arrived ? moved : before;
		for (const field of FIELD_NAMES) {
			for (const [there_, theirs] of Object.entries({ none: truth, agreed, sent, calendar })) {
				for (const [here_, ours] of Object.entries({ none: moved, agreed, sent, here })) {
					const label = `${field}, in the calendar: ${there_}, in Logwell: ${here_}`;
					const event = { ...truth, ...only(theirs, field) };
					const now = { ...moved, ...only(ours, field) };
					const isEdited = event[field] !== truth[field];
					const text = isEdited
						? edited(arrived ? send.send! : textOf(before), { title: event.title, start: event.scheduled!, end: addMinutes(event.scheduled!, event.plannedDurationMin!) })
						: arrived ? send.send! : textOf(before);
					const action = decideFor(now, link, there(marked ? text : unmarked(text), isEdited ? "v3" : arrived ? "v2" : "v1"), { now: LAST });
					const { patch, lost } = synced(action);

					for (const f of FIELD_NAMES) {
						// An event on a day has no length to compare.
						const isSaid = f !== "plannedDurationMin" || event.scheduled!.kind === "datetime";
						const isApart = isSaid && event[f] !== now[f];
						const inDoubt = !marked && (arrived || isEdited) && fields.includes(f);
						const isTheirs = event[f] !== truth[f];
						const isOurs = now[f] !== truth[f];
						expect(patch[f], `${label}: ${f} taken`).toEqual(isApart && isTheirs && !isOurs && !inDoubt ? event[f] : undefined);
						expect(lost[f], `${label}: ${f} told`).toEqual(isApart && (inDoubt || (isTheirs && isOurs)) ? event[f] : undefined);
					}
					// Afterwards both sides say the same, and an open send is either replaced or closed.
					const after = { ...now, ...patch };
					const final = synced(action).send ?? text;
					expect(updatedEvent(final, after, LAST), label).toBe(final);
					expect(synced(action).link.sent?.mark, label).toBe(synced(action).send === null ? undefined : LAST);
				}
			}
		}
	});
});

describe("a finished task that was opened again before the sync", () => {
	it.each<[string, CalendarTask, EventState, object]>([
		["its event was deleted: it comes back", task(DONE), GONE, { kind: "create", putBack: true }],
		["its event was cancelled: it comes back", task(DONE), there(edited(textOf(task(DONE)), { more: ["STATUS:CANCELLED"] })), { kind: "sync", putBack: true }],
		["its event was deleted and never said that it was finished: the date is cleared", task(), GONE, { kind: "clear" }],
	])("%s", (_name, agreed, event, expected) => {
		expectAction(decideFor(task(), linkOf(agreed), event), expected);
	});
});

describe("an event a task cannot follow", () => {
	it.each<[string, DateSpec, DateSpec, DateSpec, object]>([
		["a day over four days", day("2027-01-05"), day("2027-01-05"), day("2027-01-09"), {}],
		["a day over two days, moved", day("2027-01-05"), day("2027-01-07"), day("2027-01-09"), { scheduled: day("2027-01-07") }],
		["a time over two days", AT_10, AT_10, timed("2027-01-07T10:00", BERLIN), {}],
	])("goes back to the length of the task, and the user is told: %s", (_name, scheduled, start, end, patch) => {
		const t = task({ scheduled });
		const action = synced(decideFor(t, linkOf(t), there(edited(textOf(t), { start, end }))));
		expectAction(action, { patch, lost: {}, rewrite: true });
		expect(summaryAfter(action)).toMatchObject({ start, multiDay: false });
	});

	it("is none when the task itself is that long", () => {
		const long = task({ plannedDurationMin: 2000 });
		expectAction(decideFor(long, linkOf(long), there(textOf(long))), { kind: "sync", patch: {}, lost: {}, rewrite: false, send: null });
		// Made shorter here, the send failed: the older length in the event is Logwell's own.
		const shorter = decideFor(task(), linkOf(long), there(textOf(long), "v1"));
		expectAction(shorter, { patch: {}, lost: {}, rewrite: false });
		expect(decideFor(task(), linkOf(long, synced(shorter).link), there(textOf(long), "v1"))).toEqual({ ...shorter, link: { ...synced(shorter).link, base: { ...syncedValues(long), mark: NOW } } });
	});
});

// The event of a day has no length, so the calendar app gives one of its own when it gets a time.
describe("a day that gets a time in the calendar", () => {
	it.each<[string, number | null, number, object]>([
		["the estimate stays and goes out, and the length of the calendar is told", 120, 120, { patch: { scheduled: AT_10 }, lost: { plannedDurationMin: 60 } }],
		["an estimate as long as an event without one stays too", 30, 30, { patch: { scheduled: AT_10 }, lost: { plannedDurationMin: 60 } }],
		["without an estimate the length of the calendar is taken", null, 60, { patch: { scheduled: AT_10, plannedDurationMin: 60 }, lost: {} }],
	])("%s", (_name, plannedDurationMin, minutes, expected) => {
		const t = task({ scheduled: day("2027-01-05"), plannedDurationMin });
		const action = synced(decideFor(t, linkOf(t), there(edited(textOf(t), { start: AT_10, end: timed("2027-01-05T11:00", BERLIN) }))));
		expectAction(action, expected);
		expect(summaryAfter(action)).toMatchObject({ start: AT_10, minutes });
	});
});

describe("the zone a changed event is read in", () => {
	const inUtc = edited(textOf(AGREED), { more: ["DTSTART:20270106T140000Z", "DTEND:20270106T144500Z"] });
	it.each<[string, DateSpec, DateSpec, string, DateSpec]>([
		["the task's own", AT_10, AT_10, "Asia/Tokyo", AT_15],
		["the task's own, not the one its link has", timed("2027-01-05T18:00", "Asia/Tokyo"), AT_10, BERLIN, timed("2027-01-06T23:00", "Asia/Tokyo")],
		["the one its link has, for a task that is a day now", day("2027-01-05"), AT_10, "Asia/Tokyo", AT_15],
		["the one given, when neither has one", day("2027-01-05"), day("2027-01-05"), "Asia/Tokyo", timed("2027-01-06T23:00", "Asia/Tokyo")],
	])("is %s", (_name, now, before, zone, read) => {
		const action = synced(decideFor(task({ scheduled: now }), linkOf({ ...AGREED, scheduled: before }), there(inUtc), { zone }));
		expect(action.patch.scheduled ?? action.lost.scheduled).toEqual(read);
	});

	it("is the one that was sent, for a day that got a time in a send without an answer", () => {
		const link = linkOf(task({ scheduled: day("2027-01-05") }), { sent: sentOf(AGREED) });
		expectAction(decideFor(null, link, there(inUtc), { zone: "Asia/Tokyo" }), { kind: "delete", lost: { scheduled: AT_15 } });
	});
});

describe("free or busy", () => {
	const wholeDay = task({ scheduled: day("2027-01-05") });
	const madeBusy = edited(textOf(wholeDay), { more: ["TRANSP:OPAQUE"] });

	it("chosen by the user is noted in the link and stays, wherever the task goes", () => {
		const first = synced(decideFor(wholeDay, linkOf(wholeDay), there(madeBusy)));
		expectAction(first, { patch: {}, lost: {}, send: null, link: { etag: "v2", base: syncedValues(wholeDay, "chosen") } });
		const next = synced(decideFor(task({ scheduled: day("2027-01-07") }), linkOf(wholeDay, { ...first.link }), there(madeBusy)));
		expect(summaryAfter(next)).toMatchObject({ start: day("2027-01-07"), shownAs: "busy" });
		expect(baseAfter(next).shownAs).toBe("chosen");
	});

	it("chosen once stays chosen, also when it later says what Logwell writes", () => {
		const link = linkOf(wholeDay, { base: syncedValues(wholeDay, "chosen") });
		const action = synced(decideFor(task(), link, there(textOf(wholeDay))));
		expect(summaryAfter(action)).toMatchObject({ start: AT_10, shownAs: "free" });
	});

	it("written by Logwell is no choice when the calendar gives a day a time and leaves it free", () => {
		const withTime = edited(textOf(wholeDay), { start: AT_10, end: timed("2027-01-05T10:45", BERLIN) });
		const action = synced(decideFor(wholeDay, linkOf(wholeDay), there(withTime)));
		expectAction(action, { patch: { scheduled: AT_10 }, lost: {} });
		expect(summaryAfter(action)).toMatchObject({ start: AT_10, shownAs: "busy" });
	});

	it("written by Logwell follows a day that becomes a time", () => {
		const action = synced(decideFor(task(), linkOf(wholeDay), there(textOf(wholeDay), "v1")));
		expect(summaryAfter(action)).toMatchObject({ start: AT_10, shownAs: "busy" });
		expect(baseAfter(action).shownAs).toBe("busy");
	});
});

// Every field changed here, there, on both sides, the same on both sides, or not at all, with each other.

type Where = "neither" | "here" | "there" | "both" | "same";
const WHERE: readonly Where[] = ["neither", "here", "there", "both", "same"];

interface Kind {
	name: string;
	agreed: Task;
	here: { title: string; scheduled: DateSpec; plannedDurationMin: number };
	there: { title: string; scheduled: DateSpec; plannedDurationMin: number };
	lengths: readonly Where[];
}
const KINDS: readonly Kind[] = [
	{
		name: "with a time",
		agreed: AGREED,
		here: { title: "Call Ann", scheduled: AT_15, plannedDurationMin: 90 },
		there: { title: "Call Sam", scheduled: AT_18, plannedDurationMin: 120 },
		lengths: WHERE,
	},
	{
		// The event of a day has no length, so only Logwell can change it.
		name: "with a day",
		agreed: task({ scheduled: day("2027-01-05") }),
		here: { title: "Call Ann", scheduled: day("2027-01-06"), plannedDurationMin: 90 },
		there: { title: "Call Sam", scheduled: day("2027-01-07"), plannedDurationMin: 45 },
		lengths: ["neither", "here"],
	},
];

const addMinutes = (spec: DateSpec, minutes: number): DateSpec => {
	if (spec.kind === "date") return day(`2027-01-${String(Number(spec.date.slice(-2)) + 1).padStart(2, "0")}`);
	const total = Number(spec.local.slice(11, 13)) * 60 + minutes;
	return timed(`${spec.local.slice(0, 11)}${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`, spec.tz);
};

describe.each(KINDS)("every combination of changes of a task $name", ({ agreed, here, there: calendar, lengths }) => {
	const FIELDS = ["title", "scheduled", "plannedDurationMin"] as const;
	const cases = WHERE.flatMap((title) => WHERE.flatMap((scheduled) => lengths.map((plannedDurationMin) => ({ title, scheduled, plannedDurationMin }))));
	const extras = [false, true].flatMap((done) => [false, true].flatMap((deadline) => [false, true].flatMap((mark) => [false, true].map((chosen) => ({ done, deadline, mark, chosen })))));

	it.each(cases)("title: $title, start: $scheduled, length: $plannedDurationMin", (where) => {
		for (const extra of extras) {
			const ours: Task = { ...agreed, ...(extra.done ? DONE : {}), ...(extra.deadline ? { deadline: day("2027-01-09") } : {}) };
			const theirs = { ...agreed };
			const expected = { patch: {} as Record<string, unknown>, lost: {} as Record<string, unknown> };
			for (const field of FIELDS) {
				const w = where[field];
				if (w === "here" || w === "both") Object.assign(ours, { [field]: here[field] });
				if (w === "there" || w === "both") Object.assign(theirs, { [field]: calendar[field] });
				if (w === "same") {
					Object.assign(ours, { [field]: calendar[field] });
					Object.assign(theirs, { [field]: calendar[field] });
				}
				if (w === "there") expected.patch[field] = calendar[field];
				if (w === "both") expected.lost[field] = calendar[field];
			}
			const start = theirs.scheduled!;
			const text = edited(textOf(agreed), {
				title: `${extra.mark ? "✓ " : ""}${theirs.title}`,
				start,
				end: addMinutes(start, theirs.plannedDurationMin!),
				more: ["LOCATION:Room 4", ...(extra.chosen ? [`TRANSP:${start.kind === "date" ? "OPAQUE" : "TRANSPARENT"}`] : [])],
			});
			const label = JSON.stringify(extra);

			const link = linkOf(agreed);
			expect(decideFor(ours, link, there(null)).kind, label).toBe("read");
			const action = synced(decideFor(ours, link, there(text)));
			expect({ patch: action.patch, lost: action.lost, putBack: action.putBack }, label).toEqual({ ...expected, putBack: false });

			// Both sides then say the same: each field as Logwell has it, or as the calendar has it when only that changed.
			const after: Task = { ...ours, ...action.patch };
			for (const field of FIELDS) expect(after[field], label).toEqual(where[field] === "there" || where[field] === "same" ? calendar[field] : ours[field]);
			const final = action.send ?? text;
			expect(updatedEvent(final, after, LATER, "chosen"), label).toBe(final);
			expect(readEvent(final, BERLIN), label).toMatchObject({ start: after.scheduled, shownAs: (start.kind === "date") === extra.chosen ? "busy" : "free" });
			expect(final, label).toContain("LOCATION:Room 4\r\n");
			expect(final.includes("SUMMARY:✓ "), label).toBe(extra.done);
			expect(final.includes("DESCRIPTION:Deadline: 9 January"), label).toBe(extra.deadline);

			// Sent: nothing is left to do. Not sent: the same text goes out next time, and no value is told of twice.
			const base = baseAfter(action);
			expect(decideFor(after, linkOf(agreed, { etag: "v3", base }), there(null, "v3")), label).toEqual({ kind: "nothing" });
			expectAction(decideFor(after, linkOf(agreed, { etag: null, base }), there(final, "v3")), { kind: "sync", patch: {}, lost: {}, send: null }, label);
			expect(action.link.etag, label).toBe("v2");
			if (action.send !== null) expectAction(decideFor(after, linkOf(agreed, action.link), there(text)), { kind: "sync", patch: {}, lost: {}, send: action.send }, label);

			// The task written without its link does no harm only while nobody edits the task before the next sync: see below.
			expectAction(decideFor(after, link, there(text)), { kind: "sync", patch: {}, lost: expected.lost, send: action.send }, label);

			// Undo of what was taken: the older value goes back to the calendar, and is not taken again.
			const undone = decideFor(ours, linkOf(agreed, action.link), there(text));
			if (undone.kind === "nothing") expect(action.patch, label).toEqual({});
			else {
				expectAction(undone, { kind: "sync", patch: {}, lost: {} }, label);
				const back = readEvent(synced(undone).send ?? text, BERLIN);
				expect(back, label).toMatchObject({ summary: `${extra.done ? "✓ " : ""}${ours.title}`, start: ours.scheduled, minutes: start.kind === "date" ? null : ours.plannedDurationMin });
			}
		}
	});
});

// The link alone tells an edit made here from a change that was taken over already, so the two are stored in one command.
describe("a task whose change was stored without its link", () => {
	const older = linkOf();
	const moved = there(edited(textOf(AGREED), { start: AT_15, end: timed("2027-01-06T15:45", BERLIN) }));

	it("loses an edit made since: the change of the calendar is taken once more", () => {
		const first = synced(decideFor(task(), older, moved));
		expect(first.patch).toEqual({ scheduled: AT_15 });
		// The date is put back here. Without its link that looks as if nothing had happened yet.
		expect(decideFor(task(), older, moved)).toEqual(first);
		expectAction(decideFor(task(), linkOf(AGREED, first.link), moved), { kind: "sync", patch: {}, lost: {}, link: { etag: "v2", base: syncedValues(task({ scheduled: AT_15 })), sent: sentOf(AGREED) } });
	});

	it("loses a date set again after it was cleared", () => {
		expect(decideFor(task(), older, GONE)).toEqual({ kind: "clear", remove: null });
		expectAction(decideFor(task(), null, GONE), { kind: "create", putBack: false });
	});
});

describe("many events gone at once", () => {
	type Decided = { taskId: string; task: Task | null; link: CalendarLink | null; action: Exclude<CalendarAction, { kind: "read" }> };
	const decided = (t: Task | null, link: CalendarLink | null, event: EventState): Decided => {
		const action = decideFor(t, link, event);
		if (action.kind === "read") throw new Error("not decided yet");
		return { taskId: "t1", task: t, link, action };
	};
	const deleted = decided(task(), linkOf(), GONE);
	const crossedOut = decided(task(), linkOf(), there(cancelled));
	const movedHere = decided(task({ scheduled: AT_15 }), linkOf(), GONE);
	const crossedOutMovedHere = decided(task({ scheduled: AT_15 }), linkOf(), there(cancelled));
	const kept = decided(task(), linkOf(), there(null, "v1"));
	const changed = decided(task(), linkOf(), there(edited(textOf(AGREED), { title: "Call Ann" })));
	const finished = decided(task(DONE), linkOf(), GONE);
	const finishedKept = decided(task(DONE), linkOf(task(DONE)), there(null, "v1"));
	const trashed = decided(null, linkOf(), GONE);
	const undated = decided(task(NO_DATE), linkOf(), there(textOf(AGREED), "v1"));
	const unlinked = decided(task(), null, UNLISTED);
	const unlinkedCrossedOut = decided(task(), null, there(cancelled));
	const foreign = decided(task(), linkOf(AGREED, { calendar: "c-0" }), GONE);
	const onItsWay = decided(task(), linkOf(AGREED, { etag: null, base: {}, sent: sentOf(AGREED) }), GONE);
	const reopened = decided(task(), linkOf(task(DONE)), there(cancelledOf(textOf(task(DONE))), "v1"));
	const crossedOutOnItsWay = decided(task(), linkOf(AGREED, { etag: null, base: {}, sent: sentOf(AGREED) }), there(cancelled));
	const times = (n: number, d: Decided): Decided[] => Array.from({ length: n }, () => ({ ...d }));
	const NONE: ReadonlySet<string> = new Set();

	it.each<[string, Decided[], number]>([
		["none", times(9, kept), 0],
		["one, the only one there is", [deleted], 0],
		["four of many", [...times(4, deleted), kept], 0],
		["five of many", [...times(5, deleted), ...times(100, kept)], 5],
		["five, deleted and cancelled together", [...times(3, deleted), ...times(2, crossedOut), kept], 5],
		["five, two of them moved here since", [...times(3, deleted), movedHere, crossedOutMovedHere, kept], 5],
		["two of two", times(2, deleted), 2],
		["two of three", [...times(2, deleted), kept], 0],
		["two, beside one that changed in the calendar", [...times(2, deleted), changed], 0],
		["all, beside a finished task whose event is there", [...times(2, deleted), finishedKept], 2],
		["all, beside tasks that get their first event", [...times(2, deleted), ...times(3, unlinked)], 2],
		["all, beside events on their way after a send that failed", [...times(2, deleted), onItsWay, crossedOutOnItsWay], 2],
		["events on their way after a send that failed", [...times(9, onItsWay), ...times(9, crossedOutOnItsWay), kept], 0],
		["all, beside a link of another connection", [...times(2, deleted), ...times(3, foreign)], 2],
		["all, beside tasks without a date", [...times(2, deleted), ...times(3, undated)], 2],
		["cancelled ones of finished tasks opened again", [...times(9, reopened), kept], 0],
		["cancelled ones that had no link", [...times(9, unlinkedCrossedOut), kept], 0],
		["many of finished tasks", [...times(9, finished), kept], 0],
		["many of tasks in the Trash", [...times(9, trashed), kept], 0],
		["four of open tasks and many of finished ones", [...times(4, deleted), ...times(9, finished), kept], 0],
	])("%s: how many wait for the user", (_name, all, count) => {
		const waiting = goneAtOnce(all, NONE);
		expect(waiting).toEqual(count === 0 ? [] : all.filter((d) => [deleted, crossedOut, movedHere, crossedOutMovedHere].some((gone) => gone.action === d.action)));
		expect(waiting).toHaveLength(count);
	});

	it.each<[string, Decided[], Decided[], number]>([
		["one of five was finished since", times(5, deleted), [...times(4, deleted), finished, kept], 4],
		["one of five has no date any more", times(5, deleted), [...times(4, deleted), undated, kept], 4],
		["a new task got its event beside two of two", times(2, deleted), [...times(2, deleted), kept], 2],
		["the events of all but one are there again", times(5, deleted), [deleted, ...times(5, kept)], 1],
		["the event of each is there again", times(2, deleted), times(3, kept), 0],
		["the task was moved here", times(2, deleted), [movedHere, crossedOut, kept], 2],
	])("a task that waits goes on waiting while its event is gone: %s", (_name, before, after, count) => {
		const named = (all: Decided[]): Decided[] => all.map((d, i) => ({ ...d, taskId: `t${i}` }));
		const first = goneAtOnce(named(before), NONE);
		expect(first).toHaveLength(before.length);
		const waiting = goneAtOnce(named(after), new Set(first.map((d) => d.taskId)));
		expect(waiting).toEqual(named(after).slice(0, count));
	});

	it("one more that is gone beside a few that wait does not wait with them", () => {
		const all = [{ ...deleted, taskId: "waits" }, { ...deleted, taskId: "new" }, { ...kept, taskId: "kept" }];
		expect(goneAtOnce(all, new Set(["waits"])).map((d) => d.taskId)).toEqual(["waits"]);
	});
});
