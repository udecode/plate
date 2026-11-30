---
'platejs': patch
---

Remove `platejs/excalidraw` and `platejs/excalidraw/react` in favor of `platejs/board`, and convert legacy v53 `excalidraw` drawings in `migrateV54`

- Remove the `platejs/excalidraw` and `platejs/excalidraw/react` entrypoints, the `@excalidraw/excalidraw` optional peer dependency, and `PLUGINS.excalidraw` (replaced by `PLUGINS.board`).
- Convert legacy v53 `excalidraw` elements on a best-effort basis to `board` blocks with an exclusive `shapes` content root inside `migrateV54` whenever the target schema installs `BaseBoardPlugin` and does not declare a custom `excalidraw` element (rotation angles, unsupported element types such as embeds/iframes, and schema-rejected image URLs such as SVG data URLs are dropped).

**Migration:** Replace `platejs/excalidraw` and `platejs/excalidraw/react` with `platejs/board` and `platejs/board/react`, and run `migrateDocument` with `migrateV54` on stored v53 documents. Apps that keep Excalidraw's file format can define a custom `excalidraw` void element plugin, which `migrateV54` leaves untouched.
