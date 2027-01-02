// One language-server session for the open workspace: documents, diagnostics
// and every Monaco provider the server's capabilities allow.
import { createSignal, createStore, reconcile } from "solid-js";
import { monaco } from "../editor/monaco";
import { LEGEND, onSemanticThemeChange, refreshSemanticTokens, translateTokens } from "../editor/semantic";
import { backend, on } from "../backend";
import { LspClient } from "./client";
import { applyTextEdits, FORMAT_WHOLE_UP_TO, formattedParts, selectedLines, smallEdits, trimEdit, typedLead } from "./edits";
import { blockWords, checksQuestion, keywordsOffered, NO_BLOCK_WORDS, outQuestion, underQuestion, type BlockWords } from "../../shared/blockIndent";
import { newLineIndent } from "../../shared/formatterIndent";
import { decodeNameTokens, isDataSourceName, sanitizeLexTokens, type LexToken, type NameToken } from "../../shared/lexicalTokens";
import { isSqlLanguage } from "../../shared/format";
import { wholeStyle } from "../../shared/styleProfile";
import { splitLogLines } from "../../shared/outputChannels";
import { baseName, hasControlChars, hasDotGitSegment, hasScratchSegment } from "../../shared/paths";

/** Normalizes any raw LSP diagnostic severity into the valid 1..4 enum (defaulting invalid values to 1 = Error). */
export function normalizeSeverity(raw: unknown): 1 | 2 | 3 | 4 {
	if (raw === 1 || raw === 2 || raw === 3 || raw === 4) return raw;
	return 1;
}

export type Diagnostic = {
	uri: string;
	line: number;
	column: number;
	endLine: number;
	endColumn: number;
	severity: 1 | 2 | 3 | 4;
	message: string;
	code?: string;
	source?: string;
};

const [diagnostics, setDiagnostics] = createStore<Record<string, Diagnostic[]>>({});
const [lspReadyEpoch, setLspReadyEpoch] = createSignal(0);
const [lspDocOpenEpoch, setLspDocOpenEpoch] = createSignal(0);
/** Goes up when another style is sent: what was found by the one before may not be so any more. */
const [styleEpoch, setStyleEpoch] = createSignal(0);
/**
 * False while the server runs and leaves what it was asked unanswered (the rule is the client's, `answerWait`).
 * The one source of that fact: the status bar, the panels and format on save all read it here.
 */
const [lspAnswering, setLspAnswering] = createSignal(true);
export { diagnostics, lspAnswering, lspDocOpenEpoch, lspReadyEpoch, styleEpoch };

type Range = { start: { line: number; character: number }; end: { line: number; character: number } };
const toRange = (r: Range) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
const toPosition = (p: monaco.IPosition) => ({ line: p.lineNumber - 1, character: p.column - 1 });
const toLspRange = (r: monaco.IRange): Range => ({
	start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
	end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
});
const markerSeverity = [0, monaco.MarkerSeverity.Error, monaco.MarkerSeverity.Warning, monaco.MarkerSeverity.Info, monaco.MarkerSeverity.Hint];
const K = monaco.languages.CompletionItemKind;
// LSP CompletionItemKind (1-based) to Monaco's.
const completionKinds = [K.Text, K.Text, K.Method, K.Function, K.Constructor, K.Field, K.Variable, K.Class, K.Interface, K.Module, K.Property, K.Unit, K.Value, K.Enum, K.Keyword, K.Snippet, K.Color, K.File, K.Reference, K.Folder, K.EnumMember, K.Constant, K.Struct, K.Event, K.Operator, K.TypeParameter];
const markdown = (value: any) => (value == null ? undefined : typeof value === "string" ? { value } : { value: value.value });

export type ServerInfo = { name: string; version: string };

const LSP_MARKER_OWNER = "starlims-lsp";
/** starlims-lsp answers a symbol search with at most this many symbols (`maxSymbolResults`), open documents included. */
export const WORKSPACE_SYMBOL_CAP = 500;
export type WorkspaceSymbol = { name: string; kind: number; containerName?: string; location: { uri: string; range: Range } };
const ALLOWED_URI_SCHEME_RE = /^(?:file|untitled):/i;

function safeDecodeUri(uri: string): string {
	let cur = uri;
	for (let i = 0; i < 3; i++) {
		const next = cur.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
			try {
				return decodeURIComponent(seq);
			} catch {
				// Invalid UTF-8 byte run (e.g. %FF%00): decode ASCII-range bytes so %00/%2e never hide behind %FF.
				return seq.replace(/%[0-9A-Fa-f]{2}/g, (b) => {
					const code = parseInt(b.slice(1), 16);
					return code < 0x80 ? String.fromCharCode(code) : b;
				});
			}
		});
		if (next === cur) break;
		cur = next;
	}
	return cur;
}

/** The copies the app has the server read for a moment, under `.ssl-studio/` (case-insensitive, percent-decoded & Win32 segment-normalized). */
export function isScratchUri(uri: string): boolean {
	if (!uri) return false;
	if (hasScratchSegment(uri)) return true;
	const decoded = safeDecodeUri(uri);
	if (hasScratchSegment(decoded)) return true;
	try {
		const parsed = monaco.Uri.parse(uri);
		return (
			hasScratchSegment(parsed.path) ||
			hasScratchSegment(parsed.fsPath) ||
			hasScratchSegment(safeDecodeUri(parsed.path)) ||
			hasScratchSegment(safeDecodeUri(parsed.fsPath))
		);
	} catch {
		return false;
	}
}

/** True when a document/diagnostic URI uses an allowed local scheme (`file:` or `untitled:`) with no raw or decoded control characters. */
export function isAllowedDocumentUri(uri: string): boolean {
	if (typeof uri !== "string" || !uri || hasControlChars(uri)) return false;
	if (!ALLOWED_URI_SCHEME_RE.test(uri)) return false;
	const decoded = safeDecodeUri(uri);
	if (hasControlChars(decoded)) return false;
	try {
		const parsed = monaco.Uri.parse(uri);
		if (
			hasControlChars(parsed.path) ||
			hasControlChars(parsed.fsPath) ||
			hasControlChars(safeDecodeUri(parsed.path)) ||
			hasControlChars(safeDecodeUri(parsed.fsPath))
		) {
			return false;
		}
	} catch {
		return false;
	}
	return true;
}

/** True when a URI points into `.git` metadata (raw, percent-decoded, or parsed fsPath). */
export function isGitDocumentUri(uri: string): boolean {
	if (!uri) return false;
	if (hasDotGitSegment(uri)) return true;
	const decoded = safeDecodeUri(uri);
	if (hasDotGitSegment(decoded)) return true;
	try {
		const parsed = monaco.Uri.parse(uri);
		return (
			hasDotGitSegment(parsed.path) ||
			hasDotGitSegment(parsed.fsPath) ||
			hasDotGitSegment(safeDecodeUri(parsed.path)) ||
			hasDotGitSegment(safeDecodeUri(parsed.fsPath))
		);
	} catch {
		return false;
	}
}

/** True when a URI may surface in Problems, diagnostics, or workspace symbol listings. */
export function isSafeDiagnosticUri(uri: string): boolean {
	return isAllowedDocumentUri(uri) && !isScratchUri(uri) && !isGitDocumentUri(uri);
}

const SCRATCH_EXT = /(\.(?:ssl|srvscr|ds)\.txt|\.[A-Za-z0-9]+)$/i;
const diagnosticsByOwner = new Map<string, Map<string, Diagnostic[]>>();

function setOwnerDiagnostics(uri: string, owner: string, list: Diagnostic[] | null) {
	if (!isAllowedDocumentUri(uri)) return;
	let byOwner = diagnosticsByOwner.get(uri);
	if (list === null) {
		if (byOwner) {
			byOwner.delete(owner);
			if (!byOwner.size) diagnosticsByOwner.delete(uri);
		}
	} else {
		if (!byOwner) {
			byOwner = new Map();
			diagnosticsByOwner.set(uri, byOwner);
		}
		byOwner.set(owner, list);
	}
	const current = diagnosticsByOwner.get(uri);
	if (!current || !current.size) {
		setDiagnostics((s) => {
			if (Object.hasOwn(s, uri)) delete s[uri];
		});
		return;
	}
	const merged: Diagnostic[] = [];
	for (const items of current.values()) for (const item of items) merged.push({ ...item });
	setDiagnostics((s) => {
		if (Object.hasOwn(s, uri) && s[uri]) reconcile(merged, null)(s[uri]);
		else s[uri] = merged;
	});
}

function clearOwnerDiagnostics(owner: string) {
	for (const [uri, byOwner] of [...diagnosticsByOwner.entries()]) {
		if (!byOwner.has(owner)) continue;
		setOwnerDiagnostics(uri, owner, null);
		const model = monaco.editor.getModel(monaco.Uri.parse(uri));
		if (model && !model.isDisposed()) monaco.editor.setModelMarkers(model, owner, []);
	}
	for (const model of monaco.editor.getModels()) {
		if (!model.isDisposed()) monaco.editor.setModelMarkers(model, owner, []);
	}
}

/** Removes all diagnostics across every owner for a URI (e.g. when its workspace folder is removed). */
export function clearUriDiagnostics(uri: string) {
	const owners = [...(diagnosticsByOwner.get(uri)?.keys() ?? [])];
	diagnosticsByOwner.delete(uri);
	setDiagnostics((s) => {
		delete s[uri];
	});
	const model = monaco.editor.getModel(monaco.Uri.parse(uri));
	if (model && !model.isDisposed()) {
		for (const owner of new Set([LSP_MARKER_OWNER, ...owners])) {
			monaco.editor.setModelMarkers(model, owner, []);
		}
	}
}

/** A finding as the server gives it, in the editor's lines and columns. */
const fromServer = (uri: string, d: any): Diagnostic => ({
	uri,
	line: d.range.start.line + 1,
	column: d.range.start.character + 1,
	endLine: d.range.end.line + 1,
	endColumn: d.range.end.character + 1,
	severity: normalizeSeverity(d.severity),
	message: typeof d.message === "string" ? d.message : String(d.message ?? ""),
	code: d.code == null ? undefined : String(typeof d.code === "object" ? d.code.value : d.code),
	source: d.source,
});

export type ClosedFile = { uri: string; list: Diagnostic[] };

/**
 * What the server finds in the files that are not open: what opening each would show. It answers in parts of a tenth of a
 * second, and other questions go between two of them. No part is asked for once `wanted` says no: then it is null. So it is
 * where the server has no answer of this kind. While it still reads the files it is asked again after `again` milliseconds.
 */
export async function closedDiagnostics(wanted: () => boolean, again: number): Promise<ClosedFile[] | null> {
	const found: ClosedFile[] = [];
	for (let cursor: string | undefined; ; ) {
		const part = await session.request("ssl/workspaceDiagnostics", cursor ? { cursor } : {});
		if (!Array.isArray(part?.items)) return null;
		for (const item of part.items) {
			const uri = monaco.Uri.parse(item.uri).toString();
			if (isSafeDiagnosticUri(uri)) found.push({ uri, list: item.diagnostics.map((d: any) => fromServer(uri, d)) });
		}
		if (part.indexing) await new Promise((done) => setTimeout(done, again));
		else if (!part.next) return found;
		if (!wanted()) return null;
		cursor = part.next;
	}
}

/** Findings that come from SSL Studio rather than the server (a plan's check): Problems and markers, under their own owner. */
export function publishFindings(model: monaco.editor.ITextModel, owner: string, list: Omit<Diagnostic, "uri">[] | null) {
	const uri = model.uri.toString();
	if (!list || !isSafeDiagnosticUri(uri)) {
		setOwnerDiagnostics(uri, owner, null);
		if (!model.isDisposed()) monaco.editor.setModelMarkers(model, owner, []);
		return;
	}
	const stamped: Diagnostic[] = list.map((d) => ({ ...d, severity: normalizeSeverity(d.severity), uri }));
	setOwnerDiagnostics(uri, owner, stamped);
	if (!model.isDisposed()) {
		monaco.editor.setModelMarkers(
			model,
			owner,
			stamped.map((d) => ({ startLineNumber: d.line, startColumn: d.column, endLineNumber: d.endLine, endColumn: d.endColumn, severity: markerSeverity[d.severity] ?? monaco.MarkerSeverity.Info, message: d.message, code: d.code, source: d.source })),
		);
	}
}

/** Told when the server says that the parameter hints on screen are out of date. */
const hintListeners = new Set<() => void>();

