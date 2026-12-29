import { isOpen } from "../domain/tasks";
import type { ID, Task } from "../domain/types";
import { hueClass } from "./common";
import type { UiHost } from "./host";
import { categoryText } from "./icons";
import { type PickerRowLook, SearchPicker } from "./SearchPicker";

/** Finds an open task by its title, in the popover of the line it is drawn in. A task that is not open any more when it is picked is not picked. */
export function TaskPicker(props: {
	host: UiHost;
	title: string;
	/** Which of the open tasks to offer; without it, all of them, subtasks too. */
	offers?: (task: Task) => boolean;
	chosen: ID | null;
	/** The name of the choice of no task; without it there is none. */
	none?: string;
	/** See `LinePopover`. */
	fromMenu?: string;
	/** Gets null for the choice of no task. */
	onPick: (id: ID | null) => void;
	onClose: () => void;
}) {
	const { host, offers } = props;
	const { store } = host.app;
	const read = () =>
		[...store.state.tasks.values()].filter((task) => isOpen(task) && (offers === undefined || offers(task))).sort((a, b) => a.title.localeCompare(b.title));
	const lookOf = (task: Task): PickerRowLook => {
		const { tasks, categories } = store.state;
		const list = categories.get(task.categoryId);
		return {
			mark: <span class={`cp-list-dot ${hueClass(list?.color)}`} aria-hidden="true" />,
			parent: task.parentId === null ? undefined : tasks.get(task.parentId)?.title,
			hint: list === undefined ? undefined : categoryText(list),
		};
	};
	const pick = (task: Task | null) => {
		const now = task === null ? null : store.state.tasks.get(task.id);
		if (now === null) props.onPick(null);
		else if (now !== undefined && isOpen(now)) props.onPick(now.id);
	};
	return (
		<SearchPicker
			host={host}
			title={props.title}
			read={read}
			idOf={(task) => task.id}
			textOf={(task) => task.title}
			lookOf={lookOf}
			chosen={props.chosen}
			none={props.none}
			fromMenu={props.fromMenu}
			onPick={pick}
			onClose={props.onClose}
		/>
	);
}
