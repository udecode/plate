---
'platejs': patch
---

Harden `useExcalidrawSync` and upgrade the `@excalidraw/excalidraw` peer to `^0.18.1`

- Require `@excalidraw/excalidraw@^0.18.1` (patching Mermaid XSS `CVE-2025-54881` via `@excalidraw/mermaid-to-excalidraw@2.2.2` / `mermaid@11`) and declare `react-dom` on `platejs/excalidraw/react`.
- Replace `excalidraw.restore` with `restoreElements` and `restoreAppState` on `useExcalidrawSync`, and add `refresh` to its `api` parameter so the hook owns scroll-offset alignment automatically.
- Pin body-portaled Excalidraw dialogs to the viewport in `useExcalidrawSync` so Export, Help, and Command Palette modals stay visible on scrolled pages, and flush Excalidraw layout breakpoints on container resize.
- Skip full `serializeAsJSON` on unchanged pan, zoom, hover, and selection events, and re-project the stored scene if the editor vetoes a canvas write.

**Migration:** Upgrade `@excalidraw/excalidraw` to `0.18.1` or newer. Callers passing the `@excalidraw/excalidraw` module and `ExcalidrawImperativeAPI` to `useExcalidrawSync` need no call-site change; hand-built mocks must provide `restoreElements`, `restoreAppState`, and `refresh`.
