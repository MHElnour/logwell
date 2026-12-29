import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type CalendarTasks, type ViewGroup, calendarTasks, unscheduledRows } from "../app/views";
import { type CalendarContext, monthGrid, weekDays } from "../domain/calendar";
import { type ListEntry, type QueryContext, type TaskFilter, emptyFilter } from "../domain/queries";
import { minuteInstant } from "../domain/time";
import { indexOccurrenceRecords } from "../domain/recurrence";
import { isUnscheduled } from "../domain/tasks";
import type { LocalDate, Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { CalendarHeader } from "./calendar/CalendarHeader";
import { useCalDnd } from "./calendar/dnd";
import { MonthView } from "./calendar/MonthView";
import { WeekView } from "./calendar/WeekView";
import { type CalendarMode, monthTitle, shiftAnchor, weekTitle } from "./calendar/format";
import { IconButton } from "./common";
import { type Selection, useActiveMemo, useSelection, useSubtaskCounts, useUniqueId } from "./hooks";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { DetailsPane } from "./TaskDetails";
import { useRowFocus } from "./rowFocus";
import { TaskList } from "./TaskList";
import { ScopeMenuButton } from "./ViewMenu";

// The calendar section. The layout comes from src/domain/calendar.ts; this file only
// feeds it the filtered tasks and draws the result. Nothing here keeps a copy of task data: an
// edit made in the details pane changes the store and the next render moves the entry.

export interface CalendarSectionState extends Selection {
	mode: CalendarMode;
	/** Any date in the visible week or month. */
	anchor: LocalDate;
	/** Set by the view menu: lists, tags and "Show completed" (status "all"); the default status is "open". */
	filter: TaskFilter;
	unscheduledOpen: boolean;
	/** The week's all-day row shows every entry instead of three per day. Kept here so it survives section switches. */
	allDayExpanded: boolean;
}

export function initialCalendarState(today: LocalDate): CalendarSectionState {
	return { mode: "week", anchor: today, filter: emptyFilter("open"), selectedId: null, selectedDay: null, unscheduledOpen: false, allDayExpanded: false };
}

/**
 * The current instant to the minute. Read on every render while the section is shown, so any
 * re-render sees the clock; the timers only make sure one happens on every minute boundary for the
 * now line and "past". A hidden section keeps its last value and runs no timer: nobody sees it, and
 * becoming visible re-renders, which reads the clock again (the immediate update on resume).
 */
function useNowIso(host: UiHost, visible: boolean): string {
	const [, setTick] = useState(0);
	const last = useRef<string | null>(null);
	useEffect(() => {
		if (!visible) return;
		const bump = () => setTick((n) => n + 1);
		let interval: number | undefined;
		// Align to the next minute boundary, then tick every 60 s.
		const first = window.setTimeout(
			() => {
				bump();
				interval = window.setInterval(bump, 60_000);
			},
			60_000 - (host.app.clock.now().getTime() % 60_000),
		);
		return () => {
			window.clearTimeout(first);
			if (interval !== undefined) window.clearInterval(interval);
		};
	}, [host, visible]);
	if (visible || last.current === null) last.current = minuteInstant(host.app.clock);
	return last.current;
}

const NO_TASKS: CalendarTasks = { dated: [], unscheduledCount: undefined };
const NO_ENTRIES: ListEntry[] = [];

export function CalendarSection(props: {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	ui: CalendarSectionState;
	/** Functional, so several quick clicks each build on the latest state. */
	setUi: (update: (s: CalendarSectionState) => CalendarSectionState) => void;
	/** True while the section is shown (a hidden one cannot scroll). */
	visible: boolean;
	sidebarToggle?: ComponentChildren;
}) {
	const { host, state, ctx, ui, setUi } = props;
	const nowIso = useNowIso(host, props.visible);
	const weekStart = host.settings().weekStart;
	// The occurrence records, indexed by task, let the projection place a series' occurrences.
	const records = useActiveMemo(props.visible, () => indexOccurrenceRecords(state.occurrenceRecords), [state.occurrenceRecords], new Map());
	// So do its moved dates and the notes of its days: a day with a note always shows.
	const overrides = useActiveMemo(props.visible, () => indexOccurrenceRecords(state.occurrenceOverrides), [state.occurrenceOverrides], new Map());
	const calCtx: CalendarContext = useActiveMemo(
		props.visible,
		() => ({ zone: ctx.zone, today: ctx.today, now: nowIso, weekStart, records, overrides, movesOf: ctx.movesOf, note: ctx.note }),
		[ctx.zone, ctx.today, nowIso, weekStart, records, overrides, ctx.movesOf, ctx.note],
		{ zone: ctx.zone, today: ctx.today, now: nowIso, weekStart, records, overrides, movesOf: ctx.movesOf, note: ctx.note },
	);
	// Only the open Unscheduled drawer lists tasks with a subtask count.
	const subtaskCounts = useSubtaskCounts(host, state.tasks, props.visible && ui.unscheduledOpen);
	const titleId = useUniqueId("cp-cal-title");
	const unscheduledTitleId = useUniqueId("cp-cal-unscheduled-title");
	const scrollMemo = useRef<number | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const toggleRef = useRef<HTMLButtonElement>(null);
	const dnd = useCalDnd(host, calCtx, () => rootRef.current);
	// The rows of the Unscheduled drawer.
	useRowFocus({ root: () => rootRef.current, controls: [".cp-cal-unscheduled-close"] });
	
	// Below 1200 px the drawers float; they start under the header so its controls (the Unscheduled
	// toggle) are never covered. The header's height changes when it wraps, so follow it.
	useLayoutEffect(() => {
		const root = rootRef.current;
		const header = root?.querySelector<HTMLElement>(".cp-cal-header");
		if (root === null || root === undefined || header === null || header === undefined) return;
		const measure = () => root.style.setProperty("--cp-cal-drawer-top", `${header.offsetTop + header.offsetHeight}px`);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(header);
		observer.observe(root);
		return () => observer.disconnect();
	}, []);

	// The store holds live tasks only (the trash is separate); the view menu narrows them. The grid places the task
	// index's dated tasks, and the Unscheduled count comes from the index too (`calendarTasks`), not from every task.
	// Only while shown: a hidden calendar must not filter thousands of tasks on every store change.
	const index = host.app.tasks.lists;
	const cal = useActiveMemo<CalendarTasks>(
		props.visible,
		// An open drawer counts its rows: the count is not read twice.
		() => calendarTasks(state, ctx, ui.filter, index, { count: !ui.unscheduledOpen }),
		// The filter reads the effective schedule: completing or skipping an occurrence changes no task, only its records.
		[index, state.tasks, state.occurrenceRecords, state.occurrenceOverrides, ui.filter, ctx.today, ctx.zone, ctx.weekStart, ui.unscheduledOpen],
		NO_TASKS,
	);
	const tasks: readonly Task[] = cal.dated;
	const days = useMemo(() => (ui.mode === "week" ? weekDays(ui.anchor, weekStart) : []), [ui.mode, ui.anchor, weekStart]);
	const grid = useMemo(() => (ui.mode === "month" ? monthGrid(ui.anchor, weekStart) : []), [ui.mode, ui.anchor, weekStart]);

	// Open tasks without a schedule, narrowed by the same menu. The header shows how many; the rows are read, sorted and
	// made only while the drawer is open.
	const unscheduled = useActiveMemo<ListEntry[]>(
		props.visible && ui.unscheduledOpen,
		() => unscheduledRows(state, ctx, ui.filter, index),
		[index, state.tasks, state.occurrenceRecords, state.occurrenceOverrides, ui.filter, ctx.today, ctx.zone, ctx.weekStart],
		NO_ENTRIES,
	);

	const { select, selectedDay } = useSelection(host, ui, setUi);
	const openWeek = (date: LocalDate) => setUi((s) => ({ ...s, mode: "week", anchor: date }));

	const title = ui.mode === "week" ? weekTitle(days) : monthTitle(ui.anchor);
	const groups: ViewGroup[] = [{ key: "all", date: null, entries: unscheduled }];
	
	const closeUnscheduled = () => {
		setUi((s) => ({ ...s, unscheduledOpen: false }));
		// The toggle never unmounts, so focus can move there right away.
		toggleRef.current?.focus();
	};

	return (
		<div ref={rootRef} class={`cp-calendar${ui.selectedId !== null ? " has-details" : ""}${dnd.dragging !== null ? " is-dragging" : ""}`}>
			<div class="cp-cal-main">
				<CalendarHeader
					host={host}
					title={title}
					titleId={titleId}
					mode={ui.mode}
					onMode={(mode) => setUi((s) => ({ ...s, mode }))}
					onStep={(step) => setUi((s) => ({ ...s, anchor: shiftAnchor(s.anchor, s.mode, step, ctx.today) }))}
					onToday={() => setUi((s) => ({ ...s, anchor: ctx.today }))}
					unscheduledOpen={ui.unscheduledOpen}
					unscheduledCount={cal.unscheduledCount ?? unscheduled.length}
					onToggleUnscheduled={() => setUi((s) => ({ ...s, unscheduledOpen: !s.unscheduledOpen }))}
					toggleRef={toggleRef}
					viewMenu={<ScopeMenuButton host={host} visible={props.visible} filter={ui.filter} onChange={(update) => setUi((s) => ({ ...s, filter: update(s.filter) }))} />}
					sidebarToggle={props.sidebarToggle}
				/>
				<div class="cp-cal-content">
					{ui.mode === "week" ? (
						<WeekView
							host={host}
							state={state}
							tasks={tasks}
							days={days}
							ctx={calCtx}
							labelId={titleId}
							selectedId={ui.selectedId}
							selectedDay={selectedDay}
							onSelect={select}
							visible={props.visible}
							scrollMemo={scrollMemo}
							allDayExpanded={ui.allDayExpanded}
							onAllDayExpanded={(allDayExpanded) => setUi((s) => ({ ...s, allDayExpanded }))}
							dnd={dnd}
						/>
					) : (
						<MonthView
							host={host}
							state={state}
							tasks={tasks}
							grid={grid}
							month={ui.anchor.slice(0, 7)}
							ctx={calCtx}
							labelId={titleId}
							selectedId={ui.selectedId}
							selectedDay={selectedDay}
							onSelect={select}
							onOpenWeek={openWeek}
							dnd={dnd}
						/>
					)}
				</div>
			</div>
			{ui.unscheduledOpen && (
				<aside
					class="cp-cal-unscheduled"
					aria-labelledby={unscheduledTitleId}
					// A press on its text or a gap gives it the focus, so that Escape goes on working.
					tabIndex={-1}
					onPointerDown={(e) => {
						// A row of the drawer drags onto the grid. Controls inside a row (the checkbox) keep their click.
						const target = e.target as HTMLElement;
						const row = target.closest<HTMLElement>(".cp-task-row");
						if (row === null || target.closest("button, input, a") !== null) return;
						const task = state.tasks.get(row.getAttribute("data-task-id") ?? "");
						if (task === undefined || !isUnscheduled(task)) return;
						dnd.start(e, row, { kind: "drawer", task });
					}}
					onKeyDown={(e) => {
						// Escape closes only the drawer: the key must not reach Obsidian's handlers.
						if (e.key === "Escape" && !e.isComposing) {
							e.preventDefault();
							e.stopPropagation();
							closeUnscheduled();
						}
					}}
				>
					<div class="cp-cal-unscheduled-head">
						<h3 class="cp-cal-unscheduled-title" id={unscheduledTitleId}>
							Unscheduled
						</h3>
						<IconButton host={host} icon={ICON.close} label="Close unscheduled tasks" cls="cp-cal-unscheduled-close" onClick={closeUnscheduled} />
					</div>
					<TaskList
						host={host}
						state={state}
						groups={groups}
						ctx={ctx}
						selectedId={ui.selectedId}
						selectedDay={selectedDay}
						showCategory={true}
						emptyText="No unscheduled tasks."
						label="Unscheduled tasks"
						subtaskCounts={subtaskCounts}
						onSelect={select}
						// Above VIRTUAL_THRESHOLD rows the drawer, its own scroller, draws only the rows near its viewport (#66).
						virtualize={true}
						view={JSON.stringify(ui.filter)}
						scroller=".cp-cal-unscheduled"
					/>
				</aside>
			)}
			<DetailsPane host={host} state={state} ctx={ctx} selectedId={ui.selectedId} selectedDay={selectedDay} onSelect={select} />
		</div>
	);
}
