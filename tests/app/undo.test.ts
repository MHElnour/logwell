import { describe, expect, it } from "vitest";
import { appHarness, expectDomainError, makeReadOnly } from "./harness";
import type { AppStore, RunOptions } from "../../src/app/store";
import { type Change, Tx } from "../../src/app/tx";
import { COLLECTIONS } from "../../src/persistence/schema";
import { parseJournal } from "../../src/persistence/journal";
import { JOURNAL_PATH, makeCalendarLink, makeTask } from "../persistence/fixtures";
import { CREATE_TAG_LABEL, EDIT_TAG_LABEL, TagService } from "../../src/app/CategoryService";
import { linkedList, oneSyncedTask, type SyncHarness, syncHarness, syncTwice } from "./sync-harness";
import { INBOX_ID, syncLinkId } from "../../src/domain/types";
import { rule } from "../domain/recurrence-fixtures";

// A refusal while read-only keeps the undo entry; a conflict drops it, since the
// record can never match again, and the next undo takes the one before it.

describe("#14: a refused undo and its entry", () => {
	it("keeps the entry when the database is read-only, however often Undo is pressed", async () => {
		const h = await appHarness();
		await h.app.tasks.create({ title: "Call the bank" });
		await makeReadOnly(h);
		const store = h.app.store;
		await expect(store.undo()).rejects.toMatchObject({ code: "ReadOnly" });
		await expect(store.undo()).rejects.toMatchObject({ code: "ReadOnly" });
		expect(store.canUndo).toBe(true);
		expect(store.undoLabel).toBe("Create task");
	});

	it("keeps the entry when a notice's Undo is refused while read-only", async () => {
		const h = await appHarness();
		const store = h.app.store;
		const mark = store.undoMark();
		await h.app.tasks.create({ title: "Call the bank" });
		const undo = store.undoFor(mark, "Create task");
		await makeReadOnly(h);
		await expect(undo()).rejects.toMatchObject({ code: "ReadOnly" });
		expect(store.canUndo).toBe(true);
		expect(store.undoLabel).toBe("Create task");
	});

	it("resolves null for an empty history, also while read-only", async () => {
		const h = await appHarness();
		await makeReadOnly(h);
		await expect(h.app.store.undo()).resolves.toBeNull();
	});

	it("drops the entry on a conflict, so the next undo takes the one before it", async () => {
		const h = await appHarness();
		const store = h.app.store;
		const { task } = await h.app.tasks.create({ title: "Call the bank" });
		await h.app.tasks.update(task.id, { title: "Call the bank today" });
		// A write that is not a user action (no undo entry) replaces the record.
		await store.run(
			"Maintenance",
			(tx) => {
				const t = tx.get("tasks", task.id)!;
				tx.put("tasks", { ...t, title: "Changed outside" });
			},
			{ undoable: false },
		);
		await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict" });
		expect(store.state.tasks.get(task.id)?.title).toBe("Changed outside");
		expect(store.undoLabel).toBe("Create task");
	});
});

