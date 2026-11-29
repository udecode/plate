---
'platejs': patch
---

- Preserve the calling view on `ctx.update.*` plugin portals, reject root-transaction fallbacks when a plugin defines no update group, and reflect `R | undefined` refusal return types.
- Exclude `txOnly` methods and `txOnly` update groups from plugin `shortcuts` at both compile time and runtime.
