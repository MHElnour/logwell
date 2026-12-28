import type { ComponentChildren } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { WeekStart } from "../../app/settings";
import { tagsByLabel } from "../../domain/tags";
import { MAX_DURATION_MIN } from "../../domain/tasks";
import { noteDisplayName } from "../../domain/notes";
import { INBOX_NAME, type LocalDate, PRIORITIES, priorityLabel } from "../../domain/types";
import { SrOnly } from "../common";
import { DurationPresets } from "../DurationPresets";
import { SUBTASK_LIST_TEXT, formatDateSpec } from "../format";
import { MonthGrid, QuickDates, useMonthView } from "../MonthPicker";
import { RepeatCustom, RepeatPresets } from "../RepeatPicker";
import { Segmented } from "../Segmented";
import { useUniqueId } from "../hooks";
import { ICON } from "../icons";

import { quadrantWords } from "../matrix/quadrants";
import { focusables, popoverKeyDown } from "../popoverKeys";
import { usePopoverFit } from "../popoverFit";
import { QaIcon, type SetIcon } from "./QaIcon";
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
	setIcon: SetIcon;
}

function Row(props: {
	setIcon: SetIcon;
	icon: string;
	label: string;
	row: string;
	value?: string;
	expanded?: boolean;
	disabled?: boolean;
	title?: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			class="cp-pop-row"
			data-row={props.row}
			aria-expanded={props.expanded}
			disabled={props.disabled}
			title={props.title}
			onClick={props.onClick}
		>
			<QaIcon setIcon={props.setIcon} name={props.icon} cls="cp-pop-row-icon" />
			<span class="cp-pop-grow">{props.label}</span>
			{props.value !== undefined && <span class="cp-pop-val">{props.value}</span>}
			<QaIcon setIcon={props.setIcon} name={ICON.chevronRight} cls="cp-pop-chevron" />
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
	const { model, setIcon } = props;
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
	const iconHost = useMemo(() => ({ setIcon }), [setIcon]);
	const repeatEnv = () => ({ ...model.repeatEnv(), host: iconHost, weekStart: props.weekStart });
	const repeatLineId = `${id}-repeat`;
	const doneEditing = (row: "time" | "deadline" | "repeat") => {
		setEditing(null);
		// The field unmounts; put focus back on its row so keyboard users keep their place.
		const root = rootRef.current;
		root?.ownerDocument.defaultView?.setTimeout(() => root.querySelector<HTMLElement>(`.cp-pop-row[data-row="${row}"]`)?.focus(), 0);
	};
	usePopoverFit(rootRef, () => model.closePopover(false), undefined, true);
	const close = (refocus: boolean) => model.closePopover(refocus);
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
			<div
				ref={rootRef}
				class="cp-pop cp-date-pop cp-repeat-pop"
				role="dialog"
				aria-labelledby={dialogLabelId}
				onKeyDown={(e) => popoverKeyDown(e, rootRef.current, () => close(true))}
			>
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
		<div
			ref={rootRef}
			class="cp-pop cp-date-pop"
			role="dialog"
			aria-labelledby={dialogLabelId}
			onKeyDown={(e) => popoverKeyDown(e, rootRef.current, () => close(true))}
		>
			<SrOnly id={dialogLabelId}>Date and duration</SrOnly>
			<div class="cp-date-pop-head">
				<SrOnly id={switchLabelId}>Date or duration</SrOnly>
				<Segmented cls="is-even" options={DATE_SWITCH} value={tab} labelledBy={switchLabelId} onPick={setTab} />
			</div>
			<div class="cp-pop-body">
				{tab === "date" ? (
					<>
						<QuickDates
							setIcon={setIcon}
							today={today}
							onPick={(date, isTonight) => {
								pick(date);
								if (isTonight) model.setTime(model.eveningTime());
							}}
						/>
						<div class="cp-month">
							<MonthGrid setIcon={setIcon} view={month} picked={picked} today={today} weekStart={props.weekStart} onPick={pick} />
						</div>
						<div class="cp-pop-rows">
							<Row
								setIcon={setIcon}
								icon={ICON.clock}
								label="Time"
								row="time"
								value={time === "" ? "None" : time}
								expanded={editing === "time"}
								onClick={() => setEditing(editing === "time" ? null : "time")}
							/>
							{editing === "time" && <FieldEdit type="time" label="Time" value={time} onValue={setTimeValue} onDone={() => doneEditing("time")} />}
							<Row
								setIcon={setIcon}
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
										setIcon={setIcon}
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

export function MorePopover(props: PopoverProps & { pickNote: () => Promise<string | null> }) {
	const { model, setIcon } = props;
	const id = useUniqueId("cp-more-pop");
	const [dialogLabelId, priorityLabelId, subTitleId] = ["dialog", "priority", "sub"].map((k) => `${id}-${k}`) as [string, string, string];
	const rootRef = useRef<HTMLDivElement>(null);
	const [sub, setSub] = useState<"list" | "tags" | "quadrant" | null>(null);
	const app = model.env.app;
	const categories = app.categories.list();
	const tags = tagsByLabel(app.store.state.tags);
	const current = model.priorityValue();
	const categoryName = categories.find((c) => c.id === model.categoryValue())?.name ?? INBOX_NAME;
	const tagKeys = model.tagKeysValue();
	const notePath = model.notePathValue();
	const close = (refocus: boolean) => model.closePopover(refocus);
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
			const next = list[(at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length];
			if (next !== undefined) {
				e.preventDefault();
				e.stopPropagation();
				next.focus();
				return;
			}
		}
		popoverKeyDown(e, root, () => close(true));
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

	const pickNote = () => {
		// The note picker is a modal of its own: close the popover first, then apply the choice.
		close(false);
		void props.pickNote().then((path) => {
			if (path !== null) model.setNote(path);
		});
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
							<QaIcon setIcon={setIcon} name={ICON.flag} />
						</button>
					))}
				</div>
				<div class="cp-pop-sep" role="separator" />
				<Row
					setIcon={setIcon}
					icon={ICON.inbox}
					label="List"
					row="list"
					value={categoryName}
					disabled={model.parent !== undefined}
					title={model.parent !== undefined ? SUBTASK_LIST_TEXT : undefined}
					onClick={() => setSub("list")}
				/>
				<Row
					setIcon={setIcon}
					icon={ICON.tag}
					label="Tags"
					row="tags"
					value={tagKeys.length === 0 ? "None" : `${tagKeys.length}`}
					onClick={() => setSub("tags")}
				/>
				<Row
					setIcon={setIcon}
					icon={ICON.note}
					label="Description note"
					row="note"
					value={notePath === null ? "None" : noteDisplayName(notePath)}
					onClick={pickNote}
				/>
				<Row
					setIcon={setIcon}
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
						<QaIcon setIcon={setIcon} name={ICON.chevronLeft} />
					</span>
					<span id={subTitleId}>{title}</span>
				</button>
				<div class="cp-pop-sep" role="separator" />
				<div class="cp-pop-choices" role="group" aria-labelledby={subTitleId}>
					{sub === "list" &&
						categories.map((c) => (
							<button
								key={c.id}
								type="button"
								class={`cp-pop-choice${c.id === model.categoryValue() ? " is-on" : ""}`}
								aria-pressed={c.id === model.categoryValue()}
								onClick={() => {
									model.setCategory(c.id);
									setSub(null);
								}}
							>
								{c.name}
							</button>
						))}
					{sub === "tags" &&
						(tags.length === 0 ? (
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
						))}
					{sub === "quadrant" &&
						(["urgent", "important"] as const).map((flag) => (
							<button
								key={flag}
								type="button"
								class={`cp-pop-choice${model[flag] ? " is-on" : ""}`}
								aria-pressed={model[flag]}
								onClick={() => model.setFlag(flag, !model[flag])}
							>
								{flag === "urgent" ? "Urgent" : "Important"}
							</button>
						))}
				</div>
			</>
		);
	}

	return (
		<div ref={rootRef} class="cp-pop cp-more-pop" role="dialog" aria-labelledby={dialogLabelId} onKeyDown={onKeyDown}>
			<SrOnly id={dialogLabelId}>Priority, list, tags and note</SrOnly>
			{body}
		</div>
	);
}
