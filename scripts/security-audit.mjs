#!/usr/bin/env node
// Fails when a package Logwell uses has a known security problem. Node and npm only.
//
//   node scripts/security-audit.mjs
//
// - A package that ships inside the plugin: any problem fails.
// - A package that only builds or tests it: a high or critical problem fails, others are listed.
//
// When a fixed version exists, update the package (or raise it under `overrides` in package.json). Only when
// there is none, add the advisory to security-exceptions.json with a `reason` that says why it cannot do harm here.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BLOCKING_FOR_TOOLS = ["high", "critical"];

/** Every advisory in an `npm audit --json` report, once each. Throws when the report is not one. */
export function advisories(report) {
	if (!report?.vulnerabilities) throw new Error(`npm audit gave no report: ${report?.message ?? "unknown error"}`);
	const found = new Map();
	for (const { via } of Object.values(report.vulnerabilities)) {
		// A text entry only names another package of the report, which carries the advisory itself.
		for (const a of via) if (typeof a !== "string") found.set(a.url, { id: a.url.split("/").at(-1), package: a.name, severity: a.severity, title: a.title, url: a.url });
	}
	return [...found.values()];
}

/** Sorts what the two reports found into what fails the check and what is only listed. */
export function judge(all, shipped, exceptions) {
	for (const e of exceptions) if (!e.id || !e.reason?.trim()) throw new Error(`An exception needs an id and a reason: ${JSON.stringify(e)}`);
	const everything = advisories(all);
	const inPlugin = advisories(shipped);
	const shippedIds = new Set(inPlugin.map((a) => a.id));
	const excepted = new Set(exceptions.map((e) => e.id));
	const tools = everything.filter((a) => !shippedIds.has(a.id));
	const blocks = (a) => BLOCKING_FOR_TOOLS.includes(a.severity) && !excepted.has(a.id);
	const present = new Set([...inPlugin, ...tools].map((a) => a.id));
	return {
		// An exception never covers what users get.
		blocking: [...inPlugin, ...tools.filter(blocks)],
		listed: tools.filter((a) => !blocks(a)),
		unused: exceptions.filter((e) => !present.has(e.id)),
	};
}

/**
 * How to start npm without a shell, as a program and its first arguments. On Windows `npm` is a `.cmd` file, which
 * cannot be started that way, so Node runs npm's own script: the one `npm run` names, else the one installed with Node.
 */
export function npmCommand(env, platform, node) {
	const script = env.npm_execpath ?? (platform === "win32" ? join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js") : undefined);
	return script === undefined ? ["npm"] : [node, script];
}

function audit(root, ...args) {
	const [command, ...first] = npmCommand(process.env, process.platform, process.execPath);
	// npm exits with 1 when it finds something, so the report decides and not the exit code.
	const { stdout, error } = spawnSync(command, [...first, "audit", "--json", ...args], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	if (error) throw error;
	return JSON.parse(stdout);
}

function main(root) {
	const exceptions = JSON.parse(readFileSync(join(root, "scripts", "security-exceptions.json"), "utf8"));
	const { blocking, listed, unused } = judge(audit(root), audit(root, "--omit=dev"), exceptions);
	const line = (a) => `  ${a.severity}  ${a.package}: ${a.title}\n    ${a.url}`;
	if (listed.length) console.log(`Known, not blocking (build and test tools):\n${listed.map(line).join("\n")}`);
	for (const e of unused) console.log(`No longer needed in security-exceptions.json: ${e.id}`);
	if (blocking.length) {
		console.error(`Packages with known security problems:\n${blocking.map(line).join("\n")}`);
		return 1;
	}
	console.log("security-audit: ok");
	return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
	process.exitCode = main(resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), ".."));
}
