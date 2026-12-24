import { type App, Platform } from "obsidian";
import type { CheckpointApp } from "../app/App";
import { AccessKeyStore, ActivityLog, RateLimiter, type StoredAiActivity, type StoredAiKeys } from "../app/integrations/keys";
import { handleMcpRequest } from "../app/integrations/mcp";
import { DEFAULT_AI_APPS_PORT } from "../app/integrations/setup";
import type { AiActivityPort, AiKeysPort } from "../app/ports";
import { invalidValue } from "../domain/errors";
import { type Clock, systemClock } from "../domain/ports";
import { isRecord } from "../domain/types";
import { loadVersionedLocal } from "./localJson";
import { plainNotice } from "./notices";

// Local opt-in HTTP server for AI apps on 127.0.0.1 and its device-local storage adapters.
// All MCP protocol rules live in src/app/integrations/mcp.ts; this file handles HTTP transport and lifecycle only.

export const AI_APPS_STORAGE_KEY = "logwell-ai-apps";
export { DEFAULT_AI_APPS_PORT };
export const MIN_AI_APPS_PORT = 1024;
export const MAX_AI_APPS_PORT = 65535;

const LOOPBACK_HOST = "127.0.0.1";
const MCP_PATH = "/mcp";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CONNECTIONS = 16;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_CHECK_INTERVAL_MS = 1_000;
const BEARER_RE = /^Bearer\s+(\S+)$/i;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8");

type LocalStorageHost = Pick<App, "loadLocalStorage" | "saveLocalStorage">;

export interface AiAppsConfig {
	readonly on: boolean;
	readonly port: number;
}

export type AiAppsServerState =
	| { readonly kind: "off" }
	| { readonly kind: "listening"; readonly port: number }
	| { readonly kind: "failed"; readonly port: number; readonly reason: string };

/** Minimal structural types for Node's `http` module, avoiding any Node module import. */
interface SocketLike {
	on(event: string, listener: (...args: unknown[]) => void): unknown;
	destroy(): unknown;
}

interface IncomingRequestLike {
	readonly url?: string;
	readonly method?: string;
	readonly headers: Readonly<Record<string, string | string[] | undefined>>;
	readonly rawHeaders: readonly string[];
	readonly complete: boolean;
	readonly socket?: SocketLike;
	pause(): unknown;
	on(event: string, listener: (...args: unknown[]) => void): unknown;
	removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface ServerResponseLike {
	readonly headersSent: boolean;
	readonly writableEnded: boolean;
	writeHead(statusCode: number, headers?: Readonly<Record<string, string>>): unknown;
	end(chunk?: string, cb?: () => void): unknown;
}

interface HttpServerLike {
	maxConnections: number;
	readonly listening: boolean;
	listen(port: number, host: string): unknown;
	address(): string | { readonly port: number; readonly address: string } | null;
	close(cb?: () => void): unknown;
	on(event: "connection", listener: (socket: SocketLike) => void): unknown;
	on(event: "error", listener: (err: { code?: string }) => void): unknown;
	once(event: "listening", listener: () => void): unknown;
	once(event: "error", listener: (err: { code?: string }) => void): unknown;
	removeListener(event: string, listener: (...args: never[]) => void): unknown;
}

interface HttpServerOptionsLike {
	readonly requestTimeout?: number;
	readonly headersTimeout?: number;
	readonly keepAliveTimeout?: number;
	readonly connectionsCheckingInterval?: number;
}

export interface HttpModuleLike {
	createServer(
		options: HttpServerOptionsLike,
		requestListener?: (req: IncomingRequestLike, res: ServerResponseLike) => void,
	): HttpServerLike;
}

export interface AiAppsServerDeps {
	readonly storage: LocalStorageHost;
	/** Resolves to the active database's app once startup finishes, or null when no database is open. */
	readonly readyApp: () => Promise<CheckpointApp | null>;
	/** Reads the currently open database's app synchronously, or null while closed or switching. */
	readonly currentApp: () => CheckpointApp | null;
	readonly serverVersion: string;
	readonly clock?: Clock;
	readonly notify?: (message: string) => void;
}

export interface AiAppsServerOptions {
	readonly requestTimeoutMs?: number;
	readonly connectionsCheckingIntervalMs?: number;
	readonly loadHttp?: () => HttpModuleLike | null;
}

interface ActiveServer {
	readonly server: HttpServerLike;
	port: number | null;
	readonly sockets: Set<SocketLike>;
}

function isValidConfiguredPort(port: unknown): port is number {
	return typeof port === "number" && Number.isInteger(port) && port >= MIN_AI_APPS_PORT && port <= MAX_AI_APPS_PORT;
}

function isValidBindPort(port: number): boolean {
	return port === 0 || isValidConfiguredPort(port);
}

/** Loads Node's `http` module on desktop only. Never called while off or on mobile. */
function loadNodeHttp(): HttpModuleLike | null {
	if (!Platform.isDesktop) return null;
	// eslint-disable-next-line @typescript-eslint/no-require-imports, no-undef -- Desktop-only local server behind Platform.isDesktop; dynamic ESM loading of http fails in Obsidian.
	return require("http") as HttpModuleLike;
}

/**
 * Hashed AI access keys in the vault's local storage per database (`logwell-ai-keys-<dbId>`).
 * An unreadable value or unknown version is ignored with a warning and left untouched.
 */
export class LocalStorageAiKeys implements AiKeysPort {
	constructor(private readonly app: LocalStorageHost) {}

