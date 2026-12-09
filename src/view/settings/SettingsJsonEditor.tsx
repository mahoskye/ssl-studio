// Raw JSON editor view for User (`~/.config/ssl-studio/settings.json`) and
// Workspace (`.ssl-studio/settings.json`) settings, toggled via `{}` in the
// Settings Editor header (ADR 0053).
import { createEffect, createMemo, createSignal, onCleanup, Show, snapshot, untrack } from "solid-js";
import { jsonProblem } from "../../shared/jsonCheck";
import type { SettingsScope } from "../../shared/protocol";
import { backend } from "../backend";
import { Icon } from "../Icon";
import { session } from "../lsp/session";
import { canonical, folderSettingsNonce, loadSettings, notify, onWorkspaceFullReset, openFile, setHouseIndentEverywhere, state, syncLivePreviewMode, workspaceFolders, workspaceKey, workspaceResetEpoch } from "../state";

export function useSettingsJsonState(props: {
	scope: SettingsScope;
	folderRoot?: string;
	readOnly?: boolean;
	onBeforeSave?: (scope: SettingsScope) => void;
	onSaved: (scope: SettingsScope, prevEffectiveModel?: string) => Promise<void> | void;
}) {
	const [filePath, setFilePath] = createSignal("");
	const [exists, setExists] = createSignal(false);
	const [inWorkspace, setInWorkspace] = createSignal(false);
	const [fileReadOnly, setFileReadOnly] = createSignal(false);
	const [externalChanged, setExternalChanged] = createSignal(false);
	const [originalText, setOriginalText] = createSignal("{\n}\n");
	const [draft, setDraft] = createSignal("{\n}\n");
	const [loading, setLoading] = createSignal(false);
	const [saving, setSaving] = createSignal(false);
	const [error, setError] = createSignal("");
	const [wsResetNonce, setWsResetNonce] = createSignal(0);
	let reqSeq = 0;
	let syncSeq = 0;
	let editSeq = 0;
	let inOwnSave = false;
	let pendingExternalSync = false;
	let disposed = false;
	onCleanup(
		onWorkspaceFullReset(() => {
			reqSeq++;
			syncSeq++;
			setWsResetNonce((n) => n + 1);
		}),
	);
	onCleanup(() => {
		disposed = true;
	});

	const currentScope = createMemo(() => props.scope);
	const currentFolderRoot = createMemo(() => props.folderRoot || undefined);
	let activeScopeVal: SettingsScope = untrack(currentScope);
	let activeFolderRootVal: string | undefined = untrack(currentFolderRoot);

	const effectiveReadOnly = () => Boolean(props.readOnly || fileReadOnly());

	const reload = async (scope: SettingsScope, folderRoot?: string, preserveDraftAfterEditSeq?: number) => {
		const seq = ++reqSeq;
		syncSeq++;
		pendingExternalSync = false;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		if (preserveDraftAfterEditSeq === undefined) setLoading(true);
		setError("");
		try {
			const res = await backend.settingsFile(scope, folderRoot);
			if (disposed || seq !== reqSeq) return;
			if (scope !== "user" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			setFilePath(res.path);
			setExists(res.exists);
			setInWorkspace(res.inWorkspace);
			setFileReadOnly(Boolean(res.readOnly));
			setOriginalText(res.text);
			setExternalChanged(false);
			if (preserveDraftAfterEditSeq === undefined || editSeq === preserveDraftAfterEditSeq) {
				editSeq++;
				setDraft(res.text);
			}
		} catch (e: any) {
			if (disposed || seq !== reqSeq) return;
			setError(String(e?.message ?? e));
		} finally {
			if (!disposed && seq === reqSeq && preserveDraftAfterEditSeq === undefined) {
				setLoading(false);
				if (pendingExternalSync) {
					pendingExternalSync = false;
					void syncFromExternal();
				}
			}
		}
	};

	const syncFromExternal = async () => {
		if (inOwnSave || disposed) return;
		if (untrack(loading)) {
			pendingExternalSync = true;
			return;
		}
		const scope = activeScopeVal;
		const folderRoot = activeFolderRootVal;
		const myReloadSeq = reqSeq;
		const mySyncSeq = ++syncSeq;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		const snapEditSeq = editSeq;
		try {
			const res = await backend.settingsFile(scope, folderRoot);
			if (disposed || inOwnSave || myReloadSeq !== reqSeq || mySyncSeq !== syncSeq) return;
			if (scope !== "user" && (workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey)) return;
			if (activeScopeVal !== scope || activeFolderRootVal !== folderRoot) return;
			setFilePath(res.path);
			setExists(res.exists);
			setInWorkspace(res.inWorkspace);
			setFileReadOnly(Boolean(res.readOnly));
			if (res.text === untrack(originalText)) return;
			const isClean = untrack(draft) === untrack(originalText) && editSeq === snapEditSeq;
			if (isClean) {
				setOriginalText(res.text);
				editSeq++;
				setDraft(res.text);
				setExternalChanged(false);
			} else {
				setExternalChanged(true);
			}
		} catch {
			// Ignore transient external sync errors; explicit reload/save surfaces errors.
		}
	};

	createEffect(
		() => [currentScope(), currentFolderRoot() ?? "", state.workspace?.root ?? "", state.workspace?.workspaceFile ?? "", wsResetNonce()] as const,
		([scope, folderRoot]) => {
			activeScopeVal = scope;
			activeFolderRootVal = folderRoot || undefined;
			void reload(scope, folderRoot || undefined);
		},
	);

	// Live-sync clean JSON drafts (or flag dirty ones) ONLY when external settings change — never on scope/folder switches (N-1).
	const externalSyncKey = createMemo(() => `${JSON.stringify({ ...state.settings, layout: undefined })}|${folderSettingsNonce()}`);
	createEffect(
		() => externalSyncKey(),
		() => {
			void syncFromExternal();
		},
		{ defer: true },
	);

	const dirty = createMemo(() => draft() !== originalText());

	const liveProblem = createMemo(() => {
		const text = draft();
		if (!text.trim()) return "";
		try {
			const parsed: unknown = JSON.parse(text);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				return "Root value must be a JSON object ({ ... }).";
			}
			return "";
		} catch (e: any) {
			const found = jsonProblem(text);
			if (!found) return String(e?.message ?? e);
			const before = text.slice(0, found.offset);
			const line = before.split("\n").length;
			const col = found.offset - (before.lastIndexOf("\n") + 1) + 1;
			return `Line ${line}, column ${col}: ${found.message}`;
		}
	});

	const formatJson = () => {
		if (effectiveReadOnly() || liveProblem()) return;
		try {
			const parsed = JSON.parse(draft().trim() ? draft() : "{}");
			editSeq++;
			setDraft(JSON.stringify(parsed, null, 2) + "\n");
		} catch {
			// Guarded by liveProblem.
		}
	};

	const updateDraft = (text: string) => {
		if (effectiveReadOnly()) return;
		editSeq++;
		setDraft(text);
	};

	const revertDraft = () => {
		if (untrack(externalChanged)) {
			void reload(activeScopeVal, activeFolderRootVal);
			return;
		}
		editSeq++;
		setDraft(originalText());
		setExternalChanged(false);
	};

	const saveJson = async () => {
		if (effectiveReadOnly() || saving() || liveProblem()) return;
		const savedScope = props.scope;
		const savedFolderRoot = activeFolderRootVal;
		const startEpoch = workspaceResetEpoch();
		const savedWsKey = workspaceKey(snapshot(state).workspace);
		const myEditSeq = editSeq;
		const prevEffectiveModel = snapshot(state).settings.agentModel;
		const prevLivePreview = snapshot(state).settings.livePreview !== false;
		const textToSave = draft();
		const isSameWsScope = () => {
			if (savedScope === "user") return true;
			const liveWs = snapshot(state).workspace;
			if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== savedWsKey) return false;
			if (savedScope === "folder" && savedFolderRoot) {
				return workspaceFolders(liveWs).some((f) => canonical(f.path) === canonical(savedFolderRoot));
			}
			return true;
		};
		const isStillShowing = () =>
			!disposed &&
			activeScopeVal === savedScope &&
			(savedScope !== "folder" || activeFolderRootVal === savedFolderRoot) &&
			isSameWsScope();
		inOwnSave = true;
		setSaving(true);
		setError("");
		const scopeLabel = savedScope === "folder" ? "Folder" : savedScope === "workspace" ? "Workspace" : "User";
		try {
			props.onBeforeSave?.(savedScope);
			const res = await backend.saveSettingsFile(savedScope, textToSave, savedFolderRoot);
			if (!isSameWsScope()) return;
			await loadSettings();
			if (!isSameWsScope()) return;
			const nextLivePreview = snapshot(state).settings.livePreview !== false;
			if (nextLivePreview !== prevLivePreview) syncLivePreviewMode(nextLivePreview);
			if (savedScope === "folder" || savedScope === "workspace") {
				if (snapshot(state).lsp.state === "running") session.configure();
				setHouseIndentEverywhere();
			}
			if (isStillShowing()) {
				await reload(savedScope, savedFolderRoot, myEditSeq);
			}
			if (!isSameWsScope()) return;
			await props.onSaved(savedScope, prevEffectiveModel);
			if (!isSameWsScope()) return;
			if (res.strippedUserOnly.length) {
				notify(
					`Saved ${scopeLabel.toLowerCase()} settings. Ignored user-only security keys: ${res.strippedUserOnly.join(", ")}.`,
				);
			} else {
				notify(`Saved ${scopeLabel} settings.json.`);
			}
		} catch (e: any) {
			if (!isSameWsScope()) return;
			if (isStillShowing()) setError(String(e?.message ?? e));
			else notify(`Failed to save ${scopeLabel} settings.json: ${e?.message ?? e}`, "error");
		} finally {
			inOwnSave = false;
			if (!disposed) setSaving(false);
		}
	};

	return {
		filePath,
		exists,
		inWorkspace,
		effectiveReadOnly,
		externalChanged,
		originalText,
		draft,
		loading,
		saving,
		error,
		dirty,
		liveProblem,
		reload,
		formatJson,
		updateDraft,
		revertDraft,
		saveJson,
	};
}

