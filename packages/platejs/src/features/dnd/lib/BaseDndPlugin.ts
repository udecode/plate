import {
  type DefinitionOf,
  definePlugin,
  type Element,
  ElementApi,
  type NodeEntry,
  type NodeKey,
  NodeApi,
  type NodeSelection,
  PathApi,
  PLUGINS,
  SelectionApi,
  TextApi,
} from '../../../core';
import { BaseLockPlugin } from '../../lock';
import { BaseTablePlugin } from '../../table';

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
  onCopyBlockLink: ((result: CopyBlockLinkResult) => void) | null;
};

/** Admitted side-drop target offered as a non-drag handle menu action. */
export type DndBesideTarget = Readonly<{
  direction: 'next' | 'previous';
  to: Readonly<{ key: NodeKey; side: 'end' | 'start' }>;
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
  selection: NodeSelection | null;
}>;

/** Extract a single-line plain-text snippet from a block, separating nested cells. */
export const readBlockSnippet = (element: Element): string =>
  element.children.some((child) => TextApi.isText(child))
    ? NodeApi.string(element)
    : element.children
        .map((child) =>
          ElementApi.isElement(child) ? readBlockSnippet(child) : ''
        )
        .filter(Boolean)
        .join(' ');

/** Count total words and characters across a list of block entries. */
export const countBlocksText = (
  entries: readonly NodeEntry[]
): Readonly<{ characters: number; words: number }> => {
  let characters = 0;
  let words = 0;

  for (const [node] of entries) {
    const text = NodeApi.string(node);

    characters += text.length;
    words += text.match(/\S+/g)?.length ?? 0;
  }

  return { characters, words };
};

const initialDndState: DndPluginState = {
  announcements: {
    moveDown: 'Moved down',
    moveUp: 'Moved up',
  },
  onCopyBlockLink: null,
};

/**
 * Headless block drag-and-drop semantics: schema-derived handle eligibility,
 * block-menu admission reads, keyboard block moves/duplication, and block
 * insertion below a handle.
 */
