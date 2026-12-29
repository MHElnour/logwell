// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { EVERYTHING } from "../../e2e-tests/limits/generate";
import { SyncService } from "../../src/app/SyncService";
import * as sidebar from "../../src/ui/Sidebar";
import { FakeTickTick } from "../app/fake-ticktick";
import { flushEffects } from "../ui/app-helpers";
import { mountLimits, showEverything } from "../ui/limits-helpers";
import { elapsedAsync, perfLog } from "./measure";
import { domCleanup } from "./view-edit-fixture";

// A sync that pulls 100 changes into 50,000 tasks (issue 341). It writes in several commands, and no request between them
// lets the window react, so every redraw adds to one stretch without a break. The redraws are counted, the time is only
// logged (CHECKPOINT_PERF_LOG=1). The Sidebar is drawn with every redraw of the app.

vi.mock("../../src/ui/Sidebar", async (importActual) => {
	const actual = await importActual<typeof import("../../src/ui/Sidebar")>();
	return { ...actual, Sidebar: vi.fn(actual.Sidebar) };
});

domCleanup();

const CHANGED = 100;

it("#341: a sync with 100 changes in 50,000 tasks redraws the app once", async () => {
	showEverything();
	const { h, g } = await mountLimits("everything", EVERYTHING.heavy);
	const { app } = h;
	const tt = new FakeTickTick(h.clock);
	const sync = new SyncService(app.store, app.tasks, app.sections, app.settings, tt);
	const project = tt.addProject("Synced list");
	expect((await sync.applyFirstSync(g.markers.edit!.syncListId, project.id)).ok).toBe(true);
	await flushEffects();
	const edited = tt.live(project.id).filter((t) => t.status === 0).slice(0, CHANGED);
	expect(edited).toHaveLength(CHANGED);
	for (const { id, title } of edited) tt.edit(id, { title: `${title} (changed)` });

	const redraws = vi.mocked(sidebar.Sidebar).mock.calls;
	const before = redraws.length;
	let pulled = 0;
	const ms = await elapsedAsync(async () => (pulled = (await sync.sync()).pulled));
	await flushEffects();
	perfLog(`issue-341: sync with ${CHANGED} changes in ${app.store.state.tasks.size} tasks: ${ms.toFixed(0)} ms, ${redraws.length - before} redraws`);
	expect(pulled).toBe(CHANGED);
	expect(redraws.length - before).toBe(1);
}, 120_000);
