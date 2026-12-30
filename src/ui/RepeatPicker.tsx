import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { type ComingDates, FREQ_UNIT, MAX_END_COUNT, MAX_INTERVAL, ordinal, weekdayOf } from "../domain/recurrence";
import { capitalize, pluralWord, wholeNumber } from "../domain/text";
import { type LocalDate, REPEAT_FREQS, type RepeatEnd, type Weekday, type WeekStart } from "../domain/types";
import { Icon, IconButton, type IconHost, SelectOptions, SrOnly } from "./common";
import { DATE_WITHOUT_TIME_TEXT, DateField, NOT_A_DATE_TEXT, type ReadDate, typeFromDay } from "./DateField";
import { fullDate } from "./format";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";
import { MonthGrid, useMonthView } from "./MonthPicker";
import { NumberStepper } from "./NumberStepper";
import { OptionList } from "./OptionList";
import { focusWhenDrawn, popoverBox } from "./popoverKeys";
import {
	NTH_OPTIONS,
	PRESET_IDS,
	PRESET_LABEL,
	type MonthKind,
	type NthValue,
	type PresetId,
	type RepeatChoice,
	type RepeatDraft,
	SHOWN_DATES,
	WEEKDAY_LONG,
	WEEKDAY_TWO_LETTER,
	choiceOfDraft,
	draftOf,
	draftProblem,
	nextDatesText,
	presetChoice,
	presetHint,
	presetOf,
	sameDraft,
	shortRuleText,
	weekdaysFrom,
} from "./repeat";
import { Segmented } from "./Segmented";

// The repeat picker, one for the task details and Quick Add: the presets (a listbox), the custom editor and, in its place,
// the month for its end date. `RepeatPresets` and `RepeatCustom` are the faces, `RepeatFaces` the two together: in the
// popover of the details' Repeat row, and in `RepeatPicker` for Quick Add's "All fields". The add bar's date popover shows
// the faces in its own dialog. Containers are named with aria-labelledby, never aria-label: Obsidian shows a tooltip for
// any element that has one.

/** What the picker knows of the task and where it stands. */
export interface PickerEnv {
	host: IconHost;
	/** The date the rule starts from: it names the weekday and the day of month of the presets. */
	anchor: LocalDate;
	today: LocalDate;
	weekStart: WeekStart;
	/**
	 * The first date of the series being edited (the details pane), which a yearly rule keeps, and any rule that names no
	 * day: they name it instead of `anchor`. Absent for a task that does not repeat yet.
	 */
	seriesAnchor?: LocalDate;
	/**
	 * For a task that keeps its own repeat: the date the words of its rule take their day from, while only the end changes.
	 * Any other rule starts on `anchor`, and takes its day from there.
	 */
	keptAnchor?: LocalDate;
	/** The end a repeat without one of its own gets: an end typed in Quick Add. The editor opens with it. */
	end?: RepeatEnd;
	/** The next `n` dates the task will have with this repeat, and its last one, or why it cannot have it: the only check of an end against its series. */
	datesOf: (choice: RepeatChoice, n: number) => ComingDates | string;
	readDate: ReadDate;
}

// -- Presets ----------------------------------------------------------------------------

/** The preset listbox. A pick other than "Custom…" applies at once (`onPick`, null = Never); "Custom…" opens the editor (`onCustom`). */
export function RepeatPresets(props: Pick<PickerEnv, "host" | "anchor" | "seriesAnchor" | "keptAnchor"> & {
	value: RepeatChoice | null;
	/** Names the listbox (an element id). */
	labelledBy: string;
	onPick: (choice: RepeatChoice | null) => void;
	onCustom: () => void;
	/** Weekly and Monthly store the weekday and day of this date instead of "the anchor's". */
	explicitFor?: LocalDate;
	/** The option that gets the focus: "Custom…" when the user comes back from it, else the selected one. */
	cameBack: boolean;
}) {
	const { value, anchor } = props;
	const current = presetOf(value, anchor);
	// Picking "Yearly" on a yearly repeat keeps it as it is.
	const yearlyAnchor = props.seriesAnchor ?? (current === "yearly" ? props.keptAnchor : undefined);
	const choose = (id: PresetId) => {
		if (id === "custom") props.onCustom();
		// The preset the value already is stays as stored (a series made "every Friday" with no explicit weekday is not rewritten).
		else if (id === current) props.onPick(value);
		else props.onPick(presetChoice(id, value, props.explicitFor));
	};
	return (
		<div class="cp-repeat-presets">
			<OptionList
				options={PRESET_IDS.map((id) => ({
					id,
					label: PRESET_LABEL[id],
					hint: presetHint(id, anchor, yearlyAnchor),
					tail: id === "custom" ? <Icon host={props.host} icon={ICON.chevronRight} /> : undefined,
				}))}
				value={current}
				labelledBy={props.labelledBy}
				autoFocus={props.cameBack ? "custom" : true}
				host={props.host}
				onPick={choose}
			/>
		</div>
	);
}

