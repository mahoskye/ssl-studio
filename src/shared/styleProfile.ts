// Style profile presets: values for the language server's `ssl` settings.
// The server owns what each option means (ADR 0003); these only choose.

/** The team's layout and limits (program decisions 0002, 0005, 0006). */
export const HOUSE_STYLE = {
	format: {
		indentStyle: "tab",
		blankLineBetweenBlocks: true,
		blankLinesBetweenProcs: 1,
		maxConsecutiveBlankLines: 1,
		trimTrailingWhitespace: true,
		builtinFunctionCase: "PascalCase",
		sql: { enabled: true, style: "canonicalCompact", keywordCase: "upper" },
	},
	diagnostics: {
		hungarianNotation: true,
		infoDiagnostics: true,
		maxScriptBytes: 50 * 1024,
		maxScriptCodeLines: 400,
		maxScriptProcedures: 12,
		// The Designer banner (decision 0005) closes with `*/;` by design.
		rules: { c_style_comment_closer: "off" },
	},
	// `sName:` and `aParameters:` are the same on every ExecFunction: the target's own parameters say more.
	inlayHints: { enabled: true, dispatcherParameters: false },
};

/**
 * The server's documented defaults (docs/configuration/CONFIGURATION.md in
 * starlims-lsp, section 10.4), shown for unset fields.
 */
export const SERVER_DEFAULTS = {
	format: {
		indentStyle: "tab",
		indentSize: 4,
		maxLineLength: 90,
		operatorSpacing: true,
		commaSpacing: true,
		semicolonEnforcement: true,
		blankLinesBetweenProcs: 1,
		blankLineBetweenBlocks: true,
		blankLinesBetweenSections: true,
		trimTrailingWhitespace: true,
		maxConsecutiveBlankLines: 2,
		builtinFunctionCase: "PascalCase",
		sql: { enabled: true, style: "canonicalCompact", keywordCase: "upper", identifierCase: "preserve" },
	},
	diagnostics: {
		hungarianNotation: false,
		hungarianTypes: false,
		unusedVariables: false,
		undeclaredVariables: false,
		sqlParams: false,
		unknownScripts: false,
		undeclaredAssignments: false,
		neverSetVariables: false,
		infoDiagnostics: false,
		maxBlockDepth: 4,
		maxProcedureCodeLines: 80,
		maxScriptBytes: 51200,
		maxScriptCodeLines: 400,
		maxScriptProcedures: 12,
	},
	inlayHints: { enabled: true, minParameterCount: 2, dispatcherParameters: true },
};

/** The same for the options that Settings has no field for, and that settings.json can hold. */
const SERVER_DEFAULTS_UNLISTED = {
	format: { sql: { indentSize: 4, maxLineLength: 90, detectSQLStrings: false } },
	diagnostics: { hungarianPrefixes: ["a", "b", "d", "fn", "n", "o", "s", "v"], globals: [], rules: {}, endpointPatterns: [] },
};

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => typeof value === "object" && value !== null && !Array.isArray(value);
const over = (base: Plain, top: Plain): Plain => {
	const out: Plain = { ...base };
	for (const [key, value] of Object.entries(top)) out[key] = isPlain(value) && isPlain(out[key]) ? over(out[key], value) : value;
	return out;
};

/**
 * `ssl` settings with every option in them. The server keeps the value an option had when a change leaves it out, so
 * a change that takes something away (the "server" preset after "house", a folder with fewer settings) has to name it.
 */
export const wholeStyle = (ssl: Plain): Plain => over(over(SERVER_DEFAULTS, SERVER_DEFAULTS_UNLISTED), ssl);

export type Field =
	| { path: string; label: string; kind: "boolean" }
	| { path: string; label: string; kind: "number"; min?: number; max?: number }
	| { path: string; label: string; kind: "choice"; options: string[] };

