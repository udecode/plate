---
'platejs': patch
---

Add `presentation`, `fragment`, and `inertRemoteMedia` props to `EditorStatic` and `EditorPreview` in `platejs/static`, allowing live editors to render static previews and block fragments without schema drift while keeping remote media inert, and reject those reserved keys on `renderStaticHtml` `props`.
