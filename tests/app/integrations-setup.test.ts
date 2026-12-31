import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	APP_NAMES,
	APP_ORDER,
	DEFAULT_AI_APPS_PORT,
	KEY_PLACEHOLDER,
	TEST_QUESTION,
	buildAppSetup,
	extensionDownloadUrl,
	formatKeyLists,
	formatKeySubtitle,
	type SetupTextPart,
} from "../../src/app/integrations/setup";
import { ACTIVITY_OUTCOME_LABELS, MAX_ACTIVITY_ENTRIES, TOOL_ERROR_CODES, type KeyApp } from "../../src/app/integrations/keys";
import { MAX_CHOICES_IN_ERROR, MAX_RESPONSE_BYTES } from "../../src/app/integrations/toolInput";
import {
	DEFAULT_LIMIT,
	MAX_SUBTASKS,
	OVERVIEW_LISTS_MAX_BYTES,
	toolDisplayLabel,
} from "../../src/app/integrations/tools";
import { MAX_LIMIT, MAX_QUERY_LENGTH, TOOL_DEFINITIONS, TOOL_LABELS } from "../../src/app/integrations/toolSchemas";
import { MAX_PROBLEMS } from "../../src/app/integrations/writeTools";
import { MAX_BODY_BYTES } from "../../src/obsidian/aiAppsServer";
import { type Category, INBOX_ID, INBOX_NAME } from "../../src/domain/types";
import { formatInstant } from "../../src/ui/format";

const plainText = (parts: readonly SetupTextPart[]): string =>
	parts.map((p) => (typeof p === "string" ? p : p.text)).join("");

/** The commands, paths and names a step sets apart from its sentence. */
const marked = (parts: readonly SetupTextPart[] = []): string[] => parts.flatMap((p) => (typeof p === "string" ? [] : [p.text]));

const FAKE_KEY = "lwk_testkey_0123456789abcdef";

