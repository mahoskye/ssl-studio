# Roadmap

Ranked. Each milestone ends in something usable.

## M0: spikes (a day or two)

**Mostly done (2026-11-01)**, results in [spikes/M0.md](spikes/M0.md).
Monaco works in WebKitGTK and in the Electrobun window, the LSP bridge works
over Electrobun's RPC, opencode's API is mapped and tried on the local
model, Solid chosen. The remote machine turned out to be Windows (see M6).

- An Electrobun window on Linux running Monaco with the TextMate grammar and
  a VS Code theme, talking to `starlims-lsp --stdio` through Bun. Decide CEF
  or system webview (ADR 0001).
- Choose the UI library (Solid or Svelte) by building the Objects panel in
  each, roughly.
- Probe the opencode 2.2.5 service API: version endpoint, sessions, prompts,
  the event stream, model list, per-session permissions, skill loading.
  Record the fake from a session on the local model (ADR 0004).
- Find out the remote machine's OS and opencode version.

## M1: a text IDE for daily use

**Done (2026-11-01).** Electrobun app and a browser host for development;
every server feature, multi-file definition and references, rename; format
on save widened to the changed procedures; local history with diff and
restore; `hutch run selftest` checks the desktop build.
Semantic highlighting from starlims-lsp 0.30.0 (L3, 2026-11-03).

- Open a folder; file tree; tabs; split editors.
- All the language server's features; format on save; the Problems panel.
- Light and dark themes; VS Code theme import.
- Status bar: language server and opencode versions, the size meter.
- Local history on save.

## M2: panels and house style

**Done (2026-11-01)**, except what waits on the language server: the Objects
panel shows what document symbols carry (regions, procedures, parameters);
`:INCLUDE`s and calls need L2. The style profile edits the server's own
`ssl` settings over a house preset (decisions 0002, 0005, 0006); the house
preset turns off `c_style_comment_closer`, which flags the Designer banner's
`*/;` closer that decision 0005 prescribes.

- Objects panel from document symbols (regions, procedures, publics, includes,
  calls).
- Palette with templates from the style profile: Designer banner, procedure
  doc block (program decision 0005).
- Reference panel.
- Health panel and the size limits (program decision 0006).
- Style profile editor, mapped to the language server's settings.
- Region minimap; breadcrumbs.

## M3: blocks mode

**First version done (2026-11-01), on what the server already gives.** The
tree is built from document symbols (comment regions, procedures and their
parameters) and folding ranges (control flow, comments, `:REGION` text):
region frames in their colours, procedure cards, control-flow blocks, code
chips coloured by the theme, the banner as a card. Selection follows the text
cursor; moves (siblings up and down), wrap in a region, delete, in-place
editing of chips and drops from the palette are all text edits on the same
model, with one undo stack. The coverage test runs over recorded server
data for every fixture.

With L1 (the server's `ssl/syntaxTree`, released in starlims-lsp 0.29.0 on
2026-11-03): statement-level chips,
`:ELSE`/`:CASE`/`:CATCH` arms as their own blocks, unreadable spans as raw
blocks. The self-test checks the tree on Linux and Windows. A block's header
shows its condition as a field (`:IF` · `Empty(sSampleId)` · `;`), cut from
the server's `headerRange`; editing it replaces only that span, as one undo
step (2026-11-03).

1. Read-only blocks view, synced selection with text mode, region frames with
   colours, collapse. The round-trip coverage test over all fixtures.
2. Block moves: reorder statements and procedures, move into or out of
   regions, wrap in a region.
3. In-place editing of chips and fields (conditions, parameters, banner and
   doc-block forms); drag from the palette.

## M4: agents

**Done (2026-11-01).** A private `opencode serve --stdio` per app run (or an
attached server), version-checked, every session with a set model (local
by default; a paid one asks first) and deny rules for shell, web,
outside-workspace access and questions. The tidy sequence runs step by
step; since the agent has no file tools (M0), the IDE supplies the file,
the note at `design/<name>.tidy.md` and the callers it finds through the
language server, and reviews each step with the runner's checks. Tests use
a fake of the API (`test/fake-opencode.ts`); the real path was checked once
on the local model. opencode 2.2.5 runs two code-mode helpers,
`worktree_create` and `session_move`, without any permission check, so no
rule or policy can deny them (found in the binary, 2026-11-01); the adapter
interrupts any turn whose code names them. That is best effort, and worth
raising with opencode.

- Agent panel: one session per workspace, model picker, local model by
  default.
- Tidy: the six `ssl-tidy-*` steps, a diff and the checks after each, accept
  or reject per step.
- "Ask about this block" from blocks and text mode.

## M5: graph mode

**First version done (2026-11-01), without L2.** The server's references
already resolve `DoProc` and `ExecFunction` targets, so the graph comes from
workspace symbols, document symbols and references: scripts as boxes (marked
near or over the size ceiling), regions inside them, procedures as nodes,
calls as edges, laid out by ELK. Filters: every call, calls between scripts,
and a procedure's or script's neighbourhood to a chosen depth. With L2 (`ssl/callGraph`, also in 0.29.0): data sources, `Include` edges
and unresolved targets as nodes, from one request. The self-test checks that
it resolves the sample's `ExecFunction` call on Linux and Windows.

## M6: packaging

**Done for Linux (2026-11-01).** `hutch run build` makes an installer and an
update bundle, with the pinned language server and the third-party notices
inside; [INSTALL.md](INSTALL.md) covers installing, building per OS and the
self-test. The remote machine is Windows (2026-11-01): paths, data folders,
`PATH` and opencode's npm shim are handled for it, and
`.github/workflows/build.yml` builds Windows, Linux and macOS installers once
the repository is on GitHub. **Run on Windows 11 (2026-11-03)** in an
evaluation VM ([tools/windows-vm](../tools/windows-vm/README.md)): tests,
release build, installer, self-test and opencode 2.2.5 pass.

- Builds for the remote machine's OS; a pinned language server bundled or
  checked; an install note.

## Later

- **Projects and docs: done in a first version (2026-11-09).** Project settings in
  `.ssl-studio/project.toml`, "Set up project" for the settings, README and AGENTS
  files, a Docs panel, Markdown rendered for reading, and missing documents flagged
  in Health ([ADR 0006](adr/0006-a-project-has-settings-a-readme-and-an-agents-file.md)).
- **Planning mode: all four stages are done (2026-11-04).** Design a process or script as
  a flow chart, let an agent ask what it leaves undecided, write the spec and build from
  it, review the result, then follow nodes to their code, see where chart and code differ,
  rebuild only what changed, and generate a test script from the chart's paths. Left: trying
  a stronger model, which needs the user's say, and drawing a chart from existing code.
  Design and build order: [PLANNING-MODE.md](PLANNING-MODE.md),
  [ADR 0005](adr/0005-a-plan-is-a-document-of-its-own.md).
- Run a procedure in the sandbox through a configured command (the sandbox is
  private; the IDE would only call it).

## Review of 2026-11-18

An adversarial review of the demo project and a UI and accessibility audit of
the app, then everything they recommended. The rules it left are
[ADR 0009](adr/0009-nothing-is-lost-or-destroyed-without-a-say.md) (nothing
is lost or destroyed without a say) and
[ADR 0010](adr/0010-everything-works-from-the-keyboard.md) (everything works
from the keyboard, and says what it is).

- **Lost work and breakage:** Blocks no longer breaks on a file that is not
  SSL; a failed save keeps the tab; opening a folder, and closing the window
  (in a browser and in the desktop app, where `hutch run selftest-close`
  presses the real close button, on Linux and on Windows 11), ask about
  unsaved files; a file changed on disk is compared
  before it is overwritten; "Set up project" lists what it will create.
