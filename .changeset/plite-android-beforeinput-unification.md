---
'plitejs': patch
---

- Fix Android `beforeinput` handling in Suggestion mode across word, line, paragraph, and multi-line edits so deletions and breaks do not leave stale DOM text
- Fix Android deletions on non-DOM-synced text leaves and uncancelable autocorrect replacements so the DOM stays in sync with the document model
- Fix canceled Android structural edits to clear pending selection timers and strip placeholder characters cleanly
