/**
 * Unified 7-op ID-addressed document operation kernel (Wave 0C).
 *
 * Single operation algebra (`text`, `attrs`, `insert`, `remove`, `move`, `split`,
 * `join`) with lazy implicit `(baseRev, ordinal)` IDs for untouched base nodes,
 * CodeMirror-style `TextChange` sections with Peritext marks & 1-unit inline
 * atoms, sparse column-ID tables, and deterministic Eg-walker causal DAG replay.
 */

export type NodeId = string & { readonly __nodeId: unique symbol };
export type Revision = number;
export type Attrs = Readonly<Record<string, unknown>>;
export type Marks = Readonly<Record<string, unknown>>;

export type Gap = Readonly<{
  readonly after: NodeId | null;
  readonly parent: NodeId;
}>;

export type InlineText = Readonly<{
  readonly kind: 'text';
  readonly marks?: Marks;
  readonly text: string;
}>;

export type InlineAtom = Readonly<{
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

export type OpEffect = Readonly<{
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

function ruleOn(id: number): boolean {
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

const BOUNDED_MARK_KEYS = new Set([
  'a',
  'authored',
  'citation',
  'comment',
  'footnote',
  'kbd',
  'link',
  'suggestion',
]);

export type MarkBoundary = 'bounded' | 'expanding';

export function classifyMarkBoundary(key: string): MarkBoundary {
  if (
    BOUNDED_MARK_KEYS.has(key) ||
    key.startsWith('comment_') ||
    key.startsWith('suggestion_')
  ) {
    return 'bounded';
  }
  return 'expanding';
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra);
  const kb = Object.keys(rb);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(rb, k) || !deepEqual(ra[k], rb[k])) return false;
  }
  return true;
}

function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((v) => clonePlain(v)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = clonePlain(v);
  }
  return out as T;
}

export function normalizeMarks(marks: Marks | undefined): Marks | undefined {
  if (!marks) return undefined;
  const keys = Object.keys(marks)
    .filter((k) => marks[k] !== undefined)
    .sort();
  if (keys.length === 0) return undefined;
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = clonePlain(marks[k]);
  return out;
}

export function normalizeAttrs(attrs: Attrs | undefined): Attrs | undefined {
  return normalizeMarks(attrs);
}

function marksEqual(a: Marks | undefined, b: Marks | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return deepEqual(a, b);
}

export function isSurrogateSplit(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  const hi = text.charCodeAt(offset - 1);
  const lo = text.charCodeAt(offset);
  return hi >= 0xd8_00 && hi <= 0xdb_ff && lo >= 0xdc_00 && lo <= 0xdf_ff;
}

export function inlineLength(item: Inline): number {
  return item.kind === 'atom' ? 1 : item.text.length;
}

export function contentLength(content: readonly Inline[]): number {
  let total = 0;
  for (const item of content) total += inlineLength(item);
  return total;
}

export function isValidContentOffset(
  content: readonly Inline[],
  offset: number
): boolean {
  if (!Number.isInteger(offset) || offset < 0) return false;
  let pos = 0;
  for (const item of content) {
    const len = inlineLength(item);
    if (offset < pos + len) {
      if (item.kind === 'atom') return offset === pos;
      return !isSurrogateSplit(item.text, offset - pos);
    }
    pos += len;
    if (offset === pos) return true;
  }
  return offset === pos;
}

export function normalizeInline(items: readonly Inline[]): readonly Inline[] {
  const out: Inline[] = [];
  for (const item of items) {
    const marks = normalizeMarks(item.marks);
    if (item.kind === 'text') {
      if (item.text.length === 0) continue;
      const prev = out.at(-1);
      if (prev && prev.kind === 'text' && marksEqual(prev.marks, marks)) {
        out[out.length - 1] = {
          kind: 'text',
          ...(marks ? { marks } : {}),
          text: prev.text + item.text,
        };
      } else {
        out.push({
          kind: 'text',
          ...(marks ? { marks } : {}),
          text: item.text,
        });
      }
    } else {
      const attrs = normalizeAttrs(item.attrs);
      out.push({
        ...(attrs ? { attrs } : {}),
        ...(item.id !== undefined ? { id: item.id } : {}),
        kind: 'atom',
        ...(marks ? { marks } : {}),
        type: item.type,
      });
    }
  }
  return out;
}

export function sliceContent(
  content: readonly Inline[],
  from: number,
  to: number
): readonly Inline[] {
  if (from > to || from < 0) {
    throw new RangeError(`Invalid slice range [${from}, ${to})`);
  }
  if (from === to) {
    if (!isValidContentOffset(content, from)) {
      throw new RangeError(`Surrogate or out-of-bounds offset ${from}`);
    }
    return [];
  }
  const out: Inline[] = [];
  let pos = 0;
  for (const item of content) {
    const len = inlineLength(item);
    const end = pos + len;
    if (end > from && pos < to) {
      if (item.kind === 'atom') {
        out.push(item);
      } else {
        const localStart = Math.max(0, from - pos);
        const localEnd = Math.min(len, to - pos);
        if (
          isSurrogateSplit(item.text, localStart) ||
          isSurrogateSplit(item.text, localEnd)
        ) {
          throw new RangeError(
            `Cannot split UTF-16 surrogate pair at [${from}, ${to})`
          );
        }
        out.push({
          kind: 'text',
          ...(item.marks ? { marks: item.marks } : {}),
          text: item.text.slice(localStart, localEnd),
        });
      }
    }
    pos = end;
    if (pos >= to) break;
  }
  if (to > pos) {
    throw new RangeError(`Slice end ${to} exceeds content length ${pos}`);
  }
  return normalizeInline(out);
}

function applyMarkToItem(item: Inline, key: string, value: unknown): Inline {
  const nextMarks: Record<string, unknown> = { ...item.marks };
  if (value === undefined) delete nextMarks[key];
  else nextMarks[key] = clonePlain(value);
  const normalized = normalizeMarks(nextMarks);
  if (item.kind === 'text') {
    return {
      kind: 'text',
      ...(normalized ? { marks: normalized } : {}),
      text: item.text,
    };
  }
  return {
    ...(item.attrs ? { attrs: item.attrs } : {}),
    ...(item.id !== undefined ? { id: item.id } : {}),
    kind: 'atom',
    ...(normalized ? { marks: normalized } : {}),
    type: item.type,
  };
}

function applySingleMarkOp(
  content: readonly Inline[],
  op: MarkOp
): readonly Inline[] {
  if (op.from >= op.to) return content;
  const total = contentLength(content);
  if (op.from < 0 || op.to > total) {
    throw new RangeError(
      `Mark range [${op.from}, ${op.to}) out of bounds (len ${total})`
    );
  }
  const out: Inline[] = [];
  let pos = 0;
  for (const item of content) {
    const len = inlineLength(item);
    const end = pos + len;
    if (end <= op.from || pos >= op.to) {
      out.push(item);
    } else if (item.kind === 'atom') {
      out.push(applyMarkToItem(item, op.key, op.value));
    } else {
      const localStart = Math.max(0, op.from - pos);
      const localEnd = Math.min(len, op.to - pos);
      if (
        isSurrogateSplit(item.text, localStart) ||
        isSurrogateSplit(item.text, localEnd)
      ) {
        throw new RangeError(
          `Mark range [${op.from}, ${op.to}) splits UTF-16 surrogate pair`
        );
      }
      if (localStart > 0) {
        out.push({
          kind: 'text',
          ...(item.marks ? { marks: item.marks } : {}),
          text: item.text.slice(0, localStart),
        });
      }
      out.push(
        applyMarkToItem(
          {
            kind: 'text',
            ...(item.marks ? { marks: item.marks } : {}),
            text: item.text.slice(localStart, localEnd),
          },
          op.key,
          op.value
        )
      );
      if (localEnd < len) {
        out.push({
          kind: 'text',
          ...(item.marks ? { marks: item.marks } : {}),
          text: item.text.slice(localEnd),
        });
      }
    }
    pos = end;
  }
  return normalizeInline(out);
}

