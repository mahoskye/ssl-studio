// Code of the project for a step of a chart, picked from a list: which code is offered, by which name, and what the step
// then says. And what "Set up project" opens, and where F2 on a class leads: both open something by name.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flush } from "solid-js";
import { connectTestRpc, dialogs, disconnectTestRpc, documents, files, first, resetAll, session, setState, until } from "./viewWithFakeServer";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";

const { pickCode } = await import("../src/view/plan/codePick");
const { setUpProject } = await import("../src/view/project");

const symbols = session.workspaceSymbols;
beforeAll(connectTestRpc);
afterAll(async () => {
	session.workspaceSymbols = symbols;
	await disconnectTestRpc();
});
beforeEach(() => {
	resetAll();
	setState((s) => {
		s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] };
		s.project = { code: "src" } as any;
		s.notices = [];
	});
	flush();
});

describe("code for a step of a chart", () => {
	const of = (name: string, path: string, kind = 12) => ({ name, kind, location: { uri: `file://${path}`, range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } } } }) as any;
	beforeEach(() => {
		first.answers = (method) => (method === "files" ? ["/ws/src/Rain.Days/DaySum.ssl", "/ws/src/Rain.Days/DayList.ds", "/ws/docs/plan.md", "/ws/.ssl-studio/old/DaySum.ssl"] : undefined);
		const known = [of("Of", "/ws/src/Rain.Days/DaySum.ssl"), of("Of", "/ws/src/Snow/Melt.ssl"), of("nCount", "/ws/src/Snow/Melt.ssl", 13), of("Of", "/elsewhere/Far.ssl")];
		// As the server does: for nothing typed a part, for a name all that fit it.
		session.workspaceSymbols = async (query) => (query === "" ? known : query.toLowerCase() === "late" ? [of("LateDays", "/ws/src/Snow/Melt.ssl")] : []);
	});

	test("scripts, data sources and procedures are listed by the name a script would call them by", async () => {
		let shown: any;
		dialogs.quickPick = (options: any) => ((shown = options), null);
		expect(await pickCode("Code", "rain.days.daysum.of")).toBeNull();
		expect(shown.items.map((item: any) => [item.label, item.detail, item.checked ?? false])).toEqual([
			["Rain.Days.DayList", "src/Rain.Days", false],
			["Rain.Days.DaySum", "src/Rain.Days", false],
			["Rain.Days.DaySum.Of", "src/Rain.Days/DaySum.ssl", true],
			["Snow.Melt.Of", "src/Snow/Melt.ssl", false],
		]);
		expect((await shown.find("Snow.Late")).map((item: any) => item.value)).toEqual(["Snow.Melt.LateDays"]);
		expect(shown.typed("Snow.Melt.ToCome").value).toBe("Snow.Melt.ToCome");
		// Words are no name.
		expect(shown.typed("the melt of a day")).toBeNull();
	});

	test("a step says the script and its procedure, or the whole name of a script, and keeps the whole name", async () => {
		const picks = async (value: string, find?: string) => {
			dialogs.quickPick = async (options: any) => (find && (await options.find(find)), value);
			return pickCode("Code");
		};
		expect(await picks("Rain.Days.DaySum.Of")).toEqual({ ref: "Rain.Days.DaySum.Of", text: "DaySum.Of" });
		expect(await picks("Rain.Days.DayList")).toEqual({ ref: "Rain.Days.DayList", text: "Rain.Days.DayList" });
		expect(await picks("Snow.Melt.LateDays", "late")).toEqual({ ref: "Snow.Melt.LateDays", text: "Melt.LateDays" });
		expect(await picks("Snow.Melt.ToCome")).toEqual({ ref: "Snow.Melt.ToCome", text: "Snow.Melt.ToCome" });
	});
});

describe("what setting up a project opens", () => {
	test("the paper it made that has a sentence to fill in, and none that was there before", async () => {
		for (const [made, opened] of [
			[[".ssl-studio/project.toml", "AGENTS.md"], "/ws/AGENTS.md"],
			[[".ssl-studio/project.toml", "README.md", "AGENTS.md"], "/ws/README.md"],
			[[".ssl-studio/project.toml"], ""],
		] as const) {
			resetAll();
			setState((s) => void (s.workspace = { root: "/ws", name: "ws", folders: [{ path: "/ws", name: "ws", primary: true }] }));
			flush();
			for (const name of ["README.md", "AGENTS.md"]) files.disk.set(`/ws/${name}`, { text: "x", mtime: 1 });
			first.answers = (method) =>
				method === "setupPreview" || method === "setupProject" ? [...made] : method === "docs" ? [{ path: "/ws/README.md", name: "README.md", group: "project", exists: true }] : method === "settings" ? { settings: structuredClone(DEFAULT_SETTINGS), effective: structuredClone(DEFAULT_SETTINGS) } : undefined;
			dialogs.choose = (_: string, options?: string[]) => options![0]!;
			await setUpProject();
			if (opened) await until(() => documents.has(opened));
			expect([...documents.keys()]).toEqual(opened ? [opened] : []);
		}
	});
});
