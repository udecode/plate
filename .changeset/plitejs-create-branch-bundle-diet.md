---
'plitejs': minor
'platejs': minor
---

Replace `editor.branch(options?)` with standalone `createBranch(editor, options?)` (exported from `plitejs` and `platejs` roots) and lazily host authored settlement transforms, cutting bare `createEditor()` browser bundles by ~209 KB minified (~53 KB gzipped). Also harden lens transaction read wrappers to fail closed on unlisted methods.
