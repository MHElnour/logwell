import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Specs that run alone in their own Obsidian instance because they exercise
 * external file edits, recovery/renames, full 2,000-row virtual scrolling,
 * or a local port and the separate settings window.
 */
export const STANDALONE_SPECS: readonly string[] = [
	"persistence.e2e.ts",
	"perf-virtual.e2e.ts",
	"ai-apps.e2e.ts",
];

/**
 * Feature groups whose files share one Obsidian instance (one worker per inner
 * array) to reduce Obsidian startup time across the suite.
 */
export const SPEC_GROUPS: readonly (readonly string[])[] = [
	// Shell, layout, theme, Quick Add & add bar
	["shell.e2e.ts", "ui.e2e.ts", "theme.e2e.ts", "quick-add.e2e.ts", "add-bar.e2e.ts"],
	// Tasks views: details, board, sections, group-by
	["details.e2e.ts", "board.e2e.ts", "sections.e2e.ts", "group-by.e2e.ts", "pinned-tasks.e2e.ts"],
	// Time & priority views: calendar, calendar drag, matrix
	["calendar.e2e.ts", "drag.e2e.ts", "matrix.e2e.ts"],
	// Time-based & recurring: focus, habits, repeats
	["focus.e2e.ts", "habits.e2e.ts", "repeats.e2e.ts"],
	// Vault files & blocks: notes, data, task-block
	["notes.e2e.ts", "data.e2e.ts", "task-block.e2e.ts"],
];

/** Recursively lists `*.e2e.ts` files under `specsDir` as sorted POSIX paths relative to `specsDir`. */
export function discoverSpecFiles(specsDir: string = path.resolve("e2e-tests/specs")): string[] {
	const found: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.name.endsWith(".e2e.ts")) {
				found.push(path.relative(specsDir, full).split(path.sep).join("/"));
			}
		}
	};
	walk(specsDir);
	return found.sort();
}

/**
 * Builds the WebdriverIO `specs` list from `SPEC_GROUPS` and `STANDALONE_SPECS`.
 * Throws if a file is listed twice or missing on disk, and appends any ungrouped
 * `*.e2e.ts` file on disk (including subfolders) as its own standalone entry so new specs are never skipped.
 */
export function buildSpecs(
	specsDir: string = path.resolve("e2e-tests/specs"),
	groups: readonly (readonly string[])[] = SPEC_GROUPS,
	standalone: readonly string[] = STANDALONE_SPECS,
): (string | string[])[] {
	const seen = new Set<string>();
	const duplicates: string[] = [];
	const record = (name: string): void => {
		if (seen.has(name)) duplicates.push(name);
		seen.add(name);
	};

	for (const group of groups) {
		for (const name of group) record(name);
	}
	for (const name of standalone) record(name);
	if (duplicates.length > 0) {
		throw new Error(`Duplicate e2e spec(s) in spec-groups.ts: ${[...new Set(duplicates)].join(", ")}`);
	}

	const onDisk = discoverSpecFiles(specsDir);
	const diskSet = new Set(onDisk);

	const missing = [...seen].filter((name) => !diskSet.has(name)).sort();
	if (missing.length > 0) {
		throw new Error(`Missing e2e spec file(s) referenced in spec-groups.ts: ${missing.join(", ")}`);
	}

	const specPath = (name: string): string => `./e2e-tests/specs/${name}`;
	const out: (string | string[])[] = [];

	for (const group of groups) {
		if (group.length > 0) out.push(group.map(specPath));
	}
	for (const name of standalone) {
		out.push(specPath(name));
	}
	for (const name of onDisk) {
		if (!seen.has(name)) out.push(specPath(name));
	}

	return out;
}
