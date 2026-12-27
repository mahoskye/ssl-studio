// The breakpoints of the open scripts, and the line where a paused run stands (ADR 0055).
import { createEffect, createRoot, createSignal, onCleanup, runWithOwner, snapshot } from "solid-js";
import { isSqlLanguage } from "../../shared/format";
import type { DebugBreakpoint } from "../../shared/debugProtocol";
import { linesAfter, type LineEdit, type LineNow } from "../../shared/lineMoves";
import { textChanges } from "../../shared/textChanges";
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
import { onUndoCarried } from "./carryUndo";
import { monaco } from "./monaco";
import { placesIn, rangeOf, writtenElsewhere } from "./writeAnew";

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

/** For so many changes to a text it is known where each breakpoint was before, and for so many texts that were saved or that others wrote. */
const MOST_STEPS = 20_000;
const MOST_TEXTS = 8;

type Placed = { bp: DebugBreakpoint; line: number };

/** The texts of scripts that were closed with breakpoints in them. What another program does to them is seen when they are opened. */
const closedAs = new Map<string, readonly string[]>();

/**
 * Keeps the breakpoints of an open script with their lines while its text changes. The marks are in the text and not in
 * an editor that shows it, so this goes on behind another tab, where git and the agent write as well.
 *
 * There is one rule for it, whoever changes the text: a breakpoint is where its line is (`linesAfter`), and in a text that
 * was here before it is where it was in it.
 */
