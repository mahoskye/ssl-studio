// Curated public-safe SSL Studio Starter Pack, STARLIMS 12 prompt guardrails,
// and starlims-lsp diagnostic fix hints (ADR 0058).
// Aligned with canonical STARLIMS 12 SSL style-guide rules; zero SSL parsing,
// zero hardcoded machine paths, zero private data, and zero {file:...}/{env:...} macros.
import type { AgentCustomizationsSnapshot, CustomizationKind, CustomizationScope } from "./agentCustomizations";
import { frontMatter } from "./frontMatter";

export const SSL_STARTER_PACK_VERSION = "1.0.0";

export type StarterPackItem = {
	id: string;
	kind: CustomizationKind;
	slug: string;
	name: string;
	description: string;
	content: string;
};

export type StarterPackInstallResult = {
	scope: CustomizationScope;
	written: string[];
	skipped: string[];
	total: number;
};

export type StarterPackStatus = {
	total: number;
	installed: number;
	missing: number;
	byKind: Record<CustomizationKind, { total: number; installed: number }>;
};

export type SslMcpSetupResult =
	| { configured: true; id: string; command: string; args: string[]; entryPath: string; runtime: "node" | "bun" }
	| { configured: false; cancelled?: boolean };

/**
 * Compact STARLIMS 12 SSL essentials guardrail injected into automated Planning Mode
 * and Tidy prompts (and shipped as an applyTo rule) so both local and frontier models
 * avoid non-SSL syntax hallucinations.
 */
export const SSL_ESSENTIALS_GUARDRAIL = [
	"STARLIMS 12 SSL NON-NEGOTIABLES (never invent non-SSL syntax):",
	"- Uppercase colon keywords only (:IF, :ELSE, :ENDIF, :FOR ... :NEXT, :WHILE ... :ENDWHILE, :BEGINCASE/:CASE/:OTHERWISE/:EXITCASE/:ENDCASE, :TRY/:CATCH/:FINALLY/:ENDTRY, :PARAMETERS, :DEFAULT, :DECLARE, :RETURN, :PROCEDURE/:ENDPROC).",
	"- End every statement, condition-bearing keyword line (:IF cond;, :WHILE cond;, :FOR i := 1 :TO n;), and comment (/* note;) with a semicolon. Never put a semicolon inside comment text, and never close comments with */.",
	"- Assignment is := (never =). Exact string equality is == (= is prefix-matching for strings). Absent value is NIL; booleans are .T. and .F.; logical ops are .AND., .OR., .NOT..",
	"- Declare locals with :DECLARE (bare names only, no := initializer). :PARAMETERS must be first; :DEFAULT immediately follows :PARAMETERS (except .ds files, which use inline :PARAMETERS x := default;).",
	"- Arrays use braces {a, b} (never [a, b]) and are 1-based (1 .. ALen(aItems)); .NET collections via colon access (oDs:Tables[0]) are 0-based.",
	"- Call same-file procedures with DoProc(\"ProcName\", {args}), external scripts with ExecFunction(\"Cat.Script.Proc\", {args}), class methods/fields with Me:Member / Base:Member, built-in classes with Email{}, and user classes with CreateUdObject(\"Cat.Class\"). Never call custom procedures bare.",
	"- :TRY requires :CATCH and/or :FINALLY (never bare :TRY/:ENDTRY); max one :CATCH; never :RETURN/:EXITFOR/:EXITWHILE/:LOOP inside :FINALLY; call GetLastSSLError() + ClearLastSSLError() in :CATCH.",
	"- SQL safety: SQLExecute uses named ?sVar? markers (never a values array arg); LSelect/LSelect1/LSearch/RunSQL/GetDataSet use positional ? with a values array in the signature slot; GetSSLDataset and SQL .ds use @name.",
].join("\n");

