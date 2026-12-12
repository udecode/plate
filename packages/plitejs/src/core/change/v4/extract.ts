import { getDefined } from '../../../internal/get-defined';
import {
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../../../internal/root-location';
import {
  getRecordSetVersion,
  getValueRecords,
  hasValueRecords,
  readRecord,
  recordSetIds,
} from '../../record-store';
import { DocumentIndex } from '../document-index';
import { cloneJson, isRecord, jsonEqual, type JsonRecord } from '../json';
import { lazyRootOf, visitRootNames } from '../lazy-root';
import type {
  DocumentPropertyContext,
  DocumentSetPropertyResolver,
} from '../root-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  nodeProps,
} from '../tokens';
import {
  applyV4StepToState,
  createMutableV4State,
  fromV4TextStream,
  isTextBearingElement,
  type MutableV4State,
  toV4TextStream,
  type V4TextUnit,
} from './apply';
import { parseRecordMetaKey, readRecordMeta } from './record-steps';
import {
  isEmptyPropDelta,
  normalizeV4SetValues,
  subtractV4SetValues,
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4Place,
  type V4PropDelta,
  type V4RecordStep,
  type V4Step,
} from './types';

export type ExtractV4Options = Readonly<{
  allowPartialJoins?: boolean;
  indexedAfter?: ReadonlyMap<string, DocumentIndex>;
  indexedBefore?: ReadonlyMap<string, DocumentIndex>;
  isSetValued?: DocumentSetPropertyResolver;
}>;

const elementIdOf = (node: JsonNode): string | null =>
  isElementNode(node) && typeof node.id === 'string' && node.id.length > 0
    ? node.id
    : null;

const buildV4PropertyContext = (
  state: MutableV4State,
  elementId: string,
  rootName: string,
  path: readonly number[],
  placement: 'element' | 'text'
): DocumentPropertyContext => {
  const element = state.idMap.get(elementId)?.node;
  const type =
    element && typeof element.type === 'string' ? element.type : 'element';
  const ancestors: string[] = [];
  let cursor = state.idMap.get(elementId)?.parent ?? null;

  while (cursor) {
    ancestors.push(typeof cursor.type === 'string' ? cursor.type : 'element');
    const cid = elementIdOf(cursor);

    cursor = cid ? (state.idMap.get(cid)?.parent ?? null) : null;
  }

  return Object.freeze({
    ancestors,
    parent: placement === 'text' ? type : (ancestors[0] ?? null),
    path,
    placement,
    root: rootName === 'main' ? null : rootName,
    type,
  });
};

export const propDeltaBetween = (
  before: Readonly<JsonRecord>,
  after: Readonly<JsonRecord>,
  isSetValuedKey?: (key: string) => boolean
): V4PropDelta => {
  const set: JsonRecord = {};
  const unset: string[] = [];
  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

  for (const key of [...keys].sort()) {
    if (key === 'children' || key === 'text' || key === 'id') continue;
    const hadBefore = Object.hasOwn(before, key);
    const hasAfter = Object.hasOwn(after, key);
    const beforeVal = before[key];
    const afterVal = after[key];

    if (hadBefore && hasAfter && jsonEqual(beforeVal, afterVal)) continue;

    if (
      isSetValuedKey?.(key) &&
      (beforeVal === undefined || Array.isArray(beforeVal)) &&
      (afterVal === undefined || Array.isArray(afterVal))
    ) {
      const beforeArr = Array.isArray(beforeVal) ? beforeVal : [];
      const afterArr = Array.isArray(afterVal) ? afterVal : [];
      const added = subtractV4SetValues(afterArr, beforeArr);
      const removed = subtractV4SetValues(beforeArr, afterArr);

      if (added.length > 0) add[key] = normalizeV4SetValues(added);
      if (removed.length > 0) remove[key] = normalizeV4SetValues(removed);
      continue;
    }

    if (!hasAfter) unset.push(key);
    else set[key] = cloneJson(afterVal);
  }

  return {
    ...(Object.keys(add).length > 0 ? { add } : {}),
    ...(Object.keys(remove).length > 0 ? { remove } : {}),
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.length > 0 ? { unset } : {}),
  };
};

const collectAllIds = (
  nodes: readonly JsonNode[],
  out = new Set<string>()
): Set<string> => {
  for (const node of nodes) {
    const id = elementIdOf(node);

    if (id !== null) out.add(id);
    if (isElementNode(node)) collectAllIds(node.children, out);
  }

  return out;
};

const collectAllIdsInValue = (value: JsonEditorValue): Set<string> => {
  const out = collectAllIds(value.children);

  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      const nodes = readNamedRootChildren(value.roots, root);

      if (nodes) collectAllIds(nodes, out);
    }
  }

  return out;
};

const stripLiveDescendants = (
  node: JsonElementNode,
  liveIds: Readonly<{ has: (id: string) => boolean }>
): JsonElementNode => {
  const children: JsonNode[] = [];

  for (const child of node.children) {
    if (!isElementNode(child)) {
      children.push(cloneJson(child));
      continue;
    }
    const childId = elementIdOf(child);

    if (childId !== null && liveIds.has(childId)) continue;
    children.push(stripLiveDescendants(child, liveIds));
  }

  return { ...cloneJson(nodeProps(node)), children };
};

type AlignedRun =
  | Readonly<{ aStart: number; bStart: number; kind: 'equal'; len: number }>
  | Readonly<{ kind: 'delete'; len: number }>
  | Readonly<{ aStart: number; kind: 'insert'; len: number }>;

const mergeAdjacentRuns = (runs: readonly AlignedRun[]): AlignedRun[] => {
  const merged: AlignedRun[] = [];

  for (const run of runs) {
    const prev = merged.at(-1);

    if (
      prev?.kind === run.kind &&
      (prev.kind !== 'equal' ||
        (prev.bStart + prev.len === (run as typeof prev).bStart &&
          prev.aStart + prev.len === (run as typeof prev).aStart)) &&
      (prev.kind !== 'insert' ||
        prev.aStart + prev.len === (run as typeof prev).aStart)
    ) {
      merged[merged.length - 1] = { ...prev, len: prev.len + run.len };
    } else {
      merged.push(run);
    }
  }

  return merged;
};

const unitAnchorKey = (unit: V4TextUnit): string =>
  unit.kind === 'char' ? unit.ch : `\u0000${elementIdOf(unit.node) ?? ''}`;

