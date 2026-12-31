// @vitest-environment happy-dom
import type { RequestUrlParam } from "obsidian";
import { describe, expect, it } from "vitest";
import { type CalDavApi, CalDavError, type CalDavErrorKind, type CalDavLogin, type CalDavState, EVENTS_PER_READ } from "../../src/app/ports";
import { CalDavHttp } from "../../src/obsidian/caldavHttp";
import type { HttpRequest } from "../../src/obsidian/http";

// The calendar client on a fake `requestUrl` (#37). The answers are what Radicale and Nextcloud really send. The timeout
// and the meaning of each HTTP status are shared with the other client and tested in ticktick-http.test.ts.

const HOST = "https://cloud.example.com";
const HOME = `${HOST}/dav/calendars/sam/`;
const CAL = `${HOME}logwell-1/`;
const PATH = "/dav/calendars/sam/logwell-1/";
const LOGIN: CalDavLogin = { userName: "sam@example.com", password: "pässword-1" };

interface Reply {
	status?: number;
	headers?: Record<string, string>;
	text?: string;
}

function setup(replies: (Reply | Error)[], login: CalDavLogin | null = LOGIN) {
	const calls: RequestUrlParam[] = [];
	const queue = [...replies];
	const request: HttpRequest = (param) => {
		calls.push(param);
		const next = queue.shift() ?? new Error("no reply queued");
		return next instanceof Error ? Promise.reject(next) : Promise.resolve({ status: next.status ?? 200, headers: next.headers ?? {}, text: next.text ?? "" });
	};
	const state = { login };
	return { api: new CalDavHttp(() => state.login, request), calls, state, left: queue };
}

/** Each request as "METHOD address". */
const asked = (calls: RequestUrlParam[]): string[] => calls.map((c) => `${c.method} ${c.url}`);

async function failure(promise: Promise<unknown>): Promise<CalDavError> {
	const e = await promise.then(() => null, (err: unknown) => err);
	if (e instanceof CalDavError) return e;
	throw new Error(`expected a CalDavError, got ${String(e)}`);
}

const OK = "HTTP/1.1 200 OK";
const item = (href: string, props: string, status = OK): string => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>${status}</d:status></d:propstat></d:response>`;
const none = (href: string, status = "HTTP/1.1 404 Not Found"): string => `<d:response><d:href>${href}</d:href><d:status>${status}</d:status></d:response>`;
const list = (...items: string[]): Reply => ({
	status: 207,
	text: `<?xml version="1.0"?>\n<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">${items.join("")}</d:multistatus>`,
});
const CALENDAR = "<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>";
const FOLDER = "<d:resourcetype><d:collection/></d:resourcetype>";
const itself = item(PATH, CALENDAR);
const version = (etag: string): string => `<d:resourcetype/><d:getetag>&quot;${etag}&quot;</d:getetag>`;
const event = (name: string, etag = "1", text = "BEGIN:VCALENDAR&#13;\nEND:VCALENDAR&#13;\n"): string => item(PATH + name, `<d:getetag>"${etag}"</d:getetag><cal:calendar-data>${text}</cal:calendar-data>`);

