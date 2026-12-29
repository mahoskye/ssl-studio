// A document of the project (a page, a Word file) made Markdown: where it goes, and what its links and the links to it
// lead to afterwards. And a document that is moved: which of its own links are offered to follow.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flush } from "solid-js";
import { createBackend, type Host } from "../src/bun/backend";
import { notMarkdown } from "../src/shared/docSections";
import { connectTestRpc, dialogs, disconnectTestRpc, files, first, openFile, resetAll, setState, state, typeInto } from "./viewWithFakeServer";

const { followRename, importLegacyDoc, isImportable } = await import("../src/view/projectDocs");

const base = mkdtempSync(join(tmpdir(), "ssl-studio-beside-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("the links of a page that is made Markdown in another folder", () => {
	const page = '<p>See <a href="README.md">the list</a>, <a href="../rules.md#cold">the rules</a>, <a href="gone.md">nothing</a> and <a href="https://example.org/a.md">them</a>.</p>';
	const importInto = async (name: string, folder: string, text = page) => {
		const root = join(base, `${name}-${folder.replace(/\W/g, "")}`);
		mkdirSync(join(root, "docs", "interfaces"), { recursive: true });
		mkdirSync(join(root, "docs", "specs"), { recursive: true });
		for (const path of ["docs/interfaces/README.md", "docs/rules.md"]) writeFileSync(join(root, path), "# A\n");
		const source = join(root, "docs", "interfaces", name);
		writeFileSync(source, text);
		const host: Host = { app: "test", kind: "app", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {} };
		const backend = createBackend(host, root);
		try {
			await backend.ready;
			return readFileSync((await backend.api.importDocFile({ sourcePath: source, destDir: join(root, folder) }))!.path, "utf8").trim();
		} finally {
			await backend.dispose();
		}
	};

	test("The links of an imported page lead where they led, and one that led nowhere is left as it was", async () => {
		expect(await importInto("rider.html", "docs/specs")).toBe("See [the list](../interfaces/README.md), [the rules](../rules.md#cold), [nothing](gone.md) and [them](https://example.org/a.md).");
	});

	test("Beside the page they are as they were written", async () => {
		expect(await importInto("rider.html", "docs/interfaces")).toBe("See [the list](README.md), [the rules](../rules.md#cold), [nothing](gone.md) and [them](https://example.org/a.md).");
	});

	test("What is told to a person to choose is a Word file or a page, not a Markdown file", () => {
		expect(["a.docx", "A.DOCX", "b.html", "b.htm"].map(isImportable)).toEqual([true, true, true, true]);
		expect(["a.md", "a.doc", "a.docx.bak", "docx"].map(isImportable)).toEqual([false, false, false, false]);
		// Nor what Word keeps beside a file that is open in it; a "~$" elsewhere is a name like any other.
		expect(["~$uge rounds.docx", "docs/~$uge rounds.docx", "C:\\docs\\~$uge rounds.docx", "docs/~$old/rounds.docx", "rounds~$.docx"].map(isImportable)).toEqual([false, false, false, true, true]);
	});
});

test("The Docs panel names the Word files and pages of the docs folder, not what was exported, nor what lies with a ticket", () => {
	const at = (path: string) => join("/ws", path);
	const files = ["docs/rider.html", "docs/papers/rule.docx", "docs/rider.md", "docs/exports/A-1.html", "docs/tickets/A-1/mail.html", "src/page.html"].map(at);
	expect(notMarkdown(files, at("docs"), at("docs/tickets"))).toEqual(["docs/rider.html", "docs/papers/rule.docx"].map(at));
});