/** Where a call goes, from the graph's id of it: `file:///ws/src/Snow/Gauge.ssl#read`, or a file alone. */
const callPlace = (id: string, names: ReadonlyMap<string, string>): { script: string; procedure?: string } => {
	const [file, procedure] = id.split("#");
	return { script: monaco.Uri.parse(file!).fsPath, ...(procedure ? { procedure: names.get(id) ?? procedure } : {}) };
};

/** A rename that was made: the documents it changed, the one it was asked in among them, each with the version of its text before. */
export type Renamed = {
	files: readonly { model: monaco.editor.ITextModel; was: number }[];
	/** The old name, as the server gave it; empty when it did not. */
	from: string;
	to: string;
	/** What the server said of it: the calls it left on the old name, and the classes that keep a method of that name. */
	said: readonly string[];
};

export class LspSession {
	readonly client = new LspClient();
	private initialized: Promise<void> | null = null;
	private readyFlag = false;
	private epoch = 0;
	private root = "";
	private folders: { path: string; name: string }[] = [];
	private versions = new Map<string, number>();
	private tracked = new Map<string, () => void>();
	server: ServerInfo | null = null;
	capabilities: Record<string, any> = {};
	/** The style profile's `ssl` settings, sent at start and on change. */
	sslSettings: () => Record<string, unknown> = () => ({});
	/** The settings of the folder an address is in: the server asks for each folder's (`workspace/configuration`). */
	sslSettingsForUri?: (uri?: string) => Record<string, unknown>;
	/** The folder whose style and checks hold for text that is in no file: the active file's. The root without one. */
	scratchFolder: () => string = () => "";
	/** Optional provider returning the active workspace's folders for multi-root `initialize.workspaceFolders`. */
	workspaceFoldersFor?: (root: string) => readonly { path: string; name?: string }[];
	/** Returns true when `fsPath` belongs to a read-only workspace folder (guards rename & formatting). */
	isPathReadOnly: (fsPath: string) => boolean = () => false;
	/** Loads a model for a URI the server pointed at (definition, references). */
	ensureModel: (uri: string) => Promise<monaco.editor.ITextModel | null> = async () => null;
	/** Told of a rename once its edits are in. */
	onRenamed: (rename: Renamed) => void = () => {};
	/** A new name is asked for a class: it is called by the name of its file, so that is what is renamed. */
	onClassRename: (path: string) => void = () => {};
	/** Optional sink for LSP lifecycle & `window/logMessage` entries routed to the Output panel. */
	onLog: (line: string, level?: "info" | "warn" | "error") => void = () => {};
	/** Optional batched sink for multi-line LSP messages so bursts commit in a single store update. */
	onLogBatch?: (lines: string[], level?: "info" | "warn" | "error") => void;
	/** Optional sink for `window/showMessage` notifications shown directly to the user (e.g. rename warnings). */
	onShowMessage: (message: string, level: "info" | "warn" | "error") => void = () => {};

	constructor() {
		this.client.on("textDocument/publishDiagnostics", (params) => this.publish(params));
		const levelOf = (params: any): "info" | "warn" | "error" => {
			const type = Number(params?.type ?? 3);
			return type === 1 ? "error" : type === 2 ? "warn" : "info";
		};
		const onServerMsg = (params: any) => {
			if (typeof params?.message !== "string") return;
			const lines = splitLogLines(params.message);
			if (!lines.length) return;
			const level = levelOf(params);
			if (this.onLogBatch) this.onLogBatch(lines, level);
			else for (const line of lines) this.onLog(line, level);
		};
		this.client.on("window/logMessage", onServerMsg);
		this.client.on("window/showMessage", (params: any) => {
			onServerMsg(params);
			if (typeof params?.message !== "string" || !params.message.trim()) return;
			if (this.saidOfRename) this.saidOfRename.push(params.message.trim());
			else this.onShowMessage(params.message.trim(), levelOf(params));
		});
		this.client.onRequest("workspace/configuration", (params) =>
			(params?.items ?? []).map((item: { scopeUri?: string; section?: string }) => (item.section === "ssl" ? this.styleOf(item.scopeUri) : null)),
		);
		this.client.onRequest("client/registerCapability", () => null);
		// The parameters of a script that is called changed, in another file: nothing in this one makes the editor ask again.
		this.client.onRequest("workspace/inlayHint/refresh", () => {
			for (const ask of hintListeners) ask();
			return null;
		});
		this.client.onRequest("window/workDoneProgress/create", () => null);
		this.client.onAnswering((answering) => setLspAnswering(answering));
		on("lspState", (state) => {
			if (state.state === "restarting" || state.state === "stopped" || state.state === "failed") {
				this.handleDown();
			}
			if (state.state === "running" && this.root) void this.ensureStarted(this.root, this.folders).catch(() => {});
		});
	}

	private starting = false;
	private startKey = "";

	private folderKey(root: string, folders: readonly { path: string; name: string }[]) {
		return `${root}\0${folders.map((f) => `${f.path}\t${f.name}`).join("\0")}`;
	}

	private abortScratchWaiters() {
		for (const resolve of this.scratchWaiters.values()) resolve(null);
		this.scratchWaiters.clear();
	}

	private clearLspDiagnostics() {
		clearOwnerDiagnostics(LSP_MARKER_OWNER);
	}

	private resetVersions() {
		for (const uri of this.versions.keys()) this.versions.set(uri, 0);
	}

	/** Monotonic session generation bumped on every start, restart, stop, failure, or workspace reset (C3-5). */
	get currentEpoch(): number {
		return this.epoch;
	}

	private handleDown() {
		this.epoch++;
		this.starting = false;
		this.startKey = "";
		this.readyFlag = false;
		this.server = null;
		this.capabilities = {};
		setLspReadyEpoch(0);
		this.initialized = null;
		this.resetVersions();
		this.client.rejectAll();
		this.abortScratchWaiters();
		this.clearLspDiagnostics();
		// The next server is asked afresh.
		this.symbolAnswers.clear();
		formatFailures.clear();
	}

	/** Clears session state and LSP diagnostics (e.g. when switching or closing a workspace). */
	reset(): void {
		this.root = "";
		this.folders = [];
		this.server = null;
		this.capabilities = {};
		this.handleDown();
	}

	private normalizeFolders(root: string, folders?: readonly { path: string; name?: string }[]): { path: string; name: string }[] {
		const raw = folders?.length
			? folders.map((f) => ({ path: f.path, name: f.name?.trim() || baseName(f.path) }))
			: [{ path: root, name: baseName(root) }];
		// Place the Primary folder (`root`) first so `workspaceFolders[0].uri === rootUri`.
		const primaryIdx = raw.findIndex((f) => f.path === root);
		if (primaryIdx > 0) {
			const [primary] = raw.splice(primaryIdx, 1);
			raw.unshift(primary!);
		}
		return raw;
	}

	/** Records the open workspace root and folders so a server that starts or recovers later initializes cleanly. */
	setRoot(root: string, folders?: readonly { path: string; name?: string }[]): void {
		this.root = root;
		const resolved = folders ?? (root ? this.workspaceFoldersFor?.(root) : undefined);
		this.folders = root ? this.normalizeFolders(root, resolved) : [];
	}

	/** Starts LSP initialization for the current process if not already ready or in flight for this root and folders (B2). */
	ensureStarted(root: string, folders?: readonly { path: string; name?: string }[]) {
		const resolved = folders ?? this.workspaceFoldersFor?.(root) ?? (this.folders.length ? this.folders : undefined);
		const normalized = this.normalizeFolders(root, resolved);
		const key = this.folderKey(root, normalized);
		if (this.initialized && this.startKey === key && (this.readyFlag || this.starting)) {
			return this.initialized;
		}
		return this.start(root, normalized);
	}

