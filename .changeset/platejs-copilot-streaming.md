---
'platejs': patch
---

Rewrite `CopilotPlugin` for streaming inline Markdown completions, parsed-node word acceptance, mark-aware type-ahead, filtered FIM context, and abort-on-accept.

- Store parsed inline `suggestionNodes` via `tx.setField` (`history: 'skip'`), streaming through `editor.api.markdown.stream({ incompleteLinks: 'text', mode: 'inline' })`, truncating before newlines, and treating an empty HTTP 200 stream as no completion.
- Split parsed inline nodes in `acceptNextWord` with marks preserved across Latin and CJK word boundaries while keeping inline voids (`inlineEquation`, `date`, `mention`) and links atomic and leaving in-flight streams alive for remaining tokens.
- Match type-ahead against leading text leaves only when active marks match, rejecting atomic inline elements, mark mismatches, and IME composition.
- Add `filter: EditorVisibilityFilter` and build bounded `<prefix>`/`<suffix>` FIM context skipping hidden blocks, locked blocks, and code blocks; remove unused `CopilotPlugin.update.setSuggestion`.
- Abort in-flight completion requests on full `accept` as well as dismiss, cursor movement, readonly transitions, and view unmount.