// -- Custom -----------------------------------------------------------------------------

const UNIT_OPTIONS = REPEAT_FREQS.map((id) => ({ id, label: capitalize(FREQ_UNIT[id]) }));
const END_OPTIONS = [
	{ id: "never", label: "Never ends" },
	{ id: "date", label: "Ends on" },
	{ id: "count", label: "Ends after" },
] as const;
const MONTH_KINDS: readonly MonthKind[] = ["day", "nth", "lastDay"];

/** The first line of a face that has one before it: Back and what the face is, which names the dialog. */
function FaceHead(props: { host: IconHost; titleId: string; title: string; onBack: () => void }) {
	return (
		<div class="cp-repeat-head">
			<IconButton host={props.host} icon={ICON.back} label="Back" cls="cp-repeat-back" onClick={props.onBack} />
			<span id={props.titleId}>{props.title}</span>
		</div>
	);
}

type CustomProps = PickerEnv & { titleId: string; value: RepeatChoice | null; onBack: () => void; onDone: (choice: RepeatChoice) => void };

/** The custom editor and, over it, the month its end date is picked in. Only Done changes the repeat. */
export function RepeatCustom(props: CustomProps) {
	const { host, titleId, value, weekStart } = props;
	const [opened] = useState(() => draftOf(value, props.anchor, props.end));
	const [draft, setDraft] = useState<RepeatDraft>(opened);
	const isSameRule = value !== null && sameDraft({ ...draft, endKind: opened.endKind, endDate: opened.endDate, endCount: opened.endCount }, opened);
	/** The date a rule that names no day follows: the first of the series, or what the rule keeps. */
	const start = props.seriesAnchor ?? (isSameRule ? props.keptAnchor : undefined) ?? props.anchor;
	const set = (patch: Partial<RepeatDraft>) => setDraft((d) => ({ ...d, ...patch }));
	const [isPickingEnd, setPickingEnd] = useState(false);
	// What has the focus when the editor appears: the interval first, and the date button on the way back from the month.
	const focusEnd = useRef(false);
	const intervalRef = useRef<HTMLInputElement>(null);
	const endRef = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (isPickingEnd) return;
		focusWhenDrawn((focusEnd.current ? endRef : intervalRef).current);
		focusEnd.current = true;
	}, [isPickingEnd]);
	const id = useUniqueId("cp-repeat");

	if (isPickingEnd) {
		return (
			<EndDate
				{...props}
				date={draft.endDate}
				onBack={() => setPickingEnd(false)}
				onPick={(endDate) => {
					set({ endDate });
					setPickingEnd(false);
				}}
			/>
		);
	}

	// Without a change the value is handed back as it is stored, whatever it holds.
	const kept = value !== null && sameDraft(draft, opened) ? value : null;
	const choice = kept ?? choiceOfDraft(draft);
	const problem = kept === null ? draftProblem(draft, value?.end) : null;
	const coming = problem ?? props.datesOf(choice, SHOWN_DATES);
	const isBad = typeof coming === "string";
	const text = isBad ? coming : shortRuleText(choice, start, weekStart);
	const next = isBad ? null : nextDatesText(coming, props.today, draft.after);

	return (
		<div class="cp-repeat-custom">
			<FaceHead host={host} titleId={titleId} title="Custom repeat" onBack={props.onBack} />
			<SrOnly id={`${id}-unit`}>Unit</SrOnly>
			<Segmented cls="is-even" options={UNIT_OPTIONS} value={draft.freq} labelledBy={`${id}-unit`} onPick={(freq) => set({ freq })} />
			<div class="cp-repeat-every">
				<span>Every</span>
				<NumberStepper
					host={host}
					text={draft.interval}
					onText={(interval) => set({ interval })}
					min={1}
					max={MAX_INTERVAL}
					unit={pluralWord(wholeNumber(draft.interval), FREQ_UNIT[draft.freq])}
					label="Interval"
					inputRef={intervalRef}
				/>
			</div>
			{draft.freq === "weekly" && <Weekdays draft={draft} set={set} weekStart={weekStart} implied={weekdayOf(start)} />}
			{draft.freq === "monthly" && <MonthDay host={host} draft={draft} set={set} weekStart={weekStart} />}
			<button type="button" class="cp-repeat-switch" role="switch" aria-checked={draft.after} onClick={() => set({ after: !draft.after })}>
				<span>Count from when I complete it</span>
				<i class="cp-switch" />
			</button>
			<SrOnly id={`${id}-end`}>End</SrOnly>
			<Segmented
				options={END_OPTIONS}
				value={draft.endKind}
				labelledBy={`${id}-end`}
				onPick={(endKind) => {
					set({ endKind });
					// Nothing to show yet: the month comes at once.
					if (endKind === "date" && draft.endDate === "") setPickingEnd(true);
				}}
			/>
			{draft.endKind === "date" && (
				<button ref={endRef} type="button" class="cp-details-field cp-repeat-end" onClick={() => setPickingEnd(true)}>
					<Icon host={host} icon={ICON.railCalendar} />
					<span>{draft.endDate === "" ? "Pick a date" : fullDate(draft.endDate)}</span>
					<Icon host={host} icon={ICON.chevronRight} />
				</button>
			)}
			{draft.endKind === "count" && (
				<NumberStepper host={host} text={draft.endCount} onText={(endCount) => set({ endCount })} min={1} max={MAX_END_COUNT} unit={pluralWord(wholeNumber(draft.endCount), "time")} label="Times" />
			)}
			<div class="cp-pop-foot cp-repeat-foot">
				<div class={`cp-repeat-sum${isBad ? " is-problem" : ""}`} aria-live="polite">
					<div title={text}>{text}</div>
					{/* Kept while there is a problem, so that nothing moves. */}
					<small title={next ?? undefined}>{next ?? "\u00a0"}</small>
				</div>
				<button type="button" class="cp-pop-ok cp-repeat-done" disabled={isBad} onClick={() => props.onDone(choice)}>
					Done
				</button>
			</div>
		</div>
	);
}

