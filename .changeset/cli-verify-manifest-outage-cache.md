---
'@platejs/cli': patch
---

Fall back to the locally cached Ed25519-verified `plate-verify` release bundle when `GET /verify/releases/latest?format=manifest` hits a transient 5xx or network outage (still failing closed on `401`/`403` revocation).
