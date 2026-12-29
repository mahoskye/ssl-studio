import { expect, test } from "bun:test";
import { foldedFrom, moveIndex, restoreIndex, ringStep, stopIndex, treeStep, typeAhead, isMoveKey, withFold, type TreeRow } from "../src/view/panels/rowMoves";
import { COPY, COPY_NAME, COPY_PATH, COPY_RELATIVE, CUT, FIND_IN_FOLDER, folderFor, holdsRoot, menuEntriesFor, menuFor, MOVE, nameProblem, NEW_FILE, NEW_FOLDER, OPEN, OPEN_SIDE, PASTE, RENAME, retarget, TRASH, without } from "../src/view/panels/explorerMenu";
import { byLine, markedColumns, segments } from "../src/view/panels/searchLines";
import { snippetAsText, TEMPLATES } from "../src/shared/houseStyle";
import { patternsFrom } from "../src/view/plan/build";

// --- rows: the keyboard in a list ---------------------------------------------

test("Up and Down move one row and stop at the ends of a list", () => {
	expect(moveIndex(5, 2, "ArrowDown")).toBe(3);
	expect(moveIndex(5, 2, "ArrowUp")).toBe(1);
	expect(moveIndex(5, 4, "ArrowDown")).toBe(4);
	expect(moveIndex(5, 0, "ArrowUp")).toBe(0);
});

test("Home, End and the page keys", () => {
	expect(moveIndex(50, 20, "Home")).toBe(0);
	expect(moveIndex(50, 20, "End")).toBe(49);
	expect(moveIndex(50, 20, "PageDown", { page: 12 })).toBe(32);
	expect(moveIndex(50, 5, "PageUp", { page: 12 })).toBe(0);
	expect(moveIndex(50, 45, "PageDown", { page: 12 })).toBe(49);
	// A page is never less than a row, whatever the list measured.
	expect(moveIndex(50, 20, "PageDown", { page: 0 })).toBe(21);
});

test("with no row focused yet, Down starts at the top and Up at the bottom", () => {
	expect(moveIndex(5, -1, "ArrowDown")).toBe(0);
	expect(moveIndex(5, -1, "ArrowUp")).toBe(4);
	expect(moveIndex(5, 9, "ArrowDown")).toBe(0);
});

test("an empty list has no row to move to", () => {
	expect(moveIndex(0, -1, "ArrowDown")).toBe(-1);
	expect(moveIndex(0, 0, "End")).toBe(-1);
});

test("a menu goes round, a list does not", () => {
	expect(moveIndex(3, 2, "ArrowDown", { wrap: true })).toBe(0);
	expect(moveIndex(3, 0, "ArrowUp", { wrap: true })).toBe(2);
	expect(moveIndex(3, 1, "ArrowDown", { wrap: true })).toBe(2);
	expect(moveIndex(3, 2, "ArrowDown")).toBe(2);
});

test("only movement keys are movement keys", () => {
	expect(isMoveKey("ArrowDown")).toBe(true);
	expect(isMoveKey("PageUp")).toBe(true);
	expect(isMoveKey("ArrowLeft")).toBe(false);
	expect(isMoveKey("Enter")).toBe(false);
});

// A folder (open) with a file and a closed folder in it, then a file beside it.
const TREE: TreeRow[] = [
	{ level: 1, expanded: true },
	{ level: 2 },
	{ level: 2, expanded: false },
	{ level: 1 },
];

test("Right opens a closed row, then steps into an open one", () => {
	expect(treeStep(TREE, 2, "ArrowRight")).toEqual({ toggle: true, index: 2 });
	expect(treeStep(TREE, 0, "ArrowRight")).toEqual({ toggle: false, index: 1 });
	// A leaf has nowhere to go.
	expect(treeStep(TREE, 1, "ArrowRight")).toEqual({ toggle: false, index: 1 });
	expect(treeStep(TREE, 3, "ArrowRight")).toEqual({ toggle: false, index: 3 });
});

