import {
  dndInputSlots,
  dragRuntime as createDragRuntime,
  pointerInputSlots,
} from '#dnd-platform-source';

import {
  allowsTransfer,
  type Block,
  byId,
  chainAt,
  definePlugin,
  type Editor,
  type EditorState,
  type ElementNode,
  elementOf,
  facet,
  getPluginStore,
  hasPlugin,
  insertBlocks,
  isElementNode,
  isTextblock,
  keymap,
  move,
  type NodeJSON,
  type NodeKey,
  type Point,
  pluginStoreFacet,
  point,
  provide,
  select,
  selectionOf,
  sliceOf,
  span,
  type Span,
  type StateStore,
  transferFacet,
  visitBlocks,
} from '../../core';
import { siblingBlocks } from '../../core/read';
import { containsLocked, isLocked, isOwnLocked } from '../lock';

/** Enables pointer selection and native text and void dragging in an editor. */
export const PointerPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'pointer',
    build: () => [...pointerInputSlots],
  });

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

/** Editor-level configuration for `DndPlugin`. */
export type DndPluginState = {
  announcements: DndAnnouncements;
  draggingKey: NodeKey | null;
  getBlockUrl?: ((key: NodeKey | string) => string | null | undefined) | null;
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
  keys: readonly NodeKey[];
  mode?: 'block' | 'inline';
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

/** Options for inserting a new default block below a target element. */
export interface InsertBlockBelowOptions {
  readonly onInsert?: (
    context: Readonly<{ hasPlugin: (name: string) => boolean }>
  ) => void;
}

const NON_DRAGGABLE_STRUCTURAL_TYPES =
  /*#__PURE__*/
  new Set([
    'column',
    'detailsSummary',
    'summary',
    'tableCell',
    'tableHeaderCell',
    'tableRow',
    'table_cell',
    'table_row',
    'td',
    'th',
    'tr',
  ]);

const dndStoreOf = (editor: Editor): StateStore<DndPluginState> =>
  getPluginStore(editor, 'dnd') as unknown as StateStore<DndPluginState>;

const createInitialDndState = (): DndPluginState => ({
  announcements: {
    moveDown: 'Moved down',
    moveUp: 'Moved up',
  },
  draggingKey: null,
  getBlockUrl: null,
  onCopyBlockLink: null,
});

const cloneNodeWithoutIds = (node: NodeJSON): NodeJSON => {
  if (!isElementNode(node)) return { ...node };
  const { id: _id, ...rest } = node;
  return {
    ...rest,
    children: node.children.map(cloneNodeWithoutIds),
  };
};

const resolveBlock = (
  editor: Editor,
  target: ElementNode | NodeKey
): Block | null => {
  if (typeof target === 'string') {
    return elementOf(editor.state, target);
  }
  if (typeof target.id === 'string' && target.id.length > 0) {
    const key = byId(editor.state, target.id);
    if (key) {
      const hit = elementOf(editor.state, key);
      if (hit) return hit;
    }
  }
  let found = null as Block | null;
  visitBlocks(editor, span(0, editor.doc.size()), (block) => {
    if (block.node === target) found = block;
    return !found;
  });
  return found;
};

const resolveSelectedBlockKeys = (editor: Editor): readonly NodeKey[] => {
  const sel = selectionOf(editor.state);
  if (sel?.kind === 'node') return sel.keys;
  return [];
};

const resolveTransferKeys = (
  editor: Editor,
  target: ElementNode | NodeKey
): readonly NodeKey[] => {
  const block = resolveBlock(editor, target);
  if (!block) return [];
  const selected = resolveSelectedBlockKeys(editor);
  if (selected.includes(block.key)) return selected;
  return [block.key];
};

const depthOf = (state: EditorState, block: Block): number =>
  chainAt(state, point(block.start, block.root)).length;

const siblingBeside = (
  state: EditorState,
  block: Block,
  side: -1 | 1
): Block | null => siblingBlocks(state, block, side).next().value ?? null;

/** The block of text around the anchor of a range, or the one that starts there, unless it is inside another block. */
const topBlockAtAnchor = (
  state: EditorState,
  { anchor: { pos, root } }: Span
): Block | null => {
  const outermostAt = (at: number) => chainAt(state, point(at, root)).at(0);
  const block =
    outermostAt(pos) ??
    (pos < state.doc.size(root) ? outermostAt(pos + 1) : undefined);
  return block && isTextblock(state, block.node.type) ? block : null;
};

/** The place before the top block of text with an index, or after the last one. */
const topPlaceAt = (
  state: EditorState,
  target: number,
  root?: string
): Point | null => {
  let index = 0;
  let place = null as Point | null;
  visitBlocks(state, span(0, state.doc.size(root), root), (block) => {
    if (depthOf(state, block) !== 1) return true;
    const isTarget = index >= target;
    place = point(isTarget ? block.at : block.end + 1, root);
    index += 1;
    return !isTarget;
  });
  return place;
};

const lockStateOf = (
  editor: Editor,
  key: NodeKey
): 'inherited' | 'none' | 'own' => {
  if (isOwnLocked(editor, key)) return 'own';
  if (isLocked(editor, key)) return 'inherited';
  return 'none';
};

const moveKeys = (
  editor: Editor,
  keys: readonly NodeKey[],
  direction: 'next' | 'previous'
): boolean => {
  if (editor.readOnly || keys.length === 0) return false;
  if (containsLocked(editor, keys)) return false;
  const firstKey = keys[0];
  const lastKey = keys.at(-1);
  if (!firstKey || !lastKey) return false;
  const first = elementOf(editor.state, firstKey);
  const last = elementOf(editor.state, lastKey);
  if (!first || !last) return false;

  const anchor = direction === 'previous' ? first : last;
  const sibling = siblingBeside(
    editor.state,
    anchor,
    direction === 'previous' ? -1 : 1
  );
  if (!sibling || isLocked(editor, sibling.key)) return false;

  const dest = point(
    direction === 'previous' ? sibling.at : sibling.end + 1,
    sibling.root
  );
  const res = editor.updateResult(
    (tx) => {
      for (const key of keys) {
        if (tx.state.doc.node(key)) move(tx, key, dest);
      }
      select(tx, { kind: 'node', keys, mode: 'block' });
    },
    { merge: false }
  );
  return res.status !== 'refused';
};

const duplicateSelectedBlocks = (editor: Editor): boolean => {
  if (editor.readOnly) return false;
  const keys = resolveSelectedBlockKeys(editor);
  if (keys.length === 0) return false;
  if (containsLocked(editor, keys)) return false;
  const blocks = keys
    .map((k) => elementOf(editor.state, k))
    .filter((b): b is Block => b !== null);
  if (blocks.length === 0) return false;

  const last = blocks.at(-1);
  if (!last) return false;
  const rawClones = blocks.map((b) => cloneNodeWithoutIds(b.node));
  const clones = facet(editor.state, transferFacet).reduce(
    (value, { onPaste }) => onPaste?.(value, editor.state) ?? value,
    sliceOf(rawClones)
  ).value.children;
  const res = editor.updateResult(
    (tx) => {
      insertBlocks(tx, clones, point(last.end + 1, last.root));
    },
    { merge: false }
  );
  return res.status !== 'refused';
};

const moveSelectionByKeyboard = (
  editor: Editor,
  direction: 'next' | 'previous'
): boolean => {
  const selectedKeys = resolveSelectedBlockKeys(editor);
  if (selectedKeys.length > 0) {
    return moveKeys(editor, selectedKeys, direction);
  }
  const sel = selectionOf(editor.state);
  if (!sel || sel.kind !== 'text') return false;
  const chain = chainAt(editor.state, sel.range.anchor);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const candidate = chain[i];
    if (!candidate || !dndIsDraggable(editor, candidate.key)) continue;
    if (moveKeys(editor, [candidate.key], direction)) return true;
    return false;
  }
  return false;
};

