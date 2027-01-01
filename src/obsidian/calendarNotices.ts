import type { CheckpointApp } from "../app/App";
import { type CalendarChoice, type CalendarSyncFailure, type CalendarSyncResult, type CalendarTaskNote, wasCutOff } from "../app/CalendarSync";
import { EDIT_TASK_LABEL } from "../app/TaskService";
import { calendarDurationOf } from "../domain/calendar";
import { plural, pluralWord } from "../domain/text";
import { todayIn } from "../domain/time";
import type { DateSpec, ID, Task } from "../domain/types";
import { absoluteDateSpec, formatDuration } from "../ui/format";
import type { NoticeAction } from "./notices";

// What the user is told of a sync with the calendar. Titles and dates of tasks only: never an address, a user name or
// the text of an answer.

/** More notices of one kind than this in one sync become one with their number. */
const MOST_SINGLE = 3;

/** "7 events are gone from the calendar". `calendar`: which one, where that is not said around it. */
export function goneText(count: number, calendar = "calendar"): string {
	return `${plural(count, "event")} ${pluralWord(count, "is", "are")} gone from the ${calendar}`;
}
export const UNTIL_DECIDED = "Their tasks are unchanged until you decide.";

/** Why a sync was cut off. */
export interface CalendarProblem {
	reason: string;
	/** What it means for the user's data. */
	then: string;
	/** What the user has to do. Without it the next sync may go well by itself. */
	fix?: "changePassword" | "connectAgain";
}
const KEPT = "Your changes are kept and sent at the next sync.";
const OTHER_PROBLEM: CalendarProblem = { reason: "the server gave an answer that Logwell cannot use", then: KEPT };
const PROBLEMS: Partial<Record<CalendarSyncFailure["kind"], CalendarProblem>> = {
	"no-password": { reason: "no password is chosen on this device", then: "Your tasks are unchanged.", fix: "changePassword" },
	unauthorized: { reason: "the server refused the user name or password", then: "Your tasks are unchanged.", fix: "changePassword" },
	network: { reason: "the server could not be reached", then: KEPT },
	"rate-limited": { reason: "the server asks to wait", then: KEPT },
	server: { reason: "the server has a problem", then: KEPT },
	refused: { reason: "the server refused access to the calendar", then: KEPT },
	stopped: { reason: "the database cannot be written now", then: KEPT },
	"not-saved": { reason: "the database could not be saved", then: KEPT },
};

/** The problem that cut off a sync with the calendar called `name`. */
export function problemOf(kind: CalendarSyncFailure["kind"], name: string): CalendarProblem {
	if (kind === "calendar-gone") return { reason: `the "${name}" calendar no longer exists on the server`, then: "Your tasks and their dates are unchanged.", fix: "connectAgain" };
	return PROBLEMS[kind] ?? OTHER_PROBLEM;
}

/** What a sync was started for. */
export interface SyncStart {
	/** `store.undoMark()` right before it. */
	mark: number;
	choice: CalendarChoice["kind"] | undefined;
	/** Set once the first sync is complete: the tasks that have their event. */
	firstSent: number | null;
}

export interface CalendarNoticePorts {
	app: CheckpointApp;
	/** The `calendarLabel` of the calendar. */
	calendar: string;
	notify: (message: string) => void;
	offer(message: string, action: NoticeAction): void;
	/** An Undo notice for the write under `label` after `mark`. */
	notifyUndo: (message: string, label: string, mark: number) => void;
	/** Asks what to do for the events that are gone. */
	review(): Promise<void>;
}

type Lost = NonNullable<CalendarTaskNote["lost"]>;

/** Tells the results of the syncs of one calendar. */
export class CalendarNotices {
	/** Told once a session, for they are in the result of every sync: events left alone or refused. */
	private readonly told = new Set<string>();
	/** The tasks that waited for a choice after the last sync that came to its end. */
	private waiting: ReadonlySet<ID> = new Set();

	constructor(private readonly ports: CalendarNoticePorts) {}