test("Left closes an open row, then steps out to the parent", () => {
	expect(treeStep(TREE, 0, "ArrowLeft")).toEqual({ toggle: true, index: 0 });
	expect(treeStep(TREE, 1, "ArrowLeft")).toEqual({ toggle: false, index: 0 });
	expect(treeStep(TREE, 2, "ArrowLeft")).toEqual({ toggle: false, index: 0 });
	// A top-level leaf has no parent.
	expect(treeStep(TREE, 3, "ArrowLeft")).toEqual({ toggle: false, index: 3 });
	expect(treeStep(TREE, 9, "ArrowLeft")).toEqual({ toggle: false, index: 9 });
});

test("an open row with nothing listed under it stays put on Right", () => {
	expect(treeStep([{ level: 1, expanded: true }, { level: 1 }], 0, "ArrowRight")).toEqual({ toggle: false, index: 0 });
});

test("typed letters jump to the next row that starts with them", () => {
	const labels = ["Availability.ssl", "DueRule.ssl", "docs", "RushDueRule.ssl", "  design"];
	expect(typeAhead(labels, 0, "d")).toBe(1);
	// The same letter again steps on, and goes round.
	expect(typeAhead(labels, 1, "d")).toBe(2);
	expect(typeAhead(labels, 2, "dd")).toBe(4);
	expect(typeAhead(labels, 4, "d")).toBe(1);
	// More letters narrow it, starting from the row the keyboard is on.
	expect(typeAhead(labels, 1, "do")).toBe(2);
	expect(typeAhead(labels, 0, "RU")).toBe(3);
	expect(typeAhead(labels, 0, "x")).toBe(-1);
	expect(typeAhead([], 0, "a")).toBe(-1);
	expect(typeAhead(labels, 0, "")).toBe(-1);
});

test("the Tab stop is the row that had it, else the selected row, else the first", () => {
	const rows = [
		{ key: "a", selected: false },
		{ key: "b", selected: true },
		{ key: "c", selected: false },
	];
	expect(stopIndex(rows, "c")).toBe(2);
	expect(stopIndex(rows, "gone")).toBe(1);
	expect(stopIndex(rows, null)).toBe(1);
	expect(stopIndex([{ key: "a", selected: false }], null)).toBe(0);
	expect(stopIndex([], "a")).toBe(-1);
});

test("focus follows a redrawn row by its key, else takes the row now in its place", () => {
	expect(restoreIndex(["a", "b", "c"], "c", ["c", "a"])).toBe(2);
	// The row is gone: the one that moved up into its place.
	expect(restoreIndex(["a", "c"], "b", ["a", "b", "c"])).toBe(1);
	// It was the last: the new last.
	expect(restoreIndex(["a", "b"], "c", ["a", "b", "c"])).toBe(1);
	expect(restoreIndex(["a", "b"], "", [])).toBe(0);
	expect(restoreIndex([], "a", ["a"])).toBe(-1);
	// Others came above, as in the list of what is staged: it is not the number in the list that counts.
	expect(restoreIndex(["staged b", "a", "c", "d"], "b", ["a", "b", "c", "d"])).toBe(2);
	expect(restoreIndex(["staged a", "b", "c"], "a", ["a", "b", "c"])).toBe(1);
	expect(restoreIndex(["staged d", "a", "b"], "d", ["a", "b", "d"])).toBe(2);
	// None of them is left: the same number, as far as the list goes.
	expect([restoreIndex(["x", "y", "z"], "b", ["a", "b"]), restoreIndex(["x"], "c", ["a", "b", "c"])]).toEqual([1, 0]);
});

test("a ring steps both ways and takes a stranger in at its ends", () => {
	expect(ringStep(0, 1, 8)).toBe(1);
	expect(ringStep(7, 1, 8)).toBe(0);
	expect(ringStep(0, -1, 8)).toBe(7);
	expect(ringStep(3, -1, 8)).toBe(2);
	// A colour that is not in the palette: forward to the first, back to the last.
	expect(ringStep(-1, 1, 8)).toBe(0);
	expect(ringStep(-1, -1, 8)).toBe(7);
	expect(ringStep(0, 1, 0)).toBe(-1);
	// Back and forward undo each other.
	for (let i = 0; i < 8; i++) expect(ringStep(ringStep(i, 1, 8), -1, 8)).toBe(i);
});

// --- the Explorer's menu ---------------------------------------------------------

