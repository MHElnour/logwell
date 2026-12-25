import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SPEC_GROUPS, STANDALONE_SPECS, buildSpecs, discoverSpecFiles } from "../e2e-tests/spec-groups";

const SPECS_DIR = join(import.meta.dirname, "..", "e2e-tests", "specs");

describe("e2e spec groups", () => {
	it("lists every e2e spec file on disk exactly once and references no missing files", () => {
		const onDisk = discoverSpecFiles(SPECS_DIR);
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

	it("buildSpecs appends ungrouped and subfolder files, rejects duplicates, and rejects missing files", () => {
		const dir = mkdtempSync(join(tmpdir(), "logwell-spec-groups-"));
		try {
			for (const f of ["a.e2e.ts", "b.e2e.ts", "c.e2e.ts"]) writeFileSync(join(dir, f), "");
			mkdirSync(join(dir, "nested"), { recursive: true });
			writeFileSync(join(dir, "nested", "d.e2e.ts"), "");
			expect(buildSpecs(dir, [["a.e2e.ts"]], ["b.e2e.ts"])).toEqual([
				["./e2e-tests/specs/a.e2e.ts"],
				"./e2e-tests/specs/b.e2e.ts",
				"./e2e-tests/specs/c.e2e.ts",
				"./e2e-tests/specs/nested/d.e2e.ts",
			]);
			expect(() => buildSpecs(dir, [["a.e2e.ts"]], ["a.e2e.ts"])).toThrow(/Duplicate e2e spec/);
			expect(() => buildSpecs(dir, [["missing.e2e.ts"]], [])).toThrow(/Missing e2e spec/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
