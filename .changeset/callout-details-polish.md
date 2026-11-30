---
'platejs': patch
---

- Add `BaseDetailsPlugin.update.toggle()`, return `boolean` atomically from `wrap` and `unwrap` with schema and lock pre-checks, and defer `reveal`, `insert`, and `wrap` view-store opens until transaction end without leaking guards or mutating during `editor.can` dry runs.
- Forward `callout.variant` through DOCX export and add `DocxCalloutVariantStyle` (`DocxExportStyles['callout']['variants']`) for neutral caller-supplied callout variant shading and left accent borders.