export function normalizeMarkOps(
  ops: readonly MarkOp[] | undefined
): readonly MarkOp[] | undefined {
  if (!ops || ops.length === 0) return undefined;
  const byKey = new Map<string, MarkOp[]>();
  for (const op of ops) {
    if (op.from >= op.to) continue;
    let list = byKey.get(op.key);
    if (!list) {
      list = [];
      byKey.set(op.key, list);
    }
    list.push(op);
  }
  const out: MarkOp[] = [];
  const keys = [...byKey.keys()].sort();
  for (const key of keys) {
    const keyOps = byKey.get(key) ?? [];
    // Later ops for the same key override earlier ops on overlapping ranges.
    const pts = new Set<number>();
    for (const op of keyOps) {
      pts.add(op.from);
      pts.add(op.to);
    }
    const sorted = [...pts].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const from = sorted[i];
      const to = sorted[i + 1];
      let hit = false;
      let val: unknown;
      for (const op of keyOps) {
        if (op.from <= from && op.to >= to) {
          hit = true;
          val = op.value;
        }
      }
      if (!hit) continue;
      const prev = out.at(-1);
      if (
        prev &&
        prev.key === key &&
        prev.to === from &&
        deepEqual(prev.value, val)
      ) {
        out[out.length - 1] = { from: prev.from, key, to, value: prev.value };
      } else {
        out.push({ from, key, to, value: clonePlain(val) });
      }
    }
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeTextChange(change: TextChange): TextChange {
  const sections: number[] = [];
  const inserted: Array<readonly Inline[]> = [];
  let slot = 0;
  for (let i = 0; i < change.sections.length; i += 2) {
    const lenA = change.sections[i];
    const lenB = change.sections[i + 1];
    if (lenB === -1) {
      if (lenA === 0) continue;
      if (sections.length >= 2 && sections.at(-1) === -1) {
        sections[sections.length - 2] += lenA;
      } else {
        sections.push(lenA, -1);
      }
    } else {
      const items = normalizeInline(change.inserted[slot] ?? []);
      slot += 1;
      const actualLenB = contentLength(items);
      if (actualLenB !== lenB) {
        throw new Error(
          `TextChange section lenB=${lenB} does not match inserted length ${actualLenB}`
        );
      }
      if (lenA === 0 && lenB === 0) continue;
      sections.push(lenA, lenB);
      inserted.push(items);
    }
  }
  const marks = normalizeMarkOps(change.marks);
  return {
    inserted,
    ...(marks ? { marks } : {}),
    sections,
  };
}

export function isIdentityTextChange(change: TextChange): boolean {
  if (change.marks && change.marks.length > 0) return false;
  for (let i = 1; i < change.sections.length; i += 2) {
    if (change.sections[i] !== -1) return false;
  }
  return true;
}

export function textChangeBaseLength(change: TextChange): number {
  let len = 0;
  for (let i = 0; i < change.sections.length; i += 2) {
    len += change.sections[i];
  }
  return len;
}

export function textChangeNewLength(change: TextChange): number {
  let len = 0;
  for (let i = 0; i < change.sections.length; i += 2) {
    const lenA = change.sections[i];
    const lenB = change.sections[i + 1];
    len += lenB === -1 ? lenA : lenB;
  }
  return len;
}

/** Builds a single-range TextChange (replace `[from, to)` with `insert`, plus optional marks). */
export function makeTextChange(
  baseLength: number,
  from: number,
  to: number,
  insert: readonly Inline[],
  marks?: readonly MarkOp[]
): TextChange {
  const sections: number[] = [];
  const inserted: Array<readonly Inline[]> = [];
  if (from > 0) sections.push(from, -1);
  const normIns = normalizeInline(insert);
  const delLen = to - from;
  const insLen = contentLength(normIns);
  if (delLen > 0 || insLen > 0) {
    sections.push(delLen, insLen);
    inserted.push(normIns);
  }
  if (to < baseLength) sections.push(baseLength - to, -1);
  return normalizeTextChange({
    inserted,
    ...(marks ? { marks } : {}),
    sections,
  });
}

/** Builds a mark-only TextChange on a block of length `baseLength`. */
export function makeMarkChange(
  baseLength: number,
  marks: readonly MarkOp[]
): TextChange {
  return normalizeTextChange({
    inserted: [],
    marks,
    sections: baseLength > 0 ? [baseLength, -1] : [],
  });
}

export function applyTextSections(
  content: readonly Inline[],
  change: TextChange
): readonly Inline[] {
  const total = contentLength(content);
  const expected = textChangeBaseLength(change);
  if (total !== expected) {
    throw new Error(
      `TextChange base length mismatch: expected ${expected}, got ${total}`
    );
  }
  const out: Inline[] = [];
  let pos = 0;
  let slot = 0;
  for (let i = 0; i < change.sections.length; i += 2) {
    const lenA = change.sections[i];
    const lenB = change.sections[i + 1];
    if (lenB === -1) {
      if (lenA > 0) out.push(...sliceContent(content, pos, pos + lenA));
    } else {
      if (lenA > 0) {
        sliceContent(content, pos, pos + lenA);
      } else if (!isValidContentOffset(content, pos)) {
        throw new RangeError(`Insert offset ${pos} splits surrogate pair`);
      }
      const items = change.inserted[slot] ?? [];
      slot += 1;
      out.push(...items);
    }
    pos += lenA;
  }
  return normalizeInline(out);
}

export function applyTextChange(
  content: readonly Inline[],
  change: TextChange
): readonly Inline[] {
  let next = applyTextSections(content, change);
  if (change.marks) {
    for (const op of change.marks) {
      next = applySingleMarkOp(next, op);
    }
  }
  return next;
}

function readMarkRuns(
  content: readonly Inline[],
  from: number,
  to: number,
  key: string
): MarkOp[] {
  const sliced = sliceContent(content, from, to);
  const out: MarkOp[] = [];
  let pos = from;
  for (const item of sliced) {
    const len = inlineLength(item);
    const val =
      item.marks && Object.hasOwn(item.marks, key)
        ? item.marks[key]
        : undefined;
    const prev = out.at(-1);
    if (prev && prev.to === pos && deepEqual(prev.value, val)) {
      out[out.length - 1] = { from: prev.from, key, to: pos + len, value: val };
    } else {
      out.push({ from: pos, key, to: pos + len, value: clonePlain(val) });
    }
    pos += len;
  }
  return out;
}

/** Projects mark ops in `change`'s input space onto retained ranges in `change`'s output space. */
function mapMarkOpsThroughSections(
  marks: readonly MarkOp[],
  sections: readonly number[]
): MarkOp[] {
  const out: MarkOp[] = [];
  for (const op of marks) {
    let posA = 0;
    let posB = 0;
    for (let i = 0; i < sections.length; i += 2) {
      const lenA = sections[i];
      const lenB = sections[i + 1];
      if (lenB === -1) {
        const s = Math.max(op.from, posA);
        const e = Math.min(op.to, posA + lenA);
        if (s < e) {
          out.push({
            from: posB + (s - posA),
            key: op.key,
            to: posB + (e - posA),
            value: op.value,
          });
        }
        posA += lenA;
        posB += lenA;
      } else {
        posA += lenA;
        posB += lenB;
      }
    }
  }
  return out;
}

export function invertTextChange(
  change: TextChange,
  beforeContent: readonly Inline[]
): TextChange {
  const midContent = applyTextSections(beforeContent, change);
  const invSections: number[] = [];
  const invInserted: Array<readonly Inline[]> = [];
  let posA = 0;
  for (let i = 0; i < change.sections.length; i += 2) {
    const lenA = change.sections[i];
    const lenB = change.sections[i + 1];
    if (lenB === -1) {
      invSections.push(lenA, -1);
    } else {
      const removed = sliceContent(beforeContent, posA, posA + lenA);
      invSections.push(lenB, lenA);
      invInserted.push(removed);
    }
    posA += lenA;
  }
  let invMarks: MarkOp[] | undefined;
  if (change.marks && change.marks.length > 0) {
    const restoreInMid: MarkOp[] = [];
    for (const op of change.marks) {
      restoreInMid.push(...readMarkRuns(midContent, op.from, op.to, op.key));
    }
    invMarks = mapMarkOpsThroughSections(restoreInMid, invSections);
  }
  return normalizeTextChange({
    inserted: invInserted,
    ...(invMarks && invMarks.length > 0 ? { marks: invMarks } : {}),
    sections: invSections,
  });
}

export function mapOffsetThroughSections(
  offset: number,
  sections: readonly number[],
  side: -1 | 1
): number {
  let posA = 0;
  let posB = 0;
  for (let i = 0; i < sections.length; i += 2) {
    const lenA = sections[i];
    const lenB = sections[i + 1];
    if (lenB === -1) {
      if (offset <= posA + lenA) {
        if (offset < posA + lenA) return posB + (offset - posA);
        // At exact end of retain: if next section is a pure insert, side decides.
        const nextLenA = sections[i + 2];
        const nextLenB = sections[i + 3];
        if (
          nextLenA === 0 &&
          nextLenB !== undefined &&
          nextLenB >= 0 &&
          side > 0
        ) {
          posA += lenA;
          posB += lenA;
          continue;
        }
        return posB + lenA;
      }
      posA += lenA;
      posB += lenA;
    } else {
      if (lenA === 0 && offset === posA) {
        return side < 0 ? posB : posB + lenB;
      }
      if (offset <= posA) return posB;
      if (offset < posA + lenA) return side < 0 ? posB : posB + lenB;
      posA += lenA;
      posB += lenB;
    }
  }
  return posB;
}

/** Composes two sequential TextChanges `c1` (S0 -> S1) and `c2` (S1 -> S2). */
export function composeTextChanges(c1: TextChange, c2: TextChange): TextChange {
  const n1 = normalizeTextChange(c1);
  const n2 = normalizeTextChange(c2);
  if (textChangeNewLength(n1) !== textChangeBaseLength(n2)) {
    throw new Error(
      `Cannot compose TextChanges: c1 output len ${textChangeNewLength(n1)} !== c2 base len ${textChangeBaseLength(n2)}`
    );
  }
  // Bake n1.marks into n1.inserted so inserted items already carry n1's marks.
  const bakedInserted1: Array<readonly Inline[]> = [];
  {
    let posB = 0;
    let slot = 0;
    for (let i = 0; i < n1.sections.length; i += 2) {
      const lenA = n1.sections[i];
      const lenB = n1.sections[i + 1];
      if (lenB === -1) {
        posB += lenA;
      } else {
        let items = n1.inserted[slot];
        slot += 1;
        if (n1.marks && lenB > 0) {
          for (const m of n1.marks) {
            const s = Math.max(m.from, posB);
            const e = Math.min(m.to, posB + lenB);
            if (s < e) {
              items = applySingleMarkOp(items, {
                from: s - posB,
                key: m.key,
                to: e - posB,
                value: m.value,
              });
            }
          }
        }
        bakedInserted1.push(items);
        posB += lenB;
      }
    }
  }

  // Stream sections of n1 (in S1 coords) against n2 (in S1 coords).
  const outSections: number[] = [];
  const outInserted: Array<readonly Inline[]> = [];
  const outMarks: MarkOp[] = [];

  const pushRetain = (len: number) => {
    if (len <= 0) return;
    if (outSections.length >= 2 && outSections.at(-1) === -1) {
      outSections[outSections.length - 2] += len;
    } else {
      outSections.push(len, -1);
    }
  };
  const pushReplace = (delA: number, items: readonly Inline[]) => {
    const norm = normalizeInline(items);
    const insLen = contentLength(norm);
    if (delA === 0 && insLen === 0) return;
    outSections.push(delA, insLen);
    outInserted.push(norm);
  };

  let i1 = 0;
  let slot1 = 0;
  let rem1A = 0;
  let rem1B = 0;
  let cur1IsRetain = false;
  let cur1Items: readonly Inline[] = [];
  let cur1ItemOff = 0;
  let pos1InS1 = 0;

  let i2 = 0;
  let slot2 = 0;
  let rem2A = 0;
  let cur2IsRetain = false;
  let cur2PendingIns: readonly Inline[] | null = null;
  let posOutS2 = 0;

  const load1 = () => {
    if (i1 >= n1.sections.length) return false;
    rem1A = n1.sections[i1];
    const lenB = n1.sections[i1 + 1];
    i1 += 2;
    if (lenB === -1) {
      cur1IsRetain = true;
      rem1B = rem1A;
      cur1Items = [];
    } else {
      cur1IsRetain = false;
      rem1B = lenB;
      cur1Items = bakedInserted1[slot1];
      slot1 += 1;
    }
    cur1ItemOff = 0;
    return true;
  };

  const load2 = () => {
    if (i2 >= n2.sections.length) return false;
    rem2A = n2.sections[i2];
    const lenB = n2.sections[i2 + 1];
    i2 += 2;
    if (lenB === -1) {
      cur2IsRetain = true;
      cur2PendingIns = null;
    } else {
      cur2IsRetain = false;
      cur2PendingIns = n2.inserted[slot2];
      slot2 += 1;
    }
    return true;
  };

  let has1 = load1();
  let has2 = load2();

  const emitMarksFrom1 = (s1Start: number, len: number, s2Start: number) => {
    if (!n1.marks || len <= 0) return;
    const s1End = s1Start + len;
    for (const m of n1.marks) {
      const s = Math.max(m.from, s1Start);
      const e = Math.min(m.to, s1End);
      if (s < e) {
        outMarks.push({
          from: s2Start + (s - s1Start),
          key: m.key,
          to: s2Start + (e - s1Start),
          value: m.value,
        });
      }
    }
  };

  while (has1 || has2) {
    // Pure deletions from n1 (lenA > 0, lenB === 0) consume no S1 units.
    if (has1 && !cur1IsRetain && rem1B === 0) {
      if (rem1A > 0) {
        pushReplace(rem1A, []);
        rem1A = 0;
      }
      has1 = load1();
      continue;
    }
    // Pure insertions from n2 (lenA === 0) consume no S1 units.
    if (has2 && !cur2IsRetain && rem2A === 0) {
      if (cur2PendingIns !== null) {
        const ins = cur2PendingIns;
        cur2PendingIns = null;
        const len = contentLength(ins);
        pushReplace(0, ins);
        posOutS2 += len;
      }
      has2 = load2();
      continue;
    }
    if (!has1 || !has2) break;

    const step = Math.min(rem1B, rem2A);
    if (cur1IsRetain && cur2IsRetain) {
      emitMarksFrom1(pos1InS1, step, posOutS2);
      pushRetain(step);
      posOutS2 += step;
      rem1A -= step;
    } else if (cur1IsRetain && !cur2IsRetain) {
      const ins = cur2PendingIns ?? [];
      cur2PendingIns = null;
      const insLen = contentLength(ins);
      pushReplace(step, ins);
      posOutS2 += insLen;
      rem1A -= step;
    } else if (!cur1IsRetain && cur2IsRetain) {
      const slice = sliceContent(cur1Items, cur1ItemOff, cur1ItemOff + step);
      const delA = rem1A;
      rem1A = 0;
      pushReplace(delA, slice);
      posOutS2 += step;
      cur1ItemOff += step;
    } else {
      const delA = rem1A;
      rem1A = 0;
      const ins = cur2PendingIns ?? [];
      cur2PendingIns = null;
      const insLen = contentLength(ins);
      pushReplace(delA, ins);
      posOutS2 += insLen;
      cur1ItemOff += step;
    }
    rem1B -= step;
    rem2A -= step;
    pos1InS1 += step;

    if (rem1B === 0 && rem1A === 0) has1 = load1();
    if (rem2A === 0 && cur2PendingIns === null) has2 = load2();
  }

  // Append n2.marks after n1's projected marks so n2 overrides n1 on overlap.
  if (n2.marks) {
    outMarks.push(...n2.marks);
  }

  return normalizeTextChange({
    inserted: outInserted,
    ...(outMarks.length > 0 ? { marks: outMarks } : {}),
    sections: outSections,
  });
}

interface MergedSpan {
  readonly kind: 'base' | 'insA' | 'insB';
  readonly len: number;
  readonly posInA: number;
  readonly posInAB: number;
  readonly posInB: number;
}

function lookupIntervalMark(
  ops: readonly MarkOp[] | undefined,
  pos: number
): { readonly hit: boolean; readonly value?: unknown } {
  if (!ops) return { hit: false };
  for (const op of ops) {
    if (op.from <= pos && pos < op.to) return { hit: true, value: op.value };
  }
  return { hit: false };
}

function lookupPointMark(
  ops: readonly MarkOp[] | undefined,
  pos: number,
  key: string
): { readonly hit: boolean; readonly value?: unknown } {
  if (!ops) return { hit: false };
  const expanding = classifyMarkBoundary(key) === 'expanding';
  for (const op of ops) {
    if (op.from < pos && pos < op.to) {
      return { hit: true, value: op.value };
    }
    if (op.to === pos && op.from < op.to && expanding && ruleOn(32)) {
      return { hit: true, value: op.value };
    }
  }
  return { hit: false };
}

/**
 * Transforms TextChange `a` against concurrent TextChange `b` on the same block.
 * `first === true` means `a` wins ties (same-position inserts, same-key marks).
 */
export function transformTextChange(
  a: TextChange,
  b: TextChange,
  first: boolean
): TextChange {
  const nA = normalizeTextChange(a);
  const nB = normalizeTextChange(b);
  const baseLen = textChangeBaseLength(nA);
  if (baseLen !== textChangeBaseLength(nB)) {
    throw new Error(
      `transformTextChange base length mismatch: ${baseLen} vs ${textChangeBaseLength(nB)}`
    );
  }

  const outSections: number[] = [];
  const outInserted: Array<readonly Inline[]> = [];
  const spans: MergedSpan[] = [];

  const emitRetain = (len: number) => {
    if (len <= 0) return;
    if (outSections.length >= 2 && outSections.at(-1) === -1) {
      outSections[outSections.length - 2] += len;
    } else {
      outSections.push(len, -1);
    }
  };
  const emitDelete = (len: number) => {
    if (len <= 0) return;
    outSections.push(len, 0);
    outInserted.push([]);
  };
  const emitInsert = (items: readonly Inline[]) => {
    const len = contentLength(items);
    if (len === 0) return;
    outSections.push(0, len);
    outInserted.push(items);
  };

  let iA = 0;
  let slotA = 0;
  let remA = 0;
  let isRetainA = false;
  let pendingInsA: readonly Inline[] | null = null;

  let iB = 0;
  let slotB = 0;
  let remB = 0;
  let isRetainB = false;
  let pendingInsB: readonly Inline[] | null = null;

  const loadA = () => {
    if (iA >= nA.sections.length) return false;
    remA = nA.sections[iA];
    const lenB = nA.sections[iA + 1];
    iA += 2;
    if (lenB === -1) {
      isRetainA = true;
      pendingInsA = null;
    } else {
      isRetainA = false;
      const items = nA.inserted[slotA];
      slotA += 1;
      pendingInsA = contentLength(items) > 0 ? items : null;
    }
    return true;
  };
  const loadB = () => {
    if (iB >= nB.sections.length) return false;
    remB = nB.sections[iB];
    const lenB = nB.sections[iB + 1];
    iB += 2;
    if (lenB === -1) {
      isRetainB = true;
      pendingInsB = null;
    } else {
      isRetainB = false;
      const items = nB.inserted[slotB];
      slotB += 1;
      pendingInsB = contentLength(items) > 0 ? items : null;
    }
    return true;
  };

  let hasA = loadA();
  let hasB = loadB();
  let curPosA = 0;
  let curPosB = 0;
  let curPosAB = 0;
  // Track whether B is mid-delete so rule 24 can be tested by mutation suite.
  let bDeletedSoFarInCurSection = 0;

  const flushInsA = () => {
    const items = pendingInsA;
    if (!items) return;
    pendingInsA = null;
    const len = contentLength(items);
    emitInsert(items);
    spans.push({
      kind: 'insA',
      len,
      posInA: curPosA,
      posInAB: curPosAB,
      posInB: curPosB,
    });
    curPosA += len;
    curPosAB += len;
  };

  const flushInsB = () => {
    const items = pendingInsB;
    if (!items) return;
    pendingInsB = null;
    const len = contentLength(items);
    emitRetain(len);
    spans.push({
      kind: 'insB',
      len,
      posInA: curPosA,
      posInAB: curPosAB,
      posInB: curPosB,
    });
    curPosB += len;
    curPosAB += len;
  };

  while (hasA || hasB) {
    const readyA = hasA && pendingInsA !== null;
    const readyB = hasB && pendingInsB !== null;

    if (readyA && readyB) {
      // Tie at exact same base offset (rule 7).
      if (first && ruleOn(7)) {
        flushInsA();
      } else {
        flushInsB();
      }
      if (hasA && remA === 0 && pendingInsA === null) hasA = loadA();
      if (hasB && remB === 0 && pendingInsB === null) {
        hasB = loadB();
        bDeletedSoFarInCurSection = 0;
      }
      continue;
    }

    if (readyA) {
      // If A inserts strictly inside B's deletion (rule 24), B's insert already
      // ran before this offset so A's insert lands right after B's insert.
      if (hasB && !isRetainB && bDeletedSoFarInCurSection > 0 && !ruleOn(24)) {
        // Mutant fault: drop A's insert inside B's delete.
        pendingInsA = null;
      } else {
        flushInsA();
      }
      if (remA === 0 && pendingInsA === null) hasA = loadA();
      continue;
    }

    if (readyB) {
      flushInsB();
      if (remB === 0 && pendingInsB === null) {
        hasB = loadB();
        bDeletedSoFarInCurSection = 0;
      }
      continue;
    }

    if (!hasA || !hasB) break;

    if (remA === 0) {
      hasA = loadA();
      continue;
    }
    if (remB === 0) {
      hasB = loadB();
      bDeletedSoFarInCurSection = 0;
      continue;
    }

    const step = Math.min(remA, remB);
    if (isRetainA && isRetainB) {
      emitRetain(step);
      spans.push({
        kind: 'base',
        len: step,
        posInA: curPosA,
        posInAB: curPosAB,
        posInB: curPosB,
      });
      curPosA += step;
      curPosB += step;
      curPosAB += step;
    } else if (!isRetainA && isRetainB) {
      emitDelete(step);
      curPosB += step;
    } else if (isRetainA && !isRetainB) {
      curPosA += step;
      bDeletedSoFarInCurSection += step;
    } else {
      bDeletedSoFarInCurSection += step;
    }
    remA -= step;
    remB -= step;
    if (remA === 0) hasA = loadA();
    if (remB === 0) {
      hasB = loadB();
      bDeletedSoFarInCurSection = 0;
    }
  }

  // Resolve concurrent marks per key over merged spans.
  const outMarks: MarkOp[] = [];
  if ((nA.marks && nA.marks.length > 0) || (nB.marks && nB.marks.length > 0)) {
    const aByKey = new Map<string, MarkOp[]>();
    const bByKey = new Map<string, MarkOp[]>();
    const allKeys = new Set<string>();
    for (const m of nA.marks ?? []) {
      allKeys.add(m.key);
      let list = aByKey.get(m.key);
      if (!list) {
        list = [];
        aByKey.set(m.key, list);
      }
      list.push(m);
    }
    for (const m of nB.marks ?? []) {
      allKeys.add(m.key);
      let list = bByKey.get(m.key);
      if (!list) {
        list = [];
        bByKey.set(m.key, list);
      }
      list.push(m);
    }

    for (const key of [...allKeys].sort()) {
      const mA = aByKey.get(key);
      const mB = bByKey.get(key);
      for (const span of spans) {
        const cuts = new Set<number>([0, span.len]);
        if (span.kind !== 'insB' && mA) {
          for (const op of mA) {
            if (op.from > span.posInA && op.from < span.posInA + span.len) {
              cuts.add(op.from - span.posInA);
            }
            if (op.to > span.posInA && op.to < span.posInA + span.len) {
              cuts.add(op.to - span.posInA);
            }
          }
        }
        if (span.kind !== 'insA' && mB) {
          for (const op of mB) {
            if (op.from > span.posInB && op.from < span.posInB + span.len) {
              cuts.add(op.from - span.posInB);
            }
            if (op.to > span.posInB && op.to < span.posInB + span.len) {
              cuts.add(op.to - span.posInB);
            }
          }
        }
        const sorted = [...cuts].sort((x, y) => x - y);
        for (let i = 0; i < sorted.length - 1; i += 1) {
          const lo = sorted[i];
          const hi = sorted[i + 1];
          const abFrom = span.posInAB + lo;
          const abTo = span.posInAB + hi;
          const aCov =
            span.kind === 'insB'
              ? lookupPointMark(mA, span.posInA, key)
              : lookupIntervalMark(mA, span.posInA + lo);
          const bCov =
            span.kind === 'insA'
              ? lookupPointMark(mB, span.posInB, key)
              : lookupIntervalMark(mB, span.posInB + lo);

          if (span.kind === 'insA') {
            if (aCov.hit && bCov.hit) {
              const winA = first && ruleOn(31);
              outMarks.push({
                from: abFrom,
                key,
                to: abTo,
                value: winA ? aCov.value : bCov.value,
              });
            } else if (aCov.hit) {
              outMarks.push({
                from: abFrom,
                key,
                to: abTo,
                value: aCov.value,
              });
            } else if (bCov.hit) {
              outMarks.push({
                from: abFrom,
                key,
                to: abTo,
                value: bCov.value,
              });
            }
          } else if (aCov.hit && (!bCov.hit || (first && ruleOn(31)))) {
            outMarks.push({
              from: abFrom,
              key,
              to: abTo,
              value: aCov.value,
            });
          }
        }
      }
    }
  }

  return normalizeTextChange({
    inserted: outInserted,
    ...(outMarks.length > 0 ? { marks: outMarks } : {}),
    sections: outSections,
  });
}

function mapSplitAtThroughSections(
  splitAt: number,
  sections: readonly number[]
): number {
  let posA = 0;
  let posB = 0;
  for (let i = 0; i < sections.length; i += 2) {
    const lenA = sections[i];
    const lenB = sections[i + 1];
    if (lenB === -1) {
      if (splitAt <= posA + lenA) return posB + (splitAt - posA);
      posA += lenA;
      posB += lenA;
    } else {
      if (lenA === 0 && posA === splitAt) {
        // Pure insert at split point goes into right block (newId).
        return posB;
      }
      if (posA + lenA <= splitAt) {
        posA += lenA;
        posB += lenB;
      } else if (posA < splitAt) {
        // Delete straddles splitAt: insert stays in left block.
        return posB + lenB;
      } else {
        return posB;
      }
    }
  }
  return posB;
}

function mapJoinAtThroughSections(
  joinAt: number,
  sections: readonly number[]
): number {
  let posA = 0;
  let posB = 0;
  for (let i = 0; i < sections.length; i += 2) {
    const lenA = sections[i];
    const lenB = sections[i + 1];
    if (lenB === -1) {
      if (joinAt < posA + lenA) return posB + (joinAt - posA);
      posA += lenA;
      posB += lenA;
    } else if (posA + lenA <= joinAt) {
      posA += lenA;
      posB += lenB;
    } else if (posA < joinAt) {
      return posB + lenB;
    } else {
      return posB;
    }
  }
  return posB;
}

function splitTextChangeAt(
  change: TextChange,
  splitAt: number
): { readonly left: TextChange; readonly right: TextChange } {
  const norm = normalizeTextChange(change);
  const leftSec: number[] = [];
  const leftIns: Array<readonly Inline[]> = [];
  const rightSec: number[] = [];
  const rightIns: Array<readonly Inline[]> = [];

  let posA = 0;
  let slot = 0;
  for (let i = 0; i < norm.sections.length; i += 2) {
    const lenA = norm.sections[i];
    const lenB = norm.sections[i + 1];
    if (lenB === -1) {
      if (posA + lenA <= splitAt) {
        leftSec.push(lenA, -1);
      } else if (posA >= splitAt) {
        rightSec.push(lenA, -1);
      } else {
        leftSec.push(splitAt - posA, -1);
        rightSec.push(posA + lenA - splitAt, -1);
      }
    } else {
      const items = norm.inserted[slot];
      slot += 1;
      if (lenA === 0) {
        if (posA < splitAt) {
          leftSec.push(0, lenB);
          leftIns.push(items);
        } else {
          rightSec.push(0, lenB);
          rightIns.push(items);
        }
      } else if (posA + lenA <= splitAt) {
        leftSec.push(lenA, lenB);
        leftIns.push(items);
      } else if (posA >= splitAt) {
        rightSec.push(lenA, lenB);
        rightIns.push(items);
      } else {
        leftSec.push(splitAt - posA, lenB);
        leftIns.push(items);
        rightSec.push(posA + lenA - splitAt, 0);
        rightIns.push([]);
      }
    }
    posA += lenA;
  }

  const splitAtInA = mapSplitAtThroughSections(splitAt, norm.sections);
  const leftMarks: MarkOp[] = [];
  const rightMarks: MarkOp[] = [];
  if (norm.marks && norm.marks.length > 0 && ruleOn(33)) {
    for (const m of norm.marks) {
      if (m.from < splitAtInA) {
        leftMarks.push({
          from: m.from,
          key: m.key,
          to: Math.min(m.to, splitAtInA),
          value: m.value,
        });
      }
      if (m.to > splitAtInA) {
        rightMarks.push({
          from: Math.max(m.from, splitAtInA) - splitAtInA,
          key: m.key,
          to: m.to - splitAtInA,
          value: m.value,
        });
      }
    }
  }

  return {
    left: normalizeTextChange({
      inserted: leftIns,
      ...(leftMarks.length > 0 ? { marks: leftMarks } : {}),
      sections: leftSec,
    }),
    right: normalizeTextChange({
      inserted: rightIns,
      ...(rightMarks.length > 0 ? { marks: rightMarks } : {}),
      sections: rightSec,
    }),
  };
}

function shiftTextChangeForJoinedTarget(
  change: TextChange,
  joinAt: number,
  sourceLen: number
): TextChange {
  const norm = normalizeTextChange(change);
  const outSec: number[] = [];
  const outIns: Array<readonly Inline[]> = [];
  let posA = 0;
  let slot = 0;
  let insertedRetain = false;

  const ensureRetain = () => {
    if (insertedRetain) return;
    insertedRetain = true;
    if (sourceLen > 0) outSec.push(sourceLen, -1);
  };

  for (let i = 0; i < norm.sections.length; i += 2) {
    const lenA = norm.sections[i];
    const lenB = norm.sections[i + 1];
    if (lenB === -1) {
      if (posA + lenA <= joinAt) {
        outSec.push(lenA, -1);
      } else if (posA >= joinAt) {
        ensureRetain();
        outSec.push(lenA, -1);
      } else {
        outSec.push(joinAt - posA, -1);
        ensureRetain();
        outSec.push(posA + lenA - joinAt, -1);
      }
    } else {
      const items = norm.inserted[slot];
      slot += 1;
      if (posA + lenA <= joinAt) {
        outSec.push(lenA, lenB);
        outIns.push(items);
      } else if (posA >= joinAt) {
        ensureRetain();
        outSec.push(lenA, lenB);
        outIns.push(items);
      } else {
        outSec.push(joinAt - posA, lenB);
        outIns.push(items);
        ensureRetain();
        outSec.push(posA + lenA - joinAt, 0);
        outIns.push([]);
      }
    }
    posA += lenA;
  }
  ensureRetain();

  const joinAtInA = mapJoinAtThroughSections(joinAt, norm.sections);
  const outMarks: MarkOp[] = [];
  if (norm.marks && norm.marks.length > 0) {
    const skipSource = ruleOn(34);
    for (const m of norm.marks) {
      if (!skipSource) {
        outMarks.push({
          from: m.from > joinAtInA ? m.from + sourceLen : m.from,
          key: m.key,
          to: m.to > joinAtInA ? m.to + sourceLen : m.to,
          value: m.value,
        });
        continue;
      }
      if (m.to <= joinAtInA) {
        outMarks.push(m);
      } else if (m.from >= joinAtInA) {
        outMarks.push({
          from: m.from + sourceLen,
          key: m.key,
          to: m.to + sourceLen,
          value: m.value,
        });
      } else {
        outMarks.push({
          from: m.from,
          key: m.key,
          to: joinAtInA,
          value: m.value,
        });
        outMarks.push({
          from: joinAtInA + sourceLen,
          key: m.key,
          to: m.to + sourceLen,
          value: m.value,
        });
      }
    }
  }

  return normalizeTextChange({
    inserted: outIns,
    ...(outMarks.length > 0 ? { marks: outMarks } : {}),
    sections: outSec,
  });
}

function wrapTextChangeForJoinedSource(
  change: TextChange,
  joinAt: number,
  targetAfterLen: number
): TextChange {
  const norm = normalizeTextChange(change);
  const outSec: number[] = [];
  if (joinAt > 0) outSec.push(joinAt, -1);
  outSec.push(...norm.sections);
  if (targetAfterLen > 0) outSec.push(targetAfterLen, -1);
  const outMarks = norm.marks?.map((m) => ({
    from: m.from + joinAt,
    key: m.key,
    to: m.to + joinAt,
    value: m.value,
  }));
  return normalizeTextChange({
    inserted: norm.inserted,
    ...(outMarks && outMarks.length > 0 ? { marks: outMarks } : {}),
    sections: outSec,
  });
}

/**
 * Wraps raw base nodes into an `OpDoc` in O(1) time and O(1) memory with
 * zero eager scan. Untouched nodes resolve deterministically to
 * `r<baseRev>:<ordinal>[.<childOrdinal>...]` across independent clients.
 */
export function createOpDoc(
  children: readonly OpNode[],
  baseRev: Revision = 0,
  rootAttrs?: Attrs
): OpDoc {
  return {
    baseRev,
    root: {
      ...(rootAttrs ? { attrs: rootAttrs } : {}),
      basePrefix: `r${baseRev}:`,
      children,
      id: ROOT_NODE_ID,
      kind: 'container',
      type: 'root',
    },
    rootId: ROOT_NODE_ID,
  };
}

function childPrefix(container: OpContainerNode, containerId: NodeId): string {
  if (container.basePrefix !== undefined) return container.basePrefix;
  return `${containerId}.`;
}

function implicitIdForChild(
  container: OpContainerNode,
  containerId: NodeId,
  index: number
): NodeId | undefined {
  const child = container.children[index];
  if (!child) return undefined;
  if (child.id !== undefined) return child.id;
  if (container.basePrefix === undefined) return undefined;
  const prefix = childPrefix(container, containerId);
  if (container.runs === undefined) {
    return asNodeId(`${prefix}${index}`);
  }
  // Binary search sorted runs for `index`.
  const { runs } = container;
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const run = runs[mid];
    if (index < run.start) hi = mid - 1;
    else if (index >= run.start + run.len) lo = mid + 1;
    else return asNodeId(`${prefix}${run.base + (index - run.start)}`);
  }
  return undefined;
}

