// Every command that opens a box, a list or the terminal has the keys that are pressed before it is there (ADR 0130), in the running app.
// The commands are read from the source, so that a new one is asked too.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inApp, type RunningApp } from "./runningApp";
import { REPORT, WELLS } from "./runningProject";

const SOURCE = readFileSync(join(import.meta.dir, "../src/view/commands.ts"), "utf8");
const table = SOURCE.slice(SOURCE.indexOf("export const commands: Command[] = ["));
const COMMANDS = [...table.slice(0, table.indexOf("\n];")).matchAll(/\{ id: "([^"]+)", label: "([^"]+)"(.*)/g)].map(([, id, label, rest]) => ({ id: id!, label: label!, holds: label!.endsWith("…") || rest!.includes("opens: true") }));
/** These leave the project or the page: nothing could be asked after them. */
const LEAVES = ["new-window", "close-workspace", "print-doc", "lsp-restart"];
const ASKED = COMMANDS.filter(({ id }) => !LEAVES.includes(id));
const HOLDING = ASKED.filter(({ holds }) => holds);
const OTHERS = ASKED.filter(({ holds }) => !holds);

const files = { ...WELLS, "docs/plans/round.plan.json": "{}\n" };
const before = (_folder: string, git: (...args: string[]) => string) => {
	git("switch", "-q", "-c", "WL-9-rain");
	git("commit", "-q", "--allow-empty", "-m", "Rain");
	git("tag", "v1");
	git("switch", "-q", "main");
};
/** What has the keyboard, what is written there, and what was written into the script. */
const NOW = `(() => {
	const at = document.activeElement;
	const box = at?.matches("input, textarea:not(.inputarea, .ime-text-area, .xterm-helper-textarea), .xterm-helper-textarea") ? at : null;
	// A question with buttons alone, as a pull asks, takes no letters.
	const dialog = document.querySelector("[role=dialog]:has(input, textarea, [role=listbox])");
	const all = [...document.querySelectorAll(".monaco-editor .view-line")].map((line) => line.textContent).join("\\n");
	return { opened: Boolean(box || dialog), box: box ? { is: box.className || box.type, says: box.value ?? "" } : null, dialog: dialog?.getAttribute("aria-label") ?? "", script: /zq|^z|^q/m.test(all) };
})()`;
type Now = { opened: boolean; box: { is: string; says: string } | null; dialog: string; script: boolean };

/** From the script in front, a command by its name, and `keys` right behind Enter. */
const run = async (app: RunningApp, label: string, keys: string[]): Promise<Now> => {
	for (let tries = 0; tries < 4 && (await app.measure<boolean>("Boolean(document.querySelector('[role=dialog], [role=menu]'))")); tries++) await app.keys("escape");
	if (!(await app.measure<boolean>("document.activeElement?.closest('.monaco-editor') && document.querySelector('[role=tab][aria-selected=true]')?.textContent.includes('Weekly.ssl')"))) await app.open("Weekly.ssl");
	await app.keys("mod+shift+p");
	await app.until("the list is open", async () => (await app.keyboard()).startsWith("combobox"));
	await app.type(label, 0);
	const is = await app.measure<string>(`document.querySelector("[role=dialog] [role=option][aria-selected=true] .label")?.textContent ?? ""`);
	if (is !== label) throw new Error(`The list of commands has "${is}" first for "${label}".`);
	await app.quickly("enter", ...keys);
	await app.measure("new Promise((done) => setTimeout(done, 350))");
	return app.measure<Now>(NOW);
};

const PARTS = 4;
/** Some thirty commands in each, at a second or two for one. */
const LONG = 300_000;
const HELD = (part: number) => inApp({ files, git: true, before }, async (app) => {
	const wrong: string[] = [];
	for (const { label } of HOLDING.filter((_, at) => at % PARTS === part)) {
		const now = await run(app, label, ["z", "q"]);
		if (now.script) wrong.push(`${label}: in the script`), await app.keys("escape", "mod+z", "mod+z");
		else if (now.box && !now.box.is.includes("xterm") && !now.box.says.includes("zq")) wrong.push(`${label}: ${now.dialog || now.box.is} has “${now.box.says}”`);
	}
	expect(wrong).toEqual([]);
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(REPORT);
});
const SILENT = (part: number) => inApp({ files, git: true, before }, async (app) => {
	const wrong: string[] = [];
	for (const { label } of OTHERS.filter((_, at) => at % PARTS === part)) {
		const now = await run(app, label, []);
		if (now.opened) wrong.push(`${label}: ${now.dialog || now.box?.is}`);
	}
	expect(wrong).toEqual([]);
});
test("what is typed right after a command that opens something is in what it opens, and nothing of it is in the script (1 of 4)", HELD(0), LONG);
test("what is typed right after a command that opens something is in what it opens, and nothing of it is in the script (2 of 4)", HELD(1), LONG);
test("what is typed right after a command that opens something is in what it opens, and nothing of it is in the script (3 of 4)", HELD(2), LONG);
test("what is typed right after a command that opens something is in what it opens, and nothing of it is in the script (4 of 4)", HELD(3), LONG);
test("a command that does not say so opens nothing to write in (1 of 4)", SILENT(0), LONG);
test("a command that does not say so opens nothing to write in (2 of 4)", SILENT(1), LONG);
test("a command that does not say so opens nothing to write in (3 of 4)", SILENT(2), LONG);
test("a command that does not say so opens nothing to write in (4 of 4)", SILENT(3), LONG);
