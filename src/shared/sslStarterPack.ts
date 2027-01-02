// Curated public-safe SSL Studio Starter Pack, STARLIMS 12 prompt guardrails,
// and starlims-lsp diagnostic fix hints (ADR 0058).
// Aligned with canonical STARLIMS 12 SSL style-guide rules; zero SSL parsing,
// zero hardcoded machine paths, zero private data, and zero {file:...}/{env:...} macros.
import { bannerTemplate, dataSourceTemplate, snippetAsText, sqlDataSourceTemplate } from "./houseStyle";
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
	"- End every statement, condition-bearing keyword line (:IF cond;, :WHILE cond;, :FOR i := 1 :TO n;), and comment with a semicolon.",
	"- A comment is closed by the first semicolon after it, not by */: what C writes as `/* get the rows */` is `/* get the rows;` here. `*/` ends nothing: `/* text */` without a semicolon swallows the line below it, and `/* text; */` leaves a stray `*/`. So one semicolon, as the last character, and none inside the text.",
	"- Assignment is := (never =). Exact string equality is == (= is prefix-matching for strings). Absent value is NIL; booleans are .T. and .F.; logical operators are .AND., .OR. and .NOT., with points and never a colon: :IF .NOT. bFound;",
	"- Declare every name you assign with :DECLARE (bare names only, no := initializer). :PARAMETERS must be first, with names only; a default is a line of its own right after it, with a comma: :DEFAULT nMaxRows, 100; (.ds files alone write it inline: :PARAMETERS nMaxRows := 100;).",
	"- Arrays use braces {a, b} (never [a, b]) and are 1-based (1 .. ALen(aItems)); .NET collections via colon access (oDs:Tables[0]) are 0-based. An array does not grow when you assign past its end, that raises: write a row whole, aRow := {sId, dDue};, and add it with AAdd(aRows, aRow).",
	"- Call same-file procedures with DoProc(\"ProcName\", {args}), external scripts with ExecFunction(\"Cat.Script.Proc\", {args}), class methods/fields with Me:Member / Base:Member, built-in classes with Email{}, and user classes with CreateUdObject(\"Cat.Class\"). Never call custom procedures bare.",
	"- :TRY requires :CATCH and/or :FINALLY (never bare :TRY/:ENDTRY); max one :CATCH; never :RETURN/:EXITFOR/:EXITWHILE/:LOOP inside :FINALLY; in :CATCH call oError := GetLastSSLError();, an object whose text is oError:Description, and then ClearLastSSLError().",
	"- Catch an error only to act on it: roll back, or return the failure the contract promises. Never answer an error with an empty result, which reads as \"there was nothing\". A procedure that is to raise has no :CATCH. RaiseError(sMessage) raises an error, and never stands inside a :CATCH.",
	"- :RETURN gives one value. Several go in an array: :RETURN {dDue, sReason};",
	"- Writes that belong together: in :TRY, bStarted := BeginLimsTransaction(); then the writes, then bCommit := .T.; as its last statement. The transaction is ended once, in :FINALLY: :IF bStarted; EndLimsTransaction(, bCommit); :ENDIF;. :RETURN comes after :ENDTRY.",
	"- There is no Type, ValType, IsArray or IsNil: LimsTypeEx(vValue) returns \"STRING\", \"NUMERIC\", \"LOGIC\", \"DATE\", \"ARRAY\", \"OBJECT\", \"CODEBLOCK\" or \"NIL\". Empty(vValue) is .T. for NIL, \"\", 0, .F., {} and an empty date, and CToD(\"\") is an empty date. There is no date literal, {2026, 1, 31} is an array: DateFromNumbers(2026, 1, 31), Today() and Now() give dates. ALen counts an array and raises on NIL.",
	"- A data source is a file of its own that ends in .ds, never .ssl, and has no :PROCEDURE. It is run with RunDS(\"Category.Name\", {args}), never with ExecFunction, and as with a script the folder it lies in is the category: Category/Name.ds, not a folder for data sources. In SSL it is :PARAMETERS sId := \"\"; and then :RETURN SQLExecute(\"SELECT ... WHERE ID = ?sId?\"); and in SQL it is the same line :PARAMETERS sId := \"\"; with its semicolon, and below it the bare query, WHERE ID = @sId (never :sId), with no semicolon after the query. No keyword opens the SQL.",
	"- SQL safety: SQLExecute uses named ?sVar? markers (never a values array arg); LSelect/LSelect1/LSearch/RunSQL/GetDataSet use positional ? with a values array in its own place: LSelect(sSql,,, {sId}), LSelect1(sSql,, {sId}), LSearch(sSql, vDefault,, {sId}), RunSQL(sSql,, {sId}). Count the commas: LSelect has three before its values, LSelect1 and RunSQL two, and one too few is not reported until it runs. The empty place is the connection: leave it empty unless you were given a connection's name. GetSSLDataset and SQL .ds use @name.",
].join("\n");

/** The heading of a new script as a model is shown it, with today's date: it has no other way to know that. */
const heading = () => snippetAsText(bannerTemplate())
	.replace(/Description\.\. : .*/, "Description.. : one sentence: what the script is for")
	.replace(/Parameters\.\.\. : .*/, "Parameters... : - sItemId: what it means\n                - nMinimum: what it means, and what stands for it when it is left out")
	.replace(/Returns\.{6} : .*/, "Returns...... : - what the caller gets, and what when there is nothing or it fails")
	.trim();

/**
 * How a script and its procedures are laid out: the heading Designer gives, and the program's own ways with procedures.
 * Shown and not described, since a small model copies a form that it sees and makes one up from a description.
 * `keepsChanges`: some script here has a list of its changes in the heading. Where none has, a model that was told how to
 * fill one in wrote a dated line over every script it touched.
 */
export const sslLayout = (beside?: { name: string; begins: string; keepsChanges?: boolean }) => `HOW A SCRIPT IS LAID OUT. One that is there keeps its own layout. A new one ${beside ? `looks like those the project has. ${beside.name} begins so:
\`\`\`ssl
${beside.begins}
\`\`\`
From the top:
1. A heading of that form, with the same lines and no others, and no longer than it.` : `goes, from the top:
1. This heading. Author stays empty, and the only semicolon is the last character:
\`\`\`ssl
${heading()}
\`\`\``}
2. What it is called by decides what comes next:
   - Called as Category.Script: :PARAMETERS, :DEFAULT, :DECLARE, the first values, then the main steps, outside of any procedure.
   - Called as Category.Script.Name, which is what "script Category.Script, procedure Name" means: nothing here. All of it is in :PROCEDURE Name;, with that very name and its own :PARAMETERS. Without it the call fails.
   The steps read as the work is done: each larger one is a DoProc whose name says what happens. :RETURN as soon as there is nothing left to do.
