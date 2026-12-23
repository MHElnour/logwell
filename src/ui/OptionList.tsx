import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { Icon, type IconHost } from "./common";
import { ICON } from "./icons";

export interface Option<T extends string> {
	id: T;
	label: string;
	/** A small text at the right. */
	hint?: string | null;
	icon?: ComponentChildren;
}

/**
 * A short list to pick one of: the repeat presets, and a task's list and matrix quadrant in the details. Arrow keys, Home
 * and End move focus; Enter or a click picks.
 */
export function OptionList<T extends string>(props: {
	options: readonly Option<T>[];
	value: T;
	/** Names the listbox (an element id). */
	labelledBy: string;
	onPick: (id: T) => void;
	/** Focus an option when the list appears: the selected one (true) or a given one. */
	autoFocus?: boolean | T;
	/** Draws a check before the selected option, with this host's icons. */
	checks?: IconHost;
}) {
	const { options, value, checks } = props;
	const listRef = useRef<HTMLDivElement>(null);
	const items = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
	useEffect(() => {
		const want = props.autoFocus;
		if (want === undefined || want === false) return;
		items()[options.findIndex((o) => o.id === (want === true ? value : want))]?.focus();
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
			{options.map(({ id, label, hint, icon }) => {
				const on = id === value;
				return (
					<button
						key={id}
						type="button"
						role="option"
						class={`cp-opt${on ? " is-on" : ""}`}
						data-option={id}
						aria-selected={on}
						tabIndex={on ? 0 : -1}
						onClick={() => props.onPick(id)}
					>
						{checks !== undefined && <span class="cp-opt-check">{on && <Icon host={checks} icon={ICON.check} />}</span>}
						{icon}
						<span class="cp-opt-label" title={checks === undefined ? undefined : label}>
							{label}
						</span>
						{hint != null && <small class="cp-opt-hint">{hint}</small>}
					</button>
				);
			})}
		</div>
	);
}
