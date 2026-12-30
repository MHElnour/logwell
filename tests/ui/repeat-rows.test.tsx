// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
	COMPLETE_OCCURRENCE_LABEL,
	SKIP_OCCURRENCE_LABEL,
	STOP_REPEATING_LABEL,
} from "../../src/app/RecurrenceService";
import { LINGER_MS } from "../../src/ui/useLingering";
import { click, contextMenu, fakeTimers, lastNotice, menuItem, openProp, propRow, propValue, q, settle, sidebarItem, typeInto } from "./app-helpers";
import { openBoard } from "./board-helpers";
import { type M7Mount, FRIDAY, mountM7, openDetails, rowFor, rowsFor, showInbox, taskById, weeklyFriday } from "./repeat-helpers";
import { menuTitles as titles } from "./view-menu-helpers";

// Repeating tasks in rows, cards and menus. The clock is Thursday
// 2026-10-01 12:00 in Europe/Berlin; 2026-10-09 is the Friday.

const create = async (m: M7Mount, title: string, extra: Record<string, unknown> = {}) =>
	(await m.h.app.tasks.create({ title, scheduled: { kind: "date", date: FRIDAY }, repeat: weeklyFriday, ...extra } as never)).task;
const dateOf = (row: HTMLElement) => row.querySelector(".cp-meta-date")?.textContent;
const checkbox = (row: HTMLElement) => q<HTMLInputElement>(row, ".cp-task-checkbox");
const completedToggle = (root: HTMLElement) => q<HTMLButtonElement>(root, ".cp-completed-toggle");

describe("the row", () => {
	it("shows the task's date on the first line and the repeat icon before the subtask count on the second", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		await m.h.app.tasks.create({ title: "Inbox zero", parentId: t.id });
		await m.h.app.tasks.create({ title: "Plan next week", parentId: t.id });
		await m.h.app.tasks.create({ title: "Plain" });
		const section = await showInbox(m);
		const row = rowFor(section, "Weekly review");
		expect(q(row, ".cp-meta-subtasks").textContent).toBe("0/2 subtasks");
		expect(dateOf(row)).toBe("Fri, Oct 9");
		expect(q(row, ".cp-task-top .cp-meta-date")).toBe(row.querySelector(".cp-meta-date"));
		// The icon comes before the subtask count; the date is not on the second line.
		const meta = [...q(row, ".cp-task-meta").children].map((c) => c.className.split(" ")[0]);
		expect(meta).toEqual(["cp-meta-repeat", "cp-meta-subtasks"]);
		// A task that does not repeat has no icon.
		expect(rowFor(section, "Plain").querySelector(".cp-meta-repeat")).toBeNull();
	});

	it("the repeat mark is the icon alone and its label says the rule (row and card)", async () => {
		const m = await mountM7();
		await create(m, "Gym", { repeat: { rule: weeklyFriday.rule, end: { kind: "count", count: 4 } } });
		await create(m, "Weekly review");
		const section = await showInbox(m);
		for (const [title, label] of [["Gym", "Repeats every Fri · ends after 4 times"], ["Weekly review", "Repeats every Fri"]] as const) {
			const mark = q(rowFor(section, title), ".cp-meta-repeat");
			expect(mark.querySelector('[data-icon="rotate-cw"]')).not.toBeNull();
			expect(mark.textContent).toBe("");
			expect(mark.getAttribute("role")).toBe("img");
			expect(mark.getAttribute("aria-label")).toBe(label);
			expect(mark.hasAttribute("title")).toBe(false);
			expect(mark.querySelector(".cp-meta-repeat-text")).toBeNull();
		}
		await openBoard(m, "Inbox");
		const card = [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-item")].find((i) => i.textContent?.includes("Gym"))!;
		expect(q(card, ".cp-meta-repeat").getAttribute("aria-label")).toBe("Repeats every Fri · ends after 4 times");
	});

	it("a board card shows the task's date", async () => {
		const m = await mountM7();
		await create(m, "Weekly review");
		await openBoard(m, "Inbox");
		const item = [...m.root.querySelectorAll<HTMLElement>(".cp-tasks .cp-board-item")].find((i) => i.textContent?.includes("Weekly review"))!;
		expect(q(item, ".cp-meta-date").textContent).toBe("Fri, Oct 9");
	});
});

