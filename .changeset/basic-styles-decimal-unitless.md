---
"@platejs/basic-styles": patch
---

- Keep the fractional part of decimal values in `toUnitLess`, so `1.5rem` returns `24` and `10.5px` returns `10.5`.
