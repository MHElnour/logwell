import type { ComponentChildren } from "preact";

/** A switch between a few choices of which one is always on: List or Board, Week or Month, the unit and the end of a repeat. */
export function Segmented<T extends string>(props: {
	options: readonly { id: T; label: string; icon?: ComponentChildren }[];
	value: T;
	/** Names the group (an element id). */
	labelledBy: string;
	cls?: string;
	onPick: (id: T) => void;
}) {
	return (
		<div class={`cp-segmented ${props.cls ?? ""}`} role="group" aria-labelledby={props.labelledBy}>
			{props.options.map(({ id, label, icon }) => (
				<button key={id} type="button" data-option={id} aria-pressed={id === props.value} onClick={() => props.onPick(id)}>
					{icon}
					<span>{label}</span>
				</button>
			))}
		</div>
	);
}
