import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Quick local check while working: runs unit tests affected by changes since origin/main
// (committed, staged, unstaged or untracked), plus unit tests that read repository files as text
// or spawn standalone scripts without a JS/TS import edge. `npm test` remains the full run.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TESTS_DIR = join(ROOT, "tests");
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const BASE_REF = "origin/main";

// Static or dynamic import of Node filesystem/process modules or the stylesheet text helper.
const NON_IMPORT_TEST_RE =
	/(?:from\s+|import\s*\(\s*)["'](?:node:fs(?:\/promises)?|node:child_process|(?:[^"']*\/)?styles-helpers)["']/u;

function isTimedPerfTest(relPath) {
	return relPath.startsWith("tests/perf/") || relPath === "tests/ui/performance.test.tsx";
}

function findNonImportUnitTests(dir = TESTS_DIR, out = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			findNonImportUnitTests(full, out);
		} else if (/\.test\.tsx?$/u.test(entry.name)) {
			const rel = relative(ROOT, full).replace(/\\/gu, "/");
			if (isTimedPerfTest(rel)) continue;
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

const extraArgs = process.argv.slice(2);
const affectedStatus = runVitest(["run", "--project", "unit", "--changed", BASE_REF, "--passWithNoTests", ...extraArgs]);

const textTests = findNonImportUnitTests();
const staticStatus = textTests.length > 0 ? runVitest(["run", "--project", "unit", ...textTests]) : 0;

process.exit(affectedStatus !== 0 ? affectedStatus : staticStatus);
