---
'plitejs': patch
---

- Fix Android `insertReplacementText` over non-DOM-sync text so it replaces the expanded target range instead of inserting at the collapsed caret.
- Fix Korean and Android composition replacements with explicit toggled marks so mark-on and mark-off states apply to expanded syllable replacements in one undoable edit.
- Fix Android fallback selection reads inside Shadow DOM roots by reading the shadow-root selection before falling back to `window.getSelection()`.
- Fix Android cross-root `beforeinput` routing to redirect sibling-root selections to the target root editor and skip duplicate desktop `insertText` probing when no `onDOMBeforeInput` handler is attached.
- Fix Android line rebuild resolution for nested blocks and inline elements so `rebuildLine` remounts the lowest enclosing block(s).
