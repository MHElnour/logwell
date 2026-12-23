import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { QueryContext } from "../domain/queries";
import type { DateSpec, LocalDate } from "../domain/types";
import { readDateText, readTimeText } from "../parsing";
import { Icon, IconButton, SrOnly } from "./common";
import type { PopoverLook } from "./DetailsPopover";
import { type DateInputs, fullDate, specFromInputs, specInputs } from "./format";
import type { UiHost } from "./host";
import { useStableCallback, useUniqueId } from "./hooks";
import { ICON } from "./icons";
import { MonthGrid, QuickDates, useMonthView } from "./MonthPicker";

/** The popover of a DateEditor: it opens with the focus on the chosen day, or on today. */
export const DATE_POPOVER: PopoverLook = { cls: "cp-date-editor-pop", focus: '.cp-cal-day[tabindex="0"]' };

/** What the editor shows. */
interface Entry {
	/** "" for none. */
	date: LocalDate;
	/** The last day the user chose, "" for none: the day of a time alone, which is else only today. */
	chosen: LocalDate;
	/** The date line. */
	text: string;
	/** Why the date line cannot be saved. */
	problem: string | null;
	/** The time typed in the date line ("Friday 6pm"): it counts only while it stands there. */
	typedTime: string;
	/** The time line; `typedTime` stands in its place when there is one. */
	timeText: string;
}

const entryOf = (date: LocalDate, timeText: string): Entry => ({ date, chosen: date, text: date === "" ? "" : fullDate(date), problem: null, typedTime: "", timeText });
const timeTextOf = (e: Entry): string => (e.typedTime === "" ? e.timeText : e.typedTime);
/** "" for none, null for a text that is no time. */
const timeOf = (e: Entry): string | null => (timeTextOf(e).trim() === "" ? "" : readTimeText(timeTextOf(e)));

/**
 * Edits a date with an optional time, for a popover of the task details: a line to type a date, quick picks, a month and
 * a line for the time. What is entered waits in `waiting` and is saved when the editor closes, however it does,
 * unless a text in it is no date or no time, or the popover dropped it. Today, Tomorrow, Next week, Tonight and Clear close it at once.
 *
 * With `isMove` it asks where a day of a repeating task goes: only the Move button (and Enter) saves, and a day with a
 * time keeps having one, a day without one gets none.
 */
