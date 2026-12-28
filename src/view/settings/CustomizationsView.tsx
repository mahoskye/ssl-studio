// Blended opencode-first Agent Customizations Studio (ADR 0053, ADR 0057):
// Manage Instructions (AGENTS.md & applyTo rules), Agent Skills (SKILL.md + references/scripts),
// Custom Agents (.opencode/agents/*.md & *.agent.md), Prompt / Slash Commands (.opencode/commands/*.md),
// and MCP Servers (User + Workspace mcp.json & opencode.json with SHA-256 trust gating).
import { createEffect, createMemo, createSignal, createUniqueId, flush, For, onCleanup, Show, snapshot } from "solid-js";
import {
	formatShellArgs,
	mergeStructuredCustomizationDocument,
	parseCustomAgentDocument,
	parseInstructionDocument,
	parsePromptFileDocument,
	parseShellArgs,
	parseSkillDocument,
	sanitizeCustomizationSlug,
	type AgentCustomizationsSnapshot,
	type AgentMode,
	type AgentPermissionProfile,
	type CustomizationKind,
	type CustomizationScope,
	type McpServerConfig,
	type McpServerEntry,
	type McpTransport,
	type SkillBundleAsset,
} from "../../shared/agentCustomizations";
import type { AgentRuntimeAgentInfo, AgentRuntimeCommandInfo, Workspace } from "../../shared/protocol";
import { summarizeStarterPackInstall } from "../../shared/sslStarterPack";
import { agent as agentStore } from "../agent/store";
import { backend, inApp, on } from "../backend";
import { onOpenCustomizations, openSettings, type CustomizationsTab } from "../commands";
import { ask, browsePath, choose, quickPick } from "../dialogs";
import { closeComparison, closeReplaceableReview } from "../editor/Review";
import { Icon, type IconName } from "../Icon";
import { Modal } from "../modal";
import { baseName, dirName } from "../../shared/paths";
import { matchWords } from "../quickRank";
import { asTyped, asWritten, type Draft, draftOf, type DraftOf, draftsHere, forgetDraft, keepDraft, overWhatIsThere, recallDrafts } from "./drafts";
import { focusEditor, isPathReadOnly, isPrimaryReadOnly, notify, onWorkspaceFullReset, openFile, setState, state, workspaceKey, workspaceResetEpoch } from "../state";

function joinUnder(root: string, ...parts: string[]): string {
	const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
	const base = root.endsWith("/") || root.endsWith("\\") ? root.slice(0, -1) : root;
	return [base, ...parts].join(sep);
}

/** True when creating a workspace customization of `kind` is blocked by Primary RO or a nested RO `.opencode`/`.ssl-studio` folder (DEF-5, ADR 0057). */
export function isCustomizationTargetReadOnly(kind: CustomizationKind | "mcp", ws: Workspace | null): boolean {
	if (!ws) return false;
	if (isPrimaryReadOnly(ws)) return true;
	const subPath =
		kind === "mcp"
			? joinUnder(ws.root, ".ssl-studio", "mcp.json")
			: kind === "skill"
				? joinUnder(ws.root, ".opencode", "skills")
				: kind === "agent"
					? joinUnder(ws.root, ".opencode", "agents")
					: kind === "prompt"
						? joinUnder(ws.root, ".opencode", "commands")
						: joinUnder(ws.root, ".opencode", "rules");
	return isPathReadOnly(subPath, ws);
}

/** True when installing the Starter Pack into Workspace `.opencode/` is blocked by missing workspace, Primary RO, or any nested RO `.opencode/*` folder (ADR 0058). */
/**
 * Interactive Starter Pack QuickPick & installation flow used by `CustomizationsView` (ADR 0058).
 * Guards workspace switches, nested read-only `.opencode`, overwrite confirmation, and post-await disposal.
 */
export async function runStarterPackInstallFlow(deps: {
	snapshotData: AgentCustomizationsSnapshot | null;
	isDisposed: () => boolean;
	reload: () => Promise<void>;
	setBusy: (busy: boolean) => void;
}): Promise<boolean> {
	const startEpoch = workspaceResetEpoch();
	const startWs = snapshot(state).workspace;
	const startWsKey = workspaceKey(startWs);
	const canWriteWs = Boolean(startWs) && !isStarterPackWorkspaceReadOnly(startWs);
	const userSummary = summarizeStarterPackInstall(deps.snapshotData, "user");
	const wsSummary = startWs ? summarizeStarterPackInstall(deps.snapshotData, "workspace") : null;
	type ActionId = "user-missing" | "workspace-missing" | "user-overwrite" | "workspace-overwrite";
	const picked = await quickPick<ActionId>({
		title: "SSL Studio Starter Pack (13 skills · 5 agents · 8 commands · 3 rules)",
		placeholder: "Choose where to install or update the STARLIMS 12 Starter Pack…",
		items: [
			{
				label: "Install missing items to User (~/.config/opencode/)",
				value: "user-missing",
				icon: "sparkle",
				badge: { text: "Recommended", tone: "active" },
				detail: `${userSummary.installed}/${userSummary.total} installed in User · preserves existing files`,
			},
			...(canWriteWs && wsSummary
				? [
						{
							label: "Install missing items to Workspace (.opencode/)",
							value: "workspace-missing" as const,
							icon: "folder" as const,
							detail: `${wsSummary.installed}/${wsSummary.total} installed in Workspace · shares with this repo, skips existing files`,
						},
					]
				: []),
			{
				label: "Update / overwrite all Starter Pack files in User (~/.config/opencode/)",
				value: "user-overwrite",
				icon: "sync",
				divide: true,
				detail: "Replaces existing Starter Pack files in User scope with the latest built-in versions",
			},
			...(canWriteWs
				? [
						{
							label: "Update / overwrite all Starter Pack files in Workspace (.opencode/)",
							value: "workspace-overwrite" as const,
							icon: "sync" as const,
							detail: "Replaces existing Starter Pack files in Workspace .opencode/ with the latest built-in versions",
						},
					]
				: []),
		],
	});
	if (!picked || deps.isDisposed()) return false;
	const scope: CustomizationScope = picked.startsWith("workspace") ? "workspace" : "user";
	const overwrite = picked.endsWith("overwrite");
	if (overwrite) {
		const CONFIRM = "Overwrite Starter Pack";
		const confirmed = await choose(
			`Overwrite all ${userSummary.total} SSL Studio Starter Pack files in ${scope === "workspace" ? "Workspace (.opencode/)" : "User (~/.config/opencode/)"}? Any local edits to those starter files will be replaced.`,
			[CONFIRM],
			{ danger: CONFIRM },
		);
		if (confirmed !== CONFIRM || deps.isDisposed()) return false;
	}
	if (scope === "workspace") {
		const liveWs = snapshot(state).workspace;
		if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startWsKey) {
			notify("Workspace changed — Starter Pack installation cancelled.");
			return false;
		}
		if (isStarterPackWorkspaceReadOnly(liveWs)) {
			notify("Workspace .opencode folder is read-only — unlock it or install to User scope instead.", "error");
			return false;
		}
	}
	deps.setBusy(true);
	try {
		const res = await backend.customizationInstallStarterPack(scope, { overwrite });
		if (deps.isDisposed()) return false;
		if (scope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return false;
		bumpCustomizationsVersion();
		await deps.reload();
		if (deps.isDisposed()) return false;
		const targetLabel = scope === "workspace" ? ".opencode/" : "~/.config/opencode/";
		notify(
			res.written.length > 0
				? `Installed ${res.written.length} Starter Pack ${res.written.length === 1 ? "file" : "files"} in ${targetLabel}${res.skipped.length ? ` (${res.skipped.length} existing kept)` : ""}.`
				: `All ${res.total} Starter Pack files are already present in ${targetLabel}.`,
		);
		return true;
	} catch (e: any) {
		if (!deps.isDisposed()) notify(`Could not install Starter Pack: ${String(e?.message ?? e)}`, "error");
		return false;
	} finally {
		if (!deps.isDisposed()) deps.setBusy(false);
	}
}

/**
 * Interactive local `ssl-mcp-server` setup flow used by `CustomizationsView` (ADR 0058).
 * Prompts for a local path in browser host, uses native folder picker in desktop app, and guards disposal.
 */
export async function runSslMcpSetupFlow(deps: {
	inAppHost: boolean;
	isDisposed: () => boolean;
	reload: () => Promise<void>;
	setBusy: (busy: boolean) => void;
}): Promise<boolean> {
	let chosenPath: string | undefined;
	if (!deps.inAppHost) {
		const picked = await browsePath({ title: "Find the ssl-mcp-server folder (or a copy of ssl-style-guide)", mode: "folder", verb: "Use", dir: "" });
		if (!picked || deps.isDisposed()) return false;
		chosenPath = picked.path;
	}
	deps.setBusy(true);
	try {
		const res = await backend.mcpSetupSslServer(chosenPath);
		if (deps.isDisposed() || !res.configured) return false;
		bumpCustomizationsVersion();
		await deps.reload();
		if (deps.isDisposed()) return false;
		notify(`Connected "${res.id}" MCP server (${res.runtime}) in User ~/.config/ssl-studio/mcp.json.`);
		return true;
	} catch (e: any) {
		if (!deps.isDisposed()) notify(`Could not connect ssl-mcp-server: ${String(e?.message ?? e)}`, "error");
		return false;
	} finally {
		if (!deps.isDisposed()) deps.setBusy(false);
	}
}

export function isStarterPackWorkspaceReadOnly(ws: Workspace | null): boolean {
	if (!ws) return true;
	return (
		isCustomizationTargetReadOnly("skill", ws) ||
		isCustomizationTargetReadOnly("agent", ws) ||
		isCustomizationTargetReadOnly("prompt", ws) ||
		isCustomizationTargetReadOnly("instruction", ws)
	);
}

/** True when the MCP form's target file (existing `sourceFile` such as `.mcp.json` or new `.ssl-studio/mcp.json`) is read-only (N-2). */
export function isMcpFormTargetReadOnly(
	form: { editingExisting: boolean; scope: CustomizationScope; sourceFile?: string },
	ws: Workspace | null,
): boolean {
	if (form.scope !== "workspace" || !ws) return false;
	if (form.editingExisting && form.sourceFile) {
		return isPrimaryReadOnly(ws) || isPathReadOnly(form.sourceFile, ws);
	}
	return isCustomizationTargetReadOnly("mcp", ws);
}

type ScopeFilter = "all" | CustomizationScope;

const [activeTab, setActiveTab] = createSignal<CustomizationsTab>("skills");
const [modalOpen, setModalOpen] = createSignal(false);
const [reloadNonce, setReloadNonce] = createSignal(0);

/** Notifies Agent panel and Customizations hub whenever customization files or MCP servers change. */
export const customizationsVersion = reloadNonce;
export function bumpCustomizationsVersion() {
	setReloadNonce((n) => n + 1);
}

// Keep Customizations hub & Agent panel in sync when a sibling browser tab mutates customizations or MCP trust (`C3-11`).
on("customizationsChanged", () => {
	bumpCustomizationsVersion();
});

/** Builds a clean `McpServerConfig` from the edit/add form, preserving `env`/`headers` and shell-quoted `args` (`REQ-18`, `KNOB-15`). */
export function buildMcpConfigFromForm(form: McpFormState): McpServerConfig {
	const args = parseShellArgs(form.argsText);
	const preservedEnv = form.env && Object.keys(form.env).length ? { ...form.env } : undefined;
	const preservedHeaders = form.headers && Object.keys(form.headers).length ? { ...form.headers } : undefined;
	return {
		id: form.id.trim(),
		transport: form.transport,
		...(form.transport === "stdio"
			? { command: form.command.trim(), ...(args.length ? { args } : {}), ...(preservedEnv ? { env: preservedEnv } : {}) }
			: { url: form.url.trim(), ...(preservedHeaders ? { headers: preservedHeaders } : {}) }),
		...(form.disabled ? { disabled: true } : {}),
		...(form.allowTools ? { allowTools: true } : {}),
	};
}

