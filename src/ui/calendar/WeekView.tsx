import type { MutableRef } from "preact/hooks";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type CalendarContext, type DayHours, type DayItem, type DrawnBlock, type FoldedWindow, type TimedSegment, dayItems, layoutWeek } from "../../domain/calendar";
import { plural } from "../../domain/text";
import { pad2 } from "../../domain/time";
import type { ID, LocalDate, Task } from "../../domain/types";
import type { DbData } from "../../persistence/schema";
import { useUniqueId } from "../hooks";
import type { UiHost } from "../host";
import { isFocusLost } from "../popoverKeys";
import type { CalDnd } from "./dnd";
import { EntryButton, EntryMark, EntryTitle, describeAllDay, describeTimed, dropClass, isDragged, isSelectedEntry, timedKey } from "./entries";
import { fmtDay, fmtDom, fmtDow } from "./format";
import { FoldedTasks } from "./FoldedTasks";
import { ALLDAY_LIMIT, NARROW_DAY_PX, SHORT_BLOCK_MIN, initialScrollTop, nowMinutes } from "./geometry";

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** The overlay of a skipped or repeated hour, placed by minute like a block. */
function HourMark({ day, hours }: { day: LocalDate; hours: DayHours | undefined }) {
	if (hours === undefined) return null;
	return (
		<>
			{hours.skipped !== null && (
				<div
					class="cp-cal-skipped"
					data-date={day}
					style={{ "--cp-start": String(hours.skipped.startMin), "--cp-len": String(hours.skipped.endMin - hours.skipped.startMin) }}
				>
					<span class="cp-sr-only">Skipped (daylight saving)</span>
				</div>
			)}
			{hours.repeated !== null && (
				<div
					class="cp-cal-repeated"
					data-date={day}
					style={{ "--cp-start": String(hours.repeated.startMin), "--cp-len": String(hours.repeated.endMin - hours.repeated.startMin) }}
				>
					<span class="cp-cal-repeated-mark" aria-hidden="true">
						×2
					</span>
					<span class="cp-sr-only">Repeated hour</span>
				</div>
			)}
		</>
	);
}

/** Either half of a block that runs past midnight: resizing it would cut the task at the day end, so it has no handle. */
const crossesMidnight = (seg: TimedSegment) => seg.continued || seg.endMin - seg.startMin < seg.durationMin;

type WeekItems = ReadonlyMap<LocalDate, DayItem[]>;
const NO_ITEMS: WeekItems = new Map();

/** The elements of a day's items, in the same order. */
const itemElements = (column: Element) => [...column.children].filter((el) => el.matches(".cp-cal-entry, .cp-cal-folded"));

/**
 * Keeps the focus on a task when its block folds, or its "+k" goes because everything is drawn: the "+k" that now holds
 * it gets the focus, or its block. Of the tasks of a "+k", the selected one counts, else the first.
 */
function useItemFocus(grid: HTMLElement | null, items: WeekItems, selectedId: ID | null): void {
	const drawn = useRef(items);
	// Read while the page still shows the last render, before its elements change.
	const active = grid?.ownerDocument.activeElement;
	const column = active?.closest<HTMLElement>(".cp-cal-daycol");
	let held: { el: Element; column: HTMLElement; item: DayItem | undefined } | null = null;
	if (active != null && column != null && grid!.contains(column)) {
		const at = itemElements(column).findIndex((el) => el.contains(active));
		if (at !== -1) held = { el: itemElements(column)[at]!, column, item: drawn.current.get(column.dataset.date!)?.[at] };
	}
	drawn.current = items;
	useLayoutEffect(() => {
		if (held?.item === undefined || held.el.isConnected || !isFocusLost(held.el.ownerDocument)) return;
		const { item, column } = held;
		const key = timedKey("folded" in item ? (item.folded.find((s) => s.task.id === selectedId) ?? item.folded[0]!) : item.segment);
		const at = (items.get(column.dataset.date!) ?? []).findIndex((i) => ("folded" in i ? i.folded : [i.segment]).some((s) => timedKey(s) === key));
		const el = itemElements(column)[at] as HTMLElement | undefined;
		(el?.querySelector<HTMLElement>(".cp-cal-folded-button") ?? el)?.focus({ preventScroll: true });
	}, [items]);
}

