import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection } from "../../src/app/calendarConnection";
import { CALENDAR_LATE_LABEL, CALENDAR_SYNC_LABEL, type CalendarSyncFailure, type CalendarSyncOptions, type CalendarSyncResult } from "../../src/app/CalendarSync";
import { CommandQueue } from "../../src/app/events";
import type { SyncStart } from "../../src/obsidian/calendarNotices";
import type { CalendarSwitch } from "../../src/obsidian/calendarPorts";
import { CalendarScheduler } from "../../src/obsidian/calendarScheduler";
import { PUSH_DELAY_MS } from "../../src/obsidian/syncScheduler";
import { appHarness, makeReadOnly } from "../app/harness";
import { day, makeCalendarLink, makeTask } from "../persistence/fixtures";

// Which edits the calendar sync pushes, and its switch, first sync, choice and failures. Fake timers; the engine is a
// stub. When a sync runs at all is tested with the TickTick scheduler, which shares it.

const NOW = "2026-10-01T09:59:00.000Z";
const MIN = 60_000;
const CONNECTION: CalendarConnection = { id: "c-1", service: "other", server: "https://calendar.example.com/", calendar: "https://calendar.example.com/sam/1b2c/", name: "Logwell", userName: "sam", secretId: "" };
const DAY = day("2026-10-02");

const result = (patch: Partial<CalendarSyncResult> = {}): CalendarSyncResult => ({ failures: [], sent: 0, changes: [], notes: new Map(), waiting: [], ...patch });
const failed = (kind: CalendarSyncFailure["kind"], patch: Partial<CalendarSyncFailure> = {}) => result({ failures: [{ kind, message: "HTTP 500 for sam", retryAfterSec: null, taskId: null, ...patch }] });

/** An engine whose syncs end when the test says so, or at once with the next of `results`. */
class StubEngine {
	isStopped = false;
	constructor(private readonly runs: Run[]) {}
	stop(): void {
		this.isStopped = true;
	}
	sync(options: CalendarSyncOptions = {}): Promise<CalendarSyncResult> {
		return new Promise((resolve, reject) => this.runs.push({ engine: this, options, resolve, reject }));
	}
}
interface Run {
	engine: StubEngine;
	options: CalendarSyncOptions;
	resolve: (result: CalendarSyncResult) => void;
	reject: (err: unknown) => void;
}

async function setup(state: CalendarSwitch = "on") {
	const h = await appHarness();
	h.addTask(makeTask("dated", { scheduled: DAY }));
	h.addTask(makeTask("plain"));
	h.addTask(makeTask("daily", { scheduled: DAY, repeat: { rule: "FREQ=DAILY", start: DAY } }));
	vi.useFakeTimers({ now: Date.parse(NOW), toFake: ["setTimeout", "clearTimeout", "Date"] });
	const runs: Run[] = [];
	const notices: string[] = [];
	const errors: unknown[] = [];
	const starts: SyncStart[] = [];
	const device = { state, get: () => device.state, set: (_id: string, next: CalendarSwitch) => void (device.state = next) };
	const tell = vi.fn((_result: CalendarSyncResult, start: SyncStart) => (starts.push(start), false));
	const queue = new CommandQueue();
	const scheduler = new CalendarScheduler({
		store: h.app.store,
		connection: CONNECTION,
		device,
		queue,
		engine: () => new StubEngine(runs),
		tell,
		pullMinutes: () => 5,
		timers: { set: (fn, ms) => setTimeout(fn, ms) as unknown as number, clear: (t) => clearTimeout(t) },
		now: () => Date.now(),
		notify: (m) => notices.push(m),
		notifyFailure: (_failure, text) => notices.push(text),
		error: (e) => errors.push(e),
	});
	scheduler.start();
	/** Ends the latest sync. */
	const end = async (outcome: CalendarSyncResult | Error = result()) => {
		await advance(0);
		const run = runs.at(-1)!;
		if (outcome instanceof Error) run.reject(outcome);
		else run.resolve(outcome);
		await advance(0);
	};
	await advance(0);
	return { h, scheduler, queue, runs, notices, errors, starts, device, tell, end };
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Sets up a scheduler whose sync at the start is done. */
async function quiet() {
	const s = await setup();
	await s.end();
	return s;
}

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.useRealTimers());

