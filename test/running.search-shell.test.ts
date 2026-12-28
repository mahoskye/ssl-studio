// The window around the files, in the running app: the menu bar by the keyboard alone, and the panels that are shown.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";

const ONE = "/* one;\n:PROCEDURE One;\n:RETURN 1;\n:ENDPROC;\n";
const at = (app: RunningApp, entry: string) => app.until(`the keyboard is on ${entry}`, async () => (await app.keyboard()).startsWith(`menuitem "${entry}`));

test("the menu bar is gone through by the keyboard, its Edit menu is for the box or the script the keyboard came from, and it goes back there", inApp({ files: { "one.ssl": ONE } }, async (app) => {
	await app.open("one.ssl");
	await app.sees("1 | /* one;");
	// From a box: Cut takes the text of the box, and nothing of the script.
	await app.keys("mod+shift+f");
	await app.type("rain gauge");
	await app.keys("mod+a", "f10", "e");
	await at(app, "Undo");
	await app.keys("escape", "escape");
	expect(await app.keyboard()).toBe('textbox "Search"');
	await app.keys("f10", "e");
	await at(app, "Undo");
	await app.keys("c");
	await at(app, "Cut");
	await app.keys("enter");
	expect(await app.keyboard()).toBe('textbox "Search"');
	await app.sees(/textbox "Search" \(HAS/);
	expect(await app.clipboard()).toBe("rain gauge");
	// From the script: around the end of a menu, into a menu of it and out again.
	await app.click(".monaco-editor .view-lines");
	await app.keys("mod+home", "down", "down", "f10");
	await at(app, "Edit");
	await app.keys("left", "right", "up");
	await at(app, "Markdown");
	await app.keys("up");
	await at(app, "SSL & Code");
	await app.keys("right");
	await app.until("its own menu is open", async () => (await app.front()).dialogs.join() === "Edit,SSL & Code");
	await app.keys("left");
	await at(app, "SSL & Code");
	expect((await app.front()).dialogs).toEqual(["Edit"]);
	await app.keys("t");
	await at(app, "Toggle line comment");
	await app.keys("enter");
	expect(await app.keyboard()).toBe("the code editor");
	await app.keys("mod+s");
	await app.saved("one.ssl", ONE.replace(":RETURN", "/* :RETURN"));
	// What cannot be done now stays there and says why. Escape goes to the bar, and once more to the script.
	await app.keys("f10", "r", "down", "enter");
	await at(app, "Stop Debugging");
	await app.sees("{No active debug session} (disabled, HAS THE KEYBOARD)");
	await app.keys("escape");
	await at(app, "Run");
	expect((await app.front()).dialogs).toEqual([]);
	await app.keys("escape");
	expect(await app.keyboard()).toBe("the code editor");
}));

/** `again` gives the app another address, and a browser keeps what a window remembers by address: with this it stays the same. */
const atOneAddress = (app: RunningApp) => {
	const port = (app as unknown as { port: number }).port;
	Object.defineProperty(app, "port", { get: () => port, set() {} });
};
/** Which panels are there, and how much of the window's width and height the editor has. */
const layout = (app: RunningApp) =>
	app.measure<string>(`(() => {
		const box = (name) => document.querySelector('[aria-label="' + name + '"]:is(aside, section)')?.getBoundingClientRect();
		const [side, bottom, right] = ["Side panel", "Bottom panel", "Right panel"].map(box);
		const editor = document.querySelector("section.group").getBoundingClientRect();
		return [side && "side", bottom && "bottom", right && "right"].filter(Boolean).join() + ":" + (Math.abs(editor.left - (side?.right ?? 44)) < 12 ? " from the side" : "") + (Math.abs(editor.right - (right?.left ?? innerWidth)) < 12 ? " to the right" : "") + (Math.abs(editor.bottom - (bottom?.top ?? innerHeight - 24)) < 24 ? " down" : "");
	})()`);
const stands = (app: RunningApp, panels: string) => {
	let now = "";
	return app.until(() => `the panels are "${panels}". They are "${now}"`, async () => (now = await layout(app)) === `${panels}: from the side to the right down`);
};

test("the layout buttons show and hide the three panels, the editor takes the room, and it is so the next time until it is reset", inApp({ files: { "one.ssl": ONE } }, async (app) => {
	atOneAddress(app);
	await app.open("one.ssl");
	await stands(app, "side,bottom");
	await app.click("Side panel");
	await stands(app, "bottom");
	await app.click("Bottom panel");
	await stands(app, "");
	await app.click("Right panel");
	await stands(app, "right");
	await app.sees("Question for the agent", "aside");
	await app.again();
	await app.sees("1 | /* one;");
	await stands(app, "right");
	// The menu says what each would do now.
	await app.click("Layout");
	await app.sees("Show the side panel");
	await app.sees("Hide the right panel");
	await app.click("Reset the layout");
	await stands(app, "side,bottom");
	// Hidden while the keyboard is in it, the keyboard goes to the script; shown again it stays there.
	await app.keys("mod+shift+e");
	expect(await app.keyboard()).toBe('treeitem "one.ssl"');
	await app.keys("mod+b");
	await stands(app, "bottom");
	expect(await app.keyboard()).toBe("the code editor");
	await app.keys("mod+b");
	await stands(app, "side,bottom");
	expect(await app.keyboard()).toBe("the code editor");
	await app.click("Maximize panel size");
	await app.seesNo("1 | /* one;");
	await app.click("Restore panel size");
	await stands(app, "side,bottom");
	await app.sees("1 | /* one;");
}));
