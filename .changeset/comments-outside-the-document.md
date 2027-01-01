---
'platejs': patch
---

Keep comments in a `CommentStore` outside of the document. Comments stay out of document undo, and people who may only read a document can comment on it.

- Add `store` and `actorId` to `CommentsPlugin`, with `memoryComments`, `memoryFeed`, `remoteComments` (writes offline and sends each command once) and `createEncryptedCommentStore` (a relay that cannot read them)
- Add `reduceComment`, `isCommentCommand`, `hashComment` and `advanceCommentContext` to decide about a command on a server without an editor
- Add `commentsReact`, `commentsUnreact`, `commentsRetarget` and `commentsStore`
- Add the attachment states `detached` and `waiting`, and `isPartial`, to `commentsAttachment`
- Add `syncOrder` and the type `RoomStore` to `platejs/sync`, and `cutOverRoom` to `platejs/sync/server`
- Cover only the letters that a comment was made on. Text typed at its edge or in the middle stays out of it, and undo brings back a comment whose text was deleted
- Move a comment with text that is cut and pasted in the same editor
- Write Word comment reactions in the format that Word specifies, and read them into `message.reactions`. Two people with one name stay two people
- Keep a Word comment on a place without text where it is
- Remove `mutate`, `storage`, `history` and `initialState` from `CommentsPlugin`, the type `CommentsPluginViewState`, and `commentsApplyRemote`, `commentsDiscardOrphan`, `parseCommentCommand`, `decideCommentCommand`, `bindSyncCommentUpdates`, `broadcastCommentUpdate` and `parseCommentSyncPayload`
- Remove `authoredThreads`, `authoredThread`, `authoredThreadRange`, `authoredComment`, `authoredReply`, `authoredEditComment`, `authoredDeleteComment`, `authoredResolve` and `useAuthoredThreads`. Use `platejs/comments` with a `{ type: 'change', id }` target for a comment on a suggestion

**Migration:** Pass saved comments as an option, and replace `mutate` and `commentsApplyRemote` with a `store`:

```tsx
CommentsPlugin.configure({ initialComments: { anchors, threads } });
CommentsPlugin.configure({
  actorId: principal.actor,
  store: remoteComments(server, principal),
});
```

Read the ID of a new thread from the result of `commentsCreateThread`, which takes no `id`. Read reactions from `message.reactions` and not from `message.data.reactions`. Name another author with `userId` on the action, as in `commentsReply(editor, threadId, body, { userId: 'ai' })`.

A sync room that holds comments in its document opens as before with `LegacyCommentsPlugin` from `platejs/migrations` beside `CommentsPlugin`. Move them out once, and then remove that plugin:

```ts
await cutOverRoom({ plugins, retired: legacyComments, room, save, store });
```
