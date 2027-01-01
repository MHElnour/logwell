import type { TargetedEvent } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type QueryContext, isDeadlineMissed, isOverdue } from "../domain/queries";
import { describeRule } from "../domain/recurrence";
import { shownRepeat } from "../domain/repeat";
import { tagLabel } from "../domain/tags";
import { noteDisplayName } from "../domain/notes";
import { subtasksOf } from "../domain/tasks";
import { type ID, priorityLabel, type Task } from "../domain/types";
import type { DbData } from "../persistence/schema";
import { deleteTask, duplicateTask, priorityItems, startFocus, toggleComplete, updateTask } from "./actions";
import { DualText, Icon, IconButton, SrOnly, TaskCheckbox, hueClass } from "./common";
import { PRIORITY_HUE, PRIORITY_NAME, dateTone, detailsDateText, dueSpecOf, formatDuration, formatInstant } from "./format";
import type { UiHost } from "./host";
import { type Select, useUniqueId } from "./hooks";
import { focusedText } from "./focus/format";
import { focusTotalsOf } from "./focus/totals";
import { ICON } from "./icons";
import { LinePopover } from "./LinePopover";
import { NotePicker } from "./NotePicker";
import { isFocusLost } from "./popoverKeys";
import type { OpenProperty, PropertyId } from "./PropertyRow";
import { hasRepeatEditRequest, isPaneShown, onRepeatEditRequest } from "./repeatActions";
import { TagPicker } from "./TagInput";
import { TaskPicker } from "./TaskPicker";
import { TaskProperties } from "./TaskProperties";
import { InlineAddBar } from "./quickadd/InlineAddBar";
import { attempt } from "./writeNotice";

// The shared details pane.

/** The details pane at the right of a section: the selected task's details, or nothing. */
export function DetailsPane({ selectedId, onSelect, ...rest }: { host: UiHost; state: DbData; ctx: QueryContext; selectedId: ID | null; onSelect: Select }) {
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
	onSelect: Select;
	onClose: () => void;
}) {
	const { host, state, ctx } = props;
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
	const dueSpec = dueSpecOf(task);
	const repeat = shownRepeat(task);
	const dateText = detailsDateText(task, ctx.zone, ctx.today, { repeat: repeat === null ? null : describeRule(repeat) });
	const isDueToday = task.status !== "completed" && dateTone(dueSpec, ctx.zone, ctx.today) === "today";
	const priorityHue = PRIORITY_HUE[task.priority];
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
			"separator",
			{ title: showInfo ? "Hide ID and timestamps" : "Show ID and timestamps", icon: "info", run: () => setShowInfo(!showInfo) },
		]);

	return (
		<div class="cp-details" aria-labelledby={labelId} ref={rootRef}>
			<SrOnly id={labelId}>Task details</SrOnly>
			<div class="cp-details-top">
				<TaskCheckbox
					title={task.title}
					priority={task.priority}
					done={task.status === "completed"}
					onToggle={() => void toggleComplete(host, task)}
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
					{!showFields && <Icon host={host} icon={task.scheduled === null && task.deadline !== null ? ICON.deadline : ICON.railCalendar} />}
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
						<TaskLink task={parent} onSelect={props.onSelect} />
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
						open={opened?.task === task.id ? opened.property : null}
						onOpen={(id) => setOpened(newOpening(id))}
						onClose={(n) => setOpened((o) => (o?.property.n === n ? null : o))}
					/>
				)}

				<DescriptionArea key={`note-${task.id}`} host={host} task={task} onSelect={props.onSelect} />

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

/** A task named in the pane: its title, which opens it. */
function TaskLink({ task, onSelect }: { task: Task; onSelect: (id: ID) => void }) {
	return (
		<button type="button" class="cp-link-button" title={task.title} onClick={() => onSelect(task.id)}>
			{task.title}
		</button>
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
						<TaskLink task={s} onSelect={onSelect} />
					</li>
				))}
			</ul>
			<InlineAddBar host={host} preset={{ categoryId: task.categoryId, parentId: task.id }} ariaLabel="Add subtask" placeholder="Add subtask" cls="cp-add-bar cp-add-subtask" />
		</div>
	);
}

/** The description-area states: no note, linked, missing. Keyed by the task, so no button lives on for another one. */
function DescriptionArea({ host, task, onSelect }: { host: UiHost; task: Task; onSelect: Select }) {
	const [, setTick] = useState(0);
	const { tasks } = host.app;
	const note = task.descriptionNote;
	useLayoutEffect(() => host.onNotesChanged(() => setTick((n) => n + 1)), [host]);
	const [isPicking, setIsPicking] = useState(false);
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
		takesFocus.current = current !== undefined && path !== current.descriptionNote?.path;
		return tasks.linkNote(task.id, path).catch((err: unknown) => {
			takesFocus.current = false;
			host.error(err);
		});
	};
	const create = () =>
		attempt(host, async () => {
			const path = await tasks.createDescriptionNote(task.id);
			host.openNote(path, false);
		});
	const unlink = async (e: TargetedEvent<HTMLButtonElement, MouseEvent>) => {
		// The second click of a double click writes nothing.
		if (e.detail > 1) return;
		takesFocus.current = true;
		setIsPicking(false);
		try {
			await tasks.unlinkNote(task.id);
		} catch (err) {
			takesFocus.current = false;
			host.error(err);
		}
	};

	/** What the button that opens the note picker has, and the picker in its line. */
	const opens = { "aria-haspopup": "dialog", "aria-expanded": isPicking, onClick: () => setIsPicking(!isPicking) } as const;
	const picker = isPicking && (
		<NotePicker
			host={host}
			paths={() => host.notePaths()}
			chosen={note?.path ?? null}
			onPick={(path) => void linkPath(path)}
			onClose={() => setIsPicking(false)}
		/>
	);

	if (note === null) {
		return (
			<div ref={areaRef} class="cp-details-section cp-description is-empty">
				<div class="cp-section-heading">Note</div>
				<div class="cp-pop-line">
					<button type="button" class="cp-quiet-row" {...opens}>
						<Icon host={host} icon={ICON.linkNote} />
						<span>Link existing note</span>
					</button>
					{picker}
				</div>
				<button type="button" class="cp-quiet-row" onClick={() => void create()}>
					<Icon host={host} icon={ICON.createNote} />
					<span>Create description note</span>
				</button>
			</div>
		);
	}

	const isMissing = !tasks.noteExists(note.path);
	// The picker is beside the heading, not in it: it takes none of the heading's type.
	const heading = (
		<div class="cp-pop-line">
			<div class="cp-section-heading">
				<span>Note</span>
				<span class="cp-description-actions">
					<button type="button" class="cp-small-action" {...opens}>
						{isMissing ? "Relink" : "Change"}
					</button>
					<button type="button" class="cp-small-action" onClick={(e) => void unlink(e)}>
						Unlink
					</button>
				</span>
			</div>
			{picker}
		</div>
	);

	if (isMissing) {
		const suggestion = tasks.relinkSuggestion(task.id);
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

	const also = tasks.alsoLinkedFrom(task.id);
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
							{also.map((t) => (
								<li key={t.id}>
									<TaskLink task={t} onSelect={onSelect} />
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
	useLayoutEffect(() => {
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
