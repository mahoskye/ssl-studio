// What a long script and a large project must not do: hold the window, or give another answer on another disk.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { WorkspaceFiles } from "../src/bun/workspace";
import { assembleDeploymentRunbook } from "../src/shared/docExport";
import { byName } from "../src/shared/nameOrder";
import { nodePlaces, procedureGroups, type Node } from "../src/view/blocks/model";
import { choices } from "../src/view/graph/model";
import { buildGitFileTree } from "../src/view/panels/gitTree";
import { sortProjectProblemFiles } from "../src/view/panels/problemsModel";
import { buildSearchTree } from "../src/view/panels/searchLines";

let root: string;
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "ssl-studio-long-"));
	for (const n of [83, 98, 9, 10, 2, 41, 77, 5, 60, 31]) writeFileSync(join(root, `Export${n}.ssl`), "nFound := 1;\n");
	mkdirSync(join(root, "Audit"));
	writeFileSync(join(root, "Audit", "Last.ssl"), "nFound := 1;\n");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const node = (kind: Node["kind"], start: number, children: Node[] = [], more: Partial<Node> = {}): Node => ({ kind, key: `${kind}:${start}`, start, end: children.at(-1)?.end ?? start, children, ...more }) as Node;

test("search lists files by name, whatever order the disk gives them in", async () => {
	const hits = await new WorkspaceFiles(root).search("nFound", {} as any);
	expect(hits.map((h) => basename(h.path))).toEqual(["Last.ssl", ...[2, 5, 9, 10, 31, 41, 60, 77, 83, 98].map((n) => `Export${n}.ssl`)]);
});

test("files and scripts are listed as one counts, whatever their capitals, in every list of them", () => {
	const mixed = ["Export10.ssl", "export2.ssl", "Export98.ssl", "Export9.ssl", "Export1.ssl"];
	const counted = ["Export1.ssl", "export2.ssl", "Export9.ssl", "Export10.ssl", "Export98.ssl"];
	expect([...mixed].sort(byName)).toEqual(counted);
	expect(["2.10.0", "2.9.0", "2.9", "WAT-1000", "WAT-99"].sort(byName)).toEqual(["2.9", "2.9.0", "2.10.0", "WAT-99", "WAT-1000"]);
	// Two that are alike to a reader are in the same order whichever comes first.
	expect([["a.ssl", "A.ssl"].sort(byName), ["A.ssl", "a.ssl"].sort(byName)]).toEqual([["A.ssl", "a.ssl"], ["A.ssl", "a.ssl"]]);

	// The Explorer, with its folders first.
	expect(new WorkspaceFiles(root).list(root).map((each) => each.name)).toEqual(["Audit", ...[2, 5, 9, 10, 31, 41, 60, 77, 83, 98].map((n) => `Export${n}.ssl`)]);
	// Source Control as a tree, beside the folders and in one.
	const names = (nodes: readonly { name: string; children?: unknown }[]): string[] => nodes.flatMap((each) => [each.name, ...names((each.children as typeof nodes) ?? [])]);
	const inFolders = (folder: string) => mixed.map((name) => `${folder}${name}`);
	expect(names(buildGitFileTree([...inFolders("v10/"), ...inFolders("v9/"), ...mixed].map((relPath) => ({ relPath, file: { path: relPath } as any })), "changes"))).toEqual(["v9", ...counted, "v10", ...counted, ...counted]);
	// What Search found, likewise.
	expect(names(buildSearchTree([...inFolders("v10/"), ...inFolders("v9/"), ...mixed].map((relPath) => ({ relPath, path: relPath, lines: [], matchCount: 1 }) as any)))).toEqual(["v9", ...counted, "v10", ...counted, ...counted]);
	// The files of the Problems, and its table sorted by file.
	const tally = { errors: 1, warnings: 0, infos: 0, total: 1 } as any;
	expect(sortProjectProblemFiles(mixed.map((name) => ({ canonPath: name, tally }) as any), new Set(), (each) => each.canonPath).map((each) => each.canonPath)).toEqual(counted);
	// The scripts of a release, in its runbook.
	const runbook = assembleDeploymentRunbook({ scripts: mixed.map((ref) => ({ ref, kind: "script", ticket: "" })) });
	expect([...runbook.matchAll(/`(Export\d+\.ssl)`/gi)].map(([, name]) => name!).filter((name, i, all) => all.indexOf(name) === i)).toEqual(counted);
	// The scripts and procedures to choose from in the call graph.
	expect(choices({ nodes: mixed.map((name) => ({ id: name, name, path: name, kind: "procedure" }) as any) }, (path) => path).map((each) => each.name)).toEqual(counted);
});

test("the place of every node of a long script is found in one walk", () => {
	let read = 0;
	const counted = (n: Node): Node => {
		const { children } = n;
		return Object.defineProperty(n, "children", { get: () => (read++, children) });
	};
	const all: Node[] = [];
	const keep = (n: Node) => (all.push(n), counted(n));
	const top: Node[] = [];
	for (let i = 0; i < 2000; i++) {
		const line = i * 10 + 1;
		top.push(keep(node("comment", line, [], { doc: true })), keep(node("blank", line + 1)), keep(node("procedure", line + 2, [keep(node("block", line + 3, [keep(node("text", line + 4))]))], { name: `Step${i}` })));
	}
	const tree = counted(node("file", 1, top));
	const places = nodePlaces(tree);
	expect(places.size).toBe(all.length);
	// Each node's children are looked at a few times, not once for each other node.
	expect(read).toBeLessThan(all.length * 4);
	const [doc, blank, proc] = top.slice(30, 33) as [Node, Node, Node];
	expect([places.get(doc)?.owner, places.get(blank)?.owner, places.get(proc)?.owner]).toEqual([proc, proc, null]);
	expect(places.get(doc)?.group).toEqual(procedureGroups([doc, blank, proc])[0]!);
	expect(places.get(proc.children[0]!.children[0]!)?.parent).toBe(proc.children[0]!);
});