/** Computes semantic block-handle menu actions and lock state for `target` on `editor`. */
export function dndBlockActions(
  editor: Editor,
  target: ElementNode | NodeKey
): DndBlockActions {
  const block = resolveBlock(editor, target);
  if (!block) {
    return {
      beside: [],
      canDuplicate: false,
      canMoveDown: false,
      canMoveUp: false,
      canRemove: false,
      keys: [],
      lockState: 'none',
      locked: false,
      selection: null,
    };
  }
  const keys = resolveTransferKeys(editor, block.key);
  const lockState = lockStateOf(editor, block.key);
  const locked = lockState !== 'none' || containsLocked(editor, keys);
  const { readOnly } = editor;
  const prev = siblingBeside(editor.state, block, -1);
  const next = siblingBeside(editor.state, block, 1);
  const range = span(block.at, block.end + 1, block.root);
  const canTransfer = allowsTransfer(editor, 'move', range);

  const beside: DndBesideTarget[] = [];
  if (!readOnly && !locked && canTransfer) {
    if (prev && !isLocked(editor, prev.key)) {
      beside.push({
        direction: 'previous',
        to: { key: prev.key, side: 'start' },
      });
    }
    if (next && !isLocked(editor, next.key)) {
      beside.push({
        direction: 'next',
        to: { key: next.key, side: 'end' },
      });
    }
  }

  return {
    beside,
    canDuplicate: !readOnly && !locked,
    canMoveDown:
      !readOnly && !locked && Boolean(next && !isLocked(editor, next.key)),
    canMoveUp:
      !readOnly && !locked && Boolean(prev && !isLocked(editor, prev.key)),
    canRemove: !readOnly && !locked,
    keys,
    lockState,
    locked,
    selection: keys.length > 0 ? { kind: 'node', keys, mode: 'block' } : null,
  };
}

