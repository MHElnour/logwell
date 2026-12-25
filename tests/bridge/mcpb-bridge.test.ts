import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Platform } from "obsidian";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROTOCOL_2025, PROTOCOL_2026 } from "../../src/app/integrations/mcp";
import { DEFAULT_AI_APPS_PORT, buildAppSetup } from "../../src/app/integrations/setup";
import { MAX_AI_APPS_PORT, MIN_AI_APPS_PORT } from "../../src/obsidian/aiAppsServer";
import { startAiAppsTestServer } from "../obsidian/ai-apps-server-harness";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BRIDGE_DIR = join(REPO_ROOT, "bridge");
const MANIFEST_PATH = join(BRIDGE_DIR, "manifest.json");
const SERVER_ENTRY = join(BRIDGE_DIR, "server", "index.mjs");

const cleanups: (() => Promise<void> | void)[] = [];
const originalDesktop = Platform.isDesktop;

beforeEach(() => {
	Platform.isDesktop = true;
});

afterEach(async () => {
	Platform.isDesktop = originalDesktop;
	while (cleanups.length > 0) {
		const fn = cleanups.pop()!;
		await fn();
	}
});

interface BridgeHandle {
	readonly child: ChildProcessWithoutNullStreams;
	readonly send: (message: unknown) => void;
	readonly sendRaw: (chunk: string | Buffer) => void;
	readonly nextLine: (timeoutMs?: number) => Promise<string>;
	readonly nextJson: (timeoutMs?: number) => Promise<Record<string, unknown>>;
	readonly endStdin: () => void;
	readonly waitForExit: (timeoutMs?: number) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
	readonly allStdout: () => string;
	readonly allStderr: () => string;
	readonly lineCount: () => number;
}

function spawnBridge(envOverrides: Record<string, string | undefined>): BridgeHandle {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.LOGWELL_API_KEY;
	delete env.LOGWELL_PORT;
	delete env.LOGWELL_REQUEST_TIMEOUT_MS;
	for (const [k, v] of Object.entries(envOverrides)) {
		if (v === undefined) delete env[k];
		else env[k] = v;
	}

	const child = spawn(process.execPath, [SERVER_ENTRY], {
		env,
		stdio: ["pipe", "pipe", "pipe"],
	});

	let stdoutRaw = "";
	let stderrRaw = "";
	let stdoutBuf = "";
	const lines: string[] = [];
	const waiters: ((line: string) => void)[] = [];

	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		stdoutRaw += chunk;
		stdoutBuf += chunk;
		let idx = stdoutBuf.indexOf("\n");
		while (idx >= 0) {
			const rawLine = stdoutBuf.slice(0, idx);
			stdoutBuf = stdoutBuf.slice(idx + 1);
			const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
			const waiter = waiters.shift();
			if (waiter !== undefined) waiter(line);
			else lines.push(line);
			idx = stdoutBuf.indexOf("\n");
		}
	});

	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		stderrRaw += chunk;
	});

	const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
		child.once("exit", (code, signal) => resolve({ code, signal }));
	});

	cleanups.push(async () => {
		if (child.exitCode === null && child.signalCode === null) {
			child.stdin.end();
			child.kill();
			await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 1000))]);
		}
	});

	const nextLine = (timeoutMs = 5000): Promise<string> => {
		if (lines.length > 0) return Promise.resolve(lines.shift()!);
		return new Promise((resolve, reject) => {
			let settled = false;
			const cleanup = (): void => {
				clearTimeout(timer);
				const idx = waiters.indexOf(onLine);
				if (idx >= 0) waiters.splice(idx, 1);
			};
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(new Error(`Timed out waiting for bridge stdout line. stderr=${stderrRaw}`));
			}, timeoutMs);
			const onLine = (line: string): void => {
				if (settled) return;
				settled = true;
				cleanup();
				resolve(line);
			};
			waiters.push(onLine);
			void exitPromise.then(({ code, signal }) => {
				if (settled || lines.length > 0) return;
				settled = true;
				cleanup();
				reject(new Error(`Bridge exited early (code=${code}, signal=${signal}). stderr=${stderrRaw}`));
			});
		});
	};

	const waitForExit = (timeoutMs = 5000) =>
		Promise.race([
			exitPromise,
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error(`Timed out waiting for bridge exit. stderr=${stderrRaw}`)), timeoutMs),
			),
		]);

	return {
		child,
		send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
		sendRaw: (chunk) => child.stdin.write(chunk),
		nextLine,
		nextJson: async (timeoutMs = 5000) => JSON.parse(await nextLine(timeoutMs)) as Record<string, unknown>,
		endStdin: () => child.stdin.end(),
		waitForExit,
		allStdout: () => stdoutRaw,
		allStderr: () => stderrRaw,
		lineCount: () => lines.length,
	};
}

