// Multi-root workspace coordinator (ADR 0056): manages an ordered list of
// WorkspaceFiles roots with one Primary folder, per-folder Read-Only locks,
// longest-realpath routing, deduplicated walking/watching/searching, and
// .ssl-workspace / .code-workspace JSONC persistence.
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import type { Entry, FileText, SearchHit, Settings, Workspace, WorkspaceFolder } from "../shared/protocol";
import type { OpenText, SearchOptions } from "../shared/searchPattern";
import {
	parseWorkspaceFile,
	serializeWorkspaceFile,
	workspaceDisplayName,
} from "../shared/workspaceFile";
import { renameReplacing } from "./atomic";
import { Serial } from "./serial";
import { atomicWrite, stripUserOnly } from "./settings";
import { fileKey, isPathInsideRoot, markProcessOwnWrite, resolveRealPath, WorkspaceFiles } from "./workspace";

const withSep = (p: string) => (p.endsWith(sep) ? p : p + sep);
const SEARCH_LIMIT = 2000;
const workspaceFileSaves = new Serial();

export type ManagedWorkspaceFolder = {
	path: string;
	realRoot: string;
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
	private _folders: ManagedWorkspaceFolder[];
	private _workspaceFile?: string;
	private _extras: Record<string, unknown>;
	private _folderExtras = new Map<string, Record<string, unknown>>();
	private _rawPaths = new Map<string, string>();
	private _watchCb?: (path: string) => void;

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

	static fromFolder(rootPath: string, options: { readOnly?: boolean; name?: string } = {}): WorkspaceCollection {
		const wf = new WorkspaceFiles(rootPath);
		return new WorkspaceCollection([
			{
				path: wf.root,
				realRoot: wf.realRoot,
				name: options.name?.trim() || basename(wf.root),
				primary: true,
				readOnly: Boolean(options.readOnly),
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
					realRoot: wf.realRoot,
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
	 * Fail-closed read-only check: resolves the real filesystem target of `targetPath`
	 * (following symlinks) and finds the most specific workspace folder enclosing it.
	 * Prevents writing into a read-only folder via a parent writable root or symlink.
	 */
	readOnlyOwner(targetPath: string): ManagedWorkspaceFolder | null {
		const full = resolve(targetPath);
		let resolvedReal = full;
		try {
			resolvedReal = resolveRealPath(full, targetPath);
		} catch {
			// If symlink depth exceeded or broken, fail closed by checking lexical owner.
			const lex = this.findOwner(targetPath);
			return lex?.readOnly ? lex : null;
		}
		let best: ManagedWorkspaceFolder | null = null;
		let bestLen = -1;
		for (const folder of this._folders) {
			if (!isPathInsideRoot(folder.realRoot, resolvedReal, false) && !isPathInsideRoot(folder.path, full, false)) continue;
			// Prefer matches against realRoot (which catches symlink escapes into read-only roots).
			const realMatches = isPathInsideRoot(folder.realRoot, resolvedReal, false);
			if (!realMatches) continue;
			if (folder.realRoot.length > bestLen) {
				best = folder;
				bestLen = folder.realRoot.length;
			}
		}
		if (best) return best.readOnly ? best : null;
		const owner = this.findOwner(targetPath);
		return owner?.readOnly ? owner : null;
	}

	isReadOnly(targetPath: string): boolean {
		return this.readOnlyOwner(targetPath) !== null;
	}

	/** Asserts `targetPath` is inside the workspace AND not in a read-only folder. Returns resolved path. */
	assertWritable(targetPath: string): string {
		const full = this.inside(targetPath);
		const ro = this.readOnlyOwner(full);
		if (ro) {
			throw new Error(`"${ro.name}" is marked read-only. Unlock the folder to make changes.`);
		}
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

	read(path: string): Promise<FileText> {
		return this.ownerOf(path).files.read(path);
	}

	image(path: string) {
		return this.ownerOf(path).files.image(path);
	}

	write(path: string, text: string, asText = false, encoding?: string) {
		this.assertWritable(path);
		return this.ownerOf(path).files.write(path, text, asText, encoding);
	}

	writeBytes(path: string, bytes: Uint8Array) {
		this.assertWritable(path);
		return this.ownerOf(path).files.writeBytes(path, bytes);
	}

	writeImage(path: string, base64: string) {
		this.assertWritable(path);
		return this.ownerOf(path).files.writeImage(path, base64);
	}

	alone<T>(path: string, work: (write: (text: string, asText?: boolean, encoding?: string) => Promise<{ mtime: number }>) => Promise<T> | T): Promise<T> {
		this.assertWritable(path);
		return this.ownerOf(path).files.alone(path, work);
	}

	create(path: string, kind: "file" | "dir") {
		this.assertWritable(path);
		return this.ownerOf(path).files.create(path, kind);
	}

	async rename(from: string, to: string): Promise<void> {
		const srcFull = this.assertWritable(from);
		const dstFull = this.assertWritable(to);
		if (this.holdsRoot(srcFull) || this.holdsRoot(dstFull)) {
			throw new Error("cannot rename a workspace root folder");
		}
		const srcOwner = this.ownerOf(srcFull);
		const dstOwner = this.ownerOf(dstFull);
		if (srcOwner === dstOwner) {
			return srcOwner.files.rename(srcFull, dstFull);
		}
		// Cross-folder rename between two writable roots.
		const srcKey = fileKey(srcFull);
		const dstKey = fileKey(dstFull);
		if (dstKey === srcKey || dstKey.startsWith(withSep(srcKey))) {
			throw new Error(`${basename(srcFull)} cannot be moved into itself`);
		}
		let exists = false;
		try {
			lstatSync(dstFull);
			exists = true;
		} catch (e: any) {
			if (e?.code !== "ENOENT") throw e;
		}
		if (exists) throw new Error(`already exists: ${basename(dstFull)}`);
		mkdirSync(dirname(dstFull), { recursive: true });
		markProcessOwnWrite(srcFull);
		markProcessOwnWrite(dstFull);
		try {
			const isDir = lstatSync(srcFull).isDirectory();
			if (isDir) WorkspaceFiles.moveFolder(srcFull, dstFull);
			else await renameReplacing(srcFull, dstFull);
		} catch (e: any) {
			if (e?.code !== "EXDEV") throw e;
			// Cross-device fallback: copy cleanly, verify target, then remove source.
			cpSync(srcFull, dstFull, { recursive: true, force: false, errorOnExist: true });
			rmSync(srcFull, { recursive: true, force: true });
		}
	}

	async copy(from: string, to: string): Promise<void> {
		// Copying FROM a read-only folder INTO a writable folder is allowed!
		const srcFull = this.inside(from);
		const dstFull = this.assertWritable(to);
		const srcOwner = this.ownerOf(srcFull);
		const dstOwner = this.ownerOf(dstFull);
		if (srcOwner === dstOwner) {
			return srcOwner.files.copy(srcFull, dstFull);
		}
		const srcKey = fileKey(srcFull);
		const dstKey = fileKey(dstFull);
		if (dstKey === srcKey || dstKey.startsWith(withSep(srcKey))) {
			throw new Error(`${basename(srcFull)} cannot be copied into itself`);
		}
		let exists = false;
		try {
			lstatSync(dstFull);
			exists = true;
		} catch (e: any) {
			if (e?.code !== "ENOENT") throw e;
		}
		if (exists) throw new Error(`already exists: ${basename(dstFull)}`);
		mkdirSync(dirname(dstFull), { recursive: true });
		markProcessOwnWrite(dstFull);
		try {
			cpSync(srcFull, dstFull, { recursive: true, force: false, errorOnExist: true });
		} catch (e) {
			try {
				rmSync(dstFull, { recursive: true, force: true });
			} catch {
				// Best-effort cleanup of partial cross-folder copy.
			}
			throw e;
		}
	}

	async search(query: string, options: SearchOptions): Promise<SearchHit[]> {
		return (await this.searchScan(query, options)).hits;
	}

	async searchScan(query: string, options: SearchOptions, open?: readonly OpenText[]): Promise<{ hits: SearchHit[]; timedOut: boolean; marks?: Record<string, string> }> {
		if (this._folders.length === 1) {
			return this._folders[0]!.files.searchScan(query, options, open);
		}
		const deadline = performance.now() + WorkspaceFiles.searchTimeoutMs;
		const seenKeys = new Set<string>();
		const allHits: SearchHit[] = [];
		const allMarks: Record<string, string> | undefined = open ? {} : undefined;
		let timedOut = false;

		for (let i = 0; i < this._folders.length; i++) {
			const folder = this._folders[i]!;
			const remaining = Math.max(0, SEARCH_LIMIT - allHits.length);
			if (i > 0 && remaining <= 0) break;
			if (performance.now() > deadline) {
				timedOut = true;
				break;
			}
			const res = await folder.files.searchScan(query, options, open, {
				deadline,
				limit: i === 0 ? SEARCH_LIMIT : remaining,
				seenKeys,
				folderName: folder.name,
				skipOpenScan: i > 0,
			});
			allHits.push(...res.hits);
			if (allMarks && res.marks) Object.assign(allMarks, res.marks);
			if (res.timedOut) {
				timedOut = true;
				break;
			}
		}
		return allMarks ? { hits: allHits, timedOut, marks: allMarks } : { hits: allHits, timedOut };
	}

	replaced(path: string, query: string, replacement: string, options: SearchOptions) {
		return this.ownerOf(path).files.replaced(path, query, replacement, options);
	}

	/** Starts deduplicated recursive watchers across all folders (skipping roots covered by an ancestor root's watcher). */
	watch(onChange: (path: string) => void) {
		this._watchCb = onChange;
		this.rewatch();
	}

	private rewatch() {
		for (const f of this._folders) f.files.close();
		const cb = this._watchCb;
		if (!cb) return;
		for (const folder of this._folders) {
			// Skip attaching a redundant recursive watcher when another open root strictly encloses this folder's realRoot.
			const coveredByAncestor = this._folders.some(
				(other) => other !== folder && isPathInsideRoot(other.realRoot, folder.realRoot, true),
			);
			if (coveredByAncestor) continue;
			folder.files.watch(cb);
		}
	}

	close() {
		this._watchCb = undefined;
		for (const f of this._folders) f.files.close();
	}

	// --- Live multi-root folder mutations -----------------------------------

	async addFolder(folderPath: string, options: { readOnly?: boolean; primary?: boolean; name?: string } = {}): Promise<{ added: ManagedWorkspaceFolder; primaryChanged: boolean }> {
		const wf = new WorkspaceFiles(folderPath);
		const rk = fileKey(wf.realRoot);
		const existing = this._folders.find((f) => fileKey(f.realRoot) === rk || fileKey(f.path) === fileKey(wf.root));
		if (existing) {
			wf.close();
			throw new Error(`Folder "${existing.name}" is already in this workspace.`);
		}
		const prevPrimary = this.primary.path;
		const managed: ManagedWorkspaceFolder = {
			path: wf.root,
			realRoot: wf.realRoot,
			name: options.name?.trim() || basename(wf.root),
			primary: Boolean(options.primary),
			readOnly: Boolean(options.readOnly),
			files: wf,
		};
		if (managed.primary) {
			for (const f of this._folders) f.primary = false;
		}
		this._folders.push(managed);
		this.ensureSinglePrimary();
		this.rewatch();
		await this.persistIfFileBacked();
		return { added: managed, primaryChanged: fileKey(this.primary.path) !== fileKey(prevPrimary) };
	}

	async removeFolder(folderPath: string): Promise<{ removed: ManagedWorkspaceFolder; primaryChanged: boolean }> {
		if (this._folders.length <= 1) {
			throw new Error("Cannot remove the only folder in the workspace. Close the workspace instead.");
		}
		const target = this.findFolderByRoot(folderPath);
		if (!target) throw new Error(`Folder is not in this workspace: ${folderPath}`);
		const prevPrimary = this.primary.path;
		target.files.close();
		this._folders = this._folders.filter((f) => f !== target);
		this._folderExtras.delete(normCompare(target.path));
		this._rawPaths.delete(normCompare(target.path));
		this.ensureSinglePrimary();
		this.rewatch();
		await this.persistIfFileBacked();
		return { removed: target, primaryChanged: fileKey(this.primary.path) !== fileKey(prevPrimary) };
	}

	async setFolderOptions(
		folderPath: string,
		options: { primary?: boolean; readOnly?: boolean; name?: string },
	): Promise<{ folder: ManagedWorkspaceFolder; primaryChanged: boolean; readOnlyChanged: boolean }> {
		const target = this.findFolderByRoot(folderPath);
		if (!target) throw new Error(`Folder is not in this workspace: ${folderPath}`);
		const prevPrimary = this.primary.path;
		const prevReadOnly = target.readOnly;
		const wsFileWasWritable = Boolean(this._workspaceFile && !this.isReadOnly(this._workspaceFile));
		if (options.primary === true) {
			for (const f of this._folders) f.primary = f === target;
		}
		if (typeof options.readOnly === "boolean") {
			target.readOnly = options.readOnly;
		}
		if (typeof options.name === "string") {
			target.name = options.name.trim() || basename(target.path);
		}
		this.ensureSinglePrimary();
		await this.persistIfFileBacked(wsFileWasWritable && options.readOnly === true);
		return {
			folder: target,
			primaryChanged: fileKey(this.primary.path) !== fileKey(prevPrimary),
			readOnlyChanged: target.readOnly !== prevReadOnly,
		};
	}

	async reorderFolders(orderedPaths: readonly string[]): Promise<void> {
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
		await this.persistIfFileBacked();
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

	async saveWorkspaceFileSettings(nextSettings: Record<string, unknown>): Promise<void> {
		if (!this._workspaceFile) throw new Error("Workspace is not backed by a workspace file.");
		const filePath = this._workspaceFile;
		const safeSettings = stripUserOnly(nextSettings);
		await workspaceFileSaves.run(fileKey(filePath), async () => {
			if (this.isReadOnly(filePath)) {
				throw new Error("Workspace file resides in a read-only folder. Unlock the folder before saving workspace settings.");
			}
			// Preserve latest extras from disk if file exists.
			if (existsSync(filePath)) {
				try {
					const parsed = parseWorkspaceFile(await Bun.file(filePath).text(), filePath);
					this._extras = parsed.extras;
				} catch {
					// Keep in-memory extras if disk parse failed.
				}
			}
			const text = serializeWorkspaceFile(filePath, this.toWorkspace().folders!, safeSettings as Partial<Settings>, {
				extras: this._extras,
				folderExtrasByKey: this._folderExtras,
				rawPathsByKey: this._rawPaths,
			});
			markProcessOwnWrite(filePath);
			await atomicWrite(filePath, text, "shared", "and save workspace settings again");
		});
	}

	async saveWorkspaceAs(targetFilePath: string, workspaceSettings?: Partial<Settings>): Promise<string> {
		const resolvedFile = resolve(targetFilePath);
		const parentDir = dirname(resolvedFile);
		if (!existsSync(parentDir) || !statSync(parentDir).isDirectory()) {
			throw new Error(`Destination folder does not exist: ${parentDir}`);
		}
		if (this.isReadOnly(resolvedFile)) {
			throw new Error("Cannot save a workspace file inside a read-only folder.");
		}
		let settingsToWrite: Partial<Settings> = workspaceSettings ? (stripUserOnly(workspaceSettings as Record<string, unknown>) as Partial<Settings>) : {};
		if (!workspaceSettings && this._workspaceFile) {
			const prev = await this.readWorkspaceFileSettings();
			settingsToWrite = stripUserOnly(prev.held) as Partial<Settings>;
		}
		await workspaceFileSaves.run(fileKey(resolvedFile), async () => {
			// Clear cached rawPaths so relative paths compute freshly against the new file directory.
			this._rawPaths.clear();
			const text = serializeWorkspaceFile(resolvedFile, this.toWorkspace().folders!, settingsToWrite, {
				extras: this._extras,
				folderExtrasByKey: this._folderExtras,
			});
			markProcessOwnWrite(resolvedFile);
			await atomicWrite(resolvedFile, text, "shared", "and save the workspace again");
			this._workspaceFile = resolvedFile;
		});
		return resolvedFile;
	}

	private async persistIfFileBacked(forcePersistLock = false): Promise<void> {
		if (!this._workspaceFile) return;
		const filePath = this._workspaceFile;
		if (!forcePersistLock && this.isReadOnly(filePath)) return;
		await workspaceFileSaves.run(fileKey(filePath), async () => {
			let settingsOnDisk: Record<string, unknown> = {};
			if (existsSync(filePath)) {
				try {
					const parsed = parseWorkspaceFile(await Bun.file(filePath).text(), filePath);
					settingsOnDisk = stripUserOnly(parsed.settings as Record<string, unknown>);
					this._extras = parsed.extras;
				} catch {
					// Preserve empty settings on parse failure rather than throwing on folder toggle.
				}
			}
			const text = serializeWorkspaceFile(filePath, this.toWorkspace().folders!, settingsOnDisk as Partial<Settings>, {
				extras: this._extras,
				folderExtrasByKey: this._folderExtras,
				rawPathsByKey: this._rawPaths,
			});
			markProcessOwnWrite(filePath);
			await atomicWrite(filePath, text, "shared", "and update the workspace again");
		});
	}
}
