// The BackendApi (src/shared/protocol.ts), whichever host carries it.
import type { FileClipboard } from "./fileClipboard";
import { openInSystemApp, revealPathInFileManager, systemPrefersDark } from "./system";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { existsSync, lstatSync, realpathSync, rmSync, statSync } from "node:fs";
import { IN_SETTINGS, type BackendApi, type BackendEvents, type GitActionResult, type HistoryStats, type Info, type KeptText, type LinkTo, type LspState, type NameIn, type SnapshotSource, type Workspace, type WorkspaceGitRepo } from "../shared/protocol";
import { linkFile, linkWritten, ownLinkEdits, withLinkFiles } from "../shared/docLinks";
import { pictureHabit } from "../shared/importedDocs";
import { htmlToMarkdown, openTags } from "../shared/htmlToMarkdown";
import { isWorkspaceFilePath, sameWorkspaceId } from "../shared/workspaceFile";
import { byPath } from "../shared/gitStatus";
import { hasControlChars, hasDotGitSegment, hasScratchSegment, isInside } from "../shared/paths";
import { redactSecrets } from "../shared/redact";
import { renameReplacing } from "./atomic";
import { markdownToDocx, parseDocxToMarkdown } from "./docx";
import { decode } from "./encoding";
import { copyNotKept, History, historyNotKept } from "./history";
import { LspProcess } from "./lsp";
import { catalogFilesOf, docAudit, docsTruncated, EXPORT_TYPES, fileManifest, linksTo, listDocs, namesIn, readExport, readProject, setupProject, tomlProblem, undoSetup } from "./project";
import { clearRecent, foldersKeptWith, keepFoldersWith, recent, removeRecent, SettingsStore, type KeptFolder } from "./settings";
import { CustomizationsStore } from "./customizations";
import { findLsp, findOpencode, sslFunctions, strictFindings } from "./tools";
import { dirs } from "./paths";
import { keepWindowColour } from "./window";
import { browse, leadsTo, newFolderOutside, places, thereAlready, writeOutside } from "./places";
import { foldersToHold, OpenFolders, openElsewhere, servedElsewhere } from "./openFolders";
import { Unsaved, unsavedElsewhere, UnsavedPathError, unsavedNotKept } from "./unsaved";
import { fileKey, foldsCase, isPathInsideRoot, relativeWithinRoot, resolveRealPath } from "./workspace";

function realOrResolved(p: string): string {
	const abs = resolve(p);
	try {
		return resolveRealPath(abs);
	} catch {
		return abs;
	}
}

function pathMatchesRoot(root: string, target: string): boolean {
	return isPathInsideRoot(root, target, true) || isPathInsideRoot(realOrResolved(root), realOrResolved(target), true);
}

/**
 * Fail-closed path validator for host-OS launchers (`openExternal`, `revealInFileManager`) and
 * terminal `cwd` (`terminalCreate`): requires an absolute, control-char-free path strictly inside
 * an open workspace root, rejecting `.git` metadata and `.ssl-studio` internal scratch directories
 * both lexically and through symlinks (C3-D1).
 */
function assertSafeWorkspaceHostPath(ws: WorkspaceCollection, rawPath: unknown, action: string): string {
	if (typeof rawPath !== "string" || !rawPath.trim()) {
		throw new Error(`Invalid path for ${action}.`);
	}
	if (hasControlChars(rawPath) || /[\u0080-\u009f]/.test(rawPath)) {
		throw new Error(`Invalid control characters in path for ${action}.`);
	}
	const absoluteOk =
		process.platform === "win32"
			? /^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(rawPath)
			: isAbsolute(rawPath);
	if (!absoluteOk) {
		throw new Error(`Path must be absolute for ${action}: ${rawPath}`);
	}
	const full = ws.assertNotGitMetadata(rawPath, action);
	let realFull = full;
	try {
		realFull = resolveRealPath(full, rawPath);
	} catch {
		// Fall back to lexical check when target does not yet exist.
	}
	for (const folder of ws.folders) {
		const caseInsensitive = process.platform === "win32" || foldsCase(folder.path);
		const lexRel = relativeWithinRoot(folder.path, full, caseInsensitive);
		if (lexRel && hasScratchSegment(lexRel)) {
			throw new Error(`cannot ${action} SSL Studio internal metadata (.ssl-studio)`);
		}
		const realRel = relativeWithinRoot(folder.realRoot, realFull, caseInsensitive);
		if (realRel && hasScratchSegment(realRel)) {
			throw new Error(`cannot ${action} SSL Studio internal metadata (.ssl-studio)`);
		}
	}
	return full;
}
import { WorkspaceCollection, type ManagedWorkspaceFolder } from "./workspaceCollection";
import { Git, nearestDotGit, scanOwnRepositories } from "./git";
import { Agent } from "./agent";
import { AgentThreadsStore } from "./agentThreads";
import { DebugManager } from "./debug";
import { DebugStateStore, emptyDebugPersistedState, sanitizePersistedDebugState } from "./debugStore";
import { formatDocument } from "./format";
import { TerminalManager } from "./terminal";

const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
const ALLOWED_IMPORT_EXTS = new Set([".docx", ".html", ".htm", ".md", ".markdown"]);
const IMPORT_TYPES = [...ALLOWED_IMPORT_EXTS].map((ending) => ending.slice(1)).join(",");
/** How many of a project's pages are looked at for how it keeps its pictures, those beside the new one first, and how large one may be. */
const [MOST_PAGES, LARGEST_PAGE] = [400, 512 * 1024];

type PicturePlace = { dir: string; link: (picture: string, page: string) => string };
/** Where the pictures of a document go that is brought into `destDir`, and how its text shows one (ADR 0124). `named`: the folder that the settings have for them. */
async function picturePlace(ws: WorkspaceCollection, destDir: string, named?: string): Promise<PicturePlace> {
	// A folder of the project that is open as one of its own as well is of the project all the same.
	const inProject = isInside(ws.root, destDir);
	const home = inProject ? ws.primary : ws.ownerOf(destDir);
	const slashes = (path: string) => path.split(sep).join("/");
	const isBeside = (path: string) => Number(relative(destDir, dirname(path)) === "");
	const docs = (inProject && (await readProject(home.path)).docs) || "docs";
	// In a ticket the app writes links by name itself: how the project links is seen in its other pages.
	const tickets = join(home.path, docs, "tickets");
	const isPage = (path: string) => /\.(?:md|markdown)$/i.test(path) && (isInside(tickets, destDir) || !isInside(tickets, path));
	const pages: { path: string; text: string }[] = [];
	const found = [...home.files.files()].filter(isPage).sort((a, b) => isBeside(b) - isBeside(a));
	for (const path of found.slice(0, MOST_PAGES)) {
		const file = Bun.file(path);
		if (file.size <= LARGEST_PAGE) pages.push({ path: slashes(path), text: await file.text().catch(() => "") });
	}
	const habit = await pictureHabit(pages, slashes(destDir), slashes(home.path), () => new Promise((done) => setImmediate(done)));
	const dir = named || (habit.byName ? join(home.path, docs, "attachments") : resolve(habit.folder));
	return {
		dir: ws.assertWritable(dir),
		link: (picture, page) => (habit.byName ? `![[${basename(picture)}]]` : `![](${linkWritten(slashes(relative(dirname(page), picture)))})`),
	};
}
const WIN32_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[. ]|$)/i;
const WIN32_ILLEGAL_SEGMENT_RE = /[:*?"<>|]/;

function truncateUtf8Bytes(s: string, maxBytes: number): string {
	if (Buffer.byteLength(s, "utf8") <= maxBytes) return s;
	let out = "";
	let used = 0;
	for (const ch of s) {
		const b = Buffer.byteLength(ch, "utf8");
		if (used + b > maxBytes) break;
		out += ch;
		used += b;
	}
	return out;
}

/**
 * Sanitizes an imported document or image stem across all 3 OSes and Obsidian wikilinks:
 * strips control chars, path/wikilink delimiters (`[`, `]`, `|`), leading/trailing dots & spaces,
 * caps UTF-8 byte length well below `NAME_MAX`, and neutralizes Win32 reserved device names (C3-D8).
 */
function sanitizeImportStem(raw: string, fallback = "imported", maxBytes = 120): string {
	let stem = raw
		.replace(/[\x00-\x1f\x7f]/g, "")
		.replace(/[\\/:*?"<>|\[\]]+/g, "-")
		.replace(/^[.\s]+|[.\s]+$/g, "");
	stem = truncateUtf8Bytes(stem, maxBytes).replace(/^[.\s]+|[.\s]+$/g, "");
	if (!stem) stem = fallback;
	if (WIN32_RESERVED_NAME_RE.test(stem)) stem = `_${stem}`;
	return stem;
}

function assertSafeExportSegment(segment: string): void {
	if (
		!segment ||
		segment === "." ||
		segment === ".." ||
		/[\x00-\x1f\x7f]/.test(segment) ||
		WIN32_ILLEGAL_SEGMENT_RE.test(segment) ||
		WIN32_RESERVED_NAME_RE.test(segment) ||
		/[. ]$/.test(segment) ||
		Buffer.byteLength(segment, "utf8") > 255
	) {
		throw new Error(`Invalid export filename: ${segment.slice(0, 80)}`);
	}
}

function assertSafeExportFilename(rawPath: string): void {
	if (!rawPath || /[\\/]$/.test(rawPath)) {
		throw new Error("Invalid export filename.");
	}
	const parts = rawPath.split(/[\\/]/);
	const base = parts[parts.length - 1] ?? "";
	assertSafeExportSegment(base);
}
/**
 * How long the view has to answer a close that unsaved text stands in the way of, in milliseconds. It answers in
 * a few (it has the text kept, and closes the app): one that has not by now will not.
 */
export const VIEW_ANSWERS_WITHIN = 2000;

/** Parses `SSL_STUDIO_OPENCODE` as a JSON string array when it starts with `[` (supporting spaces in paths), falling back to space-splitting. */
export function parseOpencodeCommandEnv(raw: string | undefined): string[] | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (trimmed.startsWith("[")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => typeof item === "string" && item.length > 0)) {
				return parsed;
			}
		} catch {
			// Fall back to space-delimited parsing when not valid JSON.
		}
	}
	return trimmed.split(/\s+/);
}

function pathTaken(p: string): boolean {
	try {
		lstatSync(p);
		return true;
	} catch {
		return false;
	}
}

function decodeBase64Capped(base64: string, maxBytes: number, label: string): Uint8Array {
	const raw = base64 ?? "";
	const maxB64 = Math.ceil((maxBytes * 4) / 3) + 4;
	if (raw.length > maxB64 * 2) {
		throw new Error(`${label} is too large to import (maximum is 20 MB).`);
	}
	const compact = /\s/.test(raw) ? raw.replace(/\s+/g, "") : raw;
	const pad = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
	const estimated = Math.floor((compact.length * 3) / 4) - pad;
	if (estimated > maxBytes) {
		throw new Error(`${label} is too large to import (maximum is 20 MB).`);
	}
	const bytes = Uint8Array.from(Buffer.from(compact, "base64"));
	if (bytes.byteLength > maxBytes) {
		throw new Error(`${label} is too large to import (maximum is 20 MB).`);
	}
	return bytes;
}

export type Host = {
	emit<K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]): void;
	/** A native folder or file dialog; null when cancelled or unavailable. */
	pick(kind: "folder" | "file", types?: string): Promise<string | null>;
	trash(path: string): Promise<void>;
	clipboard?(text: string): void;
	/** The text on the system's clipboard, null when there is none on it. Absent in the browser host. */
	clipboardText?(): string | null;
	/** The files on the system's clipboard. Absent in the browser host, whose pages are given no way to it. */
	files?: FileClipboard;
	/** Names the window as the page does: what the title bar, the taskbar and Alt+Tab show. Absent in the browser host. */
	title?(text: string): void;
	/** For the self-test: the longest a title held this process up, and the window's title where it can be asked. */
	titleNow?(): { longestMs: number; shown?: string };
	/** Opens a new independent app window (Electrobun); absent or false in browser host. */
	newWindow?(target?: string): Promise<boolean> | boolean;
	/** Brings this window in front of the others. Absent in the browser host, whose tab the system will not bring. */
	toFront?(): void;
	/** Lets another window's program come to the front, which Windows allows only by leave of the one that is there. */
	letFront?(): void;
	/** When true (or when kind === "browser"), restrict readExport and importDocFile sourcePath to the open workspace. */
	restrictPaths?: boolean;
	isWebHost?: boolean;
	/**
	 * Shared web host only: sends an event to every connected tab EXCEPT the one whose RPC is running now
	 * (peer sync without self-echo). Plain `emit` always reaches every tab, so watcher callbacks that inherit an
	 * RPC's async context are never misread as that tab's own mutation (C3-3b).
	 */
	emitPeer?<K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]): void;
	app: string;
	kind: "app" | "browser";
	quit(): void;
};

type Opened = { collection: WorkspaceCollection; missingFolders?: string[] };

/** What is opened when the app is given a folder, several, or a workspace file. */
function collectionFor(target: string | string[]): Opened | Promise<Opened> {
	const paths = Array.isArray(target) ? target.map((t) => t.trim()).filter(Boolean) : [target];
	if (!paths.length) throw new Error("No folder or workspace path provided.");
	if (isWorkspaceFilePath(paths[0]!)) return WorkspaceCollection.fromWorkspaceFile(paths[0]!);
	return { collection: paths.length === 1 ? WorkspaceCollection.fromFolder(paths[0]!) : WorkspaceCollection.fromFolders(paths.map((path) => ({ path }))) };
}

/**
 * Whether a window that has one of these folders open was brought to the front, so that no new one is opened for them.
 * False when there is none, when it does not answer, or when there is no such folder: the new window then says so.
 */
export async function broughtToFront(target: string | string[], letFront: () => void): Promise<boolean> {
	const look = new OpenFolders();
	try {
		const { collection } = await collectionFor(target);
		const folders = foldersToHold(collection.folders, collection.root);
		collection.close();
		const elsewhere = look.hold(folders);
		if (!elsewhere) return false;
		letFront();
		return await look.ask(elsewhere);
	} catch {
		return false;
	} finally {
		look.keepOnly([]);
	}
}

