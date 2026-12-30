// What the UI asks of the Bun process, and what the Bun process tells the UI.
// The same API travels over Electrobun's RPC in the app and over a WebSocket
// in the browser host (src/bun/web.ts); src/bun/backend.ts implements it.

import type { FilesSince } from "./filesSince";
import type {
	AgentCustomizationsSnapshot,
	AgentMode,
	AgentPermissionProfile,
	CreateCustomizationRequest,
	CustomizationScope,
	McpServerConfig,
	SkillBundleAsset,
} from "./agentCustomizations";
import type { SslMcpSetupResult, StarterPackInstallResult } from "./sslStarterPack";
import type { CsvTableConfig } from "./csvFormat";
import type {
	DebugBackendKind,
	DebugBreakpoint,
	DebugEvaluateResult,
	DebugEvent,
	DebugHealthResult,
	DebugLaunchRequest,
	DebugPersistedState,
	DebugScope,
	DebugServerAuthMode,
	DebugSessionState,
	DebugVariable,
} from "./debugProtocol";
import type { FormatDocumentRequest, FormatDocumentResult, SqlDialect } from "./format";
import type { GitRemoteResult, LastCommit, RemoteOptions, RemoteStep } from "./gitRemote";
import type { OutputChannelId, OutputLevel } from "./outputChannels";
import type { TerminalCreateRequest, TerminalInfo, TerminalProfile } from "./terminal";
import type { Groups, OpenText, SearchOptions } from "./searchPattern";
import type { GitStatus } from "./gitStatus";
import type { PartChange } from "./stageParts";

export type Entry = { name: string; path: string; kind: "file" | "dir"; size: number };

/** A folder anywhere on the disk, as the browse dialog shows it (ADR 0092). */
export type Browsed = {
	path: string;
	/** False for a folder that is not there yet: what is saved in it makes it. */
	there: boolean;
	/** The file's name, when what was asked for is a file: `path` is then the folder it is in. */
	file?: string;
	entries: BrowseEntry[];
	/** How many more there are than were listed. */
	more: number;
	/** The folder this one is a link to, when it stands in an open folder and leads out of it. */
	leads?: string;
};
export type BrowseEntry = { name: string; path: string; kind: "file" | "dir"; hidden?: boolean };
/** Somewhere to begin: the person's own folders, and the drives. */
export type BrowsePlace = { name: string; path: string };

export type WorkspaceFolder = {
	/** Resolved absolute path to the folder root. */
	path: string;
	/** Display name (custom workspace alias or folder basename). */
	name: string;
	/** True for the single primary folder (owns project.toml, Docs, Tickets, Schema, default cwd). */
	primary?: boolean;
	/** True when this folder is locked read-only (ADR 0056). */
	readOnly?: boolean;
};

/** A folder in which the system does not tell of every change, and its reason. */
export type Unwatched = { folder: string; why: string };

export type Workspace = {
	/** Primary folder's absolute path (always matches the primary folder in `folders`). */
	root: string;
	/** Display name (workspace file stem, `<primary> (Workspace)`, or folder basename). */
	name: string;
	/** Stable identity key for workspace-wide state (`workspaceFile` or primary root). */
	id?: string;
	/** Absolute path to the `.ssl-workspace` or `.code-workspace` file when file-backed. */
	workspaceFile?: string;
	/** Ordered list of open folders (always non-empty on live workspaces; exactly one `primary: true`). */
	folders?: WorkspaceFolder[];
	/** The folders of which the system does not tell every change another program makes: it takes no more files to watch, or none there. */
	unwatched?: Unwatched[];
};

export type WorkspaceGitRepo = {
	/** Absolute path of the workspace folder representing this repository. */
	root: string;
	/** Resolved top-level directory of the git repository (null when `root` is not inside a git repository). */
	repoTop?: string | null;
	/** Display name of the workspace folder. */
	name: string;
	/** All workspace folder roots sharing this repository top-level directory. */
	folderRoots?: string[];
	/** True when this repository covers a read-only workspace folder (disables mutating git actions). */
	readOnly?: boolean;
	/** Git status for this folder/repository (null outside a git repository or when status failed). */
	status: GitStatus | null;
	/** Per-repository error message when git could not be queried for this folder. */
	error?: string;
};

/**
 * A file as it was read. `encoding` is what its text is written in. A file that is not text (`binary`) has no text
 * here: how large it is, and what kind of picture it is when it is one.
 */
export type FileText = { path: string; text: string; mtime: number; encoding?: string; binary?: { size: number; image?: string } };

/** What `.ssl-studio/project.toml` says, with defaults for what it leaves out. */
export type Project = {
	/** False until the folder has a project.toml. */
	configured: boolean;
	/** Where project.toml is, or would be. */
	path: string;
	name: string;
	description: string;
	/** Folders relative to the root. The Docs panel lists the Markdown in `docs`, and what `schema` holds by its kinds. */
	docs: string;
	/** What the tables the project uses are. */
	schema: string;
	tests: string;
	/** Scripts and data sources; "." when they are at the root. */
	code: string;
	/** Where plans and tidy notes are: always `design` (ADR 0005). */
	plans: string;
	agentModel?: string;
	stylePreset?: "house" | "server";
	/** Why project.toml could not be read; the defaults apply. */
	error?: string;
};

/** A companion reference doc, code sample, or fixture kept inside a ticket's dedicated folder. */
export type TicketFile = {
	/** Absolute path on disk. */
	path: string;
	/** Path relative to the ticket's folder, using "/" separators (e.g. "samples/Legacy.ssl"). */
	rel: string;
	/** File size in bytes. */
	size: number;
};