/** Resolves the deterministic NodeId of any child inside `container` without mutating it. */
export function resolveChildId(
  container: OpContainerNode,
  containerId: NodeId,
  index: number
): NodeId {
  const id = implicitIdForChild(container, containerId, index);
  if (id === undefined) {
    throw new Error(
      `Missing node ID at index ${index} of container ${containerId}`
    );
  }
  return id;
}

/** Resolves the deterministic NodeId at a numeric tree path without scanning siblings. */
export function resolveIdAtPath(
  doc: OpDoc,
  path: readonly number[]
): NodeId | null {
  if (path.length === 0) return doc.rootId;
  let cur: OpContainerNode = doc.root;
  let curId: NodeId = doc.rootId;
  for (let i = 0; i < path.length; i += 1) {
    const idx = path[i];
    const child = cur.children[idx];
    if (!child) return null;
    const id = implicitIdForChild(cur, curId, idx);
    if (id === undefined) return null;
    if (i === path.length - 1) return id;
    if (child.kind !== 'container') return null;
    cur =
      child.basePrefix === undefined && child.id === undefined
        ? { ...child, basePrefix: `${id}.` }
        : child;
    curId = id;
  }
  return curId;
}

function spliceRuns(
  container: OpContainerNode,
  index: number,
  deleteCount: number,
  insertCount: number
): readonly BaseOrdinalRun[] | undefined {
  if (container.basePrefix === undefined) return undefined;
  const current: readonly BaseOrdinalRun[] =
    container.runs ??
    (container.children.length > 0
      ? [{ base: 0, len: container.children.length, start: 0 }]
      : []);
  const delta = insertCount - deleteCount;
  const delEnd = index + deleteCount;
  const next: BaseOrdinalRun[] = [];
  for (const run of current) {
    const runEnd = run.start + run.len;
    if (runEnd <= index) {
      next.push(run);
    } else if (run.start >= delEnd) {
      next.push({ base: run.base, len: run.len, start: run.start + delta });
    } else {
      if (run.start < index) {
        next.push({
          base: run.base,
          len: index - run.start,
          start: run.start,
        });
      }
      if (runEnd > delEnd) {
        const skip = delEnd - run.start;
        next.push({
          base: run.base + skip,
          len: runEnd - delEnd,
          start: delEnd + delta,
        });
      }
    }
  }
  return next;
}

