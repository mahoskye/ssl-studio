// Cards of the Blocks view and the regions of a script: a step with Alt and an arrow into a region and out of it, several
// cards brought to a region at once, and what goes with a card. The trees are the language server's own.
import { afterAll, describe, expect, test } from "bun:test";
import { cardsToRegion, changedLines, lineAfter, nodePlaces, regionsOf, resolveBlockKeyAction, resolveRelocateTarget, stepCards, treeFromSyntax, type CardHeads, type Node } from "../src/view/blocks/model";
import { formatter, pinnedServer } from "./pinnedFormatter";

const server = formatter(pinnedServer()!);
afterAll(() => server.stop());

let count = 0;
/** A text as the view has it: its lines, its tree, and its cards by name. `heads` is what was seen of it before. */
async function read(text: string, heads?: CardHeads) {
	const uri = `file:///ws/Gauges${++count}.ssl`;
	await server.open(uri, text);
	const lines = text.split("\n");
	const root = treeFromSyntax(lines, (await server.ask("ssl/syntaxTree", { textDocument: { uri } })).nodes, () => undefined, heads);
	const places = nodePlaces(root);
	const all = [...places.keys()];
	const card = (name: string) => all.find((n) => n.name === name) ?? all.find((n) => lines.slice(n.start - 1, n.end).join("\n").trim() === name)!;
	return { lines, root, places, all, card };
}
/** What stands where: the procedures and the statements outside of them by name, and a region as a pair of brackets. */
const outline = (text: string) =>
	[...text.matchAll(/^\s*(?::PROCEDURE (\w+)|\/\* region (\w+)|\/\* (endregion)|(\w+ := \d+))/gm)].map(([, procedure, region, end, statement]) => procedure ?? (region ? `[${region}` : end ? "]" : statement)).join(" ");
const procedure = (name: string, ...body: string[]) => [`:PROCEDURE ${name};`, ...(body.length ? body : ["\t:RETURN 1;"]), ":ENDPROC;"].join("\n");
/** The text after a step, or null when there is none. */
async function step(text: string, names: string | string[], direction: -1 | 1, folded: string[] = [], heads?: CardHeads) {
	const { lines, places, card } = await read(text, heads);
	const cards = [names].flat().map(card);
	const moved = stepCards(lines, places, cards, direction, (region) => folded.includes(region.name!));
	if (!moved || moved === "apart") return moved;
	const after = [...lines.slice(0, moved.start - 1), ...moved.lines, ...lines.slice(moved.end)];
	// Wherever a card says it has gone, its own lines stand there, each as it was.
	for (const own of cards) {
		const there = moved.mapSpan({ start: own.start, end: own.end });
		expect(after.slice(there.start - 1, there.end)).toEqual(lines.slice(own.start - 1, own.end));
	}
	return after.join("\n");
}
const walk = async (text: string, names: string | string[], direction: -1 | 1, heads?: CardHeads) => {
	const seen: string[] = [];
	let now = text;
	for (let next = await step(now, names, direction, [], heads); next && next !== "apart"; next = await step(now, names, direction, [], heads)) seen.push(outline((now = next)));
	return { seen, text: now };
};
const RIVER = [procedure("Rain"), "", "/* region Snow;", "", procedure("Depth"), "", "/* endregion;", "", procedure("Tide"), ""].join("\n");