const myersLinearAlign = (
  bUnits: readonly V4TextUnit[],
  aUnits: readonly V4TextUnit[],
  eq: (bi: number, ai: number) => boolean,
  maxD: number
): AlignedRun[] => {
  const out: AlignedRun[] = [];
  const halfCap = Math.ceil(maxD / 2) + 2;
  const vf = new Int32Array(2 * halfCap + 1);
  const vb = new Int32Array(2 * halfCap + 1);

  const splitByAnchor = (b0: number, b1: number, a0: number, a1: number) => {
    const kGram = 8;

    if (b1 - b0 < kGram || a1 - a0 < kGram) return null;
    const bIndex = new Map<string, number>();

    for (let i = b0; i <= b1 - kGram; i += 1) {
      let sig = '';

      for (let j = 0; j < kGram; j += 1) {
        sig += unitAnchorKey(getDefined(bUnits[i + j]));
      }
      bIndex.set(sig, bIndex.has(sig) ? -1 : i);
    }
    let bestLen = 0;
    let bestB = -1;
    let bestA = -1;

    for (let ai = a0; ai <= a1 - kGram; ai += 1) {
      let sig = '';

      for (let j = 0; j < kGram; j += 1) {
        sig += unitAnchorKey(getDefined(aUnits[ai + j]));
      }
      const bi = bIndex.get(sig);

      if (bi === undefined || bi < 0) continue;
      let l = 0;

      while (bi + l < b1 && ai + l < a1 && eq(bi + l, ai + l)) l += 1;
      if (l < kGram) continue;
      let back = 0;

      while (
        bi - back > b0 &&
        ai - back > a0 &&
        eq(bi - back - 1, ai - back - 1)
      ) {
        back += 1;
      }
      if (l + back > bestLen) {
        bestLen = l + back;
        bestB = bi - back;
        bestA = ai - back;
      }
      ai += l - 1;
    }

    return bestLen >= kGram ? { aIdx: bestA, bIdx: bestB, len: bestLen } : null;
  };

  const recurse = (bStart: number, b1: number, aStart: number, a1: number) => {
    let b0 = bStart;
    let a0 = aStart;
    let pre = 0;

    while (b0 + pre < b1 && a0 + pre < a1 && eq(b0 + pre, a0 + pre)) pre += 1;
    if (pre > 0) {
      out.push({ aStart: a0, bStart: b0, kind: 'equal', len: pre });
      b0 += pre;
      a0 += pre;
    }

    let suf = 0;

    while (b1 - suf > b0 && a1 - suf > a0 && eq(b1 - 1 - suf, a1 - 1 - suf)) {
      suf += 1;
    }
    const bTrimEnd = b1 - suf;
    const aTrimEnd = a1 - suf;
    const n = bTrimEnd - b0;
    const m = aTrimEnd - a0;

    if (n === 0 || m === 0) {
      if (n > 0) out.push({ kind: 'delete', len: n });
      if (m > 0) out.push({ aStart: a0, kind: 'insert', len: m });
      if (suf > 0) {
        out.push({
          aStart: aTrimEnd,
          bStart: bTrimEnd,
          kind: 'equal',
          len: suf,
        });
      }
      return;
    }

    const delta = n - m;
    const odd = (delta & 1) !== 0;
    const limit = Math.min(Math.ceil((n + m) / 2), Math.ceil(maxD / 2));
    const off = limit + 1;

    vf[off + 1] = 0;
    vb[off + 1] = 0;

    let sx = -1;
    let sy = -1;
    let ex = -1;
    let ey = -1;

    for (let d = 0; d <= limit && sx === -1; d += 1) {
      for (let k = -d; k <= d; k += 2) {
        let x =
          k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1])
            ? vf[off + k + 1]
            : vf[off + k - 1] + 1;
        let y = x - k;
        const startX = x;
        const startY = y;

        while (x < n && y < m && eq(b0 + x, a0 + y)) {
          x += 1;
          y += 1;
        }
        vf[off + k] = x;

        if (odd) {
          const rk = delta - k;

          if (rk >= -(d - 1) && rk <= d - 1 && x + vb[off + rk] >= n) {
            sx = startX;
            sy = startY;
            ex = x;
            ey = y;
            break;
          }
        }
      }
      if (sx !== -1) break;

      for (let rk = -d; rk <= d; rk += 2) {
        let rx =
          rk === -d || (rk !== d && vb[off + rk - 1] < vb[off + rk + 1])
            ? vb[off + rk + 1]
            : vb[off + rk - 1] + 1;
        let ry = rx - rk;
        const startRx = rx;
        const startRy = ry;

        while (rx < n && ry < m && eq(bTrimEnd - 1 - rx, aTrimEnd - 1 - ry)) {
          rx += 1;
          ry += 1;
        }
        vb[off + rk] = rx;

        if (!odd) {
          const fk = delta - rk;

          if (fk >= -d && fk <= d && vf[off + fk] + rx >= n) {
            sx = n - rx;
            sy = m - ry;
            ex = n - startRx;
            ey = m - startRy;
            break;
          }
        }
      }
    }

    if (
      sx === -1 ||
      (sx === 0 && sy === 0 && ex === 0 && ey === 0) ||
      (sx === n && sy === m && ex === n && ey === m)
    ) {
      const anchor = splitByAnchor(b0, bTrimEnd, a0, aTrimEnd);

      if (anchor) {
        recurse(b0, anchor.bIdx, a0, anchor.aIdx);
        out.push({
          aStart: anchor.aIdx,
          bStart: anchor.bIdx,
          kind: 'equal',
          len: anchor.len,
        });
        recurse(
          anchor.bIdx + anchor.len,
          bTrimEnd,
          anchor.aIdx + anchor.len,
          aTrimEnd
        );
      } else {
        if (n > 0) out.push({ kind: 'delete', len: n });
        if (m > 0) out.push({ aStart: a0, kind: 'insert', len: m });
      }
    } else {
      recurse(b0, b0 + sx, a0, a0 + sy);
      if (ex > sx) {
        out.push({
          aStart: a0 + sy,
          bStart: b0 + sx,
          kind: 'equal',
          len: ex - sx,
        });
      }
      recurse(b0 + ex, bTrimEnd, a0 + ey, aTrimEnd);
    }

    if (suf > 0) {
      out.push({ aStart: aTrimEnd, bStart: bTrimEnd, kind: 'equal', len: suf });
    }
  };

  recurse(0, bUnits.length, 0, aUnits.length);

  return mergeAdjacentRuns(out);
};

const slideEqualSplit = (
  len1: number,
  total: number,
  canSlideRight: (t: number) => boolean,
  canSlideLeft: (t: number) => boolean,
  exactGain: (t: number) => number
): number => {
  let maxLeft = len1;

  while (maxLeft < total && canSlideRight(maxLeft)) maxLeft += 1;
  let minRight = len1;

  while (minRight > 0 && canSlideLeft(minRight - 1)) minRight -= 1;

  let score = 0;
  let bestScore = 0;
  let bestT = minRight;
  let scoreAtOrig = 0;

  for (let t = minRight; t < maxLeft; t += 1) {
    if (t === len1) scoreAtOrig = score;
    score += exactGain(t);
    if (score > bestScore) {
      bestScore = score;
      bestT = t + 1;
    }
  }
  if (maxLeft === len1) scoreAtOrig = score;

  return bestScore <= scoreAtOrig ? len1 : bestT;
};

