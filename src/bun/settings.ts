// User settings in ~/.config/ssl-studio, then the project's own
// (.ssl-studio/project.toml), then what the IDE saved for this workspace
// (.ssl-studio/settings.json): each later one wins. The agent's model alone
// goes the other way, the user's over the project's (SettingsStore.load).
import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DEBUG_AUTH_MODES, DEBUG_BACKENDS } from "../shared/debugProtocol";
import { SQL_DIALECTS } from "../shared/format";
import { jsonProblem } from "../shared/jsonCheck";
import { parseJsonc } from "../shared/jsonc";
import { collapsePath } from "../shared/paths";
import { DEFAULT_SETTINGS, type Settings, type SettingsPatch, type SettingsScope, type ThemeFile } from "../shared/protocol";
import { defaultValueForSetting, settingValueEqual } from "../shared/settingsSchema";
import { HOUSE_STYLE } from "../shared/styleProfile";
import { sameWorkspaceId } from "../shared/workspaceFile";
import { isLocalModelRef } from "./agent";
import { saveReplacing } from "./atomic";
import { dirs, workspaceDir } from "./paths";
import { projectSettings, readProject } from "./project";
import { historyKey } from "./history";
import { Serial } from "./serial";
import { assertPathInsideRoot, hasDotGitPathSegment, isGitMetadataPath, isPathInsideRoot, resolveRealPath } from "./workspace";

/**
 * Settings that control executable paths, remote servers, billing trust, or personal keybindings: never honored from
 * workspace files. One thing is let through, and not by this list: the local model a project names (`load`).
 */
export const USER_ONLY_SETTINGS = new Set([
	"lspPath",
	"agentServerUrl",
	"agentServerConfig",
	"agentUseBackgroundService",
	"agentOwnModels",
	"agentModel",
	"agentReasoningVariant",
	"debugServerUrl",
	"debugServerAuthMode",
	"debugAdapterCommand",
	"debugAdapterArgs",
	"debugDefaultBackend",
	"keys",
	"editorKeys",
	"markdownKeys",
]);

/**
 * The ticket somebody works on is theirs, and is another one tomorrow. In the project's settings.json it was a change
 * to commit at every switch, and a colleague's ticket after every pull. It is kept beside the app's own files, for
 * each workspace, and is in none of the settings files (ADR 0087).
 */
const OWN_STATE = "activeTicket";

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const OBJECT_KEYS = new Set(["layout", "limits", "regionColors", "keys", "editorKeys", "markdownKeys", "ssl"]);
/** Maximum allowed byte size for an imported or loaded VS Code theme JSON/JSONC file (2 MB). */
export const MAX_THEME_BYTES = 2 * 1024 * 1024;
/** Maximum safe length for a sanitized imported theme filename stem (250 + ".json" = 255 bytes, POSIX NAME_MAX). */
export const MAX_THEME_ID_LENGTH = 250;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function clonePlain(obj: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(obj)) {
		if (UNSAFE_KEYS.has(k)) continue;
		out[k] = isPlainObject(v) ? clonePlain(v) : Array.isArray(v) ? structuredClone(v) : v;
	}
	return out;
}

export function stripUserOnly<T extends Record<string, unknown>>(obj: T): Partial<Settings> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(obj)) {
		if (UNSAFE_KEYS.has(k) || USER_ONLY_SETTINGS.has(k) || k === OWN_STATE) continue;
		out[k] = v;
	}
	return out as Partial<Settings>;
}

/**
 * What a setting's value has to be to be taken, one rule to each kind:
 * - `string`, `boolean`: a value of that kind.
 * - `from` and `to`: a number, held to that range (one past an end is taken as the end, as the view takes it).
 * - `oneOf`: one of those words.
 * - `strings`: a list; what is not a string in it is left out.
 * - `object`: names and values, which are for their own reader (the language server's settings, the table badges).
 * - `each`: names and values, every value by one rule; `fields`: by a rule to each name, other names as they are.
 * A value that is not what its rule says is not taken, so the layer below it shows through, or the default.
 */
type Rule = "string" | "boolean" | "strings" | "object" | { from: number; to: number } | { oneOf: readonly string[] } | { each: Rule } | { fields: Record<string, Rule> };

/** A count or a size in pixels: any number that is not below nothing. */
const AMOUNT: Rule = { from: 0, to: Number.MAX_SAFE_INTEGER };

