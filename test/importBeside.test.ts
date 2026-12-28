// A document of the project (a page, a Word file) made Markdown: where it goes, and what its links and the links to it
// lead to afterwards. And a document that is moved: which of its own links are offered to follow.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flush } from "solid-js";
import { createBackend, type Host } from "../src/bun/backend";
import { notMarkdown } from "../src/shared/docSections";
import { connectTestRpc, dialogs, disconnectTestRpc, files, first, openFile, resetAll, setState, typeInto } from "./viewWithFakeServer";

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
	const imports: { sourcePath: string; destDir: string }[] = [];
	const inProject = ["/ws/docs/interfaces/README.md", "/ws/docs/interfaces/rider.docx", "/ws/docs/rules.md"];
	beforeEach(() => {
		resetAll();
		asked.length = 0;
		imports.length = 0;
		setState((s) => {
			s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
			s.project = { path: "/ws/.ssl-studio/project.toml", code: "src", docs: "docs" } as any;
			s.notices = [];
		});
		flush();
		first.answers = (method, args) => {
			if (method === "importDocFile") return imports.push(args[0] as any), { path: `${(args[0] as any).destDir}/rider.md`, images: [], kind: "docx" };
			if (method === "linksTo") return [];
			if (method === "docs" || method === "namesIn" || method === "search") return [];
			if (method === "files") return inProject;
			if (method === "browse") return { path: args[0], there: false, entries: [] };
			return undefined;
		};
	});
	/** Takes the choice with this label from the list of folders. */
	const taking = (label: string | null) => {
		dialogs.quickPick = ({ title, items }) => {
			asked.push({ title: title ?? "", labels: items.map((each) => each.label) });
			return items.find((each) => each.label === label)?.value ?? null;
		};
	};

	test("The Markdown of a Word file of the project goes beside it when that is chosen, the first choice there is", async () => {
		taking("Beside rider.docx");
		await importLegacyDoc(undefined, "/ws/docs/interfaces/rider.docx");
		expect(asked[0]!.title).toBe("Where does the Markdown of rider.docx go?");
		expect(asked[0]!.labels[0]).toBe("Beside rider.docx");
		expect(asked[0]!.labels.at(-1)).toBe("Another folder…");
		expect(imports.map((each) => [each.sourcePath, each.destDir])).toEqual([["/ws/docs/interfaces/rider.docx", "/ws/docs/interfaces"]]);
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
			return asked.length === 1 ? items[0]!.value : (items.find((each) => each.label === "Docs")?.value ?? null);
		};
		await importLegacyDoc();
		expect(asked[0]).toEqual({ title: "Import a document", labels: ["rounds.docx", "station.html", "rider.docx", "Another file…"] });
		expect(imports.map((each) => each.sourcePath)).toEqual(["/ws/_inbox/rounds.docx"]);
		expect(browsed).toEqual([]);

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
		expect(asked[0]!.labels[0]).toBe("Docs");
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