/** One row of the Docs panel. README.md and AGENTS.md are listed even when missing. */
export type DocGroup = "project" | "tickets" | "specs" | "knowledge" | "registries" | "docs" | "schema" | "plans";
export type DocFile = {
	path: string;
	/** Relative to the group's folder. */
	name: string;
	group: DocGroup;
	exists: boolean;
	/** Still holds the placeholder text "Set up project" wrote. */
	untouched?: boolean;
	/** What the document calls itself: its front matter's title, its first heading, or a snippet's first comment. */
	title?: string;
	/** The state its front matter says it is in. */
	status?: string;
	/** What it is about, in one line. */
	summary?: string;
	/** A ticket's own key. */
	ticket?: string;
	/** The tickets a spec, a decision or a question is for; for a ticket, the tickets it is related to. */
	tickets?: string[];
	/** A ticket or a spec: how many items of its task lists are ticked, when it has any. */
	tasks?: { done: number; total: number };
	/** A ticket: the ticket it is part of (an epic, a parent task). */
	parent?: string;
	/** A ticket: the specs it names, as paths from the project's root. */
	specs?: string[];
	/** A ticket: the plans it names, as paths from the project's root. */
	plans?: string[];
	/** A spec: the tickets declared in its own front matter (before merging a paired plan's ticket). */
	ownTickets?: string[];
	/** A companion plan doc (`*.plan.md`) written beside a `.plan.json`: the paired plan's name and ticket, when it names one. */
	pairedPlan?: { name: string; ticket?: string };
	/** A ticket: those of the specs or plans it names that are not there. */
	missing?: string[];
	/** A registry that lies where the project keeps its own, not in the folder this app makes for them: that folder, from the root. */
	outside?: string;
	/** A ticket with a dedicated bundle folder (docs/tickets/<KEY>/): the folder's absolute path. */
	ticketFolder?: string;
	/** Total number of companion files inside the ticket's bundle folder (uncapped). */
	ticketFileCount?: number;
	/** Sample of companion reference docs, code samples, and fixtures inside the ticket's bundle folder. */
	ticketFiles?: TicketFile[];
	/**
	 * Knowledge: the folder it is in under the knowledge base ("decisions", "snippets"); "" at its top. Schema: the
	 * folder it is in under the schema folder ("database", "interfaces", "files", or one of the project's own).
	 */
	kind?: string;
	/** A registry: how many rows, how many in each status (when it has that column), and what is wrong with it as a table. */
	rows?: number;
	tally?: { total: number; by: [status: string, count: number][] };
	problems?: string[];
	/**
	 * A Markdown document: its links to files of the project that are not there, as written, each with its line.
	 * `instead` is the one file of that name elsewhere in the project, as a link from this document would name it:
	 * where the file was moved to, most likely.
	 */
	broken?: { href: string; line: number; column: number; instead?: string }[];
	/** Its links by a name that several documents answer to: which ones, the one it leads to first, each by a name that is its alone. */
	unclear?: { href: string; name: string; line: number; column: number; choices: string[] }[];
	/** A registry with a "ticket" column: each ticket its rows name, with how many rows it has and how many of them are done. */
	forTickets?: { key: string; rows: number; done?: number }[];
	/** Per-ticket code/script tokens extracted from registry columns (keyed by lowercase ticket key). */
	ticketCodeRefs?: Record<string, string[]>;
	/** Code/SQL script paths or module names referenced by this document, plan, schema doc, or CSV registry. */
	codeRefs?: string[];
	/** Scripts that its sentences name as STARLIMS does (`Billing.CustomerImport`, a procedure behind it or not), whether they are there or not. */
	namesScripts?: string[];
	/** Table / database object names defined inside a schema `.sql` or multi-table Markdown schema doc. */
	schemaObjects?: string[];
	/** Tags declared in YAML `tags:` or inline `#tag` prose (without leading `#`). */
	tags?: string[];
	/** Optional release/sprint/milestone & priority metadata (tickets/specs). */
	release?: string;
	priority?: string;
	/** Controlled-document approval & governance metadata (ISO-17025 / GxP). */
	version?: string;
	owner?: string;
	reviewer?: string;
	approvedBy?: string;
	approvedDate?: string;
	changeControl?: string;
	gxpImpact?: string;
	/** Explicit frontmatter dates for git-clone-safe staleness and periodic review hygiene. */
	asked?: string;
	date?: string;
	effectiveDate?: string;
	reviewDue?: string;
	/** Optional document subtype (e.g. `"test-run"` for IQ/OQ/PQ validation test runs). */
	docKind?: "test-run" | string;
	/** Last-modified timestamp on disk (ms epoch) for staleness hygiene. */
	mtime?: number;
	/** Indexed Markdown headings for fast cross-workspace `#heading` jump. */
	headings?: { level: number; text: string; slug: string; line: number }[];
	/** Linked test scripts (e.g. `plan.built.tests` or matched `tests/*.ssl`). */
	testScripts?: string[];
	/** Business test cases extracted from a `.plan.json` (`plan.tests`). */
	planTests?: { name: string; given?: string; expect?: string }[];
	/** Workspace-relative doc paths linked by a `.plan.json` (`node.docs` + `targets`). */
	nodeDocs?: string[];
	/** Source file path declared in YAML `source:` (e.g. schema docs pointing to their DDL `.sql`). */
	source?: string;
	/** Set when `source:` points to a file inside the workspace that does not exist on disk. */
	missingSource?: string;
	/** ADRs/decisions this doc supersedes or is superseded by. */
	supersedes?: string[];
	supersededBy?: string[];
	/** Ticket dependency keys from `blocks:` / `blocked-by:`. */
	blocks?: string[];
	blockedBy?: string[];
	/**
	 * What a plain document in the docs folder calls itself: for its line in that folder's catalog. Not `title`: a
	 * plain document is linked by its file's name, as it always was, and not by a heading it happens to have.
	 */
	heading?: string;
	/**
	 * A catalog (INDEX.md): whether its list no longer says what the documents do, and which folder's it is, where
	 * that is not told by its group (the tests' and the code's, which are listed with the project's own files).
	 */
	catalog?: { stale: boolean; area?: "tickets" | "specs" | "knowledge" | "registries" | "schema" | "docs" | "tests" | "code" };
};
/**
 * A place in a Markdown document that leads to a file, or into a folder: the
 * document, the place's line and column, the path as written, what follows
 * the file or folder asked about in the path it leads to ("" for the file
 * itself), and how it is written: a link from the document ("doc"), a link
 * from the project's top ("/docs/…", "top"), or a path in front matter,
 * which is from the project's top with no mark ("root").
 */
export type LinkTo = { path: string; line: number; column: number; href: string; rest: string; from: "doc" | "top" | "root"; kind?: "markdown" | "plan" | "registry" | "code" };
/** A link by name in one of the workspace's Markdown documents: the document, the line (from 1), the column its name starts at (from 0), and the name as written. */
export type NameIn = { path: string; line: number; column: number; name: string };
/** One file of the project, for the file manifest. */
export type ManifestFile = { path: string; kind: string; bytes: number; lines: number; sha256: string };

export type SnapshotSource = "save" | "discard" | "replace" | "import" | "restore" | "manual";

export type Snapshot = {
	id: string;
	time: number;
	size: number;
	source?: SnapshotSource;
	label?: string;
	pinned?: boolean;
	added?: number;
	removed?: number;
};

export type HistoryStats = {
	fileSnapshots: number;
	fileRawBytes: number;
	fileStoredBytes: number;
	workspaceFiles: number;
	workspaceSnapshots: number;
	workspaceRawBytes: number;
	workspaceStoredBytes: number;
	dbBytes: number;
};

/** What text typed in Settings or Customizations is called by, before its place there: `settings:user:json:/…/settings.json`. */
export const IN_SETTINGS = "settings:";

/**
 * A document's text that is not on disk, as the app keeps it while its folder is not open (ADR 0042), so that
 * closing the window loses nothing and asks nothing.
 */
export type KeptText = {
	/** The file, `untitled:Name` for a document that has no file yet, or `settings:…` for what is typed in Settings. */
	path: string;
	/** The document's text. */
	text: string;
	/**
	 * The file as these edits found it: its text and its date. What tells, when the folder is opened again,
	 * whether the file has changed on disk since. Not there for a document that has no file yet.
	 */
	saved?: { text: string; mtime: number };
	/** The language of a document that has no file yet. */
	language?: string;
	/** Non-default encoding (`windows-1252`, `utf-16le`, `utf-16be`, `utf-8-bom`) kept with a file's unsaved draft. */
	encoding?: string;
};
export type GitCommit = { sha: string; shortSha: string; time: number; author: string; subject: string; path: string };
export type TicketGitCommit = { sha: string; shortSha: string; time: number; author: string; subject: string; files: { status: string; path: string; from?: string; repoPath?: string; inWorkspace?: boolean }[] };
export type GitGraphCommit = TicketGitCommit & { refs: string[]; parents: string[] };
/** What the branch that is checked out brings: `files` as they differ between the commit `since`, where it left `base`, and its last one. */
export type GitOwnChanges = { branch: string; base: string; since: string; sha: string; commits: number; files: TicketGitCommit["files"] };
export type GitBlameLine = { sha: string; shortSha: string; author: string; date: string; summary: string; ticket?: string; filename?: string };
/** `behind`: how many commits the branch it follows on a remote has more, as last fetched. */
export type GitBranchInfo = { name: string; current: boolean; upstream?: string; lastSubject?: string };
/**
 * `remote`: branches a remote has, as last fetched, and that have no branch of their name here. `name` is without the remote.
 * `further`: those that have gone on since the branch `of` here, by their whole names, and by how many commits.
 */
/** `alone`: on no branch, how many commits here are on none and under no tag. They are lost from sight when another place is gone to. */
export type GitBranchesResult = { alone?: number; current: string; branches: GitBranchInfo[]; remote: { name: string; remote: string; lastSubject?: string }[]; further: { name: string; of: string; behind: number }[] };
export type GitActionResult = { ok: boolean; message: string };
/** The sides of a file in conflict: how large each is, null where that side removed it. */
/** Which text of a file: the last commit's, the staged one, or of a file in conflict what both began with, ours and theirs. */
export type GitBaseOf = "head" | "index" | "before" | "here" | "there";
export type GitSides = { current: number | null; incoming: number | null; folder: "current" | "incoming" | "neither" };
/** `conflict`: the branch is in, and some files have both sides' lines, to be settled. */
/** `staged`: the change is there and staged, and only its commit was not made. */
/** `forward`: nothing was done yet. The branch that is checked out has nothing of its own, so it could just move on to the other. */
export type GitMergeResult = GitActionResult & { conflict?: boolean; staged?: boolean; forward?: boolean };
/** How a branch comes in where both ways are open: with a commit that says it was one, or by moving on to it. */
export type GitMergeHow = "commit" | "forward";
/**
 * Chosen lines of a file's changes. `original` and `proposed` are the two texts they were chosen in: git's and the
 * folder's, or with `unstage` the last commit's and the one that is staged. `from` is the name the file had there.
 */
