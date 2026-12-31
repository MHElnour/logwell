import { describeEnd, describeRule } from "../domain/recurrence";
import { shownRepeat } from "../domain/repeat";
import { isRepeatingTask } from "../domain/repeatMoves";
import type { LocalDate, Task } from "../domain/types";
import { Icon } from "./common";
import type { UiHost } from "./host";
import { ICON } from "./icons";
import { ruleText } from "./repeat";

/**
 * The repeat mark of a row or a card: the repeat icon and the rule in short ("every Fri"); a narrow one shows the icon
 * alone (styles.css). Its label says the whole rule ("Repeats every Fri · ends after 10 times"), which a hover shows,
 * and names the zone of a time from another zone than that of the app. Only a repeating task has one. `today` and `zone` are the row's or card's own (its `ctx`, which its memo compares).
 */
export function RepeatChip({ host, task, today, zone }: { host: UiHost; task: Task; today: LocalDate; zone: string }) {
	const repeat = isRepeatingTask(task) ? shownRepeat(task) : null;
	if (repeat === null) return null;
	const full = ruleText(repeat, repeat.anchor, zone, today);
	const end = describeEnd(repeat, today);
	return (
		<span class="cp-meta-repeat" role="img" aria-label={end === null ? `Repeats ${full}` : `Repeats ${full} · ${end}`}>
			<Icon host={host} icon={ICON.repeat} />
			<span class="cp-meta-word">{describeRule(repeat)}</span>
		</span>
	);
}
