// What stands in a document as a block of its own: a callout, a diagram, a picture, another file, code. In the running app.
import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { DOUBLE, inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
/** A picture of 40 by 30, all of one blue. */
const MILL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAK0lEQVR4nO3NMQ0AAAgDsMlBE+qQigw4mvRvqudExGKxWCwWi8VisVj8N17R+U+sgIY5mAAAAABJRU5ErkJggg==", "base64");
/** The middle of these words in the document: `click` finds only what is a button, a link or a box. */
async function words(app: RunningApp, text: string): Promise<{ x: number; y: number }> {
	let at: { x: number; y: number } | null = null;
	const find = `(() => {
		const walk = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
		for (let node; (node = walk.nextNode()); ) {
			const from = node.data.indexOf(${JSON.stringify(text)});
			if (from < 0) continue;
			const range = document.createRange();
			range.setStart(node, from);
			range.setEnd(node, from + ${text.length});
			const { x, y, width, height } = range.getBoundingClientRect();
			return { x: x + width / 2, y: y + height / 2 };
		}
		return null;
	})()`;
	await app.until(`in the document: ${text}`, async () => (at = await app.measure(find)) !== null);
	return at!;
}
/** The pictures that are drawn in the document: what they are of, and how large they came. */
const pictures = (app: RunningApp) => app.measure<string[]>(`[...document.querySelectorAll(".cm-content img[alt]")].filter((each) => each.naturalWidth).map((each) => each.alt + " " + each.naturalWidth + "x" + each.naturalHeight)`);
/** In the end the keyboard is there, nothing stands in front, and these notices came and no other. */
const comesTo = (app: RunningApp, keyboard: string, ...notices: string[]) =>
	app.until(`the keyboard on ${keyboard}, and said: ${notices.join(" ") || "nothing"}`, async () => {
		const now = await app.front();
		return now.keyboard === keyboard && !now.dialogs.length && now.notices.sort().join("\n") === notices.sort().join("\n");
	});

test("a callout is written in, folded and given another kind, and what is typed after it stands below it", inApp({ files: { "docs/ice.md": lf("# Ice", "", "> [!note]", "> Mind the step.", "> - [ ] sand") } }, async (app) => {
	await app.open("ice.md");
	await app.click(".cm-md-callout-body p");
	await app.keys("end");
	await app.type("\nAnd the **rope**.");
	await app.keys("mod+s");
	await app.saved("docs/ice.md", lf("# Ice", "", "> [!note]", "> Mind the step.", "> And the **rope**.", "> - [ ] sand"));
	await app.keys("escape");
	await app.type("Below.");
	await app.click("Type: Note — click to change");
	await app.click("Warn about destructive changes, risks, or rollback needs");
	await app.click("[aria-label='Callout title']");
	await app.keys("mod+a");
	await app.type("Black ice");
	await app.click("Foldable");
	await app.keys("mod+s");
	await app.saved("docs/ice.md", lf("# Ice", "", "> [!caution]+ Black ice", "> Mind the step.", "> And the **rope**.", "> - [ ] sand", "", "Below.").trimEnd());
	await app.click("Collapse callout");
	await app.seesNo("Mind the step", ".cm-editor");
	await app.sees("Below.", ".cm-editor");
}));

test("a diagram that cannot be read says in which line, and is drawn once that is mended", inApp({ files: { "docs/round.md": lf("# Round", "", "```mermaid", "flowchart TD", "  A[Read the gauge --> B[Write it down]", "```", "", "End") } }, async (app) => {
	const drawn = () => app.measure<string>(`[...document.querySelectorAll(".cm-content svg[aria-roledescription] .node")].map((node) => node.textContent.trim()).join()`);
	await app.open("round.md");
	await app.sees("Mermaid syntax error on line 2", ".cm-editor");
	expect(await drawn()).toBe("");
	await app.click("Edit Mermaid diagram source");
	await app.click(await words(app, "gauge"), DOUBLE);
	await app.type("gauge]");
	await app.until("it is drawn beside its text", async () => (await drawn()) === "Read the gauge,Write it down");
	await app.keys("mod+s");
	await app.saved("docs/round.md", lf("# Round", "", "```mermaid", "flowchart TD", "  A[Read the gauge] --> B[Write it down]", "```", "", "End"));
	await app.click("Done");
	await app.seesNo("flowchart TD", ".cm-editor");
	await app.click("Open interactive Zoom / Pan diagram lightbox");
	await app.until("it stands in front", async () => (await app.front()).dialogs.length === 1);
	await app.keys("escape");
	await comesTo(app, "the document editor");
}));

test("a picture that is pasted is a file beside the document, and one that was not there is drawn when it comes", inApp({ files: { "docs/mill.md": lf("# The mill", "", "The shaft.", "", "![Mill](pictures/mill.png)", "", "End") } }, async (app) => {
	await app.open("mill.md");
	await app.sees("Image not found: pictures/mill.png", ".cm-editor");
	expect(await pictures(app)).toEqual([]);
	mkdirSync(app.path("docs/pictures"));
	writeFileSync(app.path("docs/pictures/mill.png"), MILL);
	await app.until("the picture is drawn", async () => (await pictures(app)).join() === "Mill 40x30");
	await app.seesNo("Image not found", ".cm-editor");
	await app.click(await words(app, "The shaft."));
	await app.keys("end");
	await app.measure(`navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([Uint8Array.from(atob("${MILL.toString("base64")}"), (each) => each.charCodeAt(0))], { type: "image/png" }) })])`);
	await app.keys("mod+v");
	await app.until("the pasted picture is a file", () => app.there("docs/attachments"));
	const [name, ...more] = readdirSync(app.path("docs/attachments"));
	expect(more).toEqual([]);
	await app.keys("down", "mod+s");
	await app.saved("docs/mill.md", lf("# The mill", "", `The shaft.![](attachments/${name})`, "", "![Mill](pictures/mill.png)", "", "End"));
	await app.until("both are drawn", async () => (await pictures(app)).length === 2);
	await comesTo(app, "the document editor");
}));

test("a file and a part of a document that are taken in stand in the text, and say what they say now", inApp({ files: { ...WELLS, "samples/a.sql": "SELECT WELL\nFROM WELLS\n", "docs/gauge.md": lf("# Gauges", "", "Above it.", "", "## By eye", "", "At noon.", "", "### In winter", "", "At ten.", "", "## By wire", "", "Every hour."), "docs/round.md": lf("# The round", "", "![[/samples/a.sql]]", "", "![[gauge#By eye]]", "", "![[nowhere]]", "", "End") }, size: { width: 1440, height: 1200 } }, async (app) => {
	await app.open("round.md");
	await app.sees(/SELECT\sWELL/, ".cm-editor");
	await app.sees("At ten.", ".cm-editor");
	await app.sees("Embedded note “nowhere” was not found", ".cm-editor");
	const shown = await app.look(".cm-editor");
	expect(shown).toContain("At noon.");
	expect(shown).not.toContain("Above it.");
	expect(shown).not.toContain("Every hour.");
	writeFileSync(app.path("samples/a.sql"), "SELECT NAME\nFROM WELLS\n");
	await app.sees(/SELECT\sNAME/, ".cm-editor");
	await app.click("gauge › By eye");
	await app.sees(/tab "gauge\.md".*\(selected\)/);
	await app.sees("Line 5, column 1");
}));

test("Format and Copy in the head of a code block are for that block alone", inApp({ files: { "docs/code.md": lf("# Code", "", "```ssl", ":PROCEDURE X;", ":IF a=b;", "b:=1;", ":ENDIF;", ":ENDPROC;", "```", "", "```ssl", "a:=1;", "```", "", "a:=2;") } }, async (app) => {
	const ssl = [":PROCEDURE X;", "\t:IF a = b;", "\t\tb := 1;", "\t:ENDIF;", ":ENDPROC;"];
	await app.open("code.md");
	await app.click(".cm-md-code-header [title^='Format']");
	await app.sees("b := 1;", ".cm-editor");
	await app.keys("mod+s");
	await app.saved("docs/code.md", lf("# Code", "", "```ssl", ...ssl, "```", "", "```ssl", "a:=1;", "```", "", "a:=2;"));
	await app.click(".cm-md-code-header .cm-md-code-copy");
	await comesTo(app, "the document editor", "Copied code block.");
	expect(await app.clipboard()).toBe(ssl.join("\n"));
}));
