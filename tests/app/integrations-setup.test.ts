import { describe, expect, it } from "vitest";
import {
	APP_NAMES,
	APP_ORDER,
	KEY_PLACEHOLDER,
	TEST_QUESTION,
	buildAppSetup,
	extensionDownloadUrl,
	formatKeyLists,
	formatKeySubtitle,
	type SetupTextPart,
} from "../../src/app/integrations/setup";
import { ACTIVITY_OUTCOME_LABELS, TOOL_ERROR_CODES, type KeyApp } from "../../src/app/integrations/keys";
import { TOOL_LABELS, toolDisplayLabel } from "../../src/app/integrations/tools";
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
				for (const step of guide.steps) {
					const combined = [plainText(step.text), plainText(step.subtext ?? []), step.code ?? ""].join(" ");
					expect(combined).not.toMatch(/double[- ]?click/i);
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
			for (const step of guide.steps) {
				const combined = [plainText(step.text), plainText(step.subtext ?? []), step.code ?? ""].join(" ");
				expect(combined).not.toMatch(/double[- ]?click/i);
			}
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
