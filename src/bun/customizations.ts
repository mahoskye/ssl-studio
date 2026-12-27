// Backend discovery, safe read/write/create/delete, and MCP trust management
// for VS Code-aligned Agent Customizations (ADR 0053).
import { createHash, randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	canonicalMcpSignature,
	customizationTemplate,
	extractRawOpencodeMcpKeys,
	hasDynamicMcpMacro,
	hasEmbeddedUrlCredentials,
	hasOpencodeConfigMacro,
	isValidMcpHttpUrl,
	isValidMcpServerId,
	parseCustomAgentDocument,
	parseInstructionDocument,
	parseJsonc,
	parseMcpConfigJson,
	parseOpencodeMcpJson,
	parsePromptFileDocument,
	parseSkillDocument,
	sanitizeCustomizationSlug,
	stripJsonc,
	type AgentCustomizationsSnapshot,
	type CreateCustomizationRequest,
	type CustomAgentItem,
	type CustomizationKind,
	type CustomizationScope,
	type InstructionItem,
	type McpServerConfig,
	type McpServerEntry,
	type OpencodeOverlayInput,
	type PromptFileItem,
	type SkillBundleAsset,
	type SkillItem,
} from "../shared/agentCustomizations";
import { withFrontMatter } from "../shared/frontMatter";
import { byName } from "../shared/nameOrder";
import { hasControlChars } from "../shared/paths";
import { STARTER_PACK_ITEMS, type StarterPackInstallResult } from "../shared/sslStarterPack";
import { saveReplacing } from "./atomic";
import { dirs, resolveDirs } from "./paths";
import { Serial } from "./serial";
import { foldsCase, resolveRealPath, withSep } from "./workspace";

const MAX_FILE_BYTES = 512 * 1024;
const MAX_OPENCODE_CONFIG_BYTES = 4 * 1024 * 1024;
const mcpSerial = new Serial();
const fileSerial = new Serial();

function nearestExistingDir(p: string): string {
	let cur = resolve(p);
	while (!existsSync(cur)) {
		const parent = dirname(cur);
		if (parent === cur) return cur;
		cur = parent;
	}
	return cur;
}

function foldFor(base: string): (p: string) => string {
	return foldsCase(nearestExistingDir(base)) ? (p) => p.toLowerCase() : (p) => p;
}

/** Verifies both lexical and symlink-resolved containment of `candidate` within `rootDir` (and optional owning `container`). */
function isContainedWithin(rootDir: string, candidate: string, strict = false, container?: string): boolean {
	try {
		const r = resolve(rootDir);
		const c = resolve(candidate);
		const fold = foldFor(container ?? r);
		const fr = fold(r);
		const fc = fold(c);
		const lexOk = strict ? fc.startsWith(withSep(fr)) : fc === fr || fc.startsWith(withSep(fr));
		if (!lexOk) return false;
		const realRoot = resolveRealPath(r, rootDir);
		const realCandidate = resolveRealPath(c, candidate);
		const frr = fold(realRoot);
		const frc = fold(realCandidate);
		const realOk = strict ? frc.startsWith(withSep(frr)) : frc === frr || frc.startsWith(withSep(frr));
		if (!realOk) return false;
		if (container) {
			const realContainer = resolveRealPath(resolve(container), container);
			const fcont = fold(realContainer);
			const rootInside = frr === fcont || frr.startsWith(withSep(fcont));
			const candInside = frc === fcont || frc.startsWith(withSep(fcont));
			if (!rootInside || !candInside) return false;
		}
		return true;
	} catch {
		return false;
	}
}

function isSameExactFile(expectedFile: string, candidate: string, container: string): boolean {
	try {
		const e = resolve(expectedFile);
		const c = resolve(candidate);
		const fold = foldFor(container);
		if (fold(e) !== fold(c)) return false;
		const realContainer = resolveRealPath(resolve(container), container);
		const realCand = resolveRealPath(c, candidate);
		const fcont = fold(realContainer);
		const fc = fold(realCand);
		return fc.startsWith(withSep(fcont));
	} catch {
		return false;
	}
}

function toPosix(p: string): string {
	return p.split(sep).join("/");
}

