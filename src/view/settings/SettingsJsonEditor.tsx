// Raw JSON editor view for User (`~/.config/ssl-studio/settings.json`) and
// Workspace (`.ssl-studio/settings.json`) settings, toggled via `{}` in the
// Settings Editor header (ADR 0053).
import { createEffect, createMemo, createSignal, onCleanup, Show, snapshot } from "solid-js";
import { jsonProblem } from "../../shared/jsonCheck";
import type { SettingsScope } from "../../shared/protocol";
import { backend } from "../backend";
import { Icon } from "../Icon";
import { loadSettings, notify, openFile, state, syncLivePreviewMode } from "../state";

export function SettingsJsonEditor(props: {
	scope: SettingsScope;
	folderRoot?: string;
	readOnly?: boolean;
	onBeforeSave?: (scope: SettingsScope) => void;
	onSaved: (scope: SettingsScope, prevEffectiveModel?: string) => Promise<void> | void;
	onSwitchToUi: () => void;
}) {
	const [filePath, setFilePath] = createSignal("");
	const [exists, setExists] = createSignal(false);
	const [inWorkspace, setInWorkspace] = createSignal(false);
	const [originalText, setOriginalText] = createSignal("{\n}\n");
	const [draft, setDraft] = createSignal("{\n}\n");
	const [loading, setLoading] = createSignal(false);
	const [saving, setSaving] = createSignal(false);
	const [error, setError] = createSignal("");
	let reqSeq = 0;
	let editSeq = 0;
	let disposed = false;
	onCleanup(() => {
		disposed = true;
	});

	const reload = async (scope: SettingsScope, folderRoot?: string, preserveDraftAfterEditSeq?: number) => {
		const seq = ++reqSeq;
		if (preserveDraftAfterEditSeq === undefined) setLoading(true);
		setError("");
		try {
			const res = await backend.settingsFile(scope, folderRoot);
			if (disposed || seq !== reqSeq) return;
			setFilePath(res.path);
			setExists(res.exists);
			setInWorkspace(res.inWorkspace);
			setOriginalText(res.text);
			if (preserveDraftAfterEditSeq === undefined || editSeq === preserveDraftAfterEditSeq) {
				editSeq++;
				setDraft(res.text);
			}
		} catch (e: any) {
			if (disposed || seq !== reqSeq) return;
			setError(String(e?.message ?? e));
		} finally {
			if (!disposed && seq === reqSeq && preserveDraftAfterEditSeq === undefined) setLoading(false);
		}
	};

	createEffect(
		() => [props.scope, props.folderRoot ?? "", state.workspace?.root ?? ""] as const,
		([scope, folderRoot]) => {
			void reload(scope, folderRoot || undefined);
		},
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
		if (props.readOnly || liveProblem()) return;
		try {
			const parsed = JSON.parse(draft().trim() ? draft() : "{}");
			editSeq++;
			setDraft(JSON.stringify(parsed, null, 2) + "\n");
		} catch {
			// Guarded by liveProblem.
		}
	};

	const saveJson = async () => {
		if (props.readOnly || saving() || liveProblem()) return;
		const savedScope = props.scope;
		const savedFolderRoot = props.folderRoot;
		const savedRoot = snapshot(state).workspace?.root ?? "";
		const myEditSeq = editSeq;
		const prevEffectiveModel = snapshot(state).settings.agentModel;
		const prevLivePreview = snapshot(state).settings.livePreview !== false;
		const textToSave = draft();
		const isStillShowing = () =>
			!disposed &&
			props.scope === savedScope &&
			(savedScope !== "folder" || props.folderRoot === savedFolderRoot) &&
			(savedScope === "user" || (snapshot(state).workspace?.root ?? "") === savedRoot);
		setSaving(true);
		setError("");
		const scopeLabel = savedScope === "folder" ? "Folder" : savedScope === "workspace" ? "Workspace" : "User";
		try {
			props.onBeforeSave?.(savedScope);
			const res = await backend.saveSettingsFile(savedScope, textToSave, savedFolderRoot);
			await loadSettings();
			const nextLivePreview = snapshot(state).settings.livePreview !== false;
			if (nextLivePreview !== prevLivePreview) syncLivePreviewMode(nextLivePreview);
			if (isStillShowing()) {
				await reload(savedScope, savedFolderRoot, myEditSeq);
			}
			await props.onSaved(savedScope, prevEffectiveModel);
			if (res.strippedUserOnly.length) {
				notify(
					`Saved ${scopeLabel.toLowerCase()} settings. Ignored user-only security keys: ${res.strippedUserOnly.join(", ")}.`,
				);
			} else {
				notify(`Saved ${scopeLabel} settings.json.`);
			}
		} catch (e: any) {
			if (isStillShowing()) setError(String(e?.message ?? e));
			else notify(`Failed to save ${scopeLabel} settings.json: ${e?.message ?? e}`, "error");
		} finally {
			if (!disposed) setSaving(false);
		}
	};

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
					<Show when={props.readOnly}>
						<span class="settings-pill lock">
							<Icon name="lock" />
							<span>Read-only</span>
						</span>
					</Show>
					<Show when={!exists() && !props.readOnly}>
						<span class="settings-pill muted">New file on save</span>
					</Show>
					<Show when={dirty()}>
						<span class="settings-pill accent">Modified</span>
					</Show>
				</div>
				<div class="settings-json-acts">
					<button type="button" disabled={Boolean(props.readOnly) || Boolean(liveProblem()) || loading()} onClick={formatJson}>
						Format
					</button>
					<button type="button" disabled={Boolean(props.readOnly) || !dirty() || loading()} onClick={() => { editSeq++; setDraft(originalText()); }}>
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
						disabled={Boolean(props.readOnly) || saving() || loading() || Boolean(liveProblem()) || !dirty()}
						onClick={() => void saveJson()}
					>
						{saving() ? "Saving…" : "Save JSON"}
					</button>
				</div>
			</div>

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
				readonly={Boolean(props.readOnly)}
				disabled={loading()}
				value={draft()}
				onInput={(e) => {
					if (props.readOnly) return;
					editSeq++;
					setDraft(e.currentTarget.value);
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
