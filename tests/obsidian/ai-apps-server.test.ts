// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { join } from "node:path";
import { Platform } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RATE_LIMITS } from "../../src/app/integrations/keys";
import { PROTOCOL_2025, PROTOCOL_2026 } from "../../src/app/integrations/mcp";
import { DEFAULT_AI_APPS_PORT } from "../../src/app/integrations/setup";
import {
	AI_APPS_STORAGE_KEY,
	AiAppsServer,
	type HttpModuleLike,
	LocalStorageAiActivity,
	LocalStorageAiAppsConfig,
	LocalStorageAiKeys,
} from "../../src/obsidian/aiAppsServer";
import { appHarness, makeReadOnly } from "../app/harness";
import { emptyDbText } from "../persistence/fixtures";
import "../../src/main";
import { type StartAiAppsServerOptions, startAiAppsTestServer } from "./ai-apps-server-harness";
import { fakeApp, fakeLocal, loadPlugin } from "./fake-vault";

interface RawResponse {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	body: string;
}

/** Sends a real HTTP request to `127.0.0.1:<port>` over Node's http client. */
function sendHttp(
	port: number,
	options: {
		method?: string;
		path?: string;
		headers?: Record<string, string>;
		body?: string | Buffer;
	},
): Promise<RawResponse> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				hostname: "127.0.0.1",
				port,
				method: options.method ?? "POST",
				path: options.path ?? "/mcp",
				headers: options.headers,
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk: Buffer) => chunks.push(chunk));
				res.on("end", () => {
					resolve({
						status: res.statusCode ?? 0,
						headers: res.headers,
						body: Buffer.concat(chunks).toString("utf8"),
					});
				});
			},
		);
		req.on("error", reject);
		if (options.body !== undefined) req.write(options.body);
		req.end();
	});
}

/** Sends a raw HTTP/1.1 wire payload so tests can craft empty Origin, missing Host, doubled Host or split UTF-8 chunks. */
function sendRawWire(port: number, chunks: (string | Buffer)[], delayMs = 0): Promise<RawResponse> {
	return new Promise((resolve, reject) => {
		const socket = net.connect(port, "127.0.0.1");
		const received: Buffer[] = [];
		socket.on("data", (chunk: Buffer | string) =>
			received.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk),
		);
		socket.on("error", (err) => {
			if (received.length > 0) resolve(parseRawHttp(Buffer.concat(received).toString("utf8")));
			else reject(err);
		});
		socket.on("end", () => {
			resolve(parseRawHttp(Buffer.concat(received).toString("utf8")));
		});
		socket.on("connect", () => {
			void (async () => {
				for (let i = 0; i < chunks.length; i++) {
					if (socket.destroyed) break;
					socket.write(chunks[i]!);
					if (delayMs > 0 && i + 1 < chunks.length) {
						await new Promise((r) => setTimeout(r, delayMs));
					}
				}
			})();
		});
	});
}

function parseRawHttp(raw: string): RawResponse {
	const sep = raw.indexOf("\r\n\r\n");
	const head = sep < 0 ? raw : raw.slice(0, sep);
	const body = sep < 0 ? "" : raw.slice(sep + 4);
	const lines = head.split("\r\n");
	const status = Number(lines[0]?.split(" ")[1] ?? 0);
	const headers: Record<string, string> = {};
	for (const line of lines.slice(1)) {
		const idx = line.indexOf(":");
		if (idx < 0) continue;
		headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
	}
	return { status, headers, body };
}

function expectNoCorsHeaders(headers: Record<string, unknown>): void {
	for (const name of Object.keys(headers)) {
		expect(name.toLowerCase()).not.toMatch(/^access-control-/);
	}
}

function canConnect(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = net.connect(port, "127.0.0.1");
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});
}

function defer<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const openCleanups: (() => Promise<void> | void)[] = [];
const originalDesktop = Platform.isDesktop;

beforeEach(() => {
	Platform.isDesktop = true;
});

afterEach(async () => {
	Platform.isDesktop = originalDesktop;
	while (openCleanups.length > 0) {
		const fn = openCleanups.pop()!;
		await fn();
	}
	vi.restoreAllMocks();
});

function startTestServer(options: StartAiAppsServerOptions = {}) {
	return startAiAppsTestServer(openCleanups, options);
}

