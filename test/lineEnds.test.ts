// End, Home and a click beside a line in a drawn document, where marks stand that are not drawn. The text is given with
// what is not drawn in ‹ ›; a letter is ten wide, and the editor's own moves go by what is seen, as the browser has them.
import { describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { standardKeymap } from "@codemirror/commands";
import { Decoration, EditorView } from "@codemirror/view";
import { clickBesideGoesToTheEnd, lineBoundary, overHiddenMarks } from "../src/view/editor/cmLineEnds";

/** One line under another one, as it is laid out. `¦` is the cursor. */
function laidOut(drawn: string, extensions: any[] = []) {
	const doc = drawn.replace(/[‹›¦]/g, "");
	const cursor = drawn.replace(/[‹›]/g, "").indexOf("¦");
	/** How many letters are seen before each place of its line. */
	const seen: number[] = [];
	const marks: any[] = [];
	let hidden = false;
	let count = 0;
	// The end of code has a margin, and a picture is drawn in the place of its text, as wide as a letter.
	const others = [...doc.matchAll(/`|!\[\[.*?\]\]/g)].map(({ 0: { length }, index }) => (length > 1 ? Decoration.replace({ widget: {} as any }) : Decoration.mark({ class: "code" })).range(index, index + length));
	const inPicture = (at: number) => others.some(({ from, to }) => at >= from && at < to - 1);
	for (const letter of drawn.replace("¦", "")) {
		if (letter === "‹" || letter === "›") {
			hidden = letter === "‹";
			if (hidden) marks.push(Decoration.replace({}).range(seen.length, seen.length + 1));
			else marks.push(Decoration.replace({}).range(marks.pop()!.from, seen.length));
			continue;
		}
		seen.push(count);
		count = letter === "\n" ? 0 : count + (hidden || inPicture(seen.length - 1) ? 0 : 1);
	}
	seen.push(count);
	const drawnSo = [EditorView.decorations.of(Decoration.set(marks, true)), EditorView.decorations.of(() => Decoration.set(others, true))];
	const state = EditorState.create({ doc, selection: { anchor: Math.max(0, cursor) }, extensions: [...extensions, drawnSo] });
	const view: any = {
		state,
		textDirectionAt: () => 0,
		lineBlockAt: (at: number) => state.doc.lineAt(at),
		coordsAtPos: (at: number) => ({ left: seen[at]! * 10, right: seen[at]! * 10, top: state.doc.lineAt(at).number * 20, bottom: state.doc.lineAt(at).number * 20 + 18 }),
		moveToLineBoundary(start: { head: number }, forward: boolean) {
			const { from, to } = state.doc.lineAt(start.head);
			const places = Array.from({ length: to - from + 1 }, (_, i) => from + i);
			return EditorSelection.cursor(forward ? places.find((at) => seen[at] === seen[to])! : places.findLast((at) => seen[at] === seen[from])!);
		},
		dispatch: (spec: any) => (view.state = view.state.update(spec).state),
	};
	return { view, doc };
}

/** Where a key leaves the cursor, or the two ends of what is chosen. */
function press(key: string, drawn: string, shift = false): string {
	const { view, doc } = laidOut(drawn);
	const binding = overHiddenMarks(standardKeymap.find((each) => each.key === key)!);
	(shift ? binding.shift : binding.run)!(view);
	const { from, to } = view.state.selection.main;
	return from === to ? `${doc.slice(0, from)}¦${doc.slice(from)}` : `${doc.slice(0, from)}¦${doc.slice(from, to)}¦${doc.slice(to)}`;
}

describe("the ends of a line whose marks are not drawn", () => {
	test("[REQ-01] End goes behind the marks that end the line, so that what is typed there does not go into a link or bold words", () => {
		expect(press("End", "see ¦‹[›the plan‹](plan.md)›")).toBe("see [the plan](plan.md)¦");
		expect(press("End", "is ¦‹**›late‹**›\nnext")).toBe("is **late**¦\nnext");
		expect(press("End", "plain ¦words")).toBe("plain words¦");
		// Something is drawn behind the link, and the end is behind that.
		expect(press("End", "¦‹[›plan‹](plan.md)›.")).toBe("[plan](plan.md).¦");
		expect(press("End", "a ¦‹**›b‹**›", true)).toBe("a ¦**b**¦");
		// Wherever the marks would stand: code has a margin at its end.
		expect(press("End", "a¦t ‹`›end‹`›")).toBe("at `end`¦");
		expect(press("End", "¦see ![[a.png]]‹**›")).toBe("see ![[a.png]]**¦");
	});

	test("[REQ-01] Home goes before the marks a line's words begin with, and behind what makes it a heading, a task or a quote", () => {
		expect(press("Home", "‹[›the plan‹](plan.md)› is¦ done")).toBe("¦[the plan](plan.md) is done");
		expect(press("Home", "‹- [ ] ››‹**›late‹**› or¦ not")).toBe("- [ ] ¦**late** or not");
		expect(press("Home", "‹## ›Heights¦")).toBe("## ¦Heights");
		expect(press("Home", "plain¦ words")).toBe("¦plain words");
		// Set in: first to the words, and the second press to the edge.
		expect(press("Home", "  set in¦")).toBe("  ¦set in");
		expect(press("Home", "  ¦set in")).toBe("¦  set in");
	});

	test("[REQ-01] a line that is wrapped ends where its row does", () => {
		const { view, doc } = laidOut("one ¦two ‹**›three‹**›");
		const lower = doc.indexOf("**three");
		const flat = view.coordsAtPos;
		view.coordsAtPos = (at: number, side = 1) => ({ ...flat(at), ...(at > lower || (at === lower && side > 0) ? { left: 0, right: 0, top: 40, bottom: 58 } : {}) });
		view.moveToLineBoundary = () => EditorSelection.cursor(lower, -1);
		expect(lineBoundary(view, view.state.selection.main, true).head).toBe(lower);
	});

	test("[REQ-01] a click to the right of a line's words puts the cursor behind the marks that end it, and one into the words does not", () => {
		const styleOf = (clickBesideGoesToTheEnd() as any).value as (view: any, press: any) => any;
		/** Presses so far to the right in the first line, drags to each of `to`, and gives what is marked at the end. */
		const click = (drawn: string, x: number, { to = [] as number[], shown = "", ...more } = {} as Record<string, any>) => {
			const { view, doc } = laidOut(drawn);
			const last = view.state.doc.line(1).to;
			// The editor's own: the first place that is seen nearest to there.
			const placeAt = (x: number) => Array.from({ length: last + 1 }, (_, i) => i).find((i) => view.coordsAtPos(i).left >= Math.min(x - 5, view.coordsAtPos(last).left))!;
			view.posAndSideAtCoords = ({ x }: { x: number }) => ({ pos: placeAt(x), assoc: 1 });
			const press: Record<string, any> = { button: 0, detail: 1, clientX: x, clientY: 25, ...more };
			const style = styleOf(view, press);
			if (!style) return null;
			const { from, to: end } = [x, ...to].map((clientX, i) => {
				// With the cursor in the line its marks are drawn, and the pointer is over another place of it.
				if (i === 1 && shown) Object.assign(view, { ...laidOut(shown).view, posAndSideAtCoords: view.posAndSideAtCoords });
				return style.get({ ...press, clientX }, Boolean(press.shiftKey), false);
			}).at(-1).main;
			return from === end ? `${doc.slice(0, from)}¦${doc.slice(from)}` : `${doc.slice(0, from)}¦${doc.slice(from, end)}¦${doc.slice(end)}`;
		};
		expect(click("see ‹[›plan‹](p.md)›\nend", 300)).toBe("see [plan](p.md)¦\nend");
		expect(click("see ‹[›plan‹](p.md)›\nend", 60)).toBe("see [pl¦an](p.md)\nend");
		expect(click("see plain\nend", 300)).toBe("see plain¦\nend");
		expect(click("at ‹`›end‹`›", 300)).toBe("at `end`¦");
		// On the last letter one sees, which is how one goes on writing the link's own words.
		expect(click("see ‹[›plan‹](p.md)›\nend", 78)).toBe("see [plan¦](p.md)\nend");
		// A picture is something that one sees: a click on its left half is before it.
		expect([click("see ![[a.png]]", 44), click("see ![[a.png]]", 300)]).toEqual(["see ¦![[a.png]]", "see ![[a.png]]¦"]);
		// What is marked from there, or up to there, has the rest of the link in it: it is cut whole.
		expect(click("¦see ‹[›plan‹](p.md)›", 300, { shiftKey: true })).toBe("¦see [plan](p.md)¦");
		expect(click("see ‹[›plan‹](p.md)›", 300, { to: [60, 20] })).toBe("se¦e [plan](p.md)¦");
		expect(click("see ‹[›plan‹](p.md)›", 20, { to: [60, 300] })).toBe("se¦e [plan](p.md)¦");
		// The hand is not quite still, and may go on along the line: the marks that are drawn now are no part of what it marks.
		for (const [x, to] of [[85, [86]], [85, [84, 87]], [83, [80]], [150, [149]], [150, [156, 120]]] as const) expect([x, to, click("see ‹[›plan‹](p.md)›", x, { to: [...to], shown: "see [plan](p.md)" })]).toEqual([x, to, "see [plan](p.md)¦"]);
		expect(click("see ‹[›plan‹](p.md)›", 150, { to: [140, 40], shown: "see [plan](p.md)" })).toBe("see ¦[plan](p.md)¦");
		// In the words a drag over one narrow letter marks it, but for the marks that are drawn there now and move them on.
		expect(click("see plain", 54, { to: [56] })).toBe("see p¦l¦ain");
		expect(click("see ‹[›plan‹](p.md)›", 60, { to: [61], shown: "see [plan](p.md)" })).toBe("see [pl¦an](p.md)");
		// With Alt it is another cursor, and with the second press of a double click a word: both stay the editor's.
		expect([click("see ‹[›plan‹](p.md)›", 300, { altKey: true }), click("see ‹[›plan‹](p.md)›", 300, { detail: 2 }), click("see ‹[›plan‹](p.md)›", 300, { button: 2 })]).toEqual([null, null, null]);
	});
});
