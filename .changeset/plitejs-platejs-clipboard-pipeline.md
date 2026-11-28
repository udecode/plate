---
'plitejs': minor
'platejs': patch
---

- Add fingerprint-neutral `slice: { plainText?: boolean }` on block text element schemas, flattening semantic pastes at the top of `planPaste` (dropping `slice.roots`) and skipping rich clipboard formats only when `text/plain` differs from `text/html`.
- Make external drops atomic on refused, no-op, and non-writable targets, and fix `eventCarriesBlockFragment` to unwrap shared open block ancestors before checking for block payloads.
- Replace `BaseCodeBlockPlugin`'s three paste-flattening hooks with `slice: { plainText: true }` and guard `InputRulesPlugin` `insertData` rules against exact Plite clipboard slices.
