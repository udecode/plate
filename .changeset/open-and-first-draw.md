---
'platejs': patch
---

Open and draw documents faster, and share page listeners between editors

- Draw top-level blocks as direct children of the editable element, and remove the `data-editor-chunk` wrappers around them. Nested blocks stay inside their parents.
- Remove `data-editor-node-key` from the elements that a view draws. Elements of React components keep it, and static HTML keeps it when editor attributes are enabled and a key resolves.
- In an editor with schema plugins, refuse a document whose element has a string or a number as its `children` with a clear error instead of a `TypeError`.
- Fix undo after blocks are replaced by blocks with the same ids. `doc.byId` finds each restored block again, and finds nothing once no block has the id.
- Keep pasted text that is part of a line inside its line in an editor that has only paragraphs and marks, where it became a paragraph of its own.
- Fix a virtual editor that leaves its spacers on the page after it unmounts.
- Fix line breaks that disappear when a second editor mounts in the same element.

**Migration:** Ask the view that shows an element instead of reading the attribute. An editor can have nested views, so match the nearest editor host:

```ts
import { mountsOf } from 'platejs/dom';

const host = element.closest('[data-editor]');
const mounted = [...mountsOf(editor)].find((view) => view.host === host);
// The innermost node around the element, with the element that shows it.
const [key, block] = mounted?.closest(element) ?? [];
// The element that shows a node in this view.
const shown = key && mounted?.view.elementOf(key);
```