describe("finding the calendars of a user", () => {
	const principal = (href: string): Reply => list(item("/", `<d:current-user-principal><d:href>${href}</d:href></d:current-user-principal>`));
	const home = (...hrefs: string[]): Reply => list(item("/p/", `<cal:calendar-home-set>${hrefs.map((h) => `<d:href>${h}</d:href>`).join("")}</cal:calendar-home-set>`));
	const NOBODY = list(item("/", "<d:current-user-principal><d:unauthenticated/></d:current-user-principal>"));
	const noPrincipal = list(item("/", "<d:current-user-principal/>", "HTTP/1.1 404 Not Found"));

	it("asks who is signed in, then where the calendars are", async () => {
		const { api, calls } = setup([principal("/p/sam/"), home("/dav/calendars/sam/", "/dav/shared/")]);
		expect(await api.findHome("cloud.example.com/dav/")).toBe(HOME);
		expect(asked(calls)).toEqual([`PROPFIND ${HOST}/dav/`, `PROPFIND ${HOST}/p/sam/`]);
		expect(calls.map((c) => c.headers?.Depth)).toEqual(["0", "0"]);
		expect(calls[0]?.body).toContain("<d:current-user-principal/>");
		expect(calls[1]?.body).toContain("<c:calendar-home-set/>");
	});

	it("follows the calendars to another encrypted server, and ends the address in a slash", async () => {
		const { api } = setup([principal("/1234/principal/"), home("https://p42.example.net:443/1234/calendars")]);
		expect(await api.findHome(HOST)).toBe("https://p42.example.net/1234/calendars/");
	});

	it.each<[string, Reply]>([
		["a web page", { status: 200, text: "<html><body>Sign in</body></html>" }],
		["no such page", { status: 404 }],
		["a method it does not know", { status: 405 }],
		["a method it has not built", { status: 501 }],
		["no permission", { status: 403 }],
		["a folder that names no user", noPrincipal],
		["a page open to everyone", NOBODY],
	])("tries the standard address when the typed one answers with %s", async (_name, first) => {
		const { api, calls } = setup([first, principal("/p/sam/"), home("/dav/calendars/sam/")]);
		expect(await api.findHome(`${HOST}/index.html`)).toBe(HOME);
		expect(asked(calls)[1]).toBe(`PROPFIND ${HOST}/.well-known/caldav`);
	});

	it.each<[string, (Reply | Error)[], CalDavErrorKind, number]>([
		["stops at once when the password is refused, so no account gets locked", [{ status: 401 }], "unauthorized", 1],
		["stops when the server does not answer", [new Error("offline")], "network", 1],
		["stops when the server asks to wait", [{ status: 429 }], "rate-limited", 1],
		["says when no calendar server is there", [{ status: 404 }, { status: 404 }], "not-found", 2],
		["says so too when a server knows no such request", [{ status: 501 }, { status: 501 }], "not-found", 2],
		["says when the server itself fails", [{ status: 500 }, { status: 404 }], "server", 2],
		["says the password is refused when every address answers for nobody", [NOBODY, NOBODY], "unauthorized", 2],
	])("%s", async (_name, replies, kind, requests) => {
		const { api, calls } = setup(replies);
		expect((await failure(api.findHome(HOST))).kind).toBe(kind);
		expect(calls).toHaveLength(requests);
	});

	it("does not ask the standard address twice", async () => {
		const { api, calls } = setup([{ status: 404 }, { status: 404 }]);
		await failure(api.findHome(`${HOST}/.well-known/caldav`));
		expect(calls).toHaveLength(1);
	});

	it("sends nothing to an address that cannot be used, typed or named by the server", async () => {
		const typed = setup([]);
		expect((await failure(typed.api.findHome("http://cloud.example.com"))).kind).toBe("address");
		expect(typed.calls).toHaveLength(0);
		const named = setup([principal("http://cloud.example.com/p/sam/"), principal("http://cloud.example.com/p/sam/")]);
		await failure(named.api.findHome(HOST));
		expect(asked(named.calls)).toEqual([`PROPFIND ${HOST}/`, `PROPFIND ${HOST}/.well-known/caldav`]);
	});
});

