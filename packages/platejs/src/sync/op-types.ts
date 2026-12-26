import { cloneValue } from '../core/clone';

export type NodeId = string & { readonly __nodeId: unique symbol };
export type Revision = number;
export type Attrs = Readonly<Record<string, unknown>>;
export type Marks = Readonly<Record<string, unknown>>;

export type Gap = Readonly<{
  readonly after: NodeId | null;
  readonly parent: NodeId;
}>;

type InlineText = Readonly<{
  readonly kind: 'text';
  readonly marks?: Marks;
  readonly text: string;
}>;

type InlineAtom = Readonly<{
  readonly attrs?: Attrs;
  readonly id?: NodeId;
  readonly kind: 'atom';
  readonly marks?: Marks;
  readonly type: string;
}>;

export type Inline = InlineAtom | InlineText;

export type MarkOp = Readonly<{
  readonly from: number;
  readonly key: string;
  readonly to: number;
  readonly value: unknown;
}>;

/**
 * CodeMirror-style sections over one text block plus optional mark range ops.
 * Inline atoms count as 1 UTF-16 unit.
 *
 * `sections` is a flat array of `(lenA, lenB)` pairs:
 * - `lenB === -1`: retain `lenA` units unchanged.
 * - `lenB >= 0`: replace `lenA` units with `inserted[slot]` (total length `lenB`).
 * `marks` are applied in post-section coordinates.
 */
export type TextChange = Readonly<{
  readonly inserted: ReadonlyArray<readonly Inline[]>;
  readonly marks?: readonly MarkOp[];
  readonly sections: readonly number[];
}>;

export type BaseOrdinalRun = Readonly<{
  readonly base: number;
  readonly len: number;
  readonly start: number;
}>;

export type OpTextNode = Readonly<{
  readonly attrs?: Attrs;
  readonly content: readonly Inline[];
  readonly id?: NodeId;
  readonly kind: 'text';
  readonly type: string;
}>;

export type OpContainerNode = Readonly<{
  readonly attrs?: Attrs;
  readonly basePrefix?: string;
  readonly children: readonly OpNode[];
  readonly id?: NodeId;
  readonly kind: 'container';
  readonly runs?: readonly BaseOrdinalRun[];
  readonly type: string;
}>;

export type OpNode = OpContainerNode | OpTextNode;

export type OpDoc = Readonly<{
  readonly baseRev: Revision;
  readonly root: OpContainerNode;
  readonly rootId: NodeId;
}>;

export type OpPoint = Readonly<{
  readonly id: NodeId;
  readonly offset: number;
}>;

type OpEffect = Readonly<{
  readonly label?: string;
  readonly type: string;
  readonly value: unknown;
}>;

export type Op =
  | Readonly<{
      readonly change: TextChange;
      readonly id: NodeId;
      readonly type: 'text';
    }>
  | Readonly<{
      readonly id: NodeId;
      readonly set: Attrs;
      readonly type: 'attrs';
      readonly was: Attrs;
    }>
  | Readonly<{
      readonly nodes: readonly OpNode[];
      readonly to: Gap;
      readonly type: 'insert';
    }>
  | Readonly<{
      readonly id: NodeId;
      readonly type: 'remove';
      readonly was: Readonly<{ readonly gap: Gap; readonly node: OpNode }>;
    }>
  | Readonly<{
      readonly from: Gap;
      readonly id: NodeId;
      readonly to: Gap;
      readonly type: 'move';
    }>
  | Readonly<{
      readonly at: number;
      readonly attrs: Attrs;
      readonly id: NodeId;
      readonly newId: NodeId;
      readonly type: 'split';
    }>
  | Readonly<{
      readonly at: number;
      readonly id: NodeId;
      readonly source: NodeId;
      readonly type: 'join';
    }>;

export type ChangeSet = Readonly<{
  readonly base: Revision;
  readonly effects: readonly OpEffect[];
  readonly ops: readonly Op[];
}>;

export const ROOT_NODE_ID = 'root' as NodeId;

export function asNodeId(value: string): NodeId {
  return value as NodeId;
}

export const OP_RULE_NAMES: Readonly<Record<number, string>> = {
  1: 'gap-after-remove',
  2: 'gap-after-move',
  3: 'gap-after-join-source',
  4: 'gap-after-split',
  5: 'gap-same-insert-tie',
  6: 'gap-same-move-tie',
  7: 'text-same-pos-insert-tie',
  8: 'text-over-split',
  9: 'text-source-over-join',
  10: 'attrs-same-key-tie',
  11: 'attrs-over-split',
  12: 'attrs-source-over-join',
  13: 'remove-escaped-moved-descendant',
  14: 'remove-rescue-moved-in-node',
  15: 'remove-over-split',
  16: 'remove-source-over-join',
  17: 'remove-target-over-join',
  18: 'move-same-node-tie',
  19: 'move-cycle-resolution',
  20: 'move-source-over-join',
  21: 'split-over-text',
  22: 'split-over-split',
  23: 'split-source-over-join',
  24: 'text-insert-inside-delete',
  25: 'move-over-split',
  26: 'join-target-over-split',
  27: 'join-source-chain',
  28: 'split-over-attrs',
  29: 'text-target-over-join',
  30: 'join-same-target-order',
  31: 'mark-same-key-tie',
  32: 'mark-peritext-expanding-boundary',
  33: 'mark-over-split',
  34: 'mark-over-join-skip-source',
  35: 'join-same-pair-offset-tie',
  36: 'insert-duplicate-id-resurrection',
};

let disabledRuleId = -1;
let trackedHits: Set<number> | null = null;

export function ruleOn(id: number): boolean {
  trackedHits?.add(id);
  return id !== disabledRuleId;
}

/** Runs `fn` with a single numbered transform rule disabled (for formal mutation testing). */
export function runWithDisabledOpRule<T>(
  ruleId: number | null,
  fn: () => T
): T {
  const prev = disabledRuleId;
  disabledRuleId = ruleId ?? -1;
  try {
    return fn();
  } finally {
    disabledRuleId = prev;
  }
}

/** Runs `fn` while recording all exercised rule IDs (for formal coverage proof). */
export function trackOpRuleHits<T>(fn: () => T): {
  readonly hits: ReadonlySet<number>;
  readonly result: T;
} {
  const prev = trackedHits;
  const hits = new Set<number>();
  trackedHits = hits;
  try {
    const result = fn();
    return { hits, result };
  } finally {
    trackedHits = prev;
  }
}

export function normalizeMarks(marks: Marks | undefined): Marks | undefined {
  if (!marks) return undefined;
  const keys = Object.keys(marks)
    .filter((k) => marks[k] !== undefined)
    .sort();
  if (keys.length === 0) return undefined;
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = cloneValue(marks[k]);
  return out;
}

export function normalizeAttrs(attrs: Attrs | undefined): Attrs | undefined {
  return normalizeMarks(attrs);
}
