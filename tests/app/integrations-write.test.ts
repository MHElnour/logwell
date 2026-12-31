import { describe, expect, it, vi } from "vitest";
import type { AccessKey } from "../../src/app/integrations/keys";
import { MAX_RESPONSE_BYTES, type ToolError } from "../../src/app/integrations/toolInput";
import { type ToolName, WRITE_TOOL_DEFINITIONS } from "../../src/app/integrations/toolSchemas";
import { MAX_PROBLEMS } from "../../src/app/integrations/writeTools";
import { SYNCED_LIST_OPEN_MAX } from "../../src/app/taskIndex";
import { type ID, INBOX_ID, type Task } from "../../src/domain/types";
import type { DbData } from "../../src/persistence/schema";
import { makeReadOnly } from "./harness";
import { type IntegrationsHarness, type SeededWorkspace, expectOk, expectToolError, integrationsHarness, seedReadWorkspace } from "./integrations-harness";

type Input = Record<string, unknown>;

async function workspace() {
	const h = await integrationsHarness();
	const ws = await seedReadWorkspace(h);
	const task = (id: ID): Task => h.app.store.state.tasks.get(id)!;
	const titled = (title: string): Task => [...h.app.store.state.tasks.values()].find((t) => t.title === title)!;
	return { h, ws, task, titled };
}

const collections = ({ meta: _meta, ...rest }: DbData) => rest;
const problemsOf = (error: ToolError) => (error.details as { problems: { item: string; code: string; message: string }[] }).problems;
const placesOf = (error: ToolError) => problemsOf(error).map((p) => p.item);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const DAILY = { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null } as const;

