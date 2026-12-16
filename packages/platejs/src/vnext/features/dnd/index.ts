import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  pathEquals,
} from '../../core';

/** The block link hotkey, as each platform prints it. */
export const BLOCK_LINK_KEYS = {
  apple: 'meta+ctrl+l',
  other: 'ctrl+alt+l',
} as const;

/** The block duplication hotkey, bound when blocks are node-selected. */
export const DUPLICATE_BLOCK_KEYS = 'mod+d' as const;

/** Screen-reader announcements used by keyboard block-move shortcuts. */
export type DndAnnouncements = Readonly<{
  moveDown?: string;
  moveUp?: string;
}>;

/** Result passed to `onCopyBlockLink` after a block-link copy attempt. */
export type CopyBlockLinkResult = Readonly<{
  copied: boolean;
  url: string | null;
}>;

/** Editor-level configuration for `BaseDndPlugin`. */
export type DndPluginState = {
  announcements: DndAnnouncements;
  draggingPath: Path | null;
  getBlockUrl?: ((key: any) => string | null | undefined) | null;
  onCopyBlockLink: ((result: CopyBlockLinkResult) => void) | null;
};

/** Admitted side-drop target offered as a non-drag handle menu action. */
export type DndBesideTarget = Readonly<{
  direction: 'next' | 'previous';
  to: Readonly<{ key: NodeKey; side: 'end' | 'start' }>;
}>;

/** Block selection payload associated with a block menu action snapshot. */
export type DndNodeSelection = Readonly<{
  kind: 'node';
  mode?: 'block' | 'inline';
  paths: readonly Path[];
}>;

/** Semantic block-handle menu admission snapshot for a block. */
export type DndBlockActions = Readonly<{
  beside: readonly DndBesideTarget[];
  canDuplicate: boolean;
  canMoveDown: boolean;
  canMoveUp: boolean;
  canRemove: boolean;
  keys: readonly NodeKey[];
  lockState: 'inherited' | 'none' | 'own';
  locked: boolean;
  selection: DndNodeSelection | null;
}>;

export interface InsertBlockBelowOptions {
  readonly onInsert?: (
    context: Readonly<{ hasPlugin: (name: string) => boolean }>
  ) => void;
}

function findElementPath(editor: Editor, target: ElementNode): Path | null {
  if (typeof target.id === 'string' && target.id.length > 0) {
    const byId = editor.read.nodes.get(target.id);
    if (byId) return [...byId[1]];
  }
  const walk = (nodes: readonly Descendant[], prefix: Path): Path | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      if (
        node === target ||
        (typeof target.id === 'string' &&
          target.id.length > 0 &&
          node.id === target.id)
      ) {
        return path;
      }
      const nested = walk(node.children, path);
      if (nested) return nested;
    }
    return null;
  };
  return walk(editor.read.children(), []);
}

function getLockState(
  editor: Editor,
  path: Path
): 'inherited' | 'none' | 'own' {
  const self = editor.read.node(path);
  if (
    isElementNode(self) &&
    (self as Record<string, unknown>).locked === true
  ) {
    return 'own';
  }
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const anc = editor.read.node(path.slice(0, len));
    if (
      isElementNode(anc) &&
      (anc as Record<string, unknown>).locked === true
    ) {
      return 'inherited';
    }
  }
  return 'none';
}

