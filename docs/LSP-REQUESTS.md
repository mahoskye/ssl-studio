# What SSL Studio needs from starlims-lsp

What SSL Studio asked of `starlims-lsp`, filed there as #359 and #360
(2026-11-01). The language server owns the design; this says what the IDE
needs and why.

**Released in starlims-lsp 0.29.0 (2026-11-03)**, then SSL Studio's pinned
version (mahoskye/starlims-lsp#359, #360, PR #361). The server advertises them as
`capabilities.experimental.ssl.{syntaxTree, callGraph}: 1` (shape version 1,
its `docs/features/custom-requests.md`). SSL Studio reads shape version 1
(`treeFromSyntax` in `src/view/blocks/model.ts`, `fromCallGraph` in
`src/view/graph/model.ts`, tested on that shape), and the self-test calls
both against the bundled server. Only the pinned server is supported: there
is no second way to build either view
([ADR 0060](adr/0060-only-current-versions-are-supported.md)).

## L1: a syntax tree request (needed for blocks mode, M3)

**Why:** the blocks view shows a file as nested procedures, regions and
control flow. It must agree exactly with the server's parse, so it cannot
parse SSL itself.

**Needs:**

- A custom request, for example `ssl/syntaxTree`, taking a document URI and
  returning the tree of the current parse for that document version.
- Each node: a kind, its full range (including the terminating `;`), its
  children, and for named nodes the name and the name's range.
- Kinds the view uses, at least: file banner comment, comment region (open
  and close, with name), `:REGION` text block, procedure (with `:PARAMETERS`
  and `:DEFAULT` as children), the doc block above a procedure, `:IF` /
  `:ELSE`, `:WHILE`, `:FOR`, `:BEGINCASE` with its `:CASE` and
  `:OTHERWISE` arms, `:TRY` / `:CATCH` / `:FINALLY`, a statement, a comment,
  blank-line runs.
- Error nodes for spans the parser could not read, with their ranges.
- **Coverage:** the top-level nodes' ranges, together with the gaps between
  them, cover the document exactly.
- Statement-level granularity is enough. Expressions inside a statement can
  stay opaque text.

**Nice to have:** a notification when the tree changes, or the document
version in the response, so the client can drop stale trees.

## L2: a workspace call graph request (needed for graph mode, M5)

**Why:** graph mode draws scripts and procedures joined by their calls. The
server's workspace index already resolves dotted `DoProc` / `ExecFunction`
targets, `RunDS` data sources and `:INCLUDE` paths for go to definition.

**Needs:**

- A custom request, for example `ssl/callGraph`, optionally scoped to one
  document or symbol and a depth.
- Nodes: scripts, procedures, data sources, with location and the comment
  region each sits in.
- Edges: caller, callee, kind (`DoProc`, `ExecFunction`, `RunDS`,
  `:INCLUDE`), call-site location, and whether the target was resolved.
- Unresolved targets as their own nodes, so missing scripts are visible.

## L3: semantic tokens

**Released in starlims-lsp 0.30.0 (2026-11-03)**
(mahoskye/starlims-lsp#366, PR #367).

The IDE highlights with the formatter's TextMate grammar. Semantic tokens let
it colour procedures, parameters, `:PUBLIC` variables and unknown names apart.
`src/view/editor/semantic.ts` follows VS Code's rules: a theme opts in with
`semanticHighlighting`, `semanticTokenColors` comes first, then the scopes VS
Code maps each token to. A token no rule colours is dropped, so the grammar's
colour stands. Studio Dark and Light opt in and colour `variable.public` and
`variable.unknown`. Blocks mode's code chips stay with the grammar.

## Asked on 2026-11-18

Found by opening a project with classes in the IDE
(`examples/due-dates`), and by running it. The IDE cannot fill any of these
in by itself, because it does not read SSL (ADR 0003). Filed on
`starlims-lsp`:

| Request | Issue |
| --- | --- |
| L4 | mahoskye/starlims-lsp#369 |
| L6 | mahoskye/starlims-lsp#370 |
| L7 | mahoskye/starlims-lsp#371 |
| L8 | mahoskye/starlims-lsp#372 |

L5 needed no request: shape version 1 already gives it.

L6 was withdrawn on 2026-11-25, and its issue closed as not planned: see
its section.

### L4: classes in the call graph

**Why:** the graph draws `ExecFunction`, `DoProc`, `RunDS` and `:INCLUDE`
edges. A project built on classes shows little of its real structure:
`SetSampleDueDates` has no line to the rule it creates or to the method it
calls on it.

**Released in starlims-lsp 0.31.0 (2026-11-18)**, then SSL Studio's pinned
version (mahoskye/starlims-lsp#369, PR #373). `ssl/callGraph` sends three
more edge kinds, and the shape version stays 1:

- `CreateUdObject`: from the procedure holding
  `CreateUdObject("Category.Class", …)` to the class file.
- `Method`: from the procedure holding `Me:Method()`, `Base:Method()` or
  `oObject:Method()` to the method, in the class or the nearest ancestor that
  declares it. `oObject` counts only when every assignment to it in that
  procedure is a `CreateUdObject` of one class.
- `Inherit`: from a class file to the parent its `:INHERIT` names.

**What the server cannot say:** the class of an object that another
procedure made. In the demo, `SetSampleDueDates` gets its rule from
`DueRules.RuleFor`, which creates one of two classes, so its
`oRule:DueDate()` has no line. The graph shows the path there is:
`PlanDueDate` calls `RuleFor`, and `RuleFor` creates both classes.

**In the IDE:** the three relations are drawn apart from calls and from
each other by the shape of the line (dashed inherits, dotted creates, dash
and dot for a method call), the key names the ones on screen, the list says
"creates an object of", "calls the method" and "inherits", and a class
file's top-level box is labelled as the class
(`src/view/graph/model.ts`, `relationOf`).

**No reading of its own:** until 0.31.0 the IDE worked inheritance out by
itself, from the `:INHERIT` statement the syntax tree marks. That is gone.

### L5: a class header and doc blocks in the syntax tree

**Done in the IDE on shape version 1 (2026-11-18).** The tree already gives
what was needed: `docBlock` for the comment above a procedure, and
`statement` nodes with the keywords `CLASS`, `INHERIT` and `DECLARE`. Blocks
now draws a procedure with its doc block as one card, and the `:CLASS` line
with what it inherits and its fields as the class's head.

**Would still help:** the class's name and its parent's name as `name` and
`nameRange` on those statements, so that the IDE need not cut them out of
the statement's text; and the ranges of a doc block's Description,
Parameters and Returns parts, for the vision's "doc block as a form".

### L6: the tables a script reads and writes

**Withdrawn on 2026-11-25.** Which tables a script's SQL names is a
feature of the IDE, not a fact about the language: it only means something
beside a project's own description of its tables, which few projects keep.
The user: "I don't want to bloat the lsp by adding ide features when it
should not be the lsps responsibility." The IDE finds the tables itself, by
their names in a script's text outside its comments; what it needs of the
server for that is where the comments and strings are (L9). What was asked
is kept below as it was written.

**Why:** a project keeps its tables under `schema/database/` (ADRs 0006
and 0026). Nothing
connects a script's SQL to them: the agent is not given the tables a script
uses, and a column that does not exist is not reported.

A registry of database objects waits on this too (2026-11-19). The IDE can
look for a row's name in the project's files, which is a search and reads no
SSL; it cannot say which tables the scripts use that no row lists.

**Needs:**

- A request that lists, for a document, the tables and columns its SQL
  strings name, each with the range of the SQL string and whether it is read
  or written.
- Later: a diagnostic for a table or column that a schema source does not
  have, once the server is given one.

### L7: the required exception to "prefer unannotated procedures"

**Why:** the style guide prefers procedures without `/*@private;`, with one
required exception: a raise-only helper must be private
(`private_raise_only_helpers`). The server's `visibility_annotation_usage`
reports every annotation, the required ones included, and leaves a reviewer
to confirm the exception. In the IDE that means a correct script shows
information rows that can never be cleared: `SetSampleDueDates` in
`examples/due-dates` shows one for each private helper.

**Needs:** either the diagnostic left off a procedure the server can see is
raise-only (it raises, or lets an error out, and returns no failure value),
or a field on the diagnostic that says "this is the required exception", so
the IDE can show it as confirmed and not as a finding.

**Released in starlims-lsp 0.32.0 (2026-11-25)**
(mahoskye/starlims-lsp#371, PR #376). The note is left off a
`/*@private;` procedure that holds a `RaiseError` which leaves it: one that
no `:TRY` with a `:CATCH`, and no `:ERROR` handler of that procedure,
catches. A helper that raises nothing itself and only lets an error pass is
still reported, and so is `/*@protected;`. The IDE needed no change: it
shows what the server reports.

### L8: what the server accepts and STARLIMS does not

**Why:** the demo project was clean under `--validate --strict` and did not
run. Its tests were then run in the SSL sandbox runner (a separate
compatibility runtime that models the STARLIMS compiler and executor; it is
not STARLIMS). Each row is something the runner refuses, or warns of, that
the server says nothing about. A project the server calls clean should run.

**Needs** a diagnostic for each, once the behaviour is confirmed against
STARLIMS itself:

| Construct | The runner says | The server says |
| --- | --- | --- |
| `DoProc("Name", aVariable)` | Compile error: invalid arguments for `doproc` | nothing |
| An include's variable, read in a called procedure | Undefined at run time | nothing |
| `IIf(b, DoProc(...), DoProc(...))` | Warning: an argument should be a constant or a name | nothing |

- **The first:** `DoProc`'s arguments must be written as an array literal.
- **The second:** a variable declared and set at the top of an included
  script exists only while the including script's own lines run. A procedure
  entered by its three-part name (`ExecFunction("Cat.Script.Proc")`) runs
  alone, and the variable is not there. An included procedure is.

**The other way round:** the server reports `doproc_in_class` for `DoProc`
in a method of a class that includes a script; the runner runs it.

**The first row is released in starlims-lsp 0.32.0 (2026-11-25)**, as the
error `doproc_args_not_array_literal`, verified on STARLIMS 12. It reports a
one-part literal name whose arguments are not written as `{...}`, and
nothing else: a name held in a variable, a dotted name and `ExecFunction`
are left alone. The same release reports junk after a block keyword
(`:ENDIF 1;`) and a malformed declaration list or header (`:DECLARE nA nB;`)
as `unexpected_token`; both used to pass. The demo project is still clean
under it.

**The rest is answered in starlims-lsp 0.33.0 (2026-11-27)**, after a run of
each on STARLIMS 12; #372 is closed:

- **The third row** is the warning `iif_guard_ineffective`, for the shape
  that fails at run time. `IIf` works out both of its value arguments, so
  a read the test was meant to guard (`IIf(Empty(aRows), 0, aRows[1, 1])`)
  raises when the test is true.
- **The second row has no diagnostic, by decision** (the server's D22). A
  procedure entered by its three-part name reads the variables declared
  anywhere up the call stack, so one call site cannot show whether the
  name is there.
- **`doproc_in_class` stands.** A bare `DoProc` in such a method does not
  compile on STARLIMS 12; the runner was wrong to run it.

The same release fails validation on four more `DoProc` shapes
(`DoProc("Name",)` among them) and a quoted `:INHERIT` parent. The demo
project is still clean under it. The IDE needed no change: it shows what
the server reports, and lists no codes of its own.

## Asked on 2026-11-25

Found by the fourth audit of the IDE. `stripCodeComments` in
`src/shared/schemaIndex.ts` and `SSL_DECL_LINE_RE` in
`src/view/editor/schemaHover.ts` read SSL by hand (ADR 0003), and 0.31.0
has no tokens to put in their place: they stay until it has. The Blocks
view's range format met an answer that reached past the lines it asked for.
Filed on `starlims-lsp` as one issue. It asks for no feature of the IDE:
ordinary semantic tokens, and a defect mended.

**Both are released in starlims-lsp 0.32.0 (2026-11-25)**
(mahoskye/starlims-lsp#375, PR #376). The two readers named above are gone
from the IDE.

| Request | Issue |
| --- | --- |
| L9 | mahoskye/starlims-lsp#375 |
| L10 | mahoskye/starlims-lsp#375 |

### L9: tokens for comments, strings, class names, labels and keywords

**Why:** the IDE looks for a described table's name in a script outside its
comments (column hover and completion, the schema sent to the agent, the
graph's tables), and offers no table hover or link on a keyword or on a
name that is being declared. Both need facts about SSL that the IDE may not
work out itself: where a comment or a string begins and ends, and what kind
of word a word is. The semantic tokens of 0.31.0 are function, method,
parameter, variable, property and class only.

**Needs:**

- `comment` and `string` semantic tokens for every comment and string
  literal of a document, comments inside a statement included.
- A semantic token on the name in `:CLASS Name;` and in `:LABEL name;`, and
  `keyword` tokens.

**What came (0.32.0):** not semantic tokens for comments, strings and
keywords, which would paint over what the grammar colours inside a string,
but a request of their own. `ssl/lexicalTokens` answers, for an open
document, the ranges of its comments, strings and keywords, and of the two
spans the server does not read into: the text a `:REGION` keeps and a code
block. It is advertised as `capabilities.experimental.ssl.lexicalTokens: 1`.
The names in `:CLASS Name;` and `:LABEL name;` are semantic tokens, `class`
and `label`, each with `declaration`.

**In the IDE:**

- `src/shared/lexicalTokens.ts` places the server's ranges in the text;
  `src/view/lsp/facts.ts` asks once for each version of a document.
- The search for a table's name is given the text without its comments
  (`withoutComments`). A file that is not open is asked about as a scratch
  document under its own file ending (`session.scratchLexical`).
- A word is no table where it is a keyword, a member after `:`, or a name
  its statement declares (`isSslOwnWord`), from the keyword tokens and the
  semantic tokens.
- `label` is in the editor's legend, coloured as the grammar colours one.
- The Call Graph leaves out the IDE's own scratch documents, which the
  server counts while they are open.

**Until the server has answered** the comments are the ones highlighting
reads from the grammar, and a keyword is not known to be one: a table called
`REGION` is linked from `:REGION`. With no server nothing is known of a word.

**Not the server's to say:** where the comments are in the SQL of a data
source. It reads such a body as no SSL and answers no tokens in it, and
that is where its part ends. What connects a project's tables to its SQL
is the IDE's own (the user, 2026-11-25; ADR 0026's change log). The IDE
finds SQL's two kinds of comment itself, in the text of a data source that
the server did not read as SSL (`withoutComments`).

**Asked only where there is a table.** Few projects describe their
tables. In one that does not, none of this runs: no text is prepared for
the search and the server is sent none of these requests
(`hasSchemaTables`, `src/shared/schemaIndex.ts`).

### L10: a range format that keeps to its range

**Why:** a visual edit is a text edit and then a range format of the lines
it touched (ADR 0002). Asked for one line whose statement has no end (a
bracket left open), 0.31.0 answers for every line to the end of the
procedure and pushes them in. The IDE now applies an answer only when it
stays inside the lines asked for (`formatStaysWithin`,
`src/view/blocks/model.ts`), so the edited line is left unformatted there.

**Needs:** an answer that keeps to the range asked for, or no answer, when
the statement in it cannot be read to its end.

**What came (0.32.0):** a `;` now ends the brackets its statement left
open, so a line with a bracket left open is answered for that line alone,
and a full format no longer pushes the rest of the file in under it.

**In the IDE:** the edited line is formatted there again. `formatStaysWithin`
stays, because one case still reaches past the line asked for, and rightly:
a statement with no `;` at all runs on into the next line, for the server
as for STARLIMS. That answer is not applied
(`test/pass4Regressions.test.ts` asks the pinned server both).

## Reported on 2026-11-27

Found by the second review of the editor, and checked against the server's
own specification at 0.32.0 before they were reported: each answer breaks
a rule the server's catalog states. Three defects, no feature of the IDE.
**All three are answered in starlims-lsp 0.33.1 (2026-11-27)**; #378, #379
and #380 are closed. The IDE needed no
change, since it applies what the server answers. `test/lspDefectsAnswered.test.ts`
asks the pinned server each case; every one of its tests fails on 0.33.0.

Other findings of that review were left with the server as they are,
because its specification calls them intended: a range format keeps its
first line's indentation (formatting A2, so the IDE takes a selection's
lines from a whole-document format, ADR 0043); Ctrl+Space after `oObj:Pre`
gives the full list; a `:` after a space gives keywords; workspace symbols
match by substring. `DoProc("X")` reaching a procedure of an `:INCLUDE`d
script is a request the IDE has not made.

| Request | Issue |
| --- | --- |
| L11 | mahoskye/starlims-lsp#378 |
| L12 | mahoskye/starlims-lsp#379 |
| L13 | mahoskye/starlims-lsp#380 |

### L11: no rename of `.T.`, `.F.`, `.AND.`, `.OR.` or `.NOT.`

Prepare-rename on `.T.` offers `T` as a name, and the rename then turns
every `.T.` in the file into `.Z.` (or whatever was typed). The catalog
says prepare-rename must refuse literals and operators. The IDE applies
what the server answers, so it has nothing to guard here.

**What came (0.33.1):** prepare-rename and rename on the letters of any of
the five answer nothing, so the editor says the name cannot be renamed.
Renaming a variable spelled `t` (or `f`, `and`, `or`, `not`) edits the
variable alone, and find references on it no longer lists the dotted
tokens.

### L12: one unit for columns and token lengths

With non-ASCII text in a string (`°`, `µ`, `é`), signature help counts
the wrong argument for a few characters after the next comma, and a
SQL placeholder's hover can come back empty. The server compares character
columns with `len` of a token's text, which counts bytes.

**What came (0.33.1):** a token's extent is counted in characters. Signature
help moves to the next parameter at the comma, a placeholder hovers from
its first letter, and member completion and the placeholder findings'
ranges are right after such text too. The same release fixed a
placeholder's hover on the later lines of a multi-line string, which had
never answered.

### L13: `Me:` lists the class's own members

In a class written in the workspace, `Me:` offers nothing; the catalog's
A4 says the enclosing class's members are listed. The server looks only
among the built-in classes.

**What came (0.33.1):** `Me:` lists the class's fields and methods, the
procedures of the scripts it `:INCLUDE`s and what it inherits; `Base:`
lists what it inherits. A method is offered as a snippet with its
parameters as placeholders, which the editor already inserts as one.

## Added on 2026-12-14 (ADR 0059)

Three standard LSP 3.16 requests implemented in `starlims-lsp` (catalog entries
`feature.code_actions`, `feature.document_highlight`, `feature.selection_range`)
and wired capability-gated in SSL Studio, so a server without them degrades
cleanly. **All three are released in starlims-lsp 0.34.0 (2026-12-15)**
(mahoskye/starlims-lsp#386). SSL Studio's pinned version is **0.40.1**
(2027-01-02; 0.34.0 was skipped because its Fix All could change what a
script does).

| Request | Method | Capability |
| --- | --- | --- |
| L14 | `codeAction` | `codeActionProvider` |
| L15 | `documentHighlight` | `documentHighlightProvider` |
| L16 | `selectionRange` | `selectionRangeProvider` |

### L14: code actions (`textDocument/codeAction`)

**Why:** SSL Studio's editor (`Ctrl+.`), Command Palette (`SSL: Fix All Auto-Fixable Issues`), and `ReviewView` (**Quick Fix (N)**) need deterministic, lexer/parser-backed repairs for mechanical SSL mistakes without duplicating any SSL parsing in the IDE (ADR 0003) or spending LLM tokens.

**Behavior:** advertises `codeActionKinds: ["quickfix", "source.fixAll"]`. Safe mechanical fixes are marked `isPreferred: true` and aggregated non-overlapping into atomic `source.fixAll`; explicit-intent fixes (`equals_vs_strict_equals`, and since 0.35.0 `prefer_exitcase`, `unqualified_field_read` and `unqualified_field_assignment`) and `@ssl-disable-next-line` suppressions are `isPreferred: false` and excluded from `source.fixAll`.

### L15: document highlight (`textDocument/documentHighlight`)

**Why:** moving the cursor onto a variable, parameter, or same-file procedure should highlight every in-scope occurrence with `Read` vs `Write` distinction without leaking into shadowed procedures, comments, plain strings, `:member` accesses, or SQL data-source bodies.

### L16: selection range (`textDocument/selectionRange`)

**Why:** AST-aware expand/shrink selection (`Shift+Alt+Right` / `Shift+Alt+Left`) backed by `BuildSyntaxTree` and lexer tokens lets authors select inner string contents, tokens, statements, branches, control-flow blocks, and whole procedures cleanly.

## What 0.35.0 changed (2026-12-15)

None of it was asked for here. It comes from an audit of 0.34.0, and the IDE
shows or applies it as it comes. `test/lsp035Answers.test.ts` asks the pinned
server the first three.

- **Fix All makes 12 fixes, not 15.** A missing `:EXITCASE;` and an
  unqualified class field are offered one at a time only, because repairing
  them can change what a script does (ADR 0059, Amendments).
- **A rename can be refused with a reason.** A new name already in use where
  the symbol is used is an error that names it, and the IDE shows it. Labels,
  class names, module paths and region names are refused with no reason, so
  the editor says "Nothing to rename here." A `?name?` placeholder is renamed
  with its variable.
- **Names inside a code block are read.** Go to definition, rename, highlights
  and inlay hints work in `{|x| ...}`, and calls there are in the call graph.
- **Formatted SQL inside strings changes once.** Its whitespace, line breaks
  and the casing of names differ from what 0.33.1 wrote. Nothing outside
  strings does.
- **False findings are gone:** `comment_swallows_code` on a line commented out
  with `/*/`, and `unused_variable` for a variable read only in a code block.

## What 0.36.0 changed (2026-12-22)

SSL Studio pinned `starlims-lsp` 0.36.0, synced `ssl.tmLanguage.json` from
`ssl-style-guide` `schema-v1.12.0` (`ssl-mcp-server` 1.19.0), and added live
contract checks in `test/lsp036Answers.test.ts`.

- **Eight new diagnostic codes** (6 compile errors: `missing_semicolon`,
  `datasource_repeated_parameters`, `unknown_method`,
  `glued_logical_operator`, `duplicate_procedure`,
  `builder_directive_left_in_sql`; 2 warnings: `comment_runs_into_code`,
  `unknown_procedure`), all synced into `DIAGNOSTIC_HINTS` in
  `src/shared/sslStarterPack.ts`.
- **SQL string detection defaults to `false`**
  (`ssl.format.sql.detectSQLStrings: false`), so prose strings starting with
  SQL verbs stay untouched while SQL passed directly to SQL functions or held
  in a single-use local passed only to a SQL function still formats cleanly.
  `wholeStyle()` in `src/shared/styleProfile.ts` matches this default, and
  Style Profile bounds match v0.36.0 validation (`maxLineLength` `0..200`,
  `blankLinesBetweenProcs` `0..3`).
- **Classes in Go to Definition, Hover, References, Highlight, and
  Completion:** `Me:`, `Base:`, single-class `oObj:`, `:INHERIT`, and
  `CreateUdObject` resolve natively.
- **Cross-file navigation, `:INCLUDE` rename, and flat-folder resolution:**
  `textDocument/definition` and `workspace/symbol` return procedure name
  ranges directly (the IDE drops its 0.35.0 `onItsName` definition workaround
  under ADR 0060, keeping `openAtName` for Call Graph nodes); 2-part
  `Category.Script` targets resolve by parent folder name outside
  `Server Scripts/`; procedure rename now follows `:INCLUDE` callers; and
  `window/showMessage` warnings from the server (such as rename calls left
  behind) are surfaced directly as persistent notices in the IDE.
- **Linear large-file scaling and `:BEGININLINECODE` isolation (D23/D24):**
  inline-code bodies stay verbatim across formatting, checks, and navigation,
  and large-file formatting/symbol/code-action paths run in linear time.

## What 0.40.0 and 0.40.1 changed (2027-01-02)

SSL Studio pins `starlims-lsp` **0.40.1**. L28 to L36 are answered, all in 0.40.0
(#417 to #423 and #425). Open is
[L37](#l37-a-category-with-a-dot-in-its-name-found-on-2027-01-02-filed-as-437).
`test/lsp040Answers.test.ts` asks the pinned server L28 to L35.

What the IDE did about it:

- **The hints are those of the script that is called** (L34). `ExecFunction`'s and
  `DoProc`'s own two names are left out by the house style. The style profile can turn
  them on, and the server's own preset has them.
- **Hints follow a change in another file.** The server says when they are out of date,
  and the editor asks again.
- **Two more checks can be turned on** in the style profile (L28, L30): a name that is
  assigned and declared nowhere, and a variable that is read and never given a value.
  Both are off by default. `--strict` has neither, so the stricter check of code that a
  model wrote has them only where the profile does.
- **Calls are placed by the whole name** (L29, L33). A call to a script that moved used
  to be led to the one of the same name elsewhere, and Health named that one as where it
  is now. The server makes no such guess any more, so Health finds it itself, by the names
  of the files and of the procedures the server gives. The same covers L37 in Health and
  in a release. A flow chart goes by the words of the code, as before.
- **Three new codes have a repair hint.**
- **The problems of closed files** (L36) have a part of their own in Problems, which asks
  while it is shown ([ADR 0138](adr/0138-problems-lists-the-files-that-are-not-open-apart.md)).

Not used yet:

- **What a string stands in** (L31). `src/shared/unknownColumns.ts` still reads the
  brackets around a statement itself ([ADR 0114](adr/0114-a-column-that-its-table-does-not-have-is-noted.md)).

## What 0.37.0 to 0.39.0 changed (2026-12-24)

Every request filed up to then (L1 to L25 and L27) is answered.
`test/lsp039Answers.test.ts` asks the pinned server each of them.

| Request | Issue | Since |
| --- | --- | --- |
| L17 to L19 | #399 to #401 | 0.37.0 |
| L20 to L24 | #402 to #406 | 0.37.0 |
| L25 | #410 | 0.38.0 |
| L27 | #411 | 0.38.0 |

What the IDE did about it:

- **Settings go by folder at the server.** The server asks for each folder's, and
  the answer goes over what it was sent. The IDE sends the primary folder's
  settings, and answers for the folders whose own differ, with all of them: what
  an answer leaves out would be the primary folder's. Sending another style just
  before a format, and the first one back after it, is gone. So is the check of
  one folder's file by the active folder's rules.
- **An answer is not in force at once.** In a trial, 364 of 400 formats asked for
  right after the answer still came in the old style. What is sent is in force
  for the next request. So a folder that has the primary folder's style gets no
  answer of its own, and with one folder there is nothing to wait for.
- **The server says which calls a rename left,** once, with `Show them`. The IDE's
  own count from the call graph is gone: it said the same a second time, and took
  a `DoProc` of that name in a script with no `:INCLUDE` for a call left behind.
- **Three checks can be turned on** in the style profile: undeclared variables,
  `?Name?` in SQL with no such variable, and calls to scripts that are not in the
  workspace. All are off by default.
- **Code a model wrote still gets the strict check** in a process of its own. The
  settings are the user's, for their own code, and a model's is judged whether
  they are on or off.
- **Four new codes have a repair hint** (`src/shared/sslStarterPack.ts`):
  `sql_values_misplaced`, `bare_keyword_statement`,
  `datasource_sql_colon_placeholder` and `unknown_script`.

Two things stay as they are, by the server's design:

- `F2` on the name in `DoProc("MaxDays")` finds nothing to rename. The rename is
  made at the procedure, where `F12` leads.
- A call on an object whose class nothing settles (`oGiven:Title()` on a
  parameter) is left on the old name and named in the message.

## Asked on 2026-12-23: L17 to L19

**Answered in 0.37.0.** "Now" below is 0.36.0.

Three gaps that the open P2 findings rest on ([FINDINGS](qa/FINDINGS.md)).
Each was asked of the pinned 0.36.0 directly on 2026-12-23 and filed there the
same day: L17 as mahoskye/starlims-lsp#399, L18 as #400, L19 as #401. They are
SSL facts or the server's own settings, so the IDE builds nothing in their
place (ADR 0003).

### L17: a call through `:INCLUDE` leads to its procedure

`Rules/Lib.ssl` holds `:PROCEDURE MaxDays;`. `Rules/Use.ssl` has
`:INCLUDE Rules.Lib;` and calls `DoProc("MaxDays")`.

- **Now:** definition and rename at the call answer `null`; references of
  the definition leave the call out; `ssl/callGraph` has it as
  `unresolved`. A rename at the definition does change the call, so the
  server knows the link in that one direction.
- **Wanted:** the four agree with that rename.

### L18: a method's rename reaches `Me:` and `Base:`

A class has `:PROCEDURE Area;`, and another of its methods returns
`Me:Area() * 2`.

- **Now:** a rename at `Area` changes the declaration alone, and the class is
  broken. References find the call, and `ssl/callGraph` has it as a `Method`
  edge from `Twice` to `Area`.
- **Wanted:** the calls through `Me:`, and through `Base:` in classes that
  inherit from it, are in the edit. A call on a variable (`oRule:Area()`) is
  in it where definition finds its class, and is otherwise reported as left
  behind.

### L19: settings for each folder

- **Now:** the server holds one set of `ssl` settings, and
  `workspace/didChangeConfiguration` replaces it for every open file. In a
  workspace of two folders with two house styles, one of them is checked by
  the other's.
- **Wanted:** where the client has `workspace.configuration`, the server asks
  for `ssl` with the file's `scopeUri`, which the IDE already answers for each
  folder. Without that ability in the client, nothing changes.

## Asked on 2026-12-24: L20 to L24

**Answered in 0.37.0.** "Now" below is 0.36.0.

Five gaps met while a local model wrote SSL for a day. Each was asked of the
pinned 0.36.0, and what the code does was seen in the SSL runner. Filed there
the same day: L20 as mahoskye/starlims-lsp#402, L21 as #403, L22 as #404, L23
as #405, L24 as #406.

### L20: values in the place of the connection

- **Now:** `RunSQL(sSql, {"A"})` and `SQLExecute(sSql,, {"A"})` get no
  finding, and fail when they run.
- **Wanted:** a finding where an array literal stands in the place of a string
  or a boolean in a SQL function's call.

### L21: a keyword without its colon

- **Now:** `EXITFOR;`, `LOOP;` and `RETURN;` read as variables. Only the strict
  check says so, as `undeclared_variable`.
- **Wanted:** a finding of its own, on by default, with a fix.

### L22: an `ExecFunction` target that is not there

- **Now:** `unknown_procedure` covers a procedure missing from a script that is
  there. It leaves out a missing script or category on purpose, since a
  workspace may hold one part of a system.
- **Wanted:** a rule that can be turned on for a workspace that holds all of it.

### L23: the strict checks in the editor

- **Now:** `undeclared_variable` and `invalid_sql_param` come from
  `--validate --strict` alone, so the IDE runs a second process.
- **Wanted:** a setting for each, off by default, as `unusedVariables` has.

### L24: two missing fixes

- **Now:** `:AND.` is an "Unknown token", and `comment_swallows_code` has no fix.
- **Wanted:** a finding that names the operator, with a fix; and a fix, never
  part of Fix All, that ends the comment after its `*/`.

## Asked on 2026-12-24: L25 and L27

**Answered in 0.38.0,** and L25 in full in 0.39.0. "Now" below is 0.36.0.

From the first working days ([qa/WORKDAY.md](qa/WORKDAY.md)), seen against the
bundled 0.36.0 and tried again on 0.37.0 before they were filed: L25 as
mahoskye/starlims-lsp#410, L27 as #411.

### L25: a `:name` in the SQL of a data source

- **Now:** `WHERE SECTION_CODE = :sSection` in a SQL `.ds` whose header has
  `sSection` gives no finding. The style guide asks for `@sSection` on every
  database.
- **Wanted:** a finding that names the marker, with a fix.

### L26: the last error used as text (not asked)

- It was to be a finding where `GetLastSSLError()` goes to a parameter that is
  described as a string. Run in the SSL runner on 2026-12-24, that works: the
  error is raised again, joined to a text and saved with its description. There
  is nothing to report.

### L27: a comment with both endings

- **Now:** `/* Get the rows; */` gives `comment_text_after_terminator`, whose
  message says to remove the `;`. What is left is `/* Get the rows */`, which
  swallows the next line. The agent wrote nine such comments in one file. The
  only action offered is to suppress the finding.
- **Wanted:** where only the `*/` is stranded, a message that says so, and a fix
  that takes it away.

## Found from 2026-12-25 to 2026-12-28: L28 to L36

**Answered in 0.40.0.** "Now" below is 0.39.0.

### L28: a variable that only an assignment makes (found on 2026-12-25, filed as #417)

- **Now:** `aRow := aLines[nAt][2];` in a procedure that has no `:DECLARE` for `aRow`
  gives no finding, also with `undeclaredVariables` on: the check leaves out on purpose
  what an assignment creates. The agent wrote such a script and was told that nothing is
  wrong with it.
- **Wanted:** a check of its own that can be turned on, for a name that is assigned and
  declared nowhere in the file. The style guide asks for `:DECLARE` for every local
  variable.

### L29: a call whose script is not there is called resolved (found on 2026-12-26, filed as #418)

- **Now:** `DoProc("Reports.DayCount.LateCount")` after the script was moved to
  `Orders/DueDate.ssl`: `ssl/callGraph` gives the call with `resolved: true` and leads to
  `LateCount` of `Orders.DueDate`, since a procedure of that name is there. Only `target`
  still has the written name. The app compares the two by itself to list such a call.
- **Wanted:** `resolved: false` where the script that is named does not exist. A script of
  another name could be given beside it, as a guess.

### L30: a variable that is read and never given a value (found on 2026-12-26, filed as #419)

- **Now:** a procedure declares `sCourier`, hands it on to a call, and no line of it gives the
  variable a value: no finding. The agent had lost the line `sCourier := …` when it moved code
  into another script, and every check said that all is well.
- **Wanted:** a finding for a local variable that is read, and that nothing in its procedure
  assigns, takes as a parameter or hands on by reference.

### L31: where a string goes (found on 2026-12-27, filed as #420)

- **Now:** `ssl/lexicalTokens` says where the strings of a script are, and `ssl/syntaxTree` goes
  down to whole statements. Whether a string is an argument, and of which call, or is given to
  a variable, joined with `+` or put into a list, no request says. The app looks at the brackets
  and names around a string by itself to tell whether an SQL statement in it is whole (ADR 0114).
- **Wanted:** for each string, or for those asked about, what it stands in: the call and the
  number of the argument, the variable it is given to, or the operator it is joined with. And
  for a variable, the places in its procedure where it is written and read.

### L32: a SQL data source under a header alone (found on 2026-12-27, filed as #421)

- **Now:** a `.ds` that opens with `/* Readings;` and goes on with `SELECT …` on the next line is
  checked as SSL: `comment_text_after_terminator` on line 1, and an error for each `T.COLUMN`.
  With a `:PARAMETERS` line between the two, or with the comment closed by `*/`, it is SQL and
  nothing is reported.
- **Wanted:** that it is read as SQL there too, or, if STARLIMS does not take such a file, one
  finding that says what the header lacks.

### L33: a class or a data source is found by its last name alone (found on 2026-12-28, filed as #418)

- **Now:** with `Rain/Gauge.ssl` and `Snow/Gauge.ssl` in a project, `ssl/callGraph` gives for
  `CreateUdObject("Snow.Gauge")` an edge to each of the two, both resolved and with the same
  `target`. `oGauge:Read()` then goes to the `Read` of both. A data source called by `RunDS` is
  the same. So a flow chart cannot tell that its code reads the wrong gauge.
- **Wanted:** one edge, to the file of the category that is written. Where that one does not
  exist, `resolved: false`, as asked for in L29.

### L34: hints that name the dispatcher's parameters (found on 2026-12-25, filed as #422)

- **Now:** `ExecFunction("Rain.Gauge.Read", {sGauge, dDay})` is hinted with `sName:` and
  `aParameters:`, the same two words on every such line, and `DoProc` with two of its own.
  They stay whatever the least number of parameters is set to. Only a `DoProc` of a procedure
  in the same script has that one's own names as well.
- **Wanted:** where the target is known, the names of its own parameters before the values in
  the list (`sGauge:`, `dDay:`), and no hint for the dispatcher's two. Where it is not known,
  none.

### L35: size notes in a script of tests (found on 2026-12-25, filed as #425)

- **Now:** `script_size_review` tells a script with more than 12 procedures to check what it is
  responsible for. A script of tests has one small procedure for each case, and is told so
  as it should be growing.
- **Wanted:** the count left out for a file whose name ends in `Tests`, as the style guide names
  a script of unit tests. The user decided on 2027-01-01 that the guide exempts them from the
  count. The 400 lines and the 50 KB still hold.

### L36: findings for files that are not open (found on 2026-12-25, filed as #423)

- **Now:** after a procedure is split off or renamed by hand, `unknown_procedure` and
  `unknown_method` tell of the calls left behind only in files that are open. The callers in
  closed scripts are listed nowhere. A field of a class that is gone is told of in no file.
- **Wanted:** on request, the findings of the workspace's closed files, at least those that
  depend on other files (`workspace/diagnostic`, or a request of its own that can be stopped
  and answers in parts). The field was not asked for: the server
  leaves fields out on purpose, since assigning one makes it.

## Open: L37

### L37: a category with a dot in its name (found on 2027-01-02, filed as #437)

- **Now:** with `Rain.Days/Gauge.ssl` in plain folders, `ssl/callGraph` gives
  `CreateUdObject("Rain.Days.Gauge")` as `resolved: false`, and so for a procedure, a data
  source and an `:INCLUDE` of that category. 0.39.0 found them by their last name. Under
  `Server Scripts/` they are found.
- **Wanted:** a folder whose name is the whole category counts as that category.