	start(root: string, folders?: readonly { path: string; name?: string }[]) {
		this.root = root;
		const resolved = folders ?? this.workspaceFoldersFor?.(root) ?? (this.folders.length ? this.folders : undefined);
		const normalized = this.normalizeFolders(root, resolved);
		const key = this.folderKey(root, normalized);
		if (this.starting && this.initialized && this.startKey === key) {
			return this.initialized;
		}
		this.folders = normalized;
		this.startKey = key;
		this.starting = true;
		const workspaceFolders = this.folders.map((f) => ({ uri: monaco.Uri.file(f.path).toString(), name: f.name }));
		const myEpoch = ++this.epoch;
		this.readyFlag = false;
		this.styleSent = this.rootStyle();
		this.resetVersions();
		this.initialized = (async () => {
			try {
				const result = await this.client.request("initialize", {
					processId: null,
					initializationOptions: { ssl: this.styleSent },
					rootUri: monaco.Uri.file(root).toString(),
					workspaceFolders,
					capabilities: {
						textDocument: {
							synchronization: { didSave: true },
							documentSymbol: { hierarchicalDocumentSymbolSupport: true },
							// `contextSupport`: each request says what set it off (`completionContext`), which the server answers by.
							completion: { contextSupport: true, completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"] } },
							hover: { contentFormat: ["markdown", "plaintext"] },
							signatureHelp: { signatureInformation: { documentationFormat: ["markdown", "plaintext"] } },
							rename: { prepareSupport: true },
							codeAction: {
								codeActionLiteralSupport: {
									codeActionKind: { valueSet: ["quickfix", "source.fixAll"] },
								},
								isPreferredSupport: true,
							},
							documentHighlight: {},
							selectionRange: {},
							publishDiagnostics: { relatedInformation: false },
							foldingRange: { lineFoldingOnly: true },
							semanticTokens: { requests: { full: true }, tokenTypes: LEGEND.tokenTypes, tokenModifiers: LEGEND.tokenModifiers, formats: ["relative"] },
						},
						workspace: { workspaceFolders: true, configuration: true, inlayHint: { refreshSupport: true } },
					},
				});
				if (this.epoch !== myEpoch) return;
				this.starting = false;
				this.server = result?.serverInfo ?? null;
				this.capabilities = result?.capabilities ?? {};
				this.client.notify("initialized", {});
				this.readyFlag = true;
				setLspReadyEpoch(myEpoch);
				if (this.server) {
					this.onLog(`Initialized ${this.server.name}${this.server.version ? ` ${this.server.version}` : ""} for ${baseName(root)}.`, "info");
				}
				for (const model of monaco.editor.getModels()) {
					const uri = model.uri.toString();
					if (this.tracked.has(uri) && !this.versions.get(uri) && !model.isDisposed() && readByServer(model)) this.open(model);
				}
				refreshSemanticTokens();
				for (const listener of this.readyListeners) listener();
			} catch (err) {
				if (this.epoch === myEpoch) {
					this.starting = false;
					this.readyFlag = false;
					this.initialized = null;
				}
				throw err;
			}
		})();
		return this.initialized;
	}

	private readyListeners = new Set<() => void>();
	/** Told each time the server has started and been given the open documents: what was asked of it before can be asked again. */
	onReady(listener: () => void): () => void {
		this.readyListeners.add(listener);
		return () => void this.readyListeners.delete(listener);
	}

	/** Whether a model is one the server is told of, in the language mode it is in now (`readByServer`). */
	reads(model: monaco.editor.ITextModel): boolean {
		return readByServer(model) && isServed(model);
	}

	/**
	 * Whether the server offers a custom request: starlims-lsp lists them as
	 * `experimental.ssl.<name>: <shape version>` (its docs/features/custom-requests.md).
	 * Shape version 1 is the one SSL Studio reads.
	 */
	supports(method: string): boolean {
		lspReadyEpoch();
		const name = method.replace(/^ssl\//, "");
		const version = this.capabilities.experimental?.ssl?.[name];
		return version === 1;
	}

	/** Whether the connected server advertises `textDocument/codeAction`. */
	supportsCodeActions(): boolean {
		lspReadyEpoch();
		return hasCodeActionCapability(this.capabilities);
	}

	/** Whether the connected server advertises `source.fixAll` code actions. */
	supportsFixAll(): boolean {
		lspReadyEpoch();
		return hasFixAllCapability(this.capabilities);
	}

	/** Whether the connected server advertises `textDocument/documentHighlight`. */
	supportsDocumentHighlight(): boolean {
		lspReadyEpoch();
		return hasDocumentHighlightCapability(this.capabilities);
	}

	/** Whether the connected server advertises `textDocument/selectionRange`. */
	supportsSelectionRange(): boolean {
		lspReadyEpoch();
		return hasSelectionRangeCapability(this.capabilities);
	}

	/**
	 * Fetches atomic non-overlapping preferred `source.fixAll` edits for an open SSL model.
	 * Returns `cancelled: true` if the model changed/disposed or the LSP session restarted mid-flight.
	 */
	async fixAllEdits(model: monaco.editor.ITextModel): Promise<{ edits: { range: Range; newText: string }[]; fixedCount: number; cancelled?: boolean }> {
		await this.ready();
		if (model.isDisposed()) {
			return { edits: [], fixedCount: 0, cancelled: true };
		}
		const uri = model.uri.toString();
		const version = model.getVersionId();
		const myEpoch = this.epoch;
		const lastLine = Math.max(1, model.getLineCount());
		const wholeRange = toLspRange(new monaco.Range(1, 1, lastLine, model.getLineMaxColumn(lastLine)));
		const raw = await this.request("textDocument/codeAction", {
			textDocument: { uri },
			range: wholeRange,
			context: { diagnostics: [], only: ["source.fixAll"] },
		});
		if (model.isDisposed() || model.getVersionId() !== version || this.epoch !== myEpoch) {
			return { edits: [], fixedCount: 0, cancelled: true };
		}
		return pickSourceFixAllResult(raw, uri);
	}

	/**
	 * Runs `source.fixAll` against scratch SSL text (not in an open editor tab, e.g. ReviewView)
	 * and returns the updated text and fixed diagnostic count. Zero LLM tokens.
	 */
	async scratchFixAll(text: string, name = "text.ssl"): Promise<{ text: string; fixedCount: number }> {
		await this.ready();
		const myEpoch = this.epoch;
		const given = text;
		let count = 0;
		const ending = (SCRATCH_EXT.exec(name)?.[1] ?? ".ssl").toLowerCase();
		const uri = monaco.Uri.file(`${this.scratchRoot}/.ssl-studio/fixall-${++this.scratchCount}${ending}`).toString();
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		try {
			// Asked again while it finds more: of two fixes that touch, the server makes one at a time, and one can
			// bring out another. The limit is for fixes that would undo each other.
			for (let pass = 1; pass <= FIX_ALL_PASSES; pass++) {
				const lines = text.split("\n");
				const lastLineIdx = Math.max(0, lines.length - 1);
				const lastLineLen = (lines[lastLineIdx] ?? "").replace(/\r$/, "").length;
				const raw = await this.client.request("textDocument/codeAction", {
					textDocument: { uri },
					range: { start: { line: 0, character: 0 }, end: { line: lastLineIdx, character: lastLineLen } },
					context: { diagnostics: [], only: ["source.fixAll"] },
				});
				if (this.epoch !== myEpoch || !this.readyFlag) {
					return { text: given, fixedCount: 0 };
				}
				const { edits, fixedCount } = pickSourceFixAllResult(raw, uri);
				const next = edits.length ? applyTextEdits(text, edits) : text;
				if (next === text) break;
				count += Math.max(1, fixedCount);
				text = next;
				this.client.notify("textDocument/didChange", { textDocument: { uri, version: pass + 1 }, contentChanges: [{ text }] });
			}
			return { text, fixedCount: text === given ? 0 : count };
		} finally {
			if (this.epoch === myEpoch && this.readyFlag) {
				this.client.notify("textDocument/didClose", { textDocument: { uri } });
			}
		}
	}

	/** The server's semantic tokens in Monaco's form; null while the server offers none yet. */
	async semanticTokens(model: monaco.editor.ITextModel) {
		await this.ready();
		const legend = this.capabilities.semanticTokensProvider?.legend;
		if (!legend) return null;
		const result = await this.request("textDocument/semanticTokens/full", { textDocument: { uri: model.uri.toString() } });
		if (!result || typeof result !== "object") return null;
		if (result.data !== undefined && !Array.isArray(result.data)) return null;
		return translateTokens(result.data ?? [], legend);
	}

	/**
	 * Where an open document's comments, strings and keywords are, as the server's lexer reads them
	 * (`ssl/lexicalTokens`). Null while the server offers nothing yet, for a document it
	 * does not hold, and for one that changed while it was asked: the ranges would be of another text.
	 */
	async lexicalTokens(model: monaco.editor.ITextModel): Promise<LexToken[] | null> {
		await this.ready();
		if (!this.supports("ssl/lexicalTokens")) return null;
		const uri = model.uri.toString();
		if (!((this.versions.get(uri) ?? 0) > 0)) return null;
		const result = await this.request("ssl/lexicalTokens", { textDocument: { uri } });
		if (!result || typeof result !== "object" || result.version !== this.versions.get(uri)) return null;
		if (result.tokens === undefined) return [];
		return sanitizeLexTokens(result.tokens);
	}

	/** The server's semantic tokens by name, for asking what kind of name a word is. Null as for `lexicalTokens`. */
	async nameTokens(model: monaco.editor.ITextModel): Promise<NameToken[] | null> {
		await this.ready();
		const legend = this.capabilities.semanticTokensProvider?.legend;
		if (!legend) return null;
		const uri = model.uri.toString();
		const sent = this.versions.get(uri) ?? 0;
		if (!(sent > 0)) return null;
		const result = await this.request("textDocument/semanticTokens/full", { textDocument: { uri } });
		if (!result || typeof result !== "object" || sent !== this.versions.get(uri)) return null;
		if (result.data === undefined) return [];
		if (!Array.isArray(result.data)) return null;
		return decodeNameTokens(result.data, legend);
	}

	/**
	 * The lexical tokens of text that is not in any editor. `name` is the file's own name: the server tells a script
	 * from a data source by it, and reads an SQL data source as no SSL at all.
	 */
	async scratchLexical(text: string, name = "text.ssl"): Promise<LexToken[] | null> {
		await this.ready();
		if (!this.supports("ssl/lexicalTokens")) return null;
		const myEpoch = this.epoch;
		const ending = (SCRATCH_EXT.exec(name)?.[1] ?? ".ssl").toLowerCase();
		const uri = monaco.Uri.file(`${this.scratchRoot}/.ssl-studio/lexical-${++this.scratchCount}${ending}`).toString();
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		try {
			const res = await this.client.request("ssl/lexicalTokens", { textDocument: { uri } });
			const raw = res && typeof res === "object" ? res.tokens : null;
			return Array.isArray(raw) ? sanitizeLexTokens(raw) : null;
		} finally {
			if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}

	/** Sends a changed style profile; the server re-checks open documents. */
	configure() {
		if (!this.readyFlag) return;
		this.styleSent = this.rootStyle();
		this.client.notify("workspace/didChangeConfiguration", { settings: { ssl: this.styleSent } });
		setStyleEpoch((n) => n + 1);
	}

	/** The settings the server was started with, or last sent: they hold wherever `styleOf` has no other answer. */
	private styleSent: Record<string, unknown> = {};

	/** The primary folder's, and not the active file's: with one folder no answer of `styleOf` is ever needed. */
	private rootStyle(): Record<string, unknown> {
		return wholeStyle(this.sslSettingsForUri && this.root ? this.sslSettingsForUri(monaco.Uri.file(this.root).toString()) : this.sslSettings());
	}

	/**
	 * The settings of one folder, or of a document outside every folder, for the server that asks. The whole of them:
	 * what an answer leaves out, the server takes from those it was sent. And none where they are the same: what is
	 * sent holds for the very next request, and an answer only from some moment after it, so that a format asked for
	 * right after a change of style came out in the old one.
	 */
	private styleOf(uri?: string): Record<string, unknown> | null {
		const own = wholeStyle(this.sslSettingsForUri ? this.sslSettingsForUri(uri) : this.sslSettings());
		return JSON.stringify(own) === JSON.stringify(this.styleSent) ? null : own;
	}

	/** Where text that is in no file is said to be. */
	private get scratchRoot(): string {
		return this.scratchFolder() || this.root;
	}

	private scratchWaiters = new Map<string, (diagnostics: any[] | null) => void>();
	private scratchCount = 0;
	/** How long the server has to say something of a text, in milliseconds. */
	private answersWithin = 8000;

	/**
	 * Diagnostics and symbols for text that is not in any editor (a proposed change).
	 * `timedOut` says the server published nothing in time: `diagnostics` is then
	 * empty because nothing is known, not because nothing was found, and must not
	 * be read as a pass.
	 */
	async analyze(text: string, name = "text.ssl"): Promise<{ diagnostics: { code?: string; severity: number; message: string; line: number }[]; symbols: monaco.languages.DocumentSymbol[]; timedOut: boolean }> {
		await this.ready();
		const myEpoch = this.epoch;
		const ending = (SCRATCH_EXT.exec(name)?.[1] ?? ".ssl").toLowerCase();
		const uri = monaco.Uri.file(`${this.scratchRoot}/.ssl-studio/scratch-${++this.scratchCount}${ending}`).toString();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const published = new Promise<any[] | null>((resolve) => {
			this.scratchWaiters.set(uri, resolve);
			timer = setTimeout(() => resolve(null), this.answersWithin);
		});
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		try {
			const answer = await published;
			clearTimeout(timer);
			if (this.epoch !== myEpoch || !this.readyFlag) {
				return { diagnostics: [], symbols: [], timedOut: true };
			}
			// One that has said nothing until now is not asked for more: without an answer to that the whole would never end.
			if (!answer) return { diagnostics: [], symbols: [], timedOut: true };
			const symbols = ((await this.client.request("textDocument/documentSymbol", { textDocument: { uri } })) ?? []).map(function convert(s: any): monaco.languages.DocumentSymbol {
				return { name: s.name, detail: s.detail ?? "", kind: s.kind - 1, tags: [], range: toRange(s.range ?? s.location.range), selectionRange: toRange(s.selectionRange ?? s.range ?? s.location.range), children: (s.children ?? []).map(convert) };
			});
			if (this.epoch !== myEpoch || !this.readyFlag) {
				return { diagnostics: [], symbols: [], timedOut: true };
			}
			return {
				diagnostics: answer.map((d) => ({ code: d.code == null ? undefined : String(typeof d.code === "object" ? d.code.value : d.code), severity: d.severity ?? 1, message: d.message, line: d.range.start.line + 1 })),
				symbols,
				timedOut: false,
			};
		} finally {
			clearTimeout(timer);
			this.scratchWaiters.delete(uri);
			if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}

	/**
	 * What the server has published for a file that is open in an editor, as its text is now. Of text that is in no file
	 * (`analyze`) it does not say which calls name nothing in the project, since that text is no part of the project. The
	 * server reads what it is sent in order, so an answer to a question says that the text before it was checked.
	 */
	async findingsNow(model: monaco.editor.ITextModel): Promise<Diagnostic[] | null> {
		if (!this.hasOpen(model)) return null;
		const uri = model.uri.toString();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const answered = await Promise.race([
			this.request("textDocument/documentSymbol", { textDocument: { uri } }).then(() => true, () => false),
			new Promise<false>((resolve) => void (timer = setTimeout(() => resolve(false), 8000))),
		]);
		clearTimeout(timer);
		return answered ? [...(diagnosticsByOwner.get(uri)?.get(LSP_MARKER_OWNER) ?? [])] : null;
	}

	/**
	 * Calls in text not in any editor, named by the procedure that makes them. The server reads an open document from its buffer.
	 * `file` is the script that the text is meant for: with it each call says where it goes, as `scriptCalls` will say of that script.
	 */
	async scratchCalls(text: string, file?: string): Promise<{ from: string; target: string; resolved: boolean; line?: number; to?: { script: string; procedure?: string } }[]> {
		await this.ready();
		if (!this.supports("ssl/callGraph")) return [];
		const myEpoch = this.epoch;
		const parsedUri = monaco.Uri.file(`${this.scratchRoot}/.ssl-studio/calls-${++this.scratchCount}.ssl`);
		const uri = parsedUri.toString();
		const fsPath = parsedUri.fsPath;
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		try {
			const graph = await this.client.request("ssl/callGraph", { textDocument: { uri } });
			const names = new Map<string, string>((graph?.nodes ?? []).map((n: any) => [n.id, n.name]));
			const matchesUri = (other?: string) => {
				if (!other) return false;
				const parsed = monaco.Uri.parse(other);
				return parsed.toString() === uri || parsed.fsPath === fsPath;
			};
			/** What goes to the text itself goes to the script that it is meant for. */
			const placeOf = (id: string) => {
				const place = callPlace(id, names);
				return place.script === fsPath ? { ...place, script: file! } : place;
			};
			return (graph?.edges ?? [])
				.filter((e: any) => matchesUri(e.location?.uri))
				.map((e: any) => ({ from: names.get(e.from) ?? e.from, target: e.target, resolved: Boolean(e.resolved), line: e.location.range.start.line + 1, ...(file && e.resolved && e.to ? { to: placeOf(e.to) } : {}) }));
		} finally {
			if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}

	/**
	 * A file changed outside the editor. The server re-reads it, so what it knows across files stays true. That of an open
	 * script it reads only when it hears that it is saved: until then the callers of one whose file was away are not known.
	 */
	fileChanged(path: string, exists: boolean) {
		if (!this.readyFlag) return;
		const uri = monaco.Uri.file(path).toString();
		this.client.notify("workspace/didChangeWatchedFiles", { changes: [{ uri, type: exists ? 2 : 3 }] });
		if (exists && (this.versions.get(uri) ?? 0) > 0) this.client.notify("textDocument/didSave", { textDocument: { uri } });
	}

	/** A folder came, went or got another name, or another one stands in its place: the server forgets what was in it, and reads what is there now. */
	folderMoved(path: string, here: boolean) {
		if (!this.readyFlag) return;
		const uri = monaco.Uri.file(path).toString();
		this.client.notify("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 3 }, ...(here ? [{ uri, type: 1 }] : [])] });
	}

	/** The server's syntax tree for text not in any editor. */
	async scratchTree(text: string): Promise<any[]> {
		await this.ready();
		if (!this.supports("ssl/syntaxTree")) return [];
		const myEpoch = this.epoch;
		const uri = monaco.Uri.file(`${this.scratchRoot}/.ssl-studio/tree-${++this.scratchCount}.ssl`).toString();
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		try {
			return (await this.client.request("ssl/syntaxTree", { textDocument: { uri } }))?.nodes ?? [];
		} finally {
			if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}

	/** Where the statement stands that makes a script a class and names it. Null for any other script. A region holds what stands in it. */
	async classStatement(text: string): Promise<{ start: { line: number; character: number }; end: { line: number; character: number } } | null> {
		const among = (nodes: readonly any[]): any => {
			for (const node of nodes) {
				if (node.kind === "statement" && String(node.keyword).toUpperCase() === "CLASS") return node.range;
				const inside = among(node.children ?? []);
				if (inside) return inside;
			}
			return null;
		};
		return among(await this.scratchTree(text));
	}

	/** Standard LSP document symbols for text not in any editor, without waiting for diagnostics. */
	async scratchSymbols(text: string): Promise<monaco.languages.DocumentSymbol[]> {
		await this.ready();
		const myEpoch = this.epoch;
		const uri = monaco.Uri.file(`${this.scratchRoot}/.ssl-studio/sym-${++this.scratchCount}.ssl`).toString();
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		try {
			const convert = (s: any): monaco.languages.DocumentSymbol => ({
				name: s.name,
				detail: s.detail ?? "",
				kind: s.kind - 1,
				tags: [],
				range: toRange(s.range ?? s.location.range),
				selectionRange: toRange(s.selectionRange ?? s.range ?? s.location.range),
				children: (s.children ?? []).map(convert),
			});
			return ((await this.client.request("textDocument/documentSymbol", { textDocument: { uri } })) ?? []).map(convert);
		} finally {
			if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}

	/**
	 * One script's procedures and the calls they make: from its buffer if it is open, else the index. Null while it cannot be known.
	 * `to` is where a call goes that the server has found: `oGauge:Read` does not say whose `Read` it is.
	 */
	async scriptCalls(uri: string): Promise<{ name: string; procedures: { name: string; line: number }[]; edges: { from: string; target: string; resolved: boolean; to?: { script: string; procedure?: string } }[] } | null> {
		await this.ready();
		if (!this.supports("ssl/callGraph")) return null;
		const graph = await this.client.request("ssl/callGraph", { textDocument: { uri } });
		if (graph?.indexing) return null;
		const path = monaco.Uri.parse(uri).fsPath;
		const here = (other?: string) => Boolean(other) && monaco.Uri.parse(other!).fsPath === path;
		const nodes: any[] = graph?.nodes ?? [];
		const names = new Map<string, string>(nodes.map((n) => [n.id, n.name]));
		return {
			name: nodes.find((n) => n.kind === "script" && here(n.location?.uri))?.name ?? "",
			procedures: nodes.filter((n) => n.kind === "procedure" && here(n.location?.uri)).map((n) => ({ name: n.name, line: n.location.range.start.line + 1 })),
			edges: (graph?.edges ?? []).filter((e: any) => here(e.location?.uri)).map((e: any) => ({ from: names.get(e.from) ?? e.from, target: e.target, resolved: Boolean(e.resolved), ...(e.resolved && e.to ? { to: callPlace(e.to, names) } : {}) })),
		};
	}

	/**
	 * The formatter's output for text not in any editor. `name` is the name of the file the text is of, where it
	 * is of one: the server tells a script from a data source by it (as for `scratchLexical`), and leaves an SQL
	 * data source as it is.
	 */
	async formatText(text: string, options: { tabSize: number; insertSpaces: boolean }, name = "text.ssl", folderRoot?: string): Promise<string> {
		await this.ready();
		const myEpoch = this.epoch;
		const ending = (SCRATCH_EXT.exec(name)?.[1] ?? ".ssl").toLowerCase();
		const baseRoot = folderRoot || this.scratchRoot;
		const uri = monaco.Uri.file(`${baseRoot}/.ssl-studio/format-${++this.scratchCount}${ending}`).toString();
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		try {
			const edits = ((await this.client.request("textDocument/formatting", { textDocument: { uri }, options })) ?? []) as { range: Range; newText: string }[];
			return applyTextEdits(text, edits);
		} finally {
			if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}

	/**
	 * Text that is in no file, laid out now and again whenever other settings hold for it. The server asks for the
	 * settings of a folder after it heard that something changed, and has them a while later. It then checks what is open
	 * there anew, and that is the word for it: the text stays open until what this returns is called.
	 */
	keepFormatted(text: string, options: () => { tabSize: number; insertSpaces: boolean }, folder: string, show: (formatted: string, error: string) => void): () => void {
		let ended = false;
		let close = () => {};
		void (async () => {
			await this.ready();
			if (ended) return;
			const myEpoch = this.epoch;
			const uri = monaco.Uri.file(`${folder}/.ssl-studio/format-${++this.scratchCount}.ssl`).toString();
			close = () => {
				this.scratchWaiters.delete(uri);
				if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
			};
			let asked = 0;
			this.scratchWaiters.set(uri, (checked) => {
				// The server has ended. The next one is asked by whoever sees it run.
				if (!checked) return;
				const mine = ++asked;
				this.client.request("textDocument/formatting", { textDocument: { uri }, options: options() }).then(
					(edits) => void (mine === asked && !ended && show(applyTextEdits(text, edits ?? []), "")),
					(e) => void (mine === asked && !ended && show("", String(e?.message ?? e))),
				);
			});
			this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text } });
		})().catch((e) => void (!ended && show("", String(e?.message ?? e))));
		return () => {
			ended = true;
			close();
		};
	}

	/**
	 * What the server's keywords do to a block (shared/blockIndent.ts): each one it offers is put to its formatter and to
	 * its checks. Some hundred short questions, asked of each server once, however many editors want to know.
	 */
	blockWords(): Promise<BlockWords> {
		if (this.words?.epoch === this.epoch) return this.words.asked;
		const mine = { epoch: this.epoch, asked: this.askBlockWords() };
		this.words = mine;
		mine.asked.catch(() => {
			if (this.words === mine) this.words = null;
		});
		return mine.asked;
	}
	private words: { epoch: number; asked: Promise<BlockWords> } | null = null;

	private async askBlockWords(): Promise<BlockWords> {
		await this.ready();
		const myEpoch = this.epoch;
		const uri = monaco.Uri.file(`${this.scratchRoot}/.ssl-studio/keywords-${++this.scratchCount}.ssl`).toString();
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text: ":" } });
		let words: string[];
		try {
			words = keywordsOffered(await this.client.request("textDocument/completion", { textDocument: { uri }, position: { line: 0, character: 1 } }));
		} finally {
			if (this.epoch === myEpoch && this.readyFlag) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		}
		const format = (text: string) => this.formatText(text, { tabSize: 4, insertSpaces: false });
		const under = await Promise.all(words.map((word) => format(underQuestion(word))));
		const opener = words.find((_, i) => newLineIndent(under[i]!));
		if (!opener) return NO_BLOCK_WORDS;
		const [out, found] = await Promise.all([
			Promise.all(words.map((word) => format(outQuestion(word, opener)))),
			Promise.all(
				words.map(async (word) => {
					const { diagnostics, timedOut } = await this.analyze(checksQuestion(word));
					// An answer that did not come says nothing of the word: taken as "no error", it was kept until the next start.
					if (timedOut) throw new Error("the checks did not answer");
					return diagnostics;
				}),
			),
		]);
		return blockWords(words.map((word, i) => ({ word, under: under[i]!, out: out[i]!, found: found[i]! })));
	}

	/** As `lspAnswering`, read now: for work that is not drawn (a save deciding how long to wait). */
	get answering(): boolean {
		return this.client.answering;
	}

	/** Which silence this is, counted from one: what is said once for a silence remembers the number it was said at. */
	get silences(): number {
		return this.client.silences;
	}

	/**
	 * A caller that would wait no longer for what it asked says so here (a save waits two seconds, less than the
	 * session does). If the server has in fact answered nothing since, it counts as not answering from now, so that
	 * what gave up and what is shown agree.
	 */
	unanswered() {
		this.client.noAnswer();
	}

	/** Waits until the language server has finished initializing. */
	waitReady(): Promise<void> {
		return this.ready().then(() => {});
	}

	private async ready() {
		const init = this.initialized;
		if (!init) throw new Error("language server not running");
		await init;
		if (!this.readyFlag) throw new Error("language server not running");
	}

	/** True when the language server currently holds an open copy of `model` (`didOpen` sent). */
	hasOpen(model: monaco.editor.ITextModel): boolean {
		return (this.versions.get(model.uri.toString()) ?? 0) > 0;
	}

	private open(model: monaco.editor.ITextModel) {
		const uri = model.uri.toString();
		this.versions.set(uri, 1);
		this.client.notify("textDocument/didOpen", { textDocument: { uri, languageId: "ssl", version: 1, text: model.getValue() } });
		setLspDocOpenEpoch((n) => n + 1);
	}

	/** Keeps the server's copy of an SSL model in step with the editor. */
	track(model: monaco.editor.ITextModel) {
		if (!readByServer(model) || !isServed(model)) return;
		const uri = model.uri.toString();
		if (this.tracked.has(uri)) return;
		this.versions.set(uri, 0);
		this.initialized
			?.then(() => {
				if (this.readyFlag && this.tracked.has(uri) && !this.versions.get(uri) && !model.isDisposed() && readByServer(model)) {
					this.open(model);
				}
			})
			.catch(() => {});
		const changes = model.onDidChangeContent((event) => {
			const current = this.versions.get(uri) ?? 0;
			if (!this.readyFlag || current <= 0) return;
			const version = current + 1;
			this.versions.set(uri, version);
			this.client.notify("textDocument/didChange", {
				textDocument: { uri, version },
				contentChanges: event.changes.map((c) => ({ range: toLspRange(c.range), rangeLength: c.rangeLength, text: c.text })),
			});
		});
		const disposeSub = model.onWillDispose(() => this.untrack(model));
		this.tracked.set(uri, () => {
			changes.dispose();
			disposeSub.dispose();
		});
	}

	/** Stops tracking a model when its language mode switches away from SSL or it is disposed. */
	untrack(model: monaco.editor.ITextModel) {
		if (!model?.uri) return;
		const uri = model.uri.toString();
		const stop = this.tracked.get(uri);
		if (!stop) return;
		this.tracked.delete(uri);
		stop();
		const hadOpen = (this.versions.get(uri) ?? 0) > 0;
		this.versions.delete(uri);
		this.symbolAnswers.delete(uri);
		formatFailures.delete(uri);
		if (this.readyFlag && hadOpen) this.client.notify("textDocument/didClose", { textDocument: { uri } });
		setOwnerDiagnostics(uri, LSP_MARKER_OWNER, null);
		if (!model.isDisposed()) monaco.editor.setModelMarkers(model, LSP_MARKER_OWNER, []);
	}

	saved(model: monaco.editor.ITextModel) {
		const uri = model.uri.toString();
		if (this.readyFlag && (this.versions.get(uri) ?? 0) > 0) this.client.notify("textDocument/didSave", { textDocument: { uri } });
	}

	private publish(params: { uri: string; diagnostics: any[] }) {
		if (typeof params?.uri !== "string" || !Array.isArray(params?.diagnostics)) return;
		const parsedUri = monaco.Uri.parse(params.uri);
		const uri = parsedUri.toString();
		// Scratch documents (Reference panel, agent checks) are not the user's files.
		if (isScratchUri(params.uri) || isScratchUri(uri)) {
			this.scratchWaiters.get(uri)?.(params.diagnostics);
			return;
		}
		// Reject non-file/untitled schemes and `.git` metadata paths from surfacing in Problems.
		if (!isAllowedDocumentUri(uri) || isGitDocumentUri(params.uri) || isGitDocumentUri(uri)) return;
		// A document the server was told is closed: what it found in the edit just before the close comes after it,
		// and was put back into Problems for a file no longer open, where nothing took it out again.
		if (!this.tracked.has(uri) && !this.versions.has(uri)) return;
		const model = monaco.editor.getModel(parsedUri);
		const list = params.diagnostics.map((d) => fromServer(uri, d));
		setOwnerDiagnostics(uri, LSP_MARKER_OWNER, list);
		if (model && !model.isDisposed())
			monaco.editor.setModelMarkers(
				model,
				LSP_MARKER_OWNER,
				list.map((d) => ({
					startLineNumber: d.line,
					startColumn: d.column,
					endLineNumber: d.endLine,
					endColumn: d.endColumn,
					message: d.message,
					code: d.code,
					severity: markerSeverity[d.severity] ?? monaco.MarkerSeverity.Error,
					source: d.source,
				})),
			);
	}

	async request<T = any>(method: string, params: unknown): Promise<T> {
		await this.ready();
		return this.client.request<T>(method, params);
	}

	/** What the server says while a rename is asked for. Null at any other time. */
	private saidOfRename: string[] | null = null;

	/** A rename's edits, and what the server said of it, which it says before it answers. */
	async rename(params: object): Promise<{ edit: any; said: readonly string[] }> {
		const said: string[] = (this.saidOfRename = []);
		try {
			return { edit: await this.request("textDocument/rename", params), said };
		} finally {
			if (this.saidOfRename === said) this.saidOfRename = null;
		}
	}

	/** The server's last answer for a document's symbols, by the document and its version. */
	private symbolAnswers = new Map<string, { model: monaco.editor.ITextModel; version: number; answer: Promise<any[]> }>();

	/**
	 * A document's symbols. Several ask for them at each change (the outline, the sticky lines at the top of the
	 * editor, the breadcrumbs, the hovers): the server is asked once for each version of the document, and each asker
	 * is given its own copy.
	 */
	async documentSymbols(model: monaco.editor.ITextModel): Promise<monaco.languages.DocumentSymbol[]> {
		const convert = (s: any): monaco.languages.DocumentSymbol => ({
			name: s.name,
			detail: s.detail ?? "",
			kind: s.kind - 1,
			tags: [],
			range: toRange(s.range ?? s.location.range),
			selectionRange: toRange(s.selectionRange ?? s.location.range),
			children: (s.children ?? []).map(convert),
		});
		return (await this.documentSymbolAnswer(model)).map(convert);
	}

	/**
	 * Where the name is of the procedure whose statement is on a line (from 1), by the document's symbols.
	 * The call graph points at a procedure by its line alone; from column 1 there is nothing to rename, and no callers are found.
	 */
	async nameOnLine(model: monaco.editor.ITextModel, line: number): Promise<monaco.IRange | null> {
		const find = (symbols: any[]): any => {
			for (const symbol of symbols) {
				if (NAMED_KINDS.has(symbol.kind) && symbol.selectionRange?.start.line === line - 1) return symbol;
				const inside = find(symbol.children ?? []);
				if (inside) return inside;
			}
		};
		const found = find(await this.documentSymbolAnswer(model));
		return found ? toRange(found.selectionRange) : null;
	}

	/** The server's own answer for a document's symbols, asked once for each version of it. */
	private documentSymbolAnswer(model: monaco.editor.ITextModel): Promise<any[]> {
		const uri = model.uri.toString();
		const version = model.getVersionId();
		const kept = this.symbolAnswers.get(uri);
		if (kept && kept.model === model && kept.version === version) return kept.answer;
		const asked = this.request("textDocument/documentSymbol", { textDocument: { uri } }).then((list) => (list ?? []) as any[]);
		this.symbolAnswers.set(uri, { model, version, answer: asked });
		// A failure is not kept: the next asker asks again.
		asked.catch(() => this.symbolAnswers.get(uri)?.answer === asked && this.symbolAnswers.delete(uri));
		return asked;
	}

	async workspaceSymbols(query: string) {
		return (await this.workspaceSymbolAnswer(query)).list;
	}

	/** The server's answer to a symbol search; `capped` where it stopped at `WORKSPACE_SYMBOL_CAP`. */
	async workspaceSymbolAnswer(query: string) {
		const found = ((await this.request("workspace/symbol", { query })) ?? []) as WorkspaceSymbol[];
		// The copies the app has the server read for a moment (a format, an indent, a check) are not the user's files:
		// one open while the list was asked for came back in it.
		const list = found.filter((symbol) => isSafeDiagnosticUri(symbol.location?.uri ?? ""));
		return { list, capped: found.length >= WORKSPACE_SYMBOL_CAP };
	}

	/**
	 * The procedures a loose match ("awd" for AddWorkingDays) may be made over, with the server's answer for nothing
	 * typed (`all`). The server matches a part of a name only, and stops at `WORKSPACE_SYMBOL_CAP` symbols taken in no
	 * set order, those of the open documents included. Under the cap its answer for nothing typed is every procedure
	 * of the workspace. At the cap a loose match over it found some copies of a name and missed others from one search
	 * to the next, so the open documents' own symbol lists are used instead, and the files not open are left out.
	 */
	async looseSymbols(): Promise<{ all: WorkspaceSymbol[]; loose: WorkspaceSymbol[]; capped: boolean }> {
		const { list: all, capped } = await this.workspaceSymbolAnswer("");
		if (!capped) return { all, loose: all, capped };
		const loose: WorkspaceSymbol[] = [];
		const collect = (uri: string, symbols: any[]) => {
			for (const symbol of symbols ?? []) {
				if (symbol.kind === 12 || symbol.kind === 6) loose.push({ name: symbol.name, kind: symbol.kind, location: { uri, range: symbol.selectionRange ?? symbol.range } });
				else collect(uri, symbol.children);
			}
		};
		const open = [...this.versions.keys()].filter((uri) => !isScratchUri(uri));
		await Promise.all(
			open.map(async (uri) => {
				const model = monaco.editor.getModel(monaco.Uri.parse(uri));
				if (!model || model.isDisposed()) return;
				collect(uri, await this.documentSymbolAnswer(model).catch(() => []));
			}),
		);
		return { all, loose, capped };
	}

	/**
	 * The edits that leave the given line ranges (0-based, inclusive) as a format of the whole document would leave
	 * them, and touch nothing else. The document is formatted as "Format document" formats it, and the lines of the
	 * ranges are taken from the answer (`formattedParts`), as the smallest edits that make the change.
	 *
	 * A range format is not the same: the server leaves out of it what it does to a whole document only. Null where
	 * the two texts cannot be set side by side; the caller then has the range format to fall back on.
	 */
	async formatRangesAsDocument(model: monaco.editor.ITextModel, ranges: [number, number][], options: monaco.languages.FormattingOptions): Promise<monaco.editor.IIdentifiedSingleEditOperation[] | null> {
		if (model.isDisposed()) return [];
		const version = model.getVersionId();
		const answer = ((await this.request("textDocument/formatting", {
			textDocument: { uri: model.uri.toString() },
			options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
		})) ?? []) as { range: Range; newText: string }[];
		if (model.isDisposed() || model.getVersionId() !== version) return [];
		if (!answer.length) return [];
		return linesFromFormatted(model, applyTextEdits(model.getLinesContent().join("\n"), answer), ranges);
	}

	/**
	 * Formats the given line ranges (0-based, inclusive). The edits are each range's changed lines; with `small`,
	 * only the characters that differ in a line the formatter kept (`toSmallEdits`), for a cursor that is to stay
	 * where it is.
	 */
	async formatRanges(model: monaco.editor.ITextModel, ranges: [number, number][], options: monaco.languages.FormattingOptions, small = false) {
		if (model.isDisposed()) return [];
		const version = model.getVersionId();
		const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
		for (const [start, end] of ranges) {
			if (model.isDisposed() || model.getVersionId() !== version) return [];
			const lineCount = model.getLineCount();
			const startLine = Math.min(Math.max(1, start + 1), lineCount);
			const endLine = Math.min(Math.max(startLine, end + 1), lineCount);
			const range = new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine));
			const result = await this.request("textDocument/rangeFormatting", {
				textDocument: { uri: model.uri.toString() },
				range: toLspRange(range),
				options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
			});
			if (model.isDisposed() || model.getVersionId() !== version) return [];
			edits.push(...(small ? toSmallEdits : toMinimalEdits)(model, result ?? []));
		}
		return edits;
	}
}

/** The formatter's edits replace whole ranges; shrink each to its changed lines. */
export function toMinimalEdits(model: monaco.editor.ITextModel, edits: { range: Range; newText: string }[]) {
	if (!edits.length) return [];
	const clamped = edits.map((edit) => ({
		range: model.validateRange(toRange(edit.range)),
		newText: edit.newText,
	}));
	const eol = model.getEOL();
	if (clamped.length > 1) {
		const sorted = [...clamped].sort(
			(a, b) => a.range.startLineNumber - b.range.startLineNumber || a.range.endLineNumber - b.range.endLineNumber,
		);
		let sharesLine = false;
		for (let i = 1; i < sorted.length; i++) {
			if (sorted[i]!.range.startLineNumber <= sorted[i - 1]!.range.endLineNumber) {
				sharesLine = true;
				break;
			}
		}
		if (sharesLine) {
			return clamped.map((edit) => ({ range: edit.range, text: edit.newText.replace(/\r?\n/g, eol) }));
		}
	}
	const lineCount = model.getLineCount();
	return clamped.flatMap((edit) => {
		const range = edit.range;
		// Extend to whole lines so line-based trimming is exact.
		const full = new monaco.Range(range.startLineNumber, 1, range.endLineNumber, model.getLineMaxColumn(range.endLineNumber));
		const before = model.getValueInRange(new monaco.Range(range.startLineNumber, 1, range.startLineNumber, range.startColumn));
		const after = model.getValueInRange(new monaco.Range(range.endLineNumber, range.endColumn, range.endLineNumber, model.getLineMaxColumn(range.endLineNumber)));
		const oldLines = model.getValueInRange(full).split(eol);
		const newLines = (before + edit.newText.replace(/\r?\n/g, eol) + after).split(eol);
		const trimmed = trimEdit(oldLines, newLines);
		if (!trimmed) return [];
		const startLine = full.startLineNumber + trimmed.startLine;
		const endLine = full.startLineNumber + trimmed.endLine;
		if (endLine < startLine) {
			// Pure insertion before line `startLine`, or after the last line at EOF.
			if (startLine > lineCount) {
				const lastCol = model.getLineMaxColumn(lineCount);
				return [{ range: new monaco.Range(lineCount, lastCol, lineCount, lastCol), text: eol + trimmed.lines.join(eol) }];
			}
			return [{ range: new monaco.Range(startLine, 1, startLine, 1), text: trimmed.lines.join(eol) + eol }];
		}
		if (!trimmed.lines.length) {
			// Pure deletion of whole lines.
			const next =
				endLine + 1 <= lineCount
					? new monaco.Range(startLine, 1, endLine + 1, 1)
					: new monaco.Range(Math.max(1, startLine - 1), model.getLineMaxColumn(Math.max(1, startLine - 1)), endLine, model.getLineMaxColumn(endLine));
			return [{ range: next, text: "" }];
		}
		return [{ range: new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine)), text: trimmed.lines.join(eol) }];
	});
}

