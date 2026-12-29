// What a person does before the parts of the window that come after its first page are there (ADR 0136), in the running
// app with those parts held back: a tab, a command and the keyboard must not be lost for it.
import { expect, test } from "bun:test";
import { inApp, type RunningApp } from "./runningApp";

/** Asks for a file by its name, and does not wait for it: it gets its tab once there is something to show in it. */
async function askFor(app: RunningApp, name: string) {
	await app.keys("mod+p");
	await app.until("quick open is there", async () => (await app.keyboard()).startsWith("combobox"));
	await app.type(name);
	await app.sees(name);
	await app.keys("enter");
}

test("a document that comes back comes into its tab, and what is typed then is written in it", inApp({ held: true, files: { "docs/round.md": "The round begins at the weir.\n" } }, async (app) => {
	await askFor(app, "round.md");
	await app.seesNo("begins at the weir");
	await app.letCome();
	await app.sees("begins at the weir");
	await app.keyboardOn("the document editor");
	await app.again();
	await app.seesNo("begins at the weir");
	await app.letCome();
	await app.sees("begins at the weir");
	await app.keyboardOn("the document editor");
	await app.toStart();
	await app.type("Early. ");
	await app.keys("mod+s");
	await app.saved("docs/round.md", "Early. The round begins at the weir.\n");
}));

test("a table, Settings and a shell that are asked for before they are there open as they come, with the keyboard", inApp({ held: true, files: { "registry/wells.csv": "Well,Depth\nW-1,12\nW-2,15\n" } }, async (app) => {
	await app.command("Preferences: Open Settings (UI)");
	await app.letCome();
	await app.until("Settings has the keyboard", () => app.measure("document.activeElement?.getAttribute('aria-label') === 'Search settings'"));
	await app.again();
	await app.keys("ctrl+`");
	await app.sees("Terminal");
	await app.letCome();
	await app.keyboardOn("the terminal");
	await app.again();
	await askFor(app, "wells.csv");
	await app.letCome();
	await app.sees("W-2");
	await app.keys("right", "enter");
	await app.keys("mod+a");
	await app.type("13");
	await app.keys("enter", "mod+s");
	await app.saved("registry/wells.csv", (text) => text.includes("13"));
}));

test("a panel takes the keyboard as it comes, unless that went elsewhere meanwhile", inApp({ held: true, git: true, files: { "Dry.ssl": "/* Dry;\n" } }, async (app) => {
	await app.command("Show Source control");
	await app.letCome();
	await app.sees("Commit");
	await app.until("the panel has the keyboard", () => app.measure("Boolean(document.activeElement?.closest('.sidebar'))"));
	await app.command("Show Explorer");
	await app.again();
	await app.command("Show Source control");
	await app.keys("mod+p");
	await app.until("quick open is there", async () => (await app.keyboard()).startsWith("combobox"));
	await app.letCome();
	await app.sees("Commit");
	expect(await app.keyboard()).toStartWith("combobox");
}));

test("what cannot be read says so in its place, and the rest of the window works", inApp({ held: true, files: { "docs/round.md": "The round.\n", "Dry.txt": "Dry\n" } }, async (app) => {
	await app.command("Show Source control");
	await app.letCome("reject");
	await app.sees("This panel could not be shown");
	await app.sees("A part of SSL Studio could not be read");
	await app.open("Dry.txt");
	await app.sees("1 | Dry");
	await app.type("Not ");
	await app.keys("mod+s");
	await app.saved("Dry.txt", "Not Dry\n");
	await app.open("round.md");
	await app.sees("This view could not be shown");
}));
