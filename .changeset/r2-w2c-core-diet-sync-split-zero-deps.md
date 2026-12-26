---
'platejs': patch
---

- Remove `platejs` root runtime `dependencies` (inline WebCrypto `nanoid`; move `fractional-indexing`, `parse5`, `perfect-freehand`, and `unified` to optional `peerDependencies`)
- Split local oplog, Eg-walker, and mesh helpers out of `platejs/sync` into `platejs/sync/local`, and move E2EE runtime helpers to `platejs/e2ee-vault`
- Decouple `platejs/ai` from `perfect-freehand` via `INK_AGENT_PORT`, harden base64url/UTF-8 E2EE validation, and expose headless `decide`, `disconnect`, `recover`, and `restart` on `SyncPlugin`
