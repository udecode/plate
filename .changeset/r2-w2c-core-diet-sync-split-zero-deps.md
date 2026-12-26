---
'platejs': patch
---

- Remove `platejs` root runtime `dependencies` (`nanoid` inlined; `fractional-indexing`, `parse5`, `perfect-freehand`, and `unified` moved to optional `peerDependencies`)
- Split local oplog, Eg-walker, and mesh helpers out of `platejs/sync` into `platejs/sync/local`, and split E2EE cipher helpers into `platejs/sync/e2ee` and `platejs/e2ee-vault`
- Reduce `platejs/core`, `platejs/dom`, `platejs/react`, and `platejs/sync` gzipped bundle sizes by moving non-core subsystems to opt-in boundaries