const TABS: { id: CustomizationsTab; label: string; icon: IconName; subtitle: string }[] = [
	{ id: "instructions", label: "Instructions", icon: "book", subtitle: "Always-on AGENTS.md and applyTo glob rules (.opencode/rules/, .agents/rules/, User rules)" },
	{ id: "skills", label: "Skills", icon: "extensions", subtitle: "Open-standard SKILL.md bundles shared with opencode (.opencode/skills/, .agents/skills/, User)" },
	{ id: "agents", label: "Custom Agents", icon: "hubot", subtitle: "opencode-compatible personas (.opencode/agents/*.md & *.agent.md) with model, skills & permission profiles" },
	{ id: "prompts", label: "Prompts & Commands", icon: "note", subtitle: "Reusable /slash commands with $ARGUMENTS (.opencode/commands/, docs/knowledge/prompts/, .agents/prompts/)" },
	{ id: "mcp", label: "MCP Servers", icon: "plug", subtitle: "Model Context Protocol servers across mcp.json and opencode.json with workspace SHA-256 trust gating" },
];

type RuntimeSkillEntry = { id: string; name: string; description?: string; path?: string };

export type StructuredDrawerFields = {
	name: string;
	description: string;
	body: string;
	mode: AgentMode;
	model: string;
	permissionProfile: AgentPermissionProfile;
	skills: string[];
	toolsText: string;
	title: string;
	agent: string;
	applyTo: string;
};