/** Resolves the node-selection payload for dragging or acting on `target` in `editor`. */
export function dndBlockSelection(
  editor: Editor,
  target: ElementNode | NodeKey
): DndNodeSelection | null {
  const keys = resolveTransferKeys(editor, target);
  return keys.length > 0 ? { kind: 'node', keys, mode: 'block' } : null;
}

/** Returns whether `editor` currently has a multi-cell table selection active. */
export function dndHasTableCellSelection(editor: Editor): boolean {
  return selectionOf(editor.state)?.kind === 'grid';
}

/** Returns whether `target` is eligible for block drag-and-drop on `editor`. */
export function dndIsDraggable(
  editor: Editor,
  target: ElementNode | NodeKey,
  options?: Readonly<{ depth?: number }>
): boolean {
  if (editor.readOnly) return false;
  const block = resolveBlock(editor, target);
  if (!block) return false;
  if (NON_DRAGGABLE_STRUCTURAL_TYPES.has(block.node.type)) return false;
  if (
    options?.depth !== undefined &&
    depthOf(editor.state, block) > options.depth
  ) {
    return false;
  }
  if (isLocked(editor, block.key)) return false;
  const spec = editor.state.schema.nodes[block.node.type];
  if (spec?.inline) return false;
  return allowsTransfer(
    editor,
    'move',
    span(block.at, block.end + 1, block.root)
  );
}

/** Returns the top-level or node-selected block entries targeted by the block menu on `editor`. */
export function dndMenuBlocks(
  editor: Editor
): ReadonlyArray<readonly [ElementNode, NodeKey]> {
  const selected = resolveSelectedBlockKeys(editor);
  if (selected.length > 0) {
    const out: Array<readonly [ElementNode, NodeKey]> = [];
    for (const key of selected) {
      const blk = elementOf(editor.state, key);
      if (blk) out.push([blk.node, blk.key]);
    }
    return out;
  }
  const sel = selectionOf(editor.state);
  if (sel?.kind === 'text') {
    const hit = topBlockAtAnchor(editor.state, sel.range);
    if (hit) return [[hit.node, hit.key]];
  }
  return [];
}

