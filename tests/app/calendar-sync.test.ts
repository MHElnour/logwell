import { describe, expect, it, vi } from "vitest";
import { CALENDAR_LATE_LABEL, CALENDAR_SYNC_LABEL, type CalendarChoice, type CalendarSyncResult } from "../../src/app/CalendarSync";
import { eventName } from "../../src/domain/caldav/decision";
import { newEvent } from "../../src/domain/caldav/event";
import type { DateSpec, ID, Task } from "../../src/domain/types";
import { CalDavError, type CalDavErrorKind, EVENTS_PER_READ } from "../../src/app/ports";
import { edited, unmarked } from "../domain/caldav-fixtures";
import { at, BACKUP_ROOT, DB_PATH, day, interceptWrite, makeTask, timed } from "../persistence/fixtures";
import { type CalendarHarness, calendarHarness, CONNECTION, type Fault, ZONE } from "./calendar-harness";
import { type AppHarness, loadFile, makeReadOnly, makeWritable, otherDevice } from "./harness";
import { seededRandom } from "./task-index-seed";

// One sync of the tasks with a calendar (#37). What is decided for one task is tested in caldav-decision.test.ts; here
// the whole engine runs, with a database and a server, and both sides are looked at afterwards.

const AT_10 = at("2026-10-05", "10:00");
const AT_15 = at("2026-10-06", "15:00");
const DONE = { status: "completed", completedAt: "2026-10-01T09:30:00.000Z" } as const;
const BANK = makeTask("bank", { title: "Call the bank", scheduled: AT_10, plannedDurationMin: 45 });
/** A second task with an event that nobody touches, so the first is never "all of them". */
const RENT = makeTask("rent", { title: "Pay the rent", scheduled: day("2026-10-07") });
const bank = eventName("bank");
const REPEATS = { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } as const;

/** Nothing is told, sent or changed: each part of the result that a sync with something to do would fill. */
const QUIET = { failures: [], sent: 0, changes: [], waiting: [] };
const expectQuiet = async (c: CalendarHarness): Promise<void> => {
	const { state } = c.h.app.store;
	for (const [n, server] of c.servers.entries()) {
		const from = server.requests.length;
		const result = await c.sync({}, n);
		expect(result).toMatchObject(QUIET);
		expect(result.notes.size).toBe(0);
		expect(server.writes(from)).toEqual([]);
	}
	expect(c.h.app.store.state).toBe(state);
};
const noteOf = (result: CalendarSyncResult, id: ID = "bank") => result.notes.get(id);
const names = (result: CalendarSyncResult): string[] => result.changes.flatMap((c) => c.taskIds);
const kinds = (result: CalendarSyncResult): string[] => result.failures.map((f) => f.kind);

/** Logwell and every calendar say the same of these tasks. */
async function agreed(tasks: readonly Task[] = [BANK, RENT], server?: "radicale" | "nextcloud", calendars = 1): Promise<CalendarHarness> {
	const c = await calendarHarness({ tasks, calendars, ...(server === undefined ? {} : { server }) });
	for (const n of c.servers.keys()) expect((await c.sync({}, n)).failures).toEqual([]);
	await expectQuiet(c);
	return c;
}
/** Runs `before` ahead of every write and append of a file; a throw from it fails that one. */
function beforeWrites(c: CalendarHarness, before: (path: string) => void): void {
	interceptWrite(c.h, () => true, before);
	const append = c.h.fs.append.bind(c.h.fs);
	c.h.fs.append = async (path, data) => {
		before(path);
		await append(path, data);
	};
}
const move = (c: CalendarHarness, start: DateSpec, end: DateSpec) => c.server.edit(bank, { start, end });
/** Another device, which does not sync the calendar, edits the file as it is saved now, and the file comes back to this one. */
async function editElsewhere(c: CalendarHarness, edit: (other: AppHarness) => Promise<unknown>): Promise<void> {
	const other = await otherDevice(c.h, "d-b");
	await edit(other);
	await other.saveNow(other.store);
	await loadFile(c.h, other.dbText());
}
async function restoreBackup(c: CalendarHarness, backup: string): Promise<void> {
	const preview = c.h.app.data.previewImport(backup);
	if (!preview.ok) throw new Error("the backup cannot be read");
	await c.h.app.data.importReplace(preview.preview);
}
/** The server answers no request that asks for one of these events: with an error, or without a word of them. Returns what ends that. */
function cannotRead(c: CalendarHarness, ids: readonly ID[], kind: CalDavErrorKind | "left out"): () => void {
	const read = c.server.readEvents.bind(c.server);
	const unreadable = new Set(ids.map(eventName));
	c.server.readEvents = async (url, asked) => {
		const events = await read(url, asked);
		if (kind !== "left out" && asked.some((name) => unreadable.has(name))) throw new CalDavError(kind, "Calendar: no.");
		return new Map([...events].filter(([name]) => !unreadable.has(name)));
	};
	return () => void (c.server.readEvents = read);
}
const some = (n: number): Task[] => Array.from({ length: n }, (_, i) => makeTask(`t${i}`, { title: `Errand ${i}`, scheduled: day("2026-10-05") }));
const rename = (c: CalendarHarness) => c.h.app.tasks.update("bank", { title: "Call Ann" });
const moveTo15 = (c: CalendarHarness) => move(c, AT_15, at("2026-10-06", "15:45"));

describe("a task without a link", () => {
	it("an open one gets an event", async () => {
		const c = await calendarHarness({ tasks: [BANK] });
		const result = await c.sync();
		expect(result).toMatchObject({ ...QUIET, sent: 1 });
		expect(result.notes.size).toBe(0);
		expect(c.server.writes()).toEqual([`create ${bank}`]);
		expect(c.event("bank")).toMatchObject({ summary: "Call the bank", start: AT_10, minutes: 45 });
		c.expectAgreed("bank");
		await expectQuiet(c);
		c.server.expectForeignUntouched();
	});

	it.each<[string, Partial<Task>]>([
		["a finished one", DONE],
		["one without a date", { scheduled: null }],
		["one that repeats", { repeat: { rule: "FREQ=DAILY", start: AT_10 } }],
	])("%s gets none", async (_name, patch) => {
		const c = await calendarHarness({ tasks: [makeTask("bank", { ...BANK, ...patch })] });
		expect(await c.sync()).toMatchObject(QUIET);
		expect(c.event("bank")).toBeNull();
		expect(c.link("bank")).toBeUndefined();
	});

	it("is linked to the event of its name. Logwell wins where they differ, and what the calendar had is told", async () => {
		const c = await agreed();
		c.server.edit(bank, { title: "Call Sam" });
		c.h.setCalendarLinks([]);
		const result = await c.sync();
		expect(noteOf(result)).toEqual({ lost: { title: "Call Sam" } });
		expect(names(result)).toEqual([]);
		expect(c.task("bank").title).toBe("Call the bank");
		c.expectAgreed("bank");
		await expectQuiet(c);
	});
});

