import { categoryText } from "./icons";
import type { TargetedEvent } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type QueryContext, isDeadlineMissed, isOverdue, noteOf, quadrantOf } from "../domain/queries";
import { type ProjectedKind, describeRule, explicitRule, indexOccurrenceRecords, projectedSpec, ruleAt, ruleDay, ruleSpec } from "../domain/recurrence";
import { normalizeTagKey, tagLabel } from "../domain/tags";
import { noteDisplayName } from "../domain/notes";
import { DURATION_RANGE_MESSAGE, MAX_DURATION_MIN, isDurationMinutes, subtasksOf } from "../domain/tasks";
import { dateSpecDate } from "../domain/time";
import { type DateSpec, type ID, INBOX_NAME, type LocalDate, priorityLabel, type Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { deleteTask, duplicateTask, moveToCategory, priorityItems, toggleComplete, updateTask, writeTask } from "./actions";
import { DateSpecField, DateTimeInputs, Icon, IconButton, SrOnly, TaskCheckbox, hueClass } from "./common";
import { PRIORITY_HUE, PRIORITY_NAME, absoluteDate, absoluteDateSpec, dateTone, detailsDateText, dueSpecOf, formatDate, formatInstant, movedText, specFromInputs, specInputs } from "./format";
import type { UiHost } from "./host";
import { type Select, useUniqueId } from "./hooks";
import { focusedText } from "./focus/format";
import { focusTotalsOf } from "./focus/totals";
import { ICON, categoryIcon } from "./icons";
import { QUADRANT_LIST } from "./matrix/quadrants";
import { type RepeatChoice, sameChoice } from "./repeat";
import { completeOccurrence, hasRepeatEditRequest, isPaneShown, movableSpec, onRepeatEditRequest, reopenOccurrence, setRepeat } from "./repeatActions";
import { RepeatField } from "./RepeatPicker";
import { TagInput } from "./TagInput";
import { InlineAddBar } from "./quickadd/InlineAddBar";

// The shared details pane.

/** The details pane at the right of a section: the selected task's details, or nothing. */
export function DetailsPane({ selectedId, onSelect, ...rest }: { host: UiHost; state: DbData; ctx: QueryContext; selectedId: ID | null; selectedDay: LocalDate | null; onSelect: Select }) {
	if (selectedId === null) return null;
	return (
		<aside class="cp-details-pane">
			<TaskDetails {...rest} taskId={selectedId} onSelect={onSelect} onClose={() => onSelect(null)} />
		</aside>
	);
}

export function TaskDetails(props: {
	host: UiHost;
	state: DbData;
	ctx: QueryContext;
	taskId: ID;
	/** The day of a repeating task to show (`useSelection`); null for its current day. */
	selectedDay: LocalDate | null;
	onSelect: Select;
	onClose: () => void;
}) {
	const { host, state, ctx, selectedDay } = props;
	const task = state.tasks.get(props.taskId);
	const [showInfo, setShowInfo] = useState(false);
	const [showFields, setShowFields] = useState(false);
	const [addingTag, setAddingTag] = useState(false);
	// "Edit repeat…" in a row menu opens this pane's Repeat picker (repeatActions.requestRepeatEdit), for the task it
	// names only: another task's Repeat field starts closed.
	const [repeatRequest, setRepeatRequest] = useState({ id: props.taskId, n: 0 });
	// Bumped when the date field refuses to clear a repeating task's schedule, or a date write is refused, so the
	// field shows the stored date again.
	const [scheduleResets, setScheduleResets] = useState(0);
	const rootRef = useRef<HTMLDivElement>(null);
	// Which input of that field had the focus: the new one takes it over.
	const resetFocus = useRef(-1);
	const scheduleInputs = () => [...(rootRef.current?.querySelector(".cp-date-field")?.querySelectorAll("input") ?? [])];
	const resetSchedule = (focused: number) => {
		resetFocus.current = focused;
		setScheduleResets((n) => n + 1);
	};
	useLayoutEffect(() => {
		scheduleInputs()[resetFocus.current]?.focus();
		resetFocus.current = -1;
	}, [scheduleResets]);
	useEffect(() => {
		// Background sections keep hidden copies of this pane: only a visible one takes the request.
		const visible = () => isPaneShown(rootRef.current);
		const open = (id: ID): boolean => {
			if (id !== props.taskId || !visible()) return false;
			setShowFields(true);
			setRepeatRequest((r) => ({ id, n: r.n + 1 }));
			return true;
		};
		// A request spent on an earlier task does not open the picker when that task is selected again.
		setRepeatRequest((r) => (r.id === props.taskId ? r : { id: props.taskId, n: 0 }));
		if (hasRepeatEditRequest(props.taskId, visible())) open(props.taskId);
		return onRepeatEditRequest(open);
	}, [props.taskId]);
	// Details are mounted in more than one section at a time.
	const categoryId = useUniqueId("cp-details-category");
	const quadrantId = useUniqueId("cp-details-quadrant");
	const labelId = useUniqueId("cp-details-label");
	if (task === undefined) {
		return (
			<div class="cp-details cp-empty-state">
				<p>This task is no longer available. It may have been deleted.</p>
				<button type="button" onClick={props.onClose}>
					Close
				</button>
			</div>
		);
	}
	const parent = task.parentId === null ? undefined : state.tasks.get(task.parentId);
	// A repeating task has no schedule of its own; its current occurrence is what the pane shows and edits.
	const rec = task.recurrence;
	const schedule = host.app.effectiveSchedule(task);
	const dueSpec = dueSpecOf(task, schedule);
	// The rule in force today (a later version that has not started yet is not the repeat the task has now).
	const dateText = detailsDateText(task, ctx.zone, ctx.today, { schedule, repeat: rec === null ? null : describeRule(rec, ctx.today) });
	// Spelled out from the rule's own anchor (not from the date on screen), so the line and a Custom → Done agree with the row's repeat mark.
	const repeatChoice: RepeatChoice | null = rec === null ? null : { rule: explicitRule(ruleAt(rec, ctx.today), rec.anchor), end: rec.end };
	// The picker names weekdays and days from the current occurrence (the series' first date may be long past), and
	// its Weekly and Monthly presets store them, so the hint and the stored rule agree. A moved date counts as the rule gives it.
	const current = rec === null || schedule === null ? null : host.app.tasks.noteDay(task.id);
	const repeatAnchor = current !== null ? ruleDay(rec, current, ctx.zone) : rec !== null ? rec.anchor : schedule !== null ? dateSpecDate(schedule, ctx.zone) : ctx.today;
	const tone = task.status === "completed" ? "none" : dateTone(dueSpec, ctx.zone, ctx.today);
	const category = state.categories.get(task.categoryId);
	const listIcon = categoryIcon(category?.icon);
	const priorityHue = PRIORITY_HUE[task.priority];
	const day = dayView(host, task, ctx, selectedDay);
	const focusSec = focusTotalsOf(state).get(task.id) ?? 0;

	const menu = (evt: MouseEvent) =>
		host.showMenu(evt, [
			{ title: "Duplicate", icon: "copy", run: () => void duplicateTask(host, task).then((c) => c && props.onSelect(c.id)) },
			{
				title: "Make subtask of…",
				icon: "corner-down-right",
				disabled: task.parentId !== null || subtasksOf(state.tasks.values(), task.id).length > 0,
				run: () =>
					void host.pickTask(task.id).then(async (pid) => {
						if (pid === null) return;
						try {
							await host.app.tasks.setParent(task.id, pid);
						} catch (err) {
							host.error(err);
						}
					}),
			},
			{
				title: "Make top-level task",
				icon: "corner-left-up",
				disabled: task.parentId === null,
				run: () => void host.app.tasks.setParent(task.id, null).catch((err: unknown) => host.error(err)),
			},
			{ title: "Urgent", icon: "zap", checked: task.urgent, run: () => void updateTask(host, task, { urgent: !task.urgent }) },
			{ title: "Important", icon: "star", checked: task.important, run: () => void updateTask(host, task, { important: !task.important }) },
			"separator",
			{ title: showInfo ? "Hide ID and timestamps" : "Show ID and timestamps", icon: "info", run: () => setShowInfo(!showInfo) },
			"separator",
			{
				title: "Delete",
				icon: "trash-2",
				warning: true,
				run: () => void deleteTask(host, task).then((ok) => ok && props.onSelect(null)),
			},
		]);

	return (
		<div class="cp-details" aria-labelledby={labelId} ref={rootRef}>
			<SrOnly id={labelId}>Task details</SrOnly>
			<div class="cp-details-top">
				<TaskCheckbox
					title={task.title}
					priority={task.priority}
					{...(day !== null && (day.back !== null || canReopenDay(host, task, day)) ? dayCheckbox(host, task, day) : { done: task.status === "completed", onToggle: () => void toggleComplete(host, task, schedule) })}
				/>
				<button
					type="button"
					class={`cp-due-chip is-${tone}${isOverdue(task, ctx) ? " is-overdue" : ""}${isDeadlineMissed(task, ctx) ? " is-missed" : ""}${dueSpec === null ? " is-empty" : ""}`}
					aria-expanded={showFields}
					aria-label={`Date and details: ${dateText}`}
					onClick={() => setShowFields(!showFields)}
				>
					<Icon host={host} icon={ICON.clock} />
					<span class="cp-due-chip-text">{dateText}</span>
					<Icon host={host} icon={showFields ? ICON.chevronUp : ICON.chevronDown} cls="cp-due-chip-chevron" />
				</button>
				<div class="cp-details-top-actions">
					<IconButton
						host={host}
						icon={ICON.flag}
						label={`Priority: ${PRIORITY_NAME[task.priority]}`}
						cls={`cp-priority-button${priorityHue === null ? "" : ` cp-hue-${priorityHue}`}`}
						onClick={(e) => host.showMenu(e, priorityItems(host, task, priorityLabel))}
					/>
					<IconButton host={host} icon="more-horizontal" label="More task actions" onClick={menu} />
					<IconButton host={host} icon="x" label="Close details" cls="cp-details-close" onClick={props.onClose} />
				</div>
			</div>

			<TitleEditor key={task.id} host={host} task={task} />

			{parent !== undefined && (
				<div class="cp-parent-link">
					Subtask of{" "}
					<button type="button" class="cp-link-button" onClick={() => props.onSelect(parent.id)}>
						{parent.title}
					</button>
				</div>
			)}

			{showFields && (
			<div class="cp-details-fields">
				<DateSpecField
					key={`scheduled-${task.id}-${scheduleResets}`}
					host={host}
					label="Scheduled"
					value={schedule}
					zone={ctx.zone}
					// Clearing the date of a repeating task would end the series: the repeat is changed in the Repeat field.
					clearable={rec === null}
					// It can ask which dates move, so not while a date or time is still being typed.
					whenDone={rec !== null}
					onChange={(spec) => {
						const focused = scheduleInputs().findIndex((el) => el === el.ownerDocument.activeElement);
						if (spec === null && rec !== null) {
							host.notify("Change the repeat instead of clearing the date.");
							resetSchedule(focused);
							return;
						}
						// The date the field shows, which may no longer be the current one when a waiting entry arrives.
						void updateTask(host, task, { scheduled: spec }, current ?? undefined).then((ok) => {
							if (!ok) resetSchedule(focused);
						});
					}}
				/>
				{/* A subtask does not repeat. */}
				{task.parentId === null && (
					<RepeatField
						// Per task, like the title: a Custom draft built for one task is never Done on another.
						key={task.id}
						value={repeatChoice}
						anchor={repeatAnchor}
						today={ctx.today}
						weekStart={host.settings().weekStart}
						setIcon={(el, icon) => host.setIcon(el, icon)}
						explicitPresets
						seriesAnchor={rec?.anchor}
						openRequest={repeatRequest.id === task.id ? repeatRequest.n : 0}
						onChange={(choice) => {
							// The picker hands back what it was given when nothing changed: that is no edit (no version, no notice).
							if (sameChoice(choice, repeatChoice)) return;
							void setRepeat(host, task, choice, repeatAnchor);
						}}
					/>
				)}
				{/* A repeating task has no deadline, so the field is not offered (a deadline is cleared when it starts repeating). */}
				{rec === null && (
					<DateSpecField
						host={host}
						label="Deadline"
						value={task.deadline}
						zone={ctx.zone}
						onChange={(spec) => void updateTask(host, task, { deadline: spec })}
					/>
				)}
				<DurationField key={`${task.id}-${task.plannedDurationMin}`} host={host} task={task} />
				<div class="cp-field">
					<label for={categoryId}>List</label>
					<select
						id={categoryId}
						class="dropdown"
						value={task.categoryId}
						disabled={task.parentId !== null}
						title={task.parentId !== null ? "A subtask stays in its parent's list" : undefined}
						onChange={(e: TargetedEvent<HTMLSelectElement>) =>
							void updateTask(host, task, { categoryId: e.currentTarget.value })
						}
					>
						{host.app.categories.list().map((c) => (
							<option key={c.id} value={c.id}>
								{categoryText(c)}
							</option>
						))}
					</select>
				</div>
				<div class="cp-field">
					<label for={quadrantId}>Matrix</label>
					<select
						id={quadrantId}
						class="dropdown"
						value={quadrantOf(task)}
						onChange={(e: TargetedEvent<HTMLSelectElement>) => {
							const q = QUADRANT_LIST.find((x) => x.id === e.currentTarget.value);
							if (q !== undefined) void updateTask(host, task, { urgent: q.urgent, important: q.important });
						}}
					>
						{QUADRANT_LIST.map((q) => (
							<option key={q.id} value={q.id}>
								{q.title}
							</option>
						))}
					</select>
				</div>
			</div>
			)}

			{day !== null && (
				<DayArea
					host={host}
					task={task}
					view={day}
					zone={ctx.zone}
					onBack={() => {
						// The button goes away with the day: focus stays in the pane.
						rootRef.current?.querySelector<HTMLElement>(".cp-due-chip")?.focus();
						props.onSelect(task.id);
					}}
				/>
			)}
			<DescriptionArea key={`${task.id}:${day?.day ?? ""}`} host={host} task={task} day={day?.day} onSelect={props.onSelect} />

			<div class="cp-details-section cp-details-tags">
				<div class="cp-section-heading">Tags</div>
				<div class="cp-tag-row">
					{task.tagKeys.map((k) => (
						<span key={k} class={`cp-tag-pill ${hueClass(state.tags.get(k)?.color)}`}>
							<span class="cp-tag-pill-name" title={tagLabel(state.tags, k)}>
								@{tagLabel(state.tags, k)}
							</span>
							<button
								type="button"
								class="cp-tag-remove"
								aria-label={`Remove tag ${tagLabel(state.tags, k)}`}
								onClick={() => void updateTask(host, task, { tagKeys: task.tagKeys.filter((x) => x !== k) })}
							>
								×
							</button>
						</span>
					))}
					<button
						type="button"
						class="cp-add-tag"
						aria-label="Add tag"
						aria-expanded={addingTag}
						onClick={() => setAddingTag(!addingTag)}
					>
						<Icon host={host} icon={ICON.add} />
					</button>
				</div>
				{addingTag && (
					<TagInput
						key={task.id}
						app={host.app}
						value={task.tagKeys}
						hideChips={true}
						inputLabel="Tag name"
						onChange={(keys) => void updateTask(host, task, { tagKeys: keys })}
						onError={(err) => host.error(err)}
						normalize={normalizeTagKey}
					/>
				)}
			</div>

			{task.parentId === null && <Subtasks key={task.id} host={host} state={state} task={task} onSelect={props.onSelect} />}

			<div class="cp-details-foot">
				<button type="button" class="cp-list-button" onClick={() => void moveToCategory(host, task)} disabled={task.parentId !== null}>
					{listIcon.kind === "emoji" ? (
						<span class="cp-emoji" aria-hidden="true">
							{listIcon.text}
						</span>
					) : (
						<Icon host={host} icon={listIcon.name} fallback={ICON.list} />
					)}
					<span>{category?.name ?? INBOX_NAME}</span>
				</button>
				<span class="cp-foot-spacer" />
				{focusSec > 0 && <span class="cp-focus-total">{`${focusedText(focusSec)} focused`}</span>}
				<button
					type="button"
					class="cp-focus-button mod-cta"
					onClick={() => void host.startFocus(task.id).catch((err: unknown) => host.error(err))}
				>
					<Icon host={host} icon={ICON.railFocus} />
					<span>Focus</span>
				</button>
			</div>

			{showInfo && (
				<dl class="cp-details-info">
					<dt>ID</dt>
					<dd>
						<code>{task.id}</code>
					</dd>
					<dt>Created</dt>
					<dd>{formatInstant(task.createdAt, ctx.zone)}</dd>
					<dt>Modified</dt>
					<dd>{formatInstant(task.modifiedAt, ctx.zone)}</dd>
					{task.completedAt !== null && (
						<>
							<dt>Completed</dt>
							<dd>{formatInstant(task.completedAt, ctx.zone)}</dd>
						</>
					)}
				</dl>
			)}
		</div>
	);
}

/** What the pane says about the day of a repeating task it shows, and which one that is. */
interface DayView {
	day: LocalDate;
	kind: ProjectedKind | null;
	/** "Fri, Oct 9" or "Fri, Oct 9 18:00", in the display zone. */
	date: string;
	/** The day in words: "Today", "Yesterday", else as `date`, without a time. */
	name: string;
	/** After `date`: "Done", or for the current day "Yesterday", "Today" or "Tomorrow", and where a moved one was; empty when `date` says it all. */
	notes: string[];
	/** What it shows, while it can move; else null. */
	movable: DateSpec | null;
	isMoved: boolean;
	/** What "Back to" leads to: "Today", else the date itself; null when the task's current day is shown. */
	back: string | null;
}

const DAY_STATE: Record<Exclude<ProjectedKind, "current">, string> = { done: "Done", skipped: "Skipped", missed: "Missed", future: "Coming up", noted: "Not due" };

/** The day the pane shows: `selectedDay`, else the one the task stands on; null for a task without days. */
function dayView(host: UiHost, task: Task, ctx: QueryContext, selectedDay: LocalDate | null): DayView | null {
	const { tasks } = host.app;
	const current = tasks.noteDay(task.id);
	const day = selectedDay ?? current;
	if (day === null) return null;
	const records = indexOccurrenceRecords(host.app.store.state.occurrenceRecords).get(task.id) ?? [];
	// As the calendar draws it: a day that is not due is there for its note only.
	const specOf = (d: LocalDate) => projectedSpec(task, { date: d, kind: tasks.dayKind(task.id, d) ?? "noted" }, ctx, records);
	const kind = tasks.dayKind(task.id, day);
	const spec = specOf(day);
	const shown = dateSpecDate(spec, ctx.zone);
	const name = formatDate(shown, ctx.today);
	const moved = movedText(task, day, ctx, records);
	// The last day of a series that ended without it is neither open nor recorded: not due either.
	const state = kind === "current" ? (name === absoluteDate(shown, ctx.today) ? null : name) : kind === "future" && moved !== null ? null : DAY_STATE[kind ?? "noted"];
	const currentDay = current === null ? null : dateSpecDate(specOf(current), ctx.zone);
	return {
		day,
		kind,
		date: absoluteDateSpec(spec, ctx.zone, ctx.today),
		name,
		notes: [state, moved].filter((x) => x !== null),
		movable: movableSpec(host, task, day),
		isMoved: moved !== null,
		back: day === current ? null : currentDay === null ? "task" : currentDay === ctx.today ? "Today" : absoluteDate(currentDay, ctx.today),
	};
}

/**
 * The day of a repeating task the pane shows: one line that says which and what became of it, and under it, on a line of
 * its own, what can be done with it. "Move…" opens an editor below.
 */
function DayArea({ host, task, view, zone, onBack }: { host: UiHost; task: Task; view: DayView; zone: string; onBack: () => void }) {
	const { day, movable, back } = view;
	const moveRef = useRef<HTMLButtonElement>(null);
	// The date being edited, so another task or day closes the editor, and coming back does not open it.
	const key = `${task.id}:${day}`;
	const [editing, setEditing] = useState<string | null>(null);
	useLayoutEffect(() => setEditing(null), [key]);
	const isEditing = editing === key;
	const close = () => {
		setEditing(null);
		moveRef.current?.focus();
	};
	const text = [view.date, ...view.notes].join(" · ");
	const canMoveBack = movable !== null && view.isMoved;
	return (
		<>
			<div class="cp-section-heading cp-day-heading">
				<span title={text}>
					<strong>{view.date}</strong>
					{text.slice(view.date.length)}
				</span>
			</div>
			{(movable !== null || back !== null) && (
				<div class="cp-day-actions">
					{movable !== null && (
						<button type="button" class="cp-link-button" ref={moveRef} aria-expanded={isEditing} onClick={() => setEditing(isEditing ? null : key)}>
							Move…
						</button>
					)}
					{canMoveBack && (
						<button
							type="button"
							class="cp-link-button"
							onClick={() =>
								void updateTask(host, task, { scheduled: ruleSpec(task.recurrence, day), occurrence: { date: day, scope: "only" } }).then((ok) => {
									// The button goes away with the move.
									if (ok) moveRef.current?.focus();
								})
							}
						>
							Move back
						</button>
					)}
					{back !== null && (
						<button type="button" class="cp-link-button" onClick={onBack}>
							{`Back to ${back}`}
						</button>
					)}
				</div>
			)}
			{isEditing && movable !== null && <MoveEditor key={key} host={host} task={task} day={day} shown={movable} zone={zone} onClose={close} />}
		</>
	);
}

/** Moves the date `day` of a repeating task to the day, and the time when it has one, entered here. Stays open when nothing came of it. */
function MoveEditor({ host, task, day, shown, zone, onClose }: { host: UiHost; task: Task; day: LocalDate; shown: DateSpec; zone: string; onClose: () => void }) {
	const initial = specInputs(shown, zone);
	const isTimed = initial.time !== "";
	const [date, setDate] = useState(initial.date);
	const [time, setTime] = useState(initial.time);
	const formRef = useRef<HTMLFormElement>(null);
	useLayoutEffect(() => formRef.current?.querySelector("input")?.focus(), []);
	const isIncomplete = date === "" || (isTimed && time === "");
	const move = async () => {
		if (isIncomplete) return;
		const outcome = await writeTask(host, task, { scheduled: specFromInputs(date, time, zone) }, { day });
		if (outcome === "changed" || outcome === "same") onClose();
	};
	return (
		<form
			class="cp-day-move"
			ref={formRef}
			onSubmit={(e) => {
				e.preventDefault();
				void move();
			}}
			onKeyDown={(e) => {
				// Escape closes only the editor: the key must not reach Obsidian's handlers.
				if (e.key !== "Escape") return;
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}}
		>
			<div class="cp-date-inputs">
				<DateTimeInputs label="New" date={date} time={isTimed ? time : null} onDate={setDate} onTime={setTime} />
			</div>
			<button type="submit" class="mod-cta" disabled={isIncomplete}>
				Move
			</button>
			<button type="button" onClick={onClose}>
				Cancel
			</button>
		</form>
	);
}

const canReopenDay = (host: UiHost, task: Task, { day, kind }: DayView): boolean => kind === "done" && host.app.recurrence.canReopen(task.id, day);

/**
 * The checkbox for another day than the task's own, and for the last day of a series that reached its end with it: it
 * completes a missed day and reopens a done one the repeat has not left behind; the others have nothing to do.
 */
function dayCheckbox(host: UiHost, task: Task, view: DayView) {
	const { day, kind, name, back } = view;
	const done = kind === "done";
	return {
		done,
		day: back === null ? undefined : name,
		disabled: done ? !canReopenDay(host, task, view) : kind !== "missed",
		onToggle: () => void (done ? reopenOccurrence(host, task, day) : completeOccurrence(host, task, null, day)),
	};
}

/** Clearing the title restores the previous value with a message. */
function TitleEditor({ host, task }: { host: UiHost; task: Task }) {
	const [value, setValue] = useState(task.title);
	const committed = useRef(task.title);
	useEffect(() => {
		if (task.title !== committed.current) {
			committed.current = task.title;
			setValue(task.title);
		}
	}, [task.title]);
	const commit = async () => {
		if (value.trim() === "") {
			setValue(task.title);
			host.notify("A task needs a title. The previous title was restored.");
			return;
		}
		if (value.trim() === task.title) return;
		committed.current = value.trim();
		const ok = await updateTask(host, task, { title: value });
		if (!ok) setValue(task.title);
	};
	return (
		<textarea
			class="cp-details-title"
			aria-label="Task title"
			rows={1}
			value={value}
			onInput={(e) => setValue(e.currentTarget.value)}
			onBlur={() => void commit()}
			onKeyDown={(e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					e.currentTarget.blur();
				} else if (e.key === "Escape") {
					setValue(task.title);
				}
			}}
		/>
	);
}

