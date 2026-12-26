import { classifyMarkBoundary } from './op-container';
import {
  contentLength,
  normalizeTextChange,
  textChangeBaseLength,
} from './op-text-core';
import { type Inline, type MarkOp, ruleOn, type TextChange } from './op-types';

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
      // Mutant hook (rule 24): drop A's insert inside B's delete when disabled.
      if (hasB && !isRetainB && bDeletedSoFarInCurSection > 0 && !ruleOn(24)) {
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

export function mapSplitAtThroughSections(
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
        return posB;
      }
      if (posA + lenA <= splitAt) {
        posA += lenA;
        posB += lenB;
      } else if (posA < splitAt) {
        return posB + lenB;
      } else {
        return posB;
      }
    }
  }
  return posB;
}

export function mapJoinAtThroughSections(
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

export function splitTextChangeAt(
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

export function shiftTextChangeForJoinedTarget(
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

export function wrapTextChangeForJoinedSource(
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
