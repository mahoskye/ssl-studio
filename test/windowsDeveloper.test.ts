// What a developer on Windows does all day and had fail under their hands (ADR 0071): typing after Alt+Tab, the keys a
// browser takes for itself, Alt alone, a terminal that is a console, and a file Excel has open.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { heldElsewhere, heldNote, saveReplacing } from "../src/bun/atomic";
import { Git } from "../src/bun/git";
import { TerminalManager } from "../src/bun/terminal";
import { handKeyboardToGtkPage, linuxGtk, type Gtk } from "../src/bun/linuxWindow";
import { macCocoa, titleLater, type Cocoa } from "../src/bun/macWindow";
import { handKeyboardToPage, openInColour, type Windowing } from "../src/bun/windowsWindow";
import { frameAsLeft, keepWindowColour, readWindowColour, rememberWindow } from "../src/bun/window";
import { WorkspaceFiles } from "../src/bun/workspace";
import { FIRST_LOOK_SCRIPT, keepFirstLook, tellTrayTo, windowColour } from "../src/shared/firstLook";
import { lineChanges } from "../src/shared/lineDiff";
import { allOklchThemes, studioVars } from "../src/shared/oklchTheme";
import { osWords, shownPath } from "../src/shared/osWords";
import { plainFileError } from "../src/shared/paths";
import { menuEntriesFor, OPEN_IN_TERMINAL } from "../src/view/panels/explorerMenu";
import { sanitizeTerminalEnv } from "../src/shared/terminal";
import { altForTheMenuBar, isBrowserKey, keepBrowserKeysOut, noSelectingTheWindow, oneAnswerToAKey } from "../src/view/browserKeys";
import { removeFolder } from "./removeFolder";
import { access, giveAccess, windows } from "./machine";

const base = mkdtempSync(join(tmpdir(), "ssl-studio-windows-dev-"));
afterAll(() => removeFolder(base));

/** A window that hears events, first those that listen on the way down, as a page's does. */
function page() {
	const heard: { type: string; run: (e: any) => void; first: boolean }[] = [];
	return {
		addEventListener: (type: string, run: (e: any) => void, how?: boolean | object) => void heard.push({ type, run, first: how === true }),
		removeEventListener: (type: string, run: (e: any) => void) => void heard.splice(heard.findIndex((each) => each.type === type && each.run === run), 1),
		/** Sends an event; `part` is what the app's own part does with it. True when the browser is left to act on it. */
		send(type: string, init: Record<string, unknown> = {}, part?: (e: any) => void): boolean {
			let stopped = false;
			const e: any = {
				key: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...init,
				defaultPrevented: false,
				preventDefault() { this.defaultPrevented = true; },
				stopPropagation() { stopped = true; },
				stopImmediatePropagation() { stopped = true; },
			};
			for (const each of heard.filter((each) => each.type === type && each.first)) each.run(e);
			part?.(e);
			if (!stopped) for (const each of heard.filter((each) => each.type === type && !each.first)) each.run(e);
			return !e.defaultPrevented;
		},
	};
}

describe("the keyboard goes to the page when the window comes to the front", () => {
	const desk = (state: { front: number; focused: number; page?: number }) => {
		const given: number[] = [];
		const on: Windowing = { front: () => state.front, focused: () => state.focused, pageOf: () => state.page ?? 7, give: (page) => void given.push(page), letFront() {},
		emptyPage() {},
		under() {},
			dress() {} };
		return { given, on };
	};
	test("the window around the page has it after Alt+Tab, and hands it on", () => {
		const { given, on } = desk({ front: 3, focused: 3 });
		expect(handKeyboardToPage(on)).toBe(true);
		expect(given).toEqual([7]);
		// As the app starts, nothing has it.
		const start = desk({ front: 3, focused: 0 });
		expect(handKeyboardToPage(start.on)).toBe(true);
	});
	test("it is left where it is when the page or a dialog has it, or another program is in front", () => {
		for (const state of [{ front: 3, focused: 7 }, { front: 3, focused: 9 }, { front: 0, focused: 3 }, { front: 3, focused: 3, page: 0 }]) {
			const { given, on } = desk(state);
			expect(handKeyboardToPage(on)).toBe(false);
			expect(given).toEqual([]);
		}
	});
});

