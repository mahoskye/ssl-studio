// What code a model wrote is judged by, beyond what the editor shows while someone types.
import { backend } from "../backend";
import { session } from "./session";

/** An unused variable is not among them: it is no fault in what the code does. */
const STRICT_CODES = new Set(["undeclared_variable", "invalid_sql_param"]);

/**
 * The strict check's findings that matter here, whatever the style profile has on for the editor: a model makes up
 * names, and nothing else says so before the script runs. A name the profile lists as a global is declared.
 */
export async function strictly(text: string, codes: ReadonlySet<string> = STRICT_CODES) {
	const found = await backend.strictFindings(text);
	const listed = (session.sslSettings() as { diagnostics?: { globals?: unknown } }).diagnostics?.globals;
	const globals = new Set((Array.isArray(listed) ? listed : []).map((g) => String(g).toLowerCase()));
	return (found ?? []).filter((f) => codes.has(f.code) && !globals.has(/'([^']+)'/.exec(f.message)?.[1]?.toLowerCase() ?? ""));
}

/** A comment that runs on takes the code below it out of the script. The server warns of it; in code a model wrote it is an error. */
const SWALLOWS = new Set(["comment_swallows_code", "comment_runs_into_code"]);

/** Said of a call to a name the server does not know: the name of a function here that was made up, or one from before this STARLIMS. */
export const UNKNOWN_CALL = "direct_procedure_call";

/**
 * The language server's findings in a text, with those of the strict check among them. With `before`, what the text
 * was changed from (empty for a new file), a name that nothing declares and a function that nobody knows are errors
 * where the change brought them in: a model makes such names up, and in a script that had them they are the house's own.
 */
export async function analyzeStrictly(text: string, name?: string, before?: string) {
	const [found, strict] = await Promise.all([session.analyze(text, name), strictly(text).catch(() => [])]);
	// Where the style profile has these checks on, the editor's answer holds the same findings.
	const known = new Set(found.diagnostics.map((d) => `${d.line} ${d.message}`));
	const all = [...found.diagnostics.map((d) => (SWALLOWS.has(d.code ?? "") ? { ...d, severity: 1 } : d)), ...strict.filter((d) => !known.has(`${d.line} ${d.message}`))];
	const suspect = (d: { code?: string }) => d.code === UNKNOWN_CALL || STRICT_CODES.has(d.code ?? "");
	if (before === undefined || !all.some((d) => d.severity > 1 && suspect(d))) return { ...found, diagnostics: all };
	const had = before.trim() ? await Promise.all([session.analyze(before, name).then((b) => b.diagnostics, () => []), strictly(before).catch(() => [])]) : [];
	const old = new Set(had.flat().map((d) => d.message));
	return { ...found, diagnostics: all.map((d) => (suspect(d) && !old.has(d.message) ? { ...d, severity: 1 } : d)) };
}