const extractTextElementDiff = (
  targetId: string,
  beforeNode: JsonElementNode,
  afterNode: JsonElementNode,
  steps: V4Step[],
  isSetValuedForText?: (key: string) => boolean,
  liveIds?: Readonly<{ has: (id: string) => boolean }>,
  movedInlineIds?: ReadonlySet<string>
) => {
  const pushFormat = (
    beforeMarks: JsonRecord,
    afterMarks: JsonRecord,
    offset: number,
    length: number
  ) => {
    const delta = propDeltaBetween(beforeMarks, afterMarks, isSetValuedForText);

    if (!isEmptyPropDelta(delta)) {
      steps.push({
        ...delta,
        length,
        offset,
        op: 'format_text',
        target: targetId,
      });
    }
  };

  // Single text-leaf fast path avoids allocating V4TextUnit streams.
  if (
    beforeNode.children.length === 1 &&
    afterNode.children.length === 1 &&
    isTextNode(beforeNode.children[0]) &&
    isTextNode(afterNode.children[0])
  ) {
    const { text: bText, ...bMarks } = beforeNode.children[0];
    const { text: aText, ...aMarks } = afterNode.children[0];

    if (jsonEqual(bMarks, aMarks)) {
      if (bText === aText) return;
      let pre = 0;
      const minLen = Math.min(bText.length, aText.length);

      while (pre < minLen && bText.charCodeAt(pre) === aText.charCodeAt(pre)) {
        pre += 1;
      }
      let suf = 0;

      while (
        suf < minLen - pre &&
        bText.charCodeAt(bText.length - 1 - suf) ===
          aText.charCodeAt(aText.length - 1 - suf)
      ) {
        suf += 1;
      }
      const delLen = bText.length - pre - suf;

      if (delLen > 0) {
        steps.push({
          length: delLen,
          offset: pre,
          op: 'delete_text',
          target: targetId,
        });
      }
      const insText = aText.slice(pre, aText.length - suf);

      if (insText.length > 0) {
        steps.push({
          ...(Object.keys(aMarks).length > 0
            ? { marks: cloneJson(aMarks) }
            : {}),
          offset: pre,
          op: 'insert_text',
          target: targetId,
          text: insText,
        });
      } else if (
        aText.length === 0 &&
        delLen > 0 &&
        Object.keys(aMarks).length > 0
      ) {
        pushFormat({}, aMarks, 0, 0);
      }
      return;
    }

    if (bText === aText) {
      pushFormat(bMarks, aMarks, 0, bText.length);
      return;
    }
  }

  const beforeStream = toV4TextStream(beforeNode.children);
  const afterStream = toV4TextStream(afterNode.children);
  const stepsBeforeDiff = steps.length;

  if (beforeStream.units.length === 0 && afterStream.units.length === 0) {
    pushFormat(
      beforeStream.emptyLeafMarks ?? {},
      afterStream.emptyLeafMarks ?? {},
      0,
      0
    );
    return;
  }

  const gainsAuthoredInsert = (
    left: V4TextUnit,
    right: V4TextUnit
  ): boolean => {
    if (left.kind !== 'char' || right.kind !== 'char') return false;
    const afterAuthored = right.marks.authored;

    if (!Array.isArray(afterAuthored)) return false;
    const beforeAuthored = left.marks.authored;

    return afterAuthored.some(
      (entry) =>
        isRecord(entry) &&
        entry.kind === 'insert' &&
        (!Array.isArray(beforeAuthored) ||
          !beforeAuthored.some((prev) => jsonEqual(prev, entry)))
    );
  };

  const sameUnitChar = (left: V4TextUnit, right: V4TextUnit): boolean =>
    left.kind === right.kind &&
    (left.kind === 'inline'
      ? left.node.id === (right as typeof left).node.id
      : left.ch === (right as typeof left).ch);

  const sameExactUnit = (left: V4TextUnit, right: V4TextUnit): boolean =>
    left.kind === right.kind &&
    (left.kind === 'char'
      ? left.ch === (right as typeof left).ch &&
        jsonEqual(left.marks, (right as typeof left).marks)
      : left.node.id === (right as typeof left).node.id);

  const sameExactNodeUnits = (
    a: readonly V4TextUnit[],
    b: readonly V4TextUnit[]
  ) =>
    a.length === b.length &&
    a.every((left, i) => {
      const right = getDefined(b[i]);

      return (
        left.kind === right.kind &&
        (left.kind === 'char'
          ? left.ch === (right as typeof left).ch &&
            jsonEqual(left.marks, (right as typeof left).marks)
          : jsonEqual(left.node, (right as typeof left).node))
      );
    });

  const emitFormatRuns = (
    beforeStart: number,
    afterStart: number,
    count: number,
    outputOffset: number
  ) => {
    const deltaAt = (idx: number) => {
      const left = beforeStream.units[beforeStart + idx];
      const right = afterStream.units[afterStart + idx];

      return left.kind === 'char' && right.kind === 'char'
        ? propDeltaBetween(left.marks, right.marks, isSetValuedForText)
        : null;
    };

    for (let i = 0; i < count;) {
      const delta = deltaAt(i);

      if (!delta || isEmptyPropDelta(delta)) {
        i += 1;
        continue;
      }
      const start = i;

      i += 1;
      while (i < count && jsonEqual(deltaAt(i), delta)) i += 1;
      steps.push({
        ...delta,
        length: i - start,
        offset: outputOffset + start,
        op: 'format_text',
        target: targetId,
      });
    }
  };

  let prefix = 0;
  const minLen = Math.min(beforeStream.units.length, afterStream.units.length);

  while (
    prefix < minLen &&
    sameExactUnit(beforeStream.units[prefix], afterStream.units[prefix])
  ) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < minLen - prefix &&
    sameExactUnit(
      beforeStream.units[beforeStream.units.length - 1 - suffix],
      afterStream.units[afterStream.units.length - 1 - suffix]
    )
  ) {
    suffix += 1;
  }

  const deleteLen = beforeStream.units.length - prefix - suffix;
  const insertSlice = afterStream.units.slice(
    prefix,
    afterStream.units.length - suffix
  );

  // Preserve identity of any inline element moved within the same text-bearing parent.
  if (deleteLen > 0 && insertSlice.length > 0) {
    const beforeInlinePos = new Map<string, number>();

    for (let i = prefix; i < prefix + deleteLen; i += 1) {
      const unit = beforeStream.units[i];
      const id = unit?.kind === 'inline' ? elementIdOf(unit.node) : null;

      if (id !== null && !movedInlineIds?.has(id)) beforeInlinePos.set(id, i);
    }

    if (beforeInlinePos.size > 0) {
      for (let i = 0; i < insertSlice.length; i += 1) {
        const unit = insertSlice[i];
        const id = unit?.kind === 'inline' ? elementIdOf(unit.node) : null;
        const bPos = id !== null ? beforeInlinePos.get(id) : undefined;

        if (id !== null && bPos !== undefined && bPos !== prefix + i) {
          const targetOffset = Math.min(
            prefix + i,
            beforeStream.units.length - 1
          );

          steps.push({
            id,
            op: 'move_node',
            to: { id: targetId, offset: targetOffset },
          });
          const nextUnits = beforeStream.units.slice();
          const [movedUnit] = nextUnits.splice(bPos, 1);

          nextUnits.splice(targetOffset, 0, movedUnit);
          const nextMoved = new Set(movedInlineIds);

          nextMoved.add(id);
          extractTextElementDiff(
            targetId,
            {
              ...beforeNode,
              children: fromV4TextStream(
                nextUnits,
                beforeStream.emptyLeafMarks
              ),
            },
            afterNode,
            steps,
            isSetValuedForText,
            liveIds,
            nextMoved
          );
          return;
        }
      }
    }
  }

  let handledInlineWrap = false;

  if (
    deleteLen > 0 &&
    insertSlice.length === 1 &&
    insertSlice[0]?.kind === 'inline' &&
    isTextBearingElement(insertSlice[0].node) &&
    sameExactNodeUnits(
      toV4TextStream(insertSlice[0].node.children).units,
      beforeStream.units.slice(prefix, prefix + deleteLen)
    )
  ) {
    steps.push({
      length: deleteLen,
      node: { ...cloneJson(nodeProps(insertSlice[0].node)), children: [] },
      offset: prefix,
      op: 'wrap_inline',
      target: targetId,
    });
    handledInlineWrap = true;
  } else if (deleteLen === 1) {
    const candidate = beforeStream.units[prefix];
    const inlineId =
      candidate?.kind === 'inline' && isTextBearingElement(candidate.node)
        ? elementIdOf(candidate.node)
        : null;

    if (
      inlineId !== null &&
      sameExactNodeUnits(
        toV4TextStream((candidate as { node: JsonElementNode }).node.children)
          .units,
        insertSlice
      )
    ) {
      steps.push({ id: inlineId, op: 'unwrap_inline', parent: targetId });
      handledInlineWrap = true;
    }
  }

  if (!handledInlineWrap) {
    const bMid = beforeStream.units.slice(prefix, prefix + deleteLen);
    const aMid = insertSlice;
    const deletedInlineIds = new Set<string>();

    const pushInsertSlice = (
      units: readonly V4TextUnit[],
      start: number,
      end: number,
      startOffset: number
    ): number => {
      let cursor = startOffset;

      for (let i = start; i < end;) {
        const unit = getDefined(units[i]);

        if (unit.kind === 'inline') {
          const inlineId = elementIdOf(unit.node);

          steps.push(
            inlineId !== null &&
              liveIds?.has(inlineId) &&
              !deletedInlineIds.has(inlineId)
              ? {
                  id: inlineId,
                  op: 'move_node',
                  to: { id: targetId, offset: cursor },
                }
              : {
                  node: cloneJson(unit.node),
                  op: 'insert_node',
                  to: { id: targetId, offset: cursor },
                }
          );
          cursor += 1;
          i += 1;
          continue;
        }

        const { marks } = unit;
        let text = unit.ch;
        let nextIdx = i + 1;

        while (nextIdx < end) {
          const next = units[nextIdx];

          if (next?.kind !== 'char' || !jsonEqual(next.marks, marks)) break;
          text += next.ch;
          nextIdx += 1;
        }
        steps.push({
          ...(Object.keys(marks).length > 0 ? { marks: cloneJson(marks) } : {}),
          offset: cursor,
          op: 'insert_text',
          target: targetId,
          text,
        });
        cursor += nextIdx - i;
        i = nextIdx;
      }

      return cursor;
    };

    if (bMid.length > 0 && aMid.length > 0) {
      const legalUnitEq = (bi: number, ai: number) =>
        sameUnitChar(bMid[bi], aMid[ai]) &&
        !gainsAuthoredInsert(bMid[bi], aMid[ai]);
      const rawRuns = myersLinearAlign(bMid, aMid, legalUnitEq, 4096);
      const tieBroken: AlignedRun[] = [];
      let bCursor = 0;

      for (let i = 0; i < rawRuns.length; i += 1) {
        const run = getDefined(rawRuns[i]);

        if (run.kind === 'equal') {
          tieBroken.push(run);
          bCursor = run.bStart + run.len;
          continue;
        }
        const left =
          tieBroken.at(-1)?.kind === 'equal'
            ? (tieBroken.at(-1) as Extract<AlignedRun, { kind: 'equal' }>)
            : null;
        const right =
          rawRuns[i + 1]?.kind === 'equal'
            ? (rawRuns[i + 1] as Extract<AlignedRun, { kind: 'equal' }>)
            : null;

        if (!left && !right) {
          tieBroken.push(run);
          if (run.kind === 'delete') bCursor += run.len;
          continue;
        }
        if (left) tieBroken.pop();
        if (right) i += 1;

        const len1 = left?.len ?? 0;
        const total = len1 + (right?.len ?? 0);
        const isInsert = run.kind === 'insert';
        const b0 = left
          ? left.bStart
          : isInsert
            ? getDefined(right).bStart
            : bCursor;
        const a0 = left
          ? left.aStart
          : isInsert
            ? run.aStart
            : getDefined(right).aStart;
        const bShift = isInsert ? 0 : run.len;
        const aShift = isInsert ? run.len : 0;
        const bestT = slideEqualSplit(
          len1,
          total,
          (t) => legalUnitEq(b0 + t, a0 + t),
          (t) => legalUnitEq(b0 + bShift + t, a0 + aShift + t),
          (t) =>
            (sameExactUnit(getDefined(bMid[b0 + t]), getDefined(aMid[a0 + t]))
              ? 1
              : 0) -
            (sameExactUnit(
              getDefined(bMid[b0 + bShift + t]),
              getDefined(aMid[a0 + aShift + t])
            )
              ? 1
              : 0)
        );

        if (bestT > 0) {
          tieBroken.push({ aStart: a0, bStart: b0, kind: 'equal', len: bestT });
        }
        tieBroken.push(
          isInsert
            ? { aStart: a0 + bestT, kind: 'insert', len: run.len }
            : { kind: 'delete', len: run.len }
        );
        if (total - bestT > 0) {
          tieBroken.push({
            aStart: a0 + aShift + bestT,
            bStart: b0 + bShift + bestT,
            kind: 'equal',
            len: total - bestT,
          });
        }
        bCursor = b0 + bShift + total;
      }

      let curOffset = prefix;
      let curB = 0;

      for (const run of mergeAdjacentRuns(tieBroken)) {
        if (run.kind === 'equal') {
          emitFormatRuns(
            prefix + run.bStart,
            prefix + run.aStart,
            run.len,
            curOffset
          );
          curOffset += run.len;
          curB = run.bStart + run.len;
        } else if (run.kind === 'delete') {
          for (let d = 0; d < run.len; d += 1) {
            const unit = bMid[curB + d];
            const id = unit?.kind === 'inline' ? elementIdOf(unit.node) : null;

            if (id !== null) deletedInlineIds.add(id);
          }
          curB += run.len;
          if (run.len > 0) {
            steps.push({
              length: run.len,
              offset: curOffset,
              op: 'delete_text',
              target: targetId,
            });
          }
        } else {
          curOffset = pushInsertSlice(
            aMid,
            run.aStart,
            run.aStart + run.len,
            curOffset
          );
        }
      }
    } else {
      if (deleteLen > 0) {
        for (let d = 0; d < deleteLen; d += 1) {
          const unit = beforeStream.units[prefix + d];
          const id = unit?.kind === 'inline' ? elementIdOf(unit.node) : null;

          if (id !== null) deletedInlineIds.add(id);
        }
        steps.push({
          length: deleteLen,
          offset: prefix,
          op: 'delete_text',
          target: targetId,
        });
      }
      if (insertSlice.length > 0) {
        pushInsertSlice(insertSlice, 0, insertSlice.length, prefix);
      }
    }
  }

  const hasMarkedEmpty = (children: readonly JsonNode[]) =>
    children.some(
      (c) =>
        !isElementNode(c) && c.text.length === 0 && Object.keys(c).length > 1
    );

  if (
    hasMarkedEmpty(beforeNode.children) ||
    hasMarkedEmpty(afterNode.children)
  ) {
    const collectEmpty = (children: readonly JsonNode[]) => {
      const byOffset = new Map<number, JsonRecord>();
      let cursor = 0;

      for (const child of children) {
        if (!isElementNode(child) && child.text.length === 0) {
          const { text: _t, ...rest } = child;

          byOffset.set(cursor, rest);
        } else {
          cursor += isElementNode(child) ? 1 : child.text.length;
        }
      }

      return byOffset;
    };
    const beforeEmpty = collectEmpty(beforeNode.children);
    const noPrior = steps.length === stepsBeforeDiff;
    const beforeLen = beforeStream.units.length;
    const afterLen = afterStream.units.length;

    for (const [afterOffset, afterMarks] of collectEmpty(afterNode.children)) {
      const beforeMarks =
        noPrior || afterOffset <= prefix
          ? (beforeEmpty.get(afterOffset) ?? {})
          : afterOffset >= afterLen - suffix
            ? (beforeEmpty.get(beforeLen - (afterLen - afterOffset)) ?? {})
            : {};

      pushFormat(beforeMarks, afterMarks, afterOffset, 0);
    }
  }

  if (
    afterStream.units.length === 0 &&
    afterStream.emptyLeafMarks &&
    Object.keys(afterStream.emptyLeafMarks).length > 0
  ) {
    pushFormat({}, afterStream.emptyLeafMarks, 0, 0);
  }
};

