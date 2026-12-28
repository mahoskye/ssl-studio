// The everyday tasks `write`, `save` and `designer` (docs/qa/README.md), in the running app: what helps while a script
// is typed, what formats it, and what takes it to STARLIMS.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { REPORT, WELLS } from "./runningProject";

const crlf = (text: string) => text.replaceAll("\n", "\r\n");

/** The cursor at a line and column, as with Ctrl+G. */
const goTo = async (app: RunningApp, line: number, column: number) => {
	await app.keys("ctrl+g");
	await app.type(`${line}:${column}`);
	await app.keys("enter");
	await app.sees(`Line ${line}, column ${column}.`);
};
/** Where a piece of the code stands, for the mouse. */
const inCode = async (app: RunningApp, text: string) => {
	let at: { x: number; y: number } | null = null;
	const find = `(() => {
		for (const line of document.querySelectorAll(".view-lines .view-line")) {
			const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
			for (let node; (node = texts.nextNode()); ) {
				const from = node.data.indexOf(${JSON.stringify(text)});
				if (from < 0) continue;
				const range = document.createRange();
				range.setStart(node, from);
				range.setEnd(node, from + ${text.length});
				const { left, top, width, height } = range.getBoundingClientRect();
				return { x: left + width / 2, y: top + height / 2 };
			}
		}
		return null;
	})()`;
	await app.until(`${text} is in the code`, async () => Boolean((at = await app.measure(find))));
	return at!;
};

test("a call is typed with the box that names its arguments and the list of names, and each line of a block stands where it belongs", inApp({ files: { ...WELLS, "src/Reports/Weekly.ssl": crlf(REPORT) } }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await goTo(app, 8, 1);
	await app.keys("end", "enter");
	await app.type("aAdd(", 40);
	await app.sees(/box: AAdd\(aTarget, vElement\).*Existing array to modify/);
	await app.type("aLines, LimsSt", 40);
	await app.sees(/box: AAdd\(aTarget, vElement\).*Value to append/);
	await app.sees(/suggestion \[\d+\]: LimsString LimsString\(\[vSource\]\)/);
	await app.keys("tab");
	await app.type("(nDepth", 40);
	await app.sees(/box: LimsString\(\[vSource\]\)/);
	// The closing brackets that the editor put there are typed over. Format on save is off: the line without spaces stays.
	await app.type('));\n:IF nDepth > 30;\naAdd(aLines, "deep");\n:ELSE;\nnDepth:=0;\n:ENDIF;');
	await app.keys("mod+s");
	await app.saved("src/Reports/Weekly.ssl", crlf(REPORT.replace("LimsString(nDepth));\n", 'LimsString(nDepth));\n\taAdd(aLines, LimsString(nDepth));\n\t:IF nDepth > 30;\n\t\taAdd(aLines, "deep");\n\t:ELSE;\n\t\tnDepth:=0;\n\t:ENDIF;\n')));
	await app.sees(/tab "Weekly\.ssl" .*selected/);
	await app.sees("No problems");
	expect((await app.front()).notices).toEqual([]);
}));

test("the pointer over a name says what it is: a built-in function, a procedure of another script, a table with its columns", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.hover(await inCode(app, "LimsString"));
	await app.sees(/box: LimsString\(\[vSource\]\).*Converts a value to a string/);
	await app.hover(await inCode(app, "DepthOf"));
	await app.sees(/box: DepthOf.*defined in Depths.*sWell.*Line 6-11/);
	await app.open("Depths.ssl");
	await app.sees("PROCEDURE IsDry");
	await app.hover(await inCode(app, "WELLS"));
	await app.sees(/box: .*tables\.sql.*WELL VARCHAR\(10\) NOT NULL PRIMARY KEY.*DEPTH NUMERIC\(8,2\)/);
}));