/** The rule of each setting. A setting with none here (one this version does not know) is taken as it is written. */
const SETTING_RULES: Partial<Record<keyof Settings, Rule>> = {
	theme: "string",
	themeMaterial: "string",
	uiFont: "string",
	codeFont: "string",
	readFont: "string",
	fontSize: { from: 8, to: 40 },
	formatOnSave: "boolean",
	minimap: "boolean",
	wordWrap: "boolean",
	explorerFollowsFile: "boolean",
	livePreview: "boolean",
	markdownReadingHighlight: "boolean",
	templatesFolder: "string",
	attachmentsFolder: "string",
	importCommentNames: "boolean",
	menuBar: "boolean",
	inlayHints: "boolean",
	ctrlClickAddsCursor: "boolean",
	indentOnType: "boolean",
	rulers: "boolean",
	rulerMargin: { from: 0, to: 60 },
	uiScale: { from: 0.8, to: 1.6 },
	lspPath: "string",
	regionColors: { each: "string" },
	limits: { fields: { bytes: AMOUNT, codeLines: AMOUNT, historyEntries: AMOUNT } },
	layout: { fields: { left: "boolean", right: "boolean", bottom: "boolean", leftWidth: AMOUNT, rightWidth: AMOUNT, bottomHeight: AMOUNT, dock: { each: { oneOf: ["left", "right"] } } } },
	ssl: "object",
	stylePreset: { oneOf: ["house", "server"] },
	agentModel: "string",
	agentReasoningVariant: "string",
	agentOwnModels: "strings",
	agentServerConfig: "string",
	agentServerUrl: "string",
	agentUseBackgroundService: "boolean",
	debugServerUrl: "string",
	debugServerAuthMode: { oneOf: DEBUG_AUTH_MODES },
	debugAdapterCommand: "string",
	debugAdapterArgs: "strings",
	debugDefaultBackend: { oneOf: DEBUG_BACKENDS },
	keys: { each: "string" },
	editorKeys: { each: "string" },
	markdownKeys: { each: "string" },
	csvTable: "object",
	sqlDialect: { oneOf: SQL_DIALECTS.map((dialect) => dialect.id) },
	activeTicket: "string",
};

/** A value as its rule takes it; undefined when it is not taken. */
function taken(rule: Rule, value: unknown): unknown {
	if (rule === "string") return typeof value === "string" ? value : undefined;
	if (rule === "boolean") return typeof value === "boolean" ? value : undefined;
	if (rule === "strings") return Array.isArray(value) ? value.filter((item) => typeof item === "string") : undefined;
	if (rule === "object") return isPlainObject(value) ? value : undefined;
	if ("from" in rule) return typeof value === "number" && Number.isFinite(value) ? Math.min(rule.to, Math.max(rule.from, value)) : undefined;
	if ("oneOf" in rule) return typeof value === "string" && rule.oneOf.includes(value) ? value : undefined;
	if (!isPlainObject(value)) return undefined;
	const out: Record<string, unknown> = {};
	for (const [name, held] of Object.entries(value)) {
		if (UNSAFE_KEYS.has(name)) continue;
		const inner = "each" in rule ? rule.each : Object.hasOwn(rule.fields, name) ? rule.fields[name] : undefined;
		const got = inner ? taken(inner, held) : held;
		if (got !== undefined) out[name] = got;
	}
	return out;
}

/**
 * One file's settings as they are taken: each value by its setting's rule (`SETTING_RULES`). A settings file is
 * written by hand as well as from here, and a value of the wrong kind in it used to go on to whatever read the
 * setting: a list where a folder's name was expected stopped the Docs panel from listing anything.
 */
export function checked(layer: unknown): Partial<Settings> {
	const out: Record<string, unknown> = {};
	if (!isPlainObject(layer)) return out;
	for (const [key, value] of Object.entries(layer)) {
		if (UNSAFE_KEYS.has(key) || value === undefined || value === null) continue;
		const rule = Object.hasOwn(SETTING_RULES, key) ? SETTING_RULES[key as keyof Settings] : undefined;
		const got = rule ? taken(rule, value) : value;
		if (got !== undefined) out[key] = got;
	}
	return out as Partial<Settings>;
}

/**
 * Who a new file is for. `shared`: a workspace's own file, committed and read by everyone who has the checkout,
 * so it gets what any new file there gets. `private`: the user's own (settings, themes, recent folders).
 */
type Access = "shared" | "private";

/** The access the written file ends up with: what it had, or for a new file what `access` says. Not on Windows. */
function modeFor(path: string, access: Access): number | undefined {
	if (process.platform === "win32") return undefined;
	try {
		return statSync(path).mode & 0o777;
	} catch {
		return access === "shared" ? 0o666 & ~process.umask() : 0o600;
	}
}

/**
 * Where a write of `named` lands: the file itself, or for a link the file it leads to, there yet or not (as a
 * workspace file's does, `landing` in workspace.ts). A link that leads nowhere at all (round to itself) is written
 * over as a file is.
 */
function landing(named: string): string {
	try {
		if (lstatSync(named).isSymbolicLink()) return resolveRealPath(named);
	} catch {
		// Nothing of that name yet, or a link that cannot be followed: the name itself.
	}
	return named;
}