export type StageParts = { unstage?: boolean; original: string; proposed: string; from?: string; changes: PartChange[] };

/** What a stash takes: only these files, and also those git does not follow yet. */
/** `id` is the stash's commit: "stash@{1}" is another one as soon as somebody stashes something. */
export type GitStashOptions = { paths?: string[]; untracked?: boolean; id?: string };
export type GitStashAction = "push" | "pop" | "apply" | "list" | "drop" | "store";
export type GitStashResult = { ok: boolean; message: string; entries?: { ref: string; message: string; id?: string }[] };

/**
 * One match of a search. A hit of a regular expression that is to be replaced from (`searchScan` with `open`)
 * says also where its groups lie on the line: what it becomes is then worked out without running the expression.
 */
export type SearchHit = { path: string; line: number; column: number; length: number; text: string; textOffset?: number } & Groups;

/** What a search found, and whether its time ran out. `ignored` files the search was for, too, were not looked in, as `.gitignore` names them. */
export type SearchScan = { hits: SearchHit[]; timedOut: boolean; marks?: Record<string, string>; ignored?: number };

export type ToolStatus = {
	/** Found and runnable. */
	ok: boolean;
	version?: string;
	path?: string;
	/** Shown to the user when something is off: missing, unpinned, crashed. */
	message?: string;
};

export type Info = { /** Whether the system prefers dark, where the backend could ask it (Linux); otherwise the web view's own answer stands. */ systemDark?: boolean; app: string; lsp: ToolStatus; opencode: ToolStatus; host: "app" | "browser"; selftest: boolean; selftestCycle?: boolean; selftestClose?: boolean };

export type ThemeFile = { id: string; name: string; json: string };

export type Settings = {
	/** "system", "oklch:<tone>:<material>", "dark", "light" or an imported theme's id. */
	theme: string;
	/** Material hue used when theme is "system" (defaults to "walnut"). */
	themeMaterial?: string;
	/** Interface chrome font family; empty uses system-ui. */
	uiFont?: string;
	/** Code, Blocks, Tables and Output font family; empty uses ui-monospace. */
	codeFont?: string;
	/** Optional reading font family for Markdown Read view; empty inherits uiFont. */
	readFont?: string;
	/** The size of code and documents: the editor, Blocks, diffs and rendered Markdown. */
	fontSize: number;
	formatOnSave: boolean;
	minimap: boolean;
	/** Long lines are wrapped at the editor's edge. Off unless set. */
	wordWrap?: boolean;
	/** The Explorer's tree opens to the file that is in front. On unless set to false. */
	explorerFollowsFile?: boolean;
	/** Markdown drawn as it is written, in the text view: headings larger, the markup out of the way. On unless set to false. */
	livePreview?: boolean;
	/** Subtly dim lines below the pointer in Markdown Live and Read views. On unless set to false. */
	markdownReadingHighlight?: boolean;
	/** Folder relative to workspace root for customizable Templater Markdown templates (defaults to `<docs>/templates`). */
	templatesFolder?: string;
	/** Folder relative to workspace root for pasted/dropped Markdown image attachments (defaults to `<docs>/attachments`). */
	attachmentsFolder?: string;
	/** Who wrote a comment is written into the ticket's file when tickets are imported (ADR 0066). Off unless set. */
	importCommentNames?: boolean;
	/** The menu bar across the top of the window. Shown unless set to false. */
	menuBar?: boolean;
	/** Parameter names shown beside the arguments of a call. On unless set to false. */
	inlayHints?: boolean;
	/**
	 * Ctrl+click (Cmd+click on a Mac) in the code editor adds a cursor, as in Sublime Text, and Alt+click goes to a
	 * definition. On unless set to false; then the two are the other way round, as in VS Code (ADR 0034).
	 */
	ctrlClickAddsCursor?: boolean;
	/**
	 * A new line of a script, and a statement as its ";" is typed, take the indentation the language server's
	 * formatter gives them (ADR 0036). On unless set to false.
	 */
	indentOnType?: boolean;
	/** A ruler at the style's line length. On unless set to false. */
	rulers?: boolean;
	/** How many columns to each side of that ruler the fainter rulers stand; 0 for none. 10 unless set. */
	rulerMargin?: number;
	/** The size of the whole interface: 1 is as designed, from 0.8 to 1.6. */
	uiScale?: number;
	/** Overrides discovery of the starlims-lsp binary. */
	lspPath?: string;
	/** Region colour by region name, kept outside the code (VISION). */
	regionColors: Record<string, string>;
	/** House style: limits from program decision 0006. */
	limits: { bytes: number; codeLines: number; historyEntries: number };
	/** Where the panels stand. A project's is kept on this computer, not in its settings file (ADR 0083). */
	layout: { left: boolean; right: boolean; bottom: boolean; leftWidth: number; rightWidth: number; bottomHeight: number; dock?: Record<string, "left" | "right"> };
	/**
	 * The style profile: the language server's own `ssl` settings (its
	 * docs/configuration/CONFIGURATION.md), chosen here, applied there.
	 */
	ssl: Record<string, any>;
	/** The base the `ssl` overrides sit on: the house style, or the server's defaults. */
	stylePreset: "house" | "server";
	/** Agent: "providerID/modelID" for new sessions; a local model by default. */
	agentModel?: string;
	/** Agent: optional reasoning variant ID supported by the active model (User-only, ADR 0057). */
	agentReasoningVariant?: string;
	/**
	 * Models ("providerID/modelID") on a remote provider that run on the user's
	 * own machines: treated as local, so they need no cost prompt.
	 */
	agentOwnModels?: string[];
	/**
	 * Extra opencode config for the IDE's private server only (JSON, passed as
	 * OPENCODE_CONFIG_CONTENT): e.g. a local provider's address. Never written
	 * to opencode's own config.
	 */
	agentServerConfig?: string;
	/** Attach to a running opencode server instead of starting one ("url"; password from OPENCODE_SERVER_PASSWORD). */
	agentServerUrl?: string;
	/** When true (and agentServerUrl is empty), attach to the local opencode background service instead of spawning private serve --stdio (User-only, ADR 0057). */
	agentUseBackgroundService?: boolean;
	/** Primary STARLIMS Dev Debug Bridge URL (https://... or loopback http://127.0.0.1:...); User-only (ADR 0055). */
	debugServerUrl?: string;
	/** Authentication mode for STARLIMS Dev Debug Bridge; User-only (ADR 0055). */
	debugServerAuthMode?: DebugServerAuthMode;
	/** External clean-room DAP adapter executable path for offline SSL debugging; User-only (ADR 0055). */
	debugAdapterCommand?: string;
	/** Optional CLI arguments for the external DAP adapter; User-only (ADR 0055). */
	debugAdapterArgs?: string[];
	/** Preferred default debugger backend ("starlims-http" | "local-sql" | "dap-stdio"); User-only (ADR 0055). */
	debugDefaultBackend?: DebugBackendKind;
	/** Shortcut overrides: key ("ctrl+shift+x") to command id; "" unbinds a default. */
	keys: Record<string, string>;
	/**
	 * The same for the code editor's own keys (ADR 0039): key to the editor's id for one of its commands
	 * (shared/editorKeymap.ts); "" takes a key the editor came with away from its command. A key of two presses is
	 * the two names with a space between ("ctrl+k ctrl+u").
	 */
	editorKeys?: Record<string, string>;
	/**
	 * The same for Markdown's own keys (ADR 0041): key to one of Markdown's commands ("md-bold"); "" takes a key
	 * it came with away from its command. They work while a Markdown document's text is edited.
	 */
	markdownKeys?: Record<string, string>;
	/** Configurable CSV table column badge formatting (columns, value-to-tone mappings, fallback). */
	csvTable?: CsvTableConfig;
	/** SQL dialect used when formatting standalone .sql files (default "tsql" for SQL Server STARLIMS). */
	sqlDialect?: SqlDialect;
	/** Active focused ticket key (kept for each workspace with the app's own files, in no settings file) coordinating Agent, Git, Search, Docs, Graph & Explorer. */
	activeTicket?: string;
};