test("the workspace folder is offered what adds to it and its path, never a rename or the trash", () => {
	expect(menuFor("dir", "/w", "/w")).toEqual([NEW_FILE, NEW_FOLDER, COPY_PATH]);
	expect(menuFor("dir", "/w/", "/w")).toEqual([NEW_FILE, NEW_FOLDER, COPY_PATH]);
	// Nor a folder that holds the workspace.
	expect(menuFor("dir", "/", "/w")).not.toContain(TRASH);
	expect(menuFor("dir", "C:\\Work", "c:/work")).toEqual([NEW_FILE, NEW_FOLDER, COPY_PATH]);
});

test("a folder and a file get their menus, with one wording for the trash", () => {
	expect(menuFor("dir", "/w/Sample", "/w")).toEqual([NEW_FILE, NEW_FOLDER, CUT, COPY, COPY_PATH, COPY_RELATIVE, COPY_NAME, RENAME, MOVE, TRASH]);
	expect(menuFor("file", "/w/Sample/Orders.ssl", "/w")).toEqual([CUT, COPY, COPY_PATH, COPY_RELATIVE, COPY_NAME, RENAME, MOVE, TRASH]);
	expect(TRASH).toBe("Move to trash");
	for (const kind of ["file", "dir"] as const) expect(menuFor(kind, "/w/x", "/w")).not.toContain("Delete");
});

test("paste is offered once something was cut or copied, and into the workspace folder too", () => {
	expect(menuFor("file", "/w/a.ssl", "/w")).not.toContain(PASTE);
	expect(menuFor("file", "/w/a.ssl", "/w", true)).toEqual([CUT, COPY, PASTE, COPY_PATH, COPY_RELATIVE, COPY_NAME, RENAME, MOVE, TRASH]);
	expect(menuFor("dir", "/w/Sample", "/w", true)).toEqual([NEW_FILE, NEW_FOLDER, CUT, COPY, PASTE, COPY_PATH, COPY_RELATIVE, COPY_NAME, RENAME, MOVE, TRASH]);
	expect(menuFor("dir", "/w", "/w", true)).toEqual([NEW_FILE, NEW_FOLDER, PASTE, COPY_PATH]);
	// The workspace folder itself is never cut or copied.
	expect(menuFor("dir", "/w", "/w", true)).not.toContain(CUT);
	expect(menuFor("dir", "/w", "/w", true)).not.toContain(COPY);
});

test("Explorer context menus include open, find in folder, separators, Copy path submenu, shortcuts, and danger styling", () => {
	const fileMenu = menuEntriesFor("file", "/w/Sample/Orders.ssl", "/w", false);
	expect(fileMenu).toContain("separator");
	const fileLabels = fileMenu.map((e) => (typeof e === "string" ? e : e.label));
	expect(fileLabels).toContain(OPEN);
	expect(fileLabels).toContain(OPEN_SIDE);
	expect(fileLabels).not.toContain(FIND_IN_FOLDER);
	const copyPathSub = fileMenu.find((e) => typeof e !== "string" && "children" in e && e.label === COPY_PATH);
	expect(copyPathSub && typeof copyPathSub !== "string" && "children" in copyPathSub ? copyPathSub.children.length : 0).toBe(3);
	const renameEntry = fileMenu.find((e) => typeof e !== "string" && !("children" in e) && e.label === RENAME);
	expect(renameEntry && typeof renameEntry !== "string" && !("children" in renameEntry) && renameEntry.keys).toBe("F2");
	const trashEntry = fileMenu.find((e) => typeof e !== "string" && !("children" in e) && e.label === TRASH);
	expect(trashEntry && typeof trashEntry !== "string" && !("children" in trashEntry) && trashEntry.keys).toBe("Delete");
	expect(trashEntry && typeof trashEntry !== "string" && !("children" in trashEntry) && trashEntry.danger).toBe(true);

	const dirMenu = menuEntriesFor("dir", "/w/Sample", "/w", true);
	const dirValues = dirMenu.map((e) => (typeof e === "string" ? e : "children" in e ? e.label : (e.value ?? e.label)));
	expect(dirValues).toContain(NEW_FILE);
	expect(dirValues).toContain(NEW_FOLDER);
	expect(dirValues).toContain(FIND_IN_FOLDER);
	expect(dirValues).toContain(PASTE);
	expect(dirValues).not.toContain(OPEN);
});