interface DraftProps {
	draft: RepeatDraft;
	set: (patch: Partial<RepeatDraft>) => void;
	weekStart: WeekStart;
}

/** The weekdays of a weekly repeat. With none picked it repeats on `implied`, which has a ring. */
function Weekdays({ draft, set, weekStart, implied }: DraftProps & { implied: Weekday }) {
	const id = useUniqueId("cp-repeat-days");
	const { after, days } = draft;
	// While the repeat counts from completion no day shows as picked, so a click only ever adds one.
	const toggle = (d: Weekday) => set({ after: false, days: !days.includes(d) ? [...days, d] : after ? days : days.filter((x) => x !== d) });
	return (
		<>
			<SrOnly id={id}>Weekdays</SrOnly>
			<div class={`cp-repeat-days${after ? " is-faded" : ""}`} role="group" aria-labelledby={id}>
				{weekdaysFrom(weekStart).map((d) => (
					<button
						key={d}
						type="button"
						class={`cp-repeat-day${!after && days.length === 0 && d === implied ? " is-implied" : ""}`}
						data-day={d}
						aria-label={WEEKDAY_LONG[d]}
						aria-pressed={!after && days.includes(d)}
						onClick={() => toggle(d)}
					>
						{WEEKDAY_TWO_LETTER[d]}
					</button>
				))}
			</div>
		</>
	);
}