describe("the row menu", () => {
	it("offers Skip this occurrence, Edit repeat… and Stop repeating after Complete, only for an open repeating task", async () => {
		const m = await mountM7();
		await create(m, "Weekly review");
		await m.h.app.tasks.create({ title: "Plain" });
		const section = await showInbox(m);
		const menu = await contextMenu(m, rowFor(section, "Weekly review"));
		const names = titles(menu);
		const at = names.indexOf("Complete");
		expect(names.slice(at, at + 4)).toEqual(["Complete", "Skip this occurrence", "Edit repeat…", "Stop repeating"]);
		expect(menuItem(menu, "Skip this occurrence").icon).toBe("skip-forward");
		expect(menuItem(menu, "Edit repeat…").icon).toBe("rotate-cw");
		expect(menuItem(menu, "Stop repeating").icon).toBe("ban");
		const clear = menuItem(menu, "Clear schedule (change the repeat instead)");
		expect(clear.disabled).toBe(true);
		// Scheduling still works: it moves the date.
		expect(menuItem(menu, "Schedule for tomorrow").disabled).not.toBe(true);
		const plain = titles(await contextMenu(m, rowFor(section, "Plain")));
		for (const gone of ["Skip this occurrence", "Edit repeat…", "Stop repeating"]) expect(plain).not.toContain(gone);
		expect(plain).toContain("Clear schedule");
	});

	it("Skip this occurrence skips the date, moves the row on and shows an Undo notice with the store's label", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const section = await showInbox(m);
		menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Skip this occurrence").run();
		await settle();
		expect(lastNotice(m)).toEqual({ message: 'Skipped "Weekly review" for Fri, Oct 9.', label: SKIP_OCCURRENCE_LABEL });
		expect(m.h.app.store.undoLabel).toBe(SKIP_OCCURRENCE_LABEL);
		expect(dateOf(rowFor(section, "Weekly review"))).toBe("Fri, Oct 16");
		// The notice's own Undo, bound as the host binds it, reverts the skip.
		await expect(m.host.undoButtons.at(-1)!()).resolves.toBe(true);
		expect(m.h.app.store.undoLabel).not.toBe(SKIP_OCCURRENCE_LABEL);
		menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Skip this occurrence").run();
		await settle();
		expect([taskById(m, t.id).status, dateOf(rowFor(section, "Weekly review"))]).toEqual(["open", "Fri, Oct 16"]);
	});

	it("Edit repeat… opens the details pane on the task with its picker open", async () => {
		const m = await mountM7();
		await create(m, "Weekly review");
		const section = await showInbox(m);
		expect(section.querySelector(".cp-details")).toBeNull();
		menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Edit repeat…").run();
		await settle();
		const pane = q(section, ".cp-details");
		expect(q(propRow(pane, "repeat"), ".cp-repeat-pop")).not.toBeNull();
		expect(propValue(pane, "repeat")).toBe("Every Friday");
	});

	it("Stop repeating asks first; cancel changes nothing, confirm completes the task, which stays in Completed", async () => {
		fakeTimers();
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const section = await showInbox(m);
		const run = async () => menuItem(await contextMenu(m, rowFor(section, "Weekly review")), "Stop repeating").run();
		await run();
		await settle();
		expect(m.asked).toEqual([
			{ title: "Stop repeating", message: 'Stop repeating "Weekly review"? Its history stays in Completed.', buttons: ["Stop repeating"] },
		]);
		expect(taskById(m, t.id).status).toBe("open");
		expect(m.notices).toEqual([]);
		m.answer.value = true;
		await run();
		await settle();
		expect(taskById(m, t.id).repeat).toBeNull();
		expect(taskById(m, t.id).status).toBe("completed");
		expect(lastNotice(m)).toEqual({ message: 'Stopped repeating "Weekly review".', label: STOP_REPEATING_LABEL });
		expect(m.h.app.store.undoLabel).toBe(STOP_REPEATING_LABEL);
		// The stopped task is a completed one now, in Completed once its check animation ended: no chip.
		await vi.advanceTimersByTimeAsync(LINGER_MS);
		await settle();
		await click(completedToggle(section));
		expect(rowFor(section, "Weekly review").querySelector(".cp-meta-repeat")).toBeNull();
	});
});

describe("completing a date", () => {
	it("the checkbox completes the date, keeps the row with its next date and says so with Undo; nothing to confirm for the subtasks", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const sub = (await m.h.app.tasks.create({ title: "Inbox zero", parentId: t.id })).task;
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Weekly review")));
		expect(m.asked).toEqual([]);
		expect(lastNotice(m)).toEqual({ message: 'Completed "Weekly review" for Fri, Oct 9.', label: COMPLETE_OCCURRENCE_LABEL });
		expect(m.h.app.store.undoLabel).toBe(COMPLETE_OCCURRENCE_LABEL);
		const row = rowFor(section, "Weekly review");
		expect(dateOf(row)).toBe("Fri, Oct 16");
		expect(checkbox(row).checked).toBe(false);
		expect(taskById(m, t.id).status).toBe("open");
		expect(taskById(m, sub.id).status).toBe("open");
	});

	it("the last allowed date ends the series, and the notice says so", async () => {
		const m = await mountM7();
		const t = await create(m, "Once", { repeat: { rule: weeklyFriday.rule, end: { kind: "count", count: 1 } } });
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Once")));
		expect(lastNotice(m)?.message).toBe('Completed "Once" for Fri, Oct 9. The series has ended.');
		expect(taskById(m, t.id).status).toBe("completed");
	});

	it("a plain task completes as before: no notice", async () => {
		const m = await mountM7();
		await m.h.app.tasks.create({ title: "Plain" });
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Plain")));
		expect(m.notices).toEqual([]);
		expect(m.asked).toEqual([]);
	});
});