const ROUGH = ["/* The gauges;", ":PROCEDURE Level;", ":DECLARE nLevel,aRows;", "nLevel:=1+2;", ":IF nLevel>2;", "nLevel:=nLevel*2;", ":ENDIF;", ":RETURN nLevel;", ":ENDPROC;", "", ":PROCEDURE Flow;", ":DECLARE nFlow;", "nFlow:=3;", ":RETURN nFlow;", ":ENDPROC;", ""];
const TIDY = ["/* The gauges;", ":PROCEDURE Level;", "\t:DECLARE nLevel, aRows;", "", "\tnLevel := 1 + 2;", "", "\t:IF nLevel > 2;", "\t\tnLevel := nLevel * 2 + 1;", "\t:ENDIF;", "", "\t:RETURN nLevel;", ":ENDPROC;", "", ":PROCEDURE Flow;", "\t:DECLARE nFlow;", "", "\tnFlow := 3;", "\tnFlow := nFlow * 2;", "", "\t:RETURN nFlow;", ":ENDPROC;", ""];

test("with format on save only the lines that were changed are formatted, and Format does the whole file in one step back", inApp({ files: { ...WELLS, "src/Wells/Gauges.v2.ssl": ROUGH.join("\r\n") }, settings: { formatOnSave: true } }, async (app) => {
	await app.open("Gauges.v2.ssl");
	await app.sees("PROCEDURE Level");
	await goTo(app, 6, 17);
	await app.type("+1");
	await goTo(app, 13, 10);
	await app.type("\nnFlow:=nFlow*2;");
	await app.keys("mod+s");
	const saved = ROUGH.with(5, "\t\tnLevel := nLevel * 2 + 1;").toSpliced(13, 0, "\tnFlow := nFlow * 2;", "").join("\r\n");
	await app.saved("src/Wells/Gauges.v2.ssl", saved);
	await app.sees(/tab "Gauges\.v2\.ssl" .*selected/);
	await app.keys("mod+shift+i");
	await app.sees("20 |     :RETURN nFlow;");
	expect(app.disk("src/Wells/Gauges.v2.ssl")).toBe(saved);
	await app.keys("mod+z");
	// As it was saved: nothing is unsaved.
	await app.sees(/tab "Gauges\.v2\.ssl" .*selected/);
	await app.keys("mod+shift+i", "mod+s");
	await app.saved("src/Wells/Gauges.v2.ssl", TIDY.join("\r\n"));
}));

test("Copy for Designer takes what is chosen, else the procedure with the cursor, else the file, formatted, and leaves the file as it is", inApp({ files: { ...WELLS, "src/Wells/Gauges.v2.ssl": ROUGH.join("\r\n") } }, async (app) => {
	await app.open("Gauges.v2.ssl");
	await app.sees("PROCEDURE Level");
	await goTo(app, 14, 3);
	await app.keys("mod+shift+c");
	await app.sees("Copied the procedure Flow, formatted, for Designer.");
	const copied = async () => (await app.clipboard()).replaceAll("\r\n", "\n");
	expect(await copied()).toBe(":PROCEDURE Flow;\n\t:DECLARE nFlow;\n\n\tnFlow := 3;\n\n\t:RETURN nFlow;\n:ENDPROC;\n");
	await goTo(app, 3, 1);
	await app.keys("shift+end", "mod+shift+c");
	await app.sees("Copied the selection, formatted, for Designer.");
	expect((await copied()).trim()).toBe(":DECLARE nLevel, aRows;");
	await goTo(app, 10, 1);
	await app.command("copy for designer");
	await app.sees("Copied the file, formatted, for Designer.");
	expect(await copied()).toBe(TIDY.join("\n").replace(" * 2 + 1", " * 2").replace("\tnFlow := nFlow * 2;\n", ""));
	await app.sees(/tab "Gauges\.v2\.ssl" .*selected/);
	expect(app.disk("src/Wells/Gauges.v2.ssl")).toBe(ROUGH.join("\r\n"));
	expect(await app.keyboard()).toBe("the code editor");
}));