describe("the keyboard goes to the page as the window opens on Linux", () => {
	/** A window as the framework makes it: a part in a part, beside another, and the page in the last. */
	const desk = (state: { focused?: number; page?: number }) => {
		const inside: Record<number, number[]> = { 1: [2], 2: [3, 4], 4: [5] };
		const given: number[] = [];
		const on: Gtk = { focused: () => state.focused ?? 0, children: (part) => inside[part] ?? [], isPage: (part) => part === (state.page ?? 5), give: (page) => void given.push(page) };
		return { given, on };
	};
	test("nothing in the window has it, and the page is given it, wherever in the window it is", () => {
		const { given, on } = desk({});
		expect(handKeyboardToGtkPage(on, 1)).toBe(true);
		expect(given).toEqual([5]);
	});
	test("it is left where it is when a part of the window has it, and there is none to give without a page or a window", () => {
		for (const [state, window] of [[{ focused: 3 }, 1], [{ page: 9 }, 1], [{}, 0]] as const) {
			const { given, on } = desk(state);
			expect(handKeyboardToGtkPage(on, window)).toBe(false);
			expect(given).toEqual([]);
		}
	});
	test("GTK has every function the app asks of it, and is looked for on Linux alone", async () => {
		if (process.platform !== "linux") return expect(await linuxGtk()).toBeNull();
		// The framework needs the same GTK, so a machine without it cannot run the app either.
		const gtk = await linuxGtk().catch((e) => (/cannot open shared object/.test(String(e)) ? "no GTK here" : Promise.reject(e)));
		expect(gtk).not.toBeNull();
	});
});

describe("a window's title holds nothing up on a Mac", () => {
	const mac = (made = 9) => {
		const told: string[] = [];
		const on: Cocoa = { text: (value) => (told.push(`text ${value}`), made), leaveTitle: (window, title) => void told.push(`leave ${window} ${title}`), letGo: (object) => void told.push(`let go ${object}`), title: () => "" };
		return { told, on };
	};
	test("[REQ-01] the title is left for the window's own thread, and what was made for it is let go", () => {
		const { told, on } = mac();
		expect(titleLater(on, 3, "Rules.ssl — SSL Studio")).toBe(true);
		expect(told).toEqual(["text Rules.ssl — SSL Studio", "leave 3 9", "let go 9"]);
	});
	test("[REQ-01] a window that is gone, or a text that cannot be made, is left alone", () => {
		const gone = mac();
		expect(titleLater(gone.on, 0, "x")).toBe(false);
		expect(gone.told).toEqual([]);
		const none = mac(0);
		expect(titleLater(none.on, 3, "x")).toBe(false);
		expect(none.told).toEqual(["text x"]);
	});
	test("[REQ-01] macOS has every function the app asks of it, and is asked on a Mac alone", async () => {
		const cocoa = await macCocoa();
		if (process.platform !== "darwin") return expect(cocoa).toBeNull();
		const text = cocoa!.text("Größe — SSL Studio");
		expect(text).toBeGreaterThan(0);
		cocoa!.letGo(text);
	});
});

describe("keys that are the browser's stay out of the desktop app", () => {
	test("F5 does not load the app again, F12 opens no developer tools, Ctrl+J no downloads", () => {
		const on = page();
		const stop = keepBrowserKeysOut(on as any);
		for (const key of [{ key: "F5" }, { key: "F12" }, { key: "j", ctrlKey: true }, { key: "R", ctrlKey: true, shiftKey: true }, { key: "I", ctrlKey: true, shiftKey: true }, { key: "F7" }, { key: "p", ctrlKey: true }]) {
			expect(`${key.key}: ${on.send("keydown", key)}`).toBe(`${key.key}: false`);
			// Also where a part of the app keeps the key to itself.
			expect(on.send("keydown", key, (e) => e.stopPropagation())).toBe(false);
		}
		// The page's own zoom has no way back here: Ctrl+0 is the side panel's.
		expect(on.send("wheel", { ctrlKey: true })).toBe(false);
		expect(on.send("wheel")).toBe(true);
		stop();
		expect(on.send("keydown", { key: "F5" })).toBe(true);
	});
	test("keys that write and edit are the text's", () => {
		for (const key of ["a", "c", "v", "x", "y", "z"]) expect(isBrowserKey({ key, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })).toBe(false);
		for (const key of ["j", "Tab", "Enter", "Backspace", "ArrowLeft"]) expect(isBrowserKey({ key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })).toBe(false);
	});
});

