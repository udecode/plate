---
'platejs': patch
---

- Add `unknown: 'preserve'` schema support and `SyncOptions.onContentError({ editor, error, disableSync })` pause-and-quarantine with automatic resume on compatible remote state or plugin upgrades.
- Add `contentType: 'markdown'` support on `createEditor`/`useCreateEditor` `initialValue` and `setContent` via `MarkdownPlugin`.
- Add `editor.unmount()` to detach mounted DOM views without destroying document, history, or sync connections, and harden `SyncPlugin` and `<PlateView>` teardown.
