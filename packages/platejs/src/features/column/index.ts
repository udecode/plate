import {
  AuthoredPolicyPort,
  blocksInsert,
  breakInsert,
  cloneValue,
  correctionFacet,
  Delete,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  nodeGet,
  nodeKey,
  nodeSchema,
  nodesAbove,
  nodesBlock,
  nodesGet,
  nodesInsert,
  nodesIsContent,
  nodesReplaceChildren,
  nodesSet,
  nodesUnwrap,
  type NodeKey,
  type NodeSelectionType,
  override,
  type Path,
  pathEquals,
  pathStartsWith,
  type Point,
  pointsEnd,
  pointsStart,
  provide,
  renderStaticFacet,
  ReplaceSlice,
  selectionGet,
  selectionSet,
  sliceDelete,
  type Transaction,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { findAncestor } from '../../core/node-query';
import { defineBuiltinPlugin } from '../../core/plugin';
import { transferAccept, transferVeto } from '../../core/plugin-points';
import { escapeHtmlAttr } from '../../core/render-values';
import { TABLE_BOUNDARY_TYPES } from '../../core/selected-cells';
import { evaluateSideTransfer } from '../../core/transfer-plan';
import {
  getTxDraft,
  resolveEditorFromTarget,
  TX_SURFACE_EDITOR,
} from '../../core/tx-internal';
import { parentAndIndex } from '../../core/tx-utils';
import { ParagraphPlugin } from '../basic';

function flattenNestedGroups(
  nodes: readonly Descendant[],
  inside: boolean
): Descendant[] {
  return nodes.flatMap((node): Descendant[] => {
    if (!isElementNode(node)) return [node];
    if (inside && node.type === 'columnGroup') {
      return node.children.flatMap((item) =>
        flattenNestedGroups(
          isElementNode(item) && item.type === 'column'
            ? item.children
            : [item],
          true
        )
      );
    }
    const children = flattenNestedGroups(
      node.children,
      inside || node.type === 'column'
    );
    return [
      children.length === node.children.length &&
      children.every((c, i) => c === node.children[i])
        ? node
        : { ...node, children },
    ];
  });
}

/** Element node representing a single column inside a column group. */
export interface ColumnItemElement extends ElementNode {
  readonly type: 'column';
  readonly width?: number;
}
export { type ColumnItemElement as ColumnElement };
/** Element node representing a multi-column layout container block. */
export interface ColumnGroupElement extends ElementNode {
  readonly children: readonly ElementNode[];
  readonly type: 'columnGroup';
}
/** Configuration options for the column layout plugins. */
export interface ColumnPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}
type ColumnRef = ElementNode | NodeKey | Path | string;
/** Options for inserting, updating, or toggling column groups. */
export interface ColumnMutationOptions {
  readonly at?: ColumnRef | NodeSelectionType;
  readonly columns?: number;
  readonly count?: number;
  readonly side?: 'after' | 'before';
  readonly widths?: readonly number[];
}
/** Placement options for inserting a column group block. */
export interface ColumnInsertOptions {
  readonly after?: Path;
  readonly at?: Path;
  readonly before?: Path;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}
/** Options for breaking content into the next column or exiting a column group. */
export interface ColumnBreakOptions {
  readonly at?: ColumnMutationOptions['at'];
  readonly onLastColumn?: 'add' | 'exit';
}
/** Options specifying two adjacent columns and their target widths. */
export interface ResizeColumnsOptions {
  readonly columns: readonly [ColumnRef, ColumnRef];
  readonly widths: readonly [number, number];
}

const defaultColumnOptions: ColumnPluginOptions = {};
const validWidth = (w: number) => Number.isFinite(w) && w > 0;
const widthProps = (w: number) => (w === 1 ? {} : { width: w });
const emptyParagraph = (): ElementNode => ({
  children: [{ text: '' }],
  type: 'paragraph',
});
const createEmptyColumn = (w = 1): ColumnItemElement => ({
  children: [emptyParagraph()],
  type: 'column',
  ...widthProps(w),
});
const eqPoint = (a?: Point | null, b?: Point | null) =>
  Boolean(a && b && a.offset === b.offset && pathEquals(a.path, b.path));
const meanWeight = (cols: readonly ElementNode[]) =>
  cols.reduce(
    (m, c, i) =>
      m + ((typeof c.width === 'number' ? c.width : 1) - m) / (i + 1),
    0
  );