/** Stamps explicit ID and basePrefix onto an untouched node when moving/removing it. */
function materializeIdentity(node: OpNode, id: NodeId): OpNode {
  if (node.kind === 'text') {
    return node.id === id ? node : { ...node, id };
  }
  const basePrefix =
    node.basePrefix !== undefined
      ? node.basePrefix
      : node.id === undefined
        ? `${id}.`
        : undefined;
  return {
    ...node,
    ...(basePrefix !== undefined ? { basePrefix } : {}),
    id,
  };
}

function withImplicitPrefix(
  node: OpContainerNode,
  id: NodeId
): OpContainerNode {
  if (node.basePrefix !== undefined || node.id !== undefined) return node;
  return { ...node, basePrefix: `${id}.` };
}

export interface NodeLocation {
  readonly id: NodeId;
  readonly index: number;
  readonly node: OpNode;
  readonly parent: OpContainerNode | null;
  readonly parentId: NodeId | null;
  readonly path: readonly number[];
}

function findIndexByImplicitOrdinal(
  container: OpContainerNode,
  baseOrd: number
): number {
  if (container.runs === undefined) {
    const child = container.children[baseOrd];
    return child && child.id === undefined ? baseOrd : -1;
  }
  const { runs } = container;
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const run = runs[mid];
    if (baseOrd < run.base) hi = mid - 1;
    else if (baseOrd >= run.base + run.len) lo = mid + 1;
    else {
      const idx = run.start + (baseOrd - run.base);
      return container.children[idx]?.id === undefined ? idx : -1;
    }
  }
  return -1;
}

/**
 * Finds a node by explicit or implicit `NodeId`.
 * Uses O(depth * log R) fast path for untouched implicit IDs before falling
 * back to explicit DFS when a node was moved or inserted.
 */
