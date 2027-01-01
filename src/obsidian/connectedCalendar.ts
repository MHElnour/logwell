import type { App } from "obsidian";
import type { CheckpointApp } from "../app/App";
import { type CalendarConnection, calendarLabel } from "../app/calendarConnection";
import { countLinked, removeCalendarLinks, sentSoFar } from "../app/calendarSetup";
import { CalendarSync } from "../app/CalendarSync";
import type { CommandQueue } from "../app/events";
import type { CheckpointSettings } from "../app/settings";
import { accentClass } from "../ui/accent";
import { CalDavHttp } from "./caldavHttp";
import { confirmDisconnect, pickPassword, reviewGone } from "./calendarDialogs";
import type { CalendarLoginForm } from "./calendarFlow";
import { CalendarNotices, type CalendarProblem, problemOf } from "./calendarNotices";
import { type CalendarSwitch, LocalStorageCalendarDevice, LocalStorageCalendarWaiting } from "./calendarPorts";
import { type CalendarProgress, CalendarScheduler } from "./calendarScheduler";
import { StoredSecret } from "./gateways";
import { actionNotice, plainNotice, showError } from "./notices";
import type { SyncSchedulerDeps, SyncStatus } from "./syncScheduler";

// One connected calendar of the open database: its scheduler, and what the settings, the command and the notices ask of it.

export interface CalendarHostDeps {
	app: App;
	core: CheckpointApp;
	settings: () => CheckpointSettings;
	/** Saves these settings together, or none. */
	saveSettings: (patch: Partial<CheckpointSettings>) => Promise<void>;
	openSettings: () => void;
	/** An Undo notice for the write under `label` after `mark`. */
	notifyUndo: (message: string, label: string, mark: number) => void;
	timers: SyncSchedulerDeps<never>["timers"];
}

export interface ConnectedCalendarDeps extends CalendarHostDeps {
	device: LocalStorageCalendarDevice;
	/** One sync at a time, whichever calendar it is for. */
	queue: CommandQueue;
	/** What `overview` gives may have changed. */
	changed: () => void;
	/** Connects a new calendar in place of the one that is gone. */
	connectAgain: (form: CalendarLoginForm, gone: ConnectedCalendar) => Promise<void>;
	/** Saves these connections, without that of the calendar `gone`, and forgets it. */
	change: (calendars: readonly CalendarConnection[], gone: ConnectedCalendar) => Promise<void>;
}

/** What the settings show of the sync here. */
export interface CalendarOverview {
	state: CalendarSwitch;
	/** The tasks that have an event. */
	tasks: number;
	/** The first sync while it sends. */
	sending: CalendarProgress | null;
	/** How far a paused first sync came. */
	stoppedAt: CalendarProgress | null;
	status: SyncStatus;
	problem: CalendarProblem | null;
	/** The tasks whose events are gone and that wait for a choice. */
	waiting: number;
}

export class ConnectedCalendar {
	readonly scheduler: CalendarScheduler;
	private readonly waiting: LocalStorageCalendarWaiting;

	constructor(
		readonly connection: CalendarConnection,
		private readonly deps: ConnectedCalendarDeps,
	) {
		const { app, core, settings, timers } = deps;
		const { store } = core;
		const secret = new StoredSecret(app, () => this.secretId());
		const login = () => {
			const password = secret.get();
			return password === null ? null : { userName: connection.userName, password };
		};
		this.waiting = new LocalStorageCalendarWaiting(app, connection.id, settings().calendars[0]!.id);
		const notices = new CalendarNotices({
			app: core,
			calendar: calendarLabel(connection.service),
			notify: plainNotice,
			offer: (message, action) => void actionNotice(message, [action]),
			notifyUndo: deps.notifyUndo,
			review: () => this.review(),
		});
		this.scheduler = new CalendarScheduler({
			store,
			connection,
			device: deps.device,
			queue: deps.queue,
			engine: () => new CalendarSync({ store, tasks: core.tasks, settings: core.settings, api: new CalDavHttp(login), connection, waiting: this.waiting }),
			tell: (result, start) => notices.tell(result, start),
			pullMinutes: () => settings().calendarSyncMinutes,
			timers,
			now: () => core.clock.now().getTime(),
			notify: plainNotice,
			notifyFailure: ({ kind }, text) => {
				if (problemOf(kind, connection.name).fix === undefined) plainNotice(text);
				else actionNotice(text, [{ label: "Open settings", run: () => deps.openSettings() }]);
			},
			error: showError,
		});
		this.scheduler.events.on("status", deps.changed);
		this.scheduler.start();
	}

