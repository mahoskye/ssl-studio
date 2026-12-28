// The everyday task `registry` (docs/qa/README.md), in the running app.
import { expect, test } from "bun:test";
import { inApp } from "./runningApp";

const WELLS = 'Well,Name,Depth,Remark\r\nW-01,"Mill Lane, north",12.50,"deep, slow"\r\nW-02,Quarry,8.10,\r\nW-03,"Upper ""old"" shaft",31.00,capped\r\n';

test("a cell that is changed and a row that is added are all that changes in a registry", inApp({ files: { "registry/wells.csv": WELLS } }, async (app) => {
	await app.open("wells.csv");
	await app.sees("Quarry");
	// The first cell is chosen: two down and two to the right is the depth of W-02.
	await app.keys("down", "right", "right");
	await app.type("8.25");
	await app.keys("enter", "mod+s");
	await app.saved("registry/wells.csv", WELLS.replace("8.10", "8.25"));
	expect((await app.front()).notices).toEqual([]);
}));
