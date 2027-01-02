// A category may have dots of its own: `src/Rain.Days/DaySum.ssl` is called `Rain.Days.DaySum`. What is taken apart at the
// first dot, or at the last but one, is then the name of nothing, and each of these said that the script was not there.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRoot, flush } from "solid-js";
import { callsLeft, isNamed } from "../src/shared/callPath";
import type { ReleaseCall } from "../src/shared/releaseContents";
import { calledOutside, callsToNothing } from "../src/shared/releaseContents";
import { codeMatchesRef } from "../src/shared/workContext";
import { formatter, pinnedServer } from "./pinnedFormatter";
import { connectTestRpc, disconnectTestRpc, first, handshake, resetAll, serverRuns, setState, SILENT, until } from "./viewWithFakeServer";

const { refMatchesWorkspace } = await import("../src/view/plan/assist");
const { nodeCodeDetails } = await import("../src/view/plan/built");
const { newPlan } = await import("../src/view/plan/model");

const FILES = ["src/Rain.Days/DaySum.ssl", "src/Rain.Days/DayList.ds", "src/Snow.Pillows/PillowLib.ssl", "src/Main/Desk.ssl"];

describe("a category with dots of its own", () => {
	test("a file is the one a name means when the whole of the name is its own, folders and all", () => {
		for (const name of ["DaySum", "Rain.Days.DaySum", "rain.days.daysum", "src.Rain.Days.DaySum", "Rain.Days/DaySum"]) expect([name, isNamed("src/Rain.Days/DaySum.ssl", name)]).toEqual([name, true]);
		// Half a category names another one, or none; so does half a word.
		for (const name of ["Days.DaySum", "Sum", "Rain.DaySum", "Snow.Days.DaySum", "Rain.Days.DaySum.Of", "", "."]) expect([name, isNamed("src/Rain.Days/DaySum.ssl", name)]).toEqual([name, false]);
		expect(isNamed("C:\\ws\\src\\Rain.Days\\DayList.ds.txt", "Rain.Days.DayList")).toBe(true);
	});

	test("a name is read as its call has it: what is included, read or made is a script, and what is run may be a procedure", () => {
		const right = { from: "src/Main/Desk.ssl", to: FILES[0]!, name: "Rain.Days.DaySum.Of" };
		const said = (files: string[], ...calls: Partial<ReleaseCall>[]) => callsToNothing([right, ...calls.map((one) => ({ from: "src/Main/Desk.ssl", to: null, name: "", ...one }))], files, "src").map(({ name, now }) => `${name} > ${now ?? ""}`);
		// Named without a procedure it is there, whether the server found it or not. One procedure that is not there is told.
		expect(said(FILES, { name: "rain.days.DAYSUM" }, { name: "Main.Desk" }, { name: "Main.Desk.Gone" })).toEqual(["Main.Desk.Gone > "]);
		// The category's old name, beside categories with and without a dot: in an :INCLUDE, which the server finds, and where it is run.
		expect(said(FILES, { name: "Rain.Daily.DaySum", to: FILES[0]!, whole: true })).toEqual(["Rain.Daily.DaySum > Rain.Days.DaySum"]);
		expect(said(FILES, { name: "Rain.Daily.DaySum" }, { name: "Rain.Daily.DayList" })).toEqual(["Rain.Daily.DayList > Rain.Days.DayList", "Rain.Daily.DaySum > Rain.Days.DaySum"]);
		// What the server found says which part is the script, also where a procedure or another script goes by the last one.
		const open = [...FILES, "src/Main/Open.ssl"];
		const from = FILES[2]!;
		expect(said(open, { from, name: "Main.Desk", to: FILES[3]! }, { from, name: "Office.Desk.Open", to: FILES[3]! })).toEqual(["Office.Desk > Main.Desk"]);
		expect(said(FILES, { name: "Rain.Daily.DaySum", to: FILES[0]! }, { name: "Daily.DaySum.DaySum", to: FILES[0]! })).toEqual(["Daily.DaySum > Rain.Days.DaySum", "Rain.Daily.DaySum > Rain.Days.DaySum"]);
		// The script is there and its procedure is not: no script of that name in another category is meant.
		const gone = ["src/Rain/Days.ssl", FILES[2]!, FILES[3]!, "src/Main/Gone.ssl"];
		expect(callsToNothing([{ from: gone[1]!, to: FILES[3]!, name: "Main.Desk" }, { from: gone[1]!, to: null, name: "Rain.Days.Gone" }], gone, "src")).toEqual([{ name: "Rain.Days.Gone", by: [gone[1]!] }]);
		// Not where another script of it is none of ours.
		expect(said(FILES, { name: "Rain.Daily.DaySum" }, { name: "Rain.Daily.Frost" })).toEqual([]);
		// Without a dot in any category the middle of three is a script, and nothing is known of a longer name.
		const plain = ["src/Rain/DaySum.ssl", "src/Main/Desk.ssl", "src/Main/Open.ssl"];
		const calls = [{ from: plain[1]!, to: plain[0]!, name: "Rain.DaySum" }, { from: plain[0]!, to: null, name: "Main.Desk" }];
		const other = (name: string, whole?: boolean) => callsToNothing([...calls, { from: plain[1]!, to: null, name, ...(whole ? { whole } : {}) }], plain, "src").map(({ name, now }) => `${name} > ${now ?? ""}`);
		expect(["Days.DaySum.Gone", "Post.Mail.Open", "Vendor.Time.DaySum.Of"].map((name) => other(name))).toEqual([[], [], []]);
		expect(other("Rain.Days.DaySum", true)).toEqual(["Rain.Days.DaySum > Rain.DaySum"]);
		// A category of somebody else's that begins as one of ours is not ours: what is made of it says so, also of what is run.
		const beside = [...FILES, "src/Rain/Gauge.ssl"];
		expect(said(beside, { name: "Rain.Hours.HourSheet", whole: true }, { name: "Rain.Hours.HourSum" }, { name: "Rain.Hours.HourSum.Of" })).toEqual([]);
		expect(said(beside, { name: "Rain.Hours.Of" })).toEqual(["Rain.Hours > "]);
		// A name with a procedure in it says as much: of four parts the first two are no script.
		expect(said(beside, { name: "Rain.Hours.HourSum.Of" }, { name: "Rain.Hours.HourPeak" }, { name: "Rain.Weeks.WeekPeak" })).toEqual(["Rain.Weeks > "]);
		expect([other("Rain.Hours.HourPeak"), callsToNothing([...calls, ...["Rain.Hours.HourPeak", "Rain.Hours.HourSum.Of"].map((name) => ({ from: plain[1]!, to: null, name }))], plain, "src")]).toEqual([["Rain.Hours > "], []]);
	});

	test("a script that is gone from a category that is here is named itself, though one elsewhere is called as its procedure", () => {
		const files = ["src/Rain/DaySum.ssl", "src/Main/Load.ssl", "src/Main/Open.ssl", "src/Main/Desk.ssl"];
		const dotted = [...files, "src/Snow.Pillows/Open.ssl", "src/Snow.Pillows/Peak.ssl"];
		const from = "src/Main/Desk.ssl";
		const right = [["Main.Load.Go", files[1]!], ["Main.Open", files[2]!], ["Snow.Pillows.Open.Of", dotted[4]!]].map(([name, to]) => ({ from, to: to!, name: name! }));
		const said = (there: string[], ...calls: Partial<ReleaseCall>[]) => callsToNothing([...right.filter(({ to }) => there.includes(to)), ...calls.map((one) => ({ from, to: null, name: "", ...one }))], there, "src").map(({ name, now }) => `${name} > ${now ?? ""}`);
		// With as many dots in the other category or with fewer, and where a vendor's class is the only name with two.
		expect(["Rain.Gauge.Load", "Rain.Gauge.Open", "Rain.Gauge.Peak"].map((name) => said(dotted, { name }))).toEqual([["Rain.Gauge > "], ["Rain.Gauge > "], ["Rain.Gauge > "]]);
		expect(said(files, { name: "Vendor.Tools.Sheet", whole: true }, { name: "Rain.Gauge.Load" })).toEqual(["Rain.Gauge > "]);
		// A second name that the other category has too is no chance any more: this one was renamed.
		expect(said(dotted, { name: "Rain.Packs.Open" }, { name: "rain.packs.PEAK" })).toEqual(["Rain.Packs.Open > Snow.Pillows.Open", "rain.packs.PEAK > Snow.Pillows.Peak"]);
		// Nothing is here of either: one name that ours has too says nothing, with as many dots or with fewer.
		expect(["Ice.Packs.Peak", "Ice.Packs.Load"].map((name) => said(dotted, { name }))).toEqual([[], []]);
		// A category that is known from a call alone goes before a guess as well, and nothing is known of its scripts.
		expect(said(dotted, { name: "Post.Mail", whole: true }, { name: "Post.Mail.Open" })).toEqual([]);
		// A script that is gone may be called as another category is: it is one all the same.
		expect(said([...dotted, "src/Snow.Pillows.Old/Peak.ssl"], { name: "Snow.Pillows.Old" })).toEqual(["Snow.Pillows.Old > "]);
		// A document has a dot in its name, and is no category with one.
		expect(said([...files, "docs/tickets/SN-1.md"], { name: "Rain.Packs.Open" }, { name: "Rain.Packs.Load" })).toEqual(["Rain.Packs > "]);
	});

	test("a category that got a dot or lost it is told by both of its names, also of a script that is run by its name alone", () => {
		const desk = "src/Main.Rooms/Desk.ssl";
		const said = (files: string[], ...calls: Partial<ReleaseCall>[]) => callsToNothing(calls.map((one) => ({ from: desk, to: null, name: "", ...one })), files, "src").map(({ name, now }) => `${name} > ${now ?? ""}`);
		const now = ["src/Rain/DaySum.ssl", "src/Rain/DayPeak.ssl", "src/Main/Desk.ssl"];
		expect(said(now, { name: "Rain.DaySum", to: now[0]! }, { name: "Rain.Days.DaySum", to: now[0]!, whole: true }, { name: "Rain.Days.DayPeak" })).toEqual(["Rain.Days.DayPeak > Rain.DayPeak", "Rain.Days.DaySum > Rain.DaySum"]);
		// Run by nothing but the old names, two of them say it, though the new one has no dot.
		expect(said([...now, "src/Snow.Pillows/Peak.ssl"], { name: "Rain.DaySum", to: now[0]! }, { name: "Rain.Days.DaySum" }, { name: "Rain.Days.DayPeak" })).toEqual(["Rain.Days.DayPeak > Rain.DayPeak", "Rain.Days.DaySum > Rain.DaySum"]);
		const dotted = ["src/Rain.Days/DaySum.ssl", "src/Rain.Days/DayPeak.ssl", desk];
		expect(said(dotted, { name: "Rain.Days.DaySum.Of", to: dotted[0]! }, { name: "Rain.DayPeak" })).toEqual(["Rain.DayPeak > Rain.Days.DayPeak"]);
	});

	test("nothing is said of a name that ends in a dot, as it does while it is written", () => {
		const files = [...FILES, "src/Rain/Gauge.ssl"];
		const said = (...names: string[]) => [false, true].map((whole) => callsToNothing(names.map((name) => ({ from: "src/Main/Desk.ssl", to: null, name, ...(whole ? { whole } : {}) })), files, "src").map(({ name }) => name));
		expect(said("Rain.", "Rain.Days.", "Rain.Days.DaySum.", "Rain.Gone.", "Snow.", ".", "Rain..Gauge")).toEqual([[], []]);
		// Beside it the others are told as ever.
		expect(said("Rain.Days.", "Rain.Days.Gone")).toEqual([["Rain.Days.Gone"], ["Rain.Days.Gone"]]);
	});

	test("a release says of a script that is called by its name alone whether it holds it, and not that it is missing", () => {
		const script = (ref: string) => ({ ref, kind: "SSL Script", ticket: "SN-1" });
		const call = (name: string): ReleaseCall => ({ from: "src/Main/Desk.ssl", to: null, name });
		const files = [...FILES, "Shared/src/Rain.Days/DaySum.ssl"];
		const calls = [call("Snow.Pillows.PillowLib"), call("rain.days.daylist"), call("Rain.Days.DaySum"), call("Rain.Days.DaySum.Gone"), call("Rain.Hours.HourSum")];
		expect(calledOutside([script("src/Main/Desk.ssl"), script("src/Snow.Pillows/PillowLib.ssl")], calls, files, "src")).toEqual({
			unchanged: [{ name: "src/Rain.Days/DayList.ds", by: ["src/Main/Desk.ssl"] }, { name: "src/Rain.Days/DaySum.ssl", by: ["src/Main/Desk.ssl"] }],
			missing: [{ name: "Rain.Days.DaySum.Gone", by: ["src/Main/Desk.ssl"] }, { name: "Rain.Hours.HourSum", by: ["src/Main/Desk.ssl"] }],
		});
		// Of two that go by the name, one is in it.
		expect(calledOutside([script("src/Main/Desk.ssl"), script("Shared/src/Rain.Days/DaySum.ssl")], [call("Rain.Days.DaySum")], files, "src")).toEqual({ unchanged: [], missing: [] });
		const elsewhere = files.at(-1)!;
		expect(calledOutside([script("src/Main/Desk.ssl")], [call("Rain.Days.DaySum")], [FILES[3]!, elsewhere], "src")).toEqual({ unchanged: [{ name: elsewhere, by: ["src/Main/Desk.ssl"] }], missing: [] });
		// Called by its name alone and with a procedure it is one script.
		const twice = [call("Rain.Days.DaySum"), { ...call("Rain.Days.DaySum.Of"), to: FILES[0]! }];
		const unchanged = { unchanged: [{ name: FILES[0]!, by: ["src/Main/Desk.ssl"] }], missing: [] };
		expect(calledOutside([script("src/Main/Desk.ssl")], twice, files, "src")).toEqual(unchanged);
		// A copy beside a ticket is not what runs, and a data source of the same name is none that is run as a script.
		const more = ["docs/tickets/SN-9/Rain.Days/DaySum.ssl", "src/Rain.Days/DaySum.ds", ...files];
		expect(calledOutside([script("src/Main/Desk.ssl"), script("src/Rain.Days/DaySum.ds")], [call("Rain.Days.DaySum")], more, "src")).toEqual(unchanged);
	});

	const DESK = "src/Main/Desk.ssl";
	/** What Health says of these calls of Desk.ssl: each name that leads nowhere, and what is here instead. */
	const lostOf = (files: string[], ...calls: Partial<ReleaseCall>[]) => callsToNothing(calls.map((one) => ({ from: DESK, to: null, name: "", ...one })), files, "src", "docs").map(({ name, now }) => `${name} > ${now ?? ""}`);

	test("one script of a category that is not here is a vendor's, though ours has one of that name, unless the server led the call to ours", () => {
		const files = ["src/Rain/Load.ssl", "src/Rain.Days/Peak.ssl", DESK];
		const right = [{ name: "Rain.Load.Of", to: files[0]! }, { name: "Rain.Days.Peak.Of", to: files[1]! }];
		for (const name of ["Vendor.Load", "Vendor.Load.Send", "Vendor.Tools.Load", "Vendor.Tools.Peak"]) expect([name, lostOf(files, ...right, { name }, { name, whole: true })]).toEqual([name, []]);
		expect(lostOf(files, ...right, { name: "Vendor.Load.Of", to: files[0]! })).toEqual(["Vendor.Load > Rain.Load"]);
		// Two of them are no chance any more, and with two categories that both have them there is none to offer.
		const both = [...files, "src/Rain/Peak.ssl"];
		const two = [{ name: "Gauges.Load" }, { name: "gauges.PEAK" }];
		expect(lostOf(both, ...right, ...two)).toEqual(["Gauges.Load > Rain.Load", "gauges.PEAK > Rain.Peak"]);
		// One that nothing calls by its folder's name has them as well, and the one that is called is meant.
		expect(lostOf([...both, "src/Snow/Load.ssl", "src/Snow/Peak.ssl"], ...right, ...two)).toEqual(["Gauges.Load > Rain.Load", "gauges.PEAK > Rain.Peak"]);
		// Those that call each other by the old name cover nothing.
		expect(lostOf(both, ...right, { ...two[0], from: both[3]! }, { ...two[1], from: both[0]! })).toEqual(["Gauges.Load > Rain.Load", "gauges.PEAK > Rain.Peak"]);
		// A category that is here was not renamed, though another one has all that is called in it.
		expect(lostOf(["src/Snow/Load.ssl", ...both], ...right, { name: "Snow.Load.Of", to: "src/Snow/Load.ssl" }, { name: "Snow.Peak" })).toEqual(["Snow.Peak > "]);
		expect(lostOf([...both, "src/Snow/Load.ssl", "src/Snow/Peak.ssl"], ...right, { name: "Snow.Load.Of", to: "src/Snow/Load.ssl" }, { name: "Gauges.Load" }, { name: "Gauges.Peak" })).toEqual([]);
	});

	test("scripts of ours that each cover one of a vendor's by the same name are no new category of it", () => {
		const files = ["src/Common/Clock.ssl", "src/Common/Mail.ssl", DESK];
		const calls = [{ name: "Common.Clock.Now", to: files[0]! }, { name: "Vendor_Tools.Mail.Send" }, { name: "Vendor_Tools.Clock.Now" }];
		const covers = files.slice(0, 2).map((from) => ({ from, name: `Vendor_Tools.${from.includes("Clock") ? "Clock.Now" : "Mail.Send"}` }));
		expect(lostOf(files, ...calls, ...covers)).toEqual([]);
		// Where one of the two covers nothing, that is no reason any more.
		expect(lostOf(files, ...calls, covers[0]!)).toEqual(["Vendor_Tools.Clock > Common.Clock", "Vendor_Tools.Mail > Common.Mail"]);
	});

	test("a category that was renamed with every call left behind is told, where the others go by their folders' names", () => {
		const files = ["src/Rainfall/DaySum.ssl", "src/Rainfall/Peak.ssl", "src/Snow/Lib.ssl", "src/Wells/Dip.ssl", DESK];
		const old = [{ name: "Rain.DaySum.Of", to: files[0]! }, { name: "Rain.Peak" }];
		const snow = { name: "Snow.Lib.Of", to: files[2]! };
		const told = ["Rain.DaySum > Rainfall.DaySum", "Rain.Peak > Rainfall.Peak"];
		expect(lostOf(files, ...old, snow)).toEqual(told);
		// A vendor's category beside them changes nothing.
		expect(lostOf(files, ...old, snow, { name: "Vendor.Tools.Send" })).toEqual(told);
		// One script is too few, one that the category does not have makes it another one, and where nothing goes by its folder it is the project's way.
		expect(lostOf(files, old[0]!, snow)).toEqual([]);
		expect(lostOf(files, ...old, snow, { name: "Rain.Gone" })).toEqual([]);
		expect(lostOf(files, ...old)).toEqual([]);
		// So it is where another category is called by a name of its own.
		expect(lostOf(files, ...old, snow, { name: "Levels.Dip.Of", to: files[3]! })).toEqual([]);
		expect(lostOf([...files, "src/Snow/Dip.ssl"], ...old, snow, ...[files[3]!, "src/Snow/Dip.ssl"].map((to) => ({ name: "Levels.Dip.Of", to })))).toEqual(["Levels.Dip > Snow.Dip"]);
		// The server gives both of the scripts of one name, and what the category is called now says which of them is meant.
		const twice = ["src/Snow/Peak.ssl", files[1]!].map((to) => ({ name: "Rain.Peak.Of", to }));
		expect(lostOf([...files, "src/Snow/Peak.ssl"], old[0]!, ...twice, snow)).toEqual(told);
		// One that is called by its folder's name too was renamed itself, and is none.
		expect(lostOf(files, ...old, snow, { name: "Levels.Dip.Of", to: files[3]! }, { name: "Wells.Dip.Of", to: files[3]! })).toEqual(["Levels.Dip > Wells.Dip", ...told]);
		// Two categories that have both scripts: nobody can say which.
		expect(lostOf([...files, "src/Melt/DaySum.ssl", "src/Melt/Peak.ssl"], ...old, snow)).toEqual([]);
	});

	test("a vendor's scripts are not told as those of a category that only forms and the scheduler start, unless the server led one there", () => {
		const files = ["src/Rain/DaySum.ssl", "src/Main/Night.ssl", "src/Screens/Load.ssl", "src/Screens/Save.ssl", DESK];
		const right = [{ name: "Rain.DaySum.Of", to: files[0]! }, { name: "Main.Night.Of", to: files[1]! }];
		for (const start of ["", ".Start"]) expect([start, lostOf(files, ...right, { name: `Framework.Load${start}` }, { name: `Framework.Save${start}` })]).toEqual([start, []]);
		// Led to a script of that name elsewhere, it is no better.
		const elsewhere = [...files, "src/Rain/Load.ssl"];
		expect(lostOf(elsewhere, ...right, { name: "Framework.Load.Of", to: elsewhere[5]! }, { name: "Framework.Save.Start" })).toEqual(["Framework.Load > Rain.Load"]);
		// One call that it led to the category is enough, whichever of the two scripts of that name it gives last.
		const both = [files[2]!, elsewhere[5]!].map((to) => ({ name: "Screen.Load.Of", to }));
		for (const led of [both, both.toReversed()]) expect(lostOf(elsewhere, ...right, ...led, { name: "Screen.Save" })).toEqual(["Screen.Load > Screens.Load", "Screen.Save > Screens.Save"]);
	});

	test("the last call by the name with a dot that a category has lost, or without the one it got, is told whole", () => {
		const files = ["src/Snow/Load.ssl", "src/Snow/Export.ssl", "src/Rain.Days/Peak.ssl", "src/Rain.Days/DaySum.ssl", DESK];
		const right = [{ name: "Snow.Load.Of", to: files[0]! }, { name: "Rain.Days.Peak.Of", to: files[2]! }];
		// What is included is a script by the whole of its name, and so is what a procedure stands behind.
		expect(lostOf(files, ...right, { name: "Snow.Pillows.Export", whole: true })).toEqual(["Snow.Pillows.Export > Snow.Export"]);
		for (const to of [files[1]!, null]) expect(lostOf(files, ...right, { name: "Snow.Pillows.Export.Of", to })).toEqual(["Snow.Pillows.Export > Snow.Export"]);
		expect(lostOf(files, ...right, { name: "Rain.DaySum" })).toEqual(["Rain.DaySum > Rain.Days.DaySum"]);
		expect(lostOf(files, ...right, { name: "Rain.DaySum.Gone" })).toEqual(["Rain.DaySum > Rain.Days.DaySum"]);
		// What is run may be a procedure as well, of a script that is gone: no other one is offered for it.
		expect(lostOf(files, ...right, { name: "Snow.Pillows.Export" })).toEqual(["Snow.Pillows > "]);
		// Without a script of that name the middle one is what is gone.
		expect(lostOf(files, ...right, { name: "Snow.Pillows.Melt" })).toEqual(["Snow.Pillows > "]);
		// Nor is it the same category because it begins with the same letters.
		expect(lostOf(files, ...right, { name: "Snowfall.Export" }, { name: "Rain.Daylight.Peak" })).toEqual([]);
	});

	test("a call that the server resolved leads somewhere where its script is here, whatever goes by the name of the procedure", () => {
		const files = ["src/Rain/Check.ssl", "src/Rain/Peak.ssl", DESK];
		const call = { name: "Rain.Check.Peak", to: "src/Rain/Peak.ssl" };
		// Check.ssl includes Peak.ssl, whose procedure goes by its own name.
		expect(lostOf(files, call, { name: "rain.peak", to: files[1]! })).toEqual([]);
		// Without Check.ssl it is that one that is gone, and no category "Rain.Check".
		for (const other of ["src/Snow/Lib.ssl", "src/Snow.Pillows/Lib.ssl"]) expect([other, lostOf([other, ...files.slice(1)], call, { name: "Rain.Peak.Peak", to: files[1]! })]).toEqual([other, ["Rain.Check > "]]);
		// Another call includes a script of "Rain.Check", so that is a category, and this one lost its new name as well.
		const renamed = [{ name: "Rain.Check.Sheet", to: "src/Snow/Sheet.ssl", whole: true }, { name: "Rain.Check.Peak", to: "src/Snow/Peak.ssl" }, { name: "Snow.Peak.Of", to: "src/Snow/Peak.ssl" }];
		expect(lostOf(["src/Rain/List.ds", "src/Snow/Sheet.ssl", "src/Snow/Peak.ssl", DESK], ...renamed)).toEqual(["Rain.Check.Peak > Snow.Peak", "Rain.Check.Sheet > Snow.Sheet"]);
		// Not resolved, the procedure is what is not there.
		expect(lostOf(files, { ...call, to: null })).toEqual(["Rain.Check.Peak > "]);
	});

	test("a release names the script that is called, and none that only has its name or its procedure's", () => {
		const script = (ref: string) => ({ ref, kind: "SSL Script", ticket: "SN-1" });
		const files = ["src/Rain/List.ds", "src/Snow/List.ds", "src/Rain.Days/Load.ssl", "src/Rain.Days/Check.ssl", "src/Snow/Check.ssl", "src/Rain/Days.ssl", DESK];
		const outside = (held: string[], name: string, whole: boolean, ...to: string[]) => {
			const { unchanged, missing } = calledOutside([DESK, ...held].map(script), to.map((path) => ({ from: DESK, to: path, name, ...(whole ? { whole } : {}) })), files, "src", "docs");
			return [unchanged.map((one) => one.name), missing.map((one) => one.name)];
		};
		// The server gives every script of the name, in all categories.
		expect(outside([files[0]!], "Rain.List", true, files[1]!, files[0]!)).toEqual([[], []]);
		expect(outside([], "rain.LIST", true, files[1]!, files[0]!)).toEqual([[files[0]!], []]);
		expect(outside([], "Rain.Days.Check.Of", false, files[4]!, files[3]!)).toEqual([[files[3]!], []]);
		// Run by its name alone, it is not the script with a procedure of that name.
		expect(outside([files[3]!], "Rain.Days.Load", false, files[3]!)).toEqual([[files[2]!], []]);
		// Two files of one name: the server's word says which, and without one the script in the code folder.
		const twins = (to: string | null, ...there: string[]) => calledOutside([script(DESK)], [{ from: DESK, to, name: "Rain.List" }], [DESK, ...there], "src", "docs").unchanged.map((one) => one.name);
		const [data, code, shared] = ["src/Rain/List.ds", "src/Rain/List.ssl", "Shared/src/Rain/List.ssl"] as const;
		expect([twins(data, code, data), twins(shared, code, shared), twins(null, data, shared, code)]).toEqual([[data], [shared], [code]]);
		// What is included has no procedure in its name, so "Rain.Days" is no script here. Of what is not here the server's word counts.
		expect(outside([], "Rain.Days.List", true, files[1]!)).toEqual([[files[1]!], []]);
	});

	test("a copy that is kept beside a ticket is no script: the call to it leads nowhere, and what it calls itself is nobody's call", () => {
		const copy = "docs/tickets/SN-9/Rain.Days/DaySum.ssl";
		const files = [copy, "src/Rain.Days/Peak.ssl", DESK];
		const right = { name: "Rain.Days.Peak.Of", to: files[1]! };
		const outside = (there: string[], ...calls: Partial<ReleaseCall>[]) => calledOutside([{ ref: DESK, kind: "SSL Script", ticket: "SN-1" }], calls.map((one) => ({ from: DESK, to: null, name: "", ...one })), there, "src", "docs");
		// The server reads the copy as well, and leads the call to it.
		for (const call of [{ name: "Rain.Days.DaySum" }, { name: "Rain.Days.DaySum", to: copy }, { name: "Rain.Days.DaySum", to: copy, whole: true }]) {
			expect(lostOf(files, right, call)).toEqual(["Rain.Days.DaySum > "]);
			expect(outside(files, call)).toEqual({ unchanged: [], missing: [{ name: "Rain.Days.DaySum", by: [DESK] }] });
			// With the script itself in its place both are right.
			const there = [...files, "src/Rain.Days/DaySum.ssl"];
			expect(lostOf(there, right, call)).toEqual([]);
			expect(outside(there, call)).toEqual({ unchanged: [{ name: "src/Rain.Days/DaySum.ssl", by: [DESK] }], missing: [] });
		}
		expect(lostOf(files, right, { name: "Rain.Days.DaySum.Of", to: copy })).toEqual(["Rain.Days.DaySum > "]);
		expect(lostOf(files, right, { from: copy, name: "Rain.Days.Gone" })).toEqual([]);
		// A folder of that name inside the code is a category.
		expect(lostOf(["src/docs/Page.ssl", DESK], { name: "docs.Gone" })).toEqual(["docs.Gone > "]);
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
		expect(["Snow.Pillows.PillowLib", "snow.pillows.pillowlib"].map((name) => codeMatchesRef("/ws/src/Snow.Pillows/PillowLib.ssl", name, "/ws"))).toEqual([true, true]);
		// Another script of the category, half of its name, a script of that name elsewhere, and the first of two names, which is a category.
		expect(["Snow.Pillows.Melt.ChangeOf", "Pillows.PillowLib", "Rain.PillowLib", "PillowLib.ChangeOf"].map((name) => codeMatchesRef("/ws/src/Snow.Pillows/PillowLib.ssl", name, "/ws"))).toEqual([false, false, false, false]);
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

describe("a category with dots, with the calls as the language server gives them", () => {
	beforeAll(connectTestRpc);
	afterAll(disconnectTestRpc);

	/** What the pinned server says of scripts on disk, as if they were in /ws. */
	const graphOf = async (scripts: Record<string, string>) => {
		const folder = mkdtempSync(join(tmpdir(), "ssl-dotted-"));
		const server = formatter(pinnedServer()!, {}, pathToFileURL(folder).href);
		try {
			for (const [path, text] of Object.entries(scripts)) {
				mkdirSync(dirname(join(folder, path)), { recursive: true });
				writeFileSync(join(folder, path), text);
			}
			let graph = await server.ask("ssl/callGraph", {});
			for (let i = 0; i < 200 && (graph.indexing || graph.nodes.length < Object.keys(scripts).length); i++) {
				await Bun.sleep(20);
				graph = await server.ask("ssl/callGraph", {});
			}
			// However the system and the server write the way there.
			return JSON.parse(JSON.stringify(graph).replace(new RegExp(`file://[^"]*?/${basename(folder)}(?=[/"])`, "g"), "file:///ws"));
		} finally {
			server.stop();
			rmSync(folder, { recursive: true, force: true });
		}
	};

	/** What Health says of a project: `scripts` are its files, and one ticket of the release R1 changed `changed`. */
	const healthOf = async (scripts: Record<string, string>, changed: string[], folders: Record<string, string>) => {
		const graph = await graphOf(scripts);
		resetAll();
		const ticket = { path: "/ws/docs/tickets/SN-1.md", name: "SN-1.md", group: "tickets", exists: true, ticket: "SN-1", title: "Peaks", status: "in-progress", release: "R1" };
		first.answers = (method) => {
			if (method === "docs") return [ticket];
			if (method === "files") return Object.keys(scripts).map((path) => `/ws/${path}`);
			if (method === "gitStatus") return { branch: "main", detached: false, initial: false, ahead: 0, behind: 0, files: [] };
			if (method === "gitTicketLog") return [{ sha: "a", shortSha: "a", time: 1, author: "", subject: "SN-1", files: changed.map((path) => ({ status: "M", path, inWorkspace: true })) }];
			return undefined;
		};
		const { docs, useProject } = await import("../src/view/project");
		const { refreshReleaseChecks, releaseChecks } = await import("../src/view/releaseChecks");
		const stop = createRoot((dispose) => (useProject(), dispose));
		try {
			setState((s) => {
				s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
				s.project = folders as any;
			});
			flush();
			await until(() => docs().length > 0);
			await serverRuns((request) => (request.method === "initialize" ? { ...handshake, capabilities: { experimental: { ssl: { callGraph: 1 } } } } : request.method === "ssl/callGraph" ? graph : SILENT));
			expect(await refreshReleaseChecks(true)).toBe(true);
			flush();
			return releaseChecks().map((check) => [check.level, check.path, check.line, check.text]);
		} finally {
			stop();
			resetAll();
		}
	};

	test("Health and a release tell only of what is not here, by the name it is called and the one it has now", async () => {
		const run = ":PROCEDURE Of;\n:RETURN 1;\n:ENDPROC;\n:RETURN Of();\n";
		const scripts = {
			"src/Rain.Days/DaySum.ssl": run,
			"src/Rain.Days/DayPeak.ssl": run,
			"src/Rain.Days/DayList.ds": "SELECT DAY FROM RAIN\n",
			"src/Rain.Days/Sheet.ssl": ":CLASS Sheet;\n:PROCEDURE Fill;\n:RETURN 1;\n:ENDPROC;\n",
			"src/Rain/Gauge.ssl": run,
			"src/Snow.Pillows/PillowLib.ssl": run,
			"src/Main/Desk.ssl": [
				":INCLUDE Rain.Days.DaySum;",
				":INCLUDE Rain.Weeks.WeekLib;",
				":DECLARE x;",
				'x := ExecFunction("Rain.Days.DayPeak", {});',
				'x := ExecFunction("Snow.Pillows.PillowLib", {});',
				'x := ExecFunction("Rain.Gauge.Of", {});',
				'x := RunDS("Rain.Days.DayList");',
				'x := RunDS("Rain.Months.MonthList");',
				'x := CreateUdObject("Rain.Days.Sheet");',
				'x := CreateUdObject("Rain.Hours.HourSheet");',
				'x := ExecFunction("Rain.Hours.HourSum", {});',
				'x := ExecFunction("Main.Late.Gone", {});',
				'x := ExecFunction("Loose", {});',
				":RETURN x;\n",
			].join("\n"),
			"src/Loose.ssl": run,
			"src/Main/Late.ssl": ":INCLUDE Rain.Daily.DaySum;\n:RETURN 1;\n",
			// Run first and included further down: that it is included says that the whole of it is a script's name.
			"src/Main/Night.ssl": ':DECLARE x;\nx := ExecFunction("Rain.Nights.NightSum", {});\n:INCLUDE Rain.Nights.NightSum;\n:RETURN x;\n',
			"src/Main/Board.ssl": ":CLASS Board;\n:INHERIT Rain.Years.YearSheet;\n:PROCEDURE Draw;\n:RETURN 1;\n:ENDPROC;\n",
		};
		// What is included, read, made or inherited from says of each vendor's category that it is none of the scripts of "Rain".
		expect(await healthOf(scripts, ["src/Main/Desk.ssl", "src/Snow.Pillows/PillowLib.ssl"], { code: "src" })).toEqual([
			["warn", "/ws/src/Main/Desk.ssl", 12, "Main.Late.Gone is not here, and Desk.ssl calls it."],
			["warn", "/ws/src/Main/Late.ssl", 1, "Rain.Daily.DaySum is not here, and Late.ssl calls it. There is a Rain.Days.DaySum here."],
			["warn", "/ws/docs/tickets/SN-1.md", undefined, `Release R1 calls what is not in this folder: ${["Main.Late.Gone", "Rain.Hours.HourSheet", "Rain.Hours.HourSum", "Rain.Months.MonthList", "Rain.Weeks.WeekLib"].map((name) => `${name} (called by src/Main/Desk.ssl)`).join(", ")}. Make sure that the target has it.`],
			[
				"note",
				"/ws/docs/tickets/SN-1.md",
				undefined,
				`Release R1 calls scripts that are not in it, and the target has to have them: ${["Loose.ssl", "Rain.Days/DayList.ds", "Rain.Days/DayPeak.ssl", "Rain.Days/DaySum.ssl", "Rain.Days/Sheet.ssl", "Rain/Gauge.ssl"].map((path) => `src/${path} (called by src/Main/Desk.ssl)`).join(", ")}.`,
			],
		]);
	});

	test("a call into a plain folder with a dot in its name is no call to nothing, and one that moved is found by its name and what is called in it", async () => {
		const has = (name: string) => `:PROCEDURE ${name};\n:RETURN 1;\n:ENDPROC;\n`;
		const calls = (...names: string[]) => `:DECLARE x;\n${names.map((name) => `x := ExecFunction("${name}", {});\n`).join("")}:RETURN x;\n`;
		const scripts = {
			"src/Rain.Days/DaySum.ssl": has("Of"),
			"src/Rain.Days/DayMean.ssl": has("Of"),
			"src/Snow/Melt.ssl": has("Of"),
			"src/Snow/Pack.ssl": has("Of"),
			"src/Main/Desk.ssl": calls("Rain.Days.DaySum.Of", "Rain.Days.DaySum.Late", "Rain.Daily.DaySum.Of", "Rain.Daily.DayMean.Of", "Snow.Melt.Of", "Main.Pack.Late", "Main.Melt.Of"),
		};
		expect(await healthOf(scripts, [], { code: "src" })).toEqual([
			["warn", "/ws/src/Main/Desk.ssl", 8, "Main.Melt is not here, and Desk.ssl calls it. There is a Snow.Melt here."],
			// One of that name without the procedure is not what is meant.
			["warn", "/ws/src/Main/Desk.ssl", 7, "Main.Pack is not here, and Desk.ssl calls it."],
			["warn", "/ws/src/Main/Desk.ssl", 5, "Rain.Daily.DayMean is not here, and Desk.ssl calls it. There is a Rain.Days.DayMean here."],
			["warn", "/ws/src/Main/Desk.ssl", 4, "Rain.Daily.DaySum is not here, and Desk.ssl calls it. There is a Rain.Days.DaySum here."],
			["warn", "/ws/src/Main/Desk.ssl", 3, "Rain.Days.DaySum.Late is not here, and Desk.ssl calls it."],
		]);
	});

	test("of scripts that share a name Health and a release tell of the one that is called, and a copy beside a ticket is none", async () => {
		const has = (...procedures: string[]) => `:DECLARE x;\n${procedures.map((name) => `:PROCEDURE ${name};\n:RETURN 1;\n:ENDPROC;\n`).join("")}:RETURN 1;\n`;
		const scripts = {
			"src/Rain/List.ds": "SELECT DAY FROM RAIN\n",
			"src/Snow/List.ds": "SELECT DAY FROM SNOW\n",
			"src/Rain/Lib.ssl": has("Of"),
			"src/Snow/Lib.ssl": has("Of"),
			// The procedure that is called in Check.ssl comes from Peak.ssl, and goes by the name of that one.
			"src/Rain/Check.ssl": `:INCLUDE Rain.Peak;\n${has("Of")}`,
			"src/Rain/Peak.ssl": has("Peak"),
			"src/Rain.Days/Load.ssl": has("Of"),
			"src/Rain.Days/Check.ssl": has("Load"),
			"src/Main/Desk.ssl": [
				":INCLUDE Rain.Lib;",
				":DECLARE x;",
				'x := RunDS("Rain.List");',
				'x := ExecFunction("Rain.Check.Peak", {});',
				'x := ExecFunction("Rain.Days.Load", {});',
				'x := ExecFunction("Rain.Days.Sum.Of", {});',
				":RETURN x;\n",
			].join("\n"),
			"papers/tickets/SN-9/Rain.Days/Sum.ssl": `${has("Of")}:DECLARE y;\ny := ExecFunction("Rain.Days.Gone", {});\n`,
		};
		const by = (path: string) => `${path} (called by src/Main/Desk.ssl)`;
		expect(await healthOf(scripts, ["src/Main/Desk.ssl", "src/Rain/List.ds"], { code: "src", docs: "papers" })).toEqual([
			["warn", "/ws/src/Main/Desk.ssl", 6, "Rain.Days.Sum is not here, and Desk.ssl calls it."],
			["warn", "/ws/docs/tickets/SN-1.md", undefined, `Release R1 calls what is not in this folder: ${by("Rain.Days.Sum.Of")}. Make sure that the target has it.`],
			["note", "/ws/docs/tickets/SN-1.md", undefined, `Release R1 calls scripts that are not in it, and the target has to have them: ${["Rain.Days/Load", "Rain/Check", "Rain/Lib"].map((name) => by(`src/${name}.ssl`)).join(", ")}.`],
		]);
	});
});
