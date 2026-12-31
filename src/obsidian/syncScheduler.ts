import type { SettingNumberControl } from "obsidian";
import type { EventBus } from "../app/events";
import { DEFAULT_SETTINGS, SYNC_MINUTES_RANGE } from "../app/settings";
import type { AppEvents, AppStore } from "../app/store";

// When a sync with another service runs on this device: once when the database opens, every `pullMinutes`, 5 s after the
// last edit that matters to it, and "Sync now". Nothing runs while it is not set up here or the database is read-only.
// A failure is reported and never retried in a loop: the next attempt is the next pull or the next edit, and no
// background sync starts before the Retry-After of a failure. One sync at a time: a trigger while one runs runs once
// after it. Timers are the host's (the main window's); `dispose` stops them, and no sync starts after it.

/** A push waits this long after the last edit. */
export const PUSH_DELAY_MS = 5_000;

interface SchedulerTimers {
	set(fn: () => void, ms: number): number;
	clear(handle: number): void;
}

/** What the scheduler reads of the result of a sync. */
interface SyncOutcome {
	failures: readonly { retryAfterSec: number | null }[];
}

type FailureOf<R extends SyncOutcome> = R["failures"][number];

export interface SyncSchedulerDeps<R extends SyncOutcome> {
	store: AppStore;
	/** The minutes between two pulls. Read at every scheduling. */
	pullMinutes(): number;
	timers: SchedulerTimers;
	/** Milliseconds since the epoch. */
	now(): number;
	notify(message: string): void;
	/**
	 * A failure notice with the failure behind it, so the host can add an action (Open settings after a refused
	 * token).
	 */
	notifyFailure(failure: FailureOf<R>, text: string): void;
	error(err: unknown): void;
}

/** What the settings and the list header show about this device's sync. */
export interface SyncStatus {
	/** Milliseconds since the epoch of the last sync that ended without a failure; null before the first one. */
	lastSyncAt: number | null;
	/** The first failure of the latest sync, as its notice reads; null when it had none. */
	error: string | null;
}

export abstract class SyncScheduler<R extends SyncOutcome> {
	/** `status`: a sync ended, or what the screens show of it may have changed. */
	abstract readonly events: Pick<EventBus<{ status: SyncStatus }>, "emit" | "clear">;
	private pullTimer: number | null = null;
	private pushTimer: number | null = null;
	/** When the next pull interval counts from: the start, the end of the last sync, or the last inactive check. */
	private anchor = 0;
	/** No background sync before this time (Retry-After). */
	private notBefore = 0;
	private flight: Promise<R | null> | null = null;
	/** Triggers that came during the running sync: one more run after it; "Sync now" waits for that run's result. */
	private queued: { manual: boolean; waiters: ((result: R | null) => void)[] } | null = null;
	/** The failure notice last shown by a background sync, so a repeat of it is not shown again. */
	private lastFailure: string | null = null;
	private lastSyncAt: number | null = null;
	private lastError: string | null = null;
	private unsubscribe: (() => void) | null = null;
	private started = false;
	protected disposed = false;

	constructor(protected readonly deps: SyncSchedulerDeps<R>) {}

	/** One sync of everything. */
	protected abstract runSync(): Promise<R>;
	/** Whether this device is set up to sync; the scheduler itself checks that the database is writable. */
	protected abstract isSetUp(): boolean;
	/** Whether a change of the data is one to push. The sync's own writes are not. */
	protected abstract matters(e: AppEvents["changed"]): boolean;
	/** The notice of "Sync now" when nothing failed. */
	protected abstract readonly syncedText: string;
	protected abstract failureText(failure: FailureOf<R>): string;
	/** The settings line for an error the sync threw past its own handling; null for the error's own message. */
	protected thrownText(_err: unknown): string | null {
		return null;
	}

	/** It is set up on this device and the database is writable. */
	isActive(): boolean {
		return !this.disposed && this.deps.store.readOnlyState === null && this.isSetUp();
	}

	/** When this device last synced without a failure, and what the latest sync failed with. */
	status(): SyncStatus {
		return { lastSyncAt: this.lastSyncAt, error: this.lastError };
	}

	protected recordStatus(result: R, now: number): void {
		const failure = result.failures[0];
		if (failure === undefined) this.lastSyncAt = now;
		this.lastError = failure === undefined ? null : this.failureText(failure);
		this.events.emit("status", this.status());
	}

	/** Once the database is open: listens for edits and runs the pull "when Obsidian opens". */
	start(): void {
		if (this.started || this.disposed) return;
		this.started = true;
		this.anchor = this.deps.now();
		this.unsubscribe = this.deps.store.bus.on("changed", (e) => {
			if (this.matters(e)) this.edited();
		});
		if (this.isActive()) void this.begin(false);
		else this.schedulePull();
	}

	/** A setting, the device switch or the sign-in changed: timers follow at once. */
	refresh(): void {
		if (!this.started || this.disposed) return;
		// Inactive: no push; the pull timer still checks again at the next interval, so a sign-in set meanwhile is seen.
		if (!this.isActive()) this.clearPush();
		this.schedulePull();
		// What the screens show (sync on for this device, a sign-in set) may have changed with it.
		this.events.emit("status", this.status());
	}

	/**
	 * "Sync now": a full pull and push, whatever Retry-After asked. During a sync it waits for a run that starts after
	 * it. Its result is always reported.
	 */
	syncNow(): Promise<R | null> {
		if (this.disposed || !this.isActive()) return Promise.resolve(null);
		return this.trigger(true);
	}

