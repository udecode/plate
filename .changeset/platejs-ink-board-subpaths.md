---
'platejs': patch
---

Promote `platejs/board`, `platejs/board/react`, `platejs/ink`, and `platejs/ink/react` out of `labs`, split `platejs/board/export` (`BoardExportPlugin`), `platejs/ink/export` (`InkExportPlugin`), and `platejs/ink/ai` (`InkAIPlugin`), add `includeInk` to `DocxExportOptions`, require export plugins when `includeInk: true` is passed to static HTML or DOCX export, and remove `inkStrokeText`, `inkAddAnchoredMark`, `inkMeasureAnchor`, and the timeline re-export from `platejs/ink`.

- Add `foldInkPlaces` to `platejs/ink` for documents that you send to people who can only read
- Add `digitize` to `SyncGrant` so a server-side agent with `suggest` access can mark ink as dealt with
- Add `projectDocxDocument` to `platejs/docx` to rearrange the projected document and its comments before `exportDocx`
- Keep ink on its words in `projectAuthoredDocument`, static HTML of named roots, DOCX headers and footers, and print
