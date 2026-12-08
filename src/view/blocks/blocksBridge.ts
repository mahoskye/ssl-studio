// Active BlocksView handle registry: lets the Palette panel insert templates
// and kept snippets directly into Blocks mode when active, applying undoable,
// properly indented, range-formatted edits to the text model (ADR 0002).
import { createSignal } from "solid-js";
import { activeDoc, state } from "../state";

export type BlocksBridgeHandle = {
	readonly path: string;
	insertText(text: string): boolean;
	openFilter?: () => boolean;
};

const blocksHandles: Record<number, BlocksBridgeHandle | undefined> = {};
const [blocksBridgeVersion, setBlocksBridgeVersion] = createSignal(0);

export function registerBlocksView(group: number, handle: BlocksBridgeHandle | undefined) {
	if (handle) blocksHandles[group] = handle;
	else delete blocksHandles[group];
	setBlocksBridgeVersion((v) => v + 1);
}

/** Identity-checked unregistration: clears `group` only when `handle` is still the registered instance. */
export function unregisterBlocksView(group: number, handle: BlocksBridgeHandle): boolean {
	if (blocksHandles[group] !== handle) return false;
	delete blocksHandles[group];
	setBlocksBridgeVersion((v) => v + 1);
	return true;
}

/**
 * Returns the active group's mounted BlocksView handle only when the editor view
 * is showing Blocks mode for the active non-binary document.
 */
export function activeBlocksView(): BlocksBridgeHandle | undefined {
	blocksBridgeVersion();
	if (state.centerView !== "editors") return undefined;
	const group = state.groups[state.activeGroup];
	if (!group || group.mode !== "blocks" || !group.active) return undefined;
	const handle = blocksHandles[state.activeGroup];
	if (!handle || handle.path !== group.active) return undefined;
	const doc = activeDoc();
	if (!doc || doc.binary || doc.path !== handle.path) return undefined;
	return handle;
}