const focusEdge = (tx: Transaction, path: Path, root?: string, end = false) => {
  const pt = end ? pointsEnd(tx, path, root) : pointsStart(tx, path, root);
  if (pt) selectionSet(tx, pt);
};
const resolveWidths = (options?: ColumnMutationOptions) => {
  const count =
    options?.columns ?? options?.count ?? options?.widths?.length ?? 2;
  if (!Number.isSafeInteger(count) || count < 2 || count > 0xff_ff_ff_ff) {
    return null;
  }
  const widths = options?.widths ?? Array.from({ length: count }, () => 1);
  return widths.length === count && widths.every(validWidth) ? widths : null;
};
const containsGroup = (node: Descendant): boolean =>
  isElementNode(node) &&
  (node.type === 'columnGroup' || node.children.some(containsGroup));
const isEmptyPlainParagraph = (node: Descendant | undefined): boolean =>
  Boolean(
    node &&
    isElementNode(node) &&
    node.type === 'paragraph' &&
    !node.listType &&
    !node.indent &&
    !node.locked &&
    getPlainText(node.children) === ''
  );

function createColumnTxOps(tx: Transaction, editor: Editor) {
  const lock = editor.getPort(LockPolicyPort);
  const authored = editor.getPort(AuthoredPolicyPort);
  const proposing = () =>
    authored?.getView().intent === 'propose' ||
    Boolean(tx.tags.has?.('authored:propose'));
  const deleted = (node: Descendant) =>
    authored?.reviewOf?.(node)?.marks?.some((m) => m.kind === 'delete') ??
    false;
  const hasDeletion = (node: Descendant): boolean =>
    deleted(node) || (isElementNode(node) && node.children.some(hasDeletion));
  const liveIndices = (node: ElementNode) =>
    node.children.flatMap((c, i) => (deleted(c) ? [] : [i]));
  const activeCols = (node: ElementNode) =>
    node.children.filter(
      (c): c is ElementNode => isElementNode(c) && !deleted(c)
    );
  const locked = (path: Path, root?: string) =>
    lock?.isPathLocked(path, root, { includeDescendants: true }) ?? false;
  const setWidth = (at: Path, w: number, root?: string) =>
    nodesSet(tx, { width: w === 1 ? undefined : w }, { at, root });
  const parentTypeOf = (parent: Path, root?: string) =>
    parent.length ? nodesGet(tx, parent, root)?.[0]?.type : 'root';

  const resolve = (at?: ColumnMutationOptions['at']) => {
    const sel = tx.selection();
    const root = editor.state.root ?? sel?.root ?? undefined;
    if (at === undefined) {
      if (sel?.kind === 'node') {
        return sel.paths.length === 1 ? { path: sel.paths[0], root } : null;
      }
      const blk =
        sel?.kind === 'text' ? nodesBlock(tx, { at: sel.anchor, root }) : null;
      return blk ? { path: blk[1], root } : null;
    }
    if (Array.isArray(at)) return { path: at as Path, root };
    if (
      typeof at === 'object' &&
      'kind' in at &&
      at.kind === 'node' &&
      Array.isArray(at.paths)
    ) {
      return at.paths.length === 1
        ? {
            path: at.paths[0] as Path,
            root: typeof at.root === 'string' ? at.root : root,
          }
        : null;
    }
    const entry =
      typeof at === 'string' || isElementNode(at) ? nodesGet(editor, at) : null;
    if (!entry) return null;
    const [node, path] = entry;
    return {
      path,
      root: Object.keys(tx.getValue().roots ?? {}).find(
        (name) => getNodeAtDoc(tx.getValue(), path, name) === node
      ),
    };
  };

  const above = (at: ColumnMutationOptions['at'], type: string) => {
    const target = resolve(at);
    if (!target) return null;
    for (let len = target.path.length; len > 0; len -= 1) {
      const current = target.path.slice(0, len);
      const node = nodesGet(tx, current, target.root)?.[0];
      if (isElementNode(node) && node.type === type) {
        return { node, path: current, root: target.root };
      }
    }
    return null;
  };

  const insertColumn = (options?: ColumnMutationOptions) => {
    const col = above(options?.at, 'column');
    const grp = above(options?.at, 'columnGroup');
    const active = grp ? activeCols(grp.node) : [];
    if (
      !col ||
      !grp ||
      deleted(col.node) ||
      active.length >= 5 ||
      lock?.isPathLocked(grp.path, grp.root)
    ) {
      return false;
    }
    nodesInsert(tx, [createEmptyColumn(meanWeight(active))], {
      at: [
        ...grp.path,
        (col.path.at(-1) ?? 0) + (options?.side === 'before' ? 0 : 1),
      ],
      root: grp.root,
    });
    return true;
  };

  const unwrap = (options?: ColumnMutationOptions) => {
    const grp = above(options?.at, 'columnGroup');
    if (!grp || hasDeletion(grp.node) || locked(grp.path, grp.root)) {
      return false;
    }
    const { node, path, root } = grp;
    if (proposing()) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        nodesUnwrap(tx, { at: [...path, i], root });
      }
      nodesUnwrap(tx, { at: path, root });
      focusEdge(tx, path, root);
      return true;
    }
    const [parent, index] = parentAndIndex(path);
    nodesReplaceChildren(
      tx,
      node.children.flatMap((c) => (isElementNode(c) ? c.children : [c])),
      { at: parent, count: 1, index, root }
    );
    focusEdge(tx, [...parent, index], root);
    return true;
  };

  const removeColumn = (options?: ColumnMutationOptions) => {
    const col = above(options?.at, 'column');
    const grp = above(options?.at, 'columnGroup');
    if (!col || !grp || hasDeletion(col.node) || locked(col.path, col.root)) {
      return false;
    }
    const { node, path, root } = grp;
    const idx = col.path.at(-1) ?? 0;
    const live = liveIndices(node);
    const target = live.findLast((i) => i < idx) ?? live.find((i) => i > idx);
    if (target === undefined) return false;
    const suggesting = authored?.getView().intent === 'propose';
    const previous = target < idx;
    if (live.length <= 2 && !suggesting) {
      const sibling = node.children[target];
      if (hasDeletion(node) || locked(path, root) || !isElementNode(sibling)) {
        return false;
      }
      const [parent, index] = parentAndIndex(path);
      nodesReplaceChildren(tx, sibling.children, {
        at: parent,
        count: 1,
        index,
        root,
      });
      focusEdge(
        tx,
        [...parent, index + (previous ? sibling.children.length - 1 : 0)],
        root,
        previous
      );
      return true;
    }
    nodesReplaceChildren(tx, [], { at: path, count: 1, index: idx, root });
    focusEdge(
      tx,
      [...path, target - (target > idx && !suggesting ? 1 : 0)],
      root,
      previous
    );
    return true;
  };

  const resizeColumns = ({ columns, widths }: ResizeColumnsOptions) => {
    const a = resolve(columns[0]);
    const b = resolve(columns[1]);
    if (
      !a ||
      !b ||
      a.root !== b.root ||
      !widths.every(validWidth) ||
      !pathEquals(a.path.slice(0, -1), b.path.slice(0, -1)) ||
      (a.path.at(-1) ?? -1) + 1 !== b.path.at(-1)
    ) {
      return false;
    }
    for (const { path, root } of [a, b]) {
      const node = nodesGet(tx, path, root)?.[0];
      if (node?.type !== 'column' || locked(path, root) || deleted(node)) {
        return false;
      }
    }
    setWidth(a.path, widths[0], a.root);
    setWidth(b.path, widths[1], b.root);
    return true;
  };

  const setColumns = (options?: ColumnMutationOptions) => {
    const grp = above(options?.at, 'columnGroup');
    const widths = resolveWidths(options);
    if (!grp || !widths || lock?.isPathLocked(grp.path, grp.root)) return false;
    const { node, path, root } = grp;
    const live = liveIndices(node);
    const count = widths.length;
    if (count < live.length) {
      const last = node.children[count - 1];
      if (hasDeletion(node) || locked(path, root) || !isElementNode(last)) {
        return false;
      }
      const overflow = node.children
        .slice(count)
        .flatMap((c) => (isElementNode(c) ? c.children : []));
      nodesReplaceChildren(tx, [], {
        at: path,
        count: live.length - count,
        index: count,
        root,
      });
      nodesInsert(tx, overflow, {
        at: [...path, count - 1, last.children.length],
        root,
      });
    }
    const retained = live.slice(0, count);
    const lockedIdx = retained.findIndex((index) =>
      locked([...path, index], root)
    );
    const lockedW =
      lockedIdx !== -1 ? node.children[retained[lockedIdx]].width : undefined;
    const scale =
      lockedIdx !== -1
        ? (typeof lockedW === 'number' ? lockedW : 1) / widths[lockedIdx]
        : 1;
    if (count > live.length) {
      nodesInsert(
        tx,
        widths.slice(live.length).map((w) => createEmptyColumn(w * scale)),
        { at: [...path, node.children.length], root }
      );
    }
    for (const [i, index] of retained.entries()) {
      if (!locked([...path, index], root)) {
        setWidth([...path, index], widths[i] * scale, root);
      }
    }
    return true;
  };

  const toggle = (options?: ColumnMutationOptions) => {
    const target = resolve(options?.at);
    if (!target) return false;
    if (above(options?.at, 'columnGroup')) {
      return options?.columns || options?.count || options?.widths
        ? setColumns(options)
        : unwrap(options);
    }
    const { path, root } = target;
    const existing = nodesGet(tx, path, root)?.[0];
    const widths = resolveWidths(options);
    const [parent, index] = parentAndIndex(path);
    const parentType = parentTypeOf(parent, root);
    if (
      !widths ||
      !isElementNode(existing) ||
      containsGroup(existing) ||
      above(options?.at, 'column') ||
      locked(path, root) ||
      typeof parentType !== 'string' ||
      !editor.state.schema.canInsert('column', existing.type) ||
      !editor.state.schema.canInsert(parentType, 'columnGroup')
    ) {
      return false;
    }
    nodesReplaceChildren(
      tx,
      [
        {
          children: widths.map((w, i) =>
            i === 0
              ? { children: [existing], type: 'column', ...widthProps(w) }
              : createEmptyColumn(w)
          ),
          type: 'columnGroup',
        },
      ],
      { at: parent, count: 1, index, root }
    );
    focusEdge(tx, [...path, 0, 0], root);
    return true;
  };

  const insert = (
    input?: ColumnMutationOptions,
    opts?: ColumnInsertOptions
  ) => {
    const widths = resolveWidths(input);
    if (
      !widths ||
      above(opts?.at ?? opts?.before ?? opts?.after ?? input?.at, 'column')
    ) {
      return false;
    }
    const block = nodesBlock(tx);
    return Boolean(
      blocksInsert(
        tx,
        { children: widths.map(createEmptyColumn), type: 'columnGroup' },
        {
          ...(block && !opts?.at && !opts?.before && !opts?.after
            ? { after: block[1] }
            : {}),
          ...opts,
          replaceEmpty:
            (!block || !locked(block[1], opts?.root)) &&
            (opts?.replaceEmpty ?? true),
        }
      )
    );
  };

  const columnBreak = (options?: ColumnBreakOptions): boolean => {
    if (proposing()) return false;
    const col = above(options?.at, 'column');
    const grp = above(options?.at, 'columnGroup');
    const colIdx = col?.path.at(-1);
    if (
      !col ||
      !grp ||
      colIdx === undefined ||
      deleted(col.node) ||
      locked(col.path, col.root)
    ) {
      return false;
    }
    const { node: gNode, path: gPath, root } = grp;
    const initSel = tx.selection();
    if (options?.at === undefined) {
      const fCol =
        initSel?.kind === 'text'
          ? nodesAbove(tx, { at: initSel.focus, root, type: 'column' })
          : null;
      if (!fCol || !pathEquals(fCol[1], col.path)) return false;
    }
    const live = liveIndices(gNode);
    const nextIdx = live.find((i) => i > colIdx);
    const mode =
      nextIdx !== undefined
        ? 'next'
        : options?.onLastColumn === 'add' &&
            live.length < 5 &&
            !lock?.isPathLocked(gPath, root)
          ? 'add'
          : 'exit';
    const [parent, gIdx] = parentAndIndex(gPath);
    const parentType = parentTypeOf(parent, root);
    if (
      (mode === 'next' &&
        nextIdx !== undefined &&
        locked([...gPath, nextIdx], root)) ||
      (mode === 'exit' &&
        (locked(gPath, root) ||
          typeof parentType !== 'string' ||
          !editor.state.schema.canInsert(parentType, 'paragraph')))
    ) {
      return false;
    }

    let moveFrom = col.node.children.length;
    let focusOnly = false;
    if (options?.at === undefined && initSel?.kind === 'text') {
      if (!eqPoint(initSel.anchor, initSel.focus)) sliceDelete(tx);
      const post = tx.selection();
      const blk =
        post?.kind === 'text'
          ? nodesBlock(tx, { at: post.anchor, root })
          : null;
      const cIdx =
        blk && pathStartsWith(blk[1], col.path)
          ? blk[1][col.path.length]
          : undefined;
      if (!post || post.kind !== 'text' || !blk || cIdx === undefined) {
        return false;
      }
      if (blk[1].length === col.path.length + 1 && !tx.schema.isVoid(blk[0])) {
        const cur = nodesGet(tx, col.path, root)?.[0];
        if (eqPoint(post.anchor, pointsStart(tx, blk[1], root))) {
          focusOnly =
            cIdx === 0 &&
            isElementNode(cur) &&
            cur.children.length === 1 &&
            isEmptyPlainParagraph(cur.children[0]);
          if (!focusOnly) moveFrom = cIdx;
        } else {
          if (!eqPoint(post.anchor, pointsEnd(tx, blk[1], root))) {
            breakInsert(tx);
          }
          moveFrom = cIdx + 1;
        }
      } else moveFrom = cIdx + 1;
    } else {
      const t = resolve(options?.at);
      if (t && t.path.length > col.path.length) {
        moveFrom = t.path[col.path.length] + 1;
      }
    }

    const fresh = nodesGet(tx, col.path, root)?.[0];
    if (!isElementNode(fresh)) return false;
    const moved = focusOnly
      ? []
      : fresh.children.slice(moveFrom).map(cloneValue);
    if (
      mode === 'exit' &&
      typeof parentType === 'string' &&
      moved.some(
        (n) =>
          !isElementNode(n) ||
          !editor.state.schema.canInsert(parentType, n.type)
      )
    ) {
      return false;
    }
    const emptyP = emptyParagraph();
    if (moved.length > 0) {
      nodesReplaceChildren(tx, moveFrom === 0 ? [emptyP] : [], {
        at: col.path,
        count: moveFrom === 0 ? fresh.children.length : moved.length,
        index: moveFrom,
        root,
      });
    }
    if (mode === 'next' && nextIdx !== undefined) {
      const dest: Path = [...gPath, nextIdx];
      const dNode = nodesGet(tx, dest, root)?.[0];
      if (!isElementNode(dNode)) return false;
      if (moved.length > 0) {
        const empty =
          dNode.children.length === 1 &&
          isEmptyPlainParagraph(dNode.children[0]);
        nodesReplaceChildren(tx, moved, {
          at: dest,
          count: empty ? 1 : 0,
          index: 0,
          root,
        });
      }
      focusEdge(tx, [...dest, 0], root);
      return true;
    }
    const items = moved.length ? moved : [emptyP];
    const land: Path =
      mode === 'add' ? [...gPath, colIdx + 1] : [...parent, gIdx + 1];
    nodesInsert(
      tx,
      mode === 'add'
        ? [
            {
              children: items,
              type: 'column',
              ...widthProps(meanWeight(activeCols(gNode))),
            },
          ]
        : items,
      { at: land, root }
    );
    focusEdge(tx, mode === 'add' ? [...land, 0] : land, root);
    return true;
  };

  return {
    columnBreak,
    insert,
    insertColumn,
    removeColumn,
    resizeColumns,
    setColumns,
    toggle,
    unwrap,
  };
}

