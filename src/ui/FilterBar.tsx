import type { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import {
	type DateFilter,
	type QueryContext,
	type StatusFilter,
	type TaskFilter,
	type TaskSort,
	emptyFilter,
	isFilterActive,
} from "../domain/queries";
import { monthDayText } from "../domain/recurrence";
import { tagsByLabel } from "../domain/tags";
import { type LocalDate, PRIORITIES, type Priority, priorityLabel } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { Icon, SrOnly } from "./common";
import { DateField, dateReader, readDay, typeFromDay } from "./DateField";
import { absoluteDate, fullDate } from "./format";
import type { UiHost } from "./host";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";
import { LinePopover, focusOpener } from "./LinePopover";
import { QUADRANT_LIST } from "./matrix/quadrants";
import { MonthGrid, useMonthView } from "./MonthPicker";
import { type Option, OptionList, listOptions } from "./OptionList";
import { Segmented } from "./Segmented";
import { toggle } from "./ViewMenu";

// The filters of Search: a row of pills, each with a card of its own. Lists, tags (any/all), date, status, description
// note, priority and matrix quadrant, combined with AND. No query language. Sort by is a pill too but not a filter: it
// does not count as active and Clear keeps it.

const DATE_OPTIONS: Option<DateFilter>[] = [
	{ id: "any", label: "Any date" },
	{ id: "overdue", label: "Overdue" },
	{ id: "today", label: "Today" },
	{ id: "next7", label: "Next 7 days" },
	{ id: "none", label: "No date" },
	{ id: "range", label: "Date range" },
];

const STATUS_OPTIONS: Option<StatusFilter>[] = [
	{ id: "all", label: "All" },
	{ id: "open", label: "Open" },
	{ id: "completed", label: "Completed" },
];

const NOTE_OPTIONS: Option<TaskFilter["hasNote"]>[] = [
	{ id: "any", label: "Any" },
	{ id: "yes", label: "Has a note" },
	{ id: "no", label: "No note" },
];

const SORT_OPTIONS: Option<TaskSort>[] = [
	{ id: "manual", label: "Default order" },
	{ id: "priority", label: "Priority" },
];

const labelOf = <T extends string>(options: readonly Option<T>[], id: T): string => options.find((o) => o.id === id)!.label;
const selectedText = (picks: readonly unknown[]): string | null => (picks.length === 0 ? null : `${picks.length} selected`);

function dateText(f: TaskFilter, today: LocalDate): string {
	if (f.date !== "range") return labelOf(DATE_OPTIONS, f.date);
	if (f.from !== null && f.to !== null) return `${absoluteDate(f.from, today)} – ${absoluteDate(f.to, today)}`;
	if (f.from !== null) return `From ${absoluteDate(f.from, today)}`;
	return f.to === null ? "Date range" : `Until ${absoluteDate(f.to, today)}`;
}

/** What a card opens with the focus on: the Tab stop of its list, or the day its month stands on. */
const CARD_FOCUS = '[role="option"][tabindex="0"], .cp-cal-day[tabindex="0"]';

/**
 * A filter as a pill: its name and a chevron, tinted while it is on, with a card under it. A click, Enter, Space or the
 * down arrow opens the card. What is picked is not drawn, so a pill keeps its width; its accessible name tells it.
 */
function FilterPill(props: {
	host: UiHost;
	name: string;
	/** Names the card; `name` without it. */
	title?: string;
	/** What is picked; null while the filter is off. */
	value: string | null;
	cls?: string;
	cardCls?: string;
	/** Runs before the card opens. */
	onOpen?: () => void;
	/** What stays above the part of the card that scrolls. */
	head?: ComponentChildren;
	children: (titleId: string, close: () => void) => ComponentChildren;
}) {
	const { host, name, value } = props;
	const [isOpen, setIsOpen] = useState(false);
	const titleId = useUniqueId("cp-filter-title");
	// Named by a hidden text inside the button, read once: an aria-label would show as a tooltip.
	const nameId = useUniqueId("cp-filter-name");
	const open = () => {
		props.onOpen?.();
		setIsOpen(true);
	};
	const close = () => setIsOpen(false);
	return (
		<span class={`cp-pop-line cp-filter-pill ${props.cls ?? ""}${value === null ? "" : " is-on"}`}>
			<button
				type="button"
				class="cp-filter-pill-main"
				aria-labelledby={nameId}
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				onClick={() => (isOpen ? close() : open())}
				onKeyDown={(e) => {
					if (e.key !== "ArrowDown") return;
					e.preventDefault();
					e.stopPropagation();
					if (!isOpen) open();
				}}
			>
				<span>{name}</span>
				<Icon host={host} icon={ICON.chevronDown} />
				<SrOnly id={nameId}>{`${name}, ${value ?? "off"}`}</SrOnly>
			</button>
			{isOpen && (
				<LinePopover
					cls={`cp-filter-pop ${props.cardCls ?? "cp-filter-list-pop"}`}
					focus={CARD_FOCUS}
					align="from-start"
					shrinks
					titleId={titleId}
					head={props.head}
					onClose={close}
				>
					<SrOnly id={titleId}>{props.title ?? name}</SrOnly>
					{props.children(titleId, close)}
				</LinePopover>
			)}
		</span>
	);
}

type End = "from" | "to";
const END_NAME: Record<End, string> = { from: "From", to: "To" };

/** The two ends of a date range: a switch between them, a line to type a day and a month to pick it from. Either may stay empty. */
function DateRange(props: {
	host: UiHost;
	ctx: QueryContext;
	filter: TaskFilter;
	set: (patch: Partial<TaskFilter>) => void;
	onBack: () => void;
	onDone: () => void;
}) {
	const { host, ctx, filter: f, set } = props;
	const [end, setEnd] = useState<End>(f.from !== null && f.to === null ? "to" : "from");
	/** What is typed in the line; null while it shows the day of the end. */
	const [typed, setTyped] = useState<string | null>(null);
	const month = useMonthView(f[end] ?? ctx.today);
	const textRef = useRef<HTMLInputElement>(null);
	const switchId = useUniqueId("cp-range-end");
	const readDate = dateReader(host, ctx.zone);
	const day = f[end];
	const problem = typed === null ? null : readDay(readDate, typed).problem;

	const switchTo = (next: End) => {
		setEnd(next);
		setTyped(null);
		const date = f[next];
		if (date !== null) month.show(date, false);
	};
	const type = (text: string) => {
		setTyped(text);
		const read = readDay(readDate, text);
		if (read.problem !== null) return;
		if (read.day !== null) month.show(read.day, false);
		set({ [end]: read.day });
	};
	const pick = (date: LocalDate) => {
		set({ [end]: date });
		setTyped(null);
		// With no To yet, the next pick is the To.
		if (end === "from" && f.to === null) setEnd("to");
		month.show(date, true);
	};

	return (
		<div class="cp-date-editor" onKeyDown={(e) => typeFromDay(e, textRef.current)}>
			<button type="button" class="cp-pop-back" title="Back" onClick={props.onBack}>
				<Icon host={host} icon={ICON.chevronLeft} />
				<span>Date range</span>
			</button>
			<SrOnly id={switchId}>Which day</SrOnly>
			<Segmented
				cls="is-even"
				labelledBy={switchId}
				value={end}
				options={(["from", "to"] as const).map((id) => ({ id, label: `${END_NAME[id]}: ${f[id] === null ? "any" : monthDayText(f[id])}` }))}
				onPick={switchTo}
			/>
			<DateField
				host={host}
				inputRef={textRef}
				label={`Type a date: ${END_NAME[end]}`}
				placeholder={end === "from" ? "Type the first day" : "Type the last day"}
				text={typed ?? (day === null ? "" : fullDate(day))}
				problem={problem}
				onText={type}
				onEnter={() => {
					if (problem === null) props.onDone();
				}}
			/>
			<div class="cp-month">
				<MonthGrid host={host} view={month} picked={day ?? ""} today={ctx.today} weekStart={host.settings().weekStart} minWeeks={6} onPick={pick} />
			</div>
			<div class="cp-pop-foot">
				<button
					type="button"
					class="cp-pop-clear"
					onClick={() => {
						set({ from: null, to: null });
						setEnd("from");
						setTyped(null);
					}}
				>
					Clear
				</button>
				<button type="button" class="cp-pop-ok" onClick={props.onDone}>
					OK
				</button>
			</div>
		</div>
	);
}

/** The Date pill. Its card has two faces: the choices, and for Date range the editor of the range. */
function DatePill(props: { host: UiHost; ctx: QueryContext; filter: TaskFilter; set: (patch: Partial<TaskFilter>) => void }) {
	const { host, ctx, filter: f, set } = props;
	/** "back" is the choices after the range: the focus goes to the chosen one. */
	const [face, setFace] = useState<"list" | "back" | "range">("list");
	return (
		<FilterPill
			host={host}
			name="Date"
			value={f.date === "any" ? null : dateText(f, ctx.today)}
			cardCls={`cp-filter-date-pop ${face === "range" ? "cp-date-editor-pop" : "cp-filter-list-pop"}`}
			onOpen={() => setFace(f.date === "range" ? "range" : "list")}
		>
			{(titleId, close) =>
				face === "range" ? (
					<DateRange host={host} ctx={ctx} filter={f} set={set} onBack={() => setFace("back")} onDone={close} />
				) : (
					<OptionList
						options={DATE_OPTIONS.map((o) => (o.id === "range" ? { ...o, tail: <Icon host={host} icon={ICON.chevronRight} /> } : o))}
						value={f.date}
						labelledBy={titleId}
						host={host}
						autoFocus={face === "back"}
						onPick={(date) => {
							if (date === "range") setFace("range");
							else close();
							set({ date });
						}}
					/>
				)
			}
		</FilterPill>
	);
}

export function FilterBar(props: {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	filter: TaskFilter;
	defaultStatus: StatusFilter;
	onChange: (f: TaskFilter) => void;
	/** The search field and what stands between it and the pills. Clear stands above them. */
	children: ComponentChildren;
}) {
	const { host, state, ctx, filter: f, onChange } = props;
	const barRef = useRef<HTMLDivElement>(null);
	const labelId = useUniqueId("cp-filters-label");
	const tagMatchId = useUniqueId("cp-tag-match");
	const set = (patch: Partial<TaskFilter>) => onChange({ ...f, ...patch });

	/** The card of a filter with one value: a pick closes it. */
	const pickOne =
		<T extends string>(options: readonly Option<T>[], value: T, onPick: (id: T) => void) =>
		(titleId: string, close: () => void) => (
			<OptionList
				options={options}
				value={value}
				labelledBy={titleId}
				host={host}
				onPick={(id) => {
					close();
					onPick(id);
				}}
			/>
		);
	/** The card of a filter with several values: a pick ticks or unticks, and the card stays. */
	const pickSeveral =
		<T extends string>(options: () => readonly Option<T>[], values: T[], onPick: (values: T[]) => void) =>
		(titleId: string) => (
			<OptionList options={options()} value={values} labelledBy={titleId} host={host} onPick={(id) => onPick(toggle(values, id))} />
		);

	return (
		<>
			{isFilterActive(f, props.defaultStatus) && (
				<button
					type="button"
					class="cp-link-button cp-filter-clear"
					aria-label="Clear filters"
					onClick={() => {
						onChange({ ...emptyFilter(props.defaultStatus), sort: f.sort });
						focusOpener(barRef.current!);
					}}
				>
					Clear
				</button>
			)}
			{props.children}
			<div ref={barRef} class="cp-filter-bar" role="group" aria-labelledby={labelId}>
				<SrOnly id={labelId}>Filters</SrOnly>
				<FilterPill host={host} name="Lists" value={selectedText(f.categoryIds)}>
					{pickSeveral(
						() => listOptions(host, host.app.categories.list()),
						f.categoryIds,
						(categoryIds) => set({ categoryIds }),
					)}
				</FilterPill>
				{state.tags.size > 0 && (
					<FilterPill
						host={host}
						name="Tags"
						value={selectedText(f.tagKeys)}
						head={
							<div class="cp-picker-head">
								<SrOnly id={tagMatchId}>Tag match</SrOnly>
								<Segmented
									cls="is-even"
									labelledBy={tagMatchId}
									value={f.tagMode}
									options={[
										{ id: "any", label: "Any" },
										{ id: "all", label: "All" },
									]}
									onPick={(tagMode) => set({ tagMode })}
								/>
							</div>
						}
					>
						{pickSeveral(
							() => tagsByLabel(state.tags).map(({ tag, label }) => ({ id: tag.key, label: `#${label}`, title: `#${label}` })),
							f.tagKeys,
							(tagKeys) => set({ tagKeys }),
						)}
					</FilterPill>
				)}
				<DatePill host={host} ctx={ctx} filter={f} set={set} />
				<FilterPill host={host} name="Status" value={f.status === props.defaultStatus ? null : labelOf(STATUS_OPTIONS, f.status)}>
					{pickOne(STATUS_OPTIONS, f.status, (status) => set({ status }))}
				</FilterPill>
				<FilterPill host={host} name="Note" title="Description note" value={f.hasNote === "any" ? null : labelOf(NOTE_OPTIONS, f.hasNote)}>
					{pickOne(NOTE_OPTIONS, f.hasNote, (hasNote) => set({ hasNote }))}
				</FilterPill>
				<FilterPill host={host} name="Priority" value={selectedText(f.priorities)}>
					{pickSeveral(
						() =>
							PRIORITIES.map((p) => ({
								id: String(p),
								label: priorityLabel(p),
								icon: <Icon host={host} icon={ICON.flag} cls={`cp-flag-${p}`} />,
							})),
						f.priorities.map(String),
						(picks) => set({ priorities: picks.map(Number) as Priority[] }),
					)}
				</FilterPill>
				<FilterPill host={host} name="Matrix" value={selectedText(f.quadrants)}>
					{pickSeveral(
						() => QUADRANT_LIST.map((q) => ({ id: q.id, label: q.title })),
						f.quadrants,
						(quadrants) => set({ quadrants }),
					)}
				</FilterPill>
				<FilterPill host={host} name="Sort by" cls="cp-filter-sort" value={f.sort === "manual" ? null : labelOf(SORT_OPTIONS, f.sort)}>
					{pickOne(SORT_OPTIONS, f.sort, (sort) => set({ sort }))}
				</FilterPill>
			</div>
		</>
	);
}
