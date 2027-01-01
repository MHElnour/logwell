import type { ComponentChildren } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { filterByQuery, matchedParts } from "../domain/matching";
import { clamp } from "../domain/text";
import { Icon, type IconHost, SrOnly } from "./common";
import { useUniqueId } from "./hooks";
import { ICON } from "./icons";
import { LinePopover } from "./LinePopover";
import { VirtualRows } from "./VirtualRows";
import { VIRTUAL_THRESHOLD } from "./virtual";

/** The height of a row before any was measured. */
const ROW_ESTIMATE_PX = 34;

/** A parent's name with more letters than this may be cut, down to a few; a shorter one never is. */
const SHORT_PARENT_LETTERS = 6;

/** What a row shows besides the text that is searched. */
export interface PickerRowLook {
	/** A mark at the start, such as the dot of a list. */
	mark?: ComponentChildren;
	/** What the item is part of, before its text. */
	parent?: string;
	/** A small text at the right. */
	hint?: string;
	/** The tooltip of the text and of the small text, where they alone do not tell the row apart. */
	title?: string;
}

/**
 * A popover to find one of many: a field and, under it, what matches. The focus stays in the field; the arrow keys and
 * the pointer move the marked row, Enter or a click picks, and Escape closes without a pick. It belongs to the line it is
 * drawn in, like every `LinePopover`, and gives the focus back to its button before `onPick` runs.
 */
