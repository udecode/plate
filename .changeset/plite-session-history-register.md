---
'plitejs': patch
---

Replace static `defineEffect({ history: { replay } })` with `defineEffect({ history: 'session' })` and editor-scoped `editor.api.history.register(effect, owner)` with optional pre-replay `flush()`

**Migration:** Declare session effects with `history: 'session'` and register replay or flush callbacks on each editor:

```ts
const stepEffect = defineEffect<Step>({
  history: 'session',
  invert: ({ previous, value }) => ({ previous: value, value: previous }),
  key: 'app.step',
});

const dispose = editor.api.history.register(stepEffect, {
  flush: flushPendingEdits,
  replay: (value, { editor, firstWrite }) => ({ status: 'applied', value }),
});
```