/** The day of a monthly repeat: its number, a weekday of the month or the last day. */
function MonthDay({ host, draft, set, weekStart }: DraftProps & { host: IconHost }) {
	const id = useUniqueId("cp-repeat-month");
	const groupRef = useRef<HTMLDivElement>(null);
	const pick = (patch: Partial<RepeatDraft>) => set({ ...patch, after: false });
	const onKeyDown = (e: KeyboardEvent) => {
		const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
		const kind = (e.target as HTMLElement).dataset["kind"] as MonthKind | undefined;
		if (step === 0 || kind === undefined || e.isComposing) return;
		e.preventDefault();
		const next = MONTH_KINDS[(MONTH_KINDS.indexOf(kind) + step + MONTH_KINDS.length) % MONTH_KINDS.length]!;
		pick({ monthKind: next });
		groupRef.current?.querySelector<HTMLElement>(`[data-kind="${next}"]`)?.focus();
	};
	const radio = (kind: MonthKind, label: string, note?: string) => (
		<button
			type="button"
			role="radio"
			class="cp-repeat-radio"
			data-kind={kind}
			aria-checked={!draft.after && draft.monthKind === kind}
			tabIndex={draft.monthKind === kind ? 0 : -1}
			onClick={() => pick({ monthKind: kind })}
		>
			<i />
			<span>
				{label}
				{note !== undefined && <small>{` ${note}`}</small>}
			</span>
		</button>
	);
	const select = (label: string, value: string, options: readonly { value: string; label: string }[], onValue: (value: string) => void) => (
		<span class="cp-repeat-select">
			<select aria-label={label} value={value} onChange={(e) => onValue(e.currentTarget.value)}>
				<SelectOptions options={options} chosen={value} />
			</select>
			<Icon host={host} icon={ICON.chevronDown} />
		</span>
	);
	return (
		<>
			<SrOnly id={id}>Day of the month</SrOnly>
			<div ref={groupRef} class={`cp-repeat-month${draft.after ? " is-faded" : ""}`} role="radiogroup" aria-labelledby={id} onKeyDown={onKeyDown}>
				<div>{radio("day", `On the ${ordinal(draft.monthDay)}`, draft.monthDay > 28 ? "or the last day" : undefined)}</div>
				<div>
					{radio("nth", "On the")}
					{select("Which one", String(draft.nthN), NTH_OPTIONS.map((o) => ({ value: String(o.n), label: o.label })), (n) => pick({ monthKind: "nth", nthN: Number(n) as NthValue }))}
					{select("Weekday", draft.nthWeekday, weekdaysFrom(weekStart).map((d) => ({ value: d, label: WEEKDAY_LONG[d] })), (d) => pick({ monthKind: "nth", nthWeekday: d as Weekday }))}
				</div>
				<div>{radio("lastDay", "On the last day")}</div>
			</div>
		</>
	);
}

/** The month the end date is picked in, with a line to type it: a day, or Enter on a date, sets it. */
function EndDate(props: PickerEnv & { titleId: string; date: LocalDate; onBack: () => void; onPick: (date: LocalDate) => void }) {
	const { host, date, today, onPick } = props;
	const [text, setText] = useState(date === "" ? "" : fullDate(date));
	const month = useMonthView(date === "" ? props.anchor : date);
	const textRef = useRef<HTMLInputElement>(null);
	const isEmpty = text.trim() === "";
	const spec = isEmpty ? undefined : props.readDate(text)?.spec;
	const typed = spec?.kind === "date" ? spec.date : null;
	const type = (value: string) => {
		setText(value);
		const read = value.trim() === "" ? undefined : props.readDate(value)?.spec;
		if (read?.kind === "date") month.show(read.date, false);
	};
	return (
		<div class="cp-repeat-custom is-end" onKeyDown={(e) => typeFromDay(e, textRef.current)}>
			<FaceHead host={host} titleId={props.titleId} title="End date" onBack={props.onBack} />
			<DateField
				host={host}
				inputRef={textRef}
				placeholder="Type a date, such as Mar 31"
				text={text}
				problem={isEmpty || typed !== null ? null : spec === undefined ? NOT_A_DATE_TEXT : DATE_WITHOUT_TIME_TEXT}
				onText={type}
				onEnter={() => {
					if (typed !== null) onPick(typed);
				}}
			/>
			<div class="cp-month">
				<MonthGrid setIcon={(el, icon) => host.setIcon(el, icon)} view={month} picked={typed ?? ""} today={today} weekStart={props.weekStart} minWeeks={6} onPick={onPick} />
			</div>
		</div>
	);
}

