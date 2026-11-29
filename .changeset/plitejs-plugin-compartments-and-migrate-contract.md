---
'plitejs': patch
---

Rename `definePluginSlot` and `PluginSlot*` to `definePluginCompartment` and `PluginCompartment*`, remove `PluginSlotLike`, enforce nominal compartment identity and sound replaceable capability typing, enforce the 3-law `migrate` / `'history-skip'` / Suggesting-mode contract, and tighten view plugin write authority and lifecycle re-entry guards.

**Migration:** Replace `definePluginSlot` with `definePluginCompartment`, replace `PluginSlot` / `PluginSlotValue` with `PluginCompartment` / `PluginCompartmentValue`, remove `PluginSlotLike`, and read replaceable compartment plugin APIs through `editor.plugin(MyPlugin)` after checking `installed`.

```ts
// Before
import { definePluginSlot } from 'plitejs';

const mode = definePluginSlot('mode');
const editor = createEditor({ plugins: [mode.of(MyPlugin)] as const });
editor.api.myPlugin.run();

// After
import { definePluginCompartment } from 'plitejs';

const mode = definePluginCompartment('mode');
const editor = createEditor({ plugins: [mode.of(MyPlugin)] as const });
const portal = editor.plugin(MyPlugin);
if (portal.installed) {
  portal.api.run();
}
```
