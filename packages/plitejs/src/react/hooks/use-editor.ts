import {
  type DependencyList,
  useEffect,
  useInsertionEffect,
  useMemo,
} from 'react';

import type { EditorValueFromPlugins, Value } from '../..';
import { createEditorOwner, type EditorOwner } from '../../core/editor-owner';
import type { PluginsFromOptions } from '../../create-editor';
import {
  type CheckedEditorOptions,
  readEditorOptions,
} from '../../internal/editor-options';
import {
  type CreateEditorOptions,
  createReactEditorFromResolved,
  type Editor,
  REACT_EDITOR_OPTION_KEYS,
} from '../plugin/with-react';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';

const HOOK_DEP_KEYS = {
  id: true,
} as const;

/**
 * Creates one React editor instance for the component lifetime.
 *
 * Use this inside a component or custom hook that owns the editor lifetime.
 * `initialValue` seeds the editor once; replace document content later through
 * editor commands instead of changing props. Plugins take resources outside
 * the editor, such as a sync connection, when React commits the component, and
 * give them back when it unmounts or `deps` change. Use `createEditor` when an
 * editor must be created outside React ownership.
 */
export function useCreateEditor(
  options?: CreateEditorOptions,
  deps?: DependencyList
): Editor;

export function useCreateEditor<
  const TOptions extends CreateEditorOptions<Value, readonly unknown[]>,
>(
  options: CheckedEditorOptions<
    TOptions,
    CreateEditorOptions<Value, readonly unknown[]>
  >,
  deps?: DependencyList
): Editor<
  EditorValueFromPlugins<PluginsFromOptions<TOptions>>,
  PluginsFromOptions<TOptions>
>;

export function useCreateEditor<
  V extends Value,
  const TPlugins extends readonly unknown[],
>(
  options: CreateEditorOptions<V, TPlugins> & {
    plugins: TPlugins;
  },
  deps?: DependencyList
): Editor<V, TPlugins>;

export function useCreateEditor<V extends Value>(
  options: CreateEditorOptions<V>,
  deps?: DependencyList
): Editor<V>;

export function useCreateEditor(
  options: CreateEditorOptions<Value, readonly unknown[]> | undefined,
  deps?: DependencyList
): Editor;

export function useCreateEditor<
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins> = {},
  deps: DependencyList = []
): Editor<V, TPlugins> {
  // Later renders skip createEditor, so validate every render and capture id.
  const picked = readEditorOptions(options, REACT_EDITOR_OPTION_KEYS, {
    pick: HOOK_DEP_KEYS,
  });
  const editorId = picked.id;
  const owner = useMemo(() => {
    const rest = readEditorOptions(options, REACT_EDITOR_OPTION_KEYS, {
      omit: HOOK_DEP_KEYS,
      validated: true,
    });

    return createEditorOwner(() =>
      createReactEditorFromResolved({ ...rest, ...picked }, true)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Caller-supplied deps and options.id own the editor lifetime.
  }, [editorId, ...deps]);

  useEditorOwner(owner);

  return owner.editor;
}

/** @internal */
export const useEditorOwner = (owner: EditorOwner) => {
  useInsertionEffect(() => () => owner.retire(), [owner]);
  useIsomorphicLayoutEffect(() => {
    owner.startUnlessViewStarted();
    owner.layoutConnected();

    return () => owner.layoutDisconnected();
  }, [owner]);
  useEffect(() => {
    owner.passiveConnected();

    return () => owner.passiveDisconnected();
  }, [owner]);
};
