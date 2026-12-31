import { describe, expect, it } from "vitest";
import { countFirstSync, countLinked, removeCalendarLinks, sentSoFar } from "../../src/app/calendarSetup";
import type { Task } from "../../src/domain/types";
import { day, makeCalendarLink, makeTask, timed } from "../persistence/fixtures";
import { appHarness, expectDomainError, makeReadOnly } from "./harness";

const REPEAT: Task["repeat"] = { rule: "FREQ=DAILY", start: day("2026-10-02") };

describe("what a first sync will do", () => {
	it.each<[string, Partial<Task>, { sent: number; undated: number; repeating: number }]>([
		["a task with a scheduled day is sent", { scheduled: day("2026-10-02") }, { sent: 1, undated: 0, repeating: 0 }],
		["one with a time too", { scheduled: timed("2026-10-02T10:00") }, { sent: 1, undated: 0, repeating: 0 }],
		["one with a deadline only stays", { deadline: day("2026-10-02") }, { sent: 0, undated: 1, repeating: 0 }],
		["a repeating one stays", { scheduled: day("2026-10-02"), repeat: REPEAT }, { sent: 0, undated: 0, repeating: 1 }],
		["a finished one is not counted", { scheduled: day("2026-10-02"), status: "completed" }, { sent: 0, undated: 0, repeating: 0 }],
	])("%s", (_name, patch, counts) => {
		expect(countFirstSync([makeTask("a", patch)])).toEqual(counts);
	});
});

describe("the links of a connection", () => {
	async function setup() {
		const h = await appHarness();
		for (const id of ["a", "b", "c"]) h.addTask(makeTask(id, { scheduled: day("2026-10-02") }));
		h.addTask(makeTask("done", { scheduled: day("2026-10-02"), status: "completed" }));
		const { store } = h.app;
		await store.run("links", (tx) => {
			tx.put("calendarLinks", makeCalendarLink("a", { calendar: "c-1", event: "a.ics" }));
			tx.put("calendarLinks", makeCalendarLink("b", { calendar: "c-1", event: "b.ics", sent: { title: "Errand" } }));
			tx.put("calendarLinks", makeCalendarLink("c", { calendar: "c-old", event: "c.ics" }));
		}, { undoable: false });
		return { h, store };
	}

	it("a task counts as sent once its request was answered, and through this connection only", async () => {
		const { store } = await setup();
		expect(sentSoFar(store.state, "c-1")).toEqual({ sent: 1, total: 3 });
		expect(countLinked(store.state, "c-1")).toBe(2);
	});

	it("removing them keeps the tasks and the links of others, and cannot be undone", async () => {
		const { store } = await setup();
		const tasks = [...store.state.tasks.values()];
		const mark = store.undoMark();
		await removeCalendarLinks(store, (link) => link.calendar === "c-1");
		expect([...store.state.calendarLinks.keys()]).toEqual(["c"]);
		expect([...store.state.tasks.values()]).toEqual(tasks);
		expect(store.undoMark()).toBe(mark);
	});

	it("while the database cannot be written, every link stays", async () => {
		const { h, store } = await setup();
		await h.saveNow();
		await makeReadOnly(h);
		const before = store.state.calendarLinks.size;
		await expectDomainError(removeCalendarLinks(store, () => true), "ReadOnly");
		expect(store.state.calendarLinks.size).toBe(before);
	});
});