describe("an accent that has a key of its own, on Windows", () => {
	/**
	 * A window with a table's cell in it, as WebView2 has it: the accent waits for the next key that writes, which comes with
	 * two characters, and of a key that the app has handled only the first is left out. `app` is what the app does.
	 */
	const cell = (app: (e: KeyboardEvent, on: { text: string }) => void, accents = true, field = "input, textarea") => {
		class Key extends Event {
			constructor(type: string, init: object) {
				super(type, { cancelable: true });
				for (const [name, value] of Object.entries(init)) Object.defineProperty(this, name, { value });
			}
		}
		const on = Object.assign(new EventTarget(), { text: "", keys: [] as string[], closest: (what: string) => (what.startsWith(field) ? {} : null) });
		const stop = oneAnswerToAKey(on as any, accents);
		on.addEventListener("keydown", (e) => (on.keys.push((e as KeyboardEvent).key), app(e as KeyboardEvent, on)));
		let waiting = "";
		const press = (key: string, more: object = {}) => {
			const own = ({ Enter: "\n", Tab: "\t", Escape: "\x1b" } as Record<string, string>)[key] ?? ([...key].length === 1 ? key : "");
			const init = { key: key === "´" ? "Dead" : key, code: key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...more };
			const before = (globalThis as any).KeyboardEvent;
			(globalThis as any).KeyboardEvent = Key;
			try {
				let left = on.dispatchEvent(new Key("keydown", init));
				if (key === "´") return void (waiting = key);
				if (!own) return;
				for (const sign of waiting + own) {
					if (left && on.dispatchEvent(new Key("keypress", { key: { "\n": "Enter", "\t": "Tab", "\x1b": "Escape" }[sign] ?? sign }))) on.text += sign;
					left = true;
				}
				waiting = "";
			} finally {
				(globalThis as any).KeyboardEvent = before;
			}
		};
		return { on, press, stop };
	};
	/** What a cell does: Tab and Enter go to the next one, whose words are chosen. */
	const goesOn = (e: KeyboardEvent, on: { text: string }) => {
		if (e.key === "Tab" || e.key === "Enter") e.preventDefault(), (on.text += "|");
	};

	test("Tab after it writes nothing into the next cell, also when arrows came between, and Enter comes after the accent", () => {
		const { on, press, stop } = cell(goesOn);
		press("´"), press("Tab");
		expect(on.text).toBe("|");
		press("´"), press("ArrowDown"), press("ArrowLeft"), press("Tab"), press("x");
		expect(on.text).toBe("||x");
		press("´"), press("Enter"), press("y");
		expect(on.text).toBe("||x´|y");
		// The app is told of each key once.
		expect(on.keys).toEqual(["Dead", "Tab", "Dead", "ArrowDown", "ArrowLeft", "Tab", "x", "Dead", "Enter", "y"]);
		// Let go of, the window is as it was: this is what came of it.
		stop();
		press("´"), press("Tab");
		expect(on.text).toBe("||x´|y|\t");
	});
	test("a line that the app leaves to the field is made once, with the accent before it", () => {
		const { on, press } = cell(() => {});
		press("´"), press("Enter"), press("Enter"), press("´"), press("e");
		expect(on.text).toBe("´\n\n´e");
		expect(on.keys).toEqual(["Dead", "Enter", "Enter", "Dead", "e"]);
	});
	test("Enter with Ctrl, in a list, or where no accent waits is told at once", () => {
		for (const [accents, field, more] of [[true, "input, textarea", { ctrlKey: true }], [true, ".row", {}], [false, "input, textarea", {}]] as const) {
			const { on, press } = cell(goesOn, accents, field);
			press("´"), press("Enter", more);
			expect(on.text).toBe("|");
			expect(on.keys).toEqual(["Dead", "Enter"]);
		}
	});
});

