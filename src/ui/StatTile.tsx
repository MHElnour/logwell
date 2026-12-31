import type { ComponentChildren } from "preact";
import { useUniqueId } from "./hooks";

/** One number card of a side column: its name, the figure and a line under it. `cls` carries the page's look. */
export function StatTile(props: { cls?: string; label: string; value: ComponentChildren; note?: string }) {
	const labelId = useUniqueId("cp-stat");
	return (
		<div class={`cp-stat${props.cls === undefined ? "" : ` ${props.cls}`}`} role="group" aria-labelledby={labelId}>
			<div id={labelId} class="cp-stat-label">
				{props.label}
			</div>
			<div class="cp-stat-value">{props.value}</div>
			{props.note !== undefined && <div class="cp-stat-note">{props.note}</div>}
		</div>
	);
}
