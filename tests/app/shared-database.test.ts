import { describe, expect, it } from "vitest";
import { readHeader } from "../../src/persistence/serializer";
import { type AppHarness, appHarness, otherDevice } from "./harness";

// Two devices that take turns on one database, driven through the services: what the first one finds after a long
// absence is an ordinary update, not a loss, although its last revision left the file's history (issue 315).

const DAY_MS = 24 * 60 * 60 * 1000;
const told = (h: AppHarness): string[] => h.events.map((e) => e.type).filter((t) => t === "conflict" || t === "lost-revision");

/** The first device works on a database, then a second one goes on from what it saved. */
async function twoTurns(): Promise<{ a: AppHarness; b: AppHarness; ids: Record<"call" | "milk" | "old", string> }> {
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
	act: (b: AppHarness, ids: Record<"call" | "milk" | "old", string>) => Promise<unknown>;
	copies?: number;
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
		// It cannot be told from a task the other device never saw, so a copy is kept.
		name: "deletes for good a task of the first one's last hour",
		act: async (b, { milk }) => b.app.tasks.purge((await b.app.tasks.delete(milk)).batchId),
		copies: 1,
	},
];

describe("a long absence from a shared database", () => {
	it.each(ABSENCES.flatMap((row) => [true, false].map((open) => ({ ...row, open, state: open ? "open" : "closed", copies: row.copies ?? 0 }))))(
		"#315: another device $name in more than 50 saves, Logwell $state here: $copies copies",
		async ({ act, open, copies }) => {
			const { a, b, ids } = await twoTurns();
			const mine = a.store.data.meta.revision;
			if (!open) await a.store.close();
			await act(b, ids);
			await sixtySaves(b);
			expect(readHeader(b.dbText())?.history).not.toContain(mine);
			a.clock.set(b.clock.now().toISOString());
			a.events.length = 0;
			a.fs.files.set(a.dbPath, b.dbText());
			const store = open ? a.store : a.newStore();
			await (open ? store.handleExternalChange() : store.open());
			expect(store.data.meta.revision).toBe(readHeader(b.dbText())?.revision);
			expect(told(a)).toHaveLength(copies);
			expect(await store.listConflicts()).toHaveLength(copies);
		},
	);
});
