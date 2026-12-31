import { type App, Platform } from "obsidian";
import type { CheckpointApp } from "../app/App";
import type { CalendarConnection } from "../app/calendarConnection";
import { countFirstSync, countLinked, removeCalendarLinks, sentSoFar } from "../app/calendarSetup";
import { CalendarSync } from "../app/CalendarSync";
import { EventBus } from "../app/events";
import type { CheckpointSettings } from "../app/settings";
import { DomainError, refuseReadOnly } from "../domain/errors";
import { randomId } from "../domain/ports";
import { accentClass } from "../ui/accent";
import { CalDavHttp } from "./caldavHttp";
import { confirmConnect, confirmDisconnect, confirmUnencrypted, pickCalendar, pickPassword, reviewGone } from "./calendarDialogs";
import { type CalendarLoginForm, connectFlow } from "./calendarFlow";
import { CalendarNotices, type CalendarProblem, problemOf } from "./calendarNotices";
import { type CalendarSwitch, LocalStorageCalendarDevice, LocalStorageCalendarWaiting } from "./calendarPorts";
import { type CalendarProgress, CalendarScheduler } from "./calendarScheduler";
import { StoredSecret } from "./gateways";
import { actionNotice, plainNotice, showError } from "./notices";
import type { SyncSchedulerDeps, SyncStatus } from "./syncScheduler";

// The calendar of one open database: the scheduler of the connected calendar, and what the settings, the command and the
// notices ask of it. While no calendar is connected, and on phones and tablets, there is no scheduler, so nothing runs.

export const SWITCHED_OFF_TEXT = "Calendar sync is off for this device. The calendar and your tasks stay as they are.";
const CONNECTION_LOST_TEXT = "Calendar sync stopped: the calendar is no longer connected. Connect it again in the settings.";

interface CalendarHostDeps {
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

export class CalendarHost {
	/** What `overview` gives may have changed. */
	readonly events = new EventBus<{ changed: undefined }>();
	private readonly secret: StoredSecret;
	private readonly device: LocalStorageCalendarDevice;
	private readonly waiting: LocalStorageCalendarWaiting;
	private readonly notices: CalendarNotices;
	private scheduler: CalendarScheduler | null = null;
	private isStarted = false;
	private isClosed = false;
	/** One connect at a time, also when the settings were closed and opened again. */
	private isConnecting = false;

	constructor(private readonly deps: CalendarHostDeps) {
		const { app, core, settings } = deps;
		this.secret = new StoredSecret(app, () => settings().calendarSecretId);
		this.device = new LocalStorageCalendarDevice(app, () => (this.isStarted ? core.store.storableDbId() : null), () => this.connection?.id ?? null);
		this.waiting = new LocalStorageCalendarWaiting(app);
		this.notices = new CalendarNotices({
			app: core,
			notify: plainNotice,
			offer: (message, action) => void actionNotice(message, [action]),
			notifyUndo: deps.notifyUndo,
			review: () => this.review(),
		});
	}

	/** The connected calendar; none on phones and tablets, which never sync. */
	get connection(): CalendarConnection | null {
		return Platform.isDesktop ? this.deps.settings().calendarConnection : null;
	}

	/** The sync is on here and can run. */
	isActive(): boolean {
		return this.scheduler?.isActive() ?? false;
	}

	/** Whether a sync runs. */
	get busy(): boolean {
		return this.scheduler?.busy ?? false;
	}

	/** Resolves once the sync that runs has ended. */
	async idle(): Promise<void> {
		await this.scheduler?.idle();
	}

	/** Once the plugin keeps this session as the open one. */
	start(): void {
		if (this.isClosed) return;
		this.isStarted = true;
		this.follow();
	}

	/** The session is closing: no sync starts any more, and one that runs sends nothing more. */
	stop(): void {
		this.isClosed = true;
		this.scheduler?.dispose();
		this.events.clear();
	}

	/** The settings changed, here or on another device: the scheduler is that of the connection they name now. */
	follow(): void {
		if (!this.isStarted || this.isClosed) return;
		const { connection } = this;
		if (this.scheduler !== null && this.scheduler.connection.id !== connection?.id) this.dropScheduler();
		if (this.scheduler !== null) this.scheduler.refresh();
		else if (connection !== null) this.scheduler = this.newScheduler(connection);
		// "Disconnect" turns the switch off. Here the settings came without a connection from another device.
		else if (this.deps.settings().calendarConnection === null && this.device.isKept()) {
			this.device.set("off");
			this.offerSettings(CONNECTION_LOST_TEXT);
		}
		this.events.emit("changed", undefined);
	}

	private offerSettings(message: string): void {
		actionNotice(message, [{ label: "Open settings", run: () => this.deps.openSettings() }]);
	}

	private dropScheduler(): void {
		this.scheduler?.dispose();
		this.scheduler = null;
	}

	/** Runs `change` while nothing syncs, then follows the settings again. A stopped engine writes no link for an answer that comes later. */
	private async changing(change: () => Promise<void>): Promise<void> {
		this.dropScheduler();
		try {
			await change();
		} finally {
			this.follow();
		}
	}