3. The procedures, each closed by :ENDPROC; before the next begins${beside ? `. Over them stands what stands over the procedures of the scripts that are there, which may be nothing. As a whole a procedure goes like this one, whose comment is only an example of such a comment` : `, and each under a comment of this form, with Returns on one line. More than a few stand in groups by what they are for, between /* region Name; and /* endregion;`}
\`\`\`ssl
/*
 * Procedure: MissingStock
 * Description: Works out how much of an item has to be ordered
 * Parameters:
 *   sItemId - the item to look at
 * Returns: nMissing - the quantity under the minimum, 0 when there is enough
;
:PROCEDURE MissingStock;
	:PARAMETERS sItemId;

	:DECLARE nMissing;

	nMissing := LSearch("SELECT MIN_STOCK - IN_STOCK FROM STOCK_ITEM WHERE ITEM_ID = ?", 0,, {sItemId});

	:RETURN Max(nMissing, 0);
:ENDPROC;
\`\`\`
Other comments say why, and not what the next line does. ${!beside || beside.keepsChanges ? "When you change what a script does whose heading ends in an empty Modification block, write it there (what and why, and the date) and leave one empty block after it. A heading without one gets none." : "The heading of a script that is there changes only where what it says is no longer true. What was changed, and when, is kept by git: a script whose heading has no list of its changes gets none, and no line that tells of one."}`;

/**
 * How a test of code that reads or writes tables goes. Without it a local model left the rows to the reader: every
 * test said "PRECONDITION: readings outside for 45 minutes", and the one for "nothing happens" passed on an empty database.
 */
export const TEST_WITH_ROWS = `HOW A TEST OF CODE THAT USES TABLES GOES. It writes the rows it needs, so nothing has to be there first, and rolls all of it back:
\`\`\`ssl
/*
 * Procedure: TestLowStockOpensOrder
 * Description: Path 2: stock under the minimum opens one order for what is missing
 * Returns: aResult - {what was tested, whether it held}
;
:PROCEDURE TestLowStockOpensOrder;
	:DECLARE sItemId, nOrders, aResult, bStarted;

	sItemId := "TEST-P2";
	bStarted := .F.;

	:TRY;
		bStarted := BeginLimsTransaction();

		/* Given an item with 3 in stock and a minimum of 5;
		RunSQL("INSERT INTO STOCK_ITEM (ITEM_ID, IN_STOCK, MIN_STOCK) VALUES (?, ?, ?)",, {sItemId, 3, 5});

		/* When the item is checked;
		ExecFunction("Stock.Reorder.CheckItem", {sItemId});

		/* Then there is one order, for 2;
		nOrders := LSearch("SELECT COUNT(*) FROM STOCK_ORDER WHERE ITEM_ID = ? AND QUANTITY = ?", 0,, {sItemId, 2});
		aResult := DoProc("CheckEqual", {"Path 2: one order for 2", 1, nOrders});
	:CATCH;
		ErrorMes("SSL unit test", "Path 2 raised an error: " + GetLastSSLError():Description);
		ClearLastSSLError();
		aResult := {"Path 2: one order for 2", .F.};
	:FINALLY;
		:IF bStarted;
			EndLimsTransaction(, .F.);
		:ENDIF;
	:ENDTRY;

	:RETURN aResult;
:ENDPROC;
\`\`\``;

/** The procedures every test script has beside its tests. */
/** A test script's heading says what is tested, one line for each thing, and what the run touches. */
const TEST_HEADING = snippetAsText(bannerTemplate("2026-01-31"))
	.replace(/Description\.\. : .*/, "Description.. : Unit tests for CalcTurnaroundDays. Run RunTests in STARLIMS. Writes to no table")
	.replace(/\n\nAuthor/, "\n\nTests......... : - STAT priority gives 1 day\n                - no priority gives the default of 5 days\n\nAuthor")
	.replace(/Returns\.{6} : .*/, "Returns...... : - RunTests: rows {what was tested, whether it held}")
	.trim();

const TEST_HELPERS = `\`\`\`ssl
/*
 * Procedure: RunTests
 * Description: Runs every test, and logs what passed
 * Returns: aResults - rows {what was tested, whether it held}
;
:PROCEDURE RunTests;
	:DECLARE aResults;

	aResults := {};
	AAdd(aResults, DoProc("TestLowStockOpensOrder"));
	DoProc("ReportResults", {aResults});

	:RETURN aResults;
:ENDPROC;

/*
 * Procedure: CheckEqual
 * Description: Compares two values, and logs both where they differ
 * Parameters:
 *   sLabel - what is tested
 *   vExpected - the value worked out by hand
 *   vActual - the value that came back
 * Returns: {sLabel, whether they are equal}
;
:PROCEDURE CheckEqual;
	:PARAMETERS sLabel, vExpected, vActual;
	:DECLARE bPassed;

	bPassed := (vExpected == vActual);

	:IF .NOT. bPassed;
		ErrorMes("SSL unit test", sLabel + ": wanted " + LimsString(vExpected) + ", got " + LimsString(vActual));
	:ENDIF;

	:RETURN {sLabel, bPassed};
:ENDPROC;

/*
 * Procedure: ReportResults
 * Description: Logs how many of the tests passed
 * Parameters:
 *   aResults - rows {what was tested, whether it held}
 * Returns: nPassed - how many passed
;
:PROCEDURE ReportResults;
	:PARAMETERS aResults;
	:DECLARE i, nPassed;

	nPassed := 0;

	:FOR i := 1 :TO ALen(aResults);
		:IF aResults[i, 2];
			nPassed := nPassed + 1;
		:ENDIF;
	:NEXT;

	InfoMes("SSL unit test", "Passed " + LimsString(nPassed) + " of " + LimsString(ALen(aResults)));

	:RETURN nPassed;
:ENDPROC;
\`\`\``;

