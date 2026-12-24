// While a diagram is drawn, what is written into elements outside the page is cleaned as if Mermaid had made them
// (cmMermaid.ts, `withMermaidRenderSandbox`). The app fills elements of its own before it puts them in the page: it
// says so here, and they are left as they are. What is written into them has been made safe already.
const made = new WeakSet<object>();

/** Marks an element as the app's own, with what is put into it before it is in the page. */
export function appMade<E extends object>(el: E): E {
	made.add(el);
	return el;
}

export function isAppMade(el: Node): boolean {
	if (made.has(el)) return true;
	const root = typeof el.getRootNode === "function" ? el.getRootNode() : null;
	return Boolean(root && made.has(root));
}
