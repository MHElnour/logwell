import { ICON } from "../icons";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { WeekStart } from "../../domain/types";
import { clamp } from "../../domain/text";
import type { Chip } from "../../parsing";
import { ChoiceField } from "../ChoiceField";
import { Icon, type IconHost, SrOnly, isUndoKey } from "../common";
import { specFromInputs, specInputs } from "../format";
import { useUniqueId } from "../hooks";
import type { UiHost } from "../host";
import { type Option, listOptions } from "../OptionList";
import { isFocusLost, onPressOutside, popoverKeyDown } from "../popoverKeys";
import { chipActionHint, chipHint, chipLabel } from "./chipLabels";
import { DatePopover, MorePopover } from "./AddBarPopovers";
import { manualPills } from "./manualPills";
import type { QuickAddModel } from "./QuickAddModel";

// The shared Quick Add editor: an input with highlighted spans, the chip
// row and the inline picker of the chip being chosen. The modal form
// and the inline add bar both render it, so there is one set of keyboard rules.

export function QuickAddEditor(props: {
	model: QuickAddModel;
	attachTokenSuggest: UiHost["attachTokenSuggest"];
	ariaLabel: string;
	placeholder: string;
	inputClass?: string;
	autoFocus?: boolean;
	/** The date popover's week start, the host that draws the icons and the note picker of the more menu. */
	weekStart: WeekStart;
	host: IconHost;
	pickNote: () => Promise<string | null>;
}) {
	const { model } = props;
	const chipsLabelId = useUniqueId("cp-qa-chips-label");
	const rootRef = useRef<HTMLDivElement>(null);
	const wrapRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const mirrorRef = useRef<HTMLDivElement>(null);
	const [roving, setRoving] = useState<string | null>(null);
	const chips = model.result.chips;
	const pills = manualPills(model);

	// The suggester: attached once; it owns Enter, arrows and Escape while it is open.
	useLayoutEffect(() => {
		const input = inputRef.current;
		if (input === null) return;
		const suggest = props.attachTokenSuggest(input, (d) => model.bind(d, input.ownerDocument.defaultView ?? undefined));
		model.suggesterBusy = () => suggest.isOpen();
		return () => {
			model.suggesterBusy = () => false;
			suggest.dispose();
		};
	}, [model]);

	useEffect(() => {
		if (props.autoFocus === true) inputRef.current?.focus();
	}, []);

	// Focus requests from the controller (after a dismiss, a pick or a blocked save). A layout effect: the focus moves
	// with the change that asked for it. One frame later it would take the focus from where the user went meanwhile.
	useLayoutEffect(() => {
		const target = model.focus;
		if (target === null) return;
		model.focus = null;
		const root = rootRef.current;
		if (root === null || (target.kind === "tool" && target.ifLost === true && !isFocusLost(root.ownerDocument))) return;
		let el: HTMLElement | null = inputRef.current;
		if (target.kind === "panel") el = root.querySelector<HTMLElement>(".cp-qa-panel .cp-choice-field, .cp-qa-panel input");
		else if (target.kind === "tool") el = root.querySelector<HTMLElement>(`.cp-qa-tool[data-tool="${target.tool}"]`);
		// All fields is beside the bar, in the form. A note typed in the text takes the link's place, without a button.
		else if (target.kind === "noteLink") el = root.closest(".cp-quick-add")?.querySelector<HTMLElement>(".cp-quick-add-note .cp-field-action") ?? el;
		else if (target.kind === "chip") el = root.querySelector<HTMLElement>(`[data-chip-id="${target.id}"] .cp-qa-chip-main`) ?? el;
		else if (target.kind === "value") {
			// Without a value there, the one before it, else the chip next to the values.
			const values = [...root.querySelectorAll<HTMLElement>(".cp-qa-manual-remove")];
			el = values[target.index] ?? values.at(-1) ?? [...root.querySelectorAll<HTMLElement>(".cp-qa-chip-main")].at(-1) ?? el;
		}
		// Focusing forces a layout of all the commit touched, so not after a save when the title already has the focus.
		if (el !== root.ownerDocument.activeElement) el?.focus();
	}, [model, model.focusTick]);

	// A press on anything but the popover and the controls of the bar closes the popover. As with Escape, a focus that it
	// leaves on nothing goes back to the title when it was there, else to the button of the popover.
	const popover = model.popover;
	useLayoutEffect(() => {
		const wrap = wrapRef.current;
		if (popover === null || wrap === null) return;
		return onPressOutside(wrap, (lostFrom) => {
			const input = inputRef.current;
			model.closePopover(lostFrom !== null && lostFrom !== input);
			if (lostFrom !== null && lostFrom === input) input.focus();
		});
	}, [model, popover]);

	// Keep the highlight layer aligned when a long input scrolls (onScroll) and when its own content changes
	// (new text or chips can change how far the layer can scroll). Reading `scrollLeft` forces a layout of
	// everything the commit touched, so it must not run on every commit: a save re-renders the whole app, and
	// at 50,000 tasks that forced layout cost 350-475 ms. The chips are compared by what is drawn, not by
	// identity: the controller reparses on every store change and hands out a new result each time.
	const mirrorKey = chips.map((c) => `${c.id}:${c.status}`).join("|");
	useLayoutEffect(() => {
		if (mirrorRef.current !== null && inputRef.current !== null) mirrorRef.current.scrollLeft = inputRef.current.scrollLeft;
	}, [model, model.input, mirrorKey]);

	const open = model.openChipId === null ? undefined : model.chip(model.openChipId);
	const active = chips.some((c) => c.id === roving) ? roving : (chips[0]?.id ?? null);

	const moveFocus = (from: number, to: number) => {
		const target = chips[clamp(to, 0, chips.length - 1)];
		if (target === undefined || to === from) return;
		rootRef.current?.querySelector<HTMLElement>(`[data-chip-id="${target.id}"] .cp-qa-chip-main`)?.focus();
	};

	const onChipKey = (e: KeyboardEvent, chip: Chip, index: number) => {
		if (e.isComposing) return;
		if (e.key === "ArrowRight") moveFocus(index, index + 1);
		else if (e.key === "ArrowLeft") moveFocus(index, index - 1);
		else if (e.key === "Home") moveFocus(index, 0);
		else if (e.key === "End") moveFocus(index, chips.length - 1);
		else if (e.key === "Delete" || e.key === "Backspace") model.dismiss(chip);
		else if (e.key === "Enter") model.activate(chip);
		else return;
		e.preventDefault();
		e.stopPropagation();
	};

	const labelEnv = {
		zone: model.env.app.settings.zone(),
		today: model.env.app.queryContext().today,
		categories: model.env.app.categories.list(),
		sections: model.env.app.store.state.sections,
		tags: model.env.app.store.state.tags,
	};

	/** With a draft in the bar the undo key is meant for that, never for the last saved change. A field undoes its own text. */
	const onUndoKey = (e: KeyboardEvent) => {
		if (isUndoKey(e) && model.hasDraft) e.stopPropagation();
	};

	return (
		<div ref={rootRef} class="cp-qa" onKeyDown={onUndoKey}>
			<div class="cp-qa-card">
				<div ref={wrapRef} class="cp-qa-barwrap">
					<div class="cp-qa-bar">
						<Icon host={props.host} icon={ICON.add} cls="cp-qa-lead" />
						<div class="cp-qa-input-wrap">
							<div ref={mirrorRef} class="cp-qa-mirror" aria-hidden="true">
								{/* One inline wrapper: as direct flex items, the spaces between highlights were
								    dropped and every highlight after them drifted left (found in manual testing). */}
								<span class="cp-qa-mirror-text">{mirrorSegments(model.input, chips)}</span>
							</div>
							<input
								ref={inputRef}
								class={`cp-qa-input ${props.inputClass ?? ""}`}
								type="text"
								placeholder={props.placeholder}
								aria-label={props.ariaLabel}
								autocomplete="off"
								spellcheck={false}
								value={model.input}
								onInput={(e) => model.setInput(e.currentTarget.value)}
								onScroll={() => {
									if (mirrorRef.current !== null && inputRef.current !== null) mirrorRef.current.scrollLeft = inputRef.current.scrollLeft;
								}}
								onKeyDown={(e) => {
									if (e.isComposing || e.defaultPrevented) return;
									if (e.key === "Escape") {
										// Escape closes only an open popover; otherwise the host's own handling applies.
										if (model.closePopover(false)) {
											e.preventDefault();
											e.stopPropagation();
										}
										return;
									}
									if (e.key !== "Enter") return;
									e.preventDefault();
									void model.requestSave();
								}}
							/>
						</div>
						<button
							type="button"
							class={`cp-qa-tool${popover === "date" ? " is-on" : ""}`}
							data-tool="date"
							aria-label="Date"
							aria-haspopup="dialog"
							aria-expanded={popover === "date"}
							onClick={() => model.togglePopover("date")}
						>
							<Icon host={props.host} icon="calendar" />
						</button>
						<button
							type="button"
							class={`cp-qa-tool${popover === "more" ? " is-on" : ""}`}
							data-tool="more"
							aria-label="Priority, list, tags and note"
							aria-haspopup="dialog"
							aria-expanded={popover === "more"}
							onClick={() => model.togglePopover("more")}
						>
							<Icon host={props.host} icon={ICON.chevronDown} />
						</button>
					</div>
					{popover === "date" && <DatePopover model={model} host={props.host} weekStart={props.weekStart} />}
					{popover === "more" && <MorePopover model={model} host={props.host} pickNote={props.pickNote} />}
				</div>
				{(chips.length > 0 || pills.length > 0) && (
					<>
						{/* A sibling, not a child: a list owns only list items. */}
						<SrOnly id={chipsLabelId}>Recognized items</SrOnly>
						<div class="cp-qa-chips" role="list" aria-labelledby={chipsLabelId}>
							{chips.map((chip, index) => {
								const notice = model.noticeFor(chip);
								const hint = chipHint(chip, notice);
								const fixed = model.isFixedCategory(chip);
								const label = chipLabel(chip, chip.rule === undefined ? labelEnv : { ...labelEnv, anchor: model.chipRepeatStart(chip) });
								const name = `${chipActionHint(chip, model.panelKind(chip) !== null, fixed)}${label}${hint === null ? "" : `. ${hint}`}. Press Delete to keep as text`;
								return (
									<div
										key={chip.id}
										role="listitem"
										class={`cp-qa-chip cp-qa-chip-${chip.status}${chip.warning !== undefined ? " has-warning" : ""}`}
										data-chip-id={chip.id}
										data-status={chip.status}
										data-kind={chip.kind}
										data-priority={chip.kind === "priority" ? chip.priority : undefined}
									>
										<Icon host={props.host} icon={CHIP_ICON[chip.kind]} cls="cp-qa-chip-icon" />
										<button
											type="button"
											class="cp-qa-chip-main"
											aria-label={name}
											tabIndex={chip.id === active ? 0 : -1}
											onFocus={() => setRoving(chip.id)}
											onKeyDown={(e) => onChipKey(e, chip, index)}
											onClick={() => model.activate(chip)}
										>
											<span class="cp-qa-chip-label">{label}</span>
											{hint !== null && <span class="cp-qa-chip-hint">{hint}</span>}
										</button>
										<button
											type="button"
											class="cp-qa-chip-remove"
											tabIndex={-1}
											aria-label={`Keep "${chip.text}" as text`}
											onClick={() => model.dismiss(chip)}
										>
											<Icon host={props.host} icon={ICON.close} />
										</button>
									</div>
								);
							})}
							{pills.map((pill, index) => (
								<div
									key={pill.key}
									role="listitem"
									class="cp-qa-manual"
									data-kind={pill.kind}
									data-priority={pill.priority}
								>
									<Icon host={props.host} icon={pill.icon} cls="cp-qa-chip-icon" />
									<span class="cp-qa-manual-label">{pill.label}</span>
									<button
										type="button"
										class="cp-qa-manual-remove"
										aria-label={`Remove ${pill.label}`}
										onClick={() => {
											model.requestFocus({ kind: "value", index });
											pill.remove();
										}}
									>
										<Icon host={props.host} icon={ICON.close} />
									</button>
								</div>
							))}
						</div>
					</>
				)}
			</div>
			{model.message !== null && (
				<div class="cp-form-message" role="alert">
					{model.message}
				</div>
			)}
			{open !== undefined && <ChipPanel key={open.id} model={model} chip={open} host={props.host} />}
		</div>
	);
}