const BaseDndPluginCore = definePlugin(PLUGINS.dnd, {
  initialState: initialDndState,
  api: ({ editor }) => ({
    /** Insert the schema's default block immediately after `element` and select it. */
    insertBlockBelow: (
      element: Element,
      options?: Readonly<{
        onInsert?: (
          context: Readonly<{ hasPlugin: (name: string) => boolean }>
        ) => void;
      }>
    ): boolean => {
      const key = editor.key(element);
      let inserted = false;

      if (!key || editor.read.view.isReadOnly()) return false;

      editor.update((tx) => {
        const path = tx.nodes.get(key)?.[1];
        const block =
          path && tx.schema.createDefaultChild({ at: PathApi.next(path) });

        if (!ElementApi.isElement(block)) return;

        inserted = !!tx.blocks.insert(block, { after: key, select: true });

        if (inserted) {
          options?.onInsert?.({
            hasPlugin: (name) => tx.plugins.has(name),
          });
        }
      });

      return inserted;
    },
    /** Idempotently node-select the transfer payload for `element` and return its keys. */
    selectBlocks: (element: Element): readonly NodeKey[] => {
      const keys = editor.read.transfer.nodes({ node: element });
      const selectedEntries = editor.read.selection.nodes();
      const sameBlockSelection =
        editor.read.selection.nodeMode() === 'block' &&
        selectedEntries.length === keys.length &&
        keys.every((key) =>
          selectedEntries.some(([node]) => editor.key(node) === key)
        );

      if (!sameBlockSelection) {
        editor.update.selection.setNodes(keys);
      }

      return keys;
    },
  }),
  read: ({ editor }) => {
    const blockSelectionOf = (
      keys: readonly NodeKey[]
    ): NodeSelection | null => {
      const [first, ...rest] = keys.flatMap((key) => {
        const path = editor.read.nodes.path(key);

        return path ? [path] : [];
      });

      return first
        ? SelectionApi.nodes([first, ...rest], { mode: 'block' })
        : null;
    };

    const besideOf = (keys: readonly NodeKey[]): readonly DndBesideTarget[] => {
      const paths = keys.map((key) => editor.read.nodes.path(key));
      const first = paths[0];
      const last = paths.at(-1);

      if (
        !first ||
        !last ||
        !PathApi.equals(PathApi.parent(first), PathApi.parent(last))
      ) {
        return [];
      }

      const candidates = [
        {
          direction: 'previous' as const,
          sibling: PathApi.hasPrevious(first) ? PathApi.previous(first) : null,
          side: 'end' as const,
        },
        {
          direction: 'next' as const,
          sibling: PathApi.next(last),
          side: 'start' as const,
        },
      ];

      return candidates.flatMap(({ direction, sibling, side }) => {
        const key = sibling && editor.key(sibling);

        if (!key) return [];

        const to = { key, side };

        return editor.read.transfer.check({ nodes: keys, to }).admitted
          ? [{ direction, to }]
          : [];
      });
    };

    return {
      /**
       * Compute admitted block actions for `element`'s transfer payload. Call on
       * demand when opening a block menu rather than inside render selectors.
       */
      blockActions: (element: Element): DndBlockActions => {
        const keys = editor.read.transfer.nodes({ node: element });
        const selection = blockSelectionOf(keys);
        const lock = editor.plugin(BaseLockPlugin);
        const locked = lock.installed && lock.read.containsLocked(keys);
        const admits = (to: 'next' | 'previous') =>
          !locked && editor.read.transfer.check({ nodes: keys, to }).admitted;

        return {
          beside: locked ? [] : besideOf(keys),
          canDuplicate:
            Boolean(selection) &&
            editor.can((tx) => {
              if (selection) tx.blocks.duplicate({ at: selection });
            }),
          canMoveDown: admits('next'),
          canMoveUp: admits('previous'),
          canRemove:
            !locked &&
            Boolean(selection) &&
            editor.can((tx) => {
              if (selection) tx.nodes.remove({ at: selection });
            }),
          keys,
          lockState:
            !lock.installed || keys.length === 0
              ? 'none'
              : keys.every((key) => lock.read.isLocked(key))
                ? keys.some((key) => lock.read.isOwnLocked(key))
                  ? 'own'
                  : 'inherited'
                : 'none',
          locked,
          selection,
        };
      },
      /** Build a block `NodeSelection` for `element`'s transfer payload. */
      blockSelection: (element: Element): NodeSelection | null =>
        blockSelectionOf(editor.read.transfer.nodes({ node: element })),
      /**
       * Whether the current selection selects multiple table cells themselves
       * (used to suppress overlapping block drag handles during cell selection).
       */
      hasTableCellSelection: (): boolean => {
        const table = editor.plugin(BaseTablePlugin);
        const cells = table.installed
          ? (table.read.selection()?.cells ?? [])
          : [];

        if (cells.length < 2) return false;

        const cellKeys = new Set(cells.map(([cell]) => editor.key(cell)));

        return editor.read.selection
          .nodes()
          .every(([node]) => cellKeys.has(editor.key(node)));
      },
      /**
       * Whether `element` should receive a block drag handle according to the
       * schema and object-parent rules.
       */
      isDraggable: (
        element: Element,
        options?: Readonly<{ depth?: number }>
      ): boolean => {
        if (
          editor.read.view.isReadOnly() ||
          !editor.read.schema.isBlockContent(element) ||
          !editor.read.nodes.isSelectable(element)
        ) {
          return false;
        }

        const depth = options?.depth ?? editor.read.nodes.path(element)?.length;

        if (depth === 1) return true;

        const parent = editor.read.nodes.parent(element)?.[0];

        return !parent || !editor.read.schema.isObject(parent);
      },
      /** The blocks a block menu acts on: node selection or highest touched blocks. */
      menuBlocks: (): readonly NodeEntry[] => {
        if (editor.read.selection.nodeMode()) {
          return editor.read.selection.nodes();
        }
        if (!editor.read.selection()) return [];

        return editor.read.nodes.blocks({ mode: 'highest' });
      },
    };
  },
  shortcuts: {
    // Only a block selection, so mod+d over text keeps the browser's own use.
    duplicateBlock: {
      keys: DUPLICATE_BLOCK_KEYS,
      handler: ({ editor }) => {
        if (editor.read.selection.nodeMode() !== 'block') return false;

        editor.update((tx) => {
          tx.blocks.duplicate();
        });

        return true;
      },
    },
  },
});

/**
 * Headless block drag-and-drop semantics: schema-derived handle eligibility,
 * block-menu admission reads, keyboard block moves/duplication, and block
 * insertion below a handle.
 */
export const BaseDndPlugin = BaseDndPluginCore.extend({
  shortcuts: {
    moveBlockDown: {
      keys: 'mod+shift+arrowdown',
      handler: ({ editor }) =>
        editor.api.transfer.move({
          announce: editor.plugin(BaseDndPluginCore).store.get('announcements')
            .moveDown,
          to: 'next',
        }).status !== 'refused',
    },
    moveBlockUp: {
      keys: 'mod+shift+arrowup',
      handler: ({ editor }) =>
        editor.api.transfer.move({
          announce: editor.plugin(BaseDndPluginCore).store.get('announcements')
            .moveUp,
          to: 'previous',
        }).status !== 'refused',
    },
  },
});

/** Definition type inferred from `BaseDndPlugin`. */
export type BaseDndDefinition = DefinitionOf<typeof BaseDndPlugin>;
