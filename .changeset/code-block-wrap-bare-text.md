---
"@platejs/code-block": patch
"@platejs/slate": patch
"@platejs/suggestion": patch
---

- `@platejs/code-block`: Fix code block normalization when a code block holds bare text or inline children (for example after emptying a code block in suggestion mode, #5510). Contiguous text and inline children are now wrapped atomically in a `code_line` instead of setting `type: 'code_line'` on a text leaf, repairing malformed typed text leaves and avoiding normalization loops with plugins that strip `type` from text.
- `@platejs/suggestion`: Run full `normalize` passes inside `withoutSuggestions` (with `try`/`finally` restoration) so normalizers registered after `SuggestionPlugin` do not attach suggestion metadata to normalized nodes.
- `@platejs/slate`: Remove `normalize` from `LEGACY_API` so plugin API overrides do not overwrite `editor.normalize` transform overrides.
