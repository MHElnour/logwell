import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Quick local check while working: runs unit tests affected by changes since origin/main
// (committed, staged, unstaged or untracked), plus unit tests that read repository files as text
// or spawn standalone scripts without a JS/TS import edge. `npm test` remains the full run.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const BASE_REF = "origin/main";

// Fast text-reading and non-import tests that vitest --changed cannot discover via imports.
const ALWAYS_RUN = [
	// Stylesheet section and hygiene tests (read styles.css via tests/ui/styles-helpers.ts)
	"tests/ui/calendar-styles.test.ts",
	"tests/ui/focus-styles.test.ts",
	"tests/ui/habits-styles.test.ts",
	"tests/ui/layout-styles.test.ts",
	"tests/ui/repeat-styles.test.ts",
	"tests/ui/settings-styles.test.ts",
	"tests/ui/sync-styles.test.ts",
	"tests/ui/task-block-styles.test.ts",
	// Source-rule and repo-structure checks
	"tests/parsing/source-rules.test.ts",
	"tests/ui/source-rules.test.ts",
	"tests/e2e-specs.test.ts",
	// Release docs/scripts, CSV/seed files, and standalone bridge script
	"tests/release/release-check.test.ts",
	"tests/limits/limits.test.ts",
	"tests/persistence/load-repairs.test.ts",
	"tests/bridge/mcpb-bridge.test.ts",
];

// UI tests that read styles.css indirectly alongside component mounts; run when styles.css changed.
const STYLES_UI_TESTS = [
	"tests/ui/aria-tooltips.test.tsx",
	"tests/ui/calendar-drag.test.tsx",
	"tests/ui/matrix.test.tsx",
	"tests/ui/perf-virtual-list.test.tsx",
	"tests/ui/popover.test.tsx",
	"tests/ui/shell.test.tsx",
	"tests/ui/task-row.test.tsx",
];

// Tests that read frozen schema fixtures from tests/fixtures/ directly.
const FIXTURE_TESTS = [
	"tests/persistence/migrations.test.ts",
	"tests/persistence/sync-links.test.ts",
	"tests/app/priority.test.ts",
	"tests/obsidian/session-lifecycle.test.ts",
];

function changedPaths() {
	const files = new Set();
	for (const args of [
		["diff", "--name-only", `${BASE_REF}...HEAD`],
		["diff", "--cached", "--name-only"],
		["ls-files", "--other", "--modified", "--exclude-standard"],
	]) {
		const res = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
		if (res.status !== 0) return null;
		for (const line of res.stdout.split(/\r?\n/u)) {
			const trimmed = line.trim();
			if (trimmed !== "") files.add(trimmed.replace(/\\/gu, "/"));
		}
	}
	return files;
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
if (affectedStatus !== 0) process.exit(affectedStatus);

const changed = changedPaths();
const staticTests = [...ALWAYS_RUN];
if (changed === null || changed.has("styles.css")) {
	staticTests.push(...STYLES_UI_TESTS);
}
if (changed === null || [...changed].some((p) => p.startsWith("tests/fixtures/"))) {
	staticTests.push(...FIXTURE_TESTS);
}

const staticStatus = runVitest(["run", "--project", "unit", ...new Set(staticTests)]);
process.exit(staticStatus);