describe("#39: a notice's Undo targets its own write", () => {
	// The Undo button of a notice undoes exactly the write it was shown for, never a newer
	// write that happens to run under the same store label.

	const CONFLICT = 'Cannot undo "Edit task": other changes were made since.';
	const UNBOUND = 'Cannot undo "Edit task": this change can no longer be undone here.';

	/** What a notice does: take the mark right before the write, bind its Undo right after. */
	async function noticeFor(store: AppStore, label: string, write: () => Promise<unknown>): Promise<() => Promise<boolean>> {
		const mark = store.undoMark();
		await write();
		return store.undoFor(mark, label);
	}

	async function twoTasks() {
		const h = await appHarness();
		const a = (await h.app.tasks.create({ title: "Call the bank" })).task;
		const b = (await h.app.tasks.create({ title: "Water the plants" })).task;
		const title = (id: string) => h.app.store.state.tasks.get(id)?.title;
		return { h, store: h.app.store, a, b, title };
	}

	it("refuses the first notice once a newer write ran under the same label, and undoes the newer one from its own notice", async () => {
		const { h, store, a, b, title } = await twoTasks();
		const undoFirst = await noticeFor(store, "Edit task", () => h.app.tasks.update(a.id, { title: "Call the bank today" }));
		const undoSecond = await noticeFor(store, "Edit task", () => h.app.tasks.update(b.id, { title: "Water the herbs" }));

		await expect(undoFirst()).rejects.toMatchObject({ code: "UndoConflict", message: CONFLICT });
		expect(title(a.id)).toBe("Call the bank today");
		expect(title(b.id)).toBe("Water the herbs");

		await expect(undoSecond()).resolves.toBe(true);
		expect(title(b.id)).toBe("Water the plants");
		expect(title(a.id)).toBe("Call the bank today");
	});

	it("checks inside the queue: an Undo queued behind a same-label command does not revert that command", async () => {
		const { h, store, a, b, title } = await twoTasks();
		const undoFirst = await noticeFor(store, "Edit task", () => h.app.tasks.update(a.id, { title: "Call the bank today" }));
		// The second write is queued, not yet run, when the Undo is pressed.
		const second = h.app.tasks.update(b.id, { title: "Water the herbs" });
		const undo = undoFirst();
		await second;
		await expect(undo).rejects.toMatchObject({ code: "UndoConflict" });
		expect(title(a.id)).toBe("Call the bank today");
		expect(title(b.id)).toBe("Water the herbs");
	});

	it("refuses when a same-label write ran between the write and its notice", async () => {
		const { h, store, a, b, title } = await twoTasks();
		const mark = store.undoMark();
		const first = h.app.tasks.update(a.id, { title: "Call the bank today" });
		const second = h.app.tasks.update(b.id, { title: "Water the herbs" });
		await Promise.all([first, second]);
		// The first write's notice shows only now, after the second write ran: two writes under its label.
		await expect(store.undoFor(mark, "Edit task")()).rejects.toMatchObject({ code: "UndoConflict", message: UNBOUND });
		expect(title(a.id)).toBe("Call the bank today");
		expect(title(b.id)).toBe("Water the herbs");
	});

	it("says the change can no longer be undone once its entry left the history (global Undo, reload)", async () => {
		const { h, store, a, title } = await twoTasks();
		const undoEdit = await noticeFor(store, "Edit task", () => h.app.tasks.update(a.id, { title: "Call the bank today" }));
		await store.undo();
		await expect(undoEdit()).rejects.toMatchObject({ code: "UndoConflict", message: UNBOUND });
		expect(title(a.id)).toBe("Call the bank");

		const undoAgain = await noticeFor(store, "Edit task", () => h.app.tasks.update(a.id, { title: "Call the bank now" }));
		store.notifyReloaded();
		await expect(undoAgain()).rejects.toMatchObject({ code: "UndoConflict", message: UNBOUND });
		expect(title(a.id)).toBe("Call the bank now");
	});

	it("a write under another label between the mark and the write does not stop the Undo", async () => {
		const { h, store, a, b, title } = await twoTasks();
		const mark = store.undoMark();
		// The write waits (for example behind a running sync) while another change is made.
		await h.app.tasks.delete(b.id);
		await h.app.tasks.update(a.id, { title: "Call the bank today" });
		await expect(store.undoFor(mark, "Edit task")()).resolves.toBe(true);
		expect(title(a.id)).toBe("Call the bank");
		expect(title(b.id)).toBeUndefined();
	});

	it("counts a same-label write that was already undone: the notice binds nothing", async () => {
		const { h, store, a, b, title } = await twoTasks();
		const mark = store.undoMark();
		await h.app.tasks.update(a.id, { title: "Call the bank today" });
		await store.undo();
		await h.app.tasks.update(b.id, { title: "Water the herbs" });
		await expect(store.undoFor(mark, "Edit task")()).rejects.toMatchObject({ code: "UndoConflict", message: UNBOUND });
		expect(title(a.id)).toBe("Call the bank");
		expect(title(b.id)).toBe("Water the herbs");
	});

	it("binds nothing when the mark is older than the remembered writes", async () => {
		const { h, store, a, title } = await twoTasks();
		const mark = store.undoMark();
		for (let i = 0; i < 50; i++) await h.app.tasks.create({ title: `Errand ${i}` });
		await h.app.tasks.update(a.id, { title: "Call the bank today" });
		await expect(store.undoFor(mark, "Edit task")()).rejects.toMatchObject({ code: "UndoConflict", message: UNBOUND });
		expect(title(a.id)).toBe("Call the bank today");
	});
});

// The sync calls `tx.finish()` inside its command to learn whether the pull wrote anything. That call must
// have no side effects: the base state, later writes and the store's own commit are unchanged by it.

