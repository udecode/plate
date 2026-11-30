---
'platejs': patch
---

- Unify handwritten ink with `platejs/ai` and `platejs/ai/react`: add opt-in `ink?: boolean` on `getEditorTools`, `createEditorAgent`, `useEditorAgent`, and `registerEditorTools` exposing `<prefix>_read_ink` and `<prefix>_set_ink_digitized` with visibility, hidden-descendant, lock, preview, draft, revision (`expectedRevisions`), and idempotency replay checks, plus optional `question?: string` metadata on `<prefix>_comment` (exposed on `<prefix>_list_comments` and rejected on `threadId` replies).
- Simplify `platejs/ink` and `platejs/ink/react`: inline `InkBlockInput` into `InkMarkInput`, remove the uncalled `read.range` and `InkRangeInput` APIs, require live `block: string` on `InkPassage` (omitting non-live blocks and gating `api.images` saved-geometry fast path on matching live copies), split sibling highlight (`data-ink-highlights`, `--ink-highlight-blend`) and stroke (`data-ink-strokes`) SVG layers without an isolating `zIndex` on `[data-ink-layer]`, and add stylus eraser-end dragging (`button === 5` / `buttons & 32`) across active draw tools.
