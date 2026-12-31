import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "../scripts/release-check.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO_BLOB_PREFIX = "https://github.com/MHElnour/logwell/blob/main/";

// README and the pages of docs/ that Git tracks: docs/development/ also holds files that are not part of the repository.
const PAGES = execFileSync("git", ["ls-files", "-z", "--", "README.md", "docs/*.md"], { cwd: REPO_ROOT, encoding: "utf8" })
	.split("\0")
	.filter(Boolean);

function stripFencedCodeAndComments(markdown: string): string {
	return stripComments(markdown).replace(/```[\s\S]*?```/gu, "");
}

function githubSlug(heading: string): string {
	return heading
		.replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
		.replace(/[`*_~]/gu, "")
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s-]/gu, "")
		.replace(/\s/gu, "-");
}

function headingSlugsOf(markdown: string): Set<string> {
	const slugs = new Set<string>();
	const counts = new Map<string, number>();
	for (const line of stripFencedCodeAndComments(markdown).split(/\r?\n/u)) {
		const m = /^#{1,6}\s+(.+?)\s*$/u.exec(line);
		if (m === null) continue;
		const base = githubSlug(m[1]!);
		const seen = counts.get(base) ?? 0;
		counts.set(base, seen + 1);
		slugs.add(seen === 0 ? base : `${base}-${seen}`);
	}
	return slugs;
}

describe("links in the README and the docs", () => {
	it("are checked on every tracked page", () => {
		expect(PAGES).toEqual(expect.arrayContaining(["README.md", "docs/README.md", "docs/ai-apps.md", "docs/development/architecture.md"]));
		expect(PAGES.filter((page) => page !== "README.md" && !page.startsWith("docs/"))).toEqual([]);
	});

	it.each(PAGES)("every local link and heading anchor in %s resolves", (relPath) => {
		const cleaned = stripFencedCodeAndComments(readFileSync(join(REPO_ROOT, relPath), "utf8"));
		const broken: string[] = [];

		for (const match of cleaned.matchAll(/\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu)) {
			if (match.index > 0 && cleaned[match.index - 1] === "!") continue;
			const rawTarget = match[1]!;
			if (/^mailto:/iu.test(rawTarget)) continue;

			let targetPath: string;
			let anchor = "";
			if (rawTarget.startsWith(REPO_BLOB_PREFIX)) {
				const localPart = rawTarget.slice(REPO_BLOB_PREFIX.length);
				const hashIdx = localPart.indexOf("#");
				const filePart = hashIdx < 0 ? localPart : localPart.slice(0, hashIdx);
				anchor = hashIdx < 0 ? "" : localPart.slice(hashIdx + 1);
				targetPath = join(REPO_ROOT, filePart);
			} else if (/^[a-z][a-z0-9+.-]*:/iu.test(rawTarget)) {
				continue;
			} else {
				const hashIdx = rawTarget.indexOf("#");
				const filePart = hashIdx < 0 ? rawTarget : rawTarget.slice(0, hashIdx);
				anchor = hashIdx < 0 ? "" : rawTarget.slice(hashIdx + 1);
				targetPath = filePart === "" ? join(REPO_ROOT, relPath) : resolve(dirname(join(REPO_ROOT, relPath)), filePart);
			}

			if (!existsSync(targetPath)) {
				broken.push(`${rawTarget} (missing file)`);
				continue;
			}
			if (anchor !== "" && targetPath.endsWith(".md")) {
				const slugs = headingSlugsOf(readFileSync(targetPath, "utf8"));
				if (!slugs.has(anchor.toLowerCase())) {
					broken.push(`${rawTarget} (missing heading #${anchor})`);
				}
			}
		}

		expect(broken).toEqual([]);
	});
});
