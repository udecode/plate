---
'platejs': patch
---

Remove the move of comments out of documents that earlier v54 betas saved: `LegacyCommentsPlugin`, `legacyComments`, `extractLegacyCommentMarks`, `stripLegacyCommentMarks` and the type `LegacyComments` from `platejs/migrations`, and `cutOverRoom` and the types `Retired` and `RoomCutover` from `platejs/sync/server`. `migrateV54` and `extractLegacyCommentRanges` still upgrade v53 documents.

**Migration:** If a sync room still holds comments in its document, run `cutOverRoom` on `platejs@54.0.0-beta.214` before you update.
