---
'@platejs/cli': patch
---

Add `--json` output mode to `plate codemod` emitting one machine-readable JSON summary (including `CodemodDiagnostic` entries and `package.json` changes) to stdout while implying non-interactive mode, routing install output to stderr, and rejecting `--print`.