describe("[REQ-06][REQ-08] a step with Alt and an arrow", () => {
	test("takes a procedure into the region under it, through it and out of it, and back the same way", async () => {
		const down = await walk(RIVER, "Rain", 1);
		expect(down.seen).toEqual(["[Snow Rain Depth ] Tide", "[Snow Depth Rain ] Tide", "[Snow Depth ] Rain Tide", "[Snow Depth ] Tide Rain"]);
		const up = await walk(down.text, "Rain", -1);
		expect(up.seen).toEqual(["[Snow Depth ] Rain Tide", "[Snow Depth Rain ] Tide", "[Snow Rain Depth ] Tide", "Rain [Snow Depth ] Tide"]);
		expect(up.text.trim()).toBe(RIVER.trim());
	});
	test("goes into a region with nothing in it, and into the outer one before the inner one", async () => {
		const nested = [procedure("Rain"), "", "/* region Water;", "", "/* region Ice;", "", "/* endregion;", "", "/* endregion;", ""].join("\n");
		expect((await walk(nested, "Rain", 1)).seen).toEqual(["[Water Rain [Ice ] ]", "[Water [Ice Rain ] ]", "[Water [Ice ] Rain ]", "[Water [Ice ] ] Rain"]);
	});
	test("passes a folded region as the one card that it is, and takes no region into another", async () => {
		expect(outline((await step(RIVER, "Rain", 1, ["Snow"]))!)).toBe("[Snow Depth ] Rain Tide");
		const two = ["/* region Rain;", "", procedure("Fall"), "", "/* endregion;", "", "/* region Snow;", "", procedure("Depth"), "", "/* endregion;"].join("\n");
		expect(outline((await step(two, "Rain", 1))!)).toBe("[Snow Depth ] [Rain Fall ]");
	});
	test("moves a statement over the line that opens a region, and leaves the empty lines where they are", async () => {
		const text = ["nLevel := 1;", "", "/* region Snow;", "nDepth := 2;", "", "/* endregion;"].join("\n");
		const inside = ["/* region Snow;", "", "nLevel := 1;", "nDepth := 2;", "", "/* endregion;"].join("\n");
		expect(await step(text, "nLevel := 1;", 1)).toBe(inside);
		expect(await step(inside, "nLevel := 1;", -1)).toBe(text);
		expect((await walk(text, "nLevel := 1;", 1)).seen.at(-1)).toBe("[Snow nDepth := 2 ] nLevel := 1");
	});
	test("takes procedures that follow each other together, and no others", async () => {
		const text = [procedure("Rain"), "", procedure("Hail"), "", "/* region Snow;", "", procedure("Depth"), "", "/* endregion;", ""].join("\n");
		expect((await walk(text, ["Rain", "Hail"], 1)).seen).toEqual(["[Snow Rain Hail Depth ]", "[Snow Depth Rain Hail ]", "[Snow Depth ] Rain Hail"]);
		expect(await step(text, ["Rain", "Depth"], 1)).toBe("apart");
		expect(await step([procedure("Rain"), "", procedure("Hail"), "", procedure("Sleet")].join("\n"), ["Rain", "Sleet"], 1)).toBe("apart");
	});
	test("leaves what a file has to begin with above every procedure and every region: its header, and the head of its class", async () => {
		const header = "/* The gauges of the river;\n/* Read twice a day;";
		const region = ["/* region Snow;", "", procedure("Depth"), "", "/* endregion;"].join("\n");
		const parts = [header, ":CLASS Gauge;\n:INHERIT Object;\n:DECLARE nLevel;", procedure("Rain"), region];
		const text = parts.join("\n\n");
		expect(await step(text, "Rain", -1)).toBeNull();
		const class_ = (await read(text)).all.find((n) => n.classHead)!;
		const { lines, places, root, card } = await read(text);
		const own = [...places.keys()].find((n) => n.start === class_.start)!;
		expect([stepCards(lines, places, [own], 1, () => false), stepCards(lines, places, [own], -1, () => false)]).toEqual([null, null]);
		// Neither do the keys and the mouse part ways over it.
		const rain = card("Rain");
		expect([1, 2, 3, 4].map((line) => resolveRelocateTarget(root, card("Depth"), "procedure", line, lines))).toEqual([null, null, null, null]);
		expect(resolveRelocateTarget(root, card("Depth"), "procedure", rain.start, lines)).toBe(rain.start);
		const plain = [header, procedure("Rain"), region].join("\n\n");
		expect([await step(plain, "Rain", -1), await step([header, region].join("\n\n"), "Snow", -1), await step(plain, "/* Read twice a day;", 1)]).toEqual([null, null, null]);
		const script = await read(plain);
		expect([1, 2, 4].map((line) => resolveRelocateTarget(script.root, script.card("Depth"), "procedure", line, script.lines))).toEqual([null, null, 4]);
		// One that stands above the class can come down, and a class goes into no region.
		expect(outline((await step([procedure("Rain"), ":CLASS Gauge;", procedure("Hail")].join("\n\n"), "Rain", 1))!.replace(/^:CLASS (\w+)/m, "Class := 1"))).toBe("Class := 1 Rain Hail");
		expect((await step([region, ":CLASS Gauge;"].join("\n\n"), ":CLASS Gauge;", -1))!).toBe([":CLASS Gauge;", region].join("\n\n"));
	});
	test("loses no line and changes none, whatever a region shares its lines with", async () => {
		const odd = [
			"nLevel := 1; /* region Snow;\n:PROCEDURE Depth;\n:RETURN 1;\n:ENDPROC;\n/* endregion; /* of snow;\n",
			"/* region Snow; /* endregion;\n:PROCEDURE Depth;\n:RETURN 1;\n:ENDPROC;\n",
			"/* region Snow;\n:PROCEDURE Depth;\n:RETURN 1;\n:ENDPROC; /* endregion;\n:PROCEDURE Tide;\n:RETURN 1;\n:ENDPROC;\n",
			"/* region Snow;\n:PROCEDURE Depth;\n:RETURN 1;\n:ENDPROC;\n/* endregion\n Snow;\n:PROCEDURE Tide;\n:RETURN 1;\n:ENDPROC;\n",
			":PROCEDURE Rain;\n/* region Sum;\nnRain := 1;\n/* endregion;\n:IF nRain > 1;\nnRain := 2;\n:ENDIF;\n:ENDPROC;\n",
		];
		const words = (all: string[]) => all.filter((l) => l.trim()).sort();
		for (const text of odd) {
			const { lines, places, all } = await read(text);
			for (const node of all.filter((n) => n.kind !== "blank" && !n.closer))
				for (const direction of [-1, 1] as const) {
					const moved = stepCards(lines, places, [node], direction, () => false);
					if (moved && moved !== "apart") expect(words([...lines.slice(0, moved.start - 1), ...moved.lines, ...lines.slice(moved.end)])).toEqual(words(lines));
				}
		}
	});
});

