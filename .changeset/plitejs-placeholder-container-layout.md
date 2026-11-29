---
'plitejs': patch
---

Size the empty-block placeholder inside a dedicated `[data-editor-placeholder-container]` wrapper instead of writing an inline `min-height` style onto the editable host element, so CSS `min-height` classes work without `!important`.
