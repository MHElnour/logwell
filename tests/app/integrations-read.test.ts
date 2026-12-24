import { describe, expect, it } from "vitest";
import { pruneKeyLists } from "../../src/app/integrations/keys";
import type { TaskDetailedItem } from "../../src/app/integrations/tools";
import { emptyFilter, thisWeekRange } from "../../src/domain/queries";
import { INBOX_ID, type WeekStart } from "../../src/domain/types";
import { makeReadOnly } from "./harness";
import { expectOk, expectToolError, integrationsHarness, seedReadWorkspace } from "./integrations-harness";

const utf8Bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

describe("#282: shared week range", () => {
	it.each<{ weekStart: WeekStart; today: string; start: string; end: string }>([
		{ weekStart: "MO", today: "2026-12-24", start: "2026-12-21", end: "2026-12-27" },
		{ weekStart: "SU", today: "2026-12-24", start: "2026-12-20", end: "2026-12-26" },
		{ weekStart: "SA", today: "2026-12-24", start: "2026-12-19", end: "2026-12-25" },
	])("computes the 7-day week for weekStart=$weekStart around $today", ({ weekStart, today, start, end }) => {
		expect(thisWeekRange({ today, weekStart })).toEqual({ start, end });
	});
});

describe("#282: logwell_get_overview", () => {
	it("returns date, zone, week start, counts, lists with sections in order, and tags with open counts", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		const data = expectOk(h.overview(s.allKey));

		expect(data.today).toBe("2026-12-24");
		expect(data.displayZone).toBe("Europe/Berlin");
		expect(data.weekStart).toBe("monday");
		expect(data.readOnly).toBe(false);
		expect(data.truncated).toBe(false);
		// Today open: overdueWork (12-22), todayHome (12-24), repeatingDaily (12-24), privateTask (12-24)
		expect(data.counts).toEqual({
			today: 4,
			overdue: 1,
			upcoming: 2, // upcomingWork (12-26), repeatingMonthly (12-28)
			completed: 1, // completedHome
		});
		expect(data.lists.map((l) => l.name)).toEqual(["Inbox", "Work", "Home", "Private"]);
		const work = data.lists.find((l) => l.id === s.workId)!;
		expect(work.openCount).toBe(2);
		expect(work.sections.map((sec) => sec.name)).toEqual(["Planning", "Calls"]);

		// Tags with open tasks come before unused tags; parent tag includes child's open count.
		const workTag = data.tags.find((t) => t.key === "work")!;
		expect(workTag.openCount).toBe(2);
		expect(workTag.children.map((c) => ({ key: c.key, openCount: c.openCount }))).toEqual([{ key: "work/urgent", openCount: 1 }]);
		const somedayIndex = data.tags.findIndex((t) => t.key === "someday");
		const openTagIndices = data.tags.filter((t) => t.openCount > 0).map((t) => data.tags.indexOf(t));
		expect(somedayIndex).toBeGreaterThan(Math.max(...openTagIndices));
		expect(h.notes.reads).toEqual([]);
	});

	it("scopes counts, lists and tags to chosen lists, hides tags used only in hidden lists, keeps unused tags, and shows parent of visible child", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		// Add a parent tag used only in Private, with a child tag used in Work: parent must still appear.
		await h.app.tags.create("Client");
		await h.app.tags.create("Client/Alpha");
		await h.app.tasks.create({ title: "Hidden client note", categoryId: s.privateId, tagKeys: ["client"] });
		await h.app.tasks.create({ title: "Visible alpha work", categoryId: s.workId, tagKeys: ["client/alpha"] });

		// Trash a task in Private using a new tag: tasks in Trash still count as use, so the tag stays hidden.
		await h.app.tags.create("TrashedSecret");
		const trashedPriv = (await h.app.tasks.create({ title: "Old private task", categoryId: s.privateId, tagKeys: ["trashedsecret"] })).task;
		await h.app.tasks.delete(trashedPriv.id);

		const data = expectOk(h.overview(s.limitedKey));
		expect(data.lists.map((l) => l.name)).toEqual(["Inbox", "Work", "Home"]);
		// Private's today task is excluded from counts
		expect(data.counts).toEqual({
			today: 3,
			overdue: 1,
			upcoming: 2,
			completed: 1,
		});
		const tagKeys = data.tags.map((t) => t.key);
		expect(tagKeys).toContain("work");
		expect(tagKeys).toContain("someday"); // unused tag stays visible
		expect(tagKeys).toContain("client"); // parent of visible child stays visible
		expect(tagKeys).not.toContain("health"); // used only in Private
		expect(tagKeys).not.toContain("trashedsecret"); // used only in Private's Trash
		const clientTag = data.tags.find((t) => t.key === "client")!;
		// Only Work's open task counts toward client's openCount (Private's does not).
		expect(clientTag.openCount).toBe(1);
	});

	it("returns nothing for lists: [] and drops deleted list IDs from a key", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		const empty = expectOk(h.overview(s.emptyKey));
		expect(empty.counts).toEqual({ today: 0, overdue: 0, upcoming: 0, completed: 0 });
		expect(empty.lists).toEqual([]);
		expect(empty.tags).toEqual([]);

		// Delete a list that was the only list on a key: key now sees nothing.
		const errandsOnly = h.key({ lists: [s.privateId] });
		await h.app.categories.delete(s.privateId);
		expect(pruneKeyLists(errandsOnly.lists, h.app.store.state.categories)).toEqual([]);

		const afterDelete = expectOk(h.overview(errandsOnly));
		expect(afterDelete.lists).toEqual([]);
		expect(afterDelete.tags).toEqual([]);
		expect(afterDelete.counts).toEqual({ today: 0, overdue: 0, upcoming: 0, completed: 0 });

		// Deleted list's tasks moved to Inbox, so a key with Inbox now sees them.
		const inboxOnly = h.key({ lists: [INBOX_ID] });
		const inboxOverview = expectOk(h.overview(inboxOnly));
		expect(inboxOverview.lists.map((l) => l.id)).toEqual([INBOX_ID]);
		expect(inboxOverview.lists[0]!.openCount).toBe(2); // Sort mail + moved Personal checkup
	});

	it.each([
		{ label: "by ID", input: (s: Awaited<ReturnType<typeof seedReadWorkspace>>) => s.homeId },
		{ label: "by exact name (case-insensitive)", input: () => "home" },
		{ label: "by loose name", input: () => "  HOME " },
	])("resolves the optional list parameter $label", async ({ input }) => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		const data = expectOk(h.overview(s.limitedKey, { list: input(s) }));
		expect(data.lists).toHaveLength(1);
		expect(data.lists[0]!.id).toBe(s.homeId);
	});

	it("refuses a hidden or unknown list naming only visible lists, and refuses ambiguous loose names and unknown fields", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		const hiddenErr = expectToolError(h.overview(s.limitedKey, { list: "Private" }), "not_found");
		expect(hiddenErr.details?.choices).toEqual([
			expect.stringContaining("Inbox"),
			expect.stringContaining("Work"),
			expect.stringContaining("Home"),
		]);
		const unknownErr = expectToolError(h.overview(s.limitedKey, { list: "Nonexistent" }), "not_found");
		expect(unknownErr.message).toContain("Home");
		expect(unknownErr.message).not.toContain("Private");

		await h.app.categories.create("Side Project");
		await h.app.categories.create("Side-Project");
		const ambigErr = expectToolError(h.overview(s.allKey, { list: "sideproject" }), "invalid_input");
		expect(ambigErr.message).toContain("Side Project");
		expect(ambigErr.message).toContain("Side-Project");

		expectToolError(h.overview(s.allKey, { bogus: true }), "invalid_input");
	});

	it("cuts lists past 20 KB and tags past 32 KB with open tags first", async () => {
		const h = await integrationsHarness();
		// Create enough lists with sections to exceed 20 KB of serialized list data.
		for (let i = 0; i < 160; i++) {
			const c = await h.app.categories.create(`Project list number ${String(i).padStart(3, "0")} with a descriptive name`);
			await h.app.sections.create(c.id, `Section alpha ${i}`);
			await h.app.sections.create(c.id, `Section beta ${i}`);
		}
		await h.app.tags.create("ImportantOpen");
		await h.app.tasks.create({ title: "Open tagged task", tagKeys: ["importantopen"] });
		for (let i = 0; i < 300; i++) {
			await h.app.tags.create(`unused-tag-name-${String(i).padStart(3, "0")}-padding-text`);
		}

		const data = expectOk(h.overview(h.key({ lists: "all" })));
		expect(utf8Bytes(data)).toBeLessThanOrEqual(32 * 1024);
		expect(data.truncated).toBe(true);
		expect(data.listsTruncated).toBe(true);
		expect(data.totalLists).toBe(161);
		expect(data.lists.length).toBeLessThan(161);
		expect(data.tagsTruncated).toBe(true);
		expect(data.totalTags).toBe(301);
		expect(data.tags[0]!.key).toBe("importantopen");
		expect(data.truncationHint).toBeTruthy();
	});

	it("reads a read-only database and reports readOnly: true", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		await makeReadOnly(h);
		const data = expectOk(h.overview(s.allKey));
		expect(data.readOnly).toBe(true);
		expect(data.lists.length).toBeGreaterThan(0);
	});
});

