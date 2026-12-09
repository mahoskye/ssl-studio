// Backend discovery, safe read/write/create/delete, and MCP trust management
// for VS Code-aligned Agent Customizations (ADR 0053).
import { createHash, randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import {
	canonicalMcpSignature,
	customizationTemplate,
	hasEmbeddedUrlCredentials,
	isValidMcpHttpUrl,
	isValidMcpServerId,
	parseCustomAgentDocument,
	parseInstructionDocument,
	parseMcpConfigJson,
	parsePromptFileDocument,
	parseSkillDocument,
	sanitizeCustomizationSlug,
	type AgentCustomizationsSnapshot,
	type CreateCustomizationRequest,
	type CustomAgentItem,
	type CustomizationScope,
	type InstructionItem,
	type McpServerConfig,
	type McpServerEntry,
	type PromptFileItem,
	type SkillItem,
} from "../shared/agentCustomizations";
import { renameReplacing } from "./atomic";
import { dirs } from "./paths";
import { Serial } from "./serial";
import { foldsCase, resolveRealPath, withSep } from "./workspace";

const MAX_FILE_BYTES = 512 * 1024;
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
		await renameReplacing(temp, target);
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
	| { kind: "file"; path: string; container: string; scope: CustomizationScope }
	| { kind: "dir"; dir: string; container: string; scope: CustomizationScope; isSkillRoot?: boolean };

export class CustomizationsStore {
	constructor(
		private readonly getRoot: () => string | null,
		private readonly getHome: () => string = homedir,
		private readonly isReadOnly?: (path: string) => boolean,
		private readonly holdsProtectedSubtree?: (dir: string) => boolean,
	) {}

	private assertWritable(path: string, scope: CustomizationScope): void {
		if (scope === "workspace" && this.isReadOnly?.(path)) {
			throw new Error("This workspace folder is read-only. Make the folder writable to modify workspace customizations.");
		}
	}

	private userConfigDir(): string {
		return dirs.config;
	}

	private userAgentsDir(): string {
		return join(this.getHome(), ".agents");
	}

	private userMcpPath(): string {
		return join(this.userConfigDir(), "mcp.json");
	}

	private userMcpTrustPath(): string {
		return join(this.userConfigDir(), "mcp-trust.json");
	}

	private workspaceMcpPath(root: string): string {
		return join(root, ".ssl-studio", "mcp.json");
	}

	private workspaceDotMcpPath(root: string): string {
		return join(root, ".mcp.json");
	}

	private allowedTargets(): AllowedTarget[] {
		const userBase = this.userConfigDir();
		const homeAgents = this.userAgentsDir();
		const list: AllowedTarget[] = [
			{ kind: "dir", dir: join(userBase, "skills"), container: userBase, scope: "user", isSkillRoot: true },
			{ kind: "dir", dir: join(userBase, "agents"), container: userBase, scope: "user" },
			{ kind: "dir", dir: join(userBase, "prompts"), container: userBase, scope: "user" },
			{ kind: "dir", dir: join(userBase, "rules"), container: userBase, scope: "user" },
			{ kind: "dir", dir: join(homeAgents, "skills"), container: homeAgents, scope: "user", isSkillRoot: true },
			{ kind: "dir", dir: join(homeAgents, "agents"), container: homeAgents, scope: "user" },
			{ kind: "dir", dir: join(homeAgents, "prompts"), container: homeAgents, scope: "user" },
			{ kind: "dir", dir: join(homeAgents, "rules"), container: homeAgents, scope: "user" },
		];
		const root = this.getRoot();
		if (root) {
			list.push(
				{ kind: "file", path: join(root, "AGENTS.md"), container: root, scope: "workspace" },
				{ kind: "file", path: join(root, ".github", "copilot-instructions.md"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, ".agents", "skills"), container: root, scope: "workspace", isSkillRoot: true },
				{ kind: "dir", dir: join(root, ".agents", "agents"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, ".agents", "prompts"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, ".agents", "rules"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, ".github", "skills"), container: root, scope: "workspace", isSkillRoot: true },
				{ kind: "dir", dir: join(root, ".github", "agents"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, ".github", "prompts"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, ".github", "instructions"), container: root, scope: "workspace" },
				{ kind: "dir", dir: join(root, "docs", "knowledge", "prompts"), container: root, scope: "workspace" },
			);
		}
		return list;
	}

	private resolveAllowedPath(rawPath: string): { path: string; scope: CustomizationScope; container: string; skillRoot?: string } {
		const resolved = resolve(rawPath);
		for (const target of this.allowedTargets()) {
			if (target.kind === "file") {
				if (isSameExactFile(target.path, resolved, target.container)) {
					return { path: resolved, scope: target.scope, container: target.container };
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
			const parsed = parseCustomAgentDocument(content.text, stem);
			out.push({
				id: `${scope}:${source}:${stem}`,
				name: parsed.name,
				description: parsed.description,
				path: file,
				relPath: toPosix(relative(relBase, file)),
				scope,
				source,
				...(parsed.model ? { model: parsed.model } : {}),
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
			});
		}
	}

	private collectInstructions(root: string | null): InstructionItem[] {
		const out: InstructionItem[] = [];
		const seen = new Set<string>();
		const addFile = (filePath: string, scope: CustomizationScope, kind: InstructionItem["kind"], relBase: string) => {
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
				...(parsed.applyTo ? { applyTo: parsed.applyTo } : {}),
				...(parsed.description ? { description: parsed.description } : {}),
				lines: parsed.lines,
				size: content.size,
			});
		};

		if (root) {
			addFile(join(root, "AGENTS.md"), "workspace", "agents-md", root);
			addFile(join(root, ".github", "copilot-instructions.md"), "workspace", "copilot-instructions", root);
			for (const file of listMarkdownFiles(join(root, ".agents", "rules"), ".md", root)) {
				addFile(file, "workspace", "rule", root);
			}
			for (const file of listMarkdownFiles(join(root, ".github", "instructions"), ".md", root)) {
				addFile(file, "workspace", "rule", root);
			}
		}

		const userBase = this.userConfigDir();
		for (const file of listMarkdownFiles(join(userBase, "rules"), ".md", userBase)) {
			addFile(file, "user", "rule", userBase);
		}
		const homeAgents = this.userAgentsDir();
		for (const file of listMarkdownFiles(join(homeAgents, "rules"), ".md", homeAgents)) {
			addFile(file, "user", "rule", homeAgents);
		}
		return out;
	}

	private collectMcpServers(root: string | null): McpServerEntry[] {
		const out: McpServerEntry[] = [];
		const trustMap = this.readTrustMap();
		const userMcpPath = this.userMcpPath();
		const userText = readTextSafe(userMcpPath, this.userConfigDir());
		if (userText) {
			const parsed = parseMcpConfigJson(userText.text);
			for (const cfg of Object.values(parsed)) {
				const fingerprint = sha256(canonicalMcpSignature("user", cfg));
				out.push({
					...cfg,
					scope: "user",
					sourceFile: userMcpPath,
					trusted: true,
					fingerprint,
				});
			}
		}

		if (root) {
			const seenWs = new Set<string>();
			const wsCandidates = [this.workspaceMcpPath(root), this.workspaceDotMcpPath(root)];
			for (const file of wsCandidates) {
				const text = readTextSafe(file, root);
				if (!text) continue;
				const parsed = parseMcpConfigJson(text.text);
				for (const cfg of Object.values(parsed)) {
					if (seenWs.has(cfg.id)) continue;
					seenWs.add(cfg.id);
					const fingerprint = sha256(canonicalMcpSignature(resolve(root), cfg));
					const trusted = trustMap[this.trustKey(root, cfg.id)] === fingerprint;
					out.push({
						...cfg,
						scope: "workspace",
						sourceFile: file,
						trusted,
						...(!trusted
							? {
									trustReason:
										cfg.transport === "stdio"
											? "Workspace stdio command requires explicit user trust before running."
											: "Workspace remote MCP server requires explicit user trust before connecting.",
								}
							: {}),
						fingerprint,
					});
				}
			}
		}

		return out.sort((a, b) => a.scope.localeCompare(b.scope) || a.id.localeCompare(b.id));
	}

	/** Discovers MCP server entries across User and Workspace scopes without scanning Markdown customization directories. */
	listMcpServers(): McpServerEntry[] {
		return this.collectMcpServers(this.getRoot());
	}

	/** Discovers all instructions, skills, custom agents, prompt files, and MCP servers across workspace and user scopes. */
	list(): AgentCustomizationsSnapshot {
		const root = this.getRoot();
		const userBase = this.userConfigDir();
		const homeAgents = this.userAgentsDir();

		const skills: SkillItem[] = [];
		const seenSkills = new Set<string>();
		if (root) {
			this.collectSkills(join(root, ".agents", "skills"), "workspace", "agents", root, seenSkills, skills);
			this.collectSkills(join(root, ".github", "skills"), "workspace", "github", root, seenSkills, skills);
		}
		this.collectSkills(join(userBase, "skills"), "user", "ssl-studio", userBase, seenSkills, skills);
		this.collectSkills(join(homeAgents, "skills"), "user", "agents", homeAgents, seenSkills, skills);
		skills.sort((a, b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));

		const agents: CustomAgentItem[] = [];
		const seenAgents = new Set<string>();
		if (root) {
			this.collectAgents(join(root, ".agents", "agents"), "workspace", "agents", root, seenAgents, agents);
			this.collectAgents(join(root, ".github", "agents"), "workspace", "github", root, seenAgents, agents);
		}
		this.collectAgents(join(userBase, "agents"), "user", "ssl-studio", userBase, seenAgents, agents);
		this.collectAgents(join(homeAgents, "agents"), "user", "agents", homeAgents, seenAgents, agents);
		agents.sort((a, b) => a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));

		const prompts: PromptFileItem[] = [];
		const seenPrompts = new Set<string>();
		if (root) {
			this.collectPrompts(join(root, "docs", "knowledge", "prompts"), "workspace", "knowledge", root, seenPrompts, prompts);
			this.collectPrompts(join(root, ".agents", "prompts"), "workspace", "agents", root, seenPrompts, prompts);
			this.collectPrompts(join(root, ".github", "prompts"), "workspace", "github", root, seenPrompts, prompts);
		}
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
				userMcp: this.userMcpPath(),
				...(root ? { workspaceDir: join(root, ".agents"), workspaceMcp: this.workspaceMcpPath(root) } : {}),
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
		const { path, scope, container } = this.resolveAllowedPath(rawPath);
		this.assertWritable(path, scope);
		this.assertWritable(landing(path), scope);
		if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) {
			throw new Error("Customization file exceeds maximum size (512 KB).");
		}
		await fileSerial.run(foldFor(path)(path), async () => {
			if (scope === "workspace" && this.getRoot() !== expectedRoot) {
				throw new Error("Workspace changed before customization save could complete.");
			}
			this.assertWritable(path, scope);
			this.assertWritable(landing(path), scope);
			await atomicWriteText(path, text, scope === "user" ? "private" : "shared", container);
		});
	}

	/** Creates a new skill, custom agent, instruction rule, or prompt file from a clean template. */
	async create(req: CreateCustomizationRequest): Promise<{ path: string }> {
		const slug = sanitizeCustomizationSlug(req.name);
		if (!slug) throw new Error("Enter a valid name containing letters or numbers.");
		const root = this.getRoot();
		if (req.scope === "workspace" && !root) {
			throw new Error("Open a workspace folder first to create a workspace customization.");
		}
		const base = req.scope === "workspace" ? join(root!, ".agents") : this.userConfigDir();
		let target: string;
		switch (req.kind) {
			case "skill":
				target = join(base, "skills", slug, "SKILL.md");
				break;
			case "agent":
				target = join(base, "agents", `${slug}.agent.md`);
				break;
			case "instruction":
				target = join(base, "rules", `${slug}.md`);
				break;
			case "prompt":
				target = join(base, "prompts", `${slug}.prompt.md`);
				break;
		}
		// Double-check allowed root containment (including symlink checks on existing ancestors).
		const { path, scope, container } = this.resolveAllowedPath(target);
		this.assertWritable(path, scope);
		await fileSerial.run(foldFor(path)(path), async () => {
			if (scope === "workspace" && this.getRoot() !== root) {
				throw new Error("Workspace changed before customization creation could complete.");
			}
			this.assertWritable(path, scope);
			if (existsSync(path)) {
				throw new Error(`A ${req.kind} named "${slug}" already exists at ${path}.`);
			}
			await atomicWriteText(path, customizationTemplate(req), scope === "user" ? "private" : "shared", container);
		});
		return { path };
	}

	/** Deletes a customization file (or dedicated skill folder when deleting `<skillsRoot>/<slug>/SKILL.md`) inside an allowed root. */
	async remove(rawPath: string): Promise<boolean> {
		const expectedRoot = this.getRoot();
		const { path, scope, skillRoot } = this.resolveAllowedPath(rawPath);
		this.assertWritable(path, scope);
		return fileSerial.run(foldFor(path)(path), async () => {
			if (scope === "workspace" && this.getRoot() !== expectedRoot) {
				throw new Error("Workspace changed before customization removal could complete.");
			}
			this.assertWritable(path, scope);
			if (!existsSync(path)) return false;
			if (skillRoot && basename(path).toLowerCase() === "skill.md") {
				const skillDir = dirname(path);
				const fold = foldFor(skillRoot);
				if (fold(dirname(skillDir)) === fold(resolve(skillRoot))) {
					this.assertWritable(skillDir, scope);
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
		const trustFile = this.userMcpTrustPath();
		const key = this.trustKey(root, id.trim());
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
}
