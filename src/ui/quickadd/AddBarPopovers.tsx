import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { tagsByLabel } from "../../domain/tags";
import { quadrantFlags } from "../../domain/matrix";
import { MAX_DURATION_MIN } from "../../domain/tasks";
import { noteDisplayName } from "../../domain/notes";
import { INBOX_NAME, type LocalDate, PRIORITIES, priorityLabel, type WeekStart } from "../../domain/types";
import { Icon, type IconHost, SrOnly } from "../common";
import { DurationPresets } from "../DurationPresets";
import { SUBTASK_LIST_TEXT, formatDateSpec } from "../format";
import { MonthGrid, QuickDates, useMonthView } from "../MonthPicker";
import { RepeatCustom, RepeatPresets } from "../RepeatPicker";
import { Segmented } from "../Segmented";
import { useUniqueId } from "../hooks";
import { ICON } from "../icons";

import { QUADRANT_LIST, quadrantWords } from "../matrix/quadrants";
import { NotePicker } from "../NotePicker";
import { OptionList, listOptions } from "../OptionList";
import { focusables, popoverBox } from "../popoverKeys";
import { usePopoverFit } from "../popoverFit";
import type { QuickAddModel } from "./QuickAddModel";

// The add bar's two popovers: the date popover and the more menu.
// They render inside the plugin container (never on the body; popoverFit.ts lifts them into the
// top layer without moving them) and apply values through the QuickAddModel's manual-field API,
// so the rules for typed and manual values apply unchanged.
//
// Keys: Escape closes only the popover (and stops there, so neither the form, the view nor the
// modal also acts); Enter inside the popover activates the focused control and never saves;
// Tab cycles inside; the day grid and the priority flags use arrow keys.

interface PopoverProps {
	model: QuickAddModel;
	host: IconHost;
}

function Row(props: {
	host: IconHost;
	icon: string;
	label: string;
	row: string;
	value?: string;
	expanded?: boolean;
	/** It opens a popover of its own. */
	haspopup?: "dialog";
	disabled?: boolean;
	title?: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			class="cp-pop-row"
			data-row={props.row}
			aria-haspopup={props.haspopup}
			aria-expanded={props.expanded}
			disabled={props.disabled}
			title={props.title}
			onClick={props.onClick}
		>
			<Icon host={props.host} icon={props.icon} cls="cp-pop-row-icon" />
			<span class="cp-pop-grow">{props.label}</span>
			{props.value !== undefined && <span class="cp-pop-val">{props.value}</span>}
			<Icon host={props.host} icon={ICON.chevronRight} cls="cp-pop-chevron" />
		</button>
	);
}

/** A native time or date input inside a popover row; it takes focus when it appears, not a frame later (see QuickAddEditor). */
function FieldEdit(props: { type: "time" | "date"; label: string; value: string; onValue: (v: string) => void; onDone: () => void }) {
	const ref = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		ref.current?.focus();
	}, []);
	return (
		<div class="cp-pop-edit">
			<input
				ref={ref}
				type={props.type}
				aria-label={props.label}
				value={props.value}
				onInput={(e) => props.onValue(e.currentTarget.value)}
				onKeyDown={(e) => {
					if (e.key !== "Enter" || e.isComposing) return;
					e.preventDefault();
					e.stopPropagation();
					props.onDone();
				}}
			/>
		</div>
	);
}

// -- Date popover ---------------------------------------------------------------

const DATE_SWITCH = [
	{ id: "date", label: "Date" },
	{ id: "duration", label: "Duration" },
] as const;

