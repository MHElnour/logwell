import type { Habit, LocalDate } from "../../domain/types";
import type { UiHost } from "../host";
import { HabitRowFrame } from "./HabitRow";
import { restoreHabit } from "./actions";
import { detailLine } from "./format";

// The archived habits: their history stays viewable. A row selects the habit for the detail; Restore
// puts it back. There is no check-in control here.

export function ArchivedList(props: { host: UiHost; habits: Habit[]; today: LocalDate; selectedId: string | null; onSelect: (id: string) => void }) {
	const { host, today } = props;
	return (
		<div class="cp-habit-list cp-habit-archived">
			{props.habits.map((h) => (
				<HabitRowFrame
					key={h.id}
					host={host}
					habit={h}
					cls={` is-archived${h.id === props.selectedId ? " is-selected" : ""}`}
					selected={h.id === props.selectedId}
					onSelect={props.onSelect}
					meta={<span class="cp-habit-progress">{detailLine(h, today)}</span>}
					control={
						<button
							type="button"
							class="cp-bordered-button"
							aria-label={`Restore ${h.name}`}
							onClick={(e) => {
								e.stopPropagation();
								restoreHabit(host, h);
							}}
						>
							Restore
						</button>
					}
				/>
			))}
		</div>
	);
}