describe("#282: logwell_find_tasks", () => {
	it.each<{
		name: string;
		input: Record<string, unknown>;
		expectedTitles: string[];
	}>([
		{ name: "view today", input: { view: "today" }, expectedTitles: ["Send Q4 report", "Dentist appointment", "Take vitamins"] },
		{ name: "view upcoming", input: { view: "upcoming" }, expectedTitles: ["Review budget", "Pay rent"] },
		{ name: "view inbox", input: { view: "inbox" }, expectedTitles: ["Sort mail"] },
		{ name: "view completed includes plain tasks and done occurrences", input: { view: "completed" }, expectedTitles: ["Pick up dry cleaning", "Take vitamins"] },
		{ name: "title query (case-insensitive)", input: { query: "BANK" }, expectedTitles: ["Call the bank"] },
		{ name: "list by name", input: { list: "Work" }, expectedTitles: ["Send Q4 report", "Review budget"] },
		{ name: "list and section (disambiguates shared section name)", input: { list: "Home", section: "Calls" }, expectedTitles: ["Call the bank"] },
		{ name: "section none", input: { list: "Home", section: "none" }, expectedTitles: ["Dentist appointment", "Take vitamins", "Pay rent"] },
		{ name: "tag includes child tags", input: { tag: "work" }, expectedTitles: ["Send Q4 report", "Review budget"] },
		{ name: "tag by child leaf name", input: { tag: "urgent" }, expectedTitles: ["Send Q4 report"] },
		{ name: "date overdue", input: { date: "overdue" }, expectedTitles: ["Send Q4 report"] },
		{ name: "date today", input: { date: "today" }, expectedTitles: ["Dentist appointment", "Take vitamins"] },
		{ name: "date next7", input: { date: "next7" }, expectedTitles: ["Dentist appointment", "Take vitamins", "Review budget", "Pay rent"] },
		{ name: "date this_week (Monday start: Dec 21..27)", input: { date: "this_week" }, expectedTitles: ["Send Q4 report", "Dentist appointment", "Take vitamins", "Review budget"] },
		{ name: "date none", input: { list: "Home", date: "none" }, expectedTitles: ["Call the bank", "Prepare tax folder", "Collect receipts", "Download forms"] },
		{ name: "date range", input: { date: "range", from: "2026-12-26", to: "2026-12-28" }, expectedTitles: ["Review budget", "Pay rent"] },
		{ name: "priorities filter", input: { priorities: ["high", "low"] }, expectedTitles: ["Send Q4 report", "Sort mail"] },
		{ name: "quadrants filter", input: { quadrants: ["urgent-important", "urgent"] }, expectedTitles: ["Send Q4 report", "Sort mail"] },
	])("filters by $name", async ({ input, expectedTitles }) => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		const data = expectOk(h.findTasks(s.limitedKey, input));
		expect(data.items.map((item) => item.title).sort()).toEqual([...expectedTitles].sort());
		expect(h.notes.reads).toEqual([]);
	});

	it("handles section lookup without list: errors on ambiguity across visible lists, resolves when other list is hidden", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		// Both Work and Home are visible and both have a section named "Calls".
		const ambig = expectToolError(h.findTasks(s.limitedKey, { section: "Calls" }), "invalid_input");
		expect(ambig.message).toContain("Work / Calls");
		expect(ambig.message).toContain("Home / Calls");

		// When only Home is visible, "Calls" resolves unambiguously without mentioning Work.
		const homeOnly = h.key({ lists: [s.homeId] });
		const found = expectOk(h.findTasks(homeOnly, { section: "Calls" }));
		expect(found.items.map((i) => i.title)).toEqual(["Call the bank"]);

		// Section ID from Work is rejected when list is Home.
		const wrongList = expectToolError(h.findTasks(s.limitedKey, { list: "Home", section: s.workCallsId }), "not_found");
		expect(wrongList.message).toContain("Calls");
		expect(wrongList.message).not.toContain("Planning");
	});

	it("enforces key scope for view inbox, hidden lists/tags and lists: []", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		const homeOnly = h.key({ lists: [s.homeId] });
		expectToolError(h.findTasks(homeOnly, { view: "inbox" }), "not_found");
		expectToolError(h.findTasks(s.limitedKey, { list: "Private" }), "not_found");
		const tagErr = expectToolError(h.findTasks(s.limitedKey, { tag: "health" }), "not_found");
		expect(JSON.stringify(tagErr.details?.choices)).not.toContain("health");
		const unknownTagErr = expectToolError(h.findTasks(s.limitedKey, { tag: "nonexistent" }), "not_found");
		expect(unknownTagErr.message).not.toContain("health");
		expect(unknownTagErr.message).toContain("Work");

		const empty = expectOk(h.findTasks(s.emptyKey));
		expect(empty.items).toEqual([]);
		expect(empty.hasMore).toBe(false);
		expect(empty.nextCursor).toBeNull();
	});

	it("sorts by date and priority and includes detailed metadata when detail='detailed'", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		const byPriority = expectOk(h.findTasks(s.limitedKey, { list: "Work", sort: "priority" }));
		expect(byPriority.items.map((i) => i.priority)).toEqual(["high", "medium"]);

		const byDate = expectOk(h.findTasks(s.limitedKey, { list: "Home", sort: "date" }));
		expect(byDate.items[0]!.schedule).toEqual({ kind: "date", date: "2026-12-24" });
		expect(byDate.items.at(-1)!.schedule).toBeNull();

		const detailed = expectOk(h.findTasks(s.limitedKey, { query: "Call the bank", detail: "detailed" }));
		expect(detailed.items).toHaveLength(1);
		const item = detailed.items[0] as TaskDetailedItem;
		expect(item.notePath).toBe("Home/Bank.md");
		expect(item.subtaskCount).toBe(0);
		expect(item.quadrant).toBe("neither");
		expect(item.createdAt).toBeTruthy();
		expect(item.modifiedAt).toBeTruthy();
		expect(h.notes.reads).toEqual([]);
	});

	it("pages with keyset cursor without duplicates or gaps and rejects invalid inputs", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		const seen: string[] = [];
		let cursor: string | undefined;
		for (let pages = 0; pages < 10; pages++) {
			const page = expectOk(h.findTasks(s.limitedKey, { limit: 3, ...(cursor === undefined ? {} : { cursor }) }));
			seen.push(...page.items.map((i) => i.id));
			if (!page.hasMore) {
				expect(page.nextCursor).toBeNull();
				break;
			}
			expect(page.nextCursor).toBeTruthy();
			cursor = page.nextCursor!;
		}
		const all = expectOk(h.findTasks(s.limitedKey, { limit: 100 }));
		expect(seen).toEqual(all.items.map((i) => i.id));

		expectToolError(h.findTasks(s.limitedKey, { cursor: "not-a-valid-cursor" }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { date: "range" }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { date: "range", from: "2026-12-28", to: "2026-12-20" }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { from: "2026-12-20" }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { date: "range", from: "2026-02-30" }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { limit: 101 }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { query: "a".repeat(201) }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { unknownField: 1 }), "invalid_input");
	});

	it("cuts responses cleanly at 32 KB between items and continues with nextCursor", async () => {
		const h = await integrationsHarness();
		const home = await h.app.categories.create("Home");
		for (let i = 0; i < 80; i++) {
			await h.app.tasks.create({
				title: `Task ${String(i).padStart(2, "0")} ${"x".repeat(420)}`,
				categoryId: home.id,
			});
		}
		const key = h.key({ lists: "all" });
		const first = expectOk(h.findTasks(key, { list: "Home", limit: 100, detail: "detailed" }));
		expect(utf8Bytes(first)).toBeLessThanOrEqual(32 * 1024);
		expect(first.truncated).toBe(true);
		expect(first.hasMore).toBe(true);
		expect(first.nextCursor).toBeTruthy();
		expect(first.truncationHint).toBeTruthy();
		expect(first.items.length).toBeGreaterThan(0);
		expect(first.items.length).toBeLessThan(80);

		const second = expectOk(h.findTasks(key, { list: "Home", limit: 100, detail: "detailed", cursor: first.nextCursor! }));
		expect(utf8Bytes(second)).toBeLessThanOrEqual(32 * 1024);
		expect(second.items[0]!.id).not.toBe(first.items.at(-1)!.id);
	});
});

