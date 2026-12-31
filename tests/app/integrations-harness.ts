import {
	type AccessKey,
	AccessKeyStore,
	ActivityLog,
	type KeyLists,
} from "../../src/app/integrations/keys";
import { handleMcpRequest, type McpRequestInput, type McpResponse } from "../../src/app/integrations/mcp";
import type { ToolCallResult, ToolError } from "../../src/app/integrations/toolInput";
import {
	findTasksTool,
	getOverviewTool,
	getTaskTool,
	runTool,
	type FindTasksResult,
	type OverviewResult,
	type ReadToolOptions,
	type TaskDetailResult,
} from "../../src/app/integrations/tools";
import type { ToolName } from "../../src/app/integrations/toolSchemas";
import { MemoryAiActivity, MemoryAiKeys } from "../../src/app/ports";
import { type ID, INBOX_ID } from "../../src/domain/types";
import { type AppHarness, type AppHarnessOptions, appHarness } from "./harness";

export interface IntegrationsHarness extends AppHarness {
	/** Makes an in-memory access key for testing tool scope and permissions. */
	key(patch?: Partial<AccessKey>): AccessKey;
	readonly keysPort: MemoryAiKeys;
	readonly activityPort: MemoryAiActivity;
	readonly keyStore: AccessKeyStore;
	readonly activityLog: ActivityLog;
	overview(key: AccessKey, input?: Record<string, unknown>, options?: ReadToolOptions): ToolCallResult<OverviewResult>;
	findTasks(key: AccessKey, input?: Record<string, unknown>, options?: ReadToolOptions): ToolCallResult<FindTasksResult>;
	getTask(key: AccessKey, input?: Record<string, unknown>, options?: ReadToolOptions): ToolCallResult<TaskDetailResult>;
	/** Runs a tool that changes something, with a key for all lists that may write unless `key` is given. */
	change(tool: ToolName, input: Record<string, unknown>, key?: AccessKey): Promise<ToolCallResult<Record<string, unknown>>>;
	mcp(
		input: Pick<McpRequestInput, "headers" | "body" | "key"> &
			Partial<Pick<McpRequestInput, "serverVersion" | "activityLog">>,
	): Promise<McpResponse>;
}

let keyCounter = 0;

export function makeKey(patch: Partial<AccessKey> = {}): AccessKey {
	keyCounter += 1;
	return {
		id: patch.id ?? `k-${keyCounter}`,
		name: patch.name ?? "Test assistant",
		app: patch.app ?? "claude-code",
		hash: patch.hash ?? "0".repeat(64),
		access: patch.access ?? "read",
		lists: patch.lists ?? "all",
	};
}

/** Harness for integration tool, key and MCP protocol tests, built on `appHarness`. */
export async function integrationsHarness(options: AppHarnessOptions = {}): Promise<IntegrationsHarness> {
	const h = await appHarness({ now: "2026-12-24T12:00:00.000Z", ...options });
	const keysPort = new MemoryAiKeys();
	const activityPort = new MemoryAiActivity();
	let nextKeyId = 0;
	const keyStore = new AccessKeyStore(keysPort, () => `ak-${++nextKeyId}`);
	const activityLog = new ActivityLog(activityPort, h.clock);
	return {
		...h,
		keysPort,
		activityPort,
		keyStore,
		activityLog,
		key: (patch) => makeKey(patch),
		overview: (key, input = {}, opts) => getOverviewTool(h.app, key, input, opts),
		findTasks: (key, input = {}, opts) => findTasksTool(h.app, key, input, opts),
		getTask: (key, input = {}, opts) => getTaskTool(h.app, key, input, opts),
		change: (tool, input, key = makeKey({ name: "Claude", access: "write" })) => runTool(h.app, key, tool, input) as Promise<ToolCallResult<Record<string, unknown>>>,
		mcp: (input) =>
			handleMcpRequest({
				headers: input.headers,
				body: input.body,
				key: input.key,
				app: h.app,
				serverVersion: input.serverVersion ?? "0.1.0-test",
				activityLog: input.activityLog ?? activityLog,
			}),
	};
}

/** Asserts a tool call succeeded and returns its data payload. */
export function expectOk<T>(result: ToolCallResult<T>): T {
	if (!result.ok) throw new Error(`Expected ok tool result, got ${result.error.code}: ${result.error.message}`);
	return result.data;
}

/** Asserts a tool call failed with an optional expected code and returns the error. */
export function expectToolError(result: ToolCallResult<unknown>, code?: ToolError["code"]): ToolError {
	if (result.ok) throw new Error(`Expected tool error ${code ?? ""}, got ok: ${JSON.stringify(result.data)}`);
	if (code !== undefined && result.error.code !== code) {
		throw new Error(`Expected tool error ${code}, got ${result.error.code}: ${result.error.message}`);
	}
	return result.error;
}

export interface SeededWorkspace {
	workId: ID;
	homeId: ID;
	privateId: ID;
	workCallsId: ID;
	workPlanningId: ID;
	homeCallsId: ID;
	homeErrandsId: ID;
	ids: {
		overdueWork: ID;
		todayHome: ID;
		callBank: ID;
		repeatingDaily: ID;
		repeatingMonthly: ID;
		parentTask: ID;
		subtaskA: ID;
		subtaskB: ID;
		privateTask: ID;
		upcomingWork: ID;
		completedHome: ID;
		inboxTask: ID;
	};
	allKey: AccessKey;
	limitedKey: AccessKey;
	emptyKey: AccessKey;
}

