---
'plitejs': patch
---

- Remove `ExternalTextDispatchResult`; external-text `dispatch`, `select`, `navigateOut`, and `deleteOut` now return `void` and synchronously reset the view (`changes: null`) when rejected or stale.
- Reset active external-text compositions (`changes: null`) when the editor or block becomes read-only, and reset on refused `deleteOut` without moving focus.
- Add `ExternalTextOptions.fallback` so `slots.externalText` falls back automatically to native children in Suggesting mode, when pending authored changes touch the block, or when the block holds multiple text leaves, while preserving read-only external views in authored previews and handing focus cleanly across mode swaps.
- Add optional `ExternalTextView.scrollIntoView` and `'scrollIntoView'` on `EditorLifecycleError`, and route `DOMEditor.scrollIntoView` for ranges, points, and paths targeting external-text views through internal reveal plus outer `scrollMargin` scrolling.
- Replace whole-root external-text `querySelectorAll` preflight scans with O(1) per-runtime projection claims (supporting React StrictMode and `<Activity>` transitions), cache structural external-text bindings per snapshot while keeping dynamic non-writable checks live, and preserve adapter sync on re-entrant commits and batched split/unsplit transitions.
