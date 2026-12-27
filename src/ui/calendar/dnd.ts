import { useRef, useState } from "preact/hooks";
import type { TaskPatch } from "../../app/TaskService";
import {
	type CalendarContext,
	DEFAULT_DURATION_MIN,
	type TimedSegment,
	moveSameMoment,
	moveTimed,
	moveToDate,
	resizedDuration,
	slotRange,
	slotSpec,
} from "../../domain/calendar";
import { DAY_MIN, daysBetween, fmtMin, wallDateOf, wallMinutesOf } from "../../domain/time";
import type { DateSpec, ID, LocalDate, Task } from "../../domain/types";
import { writeTask } from "../actions";
import { movableSpec, moveRefusal } from "../repeatActions";
import { type DragPoint, beginPointerDrag, createAutoScroller, hitTest, overElement } from "../drag";
import { useDragController } from "../useDragController";
import type { UiHost } from "../host";
import { HOUR_PX } from "./geometry";

// Calendar drag and drop. The pointer is turned into a target (a day column, an
// all-day cell or a month cell) by hit testing the rendered elements; the value to store comes from
// the pure helpers in src/domain/calendar.ts. One drop is one write (`writeTask`). `day` is the occurrence dragged,
// the current or a coming date of a repeating task; null for a plain task, whose own schedule moves.

type DragSource =
	/** A timed block (either half of a split one): moves the whole task, or the one date. */
	| { kind: "timed"; task: Task; day: LocalDate | null; seg: TimedSegment }
	/** The bottom-edge handle of a timed block. */
	| { kind: "resize"; task: Task; seg: TimedSegment }
	/** A date-only entry of the week's all-day row. */
	| { kind: "allday"; task: Task; day: LocalDate | null }
	/** Any non-deadline entry of the month grid; it keeps its time of day. */
	| { kind: "month"; task: Task; day: LocalDate | null }
	/** A row of the unscheduled drawer. */
	| { kind: "drawer"; task: Task };

/** Where a drag is over: a day column of the week, its all-day row or the month grid. */
export type DropArea = "grid" | "allday" | "month";

/** What the views draw while a drag is active. */
export type Ghost =
	| { kind: "slot"; taskId: ID; colDate: LocalDate; date: LocalDate; startMin: number; lenMin: number; label: string; resize: boolean }
	| { kind: "cell"; taskId: ID; date: LocalDate; area: "allday" | "month" }
	| { kind: "refused"; taskId: ID; date: LocalDate; area: DropArea };

interface Resolved {
	ghost: Ghost | null;
	patch: TaskPatch | null;
	message: string;
}

const NONE: Resolved = { ghost: null, patch: null, message: "" };

export interface CalDnd {
	ghost: Ghost | null;
	/** What is being dragged, for the dimmed original: a task, and the occurrence of a repeating one. */
	dragging: { id: ID; day: LocalDate | null } | null;
	start: (e: PointerEvent, el: HTMLElement, src: DragSource) => void;
}

/** The floating panels (the Unscheduled drawer and the details pane, below 1200 px) cover the grid: dropping on one is refused. */
const OVERLAY_SELECTOR = ".cp-cal-unscheduled, .cp-details-pane";

const scrollerOf = (root: HTMLElement) => root.querySelector<HTMLElement>(".cp-cal-scroller");

/** What scrolls under a drag: the week grid, or the month grid when its rows outgrow the view. */
const scrollables = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".cp-cal-scroller, .cp-cal-month-grid")];

/** What the source shows and moves: the date dragged, or a plain task's schedule. Null when that date is no longer to come. */
const specOf = (host: UiHost, task: Task, day: LocalDate | null): DateSpec | null => (day === null ? task.scheduled : movableSpec(host, task, day));

/** Whether the source can move: a plain task, or a date of a repeating one that is the current or a coming one. */
const canDrag = (host: UiHost, task: Task, day: LocalDate | null): boolean => (day === null ? task.recurrence === null : specOf(host, task, day) !== null);

/** The ghost of a target where the dragged date cannot go at all. */
function refusedGhost(ghost: Ghost): Ghost {
	if (ghost.kind === "refused") return ghost;
	const { taskId } = ghost;
	return ghost.kind === "slot" ? { kind: "refused", taskId, date: ghost.colDate, area: "grid" } : { kind: "refused", taskId, date: ghost.date, area: ghost.area };
}

const dateOf = (el: Element): LocalDate => el.getAttribute("data-date") ?? "";

function colAtX(cols: HTMLElement[], x: number): HTMLElement | null {
	for (const c of cols) {
		const r = c.getBoundingClientRect();
		if (x >= r.left && x < r.right) return c;
	}
	return null;
}

