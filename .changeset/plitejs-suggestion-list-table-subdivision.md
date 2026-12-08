---
'plitejs': patch
---

Support 1x1 grid cell subdivision review and preserve `split: 'drop'` content properties when rejecting splits in Suggestion mode

- Admit stored-rectangular whole-row and whole-table cell subdivisions (including column-width subdivisions) as single `'split'` grid changes in `plitejs/authored`
- Fix undo and redo of accepted or rejected grid structural changes when cloned rows settle element ids or read active transaction verdicts
- Preserve `split: 'drop'` content properties such as `listStart` and `listRestart` when rejecting a split at the start of an element
