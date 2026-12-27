import { DateTime, Settings } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetTimeCaches, zoneTransitions } from "../../src/domain/time";

describe("zoneTransitions", () => {
	const originalLocale = Settings.defaultLocale;

	beforeEach(() => resetTimeCaches());
	afterEach(() => {
		Settings.defaultLocale = originalLocale;
		resetTimeCaches();
	});

	it.each<[string, number]>([
		["UTC", 0],
		["Etc/UTC", 0],
		["Asia/Tokyo", 540],
		["Asia/Kolkata", 330],
		["Pacific/Apia", 780],
	])("returns a single starting entry for fixed-offset zone %s", (zone, offset) => {
		expect(zoneTransitions(zone, 2027, 2027)).toEqual([{ local: "2027-01-01T00:00:00", fromMin: offset, toMin: offset }]);
	});

	it("finds exact spring-forward and fall-back transitions for Europe/Berlin and America/New_York", () => {
		expect(zoneTransitions("Europe/Berlin", 2027, 2027)).toEqual([
			{ local: "2027-01-01T00:00:00", fromMin: 60, toMin: 60 },
			{ local: "2027-03-28T02:00:00", fromMin: 60, toMin: 120 },
			{ local: "2027-10-31T03:00:00", fromMin: 120, toMin: 60 },
		]);
		expect(zoneTransitions("America/New_York", 2027, 2027)).toEqual([
			{ local: "2027-01-01T00:00:00", fromMin: -300, toMin: -300 },
			{ local: "2027-03-14T02:00:00", fromMin: -300, toMin: -240 },
			{ local: "2027-11-07T02:00:00", fromMin: -240, toMin: -300 },
		]);
	});

	it("handles 30-minute transitions in Australia/Lord_Howe", () => {
		expect(zoneTransitions("Australia/Lord_Howe", 2027, 2027)).toEqual([
			{ local: "2027-01-01T00:00:00", fromMin: 660, toMin: 660 },
			{ local: "2027-04-04T02:00:00", fromMin: 660, toMin: 630 },
			{ local: "2027-10-03T02:00:00", fromMin: 630, toMin: 660 },
		]);
	});

	it("handles multiple transitions per year in Africa/Casablanca across 2026..2030", () => {
		const list = zoneTransitions("Africa/Casablanca", 2026, 2030);
		// Casablanca pauses DST for Ramadan every year (at least 2 transitions per year, 4 in years with two Ramadans).
		expect(list.length).toBeGreaterThanOrEqual(11);
		for (let i = 1; i < list.length; i++) {
			expect(list[i]!.local > list[i - 1]!.local).toBe(true);
			expect(list[i]!.fromMin).toBe(list[i - 1]!.toMin);
			expect(list[i]!.toMin).not.toBe(list[i]!.fromMin);
		}
		// Check every 5th day across all 5 years against Luxon.
		let cursor = DateTime.fromISO("2026-01-01T12:00", { zone: "Africa/Casablanca" });
		const end = DateTime.fromISO("2030-12-31T12:00", { zone: "Africa/Casablanca" });
		while (cursor <= end) {
			const wall = cursor.toFormat("yyyy-MM-dd'T'HH:mm:ss");
			let offset = list[0]!.toMin;
			for (const t of list) if (t.local <= wall) offset = t.toMin;
			expect(offset, wall).toBe(cursor.offset);
			cursor = cursor.plus({ days: 5 });
		}
	});

	it("writes ASCII digits even under non-Latin locales", () => {
		Settings.defaultLocale = "ar-EG";
		resetTimeCaches();
		const list = zoneTransitions("Europe/Berlin", 2027, 2027);
		for (const t of list) expect(t.local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/u);
	});

	it("throws RangeError for an unknown zone and returns empty for an inverted year range", () => {
		expect(() => zoneTransitions("Mars/Base", 2027, 2027)).toThrow(RangeError);
		expect(zoneTransitions("Europe/Berlin", 2028, 2027)).toEqual([]);
	});

	it("caches results by zone and years, clears on resetTimeCaches, and stays bounded", () => {
		const first = zoneTransitions("Europe/Berlin", 2027, 2027);
		expect(zoneTransitions("Europe/Berlin", 2027, 2027)).toBe(first);
		resetTimeCaches();
		const afterReset = zoneTransitions("Europe/Berlin", 2027, 2027);
		expect(afterReset).not.toBe(first);
		expect(afterReset).toEqual(first);

		// Fill past cache cap (2048) with distinct year keys; should stay valid after eviction.
		for (let y = 1970; y < 1970 + 2100; y++) {
			expect(zoneTransitions("UTC", y, y)).toHaveLength(1);
		}
		expect(zoneTransitions("Europe/Berlin", 2027, 2027)).toEqual(first);
	});
});