export function DateEditor(props: {
	host: UiHost;
	ctx: QueryContext;
	titleId: string;
	title: string;
	value: DateSpec | null;
	/** The day of a repeating task that is edited, or null. */
	day: LocalDate | null;
	/** Holds the finished entry that is not saved yet; the editor opens with it. */
	waiting: { current: DateInputs | null };
	onSave: (spec: DateSpec | null) => void;
	onClose: () => void;
	canClear?: boolean;
	isMove?: boolean;
}) {
	const { host, ctx, titleId, day, waiting, onClose, isMove = false } = props;
	const { zone, today } = ctx;
	const { dateLocale, eveningTime, weekStart } = host.settings();
	const setIcon = (el: HTMLElement, icon: string) => host.setIcon(el, icon);
	const stored = specInputs(props.value, zone);
	const [entry, setEntry] = useState(() => (({ date, time }) => entryOf(date, time))(waiting.current ?? stored));
	const month = useMonthView(entry.date === "" ? today : entry.date);
	const rootRef = useRef<HTMLDivElement>(null);
	const textRef = useRef<HTMLInputElement>(null);
	const timeRef = useRef<HTMLInputElement>(null);
	const id = useUniqueId("cp-date-editor");
	const needsTime = isMove && stored.time !== "";
	const hasTime = !isMove || needsTime;

	/** The date and time of an entry that can be saved, or null. */
	const finished = (e: Entry): DateInputs | null => {
		const time = timeOf(e);
		return e.date === "" || e.problem !== null || time === null || (needsTime && time === "") ? null : { date: e.date, time };
	};
	const change = (next: Entry) => {
		waiting.current = finished(next);
		setEntry(next);
	};
	const typeDate = (text: string) => {
		const read = readDateText(text, { now: host.app.clock.now(), zone, locale: dateLocale, eveningTime });
		const typed = specInputs(read?.spec ?? null, zone);
		const problem = text.trim() === "" ? null : read === null ? "This is not a date." : typed.time !== "" && !hasTime ? "This date has no time." : null;
		if (problem !== null) {
			// The day chosen before stays in the month.
			change({ ...entry, text, problem, typedTime: "" });
			return;
		}
		// A time alone changes no chosen day, and chooses none.
		const isTimeAlone = read?.isTimeAlone === true;
		const date = isTimeAlone && entry.chosen !== "" ? entry.chosen : typed.date;
		if (date !== "") month.show(date, false);
		change({ ...entry, text, problem, date, chosen: isTimeAlone || date === "" ? entry.chosen : date, typedTime: typed.time });
	};
	const typeTime = (timeText: string) => {
		const next = { ...entry, timeText, typedTime: "" };
		const time = timeOf(next);
		if (entry.problem !== null) change(next);
		// Without a date a time is one of today, for as long as there is one.
		else if (entry.chosen === "" && time === "") change(entryOf("", timeText));
		else change({ ...entryOf(entry.date === "" && time !== null && time !== "" ? entry.chosen || today : entry.date, timeText), chosen: entry.chosen });
	};
	const quickPick = (date: LocalDate, isTonight: boolean) => {
		if (isMove) {
			change(entryOf(date, isTonight ? eveningTime : timeTextOf(entry)));
			month.show(date, false);
			return;
		}
		waiting.current = { date, time: isTonight ? eveningTime : (timeOf(entry) ?? stored.time) };
		onClose();
	};

	/** Saves what waits, once; nothing when it is what is stored. */
	const save = () => {
		const entered = waiting.current;
		waiting.current = null;
		if (entered !== null && (entered.date !== stored.date || entered.time !== stored.time)) props.onSave(specFromInputs(entered.date, entered.time, zone));
	};
	const saveLast = useStableCallback(save);
	useLayoutEffect(() => (isMove ? undefined : saveLast), []);
	const submit = () => {
		const entered = finished(entry);
		if (entered === null) return;
		if (isMove) props.onSave(specFromInputs(entered.date, entered.time, zone));
		else onClose();
	};

	// Another stored date takes the place of what is entered. An entry for a day that is no longer the current one is
	// still saved to its own day, which says why when that day cannot be moved.
	const key = `${day}|${stored.date}|${stored.time}`;
	const last = useRef({ key, day, save });
	useLayoutEffect(() => {
		const before = last.current;
		last.current = { key, day, save };
		if (before.key === key) return;
		if (!isMove && before.day !== null && before.day !== day) before.save();
		waiting.current = null;
		setEntry(entryOf(stored.date, stored.time));
		const active = rootRef.current?.ownerDocument.activeElement;
		month.show(stored.date === "" ? today : stored.date, active?.matches(".cp-cal-day") === true && rootRef.current?.contains(active) === true);
	});

	const timeText = timeTextOf(entry);
	const timeProblem = timeOf(entry) === null ? "This is not a time." : null;
	/** What a line says of a wrong text: a red ring shows it, so that nothing moves. */
	const problemProps = (text: string | null, name: string) => ({ "aria-invalid": text !== null, "aria-describedby": text === null ? undefined : `${id}-${name}`, title: text ?? undefined });
	const onLineKey = (e: KeyboardEvent) => {
		if (e.key === "Enter" && !e.isComposing) submit();
	};
	return (
		<div
			class="cp-date-editor"
			ref={rootRef}
			onKeyDown={(e) => {
				// A letter or digit on a day starts a new text in the date line, which the browser then types it into.
				if (/^[a-z0-9]$/i.test(e.key) && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.target as HTMLElement).matches(".cp-cal-day")) textRef.current?.focus();
			}}
		>
			{isMove ? (
				<div class="cp-date-title" id={titleId}>
					{props.title}
				</div>
			) : (
				<SrOnly id={titleId}>{props.title}</SrOnly>
			)}
			<div class={`cp-details-field${entry.problem !== null ? " is-bad" : ""}`}>
				<Icon host={host} icon={ICON.railCalendar} />
				<input
					ref={textRef}
					type="text"
					aria-label="Type a date"
					placeholder="Type a date, such as Friday 6pm"
					autocomplete="off"
					spellcheck={false}
					value={entry.text}
					{...problemProps(entry.problem, "date-problem")}
					onFocus={(e) => e.currentTarget.select()}
					onInput={(e) => typeDate(e.currentTarget.value)}
					onKeyDown={onLineKey}
				/>
				{entry.problem !== null && <SrOnly id={`${id}-date-problem`}>{entry.problem}</SrOnly>}
			</div>
			<QuickDates setIcon={setIcon} today={today} hasTonight={hasTime} onPick={quickPick} />
			<div>
				<MonthGrid
					setIcon={setIcon}
					view={month}
					picked={entry.date}
					today={today}
					weekStart={weekStart}
					minWeeks={6}
					onPick={(date) => {
						change(entryOf(date, timeText));
						month.show(date, true);
					}}
				/>
			</div>
			{hasTime && (
				<div class={`cp-details-field cp-date-time${timeProblem !== null ? " is-bad" : ""}`}>
					<label for={`${id}-time`}>
						<Icon host={host} icon={ICON.clock} />
						Time
					</label>
					<input
						ref={timeRef}
						id={`${id}-time`}
						type={host.isPhone() ? "time" : "text"}
						placeholder="None"
						autocomplete="off"
						spellcheck={false}
						value={timeText}
						{...problemProps(timeProblem, "time-problem")}
						onFocus={(e) => e.currentTarget.select()}
						onInput={(e) => typeTime(e.currentTarget.value)}
						onKeyDown={onLineKey}
					/>
					{timeProblem !== null && <SrOnly id={`${id}-time-problem`}>{timeProblem}</SrOnly>}
					{!isMove && timeText !== "" && (
						<IconButton
							host={host}
							icon={ICON.close}
							label="Clear time"
							cls="cp-date-time-clear"
							onClick={() => {
								typeTime("");
								// The button goes away with the time.
								timeRef.current?.focus();
							}}
						/>
					)}
				</div>
			)}
			<div class="cp-date-foot">
				{isMove && (
					<button type="button" class="cp-small-action" onClick={onClose}>
						Cancel
					</button>
				)}
				{props.canClear === true && (
					<button
						type="button"
						class="cp-small-action"
						onClick={() => {
							waiting.current = { date: "", time: "" };
							onClose();
						}}
					>
						Clear
					</button>
				)}
				<button type="button" class="cp-pop-ok" disabled={finished(entry) === null} onClick={submit}>
					{isMove ? "Move" : "OK"}
				</button>
			</div>
		</div>
	);
}
