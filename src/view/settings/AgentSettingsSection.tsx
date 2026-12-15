// Agent & AI settings section inside the VS Code-style Settings Editor (ADR 0053):
// exposes agentModel, agentOwnModels, agentServerUrl, and agentServerConfig with
// clear User-only security lock guidance plus direct entry points to Agent Customizations & MCP.
import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import { validateAgentServerUrl } from "../../shared/agentCustomizations";
import { isLocalModelRef, parseModelRef } from "../../shared/agentModels";
import type { OpencodeServiceStatus, Settings, SettingsScope } from "../../shared/protocol";
import {
	isSettingDefinedInScope,
	SETTINGS_SCHEMA_MAP,
	type SettingsLayers,
} from "../../shared/settingsSchema";
import { resetChatSession } from "../agent/store";
import { backend } from "../backend";
import { openCustomizations } from "../commands";
import { choose } from "../dialogs";
import { Icon } from "../Icon";
import { notify, state } from "../state";

function FieldInput(props: {
	id: string;
	placeholder: string;
	value: string;
	disabled?: boolean;
	multiline?: boolean;
	onCommit: (value: string) => Promise<boolean>;
}) {
	const [draft, setDraft] = createSignal(untrack(() => props.value));
	let editSeq = 0;
	let disposed = false;
	onCleanup(() => {
		disposed = true;
	});
	createEffect(
		() => props.value,
		(v) => {
			editSeq++;
			setDraft(v);
		},
	);
	const commit = async () => {
		const mySeq = ++editSeq;
		const val = untrack(draft);
		await props.onCommit(val);
		// Snap back to the canonical persisted value (e.g. trimmed or normalized URL) only if the user hasn't typed again meanwhile.
		if (!disposed && mySeq === editSeq) setDraft(untrack(() => props.value));
	};
	return (
		<Show
			when={props.multiline}
			fallback={
				<input
					id={props.id}
					type="text"
					autocomplete="off"
					spellcheck="false"
					disabled={props.disabled}
					placeholder={props.placeholder}
					value={draft()}
					onInput={(e) => {
						editSeq++;
						setDraft(e.currentTarget.value);
					}}
					onChange={() => void commit()}
					onKeyDown={(e) => {
						if (e.isComposing || e.keyCode === 229) return;
						if (e.key === "Enter") {
							e.preventDefault();
							e.currentTarget.blur();
						}
					}}
				/>
			}
		>
			<textarea
				id={props.id}
				class="settings-agent-json"
				rows={4}
				spellcheck="false"
				disabled={props.disabled}
				placeholder={props.placeholder}
				value={draft()}
				onInput={(e) => {
					editSeq++;
					setDraft(e.currentTarget.value);
				}}
				onChange={() => void commit()}
			/>
		</Show>
	);
}

