---
'platejs': patch
---

Unify `platejs/media` embed URL parsing into `parseMediaEmbedUrl` (preserving Vimeo `?h=` hashes and path-ID YouTube precedence), add `ImageRules.autoImage({ variant: 'paste' })`, remove 18 dead/internal exports and `disableEmbedInsert`, widen `AlignedMediaInsertInput['textAlign']` for logical RTL alignment, and derive default `BaseFilePlugin` filenames from URL pathnames.
