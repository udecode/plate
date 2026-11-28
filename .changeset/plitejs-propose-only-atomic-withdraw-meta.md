---
'plitejs': patch
---

- Add headless `writePolicy: 'propose-only'` view confinement on `createEditorView`, keeping writes in `propose` mode out of human undo history and refusing direct mutations, `setView`, `decide`, and React mounting.
- Propagate `setEditorReadOnly(editor, true)` reactively to derived views and `proposeComparison`, and return `{ status: 'blocked' }` from `history.undo`, `history.redo`, and `history.record` on read-only or `propose-only` views.
- Add `editor.update.result(policy?, fn)` for structured `committed | unchanged | refused` outcomes without triggering UI refusal listeners, and export `isAuthoredRefusal` from `plitejs/authored`.
- Add reload-stable `editor.read.revision()` and `editor.read.nodes.revision(id)` (`tx.nodes.revision(id)` inside updates), and restrict named-root `nodes.byId(id)` to the view's own root.
- Support atomic same-update `tx.authored.withdraw()` + `tx.authored.propose()` with full rollback on empty or refused replacements, block table withdrawals that cover foreign pending marks, and admit compound batches in native sync (`SYNC_RULES = 9`).
- Add lifecycle-managed per-change `data?: EditorJsonObject` metadata (`authored-meta`) on `tx.authored.propose`, `proposeComparison`, and `AuthoredChange`, bulk `decide({ action, all: true, authorId? })`, narrowed `AuthoredView` union arms, stored-author ownership enforcement on `tx.authored.propose({ changeId })`, and uniform `authoredVeto` enforcement on forced proposals.
