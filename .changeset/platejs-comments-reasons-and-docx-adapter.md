---
'platejs': patch
---

- Add `reason: CommentInvalidReason` to `{ status: 'invalid' }` results returned by `BaseCommentsPlugin` mutations, and return `{ status: 'stale' }` for calls against a destroyed editor.
- Move `resolveCommentChangeTarget`, `CommentChangeTargetStatus`, and `ResolvedCommentChangeTarget` from `platejs/comments/react` to `platejs/comments`.
- Add `fromDocxComments` to `platejs/docx/import` and `toDocxComments` to `platejs/docx/export` to map Word comments to and from `BaseCommentsPlugin` with exact source reuse, reopened-comment export, and pending suggestion-comment export.