describe("the list of calendars", () => {
	const can = (...names: string[]): string => `<d:current-user-privilege-set>${names.map((n) => `<d:privilege><d:${n}/></d:privilege>`).join("")}</d:current-user-privilege-set>`;
	const holds = (...kinds: string[]): string => `<cal:supported-calendar-component-set>${kinds.map((k) => `<cal:comp name="${k}"/>`).join("")}</cal:supported-calendar-component-set>`;
	const named = (name: string): string => `<d:displayname>${name}</d:displayname>`;

	it("holds the calendars for events that the user may change", async () => {
		const { api, calls } = setup([
			list(
				item("/dav/calendars/sam/", FOLDER + can("write")),
				item("/dav/calendars/sam/work/", CALENDAR + named("Work &amp; more ✓") + holds("VEVENT", "VTODO") + can("read", "write")),
				item("/dav/calendars/sam/birthdays/", CALENDAR + named("Birthdays") + holds("VEVENT") + can("read", "write-properties")),
				item("/dav/calendars/sam/chores/", CALENDAR + named("Chores") + holds("VTODO") + can("write")),
				item("/dav/calendars/sam/inbox/", "<d:resourcetype><d:collection/><cal:schedule-inbox/></d:resourcetype>"),
				item("/dav/calendars/sam/no%20name", CALENDAR + named("")),
				item("/dav/calendars/sam/mine/", CALENDAR + named("Mine") + holds() + can("all")),
				item("/dav/calendars/sam/shared/", CALENDAR + named("Shared") + can("write-content")),
				item("http://other.example.com/calendar/", CALENDAR + named("Not encrypted")),
			),
		]);
		expect(await api.listCalendars(HOME)).toEqual([
			{ url: `${HOME}work/`, name: "Work & more ✓" },
			{ url: `${HOME}no%20name/`, name: "no name" },
			{ url: `${HOME}mine/`, name: "Mine" },
			{ url: `${HOME}shared/`, name: "Shared" },
		]);
		expect(asked(calls)).toEqual([`PROPFIND ${HOME}`]);
		expect(calls[0]?.headers?.Depth).toBe("1");
	});

	it("makes a calendar at the address given", async () => {
		const { api, calls } = setup([{ status: 201 }]);
		expect(await api.createCalendar(HOME, "logwell-1", "Logwell")).toEqual({ url: CAL, name: "Logwell" });
		expect(asked(calls)).toEqual([`MKCALENDAR ${CAL}`]);
		expect(calls[0]?.body).toContain("<d:displayname>Logwell</d:displayname>");
	});

	it.each([403, 405, 409, 207])("says when the server does not make calendars (HTTP %i)", async (status) => {
		expect((await failure(setup([{ status }]).api.createCalendar(HOME, "logwell-1", "Logwell"))).kind).toBe("refused");
	});

	it("takes no page for a calendar that was made", async () => {
		const reply = { status: 200, text: "<html>Sign in</html>" };
		expect(await failure(setup([reply]).api.createCalendar(HOME, "logwell-1", "Logwell"))).toMatchObject({ kind: "bad-response", maybePartial: true });
	});
});

