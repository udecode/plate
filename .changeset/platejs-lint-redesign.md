---
'platejs': patch
---

Fix inline-void projection, stale same-transaction fixes, write-permission checks, and async teardown in `platejs/lint`, and add session `dismiss`, `range`, flattened overlap paint, labeled `LintFix`, and array `at()`.

**Migration:**

- Read `lint.api.at()` as `readonly LintFinding[]` instead of `LintFinding | null`.
- Read `fix.text` (and optional `fix.label`) from each `LintFix` entry in `finding.fixes`.
- Replace `[data-lint-id]` queries with `lint.api.range(finding.id)`.
