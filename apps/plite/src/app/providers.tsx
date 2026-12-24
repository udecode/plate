'use client';

import { NuqsAdapter } from 'nuqs/adapters/next/app';
import {
  createEditor,
  InsertText,
  lastCommitGet,
  marksAdd,
  nodesInsert,
  nodesMove,
  nodesRemove,
  nodesUnset,
  selectionSet,
  textDelete,
} from 'platejs';
import {
  EditorInspectorContext,
  EditorViewStages,
  externalText,
  hiddenBoundaries,
  nestedRoots,
  overlays,
} from 'platejs/react';
import { browserHandle } from 'platejs/testing';
import type { ReactNode } from 'react';

// Specs build a remote peer's change in the page, because the managed runner
// builds no plitejs dist for the Playwright process to import.
Object.assign(globalThis, {
  createPeerEditor: createEditor,
  platePeerAx: {
    InsertText,
    lastCommitGet,
    marksAdd,
    nodesInsert,
    nodesMove,
    nodesRemove,
    nodesUnset,
    selectionSet,
    textDelete,
  },
});
const exampleStages = [
  nestedRoots(),
  overlays(),
  externalText(),
  hiddenBoundaries(),
];

export function Providers({ children }: { children: ReactNode }) {
  return (
    <EditorInspectorContext.Provider value={browserHandle}>
      <EditorViewStages.Provider value={exampleStages}>
        <NuqsAdapter>{children}</NuqsAdapter>
      </EditorViewStages.Provider>
    </EditorInspectorContext.Provider>
  );
}
