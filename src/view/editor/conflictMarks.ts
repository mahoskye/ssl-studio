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

/** Takes a side of one conflict, as one edit that can be undone. */
function takeSide(model: monaco.editor.ITextModel, conflict: Conflict | undefined, side: Side): void {
	if (!conflict || conflict.unclear || isPathReadOnly(canonical(model.uri.fsPath))) return;
	model.pushStackElement();
	model.pushEditOperations([], takingEdits(model.getLinesContent(), [conflict], side, model.getEOL()), () => null);
	model.pushStackElement();
	if (!conflictsOf(model).length) void afterLastConflict(canonical(model.uri.fsPath));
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

const WORDS: Record<Side, string> = { current: "Accept current", incoming: "Accept incoming", both: "Accept both" };
/**
 * Where the conflicts of a file begin, as the editor follows them while lines above them come and go. A conflict has the same
 * place as long as it is there: the editor draws words that it asked for earlier until it has asked again, over a conflict
 * that comes into sight for a quarter of a second, and these are pressed as well.
 */
const known = new WeakMap<monaco.editor.ITextModel, readonly string[]>();
function placesOf(model: monaco.editor.ITextModel, open: readonly Conflict[]): readonly string[] {
	const before = known.get(model) ?? [];
	const at = new Map(before.flatMap((place) => {
		const range = model.getDecorationRange(place);
		return range && !monaco.Range.isEmpty(range) ? [[range.startLineNumber, place] as const] : [];
	}));
	// The whole first line of each: with that line gone the words over it do nothing any more.
	const options = { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges };
	const places = open.map(({ start }) => at.get(start) ?? model.deltaDecorations([], [{ range: new monaco.Range(start, 1, start, model.getLineMaxColumn(start)), options }])[0]!);
	model.deltaDecorations(before.filter((place) => !places.includes(place)), []);
	known.set(model, places);
	return places;
}
/** Says to the editors that the words over the conflicts are to be asked for again. */
const lensesDue = new monaco.Emitter<monaco.languages.CodeLensProvider>();
const lenses: monaco.languages.CodeLensProvider = {
	onDidChange: lensesDue.event,
	provideCodeLenses(model) {
		// Where nothing can be taken nothing is offered.
		if (model.uri.scheme !== "file" || isPathReadOnly(canonical(model.uri.fsPath))) return null;
		const open = conflictsOf(model).filter((each) => !each.unclear);
		const places = placesOf(model, open);
		const lenses = open.flatMap(({ start, current, incoming }, at) => {
			const lens = (side: Side, tooltip: string) => ({ range: new monaco.Range(start, 1, start, model.getLineMaxColumn(start)), command: { id: TAKE, title: WORDS[side], tooltip, arguments: [model.uri.toString(), places[at], side] } });
			return [
				lens("current", `Keep what is here${current && current !== "HEAD" ? ` (${current})` : ""}`),
				lens("incoming", `Take what comes in${incoming ? ` (${incoming})` : ""}`),
				lens("both", "Keep both, what is here first"),
			];
		});
		return { lenses, dispose() {} };
	},
};

let registered = false;
function register() {
	if (registered) return;
	registered = true;
	monaco.editor.registerCommand(TAKE, (_accessor, uri?: string, place?: string, side?: Side) => {
		const model = uri ? monaco.editor.getModel(monaco.Uri.parse(uri)) : null;
		const at = model && place ? model.getDecorationRange(place) : null;
		// With nothing left of its first line it is settled, and what begins there now is another one.
		if (model && at && side && !monaco.Range.isEmpty(at)) takeSide(model, conflictsOf(model).find((each) => each.start === at.startLineNumber), side);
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
	// Of a file that is come back to the editor shows the words it had there last, as text without a link, until it has
	// asked for them again. They do the same, for the conflict that begins right under them. Where none does any more,
	// since another program has settled it, nothing is taken.
	const pressed = editor.onMouseDown(({ event, target }) => {
		const model = editor.getModel();
		const top = editor.getDomNode()?.getBoundingClientRect().top;
		if (!model || top === undefined || !event.leftButton || !target.element?.matches(".codelens-decoration > span")) return;
		const side = (Object.keys(WORDS) as Side[]).find((each) => WORDS[each] === target.element!.textContent);
		if (!side) return;
		const words = target.element.parentElement!.getBoundingClientRect();
		takeSide(model, conflictsOf(model).find(({ start }) => Math.abs(top + editor.getTopForLineNumber(start) - editor.getScrollTop() - words.bottom) < words.height / 2), side);
	});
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
		pressed.dispose();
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
