import { afterEach, describe, expect, it, vi } from "vitest";
import {
	PROTOCOL_2025,
	PROTOCOL_2026,
	SERVER_INSTRUCTIONS,
	SERVER_NAME,
	SUPPORTED_PROTOCOL_VERSIONS,
} from "../../src/app/integrations/mcp";
import { ActivityLog, RATE_LIMITS, RATE_WINDOW_MS, TOOL_ERROR_CODES } from "../../src/app/integrations/keys";
import { READ_TOOL_DEFINITIONS, type McpToolDefinition } from "../../src/app/integrations/toolSchemas";
import type { AiActivityPort } from "../../src/app/ports";
import { isRecord } from "../../src/domain/types";
import { integrationsHarness, seedReadWorkspace } from "./integrations-harness";

// Minimal strict JSON Schema 2020-12 validator for verifying every tool output against its declared outputSchema.
function validateSchema(value: unknown, schema: Record<string, unknown>, root: Record<string, unknown> = schema, path = "$"): string[] {
	if (typeof schema.$ref === "string") {
		const prefix = "#/$defs/";
		if (!schema.$ref.startsWith(prefix)) return [`${path}: unsupported $ref ${schema.$ref}`];
		const defName = schema.$ref.slice(prefix.length);
		const defs = isRecord(root.$defs) ? root.$defs : undefined;
		const target = defs?.[defName];
		if (!isRecord(target)) return [`${path}: missing $def ${defName}`];
		return validateSchema(value, target, root, path);
	}

	if (Array.isArray(schema.oneOf)) {
		const branches = schema.oneOf.filter(isRecord);
		const passing = branches.filter((branch) => validateSchema(value, branch, root, path).length === 0);
		if (passing.length !== 1) {
			return [`${path}: expected value to match exactly 1 oneOf branch, matched ${passing.length}`];
		}
		return [];
	}

	if ("const" in schema && value !== schema.const) {
		return [`${path}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`];
	}

	if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
		return [`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`];
	}

	if (schema.type !== undefined) {
		const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
		const matchesType = allowed.some((t) => {
			if (t === "null") return value === null;
			if (t === "boolean") return typeof value === "boolean";
			if (t === "string") return typeof value === "string";
			if (t === "number") return typeof value === "number" && Number.isFinite(value);
			if (t === "integer") return typeof value === "number" && Number.isInteger(value);
			if (t === "array") return Array.isArray(value);
			if (t === "object") return isRecord(value);
			return false;
		});
		if (!matchesType) {
			return [`${path}: expected type ${JSON.stringify(allowed)}, got ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value}`];
		}
	}

	const errors: string[] = [];

	if (typeof value === "number") {
		if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
		if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
	}

	if (typeof value === "string") {
		if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${path}: length < ${schema.minLength}`);
		if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${path}: length > ${schema.maxLength}`);
	}

	if (Array.isArray(value) && isRecord(schema.items)) {
		for (let i = 0; i < value.length; i++) {
			errors.push(...validateSchema(value[i], schema.items, root, `${path}[${i}]`));
		}
	}

	if (isRecord(value)) {
		const props = isRecord(schema.properties) ? schema.properties : {};
		if (Array.isArray(schema.required)) {
			for (const req of schema.required) {
				if (typeof req === "string" && !(req in value)) {
					errors.push(`${path}: missing required property "${req}"`);
				}
			}
		}
		for (const [k, v] of Object.entries(value)) {
			if (k in props && isRecord(props[k])) {
				errors.push(...validateSchema(v, props[k], root, `${path}.${k}`));
			} else if (schema.additionalProperties === false) {
				errors.push(`${path}: unexpected additional property "${k}"`);
			}
		}
	}

	return errors;
}

const TOOL_ERROR_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		code: { type: "string", enum: [...TOOL_ERROR_CODES] },
		message: { type: "string", minLength: 1 },
		nextStep: { type: "string", minLength: 1 },
		retryable: { type: "boolean" },
		details: { type: "object" },
	},
	required: ["code", "message", "nextStep", "retryable"],
	additionalProperties: false,
};

type VersionMode = "2026-07-28" | "2025-11-25" | "missing-header" | "unsupported-header" | "unsupported-meta";
type MethodKind = "server/discover" | "initialize" | "ping" | "tools/list" | "tools/call" | "notifications/initialized" | "unknown/method";

