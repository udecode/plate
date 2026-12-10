---
'plitejs': patch
---

Isolate pure DOM and hotkey helpers (`leaf-dom`) from the core editor DOM runtime chunk so consumers importing `isHotkey`, `usesAppleDOMHotkeys`, `closestShadowAware`, or `ariaKeyShortcuts` avoid pulling the core editor runtime.