describe("AI app setup guide builder (#282)", () => {
	const apps: readonly KeyApp[] = APP_ORDER;
	const ports = [27125, 28400] as const;
	const secrets = [FAKE_KEY, null] as const;
	const replacedFlags = [false, true] as const;

	const matrix = apps.flatMap((app) =>
		ports.flatMap((port) =>
			secrets.flatMap((secret) =>
				replacedFlags.map((replaced) => ({ app, port, secret, replaced })),
			),
		),
	);

	it.each(matrix)(
		"builds the commands, addresses and copied texts for $app (port=$port, key=$secret, replaced=$replaced)",
		({ app, port, secret, replaced }) => {
			const guide = buildAppSetup({ app, port, secret, replaced, version: "0.5.0" });
			const shown = secret ?? KEY_PLACEHOLDER;
			const url = `http://127.0.0.1:${port}/mcp`;

			expect(guide.title).toBe(`Set up ${APP_NAMES[app]}`);

			const lastStep = plainText(guide.steps[guide.steps.length - 1]!.text);
			expect(lastStep).toContain(`“${TEST_QUESTION}”`);

			if (app === "claude-code") {
				const add = `claude mcp add --scope user --transport http logwell ${url} --header "Authorization: Bearer ${shown}"`;
				const expectedCmd = replaced ? `claude mcp remove logwell --scope user\n${add}` : add;
				expect(guide.steps).toHaveLength(3);
				expect(guide.steps[0]!.code).toBe(expectedCmd);
				expect(marked(guide.steps[1]!.text)).toEqual(["claude mcp list"]);
				expect(guide.steps[0]!.copyText).toBe(secret === null ? undefined : expectedCmd);
				expect(guide.steps[0]!.copyLabel).toBe(secret === null ? undefined : "Copy command");
				return;
			}

			if (app === "claude-desktop") {
				if (replaced) {
					expect(guide.steps).toHaveLength(3);
					expect(guide.steps[1]!.copyText).toBe(secret === null ? undefined : shown);
					expect(guide.steps[1]!.copyLabel).toBe(secret === null ? undefined : "Copy key");
				} else {
					expect(guide.steps).toHaveLength(5);
					expect(guide.steps[0]!.download).toEqual({
						label: "Download extension",
						url: extensionDownloadUrl("0.5.0"),
					});
					expect(guide.steps[0]!.download!.url).toBe(
						"https://github.com/MHElnour/logwell/releases/download/0.5.0/logwell-claude-desktop.mcpb",
					);

					const step2 = guide.steps[1]!;
					expect(step2.code).toBe("claude://claude.ai/settings/desktop/extensions");
					expect(step2.download).toBeUndefined();
					expect(step2.copyText).toBeUndefined();
					expect(step2.copyLabel).toBeUndefined();

					expect(guide.steps[2]!.download).toBeUndefined();
					expect(guide.steps[2]!.copyText).toBeUndefined();

					// A port other than the usual one is named where the key goes.
					expect(plainText(guide.steps[3]!.text).includes(String(port))).toBe(port !== DEFAULT_AI_APPS_PORT);
					expect(guide.steps[3]!.copyText).toBe(secret === null ? undefined : shown);
					expect(guide.steps[3]!.copyLabel).toBe(secret === null ? undefined : "Copy key");
				}
				return;
			}

			// VS Code: parse the code/copy text as JSON and verify exact structure.
			const expectedJson = JSON.stringify(
				{ mcpServers: { logwell: { type: "http", url, headers: { Authorization: `Bearer ${shown}` } } } },
				null,
				2,
			);
			expect(guide.steps).toHaveLength(4);
			expect(guide.steps[1]!.code).toBe(expectedJson);
			expect(JSON.parse(guide.steps[1]!.code!)).toEqual({
				mcpServers: {
					logwell: { type: "http", url, headers: { Authorization: `Bearer ${shown}` } },
				},
			});
			expect(guide.steps[1]!.copyText).toBe(secret === null ? undefined : expectedJson);
			expect(guide.steps[1]!.copyLabel).toBe(secret === null ? undefined : "Copy text");
			expect(marked(guide.steps[0]!.text)).toEqual(["~/.copilot/mcp-config.json"]);
			expect(marked(guide.steps[0]!.subtext)).toEqual(["%USERPROFILE%\\.copilot\\mcp-config.json"]);
			expect(marked(guide.steps[2]!.text)).toContain("MCP: List Servers");
		},
	);

	it("never tells users to double-click in any app setup step", () => {
		for (const app of APP_ORDER) {
			for (const replaced of [false, true]) {
				const guide = buildAppSetup({ app, port: DEFAULT_AI_APPS_PORT, secret: FAKE_KEY, replaced, version: "0.5.0" });
				for (const step of guide.steps) {
					const combined = [plainText(step.text), plainText(step.subtext ?? []), step.code ?? ""].join(" ");
					expect(combined).not.toMatch(/double[- ]?click/i);
				}
			}
		}
	});

	it("formats key lists in sidebar order, handles deleted lists and builds key subtitles", () => {
		const cat = (id: string, name: string, sortKey: string, isInbox = false): Category => ({
			id,
			name,
			icon: null,
			color: null,
			nameKey: name.toLowerCase(),
			isInbox,
			sortKey,
			createdAt: "2026-12-24T00:00:00.000Z",
			modifiedAt: "2026-12-24T00:00:00.000Z",
		});
		const categories = new Map<string, Category>([
			[INBOX_ID, cat(INBOX_ID, INBOX_NAME, "0", true)],
			["l-home", cat("l-home", "Home", "a")],
			["l-work", cat("l-work", "Work", "b")],
			["l-health", cat("l-health", "Health", "c")],
		]);

		expect(formatKeyLists("all", categories)).toBe("All lists");
		expect(formatKeyLists(["l-home"], categories)).toBe("Home");
		expect(formatKeyLists(["l-health", "l-home"], categories)).toBe("Home, Health");
		expect(formatKeyLists(["l-health", "l-work", "l-home", INBOX_ID], categories)).toBe("Inbox and 3 more lists");
		expect(formatKeyLists(["deleted-id"], categories)).toBe("No lists left");
		expect(formatKeyLists([], categories)).toBe("No lists left");

		expect(formatKeySubtitle({ name: "Claude Code", app: "claude-code", access: "read", lists: "all" }, categories)).toBe(
			"Read only · All lists",
		);
		expect(formatKeySubtitle({ name: "Claude Code", app: "claude-code", access: "write", lists: "all" }, categories)).toBe(
			"Read and write · All lists",
		);
		expect(
			formatKeySubtitle({ name: "Claude Desktop at home", app: "claude-desktop", access: "read", lists: ["l-home", "l-health"] }, categories),
		).toBe("Claude Desktop · Read only · Home, Health");
		expect(
			formatKeySubtitle({ name: "Editor", app: "vs-code", access: "write", lists: ["l-work"] }, categories),
		).toBe("VS Code · Read and write · Work");
	});

	it("provides human labels for every tool name and every activity outcome, and formats relative instants", () => {
		expect(toolDisplayLabel("logwell_get_overview")).toBe("Read lists and counts");
		expect(toolDisplayLabel("logwell_find_tasks")).toBe("Search tasks");
		expect(toolDisplayLabel("logwell_get_task")).toBe("Read one task");
		for (const label of Object.values(TOOL_LABELS)) {
			expect(label.length).toBeGreaterThan(2);
		}

		expect(ACTIVITY_OUTCOME_LABELS.ok).toBe("OK");
		expect(ACTIVITY_OUTCOME_LABELS.not_found).toBe("Not found");
		expect(ACTIVITY_OUTCOME_LABELS.rate_limited).toBe("Limit reached");
		expect(ACTIVITY_OUTCOME_LABELS.internal_error.length).toBeGreaterThan(0);
		for (const code of TOOL_ERROR_CODES) {
			expect(ACTIVITY_OUTCOME_LABELS[code].length).toBeGreaterThan(0);
		}

		// Relative instant formatting in display zone (Europe/Berlin is UTC+1 in December).
		expect(formatInstant("2026-12-24T19:41:00.000Z", "Europe/Berlin", "2026-12-24")).toBe("Today 20:41");
		expect(formatInstant("2026-12-23T20:30:00.000Z", "Europe/Berlin", "2026-12-24")).toBe("Yesterday 21:30");
		expect(formatInstant("2026-12-22T08:12:00.000Z", "Europe/Berlin", "2026-12-24")).toBe("Tue, Dec 22 09:12");
		// Existing 2-argument form is unchanged.
		expect(formatInstant("2026-12-22T08:12:00.000Z", "Europe/Berlin")).toBe("Dec 22, 2026, 09:12");
	});
});

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

