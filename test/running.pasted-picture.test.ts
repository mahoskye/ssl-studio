// A picture on the clipboard, pasted where the files are text, in the running app.
import { existsSync, readdirSync } from "node:fs";
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
/** As the browser does for a picture that was copied: a file called image.png, and no words. */
const paste = (app: RunningApp, words = "") => app.measure(`(() => {
	const data = new DataTransfer();
	data.items.add(new File([Uint8Array.from(atob("${PIXEL}"), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
	${words ? `data.setData("text/plain", ${JSON.stringify(words)});` : ""}
	document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
})()`);
const told = (app: RunningApp, name: string) => app.until(`it is said of ${name}`, async () => (await app.front()).notices.includes(`A picture cannot be put into ${name}. Paste it into a Markdown document: it is kept as a file there.`));

test("a picture pasted into a script or a table changes nothing and says why, and in a document's source it is kept as a file", inApp({ files: WELLS }, async (app) => {
	await app.open("Depths.ssl");
	await app.goTo(1);
	await paste(app);
	await told(app, "Depths.ssl");
	expect(await app.look()).not.toMatch(/unsaved|image\.png/i);

	await app.open("registry/wells.csv");
	await app.sees(/tab "wells.csv".*selected/);
	await app.until("a cell has the keyboard", async () => /^td /.test(await app.keyboard()));
	await paste(app);
	await told(app, "wells.csv");
	expect(await app.look()).not.toMatch(/unsaved/i);

	await app.open("WL-7.md");
	await app.click("Source");
	await app.until("its text has the keyboard", async () => /editor/i.test(await app.keyboard()));
	await paste(app);
	await app.sees(/!\[[^\]]*\]\([^)]*pasted-image-[\d-]+\.png\)/);
	const pictures = readdirSync(app.folder, { recursive: true }).filter((each) => /pasted-image-.*\.png$/.test(String(each)));
	expect(pictures).toHaveLength(1);
	expect(existsSync(app.path("image.png"))).toBe(false);
}));