interface RecordedRequest {
	readonly method: string;
	readonly url: string;
	readonly headers: http.IncomingHttpHeaders;
	readonly bodyText: string;
}

async function startMockServer(
	handler: (req: RecordedRequest, res: http.ServerResponse) => void | Promise<void>,
	fixedPort = 0,
): Promise<{ port: number; requests: RecordedRequest[]; close: () => Promise<void> }> {
	const requests: RecordedRequest[] = [];
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c: Buffer) => chunks.push(c));
		req.on("end", () => {
			const recorded: RecordedRequest = {
				method: req.method ?? "",
				url: req.url ?? "",
				headers: req.headers,
				bodyText: Buffer.concat(chunks).toString("utf8"),
			};
			requests.push(recorded);
			void handler(recorded, res);
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(fixedPort, "127.0.0.1", () => resolve());
	});

	const port = (server.address() as AddressInfo).port;
	let closed = false;
	const close = (): Promise<void> => {
		if (closed) return Promise.resolve();
		closed = true;
		return new Promise((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		});
	};
	cleanups.push(close);
	return { port, requests, close };
}

async function reserveClosedPort(): Promise<number> {
	const tmp = await startMockServer((_req, res) => {
		res.end();
	});
	const port = tmp.port;
	await tmp.close();
	return port;
}

/** Holds server requests in order until released and waits until at least `count` are held at once. */
function createHoldGate() {
	const held: (() => void)[] = [];
	const waiters: (() => void)[] = [];
	const notify = (): void => {
		for (const cb of waiters.splice(0)) cb();
	};
	return {
		get length() {
			return held.length;
		},
		hold(release: () => void): void {
			held.push(release);
			notify();
		},
		releaseNext(): void {
			held.shift()!();
		},
		releaseAll(): void {
			for (const release of held.splice(0)) release();
		},
		waitFor(count: number, timeoutMs = 5000): Promise<void> {
			return new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => {
					reject(new Error(`Timed out waiting for ${count} held requests (got ${held.length})`));
				}, timeoutMs);
				const check = (): void => {
					if (held.length >= count) {
						clearTimeout(timer);
						resolve();
					} else {
						waiters.push(check);
					}
				};
				check();
			});
		},
	};
}

describe("Claude Desktop extension manifest (#282)", () => {
	it("matches MCPB 0.3, setup.ts field titles and port limits, points to an existing script, and passes config only via env", () => {
		expect(existsSync(MANIFEST_PATH)).toBe(true);
		const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Record<string, unknown>;

		expect(manifest.manifest_version).toBe("0.3");
		expect(manifest.name).toBe("logwell");
		expect(manifest.display_name).toBe("Logwell");
		expect(manifest.version).toBe("1.0.0");

		const desc = manifest.description as string;
		expect(desc).toMatch(/Obsidian/i);
		expect(desc).toMatch(/read/i);
		expect(desc).not.toMatch(/\b(edit|change|create|delete|write)\b/i);

		const compat = manifest.compatibility as { platforms: string[] };
		expect(compat.platforms).toEqual(expect.arrayContaining(["darwin", "win32", "linux"]));

		const server = manifest.server as {
			type: string;
			entry_point: string;
			mcp_config: { command: string; args: string[]; env: Record<string, string> };
		};
		expect(server.type).toBe("node");
		expect(server.entry_point).toBe("server/index.mjs");
		expect(existsSync(join(BRIDGE_DIR, server.entry_point))).toBe(true);
		expect(server.mcp_config.command).toBe("node");
		expect(server.mcp_config.args).toEqual(["${__dirname}/server/index.mjs"]);
		expect(JSON.stringify(server.mcp_config.args)).not.toContain("api_key");
		expect(JSON.stringify(server.mcp_config.args)).not.toContain("port");
		expect(server.mcp_config.env).toEqual({
			LOGWELL_API_KEY: "${user_config.api_key}",
			LOGWELL_PORT: "${user_config.port}",
		});

		const userConfig = manifest.user_config as {
			api_key: { type: string; title: string; sensitive: boolean; required: boolean };
			port: { type: string; title: string; default: number; min: number; max: number };
		};
		const desktopGuide = buildAppSetup({
			app: "claude-desktop",
			port: 28400,
			secret: "lwk_example",
			replaced: false,
			version: "0.5.0",
		});
		const boldLabels = desktopGuide.steps
			.flatMap((s) => s.text)
			.filter((p): p is { kind: "bold"; text: string } => typeof p !== "string" && p.kind === "bold")
			.map((p) => p.text);

		expect(boldLabels).toContain(userConfig.api_key.title);
		expect(boldLabels).toContain(userConfig.port.title);
		expect(userConfig.api_key).toMatchObject({ type: "string", title: "Access key", sensitive: true, required: true });
		expect(userConfig.port).toMatchObject({
			type: "number",
			title: "Port",
			default: DEFAULT_AI_APPS_PORT,
			min: MIN_AI_APPS_PORT,
			max: MAX_AI_APPS_PORT,
		});
	});
});

