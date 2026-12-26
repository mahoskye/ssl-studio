# Instructions for agents working on SSL Studio

## This repository is public

- Never commit STARLIMS code from work projects, the corpus, the sequencing
  sample, raw Designer output, staff names or deployment hosts. Tests and
  screenshots use SSL written for this repository or taken from the public
  style guide and reference site.
- Never commit opencode transcripts, credentials, or the opencode service
  password (`~/.config/opencode/service.json`). Read it at run time only.
- See the program's
  [DATA-BOUNDARIES.md](../starlims-program/DATA-BOUNDARIES.md), rule 1.

## The IDE knows no SSL of its own

- Every SSL fact comes from `starlims-lsp`: tokens, syntax tree, symbols,
  diagnostics, formatting. Do not write an SSL parser, tokenizer or formatter
  here, not even a "quick" one for the blocks view. If the language server
  lacks something, ask for it in an issue on `starlims-lsp` (ADR 0003).
- Style rules come from the style guide through the language server. House
  style settings choose among the server's options; they do not reimplement
  them.

## Only current versions

- Support and test one version of each thing: the pinned `starlims-lsp`, the
  Bun that Electrobun ships, and the form the app writes its files in today.
  Do not add a fallback or a reader for an older one, and bring an old branch
  up to date rather than supporting it as it is (ADR 0060).

## Text is the source of truth

- The blocks and graph views are projections of the text. An edit in either
  view becomes a text edit on the ranges it touches, followed by a range
  format. Never reprint a whole file from a tree (ADR 0002).
- Code the parser cannot read stays visible and editable as a raw text block.
  No view may drop or rewrite code it does not understand.

## Design serves the work

- Design is held to a standard, and the standard is enforced: excellent and
  beautiful, judged by whether it helps someone develop functionality for
  STARLIMS (ADR 0007). A design defect is a defect.
- Follow SSL Studio's design precedents (ADR 0032; extend ADR 0032 when a new
  surface is added):
  - **Code editing, overall IDE chrome, dialogs, pickers & menus:** VS Code.
    Use a top-center searchable QuickPick (`quickPick()` / workspace file
    browser) whenever the user picks from a list of items, tickets, statuses,
    or files — never a horizontal button-bar modal. Reserve centered modals
    (`choose()` / `ask()`) for compact binary/destructive confirmations and
    single-line prompts. A place on the disk is browsed for (`browsePath()`,
    ADR 0092), never asked for as text. Menus and popovers must clamp inside the viewport and
    flip upward/left near window edges.
  - **Keybindings & editing ergonomics:** Sublime Text. While a text editor
    has the keyboard, its editing keys come before the shell's (ADR 0034).
  - **Markdown authoring, Live Preview, links & notes:** Obsidian. Keep the
    editor canvas content-first (prose starts at the top); place Properties,
    Ticket Work, Readiness, and Links inspectors in the shared right-hand
    Document panel (`Info` | `Outline`).
  - **CSV / TSV registries:** Excel / Google Sheets.
  - **Flowchart Plans & Call Graph:** Excalidraw / Miro.
  - **Curated sidebar sections (e.g. Docs → Project):** use one consistent
    friendly-name standard with quiet filename metadata rather than mixing H1
    headings and raw filenames.
- Look at a visible change in the running app before calling it done, at a
  narrow layout and a wide one, in the light and the dark theme, and say what
  you looked at.
- A table in documentation has at most four columns, short values (20
  characters) in every column but the last, and one fact in a cell. When the
  information does not fit, drop a column, split the table, or give each row
  its own section; never add a fifth column (ADR 0008). The limits and the
  check are in `src/shared/docTables.ts`.

## Models cost money

- Do not run opencode against a paid provider (Copilot, OpenAI, OpenRouter)
  in tests or by hand without asking the user first. Automated tests use a
  recorded fake of the opencode API.
- The IDE's default model is a local one (Ollama or another local server).

## Decisions

- Record decisions in `docs/adr/`, numbered. Supersede, never rewrite.
- A decision that affects another project goes in the program's
  `decisions/` and is linked from here.

## Application skills

- Reusable development standards live in `.agents/skills/`:
  `ssl-studio-ui-standards`, `ssl-studio-storage`,
  `ssl-studio-visual-verify`, `ssl-studio-testing-and-git`,
  `ssl-studio-qa`, and `ssl-studio-workday`, which works a day on a standing
  project with the agent when that is asked for (ADR 0077). Read the relevant
  `SKILL.md` before changing UI, persistence, tests, or git state, and before
  checking a change or hardening a feature.
- In this repository `ssl-studio-qa` goes before the `feature-assurance`
  plugin: rounds start from everyday tasks, and a test counts for a feature
  when it notices the feature broken (ADR 0061).
