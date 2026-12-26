import { EditorInspectorContext } from 'platejs/react';
import { browserHandle } from 'platejs/test';

export function BrowserInspector({ children }: { children: React.ReactNode }) {
  return (
    <EditorInspectorContext.Provider value={browserHandle}>
      {children}
    </EditorInspectorContext.Provider>
  );
}