describe("Ctrl+A with the keyboard in no text", () => {
	const at = (found: string | null) => ({ closest: (what: string) => (found && what.split(", ").includes(found) ? {} : null) });
	const pressed = (found: string | null, more: object = {}) => {
		const on = page();
		noSelectingTheWindow(on as any);
		return on.send("keydown", { key: "a", ctrlKey: true, ...more }, (e) => Object.defineProperty(e, "target", { value: at(found) }));
	};
	test("marks nothing of the window: a button has no text to choose", () => {
		expect(pressed(null)).toBe(false);
	});
	test("is the field's or the editor's where one has the keyboard, and other keys are nobody's business", () => {
		for (const text of ["input", "textarea", ".monaco-editor", ".xterm"]) expect(pressed(text)).toBe(true);
		expect(pressed(null, { key: "c" })).toBe(true);
		expect(pressed(null, { shiftKey: true })).toBe(true);
	});
});

describe("Alt alone goes to the menu bar", () => {
	const bar = () => {
		const on = page();
		let times = 0;
		altForTheMenuBar(on as any, () => void times++);
		return { on, times: () => times };
	};
	test("pressed and let go it goes there, and Windows' own menu is not opened", () => {
		const { on, times } = bar();
		// Left to Windows, the window stood still until the next key, which was lost.
		expect(on.send("keydown", { key: "Alt", altKey: true })).toBe(false);
		expect(on.send("keydown", { key: "Alt", altKey: true, repeat: true })).toBe(false);
		expect(on.send("keyup", { key: "Alt" })).toBe(false);
		expect(times()).toBe(1);
	});
	test("with another key, a click, Ctrl, or the window left it is not alone", () => {
		const { on, times } = bar();
		const down = (init: object = {}) => on.send("keydown", { key: "Alt", altKey: true, ...init });
		const up = () => on.send("keyup", { key: "Alt" });
		down(), on.send("keydown", { key: "ArrowUp", altKey: true }), up();
		down(), on.send("mousedown"), up();
		down(), on.send("blur"), up();
		down({ ctrlKey: true }), up();
		up();
		expect(times()).toBe(0);
	});
});

describe("the system's own words", () => {
	test("the Recycle Bin and File Explorer on Windows; what they were elsewhere", () => {
		expect(osWords("Win32")).toEqual({ theBin: "the Recycle Bin", bin: "the Recycle Bin", moveToBin: "Move to Recycle Bin", binVerb: "Recycle", fileManager: "File Explorer" });
		expect(osWords("Linux x86_64")).toEqual({ theBin: "the trash", bin: "trash", moveToBin: "Move to trash", binVerb: "Trash", fileManager: "File Manager" });
		expect(osWords("MacIntel").fileManager).toBe("Finder");
	});
	test("a drive is shown with a capital, and no other path is touched", () => {
		expect(shownPath("c:\\Labs\\a.ssl")).toBe("C:\\Labs\\a.ssl");
		expect(shownPath("D:/x")).toBe("D:/x");
		expect(shownPath("/home/c:/x")).toBe("/home/c:/x");
		expect(shownPath("\\\\server\\share\\a.ssl")).toBe("\\\\server\\share\\a.ssl");
	});
});

describe("the window opens where it was left", () => {
	const screens = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: 0, width: 1280, height: 984 }];
	const left = (x: number, y: number, maximized = false) => ({ frame: { x, y, width: 1000, height: 700 }, maximized });
	test("on whichever screen, and not where nobody could reach it", () => {
		expect(frameAsLeft(left(200, 90), screens)).toEqual(left(200, 90));
		expect(frameAsLeft(left(2000, 90, true), screens)).toEqual(left(2000, 90, true));
		// The second screen is no longer there; the title bar is below or above what is.
		expect(frameAsLeft(left(2000, 90), screens.slice(0, 1))).toBeNull();
		expect(frameAsLeft(left(200, 1030), screens)).toBeNull();
		expect(frameAsLeft(left(200, -300), screens)).toBeNull();
		for (const none of [null, {}, { frame: null }, { frame: { x: 1, y: 1, width: "9", height: 9 } }, left(Number.NaN, 0)]) expect(frameAsLeft(none, screens)).toBeNull();
	});
	test("filling the screen it keeps the size it goes back to, and out of sight it keeps all", async () => {
		const kept: unknown[] = [];
		const now = { frame: left(10, 10).frame, max: false, min: false };
		const remembered = rememberWindow({ getFrame: () => now.frame, isMaximized: () => now.max, isMinimized: () => now.min, isFullScreen: () => false }, left(10, 10), async (each) => void kept.push(each), 5);
		const change = async (next: Partial<typeof now>) => (Object.assign(now, next), remembered.changed(), remembered.changed(), await Bun.sleep(30));
		await change({});
		expect(kept).toEqual([]);
		await change({ frame: left(40, 50).frame });
		await change({ max: true, frame: { x: -8, y: -8, width: 1936, height: 1056 } });
		await change({ min: true, max: false, frame: { x: -32000, y: -32000, width: 160, height: 28 } });
		expect(kept).toEqual([left(40, 50), left(40, 50, true)]);
	});
});

