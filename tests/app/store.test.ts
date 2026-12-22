import { describe, expect, it } from "vitest";
import type { Task } from "../../src/domain/types";
import type { ReferenceProblem } from "../../src/persistence/references";
import { makeTask } from "../persistence/fixtures";
import { appHarness, expectDomainError } from "./harness";

describe("the reference check at commit", () => {
	// Every command's result is checked against the table of links before it is saved: no record may point at one that
	// is gone. The check refuses such a command (enforce, the default); report mode saves it and tells the listener.

	async function withList() {
		const h = await appHarness();
		const list = await h.app.categories.create("Work");
		return { h, store: h.app.store, listId: list.id };
	}

	const ORPHAN = makeTask("t-orphan", { categoryId: "gone" });

	describe("#215: enforce", () => {
		it.each([
			{ name: "an undoable command", undoable: true },
			{ name: "a command without Undo (a sync pull, a rename)", undoable: false },
		])("refuses $name that leaves a broken link, and commits nothing", async ({ undoable }) => {
			const { store } = await withList();
			const state = store.state;
			const version = store.version;
			const below = store.undoLabel;
			await expectDomainError(
				store.run("Create task", (tx) => tx.put("tasks", ORPHAN), { undoable }),
				"ReferenceConflict",
				'Cannot save "Create task": a task is in a list that does not exist.',
			);
			expect(store.state).toBe(state);
			expect(store.version).toBe(version);
			expect(store.undoLabel).toBe(below);
		});

		it("refuses removing a record an unchanged record points at", async () => {
			const { h, store, listId } = await withList();
			await h.app.tasks.create({ title: "Call the bank", categoryId: listId });
			await expectDomainError(store.run("Delete list", (tx) => tx.remove("categories", listId)), "ReferenceConflict", 'Cannot save "Delete list": a task now uses this list.');
			expect(store.state.categories.has(listId)).toBe(true);
		});

		it.each([
			{ name: "the subtask first", order: ["sub", "parent"] },
			{ name: "the parent first", order: ["parent", "sub"] },
		])("saves a parent and its new subtask written in one command, $name", async ({ order }) => {
			const { store, listId } = await withList();
			const records: Record<string, Task> = { parent: makeTask("t-parent", { categoryId: listId }), sub: makeTask("t-sub", { categoryId: listId, parentId: "t-parent" }) };
			await store.run("Create task", (tx) => {
				for (const name of order) tx.put("tasks", records[name]!);
			});
			expect(store.state.tasks.get("t-sub")?.parentId).toBe("t-parent");
		});
	});

	describe("#228: refused by default", () => {
		it("#228: a new store refuses even with a listener set, and commits nothing", async () => {
			const { store } = await withList();
			store.onReferenceProblem = () => undefined;
			const state = store.state;
			const version = store.version;
			const below = store.undoLabel;
			await expectDomainError(store.run("Create task", (tx) => tx.put("tasks", ORPHAN)), "ReferenceConflict");
			expect(store.state).toBe(state);
			expect(store.version).toBe(version);
			expect(store.undoLabel).toBe(below);
		});

		it("#228: the message names the command as written", async () => {
			const { store } = await withList();
			await expectDomainError(
				store.run("TickTick sync", (tx) => tx.put("tasks", ORPHAN), { undoable: false }),
				"ReferenceConflict",
				'Cannot save "TickTick sync": a task is in a list that does not exist.',
			);
		});

		it.each([
			{ name: "a refused command", mode: "enforce" as const, saved: false },
			{ name: "a command report mode saves", mode: "report" as const, saved: true },
		])("#228: tells the listener whether $name was saved", async ({ mode, saved }) => {
			const { store } = await withList();
			store.referenceMode = mode;
			const told: [string, boolean][] = [];
			store.onReferenceProblem = (label, _problems, wasSaved) => told.push([label, wasSaved]);
			await store.run("Create task", (tx) => tx.put("tasks", ORPHAN)).catch(() => undefined);
			expect(told).toEqual([["Create task", saved]]);
			expect(store.state.tasks.has(ORPHAN.id)).toBe(saved);
		});

		it.each([
			{ name: "a refusal keeps its own error", mode: "enforce" as const, outcome: "ReferenceConflict" },
			{ name: "report mode still saves", mode: "report" as const, outcome: "saved" },
		])("#228: a listener that throws is passed on, and $name", async ({ mode, outcome }) => {
			const { store } = await withList();
			store.referenceMode = mode;
			const failure = new Error("listener failed");
			const passedOn: unknown[] = [];
			store.bus.onListenerError = (err) => passedOn.push(err);
			store.onReferenceProblem = () => {
				throw failure;
			};
			const command = store.run("Create task", (tx) => tx.put("tasks", ORPHAN));
			if (outcome === "saved") await command;
			else await expectDomainError(command, "ReferenceConflict");
			expect(store.state.tasks.has(ORPHAN.id)).toBe(outcome === "saved");
			expect(passedOn).toEqual([failure]);
		});
	});

	describe("#215: report", () => {
		it("saves the command and reports each problem with the command's label", async () => {
			const { store } = await withList();
			store.referenceMode = "report";
			const reported: [string, readonly ReferenceProblem[]][] = [];
			store.onReferenceProblem = (label, problems) => reported.push([label, problems]);
			await store.run("Create task", (tx) => tx.put("tasks", ORPHAN));
			expect(store.state.tasks.get(ORPHAN.id)).toBe(ORPHAN);
			expect(store.undoLabel).toBe("Create task");
			expect(reported.map(([label, problems]) => [label, problems.map((p) => [p.id, p.target, p.message])])).toEqual([
				["Create task", [[ORPHAN.id, "gone", "a task is in a list that does not exist."]]],
			]);
		});

		it("#215: refuses, as enforce does, when nothing listens for the reports", async () => {
			const { store } = await withList();
			store.referenceMode = "report";
			store.onReferenceProblem = undefined;
			const state = store.state;
			await expectDomainError(store.run("Create task", (tx) => tx.put("tasks", ORPHAN)), "ReferenceConflict", 'Cannot save "Create task": a task is in a list that does not exist.');
			expect(store.state).toBe(state);
		});

		it("reports nothing for a command that leaves every link whole", async () => {
			const { h, store, listId } = await withList();
			store.referenceMode = "report";
			let reports = 0;
			store.onReferenceProblem = () => reports++;
			const { task } = await h.app.tasks.create({ title: "Call the bank", categoryId: listId, newTags: ["Home"] });
			await h.app.tasks.create({ title: "Find the account number", parentId: task.id });
			await h.app.categories.delete(listId);
			expect(reports).toBe(0);
		});
	});
});