test("the workspace folder is refused, and what is in it is not", () => {
	expect(holdsRoot("/w", "/w")).toBe(true);
	expect(holdsRoot("/w", "/")).toBe(true);
	expect(holdsRoot("/w", "/w/x")).toBe(false);
	expect(holdsRoot("/w", "/w2")).toBe(false);
	expect(holdsRoot("/home/me/w", "/home/me")).toBe(true);
});

test("a name must be a name", () => {
	expect(nameProblem("Orders.ssl")).toBe("");
	expect(nameProblem("sub/Orders.ssl")).toBe("");
	expect(nameProblem("  ")).not.toBe("");
	expect(nameProblem("..")).not.toBe("");
	expect(nameProblem("../outside.ssl")).not.toBe("");
	expect(nameProblem("a//b")).not.toBe("");
});

test("a new file goes beside the focused row, inside it when it is a folder, else beside the active file", () => {
	expect(folderFor({ path: "/w/Sample", kind: "dir" }, "/w/other/x.ssl", "/w")).toBe("/w/Sample");
	expect(folderFor({ path: "/w/Sample/Orders.ssl", kind: "file" }, "/w/other/x.ssl", "/w")).toBe("/w/Sample");
	expect(folderFor(null, "/w/other/x.ssl", "/w")).toBe("/w/other");
	expect(folderFor(null, null, "/w")).toBe("/w");
	// A file open from outside the workspace does not take new files with it.
	expect(folderFor(null, "/elsewhere/x.ssl", "/w")).toBe("/w");
});

test("open folders follow a rename and go with the trash", () => {
	const open = ["/w/Sample", "/w/Sample/Deep", "/w/SampleOther", "/w/docs"];
	expect(retarget(open, "/w/Sample", "/w/Lab")).toEqual(["/w/Lab", "/w/Lab/Deep", "/w/SampleOther", "/w/docs"]);
	expect(without(open, "/w/Sample")).toEqual(["/w/SampleOther", "/w/docs"]);
});

// --- search results ----------------------------------------------------------------

const hit = (line: number, column: number, length: number, text: string, path = "/w/a.ssl") => ({ path, line, column, length, text });

test("a line with two matches is one row with both matches", () => {
	const text = "\tnTotal := nTotal + 1;";
	const lines = byLine([hit(4, 12, 6, text), hit(4, 2, 6, text), hit(9, 1, 6, "nTotal"), hit(4, 2, 6, text, "/w/b.ssl")]);
	expect(lines.map((l) => [l.path, l.line, l.matches.length])).toEqual([
		["/w/a.ssl", 4, 2],
		["/w/a.ssl", 9, 1],
		["/w/b.ssl", 4, 1],
	]);
	// Left to right, whatever order they came in.
	expect(lines[0]!.matches.map((m) => m.column)).toEqual([2, 12]);
});

test("every match on the line is marked, and nothing of the line is lost between them", () => {
	const text = "\tnTotal := nTotal + 1;";
	const [line] = byLine([hit(4, 2, 6, text), hit(4, 12, 6, text)]);
	const parts = segments(line!);
	expect(parts).toEqual([
		{ text: "nTotal", match: true },
		{ text: " := ", match: false },
		{ text: "nTotal", match: true },
		{ text: " + 1;", match: false },
	]);
	expect(parts.map((p) => p.text).join("")).toBe(text.trim());
});

test("a long line is cut around its matches, and says so", () => {
	const text = `${"x".repeat(100)}NEEDLE${"y".repeat(200)}`;
	const parts = segments(byLine([hit(1, 101, 6, text)])[0]!);
	expect(parts[0]).toEqual({ text: `…${"x".repeat(30)}`, match: false });
	expect(parts[1]).toEqual({ text: "NEEDLE", match: true });
	expect(parts[2]!.text).toBe("y".repeat(80));
	// Cut right at a match: the mark still says text came before.
	expect(segments({ path: "p", line: 1, text, matches: [{ column: 101, length: 6 }] }, 0)[0]).toEqual({ text: "…", match: false });
});

