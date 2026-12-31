import { requestUrl } from "obsidian";
import {
	CalDavError,
	type CalDavApi,
	type CalDavCalendar,
	type CalDavEntry,
	type CalDavErrorKind,
	type CalDavEvent,
	type CalDavLogin,
	type CalDavState,
	EVENTS_PER_READ,
	isNotFound,
} from "../app/ports";
import { linkedAddress, pathParts, placeIn, serverAddress } from "../domain/caldav/address";
import { childOf, mkcalendarBody, multigetBody, propfindBody, readMultistatus, type DavItem } from "../domain/caldav/dav";
import type { XmlElement } from "../domain/caldav/xml";
import { utf8Base64 } from "../domain/text";
import { exchange, headerOf, REQUEST_TIMEOUT_MS, type HttpAnswer, type HttpFailure, type HttpRequest } from "./http";

// A calendar server (CalDAV) on Obsidian's `requestUrl`. It never retries, and never puts the user name, the password,
// an address or the text of an answer in an error.

type Method = "GET" | "PUT" | "DELETE" | "PROPFIND" | "REPORT" | "MKCALENDAR";

const BUSY_STATUSES: readonly number[] = [429, 503];
const WRITE_METHODS: ReadonlySet<Method> = new Set(["PUT", "DELETE", "MKCALENDAR"]);
const WRITE_PRIVILEGES: ReadonlySet<string> = new Set(["all", "write", "write-content"]);
const STOP_DISCOVERY: ReadonlySet<CalDavErrorKind> = new Set(["unauthorized", "no-password", "network", "rate-limited"]);
/** The answers that say a write was done; any other 2xx leaves it open. */
const DONE_STATUSES: readonly number[] = [200, 201, 204];
const WEB_PAGE_RE = /^\s*<(?:!doctype\s+)?html\b/iu;
const CALENDAR_TEXT_RE = /^\s*BEGIN:VCALENDAR/iu;
/** Names that lead to a folder, not into it, and names that could not be read or cannot be written. */
const UNUSABLE_NAME_RE = /^\.{0,2}$|[\uFFFD\p{Cs}]/u;
const XML_CONTENT_TYPE = "application/xml; charset=utf-8";
const ICS_CONTENT_TYPE = "text/calendar; charset=utf-8";
const WELL_KNOWN_PATH = "/.well-known/caldav";
const CREDENTIAL = "the user name or password";

function badResponse(status: number | null = null, maybePartial = false): CalDavError {
	return new CalDavError("bad-response", "Calendar: unexpected answer from the server.", { status, maybePartial });
}

function toCalDavError(failure: HttpFailure, write: boolean): CalDavError {
	const { status } = failure;
	if (status === 412) return new CalDavError("changed", "Calendar: the event changed on the server (HTTP 412).", failure);
	if (status === 410) return new CalDavError("not-found", "Calendar: not found (HTTP 410).", failure);
	if (status === 403) return new CalDavError("refused", "Calendar: permission was refused (HTTP 403).", failure);
	if (write && status !== null && status >= 400 && status < 500 && failure.kind === "bad-response") {
		return new CalDavError("refused", `Calendar: the server refused the change (HTTP ${status}).`, failure);
	}
	return new CalDavError(failure.kind, `Calendar: ${failure.message}`, failure);
}

async function orNotFound<T>(call: Promise<T>): Promise<T | null> {
	try {
		return await call;
	} catch (err) {
		if (isNotFound(err)) return null;
		throw err;
	}
}

function isGoneStatus(status: number | null): boolean {
	return status === 404 || status === 410;
}

/** The answer to a write, when it says the write was done. A sign-in page in between also answers with 200. */
function requireDone(ans: HttpAnswer): HttpAnswer {
	if (!DONE_STATUSES.includes(ans.status) || (ans.status === 200 && WEB_PAGE_RE.test(ans.text))) throw badResponse(ans.status, true);
	return ans;
}

function withSlash(url: string): string {
	return url.endsWith("/") ? url : `${url}/`;
}

function requireAddress(url: string): string {
	const usable = serverAddress(url);
	if (usable === null) throw new CalDavError("address", "Calendar: the server address cannot be used.");
	return usable.url;
}

function collectionUrl(url: string): string {
	return withSlash(requireAddress(url));
}

function childUrl(collection: string, name: string): string {
	if (UNUSABLE_NAME_RE.test(name)) throw new CalDavError("address", "Calendar: the name of an event or calendar cannot be used.");
	return `${collectionUrl(collection)}${encodeURIComponent(name)}`;
}

function hasChild(el: XmlElement | undefined, name: string): boolean {
	return childOf(el, name) !== undefined;
}

function firstHref(el: XmlElement | undefined): string | null {
	const href = childOf(el, "href")?.text.trim() ?? "";
	return href === "" ? null : href;
}

function propText(item: DavItem, name: string): string {
	return item.props.get(name)?.text.trim() ?? "";
}

function ifMatch(entry: CalDavEntry): Record<string, string> {
	const etag = entry.etag.startsWith("W/") ? entry.etag.slice(2) : entry.etag;
	// Without a version, or with "*", the server would change whatever is there.
	if (etag === "" || etag === "*") throw new CalDavError("changed", "Calendar: the version of the event is not known.");
	return { "If-Match": etag };
}

