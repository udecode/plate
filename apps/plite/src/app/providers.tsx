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
import { externalDrop } from 'platejs/dnd/react';
import {
  EditorInspectorContext,
  EditorViewFeatures,
  externalText,
  hiddenBoundaries,
  nestedRoots,
  decorations,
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
  decorations(),
  externalDrop(),
  externalText(),
  hiddenBoundaries(),
];

export function Providers({ children }: { children: ReactNode }) {
  return (
    <EditorInspectorContext.Provider value={browserHandle}>
      <EditorViewFeatures.Provider value={exampleStages}>
        <NuqsAdapter>{children}</NuqsAdapter>
      </EditorViewFeatures.Provider>
    </EditorInspectorContext.Provider>
  );
}
