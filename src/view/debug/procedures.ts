// Which procedure of a script a run is of. Run and Debug shows the choice and the command to run the current file makes
// it when that panel is not open: both by what is here, so that they never run two different things.
import { flush, snapshot } from "solid-js";
import { baseName } from "../../shared/paths";
import { backend } from "../backend";
import { monaco } from "../editor/monaco";
import { session } from "../lsp/session";
import { canonical, documents, notify, state } from "../state";
import { debug, setDebug } from "./store";

type Sym = monaco.languages.DocumentSymbol;
export type Procedure = { name: string; params: string[]; line: number };

/** How long a run waits for the procedures of its script. */
export const PROCEDURES_MS = 10_000;

export const serverComes = () => state.lsp.state === "running" || state.lsp.state === "starting";

export const tellUnlisted = (path: string) =>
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

/**
 * Keeps what was chosen for this script while it is still there, and otherwise chooses: the script itself when it takes
 * parameters, else its first procedure. A list that is not `ready` takes no choice away.
 */
export function chooseProcedure(canonPath: string, ready: boolean, procedures: readonly Procedure[], topLevelParams: readonly string[]) {
	const cur = snapshot(debug);
	const same = cur.selectedProcedurePath === canonPath;
	if (same) {
		if (!ready) return;
		if (cur.selectedProcedure && procedures.some((p) => p.name === cur.selectedProcedure)) return;
		if (cur.selectedProcedure === "" && (cur.selectedProcedureTopLevelPath === canonPath || topLevelParams.length > 0)) return;
	}
	const next = topLevelParams.length > 0 ? "" : (procedures[0]?.name ?? "");
	const nextTopLevelPath = same ? cur.selectedProcedureTopLevelPath : null;
	if (same && cur.selectedProcedure === next) return;
	setDebug((s) => {
		s.selectedProcedure = next;
		s.selectedProcedurePath = canonPath;
		s.selectedProcedureTopLevelPath = nextTopLevelPath;
	});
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
	waiting = true;
	const until = Date.now() + PROCEDURES_MS;
	try {
		while (serverComes()) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const late = new Promise<null>((done) => void (timer = setTimeout(() => done(null), Math.max(0, until - Date.now()))));
			// A server that has yet to start refuses: it is asked again.
			const symbols = await Promise.race([symbolsOf(path).catch(() => undefined), late]);
			clearTimeout(timer);
			if (symbols) {
				chooseProcedure(canonical(path), true, proceduresIn(symbols), topLevelParamsIn(symbols));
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