- **Keyboard and focus:** one dialog that holds and returns focus; lists,
  trees, tabs, Blocks, the plan chart, the call graph and the splitters all
  work without a mouse.
- **Legibility:** both themes pass a contrast test; one scale for type,
  spacing and corners; an interface size setting; the code's font size
  reaches Blocks, diffs and rendered documents.
- **The demo project:** review fixes, a report script, an include, a rough
  script to tidy, a spec and a build record for its plan.
- **Classes:** Blocks draws a class's head as one card and a procedure with
  its doc block as one; the call graph marks class files and draws
  inheritance. Both use what the server's syntax tree already marks.
- **Classes in the call graph (L4).** In the language server since 0.31.0
  (mahoskye/starlims-lsp#373): an edge for an object
  created, a method called and a class inherited. The graph draws each with
  its own line, names them in its key and its list, and counts them apart
  from calls. The IDE no longer works inheritance out by itself.
- **Answered by the language server** ([LSP-REQUESTS](LSP-REQUESTS.md)):
  0.33.1 fixed the three defects the second review of the editor found (L11
  to L13, mahoskye/starlims-lsp#378, #379 and #380). starlims-lsp 0.32.0 answered
  the required exception to "prefer unannotated procedures" (L7), the
  first of L8's three, where comments, strings and keywords are (L9), and a
  range format that keeps to its range (L10). 0.33.0 answered the rest of
  L8, by a rule for one and a decision for the other. The tables a script
  uses (L6, #370) was withdrawn on 2026-11-25: that is the IDE's own to
  find, not the server's.
- **The demo project runs.** `bun scripts/demo-sandbox.ts` runs its tests in
  the SSL sandbox runner (a separate, private compatibility runtime). The
  first run found defects that validation had not.
- **A narrow window keeps the panel you asked for.** With room for one side
  panel of two, the one opened last is shown; before, the left one always
  won and the other's button looked pressed with nothing on screen. A panel
  with no room is not marked as open, and its button brings it back.
- **The Agent panel shows what is so.** After a reload it reads whether
  opencode is already running, and no longer says it is not.
- **The agent says why a turn failed.** A turn that fails before the model
  answers used to show "failed" and nothing else. It now shows opencode's
  reason and what to check, in the panel and in Output.

## Pictures that can be followed (2026-11-18)

The call graph and a plan's chart were hard to follow: every procedure and
call at once, in lines with sharp corners.

- **The graph opens on the scripts.** A workspace of more than 40 procedures
  opens with every script folded to one node, in its folder, with its
  procedures and inner calls counted on it. A click, Enter or X unfolds one;
  "Fold all" and "Unfold all" do the rest.
- **Lines are curves, and say how many.** A line that stands for several
  places carries the number, and is a little thicker.
- **Pointing lights a node's calls.** The pointer, or the arrow keys, light
  the lines in and out of a node and the nodes at their other ends; the rest
  step back. A line can be pointed at too, and says what it joins.
- **The key shows what is on screen,** no more.
- **A plan's chart:** lines turn in rounded corners, a loop's way back is in
  the accent, the ways in and out of the selected node stand out, and nodes
  lift off the canvas a little.
- **A map of the picture** sits in the corner of both while some of it is out
  of sight: the part in view is outlined, and a click or a drag moves it.
- **No file open:** the editor area shows the project by name and the ways
  into it, each with its keys.
- **The graph's first picture fits a screen.** A workspace of more than 24
  scripts in several folders opens with its folders folded too: the demo is
  four nodes and five lines, and unfolds a folder, then a script, at a time.
- **A folder opens as it was left:** the files that were open, in their
  groups, with the same one in front, and the Explorer's folders open as
  they were. Unsaved text is not kept; closing already asks about it.
- **Files have marks.** In the Explorer, the Docs panel and the tabs, a
  script, a data source, a plan, a document and a settings file each have
  their own glyph.
- **Reference shows the whole entry:** the signature, each parameter, what
  it returns, the errors it raises and its caveats, as the language server
  has them; and operators and predefined names are listed too.
- **Scroll bars are the theme's,** thin and without arrow buttons.
- **Health's procedures** are rows that go to the procedure, each with a bar
  of its length against the longest.
- **The graph is laid out the way that fits.** A picture of up to 150 nodes
  is laid out across and down, and the one the view shows more of is kept.
- **Objects** marks the region or procedure the cursor is in.
- **Search** results carry file marks, are set in the code's face, and mark
  a match with a tint and an underline.
- **Palette** shows what the template under the pointer or the keys inserts.
- **Problems** heads each file with its mark and a count per severity.
- **Local history** no longer draws an empty, focused list.
- **Agent** offers questions to start from before anything is asked.
- **The graph's text is 13px,** so a fitted picture can shrink further and
  stay readable, and its instructions moved into a Keys list: the demo's
  source folder, open, fits one screen whole.
- **Blocks** says the line each region and procedure starts on.
- **Settings** names its sections above the list; a name goes to its
  section, and a section's heading stays in view while its rows scroll.
- **Search** keeps a match in sight in a narrow panel.
- **A plan's chart has a key:** its Keys list also shows what each shape and
  line means, drawn by the chart's own rules.
- **A procedure is found by name in the graph:** typed into the bar, it is
  shown with what calls it and what it calls.
- **The graph opens as it was left:** what was folded is kept with the
  workspace.
- **Welcome** lists the recent folders as rows, each with its mark, its name
  and the end of its path.
- **The graph's finder lists its matches** under the box, with the script
  each is in; the arrow keys and Enter choose.
- **A rendered document lists its headings** beside it where the view is
  wide enough, and marks the one being read.
- **Go to file** shows each file's mark; **a plan's chart** has the graph's
  zoom controls; **Output** follows new lines and says what it is for while
  it is empty.
- **The style profile shows what it does:** a sample under the settings is
  formatted by the language server with the profile in force, and again
  whenever a setting changes.
- **A review names its two sides** ("Now" and "Proposed") over the diff, and
  says how many lines the proposal adds and takes away.
- **The plan assistant opens with where the plan stands:** spec, build, and
  the code against the chart, each with a mark and a word.
- **The status bar's line and column** open the editor's "go to line".
- **A plan's paths can be walked:** the assistant steps through them one at
  a time, and the chart lights the one shown and lists its steps.
- **Unresolved targets can be put aside** in the graph, with the lines to
  them; the choice is remembered.
- **The self-test opens the graph and a chart in the desktop app's own
  window,** and checks that each is drawn and that its picture is written
  out as a file that parses.
- **A picture can be kept:** the graph and a plan's chart each save what
  they show as an SVG file in the workspace, whole and at full size, with
  its styles written into it. A file already there is replaced only on a yes.

## From using it (2026-11-18)

What the user found in a first look at the round above, and what was done.

- **"Follow the system" follows the system.** The desktop app asks the
  system for its light or dark preference (the settings portal, on Linux): a
  GTK web view answers from GTK's own settings, which a desktop may leave on
  light while it prefers dark. In a browser the browser's answer stands.
- **The editor's right-click menu has its background.** It is drawn in a
  tree of its own outside the editor, where the theme's colours did not
  reach; they are now given to the element that holds it.
- **The editor's minimap is the editor's again.** The graph's corner map had
  the same style name, so the editor's minimap took its floating frame and
  sat over the code. The map has a name of its own, and both are quiet until
  pointed at.
- **The region tabs are to the left of the line numbers.**
- **Rulers:** one at the style profile's line length and a fainter one a set
  number of columns to each side (10 to start, 0 for none), with a setting
  for each.

- **Around a focus, one way or both:** the graph's focus view shows what the
  focus calls, what calls it, or both.
- **A step is found by its words** in a plan's chart: the one chosen is
  selected and brought into view. The graph and the chart share the find
  box.

- **The graph's bar is one row** for the whole picture: what is used now and
  then (fold, unresolved targets, keys, save picture, refresh) is in a menu,
  the counts are beside the key, and the focus is named in the choice of
  what is shown.
- **What is found or selected stays clear of the corner map,** in the graph
  and in a chart.

From a second look:

- **The rulers are much fainter:** there for the eye that looks for them,
  not seen all the time.
- **A bracket in a comment or a string is part of it.** The editor paired
  and coloured braces inside comments; each token now says when it is a
  comment or a string, so only brackets in code are paired and coloured.
- **The editor's right-click menu looks like the app's other menus:** the
  same background, border, highlight, corners and type.
- **A narrow editor has no minimap:** under 640 pixels the map would lie
  over the code it is a map of.
- **Calls gather at a folder's edge.** A node that calls three or more
  nodes of another folder, a folder of tests above all, sent a line to each
  across everything on the way, and the picture could not be followed. They
  are one line to the folder's edge now, with the number of places, and so
  are the lines of several nodes of a folder to one node outside it. Point
  at the line or at either end and the nodes it stands for stay lit while
  the rest step back. The menu draws each call again; around a focus every
  call is always drawn.
- **Whatever is pointed at, the rest steps back:** nodes with no line to the
  one pointed at fade, as the other lines already did.
- **In a narrow graph the key is one row** that scrolls sideways, with the
  counts under it; stacked, it took the room of the picture.
- **A decision is met at its points,** as on paper: every way in arrives at
  the top, the way on leaves by the bottom, and the other way leaves by a
  side. Before, they met the diamond part of the way along its slanted
  edges. A way that closes a loop from a decision is tried out of each side,
  and the chart with fewer crossings is kept.
- **The steps of a stage stand as far apart as the rest:** inside a stage
  they stood closer, and a way's label lay on the step under it.
- **The chart's bar is one row** at every width looked at: its keys and Save
  picture are in a menu, as the graph's are, and in a chart too narrow for
  the six editing buttons they are one Edit menu. A narrow bar leaves out
  the title, which the tab and the Title field say too.
- **A chart is laid out with more tries,** and of two charts with as many
  crossings the one with less line is kept: in the demo's plan the way back
  from "Was the sample's row changed?" no longer crosses the way on.
- **A size that changes twice in one frame is not an error.** The browser's
  notice of it was shown as "Something went wrong".
- **A step found by its words is put in the middle of the view,** with what
  leads to it and from it, where it used to be brought just inside the edge.
- **Around a focus, the list answers first:** what calls it and what it
  calls, side by side with their counts, each with where it is and from how
  many places. With a depth of more than one, every call within that many
  steps follows.
- **The graph's bar is shorter.** Its title is gone (the switch beside it
  says "Graph"), closing it is a cross, and in a narrow graph the zoom
  buttons are in the menu: one row for the whole picture and two around a
  focus, where there were three.
- **A picture nobody has moved stays fitted** when the window or a panel
  changes its room, in the graph and in a chart. Once it is panned or
  zoomed it is left where it was put.
- **In Blocks, what closes a line stands against it:** `:CLASS DueRule;`,
  where a gap made it `DueRule ;`.
- **A loop comes back into its decision's side.** The ways back used to
  come up both sides of a loop's decision and in at its top, so the way out
  of its side crossed one of them. They can now arrive at the decision's
  left point, all up the one side; both are laid out with the rest, and the
  chart with the fewest crossings is kept. The demo's plan has none left.
- **Fit, and Fit again for the whole picture.** Fit shows as much as stays
  legible; pressed again where that left some out of sight, it shows the
  whole graph or chart however small, and once more goes back. The 0 key
  does the same.
- **Far out, the graph names its scripts and folders.** Zoomed out past
  the point a procedure's name can be read, those words are left out and
  each script is named across its middle, each folder above it, at a size
  that reads at that zoom as far as the box allows.
- **A picture of up to 250 nodes is laid out both across and down** (it was
  150), and the one the view shows more of is kept.
- **A folder's scripts stand as a block, not in one line.** Scripts at the
  same step of a folder's calls (the callers of one helper, or scripts no
  line joins) were laid in a single row or column, as long as there were
  scripts: the demo with everything unfolded was 5080 by 7579. Six or more
  of them are now set out so many across and so many down. Unfolded, the
  demo is 7189 by 5131, close to the shape of the window, and the whole of
  it shows at 10% where it was 7%.
- **A target that did not resolve is one node.** The server names it once
  for each kind of call to it, and it was drawn once for each: the demo
  showed 19 such targets and has 13.
- **Far out, a click comes in.** Clicking a script or folder in the far
  picture brings the view in on it, as large as fits with its words
  readable; it used to focus whichever procedure was under the pointer,
  which nobody could read.
- **Moving the picture is not a click.** Dragging the graph by a node and
  letting go over it focused that node.
- **Brackets in the two built-in themes have the themes' own colours,**
  three that are told apart at a glance, where the editor's stock gold
  stood out of the dark theme.
- **The page before a folder is open says what a folder opens to:** the
  four views by name, each with a line of what it is for, the keys that
  open a folder, and the ways to all commands and to Settings. It was a
  title, a sentence and a button.
- **With no folder, the language server is not a warning.** The status bar
  said "Language server stopped" in the warning colour; it says that the
  server starts with a folder.
- **Far out, every name shown can be read.** A script's name was shrunk to
  fit its box, and in a narrow box nobody could read it. Names are now all
  one size on screen, and one that would lie over another waits for a
  closer look, the larger script's kept before the smaller's, as a map
  shows its names. The whole of the unfolded demo, at 10%, names 24 of its
  33 scripts and folders.
- **Far out, a chart names its stages.** Below 60% a step's words cannot
  be read: they are left out, and each stage is named across its middle,
  with where the chart starts and ends, at a size that reads; a name that
  would lie over another waits for a closer look. A click on a stage there
  brings the view in on it.
- **The workspace's procedures are listed by script.** Beside a plan, the
  Objects panel lists every procedure to drag into the chart; each row had
  its script's whole path after the name, and a long path left no room for
  the name at all. The path is said once, over the script's procedures,
  and a row is a name.
- **A folder opens with the panels it was left with:** the side panel and
  the bottom panel that were showing, as its tabs already did.
- **The agent's models are under headings.** A provider may offer hundreds,
  and they were one flat list: the models on this machine now come first
  under their own heading, then each other provider under its name, which
  says that its models may cost money.
- **The graph says what the pointer is on,** at once, at the foot of the
  picture: a line by its two ends and how many places, a node by what it
  is and how many lines come in and go out. The tooltip said the same after
  a wait, and a line is followed by moving along it.
- **A question to start the agent from wraps** in a narrow panel, where
  it ran past the edge and brought a sideways scroll bar.
- **The rules this work came to follow are written down** as
  [ADR 0011](adr/0011-a-picture-is-of-what-can-be-followed.md) (a picture is
  of what can be followed), and the README and the architecture notes say
  what the graph and the chart now do.
- **The status bar says where the cursor is:** the region and the procedure
  it is in, which in a long script only the Objects panel showed. A click
  shows it there. A window under 900 pixels wide has no room for it.
- **A procedure found from the list is fitted in the graph.** Finding one
  while the list was showing laid out two pictures, and the view was fitted
  to the wrong one: the focus came up small, cut off at the top, with a
  corner map it did not need. Only the last layout asked for is drawn now.

## The work, written down (2026-11-18)

Asked for by the user: the docs side of a project, driven by the tickets
the work comes from ([ADR 0012](adr/0012-a-projects-work-is-written-down.md)).

- **Documents are coloured.** Markdown, SQL, JSON, TOML, CSV, YAML, XML and
  INI, where every file that was not SSL was plain text. Their colours come
  from the active theme, as SSL's do.
- **Tickets, specs, a knowledge base and registries** each have a folder
  under `docs/`, a catalog (`INDEX.md`) the IDE writes, and a section of the
  Docs panel. A ticket is shown with its specs under it, a registry with
  how far it is.
- **A registry opens as a table.** Filtered, ordered, tallied by status, and
  edited a cell at a time, each change one piece of text.
- **The file manifest is written from the folder,** and written again says
  what is new, changed and gone, keeping a person's own status and notes.
- **A document shows what it says of itself:** its front matter above it,
  a ticket or a file as a link, and its code coloured.
- **The demo project has one of each,** invented for it.
- **Health says what the working documents need.** A catalog out of date, a
  registry that does not read as a table, a spec that is not where its
  ticket says: to fix. A document still its template, a ticket that is named
  and not there, a finished ticket whose spec is not, the open questions: to
  know. A catalog is written afresh, and a named ticket started, from the
  row that says so.
- **A link to a file that is not there is said.** Health names the file and
  opens the document at the link; the page marks the link before it is
  clicked. A file that is not there is said in plain words wherever one is
  opened, with its path as the project names it: the note used to be the
  file system's own ("ENOENT: no such file or directory, open …").
- **A link to a moved file is mended from Health.** Where one file of the
  link's name is elsewhere in the project, the row offers to point the link
  there: the link's file part is rewritten on its line, and what follows
  "#" is kept.
- **A rename takes its links along.** Renaming a file or a folder in the
  Explorer finds the links, in the workspace's Markdown documents, that led
  to the old name, and offers to point them at the new one. A link is
  placed only where it is written as a link: the same words in a block or
  a span of code are an example, and are never edited.
- **A rename rewrites front matter too.** A ticket's `specs:` line and a
  spec's `plan:` line name files from the project's top; a rename finds
  them with the links and writes the new name in each.
- **A link is written from a list.** After `](` in a Markdown document the
  project's documents are offered, the work first, and the path written is
  the way there from the document.
- **The selected row of the editor's suggest list is readable in the light
  theme.** It was white on pale blue, for SSL completion as well: the
  theme set the row's background and not its text.
- **XML says where it breaks.** XML is read by the browser's own reader,
  which gives the line and column. A check for YAML went in with it and
  came out again the same day: the runtime's YAML reader takes a list or
  a mapping in brackets that spans lines for a fault, so the check marked
  documents that are right. No check is better than one that is wrong;
  YAML waits for a reader that can be trusted.
- **The import was checked against what a real Jira gives out.** A public
  Jira server's "all fields" CSV export and its search API were read for
  their column names and structure, and invented tickets in those shapes
  were run through the reader. Three things did not come across, and now
  do: a sub-task's parent, which the CSV gives as the system's own number
  ("Parent id") beside each ticket's number ("Issue id"); a story's epic,
  when the row has a parent column that is empty; and the description,
  which is in Jira's wiki markup and read as headings and stray braces. A
  ticket read from the API also keeps the address a person opens for it.
- **A sixth review, of the fifth's fixes.** What it found and what was
  done:
  - A tab that begins a line stopped a description's headings being
    moved under the ticket's sections. What the renderer read is now found
    in the text, a tab for its four spaces.
  - A file with a mark for UTF-8 over bytes that are not UTF-8 was changed
    by a save. It is read by the byte.
  - The listing, the catalogs and the search still read files as UTF-8: a
    title in the one-byte encoding was listed, and written into a catalog,
    with a mark for a letter. They read as the editor does.
  - An address in a sentence got a backslash before its "~". An address
    is now written as an address. A link whose words hold brackets was no
    longer a link.
  - The wiki's own backslash before a mark was doubled, and text in
    backticks had its stars escaped.
  - A link's target written on the line after its opening lost its place.
  - Words under two marks showed their stars; two runs under one mark
    side by side did too. Code with a pipe in a table's cell lost the rest
    of the cell.
  - A registry's ticket column took "utf-8" and "v2.1" for tickets, and
    missed a key with a bracket or a full stop against it.
  - A save that failed during an import was counted as made.
- **A fifth review, of the fourth's fixes.** The same again: a second
  agent, the two commits, no conclusions. What it found and what was done:
  - A line of two dashes in a Jira Cloud description was taken for the
    mark of a heading and deleted. Which lines are headings is now the
    renderer's to say, as it is for links: only what its lexer reads as a
    heading is moved, and a line of dashes or of "=" that is words is
    written as words.
  - A registry's ticket column lost keys that are not written like
    "DEMO-12" ("REL-2024-07", "LOGIN-REWORK"). A key the project's tickets
    have is a key however it is written.
  - Words still came across changed: a struck "~2 hours" opened a block
    of code, a path with a backslash before a bold word lost its marks, a
    line "[1]: …" vanished as a link's definition. Both readers of a
    description are now tested by what the page shows: the Markdown is
    rendered and its words compared with the ticket's.
  - A label that held another link's target as a word cost every link in
    the document its place. A place is now only where a target is
    written, after "](" or "]:", and the answer is asked a second time.
  - A file in UTF-16 with a byte left over could not be opened, and one
    in the one-byte Windows encoding was damaged by being saved. A file is
    read as what it is and written back as it was
    ([ADR 0019](adr/0019-a-file-is-written-back-in-what-it-was-written-in.md)).
  - An export in the one-byte Windows encoding, as a spreadsheet saves it,
    came across with marks for letters. A path typed in quotes, from "~",
    or up and out of the folder is read.
- **A fourth review, of the fixes and of the import.** A second agent was
  given the six commits and no conclusions, and confirmed what it found by
  running it. What it found and what was done:
  - The import threw on a wiki heading written inside a quotation, and
    nothing came across. A heading's level is now kept within bounds, and
    a table that cannot be read says so.
  - A link's place was confirmed one link at a time, with a limit on the
    tries: one missed guess used the limit up, and a long document's
    later links had no place. Every place that writes a link's target is
    now asked about in one reading, and each document's links are kept
    until its text changes.
  - The YAML check marked documents that are right, and came out.
  - Words were dropped from a Jira Cloud description (a card on a line of
    its own, a caption) and from a wiki one (a block's title). They are
    kept.
  - Words that look like marks were read as marks: a line beginning
    "1.", a "*" or a "_" in a sentence, a word in angle brackets. Each is
    written as itself. Wiki bold is bold, a wiki rule is a rule, and words
    after a quotation are not part of it.
  - Blank lines inside a block of code were closed up. They are kept.
  - In a registry's ticket column, "n/a" and "TBD" were taken for
    tickets. Only what is written as a key is one, and "#12" is ticket 12.
  - A registry opened from a ticket's page showed every row that held the
    key's letters. It shows the rows whose ticket column names it.
  - A heading written with a line under it was not moved under the
    ticket's sections; a line in a block of HTML was. A state such as "QA"
    was written small. A moved document was offered an edit that changed
    nothing.
  - A file in UTF-16 was written back as UTF-8. It keeps its encoding, and
    one with its high byte first is now read as text at all.
- **An export is read from where it was downloaded.** The import asked
  for a path inside the project, so a download had to be copied in first.
  In the app it now asks with the system's own file dialog; a whole path
  typed in the box is read from anywhere. The dialog itself has not been
  seen: neither the preview nor the self-test can open one. It is the
  dialog "Import theme" already uses, given other kinds of file.
- **And against what Jira Cloud gives out.** A public Jira Cloud site's
  search API was read for the kinds of node a description holds there: it
  is a tree, not text. The reader took its words and dropped its shape:
  a heading was a line, code had no fence, a mark of code or bold was
  gone. The tree is now written as Markdown: headings, lists and task
  lists, code with its language, quotations, tables, links and marks. An
  attachment is said to have been there; a node of a kind not known is
  written as the words it holds.
- **And against what GitHub gives out.** Its own command's JSON (`gh
  issue list --json`) and its issues API were read for their field names,
  and invented issues in those shapes run through the reader. What was
  asked was not read at all: an issue keeps it under "body", and the
  reader looked under "description" only. Also: the state came across in
  capitals ("OPEN"); the link kept was the API's address, not the page; a
  pull request listed among the issues became a ticket; and an issue
  closed as not planned read as done. A description's headings now go
  under the ticket's own sections, so a ticket keeps the one title it has.
  Wiki markup is no longer guessed from the text: Markdown that holds
  "{{ }}" for a template of its own was at risk of being rewritten.
- **A registry's rows say which ticket carries them.** A `ticket` column
  in a registry ties each row to a ticket: the ticket's page lists what it
  has to carry across and how much of it has come, the table's key leads
  to the ticket, and a key that is no ticket is said in Health. The demo's
  settings registry has the column.
- **A third review, of the commits that read and rewrite links.** A second
  agent was given the diff and no conclusions, and confirmed its findings
  by running them. What it found and what was done:
  - A link's place was found by looking for its words, so an edit could
    land in an example of the link: a fence inside a list or a quotation,
    a comment, a bracket after a backslash, code indented with a tab. The
    place is now asked of the renderer: it is written over with a name of
    our own, and is the link's only if the renderer then reads that name
    as the link's target.
  - Two links to one file after a reference were taken for one place, and
    a reference used twice was edited twice. Each place is now listed once.
  - A path was written back with only its spaces escaped, so `C%23.md`
    became `C#.md` and stopped being a link to the file. A path is written
    with every mark a link cannot hold as its escape, and a rename writes
    anew only the part that was renamed.
  - A path in front matter kept a "#" tail it does not have.
  - A link to the document's own folder was written as nothing.
  - The plain wording of a missing file was applied to any message that
    held the words. It is now only the file system's own sentence, whole.
  - A file's byte-order mark was lost when the IDE wrote it. It is kept.
  - A rename that moves a document left its own links written from where
    it was. They are offered with the rest, and the folder is made.
  - Choosing a document inside a link's target left the target's tail; the
    list was offered inside a block of code; the reader of ticket keys was
    made again for every piece of text.
- **A ticket's key in the prose is a link.** Only the keys of tickets the
  project has; not in code, not in a link someone wrote, not the page's
  own ticket. A key of digits alone is one only as "#12".
- **The agent is told the work.** A plan names its ticket; the planner is
  sent what the ticket asks, the tickets around it, the open questions and
  the decisions that stand when it refines the plan or writes the spec; a
  chat is sent the same once in a conversation, on a tick box that says
  which ticket ([ADR 0013](adr/0013-the-agent-is-told-the-work-a-question-is-for.md)).
  Tried with the local model on opencode 2.3.2: asked what DEMO-103 asks
  for and which question is open, it said both from what it was sent.
- **opencode 2.3 is supported.** The machine's opencode had moved to 2.3.2
  and the Agent panel was off. The adapter works against it; its new image
  tool, its MCP resource tools and the file tools it gives a model are
  denied to every session, which leaves a model in the code mode of 2.2.5
  ([the record](spikes/opencode-api.md), section 13). The panel says why
  when opencode is there and cannot be used; it said "not found".
- **A prompt the model's context cut is said in the conversation.** With
  Ollama's default of 4096 tokens, the second question of a conversation
  that carries a ticket no longer fits, and the model answers as if it had
  not been told. The note says so and what to do.
- **Tickets are read from an export:** a table (CSV) or an API's JSON, in
  the project's folder. New tickets get their files; those already there
  have their state, title and kind brought up to date and keep everything
  else. People are left out
  ([ADR 0014](adr/0014-tickets-come-in-from-an-export.md)). Tried with
  invented exports, and checked against what Jira's own tracker says of
  its CSV: a column for each kind of link, several keys in one cell, a
  field of its own as "Custom field (…)", a parent as a number. Not tried
  with an export from a real ticket system.
- **Kept snippets are in the Palette,** under "Kept in this project": one
  is inserted at the cursor as it is written, copied, or opened to change.
- **A ticket shows its plans** as well as its specs, since a plan names its
  ticket.
- **Health shows how far each registry is,** a bar for each. Four more
  registries are offered beside settings, files and database objects:
  interfaces, scheduled jobs, reports and labels, roles and access. The
  list to choose from says what each is.
- **JSON that cannot be read says where,** in Problems and under the place:
  a trailing comma, a missing colon, a comment. A plan that cannot be read
  is marked at the place, not at its first line.
- **CSV columns keep their colour down the file.** They drifted from line to
  line: a line's end did not give the turn back to the first column.
- **A ticket's page shows its work:** under what the ticket says of
  itself, the plans drawn for it, its specs, the tickets around it, the
  questions asked and answered for it and the decisions made for it, each a
  link with its state.
- **A question or a decision can be about code.** Started with lines
  selected in a script, it takes a link to those lines, which opens them,
  and the lines as they were that day. A link to lines (`#L12`, `#L12-L18`)
  in any document opens the file there.
- **A registry is checked against the code.** "Check against code" looks
  for each row's name, as a whole word, in the project's files outside its
  documents. A row found nowhere is marked, and can be filtered to: a
  setting nothing reads. A row that is found shows how often, and that
  number opens Search on it. It is a search for a name, not a reading of
  SSL (ADR 0003).
- **A status is typed from the ones the table uses,** and the usual ones.
- **A document has an outline.** The Objects panel, the breadcrumbs and
  the status bar say where one is in a file that is not SSL: a Markdown
  document's headings, a TOML or INI file's tables and keys, a JSON
  document's keys, a SQL file's statements, a YAML file's top keys. A
  heading chosen while a document is being read scrolls the page to it.
  Where reading in the IDE stops, against the language server's ownership
  of SSL, is [ADR 0015](adr/0015-what-is-not-ssl-is-read-here.md).
- **TOML that cannot be read says where,** by the reader project.toml is
  loaded with, in plain words: a key set twice, a string not closed.
- **A document's state is changed where it is read.** On a ticket's, a
  spec's, a decision's or a question's page the status is a menu of the
  states that kind of document moves through. Choosing one changes that one
  line of the text and writes the folder's catalog afresh.
- **"Format document" lays out JSON,** a value to a line. Every string and
  number is written as it was: a number of twenty digits comes out as it
  went in. A plan keeps its own layout.
- **A registry of database objects starts from the schema.** Each table,
  view, procedure and sequence the schema folder's SQL creates is a row,
  marked found, with the file it came from.
- **The Docs panel has a filter.** Words typed narrow every list to the
  documents they are in: a title, a key, a state, what a document is
  about. A list with nothing to show is left out while filtering.
- **A row is taken out of a table** with Delete row, and Ctrl+Z in the
  table brings it back: the table's changes are the text's.
- **A question that is answered says when:** setting its status to
  answered writes the day beside it.
- **A spec the planner wrote is called what its plan is called.** It has no
  heading of its own, and was listed by its first section, "Units".
- **What done looks like is ticked off.** A task list in a rendered
  document has boxes that can be ticked: each changes the one character
  between its brackets in the text. A ticket's and a spec's row shows how
  many are ticked, and Health notes a finished one with items not ticked.
  New tickets and specs start with such a list.
- **The Work list is in the order of the work.** What is under way comes
  first, then what waits, then what is finished. A ticket that is part of
  another (an epic's story, a task's sub-task) is listed under it, and a
  parent with something under way counts as under way. Finished tickets
  beyond three fold away behind a count.
- **Tried in the app with the local model, on opencode 2.3.2:** the chat's
  ticket box, Refine on a plan started from a ticket, a tidy step with its
  skill, Write spec (a spec approved for a plan of four nodes), and a
  build of it. The build ran its three tries; the judge sent each back for
  parameter names against the house style, and nothing was written. Every
  build prompt was cut at Ollama's default 4096 tokens, and both the
  conversation and the planner said so. The test script was then run on the
  demo's plan, which is built: three tries, each prompt cut, ending in a
  review that marked "a test for every path" and "no errors" as failed and
  listed what the model got wrong. It was rejected and nothing was written.
  So every stage has now run on opencode 2.3.2 with the deny rules as they
  are; none has been tried with a larger context or a stronger model.
- **From looking at it:** in a narrow Docs panel a state is a dot in its
  tone, so the title has the room; a new document's opening prompt is not
  listed as its summary; a date is the day it is here, not in UTC; and a
  catalog open in the editor is saved with the list the IDE writes to it,
  unless it holds unsaved work.

**From a review of this code (2026-11-19).** An independent read of the
working-documents code, for defects only, found these; each has a test now
(`test/docsReview.test.ts`):

- A name with underscores lost them in titles, summaries, catalogs and the
  agent's prompt: `DUE_SOON_AT` read as `DUESOONAT`. A heading ending in a
  sharp lost it.
- A catalog could lose a person's words: with its end marker gone a second
  list was added and the next update deleted what lay between; a marker
  named in a sentence was taken for one. A marker now counts only on a line
  of its own, and a list with no end marker is replaced where it stands.
- A title with a quote or a backslash read back with its escapes showing.
- A schema written for SQL Server or Oracle gave one object: batches ended
  by `GO` or a slash were not statements, and `CREATE OR ALTER`, `FORCE`,
  `MATERIALIZED` and `EDITIONABLE` were not passed over.
- On Windows the link from a question to its code was wrong, because one
  path had its drive's letter lowered.
- `docs = "./docs"` in project.toml made every catalog read as out of
  date.
- A file renamed only in the case of its letters lost its status and note
  in the manifest; a manifest with Windows line ends was rewritten whole.
- In a table: the row Delete row takes out could be another after an undo;
  a status chip matched its word in any cell, and "no status" showed
  everything; a row added to a table of over 500 rows was not drawn.
- An export with the same ticket twice stopped the import midway. A ticket
  system that numbers its tickets had them passed over.
- Tickets under a ring of tickets that name each other as parent were
  flattened. A document set to a new state beside its plan did not get its
  catalog rewritten. A folder of over 500 tickets could crowd the other
  documents out of the list.

**From a second review (2026-11-19),** of those fixes and of what was
added after them; each has a test in the same file:

- A catalog with its end marker gone still took a heading and bullets of
  the person's own for its list. Only what a catalog writes is taken now.
  Markers shown as an example in a code fence were taken for the real ones.
- A box on a page could be a different item than the one in the text: an
  item in an HTML comment was counted, one written as a bullet in a bullet
  was not. The items are now read with the renderer's own reading, so the
  page and the text cannot differ; one that cannot be placed in the text is
  counted and not ticked.
- A line opening with a span of code in three backticks was taken for a
  fence, and hid every heading and item after it.
- `GO 5`, `GO -- note` and an indented `GO` did not end a batch; a slash
  alone on a line cut a statement that divides across lines.
- Setting a value in front matter rewrote every line end in a file with
  mixed ones, and changed the first of a key written twice where the last
  is the one read. A value with a line end in it was written on two lines.
- A query or a table kept among the decisions was offered a status, which
  would have written front matter into it.
- Two manifest rows differing only in case both became the one file. The
  ticket system's own numbers were still taken for tickets in an API's
  JSON.
- A table narrowed to a status stayed narrowed, with no chip to clear it,
  after the last such row was changed; the Docs filter could stay set with
  its box hidden.

**From walking it with the keyboard (2026-11-19, ADR 0010).**

- A working document's row has a menu (right-click, the menu key,
  Shift+F10): open it, set its state, update the catalogs or the manifest.
  A Health check's row has one too, with what puts it right; its button is
  for the pointer.
- The menu of a row was drawn only while the Explorer was showing, so one
  asked for from another panel never appeared. It is part of the window
  now.
- In a narrow Docs panel a state under way has a ring round its dot: done
  and under way were told apart by colour alone. A registry's progress is
  "7/11" there and a warning is its mark, so the title keeps the room.

**The self-test covers the working documents (2026-11-19).** The cycle
run writes a ticket with a part under it, a spec, a question and a
registry into its copy of the workspace, and checks thirteen things as a
person would meet them: the Work list's order and nesting, the registry's
progress, the catalogs written and then current, Health, the table, the
ticket's page, a state set from it, a row's menu opening and closing, and
a document's outline. The row menu that never appeared would have failed
it.

Left as they are: a ticket file whose name differs only in case from an
imported key on a file system that ignores case, and a catalog written
while its document has unsaved changes, which Health then reports.

Not done, and worth doing next:

- Reading tickets from a ticket system itself, without an export.
- The other way round from a registry's check: a table a script uses that
  no registry lists. It needs the language server to say which tables a
  script uses.

## Folio Bento shell and OKLCH themes (2026-11-21)

Overhauled the shell, colour system, and mode ergonomics from a verified live
walkthrough of the baseline UI ([UI-DESIGN.md](UI-DESIGN.md),
[ADR 0027](adr/0027-folio-bento-shell-and-oklch-themes.md)):

- **OKLCH Warm Material themes (`5 Tones × 5 Materials`):** `Paper`, `Stone`,
  `Split Warm` (dark chrome with warm light editor), `Slate Dusk`, and
  `Obsidian` across `Walnut`, `Moss`, `Clay`, `Steel`, and `Veridian`, with
  decoupled chrome and `--editor-*` tokens, WCAG AA–verified `peekView.*` and
  `editorStickyScroll.*` styling across all 25 combinations, configurable
  `--ui-font` / `--code-font` / `--read-font` slots, Classic presets, and
  VS Code `.json` theme import.
- **Folio Bento shell:** Framed `7px` islands on a recessed tray (`5px`
  gutters collapsing to `0px` at `<= 780px`), hover-illuminated hidden
  splitters, Tucked Folio tabs kept visible in Call Graph and Diff Review,
  scroll-collapsing Folio header, responsive 3-tier status bar, continuous
  ADR 0010 git gutter marks, `18px` Problems icon grid, per-mode bottom panel
  memory, narrow right-in-left panel hosting, quick Projects switcher, and a
  flush empty start pane with no card box or tab gap.
- **VS Code-aligned panels & modes (Phase 1.5, C1–C13):** Explorer accordion
  (`Open editors`, collapsible workspace with `New file`, `New folder`,
  `Refresh`, dynamic `Collapse/Expand`, grouped right-click context menu with
  shortcuts, resizable `Outline` with `•••` options), reusable drag+keyboard
  `<SectionSplitter />` across Explorer/Palette/Reference, scrollable Health
  panel, unified right-docked `Document outline`, context-gated Activity Bar
  (`Document outline` & `Palette`), Call Graph & Plan Palettes, Obsidian-style
  `Source | Live | Read` Markdown switching with sticky scroll disabled in
  prose and elevated file-actions menu, floating `Untitled-N` buffers
  (`Ctrl+N` or double-click empty tab strip), horizontal tab-strip wheel
  scroll with `<`/`>` chevrons, zero-jump hover in collapsed Blocks mode,
  sticky first column in Table View, and explicit `Side-by-Side | Inline`
  layout switching in Diff Review.

## Closing keeps unsaved work (2026-11-26)

Under [ADR 0042](adr/0042-closing-keeps-unsaved-work-and-asks-nothing.md),
which supersedes one point of ADR 0009.

- **Closing the window, and opening another folder, ask nothing.** The
  unsaved text of every open document is kept in the app's state folder,
  within a second of being typed and once more as the folder is left.
- **The folder opens with what was left unsaved:** the same documents, still
  unsaved, a document with no file among them. A file that changed on disk
  meanwhile is marked and saving asks; one that is gone is put back by saving.
- **Where the text cannot be kept, the old question is asked.** Closing a
  single tab still asks, as before.

## Filters, marks and the status bar (2026-11-27)

- **A filter is out of sight until it is asked for**
  ([ADR 0050](adr/0050-a-filter-is-out-of-sight-until-it-is-asked-for.md)).
  The Explorer's Outline, the Document panel, Docs, Health, the table view
  and the Markdown inspector's list of uses show their filter box only when
  their menu (or Ctrl+F in the list) asks for it, or while it holds text.
  Docs' and Health's state pills are checked items in a filter menu; one
  that is on shows as a chip that turns it off. The plan's and the call
  graph's finders are a search button until used.
- **Docs marks each document by its kind**
  ([ADR 0051](adr/0051-the-docs-panel-marks-a-document-by-its-kind.md)): a
  catalog, a ticket, a spec, a decision, a question and the rest each have
  their own mark, not one Markdown mark for all.
- **The status bar starts with the services**
  ([ADR 0049](adr/0049-the-status-bar-starts-with-the-services.md)): LSP,
  Agent, the Git branch, then Problems.
- **Docs' state dots line up.** In a narrow panel the dot for work under
  way has a ring; the others now keep the same room, so all three sit in
  one column.
- **A table's row checkbox can be hit.** The selection column was drawn
  32px wide, not the 56px meant, since the wider rule was in a stylesheet
  that loads first and lost; the row number left each checkbox under 3px
  wide. The column is now 60px, set in one place, and each checkbox has a
  24px target.
- **Ticking a row no longer moves the rows.** The bar of actions for the
  ticked rows came in above the table and pushed every row down, so the
  next click meant for a checkbox could land on the bar's Delete. It is
  under the rows now.
- **starlims-lsp 0.33.1** became the pinned version. Rename refuses `.T.`,
  `.F.`, `.AND.`, `.OR.` and `.NOT.`; text such as `°` in a string no
  longer moves signature help or a SQL placeholder's hover; `Me:` in a
  class of the workspace lists its own members (L11 to L13).

## Only current versions (2026-12-16)

Code that served an older language server, Bun 1.3 or an earlier form of the
app's own files is gone
([ADR 0060](adr/0060-only-current-versions-are-supported.md)). Snapshots kept
as `.txt` files before 2026-11-27 are no longer listed in History; the files
stay on disk.

## starlims-lsp 0.35.0 (2026-12-16)

The pin moved from 0.33.1, past 0.34.0
([LSP-REQUESTS](LSP-REQUESTS.md), [ADR 0059](adr/0059-lsp-code-actions-document-highlight-selection-range-and-rule-sync.md)).

- **On in every build now:** quick fixes on `Ctrl+.`, **SSL: Fix All
  Auto-Fixable Issues**, **Quick Fix (N)** in a review, highlights of the
  name under the cursor, and Smart Select by the syntax tree.
- **Fix All makes 12 fixes, not 15.** The other three can change what a
  script does and are offered one at a time.
- **A refused rename says why,** when the new name is already in use.
- **Names inside a code block** can be followed, renamed and highlighted.
- **Formatted SQL inside strings changes once** in a project formatted before
  ([INSTALL](INSTALL.md)).

## A rename shows every file it changed (2026-12-16)

- **Renaming a name used in other files opens each of them** as an unsaved
  tab, behind the one being written in, as VS Code does. A notice says how
  many files changed and offers **Save all**. Before, the closed files were
  changed with nothing on screen, and saving the file at hand left the
  others on disk calling a name that was gone.
- **A rename says which calls it did not reach.** The language server leaves
  calls that come in with `:INCLUDE`, and methods called through `Me`, on
  the old name. A notice that stays says how many there are, and **Show
  them** finds them.
- **Undoing a rename covers every file it changed.** Undo in one of them
  asks about the others, as VS Code does. Before, it took back one file, and
  **Save all** was still offered for the rest.

## Following calls, and fixes that finish (2026-12-17)

- **Going to a procedure puts the cursor on its name,** from a call in
  another file, a search for `#Name` and the call graph. Before, it went to
  the start of the line, where Find All References found nothing and `F2` had
  nothing to rename.
- **Fix All makes every fix it can,** and says how many problems are left to
  fix by hand. Before, of two fixes that touch it made one.
- **A quick fix is not made in text that has changed** since it was offered,
  and the app says so. Before, the edit landed where the code used to be.
- **Each file is formatted in the style of its own folder,** by Save All too.
- **Choosing the server's own style takes effect at once.** Before, the house
  style stayed until the language server was started again.

## starlims-lsp 0.36.0 and schema 1.12.0 (2026-12-22)

- **The language server pin moves to 0.36.0** ([LSP-REQUESTS](LSP-REQUESTS.md)),
  with the TextMate grammar synced from `ssl-style-guide` `schema-v1.12.0`
  (`ssl-mcp-server` 1.19.0) and all eight new diagnostic codes wired into
  repair hints.
- **Plain strings are no longer mistaken for SQL** (`detectSQLStrings: false`
  by default), while SQL passed to SQL functions or held in a single-use
  local variable passed only to a SQL function still formats cleanly. Style
  Profile bounds match the server's ranges (`maxLineLength` 0–200,
  `blankLinesBetweenProcs` 0–3).
