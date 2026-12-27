import { useInsertionEffect, useMemo } from 'react';

import type { CreateEditorOptions } from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { createEditorInternal } from '../../../core/editor-create';
import {
  type EditorOptionKey,
  readEditorOptions,
} from '../../../core/editor-options';
import { elementIdServices } from '../../../core/element-ids';
import { wrapViewAttributes } from '../../../react/attributes';
import { viewAttributeWrappers } from '../../../react/dom-state';
import type { Editor } from '../../../react/types';
import { installAnchorCommitTracking } from '../../anchors/react/tracking';
import { NavigationFeedbackPlugin } from '../../navigation/react/feedback';
import { HistoryPlugin } from '../../root/base';

export type { CreateEditorOptions };

const REACT_DEFAULT_PLUGINS = [
  NavigationFeedbackPlugin,
  HistoryPlugin,
] as const;

const USE_CREATE_EDITOR_DEP_KEYS: readonly EditorOptionKey[] = ['id', 'userId'];

function createReactEditor(
  options: CreateEditorOptions | undefined,
  preValidated: boolean
): Editor {
  const ed = createEditorInternal(options, {
    assertAuthoring: true,
    defaultPlugins: REACT_DEFAULT_PLUGINS,
    elementIdServices,
    preValidated,
  });
  viewAttributeWrappers.set(ed, wrapViewAttributes);
  return installAnchorCommitTracking(ed, ed);
}

/** Creates a React-ready Plate editor instance configured with unified AX `plugins`. */
export function createEditor(options?: CreateEditorOptions): Editor {
  return createReactEditor(options, false);
}

/** Creates and memoizes a React Plate editor instance across renders. */
export function useCreateEditor(
  options?: CreateEditorOptions,
  deps: readonly unknown[] = []
): Editor {
  const { id, userId } = readEditorOptions(options, USE_CREATE_EDITOR_DEP_KEYS);
  const userKey = userId || 'local';
  const editor = useMemo(() => {
    const rest = readEditorOptions(
      options,
      undefined,
      USE_CREATE_EDITOR_DEP_KEYS
    ) as Record<string, unknown>;
    rest.userId = userKey;
    if (id !== undefined) rest.id = id;
    return createReactEditor(rest, true);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed by id, userId, and caller deps
  }, [id, userKey, ...deps]);

  // Stop new work immediately, retaining reads through child layout and passive cleanup.
  useInsertionEffect(
    () => () => {
      const controls = EDITOR_INTERNALS.get(editor);
      if (controls) controls.retiring = true;
      queueMicrotask(() => editor.destroy());
    },
    [editor]
  );
  return editor;
}
