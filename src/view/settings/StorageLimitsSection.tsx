// History & House-Style Limits settings section (ADR 0052 & ADR 0053):
// surfaces SQLite local history storage metrics + clear action and house-style script thresholds.
import { createEffect, createMemo, createSignal, onCleanup, Show, snapshot, untrack } from "solid-js";
import { DEFAULT_SETTINGS, type HistoryStats, type Settings, type SettingsScope, type Workspace } from "../../shared/protocol";
import { isSettingDefinedInScope, settingScopeNote, type SettingsLayers } from "../../shared/settingsSchema";
import { backend } from "../backend";
import { choose } from "../dialogs";
import { Icon } from "../Icon";
import { formatWorkspaceStorageSummary } from "../panels/historyTimeline";
import { historyChanged, isPathReadOnly, isPrimaryReadOnly, notify, onWorkspaceFullReset, state, workspaceFolders, workspaceKey, workspaceResetEpoch } from "../state";

/** True when every open workspace folder is read-only (blocking workspace-wide Clear Unpinned; C2-D6). */
export function areAllWorkspaceFoldersReadOnly(ws: Workspace | null = snapshot(state).workspace): boolean {
	if (!ws) return false;
	const folders = workspaceFolders(ws);
	return folders.length > 0 ? folders.every((f) => isPathReadOnly(f.path, ws)) : isPrimaryReadOnly(ws);
}

/** Parses a house-style limit input: empty or non-finite returns `null` (revert), while explicit `0` disables the limit. */
export function parseLimitInput(raw: string): number | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed)) return null;
	return Math.max(0, Math.round(parsed));
}

function LimitNumberInput(props: {
	value: number;
	disabled?: boolean;
	onCommit: (next: number) => Promise<boolean>;
}) {
	const committed = createMemo(() => String(props.value));
	const [draft, setDraft] = createSignal(untrack(committed));
	let seq = 0;
	let disposed = false;
	onCleanup(() => {
		disposed = true;
	});
	createEffect(committed, (v) => {
		setDraft(v);
	});
	return (
		<input
			type="number"
			min="0"
			disabled={props.disabled}
			value={draft()}
			onKeyDown={(e) => {
				if (e.isComposing || e.keyCode === 229) return;
				if (e.key === "Enter") {
					e.preventDefault();
					e.currentTarget.blur();
				}
			}}
			onInput={(e) => {
				seq++;
				if (e.currentTarget.validity.badInput) return;
				setDraft(e.currentTarget.value);
			}}
			onChange={(e) => {
				const el = e.currentTarget;
				const mySeq = ++seq;
				const snapBack = (val: string) => {
					if (disposed || seq !== mySeq) return;
					setDraft(val);
					if (el.value !== val) el.value = val;
				};
				if (el.validity.badInput) {
					snapBack(untrack(committed));
					return;
				}
				const parsed = parseLimitInput(el.value);
				if (parsed === null) {
					snapBack(untrack(committed));
					return;
				}
				const text = String(parsed);
				el.value = text;
				void props.onCommit(parsed).then(
					(saved) => snapBack(saved ? text : untrack(committed)),
					() => snapBack(untrack(committed)),
				);
			}}
		/>
	);
}

/** Reactive state & actions for SQLite local history metrics and unpinned clear (used by `StorageLimitsSection` and tests). */
export function useStorageLimitsState() {
	const [stats, setStats] = createSignal<HistoryStats | null>(null);
	const [clearing, setClearing] = createSignal(false);
	const [wsResetNonce, setWsResetNonce] = createSignal(0);
	let statsSeq = 0;
	let disposed = false;
	onCleanup(
		onWorkspaceFullReset(() => {
			statsSeq++;
			setStats(null);
			setWsResetNonce((n) => n + 1);
		}),
	);
	onCleanup(() => {
		disposed = true;
	});

	const currentFolderSig = (ws: Workspace | null = snapshot(state).workspace) =>
		workspaceFolders(ws)
			.map((f) => `${f.path}:${Boolean(f.readOnly)}`)
			.join("|");

	const loadStats = (expectedRoot = currentFolderSig()) => {
		const seq = ++statsSeq;
		const startEpoch = workspaceResetEpoch();
		if (!expectedRoot) {
			setStats(null);
			return;
		}
		void backend.historyStats().then(
			(s) => {
				if (disposed || seq !== statsSeq || workspaceResetEpoch() !== startEpoch || currentFolderSig() !== expectedRoot) return;
				setStats(s);
			},
			() => {
				if (disposed || seq !== statsSeq || workspaceResetEpoch() !== startEpoch || currentFolderSig() !== expectedRoot) return;
				setStats(null);
			},
		);
	};

	const folderSig = createMemo(() =>
		workspaceFolders()
			.map((f) => `${f.path}:${Boolean(f.readOnly)}`)
			.join("|"),
	);
	createEffect(
		() => [folderSig(), wsResetNonce()] as const,
		([sig]) => loadStats(sig),
	);
	onCleanup(historyChanged.listen(() => loadStats()));

	const allReadOnly = () => {
		const folders = workspaceFolders();
		return folders.length > 0 ? folders.every((f) => isPathReadOnly(f.path)) : isPrimaryReadOnly();
	};
	const someReadOnly = () => workspaceFolders().some((f) => isPathReadOnly(f.path));

	const clearUnpinned = async () => {
		const startEpoch = workspaceResetEpoch();
		const startWs = snapshot(state).workspace;
		const startWsKey = workspaceKey(startWs);
		const startFolderSig = currentFolderSig(startWs);
		if (areAllWorkspaceFoldersReadOnly(startWs)) {
			notify("All open workspace folders are read-only — unlock a folder to clear local history snapshots.", "error");
			return;
		}
		const hasRo = workspaceFolders(startWs).some((f) => isPathReadOnly(f.path, startWs));
		const picked = await choose(
			hasRo
				? "Clear unpinned local history snapshots in writable workspace folders? Pinned checkpoints and read-only folders will be preserved."
				: "Clear all unpinned local history snapshots for this workspace? Pinned checkpoints will be preserved.",
			["Clear unpinned"],
			{ danger: "Clear unpinned" },
		);
		if (picked !== "Clear unpinned" || disposed) return;
		const liveWs = snapshot(state).workspace;
		if (
			workspaceResetEpoch() !== startEpoch ||
			workspaceKey(liveWs) !== startWsKey ||
			currentFolderSig(liveWs) !== startFolderSig
		) {
			notify("Workspace changed — local history clear cancelled.");
			return;
		}
		if (areAllWorkspaceFoldersReadOnly(liveWs)) {
			notify("All open workspace folders are read-only — unlock a folder to clear local history snapshots.", "error");
			return;
		}
		setClearing(true);
		try {
			const removed = await backend.historyClear(undefined, true);
			if (disposed || workspaceResetEpoch() !== startEpoch || workspaceKey(snapshot(state).workspace) !== startWsKey) return;
			historyChanged.fire("");
			loadStats();
			notify(removed ? `Removed ${removed} unpinned local snapshots.` : "No unpinned snapshots to clear.");
		} catch (e: any) {
			if (!disposed) notify(`Could not clear local history: ${String(e?.message ?? e)}`, "error");
		} finally {
			if (!disposed) setClearing(false);
		}
	};

	return { stats, clearing, loadStats, clearUnpinned, allReadOnly, someReadOnly };
}

