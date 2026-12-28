// The Blocks view of a script, in the running app: what is changed, moved, put in and taken out there is changed in the
// text, on those lines and no others.
import { expect, test } from "bun:test";
import type { Point } from "../tools/workday/browser";
import { but, DOUBLE, inApp, type RunningApp } from "./runningApp";

/** A script as a person left it: a blank too many here and there, a semicolon in a text, a statement over two lines. */
const WET = `/* Which stations are wet;

:PROCEDURE IsWet;
:PARAMETERS nRain, sName;
:DEFAULT sName, "";
:DECLARE i, nSum;

	nSum := 0;
	:FOR i := 1 :TO 3;
		nSum += nRain;
	:NEXT;

	:IF nSum > 2 .AND. nRain > 1;
		:RETURN .T.;
	:ELSE;
		InfoMes("dry;  "
			+ sName);
	:ENDIF;

	:RETURN   .F.;
:ENDPROC;

/* region Snow;
/* How deep the snow is;
:PROCEDURE Snow;
:RETURN 0;
:ENDPROC;
/* endregion;
`;
const FILE = "src/Rain/Wet.v2.ssl";
/** The block that is chosen: how its words begin, after the number of its line. */
const chosen = (app: RunningApp, words: string) => {
	let now = "";
	return app.until(() => `chosen is ${words}. It is ${now}`, async () => {
		now = await app.measure<string>(`(document.querySelector("[aria-label^='Script and procedure'] .selected")?.innerText ?? "").replace(/[\\uE000-\\uF8FF\\s]+/g, " ").trim()`);
		return now.startsWith(words);
	});
};
/** Opens the script, and its blocks with the code of the procedure IsWet shown. */
const blocks = async (app: RunningApp) => {
	await app.open(FILE);
	await app.click("Blocks");
	await app.until("the blocks have the keyboard", async () => (await app.keyboard()).startsWith('group "Script and procedure workbench'));
	await app.keys("down");
	await chosen(app, "IsWet");
	await app.keys("enter");
	await app.sees("InfoMes", "[aria-label^='Script and procedure']");
};

test("a condition and a statement edited in the blocks are changed in the text on their own lines, and an empty condition is refused", inApp({ files: { [FILE]: WET.replaceAll("\n", "\r\n") } }, async (app) => {
	await blocks(app);
	await app.keys("down", "down", "down", "down", "down", "down", "down", "down");
	await chosen(app, "13 :IF");
	await app.keys("enter");
	await app.sees('textbox "Condition in line 13" (= "nSum > 2 .AND. nRain > 1", HAS THE KEYBOARD)');
	await app.keys("end");
	await app.type(' .OR. sName=="Mill;"');
	await app.keys("enter", "down", "enter");
	await app.sees('textbox "Line 14" (= ":RETURN .T.;", HAS THE KEYBOARD)');
	await app.keys("mod+a");
	await app.type(":RETURN nSum>3;");
	await app.keys("mod+enter", "mod+s");
	const wanted = but(WET, ["nRain > 1;", 'nRain > 1 .OR. sName == "Mill;";'], [":RETURN .T.;", ":RETURN nSum > 3;"]);
	await app.saved(FILE, wanted.replaceAll("\n", "\r\n"));
	// All the lines of a statement are in the box, and all of them are what it was.
	await app.keys("down", "down");
	await chosen(app, '16 InfoMes("dry;');
	await app.keys("enter");
	expect(await app.measure<string>("document.activeElement.value")).toBe('\t\tInfoMes("dry;  "\n\t\t\t+ sName);');
	await app.keys("mod+a");
	await app.type("InfoMes(sName);");
	await app.keys("mod+enter", "mod+s");
	await app.saved(FILE, but(wanted, ['InfoMes("dry;  "\n\t\t\t+ sName);', "InfoMes(sName);"]).replaceAll("\n", "\r\n"));
	await app.keys("up", "up", "up", "enter", "mod+a", "delete", "enter");
	await app.sees("A condition cannot be empty; edit the statement in text to remove it.");
	await app.keys("escape", "mod+z", "mod+z", "mod+z", "mod+s");
	await app.saved(FILE, WET.replaceAll("\n", "\r\n"));
}));

