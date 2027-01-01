import { useRef } from "preact/hooks";
import type { ListEntry, QueryContext } from "../domain/queries";
import { isOpen, type SubtaskCount } from "../domain/tasks";
import type { ID, LocalDate, Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { taskMenu } from "./actions";
import { TaskCheckbox } from "./common";
import { dueSpecOf } from "./format";
import type { UiHost } from "./host";
import { dueMark, metaLines, toneOf } from "./rowMeta";
import { memoComponent, sameDay, sameEntry, sameFocusTotal, sameLookups, sameSubtasks, sameSyncMark } from "./rowMemo";
import { showRowMenu } from "./overlays";
import { onItemKeyDown, useCompleteToggle } from "./rowItem";

/**
 * A row in a dashboard block. It has no selection, no menu and no drag; a click opens the task through
 * `onSelect`, and the checkbox completes through `complete`. One object per block, so memoized rows stay equal.
 */
export interface BlockRowOps {
	complete: (task: Task) => Promise<void>;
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
	onSelect: (id: ID) => void | Promise<void>;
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
 * selected task, with its subtask totals from `counts`. `extra` adds what only some callers pass (drag state, set position, block ops).
 */
export function taskRowFor(
	list: Pick<RowProps, "host" | "state" | "ctx" | "onSelect"> & { selectedId: ID | null },
	counts: ReadonlyMap<ID, SubtaskCount>,
	entry: ListEntry,
	showCategory: boolean,
	extra?: Partial<RowProps>,
) {
	return (
		<TaskRow
			key={entry.task.id}
			host={list.host}
			state={list.state}
			entry={entry}
			ctx={list.ctx}
			selected={entry.task.id === list.selectedId}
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
		sameSyncMark(a.state, b.state, b.entry.task)
	);
}

function TaskRowView({ host, state, entry, ctx, selected, showCategory, subtasks, onSelect, dragging, showMatrix = true, setSize, posInSet, block, groupDay }: RowProps) {
	const { task } = entry;
	const done = !isOpen(entry.task);
	const due = dueSpecOf(task);
	const tone = toneOf(done, due, ctx);
	const open = () => onSelect(task.id);
	const rowRef = useRef<HTMLDivElement>(null);
	const { completing, justCompleted, toggle, animationEnded } = useCompleteToggle(host, task, rowRef, block?.complete);
	const menuFor = (el: HTMLElement) => taskMenu(host, task, ctx.today, open, el);
	return (
		<div
			class={`cp-task-row${selected ? " is-selected" : ""}${done ? " is-completed" : ""}${completing ? " is-completing" : ""}${justCompleted ? " is-just-completed" : ""}${entry.depth === 1 ? " is-subtask" : ""}${dragging === true ? " is-dragging" : ""}`}
			role="option"
			aria-selected={selected}
			aria-setsize={setSize}
			aria-posinset={posInSet}
			tabIndex={0}
			data-task-id={task.id}
			data-row-key={task.id}
			ref={rowRef}
			onClick={() => void open()}
			onKeyDown={(e) =>
				onItemKeyDown(e, host, { listSelector: ".cp-task-list", itemSelector: ".cp-task-row", toggle: () => toggle(task), open: () => void open(), menu: block === undefined ? menuFor : undefined })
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
			<TaskCheckbox done={done} title={task.title} tabIndex={-1} priority={task.priority} onToggle={() => toggle(task)} />
			<div class="cp-task-body">
				<div class="cp-task-top">
					<div class="cp-task-title">
						{entry.parentTitle !== null && <span class="cp-parent-prefix">{entry.parentTitle} › </span>}
						{task.title}
					</div>
					{due !== null && dueMark(host, task, due, tone, ctx, groupDay ?? null)}
				</div>
				{metaLines(host, state, entry, ctx, { showCategory, showMatrix, subtasks })}
			</div>
		</div>
	);
}