function DurationField({ host, task }: { host: UiHost; task: Task }) {
	const [value, setValue] = useState(task.plannedDurationMin?.toString() ?? "");
	const id = useUniqueId("cp-details-duration");
	const commit = () => {
		const text = value.trim();
		const next = text === "" ? null : Number(text);
		if (next === task.plannedDurationMin) return;
		if (next !== null && !isDurationMinutes(next)) {
			host.notify(DURATION_RANGE_MESSAGE);
			setValue(task.plannedDurationMin?.toString() ?? "");
			return;
		}
		void updateTask(host, task, { plannedDurationMin: next });
	};
	return (
		<div class="cp-field">
			<label for={id}>Duration (min)</label>
			<input
				id={id}
				type="number"
				min={1}
				max={MAX_DURATION_MIN}
				step={1}
				value={value}
				onInput={(e) => setValue(e.currentTarget.value)}
				onBlur={commit}
				onKeyDown={(e) => e.key === "Enter" && commit()}
			/>
		</div>
	);
}

/**
 * The subtask list and its add bar. The bar is the Quick Add editor with the parent as preset, so
 * it parses like the other bars. A typed #Category is shown as not applicable and ignored.
 */
function Subtasks({ host, state, task, onSelect }: { host: UiHost; state: DbData; task: Task; onSelect: (id: ID) => void }) {
	const subs = useMemo(() => subtasksOf(state.tasks.values(), task.id), [state.tasks, task.id]);
	return (
		<div class="cp-details-section">
			<div class="cp-section-heading">
				<span>Subtasks</span>
				{subs.length > 0 && <span class="cp-subtasks-count">{`${subs.filter((s) => s.status === "completed").length} / ${subs.length}`}</span>}
			</div>
			<ul class="cp-subtasks">
				{subs.map((s) => (
					<li key={s.id} class={s.status === "completed" ? "is-completed" : ""}>
						<TaskCheckbox done={s.status === "completed"} title={s.title} priority={s.priority} onToggle={() => void toggleComplete(host, s)} />
						<button type="button" class="cp-link-button" onClick={() => onSelect(s.id)}>
							{s.title}
						</button>
					</li>
				))}
			</ul>
			<InlineAddBar host={host} preset={{ categoryId: task.categoryId, parentId: task.id }} ariaLabel="Add subtask" placeholder="Add subtask" cls="cp-add-bar cp-add-subtask" />
		</div>
	);
}