function runColumnTx(
  target: Editor | Transaction,
  op: (tx: Transaction, editor?: Editor) => boolean
): boolean {
  if (!('tx' in target)) {
    const ed =
      (target as unknown as Record<symbol, Editor | undefined>)[
        TX_SURFACE_EDITOR
      ] ?? (getTxDraft(target)?.params.editor as Editor | undefined);
    return op(target, ed);
  }
  let result = false;
  const commit = target.tx((tx) => {
    result = op(tx, target);
  });
  return commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
    ? false
    : result;
}

const runGroup = (
  target: Editor | Transaction,
  op: (ops: ReturnType<typeof createColumnTxOps>) => boolean
) =>
  runColumnTx(target, (tx, ed) => (ed ? op(createColumnTxOps(tx, ed)) : false));

/** Breaks content at the caret into the next column, or exits/adds a column from the last column. */
export const columnGroupBreak = (
  target: Editor | Transaction,
  options?: ColumnBreakOptions
): boolean => runGroup(target, (ops) => ops.columnBreak(options));
/** Inserts a new column group block in `target`. */
export const columnGroupInsert = (
  target: Editor | Transaction,
  input?: ColumnMutationOptions,
  opts?: ColumnInsertOptions
): boolean => runGroup(target, (ops) => ops.insert(input, opts));
/** Inserts or upserts a column group block in `target`. */
export const columnGroupUpsert = (
  target: Editor | Transaction,
  input?: ColumnMutationOptions,
  opts?: ColumnInsertOptions
): boolean => runGroup(target, (ops) => ops.insert(input, opts));
/** Inserts an adjacent column into the targeted column group in `target`. */
export const columnGroupInsertColumn = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runGroup(target, (ops) => ops.insertColumn(options));
/** Removes a column from the targeted column group in `target`. */
export const columnGroupRemoveColumn = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runGroup(target, (ops) => ops.removeColumn(options));
/** Resizes two adjacent columns inside a column group in `target`. */
export const columnGroupResizeColumns = (
  target: Editor | Transaction,
  options: ResizeColumnsOptions
): boolean => runGroup(target, (ops) => ops.resizeColumns(options));
/** Sets the column count and optional widths of a column group in `target`. */
export const columnGroupSetColumns = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runGroup(target, (ops) => ops.setColumns(options));
/** Toggles a column group around the targeted block or updates its columns in `target`. */
export const columnGroupToggle = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runGroup(target, (ops) => ops.toggle(options));
/** Unwraps the targeted column group back into top-level sibling blocks in `target`. */
export const columnGroupUnwrap = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runGroup(target, (ops) => ops.unwrap(options));

