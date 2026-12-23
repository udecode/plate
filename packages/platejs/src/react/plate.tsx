import React, { useRef } from 'react';

import type { Editor } from '../core';
import {
  collectPluginSlotComponents,
  EditableRefContext,
  EditorContext,
  useEditorKit,
} from './context';

/** Props for the root `Plate` React context provider component. */
export interface PlateProps {
  readonly children?: React.ReactNode;
  readonly editableRef?: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}

/**
 * Lightweight React context provider binding an `Editor` instance to a subtree.
 * Mounts no DOM and creates no view scope (fast path for multi-editor mounts).
 */
export function Plate({
  children,
  editableRef: providedEditableRef,
  editor,
}: PlateProps): React.ReactElement {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const editableRef = providedEditableRef ?? internalRef;
  const kit = useEditorKit(editor);
  let content: React.ReactNode = children;
  if (kit) {
    const wrappers = collectPluginSlotComponents(editor, 'wrapRoot');
    for (let i = wrappers.length - 1; i >= 0; i -= 1) {
      const { component: Wrapper, key } = wrappers[i];
      content = React.createElement(Wrapper, { editableRef, key }, content);
    }
  }
  return React.createElement(
    EditorContext.Provider,
    { value: editor },
    React.createElement(
      EditableRefContext.Provider,
      { value: editableRef },
      content
    )
  );
}