export function AgentSettingsSection(props: {
	scope: SettingsScope;
	layers: SettingsLayers;
	visibleKeys: ReadonlySet<keyof Settings>;
	onSaveUser: <K extends keyof Settings>(key: K, value: Settings[K] | null) => Promise<boolean>;
	onSwitchToUser: () => void;
}) {
	const lockedInWorkspace = () => props.scope !== "user";
	const meta = (key: keyof Settings) => SETTINGS_SCHEMA_MAP.get(key)!;
	const isMod = (key: keyof Settings) => isSettingDefinedInScope(key, props.layers, "user");

	const ownModelsText = () => (state.settings.agentOwnModels ?? []).join(", ");
	const [serviceInfo, setServiceInfo] = createSignal<OpencodeServiceStatus | null>(null);
	let sectionDisposed = false;
	onCleanup(() => {
		sectionDisposed = true;
	});
	const refreshServiceStatus = () => {
		void backend
			.agent("serviceStatus", [])
			.then((res) => {
				if (!sectionDisposed && res && typeof res === "object") {
					setServiceInfo(res as OpencodeServiceStatus);
				}
			})
			.catch(() => {
				if (!sectionDisposed) setServiceInfo({ available: false });
			});
	};
	createEffect(
		() => props.visibleKeys.has("agentUseBackgroundService"),
		(vis) => {
			if (vis) refreshServiceStatus();
		},
	);

	return (
		<div class="settings-subsection">
			<div class="settings-callout-cards">
				<div class="settings-callout-card">
					<div class="settings-callout-main">
						<Icon name="sparkle" />
						<div>
							<strong>Agent Customizations</strong>
							<p>Browse and author Instructions (<code>AGENTS.md</code>, rules), Skills (<code>SKILL.md</code>), Custom Agents, and Prompt Files.</p>
						</div>
					</div>
					<button type="button" onClick={() => openCustomizations("skills")}>
						Configure…
					</button>
				</div>
				<div class="settings-callout-card">
					<div class="settings-callout-main">
						<Icon name="plug" />
						<div>
							<strong>MCP Servers</strong>
							<p>Manage local <code>stdio</code> and remote MCP servers in <code>mcp.json</code> with explicit workspace trust checks.</p>
						</div>
					</div>
					<button type="button" onClick={() => openCustomizations("mcp")}>
						Manage MCP…
					</button>
				</div>
			</div>

			<Show when={lockedInWorkspace()}>
				<div class="settings-lock-banner" role="note">
					<Icon name="lock" />
					<span>
						Agent server URLs, billing trust, and default model overrides are <strong>User-only</strong> for security and cannot be changed in Workspace or Folder settings.
					</span>
					<button type="button" class="link" onClick={props.onSwitchToUser}>
						Switch to User settings
					</button>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("agentModel")}>
				<div class={["settings-item", { modified: isMod("agentModel") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Agent &amp; AI</span>
						<label class="settings-item-title" for="set-agent-model">{meta("agentModel").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("agentModel")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset Default agent model"
								onClick={() => {
									void props.onSaveUser("agentModel", null).then((ok) => {
										if (ok) resetChatSession();
									});
								}}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("agentModel").description}</p>
					<div class="settings-item-control wide">
						<FieldInput
							id="set-agent-model"
							disabled={lockedInWorkspace()}
							placeholder="e.g. ollama/qwen2.5-coder:32b"
							value={state.settings.agentModel ?? ""}
							onCommit={async (raw) => {
								const trimmed = raw.trim();
								if (!trimmed) {
									const saved = await props.onSaveUser("agentModel", null);
									if (saved) resetChatSession();
									return saved;
								}
								const parsed = parseModelRef(trimmed);
								if (!parsed) {
									notify(`Invalid model "${trimmed}". Expected "provider/model" (for example, ollama/qwen2.5-coder:32b).`, "error");
									return false;
								}
								if (!isLocalModelRef(trimmed, state.settings.agentOwnModels)) {
									const ok = await choose(
										`${parsed.providerID}/${parsed.id} is not a local model and may incur provider charges. Set it as your default Agent model?`,
										["Use paid model"],
									);
									if (!ok) return false;
								}
								const saved = await props.onSaveUser("agentModel", `${parsed.providerID}/${parsed.id}`);
								if (saved) resetChatSession();
								return saved;
							}}
						/>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("agentReasoningVariant")}>
				<div class={["settings-item", { modified: isMod("agentReasoningVariant") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Agent &amp; AI</span>
						<label class="settings-item-title" for="set-agent-reasoning-variant">{meta("agentReasoningVariant").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("agentReasoningVariant")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset Reasoning variant"
								onClick={() => {
									void props.onSaveUser("agentReasoningVariant", null).then((ok) => {
										if (ok) resetChatSession();
									});
								}}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("agentReasoningVariant").description}</p>
					<div class="settings-item-control wide">
						<FieldInput
							id="set-agent-reasoning-variant"
							disabled={lockedInWorkspace()}
							placeholder="Leave empty for model default (e.g. off, low, medium, high, thinking)"
							value={state.settings.agentReasoningVariant ?? ""}
							onCommit={async (raw) => {
								const trimmed = raw.trim();
								const saved = await props.onSaveUser("agentReasoningVariant", trimmed || null);
								if (saved) resetChatSession();
								return saved;
							}}
						/>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("agentOwnModels")}>
				<div class={["settings-item", { modified: isMod("agentOwnModels") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Agent &amp; AI</span>
						<label class="settings-item-title" for="set-agent-own-models">{meta("agentOwnModels").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("agentOwnModels")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset Self-hosted models"
								onClick={() => void props.onSaveUser("agentOwnModels", null)}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("agentOwnModels").description}</p>
					<div class="settings-item-control wide">
						<FieldInput
							id="set-agent-own-models"
							disabled={lockedInWorkspace()}
							placeholder="e.g. vllm/qwen3-coder, litellm/internal-ssl"
							value={ownModelsText()}
							onCommit={(raw) => {
								const list = raw
									.split(",")
									.map((item) => item.trim())
									.filter(Boolean);
								return props.onSaveUser("agentOwnModels", list.length ? list : null);
							}}
						/>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("agentUseBackgroundService")}>
				<div class={["settings-item", { modified: isMod("agentUseBackgroundService") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Agent &amp; AI</span>
						<label class="settings-item-title" for="set-agent-bg-service">{meta("agentUseBackgroundService").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={serviceInfo()?.available}>
							<span class="settings-pill ok">
								<Icon name="pass" /> Running{serviceInfo()?.version ? ` v${serviceInfo()!.version}` : ""}
							</span>
						</Show>
						<Show when={serviceInfo() !== null && !serviceInfo()?.available}>
							<span class="settings-pill muted">Not running</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("agentUseBackgroundService")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset local background service preference"
								onClick={() => {
									void props.onSaveUser("agentUseBackgroundService", null).then((ok) => {
										if (ok) resetChatSession();
									});
								}}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("agentUseBackgroundService").description}</p>
					<div class="settings-item-control">
						<label class="settings-check">
							<input
								id="set-agent-bg-service"
								type="checkbox"
								disabled={lockedInWorkspace() || Boolean(state.settings.agentServerUrl?.trim())}
								checked={Boolean(state.settings.agentUseBackgroundService)}
								onChange={(e) => {
									const next = e.currentTarget.checked;
									void props.onSaveUser("agentUseBackgroundService", next ? true : null).then((ok) => {
										if (ok) resetChatSession();
									});
								}}
							/>
							<span>
								{state.settings.agentServerUrl?.trim()
									? "Disabled while an External opencode server URL is set"
									: "Attach to local opencode background service instead of private server"}
							</span>
						</label>
						<button type="button" class="settings-icon-action" title="Check local opencode service" onClick={refreshServiceStatus}>
							<Icon name="refresh" />
							<span>Check</span>
						</button>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("agentServerUrl")}>
				<div class={["settings-item", { modified: isMod("agentServerUrl") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Agent &amp; AI</span>
						<label class="settings-item-title" for="set-agent-server-url">{meta("agentServerUrl").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("agentServerUrl")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset External opencode server URL"
								onClick={() => void props.onSaveUser("agentServerUrl", null)}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("agentServerUrl").description}</p>
					<div class="settings-item-control wide">
						<FieldInput
							id="set-agent-server-url"
							disabled={lockedInWorkspace()}
							placeholder="Leave empty to run private opencode server"
							value={state.settings.agentServerUrl ?? ""}
							onCommit={async (raw) => {
								const trimmed = raw.trim();
								if (!trimmed) return props.onSaveUser("agentServerUrl", null);
								try {
									const clean = validateAgentServerUrl(trimmed, false);
									return props.onSaveUser("agentServerUrl", clean);
								} catch (e: any) {
									notify(String(e?.message ?? e), "error");
									return false;
								}
							}}
						/>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("agentServerConfig")}>
				<div class={["settings-item", { modified: isMod("agentServerConfig") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Agent &amp; AI</span>
						<label class="settings-item-title" for="set-agent-server-cfg">{meta("agentServerConfig").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("agentServerConfig")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset Private opencode JSON config"
								onClick={() => void props.onSaveUser("agentServerConfig", null)}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("agentServerConfig").description}</p>
					<div class="settings-item-control wide">
						<FieldInput
							id="set-agent-server-cfg"
							multiline
							disabled={lockedInWorkspace()}
							placeholder='{ "provider": { ... } }'
							value={state.settings.agentServerConfig ?? ""}
							onCommit={async (raw) => {
								const trimmed = raw.trim();
								if (trimmed) {
									try {
										const parsed = JSON.parse(trimmed);
										if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
											notify("Private opencode config must be a JSON object.", "error");
											return false;
										}
									} catch (e: any) {
										notify(`Invalid JSON for opencode config: ${String(e?.message ?? e)}`, "error");
										return false;
									}
								}
								return props.onSaveUser("agentServerConfig", trimmed || null);
							}}
						/>
					</div>
				</div>
			</Show>
		</div>
	);
}