export type OpenTaskItem = {
	path: string;
	name: string;
	title?: string;
	ticket?: string;
	group: DocFile["group"];
	line: number;
	offset: number;
	text: string;
};

export type WorkspaceDocIssue = {
	path: string;
	line: number;
	column?: number;
	kind: "anchor" | "table" | "yaml" | "citation" | "duplicate-heading" | "schema-drift" | "orphan" | "stale";
	level: "warn" | "note";
	message: string;
	href?: string;
	fix?:
		| { kind: "record-approval"; path: string }
		| { kind: "reciprocal-adr"; path: string; field: "supersedes" | "superseded-by"; value: string };
};

export type SchemaDriftItem = {
	schemaPath: string;
	sqlPath: string;
	table: string;
	added: string[];
	modified: string[];
	dropped: string[];
};

export type UndocumentedSchemaRef = {
	path: string;
	line: number;
	object: string;
	kind: "table" | "column";
};

export type AuditCitationIssue = {
	docPath: string;
	docLine: number;
	targetPath: string;
	citation: { line: number; href: string; file: string; from: number; to: number; snippet?: string };
	kind: "out-of-range" | "shifted" | "drifted";
	level: "warn" | "note";
	text: string;
	reanchor?: { from: number; to: number };
};

export type DocAuditResult = {
	unusedAttachments: string[];
	openTasks: OpenTaskItem[];
	issues: WorkspaceDocIssue[];
	citationIssues?: AuditCitationIssue[];
	schemaDrift?: SchemaDriftItem[];
	undocumentedRefs?: UndocumentedSchemaRef[];
	truncatedFolders?: { folder: string; limit: number; total?: number }[];
};

export type SettingsScope = "user" | "workspace" | "folder";
/** What to change in one settings file. A value of null takes the setting out of that file. */
export type SettingsPatch = { [K in keyof Settings]?: Settings[K] | null };

/** A finding of the language server's strict check. `severity` is counted as in the editor: 1 is an error, 2 a warning. */
export type StrictFinding = { code: string; severity: number; message: string; line: number };

export type LspState = { state: "starting" | "running" | "restarting" | "stopped" | "failed"; message?: string };

