---
'plitejs': patch
---

- Fix range lifting on views combining an authored preview with an `EditorLens` so lifted ranges project against the preview document instead of the stored document
- Fix `decide()` outcome recording when a whole-removed node also carries an Editing-moved standing insertion