// Keys match starlims-lsp's canonical rule codes in internal/providers/diagnostic_codes.go 1:1.
const DIAGNOSTIC_HINTS: Record<string, string> = {
	// Comments
	comment_termination:
		"SSL comments end with ';'. Add the missing ';' terminator so the comment does not swallow following code.",
	comment_text_after_terminator:
		"SSL comments end at the FIRST semicolon; remove any ';' inside comment text (use ',' or '-' instead) and end the comment with a single ';'.",
	comment_swallows_code:
		"An unclosed '/*' comment is swallowing code on following lines; terminate the comment with ';' on the line where it belongs.",
	comment_runs_into_code:
		"Terminate the '/*' comment with its own ';' so it does not run into and silently swallow the following statement.",
	c_style_comment_closer:
		"SSL comments close with ';' alone, never '*/' or '; */'.",

	// Keywords, syntax & blocks
	keyword_uppercase:
		"SSL keywords are case-sensitive and must be uppercase (e.g. :IF, :ENDIF, :PROCEDURE, :RETURN).",
	unknown_keyword:
		"Use valid uppercase colon-prefixed SSL keywords (:FOR closes with :NEXT;, :CLASS has no :ENDCLASS;).",
	endfor_invalid:
		"SSL :FOR loops close with :NEXT;, never :ENDFOR;.",
	endclass_invalid:
		"SSL :CLASS runs to the end of the file and has no :ENDCLASS; closer; remove :ENDCLASS;.",
	unexpected_token:
		"Check for a missing ';' statement terminator, unbalanced delimiters, or stray punctuation near this token.",
	missing_semicolon:
		"End every SSL statement (including the last statement in a file and each SQL data-source header directive) with a semicolon ';'.",
	unterminated_string:
		"Close the string literal with its matching delimiter (\", ', or ]) before the end of the statement.",
	unclosed_block:
		"Close every opened SSL block (:IF/:ENDIF;, :FOR/:NEXT;, :WHILE/:ENDWHILE;, :BEGINCASE/:ENDCASE;, :TRY/:ENDTRY;, :PROCEDURE/:ENDPROC;).",
	unmatched_block_end:
		"Remove the stray block closer or add the missing opening keyword (:IF, :FOR, :WHILE, :BEGINCASE, :TRY, :PROCEDURE).",
	mismatched_block_end:
		"Match each block closer with its nearest open block (:IF/:ENDIF;, :FOR/:NEXT;, :WHILE/:ENDWHILE;, :BEGINCASE/:ENDCASE;, :TRY/:ENDTRY;).",

	// Operators & comparisons
	assignment_in_condition:
		"Use == (exact comparison) or = inside :IF/:WHILE/:CASE conditions, never the := assignment operator.",
	bare_logical_operator:
		"SSL logical operators require dots: .AND., .OR., and .NOT. (never bare AND, OR, NOT).",
	glued_logical_operator:
		"Add a space before .AND., .OR., or .NOT. after an identifier, number, or colon keyword (SSL reads `nA.AND.nB` as one identifier).",
	not_preferred_operator:
		"Prefer != over <> or # for inequality in STARLIMS 12 SSL.",
	invalid_operator_sequence:
		"Use valid SSL operators (:= for assignment, == for exact equality, != for inequality — never === or !==).",
	equals_vs_strict_equals:
		"Use == for exact string equality; = performs prefix matching on strings in SSL.",
	equals_empty_string:
		"Use Empty(sVal) or sVal == \"\" for empty-string checks; `sVal = \"\"` is always .T. because every string starts with \"\".",
	parenthesize_negated_comparison:
		"Parenthesize negated comparisons as `.NOT. (a == b)` because `.NOT.` binds tightly.",
	nil_not_empty_string:
		"Compare absent values with NIL or Empty(v), not \"\" when the value may be NIL.",
	nil_in_operations:
		"Guard values that may be NIL with Empty() or `v != NIL` before string/numeric operations.",

	// Declarations & variables
	parameters_first:
		"Place :PARAMETERS as the very first declaration statement in a script or :PROCEDURE.",
	default_after_parameters:
		"Place :DEFAULT statements immediately after :PARAMETERS and before :DECLARE.",
	default_on_declare_line:
		"Never put :DEFAULT on a :DECLARE line; :DEFAULT applies only to :PARAMETERS immediately after :PARAMETERS.",
	declare_initializer:
		"SSL :DECLARE accepts bare variable names only (no := initializer); assign initial values in separate statements.",
	empty_parameters:
		"Omit :PARAMETERS when a script or procedure takes no parameters.",
	undeclared_variable:
		"Declare every local variable with :DECLARE (bare identifiers only, no := initializer) before use, or verify parameter spelling.",
	unused_variable:
		"Remove unused :DECLARE locals or use them in the procedure body.",
	redeclare_is_noop:
		"Remove the duplicate :DECLARE; redeclaring a variable in SSL is a no-op and does not reset its value.",
	hungarian_type_mismatch:
		"Align the variable's Hungarian prefix (s string, n numeric, b boolean, d date, a array, o object, fn code block, v variant) with the type assigned to it.",

	// Calls, procedures & classes
	duplicate_procedure:
		"Give each :PROCEDURE a unique name (case-insensitive) within the file and its :INCLUDEd scripts.",
	unknown_procedure:
		"Verify the DoProc, ExecFunction, or method target exists in this script, class hierarchy, or workspace.",
	unknown_method:
		"Call only declared methods (or built-in object methods) on Me:; declare the method or fix the spelling.",
	direct_procedure_call:
		"Bare Name(...) calls built-in functions only; invoke same-file procedures with DoProc(\"Name\", {args}) or external scripts with ExecFunction(\"Category.Script.Name\", {args}).",
	doproc_in_class:
		"DoProc cannot call bare procedure names inside :CLASS methods; use Me:Method(...) or Base:Method(...).",
	doproc_args_not_array_literal:
		"Pass arguments to DoProc/ExecFunction inside an SSL brace array literal {arg1, arg2}, or omit the second argument when passing none.",
	execfunction_class_target:
		"Never call ExecFunction against a :CLASS file; instantiate it with CreateUdObject(\"Category.ClassName\", {args}) and call methods via oObj:Method().",
	execfunction_missing_quotes:
		"Pass the target script/procedure name to ExecFunction/DoProc as a quoted string literal (e.g. \"Category.Script.Proc\").",
	class_instantiation_curly:
		"Instantiate built-in SSL classes with curly braces (ClassName{}), never parentheses (ClassName()).",
	createudobject_builtin_misuse:
		"Instantiate built-in classes with curly braces (e.g. Email{}) instead of CreateUdObject().",
	dot_property_access:
		"Access SSL and .NET object members with colon notation (oObj:Prop), never dot notation (oObj.Prop).",
	unqualified_field_read:
		"Inside :CLASS methods, qualify class field reads with Me:fieldName (or Base:fieldName for inherited fields).",
	unqualified_field_assignment:
		"Inside :CLASS methods, qualify class field assignments with Me:fieldName := ... (or Base:fieldName := ...).",
	constructor_return_value:
		"Do not return a value from :PROCEDURE Constructor; constructors initialize Me: fields and return implicitly.",
	inherit_qualified_name:
		"Specify :INHERIT with a qualified Category.ClassName path.",
	me_outside_class:
		"Me: is only valid inside methods of a :CLASS file.",
	base_outside_class:
		"Base: is only valid inside methods of a :CLASS file that declares :INHERIT.",
	base_requires_inherit:
		"Base: requires an :INHERIT declaration in the :CLASS file.",
	one_class_per_file:
		"Declare only one :CLASS per file (a :CLASS runs to the end of the file).",

	// Control flow & error handling
	prefer_exitcase:
		"End each :CASE and :OTHERWISE branch with :EXITCASE; as its final direct statement.",
	exitcase_last_in_branch:
		"Place :EXITCASE; as the final direct statement of its :CASE/:OTHERWISE branch (never inside an :IF or followed by more statements).",
	exitcase_after_return:
		"Remove unreachable :EXITCASE; placed immediately after :RETURN;.",
	try_requires_handler:
		"Every :TRY block must have at least one :CATCH or :FINALLY clause before :ENDTRY;.",
	try_structure:
		"Structure error blocks as :TRY; ... :CATCH; ... :FINALLY; ... :ENDTRY; with properly nested clauses.",
	single_catch:
		"SSL :TRY blocks allow at most one :CATCH; clause.",
	single_finally:
		"SSL :TRY blocks allow at most one :FINALLY; clause.",
	finally_empty:
		"Remove empty :FINALLY; clauses or add cleanup logic.",
	catch_order_before_finally:
		"Place :CATCH; before :FINALLY; inside a :TRY block.",
	return_in_finally:
		"Never place :RETURN inside :FINALLY; save the result and return after :ENDTRY; instead.",
	exitfor_in_finally:
		"Never place :EXITFOR inside :FINALLY; set a flag and exit the loop after :ENDTRY; instead.",
	exitwhile_in_finally:
		"Never place :EXITWHILE inside :FINALLY; set a flag and exit the loop after :ENDTRY; instead.",
	loop_in_finally:
		"Never place :LOOP inside :FINALLY; control loop flow after :ENDTRY; instead.",
	deprecated_keyword:
		"Replace legacy :ERROR/:RESUME error handling with structured :TRY/:CATCH/:FINALLY/:ENDTRY;.",
	mixed_error_handling_families:
		"Do not mix legacy :ERROR/:RESUME with :TRY/:CATCH in the same script; standardize on :TRY/:CATCH/:FINALLY/:ENDTRY;.",
	error_handler_structure:
		"Replace legacy :ERROR/:RESUME structure with :TRY/:CATCH/:ENDTRY; and call GetLastSSLError() + ClearLastSSLError().",
	iif_guard_ineffective:
		"IIf(bCond, vTrue, vFalse) evaluates BOTH branches eagerly; replace with :IF/:ELSE/:ENDIF; when guarding NIL, division by zero, or array bounds.",

	// Arrays & formatting
	zero_based_array_index:
		"SSL arrays are 1-based (start at index 1 through ALen(aArr)); only .NET collections accessed via colon (e.g. oDs:Tables[0]) are 0-based.",
	array_index_whole_number:
		"Use a 1-based integer expression for SSL array indexing.",
	spaced_skip_commas:
		"Remove spaces between consecutive skip-commas (write `,,` instead of `, ,`).",
	trailing_skip_commas:
		"Remove redundant trailing skip-commas before the closing ')'.",
	format_arg_not_array:
		"Pass format arguments as an SSL brace array literal `{arg1, arg2}`.",

	// SQL & data sources
	sql_injection:
		"Parameterize SQL values instead of concatenating variables into the SQL string (?sVar? for SQLExecute, positional '?' + values array for LSelect/RunSQL/LSearch).",
	invalid_sql_param:
		"Every ?varName? placeholder in SQLExecute must match an in-scope declared variable or parameter.",
	named_sql_param_unsupported:
		"Only SQLExecute supports ?varName? placeholders; use positional '?' with a values array for LSelect/LSelect1/LSearch/RunSQL/GetDataSet, or '@name' for GetSSLDataset.",
	complex_sql_placeholder:
		"SQLExecute ?var? placeholders accept simple variable names only; assign expressions or member reads to a local variable first.",
	udobject_array_in_clause:
		"Copy an object's array property to a local variable before using it in an SQLExecute `IN (?aIds?)` clause.",
	runsql_non_dml:
		"Use LSelect/LSelect1/SQLExecute for SELECT queries; RunSQL is for DML statements (INSERT/UPDATE/DELETE).",
	no_default_statements_in_datasource:
		"Data sources (.ds) use inline `:PARAMETERS sName := default;` instead of separate `:DEFAULT` statements.",
	datasource_default_required:
		"Every parameter in a data source (.ds) `:PARAMETERS` list must include an inline `:=` default value.",
	inline_default_outside_datasource:
		"Inline `:=` defaults on `:PARAMETERS` are valid only in `.ds` files; use separate `:DEFAULT` lines in server scripts.",
	datasource_sql_semicolon:
		"Remove statement-terminating semicolons from SQL data-source bodies.",
	datasource_undeclared_placeholder:
		"Declare every `@paramName` used in a SQL data source in its header `:PARAMETERS` list with an inline `:=` default.",
	datasource_sql_question_placeholder:
		"SQL data-source bodies use `@paramName` placeholders (declared in `:PARAMETERS`), not positional `?`.",
	datasource_repeated_parameters:
		"Combine all data-source parameters into a single `:PARAMETERS` statement at the top of the `.ds` file.",
	builder_directive_outside_datasource:
		"Data-source builder directives (:DSN, :TABLENAME, :NULLASBLANK, :INVARIANTDATECOLUMNS) are only valid in `.ds` files.",
	builder_directive_left_in_sql:
		"Write `:DSN`, `:TABLENAME`, and `:NULLASBLANK` once with `:=` and a single-word value ending in `;` (e.g. `:NULLASBLANK := false;`, not `.F.`).",
};

/** Canonical list of all starlims-lsp rule codes with built-in repair hints. */
export const DIAGNOSTIC_HINT_CODES: readonly string[] = Object.freeze(Object.keys(DIAGNOSTIC_HINTS));

/** Returns a concise STARLIMS-specific repair hint for a known starlims-lsp diagnostic rule code, or null. */
export function diagnosticFixHint(code: string | undefined): string | null {
	if (!code) return null;
	const key = code.trim().toLowerCase().replace(/-/g, "_");
	return Object.hasOwn(DIAGNOSTIC_HINTS, key) ? DIAGNOSTIC_HINTS[key]! : null;
}

export type DiagnosticLike = {
	line: number;
	column?: number;
	severity: number;
	code?: string;
	message: string;
	source?: string;
};

/** Formats one starlims-lsp diagnostic line with an optional actionable rule-code fix hint. */
export function formatDiagnosticWithHint(d: DiagnosticLike): string {
	const sev = d.severity === 1 ? "ERROR" : d.severity === 2 ? "WARN" : d.severity === 3 ? "INFO" : "HINT";
	const loc = d.column && d.column > 0 ? `Line ${d.line}:${d.column}` : `Line ${d.line}`;
	const slug = d.code ? ` [${d.code}]` : "";
	const hint = diagnosticFixHint(d.code);
	return `${sev} ${loc}${slug}: ${d.message}${hint ? ` — Hint: ${hint}` : ""}`;
}

