import {
  ElementApi,
  RangeApi,
  SelectionApi,
  type Element,
  type Location,
  type NodeKey,
} from '../../../core';
import { EditorRefusalError } from '../../../facade';
import { BaseLockPlugin } from '../../../features/lock/lib';
import {
  type Editor,
  toReactPlugin,
  useEditor,
  useEditorSelector,
} from '../../core';

const resolveShortcutTargetKeys = (editor: Editor): readonly NodeKey[] =>
  editor.read((state) => {
    const selection = state.selection.value();

    if (!selection) return [];

    const keys = new Set<NodeKey>();
    const promotedCellKeys = new Set<NodeKey>();
    const innerLockedCellKeys = new Set<NodeKey>();
    const addBlockEntry = (
      blockNode: Element,
      blockPath: readonly number[]
    ) => {
      const blockKey = state.key(blockNode);
      const cellEntry =
        blockNode.type === 'tableCell'
          ? ([blockNode, blockPath] as const)
          : state.nodes.above({
              at: blockPath,
              match: (node): node is Element =>
                ElementApi.isElement(node) && node.type === 'tableCell',
              mode: 'lowest',
            });
      const cellKey = cellEntry ? state.key(cellEntry[0]) : null;

      if ((blockNode as { locked?: boolean }).locked === true) {
        if (blockKey) keys.add(blockKey);
        if (cellKey && cellKey !== blockKey) {
          innerLockedCellKeys.add(cellKey);
        }

        return;
      }

      if (cellEntry) {
        const lockingAncestor = state.nodes.above({
          at: blockPath,
          match: (node): node is Element =>
            ElementApi.isElement(node) &&
            (node as { locked?: boolean }).locked === true,
          mode: 'lowest',
        });

        if (
          lockingAncestor &&
          lockingAncestor[1].length > cellEntry[1].length
        ) {
          if (blockKey) keys.add(blockKey);
          if (cellKey) innerLockedCellKeys.add(cellKey);

          return;
        }

        if (cellKey) {
          keys.add(cellKey);
          promotedCellKeys.add(cellKey);
        }

        return;
      }

      if (blockKey) keys.add(blockKey);
    };
    const addBlock = (at: Location) => {
      const entry = state.nodes.above({
        at,
        match: (node): node is Element =>
          ElementApi.isElement(node) && state.schema.isBlock(node),
        mode: 'lowest',
      });

      if (entry) {
        addBlockEntry(entry[0], entry[1]);
      }
    };

    if (SelectionApi.isGrid(selection)) {
      const grid = state.selection.grid(selection);

      if (!grid) return [];

      for (const cellPath of grid.cellPaths) {
        const entry = state.nodes.get(cellPath);

        if (
          entry &&
          ElementApi.isElement(entry[0]) &&
          state.schema.isBlock(entry[0])
        ) {
          const key = state.key(entry[0]);

          if (key) keys.add(key);
        }
      }

      return [...keys];
    }

    const selectedNodes = state.selection.nodes();

    if (selectedNodes.length > 0) {
      for (const [node, path] of selectedNodes) {
        if (ElementApi.isElement(node) && state.schema.isBlock(node)) {
          const key = state.key(node);

          if (key) keys.add(key);
        } else {
          addBlock(path);
        }
      }

      return [...keys];
    }

    const addRangeBlocks = (range: Location) => {
      if (RangeApi.isRange(range) && RangeApi.isExpanded(range)) {
        for (const [node, path] of state.nodes.blocks({
          at: range,
          mode: 'lowest',
        })) {
          addBlockEntry(node, path);
        }
      } else {
        addBlock(range);
      }
    };

    if (SelectionApi.isMultiRange(selection)) {
      for (const range of selection.ranges) {
        addRangeBlocks(range);
      }
    } else if (RangeApi.isRange(selection)) {
      addRangeBlocks(selection);
    }

    // Never double-lock a cell on top of an already-locked descendant inside
    // that cell during an expanded range selection.
    for (const cellKey of innerLockedCellKeys) {
      if (promotedCellKeys.has(cellKey)) {
        keys.delete(cellKey);
      }
    }

    return [...keys];
  });

const findLockingAncestorKeys = (
  editor: Editor,
  targetKeys: readonly NodeKey[]
): readonly string[] =>
  editor.read((state) => {
    const ancestors = new Set<string>();

    for (const key of targetKeys) {
      const ancestor = state.nodes.above({
        at: key,
        match: (node): node is Element =>
          ElementApi.isElement(node) &&
          (node as { locked?: boolean }).locked === true,
        mode: 'highest',
      });

      if (ancestor) {
        const ancestorKey = state.key(ancestor[0]);

        if (ancestorKey) ancestors.add(ancestorKey);
      }
    }

    return [...ancestors];
  });

/** React plugin for per-block locking with `Mod+Shift+L` toggle shortcut. */
export const LockPlugin = toReactPlugin(BaseLockPlugin).extend({
  shortcuts: {
    toggle: {
      keys: 'mod+shift+l',
      handler: ({ editor }) => {
        if (editor.read.view.isReadOnly()) return false;

        const lock = editor.plugin(BaseLockPlugin);

        if (!lock.installed) return false;

        const targetKeys = resolveShortcutTargetKeys(editor);

        if (targetKeys.length === 0) return false;

        const eligibleKeys: NodeKey[] = [];
        const inheritedKeys: NodeKey[] = [];

        for (const key of targetKeys) {
          const ownLocked = lock.read.isOwnLocked(key);

          if (ownLocked || !lock.read.isLocked(key)) {
            eligibleKeys.push(key);
          } else {
            inheritedKeys.push(key);
          }
        }

        if (eligibleKeys.length === 0) {
          const blockingKeys = findLockingAncestorKeys(editor, inheritedKeys);

          editor.update(() => {
            throw new EditorRefusalError(
              { blockingKeys, reason: 'block-locked' },
              'This block is locked by a parent block.'
            );
          });

          return true;
        }

        const shouldLock = !eligibleKeys.every((key) =>
          lock.read.isOwnLocked(key)
        );

        editor.update((tx) => {
          const lockTx = tx.plugin(BaseLockPlugin);

          for (const key of eligibleKeys) {
            if (shouldLock) {
              lockTx.lock({ at: key });
            } else {
              lockTx.unlock({ at: key });
            }
          }
        });

        return true;
      },
    },
  },
});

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
