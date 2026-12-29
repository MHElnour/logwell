import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { EDIT_TASK_LABEL } from "../app/TaskService";
import { groupDay, menuTasks } from "../app/views";
import { type MatrixGroup, QUADRANT_ORDER, matrixQuadrants, quadrantFlags } from "../domain/matrix";
import { type ListEntry, type Quadrant, type QueryContext, type TaskFilter, emptyFilter, quadrantOf } from "../domain/queries";
import type { SubtaskCount } from "../domain/tasks";
import type { ID, LocalDate } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { writeTask } from "./actions";
import { IconButton } from "./common";
import { entryKey } from "./format";
import { type Select, type Selection, useActiveMemo, useSelection, useSubtaskCounts, useUniqueId } from "./hooks";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { takeMoveKey, useMoveEvent } from "./moveKeys";
import { holdToggle } from "./rowItem";
import { MATRIX_MOVE_EVENT } from "./matrix/keys";
import { QUADRANT_INFO, QUADRANT_LIST, adjacentQuadrant } from "./matrix/quadrants";
import { useMatrixDrag } from "./matrix/useMatrixDrag";
import { DetailsPane } from "./TaskDetails";
import { useRowFocus } from "./rowFocus";
import { taskRowFor } from "./TaskRow";
import { type RowSet, TaskRows } from "./TaskRows";
import { CompletedGroup } from "./CompletedGroup";
import { useLingering } from "./useLingering";
import { ScopeMenuButton } from "./ViewMenu";
import { VIRTUAL_THRESHOLD, virtualHandle } from "./virtual";
import { useScrollAnchor } from "./VirtualRows";
import { onWindowedListKeyDown } from "./virtualKeys";

// The Eisenhower matrix section. The layout comes from src/domain/matrix.ts;
// this file draws it and offers the moves: the context menu (actions.ts), the keys 1-4 and
// Alt+Arrow on a focused card, and dragging a card onto a quadrant. Every move is one
// TaskService.update on the same task ID.

export interface MatrixSectionState extends Selection {
	/** Set by the view menu: lists, tags and "Show completed" (status "all", the default). */
	filter: TaskFilter;
	/** Whether each quadrant's Completed group is expanded; kept for the session. */
	completedOpen: Partial<Record<Quadrant, boolean>>;
}

export function initialMatrixState(): MatrixSectionState {
	return { filter: emptyFilter("all"), selectedId: null, selectedDay: null, completedOpen: {} };
}

const NO_GROUPS: Record<Quadrant, MatrixGroup[]> = { "urgent-important": [], important: [], urgent: [], neither: [] };
const LABEL = new Map(QUADRANT_LIST.map((q) => [q.id, q.title]));

/** What scrolls a quadrant, and what scrolls instead in a narrow pane, where the quadrants show in full. */
const QUADRANT_SCROLLER = ".cp-matrix-q-body";
const SECTION_SCROLLER = ".cp-matrix-main";

/** The open tasks of a quadrant: every group but the Completed one. */
const openCountOf = (groups: MatrixGroup[]) => groups.reduce((n, g) => (g.id === "completed" ? n : n + g.entries.length), 0);

/** A quadrant with more open tasks than the threshold draws only the cards near its view. */
const isWindowed = (groups: MatrixGroup[]) => openCountOf(groups) > VIRTUAL_THRESHOLD;

/** Moves a task to a quadrant; true when a change was written. A move to the current one writes nothing. */
async function moveToQuadrant(host: UiHost, id: ID, to: Quadrant): Promise<boolean> {
	const task = host.app.store.state.tasks.get(id);
	if (task === undefined || quadrantOf(task) === to) return false;
	return (await writeTask(host, task, quadrantFlags(to))) === "changed";
}

