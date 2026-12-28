// The everyday task `fix` (docs/qa/README.md), in the running app: what is wrong is listed, gone to and put right, one
// by one and all at once, and the list shows what is asked for.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { WELLS } from "./runningProject";

const crlf = (...lines: string[]) => lines.join("\r\n");
/** Three errors a fix is known for, and a note that is left to a person. */
const WET = crlf("/* Which stations are wet;", ":PROCEDURE IsWet;", ":PARAMETERS nRain, nSnow, sName;", ':DEFAULT sName, "";', "", "\t:IF nRain > 2 AND nSnow > 1 AND nSnow < 9;", "\t\t:RETURN .T.;", "\t:ENDIF;", "", '\t:IF sName = "Ridge" OR nRain == 0;', "\t\t:RETURN .F.;", "\t:ENDIF;", "", "\t:RETURN .F.;", ":ENDPROC;", "");
const FILES = { ...WELLS, "src/Rain/Wet.ssl": WET };
const LIST = "[aria-label='Problems in workspace']";

/** The rows of the list, each as its rule and its place. */
const rows = async (app: RunningApp) => [...(await app.look(LIST)).matchAll(/option ".*? (\w+) (\d+:\d+)"/g)].map(([, rule, place]) => `${rule} ${place}`);

test("F8 goes to each problem, a quick fix mends the one with the cursor, and Fix All the rest that can be, in one step back", inApp({ files: FILES }, async (app) => {
	await app.open("Wet.ssl");
	await app.sees('tab "PROBLEMS 4"');
	expect(await rows(app)).toEqual(["bare_logical_operator 6:16", "bare_logical_operator 6:30", "bare_logical_operator 10:22", "equals_vs_strict_equals 10:12"]);
	// The errors come before the note, though that stands before the last of them.
	for (const place of ["6, column 16", "6, column 30", "10, column 22", "10, column 12"]) {
		await app.keys("f8");
		await app.sees(`Line ${place}.`);
	}
	await app.keys("shift+f8");
	await app.sees("Line 10, column 22.");
	await app.keys("escape", "mod+.");
	/** The list of fixes is the editor's, and in no words of the screen. */
	await app.until("the fixes are offered", () => app.measure(`/\\.OR\\./.test(document.querySelector(".action-widget")?.innerText ?? "")`));
	await app.keys("enter");
	await app.sees('tab "PROBLEMS 3"');
	const once = WET.replace('" OR ', '" .OR. ');
	await app.keys("mod+s");
	await app.saved("src/Rain/Wet.ssl", once);
	await app.command("Fix all auto");
	await app.sees("Fixed 2 auto-fixable SSL issues in Wet.ssl. 1 problem is left to fix by hand.");
	await app.keys("mod+s");
	await app.saved("src/Rain/Wet.ssl", once.replaceAll(" AND ", " .AND. "));
	expect(await rows(app)).toEqual(["equals_vs_strict_equals 10:12"]);
	await app.command("Fix all auto");
	await app.sees("No auto-fixable SSL issues found in Wet.ssl. 1 problem is left to fix by hand.");
	await app.keys("mod+z", "mod+s");
	await app.saved("src/Rain/Wet.ssl", once);
}));

test("a row of Problems leads to its place, and the list is narrowed by text and kind and is whole again without them", inApp({ files: FILES }, async (app) => {
	await app.open("Wells/Depths.ssl");
	await app.open("Wet.ssl");
	await app.sees('tab "PROBLEMS 4+1"');
	await app.click("For strings, '=' does prefix matching");
	// The sign the row speaks of is chosen, with the cursor behind it.
	await app.sees("Line 10, column 13.");
	expect(await app.keyboard()).toBe("the code editor");
	await app.click(".problems-wrap [title='Expand other project files']");
	await app.until("the note of the other file is there", async () => (await rows(app)).length === 5);
	await app.click("Filter Problems");
	await app.click("Show Errors");
	await app.until("the notes are left", async () => (await rows(app)).join() === "equals_vs_strict_equals 10:12,spaced_skip_commas 10:59");
	await app.click("Filter Problems");
	await app.click(await app.in("[role=menu]", "Filter by Text…"));
	await app.type("skip");
	await app.until("one is left", async () => (await rows(app)).join() === "spaced_skip_commas 10:59");
	// What is hidden is still counted: the file has its errors.
	await app.sees("3 errors, 0 warnings. Show Problems.");
	await app.keys("escape");
	// The second Escape puts the box away. (While it stands empty with the keyboard, the first click on the filter below is lost: R17.)
	await app.keys("escape");
	await app.seesNo("Filter problems by message");
	await app.until("the notes are left again", async () => (await rows(app)).length === 2);
	await app.click('[title="Remove filter: Errors hidden"]');
	await app.until("all are back", async () => (await rows(app)).length === 5);
	await app.click("View problems as Table");
	/** The rows of the table, each by its place. */
	const places = async () => [...(await app.look("[aria-label='Problems table']")).matchAll(/option ".*\[(\d+, \d+)/g)].map(([, place]) => place).join(" | ");
	await app.until("the worst first", async () => (await places()) === "6, 16 | 6, 30 | 10, 22 | 10, 12 | 10, 59");
	await app.click('[title="Sort by message"]');
	await app.until("by their words", async () => (await places()) === "10, 12 | 10, 59 | 6, 16 | 6, 30 | 10, 22");
	await app.click('[title="Sort by message"]');
	await app.until("and the other way round", async () => (await places()) === "10, 22 | 6, 16 | 6, 30 | 10, 59 | 10, 12");
	await app.click("Spaced skip-commas");
	await app.sees(/tab "Depths\.ssl" .*selected/);
	await app.sees(/Line 10, column 6\d\./);
}));
