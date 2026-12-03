---
'platejs': patch
---

- Forward `schema.records` declarations from `definePlugin` into the compiled editor schema so plugins can register typed CRDT record sets with `defineRecordSet`.