export interface BackendApi {
	info(): Promise<Info>;
	/** Opens `path` (a folder OR a `.ssl-workspace`/`.code-workspace` file), or asks with a folder dialog when absent. Null when cancelled. */
	openFolder(path?: string): Promise<Workspace | null>;
	/** Opens a `.ssl-workspace` or `.code-workspace` file, or asks with a file dialog when `path` is absent. Null when cancelled. */
	openWorkspace(path?: string): Promise<Workspace | null>;
	/** Adds a folder to the open workspace (or opens it when none is open). Null when cancelled. */
	addWorkspaceFolder(path?: string, options?: { readOnly?: boolean; primary?: boolean; name?: string }): Promise<Workspace | null>;
	/** Removes a folder from a multi-root workspace (throws when trying to remove the sole remaining folder). */
	removeWorkspaceFolder(path: string): Promise<Workspace>;
	/** Updates per-folder flags (`primary`, `readOnly`, or display `name`) in the open workspace. */
	setWorkspaceFolderOptions(path: string, options: { primary?: boolean; readOnly?: boolean; name?: string }): Promise<Workspace>;
	/** Reorders the folders in the open workspace. */
	reorderWorkspaceFolders(paths: string[]): Promise<Workspace>;
	/** Saves the open workspace configuration to `<dir>/<fileName>` (`.ssl-workspace`). Null when cancelled. */
	saveWorkspaceAs(dir?: string, fileName?: string): Promise<Workspace | null>;
	/** Closes the active workspace back to the Welcome screen. */
	closeWorkspace(): Promise<void>;
	/** Opens a new independent window (Electrobun desktop); returns false in browser host. */
	newWindow(target?: string): Promise<boolean>;
	workspace(): Promise<Workspace | null>;
	recent(): Promise<string[]>;
	removeRecent(path: string): Promise<string[]>;
	clearRecent(): Promise<void>;
	list(dir: string): Promise<Entry[]>;
	/** A folder anywhere on the disk, by its whole path, "~" for the person's own; theirs when none is given. */
	browse(dir?: string): Promise<Browsed>;
	browsePlaces(): Promise<BrowsePlace[]>;
	/** Makes a folder where something is being saved. Outside the open folders only in the app. */
	browseNewFolder(path: string): Promise<void>;
	/**
	 * Writes an export outside the open folders, in the app only. Inside them a file is written as any other is.
	 * `replace` is the person's yes to replacing what is there; without it a file that is there is left alone, and this fails.
	 */
	writeOutside(path: string, text: string, replace?: boolean): Promise<void>;
	/** Every file in the workspace (for quick open), up to a limit. */
	files(): Promise<string[]>;
	/** Sizes in bytes of workspace files (missing ones are left out). */
	sizes(paths: string[]): Promise<Record<string, number>>;
	/**
	 * In the folders that are not watched whole: tells with `fileChanged` of each file that changed since it was looked at
	 * last, and asks the system once more to tell of them itself. `unwatched` says it when it does. In all folders: tells with
	 * `folderReplaced` of each that is gone or another one since.
	 */
	watchAgain(): Promise<void>;
	read(path: string): Promise<FileText>;
	/**
	 * Writes a file's text, in the encoding it has. Text is not written over a file that is not text, unless
	 * `asText` says the text is the file's own, read as text and edited: an editor saving what it opened.
	 * `encoding` is the one the text was read in (`FileText.encoding`), which it is written in again; without one,
	 * the file's is worked out from its bytes on disk.
	 * `passing` is for one of many writes that follow each other: it makes no version in local history. Who writes so
	 * keeps one before and after (`historyKeep`).
	 */
	/** `made`: nothing was there before. */
	write(path: string, text: string, asText?: boolean, encoding?: string, passing?: boolean): Promise<{ mtime: number; encoding?: string; made?: true }>;
	create(path: string, kind: "file" | "dir"): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	/** Keeps a file (from disk, or explicit `text`) in its local history with `source` (default `"replace"`), bypassing the 2 MiB save cap. */
	historyKeep(path: string, text?: string, source?: SnapshotSource): Promise<void>;
	/** What git says has changed in the workspace (or `repoRoot`), each file by its whole path. Null outside a repo or without git. */
	gitStatus(repoRoot?: string): Promise<GitStatus | null>;
	/** Git status for every folder/repository in the open workspace (deduplicated by shared repo top-level). */
	gitRepos(): Promise<WorkspaceGitRepo[]>;
	/**
	 * A file's text in the last commit ("head") or as it is staged ("index"); null when it was not there, or was not text.
	 * In this and all below that are asked of a file `repoRoot` names the repository that is meant, by a folder of the project in
	 * it: a file may lie in two, of which one has its folder within the other's. Without it, it is the innermost folder's.
	 */
	gitBase(path: string, from: GitBaseOf, repoRoot?: string): Promise<string | null>;
	/** Recent Git commits touching `path` (following renames). Empty outside a repository. */
	gitLog(path: string, limit?: number, repoRoot?: string): Promise<GitCommit[]>;
	/** Local Git commits whose subject/body mentions `ticketKey`, with changed file paths (ADR 0022). */
	gitTicketLog(ticketKey: string, limit?: number, repoRoot?: string): Promise<TicketGitCommit[]>;
	/** The commits since a time (in ms) that renamed or removed files, with only those files, newest first. */
	gitMovesSince(since: number, repoRoot?: string): Promise<TicketGitCommit[]>;
	/** Recent local Git commits on HEAD with branch/tag refs, parent SHAs, and changed files (ADR 0022). */
	gitRecentLog(limit?: number, repoRoot?: string, toChoose?: boolean): Promise<GitGraphCommit[]>;
	/** The commit that has this number, or begins with it, on whichever branch it is. Null where there is none. */
	gitCommitAt(id: string, repoRoot?: string): Promise<GitGraphCommit | null>;
	/** Initializes a new local Git repository in the workspace folder (or `repoRoot`) when none encloses it (ADR 0022). */
	gitInit(repoRoot?: string): Promise<GitActionResult>;
	/** A file's text at a specific Git commit SHA (using its path in that commit when renamed). Null when binary or absent. */
	gitShow(path: string, sha: string, repoPath?: string, repoRoot?: string): Promise<string | null>;
	/** Local unified diff (staged or working tree), optionally filtered to specific workspace paths and byte-capped (ADR 0022). */
	gitDiff(options?: { staged?: boolean; paths?: string[]; maxBytes?: number; repoRoot?: string }): Promise<string>;
	/** Local Git tags sorted newest first (ADR 0022). */
	gitTags(repoRoot?: string): Promise<{ name: string; sha: string; time: number }[]>;
	/** Short/full HEAD commit SHA for audit manifests (null outside git or unborn HEAD). */
	gitHeadSha(repoRoot?: string): Promise<string | null>;
	/** What changed between a tag, a branch or a commit and the last commit here. Refused with a word where there is no such thing. */
	gitFilesSince(ref: string, repoRoot?: string): Promise<FilesSince>;
	/** Local Git commits in `from..to` range with changed file statuses (ADR 0022). */
	gitRangeLog(from: string, to?: string, limit?: number, repoRoot?: string): Promise<TicketGitCommit[]>;
	/** Before (`sha~1`) and after (`sha`) file text for a single Git commit diff. */
	/** What the branch that is checked out has that the main one, or on that one its remote, does not. Null with less than two commits. */
	/** What the branch that is checked out brings, or another: by its name, or a remote's by its whole one ("refs/remotes/origin/labels"). */
	gitOwnChanges(repoRoot?: string, of?: string): Promise<GitOwnChanges | null>;
	/** A file before and after a commit; with `since`, before all that was committed after that one. */
	gitCommitFile(path: string, sha: string, repoPath?: string, since?: string, repoRoot?: string): Promise<{ before: string | null; after: string | null }>;
	/** Single-line Git blame attribution (`git blame -L line,line --porcelain`). Null outside a repo or on untracked lines. */
	gitBlameLine(path: string, line: number, repoRoot?: string): Promise<GitBlameLine | null>;
	/** Local Git branches sorted with current branch first. Null outside a repository. */
	gitBranches(repoRoot?: string): Promise<GitBranchesResult | null>;
	/** Switches to an existing local Git branch. */
	/** `remote`: the branch is only on that remote. It is made here too, and follows it. */
	/** `locked`: the folder is marked read-only, and it was said that it may be switched (ADR 0117). */
	gitCheckout(branch: string, repoRoot?: string, remote?: string, locked?: boolean): Promise<GitActionResult>;
	/** Checks out a tag, a commit or where a branch stands (`refs/…`, or a commit's id), on no branch. */
	gitCheckoutAt(place: string, repoRoot?: string, locked?: boolean): Promise<GitActionResult>;
	/** Pushes, pops, applies (optionally by validated `stash@{n}` ref in `message`), or lists local Git stash entries. */
	gitStash(action: GitStashAction, message?: string, repoRoot?: string, options?: GitStashOptions): Promise<GitStashResult>;
	/** Makes a branch where the folder stands, or at a tag, a branch or a commit, and switches to it. */
	gitCreateBranch(branch: string, repoRoot?: string, from?: string): Promise<GitActionResult>;
	/** Merges a local branch into the one that is checked out. */
	/** Without `how` it answers `forward`, and does nothing, where there is a choice that git's own setting (`merge.ff`) does not make. */
	gitMerge(branch: string, repoRoot?: string, how?: GitMergeHow): Promise<GitMergeResult>;
	/** The commits of another local branch whose change is not here, the newest first. */
	gitCommitsToPick(branch: string, repoRoot?: string): Promise<(TicketGitCommit & { brought?: true })[]>;
	/** Brings one commit over to the branch that is checked out (cherry-pick). */
	gitCherryPick(sha: string, repoRoot?: string): Promise<GitMergeResult>;
	/** Takes back what one commit did, and leaves that staged to be looked at and committed. */
	gitRevert(sha: string, repoRoot?: string): Promise<GitMergeResult>;
	/** Names a commit, the last one when none is given, with a message when there is one; takes such a name away; sends it to a remote. */
	gitCreateTag(tag: string, sha?: string, repoRoot?: string, message?: string): Promise<GitActionResult>;
	gitDeleteTag(tag: string, repoRoot?: string): Promise<GitActionResult>;
	gitPushTag(tag: string, remote?: string, repoRoot?: string): Promise<GitRemoteResult>;
	/** Gives up a merge that is not finished, or a commit that is being brought over or taken back. */
	gitMergeAbort(repoRoot?: string): Promise<GitActionResult>;
	/** The remotes the repository knows, by name. */
	gitRemotes(repoRoot?: string): Promise<string[]>;
	/** Fetches, pulls or pushes the branch that is checked out, with the user's own git and sign-in (ADR 0022). Never forced. */
	gitRemote(step: RemoteStep, options?: RemoteOptions, repoRoot?: string): Promise<GitRemoteResult>;
	/** The last commit, and whether a remote has it already. Null before the first. */
	gitLastCommit(repoRoot?: string): Promise<LastCommit | null>;
	/** Makes the last commit (`sha`) again with what is staged and this message; refused once a remote has it. */
	gitAmend(message: string, sha: string, repoRoot?: string): Promise<string>;
	/** Takes the last commit (`sha`) back, with what it held left staged, and gives its message; refused once a remote has it. */
	gitUndoCommit(sha: string, repoRoot?: string): Promise<string>;
	/** Puts files into the next commit as they are now; takes them out of it again. Refused where one of them is another repository's than the one that is named. */
	gitStage(paths: string[], repoRoot?: string): Promise<void>;
	gitUnstage(paths: string[], repoRoot?: string): Promise<void>;
	/** Puts chosen lines of a file's changes into the next commit, or takes them out of it. The file in the folder stays as it is (ADR 0087). */
	gitStageParts(path: string, parts: StageParts, repoRoot?: string): Promise<void>;
	/** Commits what is staged. Says what git said of it, in a line. */
	gitCommit(message: string, repoRoot?: string): Promise<string>;
	/** A commit's whole message. */
	gitCommitMessage(sha: string, repoRoot?: string): Promise<string>;
	/**
	 * Lets a file's changes that are not staged go: a followed file goes back to what git has of it, and a file git
	 * does not follow goes to the trash. The file as it was is kept in its local history first.
	 */
	gitDiscard(path: string, repoRoot?: string): Promise<void>;
	/** Settles a file in conflict with one side of it, whole, and stages it. A text as it was is kept in its local history first. */
	gitTakeSide(path: string, side: "current" | "incoming", repoRoot?: string): Promise<void>;
	/** The two sides of a file in conflict, and which of them the folder holds. Null when it is not in conflict. */
	gitSides(path: string, repoRoot?: string): Promise<GitSides | null>;
	/** A picture's bytes, for showing it: its kind ("image/png") and the bytes in base64. */
	image(path: string): Promise<{ type: string; base64: string }>;
	/** Saves a binary picture (base64 payload) inside the workspace (e.g. clipboard paste or drag-and-drop into Markdown). */
	writeImage(path: string, base64: string): Promise<{ path: string; size: number }>;
	/** Copies a file, or a folder and everything in it, to a path nothing is at yet. */
	copy(from: string, to: string): Promise<void>;
	/** The files copied last in the system's file manager, or here. Null where the system cannot be asked. */
	filesOnClipboard(): Promise<{ path: string; kind: "file" | "dir" }[] | null>;
	/** Puts files of the workspace on the system's clipboard, for its file manager to paste a copy of: what is then read back from there, or null when it could not. */
	filesToClipboard(paths: string[]): Promise<string[] | null>;
	/** Copies one of `filesOnClipboard` into the workspace, to a path nothing is at yet. */
	copyFromClipboard(from: string, to: string): Promise<void>;
	trash(path: string): Promise<void>;
	search(query: string, options: SearchOptions): Promise<SearchHit[]>;
	/**
	 * The same search, saying also whether it ran out of time before every file was read: `hits` is then only what
	 * was found in the files it got to, and is not to be replaced from as if it were all of them.
	 *
	 * `open` is given by the Search panel, which replaces from what is listed. It holds the open files with unsaved
	 * changes, as they are in the editor: each is searched in place of the file of its name on disk, here and under
	 * the same time budget (searched in the window, a regular expression that takes minutes over a line froze it).
	 * Given, even empty, the answer has `marks` too: for each file something was found in, a mark of its text as it
	 * was searched (`textMark`), for a replace to be held to (`asSearched`).
	 */
	searchScan(query: string, options: SearchOptions, open?: OpenText[]): Promise<SearchScan>;
	/**
	 * Replaces every match in the files named, on disk, each as it is written now. Says how many in each; a file
	 * that could not be written is left as it was and says why. Each file as it was is kept in local history.
	 * With `options.asSearched`, a file whose text is no longer the one that was searched is left as it is, and
	 * comes back as `changed`.
	 */
	replace(
		query: string,
		replacement: string,
		options: SearchOptions,
		paths: string[],
	): Promise<{ path: string; count: number; skippedProtected?: number; invalidJson?: boolean; error?: string; changed?: boolean }[]>;
	history(path: string): Promise<Snapshot[]>;
	snapshot(path: string, id: string): Promise<string>;
	/** Storage statistics for local history (current file when `path` is given, plus workspace totals). */
	historyStats(path?: string): Promise<HistoryStats>;
	/** Creates (or promotes) a pinned manual checkpoint of a file's current text with an optional label. */
	historyCheckpoint(path: string, text?: string, label?: string): Promise<Snapshot | null>;
	/** Updates a snapshot's label and/or pinned state. */
	historyLabel(path: string, id: string, label: string | null, pinned?: boolean): Promise<boolean>;
	/** Deletes a single local history snapshot for `path`. */
	historyDelete(path: string, id: string): Promise<boolean>;
	/** Clears local history for `path` (or the whole workspace when `path` is omitted); keeps pinned checkpoints by default. */
	historyClear(path?: string, keepPinned?: boolean): Promise<number>;
	/** The open folder's project settings (defaults when it has no project.toml). */
	project(): Promise<Project>;
	/** Writes project.toml, README.md and AGENTS.md where missing; returns what it created, relative to the root. */
	setupProject(): Promise<string[]>;
	/** What "Set up project" would create, without creating it. */
	setupPreview(): Promise<string[]>;
	/** Takes back the last "Set up project": removes what it wrote and nobody has changed since. */
	setupUndo(): Promise<{ removed: string[]; kept: string[] }>;
	/**
	 * How many open files have edits that are not on disk. With any, the app does not close its window at once: it
	 * has the view keep their text first (`closeRequested`), which takes a moment and asks nothing (ADR 0042).
	 */
	unsavedChanged(count: number): Promise<void>;
	/**
	 * Whether a view is open that may hold text still being typed (a table's open cell, a field of a plan step).
	 * Such text is in no document yet, so no count of unsaved files has it: the app then goes to the view before its
	 * window closes, and the view puts the text in its document and keeps it.
	 */
	typingChanged(held: boolean): Promise<void>;
	/** The colour of the window's tray, for the next start: the window is there before the page is (ADR 0136). */
	windowColour(tray: string): Promise<void>;
	/** Closes the app whatever is unsaved: its text has been kept, or the user has just said what to do with it. */
	closeWindow(): Promise<void>;
	/**
	 * Keeps the text of documents that is not on disk, and forgets what was kept for the paths in `drop`: those
	 * saved since, discarded, or closed (ADR 0042). `root` is the folder the documents belong to: the open one, or
	 * one that was open in this run, since what is typed while another folder is being opened still belongs to the
	 * folder being left. Done when all of it is written; fails when a text could not be. With `IN_SETTINGS` as `root`
	 * it is what is typed in Settings and Customizations, which belongs to no folder and is kept with none open too.
	 */
	unsavedKeep(root: string, keep: KeptText[], drop: string[]): Promise<void>;
	/** The unsaved text kept for the open folder, to be shown again as it was left; with `IN_SETTINGS`, what was typed there. */
	unsavedKept(from?: typeof IN_SETTINGS): Promise<KeptText[]>;
	/**
	 * Keeps which files are open in a workspace, beside its unsaved text and as soon as it changes, so that a crash does
	 * not bring back the tabs of some minutes before (ADR 0132). `key` is the workspace file, or the first folder.
	 */
	tabsKeep(key: string, tabs: string): Promise<void>;
	/** What `tabsKeep` was last given for this workspace; null where it was given nothing. */
	tabsKept(key: string): Promise<string | null>;
	/** README.md, AGENTS.md and project.toml, then the Markdown and plans in the project's docs and plans folders. */
	docs(options?: { templatesFolder?: string }): Promise<DocFile[]>;
	/** Folders whose doc listing exceeded the deterministic cap, with exact total file counts. */
	docsTruncated(): Promise<{ folder: string; limit: number; total: number }[]>;
	/** Cached workspace Markdown audit: unused attachments (configured + ticket bundles), open tasks, broken #anchors, table rule, YAML & code-citation issues. */
	docAudit(attachmentsFolder?: string, options?: { templatesFolder?: string; dirtyBuffers?: Record<string, string> }): Promise<DocAuditResult>;
	/** Opens a workspace file with the operating system's default application (validated inside workspace root). */
	openExternal(path: string): Promise<void>;
	/** Reveals/highlights a workspace file in the operating system's file manager (validated inside workspace root). */
	revealInFileManager(path: string): Promise<void>;
	/** Writes an OpenXML `.docx` document rendered from Markdown inside the workspace (embedding images, Mermaid PNGs, hyperlinks, footnotes & metadata). */
	exportDocx(request: {
		path: string;
		title: string;
		subtitle?: string;
		markdown: string;
		baseDir?: string;
		meta?: Record<string, string>;
		mermaidPngs?: Record<string, string>;
		attachmentsFolder?: string;
		docsFolder?: string;
		rasterizedImages?: Record<string, string>;
		toc?: boolean;
		headerFooter?: boolean;
		/** The person's yes to replacing a file outside the open folders. */
		replace?: boolean;
	}): Promise<{ path: string; bytes: number }>;
	/** Asks with the system's dialog for a document to import. Null when none was chosen, and in a browser, which has none. */
	pickDocToImport(): Promise<string | null>;
	/** Imports a `.docx`, `.html`, or `.md` document into the workspace as Markdown (extracting embedded images). */
	importDocFile(request: {
		sourcePath?: string;
		destDir: string;
		attachmentsDir?: string;
		onConflict?: "prompt" | "overwrite" | "copy";
	}): Promise<{
		path: string;
		images: string[];
		kind: "docx" | "html" | "md";
		warnings?: string[];
		conflict?: boolean;
		existingPath?: string;
		sourcePath?: string;
	} | null>;
	/** Converts uploaded/dropped `.docx` base64 bytes into Markdown + extracted images inside the workspace. */
	importDocxBytes(request: {
		fileName: string;
		base64: string;
		destDir: string;
		attachmentsDir?: string;
		onConflict?: "prompt" | "overwrite" | "copy";
	}): Promise<{
		path: string;
		images: string[];
		warnings?: string[];
		conflict?: boolean;
		existingPath?: string;
	}>;
	/** Every file of the project with its size and a checksum, for the file manifest. */
	manifest(): Promise<ManifestFile[]>;
	/**
	 * The files of the tests or the code folder as they lie, from that folder, with "/" between their parts: what
	 * its catalog lists. Null where the folder is not one to catalogue: it is not there, it is the project's own
	 * folder, or it holds more files than a catalog lists.
	 */
	catalogFiles(area: "tests" | "code"): Promise<string[] | null>;
	/** The first thing that keeps a text from being TOML, and where (from 1); null when it reads. */
	tomlProblem(text: string): Promise<{ message: string; line: number; column: number } | null>;
	/** What the language server's strict check says of an SSL text; null when it gave no answer. */
	strictFindings(text: string): Promise<StrictFinding[] | null>;
	/** Every function of SSL with its parameters, in one line, from the language server; null when it gave none. */
	sslFunctions(): Promise<string | null>;
	/** Formats a non-SSL document (SQL, JavaScript, TypeScript, HTML, CSS, XML/XFD, JSON, YAML, Markdown). */
	formatDocument(request: FormatDocumentRequest): Promise<FormatDocumentResult>;
	/** The links in the workspace's Markdown documents that lead to this file, or into this folder. */
	linksTo(path: string): Promise<LinkTo[]>;
	/** Nested Git repository folders at or transitively beneath `path` inside the workspace, from a bounded scan; `truncated` when the scan stopped early (F-12, ADR 0009 trash warnings). */
	nestedRepos(path: string): Promise<{ repos: string[]; truncated: boolean }>;
	/** The links by name ([[name]]) in the workspace's Markdown documents, as they stand on disk. */
	namesIn(): Promise<NameIn[]>;
	/** `problems`: a settings file that is there and does not read as settings, by its path and the place that is wrong; none of it is used. */
	settings(folderRoot?: string): Promise<{ effective: Settings; user: Partial<Settings>; workspace: Partial<Settings>; folder?: Partial<Settings>; problems?: string[] }>;
	saveSettings(scope: SettingsScope, patch: SettingsPatch, folderRoot?: string): Promise<Settings>;
	/** Reads the raw JSON text of User, Workspace, or Folder settings for the Settings (JSON) view. */
	settingsFile(scope: SettingsScope, folderRoot?: string): Promise<{ path: string; text: string; exists: boolean; inWorkspace: boolean; readOnly?: boolean }>;
	/** Validates and atomically writes raw JSON text for User, Workspace, or Folder settings. */
	saveSettingsFile(scope: SettingsScope, text: string, folderRoot?: string): Promise<{ effective: Settings; strippedUserOnly: string[] }>;
	/** Discovers Instructions, Skills, Custom Agents, Prompt Files, and MCP Servers across Workspace and User scopes (ADR 0053). */
	customizations(): Promise<AgentCustomizationsSnapshot>;
	/** Reads a customization file inside an allowed workspace or user customization directory. */
	customizationRead(path: string): Promise<{ path: string; text: string; scope: CustomizationScope }>;
	/** Atomically writes edits to a customization file inside an allowed customization directory. */
	customizationSave(path: string, text: string): Promise<void>;
	/** Creates a new Skill, Custom Agent, Instruction Rule, or Prompt File from a starter template. */
	customizationCreate(request: CreateCustomizationRequest): Promise<{ path: string }>;
	/** Duplicates or promotes a customization (including skill references/scripts) to targetScope (ADR 0057). */
	customizationDuplicate(path: string, targetScope: CustomizationScope, newName?: string): Promise<{ path: string }>;
	/** Lists sibling reference/script files inside a skill bundle directory (ADR 0057). */
	customizationSkillAssets(skillPath: string): Promise<SkillBundleAsset[]>;
	/** Reads a bounded UTF-8 text asset inside a skill's `references/` or `scripts/` folder (ADR 0057). */
	customizationReadAsset(assetPath: string): Promise<{ path: string; text: string }>;
	/** Deletes a customization file (or skill folder when deleting a SKILL.md) inside an allowed directory. */
	customizationDelete(path: string): Promise<boolean>;
	/** Installs curated SSL Studio Starter Pack skills, agents, commands, and rules into User or Workspace opencode storage (ADR 0058). */
	customizationInstallStarterPack(scope: CustomizationScope, options?: { overwrite?: boolean; ids?: string[] }): Promise<StarterPackInstallResult>;
	/** Creates or updates an MCP server entry in User or Workspace `mcp.json`. */
	mcpSave(scope: CustomizationScope, server: McpServerConfig): Promise<void>;
	/** Picks (or accepts) a local `ssl-mcp-server` checkout and configures `ssl-reference` in User `mcp.json` (ADR 0058). */
	mcpSetupSslServer(dirPath?: string): Promise<SslMcpSetupResult>;
	/** Deletes an MCP server entry from User or Workspace `mcp.json`. */
	mcpDelete(scope: CustomizationScope, id: string): Promise<boolean>;
	/** Explicitly trusts or revokes trust for a workspace MCP server's SHA-256 fingerprint in User config. */
	mcpSetTrust(id: string, fingerprint: string, trusted: boolean): Promise<void>;
	themes(): Promise<ThemeFile[]>;
	/** Asks for a VS Code theme file and keeps a copy; null when cancelled. */
	importTheme(): Promise<ThemeFile | null>;
	/**
	 * A ticket export chosen with the system's own file dialog, from anywhere on the machine: its path and its text.
	 * Null when nothing was chosen, and where there is no such dialog (a browser tab).
	 */
	pickExport(): Promise<{ path: string; text: string } | null>;
	/** A ticket export's text by a path the person named, which may be outside the workspace: where a download lands. */
	readExport(path: string): Promise<string>;
	/** One JSON-RPC message for the language server, unframed. */
	lspSend(message: string): Promise<void>;
	lspRestart(): Promise<void>;
	lspState(): Promise<LspState>;
	/** Agent calls, forwarded to the active AgentRuntime adapter (src/bun/agent.ts). */
	agent(method: string, args: unknown[]): Promise<unknown>;
	/** Per-workspace SQLite Agent thread storage (ADR 0052). Optional `expectedRoot` guards against cross-workspace writes. */
	agentThreadsList(expectedRoot?: string): Promise<AgentThreadSummary[]>;
	agentThreadLoad(id: string, expectedRoot?: string): Promise<AgentThreadRecord | null>;
	agentThreadSave(thread: AgentThreadRecord, expectedRoot?: string): Promise<void>;
	agentThreadPin(id: string, pinned: boolean, expectedRoot?: string): Promise<boolean>;
	agentThreadDelete(id: string, expectedRoot?: string): Promise<boolean>;
	agentThreadsClear(keepPinned?: boolean, expectedRoot?: string): Promise<number>;
	agentThreadsImportLegacy(threads: AgentThreadRecord[], expectedRoot?: string): Promise<number>;
	/** Integrated Terminal: detected host shell profiles (bash, zsh, PowerShell, cmd, etc.). */
	terminalProfiles(): Promise<TerminalProfile[]>;
	/** Integrated Terminal: currently tracked terminal instances in this backend. */
	terminalList(): Promise<TerminalInfo[]>;
	/** Integrated Terminal: spawns a new shell PTY in the active workspace root. */
	terminalCreate(request?: TerminalCreateRequest): Promise<TerminalInfo>;
	/** Integrated Terminal: writes keystrokes / paste bytes into a running terminal. */
	terminalWrite(id: string, data: string): Promise<void>;
	/** Integrated Terminal: updates PTY columns and rows (TIOCSWINSZ / SIGWINCH). */
	terminalResize(id: string, cols: number, rows: number): Promise<void>;
	/** Integrated Terminal: terminates and removes a terminal instance. */
	terminalKill(id: string): Promise<void>;
	/** Debugger & Data Source Runner (ADR 0055). */
	debugState(): Promise<DebugSessionState>;
	debugHealth(backend: DebugBackendKind, authSecret?: string): Promise<DebugHealthResult>;
	debugLaunch(request: DebugLaunchRequest): Promise<DebugSessionState>;
	debugStop(): Promise<void>;
	debugContinue(): Promise<void>;
	debugPause(): Promise<void>;
	debugStepOver(): Promise<void>;
	debugStepInto(): Promise<void>;
	debugStepOut(): Promise<void>;
	debugStepBack(): Promise<void>;
	debugReplayJump(stepIndex: number): Promise<void>;
	debugSetBreakpoints(path: string, breakpoints: DebugBreakpoint[]): Promise<DebugBreakpoint[]>;
	debugScopes(frameId: number): Promise<DebugScope[]>;
	debugVariables(variablesReference: number): Promise<DebugVariable[]>;
	debugEvaluate(expression: string, frameId?: number, context?: "watch" | "repl" | "hover"): Promise<DebugEvaluateResult>;
	debugPersistedLoad(expectedRoot?: string): Promise<DebugPersistedState>;
	debugPersistedSave(next: DebugPersistedState, expectedRoot?: string): Promise<void>;
	/** Self-test mode (SSL_STUDIO_SELFTEST=<report path>): the UI reports, then the app quits. */
	selftestDone(report: object): Promise<void>;
	/** Writes the self-test's report as it stands and stays open: the close check is read from outside while it runs. */
	selftestNote(report: object): Promise<void>;
	/** Copies text with the app's clipboard; false when the host has none (the UI falls back). */
	clipboard(text: string): Promise<boolean>;
	/** What was copied last, with a page's HTML when asked for it; null when the host may not read it (the UI asks the browser). */
	clipboardHeld(withHtml: boolean): Promise<{ plain: string; html: string } | null>;
	/** Names the app's own window as the page is named; nothing in the browser host, whose tab reads the page's. */
	windowTitle(text: string): Promise<void>;
}

