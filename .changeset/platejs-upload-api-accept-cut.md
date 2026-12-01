---
'platejs': patch
---

Remove duplicate `editor.plugin(UploadPlugin).api.accept(kind)` in favor of `editor.plugin(UploadPlugin).store.get('accept', kind)` (and `usePluginStore(UploadPlugin, 'accept', kind)` in React). Reject pending-deleted drafts in `admit().fill()` and `submit({ slot })`, and fix the `.odt` fallback MIME mapping to `application/vnd.oasis.opendocument.text`.
