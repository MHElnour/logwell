import { Settings } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetTimeCaches, timeCacheSizes, zoneTransitions } from "../../src/domain/time";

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

	it("finds all four transitions in a year for Africa/Casablanca (2017) and its Ramadan pause (2027)", () => {
		expect(zoneTransitions("Africa/Casablanca", 2017, 2017)).toEqual([
			{ local: "2017-01-01T00:00:00", fromMin: 0, toMin: 0 },
			{ local: "2017-03-26T02:00:00", fromMin: 0, toMin: 60 },
			{ local: "2017-05-21T03:00:00", fromMin: 60, toMin: 0 },
			{ local: "2017-07-02T02:00:00", fromMin: 0, toMin: 60 },
			{ local: "2017-10-29T03:00:00", fromMin: 60, toMin: 0 },
		]);
		expect(zoneTransitions("Africa/Casablanca", 2027, 2027)).toEqual([
			{ local: "2027-01-01T00:00:00", fromMin: 60, toMin: 60 },
			{ local: "2027-02-07T03:00:00", fromMin: 60, toMin: 0 },
			{ local: "2027-03-14T02:00:00", fromMin: 0, toMin: 60 },
		]);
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
		expect(timeCacheSizes().transitions).toBe(0);
		const first = zoneTransitions("Europe/Berlin", 2027, 2027);
		expect(timeCacheSizes().transitions).toBe(1);
		expect(zoneTransitions("Europe/Berlin", 2027, 2027)).toBe(first);
		expect(timeCacheSizes().transitions).toBe(1);

		resetTimeCaches();
		expect(timeCacheSizes().transitions).toBe(0);
		const afterReset = zoneTransitions("Europe/Berlin", 2027, 2027);
		expect(afterReset).not.toBe(first);
		expect(afterReset).toEqual(first);

		// Fill past the 2048-entry cap and confirm the cache cleared and stayed bounded.
		for (let y = 1970; y < 1970 + 2100; y++) {
			expect(zoneTransitions("UTC", y, y)).toHaveLength(1);
		}
		expect(timeCacheSizes().transitions).toBeGreaterThan(0);
		expect(timeCacheSizes().transitions).toBeLessThanOrEqual(2048);
		expect(zoneTransitions("Europe/Berlin", 2027, 2027)).toEqual(first);
	});
});
