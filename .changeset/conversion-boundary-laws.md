---
'platejs': patch
---

- Validate `lossPolicy`, `projection`, and parse `limits` upfront before plugin compilation, browser DOM lookup, or document assertion across HTML, Markdown, Plain Text, Static HTML, and DOCX entrypoints
- Validate `mode` and `incompleteLinks` upfront in `editor.api.markdown.stream()` and enforce detached/live-editor `plugins` validation in `serializePlainText`
- Accept `EditorView` instances in `exportDocx` alongside root `Editor` instances
- Project editor state during `editor.api.markdown.serialize()` so serializer callbacks observe the requested document and authored projection
- Enforce `maxBytes` on untrimmed input in `editor.api.markdown.parseInline()` and inline `editor.api.markdown.stream()`, and validate both preview and final inline output against the editor schema (`markdown-schema-invalid`)
- Avoid false `named-root` omission warnings when `exportDocx` reuses an exact retained DOCX source
- Unwrap malformed navigation URLs, trim link URLs before custom link decoders run, and omit raw unsafe URLs from diagnostic messages during `importDocx`
- Narrow `WordPastePlugin` Office-HTML marker detection so non-Office HTML containing `"mso"` substrings skips `DOMParser`
- Compare Markdown default property values structurally in property-omission diagnostics
