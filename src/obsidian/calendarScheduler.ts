import { type CalendarConnection, calendarLabel } from "../app/calendarConnection";
import { sentSoFar } from "../app/calendarSetup";
import { CALENDAR_LATE_LABEL, CALENDAR_SYNC_LABEL, type CalendarChoice, type CalendarSync, type CalendarSyncFailure, type CalendarSyncResult, wasCutOff } from "../app/CalendarSync";
import { type CommandQueue, EventBus } from "../app/events";
import type { AppEvents } from "../app/store";
import { syncsToCalendar } from "../domain/caldav/event";
import { clamp } from "../domain/text";
import type { ID, Task } from "../domain/types";
import { problemOf, type SyncStart } from "./calendarNotices";
import type { LocalStorageCalendarDevice } from "./calendarPorts";
import { SyncScheduler, type SyncSchedulerDeps, type SyncStatus } from "./syncScheduler";

// The sync with one calendar on this device: whether it is on, which edits it pushes, the first sync with its Stop and
// Continue, and the choice for events that are gone. When it runs is in `SyncScheduler`.

export interface CalendarSchedulerDeps extends SyncSchedulerDeps<CalendarSyncResult> {
	connection: CalendarConnection;
	device: Pick<LocalStorageCalendarDevice, "get" | "set">;
	/** Shared by the calendars of the database, which sync one after another. */
	queue: CommandQueue;
	/** A new engine for the connection. One that was stopped sends nothing more. */
	engine(): Pick<CalendarSync, "sync" | "stop">;
	/** Tells what a sync did, but for the failures that ended it. Whether anything was said. */
	tell(result: CalendarSyncResult, start: SyncStart): boolean;
}

/** How far the first sync is. */
export interface CalendarProgress {
	sent: number;
	total: number;
}

const OWN_LABELS: ReadonlySet<string> = new Set([CALENDAR_SYNC_LABEL, CALENDAR_LATE_LABEL]);

export class CalendarScheduler extends SyncScheduler<CalendarSyncResult> {
	readonly events = new EventBus<{ status: SyncStatus }>();
	/** The first sync while it sends; null at any other time. */
	sending: CalendarProgress | null = null;
	/** The tasks whose events are gone and that wait for a choice, from the latest sync. */
	waiting: readonly ID[] = [];
	/** What cut off the latest sync; null when it came to its end. */
	problem: CalendarSyncFailure | null = null;
	private engine: Pick<CalendarSync, "sync" | "stop"> | null = null;
	/** The next sync is the first one of this connection here, or goes on with it. */
	private isFirst = false;
	/** What the user chose for tasks that wait, until a sync that was given it came to its end. */
	private choice: CalendarChoice | undefined = undefined;
	private syncStart: Pick<SyncStart, "mark" | "choice"> = { mark: 0, choice: undefined };
	/** The user stopped the sync whose result is told now, so its end is no failure. */
	private wasHalted = false;

	constructor(protected override readonly deps: CalendarSchedulerDeps) {
		super(deps);
	}

	get connection(): CalendarConnection {
		return this.deps.connection;
	}

	private get label(): string {
		return calendarLabel(this.connection.service);
	}

	protected get syncedText(): string {
		return `${this.label}: synced.`;
	}

	/** Turns the sync on for this device and starts one. `isFirst`: its progress is shown. */
	async turnOn(isFirst: boolean): Promise<void> {
		this.deps.device.set(this.connection.id, "on");
		this.isFirst = isFirst;
		this.refresh();
		await this.syncNow();
	}

	/** Turns it off, or stops the first sync until it is continued. The request that is out is finished. */
	halt(state: "off" | "paused"): void {
		this.deps.device.set(this.connection.id, state);
		this.stopEngine();
		this.refresh();
	}

	/** A sync that does what the user chose for the tasks whose events are gone. */
	async choose(choice: CalendarChoice): Promise<void> {
		if (!this.isActive()) return;
		this.choice = choice;
		await this.syncNow();
	}

	override dispose(): void {
		super.dispose();
		this.stopEngine();
	}

	private stopEngine(): void {
		this.engine?.stop();
		this.engine = null;
	}

	protected isSetUp(): boolean {
		return this.deps.device.get(this.connection.id) === "on";
	}

	protected runSync(): Promise<CalendarSyncResult> {
		// One that is stopped while it waits for its turn ends there: its engine sends nothing more.
		const engine = (this.engine ??= this.deps.engine());
		const { choice } = this;
		return this.deps.queue.run(() => this.syncWith(engine, choice));
	}

	private async syncWith(engine: Pick<CalendarSync, "sync" | "stop">, choice: CalendarChoice | undefined): Promise<CalendarSyncResult> {
		this.syncStart = { mark: this.deps.store.undoMark(), choice: choice?.kind };
		try {
			const result = await engine.sync({ choice, onProgress: (done, total) => this.progressed(done, total) });
			// One made while this sync ran is for the next.
			if (this.choice === choice && !wasCutOff(result)) this.choice = undefined;
			return result;
		} catch (err) {
			// It ended before it had a result; the base class keeps and shows the error.
			this.problem = null;
			throw err;
		} finally {
			this.wasHalted = this.engine !== engine;
			this.sending = null;
		}
	}

	private progressed(done: number, toSend: number): void {
		if (!this.isFirst || this.disposed) return;
		const total = this.sending?.total ?? sentSoFar(this.deps.store.state, this.connection.id).total;
		this.sending = { sent: clamp(total - toSend + done, 0, total), total };
		this.events.emit("status", this.status());
	}

	/**
	 * Whether a change touched a task that has an event, or had one until then. A reload or replacement may have. What the
	 * sync of another calendar wrote is an edit like any other, unless this one waits for its turn and sends it then.
	 */
	protected matters({ label, changes }: AppEvents["changed"]): boolean {
		if (this.busy && OWN_LABELS.has(label)) return false;
		if (changes === undefined) return true;
		return changes.some(({ c, before, after }) => c === "tasks" && [before, after].some((task) => task !== undefined && syncsToCalendar(task as Task)));
	}

	protected failureText({ kind }: CalendarSyncFailure): string {
		return `${this.label}: ${problemOf(kind, this.connection.name).reason}.`;
	}

	/** Without the failures of single events, which end no sync and are told by `tell`, and without the user's own stop. */
	private withProblems(result: CalendarSyncResult): CalendarSyncResult {
		return { ...result, failures: result.failures.filter(({ kind, taskId }) => taskId === null && !(this.wasHalted && kind === "stopped")) };
	}

	protected override recordStatus(result: CalendarSyncResult, now: number): void {
		const whole = this.withProblems(result);
		this.waiting = result.waiting;
		this.problem = whole.failures[0] ?? null;
		if (this.wasHalted) this.events.emit("status", this.status());
		else super.recordStatus(whole, now);
	}

	protected override report(result: CalendarSyncResult, manual: boolean): void {
		const whole = this.withProblems(result);
		const isDone = whole.failures.length === 0 && !this.wasHalted;
		const isFirstDone = isDone && this.isFirst;
		if (isFirstDone) this.isFirst = false;
		const firstSent = isFirstDone ? sentSoFar(this.deps.store.state, this.connection.id).sent : null;
		const isTold = this.deps.tell(result, { ...this.syncStart, firstSent });
		// After a stop by the user, and when something was said already, "synced" says nothing more.
		super.report(whole, manual && !this.wasHalted && !(isDone && isTold));
	}
}
