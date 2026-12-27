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
  hiddenBoundaries,
  nestedRoots,
  nodeViews,
} from 'platejs/react';
import { externalText } from 'platejs/react/external-text';
import { browserHandle } from 'platejs/test';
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
  nodeViews(),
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