describe("Tx.finish is pure", () => {
	it("returns the same result twice and leaves the base untouched", async () => {
		const h = await appHarness();
		const base = h.app.store.state;
		const tx = new Tx(base, "2026-10-01T10:00:00.000Z");
		tx.put("tasks", makeTask("t1"));
		const a = tx.finish();
		const b = tx.finish();
		expect(b.ops).toEqual(a.ops);
		expect(b.changes).toEqual(a.changes);
		expect(base.tasks.has("t1")).toBe(false);
		// Writes after it still count.
		tx.put("tasks", makeTask("t2"));
		expect(tx.finish().ops.map((o) => o.id).sort()).toEqual(["t1", "t2"]);
	});

	it("does not change what the store commits, undoes or emits", async () => {
		const run = async (peek: boolean) => {
			const h = await appHarness();
			const events: (readonly Change[] | undefined)[] = [];
			h.app.store.bus.on("changed", (e) => events.push(e.changes));
			await h.app.store.run("Probe", (tx) => {
				tx.put("tasks", makeTask("t1"));
				if (peek) expect(tx.finish().ops).toHaveLength(1);
				tx.put("tasks", makeTask("t2", { title: "Second" }));
			});
			return { tasks: [...h.app.store.state.tasks.keys()].sort(), undo: h.app.store.undoLabel, events: events.map((c) => c?.map((x) => x.id).sort()) };
		};
		expect(await run(true)).toEqual(await run(false));
	});
});