/**
 * The formatter's edits as the smallest edits that make the same change (`smallEdits`): a line the formatter kept
 * is changed only where its characters differ. For edits applied where a cursor is: one inside a replaced range
 * is put at the range's edge, and format on save, which replaced a whole procedure, took the cursor off the line
 * being typed. Edits that share a line are left as `toMinimalEdits` makes them.
 */
export function toSmallEdits(model: monaco.editor.ITextModel, edits: { range: Range; newText: string }[]): monaco.editor.IIdentifiedSingleEditOperation[] {
	if (!edits.length) return [];
	const ranges = edits.map((edit) => model.validateRange(toRange(edit.range)));
	const sorted = [...ranges].sort((a, b) => a.startLineNumber - b.startLineNumber || a.endLineNumber - b.endLineNumber);
	for (let i = 1; i < sorted.length; i++) if (sorted[i]!.startLineNumber <= sorted[i - 1]!.endLineNumber) return toMinimalEdits(model, edits);
	const eol = model.getEOL();
	return edits.flatMap((edit, at) => {
		const range = ranges[at]!;
		const full = new monaco.Range(range.startLineNumber, 1, range.endLineNumber, model.getLineMaxColumn(range.endLineNumber));
		const before = model.getValueInRange(new monaco.Range(range.startLineNumber, 1, range.startLineNumber, range.startColumn));
		const after = model.getValueInRange(new monaco.Range(range.endLineNumber, range.endColumn, range.endLineNumber, model.getLineMaxColumn(range.endLineNumber)));
		const oldLines = model.getValueInRange(full).split(eol);
		const newLines = (before + edit.newText.replace(/\r?\n/g, eol) + after).split(eol);
		const trimmed = trimEdit(oldLines, newLines);
		if (!trimmed) return [];
		const changed = oldLines.slice(trimmed.startLine, trimmed.endLine + 1);
		// Lines only added, or only taken out: the one edit is the smallest there is.
		if (!changed.length || !trimmed.lines.length) return toMinimalEdits(model, [edit]);
		const first = full.startLineNumber + trimmed.startLine;
		return smallEdits(changed, trimmed.lines).map((small) => ({
			range: new monaco.Range(first + small.startLine, small.startColumn + 1, first + small.endLine, small.endColumn + 1),
			text: small.text.replace(/\n/g, eol),
		}));
	});
}