export function SearchPicker<T>(props: {
	host: IconHost;
	/** Names the popover, and the field while it is empty. */
	title: string;
	/** Everything there is to pick, in the order shown while nothing is typed. Called once, when the picker opens. */
	read: () => readonly T[];
	idOf: (item: T) => string;
	/** The text that is searched. */
	textOf: (item: T) => string;
	/** Called for the rows that are drawn only. */
	lookOf: (item: T) => PickerRowLook;
	/** The id of the chosen item; null for none. */
	chosen: string | null;
	/** The name of the choice of nothing, which comes first while nothing is typed; without it there is no such row. */
	none?: string;
	/** See `LinePopover`. */
	fromMenu?: string;
	/** Gets null for the choice of nothing. */
	onPick: (item: T | null) => void;
	onClose: () => void;
}) {
	const { host, title, idOf, textOf, chosen, none } = props;
	const id = useUniqueId("cp-picker");
	const [items] = useState(props.read);
	const [query, setQuery] = useState("");
	const typed = query.trim();
	const rows = useMemo<readonly (T | null)[]>(
		() => (typed !== "" ? filterByQuery(items, textOf, typed, Infinity) : none === undefined ? items : [null, ...items]),
		[items, typed],
	);
	/** The id of a row; the choice of nothing has none of its own. */
	const keyOf = (row: T | null) => (row === null ? "" : idOf(row));
	const isChosen = (row: T | null) => (row === null ? chosen === null : idOf(row) === chosen);
	const [mark, setMark] = useState(() => ({ at: Math.max(0, rows.findIndex(isChosen)), isPointed: false }));
	const marked = mark.at;
	const listRef = useRef<HTMLDivElement>(null);
	const optionId = (row: T | null) => `${id}-option-${keyOf(row)}`;
	const markedRow = rows[marked];
	const markedId = markedRow === undefined ? undefined : optionId(markedRow);
	useLayoutEffect(() => {
		// The row under the pointer is in view already: moving the list would put another one there.
		if (mark.isPointed) return;
		// Once the popover has its place and the rows their heights, which later layout effects see to.
		queueMicrotask(() => listRef.current?.querySelector(".is-marked")?.scrollIntoView({ block: "nearest" }));
	}, [mark, rows]);
	const pick = (row: T | null) => {
		props.onClose();
		// After the popover is gone and its button has the focus: a dialog that `onPick` opens gives it back there.
		queueMicrotask(() => props.onPick(row));
	};
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.isComposing) return;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") setMark(({ at }) => ({ at: clamp(at + (e.key === "ArrowDown" ? 1 : -1), 0, Math.max(0, rows.length - 1)), isPointed: false }));
		else if (e.key === "Enter" && markedRow !== undefined) pick(markedRow);
		else return;
		e.preventDefault();
		e.stopPropagation();
	};
	const isWindowed = rows.length > VIRTUAL_THRESHOLD;
	const rowOf = (row: T | null, i: number) => {
		const isOn = isChosen(row);
		const text = row === null ? (none ?? "") : textOf(row);
		const { mark, parent, hint, title: tooltip } = row === null ? ({} as PickerRowLook) : props.lookOf(row);
		return (
			<div
				key={keyOf(row)}
				id={optionId(row)}
				role="option"
				class={`cp-opt cp-picker-row${isOn ? " is-on" : ""}${i === marked ? " is-marked" : ""}`}
				aria-selected={isOn}
				aria-setsize={isWindowed ? rows.length : undefined}
				aria-posinset={isWindowed ? i + 1 : undefined}
				onMouseMove={(e) => {
					// A browser may also report a move when the rows go by under a resting pointer: one of 0 px.
					if (e.movementX !== 0 || e.movementY !== 0) setMark((now) => (now.at === i ? now : { at: i, isPointed: true }));
				}}
				onClick={() => pick(row)}
			>
				<span class="cp-opt-check">{isOn && <Icon host={host} icon={ICON.check} />}</span>
				{mark}
				<span class="cp-opt-label" title={tooltip ?? (parent === undefined ? text : `${parent} › ${text}`)}>
					{parent !== undefined && (
						<>
							<span class={`cp-parent-prefix cp-picker-parent${parent.length <= SHORT_PARENT_LETTERS ? " is-short" : ""}`}>{parent}</span>
							<span class="cp-parent-prefix">{" › "}</span>
						</>
					)}
					<span class="cp-picker-text">
						{matchedParts(text, typed).map((part, n) =>
							part.isMatch ? (
								<b key={n} class="cp-picker-match">
									{part.text}
								</b>
							) : (
								part.text
							),
						)}
					</span>
				</span>
				{hint !== undefined && (
					<small class="cp-opt-hint" title={tooltip}>
						{hint}
					</small>
				)}
			</div>
		);
	};
	return (
		<LinePopover
			cls="cp-picker-pop"
			shrinks
			keepsFocus
			fromMenu={props.fromMenu}
			titleId={`${id}-title`}
			onClose={props.onClose}
			head={
				<div class="cp-picker-head">
					<SrOnly id={`${id}-title`}>{title}</SrOnly>
					<label class="cp-details-field">
						<Icon host={host} icon={ICON.railSearch} />
						<input
							type="text"
							role="combobox"
							autocomplete="off"
							spellcheck={false}
							placeholder={title}
							aria-label={title}
							aria-autocomplete="list"
							aria-expanded={rows.length > 0}
							aria-controls={rows.length > 0 ? `${id}-list` : undefined}
							aria-activedescendant={markedId}
							value={query}
							onInput={(e) => {
								setQuery(e.currentTarget.value);
								setMark({ at: 0, isPointed: false });
							}}
							onKeyDown={onKeyDown}
						/>
					</label>
				</div>
			}
		>
			<div ref={listRef}>
				{rows.length === 0 ? (
					<p class="cp-pop-empty" role="status">
						Nothing found.
					</p>
				) : (
					<VirtualRows
						enabled={isWindowed}
						items={rows}
						keyOf={keyOf}
						renderItem={rowOf}
						box={{ class: "cp-opts", role: "listbox", id: `${id}-list`, "aria-labelledby": `${id}-title` }}
						scroller=".cp-pop-body"
						estimate={ROW_ESTIMATE_PX}
						pinned={[markedRow === undefined ? null : keyOf(markedRow)]}
					/>
				)}
			</div>
		</LinePopover>
	);
}
