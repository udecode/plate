---
'platejs': minor
---

Enable remote sync server ink agents, richer `platejs/ai` ink/comment tools, SVG-first WebMCP outputs, and automatic ink restore on suggestion rejection:

- Add `ink?: boolean` to `SyncServerAgentOptions` (`createSyncServerAgent`), exposing synchronous single-revision `<prefix>_read_ink` (with `svg`, `clusters`, `suggestions`, and `blockRevisions`) and `<prefix>_set_ink_digitized` under `suggest` and `edit` grants.
- Widen `<prefix>_read_ink` with `author`, `roundId`, and `includePrior` filters, attach `clusters`, `priorMarkIds`, leaf-level `suggestions`, and pure-JS `svg` to `EditorInkPassage`, and return `code: 'denied'` when `BaseInkPlugin` is not installed.
- Widen `<prefix>_set_ink_digitized` with `roundId`, `changeIds`, and `threadIds` stored in `InkDigitizedMeta`, and automatically restore digitized ink when a mounted ink agent observes all linked `changeIds` rejected and no linked `threadIds` remain.
- Widen `<prefix>_comment` with `kind?: 'answer' | 'note' | 'question'` (explicit `kind` wins over `question`'s `'answer'` default) and surface `CommentInvalidReason` on invalid comment mutations.
- Strip raw base64 PNG data URLs from WebMCP `<prefix>_read_ink` tool results in `registerEditorTools`.
