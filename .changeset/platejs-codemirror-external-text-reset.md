---
'platejs': patch
---

- Remove the `ExternalTextDispatchResult` re-export from `platejs/react` and remove duplicate local rollback from `createCodeMirrorAdapter`.
- Preserve decorations across canonical CodeMirror resets and accept typing after unlocking a read-only code block whose composition ended without `compositionend`.
- Add `slots.externalText` support to `EditorStatic` (`RenderElementSlots` and `PlateStatic`) so components using `slots.externalText` render cleanly in static output.