export function findNode(doc: OpDoc, targetId: NodeId): NodeLocation | null {
  if (targetId === doc.rootId) {
    return {
      id: doc.rootId,
      index: 0,
      node: doc.root,
      parent: null,
      parentId: null,
      path: [],
    };
  }

  // Fast O(depth * log R) path for untouched implicit IDs: `r<baseRev>:i.j.k`.
  const rootPrefix = `r${doc.baseRev}:`;
  if (targetId.startsWith(rootPrefix)) {
    const rest = targetId.slice(rootPrefix.length);
    const parts = rest.split('.');
    let validInts = parts.length > 0;
    const ordinals: number[] = [];
    for (const part of parts) {
      if (!/^\d+$/.test(part)) {
        validInts = false;
        break;
      }
      ordinals.push(Number(part));
    }
    if (validInts) {
      let cur: OpContainerNode = doc.root;
      let curId: NodeId = doc.rootId;
      const path: number[] = [];
      let matched = true;
      for (let depth = 0; depth < ordinals.length; depth += 1) {
        const ord = ordinals[depth];
        let idx = findIndexByImplicitOrdinal(cur, ord);
        if (idx === -1) {
          // Node may have been touched in place (explicit id matching target prefix).
          const expectedId = asNodeId(
            `${rootPrefix}${ordinals.slice(0, depth + 1).join('.')}`
          );
          if (cur.children[ord]?.id === expectedId) {
            idx = ord;
          } else {
            matched = false;
            break;
          }
        }
        const child = cur.children[idx];
        const childId = resolveChildId(cur, curId, idx);
        path.push(idx);
        if (depth === ordinals.length - 1) {
          if (childId === targetId) {
            return {
              id: childId,
              index: idx,
              node:
                child.kind === 'container'
                  ? withImplicitPrefix(child, childId)
                  : child,
              parent: cur,
              parentId: curId,
              path,
            };
          }
          matched = false;
          break;
        }
        if (child.kind !== 'container') {
          matched = false;
          break;
        }
        cur = withImplicitPrefix(child, childId);
        curId = childId;
      }
      if (matched) return null;
    }
  }

  // Fallback DFS for explicit IDs or moved implicit nodes.
  const walk = (
    parent: OpContainerNode,
    parentId: NodeId,
    parentPath: readonly number[]
  ): NodeLocation | null => {
    for (let i = 0; i < parent.children.length; i += 1) {
      const child = parent.children[i];
      const id = resolveChildId(parent, parentId, i);
      const path = [...parentPath, i];
      if (id === targetId) {
        return {
          id,
          index: i,
          node:
            child.kind === 'container' ? withImplicitPrefix(child, id) : child,
          parent,
          parentId,
          path,
        };
      }
      if (child.kind === 'container') {
        const found = walk(withImplicitPrefix(child, id), id, path);
        if (found) return found;
      }
    }
    return null;
  };

  return walk(doc.root, doc.rootId, []);
}

export function isInside(doc: OpDoc, id: NodeId, ancestorId: NodeId): boolean {
  if (id === ancestorId) return false;
  const loc = findNode(doc, id);
  const anc = findNode(doc, ancestorId);
  if (!loc || !anc) return false;
  if (anc.path.length >= loc.path.length) return false;
  for (let i = 0; i < anc.path.length; i += 1) {
    if (loc.path[i] !== anc.path[i]) return false;
  }
  return true;
}

export function prevGap(doc: OpDoc, id: NodeId): Gap {
  const loc = findNode(doc, id);
  if (!loc || !loc.parent || !loc.parentId) {
    throw new Error(`Cannot compute prevGap for ${id}`);
  }
  return {
    after:
      loc.index > 0
        ? resolveChildId(loc.parent, loc.parentId, loc.index - 1)
        : null,
    parent: loc.parentId,
  };
}

function sameGap(a: Gap, b: Gap): boolean {
  return a.parent === b.parent && a.after === b.after;
}

function requireNode(doc: OpDoc, targetId: NodeId): NodeLocation {
  const loc = findNode(doc, targetId);
  if (!loc) throw new Error(`Missing node ${targetId}`);
  return loc;
}

function requireTextNode(doc: OpDoc, targetId: NodeId): OpTextNode {
  const loc = requireNode(doc, targetId);
  if (loc.node.kind !== 'text') {
    throw new Error(`Expected text node ${targetId}`);
  }
  return loc.node;
}

function requireExplicitId(node: OpNode): NodeId {
  if (node.id === undefined) {
    throw new Error('Expected explicit node id');
  }
  return node.id;
}

function updateAtPath(
  root: OpContainerNode,
  rootId: NodeId,
  path: readonly number[],
  updater: (node: OpNode, id: NodeId) => OpNode
): OpContainerNode {
  if (path.length === 0) {
    const res = updater(root, rootId);
    if (res.kind !== 'container') throw new Error('Root must remain container');
    return res;
  }
  const idx = path[0];
  const child = root.children[idx];
  if (!child) throw new Error(`Missing child at index ${idx}`);
  const childId = resolveChildId(root, rootId, idx);
  let nextChild: OpNode;
  if (path.length === 1) {
    nextChild = updater(
      child.kind === 'container' ? withImplicitPrefix(child, childId) : child,
      childId
    );
  } else {
    if (child.kind !== 'container') {
      throw new Error(`Expected container at ${childId}`);
    }
    nextChild = updateAtPath(
      withImplicitPrefix(child, childId),
      childId,
      path.slice(1),
      updater
    );
  }
  const nextChildren = root.children.slice();
  nextChildren[idx] = nextChild;
  return { ...root, children: nextChildren };
}

function spliceContainerAtPath(
  doc: OpDoc,
  containerPath: readonly number[],
  index: number,
  deleteCount: number,
  insertNodes: readonly OpNode[]
): OpDoc {
  const nextRoot = updateAtPath(
    doc.root,
    doc.rootId,
    containerPath,
    (node, id) => {
      if (node.kind !== 'container') {
        throw new Error(`Target ${id} is not a container`);
      }
      const nextChildren = node.children.slice();
      nextChildren.splice(index, deleteCount, ...insertNodes);
      const nextRuns = spliceRuns(node, index, deleteCount, insertNodes.length);
      return {
        ...node,
        children: nextChildren,
        ...(nextRuns !== undefined ? { runs: nextRuns } : {}),
      };
    }
  );
  return { ...doc, root: nextRoot };
}

function resolveGapIndex(
  doc: OpDoc,
  gap: Gap
): {
  readonly index: number;
  readonly parentLoc: NodeLocation;
} {
  const parentLoc = findNode(doc, gap.parent);
  if (!parentLoc || parentLoc.node.kind !== 'container') {
    throw new Error(`Missing container parent ${gap.parent}`);
  }
  if (gap.after === null) return { index: 0, parentLoc };
  const parent = parentLoc.node;
  for (let i = 0; i < parent.children.length; i += 1) {
    if (resolveChildId(parent, parentLoc.id, i) === gap.after) {
      return { index: i + 1, parentLoc };
    }
  }
  throw new Error(`Missing sibling ${gap.after} in parent ${gap.parent}`);
}

function materializeNodeTree(node: OpNode, id: NodeId): OpNode {
  return materializeIdentity(node, id);
}

function cloneNodeWithExplicitIds(node: OpNode, id: NodeId): OpNode {
  if (node.kind === 'text') {
    return {
      ...(node.attrs ? { attrs: clonePlain(node.attrs) } : {}),
      content: normalizeInline(node.content),
      id,
      kind: 'text',
      type: node.type,
    };
  }
  const withPref = withImplicitPrefix(node, id);
  return {
    ...(withPref.attrs ? { attrs: clonePlain(withPref.attrs) } : {}),
    ...(withPref.basePrefix !== undefined
      ? { basePrefix: withPref.basePrefix }
      : {}),
    children: withPref.children.map((c, idx) =>
      cloneNodeWithExplicitIds(c, resolveChildId(withPref, id, idx))
    ),
    id,
    kind: 'container',
    type: withPref.type,
  };
}

function applyAttrsPatch(
  existing: Attrs | undefined,
  set: Attrs
): Attrs | undefined {
  const next: Record<string, unknown> = existing ? { ...existing } : {};
  for (const [k, v] of Object.entries(set)) {
    if (v === undefined) delete next[k];
    else next[k] = clonePlain(v);
  }
  return normalizeAttrs(next);
}

function captureWasAttrs(existing: Attrs | undefined, set: Attrs): Attrs {
  const was: Record<string, unknown> = {};
  for (const k of Object.keys(set)) {
    was[k] =
      existing && Object.hasOwn(existing, k)
        ? clonePlain(existing[k])
        : undefined;
  }
  return was;
}

export function applyOp(doc: OpDoc, op: Op): OpDoc {
  switch (op.type) {
    case 'text': {
      const loc = findNode(doc, op.id);
      if (!loc || loc.node.kind !== 'text') {
        throw new Error(`Missing text node ${op.id}`);
      }
      const nextContent = applyTextChange(loc.node.content, op.change);
      const nextRoot = updateAtPath(doc.root, doc.rootId, loc.path, (n, id) => {
        if (n.kind !== 'text') throw new Error(`Expected text node ${id}`);
        return {
          ...(n.attrs ? { attrs: n.attrs } : {}),
          content: nextContent,
          id,
          kind: 'text',
          type: n.type,
        };
      });
      return { ...doc, root: nextRoot };
    }
    case 'attrs': {
      const loc = findNode(doc, op.id);
      if (!loc) throw new Error(`Missing node ${op.id}`);
      const nextRoot = updateAtPath(doc.root, doc.rootId, loc.path, (n, id) => {
        const nextAttrs = applyAttrsPatch(n.attrs, op.set);
        if (n.kind === 'text') {
          return {
            ...(nextAttrs ? { attrs: nextAttrs } : {}),
            content: n.content,
            id,
            kind: 'text',
            type: n.type,
          };
        }
        const { attrs: _oldAttrs, ...rest } = n;
        return {
          ...rest,
          ...(nextAttrs ? { attrs: nextAttrs } : {}),
          id,
        };
      });
      return { ...doc, root: nextRoot };
    }
    case 'insert': {
      if (op.nodes.length === 0) return doc;
      const { index, parentLoc } = resolveGapIndex(doc, op.to);
      const materialized = op.nodes.map((n) => {
        if (!n.id) throw new Error('Inserted node must have an explicit id');
        return cloneNodeWithExplicitIds(n, n.id);
      });
      return spliceContainerAtPath(doc, parentLoc.path, index, 0, materialized);
    }
    case 'remove': {
      const loc = findNode(doc, op.id);
      if (!loc || !loc.parent || !loc.parentId) {
        throw new Error(`Missing removable node ${op.id}`);
      }
      const parentPath = loc.path.slice(0, -1);
      return spliceContainerAtPath(doc, parentPath, loc.index, 1, []);
    }
    case 'move': {
      if (op.to.after === op.id) return doc;
      const loc = findNode(doc, op.id);
      if (!loc || !loc.parent || !loc.parentId) {
        throw new Error(`Missing movable node ${op.id}`);
      }
      if (op.to.parent === op.id || isInside(doc, op.to.parent, op.id)) {
        throw new Error(`Cannot move ${op.id} into itself or descendant`);
      }
      const currentFrom = prevGap(doc, op.id);
      if (sameGap(op.to, currentFrom)) return doc;
      const movedNode = materializeNodeTree(loc.node, loc.id);
      const removedDoc = spliceContainerAtPath(
        doc,
        loc.path.slice(0, -1),
        loc.index,
        1,
        []
      );
      const { index, parentLoc } = resolveGapIndex(removedDoc, op.to);
      return spliceContainerAtPath(removedDoc, parentLoc.path, index, 0, [
        movedNode,
      ]);
    }
    case 'split': {
      const loc = findNode(doc, op.id);
      if (!loc || loc.node.kind !== 'text' || !loc.parent) {
        throw new Error(`Missing splittable text node ${op.id}`);
      }
      const total = contentLength(loc.node.content);
      if (op.at < 0 || op.at > total) {
        throw new RangeError(`Split offset ${op.at} out of bounds (${total})`);
      }
      const leftContent = sliceContent(loc.node.content, 0, op.at);
      const rightContent = sliceContent(loc.node.content, op.at, total);
      const leftNode: OpTextNode = {
        ...(loc.node.attrs ? { attrs: loc.node.attrs } : {}),
        content: leftContent,
        id: loc.id,
        kind: 'text',
        type: loc.node.type,
      };
      const rightAttrs = normalizeAttrs(op.attrs);
      const rightNode: OpTextNode = {
        ...(rightAttrs ? { attrs: rightAttrs } : {}),
        content: rightContent,
        id: op.newId,
        kind: 'text',
        type: loc.node.type,
      };
      return spliceContainerAtPath(doc, loc.path.slice(0, -1), loc.index, 1, [
        leftNode,
        rightNode,
      ]);
    }
    case 'join': {
      const targetLoc = findNode(doc, op.id);
      const sourceLoc = findNode(doc, op.source);
      if (!targetLoc || targetLoc.node.kind !== 'text') {
        throw new Error(`Missing join target ${op.id}`);
      }
      if (!sourceLoc || sourceLoc.node.kind !== 'text' || !sourceLoc.parent) {
        throw new Error(`Missing join source ${op.source}`);
      }
      if (op.id === op.source) {
        throw new Error(`Cannot join node ${op.id} into itself`);
      }
      const total = contentLength(targetLoc.node.content);
      if (op.at < 0 || op.at > total) {
        throw new RangeError(`Join offset ${op.at} out of bounds (${total})`);
      }
      const before = sliceContent(targetLoc.node.content, 0, op.at);
      const after = sliceContent(targetLoc.node.content, op.at, total);
      const merged = normalizeInline([
        ...before,
        ...sourceLoc.node.content,
        ...after,
      ]);
      const updatedRoot = updateAtPath(
        doc.root,
        doc.rootId,
        targetLoc.path,
        (n, id) => {
          if (n.kind !== 'text') throw new Error(`Expected text node ${id}`);
          return {
            ...(n.attrs ? { attrs: n.attrs } : {}),
            content: merged,
            id,
            kind: 'text',
            type: n.type,
          };
        }
      );
      const updatedDoc: OpDoc = { ...doc, root: updatedRoot };
      const freshSource = findNode(updatedDoc, op.source);
      if (!freshSource || !freshSource.parent) {
        throw new Error(`Missing join source ${op.source} after update`);
      }
      return spliceContainerAtPath(
        updatedDoc,
        freshSource.path.slice(0, -1),
        freshSource.index,
        1,
        []
      );
    }
    default: {
      throw new Error(`Unsupported op ${(op as { type: string }).type}`);
    }
  }
}

