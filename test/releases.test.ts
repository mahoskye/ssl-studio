import { describe, expect, test } from "bun:test";
import { allReleases, isForRelease, releasesOf, sharedRelease } from "../src/shared/releases";

describe("the releases a ticket is for", () => {
	test("a ticket can be for more than one: each is a release of its own", () => {
		expect(releasesOf("6.3.1, 6.5.0")).toEqual(["6.3.1", "6.5.0"]);
		expect(releasesOf(" R2026.12 ; r2026.12;")).toEqual(["R2026.12"]);
		expect(releasesOf("Sprint 14 and the rest")).toEqual(["Sprint 14 and the rest"]);
		expect([releasesOf("v6.3, V6.5"), releasesOf("2026-Q3; 2026-Q4")]).toEqual([["v6.3", "V6.5"], ["2026-Q3", "2026-Q4"]]);
		expect([releasesOf(undefined), releasesOf(" , ")]).toEqual([[], []]);
		expect(isForRelease("6.3.1, 6.5.0", " 6.5.0")).toBe(true);
		expect(isForRelease("6.3.1, 6.5.0", "6.5")).toBe(false);
		expect(isForRelease(undefined, "")).toBe(false);
	});
	test("the list of all has each once, 6.10 after 6.9", () => {
		expect(allReleases(["6.10.0", undefined, "6.9.1, 6.10.0", "", "6.9.0"])).toEqual(["6.9.0", "6.9.1", "6.10.0"]);
	});
	test("a name with a comma in it is the name of one", () => {
		for (const name of ["Spring 2026, second drop", "Release 6, patch 2", "Q3; hardening", "Go-live, the rest"]) expect(releasesOf(` ${name} `)).toEqual([name]);
		expect(allReleases(["6.5.0", "Spring 2026, second drop", "6.3.1, 6.5.0"])).toEqual(["6.3.1", "6.5.0", "Spring 2026, second drop"]);
	});

	test("tickets have a release in common when all that name one name it", () => {
		expect(sharedRelease(["6.5.0", "6.3.1, 6.5.0", undefined])).toBe("6.5.0");
		expect(sharedRelease(["6.3.1, 6.5.0"])).toBeUndefined();
		expect(sharedRelease(["6.5.0", "6.3.1"])).toBeUndefined();
		expect(sharedRelease([undefined])).toBeUndefined();
	});
});
