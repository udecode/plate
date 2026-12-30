import {
  type Block,
  blockOf,
  blocksIn,
  byId,
  chainAt,
  contributionFacet,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  ends,
  facet,
  findAbove,
  getPluginViewStore,
  insertBlocks,
  isElementNode,
  isInline,
  type Json,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  replace,
  select,
  selectionOf,
  span,
  type Span,
  type StateStore,
  type Transaction,
  type ViewScope,
} from '../../core';

/** Heading level from 1 to 6 used by toggle heading summaries. */
export type DetailsHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** Element node representing the summary header of a details block. */
export interface DetailsSummaryElement extends ElementNode {
  readonly id?: string;
  readonly level?: DetailsHeadingLevel;
  readonly type: 'summary';
}

/** Element node representing a collapsible details toggle container. */
export interface DetailsElement extends ElementNode {
  readonly id?: string;
  readonly open?: boolean;
  readonly type: 'details';
}

/** Options specifying the target location and root for details transforms. */
export interface DetailsTargetOptions {
  readonly at?: NodeKey | Point | Span;
  readonly root?: string;
}

/** Configuration options for the details and summary plugins. */
export interface DetailsPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

/** Per-view state tracking which details block keys are currently open. */
export type BaseDetailsViewState = {
  openKeys: Set<NodeKey | string>;
};

const NON_TEXT_BLOCK_TYPES = new Set([
  'blockquote',
  'callout',
  'codeBlock',
  'code_block',
  'code-block',
  'column',
  'columnGroup',
  'column_group',
  'details',
  'summary',
  'table',
  'table-cell',
  'table-header',
  'table-row',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'td',
  'th',
  'tr',
]);

const NON_WRAPPABLE_TYPES = new Set([
  'column',
  'summary',
  'table-cell',
  'table-header',
  'table-row',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'td',
  'th',
  'tr',
]);

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

function isSummaryHeadingLevel(value: unknown): value is DetailsHeadingLevel {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 6
  );
}

function readHeadingLevel(node: ElementNode): DetailsHeadingLevel | undefined {
  if (node.type === 'heading' && isSummaryHeadingLevel(node.level)) {
    return node.level;
  }
  const match = /^h([1-6])$/.exec(node.type);
  if (match) {
    const level = Number(match[1]);
    if (isSummaryHeadingLevel(level)) return level;
  }
  return undefined;
}

function hasCanonicalHeading(editor: Editor): boolean {
  return facet(editor, contributionFacet).some(
    (item) => item.id === 'heading.canonical'
  );
}

function buildReleasedTitle(
  editor: Editor,
  title: ElementNode,
  container?: ElementNode
): ElementNode {
  const rest: Record<string, Json> = {};
  for (const [k, v] of Object.entries(title)) {
    if (k === 'type' || k === 'children' || k === 'level') continue;
    if (v !== undefined) rest[k] = v;
  }
  if (typeof container?.indent === 'number') {
    rest.indent = container.indent;
  }
  const isList =
    title.listType !== undefined ||
    title.listStyleType !== undefined ||
    title.type === 'list';
  const level =
    !isList && isSummaryHeadingLevel(title.level) ? title.level : undefined;
  if (level !== undefined && hasCanonicalHeading(editor)) {
    return {
      ...rest,
      children: title.children,
      level,
      type: 'heading',
    };
  }
  return {
    ...rest,
    children: title.children,
    type: 'paragraph',
  };
}

function getDetailsViewStore(
  view: Editor | ViewScope
): StateStore<BaseDetailsViewState> {
  return getPluginViewStore(
    view,
    'details'
  ) as unknown as StateStore<BaseDetailsViewState>;
}

function getOpenKeysSet(
  store: StateStore<BaseDetailsViewState>
): Set<NodeKey | string> {
  const raw = store.get('openKeys');
  return raw instanceof Set ? raw : new Set<NodeKey | string>();
}

