// The breakpoints of the open scripts, and the line where a paused run stands (ADR 0055).
import { createEffect, createRoot, createSignal, onCleanup, runWithOwner, snapshot } from "solid-js";
import { isSqlLanguage } from "../../shared/format";
import type { DebugBreakpoint } from "../../shared/debugProtocol";
import {
	activeExecutionFrame,
	debug,
	debugWorkspaceEpoch,
	editBreakpointDetails,
	registerDebugMarksFlusher,
	removeBreakpoint,
	setBreakpointEnabled,
	syncBreakpointLinesForFile,
	toggleBreakpoint,
} from "../debug/store";
import { chooseFromMenu, type RowMenuEntry } from "../panels/RowMenu";
import { canonical, documents, isInsideWorkspace, isUntitled, state, workspaceResetEpoch } from "../state";
import { monaco } from "./monaco";
import { writtenElsewhere } from "./writeAnew";

function escapeMonacoMarkdown(text: string): string {
	return text.replace(/[\\`*_{}[\]()#+\-.!~|]/g, "\\$&");
}

function isDebuggablePath(path: string | null): boolean {
	if (!path || isUntitled(path)) return false;
	const doc = documents.get(canonical(path));
	if (!doc || doc.binary) return false;
	const lang = doc.model.getLanguageId();
	return lang === "ssl" || isSqlLanguage(lang);
}

/** Applies a chosen gutter breakpoint menu action only if the workspace & debug epochs still match and the target remains in-workspace (C3-D2). */
export function applyGutterBreakpointChoice(opts: {
	choice: string | null;
	path: string;
	line: number;
	existingId?: string;
	startWsKey: string;
	startWsEpoch: number;
	startDbgEpoch: number;
}): boolean {
	const { choice, path, line, existingId, startWsKey, startWsEpoch, startDbgEpoch } = opts;
	if (!choice) return false;
	const curWs = snapshot(state).workspace;
	const curWsKey = curWs ? (curWs.id ?? curWs.root) : "";
	if (
		!curWs ||
		curWsKey !== startWsKey ||
		workspaceResetEpoch() !== startWsEpoch ||
		debugWorkspaceEpoch() !== startDbgEpoch ||
		!isInsideWorkspace(path, curWs)
	) {
		return false;
	}
	const liveExisting = existingId ? snapshot(debug).breakpoints.find((b) => b.id === existingId) : undefined;
	if (choice === "add") {
		void toggleBreakpoint(path, line);
		return true;
	}
	if (choice === "toggle-enable" && liveExisting) {
		void setBreakpointEnabled(liveExisting, !liveExisting.enabled);
		return true;
	}
	if (choice === "condition") {
		void editBreakpointDetails(path, line, "condition");
		return true;
	}
	if (choice === "logMessage") {
		void editBreakpointDetails(path, line, "logMessage");
		return true;
	}
	if (choice === "remove" && liveExisting) {
		void removeBreakpoint(liveExisting);
		return true;
	}
	return false;
}

/** How a breakpoint is drawn beside its line, and what is said of it there. */
function drawn(bp: DebugBreakpoint): monaco.editor.IModelDecorationOptions {
	const cls = !bp.enabled
		? "debug-bp-glyph disabled"
		: bp.logMessage
			? "debug-bp-glyph logpoint"
			: bp.condition
				? "debug-bp-glyph conditional"
				: bp.verified === false
					? "debug-bp-glyph unverified"
					: "debug-bp-glyph";
	let detail = bp.logMessage
		? `Logpoint: ${escapeMonacoMarkdown(bp.logMessage)}`
		: bp.condition
			? `Conditional breakpoint: ${escapeMonacoMarkdown(bp.condition)}`
			: bp.enabled
				? "Breakpoint (click to remove, right-click for options)"
				: "Disabled breakpoint";
	if (bp.verified === false && bp.message) detail += ` — Unverified: ${escapeMonacoMarkdown(bp.message)}`;
	return {
		isWholeLine: true,
		stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
		glyphMarginClassName: cls,
		glyphMarginHoverMessage: { value: detail },
	};
}

/** The open script that a text is, where breakpoints can be in it. */
function scriptOf(model: monaco.editor.ITextModel): string | null {
	const path = model.uri.scheme === "file" ? canonical(model.uri.fsPath) : null;
	return path && documents.get(path)?.model === model && isDebuggablePath(path) ? path : null;
}

/** For how many changes that moved a breakpoint it is known where each was before. */
const MOST_STEPS = 1000;

/**
 * Keeps the breakpoints of an open script with their lines while its text changes. The marks are in the text and not in
 * an editor that shows it, so this goes on behind another tab, where git and the agent write as well.
 */
function follow(model: monaco.editor.ITextModel) {
	let path: string | null = null;
	/** Each with its mark in the text, the line it is at, and how long that line is. */
	let marked: { bp: DebugBreakpoint; line: number; mark: string; length: number }[] = [];
	let lineCount = model.getLineCount();
	let version = model.getAlternativeVersionId();
	/** At which line each stood in the texts this one was, by the number a text has again after Undo. 0 where its line was deleted. */
	const stood = new Map<number, ReadonlyMap<string, number>>();
	const remember = (at: number, lines: ReadonlyMap<string, number>) => {
		stood.set(at, lines);
		if (stood.size > MOST_STEPS) stood.delete(stood.keys().next().value!);
	};
	/** Those that went with a line that was deleted. Undo brings them back with it. */
	const deleted = new Map<string, DebugBreakpoint>();
	/** Those that came back so, and that the store does not have yet. */
	const back = new Map<string, DebugBreakpoint>();
	/** Set while the store has not been told of the last changes. */
	let telling: ReturnType<typeof setTimeout> | undefined;

	const lines = (at: readonly { bp: DebugBreakpoint; line: number }[]) => new Map([...[...deleted.keys()].map((id) => [id, 0] as const), ...at.map(({ bp, line }) => [bp.id, line] as const)]);

	const place = (at: readonly { bp: DebugBreakpoint; line: number }[]) => {
		const marks = model.deltaDecorations(
			marked.map(({ mark }) => mark),
			at.map(({ bp, line }) => ({ range: new monaco.Range(line, 1, line, 1), options: drawn(bp) })),
		);
		marked = at.map(({ bp, line }, i) => ({ bp, line, mark: marks[i]!, length: model.getLineLength(line) }));
	};

	/** Tells the store where they are, if it has not been told. Says whether that changed anything there. */
	const tell = (): boolean => {
		if (telling === undefined) return false;
		clearTimeout(telling);
		telling = undefined;
		if (!path) return false;
		const at = new Map(marked.map(({ bp, line }) => [bp.id, line]));
		const known = snapshot(debug).breakpoints.filter((bp) => canonical(bp.path) === path);
		const came = [...back.values()].filter(({ id }) => !known.some((bp) => bp.id === id));
		back.clear();
		if (!came.length && !known.some((bp) => deleted.has(bp.id) || (at.get(bp.id) ?? bp.line) !== bp.line)) return false;
		void syncBreakpointLinesForFile(path, at, model.getLineCount(), new Set(deleted.keys()), came);
		return true;
	};

	const changed = (e: monaco.editor.IModelContentChangedEvent) => {
		const [was, linesWere] = [version, lineCount];
		version = model.getAlternativeVersionId();
		lineCount = model.getLineCount();
		if (!marked.length && !deleted.size) return;
		const inText = (line: number) => Math.max(1, Math.min(lineCount, line));
		const before = lines(marked);
		// The same text again: each is at the line where it was in it.
		const again = e.isUndoing || e.isRedoing ? stood.get(version) : undefined;
		// What another program wrote takes no breakpoint away: each goes with its line, also where that was moved, and where
		// the line is gone it stays at the place.
		const lineAfter = writtenElsewhere(model);
		const deletes = e.isUndoing || e.isRedoing || lineAfter ? [] : e.changes.filter(({ range, text }) => range.endLineNumber > range.startLineNumber && text === "");
		const replaces = lineAfter ? [] : e.changes.filter(({ range, text }) => range.endLineNumber > range.startLineNumber && text !== "");
		const all = replaces.some(({ range, text }) => range.startLineNumber === 1 && range.endLineNumber >= linesWere && text.includes("\n"));
		const markedAt = marked.map(({ mark, line }) => model.getDecorationRange(mark)?.startLineNumber ?? line);
		const next: { bp: DebugBreakpoint; line: number }[] = [];
		for (const [i, { bp, line, length }] of marked.entries()) {
			const known = again?.get(bp.id);
			// Only a line that is taken out whole takes its breakpoint along, not one that is joined to another.
			const gone =
				known === 0 ||
				deletes.some(
					({ range: { startLineNumber: from, startColumn, endLineNumber: to, endColumn } }) =>
						(line > from && line < to) || (line === from && startColumn === 1) || (line === to && length > 0 && endColumn > length),
				);
			if (gone) {
				deleted.set(bp.id, bp);
				back.delete(bp.id);
				continue;
			}
			// Where all of the text, or several lines with breakpoints, are written over, they keep the numbers of their lines.
			const over = all || (replaces.length > 0 && markedAt.some((at, j) => j !== i && at === markedAt[i]));
			next.push({ bp, line: known ?? inText(lineAfter ? lineAfter(line) : over ? line : markedAt[i]!) });
		}
		for (const [id, bp] of deleted) {
			const line = again?.get(id);
			if (!line) continue;
			deleted.delete(id);
			back.set(id, bp);
			next.push({ bp, line });
		}
		const after = lines(next);
		if ([...after].some(([id, line]) => before.get(id) !== line)) {
			remember(was, before);
			remember(version, after);
		}
		if (next.length !== marked.length || next.some(({ line }, i) => line !== markedAt[i])) place(next);
		else marked = marked.map((each, i) => ({ ...each, line: next[i]!.line, length: model.getLineLength(next[i]!.line) }));
		clearTimeout(telling);
		telling = setTimeout(tell, 250);
	};

	/** Marks those the store has now. What it was not told of yet comes first: it calls this again. */
	const draw = (bps: readonly DebugBreakpoint[]) => {
		if (tell()) return;
		path = scriptOf(model);
		const here = path ? bps.filter((bp) => canonical(bp.path) === path && bp.line >= 1 && bp.line <= model.getLineCount()) : [];
		if (here.length || marked.length) place(here.map((bp) => ({ bp, line: bp.line })));
	};
	model.onDidChangeContent(changed);
	return { tell, draw };
}

const followed = new Map<monaco.editor.ITextModel, ReturnType<typeof follow>>();

/** Flushes any pending debounced breakpoint line-shift syncs across the open scripts (used before Ctrl+F9 and launch). */
export function flushActiveDebugMarks(): void {
	for (const { tell } of followed.values()) tell();
}
registerDebugMarksFlusher(flushActiveDebugMarks);

let following = false;
/** From the first editor on, every open text is followed, and every one that is opened later. */
function followOpenTexts() {
	if (following) return;
	following = true;
	const begin = (model: monaco.editor.ITextModel) => {
		const text = follow(model);
		followed.set(model, text);
		model.onWillDispose(() => {
			text.tell();
			followed.delete(model);
		});
		// It is an open document in a moment.
		queueMicrotask(() => !model.isDisposed() && text.draw(snapshot(debug).breakpoints));
	};
	for (const model of monaco.editor.getModels()) begin(model);
	monaco.editor.onDidCreateModel(begin);
	monaco.editor.onDidChangeModelLanguage(({ model }) => followed.get(model)?.draw(snapshot(debug).breakpoints));
	runWithOwner(null, () =>
		createRoot(() =>
			createEffect(
				// Cloned in the compute, so that every field that is drawn is followed.
				() => debug.breakpoints.map((bp) => ({ ...bp })),
				(bps) => {
					for (const { draw } of followed.values()) draw(bps);
				},
			),
		),
	);
}

/** Shows on one editor where a paused run stands, and takes the clicks beside its lines. */
export function useDebugMarks(editor: monaco.editor.IStandaloneCodeEditor, active: () => string | null) {
	followOpenTexts();
	const execMarks = editor.createDecorationsCollection();
	const [modelTick, setModelTick] = createSignal(0);
	const modelChanged = editor.onDidChangeModel(() => setModelTick((n) => n + 1));
	const langChanged = editor.onDidChangeModelLanguage(() => setModelTick((n) => n + 1));

	createEffect(
		() => {
			modelTick();
			const frame = activeExecutionFrame();
			return { path: active(), execFrame: frame ? { ...frame } : null };
		},
		({ path, execFrame }) => {
			const model = editor.getModel();
			const doc = path ? documents.get(canonical(path)) : undefined;
			const here = path && model && doc?.model === model && isDebuggablePath(path) && execFrame?.path && canonical(execFrame.path) === canonical(path);
			if (!here || execFrame.line < 1 || execFrame.line > model.getLineCount()) {
				execMarks.clear();
				return;
			}
			execMarks.set([
				{
					range: new monaco.Range(execFrame.line, 1, execFrame.line, 1),
					options: {
						isWholeLine: true,
						stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
						className: "debug-exec-line",
						glyphMarginClassName: "debug-exec-glyph",
						glyphMarginHoverMessage: { value: `Active frame: ${escapeMonacoMarkdown(execFrame.name)} (line ${execFrame.line})` },
					},
				},
			]);
		},
	);

	// Left-click glyph margin toggles breakpoint immediately (ignore macOS Ctrl+Click context menu gesture).
	const mouseDown = editor.onMouseDown((e) => {
		if (!e.event.leftButton || e.event.ctrlKey) return;
		if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
		const path = active();
		const line = e.target.position?.lineNumber;
		if (!path || !line || !isDebuggablePath(path)) return;
		flushActiveDebugMarks();
		void toggleBreakpoint(path, line);
	});

	// Right-click glyph margin opens our RowMenu instead of Monaco's default editor context menu.
	const contextMenu = editor.onContextMenu((e) => {
		if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
		const path = active();
		const line = e.target.position?.lineNumber;
		if (!path || !line || !isDebuggablePath(path)) return;
		e.event.preventDefault();
		e.event.stopPropagation();
		flushActiveDebugMarks();
		const canonPath = canonical(path);
		// Read from snapshot(debug) so Solid 2.0.3 sees line shifts just written by it.
		const existing = snapshot(debug).breakpoints.find((b) => canonical(b.path) === canonPath && b.line === line);
		const entries: RowMenuEntry[] = existing
			? [
					{ label: existing.enabled ? "Disable Breakpoint" : "Enable Breakpoint", value: "toggle-enable" },
					{ label: existing.condition ? "Edit Condition…" : "Add Condition…", value: "condition" },
					{ label: existing.logMessage ? "Edit Logpoint…" : "Add Logpoint…", value: "logMessage" },
					"separator",
					{ label: "Remove Breakpoint", value: "remove", danger: true },
				]
			: [
					{ label: "Add Breakpoint", value: "add" },
					{ label: "Add Conditional Breakpoint…", value: "condition" },
					{ label: "Add Logpoint…", value: "logMessage" },
				];
		const startWs = snapshot(state).workspace;
		const startWsKey = startWs ? (startWs.id ?? startWs.root) : "";
		const startWsEpoch = workspaceResetEpoch();
		const startDbgEpoch = debugWorkspaceEpoch();
		void chooseFromMenu(`Breakpoint options for line ${line}`, entries, { x: e.event.posx, y: e.event.posy }).then((choice) => {
			applyGutterBreakpointChoice({
				choice,
				path,
				line,
				existingId: existing?.id,
				startWsKey,
				startWsEpoch,
				startDbgEpoch,
			});
		});
	});

	onCleanup(() => {
		modelChanged.dispose();
		langChanged.dispose();
		mouseDown.dispose();
		contextMenu.dispose();
		execMarks.clear();
	});
}
