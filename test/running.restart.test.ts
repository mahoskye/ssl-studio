// The app opened again, as on the next morning: where the keyboard is, and what a save writes, in the running app.
import { expect, test } from "bun:test";
import { inApp } from "./runningApp";

test("with two sides open the keyboard comes back to the one in use, and a save writes what was typed there", inApp({
	files: { "a.txt": "Old wells\n", "Dry.ssl": "/* Dry;\n", "Wet.ssl": "/* Wet;\n" },
}, async (app) => {
	await app.open("a.txt");
	await app.open("Wet.ssl");
	await app.open("a.txt");
	await app.keys("mod+\\");
	await app.open("Dry.ssl");
	await app.sees("1 | /* Dry;");
	await app.again();
	await app.sees("1 | /* Dry;");
	await app.until("the code has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.type("/* Seen; ");
	await app.keys("mod+s");
	await app.saved("Dry.ssl", "/* Seen; /* Dry;\n");
	expect(app.disk("a.txt")).toBe("Old wells\n");
	expect(await app.look()).not.toContain("unsaved changes");
	// The other way round: the first side in use.
	await app.click({ x: 500, y: 300 });
	await app.keys("mod+home");
	await app.type("Newer. ");
	await app.keys("mod+s");
	await app.saved("a.txt", "Newer. Old wells\n");
	await app.again();
	await app.sees("Newer. Old wells");
	await app.until("the code has the keyboard", async () => (await app.keyboard()) === "the code editor");
	await app.type("Newest. ");
	await app.keys("mod+s");
	await app.saved("a.txt", (text) => /Newest\. /.test(text));
	expect(app.disk("Dry.ssl")).toBe("/* Seen; /* Dry;\n");
}));
