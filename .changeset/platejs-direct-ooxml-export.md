---
'platejs': patch
---

- Compile Plate documents directly to OOXML in `exportDocx` via plugin `formats.docx` mappings without React static HTML rendering or a browser DOM, removing the `html-entities` dependency and the `color-name`, `html-to-vdom`, `juice`, `mime-types`, `virtual-dom`, and `xmlbuilder2` optional peer dependencies, and loading `katex` lazily only when exporting equations
- Replace `mammoth` and browser `DOMParser` usage in `importDocx` with a direct OPC/WordprocessingML reader that runs on the server without DOM globals, removing the `mammoth` optional peer dependency and `converter-message` from `DocxDiagnostic`
- Extend `formats.docx` mappings (`DocxNodeMapping`) with symmetric `{ encode, decode }` for element, mark, and element-property plugins, opaque `encodeBlocks`/`encodeInlines` fragments, and `contentRoot(slot)` for named-root export
- Round-trip Word footnotes through `word/footnotes.xml` when footnote plugins are installed
- Replace `DocxExportOptions.{component,presentation,stylesheet}` with optional typed `styles?: DocxExportStyles` (`DocxExportStyles`, `DocxParagraphStyle`, `DocxRunStyle`), remove `missing-static-presentation` from `DocxDiagnostic`, and omit `linkTarget` custom properties when regenerating an edited retained source
- Inherit and report Word style formatting, drop hidden text (`w:vanish`/`w:webHidden`) with a lossy diagnostic, report missing heading/link/table plugins as lossy `unsupported-content`, unwrap `w:customXml` while preserving visible text, resolve header/footer/note parts through OPC relationships, and warn without failing strict import on exclusive-mark schema repairs

**Migration:**

- Replace `stylesheet`, `presentation`, and `component` options on `exportDocx(...)` with optional typed `styles: DOCX_EXPORT_STYLES` (or omit `styles` for neutral Word defaults).
- Custom element and mark plugins exported or imported through `exportDocx(...)` and `importDocx(...)` now declare `formats.docx` (`{ encode }`, `{ decode }`, or `{ dropped }`) instead of relying on static React components or HTML intermediaries; unmapped elements and marks emit `unsupported-content` (`impact: 'lossy'`).
- Remove `color-name`, `html-to-vdom`, `juice`, `mammoth`, `mime-types`, `virtual-dom`, and `xmlbuilder2` from app dependencies if they were only installed for `platejs/docx/export` or `platejs/docx/import`.
- Remove any switch branch handling `diagnostic.code === 'converter-message'` or `diagnostic.code === 'missing-static-presentation'`.
