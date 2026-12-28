// A category may have dots of its own: `src/Rain.Days/DaySum.ssl` is called `Rain.Days.DaySum`. What is taken apart at the
// first dot, or at the last but one, is then the name of nothing, and each of these said that the script was not there.
import { describe, expect, test } from "bun:test";
import { callsLeft, isNamed } from "../src/shared/callPath";
import type { ReleaseCall } from "../src/shared/releaseContents";
import { callsToNothing } from "../src/shared/releaseContents";
import { codeMatchesRef } from "../src/shared/workContext";
import { refMatchesWorkspace } from "../src/view/plan/assist";
import { nodeCodeDetails } from "../src/view/plan/built";
import { newPlan } from "../src/view/plan/model";

const FILES = ["src/Rain.Days/DaySum.ssl", "src/Rain.Days/DayList.ds", "src/Snow.Pillows/PillowLib.ssl", "src/Main/Desk.ssl"];

describe("a category with dots of its own", () => {
	test("a file is the one a name means when the whole of the name is its own, folders and all", () => {
		for (const name of ["DaySum", "Rain.Days.DaySum", "rain.days.daysum", "src.Rain.Days.DaySum", "Rain.Days/DaySum"]) expect([name, isNamed("src/Rain.Days/DaySum.ssl", name)]).toEqual([name, true]);
		// Half a category names another one, or none; so does half a word.
		for (const name of ["Days.DaySum", "Sum", "Rain.DaySum", "Snow.Days.DaySum", "Rain.Days.DaySum.Of", "", "."]) expect([name, isNamed("src/Rain.Days/DaySum.ssl", name)]).toEqual([name, false]);
		expect(isNamed("C:\\ws\\src\\Rain.Days\\DayList.ds.txt", "Rain.Days.DayList")).toBe(true);
	});

	test("a call into it is no call to nothing, and one to a script that is gone from it is, by its whole name", () => {
		const call = (from: string, to: string | null, name: string): ReleaseCall => ({ from, to, name });
		const lost = (...names: string[]) => callsToNothing(names.map((name) => call("src/Main/Desk.ssl", null, name)), FILES, "src").map(({ name }) => name);
		const there: [string, string][] = [["Rain.Days.DaySum", FILES[0]!], ["Rain.Days.DaySum.Of", FILES[0]!], ["Rain.Days.DayList", FILES[1]!], ["Snow.Pillows.PillowLib.ChangeOf", FILES[2]!]];
		expect(callsToNothing(there.map(([name, file]) => call("src/Main/Desk.ssl", file, name)), FILES, "src")).toEqual([]);
		// The script is there and the procedure is not: that one is named with it.
		expect(lost("Rain.Days.DaySum.Gone")).toEqual(["Rain.Days.DaySum.Gone"]);
		expect(lost("Rain.Days.Gone.Of", "Snow.Pillows.Lost")).toEqual(["Rain.Days.Gone", "Snow.Pillows.Lost"]);
		// "Rain" has a script "Days" beside the folder "Rain.Days": its procedures are no scripts of that one.
		expect(callsToNothing([...there.map(([name, file]) => call("src/Main/Desk.ssl", file, name)), call("src/Main/Desk.ssl", "src/Rain/Days.ssl", "Rain.Days.Of")], [...FILES, "src/Rain/Days.ssl"], "src")).toEqual([]);
		expect(callsToNothing([call("src/Main/Desk.ssl", null, "Rain.Days.Gone")], [...FILES, "src/Rain/Days.ssl"], "src").map(({ name }) => name)).toEqual(["Rain.Days.Gone"]);
		// Beside it a category without one, and one that is not here at all, of which nothing is said.
		expect(lost("Main.Gone.Open", "Rain.Hours.HourSum.Of")).toEqual(["Main.Gone"]);
	});

	test("the call is told what it is called now when the category got another name", () => {
		const right = [{ from: "src/Main/Desk.ssl", to: "src/Rain.Days/DaySum.ssl", name: "Rain.Days.DaySum.Of" }];
		const lost = callsToNothing([...right, { from: "src/Main/Desk.ssl", to: "src/Rain.Days/DaySum.ssl", name: "Rain.Daily.DaySum.Of" }], FILES, "src");
		expect(lost.map(({ name, now }) => [name, now])).toEqual([["Rain.Daily.DaySum", "Rain.Days.DaySum"]]);
	});

	test("a chart, a ticket and a plan's check find the script and its procedure", () => {
		expect(codeMatchesRef("/ws/src/Snow.Pillows/PillowLib.ssl", "Snow.Pillows.PillowLib.ChangeOf", "/ws")).toBe(true);
		expect(codeMatchesRef("/ws/src/Snow.Pillows/PillowLib.ssl", "Rain.Days.PillowLib.ChangeOf", "/ws")).toBe(false);
		const symbols = [{ name: "ChangeOf", kind: 12, path: "/ws/src/Snow.Pillows/PillowLib.ssl" }];
		const known = (ref: string) => refMatchesWorkspace(ref, symbols, FILES.map((file) => `/ws/${file}`), "/ws");
		expect(["Snow.Pillows.PillowLib.ChangeOf", "Snow.Pillows.PillowLib", "Rain.Days.DayList", "PillowLib.ChangeOf"].map(known)).toEqual([true, true, true, true]);
		expect(["Rain.Pillows.PillowLib.ChangeOf", "Pillows.PillowLib.ChangeOf", "Snow.Pillows.PillowLib.Gone"].map(known)).toEqual([false, false, false]);
	});

	test("two scripts that each have an `Of` are two calls of a step", () => {
		const plan = newPlan("Days");
		const step = { id: "s1", kind: "call" as const, text: "Sum", ref: "Rain.Days.DaySum.Of" };
		const units = [{ name: "Of", script: "src/Main/Desk.ssl", nodes: ["s1"], calls: ["Rain.Days.DaySum.Of", "Snow.Pillows.PillowLib.Of", "PillowLib.Of", "Main.Desk.Of"], hash: "x" }];
		const details = nodeCodeDetails({ ...plan, nodes: [...plan.nodes, step], built: { at: "2026-12-28", planHash: "x", nodes: {}, units } } as any, step as any);
		expect(details.primaryRef).toBe("Rain.Days.DaySum.Of");
		expect(details.calls).toEqual(["Rain.Days.DaySum.Of", "Snow.Pillows.PillowLib.Of"]);
	});

	test("a category renamed takes its calls along, with the dots it had and the ones it gets", () => {
		const moved = ["DaySum", "DayList"].map((name) => ({ from: `Rain.Days.${name}`, to: `Rain.Daily.${name}` }));
		expect(callsLeft(moved)).toEqual({ query: "Rain\\.Days\\.(DaySum|DayList)", regex: true, replacement: "Rain.Daily.$1" });
	});
});
