import { describe, expect, it } from "vitest";
import { isPinned, MAX_PINS, type Pin, pinnedTasks, readPins, withoutPin, withPin } from "../../src/app/pins";
import type { Task } from "../../src/domain/types";
import { makeTask } from "../persistence/fixtures";

// The rules of the pinned tasks: what is stored, what the panel shows, and the list after a pin and an unpin.

const AT = "2026-10-01T09:00:00.000Z";
const NOW = "2026-10-01T10:00:00.000Z";

const pins = (...ids: string[]): Pin[] => ids.map((id) => ({ id, at: AT }));
const ids = (list: readonly { id: string }[] | null) => list?.map((p) => p.id) ?? null;

/** "a" to "g" are open, "done" is completed, and any other id is a task that is gone. */
const tasks = new Map<string, Task>(
	[..."abcdefg"].map((id) => [id, makeTask(id)] as const).concat([["done", makeTask("done", { status: "completed", completedAt: AT })]]),
);

describe("the stored pins", () => {
	it.each([
		{ name: "no list is no pins", raw: undefined, kept: [] },
		{ name: "null is no pins", raw: null, kept: [] },
		{ name: "a text is no pins", raw: "a", kept: [] },
		{ name: "an object that is no list is no pins", raw: { id: "a", at: AT }, kept: [] },
		{ name: "what is no entry is dropped", raw: [null, 1, "a", [], { id: "a", at: AT }], kept: ["a"] },
		{ name: "an entry without a text id is dropped", raw: [{ at: AT }, { id: "", at: AT }, { id: 3, at: AT }, { id: "a", at: AT }], kept: ["a"] },
		{ name: "an entry without a time is dropped", raw: [{ id: "a" }, { id: "b", at: "soon" }, { id: "c", at: 5 }, { id: "d", at: AT }], kept: ["d"] },
		{ name: "a repeated id is kept once, where it was first", raw: pins("b", "a", "b"), kept: ["b", "a"] },
	])("$name", ({ raw, kept }) => {
		expect(ids(readPins(raw))).toEqual(kept);
	});

	it("keeps only the id and the time of an entry", () => {
		expect(readPins([{ id: "a", at: NOW, title: "Old" }])).toStrictEqual([{ id: "a", at: NOW }]);
	});
});

describe("the tasks the panel shows", () => {
	it.each([
		{ name: "nothing pinned", stored: [], shown: [] },
		{ name: "the order they were pinned in", stored: ["c", "a", "b"], shown: ["c", "a", "b"] },
		{ name: "a completed task is left out", stored: ["a", "done", "b"], shown: ["a", "b"] },
		{ name: "a task that is gone is left out", stored: ["a", "gone", "b"], shown: ["a", "b"] },
		{ name: "never more than the limit", stored: ["a", "b", "c", "d", "e", "f", "g"], shown: ["a", "b", "c", "d", "e"] },
	])("$name", ({ stored, shown }) => {
		expect(ids(pinnedTasks(pins(...stored), tasks))).toEqual(shown);
	});

	it("says whether a task is pinned", () => {
		expect([isPinned(pins("a"), "a"), isPinned(pins("a"), "b")]).toEqual([true, false]);
	});
});

describe("after a pin", () => {
	const full = ["a", "b", "c", "d", "e"];

	it.each([
		{ name: "the task comes last", stored: ["b"], pin: "a", after: ["b", "a"] },
		{ name: "a completed and a gone task are dropped", stored: ["done", "a", "gone"], pin: "b", after: ["a", "b"] },
		{ name: "only open tasks count towards the limit", stored: ["a", "b", "done", "c", "d", "gone"], pin: "e", after: full },
		{ name: "a task pinned already stays where it is", stored: full, pin: "a", after: full },
		{ name: `a task more than ${MAX_PINS} is refused`, stored: full, pin: "f", after: null },
	])("$name", ({ stored, pin, after }) => {
		expect(ids(withPin(pins(...stored), tasks, pin, NOW))).toEqual(after);
	});

	it("keeps when each task was pinned", () => {
		const first = withPin([], tasks, "a", AT)!;
		expect(withPin(first, tasks, "b", NOW)).toEqual([{ id: "a", at: AT }, { id: "b", at: NOW }]);
		expect(withPin(first, tasks, "a", NOW)).toEqual([{ id: "a", at: AT }]);
	});
});

describe("after an unpin", () => {
	it.each([
		{ name: "the task is gone from the list", stored: ["a", "b", "c"], unpin: "b", after: ["a", "c"] },
		{ name: "a completed and a gone task are dropped with it", stored: ["done", "a", "gone", "b"], unpin: "a", after: ["b"] },
		{ name: "a task that was not pinned changes only what is closed", stored: ["a", "done"], unpin: "b", after: ["a"] },
	])("$name", ({ stored, unpin, after }) => {
		expect(ids(withoutPin(pins(...stored), tasks, unpin))).toEqual(after);
	});
});
