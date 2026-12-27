// The undo of a file that goes on under another path: a new file that is saved the first time, a rename, "Save as". The code
// editor's text belongs to one path, so a new one is made there, and it has no steps to go back.
import type * as monaco from "monaco-editor";

/** What the editor's own service uses to give a file that is opened again its steps back. It has no public name for it. */
type Step = { type: number; setModel?(model: unknown): void };
type WithSteps = monaco.editor.ITextModel & {
	_undoRedoService?: { getElements(uri: monaco.Uri): { past: Step[] }; pushElement(step: Step): void; removeElements(uri: monaco.Uri): void; createSnapshot(uri: monaco.Uri): unknown };
	_overwriteInitialUndoRedoSnapshot(steps: unknown): void;
	_overwriteVersionId(version: number): void;
	_overwriteAlternativeVersionId(version: number): void;
};

const carried = new Set<(from: monaco.editor.ITextModel, to: monaco.editor.ITextModel) => void>();
/** For what is kept by a text's version: `to` has the numbers and the steps of `from` from now on. */
export const onUndoCarried = (told: (from: monaco.editor.ITextModel, to: monaco.editor.ITextModel) => void) => void carried.add(told);

/** Leaves nothing to undo in a text. The editor's service keeps the steps of a closed file for when it is opened again. */
export function dropUndo(model: monaco.editor.ITextModel) {
	(model as WithSteps)._undoRedoService?.removeElements(model.uri);
}

/**
 * Gives `to` the steps that Undo goes back in `from`, whose text it has, and the numbers of its versions, by which a text is
 * known to be the saved one. What had been undone and could be done again is not carried. Says whether it was done.
 */
export function carryUndo(from: monaco.editor.ITextModel, to: monaco.editor.ITextModel): boolean {
	const [was, now] = [from as WithSteps, to as WithSteps];
	const steps = was._undoRedoService;
	if (!steps || steps !== now._undoRedoService || from.getValue() !== to.getValue()) return false;
	// What is typed next is a step of its own.
	from.pushStackElement();
	const { past } = steps.getElements(from.uri);
	// One that is of several files at once is theirs together, and nothing before it can be undone here.
	const own = past.slice(past.findLastIndex((step) => step.type !== 0 || !step.setModel) + 1);
	steps.removeElements(from.uri);
	steps.removeElements(to.uri);
	// When this text is closed its steps go with it, back to where there were none.
	now._overwriteInitialUndoRedoSnapshot(steps.createSnapshot(to.uri));
	for (const step of own) {
		step.setModel!(to);
		steps.pushElement(step);
	}
	now._overwriteVersionId(from.getVersionId());
	now._overwriteAlternativeVersionId(from.getAlternativeVersionId());
	for (const told of carried) told(from, to);
	return true;
}
