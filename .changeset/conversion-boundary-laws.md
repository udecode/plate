---
'platejs': patch
---

- Validate `lossPolicy` and parse `limits` upfront before plugin compilation, browser DOM lookup, projection, or document assertion across HTML and Markdown serializers, parsers, and `parsePlaceholders`
- Accept `EditorView` instances in `exportDocx` alongside root `Editor` instances
- Project editor state during `editor.api.markdown.serialize()` so serializer callbacks observe the requested document and authored projection
- Enforce `maxBytes` on untrimmed input in `editor.api.markdown.parseInline()` and inline `editor.api.markdown.stream()`, and validate both preview and final inline output against the editor schema (`markdown-schema-invalid`)
- Avoid false `named-root` omission warnings when `exportDocx` reuses an exact retained DOCX source
- Unwrap malformed navigation URLs and trim link URLs before custom link decoders run during `importDocx`
- Compare Markdown default property values structurally in property-omission diagnostics
