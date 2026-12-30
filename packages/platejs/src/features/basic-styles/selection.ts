import {
  allBlocks,
  type Block,
  blockOf,
  blocksIn,
  byId,
  covered,
  type Editor,
  elementOf,
  type ElementNode,
  isCollapsed,
  type Json,
  marksAt,
  type NodeKey,
  rangeOf,
  runsIn,
  selectionOf,
  setMark,
  setProps,
  type Span,
  toggleMark,
  type Transaction,
} from '../../core';
import {
  isTransactionTarget,
  resolveEditorFromTarget,
} from '../basic/block-utils';

export function isBlockWritable(block: Block, editor: Editor): boolean {
  if (block.node.locked) return false;
  const spec = editor.state.schema.nodes[block.node.type];
  if (spec?.void) return false;
  return true;
}

export function applySelectionMarks(
  target: Editor | Transaction,
  patch: Readonly<Record<string, Json | undefined>>
): boolean {
  const apply = (tx: Transaction): boolean => {
    if (!tx.state.selection) return false;
    for (const [key, raw] of Object.entries(patch)) {
      setMark(tx, key, raw === undefined ? null : raw);
    }
    return true;
  };
  if (isTransactionTarget(target)) return apply(target);
  if (!selectionOf(target)) return false;
  let ok = false;
  return (
    target.update((tx) => {
      ok = apply(tx);
    }) !== null && ok
  );
}

export function applySelectionMarkValue(
  target: Editor | Transaction,
  key: string,
  value: Json | undefined
): boolean {
  return applySelectionMarks(target, { [key]: value });
}

export type BlockStyleTarget = {
  readonly at?: NodeKey | Span | { readonly id: string };
  readonly match?: (node: ElementNode, key: NodeKey) => boolean;
};

function resolveTargetBlocks(
  reader: Editor | Transaction,
  opts?: BlockStyleTarget
): readonly Block[] {
  const at = opts?.at;
  if (typeof at === 'string') {
    const b = elementOf(reader, at);
    return b ? [b] : [];
  }
  if (at && 'id' in at) {
    const key = byId(reader, at.id);
    const b = key ? elementOf(reader, key) : null;
    return b ? [b] : [];
  }
  if (at && 'anchor' in at) {
    return blocksIn(reader, at);
  }
  const selected = blocksIn(reader);
  if (selected.length > 0) return selected;
  const first = allBlocks(reader)[0];
  return first ? [first] : [];
}

export function setBlockProps(
  target: Editor | Transaction,
  props:
    | Readonly<Record<string, Json | undefined>>
    | ((block: ElementNode) => Readonly<Record<string, Json | undefined>>),
  opts?: BlockStyleTarget
): boolean {
  const apply = (tx: Transaction, editor: Editor): boolean => {
    const blocks = resolveTargetBlocks(tx, opts);
    if (!blocks.length) return false;
    let changed = false;
    for (const block of blocks) {
      if (!isBlockWritable(block, editor)) continue;
      if (opts?.match && !opts.match(block.node, block.key)) continue;
      const raw = typeof props === 'function' ? props(block.node) : props;
      const normalized: Record<string, Json> = {};
      for (const [k, v] of Object.entries(raw)) {
        normalized[k] = v === undefined ? null : v;
      }
      setProps(tx, block.key, normalized);
      changed = true;
    }
    return changed;
  };
  if (isTransactionTarget(target)) {
    return apply(target, resolveEditorFromTarget(target));
  }
  let ok = false;
  return (
    target.update((tx) => {
      ok = apply(tx, target);
    }) !== null && ok
  );
}

export const toggleMarkOnSelection = (
  target: Editor | Transaction,
  key: string
): boolean => {
  if (isTransactionTarget(target)) {
    if (!target.state.selection) return false;
    toggleMark(target, key, true);
    return true;
  }
  if (!selectionOf(target)) return false;
  return (
    target.update((tx) => {
      toggleMark(tx, key, true);
    }) !== null
  );
};

export function readSelectionMarkValue(
  editor: Editor,
  key: string
): Json | undefined {
  const { state } = editor;
  const sel = state.selection;
  if (!sel) return undefined;
  const range = rangeOf(sel);
  if (range && isCollapsed(range)) {
    if (key in state.storedMarks) {
      const stored = state.storedMarks[key];
      return stored === null ? undefined : stored;
    }
    const marks = marksAt(state, range.anchor);
    const val = marks[key];
    return val === null ? undefined : val;
  }
  for (const r of covered(state)) {
    for (const run of runsIn(state.doc, r)) {
      if (run.text.length === 0) continue;
      const val = run.marks[key];
      return val === null ? undefined : val;
    }
  }
  return undefined;
}

export function readSelectionBlockValue<T = unknown>(
  editor: Editor,
  key: string
): T | undefined {
  const block = blockOf(editor) ?? allBlocks(editor)[0];
  return block?.node[key] as T | undefined;
}