test("matches that overlap are marked once", () => {
	const parts = segments({ path: "p", line: 1, text: "aaaa", matches: [{ column: 1, length: 3 }, { column: 2, length: 3 }] });
	expect(parts).toEqual([
		{ text: "aaa", match: true },
		{ text: "a", match: false },
	]);
});

// --- the palette's templates -------------------------------------------------------

test("the palette has a class and two data sources, in the house forms", () => {
	const body = (id: string) => snippetAsText(TEMPLATES.find((t) => t.id === id)!.body());
	const cls = body("class");
	expect(cls).toContain(":CLASS Name;");
	expect(cls).toContain(":DECLARE sField;");
	expect(cls).toContain(":PROCEDURE Constructor;\n\t:PARAMETERS sField;");
	expect(cls).toContain("Me:sField := sField;");
	// The constructor is the last thing in the file, and a class has no closing keyword.
	expect(cls.trimEnd().endsWith(":ENDPROC;")).toBe(true);
	const ds = body("datasource");
	// A data source gives each parameter its default on the :PARAMETERS line, and names it ?so? in the SQL.
	expect(ds).toContain(':PARAMETERS sId := "";');
	expect(ds).toContain("WHERE ID = ?sId?");
	expect(ds).toMatch(/^\/\*{80}\nDescription\.\. : \n\nDS Type\.{6} : STARLIMS\n[^;]*\*{80}\/;\n:PARAMETERS/);
	// One in SQL closes its heading as SQL does: a semicolon there would be part of the query.
	const sql = body("sqldatasource");
	expect(sql).toMatch(/DS Type\.{6} : SQL\n[^;]*\*{80}\/\n:PARAMETERS sId := "";\n\nSELECT/);
	expect(sql).toContain("WHERE ID = @sId");
	expect(ds).not.toContain(":DEFAULT");
});

