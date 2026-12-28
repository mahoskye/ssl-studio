// The columns a script or a data source asks for that the project's own tables do not have, shown in Problems. An
// extra of the IDE's own (ADR 0026): where the project describes no table it does nothing, and asks no one anything.
import { createEffect, createRoot, createSignal, untrack } from "solid-js";
import { languageFor } from "../shared/languages";
import { isDataSourceName, lineStarts, type LexToken } from "../shared/lexicalTokens";
import { baseName } from "../shared/paths";
import type { DocFile } from "../shared/protocol";
import { hasSchemaTables, schemaDocKeys } from "../shared/schemaIndex";
import { SEARCH_LIMIT } from "../shared/searchPattern";
import { sqlBodyStart } from "../shared/sqlDataSource";
import { changesIn, changesSought, KnownTables, readSql, sqlInStrings, tablesChangedIn, tablesDescribedIn, tablesSaidIn, type ColumnNote, type SqlRead, type TableSaid } from "../shared/unknownColumns";
import { backend } from "./backend";
import { monaco } from "./editor/monaco";
import { sslFacts } from "./lsp/facts";
import { lspDocOpenEpoch, lspReadyEpoch, publishFindings, session, type Diagnostic } from "./lsp/session";
import { docs } from "./project";
import { canonical, documents } from "./state";

const OWNER = "columns";
/** How long nothing is typed before a text is looked at, in milliseconds: as long as for a data file. */
const SETTLED = 500;
/** SQL longer than this is no query but what a database was written out to. */
const MAX_SQL = 1_000_000;

/** A schema file that is open was written in: what is not saved yet counts, as it does where a column is explained. */
const [tablesWritten, setTablesWritten] = createSignal(0);

/** Whether a text can hold a query at all: most scripts hold none, and the server is not asked about those. */
const mayAsk = (text: string) => /\b(?:select|update|delete)\b/i.test(text);

const openAt = (path: string) => {
	const model = documents.get(canonical(path))?.model;
	return model && !model.isDisposed() ? model : null;
};
const textAt = async (path: string): Promise<string | null> => openAt(path)?.getValue() ?? backend.read(path).then((file) => (file.binary ? null : file.text), () => null);
const unsure = (name: string): TableSaid => ({ schema: "", name, words: new Set(), says: "unsure" });

/** What each schema document says, for as long as it is the same text. */
const kept = new Map<string, { model: monaco.editor.ITextModel | null; stamp: number | undefined; said: TableSaid[] }>();
async function saidBy(doc: DocFile): Promise<TableSaid[]> {
	const model = openAt(doc.path);
	const stamp = model ? model.getVersionId() : doc.mtime;
	const have = kept.get(doc.path);
	if (have && have.model === model && have.stamp === stamp) return have.said;
	const text = await textAt(doc.path);
	// What cannot be read may say anything of its tables.
	if (text === null) return schemaDocKeys(doc).map(unsure);
	const said = tablesDescribedIn(doc, text);
	if (kept.size >= 2000) kept.clear();
	if (stamp !== undefined) kept.set(doc.path, { model, stamp, said });
	return said;
}

/** What is made of one list of the project's documents. A save brings a new list, and all of this is asked again. */
type Listed = { byTable: Map<string, DocFile[]>; changed: Map<string, Promise<TableSaid[]>> };
const listed = new WeakMap<readonly DocFile[], Listed>();
function listedFrom(files: readonly DocFile[]): Listed {
	const have = listed.get(files);
	if (have) return have;
	const byTable = new Map<string, DocFile[]>();
	for (const doc of files) for (const key of schemaDocKeys(doc)) (byTable.get(key) ?? byTable.set(key, []).get(key)!).push(doc);
	const made = { byTable, changed: new Map() };
	listed.set(files, made);
	return made;
}

/** Files that may change a table: scripts, also as they are exported ("Update7.ssl.txt"), and SQL. */
const MAY_CHANGE = ["ssl", "srvscr", "ds"].flatMap((end) => [`*.${end}`, `*.${end}.txt`]).concat("*.sql", "*.ddl", "*.pks", "*.pkb", "*.pls").join(", ");
/** What the project's scripts and SQL change of these tables: an update that adds a column often lies outside the schema folder alone. */
async function changesOf(names: readonly string[]): Promise<TableSaid[]> {
	const scan = await backend.searchScan(changesSought(names), { regex: true, caseSensitive: false, include: MAY_CHANGE }).catch(() => null);
	if (!scan || scan.timedOut || scan.hits.length >= SEARCH_LIMIT) return names.map(unsure);
	const found = await Promise.all(
		[...new Set(scan.hits.map((hit) => hit.path))].map(async (path) => {
			const text = await textAt(path);
			if (text === null) return names.map(unsure);
			// One of the schema folder has been read already.
			const doc = untrack(docs).find((each) => each.group === "schema" && canonical(each.path) === canonical(path));
			return changesIn(names, text, languageFor(path) !== "sql" ? [] : doc ? await saidBy(doc) : tablesSaidIn(text));
		}),
	);
	return found.flat();
}

