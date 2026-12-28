// The list of what the agent changed, as it is drawn: what each row and each of its buttons is called, and which files
// are in it. Drawn without a page: `__sslCaptureJsx` gives the elements as they are made.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush, snapshot } from "solid-js";
import type { AgentChange } from "../src/view/agent/editorTools";
import { answered, connectTestRpc, disconnectTestRpc, files, first, making, openFile, resetAll, setState, state, until } from "./viewWithFakeServer";

const { ChangedFiles } = await import("../src/view/agent/ChangedFiles");
const { changes, setChanges } = await import("../src/view/agent/editorTools");
const { useAgentOutOfSight } = await import("../src/view/agent/outOfSight");
const { agent, setAgent } = await import("../src/view/agent/store");
const { refreshGit } = await import("../src/view/git");

let dispose = () => {};
const plainModel = making.model;
beforeAll(async () => {
	making.model = (text, language, uri) => Object.assign(plainModel(text, language, uri), { deltaDecorations: () => [] });
	await connectTestRpc();
});
afterAll(async () => {
	making.model = plainModel;
	await disconnectTestRpc();
});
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
			const all = (node: any, type: string): any[] => (Array.isArray(node) ? node.flatMap((one) => all(one, type)) : !node?.props ? [] : node.type === type ? [node] : node.type?.name === "Counts" ? all(node.type(node.props), type) : Array.isArray(node.props.each) ? node.props.each.flatMap((item: unknown) => all(node.props.children(item, () => 0), type)) : "when" in node.props && !node.props.when ? [] : typeof node.props.children === "function" ? [] : all(node.props.children, type));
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
const change = (path: string, before: string | null = "x"): AgentChange => ({ path, before, after: "x\ny", added: 1, removed: 0 });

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

	const made = "/ws/snowline/docs/notes.md";
	/** What the backend was asked to read, and the files that git was asked about: the last of the list, and it has been gone through. */
	const [read, looked, versions]: string[][] = [[], [], []];
	beforeEach(() => {
		read.length = looked.length = versions.length = 0;
		first.answers = (method, args) => {
			if (method === "gitRepos") return [{ root: "/ws/snowline", name: "snowline", folderRoots: ["/ws/snowline"], status: { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] } }];
			if (method === "sizes") return Object.fromEntries((args[0] as string[]).filter((path) => files.disk.has(path)).map((path) => [path, 3]));
			if (method === "gitBase") return looked.push(args[0] as string), null;
			if (method === "read") read.push(args[0] as string);
			if (method === "historyKeep") versions.push(args[0] as string);
			return undefined;
		};
	});
	/** Files as the agent left them. */
	const put = (...paths: string[]) => paths.forEach((path) => files.disk.set(path, { text: "x\ny", mtime: 1 }));
	const named = () => (flush(), rows().map((row) => row.said));
	const listed = () => snapshot(changes).list.map((one) => one.path);
	/** Asks git again, and waits until the list has been gone through up to this file, its last. */
	const look = async (last: string) => {
		looked.length = 0;
		await refreshGit();
		await until(() => (flush(), looked.includes(last)));
	};
	/** The window with these changes in its list. What it knew of the files of another test it has forgotten: they were not in the list once. */
	const watch = async (...list: ReturnType<typeof change>[]) => {
		const other = "/ws/snowline/start.ssl";
		createRoot((end) => ((dispose = end), useAgentOutOfSight()));
		for (const these of [[change(other)], list]) {
			setChanges((s) => void (s.list = these));
			flush();
			if (these !== list) await look(other);
		}
		read.length = looked.length = 0;
		await refreshGit();
	};
	/** Presses the button for all, as somebody whose keyboard is elsewhere. */
	const forAll = async (title: string, done: () => boolean) => {
		const g = globalThis as any;
		const page = g.document;
		g.document = { activeElement: {} };
		try {
			drawn((all) => all("button").find((button) => button.props.title === title)!).props.onClick();
			await until(() => (flush(), done()));
		} finally {
			g.document = page;
		}
	};

	test("a file the agent made and somebody threw away is not in it, nor asked for again, and stands there when it comes back", async () => {
		put(made, "/ws/snowline/a.ssl");
		await watch(change(made, null), change("/ws/snowline/a.ssl"));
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
		await forAll("Keep every change", () => listed().length < 3);
		expect(listed()).toEqual([made]);
	});

	test("Undo for all puts back the files that are listed, and says nothing of one that is gone", async () => {
		const [a, b] = ["/ws/snowline/a.ssl", "/ws/snowline/b.ssl"];
		put(a, b);
		await watch(change(a), change(made, null), change(b));
		await until(() => named().length === 2);
		await look(b);
		setState((s) => void (s.notices = []));
		await forAll("Put every file back as it was", () => listed().length < 2);
		expect(listed()).toEqual([made]);
		expect([...files.disk].map(([path, { text }]) => [path, text])).toEqual([[a, "x"], [b, "x"]]);
		expect(snapshot(state).notices.map((notice) => notice.text)).toEqual(["a.ssl and b.ssl are as before the agent."]);
	});

	test("a file that was there before the agent stays in it when it is gone, and so does a new one that is still open", async () => {
		const [changed, empty, last] = ["/ws/snowline/a.ssl", "/ws/snowline/docs/pits.md", "/ws/snowline/b.ssl"];
		put(changed, empty, made, last);
		await openFile(made, { keep: true });
		await watch(change(changed), change(empty, ""), change(made, null), change(last));
		for (const path of [changed, empty, made]) files.disk.delete(path);
		await look(last);
		expect(named()).toEqual(["a.ssl snowline", "pits.md docs", "notes.md docs", "b.ssl snowline"]);
	});

	test("its head counts the files that are listed and their lines, and with none of them there it is not drawn", async () => {
		/** What the head says: how many files, and how many lines came and went. */
		const head = () => (flush(), drawn((all) => [all("section").length, all("strong").map(words), all("span").filter((one) => one.props.class === "agent-change-counts").map((one) => one.props["aria-label"])[0]]));
		const [one, two] = ["/ws/snowline/a.md", "/ws/snowline/b.md"];
		put(made, one, two);
		await watch({ ...change(made, null), added: 40 }, { ...change(one, null), added: 3 }, { ...change(two, null), added: 5, removed: 1 });
		await look(two);
		expect(head()).toEqual([1, ["3 files changed"], "48 lines added, 1 removed"]);
		files.disk.delete(made);
		await look(two);
		expect(head()).toEqual([1, ["2 files changed"], "8 lines added, 1 removed"]);
		// One alone needs no head: its own Keep is the one that Enter would be for.
		const ownKeep = () => drawn((all, within) => all("li").map((row) => within(row, "button").at(-2).props.class.primary));
		expect(ownKeep()).toEqual([false, false]);
		files.disk.delete(one);
		await look(two);
		expect([head(), ownKeep()]).toEqual([[1, [], "5 lines added, 1 removed"], [true]]);
		files.disk.delete(two);
		await refreshGit();
		await until(() => named().length === 0);
		expect([head(), listed()]).toEqual([[0, [], undefined], [made, one, two]]);
	});

	test("a new file comes back into it with a stash, whatever the person had made of it, and however late it was seen", async () => {
		const last = "/ws/snowline/b.ssl";
		put(made, last);
		await watch(change(made, null), change(last));
		await look(last);
		expect(named()).toEqual(["notes.md docs", "b.ssl snowline"]);
		// Written anew from its first line to its last and put aside at once: it was never looked at with that text.
		files.disk.delete(made);
		await look(last);
		expect([named(), listed()]).toEqual([["b.ssl snowline"], [made, last]]);
		files.disk.set(made, { text: "# Snow courses\r\n\r\nMeasured in April.\r\n", mtime: 3 });
		await look(last);
		await look(last);
		expect([named(), listed(), versions]).toEqual([["notes.md docs", "b.ssl snowline"], [made, last], []]);
	});

	test("a file that is made here by hand where one of the agent's was thrown away is their own, and one made where the agent's still is changes nothing", async () => {
		const [document, there, last] = ["/ws/snowline/docs/wells.md", "/ws/snowline/docs/pits.md", "/ws/snowline/b.ssl"];
		put(made, document, there, last);
		await watch(change(made, null), change(document, null), change(there, null), change(last));
		await look(last);
		for (const path of [made, document]) files.disk.delete(path);
		await look(last);
		expect(named()).toEqual(["pits.md docs", "b.ssl snowline"]);
		// A new document with a text to begin with, and "New file" in the Explorer.
		const { explorerNewFile, explorerPrompts } = await import("../src/view/panels/Explorer");
		const { createFileWithText } = await import("../src/view/project");
		expect(await createFileWithText(document, "# Wells\n")).toBe(true);
		expect(listed()).toEqual([made, there, last]);
		const ask = explorerPrompts.ask;
		explorerPrompts.ask = async () => "docs/notes.md";
		try {
			await explorerNewFile();
		} finally {
			explorerPrompts.ask = ask;
		}
		expect(listed()).toEqual([there, last]);
		// The agent's is there: another program would have to make this one, and what the agent did is still to be decided.
		await createFileWithText(there, "# Pits\n");
		await look(last);
		// Nothing was decided about the agent's change, so it leaves no version.
		expect([named(), listed(), versions]).toEqual([["pits.md docs", "b.ssl snowline"], [there, last], []]);
	});

	test("a file the agent begins to write anew where its own was thrown away stays its own", async () => {
		const last = "/ws/snowline/b.ssl";
		put(made, last);
		await watch(change(made, null), change(last));
		await look(last);
		files.disk.delete(made);
		await look(last);
		expect(named()).toEqual(["b.ssl snowline"]);
		// The agent has begun when the half-written file is looked at.
		files.disk.set(made, { text: "z", mtime: 2 });
		const answers = first.answers;
		first.answers = (method, args) => {
			if (method === "read" && args[0] === made) setAgent((s) => void (s.busy = true));
			return answers(method, args);
		};
		read.length = 0;
		await refreshGit();
		await until(() => (flush(), snapshot(agent).busy));
		await answered();
		flush();
		expect(listed()).toEqual([made, last]);
		files.disk.set(made, { text: "z\nx", mtime: 3 });
		setChanges((s) => void (s.list[0]!.after = "z\nx"));
		first.answers = answers;
		looked.length = 0;
		setAgent((s) => void (s.busy = false));
		await until(() => (flush(), looked.includes(last)));
		expect(named()).toEqual(["notes.md docs", "b.ssl snowline"]);
	});
});
