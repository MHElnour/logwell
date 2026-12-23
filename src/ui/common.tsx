import type { ComponentChildren, TargetedEvent } from "preact";
import { useRef, useState } from "preact/hooks";
import type { DateSpec, Priority, TagColor } from "../domain/types";
import { specFromInputs, specInputs } from "./format";
import type { UiHost } from "./host";
import { useIcon } from "./hooks";
import { ICON, listIcon } from "./icons";

/** What an icon needs from the host. A dashboard block draws its header before it has a database session. */
export type IconHost = Pick<UiHost, "setIcon">;

export function Icon({ host, icon, cls, fallback }: { host: IconHost; icon: string; cls?: string; fallback?: string }) {
	const ref = useIcon(host, icon, fallback);
	return <span ref={ref} class={`cp-icon ${cls ?? ""}`} aria-hidden="true" />;
}

/** An empty list: a large faint icon and one short friendly line. */
export function EmptyState(props: { host: UiHost; icon: string; text: string }) {
	return (
		<div class="cp-empty-state">
			<Icon host={props.host} icon={props.icon} cls="cp-empty-icon" />
			<p class="cp-empty-text">{props.text}</p>
		</div>
	);
}

/**
 * A visually hidden label for a container, referenced with aria-labelledby.
 * Containers must not use aria-label: Obsidian shows a hover tooltip for any element that has
 * one. aria-label stays on controls (buttons, inputs) where the tooltip is wanted.
 */
export function SrOnly(props: { id: string; children: ComponentChildren }) {
	return (
		<span id={props.id} class="cp-sr-only">
			{props.children}
		</span>
	);
}

/** Icon buttons always carry an ARIA label (accessibility rule). */
export function IconButton(props: {
	host: IconHost;
	icon: string;
	label: string;
	onClick: (evt: MouseEvent) => void;
	pressed?: boolean;
	cls?: string;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			class={`cp-icon-button clickable-icon ${props.cls ?? ""}`}
			aria-label={props.label}
			aria-pressed={props.pressed}
			disabled={props.disabled}
			onClick={(e) => props.onClick(e)}
		>
			<Icon host={props.host} icon={props.icon} />
		</button>
	);
}

/**
 * A checkbox for task completion, keyboard reachable with a state-specific label.
 *
 * The click cancels the native toggle, so the box shows only the stored status. A browser undoes a
 * canceled toggle after the event is dispatched, and a store update that re-renders in a microtask
 * can run before that. Preact then finds the DOM already equal to the prop and writes nothing, and
 * the undo leaves the box stale. So the box is set from the latest prop once the event
 * is over. `day` names the day of a repeating task the box is about, when it is not the current one.
 */
export function TaskCheckbox(props: { done: boolean; title: string; onToggle: () => void; tabIndex?: number; priority?: Priority; disabled?: boolean; day?: string }) {
	const ref = useRef<HTMLInputElement>(null);
	const doneRef = useRef(props.done);
	doneRef.current = props.done;
	return (
		<input
			ref={ref}
			type="checkbox"
			class={`cp-task-checkbox task-list-item-checkbox${props.priority ? ` cp-pri-${props.priority}` : ""}`}
			checked={props.done}
			tabIndex={props.tabIndex}
			disabled={props.disabled}
			aria-label={`${props.done ? "Reopen" : "Complete"} "${props.title}"${props.day === undefined ? "" : ` for ${props.day}`}`}
			onClick={(e) => {
				e.preventDefault();
				e.stopPropagation();
				props.onToggle();
				window.setTimeout(() => {
					if (ref.current !== null) ref.current.checked = doneRef.current;
				}, 0);
			}}
			onKeyDown={(e) => e.stopPropagation()}
		/>
	);
}

/** A date input and, unless `time` is null, a time input, named "<label> date" and "<label> time". The caller holds the values. */
export function DateTimeInputs(props: {
	label: string;
	date: string;
	time: string | null;
	onDate: (date: string) => void;
	onTime: (time: string) => void;
	onKeyDown?: (e: KeyboardEvent) => void;
	onPointerDown?: () => void;
	onBlur?: (e: FocusEvent) => void;
}) {
	const { onKeyDown, onPointerDown, onBlur } = props;
	return (
		<>
			<input
				type="date"
				value={props.date}
				aria-label={`${props.label} date`}
				onChange={(e: TargetedEvent<HTMLInputElement>) => props.onDate(e.currentTarget.value)}
				onKeyDown={onKeyDown}
				onPointerDown={onPointerDown}
				onBlur={onBlur}
			/>
			{props.time !== null && (
				<input
					type="time"
					value={props.time}
					disabled={props.date === ""}
					aria-label={`${props.label} time`}
					onChange={(e: TargetedEvent<HTMLInputElement>) => props.onTime(e.currentTarget.value)}
					onKeyDown={onKeyDown}
					onPointerDown={onPointerDown}
					onBlur={onBlur}
				/>
			)}
		</>
	);
}

