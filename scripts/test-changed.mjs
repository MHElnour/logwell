import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Quick local check while working: runs unit tests affected by changes since origin/main
// (committed, staged, unstaged or untracked), plus unit tests that read repository files as text
// or spawn standalone scripts without a JS/TS import edge. The `tools` project runs only when a
// file of those tools, the test settings or the packages changed. `npm test` remains the full run.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const BASE_REF = "origin/main";

// Static or dynamic import of Node filesystem/process modules or the stylesheet text helper.
const NON_IMPORT_TEST_RE =
	/(?:from\s+|import\s*\(\s*)["'](?:node:fs(?:\/promises)?|node:child_process|(?:[^"']*\/)?styles-helpers)["']/u;

// The speed and duplicate-check tools: their code, scripts, data, tests and test helpers, and the test settings and
// packages they run on. Their tests click through the whole app, so `--changed` would pick them for nearly any change in
// src/; these paths decide instead.
const TOOL_PATHS =
	/^(?:e2e-tests\/limits\/|scripts\/(?:check-duplicates|duplicate-rules|duplicate-baseline|profile)\.|tests\/ui\/limits-|tests\/limits\/limits-matrix\.csv$|tests\/scripts\/check-duplicates\.test\.ts$|(?:vitest\.config\.ts|package\.json|package-lock\.json)$)/u;

/** Whether one of these repository paths (with forward slashes) calls for the tool tests. */
export function touchesTools(paths) {
	return paths.some((path) => TOOL_PATHS.test(path));
}

/** The paths changed since `base`, committed or not, read the way `vitest --changed` reads them. */
export function changedPaths(root, base) {
	return [
		["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`],
		["diff", "--cached", "--name-only", "--no-renames", "-z"],
		["ls-files", "--others", "--modified", "--exclude-standard", "-z"],
	].flatMap((args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean));
}

function isTimedPerfTest(relPath) {
	return relPath.startsWith("tests/perf/") || relPath === "tests/ui/performance.test.tsx";
}

function findNonImportUnitTests(root, dir = join(root, "tests"), out = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			findNonImportUnitTests(root, full, out);
		} else if (/\.test\.tsx?$/u.test(entry.name)) {
			const rel = relative(root, full).replace(/\\/gu, "/");
			// The timed tests and the tool tests are not in the unit project.
			if (isTimedPerfTest(rel) || touchesTools([rel])) continue;
			const source = readFileSync(full, "utf8");
			if (NON_IMPORT_TEST_RE.test(source)) out.push(rel);
		}
	}
	return out.sort();
}

function runVitest(args) {
	const res = spawnSync(process.execPath, [VITEST, ...args], {
		cwd: ROOT,
		stdio: "inherit",
	});
	if (res.error) throw res.error;
	return res.status ?? 1;
}

/** The whole quick check of the repository at `root`; `run` runs vitest and gives its exit code. */
export function main(extraArgs, root = ROOT, run = runVitest) {
	const affectedStatus = run(["run", "--project", "unit", "--changed", BASE_REF, "--passWithNoTests", ...extraArgs]);

	const textTests = findNonImportUnitTests(root);
	const staticStatus = textTests.length > 0 ? run(["run", "--project", "unit", ...textTests]) : 0;

	const toolsStatus = touchesTools(changedPaths(root, BASE_REF)) ? run(["run", "--project", "tools"]) : 0;

	return affectedStatus || staticStatus || toolsStatus;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
	process.exit(main(process.argv.slice(2)));
}
