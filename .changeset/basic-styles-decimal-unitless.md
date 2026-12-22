---
'@platejs/basic-styles': patch
---

- `toUnitLess` keeps the fractional part of decimal values, so `1.5rem` returns `24` and `10.5px` returns `10.5`.