export function applyOps(doc: OpDoc, ops: readonly Op[]): OpDoc {
  let cur = doc;
  for (const op of ops) cur = applyOp(cur, op);
  return cur;
}

export function apply(doc: OpDoc, change: ChangeSet): OpDoc {
  return applyOps(doc, change.ops);
}

export function invertOp(op: Op, before: OpDoc): Op[] {
  switch (op.type) {
    case 'text': {
      const loc = findNode(before, op.id);
      if (!loc || loc.node.kind !== 'text') {
        throw new Error(`Cannot invert text op: missing ${op.id}`);
      }
      return [
        {
          change: invertTextChange(op.change, loc.node.content),
          id: op.id,
          type: 'text',
        },
      ];
    }
    case 'attrs': {
      const loc = findNode(before, op.id);
      if (!loc) throw new Error(`Cannot invert attrs op: missing ${op.id}`);
      const was = captureWasAttrs(loc.node.attrs, op.set);
      return [{ id: op.id, set: was, type: 'attrs', was: op.set }];
    }
    case 'insert': {
      if (op.nodes.length === 0) return [];
      const after = applyOp(before, op);
      const out: Op[] = [];
      let st = after;
      for (let i = op.nodes.length - 1; i >= 0; i -= 1) {
        const id = requireExplicitId(op.nodes[i]);
        const loc = requireNode(st, id);
        const rem: Op = {
          id,
          type: 'remove',
          was: {
            gap: prevGap(st, id),
            node: cloneNodeWithExplicitIds(loc.node, id),
          },
        };
        out.push(rem);
        st = applyOp(st, rem);
      }
      return out;
    }
    case 'remove': {
      const loc = findNode(before, op.id);
      if (!loc) throw new Error(`Cannot invert remove op: missing ${op.id}`);
      return [
        {
          nodes: [cloneNodeWithExplicitIds(loc.node, loc.id)],
          to: prevGap(before, op.id),
          type: 'insert',
        },
      ];
    }
    case 'move': {
      const actualFrom = prevGap(before, op.id);
      if (sameGap(op.to, actualFrom)) return [];
      return [
        {
          from: op.to,
          id: op.id,
          to: actualFrom,
          type: 'move',
        },
      ];
    }
    case 'split': {
      return [{ at: op.at, id: op.id, source: op.newId, type: 'join' }];
    }
    case 'join': {
      const sourceLoc = findNode(before, op.source);
      if (!sourceLoc || sourceLoc.node.kind !== 'text') {
        throw new Error(`Cannot invert join op: missing ${op.source}`);
      }
      const targetLoc = findNode(before, op.id);
      if (!targetLoc || targetLoc.node.kind !== 'text') {
        throw new Error(`Cannot invert join op: missing ${op.id}`);
      }
      const srcLen = contentLength(sourceLoc.node.content);
      const targetLen = contentLength(targetLoc.node.content);
      const srcGap = prevGap(before, op.source);
      const out: Op[] = [];
      if (srcLen > 0) {
        out.push({
          change: makeTextChange(targetLen + srcLen, op.at, op.at + srcLen, []),
          id: op.id,
          type: 'text',
        });
      }
      out.push({
        nodes: [cloneNodeWithExplicitIds(sourceLoc.node, sourceLoc.id)],
        to: srcGap,
        type: 'insert',
      });
      return out;
    }
    default: {
      throw new Error(`Unsupported op ${(op as { type: string }).type}`);
    }
  }
}

export function invert(change: ChangeSet, before: OpDoc): ChangeSet {
  const states: OpDoc[] = [before];
  let cur = before;
  for (const op of change.ops) {
    cur = applyOp(cur, op);
    states.push(cur);
  }
  const invOps: Op[] = [];
  for (let i = change.ops.length - 1; i >= 0; i -= 1) {
    invOps.push(...invertOp(change.ops[i], states[i]));
  }
  return {
    base: change.base,
    effects: [],
    ops: invOps,
  };
}

export function compose(a: ChangeSet, b: ChangeSet): ChangeSet {
  const ops: Op[] = [];
  const pushOp = (op: Op) => {
    if (op.type === 'text' && isIdentityTextChange(op.change)) return;
    if (op.type === 'insert' && op.nodes.length === 0) return;
    if (op.type === 'attrs' && Object.keys(op.set).length === 0) return;
    if (
      op.type === 'move' &&
      (op.to.after === op.id || sameGap(op.from, op.to))
    ) {
      return;
    }
    const prev = ops.at(-1);
    if (
      prev &&
      prev.type === 'text' &&
      op.type === 'text' &&
      prev.id === op.id
    ) {
      const merged = composeTextChanges(prev.change, op.change);
      if (isIdentityTextChange(merged)) ops.pop();
      else ops[ops.length - 1] = { change: merged, id: op.id, type: 'text' };
      return;
    }
    if (
      prev &&
      prev.type === 'attrs' &&
      op.type === 'attrs' &&
      prev.id === op.id
    ) {
      const set: Record<string, unknown> = { ...prev.set, ...op.set };
      const was: Record<string, unknown> = { ...op.was, ...prev.was };
      ops[ops.length - 1] = { id: op.id, set, type: 'attrs', was };
      return;
    }
    ops.push(op);
  };
  for (const op of a.ops) pushOp(op);
  for (const op of b.ops) pushOp(op);
  return {
    base: a.base,
    effects: [...a.effects, ...b.effects],
    ops,
  };
}