/** Seeds everyday lists, sections, tags, tasks, repeats, subtasks and a linked note. */
export async function seedReadWorkspace(h: IntegrationsHarness): Promise<SeededWorkspace> {
	const work = await h.app.categories.create("Work");
	const home = await h.app.categories.create("Home");
	const priv = await h.app.categories.create("Private");

	const workPlanning = await h.app.sections.create(work.id, "Planning");
	const workCalls = await h.app.sections.create(work.id, "Calls");
	const homeCalls = await h.app.sections.create(home.id, "Calls");
	const homeErrands = await h.app.sections.create(home.id, "Errands");

	await h.app.tags.create("Work");
	await h.app.tags.create("Work/Urgent");
	await h.app.tags.create("Calls");
	await h.app.tags.create("Bills");
	await h.app.tags.create("Health");
	await h.app.tags.create("Someday");

	h.notes.set("Home/Bank.md", "Account PIN: 9999");

	const overdueWork = (
		await h.app.tasks.create({
			title: "Send Q4 report",
			categoryId: work.id,
			sectionId: workPlanning.id,
			scheduled: { kind: "date", date: "2026-12-22" },
			priority: 1,
			urgent: true,
			important: true,
			tagKeys: ["work/urgent"],
		})
	).task;

	const upcomingWork = (
		await h.app.tasks.create({
			title: "Review budget",
			categoryId: work.id,
			sectionId: workCalls.id,
			scheduled: { kind: "date", date: "2026-12-26" },
			priority: 2,
			important: true,
			tagKeys: ["work"],
		})
	).task;

	const todayHome = (
		await h.app.tasks.create({
			title: "Dentist appointment",
			categoryId: home.id,
			scheduled: { kind: "date", date: "2026-12-24" },
			plannedDurationMin: 45,
		})
	).task;

	const callBank = (
		await h.app.tasks.create({
			title: "Call the bank",
			categoryId: home.id,
			sectionId: homeCalls.id,
			tagKeys: ["calls"],
			notePath: "Home/Bank.md",
		})
	).task;

	const repeatingDaily = (
		await h.app.tasks.create({
			title: "Take vitamins",
			categoryId: home.id,
			scheduled: { kind: "date", date: "2026-12-23" },
			repeat: {
				rule: { freq: "daily", interval: 1, weekdays: null, monthly: null, afterCompletion: false, time: null, tz: null },
				end: { kind: "never" },
			},
		})
	).task;
	await h.app.recurrence.complete(repeatingDaily.id, "2026-12-23");

	const repeatingMonthly = (
		await h.app.tasks.create({
			title: "Pay rent",
			categoryId: home.id,
			scheduled: { kind: "date", date: "2026-12-28" },
			tagKeys: ["bills"],
			repeat: {
				rule: { freq: "monthly", interval: 1, weekdays: null, monthly: { kind: "day", day: 28 }, afterCompletion: false, time: null, tz: null },
				end: { kind: "never" },
			},
		})
	).task;

	const parentTask = (
		await h.app.tasks.create({
			title: "Prepare tax folder",
			categoryId: home.id,
			sectionId: homeErrands.id,
		})
	).task;

	const subtaskA = (
		await h.app.tasks.create({
			title: "Collect receipts",
			parentId: parentTask.id,
		})
	).task;

	const subtaskB = (
		await h.app.tasks.create({
			title: "Download forms",
			parentId: parentTask.id,
		})
	).task;

	const completedHome = (
		await h.app.tasks.create({
			title: "Pick up dry cleaning",
			categoryId: home.id,
			scheduled: { kind: "date", date: "2026-12-24" },
		})
	).task;
	await h.app.tasks.complete(completedHome.id);

	const inboxTask = (
		await h.app.tasks.create({
			title: "Sort mail",
			categoryId: INBOX_ID,
			urgent: true,
			priority: 3,
		})
	).task;

	const privateTask = (
		await h.app.tasks.create({
			title: "Personal checkup",
			categoryId: priv.id,
			scheduled: { kind: "date", date: "2026-12-24" },
			tagKeys: ["health"],
		})
	).task;

	const limitedLists: KeyLists = [INBOX_ID, work.id, home.id];
	return {
		workId: work.id,
		homeId: home.id,
		privateId: priv.id,
		workCallsId: workCalls.id,
		workPlanningId: workPlanning.id,
		homeCallsId: homeCalls.id,
		homeErrandsId: homeErrands.id,
		ids: {
			overdueWork: overdueWork.id,
			todayHome: todayHome.id,
			callBank: callBank.id,
			repeatingDaily: repeatingDaily.id,
			repeatingMonthly: repeatingMonthly.id,
			parentTask: parentTask.id,
			subtaskA: subtaskA.id,
			subtaskB: subtaskB.id,
			privateTask: privateTask.id,
			upcomingWork: upcomingWork.id,
			completedHome: completedHome.id,
			inboxTask: inboxTask.id,
		},
		allKey: h.key({ name: "All access", lists: "all" }),
		limitedKey: h.key({ name: "Work and Home", lists: limitedLists }),
		emptyKey: h.key({ name: "No lists", lists: [] }),
	};
}
