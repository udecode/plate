---
'plitejs': patch
---

Add multi-author conflict resolution (`read.authored.conflicts`, `onConflict`, `dropped`, verified `blocked` options, and standing Editing moves), opt-in Change Requests (`authoredChangeRequestRecords`, `openChangeRequest`, `detectChangeRequestConflicts`, `mergeChangeRequest`, `mergeSignedChangeRequest`), signed `#30` `did:key` Ed25519 approval quorums (`evaluateQuorum`, `evaluateSignedQuorum`, `signApprovalAttestation`, `verifyApprovalAttestation`), and 3-way `ConflictHunk` projections plus `rebaseChangeRequestBranch` (`conflictHunkOf`, `conflictHunksOf`, `mergeRegionText`) across `plitejs/authored` and `plitejs/diff`.
