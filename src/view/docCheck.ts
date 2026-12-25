// A Markdown document's tables against the rule for them (ADR 0008), shown
// in Problems like any other finding. The rule is advice for a project's own
// documents, so each finding is information, not a warning: a README that
// came from somewhere else is not this project's to fix.
import { createEffect, createRoot, snapshot } from "solid-js";
import { checkTables } from "../shared/docTables";
import { jsonProblem } from "../shared/jsonCheck";
import { isInside, joinPath } from "../shared/paths";
import { DOC_FOLDERS } from "../shared/projectDocs";
import { looksLikeXml, xmlProblem } from "../shared/xmlCheck";
import { backend } from "./backend";
import { monaco } from "./editor/monaco";
import { publishFindings } from "./lsp/session";
import { state } from "./state";

const OWNER = "doc-tables";

export function isSchemaDoc(path?: string): boolean {
	const cur = snapshot(state);
	if (!path || !cur.workspace?.root) return false;
	const parts = (cur.project?.schema ?? "schema").split(/[\\/]/).filter((p) => p && p !== ".");
	// If `schema = "."`, or contains traversal (`..`), do not silence ADR 0008 table checks across docs.
	if (!parts.length || parts.includes("..")) return false;
	const schemaDir = joinPath(cur.workspace.root, ...parts);
	return isInside(schemaDir, path);
}

/** A ticket says what was asked, in the words and tables of whoever asked: often it comes from another system as it is. */
function isTicketDoc(path?: string): boolean {
	const cur = snapshot(state);
	if (!path || !cur.workspace?.root) return false;
	const parts = (cur.project?.docs ?? "docs").split(/[\\/]/).filter((p) => p && p !== ".");
	return !parts.includes("..") && isInside(joinPath(cur.workspace.root, ...parts, DOC_FOLDERS.tickets), path);
}

export function trackDoc(model: monaco.editor.ITextModel, path?: string) {
	// Schema reference tables hold real STARLIMS SQL identifiers and column types that naturally exceed 20 chars.
	let timer: ReturnType<typeof setTimeout> | undefined;
	let published = false;
	const run = () => {
		if (model.isDisposed()) return;
		if (isSchemaDoc(path) || isTicketDoc(path)) {
			if (published) {
				published = false;
				publishFindings(model, OWNER, []);
			}
			return;
		}
		const lines = model.getLineCount();
		published = true;
		publishFindings(
			model,
			OWNER,
			checkTables(model.getValue()).map((f) => {
				const line = Math.min(Math.max(f.line, 1), lines);
				return { line, column: 1, endLine: line, endColumn: model.getLineMaxColumn(line), severity: 3, message: f.message, code: "table-rule", source: "docs" };
			}),
		);
	};
	const changes = model.onDidChangeContent(() => {
		clearTimeout(timer);
		timer = setTimeout(run, 400);
	});
	// Re-evaluate if `project.toml` resolves a custom `schema` folder after a restored doc opened.
	const stopSchemaWatch = createRoot((dispose) => {
		createEffect(
			() => [state.workspace?.root, state.project?.schema] as const,
			() => run(),
			{ defer: true },
		);
		return dispose;
	});
	model.onWillDispose(() => {
		clearTimeout(timer);
		changes.dispose();
		stopSchemaWatch();
		publishFindings(model, OWNER, null);
	});
	run();
}

const JSON_OWNER = "json";

/** A JSON document that cannot be read says where, in Problems and under the place itself: a plan, a data file. */
export function trackJson(model: monaco.editor.ITextModel) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const run = () => {
		if (model.isDisposed()) return;
		const problem = jsonProblem(model.getValue());
		if (!problem) return publishFindings(model, JSON_OWNER, []);
		const from = model.getPositionAt(problem.offset);
		const to = model.getPositionAt(problem.offset + problem.length);
		publishFindings(model, JSON_OWNER, [{ line: from.lineNumber, column: from.column, endLine: to.lineNumber, endColumn: to.column, severity: 1, message: problem.message, code: "json", source: "docs" }]);
	};
	const changes = model.onDidChangeContent(() => {
		clearTimeout(timer);
		timer = setTimeout(run, 400);
	});
	model.onWillDispose(() => {
		clearTimeout(timer);
		changes.dispose();
		publishFindings(model, JSON_OWNER, null);
	});
	run();
}