	private key(dbId: string): string {
		return `logwell-ai-keys-${dbId}`;
	}

	load(dbId: string): unknown {
		return loadVersionedLocal(this.app, this.key(dbId), "AI app access keys");
	}

	save(dbId: string, data: StoredAiKeys | null): void {
		this.app.saveLocalStorage(this.key(dbId), data);
	}
}

/**
 * Recent AI tool calls in the vault's local storage per database (`logwell-ai-activity-<dbId>`).
 * An unreadable value or unknown version is ignored with a warning and left untouched.
 */
export class LocalStorageAiActivity implements AiActivityPort {
	constructor(private readonly app: LocalStorageHost) {}

	private key(dbId: string): string {
		return `logwell-ai-activity-${dbId}`;
	}

	load(dbId: string): unknown {
		return loadVersionedLocal(this.app, this.key(dbId), "AI app activity");
	}

	save(dbId: string, data: StoredAiActivity | null): void {
		this.app.saveLocalStorage(this.key(dbId), data);
	}
}

/**
 * Device-local AI apps switch and port (`logwell-ai-apps`, `{ v: 1, on, port }`).
 * Missing or unreadable data reads as off on port 27125.
 */
export class LocalStorageAiAppsConfig {
	constructor(private readonly app: LocalStorageHost) {}

	load(): AiAppsConfig {
		const raw = loadVersionedLocal(this.app, AI_APPS_STORAGE_KEY, "AI apps settings");
		if (!isRecord(raw)) return { on: false, port: DEFAULT_AI_APPS_PORT };
		const on = raw.on === true;
		const port = isValidConfiguredPort(raw.port) ? raw.port : DEFAULT_AI_APPS_PORT;
		return { on, port };
	}