/** Inserts a single empty column item at the specified path in `target`. */
export const columnItemInsert = (
  target: Editor | Transaction,
  { width = 1 }: { readonly width?: number } = {},
  opts?: { readonly at: Path; readonly root?: string }
): boolean =>
  runColumnTx(target, (tx) => {
    if (!opts || !validWidth(width)) return false;
    const at = [...opts.at.slice(0, -1), opts.at.at(-1) ?? 0];
    nodesInsert(tx, [createEmptyColumn(width)], { at, root: opts.root });
    return true;
  });

/** Expands selection to the active column item, or to the enclosing column group when already full. */
export const columnItemSelectAll = (target: Editor | Transaction): boolean =>
  runColumnTx(target, (tx) => {
    const sel = tx.selection();
    if (sel?.kind !== 'text') return false;
    const root = sel.root ?? undefined;
    const col = nodesAbove(tx, { at: sel.anchor, root, type: 'column' });
    const start = col ? pointsStart(tx, col[1], root) : null;
    const end = col ? pointsEnd(tx, col[1], root) : null;
    if (!col || !start || !end) return false;
    const full =
      (eqPoint(sel.anchor, start) && eqPoint(sel.focus, end)) ||
      (eqPoint(sel.focus, start) && eqPoint(sel.anchor, end));
    const parent = col[1].slice(0, -1);
    selectionSet(tx, {
      anchor: (full ? pointsStart(tx, parent, root) : start) ?? start,
      focus: (full ? pointsEnd(tx, parent, root) : end) ?? end,
      kind: 'text',
      ...(root ? { root } : {}),
    });
    return true;
  });

