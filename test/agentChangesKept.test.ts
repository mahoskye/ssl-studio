// The list of what the agent changed: what is called a new problem in it, and that it holds together where the same
// project is open in two tabs of the browser (src/view/agent/editorTools.ts). The real view, against a backend and a
// store of the browser's that are functions here.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush, snapshot } from "solid-js";
import { connectTestRpc, disconnectTestRpc, documents, files, first, making, openFile, resetAll, setState, sleep, state } from "./viewWithFakeServer";

const { changes, followStoredChanges, keepChanges, mark, newProblems, restoreChanges, runEditorTool, setChanges } = await import("../src/view/agent/editorTools");
const { workspaceKey } = await import("../src/view/state");

/** The marks on the agent's lines are Monaco's, which these models are not: how many a model has. */
const marked = new Map<string, number>();
const plainModel = making.model;
beforeAll(async () => {
	making.model = (text, lang, uri) => Object.assign(plainModel(text, lang, uri), { deltaDecorations: (_: string[], next: unknown[]) => (marked.set(uri.fsPath, next.length), next.map((_, n) => `m${n}`)) });
	await connectTestRpc();
});
afterAll(async () => {
	making.model = plainModel;
	await disconnectTestRpc();
});
beforeEach(() => {
	resetAll();
	marked.clear();
	setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] } as any));
	setChanges((s) => void (s.list = []));
	flush();
});

describe("a problem is called new", () => {
	const open = async (path: string, text: string) => {
		files.disk.set(path, { text, mtime: 1 });
		await openFile(path, { keep: true });
		flush();
	};
	const edit = async (path: string, old_text: string, new_text: string) => {
		const { failed } = await runEditorTool({ name: "edit", args: { path, old_text, new_text } });
		expect(failed).toBeFalsy();
		// The check of a data file comes half a second after a change.
		await sleep(700);
		return newProblems(snapshot(changes).list[0]!).map((d) => d.code);
	};
	/** A reader of TOML that knows one fault. */
	const readsToml = () => (first.answers = (method, args) => (method === "tomlProblem" ? sleep(60).then(() => (String(args[0]).includes("= =") ? { message: "No value.", line: 2, column: 8 } : null)) : undefined));

	test("not where a data file had it before the agent, open or not", async () => {
		await open("/ws/config/gauges.json", '{\n  "zero": ,\n  "km": 3\n}\n');
		expect(await edit("config/gauges.json", '"km": 3', '"km": 4')).toEqual([]);
		keepChanges();
		readsToml();
		files.disk.set("/ws/config/gauges.toml", { text: "km = 3\nzero = = 5\n", mtime: 1 });
		expect(await edit("config/gauges.toml", "km = 3", "km = 4")).toEqual([]);
	});

	test("where the agent's edit brought it", async () => {
		await open("/ws/config/wells.json", '{\n  "zero": 5,\n  "km": 3\n}\n');
		expect(await edit("config/wells.json", '"km": 3', '"km": ')).toEqual(["json"]);
		keepChanges();
		readsToml();
		files.disk.set("/ws/config/wells.toml", { text: "km = 3\nzero = 5\n", mtime: 1 });
		expect(await edit("config/wells.toml", "zero = 5", "zero = = 5")).toEqual(["toml"]);
	});
});

describe("in two tabs of the browser", () => {
	const one = (name: string, size = 0) => ({ path: `/ws/src/${name}.ssl`, before: `a := 1;\n${"x".repeat(size)}`, after: `a := 2;\n${"x".repeat(size)}`, added: 1, removed: 1, saved: true as const });
	const listed = () => (flush(), changes.list.map((c) => c.path.replace(/^.*\//, "")));
	/** What this tab stores, and what it is told when another one has stored something. */
	const inTabs = async (work: (told: (stored: string | null) => void, stored: () => string | null) => Promise<void> | void) => {
		const { addEventListener, removeEventListener } = window;
		const key = `agent.changes.v1:${workspaceKey(snapshot(state).workspace)}`;
		let hears: (e: any) => void = () => {};
		Object.assign(window, { addEventListener: (type: string, told: any) => void (type === "storage" && (hears = told)), removeEventListener: () => {} });
		const stop = followStoredChanges();
		try {
			await work(
				(stored) => {
					if (stored === null) localStorage.removeItem(key);
					else localStorage.setItem(key, stored);
					hears({ key, newValue: stored });
				},
				() => localStorage.getItem(key),
			);
		} finally {
			stop();
			Object.assign(window, { addEventListener, removeEventListener });
			keepChanges();
		}
	};
	const many = () => Array.from({ length: 30 }, (_, n) => one(`Station${n}`, 20_000));

	test("a list too long to be stored is not replaced by the other tab's, whose own changes come beside it", async () => {
		await inTabs((told, stored) => {
			setChanges((s) => void (s.list = [...many(), one("Rain")]));
			flush();
			keepChanges(["/ws/src/Rain.ssl"]);
			expect(listed()).toHaveLength(30);
			told(JSON.stringify([one("Levels")]));
			expect(listed()).toEqual([...many().map((_, n) => `Station${n}.ssl`), "Levels.ssl"]);
			// The other one keeps its own: that says nothing of these.
			told(null);
			expect(listed()).toHaveLength(31);
			// Short enough again, it is stored and followed as ever.
			keepChanges(many().slice(1).map((c) => c.path));
			expect(JSON.parse(stored()!)).toHaveLength(2);
			told(JSON.stringify([one("Levels")]));
			expect(listed()).toEqual(["Levels.ssl"]);
		});
	});

	test("nor does the other tab lose its own by hearing that one was too long", async () => {
		let said: string | null = null;
		await inTabs((_, stored) => {
			setChanges((s) => void (s.list = [...many(), one("Rain")]));
			flush();
			keepChanges(["/ws/src/Rain.ssl"]);
			said = stored();
		});
		await inTabs((told) => {
			setChanges((s) => void (s.list = [one("Levels")]));
			flush();
			told(said);
			expect(listed()).toEqual(["Levels.ssl"]);
			// A third one stores its own list, which has nothing of this one's.
			told(JSON.stringify([one("Snow")]));
			expect(listed()).toEqual(["Levels.ssl", "Snow.ssl"]);
			// Nothing comes back from it after a reload.
			setChanges((s) => void (s.list = []));
			flush();
			told(said);
			restoreChanges();
			expect(listed()).toEqual([]);
		});
	});

	test("the marks on the agent's lines go with what the other tab keeps", async () => {
		files.disk.set("/ws/src/Levels.ssl", { text: "a := 2;\n", mtime: 1 });
		await openFile("/ws/src/Levels.ssl", { keep: true });
		flush();
		const path = documents.get("/ws/src/Levels.ssl")!.model.uri.fsPath;
		await inTabs((told) => {
			told(JSON.stringify([one("Levels")]));
			mark("/ws/src/Levels.ssl", snapshot(changes).list[0]);
			expect(marked.get(path)).toBe(1);
			told(null);
			expect(listed()).toEqual([]);
			expect(marked.get(path)).toBe(0);
		});
	});
});
