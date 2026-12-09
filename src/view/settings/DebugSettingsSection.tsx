// Debugger & Data Source Runner settings section inside the VS Code-style Settings Editor (ADR 0053 & ADR 0055):
// exposes debugDefaultBackend, debugServerUrl, debugServerAuthMode, debugAdapterCommand, and debugAdapterArgs
// with strict User-only security lock guidance and live connection testing.
import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import {
	validateDebugServerUrl,
	type DebugBackendKind,
	type DebugServerAuthMode,
} from "../../shared/debugProtocol";
import type { Settings, SettingsScope } from "../../shared/protocol";
import {
	isSettingDefinedInScope,
	SETTINGS_SCHEMA_MAP,
	type SettingsLayers,
} from "../../shared/settingsSchema";
import { clearSessionAuthSecret, debug, hasSessionAuthSecret, testDebugHealth } from "../debug/store";
import { Icon } from "../Icon";
import { notify, state } from "../state";

function DebugFieldInput(props: {
	id: string;
	placeholder: string;
	value: string;
	disabled?: boolean;
	onDraftChange?: (value: string) => void;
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
			props.onDraftChange?.(v);
		},
	);
	const commit = async () => {
		const mySeq = ++editSeq;
		const val = untrack(draft);
		await props.onCommit(val);
		if (!disposed && mySeq === editSeq) {
			const reverted = untrack(() => props.value);
			setDraft(reverted);
			props.onDraftChange?.(reverted);
		}
	};
	return (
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
				const next = e.currentTarget.value;
				setDraft(next);
				props.onDraftChange?.(next);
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
	);
}

export function isDebugSettingsScopeLocked(scope: SettingsScope): boolean {
	return scope !== "user";
}

export function parseDebugAdapterArgsInput(raw: string): string[] | null {
	const list = raw
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	return list.length ? list : null;
}

export async function commitDebugServerUrlSetting(
	raw: string,
	prevSaved: string | undefined,
	onSaveUser: (key: "debugServerUrl", value: string | null) => Promise<boolean>,
): Promise<boolean> {
	const trimmed = raw.trim();
	const prev = (prevSaved ?? "").trim();
	if (!trimmed) {
		const ok = await onSaveUser("debugServerUrl", null);
		if (ok && prev) clearSessionAuthSecret();
		return ok;
	}
	try {
		const clean = validateDebugServerUrl(trimmed);
		const ok = await onSaveUser("debugServerUrl", clean);
		if (ok && clean !== prev) clearSessionAuthSecret();
		return ok;
	} catch (e: any) {
		notify(String(e?.message ?? e), "error");
		return false;
	}
}

export async function commitDebugAuthModeSetting(
	mode: DebugServerAuthMode,
	onSaveUser: (key: "debugServerAuthMode", value: DebugServerAuthMode | null) => Promise<boolean>,
): Promise<boolean> {
	const ok = await onSaveUser("debugServerAuthMode", mode === "none" ? null : mode);
	if (ok) clearSessionAuthSecret();
	return ok;
}

