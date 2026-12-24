// Stdio-to-HTTP bridge for the Logwell Claude Desktop extension.
// Built-in Node only; never logs or echoes the access key and connects only to 127.0.0.1.

const DEFAULT_PORT = 27125;
const MIN_PORT = 1024;
const MAX_PORT = 65535;
const DEFAULT_TIMEOUT_MS = 15_000;
const MIN_TIMEOUT_MS = 50;
const MAX_TIMEOUT_MS = 300_000;
const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";

function isPlainObject(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readConfig() {
	const rawKey = typeof process.env.LOGWELL_API_KEY === "string" ? process.env.LOGWELL_API_KEY.trim() : "";
	const rawPort = typeof process.env.LOGWELL_PORT === "string" ? process.env.LOGWELL_PORT.trim() : "";
	const rawTimeout =
		typeof process.env.LOGWELL_REQUEST_TIMEOUT_MS === "string" ? process.env.LOGWELL_REQUEST_TIMEOUT_MS.trim() : "";

	let timeoutMs = DEFAULT_TIMEOUT_MS;
	if (/^\d+$/u.test(rawTimeout)) {
		const parsedTimeout = Number(rawTimeout);
		if (parsedTimeout >= MIN_TIMEOUT_MS && parsedTimeout <= MAX_TIMEOUT_MS) timeoutMs = parsedTimeout;
	}

	if (rawKey === "" || rawKey === "${user_config.api_key}") {
		return {
			ok: false,
			error: "Missing Logwell access key. Open the Logwell extension settings in Claude Desktop and paste your access key.",
			timeoutMs,
		};
	}

	// Only visible ASCII non-whitespace characters are valid in an HTTP Bearer token; reject anything else before fetch.
	if (!/^[\x21-\x7E]+$/u.test(rawKey)) {
		return {
			ok: false,
			error: "The Logwell access key is not valid. Copy the key again from Logwell's AI apps settings.",
			timeoutMs,
		};
	}

	let port = DEFAULT_PORT;
	if (rawPort !== "" && rawPort !== "${user_config.port}") {
		if (!/^\d+$/u.test(rawPort)) {
			return {
				ok: false,
				error: `The Logwell port must be a whole number from ${MIN_PORT} to ${MAX_PORT}.`,
				timeoutMs,
			};
		}
		const parsedPort = Number(rawPort);
		if (!Number.isInteger(parsedPort) || parsedPort < MIN_PORT || parsedPort > MAX_PORT) {
			return {
				ok: false,
				error: `The Logwell port must be a whole number from ${MIN_PORT} to ${MAX_PORT}.`,
				timeoutMs,
			};
		}
		port = parsedPort;
	}

	return {
		ok: true,
		apiKey: rawKey,
		endpoint: `http://127.0.0.1:${port}/mcp`,
		timeoutMs,
	};
}

function writeJsonLine(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

function writeErrorResponse(id, code, message, data) {
	const error = data === undefined ? { code, message } : { code, message, data };
	writeJsonLine({ jsonrpc: "2.0", id, error });
}

function httpFallbackMessage(status) {
	if (status === 401) return "Unauthorized. Check your Logwell access key.";
	if (status === 403) return "Logwell refused the request.";
	if (status === 413) return "The request is too large for Logwell.";
	if (status === 429) return "Logwell rate limit reached. Wait a moment and try again.";
	if (status === 503) return "No Logwell database is open.";
	return `Logwell returned an unexpected response (HTTP ${status}).`;
}

function hasErrorCode(err, target) {
	if (!isPlainObject(err)) return false;
	if (err.code === target) return true;
	if (hasErrorCode(err.cause, target)) return true;
	if (Array.isArray(err.errors) && err.errors.some((item) => hasErrorCode(item, target))) return true;
	return false;
}

function networkErrorMessage(err) {
	if (isPlainObject(err) && err.name === "AbortError") {
		return "Logwell did not answer in time. Check that Obsidian is open and responding.";
	}
	if (hasErrorCode(err, "ECONNREFUSED")) {
		return "Could not connect to Logwell. Open Obsidian and turn on AI apps in Logwell's settings.";
	}
	return "Could not reach Logwell. Open Obsidian and turn on AI apps in Logwell's settings.";
}

function extractMetaProtocolVersion(msg) {
	if (isPlainObject(msg.params) && isPlainObject(msg.params._meta)) {
		const v = msg.params._meta[META_PROTOCOL_VERSION];
		if (typeof v === "string" && v !== "") return v;
	}
	if (isPlainObject(msg._meta)) {
		const v = msg._meta[META_PROTOCOL_VERSION];
		if (typeof v === "string" && v !== "") return v;
	}
	return undefined;
}

const config = readConfig();
let negotiatedVersion = null;
let inFlight = 0;
let stdinEnded = false;
let exiting = false;

function maybeExit() {
	if (exiting || !stdinEnded || inFlight > 0) return;
	exiting = true;
	process.stdout.write("", () => {
		process.exit(0);
	});
}

function buildRequestHeaders(msg) {
	const headers = {
		Authorization: `Bearer ${config.apiKey}`,
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
	};

	const method = typeof msg.method === "string" && msg.method !== "" ? msg.method : undefined;
	const metaVersion = extractMetaProtocolVersion(msg);
	if (metaVersion !== undefined) {
		headers["MCP-Protocol-Version"] = metaVersion;
		if (method !== undefined) headers["Mcp-Method"] = method;
		if (method === "tools/call" && isPlainObject(msg.params) && typeof msg.params.name === "string" && msg.params.name !== "") {
			headers["Mcp-Name"] = msg.params.name;
		}
	} else if (method !== "initialize" && negotiatedVersion !== null) {
		headers["MCP-Protocol-Version"] = negotiatedVersion;
	}

	return headers;
}

async function handleMessage(rawLine) {
	let parsed;
	try {
		parsed = JSON.parse(rawLine);
	} catch {
		process.stderr.write("Logwell bridge: ignored malformed JSON line on stdin.\n");
		return;
	}

	if (!isPlainObject(parsed)) {
		process.stderr.write("Logwell bridge: ignored non-object JSON message on stdin.\n");
		return;
	}

	const hasId = Object.hasOwn(parsed, "id") && parsed.id !== undefined && parsed.id !== null;
	const id = parsed.id;

	if (!config.ok) {
		if (hasId) writeErrorResponse(id, -32000, config.error);
		return;
	}

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), config.timeoutMs);

	try {
		const res = await fetch(config.endpoint, {
			method: "POST",
			headers: buildRequestHeaders(parsed),
			body: rawLine,
			redirect: "manual",
			signal: controller.signal,
		});

		if (!hasId) {
			try {
				await res.body?.cancel();
			} catch {
				// Ignore cancellation errors on notifications.
			}
			return;
		}

		if (res.status >= 300 && res.status < 400) {
			try {
				await res.body?.cancel();
			} catch {
				// Ignore cancellation errors on refused redirects.
			}
			writeErrorResponse(id, -32000, "Logwell returned an unexpected redirect.");
			return;
		}

		const text = await res.text();
		if (text.trim() === "") {
			writeErrorResponse(id, -32000, httpFallbackMessage(res.status));
			return;
		}

		let body;
		try {
			body = JSON.parse(text);
		} catch {
			writeErrorResponse(id, -32000, httpFallbackMessage(res.status));
			return;
		}

		if (!isPlainObject(body)) {
			writeErrorResponse(id, -32000, httpFallbackMessage(res.status));
			return;
		}

		if (body.jsonrpc === "2.0") {
			if (isPlainObject(body.error)) {
				const code = typeof body.error.code === "number" ? body.error.code : -32000;
				const message =
					typeof body.error.message === "string" && body.error.message.trim() !== ""
						? body.error.message
						: httpFallbackMessage(res.status);
				writeErrorResponse(id, code, message, body.error.data);
				return;
			}
			if (Object.hasOwn(body, "result")) {
				if (
					parsed.method === "initialize" &&
					res.ok &&
					isPlainObject(body.result) &&
					typeof body.result.protocolVersion === "string" &&
					body.result.protocolVersion !== ""
				) {
					negotiatedVersion = body.result.protocolVersion;
				}
				const out = Object.hasOwn(body, "id") && body.id !== undefined ? body : { ...body, id };
				writeJsonLine(out);
				return;
			}
		}

		if (typeof body.error === "string" && body.error.trim() !== "") {
			writeErrorResponse(id, -32000, body.error);
			return;
		}
		if (typeof body.message === "string" && body.message.trim() !== "") {
			writeErrorResponse(id, -32000, body.message);
			return;
		}
		writeErrorResponse(id, -32000, httpFallbackMessage(res.status));
	} catch (err) {
		if (hasId) writeErrorResponse(id, -32000, networkErrorMessage(err));
	} finally {
		clearTimeout(timer);
	}
}

function dispatchLine(rawLine) {
	const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
	if (line.trim() === "") return;
	inFlight++;
	void handleMessage(line).finally(() => {
		inFlight--;
		maybeExit();
	});
}

const decoder = new TextDecoder("utf-8");
let buffer = "";

process.stdout.on("error", () => {
	process.exit(0);
});

process.stdin.on("data", (chunk) => {
	buffer += decoder.decode(chunk, { stream: true });
	let newlineIdx = buffer.indexOf("\n");
	while (newlineIdx >= 0) {
		const line = buffer.slice(0, newlineIdx);
		buffer = buffer.slice(newlineIdx + 1);
		dispatchLine(line);
		newlineIdx = buffer.indexOf("\n");
	}
});

process.stdin.on("end", () => {
	buffer += decoder.decode();
	if (buffer.length > 0) {
		dispatchLine(buffer);
		buffer = "";
	}
	stdinEnded = true;
	maybeExit();
});

process.stdin.on("error", () => {
	stdinEnded = true;
	maybeExit();
});