function xfRaw(a: Op, b: Op, s: OpDoc, first: boolean): Op[] {
  const transformGap = (g: Gap): Gap | null => {
    if (b.type === 'remove') {
      if (g.parent === b.id || isInside(s, g.parent, b.id)) return null;
      if (g.after === b.id && ruleOn(1)) return prevGap(s, b.id);
    }
    if (b.type === 'move' && g.after === b.id && ruleOn(2)) {
      return prevGap(s, b.id);
    }
    if (b.type === 'join' && g.after === b.source && ruleOn(3)) {
      return prevGap(s, b.source);
    }
    if (b.type === 'split' && g.after === b.id && ruleOn(4)) {
      return { after: b.newId, parent: g.parent };
    }
    if (
      b.type === 'insert' &&
      b.nodes.length > 0 &&
      sameGap(b.to, g) &&
      !first &&
      ruleOn(5)
    ) {
      const lastInserted = b.nodes.at(-1);
      if (lastInserted) {
        return { after: requireExplicitId(lastInserted), parent: g.parent };
      }
    }
    if (
      b.type === 'move' &&
      sameGap(b.to, g) &&
      !first &&
      b.to.after !== b.id &&
      ruleOn(6)
    ) {
      return { after: b.id, parent: g.parent };
    }
    return g;
  };

  if (a.type === 'insert') {
    const to = transformGap(a.to);
    if (!to) return [];
    if (b.type === 'insert' && b.nodes.length > 0 && ruleOn(36)) {
      const bIds = new Set<NodeId>();
      const collectIds = (node: OpNode) => {
        if (node.id !== undefined) bIds.add(node.id);
        if (node.kind === 'container') {
          for (const c of node.children) collectIds(c);
        }
      };
      for (const bn of b.nodes) collectIds(bn);
      const hasDup = a.nodes.some((n) => n.id !== undefined && bIds.has(n.id));
      if (hasDup) {
        const out: Op[] = [];
        let cursorAfter = to.after;
        for (const n of a.nodes) {
          const nid = requireExplicitId(n);
          if (bIds.has(nid)) {
            if (first) {
              out.push({
                from: b.to,
                id: nid,
                to: { after: cursorAfter, parent: to.parent },
                type: 'move',
              });
              cursorAfter = nid;
            }
          } else {
            out.push({
              nodes: [n],
              to: { after: cursorAfter, parent: to.parent },
              type: 'insert',
            });
            cursorAfter = nid;
          }
        }
        return out;
      }
    }
    return [{ ...a, to }];
  }

  // Any non-insert op whose target node (or ancestor) is removed by `b` drops.
  if (b.type === 'remove' && (a.id === b.id || isInside(s, a.id, b.id))) {
    return [];
  }

  if (a.type === 'text') {
    if (b.type === 'text' && b.id === a.id) {
      const next = transformTextChange(a.change, b.change, first);
      return isIdentityTextChange(next)
        ? []
        : [{ change: next, id: a.id, type: 'text' }];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(8)) {
      const { left, right } = splitTextChangeAt(a.change, b.at);
      const out: Op[] = [];
      if (!isIdentityTextChange(right)) {
        out.push({ change: right, id: b.newId, type: 'text' });
      }
      if (!isIdentityTextChange(left)) {
        out.push({ change: left, id: a.id, type: 'text' });
      }
      return out;
    }
    if (b.type === 'join' && b.id === a.id && ruleOn(29)) {
      const srcNode = requireTextNode(s, b.source);
      const srcLen = contentLength(srcNode.content);
      const next = shiftTextChangeForJoinedTarget(a.change, b.at, srcLen);
      return isIdentityTextChange(next)
        ? []
        : [{ change: next, id: a.id, type: 'text' }];
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(9)) {
      const targetNode = requireTextNode(s, b.id);
      const targetLen = contentLength(targetNode.content);
      const next = wrapTextChangeForJoinedSource(
        a.change,
        b.at,
        targetLen - b.at
      );
      return isIdentityTextChange(next)
        ? []
        : [{ change: next, id: b.id, type: 'text' }];
    }
    return [a];
  }

  if (a.type === 'attrs') {
    if (b.type === 'attrs' && b.id === a.id) {
      const nextSet: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(a.set)) {
        const bTouched = Object.hasOwn(b.set, k);
        if (!bTouched || (first && ruleOn(10))) {
          nextSet[k] = v;
        }
      }
      return Object.keys(nextSet).length > 0
        ? [{ id: a.id, set: nextSet, type: 'attrs', was: {} }]
        : [];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(11)) {
      return [a, { id: b.newId, set: a.set, type: 'attrs', was: {} }];
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(12)) {
      return [];
    }
    return [a];
  }

  if (a.type === 'remove') {
    if (
      b.type === 'move' &&
      isInside(s, b.id, a.id) &&
      !isInside(applyOp(s, b), b.id, a.id) &&
      ruleOn(13)
    ) {
      return [a, { id: b.id, type: 'remove', was: a.was }];
    }
    if (
      b.type === 'move' &&
      b.id !== a.id &&
      !isInside(s, b.id, a.id) &&
      isInside(applyOp(s, b), b.id, a.id) &&
      ruleOn(14)
    ) {
      const sb = applyOp(s, b);
      return [{ from: b.to, id: b.id, to: prevGap(sb, a.id), type: 'move' }, a];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(15)) {
      return [a, { id: b.newId, type: 'remove', was: a.was }];
    }
    if (b.type === 'join') {
      const gone = (id: NodeId) => id === a.id || isInside(s, id, a.id);
      const srcLoc = requireNode(s, b.source);
      const srcNode = requireTextNode(s, b.source);
      const srcLen = contentLength(srcNode.content);
      if (gone(b.source) && !gone(b.id) && ruleOn(16)) {
        const targetNode = requireTextNode(s, b.id);
        const targetLenAfterJoin = contentLength(targetNode.content) + srcLen;
        return [
          ...(b.source === a.id ? [] : [a]),
          ...(srcLen > 0
            ? [
                {
                  change: makeTextChange(
                    targetLenAfterJoin,
                    b.at,
                    b.at + srcLen,
                    []
                  ),
                  id: b.id,
                  type: 'text' as const,
                },
              ]
            : []),
        ];
      }
      if (gone(b.id) && !gone(b.source) && ruleOn(17)) {
        return [
          {
            nodes: [cloneNodeWithExplicitIds(srcNode, srcLoc.id)],
            to: prevGap(s, b.source),
            type: 'insert',
          },
          a,
        ];
      }
    }
    return [a];
  }

  if (a.type === 'move') {
    if (b.type === 'move' && b.id === a.id) {
      if (!first && ruleOn(18)) return [];
      const to = transformGap(a.to);
      return to ? [{ from: b.to, id: a.id, to, type: 'move' }] : [];
    }
    if (b.type === 'move' && ruleOn(19)) {
      const t = applyOp(s, b);
      if (a.to.parent === a.id || isInside(t, a.to.parent, a.id)) {
        const bOrigFrom = prevGap(s, b.id);
        return first
          ? [{ from: b.to, id: b.id, to: bOrigFrom, type: 'move' }, a]
          : [];
      }
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(20)) {
      return [];
    }
    if (
      b.type === 'remove' &&
      (a.to.parent === b.id || isInside(s, a.to.parent, b.id))
    ) {
      return [
        {
          from: a.from,
          id: a.id,
          to: prevGap(applyOp(s, a), b.id),
          type: 'move',
        },
      ];
    }
    const to = transformGap(a.to);
    if (!to) return [];
    if (b.type === 'split' && b.id === a.id && ruleOn(25)) {
      return [
        { ...a, to },
        {
          from: { after: a.id, parent: a.from.parent },
          id: b.newId,
          to: { after: a.id, parent: to.parent },
          type: 'move',
        },
      ];
    }
    return [{ ...a, to }];
  }

  if (a.type === 'split') {
    if (b.type === 'attrs' && b.id === a.id && ruleOn(28)) {
      const mergedAttrs = applyAttrsPatch(a.attrs, b.set) ?? {};
      return [{ ...a, attrs: mergedAttrs }];
    }
    if (b.type === 'text' && b.id === a.id && ruleOn(21)) {
      const nextAt = mapSplitAtThroughSections(a.at, b.change.sections);
      return [{ ...a, at: nextAt }];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(22)) {
      if (a.at < b.at || (a.at === b.at && first)) return [a];
      return [{ ...a, at: a.at - b.at, id: b.newId }];
    }
    if (b.type === 'join' && b.id === a.id && a.at > b.at) {
      const srcNode = requireTextNode(s, b.source);
      return [{ ...a, at: a.at + contentLength(srcNode.content) }];
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(23)) {
      const origGap = prevGap(s, a.id);
      const srcNode = requireTextNode(s, a.id);
      const targetNode = requireTextNode(s, b.id);
      const srcLen = contentLength(srcNode.content);
      const targetLen = contentLength(targetNode.content);
      const restLen = srcLen - a.at;
      const tailLen = targetLen - b.at;
      const tail =
        tailLen > 0 ? sliceContent(targetNode.content, b.at, targetLen) : [];
      return [
        { ...a, at: a.at + b.at, id: b.id },
        ...(tailLen > 0
          ? [
              {
                change: makeTextChange(
                  restLen + tailLen,
                  restLen,
                  restLen + tailLen,
                  []
                ),
                id: a.newId,
                type: 'text' as const,
              },
              {
                change: makeTextChange(
                  a.at + b.at,
                  a.at + b.at,
                  a.at + b.at,
                  tail
                ),
                id: b.id,
                type: 'text' as const,
              },
            ]
          : []),
        { from: origGap, id: a.newId, to: origGap, type: 'move' },
      ];
    }
    return [a];
  }

  // a.type === 'join'
  if (
    b.type === 'remove' &&
    (b.id === a.source || isInside(s, a.source, b.id))
  ) {
    return [];
  }
  if (b.type === 'join' && b.source === a.id && b.id === a.source) {
    if (!first) return [];
    const meLoc = requireNode(s, a.id);
    const meNode = requireTextNode(s, a.id);
    const meLen = contentLength(meNode.content);
    const p = prevGap(s, a.id);
    const dstGap: Gap =
      p.after === a.source ? { after: a.source, parent: p.parent } : p;
    const bTargetLenAfter =
      contentLength(requireTextNode(s, b.id).content) + meLen;
    return [
      {
        nodes: [cloneNodeWithExplicitIds(meNode, meLoc.id)],
        to: dstGap,
        type: 'insert',
      },
      ...(meLen > 0
        ? [
            {
              change: makeTextChange(bTargetLenAfter, b.at, b.at + meLen, []),
              id: b.id,
              type: 'text' as const,
            },
          ]
        : []),
      a,
    ];
  }
  if (
    b.type === 'join' &&
    b.id === a.id &&
    b.source !== a.source &&
    ruleOn(30)
  ) {
    const bSrcLen = contentLength(requireTextNode(s, b.source).content);
    const shift = b.at < a.at || (b.at === a.at && !first);
    return [{ ...a, at: shift ? a.at + bSrcLen : a.at }];
  }
  if (b.type === 'join' && b.source === a.source) {
    if (b.id === a.id) {
      if (b.at === a.at || !first || !ruleOn(35)) return [];
      const srcNode = requireTextNode(s, a.source);
      const srcLen = contentLength(srcNode.content);
      if (srcLen === 0) return [];
      const targetLen = contentLength(requireTextNode(s, a.id).content);
      return [
        {
          change: makeTextChange(targetLen + srcLen, b.at, b.at + srcLen, []),
          id: a.id,
          type: 'text',
        },
        {
          change: makeTextChange(targetLen, a.at, a.at, srcNode.content),
          id: a.id,
          type: 'text',
        },
      ];
    }
    if (!first) return [];
    const srcNode = requireTextNode(s, a.source);
    const srcLen = contentLength(srcNode.content);
    if (srcLen === 0) return [];
    const bTargetLenAfter =
      contentLength(requireTextNode(s, b.id).content) + srcLen;
    const aTargetLen = contentLength(requireTextNode(s, a.id).content);
    return [
      {
        change: makeTextChange(bTargetLenAfter, b.at, b.at + srcLen, []),
        id: b.id,
        type: 'text',
      },
      {
        change: makeTextChange(aTargetLen, a.at, a.at, srcNode.content),
        id: a.id,
        type: 'text',
      },
    ];
  }
  if (b.type === 'join' && b.source === a.id && ruleOn(27)) {
    return [{ ...a, at: a.at + b.at, id: b.id }];
  }
  if (b.type === 'split' && b.id === a.id) {
    if (a.at < b.at) return [a];
    if (ruleOn(26)) return [{ ...a, at: a.at - b.at, id: b.newId }];
  }
  if (b.type === 'text' && b.id === a.id) {
    return [{ ...a, at: mapJoinAtThroughSections(a.at, b.change.sections) }];
  }
  return [a];
}

/** Transforms single op `a` so it applies after concurrent op `b` on base `s`. */
export function transformSingleOp(
  a: Op,
  b: Op,
  s: OpDoc,
  first: boolean
): Op[] {
  let st = applyOp(s, b);
  const out: Op[] = [];
  for (const raw of xfRaw(a, b, s, first)) {
    let op = raw;
    if (op.type === 'move') {
      const from = prevGap(st, op.id);
      if (op.to.after === op.id || sameGap(op.to, from)) continue;
      op = { ...op, from };
    } else if (op.type === 'remove') {
      const loc = requireNode(st, op.id);
      op = {
        id: op.id,
        type: 'remove',
        was: {
          gap: prevGap(st, op.id),
          node: cloneNodeWithExplicitIds(loc.node, loc.id),
        },
      };
    } else if (op.type === 'attrs') {
      const loc = requireNode(st, op.id);
      op = {
        id: op.id,
        set: op.set,
        type: 'attrs',
        was: captureWasAttrs(loc.node.attrs, op.set),
      };
    } else if (op.type === 'text' && isIdentityTextChange(op.change)) {
      continue;
    }
    st = applyOp(st, op);
    out.push(op);
  }
  return out;
}

/** Transforms two op lists `(A, B)` authored on common base `s` via the 2D OT grid. */
export function transformOpLists(
  aOps: readonly Op[],
  bOps: readonly Op[],
  base: OpDoc,
  aFirst: boolean
): readonly [Op[], Op[]] {
  if (aOps.length === 0 || bOps.length === 0) {
    return [[...aOps], [...bOps]];
  }
  if (aOps.length === 1 && bOps.length === 1) {
    const aPrime = transformSingleOp(aOps[0], bOps[0], base, aFirst);
    const bPrime = transformSingleOp(bOps[0], aOps[0], base, !aFirst);
    return [aPrime, bPrime];
  }
  if (aOps.length > 1) {
    const [a1, b1] = transformOpLists([aOps[0]], bOps, base, aFirst);
    const [a2, b2] = transformOpLists(
      aOps.slice(1),
      b1,
      applyOp(base, aOps[0]),
      aFirst
    );
    return [[...a1, ...a2], b2];
  }
  const [a1, b1] = transformOpLists(aOps, [bOps[0]], base, aFirst);
  const [a2, b2] = transformOpLists(
    a1,
    bOps.slice(1),
    applyOp(base, bOps[0]),
    aFirst
  );
  return [a2, [...b1, ...b2]];
}

/**
 * Transforms ChangeSet `a` against concurrent ChangeSet `b` on common `base`.
 * `order === 'before'` gives `a` priority on ties; `'after'` gives `b` priority.
 */
export function transform(
  a: ChangeSet,
  b: ChangeSet,
  base: OpDoc,
  order: 'after' | 'before'
): ChangeSet {
  const [aPrime] = transformOpLists(a.ops, b.ops, base, order === 'before');
  return {
    base: b.base,
    effects: a.effects,
    ops: aPrime,
  };
}

/** Maps a text point across a ChangeSet. Returns `null` if the containing block was removed. */
export function mapPoint(
  point: OpPoint,
  change: ChangeSet,
  side: -1 | 1,
  before?: OpDoc
): OpPoint | null {
  let cur: OpPoint | null = point;
  let doc = before;
  for (const op of change.ops) {
    if (!cur) return null;
    switch (op.type) {
      case 'text': {
        if (op.id === cur.id) {
          cur = {
            id: cur.id,
            offset: mapOffsetThroughSections(
              cur.offset,
              op.change.sections,
              side
            ),
          };
        }
        break;
      }
      case 'remove': {
        if (op.id === cur.id || (doc && isInside(doc, cur.id, op.id))) {
          cur = null;
        }
        break;
      }
      case 'split': {
        if (
          op.id === cur.id &&
          (cur.offset > op.at || (cur.offset === op.at && side > 0))
        ) {
          cur = { id: op.newId, offset: cur.offset - op.at };
        }
        break;
      }
      case 'join': {
        if (op.source === cur.id) {
          cur = { id: op.id, offset: op.at + cur.offset };
        } else if (
          op.id === cur.id &&
          doc &&
          (cur.offset > op.at || (cur.offset === op.at && side > 0))
        ) {
          const src = findNode(doc, op.source);
          const srcLen =
            src?.node.kind === 'text' ? contentLength(src.node.content) : 0;
          cur = { id: cur.id, offset: cur.offset + srcLen };
        }
        break;
      }
      case 'attrs':
      case 'insert':
      case 'move': {
        break;
      }
    }
    if (doc) doc = applyOp(doc, op);
  }
  return cur;
}

