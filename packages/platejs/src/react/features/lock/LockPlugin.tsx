import { ElementApi, type Location, type NodeKey } from '../../../core';
import { BaseLockPlugin } from '../../../features/lock/lib';
import { toReactPlugin, useEditor, useEditorSelector } from '../../core';

/** React plugin for client-side per-block locking. */
export const LockPlugin = toReactPlugin(BaseLockPlugin);

const SELECTION_LOCK_DEPENDENCIES = [
  'properties',
  'structure',
  'selection',
] as const;
const TARGET_LOCK_DEPENDENCIES = ['properties', 'structure'] as const;

/**
 * Subscribe to whether the target block (or current selection) is effectively
 * locked via its own `locked` flag, an ancestor, or a locked parent root.
 */
export const useIsLocked = (at?: Location | NodeKey): boolean =>
  useEditorSelector(
    (editor) => editor.plugin(BaseLockPlugin).read.isLocked(at),
    {
      dependsOn:
        at === undefined
          ? SELECTION_LOCK_DEPENDENCIES
          : TARGET_LOCK_DEPENDENCIES,
    }
  );

/**
 * Subscribe to whether the target block (or current selection) directly owns
 * `locked: true`, ignoring ancestor locks. Scopes updates to `nodeKey` when a
 * `NodeKey` is passed to avoid per-block selector fan-out.
 */
export const useIsOwnLocked = (at?: Location | NodeKey): boolean => {
  const editor = useEditor();
  const targetKey =
    typeof at === 'string'
      ? editor.read((state) => {
          const entry = state.nodes.get(at);

          if (!entry) return null;

          const [node] = entry;

          if (ElementApi.isElement(node) && state.schema.isBlock(node)) {
            return at;
          }

          const block = state.nodes.block({ at });

          return block ? state.key(block[0]) : null;
        })
      : null;

  return useEditorSelector(
    (currentEditor) =>
      currentEditor.plugin(BaseLockPlugin).read.isOwnLocked(at),
    {
      dependsOn:
        typeof at === 'string'
          ? targetKey && targetKey !== at
            ? [
                { kind: 'node', nodeKey: at },
                { kind: 'node', nodeKey: targetKey },
                { kind: 'presence', nodeKey: at },
                { kind: 'path', nodeKey: at },
              ]
            : [
                { kind: 'node', nodeKey: at },
                { kind: 'presence', nodeKey: at },
              ]
          : at === undefined
            ? SELECTION_LOCK_DEPENDENCIES
            : TARGET_LOCK_DEPENDENCIES,
    }
  );
};