/** True for a file that is there and that this user may not write: by its own permissions, or on a disk that takes no writing. */
function readOnly(path: string): boolean {
	try {
		if (!lstatSync(path).isFile()) return false;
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

/**
 * Writes the file beside itself and moves it into place. `again` ends what is said when the file cannot be
 * written and that is the user's to put right: what there is to do next, in the words of what was asked for.
 */
export async function atomicWrite(named: string, content: string, access: Access = "private", again = "then try again"): Promise<void> {
	// Never follow a symlink (including dangling symlinks) into `.git` repository metadata (D9).
	if (hasDotGitPathSegment(named)) {
		throw new Error("cannot write Git repository metadata (.git)");
	}
	// A settings file that is a link (kept in a repository of dotfiles and linked into place) is written where the
	// link leads. The temporary file renamed over the link's own name left a plain file in its place, and the file
	// in the repository kept the old settings.
	const path = landing(named);
	mkdirSync(dirname(path), { recursive: true });
	// A file this user may not write is not written, as a workspace's own files are not (`atomicWriteFile` in
	// workspace.ts). The temporary file renamed over its name asks the folder and not the file: a settings file
	// made read-only on purpose (one kept the same for a team, or checked out read-only) was replaced by a writable
	// one of this program's at the first change of a setting, or of a panel's width. Its permissions are the
	// user's to change.
	if (readOnly(path)) throw new Error(`${named} is read-only, so it is not written over. Make the file writable, ${again}.`);
	// Beside the file it becomes, under a short name of its own: the file's name with more after it was too long
	// a name for a theme whose own name was near the most a file system allows. Named as this program's, since
	// through a link it is made in a folder that is not.
	const temp = join(dirname(path), `.ssl-studio.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
	// Read before the temp file takes the name: the temp file is made private (it is renamed over the file, and
	// that used to leave a workspace's shared settings.json readable by its writer alone), then given this.
	const mode = modeFor(path, access);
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
			// A folder that takes no new file takes no temporary one. What the system says of that names the
			// temporary file, which nobody asked to write: the file that was to be written is named here, and what
			// stands in the way of it (as for a workspace's files, `atomicWriteFile` in workspace.ts).
			if (e?.code !== "EACCES" && e?.code !== "EPERM" && e?.code !== "EROFS") throw e;
			// Through a link the folder is another than the one the file is named in, and is named itself.
			const folder = path === named ? "its folder" : `the folder ${dirname(path)}`;
			throw new Error(`${named} cannot be saved: ${folder} does not take new files, and a save is written to a new file first. Make the folder writable, ${again}.`);
		}
		created = true;
		try {
			const buf = Buffer.from(content, "utf8");
			let offset = 0;
			while (offset < buf.length) {
				offset += writeSync(fd, buf, offset, buf.length - offset);
			}
			if (mode !== undefined && mode !== 0o600) fchmodSync(fd, mode);
		} finally {
			closeSync(fd);
		}
		await saveReplacing(temp, path);
		created = false;
	} catch (err) {
		if (created) {
			try {
				rmSync(temp, { force: true });
			} catch {
				// Best-effort cleanup of temp file.
			}
		}
		throw err;
	}
}

async function readJson<T>(path: string, fallback: T, check?: (value: unknown) => value is T): Promise<T> {
	try {
		const parsed: unknown = await Bun.file(path).json();
		if (check) return check(parsed) ? parsed : fallback;
		return parsed as T;
	} catch {
		return fallback;
	}
}

/**
 * A settings file as it reads: what it holds (nothing when it is not there, or is empty), and, when it is there
 * and could not be read as settings, what is wrong with it and where. JSON.parse says only that it failed; the
 * place is found by reading the text (`jsonProblem`), counted from 1 as an editor shows it.
 */
async function readSettings(path: string): Promise<{ held: Record<string, unknown>; wrong?: string }> {
	let text: string;
	try {
		text = await Bun.file(path).text();
	} catch (e: any) {
		if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return { held: {} };
		return { held: {}, wrong: `could not be read (${e?.message ?? e})` };
	}
	if (!text.trim()) return { held: {} };
	let read: unknown;
	try {
		read = JSON.parse(text);
	} catch (e: any) {
		const found = jsonProblem(text);
		if (!found) return { held: {}, wrong: `does not read as settings (${e?.message ?? e})` };
		const before = text.slice(0, found.offset);
		const line = before.split("\n").length;
		const column = found.offset - (before.lastIndexOf("\n") + 1) + 1;
		return { held: {}, wrong: `does not read as settings (line ${line}, column ${column}: ${found.message})` };
	}
	if (!isPlainObject(read)) return { held: {}, wrong: "does not hold settings (it is not a list of names and values)" };
	return { held: read };
}

/** What was last said in the log of settings files that do not read, so that it is said once and not at every reading. */
let unreadSaid = "";

export function merge(...layers: Partial<Settings>[]): Settings {
	const result: any = structuredClone(DEFAULT_SETTINGS);
	for (const layer of layers) {
		if (!isPlainObject(layer)) continue;
		for (const [key, value] of Object.entries(checked(layer))) {
			if (UNSAFE_KEYS.has(key) || value === undefined || value === null) continue;
			if (key === "theme") {
				if (typeof value === "string") result.theme = value;
				continue;
			}
			if (key === "fontSize") {
				if (typeof value === "number" && Number.isFinite(value)) result.fontSize = value;
				continue;
			}
			if (key === "formatOnSave" || key === "minimap") {
				if (typeof value === "boolean") result[key] = value;
				continue;
			}
			if (key === "stylePreset") {
				if (value === "house" || value === "server") result.stylePreset = value;
				continue;
			}
			if (OBJECT_KEYS.has(key)) {
				if (!isPlainObject(value)) continue;
				if (key === "ssl" || key === "layout") {
					result[key] = deepMerge(result[key], value);
					if (key === "layout" && "dock" in result.layout && !isPlainObject(result.layout.dock)) {
						delete result.layout.dock;
					}
				} else {
					result[key] = mergeFlatObject(result[key], value);
				}
				continue;
			}
			if (isPlainObject(value)) {
				result[key] = isPlainObject(result[key]) ? deepMerge(result[key], value) : deepMerge({}, value);
			} else {
				result[key] = Array.isArray(value) ? structuredClone(value) : value;
			}
		}
	}
	const baseStyle = result.stylePreset === "server" ? {} : structuredClone(HOUSE_STYLE);
	result.ssl = deepMerge(baseStyle, result.ssl);
	return result;
}

function mergeFlatObject(base: unknown, over: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = isPlainObject(base) ? clonePlain(base) : {};
	for (const [k, v] of Object.entries(over)) {
		if (UNSAFE_KEYS.has(k) || v === undefined || v === null) continue;
		out[k] = isPlainObject(v) ? deepMerge(out[k], v) : Array.isArray(v) ? structuredClone(v) : v;
	}
	return out;
}

function deepMerge(base: unknown, over: unknown): Record<string, unknown> {
	const out: Record<string, unknown> = isPlainObject(base) ? clonePlain(base) : {};
	if (!isPlainObject(over)) return out;
	for (const [k, v] of Object.entries(over)) {
		if (UNSAFE_KEYS.has(k) || v === undefined || v === null) continue;
		if (isPlainObject(v)) {
			out[k] = isPlainObject(out[k]) ? deepMerge(out[k], v) : deepMerge({}, v);
		} else if (!isPlainObject(out[k])) {
			out[k] = Array.isArray(v) ? structuredClone(v) : v;
		}
	}
	return out;
}

export type SettingsContext = {
	primaryRoot: () => string | null;
	workspaceFile?: () => string | null;
	isReadOnly?: (path: string) => boolean;
	isInsideWorkspace?: (path: string) => boolean;
	hasFolder?: (root: string) => boolean;
	readWorkspaceFileSettings?: () => Promise<{ held: Record<string, unknown>; wrong?: string }>;
	saveWorkspaceFileSettings?: (settings: Record<string, unknown>) => Promise<void>;
};

export class SettingsStore {
	private readonly ctx: SettingsContext;

	constructor(rootOrCtx: (() => string | null) | SettingsContext) {
		this.ctx = typeof rootOrCtx === "function" ? { primaryRoot: rootOrCtx } : rootOrCtx;
	}

	/** The saves of the settings, one after another. */
	private saves = new Serial();

	private root(): string | null {
		return this.ctx.primaryRoot();
	}

	private usingWorkspaceFile(scope: SettingsScope): boolean {
		return scope === "workspace" && Boolean(this.ctx.workspaceFile?.());
	}

	private resolveFolderRoot(scope: SettingsScope, folderRoot?: string): string | null {
		if (scope === "user") return null;
		if (scope === "folder") {
			const target = folderRoot ?? this.root();
			if (!target) throw new Error("no workspace folder selected");
			if (this.ctx.hasFolder && !this.ctx.hasFolder(target)) {
				throw new Error(`Folder is not part of the open workspace: ${target}`);
			}
			return target;
		}
		// scope === "workspace"
		const primary = this.root();
		if (!primary) throw new Error("no workspace open");
		return primary;
	}

	/** Where the ticket of the workspace that is open is kept; null when none is open. */
	private ticketFile(): string | null {
		const of = this.ctx.workspaceFile?.() ?? this.root();
		return of ? join(dirs.state, "ticket", `${historyKey(of, of).rootKey}.json`) : null;
	}

	private async ticket(): Promise<string | undefined> {
		const path = this.ticketFile();
		const kept = path ? (await readJson<{ ticket?: unknown }>(path, {}, isPlainObject))?.ticket : undefined;
		return typeof kept === "string" && kept.trim() ? kept : undefined;
	}

	private async saveTicket(ticket: unknown): Promise<void> {
		const path = this.ticketFile();
		if (!path) throw new Error("no workspace open");
		await atomicWrite(path, JSON.stringify({ of: this.ctx.workspaceFile?.() ?? this.root(), ticket: typeof ticket === "string" ? ticket : "" }) + "\n");
	}

	private path(scope: SettingsScope, folderRoot?: string) {
		if (scope === "user") return join(dirs.config, "settings.json");
		if (this.usingWorkspaceFile(scope)) return this.ctx.workspaceFile!()!;
		const targetRoot = this.resolveFolderRoot(scope, folderRoot)!;
		return assertPathInsideRoot(targetRoot, join(workspaceDir(targetRoot), "settings.json"), true);
	}

	private assertScopeWritable(scope: SettingsScope, targetPath: string) {
		if (scope === "user") return;
		if (this.ctx.isReadOnly?.(targetPath)) {
			throw new Error("Cannot modify settings in a read-only workspace folder.");
		}
	}

	/**
	 * The settings as they are, from every file. Precedence:
	 * User < Primary project.toml < Workspace (.ssl-workspace or Primary .ssl-studio/settings.json) < Folder (.ssl-studio/settings.json).
	 */
	async load(folderRoot?: string) {
		const problems: string[] = [];
		const read = async (path: string) => {
			const { held, wrong } = await readSettings(path);
			if (wrong) problems.push(`${path} ${wrong}, so none of its settings are used. It is not written over until it is mended by hand, or removed.`);
			return held;
		};
		const { [OWN_STATE]: _, ...user } = checked(await read(this.path("user")));
		const primaryRoot = this.root();
		let rawWorkspace: Record<string, unknown> = {};
		if (primaryRoot) {
			if (this.usingWorkspaceFile("workspace") && this.ctx.readWorkspaceFileSettings) {
				const wfRes = await this.ctx.readWorkspaceFileSettings();
				if (wfRes.wrong) {
					problems.push(`${this.ctx.workspaceFile!()} ${wfRes.wrong}, so none of its workspace settings are used.`);
				}
				rawWorkspace = wfRes.held;
			} else {
				try {
					rawWorkspace = await read(this.path("workspace"));
				} catch {
					// Reject symlinked workspace `.ssl-studio` escaping outside `primaryRoot` without blocking user settings load.
					rawWorkspace = {};
				}
			}
		}

		let rawFolder: Record<string, unknown> | undefined;
		const effectiveFolderRoot = folderRoot && (!this.ctx.hasFolder || this.ctx.hasFolder(folderRoot)) ? folderRoot : undefined;
		// When a `.ssl-workspace` is open OR an explicit non-primary folder is queried, also load that folder's `.ssl-studio/settings.json`.
		const shouldReadFolder = Boolean(
			effectiveFolderRoot &&
				(this.usingWorkspaceFile("workspace") || !primaryRoot || !sameWorkspaceId(effectiveFolderRoot, primaryRoot)),
		);
		if (shouldReadFolder && effectiveFolderRoot) {
			try {
				const fPath = assertPathInsideRoot(effectiveFolderRoot, join(workspaceDir(effectiveFolderRoot), "settings.json"), true);
				rawFolder = await read(fPath);
			} catch {
				rawFolder = {};
			}
		}

		const said = problems.join("\n");
		if (said && said !== unreadSaid) console.error(said);
		unreadSaid = said;
		const workspace = checked(stripUserOnly(rawWorkspace));
		const sharedPrimaryFolder = Boolean(
			effectiveFolderRoot &&
				!this.usingWorkspaceFile("workspace") &&
				primaryRoot &&
				sameWorkspaceId(effectiveFolderRoot, primaryRoot),
		);
		const folder = rawFolder !== undefined ? checked(stripUserOnly(rawFolder)) : sharedPrimaryFolder ? workspace : undefined;
		const chosen: Partial<Settings> = primaryRoot ? projectSettings(await readProject(primaryRoot)) : {};
		const project = stripUserOnly(chosen as Record<string, unknown>);
		const effective = rawFolder !== undefined && folder ? merge(user, project, workspace, folder) : merge(user, project, workspace);
		const own = typeof user.agentModel === "string" && user.agentModel.trim() !== "";
		if (!own && isLocalModelRef(chosen.agentModel)) effective.agentModel = chosen.agentModel;
		const ticket = await this.ticket();
		if (ticket) effective.activeTicket = ticket;
		return {
			effective,
			user,
			workspace,
			...(folder !== undefined ? { folder } : {}),
			...(problems.length ? { problems } : {}),
		};
	}

	async save(scope: SettingsScope, patch: SettingsPatch, folderRoot?: string) {
		if (isPlainObject(patch) && OWN_STATE in patch) {
			const { [OWN_STATE]: ticket, ...rest } = patch;
			const of = this.ticketFile();
			await this.saves.run("settings", async () => {
				if (this.ticketFile() !== of) throw new Error("Workspace changed before settings could be saved.");
				if (ticket !== undefined) await this.saveTicket(ticket);
			});
			if (!Object.keys(rest).length) return (await this.load(folderRoot)).effective;
			return this.saveIn(scope, rest, folderRoot);
		}
		return this.saveIn(scope, patch, folderRoot);
	}

	private async saveIn(scope: SettingsScope, patch: SettingsPatch, folderRoot?: string) {
		const expectedPrimary = this.root();
		const expectedWsFile = this.ctx.workspaceFile?.() ?? null;
		const isWsFile = this.usingWorkspaceFile(scope);
		const targetRoot = scope === "user" || isWsFile ? null : this.resolveFolderRoot(scope, folderRoot);
		const path = this.path(scope, folderRoot);
		this.assertScopeWritable(scope, path);
		return this.saves.run("settings", async () => {
			if (scope !== "user") {
				if (this.root() !== expectedPrimary || (this.ctx.workspaceFile?.() ?? null) !== expectedWsFile) {
					throw new Error("Workspace changed before settings could be saved.");
				}
				if (scope === "folder" && targetRoot && this.ctx.hasFolder && !this.ctx.hasFolder(targetRoot)) {
					throw new Error(`Folder is not part of the open workspace: ${targetRoot}`);
				}
			}
			this.assertScopeWritable(scope, path);
			if (targetRoot) {
				assertPathInsideRoot(targetRoot, path, true);
				if (isGitMetadataPath(targetRoot, resolveRealPath(targetRoot), path)) {
					throw new Error("cannot write Git repository metadata (.git)");
				}
			}
			let current: Partial<Settings>;
			if (isWsFile && this.ctx.readWorkspaceFileSettings) {
				const res = await this.ctx.readWorkspaceFileSettings();
				if (res.wrong) throw new Error(`${path} ${res.wrong}, so it is not written over.`);
				current = res.held as Partial<Settings>;
			} else {
				current = await this.held(path);
			}
			const next: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(current)) {
				if (UNSAFE_KEYS.has(key) || key === OWN_STATE) continue;
				if (scope !== "user" && USER_ONLY_SETTINGS.has(key)) continue;
				next[key] = value;
			}
			if (isPlainObject(patch)) {
				for (const [key, value] of Object.entries(patch)) {
					if (UNSAFE_KEYS.has(key) || value === undefined) continue;
					if (scope !== "user" && USER_ONLY_SETTINGS.has(key)) continue;
					// One's own file has what differs from the default, and no more, as in VS Code. In a project's file a default
					// stands: it holds for a colleague whose own setting is another one. Reset takes it out there.
					const usual = scope === "user" && settingValueEqual(value, defaultValueForSetting(key as keyof Settings));
					if (value === null || usual) delete next[key];
					else next[key] = value;
				}
			}
			if (isWsFile && this.ctx.saveWorkspaceFileSettings) {
				await this.ctx.saveWorkspaceFileSettings(next);
			} else {
				if (targetRoot) assertPathInsideRoot(targetRoot, path, true);
				await atomicWrite(path, JSON.stringify(next, null, 2) + "\n", scope === "user" ? "private" : "shared", "and change the setting again");
			}
			return (await this.load(folderRoot)).effective;
		});
	}

	/** Reads the raw JSON text of User, Workspace, or Folder settings for the Settings (JSON) editor. */
	async readFile(scope: SettingsScope, folderRoot?: string): Promise<{ path: string; text: string; exists: boolean; inWorkspace: boolean; readOnly?: boolean }> {
		const isWsFile = this.usingWorkspaceFile(scope);
		const targetRoot = scope === "user" || isWsFile ? null : this.resolveFolderRoot(scope, folderRoot);
		const path = this.path(scope, folderRoot);
		if (targetRoot) assertPathInsideRoot(targetRoot, path, true);
		const readOnly = scope !== "user" && Boolean(this.ctx.isReadOnly?.(path));
		const inWorkspace =
			scope === "user"
				? false
				: this.ctx.isInsideWorkspace
					? this.ctx.isInsideWorkspace(path)
					: isWsFile
						? Boolean(this.root() && isPathInsideRoot(this.root()!, path, false))
						: true;
		if (isWsFile && this.ctx.readWorkspaceFileSettings) {
			const res = await this.ctx.readWorkspaceFileSettings();
			if (res.wrong) throw new Error(`${path} ${res.wrong}`);
			const text = JSON.stringify(res.held, null, 2) + "\n";
			return { path, text, exists: existsSync(path), inWorkspace, ...(readOnly ? { readOnly } : {}) };
		}
		try {
			const text = await Bun.file(path).text();
			return { path, text, exists: true, inWorkspace, ...(readOnly ? { readOnly } : {}) };
		} catch (e: any) {
			if (e?.code === "ENOENT" || e?.code === "ENOTDIR") {
				return { path, text: "{\n}\n", exists: false, inWorkspace, ...(readOnly ? { readOnly } : {}) };
			}
			throw e;
		}
	}

	/** Validates and atomically writes raw JSON text for User, Workspace, or Folder settings. */
	async writeFile(scope: SettingsScope, rawText: string, folderRoot?: string): Promise<{ effective: Settings; strippedUserOnly: string[] }> {
		const expectedPrimary = this.root();
		const expectedWsFile = this.ctx.workspaceFile?.() ?? null;
		const isWsFile = this.usingWorkspaceFile(scope);
		const targetRoot = scope === "user" || isWsFile ? null : this.resolveFolderRoot(scope, folderRoot);
		const path = this.path(scope, folderRoot);
		this.assertScopeWritable(scope, path);
		return this.saves.run("settings", async () => {
			if (scope !== "user") {
				if (this.root() !== expectedPrimary || (this.ctx.workspaceFile?.() ?? null) !== expectedWsFile) {
					throw new Error("Workspace changed before settings could be saved.");
				}
				if (scope === "folder" && targetRoot && this.ctx.hasFolder && !this.ctx.hasFolder(targetRoot)) {
					throw new Error(`Folder is not part of the open workspace: ${targetRoot}`);
				}
			}
			this.assertScopeWritable(scope, path);
			if (targetRoot) {
				assertPathInsideRoot(targetRoot, path, true);
				if (isGitMetadataPath(targetRoot, resolveRealPath(targetRoot), path)) {
					throw new Error("cannot write Git repository metadata (.git)");
				}
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(rawText.trim() ? rawText : "{}");
			} catch (e: any) {
				const found = jsonProblem(rawText);
				if (found) {
					const before = rawText.slice(0, found.offset);
					const line = before.split("\n").length;
					const column = found.offset - (before.lastIndexOf("\n") + 1) + 1;
					throw new Error(`Invalid JSON at line ${line}, column ${column}: ${found.message}`);
				}
				throw new Error(`Invalid JSON: ${String(e?.message ?? e)}`);
			}
			if (!isPlainObject(parsed)) {
				throw new Error("Settings file must contain a JSON object (`{ ... }`).");
			}
			const next: Record<string, unknown> = {};
			const strippedUserOnly: string[] = [];
			for (const [key, value] of Object.entries(parsed)) {
				if (UNSAFE_KEYS.has(key) || key === OWN_STATE || value === undefined || value === null) continue;
				if (scope !== "user" && USER_ONLY_SETTINGS.has(key)) {
					strippedUserOnly.push(key);
					continue;
				}
				next[key] = value;
			}
			if (isWsFile && this.ctx.saveWorkspaceFileSettings) {
				await this.ctx.saveWorkspaceFileSettings(next);
			} else {
				if (targetRoot) assertPathInsideRoot(targetRoot, path, true);
				const formatted = JSON.stringify(next, null, 2) + "\n";
				await atomicWrite(path, formatted, scope === "user" ? "private" : "shared", "and save settings again");
			}
			return { effective: (await this.load(folderRoot)).effective, strippedUserOnly };
		});
	}

	/**
	 * What a settings file holds, to be changed and written back: nothing when it is not there or is empty. As it is
	 * written, not as `load` takes it: a value of the wrong kind is the user's text too, and stays in the file.
	 *
	 * A file that does not read is refused, and no copy of it is put aside to let the save through. The save would
	 * then start a second file from nothing while the user's own lay beside it unused, and mending theirs would no
	 * longer bring their settings back; in a workspace the copy would be one more file to commit by mistake. Refused,
	 * there is one file, it is theirs as they left it, and what is said names it and the place to mend.
	 */
	private async held(path: string): Promise<Partial<Settings>> {
		const { held, wrong } = await readSettings(path);
		if (wrong) throw new Error(`${path} ${wrong}, so it is not written over. Mend it by hand, or remove it, and change the setting again.`);
		return held as Partial<Settings>;
	}

	async themes(): Promise<ThemeFile[]> {
		const dir = join(dirs.config, "themes");
		if (!existsSync(dir)) return [];
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return [];
		}
		const loaded = await Promise.all(
			entries
				.filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".json"))
				.map(async (entry): Promise<ThemeFile | null> => {
					try {
						const full = join(dir, entry.name);
						if (!isPathInsideRoot(dir, full, false)) return null;
						const st = statSync(full);
						if (!st.isFile() || st.size > MAX_THEME_BYTES) return null;
						const json = await Bun.file(full).text();
						if (Buffer.byteLength(json, "utf8") > MAX_THEME_BYTES) return null;
						const baseId = basename(entry.name, ".json");
						let name = baseId;
						try {
							const parsed = parseJsonc(json);
							if (isPlainObject(parsed) && typeof parsed.name === "string" && parsed.name.trim()) {
								name = parsed.name.trim();
							}
						} catch {
							const match = /"name"\s*:\s*"([^"]+)"/.exec(json);
							if (match?.[1]) name = match[1];
						}
						return { id: `custom:${baseId}`, name, json };
					} catch {
						return null;
					}
				}),
		);
		return loaded.filter((t): t is ThemeFile => t !== null);
	}

	async importTheme(source: string): Promise<ThemeFile> {
		const dir = join(dirs.config, "themes");
		let st;
		try {
			st = statSync(source);
		} catch (e: any) {
			throw new Error(`Theme file ${basename(source)} could not be read: ${e?.message ?? e}`);
		}
		if (!st.isFile()) {
			throw new Error(`Theme path ${basename(source)} is not a regular file.`);
		}
		if (st.size > MAX_THEME_BYTES) {
			throw new Error(`Theme file ${basename(source)} exceeds the maximum size (2 MB).`);
		}
		const json = await Bun.file(source).text();
		if (Buffer.byteLength(json, "utf8") > MAX_THEME_BYTES) {
			throw new Error(`Theme file ${basename(source)} exceeds the maximum size (2 MB).`);
		}
		let parsed: unknown;
		try {
			parsed = parseJsonc(json);
		} catch (e: any) {
			throw new Error(`Theme file ${source} is not valid JSON/JSONC: ${e?.message ?? e}`);
		}
		if (!isPlainObject(parsed)) {
			throw new Error(`Theme file ${source} must contain a JSON object.`);
		}
		const cleaned = basename(source)
			.replace(/\.(json|jsonc)$/i, "")
			.replace(/[^\w.-]+/g, "-")
			.replace(/^\.+/, "")
			.replace(/\.+$/, "")
			.slice(0, MAX_THEME_ID_LENGTH)
			.replace(/\.+$/, "");
		const id = !cleaned || cleaned === "." || cleaned === ".." || /^[-.]+$/.test(cleaned) ? "theme" : cleaned;
		mkdirSync(dir, { recursive: true });
		const dest = assertPathInsideRoot(dir, join(dir, `${id}.json`), true);
		await atomicWrite(dest, json);
		const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : id;
		return { id: `custom:${id}`, name, json };
	}
}

const recentSaves = new Serial();
const MAX_RECENT_WORKSPACES = 15;

/** Canonical path comparator for recent workspace entries (normalizes separators/trailing slashes, case-folds on Windows/macOS). */
export function sameRecentPath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
	if (!a || !b) return false;
	if (a === b) return true;
	const isAbsoluteLike = (p: string) => p.startsWith("/") || p.startsWith("\\") || /^[a-zA-Z]:(?:[\\/]|$)/.test(p);
	const fold = (p: string) => {
		const collapsed =
			platform === "win32" || /^[a-zA-Z]:(?:[\\/]|$)/.test(p) || p.includes("\\") || /^\/\/[^/]/.test(p)
				? collapsePath(p)
				: collapsePath(isAbsoluteLike(p) ? p : resolve(p));
		return platform === "win32" || platform === "darwin" ? collapsed.toLowerCase() : collapsed;
	};
	return fold(a) === fold(b);
}

/** Recently opened workspaces, newest first. */
export async function recent(add?: string): Promise<string[]> {
	return recentSaves.run("recent", async () => {
		const path = join(dirs.state, "recent.json");
		const raw = await readJson<unknown[]>(path, [], Array.isArray);
		let list = raw.filter((p): p is string => typeof p === "string" && p.length > 0);
		if (add) {
			const normalizedAdd = resolve(add);
			list = [normalizedAdd, ...list.filter((p) => !sameRecentPath(p, normalizedAdd))].slice(0, MAX_RECENT_WORKSPACES);
			await atomicWrite(path, JSON.stringify(list, null, 2) + "\n");
		}
		return list.filter((p) => existsSync(p));
	});
}

/** Removes one folder from the recently opened workspace list and returns the surviving entries. */
export async function removeRecent(target: string): Promise<string[]> {
	return recentSaves.run("recent", async () => {
		const path = join(dirs.state, "recent.json");
		const raw = await readJson<unknown[]>(path, [], Array.isArray);
		const list = raw
			.filter((p): p is string => typeof p === "string" && p.length > 0)
			.filter((p) => !sameRecentPath(p, target));
		await atomicWrite(path, JSON.stringify(list, null, 2) + "\n");
		return list.filter((p) => existsSync(p));
	});
}

/** A folder of a workspace that no file describes, as it is kept from one start to the next. */
export type KeptFolder = { path: string; name: string; primary: boolean; readOnly: boolean };
type KeptFolders = { root: string; folders: KeptFolder[] };

const MAX_KEPT_FOLDER_SETS = 50;
const keptFoldersPath = () => join(dirs.state, "folders.json");
const isKeptFolder = (each: any): each is KeptFolder => typeof each?.path === "string" && Boolean(each.path) && typeof each.name === "string";
const keptFolderSets = (raw: unknown): KeptFolders[] =>
	Array.isArray(raw) ? raw.filter((each) => typeof each?.root === "string" && Array.isArray(each.folders)).map((each) => ({ root: each.root, folders: each.folders.filter(isKeptFolder) })) : [];

/** Whether there is something to keep: folders that are open together, or one alone that is locked or has a name of its own. */
const saysMore = (folders: readonly KeptFolder[]) => folders.length > 1 || folders.some(({ path, name, readOnly }) => readOnly || name !== basename(path));

/**
 * The folders this one was last open with, itself among them (ADR 0093); itself alone when it is locked or has a name of
 * its own (ADR 0105), and otherwise none. Read at once: a folder is the window's from the moment it is opened, which waits
 * for nothing.
 */
export function foldersKeptWith(root: string): KeptFolder[] {
	try {
		return keptFolderSets(JSON.parse(readFileSync(keptFoldersPath(), "utf8"))).find((each) => sameRecentPath(each.root, root))?.folders ?? [];
	} catch {
		return []; // None kept yet, or not readable: the folder opens alone.
	}
}

/** Keeps the folders that are open with this one, and what is said of each. `before` was the first folder until now: it is open alone from here on, locked if it was. */
export async function keepFoldersWith(root: string, folders: readonly KeptFolder[], before = root): Promise<void> {
	return recentSaves.run("folders", async () => {
		const sets = keptFolderSets(await readJson<unknown[]>(keptFoldersPath(), [], Array.isArray));
		const others = sets.filter((each) => !sameRecentPath(each.root, root) && !sameRecentPath(each.root, before));
		const alone = sameRecentPath(before, root) ? [] : folders.filter((each) => sameRecentPath(each.path, before)).map((each) => ({ ...each, primary: true }));
		const own = [{ root, folders }, { root: before, folders: alone }].filter((each) => saysMore(each.folders));
		if (!own.length && others.length === sets.length) return;
		const next = [...own.map((each) => ({ root: each.root, folders: each.folders.map(({ path, name, primary, readOnly }) => ({ path, name, primary, readOnly })) })), ...others];
		await atomicWrite(keptFoldersPath(), JSON.stringify(next.slice(0, MAX_KEPT_FOLDER_SETS), null, 2) + "\n");
	});
}

/** Clears the persisted list of recently opened workspaces. */
export async function clearRecent(): Promise<void> {
	return recentSaves.run("recent", async () => {
		const path = join(dirs.state, "recent.json");
		await atomicWrite(path, "[]\n");
	});
}
