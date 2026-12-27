import type React from 'react';

import type { Editor } from '../core';
import {
  EditableRefContext,
  EditorContext,
  FollowCaretContext,
} from './context';
import { wrapProviders } from './plate-view-shared';

/** Props for the root `Plate` React context provider component. */
export interface PlateProps<TEditor = Editor> {
  readonly children?: React.ReactNode;
  readonly editableRef?: React.RefObject<HTMLDivElement | null>;
  readonly editor: TEditor | null;
}

/**
 * Lightweight React context provider binding an `Editor` instance to a subtree.
 * Pins the provided editor (disabling caret following) without mounting DOM or
 * duplicating `wrapRoot` slots when binding external controls.
 */
export function Plate<TEditor = Editor>({
  children,
  editableRef: providedEditableRef,
  editor,
}: PlateProps<TEditor>): React.ReactElement {
  return wrapProviders(
    [
      [FollowCaretContext.Provider, false],
      [EditorContext.Provider, editor ?? null],
      [EditableRefContext.Provider, providedEditableRef ?? null],
    ],
    children
  );
}
