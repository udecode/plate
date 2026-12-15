---
'platejs': patch
---

- Confine `commitBranch` receipts to the active lens view, refuse read-only targets with `'locked'`, and remove duplicate mutation-budget evaluation in `editor_edit`.
- Forward `budget` on initial mount and `recordProviders` through `useEditorAgent`.
- Honor pinned named roots in `editor_list_comments({ blockId })` and per-turn fresh lenses in `createSyncServerAgent` presence checks.
- Enforce `additionalProperties: false` in editor tool input validation and preserve custom `blocks` schemas in `registerEditorTools` fallback catalogs.
