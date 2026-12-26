import { cloneValue, sameValue } from '../core/clone';
import {
  type Inline,
  type MarkOp,
  type Marks,
  normalizeAttrs,
  normalizeMarks,
  type TextChange,
} from './op-types';

function marksEqual(a: Marks | undefined, b: Marks | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return sameValue(a, b);
}

function isSurrogateSplit(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  const hi = text.charCodeAt(offset - 1);
  const lo = text.charCodeAt(offset);
  return hi >= 0xd8_00 && hi <= 0xdb_ff && lo >= 0xdc_00 && lo <= 0xdf_ff;
}

function inlineLength(item: Inline): number {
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
  else nextMarks[key] = cloneValue(value);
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

function normalizeMarkOps(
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
        sameValue(prev.value, val)
      ) {
        out[out.length - 1] = { from: prev.from, key, to, value: prev.value };
      } else {
        out.push({ from, key, to, value: cloneValue(val) });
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

function textChangeNewLength(change: TextChange): number {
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

function applyTextSections(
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
    if (prev && prev.to === pos && sameValue(prev.value, val)) {
      out[out.length - 1] = { from: prev.from, key, to: pos + len, value: val };
    } else {
      out.push({ from: pos, key, to: pos + len, value: cloneValue(val) });
    }
    pos += len;
  }
  return out;
}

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
    if (has1 && !cur1IsRetain && rem1B === 0) {
      if (rem1A > 0) {
        pushReplace(rem1A, []);
        rem1A = 0;
      }
      has1 = load1();
      continue;
    }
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

  if (n2.marks) {
    outMarks.push(...n2.marks);
  }

  return normalizeTextChange({
    inserted: outInserted,
    ...(outMarks.length > 0 ? { marks: outMarks } : {}),
    sections: outSections,
  });
}
