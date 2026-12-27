#!/usr/bin/env node
// Finds code in src/ that repeats what another place already owns (`npm run check:duplicates`; CI runs it next to lint).
// The comparison is in duplicate-rules.mjs. The patterns that name one owner (date math, clamp, plural, …) are lint
// rules instead: FENCES in eslint.config.mjs.
//
//   node scripts/check-duplicates.mjs                 every finding that the baseline does not list is an error
//   node scripts/check-duplicates.mjs --since <ref>   also lists each new top-level symbol with the existing symbols
//                                                     most like it, and new fields that nothing reads
//
// duplicate-baseline.json lists the copies that were there before this check. An entry whose copy is gone is an error
// until it is removed; an entry whose code moved gets the new file. A finding is fixed by using the owner. When two
// pieces are alike on purpose, list them with an `accepted` text that says why both exist: --since prints each new one
// for the review, and fails for one without it.
// When a finding is simply wrong, make the rule in duplicate-rules.mjs more exact and add the case to
// tests/scripts/check-duplicates.test.ts.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { declaredNames, findDuplicates, relatives } from "./duplicate-rules.mjs";

const BASELINE = "scripts/duplicate-baseline.json";
const READERS = ["tests", "e2e-tests", "scripts", "bridge"];
const RULES = {
	copy: "the same code",
	similar: "nearly the same function",
	platform: "the same rarely used platform calls",
	type: "the same type written out",
	text: "the same text or pattern written out",
	unused: "an export that nothing uses",
};