describe("AI apps device-local storage (#282)", () => {
	it("reads and writes switch and port through loadVersionedLocal with safe defaults", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const local = fakeLocal();
		const config = new LocalStorageAiAppsConfig(local.app);

		// Missing -> off and 27125.
		expect(config.load()).toEqual({ on: false, port: DEFAULT_AI_APPS_PORT });

		// Corrupt JSON or wrong version -> off and 27125, leaving stored value alone.
		local.store.set(AI_APPS_STORAGE_KEY, "{not-json");
		expect(config.load()).toEqual({ on: false, port: DEFAULT_AI_APPS_PORT });
		expect(local.store.get(AI_APPS_STORAGE_KEY)).toBe("{not-json");

		local.store.set(AI_APPS_STORAGE_KEY, { v: 2, on: true, port: 28000 });
		expect(config.load()).toEqual({ on: false, port: DEFAULT_AI_APPS_PORT });

		// Out-of-range ports fall back to 27125 on load and are refused on save.
		local.store.set(AI_APPS_STORAGE_KEY, { v: 1, on: true, port: 80 });
		expect(config.load()).toEqual({ on: true, port: DEFAULT_AI_APPS_PORT });
		expect(() => config.save({ on: true, port: 0 })).toThrow();
		expect(() => config.save({ on: true, port: 70000 })).toThrow();

		// Valid config round-trips under v: 1.
		config.save({ on: true, port: 28125 });
		expect(local.store.get(AI_APPS_STORAGE_KEY)).toEqual({ v: 1, on: true, port: 28125 });
		expect(config.load()).toEqual({ on: true, port: 28125 });
		expect(warn).toHaveBeenCalled();
	});

	it("stores hashed keys and recent activity per database under logwell-ai-* keys", () => {
		const local = fakeLocal();
		const keysPort = new LocalStorageAiKeys(local.app);
		const activityPort = new LocalStorageAiActivity(local.app);

		keysPort.save("db-1", { v: 1, keys: [] });
		expect(local.store.get("logwell-ai-keys-db-1")).toEqual({ v: 1, keys: [] });
		expect(keysPort.load("db-1")).toEqual({ v: 1, keys: [] });
		keysPort.save("db-1", null);
		expect(local.store.has("logwell-ai-keys-db-1")).toBe(false);

		activityPort.save("db-1", { v: 1, entries: [] });
		expect(local.store.get("logwell-ai-activity-db-1")).toEqual({ v: 1, entries: [] });
		expect(activityPort.load("db-1")).toEqual({ v: 1, entries: [] });
		activityPort.save("db-1", null);
		expect(local.store.has("logwell-ai-activity-db-1")).toBe(false);
	});

	it("warns about unreadable keys and activity by name and leaves them stored", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const local = fakeLocal();
		local.store.set("logwell-ai-keys-db-1", "not json");
		local.store.set("logwell-ai-activity-db-1", { v: 2 });

		expect(new LocalStorageAiKeys(local.app).load("db-1")).toBeNull();
		expect(new LocalStorageAiActivity(local.app).load("db-1")).toBeNull();
		expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
			"Logwell: the stored AI app access keys is not valid JSON and was ignored.",
			"Logwell: the stored AI app activity has an unknown format and was ignored.",
		]);
		expect([...local.store.keys()]).toEqual(["logwell-ai-keys-db-1", "logwell-ai-activity-db-1"]);
	});
});