describe("the reference guard", () => {
	// The store's Undo refuses to remove a tag that a task or a trashed task holds after the write being undone, when the
	// key came there through a write that is not an undo step. Checked on the state after the revert, so the write's own
	// tasks (restored to their old keys, or removed with it) never count.

	async function renamedParent() {
		const h = await appHarness();
		await h.app.tags.create("Home/Child1");
		await h.app.tags.create("Home");
		const mark = h.app.store.undoMark();
		await h.app.tags.edit("home", { name: "House", parentKey: null, color: null });
		return { h, mark };
	}

	describe("Undo reference guard", () => {
		it("refuses when a task got a moved child key outside the undo history", async () => {
			const { h, mark } = await renamedParent();
			const store = h.app.store;
			await store.run("Outside", (tx) => tx.put("tasks", makeTask("t-out", { tagKeys: ["house/child1"] })), { undoable: false });
			const state = store.state;
			await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Edit tag": a task now uses this tag.' });
			expect(store.state).toBe(state);
			// The entry is gone: the notice's Undo can no longer undo it.
			await expect(store.undoFor(mark, EDIT_TAG_LABEL)()).rejects.toMatchObject({
				code: "UndoConflict",
				message: 'Cannot undo "Edit tag": this change can no longer be undone here.',
			});
		});

		it("the notice's Undo surfaces the same refusal", async () => {
			const { h, mark } = await renamedParent();
			const store = h.app.store;
			const undo = store.undoFor(mark, EDIT_TAG_LABEL);
			await store.run("Outside", (tx) => tx.put("tasks", makeTask("t-out", { tagKeys: ["house"] })), { undoable: false });
			await expect(undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Edit tag": a task now uses this tag.' });
			expect(store.state.tags.has("house")).toBe(true);
		});

		it("refuses when a trashed task holds the key", async () => {
			const { h } = await renamedParent();
			const store = h.app.store;
			await store.run(
				"Outside",
				(tx) => tx.put("trash", { batchId: "b-out", deletedAt: tx.now, tasks: [makeTask("t-trash", { tagKeys: ["house/child1"] })] }),
				{ undoable: false },
			);
			await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Edit tag": a task now uses this tag.' });
			expect(store.state.tags.has("house/child1")).toBe(true);
		});

		it("the write's own rekeyed tasks do not count", async () => {
			const h = await appHarness();
			await h.app.tags.create("Calls");
			const { task } = await h.app.tasks.create({ title: "Ring mum", tagKeys: ["calls"] });
			await h.app.tasks.delete((await h.app.tasks.create({ title: "Old call", tagKeys: ["calls"] })).task.id);
			await h.app.tags.edit("calls", { name: "Phone", parentKey: null, color: null });
			expect(await h.app.store.undo()).toBe(EDIT_TAG_LABEL);
			expect(h.app.store.state.tasks.get(task.id)!.tagKeys).toEqual(["calls"]);
			expect(h.app.store.state.tags.has("phone")).toBe(false);
		});
	});
});

/** A linked list "Work", for the Undo tests after a pull. */
async function setup(): Promise<SyncHarness & { listId: string; projectId: string }> {
	const s = await syncHarness();
	const { listId, projectId } = await linkedList(s);
	return Object.assign(s, { listId, projectId });
}

describe("after a pull that uses the tag", () => {
	// An Undo never leaves a task holding a tag key with no tag. A
	// TickTick pull is not an undo step, so a task it brings in may use a tag that a later Undo would remove: that Undo is
	// refused, nothing changes, and the entry is dropped, so the next Undo takes the one below.

	async function pullTask(s: SyncHarness & { projectId: string }, title: string, tags: string[]): Promise<void> {
		s.tick();
		s.tt.add(s.projectId, { title, tags });
		const r = await s.sync.sync();
		if (!r.ok) throw new Error("sync failed");
		expect(s.task(title).tagKeys).toEqual(tags);
	}

	describe("Undo after a pull that uses the tag", () => {
		it("a rename's Undo is refused when a pulled task uses the new name; nothing changes and the entry below is next", async () => {
			const s = await setup();
			const store = s.h.app.store;
			await s.h.app.tags.create("Calls");
			await s.h.app.tasks.create({ title: "Ring mum", categoryId: s.listId, tagKeys: ["calls"] });
			await s.sync.sync();
			// An unrelated write right below the edit, which the rename and the syncs do not touch.
			const errands = await s.h.app.categories.create("Errands");
			const below = store.undoLabel;
			expect(below).toBe("Create list");
			await s.h.app.tags.edit("calls", { name: "Phone", parentKey: null, color: null });
			await s.sync.sync();
			await pullTask(s, "Call the bank", ["phone"]);
			const state = store.state;
			await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Edit tag": a task now uses this tag.' });
			expect(store.state).toBe(state);
			expect(store.undoLabel).toBe(below);
			expect(await store.undo()).toBe(below);
			expect(store.state.categories.has(errands.id)).toBe(false);
			expect(store.state.tags.has("phone")).toBe(true);
		});

		it("a New tag's Undo is refused when a pulled task uses it; the tag keeps its color", async () => {
			const s = await setup();
			await s.h.app.tags.add("Phone", null, "red");
			await pullTask(s, "Call the bank", ["phone"]);
			await expect(s.h.app.store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Create tag": a task now uses this tag.' });
			expect(s.h.app.store.state.tags.get("phone")?.color).toBe("red");
		});

		it("a Create task with a new tag: refused when a pulled task uses the tag, undone when none does", async () => {
			const s = await setup();
			await s.h.app.tasks.create({ title: "Ring mum", categoryId: s.listId, newTags: ["Phone"] });
			await pullTask(s, "Call the bank", ["phone"]);
			await expect(s.h.app.store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Create task": a task now uses this tag.' });
			expect(s.task("Ring mum").tagKeys).toEqual(["phone"]);

			const t = await setup();
			await t.h.app.tasks.create({ title: "Ring mum", newTags: ["Phone"] });
			expect(await t.h.app.store.undo()).toBe("Create task");
			expect(t.h.app.store.state.tags.has("phone")).toBe(false);
			expect(t.tasks("Ring mum")).toEqual([]);
		});

		it("a pulled task with another tag does not stop the rename's Undo", async () => {
			const s = await setup();
			await s.h.app.tags.create("Calls");
			await s.h.app.tasks.create({ title: "Ring mum", categoryId: s.listId, tagKeys: ["calls"] });
			await s.sync.sync();
			await s.h.app.tags.edit("calls", { name: "Phone", parentKey: null, color: null });
			await s.sync.sync();
			await pullTask(s, "Water plants", ["garden"]);
			expect(await s.h.app.store.undo()).toBe("Edit tag");
			expect(s.h.app.store.state.tags.has("calls")).toBe(true);
			expect(s.h.app.store.state.tags.has("phone")).toBe(false);
			expect(s.task("Ring mum").tagKeys).toEqual(["calls"]);
		});
	});
});

describe("after a pull that nests a tag", () => {
	// An Undo never leaves a tag under a parent tag that no longer exists. A
	// TickTick pull is not an undo step, so it may nest a new tag under a parent that a later Undo would remove: that Undo
	// is refused and nothing changes.

	/** Pulls a TickTick task tagged "errands", a TickTick tag nested under "home", so Logwell nests it as `home/errands`. */
	async function pullErrandsUnderHome(s: SyncHarness & { projectId: string }): Promise<void> {
		s.tick();
		s.tt.addTag("errands", "Errands", "home");
		s.tt.add(s.projectId, { title: "Buy stamps", tags: ["errands"] });
		const r = await s.sync.sync();
		if (!r.ok) throw new Error("sync failed");
		expect(s.task("Buy stamps").tagKeys).toEqual(["home/errands"]);
	}

	describe("Undo after a pull that nests a tag under the new parent", () => {
		it("a New tag's Undo is refused while a pulled tag sits under it", async () => {
			const s = await setup();
			const store = s.h.app.store;
			const mark = store.undoMark();
			await s.h.app.tags.add("Home", null, "red");
			await s.sync.sync();
			await pullErrandsUnderHome(s);
			const state = store.state;
			await expect(store.undoFor(mark, CREATE_TAG_LABEL)()).rejects.toMatchObject({
				code: "UndoConflict",
				message: 'Cannot undo "Create tag": a tag now sits under this tag.',
			});
			expect(store.state).toBe(state);
			expect([...store.state.tags.keys()].sort()).toEqual(["home", "home/errands"]);
		});

		it("a Create task that made a parent and child tag: its Undo is refused while a pulled tag sits under the parent", async () => {
			const s = await setup();
			const store = s.h.app.store;
			await s.h.app.tasks.create({ title: "Ring mum", categoryId: s.listId, newTags: ["Home/Calls"] });
			await s.sync.sync();
			await pullErrandsUnderHome(s);
			const state = store.state;
			await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Create task": a tag now sits under this tag.' });
			expect(store.state).toBe(state);
			expect([...store.state.tags.keys()].sort()).toEqual(["home", "home/calls", "home/errands"]);
		});
	});
});

describe("after a pull that uses the list or section", () => {
	// An Undo never leaves a task in a list or section that is gone, nor a section in a removed list. A task or section a
	// TickTick pull brings in is not an undo step: the Undo of the list or section it landed in is refused, nothing
	// changes, and the next Undo takes the entry below. A list link the sync wrote is no reason to refuse: the next sync
	// drops a link whose list is gone.

	async function pull(s: SyncHarness): Promise<void> {
		s.tick();
		const r = await s.sync.sync();
		if (!r.ok) throw new Error("sync failed");
	}

	/** A new list "Errands" linked to its own project, its "Create list" on top of the undo history. */
	async function newList(s: SyncHarness): Promise<{ listId: string; projectId: string }> {
		const linked = await linkedList(s, "Errands");
		expect(s.h.app.store.undoLabel).toBe("Create list");
		return linked;
	}

	/** A new section "Planning" in the linked list "Work", its "Create section" on top of the undo history. */
	async function newSection(s: SyncHarness & { listId: string }): Promise<string> {
		const section = await s.h.app.sections.create(s.listId, "Planning");
		expect(s.h.app.store.undoLabel).toBe("Create section");
		return section.id;
	}

	it.each([
		{
			name: "a pulled task in the new list refuses its Create list",
			label: "Create list",
			problem: "a task now uses this list.",
			arrange: async (s: SyncHarness & { listId: string; projectId: string }) => {
				const { listId, projectId } = await newList(s);
				s.tt.add(projectId, { title: "Buy stamps" });
				await pull(s);
				expect(s.task("Buy stamps").categoryId).toBe(listId);
			},
		},
		{
			name: "a pulled section in the new list refuses its Create list",
			label: "Create list",
			problem: "a section now sits in this list.",
			arrange: async (s: SyncHarness & { listId: string; projectId: string }) => {
				const { listId, projectId } = await newList(s);
				s.tt.addColumn(projectId, "Later");
				await pull(s);
				expect(s.h.app.sections.inList(listId).map((x) => x.name)).toEqual(["Later"]);
			},
		},
		{
			name: "a pulled task in the new section refuses its Create section",
			label: "Create section",
			problem: "a task now uses this section.",
			arrange: async (s: SyncHarness & { listId: string; projectId: string }) => {
				const sectionId = await newSection(s);
				const column = s.tt.addColumn(s.projectId, "Planning");
				s.tt.add(s.projectId, { title: "Draft the plan", columnId: column.id });
				await pull(s);
				expect(s.task("Draft the plan").sectionId).toBe(sectionId);
			},
		},
	])("#72: $name; nothing changes and the entry below is next", async ({ label, problem, arrange }) => {
		const s = await setup();
		const store = s.h.app.store;
		const below = store.undoLabel;
		await arrange(s);
		const state = store.state;
		await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: `Cannot undo "${label}": ${problem}` });
		expect(store.state).toBe(state);
		expect(store.undoLabel).toBe(below);
	});

	it("#72: a task the pull moved to the Trash does not refuse the Create list; restored, it goes to Inbox", async () => {
		const s = await setup();
		const { listId } = await newList(s);
		await s.h.app.store.run("Outside", (tx) => tx.put("trash", { batchId: "b-out", deletedAt: tx.now, tasks: [makeTask("t-trash", { categoryId: listId })] }), { undoable: false });
		expect(await s.h.app.store.undo()).toBe("Create list");
		expect(s.h.app.store.state.categories.has(listId)).toBe(false);
		await s.h.app.tasks.restore("b-out");
		expect(s.h.app.store.state.tasks.get("t-trash")?.categoryId).toBe(INBOX_ID);
	});

	it("#72: with nothing pulled into it, a synced list's Create list is undone and the next sync drops its link", async () => {
		const s = await setup();
		const { listId } = await newList(s);
		expect(await s.h.app.store.undo()).toBe("Create list");
		expect(s.h.app.store.state.categories.has(listId)).toBe(false);
		await pull(s);
		expect(s.h.app.store.state.syncLinks.has(syncLinkId("list", listId))).toBe(false);
	});
});

describe("after a pull that adds a subtask", () => {
	// An Undo never leaves a subtask under a task that is gone. A subtask a TickTick pull adds is not an undo step: the
	// Undo of its parent's Create task is refused, nothing changes, and the next Undo takes the entry below.

	it("#215: a pulled subtask refuses its parent's Create task; nothing changes and the entry below is next", async () => {
		const s = await oneSyncedTask("Call the bank");
		const store = s.h.app.store;
		expect(store.undoLabel).toBe("Create task");
		s.tt.add(s.projectId, { title: "Find the account number", parentId: s.ttId });
		s.tick();
		const r = await s.sync.sync();
		if (!r.ok) throw new Error("sync failed");
		expect(s.task("Find the account number").parentId).toBe(s.id);
		const state = store.state;
		await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: 'Cannot undo "Create task": a task now has this task as its parent.' });
		expect(store.state).toBe(state);
		expect(store.undoLabel).toBe("Create list");
	});
});

