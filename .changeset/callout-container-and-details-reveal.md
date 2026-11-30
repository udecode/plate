---
'platejs': patch
---

- Redesign `BaseCalloutPlugin` as a multi-block container (`blockContent`, `min: 1`) with `wrap`, `unwrap`, `toggle`, and `upsert` transforms, direct-child Enter/Backspace container rules, neutral optional `variant`/`icon`/`backgroundColor` properties (removing the hardcoded `'💡'` schema default and making DOCX callout `icon` optional), prioritized GitHub Flavored Markdown Alerts (`> [!NOTE]` .. `> [!CAUTION]`) with `<callout>` MDX fallback, and v53-to-v54 flat callout migration (apps persisting named v54 documents with flat callouts should bump their schema version and wrap flat callout children into a paragraph).
- Add `BaseDetailsPlugin.api.reveal(target)` to open closed ancestor Details in the calling view for a `Location` or `NodeKey`, following named-root owners and working in read-only views.
- Keep display math (`$$`) containing disallowed HTML-like tags lossless across Markdown round-trips while remaining safe for plain CommonMark readers.
