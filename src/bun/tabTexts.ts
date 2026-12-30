// Unsaved text where a project is open in several tabs of a browser (ADR 0132). The app keeps one text for a document,
// and here is which: the one typed in last, and once that is saved or given up, the one another tab still has. A tab
// that only shows what was typed in another has no say: text that was saved is not to come back as unsaved.
import type { KeptText } from "../shared/protocol";

/** A text as it was typed. `tab` is the one it was typed in, and none once that is closed: the text is still unsaved then. */
type Typed<Tab> = { doc: KeptText; tab?: Tab };
type Document<Tab> = {
	/** What is unsaved of it. The last is the one that is kept. */
	typed: Typed<Tab>[];
	/** What a tab was given as it was loaded, for as long as nothing is typed there. */
	shown: Map<Tab, Typed<Tab>>;
	said: boolean;
};

export class TabTexts<Tab> {
	private documents = new Map<string, Document<Tab>>();

	constructor(
		/** Told once when a document has unsaved text in a second tab, with the tabs that are open. */
		private say: (path: string, tabs: Tab[]) => void,
		private keyOf: (path: string) => string = (path) => path,
	) {}

	/** What the tab asks to have kept and forgotten, as it is to go to the store. */
	keep(tab: Tab, keep: readonly KeptText[], drop: readonly string[]): { keep: KeptText[]; drop: string[] } {
		const keeps = keep.map((doc) => this.typed(tab, doc));
		const drops: string[] = [];
		for (const path of drop) {
			const other = this.settled(tab, path);
			if (!other) drops.push(path);
			// Its own encoding goes along, for the store has the other's by now.
			else keeps.push(other.saved ? { ...other, encoding: other.encoding ?? "utf-8" } : other);
		}
		return { keep: keeps, drop: drops };
	}

	/** The tab was given these texts from the store, and shows them. */
	given(tab: Tab, docs: readonly KeptText[]) {
		for (const doc of docs) {
			const key = this.keyOf(doc.path);
			const of: Document<Tab> = this.documents.get(key) ?? { typed: [], shown: new Map(), said: false };
			this.documents.set(key, of);
			// A tab that asks anew has let go of what it had.
			for (const each of of.typed) if (each.tab === tab) each.tab = undefined;
			if (!of.typed.length) of.typed.push({ doc });
			of.shown.set(tab, of.typed.at(-1)!);
		}
	}

	/** The tab is closed. What was typed in it is unsaved all the same. */
	closed(tab: Tab) {
		for (const of of this.documents.values()) {
			of.shown.delete(tab);
			for (const each of of.typed) if (each.tab === tab) each.tab = undefined;
		}
	}

	/** The documents that these are not are no longer open in any tab. */
	forget(but: (path: string) => boolean) {
		for (const [key, of] of this.documents) if (!of.typed.some(({ doc }) => but(doc.path))) this.documents.delete(key);
	}

	/** Takes out what the tab had: its own text, and the one it goes on from where nobody else has that. */
	private taken(tab: Tab, of: Document<Tab>): KeptText | undefined {
		const own = of.typed.find((each) => each.tab === tab);
		const shown = of.shown.get(tab);
		of.shown.delete(tab);
		of.typed = of.typed.filter((each) => each !== own && (each !== shown || each.tab !== undefined));
		return (own ?? shown)?.doc;
	}

	private typed(tab: Tab, doc: KeptText): KeptText {
		const key = this.keyOf(doc.path);
		const of: Document<Tab> = this.documents.get(key) ?? { typed: [], shown: new Map(), said: false };
		this.documents.set(key, of);
		// A tab says once which file its text was made over. The store goes by the last one it was told, which can be another tab's.
		const whole = { ...this.taken(tab, of), ...doc };
		of.typed.push({ doc: whole, tab });
		if (of.typed.length < 2) of.said = false;
		else if (!of.said) {
			of.said = true;
			this.say(doc.path, of.typed.flatMap((each) => (each.tab === undefined ? [] : [each.tab])));
		}
		return whole;
	}

	/** The tab has nothing unsaved of it any more. Gives the text that is to be kept in its place, if another is unsaved. */
	private settled(tab: Tab, path: string): KeptText | undefined {
		const key = this.keyOf(path);
		const of = this.documents.get(key);
		if (!of) return undefined;
		this.taken(tab, of);
		if (of.typed.length < 2) of.said = false;
		if (!of.typed.length) this.documents.delete(key);
		return of.typed.at(-1)?.doc;
	}
}
