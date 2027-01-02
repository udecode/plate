---
'platejs': patch
---

- Let authors withdraw their own suggestions after a checkpoint without permission to accept or reject. Pass a change to `authoredWithdraw` to refuse withdrawal if its edits have changed.
- Report `withdrawn` separately from `rejected` in the review ledger. Reusing a closed label starts a new suggestion. Pass the revision returned by the ledger when deciding a suggestion. It stays valid when an unrelated edit is confirmed first.
- Sync peers and stored review logs must use the same protocol. Proposal IDs in the log now include the creating operation.
- Preserve the document and its block structure when undo crosses a checkpoint and the room reopens. Read checkpoint progress and the last stall reason from `Authority.health`.
- Unexpected kernel admission errors return `internal` and reach `onError`. A temporary failure in a host's edit authorization check lets the client retry.
