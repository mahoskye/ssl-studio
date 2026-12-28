// A script is called by a text, "Category.Script": when its file gets another name or folder, nothing is wrong with the
// calls until they run. What the app says of it then, and the search it has ready.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush } from "solid-js";
import { begunNames, callsLeft } from "../src/shared/callPath";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";
import { replaceIn, SEARCH_LIMIT, searchPattern } from "../src/shared/searchPattern";
import { connectTestRpc, dirty, disconnectTestRpc, documents, files, first, openChanged, pushed, resetAll, session, setState, state, textOf, typeInto, until } from "./viewWithFakeServer";

const { followRename } = await import("../src/view/projectDocs");

describe("the calls a renamed script leaves behind", () => {
	const after = (text: string, moved: Parameters<typeof callsLeft>[0]) => {
		const { query, regex, replacement } = callsLeft(moved)!;
		return replaceIn(text, query, replacement!, { regex, wholeWord: true });
	};

	test("are found by the whole name, in any case, and get the new one", () => {
		const text = 'ExecFunction("Invoices.PriceCalc.PriceOf", {}); ExecFunction("invoices.pricecalc", {}); ExecFunction("Invoices.PriceCalcOld", {});';
		expect(after(text, [{ from: "Invoices.PriceCalc", to: "Pricing.PriceRule" }])).toEqual({
			text: 'ExecFunction("Pricing.PriceRule.PriceOf", {}); ExecFunction("Pricing.PriceRule", {}); ExecFunction("Invoices.PriceCalcOld", {});',
			count: 2,
		});
	});

	test("of a whole category are one search, and other names of it are left alone", () => {
		const moved = ["PriceCalc", "Ledger"].map((name) => ({ from: `Invoices.${name}`, to: `Billing.${name}` }));
		expect(after('"Invoices.PriceCalc.Of" "Invoices.Ledger" "Invoices.Other"', moved)).toEqual({ text: '"Billing.PriceCalc.Of" "Billing.Ledger" "Invoices.Other"', count: 2 });
	});

	test("are only shown where no one name is right for all, and are none where the call stays as it was", () => {
		expect(callsLeft([{ from: "A.One", to: "B.One" }, { from: "A.Two", to: "C.Two" }])).toEqual({ query: "A\\.One|A\\.Two", regex: true });
		expect(callsLeft([{ from: "A.One", to: "A.ONE" }])).toBeNull();
		// A file in no folder has no category, and no other script calls it by one.
		expect(callsLeft([{ from: "One", to: "Two" }])).toBeNull();
		expect(callsLeft([])).toBeNull();
	});
});