/** Inserts a default paragraph block directly below `target` and selects it on `editor`. */
export function dndInsertBlockBelow(
  editor: Editor,
  target: ElementNode | NodeKey,
  options?: InsertBlockBelowOptions
): boolean {
  if (editor.readOnly) return false;
  const block = resolveBlock(editor, target);
  if (!block || isLocked(editor, block.key)) return false;

  const blockDepth = depthOf(editor.state, block);
  const insertAt = point(block.end + 1, block.root);
  const defaultBlock: ElementNode = {
    type: 'paragraph',
    children: [{ text: '' }],
  };
  const res = editor.updateResult((tx) => {
    insertBlocks(tx, [defaultBlock], insertAt);
    const { state } = tx;
    const rest = span(insertAt.pos, state.doc.size(block.root), block.root);
    let start: number | null = null;
    visitBlocks(state, rest, (each) => {
      if (each.at >= block.end && depthOf(state, each) === blockDepth) {
        ({ start } = each);
      }
      return start === null;
    });
    if (start !== null) select(tx, point(start, block.root));
  });

  if (res.status !== 'refused') {
    options?.onInsert?.({
      hasPlugin: (name) => hasPlugin(editor, name),
    });
    return true;
  }
  return false;
}

/** Selects the draggable block group owning `target` as a block node selection on `editor`. */
export function dndSelectBlocks(
  editor: Editor,
  target: ElementNode | NodeKey
): readonly NodeKey[] {
  const keys = resolveTransferKeys(editor, target);
  if (keys.length === 0) return [];
  const current = resolveSelectedBlockKeys(editor);
  const same =
    current.length === keys.length &&
    keys.every((k, idx) => current[idx] === k);
  if (!same) {
    editor.update(
      (tx) => {
        select(tx, { kind: 'node', keys, mode: 'block' });
      },
      { save: false }
    );
  }
  return keys;
}

/** Cancels any active programmatic drag key stored on `editor`. */
export function dndCancelDrag(editor: Editor): void {
  dndStoreOf(editor).set('draggingKey', null);
}

/** Starts tracking a programmatic block drag from `key` on `editor`. */
export function dndStartDrag(editor: Editor, key: NodeKey): void {
  dndStoreOf(editor).set('draggingKey', key);
}

/** Drops the currently dragged block onto `target` index or block key on `editor`. */
export function dndDropBlock(
  editor: Editor,
  target: number | NodeKey
): boolean {
  const store = dndStoreOf(editor);
  const fromKey = store.get('draggingKey') ?? null;
  store.set('draggingKey', null);
  if (!fromKey || editor.readOnly) return false;
  if (isLocked(editor, fromKey)) return false;

  const fromBlock = elementOf(editor.state, fromKey);
  if (!fromBlock) return false;

  let dest: Point | null;
  if (typeof target === 'number') {
    dest = topPlaceAt(editor.state, target, fromBlock.root);
  } else {
    if (target === fromKey) return false;
    const targetBlock = elementOf(editor.state, target);
    if (!targetBlock || isLocked(editor, target)) return false;
    dest = point(targetBlock.at, targetBlock.root);
  }
  if (!dest) return false;

  const res = editor.updateResult(
    (tx) => {
      move(tx, fromKey, dest);
      select(tx, { kind: 'node', keys: [fromKey], mode: 'block' });
    },
    { merge: false }
  );
  return res.status !== 'refused';
}

/** Headless plugin providing block drag, drop, selection, and keyboard reorder actions. */
export const DndPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'dnd',
    build: () => [
      provide(pluginStoreFacet, {
        key: 'dnd',
        initial: createInitialDndState,
      }),
      ...dndInputSlots,
      keymap('dnd', {
        duplicateBlock: {
          handler: ({ editor }) => duplicateSelectedBlocks(editor),
          keys: DUPLICATE_BLOCK_KEYS,
        },
        moveBlockDown: {
          handler: ({ editor }) => moveSelectionByKeyboard(editor, 'next'),
          keys: 'mod+shift+arrowdown',
        },
        moveBlockUp: {
          handler: ({ editor }) => moveSelectionByKeyboard(editor, 'previous'),
          keys: 'mod+shift+arrowup',
        },
      }),
    ],
  });

/** Attach the block and file drag controller before the first pointer event. */
export function dragRuntime() {
  return createDragRuntime();
}

/** Type alias for the headless drag-and-drop plugin definition. */
export type BaseDndDefinition = typeof DndPlugin;