function hasOpenKey(
  openKeys: ReadonlySet<NodeKey | string>,
  key: NodeKey | string | null | undefined
): boolean {
  if (key === null || key === undefined) return false;
  if (openKeys.has(key)) return true;
  const keyStr = String(key);
  if (openKeys.has(keyStr)) return true;
  for (const existing of openKeys) {
    if (String(existing) === keyStr) return true;
  }
  return false;
}

function applyOpenKeys(
  store: StateStore<BaseDetailsViewState>,
  keys: Iterable<NodeKey | string>,
  open: boolean
): boolean {
  const list = [...keys];
  if (list.length === 0) return false;
  const current = getOpenKeysSet(store);
  let changed = false;
  for (const key of list) {
    if (hasOpenKey(current, key) !== open) {
      changed = true;
      break;
    }
  }
  if (!changed) return false;
  const next = new Set(current);
  for (const key of list) {
    if (open) {
      next.add(key);
      next.add(String(key));
    } else {
      const keyStr = String(key);
      next.delete(key);
      next.delete(keyStr);
      for (const existing of [...next]) {
        if (String(existing) === keyStr) next.delete(existing);
      }
    }
  }
  store.set('openKeys', next);
  return true;
}

function resolveDetailsBlock(
  editor: Editor,
  key: NodeKey | string
): Block | null {
  const direct = elementOf(editor, key as NodeKey);
  if (direct) return direct;
  const resolved = byId(editor, String(key));
  return resolved ? elementOf(editor, resolved) : null;
}

function editorFromView(view: Editor | ViewScope): Editor {
  return 'editor' in view ? view.editor : view;
}

/** Returns whether the details block identified by `key` is currently open in `view`. */
export function detailsIsOpen(
  view: Editor | ViewScope,
  key: NodeKey | string
): boolean {
  const editor = editorFromView(view);
  const openKeys = getOpenKeysSet(getDetailsViewStore(view));
  if (hasOpenKey(openKeys, key)) return true;
  const block = resolveDetailsBlock(editor, key);
  if (!block) return false;
  if (hasOpenKey(openKeys, block.key)) return true;
  if (
    typeof block.node.id === 'string' &&
    hasOpenKey(openKeys, block.node.id)
  ) {
    return true;
  }
  return block.node.open === true;
}

/** Sets the open state of the details block identified by `key` in `view`. */
export function detailsSetOpen(
  view: Editor | ViewScope,
  key: NodeKey | string,
  open: boolean
): void {
  const editor = editorFromView(view);
  const store = getDetailsViewStore(view);
  const block = resolveDetailsBlock(editor, key);
  const keysToUpdate: Array<NodeKey | string> = [key];
  if (block) {
    keysToUpdate.push(block.key);
    if (typeof block.node.id === 'string') keysToUpdate.push(block.node.id);
  }
  applyOpenKeys(store, keysToUpdate, open);

  if (!open && !editor.readOnly && block && block.node.type === 'details') {
    const sel = rangeOf(selectionOf(editor));
    if (sel && sel.anchor.root === block.root) {
      const summary = firstSummaryChild(editor, block);
      const { from, to } = ends(sel);
      if (
        summary &&
        to > summary.end + 1 &&
        from >= block.start &&
        to <= block.end
      ) {
        editor.update(
          (tx) => {
            select(tx, point(summary.end, block.root));
          },
          { save: false }
        );
      }
    }
  }
}

/** Toggles the open state of the details block identified by `key` in `view`. */
export function detailsToggleOpen(
  view: Editor | ViewScope,
  key: NodeKey | string
): boolean {
  const willOpen = !detailsIsOpen(view, key);
  detailsSetOpen(view, key, willOpen);
  return willOpen;
}

