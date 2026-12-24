// Pure multi-root workspace file parser/serializer (.ssl-workspace & .code-workspace)
// and longest-prefix path routing helpers shared by src/bun/ and src/view/ (ADR 0056).
import { parseJsonc } from "./jsonc";
import { baseName, collapsePath, dirName, isInside, joinPath, relativePath, relativeTo, resolvePath } from "./paths";
import type { Settings, Workspace, WorkspaceFolder } from "./protocol";

export const WORKSPACE_FILE_EXT = ".ssl-workspace";
export const WORKSPACE_FILE_EXTS = [".ssl-workspace", ".code-workspace"] as const;

export function isWorkspaceFilePath(path: string | null | undefined): boolean {
	if (!path) return false;
	const lower = path.trim().toLowerCase();
	return WORKSPACE_FILE_EXTS.some((ext) => lower.endsWith(ext));
}

/** Strips `.ssl-workspace` / `.code-workspace` suffix for clean workspace display titles. */
export function workspaceFileDisplayName(filePath: string): string {
	const base = baseName(filePath);
	const stripped = base.replace(/\.(?:ssl|code)-workspace$/i, "").trim();
	return stripped || base || "Workspace";
}

/** Normalizes a path for case/separator-aware comparison across Linux, macOS, and Windows. */
function normKey(p: string): string {
	return collapsePath(p) || "/";
}

/** True when `p` is an absolute POSIX, Windows drive, rooted backslash, or UNC path. */
export function isAbsolutePath(p: string): boolean {
	return p.startsWith("/") || p.startsWith("\\") || /^[a-zA-Z]:[\\/]/.test(p);
}

/** Resolves a folder entry's `path` relative to the directory containing a `.ssl-workspace` / `.code-workspace` file. */
export function resolveWorkspaceFolderPath(workspaceFileDir: string, entryPath: string): string {
	const trimmed = entryPath.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("\\") && !trimmed.startsWith("\\\\")) {
		const drive = /^([a-zA-Z]:)/.exec(workspaceFileDir);
		if (drive) return resolvePath(`${drive[1]}\\`, trimmed.slice(1));
		return trimmed;
	}
	if (isAbsolutePath(trimmed)) return trimmed;
	return resolvePath(workspaceFileDir, trimmed);
}

export type RawWorkspaceFolderEntry = {
	path: string;
	name?: string;
	primary?: boolean;
	readOnly?: boolean;
	[extra: string]: unknown;
};

export type ParsedWorkspaceFile = {
	folders: {
		rawPath: string;
		resolvedPath: string;
		name?: string;
		primary: boolean;
		readOnly: boolean;
		extras: Record<string, unknown>;
	}[];
	settings: Partial<Settings>;
	/** Top-level unknown fields preserved from VS Code `.code-workspace` files on round-trip. */
	extras: Record<string, unknown>;
};

const UNSAFE_OBJ_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainRecord(v: unknown): v is Record<string, unknown> {
	return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

/**
 * Parses a `.ssl-workspace` or `.code-workspace` JSONC file.
 * Preserves unknown top-level and per-folder fields so VS Code workspace files round-trip cleanly.
 * Guarantees at most one `primary` folder (falling back to index 0 when folders are non-empty).
 */
export function parseWorkspaceFile(rawText: string, workspaceFilePath: string): ParsedWorkspaceFile {
	const parsed = parseJsonc(rawText);
	if (!isPlainRecord(parsed)) {
		throw new Error("Workspace file must contain a JSON object.");
	}
	if (!Array.isArray(parsed.folders)) {
		throw new Error("Workspace file must contain a \"folders\" array.");
	}
	const baseDir = dirName(workspaceFilePath);
	const seen = new Set<string>();
	const folders: ParsedWorkspaceFile["folders"] = [];
	let primaryIdx = -1;

	for (const item of parsed.folders) {
		if (!isPlainRecord(item)) continue;
		const rawPath = typeof item.path === "string" ? item.path.trim() : "";
		if (!rawPath) continue;
		const resolvedPath = resolveWorkspaceFolderPath(baseDir, rawPath);
		if (!resolvedPath) continue;
		const key = normKey(resolvedPath);
		if (seen.has(key)) continue;
		seen.add(key);

		const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : undefined;
		const wantPrimary = item.primary === true;
		const readOnly = item.readOnly === true;
		const extras: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(item)) {
			if (UNSAFE_OBJ_KEYS.has(k) || k === "path" || k === "name" || k === "primary" || k === "readOnly") continue;
			extras[k] = v;
		}
		if (wantPrimary && primaryIdx < 0) primaryIdx = folders.length;
		folders.push({ rawPath, resolvedPath, name, primary: false, readOnly, extras });
	}

	if (folders.length > 0) {
		const idx = primaryIdx >= 0 ? primaryIdx : 0;
		folders[idx]!.primary = true;
	}

	const settings: Record<string, unknown> = {};
	if (isPlainRecord(parsed.settings)) {
		for (const [k, v] of Object.entries(parsed.settings)) {
			if (UNSAFE_OBJ_KEYS.has(k)) continue;
			settings[k] = v;
		}
	}

	const extras: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(parsed)) {
		if (UNSAFE_OBJ_KEYS.has(k) || k === "folders" || k === "settings") continue;
		extras[k] = v;
	}

	return { folders, settings: settings as Partial<Settings>, extras };
}

