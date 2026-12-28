#!/usr/bin/env node
// Measures the plugin's actions in Obsidian (docs/development/performance.md, "Find a bottleneck"): all of them, ranked
// by how much of their limit they use, or one of them, with where its time goes.
//
//   npm run profile -- --all [--data everything:<count>] [--repeats <n>]
//   npm run profile -- <action> [--data <dimension>:<count>] [--memory] [--repeats <n>]
//   npm run profile -- --self-test
//
// It makes the build, measures in Obsidian and writes the report. All but the overview need a build of their own; the
// normal one comes back after them.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPEATS = 20;
/** An overview measures over 40 actions, so it repeats each less often. */
const OVERVIEW_REPEATS = 10;
/** The data that is no row of the matrix. */
const EVERYTHING = "everything";

/** The options of a command line. Throws, with what is possible, when one is unknown. */
export function readArgs(argv, actions, sizes) {
	const { values, positionals } = parseArgs({
		args: [...argv],
		allowPositionals: true,
		options: { data: { type: "string" }, memory: { type: "boolean", default: false }, all: { type: "boolean", default: false }, "self-test": { type: "boolean", default: false }, repeats: { type: "string" } },
	});
	const repeats = values.repeats === undefined ? (values.all ? OVERVIEW_REPEATS : REPEATS) : Number(values.repeats);
	if (!Number.isInteger(repeats) || repeats < 1 || repeats > REPEATS) throw new Error(`--repeats takes a whole number from 1 to ${REPEATS}, not "${values.repeats}".`);
	if (values["self-test"]) {
		if (positionals.length > 0 || values.data !== undefined || values.memory || values.all) throw new Error("--self-test takes no action, no --data, no --memory and no --all.");
		return { overview: false, action: null, dimension: "tasks_total", count: 1000, repeats, memory: false, name: "self-test" };
	}
	/** The data asked for, when it is one of these dimensions. */
	const dataOf = (text, fits, what) => {
		const [dimension, count] = text.split(":");
		if (fits.includes(dimension) && sizes.get(dimension)?.some((size) => String(size) === count)) return { dimension, count: Number(count) };
		const list = fits.map((d) => `  ${d}: ${sizes.get(d)?.join(", ")}`).join("\n");
		throw new Error(`There is no data "${text}" for ${what}. Write it as dimension:count. The data are:\n${list}`);
	};
	if (values.all) {
		if (positionals.length > 0 || values.memory) throw new Error("--all takes no action and no --memory.");
		const { dimension, count } = dataOf(values.data ?? `${EVERYTHING}:${Math.max(...sizes.get(EVERYTHING))}`, [EVERYTHING], "the overview");
		return { overview: true, action: null, dimension, count, repeats, memory: false, name: `overview-${dimension}-${count}` };
	}
	const possible = `The actions are:\n${actions.map((a) => `  ${a.id.padEnd(20)}${a.name}`).join("\n")}`;
	if (positionals.length !== 1) throw new Error(`Name one action, or --all. ${possible}`);
	const action = actions.find((a) => a.id === positionals[0]);
	if (action === undefined) throw new Error(`There is no action "${positionals[0]}". ${possible}`);
	const { dimension, count } = dataOf(values.data ?? `${action.data.dimension}:${action.data.count}`, action.needs ?? [...sizes.keys()], action.id);
	return { overview: false, action: action.id, dimension, count, repeats, memory: values.memory, name: `${action.id}-${dimension}-${count}` };
}

/** The sizes of every dimension, from the rows of tests/limits/limits-matrix.csv, and those of `everything`. */
export function sizesOf([header, ...rows], everything) {
	const sizes = new Map();
	for (const row of rows) {
		const dimension = row[header.indexOf("dimension")];
		sizes.set(dimension, [...(sizes.get(dimension) ?? []), Number(row[header.indexOf("count")])]);
	}
	return sizes.set(EVERYTHING, [...everything]);
}