function follow(model: monaco.editor.ITextModel) {
	let path: string | null = null;
	let marked: Placed[] = [];
	let marks: string[] = [];
	/** The lines as they were before the next change. Kept only while there is a breakpoint to look after. */
	let texts: string[] | null = null;
	let version = model.getAlternativeVersionId();
	/** Those that went with a line that was taken out. They are back as soon as it is. */
	const deleted = new Map<string, DebugBreakpoint>();
	/** Those that came back so, and that the store does not have yet. */
	const back = new Map<string, DebugBreakpoint>();
	/** At which line each stands now, and stood in the texts this one was, by the number a text has again after Undo. 0 where its line was taken out. */
	let standing: ReadonlyMap<string, number> = new Map();
	const stood = new Map<number, ReadonlyMap<string, number>>();
	/** The same by the text itself: git brings back what it took away. */
	const stoodIn = new Map<string, ReadonlyMap<string, number>>();
	/** Set while the store has not been told of the last changes. */
	let telling: ReturnType<typeof setTimeout> | undefined;

	const remember = <K,>(kept: Map<K, ReadonlyMap<string, number>>, at: K, most: number) => {
		kept.delete(at);
		kept.set(at, standing);
		if (kept.size > most) kept.delete(kept.keys().next().value!);
	};

	const place = (at: readonly Placed[]) => {
		marks = model.deltaDecorations(
			marks,
			at.map(({ bp, line }) => ({ range: new monaco.Range(line, 1, line, 1), options: drawn(bp) })),
		);
		// From the top on: of two whose lines become one, the upper one is on it.
		marked = [...at].sort((a, b) => a.line - b.line);
		standing = new Map([...[...deleted.keys()].map((id) => [id, 0] as const), ...at.map(({ bp, line }) => [bp.id, line] as const)]);
		texts = standing.size ? (texts ?? model.getLinesContent()) : null;
	};

	/** Tells the store where they are, if it has not been told. Says whether that changed anything there. */
	const tell = (): boolean => {
		if (telling === undefined) return false;
		clearTimeout(telling);
		telling = undefined;
		if (!path) return false;
		const at = new Map(marked.map(({ bp, line }) => [bp.id, line]));
		const known = snapshot(debug).breakpoints.filter((bp) => canonical(bp.path) === path);
		// One that went under the file's former path comes back under the one it has now.
		const came = [...back.values()].filter(({ id }) => !known.some((bp) => bp.id === id)).map((bp) => (canonical(bp.path) === path ? bp : { ...bp, path: path! }));
		back.clear();
		if (!came.length && !known.some((bp) => deleted.has(bp.id) || (at.get(bp.id) ?? bp.line) !== bp.line)) return false;
		void syncBreakpointLinesForFile(path, at, model.getLineCount(), new Set(deleted.keys()), came);
		return true;
	};

	/** Puts each where its line is in `now`, which `was` became by these edits. `again` is where they were in that text, if it was here before. */
	const moveOn = (was: readonly string[], now: string[], edits: readonly LineEdit[], elsewhere: boolean, again?: ReadonlyMap<string, number>) => {
		const lineNow = linesAfter(was, now, edits);
		/** What others write takes no breakpoint away: where its line is gone it is on the next one that is left. */
		const orNext = (line: number): LineNow | null => {
			const itself = lineNow(line);
			if (itself || !elsewhere) return itself;
			for (let next = line + 1; next <= was.length; next++) if (lineNow(next)?.itself) return { line: lineNow(next)!.line, itself: false };
			return { line: now.length, itself: false };
		};
		const found: (Placed & { sure: number })[] = [];
		for (const { bp, line } of marked) {
			const known = again?.get(bp.id);
			const there = known ? { line: known, itself: true } : known === 0 && !elsewhere ? null : orNext(line);
			if (there) found.push({ bp, line: Math.min(there.line, now.length), sure: known ? 2 : there.itself ? 1 : 0 });
		}
		for (const [id, bp] of deleted) if (again?.get(id)) found.push({ bp, line: again.get(id)!, sure: 2 });
		// Two are never on one line: it is that one's whose line it is.
		const next = new Map<number, Placed>();
		for (const { bp, line } of found.sort((a, b) => b.sure - a.sure)) if (!next.has(line)) next.set(line, { bp, line });
		const kept = new Set([...next.values()].map(({ bp }) => bp.id));
		for (const { bp } of marked) if (!kept.has(bp.id)) deleted.set(bp.id, bp), back.delete(bp.id);
		for (const [id, bp] of deleted) if (kept.has(id)) deleted.delete(id), back.set(id, bp);
		texts = now;
		place([...next.values()]);
		clearTimeout(telling);
		telling = setTimeout(tell, 250);
	};

	/** Where each was in the text that is here now, if it was here before: by Undo or Redo, or because others wrote it again. */
	const stoodBefore = (e: monaco.editor.IModelContentChangedEvent, elsewhere: boolean): ReadonlyMap<string, number> | undefined => {
		if (e.isUndoing || e.isRedoing) return stood.get(version);
		if (!elsewhere) return undefined;
		return stoodIn.get(model.getLinesContent().join("\n"));
	};

	const changed = (e: monaco.editor.IModelContentChangedEvent) => {
		const was = version;
		version = model.getAlternativeVersionId();
		if (!texts || e.isEolChange) return;
		remember(stood, was, MOST_STEPS);
		const elsewhere = writtenElsewhere(model);
		// The text as it was saved comes back too, when what was typed since is given up.
		if (elsewhere || was === (path && documents.get(path)?.savedVersion)) remember(stoodIn, texts.join("\n"), MOST_TEXTS);
		if (!e.isFlush && e.changes.every(({ range, text }) => range.startLineNumber === range.endLineNumber && !/[\r\n]/.test(text))) {
			// Within its line nothing is moved.
			for (const { range } of e.changes) texts[range.startLineNumber - 1] = model.getLineContent(range.startLineNumber);
		} else moveOn(texts, model.getLinesContent(), e.changes, elsewhere, stoodBefore(e, elsewhere));
		if (elsewhere) remember(stoodIn, texts.join("\n"), MOST_TEXTS);
		remember(stood, version, MOST_STEPS);
	};

	/** Marks those the store has now. What it was not told of yet comes first: it calls this again. */
	const draw = (bps: readonly DebugBreakpoint[]) => {
		if (tell()) return;
		path = scriptOf(model);
		const closed = path ? closedAs.get(path) : undefined;
		if (path) closedAs.delete(path);
		const lines = closed?.length ?? model.getLineCount();
		const here = (path ? bps.filter((bp) => canonical(bp.path) === path && bp.line >= 1 && bp.line <= lines) : []).map((bp) => ({ bp, line: bp.line }));
		const now = closed && here.length ? model.getLinesContent() : [];
		const before = (now.length ? closed! : []).join("\n");
		const changes = textChanges(before, now.join("\n"));
		if (!changes.length) return void ((here.length || marked.length) && place(here));
		// Another program wrote it while it was closed.
		marked = here;
		const { placeOf } = placesIn(before);
		moveOn(
			closed!,
			now,
			changes.map(({ start, endPrev, insert }) => ({ range: rangeOf(placeOf(start), placeOf(endPrev)), text: insert })),
			true,
		);
	};
	model.onDidChangeContent(changed);
	return {
		tell,
		draw,
		known: () => ({ deleted, standing, stood, stoodIn }),
		/** The text has the numbers and the steps of Undo of another one now. With what is known of that one's lines, its file goes on as this one. */
		goesOn: (was?: { deleted: ReadonlyMap<string, DebugBreakpoint>; standing: ReadonlyMap<string, number>; stood: typeof stood; stoodIn: typeof stoodIn }) => {
			version = model.getAlternativeVersionId();
			if (!was) return;
			for (const [id, bp] of was.deleted) deleted.set(id, bp);
			for (const [at, lines] of was.stood) stood.set(at, lines);
			for (const [text, lines] of was.stoodIn) stoodIn.set(text, lines);
			standing = was.standing;
			texts = standing.size ? model.getLinesContent() : null;
		},
		/** The script is closed: what goes on with its file is not seen until it is opened again. */
		close: () => {
			tell();
			if (path && texts && snapshot(debug).breakpoints.some((bp) => canonical(bp.path) === path)) closedAs.set(path, texts);
		},
	};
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
			text.close();
			followed.delete(model);
		});
		// It is an open document in a moment.
		queueMicrotask(() => !model.isDisposed() && text.draw(snapshot(debug).breakpoints));
	};
	for (const model of monaco.editor.getModels()) begin(model);
	monaco.editor.onDidCreateModel(begin);
	// After "Save as" the first file is still there, and its breakpoints are its own.
	onUndoCarried((from, to) => followed.get(to)?.goesOn(documents.get(canonical(from.uri.fsPath))?.model === from ? undefined : followed.get(from)?.known()));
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