/**
 * The description-area states: no note, linked, missing. `day` is the day of a repeating task whose note this shows. Every
 * write below names it: the task may stand on another day by the click. Keyed by both, so no button lives on for another day.
 */
function DescriptionArea({ host, task, day, onSelect }: { host: UiHost; task: Task; day: LocalDate | undefined; onSelect: Select }) {
	const [, setTick] = useState(0);
	const { tasks } = host.app;
	const note = noteOf(task, host.app.queryContext(), day);
	useEffect(() => host.onNotesChanged(() => setTick((n) => n + 1)), [host]);

	const link = async () => {
		const path = await host.pickNote();
		if (path !== null) await tasks.linkNote(task.id, path, day).catch((err: unknown) => host.error(err));
	};
	const create = async () => {
		try {
			const path = await tasks.createDescriptionNote(task.id);
			host.openNote(path, false);
		} catch (err) {
			host.error(err);
		}
	};
	const relink = (path: string) => void tasks.linkNote(task.id, path, day).catch((err: unknown) => host.error(err));
	const unlink = async (e: TargetedEvent<HTMLButtonElement, MouseEvent>) => {
		// The second click of a double click can land on the button of the day the pane fell back to.
		if (e.detail > 1) return;
		const pane = e.currentTarget.closest(".cp-details");
		try {
			await tasks.unlinkNote(task.id, day);
			// A day that showed only for its note goes away with its buttons: focus stays in the pane.
			if (day !== undefined && tasks.dayKind(task.id, day) === null) pane?.querySelector<HTMLElement>(".cp-due-chip")?.focus();
		} catch (err) {
			host.error(err);
		}
	};

	if (note === null) {
		return (
			<div class="cp-description is-empty">
				<button type="button" onClick={() => void link()}>
					Link existing note
				</button>
				{day === undefined && (
					<button type="button" onClick={() => void create()}>
						Create description note
					</button>
				)}
			</div>
		);
	}

	if (!tasks.noteExists(note.path)) {
		const suggestion = tasks.relinkSuggestion(task.id, day);
		return (
			<div class="cp-description is-missing" role="status">
				<p>
					Description note not found: <code>{note.path}</code>
				</p>
				<div class="cp-description-actions">
					{suggestion !== null && (
						<button type="button" class="mod-cta" title={suggestion} onClick={() => relink(suggestion)}>
							Relink to {suggestion}
						</button>
					)}
					<button type="button" onClick={() => void link()}>
						Relink
					</button>
					<button type="button" onClick={(e) => void unlink(e)}>
						Unlink
					</button>
				</div>
			</div>
		);
	}

	const also = tasks.alsoLinkedFrom(task.id, day);
	return (
		<div class="cp-description is-linked">
			<div class="cp-note-head">
				<Icon host={host} icon={ICON.note} />
				<span class="cp-note-name" title={note.path}>
					{noteDisplayName(note.path)}
				</span>
				<IconButton
					host={host}
					icon={ICON.openNote}
					label="Open note"
					onClick={(e) => host.openNote(note.path, e.altKey)}
				/>
			</div>
			<NotePreview host={host} path={note.path} />
			{also.length > 0 && (
				<div class="cp-also-linked">
					<span class="cp-also-linked-label">Also linked from</span>
					<ul>
						{also.map(({ task: t, day: on }) => (
							<li key={t.id}>
								<button type="button" class="cp-link-button" title={t.title} onClick={() => onSelect(t.id, on)}>
									{t.title}
								</button>
							</li>
						))}
					</ul>
				</div>
			)}
			<div class="cp-description-actions">
				<button type="button" onClick={() => void link()}>
					Change
				</button>
				<button type="button" onClick={(e) => void unlink(e)}>
					Unlink
				</button>
			</div>
		</div>
	);
}

/** Rendered with MarkdownRenderer; re-rendered within ~1 s of an edit. */
function NotePreview({ host, path }: { host: UiHost; path: string }) {
	const ref = useRef<HTMLDivElement>(null);
	const [version, setVersion] = useState(0);
	useEffect(() => {
		let timer: number | null = null;
		const off = host.onNotesChanged((p) => {
			if (p !== path) return;
			if (timer !== null) window.clearTimeout(timer);
			timer = window.setTimeout(() => setVersion((v) => v + 1), 300);
		});
		return () => {
			off();
			if (timer !== null) window.clearTimeout(timer);
		};
	}, [host, path]);
	useEffect(() => {
		const el = ref.current;
		if (el === null) return;
		let dispose: (() => void) | null = null;
		let cancelled = false;
		host.renderNote(path, el).then(
			(d) => {
				if (cancelled) d();
				else dispose = d;
			},
			(err: unknown) => {
				if (!cancelled) host.error(err, `Could not show the note ${path}`);
			},
		);
		return () => {
			cancelled = true;
			dispose?.();
		};
	}, [host, path, version]);
	return <div ref={ref} class="cp-note-preview markdown-rendered" />;
}