/** Headless plugin defining individual column nodes inside column groups. */
export const ColumnItemPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<ColumnPluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          content: 'block+',
          defaultChild: 'paragraph',
          excludedChildren: ['columnGroup'],
          properties: {
            width: { kind: 'number', validate: (v: number) => v > 0 },
          },
          type: 'column',
        },
        'column'
      ),
      provide(domElementSpecFacet, {
        renderer: (el) => ({
          attrs: {
            'data-column-width':
              typeof el.width === 'number' ? String(el.width) : undefined,
          },
          tag: 'div',
        }),
        type: 'column',
      }),
      provide(renderStaticFacet, {
        options,
        render: (n, html) => {
          const { width } = n as ColumnItemElement;
          return `<div data-column="true"${typeof width === 'number' ? ` data-column-width="${escapeHtmlAttr(String(width))}"` : ''}>${html}</div>`;
        },
        type: 'column',
      }),
    ],
    key: 'column',
    options: defaultColumnOptions,
    requires: [ParagraphPlugin],
  });

const NON_COLUMN_WRAPPABLE =
  /*#__PURE__*/
  new Set(
    'column columnGroup detailsSummary summary tableCell tableHeaderCell tableRow table_cell table_row td th tr'.split(
      ' '
    )
  );

const hasAuthoredDeleteMark = (node: Descendant) =>
  Boolean(
    isElementNode(node) &&
    node.authored &&
    (Array.isArray(node.authored) ? node.authored : [node.authored]).some(
      (i) => i && typeof i === 'object' && 'kind' in i && i.kind === 'delete'
    )
  );