describe("whether the calendar is still there", () => {
	it.each<[string, Reply, CalDavState]>([
		["there, with its version", list(item(PATH, `${CALENDAR}<cs:getctag>c-5</cs:getctag><d:sync-token>s-5</d:sync-token>`)), { exists: true, version: "c-5" }],
		["there, with a sync token only", list(item(PATH, `${CALENDAR}<d:sync-token>s-5</d:sync-token>`)), { exists: true, version: "s-5" }],
		["there, with neither", list(item(PATH, `${CALENDAR}<cs:getctag/>`)), { exists: true, version: null }],
		["there, listed after something else", list(item("/dav/", FOLDER), item(PATH, CALENDAR)), { exists: true, version: null }],
		["gone", { status: 404 }, { exists: false }],
		["gone for good", { status: 410 }, { exists: false }],
		["gone, said in a list", list(none(PATH)), { exists: false }],
		["in the server's trash, which still answers but no longer calls it a calendar", list(item(PATH, "<d:resourcetype><d:collection/><d:deleted-calendar/></d:resourcetype><cs:getctag>c-6</cs:getctag>")), { exists: false }],
	])("%s", async (_name, reply, state) => {
		const { api, calls } = setup([reply]);
		expect(await api.calendarState(CAL)).toEqual(state);
		expect(calls[0]).toMatchObject({ method: "PROPFIND", url: CAL, headers: { Depth: "0" } });
	});

	it("asks for the kind of folder together with the state: asked alone, a server can still call a deleted calendar one", async () => {
		const { api, calls } = setup([list(itself)]);
		await api.calendarState(CAL);
		expect(calls[0]!.body).toMatch(/<d:resourcetype\/>.*<s:getctag\/>/u);
	});

	it.each<[string, Reply | Error, CalDavErrorKind]>([
		["a sign-in page", { status: 200, text: "<html><body>Sign in</body></html>" }, "bad-response"],
		["an empty list", list(), "bad-response"],
		["no kind of folder", list(item(PATH, "<d:resourcetype/>", "HTTP/1.1 403 Forbidden")), "bad-response"],
		["two answers that disagree", list(none(PATH), itself), "bad-response"],
		["no permission", { status: 403 }, "refused"],
		["a request it does not take", { status: 400 }, "bad-response"],
		["a wrong password", { status: 401 }, "unauthorized"],
		["a failure of the server", { status: 502 }, "server"],
		["no answer", new Error("offline"), "network"],
	])("is never 'gone' because of %s", async (_name, reply, kind) => {
		expect((await failure(setup([reply]).api.calendarState(CAL))).kind).toBe(kind);
	});
});

describe("the list of events", () => {
	it("holds the name and version of each event, and nothing else in the calendar", async () => {
		const { api, calls } = setup([list(itself, item(`${PATH}a.ics`, version("1")), item(`${CAL}b%20c.ics`, version("2")), item(`${PATH}sub/`, FOLDER), item(`${PATH}sub2`, FOLDER), item(`${PATH}d.ics/`, version("3")))]);
		expect(await api.listEvents(CAL)).toEqual([
			{ name: "a.ics", etag: '"1"' },
			{ name: "b c.ics", etag: '"2"' },
			{ name: "d.ics", etag: '"3"' },
		]);
		expect(calls[0]).toMatchObject({ method: "PROPFIND", url: CAL, headers: { Depth: "1" } });
	});

	it("is read when the server writes the same address in another way", async () => {
		const calendar = `${HOST}/dav/sam%40example.com/logwell-1/`;
		const [self, file] = ["/dav/sam@example.com/logwell-1/", "http://10.0.0.7:8080/dav/sam@example.com/logwell-1/a.ics"];
		const { api, calls } = setup([list(item(self, CALENDAR)), list(item(self, CALENDAR), item(file, version("1"))), list(item(file, '<d:getetag>"1"</d:getetag><cal:calendar-data>BEGIN:VCALENDAR</cal:calendar-data>'))]);
		expect(await api.calendarState(calendar)).toEqual({ exists: true, version: null });
		expect(await api.listEvents(calendar)).toEqual([{ name: "a.ics", etag: '"1"' }]);
		expect((await api.readEvents(calendar, ["a.ics"])).get("a.ics")?.text).toBe("BEGIN:VCALENDAR");
		expect(new Set(calls.map((c) => c.url))).toEqual(new Set([calendar]));
	});

	it("is empty for an empty calendar", async () => {
		expect(await setup([list(itself)]).api.listEvents(CAL)).toEqual([]);
	});

	it.each<[string, Reply]>([
		["nothing at all", list()],
		["the events but not the calendar", list(item(`${PATH}a.ics`, version("1")))],
		["an event without a version", list(itself, item(`${PATH}a.ics`, "<d:resourcetype/>"))],
		["something from outside the calendar", list(itself, item("/dav/calendars/sam/other/a.ics", version("1")))],
		["a list the server cut short", list(itself, item(`${PATH}a.ics`, version("1")), none(PATH, "HTTP/1.1 507 Insufficient Storage"))],
		["a folder that is no calendar any more", list(item(PATH, FOLDER))],
		["a page", { status: 200, text: "<html></html>" }],
	])("is an error, never a shorter list, when the server sends %s", async (_name, reply) => {
		expect((await failure(setup([reply]).api.listEvents(CAL))).kind).toBe("bad-response");
	});
});