export function StorageLimitsSection(props: {
	scope: SettingsScope;
	layers: SettingsLayers;
	limits: Settings["limits"];
	readOnly?: boolean;
	showLimits: boolean;
	onSave: <K extends keyof Settings>(key: K, value: Settings[K] | null) => Promise<boolean>;
}) {
	const { stats, clearing, clearUnpinned, allReadOnly, someReadOnly } = useStorageLimitsState();

	const limits = () => props.limits ?? DEFAULT_SETTINGS.limits;
	const modified = () => isSettingDefinedInScope("limits", props.layers, props.scope);
	const note = () => settingScopeNote("limits", props.layers, props.scope, Boolean(state.workspace));

	const saveLimitField = (field: keyof Settings["limits"], next: number) =>
		props.onSave("limits", { ...limits(), [field]: next });

	return (
		<div class="settings-subsection">
			<div class="settings-callout-card">
				<div class="settings-callout-main">
					<Icon name="database" />
					<div>
						<strong>Local History (SQLite)</strong>
						<p>
							{state.workspace
								? `${formatWorkspaceStorageSummary(stats())} · Gzipped content-addressed blobs · 90-day TTL · 128 MB workspace cap.`
								: "Open a workspace to inspect its SQLite local history footprint."}
						</p>
					</div>
				</div>
				<Show when={state.workspace}>
					<button
						type="button"
						disabled={clearing() || allReadOnly() || !(stats()?.workspaceSnapshots)}
						title={
							allReadOnly()
								? "All open workspace folders are read-only — unlock a folder to clear local history snapshots."
								: someReadOnly()
									? "Clears unpinned snapshots in writable folders; read-only folders and pinned checkpoints are skipped."
									: undefined
						}
						onClick={() => void clearUnpinned()}
					>
						{clearing() ? "Clearing…" : "Clear Unpinned…"}
					</button>
				</Show>
			</div>

			<Show when={props.showLimits}>
				<div class={["settings-item", { modified: modified(), locked: Boolean(props.readOnly) }]}>
					<div class="settings-item-head">
						<span class="settings-item-cat">History &amp; Limits</span>
						<span class="settings-item-title">House-style script limits</span>
						<Show when={note()}>
							{(n) => (
								<span class={`settings-pill ${n().tone}`}>
									<Show when={n().tone === "lock"}>
										<Icon name="lock" />
									</Show>
									<span>{n().text}</span>
								</span>
							)}
						</Show>
						<Show when={modified() && !props.readOnly}>
							<button
								type="button"
								class="settings-reset-btn"
								title="Reset house-style limits"
								onClick={() => void props.onSave("limits", null)}
							>
								<Icon name="discard" />
							</button>
						</Show>
					</div>
					<p class="settings-item-desc">
						Advisory limits for STARLIMS script bytes, code lines, and changelog entries shown in Status Bar and Health (program decision 0006). Enter 0 to disable a limit.
					</p>
					<div class="settings-limits-grid">
						<label class="settings-limit-field">
							<span>Max bytes</span>
							<LimitNumberInput
								value={limits().bytes}
								disabled={props.readOnly}
								onCommit={(next) => saveLimitField("bytes", next)}
							/>
						</label>
						<label class="settings-limit-field">
							<span>Max code lines</span>
							<LimitNumberInput
								value={limits().codeLines}
								disabled={props.readOnly}
								onCommit={(next) => saveLimitField("codeLines", next)}
							/>
						</label>
						<label class="settings-limit-field">
							<span>Changelog entries</span>
							<LimitNumberInput
								value={limits().historyEntries}
								disabled={props.readOnly}
								onCommit={(next) => saveLimitField("historyEntries", next)}
							/>
						</label>
					</div>
				</div>
			</Show>
		</div>
	);
}
