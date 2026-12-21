---
"@platejs/suggestion": patch
---

- Run full `normalize` passes inside `withoutSuggestions` (with `try`/`finally` restoration) so normalizers registered after `SuggestionPlugin` do not attach suggestion metadata to normalized nodes.
