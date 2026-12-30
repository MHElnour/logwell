import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { type QueryContext, quadrantOf } from "../domain/queries";
import { quadrantFlags } from "../domain/matrix";
import { explicitRule } from "../domain/recurrence";
import { shownRepeat } from "../domain/repeat";
import { DURATION_RANGE_MESSAGE, doesRepeat, durationMinutesOf } from "../domain/tasks";
import { dateSpecDate, dateSpecWallDate } from "../domain/time";
import { type DateSpec, INBOX_NAME, type Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { updateTask } from "./actions";
import { CategoryIcon, Icon, SrOnly } from "./common";
import { DATE_POPOVER, DateEditor } from "./DateEditor";
import { dateReader } from "./DateField";
import { type DateInputs, SUBTASK_LIST_TEXT, dateTone, formatDateSpec, formatDuration } from "./format";
import type { UiHost } from "./host";
import { focusOpener } from "./LinePopover";
import { DurationPresets } from "./DurationPresets";
import { useStableCallback, useUniqueId } from "./hooks";
import { ICON, categoryText } from "./icons";
import { QUADRANT_INFO, QUADRANT_LIST } from "./matrix/quadrants";
import { OptionList } from "./OptionList";
import { type OpenProperty, type PropertyId, PropertyRow } from "./PropertyRow";
import { type RepeatChoice, repeatRowText, sameChoice } from "./repeat";
import { setRepeat } from "./repeatActions";
import { RepeatFaces } from "./RepeatPicker";

/** The task can be deleted from elsewhere while its editor is open: there is nothing to save an entry to. */
const isGone = (host: UiHost, task: Task): boolean => !host.app.store.state.tasks.has(task.id);

/**
 * The task's properties in the details: one row each, edited in a popover, one at a time. Which one is open is the pane's,
 * because "Edit repeat…" in a row menu opens the Repeat row while the rows are still folded.
 */
export function TaskProperties(props: {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	task: Task;
	/** The date a repeating task stands on, or a single task's own. */
	schedule: DateSpec | null;
	open: OpenProperty | null;
	onOpen: (id: PropertyId) => void;
	onClose: (n: number) => void;
}) {
	const { host, state, ctx, task, schedule, open, onOpen, onClose } = props;
	const rec = task.recurrence;
	const repeat = shownRepeat(task, ctx);
	const repeats = doesRepeat(task);
	const { weekStart } = host.settings();
	const listRef = useRef<HTMLDivElement>(null);
	/** The minutes typed in the Duration row and not saved yet. */
	const minutes = useRef<string | null>(null);
	/** The dates entered in the Scheduled and Deadline rows and not saved yet. */
	const dates = { scheduled: useRef<DateInputs | null>(null), deadline: useRef<DateInputs | null>(null) };
	// The day the date row shows, which names what an entry moves.
	const current = rec === null || schedule === null ? null : host.app.tasks.noteDay(task.id);
	// The rule in force today, which a change made now replaces. Spelled out from the rule's own anchor (not from the date
	// on screen), so the line and a Custom → Done agree with the row's repeat mark.
	const repeatChoice: RepeatChoice | null = repeat === null ? null : { rule: explicitRule(repeat.rule, repeat.anchor), end: repeat.end };
	// The picker names weekdays and days from the current occurrence (the series' first date may be long past), and
	// its Weekly and Monthly presets store them, so the hint and the stored rule agree. A moved date counts as the rule gives it.
	// They are days of the zone the time is in, as the rule stores them: from another zone the row can show the day before or after.
	// A task that keeps its own repeat starts a new rule on the date it shows.
	const repeatAnchor =
		task.repeat !== null && schedule !== null ? dateSpecDate(schedule, task.repeat.start.kind === "datetime" ? task.repeat.start.tz : ctx.zone) : (current ?? rec?.anchor ?? (schedule === null ? ctx.today : dateSpecWallDate(schedule)));
	const category = state.categories.get(task.categoryId);
	const quadrant = quadrantOf(task);

	const row = (id: PropertyId) => ({ host, id, open: open?.id === id ? open : null, onOpen: () => onOpen(id), onClose });
	const rowOf = (id: PropertyId) => listRef.current?.querySelector<HTMLElement>(`[data-prop="${id}"]`) ?? null;
	/** Closes the editor before a write that may ask something: the question then gives the focus back to the row. */
	const leave = (id: PropertyId) => {
		const el = rowOf(id);
		if (el?.contains(el.ownerDocument.activeElement) === true) focusOpener(el);
		if (open?.id === id) onClose(open.n);
	};

	// `current` is the date the row shows, which may no longer be the current one when a waiting entry arrives. It can ask which
	// dates move. Refused or cancelled, the row still shows the stored date.
	const saveDate = (id: "scheduled" | "deadline", spec: DateSpec | null) => {
		if (!isGone(host, task)) void updateTask(host, task, { [id]: spec }, id === "scheduled" ? (current ?? undefined) : undefined);
	};
	const dateRow = (id: "scheduled" | "deadline", label: string, icon: ComponentChildren, value: DateSpec | null, isSeries: boolean) => (
		<PropertyRow
			{...row(id)}
			pop={DATE_POPOVER}
			entry={dates[id]}
			icon={icon}
			label={label}
			value={value === null ? "None" : formatDateSpec(value, ctx.zone, ctx.today, ", ")}
			isNone={value === null}
			isLate={task.status !== "completed" && dateTone(value, ctx.zone, ctx.today) === "overdue"}
			onClear={
				value === null || isSeries
					? undefined
					: () => {
							leave(id);
							saveDate(id, null);
						}
			}
		>
			{(titleId) => (
				<DateEditor
					host={host}
					ctx={ctx}
					titleId={titleId}
					title={label}
					value={value}
					day={id === "scheduled" ? current : null}
					waiting={dates[id]}
					// Clearing the date of a repeating task would end the series: the repeat is changed in the Repeat row.
					canClear={!isSeries}
					onSave={(spec) => saveDate(id, spec)}
					onClose={() => leave(id)}
				/>
			)}
		</PropertyRow>
	);

	return (
		<div class="cp-details-fields" ref={listRef}>
			{dateRow("scheduled", "Scheduled", <Icon host={host} icon={ICON.railCalendar} />, schedule, repeats)}
			{/* A subtask does not repeat. */}
			{task.parentId === null && (
				<PropertyRow {...row("repeat")} pop={{ cls: "cp-repeat-pop" }} icon={<Icon host={host} icon={ICON.repeat} />} label="Repeat" value={repeatRowText(repeatChoice, repeat?.anchor ?? repeatAnchor, ctx.today, weekStart, ctx.zone)} isNone={repeat === null}>
					{(titleId) => (
						<RepeatFaces
							titleId={titleId}
							host={host}
							value={repeatChoice}
							anchor={repeatAnchor}
							today={ctx.today}
							weekStart={weekStart}
							// "Yearly" keeps the date of a yearly repeat; a series keeps its first date whatever its rule.
							seriesAnchor={rec?.anchor ?? (repeat?.rule.freq === "yearly" ? repeat.anchor : undefined)}
							explicitFor={repeatAnchor}
							datesOf={(choice, n) => host.app.recurrence.datesAfterEdit(task.id, choice.rule, choice.end, n)}
							readDate={dateReader(host, ctx.zone)}
							onDone={(choice) => {
								leave("repeat");
								// The picker hands back what it was given when nothing changed: that is no edit (no version, no notice).
								if (!sameChoice(choice, repeatChoice)) void setRepeat(host, task, choice, repeatAnchor);
							}}
						/>
					)}
				</PropertyRow>
			)}
			{/* A repeating task has no deadline, so the row is not offered (a deadline is cleared when it starts repeating). */}
			{!repeats && dateRow("deadline", "Deadline", <Icon host={host} icon={ICON.deadline} />, task.deadline, false)}
			<PropertyRow
				{...row("duration")}
				pop={{ focus: "input" }}
				entry={minutes}
				icon={<Icon host={host} icon={ICON.duration} />}
				label="Duration"
				value={task.plannedDurationMin === null ? "None" : formatDuration(task.plannedDurationMin)}
				isNone={task.plannedDurationMin === null}
				onClear={
					task.plannedDurationMin === null
						? undefined
						: () => {
								leave("duration");
								void updateTask(host, task, { plannedDurationMin: null });
							}
				}
			>
				{(titleId) => <DurationEditor host={host} task={task} entry={minutes} titleId={titleId} onClose={() => leave("duration")} />}
			</PropertyRow>
			<PropertyRow
				{...row("list")}
				pop={{ cls: "cp-list-pop" }}
				icon={<CategoryIcon host={host} list={category} />}
				label="List"
				value={category?.name ?? INBOX_NAME}
				offReason={task.parentId === null ? undefined : SUBTASK_LIST_TEXT}
			>
				{(titleId) => (
					<>
						<SrOnly id={titleId}>List</SrOnly>
						<OptionList
							options={host.app.categories.list().map((c) => ({ id: c.id, label: categoryText(c), title: categoryText(c), icon: <CategoryIcon host={host} list={c} /> }))}
							value={task.categoryId}
							labelledBy={titleId}
							host={host}
							onPick={(categoryId) => {
								leave("list");
								void updateTask(host, task, { categoryId });
							}}
						/>
					</>
				)}
			</PropertyRow>
			<PropertyRow {...row("matrix")} pop={{ cls: "cp-list-pop" }} icon={<Icon host={host} icon={ICON.railMatrix} />} label="Matrix" value={QUADRANT_INFO[quadrant].title} isNone={quadrant === "neither"}>
				{(titleId) => (
					<>
						<SrOnly id={titleId}>Matrix</SrOnly>
						<OptionList
							options={QUADRANT_LIST.map((q) => ({ id: q.id, label: q.title }))}
							value={quadrant}
							labelledBy={titleId}
							host={host}
							onPick={(q) => {
								leave("matrix");
								void updateTask(host, task, quadrantFlags(q));
							}}
						/>
					</>
				)}
			</PropertyRow>
		</div>
	);
}

/**
 * Preset lengths, and any other in minutes. What is typed waits in `entry` and is saved when the editor closes, however it
 * does, unless it is out of range or the row dropped it.
 */
function DurationEditor(props: { host: UiHost; task: Task; entry: { current: string | null }; titleId: string; onClose: () => void }) {
	const { host, task, entry, titleId, onClose } = props;
	const stored = task.plannedDurationMin?.toString() ?? "";
	const [value, setValue] = useState(stored);
	const minutesId = useUniqueId("cp-duration");
	// Another stored duration takes the place of what is typed.
	const shown = useRef(stored);
	if (shown.current !== stored) {
		shown.current = stored;
		entry.current = null;
		setValue(stored);
	}
	const isBad = durationMinutesOf(value) === undefined;
	const enter = (text: string) => {
		entry.current = text;
		setValue(text);
	};
	const save = useStableCallback(() => {
		const plannedDurationMin = entry.current === null ? undefined : durationMinutesOf(entry.current);
		entry.current = null;
		if (isGone(host, task)) return;
		if (plannedDurationMin !== undefined && plannedDurationMin !== task.plannedDurationMin) void updateTask(host, task, { plannedDurationMin });
	});
	useLayoutEffect(() => save, []);
	return (
		<div class="cp-duration">
			<SrOnly id={titleId}>Duration</SrOnly>
			<DurationPresets
				labelledBy={titleId}
				value={value}
				onPick={(picked) => {
					entry.current = picked;
					onClose();
				}}
			/>
			<label class={`cp-details-field${isBad ? " is-bad" : ""}`} for={minutesId}>
				<Icon host={host} icon={ICON.duration} />
				<span>Minutes</span>
				<input
					id={minutesId}
					type="text"
					inputMode="numeric"
					placeholder="None"
					value={value}
					aria-invalid={isBad}
					aria-describedby={isBad ? `${minutesId}-problem` : undefined}
					onFocus={(e) => e.currentTarget.select()}
					onInput={(e) => enter(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.isComposing && !isBad) onClose();
					}}
				/>
			</label>
			{isBad && (
				<p class="cp-hint cp-details-field-hint is-problem" id={`${minutesId}-problem`} role="alert">
					{DURATION_RANGE_MESSAGE}
				</p>
			)}
		</div>
	);
}
