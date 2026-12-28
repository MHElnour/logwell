#!/usr/bin/env node
// Measures one action in Obsidian and says where its time goes (docs/development/performance.md, "Find a bottleneck").
//
//   npm run profile -- <action> [--data <dimension>:<count>] [--memory] [--repeats <n>]
//   npm run profile -- --self-test
//
// It makes the profiling build, runs the recordings in Obsidian, writes the report and puts the normal build back.

import { spawn } from "node:child_process";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPEATS = 20;

/** The options of a command line. Throws, with what is possible, when one is unknown. */
export function readArgs(argv, actions, sizes) {
	const { values, positionals } = parseArgs({
		args: [...argv],
		allowPositionals: true,
		options: { data: { type: "string" }, memory: { type: "boolean", default: false }, "self-test": { type: "boolean", default: false }, repeats: { type: "string" } },
	});
	const repeats = values.repeats === undefined ? REPEATS : Number(values.repeats);
	if (!Number.isInteger(repeats) || repeats < 1 || repeats > REPEATS) throw new Error(`--repeats takes a whole number from 1 to ${REPEATS}, not "${values.repeats}".`);
	if (values["self-test"]) {
		if (positionals.length > 0 || values.data !== undefined || values.memory) throw new Error("--self-test takes no action, no --data and no --memory.");
		return { action: null, dimension: "tasks_total", count: 1000, repeats, memory: false, name: "self-test" };
	}
	const possible = `The actions are:\n${actions.map((a) => `  ${a.id.padEnd(16)}${a.name}`).join("\n")}`;
	if (positionals.length !== 1) throw new Error(`Name one action. ${possible}`);
	const action = actions.find((a) => a.id === positionals[0]);
	if (action === undefined) throw new Error(`There is no action "${positionals[0]}". ${possible}`);
	const [dimension, count] = values.data === undefined ? [action.data.dimension, String(action.data.count)] : values.data.split(":");
	const fits = action.needs ?? [...sizes.keys()];
	if (!fits.includes(dimension) || !sizes.get(dimension)?.some((size) => String(size) === count)) {
		const list = fits.map((d) => `  ${d}: ${sizes.get(d)?.join(", ")}`).join("\n");
		throw new Error(`There is no data "${values.data}" for ${action.id}. Write it as dimension:count. The data are:\n${list}`);
	}
	return { action: action.id, dimension, count: Number(count), repeats, memory: values.memory, name: `${action.id}-${dimension}-${count}` };
}

/** The sizes of every dimension, from the rows of tests/limits/limits-matrix.csv. */
export function sizesOf([header, ...rows]) {
	const sizes = new Map();
	for (const row of rows) {
		const dimension = row[header.indexOf("dimension")];
		sizes.set(dimension, [...(sizes.get(dimension) ?? []), Number(row[header.indexOf("count")])]);
	}
	return sizes;
}

/** Builds, records and reports. The normal build comes back whatever happens. */
export async function profile(options, { build, record, report }) {
	try {
		if ((await build(true)) !== 0) throw new Error("The profiling build failed.");
		if ((await record(options)) !== 0) throw new Error("Recording in Obsidian failed or was stopped. There is no report.");
		return report(options);
	} finally {
		if ((await build(false)) !== 0) console.error("The normal build did not come back. Run: npm run build");
	}
}

/** The profiler is TypeScript that imports without file endings, which Node does not read by itself. */
async function load(root, file) {
	const { build } = await import("esbuild");
	const { outputFiles } = await build({ entryPoints: [join(root, "e2e-tests", "limits", file)], bundle: true, write: false, format: "esm", platform: "node", logLevel: "error" });
	return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
}

function tools(root, { reportOf }) {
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
		record: (options) => run([join("node_modules", "@wdio", "cli", "bin", "wdio.js"), "run", "./wdio.conf.mts", "--spec", "./e2e-tests/limits/profile.e2e.ts"], { LOGWELL_PROFILE: JSON.stringify(options) }),
		report(options) {
			const dir = join(root, ".notes", "limits", "profiles", options.name);
			const read = (path) => readFileSync(path, "utf8");
			const recording = (name) => JSON.parse(read(join(dir, name))).traceEvents;
			const { text, ok } = reportOf(JSON.parse(read(join(dir, "run.json"))), { mainJs: read(join(root, "main.js")), map: read(join(root, "main.js.map")), recording }, options.action === null);
			writeFileSync(join(dir, "report.md"), text);
			// The heading, the answer and what was measured.
			console.log(`\n${text.split("\n").slice(0, 5).join("\n")}\n\nThe report and the recordings are in ${dir}`);
			return ok;
		},
	};
}

async function main(root) {
	const [{ ACTIONS }, { csvValues }, reporter] = await Promise.all(["actions.ts", "csv.ts", "report.ts"].map((file) => load(root, file)));
	let options;
	try {
		options = readArgs(process.argv.slice(2), ACTIONS, sizesOf(csvValues(readFileSync(join(root, "tests", "limits", "limits-matrix.csv"), "utf8"))));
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
