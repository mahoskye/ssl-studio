// Where a document goes that is brought into a project: the folders that are offered for it, where its pictures go, and
// how the page links them (ADR 0124).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBackend, type Host } from "../src/bun/backend";
import { foldersOfPages, pictureHabit, picturesSaid } from "../src/shared/importedDocs";
import { paragraph, picture, words, wordFile } from "./wordFile";

describe("the folders that are offered for a document", () => {
	const pages = (folder: string, count: number) => Array.from({ length: count }, (_, at) => `${folder}/page-${at + 1}.md`);
	const files = [
		"README.md",
		"AGENTS.md",
		"docs/index.md",
		...pages("docs/handbook", 5),
		...pages("docs/adr", 3),
		...pages("notes", 3),
		...pages("docs/tickets/GW-1", 9),
		...pages("docs/exports", 9),
		...pages("docs/templates", 9),
		...pages(".agents/skills", 9),
		"src/Levels.ssl",
		"docs/wells/plan.docx",
	];
	const offered = (last?: string) => foldersOfPages(files, { last, tickets: "docs/tickets" }).map(({ folder, pages: many }) => `${folder} ${many}`);

	test("are those that hold the project's pages, the fullest first", () => {
		expect(offered()).toEqual(["docs/handbook 5", "docs/adr 3", "notes 3", "docs 1"]);
	});

	test("begin with the one that was used last, while it still holds a page", () => {
		expect(offered("notes")).toEqual(["notes 3", "docs/handbook 5", "docs/adr 3", "docs 1"]);
		expect(offered("docs/gone")).toEqual(offered());
	});

	test("have the project's own folder among them when its pages lie there, for which its README does not count", () => {
		expect(foldersOfPages(["README.md", "wells.md", "tides.md"])).toEqual([{ folder: "", pages: 2 }]);
		expect(foldersOfPages(["README.md", "CHANGELOG.md"])).toEqual([]);
	});
});

describe("where a new page has its pictures", () => {
	const at = (path: string, text: string) => ({ path: `/ws/${path}`, text });
	const folder = (pages: { path: string; text: string }[], dir = "docs/handbook") => pictureHabit(pages, `/ws/${dir}`, "/ws");

	test("is where the pages beside it have theirs", async () => {
		const pages = [
			at("docs/handbook/wells.md", "![Well 3](figures/well-3.png)\n\n![Well 4](figures/well-4.png)\n\n![](../rain.png)\n"),
			at("docs/adr/0001.md", "![](pictures/a.png)\n![](pictures/b.png)\n![](pictures/c.png)\n![](pictures/d.png)\n"),
		];
		expect(await folder(pages)).toEqual({ byName: false, folder: "/ws/docs/handbook/figures" });
		// No page beside it has one: a folder of that name beside the new page, as the others have it.
		expect(await folder(pages, "notes")).toEqual({ byName: false, folder: "/ws/notes/pictures" });
	});

	test("is the one folder that the pages share, however far up each of them goes to it", async () => {
		const pages = [at("docs/a/one.md", "![](../../media/a.png)"), at("docs/two.md", "![](../media/b.png)"), at("docs/b/three.md", "![](images/c.png)")];
		expect(await folder(pages)).toEqual({ byName: false, folder: "/ws/media" });
	});

	test("is images beside it where no page has a picture of the project", async () => {
		const pages = [at("docs/handbook/wells.md", "[Rain](rain.md), `![](figures/not-one.png)` and ![](https://example.org/a.png) and ![](../../../else/b.png)\n")];
		expect(await folder(pages)).toEqual({ byName: false, folder: "/ws/docs/handbook/images" });
		expect(await folder([])).toEqual({ byName: false, folder: "/ws/docs/handbook/images" });
	});

	test("is asked of the names where the project links by name, and an example in code is none", async () => {
		for (const text of ["See [[wells]].", "![[well-3.png]]"]) expect(await folder([at("docs/a.md", text)])).toEqual({ byName: true });
		for (const text of ["`[[wells]]`", "```\n![[well-3.png]]\n```\n"]) expect(await folder([at("docs/a.md", text)])).toMatchObject({ byName: false });
	});

	test("is asked of some dozen pages from all over the project, with a rest after each", async () => {
		const many = (count: number, folder: string, pictures: string) => Array.from({ length: count }, (_, n) => at(`docs/${folder}/${n}.md`, `![](${pictures}/${n}.png)`));
		const pages = [...many(60, "adr", "drawings"), ...many(240, "rounds", "photos")];
		let rests = 0;
		const habit = (dir: string) => pictureHabit(pages, `/ws/docs/${dir}`, "/ws", async () => void rests++);
		expect(await habit("handbook")).toEqual({ byName: false, folder: "/ws/docs/handbook/photos" });
		expect(rests).toBeGreaterThan(10);
		expect(rests).toBeLessThan(50);
		expect(await habit("adr")).toEqual({ byName: false, folder: "/ws/docs/adr/drawings" });
		expect(rests).toBeLessThan(100);
	});

	test("is said in the notice, by the folder", () => {
		const said = (path: string) => path.slice("/ws/".length);
		expect(picturesSaid([], said)).toBe("");
		expect(picturesSaid(["/ws/docs/images/a.png"], said)).toBe(", with 1 picture in docs/images");
		expect(picturesSaid(["/ws/docs/images/a.png", "/ws/docs/images/b.png"], said)).toBe(", with 2 pictures in docs/images");
	});
});

