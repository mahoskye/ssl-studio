// One project in two tabs of a browser, as when a tab is copied by hand: the app keeps one unsaved text for a document, and
// what comes back after a crash and after an ordinary close has to be text that is unsaved, and never text that was saved (ADR 0132).
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { inApp, type RunningApp } from "./runningApp";

const files = { "one.ssl": "/* one;\n", "two.ssl": "/* two;\n" };
const SAID = "one.ssl has unsaved text in two tabs of the browser.";
/** The unsaved texts that the app has among its own files. */
const texts = (app: RunningApp): string[] => {
	const own = join(app.base, "home");
	return readdirSync(own, { recursive: true, encoding: "utf8" }).filter((path) => /^f-.*\.json$/.test(basename(path))).map((path) => JSON.parse(readFileSync(join(own, path), "utf8")).text);
};
const kept = (app: RunningApp, ...wanted: string[]) => app.until(() => `the app keeps ${JSON.stringify(wanted)}. It keeps ${JSON.stringify(texts(app))}`, () => JSON.stringify(texts(app)) === JSON.stringify(wanted));
const both = [(app: RunningApp) => app.killed(), (app: RunningApp) => app.again()];

test("text that was saved in one tab does not come back as unsaved because another tab had shown it", inApp({ files }, async (app) => {
	await app.open("one.ssl");
	await app.sees("1 | /* one;");
	let text = "/* one;\n";
	for (const end of both) {
		await app.toStart();
		await app.type("/* Rain;");
		await kept(app, `/* Rain;${text}`);
		await app.copied(async (first) => {
			await app.sees(`1 | /* Rain;${text.split("\n")[0]}`);
			// Typed on and saved, with the copy looking on.
			await first(async () => {
				await app.type("/* Snow;");
				await app.keys("mod+s");
				await app.saved("one.ssl", (text = `/* Rain;/* Snow;${text}`));
				await kept(app);
			});
		});
		// And once more with the copy closed.
		await app.type("/* Hail;");
		await kept(app, text.replace("/* Snow;", "/* Snow;/* Hail;"));
		await app.keys("mod+s");
		await app.saved("one.ssl", (text = text.replace("/* Snow;", "/* Snow;/* Hail;")));
		await kept(app);
		await app.seesNo(SAID);
		// Somebody else writes to it, and the next start has the file as it is.
		writeFileSync(app.path("one.ssl"), (text = `/* Pulled;\n${text}`));
		await app.sees("1 | /* Pulled;");
		await end(app);
		await app.sees("1 | /* Pulled;");
		await app.seesNo("unsaved changes");
	}
}));

test("once one tab has saved, what is typed in the other is the text that comes back, after a crash and after a close", inApp({ files }, async (app) => {
	for (const [name, end] of [["one", both[0]!], ["two", both[1]!]] as const) {
		const file = `${name}.ssl`;
		await app.open(file);
		await app.sees(`1 | /* ${name};`);
		await app.copied(async (first) => {
			await app.open(file);
			await app.sees(`1 | /* ${name};`);
			await app.type("/* Wind;");
			await kept(app, `/* Wind;/* ${name};\n`);
			await first(async () => {
				await app.type("/* Snow;");
				await kept(app, `/* Snow;/* ${name};\n`);
				await app.sees(`${file} has unsaved text in two tabs of the browser.`);
				await app.keys("mod+s");
				await app.saved(file, `/* Snow;/* ${name};\n`);
				await kept(app, `/* Wind;/* ${name};\n`);
			});
			await app.sees(`${file} has unsaved text in two tabs of the browser.`);
		});
		// The other is closed by now, and its text is still unsaved.
		await kept(app, `/* Wind;/* ${name};\n`);
		await end(app);
		await app.open(file);
		await app.sees(`1 | /* Wind;/* ${name};`);
		expect(app.disk(file)).toBe(`/* Snow;/* ${name};\n`);
		// It was made over the file as it was before, so to save it asks.
		await app.keys("mod+s");
		await app.until("it is asked", async () => (await app.front()).dialogs.length > 0);
		await app.click("Reload");
		await app.sees(`1 | /* Snow;/* ${name};`);
		await kept(app);
	}
}));

test("a tab that is closed before the other saves leaves its text, and a text that is given up is not kept for a tab that only shows it", inApp({ files }, async (app) => {
	await app.open("one.ssl");
	await app.sees("1 | /* one;");
	await app.copied(async (first) => {
		await app.open("one.ssl");
		await app.sees("1 | /* one;");
		await app.type("/* Wind;");
		await kept(app, "/* Wind;/* one;\n");
		await first(async () => {
			await app.type("/* Snow;");
			await kept(app, "/* Snow;/* one;\n");
		});
	});
	await app.keys("mod+s");
	await app.saved("one.ssl", "/* Snow;/* one;\n");
	await kept(app, "/* Wind;/* one;\n");
	await app.killed();
	await app.open("one.ssl");
	await app.sees("1 | /* Wind;/* one;");
	// Given up in a copy it is forgotten, though the first tab shows it still: nothing was typed there since it came back.
	await app.copied(async () => {
		await app.open("one.ssl");
		await app.sees("1 | /* Wind;/* one;");
		await app.keys("mod+w");
		await app.click("Discard changes");
		await kept(app);
	});
	expect(app.disk("one.ssl")).toBe("/* Snow;/* one;\n");
}));