const indexForRootIfIndexed = (
  value: JsonEditorValue,
  root: string,
  provided?: ReadonlyMap<string, DocumentIndex>
): DocumentIndex | undefined => {
  const direct = provided?.get(root);

  if (direct) return direct;
  if (root === 'main') return lazyRootOf(value, 'children');
  if (value.roots && Object.hasOwn(value.roots, root)) {
    return lazyRootOf(value.roots, root);
  }

  return undefined;
};

const shiftTopLevelSteps = (
  steps: readonly V4Step[],
  offsets: ReadonlyMap<string, number>
): V4Step[] => {
  if (offsets.size === 0) return [...steps];

  return steps.map((step) => {
    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to
    ) {
      const offset = offsets.get(step.to.root) ?? 0;

      return offset === 0
        ? step
        : {
            ...step,
            to: { index: step.to.index + offset, root: step.to.root },
          };
    }

    return step;
  });
};

export const extractRegisterSteps = (
  before: JsonEditorValue,
  after: JsonEditorValue
): readonly V4RecordStep[] => {
  if (!hasValueRecords(after)) return [];

  const beforeStore = getValueRecords(before);
  const afterStore = getValueRecords(after);
  const steps: V4RecordStep[] = [];
  const beforeVer = getRecordSetVersion(beforeStore, V4_REGISTER_SET);
  const afterVer = getRecordSetVersion(afterStore, V4_REGISTER_SET);

  if (beforeVer !== afterVer) {
    for (const key of [
      ...new Set([...recordSetIds(beforeVer), ...recordSetIds(afterVer)]),
    ].sort()) {
      const bEntry = readRecord(beforeVer, key);
      const aEntry = readRecord(afterVer, key);

      if (jsonEqual(bEntry, aEntry)) continue;
      if (aEntry === undefined) {
        const bWriteId =
          isRecord(bEntry) && typeof bEntry.writeId === 'string'
            ? bEntry.writeId
            : 'extract';

        steps.push({
          action: 'drop',
          id: key,
          op: 'patch_record',
          recordSet: V4_REGISTER_SET,
          writeId: `${bWriteId}:drop`,
        });
      } else if (
        isRecord(aEntry) &&
        Object.hasOwn(aEntry, 'value') &&
        typeof aEntry.writeId === 'string'
      ) {
        steps.push({
          action: 'put',
          id: key,
          op: 'patch_record',
          record: { value: cloneJson(aEntry.value) },
          recordSet: V4_REGISTER_SET,
          writeId: aEntry.writeId,
        });
      }
    }
  }

  const beforeMetaVer = getRecordSetVersion(beforeStore, V4_RECORD_META_SET);
  const afterMetaVer = getRecordSetVersion(afterStore, V4_RECORD_META_SET);

  if (beforeMetaVer !== afterMetaVer) {
    for (const metaKey of [
      ...new Set([
        ...recordSetIds(beforeMetaVer),
        ...recordSetIds(afterMetaVer),
      ]),
    ].sort()) {
      const parsed = parseRecordMetaKey(metaKey);

      if (!parsed) continue;
      const { id, recordSet } = parsed;
      const bRec = readRecord(getRecordSetVersion(beforeStore, recordSet), id);
      const aRec = readRecord(getRecordSetVersion(afterStore, recordSet), id);
      const bMeta = readRecordMeta(beforeStore, recordSet, id);
      const aMeta = readRecordMeta(afterStore, recordSet, id);

      if (jsonEqual(bRec, aRec) && jsonEqual(bMeta, aMeta)) continue;
      if (aRec === undefined) {
        steps.push({
          action: 'drop',
          id,
          op: 'patch_record',
          recordSet,
          writeId: `${bMeta?.baseWriteId ?? 'extract'}:drop`,
        });
      } else {
        steps.push({
          action: 'put',
          ...(aMeta?.fields && Object.keys(aMeta.fields).length > 0
            ? { fieldWriteIds: aMeta.fields }
            : {}),
          id,
          op: 'patch_record',
          record: cloneJson(aRec),
          recordSet,
          writeId: aMeta?.baseWriteId ?? 'init',
        });
      }
    }
  }

  return steps;
};