export const session = new LspSession();

/**
 * Whether a model is in a language mode the server reads: SSL, or SQL where the file is a data source. The server
 * tells an SQL data source from an SSL one by the file itself, whatever mode the editor shows it in, and checks
 * what is its own to check in one (its parameters, a misplaced `;`): shown as SQL (ADR 0038), it is still told
 * of, so those findings are kept.
 */
function readByServer(model: monaco.editor.ITextModel) {
	const language = model.getLanguageId();
	return language === "ssl" || (isSqlLanguage(language) && isDataSourceName(model.uri.path));
}

/**
 * Whether a model is a document the server is told of: a file, or a document not yet saved. The server reads an
 * `untitled:` document as it does a file. Other models in the language (the earlier side of a comparison, a
 * preview) are not the user's documents, and the server holds no copy of them to answer from.
 */
function isServed(model: monaco.editor.ITextModel) {
	return model.uri.scheme === "file" || model.uri.scheme === "untitled";
}
const doc = (model: monaco.editor.ITextModel) => ({ textDocument: { uri: model.uri.toString() } });
const quiet = <T>(work: Promise<T>, fallback: T) => work.catch(() => fallback);

/** The protocol's numbers for a method, a constructor and a function. */
const NAMED_KINDS = new Set([6, 9, 12]);