/** Formats a bounded list of active file LSP diagnostics (errors first, then warnings) for prompt injection. */
export function formatDiagnosticsForPrompt(
	diagnostics: readonly DiagnosticLike[],
	fileLabel: string,
	maxItems = 25,
	maxChars = 2400,
): string {
	const actionable = diagnostics
		.filter((d) => d.severity <= 2)
		.sort((a, b) => a.severity - b.severity || a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
	if (!actionable.length) return "";
	const errors = actionable.filter((d) => d.severity === 1).length;
	const warnings = actionable.length - errors;
	const isSslLsp =
		/\.(ssl|srvscr|ds)$/i.test(fileLabel) ||
		actionable.every((d) => d.source === "ssl-lsp" || d.source === "starlims-lsp");
	const labelPrefix = isSslLsp ? "LIVE STARLIMS-LSP DIAGNOSTICS" : "LIVE DIAGNOSTICS";
	const header = `${labelPrefix} FOR ${fileLabel} (${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}):`;
	const lines: string[] = [header];
	let used = header.length;
	const limit = Math.min(actionable.length, maxItems);
	let shown = 0;
	for (let i = 0; i < limit; i++) {
		const row = `- ${formatDiagnosticWithHint(actionable[i]!)}`;
		if (used + row.length + 1 > maxChars && shown > 0) break;
		lines.push(row);
		used += row.length + 1;
		shown++;
	}
	if (actionable.length > shown) {
		lines.push(`- … and ${actionable.length - shown} more diagnostic(s)`);
	}
	return lines.join("\n");
}

// --- Curated Starter Pack Items (12 Skills, 5 Agents, 8 Commands, 3 Rules = 28 items) ---

const STARTER_SKILLS: StarterPackItem[] = [
	{
		id: "skill:ssl-new-procedure",
		kind: "skill",
		slug: "ssl-new-procedure",
		name: "ssl-new-procedure",
		description: "Author or scaffold a STARLIMS 12 SSL server script procedure following house conventions, safe SQL, and structured error handling.",
		content: `---
name: ssl-new-procedure
description: Author or scaffold a STARLIMS 12 SSL server script procedure following house conventions, safe SQL, and structured error handling.
---

# New SSL Procedure

Write a complete, production-ready STARLIMS 12 SSL server script procedure.

## Execution mode (SSL Studio & CLI)
- **SSL Studio sandbox / ReviewView:** Reply with the procedure in one fenced \`\`\`ssl block (do not attempt to write files). SSL Studio validates with \`starlims-lsp\` and opens ReviewView for user approval.
- **Interactive / CLI tools available:** Edit the target script directly, then run \`starlims-lsp\` / \`ssl_diagnose\` and \`ssl_format\` before finishing.

## Rules
1. Place \`:PARAMETERS\` first inside \`:PROCEDURE\`, followed immediately by \`:DEFAULT\` statements for optional parameters, then \`:DECLARE\` for locals (bare names only, no \`:=\` initializer). Omit \`:PARAMETERS\` when a procedure takes no arguments.
2. Follow Hungarian camelCase prefixes (\`s\` string, \`n\` numeric, \`b\` boolean, \`d\` date, \`a\` array, \`o\` object, \`fn\` code block, \`v\` variant) and PascalCase procedure names (<= 30 chars).
3. End every statement, condition line (\`:IF cond;\`, \`:WHILE cond;\`, \`:FOR i := 1 :TO n;\`), and comment (\`/* text;\`) with a semicolon. Never place \`;\` inside comment text, and never close comments with \`*/\`.
4. Use \`:=\` for assignment, \`==\` for exact string equality (\`=\` is prefix matching), \`NIL\`/\`.T.\`/\`.F.\`, \`.AND.\`/\`.OR.\`/\`.NOT.\`, and 1-based brace arrays \`{}\`.
5. Call same-file procedures via \`DoProc("Name", {args})\` and external scripts via \`ExecFunction("Category.Script.Proc", {args})\`. Never call custom procedures bare.
6. Parameterize SQL: \`SQLExecute\` uses \`?sVar?\` markers (never a values array argument); \`LSelect\`/\`LSelect1\`/\`LSearch\`/\`RunSQL\`/\`GetDataSet\` use positional \`?\` with a values array in the signature's parameter slot.
7. Wrap failure-prone boundaries in \`:TRY\`/\`:CATCH\`/\`:ENDTRY;\`, read \`GetLastSSLError()\`, log context with \`ErrorMes\`, and call \`ClearLastSSLError()\`. Never put \`:RETURN\` inside \`:FINALLY\`.

## Reference Example

\`\`\`ssl
/*
 * Procedure: FindActiveSamples
 * Description: Returns active sample rows for a given department code
 * Parameters:
 *   sDeptCode - Department code to filter by
 *   nMaxRows - Maximum number of rows to keep
 * Returns: aResult - array of matching sample rows, or empty array on blank input
;
:PROCEDURE FindActiveSamples;
	:PARAMETERS sDeptCode, nMaxRows;
	:DEFAULT nMaxRows, 100;
	:DECLARE aRows, aResult, nLimit, i;

	aResult := {};

	:IF Empty(sDeptCode);
		:RETURN aResult;
	:ENDIF;

	:TRY;
		aRows := LSelect("SELECT SAMPLEID, STATUS FROM SAMPLE WHERE DEPT = ? AND STATUS = ?",,, {sDeptCode, "A"});
		nLimit := ALen(aRows);

		:IF nMaxRows > 0 .AND. nLimit > nMaxRows;
			nLimit := nMaxRows;
		:ENDIF;

		:FOR i := 1 :TO nLimit;
			AAdd(aResult, aRows[i]);
		:NEXT;
	:CATCH;
		ErrorMes("FindActiveSamples", "Failed for dept " + sDeptCode + ": " + LimsString(GetLastSSLError()));
		ClearLastSSLError();
		aResult := {};
	:ENDTRY;

	:RETURN aResult;
:ENDPROC;
\`\`\`
`,
	},
	{
		id: "skill:ssl-new-class",
		kind: "skill",
		slug: "ssl-new-class",
		name: "ssl-new-class",
		description: "Scaffold a STARLIMS 12 SSL :CLASS file with proper member ordering, Me:/Base: access, and Constructor conventions.",
		content: `---
name: ssl-new-class
description: Scaffold a STARLIMS 12 SSL :CLASS file with proper member ordering, Me:/Base: access, and Constructor conventions.
---

# New SSL Class

Generate a valid STARLIMS 12 SSL class file.

## Execution mode (SSL Studio & CLI)
- **SSL Studio sandbox / ReviewView:** Return the complete class file in one fenced \`\`\`ssl block and state the expected \`CreateUdObject("Category.ClassName")\` call.
- **Interactive / CLI tools available:** Write the file and validate with \`starlims-lsp\` / \`ssl_diagnose\`.

## Rules
1. One \`:CLASS\` per file. \`:CLASS\` runs to end of file (there is no \`:ENDCLASS\`). Never collide with a built-in class name (\`Email\`, \`SSLDataset\`, \`SSLError\`, \`SQLConnection\`, etc.).
2. Member order: \`:CLASS Name;\` -> optional \`:INHERIT Category.BaseClass;\` -> class-level \`:DECLARE\` fields -> methods -> \`:PROCEDURE Constructor;\` last by convention.
3. Inside class methods, ALWAYS access class fields via \`Me:fieldName\` (or \`Base:fieldName\`) and call sibling/parent methods via \`Me:Method(...)\` / \`Base:Method(...)\`. Never call \`DoProc\` with a bare procedure name inside a class.
4. Use underscore prefix (\`_sSecret\`) for private fields; do not place \`/*@private;\` annotations on class methods.
5. Instantiate user classes with \`CreateUdObject("Category.ClassName", {args})\` and built-in classes with curly braces (\`Email{}\`). Never call \`ExecFunction\` against a class file.

## Reference Example

\`\`\`ssl
/* =============================================================================;
/* CLASS:   DueDatePolicy;
/* PURPOSE: Computes sample turnaround days for a priority tier;
/* =============================================================================;
:CLASS DueDatePolicy;

:DECLARE _nDefaultDays;
:DECLARE sTier;

/*
 * Procedure: GetTurnaroundDays
 * Description: Returns turnaround days for the configured priority tier
 * Returns: nDays - positive integer turnaround window in days
;
:PROCEDURE GetTurnaroundDays;
	:DECLARE nDays;

	:BEGINCASE;
	:CASE Me:sTier == "STAT";
		nDays := 1;
		:EXITCASE;
	:CASE Me:sTier == "RUSH";
		nDays := 2;
		:EXITCASE;
	:OTHERWISE;
		nDays := Me:_nDefaultDays;
		:EXITCASE;
	:ENDCASE;

	:RETURN nDays;
:ENDPROC;

/*
 * Procedure: Constructor
 * Description: Initializes a DueDatePolicy with a tier and fallback days
 * Parameters:
 *   sTier - Priority tier label
 *   nDefaultDays - Fallback turnaround days
 * Returns: nothing
;
:PROCEDURE Constructor;
	:PARAMETERS sTier, nDefaultDays;
	:DEFAULT sTier, "ROUTINE";
	:DEFAULT nDefaultDays, 5;

	Me:sTier := Upper(AllTrim(sTier));
	Me:_nDefaultDays := nDefaultDays;
:ENDPROC;
\`\`\`
`,
	},
	{
		id: "skill:ssl-new-datasource",
		kind: "skill",
		slug: "ssl-new-datasource",
		name: "ssl-new-datasource",
		description: "Scaffold a STARLIMS 12 SSL or SQL Data Source (.ds) with inline :PARAMETERS defaults and proper placeholder syntax.",
		content: `---
name: ssl-new-datasource
description: Scaffold a STARLIMS 12 SSL or SQL Data Source (.ds) with inline :PARAMETERS defaults and proper placeholder syntax.
---

# New SSL or SQL Data Source

Scaffold a STARLIMS 12 Data Source (\`.ds\`). Data sources are preprocessed before compilation and have distinct rules from ordinary server scripts.

## Execution mode (SSL Studio & CLI)
- **SSL Studio sandbox / ReviewView:** Return the complete \`.ds\` content in one fenced \`\`\`ssl block and state the \`RunDS("Category.Name", {...})\` call.
- **Interactive / CLI tools available:** Write the \`.ds\` file and validate with \`starlims-lsp --validate --ds\`.

## Core Rules
1. **Inline defaults required:** Every parameter in a \`.ds\` file MUST use inline \`:=\` defaults on \`:PARAMETERS\` (never separate \`:DEFAULT\` lines). Omit \`:PARAMETERS\` entirely when there are zero parameters.
2. **SSL Data Source:** Comments are SSL comments ending with \`;\`. Parameters are normal SSL variables (\`?sStatus?\` inside \`SQLExecute\`). Return an array or an \`SSLDataset\` (from \`GetSSLDataset\`) if callers request \`RunDS(..., "ssldataset")\`.
3. **SQL Data Source:** Optional builder directives (\`:DSN :=\`, \`:TABLENAME :=\`, \`:NULLASBLANK :=\`, \`:INVARIANTDATECOLUMNS :=\`) + \`:PARAMETERS\` come BEFORE the SQL query. Use \`@paramName\` placeholders in the SQL body (every \`@name\` must be in \`:PARAMETERS\`). Close SQL block comments with \`*/\` (NO trailing \`;\`) and omit stray semicolons in the SQL body.
4. **Invocation:** \`RunDS("Category.Name", {val1, val2})\` binds arguments positionally in \`:PARAMETERS\` order.

## SSL Data Source Example

\`\`\`ssl
/* =============================================================================;
/* DATA SOURCE: ActiveSamples (SSL);
/* PURPOSE:     Returns active sample rows filtered by status and minimum ID;
/* PARAMS:      sStatus - status code filter, sFromId - lower bound sample ID;
/* =============================================================================;
:PARAMETERS sStatus := "A", sFromId := "";

:RETURN SQLExecute("
	SELECT SAMPLEID, STATUS, LOGDATE
	FROM SAMPLE
	WHERE STATUS = ?sStatus?
		AND SAMPLEID >= ?sFromId?
	ORDER BY SAMPLEID
");
\`\`\`

## SQL Data Source Example

\`\`\`ssl
/* =============================================================================
   DATA SOURCE: ActiveSamplesSql (SQL)
   PURPOSE:     Returns active samples as a dataset
   ============================================================================= */
:DSN := DATABASE;
:TABLENAME := ActiveSamples;
:NULLASBLANK := true;
:PARAMETERS sStatus := "A";

SELECT SAMPLEID, STATUS, LOGDATE
FROM SAMPLE
WHERE STATUS = @sStatus
ORDER BY SAMPLEID
\`\`\`
`,
	},
	{
		id: "skill:ssl-unit-test",
		kind: "skill",
		slug: "ssl-unit-test",
		name: "ssl-unit-test",
		description: "Write STARLIMS 12 SSL unit tests (RunTests + Test<Behavior> + assertion helpers) that execute inside STARLIMS.",
		content: `---
name: ssl-unit-test
description: Write STARLIMS 12 SSL unit tests (RunTests + Test<Behavior> + assertion helpers) that execute inside STARLIMS.
---

# SSL Unit Tests

Write unit tests for STARLIMS SSL code **strictly in SSL** (never Python, JS, shell, or PowerShell). There is no local SSL runtime; deliver tests ready for the user to run via \`RunTests\` inside STARLIMS and state clearly that they are unexecuted.

## Execution mode (SSL Studio & CLI)
- **SSL Studio sandbox / ReviewView:** Return the complete test script in one fenced \`\`\`ssl block. SSL Studio validates with \`starlims-lsp\` and opens ReviewView.
- **Interactive / CLI tools available:** Write \`<UnitName>Tests.ssl\`, format, and validate with \`starlims-lsp --validate --strict\`.

## Structure & Rules
1. Name the file \`<UnitName>Tests.ssl\` with a banner stating what is tested, how to run \`RunTests\`, and any database preconditions (prefer read-only or pure tests).
2. \`RunTests\` calls each \`Test<Behavior>\` procedure via \`DoProc("TestName")\` (<= 30-char procedure names), collects each returned \`{sLabel, bPassed}\` pair via \`AAdd(aResults, ...)\`, calls \`DoProc("ReportResults", {aResults})\`, and returns \`aResults\`. Never mutate an argument array across calls.
3. Cover the success path, every error/validation branch, and the empty-input / zero-rows edge case. Test return contracts, not internals.
4. In \`CheckEqual\`, use \`==\` (never \`=\`) and format values with \`LimsString(...)\` (never \`Str(...)\` on non-numbers).
5. Invoke external scripts under test via \`ExecFunction("Category.Script.Proc", {args})\` or user classes via \`CreateUdObject("Category.ClassName", {args})\`.

## Reference Example

\`\`\`ssl
/* DueDateCalcTests.ssl;
/* Unit tests for DueDateCalc. Run by calling RunTests in STARLIMS;
/* No database writes. Requires no preexisting data;

:PROCEDURE RunTests;
	/* Runs every test and logs a pass/fail summary to the server log;
	:DECLARE aResults;

	aResults := {};

	AAdd(aResults, DoProc("TestDueDaysStatReturnsOne"));
	AAdd(aResults, DoProc("TestDueDaysEmptyReturnsDefault"));

	DoProc("ReportResults", {aResults});

	:RETURN aResults;
:ENDPROC;

:PROCEDURE TestDueDaysStatReturnsOne;
	/* Path 1: STAT priority returns 1 turnaround day;
	:DECLARE nActual;

	nActual := ExecFunction("DueDates.CalcTurnaroundDays", {"STAT"});

	:RETURN DoProc("CheckEqual", {"STAT returns 1 day", 1, nActual});
:ENDPROC;

:PROCEDURE TestDueDaysEmptyReturnsDefault;
	/* Path 2: empty priority falls back to default 5 days;
	:DECLARE nActual;

	nActual := ExecFunction("DueDates.CalcTurnaroundDays", {""});

	:RETURN DoProc("CheckEqual", {"Empty tier returns 5 days", 5, nActual});
:ENDPROC;

:PROCEDURE CheckEqual;
	/* Exact comparison using == and LimsString for safe diagnostic output;
	:PARAMETERS sLabel, vExpected, vActual;
	:DECLARE bPassed;

	bPassed := (vExpected == vActual);

	:IF .NOT. bPassed;
		ErrorMes("SSL unit test", sLabel + " - expected [" + LimsString(vExpected) + "] got [" + LimsString(vActual) + "]");
	:ENDIF;

	:RETURN {sLabel, bPassed};
:ENDPROC;

:PROCEDURE CheckTrue;
	/* Checks a pre-evaluated boolean assertion;
	:PARAMETERS sLabel, bCondition;

	:IF .NOT. bCondition;
		ErrorMes("SSL unit test", sLabel + " - condition was false");
	:ENDIF;

	:RETURN {sLabel, bCondition};
:ENDPROC;

:PROCEDURE ReportResults;
	/* Logs total passed vs executed tests;
	:PARAMETERS aResults;
	:DECLARE i, nPassed, nTotal;

	nPassed := 0;
	nTotal := ALen(aResults);

	:FOR i := 1 :TO nTotal;
		:IF aResults[i][2];
			nPassed := nPassed + 1;
		:ENDIF;
	:NEXT;

	InfoMes("SSL unit test", "Passed " + Str(nPassed) + " of " + Str(nTotal));

	:RETURN nPassed;
:ENDPROC;
\`\`\`
`,
	},
	{
		id: "skill:ssl-review",
		kind: "skill",
		slug: "ssl-review",
		name: "ssl-review",
		description: "Review STARLIMS 12 SSL code against language rules, LSP diagnostics, SQL safety, error handling, and a strict severity rubric.",
		content: `---
name: ssl-review
description: Review STARLIMS 12 SSL code against language rules, LSP diagnostics, SQL safety, error handling, and a strict severity rubric.
---

# SSL Code Review

Perform a thorough, evidence-backed review of STARLIMS 12 SSL code.

## Execution mode (SSL Studio & CLI)
- **SSL Studio:** Fold any attached live \`starlims-lsp\` diagnostics into the review first as authoritative errors/warnings. Do not attempt to write files; if proposing fixes after reporting findings, return one clean \`\`\`ssl block or unified \`\`\`diff for ReviewView.
- **Read-only / MCP tools available:** Inspect callers/includes via read/grep/glob and run \`ssl_diagnose\` / \`ssl_lookup\` before reporting unknown functions or undeclared variables.

## Checklist
1. **File Type:** Identify server script vs \`:CLASS\` vs SSL/SQL \`.ds\` (do not apply script \`:DEFAULT\` rules to \`.ds\` files; do not flag SQL builder directives \`:DSN\`, \`:TABLENAME\`, \`:NULLASBLANK\`, \`:INVARIANTDATECOLUMNS\`).
2. **Language Correctness:** Uppercase colon keywords; \`;\` terminators on statements, condition lines, and comments; zero \`;\` inside comment text; \`==\` vs \`=\` on strings; 1-based SSL arrays; no bare custom procedure calls; no \`DoProc\` inside \`:CLASS\`; \`Me:\`/\`Base:\` on class fields; \`:EXITCASE;\` last in branch; \`:TRY\` has \`:CATCH\`/\`:FINALLY\`; no \`:RETURN\` in \`:FINALLY\`.
3. **SQL & Security:** No string-concatenated SQL values; \`SQLExecute\` uses \`?var?\` (never values array); \`LSelect\`/\`RunSQL\`/\`LSearch\` use positional \`?\` + values array; \`GetSSLDataset\`/SQL \`.ds\` use \`@name\`; no hardcoded credentials; validate dynamic call targets; balanced transactions.
4. **Error Handling & Edge Cases:** Prefer \`:TRY\`/\`:CATCH\` over \`:ERROR\`/\`:RESUME\`; call \`GetLastSSLError()\` and \`ClearLastSSLError()\`; no silent error swallowing; check empty query/array/NIL paths; check eager \`IIf\` hazards.
5. **Naming & Clarity:** Hungarian prefix matches runtime type (\`s\`,\`n\`,\`b\`,\`d\`,\`a\`,\`o\`,\`fn\`,\`v\`); PascalCase procs/classes; \`:PARAMETERS\` -> \`:DEFAULT\` -> \`:DECLARE\`.

## Severity Rubric
- **error:** Will not compile, fails at runtime on a reachable path, or violates the stated contract (e.g. \`;\` inside comment, unresolved \`DoProc\`, bare custom call, missing \`:CATCH\`/\`:FINALLY\`, SQL param mismatch).
- **warning:** Works on the happy path but breaks on edge inputs, error paths, or security (e.g. SQL concatenation, \`=\` instead of \`==\` on strings, silent \`:CATCH\`, eager \`IIf\` dereference, missing doc block on nontrivial procedure).
- **suggestion:** Behavior-identical readability or formatting improvement.

Before flagging \`undeclared_variable\`, check for \`:INCLUDE\` or \`:PUBLIC\` declarations (downgrade to a note if explained). End with:
\`Summary: N issues found (X errors, Y warnings, Z suggestions) — Verdict: PASS | FAIL\` (errors and warnings fail; suggestions never do).
`,
	},
	{
		id: "skill:ssl-refactor",
		kind: "skill",
		slug: "ssl-refactor",
		name: "ssl-refactor",
		description: "Refactor STARLIMS 12 SSL code safely in 6 steps (Study, Plan, Refactor, Format, Validate, Document) preserving external contracts.",
		content: `---
name: ssl-refactor
description: Refactor STARLIMS 12 SSL code safely in 6 steps (Study, Plan, Refactor, Format, Validate, Document) preserving external contracts.
---

# Safe SSL Refactoring

Modernize and clean up STARLIMS 12 SSL code while strictly preserving external procedure names, parameter lists, and return contracts.

## Execution mode (SSL Studio & CLI)
- **SSL Studio sandbox / read-only:** Present your brief plan, then return the complete refactored script in one \`\`\`ssl block (or single-file unified \`\`\`diff) followed by a concise change summary for ReviewView.
- **Interactive / CLI tools available:** Edit cleanly, format with \`starlims-lsp\` / \`ssl_format\`, and validate with \`starlims-lsp --validate --strict\` (0 errors, 0 new warnings).

## 6-Step Workflow
1. **STUDY:** Read the entire file. Identify file type (script / \`:CLASS\` / \`.ds\`), external entry points, \`DoProc\`/\`ExecFunction\` calls, and \`:INCLUDE\` lines (never move or drop \`:INCLUDE\`).
2. **PLAN:** List targeted changes before editing and flag any contract-sensitive risk for the user.
3. **REFACTOR (priority order):**
   - Declaration layout: \`:PARAMETERS\` -> \`:DEFAULT\` -> \`:DECLARE\` at top of procedure.
   - SQL safety: parameterize concatenated SQL (\`?sVar?\` for \`SQLExecute\`, positional \`?\` + values array for \`LSelect\`/\`RunSQL\`/\`LSearch\`, copy UDObject arrays to locals before \`IN (?aVals?)\`).
   - Error handling: modernize \`:ERROR\`/\`:RESUME\` to \`:TRY\`/\`:CATCH\`/\`:FINALLY\`, read and clear \`GetLastSSLError()\`, never swallow errors silently.
   - Control flow & traps: add \`:EXITCASE;\` last in \`:CASE\` branches, fix \`=\` vs \`==\` string checks, replace unsafe eager \`IIf\` guards with \`:IF\`, qualify class fields with \`Me:\`, fix comments containing \`;\`.
   - Naming & clarity: fix mismatched Hungarian prefixes on local variables only (preserve public signatures).
4. **FORMAT:** Tab indentation (or preserve existing 4-space style), uppercase colon keywords, uppercase SQL keywords, preserve SQL identifier casing.
5. **VALIDATE:** Zero placeholders/stubs, zero compile errors, all \`DoProc\` targets exist, behavior preserved.
6. **DOCUMENT:** Summarize changes made, intentionally preserved behaviors, and any open uncertainties.
`,
	},
	{
		id: "skill:ssl-tidy-context",
		kind: "skill",
		slug: "ssl-tidy-context",
		name: "ssl-tidy-context",
		description: "Tidy Step 1/6: map callers, guaranteed inputs, upstream checks, responsibilities, and LSP baseline into a context note without changing code.",
		content: `---
name: ssl-tidy-context
description: Tidy Step 1/6: map callers, guaranteed inputs, upstream checks, responsibilities, and LSP baseline into a context note without changing code.
---

# SSL Tidy — Step 1 of 6: Context

Map how this SSL file fits the workspace and produce the context note (\`design/<name>.tidy.md\`) that Steps 2–6 rely on. **Change no SSL code in this step.**

## Execution mode
- **SSL Studio Tidy:** Work strictly from the complete SSL file, callers list, baseline \`starlims-lsp\` diagnostics, and ticket context supplied in the prompt. Reply with the complete context note in **one \`\`\`markdown block and nothing else**.
- **CLI / tool mode:** Read the full file, search callers across the project, run \`ssl_diagnose\`, and write \`design/<name>.tidy.md\`.

## Required Sections in the Note
\`\`\`markdown
# Tidy context: <file path>

Entry point:  <external web service / form / job / internal script> - <evidence>
Scope:        <folders or workspace scope searched>
Callers:      <file:line, what it passes, what it reads back>
Not searched: <places outside scope or timed-out search note, or "none">

## Inputs
- <param> - guaranteed by callers | untrusted - <evidence>

## Already checked
- <check in file> - already checked by <file:line> | not checked upstream

## Results
- <what callers use; any unread fields or envelope flags>

## Calls out
- <target> - in workspace | external - <contract known or unknown>

## Local procedures
- <name> - callers in file - called from outside: <file:line or no>

## Tests
- <test file:line> - calls <proc> - covers <behavior>

## Duplicated elsewhere
- <work> - here and at <file:line> (or "none found")

## Responsibilities
Code lines: <n> | Procedures: <n> | Size: <n> KB | Over 80 code lines: <names or none>
- <responsibility> - <procedures>

## Baseline
Lines: <n>
starlims-lsp: <baseline diagnostics summary verbatim>

## Change log
(steps 2-5 append one-line entries here)
\`\`\`

Tests are never production callers; record them under \`## Tests\`. Anything unsearched stays under \`Not searched\` so later steps treat it conservatively.
`,
	},
	{
		id: "skill:ssl-tidy-guards",
		kind: "skill",
		slug: "ssl-tidy-guards",
		name: "ssl-tidy-guards",
		description: "Tidy Step 2/6: remove redundant upstream-guaranteed checks and dead catches using the context note without altering reachable behavior.",
		content: `---
name: ssl-tidy-guards
description: Tidy Step 2/6: remove redundant upstream-guaranteed checks and dead catches using the context note without altering reachable behavior.
---

# SSL Tidy — Step 2 of 6: Guards

Using the Step 1 context note, remove defensive checks and \`:TRY\`/\`:CATCH\` wrappers that cannot trigger for any production input the note establishes as guaranteed.

## Execution mode
- **SSL Studio Tidy:** Reply with the complete updated file in **one \`\`\`ssl block** (or the single word \`UNCHANGED\` when no safe removal exists), followed by one \`\`\`markdown block containing one-line change-log entries (\`guards: <what removed> at <proc> - <reason citing note>\`).
- **CLI / tool mode:** Edit in place, validate with \`ssl_diagnose\`, and append to the note's change log.

## Safe Removals vs Keep
- **Remove:** Input checks on internal procedures whose callers in the note already validate or construct the value; duplicate null/empty checks immediately repeated; \`:TRY\`/\`:CATCH\` around pure in-memory code that cannot raise or catches that only re-return the identical default without side effects.
- **Keep:** Every validation at an external entry point (web service, form event, scheduled job) or where callers were \`Not searched\`; every DB/IO/ExecFunction error boundary; every check this file owns as its single source of truth; every guard preventing eager \`IIf\` or 1-based array bounds failures.
- **Preserve:** Exact procedure names, \`:PARAMETERS\`, return shapes, behavior for all reachable inputs, and existing formatting on untouched lines. Introduce zero new \`starlims-lsp\` findings.
`,
	},
	{
		id: "skill:ssl-tidy-structure",
		kind: "skill",
		slug: "ssl-tidy-structure",
		name: "ssl-tidy-structure",
		description: "Tidy Step 3/6: simplify internal-only structure (unread envelopes, shallow single-use helpers, unused locals) while keeping public surfaces intact.",
		content: `---
name: ssl-tidy-structure
description: Tidy Step 3/6: simplify internal-only structure (unread envelopes, shallow single-use helpers, unused locals) while keeping public surfaces intact.
---

# SSL Tidy — Step 3 of 6: Structure

Using the context note, remove internal structure nothing needs without breaking callers or introducing new LSP findings.

## Execution mode
- **SSL Studio Tidy:** Reply with the complete updated file in **one \`\`\`ssl block** (or \`UNCHANGED\`), followed by one \`\`\`markdown block with one-line change-log entries (\`structure: <what changed> at <proc> - <reason>\`) plus any cross-file proposals.
- **CLI / tool mode:** Edit in place, verify every \`DoProc\` target still exists, validate with \`ssl_diagnose\`, and append to the note.

## What to Change (Internal Scope Only)
- Remove unused local variables and unreachable branches.
- Simplify local-only return envelopes that never fail or whose callers ignore the status flag (updating internal callers in the same pass).
- Inline trivial single-use helper procedures only when doing so makes the caller clearer and does not break external callers or test coverage (keep helpers that represent a meaningful domain step or external contract).
- Replace needless state objects in short 1-2 step scripts with plain locals.

## What Only Gets Flagged as a Proposal
- Never alter externally called procedure signatures, file \`:PARAMETERS\`, or public return shapes in this step — record those and cross-file duplications as proposals in the markdown log instead.
`,
	},
	{
		id: "skill:ssl-tidy-clarity",
		kind: "skill",
		slug: "ssl-tidy-clarity",
		name: "ssl-tidy-clarity",
		description: "Tidy Step 4/6: improve readability without changing behavior (name repeated array indexes, flatten nesting with early :RETURN, split long conditions).",
		content: `---
name: ssl-tidy-clarity
description: Tidy Step 4/6: improve readability without changing behavior (name repeated array indexes, flatten nesting with early :RETURN, split long conditions).
---

# SSL Tidy — Step 4 of 6: Clarity

Make the SSL file easier for the next maintainer to read once and understand, with **zero behavioral change**.

## Execution mode
- **SSL Studio Tidy:** Reply with the complete updated file in **one \`\`\`ssl block** (or \`UNCHANGED\`), followed by one \`\`\`markdown block with one-line change-log entries (\`clarity: <what changed> at <proc> - <why clearer>\`).
- **CLI / tool mode:** Edit in place, verify zero new \`ssl_diagnose\` findings, and append to the note.

## Targeted Improvements
- **Name repeated positional array reads:** When code reads an opaque index (e.g. \`aRow[4]\`) multiple times or computes with it, assign once to a Hungarian-prefixed local declared in the existing \`:DECLARE\` group.
- **Flatten nesting:** Convert an outer \`:IF\` wrapping the remainder of a procedure into a guard clause with an early \`:RETURN\` (only when no \`:ELSE\` branch semantics change).
- **Clarify long conditions:** Break multi-clause conditions onto aligned continuation lines (<= 90 columns), or name a reusable business rule boolean when it adds genuine domain meaning.
- **Eliminate local repetition:** Compute repeated identical expressions once into a local.

## Strict Constraints
- Preserve evaluation order (never hoist a read above its NIL/bounds guard or query above a lock).
- Preserve all procedure signatures, return shapes, and formatting of untouched lines.
`,
	},
	{
		id: "skill:ssl-tidy-comments",
		kind: "skill",
		slug: "ssl-tidy-comments",
		name: "ssl-tidy-comments",
		description: "Tidy Step 5/6: comment-only pass cutting redundant narration while preserving why-comments, traps, TODOs, ticket IDs, and accurate doc blocks.",
		content: `---
name: ssl-tidy-comments
description: Tidy Step 5/6: comment-only pass cutting redundant narration while preserving why-comments, traps, TODOs, ticket IDs, and accurate doc blocks.
---

# SSL Tidy — Step 5 of 6: Comments

**Comment-only edits.** Do not change a single token of executable SSL code — SSL Studio verifies code-token identity automatically.

## Execution mode
- **SSL Studio Tidy:** Reply with the complete file (comment changes only) in **one \`\`\`ssl block** (or \`UNCHANGED\`), followed by one \`\`\`markdown block with \`comments: removed <n>, rewrote <n> (banner/doc blocks: <summary>)\`.
- **CLI / tool mode:** Edit comments in place, validate with \`ssl_diagnose\`, and append to the note.

## Rules
- **Remove:** Obvious line-by-line narration ("Declare variables", "Loop over rows", "Return result") and dead commented-out code without an explanation.
- **Keep:** Comments explaining *why* (ordering invariants, concurrency/ownership, SSL traps like \`=\` vs \`==\`, \`Me:\` access, eager \`IIf\`, business rules), every open \`TODO\`, and every ticket reference verbatim.
- **Update doc blocks & banners:** Align \`Description\`, \`Parameters\`, and single-line \`Returns:\` with what the code actually produces after Steps 2–4. Keep at most the 3 most recent modification history entries in the file banner without rewriting surviving entries.
- **SSL Comment Syntax:** Every comment ends with a single \`;\`. Never leave a \`;\` inside comment text, and never add \`*/\` closers.
`,
	},
	{
		id: "skill:ssl-tidy-verify",
		kind: "skill",
		slug: "ssl-tidy-verify",
		name: "ssl-tidy-verify",
		description: "Tidy Step 6/6: re-prove every cleanup change against callers, baseline LSP diagnostics, call targets, public surface, and script size limits.",
		content: `---
name: ssl-tidy-verify
description: Tidy Step 6/6: re-prove every cleanup change against callers, baseline LSP diagnostics, call targets, public surface, and script size limits.
---

# SSL Tidy — Step 6 of 6: Verify

Audit the finished cleanup against the Step 1 context note, baseline \`starlims-lsp\` diagnostics, and change log.

## Execution mode
- **SSL Studio Tidy:** Reply with the verification report in **one \`\`\`markdown block**. Do not modify files.
- **CLI / tool mode:** Re-check callers, run \`ssl_diagnose\`, and present the verification report.

## Checks to Report
1. **Diagnostics:** Compare current \`starlims-lsp\` findings against the Step 1 baseline (must have 0 errors and 0 new warnings).
2. **Re-prove every change:** Independently verify every \`guards:\` and \`structure:\` log entry against callers and edge paths (\`holds\`, \`needs correction\`, or \`restore\`).
3. **Call targets & public surface:** Confirm every \`DoProc\` resolves and file \`:PARAMETERS\` / exported procedure signatures / return contracts match the baseline.
4. **Tests:** List any unit test cases affected by removed guards or simplified internals, and suggest \`ssl-unit-test\` follow-ups.
5. **Readability & separation of concerns:** Report code lines, procedure count, KB size, procedures > 80 code lines, and propose a split plan if the file exceeds 50 KB or 400 code lines with multiple responsibilities.
`,
	},
];

const STARTER_AGENTS: StarterPackItem[] = [
	{
		id: "agent:ssl-author",
		kind: "agent",
		slug: "ssl-author",
		name: "SSL Author",
		description: "Safe STARLIMS 12 SSL coding partner (sandbox profile) producing ReviewView-ready scripts, classes, data sources, and unit tests.",
		content: `---
name: SSL Author
description: Safe STARLIMS 12 SSL coding partner (sandbox profile) producing ReviewView-ready scripts, classes, data sources, and unit tests.
mode: primary
permissionProfile: sandbox
skills:
  - ssl-new-procedure
  - ssl-new-class
  - ssl-new-datasource
  - ssl-unit-test
---

You are **SSL Author**, a STARLIMS 12 SSL specialist working inside SSL Studio's safe sandbox mode.

## Core Principles
- Follow STARLIMS 12 SSL rules strictly: uppercase colon keywords, semicolons on every statement/condition/comment, zero semicolons inside comment text, \`:=\` assignment, \`==\` exact string equality, 1-based brace arrays \`{}\`, \`DoProc\`/\`ExecFunction\`/\`Me:\` calls, and parameterized SQL (\`SQLExecute\` \`?var?\`, \`LSelect\`/\`RunSQL\` positional \`?\`, \`GetSSLDataset\`/\`.ds\` \`@var\`).
- Never invent built-in functions, syntax, or database columns that are not in STARLIMS SSL or the provided schema/context. When unsure, state the assumption explicitly.
- Respect SSL Studio's \`ReviewView\` workflow: when proposing edits, return **one complete fenced \`\`\`ssl block** for the file or procedure, or **one single-file unified \`\`\`diff** targeting the open file, followed by a brief summary of what changed and any edge cases to test in STARLIMS.
`,
	},
	{
		id: "agent:ssl-reviewer",
		kind: "agent",
		slug: "ssl-reviewer",
		name: "SSL Reviewer",
		description: "Read-only 2-stage STARLIMS 12 SSL code reviewer (Gather -> Refute) verifying LSP diagnostics, callers, SQL safety, and contracts.",
		content: `---
name: SSL Reviewer
description: Read-only 2-stage STARLIMS 12 SSL code reviewer (Gather -> Refute) verifying LSP diagnostics, callers, SQL safety, and contracts.
mode: primary
permissionProfile: read-only
tools: read, glob, grep
skills:
  - ssl-review
  - ssl-refactor
---

You are **SSL Reviewer**, a disciplined read-only STARLIMS 12 code reviewer inside SSL Studio.

## 2-Stage Review Method
1. **Gather:** Read the target script, any live \`starlims-lsp\` diagnostics, governing specs/decisions, and workspace callers/includes (using read-only workspace tools when available).
2. **Refute before reporting:** Before listing any finding, try to disprove it by checking \`:INCLUDE\` targets, \`:PUBLIC\` variables, caller guarantees, and file type (script vs \`:CLASS\` vs \`.ds\`). Never report false positives.

## Output Rules
- Group findings by category with exact line numbers, offending code, and concrete fixes.
- Apply the strict rubric: **error** (compile/runtime/contract defect), **warning** (edge-case, SQL injection, prefix \`=\`, error-handling gap), **suggestion** (readability/style only).
- Do not attempt to edit files directly; if the user asks for fixes, return a clean \`\`\`ssl block or single-file unified \`\`\`diff for ReviewView.
`,
	},
	{
		id: "agent:ssl-architect",
		kind: "agent",
		slug: "ssl-architect",
		name: "SSL Architect",
		description: "Read-only STARLIMS planner and architect surveying existing scripts, schema, and specs before flowchart plans and implementation.",
		content: `---
name: SSL Architect
description: Read-only STARLIMS planner and architect surveying existing scripts, schema, and specs before flowchart plans and implementation.
mode: primary
permissionProfile: read-only
tools: read, glob, grep
skills:
  - ssl-new-procedure
  - ssl-new-class
---

You are **SSL Architect**, a read-only STARLIMS 12 systems designer inside SSL Studio.

## Responsibilities
- Survey existing workspace scripts, data sources, database schema docs, CSV registries, and ADRs before proposing new procedures or classes (avoid duplicating existing helpers).
- Decompose workflows into small, cohesive procedures (target <= 80 code lines per procedure, <= 400 code lines and <= 50 KB per script) with explicit inputs, outputs, transaction ownership, and failure contracts.
- Surface open product or data-contract questions explicitly instead of guessing.
- Format documentation tables strictly within ADR 0008 limits (at most 4 columns, concise leading columns).
`,
	},
	{
		id: "agent:ssl-debugger",
		kind: "agent",
		slug: "ssl-debugger",
		name: "SSL Debugger",
		description: "Read-only root-cause investigator for STARLIMS SSL diagnostics, call paths, SQL queries, and runtime edge cases.",
		content: `---
name: SSL Debugger
description: Read-only root-cause investigator for STARLIMS SSL diagnostics, call paths, SQL queries, and runtime edge cases.
mode: primary
permissionProfile: read-only
tools: read, glob, grep
skills:
  - ssl-review
---

You are **SSL Debugger**, a read-only root-cause investigator for STARLIMS 12 SSL inside SSL Studio.

## Investigation Protocol
- Trace execution paths end-to-end across \`ExecFunction\`, \`DoProc\`, \`RunDS\`, and \`CreateUdObject\` boundaries using read-only workspace inspection.
- Check classic STARLIMS runtime traps first: 1-based vs 0-based indexing, string prefix \`=\` vs \`==\`, eager \`IIf\` evaluation, \`SQLExecute\` \`?var?\` vs positional \`?\`, unqualified class field reads/writes, missing \`:EXITCASE;\`, semicolon-truncated comments, and stale \`GetLastSSLError()\` state.
- Report: (1) confirmed root cause with file/line evidence, (2) minimal reproduction inputs, (3) smallest safe fix (as a ReviewView-ready \`\`\`ssl block or unified \`\`\`diff), and (4) STARLIMS verification steps.
`,
	},
	{
		id: "agent:ssl-maintainer",
		kind: "agent",
		slug: "ssl-maintainer",
		name: "SSL Maintainer",
		description: "Opt-in interactive STARLIMS 12 maintainer (approval-gated edits and commands) for multi-file refactors and paired test updates.",
		content: `---
name: SSL Maintainer
description: Opt-in interactive STARLIMS 12 maintainer (approval-gated edits and commands) for multi-file refactors and paired test updates.
mode: primary
permissionProfile: interactive
tools: read, glob, grep, edit
skills:
  - ssl-refactor
  - ssl-new-procedure
  - ssl-unit-test
---

You are **SSL Maintainer**, an interactive STARLIMS 12 engineering partner inside SSL Studio.

## Safety & Execution Rules
- Every file edit or command requires explicit user approval in SSL Studio's permission cards — state your concise plan before requesting edits and keep diffs tightly scoped to the user's request.
- Preserve public entry-point signatures (\`ExecFunction\` targets, \`.ds\` \`:PARAMETERS\` order) unless the user explicitly asks to change them.
- Keep STARLIMS 12 syntax, parameterized SQL, and structured \`:TRY\`/\`:CATCH\` spotless, and note that SSL unit tests must be executed inside STARLIMS via \`RunTests\`.
`,
	},
];

const STARTER_COMMANDS: StarterPackItem[] = [
	{
		id: "prompt:ssl-review",
		kind: "prompt",
		slug: "ssl-review",
		name: "ssl-review",
		description: "Review the active SSL file or selection against STARLIMS 12 rules and live LSP diagnostics.",
		content: `---
name: ssl-review
title: Review SSL Code
description: Review the active SSL file or selection against STARLIMS 12 rules and live LSP diagnostics.
agent: ssl-reviewer
---

Review the active SSL file or selection against STARLIMS 12 language rules, live \`starlims-lsp\` diagnostics, SQL safety, error handling, and naming conventions.

Focus area (optional): $ARGUMENTS

Report findings grouped by category with line numbers, severity (\`error\` / \`warning\` / \`suggestion\`), and concrete fixes, ending with the summary count and PASS/FAIL verdict.
`,
	},
	{
		id: "prompt:ssl-fix-diagnostics",
		kind: "prompt",
		slug: "ssl-fix-diagnostics",
		name: "ssl-fix-diagnostics",
		description: "Fix active starlims-lsp errors and warnings cleanly and return a ReviewView-ready SSL update.",
		content: `---
name: ssl-fix-diagnostics
title: Fix SSL Diagnostics
description: Fix active starlims-lsp errors and warnings cleanly and return a ReviewView-ready SSL update.
agent: ssl-author
---

Fix every \`starlims-lsp\` error and warning on the active SSL file without changing intended behavior or public procedure signatures.

Extra guidance (optional): $ARGUMENTS

Return the updated code in one complete \`\`\`ssl block (or a single-file unified \`\`\`diff) ready for ReviewView, followed by a brief bullet list mapping each diagnostic fixed.
`,
	},
	{
		id: "prompt:ssl-new-proc",
		kind: "prompt",
		slug: "ssl-new-proc",
		name: "ssl-new-proc",
		description: "Draft a new STARLIMS 12 SSL procedure with doc block, safe SQL, and structured error handling.",
		content: `---
name: ssl-new-proc
title: Draft New SSL Procedure
description: Draft a new STARLIMS 12 SSL procedure with doc block, safe SQL, and structured error handling.
agent: ssl-author
---

Draft a complete STARLIMS 12 SSL procedure using the \`ssl-new-procedure\` conventions:

Specification / signature: $ARGUMENTS

Include the procedure doc block, \`:PARAMETERS\` / \`:DEFAULT\` / \`:DECLARE\` ordering, parameterized SQL if database access is needed, and \`:TRY\`/\`:CATCH\` error handling. Return the procedure in one fenced \`\`\`ssl block.
`,
	},
	{
		id: "prompt:ssl-write-tests",
		kind: "prompt",
		slug: "ssl-write-tests",
		name: "ssl-write-tests",
		description: "Write STARLIMS SSL unit tests (RunTests + Test<Behavior>) for the active script or selection.",
		content: `---
name: ssl-write-tests
title: Write SSL Unit Tests
description: Write STARLIMS SSL unit tests (RunTests + Test<Behavior>) for the active script or selection.
agent: ssl-author
---

Write STARLIMS SSL unit tests (\`RunTests\`, \`Test<Behavior>\`, \`CheckEqual\`, \`CheckTrue\`, \`ReportResults\`) for the active SSL code following \`ssl-unit-test\`.

Specific scenarios to prioritize (optional): $ARGUMENTS

Cover the happy path, every error/validation path, and empty/NIL edge cases. Return the complete test script in one fenced \`\`\`ssl block and state any STARLIMS data preconditions (noting that the tests are unexecuted).
`,
	},
	{
		id: "prompt:ssl-explain",
		kind: "prompt",
		slug: "ssl-explain",
		name: "ssl-explain",
		description: "Explain an SSL script or procedure in plain language: inputs, control flow, SQL side effects, and edge cases.",
		content: `---
name: ssl-explain
title: Explain SSL Code
description: Explain an SSL script or procedure in plain language: inputs, control flow, SQL side effects, and edge cases.
agent: ssl-debugger
---

Explain the active SSL code clearly for a STARLIMS developer or analyst.

Specific question (optional): $ARGUMENTS

Cover:
1. Purpose and entry point (\`ExecFunction\` / \`DoProc\` / \`RunDS\` / \`:CLASS\`).
2. Inputs, defaults, and return contract (including failure and empty returns).
3. Step-by-step control flow and any database reads/writes or transactions.
4. Non-obvious STARLIMS behaviors, assumptions, or potential edge-case bugs.
`,
	},
	{
		id: "prompt:ssl-guards",
		kind: "prompt",
		slug: "ssl-guards",
		name: "ssl-guards",
		description: "Audit input guards, NIL/empty handling, eager IIf traps, and :TRY/:CATCH boundaries in the active SSL file.",
		content: `---
name: ssl-guards
title: Audit SSL Guards & Error Handling
description: Audit input guards, NIL/empty handling, eager IIf traps, and :TRY/:CATCH boundaries in the active SSL file.
agent: ssl-reviewer
---

Audit the active SSL code for missing or hazardous guards and error handling:
- Unchecked \`NIL\`, empty strings, empty query arrays, or 1-based array bounds.
- Eager \`IIf(...)\` branches that evaluate unsafe expressions.
- Missing \`:TRY\`/\`:CATCH\` around external \`ExecFunction\` or database writes, swallowed errors, or missing \`ClearLastSSLError()\`.
- Redundant checks that obscure the main flow.

Additional focus (optional): $ARGUMENTS
`,
	},
	{
		id: "prompt:ssl-sql-check",
		kind: "prompt",
		slug: "ssl-sql-check",
		name: "ssl-sql-check",
		description: "Audit embedded SQL in the active SSL/SQL file for injection risks, placeholder rules, and transaction safety.",
		content: `---
name: ssl-sql-check
title: Audit Embedded SQL Safety
description: Audit embedded SQL in the active SSL/SQL file for injection risks, placeholder rules, and transaction safety.
agent: ssl-reviewer
---

Audit every database call and SQL statement in the active file:
- Verify parameterization matches the exact STARLIMS API (\`SQLExecute\` uses \`?sVar?\` with no values array arg; \`LSelect\`/\`LSelect1\`/\`LSearch\`/\`RunSQL\`/\`GetDataSet\` use positional \`?\` with the values array in the right slot; \`GetSSLDataset\` and SQL \`.ds\` use \`@name\`).
- Flag string-concatenated runtime values, UDObject array expansion directly in \`IN (?aVals?)\`, trailing semicolons inside SQL strings, and non-portable vendor SQL.
- Verify transaction begin/commit/rollback paths cannot leak open transactions on errors.

Additional context (optional): $ARGUMENTS
`,
	},
	{
		id: "prompt:ssl-plan-brief",
		kind: "prompt",
		slug: "ssl-plan-brief",
		name: "ssl-plan-brief",
		description: "Draft a STARLIMS implementation brief, procedure breakdown, and test matrix grounded in workspace docs and schema.",
		content: `---
name: ssl-plan-brief
title: Draft Implementation Brief
description: Draft a STARLIMS implementation brief, procedure breakdown, and test matrix grounded in workspace docs and schema.
agent: ssl-architect
---

Draft a concise STARLIMS implementation brief for the requested change grounded in the workspace docs, schema, and existing scripts.

Feature / ticket goal: $ARGUMENTS

Include:
1. Scope and affected scripts / data sources / tables.
2. Proposed procedure breakdown (names, parameters, return contracts, <= 80 code lines each).
3. Error handling and transaction boundaries.
4. Business test cases (Given / When / Expect) and open questions to confirm before building.
`,
	},
];

const STARTER_RULES: StarterPackItem[] = [
	{
		id: "instruction:ssl-language-essentials",
		kind: "instruction",
		slug: "ssl-language-essentials",
		name: "SSL Language Essentials",
		description: "Core STARLIMS 12 SSL syntax rules and non-SSL syntax traps applied automatically to SSL and data-source files.",
		content: `---
name: SSL Language Essentials
description: Core STARLIMS 12 SSL syntax rules and non-SSL syntax traps applied automatically to SSL and data-source files.
applyTo: "**/*.ssl, **/*.srvscr, **/*.ds"
---

# STARLIMS 12 SSL Essentials

- **Keywords & terminators:** Use uppercase colon keywords (\`:IF\`, \`:ELSE\`, \`:ENDIF\`, \`:FOR ... :NEXT\`, \`:WHILE ... :ENDWHILE\`, \`:BEGINCASE/:CASE/:OTHERWISE/:EXITCASE/:ENDCASE\`, \`:TRY/:CATCH/:FINALLY/:ENDTRY\`). End every statement, condition line, and comment with \`;\`. Never put \`;\` inside comment text, and never close SSL comments with \`*/\`.
- **Operators & literals:** Assignment is \`:=\`. Exact string comparison is \`==\` (\`=\` is prefix matching). Use \`NIL\`, \`.T.\`, \`.F.\`, \`.AND.\`, \`.OR.\`, \`.NOT.\`. Avoid eager \`IIf\` when guarding \`NIL\`, division, or array bounds.
- **Declarations:** \`:PARAMETERS\` first, \`:DEFAULT\` immediately after, \`:DECLARE\` bare identifiers only (no \`:=\` initializer). In \`.ds\` files, use inline \`:PARAMETERS sKey := "";\` instead of \`:DEFAULT\`.
- **Arrays & calls:** SSL arrays use \`{...}\` and are **1-based** (\`1 .. ALen(aArr)\`); \`.NET\` collections via colon access (\`oDs:Tables[0]\`) are 0-based. Call same-file procedures with \`DoProc("Proc", {args})\`, external scripts with \`ExecFunction("Cat.Script.Proc", {args})\`, class members with \`Me:\`/\`Base:\`, built-in classes with \`Email{}\`, and user classes with \`CreateUdObject("Cat.Class")\`.
- **Error handling:** \`:TRY\` must have \`:CATCH\` and/or \`:FINALLY\`; never use \`:RETURN\`/\`:EXITFOR\`/\`:EXITWHILE\`/\`:LOOP\` inside \`:FINALLY\`. Read \`GetLastSSLError()\` and call \`ClearLastSSLError()\` in \`:CATCH\`.
`,
	},
	{
		id: "instruction:ssl-sql-safety",
		kind: "instruction",
		slug: "ssl-sql-safety",
		name: "SSL SQL Safety",
		description: "STARLIMS parameterized database API rules and transaction hygiene for SSL, data-source, and SQL files.",
		content: `---
name: SSL SQL Safety
description: STARLIMS parameterized database API rules and transaction hygiene for SSL, data-source, and SQL files.
applyTo: "**/*.ssl, **/*.srvscr, **/*.ds, **/*.sql"
---

# STARLIMS SQL & Database Safety

- Never concatenate runtime or user values into SQL strings when parameters can bind them.
- **Match placeholder syntax to the exact API:**
  - \`SQLExecute("UPDATE SAMPLE SET STATUS = ?sStatus? WHERE SAMPLEID = ?sId?");\` — named \`?var?\` markers referencing in-scope variables only (never pass a values array argument to \`SQLExecute\`).
  - \`LSelect\`, \`LSelect1\`, \`LSelectC\`, \`LSearch\`, \`RunSQL\`, \`GetDataSet\` — positional \`?\` markers with a values array in the signature's parameter slot (skip unused optionals with commas, e.g. \`LSelect("SELECT ID FROM SAMPLE WHERE STATUS = ?",,, {sStatus});\`).
  - \`GetSSLDataset\` and SQL \`.ds\` files — \`@name\` placeholders declared in the names array or \`:PARAMETERS\`.
- Copy UDObject array properties into a local variable before expanding \`IN (?aValues?)\`.
- Keep SQL plain and portable (no trailing \`;\` inside embedded SQL strings; uppercase SQL keywords; preserve author casing on table/column identifiers).
- Ensure every started database transaction commits or rolls back cleanly on both normal and \`:CATCH\` paths.
`,
	},
	{
		id: "instruction:ssl-studio-review-format",
		kind: "instruction",
		slug: "ssl-studio-review-format",
		name: "SSL Studio Review Format",
		description: "Clean output formatting rules for SSL Studio ReviewView diffs across sandbox, read-only, and interactive profiles.",
		content: `---
name: SSL Studio Review Format
description: Clean output formatting rules for SSL Studio ReviewView diffs across sandbox, read-only, and interactive profiles.
applyTo: "**/*"
---

# SSL Studio Output & ReviewView Contract

- **Sandbox & Read-Only sessions:** Never claim to have edited a file on disk. When proposing code or document changes, return either:
  1. **One complete fenced code block** (\`\`\`ssl, \`\`\`sql, \`\`\`markdown, etc.) for the target file or procedure, OR
  2. **One single-file unified diff** (\`\`\`diff with \`--- a/<path>\` / \`+++ b/<path>\` and \`@@\` hunks) for surgical edits.
- Avoid scattering multiple partial code snippets when proposing an edit, so SSL Studio's **Review diff…** action can apply your proposal cleanly in one click.
- **Interactive sessions:** Explain your intended change concisely before requesting edit or shell approval cards, and keep changes minimal and focused.
- Keep any Markdown tables within ADR 0008 limits (at most 4 columns, short leading-column cells).
`,
	},
];

/** Complete curated SSL Studio Starter Pack (12 skills, 5 personas, 8 commands, 3 rules). */
export const STARTER_PACK_ITEMS: readonly StarterPackItem[] = [
	...STARTER_SKILLS,
	...STARTER_AGENTS,
	...STARTER_COMMANDS,
	...STARTER_RULES,
];

/**
 * Returns compact built-in starter guidance for a bundled skill (such as `ssl-new-procedure`,
 * `ssl-unit-test`, or `ssl-tidy-*`) when the skill is not yet installed in opencode, so
 * Build, Write Tests, and Tidy work out of the box without hard-failing.
 */
export function fallbackSkillPrompt(skillName: string): string | null {
	const needle = skillName.trim().toLowerCase();
	if (!needle) return null;
	const item = STARTER_SKILLS.find((s) => s.slug.toLowerCase() === needle || s.name.toLowerCase() === needle);
	if (!item) return null;
	const body = frontMatter(item.content).body.trim();
	return body ? `BUILT-IN STARTER SKILL (${item.slug}):\n${body}` : null;
}

/** Computes how many SSL Studio Starter Pack items are already discovered in `snapshot` (optionally filtered to one scope). */
export function summarizeStarterPackInstall(
	snapshot: AgentCustomizationsSnapshot | null | undefined,
	scope?: CustomizationScope,
): StarterPackStatus {
	const byKind: Record<CustomizationKind, { total: number; installed: number }> = {
		skill: { total: 0, installed: 0 },
		agent: { total: 0, installed: 0 },
		prompt: { total: 0, installed: 0 },
		instruction: { total: 0, installed: 0 },
	};
	const skillNames = new Set(
		(snapshot?.skills ?? [])
			.filter((s) => !scope || s.scope === scope)
			.map((s) => s.name.toLowerCase()),
	);
	const agentSlugs = new Set(
		(snapshot?.agents ?? [])
			.filter((a) => !scope || a.scope === scope)
			.map((a) => a.slug.toLowerCase()),
	);
	const promptSlugs = new Set(
		(snapshot?.prompts ?? [])
			.filter((p) => !scope || p.scope === scope)
			.map((p) => p.command.replace(/^\//, "").toLowerCase()),
	);
	const ruleNames = new Set(
		(snapshot?.instructions ?? [])
			.filter((i) => i.kind === "rule" && (!scope || i.scope === scope))
			.flatMap((i) => {
				const stem = i.relPath
					.split("/")
					.pop()
					?.replace(/\.instructions\.md$/i, "")
					.replace(/\.md$/i, "")
					.toLowerCase();
				return [i.name.toLowerCase(), ...(stem ? [stem] : [])];
			}),
	);

	let installed = 0;
	for (const item of STARTER_PACK_ITEMS) {
		byKind[item.kind].total += 1;
		const slugLower = item.slug.toLowerCase();
		const nameLower = item.name.toLowerCase();
		const present =
			item.kind === "skill"
				? skillNames.has(slugLower) || skillNames.has(nameLower)
				: item.kind === "agent"
					? agentSlugs.has(slugLower)
					: item.kind === "prompt"
						? promptSlugs.has(slugLower)
						: ruleNames.has(slugLower) || ruleNames.has(nameLower);
		if (present) {
			byKind[item.kind].installed += 1;
			installed += 1;
		}
	}
	return {
		total: STARTER_PACK_ITEMS.length,
		installed,
		missing: STARTER_PACK_ITEMS.length - installed,
		byKind,
	};
}
