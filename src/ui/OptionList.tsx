import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { Icon, type IconHost } from "./common";
import { ICON } from "./icons";
import { focusWhenDrawn } from "./popoverKeys";

interface Option<T extends string> {
	id: T;
	label: string;
	/** A small text at the right. */
	hint?: string | null;
	icon?: ComponentChildren;
	/** An icon at the end: what the option leads to. */
	tail?: ComponentChildren;
	/** The tooltip of a label that can be too long for its line. */
	title?: string;
}

/**
 * A short list to pick one of: the repeat presets, and a task's list, matrix quadrant and tags in the details. Arrow keys,
 * Home and End move focus; Enter or a click picks.
 */
export function OptionList<T extends string>(props: {
	options: readonly Option<T>[];
	/** The selected one; null for a list that only adds. */
	value: T | null;
	/** Names the listbox (an element id). */
	labelledBy: string;
	onPick: (id: T) => void;
	/** Focus an option when the list appears: the selected one (true) or a given one. */
	autoFocus?: boolean | T;
	/** Draws the check before the selected option; without it there is none. */
	host?: IconHost;
}) {
	const { options, value, host } = props;
	const listRef = useRef<HTMLDivElement>(null);
	const items = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
	useLayoutEffect(() => {
		const want = props.autoFocus;
		if (want === undefined || want === false) return;
		focusWhenDrawn(items()[options.findIndex((o) => o.id === (want === true ? value : want))]);
	}, []);
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.isComposing) return;
		const all = items();
		const at = all.indexOf(listRef.current?.ownerDocument.activeElement as HTMLElement);
		let next = -1;
		if (e.key === "ArrowDown") next = Math.min(all.length - 1, at + 1);
		else if (e.key === "ArrowUp") next = Math.max(0, at - 1);
		else if (e.key === "Home") next = 0;
		else if (e.key === "End") next = all.length - 1;
		if (next < 0) return;
		e.preventDefault();
		e.stopPropagation();
		all[next]?.focus();
	};
	return (
		<div ref={listRef} class="cp-opts" role="listbox" aria-labelledby={props.labelledBy} onKeyDown={onKeyDown}>
			{options.map(({ id, label, hint, icon, tail, title }, i) => {
				const on = id === value;
				return (
					<button
						key={id}
						type="button"
						role="option"
						class={`cp-opt${on ? " is-on" : ""}`}
						data-option={id}
						aria-selected={on}
						tabIndex={on || (value === null && i === 0) ? 0 : -1}
						onClick={() => props.onPick(id)}
					>
						{host !== undefined && <span class="cp-opt-check">{on && <Icon host={host} icon={ICON.check} />}</span>}
						{icon}
						<span class="cp-opt-label" title={title}>
							{label}
						</span>
						{hint != null && <small class="cp-opt-hint">{hint}</small>}
						{tail}
					</button>
				);
			})}
		</div>
	);
}
