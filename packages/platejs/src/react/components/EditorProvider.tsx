import React from 'react';

import type { Editor } from '../editor/Editor';
import {
  getPlateTarget,
  PlateScopeContext,
  type PlateTarget,
  useFixedScope,
} from '../internal/plate-context';

/** Provide an existing editor to controls without creating a model or mounted view. */
export function EditorProvider({
  children,
  editor,
}: {
  children: React.ReactNode;
  editor: Editor | null;
}) {
  const target = React.useMemo<PlateTarget | null>(
    () =>
      editor
        ? {
            editor,
            containerRef: {
              get current() {
                return getPlateTarget(editor)?.containerRef.current ?? null;
              },
            },
            editableRef: {
              get current() {
                return (
                  getPlateTarget(editor)?.editableRef.current ??
                  editor.api.dom.editable()
                );
              },
            },
          }
        : null,
    [editor]
  );
  const scope = useFixedScope(target, { fromProvider: true });
  return <PlateScopeContext value={scope}>{children}</PlateScopeContext>;
}
