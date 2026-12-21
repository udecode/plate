---
'platejs': patch
---

- Fix `CopilotPlugin` view-scoped transaction state so `Escape` and `Tab` keep working after accepting or dismissing an earlier completion
- Fix `useFocusedLast` inside nested content-root caret slots so popovers like `AIMenu` mount when a nested root holds focus
- Allow horizontal arrow, `Home`, and `End` keys without `Shift` to collapse an expanded selection inside a set content root
