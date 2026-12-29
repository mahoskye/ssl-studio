// Choosing code of the project for a step of a chart: a procedure, a script or a data source, from a list and not typed
// from memory. What it gives is the name another script would call it by, with its category: two scripts may each have
// an `Of`, and a chart that says only `Of` means neither.
import { snapshot, untrack } from "solid-js";
import { CODE_FILE, scriptCallName } from "../../shared/callPath";
import { isDataSourceName } from "../../shared/lexicalTokens";
import { dirName } from "../../shared/paths";
import { backend } from "../backend";
import { quickPick, type QuickPickOption } from "../dialogs";
import { monaco } from "../editor/monaco";
import { session, type WorkspaceSymbol } from "../lsp/session";
import { isInsideWorkspace, relativeInWorkspace, state } from "../state";

const PROCEDURES = new Set([6, 12]);
const HIDDEN = /(^|\/)\.(git|ssl-studio)\//i;

const codeFolder = () => snapshot(untrack(() => state.project))?.code ?? "";

/** What a chart calls a file of code, or one of its procedures: `Rain.Days.DaySum.Of`. */
export function codeName(path: string, procedure?: string): string {
	const script = scriptCallName(relativeInWorkspace(path), codeFolder());
	return procedure ? `${script}.${procedure}` : script;
}

/** What is written on a step for a procedure: the script and its name. The category is in the name the step keeps. */
export const shortProcedureName = (name: string) => name.split(".").slice(-2).join(".");

const ofFile = (path: string): QuickPickOption | null => {
	const rel = relativeInWorkspace(path).replace(/\\/g, "/");
	if (!CODE_FILE.test(path) || HIDDEN.test(`/${rel}`)) return null;
	return { label: codeName(path), value: codeName(path), detail: dirName(rel), description: isDataSourceName(path) ? "data source" : "script", icon: "file-code" };
};

const ofSymbol = (symbol: WorkspaceSymbol): QuickPickOption | null => {
	const uri = symbol.location?.uri ?? "";
	if (!PROCEDURES.has(symbol.kind) || !/^file:/i.test(uri)) return null;
	const path = monaco.Uri.parse(uri).fsPath;
	const rel = relativeInWorkspace(path).replace(/\\/g, "/");
	if (!isInsideWorkspace(path) || HIDDEN.test(`/${rel}`)) return null;
	const name = codeName(path, symbol.name);
	return { label: name, value: name, detail: rel, icon: "symbol-method" };
};

const kept = (all: readonly (QuickPickOption | null)[]) => all.filter((each): each is QuickPickOption => each !== null);

/**
 * What is picked, by the name it is called by and the words for a step, or null. What is typed can be taken as it is: a
 * chart may name what is still to be written.
 */
export async function pickCode(title: string, current = ""): Promise<{ ref: string; text: string } | null> {
	const procedures = new Set<string>();
	/** Every name that is there, by what SSL compares: the name without regard to capitals. */
	const names = new Map<string, string>();
	const known = (item: QuickPickOption | null) => (item && names.set(item.value.toLowerCase(), item.value), item);
	const named = (symbol: WorkspaceSymbol) => {
		const item = known(ofSymbol(symbol));
		if (item) procedures.add(item.value);
		return item;
	};
	/**
	 * Whether what is typed is a name of its own, still to be written: no name that is there has it as a part, or only one that
	 * goes on with another word, as `Snow.Gauge.ReadAll` does behind `Snow.Gauge.Read`. What ends inside a word, `Snow.Gau`,
	 * or is a category, `Rain.Days` of `Rain.Days.DaySum`, is on the way to a name that is there, and that one is meant. So it
	 * is with small letters alone, and with other capitals than the names that begin so: they are typed to look for a name,
	 * and not to write one.
	 */
	const isNew = (text: string) => {
		const typed = text.toLowerCase();
		const goesOn = (name: string) => name.startsWith(text) && /^([a-z\d][A-Z]|[A-Za-z]\d|[^_]_)/.test(name.slice(text.length - 1));
		return text.includes(".") && text !== typed && [...names].every(([low, name]) => !low.includes(`.${typed}`) && (!low.startsWith(typed) || goesOn(name)));
	};
	const [files, symbols] = await Promise.all([backend.files().catch(() => [] as string[]), session.workspaceSymbols("").catch(() => [] as WorkspaceSymbol[])]);
	const here = kept([...(files ?? []).map((path) => known(ofFile(path))), ...symbols.map(named)]).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
	const picked = await quickPick({
		title,
		placeholder: "Name of a procedure, a script or a data source",
		items: here.map((item) => (current && item.value.toLowerCase() === current.toLowerCase() ? { ...item, checked: true } : item)),
		empty: here.length ? "Nothing fits. A name such as Category.Script.Procedure is taken as it is." : "The project has no code yet. Type the name of what is to be written.",
		// The server's list for nothing typed ends at a number of procedures; for a name it has all of that name.
		find: async (text) => kept((await session.workspaceSymbols(text.split(".").at(-1)!.trim()).catch(() => [])).map(named)),
		typed: (text) => (/^\w+(\.\w+)*$/.test(text) && !names.has(text.toLowerCase()) ? { label: text, value: text, detail: "Take the name as it is typed", icon: "edit", first: isNew(text) } : null),
	});
	const ref = picked?.trim();
	return ref ? { ref, text: procedures.has(ref) ? shortProcedureName(ref) : ref } : null;
}