	/** As the settings name it now. */
	private secretId(): string {
		return this.deps.settings().calendars.find(({ id }) => id === this.connection.id)?.secretId ?? "";
	}

	/** What the settings show. */
	overview(): CalendarOverview {
		const { scheduler, connection } = this;
		const { problem } = scheduler;
		const { state } = this.deps.core.store;
		const position = this.deps.device.get(connection.id);
		return {
			state: position,
			tasks: countLinked(state, connection.id),
			sending: scheduler.sending,
			stoppedAt: position === "paused" ? sentSoFar(state, connection.id) : null,
			status: scheduler.status(),
			problem: problem === null ? null : problemOf(problem.kind, connection.name),
			waiting: scheduler.waiting.length,
		};
	}

	/** Forgets what this device and the database keep of it. The tasks and the events stay. */
	async forget(): Promise<void> {
		const { device, core } = this.deps;
		const { store } = core;
		device.set(this.connection.id, "off");
		const dbId = store.storableDbId();
		if (dbId !== null) this.waiting.save(dbId, null);
		await removeCalendarLinks(store, this.connection.id);
	}

	// -- what the user does ----------------------------------------------------------------------------------------

	async syncNow(): Promise<void> {
		await this.scheduler.syncNow();
	}

	/** The switch for this device. */
	async setOn(on: boolean): Promise<void> {
		if (on) {
			await this.scheduler.turnOn(countLinked(this.deps.core.store.state, this.connection.id) === 0);
			return;
		}
		this.scheduler.halt("off");
		plainNotice(`${calendarLabel(this.connection.service)}: sync is off for this device. The calendar and your tasks stay as they are.`);
	}

	stopFirstSync(): void {
		this.scheduler.halt("paused");
	}

	async continueFirstSync(): Promise<void> {
		await this.scheduler.turnOn(true);
	}

	/** Connects again as before, with a new calendar in place of the one that is gone. */
	async connectAgain(): Promise<void> {
		const { service, server, userName } = this.connection;
		await this.deps.connectAgain({ service, address: server, userName, secretId: this.secretId() }, this);
	}

	/** Asks, then forgets the calendar. No request is made: the calendar and the tasks stay. */
	async disconnect(): Promise<void> {
		const { app, settings, change } = this.deps;
		const { id } = this.connection;
		if (!(await confirmDisconnect(app, this.connection, accentClass(settings())))) return;
		const { calendars } = settings();
		// Meanwhile the settings of another device can have come, without it.
		if (!calendars.some((connection) => connection.id === id)) return;
		try {
			await change(calendars.filter((connection) => connection.id !== id), this);
			plainNotice("Calendar disconnected.");
		} catch (err) {
			showError(err);
		}
	}

	/** Asks what to do for the events that are gone, and gives the answer to the next sync. */
	async review(): Promise<void> {
		const taskIds = this.scheduler.waiting;
		if (taskIds.length === 0) return;
		const { tasks } = this.deps.core.store.state;
		const titles = taskIds.flatMap((taskId) => tasks.get(taskId)?.title ?? []);
		const kind = await reviewGone(this.deps.app, this.connection.service, titles, accentClass(this.deps.settings()));
		if (kind !== null) await this.scheduler.choose({ kind, taskIds });
	}

	async changePassword(): Promise<void> {
		const { settings, app, saveSettings } = this.deps;
		const secretId = await pickPassword(app, this.secretId(), this.connection.service, accentClass(settings()));
		if (secretId === null) return;
		try {
			await saveSettings({ calendars: settings().calendars.map((connection) => (connection.id === this.connection.id ? { ...connection, secretId } : connection)) });
			await this.syncNow();
		} catch (err) {
			showError(err);
		}
	}
}
