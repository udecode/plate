---
'platejs': patch
---

- Add a detached `exportDocx(document, { plugins, projection, ... })` overload for server and worker DOCX export without creating an editor, and type `DocxEncodeContext['readPlugin']` as nullable with `key(node?)` support
- Add `plainText` format mappings for `BaseMediaEmbedPlugin`, `BaseDatePlugin`, `BaseFootnotePlugin`, and `BaseFootnoteDefinitionPlugin`
