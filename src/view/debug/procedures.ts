// Which procedure of a script a run is of. Run and Debug shows the choice and the command to run the current file makes
// it when that panel is not open: both by what is here, so that they never run two different things.
import { flush, snapshot } from "solid-js";
import { baseName } from "../../shared/paths";
import { backend } from "../backend";
import { monaco } from "../editor/monaco";
import { session } from "../lsp/session";
import type { SyntaxNodeIn } from "../blocks/model";
import { canonical, documents, notify, state } from "../state";
import { debug, setDebug } from "./store";

type Sym = monaco.languages.DocumentSymbol;
export type Procedure = { name: string; params: string[]; line: number };

/** How long a run waits for the procedures of its script. */
export const PROCEDURES_MS = 10_000;

export const serverComes = () => state.lsp.state === "running" || state.lsp.state === "starting";

/** That a run waited in vain. One whose procedure was known before goes on with that. */
export const tellUnlisted = (path: string) =>
	(snapshot(debug).selectedProcedurePath === canonical(path) && snapshot(debug).selectedProcedure) ||
	notify(`The language server has not listed the procedures of ${baseName(path)} yet, so the whole script is run.`);

/** The procedures among a script's symbols, as `starlims-lsp` gives them. */
export function proceduresIn(symbols: readonly Sym[]): Procedure[] {
	const out: Procedure[] = [];
	for (const s of symbols) {
		if (s.kind === monaco.languages.SymbolKind.Function || s.kind === monaco.languages.SymbolKind.Method) {
			const params = (s.children ?? []).filter((c) => c.detail === "parameter").map((c) => c.name);
			out.push({ name: s.name, params, line: s.selectionRange.startLineNumber });
		}
		if (s.children?.length) out.push(...proceduresIn(s.children));
	}
	return out;
}

/** The `:PARAMETERS` of the script itself (server scripts and SSL-mode `.ds` files). */
export const topLevelParamsIn = (symbols: readonly Sym[]) => symbols.filter((s) => s.detail === "parameter").map((s) => s.name);

/** Statements that only say what there is, and do nothing when a script is run. */
const DECLARES = new Set(["DECLARE", "PUBLIC", "INCLUDE", "DEFAULT", "CLASS", "INHERIT"]);
const DOES_NOTHING = new Set(["procedure", "banner", "docblock", "comment", "blanklines", "textregion"]);

/** Whether a script has a statement outside its procedures, by the server's syntax tree. What the server cannot read counts as one. */
export const codeOutside = (nodes: readonly SyntaxNodeIn[]): boolean =>
	nodes.some((node) => {
		const kind = node.kind.toLowerCase();
		if (kind === "region") return codeOutside(node.children ?? []);
		if (DOES_NOTHING.has(kind) || DECLARES.has(node.keyword?.toUpperCase() ?? "")) return false;
		// A semicolon alone.
		const { start, end } = node.range;
		return !(kind === "statement" && !node.keyword && start.line === end.line && end.character - start.character <= 1);
	});

/** The procedure that was chosen here and not by a person: it gives way when the script gets code of its own. */
let byItself = "";
const nameOf = (path: string, procedure: string) => `${path}\n${procedure}`;

/** Whether a person chose what of this script is run: a procedure, or the script itself. */
export function chosenByHand(canonPath: string): boolean {
	const cur = snapshot(debug);
	if (cur.selectedProcedurePath !== canonPath) return false;
	return cur.selectedProcedure ? byItself !== nameOf(canonPath, cur.selectedProcedure) : cur.selectedProcedureTopLevelPath === canonPath;
}
/** To be said when a person chooses: what they choose is theirs, also where it is what was chosen already. */
export const nowByHand = () => void (byItself = "");

/**
 * Keeps what was chosen for this script while it is still there, and otherwise chooses: the script itself when it is run
 * as a `whole`, for it takes parameters or has code outside its procedures, else its first procedure. A script that is not
 * `ready` has no choice taken away, and none guessed.
 */
export function chooseProcedure(canonPath: string, ready: boolean, procedures: readonly Procedure[], whole: boolean) {
	const cur = snapshot(debug);
	const same = cur.selectedProcedurePath === canonPath;
	if (same) {
		if (!ready) return;
		const gives = whole && !chosenByHand(canonPath);
		if (cur.selectedProcedure && !gives && procedures.some((p) => p.name === cur.selectedProcedure)) return;
		if (cur.selectedProcedure === "" && (cur.selectedProcedureTopLevelPath === canonPath || whole)) return;
	}
	const next = whole || !ready ? "" : (procedures[0]?.name ?? "");
	const nextTopLevelPath = same ? cur.selectedProcedureTopLevelPath : null;
	byItself = next && nameOf(canonPath, next);
	if (same && cur.selectedProcedure === next) return;
	setDebug((s) => {
		s.selectedProcedure = next;
		s.selectedProcedurePath = canonPath;
		s.selectedProcedureTopLevelPath = nextTopLevelPath;
	});
}

/** Whether a script has code outside its procedures: asked of its open text, else of the file. */
export async function hasCodeOutside(path: string): Promise<boolean> {
	const doc = documents.get(canonical(path));
	if (doc && !doc.binary && !doc.model.isDisposed()) {
		const tree = await session.request("ssl/syntaxTree", { textDocument: { uri: doc.model.uri.toString() } });
		if (!tree) throw new Error("The language server gave no syntax tree.");
		return codeOutside(tree.nodes ?? []);
	}
	const file = await backend.read(path);
	return !file.binary && codeOutside(await session.scratchTree(file.text));
}

/** A script's symbols: of its open text, else of the file. */
async function symbolsOf(path: string): Promise<Sym[]> {
	const doc = documents.get(canonical(path));
	if (doc && !doc.binary && !doc.model.isDisposed()) return session.documentSymbols(doc.model);
	const file = await backend.read(path);
	return file.binary ? [] : session.scratchSymbols(file.text);
}

let waiting = false;
/** Chooses for a script that no panel has chosen for, as soon as its procedures are known. False when a run waits for that already. */
export async function chooseWithoutPanel(path: string): Promise<boolean> {
	if (waiting) return false;
	if (chosenByHand(canonical(path))) return true;
	waiting = true;
	const until = Date.now() + PROCEDURES_MS;
	try {
		while (serverComes()) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const late = new Promise<null>((done) => void (timer = setTimeout(() => done(null), Math.max(0, until - Date.now()))));
			// A server that has yet to start refuses: it is asked again.
			const known = await Promise.race([Promise.all([symbolsOf(path), hasCodeOutside(path)]).catch(() => undefined), late]);
			clearTimeout(timer);
			if (known) {
				const [symbols, outside] = known;
				chooseProcedure(canonical(path), true, proceduresIn(symbols), outside || topLevelParamsIn(symbols).length > 0);
				flush();
				break;
			}
			if (Date.now() >= until) {
				tellUnlisted(path);
				break;
			}
			await new Promise((done) => setTimeout(done, 30));
		}
		return true;
	} finally {
		waiting = false;
	}
}
