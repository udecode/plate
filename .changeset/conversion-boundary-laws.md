---
'platejs': patch
---

- Validate `lossPolicy` and parse `limits` upfront before plugin compilation, projection, or document assertion in HTML and Markdown serializers and parsers
- Project editor state during `editor.api.markdown.serialize()` so serializer callbacks observe the requested document and authored projection
- Validate `editor.api.markdown.parseInline()` and inline `editor.api.markdown.stream().finish()` output against the editor schema and report `markdown-schema-invalid` on invalid nodes
- Avoid false `named-root` omission warnings when `exportDocx` reuses an exact retained DOCX source containing footnotes
- Unwrap malformed navigation URLs before custom link decoders run during `importDocx`
- Compare Markdown default property values structurally in property-omission diagnostics
