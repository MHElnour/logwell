import { useRef } from "preact/hooks";
import { type ListEntry, type QueryContext, isOpenEntry, specDate } from "../domain/queries";
import type { SubtaskCount } from "../domain/tasks";
import type { DateSpec, ID, LocalDate, Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { occurrenceMenu, taskMenu } from "./actions";
import { TaskCheckbox } from "./common";
import { dueSpecOf, entryKey, formatDate } from "./format";
import type { UiHost } from "./host";
import { dueMark, metaLine, toneOf } from "./rowMeta";
import { memoComponent, sameDay, sameEntry, sameFocusTotal, sameLookups, sameMoves, sameSubtasks, sameSyncMark } from "./rowMemo";
import { showRowMenu } from "./overlays";
import { onItemKeyDown, useCompleteToggle } from "./rowItem";

/**
 * A row in a dashboard block. It has no selection, no menu and no drag; a click opens the task through
 * `onSelect`, and the checkbox completes through `complete`, with the schedule the row shows. One object per block, so memoized rows stay equal.
 */
export interface BlockRowOps {
	complete: (task: Task, shown: DateSpec | null) => Promise<void>;
}

interface RowProps {
	host: UiHost;
	state: DbData;
	entry: ListEntry;
	ctx: QueryContext;
	selected: boolean;
	/** Show the list (dot and name); false inside that list's own view. */
	showCategory: boolean;
	/** This task's subtask totals, from a map built once per list render. */
	subtasks: SubtaskCount | undefined;
	/** A done day of a repeating task opens on that day. */
	onSelect: (id: ID, day?: LocalDate) => void;
	/** The row is being dragged (the matrix): it stays in place, dimmed. State, so a re-render keeps it. */
	dragging?: boolean;
	/** Show the "Urgent · Important" chip; false inside the matrix, where the quadrant says it. */
	showMatrix?: boolean;
	/** In a windowed listbox (not every row drawn), its row count and this row's 1-based position. */
	setSize?: number;
	posInSet?: number;
	/** Set in a dashboard block; see BlockRowOps. */
	block?: BlockRowOps;
	/** The day this row's group heading names (`groupDay` in app/views.ts); the row does not repeat it. Display only. */
	groupDay?: LocalDate | null;
}

/**
 * The one task row. Lists, search, the calendar drawer, the matrix and the dashboard
 * block reuse it. It re-renders only when something it draws changed (`sameRow`), so
 * `onSelect` must keep its identity between renders of the list.
 */
export const TaskRow = memoComponent(TaskRowView, sameRow);

/**
 * A `TaskRow` for `entry` in a list, a board column or a matrix quadrant: selected when it is the row of the
 * selected task's selected day (its own row for the current day), with its subtask totals from `counts`. `extra` adds what only some callers pass (drag state, set position, block ops).
 */
export function taskRowFor(
	list: Pick<RowProps, "host" | "state" | "ctx" | "onSelect"> & { selectedId: ID | null; selectedDay: LocalDate | null },
	counts: ReadonlyMap<ID, SubtaskCount>,
	entry: ListEntry,
	showCategory: boolean,
	extra?: Partial<RowProps>,
) {
	return (
		<TaskRow
			key={entryKey(entry)}
			host={list.host}
			state={list.state}
			entry={entry}
			ctx={list.ctx}
			selected={entry.task.id === list.selectedId && (entry.occurrence?.date ?? null) === list.selectedDay}
			showCategory={showCategory}
			subtasks={counts.get(entry.task.id)}
			onSelect={list.onSelect}
			{...extra}
		/>
	);
}

function sameRow(a: RowProps, b: RowProps): boolean {
	return (
		a.host === b.host &&
		a.selected === b.selected &&
		a.showCategory === b.showCategory &&
		a.dragging === b.dragging &&
		a.showMatrix === b.showMatrix &&
		a.setSize === b.setSize &&
		a.posInSet === b.posInSet &&
		a.block === b.block &&
		a.groupDay === b.groupDay &&
		a.onSelect === b.onSelect &&
		sameDay(a.ctx, b.ctx) &&
		sameEntry(a.entry, b.entry) &&
		sameSubtasks(a.subtasks, b.subtasks) &&
		sameLookups(a.state, b.state, b.entry.task) &&
		sameFocusTotal(a.state, b.state, b.entry.task) &&
		sameSyncMark(a.state, b.state, b.entry.task) &&
		sameMoves(a.state, b.state, b.entry.task)
	);
}

function TaskRowView({ host, state, entry, ctx, selected, showCategory, subtasks, onSelect, dragging, showMatrix = true, setSize, posInSet, block, groupDay }: RowProps) {
	const { task } = entry;
	// A Completed history row is one done occurrence of a repeating task; it reads as completed and reopens that date.
	const occurrence = entry.occurrence;
	const done = !isOpenEntry(entry);
	// A done day the repeat has left behind (it was stopped, moved or set to Never) is history: it cannot be reopened.
	const kept = occurrence !== null && !host.app.recurrence.canReopen(task.id, occurrence.date);
	// The date is the effective schedule (the current occurrence of a repeating task), not task.scheduled.
	const due = occurrence !== null ? null : dueSpecOf(task, entry.schedule);
	const tone = toneOf(done, due, ctx);
	const open = () => onSelect(task.id, occurrence?.date);
	const rowRef = useRef<HTMLDivElement>(null);
	const { completing, justCompleted, toggle, animationEnded } = useCompleteToggle(host, task, entry.schedule, rowRef, occurrence?.date ?? null, block?.complete);
	const menuFor = (el: HTMLElement) => (occurrence === null ? taskMenu(host, task, entry.schedule, ctx.today, open, el) : occurrenceMenu(host, task, occurrence.date, open));
	return (
		<div
			class={`cp-task-row${selected ? " is-selected" : ""}${done ? " is-completed" : ""}${completing ? " is-completing" : ""}${justCompleted ? " is-just-completed" : ""}${entry.depth === 1 ? " is-subtask" : ""}${dragging === true ? " is-dragging" : ""}`}
			role="option"
			aria-selected={selected}
			aria-setsize={setSize}
			aria-posinset={posInSet}
			tabIndex={0}
			data-task-id={task.id}
			data-row-key={entryKey(entry)}
			data-occurrence={occurrence === null ? undefined : occurrence.date}
			ref={rowRef}
			onClick={open}
			onKeyDown={(e) =>
				onItemKeyDown(e, host, { listSelector: ".cp-task-list", itemSelector: ".cp-task-row", toggle: () => toggle(task), open, menu: block === undefined ? menuFor : undefined })
			}
			onAnimationEnd={animationEnded}
			onContextMenu={
				block === undefined
					? (e) => {
							e.preventDefault();
							showRowMenu(host, e.currentTarget, e, menuFor(e.currentTarget));
						}
					: undefined
			}
		>
			<TaskCheckbox done={done} title={task.title} tabIndex={-1} priority={task.priority} disabled={kept} onToggle={() => toggle(task)} />
			<div class="cp-task-body">
				<div class="cp-task-top">
					<div class="cp-task-title">
						{entry.parentTitle !== null && <span class="cp-parent-prefix">{entry.parentTitle} › </span>}
						{task.title}
						{occurrence !== null && <span class="cp-occurrence-date">{` · ${formatDate(specDate(entry.schedule, ctx.zone) ?? occurrence.date, ctx.today)}`}</span>}
					</div>
					{due !== null && dueMark(host, entry, due, tone, ctx, groupDay ?? null)}
				</div>
				{metaLine("cp-task-meta", host, state, entry, ctx, { showCategory, showMatrix, subtasks })}
			</div>
		</div>
	);
}