/** Opens all closed ancestor details blocks enclosing `target` in `view`. */
export function detailsReveal(
  view: Editor | ViewScope,
  target: NodeKey | Point | Span | string
): boolean {
  const editor = editorFromView(view);
  const points: Point[] = [];
  if (typeof target === 'string') {
    const block = resolveDetailsBlock(editor, target);
    if (block) points.push(point(block.start, block.root));
  } else if ('anchor' in target && 'focus' in target) {
    points.push(target.anchor, target.focus);
  } else if ('pos' in target) {
    points.push(target);
  }

  const closedKeys: Array<NodeKey | string> = [];
  for (const pt of points) {
    const chain = chainAt(editor, pt);
    for (let i = 0; i < chain.length; i += 1) {
      const entry = chain[i];
      if (entry.node.type !== 'details') continue;
      const nextChild = chain[i + 1];
      if (nextChild && nextChild.node.type === 'summary') continue;
      if (!detailsIsOpen(view, entry.key)) {
        closedKeys.push(entry.key);
        if (typeof entry.node.id === 'string') closedKeys.push(entry.node.id);
      }
    }
  }

  if (closedKeys.length === 0) return false;
  return applyOpenKeys(getDetailsViewStore(view), closedKeys, true);
}

/** Returns the summary child block of `detailsBlock`, if present. */
export function firstSummaryChild(
  target: Editor | Transaction,
  detailsBlock: Block
): Block | null {
  const state = isTx(target) ? target.state : target.state;
  const { start } = detailsBlock;
  for (const [key, at, node] of state.doc.nodes(
    span(start, Math.min(detailsBlock.end, start + 1), detailsBlock.root)
  )) {
    if (at.pos === start && isElementNode(node) && node.type === 'summary') {
      return elementOf(state, key);
    }
  }
  return null;
}

/** Returns the direct child blocks of `detailsBlock`. */
export function detailsChildBlocks(
  target: Editor | Transaction,
  detailsBlock: Block
): Block[] {
  const state = isTx(target) ? target.state : target.state;
  const children: Block[] = [];
  let pos = detailsBlock.start;
  while (pos < detailsBlock.end) {
    let found: Block | null = null;
    for (const [key, at, node] of state.doc.nodes(
      span(pos, Math.min(detailsBlock.end, pos + 1), detailsBlock.root)
    )) {
      if (at.pos === pos && isElementNode(node) && key !== detailsBlock.key) {
        found = elementOf(state, key);
        if (found) break;
      }
    }
    if (!found) break;
    children.push(found);
    pos = found.end + 1;
  }
  return children;
}

export function unwrapDetailsBlockInTx(
  tx: Transaction,
  detailsBlock: Block
): boolean {
  const editor = editorOf(tx);
  const { children } = detailsBlock.node;
  if (children.length === 0) return false;
  const first = children[0];
  const releasedFirst: NodeJSON =
    isElementNode(first) && first.type === 'summary'
      ? buildReleasedTitle(editor, first, detailsBlock.node)
      : first;
  const replacement: NodeJSON[] = [releasedFirst, ...children.slice(1)];
  replace(
    tx,
    detailsBlock.at,
    detailsBlock.end + 1,
    detailsBlock.root,
    replacement
  );
  select(tx, point(detailsBlock.at + 1, detailsBlock.root));
  return true;
}

function resolveTargetRange(
  tx: Transaction,
  opts?: DetailsTargetOptions
): Span | null {
  const at = opts?.at;
  if (typeof at === 'string') {
    const el = elementOf(tx, at);
    return el ? span(el.at, el.end + 1, el.root) : null;
  }
  if (at && typeof at === 'object') {
    if ('anchor' in at && 'focus' in at) return at;
    if ('pos' in at) return span(at.pos, at.pos, at.root);
  }
  const sel = rangeOf(selectionOf(tx));
  if (sel) return sel;
  const blk = blockOf(tx);
  return blk ? span(blk.at, blk.end + 1, blk.root) : null;
}

function isTextBlockForSummary(tx: Transaction, node: ElementNode): boolean {
  if (
    NON_TEXT_BLOCK_TYPES.has(node.type) ||
    tx.state.schema.nodes[node.type]?.void
  ) {
    return false;
  }
  return node.children.every((child) => isInline(tx.state, child));
}