/** The date and time inputs of a DateSpec in the display zone, named "<label> date" and "<label> time"; each entry is reported by itself. */
export function DateSpecField(props: {
	label: string;
	value: DateSpec | null;
	zone: string;
	onChange: (spec: DateSpec | null) => void;
	/**
	 * Wait until the entry is finished. An input reports a change with every part typed, so `onChange` runs for a typed
	 * date and for any time only on Enter or when the focus leaves the field; a day picked from the calendar counts at once.
	 * Escape drops the entry.
	 */
	whenDone?: boolean;
}) {
	const initial = specInputs(props.value, props.zone);
	// An entry that waits belongs to the date it was typed over: another date gets inputs of its own. Without waiting,
	// what is typed comes back here as the stored date: the inputs stay, so the focus does and typing goes on.
	const key = props.whenDone === true ? `${initial.date}|${initial.time}` : "";
	return <DateSpecInputs key={key} {...props} initialDate={initial.date} initialTime={initial.time} />;
}

function DateSpecInputs(props: {
	label: string;
	zone: string;
	initialDate: string;
	initialTime: string;
	onChange: (spec: DateSpec | null) => void;
	whenDone?: boolean;
}) {
	const [date, setDate] = useState(props.initialDate);
	const [time, setTime] = useState(props.initialTime);
	const stored = `${props.initialDate}|${props.initialTime}`;
	const shown = useRef(stored);
	if (shown.current !== stored) {
		shown.current = stored;
		setDate(props.initialDate);
		setTime(props.initialTime);
	}
	const isTyping = useRef(false);
	/** With `whenDone`: the values entered and not reported yet. */
	const waiting = useRef<{ date: string; time: string } | null>(null);
	const commit = (d: string, t: string) => {
		waiting.current = null;
		if (d === props.initialDate && t === props.initialTime) return;
		props.onChange(specFromInputs(d, t, props.zone));
	};
	const entered = (d: string, t: string, isDone: boolean) => {
		setDate(d);
		setTime(t);
		if (props.whenDone !== true || isDone) commit(d, t);
		else waiting.current = { date: d, time: t };
	};
	const finish = () => {
		if (waiting.current !== null) commit(waiting.current.date, waiting.current.time);
	};
	return (
		<div class="cp-date-inputs">
			<DateTimeInputs
				label={props.label}
				date={date}
				time={time}
				// A date being typed is empty for a moment: its time is kept for the finished one.
				onDate={(d) => entered(d, d === "" && props.whenDone !== true ? "" : time, !isTyping.current)}
				onTime={(t) => entered(date, t, false)}
				onKeyDown={(e) => {
					isTyping.current = true;
					if (e.key === "Enter") finish();
					if (e.key !== "Escape" || waiting.current === null) return;
					// It drops the entry only: the key must not reach what is around the field.
					e.preventDefault();
					e.stopPropagation();
					waiting.current = null;
					setDate(props.initialDate);
					setTime(props.initialTime);
				}}
				onPointerDown={() => (isTyping.current = false)}
				onBlur={(e) => {
					const el = e.currentTarget as HTMLElement;
					// The other input of the field, or another window: the entry goes on.
					if (el.parentElement?.contains(e.relatedTarget as Node | null) === true || el.ownerDocument.activeElement === el) return;
					finish();
				}}
			/>
		</div>
	);
}

/** The icon of a list (no list is Inbox): its Lucide name or a legacy emoji. */
export function CategoryIcon({ host, list }: { host: IconHost; list: { icon: string | null; isInbox: boolean } | undefined }) {
	const icon = listIcon(list);
	return icon.kind === "emoji" ? (
		<span class="cp-emoji" aria-hidden="true">
			{icon.text}
		</span>
	) : (
		<Icon host={host} icon={icon.name} fallback={ICON.list} />
	);
}

/** The hue class of a tag or list color (styles.css `.cp-hue-*`); null is the neutral hue. */
export function hueClass(color: TagColor | null | undefined): string {
	return `cp-hue-${color ?? "none"}`;
}
