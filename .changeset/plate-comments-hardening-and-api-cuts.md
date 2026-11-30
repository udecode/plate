---
'platejs': patch
---

- Remove `CreateCommentThreadInput.withHistory`, `resolveCommentChangeTarget`, `ResolvedCommentChangeTarget`, and `BaseCommentsPlugin.api.encodeAnchor` from `platejs/comments`.
- Replace `BaseCommentsPlugin.api.encodeAnchor(range)` with stateless `encodeCommentAnchor(editor, range)` from `platejs/comments`, returning `null` when destroyed, cross-root, invalid, or empty.
- Resolve `{ type: 'change' }` targets directly in `api.attachment(id)` with `status` (`'pending' | 'accepted' | 'rejected' | 'contested' | 'deleted' | 'unavailable'`), `activeChangeId`, `groupId`, `ranges`, and `locations` (clearing stored coordinates under authored preview).
- Enforce `document` and `propose-only` view write and composer confinement on comment mutations, `applyRemote`, and `discardOrphan`.
- Fix collapsed live anchor preservation with Tier-1/2 remote recovery, Redo local-undo tombstone and anchor persistence, `settledMutationIds` version upgrades, collaboration snapshot block-deletion handling, and `activeStores` presentation cleanup.
- Eliminate per-thread metadata serialization and cloning in `useCommentThreadIndex`.
- Fix DOCX comment import empty-root author and date promotion without phantom users and guard `getStoredDocxCommentEditor` on `document` views.
