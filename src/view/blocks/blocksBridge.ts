// Active BlocksView handle registry: lets the Palette panel insert templates
// and kept snippets directly into Blocks mode when active, applying undoable,
// properly indented, range-formatted edits to the text model (ADR 0002).
import { createSignal } from "solid-js";
import { activeDoc, state } from "../state";

export type BlocksBridgeHandle = {
	readonly path: string;
	/** Puts text in at the chosen block. A procedure goes behind the whole of what holds that block. */
	insertText(text: string, asProcedure?: boolean): boolean;
	openFilter?: () => boolean;
	/** Asks for a region and brings the chosen procedures there. */
	moveToRegion?: () => void;
	/** Asks for a name and puts a region around what is chosen. */
	wrapInRegion?: () => void;
	/** Gives the view the keyboard: at once, or when its structure has been read. */
	takeKeyboard?: () => void;
};

/** Whether nothing that is in use has the keyboard: nobody, the switch that led here, or the tab it is parked on when the view it was in goes. */
export const keyboardIsFree = (at: Pick<Element, "tagName" | "closest" | "isConnected"> | null) => !at || !at.isConnected || at.tagName === "BODY" || Boolean(at.closest('.mode-switch, [role="tab"]'));

/** Groups whose Blocks view is to have the keyboard, and is not there yet. */
const keyboardFor = new Set<number>();

const blocksHandles: Record<number, BlocksBridgeHandle | undefined> = {};
const [blocksBridgeVersion, setBlocksBridgeVersion] = createSignal(0);

export function registerBlocksView(group: number, handle: BlocksBridgeHandle | undefined) {
	if (handle) {
		blocksHandles[group] = handle;
		if (keyboardFor.delete(group)) handle.takeKeyboard?.();
	}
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

/** Gives the keyboard to a group's Blocks view, now or as soon as it is there. */
export function focusBlocks(group: number) {
	const handle = blocksHandles[group];
	if (handle) handle.takeKeyboard?.();
	else keyboardFor.add(group);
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
