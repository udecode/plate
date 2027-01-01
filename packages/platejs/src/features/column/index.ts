import {
  type Block,
  blockOf,
  chainAt,
  definePlugin,
  Delete,
  domElementSpecFacet,
  draw,
  type Editor,
  elementOf,
  type ElementNode,
  findAbove,
  htmlRule,
  insertBlocks,
  InsertSlice,
  isCollapsed,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  override,
  type Point,
  point,
  provide,
  rangeOf,
  renderStaticFacet,
  replace,
  select,
  setProps,
  type Span,
  span,
  split,
  textOf,
  type Transaction,
} from '../../core';
import { escapeHtmlAttr } from '../../core/render-values';
import { ParagraphPlugin } from '../basic';

function flattenNestedGroups(
  nodes: readonly NodeJSON[],
  inside: boolean
): NodeJSON[] {
  return nodes.flatMap((node): NodeJSON[] => {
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

function stripIds(nodes: readonly NodeJSON[]): readonly NodeJSON[] {
  return nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const { id: _id, children, ...rest } = node;
    return { ...rest, children: stripIds(children) };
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

type ColumnRef = NodeKey | Point | Span;

/** Options for inserting, updating, or toggling column groups. */
export interface ColumnMutationOptions {
  readonly at?: ColumnRef;
  readonly columns?: number;
  readonly count?: number;
  readonly side?: 'after' | 'before';
  readonly widths?: readonly number[];
}

/** Placement options for inserting a column group block. */
export interface ColumnInsertOptions {
  readonly after?: NodeKey | Point;
  readonly at?: NodeKey | Point;
  readonly before?: NodeKey | Point;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

/** Options for breaking content into the next column or exiting a column group. */
export interface ColumnBreakOptions {
  readonly at?: ColumnRef;
  readonly onLastColumn?: 'add' | 'exit';
}

/** Options specifying two adjacent columns and their target widths. */
export interface ResizeColumnsOptions {
  readonly columns: readonly [NodeKey, NodeKey];
  readonly widths: readonly [number, number];
}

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
const meanWeight = (cols: readonly ElementNode[]) =>
  cols.reduce(
    (m, c, i) =>
      m + ((typeof c.width === 'number' ? c.width : 1) - m) / (i + 1),
    0
  );
const resolveWidths = (options?: ColumnMutationOptions): number[] | null => {
  const count =
    options?.columns ?? options?.count ?? options?.widths?.length ?? 2;
  if (!Number.isSafeInteger(count) || count < 2 || count > 0xff_ff_ff_ff) {
    return null;
  }
  const widths = options?.widths
    ? [...options.widths]
    : Array.from({ length: count }, () => 1);
  return widths.length === count && widths.every(validWidth) ? widths : null;
};
const containsGroup = (node: NodeJSON): boolean =>
  isElementNode(node) &&
  (node.type === 'columnGroup' || node.children.some(containsGroup));

function resolveBlockFromRef(tx: Transaction, at?: ColumnRef): Block | null {
  if (typeof at === 'string') return elementOf(tx, at);
  if (at && 'pos' in at) return blockOf(tx, at);
  if (at && 'anchor' in at) return blockOf(tx, at.anchor);
  return blockOf(tx);
}

function findEnclosing(
  tx: Transaction,
  at: ColumnRef | undefined,
  type: string
): Block | null {
  if (typeof at === 'string') {
    const el = elementOf(tx, at);
    if (!el) return null;
    if (el.node.type === type) return el;
    return findAbove(tx, type, point(el.start, el.root));
  }
  const pt =
    at && 'pos' in at
      ? at
      : at && 'anchor' in at
        ? at.anchor
        : rangeOf(tx.state.selection)?.anchor;
  if (!pt) return null;
  return findAbove(tx, type, pt);
}

function childColumnBlocks(tx: Transaction, group: Block): Block[] {
  const cols: Block[] = [];
  for (const [key, at, node] of tx.state.doc.nodes(
    span(group.start, group.end, group.root)
  )) {
    if (
      isElementNode(node) &&
      node.type === 'column' &&
      chainAt(tx, at).at(-1)?.key === group.key
    ) {
      const b = elementOf(tx, key);
      if (b) cols.push(b);
    }
  }
  return cols;
}

function runColumnTx(
  target: Editor | Transaction,
  op: (tx: Transaction) => boolean
): boolean {
  if ('step' in target && 'start' in target) return op(target);
  let result = false;
  return (
    target.update((tx) => {
      result = op(tx);
    }) !== null && result
  );
}

function insertColumnInTx(
  tx: Transaction,
  options?: ColumnMutationOptions
): boolean {
  const col = findEnclosing(tx, options?.at, 'column');
  const grp = findEnclosing(tx, options?.at, 'columnGroup');
  if (!col || !grp || grp.node.locked) return false;
  const cols = grp.node.children.filter(isElementNode);
  if (cols.length >= 5) return false;
  const newCol = createEmptyColumn(meanWeight(cols));
  insertBlocks(
    tx,
    [newCol],
    col.key,
    options?.side === 'before' ? 'before' : 'after'
  );
  return true;
}

const hasLockedDescendant = (node: NodeJSON): boolean =>
  isElementNode(node) &&
  (node.locked === true || node.children.some(hasLockedDescendant));

function unwrapGroupInTx(
  tx: Transaction,
  options?: ColumnMutationOptions
): boolean {
  const grp = findEnclosing(tx, options?.at, 'columnGroup');
  if (!grp) return false;
  if (hasLockedDescendant(grp.node)) tx.refuse('locked');
  const lifted = grp.node.children.flatMap((c) =>
    isElementNode(c) ? stripIds(c.children) : [c]
  );
  replace(tx, grp.at, grp.end + 1, grp.root, lifted);
  select(tx, point(grp.at + 1, grp.root));
  return true;
}

function removeColumnInTx(
  tx: Transaction,
  options?: ColumnMutationOptions
): boolean {
  const col = findEnclosing(tx, options?.at, 'column');
  const grp = findEnclosing(tx, options?.at, 'columnGroup');
  if (!col || !grp) return false;
  if (grp.node.locked || hasLockedDescendant(col.node)) tx.refuse('locked');
  const cols = childColumnBlocks(tx, grp);
  const idx = cols.findIndex((c) => c.key === col.key);
  if (idx === -1) return false;
  if (cols.length <= 2) {
    if (hasLockedDescendant(grp.node)) tx.refuse('locked');
    const kept = cols.find((c) => c.key !== col.key);
    if (!kept) return false;
    replace(tx, grp.at, grp.end + 1, grp.root, stripIds(kept.node.children));
    select(tx, point(grp.at + 1, grp.root));
    return true;
  }
  replace(tx, col.at, col.end + 1, col.root, []);
  const neighbor = cols[idx > 0 ? idx - 1 : idx + 1];
  if (neighbor) {
    const refreshed = elementOf(tx, neighbor.key);
    if (refreshed) select(tx, point(refreshed.start + 1, refreshed.root));
  }
  return true;
}

function resizeColumnsInTx(
  tx: Transaction,
  { columns, widths }: ResizeColumnsOptions
): boolean {
  const a = elementOf(tx, columns[0]);
  const b = elementOf(tx, columns[1]);
  if (
    !a ||
    !b ||
    a.node.type !== 'column' ||
    b.node.type !== 'column' ||
    !widths.every(validWidth)
  ) {
    return false;
  }
  if (hasLockedDescendant(a.node) || hasLockedDescendant(b.node)) {
    tx.refuse('locked');
  }
  setProps(tx, a.key, { width: widths[0] === 1 ? null : widths[0] });
  setProps(tx, b.key, { width: widths[1] === 1 ? null : widths[1] });
  return true;
}

function setColumnsInTx(
  tx: Transaction,
  options?: ColumnMutationOptions
): boolean {
  const grp = findEnclosing(tx, options?.at, 'columnGroup');
  const widths = resolveWidths(options);
  if (!grp || !widths) return false;
  if (grp.node.locked) tx.refuse('locked');
  const cols = childColumnBlocks(tx, grp);
  const count = widths.length;
  if (count < cols.length) {
    if (cols.slice(count).some((c) => hasLockedDescendant(c.node))) {
      tx.refuse('locked');
    }
    const targetCol = cols[count - 1];
    if (!targetCol) return false;
    const overflow = cols
      .slice(count)
      .flatMap((c) => stripIds(c.node.children));
    const cutStart = cols[count]?.at ?? grp.end;
    replace(tx, cutStart, grp.end, grp.root, []);
    if (overflow.length > 0) {
      const refreshedTarget = elementOf(tx, targetCol.key) ?? targetCol;
      replace(
        tx,
        refreshedTarget.end,
        refreshedTarget.end,
        refreshedTarget.root,
        overflow
      );
    }
  } else if (count > cols.length) {
    const extras = widths.slice(cols.length).map(createEmptyColumn);
    replace(tx, grp.end, grp.end, grp.root, extras);
  }
  const updatedGroup = elementOf(tx, grp.key) ?? grp;
  const updatedCols = childColumnBlocks(tx, updatedGroup);
  for (let i = 0; i < Math.min(count, updatedCols.length); i += 1) {
    const col = updatedCols[i];
    const w = widths[i];
    if (col && w !== undefined) {
      const currentWidth =
        typeof col.node.width === 'number' ? col.node.width : 1;
      if (currentWidth !== w) {
        if (hasLockedDescendant(col.node)) tx.refuse('locked');
        setProps(tx, col.key, { width: w === 1 ? null : w });
      }
    }
  }
  return true;
}

function toggleGroupInTx(
  tx: Transaction,
  options?: ColumnMutationOptions
): boolean {
  if (findEnclosing(tx, options?.at, 'columnGroup')) {
    return options?.columns || options?.count || options?.widths
      ? setColumnsInTx(tx, options)
      : unwrapGroupInTx(tx, options);
  }
  const target = resolveBlockFromRef(tx, options?.at);
  const widths = resolveWidths(options);
  if (!target || !widths || target.node.locked || containsGroup(target.node)) {
    return false;
  }
  if (findEnclosing(tx, options?.at, 'column')) return false;
  const wrapped: ColumnGroupElement = {
    children: widths.map((w, i) =>
      i === 0
        ? {
            children: stripIds([target.node]),
            type: 'column',
            ...widthProps(w),
          }
        : createEmptyColumn(w)
    ),
    type: 'columnGroup',
  };
  replace(tx, target.at, target.end + 1, target.root, [wrapped], 'precise');
  select(tx, point(target.at + 3, target.root));
  return true;
}

function insertGroupInTx(
  tx: Transaction,
  input?: ColumnMutationOptions,
  opts?: ColumnInsertOptions
): boolean {
  const widths = resolveWidths(input);
  if (!widths) return false;
  if (findEnclosing(tx, input?.at, 'column')) return false;
  const node: ColumnGroupElement = {
    children: widths.map(createEmptyColumn),
    type: 'columnGroup',
  };
  const cur = blockOf(tx);
  if (
    !opts?.at &&
    !opts?.before &&
    !opts?.after &&
    (opts?.replaceEmpty ?? true) &&
    cur &&
    cur.node.type === 'paragraph' &&
    !cur.node.locked &&
    textOf(tx, cur.key).length === 0
  ) {
    replace(tx, cur.at, cur.end + 1, cur.root, [node]);
    if (opts?.select !== false) select(tx, point(cur.at + 3, cur.root));
    return true;
  }
  const anchor =
    opts?.before ??
    opts?.after ??
    opts?.at ??
    cur?.key ??
    point(tx.state.doc.size(opts?.root), opts?.root);
  insertBlocks(tx, [node], anchor, opts?.before ? 'before' : 'after');
  return true;
}

function columnBreakInTx(
  tx: Transaction,
  options?: ColumnBreakOptions
): boolean {
  const col = findEnclosing(tx, options?.at, 'column');
  const grp = findEnclosing(tx, options?.at, 'columnGroup');
  if (!col || !grp || col.node.locked) return false;
  const cols = childColumnBlocks(tx, grp);
  const colIdx = cols.findIndex((c) => c.key === col.key);
  if (colIdx === -1) return false;
  const nextCol = cols[colIdx + 1];
  const range = rangeOf(tx.state.selection);
  if (!options?.at && range && !isCollapsed(range)) {
    split(tx);
  }
  if (nextCol) {
    select(tx, point(nextCol.start + 1, nextCol.root));
    return true;
  }
  if (options?.onLastColumn === 'add' && cols.length < 5 && !grp.node.locked) {
    const newCol = createEmptyColumn(meanWeight(cols.map((c) => c.node)));
    insertBlocks(tx, [newCol], col.key, 'after');
    select(tx, point(col.end + 3, col.root));
    return true;
  }
  insertBlocks(tx, [emptyParagraph()], grp.key, 'after');
  select(tx, point(grp.end + 2, grp.root));
  return true;
}

/** Breaks content at the caret into the next column, or exits/adds a column from the last column. */
export const columnGroupBreak = (
  target: Editor | Transaction,
  options?: ColumnBreakOptions
): boolean => runColumnTx(target, (tx) => columnBreakInTx(tx, options));

/** Inserts a new column group block in `target`. */
export const columnGroupInsert = (
  target: Editor | Transaction,
  input?: ColumnMutationOptions,
  opts?: ColumnInsertOptions
): boolean => runColumnTx(target, (tx) => insertGroupInTx(tx, input, opts));

/** Inserts or upserts a column group block in `target`. */
export const columnGroupUpsert = (
  target: Editor | Transaction,
  input?: ColumnMutationOptions,
  opts?: ColumnInsertOptions
): boolean => runColumnTx(target, (tx) => insertGroupInTx(tx, input, opts));

/** Inserts an adjacent column into the targeted column group in `target`. */
export const columnGroupInsertColumn = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnTx(target, (tx) => insertColumnInTx(tx, options));

/** Removes a column from the targeted column group in `target`. */
export const columnGroupRemoveColumn = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnTx(target, (tx) => removeColumnInTx(tx, options));

/** Resizes two adjacent columns inside a column group in `target`. */
export const columnGroupResizeColumns = (
  target: Editor | Transaction,
  options: ResizeColumnsOptions
): boolean => runColumnTx(target, (tx) => resizeColumnsInTx(tx, options));

/** Sets the column count and optional widths of a column group in `target`. */
export const columnGroupSetColumns = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnTx(target, (tx) => setColumnsInTx(tx, options));

/** Toggles a column group around the targeted block or updates its columns in `target`. */
export const columnGroupToggle = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnTx(target, (tx) => toggleGroupInTx(tx, options));

/** Unwraps the targeted column group back into top-level sibling blocks in `target`. */
export const columnGroupUnwrap = (
  target: Editor | Transaction,
  options?: ColumnMutationOptions
): boolean => runColumnTx(target, (tx) => unwrapGroupInTx(tx, options));

/** Inserts a single empty column item beside the targeted column in `target`. */
export const columnItemInsert = (
  target: Editor | Transaction,
  { width = 1 }: { readonly width?: number } = {},
  opts?: { readonly at: NodeKey | Point }
): boolean =>
  runColumnTx(target, (tx) => {
    if (!opts || !validWidth(width)) return false;
    insertBlocks(tx, [createEmptyColumn(width)], opts.at, 'before');
    return true;
  });

/** Expands selection to the active column item, or to the enclosing column group when already full. */
export const columnItemSelectAll = (target: Editor | Transaction): boolean =>
  runColumnTx(target, (tx) => {
    const range = rangeOf(tx.state.selection);
    if (!range) return false;
    const col = findAbove(tx, 'column', range.anchor);
    if (!col) return false;
    const isFull =
      Math.min(range.anchor.pos, range.focus.pos) <= col.start + 1 &&
      Math.max(range.anchor.pos, range.focus.pos) >= col.end - 1;
    const targetBlock = isFull
      ? (findAbove(tx, 'columnGroup', range.anchor) ?? col)
      : col;
    select(tx, span(targetBlock.start, targetBlock.end, targetBlock.root));
    return true;
  });

/** Headless plugin defining individual column nodes inside column groups. */
export const ColumnItemPlugin =
  /*#__PURE__*/
  definePlugin<ColumnPluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          content: 'block+',
          group: '',
          properties: {
            width: {
              kind: 'number',
              validate: (v) => typeof v === 'number' && v > 0,
            },
          },
          type: 'column',
        },
        'column'
      ),
      htmlRule('column', {
        match: { tag: 'div', attributes: { 'data-editor-html-column': true } },
        decode: ({
          element,
          preserve,
        }: {
          element: Element;
          preserve: (...keys: string[]) => void;
        }) => {
          preserve('data-editor-html-column', 'data-editor-html-column-width');
          const width = element.getAttribute('data-editor-html-column-width');
          return width === null ? {} : { width: Number(width) || width };
        },
        encode: ({
          node,
          content,
          preserve,
        }: {
          node: ColumnItemElement;
          content: unknown;
          preserve: (key: string) => void;
        }) => {
          preserve('width');
          return {
            tag: 'div',
            attributes: {
              'data-editor-html-column': '',
              'data-editor-html-column-width': node.width,
            },
            children: content,
          };
        },
      }),
      provide(domElementSpecFacet, {
        renderer: (el) =>
          draw({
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
    options: {},
    requires: [ParagraphPlugin],
  });

/** Headless plugin providing multi-column layout blocks and commands. */
export const ColumnGroupPlugin =
  /*#__PURE__*/
  definePlugin<ColumnPluginOptions>({
    build: ({ options }) => [
      nodeSchema({ content: 'column+', type: 'columnGroup' }, 'columnGroup'),
      htmlRule('columnGroup', {
        match: {
          tag: 'div',
          attributes: { 'data-editor-html-column-group': true },
        },
        decode: ({ preserve }: { preserve: (key: string) => void }) => {
          preserve('data-editor-html-column-group');
          return {};
        },
        encode: ({ content }: { content: unknown }) => ({
          tag: 'div',
          attributes: { 'data-editor-html-column-group': '' },
          children: content,
        }),
      }),
      provide(domElementSpecFacet, {
        renderer: () =>
          draw({ attrs: { 'data-column-group': 'true' }, tag: 'div' }),
        type: 'columnGroup',
      }),
      provide(renderStaticFacet, {
        options,
        render: (_n, html) => `<div data-column-group="true">${html}</div>`,
        type: 'columnGroup',
      }),
      override(InsertSlice, ({ input, next, tx }) => {
        if (!input.value.children.some(containsGroup)) return next();
        const range = rangeOf(tx.state.selection);
        const inCol = Boolean(range && findAbove(tx, 'column', range.anchor));
        return next({
          ...input,
          value: {
            ...input.value,
            children: flattenNestedGroups(input.value.children, inCol),
          },
        });
      }),
      override(Delete, ({ input, next, tx }) => {
        if (!input.backward) return next();
        const range = rangeOf(tx.state.selection);
        if (!range || !isCollapsed(range)) return next();
        const block = blockOf(tx, range.focus);
        if (!block || range.focus.pos !== block.start) return next();
        const col = findAbove(tx, 'column', range.focus);
        if (
          !col ||
          col.node.children.length !== 1 ||
          block.node.type !== 'paragraph' ||
          block.node.listType ||
          block.node.indent ||
          textOf(tx, block.key).length > 0
        ) {
          return next();
        }
        return removeColumnInTx(tx, { at: col.key });
      }),
    ],
    key: 'columnGroup',
    options: {},
    requires: [ColumnItemPlugin],
  });
