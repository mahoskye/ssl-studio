# ADR 0136: The window has its colour before its page

**Status:** Accepted
**Date:** 2026-12-29
**Decided by:** the agent, for an open finding.

## Context

On Windows the window stood white for some 0.7 s as it opened, in a dark theme
too, while the system's browser part (WebView2) started. After that the page
draws the frame in the last colours by itself. The framework has no setting for
the colour of a window or of an empty page.

## Decision

1. **The window is made in the tray's colour.** The page tells the app that
   colour when a theme is put on, and the app keeps it in `window-colour.json`
   with its other state. The page's own store cannot be read before the page.
2. **Windows is asked itself**, as it is for the keyboard and the icon. WebView2
   takes the colour of an empty page from `WEBVIEW2_DEFAULT_BACKGROUND_COLOR`,
   set before the page is made. The window gets a brush of that colour.
3. **The window is never hidden to wait for the page.** One that stays hidden
   because the page failed is far worse than a white one, and a start that shows
   nothing looks longer than it is.
4. Whatever fails in this, the window opens as it did.

## Consequences

- The very first start, and one after a theme whose tray is not a `#rrggbb`
  colour, are white as before.
- A program started from the app's terminal may find that variable set. It
  matters only to one that uses WebView2 and sets no colour of its own.
- Linux and macOS are as they were: the finding is about Windows.