describe("a task with a link", () => {
	type Row = {
		name: string;
		here?: (c: CalendarHarness) => Promise<unknown>;
		there?: (c: CalendarHarness) => void;
		/** Afterwards: the task (null: it is not among the tasks), its event (null: none) and whether they are linked. */
		task?: Partial<Task> | null;
		event: object | null;
		linked?: boolean;
		note?: object;
		/** The task was changed by the sync. */
		pulled?: boolean;
	};
	const later = (c: CalendarHarness) => c.h.app.tasks.update("bank", { scheduled: at("2026-10-08", "09:00") });
	const finish = (c: CalendarHarness) => c.h.app.tasks.complete("bank");
	const clear = (c: CalendarHarness) => c.h.app.tasks.update("bank", { scheduled: null });
	const trash = (c: CalendarHarness) => c.h.app.tasks.delete("bank");
	const cancel = (c: CalendarHarness) => c.server.cancel(bank);
	const remove = (c: CalendarHarness) => c.server.remove(bank);
	const write = (c: CalendarHarness) => c.server.edit(bank, { more: ["LOCATION:Room 4"] });
	const rows: Row[] = [
		{ name: "changed here: the event follows", here: (c) => c.h.app.tasks.update("bank", { title: "Call Ann", plannedDurationMin: 60 }), event: { summary: "Call Ann", start: AT_10, minutes: 60 } },
		{ name: "finished: the event gets a mark", here: finish, task: { status: "completed" }, event: { summary: "✓ Call the bank" } },
		{ name: "changed there: the task follows", there: moveTo15, task: { scheduled: AT_15, title: "Call the bank" }, event: { start: AT_15 }, pulled: true },
		{ name: "different fields on both sides: both are kept", here: (c) => c.h.app.tasks.update("bank", { title: "Call Ann" }), there: moveTo15, task: { title: "Call Ann", scheduled: AT_15 }, event: { summary: "Call Ann", start: AT_15 }, pulled: true },
		{ name: "one field on both sides: Logwell wins, and it is told", here: later, there: moveTo15, task: { scheduled: at("2026-10-08", "09:00") }, event: { start: at("2026-10-08", "09:00") }, note: { lost: { scheduled: AT_15 } } },
		{ name: "stretched over days there: it goes back, and it is told", there: (c) => move(c, AT_10, at("2026-10-07", "10:00")), event: { minutes: 45, multiDay: false }, note: { rewritten: true } },
		{ name: "deleted there: its date is cleared", there: remove, task: { scheduled: null, status: "open" }, event: null, linked: false, note: { cleared: true }, pulled: true },
		{ name: "cancelled there: its date is cleared, and the event does not stay crossed out", there: cancel, task: { scheduled: null }, event: null, linked: false, note: { cleared: true }, pulled: true },
		{ name: "deleted there and moved here: the event comes back", here: later, there: remove, event: { start: at("2026-10-08", "09:00") }, note: { putBack: true } },
		{ name: "cancelled there and moved here: the event comes back", here: later, there: cancel, event: { start: at("2026-10-08", "09:00"), cancelled: false }, note: { putBack: true } },
		{ name: "finished here and deleted there: it keeps its date and loses the link", here: finish, there: remove, task: { status: "completed", scheduled: AT_10 }, event: null, linked: false },
		{ name: "finished here and cancelled there: both stay as they are, and so does the link", here: finish, there: cancel, task: { status: "completed", scheduled: AT_10 }, event: { cancelled: true } },
		{ name: "no date any more: the event goes", here: clear, task: { scheduled: null }, event: null, linked: false },
		{ name: "no date any more, and the user wrote in the event: it goes, and it is told", here: clear, there: write, task: { scheduled: null }, event: null, linked: false, note: { textDeleted: true } },
		{ name: "repeats now: the event goes", here: (c) => c.h.app.recurrence.setRepeat("bank", REPEATS), event: null, linked: false },
		{ name: "in the Trash: the event goes", here: trash, task: null, event: null, linked: false },
		{ name: "in the Trash and changed there: the event goes, and it is told", here: trash, there: moveTo15, task: null, event: null, linked: false, note: { lost: { scheduled: AT_15 } } },
		{ name: "its Trash was emptied: the event goes", here: (c) => trash(c).then(() => c.h.app.tasks.emptyTrash()), task: null, event: null, linked: false },
		{ name: "in the Trash and deleted there: only the link goes", here: trash, there: remove, task: null, event: null, linked: false },
		{ name: "no date any more and cancelled there: the event goes", here: clear, there: cancel, task: { scheduled: null }, event: null, linked: false },
	];
	it.each(rows)("$name", async ({ here, there, task = {}, event, linked = true, note, pulled = false }) => {
		const c = await agreed();
		await here?.(c);
		there?.(c);
		const result = await c.sync();
		expect(result.failures).toEqual([]);
		expect(noteOf(result)).toEqual(note);
		expect(names(result)).toEqual(pulled ? ["bank"] : []);
		if (task === null) expect(c.h.app.store.state.tasks.has("bank")).toBe(false);
		else expect(c.task("bank")).toMatchObject(task);
		if (event === null) expect(c.event("bank")).toBeNull();
		else expect(c.event("bank")).toMatchObject(event);
		expect(c.link("bank") !== undefined).toBe(linked);
		expect(c.link("bank")?.sent).toBeUndefined();
		c.expectAgreed("rent");
		await expectQuiet(c);
		c.server.expectForeignUntouched();
	});

	it.each<[string, string[], string]>([
		["repeats now", ["RRULE:FREQ=DAILY"], "repeats"],
		["cannot be read", ["DTSTART:tomorrow"], "unreadable"],
	])("whose event %s: neither side changes, and why is told", async (_name, more, left) => {
		const c = await agreed();
		c.server.edit(bank, { more });
		const link = c.link("bank");
		const text = c.server.text(bank);
		await c.h.app.tasks.update("bank", { title: "Call Ann" });
		await c.h.app.tasks.update("rent", { title: "Pay the rent today" });
		const result = await c.sync();
		expect(noteOf(result)).toEqual({ left });
		expect(c.link("bank")).toBe(link);
		expect(c.server.text(bank)).toBe(text);
		expect(c.task("bank").title).toBe("Call Ann");
		c.expectAgreed("rent");
	});

});

describe("a task with an event in each of two calendars", () => {
	const AT_12 = at("2026-10-07", "12:00");
	const moveSecond = (c: CalendarHarness) => c.servers[1]!.edit(bank, { start: AT_12, end: at("2026-10-07", "12:45") });
	it.each<[string, (c: CalendarHarness) => void, order: number[], scheduled: DateSpec | null, told: object[], failed: string[]]>([
		["moved in one: the other one follows", moveTo15, [0, 1], AT_15, [], []],
		["moved differently in both: the one synced first wins, and the other date is told", (c) => (moveTo15(c), moveSecond(c)), [0, 1], AT_15, [{ lost: { scheduled: AT_12 } }], []],
		["deleted in one: its date is cleared, and the other event goes", (c) => c.server.remove(bank), [0, 1], null, [{ cleared: true }], []],
		["deleted in one, then moved in the other: the event goes, and the date is told", (c) => (c.server.remove(bank), moveSecond(c)), [0, 1], null, [{ cleared: true }, { lost: { scheduled: AT_12 } }], []],
		["moved in one, then deleted in the other: the event comes back", (c) => (c.server.remove(bank), moveSecond(c)), [1, 0], AT_12, [{ putBack: true }], []],
		["moved in one while the other cannot be reached: it follows later", (c) => (c.server.failNext(1, "offline"), moveSecond(c)), [0, 1], AT_12, [], ["network"]],
	])("%s", async (_name, act, order, scheduled, told, failed) => {
		const c = await agreed([BANK, RENT], undefined, 2);
		act(c);
		const results: CalendarSyncResult[] = [];
		for (const n of order) results.push(await c.sync({}, n));
		expect(results.flatMap(({ notes }) => [...notes.values()])).toEqual(told);
		expect(results.flatMap(kinds)).toEqual(failed);
		expect(c.task("bank").scheduled).toEqual(scheduled);
		c.server.clearFaults();
		for (const n of [0, 1]) expect((await c.sync({}, n)).failures).toEqual([]);
		expect(c.task("bank").scheduled).toEqual(scheduled);
		for (const n of [0, 1]) {
			if (scheduled === null) expect([c.event("bank", n), c.link("bank", n)]).toEqual([null, undefined]);
			else c.expectAgreed("bank", n);
			c.expectAgreed("rent", n);
			c.servers[n]!.expectForeignUntouched();
		}
		await expectQuiet(c);
	});
});

