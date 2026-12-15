---
'plitejs': patch
---

- Preserve rebound node-key notifications when applying prepared transaction specs and prevent stale node-key lookups across lanes
- Fix node-identity rollback on invalid keys and mid-update failures
- Stop unattached `useElementSelected()` calls from subscribing to unrelated editor commits
- Keep `usePath` equality callback stable across parent re-renders when using inline selectors
