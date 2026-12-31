---
'platejs': patch
---

Fix `serializeMarkdownPreservingSpans` returning stale span fidelity and offsets when an adjacent edit changes how an untouched neighbor block parses.
