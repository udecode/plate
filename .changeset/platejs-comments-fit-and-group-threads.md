---
'platejs': patch
---

- Export `fitCommentBody(body, { to, from? })` and `FitCommentBodyOptions` from `platejs/comments` to adapt comment values to a target editor schema while projecting foreign void elements from the source editor's plain-text formats.
- Export `SyncRefusal` and `isSyncRefusal` from `platejs/sync`.
- Rename `CommentThreadIndex.changeThreads` to `CommentThreadIndex.groupThreads` in `platejs/comments/react`, keyed by every pending authored group ID across split suggestion groups.
- Fix unresolved comment anchor retries after adjacent block edits or interior block deletions and report `'ambiguous-quote'` for overlapping repeated quotes when `occurrence` is omitted.

**Migration:** Replace `index.changeThreads` with `index.groupThreads` keyed by `AuthoredChangeGroup.id`:

```tsx
const threadIds = index.groupThreads.get(group.id) ?? [];
```