/** The week grid. All geometry comes from layoutWeek; nothing is recomputed here. */
export function WeekView(props: {
	host: UiHost;
	state: DbData;
	/** Already filtered by the filter bar. */
	tasks: readonly Task[];
	days: LocalDate[];
	ctx: CalendarContext;
	labelId: string;
	selectedId: ID | null;
	selectedDay: LocalDate | null;
	onSelect: (id: ID, day?: LocalDate) => void;
	/** True while the section is shown: a hidden section cannot scroll. */
	visible: boolean;
	/** The grid's scroll offset, kept by the section across mode and section switches. */
	scrollMemo: MutableRef<number | null>;
	/** The all-day row shows every entry (true) or at most three per day (false). */
	allDayExpanded: boolean;
	onAllDayExpanded: (expanded: boolean) => void;
	/** Drag and drop state; the ghost and the drop targets are drawn here. */
	dnd: CalDnd;
}) {
	const { host, state, days, ctx, dnd } = props;
	const ghost = dnd.ghost;
	const base = useUniqueId("cp-cal-week");
	const alldayLabelId = `${base}-allday`;
	const layout = useMemo(() => layoutWeek(props.tasks, days, ctx), [props.tasks, days, ctx]);
	const todayVisible = days.includes(ctx.today);
	const nowMin = nowMinutes(ctx.now, ctx.zone);

	const scrollerRef = useRef<HTMLDivElement>(null);
	/** Whether the days are narrow; null until the week shows for the first time. */
	const [isNarrow, setNarrow] = useState<boolean | null>(null);
	useLayoutEffect(() => {
		const el = scrollerRef.current;
		if (el === null || !props.visible) return;
		const top = props.scrollMemo.current ?? initialScrollTop(nowMin, todayVisible);
		props.scrollMemo.current = top;
		el.scrollTop = top;
		// Read after the scroll offset, which made the browser lay out the page. In a view that is not shown the days have
		// no width: the last one counts.
		const measure = () => {
			const width = el.querySelector(".cp-cal-daycol")?.getBoundingClientRect().width ?? 0;
			setNarrow((known) => (width > 0 ? width < NARROW_DAY_PX : (known ?? false)));
		};
		measure();
		const win = el.ownerDocument.defaultView;
		const sizes = typeof win?.ResizeObserver === "function" ? new win.ResizeObserver(measure) : null;
		sizes?.observe(el);
		return () => sizes?.disconnect();
	}, [props.visible]);

	// What is drawn stays during a drag: the dragged block could fold, which would end it.
	const drawnNarrow = useRef(isNarrow);
	if (dnd.dragging === null || drawnNarrow.current === null) drawnNarrow.current = isNarrow;
	const form = drawnNarrow.current;
	// Until the width is known the days are empty: that is settled before the first paint, so no block is drawn twice.
	const items = useMemo<WeekItems>(() => (form === null ? NO_ITEMS : new Map(days.map((date) => [date, dayItems(layout.groups.get(date) ?? [], form)]))), [days, layout, form]);
	useItemFocus(scrollerRef.current, items, props.selectedId);

	const onScroll = () => {
		const el = scrollerRef.current;
		// A hidden section reports a zero offset; only a shown one is remembered.
		if (el !== null && props.visible) props.scrollMemo.current = el.scrollTop;
	};

	// Expanding or collapsing removes the control that was clicked; focus goes to its counterpart in
	// the same day so a keyboard user stays where they were. Held in a ref, not read from the event.
	const focusAfter = useRef<LocalDate | null>(null);
	useLayoutEffect(() => {
		const date = focusAfter.current;
		focusAfter.current = null;
		if (date === null) return;
		const cls = props.allDayExpanded ? "cp-cal-allday-less" : "cp-cal-allday-more";
		scrollerRef.current?.querySelector<HTMLElement>(`.cp-cal-allday-cell[data-date="${date}"] .${cls}`)?.focus();
	}, [props.allDayExpanded]);
	const setExpanded = (date: LocalDate, expanded: boolean) => {
		focusAfter.current = date;
		props.onAllDayExpanded(expanded);
	};

	const colorOf = (task: Task) => state.categories.get(task.categoryId)?.color;
	const headId = (date: LocalDate) => `${base}-head-${date}`;

	const block = ({ segment: seg, columns, isCrowded }: DrawnBlock) => {
		const view = describeTimed(seg, ctx);
		const { task } = seg;
		return (
			<EntryButton
				key={view.key}
				view={view}
				listColor={colorOf(seg.task)}
				selected={isSelectedEntry(view, props.selectedId, props.selectedDay)}
				extraClass={[...(seg.endMin - seg.startMin < SHORT_BLOCK_MIN ? ["is-short"] : []), ...(isCrowded ? ["is-crowded"] : [])].join(" ") || undefined}
				style={{
					"--cp-start": String(seg.startMin),
					"--cp-len": String(seg.endMin - seg.startMin),
					"--cp-col": String(seg.column),
					"--cp-cols": String(columns),
				}}
				onSelect={props.onSelect}
				dragging={isDragged(dnd.dragging, seg)}
				// An occurrence is not resized: the length belongs to every date of the task.
				onDragStart={view.movable ? (e, el) => dnd.start(e, el, { kind: "timed", task, day: seg.day, seg }) : undefined}
				onResizeStart={view.repeat || crossesMidnight(seg) ? undefined : (e, el) => dnd.start(e, el, { kind: "resize", task, seg })}
			>
				<EntryMark host={host} view={view} />
				<EntryTitle host={host} view={view} />
				{seg.noDuration ? <span class="cp-cal-noduration">no duration</span> : <span class="cp-cal-entry-time">{view.range}</span>}
			</EntryButton>
		);
	};

	const foldedTasks = (fold: FoldedWindow) => (
		<FoldedTasks
			key={`folded-${fold.startMin}`}
			host={host}
			fold={fold}
			ctx={ctx}
			colorOf={colorOf}
			selectedId={props.selectedId}
			selectedDay={props.selectedDay}
			onSelect={props.onSelect}
		/>
	);

	/** One all-day cell: at most ALLDAY_LIMIT entries while collapsed, then "+k more". */
	const allDayCell = (date: LocalDate) => {
		const all = layout.allDay.get(date) ?? [];
		const hidden = props.allDayExpanded ? 0 : Math.max(0, all.length - ALLDAY_LIMIT);
		const shown = hidden > 0 ? all.slice(0, ALLDAY_LIMIT) : all;
		return (
			<>
				{shown.map((e) => {
					const view = describeAllDay(e, ctx);
					return (
						<EntryButton
							key={view.key}
							view={view}
							listColor={colorOf(e.task)}
							selected={isSelectedEntry(view, props.selectedId, props.selectedDay)}
							onSelect={props.onSelect}
							dragging={isDragged(dnd.dragging, e)}
							onDragStart={view.movable ? (ev, el) => dnd.start(ev, el, { kind: "allday", task: e.task, day: e.day }) : undefined}
						>
							<EntryMark host={host} view={view} />
							<EntryTitle host={host} view={view} />
						</EntryButton>
					);
				})}
				{hidden > 0 && (
					<button
						type="button"
						class="cp-cal-allday-more"
						aria-label={`Show ${plural(hidden, "more all-day item")}`}
						aria-expanded="false"
						onClick={() => setExpanded(date, true)}
					>
						+{hidden} more
					</button>
				)}
				{props.allDayExpanded && all.length > ALLDAY_LIMIT && (
					<button type="button" class="cp-cal-allday-less" aria-expanded="true" onClick={() => setExpanded(date, false)}>
						Show less
					</button>
				)}
			</>
		);
	};

	return (
		<div class="cp-cal-week" role="group" aria-labelledby={props.labelId}>
			<div class="cp-cal-scroller" ref={scrollerRef} onScroll={onScroll}>
				<div class="cp-cal-week-inner">
					<div class="cp-cal-sticky">
						<div class="cp-cal-head-row">
							<div class="cp-cal-gutter-cell" aria-hidden="true" />
							{days.map((date) => (
								<div key={date} class={`cp-cal-dayhead${date === ctx.today ? " is-today" : ""}`} data-date={date}>
									<span class="cp-cal-dow" aria-hidden="true">
										{fmtDow(date)}
									</span>
									<span class="cp-cal-dom" aria-hidden="true">
										{fmtDom(date)}
									</span>
									<span class="cp-sr-only" id={headId(date)}>
										{fmtDay(date)}
										{date === ctx.today ? ", today" : ""}
									</span>
								</div>
							))}
						</div>
						<div class={`cp-cal-allday${props.allDayExpanded ? " is-expanded" : ""}`}>
							<div class="cp-cal-gutter-cell cp-cal-allday-label" id={alldayLabelId}>
								All day
							</div>
							{days.map((date) => (
								<div
									key={date}
									class={`cp-cal-allday-cell${dropClass(ghost, date, "allday")}`}
									data-date={date}
									role="group"
									aria-labelledby={`${alldayLabelId} ${headId(date)}`}
								>
									{allDayCell(date)}
								</div>
							))}
						</div>
					</div>
					<div class="cp-cal-body">
						<div class="cp-cal-gutter" aria-hidden="true">
							{HOURS.map((h) => (
								<div key={h} class="cp-cal-hour-label">
									{pad2(h)}:00
								</div>
							))}
						</div>
						{days.map((date, i) => (
							<div key={date} class={`cp-cal-daycol${date === ctx.today ? " is-today" : ""}${dropClass(ghost, date, "grid")}`} data-date={date} role="group" aria-labelledby={headId(date)}>
								<HourMark day={date} hours={layout.hours[i]} />
								{(items.get(date) ?? []).map((item) => ("folded" in item ? foldedTasks(item) : block(item)))}
								{ghost?.kind === "slot" && ghost.date === date && (
									<div
										class={`cp-cal-ghost${ghost.resize ? " is-resize" : ""}`}
										aria-hidden="true"
										style={{ "--cp-start": String(ghost.startMin), "--cp-len": String(ghost.lenMin) }}
									>
										<span class="cp-cal-ghost-time">{ghost.label}</span>
									</div>
								)}
								{date === ctx.today && <div class="cp-cal-now" aria-hidden="true" style={{ "--cp-start": String(nowMin) }} />}
							</div>
						))}
					</div>
				</div>
			</div>
		</div>
	);
}