describe("after a pull that moves a parent to the Trash", () => {
	// An Undo never brings back a subtask under a task that is gone. A TickTick pull is not an undo step: when it moves the
	// parent of a deleted subtask to the Trash, the Undo of that delete is refused, nothing changes, and the next Undo
	// takes the entry below. The subtask stays in the Trash, and restoring it from there makes it a top-level task.

	it("#215: a parent the pull moved to the Trash refuses its deleted subtask's Undo; restored from the Trash, the subtask is top-level", async () => {
		const s = await oneSyncedTask("Call the bank");
		const store = s.h.app.store;
		// A second synced task in the list, so the pull moves the parent to the Trash without asking.
		await s.h.app.tasks.create({ title: "Pay the rent", categoryId: s.listId });
		await s.sync.sync();
		s.tick();
		const { task: sub } = await s.h.app.tasks.create({ title: "Find the account number", parentId: s.id });
		const entry = await s.h.app.tasks.delete(sub.id);
		expect(store.undoLabel).toBe("Delete task");
		s.tt.remove(s.ttId);
		const r = await syncTwice(s);
		if (!r.ok) throw new Error("sync failed");
		expect(store.state.tasks.has(s.id)).toBe(false);
		const state = store.state;
		await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict", message: `Cannot undo "Delete task": a task's parent is gone or is not a top-level task.` });
		expect(store.state).toBe(state);
		expect(store.undoLabel).toBe("Create task");
		await s.h.app.tasks.restore(entry.batchId);
		expect(store.state.tasks.get(sub.id)?.parentId).toBeNull();
	});
});

