import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The timed files run in their own project, one file at a time (`npm test` runs it after the others), so the rest
// of the suite does not load the machine while they compare times measured in the same run.
const timed = [
	"tests/perf/**/*.test.ts",
	"tests/perf/**/*.test.tsx",
	"tests/ui/performance.test.tsx",
];

// The tests of the speed and duplicate-check tools. They are slow and say nothing about most changes, so they have their
// own project: `npm test` and GitHub always run it, `npm run test:changed` only when a file of the tools, the test settings or the packages changed.
export const toolTests = ["tests/ui/limits-*.test.ts", "tests/scripts/check-duplicates.test.ts"];

// Git points hooks and `git rebase --exec` at their repository with GIT_ variables, which outrank the `cwd` of the
// tests that commit in throwaway repositories. Removed here, before the workers copy the environment.
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];

export default defineConfig({
	oxc: {
		jsx: { runtime: "automatic", importSource: "preact" },
	},
	resolve: {
		// The obsidian package ships types only; tests that load src/main.ts get a stub.
		alias: { obsidian: fileURLToPath(new URL("./tests/app/obsidian-stub.ts", import.meta.url)) },
	},
	test: {
		// Obsidian's element additions for the UI tests (a no-op outside tests/ui and outside a DOM).
		setupFiles: ["tests/ui/dom-setup.ts"],
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
					exclude: ["**/node_modules/**", ...timed, ...toolTests],
					environment: "node",
				},
			},
			{
				extends: true,
				test: {
					name: "tools",
					include: toolTests,
					environment: "node",
				},
			},
			{
				extends: true,
				test: {
					name: "perf",
					include: timed,
					environment: "node",
					fileParallelism: false,
				},
			},
		],
	},
});