async function locations(result: any, startEpoch = session.currentEpoch): Promise<monaco.languages.Location[]> {
	const list = Array.isArray(result) ? result : result ? [result] : [];
	const out: monaco.languages.Location[] = [];
	for (const l of list) {
		if (session.currentEpoch !== startEpoch) return [];
		const uri = l.uri ?? l.targetUri;
		const range = l.range ?? l.targetSelectionRange ?? l.targetRange;
		await session.ensureModel(uri);
		if (session.currentEpoch !== startEpoch) return [];
		out.push({ uri: monaco.Uri.parse(uri), range: toRange(range) });
	}
	return out;
}

/**
 * What set a completion off, as the protocol says it: typing, a trigger character (and which), or a list that was
 * not complete. The protocol's numbers are the editor's plus one.
 *
 * The server answers by it. Told that ":" was typed, it gives the members of the object before the colon, or the
 * keywords alone, each with the range it replaces. Told nothing, it gave every name it knows at every place, and no
 * range: the list after "oMail:" was the whole language, and the app had never said what was typed.
 */
export function completionContext(context?: { triggerKind?: number; triggerCharacter?: string }): { triggerKind: number; triggerCharacter?: string } {
	const triggerKind = (context?.triggerKind ?? 0) + 1;
	return context?.triggerCharacter ? { triggerKind, triggerCharacter: context.triggerCharacter } : { triggerKind };
}

/** Why the language server last failed to format a document, by its URI; none once it formats it. */
const formatFailures = new Map<string, string>();
export const sslFormatFailure = (model: monaco.editor.ITextModel) => formatFailures.get(model.uri.toString());

/**
 * What is said of a rename the server answered with no edits. It answers so for a new name it will not take (a
 * keyword, the name of a built-in function, something that is no name), and gives no reason. Which of its rules
 * said no is not for the app to guess, which knows no SSL: this says what was asked, and that nothing changed.
 */
export const renameRefusal = (from: string, to: string) =>
	from ? `The language server would not rename “${from}” to “${to}”. Nothing was changed.` : `The language server would not take “${to}” as the new name. Nothing was changed.`;

/** How the server opens a refusal it gives a reason for. */
const REFUSED = /^cannot rename:\s*/i;

/**
 * What is said of a rename that failed: the server's own words where it gave any. A refusal with a reason, as for a
 * name already in use, opens with "cannot rename:", and is said as the app's own refusals are, not twice over.
 */
export const renameFailure = (err: unknown) => {
	const said = String((err as { message?: unknown } | null)?.message ?? "").trim();
	const reason = said.replace(REFUSED, "");
	if (reason && reason !== said) return `Cannot rename: ${reason}${/[.!?]$/.test(reason) ? "" : "."}`;
	return said ? `Nothing was renamed: ${said}` : "Nothing was renamed: the language server did not answer.";
};

/**
 * The edits that leave the given line ranges (0-based, inclusive) of a document as they are in `formatted`, a format
 * of the whole of it, and touch nothing else: the lines are taken from the formatted text (`formattedParts`), as the
 * smallest edits that make the change. Null where the two texts cannot be set side by side.
 */
export function linesFromFormatted(model: monaco.editor.ITextModel, formatted: string, ranges: [number, number][]): monaco.editor.IIdentifiedSingleEditOperation[] | null {
	const oldLines = model.getLinesContent();
	const parts = formattedParts(oldLines, formatted.split(/\r?\n/), ranges);
	if (!parts) return null;
	const eol = model.getEOL();
	const lineCount = oldLines.length;
	return parts.flatMap((part): monaco.editor.IIdentifiedSingleEditOperation[] => {
		const first = part.start + 1;
		const last = part.start + part.oldLines.length;
		// The formatter has none of these lines any more: they go, with a line break, so no empty line is left.
		if (!part.newLines.length) {
			if (last < lineCount) return [{ range: new monaco.Range(first, 1, last + 1, 1), text: "" }];
			if (first > 1) return [{ range: new monaco.Range(first - 1, model.getLineMaxColumn(first - 1), last, model.getLineMaxColumn(last)), text: "" }];
			return [{ range: new monaco.Range(first, 1, last, model.getLineMaxColumn(last)), text: "" }];
		}
		return smallEdits(part.oldLines, part.newLines).map((small) => ({
			range: new monaco.Range(first + small.startLine, small.startColumn + 1, first + small.endLine, small.endColumn + 1),
			text: small.text.replace(/\n/g, eol),
		}));
	});
}

/** True when LSP server capabilities advertise `textDocument/codeAction`. */
export function hasCodeActionCapability(caps: Record<string, any> | null | undefined): boolean {
	return Boolean(caps?.codeActionProvider);
}

/** True when LSP server capabilities advertise `source.fixAll` code actions (boolean true, omitted kinds, or matching kind/sub-kind). */
export function hasFixAllCapability(caps: Record<string, any> | null | undefined): boolean {
	const cap = caps?.codeActionProvider;
	if (!cap) return false;
	if (cap === true) return true;
	if (typeof cap !== "object") return false;
	const kinds = cap.codeActionKinds;
	if (kinds === undefined) return true;
	if (!Array.isArray(kinds) || kinds.length === 0) return false;
	return kinds.some(
		(k: unknown) => typeof k === "string" && (k === "source.fixAll" || k === "source" || k.startsWith("source.fixAll.")),
	);
}

/** True when LSP server capabilities advertise `textDocument/documentHighlight`. */
export function hasDocumentHighlightCapability(caps: Record<string, any> | null | undefined): boolean {
	return Boolean(caps?.documentHighlightProvider);
}

/** True when LSP server capabilities advertise `textDocument/selectionRange`. */
export function hasSelectionRangeCapability(caps: Record<string, any> | null | undefined): boolean {
	return Boolean(caps?.selectionRangeProvider);
}

/** Translates LSP 3.16 DocumentHighlightKind (1=Text, 2=Read, 3=Write) into Monaco's 0-based enum (0=Text, 1=Read, 2=Write). */
export function toMonacoHighlightKind(lspKind?: number): monaco.languages.DocumentHighlightKind {
	const H = monaco.languages.DocumentHighlightKind;
	if (lspKind === 3) return (typeof H?.Write === "number" ? H.Write : 2) as monaco.languages.DocumentHighlightKind;
	if (lspKind === 2) return (typeof H?.Read === "number" ? H.Read : 1) as monaco.languages.DocumentHighlightKind;
	return (typeof H?.Text === "number" ? H.Text : 0) as monaco.languages.DocumentHighlightKind;
}

function isValidLspRange(r: any): r is Range {
	return Boolean(
		r &&
			Number.isInteger(r.start?.line) &&
			Number.isInteger(r.start?.character) &&
			Number.isInteger(r.end?.line) &&
			Number.isInteger(r.end?.character) &&
			r.start.line >= 0 &&
			r.start.character >= 0 &&
			r.end.line >= 0 &&
			r.end.character >= 0 &&
			(r.start.line < r.end.line || (r.start.line === r.end.line && r.start.character <= r.end.character)),
	);
}

/** Flattens a nested LSP SelectionRange parent chain into Monaco's innermost-to-outermost array, bounded to prevent cycles. */
export function flattenLspSelectionRange(sr: any, maxDepth = 128): monaco.languages.SelectionRange[] {
	const out: monaco.languages.SelectionRange[] = [];
	const seen = new Set<unknown>();
	let cur = sr;
	while (cur && typeof cur === "object" && out.length < maxDepth && !seen.has(cur)) {
		seen.add(cur);
		if (isValidLspRange(cur.range)) {
			out.push({ range: toRange(cur.range) });
		}
		cur = cur.parent;
	}
	return out;
}

function sameDocUri(a: string, b: string): boolean {
	if (a === b) return true;
	try {
		const pa = monaco.Uri.parse(a);
		const pb = monaco.Uri.parse(b);
		if (pa.toString() === pb.toString()) return true;
		if (pa.scheme === "file" && pb.scheme === "file") {
			if (pa.fsPath === pb.fsPath) return true;
			// On Windows drive paths (e.g. C:\..., /C:/..., c:/...), treat drive-letter casing identically.
			const na = pa.fsPath.replace(/^\/([A-Za-z]:[\\/])/, "$1");
			const nb = pb.fsPath.replace(/^\/([A-Za-z]:[\\/])/, "$1");
			if (/^[A-Za-z]:[\\/]/.test(na) && /^[A-Za-z]:[\\/]/.test(nb)) {
				return na[0]!.toLowerCase() === nb[0]!.toLowerCase() && na.slice(1) === nb.slice(1);
			}
		}
	} catch {
		return false;
	}
	return false;
}

/**
 * Atomically extracts per-URI text edits from an LSP `WorkspaceEdit`.
 * Per LSP 3.16, prefers `documentChanges` over `changes` when present to avoid double-application.
 * Returns `null` if ANY entry is a resource operation (`create`/`rename`/`delete`) or contains a malformed edit,
 * so partially corrupted edits are never half-applied.
 */
