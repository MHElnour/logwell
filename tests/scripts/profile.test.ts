import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTIONS } from "../../e2e-tests/limits/actions";
import { csvValues } from "../../e2e-tests/limits/csv";
import { profile, type ProfileTools, readArgs, sizesOf } from "../../scripts/profile.mjs";

const sizes = sizesOf(csvValues(readFileSync(new URL("../limits/limits-matrix.csv", import.meta.url), "utf8")));
const read = (...argv: string[]) => readArgs(argv, ACTIONS, sizes);

describe("the profiler's command line", () => {
	it.each([
		["an action with its own data", ["calendar-month"], { action: "calendar-month", dimension: "calendar_month", count: 2000, repeats: 20, memory: false, name: "calendar-month-calendar_month-2000" }],
		["other data", ["calendar-month", "--data", "repeating_tasks:1000"], { action: "calendar-month", dimension: "repeating_tasks", count: 1000, repeats: 20, memory: false, name: "calendar-month-repeating_tasks-1000" }],
		["memory and fewer repeats", ["open", "--memory", "--repeats", "3"], { action: "open", dimension: "tasks_total", count: 50_000, repeats: 3, memory: true, name: "open-tasks_total-50000" }],
		["the self-test", ["--self-test"], { action: null, dimension: "tasks_total", count: 1000, repeats: 20, memory: false, name: "self-test" }],
	])("reads %s", (_name, argv, expected) => {
		expect(read(...argv)).toEqual(expected);
	});

	it.each([
		["no action", [], /Name one action[\s\S]*calendar-month/],
		["an unknown action", ["calender"], /no action "calender"[\s\S]*calendar-month/],
		["an unknown dimension", ["today", "--data", "nope:5"], /no data "nope:5"[\s\S]*tasks_total: 1000/],
		["a size that is not in the matrix", ["today", "--data", "tasks_total:7"], /no data "tasks_total:7"[\s\S]*tasks_total: 1000/],
		["a dimension without a size", ["today", "--data", "tasks_total"], /no data "tasks_total"/],
		["data that does not hold what the action clicks", ["board", "--data", "lists:500"], /no data "lists:500" for board[\s\S]*tasks_in_one_list: 200/],
		["no repeats", ["today", "--repeats", "0"], /whole number from 1 to 20/],
		["an unknown option", ["today", "--grow"], /--grow/],
		["an action with the self-test", ["today", "--self-test"], /takes no action/],
	])("refuses %s and says what is possible", (_name, argv, message) => {
		expect(() => read(...argv)).toThrow(message);
	});

	it("every action's own data is a size of the matrix", () => {
		for (const { id } of ACTIONS) expect(read(id).action).toBe(id);
	});
});

describe("a run of the profiler", () => {
	const options = read("today");
	/** The steps of a run, in order, with `broken` in place of the ones that should fail. */
	async function steps(broken: Partial<ProfileTools>): Promise<{ log: string[]; result: boolean | string }> {
		const log: string[] = [];
		const tools: ProfileTools = {
			build: (profiling) => (log.push(profiling ? "profiling build" : "normal build"), Promise.resolve(0)),
			record: () => (log.push("record"), Promise.resolve(0)),
			report: () => (log.push("report"), true),
			...broken,
		};
		const result = await profile(options, tools).catch((error: Error) => error.message);
		return { log, result };
	}

	it.each([
		["when all goes well", {}, ["profiling build", "record", "report", "normal build"], true],
		["when Obsidian fails or is stopped with Ctrl+C", { record: () => Promise.resolve(1) }, ["profiling build", "normal build"], "Recording in Obsidian failed or was stopped. There is no report."],
		["when the runner cannot start", { record: () => Promise.reject(new Error("no runner")) }, ["profiling build", "normal build"], "no runner"],
		["when the self-test missed something", { report: () => false }, ["profiling build", "record", "normal build"], false],
	] as const)("puts the normal build back %s", async (_name, broken, log, result) => {
		expect(await steps(broken)).toEqual({ log, result });
	});
});
