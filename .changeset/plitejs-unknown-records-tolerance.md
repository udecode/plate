---
'plitejs': patch
---

Support `unknownRecords` tolerance and projection in `assertDocument`, `compare`, `createEditorView`, and `createEditor` so read-only snapshot loading and document diffs handle undeclared non-`authored-*` record sets without failing schema validation.