function collectWorkspaceChanges(edit: any): [string, { range: Range; newText: string }[]][] | null {
	if (!edit || typeof edit !== "object") return null;
	const byUri = new Map<string, { range: Range; newText: string }[]>();
	const pushEdits = (uri: unknown, list: unknown): boolean => {
		if (typeof uri !== "string" || !uri || !Array.isArray(list)) return false;
		const valid: { range: Range; newText: string }[] = [];
		for (const e of list) {
			if (!e || !isValidLspRange(e.range) || typeof e.newText !== "string") return false;
			valid.push({ range: e.range, newText: e.newText });
		}
		if (valid.length) byUri.set(uri, [...(byUri.get(uri) ?? []), ...valid]);
		return true;
	};
	if (Array.isArray(edit.documentChanges)) {
		for (const change of edit.documentChanges) {
			if (!change || typeof change !== "object") return null;
			// Reject resource operations (create/rename/delete) atomically.
			if (typeof change.kind === "string") return null;
			if (!pushEdits(change.textDocument?.uri, change.edits)) return null;
		}
		return [...byUri.entries()];
	}
	if (edit.changes && typeof edit.changes === "object") {
		for (const [uri, list] of Object.entries(edit.changes)) {
			if (!pushEdits(uri, list)) return null;
		}
		return [...byUri.entries()];
	}
	return null;
}

/** How often Fix All asks for more at most. */
const FIX_ALL_PASSES = 10;

/** Extracts atomic same-document text edits for `targetUri` from a `source.fixAll` response array. */
export function pickSourceFixAllResult(raw: unknown, targetUri: string): { edits: { range: Range; newText: string }[]; fixedCount: number } {
	if (!Array.isArray(raw)) return { edits: [], fixedCount: 0 };
	const action = raw.find(
		(a: any) =>
			a &&
			typeof a === "object" &&
			!a.disabled &&
			typeof a.kind === "string" &&
			(a.kind === "source.fixAll" || a.kind.startsWith("source.fixAll.")) &&
			a.edit,
	);
	if (!action) return { edits: [], fixedCount: 0 };
	const entries = collectWorkspaceChanges(action.edit);
	if (!entries || !entries.length) return { edits: [], fixedCount: 0 };
	const edits: { range: Range; newText: string }[] = [];
	for (const [uri, list] of entries) {
		// Reject any source.fixAll action that tries to modify another document.
		if (!sameDocUri(uri, targetUri)) return { edits: [], fixedCount: 0 };
		edits.push(...list);
	}
	const fixedCount = Array.isArray(action.diagnostics) && action.diagnostics.length > 0 ? action.diagnostics.length : edits.length;
	return { edits, fixedCount };
}

/** The editor's command behind “Fix all in this file” in the list of fixes. commands.ts says what it runs. */
export const FIX_ALL_IN_FILE = "ssl-studio.fixAllInFile";

/** Monaco's number for a list the editor asks for by itself, for the light bulb: nobody pressed or clicked anything. */
const ASKED_BY_ITSELF = 2;

/**
 * The last row of the list of fixes: all the fixes the server calls safe, when the file has more than one. The server
 * answers them with those of the place asked about, so nothing is asked for it. But it answers them as a "source"
 * action, and the editor keeps that kind out of this list. The light bulb does not come for this row alone: it would
 * stand on every line.
 */
export function fixAllRow(raw: unknown, uri: string, atPlace: number, trigger?: number): monaco.languages.CodeAction[] {
	const { fixedCount } = pickSourceFixAllResult(raw, uri);
	if (fixedCount < 2 || (trigger === ASKED_BY_ITSELF && !atPlace)) return [];
	const title = `Fix all in this file (${fixedCount})`;
	return [{ title, kind: "quickfix", command: { id: FIX_ALL_IN_FILE, title, arguments: [uri] } }];
}

/** Converts an LSP CodeAction list into Monaco CodeActions, restricting edits strictly to the open model with RO/URI/disabled/atomicity guards. */
export function translateLspCodeActions(
	raw: unknown,
	model: monaco.editor.ITextModel,
	isReadOnlyPath: (fsPath: string) => boolean,
): monaco.languages.CodeAction[] {
	if (!Array.isArray(raw)) return [];
	const modelUriStr = model.uri.toString();
	if (!isAllowedDocumentUri(modelUriStr) || isGitDocumentUri(modelUriStr) || isScratchUri(modelUriStr)) return [];
	if (model.uri.scheme === "file" && isReadOnlyPath(model.uri.fsPath)) return [];
	const out: monaco.languages.CodeAction[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || typeof item.title !== "string" || !item.title.trim()) continue;
		// Never expose or apply disabled LSP 3.16 CodeActions as executable edits.
		if (item.disabled) continue;
		if (!item.edit) continue;
		const entries = collectWorkspaceChanges(item.edit);
		if (!entries || !entries.length) continue;
		const workspaceEdits: monaco.languages.IWorkspaceTextEdit[] = [];
		let unsafe = false;
		for (const [uri, list] of entries) {
			if (!isAllowedDocumentUri(uri) || isGitDocumentUri(uri) || isScratchUri(uri)) {
				unsafe = true;
				break;
			}
			// Restrict code action edits strictly to the current open model (zero cross-file or outside-workspace risk).
			if (!sameDocUri(uri, modelUriStr)) {
				unsafe = true;
				break;
			}
			for (const e of list) {
				workspaceEdits.push({ resource: model.uri, textEdit: { range: model.validateRange(toRange(e.range)), text: e.newText }, versionId: model.getVersionId() });
			}
		}
		if (unsafe || !workspaceEdits.length) continue;
		const diags: monaco.editor.IMarkerData[] | undefined = Array.isArray(item.diagnostics)
			? item.diagnostics
					.filter((d: any) => d && isValidLspRange(d.range))
					.map((d: any) => ({
						startLineNumber: d.range.start.line + 1,
						startColumn: d.range.start.character + 1,
						endLineNumber: d.range.end.line + 1,
						endColumn: d.range.end.character + 1,
						severity: markerSeverity[normalizeSeverity(d.severity)] ?? monaco.MarkerSeverity.Error,
						message: typeof d.message === "string" ? d.message : String(d.message ?? ""),
						code: d.code == null ? undefined : String(typeof d.code === "object" ? d.code.value : d.code),
						source: typeof d.source === "string" ? d.source : undefined,
					}))
			: undefined;
		out.push({
			title: item.title,
			kind: typeof item.kind === "string" ? item.kind : undefined,
			isPreferred: Boolean(item.isPreferred),
			...(diags?.length ? { diagnostics: diags } : {}),
			edit: { edits: workspaceEdits },
		});
	}
	return out;
}

/**
 * Puts the language server behind the editor's own features for SSL: completion, hover, going to a definition,
 * rename and the rest.
 *
 * `tell` is where a thing the user has to hear of is said, the app's notices. The session draws nothing itself.
 */
