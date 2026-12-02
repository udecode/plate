---
'platejs': patch
---

- Validate stored CSS values on `BaseFontColorPlugin`, `BaseFontBackgroundColorPlugin`, `BaseFontFamilyPlugin`, and `BaseFontSizePlugin` (`validationVersion: 1`, which updates compiled schema fingerprints for editors installing those plugins) and strip unsafe legacy v53 style values in `migrateV54`
- Enforce CSS safety across Markdown `<span style="...">` parsing and serialization (`markdown-unsafe-content`) and `inject.nodeProps` inline styles while preserving quoted font names and escaped CJK font families
- Confine `BaseFormattingPlugin` (`clear` and `apply`) to writable nodes so locked and `readOnly` elements stay untouched while unlocked siblings still update
- Veto input rules inside `BaseKbdPlugin`, guard `BaseStylePlugins` Docs paste detection when `document.body` is null, and release `FormatPainterPlugin` anchors on presentation release while disarming `once` brushes only after commit
