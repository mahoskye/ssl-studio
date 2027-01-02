// What Problems makes of the files that are not open (ADR 0138): the server's parts put together, and a list that stays
// small however large the project is.
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import type { Diagnostic } from "../src/view/lsp/session";
import { buildProblemTableRows, closedProblems, firstFiles, MAX_PROBLEMS_PER_FILE, partitionProblems } from "../src/view/panels/problemsModel";
import { flush } from "solid-js";
import { session } from "./viewWithFakeServer";

const { closedFiles, refreshClosedProblems } = await import("../src/view/closedProblems");

const at = (line: number, severity = 2) => ({ range: { start: { line, character: 1 }, end: { line, character: 4 } }, severity, code: "unknown_procedure", message: `line ${line}` });
const item = (name: string, ...lines: number[]) => ({ uri: `file:///ws/src/${name}.ssl`, diagnostics: lines.map((line) => at(line)) });
const found = () => (flush(), closedFiles()).map(({ uri, list }) => `${uri.split("/").at(-1)} ${list.map((d) => `${d.line}:${d.column}`).join(" ")}`);

describe("[REQ-21] the look at the files that are not open", () => {
	const spy = spyOn(session, "request");
	afterEach(() => spy.mockReset());
	afterAll(() => spy.mockRestore());
	const answers = (...parts: object[]) => {
		const cursors: unknown[] = [];
		spy.mockImplementation((async (_method: string, params: any) => (cursors.push(params.cursor), parts.shift())) as any);
		return cursors;
	};

	test("asks part after part, and waits while the server still reads the files", async () => {
		const cursors = answers({ items: [], indexing: true }, { items: [item("Level", 2)], next: "one" }, { items: [], indexing: true, next: "one" }, { items: [item("Week", 0, 4)] });
		expect(await refreshClosedProblems(1)).toBe(true);
		expect(cursors).toEqual([undefined, undefined, "one", "one"]);
		expect(found()).toEqual(["Level.ssl 3:2", "Week.ssl 1:2 5:2"]);
	});
	test("one that a newer look replaces asks for nothing more, and shows nothing", async () => {
		let give: (part: object) => void = () => {};
		let count = 0;
		spy.mockImplementation((() => (count++ ? Promise.resolve({ items: [item("New", 1)] }) : new Promise((done) => (give = done)))) as any);
		const old = refreshClosedProblems(1);
		expect(await refreshClosedProblems(1)).toBe(true);
		give({ items: [item("Old", 1)], next: "more" });
		expect(await old).toBe(false);
		expect(count).toBe(2);
		expect(found()).toEqual(["New.ssl 2:2"]);
	});
	test("no answer leaves what was found", async () => {
		answers({ items: [item("Level", 2)] });
		await refreshClosedProblems(1);
		spy.mockImplementation((async () => Promise.reject(new Error("gone"))) as any);
		expect(await refreshClosedProblems(1)).toBe(false);
		expect(found()).toEqual(["Level.ssl 3:2"]);
	});
});

describe("[REQ-21] the list of them", () => {
	const file = (name: string, count: number, severity: 1 | 2 = 2) => {
		const uri = `file:///ws/${name}`;
		return { uri, path: `/ws/${name}`, canonPath: `/ws/${name}`, list: Array.from({ length: count }, (_, i): Diagnostic => ({ uri, line: i + 1, column: 1, endLine: i + 1, endColumn: 2, severity, message: "m" })) };
	};
	const name = (g: { path: string }) => g.path.slice(4);

	test("is worst first, and draws whole files up to a number of findings, and always one", () => {
		const { files, tally } = closedProblems([file("a.ssl", 3), file("b.ssl", 1, 1), file("c.ssl", 2), file("d.ssl", 0)], name);
		expect(files.map(name)).toEqual(["b.ssl", "a.ssl", "c.ssl"]);
		expect(tally).toEqual({ errors: 1, warnings: 5, other: 0, total: 6 });
		expect(firstFiles(files, 4).map(name)).toEqual(["b.ssl", "a.ssl"]);
		expect(firstFiles(files, 6)).toHaveLength(3);
		expect(firstFiles(files, 0).map(name)).toEqual(["b.ssl"]);
		// Of one file no more than that many are drawn, and no more count.
		const long = closedProblems([file("long.ssl", MAX_PROBLEMS_PER_FILE * 3), file("short.ssl", 1)], name).files;
		expect(firstFiles(long, MAX_PROBLEMS_PER_FILE + 1)).toHaveLength(2);
	});
	test("comes after the open files in the table, and is left out with only the active file shown", () => {
		const partition = partitionProblems({ entries: [file("open.ssl", 1), file("front.ssl", 1)], activePath: "/ws/front.ssl", activeCanonPath: "/ws/front.ssl", openCanonPaths: new Set(), displayPath: name });
		const rows = (activeOnly: boolean) => buildProblemTableRows(partition, { activeOnly, displayPath: name, fileName: name, sort: { key: "priority", dir: "asc" }, closedFiles: closedProblems([file("closed.ssl", 1, 1)], name).files }).map((row) => `${row.relPath}${row.isClosed ? " closed" : ""}`);
		expect(rows(false)).toEqual(["front.ssl", "open.ssl", "closed.ssl closed"]);
		expect(rows(true)).toEqual(["front.ssl"]);
	});
});
