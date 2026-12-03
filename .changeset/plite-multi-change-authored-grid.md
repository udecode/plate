---
'plitejs': patch
---

- Allow multiple compatible pending row, column, and independent format changes in one authored table grid, including row revisions that do not cross vertical merge boundaries, while keeping all accept and reject decision orders rectangular.
- Expose mark-aware `projectLocationMap` on `NativeAuthoredDocumentCapability` and remove the legacy diff-based `projectAuthoredRange` helper.
- Support closed-schema wildcard named-root families (`prefix:*`, such as `header:*` and `footer:*`) in Plite core schema compilation and document fitting, and extend `plitejs/pagination` `PageSettings` and `paginationPageField` with `orientation`, `customSize`, `columns`, `sections`, `differentFirstPage`, and `differentOddEven`.