export function registerProviders(tell: (text: string) => void = () => {}) {
	monaco.languages.registerCompletionItemProvider("ssl", {
		triggerCharacters: [":"],
		async provideCompletionItems(model, position, context) {
			if (!isServed(model)) return { suggestions: [] };
			const result = await quiet(session.request("textDocument/completion", { ...doc(model), position: toPosition(position), context: completionContext(context) }), null);
			// Closed while the server was asked (its tab shut, a scratch copy let go), or shorter now than where it was asked
			// for (undone, read again from disk): there is no list to show, and reading the line raised "Something went wrong".
			if (model.isDisposed() || position.lineNumber > model.getLineCount()) return { suggestions: [] };
			const items = (result?.items ?? result ?? []) as any[];
			const word = model.getWordUntilPosition(position);
			const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
			const beforeWord = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
			return {
				incomplete: Boolean(result?.isIncomplete),
				suggestions: items.map((item) => {
					const snippet = item.insertTextFormat === 2;
					const insertText: string = item.textEdit?.newText ?? item.insertText ?? item.label;
					const named = item.textEdit?.range ?? item.textEdit?.replace;
					// With no range from the server (it names one for a keyword only when a typed ":" set the list off, not
					// when the list is asked for later) the word at the cursor is replaced, and with it the punctuation
					// before the word that the text itself opens with: ":WHILE" for a typed ":wh" is not "::WHILE".
					const lead = named ? 0 : typedLead(beforeWord, insertText, snippet);
					const typed = insertText.slice(0, lead);
					const filter: string = item.filterText ?? item.label;
					return {
						label: item.label,
						kind: completionKinds[item.kind ?? 1] ?? K.Text,
						detail: item.detail,
						documentation: markdown(item.documentation),
						insertText,
						insertTextRules: snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
						range: named ? toRange(named) : lead ? new monaco.Range(position.lineNumber, word.startColumn - lead, position.lineNumber, word.endColumn) : range,
						sortText: item.sortText,
						// The list is narrowed by what the range holds, which now starts with that punctuation: an item
						// whose name does not (a snippet named "while" that writes ":WHILE") is found by it all the same.
						filterText: lead && !filter.startsWith(typed) ? typed + filter : item.filterText,
					};
				}),
			};
		},
	});
	monaco.languages.registerHoverProvider("ssl", {
		async provideHover(model, position) {
			if (!isServed(model)) return null;
			const hover = await quiet(session.request("textDocument/hover", { ...doc(model), position: toPosition(position) }), null);
			if (!hover?.contents) return null;
			const contents = (Array.isArray(hover.contents) ? hover.contents : [hover.contents]).map(markdown).filter(Boolean);
			return { contents, range: hover.range && toRange(hover.range) };
		},
	});
	monaco.languages.registerSignatureHelpProvider("ssl", {
		signatureHelpTriggerCharacters: ["(", ","],
		signatureHelpRetriggerCharacters: [","],
		async provideSignatureHelp(model, position) {
			if (!isServed(model)) return null;
			const help = await quiet(session.request("textDocument/signatureHelp", { ...doc(model), position: toPosition(position) }), null);
			if (!help?.signatures?.length) return null;
			return {
				value: {
					activeSignature: help.activeSignature ?? 0,
					activeParameter: help.activeParameter ?? 0,
					signatures: help.signatures.map((s: any) => ({
						label: s.label,
						documentation: markdown(s.documentation),
						parameters: (s.parameters ?? []).map((p: any) => ({ label: p.label, documentation: markdown(p.documentation) })),
						activeParameter: s.activeParameter,
					})),
				},
				dispose() {},
			};
		},
	});
	monaco.languages.registerDefinitionProvider("ssl", {
		async provideDefinition(model, position) {
			if (!isServed(model)) return [];
			const startEpoch = session.currentEpoch;
			return locations(await quiet(session.request("textDocument/definition", { ...doc(model), position: toPosition(position) }), null), startEpoch);
		},
	});
	monaco.languages.registerReferenceProvider("ssl", {
		async provideReferences(model, position, context) {
			if (!isServed(model)) return [];
			const startEpoch = session.currentEpoch;
			const ask = async (includeDeclaration: boolean) =>
				locations(await quiet(session.request("textDocument/references", { ...doc(model), position: toPosition(position), context: { includeDeclaration } }), null), startEpoch);
			const found = await ask(context.includeDeclaration);
			// One place is all there is: where it is only the name's own, the editor went nowhere and said nothing. With
			// none it says that no references were found.
			return found.length === 1 && context.includeDeclaration && !(await ask(false)).length ? [] : found;
		},
	});
	/** The name the server last said a rename is of, and in which document: what the editor's box opened with. */
	let renaming = { uri: "", name: "" };
	monaco.languages.registerRenameProvider("ssl", {
		async provideRenameEdits(model, position, newName) {
			// A reason given back to the editor here goes to its notifications, and this editor's are written to the
			// console and nowhere else: the box closed, nothing changed and nothing was said. So it is told as well.
			const refuse = (reason: string) => (tell(reason), { edits: [], rejectReason: reason });
			if (!isServed(model) || model.isDisposed()) return refuse("Nothing to rename here.");
			if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) {
				return refuse("Cannot rename inside a read-only workspace folder. Unlock the folder first.");
			}
			const startEpoch = session.currentEpoch;
			const edits: monaco.languages.IWorkspaceTextEdit[] = [];
			const from = renaming.uri === model.uri.toString() ? renaming.name : "";
			let said: readonly string[] = [];
			try {
				const answer = await session.rename({ ...doc(model), position: toPosition(position), newName });
				const { edit } = answer;
				said = answer.said;
				if (model.isDisposed() || session.currentEpoch !== startEpoch) {
					return refuse("Rename cancelled because the workspace or document changed.");
				}
				if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) {
					return refuse("Cannot rename inside a read-only workspace folder. Unlock the folder first.");
				}
				const changes: Record<string, any[]> = { ...(edit?.changes ?? {}) };
				for (const change of edit?.documentChanges ?? []) {
					if (!change?.textDocument?.uri || !Array.isArray(change.edits)) continue;
					changes[change.textDocument.uri] = [...(changes[change.textDocument.uri] ?? []), ...change.edits];
				}
				const targetEntries = Object.entries(changes).filter(([, list]) => Boolean(list?.length));
				for (const [uri] of targetEntries) {
					const parsed = monaco.Uri.parse(uri);
					if (parsed.scheme === "file" && session.isPathReadOnly(parsed.fsPath)) {
						return refuse("Cannot rename: this symbol is also referenced in a read-only workspace folder. Unlock that folder to rename across files.");
					}
				}
				for (const [uri, list] of targetEntries) {
					const parsed = monaco.Uri.parse(uri);
					if (parsed.scheme === "file") {
						const ensured = await session.ensureModel(uri);
						if (model.isDisposed() || session.currentEpoch !== startEpoch) {
							return refuse("Rename cancelled because the workspace or document changed.");
						}
						if (!ensured) {
							return refuse(`Cannot rename: could not open ${baseName(parsed.fsPath)} inside the current workspace.`);
						}
						if (session.isPathReadOnly(parsed.fsPath)) {
							return refuse("Cannot rename: a target folder became read-only. Unlock that folder to rename across files.");
						}
					}
					for (const e of list) edits.push({ resource: parsed, textEdit: { range: toRange(e.range), text: e.newText }, versionId: undefined });
				}
				if (model.isDisposed() || session.currentEpoch !== startEpoch) {
					return refuse("Rename cancelled because the workspace or document changed.");
				}
				if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) {
					return refuse("Cannot rename inside a read-only workspace folder. Unlock the folder first.");
				}
			} catch (err: any) {
				return refuse(renameFailure(err));
			}
			if (!edits.length) return refuse(renameRefusal(from, newName));
			// The editor puts the edits in itself, at once when it has them, and tells nobody. It also drops them, if the
			// rename was given up meanwhile. So what came of them is looked at just after: all of them in, or none.
			const before = [...new Set(edits.map((e) => monaco.editor.getModel(e.resource)))].map((target) => ({ target, version: target?.getVersionId(), was: target?.getAlternativeVersionId() ?? 0 }));
			setTimeout(() => {
				const files = before.flatMap(({ target, version, was }) => (target && !target.isDisposed() && target.getVersionId() !== version ? [{ model: target, was }] : []));
				if (files.length === before.length) session.onRenamed({ files, from, to: newName, said });
			});
			return { edits };
		},
		async resolveRenameLocation(model, position) {
			if (!isServed(model) || model.isDisposed()) {
				return { range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column), text: "", rejectReason: "Nothing to rename here." };
			}
			if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) {
				return {
					range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
					text: "",
					rejectReason: "This folder is read-only. Unlock the folder to rename symbols.",
				};
			}
			const startEpoch = session.currentEpoch;
			let result: any;
			try {
				result = await session.request("textDocument/prepareRename", { ...doc(model), position: toPosition(position) });
			} catch (err: any) {
				return { range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column), text: "", rejectReason: String(err?.message ?? "Nothing to rename here.") };
			}
			if (!result && model.uri.scheme === "file" && !model.isDisposed()) {
				const named = await session.classStatement(model.getValue()).catch(() => null);
				const { line, character } = toPosition(position);
				const behind = (from: { line: number; character: number }) => line > from.line || (line === from.line && character >= from.character);
				if (named && !model.isDisposed() && session.currentEpoch === startEpoch && behind(named.start) && !behind(named.end)) {
					session.onClassRename(model.uri.fsPath);
					return { range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column), text: "", rejectReason: "A class is called by the name of its file: that is what is renamed." };
				}
			}
			if (!result || model.isDisposed() || session.currentEpoch !== startEpoch) {
				return { range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column), text: "", rejectReason: "Nothing to rename here." };
			}
			if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) {
				return {
					range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
					text: "",
					rejectReason: "This folder is read-only. Unlock the folder to rename symbols.",
				};
			}
			const range = toRange(result.range ?? result);
			const text = result.placeholder ?? model.getValueInRange(range);
			renaming = { uri: model.uri.toString(), name: text };
			return { range, text };
		},
	});
	monaco.languages.registerDocumentSymbolProvider("ssl", {
		provideDocumentSymbols: (model) => (isServed(model) ? quiet(session.documentSymbols(model), []) : []),
	});
	monaco.languages.registerFoldingRangeProvider("ssl", {
		async provideFoldingRanges(model) {
			if (!isServed(model)) return [];
			const folds = (await quiet(session.request("textDocument/foldingRange", doc(model)), null)) ?? [];
			const kinds: Record<string, monaco.languages.FoldingRangeKind> = {
				comment: monaco.languages.FoldingRangeKind.Comment,
				imports: monaco.languages.FoldingRangeKind.Imports,
				region: monaco.languages.FoldingRangeKind.Region,
			};
			return folds.map((f: any) => ({ start: f.startLine + 1, end: f.endLine + 1, kind: f.kind ? kinds[f.kind] : undefined }));
		},
	});
	monaco.languages.registerDocumentFormattingEditProvider("ssl", {
		async provideDocumentFormattingEdits(model, options) {
			if (!isServed(model) || model.isDisposed()) return [];
			if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) return [];
			const version = model.getVersionId();
			const uri = model.uri.toString();
			let edits: any;
			try {
				edits = await session.request("textDocument/formatting", { ...doc(model), options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } });
				formatFailures.delete(uri);
			} catch (e: any) {
				// Said by "Format document" (commands.ts), which saw only that nothing changed.
				formatFailures.set(uri, String(e?.message ?? e).trim() || "the language server did not answer");
				return [];
			}
			if (!edits || model.isDisposed() || model.getVersionId() !== version || (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath))) return [];
			return toMinimalEdits(model, edits);
		},
	});
	monaco.languages.registerDocumentRangeFormattingEditProvider("ssl", {
		async provideDocumentRangeFormattingEdits(model, range, options) {
			if (!isServed(model) || model.isDisposed()) return [];
			if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) return [];
			const version = model.getVersionId();
			// The selected lines as "Format document" leaves them, as a save takes its changed lines (ADR 0037, ADR 0043).
			// The server's range format indents what it is given from its first line: two lines of an :IF, the first
			// at the wrong depth, both came back at that depth, the right one taken out of its block.
			if (model.getValueLength() <= FORMAT_WHOLE_UP_TO) {
				const whole = await quiet(session.formatRangesAsDocument(model, selectedLines(range), options), null);
				if (model.isDisposed() || model.getVersionId() !== version || (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath))) return [];
				if (whole) return whole.map((e) => ({ range: e.range, text: e.text ?? "" }));
			}
			const edits = await quiet(
				session.request("textDocument/rangeFormatting", {
					...doc(model),
					range: toLspRange(range),
					options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
				}),
				null,
			);
			if (!edits || model.isDisposed() || model.getVersionId() !== version || (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath))) return [];
			return toMinimalEdits(model, edits);
		},
	});
	monaco.languages.registerDocumentSemanticTokensProvider("ssl", {
		onDidChange: onSemanticThemeChange,
		getLegend: () => LEGEND,
		async provideDocumentSemanticTokens(model) {
			if (!isServed(model)) return null;
			const result = await quiet(session.semanticTokens(model), null);
			return result && { data: result };
		},
		releaseDocumentSemanticTokens() {},
	});
	monaco.languages.registerInlayHintsProvider("ssl", {
		onDidChangeInlayHints(listener) {
			const ask = () => listener();
			hintListeners.add(ask);
			return { dispose: () => void hintListeners.delete(ask) };
		},
		async provideInlayHints(model, range) {
			if (!isServed(model)) return { hints: [], dispose() {} };
			const hints = (await quiet(session.request("textDocument/inlayHint", { ...doc(model), range: toLspRange(range) }), null)) ?? [];
			return {
				hints: hints.map((h: any) => ({
					position: { lineNumber: h.position.line + 1, column: h.position.character + 1 },
					label: typeof h.label === "string" ? h.label : h.label.map((p: any) => p.value).join(""),
					kind: h.kind,
					paddingLeft: h.paddingLeft,
					paddingRight: h.paddingRight,
				})),
				dispose() {},
			};
		},
	});
	/** The edits of the fixes on offer, and the text they were made for. The editor asks for them when one is taken. */
	const offered = new WeakMap<monaco.languages.CodeAction, { model: monaco.editor.ITextModel; version: number; edit?: monaco.languages.WorkspaceEdit }>();
	monaco.languages.registerCodeActionProvider(
		"ssl",
		{
			// The file can be read again from disk, or changed by the agent, while the list of fixes is open. The edit
			// was then made where the text used to be.
			async resolveCodeAction(action) {
				const offer = offered.get(action);
				if (!offer) return action;
				const { model, version } = offer;
				const changed = () => model.isDisposed() || model.getVersionId() !== version;
				let edit = offer.edit;
				if (!changed() && action.kind?.startsWith("source.fixAll")) {
					// The editor's own Fix All: all of it, as minimal line edits so the cursor stays put.
					const all = await session.scratchFixAll(model.getValue(), model.uri.path).catch(() => null);
					if (all && !changed() && all.text !== model.getValue()) {
						const minimal = toMinimalEdits(model, [{ range: toLspRange(model.getFullModelRange()), newText: all.text }]);
						if (minimal.length) {
							edit = { edits: minimal.map((textEdit) => ({ resource: model.uri, textEdit, versionId: version })) };
						}
					}
				}
				if (changed()) {
					tell(`The text has changed since “${action.title}” was offered. Nothing was changed: open the list of fixes again.`);
					return action;
				}
				return { ...action, edit };
			},
			async provideCodeActions(model, range, context, token) {
				const empty = { actions: [] as monaco.languages.CodeAction[], dispose() {} };
				if (token?.isCancellationRequested || !isServed(model) || model.isDisposed() || !session.supportsCodeActions()) return empty;
				if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) return empty;
				const version = model.getVersionId();
				const startEpoch = session.currentEpoch;
				const raw = await quiet(
					session.request("textDocument/codeAction", {
						...doc(model),
						range: toLspRange(range),
						context: {
							diagnostics: [],
							...(context?.only ? { only: [context.only] } : {}),
						},
					}),
					null,
				);
				if (token?.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version || session.currentEpoch !== startEpoch) return empty;
				if (model.uri.scheme === "file" && session.isPathReadOnly(model.uri.fsPath)) return empty;
				const actions = translateLspCodeActions(raw, model, session.isPathReadOnly).map(({ edit, ...action }) => {
					offered.set(action, { model, version, edit });
					return action;
				});
				const atPlace = actions.filter((action) => action.kind?.startsWith("quickfix")).length;
				if (!context?.only) actions.push(...fixAllRow(raw, model.uri.toString(), atPlace, context?.trigger));
				return { actions, dispose() {} };
			},
		},
		{ providedCodeActionKinds: ["quickfix", "source.fixAll"] },
	);
	monaco.languages.registerDocumentHighlightProvider("ssl", {
		async provideDocumentHighlights(model, position, token) {
			if (token?.isCancellationRequested || !isServed(model) || model.isDisposed() || !session.supportsDocumentHighlight()) return [];
			const version = model.getVersionId();
			const startEpoch = session.currentEpoch;
			const raw = await quiet(session.request("textDocument/documentHighlight", { ...doc(model), position: toPosition(position) }), null);
			if (token?.isCancellationRequested || !Array.isArray(raw) || model.isDisposed() || model.getVersionId() !== version || session.currentEpoch !== startEpoch) return [];
			return raw
				.filter((h: any) => h && isValidLspRange(h.range))
				.map((h: any) => ({
					range: model.validateRange(toRange(h.range)),
					kind: toMonacoHighlightKind(h.kind),
				}));
		},
	});
	monaco.languages.registerSelectionRangeProvider("ssl", {
		async provideSelectionRanges(model, positions, token) {
			if (token?.isCancellationRequested || !isServed(model) || model.isDisposed() || !session.supportsSelectionRange() || !positions.length) return [];
			const version = model.getVersionId();
			const startEpoch = session.currentEpoch;
			const raw = await quiet(
				session.request("textDocument/selectionRange", {
					...doc(model),
					positions: positions.map(toPosition),
				}),
				null,
			);
			if (
				token?.isCancellationRequested ||
				!Array.isArray(raw) ||
				raw.length !== positions.length ||
				model.isDisposed() ||
				model.getVersionId() !== version ||
				session.currentEpoch !== startEpoch
			) {
				return [];
			}
			return raw.map((sr: any) => flattenLspSelectionRange(sr).map((item) => ({ range: model.validateRange(item.range) })));
		},
	});
}

export { backend };
