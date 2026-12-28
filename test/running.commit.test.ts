// The everyday task `commit` (docs/qa/README.md), in the running app.
import { expect, test } from "bun:test";
import { inApp } from "./runningApp";
import { WELLS } from "./runningProject";

test("one of two changed files is staged and committed with its message, and the other stays changed", inApp({ files: WELLS, git: true, before: async (folder) => {
	await Bun.write(`${folder}/registry/wells.csv`, WELLS["registry/wells.csv"]!.replace("8.10", "8.30"));
	await Bun.write(`${folder}/AGENTS.md`, `${WELLS["AGENTS.md"]}\nDepths are in metres.\n`);
} }, async (app) => {
	await app.keys("mod+alt+g");
	await app.sees("Changes");
	await app.hover("wells.csv registry M");
	await app.click("Stage wells.csv");
	await app.sees("Staged Changes");
	await app.click("Commit message");
	await app.type("WL-7 The depth of the quarry");
	await app.keys("mod+enter");
	await app.until("the commit is there", () => app.git("log", "-1", "--format=%s") === "WL-7 The depth of the quarry");
	expect(app.git("show", "--name-only", "--format=", "HEAD")).toBe("registry/wells.csv");
	expect(app.git("status", "--porcelain")).toBe(" M AGENTS.md");
}));
