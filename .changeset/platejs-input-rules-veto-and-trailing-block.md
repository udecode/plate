---
'platejs': patch
---

- Extend `inputRuleVeto` to a discriminated union (`{ element: string } | { mark: string }`), contribute `{ mark: context.schema.key }` from `BaseCodePlugin`, and block typing/break input rules inside inline code while keeping URL pastes over selected inline code, bold/smart quotes around inline code, and unclosed-backtick suppression working across all mark rules.
- Bind `InputRulesPlugin` immediate Backspace revert to the exact committed transaction, view, and root, fixing named-root revert misses, cross-view Backspace corruption, and multi-edit `editor.update` batch corruption.
- Accept NBSP (`\u00A0`) alongside ASCII space on all space-triggered block shorthand rules (`HeadingRules`, `BlockquoteRules`, `HorizontalRuleRules`, `CodeBlockRules`, and list rules).
- Fix `matchDelimitedInline` across multi-leaf text spans and `requireClosingDelimiter: true`, refuse spans crossing inline elements, voids, or vetoed marks, and decline inline `$a$` math inside links without throwing.
- Remove `createBlockStartInputRule`, `BlockStartInputRuleConfig`, `getBlockTextBeforeSelection`, `InputRulesDefinition`, `ResolvedInputRule`, `ResolvedInputRulesMeta`, `TrailingBlockDefinition`, and `TrailingBlockPluginState.level`; require a `PluginReference` descriptor for `TrailingBlockPluginState.type` (default `BaseParagraphPlugin`).

**Migration:**

- Update `inputRuleVeto.of(context.schema.type)` to `inputRuleVeto.of({ element: context.schema.type })` (or `{ mark: context.schema.key }` for literal marks).
- Replace `createBlockStartInputRule(...)` with `defineInputRule(...)` + `matchBlockStart(...)`, and `context.getBlockTextBeforeSelection()` with `context.getBlockStartText() ?? ''`.
- Replace `TrailingBlockPlugin.configure({ initialState: { type: 'paragraph' } })` with `TrailingBlockPlugin.configure({ initialState: { type: BaseParagraphPlugin } })` (or omit `type` to use the default).
