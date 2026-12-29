import type { ComponentChildren } from "preact";
import { useRef } from "preact/hooks";
import type { Priority, TagColor } from "../domain/types";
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

/**
 * Shown text for the eye and full text for a screen reader, when they differ. Identical texts render
 * once as plain text.
 */
export function DualText({ shown, full }: { shown: string; full: string }) {
	if (shown === full) return <>{full}</>;
	return (
		<>
			<span aria-hidden="true">{shown}</span>
			<span class="cp-sr-only">{full}</span>
		</>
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

/** Cmd/Ctrl+Z, also with Caps Lock on. */
export const isUndoKey = (e: KeyboardEvent): boolean => e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && !e.shiftKey;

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
			onKeyDown={(e) => {
				// Its keys are not those of the row around it. Escape and undo are for what is around the row.
				if (e.key !== "Escape" && !isUndoKey(e)) e.stopPropagation();
			}}
		/>
	);
}

/** The options of a select, with the `chosen` one selected when it is drawn. */
export function SelectOptions({ options, chosen }: { options: readonly { value: string; label: string }[]; chosen: string }) {
	return (
		<>
			{options.map((o) => (
				<option key={o.value} value={o.value} selected={o.value === chosen}>
					{o.label}
				</option>
			))}
		</>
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
