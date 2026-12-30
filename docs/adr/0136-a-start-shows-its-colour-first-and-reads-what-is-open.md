# ADR 0136: A start shows its colour first, and reads what is open

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent, for two open findings.

## Context

- **White.** On Windows the window stood white for some 0.7 s as it opened, in a
  dark theme too, while the system's browser part (WebView2) started. After that
  the page draws the frame in the last colours by itself. The framework has no
  setting for the colour of a window or of an empty page.
- **Slow.** The page's scripts and styles are handed to the window one after
  another. All of them came before anything of the app was drawn: 10.06 MB, with
  every panel and editor, open or not.

## Decision

1. **The window is made in the tray's colour.** The page tells the app that
   colour when a theme is put on, and the app keeps it in `window-colour.json`
   with its other state. The page's own store cannot be read before the page.
2. **Windows is asked itself**, as it is for the keyboard and the icon. WebView2
   takes the colour of an empty page from `WEBVIEW2_DEFAULT_BACKGROUND_COLOR`,
   set before the page is made. The window gets a brush of that colour. Whatever
   fails in this, the window opens as it did.
3. **The window is never hidden to wait for the page.** One that stays hidden
   because the page failed is far worse than a white one, and a start that shows
   nothing looks longer than it is.
4. **What the first window can do without comes after it.** `src/view/pieces.ts`
   names those parts: the editors of documents, tables, plans and blocks, the
   terminal, Settings, the agent, and most panels.
5. **They all come right after the window is drawn**, asked for or not. After
   that nothing is read from beside the page, so an update that replaces the
   files under a running app does no harm.
6. **Nothing is lost for coming late.** A file gets its tab once its view is
   there. A command waits for the part that it opens. A panel gets the keyboard
   as it comes, unless that went elsewhere meanwhile. A part that cannot be read
   says so in its place.
7. **Style sheets stay in the first page**, in one order (`src/view/styles.ts`).
   One that came with its view would stand after all others and win over them.
8. **Monaco stays whole.** Its suggestions in grey were left out at first, a third
   of a megabyte that the app has no use for. The list of completions leans on
   them and did not open any more.

## Consequences

- 8.06 MB are read before the first drawing, 2 MB less. `test/firstPage.test.ts`
  holds it under 8.4 MB: one plain import of a part that is to come late puts it
  back.
- `held: true` in a test of the running app keeps the late parts back until
  `letCome()`. That is how to see what a person meets who is faster than they are.
- Monaco is 4 MB of what is left. The first tab is most often a script, so it
  stays.
- The very first start, and one after a theme whose tray is not a `#rrggbb`
  colour, are white as before.
- A program started from the app's terminal may find the variable of point 2 set.
  It matters only to one that uses WebView2 and sets no colour of its own.
- Linux and macOS open as they did, with less to read.