const extractV4BetweenSparse = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  options: ExtractV4Options
): readonly V4Step[] | null => {
  const beforeRoots = new Set(visitRootNames(before.roots));
  const afterRoots = new Set(visitRootNames(after.roots));
  const allRoots = new Set<string>(['main', ...beforeRoots, ...afterRoots]);
  let hasIndexedRoot = false;
  const rootEntries = new Map<
    string,
    Readonly<{
      afterIndex?: DocumentIndex;
      beforeIndex?: DocumentIndex;
      inAfter: boolean;
      inBefore: boolean;
    }>
  >();

  for (const root of allRoots) {
    const inBefore = root === 'main' || beforeRoots.has(root);
    const inAfter = root === 'main' || afterRoots.has(root);
    const beforeIndex = inBefore
      ? indexForRootIfIndexed(before, root, options.indexedBefore)
      : undefined;
    const afterIndex = inAfter
      ? indexForRootIfIndexed(after, root, options.indexedAfter)
      : undefined;

    if (beforeIndex || afterIndex) hasIndexedRoot = true;
    rootEntries.set(root, { afterIndex, beforeIndex, inAfter, inBefore });
  }
  if (!hasIndexedRoot) return null;

  const changedRoots: Array<
    Readonly<{
      afterSlices: ReadonlyArray<readonly JsonNode[]>;
      beforeSlices: ReadonlyArray<readonly JsonNode[]>;
      offsets: readonly number[];
      root: string;
    }>
  > = [];
  const createdRoots: string[] = [];
  const deletedRoots: string[] = [];

  for (const root of [...allRoots].sort()) {
    const entry = getDefined(rootEntries.get(root));

    if (!entry.inBefore && entry.inAfter) {
      createdRoots.push(root);
      continue;
    }
    if (entry.inBefore && !entry.inAfter) {
      deletedRoots.push(root);
      continue;
    }
    let { afterIndex, beforeIndex } = entry;

    if (!beforeIndex && afterIndex) {
      const arr = readDocumentRootChildren(before, root);

      if (arr) beforeIndex = DocumentIndex.fromValue(arr);
    } else if (beforeIndex && !afterIndex) {
      const arr = readDocumentRootChildren(after, root);

      if (arr) afterIndex = DocumentIndex.fromValue(arr);
    }

    if (!beforeIndex || !afterIndex) {
      const beforeArr = readDocumentRootChildren(before, root);
      const afterArr = readDocumentRootChildren(after, root);

      if (beforeArr === afterArr) continue;
      if (beforeArr && afterArr) {
        changedRoots.push({
          afterSlices: [afterArr],
          beforeSlices: [beforeArr],
          offsets: [0],
          root,
        });
        continue;
      }
      return null;
    }

    if (beforeIndex === afterIndex) continue;
    const ranges = beforeIndex.changedChildren(afterIndex);

    if (ranges.length === 0) continue;

    changedRoots.push({
      afterSlices: ranges.map((r) =>
        r[2] === 0 && r[3] === afterIndex.size
          ? afterIndex.value
          : afterIndex.nodes.slice(r[2], r[3])
      ),
      beforeSlices: ranges.map((r) =>
        r[0] === 0 && r[1] === beforeIndex.size
          ? beforeIndex.value
          : beforeIndex.nodes.slice(r[0], r[1])
      ),
      offsets: ranges.map((r) => r[2]),
      root,
    });
  }

  if (
    changedRoots.length === 0 &&
    createdRoots.length === 0 &&
    deletedRoots.length === 0
  ) {
    return extractRegisterSteps(before, after);
  }

  if (changedRoots.every((r) => r.beforeSlices.length === 1)) {
    // Fast single-leaf descent skips untouched siblings inside large containers (e.g. tables).
    if (
      createdRoots.length === 0 &&
      deletedRoots.length === 0 &&
      changedRoots.length === 1
    ) {
      const only = getDefined(changedRoots[0]);
      const onlyB = getDefined(only.beforeSlices[0]);
      const onlyA = getDefined(only.afterSlices[0]);

      if (onlyB.length === 1 && onlyA.length === 1) {
        let bCur: JsonNode = getDefined(onlyB[0]);
        let aCur: JsonNode = getDefined(onlyA[0]);
        const path: number[] = [getDefined(only.offsets[0])];
        const ancestors: string[] = [];

        while (
          isElementNode(bCur) &&
          isElementNode(aCur) &&
          !isTextBearingElement(bCur) &&
          !isTextBearingElement(aCur) &&
          bCur.children.length === aCur.children.length &&
          elementIdOf(bCur) !== null &&
          elementIdOf(bCur) === elementIdOf(aCur) &&
          jsonEqual(nodeProps(bCur), nodeProps(aCur))
        ) {
          let diffIdx = -1;
          let diffs = 0;

          for (let i = 0; i < bCur.children.length; i += 1) {
            if (bCur.children[i] !== aCur.children[i]) {
              diffIdx = i;
              diffs += 1;
              if (diffs > 1) break;
            }
          }
          if (diffs !== 1 || diffIdx === -1) break;
          ancestors.unshift(
            typeof bCur.type === 'string' ? bCur.type : 'element'
          );
          path.push(diffIdx);
          bCur = getDefined(bCur.children[diffIdx]);
          aCur = getDefined(aCur.children[diffIdx]);
        }

        const targetId = isElementNode(bCur) ? elementIdOf(bCur) : null;

        if (
          path.length > 1 &&
          targetId !== null &&
          isElementNode(bCur) &&
          isElementNode(aCur) &&
          targetId === elementIdOf(aCur) &&
          isTextBearingElement(bCur) &&
          isTextBearingElement(aCur) &&
          bCur.children.every(isTextNode) &&
          aCur.children.every(isTextNode)
        ) {
          const { isSetValued } = options;
          const rootVal = only.root === 'main' ? null : only.root;
          const type = typeof bCur.type === 'string' ? bCur.type : 'element';
          const leafSteps: V4Step[] = [];
          const elemCtx = isSetValued
            ? Object.freeze({
                ancestors,
                parent: ancestors[0] ?? null,
                path,
                placement: 'element' as const,
                root: rootVal,
                type,
              })
            : null;
          const propDelta = propDeltaBetween(
            nodeProps(bCur),
            nodeProps(aCur),
            isSetValued && elemCtx
              ? (key) => isSetValued(bCur, key, elemCtx)
              : undefined
          );

          if (!isEmptyPropDelta(propDelta)) {
            leafSteps.push({ ...propDelta, id: targetId, op: 'set_props' });
          }
          if (!jsonEqual(bCur.children, aCur.children)) {
            const sample = bCur.children.find(isTextNode);
            const textCtx =
              isSetValued && sample
                ? Object.freeze({
                    ancestors,
                    parent: type,
                    path: [...path, 0],
                    placement: 'text' as const,
                    root: rootVal,
                    type,
                  })
                : null;

            extractTextElementDiff(
              targetId,
              bCur,
              aCur,
              leafSteps,
              isSetValued && sample && textCtx
                ? (key) => isSetValued(sample, key, textCtx)
                : undefined
            );
          }

          return [...leafSteps, ...extractRegisterSteps(before, after)];
        }
      }
    }

    const offsets = new Map<string, number>();
    let beforeMain: readonly JsonNode[] = [];
    let afterMain: readonly JsonNode[] = [];
    const miniBeforeRoots: Record<string, readonly JsonNode[]> = {};
    const miniAfterRoots: Record<string, readonly JsonNode[]> = {};

    for (const item of changedRoots) {
      const offset = getDefined(item.offsets[0]);

      if (offset !== 0) offsets.set(item.root, offset);
      if (item.root === 'main') {
        beforeMain = getDefined(item.beforeSlices[0]);
        afterMain = getDefined(item.afterSlices[0]);
      } else {
        miniBeforeRoots[item.root] = getDefined(item.beforeSlices[0]);
        miniAfterRoots[item.root] = getDefined(item.afterSlices[0]);
      }
    }
    for (const root of createdRoots) {
      const entry = getDefined(rootEntries.get(root));

      miniAfterRoots[root] = entry.afterIndex
        ? entry.afterIndex.value
        : (readNamedRootChildren(after.roots, root) ?? []);
    }
    for (const root of deletedRoots) {
      const entry = getDefined(rootEntries.get(root));

      miniBeforeRoots[root] = entry.beforeIndex
        ? entry.beforeIndex.value
        : (readNamedRootChildren(before.roots, root) ?? []);
    }

    const treeSteps = extractV4BetweenCore(
      {
        children: beforeMain,
        ...(Object.keys(miniBeforeRoots).length > 0
          ? { roots: miniBeforeRoots }
          : {}),
      },
      {
        children: afterMain,
        ...(Object.keys(miniAfterRoots).length > 0
          ? { roots: miniAfterRoots }
          : {}),
      },
      {
        allowPartialJoins: options.allowPartialJoins,
        isSetValued: options.isSetValued,
        rootOffsets: offsets,
      }
    );

    return [
      ...shiftTopLevelSteps(treeSteps, offsets),
      ...extractRegisterSteps(before, after),
    ];
  }

  if (createdRoots.length === 0 && deletedRoots.length === 0) {
    const allB: Array<Set<string>> = [];
    const allA: Array<Set<string>> = [];

    for (const item of changedRoots) {
      for (let k = 0; k < item.beforeSlices.length; k += 1) {
        allB.push(collectAllIds(getDefined(item.beforeSlices[k])));
        allA.push(collectAllIds(getDefined(item.afterSlices[k])));
      }
    }
    const overlap = allB.some((bIds, i) =>
      allA.some((aIds, j) => i !== j && [...bIds].some((id) => aIds.has(id)))
    );

    if (!overlap) {
      const steps: V4Step[] = [];
      const toMini = (
        root: string,
        slice: readonly JsonNode[]
      ): JsonEditorValue =>
        root === 'main'
          ? { children: slice }
          : { children: [], roots: { [root]: slice } };

      for (const item of changedRoots) {
        for (let k = 0; k < item.beforeSlices.length; k += 1) {
          const offset = getDefined(item.offsets[k]);
          const offsets =
            offset !== 0
              ? new Map([[item.root, offset]])
              : new Map<string, number>();

          steps.push(
            ...shiftTopLevelSteps(
              extractV4BetweenCore(
                toMini(item.root, getDefined(item.beforeSlices[k])),
                toMini(item.root, getDefined(item.afterSlices[k])),
                {
                  allowPartialJoins: options.allowPartialJoins,
                  isSetValued: options.isSetValued,
                  rootOffsets: offsets,
                }
              ),
              offsets
            )
          );
        }
      }
      steps.push(...extractRegisterSteps(before, after));

      return steps;
    }
  }

  return null;
};