describe("which edits are pushed", () => {
	type Setup = Awaited<ReturnType<typeof quiet>>;
	const pulled = ({ h }: Setup, label: string) => h.app.store.run(label, (tx) => tx.put("tasks", { ...tx.base.tasks.get("dated")!, title: "x" }));
	const inOwnSync = async (s: Setup, label: string) => {
		void s.scheduler.syncNow();
		await advance(0);
		await pulled(s, label);
		await s.end();
	};
	/** A sync is asked for while that of another calendar runs. Returns what ends that one. */
	const waitForOther = (s: Setup): (() => void) => {
		let release = (): void => undefined;
		void s.queue.run(() => new Promise<void>((resolve) => (release = resolve)));
		void s.scheduler.syncNow();
		return () => release();
	};
	it.each<[string, (s: Setup) => Promise<unknown>, number]>([
		["the title of a task with a scheduled date", (s) => s.h.app.tasks.update("dated", { title: "x" }), 1],
		["a task that gets a scheduled date", (s) => s.h.app.tasks.update("plain", { scheduled: DAY }), 1],
		["a task that loses it", (s) => s.h.app.tasks.update("dated", { scheduled: null }), 1],
		["a task that is deleted", (s) => s.h.app.tasks.delete("dated"), 1],
		["a task without a scheduled date", (s) => s.h.app.tasks.update("plain", { title: "x" }), 0],
		["a repeating task", (s) => s.h.app.tasks.update("daily", { title: "x" }), 0],
		["what the sync itself changed", (s) => inOwnSync(s, CALENDAR_SYNC_LABEL), 0],
		["what it changed late", (s) => inOwnSync(s, CALENDAR_LATE_LABEL), 0],
		["what the sync of another calendar changed", (s) => pulled(s, CALENDAR_SYNC_LABEL), 1],
		["what that one changed late", (s) => pulled(s, CALENDAR_LATE_LABEL), 1],
		[
			"what that one changed while this one waits for its turn, and sends it then",
			async (s) => {
				const release = waitForOther(s);
				await pulled(s, CALENDAR_SYNC_LABEL);
				release();
				await s.end();
			},
			0,
		],
	])("%s", async (_name, edit, pushes) => {
		const s = await quiet();
		await edit(s);
		const before = s.runs.length;
		await advance(PUSH_DELAY_MS);
		expect(s.runs.length - before).toBe(pushes);
	});

	it("a sync waits for that of another calendar, and its Undo leaves out what that one changed", async () => {
		const s = await quiet();
		const release = waitForOther(s);
		await pulled(s, CALENDAR_SYNC_LABEL);
		expect([s.runs.length, s.scheduler.busy]).toEqual([1, true]);
		release();
		await advance(0);
		expect(s.runs).toHaveLength(2);
		await s.end();
		expect(s.starts.at(-1)?.mark).toBe(s.h.app.store.undoMark());
	});
});

describe("the switch for this device", () => {
	it.each(["off", "paused"] as const)("while it is %s nothing runs", async (state) => {
		const s = await setup(state);
		await s.h.app.tasks.update("dated", { title: "x" });
		await advance(61 * MIN);
		await s.scheduler.syncNow();
		expect(s.runs).toEqual([]);
		expect(s.scheduler.isActive()).toBe(false);
	});

	it("turning it off stops the sync that runs and says nothing of its end", async () => {
		const s = await setup();
		s.scheduler.halt("off");
		expect(s.runs[0]!.engine.isStopped).toBe(true);
		await s.end(failed("stopped"));
		expect(s.notices).toEqual([]);
		expect(s.scheduler.status().error).toBeNull();
		await advance(61 * MIN);
		expect(s.runs).toHaveLength(1);
	});
});

describe("the first sync", () => {
	async function first() {
		const s = await setup("off");
		void s.scheduler.turnOn(true);
		await advance(0);
		return s;
	}
	const progress = (s: Awaited<ReturnType<typeof first>>, done: number, total: number) => s.runs.at(-1)!.options.onProgress!(done, total);

	it("shows how many are sent, then tells their number once", async () => {
		const s = await first();
		expect(s.device.state).toBe("on");
		progress(s, 0, 1);
		expect(s.scheduler.sending).toEqual({ sent: 0, total: 1 });
		progress(s, 1, 1);
		expect(s.scheduler.sending).toEqual({ sent: 1, total: 1 });
		await s.h.app.store.run("links", (tx) => tx.put("calendarLinks", makeCalendarLink("dated", { calendar: "c-1" })), { undoable: false });
		await s.end();
		expect(s.scheduler.sending).toBeNull();
		expect(s.starts.map(({ firstSent }) => firstSent)).toEqual([1]);
		void s.scheduler.syncNow();
		await s.end();
		expect(s.starts.map(({ firstSent }) => firstSent)).toEqual([1, null]);
	});

	it("Stop ends it after the request that is out, and Continue goes on with a new engine", async () => {
		const s = await first();
		progress(s, 0, 1);
		s.scheduler.halt("paused");
		expect(s.device.state).toBe("paused");
		await s.end(failed("stopped"));
		expect(s.notices).toEqual([]);
		expect(s.starts.at(-1)?.firstSent).toBeNull();
		await advance(61 * MIN);
		expect(s.runs).toHaveLength(1);
		void s.scheduler.turnOn(true);
		await advance(0);
		expect(s.runs).toHaveLength(2);
		expect(s.runs[1]!.engine).not.toBe(s.runs[0]!.engine);
		expect(s.runs[1]!.engine.isStopped).toBe(false);
		expect(s.device.state).toBe("on");
	});

	it("Continue before the stopped sync ended waits for its end", async () => {
		const s = await first();
		s.scheduler.halt("paused");
		void s.scheduler.turnOn(true);
		await advance(0);
		expect(s.runs).toHaveLength(1);
		await s.end(failed("stopped"));
		expect(s.runs).toHaveLength(2);
		expect(s.notices).toEqual([]);
	});

	it("one that fails goes on by itself at the next sync, and is still the first", async () => {
		const s = await first();
		await s.end(failed("network"));
		await advance(5 * MIN);
		expect(s.runs).toHaveLength(2);
		progress(s, 0, 1);
		expect(s.scheduler.sending).not.toBeNull();
	});

	it("a later sync shows no progress", async () => {
		const s = await setup();
		s.runs[0]!.options.onProgress!(0, 1);
		expect(s.scheduler.sending).toBeNull();
	});
});

