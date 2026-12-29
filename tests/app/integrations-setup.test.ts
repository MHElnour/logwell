import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
import { stripComments } from "../../scripts/release-check.mjs";
import { ACTIVITY_OUTCOME_LABELS, MAX_ACTIVITY_ENTRIES, RATE_LIMITS, TOOL_ERROR_CODES, type KeyApp } from "../../src/app/integrations/keys";
import {
	DEFAULT_LIMIT,
	MAX_CHOICES_IN_ERROR,
	MAX_LIMIT,
	MAX_QUERY_LENGTH,
	MAX_RECENT_OCCURRENCES,
	MAX_RESPONSE_BYTES,
	MAX_SUBTASKS,
	OVERVIEW_LISTS_MAX_BYTES,
	READ_TOOL_DEFINITIONS,
	READ_TOOL_ERROR_CODES,
	TOOL_LABELS,
	toolDisplayLabel,
} from "../../src/app/integrations/tools";
import { MAX_BODY_BYTES } from "../../src/obsidian/aiAppsServer";
import { type Category, INBOX_ID, INBOX_NAME } from "../../src/domain/types";
import { formatInstant } from "../../src/ui/format";

const plainText = (parts: readonly SetupTextPart[]): string =>
	parts.map((p) => (typeof p === "string" ? p : p.text)).join("");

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
		"builds exact setup steps for $app (port=$port, key=$secret, replaced=$replaced)",
		({ app, port, secret, replaced }) => {
			const guide = buildAppSetup({ app, port, secret, replaced, version: "0.5.0" });
			const shown = secret ?? KEY_PLACEHOLDER;
			const url = `http://127.0.0.1:${port}/mcp`;

			expect(guide.title).toBe(`Set up ${APP_NAMES[app]}`);
			expect(guide.footer).toBe(
				"Keep Obsidian open while you use it. Web and phone versions of AI apps cannot connect, because Logwell only listens on this computer.",
			);

			const lastStep = plainText(guide.steps[guide.steps.length - 1]!.text);
			expect(lastStep).toContain(`“${TEST_QUESTION}”`);

			if (app === "claude-code") {
				const add = `claude mcp add --scope user --transport http logwell ${url} --header "Authorization: Bearer ${shown}"`;
				const expectedCmd = replaced ? `claude mcp remove logwell --scope user\n${add}` : add;
				expect(guide.steps).toHaveLength(3);
				expect(guide.steps[0]!.code).toBe(expectedCmd);
				expect(plainText(guide.steps[1]!.text)).toBe(
					"Type claude mcp list and press Enter. Logwell is listed as connected.",
				);
				expect(guide.steps[0]!.copyText).toBe(secret === null ? undefined : expectedCmd);
				expect(guide.steps[0]!.copyLabel).toBe(secret === null ? undefined : "Copy command");
				if (secret === null) {
					expect(plainText(guide.steps[0]!.text)).toBe("Open a terminal and run this command with your key in it:");
				} else if (replaced) {
					expect(plainText(guide.steps[0]!.text)).toBe("Open a terminal, paste both lines and press Enter.");
				} else {
					expect(plainText(guide.steps[0]!.text)).toBe("Open a terminal, paste this command and press Enter.");
				}
				return;
			}

			if (app === "claude-desktop") {
				if (replaced) {
					expect(guide.steps).toHaveLength(3);
					expect(plainText(guide.steps[0]!.text)).toBe(
						"In Claude Desktop, open Settings, then Extensions, then the settings of Logwell.",
					);
					expect(plainText(guide.steps[1]!.text)).toBe("Paste the new key over the old one and save.");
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
					expect(plainText(guide.steps[0]!.text)).toBe("Download the Logwell extension.");
					expect(plainText(guide.steps[0]!.subtext!)).toBe(
						"Claude Desktop needs this small add-on to reach Logwell on your computer.",
					);

					const step2 = guide.steps[1]!;
					expect(plainText(step2.text)).toContain("Open Claude's Extensions page");
					expect(plainText(step2.text)).toContain("Paste this address into your browser");
					expect(step2.code).toBe("claude://claude.ai/settings/desktop/extensions");
					expect(step2.download).toBeUndefined();
					expect(step2.copyText).toBeUndefined();
					expect(step2.copyLabel).toBeUndefined();
					const step2Sub = plainText(step2.subtext!);
					expect(step2Sub).toContain("Settings");
					expect(step2Sub).toContain("Extensions");
					expect(step2Sub).toContain("Advanced settings");
					expect(step2Sub).toContain("Install Extension");

					expect(plainText(guide.steps[2]!.text)).toBe("Drag the downloaded file onto that page, then choose Install.");
					expect(guide.steps[2]!.download).toBeUndefined();
					expect(guide.steps[2]!.copyText).toBeUndefined();

					const step4 = plainText(guide.steps[3]!.text);
					if (port === 27125) {
						expect(step4).toBe("Paste your key into the Access key field.");
					} else {
						expect(step4).toBe(`Paste your key into the Access key field. Set Port to ${port}.`);
					}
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
			expect(plainText(guide.steps[0]!.subtext!)).toBe("On Windows it is %USERPROFILE%\\.copilot\\mcp-config.json");
			if (replaced) {
				expect(plainText(guide.steps[0]!.text)).toBe("Open the file ~/.copilot/mcp-config.json.");
				expect(plainText(guide.steps[1]!.text)).toBe("Replace the logwell entry with the one below and save.");
				expect(plainText(guide.steps[2]!.text)).toBe(
					"Open the Command Palette, run MCP: List Servers, and restart logwell.",
				);
			} else {
				expect(plainText(guide.steps[0]!.text)).toBe(
					"Open the file ~/.copilot/mcp-config.json. Create it if it is not there.",
				);
				expect(plainText(guide.steps[1]!.text)).toBe("Paste this and save.");
				expect(plainText(guide.steps[2]!.text)).toBe(
					"Open the Command Palette, run MCP: List Servers, and check that logwell is running.",
				);
			}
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

		expect(formatKeySubtitle({ name: "Claude Code", app: "claude-code", lists: "all" }, categories)).toBe(
			"Read only · All lists",
		);
		expect(
			formatKeySubtitle({ name: "Claude Desktop at home", app: "claude-desktop", lists: ["l-home", "l-health"] }, categories),
		).toBe("Claude Desktop · Read only · Home, Health");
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
const REPO_BLOB_PREFIX = "https://github.com/MHElnour/logwell/blob/main/";

function readRepoDoc(relPath: string): string {
	return readFileSync(join(REPO_ROOT, relPath), "utf8");
}

function stripFencedCodeAndComments(markdown: string): string {
	return stripComments(markdown).replace(/```[\s\S]*?```/gu, "");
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

function extractJsonBlocks(markdown: string): unknown[] {
	const out: unknown[] = [];
	for (const m of markdown.matchAll(/```json\s*\r?\n([\s\S]*?)```/gu)) {
		out.push(JSON.parse(m[1]!) as unknown);
	}
	return out;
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

const TOUCHED_DOCS = [
	"docs/ai-apps.md",
	"docs/ai-apps-tools.md",
	"docs/privacy.md",
	"docs/README.md",
	"docs/settings-and-commands.md",
	"docs/your-data.md",
	"docs/troubleshooting.md",
	"README.md",
	"docs/development/architecture.md",
	"docs/development/releasing.md",
	"docs/releases/unreleased.md",
] as const;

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
			const stepLines = stripFencedCodeAndComments(section)
				.split(/\r?\n/u)
				.filter((line) => /^\d+\.\s+/u.test(line));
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

		const validTools = new Set(READ_TOOL_DEFINITIONS.map((t) => t.name));
		for (const text of [doc, toolsDoc]) {
			for (const match of text.matchAll(/\blogwell_[a-z_]+\b/gu)) {
				expect(validTools.has(match[0])).toBe(true);
			}
		}
	});

	it("docs/ai-apps-tools.md names exactly the read tools, their fields, required flags, error codes and limits", () => {
		const doc = readRepoDoc("docs/ai-apps-tools.md");
		const headings = [...doc.matchAll(/^### `(logwell_[^`]+)`\s*$/gmu)].map((m) => m[1]!);
		expect(headings).toEqual(READ_TOOL_DEFINITIONS.map((t) => t.name));

		for (const tool of READ_TOOL_DEFINITIONS) {
			const section = extractSection(doc, `### \`${tool.name}\``, 3);
			const tableRows = section
				.split(/\r?\n/u)
				.filter((line) => line.startsWith("|"))
				.slice(2); // skip header and separator

			const docFields = new Set<string>();
			const docRequired = new Set<string>();
			for (const row of tableRows) {
				const cols = row.split("|").slice(1, -1).map((c) => c.trim());
				const fieldCol = cols[0] ?? "";
				const reqCol = cols[1] ?? "";
				const names = [...fieldCol.matchAll(/`([^`]+)`/gu)].map((m) => m[1]!);
				for (const name of names) {
					docFields.add(name);
					if (/required/iu.test(reqCol)) docRequired.add(name);
				}
			}

			const schema = tool.inputSchema as { properties: Record<string, unknown>; required?: readonly string[] };
			expect([...docFields].sort()).toEqual(Object.keys(schema.properties).sort());
			expect([...docRequired].sort()).toEqual([...(schema.required ?? [])].sort());
		}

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

		const rateMatch = /^- (\d+) reads per minute for each key\.$/mu.exec(limits);
		expect(rateMatch).not.toBeNull();
		expect(Number(rateMatch![1])).toBe(RATE_LIMITS.read);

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
		expect(getTaskSection).toMatch(new RegExp(`last ${MAX_RECENT_OCCURRENCES} done or skipped dates`));

		// Compare the ## Errors table codes directly against READ_TOOL_ERROR_CODES.
		const errorsSection = extractSection(doc, "## Errors", 2);
		const errorRows = errorsSection
			.split(/\r?\n/u)
			.filter((line) => line.startsWith("|"))
			.slice(2);
		const docErrorCodes = errorRows.map((row) => {
			const firstCol = row.split("|")[1]?.trim() ?? "";
			return /^`([^`]+)`$/u.exec(firstCol)?.[1] ?? "";
		});
		expect([...docErrorCodes].sort()).toEqual([...READ_TOOL_ERROR_CODES].sort());
	});

	it.each(TOUCHED_DOCS)("every local link and heading anchor in %s resolves", (relPath) => {
		const source = readRepoDoc(relPath);
		const cleaned = stripFencedCodeAndComments(source);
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
