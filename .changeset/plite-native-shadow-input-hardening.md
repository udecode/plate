---
'plitejs': patch
---

Fix Shadow DOM selection, integrity observation, and `textToCaret` resolution across nested shadow roots, stop `onInput` `stopPropagation()` calls from suppressing pending editor input flushes, block modified read-only Delete/Backspace hotkeys on `contentEditable` hosts, fix multi-leaf native text fallback offsets, ignore non-primary `mouseup` events in `onPointerSelectionEnd`, and clean up active Android compositions on root teardown.
