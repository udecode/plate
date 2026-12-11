---
'plitejs': patch
---

- Fix range lifting on views combining an authored preview with an `EditorLens` so lifted ranges project against the preview document instead of the stored document
- Fix `decide()` outcome recording and settlement when a whole-removed node or rejected paired-move row carries an Editing-moved standing insertion
- Fix paired move recording across compound Suggesting updates (such as move+move or move+remove) so move tokens stay paired and sync admission succeeds