describe("the window's frame before the app is there", () => {
	const kept = new Map<string, string>();
	const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
	/** The script as the window runs it: before the page, when there may be no element yet. */
	const open = (late: boolean) => {
		const put = new Map<string, string>();
		const root = { style: { setProperty: (name: string, value: string) => void put.set(name, value), colorScheme: "" } };
		const document: { documentElement: typeof root | null } = { documentElement: late ? null : root };
		let changed = () => {};
		class MutationObserver {
			constructor(run: (list: unknown[], seen: unknown) => void) { changed = () => run([], this); }
			observe() {}
			disconnect() { changed = () => {}; }
		}
		new Function("localStorage", "document", "MutationObserver", FIRST_LOOK_SCRIPT)(store, document, MutationObserver);
		if (late) (document.documentElement = root), changed();
		return [...put.values(), root.style.colorScheme];
	};
	test("has the colours of the last time, and the page's own where there are none", () => {
		expect(open(false)).toEqual([""]);
		keepFirstLook({ tray: "#15171b", panel: "#1b1d23", line: "#262931", dark: true }, store);
		expect(open(false)).toEqual(["#15171b", "#1b1d23", "#262931", "dark"]);
		expect(open(true)).toEqual(["#15171b", "#1b1d23", "#262931", "dark"]);
		// What is no colour is not kept, and what was kept stays.
		keepFirstLook({ tray: "", panel: "url(x)", line: "#262931", dark: false }, store);
		expect(open(false)).toEqual(["#15171b", "#1b1d23", "#262931", "dark"]);
	});
	test("the window has the tray's colour before there is a page, and is made whatever becomes of that", async () => {
		const done: unknown[] = [];
		const windows = { emptyPage: (colour: string) => void done.push(colour), under: (colour: number) => void done.push(colour) };
		const make = () => (done.push("window"), 7);
		expect(openInColour(windows, "#15171b", make)).toBe(7);
		// The browser part is asked before its page is made; Windows has blue first.
		expect(done.splice(0)).toEqual(["0xff15171b", "window", 0x1b1715]);
		for (const none of [null, "", "red", "url(x)"]) expect(openInColour(windows, none, make)).toBe(7);
		expect(openInColour(null, "#15171b", make)).toBe(7);
		expect(done.splice(0)).toEqual(Array(5).fill("window"));
		const fails = () => { throw new Error("no such call"); };
		expect(openInColour({ emptyPage: fails, under: fails }, "#15171b", make)).toBe(7);
	});
	test("that colour is told once for each theme, and is there at the next start", async () => {
		const told: string[] = [];
		tellTrayTo((tray) => void told.push(tray));
		try {
			for (const tray of ["#15171b", "#15171b", "", "#e9ebef"]) keepFirstLook({ tray, panel: "#1b1d23", line: "#262931", dark: true }, store);
		} finally {
			tellTrayTo(undefined);
		}
		expect(told).toEqual(["#15171b", "#e9ebef"]);
		expect(allOklchThemes().filter(({ studio }) => !windowColour(studioVars(studio)["--tray-bg"]))).toEqual([]);
		expect(readWindowColour()).toBeNull();
		await keepWindowColour("#15171b");
		await keepWindowColour("url(x)");
		expect(readWindowColour()).toBe("#15171b");
	});
	test("the page draws it without waiting for a style sheet", () => {
		const page = readFileSync(join(import.meta.dir, "../src/view/index.html"), "utf8");
		for (const name of ["tray", "panel", "line"]) expect(page).toContain(`var(--first-${name})`);
		expect(page.indexOf("first-look\"")).toBeLessThan(page.indexOf('id="app"'));
	});
});

