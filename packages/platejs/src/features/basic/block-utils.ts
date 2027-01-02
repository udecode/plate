import {
  type Block,
  blockOf,
  blocksIn,
  caretInto,
  contributionFacet,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  facet,
  insertBlocks,
  isElementNode,
  isTextblock,
  type NodeKey,
  type Point,
  point,
  replace,
  select,
  type Span,
  textOf,
  type Transaction,
} from '../../core';

export const isTransactionTarget = (
  target: Editor | Transaction
): target is Transaction => 'step' in target && 'start' in target;

export const resolveEditorFromTarget = (
  target: Editor | Transaction
): Editor => (isTransactionTarget(target) ? editorOf(target) : target);

export function runBlockUpdate(
  target: Editor | Transaction,
  run: (tx: Transaction, editor: Editor) => boolean
): boolean {
  if (isTransactionTarget(target)) {
    return run(target, editorOf(target));
  }
  let ok = false;
  return (
    target.update((tx) => {
      ok = run(tx, target);
    }) !== null && ok
  );
}

export interface BlockUpsertOptions {
  readonly after?: NodeKey | Point;
  readonly at?: NodeKey | Point;
  readonly before?: NodeKey | Point;
  readonly replaceEmpty?: boolean;
  readonly reuse?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

function selectInsertedBlock(
  tx: Transaction,
  pos: number,
  root: string | undefined,
  node: ElementNode
): void {
  const isVoid = !!tx.state.schema.nodes[node.type]?.void;
  if (isVoid) {
    for (const [key, at] of tx.state.doc.nodes({
      anchor: point(pos, root),
      focus: point(pos + 1, root),
    })) {
      if (at.pos === pos) {
        select(tx, { kind: 'node', keys: [key] });
        return;
      }
    }
    return;
  }
  if (!caretInto(tx, pos + 1, root, 1)) {
    select(tx, point(pos + 1, root));
  }
}

export function upsertBlockInTx(
  tx: Transaction,
  node: ElementNode,
  opts?: BlockUpsertOptions
): boolean {
  const shouldSelect = opts?.select !== false;
  if (opts?.at !== undefined) {
    if (typeof opts.at === 'string') {
      const target = elementOf(tx, opts.at);
      if (!target) return false;
      replace(tx, target.at, target.end + 1, target.root, [node]);
      if (shouldSelect) selectInsertedBlock(tx, target.at, target.root, node);
      return true;
    }
    const { pos, root } = opts.at;
    replace(tx, pos, pos, root, [node]);
    if (shouldSelect) selectInsertedBlock(tx, pos, root, node);
    return true;
  }
  if (opts?.before !== undefined) {
    const pos =
      typeof opts.before === 'string'
        ? elementOf(tx, opts.before)?.at
        : opts.before.pos;
    const root =
      typeof opts.before === 'string'
        ? elementOf(tx, opts.before)?.root
        : opts.before.root;
    if (pos === undefined) return false;
    insertBlocks(tx, [node], opts.before, 'before');
    if (shouldSelect) selectInsertedBlock(tx, pos, root, node);
    return true;
  }
  if (opts?.after !== undefined) {
    const pos =
      typeof opts.after === 'string'
        ? elementOf(tx, opts.after)?.end
        : opts.after.pos;
    const root =
      typeof opts.after === 'string'
        ? elementOf(tx, opts.after)?.root
        : opts.after.root;
    if (pos === undefined) return false;
    insertBlocks(tx, [node], opts.after, 'after');
    if (shouldSelect) {
      selectInsertedBlock(
        tx,
        typeof opts.after === 'string' ? pos + 1 : pos,
        root,
        node
      );
    }
    return true;
  }

  const cur = blockOf(tx);
  const root = cur?.root ?? opts?.root;
  const isCurEmpty =
    cur !== null &&
    isElementNode(cur.node) &&
    isTextblock(tx.state, cur.node.type) &&
    textOf(tx, cur.key).length === 0;
  const replaceEmpty = opts?.replaceEmpty ?? true;
  if (
    cur &&
    isCurEmpty &&
    replaceEmpty &&
    (cur.node.type === 'paragraph' || opts?.reuse)
  ) {
    replace(tx, cur.at, cur.end + 1, cur.root, [node]);
    if (shouldSelect) selectInsertedBlock(tx, cur.at, cur.root, node);
    return true;
  }
  let anchorBlock = cur;
  if (anchorBlock) {
    for (const entry of facet(tx.state, contributionFacet)) {
      if (
        entry.id === 'block.insertAnchor' &&
        typeof entry.value === 'function'
      ) {
        const nextAnchor = (
          entry.value as (t: Transaction, b: Block) => Block | null
        )(tx, anchorBlock);
        if (nextAnchor) anchorBlock = nextAnchor;
      }
    }
  }
  const anchor: NodeKey | Point = anchorBlock
    ? anchorBlock.key
    : point(tx.state.doc.size(root), root);
  const insertPos = anchorBlock ? anchorBlock.end + 1 : tx.state.doc.size(root);
  insertBlocks(tx, [node], anchor, 'after');
  if (shouldSelect) selectInsertedBlock(tx, insertPos, root, node);
  return true;
}

export function selectedBlocks(
  tx: Transaction,
  target?: Span | NodeKey
): readonly Block[] {
  if (typeof target === 'string') {
    const block = elementOf(tx, target);
    return block ? [block] : [];
  }
  return blocksIn(tx, target);
}