describe("events that are gone", () => {
	it("the choice goes to the next sync only, for the tasks the user saw", async () => {
		const s = await setup();
		await s.end(result({ waiting: ["dated"] }));
		expect(s.scheduler.waiting).toEqual(["dated"]);
		void s.scheduler.choose({ kind: "clear", taskIds: ["dated"] });
		await advance(0);
		expect(s.runs[1]!.options).toMatchObject({ choice: { kind: "clear", taskIds: ["dated"] } });
		await s.end();
		expect(s.starts.map(({ choice }) => choice)).toEqual([undefined, "clear"]);
		expect(s.scheduler.waiting).toEqual([]);
		void s.scheduler.syncNow();
		await advance(0);
		expect(s.runs[2]!.options.choice).toBeUndefined();
	});

	it("a choice made while a sync runs waits for the next one", async () => {
		const s = await setup();
		void s.scheduler.choose({ kind: "putBack", taskIds: ["dated"] });
		await advance(0);
		expect(s.runs).toHaveLength(1);
		await s.end(result({ waiting: ["dated"] }));
		expect(s.runs[1]!.options.choice?.kind).toBe("putBack");
	});
});

describe("what a sync ends with", () => {
	it.each<[CalendarSyncFailure["kind"], string]>([
		["unauthorized", "CalDAV calendar: the server refused the user name or password."],
		["network", "CalDAV calendar: the server could not be reached."],
		["calendar-gone", 'CalDAV calendar: the "Logwell" calendar no longer exists on the server.'],
		["not-saved", "CalDAV calendar: the database could not be saved."],
		["bad-response", "CalDAV calendar: the server gave an answer that Logwell cannot use."],
	])("%s is told once while it stays the same, again after a sync that went well", async (kind, text) => {
		const s = await setup();
		await s.end(failed(kind));
		expect(s.notices).toEqual([text]);
		expect(s.scheduler.problem?.kind).toBe(kind);
		await advance(5 * MIN);
		await s.end(failed(kind));
		expect(s.notices).toHaveLength(1);
		await advance(5 * MIN);
		await s.end();
		expect(s.scheduler.problem).toBeNull();
		await advance(5 * MIN);
		await s.end(failed(kind));
		expect(s.notices).toEqual([text, text]);
	});

	it("one event the server refused is no failure of the sync", async () => {
		const s = await setup();
		await s.end(failed("bad-response", { taskId: "dated" }));
		expect(s.notices).toEqual([]);
		expect(s.scheduler.status()).toMatchObject({ error: null });
		expect(s.scheduler.status().lastSyncAt).not.toBeNull();
		expect(s.tell).toHaveBeenCalledOnce();
	});

	it("waits as long as the server asks", async () => {
		const s = await setup();
		await s.end(failed("rate-limited", { retryAfterSec: 600 }));
		await advance(10 * MIN - 1);
		expect(s.runs).toHaveLength(1);
		await advance(1);
		expect(s.runs).toHaveLength(2);
	});

	it("'Sync now' says it is done, unless something else was said", async () => {
		const s = await quiet();
		void s.scheduler.syncNow();
		await s.end();
		expect(s.notices).toEqual(["CalDAV calendar: synced."]);
		s.tell.mockReturnValueOnce(true);
		void s.scheduler.syncNow();
		await s.end();
		expect(s.notices).toHaveLength(1);
	});

	it("an error is shown and the next sync runs", async () => {
		const s = await setup();
		await s.end(new Error("no space left"));
		expect(s.errors).toEqual([new Error("no space left")]);
		expect(s.scheduler.status().error).toBe("no space left");
		await advance(5 * MIN);
		expect(s.runs).toHaveLength(2);
	});
});

it("nothing runs while the database cannot be written", async () => {
	const s = await quiet();
	await s.h.saveNow();
	await makeReadOnly(s.h);
	await s.scheduler.syncNow();
	await advance(61 * MIN);
	expect(s.runs).toHaveLength(1);
});

it("a closed session sends nothing more", async () => {
	const s = await setup();
	s.scheduler.dispose();
	expect(s.runs[0]!.engine.isStopped).toBe(true);
	await s.end(failed("stopped"));
	await advance(61 * MIN);
	expect(s.runs).toHaveLength(1);
	expect(s.tell).not.toHaveBeenCalled();
	expect(s.notices).toEqual([]);
});
