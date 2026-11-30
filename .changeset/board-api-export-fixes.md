---
'platejs': patch
---

- Allow moving paragraphs inside and between board notes in `SyncPlugin` shared rooms while keeping whole-shape moves blocked.
- Export `BoardShownStyle` and `BoardShownStyles` from `platejs/board/react`.
- Remove inline paint from `[data-board-select-box]` and `[data-board-frame-preview]` previews and derive unreadable-image placeholder and transparent-canvas export colors from the host theme.
- Validate positive finite `height` on `BaseBoardPlugin` (reporting invalid `data-editor-html-board-height` attributes on HTML decode) and 3-tuple finite points on `BaseBoardStrokePlugin`.
- Fix multi-board `restack`, named-root paste into an empty board, locked-shape `Cut` clipboard preflight, extreme-zoom ellipse outlines, and single-writer `BoardShape` cursor/resize attributes.

**Migration:**

- **Schema fingerprint (`validationVersion: 1` on `board.height`):** Validating `board.height` as a positive finite number changes the derived full-board schema fingerprint from `fnv1a64:27af7e408a220c1c` to `fnv1a64:8600a0f12413723e`:
  - Apps with a named schema (`schema: { id, version }`): bump `schema.version`, pass a `migrate` handler to `createSyncServer` (and `schema.migrations` for stored envelopes) that clamps or deletes any non-positive or non-finite `board.height` (or returns valid documents unchanged), and let the server promote existing rooms automatically.
  - Apps storing `{ document, schema }` envelopes on the default derived identity: reopen each document through `createEditor` and save a fresh envelope.
  - Apps storing bare document JSON: ensure every `board` element's `height` is a positive finite number (or omit it for the `480` default).
  - Populated sync rooms on the default derived identity: start a new room seeded with the validated document.
