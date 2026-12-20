---
'platejs': patch
---

Keep `domSpec.element` blocks on the native DOM path when `renderElement` is also provided, collapse plain unmarked text leaves to a single text host span, preserve virtualized scroll and slot positioning across focus and patches, clear detached editable DOM children and selection retainers on unmount, and avoid redundant virtualized layout and decoration refreshes.