function etagHeader(headers: Record<string, string>): string | null {
	const etag = headerOf(headers, "ETag")?.trim() ?? "";
	return etag === "" ? null : etag;
}

function supportsEvents(item: DavItem): boolean {
	const set = item.props.get("supported-calendar-component-set");
	if (set === undefined) return true;
	const comps = set.children.filter((c) => c.name === "comp");
	return comps.length === 0 || comps.some((c) => c.attributes.get("name")?.toUpperCase() === "VEVENT");
}

function canWriteCalendar(item: DavItem): boolean {
	const set = item.props.get("current-user-privilege-set");
	if (set === undefined) return true;
	return set.children.some((p) => p.name === "privilege" && p.children.some((c) => WRITE_PRIVILEGES.has(c.name)));
}

export class CalDavHttp implements CalDavApi {
	private readonly timeoutMs: number;

	constructor(
		/** Read on every request, so a changed or removed password takes effect at once. */
		private readonly login: () => CalDavLogin | null,
		private readonly request: HttpRequest = requestUrl,
		options: { timeoutMs?: number } = {},
	) {
		this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
	}

	async findHome(address: string): Promise<string> {
		const startUrl = requireAddress(address);
		const wellKnown = new URL(WELL_KNOWN_PATH, startUrl).href;
		const candidates = startUrl === wellKnown ? [startUrl] : [startUrl, wellKnown];
		let firstError: CalDavError | null = null;

		for (const candidate of candidates) {
			try {
				const found = await this.discoverFrom(candidate);
				if (found !== null) return found;
			} catch (err) {
				if (!(err instanceof CalDavError)) throw err;
				// An address open to everyone (207) refused no password: the standard one may still know the user.
				const openToAll = err.kind === "unauthorized" && err.status === 207;
				if (STOP_DISCOVERY.has(err.kind) && !openToAll) throw err;
				if (openToAll || (err.kind === "server" && err.status !== 501)) firstError ??= err;
			}
		}

		if (firstError !== null) throw firstError;
		throw new CalDavError("not-found", "Calendar: no calendar server was found at that address.");
	}

	async listCalendars(home: string): Promise<CalDavCalendar[]> {
		const homeUrl = collectionUrl(home);
		const items = await this.multistatus(
			"PROPFIND",
			homeUrl,
			"1",
			propfindBody(["d:resourcetype", "d:displayname", "c:supported-calendar-component-set", "d:current-user-privilege-set"]),
		);
		const calendars: CalDavCalendar[] = [];
		for (const item of items) {
			if (!hasChild(item.props.get("resourcetype"), "calendar")) continue;
			if (!supportsEvents(item) || !canWriteCalendar(item)) continue;
			const resolved = linkedAddress(homeUrl, item.href);
			if (resolved === null) continue;
			const url = withSlash(resolved);
			const name = propText(item, "displayname") || (pathParts(url).at(-1) ?? "");
			calendars.push({ url, name });
		}
		return calendars;
	}

	async createCalendar(home: string, id: string, name: string): Promise<CalDavCalendar> {
		const url = withSlash(childUrl(home, id));
		const ans = await this.send("MKCALENDAR", url, { contentType: XML_CONTENT_TYPE, body: mkcalendarBody(name) });
		if (ans.status === 207) {
			throw new CalDavError("refused", "Calendar: the server refused to create the calendar (HTTP 207).", { status: 207 });
		}
		requireDone(ans);
		return { url, name };
	}

	async calendarState(calendar: string): Promise<CalDavState> {
		const calUrl = collectionUrl(calendar);
		// `getctag` has to be in it: without it a server can still call a calendar in its trash a calendar.
		const items = await orNotFound(this.multistatus("PROPFIND", calUrl, "0", propfindBody(["d:resourcetype", "s:getctag", "d:sync-token"])));
		if (items === null) return { exists: false };

		const [self, ...others] = items.filter((item) => placeIn(calUrl, item.href) === "");
		if (self === undefined || others.length > 0) throw badResponse();
		if (isGoneStatus(self.status)) return { exists: false };

		const rt = self.props.get("resourcetype");
		if (rt === undefined) throw badResponse();
		if (!hasChild(rt, "calendar")) return { exists: false };

		const version = propText(self, "getctag") || propText(self, "sync-token") || null;
		return { exists: true, version };
	}

	async listEvents(calendar: string): Promise<CalDavEntry[]> {
		const calUrl = collectionUrl(calendar);
		const items = await this.multistatus("PROPFIND", calUrl, "1", propfindBody(["d:resourcetype", "d:getetag"]));

		let sawSelf = false;
		const entries: CalDavEntry[] = [];
		for (const item of items) {
			const name = placeIn(calUrl, item.href);
			if (name === "") {
				if (!hasChild(item.props.get("resourcetype"), "calendar")) throw badResponse();
				sawSelf = true;
				continue;
			}
			if (hasChild(item.props.get("resourcetype"), "collection")) continue;

			// An item that failed has no properties, so it ends here too.
			const etag = propText(item, "getetag");
			if (name === null || etag === "") throw badResponse();
			entries.push({ name, etag });
		}

		if (!sawSelf) throw badResponse();
		return entries;
	}

