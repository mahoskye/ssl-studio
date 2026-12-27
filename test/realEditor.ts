// The code editor's own text model, its undo and its cursor, without a page: for what a stand-in cannot tell, such as what
// is in a step of its undo. Tokens, brackets and views are left out.
const base = "../node_modules/monaco-editor/esm/vs/";

const nothing = { dispose() {} };
/** Answers whatever is asked of it with something that does no harm. */
const stub = (over: Record<string, unknown> = {}): any =>
	new Proxy(over, { get: (at: any, name) => (name in at ? at[name] : name === "then" ? undefined : String(name).startsWith("on") ? () => nothing : () => undefined) });

export const realModel = async (text: string, { language = "plaintext", uri = null }: { language?: string; uri?: unknown } = {}): Promise<any> => (await realModels())(text, language, uri);

/** Makes text models that have one Undo between them, as those of the app do: each has its steps by its uri. */
export async function realModels(): Promise<(text: string, language: string, uri: unknown) => any> {
	const { TextModel } = await import(`${base}editor/common/model/textModel.js`);
	const { UndoRedoService } = await import(`${base}platform/undoRedo/common/undoRedoService.js`);
	const configuration = { brackets: null, comments: null, characterPair: null, getAutoClosingPairs: () => ({}), getSurroundingPairs: () => [], bracketsNew: { getBracketInfo: () => null, brackets: [] } };
	const undo = new UndoRedoService(stub(), stub());
	return (text, language, uri) =>
		new TextModel(text, language, TextModel.DEFAULT_CREATION_OPTIONS, uri, undo, stub(), stub({ getLanguageConfiguration: () => configuration }), {
			createInstance: () => stub({ getLanguageId: () => language }),
		});
}

/** An editor that has the model and not the keyboard: the code editor under a document, or the other half of a split. */
export async function realOnlooker(model: any): Promise<any> {
	const { CursorsController } = await import(`${base}editor/common/cursor/cursor.js`);
	const { IdentityCoordinatesConverter } = await import(`${base}editor/common/coordinatesConverter.js`);
	const { CursorState } = await import(`${base}editor/common/cursorCommon.js`);
	const { Selection } = await import(`${base}editor/common/core/selection.js`);
	const listeners = new Set<(e: any) => void>();
	const collector = {
		emitViewEvent() {},
		emitOutgoingEvent: (e: any) => e.modelVersionId !== undefined && "reason" in e && listeners.forEach((fn) => fn({ ...e, selection: e.selections[0], secondarySelections: e.selections.slice(1) })),
	};
	const cursor = new CursorsController(model, model, new IdentityCoordinatesConverter(model), stub({ multiCursorMergeOverlapping: true, multiCursorLimit: 10_000 }));
	model.registerViewModel({ onDidChangeContentOrInjectedText: (e: any) => cursor.onModelContentChanged(collector, e), onDidChangeDecorations() {}, emitContentChangeEvent() {} });
	return {
		getModel: () => model,
		onDidChangeCursorSelection: (fn: (e: any) => void) => (listeners.add(fn), { dispose: () => listeners.delete(fn) }),
		getSelection: () => cursor.getSelection(),
		getSelections: () => cursor.getSelections(),
		setSelections: (all: unknown[]) => cursor.setSelections(collector, "test", all, 0),
		setSelection: (line: number, column: number) => cursor.setStates(collector, "test", 0, CursorState.fromModelSelections([new Selection(line, column, line, column)])),
	};
}