/**
 * Formats a folder's path for storage inside `workspaceFilePath`: prefers relative paths
 * when on the same root/drive (matching VS Code's `.code-workspace` convention) and falls
 * back to absolute paths across drives or UNC shares.
 */
export function formatFolderPathForWorkspaceFile(workspaceFilePath: string, folderPath: string): string {
	const baseDir = dirName(workspaceFilePath);
	const rel = relativePath(baseDir, folderPath);
	if (!rel) return ".";
	// If `relativePath` returned an absolute path (different Windows drives / UNC), keep it verbatim.
	if (isAbsolutePath(rel)) return folderPath;
	return rel.startsWith(".") ? rel : `./${rel}`;
}

/**
 * Serializes folders, settings, and preserved extra keys into formatted JSON for `.ssl-workspace` / `.code-workspace`.
 */
export function serializeWorkspaceFile(
	workspaceFilePath: string,
	folders: readonly WorkspaceFolder[],
	settings: Partial<Settings> = {},
	options: {
		extras?: Record<string, unknown>;
		folderExtrasByKey?: ReadonlyMap<string, Record<string, unknown>>;
		rawPathsByKey?: ReadonlyMap<string, string>;
	} = {},
): string {
	const normalized = normalizeWorkspaceFolders(folders);
	const rawPathsByNormKey = new Map<string, string>();
	if (options.rawPathsByKey) {
		for (const [k, v] of options.rawPathsByKey) rawPathsByNormKey.set(normKey(k), v);
	}
	const folderExtrasByNormKey = new Map<string, Record<string, unknown>>();
	if (options.folderExtrasByKey) {
		for (const [k, v] of options.folderExtrasByKey) folderExtrasByNormKey.set(normKey(k), v);
	}
	const serializedFolders = normalized.map((f) => {
		const key = normKey(f.path);
		const existingRaw = rawPathsByNormKey.get(key);
		const pathOut = existingRaw || formatFolderPathForWorkspaceFile(workspaceFilePath, f.path);
		const entry: Record<string, unknown> = { path: pathOut };
		const defaultBase = baseName(f.path);
		if (f.name && f.name !== defaultBase) entry.name = f.name;
		if (f.primary) entry.primary = true;
		if (f.readOnly) entry.readOnly = true;
		const fExtras = folderExtrasByNormKey.get(key);
		if (fExtras) {
			for (const [k, v] of Object.entries(fExtras)) {
				if (UNSAFE_OBJ_KEYS.has(k) || k === "path" || k === "name" || k === "primary" || k === "readOnly") continue;
				entry[k] = v;
			}
		}
		return entry;
	});

	const doc: Record<string, unknown> = {
		folders: serializedFolders,
	};
	if (Object.keys(settings).length > 0) {
		doc.settings = settings;
	}
	if (options.extras) {
		for (const [k, v] of Object.entries(options.extras)) {
			if (UNSAFE_OBJ_KEYS.has(k) || k === "folders" || k === "settings") continue;
			doc[k] = v;
		}
	}
	return JSON.stringify(doc, null, 2) + "\n";
}

/**
 * Normalizes a folder list: deduplicates by path, fills default `name`, and guarantees
 * exactly one folder has `primary: true` whenever the list is non-empty.
 */
export function normalizeWorkspaceFolders(folders: readonly WorkspaceFolder[]): WorkspaceFolder[] {
	const out: WorkspaceFolder[] = [];
	const seen = new Set<string>();
	let primaryIdx = -1;
	for (const f of folders) {
		const path = f.path.trim();
		if (!path) continue;
		const k = normKey(path);
		if (seen.has(k)) continue;
		seen.add(k);
		const name = (f.name || baseName(path) || path).trim();
		if (f.primary && primaryIdx < 0) primaryIdx = out.length;
		out.push({
			path,
			name,
			...(f.readOnly ? { readOnly: true } : {}),
		});
	}
	if (out.length > 0) {
		const idx = primaryIdx >= 0 ? primaryIdx : 0;
		out[idx] = { ...out[idx]!, primary: true };
	}
	return out;
}

/** Always returns the non-empty normalized folder list for a `Workspace` (compatible with single-root mocks). */
export function workspaceFoldersOf(workspace: Workspace | null | undefined): WorkspaceFolder[] {
	if (!workspace) return [];
	if (workspace.folders && workspace.folders.length > 0) {
		return normalizeWorkspaceFolders(workspace.folders);
	}
	return [{ path: workspace.root, name: workspace.name || baseName(workspace.root), primary: true }];
}

/** Returns the single Primary folder of `workspace`, or `null` when no workspace is open. */
export function primaryFolderOf(workspace: Workspace | null | undefined): WorkspaceFolder | null {
	const folders = workspaceFoldersOf(workspace);
	return folders.find((f) => f.primary) ?? folders[0] ?? null;
}

