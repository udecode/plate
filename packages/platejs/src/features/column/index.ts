import {
  AuthoredPolicyPort,
  blocksInsert,
  cloneValue,
  correctionFacet,
  Delete,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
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
  pointsEnd,
  pointsStart,
  provide,
  renderStaticFacet,
  ReplaceSlice,
  selectionGet,
  selectionSet,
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
  groupType: string,
  itemType: string,
  insideItem: boolean
): Descendant[] {
  const visit = (list: readonly Descendant[], inside: boolean): Descendant[] =>
    list.flatMap((node): Descendant[] => {
      if (!isElementNode(node)) return [node];
      if (inside && node.type === groupType) {
        return node.children.flatMap((item) =>
          visit(
            isElementNode(item) && item.type === itemType
              ? item.children
              : [item],
            true
          )
        );
      }
      const children = visit(node.children, inside || node.type === itemType);
      return [
        children.length === node.children.length &&
        children.every((child, i) => child === node.children[i])
          ? node
          : { ...node, children },
      ];
    });
  return visit(nodes, insideItem);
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

/** Options for inserting, updating, or toggling column groups. */
export interface ColumnMutationOptions {
  readonly at?: ElementNode | NodeKey | Path | string | NodeSelectionType;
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

/** Options specifying two adjacent columns and their target widths. */
export interface ResizeColumnsOptions {
  readonly columns: readonly [
    ElementNode | NodeKey | Path | string,
    ElementNode | NodeKey | Path | string,
  ];
  readonly widths: readonly [number, number];
}

const defaultColumnOptions: ColumnPluginOptions = {};

const validWidth = (width: number) => Number.isFinite(width) && width > 0;
const widthProps = (width: number) => (width === 1 ? {} : { width });

function createEmptyColumn(width = 1): ColumnItemElement {
  return {
    children: [{ children: [{ text: '' }], type: 'paragraph' }],
    type: 'column',
    ...widthProps(width),
  };
}

function resolveWidths(options?: ColumnMutationOptions) {
  const count =
    options?.columns ?? options?.count ?? options?.widths?.length ?? 2;
  if (!Number.isSafeInteger(count) || count < 2 || count > 0xff_ff_ff_ff) {
    return null;
  }
  const widths = options?.widths ?? Array.from({ length: count }, () => 1);
  return widths.length === count && widths.every(validWidth) ? widths : null;
}

function containsGroup(node: Descendant): boolean {
  return (
    isElementNode(node) &&
    (node.type === 'columnGroup' || node.children.some(containsGroup))
  );
}

function createColumnTxOps(tx: Transaction, editor: Editor) {
  const lock = editor.getPort(LockPolicyPort);
  const authored = editor.getPort(AuthoredPolicyPort);
  const deleted = (node: Descendant) =>
    authored?.reviewOf?.(node)?.marks?.some((mark) => mark.kind === 'delete') ??
    false;
  const hasDeletion = (node: Descendant): boolean =>
    deleted(node) || (isElementNode(node) && node.children.some(hasDeletion));
  const resolve = (at?: ColumnMutationOptions['at']) => {
    const sel = tx.selection();
    const root = editor.state.root ?? sel?.root ?? undefined;
    if (at === undefined) {
      if (sel?.kind === 'node') {
        return sel.paths.length === 1 ? { path: sel.paths[0], root } : null;
      }
      if (sel?.kind !== 'text') return null;
      const block = nodesBlock(tx, { at: sel.anchor, root });
      return block ? { path: block[1], root } : null;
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
    if (typeof at !== 'string' && !isElementNode(at)) return null;
    const entry = nodesGet(editor, at);
    if (!entry) return null;
    const [node, path] = entry;
    const targetRoot = Object.keys(tx.getValue().roots ?? {}).find(
      (name) => getNodeAtDoc(tx.getValue(), path, name) === node
    );
    return { path, root: targetRoot };
  };
  const above = (at: ColumnMutationOptions['at'], type: string) => {
    const target = resolve(at);
    if (!target) return null;
    const { path, root } = target;
    for (let len = path.length; len > 0; len--) {
      const current = path.slice(0, len);
      const node = nodesGet(tx, current, root)?.[0];
      if (isElementNode(node) && node.type === type) {
        return { node, path: current, root };
      }
    }
    return null;
  };
  const locked = (path: Path, root?: string) =>
    lock?.isPathLocked(path, root, { includeDescendants: true }) ?? false;
  const insertColumn = (options?: ColumnMutationOptions) => {
    const column = above(options?.at, 'column');
    const group = above(options?.at, 'columnGroup');
    if (!column || !group || deleted(column.node)) return false;
    const { node, path, root } = group;
    const active = node.children.filter((child) => !deleted(child));
    if (active.length >= 5 || lock?.isPathLocked(path, root)) return false;
    const weight = active.reduce(
      (mean, col, i) =>
        mean +
        ((typeof col.width === 'number' ? col.width : 1) - mean) / (i + 1),
      0
    );
    nodesInsert(tx, [createEmptyColumn(weight)], {
      at: [
        ...path,
        (column.path.at(-1) ?? 0) + (options?.side === 'before' ? 0 : 1),
      ],
      root,
    });
    return true;
  };
  const unwrap = (options?: ColumnMutationOptions) => {
    const group = above(options?.at, 'columnGroup');
    if (!group || hasDeletion(group.node) || locked(group.path, group.root)) {
      return false;
    }
    const { node, path, root } = group;
    if (
      authored?.getView().intent === 'propose' ||
      tx.tags.has?.('authored:propose')
    ) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        nodesUnwrap(tx, { at: [...path, i], root });
      }
      nodesUnwrap(tx, { at: path, root });
      selectionSet(tx, pointsStart(tx, path, root));
      return true;
    }
    const parent = path.slice(0, -1);
    const idx = path.at(-1) ?? 0;
    const children = node.children.flatMap((child) =>
      isElementNode(child) ? child.children : [child]
    );
    nodesReplaceChildren(tx, [], { at: parent, count: 1, index: idx, root });
    nodesInsert(tx, children, { at: [...parent, idx], root });
    selectionSet(tx, pointsStart(tx, [...parent, idx], root));
    return true;
  };
  const removeColumn = (options?: ColumnMutationOptions) => {
    const column = above(options?.at, 'column');
    const group = above(options?.at, 'columnGroup');
    if (
      !column ||
      !group ||
      hasDeletion(column.node) ||
      locked(column.path, column.root)
    ) {
      return false;
    }
    const { node, path, root } = group;
    const idx = column.path.at(-1) ?? 0;
    const live = node.children.flatMap((child, i) =>
      deleted(child) ? [] : [i]
    );
    const target = live.findLast((i) => i < idx) ?? live.find((i) => i > idx);
    if (target === undefined) return false;
    const suggesting = authored?.getView().intent === 'propose';
    const previous = target < idx;
    let landing: Path;
    if (live.length <= 2 && !suggesting) {
      if (hasDeletion(node) || locked(path, root)) return false;
      const sibling = node.children[target];
      if (!isElementNode(sibling)) return false;
      const parent = path.slice(0, -1);
      const groupIndex = path.at(-1) ?? 0;
      nodesReplaceChildren(tx, [], {
        at: parent,
        count: 1,
        index: groupIndex,
        root,
      });
      nodesInsert(tx, sibling.children, { at: [...parent, groupIndex], root });
      landing = [
        ...parent,
        groupIndex + (previous ? sibling.children.length - 1 : 0),
      ];
    } else {
      nodesReplaceChildren(tx, [], { at: path, count: 1, index: idx, root });
      landing = [...path, target - (target > idx && !suggesting ? 1 : 0)];
    }
    const point = previous
      ? pointsEnd(tx, landing, root)
      : pointsStart(tx, landing, root);
    if (point) selectionSet(tx, point);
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
    nodesSet(
      tx,
      { width: widths[0] === 1 ? undefined : widths[0] },
      { at: a.path, root: a.root }
    );
    nodesSet(
      tx,
      { width: widths[1] === 1 ? undefined : widths[1] },
      { at: b.path, root: b.root }
    );
    return true;
  };
  const setColumns = (options?: ColumnMutationOptions) => {
    const group = above(options?.at, 'columnGroup');
    const widths = resolveWidths(options);
    if (!group || !widths || lock?.isPathLocked(group.path, group.root)) {
      return false;
    }
    const { node, path, root } = group;
    const live = node.children.flatMap((child, i) =>
      deleted(child) ? [] : [i]
    );
    const count = widths.length;
    if (count < live.length) {
      if (hasDeletion(node) || locked(path, root)) return false;
      const last = node.children[count - 1];
      if (!isElementNode(last)) return false;
      const overflow = node.children
        .slice(count)
        .flatMap((col) => (isElementNode(col) ? col.children : []));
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
    let scale = 1;
    for (const [i, index] of retained.entries()) {
      if (locked([...path, index], root)) {
        const weight = node.children[index].width;
        scale = (typeof weight === 'number' ? weight : 1) / widths[i];
        break;
      }
    }
    if (count > live.length) {
      nodesInsert(
        tx,
        widths
          .slice(live.length)
          .map((width) => createEmptyColumn(width * scale)),
        { at: [...path, node.children.length], root }
      );
    }
    for (const [i, index] of retained.entries()) {
      if (locked([...path, index], root)) continue;
      const width = widths[i] * scale;
      nodesSet(
        tx,
        { width: width === 1 ? undefined : width },
        { at: [...path, index], root }
      );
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
    if (
      !widths ||
      !isElementNode(existing) ||
      containsGroup(existing) ||
      above(options?.at, 'column') ||
      locked(path, root) ||
      !editor.state.schema.canInsert('column', existing.type)
    ) {
      return false;
    }
    const parent = path.slice(0, -1);
    const parentType = parent.length
      ? nodesGet(tx, parent, root)?.[0]?.type
      : 'root';
    if (
      typeof parentType !== 'string' ||
      !editor.state.schema.canInsert(parentType, 'columnGroup')
    ) {
      return false;
    }
    const idx = path.at(-1) ?? 0;
    const children = widths.map((width, i) =>
      i === 0
        ? { children: [existing], type: 'column', ...widthProps(width) }
        : createEmptyColumn(width)
    );
    nodesReplaceChildren(tx, [], { at: parent, count: 1, index: idx, root });
    nodesInsert(tx, [{ children, type: 'columnGroup' }], {
      at: [...parent, idx],
      root,
    });
    const pt = pointsStart(tx, [...path, 0, 0], root);
    if (pt) selectionSet(tx, pt);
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
    const inserted = blocksInsert(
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
    );
    return Boolean(inserted);
  };
  return {
    insert,
    insertColumn,
    insertColumns: insert,
    removeColumn,
    resizeColumns,
    setColumns,
    toggle,
    unwrap,
    upsert: insert,
  };
}

function createColumnItemTxOps(tx: Transaction) {
  return {
    insert: (
      { width = 1 }: { readonly width?: number } = {},
      opts?: { readonly at: Path; readonly root?: string }
    ): boolean => {
      if (!opts || !validWidth(width)) return false;
      nodesInsert(tx, [createEmptyColumn(width)], {
        at: [...opts.at.slice(0, -1), opts.at.at(-1) ?? 0],
        root: opts.root,
      });
      return true;
    },
    selectAll: (): boolean => {
      const sel = tx.selection();
      if (sel?.kind !== 'text') return false;
      const root = sel.root ?? undefined;
      const col = nodesAbove(tx, { at: sel.anchor, root, type: 'column' });
      if (!col) return false;
      const start = pointsStart(tx, col[1], root);
      const end = pointsEnd(tx, col[1], root);
      if (!start || !end) return false;
      const matches = (a: typeof start, b: typeof end) =>
        pathEquals(a.path, b.path) && a.offset === b.offset;
      const full =
        (matches(sel.anchor, start) && matches(sel.focus, end)) ||
        (matches(sel.focus, start) && matches(sel.anchor, end));
      const parent = col[1].slice(0, -1);
      selectionSet(tx, {
        anchor: (full ? pointsStart(tx, parent, root) : start) ?? start,
        focus: (full ? pointsEnd(tx, parent, root) : end) ?? end,
        kind: 'text',
        ...(root ? { root } : {}),
      });
      return true;
    },
  };
}

const resolveColumnTxEditor = (tx: Transaction): Editor | undefined =>
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (getTxDraft(tx)?.params.editor as Editor | undefined);

function runColumnGroupOp(
  target: Editor | Transaction,
  op: (ops: ReturnType<typeof createColumnTxOps>) => boolean
): boolean {
  if (!('tx' in target)) {
    const editor = resolveColumnTxEditor(target);
    if (!editor) return false;
    return op(createColumnTxOps(target, editor));
  }
  let result = false;
  const commit = target.tx((tx) => {
    result = op(createColumnTxOps(tx, target));
  });
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return false;
  }
  return result;
}

function runColumnItemOp(
  target: Editor | Transaction,
  op: (ops: ReturnType<typeof createColumnItemTxOps>) => boolean
): boolean {
  if (!('tx' in target)) {
    return op(createColumnItemTxOps(target));
  }
  let result = false;
  const commit = target.tx((tx) => {
    result = op(createColumnItemTxOps(tx));
  });
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return false;
  }
  return result;
}

/** Inserts a new column group block in `target`. */
export const columnGroupInsert = (
  target: Editor | Transaction,
  input?: ColumnMutationOptions,
  opts?: ColumnInsertOptions
): boolean => runColumnGroupOp(target, (ops) => ops.insert(input, opts));

/** Inserts or upserts a column group block in `target`. */
export const columnGroupUpsert = (
  target: Editor | Transaction,
  input?: ColumnMutationOptions,
  opts?: ColumnInsertOptions
): boolean => runColumnGroupOp(target, (ops) => ops.upsert(input, opts));

/** Inserts an adjacent column into the targeted column group in `target`. */
export const columnGroupInsertColumn = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnGroupOp(target, (ops) => ops.insertColumn(options));

/** Removes a column from the targeted column group in `target`. */
export const columnGroupRemoveColumn = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnGroupOp(target, (ops) => ops.removeColumn(options));

/** Resizes two adjacent columns inside a column group in `target`. */
export const columnGroupResizeColumns = (
  target: Editor | Transaction,
  options: ResizeColumnsOptions
): boolean => runColumnGroupOp(target, (ops) => ops.resizeColumns(options));

/** Sets the column count and optional widths of a column group in `target`. */
export const columnGroupSetColumns = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnGroupOp(target, (ops) => ops.setColumns(options));

/** Toggles a column group around the targeted block or updates its columns in `target`. */
export const columnGroupToggle = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnGroupOp(target, (ops) => ops.toggle(options));

/** Unwraps the targeted column group back into top-level sibling blocks in `target`. */
export const columnGroupUnwrap = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnGroupOp(target, (ops) => ops.unwrap(options));

/** Inserts a single empty column item at the specified path in `target`. */
export const columnItemInsert = (
  target: Editor | Transaction,
  input?: { readonly width?: number },
  opts?: { readonly at: Path; readonly root?: string }
): boolean => runColumnItemOp(target, (ops) => ops.insert(input, opts));

/** Expands selection to the active column item, or to the enclosing column group when already full. */
export const columnItemSelectAll = (target: Editor | Transaction): boolean =>
  runColumnItemOp(target, (ops) => ops.selectAll());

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
            width: { kind: 'number', validate: (value: number) => value > 0 },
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
        render: (node, childrenHtml) => {
          const { width } = node as ColumnItemElement;
          const attr =
            typeof width === 'number'
              ? ` data-column-width="${escapeHtmlAttr(String(width))}"`
              : '';
          return `<div data-column="true"${attr}>${childrenHtml}</div>`;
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
  (() =>
    new Set(
      'column columnGroup detailsSummary summary tableCell tableHeaderCell tableRow table_cell table_row td th tr'.split(
        ' '
      )
    ))();

const hasAuthoredDeleteMark = (node: Descendant) => {
  const raw = (node as Record<string, unknown>).authored;
  return Boolean(
    raw &&
    (Array.isArray(raw) ? raw : [raw]).some(
      (item) =>
        item &&
        typeof item === 'object' &&
        (item as { readonly kind?: unknown }).kind === 'delete'
    )
  );
};

const vetoColumnGroupInColumn = (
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
  );

type SideDropPlan =
  | { readonly admitted: false; readonly reason: string }
  | {
      readonly admitted: true;
      readonly column?: { readonly path: Path; readonly weight: number };
      readonly fromRoot: string | undefined;
      readonly side: 'end' | 'start';
      readonly sourceEntries: ReadonlyArray<readonly [ElementNode, Path]>;
      readonly targetEdge: {
        readonly edge: 'after' | 'before';
        readonly key: NodeKey | null;
        readonly path: Path;
      };
      readonly targetEntry: readonly [ElementNode, Path];
      readonly targetRoot: string | undefined;
    };

function planSideDrop(
  editor: Editor,
  rawInput: Record<string, unknown>,
  execute: boolean
): SideDropPlan {
  const fail = (reason: string): SideDropPlan => ({ admitted: false, reason });
  return evaluateSideTransfer(editor, rawInput, execute, (base) => {
    const {
      blockedRootMove,
      fromRoot,
      runVetoes,
      sameRoot,
      side,
      sourceEntries,
      sourceNodes,
      targetEntry,
      targetRoot,
    } = base;
    const [targetNode, targetPath] = targetEntry;
    if (containsGroup(targetNode) || sourceNodes.some(containsGroup)) {
      return fail('policy');
    }
    const column = nodesAbove(editor, {
      at: targetPath,
      root: targetRoot,
      type: 'column',
    });
    let join: { path: Path; weight: number } | undefined;
    if (column) {
      const path = column[1];
      const groupPath = path.slice(0, -1);
      const group = nodeGet(editor, groupPath, targetRoot);
      const live = isElementNode(group)
        ? group.children.filter((n) => !hasAuthoredDeleteMark(n))
        : [];
      if (
        !isElementNode(group) ||
        group.type !== 'columnGroup' ||
        !nodesIsContent(editor, column[0]) ||
        live.length >= 5 ||
        (sameRoot &&
          sourceEntries.some(([, src]) => pathStartsWith(src, groupPath)))
      ) {
        return fail('policy');
      }
      join = {
        path,
        weight:
          live.reduce(
            (s, col) => s + (typeof col.width === 'number' ? col.width : 1),
            0
          ) / live.length,
      };
    } else if (targetNode.listType && typeof targetNode.indent === 'number') {
      const [tp, ti] = parentAndIndex(targetPath);
      const next = nodeGet(editor, [...tp, ti + 1], targetRoot);
      if (typeof next?.indent === 'number' && next.indent > targetNode.indent) {
        return fail('policy');
      }
    }
    if (
      !targetPath.length ||
      NON_COLUMN_WRAPPABLE.has(targetNode.type) ||
      blockedRootMove(targetPath.slice(0, -1)) ||
      sourceEntries.some(
        ([n, p]) =>
          NON_COLUMN_WRAPPABLE.has(n.type) ||
          (sameRoot && pathStartsWith(p, targetPath))
      ) ||
      findAncestor(
        (p, r) => nodeGet(editor, p, r),
        targetPath,
        targetRoot,
        null,
        (anc) =>
          TABLE_BOUNDARY_TYPES.has(anc.type) ||
          (!join && (anc.type === 'column' || anc.type === 'columnGroup'))
      )
    ) {
      return fail('policy');
    }
    const sideEdge: 'after' | 'before' = side === 'start' ? 'before' : 'after';
    if (runVetoes(sideEdge, side)) return fail('policy');
    return {
      admitted: true,
      ...(join ? { column: join } : {}),
      fromRoot,
      side,
      sourceEntries,
      targetEdge: {
        edge: sideEdge,
        key: nodeKey(editor, targetNode, targetRoot),
        path: targetPath,
      },
      targetEntry,
      targetRoot,
    };
  });
}

function isSideDropInput(input: unknown): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || 'range' in input) return false;
  const { to } = input as { readonly to?: unknown };
  return Boolean(
    to &&
    typeof to === 'object' &&
    ((to as { readonly side?: unknown }).side === 'start' ||
      (to as { readonly side?: unknown }).side === 'end')
  );
}

