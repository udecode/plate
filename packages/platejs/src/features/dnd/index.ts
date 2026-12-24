import {
  dndInputSlots,
  dragRuntime as createDragRuntime,
  pointerInputSlots,
} from '#dnd-platform-source';

import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  pathEquals,
  type StateStore,
  blocksDuplicate,
  childrenGet,
  nodeGet,
  nodesBlocks,
  nodesById,
  nodesGet,
  nodesPath,
  pointsStart,
  selectionGet,
  selectionNodeEntries,
  selectionNodeMode,
  transferCheck,
  transferMove,
  transferNodes,
  nodesInsert,
  nodesMove,
  nodesSet,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';

/** Enables pointer selection and native text and void dragging in an editor. */
export const PointerPlugin = definePlugin({
  key: 'pointer',
  slots: pointerInputSlots,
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

const TABLE_CELL_TYPES =
  /*#__PURE__*/
  new Set(['tableCell', 'tableHeaderCell', 'td', 'th']);

const DND_STATE_STORES =
  /*#__PURE__*/
  new WeakMap<object, StateStore<DndPluginState>>();

const isPathOwnLocked = (
  editor: Editor,
  path: Path,
  root?: string
): boolean => {
  const self = nodeGet(editor, path, root);
  if (isElementNode(self) && self.locked === true) return true;
  const lockPort = editor.getPort(LockPolicyPort);
  if (!lockPort?.isPathLocked(path, root)) return false;
  if (path.length === 1) {
    return !lockPort.isRootLocked(root);
  }
  return !lockPort.isPathLocked(path.slice(0, -1), root);
};

const isKeyLocked = (editor: Editor, key: NodeKey, root?: string): boolean => {
  const entry = nodesGet(editor, key, root);
  if (!entry) return false;
  const lockPort = editor.getPort(LockPolicyPort);
  if (lockPort) return lockPort.isPathLocked(entry[1], root);
  return getLockStateFallback(editor, entry[1]) !== 'none';
};

const keysContainLocked = (
  editor: Editor,
  keys: readonly NodeKey[],
  root?: string
): boolean => {
  const lockPort = editor.getPort(LockPolicyPort);
  for (const key of keys) {
    const entry = nodesGet(editor, key, root);
    if (!entry) continue;
    if (lockPort) {
      if (lockPort.isPathLocked(entry[1], root, { includeDescendants: true })) {
        return true;
      }
    } else if (getLockStateFallback(editor, entry[1]) !== 'none') {
      return true;
    }
  }
  return false;
};

type RawSchemaElementSpec = Readonly<{
  object?: boolean;
  readOnly?: boolean;
  selectable?: boolean;
}>;

function readContentMax(content: unknown): number | undefined {
  if (
    content &&
    typeof content === 'object' &&
    typeof (content as { readonly max?: unknown }).max === 'number'
  ) {
    return (content as { readonly max: number }).max;
  }
  return undefined;
}

function readParentMaxChildren(
  editor: Editor,
  parentNode: Descendant | null
): number | undefined {
  if (parentNode && isElementNode(parentNode)) {
    const directMax = readContentMax(
      editor.state.schema.element(parentNode.type)?.content
    );
    if (directMax !== undefined) return directMax;

    for (const entry of editor.kit?.pluginsOrdered ?? []) {
      const { spec } = entry.handle;
      let rawSchema: Record<string, unknown> | null = null;
      if (typeof spec.schema === 'function') {
        try {
          const evaluated = (
            spec.schema as (ctx: Record<string, unknown>) => unknown
          )({
            initialState:
              spec.initialState && typeof spec.initialState === 'object'
                ? spec.initialState
                : {},
            options: entry.options ?? {},
            plugins: {
              blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
              inlineContent: () => ({ allowed: { kind: 'inline' } }),
            },
          });
          if (evaluated && typeof evaluated === 'object') {
            rawSchema = evaluated as Record<string, unknown>;
          }
        } catch {
          rawSchema = null;
        }
      } else if (spec.schema && typeof spec.schema === 'object') {
        rawSchema = spec.schema as Record<string, unknown>;
      }
      if (!rawSchema) continue;

      const rawElement =
        rawSchema.element && typeof rawSchema.element === 'object'
          ? (rawSchema.element as Record<string, unknown>)
          : null;
      if (rawElement) {
        const elType =
          typeof rawElement.type === 'string'
            ? rawElement.type
            : (spec.node?.type ?? spec.key);
        if (elType === parentNode.type) {
          const max = readContentMax(rawElement.content);
          if (max !== undefined) return max;
        }
      }

      const rawElements =
        rawSchema.elements && typeof rawSchema.elements === 'object'
          ? (rawSchema.elements as Readonly<Record<string, unknown>>)
          : null;
      if (rawElements && Object.hasOwn(rawElements, parentNode.type)) {
        const el = rawElements[parentNode.type];
        if (el && typeof el === 'object') {
          const max = readContentMax(
            (el as { readonly content?: unknown }).content
          );
          if (max !== undefined) return max;
        }
      }
    }
    return undefined;
  }

  const readRoot = (raw: unknown): number | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const rec = raw as { readonly content?: unknown; readonly max?: unknown };
    return typeof rec.max === 'number' ? rec.max : readContentMax(rec.content);
  };

  const schemaRootMax = readRoot(
    (editor.state.schema as unknown as { readonly root?: unknown }).root
  );
  if (schemaRootMax !== undefined) return schemaRootMax;

  for (const entry of editor.kit?.pluginsOrdered ?? []) {
    const rawSchema = entry.handle.spec.schema;
    if (rawSchema && typeof rawSchema === 'object') {
      const max = readRoot((rawSchema as { readonly root?: unknown }).root);
      if (max !== undefined) return max;
    }
  }
  return undefined;
}

function getSchemaElementSpec(
  editor: Editor,
  type: string
): RawSchemaElementSpec | undefined {
  const fromRead = editor.state.schema.element(type) as
    | RawSchemaElementSpec
    | undefined;
  if (fromRead) return fromRead;

  const fromKit = editor.kit?.schema?.nodes?.get(type) as
    | RawSchemaElementSpec
    | undefined;
  if (fromKit) return fromKit;

  const rawSchema = editor.state.schema as unknown as
    | { readonly elements?: Readonly<Record<string, RawSchemaElementSpec>> }
    | undefined;
  const elements = rawSchema?.elements;

  return elements && Object.hasOwn(elements, type) ? elements[type] : undefined;
}

function findElementPath(editor: Editor, target: ElementNode): Path | null {
  const directPath = nodesPath(editor, target);
  if (directPath && directPath.length > 0) return [...directPath];

  if (typeof target.id === 'string' && target.id.length > 0) {
    const byId = nodesById(editor, target.id);
    if (byId) return [...byId.path];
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
  return walk(childrenGet(editor), []);
}

function resolveTransferKeys(
  editor: Editor,
  element: ElementNode
): readonly NodeKey[] {
  const fromTransfer = transferNodes(editor, { node: element });
  if (Array.isArray(fromTransfer) && fromTransfer.length > 0) {
    return fromTransfer;
  }

  const path = findElementPath(editor, element);
  if (!path) return [];

  const sel = selectionGet(editor);
  if (sel?.kind === 'node' && sel.paths.some((p) => pathEquals(p, path))) {
    const keys: NodeKey[] = [];
    for (const p of sel.paths) {
      const n = nodeGet(editor, p);
      if (n) {
        const k = editor.key(n);
        if (k !== null && k !== undefined) keys.push(k);
      }
    }
    if (keys.length > 0) return keys;
  }

  const liveNode = nodeGet(editor, path) ?? element;
  const key = editor.key(liveNode);
  return key !== null && key !== undefined ? [key] : [];
}

function getLockStateFallback(
  editor: Editor,
  path: Path
): 'inherited' | 'none' | 'own' {
  const self = nodeGet(editor, path);
  if (
    isElementNode(self) &&
    (self as Record<string, unknown>).locked === true
  ) {
    return 'own';
  }
  for (let len = path.length - 1; len >= 1; len -= 1) {
    const anc = nodeGet(editor, path.slice(0, len));
    if (
      isElementNode(anc) &&
      (anc as Record<string, unknown>).locked === true
    ) {
      return 'inherited';
    }
  }
  return 'none';
}

function createDndReads(editor: Editor) {
  const blockSelectionOf = (
    keys: readonly NodeKey[]
  ): DndNodeSelection | null => {
    const paths: Path[] = [];
    for (const key of keys) {
      const entry = nodesGet(editor, key);
      if (entry) paths.push(entry[1]);
    }
    return paths.length > 0 ? { kind: 'node', mode: 'block', paths } : null;
  };

  const besideOf = (keys: readonly NodeKey[]): readonly DndBesideTarget[] => {
    const paths = keys.map((key) => nodesGet(editor, key)?.[1]);
    const first = paths[0];
    const last = paths.at(-1);

    if (
      !first ||
      !last ||
      first.length === 0 ||
      last.length === 0 ||
      !pathEquals(first.slice(0, -1), last.slice(0, -1))
    ) {
      return [];
    }

    const parentPath = first.slice(0, -1);
    const parentNode =
      parentPath.length === 0 ? null : nodeGet(editor, parentPath);
    const siblings: readonly Descendant[] =
      parentNode && isElementNode(parentNode)
        ? parentNode.children
        : childrenGet(editor);
    const firstIndex = first.at(-1) ?? 0;
    const lastIndex = last.at(-1) ?? 0;

    const candidates: Array<{
      direction: 'next' | 'previous';
      sibling: Descendant | undefined;
      side: 'end' | 'start';
    }> = [
      {
        direction: 'previous',
        sibling: firstIndex > 0 ? siblings[firstIndex - 1] : undefined,
        side: 'end',
      },
      {
        direction: 'next',
        sibling:
          lastIndex < siblings.length - 1 ? siblings[lastIndex + 1] : undefined,
        side: 'start',
      },
    ];

    const out: DndBesideTarget[] = [];
    const viewRoot = editor.state.root;
    for (const { direction, sibling, side } of candidates) {
      if (!sibling || !isElementNode(sibling)) continue;
      const key = editor.key(sibling);
      if (key === null || key === undefined) continue;
      if (isKeyLocked(editor, key, viewRoot)) continue;
      const to = { key, side } as const;
      const check = transferCheck(editor, { nodes: keys, to });
      if (check ? check.admitted : true) {
        out.push({ direction, to });
      }
    }
    return out;
  };

  const blockActions = (element: ElementNode): DndBlockActions => {
    const keys = resolveTransferKeys(editor, element);
    const selection = blockSelectionOf(keys);
    const lockPort = editor.getPort(LockPolicyPort);
    const viewRoot = editor.state.root;
    const firstPath = selection?.paths[0] ?? findElementPath(editor, element);

    let locked = false;
    let lockState: 'inherited' | 'none' | 'own' = 'none';
    if (lockPort && keys.length > 0) {
      locked = keysContainLocked(editor, keys, viewRoot);
      if (keys.every((key) => isKeyLocked(editor, key, viewRoot))) {
        lockState = keys.some((key) => {
          const entry = nodesGet(editor, key, viewRoot);
          return Boolean(entry && isPathOwnLocked(editor, entry[1], viewRoot));
        })
          ? 'own'
          : 'inherited';
      }
    } else if (firstPath) {
      lockState = getLockStateFallback(editor, firstPath);
      locked = lockState !== 'none';
    }

    const { readOnly } = editor.state;
    const canMutate = !readOnly && !locked && Boolean(selection);
    const paths = selection?.paths ?? [];
    const first = paths[0];
    const last = paths.at(-1);
    const parentPath = first ? first.slice(0, -1) : [];
    const parentNode =
      parentPath.length === 0 ? null : nodeGet(editor, parentPath);
    const siblings: readonly Descendant[] =
      parentNode && isElementNode(parentNode)
        ? parentNode.children
        : childrenGet(editor);
    const hasPrev = Boolean(
      first && first.length > 0 && (first.at(-1) ?? 0) > 0
    );
    const hasNext = Boolean(
      last && last.length > 0 && (last.at(-1) ?? 0) < siblings.length - 1
    );

    const admits = (to: 'next' | 'previous') => {
      if (!canMutate) return false;
      if (to === 'previous' && !hasPrev) return false;
      if (to === 'next' && !hasNext) return false;
      const check = transferCheck(editor, { nodes: keys, to });
      return check ? Boolean(check.admitted) : true;
    };

    const max = readParentMaxChildren(editor, parentNode);
    const fitsParentMax =
      typeof max !== 'number' || siblings.length + keys.length <= max;
    const parentLocked = Boolean(
      lockPort &&
      (parentPath.length > 0
        ? lockPort.isPathLocked(parentPath, viewRoot)
        : lockPort.isRootLocked(viewRoot))
    );

    return {
      beside: canMutate ? besideOf(keys) : [],
      canDuplicate:
        !readOnly && !parentLocked && Boolean(selection) && fitsParentMax,
      canMoveDown: admits('next'),
      canMoveUp: admits('previous'),
      canRemove: canMutate,
      keys,
      lockState,
      locked,
      selection,
    };
  };

  const blockSelection = (element: ElementNode): DndNodeSelection | null =>
    blockSelectionOf(resolveTransferKeys(editor, element));

  const hasTableCellSelection = (): boolean => {
    const sel = selectionGet(editor);
    if (!sel) return false;

    if (sel.kind === 'grid') {
      const root = sel.root ?? undefined;
      const gridPaths: Path[] =
        'paths' in sel &&
        Array.isArray((sel as { readonly paths?: unknown }).paths) &&
        (sel as { readonly paths: readonly Path[] }).paths.length > 0
          ? [...(sel as { readonly paths: readonly Path[] }).paths]
          : [];
      if (gridPaths.length === 0) {
        const minRow = Math.min(sel.anchorCell[0], sel.focusCell[0]);
        const maxRow = Math.max(sel.anchorCell[0], sel.focusCell[0]);
        const minCol = Math.min(sel.anchorCell[1], sel.focusCell[1]);
        const maxCol = Math.max(sel.anchorCell[1], sel.focusCell[1]);
        for (let r = minRow; r <= maxRow; r += 1) {
          for (let c = minCol; c <= maxCol; c += 1) {
            const p: Path = [...sel.tablePath, r, c];
            if (nodeGet(editor, p, root)) gridPaths.push(p);
          }
        }
      }
      if (gridPaths.length >= 2) {
        const cellKeys = new Set(
          gridPaths
            .map((p) => nodeGet(editor, p, root))
            .filter((n): n is ElementNode => isElementNode(n))
            .map((cell) => editor.key(cell))
        );
        const selectedNodes = selectionNodeEntries(editor);
        if (selectedNodes.length === 0) return true;
        return selectedNodes.every(([node]) => cellKeys.has(editor.key(node)));
      }
    }

    if (sel.kind === 'node' && sel.paths.length >= 2) {
      return sel.paths.every((p) => {
        const n = nodeGet(editor, p);
        return isElementNode(n) && TABLE_CELL_TYPES.has(n.type);
      });
    }

    if (sel.kind === 'text') {
      const root = sel.root ?? undefined;
      const findEnclosingCell = (
        path: Path
      ): { readonly cellPath: Path; readonly tablePath: Path } | null => {
        for (let len = path.length; len >= 3; len -= 1) {
          const cellPath = path.slice(0, len);
          const cell = nodeGet(editor, cellPath, root);
          if (!isElementNode(cell) || !TABLE_CELL_TYPES.has(cell.type)) {
            continue;
          }
          const tablePath = cellPath.slice(0, -2);
          const table = nodeGet(editor, tablePath, root);
          if (isElementNode(table) && table.type === 'table') {
            return { cellPath, tablePath };
          }
        }
        return null;
      };
      const anchorCell = findEnclosingCell(sel.anchor.path);
      const focusCell = findEnclosingCell(sel.focus.path);
      if (
        anchorCell &&
        focusCell &&
        pathEquals(anchorCell.tablePath, focusCell.tablePath) &&
        !pathEquals(anchorCell.cellPath, focusCell.cellPath)
      ) {
        return true;
      }
    }

    return false;
  };

  const isDraggable = (
    element: ElementNode,
    options?: Readonly<{ depth?: number }>
  ): boolean => {
    if (
      editor.state.readOnly ||
      !isElementNode(element) ||
      editor.state.schema.isInline(element) ||
      NON_DRAGGABLE_STRUCTURAL_TYPES.has(element.type)
    ) {
      return false;
    }

    const elSpec = getSchemaElementSpec(editor, element.type);
    if (elSpec?.selectable === false) return false;

    const path = findElementPath(editor, element);
    const depth = options?.depth ?? path?.length;

    if (!depth || depth < 1) return false;
    if (depth === 1) return true;

    const parentPath = path && path.length > 1 ? path.slice(0, -1) : null;
    const parent = parentPath ? nodeGet(editor, parentPath) : null;
    if (parent && isElementNode(parent)) {
      const parentSpec = getSchemaElementSpec(editor, parent.type);
      if (parentSpec?.object === true) return false;
    }

    return true;
  };

  const menuBlocks = (): ReadonlyArray<readonly [ElementNode, Path]> => {
    if (selectionNodeMode(editor)) {
      return selectionNodeEntries(editor).filter(
        (entry): entry is readonly [ElementNode, Path] =>
          isElementNode(entry[0])
      );
    }
    if (!selectionGet(editor)) return [];

    return nodesBlocks(editor, { mode: 'highest' }).filter(
      (entry): entry is readonly [ElementNode, Path] => isElementNode(entry[0])
    );
  };

  return {
    blockActions,
    blockSelection,
    hasTableCellSelection,
    isDraggable,
    menuBlocks,
  };
}

function getListIndent(node: Descendant | undefined): number {
  if (!node || !isElementNode(node)) return 0;
  if (
    node.listType === undefined &&
    node.listStyleType === undefined &&
    node.type !== 'list'
  ) {
    return 0;
  }
  return typeof node.indent === 'number' && node.indent > 0 ? node.indent : 1;
}

function getListKind(
  node: Descendant | undefined
): 'bulleted' | 'numbered' | 'task' | null {
  if (!node || !isElementNode(node)) return null;
  const raw =
    typeof node.listType === 'string'
      ? node.listType
      : typeof node.listStyleType === 'string'
        ? node.listStyleType
        : node.type === 'list'
          ? 'bulleted'
          : undefined;
  if (!raw) return null;
  if (raw === 'task' || raw === 'todo') return 'task';
  if (
    raw === 'numbered' ||
    raw === 'decimal' ||
    raw === 'decimal-leading-zero' ||
    raw === 'lower-alpha' ||
    raw === 'upper-alpha' ||
    raw === 'lower-roman' ||
    raw === 'upper-roman'
  ) {
    return 'numbered';
  }
  return 'bulleted';
}

let dndListIdSeq = 0;

function getListDepth(node: ElementNode): number {
  return typeof node.indent === 'number' && node.indent >= 1
    ? Math.floor(node.indent)
    : 1;
}

function syncMovedListId(
  editor: Editor,
  parentPath: Path,
  landedIdx: number,
  root?: string
): void {
  const parentNode =
    parentPath.length === 0 ? null : nodeGet(editor, parentPath, root);
  const siblings: readonly Descendant[] =
    parentNode && isElementNode(parentNode)
      ? parentNode.children
      : childrenGet(editor, root);
  const moved = siblings[landedIdx];
  const movedKind = getListKind(moved);
  if (!moved || !isElementNode(moved) || !movedKind) return;

  const movedIndent = getListDepth(moved);
  const prevSib = landedIdx > 0 ? siblings[landedIdx - 1] : undefined;
  const nextSib =
    landedIdx + 1 < siblings.length ? siblings[landedIdx + 1] : undefined;
  const prevMatches =
    getListKind(prevSib) === movedKind && isElementNode(prevSib)
      ? prevSib
      : null;
  const nextMatches =
    getListKind(nextSib) === movedKind && isElementNode(nextSib)
      ? nextSib
      : null;
  const donor =
    prevMatches && nextMatches
      ? getListDepth(nextMatches) === movedIndent &&
        getListDepth(prevMatches) !== movedIndent
        ? nextMatches
        : prevMatches
      : (prevMatches ?? nextMatches);
  const movedListId =
    typeof moved.listId === 'string' && moved.listId.length > 0
      ? moved.listId
      : undefined;

  if (!donor) {
    if (!movedListId) return;
    const sharedElsewhere = siblings.some(
      (sib, idx) =>
        idx !== landedIdx && isElementNode(sib) && sib.listId === movedListId
    );
    if (!sharedElsewhere) return;
    dndListIdSeq += 1;
    const freshListId = `list_dnd_${Date.now().toString(36)}_${dndListIdSeq.toString(36)}`;
    editor.tx(
      (tx) => {
        nodesSet(
          tx,
          { listId: freshListId },
          { at: [...parentPath, landedIdx], root }
        );
      },
      { merge: true, origin: 'dnd:move-keyboard-list-join' }
    );
    return;
  }

  const donorListId =
    typeof donor.listId === 'string' && donor.listId.length > 0
      ? donor.listId
      : undefined;
  if (donorListId === movedListId) return;

  editor.tx(
    (tx) => {
      nodesSet(
        tx,
        { listId: donorListId },
        { at: [...parentPath, landedIdx], root }
      );
    },
    { merge: true, origin: 'dnd:move-keyboard-list-join' }
  );
}

function moveBlockByKeyboard(
  editor: Editor,
  direction: 'next' | 'previous',
  announce?: string
): boolean {
  const sel = selectionGet(editor);
  const root =
    sel && 'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;

  let sourcePaths: Path[] = [];
  const transferKeys = editor.kit.surfaces.editor
    ? transferNodes(editor, root !== undefined ? { root } : undefined)
    : undefined;
  if (Array.isArray(transferKeys) && transferKeys.length > 0) {
    for (const key of transferKeys) {
      const entry = nodesGet(editor, key, root);
      if (entry && isElementNode(entry[0]) && entry[1].length > 0) {
        sourcePaths.push(entry[1]);
      }
    }
  }
  if (sourcePaths.length === 0 && sel) {
    const fallbackPath: Path | null =
      sel.kind === 'node'
        ? (sel.paths[0] ?? null)
        : sel.kind === 'text' && sel.anchor.path.length > 0
          ? [sel.anchor.path[0]]
          : null;
    if (fallbackPath && fallbackPath.length > 0) {
      sourcePaths = [fallbackPath];
    }
  }

  let steppedTarget: {
    readonly edge: 'after' | 'before';
    readonly landedIdx: number;
    readonly parentPath: Path;
    readonly path: Path;
  } | null = null;
  let plainLanding: {
    readonly landedIdx: number;
    readonly parentPath: Path;
  } | null = null;

  if (sourcePaths.length > 0) {
    sourcePaths.sort((a, b) => (a.at(-1) ?? 0) - (b.at(-1) ?? 0));
    const parentPath = sourcePaths[0].slice(0, -1);
    const sameParent = sourcePaths.every(
      (p) =>
        p.length === parentPath.length + 1 &&
        pathEquals(p.slice(0, -1), parentPath)
    );
    if (sameParent) {
      const firstIdx = sourcePaths[0].at(-1) ?? 0;
      const lastIdx = sourcePaths.at(-1)?.at(-1) ?? firstIdx;
      const contiguous = lastIdx - firstIdx + 1 === sourcePaths.length;
      if (contiguous) {
        const parentNode =
          parentPath.length === 0 ? null : nodeGet(editor, parentPath, root);
        const siblings: readonly Descendant[] =
          parentNode && isElementNode(parentNode)
            ? parentNode.children
            : childrenGet(editor, root);

        if (direction === 'next' && lastIdx + 1 < siblings.length) {
          let targetIdx = lastIdx + 1;
          const targetIndent = getListIndent(siblings[targetIdx]);
          if (targetIndent > 0) {
            while (
              targetIdx + 1 < siblings.length &&
              getListIndent(siblings[targetIdx + 1]) > targetIndent
            ) {
              targetIdx += 1;
            }
          }
          const landedIdx = targetIdx - sourcePaths.length + 1;
          plainLanding = { landedIdx, parentPath };
          if (targetIdx > lastIdx + 1) {
            steppedTarget = {
              edge: 'after',
              landedIdx,
              parentPath,
              path: [...parentPath, targetIdx],
            };
          }
        } else if (direction === 'previous' && firstIdx > 0) {
          let targetIdx = firstIdx - 1;
          const sourceIndent = getListIndent(siblings[firstIdx]);
          const floorIndent = Math.max(1, sourceIndent);
          if (getListIndent(siblings[targetIdx]) > floorIndent) {
            while (
              targetIdx > 0 &&
              getListIndent(siblings[targetIdx]) > floorIndent
            ) {
              targetIdx -= 1;
            }
          }
          plainLanding = { landedIdx: targetIdx, parentPath };
          if (targetIdx < firstIdx - 1) {
            steppedTarget = {
              edge: 'before',
              landedIdx: targetIdx,
              parentPath,
              path: [...parentPath, targetIdx],
            };
          }
        }
      }
    }
  }

  if (editor.kit.surfaces.editor) {
    const res = transferMove(editor, {
      announce,
      to: steppedTarget
        ? { edge: steppedTarget.edge, path: steppedTarget.path }
        : direction,
    });
    const moved = res?.status !== 'refused';
    if (moved && sourcePaths.length === 1) {
      const landing = steppedTarget ?? plainLanding;
      if (landing) {
        syncMovedListId(editor, landing.parentPath, landing.landedIdx, root);
      }
    }
    return moved;
  }

  if (sourcePaths.length === 0) return false;
  const targetPath = sourcePaths[0];
  const parentPath = targetPath.slice(0, -1);
  const index = targetPath.at(-1) ?? 0;
  const parentNode =
    parentPath.length === 0 ? null : nodeGet(editor, parentPath, root);
  const siblings: readonly Descendant[] =
    parentNode && isElementNode(parentNode)
      ? parentNode.children
      : childrenGet(editor, root);
  const nextIndex = steppedTarget
    ? steppedTarget.landedIdx
    : direction === 'previous'
      ? index - 1
      : index + 1;
  if (nextIndex < 0 || nextIndex >= siblings.length) return false;

  const commit = editor.tx(
    (tx) => {
      nodesMove(tx, { at: targetPath, to: [...parentPath, nextIndex], root });
    },
    { merge: false, origin: 'dnd:move-keyboard' }
  );
  if (commit !== null) {
    syncMovedListId(editor, parentPath, nextIndex, root);
    return true;
  }
  return false;
}

const createInitialDndState = (): DndPluginState => ({
  announcements: {
    moveDown: 'Moved down',
    moveUp: 'Moved up',
  },
  draggingPath: null,
  getBlockUrl: null,
  onCopyBlockLink: null,
});

/** Computes semantic block-handle menu actions and lock state for `element` on `editor`. */
export function dndBlockActions(
  editor: Editor,
  element: ElementNode
): DndBlockActions {
  return createDndReads(editor).blockActions(element);
}

/** Resolves the node-selection payload for dragging or acting on `element` in `editor`. */
export function dndBlockSelection(
  editor: Editor,
  element: ElementNode
): DndNodeSelection | null {
  return createDndReads(editor).blockSelection(element);
}

/** Returns whether `editor` currently has a multi-cell table selection active. */
export function dndHasTableCellSelection(editor: Editor): boolean {
  return createDndReads(editor).hasTableCellSelection();
}

/** Returns whether `element` is eligible for block drag-and-drop on `editor`. */
export function dndIsDraggable(
  editor: Editor,
  element: ElementNode,
  options?: Readonly<{ depth?: number }>
): boolean {
  return createDndReads(editor).isDraggable(element, options);
}

/** Returns the top-level or node-selected block entries targeted by the block menu on `editor`. */
export function dndMenuBlocks(
  editor: Editor
): ReadonlyArray<readonly [ElementNode, Path]> {
  return createDndReads(editor).menuBlocks();
}

/** Inserts a default block directly below `element` and selects it on `editor`. */
export function dndInsertBlockBelow(
  editor: Editor,
  element: ElementNode,
  options?: InsertBlockBelowOptions
): boolean {
  if (editor.state.readOnly) return false;
  const path = findElementPath(editor, element);
  if (!path || path.length === 0) return false;
  const parentPath = path.slice(0, -1);
  const index = (path.at(-1) ?? 0) + 1;
  const defaultBlock = editor.state.schema.createDefaultChild?.(
    parentPath.length > 0
      ? (nodeGet(editor, parentPath) as ElementNode | undefined)
      : undefined
  );
  const blockToInsert: ElementNode = isElementNode(defaultBlock)
    ? defaultBlock
    : { children: [{ text: '' }], type: 'paragraph' };
  const commit = editor.tx(
    (tx) => {
      nodesInsert(tx, [blockToInsert], { at: [...parentPath, index] });
      const start = pointsStart(tx, [...parentPath, index]);
      if (start) {
        tx.setSelection({
          anchor: start,
          focus: start,
          kind: 'text',
        });
      } else {
        tx.setSelection({
          anchor: { offset: 0, path: [...parentPath, index, 0] },
          focus: { offset: 0, path: [...parentPath, index, 0] },
          kind: 'text',
        });
      }
    },
    { origin: 'dnd:insert-below' }
  );
  if (commit !== null) {
    options?.onInsert?.({
      hasPlugin: (name) => Boolean(editor.kit?.pluginsByKey?.has(name)),
    });
    return true;
  }
  return false;
}

/** Selects the draggable block group owning `element` as a block node selection on `editor`. */
export function dndSelectBlocks(
  editor: Editor,
  element: ElementNode
): readonly NodeKey[] {
  const keys = resolveTransferKeys(editor, element);
  if (keys.length === 0) return [];
  const selectedEntries = selectionNodeEntries(editor);
  const sameBlockSelection =
    selectionNodeMode(editor) === 'block' &&
    selectedEntries.length === keys.length &&
    keys.every((key) =>
      selectedEntries.some(([node]) => editor.key(node) === key)
    );

  if (!sameBlockSelection) {
    const paths: Path[] = [];
    for (const key of keys) {
      const entry = nodesGet(editor, key);
      if (entry) paths.push(entry[1]);
    }
    if (paths.length > 0) {
      editor.tx(
        (tx) => {
          tx.setSelection({ kind: 'node', mode: 'block', paths });
        },
        { origin: 'dnd:select-blocks', save: false }
      );
    }
  }
  return keys;
}

/** Cancels any active programmatic drag path stored on `editor`. */
export function dndCancelDrag(editor: Editor): void {
  DND_STATE_STORES.get(getRawSession(editor))?.set('draggingPath', null);
}

/** Starts tracking a programmatic block drag from `path` on `editor`. */
export function dndStartDrag(editor: Editor, path: Path): void {
  DND_STATE_STORES.get(getRawSession(editor))?.set(
    'draggingPath',
    path.slice()
  );
}

/** Drops the currently dragged block onto `target` index or path on `editor`. */
export function dndDropBlock(editor: Editor, target: number | Path): boolean {
  const store = DND_STATE_STORES.get(getRawSession(editor));
  const from = store?.get('draggingPath') ?? null;
  store?.set('draggingPath', null);
  if (!from || from.length === 0) return false;
  const toPath: Path = typeof target === 'number' ? [target] : target.slice();
  if (toPath.length === 0 || pathEquals(from, toPath)) return false;
  const commit = editor.tx(
    (tx) => {
      nodesMove(tx, { at: from, to: toPath });
    },
    { merge: false, origin: 'dnd:drop' }
  );
  return commit !== null;
}

/** Headless plugin providing block drag, drop, selection, and keyboard reorder actions. */
export const DndPlugin = definePlugin({
  activate: ({ editor, state }) => {
    DND_STATE_STORES.set(
      getRawSession(editor as Editor),
      state as StateStore<DndPluginState>
    );
  },
  api: ({ editor }) => ({
    actions: (element: ElementNode) => dndBlockActions(editor, element),
    blockActions: (element: ElementNode) => dndBlockActions(editor, element),
    blockSelection: (element: ElementNode) =>
      dndBlockSelection(editor, element),
    hasTableCellSelection: () => dndHasTableCellSelection(editor),
    insertBlockBelow: (
      element: ElementNode,
      options?: InsertBlockBelowOptions
    ): boolean => dndInsertBlockBelow(editor, element, options),
    isDraggable: (
      element: ElementNode,
      options?: Readonly<{ depth?: number }>
    ): boolean => dndIsDraggable(editor, element, options),
    menuBlocks: () => dndMenuBlocks(editor),
    selectBlocks: (element: ElementNode): readonly NodeKey[] =>
      dndSelectBlocks(editor, element),
  }),
  commands: ({ editor, state }) => {
    DND_STATE_STORES.set(getRawSession(editor), state);
    return {
      cancelDrag: () => dndCancelDrag(editor),
      dropBlock: (target: number | Path) => dndDropBlock(editor, target),
      startDrag: (path: Path) => dndStartDrag(editor, path),
    };
  },
  initialState: createInitialDndState,
  key: 'dnd',
  slots: dndInputSlots,
  reads: ({ editor }: { readonly editor: Editor }) => ({
    blockActions: (element: ElementNode) => dndBlockActions(editor, element),
    blockSelection: (element: ElementNode) =>
      dndBlockSelection(editor, element),
    hasTableCellSelection: () => dndHasTableCellSelection(editor),
    isDraggable: (
      element: ElementNode,
      options?: Readonly<{ depth?: number }>
    ) => dndIsDraggable(editor, element, options),
    menuBlocks: () => dndMenuBlocks(editor),
  }),
  shortcuts: {
    duplicateBlock: {
      handler: ({ editor }) => {
        if (!selectionNodeMode(editor)) return false;
        editor.update((tx) => {
          blocksDuplicate(tx);
        });
        return true;
      },
      keys: DUPLICATE_BLOCK_KEYS,
    },
    moveBlockDown: {
      handler: ({ editor, state }) =>
        moveBlockByKeyboard(
          editor,
          'next',
          state.get('announcements')?.moveDown
        ),
      keys: 'mod+shift+arrowdown',
    },
    moveBlockUp: {
      handler: ({ editor, state }) =>
        moveBlockByKeyboard(
          editor,
          'previous',
          state.get('announcements')?.moveUp
        ),
      keys: 'mod+shift+arrowup',
    },
  },
  stateFields: createInitialDndState,
});

export { DndPlugin as BaseDndPlugin };
/** Attach the block and file drag controller before the first pointer event. */
export function dragRuntime() {
  return createDragRuntime();
}
/** Type alias for the headless drag-and-drop plugin definition. */
export type BaseDndDefinition = typeof DndPlugin;
