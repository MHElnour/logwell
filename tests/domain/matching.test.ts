import { describe, expect, it } from "vitest";
import { filterByQuery, matchedParts } from "../../src/domain/matching";

describe("filterByQuery ranking", () => {
	it("lists prefix matches before substring matches before subsequence matches, whatever the input order", () => {
		const names = ["Wide orange road", "Deep work", "Worker", "Network", "W o r"];
		// "wor": Worker and "W o r" start with it (prefix), "Deep work" and "Network" contain it,
		// "Wide orange road" only has w, o, r in order.
		expect(filterByQuery(names, (n) => n, "wor")).toEqual(["Worker", "W o r", "Deep work", "Network", "Wide orange road"]);
	});
});

describe("filterByQuery", () => {
	const names = ["Work", "Deep work", "Home", "Study"];
	it("ranks prefix before substring before fuzzy and is case-insensitive", () => {
		expect(filterByQuery(names, (n) => n, "WOR")).toEqual(["Work", "Deep work"]);
		expect(filterByQuery(names, (n) => n, "dpw")).toEqual(["Deep work"]);
	});
	it("empty query lists all up to the limit", () => {
		expect(filterByQuery(names, (n) => n, "", 2)).toEqual(["Work", "Deep work"]);
	});
	it("no match gives nothing", () => {
		expect(filterByQuery(names, (n) => n, "zzz")).toEqual([]);
	});
	it("compares names as list names are matched: spaces, - and _ ignored, a decomposed accent equal to a composed one", () => {
		expect(filterByQuery(["Side_projects", "Café plans"], (n) => n, "side-pro")).toEqual(["Side_projects"]);
		expect(filterByQuery(["Side_projects", "Café plans"], (n) => n, "café")).toEqual(["Café plans"]);
	});
});

describe("matchedParts", () => {
	it.each<{ name: string; label: string; query: string; shown: string }>([
		{ name: "a prefix", label: "Call the bank", query: "cal", shown: "[Cal]l the bank" },
		{ name: "a run in the middle", label: "Deep work", query: "WOR", shown: "Deep [wor]k" },
		{ name: "the first of two runs", label: "Work at work", query: "work", shown: "[Work] at work" },
		{ name: "letters in order", label: "Deep work", query: "dpw", shown: "[D]ee[p] [w]ork" },
		{ name: "a run over a space, which itself is not marked", label: "Call the bank", query: "l t", shown: "Cal[l] [t]he bank" },
		{ name: "a letter with its accent, however it is written", label: "Cafe\u0301 plans", query: "caf\u00e9", shown: "[Cafe\u0301] plans" },
		{ name: "an emoji before the match", label: "\u{1F389} Party", query: "par", shown: "\u{1F389} [Par]ty" },
		{ name: "nothing typed", label: "Home", query: " ", shown: "Home" },
		{ name: "no match", label: "Home", query: "zz", shown: "Home" },
		{ name: "a letter that depends on its neighbors: nothing is marked", label: "\u039f\u0394\u039f\u03a3 plan", query: "plan", shown: "\u039f\u0394\u039f\u03a3 plan" },
	])("#4: marks $name", ({ label, query, shown }) => {
		const parts = matchedParts(label, query);
		expect(parts.map((p) => (p.isMatch ? `[${p.text}]` : p.text)).join("")).toBe(shown);
		expect(parts.map((p) => p.text).join("")).toBe(label);
	});
});
