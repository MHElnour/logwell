// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { reportLongTasks, runActions, showEverything } from "./limits-helpers";

beforeEach(() => {
	showEverything();
	reportLongTasks();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("the profiler's actions on the real app: what is inside a page, typing and scrolling", () => {
	it("each runs twice from the starting view and leaves the app as the next one needs it", async () => {
		await runActions("controls");
	}, 90_000);
});