describe("tools that change something (#282)", () => {
	const works: { tool: ToolName; undo: string; input: (ws: SeededWorkspace) => Input; answer: Input; check: (w: Awaited<ReturnType<typeof workspace>>) => void }[] = [
		{
			tool: "logwell_create_tasks",
			undo: "Create tasks (by Claude)",
			input: (ws) => ({
				tasks: [
					{
						title: "Plan the trip",
						list: "Home",
						section: "Errands",
						tags: ["bills", "Health"],
						scheduled: "2027-01-08T15:30",
						deadline: "2027-01-10",
						duration_min: 30,
						priority: "high",
						urgent: true,
						subtasks: [{ title: "Book the hotel", scheduled: "2027-01-05", important: true }, { title: "Pack" }],
					},
					{ title: "Buy stamps" },
					{ title: "Water the plants", scheduled: "2027-01-04T09:00", repeat: { freq: "weekly", interval: 2, end: { kind: "count", count: 3 } } },
					{ title: "Print the forms", parent_id: ws.ids.parentTask },
				],
			}),
			answer: { changed: 4 },
			check: ({ ws, titled }) => {
				const trip = titled("Plan the trip");
				expect(trip).toMatchObject({
					categoryId: ws.homeId,
					sectionId: ws.homeErrandsId,
					tagKeys: ["bills", "health"],
					scheduled: { kind: "datetime", local: "2027-01-08T15:30", tz: "Europe/Berlin" },
					deadline: { kind: "date", date: "2027-01-10" },
					plannedDurationMin: 30,
					priority: 1,
					urgent: true,
					important: false,
				});
				expect(titled("Book the hotel")).toMatchObject({ parentId: trip.id, sectionId: ws.homeErrandsId, scheduled: { kind: "date", date: "2027-01-05" }, important: true });
				expect(titled("Pack").parentId).toBe(trip.id);
				expect(titled("Buy stamps")).toMatchObject({ categoryId: INBOX_ID, sectionId: null, scheduled: null, priority: 0 });
				expect(titled("Water the plants").repeat).toEqual({ rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=3", start: { kind: "datetime", local: "2027-01-04T09:00", tz: "Europe/Berlin" } });
				expect(titled("Print the forms")).toMatchObject({ parentId: ws.ids.parentTask, categoryId: ws.homeId });
			},
		},
		{
			tool: "logwell_update_tasks",
			undo: "Edit tasks (by Claude)",
			input: ({ ids }) => ({
				changes: [
					{ task_id: ids.callBank, title: "Call the bank again", list: "Work", section: "Calls", add_tags: ["Bills"], remove_tags: ["Calls"], priority: "low", duration_min: 15 },
					{ task_id: ids.todayHome, scheduled: null, duration_min: null, deadline: "2026-12-30" },
					{ task_id: ids.subtaskA, parent_id: null, section: null },
					{ task_id: ids.inboxTask, parent_id: ids.parentTask },
					{ task_id: ids.upcomingWork, priority: "medium" },
				],
			}),
			// The last one already has that priority.
			answer: { changed: 4 },
			check: ({ ws, task }) => {
				expect(task(ws.ids.callBank)).toMatchObject({ title: "Call the bank again", categoryId: ws.workId, sectionId: ws.workCallsId, tagKeys: ["bills"], priority: 3, plannedDurationMin: 15 });
				expect(task(ws.ids.todayHome)).toMatchObject({ scheduled: null, plannedDurationMin: null, deadline: { kind: "date", date: "2026-12-30" } });
				expect(task(ws.ids.subtaskA)).toMatchObject({ parentId: null, categoryId: ws.homeId, sectionId: null });
				expect(task(ws.ids.inboxTask)).toMatchObject({ parentId: ws.ids.parentTask, categoryId: ws.homeId });
			},
		},
		{
			tool: "logwell_set_tasks_done",
			undo: "Change task status (by Claude)",
			input: ({ ids }) => ({
				changes: [
					{ task_id: ids.callBank, state: "done" },
					{ task_id: ids.parentTask, state: "done", include_subtasks: true },
					{ task_id: ids.completedHome, state: "open" },
					{ task_id: ids.repeatingDaily, state: "done", occurrence_date: "2026-12-24" },
					{ task_id: ids.repeatingMonthly, state: "skipped", occurrence_date: "2026-12-28" },
					{ task_id: ids.inboxTask, state: "open" },
				],
			}),
			// The last one was open.
			answer: { changed: 5 },
			check: ({ ws, task }) => {
				const { ids } = ws;
				expect([ids.callBank, ids.parentTask, ids.subtaskA, ids.subtaskB, ids.completedHome].map((id) => task(id).status)).toEqual(["completed", "completed", "completed", "completed", "open"]);
				expect(task(ids.repeatingDaily).scheduled).toEqual({ kind: "date", date: "2026-12-25" });
				expect(task(ids.repeatingMonthly).scheduled).toEqual({ kind: "date", date: "2027-01-28" });
			},
		},
		{
			tool: "logwell_organize",
			undo: "Edit lists and tags (by Claude)",
			input: () => ({
				changes: [
					{ action: "create_list", name: "Garden" },
					{ action: "rename_list", list: "Home", name: "House" },
					{ action: "create_section", list: "Work", name: "Later" },
					{ action: "rename_section", list: "Work", section: "Calls", name: "Phone" },
					{ action: "create_tag", name: "Dentist", parent: "Health" },
					{ action: "edit_tag", tag: "Bills", name: "Invoices" },
					{ action: "edit_tag", tag: "Calls", parent: "Someday" },
					{ action: "edit_tag", tag: "Urgent", parent: null },
					{ action: "rename_list", list: "Private", name: "Private" },
				],
			}),
			// The last one keeps its name.
			answer: { changed: 8 },
			check: ({ h, ws, task }) => {
				const { state } = h.app.store;
				expect([...state.categories.values()].map((c) => c.name)).toEqual(["Inbox", "Work", "House", "Private", "Garden"]);
				expect(h.app.sections.inList(ws.workId).map((s) => s.name)).toEqual(["Planning", "Phone", "Later"]);
				expect([...state.tags.values()].map((t) => t.displayName).sort()).toEqual(["Health", "Health/Dentist", "Invoices", "Someday", "Someday/Calls", "Urgent", "Work"]);
				expect(task(ws.ids.repeatingMonthly).tagKeys).toEqual(["invoices"]);
				expect(task(ws.ids.callBank).tagKeys).toEqual(["someday/calls"]);
			},
		},
		{
			tool: "logwell_delete",
			undo: "Delete items (by Claude)",
			input: ({ ids }) => ({ tasks: [ids.parentTask, ids.callBank], sections: ["Planning"], lists: ["Private"], tags: ["Work", "Someday"] }),
			answer: { changed: 6, tasksToTrash: 2, subtasksToTrash: 2, tasksToInbox: 1 },
			check: ({ h, ws, task }) => {
				const { state } = h.app.store;
				expect([...state.trash.values()].map((e) => e.tasks.map((t) => t.id))).toEqual([[ws.ids.parentTask, ws.ids.subtaskA, ws.ids.subtaskB], [ws.ids.callBank]]);
				expect(state.categories.has(ws.privateId)).toBe(false);
				expect(task(ws.ids.privateTask).categoryId).toBe(INBOX_ID);
				expect(task(ws.ids.overdueWork)).toMatchObject({ sectionId: null, tagKeys: ["urgent"] });
				expect(task(ws.ids.upcomingWork).tagKeys).toEqual([]);
			},
		},
	];

	it.each(works)("$tool changes many items as one Undo step, and one Undo puts all of them back", async ({ tool, undo, input, answer, check }) => {
		const w = await workspace();
		const before = w.h.app.store.state;

		const data = expectOk(await w.h.change(tool, input(w.ws)));

		expect(data).toMatchObject({ ...answer, notes: [], truncated: false });
		check(w);
		expect(await w.h.app.store.undo()).toBe(undo);
		expect(collections(w.h.app.store.state)).toEqual(collections(before));
	});

	it("names the new tasks in the order asked, subtasks after their parent", async () => {
		const { h, titled } = await workspace();
		const data = expectOk(await h.change("logwell_create_tasks", { tasks: [{ title: "Trip", subtasks: [{ title: "Hotel" }, { title: "Train" }] }, { title: "Stamps" }] }));
		expect(data.created).toEqual(["Trip", "Hotel", "Train", "Stamps"].map((title) => ({ id: titled(title).id, title })));
	});

	it("cuts the names of new tasks at the size limit, says so, and saves every task", async () => {
		const h = await integrationsHarness();
		const data = expectOk(await h.change("logwell_create_tasks", { tasks: Array.from({ length: 200 }, (_, i) => ({ title: `Task ${i} ${"é".repeat(200)}`, scheduled: "2027-03-28T02:30" })) }));

		expect(data).toMatchObject({ changed: 200, truncated: true });
		expect(data.truncationHint).toContain("Everything was saved");
		expect(bytes(data)).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
		expect((data.created as unknown[]).length).toBeGreaterThan(20);
		expect(h.app.store.state.tasks.size).toBe(200);
	});

	describe("a request with a wrong item", () => {
		const wrong: { tool: ToolName; input: (ws: SeededWorkspace) => Input; places: string[] }[] = [
			{
				tool: "logwell_create_tasks",
				input: () => ({ tasks: [{ title: "Good" }, { title: "  " }, { title: "Trip", subtasks: [{ title: "Hotel" }, { title: "Train", tags: ["Nowhere"] }] }, { title: "Good too" }, { title: "Lost", list: "Nowhere" }] }),
				places: ["tasks[1]", "tasks[2].subtasks[1]", "tasks[4]"],
			},
			{
				tool: "logwell_update_tasks",
				input: ({ ids }) => ({ changes: [{ task_id: ids.callBank, title: "New" }, { task_id: "gone", title: "New" }, { task_id: ids.repeatingDaily, deadline: "2027-01-01" }, { task_id: ids.subtaskA, list: "Work" }] }),
				places: ["changes[1]", "changes[2]", "changes[3]"],
			},
			{
				tool: "logwell_set_tasks_done",
				input: ({ ids }) => ({ changes: [{ task_id: ids.parentTask, state: "done" }, { task_id: ids.callBank, state: "done" }, { task_id: ids.callBank, state: "skipped" }] }),
				places: ["changes[0]", "changes[2]"],
			},
			{
				tool: "logwell_organize",
				input: () => ({ changes: [{ action: "create_list", name: "Garden" }, { action: "create_list", name: "work" }, { action: "create_section", name: "Later" }, { action: "rename_section", section: "Calls", name: "Phone" }, { action: "create_tag", name: "Herbs", parent: "" }] }),
				places: ["changes[1]", "changes[2]", "changes[3]", "changes[4]"],
			},
			{
				tool: "logwell_delete",
				input: ({ ids }) => ({ tasks: [ids.callBank, "gone"], sections: ["none"], lists: ["Home", "Inbox"], tags: ["Bills", "Nowhere"] }),
				places: ["tasks[1]", "sections[0]", "tags[1]", "lists[1]"],
			},
		];

		it.each(wrong)("$tool changes nothing and names every wrong item", async ({ tool, input, places }) => {
			const { h, ws } = await workspace();
			const before = h.app.store.state;
			const newest = h.app.store.undoLabel;

			const error = expectToolError(await h.change(tool, input(ws)));

			expect(placesOf(error)).toEqual(places);
			expect(error.details!.total).toBe(places.length);
			expect(error.message).toMatch(/^Nothing was changed\./);
			expect(h.app.store.state).toBe(before);
			expect(h.app.store.undoLabel).toBe(newest);
		});

		it("says how many are wrong when it cannot name them all, inside the size limit", async () => {
			const h = await integrationsHarness();
			for (let i = 0; i < 50; i++) await h.app.categories.create(`List ${i} ${"x".repeat(100)}`);
			const error = expectToolError(await h.change("logwell_create_tasks", { tasks: Array.from({ length: 30 }, () => ({ title: "Lost", list: "Nowhere" })) }), "not_found");

			expect(error.details!.total).toBe(30);
			expect(placesOf(error).slice(0, 2)).toEqual(["tasks[0]", "tasks[1]"]);
			expect(problemsOf(error).length).toBeLessThanOrEqual(MAX_PROBLEMS);
			expect(bytes(error)).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
		});

		const DATE_FORMATS = "scheduled must be YYYY-MM-DD, or YYYY-MM-DDTHH:mm in 24-hour time.";
		it.each<{ what: string; task: unknown; says: string }>([
			{ what: "a time with Z", task: { title: "Call", scheduled: "2027-01-08T09:00Z" }, says: DATE_FORMATS },
			{ what: "a day that does not exist", task: { title: "Call", scheduled: "2027-02-30" }, says: DATE_FORMATS },
			{ what: "no title", task: { list: "Home" }, says: "title is required." },
			{ what: "a title that is not text", task: { title: 5 }, says: "title must be text." },
			{ what: "an item that is no object", task: "Call", says: "It must be an object." },
			{ what: "one tag instead of a list", task: { title: "Call", tags: "Bills" }, says: "tags must be a list." },
			{ what: "a tag that is not text", task: { title: "Call", tags: ["Bills", 5] }, says: "tags[1] must be text." },
			{ what: "a number in quotes", task: { title: "Call", duration_min: "30" }, says: "duration_min must be a whole number." },
			{ what: "an unknown priority", task: { title: "Call", priority: "top" }, says: "priority must be one of: high, medium, low, none." },
			{ what: "an unknown field", task: { title: "Call", due: "2027-01-08" }, says: "Unknown field(s): due." },
			{ what: "a wrong subtask", task: { title: "Call", subtasks: [{ title: "Ask" }, {}] }, says: "subtasks[1].title is required." },
			{ what: "a repeat that is no rule", task: { title: "Call", repeat: { freq: "hourly" } }, says: "repeat.freq must be one of: daily, weekly, monthly, yearly." },
			{ what: "a repeat with a time", task: { title: "Call", repeat: { freq: "daily", time: "09:00" } }, says: "Unknown field(s): time." },
			{ what: "a repeat that ends in words", task: { title: "Call", repeat: { freq: "daily", end: { kind: "someday" } } }, says: "repeat.end must have a kind, one of: never, date, count." },
			{ what: "a repeat on part of a day of the month", task: { title: "Call", repeat: { freq: "monthly", monthly: { kind: "nth", n: 2 } } }, says: "repeat.monthly.weekday is required." },
		])("refuses $what", async ({ task, says }) => {
			const { h } = await workspace();
			const error = expectToolError(await h.change("logwell_create_tasks", { tasks: [{ title: "Good" }, task] }));
			expect(problemsOf(error)).toEqual([expect.objectContaining({ item: "tasks[1]", message: expect.stringContaining(says) as string })]);
		});
	});

	describe("an item sees what the ones before it did", () => {
		it("makes a section in a new list and a tag under a new tag, and renames them by their new names", async () => {
			const { h } = await workspace();
			const changes = [
				{ action: "create_list", name: "Garden" },
				{ action: "create_section", list: "Garden", name: "Spring" },
				{ action: "rename_section", section: "Spring", name: "Summer" },
				{ action: "create_tag", name: "Plants" },
				{ action: "create_tag", name: "Roses", parent: "Plants" },
				{ action: "edit_tag", tag: "Plants", name: "Flowers" },
				{ action: "edit_tag", tag: "Roses", name: "Tulips" },
			];
			expect(expectOk(await h.change("logwell_organize", { changes })).changed).toBe(7);

			const garden = h.app.categories.list().find((c) => c.name === "Garden")!;
			expect(h.app.sections.inList(garden.id).map((s) => s.name)).toEqual(["Summer"]);
			expect(h.app.store.state.tags.get("flowers/tulips")?.displayName).toBe("Flowers/Tulips");
			// The new names are found afterwards too.
			expect(expectOk(h.findTasks(h.key(), { tag: "Tulips" })).items).toEqual([]);
		});

		it("applies two changes of one task in order", async () => {
			const { h, ws, task } = await workspace();
			const task_id = ws.ids.callBank;
			expectOk(await h.change("logwell_update_tasks", { changes: [{ task_id, list: "Work" }, { task_id, section: "Planning" }] }));
			expect(task(task_id)).toMatchObject({ categoryId: ws.workId, sectionId: ws.workPlanningId });
		});
	});

	describe("repeating tasks", () => {
		const timed = async (h: IntegrationsHarness, end: { kind: "never" } | { kind: "date"; date: string } = { kind: "never" }) =>
			(await h.app.tasks.create({ title: "Stretch", scheduled: { kind: "datetime", local: "2026-12-24T09:00", tz: "Europe/Berlin" }, repeat: { rule: DAILY, end } })).task.id;

		it.each(["done", "skipped"])("%s asks for the date the task is on, and finishes one date when the request is sent twice", async (state) => {
			const { h, ws, task } = await workspace();
			const task_id = ws.ids.repeatingDaily;

			const [asked] = problemsOf(expectToolError(await h.change("logwell_set_tasks_done", { changes: [{ task_id, state }] }), "invalid_input"));
			expect(asked!.message).toContain("2026-12-24");

			const request = { changes: [{ task_id, state, occurrence_date: "2026-12-24" }] };
			expectOk(await h.change("logwell_set_tasks_done", request));
			const [again] = problemsOf(expectToolError(await h.change("logwell_set_tasks_done", request), "rule_violation"));
			expect(again!.message).toBe("This task is not due on that date.");
			expect(task(task_id).scheduled).toEqual({ kind: "date", date: "2026-12-25" });
		});

		it.each([
			{ later_dates: true, next: "2026-12-27T10:00" },
			{ later_dates: false, next: "2026-12-26T09:00" },
		])("moves the later dates along only when asked (later_dates $later_dates)", async ({ later_dates, next }) => {
			const { h, task } = await workspace();
			const task_id = await timed(h);
			expectOk(await h.change("logwell_update_tasks", { changes: [{ task_id, scheduled: "2026-12-26T10:00", later_dates }] }));
			expect(task(task_id).scheduled).toMatchObject({ local: "2026-12-26T10:00" });

			h.clock.set("2026-12-26T12:00:00.000Z");
			await h.app.recurrence.complete(task_id);
			expect(task(task_id).scheduled).toMatchObject({ local: next });
		});

		it.each<{ what: string; first?: Input; change: Input; time: string }>([
			{ what: "keeps the time of the repeat", change: {}, time: "09:00" },
			{ what: "keeps the time of the repeat when only the date it is on has another", first: { scheduled: "2026-12-25T14:00" }, change: {}, time: "09:00" },
			{ what: "takes the time of a new date in the same item", change: { scheduled: "2026-12-25T14:00" }, time: "14:00" },
		])("a new rule $what", async ({ first, change, time }) => {
			const { h, task } = await workspace();
			const task_id = await timed(h);
			if (first !== undefined) expectOk(await h.change("logwell_update_tasks", { changes: [{ task_id, ...first }] }));
			expectOk(await h.change("logwell_update_tasks", { changes: [{ task_id, ...change, repeat: { freq: "weekly", weekdays: ["FR"] } }] }));
			expect(task(task_id).repeat).toEqual({ rule: "FREQ=WEEKLY;BYDAY=FR", start: { kind: "datetime", local: `2026-12-25T${time}`, tz: "Europe/Berlin" } });
		});

		it("stops a repeat and leaves the task on its date, also to make it a subtask in the same item", async () => {
			const { h, ws, task } = await workspace();
			const { repeatingDaily, repeatingMonthly, parentTask } = ws.ids;
			expectOk(await h.change("logwell_update_tasks", { changes: [{ task_id: repeatingDaily, repeat: null }, { task_id: repeatingMonthly, repeat: null, parent_id: parentTask }] }));
			expect(task(repeatingDaily)).toMatchObject({ repeat: null, status: "open", scheduled: { kind: "date", date: "2026-12-24" } });
			expect(task(repeatingMonthly)).toMatchObject({ repeat: null, parentId: parentTask, scheduled: { kind: "date", date: "2026-12-28" } });
		});

		it("removes the date and the repeat, also when later dates are asked to move along", async () => {
			const { h, ws, task } = await workspace();
			const task_id = ws.ids.repeatingDaily;
			expectOk(await h.change("logwell_update_tasks", { changes: [{ task_id, scheduled: null, later_dates: true }] }));
			expect(task(task_id)).toMatchObject({ repeat: null, scheduled: null, status: "open" });
		});

		it.each<{ what: string; title: string; tool: ToolName; change: Input; note: string }>([
			{ what: "a time that daylight saving skips", title: "Stretch", tool: "logwell_update_tasks", change: { scheduled: "2027-03-28T02:30" }, note: "Adjusted for daylight saving." },
			{ what: "an end date before the new date", title: "Stretch", tool: "logwell_update_tasks", change: { scheduled: "2027-02-01", later_dates: true }, note: "The end date of the repeat was before the new date, so the repeat has no end now." },
			{ what: "the last date of a repeat", title: "Stretch", tool: "logwell_set_tasks_done", change: { state: "done", occurrence_date: "2026-12-24" }, note: "That was its last date, so the repeat has ended." },
			{ what: "the deadline of a task that now repeats", title: "Pay taxes", tool: "logwell_update_tasks", change: { repeat: { freq: "yearly" } }, note: "The deadline was removed, because a repeating task has none." },
		])("tells about $what, with its item", async ({ title, tool, change, note }) => {
			const { h, titled } = await workspace();
			await timed(h, { kind: "date", date: "2026-12-24" });
			await h.app.tasks.create({ title: "Pay taxes", deadline: { kind: "date", date: "2027-01-20" } });
			const data = expectOk(await h.change(tool, { changes: [{ task_id: titled(title).id, ...change }] }));
			expect(data.notes).toEqual([`changes[0] ("${title}"): ${note}`]);
		});
	});

	describe("deleting what belongs together", () => {
		const together: { what: string; input: (ws: SeededWorkspace) => Record<string, string[]>; answer: Input }[] = [
			{ what: "a task and its subtask", input: ({ ids }) => ({ tasks: [ids.parentTask, ids.subtaskA] }), answer: { changed: 2, tasksToTrash: 1, subtasksToTrash: 2 } },
			{ what: "a tag and its child tag", input: () => ({ tags: ["Work", "Work/Urgent"] }), answer: { changed: 2, tasksToTrash: 0 } },
			{ what: "a list and its section", input: () => ({ lists: ["Work"], sections: ["Planning"] }), answer: { changed: 2, tasksToInbox: 2 } },
		];
		it.each(together.flatMap((row) => [{ ...row, order: "in order" }, { ...row, order: "turned around" }]))("deletes $what named together, $order", async ({ input, answer, order }) => {
			const { h, ws } = await workspace();
			const named = Object.entries(input(ws));
			const request = order === "in order" ? named : named.reverse().map(([field, items]) => [field, [...items].reverse()]);

			expect(expectOk(await h.change("logwell_delete", Object.fromEntries(request) as Input))).toMatchObject(answer);

			const { state } = h.app.store;
			for (const [field, items] of named) {
				if (field === "tasks") expect(items.filter((id) => state.tasks.has(id))).toEqual([]);
			}
			expect([...state.trash.values()]).toHaveLength(named[0]![0] === "tasks" ? 1 : 0);
			if (named[0]![0] === "tags") expect([...state.tags.keys()].sort()).toEqual(["bills", "calls", "health", "someday"]);
			if (named[0]![0] === "lists") expect([state.categories.has(ws.workId), state.sections.has(ws.workPlanningId)]).toEqual([false, false]);
		});
	});

	describe("what a key for chosen lists may do", () => {
		const cases: { what: string; tool: ToolName; input: (ws: SeededWorkspace) => Input; code: ToolError["code"] | "ok" }[] = [
			{ what: "create a task in its list", tool: "logwell_create_tasks", input: () => ({ tasks: [{ title: "Call", list: "Home", tags: ["Bills"] }] }), code: "ok" },
			{ what: "create a task in a hidden list", tool: "logwell_create_tasks", input: () => ({ tasks: [{ title: "Call", list: "Private" }] }), code: "not_found" },
			{ what: "use a hidden tag", tool: "logwell_create_tasks", input: () => ({ tasks: [{ title: "Call", list: "Home", tags: ["Health"] }] }), code: "not_found" },
			{ what: "add a subtask to a hidden task", tool: "logwell_create_tasks", input: ({ ids }) => ({ tasks: [{ title: "Call", parent_id: ids.privateTask }] }), code: "not_found" },
			{ what: "move a task between its lists", tool: "logwell_update_tasks", input: ({ ids }) => ({ changes: [{ task_id: ids.callBank, list: "Work" }] }), code: "ok" },
			{ what: "move a task to a hidden list", tool: "logwell_update_tasks", input: ({ ids, privateId }) => ({ changes: [{ task_id: ids.callBank, list: privateId }] }), code: "not_found" },
			{ what: "put a task under a hidden one", tool: "logwell_update_tasks", input: ({ ids }) => ({ changes: [{ task_id: ids.callBank, parent_id: ids.privateTask }] }), code: "not_found" },
			{ what: "change a hidden task", tool: "logwell_update_tasks", input: ({ ids }) => ({ changes: [{ task_id: ids.privateTask, title: "Call" }] }), code: "not_found" },
			{ what: "finish a hidden task", tool: "logwell_set_tasks_done", input: ({ ids }) => ({ changes: [{ task_id: ids.privateTask, state: "done" }] }), code: "not_found" },
			{ what: "work on sections of its lists", tool: "logwell_organize", input: () => ({ changes: [{ action: "create_section", list: "Work", name: "Later" }, { action: "rename_section", section: "Planning", name: "Plans" }] }), code: "ok" },
			{ what: "make a section in a hidden list", tool: "logwell_organize", input: () => ({ changes: [{ action: "create_section", list: "Private", name: "Later" }] }), code: "not_found" },
			{ what: "make a list", tool: "logwell_organize", input: () => ({ changes: [{ action: "create_list", name: "Garden" }] }), code: "forbidden_scope" },
			{ what: "rename its list", tool: "logwell_organize", input: () => ({ changes: [{ action: "rename_list", list: "Work", name: "Office" }] }), code: "forbidden_scope" },
			{ what: "make a tag", tool: "logwell_organize", input: () => ({ changes: [{ action: "create_tag", name: "Garden" }] }), code: "forbidden_scope" },
			{ what: "change a tag", tool: "logwell_organize", input: () => ({ changes: [{ action: "edit_tag", tag: "Bills", name: "Invoices" }] }), code: "forbidden_scope" },
			{ what: "delete a task and a section of its lists", tool: "logwell_delete", input: ({ ids }) => ({ tasks: [ids.callBank], sections: ["Planning"] }), code: "ok" },
			{ what: "delete a hidden task", tool: "logwell_delete", input: ({ ids }) => ({ tasks: [ids.privateTask] }), code: "not_found" },
			{ what: "delete its list", tool: "logwell_delete", input: () => ({ lists: ["Work"] }), code: "forbidden_scope" },
			{ what: "delete a tag", tool: "logwell_delete", input: () => ({ tags: ["Bills"] }), code: "forbidden_scope" },
		];
		it.each(cases)("$what: $code", async ({ tool, input, code }) => {
			const { h, ws } = await workspace();
			const result = await h.change(tool, input(ws), { ...ws.limitedKey, access: "write" });
			if (code === "ok") expectOk(result);
			else expect(problemsOf(expectToolError(result, code)).map((p) => p.code)).toEqual([code]);
		});

		it("needs a list named when Inbox is hidden", async () => {
			const { h, ws } = await workspace();
			const key = h.key({ access: "write", lists: [ws.workId] });
			expectToolError(await h.change("logwell_create_tasks", { tasks: [{ title: "Call" }] }, key), "not_found");
			expectOk(await h.change("logwell_create_tasks", { tasks: [{ title: "Call", list: "Work" }] }, key));
		});
	});

	it("keeps a list synced with TickTick at its cap, counting a whole request once", async () => {
		const h = await integrationsHarness();
		const at = h.app.store.now();
		await h.app.categories.create("Home");
		await h.app.store.run("Test setup", (tx) => tx.put("syncLinks", { kind: "list", logwellId: INBOX_ID, ttId: "p-inbox", ttProjectId: null, etag: null, base: {}, noteBySync: false, lastPulledAt: at, modifiedAt: at }));
		expectOk(await h.change("logwell_create_tasks", { tasks: [...Array.from({ length: SYNCED_LIST_OPEN_MAX }, (_, i) => ({ title: `Task ${i}` })), { title: "At home", list: "Home" }] }));
		const byTitle = (title: string) => [...h.app.store.state.tasks.values()].find((t) => t.title === title)!.id;
		const intoInbox = { task_id: byTitle("At home"), list: "Inbox" };
		const outOfInbox = { task_id: byTitle("Task 5"), list: "Home" };

		const before = h.app.store.state;
		expect(expectToolError(await h.change("logwell_update_tasks", { changes: [intoInbox] }), "rule_violation").message).toContain("999 open tasks");
		expectToolError(await h.change("logwell_delete", { lists: ["Home"] }), "rule_violation");
		expect(h.app.store.state).toBe(before);
		expectOk(await h.change("logwell_update_tasks", { changes: [intoInbox, outOfInbox] }));
	});

	describe("logwell_undo", () => {
		it("takes back the key's own changes, newest first, and leaves one of the user or of another key", async () => {
			const { h, ws, task } = await workspace();
			const claude = h.key({ name: "Claude", access: "write" });
			const rename = (title: string, key: AccessKey) => h.change("logwell_update_tasks", { changes: [{ task_id: ws.ids.callBank, title }] }, key);
			const undo = () => h.change("logwell_undo", {}, claude);

			expectOk(await rename("One", claude));
			expectOk(await rename("Two", claude));
			expect(expectOk(await undo())).toEqual({ undone: "Edit tasks (by Claude)" });
			expect(task(ws.ids.callBank).title).toBe("One");

			for (const other of [() => h.app.tasks.setPriority(ws.ids.inboxTask, 1), () => rename("Three", h.key({ access: "write" }))]) {
				await other();
				const before = h.app.store.state;
				expect(expectToolError(await undo(), "rule_violation").message).toContain("not made with this key");
				expect(h.app.store.state).toBe(before);
				await h.app.store.undo();
			}
			expectOk(await undo());
			expect(task(ws.ids.callBank).title).toBe("Call the bank");
		});
	});

	it("says that the database is read-only", async () => {
		const { h } = await workspace();
		await makeReadOnly(h);
		const error = expectToolError(await h.change("logwell_create_tasks", { tasks: [{ title: "Call" }] }), "database_read_only");
		expect(error.message).toContain("Nothing was changed.");
	});

	it("records a change that waited under the database it was made for", async () => {
		const { h } = await workspace();
		const { store } = h.app;
		const dbId = store.storableDbId();
		const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_create_tasks", arguments: { tasks: [{ title: "Call" }] } } };
		const answer = h.mcp({ headers: {}, body, key: h.key({ access: "write" }) });
		vi.spyOn(store, "storableDbId").mockReturnValue("another-database");
		await answer;
		expect(h.activityLog.list(dbId)).toMatchObject([{ tool: "logwell_create_tasks", outcome: "ok" }]);
		expect(h.activityLog.list("another-database")).toEqual([]);
	});

	it("marks only deleting as destructive", () => {
		expect(WRITE_TOOL_DEFINITIONS.map((t) => [t.name, t.annotations])).toEqual(
			["logwell_create_tasks", "logwell_update_tasks", "logwell_set_tasks_done", "logwell_organize", "logwell_delete", "logwell_undo"].map((name) => [
				name,
				{ readOnlyHint: false, openWorldHint: false, destructiveHint: name === "logwell_delete" },
			]),
		);
	});
});
