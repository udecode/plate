---
'platejs': patch
---

- Accept a single map or a non-empty tuple of `defineFormats(...)` calls (`PluginFormatMapInput`) on `formats` in plugin constructors and `.extend()`, evaluate callback `formats` in `.extend()`, and remove `formats: null` from plugin types.
- Support priority-ordered Markdown element encoders, mark decoders, and mark `wrap` writers (`priority?: number`) with `undefined` decline fallthrough, operation-scoped leaf wrapping, and equal-priority conflict errors for duplicate element encoders and cross-owner overlapping mark writers.
- Compose element `plainText` encoders with multi-property element-property wrappers so `BaseListPlugin` preserves list markers on headings, blockquotes, code blocks, and other configured targets.
- Add `DocxNodeMappingInput` tuples for multi-property plugins and reject duplicate DOCX declarations targeting the same element, mark, or `(plugin, property)`.
- Remove leaked internal format-mapping type exports `PluginProductNodeMappingRegistry`, `PluginSelfHtmlMappingMap`, and `PluginForeignHtmlMappingMap`.
