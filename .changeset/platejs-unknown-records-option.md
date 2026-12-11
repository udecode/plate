---
'platejs': patch
---

Forward `unknownRecords` in `createEditor` options and re-export Plite unknown-record policy types so minimal diff and read-only snapshot editors can project undeclared non-`authored-*` record sets cleanly.
