---
'platejs': patch
---

- Close `suggest` connections, and `edit` connections with `decide: false`, with the reason `redacted` while `projectRead` leaves out anything in the document or in the edits since the last checkpoint
- Refuse an edit from such a connection with the code `redacted` when `projectRead` leaves out something in it
- Blank the text that was deleted before the last checkpoint when such a connection loads the document
- Give `comment` connections the `projectRead` projection instead of the document
- Send `read` and `comment` connections their projection again after a Durable Object wakes up
- Send presence only among connections that have the same document, and give each projection a random epoch that does not contain its key
- Hide the carets and selections of clients on an older version, which do not say which document they are in
- Give a document that `migrate` rewrites a new epoch, also when `epoch` is set
- Fix `doc.locate` finding text for an anchor from another room epoch; anchors saved in a synced room before this release return `wrong-session`, so find them again by their quote
- Keep saved anchors valid when plugins are added or removed without a migration
- Apply `allow` to the edits that `createRoom({ isCopy: true })` replays
