import type { RequestUrlParam } from "obsidian";
import type { RemoteErrorKind } from "../app/ports";
import { wholeNumber } from "../domain/text";

// One request to a server over Obsidian's `requestUrl`, for every service Logwell talks to. It never retries, and a
// failure never holds a header, a password or token, or the text of an answer.

/**
 * A request with no answer after this long fails as a network error. `requestUrl` cannot be aborted: its late answer
 * is ignored. A write that timed out may have been applied (`maybePartial`), so the usual recovery applies.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/** The part of `requestUrl` the clients use; tests pass a fake. */
export type HttpRequest = (param: RequestUrlParam) => Promise<{ status: number; headers: Record<string, string>; text: string }>;

export interface HttpAnswer {
	ok: true;
	status: number;
	headers: Record<string, string>;
	text: string;
}

export interface HttpFailure {
	ok: false;
	kind: RemoteErrorKind;
	/** What went wrong, without the name of the service. */
	message: string;
	status: number | null;
	retryAfterSec: number | null;
	/** A write that may have been applied although it failed. */
	maybePartial: boolean;
}

/** Marks the timeout inside `exchange`; never leaves this module. */
class RequestTimeout extends Error {}

/** The request, or a `RequestTimeout` after `timeoutMs`; the timer is cleared either way. */
async function timed<T>(request: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: number | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = window.setTimeout(() => reject(new RequestTimeout()), timeoutMs);
	});
	try {
		return await Promise.race([request, timeout]);
	} finally {
		window.clearTimeout(timer);
	}
}

/** The value of a header, whatever its case, or null. */
export function headerOf(headers: Record<string, string>, name: string): string | null {
	const wanted = name.toLowerCase();
	return Object.entries(headers).find(([key]) => key.toLowerCase() === wanted)?.[1] ?? null;
}

/**
 * Sends one request. An answer with status 2xx is `ok`; anything else, and no answer at all, is a failure.
 * `credential` names what a 401 or 403 refuses. `busy` lists the statuses that ask to wait, with `Retry-After` when given.
 */
export async function exchange(
	request: HttpRequest,
	param: Omit<RequestUrlParam, "throw">,
	{ timeoutMs, write, credential, busy }: { timeoutMs: number; write: boolean; credential: string; busy: readonly number[] },
): Promise<HttpAnswer | HttpFailure> {
	const fail = (kind: RemoteErrorKind, message: string, options: Partial<HttpFailure> = {}): HttpFailure => ({ ok: false, kind, message, status: null, retryAfterSec: null, maybePartial: false, ...options });
	let res: Awaited<ReturnType<HttpRequest>>;
	try {
		res = await timed(request({ ...param, throw: false }), timeoutMs);
	} catch (err) {
		// The cause is dropped on purpose: it can carry the request, which holds the password or token.
		const message = err instanceof RequestTimeout ? `no answer within ${Math.round(timeoutMs / 1000)} s (network error).` : "no answer (network error).";
		return fail("network", message, { maybePartial: write });
	}

	const { status, headers } = res;
	if (status >= 200 && status < 300) {
		try {
			return { ok: true, status, headers, text: res.text };
		} catch {
			return fail("bad-response", "unreadable answer.", { status, maybePartial: write });
		}
	}
	const refused = (kind: RemoteErrorKind, message: string, options: Partial<HttpFailure> = {}): HttpFailure => fail(kind, `${message} (HTTP ${status})`, { status, ...options });
	const maybePartial = write && status >= 500;
	if (busy.includes(status)) return refused("rate-limited", "too many requests", { retryAfterSec: wholeNumber(headerOf(headers, "Retry-After") ?? ""), maybePartial });
	if (status === 401 || status === 403) return refused("unauthorized", `${credential} was refused`);
	if (status === 404) return refused("not-found", "not found");
	if (status >= 500) return refused("server", "server error", { maybePartial });
	// A 4xx is a definite rejection: nothing was applied. Anything else unexpected (3xx) is not known to be.
	return refused("bad-response", "unexpected answer", { maybePartial: write && !(status >= 400 && status < 500) });
}