describe("a terminal in a folder", () => {
	test("is offered on every row of the Explorer that is on disk, beside the file manager", () => {
		const flat = (list: any[]): any[] => list.flatMap((each) => (each === "separator" ? [] : [each.value, ...(each.children ? flat(each.children) : [])]));
		for (const [kind, path, extra] of [["file", "/w/a.ssl", {}], ["dir", "/w/src", {}], ["dir", "/w", {}], ["file", "/w/a.ssl", { readOnly: true }], ["dir", "/w/src", { readOnly: true }], ["dir", "/w", { readOnly: true }], ["dir", "/w", { workspaceFolder: { primary: true, readOnly: false, canRemove: false } }]] as const)
			expect(flat(menuEntriesFor(kind, path, "/w", false, extra))).toContain(OPEN_IN_TERMINAL);
	});
});

describe("who may open a file", () => {
	test("[CTR-02] is as it was after a save", async () => {
		const root = mkdtempSync(join(base, "given-"));
		const file = join(root, "Shared.ssl");
		writeFileSync(file, ":RETURN 1;\n");
		const given = giveAccess(file, 0o640);
		const ws = new WorkspaceFiles(root);
		await ws.write(file, ":RETURN 2;\n");
		ws.close();
		expect(readFileSync(file, "utf8")).toBe(":RETURN 2;\n");
		expect(access(file)).toBe(given);
		expect(readdirSync(root)).toEqual(["Shared.ssl"]);
	});

	test("[CTR-02] Windows' own replacement is what a save asks for, and a rename only where that did not do it", async () => {
		const done: string[] = [];
		const rename = (from: string, to: string) => void done.push(`rename ${from} ${to}`);
		await saveReplacing("new", "old", (from, to) => (done.push(`replace ${from} ${to}`), true), rename);
		expect(done.splice(0)).toEqual(["replace new old"]);
		await saveReplacing("new", "old", () => false, rename);
		await saveReplacing("new", "old", null, rename);
		expect(done).toEqual(["rename new old", "rename new old"]);
	});
});

describe("a file another program has open", () => {
	test("what Windows says of it is known for that, and only there", () => {
		for (const code of ["EPERM", "EACCES", "EBUSY"]) {
			expect(heldElsewhere({ code }, true)).toBe(true);
			expect(heldElsewhere({ code }, false)).toBe(false);
		}
		expect(heldElsewhere({ code: "ENOENT" }, true)).toBe(false);
		expect(plainFileError("EBUSY: resource busy or locked, open '/w/a.csv'", "/w")).toBe("a.csv cannot be opened: another program has it open and lets nobody else read it. Close it there, then try again.");
	});

	test("on Windows a save says who is in the way, leaves the file as it was, and goes through once it is let go; elsewhere nobody is", async () => {
		const root = mkdtempSync(join(base, "held-"));
		const file = join(root, "Registry.csv");
		writeFileSync(file, "A,B\n");
		if (!windows) {
			const holder = Bun.spawn(["sh", "-c", 'exec 3<>"$0"; echo held; read _', file], { stdin: "pipe", stdout: "pipe" });
			const ws = new WorkspaceFiles(root);
			try {
				expect(new TextDecoder().decode((await holder.stdout.getReader().read()).value)).toContain("held");
				await ws.write(file, "A,B\n1,2\n");
				await ws.rename(file, join(root, "Other.csv"));
				expect(readFileSync(join(root, "Other.csv"), "utf8")).toBe("A,B\n1,2\n");
				expect(readdirSync(root)).toEqual(["Other.csv"]);
			} finally {
				holder.kill();
				ws.close();
			}
			return;
		}
		// Open to read for others and not to write, as Excel has it.
		const holder = Bun.spawn(["powershell", "-NoProfile", "-Command", `$f = [IO.File]::Open('${file}', 'Open', 'ReadWrite', 'Read'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()`], { stdin: "pipe", stdout: "pipe" });
		const ws = new WorkspaceFiles(root);
		try {
			const reader = holder.stdout.getReader();
			expect(new TextDecoder().decode((await reader.read()).value)).toContain("held");
			await expect(ws.write(file, "A,B\n1,2\n")).rejects.toThrow(heldNote("Registry.csv", "saved"));
			await expect(ws.rename(file, join(root, "Other.csv"))).rejects.toThrow(heldNote("Registry.csv", "renamed"));
			expect(readFileSync(file, "utf8")).toBe("A,B\n");
			expect(readdirSync(root)).toEqual(["Registry.csv"]);
			holder.stdin.write("\n");
			holder.stdin.end();
			await holder.exited;
			await ws.write(file, "A,B\n1,2\n");
			expect(readFileSync(file, "utf8")).toBe("A,B\n1,2\n");
		} finally {
			holder.kill();
			ws.close();
		}
	}, 30_000);
});