describe("before anything is changed", () => {
	it("a calendar that is none any more stops the sync, and no date is cleared", async () => {
		const c = await agreed();
		c.server.exists = false;
		for (const name of [bank, eventName("rent")]) c.server.remove(name);
		await c.h.app.tasks.update("bank", { title: "Call Ann" });
		const { state } = c.h.app.store;
		const from = c.server.requests.length;
		expect(kinds(await c.sync())).toEqual(["calendar-gone"]);
		expect(c.h.app.store.state).toBe(state);
		expect(c.server.requests.slice(from).map((r) => r.kind)).toEqual(["state"]);
	});

	it.each<[string, Fault, number, string]>([
		["the state", "lost before", 1, "network"],
		["the list", "password", 2, "unauthorized"],
		["the events", "wait", 3, "rate-limited"],
	])("a failure while reading %s stops the sync", async (_name, fault, n, kind) => {
		const c = await agreed();
		moveTo15(c);
		await c.h.app.tasks.update("rent", { title: "Pay" });
		const { state } = c.h.app.store;
		c.server.failNext(n, fault);
		const from = c.server.requests.length;
		const result = await c.sync();
		expect(result).toMatchObject({ failures: [{ kind, retryAfterSec: fault === "wait" ? 120 : null, taskId: null }], sent: 0, changes: [] });
		expect(c.h.app.store.state).toBe(state);
		expect(c.server.requests.slice(from)).toHaveLength(n);
		await c.sync();
		c.expectAgreed("bank");
		c.expectAgreed("rent");
	});

	it("the calendar is listed once more after every change in it, and after a restart, but not without one", async () => {
		const c = await agreed();
		const lists = async (): Promise<number> => {
			const from = c.server.requests.length;
			await c.sync();
			return c.server.requests.slice(from).filter((r) => r.kind === "list").length;
		};
		expect(await lists()).toBe(0);
		c.server.edit(bank, { title: "Call Sam" });
		expect(await lists()).toBe(1);
		expect(await lists()).toBe(0);
		await c.restart();
		expect(await lists()).toBe(1);
		c.server.givesVersions = false;
		expect([await lists(), await lists()]).toEqual([1, 1]);
	});

	it("a change the calendar makes while the sync writes is seen by the next one", async () => {
		const c = await agreed();
		await c.h.app.tasks.update("rent", { title: "Pay" });
		// After the list was read, before Logwell's own write.
		c.server.onRequest = ({ kind }) => {
			if (kind === "update") moveTo15(c);
		};
		await c.sync();
		c.server.onRequest = null;
		expect(c.task("bank").scheduled).toEqual(AT_10);
		expect(names(await c.sync())).toEqual(["bank"]);
		c.expectAgreed("bank");
	});

	it("an event missing from the list is gone only when the server says so", async () => {
		const c = await agreed();
		const list = c.server.listEvents.bind(c.server);
		c.server.listEvents = async (url) => (await list(url)).filter((e) => e.name !== bank);
		c.server.edit(eventName("rent"), { title: "Pay" });
		const from = c.server.requests.length;
		const result = await c.sync();
		expect(c.server.requests.slice(from).filter((r) => r.kind === "read").flatMap((r) => r.names)).toContain(bank);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		expect(result.notes.size).toBe(0);
	});

	it.each<[string, CalDavErrorKind | "left out"]>([
		["cannot be read", "server"],
		["is left out of the answer", "left out"],
	])("an event that %s is left as it is on both sides, and the others go on", async (_name, kind) => {
		const c = await agreed();
		c.server.remove(bank);
		await c.h.app.tasks.update("rent", { title: "Pay" });
		await rename(c);
		cannotRead(c, ["bank"], kind);
		const link = c.link("bank");
		const result = await c.sync();
		expect(result).toMatchObject({ failures: [{ kind: kind === "left out" ? "bad-response" : kind, taskId: "bank" }], sent: 1, changes: [], waiting: [] });
		expect(result.notes.size).toBe(0);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		expect(c.link("bank")).toBe(link);
		c.expectAgreed("rent");
	});

	it.each<[string, number]>([
		["it is the only one to read", 1],
		["it is the last group of a longer read", EVENTS_PER_READ + 1],
	])("an event that cannot be read does not end the sync when %s", async (_name, total) => {
		const tasks = some(total);
		const c = await agreed(tasks);
		for (const { id } of tasks) c.server.edit(eventName(id), { title: `Visit ${id}` });
		const last = tasks[total - 1]!;
		cannotRead(c, [last.id], "server");
		const link = c.link(last.id);
		const { id } = (await c.h.app.tasks.create({ title: "Buy milk", scheduled: AT_10 })).task;
		const result = await c.sync();
		expect(result).toMatchObject({ failures: [{ kind: "server", taskId: last.id }], sent: 1, waiting: [] });
		expect(names(result)).toEqual(tasks.slice(0, -1).map((t) => t.id));
		expect(c.task(last.id).title).toBe(last.title);
		expect(c.link(last.id)).toBe(link);
		c.expectAgreed(id);
	});

	it("when not one event of a request can be read, the sync ends with one failure, and the others are not asked for", async () => {
		const tasks = some(2 * EVENTS_PER_READ);
		const c = await agreed(tasks);
		for (const { id } of tasks) c.server.edit(eventName(id), { title: `Visit ${id}` });
		cannotRead(c, tasks.map((t) => t.id), "server");
		const { state } = c.h.app.store;
		const from = c.server.requests.length;
		expect((await c.sync()).failures).toMatchObject([{ kind: "server", taskId: null }]);
		expect(c.h.app.store.state).toBe(state);
		expect(c.server.requests.slice(from).filter((r) => r.kind === "read")).toHaveLength(1 + EVENTS_PER_READ);
	});

	it("a wrong password while the events are asked for one by one ends the sync", async () => {
		const c = await agreed();
		moveTo15(c);
		c.server.edit(eventName("rent"), { title: "Pay" });
		cannotRead(c, ["bank"], "server");
		c.server.failNext(5, "password");
		const { state } = c.h.app.store;
		expect((await c.sync()).failures).toMatchObject([{ kind: "unauthorized", taskId: null }]);
		expect(c.h.app.store.state).toBe(state);
	});

	const preSync = (c: CalendarHarness): number => [...c.h.fs.files.keys()].filter((path) => path.includes("/pre-sync-")).length;
	it("a backup is made before the first link, and none after it", async () => {
		const c = await agreed();
		expect(preSync(c)).toBe(1);
		await c.restart();
		await c.h.app.tasks.create({ title: "Buy milk", scheduled: AT_15 });
		await c.sync();
		expect(preSync(c)).toBe(1);
	});

	it("a backup that fails stops the first sync, and nothing is changed", async () => {
		const c = await calendarHarness({ tasks: [BANK] });
		c.h.fs.failNextWrite((path) => path.startsWith(BACKUP_ROOT));
		await expect(c.sync()).rejects.toThrow();
		expect(c.link("bank")).toBeUndefined();
		expect(c.server.writes()).toEqual([]);
		expect((await c.sync()).failures).toEqual([]);
		c.expectAgreed("bank");
	});
});

