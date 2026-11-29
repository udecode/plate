---
'platejs': patch
---

Upgrade `platejs/comments` and `platejs/comments/react` to quote-verified `CommentAnchor` persistence and incremental versioned remote sync:

- Replace `CommentRanges`, `api.ranges()`, `api.subscribeRanges()`, `api.replace()`, and `SavedComments.ranges` with `CommentAnchors` (`CommentAnchor` with block IDs, quote context, and document revision), `api.anchors()`, `api.encodeAnchor()`, `api.subscribeAnchors()`, `api.applyRemote({ upserts, deletes })` with monotonic versions, tombstones, `mutationId` echo reconciliation, and unresolved anchor hydration.
- Remove `createDraft`, `discardDraft`, `publishDraft`, `draftThreadIds`, and `CommentThread.status`; add `signal?: AbortSignal`, `history?: 'record' | 'skip'`, `withHistory`, and `{ type: 'element' }` targets to `createThread`, add `{ status: 'aborted' }` to `CommentMutationResult`, pass `actorId`, `anchor`, and `signal` in `CommentMutationRequest`, and allow `begin()` on read-only and preview views.
- Add `incarnation` and `members` to change targets, `elementId` and `quote` to attached range attachments, and `resolveCommentChangeTarget` to `platejs/comments/react`.
- Update `migrateDocument` in `platejs/migrations` to accept `anchors` or legacy `ranges`, mint permanent element IDs, and return `anchors`, and fix DOCX import comment range remapping across inline links and coalesced text.

**Migration:** Save `api.anchors()` instead of `api.ranges()` and pass `initialComments: { anchors, threads }`. Replace `subscribeRanges` with `subscribeAnchors`, `replace()` with `applyRemote({ upserts, deletes })`, and `createDraft`/`publishDraft`/`discardDraft` with abortable `createThread({ ..., signal })`. Update `mutate` handlers to read `request.anchor` and `request.actorId`, and update `migrateDocument` callers to read `result.anchors`.