describe("a path longer than Windows once took", () => {
	test("a file at one is read, saved, listed as changed and committed", async () => {
		const root = mkdtempSync(join(base, "long-"));
		const git = (...args: string[]) => Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" });
		git("init", "-q");
		git("config", "user.name", "Test Developer");
		git("config", "user.email", "dev@example.com");
		const file = join(root, ...Array.from({ length: 6 }, (_, i) => `${i}-a-folder-with-a-long-name-for-a-check-of-long`), "Long.ssl");
		expect(file.length).toBeGreaterThan(300);
		mkdirSync(dirname(file), { recursive: true });
		const ws = new WorkspaceFiles(root);
		const repo = new Git(root);
		try {
			await ws.write(file, ":RETURN 1;\r\n");
			expect((await ws.read(file)).text).toBe(":RETURN 1;\r\n");
			const said = await repo.status();
			// As the workspace names it.
			const realFile = said!.files[0]?.path ?? "nothing";
			expect(basename(realFile)).toBe("Long.ssl");
			expect(said!.files).toHaveLength(1);
			await repo.stage([realFile]);
			await repo.commit("A file at a long path");
			expect((await repo.status())!.files).toEqual([]);
		} finally {
			await repo.dispose();
			ws.close();
		}
	}, 30_000);
});

describe("the terminal", () => {
	test("a shell is not given what the app was started with", () => {
		expect(sanitizeTerminalEnv({ Path: "C:\\x", ELECTROBUN_LAUNCHER_PID: "1", HUTCH_ACTIVE_CHANNEL: "a", SystemRoot: "C:\\WINDOWS" }, "win32")).toEqual({ Path: "C:\\x", SystemRoot: "C:\\WINDOWS", TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "SSL Studio" });
	});

	test("is one: Tab completes, Ctrl+C gives the line up, a new size is told, and its programs end with it", async () => {
		let output = "";
		const manager = new TerminalManager({ onData: (_id, text) => void (output += text), onExit: () => {} });
		const until = async (what: RegExp) => {
			for (let i = 0; i < 400 && !what.test(output); i++) await Bun.sleep(50);
			expect(output).toMatch(what);
			output = "";
		};
		try {
			const shell = manager.create({ profileId: windows ? "powershell" : "bash", cols: 100, rows: 24 }, base);
			expect(shell.pty).toBe(true);
			if (windows) {
				expect(shell.windowsBuild).toBeGreaterThan(17000);
				await until(/PS [^>]*> /);
				manager.write(shell.id, "Get-ChildI\t");
				await until(/tem/);
				manager.write(shell.id, "\x03");
				await until(/PS [^>]*> /);
			} else {
				writeFileSync(join(base, "only-one-of-this-name"), "");
				manager.write(shell.id, "echo ready-$((40 + 2))\r");
				await until(/ready-42/);
				manager.write(shell.id, "echo ran-$((1 + 1)) only-one-of-th\t");
				await until(/is-name/);
				manager.write(shell.id, "\x03");
				// What is typed while the line is given up goes with it.
				for (let i = 0; i < 40 && !/up-2/.test(output); i++) {
					manager.write(shell.id, "echo up-$((1 + 1))\r");
					await Bun.sleep(250);
				}
				expect(output).toContain("up-2");
				expect(output).not.toContain("ran-2");
				output = "";
			}
			manager.resize(shell.id, 77, 20);
			manager.write(shell.id, windows ? "'wide ' + $Host.UI.RawUI.WindowSize.Width\r" : "echo wide $(stty size | cut -d' ' -f2)\r");
			await until(/wide 77/);
			manager.write(shell.id, `${windows ? "& " : ""}'${process.execPath}' -e "console.log('pid ' + process.pid); setInterval(() => {}, 1000)"\r`);
			for (let i = 0; i < 400 && !/pid \d+/.test(output); i++) await Bun.sleep(50);
			const program = Number(/pid (\d+)/.exec(output)![1]);
			manager.kill(shell.id);
			const alive = () => {
				try {
					return process.kill(program, 0);
				} catch {
					return false;
				}
			};
			for (let i = 0; i < 100 && alive(); i++) await Bun.sleep(50);
			expect(alive()).toBe(false);
		} finally {
			manager.disposeAll();
		}
	}, 60_000);
});

