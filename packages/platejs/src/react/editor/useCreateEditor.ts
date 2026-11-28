import React from 'react';

import {
  createEditorOwner,
  type RuntimePluginReference,
  type Value,
} from '../../facade';
import type { EditorApplicationSchema } from '../../lib';
import { resolveEditorUserId } from '../../lib/editor/editorUser.internal';
import {
  type PlatePluginsFromTuple,
  readEditorOptions,
  type RuntimePluginsFromTuple,
} from '../../lib/editor/withPlite';
import { useIsomorphicLayoutEffect } from '../internal/react-helpers';
import type { Editor } from './Editor';
import {
  type CreateEditorOptions,
  createDormantPlateEditor,
  USE_CREATE_EDITOR_OPTION_KEYS,
} from './withPlate';

type UseCreateEditorReturn<TEnabled, TEditor> = TEnabled extends false
  ? null
  : TEnabled extends true | undefined
    ? TEditor
    : TEditor | null;

type UseCreateEditorEnabledOption<TEnabled> = [TEnabled] extends [false]
  ? { enabled: false }
  : { enabled?: TEnabled };

const HOOK_DEP_KEYS = {
  enabled: true,
  id: true,
  userId: true,
} as const;

type UseCreateEditorResult<
  TPlugins extends readonly RuntimePluginReference[],
  TSchema,
> = Editor<
  Value,
  RuntimePluginsFromTuple<TPlugins>,
  PlatePluginsFromTuple<TPlugins>,
  TSchema
>;

/**
 * Creates a Plate editor for the component lifetime.
 *
 * The editor is memoized by `id`, `userId`, `enabled` and `deps`. Plugins
 * take resources outside the editor, such as a Yjs document, when React
 * commits the component, and give them back when it unmounts or the editor is
 * replaced.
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
 *     enabled,
 *   },
 *   [enabled]
 * ); // Re-create when enabled changes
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
  options?: undefined,
  deps?: React.DependencyList
): UseCreateEditorResult<readonly [], undefined>;
export function useCreateEditor<
  const TSchema extends EditorApplicationSchema | undefined = undefined,
  TEnabled extends boolean | undefined = undefined,
>(
  options: CreateEditorOptions<readonly [], TSchema> &
    UseCreateEditorEnabledOption<TEnabled>,
  deps?: React.DependencyList
): UseCreateEditorReturn<TEnabled, UseCreateEditorResult<readonly [], TSchema>>;
export function useCreateEditor<
  const TPlugins extends readonly RuntimePluginReference[] = readonly [],
  const TSchema extends EditorApplicationSchema | undefined = undefined,
  TEnabled extends boolean | undefined = undefined,
>(
  options: CreateEditorOptions<TPlugins, TSchema> &
    UseCreateEditorEnabledOption<TEnabled> & {
      plugins: TPlugins;
    },
  deps?: React.DependencyList
): UseCreateEditorReturn<TEnabled, UseCreateEditorResult<TPlugins, TSchema>>;
export function useCreateEditor(
  options:
    | (CreateEditorOptions & {
        enabled?: true;
      })
    | undefined,
  deps?: React.DependencyList
): UseCreateEditorResult<readonly [], undefined>;
export function useCreateEditor(
  options:
    | (CreateEditorOptions & {
        enabled?: boolean;
      })
    | undefined,
  deps?: React.DependencyList
): UseCreateEditorResult<readonly [], undefined> | null;
export function useCreateEditor(
  options: object = {},
  deps: React.DependencyList = []
): unknown {
  const hookOptions = options as CreateEditorOptions & { enabled?: boolean };
  const picked = readEditorOptions(hookOptions, USE_CREATE_EDITOR_OPTION_KEYS, {
    pick: HOOK_DEP_KEYS,
  });
  const { enabled, id, userId } = picked;
  const userKey = resolveEditorUserId(userId);

  const owner = React.useMemo(
    () => {
      if (enabled === false) return null;

      const rest = readEditorOptions(
        hookOptions,
        USE_CREATE_EDITOR_OPTION_KEYS,
        { omit: HOOK_DEP_KEYS, validated: true }
      );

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
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- [P0 behavior-boundary] The editor is keyed by id, user, enabled and caller-supplied dependencies; other option changes keep the current editor.
    [id, userKey, enabled, ...deps]
  );

  React.useInsertionEffect(() => (owner ? owner.retire : undefined), [owner]);
  useIsomorphicLayoutEffect(() => {
    if (!owner) return undefined;
    owner.startUnlessViewStarted();
    owner.layoutConnected();

    return owner.layoutDisconnected;
  }, [owner]);
  React.useEffect(() => {
    if (!owner) return undefined;
    owner.passiveConnected();

    return owner.passiveDisconnected;
  }, [owner]);

  return owner?.editor ?? null;
}