function buildRequest(mode: VersionMode, method: MethodKind, toolName = "logwell_get_overview", toolArgs: Record<string, unknown> = {}) {
	const headers: Record<string, string> = {};
	const params: Record<string, unknown> =
		method === "tools/call"
			? { name: toolName, arguments: toolArgs }
			: method === "initialize"
				? { protocolVersion: "2026-07-28", capabilities: {}, clientInfo: { name: "test-client", version: "1.0" } }
				: {};

	if (mode === "2026-07-28") {
		headers["MCP-Protocol-Version"] = PROTOCOL_2026;
		headers["Mcp-Method"] = method;
		if (method === "tools/call") headers["Mcp-Name"] = toolName;
		params._meta = {
			"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
			"io.modelcontextprotocol/clientCapabilities": {},
		};
	} else if (mode === "2025-11-25") {
		headers["MCP-Protocol-Version"] = PROTOCOL_2025;
	} else if (mode === "unsupported-header") {
		headers["MCP-Protocol-Version"] = "2025-03-26";
	} else if (mode === "unsupported-meta") {
		params._meta = {
			"io.modelcontextprotocol/protocolVersion": "2099-01-01",
			"io.modelcontextprotocol/clientCapabilities": {},
		};
	}

	const body: Record<string, unknown> =
		method === "notifications/initialized"
			? { jsonrpc: "2.0", method, params }
			: { jsonrpc: "2.0", id: 1, method, params };

	return { headers, body };
}

