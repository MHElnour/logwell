import { ChoiceField } from "./ChoiceField";
import { ICON } from "./icons";
import { closeLinePopover } from "./LinePopover";
import { NotePicker } from "./NotePicker";
import { listOptions } from "./OptionList";
import type { TargetedKeyboardEvent } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CheckpointApp } from "../app/App";
import type { WeekStart } from "../domain/types";
import { MAX_DURATION_MIN } from "../domain/tasks";
import type { DateLocale } from "../parsing";
import { Icon, type IconHost } from "./common";
import type { QuickAddPreset, UiHost } from "./host";
import { limitHeldEnter } from "./popoverKeys";
import { QuickAddEditor } from "./quickadd/QuickAddEditor";
import { RepeatField } from "./RepeatPicker";
import { useQuickAdd } from "./quickadd/useQuickAdd";
import { TagInput } from "./TagInput";
import { useUniqueId } from "./hooks";

// Quick Add: one input that is parsed on every keystroke, chips
// for what was recognized, and the manual fields below. Enter saves;
// there is no confirmation dialog. The controller is in quickadd/QuickAddModel.

export function QuickAddForm(props: {
	app: CheckpointApp;
	preset: QuickAddPreset;
	locale: () => DateLocale;
	/** What "tonight" means, "HH:mm" (settings). */
	eveningTime: () => string;
	/** The date popover's first weekday (settings). */
	weekStart: () => WeekStart;
	/** Draws the icons. The same object for as long as the form is open. */
	host: IconHost;
	keepOpen: () => boolean;
	notePaths: () => readonly string[];
	resolveNote: (linktext: string) => string[];
	attachTokenSuggest: UiHost["attachTokenSuggest"];
	onSaved: (title: string, warnings: string[]) => void;
	onError: (err: unknown) => void;
	onClose: () => void;
	/** Lets the modal's Escape handler close an open popover or chip picker before it closes the modal. */
	registerEscape: (closePicker: () => boolean) => void;
}) {
	const { app } = props;
	const model = useQuickAdd({
		app,
		preset: props.preset,
		locale: props.locale,
		eveningTime: props.eveningTime,
		resolveNote: props.resolveNote,
		onSaved: props.onSaved,
		onError: props.onError,
		keepOpen: props.keepOpen,
		onClose: props.onClose,
	});
	// The Repeat field of "All fields" opens its picker in place; Escape closes it before the modal.
	const [repeatOpen, setRepeatOpen] = useState(false);
	const [isPickingNote, setIsPickingNote] = useState(false);
	const repeatOpenRef = useRef(false);
	repeatOpenRef.current = repeatOpen;
	const formRef = useRef<HTMLFormElement>(null);
	useEffect(() => {
		// The card of a field goes first, then a popover, a chip picker and the repeat picker; either way the modal stays open.
		props.registerEscape(() => {
			if (closeLinePopover(formRef.current!) || model.closePopover(true) || model.closePanel()) return true;
			if (!repeatOpenRef.current) return false;
			setRepeatOpen(false);
			return true;
		});
	}, [model]);
	useLayoutEffect(() => limitHeldEnter(formRef.current!), []);

	const { host } = props;
	const parent = model.parent;
	const dates = model.dateInputs();
	const categories = app.categories.list();
	const notePath = model.notePathValue();
	// Time shares the Date line and needs a date first: its label stays hidden so it never doubles Obsidian's title tooltip.
	const dateId = useUniqueId("cp-qa-date");
	const timeId = useUniqueId("cp-qa-time");
	const timeHintId = useUniqueId("cp-time-hint");
	const listId = useUniqueId("cp-qa-list");
	const needsDate = dates.date === "";

	const onKeyDown = (e: TargetedKeyboardEvent<HTMLFormElement>) => {
		if (e.key === "Enter" && !e.isComposing && !e.defaultPrevented) {
			const target = e.target as HTMLElement;
			if (target.tagName === "BUTTON") return;
			e.preventDefault();
			void model.requestSave();
		}
	};

	return (
		<form
			ref={formRef}
			class="cp-quick-add"
			onSubmit={(e) => {
				e.preventDefault();
				void model.requestSave();
			}}
			onKeyDown={onKeyDown}
		>
			<QuickAddEditor
				model={model}
				attachTokenSuggest={props.attachTokenSuggest}
				ariaLabel="Task title"
				placeholder={parent === undefined ? "Try “Read chapter 3 tomorrow 7pm @Study !1”" : `Subtask of ${parent.title}`}
				inputClass="cp-quick-add-title"
				autoFocus
				weekStart={props.weekStart()}
				host={host}
				notePaths={props.notePaths}
			/>
			<details class="cp-quick-add-all">
				<summary>All fields</summary>
				<div class="cp-quick-add-fields">
					<div class="cp-field cp-field-date">
						<label class="cp-field-label" for={dateId}>
							Date
						</label>
						<div class="cp-field-control">
							<input id={dateId} type="date" max="9999-12-31" value={dates.date} onInput={(e) => model.setDate(e.currentTarget.value)} />
							<label class="cp-sr-only" for={timeId}>
								Time
							</label>
							<input
								id={timeId}
								type="time"
								value={dates.time}
								disabled={needsDate}
								title={needsDate ? "Pick a date first" : undefined}
								aria-describedby={needsDate ? timeHintId : undefined}
								onInput={(e) => model.setTime(e.currentTarget.value)}
							/>
							{needsDate && (
								<span id={timeHintId} class="cp-field-hint">
									(needs a date)
								</span>
							)}
						</div>
					</div>
					<label class="cp-field">
						<span class="cp-field-label">Deadline</span>
						<input type="date" max="9999-12-31" value={model.deadlineInput()} onInput={(e) => model.setDeadline(e.currentTarget.value)} />
					</label>
					{/* The same picker as the date popover's Repeat row, in place under its button. A subtask does not repeat. */}
					<RepeatField
						host={host}
						text={model.repeatText()}
						value={model.repeatValue()}
						env={() => ({ ...model.repeatEnv(), host, weekStart: props.weekStart() })}
						onChange={(choice) => model.setRepeat(choice)}
						open={repeatOpen}
						onOpenChange={setRepeatOpen}
						disabled={parent !== undefined}
						title={parent !== undefined ? "A subtask cannot repeat" : undefined}
					/>
					<label class="cp-field">
						<span class="cp-field-label">Duration (min)</span>
						<input
							type="number"
							min={1}
							max={MAX_DURATION_MIN}
							step={1}
							placeholder="min"
							value={model.durationInput()}
							onInput={(e) => model.setDuration(e.currentTarget.value)}
						/>
					</label>
					<div class="cp-field">
						<span id={listId} class="cp-field-label">
							List
						</span>
						<div class="cp-field-control">
							<ChoiceField
								host={host}
								labelledBy={listId}
								options={listOptions(host, categories)}
								value={model.categoryValue()}
								disabled={parent !== undefined}
								// A list picked by hand wins over one typed in the title: the chosen one again is no pick.
								onPick={(id) => {
									if (id !== model.categoryValue()) model.setCategory(id);
								}}
							/>
						</div>
					</div>
					<div class="cp-field">
						<span class="cp-field-label">Matrix</span>
						<div class="cp-field-control cp-flag-checks">
							<label>
								<input
									type="checkbox"
									checked={model.urgent}
									onChange={(e) => model.setFlag("urgent", e.currentTarget.checked)}
								/>{" "}
								Urgent
							</label>
							<label>
								<input
									type="checkbox"
									checked={model.important}
									onChange={(e) => model.setFlag("important", e.currentTarget.checked)}
								/>{" "}
								Important
							</label>
						</div>
					</div>
					<div class="cp-field cp-field-tags">
						<span class="cp-field-label">Tags</span>
						<div class="cp-field-control">
							<TagInput
								app={app}
								value={model.tagKeysValue()}
								onChange={(keys) => model.setTags(keys)}
								onError={props.onError}
								host={host}
							/>
						</div>
					</div>
					<div class="cp-field cp-quick-add-note">
						<span class="cp-field-label">Note</span>
						<div class="cp-field-control">
							{notePath === null ? (
								<span class="cp-pop-line">
									<button
										type="button"
										class="cp-field-action"
										aria-haspopup="dialog"
										aria-expanded={isPickingNote}
										onClick={() => setIsPickingNote(!isPickingNote)}
									>
										Link existing note
									</button>
									{isPickingNote && (
										<NotePicker host={host} paths={props.notePaths} chosen={null} onPick={(path) => model.linkPickedNote(path)} onClose={() => setIsPickingNote(false)} />
									)}
								</span>
							) : (
								<span class="cp-chip">
									<span class="cp-chip-text" title={notePath}>
										{notePath}
									</span>
									{model.manual.has("note") ? (
										<button
											type="button"
											class="cp-chip-remove"
											aria-label="Remove note link"
											onClick={() => {
												model.requestFocus({ kind: "noteLink" });
												model.setNote(null);
											}}
										>
											<Icon host={host} icon={ICON.close} />
										</button>
									) : (
										<span class="cp-hint"> (from the text)</span>
									)}
								</span>
							)}
						</div>
					</div>
				</div>
			</details>
			<div class="cp-quick-add-footer">
				<button type="submit" class="mod-cta" disabled={model.saving}>
					Add task ⏎
				</button>
			</div>
		</form>
	);
}
