'use client';

import React from 'react';

import type { Element, RootKey } from '../../facade';
import { PliteEditorContent } from '../internal/plite-components';
import {
  type EditorContentProps,
  useEditorContentView,
} from './EditorContentView.internal';

export type {
  EditableDOMBeforeInputContext,
  EditableDOMBeforeInputHandler,
  EditableHandlerContext,
  EditableInputEventContext,
  EditableKeyDownHandler,
  EditablePointerSelectionEndHandler,
  EditorContentProps,
} from './EditorContentView.internal';

/**
 * EditorContent with plugins.
 *
 * - DOM handler props
 * - ReadOnly prop
 * - Slots.afterEditable
 * - Slots.beforeEditable
 * - Plugin renderers and hooks
 */
function EditorContent<
  TElement extends Element = Element,
  TRoot extends RootKey = RootKey,
>(props: EditorContentProps<TElement, TRoot>) {
  return useEditorContentView({
    ...(props as unknown as EditorContentProps),
    editable: PliteEditorContent,
    editableExtra: {},
  });
}

export { EditorContent };
