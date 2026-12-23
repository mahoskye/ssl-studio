// The list of breaks (test/breaks.ts) against the code, the tests and the specs as they are now. Quick, and made every
// time; that each test does notice its break is what `bun scripts/breaks.ts` shows.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkTables } from "../src/shared/docTables";
import { breaks, broken, TASKS } from "./breaks";

const root = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");

describe("what the tests are said to hold", () => {
	test("each break still fits the app's code, and changes it", () => {
		for (const each of breaks) {
			expect([each.what, each.file.startsWith("src/")]).toEqual([each.what, true]);
			const text = read(each.file);
			// Raises, with the entry's name, when the code it was written for is no longer there.
			expect([each.what, broken(text, each) !== text]).toEqual([each.what, true]);
		}
	});

	test("each names a test there is, once, and an ID its spec has", () => {
		for (const each of breaks) {
			const quoted = [`test("${each.name.replace(/"/g, '\\"')}"`, `test('${each.name}'`, `test(\`${each.name}\``];
			const source = existsSync(join(root, each.test)) ? read(each.test) : "";
			const found = quoted.reduce((sum, start) => sum + source.split(start).length - 1, 0);
			expect([each.what, each.test, found]).toEqual([each.what, each.test, 1]);
			const spec = `docs/features/${each.spec}.md`;
			expect([each.what, each.id, existsSync(join(root, spec)) && read(spec).includes(`| \`${each.id}\` |`)]).toEqual([each.what, each.id, true]);
		}
		expect(new Set(breaks.map((each) => each.what)).size).toBe(breaks.length);
	});

	test("every everyday task is described, and has a break", () => {
		const guide = read("docs/qa/README.md");
		const described = [...guide.matchAll(/^\d+\. \*\*.+? \(`([a-z-]+)`\)\.\*\*/gm)].map((m) => m[1]!);
		expect(described).toEqual([...TASKS]);
		expect(TASKS.filter((task) => !breaks.some((each) => each.task === task))).toEqual([]);
		expect(checkTables(guide)).toEqual([]);
	});
});
