import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SPEC_GROUPS, STANDALONE_SPECS, buildSpecs } from "../e2e-tests/spec-groups";

const SPECS_DIR = join(import.meta.dirname, "..", "e2e-tests", "specs");

describe("e2e spec groups", () => {
	it("lists every e2e spec file on disk exactly once and references no missing files", () => {
		const onDisk = readdirSync(SPECS_DIR)
			.filter((name) => name.endsWith(".e2e.ts"))
			.sort();
		const listed = [...SPEC_GROUPS.flat(), ...STANDALONE_SPECS];
		const duplicates = listed.filter((name, i) => listed.indexOf(name) !== i);
		expect(duplicates, "duplicate spec entries").toEqual([]);

		const listedSet = new Set(listed);
		const missingFromGroups = onDisk.filter((name) => !listedSet.has(name));
		expect(missingFromGroups, `unlisted e2e spec file(s): ${missingFromGroups.join(", ")}`).toEqual([]);

		const diskSet = new Set(onDisk);
		const missingOnDisk = listed.filter((name) => !diskSet.has(name));
		expect(missingOnDisk, `missing e2e spec file(s): ${missingOnDisk.join(", ")}`).toEqual([]);
	});

	it("keeps persistence and perf-virtual in their own Obsidian instances", () => {
		const grouped = new Set(SPEC_GROUPS.flat());
		for (const solo of ["persistence.e2e.ts", "perf-virtual.e2e.ts"]) {
			expect(STANDALONE_SPECS).toContain(solo);
			expect(grouped.has(solo)).toBe(false);
		}
	});

	it("buildSpecs appends ungrouped files as standalone entries and rejects duplicates", () => {
		const dir = mkdtempSync(join(tmpdir(), "logwell-spec-groups-"));
		try {
			mkdirSync(dir, { recursive: true });
			for (const f of ["a.e2e.ts", "b.e2e.ts", "c.e2e.ts"]) writeFileSync(join(dir, f), "");
			expect(buildSpecs(dir, [["a.e2e.ts"]], ["b.e2e.ts"])).toEqual([
				["./e2e-tests/specs/a.e2e.ts"],
				"./e2e-tests/specs/b.e2e.ts",
				"./e2e-tests/specs/c.e2e.ts",
			]);
			expect(() => buildSpecs(dir, [["a.e2e.ts"]], ["a.e2e.ts"])).toThrow(/Duplicate e2e spec/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