/**
 * Of a path that came, went or got another name, and is no file: whether a folder stands there now, and one with scripts in it.
 * Where none does, it may have been one. Nothing that was in it is there any more, and that is told of by nothing else.
 */
export type FolderMoved = { here: boolean; scripts: boolean };

export type BackendEvents = {
	lsp: string;
	lspState: LspState;
	fileChanged: { path: string; folder?: FolderMoved };
	/** This folder of the project is gone, or another one stands in its place: what is in it now is told of by this alone. */
	folderReplaced: { path: string };
	/** Of these folders the system does not tell every change (`Workspace.unwatched`): of none, once they are watched again. */
	unwatched: { folders: Unwatched[] };
	agent: { type: string; data: unknown };
	/**
	 * The window was asked to close while files had unsaved edits, or while a view may hold text still being typed:
	 * the view puts that text in its document, has what is unsaved kept (`unsavedKeep`), and closes the app. It
	 * asks what to do only where the text could not be kept (ADR 0042).
	 */
	closeRequested: Record<string, never>;
	/**
	 * Something the backend has to say to the person that no call's answer carries (a save that worked, whose copy
	 * for local history did not): the view shows it as a notice, and an error is kept in Output.
	 */
	notice: { kind: "info" | "error"; text: string };
	/** Structured backend log line routed to a specific VS Code-style Output channel. */
	output: { channel: OutputChannelId; level?: OutputLevel; text: string };
	/** Streamed output bytes from an integrated Terminal PTY. */
	terminalData: { id: string; data: string };
	/** Emitted when an integrated Terminal's shell process exits. */
	terminalExit: { id: string; exitCode: number | null; signal?: string | null };
	/** Debugger session state transitions, output, SQL trace, Data Source results, and DB diffs (ADR 0055). */
	debug: DebugEvent;
	/** Emitted when workspace folders, primary designation, read-only flags, or workspace file change (ADR 0056). */
	workspaceChanged: { workspace: Workspace | null; reason?: "reset" | "mutation" };
	/** Emitted when settings or imported themes change so sibling browser tabs reload cleanly. */
	settingsChanged: { scope: SettingsScope; folderRoot?: string; kind: "settings" | "theme" };
	/** Emitted when customization files or MCP server config/trust change so sibling browser tabs refresh. */
	customizationsChanged: { scope?: "user" | "workspace" };
	/** Emitted to peer browser tabs when a Git mutation runs so sibling tabs refresh Source Control, gutter marks, and open buffers. */
	/** `outside`: git's own files have changed, by whatever ran it, a terminal or the app itself. */
	gitChanged: { outside?: boolean; repoRoot?: string; diskChanged?: boolean; path?: string };
	/** Emitted to peer browser tabs when a local history snapshot is written (save, replace, historyKeep) so sibling History panels stay synchronized. */
	historyChanged: { path: string };
	/** Emitted to peer browser tabs when per-workspace Agent SQLite threads are saved, pinned, deleted, cleared, or imported so sibling History panels stay synchronized. */
	agentThreadsChanged: { workspaceId: string; action: "save" | "pin" | "delete" | "clear" | "import"; threadId?: string };
};

