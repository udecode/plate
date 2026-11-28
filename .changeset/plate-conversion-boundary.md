---
'platejs': patch
---

- Add optional `continuation` callback (`({ ...context, block, properties })`) on `HtmlElementPropertyCreateRule` (`createsElement: true`) to merge schema-admitted properties onto non-nested trailing blocks inside multi-block HTML items
- Preserve GitHub code wrappers, custom element and mark wrappers, standalone `<br>` blank lines, embedded images inside `<p>` and `<span>`, and `white-space: pre` spacing when parsing or pasting multi-block HTML lists, and keep display equations as block elements in continuation blocks of list items
- Report `html-unsupported-content` (`action: 'replaced'` or `'unwrapped'`, `kind: 'element'`, `impact: 'lossy'`) when a `createsElement` HTML mapping replaces or unwraps an unsupported leading block, matching Markdown list loss reporting; parse board clipboard HTML with `lossPolicy: 'allow'`
- Reuse compiled plain-text mappings across repeated `serializePlainText(editor)` calls and align `projection` JSDoc with runtime behavior
- Narrow `DocxExportResult` to warnings-only on success and an error-first tuple on failure, export `DocxErrorDiagnostic` and `DocxWarningDiagnostic` from `platejs/docx/export`, add `impact` to `missing-static-presentation`, `lossy-content`, and `resource-omitted` DOCX diagnostics, and classify unwrapped script-capable links and alt- or caption-preserving script-URL images as `impact: 'lossless'` on DOCX export

**Migration:**

- Strict `editor.api.html.parse(...)` and `importDocx(...)` callers (`lossPolicy: 'reject'`, the default) that parse HTML or Word lists containing unsupported leading headings, code blocks, blockquotes, or un-listable blocks now receive `ok: false` with `html-unsupported-content`; pass `{ lossPolicy: 'allow' }` when lossy fallback is desired.
- `DocxExportResult` now narrows `ok: true` to `readonly DocxWarningDiagnostic[]` and `ok: false` to `readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]]`, and `missing-static-presentation`, `lossy-content`, and `resource-omitted` diagnostics now require `impact`.
