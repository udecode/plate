---
'platejs': patch
---

- Unify text, node, and grid mark mutations through `tx.marks`, fix collapsed-caret sole-mark clearing on both writers and readers, and make `BaseScriptPlugin` updates atomic in one transaction
- Delegate `BaseFormatPainterPlugin` capture and apply to `BaseFormattingPlugin` with view-local store isolation, lock/read-only confinement, and paragraph border/shading transfer
- Sanitize `BaseParagraphShadingPlugin` CSS values with `isSafeStyleValue`, accept target `opts` on `set`, preserve `'double'` in `BaseParagraphBorderPlugin`, validate `BaseTextAlignPlugin` values in `transformProps`, and scope `BaseLineHeightPlugin` spacing injection to target plugins
- Enforce lock confinement and single-root targeting in `BasePageFlowPlugin`, expose `pageBreakAfter` on `read`, and skip redundant `BaseBookmarkPlugin` dedupe walks on plain text edits
- Remove 17 legacy command aliases (`setColor`/`clearColor`, `setBackgroundColor`/`clearBackgroundColor`, `setFontFamily`/`clearFontFamily`, `setFontSize`/`clearFontSize`, `toggleSubscript`/`toggleSuperscript`, `setLineHeight`, `setBorder`/`clearBorder`, `setShading`/`clearShading`, `setAlign`, `clearFormatting`); use canonical `set`, `clear`, and `toggle` (`BaseScriptPlugin.update.toggle('sub')` / `toggle('sup')` writes `script: 'sub' | 'sup'` instead of legacy `subscript`/`superscript` booleans)
