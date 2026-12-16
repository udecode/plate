import {
  definePlugin,
  type ElementNode,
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

export const DndPlugin = definePlugin({
  api: () => ({
    actions: (_element: ElementNode): DndBlockActions | null => null,
    blockSelection: (_element: ElementNode): DndNodeSelection | null => null,
    hasTableCellSelection: (): boolean => false,
    insertBlockBelow: (
      _element: ElementNode,
      options?: InsertBlockBelowOptions
    ): boolean => {
      options?.onInsert?.({ hasPlugin: () => false });
      return false;
    },
    isDraggable: (
      _element: ElementNode,
      _options?: Readonly<{ depth?: number }>
    ): boolean => false,
    menuBlocks: (): ReadonlyArray<readonly [ElementNode, Path]> => [],
    selectBlocks: (_element: ElementNode): readonly NodeKey[] => [],
  }),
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