describe("the task as it is when it counts", () => {
	it("a task changed while the events are read is decided again: no older state is written", async () => {
		const c = await agreed();
		moveTo15(c);
		c.server.onRequest = async ({ kind }) => {
			if (kind === "read") await c.h.app.tasks.update("bank", { scheduled: at("2026-10-08", "09:00") });
		};
		const result = await c.sync();
		expect(noteOf(result)).toEqual({ lost: { scheduled: AT_15 } });
		expect(c.task("bank").scheduled).toEqual(at("2026-10-08", "09:00"));
		c.expectAgreed("bank");
	});

	it("a task changed after its event was read, while others are, is decided again before anything is written", async () => {
		const c = await agreed(some(EVENTS_PER_READ + 1));
		for (let i = 0; i <= EVENTS_PER_READ; i++) c.server.edit(eventName(`t${i}`), { title: `Visit ${i}` });
		c.server.onRequest = async ({ kind, names }) => {
			if (kind !== "read" || names.includes(eventName("t0"))) return;
			await c.h.app.tasks.update("t0", { title: "Call Ann" });
			await c.h.app.tasks.delete("t1");
		};
		const result = await c.sync();
		expect(c.task("t0").title).toBe("Call Ann");
		expect(result.notes.get("t0")).toEqual({ lost: { title: "Visit 0" } });
		expect(c.event("t1")).toBeNull();
		c.expectAgreed("t0");
		c.expectAgreed(`t${EVENTS_PER_READ}`);
	});

	it("a task finished while its event is found deleted keeps its date", async () => {
		const c = await agreed();
		c.server.remove(bank);
		c.server.onRequest = async ({ kind }) => {
			if (kind === "read") await c.h.app.tasks.complete("bank");
		};
		await c.sync();
		expect(c.task("bank")).toMatchObject({ status: "completed", scheduled: AT_10 });
		expect(c.link("bank")).toBeUndefined();
	});

	it("an edit during the request of its own task goes out at the next sync", async () => {
		const c = await agreed();
		await c.h.app.tasks.update("bank", { title: "Call Ann" });
		c.server.onRequest = async ({ kind }) => {
			if (kind === "update") await c.h.app.tasks.update("bank", { title: "Call Max", scheduled: AT_15 });
			c.server.onRequest = kind === "update" ? null : c.server.onRequest;
		};
		await c.sync();
		// The link says what was sent, not what the task says now.
		expect(c.link("bank")?.base).toMatchObject({ title: "Call Ann", start: "2026-10-05T10:00 Europe/Berlin" });
		expect(c.event("bank")).toMatchObject({ summary: "Call Ann", start: AT_10 });
		const from = c.server.requests.length;
		const result = await c.sync();
		expect(result.notes.size).toBe(0);
		expect(c.server.writes(from)).toEqual([`update ${bank}`]);
		c.expectAgreed("bank");
		expect(c.event("bank")).toMatchObject({ summary: "Call Max", start: AT_15 });
	});

	it("a task changed while another one is sent goes out once, as it is then", async () => {
		const c = await calendarHarness({ tasks: [BANK, RENT] });
		c.server.onRequest = async ({ names: [name] }) => {
			if (name !== bank) return;
			c.server.onRequest = null;
			for (const title of ["P", "Pa", "Pay"]) await c.h.app.tasks.update("rent", { title });
		};
		const result = await c.sync();
		expect(result.sent).toBe(2);
		expect(c.server.writes()).toEqual([`create ${bank}`, `create ${eventName("rent")}`]);
		expect(c.event("rent")).toMatchObject({ summary: "Pay" });
		c.expectAgreed("rent");
	});

	it("a task that needs no event any more when its turn comes gets none", async () => {
		const c = await calendarHarness({ tasks: [BANK, RENT] });
		c.server.onRequest = async ({ names: [name] }) => {
			if (name === bank) await c.h.app.tasks.delete("rent");
			c.server.onRequest = name === bank ? null : c.server.onRequest;
		};
		await c.sync();
		expect(c.server.writes()).toEqual([`create ${bank}`]);
		expect(c.link("rent")).toBeUndefined();
	});

	it.each<[string, (c: CalendarHarness) => Promise<unknown>, object | undefined]>([
		["gets its date back: nothing is said of its text", (c) => c.h.app.tasks.update("rent", { scheduled: day("2026-10-07") }), undefined],
		["is changed and still needs none: the text is told of", (c) => c.h.app.tasks.update("rent", { title: "Pay" }), { textDeleted: true }],
	])("a task whose event with text of the user is about to be deleted %s", async (_name, change, note) => {
		const c = await agreed();
		c.server.edit(eventName("rent"), { more: ["DESCRIPTION:Bring the form"] });
		await rename(c);
		await c.h.app.tasks.update("rent", { scheduled: null });
		c.server.onRequest = async ({ kind }) => {
			if (kind !== "update") return;
			c.server.onRequest = null;
			await change(c);
		};
		expect((await c.sync()).notes.get("rent")).toEqual(note);
		expect(c.event("rent") === null).toBe(note !== undefined);
	});

	it("what is about to be sent is in the link, with its mark, before the request starts", async () => {
		const c = await agreed();
		await c.h.app.tasks.update("bank", { title: "Call Ann" });
		const seen: unknown[] = [];
		c.server.onRequest = ({ kind, text }) => {
			if (kind === "update") seen.push(c.link("bank")!.sent!.title, text!.includes(`X-LOGWELL-SENT:${c.link("bank")!.sent!.mark}`));
		};
		await c.sync();
		expect(seen).toEqual(["Call Ann", true]);
	});

	it("a pulled change and its link are one command, with one Undo", async () => {
		const c = await agreed();
		moveTo15(c);
		const told: string[][] = [];
		c.h.app.store.bus.on("changed", (e) => told.push([e.label, ...e.changes!.map((ch) => ch.c)]));
		const result = await c.sync();
		expect(told).toEqual([[CALENDAR_SYNC_LABEL, "tasks", "calendarLinks"]]);
		expect(result.changes).toEqual([{ taskIds: ["bank"], write: { wrote: true, label: CALENDAR_SYNC_LABEL } }]);
		expect(c.h.app.store.undoLabel).toBe(CALENDAR_SYNC_LABEL);
	});

	it("restored records during a request: the answer is not written over them", async () => {
		const c = await agreed();
		const backup = c.h.app.data.exportJson();
		await c.h.app.tasks.update("bank", { title: "Call Ann" });
		c.server.onRequest = async ({ kind }) => {
			if (kind !== "update") return;
			c.server.onRequest = null;
			await restoreBackup(c, backup);
		};
		await c.sync();
		expect(c.link("bank")).toMatchObject({ etag: null, base: {} });
		// The older title wins, and the newer one is told.
		expect(noteOf(await c.sync())).toEqual({ lost: { title: "Call Ann" } });
		c.expectAgreed("bank");
	});

	it("tells how far it is", async () => {
		const c = await calendarHarness({ tasks: [BANK, RENT] });
		const seen: string[] = [];
		await c.sync({ onProgress: (done, total) => seen.push(`${done}/${total}`) });
		expect(seen).toEqual(["0/2", "1/2", "2/2"]);
	});
});

describe("Undo", () => {
	it("of a pulled change sends the old value back, and it is not taken in again", async () => {
		const c = await agreed([BANK, RENT], undefined, 2);
		moveTo15(c);
		const mark = c.h.app.store.undoMark();
		await c.sync();
		const undo = c.h.app.store.undoFor(mark, CALENDAR_SYNC_LABEL);
		await c.sync({}, 1);
		expect(c.event("bank", 1)?.start).toEqual(AT_15);
		await expect(undo()).resolves.toBe(true);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		for (const n of [0, 1]) {
			const result = await c.sync({}, n);
			expect(result).toMatchObject({ failures: [], changes: [] });
			expect(result.notes.size).toBe(0);
			expect(c.event("bank", n)?.start).toEqual(AT_10);
			c.expectAgreed("bank", n);
		}
		await expectQuiet(c);
	});

	it.each<[string, (c: CalendarHarness) => void]>([
		["deleted", (c) => c.server.remove(bank)],
		["cancelled", (c) => c.server.cancel(bank)],
	])("of a cleared date makes the event again: %s", async (_name, act) => {
		const c = await agreed();
		act(c);
		await c.sync();
		expect(c.task("bank").scheduled).toBeNull();
		await c.h.app.store.undo();
		const result = await c.sync();
		expect(result.notes.size).toBe(0);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		expect(c.event("bank")).toMatchObject({ start: AT_10, cancelled: false });
		c.expectAgreed("bank");
	});

	it("before the crossed out event is deleted takes its cancellation off instead", async () => {
		// The rent goes first, so the Undo comes before the delete.
		const c = await agreed([RENT, BANK]);
		c.server.cancel(bank);
		await c.h.app.tasks.update("rent", { title: "Pay" });
		c.server.onRequest = async ({ kind, names: [name] }) => {
			if (kind !== "update" || name === bank) return;
			c.server.onRequest = null;
			await c.h.app.store.undo();
		};
		const from = c.server.requests.length;
		await c.sync();
		expect(c.server.writes(from)).toEqual([`update ${eventName("rent")}`, `update ${bank}`]);
		await c.sync();
		expect(c.task("bank").scheduled).toEqual(AT_10);
		expect(c.event("bank")?.cancelled).toBe(false);
		c.expectAgreed("bank");
	});

	it("each of two commands of one sync has its own Undo", async () => {
		const c = await agreed();
		c.server.edit(eventName("rent"), { title: "Pay" });
		await c.h.app.tasks.update("bank", { title: "Call Ann" });
		c.server.onRequest = ({ kind }) => {
			if (kind !== "update") return;
			c.server.onRequest = null;
			moveTo15(c);
		};
		const mark = c.h.app.store.undoMark();
		const result = await c.sync();
		expect(result.changes.map((ch) => [ch.write.label, ch.taskIds])).toEqual([[CALENDAR_SYNC_LABEL, ["rent"]], [CALENDAR_LATE_LABEL, ["bank"]]]);
		await expect(c.h.app.store.undoFor(mark, CALENDAR_LATE_LABEL)()).resolves.toBe(true);
		await expect(c.h.app.store.undoFor(mark, CALENDAR_SYNC_LABEL)()).resolves.toBe(true);
		expect([c.task("bank").scheduled, c.task("rent").title]).toEqual([AT_10, "Pay the rent"]);
	});
});

