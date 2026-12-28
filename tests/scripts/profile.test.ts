import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTIONS } from "../../e2e-tests/limits/actions";
import { csvValues } from "../../e2e-tests/limits/csv";
import { EVERYTHING } from "../../e2e-tests/limits/generate";
import { profile, type ProfileTools, readArgs, sizesOf } from "../../scripts/profile.mjs";

const sizes = sizesOf(csvValues(readFileSync(new URL("../limits/limits-matrix.csv", import.meta.url), "utf8")), Object.values(EVERYTHING));
const read = (...argv: string[]) => readArgs(argv, ACTIONS, sizes);

describe("the profiler's command line", () => {
	it.each([
		["an action with its own data", ["calendar-month"], { overview: false, action: "calendar-month", dimension: "calendar_month", count: 2000, repeats: 20, memory: false, name: "calendar-month-calendar_month-2000" }],
		["other data", ["calendar-month", "--data", "repeating_tasks:1000"], { overview: false, action: "calendar-month", dimension: "repeating_tasks", count: 1000, repeats: 20, memory: false, name: "calendar-month-repeating_tasks-1000" }],
		["memory and fewer repeats", ["open", "--memory", "--repeats", "3"], { overview: false, action: "open", dimension: "tasks_total", count: 50_000, repeats: 3, memory: true, name: "open-tasks_total-50000" }],
		["the heavy data of the overview for one action", ["today", "--data", "everything:50000"], { overview: false, action: "today", dimension: "everything", count: 50_000, repeats: 20, memory: false, name: "today-everything-50000" }],
		["the overview", ["--all"], { overview: true, action: null, dimension: "everything", count: 50_000, repeats: 10, memory: false, name: "overview-everything-50000" }],
		["a small overview", ["--all", "--data", "everything:1000", "--repeats", "2"], { overview: true, action: null, dimension: "everything", count: 1000, repeats: 2, memory: false, name: "overview-everything-1000" }],
		["an overview with as many repeats as a zoom in", ["--all", "--repeats", "20"], { overview: true, action: null, dimension: "everything", count: 50_000, repeats: 20, memory: false, name: "overview-everything-50000" }],
		["the self-test", ["--self-test"], { overview: false, action: null, dimension: "tasks_total", count: 1000, repeats: 20, memory: false, name: "self-test" }],
	])("reads %s", (_name, argv, expected) => {
		expect(read(...argv)).toEqual(expected);
	});

	it.each([
		["no action", [], /Name one action, or --all[\s\S]*calendar-month/],
		["an unknown action", ["calender"], /no action "calender"[\s\S]*calendar-month/],
		["an unknown dimension", ["today", "--data", "nope:5"], /no data "nope:5"[\s\S]*tasks_total: 1000/],
		["a size that is not in the matrix", ["today", "--data", "tasks_total:7"], /no data "tasks_total:7"[\s\S]*tasks_total: 1000/],
		["a dimension without a size", ["today", "--data", "tasks_total"], /no data "tasks_total"/],
		["data that does not hold what the action clicks", ["board", "--data", "lists:500"], /no data "lists:500" for board[\s\S]*tasks_in_one_list: 200/],
		["no repeats", ["today", "--repeats", "0"], /whole number from 1 to 20/],
		["an unknown option", ["today", "--grow"], /--grow/],
		["an action with the overview", ["today", "--all"], /takes no action/],
		["memory with the overview", ["--all", "--memory"], /no --memory/],
		["other data for the overview", ["--all", "--data", "lists:500"], /no data "lists:500" for the overview[\s\S]*everything: 1000, 50000/],
		["the overview with the self-test", ["--all", "--self-test"], /no --all/],
		["an action with the self-test", ["today", "--self-test"], /takes no action/],
	])("refuses %s and says what is possible", (_name, argv, message) => {
		expect(() => read(...argv)).toThrow(message);
	});

	it("every action's own data is there, and so is the overview's for a zoom in", () => {
		for (const { id } of ACTIONS) {
			expect(read(id).action).toBe(id);
			expect(read(id, "--data", "everything:50000").action).toBe(id);
		}
	});
});

describe("a run of the profiler", () => {
	/** The steps of a run, in order, with `broken` in place of the ones that should fail. */
	async function steps(broken: Partial<ProfileTools>, options = read("today")): Promise<{ log: string[]; result: boolean | string }> {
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

	it.each([
		["measures the normal build", {}, ["normal build", "record", "report"], true],
		["still reports the rounds it has when it was stopped, and fails", { record: () => Promise.resolve(1) }, ["normal build", "report"], false],
		["fails when an action failed", { report: () => false }, ["normal build", "record"], false],
		["fails when the build does", { build: () => Promise.resolve(1) }, [], "The build failed."],
	] as const)("the overview %s", async (_name, broken, log, result) => {
		expect(await steps(broken, read("--all"))).toEqual({ log, result });
	});
});