describe("reading events", () => {
	it("gives the text and version of each, and null for one the server says is gone", async () => {
		const { api, calls } = setup([list(event("a.ics", "1"), none(`${PATH}b.ics`), event("not-asked.ics")), { status: 404 }]);
		expect(await api.readEvents(CAL, ["a.ics", "b.ics"])).toEqual(
			new Map([
				["a.ics", { name: "a.ics", etag: '"1"', text: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" }],
				["b.ics", null],
			]),
		);
		expect(calls[0]).toMatchObject({ method: "REPORT", url: CAL, headers: { Depth: "1" } });
		expect(calls[0]?.body).toContain(`<d:href>${PATH}a.ics</d:href><d:href>${PATH}b.ics</d:href>`);
	});

	it("asks for an event by itself when the list leaves it out, and only 'not found' means gone", async () => {
		const { api, calls } = setup([list(event("a.ics")), { status: 404 }, { status: 200, headers: { etag: '"7"' }, text: "BEGIN:VCALENDAR" }]);
		const found = await api.readEvents(CAL, ["a.ics", "gone.ics", "there.ics"]);
		expect(found.get("gone.ics")).toBeNull();
		expect(found.get("there.ics")).toEqual({ name: "there.ics", etag: '"7"', text: "BEGIN:VCALENDAR" });
		expect(asked(calls).slice(1)).toEqual([`GET ${CAL}gone.ics`, `GET ${CAL}there.ics`]);
	});

	it.each<[string, Reply]>([
		["says it is gone and gives it too", list(event("a.ics"), none(`${PATH}a.ics`))],
		["says only that it is gone", list(none(`${PATH}a.ics`))],
		["has none of its properties", list(item(`${PATH}a.ics`, "<d:getetag/><cal:calendar-data/>", "HTTP/1.1 404 Not Found"))],
		["gives no version", list(item(`${PATH}a.ics`, "<cal:calendar-data>BEGIN:VCALENDAR</cal:calendar-data>"))],
		["gives no text", list(item(`${PATH}a.ics`, '<d:getetag>"1"</d:getetag>'))],
	])("does not take the list's word for a missing event when it %s", async (_name, reply) => {
		const { api } = setup([reply, { status: 200, headers: { etag: '"1"' }, text: "BEGIN:VCALENDAR" }]);
		expect((await api.readEvents(CAL, ["a.ics"])).get("a.ics")).toMatchObject({ name: "a.ics", etag: '"1"' });
	});

	it.each<[string, (Reply | Error)[], CalDavErrorKind]>([
		["a page comes instead of the event", [list(), { status: 200, headers: { etag: '"1"' }, text: "<html>Sign in</html>" }], "bad-response"],
		["nothing comes instead of the event", [list(), { status: 204, headers: { etag: '"1"' } }], "bad-response"],
		["the server fails", [list(), { status: 500 }], "server"],
		["the password is refused", [list(), { status: 401 }], "unauthorized"],
		["it has no permission", [list(), { status: 403 }], "refused"],
		["the network goes", [list(), new Error("offline")], "network"],
		["the event has no version", [list(), { status: 200, text: "BEGIN:VCALENDAR" }], "bad-response"],
		["the event is refused in the list", [list(none(`${PATH}a.ics`, "HTTP/1.1 403 Forbidden")), { status: 404 }], "bad-response"],
		["the event has another failure in the list", [list(none(`${PATH}a.ics`, "HTTP/1.1 500 Internal Server Error"))], "bad-response"],
	])("never takes an event for gone when %s", async (_name, replies, kind) => {
		expect((await failure(setup(replies).api.readEvents(CAL, ["a.ics"]))).kind).toBe(kind);
	});

	it("reads many in parts, and asks nothing for none", async () => {
		const names = Array.from({ length: EVENTS_PER_READ + 1 }, (_, i) => `e${i}.ics`);
		const { api, calls } = setup([list(...names.slice(0, EVENTS_PER_READ).map((n) => event(n))), list(event(names[EVENTS_PER_READ]!))]);
		expect([...(await api.readEvents(CAL, names)).keys()]).toEqual(names);
		expect(calls).toHaveLength(2);
		expect(await setup([]).api.readEvents(CAL, [])).toEqual(new Map());
	});
});

describe("changing events", () => {
	const TEXT = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
	const entry = { name: "a b.ics", etag: '"1"' };

	it.each<[string, (api: CalDavApi) => Promise<unknown>, Partial<RequestUrlParam>]>([
		["a new event only where none is", (api) => api.createEvent(CAL, "a b.ics", TEXT), { method: "PUT", body: TEXT, contentType: "text/calendar; charset=utf-8", headers: { "If-None-Match": "*" } }],
		["an update only of the version that was read", (api) => api.updateEvent(CAL, entry, TEXT), { method: "PUT", body: TEXT, contentType: "text/calendar; charset=utf-8", headers: { "If-Match": '"1"' } }],
		["a delete only of the version that was read", (api) => api.deleteEvent(CAL, entry), { method: "DELETE", headers: { "If-Match": '"1"' } }],
		["a version marked weak without the mark, which would never match", (api) => api.deleteEvent(CAL, { ...entry, etag: 'W/"1"' }), { method: "DELETE", headers: { "If-Match": '"1"' } }],
	])("sends %s", async (_name, change, request) => {
		const { api, calls } = setup([{ status: 204 }]);
		await change(api);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ url: `${CAL}a%20b.ics`, ...request });
	});

	it.each<[string, Record<string, string>, string | null]>([
		["the new version", { ETag: '"2"' }, '"2"'],
		["the new version, whatever the case of the header", { etag: '"2"' }, '"2"'],
		["null when the server does not say", {}, null],
	])("resolves with %s", async (_name, headers, etag) => {
		const { api } = setup([{ status: 201, headers }, { status: 204, headers }]);
		expect(await api.createEvent(CAL, "a.ics", TEXT)).toBe(etag);
		expect(await api.updateEvent(CAL, entry, TEXT)).toBe(etag);
	});

	const CHANGES: [string, (api: CalDavApi) => Promise<unknown>][] = [
		["create", (api) => api.createEvent(CAL, "a.ics", TEXT)],
		["update", (api) => api.updateEvent(CAL, entry, TEXT)],
		["delete", (api) => api.deleteEvent(CAL, entry)],
	];
	it.each(CHANGES)("%s: tells a conflict, a refusal and an unknown outcome apart, and never tries again", async (_name, change) => {
		for (const [reply, kind, maybePartial] of [
			[{ status: 412 }, "changed", false],
			[{ status: 409 }, "refused", false],
			[{ status: 403 }, "refused", false],
			[{ status: 413 }, "refused", false],
			[{ status: 401 }, "unauthorized", false],
			[{ status: 302 }, "bad-response", true],
			[{ status: 202 }, "bad-response", true],
			[{ status: 207 }, "bad-response", true],
			[{ status: 200, headers: { ETag: '"9"' }, text: "\n<!DOCTYPE html><html>Sign in</html>" }, "bad-response", true],
			[{ status: 500 }, "server", true],
			[new Error("reset"), "network", true],
		] as [Reply | Error, CalDavErrorKind, boolean][]) {
			const { api, calls } = setup([reply]);
			expect(await failure(change(api))).toMatchObject({ kind, maybePartial });
			expect(calls).toHaveLength(1);
		}
	});

	it.each(["", "W/", "*"])("sends no change without a version to match: %j", async (etag) => {
		const { api, calls } = setup([]);
		expect((await failure(api.updateEvent(CAL, { ...entry, etag }, TEXT))).kind).toBe("changed");
		expect((await failure(api.deleteEvent(CAL, { ...entry, etag }))).kind).toBe("changed");
		expect(calls).toHaveLength(0);
	});

	it.each(["", ".", "..", "caf%E9.ics\uFFFD", "\uD800.ics"])("sends nothing for a name that is no event's: %j", async (name) => {
		const { api, calls } = setup([]);
		expect((await failure(api.deleteEvent(CAL, { name, etag: '"1"' }))).kind).toBe("address");
		expect((await failure(api.createEvent(CAL, name, TEXT))).kind).toBe("address");
		expect((await failure(api.readEvents(CAL, [name]))).kind).toBe("address");
		expect(calls).toHaveLength(0);
	});

	it.each([404, 410])("a delete of an event that is already gone is no failure (HTTP %i); an update is", async (status) => {
		await expect(setup([{ status }]).api.deleteEvent(CAL, entry)).resolves.toBeUndefined();
		expect((await failure(setup([{ status }]).api.updateEvent(CAL, entry, TEXT))).kind).toBe("not-found");
	});

	it.each([429, 503])("waits as long as the server asks (HTTP %i)", async (status) => {
		expect(await failure(setup([{ status, headers: { "Retry-After": "120" } }]).api.calendarState(CAL))).toMatchObject({ kind: "rate-limited", retryAfterSec: 120 });
	});
});

