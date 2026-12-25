// The style profile editor: the language server's `ssl` settings, per user,
// per workspace, or per multi-root folder, with the house preset (decisions 0002, 0005, 0006, 0056).
import { appMade } from "./editor/appMade";
import { Icon } from "./Icon";
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onSettled, Show, snapshot, untrack } from "solid-js";
import { createAsyncQuery } from "./asyncQuery";
import type { SettingsScope } from "../shared/protocol";
import { getPath, HOUSE_STYLE, SERVER_DEFAULTS, RULE_LEVELS, SECTIONS, setPath, type Field, type PathKey } from "../shared/styleProfile";
import { backend } from "./backend";
import { choose } from "./dialogs";
import { diagnostics, session } from "./lsp/session";
import { monaco } from "./editor/monaco";
import { Modal } from "./modal";
import { canonical, folderSettingsNonce, isFolderSettingsReadOnly, isMultiRootWorkspace, isWorkspaceSettingsReadOnly, liveSettingsForPath, loadSettings, notify, onWorkspaceFullReset, setHouseIndentEverywhere, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "./state";

/**
 * A few untidy lines, written for this dialog, that touch what the profile
 * decides: spacing, indentation, blank lines, the case of a built-in and the
 * layout of a SQL string.
 */
const SAMPLE = `:PROCEDURE LateSamples;
:PARAMETERS nDays,sPriority;
:DECLARE aRows,nIndex,sText;
aRows:=sqlexecute("select SAMPLE_ID, DUE_ON from DEMO_SAMPLES where DUE_ON < ? and PRIORITY = ? order by DUE_ON",,,{today()-nDays,sPriority});
sText:="";
:FOR nIndex:=1 :TO alen(aRows);
:IF empty(aRows[nIndex][2]);
:LOOP;
:ENDIF;
sText:=sText+aRows[nIndex][1]+chr(13);
:NEXT;


:RETURN sText;
:ENDPROC;
`;

type LayersState = {
	user: Record<string, any>;
	workspace: Record<string, any>;
	folder: Record<string, any>;
	userPreset: "house" | "server" | undefined;
	workspacePreset: "house" | "server" | undefined;
	folderPreset: "house" | "server" | undefined;
};

/**
 * True when the selected multi-root folder has its own distinct settings file separate from Workspace scope
 * (false in single-root workspaces and for the Primary folder of an untitled multi-root workspace, which shares `.ssl-studio/settings.json`).
 */
export function hasSeparateStyleFolderLayer(
	isMultiRoot: boolean,
	hasWorkspaceFile: boolean,
	isPrimarySelected: boolean,
): boolean {
	return isMultiRoot && (hasWorkspaceFile || !isPrimarySelected);
}

/** Computes higher-layer `(project: …)` / `(folder: …)` override annotations for a style profile path. */
export function higherLayerStyleOverride(
	scope: SettingsScope,
	path: PathKey,
	layers: Pick<LayersState, "workspace" | "folder">,
	hasWorkspace: boolean,
	hasSeparateFolder: boolean,
): { label: string; title: string } | null {
	if (!hasWorkspace || scope === "folder") return null;
	const wsVal = scope === "user" ? getPath(layers.workspace, path) : undefined;
	const folderVal = hasSeparateFolder ? getPath(layers.folder, path) : undefined;
	if (wsVal !== undefined && folderVal !== undefined) {
		return {
			label: `(project: ${String(wsVal)}, folder: ${String(folderVal)})`,
			title: `Overridden in this project (${String(wsVal)}) and selected folder (${String(folderVal)})`,
		};
	}
	if (folderVal !== undefined) {
		return {
			label: `(folder: ${String(folderVal)})`,
			title: `Overridden in selected folder (${String(folderVal)})`,
		};
	}
	if (wsVal !== undefined) {
		return {
			label: `(project: ${String(wsVal)})`,
			title: `Overridden in this project (${String(wsVal)})`,
		};
	}
	return null;
}

const EMPTY_LAYERS: LayersState = {
	user: {},
	workspace: {},
	folder: {},
	userPreset: undefined,
	workspacePreset: undefined,
	folderPreset: undefined,
};

const [open, setOpen] = createSignal(false);
export const openStyleProfile = () => setOpen(true);

/** Reactive state and guarded save/clear/reload controller for `StyleProfile` (extracted for direct behavioral testing; `C3-1`). */
export function useStyleProfileState(isOpen: () => boolean = open) {
	const [scope, setScope] = createSignal<SettingsScope>("user");
	const [selectedFolderRoot, setSelectedFolderRoot] = createSignal("");
	const [layers, setLayers] = createSignal<LayersState>({ ...EMPTY_LAYERS });
	/** Why the settings could not be read: said in the dialog, not swallowed. */
	const [loadError, setLoadError] = createSignal("");
	const [wsResetNonce, setWsResetNonce] = createSignal(0);
	let writeChain: Promise<void> = Promise.resolve();
	let pendingWrites = 0;
	let pendingFolderSave = false;
	let reloadSeq = 0;
	let disposed = false;
	onCleanup(
		onWorkspaceFullReset(() => {
			reloadSeq++;
			pendingFolderSave = false;
			setSelectedFolderRoot("");
			setLayers({ ...EMPTY_LAYERS });
			setLoadError("");
			setWsResetNonce((n) => n + 1);
		}),
	);
	onCleanup(() => {
		disposed = true;
	});

	const effectiveFolderRoot = (): string | undefined => {
		const folders = workspaceFolders();
		if (!folders.length) return undefined;
		const chosen = selectedFolderRoot();
		if (chosen && folders.some((f) => canonical(f.path) === canonical(chosen))) return chosen;
		return folders.find((f) => f.primary)?.path ?? folders[0]?.path;
	};

	const selectedFolder = createMemo(() => {
		const root = effectiveFolderRoot();
		if (!root) return null;
		return workspaceFolders().find((f) => canonical(f.path) === canonical(root)) ?? null;
	});

	const reload = async (folderRoot?: string, multi = untrack(isMultiRootWorkspace)) => {
		const seq = ++reloadSeq;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		const targetFolder = folderRoot ?? (multi ? untrack(effectiveFolderRoot) : undefined);
		try {
			const s = targetFolder ? await backend.settings(targetFolder) : await backend.settings();
			if (
				disposed ||
				seq !== reloadSeq ||
				pendingWrites > 0 ||
				workspaceResetEpoch() !== startEpoch ||
				workspaceKey(snapshot(state).workspace) !== startWsKey
			) {
				return;
			}
			setLayers({
				user: s.user.ssl ?? {},
				workspace: s.workspace.ssl ?? {},
				folder: s.folder?.ssl ?? {},
				userPreset: s.user.stylePreset,
				workspacePreset: s.workspace.stylePreset,
				folderPreset: s.folder?.stylePreset,
			});
			setLoadError("");
		} catch (e: any) {
			if (
				disposed ||
				seq !== reloadSeq ||
				pendingWrites > 0 ||
				workspaceResetEpoch() !== startEpoch ||
				workspaceKey(snapshot(state).workspace) !== startWsKey
			) {
				return;
			}
			setLoadError(String(e?.message ?? e));
		}
	};
	createEffect(
		() => [isOpen(), state.workspace?.root ?? "", state.workspace?.workspaceFile ?? "", wsResetNonce(), folderSettingsNonce(), isMultiRootWorkspace(), effectiveFolderRoot() ?? ""] as const,
		([showing, , , , , multi, folderRoot]) => {
			if (showing && pendingWrites === 0) void reload(folderRoot || undefined, multi);
		},
	);
	createEffect(
		() => !state.workspace && scope() === "workspace",
		(reset) => {
			if (reset) setScope("user");
		},
	);
	createEffect(
		() => ({ reset: (!state.workspace || !isMultiRootWorkspace()) && scope() === "folder", hasWs: Boolean(state.workspace) }),
		({ reset, hasWs }) => {
			if (reset) setScope(hasWs ? "workspace" : "user");
		},
	);
	const current = () => layers()[scope()];

	const previewFolderRoot = () => (scope() === "folder" ? effectiveFolderRoot() : undefined);
	const previewSsl = () => {
		const f = previewFolderRoot();
		const ws = state.workspace;
		if (f) return liveSettingsForPath(f, ws).ssl;
		return ws ? liveSettingsForPath(ws.root, ws).ssl : state.settings.ssl;
	};
	const previewTabSize = () => {
		const raw = Number(getPath(previewSsl(), "format.indentSize") ?? SERVER_DEFAULTS.format.indentSize);
		return Number.isFinite(raw) ? Math.max(1, Math.min(8, Math.round(raw))) : SERVER_DEFAULTS.format.indentSize;
	};
	const previewInsertSpaces = () => (getPath(previewSsl(), "format.indentStyle") ?? SERVER_DEFAULTS.format.indentStyle) === "space";

	// Serialize writes and apply optimistic updates to `layers()` so rapid clicks chain cleanly instead of overwriting each other.
	const enqueueSave = (targetScope: SettingsScope, patch: Record<string, unknown>, folderRoot?: string) => {
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		reloadSeq++;
		pendingWrites++;
		if (targetScope === "folder") pendingFolderSave = true;
		const task = writeChain.then(async () => {
			try {
				if (targetScope !== "user") {
					const liveWs = snapshot(state).workspace;
					if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startWsKey) return;
					if (
						targetScope === "folder" &&
						(!folderRoot || !workspaceFolders(liveWs).some((f) => canonical(f.path) === canonical(folderRoot)))
					) {
						return;
					}
				}
				await backend.saveSettings(targetScope, patch, targetScope === "folder" ? folderRoot : undefined);
			} catch (e: any) {
				if (!disposed) notify(String(e?.message ?? e), "error");
			} finally {
				pendingWrites--;
				if (pendingWrites === 0 && !disposed) {
					const hadFolderSave = pendingFolderSave;
					pendingFolderSave = false;
					const stillSameWs = workspaceResetEpoch() === startEpoch && workspaceKey(snapshot(state).workspace) === startWsKey;
					await Promise.all([reload(), loadSettings()]);
					if (stillSameWs && hadFolderSave) {
						if (snapshot(state).lsp.state === "running") session.configure();
						setHouseIndentEverywhere();
					}
				}
			}
		});
		writeChain = task.catch(() => {});
		return task;
	};

	const workspaceReadOnly = () => isWorkspaceSettingsReadOnly(state.workspace);
	const folderReadOnly = () => Boolean(selectedFolder() && isFolderSettingsReadOnly(selectedFolder()!.path));
	const scopeLocked = () => (scope() === "workspace" && workspaceReadOnly()) || (scope() === "folder" && folderReadOnly());
	const set = (path: PathKey, value: unknown) => {
		const targetScope = scope();
		const targetFolder = targetScope === "folder" ? effectiveFolderRoot() : undefined;
		if ((targetScope === "workspace" && workspaceReadOnly()) || (targetScope === "folder" && folderReadOnly())) {
			notify("Cannot edit style settings in a read-only workspace or folder scope.", "error");
			return;
		}
		let nextSsl: Record<string, any> = {};
		setLayers((prev) => {
			nextSsl = setPath(prev[targetScope], path, value);
			return { ...prev, [targetScope]: nextSsl };
		});
		return enqueueSave(targetScope, { ssl: nextSsl }, targetFolder);
	};

	const preset = (stylePreset: "house" | "server") => {
		const targetScope = scope();
		const targetFolder = targetScope === "folder" ? effectiveFolderRoot() : undefined;
		if ((targetScope === "workspace" && workspaceReadOnly()) || (targetScope === "folder" && folderReadOnly())) {
			notify("Cannot edit style settings in a read-only workspace or folder scope.", "error");
			return;
		}
		setLayers((prev) => ({
			...prev,
			...(targetScope === "user"
				? { userPreset: stylePreset }
				: targetScope === "folder"
					? { folderPreset: stylePreset }
					: { workspacePreset: stylePreset }),
		}));
		return enqueueSave(targetScope, { stylePreset }, targetFolder);
	};

	const whose = () =>
		scope() === "user"
			? "my"
			: scope() === "folder"
				? selectedFolder()
					? `${selectedFolder()!.name}'s`
					: "this folder's"
				: "this project's";
	const clearAll = async () => {
		const targetScope = scope();
		const targetFolder = targetScope === "folder" ? effectiveFolderRoot() : undefined;
		const startEpoch = workspaceResetEpoch();
		const startWsKey = workspaceKey(snapshot(state).workspace);
		if ((targetScope === "workspace" && workspaceReadOnly()) || (targetScope === "folder" && folderReadOnly())) {
			notify("Cannot clear style settings in a read-only workspace or folder scope.", "error");
			return;
		}
		const label = whose();
		const answer = await choose(`Clear all of ${label} overrides? Every value goes back to what it inherits, and this cannot be undone.`, ["Clear overrides"], { danger: "Clear overrides" });
		if (!answer || disposed) return;
		const liveWs = snapshot(state).workspace;
		if (targetScope !== "user") {
			if (workspaceResetEpoch() !== startEpoch || workspaceKey(liveWs) !== startWsKey) {
				notify("Workspace changed — style override clear cancelled.");
				return;
			}
			if (
				targetScope === "folder" &&
				(!targetFolder || !workspaceFolders(liveWs).some((f) => canonical(f.path) === canonical(targetFolder)))
			) {
				notify("Folder removed — style override clear cancelled.");
				return;
			}
		}
		if (
			(targetScope === "workspace" && isWorkspaceSettingsReadOnly(liveWs)) ||
			(targetScope === "folder" && Boolean(targetFolder && isFolderSettingsReadOnly(targetFolder, liveWs)))
		) {
			notify("Cannot clear style settings in a read-only workspace or folder scope.", "error");
			return;
		}
		setLayers((prev) => ({ ...prev, [targetScope]: {} }));
		await enqueueSave(targetScope, { ssl: {} }, targetFolder);
	};

	const userBaseStyle = () => ((layers().userPreset ?? "house") === "server" ? {} : HOUSE_STYLE);
	const effectiveBaseStyle = () => ((layers().workspacePreset ?? state.project?.stylePreset ?? layers().userPreset ?? "house") === "server" ? {} : HOUSE_STYLE);
	const folderBaseStyle = () => ((layers().folderPreset ?? layers().workspacePreset ?? state.project?.stylePreset ?? layers().userPreset ?? "house") === "server" ? {} : HOUSE_STYLE);

	/** Displayed value for the selected scope (`user`: baseStyle + user; `workspace`: baseStyle + user + workspace; `folder`: baseStyle + user + workspace + folder). */
	const displayed = (path: PathKey) => {
		if (scope() === "user") {
			return getPath(layers().user, path) ?? getPath(userBaseStyle(), path) ?? getPath(SERVER_DEFAULTS, path);
		}
		if (scope() === "folder") {
			return getPath(layers().folder, path) ?? getPath(layers().workspace, path) ?? getPath(layers().user, path) ?? getPath(folderBaseStyle(), path) ?? getPath(SERVER_DEFAULTS, path);
		}
		return getPath(layers().workspace, path) ?? getPath(layers().user, path) ?? getPath(effectiveBaseStyle(), path) ?? getPath(SERVER_DEFAULTS, path);
	};

	/** Fallback value inherited from lower layers, skipping the active scope's own override. */
	const inheritedValue = (path: PathKey) => {
		if (scope() === "user") {
			return getPath(userBaseStyle(), path) ?? getPath(SERVER_DEFAULTS, path);
		}
		if (scope() === "folder") {
			return getPath(layers().workspace, path) ?? getPath(layers().user, path) ?? getPath(folderBaseStyle(), path) ?? getPath(SERVER_DEFAULTS, path);
		}
		return getPath(layers().user, path) ?? getPath(effectiveBaseStyle(), path) ?? getPath(SERVER_DEFAULTS, path);
	};

	/** True when the selected folder is a separate override layer (not sharing Primary's untitled workspace file). */
	const hasSeparateFolderLayer = () =>
		hasSeparateStyleFolderLayer(
			isMultiRootWorkspace(),
			Boolean(state.workspace?.workspaceFile),
			Boolean(selectedFolder()?.primary),
		);

	/** Higher-layer override badge (`(project: …)` / `(folder: …)`) when viewing a lower scope. */
	const higherOverride = (path: PathKey) =>
		higherLayerStyleOverride(scope(), path, layers(), Boolean(state.workspace), hasSeparateFolderLayer());

	const displayedRule = (rule: string): string => {
		const path = ["diagnostics", "rules", rule] as const;
		if (scope() === "user") {
			return getPath(layers().user, path) ?? getPath(userBaseStyle(), path) ?? "default";
		}
		if (scope() === "folder") {
			return getPath(layers().folder, path) ?? getPath(layers().workspace, path) ?? getPath(layers().user, path) ?? getPath(folderBaseStyle(), path) ?? "default";
		}
		return getPath(layers().workspace, path) ?? getPath(layers().user, path) ?? getPath(effectiveBaseStyle(), path) ?? "default";
	};

	const inheritedRule = (rule: string): string | undefined => {
		const path = ["diagnostics", "rules", rule] as const;
		if (scope() === "folder") {
			return getPath(layers().workspace, path) ?? getPath(layers().user, path) ?? getPath(folderBaseStyle(), path);
		}
		if (scope() === "workspace") {
			return getPath(layers().user, path) ?? getPath(effectiveBaseStyle(), path);
		}
		return getPath(userBaseStyle(), path);
	};

	const setRule = (rule: string, val: string) => {
		const path = ["diagnostics", "rules", rule] as const;
		if (val === "default") {
			const inherited = inheritedRule(rule);
			// Write explicit "default" when a lower layer (such as HOUSE_STYLE) sets a non-default level,
			// so resetting a rule doesn't silently snap back to "off".
			return set(path, inherited && inherited !== "default" ? "default" : undefined);
		}
		return set(path, val);
	};

	const rules = () => {
		const seen = new Set<string>();
		for (const src of [layers().user, layers().workspace, layers().folder, userBaseStyle(), effectiveBaseStyle(), previewSsl()]) {
			for (const k of Object.keys(getPath(src, ["diagnostics", "rules"]) ?? {})) seen.add(k);
		}
		for (const list of Object.values(diagnostics)) for (const d of list ?? []) if (d.code) seen.add(d.code);
		return [...seen].sort();
	};

	return {
		scope,
		setScope,
		selectedFolderRoot,
		setSelectedFolderRoot,
		layers,
		loadError,
		effectiveFolderRoot,
		selectedFolder,
		reload,
		current,
		previewFolderRoot,
		previewSsl,
		previewTabSize,
		previewInsertSpaces,
		scopeLocked,
		set,
		preset,
		whose,
		clearAll,
		userBaseStyle,
		effectiveBaseStyle,
		folderBaseStyle,
		displayed,
		inheritedValue,
		hasSeparateFolderLayer,
		higherOverride,
		displayedRule,
		inheritedRule,
		setRule,
		rules,
	};
}