describe("AI apps local server: desktop guard, binding and lifecycle (#282)", () => {
	it("never imports Node http statically and guards require('http') with Platform.isDesktop", () => {
		const source = readFileSync(join(import.meta.dirname, "..", "..", "src", "obsidian", "aiAppsServer.ts"), "utf8");
		const codeOnly = source.replace(/\/\/.*$/gmu, "");
		// No import of http/node:http and no dynamic import("http").
		expect(codeOnly).not.toMatch(/^\s*import\b.*["'](?:node:)?http["']/mu);
		expect(codeOnly).not.toMatch(/\bimport\s*\(\s*["'](?:node:)?http["']\s*\)/u);
		// Guarded require("http") appears once behind Platform.isDesktop.
		const matches = codeOnly.match(/require\s*\(\s*["']http["']\s*\)/gu) ?? [];
		expect(matches).toHaveLength(1);
		expect(codeOnly).toMatch(/if\s*\(\s*!Platform\.isDesktop\s*\)\s*return\b/u);
	});

	it("never loads Node http while off or on mobile (Platform.isDesktop=false)", async () => {
		const loadHttp = vi.fn(() => http as unknown as HttpModuleLike);
		const ctx = await startTestServer({ startNow: false, serverOptions: { loadHttp } });
		expect(ctx.server.state).toEqual({ kind: "off" });
		expect(loadHttp).not.toHaveBeenCalled();

		// Switching on when not on desktop (phone/tablet/emulateMobile) does nothing and never loads http.
		Platform.isDesktop = false;
		ctx.server.config.save({ on: true, port: 27125 });
		await ctx.server.syncFromStorage();
		await ctx.server.start(0);
		expect(ctx.server.state).toEqual({ kind: "off" });
		expect(loadHttp).not.toHaveBeenCalled();
	});

	it("binds to 127.0.0.1 only, closes open connections on stop, and frees the port at once", async () => {
		let boundAddress: string | undefined;
		const wrappedHttp = {
			createServer: (opts: http.ServerOptions, listener?: http.RequestListener) => {
				const srv = http.createServer(opts, listener);
				srv.once("listening", () => {
					const addr = srv.address();
					if (addr !== null && typeof addr === "object") boundAddress = addr.address;
				});
				return srv;
			},
		};
		const ctx = await startTestServer({ serverOptions: { loadHttp: () => wrappedHttp as unknown as HttpModuleLike } });
		expect(boundAddress).toBe("127.0.0.1");
		expect(await canConnect(ctx.port)).toBe(true);

		// Open an idle keep-alive socket and verify stop() closes it and frees the port immediately.
		const idleSocket = net.connect(ctx.port, "127.0.0.1");
		// The server cuts it, which can reach this end as a reset instead of a plain close.
		idleSocket.on("error", () => undefined);
		await new Promise<void>((resolve) => idleSocket.once("connect", resolve));
		const socketClosed = new Promise<void>((resolve) => idleSocket.once("close", resolve));

		await ctx.server.stop();
		expect(ctx.server.state).toEqual({ kind: "off" });
		await socketClosed;
		expect(await canConnect(ctx.port)).toBe(false);

		// The exact same port can be bound again immediately.
		const rebind = net.createServer();
		await new Promise<void>((resolve, reject) => {
			rebind.once("error", reject);
			rebind.listen(ctx.port, "127.0.0.1", () => resolve());
		});
		await new Promise<void>((resolve) => rebind.close(() => resolve()));
	});

	it("handles rapid on/off, off/on and port changes without leaving any stale port open", async () => {
		const openedPorts: number[] = [];
		const wrappedHttp = {
			createServer: (opts: http.ServerOptions, listener?: http.RequestListener) => {
				const srv = http.createServer(opts, listener);
				srv.once("listening", () => {
					const addr = srv.address();
					if (addr !== null && typeof addr === "object") openedPorts.push(addr.port);
				});
				return srv;
			},
		};
		const ctx = await startTestServer({ startNow: false, serverOptions: { loadHttp: () => wrappedHttp as unknown as HttpModuleLike } });

		// On then off while still opening -> ends off, zero ports open.
		const p1 = ctx.server.start(0);
		const p2 = ctx.server.stop();
		await Promise.all([p1, p2]);
		expect(ctx.server.state).toEqual({ kind: "off" });
		for (const p of openedPorts) expect(await canConnect(p)).toBe(false);

		// Off then on then port change -> ends listening on only the newest port.
		openedPorts.length = 0;
		const a = ctx.server.start(0);
		const b = ctx.server.stop();
		const c = ctx.server.start(0);
		const d = ctx.server.start(0);
		await Promise.all([a, b, c, d]);

		expect(ctx.server.state.kind).toBe("listening");
		const finalPort = ctx.server.state.kind === "listening" ? ctx.server.state.port : 0;
		expect(finalPort).toBeGreaterThan(0);
		expect(await canConnect(finalPort)).toBe(true);
		for (const p of openedPorts) {
			if (p !== finalPort) expect(await canConnect(p)).toBe(false);
		}
	});

	it("reports port-in-use with one notice containing the port number, state failed, and no retry", async () => {
		const blocker = net.createServer();
		await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
		openCleanups.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
		const blockedPort = (blocker.address() as net.AddressInfo).port;

		const ctx = await startTestServer({ startNow: false });
		await ctx.server.start(blockedPort);

		expect(ctx.server.state.kind).toBe("failed");
		if (ctx.server.state.kind === "failed") {
			expect(ctx.server.state.port).toBe(blockedPort);
			expect(ctx.server.state.reason.length).toBeGreaterThan(0);
		}
		expect(ctx.notices).toHaveLength(1);
		expect(ctx.notices[0]).toContain(String(blockedPort));
	});

	it.each<{
		name: string;
		makeLoader: () => () => HttpModuleLike | null;
	}>([
		{
			name: "loadHttp throws",
			makeLoader: () => () => {
				throw new Error("secret-path-load-failure");
			},
		},
		{
			name: "loadHttp returns null on desktop",
			makeLoader: () => () => null,
		},
		{
			name: "createServer throws",
			makeLoader: () => () => ({
				createServer: () => {
					throw new Error("secret-create-failure");
				},
			}),
		},
		{
			name: "listen throws synchronously",
			makeLoader: () => () =>
				({
					createServer: (opts: http.ServerOptions, listener?: http.RequestListener) => {
						const real = http.createServer(opts, listener);
						real.listen = () => {
							throw new Error("secret-listen-failure");
						};
						return real;
					},
				}) as unknown as HttpModuleLike,
		},
	])("marks state failed with a neutral reason and one notice when $name, and recovers on a later start", async ({ makeLoader }) => {
		const failLoader = makeLoader();
		let useReal = false;
		const ctx = await startTestServer({
			startNow: false,
			serverOptions: {
				loadHttp: () => (useReal ? (http as unknown as HttpModuleLike) : failLoader()),
			},
		});

		await ctx.server.start(28123);
		expect(ctx.server.state.kind).toBe("failed");
		if (ctx.server.state.kind === "failed") {
			expect(ctx.server.state.port).toBe(28123);
			expect(ctx.server.state.reason).toContain("28123");
			expect(ctx.server.state.reason).not.toMatch(/secret-/);
		}
		expect(ctx.notices).toHaveLength(1);
		expect(ctx.notices[0]).toContain("28123");
		expect(ctx.notices[0]).not.toMatch(/secret-/);

		// A later start works cleanly once the loader succeeds.
		useReal = true;
		await ctx.server.start(0);
		expect(ctx.server.state.kind).toBe("listening");
		if (ctx.server.state.kind === "listening") {
			expect(await canConnect(ctx.server.state.port)).toBe(true);
		}
	});
});

describe("AI apps local server: HTTP security checks (#282)", () => {
	it.each<{ name: string; buildWire: (port: number, secret: string) => string }>([
		{
			name: "Origin header (web origin)",
			buildWire: (port, secret) =>
				`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nAuthorization: Bearer ${secret}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
		{
			name: "Origin header (same loopback origin)",
			buildWire: (port, secret) =>
				`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nAuthorization: Bearer ${secret}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
		{
			name: "Origin header (null)",
			buildWire: (port, secret) =>
				`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: null\r\nAuthorization: Bearer ${secret}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
		{
			name: "Origin header (empty value)",
			buildWire: (port, secret) =>
				`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin:\r\nAuthorization: Bearer ${secret}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
		{
			name: "Origin on unknown path still fails with 403 before 404",
			buildWire: (port) =>
				`GET /other HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n`,
		},
		{
			name: "missing Host header (HTTP/1.0)",
			buildWire: () => `POST /mcp HTTP/1.0\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`,
		},
		{
			name: "doubled Host header",
			buildWire: (port, secret) =>
				`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nHost: evil.example:${port}\r\nAuthorization: Bearer ${secret}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
		{
			name: "Host without port",
			buildWire: () => `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
		{
			name: "Host with wrong port",
			buildWire: (port) =>
				`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port + 1}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
		{
			name: "Host with evil domain",
			buildWire: (port) =>
				`POST /mcp HTTP/1.1\r\nHost: localhost.evil.example:${port}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
		},
	])("refuses $name with 403, Connection: close and no CORS headers", async ({ buildWire }) => {
		const ctx = await startTestServer();
		const res = await sendRawWire(ctx.port, [buildWire(ctx.port, ctx.secret)]);
		expect(res.status).toBe(403);
		expect(res.headers.connection).toBe("close");
		expectNoCorsHeaders(res.headers);
	});

	it("accepts Host: localhost:<port> as well as 127.0.0.1:<port>", async () => {
		const ctx = await startTestServer();
		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
		const res = await sendRawWire(ctx.port, [
			`POST /mcp HTTP/1.1\r\nHost: localhost:${ctx.port}\r\nAuthorization: Bearer ${ctx.secret}\r\nMCP-Protocol-Version: ${PROTOCOL_2025}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
		]);
		expect(res.status).toBe(200);
		expect(JSON.parse(res.body)).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
		expectNoCorsHeaders(res.headers);
	});

	it.each(["/", "/mcp/", "/other", "/.well-known/oauth-authorization-server"])(
		"returns 404 for path %s",
		async (path) => {
			const ctx = await startTestServer();
			const res = await sendHttp(ctx.port, {
				method: "POST",
				path,
				headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
				body: "{}",
			});
			expect(res.status).toBe(404);
			expect(res.headers.connection).toBe("close");
			expectNoCorsHeaders(res.headers);
		},
	);

	it.each(["GET", "DELETE", "PUT", "OPTIONS", "HEAD"])(
		"returns 405 with Allow: POST for method %s",
		async (method) => {
			const ctx = await startTestServer();
			const res = await sendHttp(ctx.port, {
				method,
				headers: { Authorization: `Bearer ${ctx.secret}` },
			});
			expect(res.status).toBe(405);
			expect(res.headers.allow).toBe("POST");
			expect(res.headers.connection).toBe("close");
			expectNoCorsHeaders(res.headers);
		},
	);

	it.each<{ name: string; headers: Record<string, string> }>([
		{ name: "missing Content-Type", headers: {} },
		{ name: "text/plain", headers: { "Content-Type": "text/plain" } },
		{ name: "form-urlencoded", headers: { "Content-Type": "application/x-www-form-urlencoded" } },
	])("returns 415 for $name", async ({ headers }) => {
		const ctx = await startTestServer();
		const res = await sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${ctx.secret}`, ...headers },
			body: "{}",
		});
		expect(res.status).toBe(415);
		expect(res.headers.connection).toBe("close");
	});

	it("returns 413 before parsing for bodies over 64 KB (both declared and chunked) and decodes split UTF-8 cleanly", async () => {
		const ctx = await startTestServer();
		const hugeInvalidJson = "{".repeat(64 * 1024 + 10);

		// 1. Declared Content-Length over 64 KB -> 413.
		const res1 = await sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
			body: hugeInvalidJson,
		});
		expect(res1.status).toBe(413);

		// 2. Chunked transfer (no Content-Length) over 64 KB with invalid JSON -> 413 before JSON.parse.
		const half = "x".repeat(33 * 1024);
		const chunkHex = Buffer.byteLength(half).toString(16);
		const res2 = await sendRawWire(ctx.port, [
			`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nAuthorization: Bearer ${ctx.secret}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`,
			`${chunkHex}\r\n${half}\r\n`,
			`${chunkHex}\r\n${half}\r\n0\r\n\r\n`,
		]);
		expect(res2.status).toBe(413);

		// 2b. Multi-byte UTF-8 body with fewer than 65,536 characters but > 65,536 bytes -> 413 (counts bytes, not chars).
		const multiByte = "é".repeat(33 * 1024); // 33,792 chars = 67,584 UTF-8 bytes
		const mbHex = Buffer.byteLength(multiByte, "utf8").toString(16);
		const res2b = await sendRawWire(ctx.port, [
			`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nAuthorization: Bearer ${ctx.secret}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n`,
			`${mbHex}\r\n${multiByte}\r\n0\r\n\r\n`,
		]);
		expect(res2b.status).toBe(413);

		// 3. Multi-byte UTF-8 character ("Café 🎉") split mid-character across two raw chunks decodes intact.
		await ctx.h.app.tasks.create({ title: "Café 🎉", categoryId: ctx.home.id });
		const payload = Buffer.from(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "logwell_find_tasks", arguments: { query: "Café 🎉" } },
			}),
			"utf8",
		);
		const emojiOffset = payload.indexOf(Buffer.from("🎉", "utf8"));
		expect(emojiOffset).toBeGreaterThan(0);
		const part1 = payload.subarray(0, emojiOffset + 2);
		const part2 = payload.subarray(emojiOffset + 2);
		const res3 = await sendRawWire(
			ctx.port,
			[
				`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nAuthorization: Bearer ${ctx.secret}\r\nMCP-Protocol-Version: ${PROTOCOL_2025}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n\r\n`,
				part1,
				part2,
			],
			5,
		);
		expect(res3.status).toBe(200);
		const parsed3 = JSON.parse(res3.body) as { result: { structuredContent: { items: { title: string }[] } } };
		expect(parsed3.result.structuredContent.items.map((i) => i.title)).toEqual(["Café 🎉"]);
	});

	it("returns 503 with no database or damaged placeholder, and allows reads on a read-only real database", async () => {
		const ctx = await startTestServer({ noDb: true });
		const reqBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_get_overview" } });

		// 1. No database open -> 503 with JSON-RPC error.
		const noDbRes = await sendHttp(ctx.port, {
			headers: {
				Authorization: `Bearer ${ctx.secret}`,
				"Content-Type": "application/json",
				"MCP-Protocol-Version": PROTOCOL_2025,
			},
			body: reqBody,
		});
		expect(noDbRes.status).toBe(503);
		expect(noDbRes.headers.connection).toBe("close");
		const noDbParsed = JSON.parse(noDbRes.body) as { jsonrpc: string; error: { code: number } };
		expect(noDbParsed.jsonrpc).toBe("2.0");
		expect(typeof noDbParsed.error.code).toBe("number");

		// 2. Damaged placeholder (dbId="unknown" + readOnly) -> 503.
		ctx.h.app.store.host.data.meta.dbId = "unknown";
		await makeReadOnly(ctx.h);
		ctx.setCurrentApp(ctx.h.app);
		expect(ctx.h.app.store.storableDbId()).toBeNull();
		const placeholderRes = await sendHttp(ctx.port, {
			headers: {
				Authorization: `Bearer ${ctx.secret}`,
				"Content-Type": "application/json",
				"MCP-Protocol-Version": PROTOCOL_2025,
			},
			body: reqBody,
		});
		expect(placeholderRes.status).toBe(503);

		// 3. Real database in read-only mode -> reads still work and report readOnly: true.
		const ro = await startTestServer();
		await makeReadOnly(ro.h);
		const roRes = await sendHttp(ro.port, {
			headers: {
				Authorization: `Bearer ${ro.secret}`,
				"Content-Type": "application/json",
				"MCP-Protocol-Version": PROTOCOL_2025,
			},
			body: reqBody,
		});
		expect(roRes.status).toBe(200);
		expect((JSON.parse(roRes.body) as { result: { structuredContent: { readOnly: boolean } } }).result.structuredContent.readOnly).toBe(true);
	});

	it("returns 401 with WWW-Authenticate: Bearer and identical message for missing, wrong, revoked or query-string keys", async () => {
		const ctx = await startTestServer();
		const revoked = await ctx.server.keys.create(ctx.h.app.store.storableDbId(), { name: "Old", app: "vs-code" });
		ctx.server.keys.revoke(ctx.h.app.store.storableDbId(), revoked.key.id);
		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });

		const cases: { path?: string; auth?: string }[] = [
			{},
			{ auth: "Basic dXNlcjpwYXNz" },
			{ auth: "Bearer " },
			{ auth: `Bearer lwk_${"f".repeat(64)}` },
			{ auth: `Bearer ${revoked.secret}` },
			{ path: `/mcp?key=${ctx.secret}` },
		];

		const messages = new Set<string>();
		for (const c of cases) {
			const res = await sendHttp(ctx.port, {
				path: c.path ?? "/mcp",
				headers: {
					"Content-Type": "application/json",
					...(c.auth === undefined ? {} : { Authorization: c.auth }),
				},
				body,
			});
			expect(res.status).toBe(401);
			expect(res.headers.connection).toBe("close");
			expect(res.headers["www-authenticate"]).toBe("Bearer");
			expect(res.headers["www-authenticate"]).not.toMatch(/http/i);
			expect(res.body).not.toContain(ctx.secret);
			expect(res.body).not.toContain(revoked.secret);
			const parsed = JSON.parse(res.body) as { error: { message: string } };
			messages.add(parsed.error.message);
		}
		expect(messages.size).toBe(1);
	});

	it("returns 400 -32700 for malformed JSON and 400 -32600 for a JSON batch array", async () => {
		const ctx = await startTestServer();
		const badJson = await sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
			body: "{bad json",
		});
		expect(badJson.status).toBe(400);
		expect(badJson.headers.connection).toBe("close");
		expect(JSON.parse(badJson.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32700 } });

		const batch = await sendHttp(ctx.port, {
			headers: {
				Authorization: `Bearer ${ctx.secret}`,
				"Content-Type": "application/json",
				"MCP-Protocol-Version": PROTOCOL_2025,
			},
			body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]),
		});
		expect(batch.status).toBe(400);
		expect(JSON.parse(batch.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32600 } });
	});

	it("times out a stalled slow request promptly via connectionsCheckingInterval and keeps serving", async () => {
		const ctx = await startTestServer({
			serverOptions: { requestTimeoutMs: 120, connectionsCheckingIntervalMs: 25 },
		});

		const started = Date.now();
		const timedOut = await new Promise<{ closed: boolean; received: string }>((resolve) => {
			const socket = net.connect(ctx.port, "127.0.0.1");
			let received = "";
			socket.on("data", (chunk) => {
				received += chunk.toString("utf8");
			});
			socket.on("connect", () => {
				// Send headers promising 100 bytes, send only 5 bytes, then stall.
				socket.write(
					`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nAuthorization: Bearer ${ctx.secret}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"a":`,
				);
			});
			socket.on("close", () => resolve({ closed: true, received }));
			socket.on("error", () => resolve({ closed: true, received }));
		});
		expect(timedOut.closed).toBe(true);
		expect(timedOut.received).toContain("408");
		expect(Date.now() - started).toBeLessThan(800);

		// Server continues handling normal requests cleanly after the timeout.
		const ok = await sendHttp(ctx.port, {
			headers: {
				Authorization: `Bearer ${ctx.secret}`,
				"Content-Type": "application/json",
				"MCP-Protocol-Version": PROTOCOL_2025,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
		});
		expect(ok.status).toBe(200);
	});

	it("closes refused connections at once (including endless bodies) so 16 refused requests cannot lock out good ones, while MCP answers stay keep-alive", async () => {
		const ctx = await startTestServer({
			serverOptions: { requestTimeoutMs: 5_000, connectionsCheckingIntervalMs: 100 },
		});

		// 1. 16 connections refused for Origin and left open by the client do not fill maxConnections.
		const evilSockets: net.Socket[] = [];
		openCleanups.push(() => {
			for (const s of evilSockets) s.destroy();
		});
		for (let i = 0; i < 16; i++) {
			await new Promise<void>((resolve) => {
				const s = net.connect(ctx.port, "127.0.0.1", () => {
					s.write(
						`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nOrigin: https://evil.example\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`,
					);
				});
				s.on("data", () => resolve());
				s.on("error", () => undefined);
				evilSockets.push(s);
			});
		}

		// A good request right after still gets 200 and stays keep-alive.
		const good = await sendHttp(ctx.port, {
			headers: {
				Authorization: `Bearer ${ctx.secret}`,
				"Content-Type": "application/json",
				"MCP-Protocol-Version": PROTOCOL_2025,
				Connection: "keep-alive",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
		});
		expect(good.status).toBe(200);
		expect(good.headers.connection).not.toBe("close");

		// 2. A refused request with an endless body is closed right away, not only at the 5s timeout.
		const started = Date.now();
		const endless = await new Promise<{ closed: boolean; received: string }>((resolve) => {
			const s = net.connect(ctx.port, "127.0.0.1", () => {
				s.write(
					`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nOrigin: https://evil.example\r\nContent-Type: application/json\r\nContent-Length: 1000000\r\n\r\nhello`,
				);
			});
			let received = "";
			s.on("data", (d) => {
				received += d.toString("utf8");
			});
			s.on("error", () => undefined);
			s.on("close", () => resolve({ closed: true, received }));
		});
		expect(endless.closed).toBe(true);
		expect(endless.received).toContain("403");
		expect(endless.received.toLowerCase()).toContain("connection: close");
		expect(Date.now() - started).toBeLessThan(800);
	});

	it("enforces the 16-connection limit on silent sockets", async () => {
		let accepted = 0;
		const allAccepted = defer<void>();
		const wrappedHttp = {
			createServer: (opts: http.ServerOptions, listener?: http.RequestListener) => {
				const srv = http.createServer(opts, listener);
				srv.on("connection", () => {
					accepted++;
					if (accepted === 16) allAccepted.resolve();
				});
				return srv;
			},
		};
		const ctx = await startTestServer({
			serverOptions: {
				requestTimeoutMs: 60_000,
				connectionsCheckingIntervalMs: 10_000,
				loadHttp: () => wrappedHttp as unknown as HttpModuleLike,
			},
		});

		const silent: net.Socket[] = [];
		openCleanups.push(() => {
			for (const s of silent) s.destroy();
		});
		for (let i = 0; i < 16; i++) {
			await new Promise<void>((resolve) => {
				const s = net.connect(ctx.port, "127.0.0.1", resolve);
				s.resume();
				s.on("error", () => undefined);
				silent.push(s);
			});
		}
		await allAccepted.promise;

		// 17th connection is dropped while all 16 slots are occupied.
		const seventeenth = await new Promise<{ got: string; dropped: boolean }>((resolve) => {
			const s = net.connect(ctx.port, "127.0.0.1", () => {
				s.write(
					`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nAuthorization: Bearer ${ctx.secret}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`,
				);
			});
			let got = "";
			s.on("data", (d) => {
				got += d.toString("utf8");
			});
			s.on("error", () => resolve({ got, dropped: true }));
			s.on("close", () => resolve({ got, dropped: true }));
		});
		expect(seventeenth.dropped).toBe(true);
		expect(seventeenth.got).toBe("");
	});

	it("recovers after silent sockets time out", async () => {
		const ctx = await startTestServer({
			serverOptions: { requestTimeoutMs: 120, connectionsCheckingIntervalMs: 25 },
		});

		const silent: net.Socket[] = [];
		openCleanups.push(() => {
			for (const s of silent) s.destroy();
		});
		const closed: Promise<void>[] = [];
		for (let i = 0; i < 16; i++) {
			const s = net.connect(ctx.port, "127.0.0.1");
			s.resume();
			s.on("error", () => undefined);
			closed.push(new Promise<void>((resolve) => (s.destroyed || s.closed ? resolve() : s.once("close", () => resolve()))));
			silent.push(s);
		}

		// Wait for all 16 silent sockets to be closed by the server timeout, then verify a good request succeeds.
		await Promise.all(closed);
		const after = await sendHttp(ctx.port, {
			headers: {
				Authorization: `Bearer ${ctx.secret}`,
				"Content-Type": "application/json",
				"MCP-Protocol-Version": PROTOCOL_2025,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
		});
		expect(after.status).toBe(200);
	});
});

describe("AI apps local server: full protocol flows, switching, races and isolation (#282)", () => {
	it("completes a full 2026-07-28 conversation (discover, tools/list, tools/call)", async () => {
		const ctx = await startTestServer();
		const call2026 = (method: string, params: Record<string, unknown>, toolName?: string) =>
			sendHttp(ctx.port, {
				headers: {
					Authorization: `Bearer ${ctx.secret}`,
					"Content-Type": "application/json",
					"MCP-Protocol-Version": PROTOCOL_2026,
					"Mcp-Method": method,
					...(toolName === undefined ? {} : { "Mcp-Name": toolName }),
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method,
					params: {
						...params,
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				}),
			});

		const disc = await call2026("server/discover", {});
		expect(disc.status).toBe(200);
		expect(JSON.parse(disc.body)).toMatchObject({
			result: { supportedVersions: [PROTOCOL_2026, PROTOCOL_2025], ttlMs: 0, cacheScope: "private" },
		});

		const listed = await call2026("tools/list", {});
		expect(listed.status).toBe(200);
		const tools = (JSON.parse(listed.body) as { result: { tools: { name: string }[] } }).result.tools;
		expect(tools.map((t) => t.name)).toEqual(["logwell_get_overview", "logwell_find_tasks", "logwell_get_task"]);

		const found = await call2026("tools/call", { name: "logwell_find_tasks", arguments: { list: "Home" } }, "logwell_find_tasks");
		expect(found.status).toBe(200);
		const items = (JSON.parse(found.body) as { result: { structuredContent: { items: { title: string }[] } } }).result.structuredContent.items;
		expect(items.map((i) => i.title)).toEqual(["Call the bank"]);
	});

	it("completes a full 2025-11-25 conversation without a version header after initialize (VS Code server list)", async () => {
		const ctx = await startTestServer();
		const post = (body: Record<string, unknown>) =>
			sendHttp(ctx.port, {
				headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});

		const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL_2025 } });
		expect(init.status).toBe(200);
		expect((JSON.parse(init.body) as { result: { protocolVersion: string } }).result.protocolVersion).toBe(PROTOCOL_2025);

		const notif = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
		expect(notif.status).toBe(202);
		expect(notif.body).toBe("");

		const listed = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
		expect(listed.status).toBe(200);
		expect((JSON.parse(listed.body) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)).toEqual([
			"logwell_get_overview",
			"logwell_find_tasks",
			"logwell_get_task",
		]);

		const called = await post({
			jsonrpc: "2.0",
			id: 3,
			method: "tools/call",
			params: { name: "logwell_get_task", arguments: { task_id: ctx.callBank.id } },
		});
		expect(called.status).toBe(200);
		expect((JSON.parse(called.body) as { result: { structuredContent: { task: { title: string } } } }).result.structuredContent.task.title).toBe(
			"Call the bank",
		);
	});

	it("switches databases without restarting: old keys stop at once and new database keys serve new tasks", async () => {
		const ctx = await startTestServer();
		const h2 = await appHarness({ now: "2026-12-24T12:00:00.000Z" });
		h2.app.store.host.data.meta.dbId = "db-second";
		const work = await h2.app.categories.create("Work");
		await h2.app.tasks.create({ title: "Submit invoice", categoryId: work.id });
		const key2 = await ctx.server.keys.create("db-second", { name: "Second DB app", app: "vs-code" });

		// Switch active database without stopping the server.
		ctx.setCurrentApp(h2.app);
		expect(ctx.server.state).toEqual({ kind: "listening", port: ctx.port });

		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_find_tasks" } });
		const oldKeyRes = await sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
			body,
		});
		expect(oldKeyRes.status).toBe(401);

		const newKeyRes = await sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${key2.secret}`, "Content-Type": "application/json" },
			body,
		});
		expect(newKeyRes.status).toBe(200);
		const items = (JSON.parse(newKeyRes.body) as { result: { structuredContent: { items: { title: string }[] } } }).result.structuredContent.items;
		expect(items.map((i) => i.title)).toEqual(["Submit invoice"]);
		expect(ctx.server.activity.list("db-second")).toHaveLength(1);
		expect(ctx.server.activity.list(ctx.h.app.store.storableDbId())).toEqual([]);
	});

	it("refuses a key revoked while its request is in flight and records nothing", async () => {
		const ctx = await startTestServer();
		const entered = defer<void>();
		const gate = defer<void>();
		const realDigest = crypto.subtle.digest.bind(crypto.subtle);
		vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (alg, data) => {
			entered.resolve();
			await gate.promise;
			return realDigest(alg, data);
		});

		const pending = sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_get_overview" } }),
		});

		await entered.promise;
		ctx.server.keys.revoke(ctx.h.app.store.storableDbId(), ctx.key.id);
		gate.resolve();

		const res = await pending;
		expect(res.status).toBe(401);
		expect(ctx.server.activity.list(ctx.h.app.store.storableDbId())).toEqual([]);
	});

	it("runs nothing if the database switches or the server stops while a request waits on key verification", async () => {
		// 1. Database switches mid-verification -> 503, nothing runs, nothing recorded.
		const ctx = await startTestServer();
		const h2 = await appHarness({ now: "2026-12-24T12:00:00.000Z" });
		h2.app.store.host.data.meta.dbId = "db-other";
		const entered1 = defer<void>();
		const gate1 = defer<void>();
		const realDigest = crypto.subtle.digest.bind(crypto.subtle);
		vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (alg, data) => {
			entered1.resolve();
			await gate1.promise;
			return realDigest(alg, data);
		});

		const req1 = sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_get_overview" } }),
		});
		await entered1.promise;
		ctx.setCurrentApp(h2.app);
		gate1.resolve();

		const res1 = await req1;
		expect(res1.status).toBe(503);
		expect(ctx.server.activity.list(ctx.h.app.store.storableDbId())).toEqual([]);
		expect(ctx.server.activity.list("db-other")).toEqual([]);

		// 2. Server stops mid-verification -> nothing runs, nothing recorded.
		const ctx2 = await startTestServer();
		const entered2 = defer<void>();
		const gate2 = defer<void>();
		vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (alg, data) => {
			entered2.resolve();
			await gate2.promise;
			return realDigest(alg, data);
		});
		const req2 = sendHttp(ctx2.port, {
			headers: { Authorization: `Bearer ${ctx2.secret}`, "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_get_overview" } }),
		}).catch(() => null);
		await entered2.promise;
		const stopping = ctx2.server.stop();
		gate2.resolve();
		await Promise.all([stopping, req2]);
		expect(ctx2.server.activity.list(ctx2.h.app.store.storableDbId())).toEqual([]);
	});

	it("keeps the same RateLimiter across stop and start so toggling does not reset a key's limits", async () => {
		const ctx = await startTestServer();
		const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_get_overview" } });
		for (let i = 0; i < RATE_LIMITS.read; i++) {
			const res = await sendHttp(ctx.port, {
				headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
				body,
			});
			expect(res.status).toBe(200);
		}

		await ctx.server.stop();
		await ctx.server.start(0);
		const newPort = ctx.server.state.kind === "listening" ? ctx.server.state.port : 0;
		const blocked = await sendHttp(newPort, {
			headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
			body,
		});
		expect(blocked.status).toBe(200);
		const parsed = JSON.parse(blocked.body) as { result: { isError: boolean; content: { text: string }[] } };
		expect(parsed.result.isError).toBe(true);
		expect((JSON.parse(parsed.result.content[0]!.text) as { code: string }).code).toBe("rate_limited");
	});

	it("survives broken connections without stopping, showing a notice, or logging secrets/headers/bodies", async () => {
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const ctx = await startTestServer();

		// Abruptly reset a half-sent request.
		const socket = net.connect(ctx.port, "127.0.0.1");
		await new Promise<void>((resolve) => socket.once("connect", resolve));
		socket.write(`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${ctx.port}\r\nAuthorization: Bearer ${ctx.secret}\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{"partial":`);
		socket.destroy();
		await new Promise((r) => setTimeout(r, 20));

		// Server is still healthy and never notified the user or logged any secret.
		const res = await sendHttp(ctx.port, {
			headers: { Authorization: `Bearer ${ctx.secret}`, "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
		});
		expect(res.status).toBe(200);
		expect(ctx.notices).toEqual([]);
		const allLogs = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls].flat().map(String).join(" ");
		expect(allLogs).not.toContain(ctx.secret);
		expect(allLogs).not.toContain("Call the bank");
	});
});

describe("AI apps plugin lifecycle in src/main.ts (#282)", () => {
	it("stays off on startup when the stored switch is off, and closes the port on onunload (including while opening)", async () => {
		const fake = fakeApp();
		fake.files.set("A.cpbase", emptyDbText("db-a", "r-aaaaaaaaaaaa"));

		// 1. Default (switch off): layoutReady does not start the server.
		const plugin = await loadPlugin(fake, "A.cpbase");
		openCleanups.push(() => plugin.onunload());
		expect(plugin.aiApps.state).toEqual({ kind: "off" });

		// 2. Starting on port 0 serves the open database, and onunload closes the port immediately.
		const created = await plugin.aiApps.keys.create(plugin.session!.app.store.storableDbId(), {
			name: "Console test",
			app: "claude-code",
		});
		await plugin.aiApps.start(0);
		expect(plugin.aiApps.state.kind).toBe("listening");
		const port = plugin.aiApps.state.kind === "listening" ? plugin.aiApps.state.port : 0;

		const res = await sendHttp(port, {
			headers: { Authorization: `Bearer ${created.secret}`, "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "logwell_get_overview" } }),
		});
		expect(res.status).toBe(200);

		plugin.onunload();
		expect(plugin.aiApps.state).toEqual({ kind: "off" });
		await vi.waitFor(async () => expect(await canConnect(port)).toBe(false));

		// 3. Unloading while start(0) is mid-listen closes the port that was being opened.
		const fake2 = fakeApp();
		fake2.files.set("A.cpbase", emptyDbText("db-a", "r-aaaaaaaaaaaa"));
		const plugin2 = await loadPlugin(fake2, "A.cpbase");
		openCleanups.push(() => plugin2.onunload());
		let openingPort = 0;
		const realListen = Object.getOwnPropertyDescriptor(net.Server.prototype, "listen")!.value as (
			this: net.Server,
			...args: unknown[]
		) => net.Server;
		vi.spyOn(net.Server.prototype, "listen").mockImplementation(function (
			this: net.Server,
			...args: unknown[]
		) {
			this.once("listening", () => {
				const addr = this.address();
				if (addr !== null && typeof addr === "object") openingPort = addr.port;
			});
			const result = realListen.apply(this, args);
			plugin2.onunload();
			return result;
		});
		await plugin2.aiApps.start(0);
		expect(plugin2.aiApps.state).toEqual({ kind: "off" });
		expect(openingPort).toBeGreaterThan(0);
		expect(await canConnect(openingPort)).toBe(false);
	});

	it("starts automatically in onLayoutReady when the stored switch is on", async () => {
		const fake = fakeApp();
		fake.files.set("A.cpbase", emptyDbText("db-a", "r-aaaaaaaaaaaa"));
		fake.local.set(AI_APPS_STORAGE_KEY, { v: 1, on: true, port: 28125 });

		// Redirect port 28125 -> 0 on the real http server so the test never uses a fixed port.
		const plugin = await loadPlugin(fake, "A.cpbase", { ready: false });
		openCleanups.push(() => plugin.onunload());
		const startSpy = vi.spyOn(plugin.aiApps, "start").mockImplementation(() =>
			AiAppsServer.prototype.start.call(plugin.aiApps, 0),
		);

		plugin.settings.activeDatabasePath = "A.cpbase";
		fake.layoutReady();
		await plugin.ready();
		await vi.waitFor(() => expect(plugin.aiApps.state.kind).toBe("listening"));

		expect(startSpy).toHaveBeenCalledWith(28125);
		expect(plugin.aiApps.state.kind).toBe("listening");
		const port = plugin.aiApps.state.kind === "listening" ? plugin.aiApps.state.port : 0;
		expect(await canConnect(port)).toBe(true);

		plugin.onunload();
		await vi.waitFor(async () => expect(await canConnect(port)).toBe(false));
	});
});