describe("after a rename in the Explorer", () => {
	beforeAll(connectTestRpc);
	afterAll(disconnectTestRpc);
	beforeEach(() => {
		resetAll();
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
			s.project = { code: "src" } as any;
			s.notices = [];
		});
		flush();
	});
	const searched: unknown[][] = [];
	/** The files with a text that ends behind a category. */
	let begun: string[] = [];
	const found = (...paths: string[]) => {
		searched.length = 0;
		first.answers = (method, args) => {
			if (method === "search" && String(args[0]).startsWith("\\b")) return begun.map((path) => ({ path, line: 1, column: 1, length: 1, text: "" }));
			if (method === "search") return searched.push(args), paths.map((path) => ({ path, line: 1, column: 1, length: 1, text: "" }));
			if (method === "docs" || method === "linksTo" || method === "namesIn") return [];
			if (method === "files") return ["/ws/src/Billing/PriceCalc.ssl", "/ws/src/Billing/Ledger.ssl", "/ws/src/Billing/Notes.md", "/ws/src/Other/A.ssl"];
			return undefined;
		};
	};
	const said = () => (flush(), state.notices.map((notice) => notice.text));

	test("it says in how many files the old name still stands, and Search opens with both names", async () => {
		found("/ws/src/A/One.ssl", "/ws/src/A/One.ssl", "/ws/docs/plan.md");
		await followRename("/ws/src/Invoices/PriceCalc.ssl", "/ws/src/Pricing/PriceRule.ssl", []);
		expect(searched).toEqual([["Invoices.PriceCalc", { regex: false, wholeWord: true }]]);
		expect(said()).toEqual(["“Invoices.PriceCalc” is still written in 2 files. It is “Pricing.PriceRule” now."]);
		expect(state.notices[0]!.action?.label).toBe("Replace…");
	});

	test("a folder that is a category is all of its scripts, and no documents", async () => {
		found("/ws/src/A/One.ssl");
		await followRename("/ws/src/Invoices", "/ws/src/Billing", []);
		expect(searched).toEqual([["Invoices\\.(PriceCalc|Ledger)", { regex: true, wholeWord: true }]]);
		expect(said()).toEqual(["The old names are still written in One.ssl."]);
	});

	test("a name that is put together when the script runs is told of, and nothing is put in its place", async () => {
		const word = searchPattern(begunNames(["Invoices"]), { regex: true });
		const ends = (text: string) => text.match(word)?.length ?? 0;
		expect(['"Invoices." + sKind + "Calc"', "'invoices.'", "[Invoices.]", '"Invoices.PriceCalc"', '"MyInvoices."', "Invoices. Then"].map(ends)).toEqual([1, 1, 1, 0, 0, 0]);
		begun = ["/ws/src/A/One.ssl", "/ws/src/A/One.ssl", "/ws/docs/plan.md"];
		found("/ws/src/A/Two.ssl");
		await followRename("/ws/src/Invoices", "/ws/src/Billing", []);
		expect(said()).toEqual(["“Invoices.” is the beginning of a text in One.ssl. A name put together there does not follow the rename.", "The old names are still written in Two.ssl."]);
		expect(state.notices.map((notice) => notice.action?.label)).toEqual(["Show", "Replace…"]);
		// The category is still there as long as one script is in it.
		setState((s) => void (s.notices = []));
		await followRename("/ws/src/Billing/Prices.ssl", "/ws/src/Pricing/Prices.ssl", []);
		expect(said()).toEqual(["“Billing.Prices” is still written in Two.ssl. It is “Pricing.Prices” now."]);
		begun = [];
	});

	test("there is nothing to replace where the file is no code any more, or another one still goes by the name", async () => {
		found("/ws/src/A/One.ssl");
		await followRename("/ws/src/Invoices/PriceCalc.ssl", "/ws/src/Invoices/PriceCalc.ssl.bak", []);
		expect(said()).toEqual(["“Invoices.PriceCalc” is still written in One.ssl."]);
		expect(state.notices[0]!.action?.label).toBe("Show");
		setState((s) => void (s.notices = []));
		found("/ws/src/A/One.ssl");
		const { answers } = first;
		first.answers = (method, args) => (method === "files" ? ["/ws/src/Invoices/PriceCalc.ssl", "/ws/src/Invoices/OpenPrices.ds"] : answers!(method, args));
		await followRename("/ws/src/Invoices/PriceCalc.ds", "/ws/src/Invoices/OpenPrices.ds", []);
		expect(said()).toEqual(["“Invoices.PriceCalc” is still written in One.ssl. PriceCalc.ssl goes by it too."]);
		expect(state.notices[0]!.action?.label).toBe("Show");
	});

	test("where the search gives no more, it says that there may be", async () => {
		found(...Array.from({ length: SEARCH_LIMIT }, (_, i) => `/ws/src/A/${i % 2 ? "One" : "Two"}.ssl`));
		await followRename("/ws/src/Invoices/PriceCalc.ssl", "/ws/src/Pricing/PriceRule.ssl", []);
		expect(said()).toEqual(["“Invoices.PriceCalc” is still written in at least 2 files. It is “Pricing.PriceRule” now."]);
	});

	test("a text that is not saved counts as it is on screen", async () => {
		await openChanged("/ws/src/A/One.ssl");
		// On the disk it has the name, and on screen no more; and the other way round.
		found("/ws/src/A/One.ssl");
		await followRename("/ws/src/Invoices/PriceCalc.ssl", "/ws/src/Pricing/PriceRule.ssl", []);
		expect(said().filter((text) => text.includes("still written"))).toEqual([]);
		typeInto("/ws/src/A/One.ssl", '"Invoices.PriceCalc" ');
		found();
		await followRename("/ws/src/Invoices/PriceCalc.ssl", "/ws/src/Pricing/PriceRule.ssl", []);
		expect(said().filter((text) => text.includes("still written"))).toHaveLength(1);
	});

	test("a category with a dot is gone by its whole name, though another one begins as it does", async () => {
		const texts: Record<string, string> = {
			"/ws/src/Main/Desk.ssl": 'x := ExecFunction("Rain.Days." + sKind, {});',
			"/ws/src/Main/Late.ssl": 'x := ExecFunction("Rain." + sKind, {});\nx := ExecFunction("Snow.Days." + sKind, {});\nx := ExecFunction("Rain_Days." + sKind, {});',
			"/ws/docs/plan.md": 'It runs "Rain.Days." and what is asked for.',
		};
		first.answers = (method, args) => {
			if (method === "files") return ["/ws/src/Rain.Daily/DaySum.ssl", "/ws/src/Rain.Daily/DayList.ds", "/ws/src/Rain/Gauge.ssl", ...Object.keys(texts)];
			if (method === "docs" || method === "linksTo" || method === "namesIn") return [];
			if (method !== "search") return undefined;
			const word = searchPattern(String(args[0]), args[1] as any);
			return Object.entries(texts).flatMap(([path, text]) => [...text.matchAll(word)].map(({ index }) => ({ path, line: 1, column: index + 1, length: 1, text: "" })));
		};
		await followRename("/ws/src/Rain.Days", "/ws/src/Rain.Daily", []);
		expect(said()).toEqual(["“Rain.Days.” is the beginning of a text in Desk.ssl. A name put together there does not follow the rename."]);
		// One script of two went to another category: nothing begins with a name that is gone.
		setState((s) => void (s.notices = []));
		await followRename("/ws/src/Rain.Daily/Peak.ssl", "/ws/src/Rain/Peak.ssl", []);
		expect(said()).toEqual([]);
	});

	/** What the server says of a class: where its statement stands, in a region too. Of a text without one it names none. */
	const classTree = async (read: string) => {
		const lines = read.split("\n");
		const line = lines.findIndex((one) => one.startsWith(":CLASS"));
		return line < 0 ? [{ kind: "statement", keyword: "RETURN" }] : [{ kind: "banner" }, { kind: "region", children: [{ kind: "text" }, { kind: "statement", keyword: "CLASS", range: { start: { line, character: 0 }, end: { line, character: lines[line]!.trimEnd().length } } }] }, { kind: "statement", keyword: "DECLARE" }];
	};

	test("the class is looked for in the text on screen, and what was typed since it was told of stays", async () => {
		const tree = session.scratchTree;
		session.scratchTree = classTree;
		const to = "/ws/src/Snow.Pillows/SnowSheet.ssl";
		const rename = () => followRename("/ws/src/Snow.Pillows/PillowSheet.ssl", to, []);
		const workspace = (readOnly = false) =>
			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }, { path: "/ws/src/Snow.Pillows", name: "Pillows", readOnly }] } as any;
				s.notices = [];
			});
		try {
			// On the disk it is no class yet, and on screen it is one.
			await openChanged(to);
			found();
			workspace();
			typeInto(to, "/* A sheet;\n:CLASS PillowSheet;\n");
			await rename();
			expect(said()).toEqual(["The class in SnowSheet.ssl is still named “PillowSheet”."]);
			typeInto(to, "/* One more line;\n");
			const typed = textOf(to);
			state.notices[0]!.action!.run();
			await until(() => textOf(to) !== typed);
			expect(textOf(to)).toBe(typed.replace(":CLASS PillowSheet;", ":CLASS SnowSheet;"));
			expect([dirty(to), files.written]).toEqual([true, []]);
			// Named by hand meanwhile, there is nothing to do any more; the disk still has the old name.
			files.disk.set(to, { text: ":CLASS PillowSheet;\n", mtime: 1 });
			workspace();
			await rename();
			expect(said()).toEqual([]);
			// In a locked folder nothing is offered that could not be done.
			documents.get(to)!.model.dispose();
			documents.delete(to);
			workspace(true);
			await rename();
			expect(said()).toEqual([]);
			workspace(false);
			await rename();
			expect(said()).toHaveLength(1);
		} finally {
			session.scratchTree = tree;
		}
	});

	test("a class whose file got another name is named after it when that is asked for, and only where it had the file's name", async () => {
		const text = "/* PillowSheet reads a sheet;\n:CLASS PillowSheet;\n:DECLARE sPillowSheet;\n";
		const tree = session.scratchTree;
		session.scratchTree = classTree;
		try {
			const renamed = async (now: string, to = "/ws/src/Snow.Pillows/SnowSheet.ssl") => {
				resetAll();
				setState((s) => void ((s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] }), (s.project = { code: "src" } as any), (s.notices = []), (s.messages = [])));
				flush();
				files.disk.set(to, { text: now, mtime: 1 });
				found();
				await followRename("/ws/src/Snow.Pillows/PillowSheet.ssl", to, []);
				return said();
			};
			expect(await renamed(text)).toEqual(["The class in SnowSheet.ssl is still named “PillowSheet”."]);
			expect(state.notices[0]!.action?.label).toBe("Rename it too");
			state.notices[0]!.action!.run();
			await until(() => documents.has("/ws/src/Snow.Pillows/SnowSheet.ssl") && textOf("/ws/src/Snow.Pillows/SnowSheet.ssl") !== text);
			// The statement alone: the words beside it are somebody's.
			expect(textOf("/ws/src/Snow.Pillows/SnowSheet.ssl")).toBe(text.replace(":CLASS PillowSheet", ":CLASS SnowSheet"));
			// Another name than its file's was chosen, it is no class, or only the folder changed.
			expect(await renamed(text.replace(":CLASS PillowSheet", ":CLASS Sheet"))).toEqual([]);
			expect(await renamed("/* PillowSheet;\n:RETURN 1;\n")).toEqual([]);
			expect(await renamed(text, "/ws/src/Snow/PillowSheet.ssl")).toEqual([]);
			// With Windows line ends, below the comment at the top of the file.
			const windows = `${"/* PillowSheet reads a sheet;\n".repeat(30)}${text}`.replaceAll("\n", "\r\n");
			expect(await renamed(windows)).toEqual(["The class in SnowSheet.ssl is still named “PillowSheet”."]);
			state.notices[0]!.action!.run();
			await until(() => documents.has("/ws/src/Snow.Pillows/SnowSheet.ssl") && textOf("/ws/src/Snow.Pillows/SnowSheet.ssl") !== windows);
			expect(textOf("/ws/src/Snow.Pillows/SnowSheet.ssl")).toBe(windows.replace(":CLASS PillowSheet", ":CLASS SnowSheet"));
		} finally {
			session.scratchTree = tree;
		}
	});

	test("pressed after another folder was opened, the notice of a class changes nothing in the folder before", async () => {
		const tree = session.scratchTree;
		session.scratchTree = classTree;
		const [before, after] = ["/ws/src/Snow.Pillows/SnowSheet.ssl", "/other/src/Rain/RainSheet.ssl"];
		const text = ":CLASS PillowSheet;\n:DECLARE sName;\n";
		const settings = { user: {}, workspace: {}, effective: structuredClone(DEFAULT_SETTINGS) };
		found();
		const { answers } = first;
		first.answers = (method, args) => (method === "settings" ? settings : method === "themes" ? [] : answers(method, args));
		const opened = (root: string) => {
			pushed("workspaceChanged", { workspace: { root, name: "ws", folders: [{ path: root, name: "ws", primary: true }] }, settings, project: { code: "src" }, files: [] } as any);
			return until(() => state.workspace?.root === root);
		};
		try {
			await opened("/ws");
			for (const path of [before, after]) files.disk.set(path, { text, mtime: 1 });
			await followRename("/ws/src/Snow.Pillows/PillowSheet.ssl", before, []);
			const stale = state.notices.find((notice) => notice.text.includes("SnowSheet.ssl"))!.action!;
			await opened("/other");
			stale.run();
			// The one of this folder, pressed after it, does what it says: by then the other would have been done too.
			await followRename("/other/src/Rain/PillowSheet.ssl", after, []);
			state.notices.find((notice) => notice.text.includes("RainSheet.ssl"))!.action!.run();
			await until(() => documents.has(after) && textOf(after) !== text);
			expect([textOf(after), dirty(after)]).toEqual([text.replace("PillowSheet", "RainSheet"), true]);
			expect([[...documents.keys()], files.written, files.disk.get(before)!.text]).toEqual([[after], [], text]);
		} finally {
			session.scratchTree = tree;
		}
	});

	test("nothing is said where nothing has the old name, nor of a document", async () => {
		found();
		await followRename("/ws/src/Invoices/PriceCalc.ssl", "/ws/src/Pricing/PriceRule.ssl", []);
		found("/ws/src/A/One.ssl");
		await followRename("/ws/docs/notes/Prices.md", "/ws/docs/notes/Price.md", []);
		expect(searched).toEqual([]);
		expect(said()).toEqual([]);
	});
});