export function DatePopover(props: PopoverProps & { weekStart: WeekStart }) {
	const { model, host } = props;
	// Containers are named with aria-labelledby: Obsidian tooltips any element with an aria-label.
	const id = useUniqueId("cp-date-pop");
	const [dialogLabelId, switchLabelId, durLabelId] = ["dialog", "switch", "dur"].map((k) => `${id}-${k}`) as [string, string, string];
	const rootRef = useRef<HTMLDivElement>(null);
	const app = model.env.app;
	const today = app.queryContext().today;
	const zone = app.settings.zone();
	const { date: picked, time } = model.dateInputs();
	const deadline = model.deadlineInput();
	const [tab, setTab] = useState<"date" | "duration">("date");
	const month = useMonthView(picked !== "" ? picked : today);
	const [editing, setEditing] = useState<"time" | "deadline" | null>(null);
	// The Repeat row opens the presets in place; "Custom…" swaps the whole popover for the custom editor.
	const [repeatOpen, setRepeatOpen] = useState(false);
	const [face, setFace] = useState<"date" | "custom">("date");
	const [cameBack, setCameBack] = useState(false);
	const repeat = model.repeatValue();
	const repeatEnv = () => ({ ...model.repeatEnv(), host, weekStart: props.weekStart });
	const repeatLineId = `${id}-repeat`;
	const doneEditing = (row: "time" | "deadline" | "repeat") => {
		setEditing(null);
		// The field unmounts; put focus back on its row so keyboard users keep their place.
		const root = rootRef.current;
		root?.ownerDocument.defaultView?.setTimeout(() => root.querySelector<HTMLElement>(`.cp-pop-row[data-row="${row}"]`)?.focus(), 0);
	};
	usePopoverFit(rootRef, () => model.closePopover(false), undefined, true);
	const close = (refocus: boolean) => model.closePopover(refocus);
	const box = popoverBox(rootRef, dialogLabelId, () => close(true));
	const pick = (date: LocalDate) => {
		model.setDate(date);
		month.show(date, false);
	};

	const setTimeValue = (v: string) => {
		if (v !== "" && picked === "") pick(today);
		model.setTime(v);
	};
	const deadlineText = deadline === "" ? "None" : formatDateSpec({ kind: "date", date: deadline }, zone, today);
	// A subtask does not repeat, so its bar has no Repeat row.
	const canRepeat = model.parent === undefined;
	const pickRepeat = (choice: Parameters<QuickAddModel["setRepeat"]>[0]) => {
		model.setRepeat(choice);
		setRepeatOpen(false);
		setCameBack(false);
		setFace("date");
		doneEditing("repeat");
	};

	if (face === "custom") {
		return (
			<div {...box} class="cp-pop cp-date-pop cp-repeat-pop">
				<div class="cp-pop-body">
					<RepeatCustom
						{...repeatEnv()}
						titleId={dialogLabelId}
						value={repeat}
						onBack={() => {
							setCameBack(true);
							setFace("date");
						}}
						onDone={pickRepeat}
					/>
				</div>
			</div>
		);
	}

	return (
		<div {...box} class="cp-pop cp-date-pop">
			<SrOnly id={dialogLabelId}>Date and duration</SrOnly>
			<div class="cp-date-pop-head">
				<SrOnly id={switchLabelId}>Date or duration</SrOnly>
				<Segmented cls="is-even" options={DATE_SWITCH} value={tab} labelledBy={switchLabelId} onPick={setTab} />
			</div>
			<div class="cp-pop-body">
				{tab === "date" ? (
					<>
						<QuickDates
							host={host}
							today={today}
							onPick={(date, isTonight) => {
								pick(date);
								if (isTonight) model.setTime(model.eveningTime());
							}}
						/>
						<div class="cp-month">
							<MonthGrid host={host} view={month} picked={picked} today={today} weekStart={props.weekStart} onPick={pick} />
						</div>
						<div class="cp-pop-rows">
							<Row
								host={host}
								icon={ICON.clock}
								label="Time"
								row="time"
								value={time === "" ? "None" : time}
								expanded={editing === "time"}
								onClick={() => setEditing(editing === "time" ? null : "time")}
							/>
							{editing === "time" && <FieldEdit type="time" label="Time" value={time} onValue={setTimeValue} onDone={() => doneEditing("time")} />}
							<Row
								host={host}
								icon={ICON.deadline}
								label="Deadline"
								row="deadline"
								value={deadlineText}
								expanded={editing === "deadline"}
								onClick={() => setEditing(editing === "deadline" ? null : "deadline")}
							/>
							{editing === "deadline" && (
								<FieldEdit type="date" label="Deadline" value={deadline} onValue={(v) => model.setDeadline(v)} onDone={() => doneEditing("deadline")} />
							)}
							{canRepeat && (
								<>
									<Row
										host={host}
										icon={ICON.repeat}
										label="Repeat"
										row="repeat"
										value={model.repeatText()}
										expanded={repeatOpen}
										onClick={() => {
											setCameBack(false);
											setRepeatOpen(!repeatOpen);
										}}
									/>
									{repeatOpen && (
										<>
											<SrOnly id={repeatLineId}>Repeat</SrOnly>
											<RepeatPresets {...repeatEnv()} value={repeat} labelledBy={repeatLineId} cameBack={cameBack} onPick={pickRepeat} onCustom={() => setFace("custom")} />
										</>
									)}
									{repeat !== null && deadline !== "" && <p class="cp-pop-empty">A repeating task has no deadline.</p>}
								</>
							)}
						</div>
					</>
				) : (
					<div class="cp-dur">
						<SrOnly id={durLabelId}>Duration</SrOnly>
						<DurationPresets labelledBy={durLabelId} value={model.durationInput()} onPick={(min) => model.setDuration(min)} />
						<label class="cp-dur-custom">
							<span>Custom (minutes)</span>
							<input
								type="number"
								min={1}
								max={MAX_DURATION_MIN}
								step={1}
								value={model.durationInput()}
								onInput={(e) => model.setDuration(e.currentTarget.value)}
							/>
						</label>
					</div>
				)}
			</div>
			<div class="cp-pop-foot cp-pbtns">
				<button
					type="button"
					class="cp-pop-clear"
					onClick={() => {
						model.clearDateFields();
						setEditing(null);
					}}
				>
					Clear
				</button>
				<button type="button" class="cp-pop-ok" onClick={() => close(true)}>
					OK
				</button>
			</div>
		</div>
	);
}