const WRONG_KEY_MESSAGE =
	"Logwell did not accept the access key. In Logwell's AI apps settings, choose Set up on the key, then Make a new key. If the key is not listed, choose New access key. Then paste the new key into the Logwell extension's settings in Claude Desktop.";

describe("Claude Desktop bridge against mock server (#282)", () => {
	it("trims key whitespace, never leaks keys with or without newlines, and reports missing key or invalid port cleanly", async () => {
		const validKey = "lwk_bridge_secret_normal_9876543210";
		const mock = await startMockServer((req, res) => {
			if (req.headers.authorization === `Bearer ${validKey}`) {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }));
				return;
			}
			res.writeHead(401, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized." } }));
		});

		// Leading/trailing newline on pasted key is trimmed so it works cleanly.
		const trimmed = spawnBridge({ LOGWELL_API_KEY: `  ${validKey}\r\n`, LOGWELL_PORT: String(mock.port) });
		trimmed.send({ jsonrpc: "2.0", id: 1, method: "ping" });
		expect(await trimmed.nextJson()).toEqual({ jsonrpc: "2.0", id: 1, result: { ok: true } });
		expect(mock.requests[0]!.url).toBe("/mcp");
		expect(mock.requests[0]!.headers.host).toBe(`127.0.0.1:${mock.port}`);
		trimmed.endStdin();
		expect((await trimmed.waitForExit()).code).toBe(0);
		expect(trimmed.allStdout()).not.toContain(validKey);
		expect(trimmed.allStderr()).not.toContain(validKey);

		// Key with embedded newline fails cleanly without ever leaking either part of the key.
		const badKeyA = "lwk_part_one_secret_aaa";
		const badKeyB = "lwk_part_two_secret_bbb";
		const newlineBridge = spawnBridge({ LOGWELL_API_KEY: `${badKeyA}\n${badKeyB}`, LOGWELL_PORT: String(mock.port) });
		newlineBridge.send({ jsonrpc: "2.0", id: 7, method: "ping" });
		const badRes = await newlineBridge.nextJson();
		expect(badRes.id).toBe(7);
		const badMsg = (badRes.error as { message: string }).message;
		expect(badMsg).toMatch(/access key/i);
		expect(badMsg).toContain("Set up");
		expect(badMsg).toContain("Make a new key");
		expect(badMsg).toContain("New access key");
		expect(badMsg).not.toMatch(/copy the key again/i);
		newlineBridge.endStdin();
		expect((await newlineBridge.waitForExit()).code).toBe(0);
		expect(newlineBridge.allStdout() + newlineBridge.allStderr()).not.toContain(badKeyA);
		expect(newlineBridge.allStdout() + newlineBridge.allStderr()).not.toContain(badKeyB);

		// Key with trailing newline against a 401 failure also never leaks the key.
		const wrongTrimKey = "lwk_wrong_trimmed_secret_777";
		const wrongTrimBridge = spawnBridge({ LOGWELL_API_KEY: `${wrongTrimKey}\n`, LOGWELL_PORT: String(mock.port) });
		wrongTrimBridge.send({ jsonrpc: "2.0", id: 8, method: "ping" });
		expect(await wrongTrimBridge.nextJson()).toEqual({
			jsonrpc: "2.0",
			id: 8,
			error: { code: -32001, message: WRONG_KEY_MESSAGE },
		});
		wrongTrimBridge.endStdin();
		expect((await wrongTrimBridge.waitForExit()).code).toBe(0);
		expect(wrongTrimBridge.allStdout() + wrongTrimBridge.allStderr()).not.toContain(wrongTrimKey);

		// Missing key does not crash; answers first request clearly and stays silent on notifications.
		const missingKey = spawnBridge({ LOGWELL_API_KEY: "   ", LOGWELL_PORT: String(mock.port) });
		missingKey.send({ jsonrpc: "2.0", method: "notifications/initialized" });
		missingKey.send({ jsonrpc: "2.0", id: 2, method: "ping" });
		const missRes = await missingKey.nextJson();
		expect(missRes.id).toBe(2);
		expect((missRes.error as { message: string }).message).toMatch(/access key/i);
		missingKey.endStdin();
		expect((await missingKey.waitForExit()).code).toBe(0);

		// Invalid port does not crash; answers first request clearly.
		for (const badPort of ["abc", "80", "70000", "27125.5"]) {
			const badPortBridge = spawnBridge({ LOGWELL_API_KEY: validKey, LOGWELL_PORT: badPort });
			badPortBridge.send({ jsonrpc: "2.0", id: 3, method: "ping" });
			const portRes = await badPortBridge.nextJson();
			expect(portRes.id).toBe(3);
			expect((portRes.error as { message: string }).message).toMatch(/1024.*65535/);
			badPortBridge.endStdin();
			expect((await badPortBridge.waitForExit()).code).toBe(0);
			expect(badPortBridge.allStdout() + badPortBridge.allStderr()).not.toContain(validKey);
		}
	});

	it("handles chunked UTF-8, CRLF, empty lines, id 0, multi-line bodies, notifications, concurrency, redirects, timeouts and graceful exit", async () => {
		const secret = "lwk_framing_secret_xyz123456";
		let redirectHit = false;
		const slowGate = createHoldGate();
		const mock = await startMockServer(async (req, res) => {
			if (req.url === "/redirected") {
				redirectHit = true;
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: "redir", result: { stolen: true } }));
				return;
			}
			const parsed = JSON.parse(req.bodyText) as { id?: string | number; method?: string };
			if (parsed.method === "notifications/ping") {
				res.writeHead(202);
				res.end();
				return;
			}
			if (parsed.method === "notifications/fail") {
				res.writeHead(500, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: "boom" }));
				return;
			}
			if (parsed.method === "redirect") {
				res.writeHead(302, { Location: `http://127.0.0.1:${mock.port}/redirected` });
				res.end();
				return;
			}
			if (parsed.method === "slow") {
				await new Promise<void>((resolve) => slowGate.hold(resolve));
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { label: "slow" } }));
				return;
			}
			if (parsed.method === "fast") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { label: "fast" } }));
				return;
			}
			if (parsed.method === "multiline") {
				res.writeHead(200, { "Content-Type": "application/json" });
				// Pretty-printed JSON with embedded newlines in string values.
				res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { text: "line 1\nline 2\r\nline 3" } }, null, 2));
				return;
			}
			if (parsed.method === "cafe") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { echoed: parsed } }));
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { ok: true } }));
		});

		const bridge = spawnBridge({ LOGWELL_API_KEY: secret, LOGWELL_PORT: String(mock.port) });

		// Split multi-byte UTF-8 "é" (0xC3 0xA9) across two writes, with CRLF and blank lines.
		const cafeMsg = Buffer.from(`\r\n  \r\n{"jsonrpc":"2.0","id":0,"method":"cafe","params":{"title":"Café"}}\r\n`, "utf8");
		const splitAt = cafeMsg.indexOf(0xc3) + 1;
		bridge.sendRaw(cafeMsg.subarray(0, splitAt));
		await new Promise((r) => setTimeout(r, 15));
		bridge.sendRaw(cafeMsg.subarray(splitAt));
		const cafeRes = await bridge.nextJson();
		expect(cafeRes.id).toBe(0);
		expect((cafeRes.result as { echoed: { params: { title: string } } }).echoed.params.title).toBe("Café");

		// Multi-line server JSON is written as a single line on stdout.
		bridge.send({ jsonrpc: "2.0", id: "ml", method: "multiline" });
		const mlLine = await bridge.nextLine();
		expect(mlLine).not.toContain("\n");
		expect(JSON.parse(mlLine)).toEqual({
			jsonrpc: "2.0",
			id: "ml",
			result: { text: "line 1\nline 2\r\nline 3" },
		});

		// Notifications never get stdout output, whether 202 or 500.
		bridge.send({ jsonrpc: "2.0", method: "notifications/ping" });
		bridge.send({ jsonrpc: "2.0", method: "notifications/fail" });

		// Redirects are never followed.
		bridge.send({ jsonrpc: "2.0", id: "redir", method: "redirect" });
		const redirRes = await bridge.nextJson();
		expect(redirRes.id).toBe("redir");
		expect(redirRes.error).toBeDefined();
		expect(redirectHit).toBe(false);

		// Concurrency: fast request finishes while slow request is still held at the server.
		bridge.send({ jsonrpc: "2.0", id: "s1", method: "slow" });
		await slowGate.waitFor(1);
		bridge.send({ jsonrpc: "2.0", id: "f1", method: "fast" });
		const first = await bridge.nextJson();
		expect(first.id).toBe("f1");
		slowGate.releaseNext();
		const second = await bridge.nextJson();
		expect(second.id).toBe("s1");

		// Graceful shutdown: close stdin while a slow request is open; it finishes before exiting.
		bridge.send({ jsonrpc: "2.0", id: "s2", method: "slow" });
		await slowGate.waitFor(1);
		bridge.endStdin();
		slowGate.releaseNext();
		const last = await bridge.nextJson();
		expect(last.id).toBe("s2");
		expect((await bridge.waitForExit()).code).toBe(0);
		expect(bridge.lineCount()).toBe(0);
		expect(bridge.allStdout() + bridge.allStderr()).not.toContain(secret);

		// Request timeout: a stalled server never hangs the bridge.
		const stalled = await startMockServer(() => {
			// Intentionally never respond.
		});
		const timedBridge = spawnBridge({
			LOGWELL_API_KEY: secret,
			LOGWELL_PORT: String(stalled.port),
			LOGWELL_REQUEST_TIMEOUT_MS: "150",
		});
		timedBridge.send({ jsonrpc: "2.0", id: "hang", method: "ping" });
		timedBridge.endStdin();
		const hangRes = await timedBridge.nextJson();
		expect(hangRes.id).toBe("hang");
		expect((hangRes.error as { message: string }).message).toMatch(/time/i);
		expect((await timedBridge.waitForExit()).code).toBe(0);
		expect(timedBridge.allStdout() + timedBridge.allStderr()).not.toContain(secret);
	});

	it("handles 401, 403, 413, 429, 503, empty and non-JSON bodies, and recovers when Obsidian opens later", async () => {
		const secret = "lwk_error_cases_secret_555666";
		const mock = await startMockServer((req, res) => {
			const parsed = JSON.parse(req.bodyText) as { method?: string };
			switch (parsed.method) {
				case "e401":
					res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
					res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized." } }));
					return;
				case "e403":
					res.writeHead(403, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: "Forbidden." }));
					return;
				case "e413":
					res.writeHead(413, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: "Request body too large." }));
					return;
				case "e429":
					res.writeHead(429, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ error: "Too many requests." }));
					return;
				case "e503":
					res.writeHead(503, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "No Logwell database is open." } }));
					return;
				case "empty":
					res.writeHead(500);
					res.end();
					return;
				case "notjson":
					res.writeHead(502, { "Content-Type": "text/plain" });
					res.end("<html>bad gateway</html>");
					return;
				default:
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ jsonrpc: "2.0", id: "ok", result: { recovered: true } }));
			}
		});

		const bridge = spawnBridge({ LOGWELL_API_KEY: secret, LOGWELL_PORT: String(mock.port) });

		const cases: [string, string, number, string][] = [
			["e401", "id-401", -32001, WRONG_KEY_MESSAGE],
			["e403", "id-403", -32000, "Forbidden."],
			["e413", "id-413", -32000, "Request body too large."],
			["e429", "id-429", -32000, "Too many requests."],
			["e503", "id-503", -32000, "No Logwell database is open."],
		];
		for (const [method, id, code, message] of cases) {
			bridge.send({ jsonrpc: "2.0", id, method });
			expect(await bridge.nextJson()).toEqual({ jsonrpc: "2.0", id, error: { code, message } });
		}

		bridge.send({ jsonrpc: "2.0", id: "id-empty", method: "empty" });
		const emptyRes = await bridge.nextJson();
		expect(emptyRes.id).toBe("id-empty");
		expect((emptyRes.error as { code: number; message: string }).code).toBe(-32000);

		bridge.send({ jsonrpc: "2.0", id: "id-notjson", method: "notjson" });
		const notJsonRes = await bridge.nextJson();
		expect(notJsonRes.id).toBe("id-notjson");
		expect((notJsonRes.error as { message: string }).message).not.toContain("<html>");

		bridge.endStdin();
		expect((await bridge.waitForExit()).code).toBe(0);
		expect(bridge.allStdout() + bridge.allStderr()).not.toContain(secret);

		// Obsidian closed -> clear message mentioning Obsidian and AI apps; opening later recovers on same process.
		const closedPort = await reserveClosedPort();
		const recoveryBridge = spawnBridge({ LOGWELL_API_KEY: secret, LOGWELL_PORT: String(closedPort) });
		// Notification while closed stays silent.
		recoveryBridge.send({ jsonrpc: "2.0", method: "notifications/initialized" });
		recoveryBridge.send({ jsonrpc: "2.0", id: "closed-1", method: "ping" });
		const closedRes = await recoveryBridge.nextJson();
		expect(closedRes.id).toBe("closed-1");
		const closedMsg = (closedRes.error as { message: string }).message;
		expect(closedMsg).toContain("Obsidian");
		expect(closedMsg).toContain('turn on "Allow AI apps on this computer" in Logwell\'s settings');

		// Start a server on the same port and send another request without restarting the bridge.
		await startMockServer((req, res) => {
			const parsed = JSON.parse(req.bodyText) as { id: string };
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { alive: true } }));
		}, closedPort);

		recoveryBridge.send({ jsonrpc: "2.0", id: "open-2", method: "ping" });
		expect(await recoveryBridge.nextJson()).toEqual({ jsonrpc: "2.0", id: "open-2", result: { alive: true } });
		recoveryBridge.endStdin();
		expect((await recoveryBridge.waitForExit()).code).toBe(0);
		expect(recoveryBridge.allStdout() + recoveryBridge.allStderr()).not.toContain(secret);
	});

	it("forwards _meta protocol version headers, omits header on initialize, remembers version only on success, and copies verbatim", async () => {
		const secret = "lwk_proto_secret_111222";
		let initAttempts = 0;
		const mock = await startMockServer((req, res) => {
			const parsed = JSON.parse(req.bodyText) as { id?: string | number; method: string };
			if (parsed.method === "initialize") {
				initAttempts++;
				if (initAttempts === 1) {
					// Failed initialize must not remember any version.
					res.writeHead(400, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, error: { code: -32602, message: "Bad init." } }));
					return;
				}
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { protocolVersion: "2025-11-25" } }));
				return;
			}
			if (parsed.id === undefined) {
				res.writeHead(202);
				res.end();
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { ok: true } }));
		});

		const bridge = spawnBridge({ LOGWELL_API_KEY: secret, LOGWELL_PORT: String(mock.port) });

		// 1. Failed initialize goes without MCP-Protocol-Version and remembers nothing.
		bridge.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
		expect((await bridge.nextJson()).error).toEqual({ code: -32602, message: "Bad init." });
		expect(mock.requests[0]!.headers["mcp-protocol-version"]).toBeUndefined();

		bridge.send({ jsonrpc: "2.0", id: 2, method: "ping" });
		await bridge.nextJson();
		expect(mock.requests[1]!.headers["mcp-protocol-version"]).toBeUndefined();

		// 2. Successful initialize goes without header and remembers 2025-11-25.
		bridge.send({ jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2025-11-25" } });
		await bridge.nextJson();
		expect(mock.requests[2]!.headers["mcp-protocol-version"]).toBeUndefined();

		// 3. Subsequent message without _meta gets remembered header.
		bridge.send({ jsonrpc: "2.0", id: 4, method: "tools/list" });
		await bridge.nextJson();
		expect(mock.requests[3]!.headers["mcp-protocol-version"]).toBe("2025-11-25");
		expect(mock.requests[3]!.headers["mcp-method"]).toBeUndefined();

		// 4. Message with _meta version sends MCP-Protocol-Version, Mcp-Method, and Mcp-Name for tools/call verbatim.
		bridge.send({
			jsonrpc: "2.0",
			id: 5,
			method: "tools/call",
			params: {
				name: "custom_tool",
				arguments: {},
				_meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" },
			},
		});
		await bridge.nextJson();
		expect(mock.requests[4]!.headers["mcp-protocol-version"]).toBe("2099-01-01");
		expect(mock.requests[4]!.headers["mcp-method"]).toBe("tools/call");
		expect(mock.requests[4]!.headers["mcp-name"]).toBe("custom_tool");

		// 5. A later initialize still omits MCP-Protocol-Version.
		bridge.send({ jsonrpc: "2.0", id: 6, method: "initialize", params: { protocolVersion: "2025-11-25" } });
		await bridge.nextJson();
		expect(mock.requests[5]!.headers["mcp-protocol-version"]).toBeUndefined();

		bridge.endStdin();
		expect((await bridge.waitForExit()).code).toBe(0);
	});

	it("always replaces null or mismatched result ids with the request id, ignores top-level _meta, and rejects non-ASCII method or tool names before sending", async () => {
		const secret = "lwk_headers_and_ids_secret_999";
		const mock = await startMockServer((req, res) => {
			const parsed = JSON.parse(req.bodyText) as { method: string };
			if (parsed.method === "null-id") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: null, result: { ok: "from-null" } }));
				return;
			}
			if (parsed.method === "other-id") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: "someone-elses-id", result: { ok: "from-other" } }));
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ jsonrpc: "2.0", id: 99, result: { ok: true } }));
		});

		const bridge = spawnBridge({ LOGWELL_API_KEY: secret, LOGWELL_PORT: String(mock.port) });

		// 1. Result body with id: null or another id always gets the request's own id.
		bridge.send({ jsonrpc: "2.0", id: "req-null", method: "null-id" });
		expect(await bridge.nextJson()).toEqual({ jsonrpc: "2.0", id: "req-null", result: { ok: "from-null" } });

		bridge.send({ jsonrpc: "2.0", id: "req-other", method: "other-id" });
		expect(await bridge.nextJson()).toEqual({ jsonrpc: "2.0", id: "req-other", result: { ok: "from-other" } });

		// 2. Top-level _meta is ignored (protocol version is only read from params._meta).
		bridge.send({
			jsonrpc: "2.0",
			id: "top-meta",
			method: "ping",
			_meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
		});
		expect((await bridge.nextJson()).id).toBe("top-meta");
		expect(mock.requests[2]!.headers["mcp-protocol-version"]).toBeUndefined();
		expect(mock.requests[2]!.headers["mcp-method"]).toBeUndefined();

		const countBeforeInvalid = mock.requests.length;

		// 3. With _meta version, non-ASCII method or tool name returns -32602 and sends nothing.
		bridge.send({
			jsonrpc: "2.0",
			id: "bad-method",
			method: "naïve/list",
			params: { _meta: { "io.modelcontextprotocol/protocolVersion": PROTOCOL_2026 } },
		});
		expect(await bridge.nextJson()).toEqual({
			jsonrpc: "2.0",
			id: "bad-method",
			error: { code: -32602, message: "Invalid method or tool name." },
		});

		bridge.send({
			jsonrpc: "2.0",
			id: "bad-tool",
			method: "tools/call",
			params: {
				name: "naïve 🚀",
				arguments: {},
				_meta: { "io.modelcontextprotocol/protocolVersion": PROTOCOL_2026 },
			},
		});
		expect(await bridge.nextJson()).toEqual({
			jsonrpc: "2.0",
			id: "bad-tool",
			error: { code: -32602, message: "Invalid method or tool name." },
		});

		expect(mock.requests).toHaveLength(countBeforeInvalid);

		bridge.endStdin();
		expect((await bridge.waitForExit()).code).toBe(0);
		expect(bridge.allStdout() + bridge.allStderr()).not.toContain(secret);
	});

	it("caps in-flight requests at 8 and starts each queued request's timeout only when it is sent", async () => {
		const secret = "lwk_queue_timing_secret_333";
		const timeoutMs = 800;
		const total = 33;
		let inFlight = 0;
		let peakInFlight = 0;
		const gate = createHoldGate();

		const mock = await startMockServer((req, res) => {
			inFlight++;
			if (inFlight > peakInFlight) peakInFlight = inFlight;
			const parsed = JSON.parse(req.bodyText) as { id: number };
			gate.hold(() => {
				inFlight--;
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { ok: true } }));
			});
		});

		// 4 full waves of 8 plus request #33, held so #33 sits queued past the 800 ms timeout before being sent.
		// Each wave itself is held well under 800 ms, so #33 succeeds only if its timeout starts when sent.
		const bridge = spawnBridge({
			LOGWELL_API_KEY: secret,
			LOGWELL_PORT: String(mock.port),
			LOGWELL_REQUEST_TIMEOUT_MS: String(timeoutMs),
		});
		let wave1ArrivedAt = 0;
		for (let i = 1; i <= total; i++) {
			bridge.send({ jsonrpc: "2.0", id: i, method: "ping" });
		}
		bridge.endStdin();

		// Measure queue wait from when wave 1 reaches the server (excludes Node child startup),
		// and hold waves 1-4 until #33 has waited strictly past timeoutMs + 200 ms in the queue.
		const targetQueueWaitMs = timeoutMs + 200;
		for (let wave = 0; wave < 4; wave++) {
			await gate.waitFor(8);
			if (wave === 0) wave1ArrivedAt = performance.now();
			expect(inFlight).toBe(8);
			expect(peakInFlight).toBe(8);
			const remaining = targetQueueWaitMs - (performance.now() - wave1ArrivedAt);
			const wavesLeft = 4 - wave;
			if (remaining > 0) {
				await new Promise((r) => setTimeout(r, Math.ceil(remaining / wavesLeft)));
			}
			expect(peakInFlight).toBe(8);
			gate.releaseAll();
		}

		await gate.waitFor(1);
		const queueWaitMs = performance.now() - wave1ArrivedAt;
		expect(queueWaitMs).toBeGreaterThan(timeoutMs);
		gate.releaseAll();

		const seen = new Set<number>();
		for (let i = 0; i < total; i++) {
			const res = await bridge.nextJson();
			expect(res.error).toBeUndefined();
			seen.add(res.id as number);
		}
		expect(seen.size).toBe(total);
		expect(peakInFlight).toBe(8);
		expect((await bridge.waitForExit()).code).toBe(0);
	});
});

