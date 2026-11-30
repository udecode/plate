---
'platejs': patch
---

- Replace `HorizontalRuleRules.markdown({ variant })` with one `HorizontalRuleRules.markdown({ variants })` rule defaulting to `['-', '_', '*']` (`---`, `___ `, `*** `).
- Land the caret in an editable block after inserting or upserting a horizontal rule with `{ select: true }`, keeping the divider selected when no writable block can follow.
- Add `initialState.levels` to `BaseHeadingPlugin` (default `[1, 2, 3, 4, 5, 6]`), honored by `canSetLevel`, `insert`, `upsert`, `setLevel`, `toggle`, and `HeadingRules.markdown()`, and fix `toggle` to promote mixed selections before resetting.
- Allow `BaseBlockquotePlugin` `Shift+Tab` (`untab`) to lift direct non-code-block children such as headings, lift only direct quote children on `Shift+Tab`, empty Enter, and Backspace at block start, run `untab` at lower priority than code blocks, and return `boolean` from `wrap` and `untab` with atomic `wrap` preflight.

**Migration:** Replace separate `HorizontalRuleRules.markdown({ variant })` entries with one call:

```tsx
HorizontalRulePlugin.configure({
  component: HrElement,
  inputRules: [HorizontalRuleRules.markdown()],
});
```