// -- More menu ------------------------------------------------------------------

export function MorePopover(props: PopoverProps & { notePaths: () => readonly string[] }) {
	const { model, host } = props;
	const id = useUniqueId("cp-more-pop");
	const [dialogLabelId, priorityLabelId, subTitleId] = ["dialog", "priority", "sub"].map((k) => `${id}-${k}`) as [string, string, string];
	const rootRef = useRef<HTMLDivElement>(null);
	const [sub, setSub] = useState<"list" | "tags" | "quadrant" | null>(null);
	const [isPickingNote, setIsPickingNote] = useState(false);
	const app = model.env.app;
	const categories = app.categories.list();
	const tags = tagsByLabel(app.store.state.tags);
	const current = model.priorityValue();
	const categoryName = categories.find((c) => c.id === model.categoryValue())?.name ?? INBOX_NAME;
	const tagKeys = model.tagKeysValue();
	const notePath = model.notePathValue();
	const box = popoverBox(rootRef, dialogLabelId, () => model.closePopover(true));
	usePopoverFit(rootRef, () => model.closePopover(false), undefined, true);

	// Focus goes to the current priority flag when the menu opens, and to the first control of a submenu. After
	// usePopoverFit, which shows the popover: what is not shown takes no focus.
	useLayoutEffect(() => {
		const root = rootRef.current;
		if (root === null) return;
		const target = sub === null ? root.querySelector<HTMLElement>(".cp-pri-flag.is-on") : root.querySelector<HTMLElement>(".cp-pop-back");
		target?.focus();
	}, [sub]);

	const onKeyDown = (e: KeyboardEvent) => {
		const root = rootRef.current;
		if (!e.isComposing && root !== null && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
			const list = focusables(root);
			const at = list.indexOf(root.ownerDocument.activeElement as HTMLElement);
			// With the focus on the popover itself, Down starts at the first control and Up at the last.
			const next = list[e.key === "ArrowDown" ? (at + 1) % list.length : (at <= 0 ? list.length : at) - 1];
			if (next !== undefined) {
				e.preventDefault();
				e.stopPropagation();
				next.focus();
				return;
			}
		}
		box.onKeyDown(e);
	};

	const onFlagKey = (e: KeyboardEvent, index: number) => {
		if (e.isComposing || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
		const flags = [...(rootRef.current?.querySelectorAll<HTMLElement>(".cp-pri-flag") ?? [])];
		const next = flags[(index + (e.key === "ArrowRight" ? 1 : -1) + flags.length) % flags.length];
		if (next === undefined) return;
		e.preventDefault();
		e.stopPropagation();
		next.focus();
	};

	let body: ComponentChildren;
	if (sub === null) {
		body = (
			<>
				<div class="cp-pop-label" id={priorityLabelId}>
					Priority
				</div>
				<div class="cp-pri-flags" role="group" aria-labelledby={priorityLabelId}>
					{PRIORITIES.map((p, i) => (
						<button
							key={p}
							type="button"
							class={`cp-pri-flag cp-flag-${p}${current === p ? " is-on" : ""}`}
							aria-label={priorityLabel(p)}
							aria-pressed={current === p}
							onClick={() => model.setPriority(p)}
							onKeyDown={(e) => onFlagKey(e, i)}
						>
							<Icon host={host} icon={ICON.flag} />
						</button>
					))}
				</div>
				<div class="cp-pop-sep" role="separator" />
				<Row
					host={host}
					icon={ICON.inbox}
					label="List"
					row="list"
					value={categoryName}
					disabled={model.parent !== undefined}
					title={model.parent !== undefined ? SUBTASK_LIST_TEXT : undefined}
					onClick={() => setSub("list")}
				/>
				<Row
					host={host}
					icon={ICON.tag}
					label="Tags"
					row="tags"
					value={tagKeys.length === 0 ? "None" : `${tagKeys.length}`}
					onClick={() => setSub("tags")}
				/>
				<div class="cp-pop-line">
					<Row
						host={host}
						icon={ICON.note}
						label="Description note"
						row="note"
						value={notePath === null ? "None" : noteDisplayName(notePath)}
						haspopup="dialog"
						expanded={isPickingNote}
						onClick={() => setIsPickingNote(!isPickingNote)}
					/>
					{isPickingNote && (
						<NotePicker host={host} paths={props.notePaths} chosen={notePath} onPick={(path) => model.linkPickedNote(path)} onClose={() => setIsPickingNote(false)} />
					)}
				</div>
				<Row
					host={host}
					icon={ICON.railMatrix}
					label="Matrix quadrant"
					row="quadrant"
					value={model.urgent || model.important ? quadrantWords(model.urgent, model.important) : "Not set"}
					onClick={() => setSub("quadrant")}
				/>
			</>
		);
	} else {
		const title = sub === "list" ? "List" : sub === "tags" ? "Tags" : "Matrix quadrant";
		body = (
			<>
				<button type="button" class="cp-pop-back" title="Back" onClick={() => setSub(null)}>
					<span aria-hidden="true">
						<Icon host={host} icon={ICON.chevronLeft} />
					</span>
					<span id={subTitleId}>{title}</span>
				</button>
				<div class="cp-pop-sep" role="separator" />
				{sub === "list" && (
					<OptionList
						options={listOptions(host, categories)}
						value={model.categoryValue()}
						labelledBy={subTitleId}
						host={host}
						onPick={(categoryId) => {
							model.setCategory(categoryId);
							setSub(null);
						}}
					/>
				)}
				{sub === "tags" && (
					// More than one tag can be on: each is a switch of its own.
					<div class="cp-pop-choices" role="group" aria-labelledby={subTitleId}>
						{tags.length === 0 ? (
							<p class="cp-pop-empty">No tags yet. Type #name in the bar to create one.</p>
						) : (
							tags.map(({ tag: t, label }) => {
								const on = tagKeys.includes(t.key);
								return (
									<button
										key={t.key}
										type="button"
										class={`cp-pop-choice${on ? " is-on" : ""}`}
										aria-pressed={on}
										onClick={() => model.setTags(on ? tagKeys.filter((k) => k !== t.key) : [...tagKeys, t.key])}
									>
										{label}
									</button>
								);
							})
						)}
					</div>
				)}
				{sub === "quadrant" && (
					<OptionList
						options={QUADRANT_LIST.map((q) => ({ id: q.id, label: q.title }))}
						// One quadrant has the two flags as they are.
						value={QUADRANT_LIST.find((q) => q.urgent === model.urgent && q.important === model.important)!.id}
						labelledBy={subTitleId}
						host={host}
						onPick={(q) => {
							const flags = quadrantFlags(q);
							model.setFlag("urgent", flags.urgent);
							model.setFlag("important", flags.important);
							setSub(null);
						}}
					/>
				)}
			</>
		);
	}

	return (
		<div {...box} class="cp-pop cp-more-pop" onKeyDown={onKeyDown}>
			<SrOnly id={dialogLabelId}>Priority, list, tags and note</SrOnly>
			{body}
		</div>
	);
}