export function useCalDnd(host: UiHost, ctx: CalendarContext, getRoot: () => HTMLElement | null): CalDnd {
	const [ghost, setGhost] = useState<Ghost | null>(null);
	const [dragging, setDragging] = useState<CalDnd["dragging"]>(null);
	const ctrl = useDragController();
	const lastKey = useRef("null");
	const live = useRef({ host, ctx, getRoot });
	live.current = { host, ctx, getRoot };

	const clear = () => {
		ctrl.current = null;
		lastKey.current = "null";
		setGhost(null);
		setDragging(null);
	};

	const resolve = (src: DragSource, spec: DateSpec | null, p: DragPoint, origin: DragPoint, scrollTop0: number): Resolved => {
		const { ctx: c, getRoot: root } = live.current;
		const el = root();
		if (el === null) return NONE;
		// The grid may scroll during the drag; the block moves with the content, not the pointer alone.
		const scrollDelta = (scrollerOf(el)?.scrollTop ?? 0) - scrollTop0;
		return resolveDrop(src, spec, p, origin, el, c.zone, scrollDelta);
	};

	const start = (e: PointerEvent, el: HTMLElement, src: DragSource) => {
		if (ctrl.current?.active) return;
		const id = src.task.id;
		// Resizing a block changes the length of every date, so a repeating one has no handle; the drawer has no repeating task.
		const day = "day" in src ? src.day : null;
		if (!canDrag(host, src.task, day)) return;
		const spec = specOf(host, src.task, day);
		let scrollTop0 = 0;
		let last: { p: DragPoint; origin: DragPoint } | null = null;
		let scroller: ReturnType<typeof createAutoScroller> | null = null;
		let scrollRoot: HTMLElement | null = null;
		// The grid scrolled under a still pointer: the ghost and the drop target move with the content.
		const onScroll = () => {
			if (last !== null) move(last.p, last.origin);
		};
		const endScroll = () => {
			scroller?.stop();
			scroller = null;
			scrollRoot?.removeEventListener("scroll", onScroll, true);
			scrollRoot = null;
		};
		const move = (p: DragPoint, origin: DragPoint) => {
			last = { p, origin };
			scroller?.update(p);
			const r = resolve(src, spec, p, origin, scrollTop0);
			const key = JSON.stringify(r.ghost);
			if (key === lastKey.current) return;
			lastKey.current = key;
			const to = r.patch?.scheduled ?? null;
			const isRefused = r.ghost !== null && day !== null && to !== null && moveRefusal(live.current.host.app.recurrence.moveChoices(id, day, to)) !== null;
			setGhost(isRefused && r.ghost !== null ? refusedGhost(r.ghost) : r.ghost);
		};
		ctrl.current = beginPointerDrag(e, el, {
			onStart: () => {
				const root = live.current.getRoot();
				scrollTop0 = root === null ? 0 : (scrollerOf(root)?.scrollTop ?? 0);
				if (root !== null) {
					scrollRoot = root;
					scroller = createAutoScroller(() => {
						const r = live.current.getRoot();
						return r === null ? [] : scrollables(r);
					});
					// Scroll does not bubble, so listen in the capture phase.
					root.addEventListener("scroll", onScroll, true);
				}
				setDragging({ id, day });
			},
			onMove: move,
			onDrop: (p, origin) => {
				const { host: h } = live.current;
				// The task as it is now (a sync or another device may have changed it during the drag). One deleted, one
				// that started or stopped repeating, and a date no longer to come do not move.
				const task = h.app.store.state.tasks.get(id);
				const r = task === undefined || !canDrag(h, task, day) ? NONE : resolve({ ...src, task }, specOf(h, task, day), p, origin, scrollTop0);
				endScroll();
				clear();
				if (task === undefined || r.patch === null) return;
				void writeTask(h, task, r.patch, { day: day ?? undefined, message: r.message });
			},
			onCancel: () => {
				endScroll();
				clear();
			},
		});
	};

	return { ghost, dragging, start };
}

