import { describe, expect, it, vi } from "vitest";
import { type CalDavCalendar, CalDavError, type CalDavErrorKind } from "../../src/app/ports";
import { DomainError } from "../../src/domain/errors";
import { type CalendarLoginForm, type ConnectDeps, connectFlow, NO_CALENDAR_TEXT } from "../../src/obsidian/calendarFlow";
import { sequentialIds } from "../helpers";

// Connecting a calendar, with a scripted server and scripted answers in the dialogs.

const HOME = "https://cloud.example.com/dav/calendars/sam/";
const COUNTS = { sent: 42, undated: 18, repeating: 3 };
const FORM: CalendarLoginForm = { service: "nextcloud", address: "https://cloud.example.com", userName: "sam", secretId: "logwell-calendar" };
const ERRANDS: CalDavCalendar = { url: `${HOME}errands/`, name: "Errands" };

function setup() {
	const steps: string[] = [];
	const notices: string[] = [];
	const deps = {
		api: {
			findHome: vi.fn(async (address: string) => (steps.push(`find ${address}`), HOME)),
			listCalendars: vi.fn(async (_home: string) => (steps.push("list"), [ERRANDS])),
			createCalendar: vi.fn(async (home: string, id: string, name: string) => (steps.push("create"), { url: `${home}${id}/`, name })),
		},
		counts: () => COUNTS,
		confirmUnencrypted: vi.fn(async () => (steps.push("warn"), true)),
		preview: vi.fn(async () => (steps.push("preview"), true)),
		pick: vi.fn(async (calendars: readonly CalDavCalendar[]) => (steps.push("pick"), calendars[0] ?? null)),
		assertWritable: vi.fn(),
		ids: sequentialIds(),
		notify: (message: string) => void notices.push(message),
	} satisfies ConnectDeps;
	return { deps, steps, notices };
}

const failure = (kind: CalDavErrorKind, status?: number) => new CalDavError(kind, "an answer that names sam", { status });

