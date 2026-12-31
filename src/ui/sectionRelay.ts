import type { TaskView } from "../app/views";
import type { ID } from "../domain/types";
import type { AppRootHandle } from "./AppRoot";
import type { SectionId } from "./host";

type Section = SectionId | "today";

/** A request made while no app root is attached. */
interface Waiting {
	/** The section a first render starts on. */
	page: Section;
	/** The section that was asked for by name; a habit asked for after it keeps it. */
	section?: Section;
	/** The task view or habit that was asked for. */
	open?: (handle: AppRootHandle) => void;
}

/**
 * Carries a "show this section" request to the app root (the `open-calendar` and `open-search`
 * commands). `AppRoot` registers its handle in an effect, after the first paint, so a request made
 * while the view is still mounting has nobody to talk to yet: it is kept here and delivered the
 * moment the handle attaches. A later request replaces it. No timer, no retry. `pending` also seeds
 * the first render, so the section is right on the first paint when the request came before the mount.
 */
export class SectionRelay {
	private handle: AppRootHandle | null = null;
	private waiting: Waiting | null = null;

	/** The section a first render should start on, if a request is waiting. */
	get pending(): Section | null {
		return this.waiting?.page ?? null;
	}

	show(section: Section): void {
		if (this.handle === null) this.waiting = { page: section, section };
		else this.handle.showSection(section);
	}

	/** Shows a Tasks view with a task selected (a dashboard block's row or button); queued like a section until the handle attaches. */
	showTasks(view: TaskView, selectedId: ID | null): void {
		const open = (handle: AppRootHandle) => handle.showTasks(view, selectedId);
		if (this.handle === null) this.waiting = { page: "tasks", open };
		else open(this.handle);
	}

	/** Selects a habit on the Habits page (a reminder's Check in); queued like a section until the handle attaches. */
	showHabit(id: string, focusControl = false): void {
		const open = (handle: AppRootHandle) => handle.showHabit(id, focusControl);
		if (this.handle === null) this.waiting = { page: "habits", section: this.waiting?.section, open };
		else open(this.handle);
	}

	/** The task selected in the section on screen; null when nothing is selected or no app root is attached. */
	selectedTaskId(): string | null {
		return this.handle?.selectedTaskId() ?? null;
	}

	/** The app root's handle arrived (it re-registers on every render). */
	attach(handle: AppRootHandle): void {
		this.handle = handle;
		const waiting = this.waiting;
		this.waiting = null;
		// The section first, so it never hides the selected habit.
		if (waiting?.section !== undefined) handle.showSection(waiting.section);
		waiting?.open?.(handle);
	}

	/** The app root went away: later requests wait for the next one. */
	detach(): void {
		this.handle = null;
	}
}
