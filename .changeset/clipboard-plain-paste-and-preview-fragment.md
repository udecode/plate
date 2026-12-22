---
'platejs': patch
---

- Preserve plugin `plainText` format encoders on clipboard copy when `HtmlPlugin` is not installed
- Embed `data-editor-fragment` metadata in `text/html` copied from `EditorPreview`
- Restore `Mod+Shift+V` paste without formatting as plain lines without Markdown or rich-format decoding