/** Parses raw customization Markdown into editable structured form strings (called on open, Revert, or Raw->Structured switch). */
export function parseDrawerFields(kind: CustomizationKind, rawText: string, sourceSlug: string): StructuredDrawerFields {
	const base: StructuredDrawerFields = {
		name: "",
		description: "",
		body: "",
		mode: "primary",
		model: "",
		permissionProfile: "sandbox",
		skills: [],
		toolsText: "",
		title: "",
		agent: "",
		applyTo: "",
	};
	switch (kind) {
		case "agent": {
			const ag = parseCustomAgentDocument(rawText, sourceSlug);
			return {
				...base,
				name: ag.name,
				description: ag.description,
				body: ag.body,
				mode: ag.mode ?? "primary",
				model: ag.model ?? "",
				permissionProfile: ag.permissionProfile ?? "sandbox",
				skills: [...ag.skills],
				toolsText: ag.tools.join(", "),
			};
		}
		case "skill": {
			const sk = parseSkillDocument(rawText, sourceSlug);
			return { ...base, name: sk.name, description: sk.description, body: sk.body };
		}
		case "prompt": {
			const pf = parsePromptFileDocument(rawText, sourceSlug);
			return {
				...base,
				name: pf.command.replace(/^\//, ""),
				title: pf.title,
				description: pf.description,
				agent: pf.agent ?? "",
				model: pf.model ?? "",
				body: pf.body,
			};
		}
		case "instruction": {
			const inst = parseInstructionDocument(rawText, sourceSlug);
			return {
				...base,
				name: inst.name,
				description: inst.description ?? "",
				applyTo: inst.applyTo ?? "",
				body: inst.body,
			};
		}
	}
}

/** Applies edited structured form fields onto `existingRaw` while preserving unknown YAML keys and in-progress typing (P1-4). */
export function applyStructuredFields(existingRaw: string, kind: CustomizationKind, fields: StructuredDrawerFields): string {
	switch (kind) {
		case "agent":
			return mergeStructuredCustomizationDocument(existingRaw, {
				kind: "agent",
				name: fields.name,
				description: fields.description,
				mode: fields.mode,
				model: fields.model.trim() || undefined,
				permissionProfile: fields.permissionProfile,
				skills: fields.skills,
				tools: fields.toolsText
					.split(",")
					.map((v) => v.trim())
					.filter(Boolean),
				body: fields.body,
			});
		case "skill":
			return mergeStructuredCustomizationDocument(existingRaw, {
				kind: "skill",
				name: fields.name,
				description: fields.description,
				body: fields.body,
			});
		case "prompt":
			return mergeStructuredCustomizationDocument(existingRaw, {
				kind: "prompt",
				name: fields.name,
				title: fields.title,
				description: fields.description,
				agent: fields.agent.trim() || undefined,
				model: fields.model.trim() || undefined,
				body: fields.body,
			});
		case "instruction":
			return mergeStructuredCustomizationDocument(existingRaw, {
				kind: "instruction",
				name: fields.name,
				description: fields.description,
				applyTo: fields.applyTo.trim() || undefined,
				body: fields.body,
			});
	}
}

type EditorDrawerState = {
	path: string;
	scope: CustomizationScope;
	kind: CustomizationKind;
	sourceSlug: string;
	readonly?: boolean;
	plainMarkdown?: boolean;
	/** What became of the file on the disk while text typed over it was not saved. */
	file?: "changed" | "gone";
	mode: "structured" | "raw";
	original: string;
	draft: string;
	fields: StructuredDrawerFields;
	saving: boolean;
	assets?: SkillBundleAsset[];
	selectedAsset?: { path: string; relPath: string; text: string } | null;
};

type McpFormState = {
	editingExisting: boolean;
	scope: CustomizationScope;
	sourceFile?: string;
	id: string;
	transport: McpTransport;
	command: string;
	argsText: string;
	url: string;
	env?: Record<string, string>;
	headers?: Record<string, string>;
	disabled: boolean;
	allowTools: boolean;
};

const KIND_OF_TAB: Record<CustomizationsTab, CustomizationKind | "mcp"> = { instructions: "instruction", skills: "skill", agents: "agent", prompts: "prompt", mcp: "mcp" };

const NEW_SERVER: DraftOf = { scope: "user", what: "mcp", path: "new" };
const draftOfForm = (form: McpFormState): DraftOf => (form.editingExisting ? { scope: form.scope, what: "mcp", path: `${form.sourceFile}#${form.id}` } : NEW_SERVER);
/** What is typed in the form, as text. The environment and the headers are not: they may hold a secret, and the form only passes them on. */
const formText = (form: McpFormState) => JSON.stringify({ ...form, env: undefined, headers: undefined });

const formOfServer = (entry: McpServerEntry): McpFormState => ({
	editingExisting: true,
	scope: entry.scope,
	sourceFile: entry.sourceFile,
	id: entry.id,
	transport: entry.transport,
	command: entry.command ?? "",
	argsText: formatShellArgs(entry.args),
	url: entry.url ?? "",
	...(entry.env ? { env: { ...entry.env } } : {}),
	...(entry.headers ? { headers: { ...entry.headers } } : {}),
	disabled: Boolean(entry.disabled),
	allowTools: Boolean(entry.allowTools),
});

export function CustomizationsWorkspace(props: { embedded: boolean }) {
	const [data, setData] = createSignal<AgentCustomizationsSnapshot | null>(null);
	const [loading, setLoading] = createSignal(false);
	const [error, setError] = createSignal("");
	const [query, setQuery] = createSignal("");
	const [scopeFilter, setScopeFilter] = createSignal<ScopeFilter>("all");
	const [drawer, setDrawer] = createSignal<EditorDrawerState | null>(null);
	const [mcpForm, setMcpForm] = createSignal<McpFormState | null>(null);
	/** The MCP form as it was opened: what tells whether anything was typed in it. */
	const [mcpOpened, setMcpOpened] = createSignal("");
	const [wsResetNonce, setWsResetNonce] = createSignal(0);
	const [runtimeAgents, setRuntimeAgents] = createSignal<AgentRuntimeAgentInfo[]>([]);
	const [runtimeSkills, setRuntimeSkills] = createSignal<RuntimeSkillEntry[]>([]);
	const [runtimeCommands, setRuntimeCommands] = createSignal<AgentRuntimeCommandInfo[]>([]);
	const [reloadingOpencode, setReloadingOpencode] = createSignal(false);
	const [installingStarter, setInstallingStarter] = createSignal(false);
	const [configuringSslMcp, setConfiguringSslMcp] = createSignal(false);
	let loadSeq = 0;
	let drawerSeq = 0;
	/** Whether what was left unsaved here has been opened again: once, and again for another folder. */
	let leftShown = false;
	let disposed = false;
	onCleanup(
		onWorkspaceFullReset(() => {
			loadSeq++;
			drawerSeq++;
			leftShown = false;
			setDrawer((cur) => (cur?.scope === "workspace" ? null : cur));
			setMcpForm((cur) => (cur?.scope === "workspace" ? null : cur));
			setRuntimeAgents([]);
			setRuntimeSkills([]);
			setRuntimeCommands([]);
			setWsResetNonce((n) => n + 1);
		}),
	);
	onCleanup(() => {
		disposed = true;
	});

	const loadRuntimeCatalog = async (seq: number, startEpoch: number, startWsKey: string | null) => {
		if (snapshot(agentStore).status.state !== "ready") {
			setRuntimeAgents([]);
			setRuntimeSkills([]);
			setRuntimeCommands([]);
			return;
		}
		const [ag, sk, cmd] = await Promise.all([
			backend.agent("agents", []).catch(() => []),
			backend.agent("skills", []).catch(() => []),
			backend.agent("commands", []).catch(() => []),
		]);
		if (disposed || seq !== loadSeq || workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey) return;
		setRuntimeAgents(Array.isArray(ag) ? (ag as AgentRuntimeAgentInfo[]) : []);
		setRuntimeSkills(Array.isArray(sk) ? (sk as RuntimeSkillEntry[]) : []);
		setRuntimeCommands(Array.isArray(cmd) ? (cmd as AgentRuntimeCommandInfo[]) : []);
	};

	const load = async () => {
		const seq = ++loadSeq;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		setLoading(true);
		setError("");
		try {
			const snap = await backend.customizations();
			if (disposed || seq !== loadSeq || workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey) return;
			setData(snap);
			void loadRuntimeCatalog(seq, startEpoch, startWsKey);
			void showLeft(snap);
		} catch (e: any) {
			if (disposed || seq !== loadSeq || workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey) return;
			setError(String(e?.message ?? e));
		} finally {
			if (!disposed && seq === loadSeq) setLoading(false);
		}
	};

	const reloadOpencode = async () => {
		if (reloadingOpencode()) return;
		setReloadingOpencode(true);
		try {
			const ok = await backend.agent("reload", []);
			if (disposed) return;
			await load();
			notify(ok ? "Reloaded opencode customizations." : "opencode is not running — refreshed local customization files.");
		} catch (e: any) {
			if (!disposed) notify(`Could not reload opencode: ${String(e?.message ?? e)}`, "error");
		} finally {
			if (!disposed) setReloadingOpencode(false);
		}
	};

	const starterStatus = createMemo(() => {
		const sf = scopeFilter();
		return summarizeStarterPackInstall(data(), sf === "all" ? undefined : sf);
	});

	const openStarterPackMenu = async () => {
		if (installingStarter()) return;
		await runStarterPackInstallFlow({
			snapshotData: data(),
			isDisposed: () => disposed,
			reload: load,
			setBusy: setInstallingStarter,
		});
	};

	const setupSslMcpServer = async () => {
		if (configuringSslMcp()) return;
		await runSslMcpSetupFlow({
			inAppHost: inApp,
			isDisposed: () => disposed,
			reload: load,
			setBusy: setConfiguringSslMcp,
		});
	};

	let prevWorkspaceKey = workspaceKey(snapshot(state).workspace) ?? "";
	createEffect(
		() => [workspaceKey(state.workspace) ?? "", wsResetNonce(), reloadNonce(), agentStore.status.state, state.centerView === "customizations" || modalOpen()] as const,
		([wsKey, , , , visible]) => {
			if (wsKey !== prevWorkspaceKey) {
				prevWorkspaceKey = wsKey;
				drawerSeq++;
				leftShown = false;
				setDrawer((cur) => (cur?.scope === "workspace" ? null : cur));
				setMcpForm((cur) => (cur?.scope === "workspace" ? null : cur));
			}
			if (visible) void load();
		},
	);
	createEffect(
		() => !state.workspace && scopeFilter() === "workspace",
		(reset) => {
			if (reset) setScopeFilter("all");
		},
	);
	createEffect(
		() => {
			const cur = mcpForm();
			return cur ? isMcpFormTargetReadOnly(cur, state.workspace) : false;
		},
		(locked) => {
			if (!locked) return;
			setMcpForm((cur) => {
				if (!cur || cur.scope !== "workspace") return cur;
				return cur.editingExisting ? null : { ...cur, scope: "user" };
			});
		},
	);

	const matchesFilter = (scope: CustomizationScope, ...fields: (string | undefined)[]) => {
		if (scopeFilter() !== "all" && scope !== scopeFilter()) return false;
		const q = query().trim();
		if (!q) return true;
		return matchWords(q, fields.filter(Boolean).join(" ")) > 0;
	};

	const instructions = createMemo(() =>
		(data()?.instructions ?? []).filter((i) => matchesFilter(i.scope, i.name, i.relPath, i.applyTo, i.description)),
	);
	const skills = createMemo(() =>
		(data()?.skills ?? []).filter((s) => matchesFilter(s.scope, s.name, s.description, s.relPath, s.source)),
	);
	const agents = createMemo(() =>
		(data()?.agents ?? []).filter((a) => matchesFilter(a.scope, a.name, a.description, a.model, ...a.skills)),
	);
	const prompts = createMemo(() =>
		(data()?.prompts ?? []).filter((p) => matchesFilter(p.scope, p.command, p.title, p.description, p.relPath)),
	);
	const mcpServers = createMemo(() =>
		(data()?.mcpServers ?? []).filter((m) => matchesFilter(m.scope, m.id, m.transport, m.command, m.url)),
	);

	const tabCount = (tab: CustomizationsTab): number => {
		const d = data();
		if (!d) return 0;
		switch (tab) {
			case "instructions":
				return d.instructions.length;
			case "skills":
				return d.skills.length;
			case "agents":
				return d.agents.length;
			case "prompts":
				return d.prompts.length;
			case "mcp":
				return d.mcpServers.length;
		}
	};

	const loadedAgentIds = createMemo(() => new Set(runtimeAgents().map((a) => a.id.toLowerCase())));
	const loadedSkillNames = createMemo(() => {
		const s = new Set<string>();
		for (const sk of runtimeSkills()) {
			if (sk.id) s.add(sk.id.toLowerCase());
			if (sk.name) s.add(sk.name.toLowerCase());
		}
		return s;
	});
	const loadedCommandNames = createMemo(() => new Set(runtimeCommands().map((c) => c.name.toLowerCase())));
	const allAvailableSkillNames = createMemo(() => {
		const names = new Set<string>();
		for (const sk of data()?.skills ?? []) names.add(sk.name);
		for (const sk of runtimeSkills()) if (sk.id) names.add(sk.id);
		return [...names].sort((a, b) => a.localeCompare(b));
	});
	const externalRuntimeAgents = createMemo(() => {
		const localSlugs = new Set((data()?.agents ?? []).map((a) => a.slug.toLowerCase()));
		return runtimeAgents().filter((a) => !a.hidden && !localSlugs.has(a.id.toLowerCase()));
	});
	const externalRuntimeSkills = createMemo(() => {
		const localNames = new Set((data()?.skills ?? []).map((s) => s.name.toLowerCase()));
		return runtimeSkills().filter((s) => !localNames.has(s.name.toLowerCase()) && !localNames.has(s.id.toLowerCase()));
	});
	const availableModelRefs = createMemo(() =>
		agentStore.models.map((m) => `${m.providerID}/${m.id}`),
	);

	let contentEl: HTMLDivElement | undefined;
	let drawerEl: HTMLDivElement | undefined;

	// What is typed is held from the first key on, whichever way it is left (settings/drafts.ts).
	const draftIn = (cur: EditorDrawerState): DraftOf => ({ scope: cur.scope, what: cur.kind, path: cur.path });
	createEffect(
		() => {
			const cur = drawer();
			return cur && !isItemLocked(cur.path, cur.scope, state.workspace, Boolean(cur.readonly)) ? { of: draftIn(cur), text: cur.draft, saved: cur.original } : null;
		},
		(now) => {
			if (now) keepDraft(now.of, now.text, now.saved);
		},
	);
	createEffect(
		() => {
			const form = mcpForm();
			return form ? { of: draftOfForm(form), text: formText(form), saved: mcpOpened() } : null;
		},
		(now) => {
			if (now) keepDraft(now.of, now.text, now.saved);
		},
	);
	const unsavedPill = () => <span class="settings-pill accent">Unsaved</span>;
	/** Whether a file has text here that is not saved. */
	const unsaved = (what: CustomizationKind, item: { scope: CustomizationScope; path: string }) => Boolean(draftOf({ scope: item.scope, what, path: item.path }));

	/** Opens the text that was left unsaved here, the one typed in last: it is in sight when one comes back, as an unsaved file's tab is. */
	const showLeft = async (snap: AgentCustomizationsSnapshot) => {
		if (leftShown) return;
		leftShown = true;
		await recallDrafts();
		if (disposed) return;
		const here = draftsHere(snapshot(state).workspace).filter((draft) => draft.what !== "json");
		const form = here.findLast((draft) => draft.what === "mcp");
		if (form && !mcpForm()) showLeftForm(form, snap.mcpServers);
		const file = here.findLast((draft) => draft.what !== "mcp");
		if (!file || drawer()) return;
		const kind = file.what as CustomizationKind;
		const items: { path: string; name?: string; slug?: string; readonly?: boolean; kind?: string }[] = { instruction: snap.instructions, skill: snap.skills, agent: snap.agents, prompt: snap.prompts }[kind];
		const item = items.find((each) => each.path === file.path);
		await openInlineEditor(file.path, {
			kind,
			slug: item?.slug ?? item?.name ?? (/^SKILL\.md$/i.test(baseName(file.path)) ? baseName(dirName(file.path)) : baseName(file.path).replace(/(\.\w+)?\.md$/i, "")),
			readonly: item?.readonly,
			plainMarkdown: kind === "instruction" && (item ? item.kind !== "rule" : /^(AGENTS|copilot-instructions)\.md$/.test(baseName(file.path))),
		});
	};

	const openInlineEditor = async (
		path: string,
		meta: { kind: CustomizationKind; slug?: string; readonly?: boolean; plainMarkdown?: boolean },
	) => {
		const seq = ++drawerSeq;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		try {
			await recallDrafts();
			// Text that was left unsaved of a file that is no longer there is shown all the same: saving puts the file back.
			const left = draftsHere(snapshot(state).workspace).find((draft) => draft.what === meta.kind && draft.path === path);
			const [res, assets] = await Promise.all([
				backend.customizationRead(path).then(
					(there) => ({ ...there, text: asTyped(there.text) }),
					(e) => {
						if (!left) throw e;
						return { path, scope: left.scope as CustomizationScope, text: null };
					},
				),
				meta.kind === "skill" ? backend.customizationSkillAssets(path).catch(() => []) : Promise.resolve([]),
			]);
			if (disposed || seq !== drawerSeq) return;
			if (res.scope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			const slug = meta.slug || "custom";
			const typed = isItemLocked(res.path, res.scope, snapshot(state).workspace, Boolean(meta.readonly)) || left?.text === res.text ? undefined : left;
			const text = typed?.text ?? res.text ?? "";
			setDrawer({
				path: res.path,
				scope: res.scope,
				kind: meta.kind,
				sourceSlug: slug,
				...(meta.readonly ? { readonly: true } : {}),
				...(meta.plainMarkdown ? { plainMarkdown: true } : {}),
				mode: meta.plainMarkdown ? "raw" : "structured",
				...(typed && typed.saved !== res.text ? { file: res.text === null ? ("gone" as const) : ("changed" as const) } : {}),
				original: typed?.saved ?? res.text ?? "",
				draft: text,
				fields: parseDrawerFields(meta.kind, text, slug),
				saving: false,
				...(assets.length ? { assets } : {}),
				selectedAsset: null,
			});
			queueMicrotask(() => {
				if (disposed) return;
				if (drawerEl?.scrollIntoView) drawerEl.scrollIntoView({ block: "nearest" });
				else contentEl?.scrollTo?.({ top: 0 });
			});
		} catch (e: any) {
			if (!disposed && seq === drawerSeq) notify(`Could not open customization file: ${String(e?.message ?? e)}`, "error");
		}
	};

	const openSkillAsset = async (asset: SkillBundleAsset) => {
		const cur = drawer();
		if (!cur) return;
		const savedPath = cur.path;
		try {
			const res = await backend.customizationReadAsset(asset.path);
			if (disposed) return;
			setDrawer((prev) =>
				prev && prev.path === savedPath ? { ...prev, selectedAsset: { path: res.path, relPath: asset.relPath, text: res.text } } : prev,
			);
		} catch (e: any) {
			if (!disposed) notify(`Could not open skill asset: ${String(e?.message ?? e)}`, "error");
		}
	};

	const wsReadOnly = () => isPrimaryReadOnly();
	const isItemLocked = (path: string, scope: CustomizationScope, ws: Workspace | null = state.workspace, readonlyItem = false) =>
		readonlyItem || (scope === "workspace" && (isPrimaryReadOnly(ws) || isPathReadOnly(path, ws)));
	const createBlockedFor = (kind: CustomizationKind | "mcp") =>
		scopeFilter() === "workspace" && isCustomizationTargetReadOnly(kind, state.workspace);
	const wsMcpLocked = () => isCustomizationTargetReadOnly("mcp", state.workspace);

	const saveDrawer = async () => {
		const cur = drawer();
		if (!cur || cur.saving) return;
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		if (isItemLocked(cur.path, cur.scope, startWs, Boolean(cur.readonly))) {
			notify("This customization is read-only — duplicate it to User or Workspace scope to save changes.", "error");
			return;
		}
		const savedPath = cur.path;
		const savedDraft = cur.draft;
		const savedScope = cur.scope;
		setDrawer((prev) => (prev && prev.path === savedPath ? { ...prev, saving: true } : prev));
		const notSaving = () => setDrawer((prev) => (prev && prev.path === savedPath ? { ...prev, saving: false } : prev));
		try {
			// What stands on the disk is not written over without a word. A file that is gone is put back.
			const there = await backend.customizationRead(savedPath).then((res) => res?.text, () => undefined);
			if (disposed || drawer()?.path !== savedPath) return;
			const how = await overWhatIsThere(`“${cur.sourceSlug}”`, there && asTyped(there), cur.original, savedDraft);
			if (disposed || drawer()?.path !== savedPath) return;
			if (how === "reload") reloadDrawer();
			if (how !== "write") return void notSaving();
			await backend.customizationSave(savedPath, asWritten(savedDraft, there ?? ""));
			if (disposed) return;
			if (savedScope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			setDrawer((prev) => {
				if (!prev || prev.path !== savedPath) return prev;
				return { ...prev, original: savedDraft, saving: false, file: undefined };
			});
			bumpCustomizationsVersion();
			notify("Saved customization file.");
		} catch (e: any) {
			if (!disposed) {
				notSaving();
				notify(`Could not save file: ${String(e?.message ?? e)}`, "error");
			}
		}
	};

	/** Gives up what is typed for the file as it is on the disk. */
	const reloadDrawer = () => {
		const cur = drawer();
		if (!cur) return;
		forgetDraft(draftIn(cur));
		setDrawer(null);
		void openInlineEditor(cur.path, { kind: cur.kind, slug: cur.sourceSlug, readonly: cur.readonly, plainMarkdown: cur.plainMarkdown });
	};

	/** Closes the editor, as a tab is closed: what is not saved is asked about first. */
	const closeDrawer = async () => {
		const cur = drawer();
		if (!cur) return;
		if (draftOf(draftIn(cur))) {
			const answer = await choose(`“${cur.sourceSlug}” has unsaved changes.`, ["Save", "Discard changes"], { danger: "Discard changes" });
			if (disposed || !answer || drawer()?.path !== cur.path) return;
			if (answer === "Save") {
				await saveDrawer();
				flush();
				if (draftOf(draftIn(cur))) return;
			} else forgetDraft(draftIn(cur));
		}
		setDrawer((now) => (now?.path === cur.path ? null : now));
	};

	const createItem = async (kind: CustomizationKind) => {
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		if (scopeFilter() === "workspace" && isCustomizationTargetReadOnly(kind, startWs)) {
			notify("Workspace customizations folder is read-only — unlock it or switch to User scope to create customizations.", "error");
			return;
		}
		const canWriteWorkspace = Boolean(startWs) && !isCustomizationTargetReadOnly(kind, startWs);
		const defaultScope: CustomizationScope =
			scopeFilter() === "user" ? "user" : canWriteWorkspace ? "workspace" : "user";
		let scope: CustomizationScope = defaultScope;
		if (canWriteWorkspace && scopeFilter() === "all") {
			const pickedScope = await choose(
				`Where should the new ${kind} be saved?`,
				["Workspace (.opencode/)", "User (~/.config/opencode/)"],
			);
			if (!pickedScope || disposed) return;
			scope = pickedScope.startsWith("Workspace") ? "workspace" : "user";
		}
		const labelMap: Record<CustomizationKind, string> = {
			skill: "Skill name (lowercase kebab-case, e.g. starlims-sql-audit)",
			agent: "Custom Agent name (e.g. SSL Code Reviewer)",
			instruction: "Instruction rule name (e.g. sql-security)",
			prompt: "Slash command name (e.g. review-script)",
		};
		const name = await ask(labelMap[kind], "");
		if (!name || !name.trim() || disposed) return;
		let applyTo: string | undefined;
		if (kind === "instruction") {
			const glob = await ask("Optional applyTo file glob (leave empty to apply to all files, e.g. **/*.ssl)", "");
			if (glob === null || disposed) return;
			applyTo = glob.trim() || undefined;
		}
		if (scope === "workspace") {
			const liveWs = snapshot(state).workspace;
			if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startWsKey) {
				notify("Workspace changed — creation cancelled.");
				return;
			}
			if (isCustomizationTargetReadOnly(kind, liveWs)) {
				notify("Workspace customizations folder is read-only — unlock it or switch to User scope to create customizations.", "error");
				return;
			}
		}
		try {
			const created = await backend.customizationCreate({ kind, scope, name: name.trim(), applyTo });
			if (disposed) return;
			if (scope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			bumpCustomizationsVersion();
			notify(`Created ${kind} “${name.trim()}” in ${scope === "workspace" ? ".opencode/" : "~/.config/opencode/"}.`);
			void openInlineEditor(created.path, { kind, slug: sanitizeCustomizationSlug(name.trim()) || name.trim() });
		} catch (e: any) {
			if (!disposed) notify(`Could not create ${kind}: ${String(e?.message ?? e)}`, "error");
		}
	};

	const duplicateItem = async (
		path: string,
		kind: CustomizationKind,
		targetScope: CustomizationScope,
		title: string,
		askForName: boolean,
	) => {
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		if (targetScope === "workspace") {
			if (!startWs) {
				notify("Open a workspace first to copy into Workspace scope.", "error");
				return;
			}
			if (isCustomizationTargetReadOnly(kind, startWs)) {
				notify("Workspace .opencode folder is read-only — unlock it to copy into Workspace scope.", "error");
				return;
			}
		}
		let newName: string | undefined;
		if (askForName) {
			const entered = await ask(`Duplicate “${title}” as:`, `${sanitizeCustomizationSlug(title) || title}-copy`);
			if (!entered || !entered.trim() || disposed) return;
			newName = entered.trim();
		}
		if (targetScope === "workspace") {
			const liveWs = snapshot(state).workspace;
			if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startWsKey) {
				notify("Workspace changed — copy cancelled.");
				return;
			}
			if (isCustomizationTargetReadOnly(kind, liveWs)) {
				notify("Workspace .opencode folder is read-only — unlock it to copy into Workspace scope.", "error");
				return;
			}
		}
		try {
			const created = await backend.customizationDuplicate(path, targetScope, newName);
			if (disposed) return;
			if (targetScope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			bumpCustomizationsVersion();
			notify(`Copied “${title}” to ${targetScope === "workspace" ? "Workspace (.opencode/)" : "User (~/.config/opencode/)"}.`);
			void openInlineEditor(created.path, { kind, slug: sanitizeCustomizationSlug(newName ?? title) || title });
		} catch (e: any) {
			if (!disposed) notify(`Could not copy “${title}”: ${String(e?.message ?? e)}`, "error");
		}
	};

	const deleteItem = async (path: string, title: string, scope: CustomizationScope) => {
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		if (isItemLocked(path, scope, startWs)) {
			notify("This workspace customization is read-only — unlock its folder to delete it.", "error");
			return;
		}
		const picked = await choose(`Delete “${title}”? This removes the file from disk and cannot be undone.`, ["Delete"], { danger: "Delete" });
		if (picked !== "Delete" || disposed) return;
		if (scope === "workspace") {
			const liveWs = snapshot(state).workspace;
			if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startWsKey) {
				notify("Workspace changed — deletion cancelled.");
				return;
			}
			if (isItemLocked(path, scope, liveWs)) {
				notify("This workspace customization is read-only — unlock its folder to delete it.", "error");
				return;
			}
		}
		try {
			await backend.customizationDelete(path);
			if (disposed) return;
			if (scope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			if (drawer()?.path === path) setDrawer(null);
			for (const what of ["skill", "agent", "instruction", "prompt"] as const) forgetDraft({ scope, what, path });
			bumpCustomizationsVersion();
			notify(`Deleted “${title}”.`);
		} catch (e: any) {
			if (!disposed) notify(`Could not delete “${title}”: ${String(e?.message ?? e)}`, "error");
		}
	};

	// --- MCP management --------------------------------------------------------

	const openNewMcpForm = () => {
		const curWs = snapshot(state).workspace;
		const mcpRo = isCustomizationTargetReadOnly("mcp", curWs);
		if (scopeFilter() === "workspace" && mcpRo) {
			notify("Workspace MCP settings folder is read-only — unlock it or switch to User scope to add an MCP server.", "error");
			return;
		}
		const left = draftOf(NEW_SERVER);
		if (left) return showLeftForm(left, []);
		openForm({
			editingExisting: false,
			scope: scopeFilter() === "workspace" && curWs && !mcpRo ? "workspace" : "user",
			id: "",
			transport: "stdio",
			command: "",
			argsText: "",
			url: "",
			disabled: false,
			allowTools: false,
		});
	};

	const openEditMcpForm = (entry: McpServerEntry) => {
		if (isItemLocked(entry.sourceFile, entry.scope, snapshot(state).workspace)) {
			notify("This workspace MCP configuration is read-only — unlock its folder to edit workspace MCP servers.", "error");
			return;
		}
		const form = formOfServer(entry);
		const left = draftOf(draftOfForm(form));
		if (left) showLeftForm(left, [entry]);
		else openForm(form);
	};

	const openForm = (form: McpFormState) => {
		setMcpOpened(formText(form));
		setMcpForm(form);
	};

	/** Opens a form as it was left. What it only passes on (environment, headers) is not kept with it, and is taken from its file. */
	const showLeftForm = (left: Draft, servers: readonly McpServerEntry[]) => {
		const form = JSON.parse(left.text) as McpFormState;
		const entry = servers.find((each) => each.id === form.id && each.sourceFile === form.sourceFile);
		setMcpOpened(left.saved);
		if (form.editingExisting && entry) {
			const { env, headers } = formOfServer(entry);
			setMcpForm({ ...form, ...(env ? { env } : {}), ...(headers ? { headers } : {}) });
			return;
		}
		// The server is no longer there, or never was: the form adds it.
		if (form.editingExisting) forgetDraft(left);
		setMcpForm({ ...form, editingExisting: false, sourceFile: undefined, ...(snapshot(state).workspace ? {} : { scope: "user" as const }) });
	};

	const closeForm = () => {
		const form = mcpForm();
		if (form) forgetDraft(draftOfForm(form));
		setMcpForm(null);
	};

	const submitMcpForm = async (e: Event) => {
		e.preventDefault();
		const form = mcpForm();
		if (!form) return;
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		if (isMcpFormTargetReadOnly(form, startWs)) {
			notify("This workspace MCP configuration is read-only — unlock its folder or save this MCP server in User scope.", "error");
			return;
		}
		const cfg = buildMcpConfigFromForm(form);
		try {
			const entry = form.editingExisting ? (await backend.customizations())?.mcpServers.find((each) => each.id === form.id && each.sourceFile === form.sourceFile) : undefined;
			if (disposed) return;
			const how = await overWhatIsThere(`“${form.id}”`, entry && formText(formOfServer(entry)), mcpOpened(), formText(form));
			if (disposed) return;
			if (how === "reload") {
				closeForm();
				openForm(formOfServer(entry!));
			}
			if (how !== "write") return;
			// What the form only passes on is as it stands in the file now.
			await backend.mcpSave(form.scope, buildMcpConfigFromForm(entry ? { ...form, env: entry.env, headers: entry.headers } : form));
			if (disposed) return;
			if (form.scope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			closeForm();
			bumpCustomizationsVersion();
			notify(
				form.scope === "workspace"
					? `Saved workspace MCP server “${cfg.id}”. Trust it explicitly below before enabling.`
					: `Saved user MCP server “${cfg.id}”.`,
			);
		} catch (err: any) {
			if (!disposed) notify(`Could not save MCP server: ${String(err?.message ?? err)}`, "error");
		}
	};

	const toggleMcpField = async (entry: McpServerEntry, patch: Partial<Pick<McpServerConfig, "disabled" | "allowTools">>) => {
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		if (isItemLocked(entry.sourceFile, entry.scope, startWs)) {
			notify("This workspace MCP configuration is read-only — unlock its folder to change workspace MCP server settings.", "error");
			return;
		}
		const next: McpServerConfig = {
			id: entry.id,
			transport: entry.transport,
			command: entry.command,
			args: entry.args,
			env: entry.env,
			url: entry.url,
			headers: entry.headers,
			disabled: patch.disabled ?? entry.disabled,
			allowTools: patch.allowTools ?? entry.allowTools,
		};
		try {
			await backend.mcpSave(entry.scope, next);
			if (disposed) return;
			if (entry.scope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			bumpCustomizationsVersion();
		} catch (err: any) {
			if (!disposed) notify(`Could not update MCP server: ${String(err?.message ?? err)}`, "error");
		}
	};

	const toggleMcpTrust = async (entry: McpServerEntry) => {
		if (entry.scope !== "workspace") return;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		if (!entry.trusted) {
			const targetDesc =
				entry.transport === "stdio"
					? `Command: ${[entry.command, formatShellArgs(entry.args)].filter(Boolean).join(" ")}`
					: `URL: ${entry.url}`;
			const picked = await choose(
				`Trust workspace MCP server “${entry.id}”?\n\n${targetDesc}\n\nTrust is bound to this exact configuration fingerprint; any change in the repository revokes trust automatically.`,
				["Trust server"],
			);
			if (picked !== "Trust server" || disposed) return;
			if (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey) {
				notify("Workspace changed — MCP trust update cancelled.");
				return;
			}
		}
		try {
			await backend.mcpSetTrust(entry.id, entry.fingerprint, !entry.trusted);
			if (disposed || workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey) return;
			bumpCustomizationsVersion();
			notify(!entry.trusted ? `Trusted workspace MCP server “${entry.id}”.` : `Revoked trust for “${entry.id}”.`);
		} catch (err: any) {
			if (!disposed) notify(`Could not update MCP trust: ${String(err?.message ?? err)}`, "error");
		}
	};

	const deleteMcp = async (entry: McpServerEntry) => {
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		if (isItemLocked(entry.sourceFile, entry.scope, startWs)) {
			notify("This workspace MCP configuration is read-only — unlock its folder to remove workspace MCP servers.", "error");
			return;
		}
		const picked = await choose(`Remove MCP server “${entry.id}” from ${entry.scope} mcp.json?`, ["Remove server"], { danger: "Remove server" });
		if (picked !== "Remove server" || disposed) return;
		if (entry.scope === "workspace") {
			const liveWs = snapshot(state).workspace;
			if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startWsKey) {
				notify("Workspace changed — MCP server removal cancelled.");
				return;
			}
			if (isItemLocked(entry.sourceFile, entry.scope, liveWs)) {
				notify("This workspace MCP configuration is read-only — unlock its folder to remove workspace MCP servers.", "error");
				return;
			}
		}
		try {
			await backend.mcpDelete(entry.scope, entry.id);
			if (disposed) return;
			if (entry.scope === "workspace" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			const of = draftOfForm(formOfServer(entry));
			setMcpForm((cur) => (cur && draftOfForm(cur).path === of.path ? null : cur));
			forgetDraft(of);
			bumpCustomizationsVersion();
			notify(`Removed MCP server “${entry.id}”.`);
		} catch (err: any) {
			if (!disposed) notify(`Could not remove MCP server: ${String(err?.message ?? err)}`, "error");
		}
	};

	const currentTabMeta = () => TABS.find((t) => t.id === activeTab())!;

	return (
		<div class={["cust-workspace", { embedded: props.embedded }]} data-view="customizations">
			{/* Top toolbar */}
			<div class="cust-topbar">
				<div class="cust-search-wrap">
					<Icon name="search" class="settings-search-icon" />
					<input
						class="cust-search"
						aria-label="Filter customizations"
						placeholder="Filter customizations…"
						autocomplete="off"
						spellcheck="false"
						value={query()}
						onInput={(e) => setQuery(e.currentTarget.value)}
					/>
					<Show when={query()}>
						<button type="button" class="settings-search-clear" data-clears-filter="" title="Clear filter" aria-label="Clear filter" onClick={() => setQuery("")}>
							<Icon name="close" />
						</button>
					</Show>
				</div>
				<div class="cust-scope-group" role="group" aria-label="Filter by scope">
					{(
						[
							["all", "All"],
							["workspace", "Workspace"],
							["user", "User"],
						] as const
					).map(([id, label]) => (
						<button
							type="button"
							class={["cust-scope-btn", { active: scopeFilter() === id }]}
							aria-pressed={scopeFilter() === id ? "true" : "false"}
							disabled={id === "workspace" && !state.workspace}
							onClick={() => setScopeFilter(id)}
						>
							{label}
						</button>
					))}
				</div>
				<div class="cust-top-actions">
					<button
						type="button"
						class="settings-icon-action"
						disabled={installingStarter()}
						title="Install or update the curated STARLIMS 12 SSL Starter Pack (13 skills, 5 agents, 8 commands, 3 rules)"
						onClick={() => void openStarterPackMenu()}
					>
						<Icon name="sparkle" />
						<span>
							{installingStarter()
								? "Installing…"
								: starterStatus().missing > 0
									? `Starter Pack (${starterStatus().installed}/${starterStatus().total})`
									: "Starter Pack"}
						</span>
					</button>
					<Show when={agentStore.status.state === "ready"}>
						<button
							type="button"
							class="settings-icon-action"
							disabled={reloadingOpencode()}
							title="Reload opencode configuration and customizations in place"
							onClick={() => void reloadOpencode()}
						>
							<Icon name="sync" />
							<span>{reloadingOpencode() ? "Reloading…" : "Reload opencode"}</span>
						</button>
					</Show>
					<button type="button" class="settings-icon-action" title="Refresh customizations" onClick={() => void load()}>
						<Icon name="refresh" />
					</button>
					<button type="button" class="settings-icon-action" title="Open Settings" onClick={() => openSettings()}>
						<Icon name="gear" />
						<span>Settings</span>
					</button>
				</div>
			</div>

			<Show when={wsReadOnly()}>
				<div class="panel-ro-banner settings-ro-banner" role="status">
					<Icon name="lock" />
					<span>Primary workspace folder is read-only — workspace customizations cannot be modified until unlocked. User customizations and MCP trust remain editable.</span>
				</div>
			</Show>

			<Show when={error()}>
				<p class="settings-note" role="alert">
					{error()}
				</p>
			</Show>

			<div class="cust-split">
				{/* Left category navigation */}
				<nav class="cust-nav" aria-label="Customization sections">
					<For each={TABS}>
						{(tab) => (
							<button
								type="button"
								class={["cust-nav-item", { active: activeTab() === tab.id }]}
								onClick={() => {
									setActiveTab(tab.id);
									setMcpForm((cur) => (cur && draftOf(draftOfForm(cur)) ? cur : null));
									// Close clean (unsaved-free) editor drawer on tab switch so items from other tabs do not linger.
									setDrawer((cur) => (cur && cur.draft !== cur.original ? cur : null));
									contentEl?.scrollTo?.({ top: 0 });
								}}
							>
								<Icon name={tab.icon} />
								<span class="cust-nav-label">{tab.label}</span>
								<Show when={draftsHere(state.workspace).some((draft) => draft.what === KIND_OF_TAB[tab.id])}>
									<span class="dot" role="img" title="Unsaved changes" aria-label="unsaved changes" />
								</Show>
								<span class="settings-toc-count">{tabCount(tab.id)}</span>
							</button>
						)}
					</For>
				</nav>

				{/* Right content pane */}
				<div class="cust-content" ref={(el) => (contentEl = el)}>
					<div class="cust-section-head">
						<div class="cust-section-title">
							<h3>
								<Icon name={currentTabMeta().icon} />
								<span>{currentTabMeta().label}</span>
							</h3>
							<p>{currentTabMeta().subtitle}</p>
						</div>
						<Show when={activeTab() === "instructions"}>
							<button type="button" class="primary" disabled={createBlockedFor("instruction")} title={createBlockedFor("instruction") ? "Workspace rules folder is read-only — unlock it or switch to User scope" : undefined} onClick={() => void createItem("instruction")}>
								<Icon name="add" />
								<span>New Rule…</span>
							</button>
						</Show>
						<Show when={activeTab() === "skills"}>
							<button type="button" class="primary" disabled={createBlockedFor("skill")} title={createBlockedFor("skill") ? "Workspace skills folder is read-only — unlock it or switch to User scope" : undefined} onClick={() => void createItem("skill")}>
								<Icon name="add" />
								<span>New Skill…</span>
							</button>
						</Show>
						<Show when={activeTab() === "agents"}>
							<button type="button" class="primary" disabled={createBlockedFor("agent")} title={createBlockedFor("agent") ? "Workspace agents folder is read-only — unlock it or switch to User scope" : undefined} onClick={() => void createItem("agent")}>
								<Icon name="add" />
								<span>New Agent…</span>
							</button>
						</Show>
						<Show when={activeTab() === "prompts"}>
							<button type="button" class="primary" disabled={createBlockedFor("prompt")} title={createBlockedFor("prompt") ? "Workspace prompts folder is read-only — unlock it or switch to User scope" : undefined} onClick={() => void createItem("prompt")}>
								<Icon name="add" />
								<span>New Prompt…</span>
							</button>
						</Show>
						<Show when={activeTab() === "mcp"}>
							<div class="cust-section-acts">
								<button
									type="button"
									disabled={configuringSslMcp()}
									title="Connect a local ssl-mcp-server checkout (or ssl-style-guide folder) to User ~/.config/ssl-studio/mcp.json"
									onClick={() => void setupSslMcpServer()}
								>
									<Icon name="plug" />
									<span>{configuringSslMcp() ? "Connecting…" : "Connect ssl-mcp-server…"}</span>
								</button>
								<button type="button" class="primary" disabled={createBlockedFor("mcp")} title={createBlockedFor("mcp") ? "Workspace MCP folder is read-only — unlock it or switch to User scope" : undefined} onClick={openNewMcpForm}>
									<Icon name="add" />
									<span>Add MCP Server…</span>
								</button>
							</div>
						</Show>
					</div>

					{/* Inline Structured + Raw Markdown Editor Drawer */}
					<Show when={drawer()}>
						{(d) => {
							const drawerLocked = () => isItemLocked(d().path, d().scope, state.workspace, Boolean(d().readonly));
							const updateDraft = (next: string) => {
								if (drawerLocked()) return;
								setDrawer((prev) => (prev && prev.path === d().path ? { ...prev, draft: next } : prev));
							};
							const updateFields = (patch: Partial<StructuredDrawerFields>) => {
								if (drawerLocked()) return;
								setDrawer((prev) => {
									if (!prev || prev.path !== d().path) return prev;
									const nextFields = { ...prev.fields, ...patch };
									const draft = applyStructuredFields(prev.draft, prev.kind, nextFields);
									// The file's own words written in another way, with other quotes say, are no change of it.
									const asItWas = applyStructuredFields(prev.original, prev.kind, parseDrawerFields(prev.kind, prev.original, prev.sourceSlug));
									return { ...prev, fields: nextFields, draft: draft === asItWas ? prev.original : draft };
								});
							};
							const toggleAgentSkill = (name: string) => {
								if (drawerLocked()) return;
								const cur = d().fields.skills;
								const exists = cur.some((s) => s.toLowerCase() === name.toLowerCase());
								updateFields({
									skills: exists ? cur.filter((s) => s.toLowerCase() !== name.toLowerCase()) : [...cur, name],
								});
							};
							return (
								<div class="cust-drawer" data-surface="" ref={(el) => (drawerEl = el)} role="region" aria-label={drawerLocked() ? "View customization file (read-only)" : "Edit customization file"}>
									<div class="cust-drawer-head">
										<div class="cust-drawer-meta">
											<Icon name="file-code" />
											<span class="cust-drawer-path" title={d().path}>{d().path}</span>
											<Show when={drawerLocked()}>
												<span class="settings-pill lock"><Icon name="lock" /> Read-only</span>
											</Show>
											<Show when={!drawerLocked() && d().draft !== d().original}>
												<span class="settings-pill accent">Unsaved</span>
											</Show>
										</div>
										<div class="cust-drawer-acts">
											<Show when={!d().plainMarkdown}>
												<div class="cust-mode-toggle" role="group" aria-label="Editor mode">
													<button
														type="button"
														class={["cust-mode-btn", { active: d().mode === "structured" }]}
														aria-pressed={d().mode === "structured" ? "true" : "false"}
														onClick={() =>
															setDrawer((prev) =>
																prev && prev.path === d().path
																	? {
																			...prev,
																			mode: "structured",
																			fields:
																				prev.mode === "raw"
																					? parseDrawerFields(prev.kind, prev.draft, prev.sourceSlug)
																					: prev.fields,
																		}
																	: prev,
															)
														}
													>
														Structured
													</button>
													<button
														type="button"
														class={["cust-mode-btn", { active: d().mode === "raw" }]}
														aria-pressed={d().mode === "raw" ? "true" : "false"}
														onClick={() => setDrawer((prev) => (prev && prev.path === d().path ? { ...prev, mode: "raw" } : prev))}
													>
														Raw Markdown
													</button>
												</div>
											</Show>
											<Show when={!drawerLocked()}>
												<button
													type="button"
													disabled={d().draft === d().original || d().saving}
													onClick={() =>
														d().file === "changed" ? reloadDrawer() : setDrawer({
															...d(),
															draft: d().original,
															fields: parseDrawerFields(d().kind, d().original, d().sourceSlug),
														})
													}
												>
													Revert
												</button>
												<button
													type="button"
													class="primary"
													disabled={(d().draft === d().original && d().file !== "gone") || d().saving}
													onClick={() => void saveDrawer()}
												>
													{d().saving ? "Saving…" : "Save"}
												</button>
											</Show>
											<button type="button" title="Close editor" aria-label="Close editor" onClick={() => void closeDrawer()}>
												<Icon name="close" />
											</button>
										</div>
									</div>

									<Show when={!drawerLocked() && d().file}>
										<div class="panel-ro-banner settings-ro-banner" role="status">
											<Icon name="info" />
											<span>{d().file === "gone" ? "This file is no longer on disk. Save to put it back." : "This file changed on disk while the text here was not saved. Saving asks which to keep."}</span>
											<Show when={d().file === "changed"}>
												<button type="button" class="link" onClick={reloadDrawer}>
													Reload from disk
												</button>
											</Show>
										</div>
									</Show>

									<Show
										when={d().mode === "structured" && !d().plainMarkdown}
										fallback={
											<textarea
												class="cust-drawer-editor"
												spellcheck="false"
												readonly={drawerLocked()}
												value={d().draft}
												onInput={(e) => updateDraft(e.currentTarget.value)}
												onKeyDown={(e) => {
													if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
														e.preventDefault();
														if (!drawerLocked()) void saveDrawer();
													}
												}}
											/>
										}
									>
										<div
											class="cust-structured-form"
											onKeyDown={(e) => {
												if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
													e.preventDefault();
													if (!drawerLocked()) void saveDrawer();
												}
											}}
										>
											<datalist id="cust-model-options">
												<For each={availableModelRefs()}>{(ref) => <option value={ref} />}</For>
											</datalist>

											<Show when={d().kind === "agent"}>
												<>
													<div class="cust-mcp-grid">
														<label>
															<span>Agent name</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.name}
																onInput={(e) => updateFields({ name: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Mode</span>
															<select
																disabled={drawerLocked()}
																value={d().fields.mode}
																onChange={(e) => updateFields({ mode: e.currentTarget.value as AgentMode })}
															>
																<option value="primary">primary (interactive persona)</option>
																<option value="subagent">subagent (specialist helper)</option>
																<option value="all">all (primary + subagent)</option>
															</select>
														</label>
														<label>
															<span>Execution profile</span>
															<select
																disabled={drawerLocked()}
																value={d().fields.permissionProfile}
																onChange={(e) =>
																	updateFields({ permissionProfile: e.currentTarget.value as AgentPermissionProfile })
																}
															>
																<option value="sandbox">Sandbox (ReviewView only, no shell/file tools)</option>
																<option value="read-only">Read-only (workspace read/search/skills)</option>
																<option value="interactive">Interactive (ask before edit/shell/web)</option>
															</select>
														</label>
													</div>
													<div class="cust-mcp-grid">
														<label>
															<span>Description</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.description}
																onInput={(e) => updateFields({ description: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Preferred model (optional)</span>
															<input
																type="text"
																list="cust-model-options"
																disabled={drawerLocked()}
																placeholder="e.g. ollama/qwen3:14b"
																value={d().fields.model}
																onInput={(e) => updateFields({ model: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Tools hint (comma-separated)</span>
															<input
																type="text"
																disabled={drawerLocked()}
																placeholder="e.g. read, grep, glob"
																value={d().fields.toolsText}
																onInput={(e) => updateFields({ toolsText: e.currentTarget.value })}
															/>
														</label>
													</div>
													<Show when={allAvailableSkillNames().length > 0}>
														<div class="cust-field-block">
															<span class="cust-field-label">Auto-attached skills</span>
															<div class="cust-chip-picker">
																<For each={allAvailableSkillNames()}>
																	{(skName) => {
																		const active = () =>
																			d().fields.skills.some((s) => s.toLowerCase() === skName.toLowerCase());
																		return (
																			<button
																				type="button"
																				disabled={drawerLocked()}
																				class={["cust-pick-chip", { active: active() }]}
																				aria-pressed={active() ? "true" : "false"}
																				onClick={() => toggleAgentSkill(skName)}
																			>
																				<Icon name={active() ? "check" : "add"} />
																				<span>{skName}</span>
																			</button>
																		);
																	}}
																</For>
															</div>
														</div>
													</Show>
													<label class="cust-field-block">
														<span class="cust-field-label">System prompt &amp; instructions (Markdown)</span>
														<textarea
															class="cust-drawer-editor"
															spellcheck="false"
															readonly={drawerLocked()}
															value={d().fields.body}
															onInput={(e) => updateFields({ body: e.currentTarget.value })}
														/>
													</label>
												</>
											</Show>

											<Show when={d().kind === "skill"}>
												<>
													<div class="cust-mcp-grid">
														<label>
															<span>Skill name (slug)</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.name}
																onInput={(e) => updateFields({ name: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Description (when to use)</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.description}
																onInput={(e) => updateFields({ description: e.currentTarget.value })}
															/>
														</label>
													</div>
													<label class="cust-field-block">
														<span class="cust-field-label">Skill instructions (SKILL.md body)</span>
														<textarea
															class="cust-drawer-editor"
															spellcheck="false"
															readonly={drawerLocked()}
															value={d().fields.body}
															onInput={(e) => updateFields({ body: e.currentTarget.value })}
														/>
													</label>
												</>
											</Show>

											<Show when={d().kind === "prompt"}>
												<>
													<div class="cust-mcp-grid">
														<label>
															<span>Slash command (without /)</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.name}
																onInput={(e) => updateFields({ name: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Title</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.title}
																onInput={(e) => updateFields({ title: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Default agent (optional)</span>
															<input
																type="text"
																list="cust-agent-options"
																disabled={drawerLocked()}
																placeholder="e.g. plan or custom-slug"
																value={d().fields.agent}
																onInput={(e) => updateFields({ agent: e.currentTarget.value })}
															/>
														</label>
													</div>
													<datalist id="cust-agent-options">
														<For each={data()?.agents ?? []}>{(a) => <option value={a.slug}>{a.name}</option>}</For>
														<For each={externalRuntimeAgents()}>{(a) => <option value={a.id}>{a.name}</option>}</For>
													</datalist>
													<div class="cust-mcp-grid">
														<label>
															<span>Description</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.description}
																onInput={(e) => updateFields({ description: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Model hint (optional)</span>
															<input
																type="text"
																list="cust-model-options"
																disabled={drawerLocked()}
																placeholder="e.g. ollama/qwen3:14b"
																value={d().fields.model}
																onInput={(e) => updateFields({ model: e.currentTarget.value })}
															/>
														</label>
													</div>
													<div class="cust-field-block">
														<div class="cust-field-head">
															<span class="cust-field-label">Prompt template (supports <code>$ARGUMENTS</code>, <code>$1</code>, <code>$2</code>)</span>
															<Show when={!drawerLocked()}>
																<button
																	type="button"
																	class="cust-mini-btn"
																	onClick={() =>
																		updateFields({
																			body: `${d().fields.body ? `${d().fields.body}\n\n` : ""}$ARGUMENTS`,
																		})
																	}
																>
																	<Icon name="add" /> Insert $ARGUMENTS
																</button>
															</Show>
														</div>
														<textarea
															class="cust-drawer-editor"
															spellcheck="false"
															readonly={drawerLocked()}
															value={d().fields.body}
															onInput={(e) => updateFields({ body: e.currentTarget.value })}
														/>
													</div>
												</>
											</Show>

											<Show when={d().kind === "instruction"}>
												<>
													<div class="cust-mcp-grid">
														<label>
															<span>Rule name</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.name}
																onInput={(e) => updateFields({ name: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>Description</span>
															<input
																type="text"
																disabled={drawerLocked()}
																value={d().fields.description}
																onInput={(e) => updateFields({ description: e.currentTarget.value })}
															/>
														</label>
														<label>
															<span>applyTo file glob (empty = always on)</span>
															<input
																type="text"
																disabled={drawerLocked()}
																placeholder="e.g. **/*.ssl, **/*.srvscr"
																value={d().fields.applyTo}
																onInput={(e) => updateFields({ applyTo: e.currentTarget.value })}
															/>
														</label>
													</div>
													<Show when={!drawerLocked()}>
														<div class="cust-chip-picker">
															{(
																[
																	["", "Always on"],
																	["**/*.ssl, **/*.srvscr", "SSL scripts"],
																	["docs/**/*.md", "Docs Markdown"],
																	["**/*.sql", "SQL files"],
																] as const
															).map(([glob, label]) => (
																<button
																	type="button"
																	class={["cust-pick-chip", { active: d().fields.applyTo.trim() === glob }]}
																	onClick={() => updateFields({ applyTo: glob })}
																>
																	<span>{label}</span>
																</button>
															))}
														</div>
													</Show>
													<label class="cust-field-block">
														<span class="cust-field-label">Instructions (Markdown)</span>
														<textarea
															class="cust-drawer-editor"
															spellcheck="false"
															readonly={drawerLocked()}
															value={d().fields.body}
															onInput={(e) => updateFields({ body: e.currentTarget.value })}
														/>
													</label>
												</>
											</Show>
										</div>
									</Show>

									{/* Skill Bundle Assets Inspector (references/ & scripts/) */}
									<Show when={d().kind === "skill" && (d().assets?.length ?? 0) > 0}>
										<div class="cust-assets-box">
											<div class="cust-assets-head">
												<Icon name="files" />
												<span>Skill bundle files ({d().assets!.length})</span>
											</div>
											<div class="cust-assets-list">
												<For each={d().assets!}>
													{(asset) => (
														<button
															type="button"
															class={["cust-asset-btn", { active: d().selectedAsset?.path === asset.path }]}
															onClick={() => void openSkillAsset(asset)}
														>
															<Icon name={asset.folder === "scripts" ? "terminal" : "book"} />
															<span>{asset.relPath}</span>
														</button>
													)}
												</For>
											</div>
											<Show when={d().selectedAsset}>
												{(sel) => (
													<div class="cust-asset-preview">
														<div class="cust-asset-preview-head">
															<span class="mono">{sel().relPath}</span>
															<button
																type="button"
																title="Close asset preview"
																onClick={() => setDrawer((prev) => (prev && prev.path === d().path ? { ...prev, selectedAsset: null } : prev))}
															>
																<Icon name="close" />
															</button>
														</div>
														<pre class="cust-asset-code">{sel().text}</pre>
													</div>
												)}
											</Show>
										</div>
									</Show>
								</div>
							);
						}}
					</Show>

					{/* 1. Instructions */}
					<Show when={activeTab() === "instructions"}>
						<div class="cust-list">
							<For
								each={instructions()}
								fallback={
									<p class="settings-empty">
										{loading() ? "Scanning instructions…" : "No instruction files found yet. Add AGENTS.md or create a scoped rule under .opencode/rules/."}
									</p>
								}
							>
								{(item) => {
									const locked = () => isItemLocked(item.path, item.scope, state.workspace, Boolean(item.readonly));
									const copyTargetScope: CustomizationScope = item.scope === "workspace" ? "user" : "workspace";
									const canCopyToOther = () =>
										item.kind === "rule" && (copyTargetScope === "user" || (Boolean(state.workspace) && !isCustomizationTargetReadOnly("instruction", state.workspace)));
									return (
										<div class="cust-card">
											<div class="cust-card-head">
												<span class="cust-card-title">{item.name}</span>
												<Show when={unsaved("instruction", item)}>{unsavedPill()}</Show>
												<span class={`settings-pill ${item.scope === "workspace" ? "accent" : "muted"}`}>
													{item.scope === "workspace" ? "Workspace" : "User"}
												</span>
												<Show when={item.source}>
													<span class="settings-pill muted">{item.source}</span>
												</Show>
												<Show when={item.applyTo} fallback={<span class="settings-pill ok">Always on</span>}>
													<span class="settings-pill mono">applyTo: {item.applyTo}</span>
												</Show>
											</div>
											<Show when={item.description}>
												<p class="cust-card-desc">{item.description}</p>
											</Show>
											<div class="cust-card-foot">
												<span class="cust-card-path" title={item.path}>{item.relPath} · {item.lines} lines</span>
												<div class="cust-card-acts">
													<Show when={item.scope === "workspace"}>
														<button type="button" onClick={() => void openFile(item.path)}>
															<Icon name="go-to-file" />
															<span>Open</span>
														</button>
													</Show>
													<button
														type="button"
														onClick={() =>
															void openInlineEditor(item.path, {
																kind: "instruction",
																slug: item.name,
																readonly: item.readonly,
																plainMarkdown: item.kind !== "rule",
															})
														}
													>
														<Icon name={locked() ? "eye" : "edit"} />
														<span>{locked() ? "View" : "Edit"}</span>
													</button>
													<Show when={canCopyToOther()}>
														<button
															type="button"
															title={copyTargetScope === "user" ? "Copy rule to User (~/.config/opencode/rules/)" : "Copy rule to Workspace (.opencode/rules/)"}
															onClick={() => void duplicateItem(item.path, "instruction", copyTargetScope, item.name, false)}
														>
															<Icon name="copy" />
															<span>{copyTargetScope === "user" ? "To User" : "To Workspace"}</span>
														</button>
													</Show>
													<Show when={item.kind === "rule" && !locked()}>
														<button
															type="button"
															title="Duplicate rule"
															aria-label={`Duplicate ${item.name}`}
															onClick={() => void duplicateItem(item.path, "instruction", item.scope, item.name, true)}
														>
															<Icon name="new-file" />
														</button>
														<button type="button" title="Delete rule" aria-label={`Delete ${item.name}`} onClick={() => void deleteItem(item.path, item.name, item.scope)}>
															<Icon name="trash" />
														</button>
													</Show>
												</div>
											</div>
										</div>
									);
								}}
							</For>
						</div>
					</Show>

					{/* 2. Skills */}
					<Show when={activeTab() === "skills"}>
						<div class="cust-list">
							<For
								each={skills()}
								fallback={
									<p class="settings-empty">
										{loading() ? "Scanning skills…" : "No Agent Skills (SKILL.md) found yet. Create one in .opencode/skills/ to standardize recurring STARLIMS workflows."}
									</p>
								}
							>
								{(skill) => {
									const locked = () => isItemLocked(skill.path, skill.scope, state.workspace, Boolean(skill.readonly));
									const inOpencode = () => agentStore.status.state === "ready" && loadedSkillNames().has(skill.name.toLowerCase());
									const copyTargetScope: CustomizationScope = skill.scope === "workspace" ? "user" : "workspace";
									const canCopyToOther = () =>
										copyTargetScope === "user" || (Boolean(state.workspace) && !isCustomizationTargetReadOnly("skill", state.workspace));
									return (
										<div class="cust-card">
											<div class="cust-card-head">
												<span class="cust-card-title">{skill.name}</span>
												<Show when={unsaved("skill", skill)}>{unsavedPill()}</Show>
												<span class={`settings-pill ${skill.scope === "workspace" ? "accent" : "muted"}`}>
													{skill.scope === "workspace" ? "Workspace" : "User"}
												</span>
												<span class="settings-pill muted">{skill.source}</span>
												<Show when={inOpencode()}>
													<span class="settings-pill ok" title="Loaded in running opencode runtime">
														<Icon name="pass" /> opencode
													</span>
												</Show>
												<Show when={skill.readonly}>
													<span class="settings-pill lock"><Icon name="lock" /> External</span>
												</Show>
												<Show when={skill.hasScripts}>
													<span class="settings-pill mono">scripts/</span>
												</Show>
												<Show when={skill.hasReferences}>
													<span class="settings-pill mono">references/</span>
												</Show>
											</div>
											<p class="cust-card-desc">{skill.description}</p>
											<div class="cust-card-foot">
												<span class="cust-card-path" title={skill.path}>{skill.relPath}</span>
												<div class="cust-card-acts">
													<Show when={skill.scope === "workspace"}>
														<button type="button" onClick={() => void openFile(skill.path)}>
															<Icon name="go-to-file" />
															<span>Open</span>
														</button>
													</Show>
													<button
														type="button"
														onClick={() => void openInlineEditor(skill.path, { kind: "skill", slug: skill.name, readonly: skill.readonly })}
													>
														<Icon name={locked() ? "eye" : "edit"} />
														<span>{locked() ? "View" : "Edit"}</span>
													</button>
													<Show when={skill.readonly}>
														<button
															type="button"
															title="Fork a writable copy into User ~/.config/opencode/skills/"
															onClick={() => void duplicateItem(skill.path, "skill", "user", skill.name, false)}
														>
															<Icon name="copy" />
															<span>Customize in User</span>
														</button>
													</Show>
													<Show when={!skill.readonly && canCopyToOther()}>
														<button
															type="button"
															title={copyTargetScope === "user" ? "Copy skill bundle to User (~/.config/opencode/skills/)" : "Copy skill bundle to Workspace (.opencode/skills/)"}
															onClick={() => void duplicateItem(skill.path, "skill", copyTargetScope, skill.name, false)}
														>
															<Icon name="copy" />
															<span>{copyTargetScope === "user" ? "To User" : "To Workspace"}</span>
														</button>
													</Show>
													<Show when={!locked()}>
														<button
															type="button"
															title="Duplicate skill"
															aria-label={`Duplicate skill ${skill.name}`}
															onClick={() => void duplicateItem(skill.path, "skill", skill.scope, skill.name, true)}
														>
															<Icon name="new-file" />
														</button>
														<button type="button" title="Delete skill" aria-label={`Delete skill ${skill.name}`} onClick={() => void deleteItem(skill.path, skill.name, skill.scope)}>
															<Icon name="trash" />
														</button>
													</Show>
												</div>
											</div>
										</div>
									);
								}}
							</For>
						</div>
						<Show when={agentStore.status.state === "ready" && externalRuntimeSkills().length > 0}>
							<details class="cust-runtime-box">
								<summary>
									<Icon name="extensions" />
									<span>Also loaded in opencode runtime ({externalRuntimeSkills().length})</span>
								</summary>
								<div class="cust-runtime-list">
									<For each={externalRuntimeSkills()}>
										{(sk) => (
											<div class="cust-runtime-row">
												<span class="mono">{sk.id}</span>
												<span class="cust-runtime-desc">{sk.description || "Built-in or external opencode skill"}</span>
											</div>
										)}
									</For>
								</div>
							</details>
						</Show>
					</Show>

					{/* 3. Custom Agents */}
					<Show when={activeTab() === "agents"}>
						<div class="cust-list">
							<For
								each={agents()}
								fallback={
									<p class="settings-empty">
										{loading() ? "Scanning custom agents…" : "No Custom Agents defined yet. Create an opencode-compatible specialist persona under .opencode/agents/."}
									</p>
								}
							>
								{(agent) => {
									const locked = () => isItemLocked(agent.path, agent.scope, state.workspace, Boolean(agent.readonly));
									const inOpencode = () => agentStore.status.state === "ready" && loadedAgentIds().has(agent.slug.toLowerCase());
									const copyTargetScope: CustomizationScope = agent.scope === "workspace" ? "user" : "workspace";
									const canCopyToOther = () =>
										copyTargetScope === "user" || (Boolean(state.workspace) && !isCustomizationTargetReadOnly("agent", state.workspace));
									return (
										<div class="cust-card">
											<div class="cust-card-head">
												<span class="cust-card-title">{agent.name}</span>
												<Show when={unsaved("agent", agent)}>{unsavedPill()}</Show>
												<span class={`settings-pill ${agent.scope === "workspace" ? "accent" : "muted"}`}>
													{agent.scope === "workspace" ? "Workspace" : "User"}
												</span>
												<span class="settings-pill muted">{agent.source}</span>
												<Show when={agent.mode}>
													<span class="settings-pill mono">{agent.mode}</span>
												</Show>
												<Show when={agent.permissionProfile && agent.permissionProfile !== "sandbox"}>
													<span class="settings-pill lock">
														<Icon name="shield" /> {agent.permissionProfile}
													</span>
												</Show>
												<Show when={inOpencode()}>
													<span class="settings-pill ok" title="Registered in running opencode runtime">
														<Icon name="pass" /> opencode
													</span>
												</Show>
												<Show when={agent.model}>
													<span class="settings-pill mono">{agent.model}</span>
												</Show>
											</div>
											<p class="cust-card-desc">{agent.description}</p>
											<Show when={agent.skills.length > 0}>
												<div class="cust-tags">
													<For each={agent.skills}>{(sk) => <span class="settings-pill mono">skill:{sk}</span>}</For>
												</div>
											</Show>
											<div class="cust-card-foot">
												<span class="cust-card-path" title={agent.path}>{agent.relPath}</span>
												<div class="cust-card-acts">
													<Show when={agent.scope === "workspace"}>
														<button type="button" onClick={() => void openFile(agent.path)}>
															<Icon name="go-to-file" />
															<span>Open</span>
														</button>
													</Show>
													<button
														type="button"
														onClick={() => void openInlineEditor(agent.path, { kind: "agent", slug: agent.slug, readonly: agent.readonly })}
													>
														<Icon name={locked() ? "eye" : "edit"} />
														<span>{locked() ? "View" : "Edit"}</span>
													</button>
													<Show when={canCopyToOther()}>
														<button
															type="button"
															title={copyTargetScope === "user" ? "Copy agent to User (~/.config/opencode/agents/)" : "Copy agent to Workspace (.opencode/agents/)"}
															onClick={() => void duplicateItem(agent.path, "agent", copyTargetScope, agent.slug, false)}
														>
															<Icon name="copy" />
															<span>{copyTargetScope === "user" ? "To User" : "To Workspace"}</span>
														</button>
													</Show>
													<Show when={!locked()}>
														<button
															type="button"
															title="Duplicate custom agent"
															aria-label={`Duplicate agent ${agent.name}`}
															onClick={() => void duplicateItem(agent.path, "agent", agent.scope, agent.slug, true)}
														>
															<Icon name="new-file" />
														</button>
														<button type="button" title="Delete custom agent" aria-label={`Delete agent ${agent.name}`} onClick={() => void deleteItem(agent.path, agent.name, agent.scope)}>
															<Icon name="trash" />
														</button>
													</Show>
												</div>
											</div>
										</div>
									);
								}}
							</For>
						</div>
						<Show when={agentStore.status.state === "ready" && externalRuntimeAgents().length > 0}>
							<details class="cust-runtime-box">
								<summary>
									<Icon name="hubot" />
									<span>Built-in &amp; runtime opencode agents ({externalRuntimeAgents().length})</span>
								</summary>
								<div class="cust-runtime-list">
									<For each={externalRuntimeAgents()}>
										{(ag) => (
											<div class="cust-runtime-row">
												<span class="mono">{ag.id}</span>
												<span class="settings-pill muted">{ag.mode}</span>
												<span class="cust-runtime-desc">{ag.description || ag.name}</span>
											</div>
										)}
									</For>
								</div>
							</details>
						</Show>
					</Show>

					{/* 4. Prompt Files & Commands */}
					<Show when={activeTab() === "prompts"}>
						<div class="cust-list">
							<For
								each={prompts()}
								fallback={
									<p class="settings-empty">
										{loading() ? "Scanning prompt files…" : "No prompt commands found. Create reusable /slash commands under .opencode/commands/ or docs/knowledge/prompts/."}
									</p>
								}
							>
								{(prompt) => {
									const locked = () => isItemLocked(prompt.path, prompt.scope, state.workspace, Boolean(prompt.readonly));
									const slug = prompt.command.replace(/^\//, "");
									const inOpencode = () => agentStore.status.state === "ready" && loadedCommandNames().has(slug.toLowerCase());
									const copyTargetScope: CustomizationScope = prompt.scope === "workspace" ? "user" : "workspace";
									const canCopyToOther = () =>
										copyTargetScope === "user" || (Boolean(state.workspace) && !isCustomizationTargetReadOnly("prompt", state.workspace));
									return (
										<div class="cust-card">
											<div class="cust-card-head">
												<span class="settings-pill mono accent">{prompt.command}</span>
												<span class="cust-card-title">{prompt.title}</span>
												<Show when={unsaved("prompt", prompt)}>{unsavedPill()}</Show>
												<span class={`settings-pill ${prompt.scope === "workspace" ? "accent" : "muted"}`}>
													{prompt.scope === "workspace" ? "Workspace" : "User"}
												</span>
												<span class="settings-pill muted">{prompt.source}</span>
												<Show when={prompt.agent}>
													<span class="settings-pill mono">@{prompt.agent}</span>
												</Show>
												<Show when={prompt.hasArguments}>
													<span class="settings-pill mono">$ARGUMENTS</span>
												</Show>
												<Show when={inOpencode()}>
													<span class="settings-pill ok" title="Loaded in running opencode runtime">
														<Icon name="pass" /> opencode
													</span>
												</Show>
											</div>
											<Show when={prompt.description}>
												<p class="cust-card-desc">{prompt.description}</p>
											</Show>
											<div class="cust-card-foot">
												<span class="cust-card-path" title={prompt.path}>{prompt.relPath}</span>
												<div class="cust-card-acts">
													<Show when={prompt.scope === "workspace"}>
														<button type="button" onClick={() => void openFile(prompt.path)}>
															<Icon name="go-to-file" />
															<span>Open</span>
														</button>
													</Show>
													<button
														type="button"
														onClick={() => void openInlineEditor(prompt.path, { kind: "prompt", slug, readonly: prompt.readonly })}
													>
														<Icon name={locked() ? "eye" : "edit"} />
														<span>{locked() ? "View" : "Edit"}</span>
													</button>
													<Show when={canCopyToOther()}>
														<button
															type="button"
															title={copyTargetScope === "user" ? "Copy command to User (~/.config/opencode/commands/)" : "Copy command to Workspace (.opencode/commands/)"}
															onClick={() => void duplicateItem(prompt.path, "prompt", copyTargetScope, slug, false)}
														>
															<Icon name="copy" />
															<span>{copyTargetScope === "user" ? "To User" : "To Workspace"}</span>
														</button>
													</Show>
													<Show when={prompt.source !== "knowledge" && !locked()}>
														<button
															type="button"
															title="Duplicate prompt command"
															aria-label={`Duplicate prompt ${prompt.title}`}
															onClick={() => void duplicateItem(prompt.path, "prompt", prompt.scope, slug, true)}
														>
															<Icon name="new-file" />
														</button>
														<button type="button" title="Delete prompt" aria-label={`Delete prompt ${prompt.title}`} onClick={() => void deleteItem(prompt.path, prompt.title, prompt.scope)}>
															<Icon name="trash" />
														</button>
													</Show>
												</div>
											</div>
										</div>
									);
								}}
							</For>
						</div>
					</Show>

					{/* 5. MCP Servers */}
					<Show when={activeTab() === "mcp"}>
						<div class="settings-lock-banner" role="note">
							<Icon name="shield" />
							<span>
								<strong>Security boundary:</strong> Workspace MCP servers (<code>.ssl-studio/mcp.json</code>) are untrusted by default and never executed until you explicitly trust their exact SHA-256 fingerprint. Any change to command, args, env, or URL automatically revokes trust.
							</span>
						</div>

						<Show when={mcpForm()}>
							{(form) => (
								<form class="cust-mcp-form" onSubmit={(e) => void submitMcpForm(e)}>
									<h4>{form().editingExisting ? `Edit MCP Server: ${form().id}` : "Add MCP Server"}</h4>
									<div class="cust-mcp-grid">
										<label>
											<span>Server ID</span>
											<input
												type="text"
												required
												disabled={form().editingExisting}
												placeholder="e.g. starlims-docs"
												value={form().id}
												onInput={(e) => setMcpForm({ ...form(), id: e.currentTarget.value })}
											/>
										</label>
										<label>
											<span>Scope</span>
											<select
												disabled={form().editingExisting}
												value={form().scope}
												onChange={(e) => setMcpForm({ ...form(), scope: e.currentTarget.value as CustomizationScope })}
											>
												<option value="user">User (~/.config/ssl-studio/mcp.json)</option>
												<Show when={Boolean(state.workspace) && (form().editingExisting || !wsMcpLocked())}>
													<option value="workspace">
														{form().editingExisting && /(?:^|[/\\])\.mcp\.json$/i.test(form().sourceFile ?? "")
															? "Workspace (.mcp.json)"
															: "Workspace (.ssl-studio/mcp.json)"}
													</option>
												</Show>
											</select>
										</label>
										<label>
											<span>Transport</span>
											<select
												value={form().transport}
												onChange={(e) => setMcpForm({ ...form(), transport: e.currentTarget.value as McpTransport })}
											>
												<option value="stdio">Local stdio command</option>
												<option value="http">Remote HTTP (Streamable)</option>
												<option value="sse">Remote SSE</option>
											</select>
										</label>
									</div>
									<Show
										when={form().transport === "stdio"}
										fallback={
											<label class="cust-mcp-field">
												<span>Server URL</span>
												<input
													type="url"
													required
													placeholder="https://mcp.example.internal/mcp"
													value={form().url}
													onInput={(e) => setMcpForm({ ...form(), url: e.currentTarget.value })}
												/>
											</label>
										}
									>
										<div class="cust-mcp-grid">
											<label>
												<span>Command</span>
												<input
													type="text"
													required
													placeholder="e.g. npx, bun, python3"
													value={form().command}
													onInput={(e) => setMcpForm({ ...form(), command: e.currentTarget.value })}
												/>
											</label>
											<label>
												<span>Arguments (shell-quoted)</span>
												<input
													type="text"
													placeholder='e.g. -y @modelcontextprotocol/server-filesystem "/path with spaces"'
													value={form().argsText}
													onInput={(e) => setMcpForm({ ...form(), argsText: e.currentTarget.value })}
												/>
											</label>
										</div>
									</Show>
									<Show when={form().transport === "stdio" ? Boolean(form().env && Object.keys(form().env!).length) : Boolean(form().headers && Object.keys(form().headers!).length)}>
										<p class="settings-item-desc">
											<Icon name="info" />{" "}
											{form().transport === "stdio"
												? `Preserving ${Object.keys(form().env!).length} existing environment variable(s) from mcp.json (edit mcp.json directly to change them).`
												: `Preserving ${Object.keys(form().headers!).length} existing HTTP header(s) from mcp.json (edit mcp.json directly to change them).`}
										</p>
									</Show>
									<label class="settings-check">
										<input
											type="checkbox"
											checked={form().allowTools}
											onChange={(e) => setMcpForm({ ...form(), allowTools: e.currentTarget.checked })}
										/>
										<span>Allow agent sessions to read MCP resources &amp; invoke tools from this server (when trusted &amp; enabled)</span>
									</label>
									<div class="cust-mcp-form-acts">
										<button type="submit" class="primary">
											Save Server
										</button>
										<button type="button" onClick={closeForm}>
											Cancel
										</button>
									</div>
								</form>
							)}
						</Show>

						<div class="cust-list">
							<For
								each={mcpServers()}
								fallback={
									<p class="settings-empty">
										{loading() ? "Loading MCP servers…" : "No MCP servers configured yet. Click “Add MCP Server…” to connect local tools or documentation resources."}
									</p>
								}
							>
								{(entry) => (
									<div class={["cust-card", "cust-mcp-card", { untrusted: !entry.trusted, disabled: entry.disabled }]}>
										<div class="cust-card-head">
											<Icon name={entry.transport === "stdio" ? "terminal" : "globe"} />
											<span class="cust-card-title">{entry.id}</span>
											<span class="settings-pill mono">{entry.transport}</span>
											<span class={`settings-pill ${entry.scope === "workspace" ? "accent" : "muted"}`}>
												{entry.scope === "workspace" ? "Workspace" : "User"}
											</span>
											<Show when={entry.sourceKind === "opencode-json"}>
												<span class="settings-pill muted">opencode.json</span>
											</Show>
											<Show
												when={entry.trusted}
												fallback={
													<span class="settings-pill lock">
														<Icon name="lock" /> Trust required
													</span>
												}
											>
												<span class="settings-pill ok">
													<Icon name="shield" /> Trusted
												</span>
											</Show>
											<Show when={entry.disabled}>
												<span class="settings-pill muted">Disabled</span>
											</Show>
										</div>
										<p class="cust-card-cmd">
											{entry.transport === "stdio"
												? [entry.command, formatShellArgs(entry.args)].filter(Boolean).join(" ")
												: entry.url}
										</p>
										<Show when={!entry.trusted && entry.trustReason}>
											<p class="cust-trust-warn">{entry.trustReason}</p>
										</Show>
										<div class="cust-card-foot">
											<div class="cust-mcp-toggles">
												<label class="settings-check">
													<input
														type="checkbox"
														checked={!entry.disabled}
														disabled={Boolean(entry.readonly) || isItemLocked(entry.sourceFile, entry.scope)}
														onChange={(e) => void toggleMcpField(entry, { disabled: !e.currentTarget.checked })}
													/>
													<span>Enabled</span>
												</label>
												<label class="settings-check">
													<input
														type="checkbox"
														checked={Boolean(entry.allowTools)}
														disabled={Boolean(entry.readonly) || !entry.trusted || Boolean(entry.disabled) || isItemLocked(entry.sourceFile, entry.scope)}
														onChange={(e) => void toggleMcpField(entry, { allowTools: e.currentTarget.checked })}
													/>
													<span>Allow MCP tools</span>
												</label>
											</div>
											<div class="cust-card-acts">
												<Show when={entry.scope === "workspace"}>
													<button
														type="button"
														class={entry.trusted ? undefined : "primary"}
														onClick={() => void toggleMcpTrust(entry)}
													>
														<Icon name={entry.trusted ? "unlock" : "shield"} />
														<span>{entry.trusted ? "Revoke Trust" : "Trust Server…"}</span>
													</button>
												</Show>
												<Show when={!entry.readonly && !isItemLocked(entry.sourceFile, entry.scope)}>
													<button type="button" onClick={() => openEditMcpForm(entry)}>
														<Icon name="edit" />
														<span>Edit</span>
													</button>
													<button type="button" title="Remove MCP server" aria-label={`Remove ${entry.id}`} onClick={() => void deleteMcp(entry)}>
														<Icon name="trash" />
													</button>
												</Show>
											</div>
										</div>
									</div>
								)}
							</For>
						</div>
					</Show>
				</div>
			</div>
		</div>
	);
}

/** Full-pane Agent Customizations editor tab mounted in `App.tsx` inside `<CenterTabStrip>`. */
export function CustomizationsView() {
	return <CustomizationsWorkspace embedded={true} />;
}

/** Opens the Agent Customizations hub directly (safe for panels/agent without importing commands.ts). */
export function openCustomizationsHub(tab?: CustomizationsTab) {
	if (tab) setActiveTab(tab);
	if (snapshot(state).workspace) {
		closeComparison();
		closeReplaceableReview();
		setModalOpen(false);
		setState((s) => {
			s.centerView = "customizations";
		});
		flush();
		focusEditor();
	} else {
		setModalOpen(true);
	}
}

/** Registers `openCustomizations()` and renders a `<Modal>` fallback when no workspace is open. */
export function CustomizationsHost() {
	const titleId = createUniqueId();
	onOpenCustomizations((tab) => openCustomizationsHub(tab));
	const close = () => setModalOpen(false);
	return (
		<Show when={modalOpen() && !state.workspace}>
			<Modal class="dialog settings settings-modal" labelledBy={titleId} onClose={close}>
				<div class="settings-modal-head">
					<h2 id={titleId}>Agent Customizations</h2>
					<button type="button" class="primary" onClick={close}>
						Done
					</button>
				</div>
				<CustomizationsWorkspace embedded={false} />
			</Modal>
		</Show>
	);
}
