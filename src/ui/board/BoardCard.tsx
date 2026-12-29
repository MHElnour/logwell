import type { TargetedKeyboardEvent } from "preact";
import { useRef } from "preact/hooks";
import type { BoardCard as BoardCardData } from "../../domain/board";
import { type ListEntry, type QueryContext, isOpenEntry } from "../../domain/queries";
import type { SubtaskCount } from "../../domain/tasks";
import type { ID, LocalDate } from "../../domain/types";
import type { DbData } from "../../persistence/schema";
import { taskMenu } from "../actions";
import { TaskCheckbox } from "../common";
import { dueSpecOf } from "../format";
import type { UiHost } from "../host";
import { showRowMenu } from "../overlays";
import { onItemKeyDown, useCompleteToggle } from "../rowItem";
import { dueMark, metaLine, metaMarks, toneOf } from "../rowMeta";
import { memoComponent, sameDay, sameEntry, sameFocusTotal, sameLookups, sameMoves, sameSubtasks, sameSyncMark } from "../rowMemo";

// A board card: the checkbox and title on one line; under them the tags, the other marks and a foot with the list and
// the date; and the parent's subtasks nested inside the same box, each with one meta line. It reuses the row's checkbox,
// marks and context menu.

interface CommonProps {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	selectedId: ID | null;
	/** Show the list (dot and name); false inside that list's own view and for nested subtasks. */
	showCategory: boolean;
	counts: ReadonlyMap<ID, SubtaskCount>;
	onSelect: (id: ID) => void;
	draggingId: ID | null;
	/** The card or subtask a drag would drop before; draws the line. */
	dropBeforeId: ID | null;
	/** The day the column's heading names (`column.date`); the card does not repeat it. */
	groupDay: LocalDate | null;
}

/**
 * What is under the title. A card's own task: its tags, its other marks, and the foot with the list on the left and the
 * date (colored) on the right. A nested subtask: one meta line with the date first.
 */
function BoardMeta({ host, state, ctx, entry, isSub, showCategory, subtasks, groupDay }: {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	entry: ListEntry;
	isSub: boolean;
	showCategory: boolean;
	subtasks: SubtaskCount | undefined;
	groupDay: LocalDate | null;
}) {
	const { task } = entry;
	const done = !isOpenEntry(entry);
	// The effective schedule, so a repeating card shows its current occurrence.
	const due = dueSpecOf(task, entry.schedule);
	const date = due === null ? null : dueMark(host, entry, due, toneOf(done, due, ctx), ctx, groupDay);
	const options = { showCategory, showMatrix: true, subtasks };
	if (isSub) return metaLine("cp-task-meta cp-board-meta", host, state, entry, ctx, { ...options, lead: date });
	const { list, tags, rest } = metaMarks(host, state, entry, ctx, options);
	return (
		<>
			{tags.length > 0 && <div class="cp-task-meta cp-board-tags">{tags}</div>}
			{rest !== null && <div class="cp-task-meta cp-board-marks">{rest}</div>}
			{(list !== null || date !== null) && (
				<div class="cp-task-meta cp-board-foot">
					{list}
					{date}
				</div>
			)}
		</>
	);
}