function resolveTargetBlocks(
  tx: Transaction,
  opts?: DetailsTargetOptions
): Block[] {
  const targetRange =
    opts?.at !== undefined ? resolveTargetRange(tx, opts) : null;
  if (targetRange) return [...blocksIn(tx, targetRange)];
  const sel = selectionOf(tx);
  if (sel?.kind === 'node') {
    const selected: Block[] = [];
    for (const key of sel.keys) {
      const blk = elementOf(tx, key);
      if (blk) selected.push(blk);
    }
    return selected;
  }
  return [...blocksIn(tx)];
}

function unwrapDetailsInTx(
  tx: Transaction,
  opts?: DetailsTargetOptions
): boolean {
  const targets = resolveTargetBlocks(tx, opts);
  const detailsMap = new Map<NodeKey, Block>();
  for (const blk of targets) {
    if (blk.node.type === 'details') {
      detailsMap.set(blk.key, blk);
      continue;
    }
    const anc = findAbove(tx, 'details', point(blk.start, blk.root));
    if (anc) detailsMap.set(anc.key, anc);
  }
  if (detailsMap.size === 0) return false;
  const ordered = [...detailsMap.values()].sort((a, b) => b.at - a.at);
  let changed = false;
  for (const det of ordered) {
    const live = elementOf(tx, det.key);
    if (live && unwrapDetailsBlockInTx(tx, live)) changed = true;
  }
  return changed;
}

function wrapDetailsInTx(
  tx: Transaction,
  opts?: DetailsTargetOptions
): boolean {
  const editor = editorOf(tx);
  const blocks = resolveTargetBlocks(tx, opts);
  if (blocks.length === 0) return false;

  const firstParent = chainAt(tx, point(blocks[0].at, blocks[0].root)).at(
    -1
  )?.key;
  for (const blk of blocks) {
    if (NON_WRAPPABLE_TYPES.has(blk.node.type)) return false;
    if (blk.root !== blocks[0].root) return false;
    if (chainAt(tx, point(blk.at, blk.root)).at(-1)?.key !== firstParent) {
      return false;
    }
  }
  const ordered = [...blocks].sort((a, b) => a.at - b.at);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i - 1].end + 1 !== ordered[i].at) return false;
  }

  const first = ordered[0];
  const last = ordered.at(-1) ?? first;
  const firstIsText = isTextBlockForSummary(tx, first.node);
  const headingLevel =
    firstIsText && hasCanonicalHeading(editor)
      ? readHeadingLevel(first.node)
      : undefined;

  const summary: DetailsSummaryElement = firstIsText
    ? {
        children: first.node.children,
        ...(headingLevel !== undefined ? { level: headingLevel } : {}),
        type: 'summary',
      }
    : {
        children: [],
        type: 'summary',
      };

  const body: NodeJSON[] = firstIsText
    ? ordered.length === 1
      ? [{ children: [], type: 'paragraph' }]
      : ordered.slice(1).map((b) => b.node)
    : ordered.map((b) => b.node);

  const detailsNode: DetailsElement = {
    children: [summary, ...body],
    type: 'details',
  };

  replace(tx, first.at, last.end + 1, first.root, [detailsNode], 'precise');
  select(tx, point(first.at + 2, first.root));
  const created = findAbove(tx, 'details', point(first.at + 2, first.root));
  if (created) {
    applyOpenKeys(getDetailsViewStore(editor), [created.key], true);
  }
  return true;
}

