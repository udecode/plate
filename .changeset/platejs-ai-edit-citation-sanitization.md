---
'platejs': patch
---

- Extend `platejs/ai` `createCitationSources` (`finalize` and `sanitizeEdits`) and export `stripCitationMarkers` to strip or remap inline `[n]` citation markers across structured `EditorEditItem` payloads and ungrounded assistant prose markers while preserving code blocks, escaped brackets, and Markdown links.
