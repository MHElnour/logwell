import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { type QueryContext, quadrantOf } from "../domain/queries";
import { quadrantFlags } from "../domain/matrix";
import { explicitRule, ruleAt, ruleDay } from "../domain/recurrence";
import { DURATION_RANGE_MESSAGE, isDurationMinutes } from "../domain/tasks";
import { dateSpecDate } from "../domain/time";
import { type DateSpec, INBOX_NAME, type Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { updateTask } from "./actions";
import { CategoryIcon, DateSpecField, Icon, SrOnly } from "./common";
import { dateTone, formatDateSpec, formatDuration } from "./format";
import type { UiHost } from "./host";
import { DurationPresets } from "./DurationPresets";
import { useStableCallback, useUniqueId } from "./hooks";
import { ICON, categoryText } from "./icons";
import { QUADRANT_INFO, QUADRANT_LIST } from "./matrix/quadrants";
import { OptionList } from "./OptionList";
import { type OpenProperty, type PropertyId, PropertyRow } from "./PropertyRow";
import { type RepeatChoice, repeatLine, sameChoice } from "./repeat";
import { setRepeat } from "./repeatActions";
import { RepeatFaces } from "./RepeatPicker";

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
	/** Opens the row, with the focus in its input `input` when given. */
	onOpen: (id: PropertyId, input?: number) => void;
	onClose: (n: number) => void;
}) {
	const { host, state, ctx, task, schedule, open, onOpen, onClose } = props;
	const rec = task.recurrence;
	const listRef = useRef<HTMLDivElement>(null);
	/** The minutes typed in the Duration row and not saved yet. */
	const minutes = useRef<string | null>(null);
	// The day the date row shows, which names what an entry moves.
	const current = rec === null || schedule === null ? null : host.app.tasks.noteDay(task.id);
	// Spelled out from the rule's own anchor (not from the date on screen), so the line and a Custom → Done agree with the row's repeat mark.
	const repeatChoice: RepeatChoice | null = rec === null ? null : { rule: explicitRule(ruleAt(rec, ctx.today), rec.anchor), end: rec.end };
	// The picker names weekdays and days from the current occurrence (the series' first date may be long past), and
	// its Weekly and Monthly presets store them, so the hint and the stored rule agree. A moved date counts as the rule gives it.
	const repeatAnchor = current !== null ? ruleDay(rec, current, ctx.zone) : rec !== null ? rec.anchor : schedule !== null ? dateSpecDate(schedule, ctx.zone) : ctx.today;
	const category = state.categories.get(task.categoryId);
	const quadrant = quadrantOf(task);

	const row = (id: PropertyId) => ({ host, id, open: open?.id === id ? open : null, onOpen: () => onOpen(id), onClose });
	const rowOf = (id: PropertyId) => listRef.current?.querySelector<HTMLElement>(`[data-prop="${id}"]`) ?? null;
	/** Closes the editor before a write that may ask something: the question then gives the focus back to the row. */
	const leave = (id: PropertyId) => {
		const el = rowOf(id);
		if (el?.contains(el.ownerDocument.activeElement) === true) el.querySelector<HTMLElement>(".cp-prop-hit")?.focus();
		if (open?.id === id) onClose(open.n);
	};

	const saveDate = async (id: "scheduled" | "deadline", spec: DateSpec | null) => {
		const el = rowOf(id);
		const input = [...(el?.querySelectorAll("input") ?? [])].findIndex((i) => i === i.ownerDocument.activeElement);
		const isSeries = id === "scheduled" && rec !== null;
		// It can ask which dates move.
		if (isSeries) leave(id);
		// Clearing the date of a repeating task would end the series: the repeat is changed in the Repeat row.
		if (isSeries && spec === null) host.notify("Change the repeat instead of clearing the date.");
		// `current` is the date the row shows, which may no longer be the current one when a waiting entry arrives.
		else if (await updateTask(host, task, id === "scheduled" ? { scheduled: spec } : { deadline: spec }, id === "scheduled" ? (current ?? undefined) : undefined)) return;
		// Refused: the editor starts again with the stored date, unless the user has left it before or since, or the row is gone.
		if (el === null || !el.isConnected || input < 0) return;
		const { activeElement, body } = el.ownerDocument;
		if (activeElement === body || el.contains(activeElement)) onOpen(id, input);
	};
	const dateRow = (id: "scheduled" | "deadline", label: string, icon: ComponentChildren, value: DateSpec | null, isSeries: boolean) => (
		<PropertyRow
			{...row(id)}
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
							void saveDate(id, null);
						}
			}
		>
			{(titleId) => (
				<div
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.isComposing) leave(id);
					}}
				>
					<SrOnly id={titleId}>{label}</SrOnly>
					<DateSpecField label={label} value={value} zone={ctx.zone} whenDone={isSeries} onChange={(spec) => void saveDate(id, spec)} />
				</div>
			)}
		</PropertyRow>
	);

	return (
		<div class="cp-details-fields" ref={listRef}>
			{dateRow("scheduled", "Scheduled", <Icon host={host} icon={ICON.railCalendar} />, schedule, rec !== null)}
			{/* A subtask does not repeat. */}
			{task.parentId === null && (
				<PropertyRow {...row("repeat")} popCls="cp-repeat-pop" icon={<Icon host={host} icon={ICON.repeat} />} label="Repeat" value={repeatLine(repeatChoice, repeatAnchor, ctx.today, false, rec?.anchor)} isNone={rec === null}>
					{(titleId) => (
						<RepeatFaces
							titleId={titleId}
							checks={host}
							value={repeatChoice}
							anchor={repeatAnchor}
							today={ctx.today}
							weekStart={host.settings().weekStart}
							seriesAnchor={rec?.anchor}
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
			{rec === null && dateRow("deadline", "Deadline", <Icon host={host} icon={ICON.deadline} />, task.deadline, false)}
			<PropertyRow
				{...row("duration")}
				onOpen={() => onOpen("duration", 0)}
				icon={<Icon host={host} icon={ICON.duration} />}
				label="Duration"
				value={task.plannedDurationMin === null ? "None" : formatDuration(task.plannedDurationMin)}
				isNone={task.plannedDurationMin === null}
				onClear={
					task.plannedDurationMin === null
						? undefined
						: () => {
								minutes.current = null;
								leave("duration");
								void updateTask(host, task, { plannedDurationMin: null });
							}
				}
			>
				{(titleId) => <DurationEditor host={host} task={task} entry={minutes} titleId={titleId} onClose={() => leave("duration")} />}
			</PropertyRow>
			<PropertyRow
				{...row("list")}
				popCls="cp-list-pop"
				icon={<CategoryIcon host={host} list={category} />}
				label="List"
				value={category?.name ?? INBOX_NAME}
				offReason={task.parentId === null ? undefined : "A subtask stays in its parent's list"}
			>
				{(titleId) => (
					<>
						<SrOnly id={titleId}>List</SrOnly>
						<OptionList
							options={host.app.categories.list().map((c) => ({ id: c.id, label: categoryText(c), title: categoryText(c), icon: <CategoryIcon host={host} list={c} /> }))}
							value={task.categoryId}
							labelledBy={titleId}
							checks={host}
							onPick={(categoryId) => {
								leave("list");
								void updateTask(host, task, { categoryId });
							}}
						/>
					</>
				)}
			</PropertyRow>
			<PropertyRow {...row("matrix")} popCls="cp-list-pop" icon={<Icon host={host} icon={ICON.railMatrix} />} label="Matrix" value={QUADRANT_INFO[quadrant].title} isNone={quadrant === "neither"}>
				{(titleId) => (
					<>
						<SrOnly id={titleId}>Matrix</SrOnly>
						<OptionList
							options={QUADRANT_LIST.map((q) => ({ id: q.id, label: q.title }))}
							value={quadrant}
							labelledBy={titleId}
							checks={host}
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

/** The duration typed: null for none, undefined when it is out of range or no number. */
function minutesOf(text: string): number | null | undefined {
	const typed = text.trim();
	if (typed === "") return null;
	const minutes = /^\d+$/.test(typed) ? Number(typed) : 0;
	return isDurationMinutes(minutes) ? minutes : undefined;
}

/**
 * Preset lengths, and any other in minutes. What is typed waits in `entry` and is saved when the editor closes, however it
 * does; Escape drops it, and so does closing with one out of range.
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
	const isBad = minutesOf(value) === undefined;
	const enter = (text: string) => {
		entry.current = text;
		setValue(text);
	};
	const save = useStableCallback(() => {
		const plannedDurationMin = entry.current === null ? undefined : minutesOf(entry.current);
		entry.current = null;
		// The task can be deleted from elsewhere while its editor is open: there is nothing to save to.
		if (!host.app.store.state.tasks.has(task.id)) return;
		if (plannedDurationMin !== undefined && plannedDurationMin !== task.plannedDurationMin) void updateTask(host, task, { plannedDurationMin });
	});
	useLayoutEffect(() => save, []);
	return (
		<div
			class="cp-duration"
			onKeyDown={(e) => {
				if (e.key === "Escape") entry.current = null;
			}}
		>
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
				<p class="cp-details-field-hint is-problem" id={`${minutesId}-problem`} role="alert">
					{DURATION_RANGE_MESSAGE}
				</p>
			)}
		</div>
	);
}
