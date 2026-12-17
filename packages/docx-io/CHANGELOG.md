# @platejs/docx-io

## 53.5.11

### Patch Changes

- [#5478](https://github.com/udecode/plate/pull/5478) by [@zbeyens](https://github.com/zbeyens) –
  - Update `xmlbuilder2` to `^4.1.0` so DOCX export no longer pins `js-yaml` 3.x (`3.14.1`), and reject non-XML input in `parseOmml` so `data-equation-omml` cannot reach `xmlbuilder2`'s YAML parser. Refresh existing lockfiles so `js-yaml` resolves to `4.3.2` or later. Node.js users need version 20 or later.

## 53.5.9

### Patch Changes

- [#5404](https://github.com/udecode/plate/pull/5404) by [@seb-mynotary](https://github.com/seb-mynotary) –
  - Fix the export of flat lists whose indent sits on the block wrapping the list, as `BaseIndentPlugin` renders it: every item came out at level 0. The `ul`/`ol` case now reads the indent from that block when the list itself carries none.
  - Fix a numbered list restarting at 1 when its `<ol>` carries a `start` attribute, as `BlockListStatic` writes `listStart`: the converter only read `data-start`. A list interrupted by a paragraph now keeps its numbering.

## 53.5.5

### Patch Changes

- [#5333](https://github.com/udecode/plate/pull/5333) by [@zbeyens](https://github.com/zbeyens) –
  - Stop writing an extra blank paragraph after each image, and after any other void element, when exporting to DOCX.

## 53.5.4

### Patch Changes

- [#5331](https://github.com/udecode/plate/pull/5331) by [@zbeyens](https://github.com/zbeyens) –
  - Preserve images and formatted captions inside table cells and list items when exporting to DOCX.
  - Keep continuation paragraphs separate within a list item without adding extra list markers.
  - Fit images within their table cell or list text width and preserve the image paragraph indentation.

## 53.5.1

### Patch Changes

- [#5232](https://github.com/udecode/plate/pull/5232) by [@yulman2207](https://github.com/yulman2207) –
  - Fix tables nested in table cells missing from the exported DOCX.
  - Fix invalid DOCX output for a table cell that holds only a skipped image, such as a WebP.

## 53.5.0

### Minor Changes

- [#5233](https://github.com/udecode/plate/pull/5233) by [@vincent69001](https://github.com/vincent69001) –
  - Add `paragraphSpacing` and `headingSpacing` to `exportToDocx`, `exportEditorToDocx`, `editor.api.docxExport.exportToBlob`, `editor.tf.docxExport.exportAndDownload` and `htmlToDocxBlob` to set the space Word adds around paragraphs and headings, in twentieths of a point. Without them the file is unchanged.

## 53.4.0

### Minor Changes

- [#5193](https://github.com/udecode/plate/pull/5193) by [@vincent69001](https://github.com/vincent69001) –
  - Add `pageNumber` to `exportToDocx`, `exportEditorToDocx`, `editor.api.docxExport.exportToBlob` and `editor.tf.docxExport.exportAndDownload` to number the pages in a footer.

## 53.3.17

### Patch Changes

- [#5161](https://github.com/udecode/plate/pull/5161) by [@vincent69001](https://github.com/vincent69001) – Fix `<br>` export: Word for Mac no longer labels it as a text wrapping break, and Word no longer stretches the justified line that ends with it, a setting that applies to the whole document.

- [#5150](https://github.com/udecode/plate/pull/5150) by [@vincent69001](https://github.com/vincent69001) – Fix DOCX export losing marks on text that carries several marks (for example bold and italic) and leaking a mark onto the text that follows it

## 53.3.16

### Patch Changes

- [#5148](https://github.com/udecode/plate/pull/5148) by [@zbeyens](https://github.com/zbeyens) – Fix DOCX export failures with quoted font names in inline styles.

- [#5145](https://github.com/udecode/plate/pull/5145) by [@vincent69001](https://github.com/vincent69001) – Fix `line-height` export: `px`, `pt`, `cm` and `in` values become an absolute line height, `%` and unitless values a line multiplier that no longer scales with the font size.

## 53.3.10

### Patch Changes

- [`dfe6805`](https://github.com/udecode/plate/commit/dfe680559e9167b0e8aaf462488467783d4abc5b) by [@github-actions[bot]](https://github.com/github-actions%5Bbot%5D) – Preserve equation output while ignoring unrelated XML

## 53.3.2

### Patch Changes

- [#5053](https://github.com/udecode/plate/pull/5053) by [@zbeyens](https://github.com/zbeyens) – Skip remote image URLs by default during DOCX export.

  **Migration:** Convert trusted remote images to data URIs before calling `htmlToDocxBlob`, or pass `allowRemoteImages: true` only when the HTML source is trusted.

## 53.1.0

### Minor Changes

- [#4997](https://github.com/udecode/plate/pull/4997) by [@WilliamPeralta](https://github.com/WilliamPeralta) – Forward two dropped options in `exportToDocx`:

  - **`pageSize`** — the html-to-docx engine accepts a page size, but `exportToDocx` only forwarded `margins` and `orientation`, so the document was always the default (US Letter). You can now pass e.g. `pageSize: { width: 11906, height: 16838 }` to export A4.
  - **`fontFamily`** — it was only applied to the serialized HTML (and only when an `EditorStaticComponent` was provided), so the document default font was never set and Word fell back to Times New Roman. It now also sets the document default font (`documentOptions.font`).

## 53.0.8

### Patch Changes

- [#4991](https://github.com/udecode/plate/pull/4991) by [@WilliamPeralta](https://github.com/WilliamPeralta) – Fix `exportToDocx` adding blank paragraphs at the top of the document. `wrapHtmlForDocx` emitted a `<!DOCTYPE html>` and indented the template; html-to-docx (html-to-vdom) keeps the DOCTYPE and the whitespace-only text nodes between tags and renders each as a blank paragraph. The wrapper now emits tight markup with no DOCTYPE.

## 53.0.0

## 52.3.10

### Patch Changes

- [#4897](https://github.com/udecode/plate/pull/4897) by [@zbeyens](https://github.com/zbeyens) – Fix declaration bundling by restoring the workspace `platejs` build edge during package builds

## 52.3.8

### Patch Changes

- [#4891](https://github.com/udecode/plate/pull/4891) by [@zbeyens](https://github.com/zbeyens) –
  - Fix `htmlToDocxBlob` failing TypeScript 6 `BlobPart` checks when wrapping generated `Uint8Array` output.

## 52.3.6

### Patch Changes

- [#4876](https://github.com/udecode/plate/pull/4876) by [@zbeyens](https://github.com/zbeyens) –

  - Fixed Mammoth comment preprocessing so block-level comment text keeps spacing instead of collapsing words together during DOCX import.

- [#4876](https://github.com/udecode/plate/pull/4876) by [@zbeyens](https://github.com/zbeyens) –

  - Fixed `decimal-bracket-end` ordered lists to keep decimal DOCX numbering instead of falling back to the package default ordered style.

- [#4876](https://github.com/udecode/plate/pull/4876) by [@zbeyens](https://github.com/zbeyens) –
  - Fixed HTML-to-DOCX list rendering so whitespace-only nodes around list items no longer drop visible list item text in generated documents.

## 52.2.0

### Minor Changes

- [#4814](https://github.com/udecode/plate/pull/4814) by [@felixfeng33](https://github.com/felixfeng33) – Add DOCX import/export package:

  **Import:**

  - `importDocx`: Convert DOCX files to Plate nodes with comment extraction

  **Export:**

  - `exportToDocx`: Convert Plate content to DOCX blob
  - `downloadDocx`: Download DOCX files
  - `exportEditorToDocx`: Export and download in one call
  - `DocxExportPlugin`: Plugin with `editor.api.docxExport` and `editor.tf.docxExport` methods
  - `DOCX_EXPORT_STYLES`: Default CSS styles for Word rendering

  **DOCX Static Components** (in existing static files):

  - `CalloutElementDocx`
  - `CodeBlockElementDocx`, `CodeLineElementDocx`, `CodeSyntaxLeafDocx`
  - `ColumnElementDocx`, `ColumnGroupElementDocx`
  - `EquationElementDocx`, `InlineEquationElementDocx`
  - `TocElementDocx`