export const SECTIONS: { title: string; fields: Field[] }[] = [
	{
		title: "Layout",
		fields: [
			{ path: "format.indentStyle", label: "Indent with", kind: "choice", options: ["tab", "space"] },
			{ path: "format.indentSize", label: "Indent size (spaces)", kind: "number", min: 1, max: 8 },
			{ path: "format.maxLineLength", label: "Line length (0 is off)", kind: "number", min: 0, max: 200 },
			{ path: "format.operatorSpacing", label: "Spaces around operators", kind: "boolean" },
			{ path: "format.commaSpacing", label: "Space after commas", kind: "boolean" },
			{ path: "format.semicolonEnforcement", label: "Add missing semicolons", kind: "boolean" },
			{ path: "format.blankLinesBetweenProcs", label: "Blank lines between procedures", kind: "number", min: 0, max: 3 },
			{ path: "format.blankLineBetweenBlocks", label: "Blank line around blocks", kind: "boolean" },
			{ path: "format.blankLinesBetweenSections", label: "Blank line between sections", kind: "boolean" },
			{ path: "format.maxConsecutiveBlankLines", label: "Most blank lines in a row", kind: "number", min: 0, max: 5 },
			{ path: "format.trimTrailingWhitespace", label: "Trim trailing spaces", kind: "boolean" },
			{ path: "format.builtinFunctionCase", label: "Built-in function case", kind: "choice", options: ["PascalCase", "preserve"] },
		],
	},
	{
		title: "SQL",
		fields: [
			{ path: "format.sql.enabled", label: "Format SQL strings", kind: "boolean" },
			{ path: "format.sql.style", label: "SQL style", kind: "choice", options: ["canonicalCompact", "standard", "expanded"] },
			{ path: "format.sql.keywordCase", label: "SQL keyword case", kind: "choice", options: ["upper", "lower", "preserve"] },
			{ path: "format.sql.identifierCase", label: "SQL identifier case", kind: "choice", options: ["preserve", "lower", "upper"] },
		],
	},
	{
		title: "Checks",
		fields: [
			{ path: "diagnostics.hungarianNotation", label: "Hungarian notation", kind: "boolean" },
			{ path: "diagnostics.hungarianTypes", label: "Hungarian prefixes match types", kind: "boolean" },
			{ path: "diagnostics.unusedVariables", label: "Unused variables", kind: "boolean" },
			{ path: "diagnostics.undeclaredVariables", label: "Undeclared variables", kind: "boolean" },
			{ path: "diagnostics.undeclaredAssignments", label: "Assigned but declared nowhere", kind: "boolean" },
			{ path: "diagnostics.neverSetVariables", label: "Read but never given a value", kind: "boolean" },
			{ path: "diagnostics.sqlParams", label: "?Name? in SQL with no such variable", kind: "boolean" },
			{ path: "diagnostics.unknownScripts", label: "Calls to scripts not in the workspace", kind: "boolean" },
			{ path: "diagnostics.infoDiagnostics", label: "Info-level findings", kind: "boolean" },
			{ path: "diagnostics.maxBlockDepth", label: "Deepest nesting", kind: "number", min: 1, max: 12 },
			{ path: "diagnostics.maxProcedureCodeLines", label: "Procedure code lines", kind: "number", min: 10, max: 2000 },
			{ path: "diagnostics.maxScriptBytes", label: "Script size in bytes (0 is off)", kind: "number", min: 0, max: 1048576 },
			{ path: "diagnostics.maxScriptCodeLines", label: "Script code lines", kind: "number", min: 50, max: 10000 },
			{ path: "diagnostics.maxScriptProcedures", label: "Procedures per script", kind: "number", min: 1, max: 200 },
		],
	},
	{
		title: "Hints",
		fields: [
			{ path: "inlayHints.enabled", label: "Parameter name hints", kind: "boolean" },
			{ path: "inlayHints.minParameterCount", label: "Hints from this many parameters", kind: "number", min: 1, max: 10 },
			{ path: "inlayHints.dispatcherParameters", label: "DoProc's and ExecFunction's own two names", kind: "boolean" },
		],
	},
];

export const RULE_LEVELS = ["default", "off", "hint", "info", "warning", "error"] as const;

export type PathKey = string | readonly string[];

const UNSAFE_PATH_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function toKeys(path: PathKey): readonly string[] {
	return typeof path === "string" ? path.split(".") : path;
}

export function getPath(object: any, path: PathKey): any {
	return toKeys(path).reduce(
		(o, k) => (o != null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined),
		object,
	);
}

export function setPath(object: any, path: PathKey, value: any): any {
	const keys = toKeys(path);
	const copy = structuredClone(object ?? {});
	if (!keys.length || keys.some((k) => UNSAFE_PATH_KEYS.has(k))) return copy;
	if (value === undefined) {
		const trail: { parent: any; key: string }[] = [];
		let o = copy;
		for (let i = 0; i < keys.length - 1; i++) {
			const k = keys[i]!;
			if (!o || typeof o !== "object" || !Object.prototype.hasOwnProperty.call(o, k)) return copy;
			trail.push({ parent: o, key: k });
			o = o[k];
		}
		if (o && typeof o === "object") {
			delete o[keys[keys.length - 1]!];
		}
		// Prune empty parent objects so clearing all fields leaves `{}` and disables "Clear overrides".
		for (let i = trail.length - 1; i >= 0; i--) {
			const { parent, key } = trail[i]!;
			const child = parent[key];
			if (child && typeof child === "object" && !Array.isArray(child) && Object.keys(child).length === 0) {
				delete parent[key];
			} else {
				break;
			}
		}
		return copy;
	}
	let o = copy;
	for (const k of keys.slice(0, -1)) {
		o = o[k] = typeof o[k] === "object" && o[k] && !Array.isArray(o[k]) ? o[k] : {};
	}
	o[keys[keys.length - 1]!] = value;
	return copy;
}