describe("completed days", () => {
	it("are ordinary completed rows of their own, without the repeat mark", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review");
		const section = await showInbox(m);
		await click(checkbox(rowFor(section, "Weekly review")));
		await click(checkbox(rowFor(section, "Weekly review")));
		await click(completedToggle(section));
		const rows = rowsFor(section, "Weekly review");
		// The open task, then the two completed days.
		expect(new Set(rows.map((r) => r.dataset.rowKey)).size).toBe(3);
		const done = rows.filter((r) => r.dataset.taskId !== t.id);
		expect(done.map((r) => dateOf(r)).sort()).toEqual(["Fri, Oct 16", "Fri, Oct 9"]);
		for (const r of done) {
			expect(q(r, ".cp-task-title").textContent).toBe("Weekly review");
			expect(r.classList.contains("is-completed")).toBe(true);
			expect(checkbox(r).checked).toBe(true);
			expect(r.querySelector(".cp-meta-repeat")).toBeNull();
		}
	});

	it("a weekly task done on three weeks keeps its three completed days when its rule is edited in the details", async () => {
		const m = await mountM7();
		const t = await create(m, "Weekly review", { scheduled: { kind: "date", date: "2026-10-01" } });
		// Done on its day three weeks running: Thursday Oct 1, 8 and 15.
		await m.h.app.recurrence.complete(t.id);
		m.h.clock.set("2026-10-08T10:00:00Z");
		await m.h.app.recurrence.complete(t.id);
		m.h.clock.set("2026-10-15T10:00:00Z");
		await m.h.app.recurrence.complete(t.id);
		await m.rerender();
		const days = () =>
			[...m.h.app.store.state.tasks.values()]
				.filter((x) => x.repeatOf?.taskId === t.id)
				.map((x) => `${x.status}:${x.completedAt?.slice(0, 10)}`)
				.sort();
		const done = ["completed:2026-10-01", "completed:2026-10-08", "completed:2026-10-15"];
		expect(days()).toEqual(done);

		const pane = await openDetails(m, "Weekly review");
		await openProp(pane, "repeat");
		await click(q(pane, '.cp-repeat-pop [data-option="weekday"]'));
		expect(days()).toEqual(done);
		const section = await showInbox(m);
		await click(completedToggle(section));
		expect(rowsFor(section, "Weekly review").filter((r) => r.classList.contains("is-completed"))).toHaveLength(3);
	});

	it("#304: Completed shows completed tasks and completed days in one plain list, while Search keeps its closed group", async () => {
		const m = await mountM7();
		m.h.clock.set("2026-10-01T10:00:00.000Z");
		const oldDone = (await m.h.app.tasks.create({ title: "Old done" })).task;
		await m.h.app.tasks.complete(oldDone.id);

		m.h.clock.set("2026-10-01T11:00:00.000Z");
		const rep = await create(m, "Weekly review");
		await m.h.app.recurrence.complete(rep.id);

		m.h.clock.set("2026-10-01T12:00:00.000Z");
		const newDone = (await m.h.app.tasks.create({ title: "New done" })).task;
		await m.h.app.tasks.complete(newDone.id);
		await m.h.app.tasks.create({ title: "Open done" });
		await settle();

		await click(sidebarItem(m.root, "Completed"));
		const completedTitles = [...m.root.querySelectorAll(".cp-tasks .cp-task-row .cp-task-title")].map((el) => el.textContent);
		expect(completedTitles).toEqual(["New done", "Weekly review", "Old done"]);
		expect(m.root.querySelector(".cp-tasks .cp-completed-group")).toBeNull();
		expect(m.root.querySelector(".cp-tasks .cp-completed-toggle")).toBeNull();
		expect(q(m.root, ".cp-tasks .cp-main-header .cp-count-pill").textContent).toBe("3");

		// Search with open and completed matches still puts completed rows in a closed group.
		await click(q(m.root, '.cp-mode-bar [aria-label="Search"]'));
		await typeInto(q<HTMLInputElement>(m.root, '.cp-search-box input[type="search"]'), "done");
		const openSearchTitles = [...m.root.querySelectorAll(".cp-search .cp-task-row")]
			.filter((r) => r.closest(".cp-completed-group") === null)
			.map((r) => q(r, ".cp-task-title").textContent);
		expect(openSearchTitles).toEqual(["Open done"]);
		const group = q(m.root, ".cp-search .cp-completed-group");
		const toggle = q<HTMLButtonElement>(group, ".cp-completed-toggle");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(q(group, ".cp-completed-count").textContent).toBe("2");
		await click(toggle);
		const closedTitles = [...group.querySelectorAll(".cp-task-row .cp-task-title")].map((el) => el.textContent);
		expect(closedTitles).toEqual(["New done", "Old done"]);
	});
});
