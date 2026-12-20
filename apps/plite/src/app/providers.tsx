'use client';

import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { createEditor } from 'platejs';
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
Object.assign(globalThis, { createPeerEditor: createEditor });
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
