import type { ComponentChildren } from "preact";
import { type HabitIndex, isScheduled, progressOn, streaks, versionAt } from "../../domain/habits";
import type { Habit, LocalDate } from "../../domain/types";
import { Icon, hueClass } from "../common";
import type { UiHost } from "../host";
import { ICON } from "../icons";
import { HabitControl } from "./HabitControl";
import { barShare, doneOn, habitIcon, progressText, streakText } from "./format";

// One habit on the Habits page: icon with its color, name, streak, meta, reminder bell,
// progress bar and the control.

/** The icon square with the habit's color (the accent when it has none). */
export function HabitIcon(props: { host: UiHost; habit: Habit; cls?: string }) {
	return (
		<span class={`cp-habit-icon ${hueClass(props.habit.color)} ${props.cls ?? ""}`}>
			<Icon host={props.host} icon={habitIcon(props.habit)} fallback={ICON.railHabits} />
		</span>
	);
}

/** The streak chip: the flame and "12 days"; nothing at 0. */
export function StreakChip(props: { host: UiHost; habit: Habit; index: HabitIndex; today: LocalDate }) {
	const s = streaks(props.habit, props.index, props.today);
	if (s.current <= 0) return null;
	return (
		<span class="cp-habit-streak">
			<Icon host={props.host} icon={ICON.railHabits} />
			{streakText(s.current, s.unit)}
		</span>
	);
}

function ReminderBell(props: { host: UiHost; habit: Habit }) {
	if (props.habit.reminder === null || props.habit.archivedAt !== null) return null;
	return (
		<span class="cp-habit-bell">
			<Icon host={props.host} icon={ICON.bell} />
			{props.habit.reminder.time}
		</span>
	);
}

/** A habit's row, on the page and in the archive: the icon, the name as the row's button, the line under it and the control. */
export function HabitRowFrame(props: {
	host: UiHost;
	habit: Habit;
	/** The state classes, each with its leading space. */
	cls: string;
	selected: boolean;
	onSelect: (id: string) => void;
	meta: ComponentChildren;
	/** The share of the goal to draw as a bar; null for none. */
	bar?: number | null;
	control: ComponentChildren;
}) {
	const { host, habit, bar = null } = props;
	return (
		<div class={`cp-habit-row${props.cls}`} data-habit-id={habit.id} onClick={() => props.onSelect(habit.id)}>
			<HabitIcon host={host} habit={habit} />
			<span class="cp-habit-what">
				<button type="button" class="cp-habit-name" title={habit.name} aria-current={props.selected ? "true" : undefined}>
					{habit.name}
				</button>
				<span class="cp-habit-meta">{props.meta}</span>
				{bar !== null && (
					<span class="cp-habit-bar">
						<i style={{ width: `${Math.round(bar * 100)}%` }} />
					</span>
				)}
			</span>
			<span class="cp-habit-ctl">{props.control}</span>
		</div>
	);
}

export function HabitRow(props: {
	host: UiHost;
	habit: Habit;
	index: HabitIndex;
	/** The day the page shows: every write of the control carries it. */
	date: LocalDate;
	today: LocalDate;
	selected?: boolean;
	onSelect: (id: string) => void;
}) {
	const { host, habit, index, date, today } = props;
	const progress = progressOn(habit, index, date);
	const share = barShare(habit, index, date, progress);
	const done = doneOn(habit, index, date, progress);
	const hasAmount = isScheduled(habit, date) && versionAt(habit, date)?.goal.type === "quantity";
	return (
		<HabitRowFrame
			host={host}
			habit={habit}
			cls={`${props.selected === true ? " is-selected" : ""}${done ? " is-done" : ""}${hasAmount ? " has-amount" : ""}`}
			selected={props.selected === true}
			onSelect={props.onSelect}
			meta={
				<>
					<StreakChip host={host} habit={habit} index={index} today={today} />
					<span class="cp-habit-progress">{progressText(habit, index, date, progress)}</span>
					<ReminderBell host={host} habit={habit} />
				</>
			}
			bar={share}
			control={<HabitControl host={host} habit={habit} index={index} date={date} today={today} />}
		/>
	);
}
