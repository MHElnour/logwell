import { describe, expect, it } from "vitest";
import { findTasksTool, getOverviewTool } from "../../src/app/integrations/tools";
import { type ID, INBOX_ID } from "../../src/domain/types";
import type { JournalOp } from "../../src/persistence/journal";
import { makeTask } from "../persistence/fixtures";
import { expectOk, integrationsHarness, makeKey } from "../app/integrations-harness";
import { countBigPasses, measuredAsync, perfLog, tally, timeBoth } from "./measure";
import { LISTS, TASKS, taskId } from "./view-edit-fixture";

async function bigIntegrationsHarness() {
	const h = await integrationsHarness({ now: "2026-12-24T12:00:00.000Z" });
	const lists: ID[] = [];
	const sections: ID[] = [];
	for (let i = 0; i < LISTS; i++) {
		const list = await h.app.categories.create(`List ${i}`);
		lists.push(list.id);
		const sec = await h.app.sections.create(list.id, `Section ${i}`);
		sections.push(sec.id);
	}
	await h.app.tags.create("Work");
	await h.app.tags.create("Work/Urgent");
	await h.app.tags.create("Home");
	await h.app.tags.create("PrivateOnly");
	await h.app.tags.create("Unused");

	const today = h.app.queryContext().today;
	const data = h.store.data;
	const tasks = new Map(data.tasks);
	const ops: JournalOp[] = [];
	for (let i = 0; i < TASKS; i++) {
		const listIdx = i % LISTS;
		const categoryId = i % 2 === 0 ? INBOX_ID : lists[listIdx]!;
		const sectionId = categoryId === lists[1] && i % 20 === 1 ? sections[1]! : null;
		const tagKeys =
			categoryId === lists[9] && i % 50 === 9
				? ["privateonly"]
				: i % 25 === 0
					? ["work/urgent"]
					: i % 30 === 0
						? ["home"]
						: [];
		const status = i % 10 === 3 ? "completed" : "open";
		const t = makeTask(taskId(i + 1), {
			title: `Task ${i}`,
			sortKey: `V${((i * 7919) % TASKS).toString(36).padStart(4, "0")}`,
			categoryId,
			sectionId,
			tagKeys,
			scheduled: i % 20 === 0 ? { kind: "date", date: today } : null,
			status,
			completedAt: status === "completed" ? "2026-12-23T18:00:00.000Z" : null,
		});
		tasks.set(t.id, t);
		ops.push({ c: "tasks", id: t.id, v: t });
	}
	h.store.commit({ ...data, tasks }, ops);
	expect(h.app.store.state.tasks.size).toBe(TASKS);
	// Warm the index once (as opening the sidebar does).
	h.app.tasks.lists.openCount(INBOX_ID);
	return { h, lists, sections };
}

describe(`#282: integration reads at ${TASKS} tasks`, () => {
	it("runs overview, one list, one section, Today, Completed and one tag with no full pass and faster than a full scan, for all-lists and chosen-lists keys", async () => {
		const { h, lists } = await bigIntegrationsHarness();
		const keys = [
			{ label: "all-lists key", key: makeKey({ lists: "all" }) },
			{ label: "chosen-lists key", key: makeKey({ lists: [lists[1]!, lists[2]!] }) },
		];
		const queries: {
			name: string;
			run: (key: ReturnType<typeof makeKey>, useIndex: boolean) => unknown;
		}[] = [
			{ name: "overview", run: (key, useIndex) => expectOk(getOverviewTool(h.app, key, {}, { useIndex })) },
			{ name: "one list", run: (key, useIndex) => expectOk(findTasksTool(h.app, key, { list: "List 1" }, { useIndex })) },
			{ name: "one section", run: (key, useIndex) => expectOk(findTasksTool(h.app, key, { list: "List 1", section: "Section 1" }, { useIndex })) },
			{ name: "Today", run: (key, useIndex) => expectOk(findTasksTool(h.app, key, { view: "today" }, { useIndex })) },
			{ name: "Completed", run: (key, useIndex) => expectOk(findTasksTool(h.app, key, { view: "completed" }, { useIndex })) },
			{ name: "one tag", run: (key, useIndex) => expectOk(findTasksTool(h.app, key, { tag: "work" }, { useIndex })) },
		];

		for (const { label, key } of keys) {
			for (const q of queries) {
				const indexed = await countBigPasses(() => q.run(key, true));
				const reference = q.run(key, false);
				expect(indexed.passes, `${label} / ${q.name}: ${tally(indexed.passes)}`).toEqual([]);
				expect(indexed.result, `${label} / ${q.name}`).toEqual(reference);

				const times = timeBoth(
					() => q.run(key, true),
					() => q.run(key, false),
				);
				perfLog(`issue-282: ${label} ${q.name} at ${TASKS} tasks: ${times.small.toFixed(2)} ms indexed vs ${times.large.toFixed(2)} ms full scan`);
				expect(times.small, `${label} / ${q.name}: ${times.small.toFixed(2)} ms vs ${times.large.toFixed(2)} ms`).toBeLessThan(times.large);
			}
		}
	}, 120_000);
});

describe(`#282: integration changes at ${TASKS} tasks`, () => {
	it("creates and moves 300 tasks in one request with fewer full passes than one by one, and faster", async () => {
		const { h, lists } = await bigIntegrationsHarness();
		const { tasks } = h.app;
		const date = "2027-01-08";
		const titles = Array.from({ length: 300 }, (_, i) => `New task ${i}`);
		const create = async () => expectOk(await h.change("logwell_create_tasks", { tasks: titles.map((title) => ({ title, list: "List 1", scheduled: date })) }));
		const ids = ((await create()).created as { id: ID }[]).map((t) => t.id);
		expect(ids).toHaveLength(titles.length);

		const compare = async (name: string, together: () => Promise<unknown>, oneByOne: () => Promise<unknown>) => {
			const request = await measuredAsync(() => countBigPasses(together));
			const reference = await measuredAsync(() => countBigPasses(oneByOne));
			const [few, many] = [request.result.passes, reference.result.passes];
			perfLog(`issue-282: ${name} ${titles.length} at ${TASKS} tasks: ${request.ms.toFixed(1)} ms, ${few.length} full passes in one request vs ${reference.ms.toFixed(1)} ms, ${many.length} full passes one by one`);
			expect(few.length, `${name}: ${tally(few)} vs ${tally(many)}`).toBeLessThan(many.length);
			expect(request.ms, name).toBeLessThan(reference.ms);
		};
		await compare("create", create, async () => {
			for (const title of titles) await tasks.create({ title, categoryId: lists[1]!, scheduled: { kind: "date", date } });
		});
		await compare(
			"move",
			async () => {
				const { changed } = expectOk(await h.change("logwell_update_tasks", { changes: ids.map((task_id) => ({ task_id, list: "List 2" })) }));
				expect(changed).toBe(ids.length);
			},
			async () => {
				for (const id of ids) await tasks.update(id, { categoryId: lists[3]! });
			},
		);
	}, 120_000);
});