function planSideDrop(
  editor: Editor,
  rawInput: Record<string, unknown>,
  execute: boolean
) {
  const fail = (reason: string) => ({ admitted: false as const, reason });
  return evaluateSideTransfer(editor, rawInput, execute, (base) => {
    const [targetNode, targetPath] = base.targetEntry;
    if (containsGroup(targetNode) || base.sourceNodes.some(containsGroup)) {
      return fail('policy');
    }
    const column = nodesAbove(editor, {
      at: targetPath,
      root: base.targetRoot,
      type: 'column',
    });
    let join: { path: Path; weight: number } | undefined;
    if (column) {
      const groupPath = column[1].slice(0, -1);
      const group = nodeGet(editor, groupPath, base.targetRoot);
      const live = isElementNode(group)
        ? group.children.filter(
            (n): n is ElementNode =>
              isElementNode(n) && !hasAuthoredDeleteMark(n)
          )
        : [];
      if (
        !isElementNode(group) ||
        group.type !== 'columnGroup' ||
        !nodesIsContent(editor, column[0]) ||
        live.length >= 5 ||
        (base.sameRoot &&
          base.sourceEntries.some(([, src]) => pathStartsWith(src, groupPath)))
      ) {
        return fail('policy');
      }
      join = { path: column[1], weight: meanWeight(live) };
    } else if (targetNode.listType && typeof targetNode.indent === 'number') {
      const [tp, ti] = parentAndIndex(targetPath);
      const next = nodeGet(editor, [...tp, ti + 1], base.targetRoot);
      if (typeof next?.indent === 'number' && next.indent > targetNode.indent) {
        return fail('policy');
      }
    }
    const sideEdge: 'after' | 'before' =
      base.side === 'start' ? 'before' : 'after';
    if (
      !targetPath.length ||
      NON_COLUMN_WRAPPABLE.has(targetNode.type) ||
      base.blockedRootMove(targetPath.slice(0, -1)) ||
      base.sourceEntries.some(
        ([n, p]) =>
          NON_COLUMN_WRAPPABLE.has(n.type) ||
          (base.sameRoot && pathStartsWith(p, targetPath))
      ) ||
      findAncestor(
        (p, r) => nodeGet(editor, p, r),
        targetPath,
        base.targetRoot,
        null,
        (anc) =>
          TABLE_BOUNDARY_TYPES.has(anc.type) ||
          (!join && (anc.type === 'column' || anc.type === 'columnGroup'))
      ) ||
      base.runVetoes(sideEdge, base.side)
    ) {
      return fail('policy');
    }
    return {
      admitted: true as const,
      ...(join ? { column: join } : {}),
      fromRoot: base.fromRoot,
      side: base.side,
      sourceEntries: base.sourceEntries,
      targetEdge: {
        edge: sideEdge,
        key: nodeKey(editor, targetNode, base.targetRoot),
        path: targetPath,
      },
      targetEntry: base.targetEntry,
      targetRoot: base.targetRoot,
    };
  });
}

