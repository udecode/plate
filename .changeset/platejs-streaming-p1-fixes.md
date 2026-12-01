---
'platejs': patch
---

- Keep incomplete streaming Markdown links inert (`#`) in `incompleteLinks: 'placeholder'` mode (including nested-bracket links and linked badges), hold unclosed streaming images until `)` closes in both `'placeholder'` and `'text'` modes, preserve outer emphasis in `incompleteLinks: 'text'` when labels contain balanced markers, support balanced parentheses inside streaming URLs, suppress partial 1-2 character setext underline heading flashes (including trailing space/tab and blockquotes), and keep incremental GFM table row streaming active across 1-3 leading spaces.
- Reuse unchanged leading child rows inside growing containers in `EditorStatic` (both plain and decorated) so streaming tables stay O(N) instead of re-rendering every prior row on each tick.