	save(config: AiAppsConfig): void {
		if (!isValidConfiguredPort(config.port)) {
			invalidValue(`Port must be a whole number from ${MIN_AI_APPS_PORT} to ${MAX_AI_APPS_PORT}.`);
		}
		this.app.saveLocalStorage(AI_APPS_STORAGE_KEY, { v: 1, on: config.on, port: config.port });
	}
}

function headerOccurrences(rawHeaders: readonly string[], name: string): { count: number; value: string } {
	const target = name.toLowerCase();
	let count = 0;
	let value = "";
	for (let i = 0; i < rawHeaders.length; i += 2) {
		if (rawHeaders[i]?.toLowerCase() === target) {
			count++;
			value = rawHeaders[i + 1] ?? "";
		}
	}
	return { count, value };
}

function sendJson(
	res: ServerResponseLike,
	status: number,
	body: Record<string, unknown> | null,
	extraHeaders: Readonly<Record<string, string>> = {},
	onFlushed?: () => void,
): void {
	if (res.headersSent || res.writableEnded) return;
	const headers: Record<string, string> = { ...extraHeaders };
	if (body === null) {
		res.writeHead(status, headers);
		res.end(undefined, onFlushed);
		return;
	}
	const text = JSON.stringify(body);
	headers["Content-Type"] = "application/json";
	headers["Content-Length"] = String(UTF8_ENCODER.encode(text).byteLength);
	res.writeHead(status, headers);
	res.end(text, onFlushed);
}

/** Sends an HTTP-layer refusal with `Connection: close` and drops any still-streaming socket right away. */
function sendRefusal(
	req: IncomingRequestLike,
	res: ServerResponseLike,
	status: number,
	body: Record<string, unknown> | null,
	extraHeaders: Readonly<Record<string, string>> = {},
): void {
	sendJson(res, status, body, { ...extraHeaders, Connection: "close" }, () => {
		if (!req.complete) req.socket?.destroy();
	});
}

function sendUnauthorized(req: IncomingRequestLike, res: ServerResponseLike): void {
	sendRefusal(
		req,
		res,
		401,
		{ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized." } },
		{ "WWW-Authenticate": "Bearer" },
	);
}

function sendUnavailable(req: IncomingRequestLike, res: ServerResponseLike): void {
	sendRefusal(req, res, 503, { jsonrpc: "2.0", error: { code: -32000, message: "No Logwell database is open." } });
}

type BodyReadResult =
	| { readonly kind: "ok"; readonly text: string }
	| { readonly kind: "too-large" }
	| { readonly kind: "aborted" };

function readBody(req: IncomingRequestLike, maxBytes: number): Promise<BodyReadResult> {
	return new Promise((resolve) => {
		const chunks: Uint8Array[] = [];
		let totalBytes = 0;
		let done = false;

		const finish = (result: BodyReadResult): void => {
			if (done) return;
			done = true;
			req.removeListener("data", onData);
			req.removeListener("end", onEnd);
			req.removeListener("error", onAbort);
			req.removeListener("aborted", onAbort);
			req.removeListener("close", onClose);
			resolve(result);
		};

		const onData = (chunk: unknown): void => {
			const bytes = ArrayBuffer.isView(chunk)
				? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
				: typeof chunk === "string"
					? UTF8_ENCODER.encode(chunk)
					: new Uint8Array(0);
			totalBytes += bytes.byteLength;
			if (totalBytes > maxBytes) {
				req.pause();
				finish({ kind: "too-large" });
				return;
			}
			chunks.push(bytes);
		};

		const onEnd = (): void => {
			const combined = new Uint8Array(totalBytes);
			let offset = 0;
			for (const part of chunks) {
				combined.set(part, offset);
				offset += part.byteLength;
			}
			finish({ kind: "ok", text: UTF8_DECODER.decode(combined) });
		};

		const onAbort = (): void => {
			finish({ kind: "aborted" });
		};

		const onClose = (): void => {
			if (!req.complete) finish({ kind: "aborted" });
		};

		req.on("data", onData);
		req.on("end", onEnd);
		req.on("error", onAbort);
		req.on("aborted", onAbort);
		req.on("close", onClose);
	});
}

function closeServerNow(entry: ActiveServer): Promise<void> {
	return new Promise((resolve) => {
		let settled = false;
		const done = (): void => {
			if (settled) return;
			settled = true;
			resolve();
		};
		try {
			entry.server.close(() => done());
			for (const socket of entry.sockets) socket.destroy();
			entry.sockets.clear();
		} catch {
			done();
		}
		if (!entry.server.listening) done();
	});
}

function forwardHeadersWithoutAuth(
	headers: IncomingRequestLike["headers"],
): Readonly<Record<string, string | string[] | undefined>> {
	const out: Record<string, string | string[] | undefined> = {};
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === "authorization") continue;
		out[k] = v;
	}
	return out;
}

