import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import type { Category } from "../domain/types";
import { CategoryIcon, Icon, type IconHost } from "./common";
import { ICON, categoryText } from "./icons";
import { focusWhenDrawn } from "./popoverKeys";
import { onOptionsKeyDown } from "./virtualKeys";

export interface Option<T extends string> {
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

/** The lists as options, each with its icon. */
export const listOptions = (host: IconHost, lists: readonly Category[]) =>
	lists.map((c) => ({ id: c.id, label: categoryText(c), title: categoryText(c), icon: <CategoryIcon host={host} list={c} /> }));

/**
 * A short list to pick from: the repeat presets, a task's tags in the details, its list and matrix quadrant there and
 * in Quick Add's more menu, and the card of a `ChoiceField`. Arrow keys, Home and End move focus; Enter or a click picks.
 */
export function OptionList<T extends string>(props: {
	options: readonly Option<T>[];
	/** The selected one; null for a list that only adds; several for a list whose picks tick and untick. */
	value: T | readonly T[] | null;
	/** Names the listbox (an element id). */
	labelledBy: string;
	onPick: (id: T) => void;
	/** Focus an option when the list appears: the selected one (true) or a given one. */
	autoFocus?: boolean | T;
	/** Draws the check before the selected option; without it there is none. */
	host?: IconHost;
}) {
	const { options, value, host } = props;
	const several = typeof value === "object" ? value : null;
	const isOn = (id: T) => (several === null ? id === value : several.includes(id));
	// The one Tab stop. A single value: the option it names (none if it matches no option), or the first when there is no
	// value. Several: the first selected option, or the first when none is.
	const stop = several === null ? (value ?? options[0]?.id) : (options.find((o) => several.includes(o.id)) ?? options[0])?.id;
	const listRef = useRef<HTMLDivElement>(null);
	const items = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
	useLayoutEffect(() => {
		const want = props.autoFocus;
		if (want === undefined || want === false) return;
		const focused = want !== true ? want : several === null ? value : stop;
		focusWhenDrawn(items()[options.findIndex((o) => o.id === focused)]);
	}, []);
	return (
		<div
			ref={listRef}
			class="cp-opts"
			role="listbox"
			aria-labelledby={props.labelledBy}
			aria-multiselectable={several === null ? undefined : true}
			onKeyDown={(e) => onOptionsKeyDown(e, e.currentTarget)}
		>
			{options.map(({ id, label, hint, icon, tail, title }) => {
				const on = isOn(id);
				return (
					<button
						key={id}
						type="button"
						role="option"
						class={`cp-opt${on ? " is-on" : ""}`}
						data-option={id}
						aria-selected={on}
						tabIndex={id === stop ? 0 : -1}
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