describe("[REQ-06] what goes with a procedure", () => {
	const HAIL = ["/* Who reads it: the watch;", "/* Hail in millimetres;", procedure("Hail")].join("\n");
	test("is every comment that stands on it without an empty line between", async () => {
		const text = [procedure("Rain"), "", HAIL, "", "/* region Snow;", "", "/* endregion;", ""].join("\n");
		expect(await step(text, "Hail", 1)).toBe([procedure("Rain"), "", "/* region Snow;", "", HAIL, "", "/* endregion;", ""].join("\n"));
	});
	test("is not the header of the file, though it stands on it", async () => {
		const { places, card } = await read(["/* The gauges of the river;", "/* Hail in millimetres;", procedure("Hail")].join("\n"));
		expect(places.get(card("Hail"))!.group.map((n) => n.start)).toEqual([2, 3]);
	});
	test("goes with it to the first line of the file and away from there again", async () => {
		const RAIN = procedure("Rain"), FOG = ["/* Fog of the day;", "", procedure("Fog")].join("\n");
		for (const [name, card] of [["Hail", HAIL], ["Fog", FOG]] as const) {
			const text = [RAIN, card, procedure("Tide"), ""].join("\n\n");
			const heads: CardHeads = new Map();
			const up = (await step(text, name, -1, [], heads))! as string;
			expect(up).toBe([card, RAIN, procedure("Tide"), ""].join("\n\n"));
			// Its doc block is its own there, and a header that was there before the script was seen is none of it.
			const { places, card: at } = await read(up, heads);
			expect(places.get(at(name))!.group.findLast((n) => n.doc)!.start).toBe(name === "Hail" ? 2 : 1);
			expect(await step(up, name, 1, [], heads)).toBe(text);
			// Past the one that stands first and comes back, too.
			const down = (await step(text, "Rain", 1, [], heads))! as string;
			expect(await step(down, "Rain", -1, [], heads)).toBe(text);
			const region = [up, "/* region Snow;", "", "/* endregion;", ""].join("\n");
			const { lines, root, places: now, card: of } = await read(region, heads);
			expect(cardsToRegion(lines, now, [of(name)], regionsOf(root)[0]!.region)!.lines.join("\n")).toContain(`/* region Snow;\n\n${card}\n\n/* endregion;`);
		}
	});
	test("is not a header without an empty line under it, when another procedure comes to stand there", async () => {
		const text = ["/* The gauges of the river;", HAIL, "", procedure("Rain"), ""].join("\n");
		const heads: CardHeads = new Map();
		const up = (await step(text, "Rain", -1, [], heads))! as string;
		expect(up).toBe(["/* The gauges of the river;", "/* Who reads it: the watch;", "", procedure("Rain"), "", "/* Hail in millimetres;", procedure("Hail"), ""].join("\n"));
		const { places, card } = await read(up, heads);
		expect(places.get(card("Rain"))!.group.length).toBe(1);
	});
});

