---
'platejs': patch
---

- Remove unused `BoardDefinition` type export from `platejs/board`; use `typeof BaseBoardPlugin` or `DefinitionOf<typeof BaseBoardPlugin>`.
- Make `BoardShape` resize handles (`[data-board-handle]`) render neutral geometry with no inline fill or border, and hide them when the board view or shape is read-only or locked. **Migration:** Custom `BoardShape` consumers should style `[data-board-handle]` in CSS (for example `[&_[data-board-handle]]:border [&_[data-board-handle]]:border-ring [&_[data-board-handle]]:bg-background`).
- Respect `BaseLockPlugin` locks across board views, handles, drag/resize/eraser/edit gestures, style targets, and frame moves holding locked shapes while keeping locked shapes selectable, copyable, and Alt-drag-copyable.
- Fix `schema.override` for `boardFrame` and `boardArrow` (including swapped element type names) and export custom `defineBoardShape` text on `text/markdown` clipboard copy without conflicting with explicit shape Markdown encoders.