/** One task in a card: the parent, or a nested subtask. Focusable; Alt+Arrow and the menu keys work on it. */
function BoardItem(props: CommonProps & {
	entry: ListEntry;
	isSub: boolean;
	/** In a windowed column, the column's item count and this item's 1-based position. */
	setSize?: number;
	posInSet?: number;
}) {
	const { host, state, ctx, entry, isSub } = props;
	const { task } = entry;
	const done = !isOpenEntry(entry);
	const itemRef = useRef<HTMLDivElement>(null);
	const { completing, justCompleted, toggle, animationEnded } = useCompleteToggle(host, task, entry.schedule, itemRef);

	const selected = task.id === props.selectedId;
	const open = () => props.onSelect(task.id);
	const menuFor = (el: HTMLElement) => taskMenu(host, task, entry.schedule, ctx.today, open, el);
	const onKeyDown = (e: TargetedKeyboardEvent<HTMLDivElement>) => {
		if (e.altKey) return;
		onItemKeyDown(e, host, { listSelector: ".cp-board-col-body", itemSelector: ".cp-board-item", toggle: () => toggle(task), open, menu: menuFor });
	};

	return (
		<div
			class={`cp-board-item${isSub ? " is-sub" : ""}${selected ? " is-selected" : ""}${done ? " is-completed" : ""}${completing ? " is-completing" : ""}${justCompleted ? " is-just-completed" : ""}${props.draggingId === task.id ? " is-dragging" : ""}${props.dropBeforeId === task.id ? " is-drop-before" : ""}`}
			role="option"
			aria-selected={selected}
			aria-setsize={props.setSize}
			aria-posinset={props.posInSet}
			tabIndex={0}
			data-task-id={task.id}
			ref={itemRef}
			onClick={open}
			onKeyDown={onKeyDown}
			onAnimationEnd={animationEnded}
			onContextMenu={(e) => {
				e.preventDefault();
				showRowMenu(host, e.currentTarget, e, menuFor(e.currentTarget));
			}}
		>
			<div class="cp-board-line">
				<TaskCheckbox done={done} title={task.title} tabIndex={-1} priority={task.priority} onToggle={() => toggle(task)} />
				<div class="cp-board-title">
					{entry.parentTitle !== null && <span class="cp-parent-prefix">{entry.parentTitle} › </span>}
					{task.title}
				</div>
			</div>
			<BoardMeta
				host={host}
				state={state}
				ctx={ctx}
				entry={entry}
				isSub={isSub}
				showCategory={props.showCategory && !isSub}
				subtasks={props.counts.get(task.id)}
				groupDay={props.groupDay}
			/>
		</div>
	);
}

type BoardCardProps = CommonProps & {
	card: BoardCardData;
	/** The end-of-list line for this card's subtasks. */
	dropEnd: boolean;
	/** In a windowed column, its item count (tasks and subtasks) and this card's task's 1-based position. */
	setSize?: number;
	posInSet?: number;
};

/** The card is the same when each of its items (the parent, then its subtasks) draws the same. */
function sameCard(a: BoardCardProps, b: BoardCardProps): boolean {
	if (
		a.host !== b.host ||
		a.showCategory !== b.showCategory ||
		a.onSelect !== b.onSelect ||
		a.dropEnd !== b.dropEnd ||
		a.groupDay !== b.groupDay ||
		a.setSize !== b.setSize ||
		a.posInSet !== b.posInSet ||
		!sameDay(a.ctx, b.ctx) ||
		a.card.subtasks.length !== b.card.subtasks.length
	) {
		return false;
	}
	const items = (p: BoardCardProps) => [p.card.entry, ...p.card.subtasks];
	const before = items(a);
	const after = items(b);
	return after.every((entry, i) => {
		const prev = before[i]!;
		const id = entry.task.id;
		return (
			sameEntry(prev, entry) &&
			(a.selectedId === id) === (b.selectedId === id) &&
			(a.draggingId === id) === (b.draggingId === id) &&
			(a.dropBeforeId === id) === (b.dropBeforeId === id) &&
			sameSubtasks(a.counts.get(id), b.counts.get(id)) &&
			sameLookups(a.state, b.state, entry.task) &&
			sameFocusTotal(a.state, b.state, entry.task) &&
			sameSyncMark(a.state, b.state, entry.task) &&
			sameMoves(a.state, b.state, entry.task)
		);
	});
}

/** A card: the task, and its nested subtasks under it. Skipped while `sameCard`. */
export const BoardCard = memoComponent(BoardCardView, sameCard);

function BoardCardView(props: BoardCardProps) {
	const { card } = props;
	const id = card.entry.task.id;
	const hasSubs = card.subtasks.length > 0;
	return (
		<div class={`cp-board-card${props.selectedId === id ? " is-selected" : ""}${hasSubs ? " has-subs" : ""}${props.draggingId === id ? " is-dragging" : ""}${props.dropEnd ? " is-drop-end" : ""}`} data-task-id={id}>
			<BoardItem {...props} entry={card.entry} isSub={false} posInSet={props.posInSet} />
			{hasSubs && (
				<div class="cp-board-subs">
					{card.subtasks.map((s, k) => (
						<BoardItem key={s.task.id} {...props} entry={s} isSub={true} posInSet={props.posInSet === undefined ? undefined : props.posInSet + 1 + k} />
					))}
				</div>
			)}
		</div>
	);
}