const TOML_OWNER = "toml";
/** A TOML document larger than this is not shipped over IPC for syntax checking. */
export const TOML_CHARS = 2_000_000;

/**
 * A TOML document that cannot be read says where: a project's settings, a
 * configuration file. The reading is the backend's, with the reader
 * project.toml is loaded with; the last answer asked for is the one shown.
 */
export function trackToml(model: monaco.editor.ITextModel) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let asked = 0;
	const run = async () => {
		if (model.isDisposed()) return;
		const text = model.getValue();
		if (text.length > TOML_CHARS) {
			asked++;
			return publishFindings(model, TOML_OWNER, []);
		}
		const mine = ++asked;
		const problem = await backend.tomlProblem(text).catch(() => null);
		if (mine !== asked || model.isDisposed()) return;
		if (!problem) return publishFindings(model, TOML_OWNER, []);
		const lineCount = Math.max(1, model.getLineCount());
		const line = Math.min(Math.max(Math.trunc(problem.line) || 1, 1), lineCount);
		// The whole line: the reader says where it gave up, which is often the line's end.
		publishFindings(model, TOML_OWNER, [{ line, column: model.getLineFirstNonWhitespaceColumn(line) || 1, endLine: line, endColumn: Math.max(model.getLineMaxColumn(line), 2), severity: 1, message: problem.message, code: "toml", source: "docs" }]);
	};
	const changes = model.onDidChangeContent(() => {
		clearTimeout(timer);
		timer = setTimeout(() => void run(), 500);
	});
	model.onWillDispose(() => {
		asked++;
		clearTimeout(timer);
		changes.dispose();
		publishFindings(model, TOML_OWNER, null);
	});
	void run();
}

const XML_OWNER = "xml";
/** An XML document larger than this is not read for whether it is well formed. */
const XML_CHARS = 2_000_000;

/**
 * An XML document that is not well formed says where. The reading is the
 * browser's own XML reader: nothing here knows XML. A file that does not
 * open as XML does (a ".config" of another kind) is not judged.
 */
export function trackXml(model: monaco.editor.ITextModel) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const run = () => {
		if (model.isDisposed()) return;
		const text = model.getValue();
		if (!looksLikeXml(text) || text.length > XML_CHARS) return publishFindings(model, XML_OWNER, []);
		// The reader reports a fault as an element in what it returns; its message is the element's own block of text.
		// Verify the parsererror namespace so valid XML containing a literal `<parsererror>` element is not flagged.
		const doc = new DOMParser().parseFromString(text, "application/xml");
		const error = Array.from(doc.querySelectorAll("parsererror")).find(
			(el) => el.namespaceURI === "http://www.mozilla.org/newlayout/xml/parsererror.xml" || el.namespaceURI === "http://www.w3.org/1999/xhtml",
		);
		const said = error?.querySelector("div")?.textContent || error?.textContent;
		if (!said) return publishFindings(model, XML_OWNER, []);
		const problem = xmlProblem(said);
		const lineCount = Math.max(1, model.getLineCount());
		const line = Math.min(Math.max(Math.trunc(problem.line) || 1, 1), lineCount);
		const maxCol = Math.max(1, model.getLineMaxColumn(line));
		const column = Math.min(Math.max(Math.trunc(problem.column) || 1, 1), maxCol);
		// From where the reader gave up to the end of that line; a fault at the line's end marks the whole line.
		const from = column >= maxCol ? model.getLineFirstNonWhitespaceColumn(line) || 1 : column;
		publishFindings(model, XML_OWNER, [{ line, column: from, endLine: line, endColumn: Math.max(maxCol, from + 1), severity: 1, message: problem.message, code: "xml", source: "docs" }]);
	};
	const changes = model.onDidChangeContent(() => {
		clearTimeout(timer);
		timer = setTimeout(run, 400);
	});
	model.onWillDispose(() => {
		clearTimeout(timer);
		changes.dispose();
		publishFindings(model, XML_OWNER, null);
	});
	run();
}