describe("MCP protocol handler (#282)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("every protocol version with every method", () => {
		const versions: readonly VersionMode[] = ["2026-07-28", "2025-11-25", "missing-header", "unsupported-header", "unsupported-meta"];
		const methods: readonly MethodKind[] = [
			"server/discover",
			"initialize",
			"ping",
			"tools/list",
			"tools/call",
			"notifications/initialized",
			"unknown/method",
		];

		const cases = versions.flatMap((version) => methods.map((method) => ({ version, method })));

		it.each(cases)("$version × $method", async ({ version, method }) => {
			const h = await integrationsHarness();
			const ws = await seedReadWorkspace(h);
			const req = buildRequest(version, method);
			const res = h.mcp({ headers: req.headers, body: req.body, key: ws.allKey, serverVersion: "1.2.3" });

			if (version === "unsupported-header" || version === "unsupported-meta") {
				expect(res.status).toBe(400);
				expect(res.body).toMatchObject({
					jsonrpc: "2.0",
					error: {
						code: -32022,
						data: {
							supported: [...SUPPORTED_PROTOCOL_VERSIONS],
							requested: version === "unsupported-header" ? "2025-03-26" : "2099-01-01",
						},
					},
				});
				if (method === "notifications/initialized") {
					expect(res.body).not.toHaveProperty("id");
				}
				return;
			}

			if (version === "2026-07-28") {
				if (method === "notifications/initialized") {
					// A message without an id is a notification in both versions: 202 with no body, nothing runs.
					expect(res.status).toBe(202);
					expect(res.body).toBeNull();
					return;
				}
				if (method === "server/discover") {
					expect(res.status).toBe(200);
					expect(res.body).toEqual({
						jsonrpc: "2.0",
						id: 1,
						result: {
							resultType: "complete",
							supportedVersions: [PROTOCOL_2026, PROTOCOL_2025],
							capabilities: { tools: {} },
							instructions: SERVER_INSTRUCTIONS,
							ttlMs: 0,
							cacheScope: "private",
							_meta: { "io.modelcontextprotocol/serverInfo": { name: SERVER_NAME, version: "1.2.3" } },
						},
					});
					return;
				}
				if (method === "tools/list") {
					expect(res.status).toBe(200);
					expect(res.body?.result).toMatchObject({
						resultType: "complete",
						ttlMs: 0,
						cacheScope: "private",
						_meta: { "io.modelcontextprotocol/serverInfo": { name: SERVER_NAME, version: "1.2.3" } },
					});
					const tools = (res.body?.result as { tools: McpToolDefinition[] }).tools;
					expect(tools.map((t) => t.name)).toEqual(["logwell_get_overview", "logwell_find_tasks", "logwell_get_task"]);
					return;
				}
				if (method === "tools/call") {
					expect(res.status).toBe(200);
					expect(res.body?.result).toMatchObject({
						resultType: "complete",
						_meta: { "io.modelcontextprotocol/serverInfo": { name: SERVER_NAME, version: "1.2.3" } },
					});
					const result = res.body?.result as { structuredContent: unknown; content: { type: string; text: string }[] };
					expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
					return;
				}
				// Every other request with an id under 2026-07-28 (initialize, ping, unknown/method) -> 404 -32601.
				expect(res.status).toBe(404);
				expect(res.body).toMatchObject({
					jsonrpc: "2.0",
					id: 1,
					error: { code: -32601 },
				});
				return;
			}

			// 2025-11-25 AND missing-header (including non-initialize VS Code compatibility!) follow 2025-11-25 rules.
			if (method === "initialize") {
				expect(res.status).toBe(200);
				expect(res.body).toEqual({
					jsonrpc: "2.0",
					id: 1,
					result: {
						protocolVersion: PROTOCOL_2025,
						capabilities: { tools: {} },
						serverInfo: { name: SERVER_NAME, version: "1.2.3" },
						instructions: SERVER_INSTRUCTIONS,
					},
				});
				return;
			}
			if (method === "ping") {
				expect(res.status).toBe(200);
				expect(res.body).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
				return;
			}
			if (method === "tools/list") {
				expect(res.status).toBe(200);
				const result = res.body?.result as Record<string, unknown>;
				expect((result.tools as McpToolDefinition[]).map((t) => t.name)).toEqual([
					"logwell_get_overview",
					"logwell_find_tasks",
					"logwell_get_task",
				]);
				expect(result).not.toHaveProperty("resultType");
				expect(result).not.toHaveProperty("ttlMs");
				expect(result).not.toHaveProperty("cacheScope");
				expect(result).not.toHaveProperty("_meta");
				return;
			}
			if (method === "tools/call") {
				expect(res.status).toBe(200);
				const result = res.body?.result as Record<string, unknown>;
				expect(result).not.toHaveProperty("resultType");
				expect(result).not.toHaveProperty("_meta");
				expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
				return;
			}
			if (method === "notifications/initialized") {
				expect(res.status).toBe(202);
				expect(res.body).toBeNull();
				return;
			}
			// server/discover and unknown/method are unknown under 2025-11-25.
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({
				jsonrpc: "2.0",
				id: 1,
				error: { code: -32601 },
			});
		});
	});

	describe("2026-07-28 _meta, mirrored headers and JSON-RPC validation", () => {
		it.each<{
			name: string;
			headers: Record<string, string>;
			body: unknown;
			status: number;
			code: number;
		}>([
			{
				name: "missing _meta with 2026 header -> 400 -32602",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "tools/list" },
				body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
				status: 400,
				code: -32602,
			},
			{
				name: "missing _meta protocolVersion -> 400 -32602",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "tools/list" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: { _meta: { "io.modelcontextprotocol/clientCapabilities": {} } },
				},
				status: 400,
				code: -32602,
			},
			{
				name: "missing _meta clientCapabilities -> 400 -32602",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "tools/list" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: { _meta: { "io.modelcontextprotocol/protocolVersion": PROTOCOL_2026 } },
				},
				status: 400,
				code: -32602,
			},
			{
				name: "non-object _meta clientCapabilities -> 400 -32602",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "tools/list" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": "bad",
						},
					},
				},
				status: 400,
				code: -32602,
			},
			{
				name: "missing MCP-Protocol-Version header when _meta is 2026 -> 400 -32020",
				headers: { "Mcp-Method": "tools/list" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				status: 400,
				code: -32020,
			},
			{
				name: "header 2026 disagrees with _meta 2025 -> 400 -32020",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "tools/list" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2025,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				status: 400,
				code: -32020,
			},
			{
				name: "header 2025 disagrees with _meta 2026 -> 400 -32020",
				headers: { "MCP-Protocol-Version": PROTOCOL_2025, "Mcp-Method": "tools/list" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				status: 400,
				code: -32020,
			},
			{
				name: "missing Mcp-Method header -> 400 -32020",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026 },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				status: 400,
				code: -32020,
			},
			{
				name: "mismatched Mcp-Method header -> 400 -32020",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "server/discover" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
					params: {
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				status: 400,
				code: -32020,
			},
			{
				name: "missing Mcp-Name header on tools/call -> 400 -32020",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "tools/call" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: {
						name: "logwell_get_overview",
						arguments: {},
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				status: 400,
				code: -32020,
			},
			{
				name: "mismatched Mcp-Name header on tools/call -> 400 -32020",
				headers: { "MCP-Protocol-Version": PROTOCOL_2026, "Mcp-Method": "tools/call", "Mcp-Name": "logwell_find_tasks" },
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: {
						name: "logwell_get_overview",
						arguments: {},
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				status: 400,
				code: -32020,
			},
			{
				name: "JSON-RPC batch array rejected -> 400 -32600",
				headers: { "MCP-Protocol-Version": PROTOCOL_2025 },
				body: [{ jsonrpc: "2.0", id: 1, method: "ping" }],
				status: 400,
				code: -32600,
			},
			{
				name: "non-2.0 jsonrpc rejected -> 400 -32600",
				headers: { "MCP-Protocol-Version": PROTOCOL_2025 },
				body: { jsonrpc: "1.0", id: 1, method: "ping" },
				status: 400,
				code: -32600,
			},
			{
				name: "id null rejected -> 400 -32600 without id",
				headers: { "MCP-Protocol-Version": PROTOCOL_2025 },
				body: { jsonrpc: "2.0", id: null, method: "ping" },
				status: 400,
				code: -32600,
			},
			{
				name: "fractional id rejected -> 400 -32600 without id",
				headers: { "MCP-Protocol-Version": PROTOCOL_2025 },
				body: { jsonrpc: "2.0", id: 1.5, method: "ping" },
				status: 400,
				code: -32600,
			},
			{
				name: "invalid id type rejected -> 400 -32600 without id",
				headers: { "MCP-Protocol-Version": PROTOCOL_2025 },
				body: { jsonrpc: "2.0", id: { bad: true }, method: "ping" },
				status: 400,
				code: -32600,
			},
		])("$name", async ({ headers, body, status, code }) => {
			const h = await integrationsHarness();
			const res = h.mcp({ headers, body, key: h.key() });
			expect(res.status).toBe(status);
			expect(res.body).toMatchObject({ jsonrpc: "2.0", error: { code } });
			if (code === -32600) {
				expect(res.body).not.toHaveProperty("id");
			}
		});

		it.each<VersionMode>(["2026-07-28", "2025-11-25"])(
			"treats tools/call without an id as a notification (202, no body, nothing runs) under %s",
			async (version) => {
				const h = await integrationsHarness();
				const ws = await seedReadWorkspace(h);
				const dbId = h.app.store.storableDbId();
				const req = buildRequest(version, "tools/call", "logwell_get_overview");
				delete req.body.id;

				const consumeSpy = vi.spyOn(h.rateLimiter, "consume");
				const res = h.mcp({ headers: req.headers, body: req.body, key: ws.allKey });
				expect(res.status).toBe(202);
				expect(res.body).toBeNull();
				expect(consumeSpy).not.toHaveBeenCalled();
				expect(h.activityLog.list(dbId)).toEqual([]);
			},
		);

		it("returns 404 -32601 for notifications/initialized when sent with an id under 2026-07-28", async () => {
			const h = await integrationsHarness();
			const req = buildRequest("2026-07-28", "notifications/initialized");
			req.body.id = 7;
			const res = h.mcp({ headers: req.headers, body: req.body, key: h.key() });
			expect(res.status).toBe(404);
			expect(res.body).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32601 } });
		});

		it("matches header names case-insensitively and ignores Mcp-Session-Id without issuing one", async () => {
			const h = await integrationsHarness();
			const res = h.mcp({
				headers: {
					"mcp-protocol-version": PROTOCOL_2026,
					"mcp-method": "tools/call",
					"mcp-name": "logwell_get_overview",
					"Mcp-Session-Id": "client-session-ignored",
				},
				body: {
					jsonrpc: "2.0",
					id: "req-1",
					method: "tools/call",
					params: {
						name: "logwell_get_overview",
						_meta: {
							"io.modelcontextprotocol/protocolVersion": PROTOCOL_2026,
							"io.modelcontextprotocol/clientCapabilities": {},
						},
					},
				},
				key: h.key(),
			});
			expect(res.status).toBe(200);
			expect(res.body?.id).toBe("req-1");
			expect(Object.keys(res.headers).map((k) => k.toLowerCase())).not.toContain("mcp-session-id");
		});

		it("supports clients that omit MCP-Protocol-Version after initialize (2025-11-25 handshake)", async () => {
			const h = await integrationsHarness();
			const ws = await seedReadWorkspace(h);

			const init = h.mcp({
				headers: {},
				body: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
				key: ws.allKey,
			});
			expect(init.status).toBe(200);
			expect((init.body?.result as { protocolVersion: string }).protocolVersion).toBe(PROTOCOL_2025);

			const notif = h.mcp({
				headers: {},
				body: { jsonrpc: "2.0", method: "notifications/initialized" },
				key: ws.allKey,
			});
			expect(notif.status).toBe(202);
			expect(notif.body).toBeNull();

			const listed = h.mcp({
				headers: {},
				body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
				key: ws.allKey,
			});
			expect(listed.status).toBe(200);
			expect(((listed.body?.result as { tools: McpToolDefinition[] }).tools).map((t) => t.name)).toEqual([
				"logwell_get_overview",
				"logwell_find_tasks",
				"logwell_get_task",
			]);

			const called = h.mcp({
				headers: {},
				body: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "logwell_get_overview" } },
				key: ws.allKey,
			});
			expect(called.status).toBe(200);
			expect((called.body?.result as { structuredContent: { today: string } }).structuredContent.today).toBe("2026-12-24");
		});
	});

	describe("tool listing, unknown tool, forbidden_scope, rate limits and activity", () => {
		it("lists only the three read tools in fixed order regardless of key access and never logs tools/list", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const keys = [
				h.key({ access: "read", trash: false }),
				h.key({ access: "write", trash: false }),
				h.key({ access: "write", trash: true }),
			];

			for (const key of keys) {
				const req = buildRequest("2026-07-28", "tools/list");
				const res = h.mcp({ headers: req.headers, body: req.body, key });
				expect(res.status).toBe(200);
				expect(new TextEncoder().encode(JSON.stringify(res.body)).length).toBeLessThan(16 * 1024);
				const tools = (res.body?.result as { tools: McpToolDefinition[] }).tools;
				expect(tools.map((t) => t.name)).toEqual(["logwell_get_overview", "logwell_find_tasks", "logwell_get_task"]);
				for (const tool of tools) {
					expect(tool.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
					expect(tool.description.length).toBeGreaterThan(20);
					expect(tool.inputSchema.type).toBe("object");
					expect(tool.outputSchema.type).toBe("object");
					const props = tool.inputSchema.properties as Record<string, Record<string, unknown>>;
					for (const [field, schema] of Object.entries(props)) {
						expect(typeof schema.description, `${tool.name}.${field} must have a description`).toBe("string");
						expect((schema.description as string).trim().length, `${tool.name}.${field} description empty`).toBeGreaterThan(5);
					}
				}
			}

			// Calling tools/list 200 times stays cheap, never writes Recent activity and never hits rate limits.
			const chatKey = h.key({ name: "VS Code Chat" });
			for (let i = 0; i < 200; i++) {
				const req = buildRequest("2026-07-28", "tools/list");
				const res = h.mcp({ headers: req.headers, body: req.body, key: chatKey });
				expect(res.status).toBe(200);
			}
			expect(h.activityLog.list(dbId)).toEqual([]);
		});

		it("returns protocol error -32602 for an unknown tool name without logging to activity", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const req = buildRequest("2026-07-28", "tools/call", "logwell_not_a_real_tool");
			const res = h.mcp({ headers: req.headers, body: req.body, key: h.key() });

			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({
				jsonrpc: "2.0",
				id: 1,
				error: { code: -32602 },
			});
			expect(h.activityLog.list(dbId)).toEqual([]);
		});

		it.each([
			"logwell_create_task",
			"logwell_update_task",
			"logwell_set_task_done",
			"logwell_move_repeat_date",
			"logwell_trash_task",
			"logwell_create_tag",
		])("returns tool error forbidden_scope for real write tool %s with a read-only key", async (toolName) => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const key = h.key({ name: "Read only", access: "read", trash: false });
			const req = buildRequest("2026-07-28", "tools/call", toolName, { title: "Blocked" });
			const res = h.mcp({ headers: req.headers, body: req.body, key });

			expect(res.status).toBe(200);
			const result = res.body?.result as Record<string, unknown>;
			expect(result.isError).toBe(true);
			expect(result).not.toHaveProperty("structuredContent");
			const parsed = JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>;
			expect(validateSchema(parsed, TOOL_ERROR_SCHEMA)).toEqual([]);
			expect(parsed.code).toBe("forbidden_scope");
			expect(parsed.retryable).toBe(false);

			const activity = h.activityLog.list(dbId);
			expect(activity).toHaveLength(1);
			expect(activity[0]).toMatchObject({
				keyId: key.id,
				keyName: key.name,
				tool: toolName,
				outcome: "forbidden_scope",
				taskId: null,
			});
		});

		it("counts refused calls toward rate limits and returns retryable rate_limited once exhausted", async () => {
			const h = await integrationsHarness();
			const dbId = h.app.store.storableDbId();
			const readKey = h.key({ id: "k-rate-read", name: "Reader" });

			// 120 refused read calls (not_found) consume the entire read bucket.
			for (let i = 0; i < RATE_LIMITS.read; i++) {
				const req = buildRequest("2025-11-25", "tools/call", "logwell_get_task", { task_id: "missing-id" });
				const res = h.mcp({ headers: req.headers, body: req.body, key: readKey });
				const parsed = JSON.parse(((res.body?.result as { content: { text: string }[] }).content[0]!).text) as { code: string };
				expect(parsed.code).toBe("not_found");
			}

			// 121st call is rate limited.
			const blockedReq = buildRequest("2025-11-25", "tools/call", "logwell_get_overview");
			const blockedRes = h.mcp({ headers: blockedReq.headers, body: blockedReq.body, key: readKey });
			const blockedResult = blockedRes.body?.result as Record<string, unknown>;
			expect(blockedResult.isError).toBe(true);
			expect(blockedResult).not.toHaveProperty("structuredContent");
			const blockedError = JSON.parse((blockedResult.content as { text: string }[])[0]!.text) as Record<string, unknown>;
			expect(validateSchema(blockedError, TOOL_ERROR_SCHEMA)).toEqual([]);
			expect(blockedError.code).toBe("rate_limited");
			expect(blockedError.retryable).toBe(true);

			expect(h.activityLog.list(dbId)[0]).toMatchObject({
				tool: "logwell_get_overview",
				outcome: "rate_limited",
				taskId: null,
			});

			// After 60 seconds, reads work again.
			h.clock.advance(RATE_WINDOW_MS);
			const okRes = h.mcp({ headers: blockedReq.headers, body: blockedReq.body, key: readKey });
			expect((okRes.body?.result as Record<string, unknown>).isError).toBeUndefined();

			// Refused Trash calls count against the 5/min Trash limit.
			const writeNoTrash = h.key({ id: "k-no-trash", access: "write", trash: false });
			for (let i = 0; i < RATE_LIMITS.trash; i++) {
				const req = buildRequest("2026-07-28", "tools/call", "logwell_trash_task", { task_id: "t-1" });
				const res = h.mcp({ headers: req.headers, body: req.body, key: writeNoTrash });
				const err = JSON.parse(((res.body?.result as { content: { text: string }[] }).content[0]!).text) as { code: string };
				expect(err.code).toBe("forbidden_scope");
			}
			const sixthTrash = h.mcp({
				headers: buildRequest("2026-07-28", "tools/call", "logwell_trash_task", { task_id: "t-1" }).headers,
				body: buildRequest("2026-07-28", "tools/call", "logwell_trash_task", { task_id: "t-1" }).body,
				key: writeNoTrash,
			});
			const sixthErr = JSON.parse(((sixthTrash.body?.result as { content: { text: string }[] }).content[0]!).text) as { code: string };
			expect(sixthErr.code).toBe("rate_limited");
		});

		it("records taskId in Recent activity for logwell_get_task and never leaks raw secrets", async () => {
			const h = await integrationsHarness();
			const ws = await seedReadWorkspace(h);
			const dbId = h.app.store.storableDbId();
			const { key, secret } = await h.keyStore.create(dbId, { name: "Claude Desktop", app: "claude-desktop" });

			const req = buildRequest("2026-07-28", "tools/call", "logwell_get_task", { task_id: ws.ids.callBank });
			const res = h.mcp({ headers: req.headers, body: req.body, key });
			expect(res.status).toBe(200);

			const entries = h.activityLog.list(dbId);
			expect(entries).toHaveLength(1);
			expect(entries[0]).toMatchObject({
				keyId: key.id,
				keyName: "Claude Desktop",
				tool: "logwell_get_task",
				outcome: "ok",
				taskId: ws.ids.callBank,
			});

			const allSerialized = JSON.stringify({
				response: res.body,
				keys: h.keysPort.load(dbId!),
				activity: h.activityPort.load(dbId!),
			});
			expect(allSerialized).not.toContain(secret);
		});

		it("still returns the tool answer when saving Recent activity fails, and returns neutral -32603 on an unexpected tool error", async () => {
			const h = await integrationsHarness();
			const ws = await seedReadWorkspace(h);
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const brokenPort: AiActivityPort = {
				load: () => null,
				save: () => {
					throw new Error("storage full");
				},
			};
			const brokenLog = new ActivityLog(brokenPort, h.clock);

			const req = buildRequest("2026-07-28", "tools/call", "logwell_get_overview");
			const res1 = h.mcp({ headers: req.headers, body: req.body, key: ws.allKey, activityLog: brokenLog });
			const res2 = h.mcp({ headers: req.headers, body: req.body, key: ws.allKey, activityLog: brokenLog });
			expect(res1.status).toBe(200);
			expect((res1.body?.result as { structuredContent: { today: string } }).structuredContent.today).toBe("2026-12-24");
			expect(res2.status).toBe(200);
			expect(warn).toHaveBeenCalledTimes(1);

			// Unexpected throw inside a tool returns JSON-RPC -32603 with a neutral message.
			vi.spyOn(h.app, "queryContext").mockImplementationOnce(() => {
				throw new Error("secret internal database detail");
			});
			const boom = h.mcp({ headers: req.headers, body: req.body, key: ws.allKey });
			expect(boom.status).toBe(200);
			expect(boom.body).toMatchObject({
				jsonrpc: "2.0",
				id: 1,
				error: { code: -32603 },
			});
			const serialized = JSON.stringify(boom.body);
			expect(serialized).not.toContain("secret internal database detail");
			expect(serialized).not.toContain("queryContext");
		});
	});

	describe("every tool answer (normal, truncated and error) matches its outputSchema and text", () => {
		const schemaByName = new Map(READ_TOOL_DEFINITIONS.map((def) => [def.name, def.outputSchema]));

		function assertSuccessMatchesSchema(toolName: string, resBody: Record<string, unknown> | null) {
			const result = resBody?.result as Record<string, unknown>;
			expect(result).toBeDefined();
			expect(result.isError).toBeUndefined();
			expect(result.structuredContent).toBeDefined();
			expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
			const schema = schemaByName.get(toolName);
			expect(schema).toBeDefined();
			expect(validateSchema(result.structuredContent, schema!)).toEqual([]);
			return result.structuredContent as Record<string, unknown>;
		}

		function assertErrorMatchesSchema(resBody: Record<string, unknown> | null, expectedCode: string) {
			const result = resBody?.result as Record<string, unknown>;
			expect(result).toBeDefined();
			expect(result.isError).toBe(true);
			expect(result).not.toHaveProperty("structuredContent");
			const content = result.content as { type: string; text: string }[];
			expect(content).toHaveLength(1);
			expect(content[0]!.type).toBe("text");
			const parsed = JSON.parse(content[0]!.text) as Record<string, unknown>;
			expect(validateSchema(parsed, TOOL_ERROR_SCHEMA)).toEqual([]);
			expect(parsed.code).toBe(expectedCode);
			return parsed;
		}

		it.each<VersionMode>(["2026-07-28", "2025-11-25"])(
			"validates normal and error answers for all three read tools under %s",
			async (version) => {
				const h = await integrationsHarness();
				const ws = await seedReadWorkspace(h);

				// Create tasks covering datetime schedule, weekly weekStart, monthly nth/lastDay, end date/count, a moved date.
				const weeklyMoved = (
					await h.app.tasks.create({
						title: "Weekly standup",
						categoryId: ws.workId,
						scheduled: { kind: "datetime", local: "2026-12-28T09:30", tz: "UTC" },
						repeat: {
							rule: {
								freq: "weekly",
								interval: 2,
								weekdays: ["MO", "WE"],
								monthly: null,
								afterCompletion: false,
								time: "09:30",
								tz: "UTC",
								weekStart: "MO",
							},
							end: { kind: "count", count: 10 },
						},
					})
				).task;
				await h.app.tasks.update(weeklyMoved.id, {
					scheduled: { kind: "datetime", local: "2026-12-29T10:00", tz: "UTC" },
					occurrence: { date: "2026-12-28", scope: "only" },
				});

				const monthlyNth = (
					await h.app.tasks.create({
						title: "Board meeting",
						categoryId: ws.workId,
						scheduled: { kind: "date", date: "2026-12-24" },
						repeat: {
							rule: {
								freq: "monthly",
								interval: 1,
								weekdays: null,
								monthly: { kind: "nth", n: 2, weekday: "TU" },
								afterCompletion: false,
								time: null,
								tz: null,
							},
							end: { kind: "date", date: "2027-12-31" },
						},
					})
				).task;

				const monthlyLast = (
					await h.app.tasks.create({
						title: "Close books",
						categoryId: ws.workId,
						scheduled: { kind: "date", date: "2026-12-31" },
						repeat: {
							rule: {
								freq: "monthly",
								interval: 1,
								weekdays: null,
								monthly: { kind: "lastDay" },
								afterCompletion: false,
								time: null,
								tz: null,
							},
							end: { kind: "never" },
						},
					})
				).task;

				const normalCalls: { tool: string; args: Record<string, unknown> }[] = [
					{ tool: "logwell_get_overview", args: {} },
					{ tool: "logwell_get_overview", args: { list: "Home" } },
					{ tool: "logwell_find_tasks", args: {} },
					{ tool: "logwell_find_tasks", args: { detail: "detailed", status: "all" } },
					{ tool: "logwell_find_tasks", args: { view: "completed" } },
					{ tool: "logwell_get_task", args: { task_id: ws.ids.callBank } },
					{ tool: "logwell_get_task", args: { task_id: ws.ids.repeatingDaily } },
					{ tool: "logwell_get_task", args: { task_id: ws.ids.repeatingMonthly } },
					{ tool: "logwell_get_task", args: { task_id: weeklyMoved.id } },
					{ tool: "logwell_get_task", args: { task_id: monthlyNth.id } },
					{ tool: "logwell_get_task", args: { task_id: monthlyLast.id } },
					{ tool: "logwell_get_task", args: { task_id: ws.ids.parentTask } },
				];

				for (const call of normalCalls) {
					const req = buildRequest(version, "tools/call", call.tool, call.args);
					const res = h.mcp({ headers: req.headers, body: req.body, key: ws.allKey });
					expect(res.status).toBe(200);
					const data = assertSuccessMatchesSchema(call.tool, res.body);
					expect(data.truncated).toBe(false);
				}

				const errorCalls: { tool: string; args: Record<string, unknown>; code: string }[] = [
					{ tool: "logwell_get_overview", args: { list: "NoSuchList" }, code: "not_found" },
					{ tool: "logwell_get_overview", args: { extra: true }, code: "invalid_input" },
					{ tool: "logwell_find_tasks", args: { date: "range" }, code: "invalid_input" },
					{ tool: "logwell_find_tasks", args: { list: "NoSuchList" }, code: "not_found" },
					{ tool: "logwell_get_task", args: { task_id: "does-not-exist" }, code: "not_found" },
					{ tool: "logwell_get_task", args: {}, code: "invalid_input" },
				];

				for (const call of errorCalls) {
					const req = buildRequest(version, "tools/call", call.tool, call.args);
					const res = h.mcp({ headers: req.headers, body: req.body, key: ws.allKey });
					expect(res.status).toBe(200);
					assertErrorMatchesSchema(res.body, call.code);
				}
			},
		);

		it("validates truncated answers for overview (lists, sections, tags, children), find_tasks and get_task against outputSchema", async () => {
			// 1. Truncated overview: many lists (> 20 KB) and many tags (> 32 KB).
			const hOverview = await integrationsHarness();
			for (let i = 0; i < 160; i++) {
				await hOverview.app.categories.create(`Project list number ${String(i).padStart(3, "0")} ${"x".repeat(90)}`);
			}
			for (let i = 0; i < 200; i++) {
				await hOverview.app.tags.create(`Tag_${String(i).padStart(3, "0")}_${"y".repeat(45)}`);
			}
			const overviewReq = buildRequest("2026-07-28", "tools/call", "logwell_get_overview", {});
			const overviewRes = hOverview.mcp({ headers: overviewReq.headers, body: overviewReq.body, key: hOverview.key() });
			const overviewData = assertSuccessMatchesSchema("logwell_get_overview", overviewRes.body);
			expect(overviewData.truncated).toBe(true);
			expect(overviewData.listsTruncated).toBe(true);
			expect(overviewData.tagsTruncated).toBe(true);

			// 2. Truncated overview: single list with huge sections (sectionsTruncated) + parent tag with many children (childrenTruncated).
			const hSingle = await integrationsHarness();
			const bigList = await hSingle.app.categories.create("Giant list");
			for (let i = 0; i < 180; i++) {
				await hSingle.app.sections.create(bigList.id, `Section ${String(i).padStart(3, "0")} ${"s".repeat(120)}`);
			}
			await hSingle.app.tags.create("Root");
			for (let i = 0; i < 160; i++) {
				await hSingle.app.tags.create(`Root/Child_${String(i).padStart(3, "0")}_${"c".repeat(40)}`);
			}
			const singleReq = buildRequest("2026-07-28", "tools/call", "logwell_get_overview", { list: bigList.id });
			const singleRes = hSingle.mcp({ headers: singleReq.headers, body: singleReq.body, key: hSingle.key() });
			const singleData = assertSuccessMatchesSchema("logwell_get_overview", singleRes.body);
			expect(singleData.truncated).toBe(true);

			// 3. Truncated find_tasks (> 32 KB).
			const hFind = await integrationsHarness();
			for (let i = 0; i < 90; i++) {
				await hFind.app.tasks.create({ title: `Task ${String(i).padStart(2, "0")} ${"z".repeat(420)}` });
			}
			const findReq = buildRequest("2026-07-28", "tools/call", "logwell_find_tasks", { limit: 100, detail: "detailed" });
			const findRes = hFind.mcp({ headers: findReq.headers, body: findReq.body, key: hFind.key() });
			const findData = assertSuccessMatchesSchema("logwell_find_tasks", findRes.body);
			expect(findData.truncated).toBe(true);
			expect(findData.hasMore).toBe(true);
			expect(typeof findData.nextCursor).toBe("string");

			// 4. Truncated get_task (> 100 subtasks and > 32 KB subtasks).
			const hTask = await integrationsHarness();
			const parent = (await hTask.app.tasks.create({ title: "Big parent" })).task;
			for (let i = 0; i < 105; i++) {
				await hTask.app.tasks.create({ title: `Subtask ${String(i).padStart(3, "0")} ${"m".repeat(320)}`, parentId: parent.id });
			}
			const taskReq = buildRequest("2026-07-28", "tools/call", "logwell_get_task", { task_id: parent.id });
			const taskRes = hTask.mcp({ headers: taskReq.headers, body: taskReq.body, key: hTask.key() });
			const taskData = assertSuccessMatchesSchema("logwell_get_task", taskRes.body);
			expect(taskData.truncated).toBe(true);
			expect(typeof taskData.truncationHint).toBe("string");
		});
	});
});
