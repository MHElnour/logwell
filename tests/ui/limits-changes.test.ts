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

describe("the profiler's actions on the real app: changes and syncs", () => {
	it("each runs twice from the starting view and leaves the app as the next one needs it", async () => {
		await runActions("changes");
	}, 90_000);
});