function readRepoDoc(relPath: string): string {
	return readFileSync(join(REPO_ROOT, relPath), "utf8");
}

function extractSection(markdown: string, headingLine: string, level: 2 | 3): string {
	const lines = markdown.split(/\r?\n/u);
	const start = lines.findIndex((line) => line.trim() === headingLine);
	if (start < 0) throw new Error(`Missing heading "${headingLine}".`);
	const stopRe = level === 2 ? /^##\s+/u : /^#{2,3}\s+/u;
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (stopRe.test(lines[i]!)) {
			end = i;
			break;
		}
	}
	return lines.slice(start + 1, end).join("\n");
}

interface ObjectSchema {
	readonly properties: Record<string, unknown>;
	readonly required?: readonly string[];
}

/** The field names of the one table in a section, and those of them it marks as required. */
function tableFields(section: string): { all: string[]; required: string[] } {
	const rows = section
		.split(/\r?\n/u)
		.filter((line) => line.startsWith("|"))
		.slice(2); // skip header and separator
	const all = new Set<string>();
	const required = new Set<string>();
	for (const row of rows) {
		const cols = row.split("|").slice(1, -1).map((c) => c.trim());
		for (const [, name] of (cols[0] ?? "").matchAll(/`([^`]+)`/gu)) {
			all.add(name!);
			if (/required/iu.test(cols[1] ?? "")) required.add(name!);
		}
	}
	return { all: [...all].sort(), required: [...required].sort() };
}

const schemaFields = (schema: ObjectSchema) => ({
	all: Object.keys(schema.properties).sort(),
	required: [...(schema.required ?? [])].sort(),
});

function extractJsonBlocks(markdown: string): unknown[] {
	const out: unknown[] = [];
	for (const m of markdown.matchAll(/```json\s*\r?\n([\s\S]*?)```/gu)) {
		out.push(JSON.parse(m[1]!) as unknown);
	}
	return out;
}

describe("AI apps documentation matches the code (#282)", () => {
	const setupCases = APP_ORDER.flatMap((app) => [
		{ app, replaced: false },
		{ app, replaced: true },
	]);

	it.each(setupCases)("docs/ai-apps.md matches buildAppSetup for $app (replaced=$replaced)", ({ app, replaced }) => {
		const doc = readRepoDoc("docs/ai-apps.md");
		const appName = APP_NAMES[app];
		const guideNoKey = buildAppSetup({ app, port: DEFAULT_AI_APPS_PORT, secret: null, replaced, version: "0.5.0" });
		const guideWithKey = buildAppSetup({ app, port: DEFAULT_AI_APPS_PORT, secret: FAKE_KEY, replaced, version: "0.5.0" });

		const firstTimeSection = extractSection(doc, `### ${appName}`, 3);
		let section: string;
		if (!replaced) {
			section = firstTimeSection;
			const stepLines = section.split(/\r?\n/u).filter((line) => /^\d+\.\s+/u.test(line));
			expect(stepLines).toHaveLength(guideNoKey.steps.length);
			expect(section).toContain(TEST_QUESTION);
		} else {
			const replaceAll = extractSection(doc, "## See the steps again, or replace a key", 2);
			const marker = `- **${appName}:**`;
			const idx = replaceAll.indexOf(marker);
			expect(idx, `Missing "${marker}" in replace-key section`).toBeGreaterThanOrEqual(0);
			const rest = replaceAll.slice(idx);
			const nextBullet = rest.slice(marker.length).search(/\n- \*\*/u);
			section = nextBullet < 0 ? rest : rest.slice(0, marker.length + nextBullet);
		}

		for (let i = 0; i < guideNoKey.steps.length; i++) {
			const stepNoKey = guideNoKey.steps[i]!;
			const stepWithKey = guideWithKey.steps[i]!;

			if (stepNoKey.code !== undefined) {
				let parsedJson: unknown;
				let isJson = false;
				try {
					parsedJson = JSON.parse(stepNoKey.code) as unknown;
					isJson = true;
				} catch {
					isJson = false;
				}
				if (isJson) {
					// On replace, VS Code reuses the JSON block shown in the first-time section above.
					const jsonBlocks = extractJsonBlocks(replaced && app === "vs-code" ? firstTimeSection : section);
					expect(jsonBlocks).toContainEqual(parsedJson);
				} else {
					for (const line of stepNoKey.code.split("\n")) {
						expect(section).toContain(line);
					}
				}
			}

			for (const part of [...stepNoKey.text, ...(stepNoKey.subtext ?? [])]) {
				if (typeof part === "string") continue;
				if (part.kind === "code" || part.kind === "bold") {
					expect(section).toContain(part.text);
				}
			}

			if (stepWithKey.download !== undefined) {
				expect(section).toContain(stepWithKey.download.label);
			}
			if (stepWithKey.copyLabel !== undefined) {
				expect(section).toContain(stepWithKey.copyLabel);
			}
		}
	});

	it("docs/ai-apps.md has accurate key facts, Windows fallback, no double-click and only existing tool names", () => {
		const doc = readRepoDoc("docs/ai-apps.md");
		const toolsDoc = readRepoDoc("docs/ai-apps-tools.md");
		expect(doc).not.toMatch(/double[- ]?click/iu);
		expect(toolsDoc).not.toMatch(/double[- ]?click/iu);
		expect(doc).toContain("127.0.0.1");
		expect(doc).toContain(String(DEFAULT_AI_APPS_PORT));
		expect(doc).toContain(String(MAX_ACTIVITY_ENTRIES));

		const problems = extractSection(doc, "## Common problems", 2);
		expect(problems).toContain("claude-desktop.exe");

		const validTools = new Set<string>(TOOL_DEFINITIONS.map((t) => t.name));
		for (const text of [doc, toolsDoc]) {
			for (const match of text.matchAll(/\blogwell_[a-z_]+\b/gu)) {
				expect(validTools.has(match[0])).toBe(true);
			}
		}
	});

	it("docs/ai-apps-tools.md names every tool, its fields, required flags, error codes and limits", () => {
		const doc = readRepoDoc("docs/ai-apps-tools.md");
		const headings = [...doc.matchAll(/^### `(logwell_[^`]+)`\s*$/gmu)].map((m) => m[1]!);
		expect(headings).toEqual(TOOL_DEFINITIONS.map((t) => t.name));

		let repeat: ObjectSchema | undefined;
		for (const tool of TOOL_DEFINITIONS) {
			const section = extractSection(doc, `### \`${tool.name}\``, 3);
			let schema = tool.inputSchema as unknown as ObjectSchema;
			// Where the input is one list, the table is of the fields of one item.
			const [first, ...rest] = Object.entries(schema.properties) as [string, { readonly items?: Partial<ObjectSchema> }][];
			if (first !== undefined && rest.length === 0 && first[1].items?.properties !== undefined) {
				expect(section).toContain(`\`${first[0]}\``);
				schema = first[1].items as ObjectSchema;
				repeat ??= schema.properties.repeat as ObjectSchema | undefined;
			}
			expect(tableFields(section), tool.name).toEqual(schemaFields(schema));
		}
		expect(tableFields(extractSection(doc, "### The repeat rule", 3))).toEqual(schemaFields(repeat!));

		// Compare each bullet in ## Limits against the matching code constant.
		const limits = extractSection(doc, "## Limits", 2);
		const pageMatch = /^- (\d+) tasks per page by default, (\d+) at most\.$/mu.exec(limits);
		expect(pageMatch).not.toBeNull();
		expect(Number(pageMatch![1])).toBe(DEFAULT_LIMIT);
		expect(Number(pageMatch![2])).toBe(MAX_LIMIT);

		const responseMatch = /^- (\d+) KB per answer \(lists in `logwell_get_overview` stop past (\d+) KB\)\./mu.exec(limits);
		expect(responseMatch).not.toBeNull();
		expect(Number(responseMatch![1])).toBe(MAX_RESPONSE_BYTES / 1024);
		expect(Number(responseMatch![2])).toBe(OVERVIEW_LISTS_MAX_BYTES / 1024);

		const requestMatch = /^- (\d+) KB per request\.$/mu.exec(limits);
		expect(requestMatch).not.toBeNull();
		expect(Number(requestMatch![1])).toBe(MAX_BODY_BYTES / 1024);

		const activityMatch = /^- (\d+) recent calls kept per database/mu.exec(limits);
		expect(activityMatch).not.toBeNull();
		expect(Number(activityMatch![1])).toBe(MAX_ACTIVITY_ENTRIES);

		// Per-section limits checked in their own sections.
		const commonRules = extractSection(doc, "## Common rules", 2);
		expect(commonRules).toMatch(new RegExp(`up to ${MAX_CHOICES_IN_ERROR} choices`));
		const findSection = extractSection(doc, "### `logwell_find_tasks`", 3);
		expect(findSection).toMatch(new RegExp(`up to ${MAX_QUERY_LENGTH} characters`));
		const getTaskSection = extractSection(doc, "### `logwell_get_task`", 3);
		expect(getTaskSection).toMatch(new RegExp(`subtasks \\(up to ${MAX_SUBTASKS}\\)`));

		const problemsMatch = /^- (\d+) wrong items named in an error\.$/mu.exec(limits);
		expect(problemsMatch).not.toBeNull();
		expect(Number(problemsMatch![1])).toBe(MAX_PROBLEMS);

		// Compare the ## Errors table codes directly against TOOL_ERROR_CODES.
		const errorsSection = extractSection(doc, "## Errors", 2);
		const errorRows = errorsSection
			.split(/\r?\n/u)
			.filter((line) => line.startsWith("|"))
			.slice(2);
		const docErrorCodes = errorRows.map((row) => {
			const firstCol = row.split("|")[1]?.trim() ?? "";
			return /^`([^`]+)`$/u.exec(firstCol)?.[1] ?? "";
		});
		expect([...docErrorCodes].sort()).toEqual([...TOOL_ERROR_CODES].sort());
	});
});
