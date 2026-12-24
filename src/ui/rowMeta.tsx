import type { ComponentChild } from "preact";
import { NOT_SYNCED_TITLE, notSyncedReason } from "../app/syncMarks";
import { type ListEntry, type QueryContext, isDeadlineMissed, noteOf, specDate } from "../domain/queries";
import { indexOccurrenceRecords, occurrenceDateOf } from "../domain/recurrence";
import { tagLabel } from "../domain/tags";
import { type SubtaskCount, isActiveSeries } from "../domain/tasks";
import { pluralWord } from "../domain/text";
import type { Category, DateSpec, LocalDate, Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { Icon, IconButton, hueClass } from "./common";
import { focusedText } from "./focus/format";
import { focusTotalsOf } from "./focus/totals";
import { type DateTone, absoluteDate, dateTone, formatDateSpec, formatDuration, movedText, rowDateText } from "./format";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { quadrantWords } from "./matrix/quadrants";
import { RepeatChip } from "./RepeatChip";

// The marks of a task, and their one order (`metaMarks`), for a list row (TaskRow) and a board card (BoardCard)
// alike: a row and a nested subtask draw them as one line (`metaLine`), a card lays them out in lines of its own.
// Plain functions returning markup, not components: a row renders them inline, without a component per piece.
// The row's and the card's memo comparators (`rowMemo.ts`) name what these read.

/** The color of a row's date: a done task has none. */
export function toneOf(done: boolean, due: DateSpec | null, ctx: QueryContext): DateTone {
	return done ? "none" : dateTone(due, ctx.zone, ctx.today);
}

/**
 * The date (colored by its tone), without the day the row's group heading already names (`groupDay`); nothing when
 * that leaves no text. A task with only a deadline shows it here, with the alarm clock (alone when the heading names its day):
 * the alarm clock always means "deadline", and a missed one is red by its tone.
 */
export function dueMark(host: UiHost, entry: ListEntry, due: DateSpec, tone: DateTone, ctx: QueryContext, groupDay: LocalDate | null) {
	const text = rowDateText(due, ctx.zone, ctx.today, groupDay);
	if (entry.schedule !== null) return text === "" ? null : <span class={`cp-meta-date is-${tone}`}>{text}</span>;
	return (
		<span class={`cp-meta-date is-${tone} is-deadline`} title="Deadline">
			<Icon host={host} icon={ICON.deadline} />
			<span class="cp-sr-only">Deadline</span>
			{text !== "" && <span>{text}</span>}
		</span>
	);
}

/** The deadline alarm clock, beside a schedule; nothing for a task without both. */
export function deadlineMark(host: UiHost, entry: ListEntry, ctx: QueryContext) {
	const { task } = entry;
	if (entry.schedule === null || task.deadline === null) return null;
	return (
		<span class={`cp-meta-deadline${isDeadlineMissed(task, ctx) ? " is-missed" : ""}`} title="Deadline">
			<Icon host={host} icon={ICON.deadline} />
			{formatDateSpec(task.deadline, ctx.zone, ctx.today)}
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

/** Each of the task's tags as tinted text: "@label" in the tag's color. */
export function tagMarks(state: DbData, tagKeys: readonly string[]) {
	return tagKeys.map((key) => (
		<span key={key} class={`cp-meta-tag ${hueClass(state.tags.get(key)?.color)}`}>
			@{tagLabel(state.tags, key)}
		</span>
	));
}

/** How many of a parent's subtasks are done, in words ("1/3 subtasks"); nothing for a count of 0. */
export function subtaskMark(total: number, counts: SubtaskCount | undefined) {
	if (total <= 0) return null;
	return <span class="cp-meta-subtasks">{`${counts?.done ?? 0}/${total} ${pluralWord(total, "subtask")}`}</span>;
}

/**
 * The description-note mark. On the row of a done day it is a button that opens the note of that day, without
 * selecting the row. The note is looked up at the click: a rename does not redraw the row, and a note that is gone is
 * left to the row, whose details offer to relink it.
 */
export function noteMark(host: UiHost, { task, occurrence, schedule }: ListEntry, ctx: QueryContext) {
	if (occurrence !== null) {
		const day = occurrence.date;
		const open = (e: MouseEvent) => {
			const note = noteOf(task, host.app.queryContext(), day);
			if (note === null || !host.app.tasks.noteExists(note.path)) return;
			e.stopPropagation();
			host.openNote(note.path, e.altKey);
		};
		return (
			<span class="cp-meta-note" onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !e.metaKey && !e.ctrlKey && e.stopPropagation()}>
				<IconButton host={host} icon={ICON.note} label={`Open note of ${absoluteDate(specDate(schedule, ctx.zone) ?? day, ctx.today)}`} onClick={open} />
			</span>
		);
	}
	return (
		<span class="cp-meta-note" aria-label="Has description note" role="img">
			<Icon host={host} icon={ICON.note} />
		</span>
	);
}

/** "Not synced" on an open task of a TickTick list that does not sync; nothing otherwise. Compared by `sameSyncMark`. */
export function notSyncedMark(state: DbData, task: Task) {
	const reason = notSyncedReason(state.syncLinks, task);
	if (reason === null) return null;
	return (
		<span class="cp-meta-notsynced" title={NOT_SYNCED_TITLE[reason]}>
			Not synced
		</span>
	);
}

/**
 * The task's time: its focused time ("25m", or "25m of 30m" beside a planned time), else its planned time, else
 * nothing. One mark for both. Compared by `sameFocusTotal` (and the task record, which holds the planned time).
 */
export function timeMark(host: UiHost, state: DbData, task: Task) {
	const sec = focusTotalsOf(state).get(task.id) ?? 0;
	const planned = task.plannedDurationMin;
	if (sec > 0) {
		const focused = focusedText(sec);
		const shown = planned === null ? focused : `${focused} of ${formatDuration(planned)}`;
		return (
			<span class="cp-meta-focus" title="Focused time">
				<Icon host={host} icon={ICON.railFocus} />
				<span aria-hidden="true">{shown}</span>
				<span class="cp-sr-only">{planned === null ? `${focused} focused` : `${focused} focused of ${formatDuration(planned)} planned`}</span>
			</span>
		);
	}
	if (planned === null) return null;
	return (
		<span class="cp-meta-duration" title="Planned time">
			<Icon host={host} icon={ICON.duration} />
			{formatDuration(planned)}
		</span>
	);
}

/** The task's matrix flags ("Urgent · Important"); nothing for a task with neither. */
export function matrixMark(task: Task) {
	if (!task.urgent && !task.important) return null;
	return (
		<span class="cp-meta-matrix" title="Matrix flags">
			{quadrantWords(task.urgent, task.important)}
		</span>
	);
}

/** The moved icon on a repeating task whose date shown was moved alone; nothing otherwise. Compared by `sameMoves`. */
export function movedMark(host: UiHost, state: DbData, { task, schedule }: ListEntry, ctx: QueryContext) {
	// Most tasks have no moved date, and then this costs one lookup.
	if (schedule === null || ctx.movesOf(task.id).size === 0) return null;
	const records = indexOccurrenceRecords(state.occurrenceRecords).get(task.id) ?? [];
	const text = movedText(task, occurrenceDateOf(task, records, schedule, ctx), ctx, records);
	if (text === null) return null;
	return (
		<span class="cp-meta-moved" title={text}>
			<Icon host={host} icon={ICON.moved} />
			<span class="cp-sr-only">{text}</span>
		</span>
	);
}

interface MarkOptions {
	showCategory: boolean;
	showMatrix: boolean;
	subtasks: SubtaskCount | undefined;
}

/**
 * A task's marks, in their one order: list, tags, then `rest` (deadline, moved, repeat, subtasks, note, time, matrix
 * flags, "Not synced"), which is null when none of those is there. `showCategory` and `showMatrix` are false in the places
 * where the list or the flags are said elsewhere; `subtasks` is the parent's totals (a subtask shows none).
 */
export function metaMarks(host: UiHost, state: DbData, entry: ListEntry, ctx: QueryContext, o: MarkOptions) {
	const { task } = entry;
	const category = o.showCategory ? state.categories.get(task.categoryId) : undefined;
	const list = category === undefined ? null : listMark(category);
	const tags = tagMarks(state, task.tagKeys);
	const repeats = entry.occurrence === null && isActiveSeries(task);
	const rest = [
		deadlineMark(host, entry, ctx),
		repeats ? movedMark(host, state, entry, ctx) : null,
		repeats ? <RepeatChip host={host} task={task} today={ctx.today} /> : null,
		subtaskMark(task.parentId === null ? (o.subtasks?.total ?? 0) : 0, o.subtasks),
		noteOf(task, ctx, entry.occurrence?.date) === null ? null : noteMark(host, entry, ctx),
		timeMark(host, state, task),
		o.showMatrix ? matrixMark(task) : null,
		entry.occurrence === null ? notSyncedMark(state, task) : null,
	];
	return { list, tags, rest: rest.every((mark) => mark === null) ? null : rest };
}

/**
 * The marks of `metaMarks` on one line that wraps: the second line of a row, and the meta line of a nested subtask on a
 * board card. `lead` is drawn first (the subtask's date). Nothing when there is no mark.
 */
export function metaLine(cls: string, host: UiHost, state: DbData, entry: ListEntry, ctx: QueryContext, o: MarkOptions & { lead?: ComponentChild }) {
	const lead = o.lead ?? null;
	const { list, tags, rest } = metaMarks(host, state, entry, ctx, o);
	if (lead === null && list === null && tags.length === 0 && rest === null) return null;
	return (
		<div class={cls}>
			{lead}
			{list}
			{tags}
			{rest}
		</div>
	);
}
