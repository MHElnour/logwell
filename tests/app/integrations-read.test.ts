import { describe, expect, it } from "vitest";
import { pruneKeyLists } from "../../src/app/integrations/keys";
import { MAX_RESPONSE_BYTES } from "../../src/app/integrations/toolInput";
import { OVERVIEW_LISTS_MAX_BYTES, type TaskDetailedItem } from "../../src/app/integrations/tools";
import { completedRows, emptyFilter, thisWeekRange } from "../../src/domain/queries";
import { type ID, INBOX_ID, type RepeatRule, type WeekStart } from "../../src/domain/types";
import { makeReadOnly } from "./harness";
import { type IntegrationsHarness, expectOk, expectToolError, integrationsHarness, seedReadWorkspace } from "./integrations-harness";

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
			completed: 2, // completedHome, and the completed date of repeatingDaily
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
			completed: 2,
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

	it("keeps a single large list or parent tag by truncating its sections/children, counts every visible tag, and adapts the hint", async () => {
		const h = await integrationsHarness();
		const big = await h.app.categories.create("Big");
		for (let i = 0; i < 220; i++) {
			await h.app.sections.create(big.id, `Section number ${i} with a longer name here`);
		}
		await h.app.categories.create("After");
		await h.app.tags.create("Parent");
		for (let i = 0; i < 420; i++) {
			await h.app.tags.create(`Parent/child-${i}-with-a-long-name`);
		}
		await h.app.tags.create("Zeta");

		const key = h.key({ lists: "all" });
		const all = expectOk(h.overview(key));
		expect(utf8Bytes(all)).toBeLessThanOrEqual(32 * 1024);
		expect(all.truncated).toBe(true);
		const bigList = all.lists.find((l) => l.name === "Big");
		expect(bigList).toBeDefined();
		expect(bigList!.sections.length).toBeGreaterThan(0);
		expect(bigList!.sections.length).toBeLessThan(220);
		expect(bigList!.sectionsTruncated).toBe(true);
		expect(bigList!.totalSections).toBe(220);

		const parentTag = all.tags.find((t) => t.key === "parent");
		expect(parentTag).toBeDefined();
		expect(parentTag!.children.length).toBeGreaterThan(0);
		expect(parentTag!.children.length).toBeLessThan(420);
		expect(parentTag!.childrenTruncated).toBe(true);
		expect(parentTag!.totalChildren).toBe(420);
		// Every visible tag (Parent + 420 children + Zeta = 422), not just top-level roots.
		expect(all.totalTags).toBe(422);

		const one = expectOk(h.overview(key, { list: "Big" }));
		expect(utf8Bytes(one)).toBeLessThanOrEqual(32 * 1024);
		expect(one.lists.map((l) => l.name)).toEqual(["Big"]);
		expect(one.lists[0]!.sectionsTruncated).toBe(true);
		expect(one.lists[0]!.totalSections).toBe(220);
		expect(one.truncationHint).toBeTruthy();
		expect(one.truncationHint).not.toContain("Pass list");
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
		{ name: "view completed includes plain tasks and completed dates of repeats", input: { view: "completed" }, expectedTitles: ["Pick up dry cleaning", "Take vitamins"] },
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
		expectToolError(h.findTasks(s.limitedKey, { priorities: ["constructor"] }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { priorities: ["toString"] }), "invalid_input");
		expectToolError(h.findTasks(s.limitedKey, { priorities: ["__proto__"] }), "invalid_input");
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

	it("treats view completed as completed-only regardless of status or database size, and uses inCompletedScope for completed tasks in today and upcoming", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);

		// Add an old task dated and completed on Nov 1: it must not appear in view "today" with status "completed" or "all".
		const oldTask = (await h.app.tasks.create({ title: "Old November errand", categoryId: INBOX_ID, scheduled: { kind: "date", date: "2026-11-01" } })).task;
		await h.app.tasks.complete(oldTask.id);
		const stored = h.app.store.state.tasks.get(oldTask.id)!;
		const nextTasks = new Map(h.store.data.tasks);
		const nov = { ...stored, completedAt: "2026-11-01T10:00:00.000Z" };
		nextTasks.set(oldTask.id, nov);
		h.store.commit({ ...h.store.data, tasks: nextTasks }, [{ c: "tasks", id: oldTask.id, v: nov }]);

		expect(expectOk(h.findTasks(s.allKey, { view: "completed", status: "open" })).items).toEqual([]);
		const compDefault = expectOk(h.findTasks(s.allKey, { view: "completed" }));
		const compAll = expectOk(h.findTasks(s.allKey, { view: "completed", status: "all" }));
		expect(compAll.items).toEqual(compDefault.items);
		expect(compAll.items.every((i) => i.status === "completed")).toBe(true);

		const todayCompleted = expectOk(h.findTasks(s.allKey, { view: "today", status: "completed" }));
		expect(todayCompleted.items.map((i) => i.title)).toContain("Pick up dry cleaning");
		expect(todayCompleted.items.map((i) => i.title)).not.toContain("Old November errand");

		const todayAll = expectOk(h.findTasks(s.allKey, { view: "today", status: "all" }));
		expect(todayAll.items.map((i) => i.title)).not.toContain("Old November errand");
	});

	it.each<{ view?: string; status?: string; sort: string; extra: Record<string, unknown> }>([
		{ view: "completed", status: "open", sort: "manual", extra: {} },
		{ view: "completed", status: "completed", sort: "manual", extra: {} },
		{ view: "completed", status: "all", sort: "manual", extra: {} },
		{ view: "completed", status: "all", sort: "date", extra: { list: "Home" } },
		{ view: "today", status: "open", sort: "manual", extra: {} },
		{ view: "today", status: "completed", sort: "date", extra: {} },
		{ view: "today", status: "all", sort: "priority", extra: {} },
		{ view: "upcoming", status: "completed", sort: "manual", extra: {} },
		{ view: "upcoming", status: "all", sort: "date", extra: {} },
		{ status: "all", sort: "manual", extra: { tag: "work" } },
		{ status: "all", sort: "priority", extra: { list: "Home", section: "none" } },
	])("matches full scan across both index share thresholds for view=$view status=$status sort=$sort", async ({ view, status, sort, extra }) => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		const input = { ...(view === undefined ? {} : { view }), ...(status === undefined ? {} : { status }), sort, ...extra, limit: 100 };
		const ref = expectOk(h.findTasks(s.limitedKey, input, { useIndex: false }));

		for (const share of [1, 0]) {
			h.app.tasks.lists.candidatesMaxShare = share;
			const indexed = expectOk(h.findTasks(s.limitedKey, input, { useIndex: true }));
			expect(indexed.items).toEqual(ref.items);
		}
	});

	it("orders completed dates of the same instant like the app's Completed list and pages identically", async () => {
		const h = await integrationsHarness();
		const daily = async (title: string, date: string) =>
			(
				await h.app.tasks.create({
					title,
					scheduled: { kind: "date", date },
					repeat: {
						rule: { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null },
						end: { kind: "never" },
					},
				})
			).task;
		const a = await daily("Series A", "2026-12-23");
		const b = await daily("Series B", "2026-12-24");
		// Both at the exact same clock timestamp.
		await h.app.recurrence.complete(a.id, "2026-12-23");
		await h.app.recurrence.complete(b.id, "2026-12-24");

		const key = h.key({ lists: "all" });
		const state = h.app.store.state;
		const done = [...state.tasks.values()].filter((t) => t.status === "completed");
		const expectedOrder = completedRows(done, state.tasks).map((e) => `${e.task.id}:${e.task.scheduled?.kind === "date" ? e.task.scheduled.date : ""}`);
		expect(expectedOrder).toHaveLength(2);

		const full = expectOk(h.findTasks(key, { view: "completed", limit: 100 }));
		const actualOrder = full.items.map((i) => `${i.id}:${i.schedule?.kind === "date" ? i.schedule.date : ""}`);
		expect(actualOrder).toEqual(expectedOrder);

		// Page one item at a time and confirm identical order.
		const paged: string[] = [];
		let cursor: string | undefined;
		for (let n = 0; n < 10; n++) {
			const page = expectOk(h.findTasks(key, { view: "completed", limit: 1, ...(cursor === undefined ? {} : { cursor }) }));
			paged.push(...page.items.map((i) => `${i.id}:${i.schedule?.kind === "date" ? i.schedule.date : ""}`));
			if (!page.hasMore) break;
			cursor = page.nextCursor!;
		}
		expect(paged).toEqual(expectedOrder);
	});
});

