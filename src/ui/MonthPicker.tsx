import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { WeekStart } from "../app/settings";
import { type YearMonth, addDays, monthStart, shiftMonth, yearMonthOf } from "../domain/time";
import type { LocalDate } from "../domain/types";
import { monthTitle } from "./calendar/format";
import { weekdayInitials } from "./format";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";
import { dayLabel, monthGrid, shiftDateByMonths } from "./monthDays";
import { focusWhenDrawn } from "./popoverKeys";
import { QaIcon, type SetIcon } from "./quickadd/QaIcon";

// The quick picks and the month grid of a date popover: the add bar's and that of the task details.

/** Today, Tomorrow, Next week and, unless `hasTonight` is false, Tonight, which is today in the evening. */
export function QuickDates(props: { setIcon: SetIcon; today: LocalDate; hasTonight?: boolean; onPick: (date: LocalDate, isTonight: boolean) => void }) {
	const { setIcon, today, onPick } = props;
	const picks = [
		{ label: "Today", icon: "sun", date: today },
		{ label: "Tomorrow", icon: "sunrise", date: addDays(today, 1) },
		{ label: "Next week", icon: "calendar-plus", date: addDays(today, 7) },
		// Today at the evening time setting, the same as the typed word "tonight".
		...(props.hasTonight === false ? [] : [{ label: "Tonight", icon: "moon", date: today, isTonight: true }]),
	];
	return (
		<div class="cp-quick">
			{picks.map((p) => (
				<button key={p.label} type="button" class="cp-quick-btn" onClick={() => onPick(p.date, "isTonight" in p)}>
					<QaIcon setIcon={setIcon} name={p.icon} cls="cp-quick-icon" />
					{p.label}
				</button>
			))}
		</div>
	);
}

/** The month a MonthGrid shows and its roving day, the one the arrow keys start from; the grid opens with the focus on `start`. */
export function useMonthView(start: LocalDate) {
	const [focusDate, setFocusDate] = useState<LocalDate>(start);
	// The roving day, updated at once: a second arrow key can arrive before the re-render moves
	// focus, so keys are based on this, not on the day that received the event (found by e2e).
	const focusDateRef = useRef<LocalDate>(start);
	const [ym, setYm] = useState<YearMonth>(() => yearMonthOf(start));
	// Where the next render puts focus on the roving day: without scrolling on open (so a short
	// popover opens at its top), and with scrolling after arrow keys.
	const moveFocus = useRef<"no-scroll" | "scroll" | null>("no-scroll");
	const rove = (date: LocalDate) => {
		focusDateRef.current = date;
		setFocusDate(date);
	};
	return {
		ym,
		focusDate,
		focusDateRef,
		moveFocus,
		rove,
		/** Shows the month of `date` and makes it the roving day, with the focus on it when `focus`. */
		show: (date: LocalDate, focus: boolean) => {
			moveFocus.current = focus ? "scroll" : null;
			rove(date);
			setYm(yearMonthOf(date));
		},
		goMonth: (delta: number) => {
			setYm(shiftMonth(ym, delta));
			rove(shiftDateByMonths(focusDateRef.current, delta));
		},
	};
}

/** One month with its name and the buttons to the next and the previous one. Arrow keys and PageUp and PageDown move over the days, Enter picks one. */
export function MonthGrid(props: {
	setIcon: SetIcon;
	view: ReturnType<typeof useMonthView>;
	/** The chosen day, or "" for none. */
	picked: LocalDate;
	today: LocalDate;
	weekStart: WeekStart;
	/** Shows at least so many weeks, so that every month is as high. */
	minWeeks?: number;
	onPick: (date: LocalDate) => void;
}) {
	const { setIcon, view, picked, today, weekStart, onPick } = props;
	const { ym, focusDate, focusDateRef, moveFocus } = view;
	const titleId = useUniqueId("cp-cal-title");
	const gridRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const mode = moveFocus.current;
		if (mode === null) return;
		// Not there yet: the day is in the month of the next render.
		const day = gridRef.current?.querySelector<HTMLElement>(`.cp-cal-day[data-date="${focusDateRef.current}"]`);
		if (day == null) return;
		moveFocus.current = null;
		focusWhenDrawn(day, mode === "no-scroll" ? { preventScroll: true } : undefined);
	});

	const onDayKey = (e: KeyboardEvent, eventDate: LocalDate) => {
		if (e.isComposing) return;
		const date = e.key === "Enter" || e.key === " " ? eventDate : focusDateRef.current;
		let next: LocalDate | null = null;
		if (e.key === "ArrowLeft") next = addDays(date, -1);
		else if (e.key === "ArrowRight") next = addDays(date, 1);
		else if (e.key === "ArrowUp") next = addDays(date, -7);
		else if (e.key === "ArrowDown") next = addDays(date, 7);
		else if (e.key === "PageUp") next = shiftDateByMonths(date, -1);
		else if (e.key === "PageDown") next = shiftDateByMonths(date, 1);
		else if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			e.stopPropagation();
			onPick(date);
			return;
		}
		if (next === null) return;
		e.preventDefault();
		e.stopPropagation();
		view.show(next, true);
	};

	return (
		<>
			<div class="cp-cal-head">
				<span id={titleId} class="cp-cal-title" aria-live="polite">
					{monthTitle(monthStart(ym))}
				</span>
				<span class="cp-cal-nav">
					<button type="button" aria-label="Previous month" onClick={() => view.goMonth(-1)}>
						<QaIcon setIcon={setIcon} name={ICON.chevronLeft} />
					</button>
					<button type="button" aria-label="Next month" onClick={() => view.goMonth(1)}>
						<QaIcon setIcon={setIcon} name={ICON.chevronRight} />
					</button>
				</span>
			</div>
			<div class="cp-cal" role="group" aria-labelledby={titleId} ref={gridRef}>
				{weekdayInitials(weekStart).map((w, i) => (
					<span key={`wd${i}`} class="cp-cal-wd" aria-hidden="true">
						{w}
					</span>
				))}
				{monthGrid(ym, weekStart, props.minWeeks).map((c) => (
					<button
						key={c.date}
						type="button"
						class={`cp-cal-day${c.inMonth ? "" : " is-muted"}${c.date === today ? " is-today" : ""}${c.date === picked ? " is-picked" : ""}`}
						data-date={c.date}
						aria-label={dayLabel(c.date)}
						aria-pressed={c.date === picked}
						tabIndex={c.date === focusDate ? 0 : -1}
						onFocus={() => view.rove(c.date)}
						onClick={() => onPick(c.date)}
						onKeyDown={(e) => onDayKey(e, c.date)}
					>
						{Number(c.date.slice(8, 10))}
					</button>
				))}
			</div>
		</>
	);
}
