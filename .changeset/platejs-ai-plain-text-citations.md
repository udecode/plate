---
'platejs': patch
---

- Add `markdownToPlainText`, `citationSnippet`, `clipCitationSnippet`, `createCitationSources`, and citation matching helpers to `platejs/ai`, stripping Plate custom MDX tags (`<ai_block>`, `<database>`, `<synced_block>`, `<callout>`, `<column_group>`, `<toc>`, `<file>`, `<bookmark>`) and deduplicating repeated page citations.