test("a statement and a whole procedure are moved past what is beside them, nothing else is touched, and what is deleted is asked about", inApp({ files: { [FILE]: WET } }, async (app) => {
	await blocks(app);
	await app.keys("down", "down", "down", "down");
	await chosen(app, "8 nSum := 0;");
	await app.keys("alt+down");
	await chosen(app, "11 nSum := 0;");
	await app.keys("mod+s");
	await app.saved(FILE, but(WET, ["\tnSum := 0;\n\t:FOR i := 1 :TO 3;\n\t\tnSum += nRain;\n\t:NEXT;\n", "\t:FOR i := 1 :TO 3;\n\t\tnSum += nRain;\n\t:NEXT;\n\tnSum := 0;\n"]));
	await app.keys("alt+up");
	await chosen(app, "8 nSum := 0;");
	await app.keys("home", "down");
	await chosen(app, "IsWet");
	await app.keys("alt+down");
	await app.keys("mod+s");
	// It goes past the whole region, not into it.
	const [head, wet, snow] = [WET.slice(0, WET.indexOf(":PROCEDURE IsWet")), WET.slice(WET.indexOf(":PROCEDURE IsWet"), WET.indexOf("/* region")), WET.slice(WET.indexOf("/* region"))];
	await app.saved(FILE, `${head}${snow}\n${wet.trimEnd()}\n`);
	await chosen(app, "IsWet");
	await app.keys("mod+z");
	// The keys go by the blocks as they were until the text is read again (R39).
	await app.sees('button "4" {Line 4 ');
	await app.keys("down", "down", "down", "down");
	await chosen(app, "8 nSum := 0;");
	await app.keys("delete");
	await app.sees("Delete lines 8-8? Undo brings it back.");
	await app.keys("escape", "delete");
	await app.click("Delete");
	await chosen(app, "8 :FOR");
	await app.keys("mod+s");
	await app.saved(FILE, but(WET, ["\tnSum := 0;\n", ""]));
	await app.keys("mod+z", "mod+s");
	await app.saved(FILE, WET);
	await chosen(app, "8 nSum := 0;");
	// After the last one it is the one before that is gone on with.
	await app.keys(...Array(9).fill("down"));
	await chosen(app, "20 :RETURN .F.;");
	await app.keys("delete");
	await app.click("Delete");
	await chosen(app, "13 :IF");
	await app.keys("mod+s");
	await app.saved(FILE, but(WET, ["\t:RETURN   .F.;\n", ""]));
}));

test("a template of the Palette goes in behind the chosen block, as deep as that stands, and is filled in there and in the text", inApp({ files: { [FILE]: WET.slice(0, -1) } }, async (app) => {
	await blocks(app);
	await app.keys("down", "down", "down", "down", "down", "down");
	await chosen(app, "10 nSum += nRain;");
	await app.click("Palette");
	await app.click(":IF … :ELSE");
	await chosen(app, "11 :IF condition ;");
	await app.keys("mod+s");
	// The last line has no end here: where it has one, a new region takes it away (R38).
	const put = (condition: string, then = "") => but(WET.slice(0, -1), ["\t\tnSum += nRain;\n", `\t\tnSum += nRain;\n\t\t:IF ${condition};\n${then}\n\t\t:ELSE;\n\n\t\t:ENDIF;\n`]);
	await app.saved(FILE, put("condition"));
	await app.click(".selected .b-cond", DOUBLE);
	await app.sees('textbox "Condition in line 11" (= "condition", HAS THE KEYBOARD)');
	await app.keys("mod+a");
	await app.type("nRain>9");
	await app.keys("enter");
	await chosen(app, "11 :IF nRain > 9 ;");
	// The text has its cursor on the same line.
	await app.click("Text");
	await app.sees("Line 11, column");
	await app.until("the text has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.keys("down");
	await app.type("\t\t\tnSum += 1;");
	await app.click("Blocks");
	await chosen(app, "12 nSum += 1;");
	await app.click("Add to script");
	await app.click("New Region…");
	await app.type("Wind");
	await app.keys("enter");
	await app.keys("mod+s");
	await app.saved(FILE, `${put("nRain > 9", "\t\t\tnSum += 1;")}\n\n/* region Wind;\n\n/* endregion;`);
}));

const TOLD = but(WET, [":PROCEDURE IsWet;", "/* It is wet from 3 mm\n   in three days;\n:PROCEDURE IsWet;"]);

test("a procedure is put with its comment into a region of its own, and one dragged above it comes with its comment and out of the region it was in", inApp({ files: { [FILE]: TOLD } }, async (app) => {
	await blocks(app);
	await app.keys("enter");
	await app.click("More block actions");
	await app.click("Wrap in a region…");
	await app.type("Rain");
	await app.keys("enter", "mod+s");
	const wrapped = but(TOLD, ["/* It is wet", "/* region Rain;\n/* It is wet"], [":RETURN   .F.;\n:ENDPROC;\n", ":RETURN   .F.;\n:ENDPROC;\n/* endregion;\n"]);
	await app.saved(FILE, wrapped);
	await app.sees("1 procedure · 23 lines");
	const over = await app.measure<Point>(`(() => { const box = document.querySelector("[aria-label='Drag IsWet']").getBoundingClientRect(); return { x: box.right + 200, y: box.y + box.height / 2 }; })()`);
	await app.drag("[aria-label='Drag Snow']", over, ".drop, .drop-below");
	await app.keys("mod+s");
	const snow = "/* How deep the snow is;\n:PROCEDURE Snow;\n:RETURN 0;\n:ENDPROC;\n";
	await app.saved(FILE, but(wrapped, [snow, ""], ["/* region Rain;\n", `/* region Rain;\n\n${snow}\n`]));
	await app.keys("mod+z", "mod+s");
	await app.saved(FILE, wrapped);
}));