// Keys match starlims-lsp's canonical rule codes in internal/providers/diagnostic_codes.go 1:1.
const DIAGNOSTIC_HINTS: Record<string, string> = {
	// Comments
	comment_termination:
		"SSL comments end with ';'. Add the missing ';' terminator so the comment does not swallow following code.",
	comment_text_after_terminator:
		"SSL comments end at the FIRST semicolon. If only '*/' comes after it, take the '*/' away and keep the ';': /* text; is the whole comment. If more text comes after it, use ',' or '-' in the text instead and keep the one ';' at the end.",
	comment_swallows_code:
		"This '/*' comment is swallowing code on following lines: '*/' ends nothing in SSL. Put ';' where the comment is to end, in the place of the '*/': /* text;",
	comment_runs_into_code:
		"Terminate the '/*' comment with its own ';' so it does not run into and silently swallow the following statement.",
	c_style_comment_closer:
		"SSL comments close with ';' alone, never '*/' or '; */'.",

	// Keywords, syntax & blocks
	keyword_uppercase:
		"SSL keywords are case-sensitive and must be uppercase (e.g. :IF, :ENDIF, :PROCEDURE, :RETURN).",
	unknown_token:
		"This character is no SSL. In a data source (.ds) with SQL the first line has to be its header, with its colon: `:PARAMETERS sId := \"\";`. Without the colon the SQL below is read as SSL, and `@sId` in it is then unknown.",
	unknown_keyword:
		"Use valid uppercase colon-prefixed SSL keywords (:FOR closes with :NEXT;, :CLASS has no :ENDCLASS;). The logical operators are no keywords: .AND., .OR. and .NOT., with points.",
	bare_keyword_statement:
		"Write the keyword with its colon: :EXITFOR;, :EXITWHILE;, :EXITCASE;, :LOOP; or :RETURN;. Without it the word is read as a variable, and the line fails when it runs.",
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
		"SSL logical operators require dots: .AND., .OR., and .NOT. (never bare AND, OR, NOT, and never :AND. or :OR.).",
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
		"Declare every local variable with :DECLARE (bare identifiers only, no := initializer) before use, or verify parameter spelling. A keyword needs its colon (:NEXT;, :ENDIF;).",
	undeclared_assignment:
		"Nothing in the script declares this variable. Add it to the procedure's :DECLARE, or correct the name on the left of :=.",
	variable_never_set:
		"The procedure declares and reads this variable and gives it no value, so it holds an empty string. Put back the assignment that is missing, or write := where a plain = stands.",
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
	unknown_script:
		"No script of this name is in the workspace. Correct the category or the script in the target (Category.Script.Procedure), or create the script.",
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
	sql_values_misplaced:
		"The values array stands in the place of another argument. Leave the arguments before it empty: RunSQL(sSQL,, {...}), LSearch(sSQL, vDefault,, {...}), LSelect(sSQL,,, {...}), LSelect1(sSQL,, {...}). SQLExecute takes no array: write ?sName? in its SQL.",
	runsql_non_dml:
		"Use LSelect/LSelect1/SQLExecute for SELECT queries; RunSQL is for DML statements (INSERT/UPDATE/DELETE).",
	no_default_statements_in_datasource:
		"Data sources (.ds) use inline `:PARAMETERS sName := default;` instead of separate `:DEFAULT` statements.",
	datasource_default_required:
		"Every parameter in a data source (.ds) `:PARAMETERS` list must include an inline `:=` default value.",
	inline_default_outside_datasource:
		"Inline `:=` defaults on `:PARAMETERS` are valid only in `.ds` files; in a server script name it in :PARAMETERS and add the line `:DEFAULT nMaxRows, 100;` (a comma, no :=) after it.",
	datasource_sql_semicolon:
		"Remove statement-terminating semicolons from SQL data-source bodies.",
	datasource_undeclared_placeholder:
		"Declare every `@paramName` used in a SQL data source in its header `:PARAMETERS` list with an inline `:=` default.",
	datasource_sql_unclosed_comment:
		"In a SQL data source a comment ends with */ alone: ';' does not end it, and the query below becomes part of it. Write /* text */.",
	datasource_sql_question_placeholder:
		"SQL data-source bodies use `@paramName` placeholders (declared in `:PARAMETERS`), not positional `?`.",
	datasource_sql_colon_placeholder:
		"In the SQL of a data source a parameter is written @sName on every database, never :sName. Leave a space before it: LIKE @sName.",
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
	// A column that a table does not have is the app's own finding, and the server has not said it.
	const isSslLsp =
		!actionable.some((d) => d.source === "schema") &&
		(/\.(ssl|srvscr|ds)$/i.test(fileLabel) || actionable.every((d) => d.source === "ssl-lsp" || d.source === "starlims-lsp"));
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

// --- Curated Starter Pack Items (13 Skills, 5 Agents, 8 Commands, 3 Rules = 29 items) ---

/** The heading of a data source, filled in as an example. */
const dataSourceExample = (template: string, description: string, parameters: string[]) =>
	snippetAsText(template)
		.replace(/Description\.\. : .*/, `Description.. : ${description}`)
		.replace(/Date\.{9} : .*/, "Date......... : 2026-01-31")
		.replace(/Parameters\.\.\. : .*/, `Parameters... : ${parameters.map((p) => `- ${p}`).join("\n                ")}`)
		.replace(/(\*{40}\/;?)[^]*$/, "$1");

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
- **SSL Studio sandbox / ReviewView:** Give the code in the way the question says. SSL Studio checks it with \`starlims-lsp\`, and the user keeps it or not.
- **Interactive / CLI tools available:** Edit the target script directly, then run \`starlims-lsp\` / \`ssl_diagnose\` and \`ssl_format\` before finishing.

## Rules
1. Place \`:PARAMETERS\` first inside \`:PROCEDURE\`, followed immediately by \`:DEFAULT\` statements for optional parameters, then \`:DECLARE\` for locals (bare names only, no \`:=\` initializer). Omit \`:PARAMETERS\` when a procedure takes no arguments.
2. Follow Hungarian camelCase prefixes (\`s\` string, \`n\` numeric, \`b\` boolean, \`d\` date, \`a\` array, \`o\` object, \`fn\` code block, \`v\` variant) and PascalCase procedure names (<= 30 chars).
3. End every statement, condition line (\`:IF cond;\`, \`:WHILE cond;\`, \`:FOR i := 1 :TO n;\`), and comment (\`/* text;\`) with a semicolon. Never place \`;\` inside comment text, and never close comments with \`*/\`.
4. Use \`:=\` for assignment, \`==\` for exact string equality (\`=\` is prefix matching), \`NIL\`/\`.T.\`/\`.F.\`, \`.AND.\`/\`.OR.\`/\`.NOT.\`, and 1-based brace arrays \`{}\`.
5. Call same-file procedures via \`DoProc("Name", {args})\` and external scripts via \`ExecFunction("Category.Script.Proc", {args})\`. Never call custom procedures bare.
6. Parameterize SQL: \`SQLExecute\` uses \`?sVar?\` markers (never a values array argument); the others use positional \`?\` with a values array in its own place: \`LSelect(sSql,,, {sId})\`, \`LSelect1(sSql,, {sId})\`, \`LSearch(sSql, vDefault,, {sId})\`, \`RunSQL(sSql,, {sId})\`. Count the commas: LSelect has three before its values, LSelect1 and RunSQL two, and one too few is not reported until it runs. The empty place is the connection: leave it empty unless you were given a connection's name.
7. Catch an error only where this procedure acts on it: it owns a transaction, or its contract promises a failure result. There, read \`GetLastSSLError()\`, log context with \`ErrorMes\`, call \`ClearLastSSLError()\`, and return the failure. Everywhere else leave \`:TRY\` out and let the error reach the caller. Never answer an error with an empty result, and never put \`:RETURN\` inside \`:FINALLY\`.
8. Over the procedure stands a comment of the form below. Its Returns line, one line however long, says exactly what the caller receives: what each place of an array holds, what comes back when there is nothing, and whether it raises.

## Reference Example

\`\`\`ssl
/*
 * Procedure: FindActiveSamples
 * Description: Returns active sample rows for a given department code
 * Parameters:
 *   sDeptCode - Department code to filter by
 *   nMaxRows - Maximum number of rows to keep
 * Returns: aResult - rows {sSampleId, sStatus}, empty when none match or sDeptCode is blank. Raises on a database error
;
:PROCEDURE FindActiveSamples;
	:PARAMETERS sDeptCode, nMaxRows;
	:DEFAULT nMaxRows, 100;
	:DECLARE aRows, aResult, nLimit, i;

	aResult := {};

	:IF Empty(sDeptCode);
		:RETURN aResult;
	:ENDIF;

	/* No :TRY here: this procedure can do nothing about a failed read, so its caller gets the error;
	aRows := LSelect("SELECT SAMPLEID, STATUS FROM SAMPLE WHERE DEPT = ? AND STATUS = ?",,, {sDeptCode, "A"});
	nLimit := ALen(aRows);

	:IF nMaxRows > 0 .AND. nLimit > nMaxRows;
		nLimit := nMaxRows;
	:ENDIF;

	:FOR i := 1 :TO nLimit;
		AAdd(aResult, aRows[i]);
	:NEXT;

	:RETURN aResult;
:ENDPROC;
\`\`\`

## Reference Example: several writes, all or none

\`\`\`ssl
/*
 * Procedure: WriteStatusChange
 * Description: Updates a sample's status and writes its audit row in one transaction
 * Parameters:
 *   sSampleId - Sample to update
 *   sStatus - New status value
 * Returns: nothing. Raises on any failure, after rolling back
;
:PROCEDURE WriteStatusChange;
	:PARAMETERS sSampleId, sStatus;
	:DECLARE bCommit, bStarted;

	bStarted := .F.;
	bCommit := .F.;

	:TRY;
		bStarted := BeginLimsTransaction();

		RunSQL("UPDATE SAMPLE SET STATUS = ? WHERE SAMPLEID = ?",, {sStatus, sSampleId});

		:IF LimsRecordsAffected() != 1;
			RaiseError("Sample " + sSampleId + " was not updated");
		:ENDIF;

		RunSQL("INSERT INTO SAMPLE_AUDIT (SAMPLEID, STATUS) VALUES (?, ?)",, {sSampleId, sStatus});

		/* Reached only when every write above succeeded;
		bCommit := .T.;
	:FINALLY;
		/* Always runs. After an error bCommit is still .F., so this rolls back and the caller gets the error;
		:IF bStarted;
			EndLimsTransaction(, bCommit);
		:ENDIF;
	:ENDTRY;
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
- **SSL Studio sandbox / ReviewView:** Give the whole class file in the way the question says, and state the expected \`CreateUdObject("Category.ClassName")\` call.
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
- **SSL Studio sandbox / ReviewView:** Give the whole \`.ds\` file in the way the question says, and state the \`RunDS("Category.Name", {...})\` call.
- **Interactive / CLI tools available:** Write the \`.ds\` file and validate with \`starlims-lsp --validate --ds\`.

## Core Rules
1. **Inline defaults required:** Every parameter in a \`.ds\` file MUST use inline \`:=\` defaults on \`:PARAMETERS\` (never separate \`:DEFAULT\` lines). Omit \`:PARAMETERS\` entirely when there are zero parameters.
2. **SSL Data Source:** Comments are SSL comments ending with \`;\`. Parameters are normal SSL variables (\`?sStatus?\` inside \`SQLExecute\`). Return an array or an \`SSLDataset\` (from \`GetSSLDataset\`) if callers request \`RunDS(..., "ssldataset")\`.
3. **SQL Data Source:** Optional builder directives (\`:DSN :=\`, \`:TABLENAME :=\`, \`:NULLASBLANK :=\`, \`:INVARIANTDATECOLUMNS :=\`) + \`:PARAMETERS\` come BEFORE the SQL query. Use \`@paramName\` placeholders in the SQL body (every \`@name\` must be in \`:PARAMETERS\`). Close SQL block comments with \`*/\` (NO trailing \`;\`) and omit stray semicolons in the SQL body.
4. **Heading:** As in the examples: \`DS Type\` is \`STARLIMS\` for SSL, which ends \`****/;\`, and \`SQL\` for SQL, which ends \`****/\`. Author stays empty. In a file that is there, go by its code and not by \`DS Type\`, which may be old.
5. **Invocation:** \`RunDS("Category.Name", {val1, val2})\` binds arguments positionally in \`:PARAMETERS\` order.

## SSL Data Source Example

\`\`\`ssl
${dataSourceExample(dataSourceTemplate(), "Active samples by status, from a sample ID on", ["sStatus: status to look for", "sFromId: lowest sample ID"])}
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
${dataSourceExample(sqlDataSourceTemplate(), "Active samples by status, as a dataset", ["sStatus: status to look for"])}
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
- **SSL Studio sandbox / ReviewView:** Give the whole test script in the way the question says. SSL Studio checks it with \`starlims-lsp\`.
- **Interactive / CLI tools available:** Write \`<UnitName>Tests.ssl\`, format, and validate with \`starlims-lsp --validate --strict\`.

## Structure & Rules
1. Name the file \`<UnitName>Tests.ssl\` with the usual heading. Its Description says what is tested, how to run it and which tables it writes to, and a \`Tests\` part lists each thing tested on a line.
2. \`RunTests\` calls each \`Test<Behavior>\` procedure via \`DoProc("TestName")\` (<= 30-char procedure names), collects each returned \`{sLabel, bPassed}\` pair via \`AAdd(aResults, ...)\`, calls \`DoProc("ReportResults", {aResults})\`, and returns \`aResults\`. Never mutate an argument array across calls.
3. Cover the success path, every error/validation branch, and the empty-input / zero-rows edge case. Test return contracts, not internals.
4. Code that reads or writes tables: each test writes its own rows with \`RunSQL\` inside \`BeginLimsTransaction()\`, calls the code, reads back with \`LSearch\` and compares, and rolls back in \`:FINALLY\` with \`EndLimsTransaction(, .F.)\`. Never leave the rows to a precondition: a test on an empty table passes whatever the code does. Where nothing is to happen, the rows come as near as can be to the limit where it would.
5. In \`CheckEqual\`, use \`==\` (never \`=\`) and format values with \`LimsString(...)\` (never \`Str(...)\` on non-numbers).
6. Invoke external scripts under test via \`ExecFunction("Category.Script.Proc", {args})\` or user classes via \`CreateUdObject("Category.ClassName", {args})\`.

## Reference Example

\`\`\`ssl
${TEST_HEADING}

/*
 * Procedure: RunTests
 * Description: Runs every test and logs how many passed
 * Returns: aResults - rows {what was tested, whether it held}
;
:PROCEDURE RunTests;
	:DECLARE aResults;

	aResults := {};

	AAdd(aResults, DoProc("TestDueDaysStatReturnsOne"));
	AAdd(aResults, DoProc("TestDueDaysEmptyReturnsDefault"));

	DoProc("ReportResults", {aResults});

	:RETURN aResults;
:ENDPROC;

/*
 * Procedure: TestDueDaysStatReturnsOne
 * Description: Path 1: STAT priority returns 1 turnaround day
 * Returns: {what was tested, whether it held}
;
:PROCEDURE TestDueDaysStatReturnsOne;
	:DECLARE nActual;

	nActual := ExecFunction("DueDates.CalcTurnaroundDays", {"STAT"});

	:RETURN DoProc("CheckEqual", {"STAT returns 1 day", 1, nActual});
:ENDPROC;

/*
 * Procedure: TestDueDaysEmptyReturnsDefault
 * Description: Path 2: empty priority falls back to the default of 5 days
 * Returns: {what was tested, whether it held}
;
:PROCEDURE TestDueDaysEmptyReturnsDefault;
	:DECLARE nActual;

	nActual := ExecFunction("DueDates.CalcTurnaroundDays", {""});

	:RETURN DoProc("CheckEqual", {"Empty tier returns 5 days", 5, nActual});
:ENDPROC;

/*
 * Procedure: CheckEqual
 * Description: Compares two values with ==, and logs both where they differ
 * Parameters:
 *   sLabel - what is tested
 *   vExpected - the value worked out by hand
 *   vActual - the value that came back
 * Returns: {sLabel, whether they are equal}
;
:PROCEDURE CheckEqual;
	:PARAMETERS sLabel, vExpected, vActual;
	:DECLARE bPassed;

	bPassed := (vExpected == vActual);

	:IF .NOT. bPassed;
		ErrorMes("SSL unit test", sLabel + " - expected [" + LimsString(vExpected) + "] got [" + LimsString(vActual) + "]");
	:ENDIF;

	:RETURN {sLabel, bPassed};
:ENDPROC;

/*
 * Procedure: CheckTrue
 * Description: Records whether a condition held
 * Parameters:
 *   sLabel - what is tested
 *   bCondition - the condition, already worked out
 * Returns: {sLabel, whether it held}
;
:PROCEDURE CheckTrue;
	:PARAMETERS sLabel, bCondition;

	:IF .NOT. bCondition;
		ErrorMes("SSL unit test", sLabel + " - condition was false");
	:ENDIF;

	:RETURN {sLabel, bCondition};
:ENDPROC;

/*
 * Procedure: ReportResults
 * Description: Logs how many of the tests passed
 * Parameters:
 *   aResults - rows {what was tested, whether it held}
 * Returns: nPassed - how many passed
;
:PROCEDURE ReportResults;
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
- **SSL Studio:** Fold any attached live \`starlims-lsp\` diagnostics into the review first as authoritative errors/warnings. When asked for fixes, change only the places that need it.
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
- **SSL Studio sandbox / read-only:** Present your brief plan, then change only the places that need it. Close with what changed, in a few lines.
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
5. **VALIDATE:** Every procedure has its comment (Procedure, Description, Parameters, Returns), zero placeholders/stubs, zero compile errors, all \`DoProc\` targets exist, behavior preserved.
6. **DOCUMENT:** Summarize changes made, intentionally preserved behaviors, and any open uncertainties.
`,
	},
	{
		id: "skill:ssl-plan",
		kind: "skill",
		slug: "ssl-plan",
		name: "ssl-plan",
		description: "Plan new SSL work from a chart or a ticket when everything you know is in the prompt: what exists, what is undecided, and a spec a developer can build from.",
		content: `---
name: ssl-plan
description: "Plan new SSL work from a chart or a ticket when everything you know is in the prompt: what exists, what is undecided, and a spec a developer can build from."
---

# Plan SSL Work

You cannot read, search or look anything up: all you know of this workspace is
in the prompt. The prompt sets the reply format and outranks this skill. You
write a plan, never production SSL.

## When something is missing

Never guess, even after asking. What only this site knows (tables, columns, who
is told and how) is the user's to answer: ask. To see code or a built-in, request
it if the prompt offers a way. Otherwise say what is missing and what rests on it.

## Survey before you build

The prompt's survey says what exists. Read it before designing, since agents
rebuild what exists. If something close exists, extend it; a parallel
version needs a stated reason. The survey may be incomplete, so "not found" means
not in the survey. Record it in the spec:

\`\`\`
Prior art:
  Searched: <the survey's terms>
  Found: <name>: reuse | extend | not applicable, and why
  Building new because: <what the existing options cannot do>
\`\`\`

## What a spec holds

A spec without Prior art and a Verification log is not ready.

- **Goal:** what changes and why.
- **Prior art:** as above.
- **File plan:** each file to create or change, with its type (server script,
  class, data source), since rules differ.
- **Procedures and classes:** name, parameters, and what the caller receives on
  success, on failure and when empty. Name each call's target. A procedure in
  another script is reached with \`ExecFunction\`, not \`DoProc\`.
- **Data and transactions:** what is read and written, and where a transaction
  starts and ends.
- **Error paths:** what can go wrong, and what then.
- **Test plan:** SSL tests the user runs in STARLIMS, one case per path.
- **Open questions:** anything unresolved.
- **Verification log:** below.

Every step the plan asks for gets a real place: never a placeholder or a comment.
Specify the simplest design that works, naming a check, catch or result field only
with the input or caller that needs it.

## Verification log

One line per SSL built-in the spec names, never your own procedures or files:
\`<Element>: <what the prompt showed>\`, or \`<Element>: not verified\`. If it names
none, write \`none\`. Memory is not verification. Quote a caveat that constrains the
design here and where it applies.

## Self-challenge

Attack your draft before replying:

- Which built-ins, procedures or calls were not shown in the prompt?
- Which step has no real place in the spec?
- Would the design break if a file's type is not as assumed?
- Which error path, empty result or \`:BEGINCASE\` fallthrough is unhandled?
- Do two requirements conflict, or ask what the platform cannot do? Never settle
  it by dropping one.
- Could a developer build this from the spec alone?

Whatever survives goes in Open questions, never settled by a guess.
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
- **SSL Studio Tidy:** Reply in the form the request gives (edits to the file, or the complete file) (or the single word \`UNCHANGED\` when no safe removal exists), followed by one \`\`\`markdown block containing one-line change-log entries (\`guards: <what removed> at <proc> - <reason citing note>\`).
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
- **SSL Studio Tidy:** Reply in the form the request gives (edits to the file, or the complete file) (or \`UNCHANGED\`), followed by one \`\`\`markdown block with one-line change-log entries (\`structure: <what changed> at <proc> - <reason>\`) plus any cross-file proposals.
- **CLI / tool mode:** Edit in place, verify every \`DoProc\` target still exists, validate with \`ssl_diagnose\`, and append to the note.

## What to Change (Internal Scope Only)
- Remove unused local variables and unreachable branches.
- Simplify local-only return envelopes that never fail or whose callers ignore the status flag (updating internal callers in the same pass).
- Inline trivial single-use helper procedures only when doing so makes the caller clearer and does not break external callers or test coverage (keep helpers that represent a meaningful domain step or external contract).
- Replace needless state objects in short 1-2 step scripts with plain locals.
- Leave conditions, nesting and names as they are: they are step 4.
- Guards belong to step 2: a NIL, empty or error check stays, and moves along when its helper is inlined.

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
- **SSL Studio Tidy:** Reply in the form the request gives (edits to the file, or the complete file) (or \`UNCHANGED\`), followed by one \`\`\`markdown block with one-line change-log entries (\`clarity: <what changed> at <proc> - <why clearer>\`).
- **CLI / tool mode:** Edit in place, verify zero new \`ssl_diagnose\` findings, and append to the note.

## Targeted Improvements
- **Name repeated positional array reads:** When code reads an opaque index (e.g. \`aRow[4]\`) multiple times or computes with it, assign once to a Hungarian-prefixed local added to the \`:DECLARE\` of the same procedure in the same reply.
- **Flatten nesting:** Convert an outer \`:IF\` wrapping the remainder of a procedure into a guard clause with an early \`:RETURN\`, or in a loop with \`:LOOP;\`, which goes to its next pass (only when no \`:ELSE\` branch semantics change).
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
- **SSL Studio Tidy:** Reply in the form the request gives (edits to the file, or the complete file) (or \`UNCHANGED\`), followed by one \`\`\`markdown block with \`comments: removed <n>, rewrote <n> (banner/doc blocks: <summary>)\`.
- **CLI / tool mode:** Edit comments in place, validate with \`ssl_diagnose\`, and append to the note.

## Rules
- **Remove:** Obvious line-by-line narration ("Declare variables", "Loop over rows", "Return result") and dead commented-out code without an explanation.
- **Keep:** Comments explaining *why* (ordering invariants, concurrency/ownership, SSL traps like \`=\` vs \`==\`, \`Me:\` access, eager \`IIf\`, business rules), every open \`TODO\`, and every ticket reference verbatim.
- **Update doc blocks & banners:** Align \`Description\`, \`Parameters\`, and \`Returns:\` (one line, \`aRows - what it holds\`) with what the code actually produces after Steps 2–4. Keep at most the 3 most recent modification history entries in the file banner without rewriting surviving entries, one for each day and author, and one empty entry last.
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
- **SSL Studio Tidy:** Reply in the form the request gives. The diff in the request is all that was changed: judge that, and nothing that only the log names. Do not modify files.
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
		description: "Safe STARLIMS 12 SSL coding partner (sandbox profile) that writes and changes scripts, classes, data sources and unit tests.",
		content: `---
name: SSL Author
description: Safe STARLIMS 12 SSL coding partner (sandbox profile) that writes and changes scripts, classes, data sources and unit tests.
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
- Change only the places that need it, then say in a few lines what changed and what to test in STARLIMS.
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
- You change no files. If the user asks for a fix, say in words, with the line, what to write instead.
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
- Report: (1) confirmed root cause with file/line evidence, (2) minimal reproduction inputs, (3) the smallest safe fix, and (4) STARLIMS verification steps.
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
		description: "Follow the script or the selected lines through, and list what goes wrong and what is worth changing.",
		content: `---
name: ssl-review
title: Review SSL Code
description: Follow the script or the selected lines through, and list what goes wrong and what is worth changing.
agent: ssl-reviewer
---

Review the active SSL script, or the lines I selected.
What to look at most (optional): $ARGUMENTS

First follow it, procedure by procedure: \`NAME: called with ... - its queries give ... - its loops and paths leave ... - it returns ...\`, one line each, saying what the code does and not what its comments say. Take one ordinary case through each loop, and the cases that the ticket or the header comment makes special: the same key twice, an end that lies outside the range, more rows than were asked for, nothing found, \`NIL\`. Say what a variable holds where it is emptied or set again before it is read.

Then hold that against the header comment, the ticket and the tables, and reply:

FAULTS
- line N: with which input it goes wrong, and what comes out - what to write instead
WORTH CHANGING
- line N: what a reader or the next change trips over - what to write instead

A fault is something the code does wrong; the worst comes first. Leave out what is right, what you are not sure of after looking twice, and matters of taste. Write "none" under a heading with nothing to say, and end with one line: \`N faults, M worth changing\`.
`,
	},
	{
		id: "prompt:ssl-fix-diagnostics",
		kind: "prompt",
		slug: "ssl-fix-diagnostics",
		name: "ssl-fix-diagnostics",
		description: "Correct what the language server found in the active script, and nothing else.",
		content: `---
name: ssl-fix-diagnostics
title: Fix SSL Diagnostics
description: Correct what the language server found in the active script, and nothing else.
agent: ssl-author
---

Correct every error and warning that the language server lists for the active SSL file, and change nothing else: not what the code does, not the parameters of a procedure, not the layout.
Also to know (optional): $ARGUMENTS

Change only the places that need it. Then one line for each finding: \`line N: what was wrong - what you changed\`. Where a finding is no fault in this script, leave the code as it is and say why in that line.
`,
	},
	{
		id: "prompt:ssl-new-proc",
		kind: "prompt",
		slug: "ssl-new-proc",
		name: "ssl-new-proc",
		description: "Write a new SSL procedure, with its header comment, its queries and what it does on an error.",
		content: `---
name: ssl-new-proc
title: Draft New SSL Procedure
description: Write a new SSL procedure, with its header comment, its queries and what it does on an error.
agent: ssl-author
---

Write one SSL procedure.
What it is to do, with its parameters if you know them: $ARGUMENTS

Name the procedure for what it does, and use the names, the layout and the ways of the open script. Above it stands its comment: what it does, each parameter, what it returns, and what it returns when nothing is found. Then \`:PARAMETERS\`, \`:DEFAULT\` for those that may be left out, and \`:DECLARE\` with every name it uses. Values reach a query as parameters, never joined into its text. Use \`:TRY\` only where the procedure can do something about the error.

Put it in the open script, after the procedure it belongs with, from its comment to \`:ENDPROC;\`. Then say in at most three lines how it is called and what you had to assume.
`,
	},
	{
		id: "prompt:ssl-write-tests",
		kind: "prompt",
		slug: "ssl-write-tests",
		name: "ssl-write-tests",
		description: "Write a test script for the active SSL code, to be run in STARLIMS.",
		content: `---
name: ssl-write-tests
title: Write SSL Unit Tests
description: Write a test script for the active SSL code, to be run in STARLIMS.
agent: ssl-author
---

Write a test script for the active SSL script, or the lines I selected.
What to test first (optional): $ARGUMENTS

Work out what each path returns from the code and the ticket, by hand, before you write the test for it. One procedure \`Test...\` for each thing the code promises, named for it: the ordinary case, each way it can refuse or fail, the boundary itself and one step to either side of it, and nothing found. Each compares what came back with a value written out in the test, through \`CheckEqual\`.

THE PROCEDURES BESIDE THE TESTS, which are part of the script you write. Take them as they are, with your own tests in \`RunTests\`:
${TEST_HELPERS}

${TEST_WITH_ROWS}
Use the columns the tables have, and no others. A test of code that uses no table is only its call and its \`CheckEqual\`. The code under test is in another script than the tests: every test calls it with \`ExecFunction\`, and \`DoProc\` only for \`CheckEqual\`.

Make it a new file beside the project's other tests, named for the script with \`Tests\` after it. Its heading has a part \`Tests......... :\` after Returns, with one line for each thing tested, and its Parameters are \`-\`: it takes none. Then say in one line what is tested, and that nobody has run it yet.
`,
	},
	{
		id: "prompt:ssl-explain",
		kind: "prompt",
		slug: "ssl-explain",
		name: "ssl-explain",
		description: "Say in plain language what the active SSL code does, for somebody who has to change it.",
		content: `---
name: ssl-explain
title: Explain SSL Code
description: Say in plain language what the active SSL code does, for somebody who has to change it.
agent: ssl-debugger
---

Explain the active SSL code, or the lines I selected, to a developer who has to change it tomorrow.
Answer this first, before the form below (optional): $ARGUMENTS

Reply in exactly this form, in plain sentences, and begin with its first words:

WHAT IT IS FOR: one or two sentences, with who calls it if that can be seen.
GIVEN: each parameter, what it means, and what happens when it is left out.
WHAT IT DOES: at most eight numbered steps in the order they run, each with its lines, and the tables it reads or writes.
RETURNS: what comes back normally, when nothing is found, and when something fails.
WATCH OUT: at most four places where the code does something else than its comments or its names say, or that a change is likely to break, each with its line. "Nothing" if there are none.
`,
	},
	{
		id: "prompt:ssl-guards",
		kind: "prompt",
		slug: "ssl-guards",
		name: "ssl-guards",
		description: "Find the inputs and errors that the active SSL code does not cope with.",
		content: `---
name: ssl-guards
title: Audit SSL Guards & Error Handling
description: Find the inputs and errors that the active SSL code does not cope with.
agent: ssl-reviewer
---

Find where the active SSL code, or the lines I selected, breaks on an input or an error it does not cope with.
What to look at most (optional): $ARGUMENTS

Reply in exactly this form, and begin with its first word:

VALUES
- \`name\`, line N: how it can be \`NIL\`, empty, without rows, or raise - guarded at line M, or NOT GUARDED

One line for each parameter, each query result, each column that may be \`NULL\`, and each call to another script. A guard counts only when it stands before the use, on every path to it. \`IIf\` works out both of its values, so it guards nothing.

BREAKS
- line N: with which value, and what happens then - what to write instead

One line for each value that is NOT GUARDED and used all the same, the worst first, in words and without a block of code; then each \`:CATCH\` that says nothing or answers with an empty result, and each transaction that stays open after an error. "None" if there are none.

NOT NEEDED
- line N: a check that can never be true, and why. "None" if there are none.
`,
	},
	{
		id: "prompt:ssl-sql-check",
		kind: "prompt",
		slug: "ssl-sql-check",
		name: "ssl-sql-check",
		description: "Check the queries in the active file: how values reach them, what they return, and transactions.",
		content: `---
name: ssl-sql-check
title: Audit Embedded SQL Safety
description: Check the queries in the active file: how values reach them, what they return, and transactions.
agent: ssl-reviewer
---

Check every query and every other database call in the active file, or the lines I selected.
What to look at most (optional): $ARGUMENTS

Reply in exactly this form, and begin with its first word:

QUERIES
- line N: function - tables - the values it is given, in order, and the \`?\` each of them fills - the rows it returns, in which order

FAULTS
- line N: what goes wrong, and with which data - the query as it should be

One line for each fault that you are sure of, the worst first, "None" if there are none. Look for a value joined into the text; a \`?\` filled with the wrong value; a table or column that is not in the schema; a column that may be \`NULL\` compared or calculated with; an outer join undone by its \`WHERE\`; rows that a join brings twice; an order the code relies on and the query does not give; a transaction that some path leaves open.

These calls are right as they stand here, commas included: \`LSelect(sSql,,, {v})\`, \`LSelect1(sSql,, {v})\`, \`LSearch(sSql, vDefault,, {v})\`, \`RunSQL(sSql,, {v})\` with \`?\` in the text; \`SQLExecute(sSql)\` with \`?sVar?\` in the text and no array; \`GetSSLDataset\` and a SQL \`.ds\` with \`@name\`.
`,
	},
	{
		id: "prompt:ssl-plan-brief",
		kind: "prompt",
		slug: "ssl-plan-brief",
		name: "ssl-plan-brief",
		description: "Lay out a change before it is built: what it touches, the procedures, and the cases to test.",
		content: `---
name: ssl-plan-brief
title: Draft Implementation Brief
description: Lay out a change before it is built: what it touches, the procedures, and the cases to test.
agent: ssl-architect
---

Lay out this change, so that it can be agreed on before anybody writes code. No code yet.
The change: $ARGUMENTS

Use what is given here of the ticket, the tables and the scripts, by their own names. At most 60 lines:
1. What is asked, in two or three sentences, and what is not part of it.
2. What is there already that does part of it, and what this touches: scripts, data sources, tables.
3. The procedures, new and changed: name, parameters, what it returns and when, one job each.
4. What happens when something fails, and what must be written together or not at all.
5. Cases to test: given, when, expect, with real values. The boundaries among them.
6. Questions: what the ticket leaves open or says in two ways, each with the answer you would take.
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
- **Operators & literals:** Assignment is \`:=\`. Exact string comparison is \`==\` (\`=\` is prefix matching). Use \`NIL\`, \`.T.\`, \`.F.\`, and \`.AND.\`, \`.OR.\`, \`.NOT.\` with points, never a colon. Avoid eager \`IIf\` when guarding \`NIL\`, division, or array bounds.
- **Declarations:** \`:PARAMETERS\` first, \`:DEFAULT\` immediately after, \`:DECLARE\` bare identifiers only (no \`:=\` initializer). In \`.ds\` files, use inline \`:PARAMETERS sKey := "";\` instead of \`:DEFAULT\`.
- **Arrays & calls:** SSL arrays use \`{...}\` and are **1-based** (\`1 .. ALen(aArr)\`); \`.NET\` collections via colon access (\`oDs:Tables[0]\`) are 0-based. An array does not grow when you assign past its end, that raises: write a row whole and add it with \`AAdd(aRows, {sId, dDue});\`. Call same-file procedures with \`DoProc("Proc", {args})\`, external scripts with \`ExecFunction("Cat.Script.Proc", {args})\`, class members with \`Me:\`/\`Base:\`, built-in classes with \`Email{}\`, and user classes with \`CreateUdObject("Cat.Class")\`.
- **Error handling:** \`:TRY\` must have \`:CATCH\` and/or \`:FINALLY\`; never use \`:RETURN\`/\`:EXITFOR\`/\`:EXITWHILE\`/\`:LOOP\` inside \`:FINALLY\`. Read \`GetLastSSLError()\` and call \`ClearLastSSLError()\` in \`:CATCH\`. Catch an error only to act on it, and never answer one with an empty result.
- **Types & dates:** There is no \`Type\`, \`ValType\`, \`IsArray\` or \`IsNil\`: use \`LimsTypeEx(vValue)\`. \`Empty(vValue)\` is \`.T.\` for \`NIL\`, \`""\`, 0, \`.F.\`, \`{}\` and an empty date. There is no date literal: \`DateFromNumbers(2026, 1, 31)\`, \`Today()\` and \`Now()\` give dates.
- **Results:** \`:RETURN\` gives one value. Several go in an array: \`:RETURN {dDue, sReason};\`. A data source is run with \`RunDS("Category.Name", {args})\`.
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
  - \`LSelect\`, \`LSelect1\`, \`LSelectC\`, \`LSearch\`, \`RunSQL\`, \`GetDataSet\` — positional \`?\` markers with a values array in its own place, which differs: \`LSelect(sSql,,, {sId})\`, \`LSelect1(sSql,, {sId})\`, \`LSearch(sSql, vDefault,, {sId})\`, \`RunSQL(sSql,, {sId})\`. The empty places are optional, and one of them is the connection: leave it empty unless a connection's name was given.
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
		description: "How a reply gives changed code and new files, so that SSL Studio can put them in place.",
		content: `---
name: SSL Studio Review Format
description: How a reply gives changed code and new files, so that SSL Studio can put them in place.
applyTo: "**/*"
---

# How to give code back in SSL Studio

- **With the tools \`editor_edit\` and \`editor_create\`:** change the files with them, and write no code in the answer. What follows is for when you do not have them.
- Without them you cannot change a file, so never say that you did. The app shows the person your code beside theirs, and they accept it or not.
- **A change to the open file:** show each changed place once, in a \`\`\`ssl block of its own that begins and ends with two unchanged lines, copied exactly. The app puts it where those lines stand.
- **A new file:** write it whole in one block, under a line \`New file: \` with its path in the project.
- **Code that is only talked about:** quote it \`inline\`, so that it is not taken for a change.
- A Markdown table has at most 4 columns, with short values in all but the last.
`,
	},
];

/** Complete curated SSL Studio Starter Pack (13 skills, 5 personas, 8 commands, 3 rules). */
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
	// The part on how to work with file tools is left out: a skill sent in a prompt goes to an agent that has none.
	const body = frontMatter(item.content).body.replace(/\n## Execution mode[^\n]*\n[\s\S]*?(?=\n## )/, "").trim();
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