	/** Whether anything was said. The failures that ended the sync are the scheduler's to tell. */
	tell(result: CalendarSyncResult, start: SyncStart): boolean {
		const { mark, choice, firstSent } = start;
		const { calendar, notify, notifyUndo } = this.ports;
		let count = 0;
		const say = (message: string): void => {
			count++;
			notify(message);
		};
		/** One notice for each task, or one with their number. */
		const each = (taskIds: readonly ID[], one: (taskId: ID) => void, many: (n: number) => string): void => {
			if (taskIds.length > MOST_SINGLE) say(many(taskIds.length));
			else for (const taskId of taskIds) one(taskId);
		};
		const withNote = (field: keyof CalendarTaskNote): ID[] => [...result.notes].filter(([, note]) => note[field] !== undefined).map(([taskId]) => taskId);

		if (firstSent !== null && firstSent > 0) say(`${calendar}: ${plural(firstSent, "task")} sent.`);
		for (const { taskIds, write } of result.changes) {
			count++;
			notifyUndo(this.changedText(taskIds, result, start), write.label, mark);
		}
		each(
			withNote("lost"),
			(taskId) => {
				count++;
				this.tellLost(taskId, result.notes.get(taskId)!.lost!);
			},
			(n) => `${calendar}: ${plural(n, "task")} changed in both places. Logwell's changes were kept.`,
		);
		const putBack = withNote("putBack");
		const putBackText = (n: number): string => `${calendar}: ${plural(n, "event")} put back.`;
		if (choice === "putBack" && putBack.length > 0) say(putBackText(putBack.length));
		else each(putBack, (taskId) => say(`The event of ${this.title(taskId)} was no longer in the ${calendar} and was put back, because the task changed in Logwell.`), putBackText);
		each(
			withNote("rewritten"),
			(taskId) => say(`The event of ${this.title(taskId)} in the ${calendar} was over several days. It is back to the length of the task.`),
			(n) => `${calendar}: ${plural(n, "event")} over several days are back to the length of their tasks.`,
		);
		each(
			withNote("textDeleted"),
			(taskId) => say(`The text you wrote in the event of ${this.title(taskId)} in the ${calendar} was deleted with it.`),
			(n) => `${calendar}: the text you wrote in ${plural(n, "event")} was deleted with them.`,
		);
		each(
			this.newOf("left", withNote("left")),
			(taskId) => say(`The event of ${this.title(taskId)} in the ${calendar} ${result.notes.get(taskId)?.left === "repeats" ? "repeats" : "cannot be read"}, so Logwell leaves it alone.`),
			(n) => `${calendar}: ${plural(n, "event")} repeat or cannot be read, so Logwell leaves them alone.`,
		);
		each(
			this.newOf("failed", result.failures.flatMap(({ taskId }) => taskId ?? [])),
			(taskId) => say(`The event of ${this.title(taskId)} in the ${calendar} could not be synced. Logwell tries again at every sync.`),
			(n) => `${calendar}: ${plural(n, "event")} could not be synced. Logwell tries again at every sync.`,
		);
		if (!wasCutOff(result)) {
			const isNew = result.waiting.some((taskId) => !this.waiting.has(taskId));
			this.waiting = new Set(result.waiting);
			if (isNew) {
				count++;
				this.ports.offer(`${goneText(result.waiting.length, calendar)}. ${UNTIL_DECIDED}`, { label: "Review…", run: () => this.ports.review() });
			}
		}
		return count > 0;
	}

	/** Those of the tasks this was not told of before. */
	private newOf(what: string, taskIds: readonly ID[]): ID[] {
		const fresh = taskIds.filter((taskId) => !this.told.has(`${what} ${taskId}`));
		for (const taskId of fresh) this.told.add(`${what} ${taskId}`);
		return fresh;
	}

	private changedText(taskIds: readonly ID[], { notes }: CalendarSyncResult, { choice }: SyncStart): string {
		const { calendar } = this.ports;
		const isCleared = taskIds.every((taskId) => notes.get(taskId)?.cleared === true);
		if (isCleared && choice === "clear") return `Scheduled date cleared on ${plural(taskIds.length, "task")}.`;
		if (taskIds.length > 1) return `${calendar}: ${plural(taskIds.length, "task")} changed.`;
		const title = this.title(taskIds[0]!);
		return isCleared ? `${title} is no longer in the ${calendar}. Its scheduled date was cleared.` : `${title} was changed in the ${calendar}.`;
	}

	private tellLost(taskId: ID, lost: Lost): void {
		const { calendar } = this.ports;
		const title = this.title(taskId);
		const theirs = this.valuesText(lost);
		const task = this.ports.app.store.state.tasks.get(taskId);
		if (task === undefined) {
			this.ports.notify(`${title} changed in the ${calendar}, but it was deleted in Logwell. The calendar had ${theirs}.`);
			return;
		}
		const ours = Object.fromEntries(Object.keys(lost).map((field) => [field, task[field as keyof Lost]])) as Lost;
		const kept = "scheduled" in lost && task.scheduled === null ? "Kept it without a scheduled date" : `Kept Logwell's ${this.valuesText(ours)}`;
		this.ports.offer(`${title} changed in both places. ${kept}; the ${calendar} had ${theirs}.`, { label: "Use the calendar's", run: () => this.useCalendars(taskId, lost) });
	}

	/** An edit like one by hand. The next sync sends it. */
	private async useCalendars(taskId: ID, lost: Lost): Promise<void> {
		const { app, notifyUndo } = this.ports;
		const mark = app.store.undoMark();
		const { task, changed } = await app.tasks.update(taskId, lost);
		if (changed !== true) return;
		const done = lost.scheduled ? `moved to ${this.dateText(lost.scheduled)}` : "is now as in the calendar";
		notifyUndo(`${quoted(task)} ${done}.`, EDIT_TASK_LABEL, mark);
	}

	private valuesText({ title, scheduled, plannedDurationMin }: Lost): string {
		return [
			...(title === undefined ? [] : [quoted({ title })]),
			...(scheduled ? [this.dateText(scheduled)] : []),
			...(plannedDurationMin === undefined ? [] : [formatDuration(calendarDurationOf(plannedDurationMin))]),
		].join(", ");
	}

	private dateText(spec: DateSpec): string {
		const { settings, clock } = this.ports.app;
		const zone = settings.zone();
		return absoluteDateSpec(spec, zone, todayIn(zone, clock));
	}

	private title(taskId: ID): string {
		const { tasks, trash } = this.ports.app.store.state;
		const task = tasks.get(taskId) ?? [...trash.values()].flatMap((entry) => entry.tasks).find(({ id }) => id === taskId);
		return task === undefined ? "A deleted task" : quoted(task);
	}
}

function quoted({ title }: Pick<Task, "title">): string {
	return `"${title}"`;
}
