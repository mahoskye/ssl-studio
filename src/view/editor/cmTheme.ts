// CodeMirror 6 theme wired directly to SSL Studio's OKLCH theme CSS variables
// so all 25 built-in Warm Material themes (including Split Warm) and custom
// VS Code themes render Markdown Live Preview with guaranteed WCAG AA contrast.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { FOOTNOTES } from "../../shared/markdownBlocks";

export const cmStudioTheme = EditorView.theme({
	"&": {
		backgroundColor: "transparent",
		color: "var(--editor-fg, var(--fg))",
		fontFamily: "var(--read-font, var(--ui-font))",
		fontSize: "calc(var(--code-size) + 1.5px)",
		lineHeight: "1.65",
		height: "100%",
	},
	"&.cm-focused": {
		outline: "none",
	},
	".cm-scroller": {
		fontFamily: "inherit",
		lineHeight: "inherit",
		overflow: "visible",
	},
	".cm-content": {
		padding: "8px 0 36vh",
		caretColor: "var(--editor-accent, var(--accent))",
		minHeight: "260px",
	},
	".cm-line": {
		padding: "1px 2px",
	},
	".cm-cursor, .cm-dropCursor": {
		borderLeftColor: "var(--editor-accent, var(--accent))",
		borderLeftWidth: "2px",
	},
	// As exact as CodeMirror's own rule for an editor with the keyboard, which is lavender in every theme and won over a shorter one.
	"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
		backgroundColor: "color-mix(in srgb, var(--editor-accent, var(--accent)) 24%, transparent)",
	},
	".cm-activeLine": {
		backgroundColor: "transparent",
	},
	".cm-gutters": {
		backgroundColor: "transparent",
		color: "var(--editor-muted, var(--muted))",
		border: "none",
		paddingRight: "6px",
	},
	".cm-activeLineGutter": {
		backgroundColor: "transparent",
	},
	".cm-foldGutter .cm-gutterElement": {
		padding: "0 2px",
		display: "flex",
		alignItems: "center",
		justifyContent: "center",
		cursor: "pointer",
		opacity: "0",
		transition: "opacity 120ms ease, color 120ms ease",
		fontSize: "12px",
		userSelect: "none",
	},
	".cm-foldGutter:hover .cm-gutterElement, .cm-foldGutter .cm-gutterElement[data-folded='true']": {
		opacity: "0.75",
	},
	".cm-foldGutter .cm-gutterElement:hover": {
		opacity: "1",
		color: "var(--editor-strong, var(--strong-fg))",
	},
	".cm-foldPlaceholder": {
		backgroundColor: "var(--input-bg)",
		color: "var(--muted)",
		border: "1px solid var(--border)",
		borderRadius: "var(--radius-sm)",
		padding: "0 5px",
		margin: "0 4px",
		fontSize: "0.85em",
		cursor: "pointer",
	},
	".cm-searchMatch": {
		backgroundColor: "color-mix(in srgb, var(--warning) 28%, transparent)",
		borderRadius: "2px",
	},
	".cm-searchMatch.cm-searchMatch-selected": {
		backgroundColor: "color-mix(in srgb, var(--editor-accent, var(--accent)) 36%, transparent)",
		outline: "1px solid var(--editor-accent, var(--accent))",
	},
	// The find bar itself is in findBar.css.
	".cm-panels": {
		backgroundColor: "var(--side-bg)",
		color: "var(--side-fg)",
		borderBottom: "1px solid var(--border)",
		zIndex: "6",
	},
	".cm-panels.cm-panels-top": {
		position: "sticky",
		top: "0",
		borderBottom: "1px solid var(--border)",
	},
	".cm-panels.cm-panels-bottom": {
		borderTop: "1px solid var(--border)",
	},
	// Autocomplete popup ([[wikilinks]], [[doc#headings]], ](links), [!callouts]).
	".cm-tooltip": {
		backgroundColor: "var(--side-bg)",
		color: "var(--side-fg)",
		border: "1px solid var(--input-border)",
		borderRadius: "var(--radius-lg)",
		boxShadow: "var(--shadow)",
		fontFamily: "var(--ui-font)",
		fontSize: "var(--text-base)",
		overflow: "hidden",
		zIndex: "58",
	},
	".cm-tooltip.cm-tooltip-autocomplete > ul": {
		fontFamily: "var(--ui-font)",
		maxHeight: "260px",
		minWidth: "240px",
		padding: "4px",
	},
	".cm-tooltip-autocomplete ul li": {
		display: "flex",
		alignItems: "baseline",
		gap: "8px",
		padding: "5px 8px",
		borderRadius: "var(--radius-sm)",
	},
	".cm-tooltip-autocomplete ul li[aria-selected]": {
		backgroundColor: "var(--selected)",
		color: "var(--strong-fg)",
	},
	".cm-tooltip-autocomplete.cm-list-offered ul li[aria-selected]": {
		backgroundColor: "transparent",
		color: "inherit",
	},
	".cm-completionDetail": {
		marginLeft: "auto",
		fontStyle: "normal",
		fontSize: "var(--text-sm)",
		color: "var(--muted)",
	},
	".cm-completionMatchedText": {
		textDecoration: "none",
		fontWeight: "600",
		color: "var(--accent)",
	},
});

/** The language of a document, read as `reader` in `markdownBlocks.ts` reads it. */
export const cmMarkdown = markdown({ base: markdownLanguage, extensions: FOOTNOTES, addKeymap: false, pasteURLAsLink: false });

export const cmMarkdownHighlight = syntaxHighlighting(
	HighlightStyle.define([
		{ tag: tags.heading, color: "var(--editor-strong, var(--strong-fg))", fontWeight: "600" },
		{ tag: tags.strong, color: "var(--editor-strong, var(--strong-fg))", fontWeight: "700" },
		{ tag: tags.emphasis, fontStyle: "italic" },
		{ tag: tags.strikethrough, textDecoration: "line-through", opacity: "0.75" },
		{ tag: tags.link, color: "var(--editor-accent, var(--accent))" },
		{ tag: tags.url, color: "var(--editor-muted, var(--muted))" },
		{ tag: tags.monospace, fontFamily: "var(--code-font)", fontSize: "0.9em" },
		{ tag: tags.quote, color: "var(--editor-muted, var(--muted))" },
		{ tag: tags.processingInstruction, color: "var(--editor-muted, var(--muted))", opacity: "0.6" },
		{ tag: tags.meta, color: "var(--editor-muted, var(--muted))", opacity: "0.65" },
		{ tag: tags.comment, color: "var(--editor-muted, var(--muted))", fontStyle: "italic" },
		{ tag: tags.keyword, color: "var(--editor-accent, var(--accent))" },
		{ tag: tags.string, color: "var(--ok, var(--fg))" },
		{ tag: tags.number, color: "var(--info, var(--fg))" },
	]),
);