const CHIP_ICON: Record<Chip["kind"], string> = {
	scheduled: "calendar",
	deadline: ICON.deadline,
	duration: ICON.duration,
	category: "list",
	tag: ICON.tag,
	note: ICON.note,
	priority: ICON.flag,
	recurrence: ICON.repeat,
	repeatEnd: ICON.repeat,
};

/** The highlight class of a span by kind: date blue, duration neutral, list accent, priority by level. */
function spanKindClass(chip: Chip): string {
	switch (chip.kind) {
		case "scheduled":
		case "deadline":
			return "cp-qa-tok-date";
		case "duration":
			return "cp-qa-tok-dur";
		case "category":
			return "cp-qa-tok-cat";
		case "priority":
			return `cp-qa-tok-pri cp-qa-tok-pri-${chip.priority ?? 0}`;
		case "tag":
			return "cp-qa-tok-tag";
		case "recurrence":
		case "repeatEnd":
			return "cp-qa-tok-repeat";
		default:
			return "cp-qa-tok-other";
	}
}

/** The input text with every recognized span in a <mark>, for the layer behind the input. */
function mirrorSegments(input: string, chips: readonly Chip[]): ComponentChildren {
	const out: ComponentChildren[] = [];
	let at = 0;
	for (const chip of chips) {
		if (chip.span.start < at) continue;
		if (chip.span.start > at) out.push(input.slice(at, chip.span.start));
		out.push(
			<mark key={chip.id} class={`cp-qa-span cp-qa-span-${chip.status} ${spanKindClass(chip)}`}>
				{input.slice(chip.span.start, chip.span.end)}
			</mark>,
		);
		at = chip.span.end;
	}
	out.push(input.slice(at));
	return out;
}

