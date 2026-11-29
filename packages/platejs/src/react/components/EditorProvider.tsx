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
  const target = React.useMemo<PlateTarget | null>(() => {
    if (!editor) return null;

    let ownContainer: HTMLDivElement | null = null;
    let ownEditable: HTMLElement | null = null;

    return {
      editor,
      containerRef: {
        get current() {
          return (
            ownContainer ?? getPlateTarget(editor)?.containerRef.current ?? null
          );
        },
        set current(value) {
          ownContainer = value;
        },
      },
      editableRef: {
        get current() {
          return (
            ownEditable ??
            getPlateTarget(editor)?.editableRef.current ??
            editor.api.dom.editable()
          );
        },
        set current(value) {
          ownEditable = value;
        },
      },
    };
  }, [editor]);
  const scope = useFixedScope(target, { fromProvider: true });
  return <PlateScopeContext value={scope}>{children}</PlateScopeContext>;
}
