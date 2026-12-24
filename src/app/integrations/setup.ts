import { listsInSidebarOrder } from "../../domain/tasks";
import { plural } from "../../domain/text";
import type { Category, ID } from "../../domain/types";
import type { AccessKey, KeyApp, KeyLists } from "./keys";

// Pure setup guide data, app names and list summary helpers for AI apps. No DOM or HTML strings.

export const APP_NAMES: Readonly<Record<KeyApp, string>> = {
	"claude-code": "Claude Code",
	"claude-desktop": "Claude Desktop",
	"vs-code": "VS Code",
};

export const APP_ORDER: readonly KeyApp[] = ["claude-code", "claude-desktop", "vs-code"];
export const TEST_QUESTION = "What is on my list today?";
export const KEY_PLACEHOLDER = "<your key>";

export const DEFAULT_AI_APPS_PORT = 27125;
const EXTENSION_RELEASE_BASE = "https://github.com/MHElnour/logwell/releases/download";
const EXTENSION_FILENAME = "logwell-claude-desktop.mcpb";

export type SetupTextPart =
	| string
	| { readonly kind: "bold"; readonly text: string }
	| { readonly kind: "code"; readonly text: string };

export interface SetupStep {
	readonly text: readonly SetupTextPart[];
	readonly subtext?: readonly SetupTextPart[];
	readonly code?: string;
	readonly copyText?: string;
	readonly copyLabel?: string;
	readonly download?: { readonly label: string; readonly url: string };
}

export interface AppSetupInput {
	readonly app: KeyApp;
	readonly port: number;
	readonly secret: string | null;
	readonly replaced: boolean;
	readonly version: string;
}

export interface AppSetupGuide {
	readonly app: KeyApp;
	readonly appName: string;
	readonly title: string;
	readonly steps: readonly SetupStep[];
	readonly copyText: string | null;
	readonly copyLabel: string | null;
	readonly footer: string;
}

/** GitHub release download address for the Claude Desktop extension matching the installed plugin version. */
export function extensionDownloadUrl(version: string): string {
	return `${EXTENSION_RELEASE_BASE}/${encodeURIComponent(version)}/${EXTENSION_FILENAME}`;
}