describe("the user name and password", () => {
	it("go with every request, also with accents, and are read each time", async () => {
		const { api, calls, state } = setup([list(itself), list(itself)]);
		await api.listEvents(CAL);
		state.login = { userName: "sam", password: "a:b" };
		await api.listEvents(CAL);
		expect(calls.map((c) => c.headers?.Authorization)).toEqual(["Basic c2FtQGV4YW1wbGUuY29tOnDDpHNzd29yZC0x", "Basic c2FtOmE6Yg=="]);
	});

	it.each<[string, CalDavLogin | null, CalDavErrorKind]>([
		["none is set", null, "no-password"],
		["the password is empty", { userName: "sam", password: "" }, "no-password"],
		["the user name is empty", { userName: "", password: "x" }, "unauthorized"],
		["the user name has a colon, which would end it early", { userName: "sam:x", password: "x" }, "unauthorized"],
	])("nothing is sent when %s", async (_name, login, kind) => {
		const { api, calls } = setup([], login);
		expect((await failure(api.listEvents(CAL))).kind).toBe(kind);
		expect(calls).toHaveLength(0);
	});

	it("never go to an unencrypted address outside the home network, also from a stored calendar", async () => {
		const { api, calls } = setup([]);
		expect((await failure(api.listEvents("http://cloud.example.com/dav/"))).kind).toBe("address");
		expect(calls).toHaveLength(0);
	});

	it("never appear in an error, nor does the address or the answer", async () => {
		const secret = "c2FtQGV4YW1wbGUuY29tOnDDpHNzd29yZC0x";
		const leak = `${LOGIN.userName} ${LOGIN.password} ${secret} ${CAL}`;
		for (const reply of [401, 403, 404, 409, 412, 418, 429, 500, 200].map((status): Reply => ({ status, text: leak })).concat([list(item(leak, ""))])) {
			for (const call of [(a: CalDavApi) => a.listEvents(CAL), (a: CalDavApi) => a.findHome(HOST)]) {
				const e = await failure(call(setup([reply, reply]).api));
				const dump = `${e.message} ${JSON.stringify(e)} ${String(e.cause)}`;
				for (const part of [LOGIN.userName, LOGIN.password, secret, "cloud.example.com"]) expect(dump).not.toContain(part);
			}
		}
		const offline = await failure(setup([new Error(leak)]).api.listEvents(CAL));
		expect(`${offline.message} ${String(offline.cause)}`).not.toContain(LOGIN.password);
	});
});
