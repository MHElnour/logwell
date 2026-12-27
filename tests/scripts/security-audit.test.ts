import { describe, expect, it } from "vitest";
import { judge } from "../../scripts/security-audit.mjs";

const advisory = (id: string, severity: string) => ({ name: `pkg-${id}`, severity, title: `Problem ${id}`, url: `https://github.com/advisories/${id}` });

/** An npm report: one package per advisory, and a package that only depends on the first one. */
function report(...found: ReturnType<typeof advisory>[]) {
	const vulnerabilities: Record<string, { via: unknown[] }> = {};
	for (const a of found) vulnerabilities[a.name] = { via: [a] };
	if (found[0]) vulnerabilities.parent = { via: [found[0].name] };
	return { vulnerabilities };
}

const ids = (list: { id: string }[]) => list.map((a) => a.id);

describe("security audit", () => {
	it.each([
		["a low problem in a shipped package blocks", "low", true, [], ["A"]],
		["an exception does not cover a shipped package", "low", true, ["A"], ["A"]],
		["a critical problem in a tool blocks", "critical", false, [], ["A"]],
		["a high problem in a tool blocks", "high", false, [], ["A"]],
		["a moderate problem in a tool is only listed", "moderate", false, [], []],
		["a high problem in a tool with an exception is only listed", "high", false, ["A"], []],
	])("%s", (_name, severity, shipped, excepted, blocking) => {
		const a = advisory("A", severity);
		const result = judge(report(a), shipped ? report(a) : report(), excepted.map((id) => ({ id, reason: "why" })));
		expect(ids(result.blocking)).toEqual(blocking);
		expect(ids(result.listed)).toEqual(blocking.length ? [] : ["A"]);
	});

	it("names the exceptions that no longer match anything", () => {
		expect(ids(judge(report(), report(), [{ id: "OLD", reason: "why" }]).unused)).toEqual(["OLD"]);
	});

	it("refuses an exception without a reason", () => {
		expect(() => judge(report(), report(), [{ id: "A", reason: " " }])).toThrow(/reason/);
	});

	it("fails when npm could not reach the advisories", () => {
		expect(() => judge({ message: "request failed" }, report(), [])).toThrow(/request failed/);
	});
});
