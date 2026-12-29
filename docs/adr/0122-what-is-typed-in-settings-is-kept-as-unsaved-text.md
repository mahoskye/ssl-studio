# ADR 0122: What is typed in Settings and Customizations is kept as unsaved text

**Status:** Accepted
**Date:** 2026-12-28
**Decided by:** the agent, after tests in the running app (delegated by the
user's request to mend what the audit turns up; VS Code is the measure).

Extends [ADR 0042](0042-closing-keeps-unsaved-work-and-asks-nothing.md) (closing keeps unsaved
work).

## Context

- Settings as JSON, skills, agents, prompts and servers are typed in boxes of
  their own, not in an editor with a document. Another tab in front, or "Back
  to Settings UI", took the box away and the text with it, without a word.
- A setting that was switched off and on again stayed in the settings file with
  its default, and was marked as changed.

## Decision

- **Text typed there is unsaved text as that of a file is.** It is there when
  one comes back, also after the app was closed. The tab, the scope, the
  section and the card say so. Environment values and headers of a server are
  not kept, since they can hold secrets; they come from the file again.
- **One file has one unsaved text**, also where two scopes show it.
- **A save does not go over what the file has become meanwhile without asking:**
  "Overwrite what is on disk", "Reload from disk" or "Cancel", in the same
  words for JSON, skills and servers.
- **A default is left out of one's own settings file**, and taken out where it
  stood. **In a project's file it is written**, since it holds for a colleague
  whose own setting is another one. "Reset" takes it out there.

## Consequences

- The app holds text for files it has not opened as documents
  (`src/view/settings/drafts.ts`). It lies with the unsaved text of files.
- A project's settings file can have a value that is the default today.