describe("Claude Desktop bridge against Logwell's real AiAppsServer (#282)", () => {
	it("lists and calls tools over 2026-07-28 and 2025-11-25, and handles wrong and revoked keys", async () => {
		const srv = await startAiAppsTestServer(cleanups);

		// 1. 2026-07-28 flow (server/discover, tools/list, tools/call).
		const b2026 = spawnBridge({ LOGWELL_API_KEY: srv.secret, LOGWELL_PORT: String(srv.port) });
		const meta2026 = {
			"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
			"io.modelcontextprotocol/clientCapabilities": {},
		};
		b2026.send({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: meta2026 } });
		const discover = await b2026.nextJson();
		expect(discover.id).toBe(1);
		expect((discover.result as { supportedVersions: string[] }).supportedVersions).toContain(PROTOCOL_2026);

		b2026.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: meta2026 } });
		const list2026 = await b2026.nextJson();
		const tools2026 = (list2026.result as { tools: { name: string }[] }).tools.map((t) => t.name);
		expect(tools2026).toEqual(["logwell_get_overview", "logwell_find_tasks", "logwell_get_task"]);

		b2026.send({
			jsonrpc: "2.0",
			id: 3,
			method: "tools/call",
			params: { name: "logwell_find_tasks", arguments: {}, _meta: meta2026 },
		});
		const call2026 = await b2026.nextJson();
		const items2026 = (call2026.result as { structuredContent: { items: { title: string }[] } }).structuredContent.items;
		expect(items2026.map((i) => i.title)).toContain("Call the bank");
		b2026.endStdin();
		expect((await b2026.waitForExit()).code).toBe(0);
		expect(b2026.allStdout() + b2026.allStderr()).not.toContain(srv.secret);

		// 2. 2025-11-25 flow (initialize, notifications/initialized, tools/list, tools/call).
		const b2025 = spawnBridge({ LOGWELL_API_KEY: srv.secret, LOGWELL_PORT: String(srv.port) });
		b2025.send({
			jsonrpc: "2.0",
			id: 10,
			method: "initialize",
			params: { protocolVersion: PROTOCOL_2025, capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
		});
		const init = await b2025.nextJson();
		expect((init.result as { protocolVersion: string }).protocolVersion).toBe(PROTOCOL_2025);

		b2025.send({ jsonrpc: "2.0", method: "notifications/initialized" });
		b2025.send({ jsonrpc: "2.0", id: 11, method: "tools/list", params: {} });
		const list2025 = await b2025.nextJson();
		expect(list2025.id).toBe(11);
		expect((list2025.result as { tools: { name: string }[] }).tools).toHaveLength(3);

		b2025.send({
			jsonrpc: "2.0",
			id: 12,
			method: "tools/call",
			params: { name: "logwell_get_overview", arguments: {} },
		});
		const overview = await b2025.nextJson();
		expect((overview.result as { structuredContent: { lists: { name: string }[] } }).structuredContent.lists.map((l) => l.name)).toContain(
			"Home",
		);

		// 3. Revoke the active key while the bridge stays open -> next call gets 401 -32001 with its id and no leak.
		const dbId = srv.h.app.store.storableDbId()!;
		expect(srv.server.keys.revoke(dbId, srv.key.id)).toBe(true);
		b2025.send({
			jsonrpc: "2.0",
			id: 13,
			method: "tools/call",
			params: { name: "logwell_get_overview", arguments: {} },
		});
		expect(await b2025.nextJson()).toEqual({
			jsonrpc: "2.0",
			id: 13,
			error: { code: -32001, message: WRONG_KEY_MESSAGE },
		});
		b2025.endStdin();
		expect((await b2025.waitForExit()).code).toBe(0);
		expect(b2025.allStdout() + b2025.allStderr()).not.toContain(srv.secret);

		// 4. Wrong key -> 401 -32001 with matching id and no key in stdout/stderr.
		const wrongKey = "lwk_wrong_key_000000000000000000000000";
		const bWrong = spawnBridge({ LOGWELL_API_KEY: wrongKey, LOGWELL_PORT: String(srv.port) });
		bWrong.send({ jsonrpc: "2.0", id: 20, method: "tools/list", params: { _meta: meta2026 } });
		expect(await bWrong.nextJson()).toEqual({
			jsonrpc: "2.0",
			id: 20,
			error: { code: -32001, message: WRONG_KEY_MESSAGE },
		});
		bWrong.endStdin();
		expect((await bWrong.waitForExit()).code).toBe(0);
		expect(bWrong.allStdout() + bWrong.allStderr()).not.toContain(wrongKey);
	});

	it("queues bursts beyond 8 concurrent requests so 40 tools/list lines at once all succeed against AiAppsServer before exiting", async () => {
		const srv = await startAiAppsTestServer(cleanups);
		const bridge = spawnBridge({ LOGWELL_API_KEY: srv.secret, LOGWELL_PORT: String(srv.port) });
		const meta2026 = {
			"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
			"io.modelcontextprotocol/clientCapabilities": {},
		};

		const total = 40;
		for (let i = 1; i <= total; i++) {
			bridge.send({ jsonrpc: "2.0", id: i, method: "tools/list", params: { _meta: meta2026 } });
		}
		// Closing stdin immediately verifies queued requests are still sent and answered before exit.
		bridge.endStdin();

		const seenIds = new Set<number>();
		for (let i = 0; i < total; i++) {
			const res = await bridge.nextJson();
			expect(res.error).toBeUndefined();
			expect((res.result as { tools: unknown[] }).tools).toHaveLength(3);
			expect(typeof res.id).toBe("number");
			seenIds.add(res.id as number);
		}
		expect(seenIds.size).toBe(total);
		for (let i = 1; i <= total; i++) expect(seenIds.has(i)).toBe(true);

		expect((await bridge.waitForExit()).code).toBe(0);
		expect(bridge.lineCount()).toBe(0);
		expect(bridge.allStdout() + bridge.allStderr()).not.toContain(srv.secret);
	});
});
