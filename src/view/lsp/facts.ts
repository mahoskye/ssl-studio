// What the language server says of an SSL text, for the parts of the IDE that look for names in one: where its
// comments are, and which words are the language's own. The IDE reads no SSL itself (ADR 0003). An answer is kept
// for the version of the text it was read from, and asked again when the text or the server changes.
import { createSignal } from "solid-js";
import { languageFor } from "../../shared/languages";
import { isDataSourceName, NO_FACTS, withoutComments, type LexToken, type SslFacts } from "../../shared/lexicalTokens";
import { baseName } from "../../shared/paths";
import type { monaco } from "../editor/monaco";
import { sslCommentSpans } from "../editor/textmate";
import { lspDocOpenEpoch, lspReadyEpoch, session } from "./session";

type Kept = { version: number; epoch: number; docOpen: boolean; asked: Promise<SslFacts>; facts?: SslFacts };
const kept = new WeakMap<monaco.editor.ITextModel, Kept>();
const [arrived, setArrived] = createSignal(0);

const orNull = <T>(asked: Promise<T | null>): Promise<T | null> => asked.catch(() => null);

function entryFor(model: monaco.editor.ITextModel): Kept | null {
	if (model.isDisposed() || model.getLanguageId() !== "ssl") return null;
	const epoch = lspReadyEpoch();
	if (epoch <= 0) return null;
	// Track document opens so reactive readers (`sslFactsNow`) retry as soon as `session.open(model)` runs.
	lspDocOpenEpoch();
	const version = model.getVersionId();
	const docOpen = session.hasOpen(model);
	const have = kept.get(model);
	if (have && have.version === version && have.epoch === epoch && have.docOpen === docOpen) return have;
	let failed = false;
	const safe = <T>(asked: Promise<T | null>): Promise<T | null> =>
		asked.catch(() => {
			failed = true;
			return null;
		});
	const entry: Kept = { version, epoch, docOpen, asked: Promise.resolve(NO_FACTS) };
	entry.asked = Promise.all([safe(session.lexicalTokens(model)), safe(session.nameTokens(model))]).then(([lexical, names]) => {
		// An answer for a text, language, or server epoch that has since changed says nothing of the text as it is.
		const stillValid =
			!model.isDisposed() &&
			model.getLanguageId() === "ssl" &&
			model.getVersionId() === version &&
			lspReadyEpoch() === epoch;
		const facts = stillValid ? { lexical, names } : NO_FACTS;
		// Never permanently cache stale answers, RPC failures, or pre-didOpen all-null results so recovery retries cleanly.
		if (!stillValid || failed || (lexical === null && names === null)) {
			if (kept.get(model) === entry) kept.delete(model);
			return facts;
		}
		entry.facts = facts;
		if (kept.get(model) === entry) setArrived((n) => n + 1);
		return facts;
	});
	kept.set(model, entry);
	return entry;
}

/** What the server says of a model's text as it is now. Each part is null where the server could not say. */
export function sslFacts(model: monaco.editor.ITextModel): Promise<SslFacts> {
	return entryFor(model)?.asked ?? Promise.resolve(NO_FACTS);
}

/**
 * The same, for a reader that cannot wait: what is known now, and undefined while it is being asked. The read is
 * tracked, so a memo that got undefined runs again when the answer has come.
 */
export function sslFactsNow(model: monaco.editor.ITextModel): SslFacts | undefined {
	arrived();
	const entry = entryFor(model);
	return entry ? entry.facts : NO_FACTS;
}

/**
 * A text without its comments (`withoutComments`), with the grammar highlighting reads as what stands in for a
 * server that could not say. `path` is the file's: a data source's SQL comments are taken out too.
 */
const plain = (text: string, language: string, lexical: readonly LexToken[] | null | undefined, path: string) =>
	withoutComments(text, language, lexical, (lines) => sslCommentSpans(lines), isDataSourceName(path));

type Selection = { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };

function cut(model: monaco.editor.ITextModel, whole: string, selection?: Selection | null): string {
	if (!selection) return whole;
	const from = model.getOffsetAt({ lineNumber: selection.startLineNumber, column: selection.startColumn });
	const to = model.getOffsetAt({ lineNumber: selection.endLineNumber, column: selection.endColumn });
	return whole.slice(Math.min(from, to), Math.max(from, to));
}

/** An open document's text, or a selection of it, without its comments. */
export async function searchableText(model: monaco.editor.ITextModel, selection?: Selection | null): Promise<string> {
	if (model.isDisposed()) return "";
	const text = model.getValue();
	const version = model.getVersionId();
	const language = model.getLanguageId();
	const lexical = language === "ssl" ? (await sslFacts(model)).lexical : null;
	if (model.isDisposed()) return "";
	// The answer is for the text & language as they were when asked. If either moved on, the grammar/SQL scanner reads the new one.
	const latest = model.getValue();
	const latestLang = model.getLanguageId();
	const reuseLexical = latestLang === language && model.getVersionId() === version && latest === text ? lexical : null;
	return cut(model, plain(latest, latestLang, reuseLexical, model.uri.path), selection);
}

/** The same for a reader that cannot wait (`sslFactsNow`): the grammar's comments until the server's have come. */
export function searchableTextNow(model: monaco.editor.ITextModel, selection?: Selection | null): string {
	if (model.isDisposed()) return "";
	const language = model.getLanguageId();
	const lexical = language === "ssl" ? sslFactsNow(model)?.lexical : null;
	return cut(model, plain(model.getValue(), language, lexical, model.uri.path), selection);
}

/** The text of a file that is not open, without its comments. The server is given the text under the file's own name. */
export async function searchableFileText(text: string, path: string): Promise<string> {
	const language = languageFor(path);
	const lexical = language === "ssl" ? await orNull(session.scratchLexical(text, baseName(path))) : null;
	return plain(text, language, lexical, path);
}

/** Whether a piece of a text lies in a comment: its line (from 1), its first character (from 0) and its length, as a `LinkTo` has them. */
export type InComment = (line: number, column: number, length: number) => boolean;

/**
 * Where the comments of a text are, for the links kept in them. The text is a file's, open or not. The server is
 * asked only while it runs and answers: a file is not held back from being moved or deleted by one that does not,
 * and the grammar's comments stand in for its answer.
 *
 * A data source's body may be SSL or SQL, and only the server can tell. Without its answer a place there is in a
 * comment only if it is one in both: the grammar takes SQL's `/* ... *\/` for an SSL comment that runs on to a `;`.
 */
export async function commentsIn(text: string, path: string): Promise<InComment> {
	const language = languageFor(path);
	const asks = language === "ssl" && lspReadyEpoch() > 0 && session.answering;
	const lexical = asks ? await orNull(session.scratchLexical(text, baseName(path))) : null;
	const eitherLanguage = language === "ssl" && !lexical && isDataSourceName(path);
	const readings = eitherLanguage
		? [withoutComments(text, "ssl", null, (lines) => sslCommentSpans(lines)), withoutComments(text, "sql", null)]
		: [plain(text, language, lexical, path)];
	const was = text.split(/\r?\n/);
	const now = readings.map((reading) => reading.split(/\r?\n/));
	// A comment is written over with spaces and nothing else is changed, so what was there and is now blank was in one.
	return (line, column, length) => {
		const piece = was[line - 1]?.slice(column, column + length) ?? "";
		return piece.trim() !== "" && now.every((lines) => lines[line - 1]!.slice(column, column + length).trim() === "");
	};
}