describe("a request that fails", () => {
	/** The rename of the bank and a new task after it, so there is one more request to make. */
	async function twoToSend(): Promise<CalendarHarness> {
		const c = await agreed();
		await rename(c);
		c.h.addTask(makeTask("milk", { title: "Buy milk", scheduled: day("2026-10-09") }));
		return c;
	}

	it.each<[Fault, string, number | null]>([
		["lost before", "network", null],
		["lost after", "network", null],
		["password", "unauthorized", null],
		["no password", "no-password", null],
		["wait", "rate-limited", 120],
	])("%s: the sync stops, with one failure, and the next one goes on", async (fault, kind, retryAfterSec) => {
		const c = await twoToSend();
		c.server.failNext(3, fault);
		const from = c.server.requests.length;
		const result = await c.sync();
		expect(result).toMatchObject({ failures: [{ kind, retryAfterSec, taskId: null }], sent: 0 });
		expect(c.server.writes(from)).toEqual([`update ${bank}`]);
		const next = await c.sync();
		expect(next.failures).toEqual([]);
		expect(next.notes.size).toBe(0);
		c.expectAgreed("bank");
		c.expectAgreed("milk");
		await expectQuiet(c);
	});

	it.each<Fault>(["lost before", "lost after", "broken", "broken after"])("%s: what was sent stays in the link", async (fault) => {
		const c = await twoToSend();
		c.server.failNext(3, fault);
		await c.sync();
		expect(c.link("bank")?.sent).toMatchObject({ title: "Call Ann" });
	});

	it("a server error of one event does not stop the others", async () => {
		const c = await twoToSend();
		c.server.failNext(3, "broken");
		const result = await c.sync();
		expect(result).toMatchObject({ failures: [{ kind: "server", taskId: "bank" }], sent: 1 });
		c.expectAgreed("milk");
	});

	it("refused: the link says what it said before, the others go on, and the next sync tries again", async () => {
		const c = await twoToSend();
		const { etag, base } = c.link("bank")!;
		c.server.failNext(3, "refused");
		const result = await c.sync();
		expect(result).toMatchObject({ failures: [{ kind: "refused", taskId: "bank" }], sent: 1 });
		expect(c.link("bank")).toMatchObject({ etag, base });
		expect(c.link("bank")!.sent).toBeUndefined();
		c.expectAgreed("milk");
		await c.sync();
		c.expectAgreed("bank");
	});

	it("refused, a new event: there is no link", async () => {
		const c = await calendarHarness({ tasks: [BANK] });
		c.server.failNext(3, "refused");
		expect(kinds(await c.sync())).toEqual(["refused"]);
		expect(c.link("bank")).toBeUndefined();
		await c.sync();
		c.expectAgreed("bank");
	});

	it("refused while an older request is open: that one stays in the link, for it can still arrive", async () => {
		const c = await agreed();
		await rename(c);
		c.server.failNext(3, "late");
		await c.sync();
		await c.h.app.tasks.update("bank", { title: "Call the bank" });
		c.server.failNext(3, "refused");
		await c.sync();
		expect(c.link("bank")?.sent).toMatchObject({ title: "Call Ann" });
		c.server.arrive();
		const result = await c.sync();
		expect(names(result)).toEqual([]);
		expect(c.task("bank").title).toBe("Call the bank");
		c.expectAgreed("bank");
	});

	it("a refused create while an older one is open: the older one stays in the link, so its event goes with the task", async () => {
		const c = await calendarHarness({ tasks: [BANK, RENT] });
		c.server.failNext(3, "late");
		await c.sync();
		await rename(c);
		c.server.failNext(3, "refused");
		expect(kinds(await c.sync())).toEqual(["refused"]);
		await c.h.app.tasks.delete("bank");
		c.server.arrive();
		expect(c.event("bank")).toMatchObject({ summary: "Call the bank" });
		await c.sync();
		expect(c.event("bank")).toBeNull();
		expect(c.link("bank")).toBeUndefined();
	});

	it("refused after an older send of a finished task was lost: the event still gets its mark", async () => {
		const c = await agreed();
		await c.h.app.tasks.complete("bank");
		c.server.failNext(3, "lost before");
		await c.sync();
		// Without the mark nobody can tell whether the send arrived.
		c.server.put(bank, unmarked(edited(c.server.text(bank), { title: "Call Sam" })));
		c.server.failNext(4, "refused");
		expect(kinds(await c.sync())).toEqual(["refused"]);
		await c.sync();
		expect(c.event("bank")?.summary).toBe("✓ Call Sam");
		c.expectAgreed("bank");
	});

	it("refused after a cancelled event was put back: it is told once", async () => {
		const c = await agreed();
		await c.h.app.tasks.update("bank", { scheduled: AT_15 });
		c.server.cancel(bank);
		c.server.failNext(4, "refused");
		expect((await c.sync()).notes.get("bank")).toEqual({ putBack: true });
		expect((await c.sync()).notes.size).toBe(0);
		c.expectAgreed("bank");
	});

	it("refused after a change was pulled: an Undo of it is not taken back", async () => {
		const c = await agreed();
		await rename(c);
		moveTo15(c);
		c.server.failNext(4, "refused");
		await c.sync();
		expect(c.task("bank")).toMatchObject({ title: "Call Ann", scheduled: AT_15 });
		await c.h.app.store.undo();
		const result = await c.sync();
		expect(names(result)).toEqual([]);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		c.expectAgreed("bank");
	});

	it("refused again and again: what the calendar had is told once", async () => {
		const c = await agreed();
		await rename(c);
		c.server.edit(bank, { title: "Call Sam" });
		c.server.failNext(4, "refused");
		expect(noteOf(await c.sync())).toEqual({ lost: { title: "Call Sam" } });
		c.server.failNext(3, "refused");
		expect(noteOf(await c.sync())).toBeUndefined();
	});

	it("a refused delete of an event with text of the user is told when it is really deleted", async () => {
		const c = await agreed();
		c.server.edit(bank, { more: ["LOCATION:Room 4"] });
		await c.h.app.tasks.update("bank", { scheduled: null });
		c.server.failNext(4, "refused");
		expect(noteOf(await c.sync())).toBeUndefined();
		expect(c.event("bank")).not.toBeNull();
		expect(noteOf(await c.sync())).toEqual({ textDeleted: true });
		expect(c.event("bank")).toBeNull();
	});

	it("a refused delete of a cancelled event, and the date is put back: the event comes back", async () => {
		const c = await agreed();
		c.server.cancel(bank);
		c.server.failNext(4, "refused");
		expect(noteOf(await c.sync())).toEqual({ cleared: true });
		await c.h.app.store.undo();
		await c.sync();
		expect(c.task("bank").scheduled).toEqual(AT_10);
		expect(c.event("bank")?.cancelled).toBe(false);
		c.expectAgreed("bank");
	});

	it("the event was changed meanwhile: it is read and decided again, once", async () => {
		const c = await agreed();
		await rename(c);
		c.server.onRequest = ({ kind }) => {
			if (kind === "update") moveTo15(c);
		};
		const from = c.server.requests.length;
		const result = await c.sync();
		expect(c.server.requests.slice(from).map((r) => r.kind)).toEqual(["state", "read", "update", "read", "update"]);
		expect(result.failures).toEqual([]);
		c.server.onRequest = null;
		await c.sync();
		expect(c.task("bank")).toMatchObject({ title: "Call Ann", scheduled: AT_15 });
		c.expectAgreed("bank");
	});

	it("the event was changed meanwhile and cannot be read: it is left as it is on both sides", async () => {
		const c = await agreed();
		await rename(c);
		await c.h.app.tasks.update("rent", { title: "Pay" });
		c.server.onRequest = ({ kind, names: [name] }) => {
			if (kind !== "update") return;
			c.server.edit(name!, { title: "Call Sam" });
			cannotRead(c, ["bank"], "server");
		};
		const from = c.server.requests.length;
		const result = await c.sync();
		expect(result.failures).toMatchObject([{ kind: "server", taskId: "bank" }]);
		expect(c.server.writes(from).filter((write) => write.includes(bank))).toHaveLength(1);
		expect(c.event("bank")?.summary).toBe("Call Sam");
		expect(c.task("bank").title).toBe("Call Ann");
	});

	it("the event was deleted meanwhile: that is left to the next sync, which counts all that are gone", async () => {
		const c = await agreed();
		await rename(c);
		await c.h.app.tasks.update("rent", { title: "Pay" });
		c.server.onRequest = ({ kind, names: [name] }) => {
			if (kind === "update") c.server.remove(name!);
		};
		const result = await c.sync();
		expect(names(result)).toEqual([]);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		c.server.onRequest = null;
		expect((await c.sync()).waiting).toEqual(["bank", "rent"]);
	});

	describe.each(["radicale", "nextcloud"] as const)("a delete whose answer was lost, on a server like %s", (server) => {
		it("only the link is left to remove", async () => {
			const c = await agreed([BANK, RENT], server);
			await c.h.app.tasks.delete("bank");
			c.server.failNext(3, "lost after");
			await c.sync();
			const result = await c.sync();
			expect(result.failures).toEqual([]);
			expect(c.link("bank")).toBeUndefined();
			await expectQuiet(c);
		});

		it("the user deletes the event just before Logwell does", async () => {
			const c = await agreed([BANK, RENT], server);
			await c.h.app.tasks.delete("bank");
			c.server.onRequest = ({ kind }) => {
				if (kind === "delete") c.server.remove(bank);
			};
			expect((await c.sync()).failures).toEqual([]);
			expect(c.link("bank")).toBeUndefined();
		});
	});

	it("a move whose answer was lost and that was taken back is not made again", async () => {
		const c = await agreed();
		await c.h.app.tasks.update("bank", { scheduled: AT_15 });
		c.server.failNext(3, "lost after");
		await c.sync();
		await c.h.app.tasks.update("bank", { scheduled: AT_10 });
		const result = await c.sync();
		expect(result.changes).toEqual([]);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		c.expectAgreed("bank");
	});

	it("a move that arrives after the next sync is refused by the server", async () => {
		const c = await agreed();
		await c.h.app.tasks.update("bank", { scheduled: AT_15 });
		c.server.failNext(3, "late");
		await c.sync();
		await c.h.app.tasks.update("bank", { scheduled: AT_10 });
		await c.sync();
		c.server.arrive();
		await expectQuiet(c);
		expect(c.event("bank")?.start).toEqual(AT_10);
	});

	it("a create without an answer is never made twice", async () => {
		const c = await calendarHarness({ tasks: [BANK] });
		c.server.failNext(3, "lost after");
		await c.sync();
		const from = c.server.requests.length;
		await c.sync();
		expect(c.server.writes(from)).toEqual([]);
		c.expectAgreed("bank");
	});

	it("a server that gives no version: the event is read at the next sync, and nothing is sent", async () => {
		const c = await calendarHarness({ tasks: [BANK] });
		c.server.givesVersions = false;
		await c.sync();
		expect(c.link("bank")).toMatchObject({ etag: null, base: { title: "Call the bank" } });
		const from = c.server.requests.length;
		expect((await c.sync()).notes.size).toBe(0);
		expect(c.server.writes(from)).toEqual([]);
		expect(c.link("bank")?.etag).toBe(c.server.events.get(bank)!.etag);
	});

	it("many: the answers so far are saved every 25 events, and a stopped first sync goes on where it was", async () => {
		const tasks = Array.from({ length: 60 }, (_, i) => makeTask(`t${i}`, { scheduled: day("2026-10-05") }));
		const c = await calendarHarness({ tasks });
		const answered = () => [...c.h.app.store.state.calendarLinks.values()].filter((l) => l.sent === undefined).length;
		let atRequest52 = 0;
		c.server.onRequest = () => {
			if (c.server.requests.length === 2 + 52) atRequest52 = answered();
		};
		c.server.failNext(2 + 55, "lost before");
		const result = await c.sync();
		expect(atRequest52).toBe(50);
		expect(result.sent).toBe(54);
		expect(answered()).toBe(54);
		const from = c.server.requests.length;
		expect((await c.sync()).sent).toBe(6);
		expect(c.server.writes(from)).toHaveLength(6);
		await expectQuiet(c);
	});
});