test("no tab stop is left in a template dropped as plain text", () => {
	for (const t of TEMPLATES) expect(snippetAsText(t.body())).not.toMatch(/\$\{?\d/);
	expect(snippetAsText("${1:vResult} := DoProc(\"${2:Procedure}\", {${3}});$0")).toBe('vResult := DoProc("Procedure", {});');
});

test("every statement and comment line of the new templates ends its statement", () => {
	for (const id of ["class", "datasource"]) {
		const text = snippetAsText(TEMPLATES.find((t) => t.id === id)!.body());
		// SSL comments end at the first semicolon: none may be left open at the end of the file.
		expect(text.trimEnd().endsWith(";")).toBe(true);
	}
});

test("a template says what it is in plain words; the decision number is kept for the tooltip", () => {
	for (const t of TEMPLATES) expect(`${t.label} ${t.detail}`).not.toMatch(/decision/i);
	expect(TEMPLATES.find((t) => t.id === "banner")!.detail).toBe("House file banner");
	// As Designer heads a new script, with room between the parts and one modification block to fill in.
	expect(snippetAsText(TEMPLATES.find((t) => t.id === "banner")!.body())).toMatch(/^\/\*{80}\nDescription\.\. : \n\nParameters\.\.\. : -\n\nReturns\.{6} : -\n\nAuthor\.{7} : \nDate\.{9} : \d{4}-\d\d-\d\d\n\*{80}\n_{79}\n\nModification\. : \nAuthor\.{7} : \nDate\.{9} : \n_{79}\n\*{80}\/;\n$/);
	expect(TEMPLATES.find((t) => t.id === "banner")!.note).toMatch(/decision 0005/);
	expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
});

test("the file templates do not join the patterns given to a model", () => {
	const patterns = patternsFrom(TEMPLATES);
	expect(patterns).not.toContain(":CLASS");
	expect(patterns).not.toContain("DATA SOURCE");
});

import { openFolders } from "../src/view/panels/explorerMenu";
import { formatOutlineActive, observeOutlineState, parseOutlineActive, planPaletteKey, transitionOutlineAvailability, transitionPanelAvailability } from "../src/view/panels/outlineState";

test("the Explorer's open folders are read with suspicion", () => {
	expect(openFolders(JSON.stringify(["/w/src", "/w/src/DueDates", "/elsewhere", 7]), "/w")).toEqual(["/w/src", "/w/src/DueDates"]);
	expect(openFolders(null, "/w")).toEqual([]);
	expect(openFolders("not json", "/w")).toEqual([]);
	expect(openFolders('{"a":1}', "/w")).toEqual([]);
});

test("each mark on a line is one match, and says which by its column", () => {
	const line = { path: "p", line: 1, text: "nDays := nDays + 1;", matches: [{ column: 1, length: 5 }, { column: 10, length: 5 }] };
	expect(markedColumns(line)).toEqual([1, 10]);
	expect(segments(line).filter((part) => part.match).length).toBe(markedColumns(line).length);
});

test("a match inside the one before it, or of nothing, has no mark and no column", () => {
	const line = { path: "p", line: 1, text: "aaaa b", matches: [{ column: 1, length: 3 }, { column: 2, length: 3 }, { column: 5, length: 0 }, { column: 6, length: 1 }] };
	expect(markedColumns(line)).toEqual([1, 6]);
	expect(segments(line).filter((part) => part.match).map((part) => part.text)).toEqual(["aaa", "b"]);
	expect(markedColumns({ path: "p", line: 1, text: "x", matches: [] })).toEqual([]);
});

test("the folded groups are read with suspicion: only names count, each once", () => {
	expect(foldedFrom(JSON.stringify(["docs:work", "docs:plans", "docs:work", 7, "", null]))).toEqual(["docs:work", "docs:plans"]);
	expect(foldedFrom(null)).toEqual([]);
	expect(foldedFrom("not json")).toEqual([]);
	expect(foldedFrom('{"docs:work":true}')).toEqual([]);
});

test("a group that is shut is on the list once, and one that is opened is off it", () => {
	expect(withFold([], "docs:work", true)).toEqual(["docs:work"]);
	expect(withFold(["docs:work"], "docs:work", true)).toEqual(["docs:work"]);
	expect(withFold(["docs:work", "docs:plans"], "docs:work", false)).toEqual(["docs:plans"]);
	expect(withFold(["docs:plans"], "docs:work", false)).toEqual(["docs:plans"]);
});

test("a file's menu in the Explorer copies its name as well as its paths", () => {
	expect(menuFor("file", "/w/Sample/Orders.ssl", "/w")).toContain(COPY_NAME);
	expect(menuFor("dir", "/w/Sample", "/w")).toContain(COPY_NAME);
	// The workspace's own folder is known by its path.
	expect(menuFor("dir", "/w", "/w")).not.toContain(COPY_NAME);
});

// --- Document outline right-panel default & remembered active state ----------------

test("Document outline defaults to active when unset and persists on/off cleanly", () => {
	expect(parseOutlineActive(null)).toBe(true);
	expect(parseOutlineActive("on")).toBe(true);
	expect(parseOutlineActive("off")).toBe(false);
	expect(formatOutlineActive(true)).toBe("on");
	expect(formatOutlineActive(false)).toBe("off");
});

test("Document outline auto-opens on the right when available and closes again when unavailable", () => {
	const alwaysValid = () => true;
	// Fresh state: right panel closed on agent; opening a doc opens Document outline.
	const opened = transitionOutlineAvailability(true, { open: false, view: "agent" }, { active: true, before: null }, "agent", alwaysValid, false);
	expect(opened.apply).toEqual({ open: true, view: "objects" });
	expect(opened.memory).toEqual({ active: true, before: { open: false, view: "agent" } });
	// Closing the doc restores right panel closed while keeping active = true.
	const closed = transitionOutlineAvailability(false, { open: true, view: "objects" }, opened.memory, "agent", alwaysValid, false);
	expect(closed.apply).toEqual({ open: false, view: "agent" });
	expect(closed.memory).toEqual({ active: true, before: null });
	// Opening another doc brings Document outline right back.
	const reopened = transitionOutlineAvailability(true, { open: false, view: "agent" }, closed.memory, "agent", alwaysValid, false);
	expect(reopened.apply).toEqual({ open: true, view: "objects" });
});

test("Document outline restores a previously open right panel (e.g. Health) when no longer available", () => {
	const opened = transitionOutlineAvailability(true, { open: true, view: "health" }, { active: true, before: null }, "agent", () => true, false);
	expect(opened.apply).toEqual({ open: true, view: "objects" });
	expect(opened.memory.before).toEqual({ open: true, view: "health" });
	const restored = transitionOutlineAvailability(false, { open: true, view: "objects" }, opened.memory, "agent", () => true, false);
	expect(restored.apply).toEqual({ open: true, view: "health" });
	expect(restored.memory.active).toBe(true);
});

test("deactivating Document outline remembers inactive across future documents until reactivated", () => {
	const afterDismiss = observeOutlineState(false, { active: true, before: { open: false, view: "agent" } });
	expect(afterDismiss).toEqual({ active: false, before: null });
	// Opening another doc respects inactive preference and leaves right side untouched.
	const stayedOff = transitionOutlineAvailability(true, { open: false, view: "agent" }, afterDismiss, "agent", () => true, false);
	expect(stayedOff.apply).toBeNull();
	expect(stayedOff.memory.active).toBe(false);
	// Reactivating remembers active again.
	const afterEnable = observeOutlineState(true, stayedOff.memory);
	expect(afterEnable.active).toBe(true);
});

test("Document outline does not hijack the left slot in narrow mode and closes cleanly when no prior panel existed", () => {
	const narrow = transitionOutlineAvailability(true, { open: false, view: "agent" }, { active: true, before: null }, "agent", () => true, true);
	expect(narrow.apply).toBeNull();
	expect(narrow.memory.active).toBe(true);
	// Loaded directly on a doc with outline active (before === null), then closed: closes side without popping open fallback.
	const directClose = transitionOutlineAvailability(false, { open: true, view: "objects" }, { active: true, before: null }, "agent", () => true, false);
	expect(directClose.apply).toEqual({ open: false, view: "agent" });
	expect(directClose.memory.active).toBe(true);
});

// --- Plan Palette auto-load & remembered state --------------------------------------

test("Plan Palette loads by default on a plan chart, snapshots Explorer, and restores Explorer when leaving", () => {
	expect(planPaletteKey("/w")).toBe("plan.palette.active:/w");
	const alwaysValid = () => true;
	const opened = transitionPanelAvailability("palette", true, { open: true, view: "explorer" }, { active: true, before: null }, "explorer", alwaysValid, false, false);
	expect(opened.apply).toEqual({ open: true, view: "palette" });
	expect(opened.memory).toEqual({ active: true, before: { open: true, view: "explorer" } });
	// Leaving the plan chart restores Explorer while keeping Palette active = true for the next plan.
	const restored = transitionPanelAvailability("palette", false, { open: true, view: "palette" }, opened.memory, "explorer", alwaysValid, false, false);
	expect(restored.apply).toEqual({ open: true, view: "explorer" });
	expect(restored.memory).toEqual({ active: true, before: null });
	// Opening a plan chart again brings Palette right back.
	const reopened = transitionPanelAvailability("palette", true, { open: true, view: "explorer" }, restored.memory, "explorer", alwaysValid, false, false);
	expect(reopened.apply).toEqual({ open: true, view: "palette" });
});

test("Plan Palette remembers user deactivation and falls back cleanly on reload without slamming left sidebar shut", () => {
	// User switches back to Explorer while viewing a plan -> remembers inactive.
	const dismissed = observeOutlineState(false, { active: true, before: { open: true, view: "explorer" } });
	expect(dismissed).toEqual({ active: false, before: null });
	const stayedOff = transitionPanelAvailability("palette", true, { open: true, view: "explorer" }, dismissed, "explorer", () => true, false, false);
	expect(stayedOff.apply).toBeNull();
	expect(stayedOff.memory.active).toBe(false);
	// Reloaded directly onto a plan (before === null), then switched to a Markdown file -> keeps left sidebar open on Explorer.
	const directLeave = transitionPanelAvailability("palette", false, { open: true, view: "palette" }, { active: true, before: null }, "explorer", () => true, false, false);
	expect(directLeave.apply).toEqual({ open: true, view: "explorer" });
	expect(directLeave.memory.active).toBe(true);
});
