// Multi-root workspace coordinator (ADR 0056): manages an ordered list of
// WorkspaceFiles roots with one Primary folder, per-folder Read-Only locks,
// longest-realpath routing, deduplicated walking/watching/searching, and
// .ssl-workspace / .code-workspace JSONC persistence.
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Entry, FileText, FolderMoved, SearchHit, SearchScan, Settings, Unwatched, Workspace, WorkspaceFolder } from "../shared/protocol";
import type { OpenText, SearchOptions } from "../shared/searchPattern";
import {
	parseWorkspaceFile,
	serializeWorkspaceFile,
	workspaceDisplayName,
} from "../shared/workspaceFile";
import { renameReplacing } from "./atomic";
import { Serial } from "./serial";
import { atomicWrite, stripUserOnly } from "./settings";
import { fileKey, hasDotGitPathSegment, heldAcrossPaths, isGitMetadataPath, isPathInsideRoot, markProcessOwnWrite, resolveRealPath, WorkspaceFiles } from "./workspace";

const withSep = (p: string) => (p.endsWith(sep) ? p : p + sep);
/** Whether a path is in a folder or the folder itself, by their real names: neither has to be there any more. */
const isWithin = (folder: string, path: string) => withSep(fileKey(path)).startsWith(withSep(fileKey(folder)));
const SEARCH_LIMIT = 2000;
const workspaceFileSaves = new Serial();

export type ManagedWorkspaceFolder = {
	path: string;
	/** Where the folder is, of one that is opened by a link: as `WorkspaceFiles` has it, which asks again when the link was turned. */
	readonly realRoot: string;
	name: string;
	primary: boolean;
	readOnly: boolean;
	files: WorkspaceFiles;
};

function normCompare(p: string): string {
	const cleaned = resolve(p);
	return process.platform === "win32" || process.platform === "darwin" ? cleaned.toLowerCase() : cleaned;
}

export class WorkspaceCollection {
	private _closed = false;
	/** Overridable only in fault-injection tests to simulate mid-copy / EEXIST races during cross-root operations. */
	static copyEntries = cpSync;
	private _folders: ManagedWorkspaceFolder[];
	private _workspaceFile?: string;
	private _extras: Record<string, unknown>;
	private _folderExtras = new Map<string, Record<string, unknown>>();
	private _rawPaths = new Map<string, string>();
	private _watchCb?: (path: string, moved?: FolderMoved) => void;
	private _gitCb?: () => void;
	private _unwatchedCb?: () => void;
	private _replacedCb?: (folders: string[]) => void;
	private _again?: Promise<void>;
	/** Per-instance async queue serializing folder/workspace mutations + persist + rollback atomically (C2-D8). */
	private _mutationQueue: Promise<unknown> = Promise.resolve();

