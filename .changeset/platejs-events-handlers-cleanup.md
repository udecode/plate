---
'platejs': patch
---

- Remove unused `KeyboardHandler` export from `platejs/react`, export `NodeChangeContext` and `TextChangeContext`, narrow `DOMHandler` default event type to `React.SyntheticEvent` and `domBeforeInput` to `InputEvent`
- Skip node and text change walks when no `on.nodeChange`, `on.textChange`, `onNodeChange`, or `onTextChange` listener is registered
- Scope `AffinityPlugin` boundary reads and selection updates to named content roots
