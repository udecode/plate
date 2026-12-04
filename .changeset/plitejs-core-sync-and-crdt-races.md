---
'plitejs': patch
---

- Fix folder authority lock `renew()` and `release()` race so an in-flight atomic-CAS renewal never resurrects a released lock
- Fix remote presence cursor tracking to project stale peers through evicted ring entries so idle cursors never jump backwards after 64 confirmed edits
- Fix `SyncServer` room turn serialization so `onAdmit` and `onBeforeCompact` hooks calling `server.*` methods never deadlock
- Fix sync outbox `waitDurable()` to flush pending writes after a transient storage failure recovers
- Fix record CRDT materialization so pure set `remove` after `drop` or `unset` never resurrects deleted records or fields, and preserve combined `set` and `add` deltas in one patch op
- Fix v4 OT transformation crash when transforming a scalar `set` against a set-valued `add` or `remove`
- Fix gap-decomposed lens `blocks.toggle()` to evaluate toggle direction across the full selection and return `true` when any visible segment mutates