describe("the database closes or cannot be written", () => {
	const three = [BANK, RENT, makeTask("milk", { title: "Buy milk", scheduled: day("2026-10-09") })];

	it("stopped during a request: its answer is stored, and nothing more is sent", async () => {
		const c = await calendarHarness({ tasks: three });
		c.server.onTaken = () => c.engine.stop();
		const result = await c.sync();
		expect(kinds(result)).toEqual(["stopped"]);
		expect(c.server.writes()).toEqual([`create ${bank}`]);
		c.expectAgreed("bank");
		const from = c.server.requests.length;
		expect(kinds(await c.sync())).toEqual(["stopped"]);
		expect(c.server.requests).toHaveLength(from);
	});

	it("stopped while reading: nothing is changed", async () => {
		const c = await agreed();
		moveTo15(c);
		c.server.onRequest = ({ kind }) => {
			if (kind === "read") c.engine.stop();
		};
		const { state } = c.h.app.store;
		expect(kinds(await c.sync())).toEqual(["stopped"]);
		expect(c.h.app.store.state).toBe(state);
	});

	it("read-only during a request: nothing more is written on either side, and the next sync knows what arrived", async () => {
		const c = await calendarHarness({ tasks: three });
		const saved: string[] = [];
		c.server.onRequest = async ({ kind }) => {
			if (kind !== "create") return;
			c.server.onRequest = null;
			await c.h.saveNow(c.h.store);
			saved.push(c.h.dbText());
			await makeReadOnly(c.h);
		};
		expect(kinds(await c.sync())).toEqual(["stopped"]);
		expect(c.server.writes()).toEqual([`create ${bank}`]);
		await makeWritable(c.h, saved[0]!);
		const from = c.server.requests.length;
		const result = await c.sync();
		expect(result.failures).toEqual([]);
		expect(c.server.writes(from)).toEqual([`create ${eventName("milk")}`, `create ${eventName("rent")}`]);
		for (const { id } of three) c.expectAgreed(id);
	});

	it("a database that cannot be saved: nothing is sent, so a delete that the file does not know is never taken for one of the user", async () => {
		const c = await agreed();
		await c.h.saveNow(c.h.store);
		await c.h.app.tasks.delete("bank");
		const locked = interceptWrite(c.h, (path) => path === DB_PATH, () => {
			throw new Error("The file is locked.");
		});
		const from = c.server.requests.length;
		expect((await c.sync()).failures).toMatchObject([{ kind: "not-saved", taskId: null }]);
		expect(c.server.writes(from)).toEqual([]);
		locked.restore();
		await c.restart({ killed: true });
		expect((await c.sync()).failures).toEqual([]);
		expect(c.task("bank").scheduled).toEqual(AT_10);
		c.expectAgreed("bank");
	});

	it("a database that can no longer be saved when changes are sent once more: they are not sent", async () => {
		const c = await agreed();
		await rename(c);
		let locked: ReturnType<typeof interceptWrite> | undefined;
		c.server.onRequest = async ({ kind }) => {
			if (kind !== "update") return;
			moveTo15(c);
			locked ??= interceptWrite(c.h, (path) => path === DB_PATH, () => {
				throw new Error("The file is locked.");
			});
		};
		const from = c.server.requests.length;
		expect(kinds(await c.sync())).toEqual(["not-saved"]);
		expect(c.server.writes(from)).toEqual([`update ${bank}`]);
		c.server.onRequest = null;
		locked!.restore();
		// As after a request without an answer: the next sync finds out.
		await c.sync();
		expect(c.task("bank")).toMatchObject({ title: "Call Ann", scheduled: AT_15 });
		c.expectAgreed("bank");
	});

	it("an edit that comes in during the save is saved too, and the sync goes on", async () => {
		const c = await agreed();
		await rename(c);
		const edits: Promise<unknown>[] = [];
		interceptWrite(c.h, (path) => path === DB_PATH, () => void edits.push(c.h.app.tasks.create({ title: "Buy milk" })), 1);
		expect(await c.sync()).toMatchObject({ failures: [], sent: 1 });
		expect(edits).toHaveLength(1);
		c.expectAgreed("bank");
	});

	it.each<[string, "read" | "update", boolean]>([
		["while the events are read", "read", false],
		["while the command waits for its turn", "read", true],
		["during a request", "update", false],
	])("another database that loads %s ends the sync: neither it nor what waits is touched", async (_name, during, isWaiting) => {
		const c = await agreed(some(9));
		for (let i = 0; i < 5; i++) c.server.remove(eventName(`t${i}`));
		await c.sync();
		await c.h.app.tasks.update("t8", { title: "Errand eight" });
		await c.h.app.tasks.update("t7", { title: "Errand seven" });
		const other = await calendarHarness({ tasks: [BANK, ...some(9)] });
		await other.h.saveNow(other.h.store);
		const waiting = c.waiting.load("db-1");
		c.server.onRequest = async ({ kind }) => {
			if (kind !== during) return;
			c.server.onRequest = null;
			const loaded = loadFile(c.h, other.h.dbText().replaceAll("db-1", "db-2").replace(/"revision":"[^"]+"/u, '"revision":"r-other0000001"'));
			// A backup that waits for the file to be loaded holds up the commands after it.
			if (isWaiting) void c.h.app.store.snapshot("pre-sync");
			else await loaded;
		};
		const from = c.server.requests.length;
		expect(kinds(await c.sync())).toEqual(["stopped"]);
		expect(c.h.app.store.storableDbId()).toBe("db-2");
		expect(c.server.writes(from)).toHaveLength(during === "read" ? 0 : 1);
		expect(c.h.app.store.state.calendarLinks.size).toBe(0);
		expect(c.waiting.load("db-1")).toEqual(waiting);
		expect(c.waiting.load("db-2")).toBeNull();
	});

	it("closed before the answer comes: the sync ends without an error", async () => {
		const c = await calendarHarness({ tasks: three });
		c.server.onRequest = async ({ kind }) => {
			if (kind !== "create") return;
			c.engine.stop();
			await c.h.store.close();
		};
		expect(kinds(await c.sync())).toEqual(["stopped"]);
	});
});

describe("many events gone at once", () => {
	const goneOf = async (total: number, gone: number, act: "remove" | "cancel" = "remove"): Promise<CalendarHarness> => {
		const c = await agreed(some(total));
		for (let i = 0; i < gone; i++) c.server[act](eventName(`t${i}`));
		return c;
	};
	const cleared = (c: CalendarHarness): number => [...c.h.app.store.state.tasks.values()].filter((t) => t.scheduled === null).length;
	const ids = (n: number): ID[] => some(n).map((t) => t.id);
	/** The choice for the first `n`. */
	const chosen = (kind: CalendarChoice["kind"], n = 5) => ({ choice: { kind, taskIds: ids(n) } });

	it.each<[string, number, number, "remove" | "cancel", number]>([
		["four of nine are cleared", 9, 4, "remove", 0],
		["five of nine wait", 9, 5, "remove", 5],
		["five of nine wait, cancelled", 9, 5, "cancel", 5],
		["the only one is cleared", 1, 1, "remove", 0],
		["two of two wait", 2, 2, "remove", 2],
		["two of three are cleared", 3, 2, "remove", 0],
	])("%s", async (_name, total, gone, act, waiting) => {
		const c = await goneOf(total, gone, act);
		const result = await c.sync();
		expect(result.waiting).toEqual(ids(waiting));
		expect(cleared(c)).toBe(gone - waiting);
	});

	it("a task that waits keeps its date and link, while the others and new ones go on", async () => {
		const c = await goneOf(6, 5);
		await c.h.app.tasks.update("t5", { title: "Errand five" });
		await c.h.app.tasks.update("t0", { title: "Errand zero" });
		c.h.addTask(BANK);
		const link = c.link("t0");
		const result = await c.sync();
		expect(result).toMatchObject({ waiting: ids(5), sent: 2, changes: [] });
		expect(c.link("t0")).toBe(link);
		expect(result.notes.size).toBe(0);
		c.expectAgreed("t5");
		c.expectAgreed("bank");
	});

	it("goes on waiting after a restart and when fewer are gone, until the event is there again", async () => {
		const c = await goneOf(9, 5);
		const texts = [0, 1].map((i) => newEvent(c.task(`t${i}`), `logwell-t${i}`, "2026-10-01T09:00:00.000Z"));
		await c.sync();
		await c.h.saveNow(c.h.store);
		await c.restart({ killed: true });
		texts.forEach((text, i) => c.server.put(eventName(`t${i}`), text));
		expect((await c.sync()).waiting).toEqual(["t2", "t3", "t4"]);
		expect(cleared(c)).toBe(0);
		c.expectAgreed("t0");
	});

	it.each(["remove", "cancel"] as const)("'clear' clears the dates of those that waited (%s)", async (act) => {
		const c = await goneOf(9, 5, act);
		await c.sync();
		const result = await c.sync(chosen("clear"));
		expect(result.waiting).toEqual([]);
		expect(names(result)).toEqual(ids(5));
		expect(cleared(c)).toBe(5);
		for (const id of ids(5)) expect(c.server.events.has(eventName(id))).toBe(false);
		await expectQuiet(c);
	});

	it.each(["remove", "cancel"] as const)("'put back' makes their events again (%s)", async (act) => {
		const c = await goneOf(9, 5, act);
		await c.sync();
		const result = await c.sync(chosen("putBack"));
		expect(result).toMatchObject({ waiting: [], sent: 5, changes: [] });
		expect(cleared(c)).toBe(0);
		for (const id of ids(9)) c.expectAgreed(id);
		await expectQuiet(c);
	});

	it.each<["remove" | "cancel", "clear" | "putBack"]>([
		["remove", "clear"],
		["remove", "putBack"],
		["cancel", "clear"],
		["cancel", "putBack"],
	])("after a restore, when the links know nothing (%s, %s)", async (act, choice) => {
		const c = await agreed(some(9));
		const backup = c.h.app.data.exportJson();
		for (const id of ids(6)) c.server[act](eventName(id));
		await restoreBackup(c, backup);
		expect((await c.sync()).waiting).toEqual(ids(6));
		const result = await c.sync(chosen(choice, 6));
		expect(result).toMatchObject({ failures: [], waiting: [] });
		expect(cleared(c)).toBe(choice === "clear" ? 6 : 0);
		expect(names(result)).toEqual(choice === "clear" ? ids(6) : []);
		for (const id of ids(6)) {
			expect(noteOf(result, id)).toEqual(choice === "clear" ? { cleared: true } : { putBack: true });
			if (choice === "clear") expect(c.server.events.has(eventName(id))).toBe(false);
			else c.expectAgreed(id);
		}
		await expectQuiet(c);
	});

	it.each(["remove", "cancel"] as const)("'clear' also clears a date that was changed here since (%s)", async (act) => {
		const c = await goneOf(9, 5, act);
		await c.sync();
		await c.h.app.tasks.update("t0", { scheduled: AT_15 });
		expect((await c.sync()).waiting).toEqual(ids(5));
		const result = await c.sync(chosen("clear"));
		expect(noteOf(result, "t0")).toMatchObject({ cleared: true });
		expect(cleared(c)).toBe(5);
		expect(c.event("t0")).toBeNull();
		await expectQuiet(c);
	});

	it.each([undefined, "clear"] as const)("one whose event cannot be read goes on waiting (choice: %s)", async (choice) => {
		const c = await goneOf(9, 5);
		await c.sync();
		const canRead = cannotRead(c, ["t0"], "server");
		const result = await c.sync(choice && chosen(choice));
		expect([...result.waiting].sort()).toEqual(choice === undefined ? ids(5) : ["t0"]);
		canRead();
		// Alone it would be cleared.
		expect((await c.sync()).waiting).toContain("t0");
		expect(c.task("t0").scheduled).not.toBeNull();
	});

	it("a choice covers only the tasks it names, when more are gone by then", async () => {
		const c = await goneOf(9, 5);
		await c.sync();
		c.server.remove(eventName("t5"));
		const result = await c.sync(chosen("clear"));
		expect(result.waiting).toEqual(["t5"]);
		expect(cleared(c)).toBe(5);
		expect(c.task("t5").scheduled).not.toBeNull();
	});

	it("'put back' leaves what the calendar did since: an event that is there again is not written over", async () => {
		const c = await goneOf(9, 5);
		const text = newEvent({ ...c.task("t0"), title: "Errand moved" }, "logwell-t0", "2026-10-01T09:00:00.000Z");
		await c.sync();
		c.server.put(eventName("t0"), text);
		await c.sync(chosen("putBack"));
		expect(c.task("t0").title).toBe("Errand moved");
	});

	it("'put back' whose sync is cut off before it is saved is not forgotten: they wait again", async () => {
		const c = await goneOf(9, 5);
		await c.sync();
		await c.h.saveNow(c.h.store);
		// One of the five is finished: four alone would be cleared.
		await c.h.app.tasks.complete("t0");
		await c.h.saveNow(c.h.store);
		c.server.failNext(3, "offline");
		beforeWrites(c, () => {
			throw new Error("The disk is full.");
		});
		await c.sync(chosen("putBack"));
		c.server.clearFaults();
		await c.restart({ killed: true });
		expect((await c.sync()).waiting).toEqual(["t1", "t2", "t3", "t4"]);
		expect(cleared(c)).toBe(0);
	});

	it("a sync that fails still says who waits", async () => {
		const c = await goneOf(9, 5);
		await c.sync();
		c.server.failNext(1, "offline");
		expect((await c.sync(chosen("clear"))).waiting).toEqual(ids(5));
	});

	it.each<[string, unknown]>([
		["a text", "t0"],
		["another version", { v: 2, taskIds: ["t0"] }],
		["no list", { v: 1, taskIds: "t0" }],
		["a list with other things", { v: 1, taskIds: [1, null] }],
	])("what this device stored cannot be read and counts as none: %s", async (_name, stored) => {
		const c = await goneOf(9, 1);
		c.waiting.save("db-1", stored as never);
		expect((await c.sync()).waiting).toEqual([]);
		expect(cleared(c)).toBe(1);
	});

	it("a device that cannot store them keeps them in memory", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const c = await goneOf(9, 5);
		c.waiting.save = () => {
			throw new Error("The storage is full.");
		};
		await c.sync();
		await c.h.app.tasks.complete("t0");
		expect((await c.sync()).waiting).toEqual(["t1", "t2", "t3", "t4"]);
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});
});

