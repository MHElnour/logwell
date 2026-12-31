import type { ComponentChild } from "preact";
import { NOT_SYNCED_TITLE, notSyncedReason } from "../app/syncMarks";
import { type ListEntry, type QueryContext, isDeadlineMissed } from "../domain/queries";
import { isRepeatingTask } from "../domain/repeatMoves";
import { tagLabel } from "../domain/tags";
import type { SubtaskCount } from "../domain/tasks";
import { pluralWord } from "../domain/text";
import type { Category, DateSpec, LocalDate, Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { DualText, Icon, hueClass } from "./common";
import { focusedText } from "./focus/format";
import { focusTotalsOf } from "./focus/totals";
import { type DateTone, dateTone, formatDateSpec, formatDuration, rowDateText } from "./format";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { quadrantWords } from "./matrix/quadrants";
import { RepeatChip } from "./RepeatChip";

// The marks of a task, and their one order (`metaLines`), for a list row (TaskRow) and a board card (BoardCard)
// alike: the date beside the title (`dueMark`), and under it two lines of marks. Plain functions returning markup, not
// components: a row renders them inline, without a component per piece. The row's and the card's memo comparators
// (`rowMemo.ts`) name what these read.

/** The color of a row's date: a done task has none. */
export function toneOf(done: boolean, due: DateSpec | null, ctx: QueryContext): DateTone {
	return done ? "none" : dateTone(due, ctx.zone, ctx.today);
}

/**
 * The date (colored by its tone), without the day the row's group heading already names (`groupDay`); nothing when
 * that leaves no text. A task with only a deadline shows it here, with the alarm clock (alone when the heading names its day):
 * the alarm clock always means "deadline", and a missed one is red by its tone.
 */
export function dueMark(host: UiHost, task: Task, due: DateSpec, tone: DateTone, ctx: QueryContext, groupDay: LocalDate | null) {
	const text = rowDateText(due, ctx.zone, ctx.today, groupDay);
	if (task.scheduled !== null) return text === "" ? null : <span class={`cp-meta-date is-${tone}`}>{text}</span>;
	return (
		<span class={`cp-meta-date is-${tone} is-deadline`} title="Deadline">
			<Icon host={host} icon={ICON.deadline} />
			<span class="cp-sr-only">Deadline</span>
			{text !== "" && <span>{text}</span>}
		</span>
	);
}

/** The deadline alarm clock, beside a schedule; nothing for a task without both. */
export function deadlineMark(host: UiHost, task: Task, ctx: QueryContext) {
	if (task.scheduled === null || task.deadline === null) return null;
	return (
		<span class={`cp-meta-deadline${isDeadlineMissed(task, ctx) ? " is-missed" : ""}`} title="Deadline">
			<Icon host={host} icon={ICON.deadline} />
			<span class="cp-meta-text">{formatDateSpec(task.deadline, ctx.zone, ctx.today)}</span>
		</span>
	);
}

/** The list's dot and name. */
export function listMark(category: Category) {
	return (
		<span class="cp-meta-list">
			<span class={`cp-list-dot ${hueClass(category.color)}`} aria-hidden="true" />
			<span class="cp-meta-list-name">{category.name}</span>
		</span>
	);
}

/**
 * The task's tags, "#label" with only the "#" in the tag's color: at most three, then "+N". A narrow row shows one and
 * its own "+N" (styles.css), so both counts are here; each says the tags it stands for to a screen reader, and a hover
 * names them all. Nothing without a tag.
 */
export function tagMarks(state: DbData, tagKeys: readonly string[]) {
	if (tagKeys.length === 0) return null;
	const names = tagKeys.map((key) => `#${tagLabel(state.tags, key)}`);
	const more = (cls: string, shown: number) =>
		names.length > shown ? (
			<span class={`cp-meta-more ${cls}`} title={names.join("\n")}>
				<DualText shown={`+${names.length - shown}`} full={names.slice(shown).join(" ")} />
			</span>
		) : null;
	return (
		<span class="cp-meta-tags">
			{tagKeys.slice(0, 3).map((key) => (
				<span key={key} class={`cp-meta-tag ${hueClass(state.tags.get(key)?.color)}`}>
					<span class="cp-tag-hash">#</span>
					{tagLabel(state.tags, key)}
				</span>
			))}
			{more("is-wide", 3)}
			{more("is-narrow", 1)}
		</span>
	);
}

/** How many of a parent's subtasks are done ("1/3" and a bar); nothing for a count of 0. */
export function subtaskMark(host: UiHost, total: number, counts: SubtaskCount | undefined) {
	if (total <= 0) return null;
	const done = counts?.done ?? 0;
	return (
		<span class="cp-meta-subtasks">
			<Icon host={host} icon={ICON.subtasks} />
			<DualText shown={`${done}/${total}`} full={`${done} of ${total} ${pluralWord(total, "subtask")}`} />
			<span class="cp-meta-bar" aria-hidden="true">
				<span class={done === total ? "is-done" : ""} style={{ width: `${(done / total) * 100}%` }} />
			</span>
		</span>
	);
}

/** The description-note mark. */
export function noteMark(host: UiHost) {
	return (
		<span class="cp-meta-note" aria-label="Has description note" role="img">
			<Icon host={host} icon={ICON.note} />
		</span>
	);
}

/** "Not synced" on an open task of a TickTick list that does not sync; nothing otherwise. Compared by `sameSyncMark`. */
export function notSyncedMark(host: UiHost, state: DbData, task: Task) {
	const reason = notSyncedReason(state.syncLinks, task);
	if (reason === null) return null;
	return (
		<span class="cp-meta-notsynced" title={NOT_SYNCED_TITLE[reason]}>
			<Icon host={host} icon={ICON.notSynced} />
			<span class="cp-meta-word">Not synced</span>
		</span>
	);
}

/**
 * The task's time: its focused time ("25m", or "25m / 30m" beside a planned time), else its planned time, else
 * nothing. One mark for both. Compared by `sameFocusTotal` (and the task record, which holds the planned time).
 */
export function timeMark(host: UiHost, state: DbData, task: Task) {
	const sec = focusTotalsOf(state).get(task.id) ?? 0;
	const planned = task.plannedDurationMin;
	if (sec > 0) {
		const focused = focusedText(sec);
		const shown =
			planned === null ? (
				focused
			) : (
				<>
					{focused}
					<span class="cp-meta-plan"> / {formatDuration(planned)}</span>
				</>
			);
		return (
			<span class="cp-meta-focus" title="Focused time">
				<Icon host={host} icon={ICON.railFocus} />
				<DualText shown={shown} full={planned === null ? `${focused} focused` : `${focused} focused of ${formatDuration(planned)} planned`} />
			</span>
		);
	}
	if (planned === null) return null;
	return (
		<span class="cp-meta-duration" title="Planned time">
			<Icon host={host} icon={ICON.duration} />
			<span class="cp-meta-text">{formatDuration(planned)}</span>
		</span>
	);
}

/** The task's matrix flags ("Urgent · Important"), each in its own color; nothing for a task with neither. */
export function matrixMark(task: Task) {
	if (!task.urgent && !task.important) return null;
	return (
		<span class="cp-meta-matrix" title="Matrix flags">
			{/* One inline run: a flex box would drop the spaces around the dot. */}
			<span>
				{task.urgent && <span class="cp-meta-urgent">{quadrantWords(true, false)}</span>}
				{task.urgent && task.important && " · "}
				{task.important && <span class="cp-meta-important">{quadrantWords(false, true)}</span>}
			</span>
		</span>
	);
}

/** One line of marks, or nothing when none of them is there. The line between two marks is drawn by styles.css. */
function markLine(cls: string, marks: ComponentChild[]) {
	return marks.every((mark) => mark === null) ? null : <div class={cls}>{marks}</div>;
}

/**
 * The marks under a task's title, in their one order, on two lines: the list, the tags and the matrix flags; then the
 * deadline, subtasks, time, note, "Not synced" and repeat. A line with no mark is not drawn. `showCategory` and
 * `showMatrix` are false in the places where the list or the flags are said elsewhere; `subtasks` is the parent's
 * totals (a subtask shows none).
 */
export function metaLines(
	host: UiHost,
	state: DbData,
	entry: ListEntry,
	ctx: QueryContext,
	o: { showCategory: boolean; showMatrix: boolean; subtasks: SubtaskCount | undefined },
) {
	const { task } = entry;
	const category = o.showCategory ? state.categories.get(task.categoryId) : undefined;
	return (
		<>
			{markLine("cp-row-l2", [
				category === undefined ? null : listMark(category),
				tagMarks(state, task.tagKeys),
				o.showMatrix ? matrixMark(task) : null,
			])}
			{markLine("cp-row-l3", [
				deadlineMark(host, task, ctx),
				subtaskMark(host, task.parentId === null ? (o.subtasks?.total ?? 0) : 0, o.subtasks),
				timeMark(host, state, task),
				task.descriptionNote === null ? null : noteMark(host),
				notSyncedMark(host, state, task),
				isRepeatingTask(task) ? <RepeatChip host={host} task={task} today={ctx.today} zone={ctx.zone} /> : null,
			])}
		</>
	);
}
