// Vite's `?worker` and `.css` imports (vite/client's types clash with bun-types).
declare module "*?worker" {
	const WorkerFactory: { new (): Worker };
	export default WorkerFactory;
}

declare module "*.css";
// Parts of Monaco that come without their types.
declare module "monaco-editor/languages/definitions/sql/sql" {
	export const language: import("monaco-editor/editor/editor.api").languages.IMonarchLanguage;
}
declare module "monaco-editor/editor/standalone/common/monarch/*";
declare module "monaco-editor/editor/standalone/browser/standaloneServices";
declare module "monaco-editor/platform/label/common/label";