describe("over time", () => {
	it("create, sync, restart, sync, link lost, sync: always one event", async () => {
		const c = await calendarHarness({ tasks: [BANK] });
		const ours = () => [...c.server.events.keys()].filter((name) => name.includes("bank"));
		await c.sync();
		await c.restart();
		await c.sync();
		c.h.setCalendarLinks([], c.h.store);
		await c.sync();
		expect(ours()).toEqual([bank]);
		expect(c.server.writes()).toEqual([`create ${bank}`]);
		c.expectAgreed("bank");
	});

	it("an event whose calendar app drops what it does not know still syncs both ways", async () => {
		const c = await agreed();
		c.server.put(bank, unmarked(c.server.text(bank)));
		c.server.edit(bank, { title: "Call Sam" });
		await c.sync();
		await c.h.app.tasks.update("bank", { scheduled: AT_15 });
		await c.sync();
		expect(c.task("bank")).toMatchObject({ title: "Call Sam", scheduled: AT_15 });
		c.expectAgreed("bank");
	});

	it("random edits on every side come to rest, also when one server writes the events in its own way", async () => {
		for (let seed = 1; seed <= 60; seed++) {
			const random = seededRandom(seed);
			const c = await agreed([BANK, RENT], undefined, 2);
			c.servers[1]!.onTaken = ({ names: [name = ""] }) => {
				const event = c.servers[1]!.events.get(name);
				if (event !== undefined) c.servers[1]!.put(name, unmarked(event.text));
			};
			for (let step = 1; step <= 20; step++) {
				const id = random() < 0.5 ? "bank" : "rent";
				const start = at("2026-10-10", `10:${10 + step}`);
				const n = random() < 0.5 ? 0 : 1;
				const act = random();
				if (act < 0.4) expect((await c.sync({}, n)).failures).toEqual([]);
				else if (act < 0.6) await c.h.app.tasks.update(id, random() < 0.5 ? { title: `Task ${step}` } : { scheduled: start });
				else c.servers[n]!.edit(eventName(id), random() < 0.5 ? { title: `Event ${step}` } : { start, end: at("2026-10-10", `11:${10 + step}`) });
			}
			for (const n of [0, 1, 0, 1]) expect((await c.sync({}, n)).failures).toEqual([]);
			for (const id of ["bank", "rent"]) for (const n of [0, 1]) c.expectAgreed(id, n);
			await expectQuiet(c);
		}
	});

	it("a time in UTC is taken in the zone of the task, and for a day in the display zone", async () => {
		const c = await agreed([makeTask("bank", { ...BANK, scheduled: timed("2026-10-05T17:00", "Asia/Tokyo") }), RENT]);
		for (const id of ["bank", "rent"]) c.server.edit(eventName(id), { more: ["DTSTART:20261006T130000Z", "DTEND:20261006T134500Z"] });
		await c.sync();
		expect(c.task("bank").scheduled).toEqual(timed("2026-10-06T22:00", "Asia/Tokyo"));
		expect(c.task("rent").scheduled).toEqual(timed("2026-10-06T15:00", ZONE));
	});

	it("a delete without an answer that arrives after a restore and a sync clears the date. It is told, and Undo brings the date back", async () => {
		const c = await agreed();
		const backup = c.h.app.data.exportJson();
		await c.h.app.tasks.delete("bank");
		c.server.failNext(3, "late");
		await c.sync();
		await restoreBackup(c, backup);
		// Both sides say the same, so nothing is sent that would make the server refuse the delete.
		expect(await c.sync()).toMatchObject({ failures: [], sent: 0 });
		c.server.arrive();
		const result = await c.sync();
		expect(noteOf(result)).toEqual({ cleared: true });
		expect(names(result)).toEqual(["bank"]);
		await c.h.app.store.undo();
		await c.sync();
		expect(c.task("bank").scheduled).toEqual(AT_10);
		c.expectAgreed("bank");
	});

	it("an edit of another device that arrives between deciding and the command is decided again", async () => {
		const c = await agreed();
		await c.h.saveNow(c.h.store);
		moveTo15(c);
		c.server.onRequest = async ({ kind }) => {
			if (kind !== "read") return;
			c.server.onRequest = null;
			await editElsewhere(c, (other) => other.app.tasks.update("bank", { title: "Call Ann", scheduled: at("2026-10-08", "09:00") }));
		};
		const result = await c.sync();
		expect(result.failures).toEqual([]);
		expect(noteOf(result)).toEqual({ lost: { scheduled: AT_15 } });
		expect(c.task("bank")).toMatchObject({ title: "Call Ann", scheduled: at("2026-10-08", "09:00") });
		c.expectAgreed("bank");
		c.expectAgreed("rent");
		await expectQuiet(c);
	});

	it("an edit of another device that arrives between two requests: every task goes out as it is then, and nothing is taken for a change in the calendar", async () => {
		const c = await agreed([BANK, RENT, makeTask("milk", { title: "Buy milk", scheduled: day("2026-10-09") })]);
		await rename(c);
		await c.h.app.tasks.delete("rent");
		await c.h.app.tasks.update("milk", { title: "Buy oat milk" });
		c.server.onRequest = async ({ kind }) => {
			if (kind !== "delete") return;
			c.server.onRequest = null;
			await editElsewhere(c, (other) => other.app.tasks.update("milk", { scheduled: AT_15 }));
		};
		const result = await c.sync();
		expect(result).toMatchObject({ failures: [], changes: [] });
		expect(result.notes.size).toBe(0);
		const next = await c.sync();
		expect(next).toMatchObject({ failures: [], changes: [] });
		expect(next.notes.size).toBe(0);
		expect(c.event("rent")).toBeNull();
		expect(c.link("rent")).toBeUndefined();
		expect(c.event("milk")).toMatchObject({ summary: "Buy oat milk", start: AT_15 });
		for (const id of ["bank", "milk"]) c.expectAgreed(id);
		expect(await c.h.store.listConflicts()).toEqual([]);
		await expectQuiet(c);
	});

	it("two syncs asked for at once run one after the other", async () => {
		const c = await calendarHarness({ tasks: [BANK] });
		const [first, second] = await Promise.all([c.sync(), c.sync()]);
		expect([first.sent, second.sent]).toEqual([1, 0]);
		expect(c.link("bank")?.calendar).toBe(CONNECTION);
	});
});