describe("#282: logwell_get_task", () => {
	it("returns full metadata, subtasks, recent occurrences, repeat rule and noteExists without reading note text", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		// Task with linked note
		const bank = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.callBank }));
		expect(bank.task.title).toBe("Call the bank");
		expect(bank.task.listName).toBe("Home");
		expect(bank.task.sectionName).toBe("Calls");
		expect(bank.task.notePath).toBe("Home/Bank.md");
		expect(bank.task.noteExists).toBe(true);
		expect(bank.task.repeat).toBeNull();
		expect(JSON.stringify(bank)).not.toContain("9999");
		expect(h.notes.reads).toEqual([]);

		// Parent task with subtasks
		const parent = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.parentTask }));
		expect(parent.task.subtasks.map((st) => st.title)).toEqual(["Collect receipts", "Download forms"]);

		// Repeating task with occurrence history
		const vitamins = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.repeatingDaily }));
		expect(vitamins.task.repeat).toMatchObject({
			active: true,
			currentOccurrence: "2026-12-24",
			movedFrom: null,
			end: { kind: "never" },
		});
		expect(vitamins.task.recentOccurrences).toHaveLength(1);
		expect(vitamins.task.recentOccurrences[0]).toMatchObject({
			occurrenceDate: "2026-12-23",
			status: "done",
		});

		const rent = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.repeatingMonthly }));
		expect(rent.task.repeat?.summary).toContain("28th");
		expect(rent.task.repeat?.currentOccurrence).toBe("2026-12-28");
	});

	it("returns not_found for missing tasks and tasks outside the key's lists, and refuses invalid input", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		expectToolError(h.getTask(s.limitedKey, { task_id: s.ids.privateTask }), "not_found");
		expectToolError(h.getTask(s.allKey, { task_id: "missing-id" }), "not_found");
		expectToolError(h.getTask(s.allKey, {}), "invalid_input");
		expectToolError(h.getTask(s.allKey, { task_id: s.ids.callBank, extra: 1 }), "invalid_input");
	});

	it("reports movedFrom for a moved occurrence and noteExists: false when a linked note is missing", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		h.notes.delete("Home/Bank.md");
		const bank = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.callBank }));
		expect(bank.task.notePath).toBe("Home/Bank.md");
		expect(bank.task.noteExists).toBe(false);
		expect(h.notes.reads).toEqual([]);

		await h.app.tasks.update(s.ids.repeatingMonthly, {
			scheduled: { kind: "date", date: "2026-12-30" },
			occurrence: { date: "2026-12-28", scope: "only" },
		});
		const rent = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.repeatingMonthly }));
		expect(rent.task.schedule).toEqual({ kind: "date", date: "2026-12-30" });
		expect(rent.task.repeat?.movedFrom).toEqual({ kind: "date", date: "2026-12-28" });
	});
});

describe("#282: TaskIndex section and child-tag candidates", () => {
	it("narrows filterCandidates by concrete sectionId and by parent tag including children", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		const index = h.app.tasks.lists;
		index.candidatesMaxShare = 1;
		const state = h.app.store.state;

		const bySection = index.filterCandidates(state, { ...emptyFilter("all"), sectionId: s.homeCallsId });
		expect(bySection?.map((t) => t.id)).toEqual([s.ids.callBank]);

		const byParentTag = index.filterCandidates(state, { ...emptyFilter("all"), tagKeys: ["work"], includeChildTags: true });
		expect(byParentTag?.map((t) => t.id).sort()).toEqual([s.ids.overdueWork, s.ids.upcomingWork].sort());

		// Without includeChildTags, exact-only behavior for existing callers is preserved.
		const exactOnly = index.filterCandidates(state, { ...emptyFilter("all"), tagKeys: ["work"] });
		expect(exactOnly?.map((t) => t.id)).toEqual([s.ids.upcomingWork]);
	});
});
