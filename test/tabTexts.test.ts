// Which unsaved text of a document is kept where a project is open in several tabs of a browser (src/bun/tabTexts.ts, ADR 0132).
import { expect, test } from "bun:test";
import { TabTexts } from "../src/bun/tabTexts";
import type { KeptText } from "../src/shared/protocol";

const A = "/wells/one.ssl";
/** The store as the app has it: one text for a document. */
function stage() {
	const store = new Map<string, KeptText>();
	const said: string[] = [];
	const texts = new TabTexts<string>((path, tabs) => said.push(`${path} ${tabs.join()}`));
	const ask = (tab: string, keep: KeptText[], drop: string[]) => {
		const now = texts.keep(tab, keep, drop);
		for (const doc of now.keep) store.set(doc.path, doc);
		for (const path of now.drop) store.delete(path);
	};
	return {
		texts, store, said,
		types: (tab: string, text: string, saved?: string) => ask(tab, [{ path: A, text, ...(saved === undefined ? {} : { saved: { text: saved, mtime: 1 } }) }], []),
		saves: (tab: string) => ask(tab, [], [A]),
		loads: (tab: string) => (texts.closed(tab), texts.given(tab, [...store.values()])),
		kept: () => store.get(A)?.text,
	};
}

test("a text goes to the store with the file it was made over, whatever another tab told the store since", () => {
	const { types, saves, store } = stage();
	types("first", "wind", "file");
	types("second", "snow", "file");
	saves("second");
	types("second", "snow and hail", "snow");
	types("first", "wind and rain");
	expect(store.get(A)).toEqual({ path: A, text: "wind and rain", saved: { text: "file", mtime: 1 } });
	saves("first");
	expect(store.get(A)).toEqual({ path: A, text: "snow and hail", saved: { text: "snow", mtime: 1 }, encoding: "utf-8" });
	saves("second");
	expect(store.size).toBe(0);
});

test("a tab that is loaded again goes on from its own text, and nothing older is left when it saves", () => {
	const { types, saves, loads, kept, said } = stage();
	types("first", "wind", "file");
	loads("copy");
	loads("first");
	types("first", "wind and rain");
	loads("copy");
	saves("first");
	expect(kept()).toBeUndefined();
	saves("copy");
	expect(kept()).toBeUndefined();
	expect(said).toEqual([]);
});

test("what a tab was given is still kept when another, which never had it, has typed over it and saved", () => {
	const { types, saves, loads, kept, said } = stage();
	types("first", "wind", "file");
	loads("first");
	types("second", "snow", "file");
	expect(said).toEqual([`${A} second`]);
	saves("second");
	expect(kept()).toBe("wind");
});

test("another folder has other documents under the same names, and what is typed in Settings goes along", () => {
	const { texts, said } = stage();
	for (const path of ["untitled:Untitled-1", "settings:user:json:/s.json"]) texts.keep("first", [{ path, text: "wind" }], []);
	texts.forget((path) => path.startsWith("settings:"));
	for (const path of ["untitled:Untitled-1", "settings:user:json:/s.json"]) texts.keep("second", [{ path, text: "snow" }], []);
	expect(said).toEqual(["settings:user:json:/s.json first,second"]);
});