function executeSideDropMove(editor: Editor, input: Record<string, unknown>) {
  const plan = planSideDrop(editor, input, true);
  if (!plan.admitted) {
    return { reason: plan.reason, status: 'refused' as const };
  }
  const { column, side, targetEntry } = plan;
  const [targetNode, targetPath] = targetEntry;
  const copies = plan.sourceEntries.map(([node]) => cloneValue(node));
  const pos = side === 'start' ? 0 : 1;
  const adjusted = (column?.path ?? targetPath).slice();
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
      const index = targetIdx + (column ? pos : 0);
      const weight = column?.weight ?? 50;
      const moved = {
        children: copies,
        type: 'column',
        ...(weight === 1 ? {} : { width: weight }),
      };
      const focusPath = [...destParent, index];
      if (column) {
        nodesInsert(t, [moved], {
          at: [...destParent, index],
          root: plan.targetRoot,
        });
      } else {
        const kept = {
          children: [cloneValue(targetNode)],
          type: 'column',
          width: 50,
        };
        nodesReplaceChildren(t, [], {
          at: destParent,
          count: 1,
          index,
          root: plan.targetRoot,
        });
        nodesInsert(
          t,
          [
            {
              children: pos ? [kept, moved] : [moved, kept],
              type: 'columnGroup',
            },
          ],
          { at: [...destParent, index], root: plan.targetRoot }
        );
        focusPath.push(pos);
      }
      const pt = pointsStart(t, [...focusPath, 0], plan.targetRoot);
      if (pt) selectionSet(t, pt);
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
        render: (_node, childrenHtml) =>
          `<div data-column-group="true">${childrenHtml}</div>`,
        type: 'columnGroup',
      }),
      transferVeto.of(vetoColumnGroupInColumn),
      transferAccept.of({
        check: (editor: Editor, input: unknown) => {
          if (!isSideDropInput(input)) return undefined;
          const plan = planSideDrop(editor, input, false);
          return plan.admitted
            ? { admitted: true as const, to: plan.targetEdge }
            : { admitted: false as const, reason: plan.reason };
        },
        move: (editor: Editor, input: unknown) => {
          if (!isSideDropInput(input)) return undefined;
          return executeSideDropMove(editor, input);
        },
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
        const editor = resolveEditorFromTarget(tx);
        const sel = tx.selection() ?? selectionGet(editor);
        const at = input.at ?? (sel?.kind === 'text' ? sel.anchor : undefined);
        const column =
          at &&
          nodesAbove(tx, {
            at,
            root: input.root ?? sel?.root,
            type: 'column',
          });
        const content = flattenNestedGroups(
          slice.content,
          'columnGroup',
          'column',
          Boolean(column)
        );
        return next({ ...input, slice: { ...slice, content } });
      }),
      override(Delete, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        const sel = tx.selection() ?? selectionGet(editor);
        if (
          input?.at !== undefined ||
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          sel.anchor.offset ||
          sel.focus.offset ||
          !pathEquals(sel.anchor.path, sel.focus.path)
        ) {
          return next();
        }
        const column = nodesAbove(tx, {
          at: sel.anchor,
          root: sel.root ?? undefined,
          type: 'column',
        });
        if (!column || column[0].children.length !== 1) return next();
        const block = column[0].children[0];
        if (
          !isElementNode(block) ||
          block.type !== 'paragraph' ||
          block.listType ||
          block.indent ||
          !block.children.every((child) => isTextNode(child) && !child.text)
        ) {
          return next();
        }
        return createColumnTxOps(tx, editor).removeColumn({ at: column[1] });
      }),
      provide(correctionFacet, {
        correct: ({ entry: [node, path], root: rawRoot, tx }) => {
          if (!isElementNode(node) || node.type !== 'columnGroup') return;
          const root = typeof rawRoot === 'string' ? rawRoot : undefined;
          if (node.children.length < 2) {
            const hasAuthored =
              (Array.isArray(node.authored) && node.authored.length > 0) ||
              node.children.some(
                (c) =>
                  isElementNode(c) &&
                  Array.isArray(c.authored) &&
                  c.authored.length > 0
              );
            const index = path.at(-1);
            if (!hasAuthored && index !== undefined) {
              const parent = path.slice(0, -1);
              const surviving =
                node.children.length === 1 && isElementNode(node.children[0])
                  ? node.children[0].children
                  : [];
              nodesReplaceChildren(tx, [], {
                at: parent,
                count: 1,
                index,
                root,
              });
              if (surviving.length > 0) {
                nodesInsert(tx, surviving, { at: [...parent, index], root });
              }
              return;
            }
          }
          if (path.length < 2) return;
          const column = nodesAbove(tx, { at: path, root, type: 'column' });
          if (!column) return;
          const parent = path.slice(0, -1);
          const index = path.at(-1);
          if (index === undefined) return;
          const children = flattenNestedGroups(
            [node],
            'columnGroup',
            'column',
            true
          );
          nodesReplaceChildren(tx, [], { at: parent, count: 1, index, root });
          nodesInsert(tx, children, { at: [...parent, index], root });
        },
        pluginKey: 'columnGroup',
      }),
    ],
    key: 'columnGroup',
    options: defaultColumnOptions,
    requires: [ColumnItemPlugin],
  });
