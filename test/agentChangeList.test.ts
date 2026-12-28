// The list of what the agent changed, as it is drawn: what each row and each of its buttons is called, and which files
// are in it. Drawn without a page: `__sslCaptureJsx` gives the elements as they are made.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import { connectTestRpc, disconnectTestRpc, files, first, resetAll, setState, until } from "./viewWithFakeServer";

const { ChangedFiles } = await import("../src/view/agent/ChangedFiles");
const { changes, setChanges } = await import("../src/view/agent/editorTools");
const { useAgentOutOfSight } = await import("../src/view/agent/outOfSight");
const { refreshGit } = await import("../src/view/git");

let dispose = () => {};
beforeAll(connectTestRpc);
afterAll(disconnectTestRpc);
beforeEach(() => {
	resetAll();
	setState((s) => void (s.workspace = { root: "/ws/snowline", name: "snowline", folders: [{ path: "/ws/snowline", name: "snowline", primary: true }, { path: "/ws/base", name: "base" }] }));
	setChanges((s) => void (s.list = []));
	flush();
});
afterEach(() => {
	dispose();
	dispose = () => {};
	setChanges((s) => void (s.list = []));
	flush();
});

/** The words of an element and of all in it. */
const words = (node: any): string => (Array.isArray(node) ? node.map(words).join("") : typeof node === "string" || typeof node === "number" ? String(node) : node?.props ? ("when" in node.props ? (node.props.when ? words(typeof node.props.children === "function" ? node.props.children(() => node.props.when) : node.props.children) : "") : words(node.props.children)) : "");
/** What is drawn now, for as long as it takes to look at it. */
const drawn = <T>(look: (all: (type: string) => any[], within: (node: any, type: string) => any[]) => T): T => {
	const g = globalThis as any;
	g.__sslCaptureJsx = true;
	try {
		return createRoot((end) => {
			const page: any = ChangedFiles({ leave: () => {} });
			const all = (node: any, type: string): any[] => (Array.isArray(node) ? node.flatMap((one) => all(one, type)) : !node?.props ? [] : node.type === type ? [node] : Array.isArray(node.props.each) ? node.props.each.flatMap((item: unknown) => all(node.props.children(item, () => 0), type)) : "when" in node.props && !node.props.when ? [] : typeof node.props.children === "function" ? [] : all(node.props.children, type));
			const found = look((type) => all(page, type), all);
			end();
			return found;
		});
	} finally {
		delete g.__sslCaptureJsx;
	}
};
/** The rows: the name with its folder, and what the buttons are called for who cannot see them. */
const rows = () => drawn((all, within) => all("li").map((row) => ({ said: words(within(row, "button")[0]), labels: within(row, "button").slice(-2).map((button) => button.props["aria-label"]) })));
const change = (path: string, before: string | null = "x") => ({ path, before, after: "x\ny", added: 1, removed: 0 });

describe("the list of what the agent changed", () => {
	test("each file stands with its folder, and its buttons are named after the whole of it", () => {
		setChanges((s) => void (s.list = [change("/ws/snowline/README.md"), change("/ws/snowline/docs/specs/README.md"), change("/ws/base/README.md"), change("/ws/base/docs/specs/README.md")]));
		flush();
		expect(rows()).toEqual([
			{ said: "README.md snowline", labels: ["Keep the change in snowline/README.md", "Undo the change in snowline/README.md"] },
			{ said: "README.md docs/specs", labels: ["Keep the change in snowline/docs/specs/README.md", "Undo the change in snowline/docs/specs/README.md"] },
			{ said: "README.md base", labels: ["Keep the change in base/README.md", "Undo the change in base/README.md"] },
			{ said: "README.md base/docs/specs", labels: ["Keep the change in base/docs/specs/README.md", "Undo the change in base/docs/specs/README.md"] },
		]);
		setState((s) => void (s.workspace = { root: "/ws/snowline", name: "snowline", folders: [{ path: "/ws/snowline", name: "snowline", primary: true }] }));
		setChanges((s) => void (s.list = [change("/ws/snowline/README.md"), change("/ws/snowline/docs/specs/README.md")]));
		flush();
		expect(rows().map((row) => row.said)).toEqual(["README.md snowline", "README.md docs/specs"]);
	});

	test("a file the agent made and somebody threw away is not in it, nor asked for again, and stands there when it comes back", async () => {
		const made = "/ws/snowline/docs/notes.md";
		const read: string[] = [];
		first.answers = (method, args) => {
			if (method === "gitRepos") return [{ root: "/ws/snowline", name: "snowline", folderRoots: ["/ws/snowline"], status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] } }];
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((path) => files.disk.has(path)).map((path) => [path, 3]));
			if (method === "gitBase") return null;
			if (method === "read") read.push(args[0] as string);
			return undefined;
		};
		files.disk.set(made, { text: "x\ny", mtime: 1 });
		files.disk.set("/ws/snowline/a.ssl", { text: "x\ny", mtime: 1 });
		createRoot((end) => ((dispose = end), useAgentOutOfSight()));
		setChanges((s) => void (s.list = [change(made, null), change("/ws/snowline/a.ssl")]));
		flush();
		const named = () => (flush(), rows().map((row) => row.said));
		await refreshGit();
		await until(() => read.includes(made));
		expect(named()).toEqual(["notes.md docs", "a.ssl snowline"]);
		files.disk.delete(made);
		await refreshGit();
		await until(() => named().length === 1);
		expect(named()).toEqual(["a.ssl snowline"]);
		// What is kept of it stays (a stash gives it back), and nothing goes on asking for its text.
		expect(snapshot(changes).list).toHaveLength(2);
		read.length = 0;
		await refreshGit();
		await until(() => read.length > 0);
		expect(read).not.toContain(made);
		files.disk.set(made, { text: "x\ny", mtime: 2 });
		await refreshGit();
		await until(() => named().length === 2);

		// The two buttons for all are for those that are listed: who does not see a file has decided nothing about it.
		files.disk.delete(made);
		files.disk.set("/ws/snowline/b.ssl", { text: "x\ny", mtime: 1 });
		setChanges((s) => void s.list.push(change("/ws/snowline/b.ssl")));
		await refreshGit();
		await until(() => !named().includes("notes.md docs"));
		expect(named()).toEqual(["a.ssl snowline", "b.ssl snowline"]);
		const g = globalThis as any;
		const page = g.document;
		g.document = { activeElement: {} };
		try {
			drawn((all) => all("button").find((button) => button.props.title === "Keep every change")!).props.onClick();
			await until(() => (flush(), snapshot(changes).list.length < 3));
			expect(snapshot(changes).list.map((one) => one.path)).toEqual([made]);
		} finally {
			g.document = page;
		}
	});
});
