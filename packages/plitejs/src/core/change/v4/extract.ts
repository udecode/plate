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
import { canonicalJsonKey } from '../transform';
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

const ancestorTypesOfElement = (
  state: MutableV4State,
  elementId: string
): string[] => {
  const ancestors: string[] = [];
  let cursor = state.idMap.get(elementId)?.parent ?? null;

  while (cursor) {
    ancestors.push(typeof cursor.type === 'string' ? cursor.type : 'element');
    const cursorId = elementIdOf(cursor);

    cursor = cursorId ? (state.idMap.get(cursorId)?.parent ?? null) : null;
  }

  return ancestors;
};

const buildV4PropertyContext = (
  state: MutableV4State,
  elementId: string,
  rootName: string,
  path: readonly number[],
  placement: 'element' | 'text'
): DocumentPropertyContext => {
  const element = state.idMap.get(elementId)?.node;
  const elementType =
    element && typeof element.type === 'string' ? element.type : 'element';
  const elementAncestors = ancestorTypesOfElement(state, elementId);
  const root = rootName === 'main' ? null : rootName;

  if (placement === 'text') {
    return Object.freeze({
      ancestors: elementAncestors,
      parent: elementType,
      path,
      placement: 'text',
      root,
      type: elementType,
    });
  }

  return Object.freeze({
    ancestors: elementAncestors,
    parent: elementAncestors[0] ?? null,
    path,
    placement: 'element',
    root,
    type: elementType,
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

    if (!hasAfter) {
      unset.push(key);
    } else {
      set[key] = cloneJson(afterVal);
    }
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

/**
 * Strip descendants whose ids already exist in `liveIds` so an `insert_node`
 * does not collide with surviving elements that will subsequently move in.
 */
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

  return {
    ...cloneJson(nodeProps(node)),
    children,
  };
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

  if (
    beforeNode.children.length === 1 &&
    afterNode.children.length === 1 &&
    isTextNode(beforeNode.children[0]) &&
    isTextNode(afterNode.children[0])
  ) {
    const bLeaf = beforeNode.children[0];
    const aLeaf = afterNode.children[0];
    const { text: bText, ...bMarks } = bLeaf;
    const { text: aText, ...aMarks } = aLeaf;

    if (jsonEqual(bMarks, aMarks)) {
      if (bText === aText) return;
      let prefix = 0;
      const minLen = Math.min(bText.length, aText.length);

      while (
        prefix < minLen &&
        bText.charCodeAt(prefix) === aText.charCodeAt(prefix)
      ) {
        prefix += 1;
      }

      let suffix = 0;

      while (
        suffix < minLen - prefix &&
        bText.charCodeAt(bText.length - 1 - suffix) ===
          aText.charCodeAt(aText.length - 1 - suffix)
      ) {
        suffix += 1;
      }

      const delLen = bText.length - prefix - suffix;

      if (delLen > 0) {
        steps.push({
          length: delLen,
          offset: prefix,
          op: 'delete_text',
          target: targetId,
        });
      }

      const insText = aText.slice(prefix, aText.length - suffix);

      if (insText.length > 0) {
        steps.push({
          ...(Object.keys(aMarks).length > 0
            ? { marks: cloneJson(aMarks) }
            : {}),
          offset: prefix,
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

  const beforeChildren = beforeNode.children;
  const afterChildren = afterNode.children;

  if (
    beforeChildren.length >= 2 &&
    afterChildren.length >= 1 &&
    beforeChildren.length + afterChildren.length <= 64
  ) {
    let bestBeforeIdx = -1;
    let bestAfterIdx = -1;
    let bestLen = 32;

    for (let bi = 0; bi < beforeChildren.length; bi += 1) {
      const bChild = getDefined(beforeChildren[bi]);

      if (!isTextNode(bChild) || bChild.text.length <= bestLen) continue;
      for (let ai = 0; ai < afterChildren.length; ai += 1) {
        const aChild = getDefined(afterChildren[ai]);

        if (!isTextNode(aChild) || aChild.text.length !== bChild.text.length) {
          continue;
        }
        if (jsonEqual(bChild, aChild)) {
          bestLen = bChild.text.length;
          bestBeforeIdx = bi;
          bestAfterIdx = ai;
        }
      }
    }

    if (bestBeforeIdx !== -1 && bestAfterIdx !== -1) {
      const leftBefore = beforeChildren.slice(0, bestBeforeIdx);
      const leftAfter = afterChildren.slice(0, bestAfterIdx);
      const rightBefore = beforeChildren.slice(bestBeforeIdx + 1);
      const rightAfter = afterChildren.slice(bestAfterIdx + 1);
      const collectInlineIds = (nodes: readonly JsonNode[]) => {
        const ids = new Set<string>();

        for (const node of nodes) {
          if (!isElementNode(node)) continue;
          const id = elementIdOf(node);

          if (id !== null) ids.add(id);
        }

        return ids;
      };
      const childStreamLen = (nodes: readonly JsonNode[]) =>
        nodes.reduce(
          (sum, child) => sum + (isElementNode(child) ? 1 : child.text.length),
          0
        );
      // Move any direct inline child that crosses the preserved leaf first so
      // it keeps its element identity instead of falling back to delete+insert.
      const moveCrossed = (
        from: JsonNode[],
        toIds: ReadonlySet<string>,
        move: (id: string, moved: JsonNode, count: number) => void
      ) => {
        let count = 0;

        for (const id of collectInlineIds(from)) {
          if (!toIds.has(id)) continue;
          const idx = from.findIndex(
            (child) => isElementNode(child) && elementIdOf(child) === id
          );

          if (idx === -1) continue;
          const [moved] = from.splice(idx, 1);

          move(id, moved, count);
          count += 1;
        }
      };

      moveCrossed(
        leftBefore,
        collectInlineIds(rightAfter),
        (id, moved, count) => {
          steps.push({
            id,
            op: 'move_node',
            to: {
              id: targetId,
              offset: childStreamLen(leftBefore) + bestLen + count,
            },
          });
          rightBefore.splice(count, 0, moved);
        }
      );
      moveCrossed(rightBefore, collectInlineIds(leftAfter), (id, moved) => {
        steps.push({
          id,
          op: 'move_node',
          to: { id: targetId, offset: childStreamLen(leftBefore) },
        });
        leftBefore.push(moved);
      });

      const shiftSteps = (list: V4Step[], delta: number) => {
        if (delta === 0) return list;

        return list.map((step) => {
          if (
            step.op === 'insert_text' ||
            step.op === 'delete_text' ||
            step.op === 'format_text' ||
            step.op === 'wrap_inline'
          ) {
            return { ...step, offset: step.offset + delta };
          }
          if (
            (step.op === 'insert_node' || step.op === 'move_node') &&
            'offset' in step.to &&
            step.to.id === targetId
          ) {
            return {
              ...step,
              to: { id: step.to.id, offset: step.to.offset + delta },
            };
          }

          return step;
        });
      };

      if (!jsonEqual(leftBefore, leftAfter)) {
        const leftSteps: V4Step[] = [];

        extractTextElementDiff(
          targetId,
          { ...beforeNode, children: leftBefore },
          { ...afterNode, children: leftAfter },
          leftSteps,
          isSetValuedForText,
          liveIds,
          movedInlineIds
        );
        steps.push(...leftSteps);
      }

      if (!jsonEqual(rightBefore, rightAfter)) {
        const rightOffset = childStreamLen(leftAfter) + bestLen;
        const rightSteps: V4Step[] = [];

        extractTextElementDiff(
          targetId,
          { ...beforeNode, children: rightBefore },
          { ...afterNode, children: rightAfter },
          rightSteps,
          isSetValuedForText,
          liveIds,
          movedInlineIds
        );
        steps.push(...shiftSteps(rightSteps, rightOffset));
      }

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
      while (i < count && jsonEqual(deltaAt(i), delta)) {
        i += 1;
      }
      steps.push({
        ...delta,
        length: i - start,
        offset: outputOffset + start,
        op: 'format_text',
        target: targetId,
      });
    }
  };

  const sameExactUnit = (left: V4TextUnit, right: V4TextUnit): boolean =>
    left.kind === right.kind &&
    (left.kind === 'char'
      ? left.ch === (right as typeof left).ch &&
        jsonEqual(left.marks, (right as typeof left).marks)
      : jsonEqual(left.node, (right as typeof left).node));

  let prefix = 0;
  const minLen = Math.min(beforeStream.units.length, afterStream.units.length);

  while (
    prefix < minLen &&
    sameUnitChar(beforeStream.units[prefix], afterStream.units[prefix]) &&
    !gainsAuthoredInsert(beforeStream.units[prefix], afterStream.units[prefix])
  ) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < minLen - prefix &&
    sameUnitChar(
      beforeStream.units[beforeStream.units.length - 1 - suffix],
      afterStream.units[afterStream.units.length - 1 - suffix]
    ) &&
    !gainsAuthoredInsert(
      beforeStream.units[beforeStream.units.length - 1 - suffix],
      afterStream.units[afterStream.units.length - 1 - suffix]
    )
  ) {
    suffix += 1;
  }

  const marksKeyCache = new Map<JsonRecord, string>();
  const marksKeyOf = (marks: JsonRecord): string => {
    let key = marksKeyCache.get(marks);

    if (key === undefined) {
      key = canonicalJsonKey(marks);
      marksKeyCache.set(marks, key);
    }

    return key;
  };

  const unitExactKey = (unit: V4TextUnit): string =>
    unit.kind === 'char'
      ? `c:${unit.ch}\0${marksKeyOf(unit.marks)}`
      : `i:${canonicalJsonKey(unit.node)}`;

  type MidLookups = {
    afterExact: Set<string>;
    afterCharVariantKeys: Map<string, Set<string>>;
    afterCharVariants: Map<string, V4TextUnit[]>;
    beforeExact: Set<string>;
  };

  let midLookups: MidLookups | null = null;

  const addAfterMidUnit = (lookups: MidLookups, unit: V4TextUnit) => {
    const key = unitExactKey(unit);

    lookups.afterExact.add(key);
    if (unit.kind === 'char') {
      let seen = lookups.afterCharVariantKeys.get(unit.ch);
      let variants = lookups.afterCharVariants.get(unit.ch);

      if (!seen || !variants) {
        seen = new Set<string>();
        variants = [];
        lookups.afterCharVariantKeys.set(unit.ch, seen);
        lookups.afterCharVariants.set(unit.ch, variants);
      }
      if (!seen.has(key)) {
        seen.add(key);
        variants.push(unit);
      }
    }
  };

  const ensureMidLookups = (): MidLookups => {
    if (midLookups !== null) return midLookups;
    const lookups: MidLookups = {
      afterCharVariantKeys: new Map(),
      afterCharVariants: new Map(),
      afterExact: new Set<string>(),
      beforeExact: new Set<string>(),
    };

    const bEnd = beforeStream.units.length - suffix;
    const aEnd = afterStream.units.length - suffix;

    for (let i = prefix; i < bEnd; i += 1) {
      lookups.beforeExact.add(unitExactKey(getDefined(beforeStream.units[i])));
    }
    for (let i = prefix; i < aEnd; i += 1) {
      addAfterMidUnit(lookups, getDefined(afterStream.units[i]));
    }
    midLookups = lookups;

    return lookups;
  };

  // Do not let a mark-mismatched boundary unit stay in prefix/suffix when the
  // changed window contains an exact-mark match or a non-insert match for a
  // boundary unit that gained an authored insert mark.
  const hasMidExactMatch = (bUnit: V4TextUnit, aUnit: V4TextUnit): boolean => {
    if (sameExactUnit(bUnit, aUnit)) return false;
    const lookups = ensureMidLookups();

    if (
      lookups.beforeExact.has(unitExactKey(aUnit)) ||
      lookups.afterExact.has(unitExactKey(bUnit))
    ) {
      return true;
    }
    if (bUnit.kind === 'char' && gainsAuthoredInsert(bUnit, aUnit)) {
      const variants = lookups.afterCharVariants.get(bUnit.ch);

      return variants
        ? variants.some((u) => !gainsAuthoredInsert(bUnit, u))
        : false;
    }

    return false;
  };

  while (
    prefix > 0 &&
    hasMidExactMatch(
      getDefined(beforeStream.units[prefix - 1]),
      getDefined(afterStream.units[prefix - 1])
    )
  ) {
    prefix -= 1;
    const lookups = ensureMidLookups();

    lookups.beforeExact.add(
      unitExactKey(getDefined(beforeStream.units[prefix]))
    );
    addAfterMidUnit(lookups, getDefined(afterStream.units[prefix]));
  }

  while (
    suffix > 0 &&
    hasMidExactMatch(
      getDefined(beforeStream.units[beforeStream.units.length - suffix]),
      getDefined(afterStream.units[afterStream.units.length - suffix])
    )
  ) {
    suffix -= 1;
    const lookups = ensureMidLookups();

    lookups.beforeExact.add(
      unitExactKey(
        getDefined(beforeStream.units[beforeStream.units.length - 1 - suffix])
      )
    );
    addAfterMidUnit(
      lookups,
      getDefined(afterStream.units[afterStream.units.length - 1 - suffix])
    );
  }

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

  // Preserve identity of any inline element moved within the same text-bearing
  // parent instead of letting the changed window delete and re-insert it.
  if (deleteLen > 0 && insertSlice.length > 0) {
    const beforeInlinePos = new Map<string, number>();

    for (let i = prefix; i < prefix + deleteLen; i += 1) {
      const unit = beforeStream.units[i];

      if (unit?.kind === 'inline') {
        const id = elementIdOf(unit.node);

        if (id !== null && !movedInlineIds?.has(id)) {
          beforeInlinePos.set(id, i);
        }
      }
    }

    if (beforeInlinePos.size > 0) {
      for (let i = 0; i < insertSlice.length; i += 1) {
        const unit = insertSlice[i];

        if (unit?.kind !== 'inline') continue;
        const id = elementIdOf(unit.node);

        if (id === null) continue;
        const bPos = beforeInlinePos.get(id);

        if (bPos === undefined) continue;
        const aPos = prefix + i;

        if (bPos !== aPos) {
          const targetOffset = Math.min(aPos, beforeStream.units.length - 1);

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

  if (prefix > 0) {
    emitFormatRuns(0, 0, prefix, 0);
  }

  let handledInlineWrap = false;
  const sameExactUnits = (a: readonly V4TextUnit[], b: readonly V4TextUnit[]) =>
    a.length === b.length &&
    a.every((unit, index) => sameExactUnit(unit, getDefined(b[index])));

  if (
    deleteLen > 0 &&
    insertSlice.length === 1 &&
    insertSlice[0]?.kind === 'inline' &&
    isTextBearingElement(insertSlice[0].node)
  ) {
    const wrapper = insertSlice[0].node;

    if (
      sameExactUnits(
        toV4TextStream(wrapper.children).units,
        beforeStream.units.slice(prefix, prefix + deleteLen)
      )
    ) {
      steps.push({
        length: deleteLen,
        node: { ...cloneJson(nodeProps(wrapper)), children: [] },
        offset: prefix,
        op: 'wrap_inline',
        target: targetId,
      });
      handledInlineWrap = true;
    }
  } else if (deleteLen === 1) {
    const candidate = beforeStream.units[prefix];
    const inlineId =
      candidate?.kind === 'inline' && isTextBearingElement(candidate.node)
        ? elementIdOf(candidate.node)
        : null;

    if (
      inlineId !== null &&
      sameExactUnits(
        toV4TextStream((candidate as { node: JsonElementNode }).node.children)
          .units,
        insertSlice
      )
    ) {
      steps.push({
        id: inlineId,
        op: 'unwrap_inline',
        parent: targetId,
      });
      handledInlineWrap = true;
    }
  }

  if (!handledInlineWrap) {
    // When a single replace would both delete and insert while matching
    // characters survive inside the changed window (e.g. an AuthoredPlugin
    // proposal editing multiple spans in one paragraph, or a concurrent insert
    // plus deletion acceptance), align by character identity (breaking ties in
    // favor of exact mark matches) so surviving text emits `format_text`
    // instead of destructive `delete_text` + `insert_text`.
    const bMid = beforeStream.units.slice(prefix, prefix + deleteLen);
    const aMid = insertSlice;
    const mLen = bMid.length;
    const nLen = aMid.length;
    let handledCharAlign = false;

    const pushCharRun = (
      units: readonly V4TextUnit[],
      start: number,
      end: number,
      offset: number
    ): number => {
      const first = getDefined(units[start]);

      if (first.kind !== 'char') return start;
      const { marks } = first;
      let text = first.ch;
      let idx = start + 1;

      while (idx < end) {
        const next = units[idx];

        if (next?.kind !== 'char' || !jsonEqual(next.marks, marks)) break;
        text += next.ch;
        idx += 1;
      }
      steps.push({
        ...(Object.keys(marks).length > 0 ? { marks: cloneJson(marks) } : {}),
        offset,
        op: 'insert_text',
        target: targetId,
        text,
      });

      return idx;
    };

    const emitAlignedRuns = (
      runs: ReadonlyArray<
        | Readonly<{
            aStart: number;
            bStart: number;
            kind: 'equal';
            len: number;
          }>
        | Readonly<{ kind: 'delete'; len: number }>
        | Readonly<{ aStart: number; kind: 'insert'; len: number }>
      >
    ) => {
      let curOffset = prefix;

      for (const run of runs) {
        if (run.kind === 'equal') {
          emitFormatRuns(
            prefix + run.bStart,
            prefix + run.aStart,
            run.len,
            curOffset
          );
          curOffset += run.len;
          continue;
        }

        if (run.kind === 'delete') {
          if (run.len > 0) {
            steps.push({
              length: run.len,
              offset: curOffset,
              op: 'delete_text',
              target: targetId,
            });
          }
          continue;
        }

        let ai = run.aStart;
        const aEnd = run.aStart + run.len;

        while (ai < aEnd) {
          const next = pushCharRun(aMid, ai, aEnd, curOffset);

          if (next === ai) break;
          curOffset += next - ai;
          ai = next;
        }
      }
    };

    if (
      mLen > 0 &&
      nLen > 0 &&
      bMid.every((u) => u.kind === 'char') &&
      aMid.every((u) => u.kind === 'char')
    ) {
      type AlignedRun =
        | Readonly<{
            aStart: number;
            bStart: number;
            kind: 'equal';
            len: number;
          }>
        | Readonly<{ kind: 'delete'; len: number }>
        | Readonly<{ aStart: number; kind: 'insert'; len: number }>;

      const weightedCharDp = (
        bBase: number,
        m: number,
        aBase: number,
        n: number,
        out: AlignedRun[],
        forbidAuthoredInsert = false
      ): boolean => {
        const charWeight = 2 * Math.max(m, n) + 3;
        const canMatch = (left: V4TextUnit, right: V4TextUnit) =>
          sameUnitChar(left, right) &&
          (!forbidAuthoredInsert || !gainsAuthoredInsert(left, right));
        const matchBonus = (left: V4TextUnit, right: V4TextUnit) =>
          sameExactUnit(left, right)
            ? 2
            : gainsAuthoredInsert(left, right)
              ? 0
              : 1;
        const dp = new Int32Array((m + 1) * (n + 1));
        const stride = n + 1;

        for (let bi = m - 1; bi >= 0; bi -= 1) {
          for (let ai = n - 1; ai >= 0; ai -= 1) {
            const down = dp[(bi + 1) * stride + ai];
            const right = dp[bi * stride + (ai + 1)];
            let best = down >= right ? down : right;

            if (canMatch(bMid[bBase + bi], aMid[aBase + ai])) {
              const diag =
                dp[(bi + 1) * stride + (ai + 1)] +
                charWeight +
                matchBonus(bMid[bBase + bi], aMid[aBase + ai]);

              if (diag > best) best = diag;
            }
            dp[bi * stride + ai] = best;
          }
        }

        if (Math.floor(dp[0] / charWeight) <= 0) return false;

        let bi = 0;
        let ai = 0;
        const isDiag = () =>
          bi < m &&
          ai < n &&
          canMatch(bMid[bBase + bi], aMid[aBase + ai]) &&
          dp[bi * stride + ai] ===
            dp[(bi + 1) * stride + (ai + 1)] +
              charWeight +
              matchBonus(bMid[bBase + bi], aMid[aBase + ai]);

        while (bi < m || ai < n) {
          if (isDiag()) {
            const bStart = bi;
            const aStart = ai;

            while (isDiag()) {
              bi += 1;
              ai += 1;
            }
            out.push({
              aStart: aBase + aStart,
              bStart: bBase + bStart,
              kind: 'equal',
              len: bi - bStart,
            });
            continue;
          }

          let delCount = 0;

          while (bi < m) {
            if (ai < n && dp[bi * stride + ai] !== dp[(bi + 1) * stride + ai]) {
              break;
            }
            if (isDiag()) break;
            bi += 1;
            delCount += 1;
          }
          if (delCount > 0) out.push({ kind: 'delete', len: delCount });

          const insStart = ai;

          while (ai < n) {
            if (bi < m && dp[bi * stride + ai] !== dp[bi * stride + (ai + 1)]) {
              break;
            }
            if (isDiag()) break;
            ai += 1;
          }
          if (ai > insStart) {
            out.push({
              aStart: aBase + insStart,
              kind: 'insert',
              len: ai - insStart,
            });
          }
        }

        return true;
      };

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

      const myersLinearAlign = (
        bStartInit: number,
        bEndInit: number,
        aStartInit: number,
        aEndInit: number,
        eq: (bi: number, ai: number) => boolean,
        maxD: number,
        out: AlignedRun[]
      ): void => {
        const halfCap = Math.ceil(maxD / 2) + 2;
        const vf = new Int32Array(2 * halfCap + 1);
        const vb = new Int32Array(2 * halfCap + 1);

        const pushFallback = (
          b0: number,
          b1: number,
          a0: number,
          a1: number
        ) => {
          const bLen = b1 - b0;
          const aLen = a1 - a0;

          if (
            bLen > 0 &&
            aLen > 0 &&
            bLen <= 256 &&
            aLen <= 256 &&
            weightedCharDp(b0, bLen, a0, aLen, out, true)
          ) {
            return;
          }
          if (bLen > 0) out.push({ kind: 'delete', len: bLen });
          if (aLen > 0) out.push({ aStart: a0, kind: 'insert', len: aLen });
        };

        // Anchor split used only when edit distance exceeds `maxD` (>4096) so
        // huge pastes/deletes still align surviving runs instead of collapsing.
        const splitByAnchor = (
          b0: number,
          b1: number,
          a0: number,
          a1: number
        ): Readonly<{ aIdx: number; bIdx: number; len: number }> | null => {
          const kGram = 8;

          if (b1 - b0 < kGram || a1 - a0 < kGram) return null;
          const bIndex = new Map<string, number>();

          for (let i = b0; i <= b1 - kGram; i += 1) {
            let sig = '';

            for (let j = 0; j < kGram; j += 1) {
              sig += getDefined(bMid[i + j]).ch;
            }
            bIndex.set(sig, bIndex.has(sig) ? -1 : i);
          }

          let bestLen = 0;
          let bestB = -1;
          let bestA = -1;

          for (let ai = a0; ai <= a1 - kGram; ai += 1) {
            let sig = '';

            for (let j = 0; j < kGram; j += 1) {
              sig += getDefined(aMid[ai + j]).ch;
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
            const total = l + back;

            if (total > bestLen) {
              bestLen = total;
              bestB = bi - back;
              bestA = ai - back;
            }
            ai += l - 1;
          }

          return bestLen >= kGram
            ? { aIdx: bestA, bIdx: bestB, len: bestLen }
            : null;
        };

        const recurse = (
          bStart: number,
          b1: number,
          aStart: number,
          a1: number
        ) => {
          let b0 = bStart;
          let a0 = aStart;
          let pre = 0;

          while (b0 + pre < b1 && a0 + pre < a1 && eq(b0 + pre, a0 + pre)) {
            pre += 1;
          }
          if (pre > 0) {
            out.push({ aStart: a0, bStart: b0, kind: 'equal', len: pre });
            b0 += pre;
            a0 += pre;
          }

          let suf = 0;

          while (
            b1 - suf > b0 &&
            a1 - suf > a0 &&
            eq(b1 - 1 - suf, a1 - 1 - suf)
          ) {
            suf += 1;
          }
          const bTrimEnd = b1 - suf;
          const aTrimEnd = a1 - suf;
          const n = bTrimEnd - b0;
          const m = aTrimEnd - a0;

          if (n === 0 || m === 0) {
            pushFallback(b0, bTrimEnd, a0, aTrimEnd);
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

          let snakeSX = -1;
          let snakeSY = -1;
          let snakeEX = -1;
          let snakeEY = -1;

          for (let d = 0; d <= limit && snakeSX === -1; d += 1) {
            for (let k = -d; k <= d; k += 2) {
              let x =
                k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1])
                  ? vf[off + k + 1]
                  : vf[off + k - 1] + 1;
              let y = x - k;
              const sx = x;
              const sy = y;

              while (x < n && y < m && eq(b0 + x, a0 + y)) {
                x += 1;
                y += 1;
              }
              vf[off + k] = x;

              if (odd) {
                const rk = delta - k;

                if (rk >= -(d - 1) && rk <= d - 1 && x + vb[off + rk] >= n) {
                  snakeSX = sx;
                  snakeSY = sy;
                  snakeEX = x;
                  snakeEY = y;
                  break;
                }
              }
            }
            if (snakeSX !== -1) break;

            for (let rk = -d; rk <= d; rk += 2) {
              let revX =
                rk === -d || (rk !== d && vb[off + rk - 1] < vb[off + rk + 1])
                  ? vb[off + rk + 1]
                  : vb[off + rk - 1] + 1;
              let revY = revX - rk;
              const sRevX = revX;
              const sRevY = revY;

              while (
                revX < n &&
                revY < m &&
                eq(bTrimEnd - 1 - revX, aTrimEnd - 1 - revY)
              ) {
                revX += 1;
                revY += 1;
              }
              vb[off + rk] = revX;

              if (!odd) {
                const fk = delta - rk;

                if (fk >= -d && fk <= d && vf[off + fk] + revX >= n) {
                  snakeSX = n - revX;
                  snakeSY = m - revY;
                  snakeEX = n - sRevX;
                  snakeEY = m - sRevY;
                  break;
                }
              }
            }
          }

          if (
            snakeSX === -1 ||
            (snakeSX === 0 &&
              snakeSY === 0 &&
              snakeEX === 0 &&
              snakeEY === 0) ||
            (snakeSX === n && snakeSY === m && snakeEX === n && snakeEY === m)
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
              pushFallback(b0, bTrimEnd, a0, aTrimEnd);
            }
          } else {
            recurse(b0, b0 + snakeSX, a0, a0 + snakeSY);
            if (snakeEX > snakeSX) {
              out.push({
                aStart: a0 + snakeSY,
                bStart: b0 + snakeSX,
                kind: 'equal',
                len: snakeEX - snakeSX,
              });
            }
            recurse(b0 + snakeEX, bTrimEnd, a0 + snakeEY, aTrimEnd);
          }

          if (suf > 0) {
            out.push({
              aStart: aTrimEnd,
              bStart: bTrimEnd,
              kind: 'equal',
              len: suf,
            });
          }
        };

        recurse(bStartInit, bEndInit, aStartInit, aEndInit);
      };

      if (mLen <= 256 && nLen <= 256) {
        const runs: AlignedRun[] = [];

        if (weightedCharDp(0, mLen, 0, nLen, runs)) {
          emitAlignedRuns(runs);
          handledCharAlign = true;
        }
      } else {
        // Long paragraphs (>256 units): maximize legal character matches first
        // (`sameUnitChar && !gainsAuthoredInsert`) in linear space, then slide
        // equal runs across adjacent inserts/deletes to prefer exact-mark ties
        // without ever dropping surviving characters.
        const legalCharEq = (bi: number, ai: number) =>
          sameUnitChar(bMid[bi], aMid[ai]) &&
          !gainsAuthoredInsert(bMid[bi], aMid[ai]);
        const legalRuns: AlignedRun[] = [];

        myersLinearAlign(0, mLen, 0, nLen, legalCharEq, 4096, legalRuns);

        const tieBreakExactRuns = (
          runs: readonly AlignedRun[]
        ): AlignedRun[] => {
          const out: AlignedRun[] = [];
          let bCursor = 0;

          for (let i = 0; i < runs.length; i += 1) {
            const run = getDefined(runs[i]);

            if (run.kind === 'equal') {
              out.push(run);
              bCursor = run.bStart + run.len;
              continue;
            }

            const prev = out.at(-1);
            const left = prev?.kind === 'equal' ? prev : null;
            const nextRun = runs[i + 1];
            const right = nextRun?.kind === 'equal' ? nextRun : null;

            if (!left && !right) {
              out.push(run);
              if (run.kind === 'delete') bCursor += run.len;
              continue;
            }

            if (left) out.pop();
            if (right) i += 1;

            const len1 = left?.len ?? 0;
            const len2 = right?.len ?? 0;
            const total = len1 + len2;

            if (run.kind === 'insert') {
              const bStart = left ? left.bStart : getDefined(right).bStart;
              const leftA = left ? left.aStart : run.aStart;
              const rightA = leftA + run.len;

              let maxLeft = len1;

              while (
                maxLeft < total &&
                legalCharEq(bStart + maxLeft, leftA + maxLeft)
              ) {
                maxLeft += 1;
              }
              let minRight = len1;

              while (
                minRight > 0 &&
                legalCharEq(bStart + minRight - 1, rightA + minRight - 1)
              ) {
                minRight -= 1;
              }

              let score = 0;
              let bestScore = 0;
              let bestT = minRight;
              let scoreAtOrig = 0;

              for (let t = minRight; t < maxLeft; t += 1) {
                if (t === len1) scoreAtOrig = score;
                const bUnit = getDefined(bMid[bStart + t]);
                const gain =
                  (sameExactUnit(bUnit, getDefined(aMid[leftA + t])) ? 1 : 0) -
                  (sameExactUnit(bUnit, getDefined(aMid[rightA + t])) ? 1 : 0);

                score += gain;
                if (score > bestScore) {
                  bestScore = score;
                  bestT = t + 1;
                }
              }
              if (maxLeft === len1) scoreAtOrig = score;
              if (bestScore <= scoreAtOrig) bestT = len1;

              if (bestT > 0) {
                out.push({
                  aStart: leftA,
                  bStart,
                  kind: 'equal',
                  len: bestT,
                });
              }
              out.push({
                aStart: leftA + bestT,
                kind: 'insert',
                len: run.len,
              });
              if (total - bestT > 0) {
                out.push({
                  aStart: rightA + bestT,
                  bStart: bStart + bestT,
                  kind: 'equal',
                  len: total - bestT,
                });
              }
              bCursor = bStart + total;
            } else {
              const leftB = left ? left.bStart : bCursor;
              const rightB = leftB + run.len;
              const aStart = left ? left.aStart : getDefined(right).aStart;

              let maxLeft = len1;

              while (
                maxLeft < total &&
                legalCharEq(leftB + maxLeft, aStart + maxLeft)
              ) {
                maxLeft += 1;
              }
              let minRight = len1;

              while (
                minRight > 0 &&
                legalCharEq(rightB + minRight - 1, aStart + minRight - 1)
              ) {
                minRight -= 1;
              }

              let score = 0;
              let bestScore = 0;
              let bestT = minRight;
              let scoreAtOrig = 0;

              for (let t = minRight; t < maxLeft; t += 1) {
                if (t === len1) scoreAtOrig = score;
                const aUnit = getDefined(aMid[aStart + t]);
                const gain =
                  (sameExactUnit(getDefined(bMid[leftB + t]), aUnit) ? 1 : 0) -
                  (sameExactUnit(getDefined(bMid[rightB + t]), aUnit) ? 1 : 0);

                score += gain;
                if (score > bestScore) {
                  bestScore = score;
                  bestT = t + 1;
                }
              }
              if (maxLeft === len1) scoreAtOrig = score;
              if (bestScore <= scoreAtOrig) bestT = len1;

              if (bestT > 0) {
                out.push({
                  aStart,
                  bStart: leftB,
                  kind: 'equal',
                  len: bestT,
                });
              }
              out.push({ kind: 'delete', len: run.len });
              if (total - bestT > 0) {
                out.push({
                  aStart: aStart + bestT,
                  bStart: rightB + bestT,
                  kind: 'equal',
                  len: total - bestT,
                });
              }
              bCursor = rightB + total;
            }
          }

          return mergeAdjacentRuns(out);
        };

        const merged = tieBreakExactRuns(mergeAdjacentRuns(legalRuns));

        if (merged.some((op) => op.kind === 'equal')) {
          emitAlignedRuns(merged);
          handledCharAlign = true;
        }
      }
    }

    if (!handledCharAlign) {
      const deletedInlineIds = new Set<string>();

      if (deleteLen > 0) {
        for (let d = 0; d < deleteLen; d += 1) {
          const deletedUnit = beforeStream.units[prefix + d];

          if (deletedUnit?.kind === 'inline') {
            const deletedId = elementIdOf(deletedUnit.node);

            if (deletedId !== null) deletedInlineIds.add(deletedId);
          }
        }
        steps.push({
          length: deleteLen,
          offset: prefix,
          op: 'delete_text',
          target: targetId,
        });
      }

      let cursor = prefix;
      let i = 0;

      while (i < insertSlice.length) {
        const unit = getDefined(insertSlice[i]);

        if (unit.kind === 'inline') {
          const inlineId = elementIdOf(unit.node);

          if (
            inlineId !== null &&
            liveIds?.has(inlineId) &&
            !deletedInlineIds.has(inlineId)
          ) {
            steps.push({
              id: inlineId,
              op: 'move_node',
              to: { id: targetId, offset: cursor },
            });
          } else {
            steps.push({
              node: cloneJson(unit.node),
              op: 'insert_node',
              to: { id: targetId, offset: cursor },
            });
          }
          cursor += 1;
          i += 1;
          continue;
        }

        const next = pushCharRun(insertSlice, i, insertSlice.length, cursor);

        cursor += next - i;
        i = next;
      }
    }
  }

  if (suffix > 0) {
    emitFormatRuns(
      beforeStream.units.length - suffix,
      afterStream.units.length - suffix,
      suffix,
      afterStream.units.length - suffix
    );
  }

  const hasMarkedEmpty = (children: readonly JsonNode[]) =>
    children.some(
      (child) =>
        !isElementNode(child) &&
        child.text.length === 0 &&
        Object.keys(child).length > 1
    );

  if (
    hasMarkedEmpty(beforeNode.children) ||
    hasMarkedEmpty(afterNode.children)
  ) {
    const collectEmptyLeafMarks = (children: readonly JsonNode[]) => {
      const byOffset = new Map<number, JsonRecord>();
      let cursor = 0;

      for (const child of children) {
        if (!isElementNode(child) && child.text.length === 0) {
          const { text: _t, ...rest } = child;

          byOffset.set(cursor, rest);
          continue;
        }
        cursor += isElementNode(child) ? 1 : child.text.length;
      }

      return byOffset;
    };
    const beforeEmpty = collectEmptyLeafMarks(beforeNode.children);
    const afterEmpty = collectEmptyLeafMarks(afterNode.children);
    const noPriorSteps = steps.length === stepsBeforeDiff;
    const beforeLen = beforeStream.units.length;
    const afterLen = afterStream.units.length;

    for (const [afterOffset, afterMarks] of afterEmpty) {
      const beforeMarks = noPriorSteps
        ? (beforeEmpty.get(afterOffset) ?? {})
        : afterOffset <= prefix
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

const shiftTopLevelPlace = (
  place: V4Place,
  offsets: ReadonlyMap<string, number>
): V4Place => {
  if (!('root' in place)) return place;
  const offset = offsets.get(place.root) ?? 0;

  return offset === 0
    ? place
    : { index: place.index + offset, root: place.root };
};

const shiftTopLevelSteps = (
  steps: readonly V4Step[],
  offsets: ReadonlyMap<string, number>
): V4Step[] => {
  if (offsets.size === 0) return [...steps];

  return steps.map((step) => {
    if (step.op === 'insert_node' || step.op === 'move_node') {
      const shifted = shiftTopLevelPlace(step.to, offsets);

      return shifted === step.to ? step : { ...step, to: shifted };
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
    const regKeys = new Set([
      ...recordSetIds(beforeVer),
      ...recordSetIds(afterVer),
    ]);

    for (const key of [...regKeys].sort()) {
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
    const metaKeys = new Set([
      ...recordSetIds(beforeMetaVer),
      ...recordSetIds(afterMetaVer),
    ]);

    for (const metaKey of [...metaKeys].sort()) {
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

  // Only engage the sparse path when at least one root is indexed lazily or
  // explicitly via options, avoiding extra DocumentIndex work on tiny raw JSON
  // values.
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
      const beforeArr = readDocumentRootChildren(before, root);

      if (beforeArr) beforeIndex = DocumentIndex.fromValue(beforeArr);
    } else if (beforeIndex && !afterIndex) {
      const afterArr = readDocumentRootChildren(after, root);

      if (afterArr) afterIndex = DocumentIndex.fromValue(afterArr);
    }

    if (!beforeIndex || !afterIndex) {
      // Plain array root alongside indexed roots: skip cheaply if identical by
      // reference, otherwise fall back to full extraction.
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

    const beforeSlices: Array<readonly JsonNode[]> = [];
    const afterSlices: Array<readonly JsonNode[]> = [];
    const offsets: number[] = [];

    for (const [fromBefore, toBefore, fromAfter, toAfter] of ranges) {
      const wholeBefore = fromBefore === 0 && toBefore === beforeIndex.size;
      const wholeAfter = fromAfter === 0 && toAfter === afterIndex.size;

      beforeSlices.push(
        wholeBefore
          ? beforeIndex.value
          : beforeIndex.nodes.slice(fromBefore, toBefore)
      );
      afterSlices.push(
        wholeAfter
          ? afterIndex.value
          : afterIndex.nodes.slice(fromAfter, toAfter)
      );
      offsets.push(fromAfter);
    }

    changedRoots.push({ afterSlices, beforeSlices, offsets, root });
  }

  // Fast path: nothing in any tree changed (only records or no-op).
  if (
    changedRoots.length === 0 &&
    createdRoots.length === 0 &&
    deletedRoots.length === 0
  ) {
    return extractRegisterSteps(before, after);
  }

  // If every changed root has at most 1 range (the 99.9% case, including
  // cross-root moves between two changed slices), build one mini before/after
  // value with ONLY the changed slices and run the exact core extractor.
  const singleRangeAll = changedRoots.every((r) => r.beforeSlices.length === 1);

  if (singleRangeAll) {
    if (
      createdRoots.length === 0 &&
      deletedRoots.length === 0 &&
      changedRoots.length === 1
    ) {
      const only = getDefined(changedRoots[0]);
      const onlyBefore = getDefined(only.beforeSlices[0]);
      const onlyAfter = getDefined(only.afterSlices[0]);

      if (onlyBefore.length === 1 && onlyAfter.length === 1) {
        let beforeCur: JsonNode = getDefined(onlyBefore[0]);
        let afterCur: JsonNode = getDefined(onlyAfter[0]);
        const descendedPath: number[] = [getDefined(only.offsets[0])];
        const ancestors: string[] = [];

        while (
          isElementNode(beforeCur) &&
          isElementNode(afterCur) &&
          !isTextBearingElement(beforeCur) &&
          !isTextBearingElement(afterCur) &&
          beforeCur.children.length === afterCur.children.length
        ) {
          const bId = elementIdOf(beforeCur);

          if (bId === null || bId !== elementIdOf(afterCur)) break;
          if (!jsonEqual(nodeProps(beforeCur), nodeProps(afterCur))) break;

          let diffIndex = -1;
          let diffCount = 0;

          for (let i = 0; i < beforeCur.children.length; i += 1) {
            if (beforeCur.children[i] !== afterCur.children[i]) {
              diffIndex = i;
              diffCount += 1;
              if (diffCount > 1) break;
            }
          }

          if (diffCount !== 1 || diffIndex === -1) break;

          ancestors.unshift(
            typeof beforeCur.type === 'string' ? beforeCur.type : 'element'
          );
          descendedPath.push(diffIndex);
          beforeCur = getDefined(beforeCur.children[diffIndex]);
          afterCur = getDefined(afterCur.children[diffIndex]);
        }

        if (
          descendedPath.length > 1 &&
          isElementNode(beforeCur) &&
          isElementNode(afterCur) &&
          isTextBearingElement(beforeCur) &&
          isTextBearingElement(afterCur) &&
          beforeCur.children.every(isTextNode) &&
          afterCur.children.every(isTextNode)
        ) {
          const targetId = elementIdOf(beforeCur);

          if (targetId !== null && targetId === elementIdOf(afterCur)) {
            const { isSetValued } = options;
            const rootVal = only.root === 'main' ? null : only.root;
            const elemType =
              typeof beforeCur.type === 'string' ? beforeCur.type : 'element';
            const leafSteps: V4Step[] = [];
            const elemCtx = isSetValued
              ? Object.freeze({
                  ancestors,
                  parent: ancestors[0] ?? null,
                  path: descendedPath,
                  placement: 'element' as const,
                  root: rootVal,
                  type: elemType,
                })
              : null;
            const propDelta = propDeltaBetween(
              nodeProps(beforeCur),
              nodeProps(afterCur),
              isSetValued && elemCtx
                ? (key) => isSetValued(beforeCur, key, elemCtx)
                : undefined
            );

            if (!isEmptyPropDelta(propDelta)) {
              leafSteps.push({ ...propDelta, id: targetId, op: 'set_props' });
            }

            if (!jsonEqual(beforeCur.children, afterCur.children)) {
              const sampleText = beforeCur.children.find(isTextNode);
              const textCtx =
                isSetValued && sampleText
                  ? Object.freeze({
                      ancestors,
                      parent: elemType,
                      path: [...descendedPath, 0],
                      placement: 'text' as const,
                      root: rootVal,
                      type: elemType,
                    })
                  : null;

              extractTextElementDiff(
                targetId,
                beforeCur,
                afterCur,
                leafSteps,
                isSetValued && sampleText && textCtx
                  ? (key) => isSetValued(sampleText, key, textCtx)
                  : undefined
              );
            }

            return [...leafSteps, ...extractRegisterSteps(before, after)];
          }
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
      const nodes = entry.afterIndex
        ? entry.afterIndex.value
        : (readNamedRootChildren(after.roots, root) ?? []);

      miniAfterRoots[root] = nodes;
    }

    for (const root of deletedRoots) {
      const entry = getDefined(rootEntries.get(root));
      const nodes = entry.beforeIndex
        ? entry.beforeIndex.value
        : (readNamedRootChildren(before.roots, root) ?? []);

      miniBeforeRoots[root] = nodes;
    }

    const miniBefore: JsonEditorValue = {
      children: beforeMain,
      ...(Object.keys(miniBeforeRoots).length > 0
        ? { roots: miniBeforeRoots }
        : {}),
    };
    const miniAfter: JsonEditorValue = {
      children: afterMain,
      ...(Object.keys(miniAfterRoots).length > 0
        ? { roots: miniAfterRoots }
        : {}),
    };

    const treeSteps = extractV4BetweenCore(miniBefore, miniAfter, {
      allowPartialJoins: options.allowPartialJoins,
      isSetValued: options.isSetValued,
      rootOffsets: offsets,
    });

    return [
      ...shiftTopLevelSteps(treeSteps, offsets),
      ...extractRegisterSteps(before, after),
    ];
  }

  // Multi-range case (e.g. two disjoint blocks updated in one root): if no
  // element ID crosses between ranges or roots, diff each range independently
  // without reading untouched blocks between them.
  if (createdRoots.length === 0 && deletedRoots.length === 0) {
    const allBeforeSets: Array<Set<string>> = [];
    const allAfterSets: Array<Set<string>> = [];

    for (const item of changedRoots) {
      for (let k = 0; k < item.beforeSlices.length; k += 1) {
        allBeforeSets.push(collectAllIds(getDefined(item.beforeSlices[k])));
        allAfterSets.push(collectAllIds(getDefined(item.afterSlices[k])));
      }
    }

    const crossSliceOverlap = allBeforeSets.some((bIds, i) =>
      allAfterSets.some(
        (aIds, j) => i !== j && [...bIds].some((id) => aIds.has(id))
      )
    );

    if (!crossSliceOverlap) {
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
          const offsets = new Map<string, number>();

          if (offset !== 0) offsets.set(item.root, offset);
          const rangeSteps = extractV4BetweenCore(
            toMini(item.root, getDefined(item.beforeSlices[k])),
            toMini(item.root, getDefined(item.afterSlices[k])),
            {
              allowPartialJoins: options.allowPartialJoins,
              isSetValued: options.isSetValued,
              rootOffsets: offsets,
            }
          );

          steps.push(...shiftTopLevelSteps(rangeSteps, offsets));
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
): readonly V4Step[] => {
  const sparse = extractV4BetweenSparse(before, after, options);

  if (sparse !== null) return sparse;

  return [
    ...extractV4BetweenCore(before, after, {
      allowPartialJoins: options.allowPartialJoins,
      isSetValued: options.isSetValued,
    }),
    ...extractRegisterSteps(before, after),
  ];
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
    if (!beforeRoots.has(root)) {
      emit({ op: 'create_root', root });
    }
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

  const hasUnpreservedEndMark = (
    source: JsonElementNode,
    target: JsonElementNode
  ): boolean => {
    const sourceAuthored = source.authored;

    if (!Array.isArray(sourceAuthored)) return false;

    const targetAuthored = Array.isArray(target.authored)
      ? target.authored
      : [];

    return sourceAuthored.some(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>).kind === 'end' &&
        !targetAuthored.some((other) => jsonEqual(entry, other))
    );
  };

  const plainTextSignature = (node: JsonElementNode): string => {
    let out = '';

    for (const child of node.children) {
      out += isElementNode(child) ? '\uFFFC' : child.text;
    }

    return out;
  };

  const hasSurvivingInlineInRange = (
    node: JsonElementNode,
    from: number,
    to: number
  ): boolean => {
    let off = 0;

    for (const child of node.children) {
      if (isElementNode(child)) {
        if (off >= from && off < to) {
          const cid = elementIdOf(child);

          if (cid !== null && afterIds.has(cid)) return true;
        }
        off += 1;
      } else {
        off += child.text.length;
      }
    }

    return false;
  };

  const findNextDeadTextBlock = (
    fromId: string
  ): Readonly<{
    descended: boolean;
    isDirectSibling: boolean;
    next: JsonElementNode;
    nextId: string;
  }> | null => {
    const startLoc = state.idMap.get(fromId);

    if (!startLoc) return null;

    let cursor = startLoc;

    while (true) {
      const siblings = cursor.parent
        ? cursor.parent.children
        : cursor.root === 'main'
          ? state.children
          : (readNamedRootChildren(state.roots, cursor.root) ?? []);

      if (cursor.index + 1 < siblings.length) {
        let candidate: JsonNode = siblings[cursor.index + 1];
        let direct = cursor === startLoc;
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
      const parentLoc = state.idMap.get(cursor.parentId);

      if (!parentLoc) return null;
      cursor = parentLoc;
    }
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
          const targetAfterSig = plainTextSignature(afterTarget);
          let currentSig = plainTextSignature(current);

          while (true) {
            const found = findNextDeadTextBlock(currentId);

            if (!found) break;

            const { descended, isDirectSibling, next, nextId } = found;
            const curLoc = getDefined(state.idMap.get(currentId));
            const nextSig = plainTextSignature(next);

            // Check exact single-step or chained joins (e.g. aa | bb | cc -> aabbcc).
            if (
              targetAfterSig.startsWith(currentSig) &&
              targetAfterSig.startsWith(nextSig, currentSig.length) &&
              (nextSig.length > 0 ||
                (isDirectSibling && current.type === next.type))
            ) {
              let matchedLen = currentSig.length + nextSig.length;
              let chainValid = matchedLen === targetAfterSig.length;
              const chain: Array<typeof found> = [found];
              let chainTailId = nextId;

              while (!chainValid && matchedLen < targetAfterSig.length) {
                const more = findNextDeadTextBlock(chainTailId);

                if (!more) break;
                const moreSig = plainTextSignature(more.next);

                if (
                  !targetAfterSig.startsWith(moreSig, matchedLen) ||
                  (moreSig.length === 0 &&
                    !(more.isDirectSibling && current.type === more.next.type))
                ) {
                  break;
                }
                chain.push(more);
                matchedLen += moreSig.length;
                chainTailId = more.nextId;
                if (matchedLen === targetAfterSig.length) chainValid = true;
              }

              if (chainValid) {
                let emittedAny = false;

                for (const item of chain) {
                  const latestLoc = getDefined(state.idMap.get(currentId));
                  const itemLoc = state.idMap.get(item.nextId);

                  if (!itemLoc) break;
                  const directNow =
                    itemLoc.parentId === latestLoc.parentId &&
                    itemLoc.root === latestLoc.root &&
                    itemLoc.index === latestLoc.index + 1;

                  if (!directNow) {
                    if (
                      afterParentIdById.get(currentId) !== latestLoc.parentId
                    ) {
                      break;
                    }
                    emit({
                      id: item.nextId,
                      op: 'move_node',
                      to:
                        latestLoc.parentId !== null
                          ? {
                              id: latestLoc.parentId,
                              index: latestLoc.index + 1,
                            }
                          : {
                              index: latestLoc.index + 1,
                              root: latestLoc.root,
                            },
                    });
                  }
                  emit({
                    op: 'join_nodes',
                    source: item.nextId,
                    target: currentId,
                  });
                  emittedAny = true;
                }
                if (emittedAny) {
                  currentSig = plainTextSignature(
                    getDefined(state.idMap.get(currentId)).node
                  );
                  continue;
                }
              }
            }

            if (
              options.allowPartialJoins &&
              !descended &&
              currentSig.length > 0 &&
              nextSig.length > 0 &&
              targetAfterSig.length > 0 &&
              targetAfterSig.length < currentSig.length + nextSig.length &&
              !currentSig.includes('\uFFFC') &&
              !nextSig.includes('\uFFFC') &&
              !targetAfterSig.includes('\uFFFC') &&
              !hasUnpreservedEndMark(next, afterTarget)
            ) {
              let prefixLen = 0;
              const maxPrefix = Math.min(
                currentSig.length,
                targetAfterSig.length
              );

              while (
                prefixLen < maxPrefix &&
                currentSig.charCodeAt(prefixLen) ===
                  targetAfterSig.charCodeAt(prefixLen)
              ) {
                prefixLen += 1;
              }

              let suffixLen = 0;
              const maxSuffix = Math.min(nextSig.length, targetAfterSig.length);

              while (
                suffixLen < maxSuffix &&
                nextSig.charCodeAt(nextSig.length - 1 - suffixLen) ===
                  targetAfterSig.charCodeAt(
                    targetAfterSig.length - 1 - suffixLen
                  )
              ) {
                suffixLen += 1;
              }

              if (
                prefixLen > 0 &&
                suffixLen > 0 &&
                prefixLen < currentSig.length &&
                prefixLen < targetAfterSig.length &&
                prefixLen + suffixLen >= targetAfterSig.length
              ) {
                const keepPrefix = prefixLen;
                const keepSuffix = targetAfterSig.length - keepPrefix;

                if (
                  !hasSurvivingInlineInRange(
                    curLoc.node,
                    keepPrefix,
                    currentSig.length
                  ) &&
                  !hasSurvivingInlineInRange(
                    next,
                    0,
                    nextSig.length - keepSuffix
                  )
                ) {
                  emit({
                    length: currentSig.length - keepPrefix,
                    offset: keepPrefix,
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
                  if (!isDirectSibling) {
                    emit({
                      id: nextId,
                      op: 'move_node',
                      to:
                        curLoc.parentId !== null
                          ? { id: curLoc.parentId, index: curLoc.index + 1 }
                          : { index: curLoc.index + 1, root: curLoc.root },
                    });
                  }
                  emit({
                    op: 'join_nodes',
                    source: nextId,
                    target: currentId,
                  });
                  currentSig = targetAfterSig;
                }
              }
            }

            break;
          }
        }
      }

      if (i < nodes.length) {
        const refreshed = nodes[i];

        if (isElementNode(refreshed)) detectJoins(refreshed.children);
      }
      i += 1;
    }
  };

  // 1. Remove elements in `before` that do not exist in `after` (top-down so
  //    removing a dead container drops its dead descendants in one step, while
  //    preserving any surviving descendants by skipping dead containers that
  //    still hold live descendants until those descendants move out).
  const hasSurvivingDescendant = (node: JsonElementNode): boolean => {
    for (const child of node.children) {
      if (!isElementNode(child)) continue;
      const cid = elementIdOf(child);

      if (
        (cid !== null && afterIds.has(cid)) ||
        hasSurvivingDescendant(child)
      ) {
        return true;
      }
    }
    return false;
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
        if (state.idMap.has(id)) {
          emit({ id, op: 'remove_node' });
        }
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

          if (inlineText.length > 0 && afterSig.includes(inlineText)) {
            continue;
          }
          if (state.idMap.has(cid)) {
            emit({ id: cid, op: 'remove_node' });
          }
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
        const curSig = plainTextSignature(stateLoc.node);
        const leftSig = plainTextSignature(current);

        if (isTextBearingElement(stateLoc.node)) {
          const next = targetNodes[i + 1];

          if (next && isElementNode(next) && isTextBearingElement(next)) {
            const nextId = elementIdOf(next);

            if (nextId !== null && !state.idMap.has(nextId)) {
              const rightSig = plainTextSignature(next);
              let splitAt = -1;
              let restoreNextPrefixLen = 0;

              if (
                leftSig.length < curSig.length &&
                curSig.startsWith(leftSig) &&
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
                let prefixLen = 0;
                const maxPrefix = Math.min(curSig.length, leftSig.length);

                while (
                  prefixLen < maxPrefix &&
                  curSig.charCodeAt(prefixLen) === leftSig.charCodeAt(prefixLen)
                ) {
                  prefixLen += 1;
                }

                let suffixLen = 0;
                const maxSuffix = Math.min(curSig.length, rightSig.length);

                while (
                  suffixLen < maxSuffix &&
                  curSig.charCodeAt(curSig.length - 1 - suffixLen) ===
                    rightSig.charCodeAt(rightSig.length - 1 - suffixLen)
                ) {
                  suffixLen += 1;
                }

                if (
                  prefixLen > 0 &&
                  suffixLen > 0 &&
                  prefixLen < curSig.length &&
                  suffixLen < curSig.length &&
                  prefixLen + suffixLen === curSig.length
                ) {
                  splitAt = prefixLen;
                  restoreNextPrefixLen = rightSig.length - suffixLen;
                }
              }

              if (splitAt !== -1) {
                const beforeProps = nodeProps(stateLoc.node);
                const nextProps = nodeProps(next);
                const splitProps: JsonRecord = {};

                for (const [k, v] of Object.entries(nextProps)) {
                  if (k === 'id' || k === 'children') continue;
                  if (!jsonEqual(beforeProps[k], v)) {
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
                if (restoreNextPrefixLen > 0) {
                  const nextStream = toV4TextStream(next.children);
                  let cursor = 0;

                  while (cursor < restoreNextPrefixLen) {
                    const unit = nextStream.units[cursor];

                    if (unit?.kind !== 'char') break;
                    const { marks } = unit;
                    let text = unit.ch;
                    let end = cursor + 1;

                    while (end < restoreNextPrefixLen) {
                      const nextUnit = nextStream.units[end];

                      if (
                        nextUnit?.kind !== 'char' ||
                        !jsonEqual(nextUnit.marks, marks)
                      ) {
                        break;
                      }
                      text += nextUnit.ch;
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
      }

      if (!isTextBearingElement(current)) {
        detectSplits(current.children);
      }
    }
  };

  detectSplits(after.children);
  for (const root of [...afterRoots].sort()) {
    const rootNodes = readNamedRootChildren(after.roots, root);

    if (rootNodes) detectSplits(rootNodes);
  }

  // 2. Reconcile each root and element top-down to match `after`.
  const reconcileElementList = (
    containerPlace: (index: number) => V4Place,
    parentId: string | null,
    targetNodes: readonly JsonNode[],
    rootName: string,
    parentPath: readonly number[]
  ) => {
    const findDeadDirectChildAncestor = (
      loc: NonNullable<ReturnType<typeof state.idMap.get>>
    ): Readonly<{ id: string; index: number }> | null => {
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

    const deferredDeadContainerIds = new Set<string>();
    const pruneEmptiedDeadContainers = (extraDeadId: string | null) => {
      const candidates = new Set(deferredDeadContainerIds);

      if (extraDeadId !== null) candidates.add(extraDeadId);
      for (const deadId of candidates) {
        const deadLoc = state.idMap.get(deadId);

        if (!deadLoc) {
          deferredDeadContainerIds.delete(deadId);
          continue;
        }
        if (!hasSurvivingDescendant(deadLoc.node)) {
          emit({ id: deadId, op: 'remove_node' });
          deferredDeadContainerIds.delete(deadId);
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

      // A text stream always keeps its text leaves, so no v4 step safely turns
      // a text block into a block container or back without corrupting forward
      // or inverted steps: that id is removed and reinserted.
      if (
        existing &&
        isTextBearingElement(existing.node) !== isTextBearingElement(targetNode)
      ) {
        emit({ id: targetId, op: 'remove_node' });
        existing = undefined;
      }

      let rescuedDeadId: string | null = null;

      if (!existing) {
        const insertIndex = targetIndex + deferredDeadContainerIds.size;
        const stripped = stripLiveDescendants(targetNode, state.idMap);

        emit({
          node: stripped,
          op: 'insert_node',
          to: containerPlace(insertIndex),
        });
      } else {
        const deadAncestor = findDeadDirectChildAncestor(existing);

        if (deadAncestor !== null) {
          rescuedDeadId = deadAncestor.id;
          if (
            deadAncestor.index ===
            targetIndex + deferredDeadContainerIds.size
          ) {
            deferredDeadContainerIds.add(deadAncestor.id);
          }
        }

        const insertIndex = targetIndex + deferredDeadContainerIds.size;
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

      const currentLoc = getDefined(state.idMap.get(targetId));
      const rootOffset =
        parentPath.length === 0 ? (options.rootOffsets?.get(rootName) ?? 0) : 0;
      const path = [...parentPath, targetIndex + rootOffset];
      const { isSetValued } = options;
      const elementPropContext = isSetValued
        ? buildV4PropertyContext(state, targetId, rootName, path, 'element')
        : null;
      const propDelta = propDeltaBetween(
        nodeProps(currentLoc.node),
        nodeProps(targetNode),
        isSetValued && elementPropContext
          ? (key) => isSetValued(currentLoc.node, key, elementPropContext)
          : undefined
      );

      if (!isEmptyPropDelta(propDelta)) {
        emit({ ...propDelta, id: targetId, op: 'set_props' });
      }

      if (isTextBearingElement(targetNode)) {
        // First ensure any surviving inline elements that belong inside
        // `targetNode` are present, and any dead inline children are removed.
        const currentNode = getDefined(state.idMap.get(targetId)).node;

        const emitTextDiff = (
          id: string,
          current: JsonElementNode,
          target: JsonElementNode,
          nodePath: readonly number[],
          liveIds?: ReadonlyMap<string, unknown>
        ) => {
          if (jsonEqual(current.children, target.children)) return;
          const textSteps: V4Step[] = [];
          const sample = current.children.find(isTextNode);
          const ctx =
            isSetValued && sample
              ? buildV4PropertyContext(
                  state,
                  id,
                  rootName,
                  [...nodePath, 0],
                  'text'
                )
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

        emitTextDiff(targetId, currentNode, targetNode, path, state.idMap);

        // Reconcile inline elements inside `targetNode` (props + text).
        const inlineAfter = targetNode.children.filter(isElementNode);

        for (const inlineTarget of inlineAfter) {
          const inlineId = elementIdOf(inlineTarget);

          if (!inlineId) continue;
          const inlineLoc = state.idMap.get(inlineId);

          if (!inlineLoc) continue;

          const inlinePath = [...path, inlineLoc.index];
          const inlinePropContext = isSetValued
            ? buildV4PropertyContext(
                state,
                inlineId,
                rootName,
                inlinePath,
                'element'
              )
            : null;
          const inlinePropDelta = propDeltaBetween(
            nodeProps(inlineLoc.node),
            nodeProps(inlineTarget),
            isSetValued && inlinePropContext
              ? (key) => isSetValued(inlineLoc.node, key, inlinePropContext)
              : undefined
          );

          if (!isEmptyPropDelta(inlinePropDelta)) {
            emit({ ...inlinePropDelta, id: inlineId, op: 'set_props' });
          }

          emitTextDiff(
            inlineId,
            getDefined(state.idMap.get(inlineId)).node,
            inlineTarget,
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

      pruneEmptiedDeadContainers(rescuedDeadId);
    }

    // Remove any trailing dead elements left in this container.
    const containerList =
      parentId === null
        ? (readDocumentRootChildren(state, rootName) ?? [])
        : getDefined(state.idMap.get(parentId)).node.children;
    const targetIds = new Set(
      targetNodes
        .map((n) => elementIdOf(n))
        .filter((id): id is string => id !== null)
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

  // 3. Remove any remaining dead containers whose live descendants have moved out.
  for (const [id] of [...state.idMap]) {
    if (!afterIds.has(id) && state.idMap.has(id)) {
      emit({ id, op: 'remove_node' });
    }
  }

  // 4. Delete roots removed in `after`.
  for (const root of [...beforeRoots].sort()) {
    if (!afterRoots.has(root)) {
      emit({ op: 'delete_root', root });
    }
  }

  return steps;
};