describe.skipIf(!Bun.which("git"))("git as its Windows installer sets it up: CRLF in the folder, LF in the repository", () => {
	const before = ":PROCEDURE A;\r\n:RETURN 1;\r\n:ENDPROC;\r\n";
	const after = ":PROCEDURE A;\r\n:RETURN 2;\r\n:ENDPROC;\r\n";
	const plain = (text: string | null) => text?.replaceAll("\r\n", "\n") ?? null;
	const made = () => {
		const root = mkdtempSync(join(tmpdir(), "ssl-studio-crlf-"));
		const run = (...args: string[]) => {
			const ran = Bun.spawnSync(["git", "-C", root, ...args]);
			if (ran.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
			return ran.stdout.toString();
		};
		run("init", "-q");
		for (const [name, value] of [["core.autocrlf", "true"], ["user.name", "A Developer"], ["user.email", "developer@example.com"], ["commit.gpgsign", "false"]]) run("config", name!, value!);
		writeFileSync(join(root, "A.ssl"), before);
		// One the app wrote itself, with LF: git warns that it will be CRLF, which is no failure.
		writeFileSync(join(root, "note.md"), "One\n");
		return { root, file: join(root, "A.ssl"), run, git: new Git(root) };
	};
	test("a file is staged and committed, and is then unchanged", async () => {
		const { root, file, run, git } = made();
		await git.stage([file, join(root, "note.md")]);
		const said = await git.commit("Add A");
		expect(said).toContain("Add A");
		expect(said).not.toContain("warning");
		expect(run("cat-file", "-p", "HEAD:A.ssl")).toBe(plain(before)!);
		expect((await git.status())!.files).toEqual([]);
		// Saved again as it was: still nothing to commit.
		writeFileSync(file, before);
		expect((await git.status())!.files).toEqual([]);
		removeFolder(root);
	});
	test("one changed line is one changed line, whose author is told, and is put back with the file's line ends", async () => {
		const { root, file, git } = made();
		await git.stage([file]);
		await git.commit("Add A");
		writeFileSync(file, after);
		expect((await git.status())!.files.map((f) => [f.path, f.unstaged])).toEqual([[file, "modified"], [join(root, "note.md"), "untracked"]]);
		const lines = (text: string) => text.split(/\r?\n/);
		expect(lineChanges(lines((await git.base(file, "index"))!), lines(readFileSync(file, "utf8")))).toEqual([{ kind: "modified", line: 2, endLine: 2 }]);
		expect((await git.blameLine(file, 1))?.summary).toBe("Add A");
		expect((await git.blameLine(file, 1))?.author).toBe("A Developer");
		await git.discard(file);
		expect(readFileSync(file, "utf8")).toBe(before);
		removeFolder(root);
	});
	test("work put aside comes back with its line ends", async () => {
		const { root, file, git } = made();
		await git.stage([file]);
		await git.commit("Add A");
		writeFileSync(file, after);
		expect((await git.stash("push", "for later")).ok).toBe(true);
		expect(readFileSync(file, "utf8")).toBe(before);
		expect((await git.stash("pop")).ok).toBe(true);
		expect(readFileSync(file, "utf8")).toBe(after);
		removeFolder(root);
	});
});
