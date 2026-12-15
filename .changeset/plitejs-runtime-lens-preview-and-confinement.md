---
'plitejs': patch
---

- Fix `EditorLens` views over `authored` previews (`accepted` and `proposed`) so reads, visibility checks, cross-view coordinate translation, and reactive index selectors stay in sync with the active preview lane
- Fix combined `elements.where` and `text.mask` lens coordinate mapping, lifting, and range confinement across nested blocks, merged text leaves, and multi-stage composed lenses
- Fix `can()` dry-run cache isolation, `stateFields: 'passthrough'` commit delivery, and Editable cross-document projected-drag cleanup and shrunk `visualViewport` reveal
