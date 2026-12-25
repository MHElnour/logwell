// Stdio-to-HTTP bridge for the Logwell Claude Desktop extension.
// Built-in Node only; never logs or echoes the access key and connects only to 127.0.0.1.

const DEFAULT_PORT = 27125;
const MIN_PORT = 1024;
const MAX_PORT = 65535;
const MAX_CONCURRENT = 8;
// Overridable only by tests so timeout cases run quickly.
const TIMEOUT_MS = Number(process.env.LOGWELL_REQUEST_TIMEOUT_MS) || 15_000;
const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const VISIBLE_ASCII = /^[\x21-\x7E]+$/u;
const WRONG_KEY_MESSAGE =
	"Logwell did not accept the access key. In Logwell's AI apps settings, choose Set up on the key, then Make a new key, and paste the new key into the Logwell extension's settings in Claude Desktop.";
const UNREACHABLE_MESSAGE =
	'Could not reach Logwell. Open Obsidian and turn on "Allow AI apps on this computer" in Logwell\'s settings.';

function isPlainObject(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readConfig() {
	const rawKey = typeof process.env.LOGWELL_API_KEY === "string" ? process.env.LOGWELL_API_KEY.trim() : "";
	const rawPort = typeof process.env.LOGWELL_PORT === "string" ? process.env.LOGWELL_PORT.trim() : "";

	if (rawKey === "" || rawKey === "${user_config.api_key}") {
		return {
			ok: false,
			error: "Missing Logwell access key. Open the Logwell extension settings in Claude Desktop and paste your access key.",
		};
	}

	// Only visible ASCII non-whitespace characters are valid in an HTTP Bearer token; reject anything else before fetch.
	if (!VISIBLE_ASCII.test(rawKey)) {
		return {
			ok: false,
			error:
				"The Logwell access key is not valid. In Logwell's AI apps settings, choose Set up on the key, then Make a new key, and paste the new key into the Logwell extension's settings in Claude Desktop.",
		};
	}

	let port = DEFAULT_PORT;
	if (rawPort !== "" && rawPort !== "${user_config.port}") {
		const parsedPort = /^\d+$/u.test(rawPort) ? Number(rawPort) : Number.NaN;
		if (!Number.isInteger(parsedPort) || parsedPort < MIN_PORT || parsedPort > MAX_PORT) {
			return {
				ok: false,
				error: `The Logwell port must be a whole number from ${MIN_PORT} to ${MAX_PORT}.`,
			};
		}
		port = parsedPort;
	}

	return {
		ok: true,
		apiKey: rawKey,
		endpoint: `http://127.0.0.1:${port}/mcp`,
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
	if (status === 403) return "Logwell refused the request.";
	if (status === 413) return "The request is too large for Logwell.";
	if (status === 429) return "Logwell rate limit reached. Wait a moment and try again.";
	if (status === 503) return "No Logwell database is open.";
	return `Logwell returned an unexpected response (HTTP ${status}).`;
}

function networkErrorMessage(err) {
	if (isPlainObject(err) && err.name === "AbortError") {
		return "Logwell did not answer in time. Check that Obsidian is open and responding.";
	}
	return UNREACHABLE_MESSAGE;
}

function extractMetaProtocolVersion(msg) {
	if (isPlainObject(msg.params) && isPlainObject(msg.params._meta)) {
		const v = msg.params._meta[META_PROTOCOL_VERSION];
		if (typeof v === "string" && v !== "") return v;
	}
	return undefined;
}

const config = readConfig();
let negotiatedVersion = null;
const queue = [];
let active = 0;
let stdinEnded = false;
let exiting = false;

function maybeExit() {
	if (exiting || !stdinEnded || active > 0 || queue.length > 0) return;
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
		if (!VISIBLE_ASCII.test(metaVersion) || (method !== undefined && !VISIBLE_ASCII.test(method))) {
			return { ok: false, message: "Invalid method or tool name." };
		}
		headers["MCP-Protocol-Version"] = metaVersion;
		if (method !== undefined) headers["Mcp-Method"] = method;
		if (method === "tools/call" && isPlainObject(msg.params) && typeof msg.params.name === "string" && msg.params.name !== "") {
			if (!VISIBLE_ASCII.test(msg.params.name)) {
				return { ok: false, message: "Invalid method or tool name." };
			}
			headers["Mcp-Name"] = msg.params.name;
		}
	} else if (method !== "initialize" && negotiatedVersion !== null) {
		headers["MCP-Protocol-Version"] = negotiatedVersion;
	}

	return { ok: true, headers };
}

async function cancelBody(res) {
	try {
		await res.body?.cancel();
	} catch {
		// Ignore cancellation errors on ignored or refused bodies.
	}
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

	let timer = null;
	try {
		const built = buildRequestHeaders(parsed);
		if (!built.ok) {
			if (hasId) writeErrorResponse(id, -32602, built.message);
			return;
		}

		const controller = new AbortController();
		timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

		const res = await fetch(config.endpoint, {
			method: "POST",
			headers: built.headers,
			body: rawLine,
			redirect: "manual",
			signal: controller.signal,
		});

		if (!hasId) {
			await cancelBody(res);
			return;
		}

		if (res.status === 401) {
			await cancelBody(res);
			writeErrorResponse(id, -32001, WRONG_KEY_MESSAGE);
			return;
		}

		if (res.status >= 300 && res.status < 400) {
			await cancelBody(res);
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
					VISIBLE_ASCII.test(body.result.protocolVersion)
				) {
					negotiatedVersion = body.result.protocolVersion;
				}
				writeJsonLine({ ...body, id });
				return;
			}
		}

		if (typeof body.error === "string" && body.error.trim() !== "") {
			writeErrorResponse(id, -32000, body.error);
			return;
		}
		writeErrorResponse(id, -32000, httpFallbackMessage(res.status));
	} catch (err) {
		if (hasId) writeErrorResponse(id, -32000, networkErrorMessage(err));
	} finally {
		if (timer !== null) clearTimeout(timer);
	}
}

function drainQueue() {
	while (active < MAX_CONCURRENT && queue.length > 0) {
		const nextLine = queue.shift();
		active++;
		void handleMessage(nextLine)
			.catch(() => {
				process.stderr.write("Logwell bridge: unexpected error handling message.\n");
			})
			.finally(() => {
				active--;
				drainQueue();
				maybeExit();
			});
	}
}

function dispatchLine(rawLine) {
	const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
	if (line.trim() === "") return;
	queue.push(line);
	drainQueue();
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
