// @vitest-environment happy-dom
import { render } from "preact";
import { expect, it } from "vitest";
import { FocusSection } from "../../src/ui/FocusSection";
import { U1Host, click, pickerField, pickerTexts, q, qa, settle, typeInto } from "../ui/app-helpers";
import { fakeLayout } from "../ui/virtual-layout";
import { countBigPasses, measuredAsync, perfLog, tally } from "./measure";
import { TASKS, bigHarness, domCleanup, taskId } from "./view-edit-fixture";

// The Focus page at 50,000 tasks (issue 4): its card names one task, so neither opening the page nor a task change goes
// through the tasks. Opening its picker reads them once; a letter searches what was read. The numbers of passes over the
// task map and of drawn rows are exact; the times are only logged (CHECKPOINT_PERF_LOG=1).

const dom = domCleanup();

it("#4: the Focus page never goes through all tasks, its picker once when it opens, and a letter not at all", async () => {
	const { h } = await bigHarness();
	dom.layout = fakeLayout({
		viewport: (el) => (el.classList.contains("cp-pop-body") ? 280 : undefined),
		height: (el) => (el.classList.contains("cp-opt") ? 34 : undefined),
	});
	const host = new U1Host(h);
	const root = document.body.appendChild(document.createElement("div"));
	dom.containers.push(root);
	const step = async (name: string, act: () => unknown) => {
		const { result, ms } = await measuredAsync(() =>
			countBigPasses(async () => {
				await act();
				await settle();
			}),
		);
		perfLog(`Focus page at ${TASKS} tasks, ${name}: ${ms.toFixed(1)} ms, passes: ${tally(result.passes) || "none"}`);
		return result.passes.length;
	};
	const draw = () => render(<FocusSection host={host} state={h.app.store.state} ctx={h.app.queryContext()} visible={true} />, root);
	const edit = async () => {
		const data = h.store.data;
		const task = { ...data.tasks.get(taskId(1))!, title: `Call the bank ${data.tasks.get(taskId(1))!.title}` };
		h.store.commit({ ...data, tasks: new Map(data.tasks).set(task.id, task) }, [{ c: "tasks", id: task.id, v: task }]);
		return step("a task change", draw);
	};
	expect(await step("opening the page", draw)).toBe(0);
	expect(await edit()).toBe(0);
	expect(await step("opening the picker", () => click(q(root, ".cp-focus-task-button")))).toBe(1);
	expect(qa(root, ".cp-opt").length).toBeLessThan(60);
	expect(await edit()).toBe(0);
	expect(await step("one letter", () => typeInto(pickerField(root), "s"))).toBe(0);
	expect(qa(root, ".cp-opt").length).toBeLessThan(60);
	expect(pickerTexts(root)[0]).toContain("step");
});