describe("in the view", () => {
	beforeAll(connectTestRpc);
	afterAll(disconnectTestRpc);
	const asked: { title: string; labels: string[] }[] = [];
	const imports: { sourcePath: string; destDir: string; attachmentsDir?: string }[] = [];
	const inProject = ["/ws/docs/interfaces/README.md", "/ws/docs/interfaces/rider.docx", "/ws/docs/rules.md"];
	const inFiles: string[] = [];
	beforeEach(() => {
		resetAll();
		asked.length = 0;
		imports.length = 0;
		inFiles.splice(0, Infinity, ...inProject);
		localStorage.clear();
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
			s.project = { path: "/ws/.ssl-studio/project.toml", code: "src", docs: "docs" } as any;
			s.notices = [];
			s.settings.attachmentsFolder = "";
		});
		flush();
		first.answers = (method, args) => {
			if (method === "importDocFile") return imports.push(args[0] as any), { path: `${(args[0] as any).destDir}/rider.md`, images: [], kind: "docx" };
			if (method === "linksTo") return [];
			if (method === "docs" || method === "namesIn" || method === "search") return [];
			if (method === "files") return inFiles;
			if (method === "browse") return { path: args[0], there: false, entries: [] };
			return undefined;
		};
	});
	/** Takes the choice with this label from the list of folders. */
	const taking = (label: string | null) => {
		dialogs.quickPick = ({ title, items }) => {
			asked.push({ title: title ?? "", labels: items.map((each) => [each.label, / pages?/.test(each.description ?? "") ? each.description : ""].join(" ").trim()) });
			return items.find((each) => each.label === label)?.value ?? null;
		};
	};

	test("The Markdown of a Word file of the project goes beside it when that is chosen, the first choice there is", async () => {
		taking("Beside rider.docx");
		await importLegacyDoc(undefined, "/ws/docs/interfaces/rider.docx");
		expect(asked[0]!.title).toBe("Where does the Markdown of rider.docx go?");
		// The folder that it lies in holds a page too, and is offered once.
		expect(asked[0]!.labels).toEqual(["Beside rider.docx", "docs 1 page", "Another folder…"]);
		expect(imports.map((each) => [each.sourcePath, each.destDir])).toEqual([["/ws/docs/interfaces/rider.docx", "/ws/docs/interfaces"]]);
	});

	test("The folder for attachments that the settings name is one of the folder of the workspace that the Markdown goes to, and else the pages there say it", async () => {
		setState((s) => {
			s.workspace!.folders = [...s.workspace!.folders!, { path: "/snow", name: "snow" } as any];
		});
		flush();
		const goesTo = async (label: string, source: string) => {
			taking(label);
			await importLegacyDoc(undefined, source);
			return [imports.at(-1)!.destDir, imports.at(-1)!.attachmentsDir];
		};
		expect(await goesTo("Beside courses.docx", "/snow/docs/field/courses.docx")).toEqual(["/snow/docs/field", undefined]);
		setState((s) => {
			s.settings.attachmentsFolder = "docs\\pictures";
		});
		flush();
		expect(await goesTo("Beside courses.docx", "/snow/docs/field/courses.docx")).toEqual(["/snow/docs/field", "/snow/docs/pictures"]);
		expect(await goesTo("Beside rider.docx", "/ws/docs/interfaces/rider.docx")).toEqual(["/ws/docs/interfaces", "/ws/docs/pictures"]);
		// A file of the one that is imported into the other: it is where the Markdown goes that counts.
		expect(await goesTo("docs", "/snow/docs/field/courses.docx")).toEqual(["/ws/docs", "/ws/docs/pictures"]);
	});

	test("The folders that are offered are those that hold the project's pages, and the one that was taken last is on top the next time", async () => {
		const { answers } = first;
		inFiles.push("/ws/docs/handbook/wells.md", "/ws/docs/handbook/rain.md", "/ws/docs/handbook/tides.md", "/ws/docs/tickets/GW-1.md", "/ws/docs/tickets/GW-2.md");
		first.answers = (method, args) => (method === "importDocFile" ? { ...(answers!(method, args) as object), images: ["/ws/docs/images/rider-image1.png"] } : answers!(method, args));
		taking("docs");
		await importLegacyDoc(undefined, "/elsewhere/rider.docx");
		expect(asked[0]).toEqual({ title: "Where does the Markdown of rider.docx go?", labels: ["docs/handbook 3 pages", "docs 1 page", "docs/interfaces 1 page", "Another folder…"] });
		expect(imports.at(-1)!.destDir).toBe("/ws/docs");
		expect(state.messages.map((each) => each.text)).toContain("Imported docs/rider.md from DOCX, with 1 picture in docs/images.");
		// One that is brought in where nobody was asked says nothing of where the next one goes.
		await importLegacyDoc("specs", "/elsewhere/tides.docx");
		expect(imports.at(-1)!.destDir).toBe("/ws/docs/specs");
		taking(null);
		await importLegacyDoc(undefined, "/elsewhere/soundings.docx");
		expect(asked[1]!.labels.slice(0, 2)).toEqual(["docs 1 page", "docs/handbook 3 pages"]);
	});

	test("The app's own folders are offered where the project has them, and no list is shown with nothing in it to choose", async () => {
		const there = ["/ws/docs/specs", "/ws/schema/database"];
		const { answers } = first;
		first.answers = (method, args) => (method === "browse" ? { path: args[0], there: there.includes(String(args[0])), entries: [] } : answers!(method, args));
		inFiles.length = 0;
		taking(null);
		await importLegacyDoc(undefined, "/elsewhere/rider.docx");
		expect(asked.map((each) => each.labels)).toEqual([["docs/specs No page yet", "schema/database No page yet", "Another folder…"]]);
		there.length = 0;
		const browsed: string[] = [];
		dialogs.ask = (title) => (browsed.push(title), null);
		await importLegacyDoc(undefined, "/elsewhere/rider.docx");
		expect(asked).toHaveLength(1);
		expect(browsed).toEqual(["Where does the Markdown of rider.docx go?"]);
	});

	test("The Word files and pages of the project are offered first, the one that came last on top, and what was exported is not", async () => {
		const came: Record<string, number> = { "/ws/_inbox/~$unds.docx": 95, "/ws/_inbox/rounds.docx": 90, "/ws/docs/interfaces/rider.docx": 10, "/ws/docs/interfaces/station.html": 50, "/ws/docs/exports/GN-1.docx": 99, "/ws/docs/rules.md": 99 };
		const { answers } = first;
		first.answers = (method, args) => {
			if (method === "files") return Object.keys(came);
			if (method === "read" && String(args[0]) in came) return { path: args[0], text: "", mtime: came[String(args[0])]! * 60_000, binary: { size: 1 } };
			return answers!(method, args);
		};
		const browsed: string[] = [];
		dialogs.ask = (title) => (browsed.push(title), null);
		dialogs.quickPick = ({ title, items }) => {
			asked.push({ title: title ?? "", labels: items.map((each) => each.label) });
			return asked.length === 1 ? items[0]!.value : (items.find((each) => each.label === "Another folder…")?.value ?? null);
		};
		await importLegacyDoc();
		expect(asked[0]).toEqual({ title: "Import a document", labels: ["rounds.docx", "station.html", "rider.docx", "Another file…"] });
		expect(asked[1]!.title).toBe("Where does the Markdown of rounds.docx go?");
		expect(browsed.splice(0)).toEqual(["Where does the Markdown of rounds.docx go?"]);

		// Any other file is browsed for, and so it is at once where there is none to offer.
		taking("Another file…");
		await importLegacyDoc();
		expect(browsed).toEqual(["Import a document"]);
		asked.length = 0;
		delete came["/ws/_inbox/rounds.docx"];
		delete came["/ws/docs/interfaces/rider.docx"];
		delete came["/ws/docs/interfaces/station.html"];
		// (Word's own file beside an open one is still there, and is none.)
		await importLegacyDoc();
		expect(asked).toEqual([]);
		expect(browsed).toEqual(["Import a document", "Import a document"]);
		// Closed is closed: nothing else is asked.
		came["/ws/_inbox/rounds.docx"] = 1;
		taking(null);
		await importLegacyDoc();
		expect(browsed).toHaveLength(2);
	});

	test("A file from outside the project has no beside", async () => {
		taking(null);
		await importLegacyDoc(undefined, "/elsewhere/rider.docx");
		expect(asked[0]!.labels.join("; ")).toBe("docs 1 page; docs/interfaces 1 page; Another folder…");
		expect(imports).toEqual([]);
	});

	test("What leads to the Word file is asked about once there is Markdown of it", async () => {
		const { answers } = first;
		first.answers = (method, args) => (method === "linksTo" ? [{ path: "/ws/docs/interfaces/README.md", line: 1, column: 5, href: "rider.docx", rest: "", from: "doc" }] : answers!(method, args));
		files.disk.set("/ws/docs/interfaces/README.md", { text: "[r](rider.docx)\n", mtime: 1 } as any);
		const questions: string[] = [];
		dialogs.choose = (prompt) => (questions.push(prompt), null);
		taking("Beside rider.docx");
		await importLegacyDoc(undefined, "/ws/docs/interfaces/rider.docx");
		expect(questions).toEqual(["One link in docs/interfaces/README.md leads to rider.docx, and not to rider.md, which was made of it."]);
	});

	test("A moved document is offered new links only for those that led somewhere, and they are named", async () => {
		const text = "[the rider](docs/interfaces/README.md), [the rules](rules.md)\n";
		files.disk.set("/ws/docs/interfaces/mail.md", { text, mtime: 1 } as any);
		const questions: string[] = [];
		dialogs.choose = (prompt) => (questions.push(prompt), null);
		// From _inbox neither led anywhere: nothing is asked, whatever they lead to now.
		await followRename("/ws/_inbox/mail.md", "/ws/docs/interfaces/mail.md", []);
		expect(questions).toEqual([]);
		// From docs the second one did.
		await followRename("/ws/docs/mail.md", "/ws/docs/interfaces/mail.md", []);
		expect(questions).toEqual(["One link in mail.md is written from where it was: rules.md."]);
		// Of several it is the one that holds the link that is named, and not the one that was moved first.
		for (const name of ["readings-of-the-year", "rounds"]) files.disk.set(`/ws/docs/interfaces/${name}.md`, { text: name === "rounds" ? "[the rules](rules.md)\n" : "Dry.\n", mtime: 1 } as any);
		const moved = (name: string) => ({ from: `/ws/docs/${name}.md`, to: `/ws/docs/interfaces/${name}.md` });
		const { from, to } = moved("readings-of-the-year");
		await followRename(from, to, [], [moved("mail")]);
		await followRename(from, to, [], [moved("mail"), moved("rounds")]);
		expect(questions.slice(1)).toEqual([
			"One link in mail.md is written from where it was: rules.md.",
			expect.stringMatching(/^2 links in (mail\.md and rounds\.md|rounds\.md and mail\.md) are written from where they were: /),
		]);
	});

	const toOld = (name: string) => ({ from: `/ws/src/${name}`, to: `/ws/old/${name}` });
	test("The question after files were moved names the file that is linked to, and says that it has moved", async () => {
		const { answers } = first;
		// What leads to each file, by the document it is in; "Levels.ssl" lies in a folder.
		const linked: Record<string, [holder: string, href: string, rest?: string][]> = {
			"/ws/src/Dry.ssl": [["docs/wells.md", "../src/Dry.ssl"]],
			"/ws/src/gauges": [["docs/wells.md", "../src/gauges/Levels.ssl", "/Levels.ssl"], ["docs/rounds.md", "../src/gauges/Levels.ssl", "/Levels.ssl"]],
			...Object.fromEntries(["Wye", "Ouse", "Severn", "Tees"].map((name) => [`/ws/src/${name}.ssl`, [["docs/rivers.md", `../src/${name}.ssl`]]])),
		};
		first.answers = (method, args) =>
			method === "linksTo"
				? (linked[String(args[0])] ?? []).map(([holder, href, rest = ""]) => ({ path: `/ws/${holder}`, line: 1, column: 4, href, rest, from: "doc" }))
				: answers!(method, args);
		files.disk.set("/ws/docs/wells.md", { text: "[a](../src/Dry.ssl) [b](../src/gauges/Levels.ssl)\n", mtime: 1 } as any);
		const questions: string[] = [];
		dialogs.choose = (prompt) => (questions.push(prompt), null);
		const [readings, dry, gauges] = ["ReadingsOfTheYear.ssl", "Dry.ssl", "gauges"].map(toOld);
		// The file that is moved first, or has the longest path, need not be the one that is linked to.
		await followRename(readings!.from, readings!.to, [], [dry!]);
		await followRename(gauges!.from, gauges!.to, []);
		await followRename(readings!.from, readings!.to, [], [dry!, gauges!]);
		// Another name in the same folder is a rename: it is the name that is out of date.
		await followRename("/ws/src/Dry.ssl", "/ws/src/Drought.ssl", []);
		await followRename("/ws/src/gauges", "/ws/src/rivers", []);
		// Of many the first few are named, and the others counted.
		await followRename(readings!.from, readings!.to, [], ["Wye", "Ouse", "Severn", "Tees", "Dry"].map((name) => toOld(`${name}.ssl`)));
		expect(questions.pop()).toMatch(/^5 links in 2 documents lead to \w+\.ssl, \w+\.ssl, \w+\.ssl and 2 more, which have moved\.$/);
		expect(questions).toEqual([
			"One link in docs/wells.md leads to Dry.ssl, which has moved.",
			"2 links in 2 documents lead to Levels.ssl, which has moved.",
			"3 links in 2 documents lead to Dry.ssl and Levels.ssl, which have moved.",
			"One place in docs/wells.md still says the old name, Dry.ssl.",
			"2 places in 2 documents still say the old name, gauges.",
		]);
		dialogs.choose = (_, options) => options![0]!;
		await followRename(readings!.from, readings!.to, [], [dry!]);
		expect(files.disk.get("/ws/docs/wells.md")!.text).toBe("[a](../old/Dry.ssl) [b](../src/gauges/Levels.ssl)\n");
		expect(state.messages.at(-1)!.text).toBe("1 place was written anew for Dry.ssl.");
	});

	test("So do the questions about a plan, a list, a comment and a link by name, and what is said afterwards has the new name", async () => {
		const { answers } = first;
		const holds = {
			"/ws/docs/Rounds.plan.json": `${JSON.stringify({ version: 1, title: "Rounds", nodes: [{ id: "a", kind: "step", text: "Look", docs: ["src/Dry.ssl"] }], edges: [] }, null, 2)}\n`,
			"/ws/docs/registries/files.csv": "path,status\nsrc/Wells.sql,kept\nsrc/Dry.ssl,kept\n",
			"/ws/src/Rounds.sql": "-- see src/Dry.ssl\nSELECT 1\n",
			"/ws/docs/rounds.md": "[[src/Dry.ssl]] [[src/Wells.sql]]\n",
		};
		first.answers = (method, args) => {
			if (method === "docs") return [{ path: "/ws/docs/Rounds.plan.json", title: "Rounds", group: "plans", exists: true }];
			if (method === "namesIn") return [["src/Dry.ssl", 2], ["src/Wells.sql", 18]].map(([name, column]) => ({ path: "/ws/docs/rounds.md", line: 1, column, name }));
			if (method !== "linksTo" || !["/ws/src/Dry.ssl", "/ws/src/Wells.sql"].includes(String(args[0]))) return answers!(method, args);
			const link = { href: String(args[0]).slice("/ws/".length), rest: "", from: "root" };
			const inList = { ...link, path: "/ws/docs/registries/files.csv", line: link.href === "src/Dry.ssl" ? 3 : 2, column: 0, kind: "registry" };
			return link.href === "src/Dry.ssl" ? [inList, { ...link, path: "/ws/src/Rounds.sql", line: 1, column: 7, kind: "code" }] : [inList];
		};
		const questions: string[] = [];
		dialogs.choose = (prompt, options) => (questions.push(prompt), options![0]!);
		/** What is asked, and of what is said afterwards the files it is about. */
		const after = async (from: string, to: string, more: { from: string; to: string }[] = []) => {
			for (const [path, text] of Object.entries(holds)) files.disk.set(path, { text, mtime: 1 } as any);
			questions.length = 0;
			setState((s) => void (s.messages = []));
			await followRename(from, to, [], more);
			return [[...questions], state.messages.map((m) => m.text.split(" for ")[1])];
		};
		const [readings, dry, wells] = ["ReadingsOfTheYear.ssl", "Dry.ssl", "Wells.sql"].map(toOld);
		expect(await after(readings!.from, readings!.to, [dry!])).toEqual([
			[
				"One link by name in docs/rounds.md no longer means what it meant, now that Dry.ssl is in old.",
				"One path in docs/Rounds.plan.json (targets / scripts / node docs) still points to Dry.ssl, which has moved.",
				"One path cell in docs/registries/files.csv still references Dry.ssl, which has moved. Status and notes will be preserved.",
				"One comment link in src/Rounds.sql still references Dry.ssl, which has moved. Only comments will be edited.",
			],
			["Dry.ssl.", "Dry.ssl.", "Dry.ssl.", "Dry.ssl."],
		]);
		expect(await after("/ws/src/Dry.ssl", "/ws/src/Drought.ssl")).toEqual([
			[
				"One link by name in docs/rounds.md no longer means what it meant, now that Dry.ssl is Drought.ssl.",
				"One path in docs/Rounds.plan.json (targets / scripts / node docs) still points to Dry.ssl.",
				"One path cell in docs/registries/files.csv still references Dry.ssl. Status and notes will be preserved.",
				"One comment link in src/Rounds.sql still references Dry.ssl. Only comments will be edited.",
			],
			["Drought.ssl.", "Drought.ssl.", "Drought.ssl.", "Drought.ssl."],
		]);
		const both = await after(readings!.from, readings!.to, [dry!, wells!]);
		expect(both[0]!.slice(0, 1)).toEqual(["2 links by name in docs/rounds.md no longer mean what they meant, now that Dry.ssl and Wells.sql have moved."]);
		expect(both[0]![2]).toMatch(/^2 path cells in docs\/registries\/files\.csv still reference (Dry\.ssl and Wells\.sql|Wells\.sql and Dry\.ssl), which have moved\./);
	});

	test("A link that leads out of the project, to what is built, or without its ending is one that led somewhere", async () => {
		const { answers } = first;
		const asked: string[] = [];
		first.answers = (method, args) => {
			if (method !== "browse") return answers!(method, args);
			const path = String(args[0]);
			asked.push(path);
			if (path === "/ws/far/away.md") throw new Error("not from a browser tab");
			return { path, there: ["/program/RULES.md", "/ws/dist/report.html"].includes(path), entries: [] };
		};
		files.disk.set("/ws/docs/mail.md", { text: "[a](../program/RULES.md), [b](dist/report.html), [c](docs/rules), [d](docs/rules.md:12), [e](nowhere.md), [f](far/away.md), [e](nowhere.md)\n", mtime: 1 } as any);
		const questions: string[] = [];
		dialogs.choose = (prompt) => (questions.push(prompt), null);
		await followRename("/ws/mail.md", "/ws/docs/mail.md", []);
		expect(questions).toHaveLength(1);
		for (const led of ["../program/RULES.md", "dist/report.html", "docs/rules"]) expect(questions[0]).toContain(led);
		expect(questions[0]).toStartWith("5 links in mail.md");
		// What is in the list is not looked for, and nothing twice.
		expect(asked.toSorted()).toEqual(["/program/RULES.md", "/ws/dist/report.html", "/ws/far/away.md", "/ws/nowhere.md"]);
	});

	test("A page with something typed in it is saved before its Markdown is made, or is not imported", async () => {
		files.disk.set("/ws/docs/page.html", { text: "<p>one</p>", mtime: 1 } as any);
		await openFile("/ws/docs/page.html", { keep: true });
		typeInto("/ws/docs/page.html", "<p>two</p>");
		flush();
		const questions: string[] = [];
		dialogs.choose = (prompt) => (questions.push(prompt), null);
		taking("Beside page.html");
		await importLegacyDoc(undefined, "/ws/docs/page.html");
		expect(questions).toEqual(["page.html has changes that are not saved. The Markdown is made of the file as it is saved."]);
		expect(imports).toEqual([]);
		dialogs.choose = (_, options) => options![0]!;
		await importLegacyDoc(undefined, "/ws/docs/page.html");
		expect(files.disk.get("/ws/docs/page.html")!.text).toContain("<p>two</p>");
		expect(imports.map((each) => each.sourcePath)).toEqual(["/ws/docs/page.html"]);
	});
});