describe("[REQ-06][REQ-08] the line of a card once it is formatted", () => {
	const lines = ["/* Rain  of the day;", ":PROCEDURE   Rain;", ':RETURN Sum(1,  2);', "", ":PROCEDURE Hail;"];
	const edit = (startLineNumber: number, startColumn: number, endLineNumber: number, endColumn: number, text: string) => ({ range: { startLineNumber, startColumn, endLineNumber, endColumn }, text });
	const after = (...edits: ReturnType<typeof edit>[]) => lines.map((_, i) => lineAfter(i + 1, lines, edits));
	test("is further down by the lines that were put in above it, and in one edit with it it is known by its first word", () => {
		expect(after()).toEqual([1, 2, 3, 4, 5]);
		expect(after(edit(3, 1, 3, 19, "\t:RETURN Sum(1,\r\n\t\t2);"))).toEqual([1, 2, 3, 5, 6]);
		expect(after(edit(1, 1, 3, 19, "/* Rain  of the day;\n:PROCEDURE Rain;\n\n\t:RETURN Sum(1,\n\t\t2);"))).toEqual([1, 2, 4, 6, 7]);
		expect(after(edit(1, 8, 2, 1, "\n   of the\n   day;\n"))).toEqual([1, 4, 5, 6, 7]);
		// Lines that go, and lines that come before the very first character of one.
		expect(after(edit(3, 19, 4, 1, ""), edit(5, 1, 5, 1, "\n\n"))).toEqual([1, 2, 3, 3, 6]);
	});
});

