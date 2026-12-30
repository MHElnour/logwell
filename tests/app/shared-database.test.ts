import { describe, expect, it } from "vitest";
import type { CpbaseStore } from "../../src/persistence/CpbaseStore";
import { collectionsOf, type DbData } from "../../src/persistence/schema";
import { readHeader } from "../../src/persistence/serializer";
import { load, makeTask } from "../persistence/fixtures";
import { type AppHarness, appHarness, otherDevice } from "./harness";

// Two devices that take turns on one database, driven through the services: what the first one finds after a long
// absence is an ordinary update, not a loss, although its last revision left the file's history. An edit the other
// one never saw is kept as a copy, whatever kind of edit it is (issue 315).

const DAY_MS = 24 * 60 * 60 * 1000;
const told = (h: AppHarness): string[] => h.events.map((e) => e.type).filter((t) => t === "conflict" || t === "lost-revision");

type Ids = Record<"call" | "milk" | "old", string>;

/** The first device works on a database, then a second one goes on from what it saved. */
async function twoTurns(before?: (a: AppHarness, ids: Ids) => Promise<unknown>): Promise<{ a: AppHarness; b: AppHarness; ids: Ids }> {
	const a = await appHarness();
	const create = async (title: string): Promise<string> => (await a.app.tasks.create({ title })).task.id;
	const old = await create("Old");
	await a.app.tags.create("home");
	const list = await a.app.categories.create("Work");
	await a.app.sections.create(list.id, "Today");
	const habit = await a.app.habits.create({
		name: "Read",
		icon: null,
		color: null,
		timeOfDay: "anytime",
		reminder: null,
		goal: { type: "binary", target: 1, unit: null, period: "day" },
		schedule: { kind: "daily" },
	});
	await a.saveNow();
	a.clock.advance(3 * DAY_MS);
	const call = await create("Call the bank");
	const milk = await create("Buy milk");
	await a.app.habits.toggle(habit.id, "2026-10-04", true);
	await a.app.tags.create("last");
	await a.app.sections.create((await a.app.categories.create("Last")).id, "First");
	await a.app.sections.create(list.id, "Last");
	await before?.(a, { call, milk, old });
	await a.saveNow();
	const b = await otherDevice(a, "d-e");
	b.clock.advance(DAY_MS);
	return { a, b, ids: { call, milk, old } };
}

/** Sixty more saves on `h`, some minutes apart. */
async function sixtySaves(h: AppHarness): Promise<void> {
	for (let i = 0; i < 60; i++) {
		h.clock.advance(5 * 60_000);
		await h.app.tasks.create({ title: `Later ${i}` });
		await h.saveNow();
	}
}

interface Absence {
	name: string;
	/** Done here, and seen by both. */
	before?: (a: AppHarness, ids: Ids) => Promise<unknown>;
	act: (b: AppHarness, ids: Ids) => Promise<unknown>;
}

const ABSENCES: Absence[] = [
	{
		name: "edits, completes, trashes and restores",
		act: async (b, { call, milk, old }) => {
			await b.app.tasks.update(call, { title: "Call the bank again" });
			await b.app.tasks.complete(milk);
			await b.app.tasks.restore((await b.app.tasks.delete(old)).batchId);
			await b.app.tasks.delete(call);
		},
	},
	{
		name: "undoes what it did",
		act: async (b, { call }) => {
			await b.app.tasks.update(call, { title: "Mistake" });
			await b.saveNow();
			await b.app.store.undo();
		},
	},
	{
		name: "deletes an old tag, list, section and task for good",
		act: async (b, { old }) => {
			await b.app.tags.delete("home");
			await b.app.categories.delete(b.app.categories.list().find((c) => c.name === "Work")!.id);
			await b.app.tasks.purge((await b.app.tasks.delete(old)).batchId);
		},
	},
	{
		name: "trashes a task whose entry then expires",
		act: async (b, { old }) => {
			await b.app.tasks.delete(old);
			b.clock.advance(31 * DAY_MS);
			expect(await b.app.tasks.purgeExpired()).toBe(1);
		},
	},
	{
		name: "takes back a day done of a repeating task",
		before: async (a, { old }) => {
			await a.app.tasks.update(old, { scheduled: { kind: "date", date: "2026-10-04" } });
			await a.app.recurrence.setRepeat(old, { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null });
			await a.app.recurrence.complete(old);
		},
		act: async (b, { old }) => b.app.tasks.reopen([...b.store.data.tasks.values()].find((t) => t.repeatOf?.taskId === old)!.id),
	},
	{
		name: "deletes for good a task of the first one's last hour",
		act: async (b, { milk }) => b.app.tasks.purge((await b.app.tasks.delete(milk)).batchId),
	},
	{
		name: "renames a tag, and deletes a list and a section, that the first one made last",
		act: async (b) => {
			await b.app.tags.edit("last", { name: "renamed", parentKey: null, color: null });
			await b.app.sections.delete([...b.store.data.sections.values()].find((x) => x.name === "Last")!.id);
			await b.app.categories.delete(b.app.categories.list().find((c) => c.name === "Last")!.id);
		},
	},
];