describe("#37: a command that keeps its calendar links out of the Undo", () => {
	// The calendar sync writes a change it took and what the link then knows in one command. Undo of the change leaves the
	// link on what the calendar says, so the next sync sees that Logwell changed.

	const LABEL = "Calendar sync";
	const PULLED = "Call the bank at noon";
	const link = (etag: string) => makeCalendarLink("t1", { etag });

	async function setup() {
		const h = await appHarness();
		h.addTask(makeTask("t1", { title: "Call the bank" }));
		h.setCalendarLinks([link("e1")]);
		await h.saveNow();
		const store = h.app.store;
		const writeLink = (etag: string) => store.run(LABEL, (tx) => void tx.put("calendarLinks", link(etag)), { undoKeepsCalendarLinks: true });
		const pull = (options: RunOptions = { undoKeepsCalendarLinks: true }) =>
			store.run(
				LABEL,
				(tx) => {
					tx.put("tasks", { ...tx.get("tasks", "t1")!, title: PULLED });
					tx.put("calendarLinks", link("e2"));
				},
				options,
			);
		const now = () => [store.state.tasks.get("t1")?.title, store.state.calendarLinks.get("c-1:t1")?.etag];
		return { h, store, writeLink, pull, now };
	}

	it("the task and its link are saved together, and listeners are told of both", async () => {
		const { h, store, pull } = await setup();
		const told: string[][] = [];
		store.bus.on("changed", (e) => told.push(e.changes!.map((ch) => ch.c)));
		await pull();
		await h.saveNow();
		expect(told).toEqual([["tasks", "calendarLinks"]]);
		expect(parseJournal(h.fs.files.get(JOURNAL_PATH)!).at(-1)!.ops).toEqual([
			{ c: "tasks", id: "t1", v: expect.objectContaining({ title: PULLED }) as unknown },
			{ c: "calendarLinks", id: "c-1:t1", v: link("e2") },
		]);
	});

	it("Undo puts the task back and leaves the link", async () => {
		const { store, pull, now } = await setup();
		await pull();
		await expect(store.undo()).resolves.toBe(LABEL);
		expect(now()).toEqual(["Call the bank", "e2"]);
	});

	it("without the option Undo puts the link back too", async () => {
		const { store, pull, now } = await setup();
		await pull({});
		await store.undo();
		expect(now()).toEqual(["Call the bank", "e1"]);
	});

	it("a command that wrote only links leaves nothing to undo, and the Undo before it still works", async () => {
		const { store, pull, writeLink, now } = await setup();
		await writeLink("e1b");
		expect(store.canUndo).toBe(false);
		const mark = store.undoMark();
		await pull();
		const undo = store.undoFor(mark, LABEL);
		await writeLink("e3");
		await expect(undo()).resolves.toBe(true);
		expect(now()).toEqual(["Call the bank", "e3"]);
		expect(store.canUndo).toBe(false);
	});

	it("Undo still refuses when the task changed since", async () => {
		const { store, pull, now } = await setup();
		await pull();
		await store.run("Maintenance", (tx) => void tx.put("tasks", { ...tx.get("tasks", "t1")!, title: "Changed since" }), { undoable: false });
		await expect(store.undo()).rejects.toMatchObject({ code: "UndoConflict" });
		expect(now()).toEqual(["Changed since", "e2"]);
	});
});