/** Holds what a text asks for against the tables it names. The rest of the project is searched only where something would be said. */
async function notesOf(sql: SqlRead): Promise<ColumnNote[]> {
	const { byTable, changed } = listedFrom(untrack(docs));
	const described = new Set([...sql.tables].flatMap((name) => byTable.get(name) ?? []));
	if (!described.size) return [];
	const said = (await Promise.all([...described].map(saidBy))).flat();
	const notes = sql.notes(new KnownTables(said));
	if (!notes.length) return notes;
	const names = [...new Set(notes.flatMap((note) => note.tables.map((table) => table.toLowerCase())))];
	const fresh = names.filter((name) => !changed.has(name));
	if (fresh.length) {
		const asked = changesOf(fresh);
		for (const name of fresh) changed.set(name, asked);
	}
	const more = (await Promise.all(new Set(names.map((name) => changed.get(name)!)))).flat();
	return more.length ? sql.notes(new KnownTables([...said, ...more])) : notes;
}

/** The SQL of a text. `lexical` is what the language server read in it as SSL; without that a script is not looked at. */
function sqlOf(text: string, path: string, language: string, lexical: readonly LexToken[] | null): SqlRead | null {
	const body = isDataSourceName(path) ? sqlBodyStart(text, lexical) : language === "sql" ? 0 : null;
	if (body !== null) {
		const from = lineStarts(text)[body]!;
		return text.length - from > MAX_SQL ? null : readSql([{ from, sql: text.slice(from) }]);
	}
	return lexical && language === "ssl" ? readSql(sqlInStrings(text, lexical), tablesChangedIn(text, lexical)) : null;
}

/** A warning and no more: the script may be right and the description old. */
function findings(text: string, notes: readonly ColumnNote[]): Omit<Diagnostic, "uri">[] {
	if (!notes.length) return [];
	const starts = lineStarts(text);
	const place = (offset: number) => {
		const line = starts.findLastIndex((start) => start <= offset);
		return { line: line + 1, column: offset - starts[line]! + 1 };
	};
	return notes.map(({ from, to, message }) => {
		const { line, column } = place(from);
		return { line, column, endLine: line, endColumn: column + to - from, severity: 2, message, code: "unknown-column", source: "schema" };
	});
}

/** What is to be said of a text that may not be open anywhere, for the agent's tools. */
export async function columnFindings(text: string, path: string): Promise<Omit<Diagnostic, "uri">[]> {
	const language = languageFor(path);
	if ((language !== "ssl" && language !== "sql") || !untrack(() => hasSchemaTables(docs())) || !mayAsk(text)) return [];
	const lexical = language === "ssl" ? await session.scratchLexical(text, baseName(path)).catch(() => null) : null;
	const sql = sqlOf(text, path, language, lexical);
	return sql ? findings(text, await notesOf(sql)) : [];
}

/** Follows a script, a data source or a file of SQL that is open. */
export function trackColumns(model: monaco.editor.ITextModel, path: string) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let last = 0;
	let shown = false;
	let typed = false;
	let read: { version: number; sql: SqlRead } | undefined;
	const show = (list: Omit<Diagnostic, "uri">[]) => {
		if (!list.length && !shown) return;
		shown = list.length > 0;
		publishFindings(model, OWNER, list);
	};
	const check = async () => {
		const mine = ++last;
		if (model.isDisposed()) return;
		if (!untrack(() => hasSchemaTables(docs())) || !mayAsk(model.getValue())) return show([]);
		const version = model.getVersionId();
		if (read?.version !== version) {
			read = undefined;
			const language = model.getLanguageId();
			// Asked by the model itself, so that the answer is the one other parts of the IDE have for this text.
			const own = monaco.editor.getModel(model.uri) ?? model;
			const lexical = language === "ssl" ? (await sslFacts(own)).lexical : isDataSourceName(path) ? await session.lexicalTokens(own).catch(() => null) : null;
			if (mine !== last || model.isDisposed() || model.getVersionId() !== version) return;
			const sql = sqlOf(model.getValue(), path, language, lexical);
			if (!sql) return show([]);
			read = { version, sql };
		}
		const notes = await notesOf(read.sql);
		if (mine === last && !model.isDisposed() && model.getVersionId() === version) show(findings(model.getValue(), notes));
	};
	const soon = (first?: () => void) => {
		clearTimeout(timer);
		timer = setTimeout(() => {
			first?.();
			void check();
		}, SETTLED);
	};
	const describes = () => untrack(docs).some((doc) => doc.group === "schema" && canonical(doc.path) === path);
	const tables = () => void (describes() && setTablesWritten((n) => n + 1));
	const changes = model.onDidChangeContent(() => {
		typed = true;
		soon(tables);
	});
	const stopWatch = createRoot((dispose) => {
		createEffect(
			() => [docs(), tablesWritten(), lspReadyEpoch(), lspDocOpenEpoch()] as const,
			() => soon(),
			{ defer: true },
		);
		return dispose;
	});
	model.onWillDispose(() => {
		clearTimeout(timer);
		changes.dispose();
		stopWatch();
		publishFindings(model, OWNER, null);
		// Closed without being saved: the tables are again what the file says.
		if (typed) tables();
	});
	void check();
}
