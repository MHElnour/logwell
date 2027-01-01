import { useMemo, useRef } from "preact/hooks";
import { MAX_PINS, pinnedTasks } from "../app/pins";
import type { ViewGroup } from "../app/views";
import { flatEntries } from "../domain/queries";
import type { ID } from "../domain/types";
import { CompanionButton } from "./companion/CompanionButton";
import { CompanionLayer } from "./companion/CompanionLayer";
import { NO_DATABASE_TEXT } from "./DashboardBlock";
import { useAppState, useQueryContext } from "./hooks";
import type { UiHost } from "./host";
import { useRowFocus } from "./rowFocus";
import { NO_COMPLETED, TaskList } from "./TaskList";
import { useShownWithHeld } from "./useLingering";

// The panel of pinned tasks: the app's own rows, with their menu, without selection or drag. The Obsidian view
// (src/obsidian/PinnedTasksView.ts) draws it, again after each change of the session or the settings.

export const NO_PINS_TEXT = `Pin up to ${MAX_PINS} tasks from a task's menu.`;

/** The scrolling box of the panel. */
const SCROLLER = ".cp-pins";

interface PinnedProps {
	/** Opens a task in the app. One function for the life of the panel, so memoized rows stay equal. */
	onOpenTask: (id: ID) => void | Promise<void>;
}

/** `host` is null while no database is open. */
export function PinnedPanel({ host, onOpenTask }: PinnedProps & { host: UiHost | null }) {
	if (host === null) {
		return (
			<div class="cp-pins">
				<p class="cp-pins-empty">{NO_DATABASE_TEXT}</p>
			</div>
		);
	}
	return <PinnedList host={host} onOpenTask={onOpenTask} />;
}

function PinnedList({ host, onOpenTask }: PinnedProps & { host: UiHost }) {
	const state = useAppState(host);
	const ctx = useQueryContext(host);
	const pins = host.settings().pinnedTasks;
	const tasks = useMemo(() => pinnedTasks(pins, state.tasks), [pins, state.tasks]);
	const open = useMemo(() => flatEntries(tasks, state.tasks), [tasks, state.tasks]);
	const rootRef = useRef<HTMLDivElement>(null);
	// The timers that hold a completed row run on the window the panel is in, which may be a pop-out.
	const entries = useShownWithHeld(open, state.tasks, rootRef.current?.ownerDocument.defaultView ?? undefined);
	const groups = useMemo<ViewGroup[]>(() => [{ key: "pins", date: null, entries }], [entries]);
	useRowFocus({ root: () => rootRef.current, controls: [] });
	return (
		<div class="cp-pins" ref={rootRef}>
			<div class="cp-pins-head">
				<span class="cp-pins-title">Pinned</span>
				<span class="cp-group-count">
					{open.length} of {MAX_PINS}
				</span>
				<CompanionButton host={host} />
			</div>
			{entries.length === 0 ? (
				<p class="cp-pins-empty">{NO_PINS_TEXT}</p>
			) : (
				<TaskList
					host={host}
					state={state}
					groups={groups}
					ctx={ctx}
					selectedId={null}
					showCategory
					emptyText={NO_PINS_TEXT}
					label="Pinned tasks"
					onSelect={onOpenTask}
					scroller={SCROLLER}
					completed={NO_COMPLETED}
				/>
			)}
			<CompanionLayer host={host} tasks={tasks} />
		</div>
	);
}
