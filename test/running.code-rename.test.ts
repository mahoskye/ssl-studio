// The everyday task `rename` (docs/qa/README.md), in the running app: a name changed from the editor, through all its callers.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";
import { DEPTHS, REPORT, WELLS } from "./runningProject";

/** Another name for what the cursor is on, with F2 and its box. */
const rename = async (app: RunningApp, from: string, to: string) => {
	await app.keys("f2");
	// The box is the editor's: what it holds is in no words of the screen. It has the keyboard a moment after it is there.
	await app.until(`the box for a new name holds ${from}`, async () => (await app.measure<string | undefined>(`document.activeElement?.matches(".rename-box input") ? document.activeElement.value : undefined`)) === from);
	await app.keys("mod+a");
	await app.type(to);
	await app.keys("enter");
};

const OLD = "/* The old depths;\r\n:PROCEDURE DepthOf;\r\n:RETURN 0;\r\n:ENDPROC;\r\n";
/** Calls the same procedure in other letters, and one of that name in another script. */
const DRY = ':PROCEDURE Dry;\r\n:DECLARE nDepth, nOld;\r\n\r\n\tnDepth := ExecFunction("wells.depths.depthof", {"W-02"});\r\n\tnOld := ExecFunction("Old.Depths.DepthOf", {"W-02"});\r\n\r\n\t:RETURN nDepth - nOld;\r\n:ENDPROC;\r\n';
const FILES = { ...WELLS, "src/Old/Depths.ssl": OLD, "src/Reports/Dry.ssl": DRY };

test("a procedure renamed at one of its calls has the new name at all of them, in closed scripts too, and one of the same name elsewhere keeps its own", inApp({ files: FILES }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(7, 42);
	await rename(app, "DepthOf", "DepthBelow");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 3 files, which are not saved yet.");
	// The comment over the procedure is nobody's to change but the developer's.
	await app.sees("“DepthOf” is still written in 1 comment.");
	expect([app.disk("src/Wells/Depths.ssl"), app.disk("src/Reports/Dry.ssl")]).toEqual([DEPTHS, DRY]);
	await app.sees(/tab "Weekly\.ssl, unsaved changes" .*selected/);
	await app.sees('tab "Depths.ssl, unsaved changes"');
	await app.click("Show");
	await app.sees(/textbox "Search.*= "DepthOf"/);
	await app.keys("mod+alt+s");
	await app.saved("src/Reports/Weekly.ssl", REPORT.replace("DepthOf", "DepthBelow"));
	await app.saved("src/Reports/Dry.ssl", DRY.replace("depthof", "DepthBelow"));
	await app.saved("src/Wells/Depths.ssl", DEPTHS.replace("PROCEDURE DepthOf", "PROCEDURE DepthBelow").replace('"DepthOf"', '"DepthBelow"'));
	expect(app.disk("src/Old/Depths.ssl")).toBe(OLD);
}));

test("undoing a rename asks for the other files: Cancel calls it off, one file alone is said to differ, and the rest follow or come again", inApp({ files: FILES }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(7, 42);
	await rename(app, "DepthOf", "DepthBelow");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 3 files");
	await app.keys("mod+z");
	await app.sees("Undo the rename of “DepthOf” to “DepthBelow” in the 2 other files too?");
	await app.keys("escape");
	await app.sees("Wells.Depths.DepthBelow");
	await app.keys("mod+z");
	await app.click("Only in Weekly.ssl");
	await app.sees("“DepthOf” is back in Weekly.ssl, and 2 files still have “DepthBelow”: Dry.ssl; Depths.ssl.");
	await app.sees('"Wells.Depths.DepthOf"');
	await app.seesNo("Renamed “DepthOf”");
	await app.sees('tab "Dry.ssl, unsaved changes"');
	await app.click("Undo there too");
	await app.sees("“DepthOf” is back in all 3 files.");
	await app.seesNo("unsaved changes");
	// Done again, it is done in every file, and nothing is asked.
	await app.keys("mod+1");
	await app.keys("mod+shift+z");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 3 files, which are not saved yet.");
	expect((await app.front()).dialogs).toEqual([]);
	// The Explorer has a button of the same words.
	await app.click(".toast-action");
	await app.saved("src/Wells/Depths.ssl", DEPTHS.replace("PROCEDURE DepthOf", "PROCEDURE DepthBelow").replace('"DepthOf"', '"DepthBelow"'));
	await app.saved("src/Reports/Dry.ssl", DRY.replace("depthof", "DepthBelow"));
}));

