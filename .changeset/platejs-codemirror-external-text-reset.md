---
'platejs': patch
---

- Remove the `ExternalTextDispatchResult` re-export from `platejs/react` and remove duplicate local rollback from `createCodeMirrorAdapter`.
- Preserve decorations across canonical CodeMirror resets and accept typing after unlocking a read-only code block whose composition ended without `compositionend`.
- Add `slots.externalText` support to `EditorStatic` (`RenderElementSlots` and `PlateStatic`) so components using `slots.externalText` render cleanly in static output.
- Implement `ExternalTextView.scrollIntoView` on `createCodeMirrorAdapter` so `FindBar` and `api.dom.scrollIntoView` reveal matches inside scrollable and tall CodeMirror blocks below sticky headers.
- Fix `EditorView.lineWrapping` vertical boundary navigation and pure-DOM wrapped visual-row column entry (with wrap-point `assoc`) in `createCodeMirrorAdapter`.
- Cache CSSOM decoration `style` serialization by object identity in a `WeakMap` and center wrapped or tall range targets inside `.cm-scroller`'s visible box during `scrollIntoView`.