// -- Both faces -----------------------------------------------------------------------------

/** What the picker edits and what becomes of it: `onDone` gets the new value (null = Never). `explicitFor`: see RepeatPresets. */
type FacesProps = PickerEnv & { value: RepeatChoice | null; explicitFor?: LocalDate; onDone: (choice: RepeatChoice | null) => void };

/** Presets, then Custom, inside a popover of the caller's, which the text `titleId` names. */
export function RepeatFaces(props: FacesProps & { titleId: string }) {
	const { titleId } = props;
	const [face, setFace] = useState<"presets" | "custom">("presets");
	const [cameBack, setCameBack] = useState(false);
	if (face === "custom") {
		return (
			<RepeatCustom
				{...props}
				onBack={() => {
					setCameBack(true);
					setFace("presets");
				}}
			/>
		);
	}
	return (
		<>
			<SrOnly id={titleId}>Repeat</SrOnly>
			<RepeatPresets {...props} labelledBy={titleId} cameBack={cameBack} onPick={props.onDone} onCustom={() => setFace("custom")} />
		</>
	);
}

/**
 * The faces in place under their button, in Quick Add's "All fields". `onClose` closes it without a change (Escape).
 * Escape closes only the picker: the key stops here, so no dialog or view around it also acts.
 */
export function RepeatPicker(props: FacesProps & { onClose: () => void }) {
	const titleId = useUniqueId("cp-repeat-pop");
	const rootRef = useRef<HTMLDivElement>(null);
	return (
		<div {...popoverBox(rootRef, titleId, props.onClose)} class="cp-pop cp-repeat-pop is-inline">
			<div class="cp-pop-body">
				<RepeatFaces {...props} titleId={titleId} />
			</div>
		</div>
	);
}

// -- The Repeat field ------------------------------------------------------------------------

/**
 * A `cp-field` whose button shows the rule ("Never" when none) and opens the picker in place under it: the Repeat field
 * of Quick Add's "All fields". Focus returns to the button when the picker closes.
 */
export function RepeatField(props: {
	host: IconHost;
	/** What the button shows. */
	text: string;
	value: RepeatChoice | null;
	/** Read while the picker is open only. */
	env: () => PickerEnv;
	onChange: (choice: RepeatChoice | null) => void;
	disabled?: boolean;
	title?: string;
	/**
	 * The owner decides whether the picker is open: the Quick Add modal closes it on Escape before it closes itself
	 * (Obsidian's Modal handles Escape before our own handlers do).
	 */
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { open } = props;
	const id = useUniqueId("cp-repeat-field");
	const buttonRef = useRef<HTMLButtonElement>(null);
	const close = () => props.onOpenChange(false);
	// Whoever closes the picker (Done, Escape, the Quick Add modal's Escape), focus goes back to its button.
	const wasOpen = useRef(false);
	useLayoutEffect(() => {
		if (wasOpen.current && !open) buttonRef.current?.focus();
		wasOpen.current = open;
	}, [open]);
	return (
		<div class={`cp-field cp-repeat-field${open ? " is-open" : ""}`}>
			<span id={`${id}-label`}>Repeat</span>
			<button
				ref={buttonRef}
				id={`${id}-button`}
				type="button"
				class="cp-repeat-button"
				aria-labelledby={`${id}-label ${id}-button`}
				aria-haspopup="dialog"
				aria-expanded={open}
				disabled={props.disabled}
				title={props.title}
				onClick={() => props.onOpenChange(!open)}
			>
				<Icon host={props.host} icon={ICON.repeat} cls="cp-repeat-button-icon" />
				<span class="cp-repeat-button-text">{props.text}</span>
			</button>
			{open && (
				<RepeatPicker
					{...props.env()}
					value={props.value}
					onDone={(choice) => {
						props.onChange(choice);
						close();
					}}
					onClose={close}
				/>
			)}
		</div>
	);
}
