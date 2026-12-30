// A paste that comes before the file that it is meant for has the keyboard (ADR 0130), in the running app: it is what was copied, or it is not taken.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS, REPORT, WELLS } from "./runningProject";

const SCRIPT = '\tsSql := "SELECT WELL, NAME\n\t\tFROM WELLS\n\t\tWHERE DEPTH > ?";\n\t:IF bDry;\n\t\t/* it is dry (or\n\t\t   nearly so);\n\t\tDoProc("Mark", {sWell});\n\t:ENDIF;\n';
const QUERY = "\tSELECT 'a (\n\t\t  b'\n\tFROM WELLS\n";
const WORDS = "- one\n  - two\n\n```\n\tx (y\n```\n";
const FILES: Record<string, { file: string; copied: string; then: string }> = {
	"Depths.ssl": { file: "src/Wells/Depths.ssl", copied: SCRIPT, then: SCRIPT + DEPTHS },
	"DeepWells.sql": { file: "src/DataSources/Wells/DeepWells.sql", copied: QUERY, then: QUERY + WELLS["src/DataSources/Wells/DeepWells.sql"] },
	"AGENTS.md": { file: "AGENTS.md", copied: WORDS, then: WORDS + WELLS["AGENTS.md"] },
	"wells.csv": { file: "registry/wells.csv", copied: "P\tQ\nR\tS", then: 'P,Q,12.50,"deep, slow"\r\nR,S,8.10,\r\n' },
};
/** Asks for a file with Ctrl+P, and does something so many ms after Enter. */
const after = async (app: RunningApp, name: string, ms: number, then: () => Promise<unknown>) => {
	await app.keys("mod+p");
	await app.until("the list is open", async () => (await app.keyboard()).startsWith("combobox"));
	await app.type(name);
	await app.until(`${name} is chosen`, () => app.measure<boolean>(`document.querySelector("[role=dialog] [role=option][aria-selected=true]")?.textContent.includes(${JSON.stringify(name)}) ?? false`));
	if (!ms) return void (await Promise.all([app.quickly("enter"), then()]));
	const enter = app.quickly("enter");
	await Bun.sleep(ms);
	await then();
	await enter;
};

const AS_COPIED = (name: string) => async () => {
	const { file, copied, then } = FILES[name]!;
	for (const ms of [0, 30, 80, 150, 250]) {
		await inApp({ files: WELLS }, async (app) => {
			await app.open("Weekly.ssl");
			await app.sees("PROCEDURE Weekly");
			await app.measure(`navigator.clipboard.writeText(${JSON.stringify(copied)})`);
			await after(app, name, ms, () => app.quickly("mod+v"));
			await app.sees(new RegExp(`tab "${name.replace(".", "\\.")}, unsaved changes" .*selected`));
			await app.keys("mod+s");
			await app.saved(file, name.endsWith(".csv") ? (text) => text.includes(then) : then);
			expect({ ms, before: app.disk("src/Reports/Weekly.ssl") }).toEqual({ ms, before: REPORT });
		})();
	}
};
test("what is pasted into a script right after it was asked for is byte for byte what was copied, however soon it comes", AS_COPIED("Depths.ssl"));
test("what is pasted into a query right after it was asked for is byte for byte what was copied", AS_COPIED("DeepWells.sql"));
test("what is pasted into a document right after it was asked for is byte for byte what was copied", AS_COPIED("AGENTS.md"));
test("cells that are pasted into a table right after it was asked for are in its cells", AS_COPIED("wells.csv"));

test("a picture that is pasted into a document right after it was asked for is there", async () => {
	for (const ms of [0, 80]) {
		await inApp({ files: WELLS }, async (app) => {
			await app.open("Weekly.ssl");
			await app.sees("PROCEDURE Weekly");
			await app.measure(`(async () => {
				const canvas = Object.assign(document.createElement("canvas"), { width: 4, height: 4 });
				canvas.getContext("2d").fillRect(0, 0, 4, 4);
				await navigator.clipboard.write([new ClipboardItem({ "image/png": await new Promise((done) => canvas.toBlob(done)) })]);
			})()`);
			await after(app, "AGENTS.md", ms, () => app.quickly("mod+v"));
			await app.sees(/tab "AGENTS\.md, unsaved changes" .*selected/);
			await app.keys("mod+s");
			await app.saved("AGENTS.md", (text) => /!\[.*\.png/.test(text));
			expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
		})();
	}
});
