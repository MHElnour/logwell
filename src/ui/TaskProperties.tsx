import type { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import { type QueryContext, quadrantOf } from "../domain/queries";
import { explicitRule, ruleAt, ruleDay } from "../domain/recurrence";
import { DURATION_RANGE_MESSAGE, MAX_DURATION_MIN, isDurationMinutes } from "../domain/tasks";
import { dateSpecDate } from "../domain/time";
import { type DateSpec, INBOX_NAME, type Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { updateTask } from "./actions";
import { CategoryIcon, DateSpecField, Icon, SrOnly } from "./common";
import { dateTone, formatDateSpec, formatDuration } from "./format";
import type { UiHost } from "./host";
import { useUniqueId } from "./hooks";
import { ICON, categoryText } from "./icons";
import { QUADRANT_INFO, QUADRANT_LIST } from "./matrix/quadrants";
import { OptionList } from "./OptionList";
import { type OpenProperty, type PropertyId, PropertyRow } from "./PropertyRow";
import { type RepeatChoice, repeatLine, sameChoice } from "./repeat";
import { setRepeat } from "./repeatActions";
import { RepeatFaces } from "./RepeatPicker";
import { DurationPresets } from "./quickadd/AddBarPopovers";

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
	const latestOpen = useRef(open);
	latestOpen.current = open;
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
	const close = (id: PropertyId) => {
		if (open?.id === id) onClose(open.n);
	};
	const rowOf = (id: PropertyId) => listRef.current?.querySelector<HTMLElement>(`[data-prop="${id}"]`) ?? null;
	/** Closes the editor before a write that may ask something: the question then gives the focus back to the row. */
	const leave = (id: PropertyId) => {
		const el = rowOf(id);
		if (el?.contains(el.ownerDocument.activeElement) === true) el.querySelector<HTMLElement>(".cp-prop-hit")?.focus();
		close(id);
	};

	const saveDate = async (id: "scheduled" | "deadline", spec: DateSpec | null) => {
		const input = [...(rowOf(id)?.querySelectorAll("input") ?? [])].findIndex((i) => i === i.ownerDocument.activeElement);
		const isSeries = id === "scheduled" && rec !== null;
		// It can ask which dates move.
		if (isSeries) leave(id);
		// Clearing the date of a repeating task would end the series: the repeat is changed in the Repeat row.
		if (isSeries && spec === null) host.notify("Change the repeat instead of clearing the date.");
		// `current` is the date the row shows, which may no longer be the current one when a waiting entry arrives.
		else if (await updateTask(host, task, id === "scheduled" ? { scheduled: spec } : { deadline: spec }, id === "scheduled" ? (current ?? undefined) : undefined)) return;
		// Refused: the editor starts again with the stored date, unless the user has left it, or the rows are gone.
		if (listRef.current === null) return;
		const now = latestOpen.current;
		if (now === null ? input >= 0 : now.id === id) onOpen(id, Math.max(input, 0));
	};
	const dateRow = (id: "scheduled" | "deadline", label: string, icon: ComponentChildren, value: DateSpec | null, isSeries: boolean) => (
		<PropertyRow
			{...row(id)}
			icon={icon}
			editorKey={isSeries && value !== null ? formatDateSpec(value, ctx.zone, ctx.today) : undefined}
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
				<PropertyRow {...row("repeat")} icon={<Icon host={host} icon={ICON.repeat} />} label="Repeat" value={repeatLine(repeatChoice, repeatAnchor, ctx.today, false, rec?.anchor)} isNone={rec === null}>
					{(titleId) => (
						<RepeatFaces
							titleId={titleId}
							checks={host}
							value={repeatChoice}
							anchor={repeatAnchor}
							today={ctx.today}
							weekStart={host.settings().weekStart}
							explicitPresets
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
				editorKey={String(task.plannedDurationMin)}
				onClear={
					task.plannedDurationMin === null
						? undefined
						: () => {
								leave("duration");
								void updateTask(host, task, { plannedDurationMin: null });
							}
				}
			>
				{(titleId) => <DurationEditor host={host} task={task} titleId={titleId} onClose={() => leave("duration")} />}
			</PropertyRow>
			<PropertyRow
				{...row("list")}
				icon={<CategoryIcon host={host} list={category} />}
				label="List"
				value={category?.name ?? INBOX_NAME}
				offReason={task.parentId === null ? undefined : "A subtask stays in its parent's list"}
			>
				{(titleId) => (
					<>
						<SrOnly id={titleId}>List</SrOnly>
						<OptionList
							options={host.app.categories.list().map((c) => ({ id: c.id, label: categoryText(c), icon: <CategoryIcon host={host} list={c} /> }))}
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
			<PropertyRow {...row("matrix")} icon={<Icon host={host} icon={ICON.railMatrix} />} label="Matrix" value={QUADRANT_INFO[quadrant].title} isNone={quadrant === "neither"}>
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
								void updateTask(host, task, { urgent: QUADRANT_INFO[q].urgent, important: QUADRANT_INFO[q].important });
							}}
						/>
					</>
				)}
			</PropertyRow>
		</div>
	);
}

/** Preset lengths, and any other in minutes. What is typed is saved on Enter or when the focus leaves; Escape drops it. */
function DurationEditor({ host, task, titleId, onClose }: { host: UiHost; task: Task; titleId: string; onClose: () => void }) {
	const stored = task.plannedDurationMin?.toString() ?? "";
	const [value, setValue] = useState(stored);
	/** What the field holds and what is saved: leaving after Enter, a pick or Escape finds them equal and saves nothing more. */
	const entry = useRef(stored);
	const saved = useRef(stored);
	const minutesId = useUniqueId("cp-duration");
	const enter = (text: string) => {
		entry.current = text.trim();
		setValue(text);
	};
	/** False when the entry is not a duration: a message says so, and the stored one is back. */
	const save = (): boolean => {
		const text = entry.current;
		if (text === saved.current) return true;
		const minutes = text === "" ? null : Number(text);
		if (minutes !== null && !isDurationMinutes(minutes)) {
			host.notify(DURATION_RANGE_MESSAGE);
			enter(stored);
			return false;
		}
		saved.current = text;
		void updateTask(host, task, { plannedDurationMin: minutes });
		return true;
	};
	return (
		<div
			class="cp-duration"
			onKeyDown={(e) => {
				if (e.key === "Escape") entry.current = saved.current;
			}}
			onFocusOut={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) save();
			}}
		>
			<SrOnly id={titleId}>Duration</SrOnly>
			<DurationPresets
				labelledBy={titleId}
				value={value}
				onPick={(minutes) => {
					enter(minutes);
					save();
					onClose();
				}}
			/>
			<label class="cp-duration-minutes" for={minutesId}>
				<Icon host={host} icon={ICON.duration} />
				<span>Minutes</span>
				<input
					id={minutesId}
					type="number"
					min={1}
					max={MAX_DURATION_MIN}
					step={1}
					placeholder="None"
					value={value}
					onFocus={(e) => e.currentTarget.select()}
					onInput={(e) => enter(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.isComposing && save()) onClose();
					}}
				/>
			</label>
		</div>
	);
}