describe("connecting a calendar", () => {
	it("shows what will be sent before anything is made on the server", async () => {
		const { deps, steps, notices } = setup();
		const connection = await connectFlow(deps, FORM);
		expect(steps).toEqual(["find https://cloud.example.com/", "preview", "create"]);
		expect(deps.preview).toHaveBeenCalledWith(COUNTS);
		expect(connection).toMatchObject({ service: "nextcloud", server: "https://cloud.example.com/", name: "Logwell", userName: "sam" });
		expect(notices).toEqual([]);
	});

	it("the calendar gets an address nobody can guess from the connection", async () => {
		const { deps } = setup();
		const { id, calendar } = (await connectFlow(deps, FORM))!;
		expect(calendar.startsWith(HOME)).toBe(true);
		expect(calendar).not.toContain(id);
		expect(calendar.toLowerCase()).not.toContain("logwell");
	});

	it("a service with a known server needs no address", async () => {
		const { deps, steps } = setup();
		await connectFlow(deps, { ...FORM, service: "icloud", address: "whatever was typed before" });
		expect(steps[0]).toBe("find https://caldav.icloud.com/");
	});

	it.each([
		["http://192.168.1.10/dav", ["warn", "find http://192.168.1.10/dav", "preview", "create"]],
		["https://192.168.1.10/dav", ["find https://192.168.1.10/dav", "preview", "create"]],
	])("%s: a warning comes first only when the connection is not encrypted", async (address, expected) => {
		const { deps, steps } = setup();
		await connectFlow(deps, { ...FORM, address });
		expect(steps.map((s) => s.replace(/\/$/u, ""))).toEqual(expected);
	});

	it.each(["", "not an address", "ftp://cloud.example.com", "http://cloud.example.com"])("the address %j is refused before any request", async (address) => {
		const { deps, steps, notices } = setup();
		expect(await connectFlow(deps, { ...FORM, address })).toBeNull();
		expect(steps).toEqual([]);
		expect(notices).toEqual([expect.stringContaining("This address cannot be used")]);
	});

	describe("a cancel leaves nothing behind", () => {
		it.each<[string, (s: ReturnType<typeof setup>) => void, string]>([
			["at the warning", ({ deps }) => deps.confirmUnencrypted.mockResolvedValue(false), "http://localhost"],
			["at the preview", ({ deps }) => deps.preview.mockResolvedValue(false), "https://cloud.example.com"],
		])("%s", async (_name, answer, address) => {
			const s = setup();
			answer(s);
			expect(await connectFlow(s.deps, { ...FORM, address })).toBeNull();
			expect(s.deps.api.createCalendar).not.toHaveBeenCalled();
			expect(s.notices).toEqual([]);
		});

		it("at the list of calendars", async () => {
			const s = setup();
			s.deps.api.createCalendar.mockRejectedValue(failure("refused", 403));
			s.deps.pick.mockResolvedValue(null);
			expect(await connectFlow(s.deps, FORM)).toBeNull();
			expect(s.notices).toEqual([]);
		});
	});

	it.each<[string, CalDavErrorKind, string]>([
		["a wrong password", "unauthorized", "Check both"],
		["a server that is not reachable", "network", "could not be reached"],
		["no calendar service there", "not-found", "No calendar service was found"],
		["an answer that is none of a calendar service", "bad-response", "No calendar service was found"],
		["a server that asks to wait", "rate-limited", "Try again in a few minutes"],
		["a server in trouble", "server", "Try again later"],
		["no access", "refused", "refused access"],
		["an address that leads elsewhere", "address", "This address cannot be used"],
	])("%s is told in plain words, without what the server answered", async (_name, kind, text) => {
		const { deps, notices } = setup();
		deps.api.findHome.mockRejectedValue(failure(kind));
		expect(await connectFlow(deps, FORM)).toBeNull();
		expect(deps.preview).not.toHaveBeenCalled();
		expect(notices).toEqual([expect.stringContaining(text)]);
		expect(notices[0]).not.toContain("sam");
	});

	it("a calendar that could not be made because of the network leaves no connection", async () => {
		const { deps, notices } = setup();
		deps.api.createCalendar.mockRejectedValue(failure("network"));
		expect(await connectFlow(deps, FORM)).toBeNull();
		expect(deps.api.listCalendars).not.toHaveBeenCalled();
		expect(notices).toHaveLength(1);
	});

	describe("a server that makes no calendars", () => {
		it.each([
			["forbids it", failure("refused", 403)],
			["does not know how", failure("server", 501)],
		])("%s: one that is there can be chosen", async (_name, err) => {
			const { deps, steps } = setup();
			deps.api.createCalendar.mockRejectedValue(err);
			expect(await connectFlow(deps, FORM)).toMatchObject({ calendar: ERRANDS.url, name: "Errands" });
			expect(steps.slice(-2)).toEqual(["list", "pick"]);
		});

		it("has none to choose: says to make one", async () => {
			const { deps, notices } = setup();
			deps.api.createCalendar.mockRejectedValue(failure("refused", 403));
			deps.api.listCalendars.mockResolvedValue([]);
			expect(await connectFlow(deps, FORM)).toBeNull();
			expect(deps.pick).not.toHaveBeenCalled();
			expect(notices).toEqual([NO_CALENDAR_TEXT]);
		});
	});

	it.each([
		["while the preview was open: no calendar is made for it", 1, 0],
		["while the calendar was made: it is not connected", 2, 1],
	])("a database that closed %s", async (_name, checks, made) => {
		const { deps } = setup();
		for (let i = 0; i < checks; i++) deps.assertWritable.mockReturnValueOnce(undefined);
		deps.assertWritable.mockImplementationOnce(() => {
			throw new DomainError("ReadOnly", "The active database changed.");
		});
		await expect(connectFlow(deps, FORM)).rejects.toThrow("The active database changed.");
		expect(deps.api.createCalendar).toHaveBeenCalledTimes(made);
	});
});
