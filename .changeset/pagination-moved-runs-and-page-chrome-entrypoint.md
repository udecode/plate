---
'platejs': patch
---

- Keep paragraphs, list items, and table rows whole in the DOM when a page ends inside them, so typing, input methods, selection, find, and copy work across page ends
- Add `pagedPrint` to `platejs/pagination/react`, which prints the pages of the screen with the same breaks, headers, footers, footnotes, and ink. Give your own elements over the pages `data-page-print` to print them too

  **Migration:** Add it next to `PaginationPlugin`. Without it the browser prints the text without page furniture, on paper of the same size.

  ```tsx
  import { pagedPrint, PaginationPlugin } from 'platejs/pagination/react';

  const plugins = [PaginationPlugin, pagedPrint()];
  ```

- Clip Copilot suggestions to the page that the caret is on
- Add `pagedRows` for the `virtual` prop, `usePageOfPoint`, the `spread` prop of `PaginationContent` (`'cover'` puts the first page alone on the right), and `spreadKeys` for Up and Down between pages side by side to `platejs/pagination/react`, and `pageOfPoint` and `rectOf` to the page layout
- Add `host`, the element of the view, to what `decorate` gets in `decorationFacet`
- Add `meta()` to the document of an editor state, which reads the `meta` of the document without building its JSON
- Move page chrome to `platejs/page-chrome`

  **Migration:** Import watermarks, line numbers, captions, cross-references, section breaks, and `compilePageChromeBrowserPrintCss` from there:

  ```tsx
  import { indexPageChromeDocument } from 'platejs/page-chrome';
  import { pageSettingsCodec } from 'platejs/pagination';
  ```

- Mark a table row that starts a page with `data-page-top` and `--page-space`, in place of the spacer rows with `data-editor-page-gap-row` and `data-editor-page-break-start`

  **Migration:** Start the borders and fills of your own cells below the space:

  ```tsx
  <td className="relative group-data-page-top/row:[--page-space:inherit] before:absolute before:top-(--page-space)" />
  ```

- Remove `PaginationSurface`, `useRunningMarker`, `paginationEnsureSettled`, `paginationGetPageGap`, and `useResolvedEditableRef`, the `flow`, `budget`, and `renderFootnotes` props of `PaginationContent`, and the `editableRef` argument of the page hooks

  **Migration:** Use `PaginationContent`. Read running markers with `useLayoutIntrospector()?.getRunningMarker(pageIndex, kind)`. The page hooks follow the pages around them, or the editor in the nearest `EditorRoot`.

- Remove `compilePageChromePrintHtml`, `compilePageChromeToTypst`, `computeStructuralLineNumberSeal`, `resolveEffectivePageSections`, and the `includeSuppressed` option of `extractVisiblePlainText`

  **Migration:** Print the pages of the editor with the browser.

- Fix page margins above 400px printing as 400px
- Remove the page solver, the block height estimates, and the footnote host registry from `platejs/pagination` and `platejs/footnote`; pages measure the text, and `FootnotePlugin` places its notes by itself
- Replace the flow index of `paginationFlowSource` with rules that read one node: `cites`, `holds`, `keepWithNext`, and `markers`