/**
 * Local loopback HTTP server for Logwell's AI app connection.
 * Off by default; never loads Node's `http` module while off or on mobile.
 */
export class AiAppsServer {
	readonly config: LocalStorageAiAppsConfig;
	readonly keys: AccessKeyStore;
	readonly activity: ActivityLog;

	private readonly rateLimiter: RateLimiter;
	private readonly notify: (message: string) => void;
	private readonly requestTimeoutMs: number;
	private readonly connectionsCheckingIntervalMs: number;
	private readonly loadHttp: () => HttpModuleLike | null;

	private currentState: AiAppsServerState = { kind: "off" };
	private active: ActiveServer | null = null;
	private generation = 0;
	private disposed = false;
	private chain: Promise<void> = Promise.resolve();

	constructor(
		private readonly deps: AiAppsServerDeps,
		options: AiAppsServerOptions = {},
	) {
		const clock = deps.clock ?? systemClock;
		this.config = new LocalStorageAiAppsConfig(deps.storage);
		this.keys = new AccessKeyStore(new LocalStorageAiKeys(deps.storage));
		this.activity = new ActivityLog(new LocalStorageAiActivity(deps.storage), clock);
		this.rateLimiter = new RateLimiter(clock);
		this.notify = deps.notify ?? plainNotice;
		this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		this.connectionsCheckingIntervalMs =
			options.connectionsCheckingIntervalMs ??
			Math.min(DEFAULT_CHECK_INTERVAL_MS, Math.max(20, Math.floor(this.requestTimeoutMs / 4)));
		this.loadHttp = options.loadHttp ?? loadNodeHttp;
	}

	get state(): AiAppsServerState {
		return this.currentState;
	}

	/** Starts listening on `127.0.0.1:<port>` (defaults to stored port). No-op on mobile or after dispose. */
	start(port?: number): Promise<void> {
		if (this.disposed || !Platform.isDesktop) return Promise.resolve();
		const targetPort = port ?? this.config.load().port;
		if (!isValidBindPort(targetPort)) {
			invalidValue(`Port must be a whole number from ${MIN_AI_APPS_PORT} to ${MAX_AI_APPS_PORT}.`);
		}
		const gen = ++this.generation;
		return this.enqueue(async () => {
			if (this.disposed || gen !== this.generation) return;
			if (this.active !== null && this.currentState.kind === "listening" && targetPort !== 0 && this.active.port === targetPort) {
				return;
			}
			await this.closeActive();
			if (this.disposed || gen !== this.generation) return;

			let entry: ActiveServer | null = null;
			try {
				const httpMod = this.loadHttp();
				if (this.disposed || gen !== this.generation) return;
				if (httpMod === null) {
					this.failStart(targetPort);
					return;
				}

				const sockets = new Set<SocketLike>();
				const server = httpMod.createServer(
					{
						requestTimeout: this.requestTimeoutMs,
						headersTimeout: this.requestTimeoutMs,
						keepAliveTimeout: this.requestTimeoutMs,
						connectionsCheckingInterval: this.connectionsCheckingIntervalMs,
					},
					(req, res) => {
						void this.handleHttpRequest(entry!, req, res);
					},
				);
				entry = { server, port: null, sockets };
				server.maxConnections = MAX_CONNECTIONS;
				server.on("connection", (socket) => {
					sockets.add(socket);
					socket.on("error", () => undefined);
					socket.on("close", () => sockets.delete(socket));
				});
				this.active = entry;

				const outcome = await new Promise<{ ok: true; port: number } | { ok: false; code: string | undefined }>((resolve) => {
					const onListening = (): void => {
						server.removeListener("error", onError);
						const addr = server.address();
						const bound = addr !== null && typeof addr === "object" ? addr.port : targetPort;
						resolve({ ok: true, port: bound });
					};
					const onError = (err: { code?: string }): void => {
						server.removeListener("listening", onListening);
						resolve({ ok: false, code: err.code });
					};
					server.once("listening", onListening);
					server.once("error", onError);
					try {
						server.listen(targetPort, LOOPBACK_HOST);
					} catch (err) {
						server.removeListener("listening", onListening);
						server.removeListener("error", onError);
						resolve({ ok: false, code: errorCodeOf(err) });
					}
				});

				if (!outcome.ok) {
					if (this.active === entry) this.active = null;
					await closeServerNow(entry);
					if (this.disposed || gen !== this.generation) return;
					this.failStart(targetPort, outcome.code);
					return;
				}

				// Keep a runtime error listener so a post-bind server error never becomes uncaught.
				server.on("error", () => undefined);

				if (this.disposed || gen !== this.generation) {
					if (this.active === entry) this.active = null;
					await closeServerNow(entry);
					return;
				}

				entry.port = outcome.port;
				this.currentState = { kind: "listening", port: outcome.port };
			} catch (err) {
				if (entry !== null) {
					if (this.active === entry) this.active = null;
					await closeServerNow(entry);
				}
				if (this.disposed || gen !== this.generation) return;
				this.failStart(targetPort, errorCodeOf(err));
			}
		});
	}

