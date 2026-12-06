---
'plitejs': patch
---

Add pure-JS fallbacks for `structuredClone` and `crypto.subtle.digest('SHA-256', ...)` in headless `plitejs`, `plitejs/sync`, and `plitejs/sync/local` so non-E2EE document editing, sync outboxes, and local oplogs run on React Native Hermes and restricted runtimes without WebCrypto.