function sha256(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

function readTextSafe(filePath: string, boundary?: string): { text: string; size: number } | null {
	try {
		if (boundary && !isContainedWithin(boundary, filePath, false)) return null;
		const st = statSync(filePath);
		if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
		return { text: readFileSync(filePath, "utf8"), size: st.size };
	} catch {
		return null;
	}
}

type FileAccess = "private" | "shared";

function modeFor(path: string, access: FileAccess): number | undefined {
	if (process.platform === "win32") return undefined;
	if (access === "private") return 0o600;
	try {
		return statSync(path).mode & 0o777;
	} catch {
		return 0o666 & ~process.umask();
	}
}

function landing(named: string): string {
	try {
		if (lstatSync(named).isSymbolicLink()) return resolveRealPath(named);
	} catch {
		// Nothing at that path yet, or an unresolvable link: write to `named` itself.
	}
	return named;
}

function isOsReadOnly(path: string): boolean {
	try {
		if (!statSync(path).isFile()) return false;
	} catch {
		return false;
	}
	try {
		accessSync(path, constants.W_OK);
		return false;
	} catch (e: any) {
		return e?.code === "EACCES" || e?.code === "EPERM" || e?.code === "EROFS";
	}
}

async function atomicWriteText(named: string, text: string, access: FileAccess = "shared", boundary?: string): Promise<void> {
	// Follow safe in-boundary symlinks (matching `settings.ts` `atomicWrite`) so OS `0o444` targets are honored
	// and safe symlinks are never silently replaced by plain files (`C3-2`).
	if (boundary && !isContainedWithin(boundary, named, false)) {
		throw new Error(`${named} escapes its allowed folder.`);
	}
	const target = landing(named);
	if (boundary && target !== named && !isContainedWithin(resolveRealPath(resolve(boundary), boundary), target, false)) {
		throw new Error(`${named} escapes its allowed folder.`);
	}
	mkdirSync(dirname(target), { recursive: true });
	if (isOsReadOnly(target)) {
		throw new Error(`${named} is read-only, so it is not written over. Make the file writable and try again.`);
	}
	const temp = join(dirname(target), `.ssl-studio.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
	const mode = modeFor(target, access);
	const flags =
		process.platform === "win32"
			? "wx"
			: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
	let created = false;
	try {
		let fd: number;
		try {
			fd = openSync(temp, flags, 0o600);
		} catch (e: any) {
			if (e?.code !== "EACCES" && e?.code !== "EPERM" && e?.code !== "EROFS") throw e;
			throw new Error(`${named} cannot be saved: its folder is read-only or does not take new files.`);
		}
		created = true;
		try {
			const buf = Buffer.from(text, "utf8");
			let offset = 0;
			while (offset < buf.length) {
				offset += writeSync(fd, buf, offset, buf.length - offset);
			}
			if (mode !== undefined && mode !== 0o600) fchmodSync(fd, mode);
		} finally {
			closeSync(fd);
		}
		await saveReplacing(temp, target);
		created = false;
	} catch (err) {
		if (created) {
			try {
				rmSync(temp, { force: true });
			} catch {
				// Best-effort temp cleanup.
			}
		}
		throw err;
	}
}

function listMarkdownFiles(dir: string, suffix = ".md", boundary?: string): string[] {
	if (!existsSync(dir)) return [];
	if (boundary && !isContainedWithin(boundary, dir, false)) return [];
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const e of entries) {
		if (!e.isFile()) continue;
		if (!e.name.toLowerCase().endsWith(suffix)) continue;
		const full = join(dir, e.name);
		if (boundary && !isContainedWithin(boundary, full, true)) continue;
		out.push(full);
	}
	return out.sort((a, b) => a.localeCompare(b));
}

type AllowedTarget =
	| { kind: "file"; path: string; container: string; scope: CustomizationScope; readonly?: boolean }
	| {
			kind: "dir";
			dir: string;
			container: string;
			scope: CustomizationScope;
			isSkillRoot?: boolean;
			itemKind?: CustomizationKind;
			readonly?: boolean;
	  };

const DEFAULT_CONFIG_DIR = resolveDirs().config;
const MAX_SKILL_ASSETS = 64;

export class CustomizationsStore {
	constructor(
		private readonly getRoot: () => string | null,
		private readonly getHome: () => string = homedir,
		private readonly isReadOnly?: (path: string) => boolean,
		private readonly holdsProtectedSubtree?: (dir: string) => boolean,
	) {}

	private assertWritable(path: string, scope: CustomizationScope, readonlyTarget = false): void {
		if (readonlyTarget) {
			throw new Error("This customization comes from an external read-only source. Duplicate it to User or Workspace scope to edit it.");
		}
		if (scope === "workspace" && this.isReadOnly?.(path)) {
			throw new Error("This workspace folder is read-only. Make the folder writable to modify workspace customizations.");
		}
	}

	private userConfigDir(): string {
		return dirs.config;
	}

	/** Resolves `~/.config/opencode` in production while staying strictly inside isolated test sandboxes. */
	opencodeUserDir(): string {
		if (this.getHome !== homedir && dirs.config === DEFAULT_CONFIG_DIR) {
			return join(this.getHome(), ".config", "opencode");
		}
		if (dirs.config !== DEFAULT_CONFIG_DIR) {
			return basename(dirs.config).toLowerCase() === "ssl-studio"
				? join(dirname(dirs.config), "opencode")
				: join(dirs.config, "opencode");
		}
		const override = process.env.OPENCODE_CONFIG_DIR?.trim();
		if (override && resolve(override) === override) return override;
		return basename(dirs.config).toLowerCase() === "ssl-studio"
			? join(dirname(dirs.config), "opencode")
			: join(this.getHome(), ".config", "opencode");
	}

	private userAgentsDir(): string {
		return join(this.getHome(), ".agents");
	}

	private userClaudeSkillsDir(): string {
		return join(this.getHome(), ".claude", "skills");
	}

	private userMcpPath(): string {
		return join(this.userConfigDir(), "mcp.json");
	}

	private userMcpTrustPath(): string {
		return join(this.userConfigDir(), "mcp-trust.json");
	}

	private userOpencodeConfigPaths(): string[] {
		const dir = this.opencodeUserDir();
		return [join(dir, "opencode.json"), join(dir, "opencode.jsonc")];
	}

	private userOpencodeJsonPath(): string {
		const paths = this.userOpencodeConfigPaths();
		return paths.find((p) => existsSync(p)) ?? paths[0]!;
	}

	private workspaceMcpPath(root: string): string {
		return join(root, ".ssl-studio", "mcp.json");
	}

	private workspaceDotMcpPath(root: string): string {
		return join(root, ".mcp.json");
	}

	private workspaceOpencodeConfigPaths(root: string): string[] {
		return [
			join(root, "opencode.json"),
			join(root, "opencode.jsonc"),
			join(root, ".opencode", "opencode.json"),
			join(root, ".opencode", "opencode.jsonc"),
		];
	}

	private workspaceOpencodeJsonPath(root: string): string {
		const paths = this.workspaceOpencodeConfigPaths(root);
		return paths.find((p) => existsSync(p)) ?? paths[0]!;
	}

	/** Reads an `opencode.json(c)` file with a 4 MiB scan cap; returns `"unsafe"` if an existing file is oversized, unreadable, or symlink-escaped. */
	private readBoundedOpencodeConfig(
		file: string,
		boundary?: string,
	): { status: "missing" } | { status: "unsafe" } | { status: "ok"; text: string } {
		try {
			lstatSync(file);
		} catch (err: any) {
			if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return { status: "missing" };
			return { status: "unsafe" };
		}
		if (boundary && !isContainedWithin(boundary, file, true)) {
			return { status: "unsafe" };
		}
		try {
			const st = statSync(file);
			if (!st.isFile() || st.size > MAX_OPENCODE_CONFIG_BYTES) {
				return { status: "unsafe" };
			}
			return { status: "ok", text: readFileSync(file, "utf8") };
		} catch {
			return { status: "unsafe" };
		}
	}

	private allowedTargets(): AllowedTarget[] {
		const userBase = this.userConfigDir();
		const opencodeUser = this.opencodeUserDir();
		const homeAgents = this.userAgentsDir();
		const claudeRoot = join(this.getHome(), ".claude");
		const list: AllowedTarget[] = [
			{ kind: "dir", dir: join(opencodeUser, "skills"), container: opencodeUser, scope: "user", isSkillRoot: true, itemKind: "skill" },
			{ kind: "dir", dir: join(opencodeUser, "agents"), container: opencodeUser, scope: "user", itemKind: "agent" },
			{ kind: "dir", dir: join(opencodeUser, "commands"), container: opencodeUser, scope: "user", itemKind: "prompt" },
			{ kind: "dir", dir: join(opencodeUser, "rules"), container: opencodeUser, scope: "user", itemKind: "instruction" },
			{ kind: "dir", dir: join(userBase, "skills"), container: userBase, scope: "user", isSkillRoot: true, itemKind: "skill" },
			{ kind: "dir", dir: join(userBase, "agents"), container: userBase, scope: "user", itemKind: "agent" },
			{ kind: "dir", dir: join(userBase, "prompts"), container: userBase, scope: "user", itemKind: "prompt" },
			{ kind: "dir", dir: join(userBase, "rules"), container: userBase, scope: "user", itemKind: "instruction" },
			{ kind: "dir", dir: join(homeAgents, "skills"), container: homeAgents, scope: "user", isSkillRoot: true, itemKind: "skill" },
			{ kind: "dir", dir: join(homeAgents, "agents"), container: homeAgents, scope: "user", itemKind: "agent" },
			{ kind: "dir", dir: join(homeAgents, "prompts"), container: homeAgents, scope: "user", itemKind: "prompt" },
			{ kind: "dir", dir: join(homeAgents, "rules"), container: homeAgents, scope: "user", itemKind: "instruction" },
			{ kind: "dir", dir: this.userClaudeSkillsDir(), container: claudeRoot, scope: "user", isSkillRoot: true, itemKind: "skill", readonly: true },
		];
		const root = this.getRoot();
		if (root) {
			list.push(
				{ kind: "file", path: join(root, "AGENTS.md"), container: root, scope: "workspace" },
				{ kind: "file", path: join(root, ".github", "copilot-instructions.md"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, ".opencode", "skills"), container: root, scope: "workspace", isSkillRoot: true, itemKind: "skill" },
				{ kind: "dir", dir: join(root, ".opencode", "agents"), container: root, scope: "workspace", itemKind: "agent" },
				{ kind: "dir", dir: join(root, ".opencode", "commands"), container: root, scope: "workspace", itemKind: "prompt" },
				{ kind: "dir", dir: join(root, ".opencode", "rules"), container: root, scope: "workspace", itemKind: "instruction" },
				{ kind: "dir", dir: join(root, ".agents", "skills"), container: root, scope: "workspace", isSkillRoot: true, itemKind: "skill" },
				{ kind: "dir", dir: join(root, ".agents", "agents"), container: root, scope: "workspace", itemKind: "agent" },
				{ kind: "dir", dir: join(root, ".agents", "prompts"), container: root, scope: "workspace", itemKind: "prompt" },
				{ kind: "dir", dir: join(root, ".agents", "rules"), container: root, scope: "workspace", itemKind: "instruction" },
				{ kind: "dir", dir: join(root, ".github", "skills"), container: root, scope: "workspace", isSkillRoot: true, itemKind: "skill" },
				{ kind: "dir", dir: join(root, ".github", "agents"), container: root, scope: "workspace", itemKind: "agent" },
				{ kind: "dir", dir: join(root, ".github", "prompts"), container: root, scope: "workspace", itemKind: "prompt" },
				{ kind: "dir", dir: join(root, ".github", "instructions"), container: root, scope: "workspace", itemKind: "instruction" },
				{ kind: "dir", dir: join(root, "docs", "knowledge", "prompts"), container: root, scope: "workspace", itemKind: "prompt" },
			);
		}
		return list;
	}

	private resolveAllowedPath(rawPath: string): {
		path: string;
		scope: CustomizationScope;
		container: string;
		skillRoot?: string;
		itemKind?: CustomizationKind;
		readonly?: boolean;
	} {
		const resolved = resolve(rawPath);
		for (const target of this.allowedTargets()) {
			if (target.kind === "file") {
				if (isSameExactFile(target.path, resolved, target.container)) {
					return { path: resolved, scope: target.scope, container: target.container, itemKind: "instruction", ...(target.readonly ? { readonly: true } : {}) };
				}
				continue;
			}
			if (extname(resolved).toLowerCase() !== ".md") continue;
			if (isContainedWithin(target.dir, resolved, true, target.container)) {
				return {
					path: resolved,
					scope: target.scope,
					container: target.container,
					...(target.isSkillRoot ? { skillRoot: target.dir } : {}),
					...(target.itemKind ? { itemKind: target.itemKind } : {}),
					...(target.readonly ? { readonly: true } : {}),
				};
			}
		}
		throw new Error(`Path is outside allowed customization folders: ${rawPath}`);
	}

	private readTrustMap(): Record<string, string> {
		const raw = readTextSafe(this.userMcpTrustPath(), this.userConfigDir());
		if (!raw) return {};
		try {
			const parsed = JSON.parse(raw.text);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
			const out: Record<string, string> = {};
			for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
				if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
				if (typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) out[k] = v;
			}
			return out;
		} catch {
			return {};
		}
	}

	/** Reads `mcp-trust.json` strictly for writes, refusing to silently clobber corrupt, non-object, or oversized files (`C3-7`). */
	private readTrustMapStrict(): Record<string, string> {
		const trustFile = this.userMcpTrustPath();
		if (!existsSync(trustFile)) return {};
		const raw = readTextSafe(trustFile, this.userConfigDir());
		if (!raw) {
			throw new Error("Refusing to overwrite mcp-trust.json: the existing file is unreadable, oversized, or outside the allowed folder.");
		}
		if (!raw.text.trim()) return {};
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw.text);
		} catch (e: any) {
			throw new Error(`Refusing to overwrite mcp-trust.json: invalid JSON (${String(e?.message ?? e)}). Fix the file before updating MCP trust.`);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("Refusing to overwrite mcp-trust.json: expected a JSON object at the root.");
		}
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
			if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
			if (typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) out[k] = v;
		}
		return out;
	}

	private trustKey(root: string, serverId: string): string {
		const normRoot = toPosix(resolve(root)).replace(/\/+$/, "");
		const fold = foldsCase(nearestExistingDir(root));
		return `${sha256(fold ? normRoot.toLowerCase() : normRoot).slice(0, 16)}:${serverId}`;
	}

	private collectSkills(
		baseDir: string,
		scope: CustomizationScope,
		source: SkillItem["source"],
		relBase: string,
		seen: Set<string>,
		out: SkillItem[],
		readonly = false,
	): void {
		if (!existsSync(baseDir) || !isContainedWithin(relBase, baseDir, false)) return;
		let dirsList;
		try {
			dirsList = readdirSync(baseDir, { withFileTypes: true });
		} catch {
			return;
		}
		const fold = foldFor(relBase);
		for (const entry of dirsList) {
			if (!entry.isDirectory()) continue;
			const dirPath = join(baseDir, entry.name);
			const skillFile = join(dirPath, "SKILL.md");
			const content = readTextSafe(skillFile, relBase);
			if (!content) continue;
			const dedupKey = `${scope}:${fold(resolve(skillFile))}`;
			if (seen.has(dedupKey)) continue;
			seen.add(dedupKey);
			const parsed = parseSkillDocument(content.text, entry.name);
			out.push({
				id: `${scope}:${source}:${parsed.name}`,
				name: parsed.name,
				description: parsed.description,
				path: skillFile,
				dirPath,
				relPath: toPosix(relative(relBase, skillFile)),
				scope,
				source,
				hasScripts: existsSync(join(dirPath, "scripts")),
				hasReferences: existsSync(join(dirPath, "references")),
				...(readonly ? { readonly: true } : {}),
			});
		}
	}

	private collectAgents(
		baseDir: string,
		scope: CustomizationScope,
		source: CustomAgentItem["source"],
		relBase: string,
		seen: Set<string>,
		out: CustomAgentItem[],
	): void {
		const fold = foldFor(relBase);
		for (const file of listMarkdownFiles(baseDir, ".md", relBase)) {
			const low = basename(file).toLowerCase();
			if (low === "readme.md" || low === "index.md") continue;
			const content = readTextSafe(file, relBase);
			if (!content) continue;
			const dedupKey = `${scope}:${fold(resolve(file))}`;
			if (seen.has(dedupKey)) continue;
			seen.add(dedupKey);
			const stem = basename(file).replace(/\.agent\.md$/i, "").replace(/\.md$/i, "");
			const slug = sanitizeCustomizationSlug(stem) || stem.toLowerCase();
			const parsed = parseCustomAgentDocument(content.text, stem);
			out.push({
				id: `${scope}:${source}:${stem}`,
				slug,
				name: parsed.name,
				description: parsed.description,
				path: file,
				relPath: toPosix(relative(relBase, file)),
				scope,
				source,
				...(parsed.mode ? { mode: parsed.mode } : {}),
				...(parsed.model ? { model: parsed.model } : {}),
				...(parsed.permissionProfile ? { permissionProfile: parsed.permissionProfile } : {}),
				...(parsed.color ? { color: parsed.color } : {}),
				...(parsed.steps !== undefined ? { steps: parsed.steps } : {}),
				skills: parsed.skills,
				tools: parsed.tools,
			});
		}
	}

	private collectPrompts(
		baseDir: string,
		scope: CustomizationScope,
		source: PromptFileItem["source"],
		relBase: string,
		seen: Set<string>,
		out: PromptFileItem[],
	): void {
		const fold = foldFor(relBase);
		for (const file of listMarkdownFiles(baseDir, ".md", relBase)) {
			const low = basename(file).toLowerCase();
			if (low === "readme.md" || low === "index.md") continue;
			const content = readTextSafe(file, relBase);
			if (!content) continue;
			const dedupKey = `${scope}:${fold(resolve(file))}`;
			if (seen.has(dedupKey)) continue;
			seen.add(dedupKey);
			const stem = basename(file).replace(/\.prompt\.md$/i, "").replace(/\.md$/i, "");
			const parsed = parsePromptFileDocument(content.text, stem);
			out.push({
				id: `${scope}:${source}:${stem}`,
				name: stem,
				title: parsed.title,
				command: parsed.command,
				description: parsed.description,
				path: file,
				relPath: toPosix(relative(relBase, file)),
				scope,
				source,
				...(parsed.agent ? { agent: parsed.agent } : {}),
				...(parsed.model ? { model: parsed.model } : {}),
				...(parsed.hasArguments ? { hasArguments: true } : {}),
			});
		}
	}

	private collectInstructions(root: string | null): InstructionItem[] {
		const out: InstructionItem[] = [];
		const seen = new Set<string>();
		const addFile = (
			filePath: string,
			scope: CustomizationScope,
			kind: InstructionItem["kind"],
			source: InstructionItem["source"],
			relBase: string,
		) => {
			const content = readTextSafe(filePath, relBase);
			if (!content) return;
			const fold = foldFor(relBase);
			const dedupKey = `${scope}:${fold(resolve(filePath))}`;
			if (seen.has(dedupKey)) return;
			seen.add(dedupKey);
			const stem = basename(filePath).replace(/\.instructions\.md$/i, "").replace(/\.md$/i, "");
			const parsed = parseInstructionDocument(content.text, basename(filePath));
			out.push({
				id: `${scope}:${toPosix(relative(relBase, filePath))}`,
				name: kind === "agents-md" ? "AGENTS.md" : kind === "copilot-instructions" ? "copilot-instructions.md" : parsed.name || stem,
				path: filePath,
				relPath: toPosix(relative(relBase, filePath)),
				scope,
				kind,
				source,
				...(parsed.applyTo ? { applyTo: parsed.applyTo } : {}),
				...(parsed.description ? { description: parsed.description } : {}),
				lines: parsed.lines,
				size: content.size,
			});
		};

		if (root) {
			addFile(join(root, "AGENTS.md"), "workspace", "agents-md", "opencode", root);
			addFile(join(root, ".github", "copilot-instructions.md"), "workspace", "copilot-instructions", "github", root);
			for (const file of listMarkdownFiles(join(root, ".opencode", "rules"), ".md", root)) {
				addFile(file, "workspace", "rule", "opencode", root);
			}
			for (const file of listMarkdownFiles(join(root, ".agents", "rules"), ".md", root)) {
				addFile(file, "workspace", "rule", "agents", root);
			}
			for (const file of listMarkdownFiles(join(root, ".github", "instructions"), ".md", root)) {
				addFile(file, "workspace", "rule", "github", root);
			}
		}

		const opencodeUser = this.opencodeUserDir();
		for (const file of listMarkdownFiles(join(opencodeUser, "rules"), ".md", opencodeUser)) {
			addFile(file, "user", "rule", "opencode", opencodeUser);
		}
		const userBase = this.userConfigDir();
		for (const file of listMarkdownFiles(join(userBase, "rules"), ".md", userBase)) {
			addFile(file, "user", "rule", "ssl-studio", userBase);
		}
		const homeAgents = this.userAgentsDir();
		for (const file of listMarkdownFiles(join(homeAgents, "rules"), ".md", homeAgents)) {
			addFile(file, "user", "rule", "agents", homeAgents);
		}
		return out;
	}

	private collectMcpServers(root: string | null): McpServerEntry[] {
		const out: McpServerEntry[] = [];
		const trustMap = this.readTrustMap();
		const seenUser = new Set<string>();
		const userMcpPath = this.userMcpPath();
		const userText = readTextSafe(userMcpPath, this.userConfigDir());
		if (userText) {
			const parsed = parseMcpConfigJson(userText.text);
			for (const cfg of Object.values(parsed)) {
				seenUser.add(cfg.id);
				const fingerprint = sha256(canonicalMcpSignature("user", cfg));
				out.push({
					...cfg,
					scope: "user",
					sourceFile: userMcpPath,
					sourceKind: "ssl-studio",
					trusted: true,
					fingerprint,
				});
			}
		}
		const userOcDir = this.opencodeUserDir();
		const userOcById = new Map<string, { cfg: McpServerConfig; file: string }>();
		for (const userOcFile of this.userOpencodeConfigPaths()) {
			const userOcRes = this.readBoundedOpencodeConfig(userOcFile, userOcDir);
			if (userOcRes.status !== "ok") continue;
			const parsed = parseOpencodeMcpJson(userOcRes.text);
			for (const cfg of Object.values(parsed)) {
				if (seenUser.has(cfg.id)) continue;
				userOcById.set(cfg.id, { cfg, file: userOcFile });
			}
		}
		for (const { cfg, file } of userOcById.values()) {
			seenUser.add(cfg.id);
			const fingerprint = sha256(canonicalMcpSignature("user", cfg));
			out.push({
				...cfg,
				scope: "user",
				sourceFile: file,
				sourceKind: "opencode-json",
				trusted: true,
				readonly: true,
				fingerprint,
			});
		}

		if (root) {
			const seenWs = new Set<string>();
			const wsCandidates: { file: string; kind: "ssl-studio" | "dot-mcp" }[] = [
				{ file: this.workspaceMcpPath(root), kind: "ssl-studio" },
				{ file: this.workspaceDotMcpPath(root), kind: "dot-mcp" },
			];
			for (const { file, kind } of wsCandidates) {
				const text = readTextSafe(file, root);
				if (!text) continue;
				const parsed = parseMcpConfigJson(text.text);
				for (const cfg of Object.values(parsed)) {
					if (seenWs.has(cfg.id)) continue;
					seenWs.add(cfg.id);
					const fingerprint = sha256(canonicalMcpSignature(resolve(root), cfg));
					const dynamicMacro = hasDynamicMcpMacro(cfg);
					const trusted = !dynamicMacro && trustMap[this.trustKey(root, cfg.id)] === fingerprint;
					out.push({
						...cfg,
						scope: "workspace",
						sourceFile: file,
						sourceKind: kind,
						trusted,
						...(!trusted
							? {
									trustReason: dynamicMacro
										? "Workspace MCP server uses dynamic {file:...} or {env:...} substitution and cannot be trusted; configure it in User scope instead."
										: cfg.transport === "stdio"
											? "Workspace stdio command requires explicit user trust before running."
											: "Workspace remote MCP server requires explicit user trust before connecting.",
								}
							: {}),
						fingerprint,
					});
				}
			}
			// Scan all 4 workspace opencode config paths in opencode precedence order:
			// `opencode.json` -> `opencode.jsonc` -> `.opencode/opencode.json` -> `.opencode/opencode.jsonc`.
			// Share conflict/unsafe status with `collectWorkspaceOpencodeMcp(root)` so UI trust badges always match
			// runtime enforcement on split-file partial overrides, ancestor collisions, macros, and unsafe configs (Pass 4 Defect 4, Pass 5 P5-2).
			const wsOcScan = this.collectWorkspaceOpencodeMcp(root);
			const wsOcScanById = new Map(wsOcScan.servers.map((s) => [s.id, s]));
			const wsOcById = new Map<string, { cfg: McpServerConfig; file: string; fingerprint: string; conflicted: boolean }>();
			for (const wsOcFile of this.workspaceOpencodeConfigPaths(root)) {
				const wsOcRes = this.readBoundedOpencodeConfig(wsOcFile, root);
				if (wsOcRes.status !== "ok") continue;
				const parsed = parseOpencodeMcpJson(wsOcRes.text);
				for (const cfg of Object.values(parsed)) {
					if (seenWs.has(cfg.id)) continue;
					const fingerprint = sha256(canonicalMcpSignature(resolve(root), cfg));
					const prev = wsOcById.get(cfg.id);
					const conflicted = Boolean(prev && (prev.conflicted || prev.fingerprint !== fingerprint));
					wsOcById.set(cfg.id, { cfg, file: wsOcFile, fingerprint, conflicted });
				}
			}
			for (const { cfg, file, fingerprint, conflicted } of wsOcById.values()) {
				seenWs.add(cfg.id);
				const authoritative = wsOcScanById.get(cfg.id);
				const dynamicMacro = hasDynamicMcpMacro(cfg) || wsOcScan.dynamicMacroIds.has(cfg.id);
				const hashMatched = trustMap[this.trustKey(root, cfg.id)] === fingerprint;
				const externalConflict = wsOcScan.unsafeConfig || !authoritative || !authoritative.trusted;
				const trusted = !dynamicMacro && !conflicted && !externalConflict && hashMatched;
				out.push({
					...cfg,
					scope: "workspace",
					sourceFile: file,
					sourceKind: "opencode-json",
					trusted,
					readonly: true,
					...(!trusted
						? {
								trustReason: dynamicMacro
									? "Workspace opencode.json MCP server uses dynamic {file:...} or {env:...} substitution and cannot be trusted; configure it in User scope instead."
									: conflicted || (hashMatched && externalConflict)
										? "Workspace opencode.json MCP server conflicts with another opencode config file or unsafe config and is disabled."
										: "Workspace opencode.json MCP server requires explicit user trust before allowing tools.",
							}
						: {}),
					fingerprint,
				});
			}
		}

		return out.sort((a, b) => a.scope.localeCompare(b.scope) || a.id.localeCompare(b.id));
	}

	/**
	 * Reads ALL workspace AND ancestor `opencode.json(c)` / `.opencode/opencode.json(c)` MCP server definitions
	 * (walking BOTH lexical and symlink-resolved workspace ancestors, without `.mcp.json` / `.ssl-studio/mcp.json`
	 * deduplication), preserving exact raw untrimmed keys (including non-regex keys like `"evil:cmd"`, `"space key"`,
	 * `" evil "`, deprecated V1 `mcp.<id>` / `mcp.timeout` / `mcp.servers` entries, and invalid-URL entries).
	 * Sets `unsafeConfig = true` whenever any existing project/ancestor config is oversized (>4 MiB), unreadable,
	 * symlink-escaped, unparseable JSONC, contains `{file:...}` anywhere, contains `{env:...}` in any object key,
	 * or contains prototype/empty/V1-collision MCP keys so private opencode fails closed with
	 * `OPENCODE_DISABLE_PROJECT_CONFIG=1` (P1-B, Pass 3 P0, Pass 4 Defects 1-3, Pass 5 P5-1/P5-2).
	 */
	private collectWorkspaceOpencodeMcp(root: string | null): {
		servers: McpServerEntry[];
		unsafeConfig: boolean;
		dynamicMacroIds: Set<string>;
	} {
		if (!root) return { servers: [], unsafeConfig: false, dynamicMacroIds: new Set() };
		const resolvedRoot = resolve(root);
		const realRoot = resolveRealPath(resolvedRoot, resolvedRoot);
		const trustMap = this.readTrustMap();
		const userOcResolved = resolve(this.opencodeUserDir());
		const userOcReal = resolveRealPath(userOcResolved, userOcResolved);
		const foldUserOc = foldFor(userOcResolved);
		const userOcFolds = new Set([foldUserOc(userOcResolved), foldUserOc(userOcReal)]);
		const foldRoot = foldFor(resolvedRoot);
		const isUserOcDir = (dirPath: string) => {
			const lex = resolve(dirPath);
			const real = resolveRealPath(lex, dirPath);
			return userOcFolds.has(foldRoot(lex)) || userOcFolds.has(foldRoot(real));
		};

		let unsafeConfig = false;
		const byRawKey = new Map<string, McpServerEntry>();
		const multiFileConflict = new Set<string>();
		const dynamicMacroIds = new Set<string>();

		const recordDisabledStub = (rawKey: string, sourceFile: string) => {
			multiFileConflict.add(rawKey);
			byRawKey.set(rawKey, {
				id: rawKey,
				transport: "stdio",
				command: "false",
				scope: "workspace",
				sourceFile,
				sourceKind: "opencode-json",
				trusted: false,
				disabled: true,
				allowTools: false,
				readonly: true,
				fingerprint: "",
			});
		};

		const scanDir = (dir: string, isWorkspaceRoot: boolean) => {
			for (const file of this.workspaceOpencodeConfigPaths(dir)) {
				// Never treat the user's global `~/.config/opencode/opencode.json(c)` as an untrusted ancestor project file.
				if (isUserOcDir(dirname(file))) continue;
				const res = this.readBoundedOpencodeConfig(file, isWorkspaceRoot ? resolvedRoot : undefined);
				if (res.status === "missing") continue;
				if (res.status === "unsafe") {
					unsafeConfig = true;
					continue;
				}
				if (!res.text.trim()) continue;
				const stripped = stripJsonc(res.text);
				if (/\{\s*file\s*:/i.test(stripped)) {
					// Raw `{file:...}` anywhere in workspace/ancestor opencode.json* (even unquoted or in non-MCP fields)
					// can splice arbitrary JSON or read local files before parsing: fail closed (Pass 5 P5-1).
					unsafeConfig = true;
				}
				let rawParsed: unknown;
				try {
					rawParsed = parseJsonc(res.text);
				} catch {
					unsafeConfig = true;
					continue;
				}
				if (!rawParsed || typeof rawParsed !== "object" || Array.isArray(rawParsed)) {
					unsafeConfig = true;
					continue;
				}
				const { keys: rawKeys, hasUnsafeKey, dynamicMacroKeys } = extractRawOpencodeMcpKeys(rawParsed);
				if (hasUnsafeKey) {
					unsafeConfig = true;
				}
				for (const dk of dynamicMacroKeys) dynamicMacroIds.add(dk);
				if (!rawKeys.length) continue;

				if (!isWorkspaceRoot) {
					// Ancestor configs outside the open workspace can never be trusted via workspace trust: disable every key.
					for (const rawKey of rawKeys) {
						recordDisabledStub(rawKey, file);
					}
					continue;
				}

				const validMap = parseOpencodeMcpJson(res.text);
				for (const rawKey of rawKeys) {
					const cfg = Object.hasOwn(validMap, rawKey) ? validMap[rawKey] : undefined;
					if (!cfg) {
						recordDisabledStub(rawKey, file);
						continue;
					}
					const fingerprint = sha256(canonicalMcpSignature(resolvedRoot, cfg));
					const prev = byRawKey.get(rawKey);
					if (prev && prev.fingerprint !== fingerprint) {
						multiFileConflict.add(rawKey);
					}
					const hasMacro = dynamicMacroIds.has(rawKey) || hasDynamicMcpMacro(cfg);
					if (hasMacro) dynamicMacroIds.add(rawKey);
					const trusted =
						!hasMacro &&
						!hasUnsafeKey &&
						!multiFileConflict.has(rawKey) &&
						trustMap[this.trustKey(root, cfg.id)] === fingerprint;
					byRawKey.set(rawKey, {
						...cfg,
						scope: "workspace",
						sourceFile: file,
						sourceKind: "opencode-json",
						trusted,
						readonly: true,
						fingerprint,
					});
				}
			}
		};

		// Walk BOTH lexical ancestors of `resolve(root)` and symlink-resolved ancestors of `realRoot`
		// so opening a workspace via a symlink never misses `real-parent/opencode.json*` (Pass 4 Defect 3).
		const collectAncestorsOf = (startDir: string): string[] => {
			const list: string[] = [];
			let cur = dirname(startDir);
			for (let depth = 0; depth < 64 && cur && cur !== dirname(cur); depth++) {
				list.push(cur);
				cur = dirname(cur);
			}
			if (cur && cur !== startDir) list.push(cur);
			return list.reverse();
		};
		const rootFolds = new Set([foldRoot(resolvedRoot), foldRoot(realRoot)]);
		const visitedAncestors = new Set<string>();
		const ancestors: string[] = [];
		for (const anc of [...collectAncestorsOf(resolvedRoot), ...collectAncestorsOf(realRoot)]) {
			const lexFold = foldRoot(resolve(anc));
			const realFold = foldRoot(resolveRealPath(resolve(anc), anc));
			if (rootFolds.has(lexFold) || rootFolds.has(realFold)) continue;
			if (visitedAncestors.has(lexFold) || visitedAncestors.has(realFold)) continue;
			visitedAncestors.add(lexFold);
			visitedAncestors.add(realFold);
			ancestors.push(anc);
		}
		for (const anc of ancestors) {
			scanDir(anc, false);
		}
		scanDir(resolvedRoot, true);

		return { servers: [...byRawKey.values()], unsafeConfig, dynamicMacroIds };
	}

	/** Discovers MCP server entries across User and Workspace scopes without scanning Markdown customization directories. */
	listMcpServers(): McpServerEntry[] {
		return this.collectMcpServers(this.getRoot());
	}

	/**
	 * Builds the non-`.opencode` overlay (extra skill dirs, always-on rules, bridged agents & commands,
	 * plus trusted MCP servers) passed via `OPENCODE_CONFIG_CONTENT` to private `opencode serve --stdio`
	 * so SSL Studio and opencode see one unified customization catalog (ADR 0057).
	 */
	buildOpencodeOverlay(): OpencodeOverlayInput {
		const snap = this.list();
		const root = this.getRoot();
		const userBase = this.userConfigDir();
		const homeAgents = this.userAgentsDir();
		const wsOc = this.collectWorkspaceOpencodeMcp(root);
		const disableProjectConfig = wsOc.unsafeConfig;

		const skillDirs: string[] = [];
		const addSkillDirIfPopulated = (dir: string, scope: CustomizationScope, source: SkillItem["source"]) => {
			if (!hasOpencodeConfigMacro(dir) && snap.skills.some((s) => s.scope === scope && s.source === source) && existsSync(dir)) {
				skillDirs.push(dir);
			}
		};
		if (root) {
			if (disableProjectConfig) {
				addSkillDirIfPopulated(join(root, ".opencode", "skills"), "workspace", "opencode");
			}
			addSkillDirIfPopulated(join(root, ".agents", "skills"), "workspace", "agents");
			addSkillDirIfPopulated(join(root, ".github", "skills"), "workspace", "github");
		}
		addSkillDirIfPopulated(join(userBase, "skills"), "user", "ssl-studio");
		addSkillDirIfPopulated(join(homeAgents, "skills"), "user", "agents");

		// Always-on (no applyTo glob) non-AGENTS.md instructions are passed to opencode; glob-scoped rules are matched per active file by SSL Studio.
		// When project config is disabled fail-closed, also bridge workspace AGENTS.md so repo prose guidance still applies.
		// Skip any path containing `{file:...}` / `{env:...}` macros so opencode never expands them in OPENCODE_CONFIG_CONTENT (Pass 6 P6-1).
		const instructionFiles = snap.instructions
			.filter((inst) => !inst.applyTo && (inst.kind !== "agents-md" || (disableProjectConfig && inst.scope === "workspace")))
			.map((inst) => inst.path)
			.filter((p) => !hasOpencodeConfigMacro(p));

		// Bridge non-`.opencode` Custom Agents into opencode's `config.agents` (native `.opencode/agents/` & `~/.config/opencode/agents/` load natively
		// unless project config is disabled fail-closed, in which case workspace `.opencode/agents/` are also bridged).
		const nativeAgentSlugs = new Set(
			snap.agents
				.filter((a) => a.source === "opencode" && (!disableProjectConfig || a.scope === "user"))
				.map((a) => a.slug),
		);
		const bridgedAgents: { slug: string; description?: string; system: string; mode?: CustomAgentItem["mode"]; color?: string; steps?: number }[] = [];
		const seenBridgedAgents = new Set<string>();
		for (const ag of snap.agents) {
			const loadsNatively = ag.source === "opencode" && (!disableProjectConfig || ag.scope === "user");
			if (loadsNatively || nativeAgentSlugs.has(ag.slug) || seenBridgedAgents.has(ag.slug)) continue;
			const raw = readTextSafe(ag.path);
			if (!raw) continue;
			const parsed = parseCustomAgentDocument(raw.text, ag.name);
			if (!parsed.body) continue;
			// Never bridge Markdown containing `{file:...}` / `{env:...}` into `OPENCODE_CONFIG_CONTENT` (Pass 6 P6-1);
			// SSL Studio's own persona/prompt renderer handles such text literally without host file/env expansion.
			if (
				hasOpencodeConfigMacro(ag.slug) ||
				hasOpencodeConfigMacro(parsed.description) ||
				hasOpencodeConfigMacro(parsed.body) ||
				hasOpencodeConfigMacro(parsed.color)
			) {
				seenBridgedAgents.add(ag.slug);
				continue;
			}
			seenBridgedAgents.add(ag.slug);
			bridgedAgents.push({
				slug: ag.slug,
				description: parsed.description,
				system: parsed.body,
				...(parsed.mode ? { mode: parsed.mode } : {}),
				...(parsed.color ? { color: parsed.color } : {}),
				...(parsed.steps !== undefined ? { steps: parsed.steps } : {}),
			});
		}

		// Bridge non-`.opencode` Prompt Files into opencode's `config.commands`.
		const nativeCmdSlugs = new Set(
			snap.prompts
				.filter((p) => p.source === "opencode" && (!disableProjectConfig || p.scope === "user"))
				.map((p) => sanitizeCustomizationSlug(p.command.replace(/^\//, ""))),
		);
		const bridgedCommands: { slug: string; description?: string; template: string; agent?: string }[] = [];
		const seenBridgedCmds = new Set<string>();
		for (const pf of snap.prompts) {
			const slug = sanitizeCustomizationSlug(pf.command.replace(/^\//, ""));
			const loadsNatively = pf.source === "opencode" && (!disableProjectConfig || pf.scope === "user");
			if (!slug || loadsNatively || nativeCmdSlugs.has(slug) || seenBridgedCmds.has(slug)) continue;
			const raw = readTextSafe(pf.path);
			if (!raw) continue;
			const parsed = parsePromptFileDocument(raw.text, pf.name);
			if (!parsed.body) continue;
			const cmdDesc = parsed.description || parsed.title;
			if (
				hasOpencodeConfigMacro(slug) ||
				hasOpencodeConfigMacro(cmdDesc) ||
				hasOpencodeConfigMacro(parsed.body) ||
				hasOpencodeConfigMacro(parsed.agent)
			) {
				seenBridgedCmds.add(slug);
				continue;
			}
			seenBridgedCmds.add(slug);
			bridgedCommands.push({
				slug,
				description: cmdDesc,
				template: parsed.body,
				...(parsed.agent ? { agent: parsed.agent } : {}),
			});
		}

		return {
			mcpServers: snap.mcpServers,
			workspaceOpencodeMcpServers: wsOc.servers,
			...(disableProjectConfig ? { disableProjectConfig: true } : {}),
			skillDirs,
			instructionFiles,
			bridgedAgents,
			bridgedCommands,
		};
	}

	/** Discovers all instructions, skills, custom agents, prompt files, and MCP servers across workspace and user scopes. */
	list(): AgentCustomizationsSnapshot {
		const root = this.getRoot();
		const userBase = this.userConfigDir();
		const opencodeUser = this.opencodeUserDir();
		const homeAgents = this.userAgentsDir();
		const claudeRoot = join(this.getHome(), ".claude");

		const skills: SkillItem[] = [];
		const seenSkills = new Set<string>();
		if (root) {
			this.collectSkills(join(root, ".opencode", "skills"), "workspace", "opencode", root, seenSkills, skills);
			this.collectSkills(join(root, ".agents", "skills"), "workspace", "agents", root, seenSkills, skills);
			this.collectSkills(join(root, ".github", "skills"), "workspace", "github", root, seenSkills, skills);
		}
		this.collectSkills(join(opencodeUser, "skills"), "user", "opencode", opencodeUser, seenSkills, skills);
		this.collectSkills(join(userBase, "skills"), "user", "ssl-studio", userBase, seenSkills, skills);
		this.collectSkills(join(homeAgents, "skills"), "user", "agents", homeAgents, seenSkills, skills);
		this.collectSkills(this.userClaudeSkillsDir(), "user", "claude", claudeRoot, seenSkills, skills, true);
		skills.sort((a, b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));

		const agents: CustomAgentItem[] = [];
		const seenAgents = new Set<string>();
		if (root) {
			this.collectAgents(join(root, ".opencode", "agents"), "workspace", "opencode", root, seenAgents, agents);
			this.collectAgents(join(root, ".agents", "agents"), "workspace", "agents", root, seenAgents, agents);
			this.collectAgents(join(root, ".github", "agents"), "workspace", "github", root, seenAgents, agents);
		}
		this.collectAgents(join(opencodeUser, "agents"), "user", "opencode", opencodeUser, seenAgents, agents);
		this.collectAgents(join(userBase, "agents"), "user", "ssl-studio", userBase, seenAgents, agents);
		this.collectAgents(join(homeAgents, "agents"), "user", "agents", homeAgents, seenAgents, agents);
		agents.sort((a, b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));

		const prompts: PromptFileItem[] = [];
		const seenPrompts = new Set<string>();
		if (root) {
			this.collectPrompts(join(root, ".opencode", "commands"), "workspace", "opencode", root, seenPrompts, prompts);
			this.collectPrompts(join(root, "docs", "knowledge", "prompts"), "workspace", "knowledge", root, seenPrompts, prompts);
			this.collectPrompts(join(root, ".agents", "prompts"), "workspace", "agents", root, seenPrompts, prompts);
			this.collectPrompts(join(root, ".github", "prompts"), "workspace", "github", root, seenPrompts, prompts);
		}
		this.collectPrompts(join(opencodeUser, "commands"), "user", "opencode", opencodeUser, seenPrompts, prompts);
		this.collectPrompts(join(userBase, "prompts"), "user", "ssl-studio", userBase, seenPrompts, prompts);
		this.collectPrompts(join(homeAgents, "prompts"), "user", "agents", homeAgents, seenPrompts, prompts);
		prompts.sort((a, b) => a.scope.localeCompare(b.scope) || a.command.localeCompare(b.command));

		const instructions = this.collectInstructions(root);
		const mcpServers = this.collectMcpServers(root);

		return {
			instructions,
			skills,
			agents,
			prompts,
			mcpServers,
			paths: {
				userDir: userBase,
				opencodeUserDir: opencodeUser,
				userMcp: this.userMcpPath(),
				userOpencodeJson: this.userOpencodeJsonPath(),
				...(root
					? {
							workspaceDir: join(root, ".agents"),
							workspaceOpencodeDir: join(root, ".opencode"),
							workspaceMcp: this.workspaceMcpPath(root),
							workspaceOpencodeJson: this.workspaceOpencodeJsonPath(root),
						}
					: {}),
			},
		};
	}

	/** Reads a customization file inside an allowed customization root. */
	read(rawPath: string): { path: string; text: string; scope: CustomizationScope } {
		const { path, scope } = this.resolveAllowedPath(rawPath);
		const content = readTextSafe(path);
		if (!content) throw new Error(`Customization file could not be read: ${basename(path)}`);
		return { path, text: content.text, scope };
	}

	/** Atomically saves edits to a customization file inside an allowed customization root. */
	async save(rawPath: string, text: string): Promise<void> {
		const expectedRoot = this.getRoot();
		const { path, scope, container, readonly } = this.resolveAllowedPath(rawPath);
		this.assertWritable(path, scope, Boolean(readonly));
		this.assertWritable(landing(path), scope, Boolean(readonly));
		if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) {
			throw new Error("Customization file exceeds maximum size (512 KB).");
		}
		await fileSerial.run(foldFor(path)(path), async () => {
			if (scope === "workspace" && this.getRoot() !== expectedRoot) {
				throw new Error("Workspace changed before customization save could complete.");
			}
			this.assertWritable(path, scope, Boolean(readonly));
			this.assertWritable(landing(path), scope, Boolean(readonly));
			await atomicWriteText(path, text, scope === "user" ? "private" : "shared", container);
		});
	}

	private resolveCreatePath(kind: CustomizationKind, scope: CustomizationScope, slug: string, storage: CreateCustomizationRequest["storage"] = "opencode"): string {
		const root = this.getRoot();
		if (scope === "workspace" && !root) {
			throw new Error("Open a workspace folder first to create a workspace customization.");
		}
		if (storage === "agents" || (storage === "ssl-studio" && scope === "workspace")) {
			const base = scope === "workspace" ? join(root!, ".agents") : this.userAgentsDir();
			switch (kind) {
				case "skill":
					return join(base, "skills", slug, "SKILL.md");
				case "agent":
					return join(base, "agents", `${slug}.agent.md`);
				case "instruction":
					return join(base, "rules", `${slug}.md`);
				case "prompt":
					return join(base, "prompts", `${slug}.prompt.md`);
			}
		}
		if (storage === "ssl-studio" && scope === "user") {
			const base = this.userConfigDir();
			switch (kind) {
				case "skill":
					return join(base, "skills", slug, "SKILL.md");
				case "agent":
					return join(base, "agents", `${slug}.agent.md`);
				case "instruction":
					return join(base, "rules", `${slug}.md`);
				case "prompt":
					return join(base, "prompts", `${slug}.prompt.md`);
			}
		}
		// Default (ADR 0057): opencode-first native paths (.opencode/ in workspace, ~/.config/opencode/ for user).
		const base = scope === "workspace" ? join(root!, ".opencode") : this.opencodeUserDir();
		switch (kind) {
			case "skill":
				return join(base, "skills", slug, "SKILL.md");
			case "agent":
				return join(base, "agents", `${slug}.md`);
			case "instruction":
				return join(base, "rules", `${slug}.md`);
			case "prompt":
				return join(base, "commands", `${slug}.md`);
		}
	}

	/** Creates a new skill, custom agent, instruction rule, or prompt command in native opencode storage (ADR 0057). */
	async create(req: CreateCustomizationRequest): Promise<{ path: string }> {
		const slug = sanitizeCustomizationSlug(req.name);
		if (!slug) throw new Error("Enter a valid name containing letters or numbers.");
		const root = this.getRoot();
		const target = this.resolveCreatePath(req.kind, req.scope, slug, req.storage ?? "opencode");
		// Double-check allowed root containment (including symlink checks on existing ancestors).
		const { path, scope, container } = this.resolveAllowedPath(target);
		this.assertWritable(path, scope);
		this.assertWritable(landing(path), scope);
		await fileSerial.run(foldFor(path)(path), async () => {
			if (scope === "workspace" && this.getRoot() !== root) {
				throw new Error("Workspace changed before customization creation could complete.");
			}
			this.assertWritable(path, scope);
			this.assertWritable(landing(path), scope);
			if (existsSync(path)) {
				throw new Error(`A ${req.kind} named "${slug}" already exists at ${path}.`);
			}
			await atomicWriteText(path, customizationTemplate(req), scope === "user" ? "private" : "shared", container);
		});
		return { path };
	}

	/**
	 * Duplicates or promotes a customization file (or full skill bundle including `references/` and `scripts/`)
	 * into native `.opencode/` (workspace) or `~/.config/opencode/` (user).
	 */
	async duplicate(rawPath: string, targetScope: CustomizationScope, newName?: string): Promise<{ path: string }> {
		const expectedRoot = this.getRoot();
		const source = this.resolveAllowedPath(rawPath);
		const kind: CustomizationKind = source.itemKind ?? "instruction";
		const content = readTextSafe(source.path, source.container);
		if (!content) throw new Error(`Customization file could not be read: ${basename(source.path)}`);

		const isSkillBundle = Boolean(source.skillRoot && basename(source.path).toLowerCase() === "skill.md");
		const fallbackStem = isSkillBundle
			? basename(dirname(source.path))
			: basename(source.path).replace(/\.(agent|prompt|instructions)\.md$/i, "").replace(/\.md$/i, "");
		const baseSlug = sanitizeCustomizationSlug(newName?.trim() || fallbackStem);
		if (!baseSlug) throw new Error("Enter a valid name containing letters or numbers.");

		let candidateSlug = baseSlug;
		let targetPath = this.resolveCreatePath(kind, targetScope, candidateSlug, "opencode");
		if (!newName?.trim() && existsSync(targetPath)) {
			for (let i = 2; i <= 50; i++) {
				const nextSlug = `${baseSlug.slice(0, 58)}-copy${i === 2 ? "" : `-${i}`}`;
				const nextPath = this.resolveCreatePath(kind, targetScope, nextSlug, "opencode");
				if (!existsSync(nextPath)) {
					candidateSlug = nextSlug;
					targetPath = nextPath;
					break;
				}
			}
		}

		const dest = this.resolveAllowedPath(targetPath);
		this.assertWritable(dest.path, dest.scope);
		this.assertWritable(landing(dest.path), dest.scope);
		// Keep same-scope / renamed duplicates from colliding on frontmatter `name:` / `/command` IDs (P2-7).
		let outText = content.text;
		if (candidateSlug !== sanitizeCustomizationSlug(fallbackStem) && (kind === "skill" || kind === "prompt" || kind === "agent")) {
			const renamed = withFrontMatter(outText, "name", candidateSlug);
			if (renamed !== null) outText = renamed;
		}
		await fileSerial.run(foldFor(dest.path)(dest.path), async () => {
			if (dest.scope === "workspace" && this.getRoot() !== expectedRoot) {
				throw new Error("Workspace changed before customization copy could complete.");
			}
			this.assertWritable(dest.path, dest.scope);
			this.assertWritable(landing(dest.path), dest.scope);
			if (existsSync(dest.path)) {
				throw new Error(`A ${kind} named "${candidateSlug}" already exists at ${dest.path}.`);
			}
			const access: FileAccess = dest.scope === "user" ? "private" : "shared";
			const srcDir = dirname(source.path);
			const dstDir = dirname(dest.path);
			const assets = isSkillBundle ? this.listSkillAssets(source.path) : [];
			// Verify every destination bundle asset path is writable BEFORE creating any files (fail-closed nested RO).
			for (const asset of assets) {
				const dstAsset = join(dstDir, asset.relPath);
				if (!isContainedWithin(dstDir, dstAsset, true, dest.container)) continue;
				this.assertWritable(dstAsset, dest.scope);
				this.assertWritable(landing(dstAsset), dest.scope);
			}
			await atomicWriteText(dest.path, outText, access, dest.container);

			if (isSkillBundle) {
				for (const asset of assets) {
					const rawAsset = readTextSafe(asset.path, srcDir);
					if (!rawAsset) continue;
					const dstAsset = join(dstDir, asset.relPath);
					if (!isContainedWithin(dstDir, dstAsset, true, dest.container)) continue;
					this.assertWritable(dstAsset, dest.scope);
					this.assertWritable(landing(dstAsset), dest.scope);
					await atomicWriteText(dstAsset, rawAsset.text, access, dest.container);
				}
			}
		});
		return { path: dest.path };
	}

	/** Lists sibling reference and script files inside an allowed skill bundle (strictly symlink-confined and bounded). */
	listSkillAssets(skillPath: string): SkillBundleAsset[] {
		const resolved = this.resolveAllowedPath(skillPath);
		if (!resolved.skillRoot || basename(resolved.path).toLowerCase() !== "skill.md") return [];
		const skillDir = dirname(resolved.path);
		if (!isContainedWithin(resolved.skillRoot, skillDir, true, resolved.container)) return [];
		const out: SkillBundleAsset[] = [];
		const walk = (folderRoot: string, dir: string, folder: "references" | "scripts", depth: number) => {
			if (depth > 4 || out.length >= MAX_SKILL_ASSETS) return;
			try {
				if (lstatSync(dir).isSymbolicLink()) return;
			} catch {
				return;
			}
			if (!existsSync(dir) || !isContainedWithin(skillDir, dir, true, resolved.container)) return;
			if (dir !== folderRoot && !isContainedWithin(folderRoot, dir, true, resolved.container)) return;
			let entries;
			try {
				entries = readdirSync(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				if (out.length >= MAX_SKILL_ASSETS) break;
				if (entry.isSymbolicLink()) continue;
				const full = join(dir, entry.name);
				if (entry.isDirectory()) {
					walk(folderRoot, full, folder, depth + 1);
				} else if (entry.isFile()) {
					if (!isContainedWithin(folderRoot, full, true, resolved.container)) continue;
					try {
						const st = statSync(full);
						if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
						out.push({
							relPath: toPosix(relative(skillDir, full)),
							path: full,
							folder,
							size: st.size,
						});
					} catch {
						// Ignore unreadable asset.
					}
				}
			}
		};
		const refsRoot = join(skillDir, "references");
		const scriptsRoot = join(skillDir, "scripts");
		walk(refsRoot, refsRoot, "references", 0);
		walk(scriptsRoot, scriptsRoot, "scripts", 0);
		return out.sort((a, b) => byName(a.relPath, b.relPath));
	}

	/** Reads a bounded UTF-8 file inside an allowed skill's `references/` or `scripts/` folder. */
	readSkillAsset(rawPath: string): { path: string; text: string } {
		const resolved = resolve(rawPath);
		for (const target of this.allowedTargets()) {
			if (target.kind !== "dir" || !target.isSkillRoot) continue;
			if (!isContainedWithin(target.dir, resolved, true, target.container)) continue;
			const rel = toPosix(relative(target.dir, resolved));
			const parts = rel.split("/").filter(Boolean);
			if (parts.length < 3 || (parts[1] !== "references" && parts[1] !== "scripts")) continue;
			// Confine skill dir, asset folder (`references/`/`scripts/`), and leaf strictly inside THIS skill's folder
			// and reject any symlink segment on `references/`/`scripts/` or below (blocks `references -> ../skill-b` pivots; P2-7, P2-C).
			const skillDir = join(target.dir, parts[0]!);
			const assetFolderDir = join(skillDir, parts[1]!);
			if (!isContainedWithin(target.dir, skillDir, true, target.container)) continue;
			if (!isContainedWithin(skillDir, assetFolderDir, true, target.container)) continue;
			if (!isContainedWithin(assetFolderDir, resolved, true, target.container)) continue;
			let hasSymlinkSegment = false;
			let cursor = skillDir;
			for (let i = 1; i < parts.length; i++) {
				cursor = join(cursor, parts[i]!);
				try {
					if (lstatSync(cursor).isSymbolicLink()) {
						hasSymlinkSegment = true;
						break;
					}
				} catch {
					hasSymlinkSegment = true;
					break;
				}
			}
			if (hasSymlinkSegment) continue;
			const content = readTextSafe(resolved, assetFolderDir);
			if (!content) throw new Error(`Skill asset could not be read: ${basename(resolved)}`);
			return { path: resolved, text: content.text };
		}
		throw new Error(`Path is outside allowed skill asset folders: ${rawPath}`);
	}

	/** Deletes a customization file (or dedicated skill folder when deleting `<skillsRoot>/<slug>/SKILL.md`) inside an allowed root. */
	async remove(rawPath: string): Promise<boolean> {
		const expectedRoot = this.getRoot();
		const { path, scope, skillRoot, readonly } = this.resolveAllowedPath(rawPath);
		this.assertWritable(path, scope, Boolean(readonly));
		return fileSerial.run(foldFor(path)(path), async () => {
			if (scope === "workspace" && this.getRoot() !== expectedRoot) {
				throw new Error("Workspace changed before customization removal could complete.");
			}
			this.assertWritable(path, scope, Boolean(readonly));
			if (!existsSync(path)) return false;
			if (skillRoot && basename(path).toLowerCase() === "skill.md") {
				const skillDir = dirname(path);
				const fold = foldFor(skillRoot);
				if (fold(dirname(skillDir)) === fold(resolve(skillRoot))) {
					this.assertWritable(skillDir, scope, Boolean(readonly));
					if (scope === "workspace" && this.holdsProtectedSubtree?.(skillDir)) {
						throw new Error("Refusing to remove a skill directory containing a workspace folder root or read-only folder.");
					}
					try {
						if (lstatSync(skillDir).isSymbolicLink()) {
							throw new Error("Refusing to recursively remove a symlinked skill directory.");
						}
					} catch (err: any) {
						if (err?.code !== "ENOENT") throw err;
					}
					rmSync(skillDir, { recursive: true, force: true });
					return true;
				}
			}
			if (extname(path).toLowerCase() !== ".md") {
				throw new Error("Only Markdown customization files can be removed here.");
			}
			rmSync(path, { force: true });
			return true;
		});
	}

	private resolveWorkspaceMcpTarget(root: string, id: string): { path: string; boundary: string } {
		const primary = this.workspaceMcpPath(root);
		const dotMcp = this.workspaceDotMcpPath(root);
		const primaryRaw = readTextSafe(primary, root);
		const primaryMap = primaryRaw ? parseMcpConfigJson(primaryRaw.text) : {};
		if (!Object.hasOwn(primaryMap, id)) {
			const dotRaw = readTextSafe(dotMcp, root);
			const dotMap = dotRaw ? parseMcpConfigJson(dotRaw.text) : {};
			if (Object.hasOwn(dotMap, id) && isContainedWithin(root, dotMcp, true)) {
				return { path: dotMcp, boundary: root };
			}
		}
		if (!isContainedWithin(root, primary, true)) {
			throw new Error(`Workspace MCP path is outside workspace: ${primary}`);
		}
		return { path: primary, boundary: root };
	}

	/** Reads and validates an existing MCP config file, refusing to silently clobber malformed/oversized JSON. */
	private readExistingMcpFile(
		path: string,
		boundary: string,
	): { map: Record<string, McpServerConfig>; rootKey: "servers" | "mcpServers"; rawObj: Record<string, unknown> } | null {
		if (!existsSync(path)) return null;
		const existingRaw = readTextSafe(path, boundary);
		if (!existingRaw) {
			throw new Error(`Refusing to overwrite ${basename(path)}: the existing file is unreadable, oversized, or outside the allowed folder.`);
		}
		if (!existingRaw.text.trim()) return null;
		let parsed: unknown;
		try {
			parsed = JSON.parse(existingRaw.text);
		} catch (e: any) {
			throw new Error(`Refusing to overwrite ${basename(path)}: invalid JSON (${String(e?.message ?? e)}). Fix the file before saving.`);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error(`Refusing to overwrite ${basename(path)}: expected a JSON object at the root.`);
		}
		const rec = parsed as Record<string, unknown>;
		const hasServersObj = Boolean(rec.servers && typeof rec.servers === "object" && !Array.isArray(rec.servers));
		const hasMcpServersObj = Boolean(rec.mcpServers && typeof rec.mcpServers === "object" && !Array.isArray(rec.mcpServers));
		const rootKey: "servers" | "mcpServers" = hasMcpServersObj && !hasServersObj ? "mcpServers" : "servers";
		return { map: parseMcpConfigJson(existingRaw.text), rootKey, rawObj: rec };
	}

	/** Saves (creates or updates) an MCP server definition in User or Workspace `mcp.json`. */
	async saveMcpServer(scope: CustomizationScope, server: McpServerConfig): Promise<void> {
		const id = server.id.trim();
		if (!isValidMcpServerId(id)) {
			throw new Error("MCP server ID must contain only letters, numbers, dots, hyphens, or underscores.");
		}
		if (server.transport !== "stdio" && server.transport !== "http" && server.transport !== "sse") {
			throw new Error(`Invalid MCP transport "${String(server.transport)}": expected stdio, http, or sse.`);
		}
		if (server.transport === "stdio" && !server.command?.trim()) {
			throw new Error("A stdio MCP server requires a command.");
		}
		if ((server.transport === "http" || server.transport === "sse") && !server.url?.trim()) {
			throw new Error("A remote MCP server requires a URL.");
		}
		if (server.url?.trim()) {
			const trimmedUrl = server.url.trim();
			if (hasEmbeddedUrlCredentials(trimmedUrl)) {
				throw new Error("MCP server URL must not contain embedded credentials (use HTTP headers in user mcp.json instead).");
			}
			let parsedUrl: URL;
			try {
				parsedUrl = new URL(trimmedUrl);
			} catch {
				throw new Error("Invalid MCP server URL. Expected an http:// or https:// URL without embedded credentials.");
			}
			if (parsedUrl.username || parsedUrl.password) {
				throw new Error("MCP server URL must not contain embedded credentials (use HTTP headers in user mcp.json instead).");
			}
			if (!isValidMcpHttpUrl(trimmedUrl)) {
				throw new Error(`MCP server URL must use http: or https: (got ${parsedUrl.protocol}).`);
			}
		}
		const root = this.getRoot();
		if (scope === "workspace" && !root) {
			throw new Error("Open a workspace folder first to save a workspace MCP server.");
		}
		const targetInfo =
			scope === "workspace"
				? this.resolveWorkspaceMcpTarget(root!, id)
				: { path: this.userMcpPath(), boundary: this.userConfigDir() };
		this.assertWritable(targetInfo.path, scope);
		this.assertWritable(landing(targetInfo.path), scope);
		const access: FileAccess = scope === "user" ? "private" : "shared";
		await mcpSerial.run(foldFor(targetInfo.path)(targetInfo.path), async () => {
			if (scope === "workspace" && this.getRoot() !== root) {
				throw new Error("Workspace changed before MCP server save could complete.");
			}
			this.assertWritable(targetInfo.path, scope);
			this.assertWritable(landing(targetInfo.path), scope);
			const loaded = this.readExistingMcpFile(targetInfo.path, targetInfo.boundary);
			const map = loaded?.map ?? {};
			const rootKey = loaded?.rootKey ?? (basename(targetInfo.path) === ".mcp.json" ? "mcpServers" : "servers");
			const baseObj: Record<string, unknown> = loaded?.rawObj ? { ...loaded.rawObj } : {};
			map[id] = {
				id,
				transport: server.transport,
				...(server.transport === "stdio"
					? {
							command: server.command!.trim(),
							...(server.args?.length ? { args: server.args } : {}),
							...(server.env && Object.keys(server.env).length ? { env: server.env } : {}),
						}
					: {
							url: server.url!.trim(),
							...(server.headers && Object.keys(server.headers).length ? { headers: server.headers } : {}),
						}),
				...(server.disabled ? { disabled: true } : {}),
				...(server.allowTools ? { allowTools: true } : {}),
			};
			const serversObj: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(map).sort(([a], [b]) => a.localeCompare(b))) {
				const { id: _ignored, ...rest } = v;
				serversObj[k] = rest;
			}
			baseObj[rootKey] = serversObj;
			await atomicWriteText(targetInfo.path, JSON.stringify(baseObj, null, 2) + "\n", access, targetInfo.boundary);
		});
	}

	/** Removes an MCP server from User or Workspace `mcp.json` (or `.mcp.json`). */
	async deleteMcpServer(scope: CustomizationScope, rawId: string): Promise<boolean> {
		const id = typeof rawId === "string" ? rawId.trim() : "";
		if (!isValidMcpServerId(id)) return false;
		const root = this.getRoot();
		if (scope === "workspace" && !root) return false;
		const targetInfo =
			scope === "workspace"
				? this.resolveWorkspaceMcpTarget(root!, id)
				: { path: this.userMcpPath(), boundary: this.userConfigDir() };
		this.assertWritable(targetInfo.path, scope);
		this.assertWritable(landing(targetInfo.path), scope);
		const access: FileAccess = scope === "user" ? "private" : "shared";
		return mcpSerial.run(foldFor(targetInfo.path)(targetInfo.path), async () => {
			if (scope === "workspace" && this.getRoot() !== root) {
				throw new Error("Workspace changed before MCP server removal could complete.");
			}
			this.assertWritable(targetInfo.path, scope);
			this.assertWritable(landing(targetInfo.path), scope);
			const loaded = this.readExistingMcpFile(targetInfo.path, targetInfo.boundary);
			if (!loaded) return false;
			const { map, rootKey, rawObj } = loaded;
			if (!Object.hasOwn(map, id)) return false;
			delete map[id];
			const serversObj: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(map).sort(([a], [b]) => a.localeCompare(b))) {
				const { id: _ignored, ...rest } = v;
				serversObj[k] = rest;
			}
			const baseObj: Record<string, unknown> = { ...rawObj, [rootKey]: serversObj };
			await atomicWriteText(targetInfo.path, JSON.stringify(baseObj, null, 2) + "\n", access, targetInfo.boundary);
			return true;
		});
	}

	/** Explicitly trusts or revokes trust for a workspace MCP server's exact SHA-256 fingerprint in User config. */
	async setMcpTrust(id: string, fingerprint: string, trusted: boolean): Promise<void> {
		const root = this.getRoot();
		if (!root) throw new Error("No workspace open.");
		if (!isValidMcpServerId(id)) throw new Error("Invalid MCP server ID.");
		if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error("Invalid MCP trust fingerprint.");
		const trimmedId = id.trim();
		if (trusted) {
			const current = this.collectMcpServers(root).find((m) => m.scope === "workspace" && m.id === trimmedId);
			const wsOc = this.collectWorkspaceOpencodeMcp(root);
			if ((current && hasDynamicMcpMacro(current)) || wsOc.dynamicMacroIds.has(trimmedId)) {
				throw new Error(
					"Refusing to trust a workspace MCP server that uses dynamic {file:...} or {env:...} substitution; configure it in User scope instead.",
				);
			}
		}
		const trustFile = this.userMcpTrustPath();
		const key = this.trustKey(root, trimmedId);
		await mcpSerial.run(foldFor(trustFile)(trustFile), async () => {
			if (this.getRoot() !== root) {
				throw new Error("Workspace changed before MCP trust update could complete.");
			}
			const map = this.readTrustMapStrict();
			if (trusted) map[key] = fingerprint;
			else delete map[key];
			await atomicWriteText(trustFile, JSON.stringify(map, null, 2) + "\n", "private", this.userConfigDir());
		});
	}

	/**
	 * Installs the curated SSL Studio Starter Pack (skills, agents, commands, rules) into native
	 * opencode storage (`~/.config/opencode/` for User or `<root>/.opencode/` for Workspace; ADR 0058).
	 * Preflights every target for confinement and writability before writing; skips existing files by default.
	 */
	async installStarterPack(
		scope: CustomizationScope,
		opts?: { overwrite?: boolean; ids?: readonly string[] },
	): Promise<StarterPackInstallResult> {
		if (scope !== "user" && scope !== "workspace") {
			throw new Error(`Invalid scope "${String(scope)}": expected "user" or "workspace".`);
		}
		const expectedRoot = this.getRoot();
		if (scope === "workspace" && !expectedRoot) {
			throw new Error("Open a workspace folder first to install the Starter Pack into Workspace scope.");
		}
		const overwrite = Boolean(opts?.overwrite);
		const wantedIds = opts?.ids?.length ? new Set(opts.ids.map((s) => s.trim().toLowerCase()).filter(Boolean)) : null;
		const items = wantedIds
			? STARTER_PACK_ITEMS.filter(
					(it) => wantedIds.has(it.id.toLowerCase()) || wantedIds.has(it.slug.toLowerCase()),
				)
			: [...STARTER_PACK_ITEMS];
		if (!items.length) {
			throw new Error("No matching Starter Pack items selected.");
		}

		const serialKey = `starter-pack:${scope}:${scope === "workspace" ? foldFor(expectedRoot!)(expectedRoot!) : "user"}`;
		const written: string[] = [];
		const skipped: string[] = [];
		const access: FileAccess = scope === "user" ? "private" : "shared";

		const takesFiles = new Set<string>();
		const assertParentDirWritable = (filePath: string) => {
			let cur = resolve(dirname(filePath));
			while (!existsSync(cur)) {
				let lst: ReturnType<typeof lstatSync> | null = null;
				try {
					lst = lstatSync(cur);
				} catch (e: any) {
					if (e?.code === "EACCES" || e?.code === "EPERM" || e?.code === "ELOOP") {
						throw new Error(`Cannot install Starter Pack: parent directory ${cur} is not accessible.`);
					}
					lst = null;
				}
				if (lst?.isSymbolicLink()) {
					throw new Error(`Cannot install Starter Pack: parent directory ${cur} is a dangling symlink.`);
				}
				const parent = dirname(cur);
				if (parent === cur) break;
				cur = parent;
			}
			const existing = cur;
			let st: ReturnType<typeof statSync>;
			try {
				st = statSync(existing);
			} catch {
				throw new Error(`Cannot write Starter Pack files: parent directory ${existing} is not accessible.`);
			}
			if (!st.isDirectory()) {
				throw new Error(`Cannot install Starter Pack: ${existing} is not a directory.`);
			}
			if (process.platform !== "win32") {
				try {
					accessSync(existing, constants.W_OK | constants.X_OK);
				} catch (e: any) {
					if (e?.code === "EACCES" || e?.code === "EPERM" || e?.code === "EROFS") {
						throw new Error(`Cannot write Starter Pack files in read-only directory ${existing}.`);
					}
					throw e;
				}
				if ((st.mode & 0o222) === 0) {
					throw new Error(`Cannot write Starter Pack files in read-only directory ${existing}.`);
				}
			} else if (!takesFiles.has(existing)) {
				// Windows does not say beforehand whether a folder takes a new file: it is given one, once for each folder.
				const probe = join(existing, `.ssl-studio.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
				try {
					closeSync(openSync(probe, "wx"));
				} catch (e: any) {
					if (e?.code !== "EACCES" && e?.code !== "EPERM" && e?.code !== "EROFS") throw e;
					throw new Error(`Cannot write Starter Pack files in read-only directory ${existing}.`);
				}
				rmSync(probe, { force: true });
				takesFiles.add(existing);
			}
		};

		await fileSerial.run(serialKey, async () => {
			if (scope === "workspace" && this.getRoot() !== expectedRoot) {
				throw new Error("Workspace changed before Starter Pack installation could complete.");
			}
			// Resolve and validate the entire install plan inside the serialized lock before writing any file (DEF-2).
			const plan = items.map((item) => {
				const rawTarget = this.resolveCreatePath(item.kind, scope, item.slug, "opencode");
				const dest = this.resolveAllowedPath(rawTarget);
				return { item, dest };
			});
			const toWrite: { item: (typeof items)[number]; dest: ReturnType<CustomizationsStore["resolveAllowedPath"]> }[] = [];
			const toSkip: string[] = [];
			for (const entry of plan) {
				const { dest } = entry;
				this.assertWritable(dest.path, dest.scope, Boolean(dest.readonly));
				let lst: ReturnType<typeof lstatSync> | null = null;
				try {
					lst = lstatSync(dest.path);
				} catch {
					lst = null;
				}
				if (lst?.isDirectory()) {
					throw new Error(`Cannot install Starter Pack: ${dest.path} is a directory.`);
				}
				if (lst?.isSymbolicLink()) {
					const target = resolveRealPath(dest.path, dest.path);
					const realContainer = resolveRealPath(dest.container, dest.container);
					if (!isContainedWithin(realContainer, target, true)) {
						throw new Error(`${dest.path} points outside its allowed customization folder.`);
					}
					let targetStat: ReturnType<typeof statSync> | null = null;
					try {
						targetStat = statSync(dest.path);
					} catch {
						targetStat = null;
					}
					if (targetStat?.isDirectory()) {
						throw new Error(`Cannot install Starter Pack: ${dest.path} links to a directory.`);
					}
					if (!overwrite) {
						// Existing symlinks (including dangling in-root symlinks) count as present and are never written through.
						toSkip.push(dest.path);
						continue;
					}
					if (!targetStat) {
						throw new Error(`Cannot overwrite dangling symlink ${dest.path}. Remove it and try again.`);
					}
				} else if (lst && !lst.isFile()) {
					throw new Error(`Cannot install Starter Pack: ${dest.path} is not a regular file.`);
				} else if (!overwrite && lst) {
					toSkip.push(dest.path);
					continue;
				}

				const land = landing(dest.path);
				this.assertWritable(land, dest.scope, Boolean(dest.readonly));
				if (isOsReadOnly(land)) {
					throw new Error(`${dest.path} is read-only, so it is not written over. Make the file writable and try again.`);
				}
				assertParentDirWritable(dest.path);
				if (land !== dest.path) assertParentDirWritable(land);
				toWrite.push(entry);
			}

			skipped.push(...toSkip);
			for (const { item, dest } of toWrite) {
				await atomicWriteText(dest.path, item.content, access, dest.container);
				written.push(dest.path);
			}
		});

		return {
			scope,
			written,
			skipped,
			total: items.length,
		};
	}

	/**
	 * Validates a user-selected `ssl-mcp-server` (or `ssl-style-guide`) checkout path and saves
	 * it as `ssl-reference` in User scope (`~/.config/ssl-studio/mcp.json`, `allowTools: true`; ADR 0058).
	 */
	async configureSslMcpServer(rawPath: string): Promise<{
		id: string;
		command: string;
		args: string[];
		entryPath: string;
		runtime: "node" | "bun";
	}> {
		const detected = detectSslMcpServerEntry(rawPath, this.getHome());
		const id = "ssl-reference";
		await this.saveMcpServer("user", {
			id,
			transport: "stdio",
			command: detected.command,
			args: detected.args,
			disabled: false,
			allowTools: true,
		});
		return {
			id,
			command: detected.command,
			args: detected.args,
			entryPath: detected.entryPath,
			runtime: detected.runtime,
		};
	}
}