export const extractV4Between = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  options: ExtractV4Options = {}
): readonly V4Step[] =>
  extractV4BetweenSparse(before, after, options) ?? [
    ...extractV4BetweenCore(before, after, {
      allowPartialJoins: options.allowPartialJoins,
      isSetValued: options.isSetValued,
    }),
    ...extractRegisterSteps(before, after),
  ];

const plainTextSignature = (node: JsonElementNode): string => {
  let out = '';

  for (const child of node.children) {
    out += isElementNode(child) ? '\uFFFC' : child.text;
  }

  return out;
};

const extractV4BetweenCore = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  options: Readonly<{
    allowPartialJoins?: boolean;
    isSetValued?: DocumentSetPropertyResolver;
    rootOffsets?: ReadonlyMap<string, number>;
  }> = {}
): readonly V4Step[] => {
  const steps: V4Step[] = [];
  const state: MutableV4State = createMutableV4State(before);
  const emit = (step: V4Step) => {
    applyV4StepToState(state, step);
    steps.push(step);
  };

  const beforeRoots = new Set(visitRootNames(before.roots));
  const afterRoots = new Set(visitRootNames(after.roots));

  for (const root of [...afterRoots].sort()) {
    if (!beforeRoots.has(root)) emit({ op: 'create_root', root });
  }

  const afterIds = collectAllIdsInValue(after);
  const afterById = new Map<string, JsonElementNode>();
  const afterParentIdById = new Map<string, string | null>();
  const indexAfterNodes = (
    nodes: readonly JsonNode[],
    parentId: string | null
  ) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const id = elementIdOf(node);

      if (id !== null) {
        afterById.set(id, node);
        afterParentIdById.set(id, parentId);
      }
      indexAfterNodes(node.children, id);
    }
  };

  indexAfterNodes(after.children, null);
  if (after.roots) {
    for (const root of visitRootNames(after.roots)) {
      const nodes = readNamedRootChildren(after.roots, root);

      if (nodes) indexAfterNodes(nodes, null);
    }
  }

  const hasSurvivingDescendant = (node: JsonElementNode): boolean =>
    node.children.some((child) => {
      if (!isElementNode(child)) return false;
      const cid = elementIdOf(child);

      return (
        (cid !== null && afterIds.has(cid)) || hasSurvivingDescendant(child)
      );
    });

  const hasUnpreservedEndMark = (
    source: JsonElementNode,
    target: JsonElementNode
  ): boolean => {
    if (!Array.isArray(source.authored)) return false;
    const targetAuthored = Array.isArray(target.authored)
      ? target.authored
      : [];

    return source.authored.some(
      (e) =>
        isRecord(e) &&
        e.kind === 'end' &&
        !targetAuthored.some((other) => jsonEqual(e, other))
    );
  };

  const findNextDeadTextBlock = (fromId: string) => {
    let cursor = state.idMap.get(fromId);

    while (cursor) {
      const siblings = cursor.parent
        ? cursor.parent.children
        : cursor.root === 'main'
          ? state.children
          : (readNamedRootChildren(state.roots, cursor.root) ?? []);

      if (cursor.index + 1 < siblings.length) {
        let candidate: JsonNode = siblings[cursor.index + 1];
        let direct = cursor === state.idMap.get(fromId);
        let descended = false;

        while (
          isElementNode(candidate) &&
          !isTextBearingElement(candidate) &&
          candidate.children.length === 1
        ) {
          direct = false;
          descended = true;
          candidate = candidate.children[0];
        }
        if (!isElementNode(candidate) || !isTextBearingElement(candidate)) {
          return null;
        }
        const nextId = elementIdOf(candidate);

        if (
          nextId === null ||
          afterIds.has(nextId) ||
          hasSurvivingDescendant(candidate)
        ) {
          return null;
        }

        return { descended, isDirectSibling: direct, next: candidate, nextId };
      }
      if (cursor.parentId === null) return null;
      cursor = state.idMap.get(cursor.parentId);
    }

    return null;
  };

  const moveAdjacentAndJoin = (targetId: string, sourceId: string) => {
    const curLoc = getDefined(state.idMap.get(targetId));
    const srcLoc = state.idMap.get(sourceId);

    if (!srcLoc) return false;
    const direct =
      srcLoc.parentId === curLoc.parentId &&
      srcLoc.root === curLoc.root &&
      srcLoc.index === curLoc.index + 1;

    if (!direct) {
      emit({
        id: sourceId,
        op: 'move_node',
        to:
          curLoc.parentId !== null
            ? { id: curLoc.parentId, index: curLoc.index + 1 }
            : { index: curLoc.index + 1, root: curLoc.root },
      });
    }
    emit({ op: 'join_nodes', source: sourceId, target: targetId });

    return true;
  };

  const detectJoins = (nodes: readonly JsonNode[]) => {
    let i = 0;

    while (i < nodes.length) {
      const current = nodes[i];

      if (!isElementNode(current)) {
        i += 1;
        continue;
      }
      const currentId = elementIdOf(current);

      if (
        currentId !== null &&
        afterById.has(currentId) &&
        isTextBearingElement(current)
      ) {
        const afterTarget = getDefined(afterById.get(currentId));

        if (isTextBearingElement(afterTarget)) {
          const targetSig = plainTextSignature(afterTarget);
          let curSig = plainTextSignature(current);

          while (true) {
            const found = findNextDeadTextBlock(currentId);

            if (!found) break;
            const { descended, isDirectSibling, next, nextId } = found;
            const nextSig = plainTextSignature(next);

            // Exact single or chained join (e.g. aa | bb | cc -> aabbcc).
            if (
              targetSig.startsWith(curSig) &&
              targetSig.startsWith(nextSig, curSig.length) &&
              (nextSig.length > 0 ||
                (isDirectSibling && current.type === next.type))
            ) {
              let matched = curSig.length + nextSig.length;
              const chain = [found];
              let tailId = nextId;

              while (matched < targetSig.length) {
                const more = findNextDeadTextBlock(tailId);

                if (!more) break;
                const moreSig = plainTextSignature(more.next);

                if (
                  !targetSig.startsWith(moreSig, matched) ||
                  (moreSig.length === 0 &&
                    !(more.isDirectSibling && current.type === more.next.type))
                ) {
                  break;
                }
                chain.push(more);
                matched += moreSig.length;
                tailId = more.nextId;
              }
              if (matched === targetSig.length) {
                let emittedAny = false;

                for (const item of chain) {
                  const latestLoc = getDefined(state.idMap.get(currentId));
                  const itemLoc = state.idMap.get(item.nextId);

                  if (!itemLoc) break;
                  const directNow =
                    itemLoc.parentId === latestLoc.parentId &&
                    itemLoc.root === latestLoc.root &&
                    itemLoc.index === latestLoc.index + 1;

                  if (
                    !directNow &&
                    afterParentIdById.get(currentId) !== latestLoc.parentId
                  ) {
                    break;
                  }
                  emittedAny =
                    moveAdjacentAndJoin(currentId, item.nextId) || emittedAny;
                }
                if (emittedAny) {
                  curSig = plainTextSignature(
                    getDefined(state.idMap.get(currentId)).node
                  );
                  continue;
                }
              }
            }

            // Middle-insertion join (e.g. AA | BB -> AA!BB).
            if (
              !descended &&
              curSig.length > 0 &&
              nextSig.length > 0 &&
              targetSig.length > curSig.length + nextSig.length &&
              targetSig.startsWith(curSig) &&
              targetSig.endsWith(nextSig) &&
              !curSig.includes('\uFFFC') &&
              !nextSig.includes('\uFFFC') &&
              !targetSig.includes('\uFFFC') &&
              !hasUnpreservedEndMark(next, afterTarget)
            ) {
              emit({
                offset: curSig.length,
                op: 'insert_text',
                target: currentId,
                text: targetSig.slice(
                  curSig.length,
                  targetSig.length - nextSig.length
                ),
              });
              moveAdjacentAndJoin(currentId, nextId);
              curSig = plainTextSignature(
                getDefined(state.idMap.get(currentId)).node
              );
              continue;
            }

            // Partial join when explicitly requested (e.g. authored cross-block delete).
            if (
              options.allowPartialJoins &&
              !descended &&
              curSig.length > 0 &&
              nextSig.length > 0 &&
              targetSig.length > 0 &&
              targetSig.length < curSig.length + nextSig.length &&
              !curSig.includes('\uFFFC') &&
              !nextSig.includes('\uFFFC') &&
              !targetSig.includes('\uFFFC') &&
              !hasUnpreservedEndMark(next, afterTarget)
            ) {
              let pLen = 0;

              while (
                pLen < Math.min(curSig.length, targetSig.length) &&
                curSig.charCodeAt(pLen) === targetSig.charCodeAt(pLen)
              ) {
                pLen += 1;
              }
              let sLen = 0;

              while (
                sLen < Math.min(nextSig.length, targetSig.length) &&
                nextSig.charCodeAt(nextSig.length - 1 - sLen) ===
                  targetSig.charCodeAt(targetSig.length - 1 - sLen)
              ) {
                sLen += 1;
              }
              if (
                pLen > 0 &&
                sLen > 0 &&
                pLen < curSig.length &&
                pLen < targetSig.length &&
                pLen + sLen >= targetSig.length
              ) {
                const keepSuffix = targetSig.length - pLen;

                emit({
                  length: curSig.length - pLen,
                  offset: pLen,
                  op: 'delete_text',
                  target: currentId,
                });
                if (keepSuffix < nextSig.length) {
                  emit({
                    length: nextSig.length - keepSuffix,
                    offset: 0,
                    op: 'delete_text',
                    target: nextId,
                  });
                }
                moveAdjacentAndJoin(currentId, nextId);
                curSig = targetSig;
              }
            }
            break;
          }
        }
      }
      const refreshed = nodes[i];

      if (refreshed && isElementNode(refreshed)) {
        detectJoins(refreshed.children);
      }
      i += 1;
    }
  };

  detectJoins(state.children);
  for (const root of Object.keys(state.roots)) {
    const nodes = readNamedRootChildren(state.roots, root);

    if (nodes) detectJoins(nodes);
  }

  const pruneDead = (nodes: readonly JsonNode[]) => {
    for (const node of [...nodes]) {
      if (!isElementNode(node)) continue;
      const id = elementIdOf(node);

      if (id !== null && !afterIds.has(id) && !hasSurvivingDescendant(node)) {
        if (state.idMap.has(id)) emit({ id, op: 'remove_node' });
        continue;
      }
      if (isTextBearingElement(node) && id !== null && afterIds.has(id)) {
        const afterTarget = afterById.get(id);
        const afterSig =
          afterTarget && isTextBearingElement(afterTarget)
            ? plainTextSignature(afterTarget)
            : '';

        for (const child of [...node.children]) {
          if (!isElementNode(child)) continue;
          const cid = elementIdOf(child);

          if (
            cid === null ||
            afterIds.has(cid) ||
            hasSurvivingDescendant(child)
          ) {
            continue;
          }
          const inlineText = plainTextSignature(child);

          if (inlineText.length > 0 && afterSig.includes(inlineText)) continue;
          if (state.idMap.has(cid)) emit({ id: cid, op: 'remove_node' });
        }
        continue;
      }
      pruneDead(node.children);
    }
  };

  pruneDead(state.children);
  for (const root of Object.keys(state.roots)) {
    const nodes = readNamedRootChildren(state.roots, root);

    if (nodes) pruneDead(nodes);
  }

  const detectSplits = (targetNodes: readonly JsonNode[]) => {
    for (let i = 0; i < targetNodes.length; i += 1) {
      const current = targetNodes[i];

      if (!isElementNode(current)) continue;
      const currentId = elementIdOf(current);

      if (
        currentId !== null &&
        isTextBearingElement(current) &&
        state.idMap.has(currentId)
      ) {
        const stateLoc = getDefined(state.idMap.get(currentId));
        const next = targetNodes[i + 1];

        if (
          isTextBearingElement(stateLoc.node) &&
          next &&
          isElementNode(next) &&
          isTextBearingElement(next)
        ) {
          const nextId = elementIdOf(next);

          if (nextId !== null && !state.idMap.has(nextId)) {
            const curSig = plainTextSignature(stateLoc.node);
            const leftSig = plainTextSignature(current);
            const rightSig = plainTextSignature(next);
            let splitAt = -1;
            let restorePrefix = 0;

            if (
              leftSig.length < curSig.length &&
              rightSig.length > 0 &&
              curSig === leftSig + rightSig
            ) {
              splitAt = leftSig.length;
            } else if (
              !curSig.includes('\uFFFC') &&
              !rightSig.includes('\uFFFC') &&
              curSig.length > 1 &&
              curSig.length < leftSig.length + rightSig.length
            ) {
              let pLen = 0;

              while (
                pLen < Math.min(curSig.length, leftSig.length) &&
                curSig.charCodeAt(pLen) === leftSig.charCodeAt(pLen)
              ) {
                pLen += 1;
              }
              let sLen = 0;

              while (
                sLen < Math.min(curSig.length, rightSig.length) &&
                curSig.charCodeAt(curSig.length - 1 - sLen) ===
                  rightSig.charCodeAt(rightSig.length - 1 - sLen)
              ) {
                sLen += 1;
              }
              if (
                pLen > 0 &&
                sLen > 0 &&
                pLen < curSig.length &&
                sLen < curSig.length &&
                pLen + sLen === curSig.length
              ) {
                splitAt = pLen;
                restorePrefix = rightSig.length - sLen;
              }
            }

            if (splitAt !== -1) {
              const beforeProps = nodeProps(stateLoc.node);
              const splitProps: JsonRecord = {};

              for (const [k, v] of Object.entries(nodeProps(next))) {
                if (
                  k !== 'id' &&
                  k !== 'children' &&
                  !jsonEqual(beforeProps[k], v)
                ) {
                  splitProps[k] = cloneJson(v);
                }
              }
              emit({
                at: splitAt,
                id: currentId,
                newId: nextId,
                op: 'split_node',
                ...(Object.keys(splitProps).length > 0
                  ? { props: splitProps }
                  : {}),
              });
              if (restorePrefix > 0) {
                const nextUnits = toV4TextStream(next.children).units;

                for (let cursor = 0; cursor < restorePrefix;) {
                  const unit = nextUnits[cursor];

                  if (unit?.kind !== 'char') break;
                  const { marks } = unit;
                  let text = unit.ch;
                  let end = cursor + 1;

                  while (
                    end < restorePrefix &&
                    nextUnits[end]?.kind === 'char' &&
                    jsonEqual((nextUnits[end] as typeof unit).marks, marks)
                  ) {
                    text += (nextUnits[end] as typeof unit).ch;
                    end += 1;
                  }
                  emit({
                    ...(Object.keys(marks).length > 0
                      ? { marks: cloneJson(marks) }
                      : {}),
                    offset: cursor,
                    op: 'insert_text',
                    target: nextId,
                    text,
                  });
                  cursor = end;
                }
              }
            }
          }
        }
      }
      if (!isTextBearingElement(current)) detectSplits(current.children);
    }
  };

  detectSplits(after.children);
  for (const root of [...afterRoots].sort()) {
    const rootNodes = readNamedRootChildren(after.roots, root);

    if (rootNodes) detectSplits(rootNodes);
  }

  const emitElementProps = (
    id: string,
    currentNode: JsonElementNode,
    targetNode: JsonElementNode,
    rootName: string,
    path: readonly number[]
  ) => {
    const { isSetValued } = options;
    const ctx = isSetValued
      ? buildV4PropertyContext(state, id, rootName, path, 'element')
      : null;
    const delta = propDeltaBetween(
      nodeProps(currentNode),
      nodeProps(targetNode),
      isSetValued && ctx
        ? (key) => isSetValued(currentNode, key, ctx)
        : undefined
    );

    if (!isEmptyPropDelta(delta)) emit({ ...delta, id, op: 'set_props' });
  };

  const emitTextDiff = (
    id: string,
    current: JsonElementNode,
    target: JsonElementNode,
    rootName: string,
    nodePath: readonly number[],
    liveIds?: ReadonlyMap<string, unknown>
  ) => {
    if (jsonEqual(current.children, target.children)) return;
    const { isSetValued } = options;
    const textSteps: V4Step[] = [];
    const sample = current.children.find(isTextNode);
    const ctx =
      isSetValued && sample
        ? buildV4PropertyContext(state, id, rootName, [...nodePath, 0], 'text')
        : null;

    extractTextElementDiff(
      id,
      current,
      target,
      textSteps,
      isSetValued && sample && ctx
        ? (key) => isSetValued(sample, key, ctx)
        : undefined,
      liveIds
    );
    for (const textStep of textSteps) emit(textStep);
  };

  const reconcileElementList = (
    containerPlace: (index: number) => V4Place,
    parentId: string | null,
    targetNodes: readonly JsonNode[],
    rootName: string,
    parentPath: readonly number[]
  ) => {
    const findDeadDirectChildAncestor = (
      loc: NonNullable<ReturnType<typeof state.idMap.get>>
    ) => {
      if (loc.root !== rootName) return null;
      let cur = loc;

      while (cur.parent !== null) {
        const curParentId = elementIdOf(cur.parent);

        if (curParentId === null || curParentId === parentId) return null;
        const parentLoc = state.idMap.get(curParentId);

        if (!parentLoc) return null;
        if (
          parentId === null
            ? parentLoc.parent === null
            : parentLoc.parent !== null &&
              elementIdOf(parentLoc.parent) === parentId
        ) {
          return !afterIds.has(curParentId)
            ? { id: curParentId, index: parentLoc.index }
            : null;
        }
        cur = parentLoc;
      }

      return null;
    };

    const deferredDead = new Set<string>();
    const pruneEmptiedDead = (extraId: string | null) => {
      const candidates =
        extraId !== null ? new Set([...deferredDead, extraId]) : deferredDead;

      for (const deadId of [...candidates]) {
        const deadLoc = state.idMap.get(deadId);

        if (!deadLoc) {
          deferredDead.delete(deadId);
        } else if (!hasSurvivingDescendant(deadLoc.node)) {
          emit({ id: deadId, op: 'remove_node' });
          deferredDead.delete(deadId);
        }
      }
    };

    for (
      let targetIndex = 0;
      targetIndex < targetNodes.length;
      targetIndex += 1
    ) {
      const targetNode = getDefined(targetNodes[targetIndex]);

      if (!isElementNode(targetNode)) continue;
      const targetId = elementIdOf(targetNode);

      if (targetId === null) {
        throw new Error('Cannot extract v4 steps for element without id.');
      }

      let existing = state.idMap.get(targetId);

      if (
        existing &&
        isTextBearingElement(existing.node) !== isTextBearingElement(targetNode)
      ) {
        emit({ id: targetId, op: 'remove_node' });
        existing = undefined;
      }

      let rescuedDeadId: string | null = null;

      if (!existing) {
        emit({
          node: stripLiveDescendants(targetNode, state.idMap),
          op: 'insert_node',
          to: containerPlace(targetIndex + deferredDead.size),
        });
      } else {
        const deadAncestor = findDeadDirectChildAncestor(existing);

        if (deadAncestor !== null) {
          rescuedDeadId = deadAncestor.id;
          if (deadAncestor.index === targetIndex + deferredDead.size) {
            deferredDead.add(deadAncestor.id);
          }
        }
        const insertIndex = targetIndex + deferredDead.size;
        const sameParent =
          existing.root === rootName &&
          (existing.parent === null
            ? parentId === null
            : existing.parent.id === parentId);

        if (!sameParent || existing.index !== insertIndex) {
          emit({
            id: targetId,
            op: 'move_node',
            to: containerPlace(insertIndex),
          });
        }
      }

      const rootOffset =
        parentPath.length === 0 ? (options.rootOffsets?.get(rootName) ?? 0) : 0;
      const path = [...parentPath, targetIndex + rootOffset];

      emitElementProps(
        targetId,
        getDefined(state.idMap.get(targetId)).node,
        targetNode,
        rootName,
        path
      );

      if (isTextBearingElement(targetNode)) {
        emitTextDiff(
          targetId,
          getDefined(state.idMap.get(targetId)).node,
          targetNode,
          rootName,
          path,
          state.idMap
        );
        for (const inlineTarget of targetNode.children.filter(isElementNode)) {
          const inlineId = elementIdOf(inlineTarget);
          const inlineLoc = inlineId ? state.idMap.get(inlineId) : undefined;

          if (!inlineId || !inlineLoc) continue;
          const inlinePath = [...path, inlineLoc.index];

          emitElementProps(
            inlineId,
            inlineLoc.node,
            inlineTarget,
            rootName,
            inlinePath
          );
          emitTextDiff(
            inlineId,
            getDefined(state.idMap.get(inlineId)).node,
            inlineTarget,
            rootName,
            inlinePath
          );
        }
      } else {
        reconcileElementList(
          (index) => ({ id: targetId, index }),
          targetId,
          targetNode.children,
          rootName,
          path
        );
      }
      pruneEmptiedDead(rescuedDeadId);
    }

    const containerList =
      parentId === null
        ? (readDocumentRootChildren(state, rootName) ?? [])
        : getDefined(state.idMap.get(parentId)).node.children;
    const targetIds = new Set(
      targetNodes.map(elementIdOf).filter((id): id is string => id !== null)
    );

    for (const leftover of [...containerList]) {
      const lid = elementIdOf(leftover);

      if (
        lid !== null &&
        !targetIds.has(lid) &&
        !afterIds.has(lid) &&
        state.idMap.has(lid)
      ) {
        emit({ id: lid, op: 'remove_node' });
      }
    }
  };

  reconcileElementList(
    (index) => ({ index, root: 'main' }),
    null,
    after.children,
    'main',
    []
  );
  for (const root of [...afterRoots].sort()) {
    const rootNodes = readNamedRootChildren(after.roots, root);

    if (rootNodes) {
      reconcileElementList(
        (index) => ({ index, root }),
        null,
        rootNodes,
        root,
        []
      );
    }
  }
  for (const [id] of [...state.idMap]) {
    if (!afterIds.has(id) && state.idMap.has(id)) {
      emit({ id, op: 'remove_node' });
    }
  }
  for (const root of [...beforeRoots].sort()) {
    if (!afterRoots.has(root)) emit({ op: 'delete_root', root });
  }

  return steps;
};
