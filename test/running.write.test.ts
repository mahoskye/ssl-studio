// The everyday tasks `write`, `save` and `close` (docs/qa/README.md), in the running app.
import { expect, test } from "bun:test";
import { inApp } from "./runningApp";
import { DEPTHS, WELLS } from "./runningProject";

test("what completion offers is taken while a call is typed, and the file is saved with it and no other change", inApp({ files: WELLS }, async (app) => {
	await app.open("Depths.ssl");
	await app.sees("code editor");
	await app.keys("mod+end");
	await app.type(":PROCEDURE Deepest;\n:DECLARE nDepth;\n\nnDepth := DoProc(\"DepthOf\", {\"W-03\"});\n\n:RETURN ");
	await app.type("nDep", 60);
	await app.sees(/suggestion \[\d+\]: nDepth/);
	await app.keys("enter");
	await app.type(";\n:ENDPROC;\n");
	await app.keys("mod+s");
	await app.saved("src/Wells/Depths.ssl", (text) => text.startsWith(DEPTHS) && /:RETURN nDepth;\n:ENDPROC;\n$/.test(text));
	expect((await app.front()).notices).toEqual([]);
}));

test("what is typed and not saved is there after the app was closed, in a script and in a file without a name", inApp({ files: WELLS }, async (app) => {
	await app.open("Weekly.ssl");
	await app.sees("The weekly list of the wells");
	await app.keys("mod+end");
	await app.type("/* A note that is not saved;");
	await app.keys("mod+n");
	await app.sees(/tab "Untitled/);
	await app.type("Ask for the depth of W-04");
	await app.sees("Ask for the depth of W-04");
	await app.again();
	await app.sees("Ask for the depth of W-04");
	expect(app.disk("src/Reports/Weekly.ssl")).toBe(WELLS["src/Reports/Weekly.ssl"]!);
	await app.open("Weekly.ssl");
	await app.sees("A note that is not saved");
}));