/** Stable identity key for persisting workspace-wide UI/session state across secondary folder edits. */
export function workspaceKeyOf(workspace: Workspace | null | undefined): string {
	if (!workspace) return "";
	if (workspace.id) return workspace.id;
	if (workspace.workspaceFile) return normKey(workspace.workspaceFile);
	const primary = primaryFolderOf(workspace);
	return normKey(primary?.path ?? workspace.root);
}

/**
 * Finds the workspace folder owning `targetPath` using **longest-prefix containment**
 * so nested roots (`/repo` + `/repo/frozen`) always match the most specific root.
 */
export function folderForPath(folders: readonly WorkspaceFolder[], targetPath: string | null | undefined): WorkspaceFolder | null {
	if (!targetPath || !folders.length) return null;
	let best: WorkspaceFolder | null = null;
	let bestLen = -1;
	for (const folder of folders) {
		if (!isInside(folder.path, targetPath)) continue;
		const len = normKey(folder.path).length;
		if (len > bestLen) {
			best = folder;
			bestLen = len;
		}
	}
	return best;
}

/** True when `targetPath` is inside ANY folder of `folders`. */
export function isInsideAnyRoot(folders: readonly WorkspaceFolder[], targetPath: string | null | undefined): boolean {
	return folderForPath(folders, targetPath) !== null;
}

/**
 * Finds the enclosing read-only workspace folder governing `targetPath` (ADR 0056).
 * Fails closed across all descendants: returns the outermost (shortest-prefix) enclosing
 * read-only folder so unlock flows always target an active enclosing lock cleanly.
 */
export function readOnlyFolderForPath(folders: readonly WorkspaceFolder[], targetPath: string | null | undefined): WorkspaceFolder | null {
	if (!targetPath || !folders.length) return null;
	let best: WorkspaceFolder | null = null;
	let bestLen = Infinity;
	for (const folder of folders) {
		if (!folder.readOnly || !isInside(folder.path, targetPath)) continue;
		const len = normKey(folder.path).length;
		if (len < bestLen) {
			best = folder;
			bestLen = len;
		}
	}
	return best;
}

/**
 * True when `targetPath` falls inside ANY read-only workspace folder (ADR 0056).
 * Fails closed across all descendants: if an enclosing parent root is read-only,
 * nested child roots cannot carve out writability beneath it.
 */
export function isPathInReadOnlyFolder(folders: readonly WorkspaceFolder[], targetPath: string | null | undefined): boolean {
	return readOnlyFolderForPath(folders, targetPath) !== null;
}

/** True when two workspace IDs/paths refer to the same workspace across slash and Windows drive-letter casing. */
export function sameWorkspaceId(a: string | null | undefined, b: string | null | undefined): boolean {
	if (!a || !b) return false;
	if (a === b) return true;
	return normKey(a) === normKey(b);
}

/**
 * True when `targetPath` equals OR is an ancestor directory containing any workspace root.
 * Used to forbid renaming, moving, or trashing any root folder (or its enclosing folder in nested-root setups).
 */
export function holdsAnyWorkspaceRoot(folders: readonly WorkspaceFolder[], targetPath: string | null | undefined): boolean {
	if (!targetPath) return false;
	return folders.some((f) => isInside(targetPath, f.path));
}

/**
 * Formats `targetPath` cleanly relative to its owning workspace folder:
 * - Single-folder workspace: `src/DueDates/Availability.ssl`
 * - Multi-folder workspace: `<folderName>/src/DueDates/Availability.ssl` (disambiguates identical paths across roots).
 */
export function relativeInWorkspace(folders: readonly WorkspaceFolder[], targetPath: string): string {
	const owner = folderForPath(folders, targetPath);
	if (!owner) return targetPath;
	const rel = relativeTo(owner.path, targetPath);
	if (folders.length <= 1) return rel;
	return rel ? `${owner.name}/${rel}` : owner.name;
}

/** The path that `relativeInWorkspace` names so: with several folders the first part is a folder's name, and without one it is in the primary folder. */
export function pathInWorkspace(folders: readonly WorkspaceFolder[], rel: string): string {
	const [head, ...rest] = rel.split("/");
	const named = folders.length > 1 && rest.length ? folders.find((f) => f.name.toLowerCase() === head!.toLowerCase()) : undefined;
	return named ? joinPath(named.path, rest.join("/")) : joinPath((folders.find((f) => f.primary) ?? folders[0])?.path ?? "", rel);
}

/** Builds a display name for an untitled or saved workspace. */
export function workspaceDisplayName(folders: readonly WorkspaceFolder[], workspaceFile?: string): string {
	if (workspaceFile) return workspaceFileDisplayName(workspaceFile);
	const normalized = normalizeWorkspaceFolders(folders);
	const primary = normalized.find((f) => f.primary) ?? normalized[0];
	if (!primary) return "Workspace";
	return normalized.length > 1 ? `${primary.name} (Workspace)` : primary.name;
}