// A save that fails, or an app that is killed, can never leave a task without what its link knows, or the other way round.
describe("every write of a file fails from the n-th on, and the app is killed", () => {
	const setUp = async (): Promise<CalendarHarness> => {
		const c = await agreed([BANK, RENT, makeTask("milk", { title: "Buy milk", scheduled: day("2026-10-09") })]);
		await c.h.saveNow(c.h.store);
		moveTo15(c);
		c.server.remove(eventName("rent"));
		await c.h.app.tasks.update("milk", { title: "Buy oat milk" });
		await c.h.app.tasks.create({ title: "Book the dentist", scheduled: AT_15 });
		await c.h.saveNow(c.h.store);
		return c;
	};
	/** The sync with a save before every request and at the end; `failFrom` counts the writes and appends of files. */
	const run = async (failFrom: number): Promise<{ c: CalendarHarness; writes: number }> => {
		const c = await setUp();
		let writes = 0;
		const fail = (path: string): void => {
			if (++writes >= failFrom) throw new Error(`no write of ${path}`);
		};
		beforeWrites(c, fail);
		const save = (): Promise<void> => c.h.saveNow(c.h.store).catch(() => undefined);
		c.server.onRequest = save;
		await c.sync().catch(() => undefined);
		await save();
		c.server.onRequest = null;
		// The files can be written again.
		failFrom = Infinity;
		return { c, writes };
	};

	it("the task and its link are both old or both new, and the next sync brings both sides together", async () => {
		const { writes } = await run(Infinity);
		expect(writes).toBeGreaterThan(2);
		const seen = new Set<string>();
		for (let n = 1; n <= writes + 1; n++) {
			const { c } = await run(n);
			expect(c.h.dbText(), DB_PATH).not.toBe("");
			await c.restart({ killed: true });
			expect(c.h.app.store.readOnlyState).toBeNull();
			// The move that was pulled, and the deletion that cleared a date.
			const start = c.link("bank")!.base.start;
			expect(start, `write ${n}`).toBe(c.task("bank").scheduled!.kind === "datetime" && (c.task("bank").scheduled as { local: string }).local === "2026-10-06T15:00" ? "2026-10-06T15:00 Europe/Berlin" : "2026-10-05T10:00 Europe/Berlin");
			expect(c.link("rent") === undefined, `write ${n}`).toBe(c.task("rent").scheduled === null);
			seen.add(`${start} ${c.task("rent").scheduled === null}`);
			const result = await c.sync();
			expect(result.failures, `write ${n}`).toEqual([]);
			expect(c.task("rent").scheduled, `write ${n}`).toBeNull();
			for (const t of c.h.app.store.state.tasks.values()) if (t.scheduled !== null) c.expectAgreed(t.id);
			expect(c.task("bank").scheduled, `write ${n}`).toEqual(AT_15);
			await expectQuiet(c);
			c.server.expectForeignUntouched();
		}
		// Both outcomes were seen, so the check means something.
		expect([...seen].sort()).toEqual(["2026-10-05T10:00 Europe/Berlin false", "2026-10-06T15:00 Europe/Berlin true"]);
	});
});
