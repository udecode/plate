import React from 'react';

import type { Editor } from '../../../core';
import { EditorRoot, type ExitOptions } from '../../../react/editor-root';
import { PlateView, type PlateViewProps } from '../../../react/plate-view';

/** Props for rendering a nested content root slot inside a composite element view. */
export interface NestedContentRootSlotProps {
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly editor?: Editor;
  readonly nested?: ExitOptions | boolean;
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  readonly rootKey: string;
  readonly slotName?: string;
  readonly tabIndex?: number;
  readonly virtual?: PlateViewProps['virtual'];
}

/** Renders a nested named document root directly on Wave 2A EditorRoot + PlateView. */
export function NestedContentRootSlot({
  autoFocus,
  className,
  editor,
  nested = true,
  placeholder,
  readOnly,
  rootKey,
  slotName = 'default',
  tabIndex,
  virtual,
}: NestedContentRootSlotProps): React.ReactElement {
  return React.createElement(
    'div',
    {
      contentEditable: false,
      'data-editor-content-root-key': rootKey,
      'data-editor-content-root-slot': slotName,
      suppressContentEditableWarning: true,
    },
    React.createElement(
      EditorRoot,
      { editor, nested, readOnly, root: rootKey },
      React.createElement(PlateView, {
        autoFocus,
        className,
        placeholder,
        readOnly,
        root: rootKey,
        tabIndex,
        virtual,
      })
    )
  );
}