export function SettingsJsonEditor(props: {
	scope: SettingsScope;
	folderRoot?: string;
	readOnly?: boolean;
	onBeforeSave?: (scope: SettingsScope) => void;
	onSaved: (scope: SettingsScope, prevEffectiveModel?: string) => Promise<void> | void;
	onSwitchToUi: () => void;
}) {
	const {
		filePath,
		exists,
		inWorkspace,
		effectiveReadOnly,
		externalChanged,
		draft,
		loading,
		saving,
		error,
		dirty,
		liveProblem,
		reload,
		formatJson,
		updateDraft,
		revertDraft,
		saveJson,
	} = useSettingsJsonState(props);

	const openInMonaco = () => {
		const path = filePath();
		if (!path || !inWorkspace()) return;
		void openFile(path);
	};

	return (
		<div class="settings-json-view">
			<div class="settings-json-bar">
				<div class="settings-json-meta">
					<Icon name="json" />
					<span class="settings-json-path" title={filePath()}>
						{filePath() || (props.scope !== "user" ? ".ssl-studio/settings.json" : "settings.json")}
					</span>
					<Show when={effectiveReadOnly()}>
						<span class="settings-pill lock">
							<Icon name="lock" />
							<span>Read-only</span>
						</span>
					</Show>
					<Show when={!exists() && !effectiveReadOnly()}>
						<span class="settings-pill muted">New file on save</span>
					</Show>
					<Show when={dirty()}>
						<span class="settings-pill accent">Modified</span>
					</Show>
				</div>
				<div class="settings-json-acts">
					<button type="button" disabled={effectiveReadOnly() || Boolean(liveProblem()) || loading()} onClick={formatJson}>
						Format
					</button>
					<button type="button" disabled={effectiveReadOnly() || !dirty() || loading()} onClick={revertDraft}>
						Revert
					</button>
					<Show when={inWorkspace() && exists()}>
						<button type="button" title="Open settings file in Monaco" onClick={openInMonaco}>
							<Icon name="go-to-file" />
							<span>Open File</span>
						</button>
					</Show>
					<button
						type="button"
						class="primary"
						disabled={effectiveReadOnly() || saving() || loading() || Boolean(liveProblem()) || !dirty()}
						onClick={() => void saveJson()}
					>
						{saving() ? "Saving…" : "Save JSON"}
					</button>
				</div>
			</div>

			<Show when={externalChanged()}>
				<div class="panel-ro-banner settings-ro-banner" role="status">
					<Icon name="info" />
					<span>This settings file changed outside the JSON editor. Reload to pick up the latest values before saving.</span>
					<button type="button" class="link" onClick={() => void reload(props.scope, props.folderRoot)}>
						Reload from disk
					</button>
				</div>
			</Show>

			<Show when={props.scope !== "user"}>
				<p class="settings-json-note">
					<Icon name="lock" />
					<span>
						Security keys (<code>lspPath</code>, <code>agentServerUrl</code>, <code>agentServerConfig</code>,{" "}
						<code>agentOwnModels</code>, <code>agentModel</code>, <code>debugServerUrl</code>,{" "}
						<code>debugServerAuthMode</code>, <code>debugAdapterCommand</code>, <code>debugAdapterArgs</code>,{" "}
						<code>debugDefaultBackend</code>, and keybindings) are ignored in Workspace and Folder settings and must be set in{" "}
						<strong>User</strong> settings.
					</span>
				</p>
			</Show>

			<Show when={liveProblem() || error()}>
				<p class="settings-note" role="alert">
					{liveProblem() || error()}
				</p>
			</Show>

			<textarea
				class="settings-json-editor"
				aria-label={`${props.scope === "folder" ? "Folder" : props.scope === "workspace" ? "Workspace" : "User"} settings.json`}
				spellcheck="false"
				readonly={effectiveReadOnly()}
				disabled={loading()}
				value={draft()}
				onInput={(e) => {
					updateDraft(e.currentTarget.value);
				}}
				onKeyDown={(e) => {
					if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
						e.preventDefault();
						void saveJson();
					}
				}}
			/>

			<div class="settings-json-foot">
				<span>Press Ctrl+S to save.</span>
				<button type="button" class="link" onClick={props.onSwitchToUi}>
					Back to Settings UI
				</button>
			</div>
		</div>
	);
}
