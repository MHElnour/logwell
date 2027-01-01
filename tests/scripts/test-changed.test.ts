import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { changedPaths, main, touchesTools } from "../../scripts/test-changed.mjs";
import { toolTests } from "../../vitest.config";

const ROOT = join(import.meta.dirname, "..", "..");

describe("whether the quick check runs the tool tests", () => {
	it.each([
		["a file of the limits harness", "e2e-tests/limits/actions.ts"],
		["the duplicate check", "scripts/check-duplicates.mjs"],
		["what the duplicate check imports", "scripts/duplicate-rules.mjs"],
		["the types of a tool script", "scripts/duplicate-rules.d.mts"],
		["the list of known duplicates", "scripts/duplicate-baseline.json"],
		["the profiler's script", "scripts/profile.mjs"],
		["a test of the harness", "tests/ui/limits-profiler.test.ts"],
		["the helpers of those tests", "tests/ui/limits-helpers.ts"],
		["the matrix those tests read", "tests/limits/limits-matrix.csv"],
		["the test of the duplicate check", "tests/scripts/check-duplicates.test.ts"],
		["the test settings", "vitest.config.ts"],
		["the packages", "package.json"],
		["the locked package versions", "package-lock.json"],
	])("runs them for %s", (_name, path) => {
		expect(touchesTools(["src/ui/TaskRow.tsx", path])).toBe(true);
	});

	it.each([
		["no change", []],
		["the app's code", ["src/ui/TaskRow.tsx", "styles.css"]],
		["the shared UI test kit", ["tests/ui/app-helpers.tsx"]],
		["another script", ["scripts/release-check.mjs", "scripts/security-exceptions.json"]],
		["another end-to-end file", ["e2e-tests/helpers.ts"]],
		["a unit test beside the matrix", ["tests/limits/limits.test.ts"]],
		["a name that only starts alike", ["scripts/profile-notes.md", "package.json.md"]],
		["a package file in a folder", ["bridge/server/package.json"]],
	])("leaves them out for %s", (_name, paths) => {
		expect(touchesTools(paths)).toBe(false);
	});

	it("counts every test of the tools project as a file of the tools", () => {
		const files = toolTests.flatMap((pattern) => globSync(pattern, { cwd: ROOT })).map((file) => file.replaceAll("\\", "/"));

		expect(files).toContain("tests/scripts/check-duplicates.test.ts");
		expect(files.filter((file) => !touchesTools([file]))).toEqual([]);
	});
});

describe("the environment of the tests", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("#387: loading the test settings removes the repository Git points the run at", async () => {
		vi.stubEnv("GIT_DIR", join(tmpdir(), "another-repository", ".git"));
		vi.resetModules();

		await import("../../vitest.config");

		expect(process.env.GIT_DIR).toBeUndefined();
	});
});

describe("the quick check in a repository", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	/** A repository whose one commit, which `origin/main` points at, holds these files. */
	function repo(files: Record<string, string>) {
		const root = mkdtempSync(join(tmpdir(), "test-changed-"));
		dirs.push(root);
		const write = (path: string, text = "one\n") => {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		};
		const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
		git("init", "-q");
		git("config", "user.name", "t");
		git("config", "user.email", "t@example.com");
		git("config", "commit.gpgsign", "false");
		for (const [path, text] of Object.entries({ ".gitignore": "*.log\n", ...files })) write(path, text);
		git("add", ".");
		git("commit", "-qm", "start");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		return { root, write, git };
	}

	it("lists what changed since the base: committed, staged, unstaged, untracked and deleted", () => {
		const { root, write, git } = repo({ "same.ts": "one\n", "edited.ts": "one\n", "gone.ts": "one\n", "moved.ts": "moved\n" });
		write("committed.ts");
		git("mv", "moved.ts", "moved-to.ts");
		git("add", ".");
		git("commit", "-qm", "next");
		write("staged.ts");
		git("add", "staged.ts");
		write("edited.ts", "two\n");
		rmSync(join(root, "gone.ts"));
		write("e2e-tests/limits/a new file.ts");
		write("ignored.log");

		expect([...new Set(changedPaths(root, "origin/main"))].sort()).toEqual([
			"committed.ts",
			"e2e-tests/limits/a new file.ts",
			"edited.ts",
			"gone.ts",
			"moved-to.ts",
			"moved.ts",
			"staged.ts",
		]);
	});

	const READS_FILES = 'import { readFileSync } from "node:fs";\n';
	const TESTS = {
		"tests/text.test.ts": READS_FILES,
		"tests/perf/timed.test.ts": READS_FILES,
		"tests/ui/limits-profiler.test.ts": READS_FILES,
		"tests/scripts/check-duplicates.test.ts": READS_FILES,
	};

	it.each([
		["a file of the tools also runs them", "e2e-tests/limits/actions.ts", [["run", "--project", "tools"]]],
		["a file of the app does not run them", "src/ui/TaskRow.tsx", []],
	])("after a change: %s", (_name, path, toolRuns) => {
		const { root, write } = repo(TESTS);
		write(path);
		const runs: (readonly string[])[] = [];

		const status = main(["--silent"], root, (args) => {
			runs.push(args);
			return 0;
		});

		expect(status).toBe(0);
		// The tool tests read files too, but only the `tools` project holds them, and the timed tests run elsewhere.
		expect(runs).toEqual([["run", "--project", "unit", "--changed", "origin/main", "--passWithNoTests", "--silent"], ["run", "--project", "unit", "tests/text.test.ts"], ...toolRuns]);
	});

	it("fails when the tool tests fail", () => {
		const { root, write } = repo(TESTS);
		write("scripts/check-duplicates.mjs");

		expect(main([], root, (args) => (args.includes("tools") ? 1 : 0))).toBe(1);
	});
});