/** Every file under `dirs` whose name `pattern` matches: path from the root -> text. */
function readTree(root, dirs, pattern) {
	const out = new Map();
	for (const dir of dirs) {
		for (const entry of readdirSync(join(root, dir), { recursive: true, withFileTypes: true })) {
			if (!entry.isFile() || !pattern.test(entry.name)) continue;
			const path = join(entry.parentPath, entry.name);
			out.set(path.slice(root.length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8"));
		}
	}
	return out;
}

/** The places of a list as one text, whatever their order. */
const placesKey = (places) => [...places].sort().join(" + ");
const placesOf = (finding) => finding.sites.map((s) => `${s.file} ${s.name}`);

/** Takes `value` out of `list`; false when it is not there. */
function take(list, value) {
	const i = list.indexOf(value);
	if (i !== -1) list.splice(i, 1);
	return i !== -1;
}

/** Whether every place of `part` is in `whole`, counting a place that appears twice. */
function within(part, whole) {
	const left = [...whole];
	return part.every((place) => take(left, place));
}

/** The name of a place, "src/a.ts name", without its file. */
const nameIn = (place) => place.slice(place.indexOf(" ") + 1);

/**
 * What the findings and the baseline disagree on. `fresh`: findings no entry covers, or that grew. `stale`: entries
 * whose copy is gone, or that name more places than are left.
 */
export function compareWithBaseline(findings, baseline) {
	const matches = (finding, entry) => finding.rule === entry.rule && within(placesOf(finding), entry.places);
	const fresh = findings.filter((f) => f.firm && !baseline.some((e) => matches(f, e) && f.size <= e.size));
	const stale = baseline.filter((e) => !findings.some((f) => f.rule === e.rule && within(e.places, placesOf(f))));
	return { fresh, stale };
}

/**
 * The entries of `baseline` that no entry of `before` covers: one with the same rule, at least its places and at least
 * its size. The file of a place may differ, because code moves; so each entry covers only one, the smallest that fits.
 */
export function addedEntries(baseline, before) {
	const left = [...before].sort((a, b) => a.places.length - b.places.length || a.size - b.size);
	return baseline.filter((e) => !take(left, left.find((b) => b.rule === e.rule && e.size <= b.size && within(e.places.map(nameIn), b.places.map(nameIn)))));
}

const describe = (f) => `${RULES[f.rule]}\n${f.sites.map((s) => `    ${s.file}:${s.line} ${s.name}`).join("\n")}\n    > ${f.code}`;

const git = (root, args, input) => execFileSync("git", args, { cwd: root, input, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"] });

/** The state of src/ and the baseline where this branch left `ref`; null when there is no such commit. */
function stateAt(root, ref) {
	let base = ref;
	try {
		git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
	} catch {
		return null;
	}
	try {
		base = git(root, ["merge-base", ref, "HEAD"]).trim();
	} catch {
		// A shallow clone has no common commit; the ref itself is close enough.
	}
	const paths = git(root, ["ls-tree", "-r", "--name-only", base, "src"]).split("\n").filter((p) => /\.tsx?$/u.test(p));
	const changed = new Set(git(root, ["diff", "--name-only", "--no-renames", base, "--", "src"]).split("\n"));
	const sources = new Map(paths.map((p) => [p, changed.has(p) ? git(root, ["show", `${base}:${p}`]) : readFileSync(join(root, p), "utf8")]));
	const hasBaseline = git(root, ["ls-tree", "--name-only", base, BASELINE]).trim() !== "";
	return { sources, baseline: hasBaseline ? JSON.parse(git(root, ["show", `${base}:${BASELINE}`])) : null };
}

/**
 * The new symbols with their nearest relatives, and the new fields nobody reads, as text. New is a name that its file
 * did not have, unless another file lost that name: then it only moved.
 */
function reviewList({ symbols, unreadFields }, sources, sourcesBefore) {
	const before = declaredNames(sourcesBefore);
	const now = declaredNames(sources);
	const moved = [...before].filter((place) => !now.has(place)).map(nameIn);
	const isNew = (file, name) => !before.has(`${file} ${name}`) && !take(moved, name);
	const added = new Set(symbols.filter((s) => isNew(s.file, s.name)));
	const existing = symbols.filter((s) => !added.has(s));
	const lines = [...added].map((s) => {
		const like = relatives(s, existing).map((r) => `\n    like ${r.file}:${r.line} ${r.name}`);
		return `${s.file}:${s.line} ${s.name}${like.length === 0 ? "\n    like nothing in src/" : like.join("")}`;
	});
	const fields = unreadFields.filter((f) => isNew(f.file, f.field)).map((f) => `${f.file}:${f.line} ${f.field}`);
	return { lines, fields };
}

export function main(argv, root, print = console.log) {
	const at = argv.indexOf("--since");
	const ref = at === -1 ? null : argv[at + 1];
	if ((at !== -1 && !ref) || argv.length !== (at === -1 ? 0 : 2)) {
		print("Usage: check-duplicates.mjs [--since <ref>]");
		return 2;
	}
	const before = ref === null ? null : stateAt(root, ref);
	if (ref !== null && before === null) {
		print(`check-duplicates: "${ref}" is no commit here; fetch it or name another one`);
		return 2;
	}
	const sources = readTree(root, ["src"], /\.tsx?$/u);
	const words = new Set();
	for (const text of readTree(root, READERS, /\.(?:[cm]?[jt]s|tsx)$/u).values()) for (const m of text.matchAll(/[\w$]+/gu)) words.add(m[0]);
	const baseline = JSON.parse(readFileSync(join(root, BASELINE), "utf8"));
	const result = findDuplicates(sources, root, (name) => words.has(name));
	const { fresh, stale } = compareWithBaseline(result.findings, baseline);
	let errors = fresh.length + stale.length;

	if (before !== null) {
		const { lines, fields } = reviewList(result, sources, before.sources);
		if (lines.length > 0) print(`New since ${ref}, each with what it is most like. Use the existing one where it fits:\n\n${lines.join("\n")}\n`);
		if (fields.length > 0) print(`New fields that src/ stores and never reads (a value that only leaves the app is fine):\n\n${fields.join("\n")}\n`);
		for (const e of before.baseline === null ? [] : addedEntries(baseline, before.baseline)) {
			const what = `    ${e.rule}: ${placesKey(e.places)}\n`;
			if (e.accepted?.trim()) print(`accepted: ${e.accepted.trim()}\n${what}`);
			else {
				errors++;
				print(`error: this entry is new in ${BASELINE}, or larger, and has no \`accepted\` text. Use the owner, or say there why both exist\n${what}`);
			}
		}
	}
	for (const f of fresh) print(`error: ${describe(f)}\n`);
	for (const e of stale) print(`error: this copy is gone or has fewer places; remove or shorten its entry in ${BASELINE}\n    ${e.rule}: ${placesKey(e.places)}\n`);
	if (fresh.length > 0) print("Use the one that is there, or extend it, and delete the second one. When both have to exist, list them in the baseline with an `accepted` reason.");
	print(`check-duplicates: ${errors === 0 ? "ok" : `${errors} error${errors === 1 ? "" : "s"}`} (${sources.size} files, ${baseline.length} known copies)`);
	return errors === 0 ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
	process.exitCode = main(process.argv.slice(2), resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), ".."));
}