interface Unseen {
	name: string;
	/** Done here, and seen by both. */
	before?: (a: AppHarness, ids: Ids) => Promise<unknown>;
	edit: (a: AppHarness, ids: Ids) => Promise<unknown>;
	there?: (b: AppHarness, ids: Ids) => Promise<unknown>;
	kept: (copy: DbData, ids: Ids) => boolean;
}

/** Edits here that the other device never saw. The time of a record says nothing about most of them. */
const UNSEEN: Unseen[] = [
	{
		name: "a task renamed here, and changed later there",
		edit: (a, { call }) => a.app.tasks.update(call, { title: "Call the bank today" }),
		there: (b, { call }) => b.app.tasks.update(call, { urgent: true }),
		kept: (copy, { call }) => copy.tasks.get(call)?.title === "Call the bank today",
	},
	{
		name: "imported tasks from long ago",
		edit: async (a) => {
			const { tasks, ...rest } = collectionsOf(a.store.data);
			await a.store.replaceAll({ ...rest, tasks: new Map([...tasks, ["imported", makeTask("imported", { modifiedAt: "2020-01-01T10:00:00.000Z" })]]) }, "pre-import");
		},
		kept: (copy) => copy.tasks.has("imported"),
	},
	{
		name: "a restored snapshot",
		edit: async (a) => a.store.restoreSnapshot((await a.store.listSnapshots()).at(-1)!.path),
		kept: (copy, { call }) => !copy.tasks.has(call),
	},
	{
		name: "a task restored from the Trash",
		before: (a, { milk }) => a.app.tasks.delete(milk),
		edit: (a) => a.app.tasks.restore([...a.store.data.trash.keys()][0]!),
		kept: (copy, { milk }) => copy.tasks.has(milk),
	},
	{ name: "a deleted tag", edit: (a) => a.app.tags.delete("home"), kept: (copy) => !copy.tags.has("home") },
	{
		name: "a task deleted for good",
		edit: async (a, { old }) => a.app.tasks.purge((await a.app.tasks.delete(old)).batchId),
		kept: (copy, { old }) => !copy.tasks.has(old) && copy.trash.size === 0,
	},
	{
		name: "an undone edit",
		before: (a, { call }) => a.app.tasks.update(call, { title: "Mistake" }),
		edit: (a) => a.app.store.undo(),
		kept: (copy, { call }) => copy.tasks.get(call)?.title === "Call the bank",
	},
];

/** What the other device saved reaches this one, open or closed. */
async function arrive(a: AppHarness, b: AppHarness, open: boolean): Promise<CpbaseStore> {
	if (!open) await a.store.close();
	a.clock.set(b.clock.now().toISOString());
	a.events.length = 0;
	a.fs.files.set(a.dbPath, b.dbText());
	const store = open ? a.store : a.newStore();
	await (open ? store.handleExternalChange() : store.open());
	expect(store.data.meta.revision).toBe(readHeader(b.dbText())?.revision);
	return store;
}

const STATES = [
	{ open: true, state: "open" },
	{ open: false, state: "closed" },
];

describe("a long absence from a shared database", () => {
	it.each(ABSENCES.flatMap((row) => STATES.map((s) => ({ ...row, ...s }))))("#315: another device $name in more than 50 saves, Logwell $state here: no notice", async ({ before, act, open }) => {
		const { a, b, ids } = await twoTurns(before);
		const mine = a.store.data.meta.revision;
		await act(b, ids);
		await sixtySaves(b);
		expect(readHeader(b.dbText())?.history).not.toContain(mine);
		const store = await arrive(a, b, open);
		expect(told(a)).toEqual([]);
		expect(await store.listConflicts()).toEqual([]);
	});

	it.each(UNSEEN.flatMap((row) => STATES.map((s) => ({ ...row, ...s }))))("#315: $name, never seen by another device that saves 60 times, Logwell $state here: one copy, told once", async ({ before, edit, there, kept, open }) => {
		const { a, b, ids } = await twoTurns(before);
		a.clock.advance(60_000);
		await edit(a, ids);
		await a.saveNow();
		await there?.(b, ids);
		await sixtySaves(b);
		const store = await arrive(a, b, open);
		expect(told(a)).toHaveLength(1);
		const copies = await store.listConflicts();
		expect(copies).toHaveLength(1);
		expect(kept(load(a.fs.files.get(copies[0]!.path)!), ids)).toBe(true);
		await store.close();
		a.events.length = 0;
		await a.newStore().open();
		expect(told(a)).toEqual([]);
	});

	it.each(STATES)("#315: after Keep theirs, what the other device deletes of its own work is no loss here, Logwell $state", async ({ open }) => {
		// Both start from a database that neither has saved in.
		const a = await appHarness();
		const b = await otherDevice(a, "d-e");
		await a.app.tasks.create({ title: "Only here" });
		await a.saveNow();
		const { id } = (await b.app.tasks.create({ title: "Only there" })).task;
		await b.saveNow();
		let store = await arrive(a, b, true);
		expect(told(a)).toHaveLength(1);
		await store.resolveConflict((await store.listConflicts())[0]!.path);
		await b.app.tasks.purge((await b.app.tasks.delete(id)).batchId);
		await sixtySaves(b);
		store = await arrive(a, b, open);
		expect(told(a)).toEqual([]);
		expect(await store.listConflicts()).toEqual([]);
	});
});