export type AgentModel = {
	providerID: string;
	id: string;
	name: string;
	local: boolean;
	tools: boolean;
	variants: string[];
	/** How many tokens the model holds, when opencode says (ADR 0073). */
	context?: number;
};
export type AgentServerMode = "private" | "service" | "remote";
export type AgentStatus = {
	state: "off" | "starting" | "ready" | "failed";
	version?: string;
	message?: string;
	model?: string;
	serverMode?: AgentServerMode;
};
export type OpencodeServiceStatus = {
	available: boolean;
	version?: string;
	url?: string;
	pid?: number;
};
export type AgentRuntimeAgentInfo = {
	id: string;
	name: string;
	description?: string;
	mode: AgentMode;
	hidden: boolean;
	model?: string;
};
export type AgentRuntimeCommandInfo = {
	name: string;
	description?: string;
};
export type AgentPermissionPrompt = {
	id: string;
	sessionID: string;
	action: string;
	resources: string[];
	message?: string;
	allowAlways: boolean;
};
export type AgentFormField = {
	key: string;
	title: string;
	description?: string;
	type: string;
	options?: { value: string; label: string; description?: string }[];
	required?: boolean;
};
export type AgentFormPrompt = {
	id: string;
	sessionID: string;
	title: string;
	fields: AgentFormField[];
};
export type AgentReplyPart =
	| { type: "text"; text: string }
	| { type: "reasoning"; text: string }
	| { type: "tool-call"; tool: string; summary?: string };