/** The picker or editor of one chip. It is part of the same form, never a second dialog. */
function ChipPanel({ model, chip, host }: { model: QuickAddModel; chip: Chip; host: IconHost }) {
	const titleId = useUniqueId("cp-qa-panel-title");
	const labelId = useUniqueId("cp-qa-panel-label");
	const kind = model.panelKind(chip);
	/** What was picked in the field; Apply and Enter take it. */
	const [picked, setPicked] = useState<string | null>(null);
	const dateRef = useRef<HTMLInputElement>(null);
	const timeRef = useRef<HTMLInputElement>(null);
	if (kind === null) return null;

	let options: Option<string>[] = [];
	let initial = "";
	if (kind === "alternatives") {
		options = (chip.alternatives ?? []).map((a, i) => ({ id: String(i), label: a.label }));
		initial = "0";
	} else if (kind === "categories") {
		options = listOptions(host, model.env.app.categories.list());
		initial = model.pickerCategory();
	} else if (kind === "candidates") {
		options = (chip.candidates ?? []).map((p) => ({ id: p, label: p, title: p }));
		initial = options[0]?.id ?? "";
	}
	// An option that is gone meanwhile, such as a removed list, leaves the first choice.
	const value = (options.find((o) => o.id === (picked ?? initial)) ?? options[0])?.id ?? "";

	const apply = () => {
		if (kind === "edit") {
			const spec = specFromInputs(dateRef.current?.value ?? "", chip.kind === "deadline" ? "" : (timeRef.current?.value ?? ""), model.env.app.settings.zone());
			if (spec === null) return;
			model.setChipDate(chip, spec);
			return;
		}
		if (kind === "alternatives") {
			const alt = chip.alternatives?.[Number(value)];
			if (alt?.rule !== undefined) model.setChipRule(chip, alt.rule);
			else if (alt?.value !== undefined) model.setChipDate(chip, alt.value);
		} else if (kind === "categories") model.pickCategory(chip, value);
		else model.pickNote(chip, value);
	};

	/** Enter in a field applies; on another button it is a click. The panel has the focus after a press on its text or a gap. */
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key === "Enter" && !e.isComposing && (e.target as Element).matches("input, .cp-choice-field")) {
			// The field is a button: without this, Enter would open its list too.
			e.preventDefault();
			apply();
		}
		popoverKeyDown(e, null, () => model.closePanel());
	};

	const title =
		kind === "alternatives"
			? `Choose a value for "${chip.text}"`
			: kind === "categories"
				? `List for "${chip.text}"`
				: kind === "candidates"
					? `Note for "${chip.text}"`
					: `Edit "${chip.text}"`;

	let body: ComponentChildren;
	if (kind === "edit") {
		const initial = chip.date === undefined ? { date: "", time: "" } : specInputs(chip.date, model.env.app.settings.zone());
		body = (
			<>
				<label class="cp-field">
					<span>Date</span>
					<input ref={dateRef} type="date" value={initial.date} />
				</label>
				{chip.kind === "scheduled" && (
					<label class="cp-field">
						<span>Time</span>
						<input ref={timeRef} type="time" value={initial.time} />
					</label>
				)}
			</>
		);
	} else {
		body = (
			<div class="cp-field">
				<span id={labelId}>{kind === "categories" ? "List" : kind === "candidates" ? "Note" : "Value"}</span>
				<ChoiceField host={host} labelledBy={labelId} options={options} value={value} onPick={setPicked} />
			</div>
		);
	}

	return (
		<div class="cp-qa-panel" role="group" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
			<span id={titleId} class="cp-qa-panel-title">
				{title}
			</span>
			{body}
			<button type="button" class="cp-qa-apply mod-cta" onClick={apply}>
				Apply
			</button>
			<button type="button" class="cp-qa-cancel" onClick={() => model.closePanel()}>
				Cancel
			</button>
		</div>
	);
}
