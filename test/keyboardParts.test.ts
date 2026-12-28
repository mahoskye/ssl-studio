// The walk through the app that asks where the keyboard is (ADR 0121) is split into files, so that they run side by side.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { GROUPS, LEFT_OUT, walkedIn } from "./runningKeyboardParts";

test("every group of parts has a file that walks through it, and nothing is left out of a part that there is not", () => {
	expect(Object.keys(GROUPS).filter((name) => !existsSync(join(import.meta.dir, walkedIn(name))))).toEqual([]);
	const parts = Object.values(GROUPS).flatMap((group) => group.parts.map((part) => part.name));
	expect(LEFT_OUT.filter((each) => !parts.includes(each.part))).toEqual([]);
	expect(parts.filter((name, i) => parts.indexOf(name) !== i)).toEqual([]);
});
