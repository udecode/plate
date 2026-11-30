import { ElementApi, type Location, type NodeKey } from '../../../core';
import { BaseLockPlugin } from '../../../features/lock/lib';
import { toReactPlugin, useEditor, useEditorSelector } from '../../core';

/** React plugin for client-side per-block locking. */
export const LockPlugin = toReactPlugin(BaseLockPlugin);

const UNINSTALLED_LOCK_DEPENDENCIES = ['configuration'] as const;
const SELECTION_LOCK_DEPENDENCIES = [
  'configuration',
  'properties',
  'structure',
  'replace',
  'selection',
] as const;
const TARGET_LOCK_DEPENDENCIES = [
  'configuration',
  'properties',
  'structure',
  'replace',
] as const;

/**
 * Subscribe to whether the target block (or current selection) is effectively
 * locked via its own `locked` flag, an ancestor, or a locked parent root.
 * Returns `false` without document-commit wakes when `LockPlugin` is not installed.
 */
export const useIsLocked = (at?: Location | NodeKey): boolean => {
  const editor = useEditor();
  const { installed } = editor.plugin(BaseLockPlugin);
  const status = useEditorSelector(
    (currentEditor) => {
      const lock = currentEditor.plugin(BaseLockPlugin);

      if (!lock.installed) return 0;

      return lock.read.isLocked(at) ? 2 : 1;
    },
    {
      dependsOn: !installed
        ? UNINSTALLED_LOCK_DEPENDENCIES
        : at === undefined
          ? SELECTION_LOCK_DEPENDENCIES
          : TARGET_LOCK_DEPENDENCIES,
    }
  );

  return status === 2;
};

/**
 * Subscribe to whether the target block (or current selection) directly owns
 * `locked: true`, ignoring ancestor locks. Scopes updates to `nodeKey` when a
 * `NodeKey` is passed to avoid per-block selector fan-out. Returns `false`
 * without document-commit wakes when `LockPlugin` is not installed.
 */
export const useIsOwnLocked = (at?: Location | NodeKey): boolean => {
  const editor = useEditor();
  const { installed } = editor.plugin(BaseLockPlugin);
  const targetKey =
    installed && typeof at === 'string'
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

  const status = useEditorSelector(
    (currentEditor) => {
      const lock = currentEditor.plugin(BaseLockPlugin);

      if (!lock.installed) return 0;

      return lock.read.isOwnLocked(at) ? 2 : 1;
    },
    {
      dependsOn: !installed
        ? UNINSTALLED_LOCK_DEPENDENCIES
        : typeof at === 'string'
          ? targetKey && targetKey !== at
            ? [
                'configuration',
                { kind: 'node', nodeKey: at },
                { kind: 'node', nodeKey: targetKey },
                { kind: 'presence', nodeKey: at },
                { kind: 'path', nodeKey: at },
              ]
            : [
                'configuration',
                { kind: 'node', nodeKey: at },
                { kind: 'presence', nodeKey: at },
              ]
          : at === undefined
            ? SELECTION_LOCK_DEPENDENCIES
            : TARGET_LOCK_DEPENDENCIES,
    }
  );

  return status === 2;
};
