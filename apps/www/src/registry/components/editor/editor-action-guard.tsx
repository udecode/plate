'use client';

import * as React from 'react';

export type EditorAction = 'ai' | 'comment' | 'suggestion';

const EditorActionGuardContext = React.createContext<
  ((action: EditorAction) => boolean) | null
>(null);

/**
 * Lets the host intercept editor actions, such as opening a sign-in dialog
 * before a signed-out viewer comments. `guard` returns `false` to block.
 */
export function EditorActionGuardProvider({
  children,
  guard,
}: {
  children: React.ReactNode;
  guard: (action: EditorAction) => boolean;
}) {
  return (
    <EditorActionGuardContext.Provider value={guard}>
      {children}
    </EditorActionGuardContext.Provider>
  );
}

export function useEditorActionGuard() {
  return React.use(EditorActionGuardContext);
}
