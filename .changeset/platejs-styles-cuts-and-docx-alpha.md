---
'platejs': patch
---

- Remove unused `LineHeightDefinition` and `TextAlignDefinition` type exports
- Composite translucent CSS colors (`rgba()`, `hsla()`, `#RGBA`, `#RRGGBBAA`) over white and convert HSL hue angle units (`turn`, `rad`, `grad`) in DOCX export
- Set `data-editor-format-painter="once" | "sticky"` on mounted editable hosts while `FormatPainterPlugin` is armed and editable
