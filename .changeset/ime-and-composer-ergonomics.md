---
'platejs': patch
---

- Select all on the first `Cmd+A` during macOS IME composition in the DOM view
- Support React `nativeEvent` and editor composing state in `isComposingKeyEvent`
- Export `createShiftEnterReplayGuard` from `platejs/dom` to preserve `Shift+Enter` newlines across synthetic iPadOS Safari `Enter` replays
- Export `isLiveMarkdownInlineCode` from `platejs/markdown` to detect collapsed and ranged selections inside inline code spans
