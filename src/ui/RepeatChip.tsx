import { describeEnd, describeRule, ownToday, ruleAt } from "../domain/recurrence";
import { isActiveSeries } from "../domain/tasks";
import type { LocalDate, Task } from "../domain/types";
import { Icon } from "./common";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { withTime } from "./repeat";

/**
 * The repeat mark of a row or a card: the repeat icon alone. Its label says the rule ("Repeats every Fri · ends after
 * 10 times"), which a hover shows, and names the zone of a time from another zone than that of the app. Only an open
 * series has one: a stopped series is a completed task like any other, and a task that does not repeat looks exactly
 * as before. `today` and `zone` are the row's or card's own (its `ctx`, which its memo compares).
 */
export function RepeatChip({ host, task, today, zone }: { host: UiHost; task: Task; today: LocalDate; zone: string }) {
	if (!isActiveSeries(task)) return null;
	const rec = task.recurrence;
	// The rule in force today, not a later version that has not started.
	const own = ownToday(rec, today, zone);
	const full = withTime(describeRule(rec, own), ruleAt(rec, own), zone, today);
	const end = describeEnd(rec, today);
	return (
		<span class="cp-meta-repeat" role="img" aria-label={end === null ? `Repeats ${full}` : `Repeats ${full} · ${end}`}>
			<Icon host={host} icon={ICON.repeat} />
		</span>
	);
}
