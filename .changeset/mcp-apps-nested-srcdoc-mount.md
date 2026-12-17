---
'platejs': patch
---

Mount the inner guest iframe in `buildNestedSrcdocShellHtml` with `srcdoc` assigned before DOM insertion to avoid an initial `about:blank` load race.
