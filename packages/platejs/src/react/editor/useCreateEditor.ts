import React from 'react';

import { createEditorOwner, type RuntimePluginReference } from '../../facade';
import type { EditorApplicationSchema } from '../../lib';
import { resolveEditorUserId } from '../../lib/editor/editorUser.internal';
import { readEditorOptions } from '../../lib/editor/withPlite';
import { useIsomorphicLayoutEffect } from '../internal/react-helpers';
import {
  type CreateEditorOptions,
  createDormantPlateEditor,
  type PlateReactEditorResult,
  REACT_EDITOR_OPTION_KEYS,
  type RequiredPluginCreateEditorOptions,
  type RequiredSchemaCreateEditorOptions,
} from './withPlate';

const HOOK_DEP_KEYS = {
  id: true,
  userId: true,
} as const;

/**
 * Creates a Plate editor for the component lifetime.
 *
 * The editor is memoized by `id`, `userId` and `deps`. Plugins take resources
 * outside the editor, such as a sync connection, when React commits the
 * component, and give them back when it unmounts or the editor is replaced.
 *
 * Examples:
 *
 * ```ts
 * const editor = useCreateEditor({
 *   plugins: [ParagraphPlugin, HeadingPlugin],
 *   initialValue: [{ type: 'paragraph', children: [{ text: 'Hello world!' }] }],
 * });
 *
 * // Editor with custom dependencies
 * const editor = useCreateEditor(
 *   {
 *     plugins: [ParagraphPlugin],
 *     initialValue,
 *   },
 *   [documentKey]
 * ); // Re-create when documentKey changes
 *
 * // Name the schema only when persisted or collaborative state needs lineage.
 * const persistedEditor = useCreateEditor({
 *   schema: { id: 'acme-document', version: 1 },
 * });
 * ```
 *
 * A change of `id`, or of the user that `userId` names, creates a new editor
 * from the options of that render; a missing, empty or `'local'` `userId` all
 * name the local user. The old editor's unsaved document and comments are
 * dropped, so pass them in as the new editor's initial value and comments.
 *
 * @param options - Configuration options for creating the Plate editor
 * @param deps - Values that replace the editor when they change (default: [])
 * @see {@link createEditor} for imperative editor creation.
 */
export function useCreateEditor(
  options?: CreateEditorOptions<readonly [], undefined>,
  deps?: React.DependencyList
): PlateReactEditorResult<readonly [], undefined>;
export function useCreateEditor<
  const TPlugins extends readonly RuntimePluginReference[],
  const TSchema extends EditorApplicationSchema | undefined,
>(
  options: RequiredPluginCreateEditorOptions<TPlugins, TSchema> & {
    schema: TSchema;
  },
  deps?: React.DependencyList
): PlateReactEditorResult<TPlugins, TSchema>;
export function useCreateEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: RequiredPluginCreateEditorOptions<TPlugins, undefined> & {
    schema?: undefined;
  },
  deps?: React.DependencyList
): PlateReactEditorResult<TPlugins, undefined>;
export function useCreateEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: RequiredPluginCreateEditorOptions<
    TPlugins,
    EditorApplicationSchema | undefined
  >,
  deps?: React.DependencyList
): PlateReactEditorResult<TPlugins, EditorApplicationSchema | undefined>;
export function useCreateEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: CreateEditorOptions<TPlugins> & { plugins: TPlugins },
  deps?: React.DependencyList
): PlateReactEditorResult<TPlugins, EditorApplicationSchema | undefined>;
export function useCreateEditor<
  const TSchema extends EditorApplicationSchema | undefined,
>(
  options: RequiredSchemaCreateEditorOptions<TSchema>,
  deps?: React.DependencyList
): PlateReactEditorResult<readonly [], TSchema>;
export function useCreateEditor(
  options: CreateEditorOptions | undefined,
  deps?: React.DependencyList
): PlateReactEditorResult<readonly [], undefined>;
export function useCreateEditor(
  options: object = {},
  deps: React.DependencyList = []
): unknown {
  const hookOptions = options as CreateEditorOptions;
  const picked = readEditorOptions(hookOptions, REACT_EDITOR_OPTION_KEYS, {
    pick: HOOK_DEP_KEYS,
  });
  const { id, userId } = picked;
  const userKey = resolveEditorUserId(userId);

  const owner = React.useMemo(
    () => {
      const rest = readEditorOptions(hookOptions, REACT_EDITOR_OPTION_KEYS, {
        omit: HOOK_DEP_KEYS,
        validated: true,
      });

      return createEditorOwner(() =>
        createDormantPlateEditor(
          {
            ...rest,
            ...('id' in picked ? { id } : {}),
            plugins: rest.plugins ?? [],
            ...('userId' in picked ? { userId } : {}),
          },
          true
        )
      );
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- [P0 behavior-boundary] The editor is keyed by id, user and caller-supplied dependencies; other option changes keep the current editor.
    [id, userKey, ...deps]
  );

  React.useInsertionEffect(() => owner.retire, [owner]);
  useIsomorphicLayoutEffect(() => {
    owner.startUnlessViewStarted();
    owner.layoutConnected();

    return owner.layoutDisconnected;
  }, [owner]);
  React.useEffect(() => {
    owner.passiveConnected();

    return owner.passiveDisconnected;
  }, [owner]);

  return owner.editor;
}
