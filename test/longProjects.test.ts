// What a long script and a large project must not do: hold the window, or give another answer on another disk.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { WorkspaceFiles } from "../src/bun/workspace";
import { nodePlaces, procedureGroups, type Node } from "../src/view/blocks/model";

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