describe("[REQ-06] cards brought to a region", () => {
	const text = [procedure("Rain", "\tnFall  :=1;  "), "", "/* Hail in millimetres;", procedure("Hail"), "", "/* region Snow;", "", procedure("Depth"), "", "/* region Ice;", "", procedure("Floe"), "", "/* endregion;", "", "/* endregion;", "", "/* region Tide;", "", "/* endregion;", ""].join("\n");
	const bring = async (names: string[], to: string | null) => {
		const { lines, root, places, card } = await read(text);
		const cards = names.map(card);
		const moved = cardsToRegion(lines, places, cards, to === null ? null : regionsOf(root).find(({ region }) => region.name === to)!.region);
		if (!moved) return null;
		for (const own of cards) {
			const there = moved.at({ start: own.start, end: own.end });
			expect(moved.lines.slice(there.start - 1, there.end)).toEqual(lines.slice(own.start - 1, own.end));
		}
		const change = changedLines(lines, moved.lines)!;
		expect([...lines.slice(0, change.start - 1), ...change.lines, ...lines.slice(change.end)]).toEqual(moved.lines);
		return moved.lines.join("\n");
	};
	test("stand there at its end, in the order of the text, with what goes with them", async () => {
		const there = (await bring(["Floe", "Hail", "Rain"], "Tide"))!;
		expect(outline(there)).toBe("[Snow Depth [Ice ] ] [Tide Rain Hail Floe ]");
		expect(there).toContain(["/* region Tide;", "", procedure("Rain", "\tnFall  :=1;  "), "", "/* Hail in millimetres;", procedure("Hail"), "", procedure("Floe"), "", "/* endregion;"].join("\n"));
	});
	test("stay as they are when they are there already, and the others come behind them", async () => {
		expect(outline((await bring(["Depth", "Rain"], "Snow"))!)).toBe("Hail [Snow Depth [Ice Floe ] Rain ] [Tide ]");
		expect(await bring(["Depth"], "Snow")).toBeNull();
	});
	test("stand in their order in a region above them too, each behind the one before", async () => {
		const below = ["/* region Tide;", "", procedure("Ebb"), "", "/* endregion;", "", procedure("Rain"), "", "/* Hail in millimetres;", procedure("Hail"), "", procedure("Dew"), ""].join("\n");
		const { lines, root, places, card } = await read(below);
		const there = cardsToRegion(lines, places, ["Hail", "Dew"].map(card), regionsOf(root)[0]!.region)!;
		expect(there.lines.join("\n")).toBe(["/* region Tide;", "", procedure("Ebb"), "", "/* Hail in millimetres;", procedure("Hail"), "", procedure("Dew"), "", "/* endregion;", "", procedure("Rain"), ""].join("\n"));
	});
	test("stand behind the outermost region they were in when they are to be in none", async () => {
		expect(outline((await bring(["Depth", "Floe"], null))!)).toBe("Rain Hail [Snow [Ice ] ] Depth Floe [Tide ]");
		expect(await bring(["Rain", "Hail"], null)).toBeNull();
	});
	test("the regions to choose from are those that cards stand in, with what each is in", async () => {
		const { root } = await read([text, ":PROCEDURE Sum;", "/* region Within;", "nSum := 1;", "/* endregion;", ":ENDPROC;"].join("\n"));
		expect(regionsOf(root).map(({ region, within }) => [region.name, within.map((n) => n.name)])).toEqual([["Snow", []], ["Ice", ["Snow"]], ["Tide", []]]);
		// One whose end shares its line with code has no place before it: it is not offered.
		const shared = await read(["/* region Snow;", ":PROCEDURE Depth;", ":RETURN 1;", ":ENDPROC; /* endregion;", "", procedure("Rain")].join("\n"));
		expect(regionsOf(shared.root)).toEqual([]);
	});
	test("a change of a text is one run of lines, and never an empty one", () => {
		for (const [before, after, change] of [
			["a b c", "a b c", null],
			["a b c", "a x c", { start: 2, end: 2, lines: ["x"] }],
			["a b c", "a c", { start: 1, end: 2, lines: ["a"] }],
			["a c", "a b c", { start: 1, end: 1, lines: ["a", "b"] }],
			["b c", "a b c", { start: 1, end: 1, lines: ["a", "b"] }],
			["a a", "a a a", { start: 2, end: 2, lines: ["a", "a"] }],
		] as const)
			expect([before, changedLines(before.split(" "), after.split(" "))]).toEqual([before, change as any]);
	});
});

describe("[REQ-04][REQ-08] a card's three sizes", () => {
	const act = (node: Partial<Node>, key: string, more: { code?: boolean; folded?: boolean; main?: boolean }) =>
		resolveBlockKeyAction({ kind: "procedure", key: "k", start: 3, end: 9, children: [], ...node } as Node, key, {
			isProcOpen: Boolean(more.code),
			isClassOpen: Boolean(more.code),
			entry: more.main ? { key: "entry:0", kind: "main", anchorKey: "k", open: false, defaultOpen: false, span: { start: 3, end: 9 } } : undefined,
			isCollapsed: Boolean(more.folded),
			editable: false,
			hasHeaderCond: false,
		}).type;
	test("Right goes from its one line to what there is to say of it and to its code, and Left back", () => {
		for (const [node, code, main] of [[{}, "toggle-proc", false], [{ kind: "block", classHead: true }, "toggle-class", false], [{ kind: "text" }, "toggle-entry", true]] as [Partial<Node>, string, boolean][]) {
			expect([act(node, "ArrowRight", { folded: true, main }), act(node, "ArrowRight", { main })]).toEqual(["toggle-fold", code] as any);
			expect([act(node, "ArrowLeft", { main }), act(node, "ArrowLeft", { folded: true, main })]).toEqual(["toggle-fold", "none"]);
			if (!main) expect([act(node, "ArrowLeft", { code: true }), act(node, "ArrowRight", { code: true })]).toEqual([code, "none"] as any);
		}
	});
});