export function DebugSettingsSection(props: {
	scope: SettingsScope;
	layers: SettingsLayers;
	visibleKeys: ReadonlySet<keyof Settings>;
	onSaveUser: <K extends keyof Settings>(key: K, value: Settings[K] | null) => Promise<boolean>;
	onSwitchToUser: () => void;
}) {
	const lockedInWorkspace = () => props.scope !== "user" && isDebugSettingsScopeLocked(props.scope);
	const meta = (key: keyof Settings) => SETTINGS_SCHEMA_MAP.get(key)!;
	const isMod = (key: keyof Settings) => isSettingDefinedInScope(key, props.layers, "user");
	const argsText = () => (state.settings.debugAdapterArgs ?? []).join(", ");

	const [urlDraft, setUrlDraft] = createSignal(untrack(() => state.settings.debugServerUrl ?? ""));
	const [cmdDraft, setCmdDraft] = createSignal(untrack(() => state.settings.debugAdapterCommand ?? ""));
	let pendingUrlCommit: { raw: string; promise: Promise<boolean> } | null = null;
	let pendingCmdCommit: { raw: string; promise: Promise<boolean> } | null = null;

	const commitServerUrl = (raw: string): Promise<boolean> => {
		if (pendingUrlCommit && pendingUrlCommit.raw === raw) return pendingUrlCommit.promise;
		const promise = commitDebugServerUrlSetting(raw, state.settings.debugServerUrl, props.onSaveUser);
		const entry = { raw, promise };
		pendingUrlCommit = entry;
		void promise.finally(() => {
			if (pendingUrlCommit === entry) pendingUrlCommit = null;
		});
		return promise;
	};

	const commitAdapterCmd = (raw: string): Promise<boolean> => {
		if (pendingCmdCommit && pendingCmdCommit.raw === raw) return pendingCmdCommit.promise;
		const promise = props.onSaveUser("debugAdapterCommand", raw.trim() || null);
		const entry = { raw, promise };
		pendingCmdCommit = entry;
		void promise.finally(() => {
			if (pendingCmdCommit === entry) pendingCmdCommit = null;
		});
		return promise;
	};

	const [testingAction, setTestingAction] = createSignal(false);

	const handleTestBridge = async () => {
		if (testingAction() || debug.checkingHealth) return;
		setTestingAction(true);
		try {
			if (pendingUrlCommit) {
				const ok = await pendingUrlCommit.promise;
				if (!ok) return;
			}
			const draftVal = urlDraft().trim();
			const savedVal = (state.settings.debugServerUrl ?? "").trim();
			if (draftVal !== savedVal) {
				const saved = await commitServerUrl(draftVal);
				if (!saved) return;
			}
			await testDebugHealth("starlims-http");
		} finally {
			setTestingAction(false);
		}
	};

	const handleCheckAdapter = async () => {
		if (testingAction() || debug.checkingHealth) return;
		setTestingAction(true);
		try {
			if (pendingCmdCommit) {
				const ok = await pendingCmdCommit.promise;
				if (!ok) return;
			}
			const draftVal = cmdDraft().trim();
			const savedVal = (state.settings.debugAdapterCommand ?? "").trim();
			if (draftVal !== savedVal) {
				const saved = await commitAdapterCmd(draftVal);
				if (!saved) return;
			}
			await testDebugHealth("dap-stdio");
		} finally {
			setTestingAction(false);
		}
	};

	return (
		<div class="settings-subsection">
			<Show when={lockedInWorkspace()}>
				<div class="settings-lock-banner" role="note">
					<Icon name="lock" />
					<span>
						Debugger bridge URLs, auth modes, and external DAP executables are security-sensitive and can only be edited in{" "}
						<strong>User</strong> settings.
					</span>
					<button type="button" onClick={props.onSwitchToUser}>
						Switch to User
					</button>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("debugDefaultBackend")}>
				<div class={["settings-item", { modified: isMod("debugDefaultBackend") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Debugger &amp; Runner</span>
						<label class="settings-item-title" for="set-debug-backend">{meta("debugDefaultBackend").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("debugDefaultBackend")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset Default debug backend"
								aria-label="Reset Default debug backend"
								onClick={() => void props.onSaveUser("debugDefaultBackend", null)}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("debugDefaultBackend").description}</p>
					<div class="settings-item-control">
						<select
							id="set-debug-backend"
							disabled={lockedInWorkspace()}
							value={state.settings.debugDefaultBackend ?? ""}
							onChange={(e) => {
								const el = e.currentTarget;
								const v = el.value as DebugBackendKind | "";
								void props.onSaveUser("debugDefaultBackend", v || null).then((ok) => {
									if (!ok) el.value = state.settings.debugDefaultBackend ?? "";
								});
							}}
						>
							<option value="">Auto (SQL fixture for SQL .ds, else Dev Bridge)</option>
							<option value="starlims-http">STARLIMS Dev Bridge (Primary)</option>
							<option value="local-sql">Local SQL Fixture (Built-in)</option>
							<option value="dap-stdio">Offline DAP Adapter (Backup)</option>
						</select>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("debugServerUrl")}>
				<div class={["settings-item", { modified: isMod("debugServerUrl") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Debugger &amp; Runner</span>
						<label class="settings-item-title" for="set-debug-server-url">{meta("debugServerUrl").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("debugServerUrl")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset STARLIMS Dev bridge URL"
								aria-label="Reset STARLIMS Dev bridge URL"
								onClick={() => {
									void props.onSaveUser("debugServerUrl", null).then((ok) => {
										if (ok) clearSessionAuthSecret();
									});
								}}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">
						{meta("debugServerUrl").description}. Production servers reporting <code>production: true</code> are automatically refused.
					</p>
					<div class="settings-item-control wide debug-setting-row">
						<DebugFieldInput
							id="set-debug-server-url"
							disabled={lockedInWorkspace()}
							placeholder="https://dev-lims.internal/ssl-bridge or http://127.0.0.1:8787"
							value={state.settings.debugServerUrl ?? ""}
							onDraftChange={setUrlDraft}
							onCommit={commitServerUrl}
						/>
						<button
							type="button"
							disabled={testingAction() || debug.checkingHealth || !urlDraft().trim()}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => void handleTestBridge()}
						>
							{testingAction() || debug.checkingHealth ? "Checking…" : "Test Connection"}
						</button>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("debugServerAuthMode")}>
				<div class={["settings-item", { modified: isMod("debugServerAuthMode") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Debugger &amp; Runner</span>
						<label class="settings-item-title" for="set-debug-auth-mode">{meta("debugServerAuthMode").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("debugServerAuthMode")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset STARLIMS bridge auth mode"
								aria-label="Reset STARLIMS bridge auth mode"
								onClick={() => {
									void props.onSaveUser("debugServerAuthMode", null).then((ok) => {
										if (ok) clearSessionAuthSecret();
									});
								}}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">
						{meta("debugServerAuthMode").description}. Tokens and passwords are prompted at runtime and never written to disk.
					</p>
					<div class="settings-item-control debug-setting-row">
						<select
							id="set-debug-auth-mode"
							disabled={lockedInWorkspace()}
							value={state.settings.debugServerAuthMode ?? "none"}
							onChange={(e) => {
								const el = e.currentTarget;
								const v = el.value as DebugServerAuthMode;
								void commitDebugAuthModeSetting(v, props.onSaveUser).then((ok) => {
									if (!ok) el.value = state.settings.debugServerAuthMode ?? "none";
								});
							}}
						>
							<option value="none">None (local authenticated proxy)</option>
							<option value="bearer">Bearer token (Authorization: Bearer)</option>
							<option value="basic">Basic auth (username:password)</option>
							<option value="header">Custom token (X-SSL-Studio-Token)</option>
						</select>
						<Show when={hasSessionAuthSecret()}>
							<button
								type="button"
								onClick={() => {
									clearSessionAuthSecret();
									notify("Cleared in-memory STARLIMS bridge credentials.");
								}}
							>
								Clear Session Token
							</button>
						</Show>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("debugAdapterCommand")}>
				<div class={["settings-item", { modified: isMod("debugAdapterCommand") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Debugger &amp; Runner</span>
						<label class="settings-item-title" for="set-debug-adapter-cmd">{meta("debugAdapterCommand").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("debugAdapterCommand")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset Offline DAP adapter command"
								aria-label="Reset Offline DAP adapter command"
								onClick={() => void props.onSaveUser("debugAdapterCommand", null)}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("debugAdapterCommand").description}</p>
					<div class="settings-item-control wide debug-setting-row">
						<DebugFieldInput
							id="set-debug-adapter-cmd"
							disabled={lockedInWorkspace()}
							placeholder="e.g. starlims-ssl-dap"
							value={state.settings.debugAdapterCommand ?? ""}
							onDraftChange={setCmdDraft}
							onCommit={commitAdapterCmd}
						/>
						<button
							type="button"
							disabled={testingAction() || debug.checkingHealth || !cmdDraft().trim()}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => void handleCheckAdapter()}
						>
							Check Adapter
						</button>
					</div>
				</div>
			</Show>

			<Show when={props.visibleKeys.has("debugAdapterArgs")}>
				<div class={["settings-item", { modified: isMod("debugAdapterArgs") && !lockedInWorkspace(), locked: lockedInWorkspace() }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">Debugger &amp; Runner</span>
						<label class="settings-item-title" for="set-debug-adapter-args">{meta("debugAdapterArgs").label}</label>
						<Show when={lockedInWorkspace()}>
							<span class="settings-pill lock"><Icon name="lock" /> User only</span>
						</Show>
						<Show when={!lockedInWorkspace() && isMod("debugAdapterArgs")}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset Offline DAP adapter arguments"
								aria-label="Reset Offline DAP adapter arguments"
								onClick={() => void props.onSaveUser("debugAdapterArgs", null)}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">{meta("debugAdapterArgs").description}</p>
					<div class="settings-item-control wide">
						<DebugFieldInput
							id="set-debug-adapter-args"
							disabled={lockedInWorkspace()}
							placeholder="Comma-separated args, e.g. dap, --stdio"
							value={argsText()}
							onCommit={(raw) => props.onSaveUser("debugAdapterArgs", parseDebugAdapterArgsInput(raw))}
						/>
					</div>
				</div>
			</Show>
		</div>
	);
}