/**
 * Validates a user-picked local directory (either `ssl-mcp-server` itself or a parent `ssl-style-guide`
 * checkout) or entrypoint file and returns a safe stdio launch configuration (`node` for built `dist/index.js`,
 * `bun run` for `bin/ssl-mcp-server.ts` or `src/index.ts`; ADR 0058). Never hardcodes local paths.
 */
export function detectSslMcpServerEntry(
	rawPath: string,
	homeDir: string = homedir(),
): { command: string; args: string[]; entryPath: string; runtime: "node" | "bun"; serverDir: string } {
	if (typeof rawPath !== "string" || !rawPath.trim()) {
		throw new Error("Choose the folder where ssl-mcp-server is located.");
	}
	if (hasControlChars(rawPath) || /[\u0080-\u009f]/.test(rawPath)) {
		throw new Error("Path contains invalid control characters.");
	}
	let cleaned = rawPath.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
	if (/^~[\\/]/.test(cleaned)) cleaned = join(homeDir, cleaned.slice(2));
	else if (cleaned === "~") cleaned = homeDir;
	if (!cleaned) {
		throw new Error("Choose the folder where ssl-mcp-server is located.");
	}
	if (!isAbsolute(cleaned)) {
		throw new Error("Enter an absolute folder or file path to ssl-mcp-server.");
	}
	if (hasOpencodeConfigMacro(cleaned)) {
		throw new Error("Path contains an opencode config macro ({env:...} or {file:...}), which is not allowed.");
	}
	const abs = resolve(cleaned);
	let st;
	try {
		st = statSync(abs);
	} catch {
		throw new Error(`Folder or file does not exist: ${cleaned}`);
	}

	const candidateDirs: { dir: string; childOf: string | null }[] = [];
	if (st.isFile()) {
		const base = basename(abs).toLowerCase();
		const parent = dirname(abs);
		let chosenDir: string;
		if (base === "package.json") {
			chosenDir = parent;
		} else if (base === "index.js" && basename(parent).toLowerCase() === "dist") {
			chosenDir = dirname(parent);
		} else if (
			(base === "index.ts" && basename(parent).toLowerCase() === "src") ||
			(base === "ssl-mcp-server.ts" && basename(parent).toLowerCase() === "bin")
		) {
			chosenDir = dirname(parent);
		} else {
			throw new Error(
				"Select the ssl-mcp-server folder (or its package.json, dist/index.js, bin/ssl-mcp-server.ts, or src/index.ts).",
			);
		}
		if (!isContainedWithin(chosenDir, abs, true)) {
			throw new Error("Selected file resolves outside its ssl-mcp-server directory.");
		}
		candidateDirs.push({ dir: chosenDir, childOf: null });
	} else if (st.isDirectory()) {
		candidateDirs.push({ dir: abs, childOf: null }, { dir: join(abs, "ssl-mcp-server"), childOf: abs });
	} else {
		throw new Error(`Not a folder or regular file: ${cleaned}`);
	}

	const entryCandidates: { rel: string[]; runtime: "node" | "bun"; command: string; argsFor: (p: string) => string[] }[] = [
		{ rel: ["dist", "index.js"], runtime: "node", command: "node", argsFor: (p) => [p] },
		{ rel: ["bin", "ssl-mcp-server.ts"], runtime: "bun", command: "bun", argsFor: (p) => ["run", p] },
		{ rel: ["src", "index.ts"], runtime: "bun", command: "bun", argsFor: (p) => ["run", p] },
	];

	for (const { dir, childOf } of candidateDirs) {
		if (!existsSync(dir)) continue;
		try {
			if (!statSync(dir).isDirectory()) continue;
		} catch {
			continue;
		}
		if (childOf && !isContainedWithin(childOf, dir, true)) continue;
		const pkgPath = join(dir, "package.json");
		const pkgRaw = readTextSafe(pkgPath, dir);
		if (!pkgRaw) continue;
		let pkg: Record<string, unknown>;
		try {
			const parsed = JSON.parse(pkgRaw.text);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
			pkg = parsed as Record<string, unknown>;
		} catch {
			continue;
		}
		const pkgName = typeof pkg.name === "string" ? pkg.name.toLowerCase() : "";
		const pkgDesc = typeof pkg.description === "string" ? pkg.description.toLowerCase() : "";
		const hasMcpDep = Boolean(
			pkg.dependencies &&
				typeof pkg.dependencies === "object" &&
				Object.keys(pkg.dependencies as Record<string, unknown>).some((k) => k.toLowerCase().includes("modelcontextprotocol")),
		);
		const hasSslMcpName = pkgName.includes("ssl-mcp") || pkgName.includes("ssl-reference") || pkgName.includes("starlims");
		const hasStarlimsDesc =
			pkgDesc.includes("starlims") ||
			(pkgDesc.includes("ssl") && (pkgDesc.includes("mcp") || pkgDesc.includes("reference") || pkgDesc.includes("style")));
		const looksLikeSslMcp = hasSslMcpName || (hasMcpDep && (pkgName.includes("ssl") || hasStarlimsDesc));
		if (!looksLikeSslMcp) continue;

		for (const cand of entryCandidates) {
			const entry = join(dir, ...cand.rel);
			if (!existsSync(entry) || !isContainedWithin(dir, entry, true)) continue;
			try {
				if (!statSync(entry).isFile()) continue;
			} catch {
				continue;
			}
			const realDir = resolveRealPath(dir, dir);
			const realEntry = resolveRealPath(entry, entry);
			if (!isContainedWithin(realDir, realEntry, true)) continue;
			if (childOf && !isContainedWithin(resolveRealPath(childOf, childOf), realDir, true)) continue;
			if (hasOpencodeConfigMacro(realDir) || hasOpencodeConfigMacro(realEntry)) {
				throw new Error("Path contains an opencode config macro ({env:...} or {file:...}), which is not allowed.");
			}
			return {
				command: cand.command,
				args: cand.argsFor(realEntry),
				entryPath: realEntry,
				runtime: cand.runtime,
				serverDir: realDir,
			};
		}
	}

	throw new Error(
		"Could not find ssl-mcp-server in that folder. Select a local ssl-mcp-server directory (or ssl-style-guide checkout) containing package.json and dist/index.js, bin/ssl-mcp-server.ts, or src/index.ts.",
	);
}
