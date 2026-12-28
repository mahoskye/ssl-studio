// The Blocks view of a script, in the running app: what is changed, moved, put in and taken out there is changed in the
// text, on those lines and no others.
import { expect, test } from "bun:test";
import type { Browser, Point } from "../tools/workday/browser";
import { DOUBLE, inApp, type RunningApp } from "./runningApp";

/** A script as a person left it: a blank too many here and there, a semicolon in a text, a line end of two characters. */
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
		InfoMes("dry;  " + sName);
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
/** A text with some of its pieces replaced, each of which stands in it once. */
const but = (text: string, ...changes: [string, string][]) =>
	changes.reduce((now, [from, to]) => {
		expect(now.split(from).length, from).toBe(2);
		return now.replace(from, () => to);
	}, text);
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

/** Drags, and lets go only when the place shows that it takes what is held (`shown`): `RunningApp.drag` lets go before that. */
const carry = async (app: RunningApp, from: string, end: Point, shown: string) => {
	const { browser, at } = app as unknown as { browser: Browser; at(what: string): Promise<Point> };
	const start = await at.call(app, from);
	const mouse = (type: string, place: Point, more = {}) => browser.send("Input.dispatchMouseEvent", { type, ...place, button: "left", ...more });
	await browser.move(start);
	await mouse("mousePressed", start, { clickCount: 1 });
	for (let step = 1; step <= 4; step++) await mouse("mouseMoved", { x: start.x + ((end.x - start.x) * step) / 4, y: start.y + ((end.y - start.y) * step) / 4 }, { buttons: 1 });
	await app.until(`${shown} is there`, async () => {
		for (const x of [end.x + 1, end.x]) await mouse("mouseMoved", { ...end, x }, { buttons: 1 });
		return app.measure<boolean>(`Boolean(document.querySelector(${JSON.stringify(shown)}))`);
	});
	await mouse("mouseReleased", end, { clickCount: 1 });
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
	await app.keys("up", "enter", "mod+a", "delete", "enter");
	await app.sees("A condition cannot be empty; edit the statement in text to remove it.");
	await app.keys("escape", "mod+z", "mod+z", "mod+s");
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
}));

test("a template of the Palette goes in behind the chosen block, as deep as that stands, and is filled in there and in the text", inApp({ files: { [FILE]: WET } }, async (app) => {
	await blocks(app);
	await app.keys("down", "down", "down", "down", "down", "down");
	await chosen(app, "10 nSum += nRain;");
	await app.click("Palette");
	await app.click(":IF … :ELSE");
	await chosen(app, "11 :IF condition ;");
	await app.keys("mod+s");
	const put = (condition: string, then = "") => but(WET, ["\t\tnSum += nRain;\n", `\t\tnSum += nRain;\n\t\t:IF ${condition};\n${then}\n\t\t:ELSE;\n\n\t\t:ENDIF;\n`]);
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
	// The line end of the last line is left open: the region now takes it away, and should leave one.
	const wanted = `${put("nRain > 9", "\t\t\tnSum += 1;")}\n/* region Wind;\n\n/* endregion;`;
	await app.saved(FILE, (text) => text.trimEnd() === wanted);
}));

test("a procedure is put into a region of its own, and one dragged above it comes with its comment and out of the region it was in", inApp({ files: { [FILE]: WET } }, async (app) => {
	await blocks(app);
	await app.keys("enter");
	await app.click("More block actions");
	await app.click("Wrap in a region…");
	await app.type("Rain");
	await app.keys("enter", "mod+s");
	const wrapped = but(WET, [":PROCEDURE IsWet;", "/* region Rain;\n:PROCEDURE IsWet;"], [":RETURN   .F.;\n:ENDPROC;\n", ":RETURN   .F.;\n:ENDPROC;\n/* endregion;\n"]);
	await app.saved(FILE, wrapped);
	await app.sees("L4 · 18 lines");
	const over = await app.measure<Point>(`(() => { const box = document.querySelector("[aria-label='Drag IsWet']").getBoundingClientRect(); return { x: box.right + 200, y: box.y + box.height / 2 }; })()`);
	await carry(app, "[aria-label='Drag Snow']", over, ".drop, .drop-below");
	await app.keys("mod+s");
	const snow = "/* How deep the snow is;\n:PROCEDURE Snow;\n:RETURN 0;\n:ENDPROC;\n";
	await app.saved(FILE, but(wrapped, [snow, ""], ["/* region Rain;\n", `/* region Rain;\n\n${snow}\n`]));
	await app.keys("mod+z", "mod+s");
	await app.saved(FILE, wrapped);
}));
