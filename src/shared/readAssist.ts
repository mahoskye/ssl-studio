// Pure priority helper for Markdown reading highlight (Live & Read modes).
// When the editor cursor is active in Live mode, the cursor sets a minimum lit floor:
// - cursor at line 20, mouse at line 30 -> lit up to line 30 (reading ahead)
// - cursor at line 20, mouse at line 10 -> stays lit up to line 20 (cursor floor)

/**
 * Computes the last bright (un-dimmed) unit index, or `null` when nothing should be dimmed.
 * - `cursorIndex`: active cursor/selection unit index when the Live editor has focus (`null` in Read mode or when unfocused).
 * - `pointerIndex`: unit index under the mouse pointer (`null` when mouse is outside or above content).
 */
export function resolveReadAssistActiveIndex(options: {
	enabled: boolean;
	unitCount: number;
	cursorIndex: number | null;
	pointerIndex: number | null;
}): number | null {
	if (!options.enabled || !Number.isFinite(options.unitCount)) return null;
	const count = Math.floor(options.unitCount);
	if (count <= 0) return null;
	const clamp = (idx: number) => Math.max(0, Math.min(count - 1, Math.trunc(idx)));
	const cur = options.cursorIndex !== null && Number.isFinite(options.cursorIndex) ? clamp(options.cursorIndex) : null;
	const ptr = options.pointerIndex !== null && Number.isFinite(options.pointerIndex) ? clamp(options.pointerIndex) : null;
	if (cur !== null && ptr !== null) return Math.max(cur, ptr);
	if (cur !== null) return cur;
	if (ptr !== null) return ptr;
	return null;
}