export function MatrixSection(props: {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	ui: MatrixSectionState;
	/** Functional, so several quick changes each build on the latest state. */
	setUi: (update: (s: MatrixSectionState) => MatrixSectionState) => void;
	/** True while the section is shown. */
	visible: boolean;
	sidebarToggle?: ComponentChildren;
}) {
	const { host, state, ctx, ui, setUi } = props;
	const baseId = useUniqueId("cp-matrix");
	const gridRef = useRef<HTMLDivElement>(null);
	// The card to focus once the re-render put it in its new quadrant. A ref, never the event
	// target: that element is gone after the move. `q` is where the user sent it, so a quick second
	// key press builds on the first.
	const pending = useRef<{ id: ID; q: Quadrant } | null>(null);
	const [announcement, setAnnouncement] = useState("");

	// A task completed a moment ago stays in its date group until its check animation ends.
	const held = useLingering(host.app.store, state.tasks, props.visible);
	// The view menu's tasks from the task index: with a list or tag chosen only theirs are read, with "Show completed"
	// off only the open ones (when they are at most half of all tasks). Every task is shown by default, so then every
	// task is read.
	const index = host.app.tasks.lists;
	const quadrants = useActiveMemo(
		props.visible,
		() => matrixQuadrants(menuTasks(state, ctx, ui.filter, { index }), state.tasks, ctx, held),
		[index, state.tasks, state.occurrenceRecords, state.occurrenceOverrides, ui.filter, ctx.today, ctx.zone, ctx.weekStart, held],
		NO_GROUPS,
	);
	const counts = useSubtaskCounts(host, state.tasks, props.visible);

	const { select, selectedDay } = useSelection(host, ui, setUi);

	const filterKey = JSON.stringify(ui.filter);
	// For the whole section and before the focus moves: in a narrow pane the quadrants share its scroller.
	useScrollAnchor([quadrants], () => {
		const main = gridRef.current?.closest<HTMLElement>(SECTION_SCROLLER) ?? null;
		return main === null ? [] : [...main.querySelectorAll<HTMLElement>(QUADRANT_SCROLLER), main];
	}, filterKey);

	useLayoutEffect(() => {
		// The page was left before the move was drawn: the card must not take the focus when it is shown again.
		if (!props.visible) pending.current = null;
		const p = pending.current;
		if (p === null) return;
		const quadrant = gridRef.current?.querySelector<HTMLElement>(`[data-quadrant="${p.q}"]`);
		if (quadrant == null) return;
		const card = quadrant.querySelector<HTMLElement>(`[data-task-id="${p.id}"]`);
		if (card !== null) {
			pending.current = null;
			card.focus();
			return;
		}
		// In a long quadrant the card may be there but not drawn: its listbox draws it, then focuses it.
		const key = entryKey({ task: { id: p.id }, occurrence: null });
		for (const box of quadrant.querySelectorAll(".cp-task-rows")) {
			const handle = virtualHandle(box);
			const index = handle?.indexOfKey(key) ?? -1;
			if (handle === undefined || index < 0) continue;
			pending.current = null;
			handle.focusIndex(index);
			return;
		}
		const task = state.tasks.get(p.id);
		// Not moved yet: a render before the write landed.
		if (task !== undefined && quadrantOf(task) !== p.q) return;
		// Moved, but in no listbox. It must not take the focus when it shows up later, and the focus must not end on
		// nothing: it goes to the Completed group that is closed or shows only its first rows, or, with "Show
		// completed" off (completed and moved at once), to the quadrant's + button.
		pending.current = null;
		if (task === undefined) return;
		const next = quadrant.querySelector<HTMLElement>(".cp-completed-toggle") ?? quadrant.querySelector<HTMLElement>(".cp-matrix-q-add");
		if (next === null) return;
		holdToggle(next);
		next.focus();
	});

	// After the effect above, which takes the focus along with a card a key moved.
	useRowFocus({ root: () => gridRef.current, controls: [".cp-matrix-q-add"] });

	const moveFromKeyboard = (id: ID, to: Quadrant) => {
		pending.current = { id, q: to };
		// Clear first: the same message twice in a row is only announced when the text changes in between.
		setAnnouncement("");
		void moveToQuadrant(host, id, to).then((moved) => {
			if (moved) setAnnouncement(`Moved to ${LABEL.get(to) ?? to}`);
			else if (pending.current?.id === id && pending.current.q === to) pending.current = null;
		});
	};

	/** The keys 1-4 and Alt+Arrow on a card; true when the key was a move key (even a no-op one). */
	const keyMove = (row: HTMLElement, key: string, alt: boolean): boolean => {
		const id = row.dataset.taskId;
		const task = id === undefined ? undefined : host.app.store.state.tasks.get(id);
		if (id === undefined || task === undefined) return false;
		const p = pending.current;
		const current = p !== null && p.id === id ? p.q : quadrantOf(task);
		let to: Quadrant | null = null;
		if (!alt && key >= "1" && key <= "4") {
			to = QUADRANT_ORDER[Number(key) - 1] ?? null;
		} else if (alt && (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")) {
			to = adjacentQuadrant(current, key, QUADRANT_ORDER);
		} else {
			return false;
		}
		if (to !== null && to !== current) moveFromKeyboard(id, to);
		return true;
	};

	const onKeyDownCapture = (e: KeyboardEvent) => takeMoveKey(e, "cp-task-row", (row) => keyMove(row, e.key, e.altKey));

	// Alt+Arrow arrives as an event from the view's Scope (see matrix/keys.ts); the matrix consumes every one.
	useMoveEvent(gridRef, MATRIX_MOVE_EVENT, ".cp-task-row", (row, key) => {
		keyMove(row, key, true);
		return true;
	});

	const drag = useMatrixDrag({
		grid: () => gridRef.current,
		quadrantOfTask: (id) => {
			const t = host.app.store.state.tasks.get(id);
			return t === undefined ? null : quadrantOf(t);
		},
		onDrop: (id, to) => {
			const title = host.app.store.state.tasks.get(id)?.title ?? "Task";
			const mark = host.app.store.undoMark();
			void moveToQuadrant(host, id, to).then((moved) => {
				if (moved) host.notifyUndo(`Moved "${title}" to ${LABEL.get(to) ?? to}.`, EDIT_TASK_LABEL, mark);
			});
		},
	});

	return (
		<div class={`cp-matrix${ui.selectedId !== null ? " has-details" : ""}`}>
			<div class="cp-matrix-main">
				<header class="cp-main-header cp-matrix-header">
					{props.sidebarToggle}
					<h2 class="cp-main-title">Eisenhower matrix</h2>
						<ScopeMenuButton host={host} visible={props.visible} filter={ui.filter} onChange={(update) => setUi((s) => ({ ...s, filter: update(s.filter) }))} />
				</header>
				<div
					class={`cp-matrix-grid${drag.draggingId !== null ? " is-dragging-card" : ""}`}
					ref={gridRef}
					onKeyDownCapture={onKeyDownCapture}
					onPointerDown={drag.onPointerDown}
				>
					{QUADRANT_ORDER.map((q) => (
						<QuadrantCard
							key={q}
							host={host}
							state={state}
							ctx={ctx}
							quadrant={q}
							groups={quadrants[q]}
							idBase={`${baseId}-${q}`}
							selectedId={ui.selectedId}
							selectedDay={selectedDay}
							counts={counts}
							onSelect={select}
							draggingId={drag.draggingId}
							isDropTarget={drag.overQuadrant === q}
							completedResetKey={filterKey}
							completedOpen={ui.completedOpen[q] === true}
							onToggleCompleted={() => setUi((s) => ({ ...s, completedOpen: { ...s.completedOpen, [q]: s.completedOpen[q] !== true } }))}
						/>
					))}
				</div>
				<span class="cp-sr-only" role="status" aria-live="polite">
					{announcement}
				</span>
			</div>
			<DetailsPane host={host} state={state} ctx={ctx} selectedId={ui.selectedId} selectedDay={selectedDay} onSelect={select} />
		</div>
	);
}

function QuadrantCard(props: {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	quadrant: Quadrant;
	groups: MatrixGroup[];
	idBase: string;
	selectedId: ID | null;
	selectedDay: LocalDate | null;
	counts: ReadonlyMap<ID, SubtaskCount>;
	onSelect: Select;
	draggingId: ID | null;
	isDropTarget: boolean;
	completedOpen: boolean;
	onToggleCompleted: () => void;
	/** The matrix filter; a change starts the Completed group's paging again. */
	completedResetKey: string;
}) {
	const { host, quadrant, groups, idBase } = props;
	const info = QUADRANT_INFO[quadrant];
	const titleId = `${idBase}-title`;
	const windowed = isWindowed(groups);
	return (
		<section class={`cp-matrix-q ${info.cls}${props.isDropTarget ? " is-drop-target" : ""}`} data-quadrant={quadrant} aria-labelledby={titleId}>
			<div class="cp-matrix-q-head">
				<span class="cp-q-badge" aria-hidden="true">
					{info.numeral}
				</span>
				<div class="cp-matrix-q-heading">
					<span class="cp-matrix-q-title" id={titleId}>
						{info.title}
					</span>
					<span class="cp-matrix-q-sub">{info.subtitle}</span>
				</div>
				<span class="cp-matrix-q-count">{openCountOf(groups)}</span>
				<IconButton
					host={host}
					icon={ICON.add}
					label={info.addLabel}
					cls="cp-matrix-q-add"
					onClick={() => host.quickAdd(quadrantFlags(quadrant))}
				/>
			</div>
			<div class="cp-matrix-q-body">
				{groups.length === 0 ? (
					<p class="cp-matrix-q-empty">No tasks</p>
				) : (
					<div
						class="cp-task-list cp-matrix-q-list"
						role="group"
						aria-labelledby={titleId}
						onKeyDownCapture={windowed ? (e) => onWindowedListKeyDown(e, e.currentTarget) : undefined}
					>
						{groups.map((g, i) => {
							const day = groupDay({ key: g.id, date: null }, props.ctx.today);
							const row = (entry: ListEntry, set?: RowSet) =>
								taskRowFor(props, props.counts, entry, true, { showMatrix: false, dragging: entry.task.id === props.draggingId, groupDay: day, ...set });
							if (g.id === "completed") {
								return (
									<CompletedGroup
										key={g.id}
										host={host}
										resetKey={props.completedResetKey}
										idBase={idBase}
										entries={g.entries}
										open={props.completedOpen}
										onToggle={props.onToggleCompleted}
										renderRow={(entry) => row(entry)}
										cls="cp-matrix-group is-completed"
									/>
								);
							}
							const headingId = `${idBase}-group-${g.id}`;
							return (
								<div class={`cp-task-group cp-matrix-group is-${g.id}`} key={g.id} role="group" aria-labelledby={headingId}>
									<div class={`cp-matrix-group-label${g.tone === undefined ? "" : ` is-${g.tone}`}`} id={headingId}>
										{g.label}
									</div>
									<TaskRows
										entries={g.entries}
										labelledBy={headingId}
										windowed={windowed}
										scroller={QUADRANT_SCROLLER}
										outerScroller={SECTION_SCROLLER}
										draggingId={props.draggingId}
										// The Completed toggle is a control, so the rows before it end there.
										joined={{ before: i > 0, after: i < groups.length - 1 && groups[i + 1]!.id !== "completed" }}
										renderRow={row}
									/>
								</div>
							);
						})}
					</div>
				)}
			</div>
		</section>
	);
}