	async readEvents(calendar: string, names: readonly string[]): Promise<Map<string, CalDavEvent | null>> {
		const calUrl = collectionUrl(calendar);
		const result = new Map<string, CalDavEvent | null>();

		for (let i = 0; i < names.length; i += EVENTS_PER_READ) {
			const batch = names.slice(i, i + EVENTS_PER_READ);
			const wanted = new Set(batch);
			const paths = batch.map((name) => new URL(childUrl(calUrl, name)).pathname);
			const items = await this.multistatus("REPORT", calUrl, "1", multigetBody(paths));

			for (const item of items) {
				const name = placeIn(calUrl, item.href);
				if (name === null || !wanted.has(name)) continue;

				if (item.status !== null && item.status >= 300 && !isGoneStatus(item.status)) throw badResponse();

				const etag = propText(item, "getetag");
				const text = item.props.get("calendar-data")?.text ?? "";
				if (etag !== "" && CALENDAR_TEXT_RE.test(text)) result.set(name, { name, etag, text });
			}

			// Servers differ in how a list says that an event is missing, so each one not given in full is asked for by itself.
			for (const name of batch) {
				if (result.has(name)) continue;
				const ans = await orNotFound(this.send("GET", childUrl(calUrl, name)));
				if (ans === null) {
					result.set(name, null);
					continue;
				}
				const etag = etagHeader(ans.headers);
				if (etag === null || !CALENDAR_TEXT_RE.test(ans.text)) throw badResponse(ans.status);
				result.set(name, { name, etag, text: ans.text });
			}
		}
		return result;
	}

	createEvent(calendar: string, name: string, text: string): Promise<string | null> {
		return this.putEvent(calendar, name, text, { "If-None-Match": "*" });
	}

	async updateEvent(calendar: string, entry: CalDavEntry, text: string): Promise<string | null> {
		return this.putEvent(calendar, entry.name, text, ifMatch(entry));
	}

	async deleteEvent(calendar: string, entry: CalDavEntry): Promise<void> {
		const ans = await orNotFound(this.send("DELETE", childUrl(calendar, entry.name), { headers: ifMatch(entry) }));
		if (ans !== null) requireDone(ans);
	}

	private async linkedProp(url: string, prop: string): Promise<string | null> {
		const items = await this.multistatus("PROPFIND", url, "0", propfindBody([prop]));
		const [, name = prop] = prop.split(":");
		const el = items.find((i) => i.props.has(name))?.props.get(name);
		if (name === "current-user-principal" && hasChild(el, "unauthenticated")) {
			throw new CalDavError("unauthorized", `Calendar: ${CREDENTIAL} was refused.`, { status: 207 });
		}
		const href = firstHref(el);
		return href === null ? null : linkedAddress(url, href);
	}

	private async discoverFrom(entryUrl: string): Promise<string | null> {
		const principalUrl = await this.linkedProp(entryUrl, "d:current-user-principal");
		if (principalUrl === null) return null;
		const homeUrl = await this.linkedProp(principalUrl, "c:calendar-home-set");
		return homeUrl === null ? null : withSlash(homeUrl);
	}

	private async putEvent(calendar: string, name: string, text: string, headers: Record<string, string>): Promise<string | null> {
		const ans = await this.send("PUT", childUrl(calendar, name), { headers, contentType: ICS_CONTENT_TYPE, body: text });
		return etagHeader(requireDone(ans).headers);
	}

	private async multistatus(method: "PROPFIND" | "REPORT", url: string, depth: "0" | "1", body: string): Promise<DavItem[]> {
		const ans = await this.send(method, url, { headers: { Depth: depth }, contentType: XML_CONTENT_TYPE, body });
		if (ans.status !== 207) throw badResponse(ans.status);
		const items = readMultistatus(ans.text);
		if (items === null) throw badResponse(ans.status);
		return items;
	}

	private async send(
		method: Method,
		url: string,
		options: { headers?: Record<string, string>; contentType?: string; body?: string } = {},
	): Promise<HttpAnswer> {
		const checkedUrl = requireAddress(url);
		const login = this.login();
		if (login === null || login.password === "") throw new CalDavError("no-password", "Calendar: no password is set.");
		if (login.userName === "" || login.userName.includes(":")) {
			throw new CalDavError("unauthorized", "Calendar: the user name cannot be used.");
		}
		const write = WRITE_METHODS.has(method);
		const answer = await exchange(
			this.request,
			{
				url: checkedUrl,
				method,
				headers: { ...options.headers, Authorization: `Basic ${utf8Base64(`${login.userName}:${login.password}`)}` },
				...(options.contentType === undefined ? {} : { contentType: options.contentType }),
				...(options.body === undefined ? {} : { body: options.body }),
			},
			{ timeoutMs: this.timeoutMs, write, credential: CREDENTIAL, busy: BUSY_STATUSES },
		);
		if (!answer.ok) throw toCalDavError(answer, write);
		return answer;
	}
}
