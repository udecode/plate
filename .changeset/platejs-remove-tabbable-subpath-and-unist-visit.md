---
'platejs': patch
---

Remove the `platejs/tabbable` subpath and drop the `unist-util-visit` runtime dependency.

**Migration:** Import `TabbableEntry` and `TabbablePluginState` from `platejs/tabbable/react`:

```ts
import type {
  TabbableEntry,
  TabbablePluginState,
} from 'platejs/tabbable/react';
```
