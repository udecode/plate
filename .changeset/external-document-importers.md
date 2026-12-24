---
'platejs': patch
---

- Add standalone tree-shakeable external JSON importers (`importTiptap`, `importProseMirror`, `importLexical`, `importBlockNote`, `importQuillDelta`, `importEditorJs`, `importSlate`) and `detectDocumentFormat` to `platejs/migrations` with located loss diagnostics, custom node/mark mappers, and URL/prototype/depth/node safety bounds.
- Mark `platejs/migrations` as edge-safe with zero external runtime dependencies.
