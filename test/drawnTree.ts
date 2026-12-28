// What a component draws, for tests without a page: the elements as they are made (`__sslCaptureJsx`, setupSolid.ts), in
// the order of the page. A picture of one moment: draw it again after a change.
import { createRoot, For, Show } from "solid-js";

export type Drawn = { type: string; props: any };

/** The elements that are there now. Of the components in it only those that are named are drawn too. */
export function elementsOf(node: any, components: readonly string[] = []): Drawn[] {
	const inside = (each: any) => elementsOf(each, components);
	if (Array.isArray(node)) return node.flatMap(inside);
	if (!node?.props) return [];
	const { type, props } = node;
	if (type === Show) return inside(!props.when ? props.fallback : typeof props.children === "function" ? props.children(props.keyed ? props.when : () => props.when) : props.children);
	// Each item is handed over as it is, or as something to ask for it where the list is keyed in a way of its own.
	if (type === For) return props.each?.length ? props.each.flatMap((item: unknown, i: number) => inside(props.children(props.keyed === undefined || props.keyed === true ? item : () => item, () => i))) : inside(props.fallback);
	if (typeof type === "function") return components.includes(type.name) ? inside(type(props)) : inside(props.children);
	return [node, ...inside(props.children)];
}

/** Draws it, and gives what it draws with what puts it away again. */
export function draw<T>(what: () => T): [drawn: T, end: () => void] {
	const g = globalThis as any;
	const was = g.__sslCaptureJsx;
	g.__sslCaptureJsx = true;
	try {
		return createRoot((end) => [what(), end] as [T, () => void]);
	} finally {
		if (was === undefined) delete g.__sslCaptureJsx;
		else g.__sslCaptureJsx = was;
	}
}

/** The words on an element and on all in it. */
export const wordsOf = (node: any): string => (Array.isArray(node) ? node.map(wordsOf).join("") : typeof node === "string" || typeof node === "number" ? String(node) : node?.props ? (node.type === Show && !node.props.when ? wordsOf(node.props.fallback) : wordsOf(node.props.children)) : "");