	private newScheduler(connection: CalendarConnection): CalendarScheduler {
		const { core, settings, timers } = this.deps;
		const login = () => {
			const password = this.secret.get();
			return password === null ? null : { userName: connection.userName, password };
		};
		const scheduler = new CalendarScheduler({
			store: core.store,
			connection,
			device: this.device,
			engine: () => new CalendarSync({ store: core.store, tasks: core.tasks, settings: core.settings, api: new CalDavHttp(login), connection, waiting: this.waiting }),
			tell: (result, start) => this.notices.tell(result, start),
			pullMinutes: () => settings().calendarSyncMinutes,
			timers,
			now: () => core.clock.now().getTime(),
			notify: plainNotice,
			notifyFailure: ({ kind }, text) => {
				if (problemOf(kind, connection.name).fix === undefined) plainNotice(text);
				else this.offerSettings(text);
			},
			error: showError,
		});
		scheduler.events.on("status", () => this.events.emit("changed", undefined));
		scheduler.start();
		return scheduler;
	}

	/** What the settings show; null while no calendar is connected or no database can sync. */
	overview(): CalendarOverview | null {
		const { scheduler } = this;
		if (scheduler === null) return null;
		const { problem, connection } = scheduler;
		const { state } = this.deps.core.store;
		const position = this.device.get();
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

	// -- what the user does ----------------------------------------------------------------------------------------

	async syncNow(): Promise<void> {
		await this.scheduler?.syncNow();
	}

	/** The switch for this device. */
	async setOn(on: boolean): Promise<void> {
		const { scheduler } = this;
		if (scheduler === null) return;
		if (on) {
			await scheduler.turnOn(countLinked(this.deps.core.store.state, scheduler.connection.id) === 0);
			return;
		}
		scheduler.halt("off");
		plainNotice(SWITCHED_OFF_TEXT);
	}

	stopFirstSync(): void {
		this.scheduler?.halt("paused");
	}

	async continueFirstSync(): Promise<void> {
		await this.scheduler?.turnOn(true);
	}

	/** Connects the calendar the form names. A failure and a cancel leave everything as it was. */
	async connect(form: CalendarLoginForm): Promise<void> {
		if (this.isConnecting || this.isClosed) return;
		this.isConnecting = true;
		const { app, core } = this.deps;
		const accent = this.accent();
		const userName = form.userName.trim();
		const password = new StoredSecret(app, () => form.secretId).get();
		try {
			const connection = await connectFlow(
				{
					api: new CalDavHttp(() => (password === null ? null : { userName, password })),
					counts: () => countFirstSync(core.store.state.tasks.values()),
					confirmUnencrypted: () => confirmUnencrypted(app, accent),
					preview: (counts) => confirmConnect(app, counts, accent),
					pick: (calendars) => pickCalendar(app, calendars, accent),
					assertWritable: () => this.assertWritable(),
					ids: randomId,
					notify: plainNotice,
				},
				{ ...form, userName },
			);
			if (connection === null) return;
			await this.changing(() => this.deps.saveSettings({ calendarConnection: connection, calendarSecretId: form.secretId }));
			// Nobody waits for the first sync.
			void this.scheduler?.turnOn(true);
		} catch (err) {
			showError(err);
		} finally {
			this.isConnecting = false;
		}
	}

	/** Connects again as before, with a new calendar in place of the one that is gone. */
	async connectAgain(): Promise<void> {
		const { connection } = this;
		if (connection === null) return;
		const { service, server, userName } = connection;
		await this.connect({ service, address: server, userName, secretId: this.deps.settings().calendarSecretId });
	}

	/** Asks, then forgets the calendar. No request is made: the calendar and the tasks stay. */
	async disconnect(): Promise<void> {
		const { connection } = this;
		if (connection === null || !(await confirmDisconnect(this.deps.app, connection.name, this.accent()))) return;
		// Meanwhile another one can have come with the settings of another device.
		if (this.connection?.id !== connection.id) return;
		const { store } = this.deps.core;
		try {
			this.assertWritable();
			await this.changing(async () => {
				await this.deps.saveSettings({ calendarConnection: null, calendarSecretId: "" });
				plainNotice("Calendar disconnected.");
				this.device.set("off");
				const dbId = store.storableDbId();
				if (dbId !== null) this.waiting.save(dbId, null);
				// A link that stays does no harm: the next calendar's first sync removes it.
				await removeCalendarLinks(store, (link) => link.calendar === connection.id);
			});
		} catch (err) {
			showError(err);
		}
	}

	/** Asks what to do for the events that are gone, and gives the answer to the next sync. */
	async review(): Promise<void> {
		const { scheduler } = this;
		const taskIds = scheduler?.waiting ?? [];
		if (scheduler === null || taskIds.length === 0) return;
		const { tasks } = this.deps.core.store.state;
		const titles = taskIds.flatMap((taskId) => tasks.get(taskId)?.title ?? []);
		const kind = await reviewGone(this.deps.app, titles, this.accent());
		if (kind !== null) await scheduler.choose({ kind, taskIds });
	}

	async changePassword(): Promise<void> {
		const { connection } = this;
		if (connection === null) return;
		const { settings, app, saveSettings } = this.deps;
		const secretId = await pickPassword(app, settings().calendarSecretId, connection.service, this.accent());
		if (secretId === null) return;
		try {
			await saveSettings({ calendarSecretId: secretId });
			await this.syncNow();
		} catch (err) {
			showError(err);
		}
	}

	private assertWritable(): void {
		if (this.isClosed) throw new DomainError("ReadOnly", "The active database changed. Nothing was connected.");
		if (this.deps.core.store.readOnlyState !== null) refuseReadOnly();
	}

	private accent(): string {
		return accentClass(this.deps.settings());
	}
}