describe("writes of many kinds in one command", () => {
	const LABEL = "Tidy up";

	/** Lists, two sections, a tag that many tasks and one in the Trash hold, and a task with a tag of its own that repeats every Monday. */
	async function setup() {
		const h = await appHarness({ now: "2026-10-05T10:00:00.000Z" });
		const { categories, recurrence, sections, store, tags, tasks } = h.app;
		const work = await categories.create("Work");
		const home = await categories.create("Home");
		const calls = await sections.create(work.id, "Calls");
		const mail = await sections.create(work.id, "Mail");
		await tags.create("bank");
		await tags.create("errands");
		for (let i = 0; i < 60; i++) await tasks.create({ title: `Errand ${i}`, categoryId: i % 2 === 0 ? home.id : INBOX_ID, tagKeys: ["bank"] });
		const call = (await tasks.create({ title: "Call the bank", categoryId: work.id, sectionId: calls.id, tagKeys: ["bank"] })).task.id;
		const gym = (await tasks.create({ title: "Gym", categoryId: work.id, tagKeys: ["errands"], repeat: { rule: rule({ freq: "weekly", weekdays: ["MO"] }) } })).task.id;
		await tasks.delete((await tasks.create({ title: "Old call", tagKeys: ["bank"] })).task.id);
		h.clock.advance(60_000);
		const tidy = (last: (tx: Tx) => unknown = () => {}) =>
			store.run(LABEL, (tx) => {
				const kitchen = categories.createIn(tx, "Kitchen");
				tasks.createIn(tx, { title: "Fix the sink", categoryId: kitchen.id });
				categories.updateIn(tx, work.id, { name: "Office" });
				sections.renameIn(tx, mail.id, "Post");
				sections.deleteIn(tx, calls.id);
				TagService.editIn(tx, "bank", { name: "money", parentKey: null, color: "green" });
				TagService.addIn(tx, "bills", "money", null);
				TagService.deleteIn(tx, "errands");
				tasks.updateIn(tx, call, { tagKeys: ["money"], categoryId: kitchen.id });
				categories.deleteIn(tx, home.id);
				recurrence.skipIn(tx, gym, "2026-10-05");
				recurrence.setRepeatIn(tx, gym, rule({ freq: "weekly", weekdays: ["FR"] }));
				last(tx);
			});
		return { h, store, call, gym, tidy };
	}

	it("are one step, and one Undo puts every record back exactly", async () => {
		const { store, call, gym, tidy } = await setup();
		const before = store.state;
		const mark = store.undoMark();
		await tidy();
		expect(store.undoMark()).toBe(mark + 1);
		expect([...store.state.categories.values()].map((c) => c.name).sort()).toEqual(["Inbox", "Kitchen", "Office"]);
		expect([...store.state.sections.values()].map((s) => s.name)).toEqual(["Post"]);
		expect(store.state.categories.get(store.state.tasks.get(call)!.categoryId)?.name).toBe("Kitchen");
		expect(store.state.tags.has("money/bills")).toBe(true);
		expect(store.state.tasks.get(gym)?.tagKeys).toEqual([]);
		expect(store.state.tasks.get(call)).toMatchObject({ sectionId: null, tagKeys: ["money"] });
		expect([...store.state.tasks.values()].filter((t) => t.tagKeys.includes("money"))).toHaveLength(61);
		expect(store.state.tasks.get(gym)?.scheduled).toEqual({ kind: "date", date: "2026-10-16" });

		expect(await store.undo()).toBe(LABEL);
		for (const c of COLLECTIONS) {
			expect(store.state[c].size, c).toBe(before[c].size);
			for (const [id, record] of before[c]) expect(store.state[c].get(id), `${c} ${id}`).toBe(record);
		}
	});

	it("write nothing at all and leave no Undo step when the last one fails", async () => {
		const { h, store, tidy } = await setup();
		const before = store.state;
		const mark = store.undoMark();
		await expectDomainError(tidy((tx) => h.app.categories.createIn(tx, "kitchen")));
		expect(store.state).toBe(before);
		expect(store.undoMark()).toBe(mark);
	});
});

