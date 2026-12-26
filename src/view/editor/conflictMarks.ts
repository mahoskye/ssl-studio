// What a merge left to settle, drawn in the editor as VS Code draws it: the two sides in two colours, and over each
// conflict what can be done with it. Which lines they are is worked out in src/shared/conflicts.ts.
import { onCleanup } from "solid-js";
import { conflictFrom, conflictsIn, takingEdits, type Conflict, type Side } from "../../shared/conflicts";
import { activePath, canonical, documents, isPathReadOnly, notify } from "../state";
import { monaco } from "./monaco";

/** How long after the last key the marks are worked out again. */
const SETTLE_MS = 80;
const TAKE = "ssl-studio.takeConflictSide";

const conflictsOf = (model: monaco.editor.ITextModel): Conflict[] => (model.isDisposed() || !model.getValue().includes("<<<<<<< ") ? [] : conflictsIn(model.getLinesContent()));

/** Takes a side of the conflict that begins on a line, as one edit that can be undone. */
export function takeSide(model: monaco.editor.ITextModel, start: number, side: Side): boolean {
	const conflict = conflictsOf(model).find((each) => each.start === start);
	if (!conflict || conflict.unclear || isPathReadOnly(canonical(model.uri.fsPath))) return false;
	model.pushStackElement();
	model.pushEditOperations([], takingEdits(model.getLinesContent(), [conflict], side, model.getEOL()), () => null);
	model.pushStackElement();
	return true;
}

/** Takes a side in every place of the file that is still in conflict, as one step of undo. How many it took. */
export function takeAll(model: monaco.editor.ITextModel, side: Side): number {
	const open = conflictsOf(model).filter((each) => !each.unclear);
	if (!open.length || isPathReadOnly(canonical(model.uri.fsPath))) return 0;
	model.pushStackElement();
	model.pushEditOperations([], takingEdits(model.getLinesContent(), open, side, model.getEOL()), () => null);
	model.pushStackElement();
	return open.length;
}

/** The last one of a file is settled: said, with the way to the next file, or to the commit. */
export async function afterLastConflict(path: string) {
	const { baseName } = await import("../../shared/paths");
	const { isInConflict, stageSettled } = await import("../git");
	if (!isInConflict(path)) return;
	const said = `No conflict is left in ${baseName(path)}.`;
	// So until the file is staged, by this button or in any other way, and for the file in front: gone on to the next
	// one, Source control has it, and a word of each stood over the work until the merge was done.
	notify(said, "info", { label: "Save and stage", run: () => void stageSettled(path) }, () => (isInConflict(path) && activePath() === path ? said : null));
}

/** Says to the editors that the words over the conflicts are to be asked for again. */
const lensesDue = new monaco.Emitter<monaco.languages.CodeLensProvider>();
const lenses: monaco.languages.CodeLensProvider = {
	onDidChange: lensesDue.event,
	provideCodeLenses(model) {
		if (model.uri.scheme !== "file") return null;
		const lenses = conflictsOf(model).flatMap(({ start, current, incoming, unclear }) => {
			if (unclear) return [];
			const range = new monaco.Range(start, 1, start, 1);
			const lens = (side: Side, title: string, tooltip: string) => ({ range, command: { id: TAKE, title, tooltip, arguments: [model.uri.toString(), start, side] } });
			return [
				lens("current", "Accept current", `Keep what is here${current && current !== "HEAD" ? ` (${current})` : ""}`),
				lens("incoming", "Accept incoming", `Take what comes in${incoming ? ` (${incoming})` : ""}`),
				lens("both", "Accept both", "Keep both, what is here first"),
			];
		});
		return { lenses, dispose: () => {} };
	},
};

let registered = false;
function register() {
	if (registered) return;
	registered = true;
	monaco.editor.registerCommand(TAKE, (_accessor, uri?: string, start?: number, side?: Side) => {
		const model = uri ? monaco.editor.getModel(monaco.Uri.parse(uri)) : null;
		if (model && start && side && takeSide(model, start, side) && !conflictsOf(model).length) void afterLastConflict(canonical(model.uri.fsPath));
	});
	monaco.languages.registerCodeLensProvider("*", lenses);
}

/** Draws the conflicts of the file an editor shows. Called where the editor is made. */
export function useConflictMarks(editor: monaco.editor.IStandaloneCodeEditor) {
	register();
	const marks = editor.createDecorationsCollection();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const draw = () => {
		const model = editor.getModel();
		const out: monaco.editor.IModelDeltaDecoration[] = [];
		const lines = (from: number, to: number, name: string, says?: string) => {
			if (from > to || !model) return;
			out.push({ range: new monaco.Range(from, 1, to, says ? model.getLineMaxColumn(to) : 1), options: { isWholeLine: true, className: `conflict-lines ${name}`, ...(says ? { after: { content: `  ${says}`, inlineClassName: "conflict-says" } } : {}) } });
		};
		for (const { start, base, middle, end, unclear } of model ? conflictsOf(model) : []) {
			if (unclear) {
				lines(start, start, "current head", "settle by hand: ======= is in it more than once");
				lines(end, end, "incoming head");
				continue;
			}
			lines(start, start, "current head", "what is here");
			lines(start + 1, (base ?? middle) - 1, "current");
			if (base) lines(base, middle - 1, "before");
			lines(middle + 1, end - 1, "incoming");
			lines(end, end, "incoming head", "what comes in");
		}
		marks.set(out);
	};
	const typed = editor.onDidChangeModelContent(() => {
		clearTimeout(timer);
		timer = setTimeout(draw, SETTLE_MS);
	});
	const switched = editor.onDidChangeModel(draw);
	// An editor that loses the keyboard gives up asking for the words over its lines. After a merge that is at once: the
	// file has just changed, and the keyboard goes to the list of files. So they are asked for once it is gone.
	const left = editor.onDidBlurEditorText(() => {
		const model = editor.getModel();
		if (model && conflictsOf(model).length) setTimeout(() => lensesDue.fire(lenses), 0);
	});
	draw();
	onCleanup(() => {
		clearTimeout(timer);
		typed.dispose();
		switched.dispose();
		left.dispose();
		marks.clear();
	});
}

/** Goes to the next conflict of the file in front, or the one before. False when it has none. */
export function goToConflict(editor: monaco.editor.ICodeEditor, back = false): boolean {
	const model = editor.getModel();
	const to = model && conflictFrom(conflictsOf(model), editor.getPosition()?.lineNumber ?? 1, back);
	if (!to || !documents.has(canonical(model.uri.fsPath))) return false;
	editor.setPosition({ lineNumber: to.start, column: 1 });
	editor.revealLineInCenter(to.start);
	editor.focus();
	return true;
}