export function StyleProfile() {
	const {
		scope,
		setScope,
		setSelectedFolderRoot,
		layers,
		loadError,
		effectiveFolderRoot,
		selectedFolder,
		current,
		previewFolderRoot,
		previewSsl,
		previewTabSize,
		previewInsertSpaces,
		scopeLocked,
		set,
		preset,
		whose,
		clearAll,
		displayed,
		inheritedValue,
		hasSeparateFolderLayer,
		higherOverride,
		displayedRule,
		setRule,
		rules,
	} = useStyleProfileState(open);
	const titleId = createUniqueId();
	const presetId = createUniqueId();

	// What the profile does, shown: the sample is formatted again whenever a setting changes. The wait lets the
	// change reach the server first (App sends it when the settings change). Scopes scratch URI to the selected
	// secondary folder when editing `For a folder` so multi-root folder overrides preview accurately (DEF-12).
	const [preview] = createAsyncQuery(
		() => {
			if (!open() || state.lsp.state !== "running" || !state.workspace) return false as const;
			return [
				state.workspace.root,
				previewFolderRoot() ?? "",
				JSON.stringify(previewSsl() ?? {}),
				state.settings.theme,
				state.settings.themeMaterial ?? "",
				previewTabSize(),
				previewInsertSpaces(),
			] as const;
		},
		async ([, folderRoot, , , , tabSize, insertSpaces]) => {
			await new Promise((done) => setTimeout(done, 150));
			try {
				const formatted = await session.formatText(SAMPLE, { tabSize, insertSpaces }, "text.ssl", folderRoot || undefined);
				return { html: await monaco.editor.colorize(formatted, "ssl", { tabSize }), error: "" };
			} catch (e: any) {
				return { html: "", error: String(e?.message ?? e) };
			}
		},
	);

	const commitNumber = (rawValue: string, field: Extract<Field, { kind: "number" }>): string => {
		const raw = rawValue.trim();
		if (raw === "") {
			set(field.path, undefined);
			return String(inheritedValue(field.path) ?? "");
		}
		const parsed = Number(raw);
		if (!Number.isFinite(parsed)) {
			return String(displayed(field.path) ?? "");
		}
		let clamped = Math.round(parsed);
		if (field.min !== undefined) clamped = Math.max(field.min, clamped);
		if (field.max !== undefined) clamped = Math.min(field.max, clamped);
		set(field.path, clamped);
		return String(clamped);
	};

	const NumberInput = (props: { field: Extract<Field, { kind: "number" }> }) => {
		const displayedText = createMemo(() => String(displayed(props.field.path) ?? ""));
		const [draft, setDraft] = createSignal(untrack(displayedText));
		createEffect(displayedText, (v) => {
			setDraft(v);
		});
		return (
			<input
				type="number"
				min={props.field.min}
				max={props.field.max}
				value={draft()}
				placeholder={String(getPath(SERVER_DEFAULTS, props.field.path) ?? "server default")}
				onInput={(e) => {
					// Unreadable so far ("12e", "-"): the field reports an empty value, and mirroring that into the
					// draft made the binding wipe the typing. The draft waits for something the field can read.
					if (!e.currentTarget.validity.badInput) setDraft(e.currentTarget.value);
				}}
				onChange={(e) => {
					const el = e.currentTarget;
					// Left unreadable: back to what is shown, not read as empty, which would clear the override.
					const next = el.validity.badInput ? untrack(displayedText) : commitNumber(el.value, props.field);
					setDraft(next);
					el.value = next;
				}}
			/>
		);
	};

	const Input = (props: { field: Field }) => {
		const f = props.field;
		const own = () => getPath(current(), f.path) !== undefined;
		const override = () => higherOverride(f.path);
		return (
			<label
				class={["profile-field", { own: own() }]}
				title={override()?.title ?? (own() ? `Set in ${scope()} settings` : "Inherited")}
			>
				<span>
					{f.label}
					<Show when={override()}>
						{(ov) => (
							<>
								{" "}
								<span class="hint">{ov().label}</span>
							</>
						)}
					</Show>
				</span>
				{f.kind === "boolean" ? (
					<input type="checkbox" checked={Boolean(displayed(f.path))} onChange={(e) => set(f.path, e.currentTarget.checked)} />
				) : f.kind === "number" ? (
					<NumberInput field={f} />
				) : (
					<select
						value={displayed(f.path) ?? ""}
						onChange={(e) => {
							const el = e.currentTarget;
							set(f.path, el.value || undefined);
							onSettled(() => {
								if (!el.isConnected) return;
								const next = String(untrack(() => displayed(f.path) ?? ""));
								if (el.value !== next) el.value = next;
							});
						}}
					>
						<option value="">server default</option>
						<For each={f.options}>{(o) => <option value={o}>{o}</option>}</For>
					</select>
				)}
				<Show when={own()}>
					<button class="reset" title="Clear: inherit" aria-label={`Clear ${f.label}: inherit`} onClick={(e) => (e.preventDefault(), set(f.path, undefined))}>
						<Icon name="discard" />
					</button>
				</Show>
			</label>
		);
	};
	return (
		<Show when={open()}>
			<Modal class="dialog profile" labelledBy={titleId} onClose={() => setOpen(false)}>
				<div class="profile-head">
					<h2 id={titleId}>Style profile</h2>
					<span class="spacer" />
					<select aria-label="Whose profile this is" value={scope()} onChange={(e) => setScope(e.currentTarget.value as SettingsScope)}>
						<option value="user">For me (every project)</option>
						<option value="workspace" disabled={!state.workspace}>
							For this project
						</option>
						<Show when={isMultiRootWorkspace()}>
							<option value="folder">For a folder</option>
						</Show>
					</select>
					<Show when={isMultiRootWorkspace() && scope() === "folder"}>
						<select
							class="settings-folder-select"
							aria-label="Target workspace folder"
							value={effectiveFolderRoot() ?? ""}
							onChange={(e) => setSelectedFolderRoot(e.currentTarget.value)}
						>
							<For each={workspaceFolders()}>
								{(f) => (
									<option value={f.path}>
										{f.name}
										{f.primary ? " (Primary)" : ""}
										{isFolderSettingsReadOnly(f.path) ? " — Read-only" : ""}
									</option>
								)}
							</For>
						</select>
					</Show>
				</div>
				<p class="hint">
					These are the language server's own settings; it formats and checks with them. Workspace and folder values override yours; all live outside the code.
				</p>
				<Show
					when={
						state.workspace &&
						((scope() === "user" &&
							(Object.keys(layers().workspace).length > 0 ||
								(layers().workspacePreset && layers().workspacePreset !== (layers().userPreset ?? "house")) ||
								(hasSeparateFolderLayer() &&
									(Object.keys(layers().folder).length > 0 ||
										(layers().folderPreset && layers().folderPreset !== (layers().workspacePreset ?? layers().userPreset ?? "house")))))) ||
							(scope() === "workspace" &&
								hasSeparateFolderLayer() &&
								(Object.keys(layers().folder).length > 0 ||
									(layers().folderPreset && layers().folderPreset !== (layers().workspacePreset ?? layers().userPreset ?? "house")))))
					}
				>
					<p class="hint">
						Higher-layer overrides are in effect; fields marked “(project: …)” or “(folder: …)” use that higher scope's value instead.
					</p>
				</Show>
				<Show when={loadError()}>
					<p class="profile-error" role="alert">
						The settings could not be read: {loadError()}
					</p>
				</Show>
				<Show when={scopeLocked()}>
					<div class="panel-ro-banner" role="status">
						<Icon name="lock" />
						<span>
							{scope() === "folder" && selectedFolder()
								? `“${selectedFolder()!.name}” is read-only — unlock this folder (or switch scope) to edit its style settings.`
								: "Workspace style settings are read-only — unlock the workspace folder (or switch to User scope) to edit."}
						</span>
					</div>
				</Show>
				<Show when={!scopeLocked() && scope() === "folder" && state.workspace && !state.workspace.workspaceFile && selectedFolder()?.primary}>
					<div class="panel-ro-banner" role="note">
						<Icon name="info" />
						<span>
							In an untitled workspace, style settings for the Primary folder share <code>.ssl-studio/settings.json</code> with Workspace scope. Save as a <code>.ssl-workspace</code> file to separate them.
						</span>
					</div>
				</Show>
				<div class="profile-presets">
					<label for={presetId}>Start from</label>
					<select
						id={presetId}
						disabled={scopeLocked()}
						value={
							scope() === "user"
								? (layers().userPreset ?? "house")
								: scope() === "folder"
									? (layers().folderPreset ?? layers().workspacePreset ?? state.project?.stylePreset ?? layers().userPreset ?? "house")
									: (layers().workspacePreset ?? state.project?.stylePreset ?? layers().userPreset ?? "house")
						}
						onChange={(e) => preset(e.currentTarget.value as "house" | "server")}
					>
						<option value="house">the house style</option>
						<option value="server">the server's defaults</option>
					</select>
					<button onClick={() => void clearAll()} disabled={scopeLocked() || !Object.keys(current()).length}>
						Clear {whose()} overrides
					</button>
				</div>
				<div class="profile-body">
					<div class="profile-sections">
						<For each={SECTIONS}>
							{(section) => (
								<fieldset disabled={scopeLocked()}>
									<legend>{section.title}</legend>
									<For each={section.fields}>{(f) => <Input field={f} />}</For>
								</fieldset>
							)}
						</For>
						<fieldset disabled={scopeLocked()}>
							<legend>Rules</legend>
							<Show when={rules().length} fallback={<p class="hint">Rules appear here once the server reports them in an open file.</p>}>
								<For each={rules()}>
									{(rule) => {
										const path = ["diagnostics", "rules", rule] as const;
										const own = () => getPath(current(), path) !== undefined;
										const override = () => higherOverride(path);
										return (
											<label
												class={["profile-field", { own: own() }]}
												title={override()?.title ?? (own() ? `Set in ${scope()} settings` : "Inherited")}
											>
												<span>
													{rule}
													<Show when={override()}>
														{(ov) => (
															<>
																{" "}
																<span class="hint">{ov().label}</span>
															</>
														)}
													</Show>
												</span>
												<select value={displayedRule(rule)} onChange={(e) => setRule(rule, e.currentTarget.value)}>
													<For each={RULE_LEVELS}>{(l) => <option value={l}>{l}</option>}</For>
												</select>
												<Show when={own()}>
													<button class="reset" title="Clear: inherit" aria-label={`Clear ${rule}: inherit`} onClick={(e) => (e.preventDefault(), set(path, undefined))}>
														<Icon name="discard" />
													</button>
												</Show>
											</label>
										);
									}}
								</For>
							</Show>
						</fieldset>
					</div>
					{/* What the profile does to a few untidy lines, as the language server formats them now. */}
					<section class="profile-preview" aria-label="Preview">
						<h3>
							Preview <span class="hint">a sample, formatted with this profile</span>
						</h3>
						<Show when={state.lsp.state === "running" && state.workspace} fallback={<p class="hint">The preview is formatted by the language server, and appears when it is running with a folder open.</p>}>
							<Show when={!preview()?.error} fallback={<p class="hint">The sample could not be formatted: {preview()?.error}</p>}>
								<pre ref={appMade} class="block-code" style={{ "tab-size": String(previewTabSize()) }} innerHTML={preview()?.html ?? ""} />
							</Show>
						</Show>
					</section>
				</div>
				<div class="buttons">
					<button class="primary" onClick={() => setOpen(false)}>
						Done
					</button>
				</div>
			</Modal>
		</Show>
	);
}