const isSideDropInput = (input: unknown): input is Record<string, unknown> => {
  const to =
    input && typeof input === 'object' && !('range' in input)
      ? (input as { readonly to?: { readonly side?: unknown } }).to
      : null;
  return to?.side === 'start' || to?.side === 'end';
};

function executeSideDropMove(editor: Editor, input: Record<string, unknown>) {
  const plan = planSideDrop(editor, input, true);
  if (!plan.admitted) {
    return { reason: plan.reason, status: 'refused' as const };
  }
  const [targetNode, targetPath] = plan.targetEntry;
  const copies = plan.sourceEntries.map(([node]) => cloneValue(node));
  const pos = plan.side === 'start' ? 0 : 1;
  const adjusted = (plan.column?.path ?? targetPath).slice();
  const sameRoot = plan.fromRoot === plan.targetRoot;
  return editor.tx(
    (t) => {
      for (let i = plan.sourceEntries.length - 1; i >= 0; i -= 1) {
        const src = plan.sourceEntries[i][1];
        const [parent, srcIdx] = parentAndIndex(src);
        if (
          sameRoot &&
          src.length <= adjusted.length &&
          pathStartsWith(adjusted, parent) &&
          srcIdx < adjusted[src.length - 1]
        ) {
          adjusted[src.length - 1] -= 1;
        }
        nodesReplaceChildren(t, [], {
          at: parent,
          count: 1,
          index: srcIdx,
          root: plan.fromRoot,
        });
      }
      const [destParent, targetIdx] = parentAndIndex(adjusted);
      const index = targetIdx + (plan.column ? pos : 0);
      const moved = {
        children: copies,
        type: 'column',
        ...widthProps(plan.column?.weight ?? 50),
      };
      const focusPath = [...destParent, index];
      if (plan.column) {
        nodesInsert(t, [moved], { at: focusPath, root: plan.targetRoot });
      } else {
        const kept = {
          children: [cloneValue(targetNode)],
          type: 'column',
          width: 50,
        };
        const cols = pos ? [kept, moved] : [moved, kept];
        nodesReplaceChildren(t, [{ children: cols, type: 'columnGroup' }], {
          at: destParent,
          count: 1,
          index,
          root: plan.targetRoot,
        });
        focusPath.push(pos);
      }
      focusEdge(t, [...focusPath, 0], plan.targetRoot);
    },
    { merge: false, origin: 'transfer:move' }
  )
    ? { at: selectionGet(editor), status: 'moved' as const }
    : { reason: 'policy', status: 'refused' as const };
}

