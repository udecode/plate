---
'platejs': patch
---

Remove unused internal helper exports from `platejs/workspace/migrator`, `platejs/workspace/supertags`, `platejs/workspace/document-tabs`, and `platejs/workspace/synced-block` (`computeMigrationReportDigest`, `SUPERTAG_MAX_SHAPE_FILTER_DEPTH`, `applySupertagPropertyPatchToDocument`, `collectTabSubtreeRoots`, `DEFAULT_MAX_SYNCED_NODES`, `isSyncedRootKey`, `hasSyncedRoots`, `stripSyncedRoots`, `injectSyncedRoots`, `flattenSyncedDocument`, `isValidSyncedTransclusionRole`, `formatSyncedDocUrl`, and `renderSyncedDocumentMarkdown`), and deduplicate internal PKZIP STORE / CRC-32 encoding across workspace, database, and DOCX modules.
