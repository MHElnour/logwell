import { useLayoutEffect, useRef } from "preact/hooks";
import { nowInstant } from "../../domain/ports";
import { isOpen } from "../../domain/tasks";
import { dateSpecWallDate } from "../../domain/time";
import type { Instant, LocalDate, Task } from "../../domain/types";
import { useStableCallback } from "../hooks";
import type { UiHost } from "../host";
import { dueTask, visitTask } from "./rules";
import { Visit } from "./visit";

/** Sent up to the panel by the companion's button once a pick is saved. */
export const PICK_EVENT = "cp-companion-pick";

/** How often a panel asks whether a visit is due. */
const CHECK_MS = 60_000;

/** When the last visit came, in milliseconds, one time for all panels of an app. Not stored. */
const lastVisits = new WeakMap<object, number>();

/** The date of the rule a repeating task is on; null for one that does not repeat. */
const ruleDay = (task: Task | undefined) => (task?.repeat ? dateSpecWallDate(task.repeat.start) : null);

/** The layer over the panel's list where the companion visits. `tasks` are the open pinned tasks. */
export function CompanionLayer({ host, tasks }: { host: UiHost; tasks: Task[] }) {
	const ref = useRef<HTMLDivElement>(null);
	const visit = useRef<Visit | null>(null);
	const choice = host.settings().companion;
	// The repeat date of the visited task as last drawn, and when the visit began.
	const seen = useRef<{ day: LocalDate | null; since: Instant }>({ day: null, since: "" });

	const start = useStableCallback((task: Task | undefined) => {
		const who = host.settings().companion;
		if (who === "none" || task === undefined) return;
		visit.current?.end();
		lastVisits.set(host.app, host.app.clock.now().getTime());
		seen.current = { day: ruleDay(task), since: nowInstant(host.app.clock) };
		visit.current = new Visit(ref.current!, who, task.id, task.priority === 1);
	});
	const picked = useStableCallback(() => start(visitTask(tasks)));
	const check = useStableCallback(() => {
		const layer = ref.current!;
		const panel = layer.parentElement!.getBoundingClientRect();
		// A panel in a collapsed or background tab has no size.
		if (layer.ownerDocument.hidden || panel.width === 0 || panel.height === 0) return;
		start(dueTask(tasks, host.settings().pinnedTasks, host.app.clock.now().getTime(), lastVisits.get(host.app)));
	});

	useLayoutEffect(() => {
		const panel = ref.current!.parentElement!;
		const win = panel.ownerDocument.defaultView!;
		panel.addEventListener(PICK_EVENT, picked);
		const resized = new win.ResizeObserver(() => visit.current?.settle());
		resized.observe(panel);
		return () => {
			panel.removeEventListener(PICK_EVENT, picked);
			resized.disconnect();
			visit.current?.end();
		};
	}, []);

	useLayoutEffect(() => {
		if (choice === "none") return;
		const win = ref.current!.ownerDocument.defaultView!;
		const timer = win.setInterval(check, CHECK_MS);
		return () => win.clearInterval(timer);
	}, [choice]);

	// After each draw: its task may be completed or gone, or its row may have moved.
	useLayoutEffect(() => {
		const now = visit.current;
		if (now === null) return;
		const task = host.app.store.state.tasks.get(now.task);
		const { day, since } = seen.current;
		seen.current.day = ruleDay(task);
		// A repeating task that is done goes on to its next date and leaves a completed copy of the one it was on.
		const wentOn = day !== null && day !== seen.current.day && [...host.app.store.state.tasks.values()].some((t) => t.repeatOf?.taskId === now.task && t.repeatOf.date === day && t.completedAt! >= since);
		if (now.who !== choice) now.leave();
		else if (task !== undefined && (wentOn || !isOpen(task))) void now.happy();
		else if (!tasks.some((shown) => shown.id === now.task)) now.leave();
		else now.settle();
	});

	return <div class="cp-companion-layer" aria-hidden="true" ref={ref} />;
}
