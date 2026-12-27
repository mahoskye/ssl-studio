// Configurable CSV column badge formatting modal: inspect, edit, disable,
// or extend which CSV columns render values as colored badges and which
// values map to which tones (with STARLIMS and registry presets).
import { createMemo, createSignal, createUniqueId, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import type { Table } from "../../shared/csv";
import {
	BADGE_TONES,
	cloneCsvTableConfig,
	CSV_STATUS_PRESETS,
	DEFAULT_CSV_TABLE_CONFIG,
	distinctTableValuesForColumns,
	effectiveCsvTableConfig,
	ensureRuleForColumn,
	ruleForColumn,
	type BadgeTone,
	type CsvBadgeRule,
	type CsvStatusPresetId,
	type CsvTableConfig,
} from "../../shared/csvFormat";
import type { SettingsScope } from "../../shared/protocol";
import { backend } from "../backend";
import { Icon } from "../Icon";
import { Modal } from "../modal";
import { isWorkspaceSettingsReadOnly, notify, onWorkspaceFullReset, saveSetting, state, workspaceKey, workspaceResetEpoch } from "../state";

export type DraftEntry = { id: number; value: string; tone: BadgeTone };
export type DraftRule = {
	id: number;
	columnsText: string;
	fallback: BadgeTone | "none";
	entries: DraftEntry[];
	search: string;
};

let nextId = 1;
const uid = () => nextId++;

function parseColumns(text: string): string[] {
	return [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];
}

function toDraftRules(rules: readonly CsvBadgeRule[]): DraftRule[] {
	return rules.map((r) => ({
		id: uid(),
		columnsText: r.columns.join(", "),
		fallback: r.fallback ?? "waiting",
		entries: Object.entries(r.values).map(([value, tone]) => ({ id: uid(), value, tone })),
		search: "",
	}));
}

export function fromDraft(badgeFormatting: boolean, rules: readonly DraftRule[]): CsvTableConfig {
	const out: CsvBadgeRule[] = [];
	for (const r of rules) {
		const columns = parseColumns(r.columnsText);
		if (!columns.length) continue;
		const values: Record<string, BadgeTone> = {};
		const keyByLower = new Map<string, string>();
		for (const e of r.entries) {
			const key = e.value.trim();
			if (!key) continue;
			const lower = key.toLowerCase();
			const prevKey = keyByLower.get(lower);
			if (prevKey !== undefined && prevKey !== key && Object.hasOwn(values, prevKey)) delete values[prevKey];
			keyByLower.set(lower, key);
			Object.defineProperty(values, key, { value: e.tone, enumerable: true, writable: true, configurable: true });
		}
		out.push({ columns, values, fallback: r.fallback });
	}
	return { badgeFormatting, rules: out };
}

/** Saves CSV column formatting rules with read-only project-settings refusal and workspace-reset epoch guards. */
export async function saveCsvFormatConfig(opts: {
	scope: SettingsScope;
	enabled: boolean;
	rules: readonly DraftRule[];
	isMounted: () => boolean;
	onSuccess: () => void;
}): Promise<boolean> {
	if (!opts.isMounted()) return false;
	const startWsKey = workspaceKey();
	const startEpoch = workspaceResetEpoch();
	const targetScope: SettingsScope = opts.scope;
	if (targetScope === "workspace" && isWorkspaceSettingsReadOnly()) {
		notify("Project settings are in a read-only folder. Unlock the folder or choose “Save for you” to save CSV formatting.", "error");
		return false;
	}
	try {
		const next = fromDraft(opts.enabled, opts.rules);
		const saved = await saveSetting({ csvTable: next }, targetScope);
		if (!opts.isMounted() || !saved) return false;
		if (targetScope === "workspace" && (workspaceKey() !== startWsKey || workspaceResetEpoch() !== startEpoch)) return false;
		notify(
			next.badgeFormatting
				? `Saved CSV column formatting (${next.rules.length} ${next.rules.length === 1 ? "rule" : "rules"}).`
				: "Turned off CSV column badge formatting.",
		);
		opts.onSuccess();
		return true;
	} catch (e: any) {
		if (opts.isMounted() && (targetScope !== "workspace" || (workspaceKey() === startWsKey && workspaceResetEpoch() === startEpoch))) {
			notify(`Could not save CSV column formatting: ${e?.message ?? e}`, "error");
		}
		return false;
	}
}

export function CsvFormatDialog(props: {
	table: Table;
	/** Optional column name to focus (creating a draft rule seeded from this table if needed). */
	initialColumn?: string;
	onClose: () => void;
}) {
	const titleId = createUniqueId();
	const init = createMemo(() => {
		const base = effectiveCsvTableConfig(state.settings.csvTable);
		if (props.initialColumn?.trim()) {
			const samples = distinctTableValuesForColumns(props.table, [props.initialColumn]);
			const ensured = ensureRuleForColumn(base, props.initialColumn, samples, props.table.header.map((cell) => cell.text));
			return { cfg: ensured.config, focusIdx: ensured.ruleIndex };
		}
		return { cfg: base, focusIdx: 0 };
	});

	const [enabled, setEnabled] = createSignal(untrack(() => init().cfg.badgeFormatting));
	const [rules, setRules] = createSignal<DraftRule[]>(untrack(() => toDraftRules(init().cfg.rules)));
	const initialFocusIdx = untrack(() => init().focusIdx);
	const workspaceReadOnly = () => isWorkspaceSettingsReadOnly();
	const [scope, setScope] = createSignal<SettingsScope>("user");
	let scopeTouched = false;
	const [saving, setSaving] = createSignal(false);
	let mounted = true;
	onCleanup(() => {
		mounted = false;
	});
	onCleanup(
		onWorkspaceFullReset(() => {
			if (mounted) props.onClose();
		}),
	);

	onSettled(() => {
		if (!state.workspace || isWorkspaceSettingsReadOnly()) return;
		const startWsKey = workspaceKey();
		const startEpoch = workspaceResetEpoch();
		let alive = true;
		void backend.settings().then(
			(layers) => {
				if (
					alive &&
					mounted &&
					!scopeTouched &&
					workspaceKey() === startWsKey &&
					workspaceResetEpoch() === startEpoch &&
					!isWorkspaceSettingsReadOnly() &&
					"csvTable" in layers.workspace
				) {
					setScope("workspace");
				}
			},
			() => {},
		);
		return () => {
			alive = false;
		};
	});

	const updateRule = (id: number, patch: (r: DraftRule) => DraftRule) => {
		setRules((list) => list.map((r) => (r.id === id ? patch(r) : r)));
	};

	const removeRule = (id: number) => {
		setRules((list) => list.filter((r) => r.id !== id));
	};

	const addRule = () => {
		const headers = props.table.header.map((h) => h.text.trim());
		const named = { badgeFormatting: true, rules: rules().map((r) => ({ columns: parseColumns(r.columnsText), values: {} })) };
		const firstUnused = headers.find((name) => name && !ruleForColumn(named, name, headers)) ?? "";
		const samples = firstUnused ? distinctTableValuesForColumns(props.table, [firstUnused]).slice(0, 12) : [];
		setEnabled(true);
		setRules((list) => [
			...list,
			{
				id: uid(),
				columnsText: firstUnused,
				fallback: "waiting",
				entries: samples.map((value) => ({ id: uid(), value, tone: "waiting" as BadgeTone })),
				search: "",
			},
		]);
	};

	const addEntry = (ruleId: number) => {
		updateRule(ruleId, (r) => ({
			...r,
			search: "",
			entries: [...r.entries, { id: uid(), value: "", tone: "active" }],
		}));
	};

	const updateEntry = (ruleId: number, entryId: number, patch: Partial<DraftEntry>) => {
		updateRule(ruleId, (r) => ({
			...r,
			entries: r.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
		}));
	};

	const removeEntry = (ruleId: number, entryId: number) => {
		updateRule(ruleId, (r) => {
			const entries = r.entries.filter((e) => e.id !== entryId);
			return {
				...r,
				entries,
				search: entries.length <= 6 ? "" : r.search,
			};
		});
	};

	const showValuesSearch = (rule: DraftRule) => rule.entries.length > 6 || rule.search.length > 0;

	const unmappedFromTable = (rule: DraftRule): string[] => {
		const cols = parseColumns(rule.columnsText);
		if (!cols.length) return [];
		const already = new Set(rule.entries.map((e) => e.value.trim().toLowerCase()).filter(Boolean));
		return distinctTableValuesForColumns(props.table, cols).filter((v) => !already.has(v.toLowerCase()));
	};

	const importFromTable = (ruleId: number) => {
		updateRule(ruleId, (r) => {
			const missing = unmappedFromTable(r);
			if (!missing.length) return r;
			return {
				...r,
				search: "",
				entries: [...r.entries, ...missing.map((value) => ({ id: uid(), value, tone: "waiting" as BadgeTone }))],
			};
		});
	};

	const applyPreset = (id: CsvStatusPresetId) => {
		const preset = CSV_STATUS_PRESETS.find((p) => p.id === id);
		if (!preset) return;
		const cloned = cloneCsvTableConfig(preset.config);
		setEnabled(cloned.badgeFormatting);
		setRules(toDraftRules(cloned.rules));
	};

	const resetDefaults = () => {
		const cloned = cloneCsvTableConfig(DEFAULT_CSV_TABLE_CONFIG);
		setEnabled(cloned.badgeFormatting);
		setRules(toDraftRules(cloned.rules));
	};

	const save = async () => {
		if (saving() || !mounted) return;
		setSaving(true);
		try {
			await saveCsvFormatConfig({
				scope: scope(),
				enabled: enabled(),
				rules: rules(),
				isMounted: () => mounted,
				onSuccess: props.onClose,
			});
		} finally {
			if (mounted) setSaving(false);
		}
	};

	return (
		<Modal class="dialog csv-fmt-dialog" labelledBy={titleId} onClose={props.onClose}>
			<div class="csv-fmt-head">
				<div>
					<h2 id={titleId}>CSV column formatting</h2>
					<p class="csv-fmt-sub">Configure which columns render values as colored badges and how each value is styled.</p>
				</div>
				<button type="button" class="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => props.onClose()}>
					<Icon name="close" />
				</button>
			</div>

			<div class="csv-fmt-toolbar">
				<label class="csv-fmt-toggle">
					<input type="checkbox" checked={enabled()} onChange={(e) => setEnabled(e.currentTarget.checked)} />
					<span>Format matching columns as badges</span>
				</label>
				<div class="csv-fmt-presets">
					<select
						aria-label="Load a status preset"
						value=""
						onChange={(e) => {
							const id = e.currentTarget.value as CsvStatusPresetId | "";
							if (id) applyPreset(id);
							e.currentTarget.value = "";
						}}
					>
						<option value="">Load preset…</option>
						<For each={CSV_STATUS_PRESETS}>{(p) => <option value={p.id}>{p.name}</option>}</For>
					</select>
					<button type="button" onClick={resetDefaults} title="Restore default STARLIMS + Registry status rules">
						Reset defaults
					</button>
				</div>
			</div>

			<div class={["csv-fmt-body", { dimmed: !enabled() }]}>
				<Show when={rules().length} fallback={<p class="hint">No column formatting rules configured. Every CSV column will display as plain text.</p>}>
					<For each={rules()} keyed={(r) => r.id}>
						{(rule, idx) => {
							const filteredEntries = createMemo(() => {
								const r = rule();
								const q = r.search.trim().toLowerCase();
								return q ? r.entries.filter((e) => e.value.toLowerCase().includes(q) || e.tone.includes(q)) : r.entries;
							});
							const importable = createMemo(() => unmappedFromTable(rule()));
							return (
								<section class="csv-fmt-rule" aria-label={`Formatting rule ${idx() + 1}`}>
									<div class="csv-fmt-rule-head">
										<label class="csv-fmt-field csv-fmt-cols">
											<span>Column names (comma-separated)</span>
											<input
												type="text"
												data-autofocus={idx() === initialFocusIdx ? "" : undefined}
												placeholder="e.g. status, state, sample_status"
												value={rule().columnsText}
												onInput={(e) => updateRule(rule().id, (r) => ({ ...r, columnsText: e.currentTarget.value }))}
											/>
										</label>
										<label class="csv-fmt-field csv-fmt-fallback">
											<span>Unlisted values</span>
											<select
												value={rule().fallback}
												onChange={(e) => updateRule(rule().id, (r) => ({ ...r, fallback: e.currentTarget.value as BadgeTone | "none" }))}
											>
												<option value="none">Plain text (no badge)</option>
												<For each={BADGE_TONES}>{(t) => <option value={t.id}>{t.label}</option>}</For>
											</select>
										</label>
										<button
											type="button"
											class="icon-btn csv-fmt-rule-del"
											title="Remove this formatting rule"
											aria-label="Remove formatting rule"
											onClick={() => removeRule(rule().id)}
										>
											<Icon name="trash" />
										</button>
									</div>

									<div class="csv-fmt-values-bar">
										<span class="csv-fmt-values-count">
											Value styles ({rule().entries.length})
										</span>
										<Show when={showValuesSearch(rule())}>
											<input
												type="search"
												class="csv-fmt-values-search"
												placeholder="Filter values…"
												aria-label="Filter value styles"
												value={rule().search}
												onInput={(e) => updateRule(rule().id, (r) => ({ ...r, search: e.currentTarget.value }))}
											/>
										</Show>
										<span class="spacer" />
										<Show when={importable().length > 0}>
											<button type="button" onClick={() => importFromTable(rule().id)} title={`Add ${importable().join(", ")} from this table`}>
												+ Import {importable().length} from table
											</button>
										</Show>
										<button type="button" onClick={() => addEntry(rule().id)}>
											<Icon name="add" /> Value
										</button>
									</div>

									<Show when={filteredEntries().length} fallback={<p class="csv-fmt-empty">{rule().entries.length ? "No values match your filter." : "No explicit value mappings yet — unlisted values use the style above."}</p>}>
										<div class="csv-fmt-entries">
											<For each={filteredEntries()} keyed={(e) => e.id}>
												{(entry) => (
													<div class="csv-fmt-entry">
														<input
															type="text"
															placeholder="Value (e.g. Approved)"
															aria-label="Cell value"
															value={entry().value}
															onInput={(e) => updateEntry(rule().id, entry().id, { value: e.currentTarget.value })}
														/>
														<select
															aria-label={`Tone for ${entry().value || "value"}`}
															value={entry().tone}
															onChange={(e) => updateEntry(rule().id, entry().id, { tone: e.currentTarget.value as BadgeTone })}
														>
															<For each={BADGE_TONES}>{(t) => <option value={t.id}>{t.label}</option>}</For>
														</select>
														<span class="csv-fmt-preview">
															<span class={`doc-status tone-${entry().tone}`}>{entry().value.trim() || "sample"}</span>
														</span>
														<button
															type="button"
															class="icon-btn"
															title="Remove value"
															aria-label={`Remove ${entry().value || "value"}`}
															onClick={() => removeEntry(rule().id, entry().id)}
														>
															<Icon name="close" />
														</button>
													</div>
												)}
											</For>
										</div>
									</Show>
								</section>
							);
						}}
					</For>
				</Show>
				<div class="csv-fmt-add-row">
					<button type="button" onClick={addRule}>
						<Icon name="add" /> Add column rule
					</button>
				</div>
			</div>

			<div class="csv-fmt-foot">
				<Show when={state.workspace} fallback={<span class="settings-scope">Saved for you</span>}>
					<div class="csv-fmt-scope" role="radiogroup" aria-label="Where to save CSV formatting">
						<label title={workspaceReadOnly() ? "Project settings are in a read-only folder. Unlock the folder to save project settings." : undefined}>
							<input
								type="radio"
								name="csv-fmt-scope"
								disabled={workspaceReadOnly()}
								checked={scope() === "workspace"}
								onChange={() => {
									scopeTouched = true;
									setScope("workspace");
								}}
							/>
							<span>Save for this project</span>
						</label>
						<label>
							<input
								type="radio"
								name="csv-fmt-scope"
								checked={scope() === "user"}
								onChange={() => {
									scopeTouched = true;
									setScope("user");
								}}
							/>
							<span>Save for you</span>
						</label>
					</div>
				</Show>
				<span class="spacer" />
				<button type="button" onClick={() => props.onClose()}>
					Cancel
				</button>
				<button type="button" class="primary" disabled={saving()} onClick={() => void save()}>
					{saving() ? "Saving…" : "Save"}
				</button>
			</div>
		</Modal>
	);
}