test("the box for a new name has the keyboard also where the window is drawn late, and what is typed goes into it and not into the script", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(7, 42);
	// As on a machine that is busy: whatever is to be drawn is drawn 0.4 s after its time.
	await app.measure("void ((draw) => (window.requestAnimationFrame = (what) => draw(() => setTimeout(() => what(performance.now()), 400))))(window.requestAnimationFrame.bind(window))");
	await rename(app, "DepthOf", "DepthBelow");
	await app.sees("Renamed “DepthOf” to “DepthBelow” in 2 files, which are not saved yet.");
}));

test("a name that cannot be is refused with its reason, and a parameter is renamed in its own procedure only", inApp({ files: WELLS }, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("PROCEDURE IsDry");
	await app.goTo(13, 14);
	await rename(app, "IsDry", "DepthOf");
	await app.sees("Cannot rename: 'DepthOf' is already used where this symbol is.");
	await rename(app, "IsDry", "Is Dry");
	await app.sees("Cannot rename: 'Is Dry' is not a name rename gives");
	await app.sees(/tab "Depths\.ssl" .*selected/);
	await app.goTo(17, 33);
	await rename(app, "sWell", "sKey");
	await app.sees(/tab "Depths\.ssl, unsaved changes"/);
	await app.keys("mod+s");
	const [first, second] = [DEPTHS.slice(0, DEPTHS.indexOf(":PROCEDURE IsDry")), DEPTHS.slice(DEPTHS.indexOf(":PROCEDURE IsDry"))];
	await app.saved("src/Wells/Depths.ssl", first + second.replaceAll("sWell", "sKey"));
	await app.keys("mod+z");
	await app.sees(/tab "Depths\.ssl, unsaved changes"/);
	// It is in the one file: to take it back nothing is asked, and nothing is said of either.
	const { dialogs, notices } = await app.front();
	expect([...dialogs, ...notices.filter((said) => !said.startsWith("Cannot rename"))]).toEqual([]);
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", DEPTHS);
}));

test("the pointer marks one of the ways to undo a rename in a script with a long name, and Enter takes the one that is marked", inApp({ files: { ...WELLS, "src/Reports/WeeklyListOfObservationWells.ssl": WELLS["src/Reports/Weekly.ssl"]! } }, async (app) => {
	const script = "src/Reports/WeeklyListOfObservationWells.ssl";
	await app.open("WeeklyListOfObservationWells.ssl");
	await app.sees("PROCEDURE Weekly");
	await app.goTo(7, 42);
	await rename(app, "DepthOf", "Depth");
	await app.sees("Renamed “DepthOf” to “Depth” in 3 files");
	await app.keys("mod+z");
	await app.sees(/option "Undo in all 3 files" \(selected\)/);
	await app.hover("Only in WeeklyListOfObservationWells.ssl");
	await app.sees(/option "Only in WeeklyListOfObservationWells\.ssl" \(selected\)/);
	await app.keys("enter");
	await app.sees("and 2 files still have “Depth”");
	expect((await app.front()).dialogs).toEqual([]);
	await app.command("Save all");
	await app.saved("src/Reports/Weekly.ssl", WELLS["src/Reports/Weekly.ssl"]!.replace("DepthOf", "Depth"));
	await app.saved("src/Wells/Depths.ssl", DEPTHS.replace("PROCEDURE DepthOf", "PROCEDURE Depth").replace('"DepthOf"', '"Depth"'));
	expect(app.disk(script)).toBe(WELLS["src/Reports/Weekly.ssl"]!);
}));
