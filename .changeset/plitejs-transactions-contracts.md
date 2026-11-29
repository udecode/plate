---
'plitejs': patch
---

- Type `editor.plugin(P).update.*` methods as returning `R | undefined` on refusal, keep `editor.plugin(P).update(policy)` non-callable, and preserve generic `<TValue>` inference on `editor.update.setField`.
- Remove unused one-shot helpers `editor.update.annotations`, `editor.update.effects.all`, `editor.update(policy).result(fn)`, and callable `editor.update(policy)` (use `editor.update.result(fn)` or `tx.annotations` / `tx.effects.all()` inside `editor.update((tx) => ...)`).
- Harden post-commit notification durability and fix view `lastCommit` / `maxLength` sharing, getter-defined plugin update methods, `tx.blocks.set` property validation, and unfillable block-replacement defaults.
