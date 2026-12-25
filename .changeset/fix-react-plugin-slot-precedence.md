---
'platejs': patch
---

Fix `toReactPlugin().configure()` slot precedence so newly added `wrapContent` slots preserve plugin registration order before later plugins with default slots.