describe("a document that is brought in", () => {
	const base = mkdtempSync(join(tmpdir(), "ssl-studio-imported-"));
	afterAll(() => rmSync(base, { recursive: true, force: true }));
	const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
	const word = wordFile(paragraph(words("The gauge at the weir: ") + picture(1)), [{ name: "image1.png", data: PNG }]);
	const page = `<p>The gauge at the weir: <img src="data:image/png;base64,${PNG.toString("base64")}"></p>`;

	/** Each of the ways a document comes in, into docs/handbook (or `to`) of a project with these files: the pages, and where the pictures lie. */
	async function broughtIn(name: string, files: Record<string, string>, { to = "docs/handbook", attachmentsDir = "" } = {}) {
		const root = join(base, name);
		for (const [path, text] of Object.entries({ "docs/handbook/index.md": "# Handbook\n", ...files })) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		}
		mkdirSync(join(root, "in"));
		writeFileSync(join(root, "in", "weir.docx"), word);
		writeFileSync(join(root, "in", "page.html"), page);
		const host: Host = { app: "test", kind: "app", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {} };
		const backend = createBackend(host, root);
		const destDir = join(root, to);
		const more = { destDir, ...(attachmentsDir ? { attachmentsDir: join(root, attachmentsDir) } : {}) };
		try {
			await backend.ready;
			const all = [
				await backend.api.importDocFile({ sourcePath: join(root, "in", "weir.docx"), ...more }),
				await backend.api.importDocFile({ sourcePath: join(root, "in", "page.html"), ...more }),
				await backend.api.importDocxBytes({ fileName: "dropped.docx", base64: Buffer.from(word).toString("base64"), ...more }),
			];
			return {
				texts: all.map((each) => readFileSync(each!.path, "utf8").trim().replace("The gauge at the weir: ", "")),
				pictures: all.flatMap((each) => each!.images.map((path) => path.slice(root.length + 1).replaceAll("\\", "/"))),
				made: readdirSync(destDir).sort(),
				attachments: existsSync(join(root, "docs", "attachments")),
			};
		} finally {
			await backend.dispose();
		}
	}

	test("has its pictures beside it and plain links to them where the project knows no other but in its tickets", async () => {
		const { texts, pictures, attachments } = await broughtIn("plain", { "docs/index.md": "See [the handbook](handbook/index.md).\n", "docs/tickets/GW-1.md": "Split from [[GW-2]].\n" });
		expect(texts).toEqual(["![](images/weir-image1.png)", expect.stringMatching(/^!\[[^\]]*\]\(images\/page-image-1\.png\)$/), "![](images/dropped-image1.png)"]);
		expect(pictures).toEqual(["docs/handbook/images/weir-image1.png", "docs/handbook/images/page-image-1.png", "docs/handbook/images/dropped-image1.png"]);
		expect(attachments).toBe(false);
	});

	test("has them in the folder that the pages beside it use", async () => {
		const { texts, made } = await broughtIn("figures", { "docs/handbook/wells.md": "![Well 3](my%20figures/well-3.png)\n" });
		expect(texts[0]).toBe("![](my%20figures/weir-image1.png)");
		expect(made).toContain("my figures");
		expect(made).not.toContain("images");
	});

	test("has them with the attachments, by their names, where the project links by name", async () => {
		const { texts, pictures } = await broughtIn("names", { "docs/index.md": "See [[handbook/index]].\n" });
		expect([texts[0], texts[2]]).toEqual(["![[weir-image1.png]]", "![[dropped-image1.png]]"]);
		expect(pictures.every((path) => path.startsWith("docs/attachments/"))).toBe(true);
	});

	test("shows its own picture where a file of that name lies beside the original, and its other links lead where they led", async () => {
		const root = join(base, "again");
		for (const folder of ["in", "docs/handbook"]) mkdirSync(join(root, folder), { recursive: true });
		writeFileSync(join(root, "docs/handbook/index.md"), "# Handbook\n");
		writeFileSync(join(root, "in/rain.md"), "# Rain\n");
		const LATER = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");
		const write = (data: Buffer) => {
			writeFileSync(join(root, "in/weir.docx"), wordFile(paragraph(words("The staff ") + picture(1) + words(" and ") + `<w:hyperlink r:id="rId2">${words("the rain")}</w:hyperlink>`), [{ name: "image1.png", data }, { name: "../rain.md", data: "" }]));
			writeFileSync(join(root, "in/page.html"), `<p>The staff <img alt="(new)" src="data:image/png;base64,${data.toString("base64")}"> and <a href="rain.md">the rain</a></p>`);
		};
		const backend = createBackend({ app: "test", kind: "app", emit: () => {}, pick: async () => null, trash: async () => {}, quit: () => {} }, root);
		try {
			await backend.ready;
			for (const name of ["weir.docx", "page.html"]) {
				const broughtTo = async (folder: string) => {
					const { path } = (await backend.api.importDocFile({ sourcePath: join(root, "in", name), destDir: join(root, folder) }))!;
					const text = readFileSync(path, "utf8");
					return { text, shown: readFileSync(resolve(dirname(path), /!\[[^\]]*\]\(([^)]*)\)/.exec(text)![1]!)) };
				};
				write(PNG);
				expect((await broughtTo("in")).shown.equals(PNG)).toBe(true);
				write(LATER);
				const { text, shown } = await broughtTo("docs/handbook");
				expect(shown.equals(LATER)).toBe(true);
				expect(text).toBe(`The staff ${name === "page.html" ? "![(new)](images/page-image-1.png)" : "![](images/weir-image1.png)"} and [the rain](../../in/rain.md)\n`);
			}
		} finally {
			await backend.dispose();
		}
	});

	test("goes by the pages beside it in a project of many pages too, and by none that is as large as a book", async () => {
		const many = Object.fromEntries(Array.from({ length: 420 }, (_, n) => [`docs/adr/${n}.md`, "![](drawings/a.png)\n"]));
		const { texts } = await broughtIn("many", { ...many, "docs/handbook/wells.md": "![Well 3](figures/well-3.png)\n", "docs/handbook/book.md": `${"![](plates/a.png)\n".repeat(40)}${"The sounding of the day.\n".repeat(25_000)}` });
		expect(texts[0]).toBe("![](figures/weir-image1.png)");
	});

	test("has them by name beside a ticket whose links are by name, also in a project of plain links", async () => {
		const { texts, pictures } = await broughtIn("ticket", { "docs/tickets/GW-1/GW-1.md": "Split from [[GW-2]].\n", "docs/index.md": "See [the handbook](handbook/index.md).\n" }, { to: "docs/tickets/GW-1" });
		expect(texts[0]).toBe("![[weir-image1.png]]");
		expect(pictures[0]).toBe("docs/attachments/weir-image1.png");
	});

	test("has them in the folder that the settings name, whatever the pages do", async () => {
		const { texts, pictures } = await broughtIn("named", { "docs/handbook/wells.md": "![Well 3](figures/well-3.png)\n" }, { attachmentsDir: "media/in" });
		expect(texts[0]).toBe("![](../../media/in/weir-image1.png)");
		expect(pictures.every((path) => path.startsWith("media/in/"))).toBe(true);
	});
});
