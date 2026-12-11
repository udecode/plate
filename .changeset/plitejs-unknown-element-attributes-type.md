---
'plitejs': patch
---

Type `RenderUnknownElementProps['attributes']` as HTML element attributes instead of `Record<string, unknown>` so custom `renderUnknownElement` renderers spread attributes without casts.
