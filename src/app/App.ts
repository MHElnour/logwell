import type { Clock, IdGenerator } from "../domain/ports";
import type { QueryContext } from "../domain/queries";
import { todayIn } from "../domain/time";
import { CategoryService, TagService } from "./CategoryService";
import { DataService } from "./DataService";
import { FocusService } from "./FocusService";
import { HabitService } from "./HabitService";
import {
	type ActiveTimerPort,
	type FocusSettingsPort,
	MemoryActiveTimer,
	MemoryReminderState,
	MemoryTickTickDevice,
	MemoryTickTickSecret,
	type NotePort,
	type ReminderStatePort,
	type RenameQueuePort,
	type SettingsPort,
	type TickTickDevicePort,
	type TickTickSecretPort,
} from "./ports";
import { RecurrenceService } from "./RecurrenceService";
import { AppStore, type StateHost } from "./store";
import { SectionService } from "./SectionService";
import { NoteRenameTracker } from "./noteRenames";
import { TaskService } from "./TaskService";

/** The app-layer composition root: one store and its services. */
export class CheckpointApp {
	readonly store: AppStore;
	readonly tasks: TaskService;
	/** Note renames followed into the note paths of tasks, saved on this device while they wait. */
	readonly noteRenames: NoteRenameTracker;
	/** Repeating tasks. */
	readonly recurrence: RecurrenceService;
	readonly categories: CategoryService;
	readonly sections: SectionService;
	readonly tags: TagService;
	readonly data: DataService;
	readonly focus: FocusService;
	readonly habits: HabitService;
	/** Where the habit reminder host keeps its device-local state. */
	readonly reminders: ReminderStatePort;
	/** The TickTick token. The session's sync reads it per request. */
	readonly tickTickSecret: TickTickSecretPort;
	/** "Sync with TickTick on this device". The session's sync scheduler reads it. */
	readonly tickTickDevice: TickTickDevicePort;

	constructor(
		host: StateHost,
		readonly clock: Clock,
		ids: IdGenerator,
		readonly settings: SettingsPort,
		readonly notes: NotePort,
		/** Where queued note renames are kept between sessions (default: memory only). */
		renames?: RenameQueuePort,
		/** Where the running focus timer is kept (default: memory only). */
		timers?: ActiveTimerPort,
		focusSettings?: FocusSettingsPort,
		/** Where the habit reminder state is kept (default: memory only). */
		reminders?: ReminderStatePort,
		/** Where the TickTick token is kept (default: memory only). */
		tickTickSecret?: TickTickSecretPort,
		/** Where this device's TickTick sync switch is kept (default: memory only). */
		tickTickDevice?: TickTickDevicePort,
	) {
		this.store = new AppStore(host, clock);
		this.recurrence = new RecurrenceService(this.store, settings, ids, clock);
		this.tasks = new TaskService(this.store, ids, settings, notes, this.recurrence);
		this.noteRenames = new NoteRenameTracker(this.store, renames);
		this.categories = new CategoryService(this.store, ids, this.tasks.lists);
		this.sections = new SectionService(this.store, ids);
		this.tags = new TagService(this.store);
		this.data = new DataService(this.store, settings);
		this.habits = new HabitService(this.store, clock, ids, settings);
		this.reminders = reminders ?? new MemoryReminderState();
		this.tickTickSecret = tickTickSecret ?? new MemoryTickTickSecret();
		this.tickTickDevice = tickTickDevice ?? new MemoryTickTickDevice();
		this.focus = new FocusService(
			this.store,
			clock,
			ids,
			timers ?? new MemoryActiveTimer(),
			focusSettings ?? { deviceId: () => host.data.meta.writtenBy, discardShortFocus: () => true },
		);
	}

	/** The context every view reads. */
	queryContext(): QueryContext {
		const zone = this.settings.zone();
		return { today: todayIn(zone, this.clock), zone, upcomingDays: this.settings.upcomingDays(), weekStart: this.settings.weekStart() };
	}
}