/**
 * Builds, records and reports. The overview measures the normal build. The others need names and a map in theirs, and
 * the normal build comes back whatever happens. An overview that was stopped still reports the rounds it has.
 */
export async function profile(options, { build, record, report }) {
	const { overview } = options;
	try {
		if ((await build(!overview)) !== 0) throw new Error("The build failed.");
		const recorded = (await record(options)) === 0;
		if (!recorded && !overview) throw new Error("Recording in Obsidian failed or was stopped. There is no report.");
		return report(options) && recorded;
	} finally {
		if (!overview && (await build(false)) !== 0) console.error("The normal build did not come back. Run: npm run build");
	}
}

/** The profiler is TypeScript that imports without file endings, which Node does not read by itself. */
async function load(root, file) {
	const { build } = await import("esbuild");
	const { outputFiles } = await build({ entryPoints: [join(root, "e2e-tests", "limits", file)], bundle: true, write: false, format: "esm", platform: "node", logLevel: "error" });
	return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
}

function tools(root, { reportOf, overviewOf }) {
	const dirOf = (options) => join(root, ".notes", "limits", "profiles", options.name);
	const run = (args, env) =>
		new Promise((done, failed) => {
			const child = spawn(process.execPath, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
			child.on("error", failed);
			child.on("exit", (code) => done(code ?? 1));
		});
	return {
		async build(profiling) {
			const code = await run(["esbuild.config.mjs", "production"], { LOGWELL_PROFILE_BUILD: profiling ? "1" : "" });
			// The normal build has no map, and an old one would name the wrong lines.
			if (!profiling) rmSync(join(root, "main.js.map"), { force: true });
			return code;
		},
		record(options) {
			// What an earlier run left must not be taken for this one's.
			rmSync(dirOf(options), { recursive: true, force: true });
			mkdirSync(dirOf(options), { recursive: true });
			return run([join("node_modules", "@wdio", "cli", "bin", "wdio.js"), "run", "./wdio.conf.mts", "--spec", "./e2e-tests/limits/profile.e2e.ts"], { LOGWELL_PROFILE: JSON.stringify(options) });
		},
		report(options) {
			const dir = dirOf(options);
			if (!existsSync(join(dir, "run.json"))) throw new Error("Measuring in Obsidian failed or was stopped before the first round was done. There is no report.");
			const read = (path) => readFileSync(path, "utf8");
			const recording = (name) => JSON.parse(read(join(dir, name))).traceEvents;
			const result = JSON.parse(read(join(dir, "run.json")));
			const { text, ok } = options.overview ? overviewOf(result) : reportOf(result, { mainJs: read(join(root, "main.js")), map: read(join(root, "main.js.map")), recording }, options.action === null);
			writeFileSync(join(dir, "report.md"), text);
			// The heading, the answer and what was measured.
			console.log(`\n${text.split("\n## ")[0].trimEnd()}\n\nThe report is in ${dir}`);
			return ok;
		},
	};
}

async function main(root) {
	const [{ ACTIONS }, { csvValues }, { EVERYTHING: everything }, reporter] = await Promise.all(["actions.ts", "csv.ts", "generate.ts", "report.ts"].map((file) => load(root, file)));
	let options;
	try {
		options = readArgs(process.argv.slice(2), ACTIONS, sizesOf(csvValues(readFileSync(join(root, "tests", "limits", "limits-matrix.csv"), "utf8")), Object.values(everything)));
	} catch (error) {
		console.error(error.message);
		return 1;
	}
	// Ctrl+C reaches Obsidian's runner too, which closes it. Staying alive here is what brings the normal build back.
	process.on("SIGINT", () => {});
	try {
		return (await profile(options, tools(root, reporter))) ? 0 : 1;
	} catch (error) {
		console.error(error.message);
		return 1;
	}
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
	process.exitCode = await main(resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), ".."));
}