	private serializeMutation<T>(fn: () => Promise<T>): Promise<T> {
		const next = this._mutationQueue.then(fn, fn);
		this._mutationQueue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	private constructor(
		folders: ManagedWorkspaceFolder[],
		options: {
			workspaceFile?: string;
			extras?: Record<string, unknown>;
			folderExtras?: Map<string, Record<string, unknown>>;
			rawPaths?: Map<string, string>;
		} = {},
	) {
		if (!folders.length) throw new Error("Workspace must contain at least one folder.");
		this._folders = folders;
		this._workspaceFile = options.workspaceFile ? resolve(options.workspaceFile) : undefined;
		this._extras = options.extras ?? {};
		if (options.folderExtras) this._folderExtras = options.folderExtras;
		if (options.rawPaths) this._rawPaths = options.rawPaths;
		this.ensureSinglePrimary();
	}

	static fromFolder(rootPath: string, options?: { readOnly?: boolean; name?: string } | null): WorkspaceCollection {
		const opts = options ?? {};
		const wf = new WorkspaceFiles(rootPath);
		return new WorkspaceCollection([
			{
				path: wf.root,
				get realRoot() {
					return wf.realRoot;
				},
				name: opts.name?.trim() || basename(wf.root),
				primary: true,
				readOnly: Boolean(opts.readOnly),
				files: wf,
			},
		]);
	}

	static fromFolders(
		entries: readonly { path: string; name?: string; primary?: boolean; readOnly?: boolean }[],
		workspaceFile?: string,
		meta?: {
			extras?: Record<string, unknown>;
			folderExtras?: Map<string, Record<string, unknown>>;
			rawPaths?: Map<string, string>;
		},
	): WorkspaceCollection {
		const seen = new Set<string>();
		const managed: ManagedWorkspaceFolder[] = [];
		try {
			for (const e of entries) {
				const wf = new WorkspaceFiles(e.path);
				const rk = fileKey(wf.realRoot);
				if (seen.has(rk)) {
					wf.close();
					continue;
				}
				seen.add(rk);
				managed.push({
					path: wf.root,
					get realRoot() {
					return wf.realRoot;
				},
					name: e.name?.trim() || basename(wf.root),
					primary: Boolean(e.primary),
					readOnly: Boolean(e.readOnly),
					files: wf,
				});
			}
			if (!managed.length) throw new Error("No valid folders found for workspace.");
			return new WorkspaceCollection(managed, { workspaceFile, ...meta });
		} catch (err) {
			for (const m of managed) m.files.close();
			throw err;
		}
	}

	static async fromWorkspaceFile(filePath: string): Promise<{ collection: WorkspaceCollection; missingFolders: string[] }> {
		const resolvedFile = resolve(filePath);
		const st = statSync(resolvedFile);
		if (!st.isFile()) throw new Error(`Not a workspace file: ${filePath}`);
		const rawText = await Bun.file(resolvedFile).text();
		const parsed = parseWorkspaceFile(rawText, resolvedFile);
		if (!parsed.folders.length) {
			throw new Error(`Workspace file ${basename(resolvedFile)} has no folders.`);
		}

		const missingFolders: string[] = [];
		const validEntries: { path: string; name?: string; primary?: boolean; readOnly?: boolean }[] = [];
		const folderExtras = new Map<string, Record<string, unknown>>();
		const rawPaths = new Map<string, string>();

		for (const f of parsed.folders) {
			try {
				if (!statSync(f.resolvedPath).isDirectory()) {
					missingFolders.push(f.resolvedPath);
					continue;
				}
			} catch {
				missingFolders.push(f.resolvedPath);
				continue;
			}
			const k = normCompare(f.resolvedPath);
			if (Object.keys(f.extras).length) folderExtras.set(k, f.extras);
			rawPaths.set(k, f.rawPath);
			validEntries.push({
				path: f.resolvedPath,
				name: f.name,
				primary: f.primary,
				readOnly: f.readOnly,
			});
		}

		if (!validEntries.length) {
			throw new Error(`None of the folders in ${basename(resolvedFile)} exist on disk.`);
		}

		const collection = WorkspaceCollection.fromFolders(validEntries, resolvedFile, {
			extras: parsed.extras,
			folderExtras,
			rawPaths,
		});
		return { collection, missingFolders };
	}

	private ensureSinglePrimary() {
		let idx = this._folders.findIndex((f) => f.primary);
		if (idx < 0) idx = 0;
		for (let i = 0; i < this._folders.length; i++) {
			this._folders[i]!.primary = i === idx;
		}
	}

	get folders(): readonly ManagedWorkspaceFolder[] {
		return this._folders;
	}

	get primary(): ManagedWorkspaceFolder {
		return this._folders.find((f) => f.primary) ?? this._folders[0]!;
	}

	/** Primary folder root path (for backward-compatible single-root APIs like Project/Docs). */
	get root(): string {
		return this.primary.path;
	}

	/** Stable identity path for workspace-wide SQLite / tab persistence (workspace file when saved, else primary root). */
	get id(): string {
		return this._workspaceFile ?? this.primary.path;
	}

	get workspaceFile(): string | undefined {
		return this._workspaceFile;
	}

	get roots(): string[] {
		return this._folders.map((f) => f.path);
	}

	toWorkspace(): Workspace {
		const folders: WorkspaceFolder[] = this._folders.map((f) => ({
			path: f.path,
			name: f.name,
			...(f.primary ? { primary: true } : {}),
			...(f.readOnly ? { readOnly: true } : {}),
		}));
		return {
			id: this.id,
			root: this.primary.path,
			name: workspaceDisplayName(folders, this._workspaceFile),
			...(this._workspaceFile ? { workspaceFile: this._workspaceFile } : {}),
			folders,
			...(this.unwatched.length ? { unwatched: this.unwatched } : {}),
		};
	}

	/** Finds a managed folder by its root path (matching lexical or resolved real root). */
	findFolderByRoot(rootPath: string): ManagedWorkspaceFolder | null {
		const targetKey = fileKey(resolve(rootPath));
		let realTargetKey: string | null = null;
		try {
			realTargetKey = fileKey(realpathSync.native(resolve(rootPath)));
		} catch {
			// Folder may no longer exist on disk.
		}
		for (const f of this._folders) {
			if (fileKey(f.path) === targetKey || (realTargetKey && fileKey(f.realRoot) === realTargetKey)) {
				return f;
			}
		}
		return null;
	}

	/**
	 * Finds the workspace folder owning `targetPath` using longest real-root containment,
	 * verifying each candidate through `WorkspaceFiles.inside()`.
	 */
	findOwner(targetPath: string): ManagedWorkspaceFolder | null {
		let best: ManagedWorkspaceFolder | null = null;
		let bestLen = -1;
		for (const folder of this._folders) {
			try {
				folder.files.inside(targetPath);
			} catch {
				continue;
			}
			const len = folder.realRoot.length;
			if (len > bestLen) {
				best = folder;
				bestLen = len;
			}
		}
		return best;
	}

	/**
	 * A real path, as the open folder it is in is named here; null when it is in none. A folder opened through a link, or by
	 * the short name Windows has for it, is not found by its real path.
	 */
	nameHere(real: string): string | null {
		const owner = this._folders.filter((folder) => isPathInsideRoot(folder.realRoot, real, false)).toSorted((a, b) => b.realRoot.length - a.realRoot.length)[0];
		return owner ? join(owner.path, relative(owner.realRoot, real)) : null;
	}

	ownerOf(targetPath: string): ManagedWorkspaceFolder {
		const owner = this.findOwner(targetPath);
		if (!owner) throw new Error(`outside the workspace: ${targetPath}`);
		return owner;
	}

	/** Validates `targetPath` is inside at least one open folder and returns its resolved path. */
	inside(targetPath: string): string {
		const owner = this.ownerOf(targetPath);
		return owner.files.inside(targetPath);
	}

	isInside(targetPath: string): boolean {
		return this.findOwner(targetPath) !== null;
	}

	/**
	 * Fail-closed read-only check (ADR 0056): resolves the real filesystem target of `targetPath`
	 * (following symlinks) and fails closed whenever ANY read-only workspace folder encloses it.
	 * Prevents writing into a read-only folder via a parent writable root, a nested writable child
	 * beneath a read-only parent, or a symlink.
	 */
	readOnlyOwner(targetPath: string): ManagedWorkspaceFolder | null {
		const full = resolve(targetPath);
		let resolvedReal: string | null = null;
		try {
			resolvedReal = resolveRealPath(full, targetPath);
		} catch {
			// Broken/cyclic symlink or EACCES: fall back to lexical prefix containment below.
		}
		const fullNorm = normCompare(full);
		let best: ManagedWorkspaceFolder | null = null;
		let bestLen = -1;
		for (const folder of this._folders) {
			if (!folder.readOnly) continue;
			const realMatches = resolvedReal !== null && isPathInsideRoot(folder.realRoot, resolvedReal, false);
			const folderNorm = normCompare(folder.path);
			const lexMatches =
				isPathInsideRoot(folder.path, full, false) ||
				(resolvedReal === null && (fullNorm === folderNorm || fullNorm.startsWith(withSep(folderNorm))));
			if (!realMatches && !lexMatches) continue;
			const len = realMatches ? folder.realRoot.length : folder.path.length;
			if (len > bestLen) {
				best = folder;
				bestLen = len;
			}
		}
		return best;
	}

	private readOnlyWorkspaceFileError(): Error {
		const name = this._workspaceFile ? basename(this._workspaceFile) : "workspace file";
		return new Error(
			`Workspace file "${name}" is inside a read-only folder. Unlock that folder or use Save Workspace As… to save workspace changes.`,
		);
	}

	isReadOnly(targetPath: string): boolean {
		return this.readOnlyOwner(targetPath) !== null;
	}

	/** Refuses any path that addresses `.git` metadata inside an open folder (lexically or via symlink target, fail-closed; D5/D6/D7/D8). */
	assertNotGitMetadata(targetPath: string, action = "modify"): string {
		const full = this.inside(targetPath);
		const owner = this.findOwner(full);
		if (!owner) throw new Error(`outside the workspace: ${targetPath}`);
		if (isGitMetadataPath(owner.path, owner.realRoot, full)) {
			throw new Error(`cannot ${action} Git repository metadata (.git)`);
		}
		for (const folder of this._folders) {
			if (folder === owner) continue;
			if (isGitMetadataPath(folder.path, folder.realRoot, full)) {
				throw new Error(`cannot ${action} Git repository metadata (.git)`);
			}
		}
		return full;
	}

	/** Asserts the collection is still open, `targetPath` is inside the workspace, not read-only, and not `.git` metadata. Returns resolved path. */
	assertWritable(targetPath: string, action = "modify"): string {
		// A closed (switched-away or disposed) workspace takes no more mutations, including ones queued behind a lock (C3-2b).
		if (this._closed) throw new Error("Workspace closed or changed.");
		const full = this.inside(targetPath);
		const ro = this.readOnlyOwner(full);
		if (ro) {
			throw new Error(`"${ro.name}" is marked read-only. Unlock the folder to make changes.`);
		}
		this.assertNotGitMetadata(full, action);
		return full;
	}

	/** True when `targetPath` equals or is an ancestor directory containing any open workspace folder root. */
	holdsRoot(targetPath: string): boolean {
		const full = resolve(targetPath);
		let realTarget = full;
		try {
			realTarget = resolveRealPath(full, targetPath);
		} catch {
			// Use lexical fallback.
		}
		for (const f of this._folders) {
			if (isPathInsideRoot(full, f.path, false) || isPathInsideRoot(realTarget, f.realRoot, false)) {
				return true;
			}
		}
		return false;
	}

	list(dir: string): Entry[] {
		return this.ownerOf(dir).files.list(dir);
	}

	*files(): Generator<string> {
		const seen = new Set<string>();
		for (const folder of this._folders) {
			for (const p of folder.files.files()) {
				const k = fileKey(p);
				if (seen.has(k)) continue;
				seen.add(k);
				yield p;
			}
		}
	}

	async read(path: string): Promise<FileText> {
		if (this._closed) throw new Error("Workspace closed or changed.");
		const full = this.assertNotGitMetadata(path, "read");
		return this.ownerOf(full).files.read(full, () => {
			if (this._closed) throw new Error("Workspace closed or changed.");
			this.assertNotGitMetadata(full, "read");
		});
	}

	async image(path: string) {
		if (this._closed) throw new Error("Workspace closed or changed.");
		const full = this.assertNotGitMetadata(path, "read");
		return this.ownerOf(full).files.image(full, () => {
			if (this._closed) throw new Error("Workspace closed or changed.");
			this.assertNotGitMetadata(full, "read");
		});
	}

	write(path: string, text: string, asText = false, encoding?: string) {
		const full = this.assertWritable(path, "write");
		return this.ownerOf(full).files.write(full, text, asText, encoding, () => {
			this.assertWritable(full, "write");
		});
	}

	/** `check` may refuse it at the last moment, when nothing else can come between. */
	writeBytes(path: string, bytes: Uint8Array, check?: () => void) {
		const full = this.assertWritable(path, "write");
		return this.ownerOf(full).files.writeBytes(full, bytes, () => {
			this.assertWritable(full, "write");
			check?.();
		});
	}

	async writeImage(path: string, base64: string) {
		const full = this.assertWritable(path, "write");
		return this.ownerOf(full).files.writeImage(full, base64, () => {
			this.assertWritable(full, "write");
		});
	}

	alone<T>(path: string, work: (write: (text: string, asText?: boolean, encoding?: string) => Promise<{ mtime: number }>) => Promise<T> | T, action = "modify"): Promise<T> {
		const full = this.assertWritable(path, action);
		return this.ownerOf(full).files.alone(full, work, () => {
			this.assertWritable(full, action);
		});
	}

	create(path: string, kind: "file" | "dir") {
		const full = this.assertWritable(path, "create");
		return this.ownerOf(full).files.create(full, kind, () => {
			this.assertWritable(full, "create");
		});
	}

	async rename(from: string, to: string): Promise<void> {
		const srcFull = this.assertWritable(from, "rename");
		const dstFull = this.assertWritable(to, "rename");
		const assertRenameAllowed = () => {
			this.assertWritable(srcFull, "rename");
			this.assertWritable(dstFull, "rename");
			if (this.holdsRoot(srcFull) || this.holdsRoot(dstFull)) {
				throw new Error("cannot rename a workspace root folder");
			}
		};
		assertRenameAllowed();
		const srcOwner = this.ownerOf(srcFull);
		const dstOwner = this.ownerOf(dstFull);
		if (srcOwner === dstOwner) {
			return srcOwner.files.rename(srcFull, dstFull, assertRenameAllowed);
		}
		// Cross-folder rename between two writable roots, serialized via shared write locks (`heldAcrossPaths`).
		const srcKey = fileKey(srcFull);
		const dstKey = fileKey(dstFull);
		if (dstKey === srcKey || dstKey.startsWith(withSep(srcKey))) {
			throw new Error(`${basename(srcFull)} cannot be moved into itself`);
		}
		await heldAcrossPaths(
			[srcFull, dstFull],
			async () => {
				assertRenameAllowed();
				let exists = false;
				try {
					lstatSync(dstFull);
					exists = true;
				} catch (e: any) {
					if (e?.code !== "ENOENT") throw e;
				}
				if (exists) throw new Error(`already exists: ${basename(dstFull)}`);
				const isDir = lstatSync(srcFull).isDirectory();
				mkdirSync(dirname(dstFull), { recursive: true });
				markProcessOwnWrite(srcFull);
				markProcessOwnWrite(dstFull);
				try {
					if (isDir) WorkspaceFiles.moveFolder(srcFull, dstFull);
					else await renameReplacing(srcFull, dstFull);
					markProcessOwnWrite(srcFull);
					markProcessOwnWrite(dstFull);
				} catch (e: any) {
					if (e?.code !== "EXDEV") throw e;
					// Cross-device fallback: wrap ONLY copy in partial-dst cleanup so a post-copy rmSync(src)
					// failure can never destroy the complete destination copy (prevents permanent data loss).
					try {
						WorkspaceCollection.copyEntries(srcFull, dstFull, { recursive: true, force: false, errorOnExist: true });
					} catch (copyErr: any) {
						if (copyErr?.code !== "EEXIST" && copyErr?.code !== "ERR_FS_CP_EEXIST") {
							try {
								rmSync(dstFull, { recursive: true, force: true });
							} catch {
								// Best-effort cleanup of partial cross-device copy.
							}
						}
						throw copyErr;
					}
					markProcessOwnWrite(dstFull);
					rmSync(srcFull, { recursive: true, force: true });
					markProcessOwnWrite(srcFull);
				}
			},
			this.root,
		);
	}

	async copy(from: string, to: string): Promise<void> {
		// Copying FROM a read-only folder INTO a writable folder is allowed, but `.git` metadata is never copied (C3-4b, D5, D6).
		const srcFull = this.assertNotGitMetadata(from, "copy");
		const dstFull = this.assertWritable(to, "copy");
		const assertCopyAllowed = () => {
			if (this._closed) throw new Error("Workspace closed or changed.");
			this.assertNotGitMetadata(srcFull, "copy");
			this.assertWritable(dstFull, "copy");
			if (this.holdsRoot(srcFull) || this.holdsRoot(dstFull)) {
				throw new Error("cannot copy a workspace root folder");
			}
		};
		assertCopyAllowed();
		const srcOwner = this.ownerOf(srcFull);
		const dstOwner = this.ownerOf(dstFull);
		if (srcOwner === dstOwner) {
			return srcOwner.files.copy(srcFull, dstFull, assertCopyAllowed);
		}
		const srcKey = fileKey(srcFull);
		const dstKey = fileKey(dstFull);
		if (dstKey === srcKey || dstKey.startsWith(withSep(srcKey))) {
			throw new Error(`${basename(srcFull)} cannot be copied into itself`);
		}
		await heldAcrossPaths(
			[srcFull, dstFull],
			async () => {
				assertCopyAllowed();
				let exists = false;
				try {
					lstatSync(dstFull);
					exists = true;
				} catch (e: any) {
					if (e?.code !== "ENOENT") throw e;
				}
				if (exists) throw new Error(`already exists: ${basename(dstFull)}`);
				lstatSync(srcFull);
				mkdirSync(dirname(dstFull), { recursive: true });
				markProcessOwnWrite(dstFull);
				try {
					WorkspaceCollection.copyEntries(srcFull, dstFull, { recursive: true, force: false, errorOnExist: true });
					markProcessOwnWrite(dstFull);
				} catch (e: any) {
					if (e?.code !== "EEXIST" && e?.code !== "ERR_FS_CP_EEXIST") {
						try {
							rmSync(dstFull, { recursive: true, force: true });
						} catch {
							// Best-effort cleanup of partial cross-folder copy.
						}
					}
					throw e;
				}
			},
			this.root,
		);
	}

	/**
	 * Copies a file or folder in from outside the workspace, to a path nothing is at yet. What is copied from is only
	 * read. Whether it may be asked for at all is the caller's to say (the backend takes only what is on the clipboard).
	 */
	async copyIn(from: string, to: string): Promise<void> {
		const source = resolve(from);
		if (this.findOwner(source)) return this.copy(source, to);
		const target = this.assertWritable(to, "copy");
		const allowed = () => {
			if (this._closed) throw new Error("Workspace closed or changed.");
			this.assertWritable(target, "copy");
			this.assertNotGitMetadata(target, "copy");
			if (this.holdsRoot(target)) throw new Error("cannot copy over a workspace root folder");
		};
		allowed();
		if (basename(source).toLowerCase() === ".git") throw new Error("cannot copy Git repository metadata (.git)");
		// A folder the workspace is in would be copied into its own copy, without end.
		if (withSep(fileKey(target)).startsWith(withSep(fileKey(source))) || isPathInsideRoot(resolveRealPath(source), target)) throw new Error(`${basename(source)} holds this workspace and cannot be copied into it`);
		await heldAcrossPaths(
			[target],
			async () => {
				allowed();
				if (lstatSync(target, { throwIfNoEntry: false })) throw new Error(`already exists: ${basename(target)}`);
				lstatSync(source);
				mkdirSync(dirname(target), { recursive: true });
				markProcessOwnWrite(target);
				try {
					await cp(source, target, { recursive: true, errorOnExist: true, force: false });
					markProcessOwnWrite(target);
				} catch (e: any) {
					// Something else made a file of that name meanwhile: it is not ours to take away.
					if (e?.code !== "EEXIST" && e?.code !== "ERR_FS_CP_EEXIST") await rm(target, { recursive: true, force: true }).catch(() => {});
					throw e;
				}
			},
			this.root,
		);
	}

	async search(query: string, options: SearchOptions): Promise<SearchHit[]> {
		return (await this.searchScan(query, options)).hits;
	}

	async searchScan(query: string, options: SearchOptions, open?: readonly OpenText[]): Promise<SearchScan> {
		const empty = () => (open ? { hits: [] as SearchHit[], timedOut: false, marks: {} as Record<string, string> } : { hits: [] as SearchHit[], timedOut: false });
		if (this._closed) return empty();
		// Keep untitled buffers (`!isAbsolute`) and live workspace files, dropping removed-folder absolute paths (C3-P2-D1).
		const keepOpenPath = (p: string) => !isAbsolute(p) || this.findOwner(p) !== null;
		const snapshotFolders = [...this._folders];
		if (snapshotFolders.length === 1) {
			const only = snapshotFolders[0]!;
			const filteredOpen = open ? open.filter((o) => typeof o?.path === "string" && keepOpenPath(o.path)) : undefined;
			const res = await only.files.searchScan(query, options, filteredOpen);
			if (this._closed || !this._folders.includes(only)) return empty();
			const singleHits = res.hits.filter((h) => keepOpenPath(h.path));
			const singleMarks = res.marks
				? Object.fromEntries(Object.entries(res.marks).filter(([p]) => keepOpenPath(p)))
				: undefined;
			return { ...res, hits: singleHits, ...(singleMarks ? { marks: singleMarks } : {}) };
		}
		const deadline = performance.now() + WorkspaceFiles.searchTimeoutMs;
		const seenKeys = new Set<string>();
		const allHits: SearchHit[] = [];
		const allMarks: Record<string, string> | undefined = open ? {} : undefined;
		let timedOut = false;
		let ignored = 0;

		// Iterate an immutable snapshot so concurrent `removeFolder()` never index-shifts and skips sibling roots (C3-D7).
		for (const folder of snapshotFolders) {
			if (this._closed) return empty();
			if (!this._folders.includes(folder)) continue;
			const remaining = Math.max(0, SEARCH_LIMIT - allHits.length);
			if (remaining <= 0) break;
			if (performance.now() > deadline) {
				timedOut = true;
				break;
			}
			// Defer files inside nested child roots to their longest-prefix owning root so each nested root
			// applies its own `.gitignore`, relative path, and `<folderName>/` include/exclude prefix (C2-D1, ADR 0056).
			const skipDirKeys = new Set<string>();
			for (const other of this._folders) {
				if (other !== folder && isPathInsideRoot(folder.realRoot, other.realRoot, true)) {
					skipDirKeys.add(fileKey(other.realRoot));
				}
			}
			// Scan disk files per root with skipOpenScan: true so open dirty buffers never starve secondary roots' disk budget.
			const res = await folder.files.searchScan(query, options, open, {
				deadline,
				limit: remaining,
				seenKeys,
				folderName: folder.name,
				skipOpenScan: true,
				...(skipDirKeys.size ? { skipDirKeys } : {}),
			});
			if (this._closed) return empty();
			if (!this._folders.includes(folder)) continue;
			allHits.push(...res.hits);
			ignored += res.ignored ?? 0;
			if (allMarks && res.marks) Object.assign(allMarks, res.marks);
			if (res.timedOut) {
				timedOut = true;
				break;
			}
		}
		if (this._closed) return empty();
		// Scan open unsaved texts once after disk roots (matching single-root `[...diskHits, ...unsavedHits]` budget & order),
		// filtering out absolute paths from folders removed before or during any scan await (C3-P2-D1, C3-P3-D2).
		const scanHost = this._folders[0];
		const liveOpen = open ? open.filter((o) => typeof o?.path === "string" && keepOpenPath(o.path)) : [];
		if (!timedOut && liveOpen.length && scanHost && !this._closed) {
			const openRes = await scanHost.files.searchScan(query, { ...options, paths: [] }, liveOpen, {
				deadline,
				limit: 0,
			});
			if (this._closed) return empty();
			allHits.push(...openRes.hits);
			if (allMarks && openRes.marks) Object.assign(allMarks, openRes.marks);
			if (openRes.timedOut) timedOut = true;
		}
		if (this._closed) return empty();
		const finalHits = allHits.filter((h) => keepOpenPath(h.path));
		const finalMarks: Record<string, string> | undefined = allMarks
			? Object.fromEntries(Object.entries(allMarks).filter(([p]) => keepOpenPath(p)))
			: undefined;
		return { hits: finalHits, timedOut, ...(finalMarks ? { marks: finalMarks } : {}), ...(ignored ? { ignored } : {}) };
	}

	replaced(path: string, query: string, replacement: string, options: SearchOptions) {
		return this.ownerOf(path).files.replaced(path, query, replacement, options);
	}

	/**
	 * Starts deduplicated recursive watchers across all folders (skipping roots covered by an ancestor root's watcher).
	 * `onUnwatched` hears when there is a folder more of which the system does not tell every change (`unwatched`), and
	 * `onReplaced` which folders of the project are gone or are other ones since (`WorkspaceFiles.wasReplaced`): nothing holds
	 * any more that was known of what is in them, and that is told of whole and not file by file.
	 */
	watch(onChange: (path: string, moved?: FolderMoved) => void, onGit?: () => void, onUnwatched?: () => void, onReplaced?: (folders: string[]) => void) {
		this._watchCb = onChange;
		this._gitCb = onGit;
		this._unwatchedCb = onUnwatched;
		this._replacedCb = onReplaced;
		this.rewatch();
	}

	/** The folders of which the system does not tell every change, and why. */
	get unwatched(): Unwatched[] {
		return this._folders.flatMap(({ path, files }) => (files.unwatched === undefined ? [] : [{ folder: path, why: files.unwatched }]));
	}

	/**
	 * Tells of what changed in the folders that are not watched whole, and asks the system for them again: watches may have
	 * come free since. Tells of the folders that are gone or replaced as well, for of its own end a watch says nothing. Asked
	 * for a second time meanwhile, it is the same look.
	 */
	watchAgain(): Promise<void> {
		return (this._again ??= this.lookAgain().finally(() => (this._again = undefined)));
	}

	private async lookAgain() {
		const late = this._folders.filter((folder) => !this.covered(folder) && folder.files.late);
		const replaced = this._folders.filter((folder) => folder.files.wasReplaced);
		// Watched first, and then looked at: what changes in between is told of twice, and not missed.
		this.watchAnew(new Set([...late, ...replaced]), replaced);
		const told = (path: string) => replaced.some((folder) => isWithin(folder.path, path));
		for (const folder of late) for (const path of await folder.files.changedSince()) if (this._folders.includes(folder) && !told(path)) this._watchCb?.(path);
	}

	private rewatch() {
		const replaced = this._folders.filter((folder) => folder.files.wasReplaced);
		for (const f of this._folders) f.files.close();
		// Before the first is watched: which folder encloses which goes by where they are.
		for (const { files } of this._folders) files.follow();
		for (const folder of this._folders) this.watchOne(folder);
		this.tellReplaced(replaced);
	}

	/** Watches these folders again, and tells of those that were replaced. With one that is elsewhere now, another may lie in it, or no longer: then all are. */
	private watchAnew(folders: Iterable<ManagedWorkspaceFolder>, replaced: ManagedWorkspaceFolder[]) {
		if (replaced.some(({ files }) => files.turned)) return this.rewatch();
		for (const folder of folders) this.watchOne(folder);
		this.tellReplaced(replaced);
	}

	private tellReplaced(folders: ManagedWorkspaceFolder[]) {
		if (folders.length) this._replacedCb?.(folders.map(({ path }) => path));
	}

	/** A change in a folder that is watched. Where it is of a folder that holds another one of the project, that one may be another since. */
	private changed(folder: ManagedWorkspaceFolder, path: string, moved?: FolderMoved) {
		this._watchCb?.(path, moved);
		const replaced = this._folders.filter((other) => other !== folder && isWithin(path, other.realRoot) && other.files.wasReplaced);
		if (replaced.length) this.watchAnew(replaced, replaced);
	}

	/** Whether another folder of the project encloses this one: its watcher tells of this one too, and of which folder stands there nothing. */
	private covered(folder: ManagedWorkspaceFolder): boolean {
		return this._folders.some((other) => other !== folder && isPathInsideRoot(other.realRoot, folder.realRoot, true));
	}

	private watchOne(folder: ManagedWorkspaceFolder) {
		if (!this._watchCb) return;
		if (this.covered(folder)) folder.files.know();
		else folder.files.watch((path, moved) => this.changed(folder, path, moved), this._gitCb, () => this._unwatchedCb?.());
	}

	/** Whether `close()` ran: a closed collection refuses every mutation (`assertWritable`). */
	get closed(): boolean {
		return this._closed;
	}

	close() {
		this._closed = true;
		this._watchCb = undefined;
		for (const f of this._folders) f.files.close();
	}

	// --- Live multi-root folder mutations -----------------------------------

	addFolder(folderPath: string, options?: { readOnly?: boolean; primary?: boolean; name?: string } | null): Promise<{ added: ManagedWorkspaceFolder; primaryChanged: boolean }> {
		return this.serializeMutation(async () => {
			const opts = options ?? {};
			if (this._workspaceFile && this.isReadOnly(this._workspaceFile)) {
				throw this.readOnlyWorkspaceFileError();
			}
			const wf = new WorkspaceFiles(folderPath);
			const rk = fileKey(wf.realRoot);
			const existing = this._folders.find((f) => fileKey(f.realRoot) === rk || fileKey(f.path) === fileKey(wf.root));
			if (existing) {
				wf.close();
				throw new Error(`Folder "${existing.name}" is already in this workspace.`);
			}
			const prevPrimary = this.primary.path;
			const prevFolders = [...this._folders];
			const prevPrimaries = prevFolders.map((f) => f.primary);
			const managed: ManagedWorkspaceFolder = {
				path: wf.root,
				get realRoot() {
					return wf.realRoot;
				},
				name: opts.name?.trim() || basename(wf.root),
				primary: Boolean(opts.primary),
				readOnly: Boolean(opts.readOnly),
				files: wf,
			};
			if (managed.primary) {
				for (const f of this._folders) f.primary = false;
			}
			this._folders.push(managed);
			this.ensureSinglePrimary();
			try {
				await this.persistIfFileBacked();
			} catch (err) {
				this._folders = prevFolders;
				for (let i = 0; i < prevFolders.length; i++) prevFolders[i]!.primary = prevPrimaries[i]!;
				wf.close();
				throw err;
			}
			this.rewatch();
			return { added: managed, primaryChanged: fileKey(this.primary.path) !== fileKey(prevPrimary) };
		});
	}

	removeFolder(folderPath: string): Promise<{ removed: ManagedWorkspaceFolder; primaryChanged: boolean }> {
		return this.serializeMutation(async () => {
			if (this._folders.length <= 1) {
				throw new Error("Cannot remove the only folder in the workspace. Close the workspace instead.");
			}
			if (this._workspaceFile && this.isReadOnly(this._workspaceFile)) {
				throw this.readOnlyWorkspaceFileError();
			}
			const target = this.findFolderByRoot(folderPath);
			if (!target) throw new Error(`Folder is not in this workspace: ${folderPath}`);
			const prevPrimary = this.primary.path;
			const prevFolders = [...this._folders];
			const prevPrimaries = prevFolders.map((f) => f.primary);
			const targetKey = normCompare(target.path);
			const hadExtra = this._folderExtras.has(targetKey);
			const prevExtra = this._folderExtras.get(targetKey);
			const hadRawPath = this._rawPaths.has(targetKey);
			const prevRawPath = this._rawPaths.get(targetKey);
			this._folders = this._folders.filter((f) => f !== target);
			this._folderExtras.delete(targetKey);
			this._rawPaths.delete(targetKey);
			this.ensureSinglePrimary();
			try {
				await this.persistIfFileBacked();
			} catch (err) {
				this._folders = prevFolders;
				for (let i = 0; i < prevFolders.length; i++) prevFolders[i]!.primary = prevPrimaries[i]!;
				if (hadExtra && prevExtra !== undefined) this._folderExtras.set(targetKey, prevExtra);
				if (hadRawPath && prevRawPath !== undefined) this._rawPaths.set(targetKey, prevRawPath);
				throw err;
			}
			target.files.close();
			this.rewatch();
			return { removed: target, primaryChanged: fileKey(this.primary.path) !== fileKey(prevPrimary) };
		});
	}

	setFolderOptions(
		folderPath: string,
		options?: { primary?: boolean; readOnly?: boolean; name?: string } | null,
	): Promise<{ folder: ManagedWorkspaceFolder; primaryChanged: boolean; readOnlyChanged: boolean }> {
		return this.serializeMutation(async () => {
			const opts = options ?? {};
			const target = this.findFolderByRoot(folderPath);
			if (!target) throw new Error(`Folder is not in this workspace: ${folderPath}`);
			const prevPrimary = this.primary.path;
			const prevPrimaries = this._folders.map((f) => f.primary);
			const prevReadOnly = target.readOnly;
			const prevName = target.name;
			const wsFileWasWritable = Boolean(this._workspaceFile && !this.isReadOnly(this._workspaceFile));
			if (this._workspaceFile && !wsFileWasWritable) {
				// When the workspace file lives inside a read-only folder, only allow an unlock that makes the file writable again.
				if (opts.readOnly !== false) {
					throw this.readOnlyWorkspaceFileError();
				}
				target.readOnly = false;
				const stillReadOnly = this.isReadOnly(this._workspaceFile);
				target.readOnly = prevReadOnly;
				if (stillReadOnly) {
					throw this.readOnlyWorkspaceFileError();
				}
			}
			if (opts.primary === true) {
				for (const f of this._folders) f.primary = f === target;
			}
			if (typeof opts.readOnly === "boolean") {
				target.readOnly = opts.readOnly;
			}
			if (typeof opts.name === "string") {
				target.name = opts.name.trim() || basename(target.path);
			}
			this.ensureSinglePrimary();
			try {
				await this.persistIfFileBacked(wsFileWasWritable && opts.readOnly === true);
			} catch (err) {
				for (let i = 0; i < this._folders.length; i++) this._folders[i]!.primary = prevPrimaries[i]!;
				target.readOnly = prevReadOnly;
				target.name = prevName;
				throw err;
			}
			return {
				folder: target,
				primaryChanged: fileKey(this.primary.path) !== fileKey(prevPrimary),
				readOnlyChanged: target.readOnly !== prevReadOnly,
			};
		});
	}

	reorderFolders(orderedPaths: readonly string[]): Promise<void> {
		return this.serializeMutation(async () => {
			if (this._workspaceFile && this.isReadOnly(this._workspaceFile)) {
				throw this.readOnlyWorkspaceFileError();
			}
			const prevFolders = [...this._folders];
			const prevPrimaries = prevFolders.map((f) => f.primary);
			const ordered: ManagedWorkspaceFolder[] = [];
			const used = new Set<ManagedWorkspaceFolder>();
			for (const p of orderedPaths) {
				const match = this.findFolderByRoot(p);
				if (match && !used.has(match)) {
					used.add(match);
					ordered.push(match);
				}
			}
			for (const f of this._folders) {
				if (!used.has(f)) ordered.push(f);
			}
			this._folders = ordered;
			this.ensureSinglePrimary();
			try {
				await this.persistIfFileBacked();
			} catch (err) {
				this._folders = prevFolders;
				for (let i = 0; i < prevFolders.length; i++) prevFolders[i]!.primary = prevPrimaries[i]!;
				throw err;
			}
		});
	}

	// --- Workspace file (.ssl-workspace / .code-workspace) persistence -------

	async readWorkspaceFileSettings(): Promise<{ held: Record<string, unknown>; wrong?: string }> {
		if (!this._workspaceFile) return { held: {} };
		try {
			const raw = await Bun.file(this._workspaceFile).text();
			const parsed = parseWorkspaceFile(raw, this._workspaceFile);
			return { held: parsed.settings as Record<string, unknown> };
		} catch (e: any) {
			if (e?.code === "ENOENT") return { held: {} };
			return { held: {}, wrong: `could not be read (${String(e?.message ?? e)})` };
		}
	}

	/** Central pre-lock & in-lock guard for workspace-file persistence (`saveWorkspaceAs`, settings, folder edits; D9, D11). */
	private assertWorkspaceFileWritable(filePath: string, action: "save" | "update", forcePersistLock = false, check?: () => void): string {
		if (this._closed) throw new Error("Workspace closed or changed.");
		const resolvedFile = resolve(filePath);
		check?.();
		if (!forcePersistLock && this.isReadOnly(resolvedFile)) {
			throw action === "save"
				? new Error("Cannot save a workspace file inside a read-only folder.")
				: this.readOnlyWorkspaceFileError();
		}
		if (hasDotGitPathSegment(resolvedFile)) {
			throw new Error(`cannot ${action} Git repository metadata (.git)`);
		}
		for (const folder of this._folders) {
			if (isGitMetadataPath(folder.path, folder.realRoot, resolvedFile)) {
				throw new Error(`cannot ${action} Git repository metadata (.git)`);
			}
		}
		return resolvedFile;
	}

	saveWorkspaceFileSettings(nextSettings: Record<string, unknown>): Promise<void> {
		return this.serializeMutation(async () => {
			if (this._closed) throw new Error("Workspace closed or changed.");
			if (!this._workspaceFile) throw new Error("Workspace is not backed by a workspace file.");
			const filePath = this.assertWorkspaceFileWritable(this._workspaceFile, "update");
			const safeSettings = stripUserOnly(nextSettings);
			await workspaceFileSaves.run(fileKey(filePath), async () => {
				this.assertWorkspaceFileWritable(filePath, "update");
				// Preserve latest extras from disk; refuse to overwrite a corrupt workspace file (ERR-07).
				if (existsSync(filePath)) {
					let parsed;
					try {
						parsed = parseWorkspaceFile(await Bun.file(filePath).text(), filePath);
					} catch (e: any) {
						throw new Error(
							`Workspace file "${basename(filePath)}" could not be read (${String(e?.message ?? e)}). Fix it by hand before saving workspace settings.`,
						);
					}
					this._extras = parsed.extras;
				}
				this.assertWorkspaceFileWritable(filePath, "update");
				const text = serializeWorkspaceFile(filePath, this.toWorkspace().folders!, safeSettings as Partial<Settings>, {
					extras: this._extras,
					folderExtrasByKey: this._folderExtras,
					rawPathsByKey: this._rawPaths,
				});
				markProcessOwnWrite(filePath);
				await atomicWrite(filePath, text, "shared", "and save workspace settings again");
				markProcessOwnWrite(filePath);
			});
		});
	}

	saveWorkspaceAs(
		targetFilePath: string,
		workspaceSettings?: Partial<Settings>,
		check?: () => void,
		beforeCommit?: (resolvedFile: string) => Promise<{ commit?: () => void; cleanup?: () => void } | void> | { commit?: () => void; cleanup?: () => void } | void,
	): Promise<string> {
		return this.serializeMutation(async () => {
			const resolvedFile = this.assertWorkspaceFileWritable(targetFilePath, "save", false, check);
			const parentDir = dirname(resolvedFile);
			if (existsSync(parentDir) && !statSync(parentDir).isDirectory()) throw new Error(`${parentDir} is a file, not a folder.`);
			mkdirSync(parentDir, { recursive: true });
			let settingsToWrite: Partial<Settings> = workspaceSettings ? (stripUserOnly(workspaceSettings as Record<string, unknown>) as Partial<Settings>) : {};
			if (!workspaceSettings && this._workspaceFile) {
				const prev = await this.readWorkspaceFileSettings();
				if (prev.wrong && fileKey(resolvedFile) === fileKey(this._workspaceFile)) {
					throw new Error(
						`Workspace file "${basename(resolvedFile)}" ${prev.wrong}. Fix it by hand or save to a different file name.`,
					);
				}
				settingsToWrite = stripUserOnly(prev.held) as Partial<Settings>;
			}
			await workspaceFileSaves.run(fileKey(resolvedFile), async () => {
				this.assertWorkspaceFileWritable(resolvedFile, "save", false, check);
				// Refuse to overwrite an existing corrupt workspace file on disk (ERR-07).
				if (existsSync(resolvedFile)) {
					try {
						parseWorkspaceFile(await Bun.file(resolvedFile).text(), resolvedFile);
					} catch (e: any) {
						throw new Error(
							`Workspace file "${basename(resolvedFile)}" could not be read (${String(e?.message ?? e)}). Fix it by hand or save to a different file name.`,
						);
					}
				}
				this.assertWorkspaceFileWritable(resolvedFile, "save", false, check);
				const prevRawPaths = new Map(this._rawPaths);
				// Clear cached rawPaths so relative paths compute freshly against the new file directory.
				this._rawPaths.clear();
				let prepared: { commit?: () => void; cleanup?: () => void } | void = undefined;
				let committed = false;
				try {
					const text = serializeWorkspaceFile(resolvedFile, this.toWorkspace().folders!, settingsToWrite, {
						extras: this._extras,
						folderExtrasByKey: this._folderExtras,
					});
					markProcessOwnWrite(resolvedFile);
					await atomicWrite(resolvedFile, text, "shared", "and save the workspace again");
					markProcessOwnWrite(resolvedFile);
					// Run caller's async pre-commit work (recent list, debug/thread SQLite migrations)
					// BEFORE flipping `this._workspaceFile` so concurrent reads against the old workspace key
					// never observe premature `[]` / `null` before `workspaceChanged` emits (C3-P9-01).
					if (beforeCommit) prepared = await beforeCommit(resolvedFile);
					if (this._closed) throw new Error("Workspace closed or changed.");
					check?.();
					// Single synchronous commit turn: flip `_workspaceFile` and run caller's synchronous store-swap + emit.
					this._workspaceFile = resolvedFile;
					committed = true;
					prepared?.commit?.();
				} catch (err) {
					if (!committed) {
						prepared?.cleanup?.();
						this._rawPaths.clear();
						for (const [k, v] of prevRawPaths) this._rawPaths.set(k, v);
					}
					throw err;
				}
			});
			return resolvedFile;
		});
	}

	private async persistIfFileBacked(forcePersistLock = false): Promise<void> {
		if (!this._workspaceFile) return;
		const filePath = this.assertWorkspaceFileWritable(this._workspaceFile, "update", forcePersistLock);
		await workspaceFileSaves.run(fileKey(filePath), async () => {
			this.assertWorkspaceFileWritable(filePath, "update", forcePersistLock);
			let settingsOnDisk: Record<string, unknown> = {};
			if (existsSync(filePath)) {
				let parsed;
				try {
					parsed = parseWorkspaceFile(await Bun.file(filePath).text(), filePath);
				} catch (e: any) {
					throw new Error(
						`Workspace file "${basename(filePath)}" could not be read (${String(e?.message ?? e)}). Fix it by hand or use Save Workspace As… before modifying folders.`,
					);
				}
				settingsOnDisk = stripUserOnly(parsed.settings as Record<string, unknown>);
				this._extras = parsed.extras;
			}
			this.assertWorkspaceFileWritable(filePath, "update", forcePersistLock);
			const text = serializeWorkspaceFile(filePath, this.toWorkspace().folders!, settingsOnDisk as Partial<Settings>, {
				extras: this._extras,
				folderExtrasByKey: this._folderExtras,
				rawPathsByKey: this._rawPaths,
			});
			markProcessOwnWrite(filePath);
			await atomicWrite(filePath, text, "shared", "and update the workspace again");
			markProcessOwnWrite(filePath);
		});
	}
}
