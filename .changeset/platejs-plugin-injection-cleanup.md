---
'platejs': patch
---

- Remove unused `inject` options (`excludePlugins`, `excludeBelowPlugins`, `maxLevel`), `inject.nodeProps` hooks (`classNames`, `transformClassName`, `transformStyle`), `getPluginNodeClass`, and duplicate node prop type aliases (`LeafStaticProps`, `NodeStaticProps`, `TextStaticProps`, `EditorNodeProps`, `EditorHTMLProps`); simplify `getInjectMatch(editor, plugin)` to return `(node) => boolean`
- Require explicit `inject.nodeProps.styleKey` instead of defaulting to `nodeKey`, preventing invalid inline styles on non-CSS node properties while keeping `lineHeight` styles intact
- Fix live and static rendering parity across `editOnly.render` element fallbacks (preserving children, declared `contentRoots`, and non-`editOnly` wrappers), `leafAttributes` and `textAttributes` (merging `className`/`style`, passing plugin context and `attributes`, activating numeric `0` marks, and gating on `readOnly`), `useViewElementAttributes` (`editOnly` gating and reserved editor host attribute rejection), and static void-tag `<EditorElement>` rendering