export function createBackend(host: Host, initial?: string | string[]) {
	let workspace: WorkspaceCollection | null = null;
	const histories = new Map<string, History>();
	const gitByRoot = new Map<string, Git>();
	let agentThreads: AgentThreadsStore | null = null;
	let debugStore: DebugStateStore | null = null;
	let projectSchemaFolder = "schema";
	let lsp: LspProcess | null = null;
	let lspRestartSeq = 0;
	let info: Info | null = null;
	let infoSeq = 0;
	let lspState: LspState = { state: "stopped" };
	let openSeq = 0;
	let debugLaunchSeq = 0;
	let closing = false;
	let disposed = false;

	const restricted = () => host.kind === "browser" || Boolean(host.restrictPaths) || Boolean(host.isWebHost);

	const emitLspState = (state: LspState) => {
		if (state.state === "starting" && lspState.state === "starting") return;
		lspState = state;
		host.emit("lspState", state);
	};
	const settings = new SettingsStore({
		primaryRoot: () => workspace?.root ?? null,
		workspaceFile: () => workspace?.workspaceFile ?? null,
		isReadOnly: (p) => (workspace ? workspace.isReadOnly(p) : false),
		isInsideWorkspace: (p) => Boolean(workspace?.isInside(p)),
		hasFolder: (r) => Boolean(workspace?.findFolderByRoot(r)),
		readWorkspaceFileSettings: async () => (workspace ? workspace.readWorkspaceFileSettings() : { held: {} }),
		saveWorkspaceFileSettings: async (next) => {
			if (!workspace) throw new Error("no workspace open");
			await workspace.saveWorkspaceFileSettings(next);
		},
	});
	const customizations = new CustomizationsStore(
		() => workspace?.root ?? null,
		undefined,
		(p) => (workspace ? workspace.isReadOnly(p) : false),
		(dir) => (workspace ? workspace.holdsRoot(dir) : false),
	);
	// SSL_STUDIO_OPENCODE replaces the opencode command (tests use test/fake-opencode.ts).
	const command = parseOpencodeCommandEnv(process.env.SSL_STUDIO_OPENCODE);
	const agent = new Agent(
		(type, data) => {
			if (!disposed) host.emit("agent", { type, data });
		},
		() => workspace?.root ?? null,
		command,
		(line) => {
			if (!disposed) host.emit("output", { channel: "agent", text: redactSecrets(line) });
		},
	);
	const debug = new DebugManager(
		(event) => {
			if (!disposed) host.emit("debug", event);
		},
		() => {
			const ws = workspace;
			if (!ws) return null;
			return {
				root: ws.root,
				roots: ws.roots,
				inside: (p) => ws.inside(p),
				relativeToOwner: (p) => {
					const owner = ws.findOwner(p);
					return owner ? relative(owner.path, p) : relative(ws.root, p);
				},
				ownerRootOf: (p) => ws.findOwner(p)?.path,
				schemaFolder: projectSchemaFolder,
			};
		},
		(line, level) => {
			if (!disposed) host.emit("output", { channel: "studio", level, text: `[Debug] ${redactSecrets(line)}` });
		},
	);
	let agentConfigChain: Promise<void> = Promise.resolve();
	const syncAgentConfig = (): Promise<void> => {
		if (disposed) return Promise.resolve();
		const run = agentConfigChain.then(async () => {
			if (disposed) return;
			const { effective, user } = await settings.load();
			if (disposed) return;
			const confirmedModels = typeof user.agentModel === "string" && user.agentModel.trim() ? [user.agentModel.trim()] : [];
			const opencodeOverlay = customizations.buildOpencodeOverlay();
			agent.configure({
				serverConfig: effective.agentServerConfig,
				serverUrl: effective.agentServerUrl,
				useBackgroundService: effective.agentUseBackgroundService,
				model: effective.agentModel,
				reasoningVariant: effective.agentReasoningVariant,
				ownModels: effective.agentOwnModels,
				confirmedModels,
				mcpServers: opencodeOverlay.mcpServers,
				opencodeOverlay,
			});
			debug.configure({
				serverUrl: effective.debugServerUrl,
				serverAuthMode: effective.debugServerAuthMode,
				adapterCommand: effective.debugAdapterCommand,
				adapterArgs: effective.debugAdapterArgs,
				defaultBackend: effective.debugDefaultBackend,
			});
			const wsRoot = workspace?.root;
			if (wsRoot) {
				const proj = await readProject(wsRoot).catch(() => null);
				if (!disposed && workspace?.root === wsRoot) {
					projectSchemaFolder = proj?.schema || "schema";
				}
			}
		});
		agentConfigChain = run.catch(() => {});
		return run;
	};

	type FilesOfRepository = { folder: ManagedWorkspaceFolder; git: Git; paths: string[] };
	/**
	 * The files that a step of git's is for, by the folder whose repository has them. A step names its repository
	 * (`resolveRepoTarget`, `resolveGitForPath`) or its files, and nothing is ever done in another repository than the one that
	 * is named: files of one within it are refused all together here, whether that one is open or not.
	 */
	const byRepository = async (files: readonly { folder: ManagedWorkspaceFolder; git: Git; full: string }[], unstage = false): Promise<FilesOfRepository[]> => {
		const grouped = new Map<string, FilesOfRepository>();
		for (const { folder, git, full } of files) {
			const key = fileKey(folder.path);
			if (!grouped.has(key)) grouped.set(key, { folder, git, paths: [] });
			grouped.get(key)!.paths.push(full);
		}
		for (const { git, paths } of grouped.values()) {
			const other = await git.repositoryWith(paths, unstage);
			if (other) throw new Error(`“${basename(other.path)}” is in “${basename(other.folder)}”, a repository of its own${need().findFolderByRoot(other.folder) ? "" : " that is not open in this project"}. Nothing was done.`);
		}
		return [...grouped.values()];
	};
	/** A file is written over by git, or goes: its text as it was is kept in its local history first. */
	const writtenOver = async (path: string, repoRoot: string | undefined, what: string, step: (git: Git, full: string, followed: boolean, guard: () => void) => Promise<void>): Promise<void> => {
		const ws = need();
		const full = ws.assertWritable(path, "discard");
		rejectRoot(ws, full, "discard");
		const { folder: owner, git: g } = await resolveGitForPath(ws, full, repoRoot);
		await byRepository([{ folder: owner, git: g, full }]);
		const blocker = await findReadOnlyBlockerForRepo(ws, g, owner);
		if (blocker) throw new Error(readOnlyRepoMessage(blocker, what));
		await ws.alone(
			full,
			async () => {
				assertStillOpen(ws, owner);
				ws.assertWritable(full, "discard");
				rejectRoot(ws, full, "discard");
				const blockerInside = await findReadOnlyBlockerForRepo(ws, g, owner);
				if (blockerInside) throw new Error(readOnlyRepoMessage(blockerInside, what));
				const followed = await g.follows(full);
				let text: string | null = null;
				try {
					const now = await ws.read(full);
					if (!now.binary) text = now.text;
				} catch (e: any) {
					if (followed && e?.code !== "ENOENT") throw new Error(copyNotKept(basename(full), String(e?.message ?? e)));
				}
				assertStillOpen(ws, owner);
				ws.assertWritable(full, "discard");
				let keptSnapshot = false;
				if (text !== null) {
					await historyFor(ws, full)
						.keep(full, text, undefined, "discard")
						.then(() => {
							keptSnapshot = true;
						})
						.catch((e: any) => {
							if (followed) throw new Error(copyNotKept(basename(full), String(e?.message ?? e)));
						});
				}
				try {
					await step(g, full, followed, () => assertRepoMutableSync(ws, g, owner, what));
				} catch (discardErr) {
					if (keptSnapshot) emitPeerHistoryChanged(ws, full);
					throw discardErr;
				}
				emitPeerFileChanged(ws, full);
				emitPeerGitChanged(ws, { repoRoot: owner.path, diskChanged: true, path: full });
				if (keptSnapshot) emitPeerHistoryChanged(ws, full);
			},
			"discard",
		);
	};

	const need = () => {
		if (disposed || !workspace || workspace.closed) throw new Error("no workspace open");
		return workspace;
	};
	/** What was exported outside the open folders since the app was started: only that may be opened from its notice. */
	const handedOut = new Set<string>();
	/** A path outside the open folders that something may be written to. A browser tab writes nowhere but in them. */
	const outside = async (path: string): Promise<string> => {
		if (restricted()) throw new Error(`outside the workspace: ${path}`);
		if (!isAbsolute(path)) throw new Error(`${path} is not a whole path.`);
		const full = resolve(path);
		if (workspace?.findOwner(full)) throw new Error(`${path} is inside an open folder.`);
		// A link out there may lead in here, past what an open folder does not allow.
		const real = await leadsTo(full);
		const here = workspace?.nameHere(real);
		if (here) throw new Error(`${path} leads into an open folder, to ${here}. Save it there by that name.`);
		if (hasDotGitSegment(full) || hasDotGitSegment(real)) throw new Error("Nothing is written into Git's own folder (.git).");
		return full;
	};
	const rejectRoot = (ws: WorkspaceCollection, full: string, action: string) => {
		if (ws.holdsRoot(full)) {
			throw new Error(`cannot ${action} a workspace root folder`);
		}
	};
	/** Broadcasts file/tree mutations to peer browser tabs in shared web-host mode (suppressed for originating tab in web.ts). */
	const emitPeerFileChanged = (ws: WorkspaceCollection, ...paths: string[]) => {
		if (disposed || workspace !== ws || ws.closed || !host.emitPeer) return;
		for (const p of paths) host.emitPeer("fileChanged", { path: p });
	};
	/** Broadcasts Git mutations to peer browser tabs in shared web-host mode so sibling tabs refresh Source Control, gutter marks, and open buffers (C3-3). */
	const emitPeerGitChanged = (ws: WorkspaceCollection, payload: BackendEvents["gitChanged"]) => {
		if (disposed || workspace !== ws || ws.closed || !host.emitPeer) return;
		host.emitPeer("gitChanged", payload);
	};
	/** Broadcasts local history snapshot writes to peer browser tabs so sibling History timelines stay synchronized (C3-D3). */
	const emitPeerHistoryChanged = (ws: WorkspaceCollection, ...paths: string[]) => {
		if (disposed || workspace !== ws || ws.closed || !host.emitPeer) return;
		for (const p of paths) host.emitPeer("historyChanged", { path: p });
	};
	/** Broadcasts Agent SQLite thread mutations to peer browser tabs so sibling History lists stay synchronized (C3-11). */
	const emitPeerAgentThreadsChanged = (
		ws: WorkspaceCollection,
		store: AgentThreadsStore,
		action: BackendEvents["agentThreadsChanged"]["action"],
		threadId?: string,
	) => {
		if (disposed || workspace !== ws || ws.closed || agentThreads !== store || !host.emitPeer) return;
		host.emitPeer("agentThreadsChanged", { workspaceId: store.workspaceId, action, ...(threadId ? { threadId } : {}) });
	};
	class GitMutationGuardError extends Error {}
	/** Before each step in a folder, also in the middle of one: another window may have taken the folder out of the project. */
	const assertStillOpen = (ws: WorkspaceCollection, folder: ManagedWorkspaceFolder): void => {
		if (disposed || workspace !== ws || ws.closed) throw new GitMutationGuardError("Workspace closed or changed.");
		if (!ws.findFolderByRoot(folder.path)) throw new GitMutationGuardError(`“${folder.name}” is not in this project any more.`);
	};
	let selftestWriteSeq = 0;
	let selftestQuitTimer: ReturnType<typeof setTimeout> | undefined;
	const writeSelftestReport = async (path: string, report: object) => {
		const tmp = `${path}.tmp-${process.pid}-${++selftestWriteSeq}`;
		try {
			await Bun.write(tmp, JSON.stringify(report, null, 2) + "\n");
			await renameReplacing(tmp, path);
		} catch (err) {
			try {
				rmSync(tmp, { force: true });
			} catch {
				// Best-effort cleanup of staging file.
			}
			throw err;
		}
	};
	/** A window's title must hold nothing up, and be there in the end: on a busy Mac that may take a minute. */
	const titleChecked = async (report: Record<string, unknown>) => {
		let now = host.titleNow?.();
		if (!now) return;
		for (let i = 0; i < 450 && now?.shown !== undefined && now.shown !== report.title; i++) {
			await Bun.sleep(200);
			now = host.titleNow?.();
		}
		report.windowTitle = now;
		if (now && (now.longestMs > 2000 || (now.shown !== undefined && now.shown !== report.title))) report.ok = false;
	};
	const terminals = new TerminalManager({
		onData: (id, data) => {
			if (!disposed) host.emit("terminalData", { id, data });
		},
		onExit: (id, exitCode, signal) => {
			if (!disposed) host.emit("terminalExit", { id, exitCode, signal });
		},
	});
	const quarantinedHistoryDbs = new Set<string>();
	const onHistoryQuarantine = (quarantinePath: string, reason: string) => {
		if (quarantinedHistoryDbs.has(quarantinePath)) return;
		quarantinedHistoryDbs.add(quarantinePath);
		console.error(`Local history database was corrupt and moved to ${quarantinePath}: ${reason}`);
		if (!disposed) {
			host.emit("notice", {
				kind: "error",
				text: `Local history database was corrupted and reset. A copy was preserved at ${quarantinePath}.`,
			});
		}
	};
	const createHistoryStore = (folderPath: string) => new History(folderPath, undefined, { onQuarantine: onHistoryQuarantine });
	const quarantinedAgentDbs = new Set<string>();
	const onAgentThreadsQuarantine = (quarantinePath: string, reason: string) => {
		if (quarantinedAgentDbs.has(quarantinePath)) return;
		quarantinedAgentDbs.add(quarantinePath);
		console.error(`Agent thread history database was corrupt and moved to ${quarantinePath}: ${reason}`);
		if (!disposed) {
			host.emit("notice", {
				kind: "error",
				text: `Agent conversation history database was corrupted and reset. A copy was preserved at ${quarantinePath}.`,
			});
		}
	};
	const createAgentThreadsStore = (folderRoot: string, workspaceId: string) =>
		new AgentThreadsStore(folderRoot, undefined, { workspaceId, onQuarantine: onAgentThreadsQuarantine });
	const closedHistory = (folderPath: string): History => {
		const h = createHistoryStore(folderPath);
		h.close();
		return h;
	};
	const historyFor = (ws: WorkspaceCollection, pathOrRoot: string): History => {
		const owner = ws.findOwner(pathOrRoot) ?? ws.findFolderByRoot(pathOrRoot);
		if (!owner || disposed || workspace !== ws || ws.closed) return closedHistory(owner?.path ?? pathOrRoot);
		const key = fileKey(owner.realRoot);
		let hist = histories.get(key);
		if (!hist) {
			hist = createHistoryStore(owner.path);
			histories.set(key, hist);
		}
		return hist;
	};
	const gitForFolder = (ws: WorkspaceCollection, folder: ManagedWorkspaceFolder): Git | null => {
		if (disposed || workspace !== ws) return null;
		const key = fileKey(folder.path);
		let g = gitByRoot.get(key);
		if (!g) {
			g = new Git(folder.path);
			g.astray = () => folder.files.astray;
			gitByRoot.set(key, g);
		}
		return g;
	};
	const requireGitForFolder = (ws: WorkspaceCollection, folder: ManagedWorkspaceFolder): Git => {
		const g = gitForFolder(ws, folder);
		if (!g) throw new Error("Workspace closed or changed.");
		return g;
	};
	const closeAllHistories = () => {
		for (const h of histories.values()) h.close();
		histories.clear();
	};
	const disposeAllGit = () => {
		for (const g of gitByRoot.values()) g.dispose();
		gitByRoot.clear();
	};
	const reconcileFolderMaps = (ws: WorkspaceCollection) => {
		const activeHistoryKeys = new Set(ws.folders.map((f) => fileKey(f.realRoot)));
		const activeGitKeys = new Set(ws.folders.map((f) => fileKey(f.path)));
		for (const [key, h] of histories) {
			if (!activeHistoryKeys.has(key)) {
				h.close();
				histories.delete(key);
			}
		}
		for (const [key, g] of gitByRoot) {
			if (!activeGitKeys.has(key)) {
				g.dispose();
				gitByRoot.delete(key);
			}
		}
		for (const folder of ws.folders) {
			const key = fileKey(folder.realRoot);
			if (!histories.has(key)) histories.set(key, createHistoryStore(folder.path));
		}
	};
	const resolveRepoTarget = async (repoRoot?: string): Promise<{ ws: WorkspaceCollection; folder: ManagedWorkspaceFolder; git: Git }> => {
		const ws = need();
		if (!repoRoot) {
			const primary = ws.primary;
			return { ws, folder: primary, git: requireGitForFolder(ws, primary) };
		}
		const direct = ws.findFolderByRoot(repoRoot);
		if (direct) return { ws, folder: direct, git: requireGitForFolder(ws, direct) };
		const targetKey = fileKey(resolve(repoRoot));
		const targetRealKey = fileKey(realPathBestEffort(repoRoot));
		for (const folder of [...ws.folders]) {
			if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
			if (!ws.findFolderByRoot(folder.path)) continue;
			const g = requireGitForFolder(ws, folder);
			let top: string | null = null;
			try {
				top = await g.repository();
			} catch {
				// Isolate broken or live-removed folders so remaining healthy folders still resolve (C3-P2-1).
				if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
				continue;
			}
			if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
			if (!ws.findFolderByRoot(folder.path)) continue;
			if (top && (fileKey(top) === targetKey || fileKey(realPathBestEffort(top)) === targetRealKey)) {
				return { ws, folder, git: g };
			}
		}
		// Also where it lies in a folder that is open: the repository of that one is another, and nobody has named it.
		throw new Error(`“${basename(repoRoot)}” is not in this project any more. Nothing was done.`);
	};
	/** A step that changes which commit the folder stands on: not in a read-only folder, and the other windows hear of it. */
	const changeBranches = async <R extends GitActionResult & { conflict?: boolean }>(repoRoot: string | undefined, what: string, step: (git: Git, guard: () => void) => Promise<R>, locked = false): Promise<GitActionResult & Partial<R>> => {
		if (disposed || !workspace || workspace.closed) return { ok: false, message: "No workspace open." } as GitActionResult & Partial<R>;
		const { ws, folder, git } = await resolveRepoTarget(repoRoot);
		const blocker = locked ? undefined : await findReadOnlyBlockerForRepo(ws, git, folder);
		if (blocker) return { ok: false, message: readOnlyRepoMessage(blocker, what) } as GitActionResult & Partial<R>;
		try {
			const res = await step(git, () => (locked ? assertStillOpen(ws, folder) : assertRepoMutableSync(ws, git, folder, what)));
			if (res.ok || res.conflict) emitPeerGitChanged(ws, { repoRoot: folder.path, diskChanged: true });
			return res;
		} catch (e: any) {
			if (e instanceof GitMutationGuardError) return { ok: false, message: e.message } as GitActionResult & Partial<R>;
			throw e;
		}
	};

	const realPathBestEffort = (p: string): string => {
		try {
			return realpathSync.native(p);
		} catch {
			return resolve(p);
		}
	};
	const findReadOnlyBlockerForRepo = async (
		ws: WorkspaceCollection,
		targetGit: Git,
		targetFolder: ManagedWorkspaceFolder,
	): Promise<ManagedWorkspaceFolder | null> => {
		assertStillOpen(ws, targetFolder);
		const enclosing = ws.readOnlyOwner(targetFolder.path);
		if (enclosing) return enclosing;
		const top = await targetGit.repository();
		assertStillOpen(ws, targetFolder);
		const realTop = top ? realPathBestEffort(top) : null;
		if (top) {
			const topBlocker = ws.readOnlyOwner(top);
			if (topBlocker) return topBlocker;
		}
		const topKey = realTop ? fileKey(realTop) : null;
		const sharedRoots: string[] = [targetFolder.realRoot];
		if (realTop) sharedRoots.push(realTop);
		if (topKey) {
			for (const sibling of [...ws.folders]) {
				if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
				if (sibling === targetFolder || !ws.findFolderByRoot(sibling.path)) continue;
				const sg = requireGitForFolder(ws, sibling);
				let siblingTop: string | null = null;
				try {
					siblingTop = await sg.repository();
				} catch {
					// Broken or live-removed sibling must not break healthy repos; fall back to realRoot `.git` lookup
					// so a read-only sibling genuinely sharing `topKey` still fails closed (C3-P2-1).
					if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
					if (!ws.findFolderByRoot(sibling.path)) continue;
					siblingTop = nearestDotGit(sibling.realRoot);
				}
				if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
				if (!ws.findFolderByRoot(sibling.path)) continue;
				if (siblingTop && fileKey(realPathBestEffort(siblingTop)) === topKey) {
					if (sibling.readOnly) return sibling;
					sharedRoots.push(sibling.realRoot);
				}
			}
		}
		for (const other of ws.folders) {
			if (!other.readOnly) continue;
			if (sharedRoots.some((r) => isPathInsideRoot(r, other.realRoot, false))) return other;
		}
		return null;
	};
	const findReadOnlyBlockerForRepoSync = (
		ws: WorkspaceCollection,
		targetGit: Git,
		targetFolder: ManagedWorkspaceFolder,
	): ManagedWorkspaceFolder | null => {
		const enclosing = ws.readOnlyOwner(targetFolder.path);
		if (enclosing) return enclosing;
		const top = targetGit.peekTop() ?? nearestDotGit(targetFolder.realRoot);
		const realTop = top ? realPathBestEffort(top) : null;
		if (top) {
			const topBlocker = ws.readOnlyOwner(top);
			if (topBlocker) return topBlocker;
		}
		const topKey = realTop ? fileKey(realTop) : null;
		const sharedRoots: string[] = [targetFolder.realRoot];
		if (realTop) sharedRoots.push(realTop);
		if (topKey) {
			for (const sibling of ws.folders) {
				if (sibling === targetFolder) continue;
				const siblingTop = gitByRoot.get(fileKey(sibling.path))?.peekTop() ?? nearestDotGit(sibling.realRoot);
				if (siblingTop && fileKey(realPathBestEffort(siblingTop)) === topKey) {
					if (sibling.readOnly) return sibling;
					sharedRoots.push(sibling.realRoot);
				}
			}
		}
		for (const other of ws.folders) {
			if (!other.readOnly) continue;
			if (sharedRoots.some((r) => isPathInsideRoot(r, other.realRoot, false))) return other;
		}
		return null;
	};
	const assertRepoMutableSync = (
		ws: WorkspaceCollection,
		targetGit: Git,
		targetFolder: ManagedWorkspaceFolder,
		action: string,
	): void => {
		assertStillOpen(ws, targetFolder);
		const blocker = findReadOnlyBlockerForRepoSync(ws, targetGit, targetFolder);
		if (blocker) throw new GitMutationGuardError(readOnlyRepoMessage(blocker, action));
	};
	const readOnlyRepoMessage = (blocker: ManagedWorkspaceFolder, action: string) =>
		`"${blocker.name}" is marked read-only. Unlock the folder to ${action}.`;
	/**
	 * The folder of a file and its git; of a file that was renamed (a staged `from`) also above the folders that are open, in the
	 * repository around them. A step on a row names the repository in whose list the row stands, by a folder of it
	 * (`repoRoot`), and it is that one's: a folder within may be open as well, and have a repository of its own that follows
	 * the file too. Where none is named it is the innermost folder's.
	 */
	const resolveGitForPath = async (
		ws: WorkspaceCollection,
		path: string,
		repoRoot?: string,
	): Promise<{ folder: ManagedWorkspaceFolder; git: Git; full: string }> => {
		const has = (folder: ManagedWorkspaceFolder): string | undefined => {
			try {
				return folder.files.inside(path);
			} catch {
				return undefined;
			}
		};
		const named = repoRoot ? await resolveRepoTarget(repoRoot) : undefined;
		const here = named && has(named.folder);
		if (here) return { folder: named.folder, git: named.git, full: here };
		if (named) {
			// Several folders of the project may lie in one repository, and its list has the files of all of them.
			const top = await named.git.repository();
			for (const folder of [...ws.folders]) {
				const full = has(folder);
				if (!full || !top) continue;
				const git = requireGitForFolder(ws, folder);
				if ((await git.repository(true).catch(() => null)) === top) return { folder, git, full };
			}
		}
		const owner = named ? null : ws.findOwner(path);
		if (owner) {
			return { folder: owner, git: requireGitForFolder(ws, owner), full: owner.files.inside(path) };
		}
		for (const folder of [...ws.folders]) {
			if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
			if (!ws.findFolderByRoot(folder.path)) continue;
			const g = requireGitForFolder(ws, folder);
			let matched = false;
			try {
				if (named && (await g.repository()) !== (await named.git.repository())) continue;
				matched = await g.isStagedRenameSource(path);
			} catch {
				// Broken or live-removed folder must not abort rename-source lookup across remaining folders (C3-P2-1).
				if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
				continue;
			}
			if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
			if (!ws.findFolderByRoot(folder.path)) continue;
			if (matched) {
				return { folder, git: g, full: await g.insideRepo(path) };
			}
		}
		throw new Error(`outside the workspace: ${path}`);
	};
	const matchesExpectedWorkspace = (expectedRoot?: string): boolean => {
		if (!expectedRoot) return true;
		if (!workspace) return false;
		if (sameWorkspaceId(expectedRoot, workspace.id) || fileKey(expectedRoot) === fileKey(workspace.id)) return true;
		// When a `.ssl-workspace` file is open it owns a separate SQLite DB; never match stale plain-folder Primary root RPCs (C2-05).
		if (workspace.workspaceFile) return false;
		return sameWorkspaceId(expectedRoot, workspace.root) || fileKey(expectedRoot) === fileKey(workspace.root);
	};
	/** What keeping local history last failed with, so that it is said once and not at every save; null while it works. */
	let historyFailed: string | null = null;
	/**
	 * Local history of a file that has just been written. The file is on disk by then, and that is what the save
	 * answers: where the snapshot could not be kept (the history folder full, or not to be written), the save was
	 * reported as failed with the file written, and its tab stayed unsaved. The failure goes to the log, and to the
	 * person as a notice: with the log alone nobody at the window knew that the copies a discard or a look at the
	 * History panel counts on were not being made. Once for a cause, and again when it comes back after history was
	 * kept in between.
	 */
	const keepWritten = async (hist: History, full: string, text: string, source: SnapshotSource = "save") => {
		if (disposed) return;
		try {
			// A snapshot that was written shows the folder takes them again. One that was passed over (the same text as
			// the last, a text too large to keep) wrote nothing, and shows nothing.
			if (await hist.record(full, text, undefined, source)) historyFailed = null;
		} catch (e: any) {
			if (disposed) return;
			const why = String(e?.code ?? e?.message ?? e);
			if (why !== historyFailed) {
				console.error(`Local history is not being kept (${full} was saved, its snapshot was not): ${e?.message ?? e}`);
				host.emit("notice", { kind: "error", text: historyNotKept(hist.base, basename(full), String(e?.message ?? e)) });
			}
			historyFailed = why;
		}
	};
	/** How many open files have edits that are not on disk, as the view last said. */
	let unsaved = 0;
	/**
	 * Whether a view is open that may hold text still being typed, as the view last said (a table's open cell, a
	 * field of a plan step). That text is in no document until the view puts it there, so the count above is 0 for
	 * it: the window closed at once on that count, and the text went with it, unasked.
	 */
	let typing = false;
	/** When the view was sent a close that unsaved text stood in the way of, and has said nothing since; 0 otherwise. */
	let askedToClose = 0;
	/** The unsaved text kept for each folder while it is not open (ADR 0042). */
	const kept = new Unsaved(join(dirs.state, host.kind === "browser" ? "unsaved-browser" : "unsaved"));
	/** The folders open in this window, which no other window of the app opens as well (ADR 0072). The browser's are apart, as its unsaved text is. */
	const own = host.kind === "browser" ? new OpenFolders(undefined, join(dirs.state, "open-browser")) : new OpenFolders(() => host.toFront?.());
	/** Holds the folders this workspace is written in, and no others. Held anew where an opening that ran beside this one let go of them. */
	function holdOnly(ws: WorkspaceCollection | null) {
		const folders = ws ? foldersToHold(ws.folders, ws.root) : [];
		own.keepOnly(folders);
		own.hold(folders);
	}
	/** Brings the window that has this folder to the front, and says so. */
	async function goElsewhere(folder: string): Promise<void> {
		host.letFront?.();
		const came = host.kind !== "browser" && (await own.ask(folder));
		const text = host.kind === "browser" ? servedElsewhere(folder) : openElsewhere(folder, came);
		// With no window to go to, the reason stays on screen until it is read.
		if (!disposed) host.emit("notice", { kind: came ? "info" : "error", text });
	}
	/** Has these folders for this window too. False when another window has one: that window is brought to the front, and it is said. */
	async function haveOwn(folders: readonly string[]): Promise<boolean> {
		const elsewhere = own.hold(folders);
		if (elsewhere) await goElsewhere(elsewhere);
		return !elsewhere;
	}
	/** Open workspaces and their folder roots seen in this run: unsaved text is kept for these and no arbitrary caller-named folder. */
	const MAX_HISTORY_ROOTS_PER_WS = 64;
	const wasOpenRoots = new Map<string, { primary: string; roots: string[] }>();
	const recordWasOpen = (col: WorkspaceCollection) => {
		// Preserve historical roots previously seen under this workspace ID (e.g. [A, B] -> [A, C] or removing B)
		// so in-flight `unsavedKeep` flushes for removed folders still route cleanly instead of throwing UnsavedPathError (C3-4).
		const mergeEntry = (existing: { primary: string; roots: string[] } | undefined): { primary: string; roots: string[] } => {
			const merged = [...col.roots];
			const seen = new Set(merged.map((r) => fileKey(r)));
			if (existing) {
				for (const r of existing.roots) {
					const k = fileKey(r);
					if (!seen.has(k) && merged.length < MAX_HISTORY_ROOTS_PER_WS) {
						seen.add(k);
						merged.push(r);
					}
				}
			}
			return { primary: col.primary.path, roots: merged };
		};
		const idEntry = mergeEntry(wasOpenRoots.get(col.id) ?? wasOpenRoots.get(fileKey(col.id)));
		wasOpenRoots.set(col.id, idEntry);
		wasOpenRoots.set(fileKey(col.id), idEntry);
		for (const r of idEntry.roots) {
			const prevR = wasOpenRoots.get(r) ?? wasOpenRoots.get(fileKey(r)) ?? wasOpenRoots.get(fileKey(realOrResolved(r)));
			const rEntry = prevR && prevR !== idEntry ? mergeEntry(prevR) : idEntry;
			wasOpenRoots.set(r, rEntry);
			wasOpenRoots.set(fileKey(r), rEntry);
			wasOpenRoots.set(fileKey(realOrResolved(r)), rEntry);
		}
	};
	const wasOpen = (root: unknown) =>
		typeof root === "string" && root ? (wasOpenRoots.get(root) ?? wasOpenRoots.get(fileKey(root)) ?? wasOpenRoots.get(fileKey(realOrResolved(root)))) : undefined;
	/**
	 * What keeping unsaved text last failed with; null while it works. While it fails, the window is not let go
	 * over a view that does not answer, and the person is told once for a cause, not at every key.
	 */
	let keepFailed: string | null = null;

	async function loadInfo(): Promise<Info> {
		const seq = ++infoSeq;
		const { effective } = await settings.load();
		const [lspStatus, opencode, systemDark] = await Promise.all([
			findLsp(effective.lspPath),
			findOpencode(effective.agentServerUrl, command),
			systemPrefersDark(),
		]);
		const next: Info = { systemDark, app: host.app, lsp: lspStatus, opencode, host: host.kind, selftest: Boolean(process.env.SSL_STUDIO_SELFTEST), selftestCycle: Boolean(process.env.SSL_STUDIO_SELFTEST_CYCLE), selftestClose: Boolean(process.env.SSL_STUDIO_SELFTEST_CLOSE) };
		if (!disposed && seq === infoSeq) info = next;
		return next;
	}

	async function activateWorkspace(
		nextWs: WorkspaceCollection,
		opts: { missingFolders?: string[]; emitChanged?: boolean; withKept?: boolean } = {},
	): Promise<Workspace | null> {
		// Asked first of all: refused, this window stays with the folder it has. Not waited for when it is free, so
		// that the folder is this window's from the moment it is opened.
		const elsewhere = disposed ? null : own.hold(foldersToHold(nextWs.folders, nextWs.root));
		if (elsewhere) {
			nextWs.close();
			await goElsewhere(elsewhere);
			return null;
		}
		if (disposed) {
			nextWs.close();
			throw new Error("backend is disposed");
		}
		const nextAgentThreads = createAgentThreadsStore(nextWs.root, nextWs.id);
		const nextDebugStore = new DebugStateStore(nextWs.root, {
			workspaceId: nextWs.id,
			getRoots: () => workspace?.roots ?? [],
		});
		const seq = ++openSeq;
		debugLaunchSeq++;

		const prevWs = workspace;
		const prevAgentThreads = agentThreads;
		const prevDebugStore = debugStore;
		const prevLsp = lsp;
		const workspaceChanged = Boolean(prevWs && fileKey(prevWs.id) !== fileKey(nextWs.id));
		const primaryChanged = Boolean(prevWs && fileKey(prevWs.root) !== fileKey(nextWs.root));
		workspace = nextWs;
		closeAllHistories();
		disposeAllGit();
		reconcileFolderMaps(nextWs);
		agentThreads = nextAgentThreads;
		debugStore = nextDebugStore;
		projectSchemaFolder = "schema";
		recordWasOpen(nextWs);
		holdOnly(nextWs);
		lsp = null;
		const restartSeq = ++lspRestartSeq;
		prevWs?.close();
		prevAgentThreads?.close();
		prevDebugStore?.close();
		prevLsp?.stop();
		if (prevLsp || lspState.state !== "stopped") emitLspState({ state: "stopped" });
		// From here on it is on its way: it is only looked for first, which takes a second on a slow machine.
		emitLspState({ state: "starting" });
		if (prevWs) {
			terminals.disposeAll();
		}

		const isStale = () => disposed || seq !== openSeq;
		nextWs.watch((changed, folder) => {
			if (!isStale()) host.emit("fileChanged", { path: changed, ...(folder ? { folder } : {}) });
		}, () => {
			if (!isStale()) host.emit("gitChanged", { outside: true });
		}, () => {
			if (!isStale()) host.emit("unwatched", { folders: nextWs.unwatched });
		}, (folders) => {
			if (isStale()) return;
			// One that is a link may be another folder of the disk now, with a history and unsaved text of its own.
			reconcileFolderMaps(nextWs);
			holdOnly(nextWs);
			void haveOwn(foldersToHold(nextWs.folders, nextWs.root));
			// What is unsaved is kept with the new folder as well from here on: there is nothing to tell of at the next start.
			for (const { path } of nextWs.folders) void kept.leadsTo(path).catch(() => {});
			for (const path of folders) host.emit("folderReplaced", { path });
			// Told to forget the folder and to read it again, the language server forgets the open scripts in it, and while it reads
			// it renames in the files that it has read so far. One that starts knows all afterwards, and until then it refuses.
			void api.lspRestart().catch((e) => console.error(`The language server was not started anew for a folder that was replaced: ${e?.message ?? e}`));
		});

		const snapshot = nextWs.toWorkspace();
		if (opts.emitChanged !== false && !isStale()) {
			host.emit("workspaceChanged", { workspace: snapshot, reason: "reset" });
		}
		if (opts.missingFolders?.length && !isStale()) {
			host.emit("notice", {
				kind: "info",
				text: `Skipped missing workspace folder${opts.missingFolders.length === 1 ? "" : "s"}: ${opts.missingFolders.map((p) => basename(p)).join(", ")}.`,
			});
		}

		const cleanupOnStale = () => {
			if (workspace !== nextWs) nextWs.close();
			if (agentThreads !== nextAgentThreads) nextAgentThreads.close();
			if (debugStore !== nextDebugStore) nextDebugStore.close();
		};

		let startedLsp: LspProcess | null = null;
		try {
			await debug.workspaceChanged().catch((e) => console.error(`The debug session of the folder before was not ended: ${e?.message ?? e}`));
			if (isStale()) {
				cleanupOnStale();
				return snapshot;
			}
			await agent.workspaceChanged(workspaceChanged || primaryChanged).catch((e) => console.error(`The agent's sessions of the folder before were not ended: ${e?.message ?? e}`));
			if (!isStale()) {
				const proj = await readProject(nextWs.root).catch(() => null);
				if (!isStale() && proj?.schema) projectSchemaFolder = proj.schema;
				await syncAgentConfig().catch((e) => console.error(`The agent's settings for the opened folder were not refreshed: ${e?.message ?? e}`));
				const recentTarget = nextWs.workspaceFile ?? (nextWs.folders.length === 1 || opts.withKept ? nextWs.root : null);
				if (!isStale() && recentTarget) {
					await recent(recentTarget).catch((e) => console.error(`The list of recent folders was not written: ${e?.message ?? e}`));
				}
			}
			if (isStale()) {
				cleanupOnStale();
				return snapshot;
			}
			if (restartSeq === lspRestartSeq) {
				const { lsp: status } = await loadInfo().catch((e): Pick<Info, "lsp"> => ({ lsp: { ok: false, message: `The language server was not looked for: ${e?.message ?? e}` } }));
				if (isStale()) {
					cleanupOnStale();
					return snapshot;
				}
				if (restartSeq === lspRestartSeq) {
					if (status.ok && status.path) {
						const nextLsp = new LspProcess(
							status.path,
							(m) => {
								if (!isStale() && lsp === nextLsp) host.emit("lsp", m);
							},
							(s) => {
								if (!isStale() && lsp === nextLsp) emitLspState(s);
							},
							undefined,
							undefined,
							(rawLine) => {
								const line = redactSecrets(rawLine);
								if (!isStale() && lsp === nextLsp) host.emit("output", { channel: "lsp", text: line });
							},
						);
						startedLsp = nextLsp;
						lsp = nextLsp;
						nextLsp.start();
					} else {
						emitLspState({ state: "failed", message: status.message });
					}
				}
			}
			if (isStale()) {
				cleanupOnStale();
				startedLsp?.stop();
				return snapshot;
			}
			return nextWs.toWorkspace();
		} catch (e) {
			if (isStale()) {
				cleanupOnStale();
				startedLsp?.stop();
				throw e;
			}
			console.error(e);
			if (lsp === startedLsp) emitLspState({ state: "failed", message: `The language server was not started: ${(e as any)?.message ?? e}` });
			return nextWs.toWorkspace();
		}
	}

	/** Folders that were open with this one, and are another window's now or not to be reached: still kept with it, though they are not here. */
	let keptElsewhere: KeptFolder[] = [];

	/**
	 * A folder opened by itself comes with the folders that were added to it (ADR 0093). One that is gone is said once
	 * and no longer kept; one that another window has is left to that window, so that it is in nobody's way.
	 */
	function withFoldersKept(alone: WorkspaceCollection): { collection: WorkspaceCollection; elsewhere: string[]; missingFolders?: string[]; withKept?: boolean } {
		keptElsewhere = [];
		const kept = foldersKeptWith(alone.root);
		if (!kept.length) return { collection: alone, elsewhere: [] };
		const beside = kept.filter((each) => fileKey(each.path) !== fileKey(alone.root));
		const gone: KeptFolder[] = [];
		const there = beside.filter((each) => {
			try {
				if (statSync(each.path).isDirectory()) return true;
				gone.push(each);
			} catch (e: any) {
				// A drive that is not plugged in or a share that is away comes back: only a folder that is gone from where it was is.
				if (e?.code === "ENOENT" && existsSync(parse(each.path).root)) gone.push(each);
			}
			return false;
		});
		// The folder itself is asked for first: where it is open in another window, that one comes to the front.
		const others = own.hold([alone.root]) ? [] : there.filter((each) => !each.readOnly && own.hold([each.path]));
		const missing = beside.filter((each) => !there.includes(each));
		keptElsewhere = [...others, ...missing.filter((each) => !gone.includes(each))];
		const here = there.filter((each) => !others.includes(each));
		if (gone.length) void keepFolders(alone.root, kept.filter((each) => !gone.includes(each)));
		const told = { elsewhere: others.map((each) => each.name), missingFolders: missing.map((each) => each.path) };
		const whole = kept.filter((each) => here.includes(each) || !beside.includes(each));
		if (!whole.length) return { collection: alone, ...told };
		alone.close();
		return { collection: WorkspaceCollection.fromFolders(whole.map((each) => ({ ...each, primary: !beside.includes(each) }))), ...told, withKept: true };
	}

	const keepFolders = (root: string, folders: readonly KeptFolder[], before?: string) =>
		keepFoldersWith(root, folders, before).catch((e) => console.error(`The folders open with ${basename(root)} were not kept: ${e?.message ?? e}`));

	async function openTarget(target: string | string[]): Promise<Workspace | null> {
		if (disposed) throw new Error("backend is disposed");
		const opened = collectionFor(target);
		const { collection, missingFolders } = opened instanceof Promise ? await opened : opened;
		if (collection.workspaceFile || collection.folders.length > 1) {
			keptElsewhere = [];
			return activateWorkspace(collection, { missingFolders });
		}
		const { collection: whole, elsewhere, ...opts } = withFoldersKept(collection);
		const snapshot = await activateWorkspace(whole, opts);
		if (!snapshot) holdOnly(workspace);
		else if (elsewhere.length && !disposed && workspace === whole) host.emit("notice", { kind: "info", text: `${elsewhere.join(", ")} ${elsewhere.length === 1 ? "is" : "are"} open in another window and left out here.` });
		return snapshot;
	}

	/** Per-workspace FIFO queue serializing live folder mutations + `syncLiveMutation` so concurrent RPCs never interleave `prevId`/`prevPrimary`, DB migrations, or `workspaceChanged` emissions (C3-3). */
	const wsMutationTail = new WeakMap<WorkspaceCollection, Promise<unknown>>();
	const runWorkspaceMutation = <T>(ws: WorkspaceCollection, fn: () => Promise<T>): Promise<T> => {
		const prev = wsMutationTail.get(ws) ?? Promise.resolve();
		const next = prev.then(fn, fn);
		wsMutationTail.set(
			ws,
			next.then(
				() => undefined,
				() => undefined,
			),
		);
		return next;
	};

	async function syncLiveMutation(
		ws: WorkspaceCollection,
		opts: { primaryChanged?: boolean; prevPrimary?: string; idChanged?: boolean; restartLsp?: boolean; migrateDebugState?: boolean; migrateAgentThreads?: boolean; prunedFolder?: boolean },
	): Promise<Workspace> {
		if (disposed || workspace !== ws) return ws.toWorkspace();
		reconcileFolderMaps(ws);
		recordWasOpen(ws);
		holdOnly(ws);
		if (!ws.workspaceFile) {
			keptElsewhere = keptElsewhere.filter((each) => !ws.folders.some((folder) => fileKey(folder.path) === fileKey(each.path)));
			await keepFolders(ws.root, [...ws.folders, ...keptElsewhere], opts.prevPrimary);
			// The list of recent folders names a workspace that no file describes by its first folder.
			if (opts.primaryChanged) await recent(ws.root).catch((e) => console.error(`The list of recent folders was not written: ${e?.message ?? e}`));
			if (disposed || workspace !== ws) return ws.toWorkspace();
		}
		if (opts.idChanged) {
			const prevThreads = agentThreads;
			const nextThreads = createAgentThreadsStore(ws.root, ws.id);
			if (opts.migrateAgentThreads && prevThreads) {
				await prevThreads.migrateTo(nextThreads).catch((e) => console.error(`Agent threads were not migrated on workspace save: ${e?.message ?? e}`));
				if (disposed || workspace !== ws) {
					nextThreads.close();
					return ws.toWorkspace();
				}
			}
			if (agentThreads && agentThreads !== prevThreads) agentThreads.close();
			prevThreads?.close();
			agentThreads = nextThreads;
		}
		if (opts.primaryChanged) {
			if (opts.prevPrimary && fileKey(opts.prevPrimary) !== fileKey(ws.root)) {
				await kept.migrateUntitled(opts.prevPrimary, ws.root).catch((e) => console.error(`Untitled unsaved drafts were not migrated on Primary change: ${e?.message ?? e}`));
				if (disposed || workspace !== ws) return ws.toWorkspace();
			}
			projectSchemaFolder = "schema";
			const proj = await readProject(ws.root).catch(() => null);
			if (disposed || workspace !== ws) return ws.toWorkspace();
			if (proj?.schema) projectSchemaFolder = proj.schema;
			await agent.workspaceChanged(true).catch((e) => console.error(`The agent's sessions were not refreshed on Primary change: ${e?.message ?? e}`));
			if (disposed || workspace !== ws) return ws.toWorkspace();
			await syncAgentConfig().catch(() => {});
			if (disposed || workspace !== ws) return ws.toWorkspace();
		}
		if (opts.idChanged || opts.primaryChanged) {
			const prevStore = debugStore;
			const prevDebugState = opts.migrateDebugState && opts.idChanged && prevStore ? await prevStore.load().catch(() => null) : null;
			if (disposed || workspace !== ws) return ws.toWorkspace();
			if (debugStore && debugStore !== prevStore) debugStore.close();
			prevStore?.close();
			const nextStore = new DebugStateStore(ws.root, {
				workspaceId: ws.id,
				getRoots: () => workspace?.roots ?? [],
			});
			debugStore = nextStore;
			if (
				prevDebugState &&
				(prevDebugState.breakpoints.length > 0 ||
					prevDebugState.watches.length > 0 ||
					Object.keys(prevDebugState.recentParams).length > 0 ||
					prevDebugState.selectedFixtures !== null)
			) {
				const migrated = sanitizePersistedDebugState(prevDebugState, ws.roots);
				await nextStore.save(migrated, ws.id).catch(() => {});
				if (disposed || workspace !== ws) {
					if (debugStore === nextStore) debugStore = null;
					nextStore.close();
					return ws.toWorkspace();
				}
			}
		}
		if (opts.prunedFolder && !disposed && workspace === ws && debugStore) {
			const curStore = debugStore;
			await curStore.pruneToCurrentRoots().catch(() => {});
			if (disposed || workspace !== ws) {
				if (debugStore === curStore) debugStore = null;
				curStore.close();
				return ws.toWorkspace();
			}
		}
		const snap = ws.toWorkspace();
		if (disposed || workspace !== ws) return snap;
		host.emit("workspaceChanged", { workspace: snap, reason: "mutation" });
		if (opts.restartLsp && !disposed && workspace === ws) {
			await api.lspRestart();
		}
		return snap;
	}

	/** What was on the system's clipboard when it was last asked for: only that may be copied in. */
	let copiedOutside = new Set<string>();
	const api: BackendApi = {
		info: async () => info ?? loadInfo(),
		openFolder: async (path) => {
			const target = path ?? (await host.pick("folder"));
			return target ? openTarget(target) : null;
		},
		openWorkspace: async (path) => {
			const target = path ?? (await host.pick("file", "ssl-workspace,code-workspace"));
			return target ? openTarget(target) : null;
		},
		addWorkspaceFolder: async (path, options) => {
			if (disposed) throw new Error("backend is disposed");
			const startWs = workspace;
			const target = path ?? (await host.pick("folder"));
			if (!target || disposed || workspace !== startWs) return null;
			if (!startWs) {
				return activateWorkspace(WorkspaceCollection.fromFolder(target, options));
			}
			const ws = startWs;
			return runWorkspaceMutation(ws, async () => {
				if (disposed || workspace !== ws) return null;
				const prevId = ws.id;
				const prevPrimary = ws.root;
				if (!(options?.readOnly && !options.primary) && !(await haveOwn([target]))) return null;
				const { primaryChanged } = await ws.addFolder(target, options).catch((e) => {
					holdOnly(workspace);
					throw e;
				});
				return syncLiveMutation(ws, { primaryChanged, prevPrimary, idChanged: prevId !== ws.id, restartLsp: true, migrateDebugState: true });
			});
		},
		removeWorkspaceFolder: async (path) => {
			const ws = need();
			return runWorkspaceMutation(ws, async () => {
				if (disposed || workspace !== ws) return ws.toWorkspace();
				const prevId = ws.id;
				const prevPrimary = ws.root;
				// The first folder goes, and another takes its place and the documents that have no file yet.
				const next = ws.folders.filter((each) => fileKey(each.path) !== fileKey(path));
				if (next.length && next.length < ws.folders.length && !next.some((each) => each.primary) && !(await haveOwn([next[0]!.path]))) return ws.toWorkspace();
				const { primaryChanged } = await ws.removeFolder(path).catch((e) => {
					holdOnly(workspace);
					throw e;
				});
				if (!disposed && workspace === ws) await debug.pruneBreakpointsOutsideWorkspace();
				return syncLiveMutation(ws, { primaryChanged, prevPrimary, idChanged: prevId !== ws.id, restartLsp: true, migrateDebugState: true, prunedFolder: true });
			});
		},
		setWorkspaceFolderOptions: async (path, options) => {
			const ws = need();
			return runWorkspaceMutation(ws, async () => {
				if (disposed || workspace !== ws) return ws.toWorkspace();
				const prevId = ws.id;
				const prevPrimary = ws.root;
				// Made one to write in, or the first: from here on its unsaved text is kept by this window.
				if ((options?.readOnly === false || options?.primary) && !(await haveOwn([path]))) return ws.toWorkspace();
				const { primaryChanged } = await ws.setFolderOptions(path, options).catch((e) => {
					holdOnly(workspace);
					throw e;
				});
				return syncLiveMutation(ws, { primaryChanged, prevPrimary, idChanged: prevId !== ws.id, restartLsp: primaryChanged, migrateDebugState: true });
			});
		},
		reorderWorkspaceFolders: async (paths) => {
			const ws = need();
			return runWorkspaceMutation(ws, async () => {
				if (disposed || workspace !== ws) return ws.toWorkspace();
				await ws.reorderFolders(paths);
				return syncLiveMutation(ws, {});
			});
		},
		saveWorkspaceAs: async (dir, fileName) => {
			const ws = need();
			let targetPath: string;
			if (!dir) {
				const picked = await host.pick("folder");
				if (!picked || disposed || workspace !== ws) return null;
				const cleanName = (fileName?.trim() || `${ws.primary.name}.ssl-workspace`).replace(/[\\/]+/g, "-");
				const withExt = isWorkspaceFilePath(cleanName) ? cleanName : `${cleanName}.ssl-workspace`;
				targetPath = join(picked, withExt);
			} else if (!fileName && isWorkspaceFilePath(dir)) {
				targetPath = resolve(dir);
			} else {
				const rawName = (fileName?.trim() || `${ws.primary.name}.ssl-workspace`);
				if (/[\\/\0]/.test(rawName) || rawName === "." || rawName === "..") {
					throw new Error("Workspace file name cannot contain path separators.");
				}
				const withExt = isWorkspaceFilePath(rawName) ? rawName : `${rawName}.ssl-workspace`;
				targetPath = resolve(dir, withExt);
			}
			return runWorkspaceMutation(ws, async () => {
				if (disposed || workspace !== ws) return null;
				const checkTarget = () => {
					if (disposed || workspace !== ws) throw new Error("Workspace closed or changed.");
					if (restricted()) ws.assertWritable(targetPath, "save");
				};
				if (restricted()) {
					ws.assertWritable(targetPath, "save");
				} else if (ws.isInside(targetPath)) {
					ws.assertWritable(targetPath, "save");
				}
				const prevId = ws.id;
				const hadFile = Boolean(ws.workspaceFile);
				let committedSnap: Workspace | null = null;
				await ws.saveWorkspaceAs(targetPath, undefined, checkTarget, async (resolvedFile) => {
					if (disposed || workspace !== ws) return;
					await recent(resolvedFile).catch((e) => console.error(`The list of recent workspaces was not written: ${e?.message ?? e}`));
					// The file describes it from here on, and the folder by itself is the folder by itself again, locked if it was: but
					// for the folders that are not in the file, and where it was another file's all along.
					if (!hadFile) await keepFolders(ws.root, [...ws.folders.filter((each) => each.primary), ...keptElsewhere]);
					if (disposed || workspace !== ws) return;
					const idChanged = prevId !== resolvedFile;
					let nextStore: DebugStateStore | null = null;
					let nextThreads: AgentThreadsStore | null = null;
					const cleanup = () => {
						nextThreads?.close();
						nextThreads = null;
						nextStore?.close();
						nextStore = null;
					};
					try {
						if (idChanged) {
							const prevStore = debugStore;
							const prevDebugState = prevStore ? await prevStore.load().catch(() => null) : null;
							if (disposed || workspace !== ws) {
								cleanup();
								return;
							}
							nextStore = new DebugStateStore(ws.root, {
								workspaceId: resolvedFile,
								getRoots: () => workspace?.roots ?? [],
							});
							if (
								prevDebugState &&
								(prevDebugState.breakpoints.length > 0 ||
									prevDebugState.watches.length > 0 ||
									Object.keys(prevDebugState.recentParams).length > 0 ||
									prevDebugState.selectedFixtures !== null)
							) {
								const migrated = sanitizePersistedDebugState(prevDebugState, ws.roots);
								await nextStore.save(migrated, resolvedFile).catch(() => {});
								if (disposed || workspace !== ws) {
									cleanup();
									return;
								}
							}
							// Migrate Agent threads LAST (right before the synchronous commit turn) so every thread saved up to the final microtask is copied (C3-P9-01).
							const prevThreads = agentThreads;
							nextThreads = createAgentThreadsStore(ws.root, resolvedFile);
							if (prevThreads) {
								await prevThreads.migrateTo(nextThreads).catch((e) => console.error(`Agent threads were not migrated on workspace save: ${e?.message ?? e}`));
								if (disposed || workspace !== ws) {
									cleanup();
									return;
								}
							}
						}
					} catch (err) {
						cleanup();
						throw err;
					}
					return {
						cleanup,
						commit: () => {
							if (disposed || workspace !== ws) {
								cleanup();
								return;
							}
							reconcileFolderMaps(ws);
							recordWasOpen(ws);
							if (idChanged) {
								if (nextThreads) {
									const prevThreads = agentThreads;
									agentThreads = nextThreads;
									nextThreads = null;
									prevThreads?.close();
								}
								if (nextStore) {
									const prevStore = debugStore;
									debugStore = nextStore;
									nextStore = null;
									prevStore?.close();
								}
							}
							committedSnap = ws.toWorkspace();
							host.emit("workspaceChanged", { workspace: committedSnap, reason: "mutation" });
						},
					};
				});
				return committedSnap ?? ws.toWorkspace();
			});
		},
		closeWorkspace: async () => {
			if (disposed) return;
			openSeq++;
			debugLaunchSeq++;
			lspRestartSeq++;
			const prevWs = workspace;
			const prevAgentThreads = agentThreads;
			const prevDebugStore = debugStore;
			const prevLsp = lsp;
			workspace = null;
			agentThreads = null;
			debugStore = null;
			lsp = null;
			projectSchemaFolder = "schema";
			holdOnly(null);
			prevWs?.close();
			closeAllHistories();
			disposeAllGit();
			prevAgentThreads?.close();
			prevDebugStore?.close();
			prevLsp?.stop();
			if (prevLsp || lspState.state !== "stopped") emitLspState({ state: "stopped" });
			terminals.disposeAll();
			await debug.workspaceChanged().catch(() => {});
			await agent.workspaceChanged(true).catch(() => {});
			if (!disposed) host.emit("workspaceChanged", { workspace: null, reason: "reset" });
		},
		newWindow: async (target) => {
			if (!host.newWindow) return false;
			return Boolean(await host.newWindow(target));
		},
		workspace: async () => (workspace ? workspace.toWorkspace() : null),
		recent: () => recent(),
		removeRecent: (path) => removeRecent(path),
		clearRecent: () => clearRecent(),
		list: async (dir) => need().list(dir),
		// Names only, and no more than opening the folder would show: any folder may be opened, in a browser tab too.
		browse: async (dir) => {
			const found = await browse(dir);
			// A link in an open folder that leads out of it: nothing is saved through it, and the dialog has to say so.
			if (workspace && !workspace.closed && !workspace.findOwner(found.path)) {
				const real = await leadsTo(found.path);
				if (workspace.toWorkspace().folders?.some((folder) => isInside(folder.path, found.path)) && !workspace.nameHere(real)) found.leads = real;
			}
			return found;
		},
		browsePlaces: async () => places(),
		browseNewFolder: async (path) => {
			if (workspace && (restricted() || workspace.findOwner(path))) {
				const ws = need();
				const full = ws.assertWritable(path, "create");
				await ws.create(full, "dir");
				return emitPeerFileChanged(ws, full);
			}
			await newFolderOutside(await outside(path));
		},
		writeOutside: async (path, text, replace) => {
			const full = await outside(path);
			assertSafeExportFilename(full);
			await writeOutside(full, text, Boolean(replace));
			handedOut.add(full);
		},
		files: async () => {
			const all: string[] = [];
			for (const path of need().files()) if (all.push(path) >= 20_000) break;
			return all;
		},
		read: async (path) => need().read(path),
		watchAgain: async () => {
			const ws = need();
			const late = ws.unwatched.length > 0;
			await ws.watchAgain();
			if (late && workspace === ws && !ws.unwatched.length) host.emit("unwatched", { folders: [] });
		},
		sizes: async (paths) => {
			const ws = need();
			const out: Record<string, number> = {};
			for (const path of paths) {
				try {
					out[path] = statSync(ws.inside(path)).size;
				} catch {
					// Outside the workspace or gone.
				}
			}
			return out;
		},
		write: async (path, text, asText, encoding, passing) => {
			const ws = need();
			const full = ws.assertWritable(path, "write");
			return ws.alone(
				full,
				async (writeNow) => {
					if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
					ws.assertWritable(full, "write");
					const result = await writeNow(text, asText, encoding);
					if (!passing && !disposed && workspace === ws && !ws.closed) {
						await keepWritten(historyFor(ws, full), full, text);
					}
					emitPeerFileChanged(ws, full);
					if (!passing) emitPeerHistoryChanged(ws, full);
					return result;
				},
				"write",
			);
		},
		create: async (path, kind) => {
			const ws = need();
			const full = ws.assertWritable(path, "create");
			await ws.create(full, kind);
			emitPeerFileChanged(ws, full);
		},
		rename: async (from, to) => {
			const ws = need();
			const fromFull = ws.assertWritable(from, "rename");
			const toFull = ws.assertWritable(to, "rename");
			const fromOwner = ws.ownerOf(fromFull);
			const toOwner = ws.ownerOf(toFull);
			await ws.rename(fromFull, toFull);
			emitPeerFileChanged(ws, fromFull, toFull);
			if (!disposed && workspace === ws && !ws.closed) {
				let isDir = false;
				try {
					isDir = statSync(toFull).isDirectory();
				} catch {
					isDir = false;
				}
				if (fromOwner === toOwner) {
					if (ws.findFolderByRoot(fromOwner.path)) {
						await historyFor(ws, fromOwner.path)
							.rename(fromFull, toFull)
							.catch((e) => console.error(`Local history did not follow rename: ${e?.message ?? e}`));
					}
				} else if (ws.findFolderByRoot(fromOwner.path) && ws.findFolderByRoot(toOwner.path)) {
					const migrated = await historyFor(ws, fromOwner.path)
						.migrateTo(historyFor(ws, toOwner.path), fromFull, toFull)
						.catch((e) => {
							console.error(`Local history did not migrate across roots: ${e?.message ?? e}`);
							return 0;
						});
					if (migrated === 0 && !disposed && workspace === ws && !ws.closed && ws.findFolderByRoot(toOwner.path)) {
						try {
							const moved = await ws.read(toFull);
							if (!moved.binary && !disposed && workspace === ws && !ws.closed && ws.findFolderByRoot(toOwner.path)) {
								await keepWritten(historyFor(ws, toOwner.path), toFull, moved.text, "save");
							}
						} catch {
							// Directory move or unreadable target; ignore history seed.
						}
					}
				}
				if (isDir) emitPeerHistoryChanged(ws, "");
				else emitPeerHistoryChanged(ws, fromFull, toFull);
			}
			if (!disposed && workspace === ws && !ws.closed) {
				await debug.remapBreakpointsForPath(fromFull, toFull).catch(() => {});
				if (debugStore && workspace === ws) {
					await debugStore.remapPath(fromFull, toFull).catch(() => {});
				}
			}
		},
		copy: async (from, to) => {
			const ws = need();
			await ws.copy(from, to);
			emitPeerFileChanged(ws, resolve(to));
		},
		filesOnClipboard: async () => {
			if (!host.files) return null;
			const found = await host.files.read();
			const there = found?.flatMap((path) => {
				const stat = statSync(path, { throwIfNoEntry: false });
				return stat ? [{ path, kind: stat.isDirectory() ? ("dir" as const) : ("file" as const) }] : [];
			});
			copiedOutside = new Set(there?.map((file) => file.path));
			return there ?? null;
		},
		filesToClipboard: async (paths) => {
			const ws = need();
			if (!host.files || !paths.length) return null;
			const full = paths.map((path) => resolve(path));
			for (const path of full) if (!ws.findOwner(path)) throw new Error(`outside the workspace: ${path}`);
			return (await host.files.write(full)) ? host.files.read() : null;
		},
		copyFromClipboard: async (from, to) => {
			const ws = need();
			// Nothing the page names is read from outside the workspace but what the clipboard was just seen to hold.
			if (!copiedOutside.has(from)) throw new Error(`not on the clipboard any more: ${from}`);
			await ws.copyIn(from, to);
			emitPeerFileChanged(ws, resolve(to));
		},
		image: async (path) => need().image(path),
		writeImage: async (path, base64) => {
			const ws = need();
			const res = await ws.writeImage(path, base64);
			emitPeerFileChanged(ws, res.path);
			return res;
		},
		historyKeep: async (path, text, source) => {
			const ws = need();
			const full = ws.assertWritable(path, "replace");
			const keepSource: SnapshotSource = source ?? "replace";
			if (typeof text === "string") {
				if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
				ws.assertWritable(full, "replace");
				await historyFor(ws, full).keep(full, text, undefined, keepSource);
				emitPeerHistoryChanged(ws, full);
				return;
			}
			const now = await ws.read(full);
			// Re-verify open/writable/confinement after awaiting disk read (no TOCTOU bypass, C3-D2/C3-D4).
			if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
			ws.assertWritable(full, "replace");
			// Kept whatever its size: this is asked for before something writes over the file, and is then its way back.
			if (!now.binary) {
				await historyFor(ws, full).keep(full, now.text, undefined, keepSource);
				emitPeerHistoryChanged(ws, full);
			}
		},
		gitStatus: async (repoRoot) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git } = await resolveRepoTarget(repoRoot);
			return git.status();
		},
		gitRepos: async () => {
			if (disposed || !workspace || workspace.closed) return [];
			const ws = workspace;
			const out: WorkspaceGitRepo[] = [];
			const byTop = new Map<string, WorkspaceGitRepo>();
			const totalStagedByTop = new Map<string, number>();
			for (const folder of [...ws.folders]) {
				if (disposed || workspace !== ws || ws.closed) return [];
				if (!ws.findFolderByRoot(folder.path)) continue;
				const g = gitForFolder(ws, folder);
				if (!g) return [];
				const folderReadOnly = ws.isReadOnly(folder.path);
				let top: string | null = null;
				let status: Awaited<ReturnType<Git["status"]>> = null;
				let repoError: string | undefined;
				try {
					top = await g.repository(true);
					if (disposed || workspace !== ws || ws.closed) return [];
					if (!ws.findFolderByRoot(folder.path)) continue;
					status = top ? await g.status() : null;
					if (disposed || workspace !== ws || ws.closed) return [];
					if (!ws.findFolderByRoot(folder.path)) continue;
				} catch (e: any) {
					if (disposed || workspace !== ws || ws.closed) return [];
					// Folder removed live while git was running: its helper was intentionally disposed, never surface a ghost error (C3-4).
					if (!ws.findFolderByRoot(folder.path)) continue;
					repoError = String(e?.message ?? e);
				}
				if (top) {
					const isRo = folderReadOnly || ws.isReadOnly(top);
					const topKey = fileKey(realPathBestEffort(top));
					const existing = byTop.get(topKey);
					if (existing) {
						(existing.folderRoots ??= [existing.root]).push(folder.path);
						if (isRo) existing.readOnly = true;
						if (repoError && !existing.error) existing.error = repoError;
						if (status) {
							if (!totalStagedByTop.has(topKey)) {
								totalStagedByTop.set(topKey, status.files.filter((f) => Boolean(f.staged)).length + (status.stagedOutside ?? 0));
							}
							if (!existing.status) {
								existing.status = status;
							} else {
								const seenPaths = new Set(existing.status.files.map((f) => fileKey(f.path)));
								for (const file of status.files) {
									if (!seenPaths.has(fileKey(file.path))) {
										seenPaths.add(fileKey(file.path));
										existing.status.files.push(file);
									}
								}
								existing.status.files.sort((a, b) => byPath(a.path, b.path));
								// Recompute stagedOutside against all merged workspace folders so sibling folders are never double-counted.
								const totalStaged = totalStagedByTop.get(topKey) ?? 0;
								const mergedStaged = existing.status.files.filter((f) => Boolean(f.staged)).length;
								const remainingOutside = Math.max(0, totalStaged - mergedStaged);
								if (remainingOutside > 0) existing.status.stagedOutside = remainingOutside;
								else delete existing.status.stagedOutside;
							}
						}
						continue;
					}
					if (status) {
						totalStagedByTop.set(topKey, status.files.filter((f) => Boolean(f.staged)).length + (status.stagedOutside ?? 0));
					}
					const entry: WorkspaceGitRepo = {
						root: folder.path,
						repoTop: top,
						name: folder.name,
						folderRoots: [folder.path],
						readOnly: isRo,
						status,
						...(repoError ? { error: repoError } : {}),
					};
					byTop.set(topKey, entry);
					out.push(entry);
				} else {
					out.push({
						root: folder.path,
						repoTop: null,
						name: folder.name,
						folderRoots: [folder.path],
						readOnly: folderReadOnly,
						status: null,
						...(repoError ? { error: repoError } : {}),
					});
				}
			}
			if (disposed || workspace !== ws || ws.closed) return [];
			// Drop any folder removed concurrently while later folders were queried (C3-4).
			const liveOut: WorkspaceGitRepo[] = [];
			for (const repo of out) {
				const liveRoots = (repo.folderRoots?.length ? repo.folderRoots : [repo.root]).filter((fr) => Boolean(ws.findFolderByRoot(fr)));
				if (!liveRoots.length) continue;
				if (!ws.findFolderByRoot(repo.root)) {
					const replacement = ws.findFolderByRoot(liveRoots[0]!);
					repo.root = liveRoots[0]!;
					if (replacement) repo.name = replacement.name;
				}
				repo.folderRoots = liveRoots;
				liveOut.push(repo);
			}
			// Mark any repo whose folder(s) or repository top-level enclose a nested read-only root as read-only too.
			for (const repo of liveOut) {
				if (repo.readOnly) continue;
				const rootsToCheck: string[] = [];
				const folderRoots = repo.folderRoots?.length ? repo.folderRoots : [repo.root];
				for (const fr of folderRoots) {
					const owner = ws.findFolderByRoot(fr);
					if (owner) rootsToCheck.push(owner.realRoot);
				}
				if (repo.repoTop) rootsToCheck.push(realPathBestEffort(repo.repoTop));
				if (ws.folders.some((f) => f.readOnly && rootsToCheck.some((r) => isPathInsideRoot(r, f.realRoot, false)))) {
					repo.readOnly = true;
				}
			}
			return liveOut;
		},
		gitBase: async (path, from, repoRoot) => {
			const ws = need();
			const { git, full } = await resolveGitForPath(ws, path, repoRoot);
			return git.base(full, from);
		},
		gitLog: async (path, limit, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git, full } = await resolveGitForPath(workspace, path, repoRoot);
			return git.log(full, limit);
		},
		gitTicketLog: async (ticketKey, limit, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git } = await resolveRepoTarget(repoRoot);
			return git.ticketLog(ticketKey, limit);
		},
		gitMovesSince: async (since, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git } = await resolveRepoTarget(repoRoot);
			return git.movesSince(since);
		},
		gitRecentLog: async (limit, repoRoot, toChoose) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git } = await resolveRepoTarget(repoRoot);
			return git.recentLog(limit, toChoose);
		},
		gitCommitAt: async (id, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git } = await resolveRepoTarget(repoRoot);
			return git.commitAt(id);
		},
		gitInit: async (repoRoot) => {
			if (disposed || !workspace || workspace.closed) return { ok: false, message: "No workspace open." };
			const { ws, folder, git } = await resolveRepoTarget(repoRoot);
			const blocker = await findReadOnlyBlockerForRepo(ws, git, folder);
			if (blocker) return { ok: false, message: readOnlyRepoMessage(blocker, "initialize a Git repository") };
			try {
				const res = await git.init(() => assertRepoMutableSync(ws, git, folder, "initialize a Git repository"));
				if (res.ok) emitPeerGitChanged(ws, { repoRoot: folder.path });
				return res;
			} catch (e: any) {
				if (e instanceof GitMutationGuardError) return { ok: false, message: e.message };
				throw e;
			}
		},
		gitShow: async (path, sha, repoPath, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git, full } = await resolveGitForPath(workspace, path, repoRoot);
			return git.show(full, sha, repoPath ?? undefined);
		},
		gitDiff: async (options) => {
			if (disposed || !workspace || workspace.closed) return "";
			const ws = workspace;
			if (options?.paths?.length) {
				const grouped = new Map<string, { folder: ManagedWorkspaceFolder; git: Git; paths: string[] }>();
				for (const p of options.paths) {
					if (disposed || workspace !== ws || ws.closed) return "";
					const resolved = await resolveGitForPath(ws, p);
					const k = fileKey(resolved.folder.path);
					let bucket = grouped.get(k);
					if (!bucket) {
						bucket = { folder: resolved.folder, git: resolved.git, paths: [] };
						grouped.set(k, bucket);
					}
					bucket.paths.push(resolved.full);
				}
				const parts: string[] = [];
				for (const bucket of grouped.values()) {
					if (disposed || workspace !== ws || ws.closed) return "";
					if (!ws.findFolderByRoot(bucket.folder.path)) continue;
					const chunk = await bucket.git.diff({ ...options, paths: bucket.paths });
					if (chunk) parts.push(chunk);
				}
				return parts.join("\n");
			}
			const { git } = await resolveRepoTarget(options?.repoRoot);
			return git.diff(options);
		},
		gitTags: async (repoRoot) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git } = await resolveRepoTarget(repoRoot);
			return git.tags();
		},
		gitHeadSha: async (repoRoot) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git } = await resolveRepoTarget(repoRoot);
			return git.headSha();
		},
		gitFilesSince: async (ref, repoRoot) => {
			need();
			const { git } = await resolveRepoTarget(repoRoot);
			return git.filesSince(ref);
		},
		gitRangeLog: async (from, to, limit, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git } = await resolveRepoTarget(repoRoot);
			return git.rangeLog(from, to, limit);
		},
		gitOwnChanges: async (repoRoot, of) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git } = await resolveRepoTarget(repoRoot);
			return git.ownChanges(of);
		},
		gitCommitFile: async (path, sha, repoPath, since, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return { before: null, after: null };
			const { git, full } = await resolveGitForPath(workspace, path, repoRoot);
			// What the page leaves out before another argument comes as null.
			return git.commitFile(full, sha, repoPath ?? undefined, since ?? undefined);
		},
		gitBlameLine: async (path, line, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git, full } = await resolveGitForPath(workspace, path, repoRoot);
			return git.blameLine(full, line);
		},
		gitBranches: async (repoRoot) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git } = await resolveRepoTarget(repoRoot);
			return git.branches();
		},
		gitCheckout: (branch, repoRoot, remote, locked) => changeBranches(repoRoot, "switch Git branches", (git, guard) => git.checkout(branch, guard, remote, locked), locked),
		gitCheckoutAt: (place, repoRoot, locked) => changeBranches(repoRoot, "switch to a Git commit", (git, guard) => git.checkoutAt(place, guard, locked), locked),
		gitCreateBranch: (branch, repoRoot, from) => changeBranches(repoRoot, "make a Git branch", (git, guard) => git.createBranch(branch, guard, from)),
		gitMerge: (branch, repoRoot, how) => changeBranches(repoRoot, "merge a Git branch", (git, guard) => git.merge(branch, guard, how)),
		gitCommitMessage: async (sha, repoRoot) => (await resolveRepoTarget(repoRoot)).git.messageOf(sha),
		gitCommitsToPick: async (branch, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git } = await resolveRepoTarget(repoRoot);
			return git.commitsToPick(branch);
		},
		gitCherryPick: (sha, repoRoot) => changeBranches(repoRoot, "bring a Git commit over", (git, guard) => git.cherryPick(sha, guard)),
		gitRevert: (sha, repoRoot) => changeBranches(repoRoot, "revert a Git commit", (git, guard) => git.revert(sha, guard)),
		gitCreateTag: (tag, sha, repoRoot, message) => changeBranches(repoRoot, "make a Git tag", (git, guard) => git.createTag(tag, sha, guard, message)),
		gitDeleteTag: (tag, repoRoot) => changeBranches(repoRoot, "remove a Git tag", (git, guard) => git.deleteTag(tag, guard)),
		gitPushTag: (tag, remote, repoRoot) => changeBranches(repoRoot, "push a Git tag", (git, guard) => git.pushTag(tag, remote, guard)),
		gitMergeAbort: (repoRoot) => changeBranches(repoRoot, "give up a merge", (git, guard) => git.abortMerge(guard)),
		gitStash: async (action, message, repoRoot, options) => {
			if (disposed || !workspace || workspace.closed) return { ok: false, message: "No workspace open." };
			const { ws, folder, git } = await resolveRepoTarget(repoRoot);
			const guard = action !== "list" ? () => assertRepoMutableSync(ws, git, folder, "modify the Git stash") : undefined;
			if (action !== "list") {
				const blocker = await findReadOnlyBlockerForRepo(ws, git, folder);
				if (blocker) return { ok: false, message: readOnlyRepoMessage(blocker, "modify the Git stash") };
			}
			try {
				await byRepository((options?.paths ?? []).map((path) => ({ folder, git, full: ws.assertWritable(path) })));
				const res = await git.stash(action, message, guard, options);
				const mutated =
					action === "push"
						? res.ok
						: action === "pop" || action === "apply"
							? res.ok || !/^Invalid stash reference:|^This folder is not in a git repository\./i.test(res.message)
							: false;
				if (mutated) emitPeerGitChanged(ws, { repoRoot: folder.path, diskChanged: true });
				return res;
			} catch (e: any) {
				if (e instanceof GitMutationGuardError) return { ok: false, message: e.message };
				throw e;
			}
		},
		gitRemotes: async (repoRoot) => {
			if (disposed || !workspace || workspace.closed) return [];
			const { git } = await resolveRepoTarget(repoRoot);
			return git.remotes();
		},
		gitRemote: async (step, options, repoRoot) => {
			if (disposed || !workspace || workspace.closed) return { ok: false, message: "No workspace open." };
			const what = step === "fetch" ? "fetch" : step === "pull" ? "pull changes" : "push commits";
			const { ws, folder, git } = await resolveRepoTarget(repoRoot);
			// What is asked of the remote changes no file, and what others have made may come in where that was said (ADR 0117).
			const through = step === "fetch" || (step === "pull" && options?.locked === true);
			const blocker = through ? undefined : await findReadOnlyBlockerForRepo(ws, git, folder);
			if (blocker) return { ok: false, message: readOnlyRepoMessage(blocker, what) };
			const guard = () => (through ? assertStillOpen(ws, folder) : assertRepoMutableSync(ws, git, folder, what));
			try {
				const res = step === "fetch" ? await git.fetch(guard) : step === "pull" ? await git.pull(options, guard) : await git.push(options, guard);
				// A pull that stopped at a conflict has changed the files too.
				if (res.ok || res.stop === "conflict") emitPeerGitChanged(ws, { repoRoot: folder.path, ...(step === "pull" ? { diskChanged: true } : {}) });
				return res;
			} catch (e: any) {
				if (e instanceof GitMutationGuardError) return { ok: false, message: e.message };
				throw e;
			}
		},
		gitLastCommit: async (repoRoot) => {
			if (disposed || !workspace || workspace.closed) return null;
			const { git } = await resolveRepoTarget(repoRoot);
			return git.lastCommit();
		},
		gitAmend: async (message, sha, repoRoot) => {
			const { ws, folder, git } = await resolveRepoTarget(repoRoot);
			const blocker = await findReadOnlyBlockerForRepo(ws, git, folder);
			if (blocker) throw new Error(readOnlyRepoMessage(blocker, "change the last commit"));
			const out = await git.amend(message, sha, () => assertRepoMutableSync(ws, git, folder, "change the last commit"));
			emitPeerGitChanged(ws, { repoRoot: folder.path });
			return out;
		},
		gitUndoCommit: async (sha, repoRoot) => {
			const { ws, folder, git } = await resolveRepoTarget(repoRoot);
			const blocker = await findReadOnlyBlockerForRepo(ws, git, folder);
			if (blocker) throw new Error(readOnlyRepoMessage(blocker, "undo the last commit"));
			const out = await git.undoCommit(sha, () => assertRepoMutableSync(ws, git, folder, "undo the last commit"));
			emitPeerGitChanged(ws, { repoRoot: folder.path });
			return out;
		},
		gitStage: async (paths, repoRoot) => {
			const ws = need();
			for (const path of paths) rejectRoot(ws, ws.assertWritable(path), "stage");
			const files: Awaited<ReturnType<typeof resolveGitForPath>>[] = [];
			for (const path of paths) files.push(await resolveGitForPath(ws, path, repoRoot));
			for (const bucket of await byRepository(files)) {
				assertStillOpen(ws, bucket.folder);
				const blocker = await findReadOnlyBlockerForRepo(ws, bucket.git, bucket.folder);
				if (blocker) throw new Error(readOnlyRepoMessage(blocker, "stage changes"));
				await bucket.git.stage(bucket.paths, () => assertRepoMutableSync(ws, bucket.git, bucket.folder, "stage changes"));
				emitPeerGitChanged(ws, { repoRoot: bucket.folder.path });
			}
		},
		gitUnstage: async (paths, repoRoot) => {
			const ws = need();
			const files: Awaited<ReturnType<typeof resolveGitForPath>>[] = [];
			for (const p of paths) {
				if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
				const resolved = await resolveGitForPath(ws, p, repoRoot);
				rejectRoot(ws, resolved.full, "unstage");
				if (ws.isInside(resolved.full)) ws.assertWritable(resolved.full);
				files.push(resolved);
			}
			for (const bucket of await byRepository(files, true)) {
				assertStillOpen(ws, bucket.folder);
				const blocker = await findReadOnlyBlockerForRepo(ws, bucket.git, bucket.folder);
				if (blocker) throw new Error(readOnlyRepoMessage(blocker, "unstage changes"));
				await bucket.git.unstage(bucket.paths, () => assertRepoMutableSync(ws, bucket.git, bucket.folder, "unstage changes"));
				emitPeerGitChanged(ws, { repoRoot: bucket.folder.path });
			}
		},
		gitStageParts: async (path, parts, repoRoot) => {
			const ws = need();
			const what = parts.unstage ? "unstage changes" : "stage changes";
			const full = ws.assertWritable(path);
			rejectRoot(ws, full, parts.unstage ? "unstage" : "stage");
			const { folder: owner, git: g } = await resolveGitForPath(ws, full, repoRoot);
			await byRepository([{ folder: owner, git: g, full }]);
			const blocker = await findReadOnlyBlockerForRepo(ws, g, owner);
			if (blocker) throw new Error(readOnlyRepoMessage(blocker, what));
			await g.stageParts(full, parts, () => assertRepoMutableSync(ws, g, owner, what));
			emitPeerGitChanged(ws, { repoRoot: owner.path });
		},
		gitCommit: async (message, repoRoot) => {
			const { ws, folder, git } = await resolveRepoTarget(repoRoot);
			const blocker = await findReadOnlyBlockerForRepo(ws, git, folder);
			if (blocker) throw new Error(readOnlyRepoMessage(blocker, "commit changes"));
			const out = await git.commit(message, () => assertRepoMutableSync(ws, git, folder, "commit changes"));
			emitPeerGitChanged(ws, { repoRoot: folder.path });
			return out;
		},
		// A discard and a trash wait for a save of the file that is under way, and the saves asked for after them
		// wait in turn: thrown away in the middle of a save, the file would have come back.
		gitDiscard: (path, repoRoot) =>
			writtenOver(path, repoRoot, "discard changes", async (git, full, followed, guard) => {
				if (followed) return git.discard(full, guard);
				guard();
				await host.trash(full);
			}),
		gitSides: async (path, repoRoot) => {
			const { git, full } = await resolveGitForPath(need(), path, repoRoot);
			return git.sides(full);
		},
		gitTakeSide: (path, side, repoRoot) => writtenOver(path, repoRoot, "settle a conflict", (git, full, _followed, guard) => git.takeSide(full, side, guard)),
		trash: async (path) => {
			const ws = need();
			const full = ws.assertWritable(path, "trash");
			rejectRoot(ws, full, "trash");
			await ws.alone(
				full,
				async () => {
					if (disposed || workspace !== ws) throw new Error("Workspace closed or changed.");
					ws.assertWritable(full, "trash");
					rejectRoot(ws, full, "trash");
					await host.trash(full);
					emitPeerFileChanged(ws, full);
				},
				"trash",
			);
			if (!disposed && workspace === ws) {
				await debug.removeBreakpointsForPath(full).catch(() => {});
				if (debugStore && workspace === ws) {
					await debugStore.removePath(full).catch(() => {});
				}
			}
		},
		search: async (query, options) => need().search(query, options),
		searchScan: async (query, options, open) => need().searchScan(query, options, open),
		replace: async (query, replacement, options, paths) => {
			const ws = need();
			const done: { path: string; count: number; error?: string; skippedProtected?: number; invalidJson?: boolean; changed?: boolean }[] = [];
			for (const path of paths) {
				if (disposed || workspace !== ws || ws.closed) break;
				try {
					const full = ws.assertWritable(path, "replace");
					const outcome = await ws.alone(
						full,
						async (write) => {
							if (disposed || workspace !== ws || ws.closed) return null;
							const change = await ws.replaced(full, query, replacement, options);
							if (disposed || workspace !== ws || ws.closed || !change) return null;
							if (change.changed) return { count: 0, changed: true };
							if (change.invalidJson || !change.count) {
								return { count: 0, skippedProtected: change.skippedProtected, invalidJson: change.invalidJson };
							}
							// Re-verify writability/confinement/open state and resolve freshest owner DB before keeping history & writing disk (C3-D2/C3-D4).
							ws.assertWritable(full, "replace");
							const hist = historyFor(ws, full);
							// The file as it was goes into local history first, so that there is a way back.
							await hist.keep(full, change.before, undefined, "replace");
							if (disposed || workspace !== ws || ws.closed) return null;
							try {
								await write(change.after, false);
							} catch (writeErr) {
								emitPeerHistoryChanged(ws, full);
								throw writeErr;
							}
							if (!disposed && workspace === ws && !ws.closed) await keepWritten(historyFor(ws, full), full, change.after, "save");
							emitPeerFileChanged(ws, full);
							emitPeerHistoryChanged(ws, full);
							return { count: change.count, skippedProtected: change.skippedProtected, invalidJson: false };
						},
						"replace",
					);
					if (outcome && "changed" in outcome) done.push({ path: full, count: 0, changed: true });
					else if (outcome && (outcome.count || outcome.skippedProtected || outcome.invalidJson)) {
						done.push({
							path: full,
							count: outcome.count,
							...(outcome.skippedProtected ? { skippedProtected: outcome.skippedProtected } : {}),
							...(outcome.invalidJson ? { invalidJson: true } : {}),
						});
					}
				} catch (e: any) {
					done.push({ path, count: 0, error: String(e?.message ?? e) });
				}
			}
			return done;
		},
		history: async (path) => {
			const ws = need();
			const full = ws.inside(path);
			return historyFor(ws, full).list(full);
		},
		snapshot: async (path, id) => {
			const ws = need();
			const full = ws.inside(path);
			return historyFor(ws, full).read(full, id);
		},
		historyStats: async (path) => {
			const ws = need();
			const full = path ? ws.inside(path) : undefined;
			const targetOwner = full ? ws.ownerOf(full) : null;
			const totals: HistoryStats = {
				fileSnapshots: 0,
				fileRawBytes: 0,
				fileStoredBytes: 0,
				workspaceFiles: 0,
				workspaceSnapshots: 0,
				workspaceRawBytes: 0,
				workspaceStoredBytes: 0,
				dbBytes: 0,
			};
			for (const folder of [...ws.folders]) {
				if (disposed || workspace !== ws || ws.closed) break;
				if (!ws.findFolderByRoot(folder.path)) continue;
				const hist = historyFor(ws, folder.path);
				const st = await hist.stats(targetOwner === folder ? full : undefined);
				if (disposed || workspace !== ws || ws.closed) break;
				if (targetOwner === folder) {
					totals.fileSnapshots = st.fileSnapshots;
					totals.fileRawBytes = st.fileRawBytes;
					totals.fileStoredBytes = st.fileStoredBytes;
				}
				totals.workspaceFiles += st.workspaceFiles;
				totals.workspaceSnapshots += st.workspaceSnapshots;
				totals.workspaceRawBytes += st.workspaceRawBytes;
				totals.workspaceStoredBytes += st.workspaceStoredBytes;
				totals.dbBytes += st.dbBytes;
			}
			return totals;
		},
		historyCheckpoint: async (path, text, label) => {
			const ws = need();
			const full = ws.assertWritable(path);
			let content = typeof text === "string" ? text : undefined;
			if (content === undefined) {
				const current = await ws.read(full);
				if (current.binary) return null;
				content = current.text;
			}
			// Re-verify open/writable state and resolve freshest owner DB after any await (C3-D4).
			if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
			ws.assertWritable(full);
			const snap = await historyFor(ws, full).checkpoint(full, content, typeof label === "string" ? label : undefined);
			emitPeerHistoryChanged(ws, full);
			return snap;
		},
		historyLabel: async (path, id, label, pinned) => {
			const ws = need();
			const full = ws.assertWritable(path);
			const updated = await historyFor(ws, full).setLabel(
				full,
				id,
				typeof label === "string" ? label : null,
				typeof pinned === "boolean" ? pinned : undefined,
			);
			if (updated) emitPeerHistoryChanged(ws, full);
			return updated;
		},
		historyDelete: async (path, id) => {
			const ws = need();
			const full = ws.assertWritable(path);
			const deleted = await historyFor(ws, full).remove(full, id);
			if (deleted) emitPeerHistoryChanged(ws, full);
			return deleted;
		},
		historyClear: async (path, keepPinned = true) => {
			const ws = need();
			const preservePinned = typeof keepPinned === "boolean" ? keepPinned : true;
			if (path) {
				const full = ws.assertWritable(path);
				const removed = await historyFor(ws, full).clearFile(full, preservePinned);
				if (removed > 0) emitPeerHistoryChanged(ws, full);
				return removed;
			}
			const foldCase = process.platform === "win32" || process.platform === "darwin";
			let removed = 0;
			for (const folder of [...ws.folders]) {
				if (disposed || workspace !== ws || ws.closed) break;
				if (!ws.findFolderByRoot(folder.path)) continue;
				if (ws.isReadOnly(folder.path)) continue;
				// Exclude snapshots under any nested Read-Only folder or symlink targeting a Read-Only folder (C3-D5, C3-P2-D3).
				const excludedPrefixes: string[] = [];
				let hasAnyReadOnly = false;
				for (const other of ws.folders) {
					if (other === folder || !ws.isReadOnly(other.path)) continue;
					hasAnyReadOnly = true;
					const relReal = relativeWithinRoot(folder.realRoot, other.realRoot, foldCase);
					if (relReal) excludedPrefixes.push(relReal);
					const relLex = relativeWithinRoot(folder.path, other.path, foldCase);
					if (relLex && !excludedPrefixes.includes(relLex)) excludedPrefixes.push(relLex);
				}
				const isPathExcluded = hasAnyReadOnly
					? (relPath: string) =>
							ws.isReadOnly(join(folder.path, relPath)) || ws.isReadOnly(join(folder.realRoot, relPath))
					: undefined;
				removed += await historyFor(ws, folder.path).clearWorkspace(preservePinned, excludedPrefixes, isPathExcluded);
			}
			if (removed > 0) emitPeerHistoryChanged(ws, "");
			return removed;
		},
		project: async () => {
			const wsRoot = need().root;
			const proj = await readProject(wsRoot);
			if (!disposed && workspace?.root === wsRoot) {
				projectSchemaFolder = proj.schema || "schema";
			}
			return proj;
		},
		setupProject: async () => {
			const ws = need();
			ws.assertWritable(ws.root);
			const made = await setupProject(ws.root, false, {
				assertWritable: (targetPath) => ws.assertWritable(targetPath),
				isCancelled: () => disposed || workspace !== ws || ws.closed,
				writeIfMissing: async (targetPath, content) => {
					let written = false;
					await ws.alone(
						targetPath,
						async (write) => {
							if (disposed || workspace !== ws || ws.closed) throw new Error("Workspace closed or changed.");
							if (existsSync(targetPath)) return;
							await write(content);
							written = true;
						},
						"write",
					);
					return written;
				},
			});
			if (made.length && !disposed && workspace === ws && !ws.closed) {
				emitPeerFileChanged(ws, ...made.map((rel) => join(ws.root, rel)));
			}
			return made;
		},
		setupPreview: async () => {
			const ws = need();
			return setupProject(ws.root, true, {
				assertWritable: (targetPath) => ws.assertWritable(targetPath),
			});
		},
		setupUndo: async () => {
			const ws = need();
			ws.assertWritable(ws.root);
			const res = await undoSetup(ws.root, {
				isReadOnly: (targetPath) => ws.isReadOnly(targetPath),
				holdsRoot: (dirPath) => ws.holdsRoot(dirPath),
				isCancelled: () => disposed || workspace !== ws || ws.closed,
				isGitMetadata: (targetPath) => {
					try {
						ws.assertNotGitMetadata(targetPath, "remove");
						return false;
					} catch {
						return true;
					}
				},
			});
			if (res.removed.length && !disposed && workspace === ws && !ws.closed) {
				emitPeerFileChanged(ws, ...res.removed.map((rel) => join(ws.root, rel)));
			}
			return res;
		},
		unsavedChanged: async (count) => {
			if (closing) return;
			askedToClose = 0;
			unsaved = Math.max(0, Number(count) || 0);
		},
		typingChanged: async (held) => {
			if (closing) return;
			askedToClose = 0;
			typing = held === true;
		},
		windowColour: (tray) => keepWindowColour(tray),
		closeWindow: async () => {
			closing = true;
			unsaved = 0;
			setTimeout(() => host.quit(), 50);
		},
		unsavedKeep: async (root, keep, drop) => {
			// The view is there, and at work on what was asked of it.
			askedToClose = 0;
			const allowed =
				root === IN_SETTINGS
					? { primary: dirs.config, roots: [dirs.config] }
					: wasOpen(root);
			if (!allowed?.roots.length) {
				throw new Error(`unsaved text is kept only for a folder that was opened here: ${String(root)}`);
			}
			const primaryRoot = allowed.primary;
			const allowedRoots = allowed.roots;
			const matchingRootsFor = (docPath: string): string[] => {
				if (docPath.startsWith("untitled:")) return [primaryRoot];
				return allowedRoots.filter((r) => pathMatchesRoot(r, docPath));
			};
			const bucketFor = (docPath: string): string => {
				if (docPath.startsWith("untitled:")) return primaryRoot;
				let best: string | null = null;
				let bestLen = -1;
				for (const r of matchingRootsFor(docPath)) {
					const len = realOrResolved(r).length;
					if (!best || len > bestLen) {
						best = r;
						bestLen = len;
					}
				}
				return best ?? primaryRoot;
			};
			const keepBuckets = new Map<string, KeptText[]>();
			const dropBuckets = new Map<string, Set<string>>();
			const addDrop = (r: string, p: string) => {
				let set = dropBuckets.get(r);
				if (!set) {
					set = new Set();
					dropBuckets.set(r, set);
				}
				set.add(p);
			};
			// Track shallower containing roots to clean up after keeping in the deepest nested root succeeds (C3-3).
			const shadowDrops = new Map<string, { root: string; path: string }[]>();
			for (const doc of Array.isArray(keep) ? keep : []) {
				const best = bucketFor(doc.path);
				const list = keepBuckets.get(best) ?? [];
				list.push(doc);
				keepBuckets.set(best, list);
				if (!doc.path.startsWith("untitled:")) {
					for (const r of matchingRootsFor(doc.path)) {
						if (r === best || fileKey(realOrResolved(r)) === fileKey(realOrResolved(best))) continue;
						const arr = shadowDrops.get(best) ?? [];
						arr.push({ root: r, path: doc.path });
						shadowDrops.set(best, arr);
					}
				}
			}
			for (const p of Array.isArray(drop) ? drop : []) {
				const matches = matchingRootsFor(p);
				if (matches.length) {
					for (const r of matches) addDrop(r, p);
				} else {
					addDrop(primaryRoot, p);
				}
			}
			try {
				let firstErr: unknown;
				const recordErr = (err: unknown) => {
					if (!firstErr || (firstErr instanceof UnsavedPathError && !(err instanceof UnsavedPathError))) {
						firstErr = err;
					}
				};
				for (const [bucketRoot, batch] of keepBuckets) {
					try {
						await kept.keep(bucketRoot, batch, []);
						for (const shadow of shadowDrops.get(bucketRoot) ?? []) {
							addDrop(shadow.root, shadow.path);
						}
					} catch (err) {
						recordErr(err);
					}
				}
				for (const [bucketRoot, drops] of dropBuckets) {
					try {
						await kept.keep(bucketRoot, [], [...drops]);
					} catch (err) {
						recordErr(err);
					}
				}
				if (firstErr) throw firstErr;
				keepFailed = null;
			} catch (e: any) {
				// Out-of-workspace / path validation errors do not indicate a broken disk store (B13).
				if (e instanceof UnsavedPathError) throw e;
				const why = String(e?.code ?? e?.message ?? e);
				if (why !== keepFailed) {
					console.error(`Unsaved text is not being kept: ${e?.message ?? e}`);
					host.emit("notice", { kind: "error", text: unsavedNotKept(kept.base, String(e?.message ?? e)) });
				}
				keepFailed = why;
				throw e;
			}
		},
		unsavedKept: async (from) => {
			if (from === IN_SETTINGS) return (await kept.list(dirs.config)).filter((item) => item.path.startsWith(IN_SETTINGS));
			const ws = need();
			const out: KeptText[] = [];
			const seen = new Set<string>();
			// Primary folder owns untitled drafts.
			const primaryItems = await kept.list(ws.root);
			for (const item of primaryItems) {
				if (!item.path.startsWith("untitled:")) continue;
				if (seen.has(item.path)) continue;
				seen.add(item.path);
				out.push(item);
			}
			// For file drafts across nested multi-root folders, deepest root wins over shallower ancestors (C3-3).
			const foldersByDepth = [...ws.folders].sort((a, b) => {
				const diff = realOrResolved(b.path).length - realOrResolved(a.path).length;
				if (diff !== 0) return diff;
				return a.primary === b.primary ? 0 : a.primary ? -1 : 1;
			});
			for (const folder of foldersByDepth) {
				const items = fileKey(realOrResolved(folder.path)) === fileKey(realOrResolved(ws.root)) ? primaryItems : await kept.list(folder.path);
				// A link that was turned while nobody looked: the text stayed behind, and the folder opens without a word.
				const left = await kept.leadsTo(folder.path).catch(() => null);
				if (left && workspace === ws) host.emit("notice", { kind: "info", text: unsavedElsewhere(folder.path, left.before, left.paths) });
				for (const item of items) {
					if (item.path.startsWith("untitled:")) continue;
					const k = fileKey(realOrResolved(item.path));
					if (seen.has(k)) continue;
					seen.add(k);
					out.push(item);
				}
			}
			return out;
		},
		tabsKeep: async (key, tabs) => {
			if (!wasOpen(key)) throw new Error(`tabs are kept only for a workspace that was opened here: ${String(key)}`);
			if (typeof tabs !== "string") throw new Error("the tabs to be kept are not text");
			await kept.keepTabs(key, tabs);
		},
		tabsKept: async (key) => {
			if (!wasOpen(key)) throw new Error(`tabs are kept only for a workspace that was opened here: ${String(key)}`);
			return kept.tabs(key);
		},
		docs: async (options) => {
			const ws = need();
			const effective = options?.templatesFolder !== undefined ? options.templatesFolder : (await settings.load()).effective.templatesFolder;
			return listDocs(ws.primary.files, await readProject(ws.root), { templatesFolder: effective });
		},
		docsTruncated: async () => {
			const ws = need();
			const effective = (await settings.load()).effective.templatesFolder;
			return docsTruncated(ws.primary.files, await readProject(ws.root), { templatesFolder: effective });
		},
		docAudit: async (attachmentsFolder, options) => {
			const ws = need();
			const effective = options?.templatesFolder !== undefined ? options.templatesFolder : (await settings.load()).effective.templatesFolder;
			return docAudit(ws.primary.files, await readProject(ws.root), attachmentsFolder, { ...options, templatesFolder: effective });
		},
		openExternal: async (path) => {
			const full = handedOut.has(resolve(path)) ? resolve(path) : assertSafeWorkspaceHostPath(need(), path, "open");
			if (!existsSync(full)) throw new Error(`Path does not exist: ${path}`);
			await openInSystemApp(full);
		},
		revealInFileManager: async (path) => {
			const full = assertSafeWorkspaceHostPath(need(), path, "reveal");
			if (!existsSync(full)) throw new Error(`Path does not exist: ${path}`);
			await revealPathInFileManager(full);
		},
		exportDocx: async (request) => {
			const ws = need();
			assertSafeExportFilename(request.path);
			const away = !restricted() && isAbsolute(request.path) && !ws.findOwner(request.path);
			const full = away ? await outside(request.path) : ws.assertWritable(request.path);
			if (!away) {
				for (const seg of relative(ws.ownerOf(full).path, full).split(/[\\/]+/).filter(Boolean)) {
					assertSafeExportSegment(seg);
				}
			}
			if (extname(full).toLowerCase() !== ".docx") {
				throw new Error(`Export path must end with .docx: ${relative(ws.root, full)}`);
			}
			const baseDir = request.baseDir ? ws.inside(request.baseDir) : away ? ws.root : dirname(full);
			const opts: Parameters<typeof markdownToDocx>[0] & {
				attachmentsFolder?: string;
				docsFolder?: string;
				rasterizedImages?: Record<string, string>;
				toc?: boolean;
				headerFooter?: boolean;
			} = {
				title: request.title,
				subtitle: request.subtitle,
				markdown: request.markdown,
				baseDir,
				workspaceRoot: ws.root,
				workspaceRoots: ws.roots,
				meta: request.meta,
				mermaidPngs: request.mermaidPngs,
				...(request.attachmentsFolder !== undefined ? { attachmentsFolder: request.attachmentsFolder } : {}),
				...(request.docsFolder !== undefined ? { docsFolder: request.docsFolder } : {}),
				...(request.rasterizedImages !== undefined ? { rasterizedImages: request.rasterizedImages } : {}),
				...(request.toc !== undefined ? { toc: request.toc } : {}),
				...(request.headerFooter !== undefined ? { headerFooter: request.headerFooter } : {}),
			};
			const bytes = markdownToDocx(opts);
			if (away) {
				await writeOutside(full, bytes, Boolean(request.replace));
				handedOut.add(full);
				return { path: full, bytes: bytes.byteLength };
			}
			const written = await ws.writeBytes(full, bytes, () => {
				if (!request.replace && existsSync(full)) throw new Error(thereAlready(basename(full)));
			});
			emitPeerFileChanged(ws, written.path);
			return { path: written.path, bytes: written.size };
		},
		pickDocToImport: async () => (await host.pick("file", IMPORT_TYPES)) || null,

		importDocFile: async (request) => {
			const ws = need();
			const rawSrc = request.sourcePath?.trim() || (await host.pick("file", IMPORT_TYPES));
			if (!rawSrc || disposed || workspace !== ws) return null;
			const src = restricted() ? ws.assertNotGitMetadata(rawSrc, "read") : rawSrc;
			if (!restricted() && ws.findOwner(src)) ws.assertNotGitMetadata(src, "read");
			const ext = extname(src).toLowerCase();
			if (!ALLOWED_IMPORT_EXTS.has(ext)) {
				throw new Error(`Unsupported document format: ${ext || "(none)"}. Only .docx, .html, .htm, .md, and .markdown files can be imported.`);
			}
			let srcStat;
			try {
				srcStat = statSync(src);
			} catch (e: any) {
				throw new Error(`Cannot read ${src}: ${e?.message ?? e}`);
			}
			if (!srcStat.isFile()) {
				throw new Error(`${src} is not a regular file.`);
			}
			if (srcStat.size > IMPORT_MAX_BYTES) {
				throw new Error(`${basename(src)} is too large to import (maximum is 20 MB).`);
			}

			const destDir = ws.assertWritable(request.destDir);
			const kind: "docx" | "html" | "md" = ext === ".docx" ? "docx" : ext === ".html" || ext === ".htm" ? "html" : "md";
			const rawStem = sanitizeImportStem(basename(src, extname(src)), "imported", 120);
			const imgPrefix = sanitizeImportStem(rawStem, "imported", 64);
			const baseDestPath = ws.assertWritable(join(destDir, `${rawStem}.md`));
			const mode = request.onConflict ?? "copy";

			const reserveUniquePath = (dir: string, stem: string, fileExt: string, reserved?: Set<string>): string => {
				let candidate = ws.inside(join(dir, `${stem}${fileExt}`));
				let n = 2;
				while (pathTaken(candidate) || reserved?.has(candidate.toLowerCase())) {
					candidate = ws.inside(join(dir, `${stem}-${n}${fileExt}`));
					n++;
				}
				reserved?.add(candidate.toLowerCase());
				return candidate;
			};

			// A Word document is read before anything is asked or touched. A file that is not one (an old .doc under
			// the name, one behind a password, half a download) used to import as an empty document, and with
			// Overwrite it took the place of the Markdown that was there, after a history snapshot nobody asked for.
			const docx = kind === "docx" ? (parseDocxToMarkdown(new Uint8Array(await Bun.file(src).arrayBuffer()), basename(src)) as ReturnType<typeof parseDocxToMarkdown> & { warnings?: string[] }) : null;
			if (disposed || workspace !== ws || ws.closed) return null;

			// Only extract raster images matching IMAGE_TYPES — never write raw untrusted `.svg` payloads to disk (C3-D2).
			const DATA_SRC_RE =
				/(\bsrc\s*=\s*)(?:"data:image\/(png|jpeg|jpg|gif|webp);base64,([^"]+)"|'data:image\/(png|jpeg|jpg|gif|webp);base64,([^']+)'|data:image\/(png|jpeg|jpg|gif|webp);base64,([^\s>]+))/i;
			const rawText = kind === "docx" ? "" : decode(new Uint8Array(await Bun.file(src).arrayBuffer())).text;
			if (disposed || workspace !== ws || ws.closed) return null;

			let pictures: PicturePlace | null = null;
			if (docx && docx.images.length > 0) {
				pictures = await picturePlace(ws, destDir, request.attachmentsDir);
				if (disposed || workspace !== ws || ws.closed) return null;
			} else if (kind === "html") {
				let hasHtmlImages = false;
				for (const m of openTags(rawText, "img")) {
					if (DATA_SRC_RE.test(m.tag)) {
						hasHtmlImages = true;
						break;
					}
				}
				if (hasHtmlImages) {
					pictures = await picturePlace(ws, destDir, request.attachmentsDir);
					if (disposed || workspace !== ws || ws.closed) return null;
				}
			}

			let destPath = baseDestPath;
			let keptOverwriteHistory = false;
			if (pathTaken(baseDestPath)) {
				if (mode === "prompt") {
					return { path: baseDestPath, images: [], kind, conflict: true, existingPath: baseDestPath, sourcePath: src };
				}
				if (mode === "copy") {
					destPath = reserveUniquePath(destDir, rawStem, ".md");
				}
			}
			if (disposed || workspace !== ws || ws.closed) return null;

			// The links of a document of the project are written from where it stands. Put into another folder they led to
			// nothing, and nothing said so. One that led to nothing before is left as it was.
			const linksFromHere = (text: string): string => {
				const [was, now] = [src, destPath].map((path) => path.split(sep).join("/")) as [string, string];
				if (dirname(src) === dirname(destPath) || !ws.findOwner(src)) return text;
				return withLinkFiles(text, ownLinkEdits(text, was, now).filter((edit) => existsSync(resolve(dirname(src), linkFile(edit.href))))).text;
			};
			const savedImages: string[] = [];
			const reservedImgs = new Set<string>();
			const runImportBody = async (writeTarget: (text: string) => Promise<unknown>) => {
				if (docx) {
					const parsed = docx;
					let md = linksFromHere(parsed.markdown);
					if (pictures) {
						for (const img of parsed.images) {
							if (disposed || workspace !== ws || ws.closed) return null;
							const cleanImgBase = img.name.replace(/[\x00-\x1f\x7f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-");
							const imgExt = extname(cleanImgBase);
							const cleanImgStem = sanitizeImportStem(imgExt ? cleanImgBase.slice(0, -imgExt.length) : cleanImgBase, "image", 64);
							const imgStem = sanitizeImportStem(`${imgPrefix}-${cleanImgStem}`, "image", 140);
							const imgPath = reserveUniquePath(pictures.dir, imgStem, imgExt, reservedImgs);
							await ws.writeBytes(imgPath, img.bytes);
							if (disposed || workspace !== ws || ws.closed) return null;
							savedImages.push(imgPath);
							md = md.split(`{{DOCX_IMG:${img.name}}}`).join(pictures.link(imgPath, destPath));
						}
					}
					if (disposed || workspace !== ws || ws.closed) return null;
					ws.assertWritable(destPath, "write");
					await writeTarget(md.endsWith("\n") ? md : `${md}\n`);
					return { path: destPath, images: savedImages, kind: "docx" as const, ...(parsed.warnings?.length ? { warnings: parsed.warnings } : {}) };
				}

				if (kind === "html") {
					const EXT_MAP: Record<string, string> = {
						png: ".png",
						jpeg: ".jpg",
						jpg: ".jpg",
						gif: ".gif",
						webp: ".webp",
					};
					let rewritten = "";
					let lastIdx = 0;
					// The page's own links are turned before its pictures have theirs, which are written from the new page
					// already: until then a word that the page does not have stands for each. Turned as well, a link led to the
					// picture of that name beside the original.
					let standIn = "picture-of-this-page";
					while (rawText.includes(standIn)) standIn += "-";
					const pictureLinks: string[] = [];
					// Each `<img …>` up to its ">", looked for once. As the pattern `<img\b[^>]*>`, every "<img " of a page with
					// no ">" left was read to the end of the page: 100 KB of them took seven seconds, 400 KB over a minute,
					// and a save asked for in that time waited (the backend has one thread).
					for (const m of openTags(rawText, "img")) {
						if (disposed || workspace !== ws || ws.closed) return null;
						const idx = m.index;
						const tag = m.tag;
						rewritten += rawText.slice(lastIdx, idx);
						const srcMatch = DATA_SRC_RE.exec(tag);
						if (srcMatch) {
							pictures ??= await picturePlace(ws, destDir, request.attachmentsDir);
							if (disposed || workspace !== ws || ws.closed) return null;
							const subtype = (srcMatch[2] ?? srcMatch[4] ?? srcMatch[6] ?? "png").toLowerCase();
							const b64 = (srcMatch[3] ?? srcMatch[5] ?? srcMatch[7] ?? "").replace(/\s+/g, "");
							const imgExt = EXT_MAP[subtype] ?? ".png";
							const imgPath = reserveUniquePath(pictures.dir, sanitizeImportStem(`${imgPrefix}-image-${pictureLinks.length + 1}`, "image", 140), imgExt, reservedImgs);
							const imgBytes = decodeBase64Capped(b64, IMPORT_MAX_BYTES, basename(imgPath));
							await ws.writeBytes(imgPath, imgBytes);
							if (disposed || workspace !== ws || ws.closed) return null;
							savedImages.push(imgPath);
							rewritten += `${tag.slice(0, srcMatch.index)}${srcMatch[1]}"${standIn}.${pictureLinks.length}."${tag.slice(srcMatch.index + srcMatch[0].length)}`;
							pictureLinks.push(linkWritten(relative(dirname(destPath), imgPath).split(sep).join("/")));
						} else {
							rewritten += tag;
						}
						lastIdx = idx + tag.length;
					}
					rewritten += rawText.slice(lastIdx);
					const md = linksFromHere(htmlToMarkdown(rewritten)).replace(new RegExp(`${standIn}\\.(\\d+)\\.`, "g"), (_, nth: string) => pictureLinks[Number(nth)]!);
					if (disposed || workspace !== ws || ws.closed) return null;
					ws.assertWritable(destPath, "write");
					await writeTarget(md.endsWith("\n") ? md : `${md}\n`);
					return { path: destPath, images: savedImages, kind: "html" as const };
				}
				if (disposed || workspace !== ws || ws.closed) return null;
				ws.assertWritable(destPath, "write");
				await writeTarget(linksFromHere(rawText.endsWith("\n") ? rawText : `${rawText}\n`));
				return { path: destPath, images: [] as string[], kind: "md" as const };
			};

			try {
				let res: { path: string; images: string[]; kind: "docx" | "html" | "md"; warnings?: string[] } | null;
				if (mode === "overwrite") {
					// Serialize overwrite read -> pre-overwrite history snapshot -> write under `ws.alone` (zero TOCTOU; C3-D6).
					res = await ws.alone(
						baseDestPath,
						async (write) => {
							if (disposed || workspace !== ws || ws.closed) return null;
							if (pathTaken(baseDestPath)) {
								ws.assertWritable(baseDestPath, "write");
								let prevText: string | null = null;
								try {
									const before = await ws.read(baseDestPath);
									if (disposed || workspace !== ws || ws.closed) return null;
									if (!before.binary) prevText = before.text;
								} catch (e: any) {
									if (disposed || workspace !== ws || ws.closed) return null;
									if (e?.code !== "ENOENT") throw new Error(copyNotKept(basename(baseDestPath), String(e?.message ?? e)));
								}
								if (prevText !== null) {
									// Fail closed if pre-overwrite safety snapshot cannot be written (ADR 0009, 0021; C3-D4, C3-D12).
									ws.assertWritable(baseDestPath, "write");
									try {
										await historyFor(ws, baseDestPath).keep(baseDestPath, prevText, undefined, "import");
									} catch (e: any) {
										throw new Error(copyNotKept(basename(baseDestPath), String(e?.message ?? e)));
									}
									keptOverwriteHistory = true;
								}
							}
							return runImportBody((text) => write(text));
						},
						"write",
					);
				} else {
					res = await runImportBody((text) => ws.write(destPath, text));
				}
				if (!res) return null;
				emitPeerFileChanged(ws, destPath, ...savedImages);
				if (keptOverwriteHistory) emitPeerHistoryChanged(ws, baseDestPath);
				return res;
			} catch (writeErr) {
				if (keptOverwriteHistory) emitPeerHistoryChanged(ws, baseDestPath);
				throw writeErr;
			}
		},
		importDocxBytes: async (request) => {
			const ws = need();
			const bytes = decodeBase64Capped(request.base64, IMPORT_MAX_BYTES, request.fileName || "document.docx");
			const destDir = ws.assertWritable(request.destDir);
			const ext = extname(request.fileName);
			const rawStem = sanitizeImportStem(basename(request.fileName, ext), "imported", 120);
			const imgPrefix = sanitizeImportStem(rawStem, "imported", 64);
			const baseDestPath = ws.assertWritable(join(destDir, `${rawStem}.md`));
			const mode = request.onConflict ?? "copy";

			const reserveUniquePath = (dir: string, stem: string, fileExt: string, reserved?: Set<string>): string => {
				let candidate = ws.inside(join(dir, `${stem}${fileExt}`));
				let n = 2;
				while (pathTaken(candidate) || reserved?.has(candidate.toLowerCase())) {
					candidate = ws.inside(join(dir, `${stem}-${n}${fileExt}`));
					n++;
				}
				reserved?.add(candidate.toLowerCase());
				return candidate;
			};

			// Read before anything is asked or touched, as in `importDocFile`: what is not a Word document fails here.
			const parsed = parseDocxToMarkdown(bytes, request.fileName || "document.docx") as ReturnType<typeof parseDocxToMarkdown> & { warnings?: string[] };
			const pictures = parsed.images.length > 0 ? await picturePlace(ws, destDir, request.attachmentsDir) : null;
			if (disposed || workspace !== ws || ws.closed) throw new Error("workspace closed");

			let destPath = baseDestPath;
			let keptOverwriteHistory = false;
			if (pathTaken(baseDestPath)) {
				if (mode === "prompt") {
					return { path: baseDestPath, images: [], conflict: true, existingPath: baseDestPath };
				}
				if (mode === "copy") {
					destPath = reserveUniquePath(destDir, rawStem, ".md");
				}
			}
			if (disposed || workspace !== ws || ws.closed) throw new Error("workspace closed");

			const savedImages: string[] = [];
			const reservedImgs = new Set<string>();
			const runDocxBody = async (writeTarget: (text: string) => Promise<unknown>) => {
				let md = parsed.markdown;
				if (pictures) {
					for (const img of parsed.images) {
						if (disposed || workspace !== ws || ws.closed) throw new Error("workspace closed");
						const cleanImgBase = img.name.replace(/[\x00-\x1f\x7f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-");
						const imgExt = extname(cleanImgBase);
						const cleanImgStem = sanitizeImportStem(imgExt ? cleanImgBase.slice(0, -imgExt.length) : cleanImgBase, "image", 64);
						const imgStem = sanitizeImportStem(`${imgPrefix}-${cleanImgStem}`, "image", 140);
						const imgPath = reserveUniquePath(pictures.dir, imgStem, imgExt, reservedImgs);
						await ws.writeBytes(imgPath, img.bytes);
						if (disposed || workspace !== ws || ws.closed) throw new Error("workspace closed");
						savedImages.push(imgPath);
						md = md.split(`{{DOCX_IMG:${img.name}}}`).join(pictures.link(imgPath, destPath));
					}
				}
				if (disposed || workspace !== ws || ws.closed) throw new Error("workspace closed");
				ws.assertWritable(destPath, "write");
				await writeTarget(md.endsWith("\n") ? md : `${md}\n`);
				return { path: destPath, images: savedImages, ...(parsed.warnings?.length ? { warnings: parsed.warnings } : {}) };
			};

			try {
				let res: { path: string; images: string[]; warnings?: string[] };
				if (mode === "overwrite") {
					// Serialize overwrite read -> pre-overwrite history snapshot -> write under `ws.alone` (zero TOCTOU; C3-D6).
					res = await ws.alone(
						baseDestPath,
						async (write) => {
							if (disposed || workspace !== ws || ws.closed) throw new Error("workspace closed");
							if (pathTaken(baseDestPath)) {
								ws.assertWritable(baseDestPath, "write");
								let prevText: string | null = null;
								try {
									const before = await ws.read(baseDestPath);
									if (disposed || workspace !== ws || ws.closed) throw new Error("workspace closed");
									if (!before.binary) prevText = before.text;
								} catch (e: any) {
									if (disposed || workspace !== ws || ws.closed) throw e;
									if (e?.code !== "ENOENT") throw new Error(copyNotKept(basename(baseDestPath), String(e?.message ?? e)));
								}
								if (prevText !== null) {
									// Fail closed if pre-overwrite safety snapshot cannot be written (ADR 0009, 0021; C3-D4, C3-D12).
									ws.assertWritable(baseDestPath, "write");
									try {
										await historyFor(ws, baseDestPath).keep(baseDestPath, prevText, undefined, "import");
									} catch (e: any) {
										throw new Error(copyNotKept(basename(baseDestPath), String(e?.message ?? e)));
									}
									keptOverwriteHistory = true;
								}
							}
							return runDocxBody((text) => write(text));
						},
						"write",
					);
				} else {
					res = await runDocxBody((text) => ws.write(destPath, text));
				}
				emitPeerFileChanged(ws, destPath, ...savedImages);
				if (keptOverwriteHistory) emitPeerHistoryChanged(ws, baseDestPath);
				return res;
			} catch (writeErr) {
				if (keptOverwriteHistory) emitPeerHistoryChanged(ws, baseDestPath);
				throw writeErr;
			}
		},
		manifest: async () => {
			const ws = need();
			return fileManifest(ws.primary.files, await readProject(ws.root));
		},
		catalogFiles: async (area) => {
			const ws = need();
			return catalogFilesOf(ws.primary.files, await readProject(ws.root), area);
		},
		tomlProblem: async (text) => tomlProblem(text),
		strictFindings: async (text) => {
			const { lsp: found } = info ?? (await loadInfo());
			return found.ok && found.path ? strictFindings(found.path, text) : null;
		},
		sslFunctions: async () => {
			const { lsp: found } = info ?? (await loadInfo());
			return found.ok && found.path ? sslFunctions(found.path) : null;
		},
		formatDocument: (request) => formatDocument(request, workspace?.findOwner(request.path)?.path ?? workspace?.root ?? null),
		linksTo: async (path) => {
			const ws = need();
			if (ws.closed) return [];
			// Scan every workspace folder containing `path` (Primary first) so nested roots
			// never blind rename link-following to links in Primary README, plans, schema, or code.
			const containing = ws.folders.filter((folder) => {
				try {
					folder.files.inside(path);
					return true;
				} catch {
					return false;
				}
			});
			const rootsToScan = containing.length
				? [...containing.filter((f) => f === ws.primary), ...containing.filter((f) => f !== ws.primary)]
				: [ws.primary];
			const out: LinkTo[] = [];
			const seen = new Set<string>();
			for (const folder of rootsToScan) {
				if (disposed || workspace !== ws || ws.closed) return [];
				if (!ws.folders.includes(folder)) continue;
				const hits = await linksTo(folder.files, path);
				if (disposed || workspace !== ws || ws.closed) return [];
				if (!ws.folders.includes(folder)) continue;
				for (const hit of hits) {
					const k = `${fileKey(hit.path)}:${hit.line}:${hit.column}:${hit.kind ?? "markdown"}:${hit.href}`;
					if (seen.has(k)) continue;
					seen.add(k);
					out.push(hit);
				}
			}
			return out;
		},
		nestedRepos: async (path) => {
			// F-12 (ADR 0009): read-only, confined, bounded look for nested `.git` repositories a folder trash would take.
			const ws = need();
			const full = ws.inside(path);
			if (ws.holdsRoot(full)) return { repos: [], truncated: false };
			const scan = scanOwnRepositories(full);
			// Report only paths still confined to the workspace (never echo anything outside it).
			return { repos: scan.repos.filter((p) => ws.findOwner(p) !== null), truncated: scan.truncated };
		},
		namesIn: async () => {
			const ws = need();
			if (ws.closed) return [];
			const folders = [ws.primary, ...ws.folders.filter((f) => f !== ws.primary)];
			const out: NameIn[] = [];
			const seen = new Set<string>();
			for (const folder of folders) {
				if (disposed || workspace !== ws || ws.closed) return [];
				if (!ws.folders.includes(folder)) continue;
				const hits = await namesIn(folder.files);
				if (disposed || workspace !== ws || ws.closed) return [];
				if (!ws.folders.includes(folder)) continue;
				for (const hit of hits) {
					const k = `${fileKey(hit.path)}:${hit.line}:${hit.column}:${hit.name}`;
					if (seen.has(k)) continue;
					seen.add(k);
					out.push(hit);
				}
			}
			return out;
		},
		settings: (folderRoot) => settings.load(folderRoot),
		saveSettings: async (scope, patch, folderRoot) => {
			const res = await settings.save(scope, patch, folderRoot);
			if (scope === "user") {
				if (patch && ("agentServerUrl" in patch || "lspPath" in patch)) {
					infoSeq++;
					info = null;
				}
			}
			await syncAgentConfig();
			if (!disposed) {
				host.emit("settingsChanged", { scope, ...(folderRoot ? { folderRoot } : {}), kind: "settings" });
			}
			return res;
		},
		settingsFile: (scope, folderRoot) => settings.readFile(scope, folderRoot),
		saveSettingsFile: async (scope, text, folderRoot) => {
			const res = await settings.writeFile(scope, text, folderRoot);
			if (scope === "user") {
				infoSeq++;
				info = null;
			}
			await syncAgentConfig();
			if (!disposed) {
				host.emit("settingsChanged", { scope, ...(folderRoot ? { folderRoot } : {}), kind: "settings" });
			}
			return res;
		},
		customizations: async () => customizations.list(),
		customizationRead: async (path) => customizations.read(path),
		customizationSave: async (path, text) => {
			await customizations.save(path, text);
			await syncAgentConfig().catch(() => {});
			await agent.reload().catch(() => {});
			if (!disposed) host.emit("customizationsChanged", {});
		},
		customizationCreate: async (request) => {
			const res = await customizations.create(request);
			await syncAgentConfig().catch(() => {});
			await agent.reload().catch(() => {});
			if (!disposed) host.emit("customizationsChanged", { scope: request.scope });
			return res;
		},
		customizationDuplicate: async (path, targetScope, newName) => {
			const res = await customizations.duplicate(path, targetScope, newName);
			await syncAgentConfig().catch(() => {});
			await agent.reload().catch(() => {});
			if (!disposed) host.emit("customizationsChanged", { scope: targetScope });
			return res;
		},
		customizationSkillAssets: async (skillPath) => customizations.listSkillAssets(skillPath),
		customizationReadAsset: async (assetPath) => customizations.readSkillAsset(assetPath),
		customizationDelete: async (path) => {
			const removed = await customizations.remove(path);
			if (removed) {
				await syncAgentConfig().catch(() => {});
				await agent.reload().catch(() => {});
				if (!disposed) host.emit("customizationsChanged", {});
			}
			return removed;
		},
		customizationInstallStarterPack: async (scope, options) => {
			const res = await customizations.installStarterPack(scope, options);
			if (res.written.length > 0) {
				await syncAgentConfig().catch(() => {});
				await agent.reload().catch(() => {});
				if (!disposed) host.emit("customizationsChanged", { scope });
			}
			return res;
		},
		mcpSave: async (scope, server) => {
			await customizations.saveMcpServer(scope, server);
			await syncAgentConfig();
			if (!disposed) host.emit("customizationsChanged", { scope });
		},
		mcpSetupSslServer: async (dirPath) => {
			const chosen = typeof dirPath === "string" && dirPath.trim() ? dirPath.trim() : await host.pick("folder");
			if (!chosen) return { configured: false, cancelled: true };
			const configured = await customizations.configureSslMcpServer(chosen);
			await syncAgentConfig();
			await agent.reload().catch(() => {});
			if (!disposed) host.emit("customizationsChanged", { scope: "user" });
			return { configured: true, ...configured };
		},
		mcpDelete: async (scope, id) => {
			const removed = await customizations.deleteMcpServer(scope, id);
			if (removed) {
				await syncAgentConfig();
				if (!disposed) host.emit("customizationsChanged", { scope });
			}
			return removed;
		},
		mcpSetTrust: async (id, fingerprint, trusted) => {
			await customizations.setMcpTrust(id, fingerprint, trusted);
			await syncAgentConfig();
			if (!disposed) host.emit("customizationsChanged", { scope: "workspace" });
		},
		themes: () => settings.themes(),
		importTheme: async () => {
			const path = await host.pick("file");
			if (!path) return null;
			const added = await settings.importTheme(path);
			if (!disposed) host.emit("settingsChanged", { scope: "user", kind: "theme" });
			return added;
		},
		// An export is read from where the person says it is: a download is not in the project's folder.
		pickExport: async () => {
			const path = await host.pick("file", EXPORT_TYPES);
			if (!path) return null;
			if (restricted()) {
				need().assertNotGitMetadata(path, "read");
			} else if (isAbsolute(path) && workspace?.findOwner(path)) {
				workspace.assertNotGitMetadata(path, "read");
			}
			return { path, text: await readExport(path) };
		},
		readExport: async (path) => {
			let cleaned = path.trim().replace(/^(["'])(.*)\1$/, "$2");
			if (/^~[\\/]/.test(cleaned)) cleaned = join(homedir(), cleaned.slice(2));
			if (restricted()) {
				if (!isAbsolute(cleaned)) throw new Error(`${path} is not a whole path.`);
				need().assertNotGitMetadata(cleaned, "read");
			} else if (isAbsolute(cleaned) && workspace?.findOwner(cleaned)) {
				workspace.assertNotGitMetadata(cleaned, "read");
			}
			return readExport(path);
		},
		lspSend: async (message) => lsp?.send(message),
		lspRestart: async () => {
			if (disposed) return;
			const seq = openSeq;
			const restartSeq = ++lspRestartSeq;
			const isStale = () => disposed || seq !== openSeq || restartSeq !== lspRestartSeq;
			if (workspace && lsp) {
				// Stop the dying LSP synchronously BEFORE awaiting loadInfo() so no fast-reconnecting
				// browser tab can observe stale "running" state or reuse cached initialize from a dying process (C3-10).
				const prev = lsp;
				lsp = null;
				prev.stop();
				emitLspState({ state: "stopped" });
			}
			if (workspace) emitLspState({ state: "starting" });
			const { lsp: status } = await loadInfo().catch((e) => {
				if (!isStale()) emitLspState({ state: "stopped" });
				throw e;
			});
			if (isStale() || !workspace) return;
			if (!status.ok || !status.path) {
				emitLspState({ state: "failed", message: status.message });
				return;
			}
			const nextLsp = new LspProcess(
				status.path,
				(m) => {
					if (!disposed && seq === openSeq && lsp === nextLsp) host.emit("lsp", m);
				},
				(s) => {
					if (!disposed && seq === openSeq && lsp === nextLsp) emitLspState(s);
				},
				undefined,
				undefined,
				(rawLine) => {
					const line = redactSecrets(rawLine);
					if (!disposed && seq === openSeq && lsp === nextLsp) host.emit("output", { channel: "lsp", text: line });
				},
			);
			lsp = nextLsp;
			nextLsp.start();
		},
		lspState: async () => lspState,
		agent: async (method, args) => {
			if (disposed) throw new Error("backend is disposed");
			if (method !== "status" && method !== "interrupt" && method !== "stop" && method !== "closeSession") {
				await syncAgentConfig();
			}
			if (disposed) throw new Error("backend is disposed");
			return agent.call(method, args);
		},
		agentThreadsList: async (expectedRoot) => {
			if (disposed || !agentThreads || !workspace) return [];
			if (!matchesExpectedWorkspace(expectedRoot)) return [];
			return agentThreads.list();
		},
		agentThreadLoad: async (id, expectedRoot) => {
			if (disposed || !agentThreads || !workspace) return null;
			if (!matchesExpectedWorkspace(expectedRoot)) return null;
			return agentThreads.load(id);
		},
		agentThreadSave: async (thread, expectedRoot) => {
			if (disposed || !agentThreads || !workspace) throw new Error("no workspace open");
			if (!matchesExpectedWorkspace(expectedRoot)) {
				throw new Error("workspace changed before saving agent thread");
			}
			const ws = workspace;
			const store = agentThreads;
			await store.save(thread);
			const savedId = typeof thread?.id === "string" ? thread.id.trim() : "";
			emitPeerAgentThreadsChanged(ws, store, "save", savedId || undefined);
		},
		agentThreadPin: async (id, pinned, expectedRoot) => {
			if (disposed || !agentThreads || !workspace) return false;
			if (!matchesExpectedWorkspace(expectedRoot)) return false;
			const ws = workspace;
			const store = agentThreads;
			const ok = await store.setPinned(id, pinned);
			if (ok) emitPeerAgentThreadsChanged(ws, store, "pin", typeof id === "string" ? id.trim() : undefined);
			return ok;
		},
		agentThreadDelete: async (id, expectedRoot) => {
			if (disposed || !agentThreads || !workspace) return false;
			if (!matchesExpectedWorkspace(expectedRoot)) return false;
			const ws = workspace;
			const store = agentThreads;
			const ok = await store.remove(id);
			if (ok) emitPeerAgentThreadsChanged(ws, store, "delete", typeof id === "string" ? id.trim() : undefined);
			return ok;
		},
		agentThreadsClear: async (keepPinned = true, expectedRoot) => {
			if (disposed || !agentThreads || !workspace) return 0;
			if (!matchesExpectedWorkspace(expectedRoot)) return 0;
			const ws = workspace;
			const store = agentThreads;
			const removed = await store.clear(keepPinned);
			if (removed > 0) emitPeerAgentThreadsChanged(ws, store, "clear");
			return removed;
		},
		agentThreadsImportLegacy: async (threads, expectedRoot) => {
			if (disposed || !agentThreads || !workspace) throw new Error("no workspace open");
			if (!matchesExpectedWorkspace(expectedRoot)) {
				throw new Error("workspace changed before migrating legacy agent threads");
			}
			const ws = workspace;
			const store = agentThreads;
			const imported = await store.importLegacy(threads);
			if (imported > 0) emitPeerAgentThreadsChanged(ws, store, "import");
			return imported;
		},
		terminalProfiles: async () => terminals.profiles(),
		terminalList: async () => terminals.list(),
		terminalCreate: async (req) => {
			if (disposed) throw new Error("backend is disposed");
			if (req !== undefined && (typeof req !== "object" || req === null || Array.isArray(req))) {
				throw new Error("Invalid terminal create request.");
			}
			const ws = need();
			const cwd = req?.cwd !== undefined ? assertSafeWorkspaceHostPath(ws, req.cwd, "open terminal in") : ws.root;
			let isDir = false;
			try {
				isDir = statSync(cwd).isDirectory();
			} catch {
				isDir = false;
			}
			if (!isDir) {
				throw new Error(`Terminal working directory does not exist or is not a directory: ${req?.cwd ?? cwd}`);
			}
			const created = terminals.create({ ...req, cwd }, ws.root);
			host.emit("output", { channel: "studio", text: redactSecrets(`Terminal started: ${created.title} (${created.pty ? "PTY" : "pipe"}) in ${created.cwd}`) });
			return created;
		},
		terminalWrite: async (id, data) => {
			if (disposed || typeof id !== "string" || !id || typeof data !== "string") return;
			terminals.write(id, data);
		},
		terminalResize: async (id, cols, rows) => {
			if (disposed || typeof id !== "string" || !id) return;
			terminals.resize(id, cols, rows);
		},
		terminalKill: async (id) => {
			if (typeof id !== "string" || !id) return;
			terminals.kill(id);
		},
		debugState: async () => debug.currentState(),
		debugHealth: async (backendKind, authSecret) => {
			if (disposed) throw new Error("backend is disposed");
			await syncAgentConfig();
			if (disposed) throw new Error("backend is disposed");
			return debug.health(backendKind, authSecret);
		},
		debugLaunch: async (request) => {
			if (disposed) throw new Error("backend is disposed");
			const seq = ++debugLaunchSeq;
			await syncAgentConfig();
			if (disposed) throw new Error("backend is disposed");
			if (seq !== debugLaunchSeq) return debug.currentState();
			return debug.launch(request);
		},
		debugStop: async () => {
			debugLaunchSeq++;
			await debug.stop();
		},
		debugContinue: async () => {
			if (disposed) return;
			await debug.continue();
		},
		debugPause: async () => {
			if (disposed) return;
			await debug.pause();
		},
		debugStepOver: async () => {
			if (disposed) return;
			await debug.stepOver();
		},
		debugStepInto: async () => {
			if (disposed) return;
			await debug.stepInto();
		},
		debugStepOut: async () => {
			if (disposed) return;
			await debug.stepOut();
		},
		debugStepBack: async () => {
			if (disposed) return;
			await debug.stepBack();
		},
		debugReplayJump: async (stepIndex) => {
			if (disposed) return;
			await debug.replayJump(stepIndex);
		},
		debugSetBreakpoints: async (path, breakpoints) => {
			if (disposed) throw new Error("backend is disposed");
			return debug.setBreakpoints(path, breakpoints);
		},
		debugScopes: async (frameId) => {
			if (disposed) return [];
			return debug.scopes(frameId);
		},
		debugVariables: async (variablesReference) => {
			if (disposed) return [];
			return debug.variables(variablesReference);
		},
		debugEvaluate: async (expression, frameId, context) => {
			if (disposed) return { result: "", variablesReference: 0 };
			return debug.evaluate(expression, frameId, context);
		},
		debugPersistedLoad: async (expectedRoot) => {
			if (disposed || !debugStore) return emptyDebugPersistedState();
			return debugStore.load(expectedRoot);
		},
		debugPersistedSave: async (next, expectedRoot) => {
			if (disposed || !debugStore) return;
			await debugStore.save(next, expectedRoot);
		},
		clipboard: async (text) => {
			if (!host.clipboard) return false;
			host.clipboard(text);
			return true;
		},
		clipboardHeld: async (withHtml) => (host.clipboardText ? { plain: host.clipboardText() ?? "", html: withHtml ? ((await host.files?.html()) ?? "") : "" } : null),
		windowTitle: async (text) => host.title?.(text),
		selftestNote: async (report) => {
			const path = process.env.SSL_STUDIO_SELFTEST;
			if (path) await writeSelftestReport(path, report);
		},
		selftestDone: async (report) => {
			const path = process.env.SSL_STUDIO_SELFTEST;
			if (!path) return;
			await titleChecked(report as Record<string, unknown>);
			await writeSelftestReport(path, report);
			// The run is over and nobody is there to answer, so what it left unsaved is not asked about, as it is not after
			// "Discard changes". The long run leaves two files unsaved (the plan it rebuilt, and the script built from
			// it): its quit was refused, and the app stood with the question until the runner's time limit stopped it,
			// whether its steps had passed or not.
			closing = true;
			unsaved = 0;
			if (selftestQuitTimer !== undefined) clearTimeout(selftestQuitTimer);
			selftestQuitTimer = setTimeout(() => {
				selftestQuitTimer = undefined;
				if (!disposed) host.quit();
			}, 300);
		},
	};

	const ready = initial ? openTarget(initial).catch((e) => console.error(e)) : Promise.resolve();
	return {
		api,
		ready,
		/**
		 * Asked when the window is about to close. With nothing unsaved the answer is yes. With unsaved edits it is
		 * no, this once: the view is sent for, has the text of what is unsaved kept in the app's own files, and closes
		 * the app itself, which takes a moment and asks nothing (ADR 0042). The text comes back, still unsaved, when
		 * the folder is opened again. Only where it could not be kept does the view ask what to do (ADR 0009).
		 *
		 * The answer is also no while a view may hold text still being typed: this cannot wait for the view, so the
		 * count it answers from is the one from before that text is in its document. The view puts it there first.
		 *
		 * A view that was sent for a while ago and has said nothing since is not there to answer (it crashed, or
		 * hangs): the window is let go on a later request. What it kept as the text was typed is what there is then,
		 * which is all but the last moment. Not while keeping fails: then nothing vouches for the text, and the window
		 * stays until the view has answered, as it did before any text was kept.
		 */
		mayClose: () => {
			if (closing || (!unsaved && !typing)) return true;
			if (askedToClose && Date.now() - askedToClose > VIEW_ANSWERS_WITHIN && !(unsaved && keepFailed)) return true;
			askedToClose ||= Date.now();
			host.emit("closeRequested", {});
			return false;
		},
		dispose: () => {
			if (disposed) return;
			disposed = true;
			openSeq++;
			debugLaunchSeq++;
			lspRestartSeq++;
			infoSeq++;
			info = null;
			workspace?.close();
			workspace = null;
			holdOnly(null);
			closeAllHistories();
			disposeAllGit();
			agentThreads?.close();
			agentThreads = null;
			debugStore?.close();
			debugStore = null;
			debug.dispose();
			lsp?.stop();
			lsp = null;
			if (selftestQuitTimer !== undefined) {
				clearTimeout(selftestQuitTimer);
				selftestQuitTimer = undefined;
			}
			terminals.disposeAll();
			agent.dispose();
		},
	};
}

/** Runs one call from the UI and returns a reply, errors included. */
export async function dispatch(api: BackendApi, method: string, args: unknown[]) {
	if (typeof method !== "string" || !Object.hasOwn(api, method)) {
		throw new Error(`unknown method: ${String(method)}`);
	}
	if (!Array.isArray(args)) {
		throw new Error(`invalid arguments for ${method}`);
	}
	const fn = (api as unknown as Record<string, unknown>)[method];
	if (typeof fn !== "function") throw new Error(`unknown method: ${method}`);
	return fn(...args);
}