export type AgentReply = {
	sessionID: string;
	text: string;
	reasoning?: string;
	outcome: "succeeded" | "failed" | "interrupted" | "timeout";
	/** `cached` is the part of the prompt a server took from its cache or put there. It is not in `input`. */
	tokens?: { input: number; output: number; cached?: number };
	cost?: number;
	error?: string;
	/** Tool name that triggered the unguarded-tools guard and aborted the session (Q5). */
	blocked?: string;
	parts?: AgentReplyPart[];
};
export type { AgentPermissionProfile };

export type AgentThreadTurnMeta = {
	ticket?: string;
	codePath?: string;
	/** The part of that file which went with the question, when it was not all of it. */
	codePart?: string;
	isCatalogPrompt?: boolean;
};

export type AgentThreadEntryRecord = {
	role: "user" | "agent" | "note";
	text: string;
	meta?: string;
	turn?: AgentThreadTurnMeta;
	tokensIn?: number;
	tokensOut?: number;
	cost?: number;
	createdAt?: number;
};

export type AgentThreadSummary = {
	id: string;
	title: string;
	updatedAt: number;
	createdAt?: number;
	entryCount: number;
	ticket?: string;
	model?: string;
	personaId?: string;
	pinned?: boolean;
};

export type AgentThreadRecord = {
	id: string;
	title: string;
	updatedAt: number;
	createdAt?: number;
	ticket?: string;
	model?: string;
	personaId?: string;
	pinned?: boolean;
	entries: AgentThreadEntryRecord[];
};

export type Call = { id: number; method: keyof BackendApi; args: unknown[] };
export type Reply = { id: number; result?: unknown; error?: string };
export type Push = { event: keyof BackendEvents; payload: unknown };

/**
 * The layout a folder first opens with. Made anew each time it is asked for: the view keeps its settings in the
 * very object it was given, so one that was handed out once is no longer the default.
 */
export const defaultLayout = (): Settings["layout"] => ({ left: true, right: false, bottom: true, leftWidth: 260, rightWidth: 360, bottomHeight: 200 });

export const DEFAULT_SETTINGS: Settings = {
	theme: "system",
	fontSize: 13,
	formatOnSave: false,
	indentOnType: false,
	minimap: true,
	regionColors: {},
	limits: { bytes: 50 * 1024, codeLines: 400, historyEntries: 3 },
	layout: defaultLayout(),
	ssl: {},
	stylePreset: "house",
	keys: {},
};