describe("a change made by a named source", () => {
	const claude = { id: "key-1", name: "Claude" };
	const other = { id: "key-2", name: "Claude" };

	/** One task, whose title each `rename` changes under "Edit task"; without a source it is the user's own change. */
	async function setup() {
		const h = await appHarness();
		const { store, tasks } = h.app;
		const id = (await tasks.create({ title: "Call the bank" })).task.id;
		const rename = (title: string, source?: RunOptions["source"]) => store.run("Edit task", (tx) => tasks.updateIn(tx, id, { title }), { source });
		const title = () => store.state.tasks.get(id)?.title;
		return { h, store, id, rename, title };
	}

	it("is undone under its label with the source's name; a change of the user keeps the plain label", async () => {
		const { store, rename, title } = await setup();
		await rename("Call the bank today", claude);
		const told: string[] = [];
		store.bus.on("changed", (e) => told.push(e.label));
		await rename("Call the bank now");
		expect(await store.undo()).toBe("Edit task");
		expect(await store.undo()).toBe("Edit task (by Claude)");
		expect(title()).toBe("Call the bank");
		expect(await store.undo()).toBe("Create task");
		expect(told).toEqual(["Edit task", "Undo Edit task", "Undo Edit task", "Undo Create task"]);
	});

	it("is announced and found by its plain label", async () => {
		const { store, rename, title } = await setup();
		const told: string[] = [];
		store.bus.on("changed", (e) => told.push(e.label));
		const mark = store.undoMark();
		await rename("Call the bank today", claude);
		expect(told).toEqual(["Edit task"]);
		expect(store.undoLabel).toBe("Edit task");
		await expect(store.undoFor(mark, "Edit task")()).resolves.toBe(true);
		expect(title()).toBe("Call the bank");
	});

	it.each<[string, RunOptions["source"]]>([
		["the user", undefined],
		["another source of the same name", other],
	])("is not taken back by its source after a change of %s, until that one is undone", async (_, later) => {
		const { store, rename, title } = await setup();
		await rename("Call the bank today", claude);
		// Still in the queue when the source asks.
		const change = rename("Call the bank now", later);
		const own = store.undoOwn(claude.id);
		await change;
		const { state, version } = store;
		expect(await own).toBeNull();
		expect(store.state).toBe(state);
		expect(store.version).toBe(version);

		await store.undo();
		expect(title()).toBe("Call the bank today");
		expect(await store.undoOwn(claude.id)).toBe("Edit task (by Claude)");
		expect(title()).toBe("Call the bank");
	});

	it("with nothing to undo, the source gets nothing", async () => {
		const { store } = (await appHarness()).app;
		expect(await store.undoOwn(claude.id)).toBeNull();
	});
});
