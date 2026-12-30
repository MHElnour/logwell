import type { TargetedEvent } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type QueryContext, isDeadlineMissed, isOverdue, noteOf } from "../domain/queries";
import { type ProjectedKind, describeRule, projectedSpec, recordsOf, ruleSpec, singleVersionRecurrence } from "../domain/recurrence";
import { shownRepeat } from "../domain/repeat";
import { tagLabel } from "../domain/tags";
import { noteDisplayName } from "../domain/notes";
import { subtasksOf } from "../domain/tasks";
import { dateSpecDate } from "../domain/time";
import { type DateSpec, type ID, type LocalDate, priorityLabel, type Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { deleteTask, duplicateTask, priorityItems, startFocus, toggleComplete, updateTask, writeTask } from "./actions";
import { DualText, Icon, IconButton, SrOnly, TaskCheckbox, hueClass } from "./common";
import { DATE_POPOVER, DateEditor } from "./DateEditor";
import { type DateInputs, PRIORITY_HUE, PRIORITY_NAME, absoluteDate, absoluteDateSpec, dateTone, detailsDateText, dueSpecOf, formatDate, formatDuration, formatInstant, movedText } from "./format";
import type { UiHost } from "./host";
import { type Select, useUniqueId } from "./hooks";
import { focusedText } from "./focus/format";
import { focusTotalsOf } from "./focus/totals";
import { ICON } from "./icons";
import { LinePopover } from "./LinePopover";
import { isFocusLost } from "./popoverKeys";
import type { OpenProperty, PropertyId } from "./PropertyRow";
import { completeOccurrence, hasRepeatEditRequest, isPaneShown, movableSpec, onRepeatEditRequest, reopenOccurrence } from "./repeatActions";
import { TagPicker } from "./TagInput";
import { TaskPicker } from "./TaskPicker";
import { TaskProperties } from "./TaskProperties";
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
	/** The property being edited, of the task it was opened for: another task's rows start closed. */
	const [opened, setOpened] = useState<{ task: ID; property: OpenProperty } | null>(null);
	/** The task whose parent is being picked: another task starts without the picker. */
	const [pickingParent, setPickingParent] = useState<ID | null>(null);
	const openings = useRef(0);
	const newOpening = (id: PropertyId) => ({ task: props.taskId, property: { id, n: ++openings.current } });
	const rootRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		// "Edit repeat…" in a row menu opens this pane's Repeat row (repeatActions.requestRepeatEdit), for the task it
		// names only. Background sections keep hidden copies of this pane: only a visible one takes the request.
		const visible = () => isPaneShown(rootRef.current);
		const open = (id: ID): boolean => {
			if (id !== props.taskId || !visible()) return false;
			setShowFields(true);
			setOpened((o) => (o?.task === id && o.property.id === "repeat" ? o : newOpening("repeat")));
			return true;
		};
		setOpened(null);
		if (hasRepeatEditRequest(props.taskId, visible())) open(props.taskId);
		return onRepeatEditRequest(open);
	}, [props.taskId]);
	useLayoutEffect(() => {
		// Another task starts at its title.
		const middle = rootRef.current?.querySelector(".cp-details-scroll");
		if (middle != null) middle.scrollTop = 0;
	}, [props.taskId]);
	// Details are mounted in more than one section at a time.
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
	const schedule = host.app.effectiveSchedule(task);
	const dueSpec = dueSpecOf(task, schedule);
	const repeat = shownRepeat(task, ctx);
	// The rule without its time, which the date says.
	const dateText = detailsDateText(task, ctx.zone, ctx.today, { schedule, repeat: repeat === null ? null : describeRule(singleVersionRecurrence(repeat.anchor, repeat.rule)) });
	const isDueToday = task.status !== "completed" && dateTone(dueSpec, ctx.zone, ctx.today) === "today";
	const priorityHue = PRIORITY_HUE[task.priority];
	const day = dayView(host, task, ctx, selectedDay);
	const focusSec = focusTotalsOf(state).get(task.id) ?? 0;
	const remove = () => void deleteTask(host, task).then((ok) => ok && props.onSelect(null));

	const setParent = (id: ID | null) => void host.app.tasks.setParent(task.id, id).catch((err: unknown) => host.error(err));

	const menu = (evt: MouseEvent) =>
		host.showMenu(evt, [
			{ title: "Duplicate", icon: "copy", run: () => void duplicateTask(host, task).then((c) => c && props.onSelect(c.id)) },
			{
				title: "Make subtask of…",
				icon: "corner-down-right",
				disabled: task.parentId !== null || subtasksOf(state.tasks.values(), task.id).length > 0,
				run: () => setPickingParent(task.id),
			},
			{
				title: "Make top-level task",
				icon: "corner-left-up",
				disabled: task.parentId === null,
				run: () => setParent(null),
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
				run: remove,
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
					class={`cp-due-chip${showFields ? "" : ` ${isDueToday ? "is-today" : ""}${isOverdue(task, ctx) ? " is-overdue" : ""}${isDeadlineMissed(task, ctx) ? " is-missed" : ""}`}`}
					aria-expanded={showFields}
					aria-label={`Date and details: ${dateText}`}
					onClick={() => {
						setOpened(null);
						setShowFields(!showFields);
					}}
				>
					{/* Open, the rows say the date. */}
					{!showFields && <Icon host={host} icon={schedule === null && task.deadline !== null ? ICON.deadline : ICON.railCalendar} />}
					<span class="cp-due-chip-text">{showFields ? "Details" : dateText}</span>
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
					<IconButton host={host} icon={ICON.more} label="More task actions" cls="cp-details-more" onClick={menu} />
					<IconButton host={host} icon={ICON.close} label="Close details" cls="cp-details-close" onClick={props.onClose} />
				</div>
				{pickingParent === task.id && (
					<TaskPicker
						host={host}
						title="Find the parent task"
						offers={(t) => t.parentId === null && t.id !== task.id}
						chosen={null}
						fromMenu=".cp-details-more"
						onPick={(id) => id !== null && setParent(id)}
						onClose={() => setPickingParent(null)}
					/>
				)}
			</div>

			<div class="cp-details-scroll">
				{parent !== undefined && (
					<div class="cp-parent-link">
						<span>Subtask of</span>
						<button type="button" class="cp-link-button" title={parent.title} onClick={() => props.onSelect(parent.id)}>
							{parent.title}
						</button>
					</div>
				)}

				<TitleEditor key={task.id} host={host} task={task} />

				{showFields && (
					<TaskProperties
						// Per task, like the title: a Custom draft built for one task is never Done on another.
						key={task.id}
						host={host}
						state={state}
						ctx={ctx}
						task={task}
						schedule={schedule}
						open={opened?.task === task.id ? opened.property : null}
						onOpen={(id) => setOpened(newOpening(id))}
						onClose={(n) => setOpened((o) => (o?.property.n === n ? null : o))}
					/>
				)}

				{day !== null && (
					<DayArea
						host={host}
						task={task}
						view={day}
						ctx={ctx}
						onBack={() => {
							// The button goes away with the day: focus stays in the pane.
							rootRef.current?.querySelector<HTMLElement>(".cp-due-chip")?.focus();
							props.onSelect(task.id);
						}}
					/>
				)}
				<DescriptionArea key={`${task.id}:${day?.day ?? ""}`} host={host} task={task} day={day?.day} onSelect={props.onSelect} />

				<TagsSection key={`tags-${task.id}`} host={host} state={state} task={task} />

				{task.parentId === null && <Subtasks key={task.id} host={host} state={state} task={task} onSelect={props.onSelect} />}

				{focusSec > 0 && (
					<p class="cp-focus-total">
						Focused: <strong>{focusedText(focusSec)}</strong>
						{task.plannedDurationMin !== null && ` of ${formatDuration(task.plannedDurationMin)} planned`}
					</p>
				)}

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

			<div class="cp-details-foot">
				<button
					type="button"
					class="cp-focus-button cp-tint-button"
					onClick={() => startFocus(host, task)}
				>
					<Icon host={host} icon={ICON.play} />
					<span>Start focus</span>
				</button>
				<button type="button" class="cp-delete-button" onClick={remove}>
					Delete
				</button>
			</div>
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
	/** After `date`: "Done", or for the current day "Yesterday", "Today" or "Tomorrow"; null when `date` says it all. */
	state: string | null;
	/** Where a moved day was: "Moved from Fri, Oct 9". */
	moved: string | null;
	/** What it shows, while it can move; else null. */
	movable: DateSpec | null;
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
	const records = recordsOf(host.app.store.state.occurrenceRecords, task.id);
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
		state,
		moved,
		movable: movableSpec(host, task, day),
		back: day === current ? null : currentDay === null ? "task" : currentDay === ctx.today ? "Today" : absoluteDate(currentDay, ctx.today),
	};
}

/**
 * The day of a repeating task the pane shows: which one and what became of it, and where it was when it was moved. Each line
 * ends with what can be done about it; "Move…" opens the date popover, which changes nothing without its Move button.
 */
function DayArea({ host, task, view, ctx, onBack }: { host: UiHost; task: Task; view: DayView; ctx: QueryContext; onBack: () => void }) {
	const { day, movable, back, moved } = view;
	const moveRef = useRef<HTMLButtonElement>(null);
	const titleId = useUniqueId("cp-move");
	// The date being edited, so another task or day closes the editor, and coming back does not open it.
	const key = `${task.id}:${day}`;
	const [editing, setEditing] = useState<string | null>(null);
	useLayoutEffect(() => setEditing(null), [key]);
	const isEditing = editing === key;
	/** The date entered in the editor, with which it opens again when nothing came of the move. */
	const entered = useRef<DateInputs | null>(null);
	const shownKey = useRef(key);
	shownKey.current = key;
	const close = () => setEditing(null);
	const move = async (scheduled: DateSpec | null) => {
		// Closed first: the question a move can ask then gives the focus back to the button.
		moveRef.current?.focus();
		close();
		const outcome = await writeTask(host, task, { scheduled }, { day });
		if ((outcome === "cancelled" || outcome === "failed") && shownKey.current === key) setEditing(key);
	};
	return (
		<div class="cp-details-section cp-day">
			<div class="cp-section-heading">
				<span>This day</span>
				{back !== null && (
					<button type="button" class="cp-small-action is-accent" onClick={onBack}>
						{`Back to ${back}`}
					</button>
				)}
			</div>
			<div class="cp-day-line">
				<span title={view.state === null ? view.date : `${view.date} · ${view.state}`}>
					<strong>{view.date}</strong>
					{view.state !== null && ` · ${view.state}`}
				</span>
				{movable !== null && (
					<button
						type="button"
						class="cp-small-action"
						ref={moveRef}
						aria-haspopup="dialog"
						aria-expanded={isEditing}
						onClick={() => {
							entered.current = null;
							setEditing(isEditing ? null : key);
						}}
					>
						Move…
					</button>
				)}
				{isEditing && movable !== null && (
					<LinePopover {...DATE_POPOVER} titleId={titleId} onClose={close}>
						<DateEditor
							host={host}
							ctx={ctx}
							titleId={titleId}
							title={`Move ${absoluteDate(dateSpecDate(movable, ctx.zone), ctx.today)}`}
							value={movable}
							day={day}
							waiting={entered}
							onSave={(spec) => void move(spec)}
							onClose={close}
							isMove
						/>
					</LinePopover>
				)}
			</div>
			{moved !== null && (
				<div class="cp-day-line">
					<span title={moved}>{moved}</span>
					{movable !== null && (
						<button
							type="button"
							class="cp-small-action"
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
				</div>
			)}
		</div>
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
	/** What was typed and is not stored yet. Without it (null) the field shows the stored title, so it never keeps an old one. */
	const [draft, setDraft] = useState<string | null>(null);
	/** How many saves of this field are running. */
	const saving = useRef(0);
	// A title changed elsewhere replaces what is being typed; one that this field saves does not.
	useLayoutEffect(() => {
		if (saving.current === 0) setDraft(null);
	}, [task.title]);
	const commit = async () => {
		if (draft === null) return;
		if (draft.trim() === "") {
			setDraft(null);
			host.notify("A task needs a title. The previous title was restored.");
			return;
		}
		// While a save runs, the title shown as stored is about to change: putting it back is an edit too.
		if (draft.trim() === task.title && saving.current === 0) {
			setDraft(null);
			return;
		}
		saving.current++;
		await updateTask(host, task, { title: draft });
		saving.current--;
		// Saved or refused, only what was typed since stays.
		setDraft((d) => (d === draft ? null : d));
	};
	return (
		<textarea
			class="cp-details-title"
			aria-label="Task title"
			rows={1}
			value={draft ?? task.title}
			onInput={(e) => setDraft(e.currentTarget.value)}
			onBlur={() => void commit()}
			onKeyDown={(e) => {
				if (e.isComposing) return;
				if (e.key === "Enter") {
					e.preventDefault();
					e.currentTarget.blur();
				} else if (e.key === "Escape") {
					setDraft(null);
				}
			}}
		/>
	);
}

/** The task's tags, and a button that adds one in a popover below them. */
function TagsSection({ host, state, task }: { host: UiHost; state: DbData; task: Task }) {
	const [isAdding, setAdding] = useState(false);
	const titleId = useUniqueId("cp-add-tag");
	const addRef = useRef<HTMLButtonElement>(null);
	const save = (tagKeys: string[]) => void updateTask(host, task, { tagKeys });
	const remove = (key: string) => {
		setAdding(false);
		// The remove button goes away with the tag.
		addRef.current?.focus();
		save(task.tagKeys.filter((k) => k !== key));
	};
	return (
		<div class="cp-details-section cp-details-tags">
			<div class="cp-section-heading">Tags</div>
			<div class="cp-tag-pills">
				{task.tagKeys.map((k) => (
					<span key={k} class={`cp-tag-pill ${hueClass(state.tags.get(k)?.color)}`}>
						<span class="cp-tag-pill-name" title={tagLabel(state.tags, k)}>
							#{tagLabel(state.tags, k)}
						</span>
						<button type="button" class="cp-tag-remove" aria-label={`Remove tag ${tagLabel(state.tags, k)}`} onClick={() => remove(k)}>
							<Icon host={host} icon={ICON.close} />
						</button>
					</span>
				))}
				<button
					ref={addRef}
					type="button"
					class={`cp-add-tag${task.tagKeys.length === 0 ? " cp-quiet-row" : ""}`}
					aria-label="Add tag"
					aria-haspopup="dialog"
					aria-expanded={isAdding}
					onClick={() => setAdding(!isAdding)}
				>
					<Icon host={host} icon={ICON.add} />
					{task.tagKeys.length === 0 && <span>Add tag</span>}
				</button>
				{isAdding && (
					<LinePopover cls="cp-tag-pop" titleId={titleId} onClose={() => setAdding(false)}>
						<TagPicker
							host={host}
							app={host.app}
							titleId={titleId}
							value={task.tagKeys}
							onChange={(keys) => {
								setAdding(false);
								save(keys);
							}}
							onError={(err) => host.error(err)}
						/>
					</LinePopover>
				)}
			</div>
		</div>
	);
}

/**
 * The subtask list and its add bar. The bar is the Quick Add editor with the parent as preset, so
 * it parses like the other bars. A typed @Category is shown as not applicable and ignored.
 */
function Subtasks({ host, state, task, onSelect }: { host: UiHost; state: DbData; task: Task; onSelect: (id: ID) => void }) {
	const subs = useMemo(() => subtasksOf(state.tasks.values(), task.id), [state.tasks, task.id]);
	const done = subs.filter((s) => s.status === "completed").length;
	return (
		<div class="cp-details-section">
			<div class="cp-section-heading">
				<span>Subtasks</span>
				{subs.length > 0 && (
					<span class="cp-subtasks-count">
						<DualText shown={`${done}/${subs.length}`} full={`${done} / ${subs.length}`} />
					</span>
				)}
			</div>
			<ul class="cp-subtasks">
				{subs.map((s) => (
					<li key={s.id} class={s.status === "completed" ? "is-completed" : ""}>
						<TaskCheckbox done={s.status === "completed"} title={s.title} priority={s.priority} onToggle={() => void toggleComplete(host, s)} />
						<button type="button" class="cp-link-button" title={s.title} onClick={() => onSelect(s.id)}>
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
	const areaRef = useRef<HTMLDivElement>(null);
	/** Set by a button whose write changes the note: the button may go, and the one in its place takes the focus. */
	const takesFocus = useRef(false);
	useLayoutEffect(() => {
		const area = areaRef.current;
		if (takesFocus.current && area !== null && isFocusLost(area.ownerDocument)) area.querySelector("button")?.focus();
		takesFocus.current = false;
	}, [note?.path]);

	const linkPath = (path: string) => {
		// Compared at write time: the note may have been linked while the picker was open, and then nothing changes.
		const current = host.app.store.state.tasks.get(task.id);
		takesFocus.current = current !== undefined && path !== noteOf(current, host.app.queryContext(), day)?.path;
		return tasks.linkNote(task.id, path, day).catch((err: unknown) => {
			takesFocus.current = false;
			host.error(err);
		});
	};
	const link = async () => {
		const path = await host.pickNote();
		if (path !== null) await linkPath(path);
	};
	const create = async () => {
		try {
			const path = await tasks.createDescriptionNote(task.id);
			host.openNote(path, false);
		} catch (err) {
			host.error(err);
		}
	};
	const unlink = async (e: TargetedEvent<HTMLButtonElement, MouseEvent>) => {
		// The second click of a double click can land on the button of the day the pane fell back to.
		if (e.detail > 1) return;
		const pane = e.currentTarget.closest(".cp-details");
		takesFocus.current = true;
		try {
			await tasks.unlinkNote(task.id, day);
			// A day that showed only for its note goes away with its buttons: focus stays in the pane.
			if (day !== undefined && tasks.dayKind(task.id, day) === null) pane?.querySelector<HTMLElement>(".cp-due-chip")?.focus();
		} catch (err) {
			takesFocus.current = false;
			host.error(err);
		}
	};

	if (note === null) {
		return (
			<div ref={areaRef} class="cp-details-section cp-description is-empty">
				<div class="cp-section-heading">Note</div>
				<button type="button" class="cp-quiet-row" onClick={() => void link()}>
					<Icon host={host} icon={ICON.linkNote} />
					<span>Link existing note</span>
				</button>
				{day === undefined && (
					<button type="button" class="cp-quiet-row" onClick={() => void create()}>
						<Icon host={host} icon={ICON.createNote} />
						<span>Create description note</span>
					</button>
				)}
			</div>
		);
	}

	const isMissing = !tasks.noteExists(note.path);
	const heading = (
		<div class="cp-section-heading">
			<span>Note</span>
			<span class="cp-description-actions">
				<button type="button" class="cp-small-action" onClick={() => void link()}>
					{isMissing ? "Relink" : "Change"}
				</button>
				<button type="button" class="cp-small-action" onClick={(e) => void unlink(e)}>
					Unlink
				</button>
			</span>
		</div>
	);

	if (isMissing) {
		const suggestion = tasks.relinkSuggestion(task.id, day);
		return (
			<div ref={areaRef} class="cp-details-section cp-description is-missing">
				{heading}
				<div class="cp-note-card" role="status">
					<div class="cp-note-head">
						<Icon host={host} icon={ICON.note} />
						<span class="cp-note-name">Description note not found</span>
					</div>
					<p>{note.path}</p>
					{suggestion !== null && (
						<button type="button" class="cp-tint-button" title={suggestion} onClick={() => void linkPath(suggestion)}>
							<span>Relink to {suggestion}</span>
						</button>
					)}
				</div>
			</div>
		);
	}

	const also = tasks.alsoLinkedFrom(task.id, day);
	return (
		<div ref={areaRef} class="cp-details-section cp-description is-linked">
			{heading}
			<div class="cp-note-card">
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
