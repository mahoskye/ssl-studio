// The everyday task `registry` (docs/qa/README.md), in the running app: cells typed into, walked through and taken back.
import { expect, test } from "bun:test";
import { cell, inApp, RIGHT, type RunningApp } from "./runningApp";

// The second row is short, the third has quotes of its own, and the last line has no end.
const WELLS = 'Well,Name,Depth,Remark\r\nW-01,"Mill Lane, north",12.50,"deep, slow"\r\nW-02,Quarry\r\nW-03,"Upper ""old"" shaft",31.00,capped';
const FILES = { "registry/wells.csv": WELLS };

/** The cell that has the keyboard, by its row's number and its column's name; what is written in it when it is open. */
const at = (app: RunningApp) =>
	app.measure<string>(`(() => {
		const on = document.activeElement, cell = on?.closest(".table-view td[data-col]");
		if (!cell) return "no cell";
		const name = document.querySelector('.table-view th[data-col="' + cell.dataset.col + '"] .table-th-label').textContent;
		const row = cell.parentElement.dataset.row;
		return (row === undefined ? "new row" : "row " + (Number(row) + 1)) + ", " + name + (on === cell ? "" : ": " + on.value);
	})()`);

const begin = async (app: RunningApp, name = "wells.csv") => {
	await app.open(name);
	await app.until("the first cell is chosen", async () => (await at(app)).startsWith("row 1, "));
};

test("cells typed over, opened with F2, left with Escape and still open at saving: the file has all but the one left, and no other change", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.keys("down", "right");
	await app.type("Quarry pit");
	await app.keys("tab");
	expect(await at(app)).toBe("row 2, Depth");
	await app.type("8,1");
	// Enter goes back under the cell the typing began in, not under the last one.
	await app.keys("enter");
	expect(await at(app)).toBe("row 3, Name");
	await app.keys("f2");
	expect(await at(app)).toBe('row 3, Name: Upper "old" shaft');
	await app.type(" 2");
	await app.keys("shift+tab");
	expect(await at(app)).toBe("row 3, Well");
	await app.type("W-99");
	await app.keys("escape");
	expect(await at(app)).toBe("row 3, Well");
	await app.keys("end");
	await app.type("dry");
	await app.keys("mod+s");
	await app.saved("registry/wells.csv", WELLS.replace("W-02,Quarry", 'W-02,Quarry pit,"8,1"').replace("shaft", "shaft 2").replace("capped", "dry"));
	expect(await at(app)).toBe("row 3, Remark");
	expect((await app.front()).notices).toEqual([]);
}));

test("rows typed below the last one are added to the file, each value in its column", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.toEnd();
	await app.keys("down", "home");
	expect(await at(app)).toBe("new row, Well");
	await app.type("W-04");
	await app.keys("tab");
	expect(await at(app)).toBe("row 4, Name");
	await app.type('The "ferry", east');
	await app.keys("tab", "tab");
	await app.type("new");
	await app.keys("enter");
	expect(await at(app)).toBe("new row, Well");
	await app.keys("right");
	await app.type("Weir");
	await app.keys("enter");
	expect(await at(app)).toBe("new row, Name");
	// Opened and left empty, the blank row adds nothing.
	await app.keys("enter", "enter", "mod+s");
	const typed = `${WELLS}\r\nW-04,"The ""ferry"", east",,new\r\n,Weir,,\r\n`;
	await app.saved("registry/wells.csv", typed);
	// A column that is not shown is passed over, and keeps its place in the file.
	await app.click("Name", RIGHT);
	await app.click("Column layout");
	await app.click("Hide “Name”");
	await app.click(cell(5, 3));
	await app.keys("down");
	expect(await at(app)).toBe("new row, Depth");
	await app.type("3,1");
	await app.keys("tab");
	expect(await at(app)).toBe("row 6, Remark");
	await app.type("deep");
	await app.keys("enter", "mod+s");
	await app.saved("registry/wells.csv", `${typed},,"3,1",deep\r\n`);
}));

test("a cell of several lines is broken with Alt+Enter, added to at its end, and taken back in one step", inApp({ files: FILES }, async (app) => {
	await begin(app);
	await app.keys("right", "right", "right", "f2");
	await app.type(";");
	await app.keys("alt+enter");
	await app.type("cleaned");
	await app.keys("enter");
	expect(await at(app)).toBe("row 2, Remark");
	const broken = WELLS.replace('"deep, slow"', '"deep, slow;\r\ncleaned"');
	await app.keys("mod+s");
	await app.saved("registry/wells.csv", broken);
	await app.keys("up", "enter");
	await app.type(" twice");
	await app.keys("alt+enter");
	await app.type("in May");
	await app.keys("enter", "mod+s");
	await app.saved("registry/wells.csv", broken.replace("cleaned", "cleaned twice\r\nin May"));
	await app.keys("mod+z", "mod+s");
	await app.saved("registry/wells.csv", broken);
	await app.keys("mod+z", "mod+s");
	await app.saved("registry/wells.csv", WELLS);
	await app.keys("mod+shift+z", "mod+s");
	await app.saved("registry/wells.csv", broken);
}));
