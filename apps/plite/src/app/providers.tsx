'use client';

import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { createEditor } from 'platejs';
import { EditorInspectorContext } from 'platejs/react';
import { browserHandle } from 'platejs/testing';
import type { ReactNode } from 'react';

// Specs build a remote peer's change in the page, because the managed runner
// builds no plitejs dist for the Playwright process to import.
Object.assign(globalThis, { createPeerEditor: createEditor });

export function Providers({ children }: { children: ReactNode }) {
  return (
    <EditorInspectorContext.Provider value={browserHandle}>
      <NuqsAdapter>{children}</NuqsAdapter>
    </EditorInspectorContext.Provider>
  );
}