/** Builds structured setup steps and copyable text for one AI app. */
export function buildAppSetup(input: AppSetupInput): AppSetupGuide {
	const { app, port, secret, replaced, version } = input;
	const appName = APP_NAMES[app];
	const title = `Set up ${appName}`;
	const shown = secret ?? KEY_PLACEHOLDER;
	const url = `http://127.0.0.1:${port}/mcp`;
	const footer =
		"Keep Obsidian open while you use it. Web and phone versions of AI apps cannot connect, because Logwell only listens on this computer.";

	if (app === "claude-code") {
		const add = `claude mcp add --scope user --transport http logwell ${url} --header "Authorization: Bearer ${shown}"`;
		const cmd = replaced ? `claude mcp remove logwell --scope user\n${add}` : add;
		const copyLabel = "Copy command";
		const step1Text =
			secret === null
				? ["Open a terminal and run this command with your key in it:"]
				: [`Open a terminal, paste ${replaced ? "both lines" : "this command"} and press Enter.`];
		return {
			app,
			appName,
			title,
			steps: [
				{
					text: step1Text,
					code: cmd,
					...(secret === null ? {} : { copyText: cmd, copyLabel }),
				},
				{
					text: ["Type ", { kind: "code", text: "claude mcp list" }, " and press Enter. Logwell is listed as connected."],
				},
				{
					text: [`${replaced ? "Start a new session" : "Start Claude Code"} and ask: “${TEST_QUESTION}”`],
				},
			],
			copyText: secret === null ? null : cmd,
			copyLabel: secret === null ? null : copyLabel,
			footer,
		};
	}

	if (app === "claude-desktop") {
		const copyLabel = "Copy key";
		if (replaced) {
			return {
				app,
				appName,
				title,
				steps: [
					{
						text: [
							"In Claude Desktop, open ",
							{ kind: "bold", text: "Settings" },
							", then ",
							{ kind: "bold", text: "Extensions" },
							", then the settings of ",
							{ kind: "bold", text: "Logwell" },
							".",
						],
					},
					{
						text: ["Paste the new key over the old one and save."],
						...(secret === null ? {} : { copyText: shown, copyLabel }),
					},
					{
						text: [`Start a new chat and ask: “${TEST_QUESTION}”`],
					},
				],
				copyText: secret === null ? null : shown,
				copyLabel: secret === null ? null : copyLabel,
				footer,
			};
		}

		const pasteText: SetupTextPart[] =
			port === DEFAULT_AI_APPS_PORT
				? ["Paste your key into the ", { kind: "bold", text: "Access key" }, " field."]
				: [
						"Paste your key into the ",
						{ kind: "bold", text: "Access key" },
						" field. Set ",
						{ kind: "bold", text: "Port" },
						` to ${port}.`,
					];
		return {
			app,
			appName,
			title,
			steps: [
				{
					text: ["Download the Logwell extension."],
					subtext: ["Claude Desktop needs this small add-on to reach Logwell on your computer."],
					download: { label: "Download extension", url: extensionDownloadUrl(version) },
				},
				{
					text: [
						"In Claude Desktop, open ",
						{ kind: "bold", text: "Settings" },
						", then ",
						{ kind: "bold", text: "Extensions" },
						", and install the file. Claude Desktop shows a warning first.",
					],
				},
				{
					text: pasteText,
					...(secret === null ? {} : { copyText: shown, copyLabel }),
				},
				{
					text: [`Start a new chat and ask: “${TEST_QUESTION}”`],
				},
			],
			copyText: secret === null ? null : shown,
			copyLabel: secret === null ? null : copyLabel,
			footer,
		};
	}

	const json = JSON.stringify(
		{ mcpServers: { logwell: { type: "http", url, headers: { Authorization: `Bearer ${shown}` } } } },
		null,
		2,
	);
	const copyLabel = "Copy text";
	return {
		app,
		appName,
		title,
		steps: [
			{
				text: [
					"Open the file ",
					{ kind: "code", text: "~/.copilot/mcp-config.json" },
					replaced ? "." : ". Create it if it is not there.",
				],
				subtext: ["On Windows it is ", { kind: "code", text: "%USERPROFILE%\\.copilot\\mcp-config.json" }],
			},
			{
				text: replaced
					? ["Replace the ", { kind: "code", text: "logwell" }, " entry with the one below and save."]
					: ["Paste this and save."],
				...(replaced
					? {}
					: {
							subtext: [
								"If the file already lists servers, add only the ",
								{ kind: "code", text: "logwell" },
								" part.",
							],
						}),
				code: json,
				...(secret === null ? {} : { copyText: json, copyLabel }),
			},
			{
				text: replaced
					? [
							"Open the Command Palette, run ",
							{ kind: "bold", text: "MCP: List Servers" },
							", and restart ",
							{ kind: "code", text: "logwell" },
							".",
						]
					: [
							"Open the Command Palette, run ",
							{ kind: "bold", text: "MCP: List Servers" },
							", and check that ",
							{ kind: "code", text: "logwell" },
							" is running.",
						],
			},
			{
				text: [`Open Chat and ask: “${TEST_QUESTION}”`],
			},
		],
		copyText: secret === null ? null : json,
		copyLabel: secret === null ? null : copyLabel,
		footer,
	};
}

/** Summarizes a key's list access in sidebar order: "All lists", up to two names, "X and N more lists", or "No lists left". */
export function formatKeyLists(lists: KeyLists, categories: ReadonlyMap<ID, Category>): string {
	if (lists === "all") return "All lists";
	const allowed = new Set(lists);
	const names = listsInSidebarOrder(categories.values())
		.filter((c) => allowed.has(c.id))
		.map((c) => c.name);
	if (names.length === 0) return "No lists left";
	if (names.length <= 2) return names.join(", ");
	return `${names[0]} and ${plural(names.length - 1, "more list")}`;
}

/** Builds the subtitle of one access key row (omitting the app name when the key already uses it). */
export function formatKeySubtitle(
	key: Pick<AccessKey, "name" | "app" | "lists">,
	categories: ReadonlyMap<ID, Category>,
): string {
	const appName = APP_NAMES[key.app];
	const prefix = key.name === appName ? "" : `${appName} · `;
	return `${prefix}Read only · ${formatKeyLists(key.lists, categories)}`;
}
