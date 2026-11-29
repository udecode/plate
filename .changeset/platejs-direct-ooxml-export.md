---
'platejs': patch
---

- Compile Plate documents directly to OOXML in `exportDocx` via plugin `formats.docx` mappings without React static HTML rendering or a browser DOM, removing the `html-entities` dependency and the `color-name`, `html-to-vdom`, `juice`, `mime-types`, `virtual-dom`, and `xmlbuilder2` optional peer dependencies, and loading `katex` lazily only when exporting equations
- Extend `formats.docx` mappings (`DocxNodeMapping`) with `{ encode }` for element, mark, and element-property plugins, opaque `encodeBlocks`/`encodeInlines` fragments, and `contentRoot(slot)` for named-root export
- Replace `DocxExportOptions.{component,presentation,stylesheet}` with optional typed `styles?: DocxExportStyles` (`DocxExportStyles`, `DocxParagraphStyle`, `DocxRunStyle`), remove `missing-static-presentation` from `DocxDiagnostic`, and omit `linkTarget` custom properties when regenerating an edited retained source

**Migration:**

- Replace `stylesheet`, `presentation`, and `component` options on `exportDocx(...)` with optional typed `styles: DOCX_EXPORT_STYLES` (or omit `styles` for neutral Word defaults).
- Custom element and mark plugins exported through `exportDocx(...)` now declare `formats.docx` (`{ encode }` or `{ dropped }`) instead of relying on static React components; unmapped elements and marks emit `unsupported-content` (`impact: 'lossy'`).
- Remove `color-name`, `html-to-vdom`, `juice`, `mime-types`, `virtual-dom`, and `xmlbuilder2` from app dependencies if they were only installed for `exportDocx`.
