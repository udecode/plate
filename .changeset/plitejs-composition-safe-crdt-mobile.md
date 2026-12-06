---
'plitejs': patch
---

- Add `isComposingKeyEvent` to `plitejs/dom` for unified IME composition key-event checks.
- Allow disjoint remote CRDT edits to apply during active IME composition in `SyncClient` and `localSync` while holding and rebasing composition-intersecting edits until composition settles.
- Reveal occluded carets on mobile soft-keyboard `visualViewport` resize, scroll, and user `selectionchange` events via `requestMeasure`.
- Support `selection.direction` import authority, cancelable `selectstart.preventDefault()` keyboard vetoes, vertical `writing-mode` caret movement, mixed-bidi visual line-boundary extension, and uncontrolled mounted `EditorRoot` read-only unlocking.
