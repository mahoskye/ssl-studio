// What a start waits for (ADR 0136): the files that the first page names, which the desktop app's window is handed one
// after another. Bytes and not seconds, for those are the same on every machine.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { built, firstFiles } from "./runningApp";

test("the first page is read in under 8 MB, and the rest lies beside it", async () => {
	const page = await built();
	const first = firstFiles(page);
	const size = first.reduce((sum, file) => sum + statSync(join(page, file)).size, 0);
	// 10.06 MB before, 7.68 MB when this was written. More than 8: something in src/view/pieces.ts is named by a plain import again.
	expect(size).toBeLessThan(8_000_000);
	expect(size).toBeGreaterThan(4_000_000);
	const text = (files: string[]) => files.map((file) => readFileSync(join(page, file), "utf8")).join("\n");
	const beside = readdirSync(join(page, "assets")).filter((name) => name.endsWith(".js")).map((name) => `assets/${name}`).filter((file) => !first.includes(file));
	// A word of the terminal, of the documents' editor, of the tables, of Settings: each is there, and not in what is read first.
	for (const word of ["xterm-helper-textarea", "cm-md-host", "cell-selected", "settings-modal-head"]) expect([word, text(beside).includes(word)]).toEqual([word, true]);
	expect(text(first)).not.toContain("xterm-helper-textarea\",");
	// Suggestions written into the line in grey are not in the app at all.
	expect(text([...first, ...beside])).not.toContain("editor.action.inlineSuggest.trigger");
});
