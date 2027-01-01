---
'platejs': patch
---

- Add `DocSource`, `DocCatalog` and `readDocGraph` to `platejs/labs/workspace`, so an app describes its open documents and reads their links, backlinks and cycles
- Take a `DocCatalog` in `createWorkspaceTransclusion`, a `DocSource` in `WorkspaceProvider`, and `{ importCold, readDocument }` in `openWorkspaceFilesystemBridge`
- Remove `createWorkspace`, `openWorkspace`, `createWorkspaceBranch`, `createWorkspaceUndoManager`, `createWorkspaceCheckpoints`, `createLocalWorkspaceStore` and `createMultiBuffer` from `platejs/labs/workspace`, and `useWorkspace` and `useMultiBuffer` from `platejs/labs/workspace/react`
- Remove the app-shell controllers and hooks from both entry points: document store, save queue, session, home, inbox, sidebar, panels, template gallery, export and version history
- Remove `createServerWorkspace` from `platejs/labs/workspace/server`, and `searchWorkspace` from `platejs/labs/workspace/query`

**Migration:** Pass the open documents of your app in place of a `Workspace`. Use `createHistoryCoordinator` from `platejs/history` for undo across documents:

```tsx
import {
  createWorkspaceTransclusion,
  type DocCatalog,
} from 'platejs/labs/workspace';
import { WorkspaceProvider } from 'platejs/labs/workspace/react';

const documents: DocCatalog = {
  editor: (id) => openEditors.get(id) ?? null,
  list: () => summaries,
  subscribe: (listener) => onDocumentChange(listener),
};
const transclusions = createWorkspaceTransclusion(documents);

<WorkspaceProvider source={documents}>{children}</WorkspaceProvider>;
```