	/** Stops the server, closes open connections and frees the port immediately. */
	stop(): Promise<void> {
		this.generation++;
		this.currentState = { kind: "off" };
		return this.enqueue(async () => {
			await this.closeActive();
		});
	}

	/** Aligns the running server with the stored `{ v: 1, on, port }` setting. */
	syncFromStorage(): Promise<void> {
		const cfg = this.config.load();
		if (!cfg.on) return this.stop();
		return this.start(cfg.port);
	}

	/** Permanently stops the server when the plugin unloads, closing any in-flight open too. */
	dispose(): Promise<void> {
		this.disposed = true;
		return this.stop();
	}

	private failStart(port: number, code?: string): void {
		const reason = code === "EADDRINUSE" ? `Port ${port} is already in use.` : `Could not listen on port ${port}.`;
		this.currentState = { kind: "failed", port, reason };
		this.notify(
			code === "EADDRINUSE"
				? `Logwell could not start on port ${port}: the port is already in use.`
				: `Logwell could not start on port ${port}.`,
		);
	}

	private enqueue(step: () => Promise<void>): Promise<void> {
		const next = this.chain.then(step, step);
		this.chain = next.catch(() => undefined);
		return next;
	}

	private async closeActive(): Promise<void> {
		const entry = this.active;
		this.active = null;
		if (entry === null) return;
		await closeServerNow(entry);
	}

	private isActiveEntry(entry: ActiveServer): boolean {
		return !this.disposed && this.active === entry && this.currentState.kind === "listening";
	}

