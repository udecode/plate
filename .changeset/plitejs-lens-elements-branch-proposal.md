---
'plitejs': patch
---

Upgrade `EditorLens` with document-scoped `prepare`, context-aware `roots.allow(root, ctx)`, and recursive `elements.where` pruning; add `proposal` metadata and returned `changeId` to `EditorBranch.merge()` with same-lens authored targets; speed up `editor.branch()` forks via shared immutable document stores.