describe("#282: logwell_get_task", () => {
	it("returns full metadata, subtasks, repeat rule and noteExists without reading note text", async () => {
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

		// Repeating task with a completed date
		const vitamins = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.repeatingDaily }));
		expect(vitamins.task.repeat).toMatchObject({
			active: true,
			currentOccurrence: "2026-12-24",
			movedFrom: null,
			end: { kind: "never" },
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

	it("reports noteExists: false when a linked note is missing", async () => {
		const h = await integrationsHarness();
		const s = await seedReadWorkspace(h);
		h.notes.delete("Home/Bank.md");
		const bank = expectOk(h.getTask(s.limitedKey, { task_id: s.ids.callBank }));
		expect(bank.task.notePath).toBe("Home/Bank.md");
		expect(bank.task.noteExists).toBe(false);
		expect(h.notes.reads).toEqual([]);
		expect(bank.truncated).toBe(false);
		expect(bank.truncationHint).toBeUndefined();
	});

	it("enforces the 32 KB limit and 100-subtask cap on subtasks with truncated and truncationHint naming the total", async () => {
		const h = await integrationsHarness();
		const parent = (await h.app.tasks.create({ title: "Big parent" })).task;
		for (let i = 0; i < 100; i++) {
			await h.app.tasks.create({ title: `${i} ${"ä".repeat(490)}`, parentId: parent.id });
		}
		const key = h.key({ lists: "all" });
		const big = expectOk(h.getTask(key, { task_id: parent.id }));
		expect(utf8Bytes(big)).toBeLessThanOrEqual(32 * 1024);
		expect(big.truncated).toBe(true);
		expect(big.task.subtasks.length).toBeGreaterThan(0);
		expect(big.task.subtasks.length).toBeLessThan(100);
		expect(big.truncationHint).toContain("100");

		const parent2 = (await h.app.tasks.create({ title: "Many short subtasks" })).task;
		for (let i = 0; i < 105; i++) {
			await h.app.tasks.create({ title: `Sub ${i}`, parentId: parent2.id });
		}
		const capped = expectOk(h.getTask(key, { task_id: parent2.id }));
		expect(utf8Bytes(capped)).toBeLessThanOrEqual(32 * 1024);
		expect(capped.truncated).toBe(true);
		expect(capped.task.subtasks).toHaveLength(100);
		expect(capped.task.subtaskCount).toBe(105);
		expect(capped.truncationHint).toContain("105");
	});
});

describe("logwell_find_tasks: finding a section", () => {
	/** Work has Calls, Follow up and Follow-up; Home has Calls and Errands; Empty has none. One task in each section. */
	async function sectionsWorkspace() {
		const h = await integrationsHarness();
		const lists: Record<string, ID> = {};
		const sections: Record<string, ID> = {};
		for (const [list, names] of [["Work", ["Calls", "Follow up", "Follow-up"]], ["Home", ["Calls", "Errands"]], ["Empty", []]] as const) {
			lists[list] = (await h.app.categories.create(list)).id;
			for (const name of names) {
				const section = await h.app.sections.create(lists[list], name);
				sections[`${list} / ${name}`] = section.id;
				await h.app.tasks.create({ title: `${list} / ${name}`, categoryId: lists[list], sectionId: section.id });
			}
		}
		return { h, lists, sections };
	}

	/** "Name (id)" for each, as an error offers them: named with their list unless `list` is given. */
	const offered = (sections: Record<string, ID>, names: readonly string[], list?: string) =>
		names.map((name) => `${list === undefined ? name : name.slice(list.length + 3)} (${sections[name]})`).join(", ");

	const ALL = ["Work / Calls", "Work / Follow up", "Work / Follow-up", "Home / Calls", "Home / Errands"];
	const HOME = ["Home / Calls", "Home / Errands"];

	it.each<{ by: string; list?: string; section: (s: Record<string, ID>) => string; finds: string }>([
		{ by: "ID", section: (s) => s["Work / Calls"]!, finds: "Work / Calls" },
		{ by: "ID", list: "Work", section: (s) => s["Work / Calls"]!, finds: "Work / Calls" },
		{ by: "exact name", section: () => "ERRANDS", finds: "Home / Errands" },
		{ by: "exact name", list: "Home", section: () => "calls", finds: "Home / Calls" },
		{ by: "exact name over a loose one", section: () => "follow up", finds: "Work / Follow up" },
		{ by: "exact name over a loose one", list: "Work", section: () => "follow-up", finds: "Work / Follow-up" },
		{ by: "loose name", section: () => "er_rands", finds: "Home / Errands" },
		{ by: "loose name", list: "Home", section: () => " E-rrands ", finds: "Home / Errands" },
	])("finds it by $by (list: $list)", async ({ list, section, finds }) => {
		const { h, sections } = await sectionsWorkspace();
		const data = expectOk(h.findTasks(h.key(), { list, section: section(sections) }));
		expect(data.items.map((item) => item.title)).toEqual([finds]);
	});

	const PASS_LIST = "Pass list alongside section, or use the section ID.";
	const SEE_SECTIONS = "Call logwell_get_overview to see accessible sections.";
	const PASS_SECTION = 'Pass a valid section name, ID, or "none".';

	it.each<{
		when: string;
		list?: string;
		only?: string;
		section: (s: Record<string, ID>) => string;
		code: "not_found" | "invalid_input";
		message: (s: Record<string, ID>) => string;
		nextStep: string;
	}>([
		{
			when: "a name is in two lists",
			section: () => "Calls",
			code: "invalid_input",
			message: (s) => `"Calls" matches sections in several lists: ${offered(s, ["Work / Calls", "Home / Calls"])}.`,
			nextStep: PASS_LIST,
		},
		{
			when: "a loose name fits two",
			section: () => "followup",
			code: "invalid_input",
			message: (s) => `"followup" matches several sections: ${offered(s, ["Work / Follow up", "Work / Follow-up"])}.`,
			nextStep: PASS_LIST,
		},
		{
			when: "a loose name fits two",
			list: "Work",
			section: () => "followup",
			code: "invalid_input",
			message: (s) => `"followup" matches several sections in Work: ${offered(s, ["Work / Follow up", "Work / Follow-up"], "Work")}.`,
			nextStep: "Use the exact section name or ID.",
		},
		{
			when: "nothing matches",
			section: () => "Nope",
			code: "not_found",
			message: (s) => `No accessible section matches "Nope". Accessible sections: ${offered(s, ALL)}.`,
			nextStep: SEE_SECTIONS,
		},
		{
			when: "the ID is of another list's section",
			list: "Home",
			section: (s) => s["Work / Calls"]!,
			code: "not_found",
			message: (s) => `No section matches "${s["Work / Calls"]}" in Home. Sections in Home: ${offered(s, HOME, "Home")}.`,
			nextStep: PASS_SECTION,
		},
		{
			when: "the key has no sections",
			only: "Empty",
			section: () => "Calls",
			code: "not_found",
			message: () => `No accessible section matches "Calls". No sections are accessible to this key.`,
			nextStep: SEE_SECTIONS,
		},
		{
			when: "the list has no sections",
			list: "Empty",
			section: () => "Calls",
			code: "not_found",
			message: () => `No section matches "Calls" in Empty. Empty has no sections.`,
			nextStep: PASS_SECTION,
		},
	])("says what to pass when $when (list: $list)", async ({ list, only, section, code, message, nextStep }) => {
		const { h, lists, sections } = await sectionsWorkspace();
		const key = h.key(only === undefined ? {} : { lists: [lists[only]!] });
		const error = expectToolError(h.findTasks(key, { list, section: section(sections) }), code);
		expect([error.message, error.nextStep]).toEqual([message(sections), nextStep]);
	});
});

describe("the read tools at the size limit", () => {
	/** Makes the titles of these tasks `bytes` longer in all, within the 500 characters a title may have. */
	async function lengthenTitles(h: IntegrationsHarness, ids: readonly ID[], bytes: number): Promise<void> {
		let left = bytes;
		for (const id of ids) {
			const { title } = h.app.store.state.tasks.get(id)!;
			const more = Math.min(left, 500 - title.length);
			if (more > 0) await h.app.tasks.update(id, { title: title + "y".repeat(more) });
			left -= more;
		}
		expect(left).toBe(0);
	}

	async function lengthenName(h: IntegrationsHarness, listId: ID, bytes: number): Promise<void> {
		await h.app.categories.update(listId, { name: h.app.store.state.categories.get(listId)!.name + "e".repeat(bytes) });
	}

	it.each([
		{ cursors: "alike", longLaterKeys: false },
		{ cursors: "longer at the end than at the start", longLaterKeys: true },
	])("find_tasks holds a task that ends exactly on 32 KB and not one byte past it, cursors $cursors", async ({ longLaterKeys }) => {
		const h = await integrationsHarness();
		const ids: ID[] = [];
		for (let i = 0; i < 90; i++) ids.push((await h.app.tasks.create({ title: `${i} ${"x".repeat(250)}` })).task.id);
		// Sort keys of one length make every cursor the same length, unless the later ones are made long.
		const tasks = new Map(h.store.data.tasks);
		const changed = ids.map((id, i) => ({ ...tasks.get(id)!, sortKey: `k${String(i).padStart(3, "0")}${longLaterKeys && i >= 10 ? "0".repeat(120) : ""}` }));
		for (const task of changed) tasks.set(task.id, task);
		h.store.commit({ ...h.store.data, tasks }, changed.map((task) => ({ c: "tasks" as const, id: task.id, v: task })));
		const key = h.key();
		const read = (cursor?: string) => expectOk(h.findTasks(key, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }));
		const first = read();
		const kept = first.items.length;

		await lengthenTitles(h, ids, MAX_RESPONSE_BYTES - utf8Bytes(first));
		const full = read();
		expect([full.items.length, utf8Bytes(full)]).toEqual([kept, MAX_RESPONSE_BYTES]);

		await lengthenTitles(h, ids, 1);
		const over = read();
		expect(over.items).toHaveLength(kept - 1);
		expect(utf8Bytes(over)).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
		expect(read(over.nextCursor!).items[0]!.id).toBe(ids[kept - 1]);
	});

	it("get_task holds a subtask that ends exactly on 32 KB and not one byte past it", async () => {
		const h = await integrationsHarness();
		const parent = (await h.app.tasks.create({ title: "Parent" })).task;
		const ids: ID[] = [];
		for (let i = 0; i < 90; i++) ids.push((await h.app.tasks.create({ title: `${i} ${"x".repeat(400)}`, parentId: parent.id })).task.id);
		const key = h.key();
		const read = () => expectOk(h.getTask(key, { task_id: parent.id }));
		const first = read();
		const kept = first.task.subtasks.length;

		await lengthenTitles(h, ids, MAX_RESPONSE_BYTES - utf8Bytes(first));
		const full = read();
		expect([full.task.subtasks.length, utf8Bytes(full)]).toEqual([kept, MAX_RESPONSE_BYTES]);

		await lengthenTitles(h, ids, 1);
		const over = read();
		expect(over.task.subtasks).toHaveLength(kept - 1);
		expect(over.truncationHint).toContain(`Showing ${kept - 1} of 90 subtasks`);
		expect(utf8Bytes(over)).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
	});

	it("get_overview holds a list that ends exactly on 20 KB of lists and not one byte past it", async () => {
		const h = await integrationsHarness();
		const ids: ID[] = [];
		for (let i = 0; i < 90; i++) ids.push((await h.app.categories.create(`${i} ${"n".repeat(300)}`)).id);
		const key = h.key();
		const read = () => expectOk(h.overview(key));
		const first = read();
		const kept = first.lists.length;

		await lengthenName(h, ids[0]!, OVERVIEW_LISTS_MAX_BYTES - utf8Bytes(first.lists));
		const full = read();
		expect([full.lists.length, utf8Bytes(full.lists)]).toEqual([kept, OVERVIEW_LISTS_MAX_BYTES]);

		await lengthenName(h, ids[0]!, 1);
		expect(read().lists).toHaveLength(kept - 1);
	});

	it("get_overview holds a tag that ends exactly on 32 KB and not one byte past it", async () => {
		const h = await integrationsHarness();
		const home = await h.app.categories.create("Home");
		for (let i = 0; i < 300; i++) await h.app.tags.create(`tag-${String(i).padStart(3, "0")}-${"t".repeat(50)}`);
		const key = h.key();
		const read = () => expectOk(h.overview(key));
		const first = read();
		const kept = first.tags.length;

		await lengthenName(h, home.id, MAX_RESPONSE_BYTES - utf8Bytes(first));
		const full = read();
		expect([full.tags.length, utf8Bytes(full)]).toEqual([kept, MAX_RESPONSE_BYTES]);

		await lengthenName(h, home.id, 1);
		const over = read();
		expect(over.tags).toHaveLength(kept - 1);
		expect(utf8Bytes(over)).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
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

describe("the read tools and a repeating task", () => {
	const NEVER = { kind: "never" } as const;
	const on = (date: string) => ({ kind: "date", date }) as const;

	it.each<[string, RepeatRule, string]>([
		["weekly", { freq: "weekly", interval: 1, weekdays: ["MO", "TH"], monthly: null, afterCompletion: false, time: null, tz: null }, "every Mon, Thu"],
		["yearly", { freq: "yearly", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null }, "yearly on Dec 24"],
	])("says of a %s one its repeat, moved or not", async (_name, rule, summary) => {
		const h = await integrationsHarness();
		const { task } = await h.app.tasks.create({ title: "Gym", scheduled: on("2026-12-24") });
		await h.app.recurrence.setRepeat(task.id, rule, NEVER);
		const key = h.key({ lists: "all" });
		const read = () => {
			const [item] = expectOk(h.findTasks(key, { detail: "detailed", limit: 10 })).items as TaskDetailedItem[];
			const { repeat } = expectOk(h.getTask(key, { task_id: task.id })).task;
			return { isRepeating: item!.isRepeating, repeatSummary: item!.repeatSummary, currentOccurrence: item!.currentOccurrence, schedule: item!.schedule, repeat };
		};

		expect(read()).toMatchObject({ isRepeating: true, repeatSummary: summary, currentOccurrence: "2026-12-24", schedule: on("2026-12-24"), repeat: { active: true, summary, currentOccurrence: "2026-12-24", movedFrom: null, end: NEVER } });

		await h.app.tasks.update(task.id, { scheduled: on("2026-12-26") });
		expect(read()).toMatchObject({ currentOccurrence: "2026-12-24", schedule: on("2026-12-26"), repeat: { movedFrom: on("2026-12-24") } });
	});
});
