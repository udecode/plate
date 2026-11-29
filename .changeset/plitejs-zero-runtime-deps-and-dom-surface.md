---
'plitejs': patch
---

Drop the `lodash` runtime dependency so `plitejs` ships with zero runtime dependencies, and remove eight low-level DOM helpers (`CAN_USE_DOM`, `closestShadowAware`, `getActiveElement`, `hasShadowRoot`, `isAfter`, `isBefore`, `isDOMSelection`, `normalizeDOMPoint`) from `plitejs/dom`.

**Migration:** Replace those removed `plitejs/dom` helpers with standard browser DOM APIs or `editor.api.dom.*`.