/** Headless plugin providing multi-column layout blocks and commands. */
export const ColumnGroupPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<ColumnPluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        { content: 'column+', contentMin: 2, type: 'columnGroup' },
        'columnGroup'
      ),
      provide(domElementSpecFacet, {
        renderer: () => ({
          attrs: { 'data-column-group': 'true' },
          tag: 'div',
        }),
        type: 'columnGroup',
      }),
      provide(renderStaticFacet, {
        options,
        render: (_n, html) => `<div data-column-group="true">${html}</div>`,
        type: 'columnGroup',
      }),
      transferVeto.of(
        (
          ctx: {
            readonly edge?: string;
            readonly payload?: {
              readonly kind?: string;
              readonly nodes?: readonly Descendant[];
            };
            readonly target?: readonly [ElementNode, Path];
            readonly targetRoot?: string;
          },
          editor: Editor
        ) =>
          ctx.payload?.kind === 'nodes' &&
          Array.isArray(ctx.payload.nodes) &&
          ctx.payload.nodes.some(containsGroup) &&
          Boolean(
            ctx.target &&
            ((ctx.edge === 'inside' && ctx.target[0].type === 'column') ||
              nodesAbove(editor, {
                at: ctx.target[1],
                root: ctx.targetRoot,
                type: 'column',
              }))
          )
      ),
      transferAccept.of({
        check: (editor: Editor, input: unknown) => {
          if (!isSideDropInput(input)) return undefined;
          const plan = planSideDrop(editor, input, false);
          return plan.admitted
            ? { admitted: true as const, to: plan.targetEdge }
            : { admitted: false as const, reason: plan.reason };
        },
        move: (editor: Editor, input: unknown) =>
          isSideDropInput(input)
            ? executeSideDropMove(editor, input)
            : undefined,
      }),
      override(ReplaceSlice, ({ input, next, tx }) => {
        const slice = input?.slice as
          | { readonly content?: readonly Descendant[] }
          | undefined;
        if (
          !Array.isArray(slice?.content) ||
          !slice.content.some(containsGroup)
        ) {
          return next();
        }
        const sel = tx.selection() ?? selectionGet(resolveEditorFromTarget(tx));
        const at = input.at ?? (sel?.kind === 'text' ? sel.anchor : undefined);
        const inCol = Boolean(
          at &&
          nodesAbove(tx, { at, root: input.root ?? sel?.root, type: 'column' })
        );
        return next({
          ...input,
          slice: {
            ...slice,
            content: flattenNestedGroups(slice.content, inCol),
          },
        });
      }),
      override(Delete, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        const sel = tx.selection() ?? selectionGet(editor);
        const col =
          input?.at === undefined &&
          input?.direction !== 'forward' &&
          sel?.kind === 'text' &&
          !sel.anchor.offset &&
          !sel.focus.offset &&
          pathEquals(sel.anchor.path, sel.focus.path)
            ? nodesAbove(tx, {
                at: sel.anchor,
                root: sel.root ?? undefined,
                type: 'column',
              })
            : null;
        const blk = col?.[0].children.length === 1 ? col[0].children[0] : null;
        if (
          !col ||
          !isElementNode(blk) ||
          blk.type !== 'paragraph' ||
          blk.listType ||
          blk.indent ||
          !blk.children.every((c) => isTextNode(c) && !c.text)
        ) {
          return next();
        }
        return createColumnTxOps(tx, editor).removeColumn({ at: col[1] });
      }),
      provide(correctionFacet, {
        correct: ({ entry: [node, path], root: rawRoot, tx }) => {
          if (!isElementNode(node) || node.type !== 'columnGroup') return;
          const root = typeof rawRoot === 'string' ? rawRoot : undefined;
          const [parent, index] = parentAndIndex(path);
          const hasAuth = (n: Descendant) =>
            isElementNode(n) &&
            Array.isArray(n.authored) &&
            n.authored.length > 0;
          if (
            node.children.length < 2 &&
            !hasAuth(node) &&
            !node.children.some(hasAuth)
          ) {
            const first = node.children.length === 1 ? node.children[0] : null;
            nodesReplaceChildren(
              tx,
              isElementNode(first) ? first.children : [],
              {
                at: parent,
                count: 1,
                index,
                root,
              }
            );
            return;
          }
          if (
            path.length >= 2 &&
            nodesAbove(tx, { at: path, root, type: 'column' })
          ) {
            nodesReplaceChildren(tx, flattenNestedGroups([node], true), {
              at: parent,
              count: 1,
              index,
              root,
            });
          }
        },
        pluginKey: 'columnGroup',
      }),
    ],
    key: 'columnGroup',
    options: defaultColumnOptions,
    requires: [ColumnItemPlugin],
  });
