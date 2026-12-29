// Code of the project for a step of a chart, picked from a list: which code is offered, by which name, and what the step
// then says. And what "Set up project" opens, and where F2 on a class leads: both open something by name.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRoot, flush } from "solid-js";
import { connectTestRpc, dialogs, disconnectTestRpc, documents, files, first, resetAll, session, setState, until } from "./viewWithFakeServer";
import { DEFAULT_SETTINGS } from "../src/shared/protocol";

const { pickCode } = await import("../src/view/plan/codePick");
const { setUpProject } = await import("../src/view/project");
/** The app's own dialogs, beside the ones that stand in for them here: under another name they are not replaced. */
const own = (await import(`${"../src/view/dialogs.tsx"}?codeForAStep`)) as typeof import("../src/view/dialogs");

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
		first.answers = (method) => (method === "files" ? ["/ws/src/Rain.Days/DaySum.ssl", "/ws/src/Rain.Days/DayList.ds", "/ws/docs/plan.md", "/ws/.ssl-studio/old/DaySum.ssl", "/ws/src/.git/Kept.ssl"] : undefined);
		const known = [of("Of", "/ws/src/Rain.Days/DaySum.ssl"), of("Of", "/ws/src/Snow/Melt.ssl"), of("nCount", "/ws/src/Snow/Melt.ssl", 13), of("Of", "/elsewhere/Far.ssl"), of("Old", "/ws/.ssl-studio/old/DaySum.ssl")];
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

	/** The list itself, as it is opened for a step and worked with its keys and the pointer. Drawn without a page. */
	const opened = async (current = "") => {
		dialogs.quickPick = (options: any) => own.quickPick(options);
		return shownFor(pickCode("Code", current).then((code) => code?.ref ?? null));
	};
	const shownFor = async (picked: Promise<string | null>) => {
		await until(() => own.currentDialogOverlay() !== null);
		const g = globalThis as any;
		let dispose = () => {};
		g.__sslCaptureJsx = true;
		try {
			const page = createRoot((end) => {
				dispose = end;
				const shown: any = own.Dialogs();
				const list = shown.props.children(shown.props.when);
				return list.type(list.props);
			});
			const all = (node: any): any[] => (Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...("when" in node.props ? (node.props.when ? all(node.props.children) : []) : typeof node.props.children === "function" ? [] : all(node.props.children))] : []);
			// A list without a box to type in has the keys itself.
			const box = all(page).find((node) => node.type === "input" || (node.props.role === "listbox" && node.props.tabindex === 0)).props;
			const said = all(page).find((node) => node.props.role === "status")?.props.children ?? "";
			const each = all(page).find((node) => Array.isArray(node.props.each)).props;
			flush();
			let moves = 0;
			/** What a row is made of, as it is now. */
			const rowAt = (row: number) => {
				g.__sslCaptureJsx = true;
				try {
					return each.children(each.each[0], () => row).props;
				} finally {
					delete g.__sslCaptureJsx;
				}
			};
			return {
				said,
				/** The names in the list as long as nothing is typed, and the number of the row that is chosen. */
				names: each.each.map((item: any) => item.label) as string[],
				chosen: () => [...each.each, null].findIndex((_, row) => rowAt(row)["aria-selected"] === "true"),
				/** Whether a row begins the lines that stand apart from those above it. */
				apart: (row: number) => Boolean(rowAt(row).class[1]["quick-divide"]),
				/** The pointer comes to a row, or lies where it was and the list has moved under it. */
				point: (row: number, moved = true) => (rowAt(row).onMouseMove({ clientX: 5, clientY: (moves += Number(moved)) }), flush()),
				type: (text: string) => (box.onInput({ currentTarget: { value: text } }), flush()),
				press: (...keys: string[]) => keys.forEach((key) => (box.onKeyDown({ key, preventDefault() {}, stopPropagation() {} }), flush())),
				/** What came of it: the name of the code, or null when the list was left. */
				taken: async () => {
					// Enter in a list with nothing in it leaves it open.
					const open = own.currentDialogOverlay();
					if (open) own.finishDialogOverlay(open, null);
					dispose();
					return picked;
				},
			};
		} finally {
			delete g.__sslCaptureJsx;
		}
	};
	/** The names in the list for what is typed, from the top: each taken with the keys, in a list opened for it. */
	const listed = async (text: string, answered: () => Promise<unknown> = async () => {}) => {
		const names: string[] = [];
		for (let row = 0; row < 20; row++) {
			const list = await opened();
			list.type(text);
			await answered();
			flush();
			list.press(...Array(row).fill("ArrowDown"), "Enter");
			const name = await list.taken();
			// Below the last there is no other: the key stays there.
			if (name === null || name === names.at(-1)) return names;
			names.push(name);
		}
		return names;
	};
	/** The server's answers to the names asked for, each given when the test says so. */
	const held = () => {
		const waiting = new Map<string, (found: any[]) => void>();
		const known = session.workspaceSymbols;
		session.workspaceSymbols = (query) => (query === "" ? known(query) : new Promise((give) => waiting.set(query, give)));
		return async (query: string, ...found: any[]) => {
			await until(() => waiting.has(query));
			waiting.get(query)!(found);
			for (let i = 0; i < 5; i++) await Promise.resolve();
			flush();
		};
	};

	test("the list says that nothing fits, and that the project has no code only where it has none", async () => {
		const empty = async () => {
			let said = "";
			dialogs.quickPick = (options: any) => ((said = options.empty), null);
			await pickCode("Code");
			return said;
		};
		expect(await empty()).toBe("Nothing fits. A name such as Category.Script.Procedure is taken as it is.");
		// A data source is code too, though it has no procedure.
		session.workspaceSymbols = async () => [];
		expect(await empty()).toContain("Nothing fits.");
		first.answers = (method) => (method === "files" ? ["/ws/docs/plan.md"] : undefined);
		expect(await empty()).toBe("The project has no code yet. Type the name of what is to be written.");
		const list = await opened();
		expect(list.said).toBe("The project has no code yet. Type the name of what is to be written.");
		await list.taken();
	});

	test("a name that is still to be written is the first in the list, and the last while it is on the way to one that is there", async () => {
		const code = { "Rain.Days/DaySum.ssl": ["Of"], "Rain.Days/DayList.ds": [], "Snow/Gauge.ssl": ["ReadAll", "GETDEPTH", "Sum_Old", "Day12"], "Snow/Melt.ssl": ["MeltList", "MeanOf", "Meaning"], "Rivers/DayMean.ssl": ["Of"], "OldWells/Level.ssl": ["LoadAll", "Load2Sum"] };
		first.answers = (method) => (method === "files" ? Object.keys(code).map((file) => `/ws/src/${file}`) : undefined);
		const known = Object.entries(code).flatMap(([file, names]) => names.map((name) => of(name, `/ws/src/${file}`)));
		session.workspaceSymbols = async (query) => (query === "" ? known : []);
		// A longer name that goes on with another word is another one.
		expect(await listed("Snow.Gauge.Read")).toEqual(["Snow.Gauge.Read", "Snow.Gauge.ReadAll"]);
		expect(await listed("Snow.Gauge.Sum")).toEqual(["Snow.Gauge.Sum", "Snow.Gauge.Sum_Old"]);
		expect(await listed("Snow.Gauge.Day")).toEqual(["Snow.Gauge.Day", "Snow.Gauge.Day12"]);
		expect(await listed("Snow.Melt.Late")).toEqual(["Snow.Melt.Late"]);
		// One that ends inside a word or a number is not typed out yet.
		for (const [typed, there] of [["Snow.Gauge.Re", "ReadAll"], ["Snow.Gauge.GET", "GETDEPTH"], ["Snow.Gauge.Sum_", "Sum_Old"], ["Snow.Gauge.Day1", "Day12"]] as const) expect(await listed(typed)).toEqual([`Snow.Gauge.${there}`, typed]);
		expect((await listed("Snow.Melt.Mean")).at(-1)).toBe("Snow.Melt.Mean");
		const gauge = await listed("Snow.Gau");
		expect([gauge[0], gauge.at(-1), gauge.length]).toEqual(["Snow.Gauge", "Snow.Gau", 6]);
		// Small letters are typed to look for a name, and so are other capitals than those of its category and its script.
		for (const [typed, there] of [["snow.gauge.read", "Snow.Gauge.ReadAll"], ["rain.days.day", "Rain.Days.DayList"], ["Snow.gauge.Read", "Snow.Gauge.ReadAll"], ["snow.Melt.Melt", "Snow.Melt.MeltList"], ["wells.level", "OldWells.Level"]] as const) {
			const rows = await listed(typed);
			expect([rows[0], rows.at(-1)]).toEqual([there, typed]);
		}
		// What only ends a longer category is no part of that name.
		expect(await listed("Wells.Level")).toEqual(["Wells.Level", "OldWells.Level", "OldWells.Level.Load2Sum", "OldWells.Level.LoadAll"]);
		expect(await listed("Wells.Level.Load")).toEqual(["Wells.Level.Load", "OldWells.Level.Load2Sum", "OldWells.Level.LoadAll"]);
		expect(await listed("OldWells.Level.Load2")).toEqual(["OldWells.Level.Load2", "OldWells.Level.Load2Sum"]);
		// A category is no code: its scripts are looked for.
		const days = ["Rain.Days.DayList", "Rain.Days.DaySum", "Rain.Days.DaySum.Of"];
		expect(await listed("Rain.Days")).toEqual([...days, "Rain.Days"]);
		expect(await listed("Rain.Days.")).toEqual(days);
		// Without its category it is not what a script would call it by.
		expect(await listed("Gauge.Read")).toEqual(["Snow.Gauge.ReadAll", "Gauge.Read"]);
		expect(await listed("DayMean.Of")).toEqual(["Rivers.DayMean.Of", "DayMean.Of"]);
		// Nor is one word, also where no name has it in it: the folders of these scripts have.
		for (const word of ["snow", "src"]) expect([(await listed(word)).length > 4, (await listed(word)).at(-1)]).toEqual([true, word]);
		// One that is there is not offered a second time, whatever its capitals; and words are no name.
		expect(await listed("snow.Melt.meltlist")).toEqual(["Snow.Melt.MeltList"]);
		expect(await listed("melt of a day")).toEqual([]);
	});

	test("a name that is typed out whole is the first in the list, before longer ones that have it in them", async () => {
		first.answers = (method) => (method === "files" ? ["/ws/src/Rain/Days.ssl", "/ws/src/Old.Rain/Days.ssl"] : undefined);
		session.workspaceSymbols = async (query) => (query === "" ? [of("Of", "/ws/src/Old.Rain/Days.ssl")] : []);
		expect((await listed("rain.days"))[0]).toBe("Rain.Days");
	});

	test("what the server finds for a name joins the list, and an answer that comes late takes nothing out of it", async () => {
		const answer = held();
		const late = of("LateDays", "/ws/src/Snow/Melt.ssl");
		expect(await listed("LateDays", () => answer("LateDays", late))).toEqual(["Snow.Melt.LateDays", "LateDays"]);
		// One that is in the list already is not in it twice.
		expect(await listed("Of", () => answer("Of", of("Of", "/ws/src/Rain.Days/DaySum.ssl")))).toEqual(["Rain.Days.DaySum.Of", "Snow.Melt.Of", "Of"]);
		const list = await opened();
		list.type("L");
		list.type("LateDays");
		await answer("LateDays", late);
		await answer("L", of("Level", "/ws/src/Snow/Melt.ssl"));
		list.press("Enter");
		expect(await list.taken()).toBe("Snow.Melt.LateDays");
	});

	test("the row that was gone to with a key is the one Enter takes, also when more is found meanwhile", async () => {
		const answer = held();
		const more = [of("SumOfDays", "/ws/src/Snow/Melt.ssl")];
		const names = await listed("Sum", () => answer("Sum", ...more));
		const before = await listed("Sum", () => answer("Sum"));
		// It has another place in the longer list.
		expect(names.indexOf(before[1]!)).toBeGreaterThan(1);
		for (const [downs, name] of [[1, before[1]!], [2, "Sum"]] as const) {
			const list = await opened();
			list.type("Sum");
			list.press(...Array(downs).fill("ArrowDown"));
			await answer("Sum", ...more);
			list.press("Enter");
			expect(await list.taken()).toBe(name);
		}
		// With nothing gone to it is the first, whatever comes; and typing on begins at the first again.
		const again = await opened();
		again.type("Su");
		again.press("ArrowDown");
		again.type("Sum");
		await answer("Sum", ...more);
		again.press("Enter");
		expect(await again.taken()).toBe(names[0]!);
	});

	test("the keys and the pointer choose a row, and Enter takes it, in a list with a box to type in and in one without", async () => {
		const all = ["Rain.Days.DayList", "Rain.Days.DaySum", "Rain.Days.DaySum.Of", "Snow.Melt.Of"];
		for (const open of [() => opened(), () => shownFor(own.quickPick({ title: "Code", searchable: false, items: all.map((label) => ({ label, value: label })) }))]) {
			const list = await open();
			expect([list.names, list.chosen()]).toEqual([all, 0]);
			const after = (act: () => void) => (act(), list.chosen());
			expect(["End", "ArrowDown", "ArrowUp", "Home", "ArrowUp", "PageDown", "PageUp"].map((key) => after(() => list.press(key)))).toEqual([3, 3, 2, 0, 0, 3, 0]);
			expect([after(() => list.point(2)), after(() => list.press("ArrowUp"))]).toEqual([2, 1]);
			// The list moved under a pointer that lies still: that chooses nothing.
			expect(after(() => list.point(3, false))).toBe(1);
			list.point(3);
			list.press("Enter");
			expect(await list.taken()).toBe(all[3]!);
		}
	});

	test("the name as it was typed gives way to the one that is found with other capitals, and that one is taken", async () => {
		const answer = held();
		const list = await opened();
		list.type("snow.melt.latedays");
		list.press("ArrowDown");
		await answer("latedays", of("LateDaysOf", "/ws/src/Snow/Melt.ssl"), of("LateDays", "/ws/src/Snow/Melt.ssl"));
		list.press("Enter");
		expect(await list.taken()).toBe("Snow.Melt.LateDays");
	});

	test("in any list the name that is typed out whole comes before one that only begins with it", async () => {
		const items = ["main-old", "main", "Main street"].map((label) => ({ label, value: label }));
		const list = await shownFor(own.quickPick({ title: "Switch to", items }));
		list.type("Main");
		list.press("Enter");
		expect(await list.taken()).toBe("main");
	});

	test("[REQ-09] in any list the lines that lead further stay under what fits, whatever is typed, and take the words along", async () => {
		const told: string[] = [];
		const open = (more: object = {}) => {
			const further = (typed: string) => void told.push(typed);
			const items = [
				...["main", "gauges/river"].map((label) => ({ label, value: label })),
				{ label: "Create new branch…", value: "new", detail: "From where the folder stands now", further },
				{ label: "Switch to a commit…", value: "commit", further, meant: (typed: string) => /^[0-9a-f]{7,40}$/i.test(typed) },
				{ label: "Merge…", value: "merge" },
			];
			return shownFor(own.quickPick({ title: "Switch to", items, ...more }));
		};
		/** What the rows of the list are for what is typed, from the top, and the words that the last of them is told. */
		const rows = async (typed: string, more?: object) => {
			const names: (string | null)[] = [];
			for (let row = 0; row < 6; row++) {
				told.length = 0;
				const list = await open(more);
				if (typed) list.type(typed);
				list.press(...Array(row).fill("ArrowDown"), "Enter");
				const name = await list.taken();
				if (name === names.at(-1)) break;
				names.push(name);
			}
			return [names, told.splice(0)];
		};
		expect(await rows("")).toEqual([["main", "gauges/river", "new", "commit", "merge"], []]);
		expect(await rows("river")).toEqual([["gauges/river", "new", "commit"], ["river"]]);
		// Nothing fits: they are the way on, and the one that is meant is the first of them.
		expect(await rows(" tide 2 ")).toEqual([["new", "commit"], ["tide 2"]]);
		expect(await rows("2B03c21")).toEqual([["commit", "new"], ["2B03c21"]]);
		// Looked for by its own name, a line has nothing to take along. What stands beside the name is not its name.
		expect(await rows("new")).toEqual([["new", "commit"], ["new"]]);
		told.length = 0;
		const list = await open();
		list.type("new br");
		list.press("Enter");
		expect([await list.taken(), told]).toEqual(["new", [""]]);
		expect(await rows("stands")).toEqual([["new", "commit"], ["stands"]]);
		// They stand apart from what fits, also where one of them fits as well, and not from each other.
		expect(await rows("mm")).toEqual([["commit", "new"], ["mm"]]);
		for (const [typed, apart] of [["river", [false, true, false]], ["tide 2", [false, false, false]], ["mm", [false, false, false]], ["m", [false, false, true]]] as const) {
			const shown = await open();
			shown.type(typed);
			expect([typed, [0, 1, 2].map(shown.apart)]).toEqual([typed, [...apart]]);
			await shown.taken();
		}
		// A list may open with words in its box, as if they had been typed.
		expect(await rows("", { value: "tide" })).toEqual([["new", "commit"], ["tide"]]);
	});

	test("[REQ-09] the box that such a line leads to begins with what was typed in the list", async () => {
		const { newRegistry, newTicket } = await import("../src/view/projectDocs");
		const { insertImageInteractive } = await import("../src/view/templater");
		const { docs, useProject } = await import("../src/view/project");
		const { commands } = await import("../src/view/commands");
		const { openFile } = await import("../src/view/state");
		first.answers = (method) => (method === "read" ? { text: "# Rain\n", mtime: 1, binary: false } : method === "docs" ? [{ path: "/ws/docs/tickets/WL-7.md", name: "WL-7.md", group: "tickets", exists: true, ticket: "WL-7" }] : method === "files" ? [] : undefined);
		const asked: string[] = [];
		let words = "Rain gauges";
		dialogs.ask = (prompt: string, initial?: string) => (/^(The ticket's key|WL-9: its title)/.test(prompt) ? "WL-9" : (asked.push(`${prompt}: ${initial}`), null));
		dialogs.quickPick = ({ items }: any) => {
			const on = items.findLast((item: any) => item.further);
			return on ? (on.further(words), on.value) : items[0].value;
		};
		const stop = createRoot((end) => (useProject(), end));
		try {
			flush();
			await until(() => docs().length === 1);
			await openFile("/ws/docs/rain.md");
			await newRegistry();
			await commands.find(({ id }) => id === "set-doc-status")!.run();
			await until(() => asked.length === 2);
			words = "wl-5";
			await newTicket();
			words = "https://example.org/tides.png";
			await insertImageInteractive();
			// No address yet: the box has the beginning of one, as without the list.
			words = "tides";
			await insertImageInteractive();
			expect(asked).toEqual(["What the registry lists, in a word or two: Rain gauges", "New status: Rain gauges", "WL-9: parent epic/ticket key (leave empty for none): wl-5", "WL-9: a link to the ticket (leave empty for none): undefined", "Image URL (https://…): https://example.org/tides.png", "Image URL (https://…): https://"]);
		} finally {
			stop();
		}
	});

	test("[REQ-09] a file is looked for with the words that were typed in the list before", async () => {
		first.answers = (method) => (method === "files" ? ["/ws/schema/tides.sql", "/ws/schema/wells.sql"] : method === "list" ? [] : undefined);
		const picked = own.browseWorkspaceFile({ title: "Choose a SQL/DDL file to document", root: "/ws", query: "tides" });
		await until(() => own.currentDialogOverlay() !== null);
		const [files, end] = createRoot((end) => [own.createFileBrowserState(own.currentDialogOverlay() as any), end] as const);
		await until(() => files.rows().some((row) => row.kind === "file"));
		expect([files.query(), files.rows().map((row) => row.label)]).toEqual(["tides", ["tides.sql"]]);
		files.activate(files.rows()[0]);
		expect((await picked)!.rel).toBe("schema/tides.sql");
		end();
	});

	test("[REQ-09] with no folder of that name another one can still be added to the workspace", async () => {
		const { manageWorkspaceFoldersCommand } = await import("../src/view/commands");
		let shown: any;
		dialogs.quickPick = (options: any) => ((shown = options), null);
		await manageWorkspaceFoldersCommand();
		const list = await shownFor(own.quickPick<string>({ title: shown.title, items: shown.items }));
		list.type("tides");
		list.press("Enter");
		expect(await list.taken()).toBe("__add__");
	});

	test("the list opens on the code that the step has", async () => {
		const list = await opened("Snow.Melt.Of");
		list.press("Enter");
		expect(await list.taken()).toBe("Snow.Melt.Of");
		const next = await opened("rain.days.daysum");
		next.press("ArrowDown", "Enter");
		expect(await next.taken()).toBe("Rain.Days.DaySum.Of");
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