/** Where the pointer is, and what dropping there would store. Pure with respect to state; reads layout from the DOM. */
function resolveDrop(
	src: DragSource,
	/** What the source shows now (`specOf`); null for a row of the drawer. */
	sched: DateSpec | null,
	p: DragPoint,
	origin: DragPoint,
	root: HTMLElement,
	zone: string,
	/** How far the grid scrolled since the drag began (px). */
	scrollDelta = 0,
): Resolved {
	if (overElement(root, p, OVERLAY_SELECTOR)) return NONE;
	const all = <T extends HTMLElement>(sel: string) => [...root.querySelectorAll<T>(sel)];
	const task = src.task;
	const title = task.title;

	/** The day column under the pointer, only where the grid is visible (not behind the sticky header, inside the scroller). */
	const gridCol = (): HTMLElement | null => {
		const scroller = root.querySelector<HTMLElement>(".cp-cal-scroller");
		const sticky = root.querySelector<HTMLElement>(".cp-cal-sticky");
		if (scroller === null) return null;
		const s = scroller.getBoundingClientRect();
		const top = sticky === null ? s.top : sticky.getBoundingClientRect().bottom;
		if (p.x < s.left || p.x >= s.right || p.y < top || p.y >= s.bottom) return null;
		return colAtX(all(".cp-cal-daycol"), p.x);
	};
	const alldayCell = () => hitTest(p, all(".cp-cal-allday-cell"));
	const monthCell = () => hitTest(p, all(".cp-cal-cell"));

	const cellResult = (date: LocalDate, area: "allday" | "month", next: DateSpec, message: string): Resolved => ({
		ghost: { kind: "cell", taskId: task.id, date, area },
		patch: moveSameMoment(sched, next, zone) ? null : { scheduled: next },
		message,
	});
	const refused = (date: LocalDate, area: "grid" | "allday"): Resolved => ({
		ghost: { kind: "refused", taskId: task.id, date, area },
		patch: null,
		message: "",
	});

	switch (src.kind) {
		case "timed": {
			if (sched === null || sched.kind !== "datetime") return NONE;
			const ad = alldayCell();
			// A timed block cannot become an all-day entry.
			if (ad !== null) return refused(dateOf(ad), "allday");
			// Only where the grid is visible: not over the toolbar, the day headers or outside the scroller.
			const col = gridCol();
			if (col === null) return NONE;
			const dayDelta = daysBetween(src.seg.date, dateOf(col));
			const next = moveTimed(sched, zone, dayDelta, ((p.y - origin.y + scrollDelta) / HOUR_PX) * 60);
			if (next === null || next.kind !== "datetime") return NONE;
			const startMin = wallMinutesOf(next.local);
			// The continued half was grabbed, so the ghost shows the part that runs past
			// midnight, in the column under the pointer. The block's start is the day before.
			const spill = startMin + src.seg.durationMin - DAY_MIN;
			const onPointer = src.seg.continued && spill > 0;
			return {
				ghost: {
					kind: "slot",
					taskId: task.id,
					colDate: dateOf(col),
					date: onPointer ? dateOf(col) : wallDateOf(next.local),
					startMin: onPointer ? 0 : startMin,
					lenMin: onPointer ? Math.min(spill, DAY_MIN) : Math.min(src.seg.durationMin, DAY_MIN - startMin),
					label: slotRange(next.local, src.seg.noDuration ? null : src.seg.durationMin, zone),
					resize: false,
				},
				patch: moveSameMoment(sched, next, zone) ? null : { scheduled: next },
				message: `Moved "${title}".`,
			};
		}
		case "resize": {
			if (sched === null || sched.kind !== "datetime") return NONE;
			const col = all(".cp-cal-daycol").find((c) => dateOf(c) === src.seg.date);
			if (col === undefined) return NONE;
			const rawEnd = ((p.y - col.getBoundingClientRect().top) / HOUR_PX) * 60;
			const duration = resizedDuration(src.seg.startMin, rawEnd);
			const local = `${src.seg.date}T${fmtMin(src.seg.startMin)}`;
			return {
				ghost: {
					kind: "slot",
					taskId: task.id,
					colDate: src.seg.date,
					date: src.seg.date,
					startMin: src.seg.startMin,
					lenMin: duration,
					label: slotRange(local, duration, zone),
					resize: true,
				},
				patch: duration === task.plannedDurationMin ? null : { plannedDurationMin: duration },
				message: `Changed the length of "${title}".`,
			};
		}
		case "allday": {
			if (sched === null || sched.kind !== "date") return NONE;
			const ad = alldayCell();
			if (ad !== null) return cellResult(dateOf(ad), "allday", moveToDate(sched, dateOf(ad), zone), `Moved "${title}".`);
			const col = gridCol();
			return col === null ? NONE : refused(dateOf(col), "grid");
		}
		case "month": {
			if (sched === null) return NONE;
			const c = monthCell();
			return c === null ? NONE : cellResult(dateOf(c), "month", moveToDate(sched, dateOf(c), zone), `Moved "${title}".`);
		}
		case "drawer": {
			const message = `Scheduled "${title}".`;
			const ad = alldayCell();
			if (ad !== null) return cellResult(dateOf(ad), "allday", { kind: "date", date: dateOf(ad) }, message);
			const mc = monthCell();
			if (mc !== null) return cellResult(dateOf(mc), "month", { kind: "date", date: dateOf(mc) }, message);
			const col = gridCol();
			if (col === null) return NONE;
			const next = slotSpec(dateOf(col), ((p.y - col.getBoundingClientRect().top) / HOUR_PX) * 60, zone);
			if (next.kind !== "datetime") return NONE;
			const startMin = wallMinutesOf(next.local);
			const duration = task.plannedDurationMin !== null && task.plannedDurationMin > 0 ? task.plannedDurationMin : null;
			return {
				ghost: {
					kind: "slot",
					taskId: task.id,
					colDate: dateOf(col),
					date: dateOf(col),
					startMin,
					lenMin: Math.min(duration ?? DEFAULT_DURATION_MIN, DAY_MIN - startMin),
					label: slotRange(next.local, duration, zone),
					resize: false,
				},
				patch: { scheduled: next },
				message,
			};
		}
	}
}
