import { Platform } from "obsidian";
import { countFirstSync } from "../app/calendarSetup";
import { CommandQueue, EventBus } from "../app/events";
import type { CheckpointSettings } from "../app/settings";
import { DomainError, refuseReadOnly } from "../domain/errors";
import { randomId } from "../domain/ports";
import { accentClass } from "../ui/accent";
import { CalDavHttp } from "./caldavHttp";
import { confirmConnect, confirmUnencrypted, pickCalendar } from "./calendarDialogs";
import { type CalendarLoginForm, connectFlow } from "./calendarFlow";
import { LocalStorageCalendarDevice } from "./calendarPorts";
import { type CalendarHostDeps, ConnectedCalendar, type ConnectedCalendarDeps } from "./connectedCalendar";
import { StoredSecret } from "./gateways";
import { actionNotice, plainNotice, showError } from "./notices";

// The calendar of one open database: which one is connected, connecting one and letting go of it. While no calendar is
// connected, and on phones and tablets, there is none, so nothing runs.

const CONNECTION_LOST_TEXT = "Calendar sync stopped: the calendar is no longer connected. Connect it again in the settings.";

export class CalendarHost {
	/** What a calendar shows, or which are connected, may have changed. */
	readonly events = new EventBus<{ changed: undefined }>();
	/** The connected calendar, as a list of one; empty while none is, and on phones and tablets, which never sync. */
	calendars: readonly ConnectedCalendar[] = [];
	private isStarted = false;
	private isClosed = false;
	/** One connect at a time, also when the settings were closed and opened again. */
	private isConnecting = false;
	private readonly ofCalendar: ConnectedCalendarDeps;

	constructor(private readonly deps: CalendarHostDeps) {
		this.ofCalendar = {
			...deps,
			queue: new CommandQueue(),
			changed: () => this.events.emit("changed", undefined),
			connect: (form) => this.connect(form),
			change: (settings, gone) => this.change(settings, gone),
		};
	}

	/** The sync is on here and can run. */
	isActive(): boolean {
		return this.calendars.some(({ scheduler }) => scheduler.isActive());
	}

	/** Whether a sync runs. */
	get busy(): boolean {
		return this.calendars.some(({ scheduler }) => scheduler.busy);
	}

	/** Resolves once the sync that runs has ended. */
	async idle(): Promise<void> {
		await Promise.all(this.calendars.map(({ scheduler }) => scheduler.idle()));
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
		for (const { scheduler } of this.calendars) scheduler.dispose();
		this.events.clear();
	}

	/** The settings changed, here or on another device: the calendars are those they name now. */
	follow(): void {
		if (!this.isStarted || this.isClosed) return;
		const { app, core, settings, openSettings } = this.deps;
		const { calendarConnection } = settings();
		const connections = calendarConnection === null || !Platform.isDesktop ? [] : [calendarConnection];
		for (const { connection, scheduler } of this.calendars) if (!connections.some(({ id }) => id === connection.id)) scheduler.dispose();
		this.calendars = connections.map((connection) => {
			const calendar = this.calendars.find((c) => c.connection.id === connection.id);
			calendar?.scheduler.refresh();
			return calendar ?? new ConnectedCalendar(connection, this.ofCalendar);
		});
		// "Disconnect" turns the switch off. Here the settings came without a connection from another device.
		const device = new LocalStorageCalendarDevice(app, () => core.store.storableDbId(), () => null);
		if (calendarConnection === null && device.isKept()) {
			device.set("off");
			actionNotice(CONNECTION_LOST_TEXT, [{ label: "Open settings", run: () => openSettings() }]);
		}
		this.events.emit("changed", undefined);
	}

	/**
	 * Saves the settings while `gone`, which they do not name any more, syncs nothing, and forgets it. A stopped engine
	 * writes no link for an answer that comes later.
	 */
	private async change(settings: Pick<CheckpointSettings, "calendarConnection" | "calendarSecretId">, gone?: ConnectedCalendar): Promise<void> {
		this.assertWritable();
		gone?.scheduler.dispose();
		this.calendars = this.calendars.filter((calendar) => calendar !== gone);
		try {
			await this.deps.saveSettings(settings);
			// What stays harms nothing, and the change is saved.
			await gone?.forget().catch(showError);
		} finally {
			this.follow();
		}
	}

	/** Syncs with every calendar that is on here. */
	async syncNow(): Promise<void> {
		await Promise.all(this.calendars.map((calendar) => calendar.syncNow()));
	}

	/** Connects the calendar the form names. A failure and a cancel leave everything as it was. */
	async connect(form: CalendarLoginForm): Promise<void> {
		if (this.isConnecting || this.isClosed) return;
		this.isConnecting = true;
		const { app, core } = this.deps;
		const accent = accentClass(this.deps.settings());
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
			await this.change({ calendarConnection: connection, calendarSecretId: form.secretId }, this.calendars[0]);
			// Nobody waits for the first sync.
			void this.calendars[0]?.continueFirstSync();
		} catch (err) {
			showError(err);
		} finally {
			this.isConnecting = false;
		}
	}

	private assertWritable(): void {
		if (this.isClosed) throw new DomainError("ReadOnly", "The active database changed. Nothing was connected.");
		if (this.deps.core.store.readOnlyState !== null) refuseReadOnly();
	}
}
