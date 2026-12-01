---
'platejs': patch
---

- Validate `parseHtml` options before browser DOM or `linkedom` setup and validate `importDocx` options before `AbortSignal` checks so invalid `lossPolicy` and `limits` always throw `TypeError`.
- Report `schema-repair` and `decode-failed` diagnostics when fitting imported DOCX `word/comments.xml` bodies instead of repairing silently or throwing uncaught schema errors, and clarify the DOCX omitted-image diagnostic message.
- Skip `DOMParser` in `WordPastePlugin` for non-Office HTML clipboard payloads and classify `platejs/docx/import` and `platejs/docx/export` as headless Node entrypoints.
