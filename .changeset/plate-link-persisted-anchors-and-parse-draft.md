---
'platejs': patch
---

- Add `BaseLinkPlugin.api.parseDraft(input)` to normalize and validate link form drafts against `allowedSchemes` with safe percent-encoding and structured `empty`, `invalid`, and `disallowed` failure reasons.
- Emit persisted HTML `id` anchors on `BaseBookmarkPlugin` and durable non-fill `BaseHeadingPlugin` elements without conflicting `id` writes, and resolve persisted `#heading-<id>` links (including percent-encoded IDs) in DOCX export.
- Resolve owner-window `requestAnimationFrame` and `matchMedia` safely in `BookmarkPlugin.api.jump` and `navigateToTocHeading`, and preserve root scope in `BookmarkPlugin.api.jump`.