export interface ProjectedTableCell {
  readonly colId: NodeId;
  readonly nodes: readonly OpContainerNode[];
}

export interface ProjectedTableGrid {
  readonly columns: readonly NodeId[];
  readonly rows: ReadonlyArray<
    Readonly<{
      readonly cells: readonly ProjectedTableCell[];
      readonly rowId: NodeId;
    }>
  >;
}

/**
 * Projects a sparse column-ID table container (`children: [table_columns, ...table_row]`)
 * into a guaranteed rectangular grid where missing cells resolve to empty slots.
 */
export function projectSparseTable(
  table: OpContainerNode,
  tableId: NodeId
): ProjectedTableGrid {
  const withPref = withImplicitPrefix(table, tableId);
  let columns: NodeId[] = [];
  const rowNodes: Array<{
    readonly id: NodeId;
    readonly node: OpContainerNode;
  }> = [];

  for (let i = 0; i < withPref.children.length; i += 1) {
    const child = withPref.children[i];
    const cid = resolveChildId(withPref, tableId, i);
    if (child.kind !== 'container') continue;
    const childWithPref = withImplicitPrefix(child, cid);
    if (childWithPref.type === 'table_columns') {
      columns = childWithPref.children.map((_, ci) =>
        resolveChildId(childWithPref, cid, ci)
      );
    } else if (childWithPref.type === 'table_row') {
      rowNodes.push({ id: cid, node: childWithPref });
    }
  }

  const rows = rowNodes.map(({ id: rowId, node: row }) => {
    const byCol = new Map<NodeId, OpContainerNode[]>();
    for (let i = 0; i < row.children.length; i += 1) {
      const cell = row.children[i];
      if (cell.kind !== 'container' || cell.type !== 'table_cell') continue;
      const cellId = resolveChildId(row, rowId, i);
      const colId = cell.attrs?.colId as NodeId | undefined;
      if (!colId) continue;
      let bucket = byCol.get(colId);
      if (!bucket) {
        bucket = [];
        byCol.set(colId, bucket);
      }
      bucket.push(withImplicitPrefix(cell, cellId));
    }
    return {
      cells: columns.map((colId) => ({
        colId,
        nodes: byCol.get(colId) ?? [],
      })),
      rowId,
    };
  });

  return { columns, rows };
}

export function isSparseTableRectangular(
  table: OpContainerNode,
  tableId: NodeId
): boolean {
  const grid = projectSparseTable(table, tableId);
  return grid.rows.every((r) => r.cells.length === grid.columns.length);
}

export interface OpEventId {
  readonly actor: string;
  readonly seq: number;
}

export interface OpEventSpan {
  readonly actor: string;
  readonly ops: readonly Op[];
  readonly parents: readonly OpEventId[];
  readonly seq: number;
}

function opEventKey(id: OpEventId): string {
  return `${id.actor}:${id.seq}`;
}

function compareOpEventIds(a: OpEventId, b: OpEventId): number {
  if (a.actor !== b.actor) return a.actor < b.actor ? -1 : 1;
  return a.seq - b.seq;
}

function topologicalOrderOpSpans(spans: readonly OpEventSpan[]): OpEventSpan[] {
  const byKey = new Map<string, OpEventSpan>();
  for (const s of spans) {
    byKey.set(opEventKey({ actor: s.actor, seq: s.seq }), s);
  }
  const unique = [...byKey.values()];
  const depthMemo = new Map<string, number>();
  const getDepth = (span: OpEventSpan, visiting: Set<string>): number => {
    const key = opEventKey({ actor: span.actor, seq: span.seq });
    const cached = depthMemo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    let maxParent = -1;
    for (const p of span.parents) {
      const parentSpan = byKey.get(opEventKey(p));
      if (parentSpan && parentSpan !== span) {
        const d = getDepth(parentSpan, visiting);
        if (d > maxParent) maxParent = d;
      }
    }
    visiting.delete(key);
    const depth = maxParent + 1;
    depthMemo.set(key, depth);
    return depth;
  };
  const visiting = new Set<string>();
  for (const s of unique) getDepth(s, visiting);
  return unique.sort((a, b) => {
    const da = depthMemo.get(opEventKey({ actor: a.actor, seq: a.seq })) ?? 0;
    const db = depthMemo.get(opEventKey({ actor: b.actor, seq: b.seq })) ?? 0;
    if (da !== db) return da - db;
    return compareOpEventIds(
      { actor: a.actor, seq: a.seq },
      { actor: b.actor, seq: b.seq }
    );
  });
}

function partitionOpCriticalWindows(
  ordered: readonly OpEventSpan[]
): Array<readonly OpEventSpan[]> {
  if (ordered.length === 0) return [];
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < ordered.length; i += 1) {
    indexByKey.set(
      opEventKey({ actor: ordered[i].actor, seq: ordered[i].seq }),
      i
    );
  }
  const minParentFromSuffix = new Array<number>(ordered.length);
  let suffixMin = ordered.length;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    minParentFromSuffix[i] = suffixMin;
    const span = ordered[i];
    if (span.parents.length === 0) {
      suffixMin = -1;
    } else {
      for (const p of span.parents) {
        const idx = indexByKey.get(opEventKey(p));
        if (idx === undefined) suffixMin = -1;
        else if (idx < suffixMin) suffixMin = idx;
      }
    }
  }
  const windows: Array<readonly OpEventSpan[]> = [];
  const activeTips = new Set<number>();
  let windowStart = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    for (const p of ordered[i].parents) {
      const idx = indexByKey.get(opEventKey(p));
      if (idx !== undefined) activeTips.delete(idx);
    }
    activeTips.add(i);
    const isCritical =
      activeTips.size === 1 &&
      activeTips.has(i) &&
      (i === ordered.length - 1 || minParentFromSuffix[i] >= i);
    if (isCritical) {
      windows.push(ordered.slice(windowStart, i + 1));
      windowStart = i + 1;
    }
  }
  if (windowStart < ordered.length) windows.push(ordered.slice(windowStart));
  return windows;
}

/**
 * Replays an offline causal DAG of `OpEventSpan`s using Eg-walker critical-version
 * partitioning and downward-closed structural induction over `transformOpLists`.
 *
 * All transient state is discarded at each critical version boundary, preventing
 * steady-state tombstones and dangling-`after` references across arbitrary merge orders.
 */
export function replayOpDag(
  baseDoc: OpDoc,
  spans: readonly OpEventSpan[]
): {
  readonly criticalWindowCount: number;
  readonly doc: OpDoc;
  readonly frontiers: readonly OpEventId[];
} {
  if (spans.length === 0) {
    return { criticalWindowCount: 0, doc: baseDoc, frontiers: [] };
  }
  const ordered = topologicalOrderOpSpans(spans);
  const windows = partitionOpCriticalWindows(ordered);

  let doc = baseDoc;
  for (const win of windows) {
    if (win.length === 1) {
      doc = applyOps(doc, win[0].ops);
      continue;
    }
    const indexByKey = new Map<string, number>();
    for (let i = 0; i < win.length; i += 1) {
      indexByKey.set(opEventKey({ actor: win[i].actor, seq: win[i].seq }), i);
    }
    const ancestors: Array<Set<number>> = [];
    for (const span of win) {
      const set = new Set<number>();
      for (const p of span.parents) {
        const pIdx = indexByKey.get(opEventKey(p));
        if (pIdx === undefined) continue;
        set.add(pIdx);
        for (const g of ancestors[pIdx]) set.add(g);
      }
      ancestors.push(set);
    }
    const winsTie = (aIdx: number, bIdx: number): boolean =>
      compareOpEventIds(
        { actor: win[aIdx].actor, seq: win[aIdx].seq },
        { actor: win[bIdx].actor, seq: win[bIdx].seq }
      ) < 0;

    const opMemo = new Map<string, readonly Op[]>();
    const docMemo = new Map<string, OpDoc>();
    docMemo.set('', doc);

    const getDocForSet = (indices: readonly number[]): OpDoc => {
      const key = indices.join(',');
      const cached = docMemo.get(key);
      if (cached !== undefined) return cached;
      const last = indices.at(-1);
      if (last === undefined) return doc;
      const prev = indices.slice(0, -1);
      const prevDoc = getDocForSet(prev);
      const opsOnPrev = rebaseToSet(last, prev);
      const nextDoc = applyOps(prevDoc, opsOnPrev);
      docMemo.set(key, nextDoc);
      return nextDoc;
    };

    const rebaseToSet = (
      spanIdx: number,
      targetIndices: readonly number[]
    ): readonly Op[] => {
      const anc = ancestors[spanIdx];
      let lastConcurrentPos = -1;
      for (let k = targetIndices.length - 1; k >= 0; k -= 1) {
        if (!anc.has(targetIndices[k])) {
          lastConcurrentPos = k;
          break;
        }
      }
      if (lastConcurrentPos === -1) return win[spanIdx].ops;

      const cacheKey = `${spanIdx}|${targetIndices.join(',')}`;
      const cached = opMemo.get(cacheKey);
      if (cached !== undefined) return cached;

      const uIdx = targetIndices[lastConcurrentPos];
      const prevSet = targetIndices.filter(
        (_, pos) => pos !== lastConcurrentPos
      );
      const spanOnPrev = rebaseToSet(spanIdx, prevSet);
      if (spanOnPrev.length === 0) {
        opMemo.set(cacheKey, []);
        return [];
      }
      const uOnPrev = rebaseToSet(uIdx, prevSet);
      if (uOnPrev.length === 0) {
        opMemo.set(cacheKey, spanOnPrev);
        return spanOnPrev;
      }
      const prevDoc = getDocForSet(prevSet);
      const [transformed] = transformOpLists(
        spanOnPrev,
        uOnPrev,
        prevDoc,
        winsTie(spanIdx, uIdx)
      );
      opMemo.set(cacheKey, transformed);
      return transformed;
    };

    const appliedPrefix: number[] = [];
    for (let i = 0; i < win.length; i += 1) {
      const curOps = rebaseToSet(i, appliedPrefix);
      doc = applyOps(doc, curOps);
      appliedPrefix.push(i);
      docMemo.set(appliedPrefix.join(','), doc);
    }
    opMemo.clear();
    docMemo.clear();
  }

  const referenced = new Set<string>();
  for (const s of ordered) {
    for (const p of s.parents) referenced.add(opEventKey(p));
  }
  const frontiers: OpEventId[] = [];
  for (const s of ordered) {
    const id = { actor: s.actor, seq: s.seq };
    if (!referenced.has(opEventKey(id))) frontiers.push(id);
  }
  frontiers.sort(compareOpEventIds);

  return { criticalWindowCount: windows.length, doc, frontiers };
}

function canonicalizeNode(node: OpNode, id: NodeId): unknown {
  const attrs = normalizeAttrs(node.attrs);
  const sortedAttrs = attrs
    ? Object.entries(attrs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    : null;
  if (node.kind === 'text') {
    const normContent = normalizeInline(node.content).map((item) => {
      const marks = normalizeMarks(item.marks);
      const sortedMarks = marks
        ? Object.entries(marks).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        : null;
      if (item.kind === 'text') {
        return ['t', item.text, sortedMarks];
      }
      const a = normalizeAttrs(item.attrs);
      const sa = a
        ? Object.entries(a).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
        : null;
      return ['a', item.type, item.id ?? null, sa, sortedMarks];
    });
    return ['T', id, node.type, sortedAttrs, normContent];
  }
  const withPref = withImplicitPrefix(node, id);
  return [
    'C',
    id,
    withPref.type,
    sortedAttrs,
    withPref.children.map((c, idx) =>
      canonicalizeNode(c, resolveChildId(withPref, id, idx))
    ),
  ];
}

/** Deterministic structural fingerprint resolving all explicit & implicit NodeIds. */
export function canonicalOpDoc(doc: OpDoc): string {
  return JSON.stringify(canonicalizeNode(doc.root, doc.rootId));
}
