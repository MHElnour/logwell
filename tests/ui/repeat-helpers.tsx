import type { ButtonSpec } from "../../src/ui/host";
import type { Task } from "../../src/domain/types";
import { type AppMount, click, mountApp, type Notice, q, recordNotices, type U1Host, sidebarItem, tasksEl } from "./app-helpers";

// Shared by the repeating-task UI tests: a mounted app whose host records the Undo notices (message and store label) and
// answers the confirmations it is asked (host.choose), plus the way to a task row and the details pane.
// The clock is 2026-10-01T10:00Z: Thursday 2026-10-01, 12:00 in Europe/Berlin. 2026-10-09 is a Friday.

export interface Choice {
	title: string;
	message: string;
	buttons: string[];
	/** The explaining line of each button, when they have one; "(off)" after that of one that cannot be picked. */
	lines?: string[];
}

export interface M7Mount extends AppMount {
	notices: Notice[];
	/** The confirmations asked, and the answer the next one gets (null cancels; a function runs while it is open). */
	asked: Choice[];
	answer: { value: unknown };
}

/** Records what the host is asked (`choose`) and gives `answer.value`, or what it resolves to when it is a function. */
export function recordChoices(host: U1Host): Pick<M7Mount, "asked" | "answer"> {
	const asked: Choice[] = [];
	const answer = { value: null as unknown };
	Object.assign(host, {
		choose: async (title: string, message: string, buttons: ButtonSpec<unknown>[]) => {
			const lines = buttons.flatMap((b) => (b.description === undefined ? [] : [`${b.description}${b.disabled === true ? " (off)" : ""}`]));
			asked.push({ title, message, buttons: buttons.map((b) => b.label), ...(lines.length === 0 ? {} : { lines }) });
			return typeof answer.value === "function" ? (answer.value as () => unknown)() : answer.value;
		},
	});
	return { asked, answer };
}

export async function mountM7(): Promise<M7Mount> {
	const m = await mountApp();
	return Object.assign(m, { notices: recordNotices(m.host), ...recordChoices(m.host) });
}

/** Opens the Inbox of the Tasks section (the harness's tasks are all in it). */
export async function showInbox(m: AppMount): Promise<HTMLElement> {
	await click(sidebarItem(m.root, "Inbox"));
	return tasksEl(m);
}

export const rowFor = (root: ParentNode, title: string): HTMLElement => {
	const row = [...root.querySelectorAll<HTMLElement>(".cp-task-row")].find((r) => r.querySelector(".cp-task-title")?.textContent?.startsWith(title));
	if (row === undefined) throw new Error(`no row "${title}"`);
	return row;
};

export const rowsFor = (root: ParentNode, title: string): HTMLElement[] =>
	[...root.querySelectorAll<HTMLElement>(".cp-task-row")].filter((r) => r.querySelector(".cp-task-title")?.textContent?.startsWith(title));

/** The pane of the selected task, with its fields open (the date chip toggles them). */
export async function openDetails(m: AppMount, title: string, fields = true): Promise<HTMLElement> {
	const section = await showInbox(m);
	await click(rowFor(section, title));
	const pane = q(section, ".cp-details");
	if (fields && pane.querySelector(".cp-details-fields") === null) await click(q(pane, ".cp-due-chip"));
	return pane;
}

export const taskById = (m: AppMount, id: string): Task => m.h.app.store.state.tasks.get(id)!;

/** The Friday in the week after the harness clock's Thursday. */
export const FRIDAY = "2026-10-09";
/** Wednesday 2026-10-07, 10:00 in Europe/Berlin: the clock of the Quick Add repeat-end tests (#12). */
export const WEDNESDAY_CLOCK = "2026-10-07T08:00:00.000Z";
export const weeklyFriday = {
	rule: { freq: "weekly", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null },
} as const;