	/** Whether a sync runs. */
	get busy(): boolean {
		return this.flight !== null;
	}

	/** Resolves once the sync that runs has ended and its result was told; at once when none runs. */
	async idle(): Promise<void> {
		await this.flight;
	}

	/** Stops every timer; no sync starts after this. One already running finishes (the session waits for it). */
	dispose(): void {
		this.disposed = true;
		this.clearPull();
		this.clearPush();
		this.unsubscribe?.();
		this.unsubscribe = null;
		const queued = this.queued;
		this.queued = null;
		for (const w of queued?.waiters ?? []) w(null);
		this.events.clear();
	}

	// -- triggers ------------------------------------------------------------------------------------------------

	/** Something the sync sends was edited: a push 5 s after the last edit. */
	protected edited(): void {
		if (this.disposed || !this.started || !this.isActive()) return;
		this.armPush(this.deps.now() + PUSH_DELAY_MS);
	}

	/** A background sync at `at`, or at Retry-After when that is later. Replaces a push already armed. */
	private armPush(at: number): void {
		this.clearPush();
		const now = this.deps.now();
		const due = Math.max(at, this.notBefore);
		this.pushTimer = this.deps.timers.set(() => {
			this.pushTimer = null;
			this.background();
		}, Math.max(0, due - now));
	}

	/** A background sync now, unless inactive; before Retry-After it waits for it. */
	private background(): void {
		if (this.disposed || !this.isActive()) return;
		if (this.deps.now() < this.notBefore) {
			this.armPush(this.notBefore);
			return;
		}
		void this.trigger(false);
	}

	private schedulePull(): void {
		this.clearPull();
		if (this.disposed || !this.started) return;
		const now = this.deps.now();
		const due = Math.max(this.anchor + this.deps.pullMinutes() * 60_000, this.notBefore);
		this.pullTimer = this.deps.timers.set(() => {
			this.pullTimer = null;
			if (this.isActive()) {
				this.background();
				return;
			}
			this.anchor = this.deps.now();
			this.schedulePull();
		}, Math.max(0, due - now));
	}

	private trigger(manual: boolean): Promise<R | null> {
		if (this.flight === null) return this.begin(manual);
		const queued = (this.queued ??= { manual: false, waiters: [] });
		if (!manual) return this.flight;
		queued.manual = true;
		return new Promise((resolve) => queued.waiters.push(resolve));
	}

	private begin(manual: boolean): Promise<R | null> {
		const flight = this.runOnce(manual).finally(() => {
			this.flight = null;
			this.afterFlight();
		});
		this.flight = flight;
		return flight;
	}

	/** The one run queued during a sync: "Sync now" at once; a background one waits for Retry-After. */
	private afterFlight(): void {
		const queued = this.queued;
		this.queued = null;
		if (queued === null) return;
		if (this.disposed || !this.isActive()) {
			for (const w of queued.waiters) w(null);
			return;
		}
		if (!queued.manual) {
			this.background();
			return;
		}
		const run = this.begin(true);
		for (const w of queued.waiters) void run.then(w);
	}

	private async runOnce(manual: boolean): Promise<R | null> {
		// A sync pulls and pushes everything: a pending push or pull is part of it. An edit during it arms a new push.
		this.clearPush();
		this.clearPull();
		let result: R | null = null;
		try {
			result = await this.runSync();
		} catch (err) {
			if (!this.disposed) {
				this.deps.error(err);
				this.lastError = this.thrownText(err) ?? (err instanceof Error ? err.message : String(err));
				this.events.emit("status", this.status());
			}
		}
		if (this.disposed) return result;
		const now = this.deps.now();
		this.anchor = now;
		if (result !== null) {
			this.recordStatus(result, now);
			for (const f of result.failures) {
				if (f.retryAfterSec !== null) this.notBefore = Math.max(this.notBefore, now + f.retryAfterSec * 1000);
			}
			this.report(result, manual);
		}
		this.schedulePull();
		return result;
	}

	/** Shows each distinct failure notice once; the same ones after the next background sync are not shown again. */
	protected report({ failures }: R, manual: boolean): void {
		if (failures.length === 0) {
			this.lastFailure = null;
			if (manual) this.deps.notify(this.syncedText);
			return;
		}
		const unique = new Map<string, FailureOf<R>>();
		for (const f of failures) {
			const text = this.failureText(f);
			if (!unique.has(text)) unique.set(text, f);
		}
		const key = [...unique.keys()].join("\n");
		if (!manual && key === this.lastFailure) return;
		this.lastFailure = key;
		for (const [text, f] of unique) this.deps.notifyFailure(f, text);
	}

	private clearPull(): void {
		if (this.pullTimer !== null) this.deps.timers.clear(this.pullTimer);
		this.pullTimer = null;
	}

	private clearPush(): void {
		if (this.pushTimer !== null) this.deps.timers.clear(this.pushTimer);
		this.pushTimer = null;
	}
}

/** The settings field for the minutes between two pulls. */
export function syncMinutesControl(key: "tickTickPullMinutes" | "calendarSyncMinutes", disabled: () => boolean): SettingNumberControl {
	const { min, max } = SYNC_MINUTES_RANGE;
	return {
		type: "number",
		key,
		min,
		max,
		step: 1,
		defaultValue: DEFAULT_SETTINGS[key],
		disabled,
		validate: (v) => (Number.isInteger(v) && v >= min && v <= max ? undefined : `Use a whole number from ${min} to ${max}.`),
	};
}
