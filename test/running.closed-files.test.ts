// The findings of files that are not open, in the running app: a caller of a procedure that is gone is told of before
// somebody opens it (ADR 0138).
import { writeFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { inApp } from "./runningApp";

const LEVEL = ":PROCEDURE Depth;\n\n\t:RETURN 1;\n:ENDPROC;\n";
const CALLER = ':PROCEDURE SumUp;\n\n\t:RETURN ExecFunction("Wells.Level.Depth");\n:ENDPROC;\n';
const problems = "section[aria-label='Bottom panel']";

test("Problems lists the caller of a procedure that is gone in a file nobody has open, says so above once it is opened, and lets it go once it is mended", inApp({ files: { "src/Wells/Level.ssl": LEVEL, "src/Wells/Report.ssl": CALLER, "src/Wells/Week.ssl": CALLER } }, async (app) => {
	await app.open("src/Wells/Level.ssl");
	await app.sees("No problems", problems);
	await app.seesNo("FILES NOT OPEN", problems);
	// The looks that the start and an opened file bring are over: what comes now comes of the change.
	const still = () => Bun.sleep(2000);
	await still();
	// Another name for it, as by hand or from git.
	writeFileSync(app.path("src/Wells/Level.ssl"), LEVEL.replace("Depth", "DepthNow"));
	await app.sees(/FILES NOT OPEN 2 2/, problems);
	// Folded: of the files that are not open only how much there is.
	expect(await app.look(problems)).not.toContain("Report.ssl");
	// The tab counts what is being worked in; its words tell of these too.
	expect(await app.measure<string>(`document.querySelector("section[aria-label='Bottom panel'] [role=tab][aria-selected=true]").title`)).toBe("Current file (Level.ssl): no problems · Other project files: no problems · Files not open: 2 warnings");
	await app.click("FILES NOT OPEN 2 2");
	await app.sees(/Report\.ssl[^]*Depth[^]*unknown_procedure[^]*Week\.ssl[^]*unknown_procedure/, problems);

	// Opened, it is the current file, and no longer one of these.
	await app.open("src/Wells/Report.ssl");
	await app.sees(/Report\.ssl[^]*Current[^]*unknown_procedure[^]*FILES NOT OPEN[^]*Week\.ssl/, problems);
	const counted = async () => app.measure<number>(`[...document.querySelectorAll(".problems .problems-file-row .label")].filter((each) => each.textContent === "Report.ssl").length`);
	expect(await counted()).toBe(1);

	await still();
	writeFileSync(app.path("src/Wells/Week.ssl"), CALLER.replace("Depth", "DepthNow"));
	await app.seesNo("FILES NOT OPEN", problems);
	await app.sees("unknown_procedure", problems);
}));