- **Classes resolve across Go to Definition, Hover, References, Highlights,
  and Completion,** 2-part `Category.Script` targets resolve by parent
  folder name outside `Server Scripts/`, procedure rename follows `:INCLUDE`
  callers, and `window/showMessage` warnings from the server now appear
  directly as notices.

## starlims-lsp 0.39.0 (2026-12-24)

- **Everything asked of the language server is answered**
  ([LSP-REQUESTS](LSP-REQUESTS.md#what-0370-to-0390-changed-2026-12-24)).
- **A rename takes the calls of a method with it,** through `Me:`, `Base:` and a
  variable whose class is known, and the calls that come in with `:INCLUDE`. `F12`,
  `Shift+F12` and the call graph follow those calls too. What a rename has to leave
  is said once, with the files.
- **Every folder is checked by its own rules,** whichever file is on screen.
- **Mistakes a model makes are found as they are made:** `EXITFOR;` without its
  colon, values in the place of the connection name, `:sName` in a data source,
  and a comment with both endings, most of them with a quick fix.
- **Three more checks** can be turned on in the style profile: undeclared
  variables, `?Name?` in SQL with no such variable, and calls to scripts that are
  not in the workspace.

## starlims-lsp 0.40.1 (2027-01-02)

- **The hints beside a call into another script are that script's own parameters,** and
  follow when it is changed. The same two words on every `ExecFunction` are gone.
- **Graph, Blocks and charts follow a call to the script it names,** not to one that
  only has the same last name.
- **Two more checks** can be turned on in the style profile: a name that is assigned and
  declared nowhere, and a variable that is read and never given a value.
- **A data source under a banner closed with `;`** is read as SQL, and the banner is the
  one error.
- **A script of tests** is not told to split for its many cases.

## The first working days (2026-12-24)

Three developers of different models each worked a day on a standing project,
with a 35B model as the application's agent
([ADR 0077](adr/0077-a-working-day-is-worked-on-standing-projects-and-judged-by-running-it.md)).
Mended since:

- The agent can touch files at every question: at the first one after a cold
  start, which had gone out before opencode knew the model, and at the later ones.
- It is told what SSL is at the first question, can look SSL up (ADR 0078), and
  does not think for minutes before it writes (ADR 0079).
- ``Ctrl+` `` goes to a terminal in sight. `Ctrl+Alt+Enter` replaces all in the
  code editor. A document of several tables has no "duplicate" headings.
- An import names an acceptance criterion that was changed in the ticket system
  (ADR 0080). It had passed over it without a word.
- What the agent changes is saved as it is made, so the terminal runs what the
  screen shows, and it may write its own draft anew (ADR 0081).
- `Ctrl+S` in the terminal saves the open file. On Linux it stopped the terminal
  from showing anything.
- The agent's look-up says when the reference has nothing on a question. Of the 600
  questions asked in the working days, 207 sentences now get that answer.

Wanted, and not begun:

- **A reply's code by itself:** copied without the words around it, and kept as
  a script. "Save as…" has every kind of document and no script.
- **The agent runs what it wrote** where the project has a runner. Most of what
  still fails in its scripts is found by one run and by no check: a comma
  too few before the values, a script that is called by another name.
- **An answer names the files it changed.** Asked for one script, the agent also
  changed a helper in the developer's test and left its callers as they were. The
  file stood in the list of changes, and the answer did not speak of it.
- **A turn that goes nowhere says so:** no file after some minutes, and a way to
  have the answer now. A look-up or a check that was made before, with nothing
  changed since, is answered with that: 27 of 169 calls in two trials were such.
- **A conversation that does not grow all day.** Each request carries everything said
  before: in a second day the largest had 373,000 tokens, in the first 39,000. A
  model that costs money would show it at once.
- **The working day says how many commands are used up.** One developer stopped after a
  third of the time, having counted for itself, so its day could not be compared.

## Planned

- **Review each panel not yet reviewed (2026-11-27).** Each gets an
  adversarial review of its own, as the editor had from 2026-11-25 to
  2026-11-27: try to break it as a developer would by accident, fix what is
  broken, add what is missing, and look at it at a narrow and a wide width
  in both themes.
  - **Explorer:** files, the scoped folder, the Outline section, moves and
    drops.
  - **Docs:** the groups, a ticket's bundle, bulk changes, catalogs.
  - **Document panel:** Info and Outline for Markdown, a plan's Procedures.
  - **Palette:** templates, callouts, plan shapes, the call graph's
    controls.
  - **Reference:** the list, an entry's detail, inserting a name.
  - **Search:** find and replace across files, scopes, safe docs.
  - **Source control:** changes, staging, the commit.
  - **History:** local snapshots and Git commits, comparing and restoring.
  - **Agent:** sessions, models, attaching files, what a failed turn says.
  - **Health:** the project's checks, citations, the style profile.
  - **Output:** the bottom panel's log.
  - **The Settings dialog:** each section, its search, the keys page, and
    what a change does at once.

- **Accounts and GitHub integration (2026-11-27).** VS Code's Accounts menu
  at the bottom of the Activity Bar with sign-in to a provider (OS keychain,
  device-flow OAuth), one Sync for a pull and a push, and pull-request and
  issue views for GitHub and for hosts like Azure DevOps and GitLab. Fetch,
  pull, push and publishing a branch work since 2026-12-24 with the
  machine's own git and sign-in
  ([ADR 0022](adr/0022-source-control-is-the-users-own-git.md)); an account
  in the app would add to that and not replace it.

- **Document export to Confluence and PDF (2026-11-22).** Convert project
  documents across their formats (Markdown notes, tickets, specs, CSV
  registries, plans/flowcharts, and schema files) into Confluence-ready
  documents and polished PDFs. Visual formatting of the finished deliverable
  is a priority, with particular care around sensible pagination—preventing
  orphaned headings and awkward mid-section, mid-table, mid-callout, or
  mid-diagram page breaks so the exported PDF reads as a cohesive,
  publication-quality document.

- **From a ticket to its turnover: what is missing (2026-12-22).** An audit
  carried an invented project from its tickets to its turnover. What got in
  the way is mended ([ADR 0064](adr/0064-the-keyboard-stays-where-the-work-is.md)
  to [0067](adr/0067-code-opens-alone-and-a-question-says-what-goes-with-it.md))
  or in [FINDINGS](qa/FINDINGS.md). These abilities are not there yet:
  - **Import lines in the order of the calls.** They go by path today.
  - **Test results.** SSL tests are run in the terminal, and no result is kept
    with the ticket or in the release.
  - **A script and its test.** No link from one to the other: the test beside
    a script is opened by its name, from memory. There is no template for a
    test script, so no "New test script…" either.
  - **Registries that fill themselves.** "Used by", and the settings a script
    reads, are found by the application when asked, and not offered for the
    registry.
  - **An answered question tells the other tickets it names.** Nothing offers
    to.
  - **A `.gitignore` from project setup.** The application keeps its layout in
    the project's folder.
  - **For `starlims-lsp`:** the quick fix for SQL put together from text only
    offers to suppress the warning.

- **A day's work with a local model (2026-12-24).** Every use of AI was tried on
  one invented project with a model of 512K tokens, and its prompts made better
  ([ADR 0073](adr/0073-a-model-is-told-what-it-has-room-for.md) to
  [0076](adr/0076-the-agent-works-in-the-open-files.md),
  [results](spikes/large-context-prompts.md)). Still open:
  - **Tidy, plan builds, tests from a plan and Fix with Agent** still give code
    in a reply that the application puts in place. The chat has tools for it.
  - **A limit the ticket gives can be missed** by a model that does not reason.
    The second opinion finds it more often than the build gets it right.

## On hold

- **Forms, client scripts and code-behind (2026-11-17).** Wanted eventually, in
  the IDE and in the demo project (`examples/due-dates`), which is server side
  only until then. No date: it starts when the user says so, not before.
- **Tactile / material flowchart theme (2026-11-21).** Explored archival paper,
  origami, felt-and-stitch, and yarn craft directions for the flowchart canvas;
  filed away as a future visual polish project so current work stays focused on
  flowchart ergonomics, testing, and agent integration
  ([AGENT-INTEGRATION.md](AGENT-INTEGRATION.md)).
