---
'platejs': patch
---

Fix Unicode case-folding offsets and matching in `platejs/search` (`findTextMatches`) and `platejs/workspace/query` (`splitSearchHighlights`, `buildSearchSnippet`) for Turkish `İ`, Greek final sigma, and astral cased pairs
