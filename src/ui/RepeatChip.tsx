import { describeEnd } from "../domain/recurrence";
import { shownRepeat } from "../domain/repeat";
import { goesOn } from "../domain/tasks";
import type { LocalDate, Task } from "../domain/types";
import { Icon } from "./common";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { ruleText } from "./repeat";

/**
 * The repeat mark of a row or a card: the repeat icon alone. Its label says the rule ("Repeats every Fri · ends after
 * 10 times"), which a hover shows, and names the zone of a time from another zone than that of the app. Only an open
 * repeating task has one: a stopped series is a completed task like any other, and a task that does not repeat looks exactly
 * as before. `today` and `zone` are the row's or card's own (its `ctx`, which its memo compares).
 */
export function RepeatChip({ host, task, today, zone }: { host: UiHost; task: Task; today: LocalDate; zone: string }) {
	const repeat = goesOn(task) ? shownRepeat(task, { today, zone }) : null;
	if (repeat === null) return null;
	const full = ruleText(repeat, repeat.anchor, zone, today);
	const end = describeEnd(repeat, today);
	return (
		<span class="cp-meta-repeat" role="img" aria-label={end === null ? `Repeats ${full}` : `Repeats ${full} · ${end}`}>
			<Icon host={host} icon={ICON.repeat} />
		</span>
	);
}