	private async handleHttpRequest(entry: ActiveServer, req: IncomingRequestLike, res: ServerResponseLike): Promise<void> {
		try {
			const boundPort = entry.port;
			if (!this.isActiveEntry(entry) || boundPort === null) {
				sendUnavailable(req, res);
				return;
			}

			// 1. Refuse any Origin header (including empty or "null") and any missing, doubled or non-loopback Host.
			if (headerOccurrences(req.rawHeaders, "origin").count > 0) {
				sendRefusal(req, res, 403, { error: "Forbidden." });
				return;
			}
			const host = headerOccurrences(req.rawHeaders, "host");
			const lowerHost = host.value.toLowerCase();
			if (host.count !== 1 || (lowerHost !== `${LOOPBACK_HOST}:${boundPort}` && lowerHost !== `localhost:${boundPort}`)) {
				sendRefusal(req, res, 403, { error: "Forbidden." });
				return;
			}

			// Path check after Host and Origin: only /mcp (ignore query string; never read a key from it).
			const rawUrl = req.url ?? "";
			const qIdx = rawUrl.indexOf("?");
			const pathname = qIdx < 0 ? rawUrl : rawUrl.slice(0, qIdx);
			if (pathname !== MCP_PATH) {
				sendRefusal(req, res, 404, { error: "Not found." });
				return;
			}

			// 2. Method must be POST.
			if (req.method !== "POST") {
				sendRefusal(req, res, 405, req.method === "HEAD" ? null : { error: "Method not allowed." }, { Allow: "POST" });
				return;
			}

			// 3a. Content-Type must be application/json.
			const contentType = headerOccurrences(req.rawHeaders, "content-type");
			const mediaType = contentType.value.split(";")[0]?.trim().toLowerCase() ?? "";
			if (contentType.count !== 1 || mediaType !== "application/json") {
				sendRefusal(req, res, 415, { error: "Content-Type must be application/json." });
				return;
			}

			// 3b. Body must stay within 64 KB (checked before parsing, both declared and streamed).
			const contentLength = headerOccurrences(req.rawHeaders, "content-length");
			if (contentLength.count > 1) {
				sendRefusal(req, res, 400, { error: "Invalid Content-Length." });
				return;
			}
			if (contentLength.count === 1) {
				const declared = Number(contentLength.value.trim());
				if (!Number.isInteger(declared) || declared < 0) {
					sendRefusal(req, res, 400, { error: "Invalid Content-Length." });
					return;
				}
				if (declared > MAX_BODY_BYTES) {
					sendRefusal(req, res, 413, { error: "Request body too large." });
					return;
				}
			}

			const bodyResult = await readBody(req, MAX_BODY_BYTES);
			if (bodyResult.kind === "aborted") return;
			if (bodyResult.kind === "too-large") {
				sendRefusal(req, res, 413, { error: "Request body too large." });
				return;
			}
			if (!this.isActiveEntry(entry)) {
				sendUnavailable(req, res);
				return;
			}

			// 4. Open database check (after plugin.ready()), refusing a damaged placeholder.
			const openApp = await this.deps.readyApp();
			if (!this.isActiveEntry(entry)) {
				sendUnavailable(req, res);
				return;
			}
			const dbId = openApp === null ? null : openApp.store.storableDbId();
			if (openApp === null || dbId === null) {
				sendUnavailable(req, res);
				return;
			}

			// 5. Authenticate via Authorization: Bearer <key> only.
			const auth = headerOccurrences(req.rawHeaders, "authorization");
			const bearerMatch = auth.count === 1 ? BEARER_RE.exec(auth.value.trim()) : null;
			if (bearerMatch === null) {
				sendUnauthorized(req, res);
				return;
			}
			const key = await this.keys.verify(dbId, bearerMatch[1]!, openApp.store.state.categories);

			// After the last wait and before running any tool, confirm the server is still on and the same database is still open.
			const currentApp = this.deps.currentApp();
			if (!this.isActiveEntry(entry) || currentApp !== openApp || currentApp.store.storableDbId() !== dbId) {
				sendUnavailable(req, res);
				return;
			}

			if (key === null) {
				sendUnauthorized(req, res);
				return;
			}

			// Parse JSON body (malformed JSON -> 400 -32700).
			let parsed: unknown;
			try {
				parsed = JSON.parse(bodyResult.text) as unknown;
			} catch {
				sendRefusal(req, res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error." } });
				return;
			}

			// Hand off to the pure MCP protocol handler (Authorization stripped; responses keep keep-alive).
			const mcpRes = handleMcpRequest({
				headers: forwardHeadersWithoutAuth(req.headers),
				body: parsed,
				key,
				app: openApp,
				serverVersion: this.deps.serverVersion,
				rateLimiter: this.rateLimiter,
				activityLog: this.activity,
			});
			sendJson(res, mcpRes.status, mcpRes.body, mcpRes.headers);
		} catch {
			sendRefusal(req, res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal error." } });
		}
	}
}

function errorCodeOf(err: unknown): string | undefined {
	return isRecord(err) && typeof err.code === "string" ? err.code : undefined;
}
