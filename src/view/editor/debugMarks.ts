// Monaco editor gutter breakpoints and active execution frame decorations (ADR 0055).
// Mirrors useGitMarks (src/view/editor/gitMarks.ts): mounted per EditorGroup editor.
import { createEffect, createSignal, onCleanup, snapshot } from "solid-js";
import { isSqlLanguage } from "../../shared/format";
import {
	activeExecutionFrame,
	breakpointsForPath,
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

const activeFlushers = new Set<() => boolean>();

/** Flushes any pending debounced breakpoint line-shift syncs across open Monaco editors (used before Ctrl+F9 and launch). */
export function flushActiveDebugMarks(): void {
	for (const flush of activeFlushers) {
		flush();
	}
}
registerDebugMarksFlusher(flushActiveDebugMarks);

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

/** Draws breakpoint glyphs and active paused/replay execution line marks on one Monaco editor. */
export function useDebugMarks(editor: monaco.editor.IStandaloneCodeEditor, active: () => string | null) {
	const bpMarks = editor.createDecorationsCollection();
	const execMarks = editor.createDecorationsCollection();
	const [modelTick, setModelTick] = createSignal(0);

	// Parallel tracking arrays mapping decoration index in `bpMarks` back to breakpoint ID, line & line length for edit tracking.
	let trackedBpIds: string[] = [];
	let trackedLines: number[] = [];
	let trackedLineLengths: number[] = [];
	let prevLineCount = 0;
	let trackedPath: string | null = null;
	let trackedModel: monaco.editor.ITextModel | null = null;
	let editSyncTimer: ReturnType<typeof setTimeout> | undefined;
	let hasPendingEditSync = false;
	const pendingDeletedIds = new Set<string>();
	const preservedLines = new Map<string, number>();

	/**
	 * Flushes pending line shifts / deletions to the debug store.
	 * Returns `true` iff a breakpoint actually shifted or was removed (so callers know `debug.breakpoints` mutated).
	 */
	const flushLineSync = (redrawIfDiverged = true): boolean => {
		clearTimeout(editSyncTimer);
		editSyncTimer = undefined;
		if (!hasPendingEditSync) return false;
		hasPendingEditSync = false;
		const path = trackedPath;
		const model = trackedModel;
		const removed = new Set(pendingDeletedIds);
		const preserved = new Map(preservedLines);
		pendingDeletedIds.clear();
		preservedLines.clear();
		if (!path || !model || model.isDisposed() || !trackedBpIds.length) {
			return false;
		}
		const maxLine = model.getLineCount();
		const lineMap = new Map<string, number>();
		const sameModel = editor.getModel() === model;
		let diverged = false;
		for (let i = 0; i < trackedBpIds.length; i++) {
			const id = trackedBpIds[i]!;
			const actualLine = sameModel ? bpMarks.getRange(i)?.startLineNumber : undefined;
			if (preserved.has(id)) {
				const target = preserved.get(id)!;
				lineMap.set(id, target);
				if (actualLine !== undefined && actualLine !== target) diverged = true;
			} else {
				const target = actualLine ?? trackedLines[i];
				if (target !== undefined) lineMap.set(id, target);
			}
		}
		// Check synchronously whether any breakpoint actually shifted or was removed so unchanged edits never swallow redraws!
		const canonPath = canonical(path);
		const current = snapshot(debug).breakpoints.filter((b) => canonical(b.path) === canonPath);
		let changed = false;
		const seenLines = new Set<number>();
		for (const bp of current) {
			if (removed.has(bp.id)) {
				changed = true;
				break;
			}
			const cand = lineMap.get(bp.id) ?? bp.line;
			if (cand < 1 || cand > maxLine || cand !== bp.line || seenLines.has(cand)) {
				changed = true;
				break;
			}
			seenLines.add(cand);
		}
		if (!changed) {
			// If Monaco visually collapsed decorations (e.g. Revert/Format full-buffer replace) while store lines stayed
			// unchanged, force a redraw so gutter dots immediately move back to their true lines!
			if (diverged && redrawIfDiverged) {
				setModelTick((n) => n + 1);
			}
			return false;
		}
		void syncBreakpointLinesForFile(path, lineMap, maxLine, removed);
		return true;
	};

	const flushForHost = () => flushLineSync(true);
	activeFlushers.add(flushForHost);

	const modelChanged = editor.onDidChangeModel(() => {
		// Flush any pending line-shift edits on the outgoing model, then immediately clear outgoing tracking state
		// so same-turn edits on the incoming model before createEffect flushes can never touch the outgoing file's breakpoints.
		flushLineSync(false);
		trackedBpIds = [];
		trackedLines = [];
		trackedLineLengths = [];
		prevLineCount = 0;
		trackedPath = null;
		trackedModel = null;
		setModelTick((n) => n + 1);
	});
	const langChanged = editor.onDidChangeModelLanguage(() => setModelTick((n) => n + 1));

	createEffect(
		() => {
			const tick = modelTick();
			const path = active();
			// Clone reactive store proxies inside compute so Solid 2.0.3 tracks every rendered field
			// and hands plain objects to the effect callback (zero STRICT_READ_UNTRACKED reads).
			const bps = path ? breakpointsForPath(path).map((b) => ({ ...b })) : [];
			const frame = activeExecutionFrame();
			const execFrame = frame ? { ...frame } : null;
			return { tick, path, bps, execFrame };
		},
		({ path, bps, execFrame }) => {
			const model = editor.getModel();
			// If edits shifted decorations within the debounce window, flush before overwriting them!
			// Only yield if a breakpoint actually changed (triggering an immediate re-run); never swallow Ctrl+F9/exec redraws.
			if (hasPendingEditSync && trackedPath && trackedModel === model) {
				if (flushLineSync(false)) return;
			}
			const doc = path ? documents.get(canonical(path)) : undefined;
			if (!path || !model || !doc || doc.model !== model || !isDebuggablePath(path)) {
				trackedBpIds = [];
				trackedLines = [];
				trackedLineLengths = [];
				prevLineCount = 0;
				trackedPath = null;
				trackedModel = null;
				bpMarks.clear();
				execMarks.clear();
				return;
			}
			const lineCount = model.getLineCount();

			// Breakpoint gutter dots (stickiness keeps markers anchored to their line during edits)
			const bpDecos: monaco.editor.IModelDeltaDecoration[] = [];
			const ids: string[] = [];
			const lines: number[] = [];
			const lengths: number[] = [];
			for (const bp of bps) {
				if (bp.line < 1 || bp.line > lineCount) continue;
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
				if (bp.verified === false && bp.message) {
					detail += ` — Unverified: ${escapeMonacoMarkdown(bp.message)}`;
				}
				ids.push(bp.id);
				lines.push(bp.line);
				lengths.push(model.getLineLength(bp.line));
				bpDecos.push({
					range: new monaco.Range(bp.line, 1, bp.line, 1),
					options: {
						isWholeLine: true,
						stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
						glyphMarginClassName: cls,
						glyphMarginHoverMessage: { value: detail },
					},
				});
			}
			trackedBpIds = ids;
			trackedLines = lines;
			trackedLineLengths = lengths;
			prevLineCount = lineCount;
			trackedPath = path;
			trackedModel = model;
			bpMarks.set(bpDecos);

			// Active paused / trace-replay execution line highlight
			if (execFrame?.path && canonical(execFrame.path) === canonical(path) && execFrame.line >= 1 && execFrame.line <= lineCount) {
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
			} else {
				execMarks.clear();
			}
		},
	);

	// Track line shifts and full-line deletions (e.g. Ctrl+Shift+K) without destroying breakpoints on Undo, SQL Format, or full-buffer replace.
	const contentChanged = editor.onDidChangeModelContent((e) => {
		const model = trackedModel;
		if (!trackedPath || !model || editor.getModel() !== model || model.isDisposed() || !trackedBpIds.length) return;
		const maxLine = model.getLineCount();

		let hadMultiLineReplace = false;
		let hadFullBufferReplace = false;
		for (const change of e.changes) {
			const r = change.range;
			if (r.endLineNumber > r.startLineNumber && change.text !== "") {
				hadMultiLineReplace = true;
				if (r.startLineNumber === 1 && prevLineCount > 0 && r.endLineNumber >= prevLineCount && change.text.includes("\n")) {
					hadFullBufferReplace = true;
				}
			}
		}

		if (e.isUndoing || e.isRedoing) {
			// Undo/Redo within the debounce window cancels pending deletion marks cleanly.
			pendingDeletedIds.clear();
			preservedLines.clear();
		} else {
			for (const change of e.changes) {
				const r = change.range;
				if (r.endLineNumber > r.startLineNumber && change.text === "") {
					for (let i = 0; i < trackedBpIds.length; i++) {
						const ln = trackedLines[i]!;
						const prevLen = trackedLineLengths[i] ?? 0;
						// Delete only when the whole line is removed: strictly inside deleted span, full start line from col 1,
						// OR end line consumed completely past its pre-edit length (never partial line joins from SQL Format!).
						const deletedStrictlyInside = ln > r.startLineNumber && ln < r.endLineNumber;
						const deletedFromCol1 = ln === r.startLineNumber && r.startColumn === 1 && r.endLineNumber > ln;
						const deletedWholeEndLine = ln === r.endLineNumber && r.startLineNumber < ln && r.endColumn > prevLen && prevLen > 0;
						if (deletedStrictlyInside || deletedFromCol1 || deletedWholeEndLine) {
							pendingDeletedIds.add(trackedBpIds[i]!);
						}
					}
				}
			}
		}

		// Protect breakpoints (even 1 BP or Undo of Revert/Format!) from collapsing onto line 1 during full-buffer / multi-line replace.
		if (hadMultiLineReplace) {
			if (hadFullBufferReplace) {
				for (let i = 0; i < trackedBpIds.length; i++) {
					if (pendingDeletedIds.has(trackedBpIds[i]!)) continue;
					const clamped = Math.max(1, Math.min(maxLine, trackedLines[i]!));
					preservedLines.set(trackedBpIds[i]!, clamped);
				}
			} else {
				const lineBuckets = new Map<number, number[]>();
				for (let i = 0; i < trackedBpIds.length; i++) {
					if (pendingDeletedIds.has(trackedBpIds[i]!)) continue;
					const range = bpMarks.getRange(i);
					if (!range) continue;
					const arr = lineBuckets.get(range.startLineNumber) ?? [];
					arr.push(i);
					lineBuckets.set(range.startLineNumber, arr);
				}
				for (const indices of lineBuckets.values()) {
					if (indices.length <= 1) continue;
					for (const i of indices) {
						const clamped = Math.max(1, Math.min(maxLine, trackedLines[i]!));
						preservedLines.set(trackedBpIds[i]!, clamped);
					}
				}
			}
		}

		// Refresh trackedLines & line lengths for sequential edits inside the debounce window.
		for (let i = 0; i < trackedBpIds.length; i++) {
			const id = trackedBpIds[i]!;
			const nextLine = preservedLines.get(id) ?? bpMarks.getRange(i)?.startLineNumber ?? trackedLines[i]!;
			const clamped = Math.max(1, Math.min(maxLine, nextLine));
			trackedLines[i] = clamped;
			trackedLineLengths[i] = model.getLineLength(clamped);
		}
		prevLineCount = maxLine;
		hasPendingEditSync = true;
		clearTimeout(editSyncTimer);
		// Redraw immediately on next tick when preservedLines restored collapsed decorations so follow-up edits see real lines!
		if (preservedLines.size > 0) {
			editSyncTimer = setTimeout(() => flushLineSync(true), 0);
		} else {
			editSyncTimer = setTimeout(() => flushLineSync(true), 250);
		}
	});

	// Left-click glyph margin toggles breakpoint immediately (ignore macOS Ctrl+Click context menu gesture).
	const mouseDown = editor.onMouseDown((e) => {
		if (!e.event.leftButton || e.event.ctrlKey) return;
		if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
		const path = active();
		const line = e.target.position?.lineNumber;
		if (!path || !line || !isDebuggablePath(path)) return;
		flushLineSync();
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
		flushLineSync();
		const canonPath = canonical(path);
		// Read from snapshot(debug) so Solid 2.0.3 sees line shifts just written synchronously by flushLineSync().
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
		activeFlushers.delete(flushForHost);
		flushLineSync(false);
		modelChanged.dispose();
		langChanged.dispose();
		contentChanged.dispose();
		mouseDown.dispose();
		contextMenu.dispose();
		bpMarks.clear();
		execMarks.clear();
	});
}
