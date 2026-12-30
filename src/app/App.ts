import type { Clock, IdGenerator } from "../domain/ports";
import type { QueryContext } from "../domain/queries";
import { movesResolver, noteResolver, scheduleResolver } from "../domain/recurrence";
import { todayIn } from "../domain/time";
import type { DateSpec, Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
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

/** The readers of a query context that need the store. */
type Readers = Required<Pick<QueryContext, "schedule" | "note" | "movesOf">>;

/** The app-layer composition root: one store and its services. */
export class CheckpointApp {
	readonly store: AppStore;
	readonly tasks: TaskService;
	/** Note renames followed into the note paths of tasks and of their days, saved on this device while they wait. */
	readonly noteRenames: NoteRenameTracker;
	/** Repeating tasks and their occurrences. */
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

	/** The readers in use, valid for one day, zone and week start (see readers). */
	private reader: { ctx: Omit<QueryContext, keyof Readers>; read: Readers } | null = null;

	/**
	 * The context every view reads. `schedule` is the single reader of "when is it due": it resolves
	 * a repeating task's current occurrence against the store as it is when called, so a context a view kept
	 * across renders never shows stale data. Its day is the context's own. `note` reads the note of a day the same way, `movesOf` the moved dates.
	 */
	queryContext(): QueryContext {
		const ctx = this.baseContext();
		return { ...ctx, ...this.readers(ctx) };
	}

	/** The context without its readers. */
	private baseContext(): Omit<QueryContext, keyof Readers> {
		const zone = this.settings.zone();
		return { today: todayIn(zone, this.clock), zone, upcomingDays: this.settings.upcomingDays(), weekStart: this.settings.weekStart() };
	}

	/**
	 * The readers for the context's day, zone and week start (the current occurrence depends on all three): the same
	 * functions while they stay the same. Their resolvers are rebuilt when the state changes.
	 */
	private readers(ctx: Omit<QueryContext, keyof Readers>): Readers {
		const last = this.reader;
		if (last !== null && last.ctx.today === ctx.today && last.ctx.zone === ctx.zone && last.ctx.weekStart === ctx.weekStart) return last.read;
		const ofState = <T,>(make: (state: DbData) => T): (() => T) => {
			let cache: { state: DbData; value: T } | null = null;
			return () => {
				const state = this.store.state;
				if (cache === null || cache.state !== state) cache = { state, value: make(state) };
				return cache.value;
			};
		};
		const moves = ofState(movesResolver);
		const movesOf: Readers["movesOf"] = (taskId) => moves()(taskId);
		const schedules = ofState((state) => scheduleResolver(state, { ...ctx, movesOf }));
		const notes = ofState((state) => noteResolver(state, { ...ctx, movesOf }));
		const read: Readers = {
			movesOf,
			// A plain task needs no resolver; this is the raw read of the fallback.
			schedule: (task) => (task.recurrence === null ? task.scheduled : schedules()(task)),
			note: (task, day) => notes()(task, day),
		};
		this.reader = { ctx, read };
		return read;
	}

	/**
	 * When a task is due now: its current occurrence if it repeats, else its schedule. For code that has
	 * a Task but no list entry (the details pane, the calendar drawer, search, focus). A list reads
	 * `queryContext().schedule` instead, which works out today once.
	 */
	readonly effectiveSchedule = (task: Task): DateSpec | null =>
		task.recurrence === null ? task.scheduled : this.readers(this.baseContext()).schedule(task);
}