function insertOrUpsertDetailsInTx(
  tx: Transaction,
  mode: 'insert' | 'upsert',
  properties?: Readonly<Record<string, Json>>,
  options?: Readonly<{ at?: NodeKey | Point; root?: string; select?: boolean }>
): boolean {
  const root =
    options?.root && options.root !== 'main' ? options.root : undefined;
  const { open: openProp, ...restProps } = (properties ?? {}) as Readonly<
    Record<string, Json>
  > & { readonly open?: Json };
  const detailsNode: DetailsElement = {
    ...restProps,
    children: [
      { children: [], type: 'summary' },
      { children: [], type: 'paragraph' },
    ],
    type: 'details',
  };

  let insertedAt = 0;
  if (options?.at !== undefined) {
    if (typeof options.at === 'string') {
      const target = elementOf(tx, options.at);
      if (!target) return false;
      insertedAt = target.end + 1;
      insertBlocks(tx, [detailsNode], target.key, 'after');
    } else {
      insertedAt = options.at.pos;
      insertBlocks(tx, [detailsNode], options.at);
    }
  } else {
    const current = blockOf(tx);
    if (
      mode === 'upsert' &&
      current &&
      current.start === current.end &&
      !tx.state.schema.nodes[current.node.type]?.void
    ) {
      insertedAt = current.at;
      replace(tx, current.at, current.end + 1, current.root, [detailsNode]);
    } else if (current) {
      insertedAt = current.end + 1;
      insertBlocks(tx, [detailsNode], current.key, 'after');
    } else {
      insertedAt = tx.state.doc.size(root);
      replace(tx, insertedAt, insertedAt, root, [detailsNode]);
    }
  }

  const editor = editorOf(tx);
  const created = findAbove(tx, 'details', point(insertedAt + 2, root));
  if (created && openProp !== false) {
    applyOpenKeys(getDetailsViewStore(editor), [created.key], true);
  }
  if (options?.select) {
    select(tx, point(insertedAt + 2, root));
  }
  return true;
}

function toggleDetailsInTx(
  tx: Transaction,
  opts?: DetailsTargetOptions
): boolean {
  const blocks = resolveTargetBlocks(tx, opts);
  if (blocks.length === 0) return false;
  const allInDetails = blocks.every(
    (blk) =>
      blk.node.type === 'details' ||
      findAbove(tx, 'details', point(blk.start, blk.root)) !== null
  );
  return allInDetails ? unwrapDetailsInTx(tx, opts) : wrapDetailsInTx(tx, opts);
}

function runDetailsTxOp(
  target: Editor | Transaction,
  op: (tx: Transaction) => boolean
): boolean {
  if (isTx(target)) return op(target);
  const res = target.updateResult((tx) => op(tx));
  return res.status !== 'refused' && res.value;
}

/** Inserts a new details block in `target`. */
export const detailsInsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, Json>>,
  options?: Readonly<{ at?: NodeKey | Point; root?: string; select?: boolean }>
): boolean =>
  runDetailsTxOp(target, (tx) =>
    insertOrUpsertDetailsInTx(tx, 'insert', properties, options)
  );

/** Inserts a details block, replacing an empty block when applicable, in `target`. */
export const detailsUpsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, Json>>,
  options?: Readonly<{ at?: NodeKey | Point; root?: string; select?: boolean }>
): boolean =>
  runDetailsTxOp(target, (tx) =>
    insertOrUpsertDetailsInTx(tx, 'upsert', properties, options)
  );

/** Toggles wrapping or unwrapping details blocks for the selection or target in `target`. */
export const detailsToggle = (
  target: Editor | Transaction,
  opts?: DetailsTargetOptions
): boolean => runDetailsTxOp(target, (tx) => toggleDetailsInTx(tx, opts));

/** Unwraps the targeted details blocks back into sibling blocks in `target`. */
export const detailsUnwrap = (
  target: Editor | Transaction,
  opts?: DetailsTargetOptions
): boolean => runDetailsTxOp(target, (tx) => unwrapDetailsInTx(tx, opts));

/** Wraps the targeted blocks in a new details block in `target`. */
export const detailsWrap = (
  target: Editor | Transaction,
  opts?: DetailsTargetOptions
): boolean => runDetailsTxOp(target, (tx) => wrapDetailsInTx(tx, opts));