export const DndPlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    const blockSelectionImpl = (
      element: ElementNode
    ): DndNodeSelection | null => {
      const path = findElementPath(ed, element);
      if (!path) return null;
      const sel = ed.read.selection();
      if (sel?.kind === 'node' && sel.paths.some((p) => pathEquals(p, path))) {
        return { kind: 'node', mode: 'block', paths: sel.paths };
      }
      return { kind: 'node', mode: 'block', paths: [path] };
    };

    return {
      actions: (element: ElementNode): DndBlockActions | null => {
        const path = findElementPath(ed, element);
        if (!path || path.length === 0) return null;
        const readOnly = ed.read.view.isReadOnly();
        const lockState = getLockState(ed, path);
        const locked = lockState !== 'none';
        const parentPath = path.slice(0, -1);
        const index = path.at(-1) ?? 0;
        const parentNode =
          parentPath.length === 0 ? null : ed.read.node(parentPath);
        const siblings: readonly Descendant[] =
          parentNode && isElementNode(parentNode)
            ? parentNode.children
            : ed.read.children();
        const canMutate = !readOnly && !locked;
        const selection = blockSelectionImpl(element);
        const keys: NodeKey[] = [];
        for (const p of selection?.paths ?? [path]) {
          const n = ed.read.node(p);
          if (n) keys.push(ed.key(n));
        }
        const beside: DndBesideTarget[] = [];
        if (canMutate && index > 0) {
          const prev = siblings[index - 1];
          if (isElementNode(prev)) {
            beside.push({
              direction: 'previous',
              to: { key: ed.key(prev), side: 'end' },
            });
          }
        }
        if (canMutate && index < siblings.length - 1) {
          const next = siblings[index + 1];
          if (isElementNode(next)) {
            beside.push({
              direction: 'next',
              to: { key: ed.key(next), side: 'start' },
            });
          }
        }
        return {
          beside,
          canDuplicate: canMutate,
          canMoveDown: canMutate && index < siblings.length - 1,
          canMoveUp: canMutate && index > 0,
          canRemove: canMutate,
          keys,
          lockState,
          locked,
          selection,
        };
      },
      blockSelection: blockSelectionImpl,
      hasTableCellSelection: (): boolean => {
        const sel = ed.read.selection();
        if (!sel) return false;
        const paths =
          sel.kind === 'node'
            ? sel.paths
            : sel.kind === 'text'
              ? [sel.anchor.path, sel.focus.path]
              : [];
        return paths.some((p) => {
          for (let len = p.length; len >= 1; len -= 1) {
            const n = ed.read.node(p.slice(0, len));
            if (isElementNode(n) && (n.type === 'td' || n.type === 'th')) {
              return true;
            }
          }
          return false;
        });
      },
      insertBlockBelow: (
        element: ElementNode,
        options?: InsertBlockBelowOptions
      ): boolean => {
        if (ed.read.view.isReadOnly()) return false;
        const path = findElementPath(ed, element);
        if (!path || path.length === 0) return false;
        const parentPath = path.slice(0, -1);
        const index = (path.at(-1) ?? 0) + 1;
        const commit = ed.tx(
          (tx) => {
            tx.insertNodes(parentPath, index, [
              { children: [{ text: '' }], type: 'paragraph' },
            ]);
            tx.setSelection({
              anchor: { offset: 0, path: [...parentPath, index, 0] },
              focus: { offset: 0, path: [...parentPath, index, 0] },
              kind: 'text',
            });
          },
          { origin: 'dnd:insert-below' }
        );
        if (commit !== null) {
          options?.onInsert?.({
            hasPlugin: (name) => Boolean(ed.kit?.pluginsByKey?.has(name)),
          });
          return true;
        }
        return false;
      },
      isDraggable: (
        element: ElementNode,
        options?: Readonly<{ depth?: number }>
      ): boolean => {
        if (ed.read.view.isReadOnly()) return false;
        const path = findElementPath(ed, element);
        if (!path || path.length === 0) return false;
        if (typeof options?.depth === 'number' && path.length > options.depth) {
          return false;
        }
        return getLockState(ed, path) === 'none';
      },
      menuBlocks: (): ReadonlyArray<readonly [ElementNode, Path]> => {
        const sel = ed.read.selection();
        if (sel?.kind === 'node') {
          const entries: Array<readonly [ElementNode, Path]> = [];
          for (const p of sel.paths) {
            const node = ed.read.node(p);
            if (isElementNode(node)) entries.push([node, p]);
          }
          return entries;
        }
        if (sel?.kind === 'text' && sel.anchor.path.length > 0) {
          const topPath: Path = [sel.anchor.path[0]];
          const node = ed.read.node(topPath);
          if (isElementNode(node)) return [[node, topPath]];
        }
        return [];
      },
      selectBlocks: (element: ElementNode): readonly NodeKey[] => {
        const path = findElementPath(ed, element);
        if (!path) return [];
        ed.tx(
          (tx) => {
            tx.setSelection({ kind: 'node', paths: [path] });
          },
          { origin: 'dnd:select-blocks', save: false }
        );
        return [ed.key(element)];
      },
    };
  },
  commands: ({ editor, state }) => {
    const ed = editor;
    return {
      cancelDrag: () => {
        state.set('draggingPath', null);
      },
      dropBlock: (target: number | Path) => {
        const from = state.get('draggingPath');
        state.set('draggingPath', null);
        if (!from || from.length === 0) return false;
        const toPath: Path =
          typeof target === 'number' ? [target] : target.slice();
        if (toPath.length === 0 || pathEquals(from, toPath)) return false;
        const commit = ed.tx(
          (tx) => {
            tx.moveNode(from, toPath);
          },
          { merge: false, origin: 'dnd:drop' }
        );
        return commit !== null;
      },
      startDrag: (path: Path) => {
        state.set('draggingPath', path.slice());
      },
    };
  },
  key: 'dnd',
  stateFields: (): DndPluginState => ({
    announcements: {
      moveDown: 'Moved down',
      moveUp: 'Moved up',
    },
    draggingPath: null,
    getBlockUrl: null,
    onCopyBlockLink: null,
  }),
});

export { DndPlugin as BaseDndPlugin };
export type BaseDndDefinition = typeof DndPlugin;
