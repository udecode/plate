import { getDefined } from '../../../internal/get-defined';
import { readNamedRootChildren } from '../../../internal/root-location';
import { canonicalJsonString } from '../../canonical-digest';
import {
  deriveValue,
  getValueRecords,
  type RecordStore,
  showValueRecords,
  withValueRecords,
} from '../../record-store';
import { countCoreWork } from '../../work';
import { cloneJson, jsonEqual, type JsonRecord } from '../json';
import { copyRoots, lazyRootOf, visitRootNames } from '../lazy-root';
import type { DocumentSetPropertyResolver } from '../root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  nodeProps,
} from '../tokens';
import {
  applyV4Steps,
  applyV4StepToState,
  cloneMutableV4State,
  createMutableV4State,
  elementStreamLength,
  finalizeMutableV4State,
  isTextBearingElement,
  type LocatedElement,
  type MutableV4State,
  toV4TextStream,
} from './apply';
import { extractV4Between } from './extract';
import { canonicalizeRebasedGrids } from './grid';
import {
  collectAllValueElementIds,
  collectElementIds,
  collectIntroducedIdsOfSteps,
  remapV4StepsIds,
} from './ids';
import { invertV4Steps } from './invert';
import { getValueIdLookup } from './lower';
import { applyV4RecordStep, transformV4RecordStepPair } from './record-steps';
import {
  adaptOverridingPropDelta,
  isTextStep,
  stripFixedPropsFromDelta,
  stripOverriddenPropDelta,
  transformInlineInsertWithText,
  transformSameTargetTextPair,
  transformUnwrapInlineWithText,
  transformWrapInlineWithText,
  type ValidateReplayChildren,
  type V4EscalationReason,
  type V4PairTransform,
  type V4RebaseOptions,
  type V4StepOutcome,
} from './text-ot';
import {
  applyPropDeltaToRecord,
  assertV4Step,
  isEmptyPropDelta,
  type V4Place,
  type V4PropDelta,
  type V4RecordStep,
  type V4Step,
} from './types';

type ElementInfo = Readonly<{
  index: number;
  inlineOffset: number | null;
  node: JsonElementNode;
  parentId: string | null;
  parentTextBearing: boolean;
  root: string;
}>;

type DocSnapshotIndex = Readonly<{
  elements: Readonly<{ get: (id: string) => ElementInfo | undefined }>;
  isInSubtree: (candidateId: string, ancestorId: string) => boolean;
  records: RecordStore;
  roots: Readonly<{ get: (root: string) => readonly JsonNode[] | undefined }>;
}>;

type ContainerKey = string;

const containerKeyOfRoot = (root: string): ContainerKey => `r:${root}`;
const containerKeyOfElement = (id: string): ContainerKey => `e:${id}`;

const containerKeyOfPlace = (place: V4Place): ContainerKey =>
  'root' in place
    ? containerKeyOfRoot(place.root)
    : containerKeyOfElement(place.id);

const containerKeyOfElementInfo = (info: ElementInfo): ContainerKey =>
  info.parentId === null
    ? containerKeyOfRoot(info.root)
    : containerKeyOfElement(info.parentId);

const placeOfElement = (info: ElementInfo, index = info.index): V4Place =>
  info.parentId === null
    ? { index, root: info.root }
    : { id: info.parentId, index };

const placesEqual = (left: V4Place, right: V4Place): boolean => {
  if ('root' in left && 'root' in right) {
    return left.root === right.root && left.index === right.index;
  }
  if ('index' in left && 'index' in right && 'id' in left && 'id' in right) {
    return left.id === right.id && left.index === right.index;
  }
  if ('offset' in left && 'offset' in right) {
    return left.id === right.id && left.offset === right.offset;
  }

  return false;
};

const inlineOffsetOf = (loc: LocatedElement): number | null => {
  if (loc.parent === null || !isTextBearingElement(loc.parent)) return null;

  let textOffset = 0;
  const siblings = loc.parent.children;

  for (let i = 0; i < loc.index; i += 1) {
    const sibling = getDefined(siblings[i]);

    textOffset += isElementNode(sibling) ? 1 : sibling.text.length;
  }

  return textOffset;
};

export const docViewFromMutableState = (
  state: MutableV4State
): DocSnapshotIndex => ({
  elements: {
    get(id) {
      const loc = state.idMap.get(id);

      if (!loc) return undefined;

      const parentTextBearing =
        loc.parent !== null && isTextBearingElement(loc.parent);

      return {
        index: loc.index,
        inlineOffset: parentTextBearing ? inlineOffsetOf(loc) : null,
        node: loc.node,
        parentId: loc.parentId,
        parentTextBearing,
        root: loc.root,
      };
    },
  },
  isInSubtree(candidateId, ancestorId) {
    if (candidateId === ancestorId) return true;

    let cursor = state.idMap.get(candidateId)?.parentId ?? null;

    while (cursor !== null) {
      if (cursor === ancestorId) return true;
      cursor = state.idMap.get(cursor)?.parentId ?? null;
    }

    return false;
  },
  get records() {
    return state.records;
  },
  roots: {
    get(root) {
      return root === 'main'
        ? state.children
        : readNamedRootChildren(state.roots, root);
    },
  },
});

const containerChildIds = (
  doc: DocSnapshotIndex,
  container: ContainerKey
): string[] => {
  const list = container.startsWith('r:')
    ? (doc.roots.get(container.slice(2)) ?? [])
    : (doc.elements.get(container.slice(2))?.node.children ?? []);
  const ids: string[] = [];

  for (const child of list) {
    if (isElementNode(child) && typeof child.id === 'string') {
      ids.push(child.id);
    }
  }

  return ids;
};

const isInSubtree = (
  doc: DocSnapshotIndex,
  candidateId: string,
  ancestorId: string
): boolean => doc.isInSubtree(candidateId, ancestorId);

const referencedElementIds = (step: V4Step): string[] => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text':
    case 'wrap_inline': {
      return [step.target];
    }
    case 'insert_node': {
      return 'id' in step.to ? [step.to.id] : [];
    }
    case 'remove_node':
    case 'split_node':
    case 'set_props': {
      return [step.id];
    }
    case 'move_node': {
      return 'id' in step.to ? [step.id, step.to.id] : [step.id];
    }
    case 'join_nodes': {
      return [step.target, step.source];
    }
    case 'unwrap_inline': {
      return [step.id, step.parent];
    }
    case 'create_root':
    case 'delete_root':
    case 'patch_record': {
      return [];
    }
  }
  return [];
};

const referencedRoots = (doc: DocSnapshotIndex, step: V4Step): string[] => {
  const out = new Set<string>();

  if (step.op === 'create_root' || step.op === 'delete_root') {
    out.add(step.root);
  }
  if (
    (step.op === 'insert_node' || step.op === 'move_node') &&
    'root' in step.to
  ) {
    out.add(step.to.root);
  }
  for (const id of referencedElementIds(step)) {
    const info = doc.elements.get(id);

    if (info) out.add(info.root);
  }

  return [...out];
};

const propDeltaFromStep = (
  step: Extract<V4Step, { op: 'format_text' | 'set_props' }>
): V4PropDelta => ({
  ...(step.add ? { add: step.add } : {}),
  ...(step.remove ? { remove: step.remove } : {}),
  ...(step.set ? { set: step.set } : {}),
  ...(step.unset ? { unset: step.unset } : {}),
});

const inlineIdsInRange = (
  node: JsonElementNode,
  offset: number,
  length: number
): string[] => {
  const ids: string[] = [];
  const end = offset + length;
  let cursor = 0;

  for (const child of node.children) {
    if (cursor >= end) break;
    if (isElementNode(child)) {
      if (cursor >= offset && typeof child.id === 'string') {
        ids.push(child.id);
      }
      cursor += 1;
    } else {
      cursor += child.text.length;
    }
  }

  return ids;
};

const computeSplitPropsDiff = (
  inherited: Readonly<JsonRecord>,
  desired: Readonly<JsonRecord>
): Readonly<{ props?: JsonRecord; unset?: readonly string[] }> => {
  const props: JsonRecord = {};
  const unset: string[] = [];

  for (const [key, val] of Object.entries(desired)) {
    if (key === 'id') continue;
    if (!jsonEqual(inherited[key], val)) {
      props[key] = cloneJson(val);
    }
  }
  for (const key of Object.keys(inherited)) {
    if (key === 'id') continue;
    if (!Object.hasOwn(desired, key)) {
      unset.push(key);
    }
  }

  return {
    ...(Object.keys(props).length > 0 ? { props } : {}),
    ...(unset.length > 0 ? { unset: unset.sort() } : {}),
  };
};

const computeSplitPropsFixup = (
  beforeProps: JsonRecord,
  inheritedOverride: Readonly<JsonRecord> | undefined,
  desiredOverride: Readonly<JsonRecord> | undefined
): Readonly<{ props?: JsonRecord; unset?: readonly string[] }> => {
  const inherited: JsonRecord = {
    ...beforeProps,
    ...(inheritedOverride ? cloneJson(inheritedOverride) : {}),
  };
  const desired: JsonRecord = {
    ...beforeProps,
    ...(desiredOverride ? cloneJson(desiredOverride) : {}),
  };

  return computeSplitPropsDiff(inherited, desired);
};

const placeWithIndex = (place: V4Place, index: number): V4Place =>
  'root' in place
    ? { index, root: place.root }
    : 'index' in place
      ? { id: place.id, index }
      : { id: place.id, offset: index };

const countRemainingBefore = (
  childIds: readonly string[],
  excludeId: string,
  targetIndex: number,
  alsoExcludeId?: string
): number => {
  const withoutOwn = childIds.filter((id) => id !== excludeId);
  let count = 0;
  const limit = Math.min(targetIndex, withoutOwn.length);

  for (let i = 0; i < limit; i += 1) {
    if (withoutOwn[i] !== alsoExcludeId) count += 1;
  }

  return count;
};

const okPair = (
  aPrime: readonly V4Step[],
  bPrime: readonly V4Step[],
  bOutcome: V4StepOutcome = 'applied'
): V4PairTransform => ({ aPrime, bOutcome, bPrime, ok: true });

const keepPair = (a: V4Step, b: V4Step): V4PairTransform => okPair([a], [b]);

const failPair = (reason: V4EscalationReason): V4PairTransform => ({
  ok: false,
  reason,
});

const orderedPair = (
  firstIsA: boolean,
  first: readonly V4Step[],
  second: readonly V4Step[],
  secondOutcome: V4StepOutcome = 'applied'
): V4PairTransform =>
  firstIsA
    ? okPair(first, second, secondOutcome)
    : okPair(second, first, first.length > 0 ? 'applied' : 'satisfied');

const resolveSplitInlinePiece = (
  doc: DocSnapshotIndex,
  targetInfo: ElementInfo | undefined,
  origNode: JsonElementNode,
  rightId: string,
  pieceProps?: NonNullable<
    V4RebaseOptions['splitOverlappingInlineWrap']
  >['pieceProps']
): JsonRecord | null => {
  if (!pieceProps || !targetInfo) return null;
  const targetPath: number[] = [];
  let cursor: ElementInfo | undefined = targetInfo;

  while (cursor) {
    targetPath.push(cursor.index);
    cursor =
      cursor.parentId !== null ? doc.elements.get(cursor.parentId) : undefined;
  }
  targetPath.reverse();

  return pieceProps(
    origNode,
    targetPath,
    targetInfo.root,
    doc.roots.get(targetInfo.root) ?? []
  );
};

const transformDeleteTextWithDeletedInline = (
  del: Extract<V4Step, { op: 'delete_text' }>,
  other: V4Step,
  doc: DocSnapshotIndex,
  delIsA: boolean,
  options?: V4RebaseOptions
): V4PairTransform | null => {
  const targetInfo = doc.elements.get(del.target);

  if (!targetInfo) return null;
  const deletedInlines = inlineIdsInRange(
    targetInfo.node,
    del.offset,
    del.length
  );

  if (deletedInlines.length === 0) return null;

  for (const inlineId of deletedInlines) {
    if (other.op === 'remove_node' && other.id === inlineId) {
      const shrunk: V4Step[] =
        del.length > 1 ? [{ ...del, length: del.length - 1 }] : [];

      return orderedPair(delIsA, shrunk, [], 'satisfied');
    }
    if (
      other.op === 'unwrap_inline' &&
      other.id === inlineId &&
      other.parent === del.target
    ) {
      const inlineInfo = doc.elements.get(inlineId);

      if (inlineInfo) {
        const innerLen = elementStreamLength(inlineInfo.node);

        return orderedPair(
          delIsA,
          [{ ...del, length: del.length + (innerLen - 1) }],
          [],
          'satisfied'
        );
      }
    }
    if (other.op === 'remove_node' && isInSubtree(doc, other.id, inlineId)) {
      return orderedPair(delIsA, [del], [], 'satisfied');
    }
    for (const refId of referencedElementIds(other)) {
      if (isInSubtree(doc, refId, inlineId)) {
        if (
          options?.dropBOnTargetDeleted &&
          delIsA &&
          other.op !== 'remove_node' &&
          isFilterableReplayStep(other) &&
          (other.op !== 'unwrap_inline' ||
            isInSubtree(doc, other.parent, inlineId))
        ) {
          return okPair([del], [], 'satisfied');
        }

        return failPair('target-deleted');
      }
    }
  }

  return null;
};

const isOnlyAuthoredSplitEndAdd = (
  step: Extract<V4Step, { op: 'set_props' }>
): boolean => {
  if (step.set || step.unset || step.remove || !step.add) return false;
  const addKeys = Object.keys(step.add);

  if (addKeys.length !== 1 || addKeys[0] !== 'authored') return false;
  const added = step.add.authored;

  return (
    Array.isArray(added) &&
    added.length > 0 &&
    added.every(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>).kind === 'end'
    )
  );
};

const transformSplitWithOther = (
  split: Extract<V4Step, { op: 'split_node' }>,
  other: V4Step,
  doc: DocSnapshotIndex,
  splitIsA: boolean,
  options?: V4RebaseOptions
): V4PairTransform => {
  const splitInfo = doc.elements.get(split.id);

  if (!splitInfo) return failPair('target-deleted');

  const textBearing = isTextBearingElement(splitInfo.node);
  const splitContainer = containerKeyOfElementInfo(splitInfo);
  const splitSiblingIndex = splitInfo.index;

  const wrapResult = (
    splitPrime: readonly V4Step[],
    otherPrime: readonly V4Step[],
    otherOutcome: V4StepOutcome = 'applied'
  ): V4PairTransform =>
    orderedPair(splitIsA, splitPrime, otherPrime, otherOutcome);

  // Same-target text / inline ops on the split element
  if (
    textBearing &&
    (other.op === 'insert_text' ||
      other.op === 'delete_text' ||
      other.op === 'format_text' ||
      other.op === 'wrap_inline') &&
    other.target === split.id
  ) {
    if (other.op === 'insert_text') {
      const otherAuthored = other.marks?.authored;
      const isAuthoredDeleteRestore =
        Array.isArray(otherAuthored) &&
        otherAuthored.some(
          (entry) =>
            typeof entry === 'object' &&
            entry !== null &&
            (entry as Record<string, unknown>).kind === 'delete'
        );
      const rightBiasAtSplit =
        !splitIsA &&
        other.offset === split.at &&
        (options?.historyRightBiasSplits?.has(split.id) === true ||
          options?.splitRightBiasAt?.get(split.id)?.has(split.at) === true ||
          (options?.policy === 'history' &&
            isAuthoredDeleteRestore &&
            split.at === elementStreamLength(splitInfo.node)));

      if (
        other.offset < split.at ||
        (other.offset === split.at && !rightBiasAtSplit)
      ) {
        return wrapResult(
          [{ ...split, at: split.at + other.text.length }],
          [other]
        );
      }

      return wrapResult(
        [split],
        [{ ...other, offset: other.offset - split.at, target: split.newId }]
      );
    }

    if (other.op === 'delete_text') {
      const dEnd = other.offset + other.length;

      if (dEnd <= split.at) {
        return wrapResult([{ ...split, at: split.at - other.length }], [other]);
      }
      if (other.offset >= split.at) {
        return wrapResult(
          [split],
          [{ ...other, offset: other.offset - split.at, target: split.newId }]
        );
      }

      return wrapResult(
        [{ ...split, at: other.offset }],
        [
          {
            length: split.at - other.offset,
            offset: other.offset,
            op: 'delete_text',
            target: split.id,
          },
          {
            length: dEnd - split.at,
            offset: 0,
            op: 'delete_text',
            target: split.newId,
          },
        ]
      );
    }

    if (other.op === 'format_text') {
      if (other.length === 0) {
        if (elementStreamLength(splitInfo.node) === 0) {
          return wrapResult(
            [split],
            [other, { ...other, offset: 0, target: split.newId }]
          );
        }
        if (other.offset > split.at) {
          return wrapResult(
            [split],
            [{ ...other, offset: other.offset - split.at, target: split.newId }]
          );
        }

        return wrapResult([split], [other]);
      }

      const fEnd = other.offset + other.length;

      if (fEnd <= split.at) return wrapResult([split], [other]);
      if (other.offset >= split.at) {
        return wrapResult(
          [split],
          [{ ...other, offset: other.offset - split.at, target: split.newId }]
        );
      }

      return wrapResult(
        [split],
        [
          { ...other, length: split.at - other.offset, offset: other.offset },
          {
            ...other,
            length: fEnd - split.at,
            offset: 0,
            target: split.newId,
          },
        ]
      );
    }

    // wrap_inline on split element
    const wEnd = other.offset + other.length;

    if (wEnd <= split.at) {
      return wrapResult(
        [{ ...split, at: split.at + (1 - other.length) }],
        [other]
      );
    }
    if (other.offset >= split.at) {
      return wrapResult(
        [split],
        [{ ...other, offset: other.offset - split.at, target: split.newId }]
      );
    }

    const wId = other.node.id;

    if (typeof wId === 'string' && wId.length > 0 && split.newId.length > 0) {
      const hasIdInDoc = options?.splitOverlappingInlineWrap?.hasIdInDoc;
      const pieceProps = options?.splitOverlappingInlineWrap?.pieceProps;
      let rightId = `${wId}.split.${split.newId}`;
      let counter = 1;

      while (
        doc.elements.get(rightId) !== undefined ||
        rightId === split.id ||
        rightId === split.newId ||
        (hasIdInDoc ? hasIdInDoc(rightId) : false)
      ) {
        rightId = `${wId}.split.${split.newId}.${counter}`;
        counter += 1;
      }

      const rightSplitProps = resolveSplitInlinePiece(
        doc,
        splitInfo,
        other.node,
        rightId,
        pieceProps
      );

      const leftLen = split.at - other.offset;
      const rightLen = wEnd - split.at;
      const rightNodeProps = rightSplitProps ?? nodeProps(other.node);
      const fix = computeSplitPropsDiff(nodeProps(other.node), rightNodeProps);
      const splitPrime: V4Step[] = [
        {
          at: leftLen,
          id: wId,
          newId: rightId,
          op: 'split_node',
          ...(fix.props ? { props: fix.props } : {}),
        },
        ...(fix.unset
          ? [{ id: rightId, op: 'set_props' as const, unset: fix.unset }]
          : []),
        { ...split, at: other.offset + 1 },
      ];
      const rightNode: JsonElementNode = {
        ...rightNodeProps,
        children: [],
        id: rightId,
        type: other.node.type,
      };
      const otherPrime: V4Step[] = [
        { ...other, length: leftLen },
        {
          length: rightLen,
          node: rightNode,
          offset: 0,
          op: 'wrap_inline',
          target: split.newId,
        },
      ];

      return wrapResult(splitPrime, otherPrime);
    }

    return failPair('inline-wrap-crossing');
  }

  if (other.op === 'unwrap_inline' && other.id === split.id) {
    if (split.newId.length > 0) {
      return wrapResult(
        [],
        [other, { id: split.newId, op: 'unwrap_inline', parent: other.parent }]
      );
    }

    return failPair('inline-wrap-crossing');
  }

  if (other.op === 'unwrap_inline' && other.parent === split.id) {
    const inlineInfo = doc.elements.get(other.id);

    if (!inlineInfo || inlineInfo.inlineOffset === null) {
      return failPair('target-deleted');
    }

    const innerLen = elementStreamLength(inlineInfo.node);

    if (inlineInfo.inlineOffset < split.at) {
      return wrapResult([{ ...split, at: split.at + (innerLen - 1) }], [other]);
    }

    return wrapResult([split], [{ ...other, parent: split.newId }]);
  }

  if (other.op === 'set_props' && other.id === split.id) {
    if (isOnlyAuthoredSplitEndAdd(other)) {
      const addedEnd = other.add?.authored ?? [];
      const existingAuthored = Array.isArray(
        (splitInfo.node as Record<string, unknown>).authored
      )
        ? ((splitInfo.node as Record<string, unknown>)
            .authored as readonly unknown[])
        : [];
      const newlyAdded = addedEnd.filter(
        (entry) =>
          !existingAuthored.some((existing) => jsonEqual(existing, entry))
      );
      const splitPrime: V4Step[] = [split];

      if (newlyAdded.length > 0) {
        splitPrime.push({
          id: split.id,
          op: 'set_props',
          remove: { authored: cloneJson(newlyAdded) },
        });
      }
      if (split.props && 'authored' in split.props) {
        splitPrime.push({ ...other, id: split.newId });
      }

      return wrapResult(splitPrime, [{ ...other, id: split.newId }]);
    }

    const delta = propDeltaFromStep(other);
    const forNewId = stripFixedPropsFromDelta(delta, split.props);

    if (
      !splitIsA &&
      (options?.policy === 'history' || options?.policy === 'replay') &&
      !isEmptyPropDelta(forNewId) &&
      !forNewId.add &&
      !forNewId.remove
    ) {
      // In history replay (e.g. undoing a merge), a peer's later prop edit on
      // the kept block should stay on `split.id` instead of leaking onto the
      // restored `split.newId` (which would also break sync restored-node hashes).
      const restoreSet: JsonRecord = {};
      const restoreUnset: string[] = [];
      const baseNode = splitInfo.node as Record<string, unknown>;
      const touchedKeys = new Set<string>([
        ...Object.keys(forNewId.set ?? {}),
        ...(forNewId.unset ?? []),
      ]);

      for (const key of touchedKeys) {
        if (baseNode[key] === undefined) {
          restoreUnset.push(key);
        } else {
          restoreSet[key] = cloneJson(baseNode[key] as JsonRecord[string]);
        }
      }

      const restoreStep: V4Step = {
        id: split.newId,
        op: 'set_props',
        ...(Object.keys(restoreSet).length > 0 ? { set: restoreSet } : {}),
        ...(restoreUnset.length > 0 ? { unset: restoreUnset } : {}),
      };

      return wrapResult([split, restoreStep], [other]);
    }

    const otherSteps: V4Step[] = [other];

    if (!isEmptyPropDelta(forNewId)) {
      otherSteps.push({ ...forNewId, id: split.newId, op: 'set_props' });
    }

    return wrapResult([split], otherSteps);
  }

  if (other.op === 'insert_node') {
    if ('id' in other.to && other.to.id === split.id) {
      const pos =
        textBearing && 'offset' in other.to
          ? other.to.offset
          : !textBearing && 'index' in other.to
            ? other.to.index
            : null;

      if (pos !== null) {
        return pos <= split.at
          ? wrapResult([{ ...split, at: split.at + 1 }], [other])
          : wrapResult(
              [split],
              [
                {
                  ...other,
                  to:
                    'offset' in other.to
                      ? { id: split.newId, offset: pos - split.at }
                      : { id: split.newId, index: pos - split.at },
                },
              ]
            );
      }
    }

    if (
      !('offset' in other.to) &&
      containerKeyOfPlace(other.to) === splitContainer &&
      other.to.index > splitSiblingIndex
    ) {
      return wrapResult(
        [split],
        [{ ...other, to: placeWithIndex(other.to, other.to.index + 1) }]
      );
    }

    return wrapResult([split], [other]);
  }

  if (other.op === 'remove_node') {
    const remInfo = doc.elements.get(other.id);

    if (!remInfo) return failPair('target-deleted');
    if (remInfo.parentId === split.id) {
      const pos = textBearing ? remInfo.inlineOffset : remInfo.index;

      if (pos !== null && pos < split.at) {
        return wrapResult([{ ...split, at: split.at - 1 }], [other]);
      }
    }

    return wrapResult([split], [other]);
  }

  if (other.op === 'move_node') {
    if (other.id === split.id) {
      if (
        !('offset' in other.to) &&
        split.newId.length > 0 &&
        !('id' in other.to && isInSubtree(doc, other.to.id, split.id))
      ) {
        const dstContainer = containerKeyOfPlace(other.to);
        const dstIdx = other.to.index;
        const movingRightInSame =
          dstContainer === splitContainer && dstIdx > splitInfo.index;
        const moveFirst: V4Step = movingRightInSame
          ? { ...other, to: placeWithIndex(other.to, dstIdx + 1) }
          : other;
        const moveSecond: V4Step = {
          id: split.newId,
          op: 'move_node',
          to: placeWithIndex(other.to, dstIdx + 1),
        };

        return wrapResult([split], [moveFirst, moveSecond]);
      }

      return failPair('move-conflict');
    }

    const moveInfo = doc.elements.get(other.id);

    if (!moveInfo) return failPair('target-deleted');

    const fromSplit = moveInfo.parentId === split.id;
    const intoSplit = 'id' in other.to && other.to.id === split.id;

    if (fromSplit || intoSplit) {
      if (fromSplit && intoSplit) {
        return failPair('move-conflict');
      }
      if (fromSplit) {
        const oldPos = textBearing ? moveInfo.inlineOffset : moveInfo.index;
        const nextSplit: V4Step =
          oldPos !== null && oldPos < split.at
            ? { ...split, at: split.at - 1 }
            : split;
        let nextMove: V4Step = other;

        if (
          !('offset' in other.to) &&
          containerKeyOfPlace(other.to) === splitContainer
        ) {
          const children = containerChildIds(doc, splitContainer);
          const withoutMoved = children.filter((cid) => cid !== other.id);
          const splitPosAfter = withoutMoved.indexOf(split.id);

          if (splitPosAfter !== -1 && other.to.index > splitPosAfter) {
            nextMove = {
              ...other,
              to: placeWithIndex(other.to, other.to.index + 1),
            };
          }
        }

        return wrapResult([nextSplit], [nextMove]);
      }

      // Moving into the split element from outside
      const pos =
        textBearing && 'offset' in other.to
          ? other.to.offset
          : !textBearing && 'index' in other.to
            ? other.to.index
            : null;

      if (pos !== null) {
        return pos <= split.at
          ? wrapResult([{ ...split, at: split.at + 1 }], [other])
          : wrapResult(
              [split],
              [
                {
                  ...other,
                  to:
                    'offset' in other.to
                      ? { id: split.newId, offset: pos - split.at }
                      : { id: split.newId, index: pos - split.at },
                },
              ]
            );
      }

      return failPair('move-conflict');
    }

    // Move destination is in the same parent container as the split block
    if (
      !('offset' in other.to) &&
      containerKeyOfPlace(other.to) === splitContainer
    ) {
      const children = containerChildIds(doc, splitContainer);
      const withoutMoved = children.filter((cid) => cid !== other.id);
      const splitPosAfter = withoutMoved.indexOf(split.id);

      if (splitPosAfter !== -1 && other.to.index > splitPosAfter) {
        return wrapResult(
          [split],
          [{ ...other, to: placeWithIndex(other.to, other.to.index + 1) }]
        );
      }
    }

    return wrapResult([split], [other]);
  }

  if (other.op === 'join_nodes') {
    if (other.target === split.id) {
      const targetInfo = doc.elements.get(other.target);
      const sourceInfo = doc.elements.get(other.source);

      if (
        targetInfo &&
        sourceInfo &&
        isTextBearingElement(targetInfo.node) ===
          isTextBearingElement(sourceInfo.node)
      ) {
        return wrapResult([split], [{ ...other, target: split.newId }]);
      }

      return failPair('not-adjacent');
    }
    if (other.source === split.id) {
      const targetInfo = doc.elements.get(other.target);

      if (targetInfo && isTextBearingElement(targetInfo.node) === textBearing) {
        const joinOffset = textBearing
          ? elementStreamLength(targetInfo.node)
          : targetInfo.node.children.length;
        const desiredRight: JsonRecord = {
          ...nodeProps(splitInfo.node),
          ...(split.props ? cloneJson(split.props) : {}),
        };
        const fix = computeSplitPropsDiff(
          nodeProps(targetInfo.node),
          desiredRight
        );
        const splitPrime: V4Step[] = [
          {
            at: joinOffset + split.at,
            id: other.target,
            newId: split.newId,
            op: 'split_node',
            ...(fix.props ? { props: fix.props } : {}),
          },
          ...(fix.unset
            ? [{ id: split.newId, op: 'set_props' as const, unset: fix.unset }]
            : []),
        ];

        return wrapResult(splitPrime, [other]);
      }

      return failPair('not-adjacent');
    }
    const sourceInfo = doc.elements.get(other.source);

    if (sourceInfo && sourceInfo.parentId === split.id && !textBearing) {
      if (sourceInfo.index < split.at) {
        return wrapResult([{ ...split, at: split.at - 1 }], [other]);
      }
      if (sourceInfo.index === split.at) {
        // Target is at split.at - 1 and source is at split.at -> split separates them!
        return failPair('not-adjacent');
      }
    }

    return wrapResult([split], [other]);
  }

  if (other.op === 'split_node') {
    if (other.id !== split.id) {
      const otherInfo = doc.elements.get(other.id);

      if (
        otherInfo &&
        otherInfo.parentId === split.id &&
        !textBearing &&
        otherInfo.index < split.at
      ) {
        return wrapResult([{ ...split, at: split.at + 1 }], [other]);
      }
      if (
        splitInfo.parentId === other.id &&
        otherInfo &&
        !isTextBearingElement(otherInfo.node) &&
        splitInfo.index < other.at
      ) {
        return wrapResult([split], [{ ...other, at: other.at + 1 }]);
      }

      return wrapResult([split], [other]);
    }

    const sA = splitIsA ? split : other;
    const sB = splitIsA ? other : split;
    const beforeProps = nodeProps(splitInfo.node);
    const aFirst = sA.at <= sB.at;
    const first = aFirst ? sA : sB;
    const second = aFirst ? sB : sA;
    const fix = computeSplitPropsFixup(beforeProps, first.props, second.props);
    const secondPrime: V4Step[] = [
      {
        at: second.at - first.at,
        id: first.newId,
        newId: second.newId,
        op: 'split_node',
        ...(fix.props ? { props: fix.props } : {}),
      },
      ...(fix.unset
        ? [{ id: second.newId, op: 'set_props' as const, unset: fix.unset }]
        : []),
    ];

    return orderedPair(aFirst, [first], secondPrime);
  }

  return wrapResult([split], [other]);
};

const transformJoinWithOther = (
  join: Extract<V4Step, { op: 'join_nodes' }>,
  other: V4Step,
  doc: DocSnapshotIndex,
  joinIsA: boolean,
  options?: V4RebaseOptions
): V4PairTransform => {
  const targetInfo = doc.elements.get(join.target);
  const sourceInfo = doc.elements.get(join.source);

  if (!targetInfo || !sourceInfo) {
    return failPair('target-deleted');
  }

  const textBearing = isTextBearingElement(targetInfo.node);
  const getLeftLen = () =>
    textBearing
      ? elementStreamLength(targetInfo.node)
      : targetInfo.node.children.length;
  const joinContainer = containerKeyOfElementInfo(sourceInfo);
  const sourceIndex = sourceInfo.index;

  const wrapResult = (
    joinPrime: readonly V4Step[],
    otherPrime: readonly V4Step[],
    otherOutcome: V4StepOutcome = 'applied'
  ): V4PairTransform =>
    orderedPair(joinIsA, joinPrime, otherPrime, otherOutcome);

  if (other.op === 'join_nodes') {
    if (other.target === join.target && other.source === join.source) {
      return okPair([], [], 'satisfied');
    }
    if (other.target === join.source && other.source !== join.target) {
      const otherSourceInfo = doc.elements.get(other.source);

      if (
        otherSourceInfo &&
        isTextBearingElement(otherSourceInfo.node) === textBearing
      ) {
        return wrapResult(
          [join],
          [{ op: 'join_nodes', source: other.source, target: join.target }]
        );
      }
    }
    if (other.source === join.target && other.target !== join.source) {
      const otherTargetInfo = doc.elements.get(other.target);

      if (
        otherTargetInfo &&
        isTextBearingElement(otherTargetInfo.node) === textBearing
      ) {
        return wrapResult(
          [{ op: 'join_nodes', source: join.source, target: other.target }],
          [other]
        );
      }
    }
    if (
      other.target === join.target ||
      other.source === join.source ||
      other.target === join.source ||
      other.source === join.target
    ) {
      return failPair('not-adjacent');
    }

    return wrapResult([join], [other]);
  }

  if (other.op === 'set_props') {
    if (other.id === join.source) {
      if (isOnlyAuthoredSplitEndAdd(other)) {
        const retargeted: V4Step = { ...other, id: join.target };

        return wrapResult([join, retargeted], [retargeted]);
      }

      if (options?.policy) {
        return wrapResult([join], [], 'satisfied');
      }

      return failPair('target-deleted');
    }

    return wrapResult([join], [other]);
  }

  if (
    other.op === 'insert_text' ||
    other.op === 'delete_text' ||
    other.op === 'format_text' ||
    other.op === 'wrap_inline'
  ) {
    if (other.target === join.source) {
      const leftLen = getLeftLen();

      if (other.op === 'format_text' && other.length === 0) {
        const sourceLen = elementStreamLength(sourceInfo.node);

        if (leftLen === 0 && sourceLen === 0) {
          return wrapResult([join], [{ ...other, target: join.target }]);
        }

        return wrapResult([join], [], 'satisfied');
      }

      return wrapResult(
        [join],
        [{ ...other, offset: other.offset + leftLen, target: join.target }]
      );
    }

    return wrapResult([join], [other]);
  }

  if (other.op === 'unwrap_inline') {
    if (other.parent === join.source) {
      return wrapResult([join], [{ ...other, parent: join.target }]);
    }

    return wrapResult([join], [other]);
  }

  if (other.op === 'insert_node') {
    if ('id' in other.to && other.to.id === join.source) {
      const leftLen = getLeftLen();

      return wrapResult(
        [join],
        [
          {
            ...other,
            to:
              'offset' in other.to
                ? { id: join.target, offset: other.to.offset + leftLen }
                : { id: join.target, index: other.to.index + leftLen },
          },
        ]
      );
    }

    if (
      !('offset' in other.to) &&
      containerKeyOfPlace(other.to) === joinContainer
    ) {
      if (other.to.index === sourceIndex) {
        if (options?.historyRejoinOnMove) {
          return wrapResult(
            [
              {
                id: join.source,
                op: 'move_node',
                to: placeWithIndex(other.to, sourceIndex),
              },
              join,
            ],
            [other]
          );
        }

        // Inserting strictly between target and source breaks adjacency!
        return failPair('not-adjacent');
      }
      if (other.to.index > sourceIndex) {
        return wrapResult(
          [join],
          [{ ...other, to: placeWithIndex(other.to, other.to.index - 1) }]
        );
      }
    }

    return wrapResult([join], [other]);
  }

  if (other.op === 'move_node') {
    if (other.id === join.target || other.id === join.source) {
      const canRejoinTarget =
        other.id === join.target &&
        !('offset' in other.to) &&
        (options?.historyRejoinOnMove === true ||
          (!joinIsA &&
            'id' in other.to &&
            options?.rejoinMoveTargetContainers?.has(other.to.id) === true)) &&
        !(
          'id' in other.to &&
          (isInSubtree(doc, other.to.id, join.source) ||
            isInSubtree(doc, other.to.id, join.target))
        );

      if (canRejoinTarget && !('offset' in other.to)) {
        const dstParentId = 'id' in other.to ? other.to.id : null;
        const emptiesSourceParent =
          options?.historyRejoinOnMove === true &&
          sourceInfo.parentId !== null &&
          sourceInfo.parentId !== dstParentId &&
          containerChildIds(doc, joinContainer).length <=
            (targetInfo.parentId === sourceInfo.parentId ? 2 : 1);

        if (emptiesSourceParent && !options.canRemoveEmptyParent) {
          return failPair('not-adjacent');
        }
        let nextOtherTo: V4Place = other.to;
        let moveSourceIdx = other.to.index + 1;

        if (containerKeyOfPlace(other.to) === joinContainer) {
          const children = containerChildIds(doc, joinContainer);
          const withoutMoved = children.filter((cid) => cid !== other.id);
          const sourcePosAfter = withoutMoved.indexOf(join.source);

          if (sourcePosAfter !== -1 && other.to.index > sourcePosAfter) {
            nextOtherTo = placeWithIndex(other.to, other.to.index - 1);
            moveSourceIdx = other.to.index;
          }
        }
        const moveSourceTo = placeWithIndex(other.to, moveSourceIdx);
        const remEmpty: V4Step[] =
          emptiesSourceParent && sourceInfo.parentId !== null
            ? [{ id: sourceInfo.parentId, op: 'remove_node' }]
            : [];

        return wrapResult(
          [
            { id: join.source, op: 'move_node', to: moveSourceTo },
            join,
            ...remEmpty,
          ],
          [{ ...other, to: nextOtherTo }, ...remEmpty]
        );
      }

      if (
        options?.historyRejoinOnMove &&
        !joinIsA &&
        other.id === join.source &&
        !('offset' in other.to) &&
        !(
          'id' in other.to &&
          (isInSubtree(doc, other.to.id, join.source) ||
            isInSubtree(doc, other.to.id, join.target))
        )
      ) {
        return okPair(
          [],
          [
            {
              id: join.source,
              op: 'move_node',
              to: placeOfElement(targetInfo, targetInfo.index + 1),
            },
            join,
          ]
        );
      }

      return failPair('not-adjacent');
    }
    if ('id' in other.to && other.to.id === join.source) {
      const leftLen = getLeftLen();

      return wrapResult(
        [join],
        [
          {
            ...other,
            to:
              'offset' in other.to
                ? { id: join.target, offset: other.to.offset + leftLen }
                : { id: join.target, index: other.to.index + leftLen },
          },
        ]
      );
    }

    if (
      !('offset' in other.to) &&
      containerKeyOfPlace(other.to) === joinContainer
    ) {
      const children = containerChildIds(doc, joinContainer);
      const withoutMoved = children.filter((cid) => cid !== other.id);
      const sourcePosAfter = withoutMoved.indexOf(join.source);

      if (sourcePosAfter !== -1 && other.to.index === sourcePosAfter) {
        if (options?.historyRejoinOnMove && !joinIsA) {
          return okPair(
            [other],
            [
              {
                id: join.source,
                op: 'move_node',
                to: placeWithIndex(other.to, sourcePosAfter),
              },
              join,
            ]
          );
        }

        return failPair('not-adjacent');
      }
      if (sourcePosAfter !== -1 && other.to.index > sourcePosAfter) {
        return wrapResult(
          [join],
          [{ ...other, to: placeWithIndex(other.to, other.to.index - 1) }]
        );
      }
    }

    return wrapResult([join], [other]);
  }

  return wrapResult([join], [other]);
};

const transformInlineRemoveWithText = (
  rem: Extract<V4Step, { op: 'remove_node' }>,
  remInfo: ElementInfo,
  other: V4Step,
  remIsA: boolean
): V4PairTransform | null => {
  if (
    !remInfo.parentTextBearing ||
    remInfo.parentId === null ||
    remInfo.inlineOffset === null
  ) {
    return null;
  }
  const { inlineOffset: inlineOff, parentId } = remInfo;
  const wrapResult = (
    remPrime: readonly V4Step[],
    otherPrime: readonly V4Step[],
    otherOutcome: V4StepOutcome = 'applied'
  ) => orderedPair(remIsA, remPrime, otherPrime, otherOutcome);

  if (other.op === 'insert_text' && other.target === parentId) {
    return wrapResult(
      [rem],
      [
        other.offset > inlineOff
          ? { ...other, offset: other.offset - 1 }
          : other,
      ]
    );
  }
  if (
    (other.op === 'delete_text' ||
      other.op === 'format_text' ||
      other.op === 'wrap_inline') &&
    other.target === parentId
  ) {
    if (other.op === 'format_text' && other.length === 0) {
      return wrapResult([rem], [other]);
    }
    if (other.offset + other.length <= inlineOff) {
      return wrapResult([rem], [other]);
    }
    if (other.offset > inlineOff) {
      return wrapResult([rem], [{ ...other, offset: other.offset - 1 }]);
    }
    if (other.op === 'wrap_inline') return failPair('inline-wrap-crossing');
    const shrunk: V4Step[] =
      other.length > 1 ? [{ ...other, length: other.length - 1 }] : [];

    return wrapResult(
      other.op === 'delete_text' ? [] : [rem],
      shrunk,
      shrunk.length > 0 ? 'applied' : 'satisfied'
    );
  }
  if (
    other.op === 'insert_node' &&
    'offset' in other.to &&
    other.to.id === parentId
  ) {
    return wrapResult(
      [rem],
      [
        other.to.offset > inlineOff
          ? { ...other, to: { id: parentId, offset: other.to.offset - 1 } }
          : other,
      ]
    );
  }

  return null;
};

const isElementCreatingStep = (
  step: V4Step
): step is Extract<
  V4Step,
  { op: 'insert_node' | 'split_node' | 'wrap_inline' }
> =>
  step.op === 'insert_node' ||
  step.op === 'split_node' ||
  step.op === 'wrap_inline';

const subtreeContainsElementId = (
  node: JsonElementNode,
  id: string
): boolean => {
  if (typeof node.id === 'string' && node.id === id) return true;
  for (const child of node.children) {
    if (isElementNode(child) && subtreeContainsElementId(child, id)) {
      return true;
    }
  }

  return false;
};

const subtreeOverlapsElementIds = (
  node: JsonElementNode,
  ids: ReadonlySet<string>
): boolean => {
  if (typeof node.id === 'string' && ids.has(node.id)) return true;
  for (const child of node.children) {
    if (isElementNode(child) && subtreeOverlapsElementIds(child, ids)) {
      return true;
    }
  }

  return false;
};

const stepCreatedElementId = (
  step: Extract<V4Step, { op: 'split_node' | 'wrap_inline' }>
): string | null => {
  if (step.op === 'split_node') {
    return step.newId.length > 0 ? step.newId : null;
  }

  return typeof step.node.id === 'string' && step.node.id.length > 0
    ? step.node.id
    : null;
};

const stepsCreateCollidingElementId = (a: V4Step, b: V4Step): boolean => {
  if (!isElementCreatingStep(a) || !isElementCreatingStep(b)) return false;

  if (a.op !== 'insert_node') {
    const aId = stepCreatedElementId(a);

    if (aId === null) return false;
    if (b.op !== 'insert_node') return aId === stepCreatedElementId(b);

    return subtreeContainsElementId(b.node, aId);
  }
  if (b.op !== 'insert_node') {
    const bId = stepCreatedElementId(b);

    if (bId === null) return false;

    return subtreeContainsElementId(a.node, bId);
  }

  const aRootId =
    typeof a.node.id === 'string' && a.node.id.length > 0 ? a.node.id : null;
  const bRootId =
    typeof b.node.id === 'string' && b.node.id.length > 0 ? b.node.id : null;

  if (aRootId !== null && aRootId === bRootId) return true;

  const aIds = collectElementIds([a.node]);
  if (aIds.size === 0) return false;

  return subtreeOverlapsElementIds(b.node, aIds);
};

/**
 * Complete `14 x 14` single-step pair transformer (`a` admitted before `b` on
 * exact cell document `doc`). Every pair either returns an exact TP-1
 * convergent `{ aPrime, bPrime, bOutcome }` or an explicit escalation reason.
 */
const isStructuralChildOpOn = (
  doc: DocSnapshotIndex,
  destId: string,
  other: V4Step
): boolean =>
  (other.op === 'split_node' &&
    (other.id === destId || doc.elements.get(other.id)?.parentId === destId)) ||
  (other.op === 'join_nodes' &&
    (other.target === destId ||
      other.source === destId ||
      doc.elements.get(other.source)?.parentId === destId)) ||
  (other.op === 'remove_node' &&
    doc.elements.get(other.id)?.parentId === destId) ||
  (other.op === 'insert_node' &&
    'id' in other.to &&
    !('offset' in other.to) &&
    other.to.id === destId) ||
  (other.op === 'move_node' &&
    (('id' in other.to && !('offset' in other.to) && other.to.id === destId) ||
      doc.elements.get(other.id)?.parentId === destId));

const checkMismatchedCoordinateConflict = (
  doc: DocSnapshotIndex,
  step: V4Step,
  other: V4Step
): V4PairTransform | null => {
  if (
    isTextStep(step) ||
    step.op === 'wrap_inline' ||
    step.op === 'unwrap_inline'
  ) {
    const targetId = step.op === 'unwrap_inline' ? step.parent : step.target;
    const destInfo = doc.elements.get(targetId);

    if (
      destInfo &&
      !isTextBearingElement(destInfo.node) &&
      isStructuralChildOpOn(doc, targetId, other)
    ) {
      return failPair(
        step.op === 'wrap_inline' || step.op === 'unwrap_inline'
          ? 'inline-wrap-crossing'
          : 'move-conflict'
      );
    }

    return null;
  }

  if (
    (step.op !== 'insert_node' && step.op !== 'move_node') ||
    !('id' in step.to)
  ) {
    return null;
  }

  const destId = step.to.id;
  const usesOffset = 'offset' in step.to;

  if (
    !usesOffset &&
    other.op === 'unwrap_inline' &&
    (other.id === destId || other.parent === destId)
  ) {
    return failPair('inline-wrap-crossing');
  }

  const destInfo = doc.elements.get(destId);

  if (!destInfo) return null;

  const destTextBearing = isTextBearingElement(destInfo.node);

  if (destTextBearing && !usesOffset) {
    if (other.op === 'wrap_inline' && other.target === destId) {
      return failPair('inline-wrap-crossing');
    }
    if (
      (isTextStep(other) && other.target === destId) ||
      (other.op === 'split_node' &&
        (other.id === destId ||
          doc.elements.get(other.id)?.parentId === destId)) ||
      (other.op === 'join_nodes' &&
        (other.target === destId ||
          other.source === destId ||
          doc.elements.get(other.source)?.parentId === destId)) ||
      (other.op === 'remove_node' &&
        doc.elements.get(other.id)?.parentId === destId) ||
      (other.op === 'insert_node' &&
        'offset' in other.to &&
        other.to.id === destId) ||
      (other.op === 'move_node' &&
        (step.op === 'move_node' ||
          ('id' in other.to && other.to.id === destId) ||
          doc.elements.get(other.id)?.parentId === destId))
    ) {
      return failPair('move-conflict');
    }

    return null;
  }

  if (
    !destTextBearing &&
    usesOffset &&
    isStructuralChildOpOn(doc, destId, other)
  ) {
    return failPair('move-conflict');
  }

  return null;
};

export const transformV4StepPair = (
  doc: DocSnapshotIndex,
  a: V4Step,
  b: V4Step,
  options?: V4RebaseOptions,
  bWinsInsertTie = false
): V4PairTransform => {
  if (
    options?.deduplicateEqualRestores &&
    a.op === 'insert_node' &&
    b.op === 'insert_node' &&
    isElementNode(a.node) &&
    isElementNode(b.node) &&
    typeof a.node.id === 'string' &&
    a.node.id.length > 0 &&
    a.node.id === b.node.id
  ) {
    if (
      placesEqual(a.to, b.to) &&
      canonicalJsonString(a.node) === canonicalJsonString(b.node)
    ) {
      return okPair([], [], 'satisfied');
    }

    return failPair('root-content-diverged');
  }

  if (
    options?.deduplicateEqualInserts &&
    a.op === 'insert_node' &&
    b.op === 'insert_node' &&
    placesEqual(a.to, b.to) &&
    !(
      isElementNode(a.node) &&
      a.node.children.length === 0 &&
      isElementNode(b.node) &&
      b.node.children.length === 0
    ) &&
    nodesEqualIgnoringIds(a.node, b.node)
  ) {
    if (canonicalJsonString(a.node) === canonicalJsonString(b.node)) {
      return okPair([], [], 'satisfied');
    }
    if (
      isElementNode(b.node) &&
      typeof b.node.id === 'string' &&
      b.node.id.length > 0
    ) {
      return okPair([{ id: b.node.id, op: 'remove_node' }, a], [], 'satisfied');
    }
  }

  if (stepsCreateCollidingElementId(a, b)) {
    return failPair('move-conflict');
  }

  const coordConflict =
    checkMismatchedCoordinateConflict(doc, a, b) ??
    checkMismatchedCoordinateConflict(doc, b, a);

  if (coordConflict) return coordConflict;

  // 1. Mutable record ops (patch_record)
  if (a.op === 'patch_record' || b.op === 'patch_record') {
    if (a.op !== 'patch_record' || b.op !== 'patch_record') {
      return keepPair(a, b);
    }

    return transformV4RecordStepPair(doc.records, a, b);
  }

  // 2. Root lifecycle (create_root, delete_root)
  if (a.op === 'create_root' || b.op === 'create_root') {
    if (a.op === 'create_root' && b.op === 'create_root') {
      if (a.root === b.root) {
        return okPair([], [], 'satisfied');
      }

      return keepPair(a, b);
    }

    const createStep =
      a.op === 'create_root'
        ? a
        : (b as Extract<V4Step, { op: 'create_root' }>);
    const other = a.op === 'create_root' ? b : a;

    if (referencedRoots(doc, other).includes(createStep.root)) {
      return failPair('root-conflict');
    }

    return keepPair(a, b);
  }

  if (a.op === 'delete_root' || b.op === 'delete_root') {
    if (a.op === 'delete_root' && b.op === 'delete_root') {
      if (a.root === b.root) {
        return okPair([], [], 'satisfied');
      }

      return keepPair(a, b);
    }

    const delIsA = a.op === 'delete_root';
    const delStep = delIsA ? a : (b as Extract<V4Step, { op: 'delete_root' }>);
    const other = delIsA ? b : a;

    if (referencedRoots(doc, other).includes(delStep.root)) {
      if (other.op === 'remove_node') {
        return orderedPair(delIsA, [delStep], [], 'satisfied');
      }

      return failPair('target-deleted');
    }

    return keepPair(a, b);
  }

  // 3. remove_node vs everything
  if (a.op === 'remove_node' || b.op === 'remove_node') {
    if (a.op === 'remove_node' && b.op === 'remove_node') {
      if (a.id === b.id) {
        return okPair([], [], 'satisfied');
      }
      if (isInSubtree(doc, b.id, a.id)) {
        return okPair([a], [], 'satisfied');
      }
      if (isInSubtree(doc, a.id, b.id)) {
        return okPair([], [b]);
      }

      return keepPair(a, b);
    }

    const remIsA = a.op === 'remove_node';
    const rem = remIsA ? a : (b as Extract<V4Step, { op: 'remove_node' }>);
    const other = remIsA ? b : a;
    const remInfo = doc.elements.get(rem.id);

    if (!remInfo) return failPair('target-deleted');

    // Any op referencing rem.id or its descendants -> target-deleted
    // (includes R1-R3 remove_node(p1/p2) vs join_nodes(p1, p2)!)
    for (const refId of referencedElementIds(other)) {
      if (isInSubtree(doc, refId, rem.id)) {
        if (
          other.op === 'unwrap_inline' &&
          other.id === rem.id &&
          remInfo.parentTextBearing &&
          remInfo.parentId === other.parent &&
          remInfo.inlineOffset !== null
        ) {
          const innerLen = elementStreamLength(remInfo.node);
          const delContent: V4Step[] =
            innerLen > 0
              ? [
                  {
                    length: innerLen,
                    offset: remInfo.inlineOffset,
                    op: 'delete_text',
                    target: other.parent,
                  },
                ]
              : [];

          return orderedPair(remIsA, delContent, [], 'satisfied');
        }
        if (
          options?.policy &&
          !remIsA &&
          other.op === 'move_node' &&
          other.id !== rem.id &&
          isInSubtree(doc, other.id, rem.id) &&
          'id' in other.to &&
          isInSubtree(doc, other.to.id, rem.id)
        ) {
          return okPair([], [rem]);
        }
        if (
          options?.policy &&
          !remIsA &&
          other.op === 'insert_node' &&
          !('offset' in other.to) &&
          'id' in other.to &&
          isInSubtree(doc, other.to.id, rem.id) &&
          other.node.children.length === 0 &&
          !isTextBearingElement(other.node)
        ) {
          return okPair([], [rem]);
        }
        if (
          options?.policy &&
          remIsA &&
          other.op === 'move_node' &&
          !('offset' in other.to) &&
          'id' in other.to &&
          other.to.id === rem.id &&
          !isInSubtree(doc, other.id, rem.id) &&
          isEmptyContainerSubtree(remInfo.node)
        ) {
          const remPlace = placeOfElement(remInfo);
          const otherInfo = doc.elements.get(other.id);
          const sameContainerBefore =
            otherInfo !== undefined &&
            containerKeyOfElementInfo(otherInfo) ===
              containerKeyOfElementInfo(remInfo) &&
            otherInfo.index < remInfo.index;

          return okPair(
            [{ id: other.id, op: 'move_node', to: remPlace }, rem],
            [
              {
                ...other,
                to: placeWithIndex(
                  remPlace,
                  sameContainerBefore ? remInfo.index - 1 : remInfo.index
                ),
              },
            ]
          );
        }
        if (
          options?.historyRemoveOverMove &&
          !remIsA &&
          other.op === 'move_node'
        ) {
          if (isInSubtree(doc, other.id, rem.id)) {
            const escaped =
              other.id !== rem.id &&
              !('id' in other.to && isInSubtree(doc, other.to.id, rem.id));

            if (!escaped) {
              return okPair([], [rem]);
            }
            if (options.historyRemovedIds?.has(other.id)) {
              return okPair([], [{ id: other.id, op: 'remove_node' }, rem]);
            }

            const otherInfo = doc.elements.get(other.id);

            if (otherInfo) {
              let nextTo: V4Place = other.to;

              if (!('offset' in other.to)) {
                if (
                  containerKeyOfPlace(other.to) ===
                    containerKeyOfElementInfo(remInfo) &&
                  other.to.index > remInfo.index
                ) {
                  nextTo = placeWithIndex(other.to, other.to.index - 1);
                }
              } else if (
                remInfo.parentTextBearing &&
                remInfo.parentId === other.to.id &&
                remInfo.inlineOffset !== null &&
                other.to.offset > remInfo.inlineOffset
              ) {
                nextTo = {
                  id: other.to.id,
                  offset: other.to.offset - 1,
                };
              }

              return okPair(
                [
                  {
                    node: cloneJson(otherInfo.node),
                    op: 'insert_node',
                    to: nextTo,
                  },
                ],
                [rem]
              );
            }
          }
          if (
            options.historyRemovedIds?.has(other.id) &&
            'id' in other.to &&
            isInSubtree(doc, other.to.id, rem.id)
          ) {
            return okPair([{ id: other.id, op: 'remove_node' }], [rem]);
          }
        }
        if (
          remIsA &&
          other.op === 'move_node' &&
          (options?.historyRemovedIds?.has(other.id) ||
            options?.historyRemovedIds?.has(rem.id)) &&
          isInSubtree(doc, other.id, rem.id)
        ) {
          const escaped =
            other.id !== rem.id &&
            !('id' in other.to && isInSubtree(doc, other.to.id, rem.id));

          return okPair(
            escaped ? [rem, { id: other.id, op: 'remove_node' }] : [rem],
            [],
            'satisfied'
          );
        }
        if (
          options?.preservePeerTextInRemoved &&
          !remIsA &&
          other.op === 'insert_text' &&
          other.target === rem.id &&
          !remInfo.parentTextBearing &&
          isTextBearingElement(remInfo.node)
        ) {
          const baseLen = elementStreamLength(remInfo.node);

          if (baseLen === 0) {
            const siblings = containerChildIds(
              doc,
              containerKeyOfElementInfo(remInfo)
            );
            const isSurvivingTextSib = (
              cid: string | undefined
            ): cid is string => {
              if (
                !cid ||
                cid === rem.id ||
                cid.startsWith('\0v4-gap:') ||
                options.historyRemovedIds?.has(cid)
              ) {
                return false;
              }
              const sib = doc.elements.get(cid);

              return (
                sib !== undefined &&
                sib.node.type !== '\0v4-gap' &&
                isTextBearingElement(sib.node)
              );
            };
            const sibId =
              [siblings[remInfo.index - 1], siblings[remInfo.index + 1]].find(
                isSurvivingTextSib
              ) ?? siblings.find(isSurvivingTextSib);

            if (!sibId) return failPair('target-deleted');
            const sibInfo = getDefined(doc.elements.get(sibId));
            const bPrime: V4Step[] = [];

            if (remInfo.index !== sibInfo.index + 1) {
              bPrime.push({
                id: rem.id,
                op: 'move_node',
                to: placeOfElement(
                  remInfo,
                  remInfo.index < sibInfo.index
                    ? sibInfo.index
                    : sibInfo.index + 1
                ),
              });
            }
            bPrime.push({ op: 'join_nodes', source: rem.id, target: sibId });

            return {
              aPrime: [
                {
                  ...(other.marks ? { marks: other.marks } : {}),
                  offset: elementStreamLength(sibInfo.node),
                  op: 'insert_text',
                  target: sibId,
                  text: other.text,
                },
              ],
              bOutcome: 'applied',
              bPrime,
              ok: true,
            };
          }
          const bPrime: V4Step[] = [];

          if (other.offset < baseLen) {
            bPrime.push({
              length: baseLen - other.offset,
              offset: other.offset + other.text.length,
              op: 'delete_text',
              target: rem.id,
            });
          }
          if (other.offset > 0) {
            bPrime.push({
              length: other.offset,
              offset: 0,
              op: 'delete_text',
              target: rem.id,
            });
          }

          return {
            aPrime: [
              {
                node: {
                  ...nodeProps(remInfo.node),
                  children: [{ ...other.marks, text: other.text }],
                  id: rem.id,
                  type: remInfo.node.type,
                },
                op: 'insert_node',
                to: placeOfElement(remInfo),
              },
            ],
            bOutcome: bPrime.length > 0 ? 'applied' : 'satisfied',
            bPrime,
            ok: true,
          };
        }
        if (
          options?.historyUnwrapNeighbors &&
          !remIsA &&
          other.op === 'insert_node' &&
          !('offset' in other.to) &&
          'id' in other.to &&
          other.to.id === rem.id &&
          typeof other.node.id === 'string' &&
          other.node.id.length > 0 &&
          isEmptyContainerSubtree(remInfo.node)
        ) {
          const neighbors = options.historyUnwrapNeighbors.get(other.node.id);
          const findLanding = (
            ids: readonly string[],
            delta: 0 | 1
          ): V4Place | null => {
            for (const id of ids) {
              const info = doc.elements.get(id);

              if (info && !isInSubtree(doc, id, rem.id)) {
                return placeOfElement(info, info.index + delta);
              }
            }

            return null;
          };
          const landing = neighbors
            ? (findLanding(neighbors.prevIds, 1) ??
              findLanding(neighbors.nextIds, 0))
            : null;

          if (landing && !('offset' in landing)) {
            const landingAfterRem =
              containerKeyOfPlace(landing) ===
                containerKeyOfElementInfo(remInfo) &&
              landing.index > remInfo.index
                ? placeWithIndex(landing, landing.index - 1)
                : landing;

            return okPair(
              [{ ...other, to: landingAfterRem }],
              [{ id: other.node.id, op: 'move_node', to: landing }, rem]
            );
          }
        }
        if (
          options?.satisfyEmptyJoinRemove &&
          !remIsA &&
          other.op === 'insert_node' &&
          !('offset' in other.to) &&
          'id' in other.to &&
          other.to.id === rem.id &&
          isTextBearingElement(other.node) &&
          elementStreamLength(other.node) === 0
        ) {
          return okPair([], [rem]);
        }
        if (
          options?.policy === 'history' &&
          !remIsA &&
          other.op === 'insert_node' &&
          !('offset' in other.to) &&
          'id' in other.to &&
          isInSubtree(doc, other.to.id, rem.id) &&
          !remInfo.parentTextBearing &&
          typeof other.node.id === 'string' &&
          other.node.id.length > 0
        ) {
          const remPlace = placeOfElement(remInfo);

          return okPair(
            [{ ...other, to: remPlace }],
            [{ id: other.node.id, op: 'move_node', to: remPlace }, rem]
          );
        }
        if (
          options?.satisfyEmptyJoinRemove &&
          other.op === 'join_nodes' &&
          other.source === rem.id
        ) {
          const empty = isTextBearingElement(remInfo.node)
            ? elementStreamLength(remInfo.node) === 0
            : remInfo.node.children.length === 0;

          if (empty) {
            return okPair([], [], 'satisfied');
          }
          if (remIsA && isTextBearingElement(remInfo.node)) {
            const targetInfo = doc.elements.get(other.target);

            if (targetInfo && isTextBearingElement(targetInfo.node)) {
              const remLen = elementStreamLength(remInfo.node);
              const targetLen = elementStreamLength(targetInfo.node);

              return okPair(
                [
                  {
                    length: remLen,
                    offset: targetLen,
                    op: 'delete_text',
                    target: other.target,
                  },
                ],
                [],
                'satisfied'
              );
            }
          }
        }
        if (
          options?.satisfyEmptyJoinRemove &&
          remIsA &&
          other.op === 'join_nodes' &&
          other.target === rem.id &&
          options.historyRemovedIds?.has(rem.id)
        ) {
          return okPair([rem], [{ id: other.source, op: 'remove_node' }]);
        }
        if (
          options?.dropBOnTargetDeleted &&
          remIsA &&
          other.op !== 'remove_node' &&
          isFilterableReplayStep(other) &&
          (other.op !== 'unwrap_inline' ||
            isInSubtree(doc, other.parent, rem.id))
        ) {
          return okPair([rem], [], 'satisfied');
        }

        if (
          options?.policy &&
          !remIsA &&
          other.op === 'split_node' &&
          other.newId.length > 0
        ) {
          return okPair(
            [],
            other.id === rem.id
              ? [rem, { id: other.newId, op: 'remove_node' }]
              : [rem]
          );
        }

        if (
          options?.policy &&
          !remIsA &&
          (other.op === 'set_props' ||
            other.op === 'format_text' ||
            other.op === 'delete_text' ||
            (other.op === 'insert_text' && other.target !== rem.id))
        ) {
          return okPair([], [rem]);
        }

        return failPair('target-deleted');
      }
    }

    // Inline remove inside a text-bearing parent
    const inlineHandled = transformInlineRemoveWithText(
      rem,
      remInfo,
      other,
      remIsA
    );

    if (inlineHandled) return inlineHandled;

    // Sibling index shifts in remInfo's container
    if (other.op === 'split_node') {
      return transformSplitWithOther(other, rem, doc, !remIsA, options);
    }

    const remContainer = containerKeyOfElementInfo(remInfo);

    if (other.op === 'insert_node' && !('offset' in other.to)) {
      if (
        containerKeyOfPlace(other.to) === remContainer &&
        other.to.index > remInfo.index
      ) {
        const shifted: V4Step = {
          ...other,
          to: placeWithIndex(other.to, other.to.index - 1),
        };

        return orderedPair(remIsA, [rem], [shifted]);
      }

      return keepPair(a, b);
    }

    if (other.op === 'move_node') {
      if (
        !('offset' in other.to) &&
        containerKeyOfPlace(other.to) === remContainer
      ) {
        const children = containerChildIds(doc, remContainer);
        const nextIdx = countRemainingBefore(
          children,
          other.id,
          other.to.index,
          rem.id
        );

        return orderedPair(
          remIsA,
          [rem],
          [{ ...other, to: placeWithIndex(other.to, nextIdx) }]
        );
      }
      if (
        'offset' in other.to &&
        remInfo.parentTextBearing &&
        remInfo.parentId === other.to.id &&
        remInfo.inlineOffset !== null &&
        other.to.offset > remInfo.inlineOffset
      ) {
        return orderedPair(
          remIsA,
          [rem],
          [{ ...other, to: { id: other.to.id, offset: other.to.offset - 1 } }]
        );
      }

      return keepPair(a, b);
    }

    return keepPair(a, b);
  }

  // 4. delete_text deleting an existing inline element referenced by the other step
  if (a.op === 'delete_text') {
    const hit = transformDeleteTextWithDeletedInline(a, b, doc, true, options);

    if (hit) return hit;
  }
  if (b.op === 'delete_text') {
    const hit = transformDeleteTextWithDeletedInline(b, a, doc, false, options);

    if (hit) return hit;
  }

  // 5. split_node vs everything remaining
  if (a.op === 'split_node') {
    return transformSplitWithOther(a, b, doc, true, options);
  }
  if (b.op === 'split_node') {
    return transformSplitWithOther(b, a, doc, false, options);
  }

  // 6. join_nodes vs everything remaining
  if (a.op === 'join_nodes') {
    return transformJoinWithOther(a, b, doc, true, options);
  }
  if (b.op === 'join_nodes') {
    return transformJoinWithOther(b, a, doc, false, options);
  }

  // 7. unwrap_inline vs everything remaining
  if (a.op === 'unwrap_inline' || b.op === 'unwrap_inline') {
    if (a.op === 'unwrap_inline' && b.op === 'unwrap_inline') {
      if (a.id === b.id) {
        return okPair([], [], 'satisfied');
      }

      return keepPair(a, b);
    }

    const unwrapIsA = a.op === 'unwrap_inline';
    const unwrap = unwrapIsA
      ? a
      : (b as Extract<V4Step, { op: 'unwrap_inline' }>);
    const other = unwrapIsA ? b : a;
    const inlineInfo = doc.elements.get(unwrap.id);

    if (!inlineInfo || inlineInfo.inlineOffset === null) {
      return failPair('target-deleted');
    }

    const inlineOff = inlineInfo.inlineOffset;
    const innerLen = elementStreamLength(inlineInfo.node);

    // Ops targeting the unwrapped inline itself
    if (other.op === 'set_props' && other.id === unwrap.id) {
      return failPair('target-deleted');
    }
    if (other.op === 'move_node' && other.id === unwrap.id) {
      return failPair('target-deleted');
    }
    if (
      (other.op === 'insert_text' ||
        other.op === 'delete_text' ||
        other.op === 'format_text' ||
        other.op === 'wrap_inline') &&
      other.target === unwrap.id
    ) {
      if (other.op === 'format_text' && other.length === 0) {
        return failPair('inline-wrap-crossing');
      }

      return orderedPair(
        unwrapIsA,
        [unwrap],
        [{ ...other, offset: inlineOff + other.offset, target: unwrap.parent }]
      );
    }
    if (
      other.op === 'insert_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.id
    ) {
      return orderedPair(
        unwrapIsA,
        [unwrap],
        [
          {
            ...other,
            to: { id: unwrap.parent, offset: inlineOff + other.to.offset },
          },
        ]
      );
    }
    if (
      other.op === 'move_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.id
    ) {
      return failPair('inline-wrap-crossing');
    }

    // Ops targeting the parent of unwrap_inline
    if (isTextStep(other) && other.target === unwrap.parent) {
      return transformUnwrapInlineWithText(
        unwrap,
        inlineOff,
        innerLen,
        other,
        unwrapIsA
      );
    }
    if (other.op === 'wrap_inline' && other.target === unwrap.parent) {
      const wEnd = other.offset + other.length;

      if (inlineOff < other.offset) {
        return orderedPair(
          unwrapIsA,
          [unwrap],
          [{ ...other, offset: other.offset + (innerLen - 1) }]
        );
      }
      if (inlineOff >= wEnd) {
        return keepPair(a, b);
      }

      if (
        options?.splitOverlappingInlineWrap &&
        typeof other.node.id === 'string' &&
        other.node.id.length > 0
      ) {
        return orderedPair(
          unwrapIsA,
          [{ ...unwrap, parent: other.node.id }],
          [{ ...other, length: other.length + (innerLen - 1) }]
        );
      }

      return failPair('inline-wrap-crossing');
    }
    if (
      other.op === 'insert_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.parent
    ) {
      if (other.to.offset > inlineOff) {
        return orderedPair(
          unwrapIsA,
          [unwrap],
          [
            {
              ...other,
              to: {
                id: unwrap.parent,
                offset: other.to.offset + (innerLen - 1),
              },
            },
          ]
        );
      }

      return keepPair(a, b);
    }
    if (
      other.op === 'move_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.parent
    ) {
      return failPair('inline-wrap-crossing');
    }

    return keepPair(a, b);
  }

  // 8. wrap_inline vs everything remaining
  if (a.op === 'wrap_inline' || b.op === 'wrap_inline') {
    if (a.op === 'wrap_inline' && b.op === 'wrap_inline') {
      if (a.target !== b.target) {
        return keepPair(a, b);
      }

      const aEnd = a.offset + a.length;
      const bEnd = b.offset + b.length;

      if (
        aEnd <= b.offset &&
        !(a.length === 0 && b.length === 0 && a.offset === b.offset)
      ) {
        return okPair([a], [{ ...b, offset: b.offset + (1 - a.length) }]);
      }
      if (
        bEnd <= a.offset &&
        !(a.length === 0 && b.length === 0 && a.offset === b.offset)
      ) {
        return okPair([{ ...a, offset: a.offset + (1 - b.length) }], [b]);
      }

      if (options?.splitOverlappingInlineWrap && a.length > 0 && b.length > 0) {
        const { canContain, hasIdInDoc, pieceProps } =
          options.splitOverlappingInlineWrap;
        const aId = a.node.id;
        const bId = b.node.id;

        if (
          typeof aId === 'string' &&
          aId.length > 0 &&
          typeof bId === 'string' &&
          bId.length > 0
        ) {
          if (
            options.deduplicateEqualInserts &&
            a.offset <= b.offset &&
            bEnd <= aEnd &&
            nodesEqualIgnoringIds(a.node, b.node)
          ) {
            return okPair(
              [{ id: bId, op: 'unwrap_inline', parent: a.target }, a],
              [],
              'satisfied'
            );
          }
          if (
            b.offset <= a.offset &&
            aEnd <= bEnd &&
            canContain &&
            canContain(b.node, a.node)
          ) {
            return okPair(
              [{ ...a, offset: a.offset - b.offset, target: bId }],
              [{ ...b, length: b.length - (a.length - 1) }]
            );
          }
          if (
            a.offset <= b.offset &&
            bEnd <= aEnd &&
            canContain &&
            canContain(a.node, b.node)
          ) {
            return okPair(
              [{ ...a, length: a.length - (b.length - 1) }],
              [{ ...b, offset: b.offset - a.offset, target: aId }]
            );
          }

          const hasLeft = b.offset > a.offset;
          const hasRight = aEnd > bEnd;
          let rightId = aId;

          if (hasLeft && hasRight) {
            let candidate = `${aId}.split`;
            let counter = 1;

            while (
              doc.elements.get(candidate) !== undefined ||
              candidate === bId ||
              (hasIdInDoc ? hasIdInDoc(candidate) : false)
            ) {
              candidate = `${aId}.split${counter}`;
              counter += 1;
            }
            rightId = candidate;
          }

          const aPrime: V4Step[] = [];
          const bPrime: V4Step[] = [
            { id: aId, op: 'unwrap_inline', parent: a.target },
          ];
          const mkWrap = (
            offset: number,
            length: number,
            node: JsonElementNode
          ): V4Step => ({
            length,
            node,
            offset,
            op: 'wrap_inline',
            target: a.target,
          });

          if (hasRight) {
            const rightLen = aEnd - bEnd;
            let rightNode: JsonElementNode = a.node;

            if (hasLeft) {
              const splitProps = resolveSplitInlinePiece(
                doc,
                doc.elements.get(a.target),
                a.node,
                rightId,
                pieceProps
              );

              rightNode = splitProps
                ? {
                    ...cloneJson(splitProps),
                    children: cloneJson(a.node.children),
                    id: rightId,
                    type:
                      typeof splitProps.type === 'string'
                        ? splitProps.type
                        : a.node.type,
                  }
                : { ...cloneJson(a.node), id: rightId };
            }
            aPrime.push(mkWrap(b.offset + 1, rightLen, rightNode));
            bPrime.push(mkWrap(bEnd, rightLen, rightNode));
          }
          bPrime.push(b);
          if (hasLeft) {
            const leftStep = mkWrap(a.offset, b.offset - a.offset, a.node);

            aPrime.push(leftStep);
            bPrime.push(leftStep);
          }

          return okPair(aPrime, bPrime);
        }
      }

      return failPair('inline-wrap-crossing');
    }

    const wrapIsA = a.op === 'wrap_inline';
    const wrap = wrapIsA ? a : (b as Extract<V4Step, { op: 'wrap_inline' }>);
    const other = wrapIsA ? b : a;

    if (isTextStep(other) && other.target === wrap.target) {
      return transformWrapInlineWithText(
        wrap,
        other,
        wrapIsA,
        Boolean(options?.splitOverlappingInlineWrap)
      );
    }
    if (
      other.op === 'insert_node' &&
      'offset' in other.to &&
      other.to.id === wrap.target
    ) {
      const wStart = wrap.offset;
      const wEnd = wrap.offset + wrap.length;
      const wrapperId = wrap.node.id;

      if (typeof wrapperId !== 'string' || wrapperId.length === 0) {
        return failPair('inline-wrap-crossing');
      }
      if (other.to.offset <= wStart) {
        return orderedPair(wrapIsA, [{ ...wrap, offset: wStart + 1 }], [other]);
      }
      if (other.to.offset >= wEnd) {
        return orderedPair(
          wrapIsA,
          [wrap],
          [
            {
              ...other,
              to: {
                id: wrap.target,
                offset: other.to.offset + (1 - wrap.length),
              },
            },
          ]
        );
      }

      return failPair('inline-wrap-crossing');
    }
    if (
      other.op === 'move_node' &&
      (('offset' in other.to && other.to.id === wrap.target) ||
        doc.elements.get(other.id)?.parentId === wrap.target)
    ) {
      return failPair('inline-wrap-crossing');
    }

    return keepPair(a, b);
  }

  // 9. set_props vs remaining (insert_text, delete_text, format_text, insert_node, move_node, set_props)
  if (a.op === 'set_props' || b.op === 'set_props') {
    if (a.op === 'set_props' && b.op === 'set_props') {
      return { ...transformSetPropsPair(a, b), ok: true };
    }

    return keepPair(a, b);
  }

  // 10. 1D text ops vs 1D text ops
  if (isTextStep(a) && isTextStep(b)) {
    if (a.target !== b.target) {
      return keepPair(a, b);
    }

    if (
      a.op === 'insert_text' &&
      b.op === 'insert_text' &&
      a.offset === b.offset &&
      a.offset > 0 &&
      ((options?.keepEqualEdits && options.insertTieBreak === undefined) ||
        (options?.policy === 'replay' && options.insertTieBreak === 'b'))
    ) {
      const targetInfo = doc.elements.get(a.target);

      if (targetInfo && isTextBearingElement(targetInfo.node)) {
        const { units } = toV4TextStream(targetInfo.node.children);
        const leftUnit = units[a.offset - 1];

        if (leftUnit?.kind === 'char') {
          const aMatchesLeft = jsonEqual(leftUnit.marks, a.marks ?? {});
          const bMatchesLeft = jsonEqual(leftUnit.marks, b.marks ?? {});

          if (
            options.keepEqualEdits &&
            options.insertTieBreak === undefined &&
            bMatchesLeft &&
            !aMatchesLeft
          ) {
            return transformSameTargetTextPair(a, b, {
              ...options,
              insertTieBreak: 'b',
            });
          }
          if (
            options.policy === 'replay' &&
            options.insertTieBreak === 'b' &&
            a.offset === units.length &&
            !bMatchesLeft &&
            (aMatchesLeft || !('authored' in (a.marks ?? {})))
          ) {
            return transformSameTargetTextPair(a, b, {
              ...options,
              insertTieBreak: 'a',
            });
          }
        }
      }
    }

    if (
      options?.historySplitTailTargets?.has(b.target) &&
      a.op === 'insert_text' &&
      b.op === 'insert_text' &&
      a.offset === b.offset
    ) {
      const targetInfo = doc.elements.get(b.target);

      if (
        targetInfo &&
        isTextBearingElement(targetInfo.node) &&
        b.offset === elementStreamLength(targetInfo.node)
      ) {
        return transformSameTargetTextPair(a, b, {
          ...options,
          insertTieBreak: 'a',
        });
      }
    }

    return transformSameTargetTextPair(a, b, options);
  }

  // 11. move_node vs remaining (move_node, insert_node, text ops)
  if (a.op === 'move_node' || b.op === 'move_node') {
    if (a.op === 'move_node' && b.op === 'move_node') {
      if (a.id === b.id) {
        if (placesEqual(a.to, b.to)) {
          return okPair([], [], 'satisfied');
        }
        if (!('offset' in a.to) && !('offset' in b.to)) {
          if (options?.bSplitNewIds?.has(a.id)) {
            return okPair([], [b]);
          }
          if (options?.aSplitNewIds?.has(a.id)) {
            return okPair([a], [], 'satisfied');
          }
        }
        const info = doc.elements.get(a.id);

        if (
          options?.historyRemoveOverMove &&
          !('offset' in a.to) &&
          !('offset' in b.to) &&
          (options.historyRemovedIds?.has(a.id) ||
            options.historyJoinSourceIds?.has(a.id) ||
            (info !== undefined &&
              containerKeyOfPlace(a.to) === containerKeyOfElementInfo(info) &&
              'id' in b.to &&
              options.historyInsertedIds?.has(b.to.id)))
        ) {
          return okPair([], [b]);
        }

        if (
          info?.parentId !== null &&
          info?.parentId !== undefined &&
          options?.historyRemovedIds?.has(info.parentId) &&
          !('offset' in a.to) &&
          !('offset' in b.to)
        ) {
          return okPair([a], [], 'satisfied');
        }

        if (options?.policy && !('offset' in a.to) && !('offset' in b.to)) {
          const aWrap =
            'id' in a.to && a.to.index === 0
              ? doc.elements.get(a.to.id)
              : undefined;
          const bWrap =
            'id' in b.to && b.to.index === 0
              ? doc.elements.get(b.to.id)
              : undefined;
          const aIsEmptyWrap =
            aWrap !== undefined &&
            'id' in a.to &&
            aWrap.node.children.length === 0 &&
            !isTextBearingElement(aWrap.node) &&
            !isInSubtree(doc, a.to.id, a.id);
          const bIsEmptyWrap =
            bWrap !== undefined &&
            'id' in b.to &&
            bWrap.node.children.length === 0 &&
            !isTextBearingElement(bWrap.node) &&
            !isInSubtree(doc, b.to.id, b.id);

          if (
            aIsEmptyWrap &&
            bIsEmptyWrap &&
            'id' in a.to &&
            'id' in b.to &&
            a.to.id !== b.to.id &&
            !isInSubtree(doc, a.to.id, b.to.id) &&
            !isInSubtree(doc, b.to.id, a.to.id)
          ) {
            const canContain = options.replayValidation?.canContain;
            const aHoldsB = !canContain || canContain(aWrap.node, bWrap.node);
            const bHoldsA = !canContain || canContain(bWrap.node, aWrap.node);
            const preferBOuter =
              options.bWrappersWithExtraChildren?.has(b.to.id) === true &&
              options.aWrappersWithExtraChildren?.has(a.to.id) !== true;
            const useBOuter = preferBOuter ? bHoldsA : !aHoldsB && bHoldsA;
            const useAOuter = !useBOuter && aHoldsB;

            if (useAOuter) {
              const nestB: V4Step = {
                id: b.to.id,
                op: 'move_node',
                to: { id: a.to.id, index: 0 },
              };

              return okPair([nestB], [nestB, b]);
            }
            if (useBOuter) {
              const nestA: V4Step = {
                id: a.to.id,
                op: 'move_node',
                to: { id: b.to.id, index: 0 },
              };

              return okPair([nestA, a], [nestA]);
            }
          } else if (aIsEmptyWrap !== bIsEmptyWrap) {
            const wrapStep = aIsEmptyWrap ? a : b;
            const moveStep = aIsEmptyWrap ? b : a;
            const wrapInfo = aIsEmptyWrap ? aWrap : bWrap;
            const wId = 'id' in wrapStep.to ? wrapStep.to.id : '';

            if (
              wrapInfo &&
              !('offset' in moveStep.to) &&
              !('id' in moveStep.to && isInSubtree(doc, moveStep.to.id, wId))
            ) {
              const destNode =
                'id' in moveStep.to
                  ? doc.elements.get(moveStep.to.id)?.node
                  : undefined;
              const canContain = options.replayValidation?.canContain;

              if (
                !canContain ||
                !destNode ||
                canContain(destNode, wrapInfo.node)
              ) {
                const destKey = containerKeyOfPlace(moveStep.to);
                const k = countRemainingBefore(
                  containerChildIds(doc, destKey),
                  a.id,
                  moveStep.to.index,
                  wId
                );
                const moveWrap: V4Step = {
                  id: wId,
                  op: 'move_node',
                  to: placeWithIndex(moveStep.to, k),
                };

                return orderedPair(
                  aIsEmptyWrap,
                  [moveWrap, wrapStep],
                  [moveWrap]
                );
              }
            }
          }
        }

        return failPair('move-conflict');
      }

      // Cycle check: moving a into b's subtree and b into a's subtree
      const aDestId = 'id' in a.to ? a.to.id : null;
      const bDestId = 'id' in b.to ? b.to.id : null;

      if (
        aDestId !== null &&
        bDestId !== null &&
        isInSubtree(doc, aDestId, b.id) &&
        isInSubtree(doc, bDestId, a.id)
      ) {
        return failPair('cycle');
      }

      const infoA = doc.elements.get(a.id);
      const infoB = doc.elements.get(b.id);

      if (!infoA || !infoB) return failPair('target-deleted');

      // Inline moves into/out of text-bearing elements
      if (
        'offset' in a.to ||
        'offset' in b.to ||
        infoA.parentTextBearing ||
        infoB.parentTextBearing
      ) {
        if (
          containerKeyOfPlace(a.to) === containerKeyOfPlace(b.to) ||
          containerKeyOfElementInfo(infoA) === containerKeyOfPlace(b.to) ||
          containerKeyOfElementInfo(infoB) === containerKeyOfPlace(a.to)
        ) {
          return failPair('move-conflict');
        }

        return keepPair(a, b);
      }

      const destA = containerKeyOfPlace(a.to);
      const destB = containerKeyOfPlace(b.to);

      if (
        options?.bSplitAnchorAfter?.get(b.id) === a.id &&
        destA === destB &&
        containerKeyOfElementInfo(infoA) === destA &&
        containerKeyOfElementInfo(infoB) !== destA &&
        b.to.index === infoA.index + 1
      ) {
        const moveAIdx = a.to.index >= b.to.index ? a.to.index + 1 : a.to.index;
        const afterAPlace = placeWithIndex(a.to, a.to.index + 1);

        return okPair(
          [
            { ...a, to: placeWithIndex(a.to, moveAIdx) },
            { id: b.id, op: 'move_node', to: afterAPlace },
          ],
          [{ ...b, to: afterAPlace }]
        );
      }

      const childrenDestA = containerChildIds(doc, destA);
      const childrenDestB = containerChildIds(doc, destB);
      const kA = countRemainingBefore(childrenDestA, a.id, a.to.index, b.id);
      const kB = countRemainingBefore(childrenDestB, b.id, b.to.index, a.id);

      if (destA === destB) {
        if (kA <= kB) {
          return okPair(
            [{ ...a, to: placeWithIndex(a.to, kA) }],
            [{ ...b, to: placeWithIndex(b.to, kB + 1) }]
          );
        }

        return okPair(
          [{ ...a, to: placeWithIndex(a.to, kA + 1) }],
          [{ ...b, to: placeWithIndex(b.to, kB) }]
        );
      }

      return okPair(
        [{ ...a, to: placeWithIndex(a.to, kA) }],
        [{ ...b, to: placeWithIndex(b.to, kB) }]
      );
    }

    const moveIsA = a.op === 'move_node';
    const move = moveIsA ? a : (b as Extract<V4Step, { op: 'move_node' }>);
    const other = moveIsA ? b : a;
    const moveInfo = doc.elements.get(move.id);

    if (!moveInfo) return failPair('target-deleted');

    if (other.op === 'insert_node') {
      if (
        'offset' in move.to ||
        'offset' in other.to ||
        moveInfo.parentTextBearing
      ) {
        if (
          containerKeyOfPlace(move.to) === containerKeyOfPlace(other.to) ||
          containerKeyOfElementInfo(moveInfo) === containerKeyOfPlace(other.to)
        ) {
          return failPair('move-conflict');
        }

        return keepPair(a, b);
      }

      const oldC = containerKeyOfElementInfo(moveInfo);
      const destC = containerKeyOfPlace(move.to);
      const insC = containerKeyOfPlace(other.to);

      if (
        moveIsA &&
        typeof other.node.id === 'string' &&
        options?.bSplitAnchorAfter?.get(other.node.id) === move.id &&
        oldC === destC &&
        insC === destC &&
        other.to.index === moveInfo.index + 1
      ) {
        const moveAIdx =
          move.to.index >= other.to.index ? move.to.index + 1 : move.to.index;
        const afterAPlace = placeWithIndex(move.to, move.to.index + 1);

        return okPair(
          [
            { ...move, to: placeWithIndex(move.to, moveAIdx) },
            { id: other.node.id, op: 'move_node', to: afterAPlace },
          ],
          [{ ...other, to: afterAPlace }]
        );
      }

      let insIdxAfterRem = other.to.index;

      if (insC === oldC && other.to.index > moveInfo.index) {
        insIdxAfterRem -= 1;
      }

      let nextMoveIdx = move.to.index;
      let nextInsIdx = insIdxAfterRem;

      if (insC === destC) {
        if (moveIsA) {
          if (move.to.index <= insIdxAfterRem) nextInsIdx += 1;
          else nextMoveIdx += 1;
        } else if (
          insIdxAfterRem < move.to.index ||
          (insIdxAfterRem === move.to.index &&
            !(options?.insertTieBreak === 'b' && oldC !== destC))
        ) {
          nextMoveIdx += 1;
        } else {
          nextInsIdx += 1;
        }
      }

      return orderedPair(
        moveIsA,
        [{ ...move, to: placeWithIndex(move.to, nextMoveIdx) }],
        [{ ...other, to: placeWithIndex(other.to, nextInsIdx) }]
      );
    }

    // move_node vs 1D text step
    if (isTextStep(other)) {
      const touchesMovedTextParent =
        (moveInfo.parentTextBearing && moveInfo.parentId === other.target) ||
        ('offset' in move.to && move.to.id === other.target);

      if (touchesMovedTextParent) {
        return failPair('move-conflict');
      }

      return keepPair(a, b);
    }

    return keepPair(a, b);
  }

  // 12. insert_node vs remaining (insert_node, text ops)
  if (a.op === 'insert_node' && b.op === 'insert_node') {
    if (containerKeyOfPlace(a.to) !== containerKeyOfPlace(b.to)) {
      return keepPair(a, b);
    }

    if ('offset' in a.to !== 'offset' in b.to) {
      return failPair('move-conflict');
    }

    const posA = 'offset' in a.to ? a.to.offset : a.to.index;
    const posB = 'offset' in b.to ? b.to.offset : b.to.index;

    const bIsEmptyWrapper =
      options?.insertTieBreak === 'b' &&
      !('offset' in b.to) &&
      b.node.children.length === 0 &&
      a.node.children.length > 0;

    if (posA < posB || (posA === posB && !bIsEmptyWrapper && !bWinsInsertTie)) {
      return okPair([a], [{ ...b, to: placeWithIndex(b.to, posB + 1) }]);
    }

    return okPair([{ ...a, to: placeWithIndex(a.to, posA + 1) }], [b]);
  }

  if (
    (a.op === 'insert_node' && isTextStep(b)) ||
    (isTextStep(a) && b.op === 'insert_node')
  ) {
    const insIsA = a.op === 'insert_node';
    const ins = (insIsA ? a : b) as Extract<V4Step, { op: 'insert_node' }>;
    const txt = (insIsA ? b : a) as Extract<
      V4Step,
      { op: 'delete_text' | 'format_text' | 'insert_text' }
    >;

    if ('offset' in ins.to && ins.to.id === txt.target) {
      return transformInlineInsertWithText(
        ins as Extract<V4Step, { op: 'insert_node' }> & {
          to: Readonly<{ id: string; offset: number }>;
        },
        txt,
        insIsA
      );
    }

    return keepPair(a, b);
  }

  return keepPair(a, b);
};

export type V4RebaseNoAfterResult =
  | Readonly<{
      aPrime: readonly V4Step[];
      bOutcomes: readonly V4StepOutcome[];
      bPrime: readonly V4Step[];
      idRemapA?: ReadonlyMap<string, string>;
      idRemapB?: ReadonlyMap<string, string>;
      ok: true;
    }>
  | Readonly<{
      ok: false;
      reason: V4EscalationReason;
    }>;

export type V4RebaseResult =
  | Readonly<{
      aPrime: readonly V4Step[];
      after: JsonEditorValue;
      bOutcomes: readonly V4StepOutcome[];
      bPrime: readonly V4Step[];
      idRemapA?: ReadonlyMap<string, string>;
      idRemapB?: ReadonlyMap<string, string>;
      ok: true;
    }>
  | Readonly<{
      ok: false;
      reason: V4EscalationReason;
    }>;

const hasElementCreatingStepFrom = (
  steps: readonly V4Step[],
  startIndex: number
): boolean => {
  for (let i = startIndex; i < steps.length; i += 1) {
    if (isElementCreatingStep(getDefined(steps[i]))) return true;
  }

  return false;
};

const assertCreatedIdsAvailable = (
  idMap: ReadonlyMap<string, unknown>,
  step: V4Step
): void => {
  assertV4Step(step);
  if (step.op === 'insert_node') {
    for (const id of collectElementIds([step.node])) {
      if (idMap.has(id)) {
        throw new Error(
          `Cannot insert v4 node with existing live element id "${id}".`
        );
      }
    }
  } else if (
    step.op === 'split_node' &&
    step.newId.length > 0 &&
    idMap.has(step.newId)
  ) {
    throw new Error(
      `Cannot split v4 node with existing live id "${step.newId}".`
    );
  } else if (step.op === 'wrap_inline') {
    const id = stepCreatedElementId(step);

    if (id !== null && idMap.has(id)) {
      throw new Error(
        `Cannot wrap_inline with existing live element id "${id}".`
      );
    }
  }
};

const transformStateStepArrays = (
  state: MutableV4State,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: V4RebaseOptions,
  keepAfterB = false
):
  | Readonly<{
      aPrime: readonly V4Step[];
      bOutcomes: readonly V4StepOutcome[];
      bPrime: readonly V4Step[];
      hadSatisfied: boolean;
      ok: true;
    }>
  | Readonly<{ ok: false; reason: V4EscalationReason }> => {
  if (bSteps.length === 0) {
    return {
      aPrime: aSteps,
      bOutcomes: [],
      bPrime: [],
      hadSatisfied: false,
      ok: true,
    };
  }
  if (aSteps.length === 0) {
    return {
      aPrime: [],
      bOutcomes: bSteps.map(() => 'applied' as const),
      bPrime: bSteps,
      hadSatisfied: false,
      ok: true,
    };
  }

  let curA: readonly V4Step[] = aSteps;
  const bPrime: V4Step[] = [];
  const bOutcomes: V4StepOutcome[] = [];
  let hadSatisfied = false;

  for (let bi = 0; bi < bSteps.length; bi += 1) {
    const bStep = getDefined(bSteps[bi]);
    const isLastB = bi === bSteps.length - 1;

    if (isLastB) assertCreatedIdsAvailable(state.idMap, bStep);

    const colState =
      !isLastB || keepAfterB ? cloneMutableV4State(state) : state;
    const colDoc = docViewFromMutableState(colState);
    let curB: readonly V4Step[] = [bStep];
    let rowSatisfied = false;
    const nextA: V4Step[] = [];
    let bBeforeRemovedSlots: Set<string> | undefined;

    for (let ai = 0; ai < curA.length; ai += 1) {
      const aStep = getDefined(curA[ai]);
      const isLastA = ai === curA.length - 1;

      if (curB.length === 0) {
        if (hasElementCreatingStepFrom(curA, ai)) {
          if (isLastA) assertCreatedIdsAvailable(colState.idMap, aStep);
          else applyV4StepToState(colState, aStep);
        } else {
          assertV4Step(aStep);
        }
        nextA.push(aStep);
        continue;
      }
      if (isLastA) assertCreatedIdsAvailable(colState.idMap, aStep);

      const singleB = curB.length === 1 ? getDefined(curB[0]) : null;
      const replaceSlotKey =
        bBeforeRemovedSlots &&
        singleB &&
        aStep.op === 'insert_node' &&
        !('offset' in aStep.to) &&
        singleB.op === 'insert_node' &&
        !('offset' in singleB.to) &&
        containerKeyOfPlace(aStep.to) === containerKeyOfPlace(singleB.to) &&
        aStep.to.index === singleB.to.index
          ? `${containerKeyOfPlace(aStep.to)}:${aStep.to.index}`
          : null;
      const bWinsInsertTie =
        replaceSlotKey !== null &&
        bBeforeRemovedSlots?.has(replaceSlotKey) === true;

      if (bWinsInsertTie && replaceSlotKey !== null) {
        bBeforeRemovedSlots?.delete(replaceSlotKey);
      }

      const res =
        singleB !== null
          ? transformV4StepPair(colDoc, aStep, singleB, options, bWinsInsertTie)
          : transformStateStepArrays(
              isLastA ? colState : cloneMutableV4State(colState),
              [aStep],
              curB,
              options
            );

      if (!res.ok) return res;
      if (
        ('bOutcome' in res && res.bOutcome === 'satisfied') ||
        ('hadSatisfied' in res && res.hadSatisfied)
      ) {
        rowSatisfied = true;
      }
      if (
        aStep.op === 'remove_node' &&
        singleB &&
        singleB.op === 'insert_node' &&
        !('offset' in singleB.to)
      ) {
        const removedLoc = colDoc.elements.get(aStep.id);

        if (removedLoc && removedLoc.inlineOffset === null) {
          const removedContainer =
            removedLoc.parentId === null
              ? containerKeyOfRoot(removedLoc.root)
              : containerKeyOfElement(removedLoc.parentId);

          if (
            containerKeyOfPlace(singleB.to) === removedContainer &&
            singleB.to.index === removedLoc.index
          ) {
            (bBeforeRemovedSlots ??= new Set()).add(
              `${removedContainer}:${removedLoc.index}`
            );
          }
        }
      } else if (
        bBeforeRemovedSlots &&
        (aStep.op === 'insert_node' ||
          aStep.op === 'move_node' ||
          aStep.op === 'split_node' ||
          aStep.op === 'join_nodes')
      ) {
        bBeforeRemovedSlots = undefined;
      }
      nextA.push(...res.aPrime);
      curB = res.bPrime;

      if (
        !isLastA &&
        (curB.length > 0 || hasElementCreatingStepFrom(curA, ai + 1))
      ) {
        applyV4StepToState(colState, aStep);
      }
    }

    if (!isLastB || keepAfterB) applyV4StepToState(state, bStep);
    if (rowSatisfied) hadSatisfied = true;
    curA = nextA;
    bPrime.push(...curB);
    bOutcomes.push(
      curB.length > 0 ? 'applied' : rowSatisfied ? 'satisfied' : 'applied'
    );
  }

  return { aPrime: curA, bOutcomes, bPrime, hadSatisfied, ok: true };
};

const transformSetPropsPair = (
  a: Extract<V4Step, { op: 'set_props' }>,
  b: Extract<V4Step, { op: 'set_props' }>
): Readonly<{
  aPrime: readonly V4Step[];
  bOutcome: V4StepOutcome;
  bPrime: readonly V4Step[];
}> => {
  if (a.id !== b.id) {
    return { aPrime: [a], bOutcome: 'applied', bPrime: [b] };
  }

  const deltaA = propDeltaFromStep(a);
  const deltaB = propDeltaFromStep(b);
  const rem = stripOverriddenPropDelta(deltaA, deltaB);
  const nextB = adaptOverridingPropDelta(deltaA, deltaB);

  return {
    aPrime: isEmptyPropDelta(rem)
      ? []
      : [{ ...rem, id: a.id, op: 'set_props' }],
    bOutcome: isEmptyPropDelta(nextB) ? 'satisfied' : 'applied',
    bPrime: isEmptyPropDelta(nextB)
      ? []
      : [{ ...nextB, id: b.id, op: 'set_props' }],
  };
};

const isDocFreeStep = (step: V4Step): boolean =>
  step.op === 'set_props' || isTextStep(step);

const transformDocFreePair = (
  a: V4Step,
  b: V4Step,
  options?: V4RebaseOptions
): Readonly<{
  aPrime: readonly V4Step[];
  bOutcome: V4StepOutcome;
  bPrime: readonly V4Step[];
}> | null => {
  if (a.op === 'set_props' || b.op === 'set_props') {
    if (a.op === 'set_props' && b.op === 'set_props') {
      return transformSetPropsPair(a, b);
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b] };
  }

  if (isTextStep(a) && isTextStep(b)) {
    if (a.target !== b.target) {
      return { aPrime: [a], bOutcome: 'applied', bPrime: [b] };
    }

    const pair = transformSameTargetTextPair(a, b, options);

    return pair.ok
      ? { aPrime: pair.aPrime, bOutcome: pair.bOutcome, bPrime: pair.bPrime }
      : null;
  }

  return { aPrime: [a], bOutcome: 'applied', bPrime: [b] };
};

const runPureDiamond = <S, C>(
  ctx: C,
  aSteps: readonly S[],
  bSteps: readonly S[],
  pair: (
    ctx: C,
    a: S,
    b: S
  ) => Readonly<{
    aPrime: readonly S[];
    bOutcome: V4StepOutcome;
    bPrime: readonly S[];
  }> | null,
  advance?: (ctx: C, step: S) => C
): Readonly<{
  aPrime: readonly S[];
  bOutcomes: readonly V4StepOutcome[];
  bPrime: readonly S[];
}> | null => {
  if (aSteps.length === 0) {
    return {
      aPrime: [],
      bOutcomes: bSteps.map(() => 'applied' as const),
      bPrime: bSteps,
    };
  }
  if (bSteps.length === 0) {
    return { aPrime: aSteps, bOutcomes: [], bPrime: [] };
  }

  let rowCtx = ctx;
  let curA: readonly S[] = aSteps;
  const bPrime: S[] = [];
  const bOutcomes: V4StepOutcome[] = [];

  for (let bi = 0; bi < bSteps.length; bi += 1) {
    const bStep = getDefined(bSteps[bi]);
    let colCtx = rowCtx;
    let curB: readonly S[] = [bStep];
    let hadSatisfied = false;
    const nextA: S[] = [];

    for (let ai = 0; ai < curA.length; ai += 1) {
      const aStep = getDefined(curA[ai]);

      if (curB.length === 0) {
        nextA.push(aStep);
        continue;
      }
      const res =
        curB.length === 1
          ? pair(colCtx, aStep, getDefined(curB[0]))
          : runPureDiamond(colCtx, [aStep], curB, pair, advance);

      if (!res) return null;
      if (
        ('bOutcome' in res && res.bOutcome === 'satisfied') ||
        ('bOutcomes' in res && res.bOutcomes.includes('satisfied'))
      ) {
        hadSatisfied = true;
      }
      nextA.push(...res.aPrime);
      curB = res.bPrime;
      if (advance && ai < curA.length - 1 && curB.length > 0) {
        colCtx = advance(colCtx, aStep);
      }
    }

    if (advance && bi < bSteps.length - 1) rowCtx = advance(rowCtx, bStep);
    curA = nextA;
    bPrime.push(...curB);
    bOutcomes.push(
      curB.length > 0 ? 'applied' : hadSatisfied ? 'satisfied' : 'applied'
    );
  }

  return { aPrime: curA, bOutcomes, bPrime };
};

const rebaseDocFreeV4Steps = (
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: V4RebaseOptions
): Readonly<{
  aPrime: readonly V4Step[];
  bOutcomes: readonly V4StepOutcome[];
  bPrime: readonly V4Step[];
}> | null =>
  options?.keepEqualEdits ||
  !aSteps.every(isDocFreeStep) ||
  !bSteps.every(isDocFreeStep)
    ? null
    : runPureDiamond(undefined, aSteps, bSteps, (_, a, b) =>
        transformDocFreePair(a, b, options)
      );

const selfReinsertedIdsOf = (steps: readonly V4Step[]): Set<string> | null => {
  let removed: Set<string> | null = null;
  let reinserted: Set<string> | null = null;

  for (const step of steps) {
    if (step.op === 'remove_node') {
      removed ??= new Set();
      removed.add(step.id);
    } else if (removed && step.op === 'insert_node') {
      for (const id of collectElementIds([step.node])) {
        if (removed.has(id)) {
          reinserted ??= new Set();
          reinserted.add(id);
        }
      }
    }
  }

  return reinserted;
};

const collapseSelfReinsertedSteps = (
  workBase: JsonEditorValue,
  steps: readonly V4Step[],
  otherSteps?: readonly V4Step[],
  isSetValued?: DocumentSetPropertyResolver
): readonly V4Step[] => {
  const reinserted = selfReinsertedIdsOf(steps);

  if (!reinserted) return steps;
  if (
    otherSteps?.some(
      (step) => step.op === 'remove_node' && reinserted.has(step.id)
    )
  ) {
    return steps;
  }

  try {
    return extractV4Between(
      workBase,
      applyV4Steps(workBase, steps),
      isSetValued ? { isSetValued } : undefined
    );
  } catch {
    return steps;
  }
};

const isDocFreeTextStep = (
  step: V4Step
): step is Extract<
  V4Step,
  { op: 'delete_text' | 'format_text' | 'insert_text' }
> =>
  step.op === 'insert_text' ||
  step.op === 'delete_text' ||
  step.op === 'format_text';

const isRecordStep = (
  step: V4Step
): step is Extract<V4Step, { op: 'patch_record' }> =>
  step.op === 'patch_record';

const rebaseRecordOnlyV4Steps = (
  base: JsonEditorValue,
  aSteps: readonly V4RecordStep[],
  bSteps: readonly V4RecordStep[],
  skipAfter: boolean
): V4RebaseNoAfterResult | V4RebaseResult => {
  for (const step of aSteps) assertV4Step(step);
  for (const step of bSteps) assertV4Step(step);
  const res = getDefined(
    runPureDiamond(
      getValueRecords(base),
      aSteps,
      bSteps,
      transformV4RecordStepPair,
      applyV4RecordStep
    )
  );

  return finalizeV4RebaseResult(
    base,
    aSteps,
    res.aPrime,
    res.bPrime,
    res.bOutcomes,
    skipAfter
  );
};

const MAX_SCOPED_ROOT_NODES = 64;

type ScopedRootPlan = Readonly<{
  gapIds: readonly string[];
  hiddenBeforeRuns: readonly number[];
  rootSize: number;
  runs: ReadonlyArray<Readonly<{ end: number; start: number }>>;
  shift: number;
}>;

type ScopedRebasePlan = Readonly<{
  aSteps: readonly V4Step[];
  bSteps: readonly V4Step[];
  plans: ReadonlyMap<string, ScopedRootPlan>;
  scopedBase: JsonEditorValue;
}>;

const mapStepsIntoScopedPlans = (
  steps: readonly V4Step[],
  plans: ReadonlyMap<string, ScopedRootPlan>
): readonly V4Step[] | null => {
  let changed = false;
  const out: V4Step[] = [];

  for (const step of steps) {
    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to
    ) {
      const { to } = step;
      const plan = plans.get(to.root);

      if (!plan) return null;
      let runIdx = plan.gapIds.length === 0 ? 0 : -1;

      if (runIdx === -1) {
        runIdx = plan.runs.findIndex(
          (run) => to.index >= run.start && to.index <= run.end
        );
        const last = plan.runs.at(-1);

        if (
          runIdx === -1 &&
          last &&
          last.end === plan.rootSize &&
          to.index >= last.start
        ) {
          runIdx = plan.runs.length - 1;
        }
      }
      if (runIdx === -1) return null;
      const offset = getDefined(plan.hiddenBeforeRuns[runIdx]);
      const nextIdx = step.to.index - offset;

      if (nextIdx < 0) return null;
      if (offset !== 0) {
        changed = true;
        out.push({ ...step, to: { ...step.to, index: nextIdx } });
        continue;
      }
    }
    out.push(step);
  }

  return changed ? out : steps;
};

const mutableStateRootChildren = (
  state: MutableV4State,
  root: string
): readonly JsonNode[] | undefined =>
  root === 'main' ? state.children : readNamedRootChildren(state.roots, root);

const unmapScopedRootSteps = (
  steps: readonly V4Step[],
  scopedStartFactory: () => MutableV4State,
  plans: ReadonlyMap<string, ScopedRootPlan>
): readonly V4Step[] => {
  let hasRootTarget = false;
  let needsGapSimulation = false;

  for (const step of steps) {
    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to
    ) {
      hasRootTarget = true;
      if ((plans.get(step.to.root)?.gapIds.length ?? 0) > 0) {
        needsGapSimulation = true;
        break;
      }
    }
  }
  if (!hasRootTarget) return steps;

  const state = needsGapSimulation ? scopedStartFactory() : null;
  let changed = false;
  const out: V4Step[] = [];

  for (const step of steps) {
    let nextStep = step;

    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to
    ) {
      const plan = plans.get(step.to.root);

      if (plan) {
        let gapIdx = 0;

        if (plan.gapIds.length > 0 && state) {
          let pos = 0;

          for (const node of mutableStateRootChildren(state, step.to.root) ??
            []) {
            if (
              step.op === 'move_node' &&
              isElementNode(node) &&
              node.id === step.id
            ) {
              continue;
            }
            if (pos >= step.to.index) break;
            if (isElementNode(node) && node.type === '\0v4-gap') gapIdx += 1;
            pos += 1;
          }
        }
        const offset = getDefined(plan.hiddenBeforeRuns[gapIdx]);

        if (offset !== 0) {
          changed = true;
          nextStep = {
            ...step,
            to: { ...step.to, index: step.to.index + offset },
          };
        }
      }
    }
    out.push(nextStep);
    if (state) applyV4StepToState(state, step);
  }

  return changed ? out : steps;
};

const unmapScopedStepsAfter = (
  steps: readonly V4Step[],
  workBase: JsonEditorValue,
  priorSteps: readonly V4Step[],
  plans: ReadonlyMap<string, ScopedRootPlan>
): readonly V4Step[] =>
  unmapScopedRootSteps(
    steps,
    () => {
      const s = createMutableV4State(workBase);

      for (const step of priorSteps) applyV4StepToState(s, step);

      return s;
    },
    plans
  );

const tryScopeBaseForV4Rebase = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: Pick<
    V4RebaseOptions,
    'historyRemovedIds' | 'preservePeerTextInRemoved'
  >
): ScopedRebasePlan | null => {
  const lookup = getValueIdLookup(base);

  if (!lookup) return null;

  const referencedIds = new Set<string>();
  const allCreatedIds = new Set<string>();
  const rootTargets = new Map<string, number[]>();
  let remCount = 0;
  let insCount = 0;
  const aInsertTextTargets = options?.preservePeerTextInRemoved
    ? new Set<string>()
    : null;
  const bRemovedIds = options?.preservePeerTextInRemoved
    ? new Set<string>()
    : null;

  const addRootTarget = (root: string, index: number) => {
    const list = rootTargets.get(root);

    if (list) list.push(index);
    else rootTargets.set(root, [index]);
  };

  const scanSteps = (steps: readonly V4Step[], side: 'a' | 'b') => {
    const createdIds = new Set<string>();

    for (const step of steps) {
      if (step.op === 'create_root' || step.op === 'delete_root') return false;
      if (step.op === 'remove_node' || step.op === 'join_nodes') {
        remCount += 1;
        if (side === 'b' && step.op === 'remove_node') {
          bRemovedIds?.add(step.id);
        }
      } else if (step.op === 'insert_node' || step.op === 'split_node') {
        insCount += 1;
      } else if (step.op === 'move_node') {
        remCount += 1;
        insCount += 1;
      } else if (side === 'a' && step.op === 'insert_text') {
        aInsertTextTargets?.add(step.target);
      }
      if (step.op === 'insert_node') {
        collectElementIds([step.node], createdIds);
        collectElementIds([step.node], allCreatedIds);
        if ('root' in step.to) addRootTarget(step.to.root, step.to.index);
        else if (!createdIds.has(step.to.id)) referencedIds.add(step.to.id);
      } else if (step.op === 'split_node') {
        if (!createdIds.has(step.id)) referencedIds.add(step.id);
        if (step.newId.length > 0) {
          createdIds.add(step.newId);
          allCreatedIds.add(step.newId);
        }
      } else if (step.op === 'wrap_inline') {
        if (!createdIds.has(step.target)) referencedIds.add(step.target);
        const wrapperId = stepCreatedElementId(step);

        if (wrapperId !== null) {
          createdIds.add(wrapperId);
          allCreatedIds.add(wrapperId);
        }
      } else if (step.op === 'move_node') {
        if (!createdIds.has(step.id)) referencedIds.add(step.id);
        if ('root' in step.to) addRootTarget(step.to.root, step.to.index);
        else if (!createdIds.has(step.to.id)) referencedIds.add(step.to.id);
      } else {
        for (const id of referencedElementIds(step)) {
          if (!createdIds.has(id)) referencedIds.add(id);
        }
      }
    }

    return true;
  };

  if (!scanSteps(aSteps, 'a') || !scanSteps(bSteps, 'b')) return null;

  const touchedIndicesByRoot = new Map<string, Set<number>>();
  const addTouched = (root: string, idx: number) => {
    let set = touchedIndicesByRoot.get(root);

    if (!set) {
      set = new Set<number>();
      touchedIndicesByRoot.set(root, set);
    }
    set.add(idx);
  };

  for (const id of referencedIds) {
    const loc = lookup(id);

    if (!loc || loc.path.length === 0) return null;
    addTouched(loc.root, getDefined(loc.path[0]));
  }
  for (const id of allCreatedIds) {
    const loc = lookup(id);

    if (!loc || loc.path.length === 0) continue;
    addTouched(loc.root, getDefined(loc.path[0]));
  }

  const preserveRemovedByRoot = new Map<string, Set<number>>();

  if (
    aInsertTextTargets &&
    bRemovedIds &&
    aInsertTextTargets.size > 0 &&
    bRemovedIds.size > 0
  ) {
    for (const remId of bRemovedIds) {
      if (!aInsertTextTargets.has(remId)) continue;
      const loc = lookup(remId);

      if (!loc || loc.path.length !== 1) continue;
      let set = preserveRemovedByRoot.get(loc.root);

      if (!set) {
        set = new Set<number>();
        preserveRemovedByRoot.set(loc.root, set);
      }
      set.add(getDefined(loc.path[0]));
    }
  }

  const allRoots = new Set<string>([
    ...touchedIndicesByRoot.keys(),
    ...rootTargets.keys(),
  ]);

  if (allRoots.size === 0) return null;

  const plans = new Map<string, ScopedRootPlan>();
  const scopedRootChildren = new Map<string, JsonNode[]>();
  let gapSeq = 0;

  for (const root of allRoots) {
    const lazy =
      root === 'main'
        ? lazyRootOf(base, 'children')
        : lazyRootOf(base.roots, root);
    const list = lazy
      ? null
      : root === 'main'
        ? base.children
        : readNamedRootChildren(base.roots, root);

    if (!lazy && !list) return null;
    const rootSize = lazy ? lazy.size : (list?.length ?? 0);
    const childAt = (idx: number) => (lazy ? lazy.child(idx) : list?.[idx]);

    const idSet = touchedIndicesByRoot.get(root);
    const rootToList = rootTargets.get(root);
    const intervals: Array<{ end: number; start: number }> = [];

    if (idSet) {
      for (const blockIdx of idSet) {
        if (blockIdx < 0 || blockIdx >= rootSize) return null;
        intervals.push({ end: blockIdx + 1, start: blockIdx });
      }
    }

    const preserveSet = preserveRemovedByRoot.get(root);

    if (preserveSet) {
      for (const remIdx of preserveSet) {
        const remChild = childAt(remIdx);

        if (
          !remChild ||
          !isElementNode(remChild) ||
          !isTextBearingElement(remChild) ||
          elementStreamLength(remChild) !== 0
        ) {
          continue;
        }
        const okSib = (idx: number) => {
          const c =
            idx >= 0 && idx < rootSize && idx !== remIdx
              ? childAt(idx)
              : undefined;

          return (
            c !== undefined &&
            isElementNode(c) &&
            isTextBearingElement(c) &&
            !(
              typeof c.id === 'string' &&
              (bRemovedIds?.has(c.id) || options?.historyRemovedIds?.has(c.id))
            )
          );
        };
        const sibIdx = okSib(remIdx - 1)
          ? remIdx - 1
          : okSib(remIdx + 1)
            ? remIdx + 1
            : -1;

        if (sibIdx !== -1) intervals.push({ end: sibIdx + 1, start: sibIdx });
        else return null;
      }
    }

    if (rootToList && rootToList.length > 0) {
      const cushionLeft = insCount + 1;
      const cushionRight = remCount + 1;

      for (const toIdx of rootToList) {
        const low = Math.max(0, Math.min(rootSize, toIdx - cushionLeft));
        const high = Math.min(rootSize, Math.max(low, toIdx + cushionRight));

        intervals.push({ end: high, start: low });
      }
    }

    if (intervals.length === 0) continue;

    intervals.sort((left, right) =>
      left.start !== right.start
        ? left.start - right.start
        : left.end - right.end
    );

    const runs: Array<{ end: number; start: number }> = [];

    for (const iv of intervals) {
      const last = runs.at(-1);

      if (last && iv.start <= last.end + 1) {
        if (iv.end > last.end) last.end = iv.end;
      } else {
        runs.push({ end: iv.end, start: iv.start });
      }
    }

    let totalNodes = Math.max(0, runs.length - 1);

    for (const run of runs) totalNodes += run.end - run.start;
    if (totalNodes > MAX_SCOPED_ROOT_NODES) return null;

    const nodes: JsonNode[] = [];
    const gapIds: string[] = [];
    const firstRun = getDefined(runs[0]);
    const hiddenBeforeRuns: number[] = [firstRun.start];
    let hidden = firstRun.start;

    for (let r = 0; r < runs.length; r += 1) {
      const run = getDefined(runs[r]);

      if (r > 0) {
        const prev = getDefined(runs[r - 1]);
        const gapId = `\0v4-gap:${gapSeq}`;

        gapSeq += 1;
        gapIds.push(gapId);
        nodes.push({
          children: [{ text: '' }],
          id: gapId,
          type: '\0v4-gap',
        });
        hidden += run.start - prev.end - 1;
        hiddenBeforeRuns.push(hidden);
      }
      for (let idx = run.start; idx < run.end; idx += 1) {
        const child = childAt(idx);

        if (!child) return null;
        nodes.push(child);
      }
    }

    plans.set(root, {
      gapIds,
      hiddenBeforeRuns,
      rootSize,
      runs,
      shift: runs.length === 1 ? firstRun.start : 0,
    });
    scopedRootChildren.set(root, nodes);
  }

  const namedRoots: Record<string, readonly JsonNode[]> = {};
  let hasNamed = false;

  for (const [root, children] of scopedRootChildren) {
    if (root === 'main') continue;
    namedRoots[root] = children;
    hasNamed = true;
  }

  const scopedBase = withValueRecords(
    {
      children: scopedRootChildren.get('main') ?? [],
      ...(hasNamed ? { roots: namedRoots } : {}),
    },
    getValueRecords(base)
  );
  const mappedA = mapStepsIntoScopedPlans(aSteps, plans);
  const mappedB = mapStepsIntoScopedPlans(bSteps, plans);

  if (!mappedA || !mappedB) return null;

  return {
    aSteps: mappedA,
    bSteps: mappedB,
    plans,
    scopedBase,
  };
};

const spliceScopedAfterIntoBase = (
  base: JsonEditorValue,
  scopedBase: JsonEditorValue,
  scopedAfter: JsonEditorValue,
  plans: ReadonlyMap<string, ScopedRootPlan>
): JsonEditorValue | null => {
  const spliceRoot = (
    fullChildren: readonly JsonNode[],
    scopedChildren: readonly JsonNode[],
    plan: ScopedRootPlan
  ): readonly JsonNode[] | null => {
    const pieces: JsonNode[][] = [[]];
    let expectedGap = 0;

    for (const node of scopedChildren) {
      if (
        expectedGap < plan.gapIds.length &&
        isElementNode(node) &&
        node.id === plan.gapIds[expectedGap]
      ) {
        pieces.push([]);
        expectedGap += 1;
        continue;
      }
      getDefined(pieces.at(-1)).push(node);
    }
    if (
      expectedGap !== plan.gapIds.length ||
      pieces.length !== plan.runs.length
    ) {
      return null;
    }
    const out: JsonNode[] = [];
    let cursor = 0;

    for (let i = 0; i < plan.runs.length; i += 1) {
      const run = getDefined(plan.runs[i]);

      if (run.start > cursor) {
        out.push(...fullChildren.slice(cursor, run.start));
      }
      out.push(...getDefined(pieces[i]));
      cursor = run.end;
    }
    if (cursor < fullChildren.length) out.push(...fullChildren.slice(cursor));

    return out;
  };

  let nextMain: readonly JsonNode[] | undefined;
  let nextRoots: Record<string, readonly JsonNode[]> | undefined;

  for (const [root, plan] of plans) {
    const baseRoot =
      root === 'main'
        ? base.children
        : (readNamedRootChildren(base.roots, root) ?? []);
    const scopedRoot =
      root === 'main'
        ? scopedAfter.children
        : (readNamedRootChildren(scopedAfter.roots, root) ?? []);
    const spliced = spliceRoot(baseRoot, scopedRoot, plan);

    if (!spliced) return null;
    if (root === 'main') {
      nextMain = spliced;
    } else {
      nextRoots ??= base.roots
        ? (copyRoots({}, base.roots) as Record<string, readonly JsonNode[]>)
        : {};
      nextRoots[root] = spliced;
    }
  }

  const result = deriveValue(base, {
    ...(nextMain !== undefined ? { children: nextMain } : {}),
    ...(nextRoots !== undefined ? { roots: nextRoots } : {}),
  });
  const afterRecords = getValueRecords(scopedAfter);

  if (afterRecords !== getValueRecords(scopedBase)) {
    return showValueRecords(result, afterRecords);
  }
  if (Object.hasOwn(base, 'records') && base.records !== undefined) {
    result.records = base.records;
  }

  return result;
};

type CachedBaseLocation = Readonly<{
  path: readonly number[];
  root: string;
}>;

// Caches id -> location for plain-JSON bases without a registered DocumentIndex;
// stores only strings and paths so no editor or record store is retained.
const COLD_BASE_ID_LOOKUP = new WeakMap<
  JsonEditorValue,
  (id: string) => CachedBaseLocation | null
>();

const lookupForDocFreeCheck = (base: JsonEditorValue) => {
  const indexed = getValueIdLookup(base);

  if (indexed) return indexed;
  let cached = COLD_BASE_ID_LOOKUP.get(base);

  if (cached) return cached;
  const map = new Map<string, CachedBaseLocation>();
  const walk = (root: string, nodes: readonly JsonNode[], prefix: number[]) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!node || !isElementNode(node)) continue;
      const path = [...prefix, i];

      if (typeof node.id === 'string' && node.id.length > 0) {
        map.set(node.id, { path, root });
      }
      if (node.children.length > 0) walk(root, node.children, path);
    }
  };

  walk('main', base.children, []);
  if (base.roots) {
    for (const root of visitRootNames(base.roots)) {
      const nodes = readNamedRootChildren(base.roots, root);

      if (nodes) walk(root, nodes, []);
    }
  }
  cached = (id: string) => map.get(id) ?? null;
  COLD_BASE_ID_LOOKUP.set(base, cached);

  return cached;
};

const canUseDocFreeFastPath = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[]
): boolean => {
  if (!aSteps.every(isDocFreeStep) || !bSteps.every(isDocFreeStep)) {
    return false;
  }
  let lookup: ((id: string) => CachedBaseLocation | null) | null = null;
  const peerCouldBeDeletedInline = (
    deletes: readonly V4Step[],
    peer: readonly V4Step[]
  ) => {
    const delTargets = new Set(
      deletes
        .filter(
          (s): s is Extract<V4Step, { op: 'delete_text' }> =>
            s.op === 'delete_text'
        )
        .map((s) => s.target)
    );

    if (delTargets.size === 0) return false;
    const peerTargets = new Set<string>();

    for (const s of peer) {
      for (const id of referencedElementIds(s)) {
        if (!delTargets.has(id) || delTargets.size > 1) peerTargets.add(id);
      }
    }
    if (peerTargets.size === 0) return false;
    lookup ??= lookupForDocFreeCheck(base);
    let delLocs: Map<string, CachedBaseLocation> | null = null;

    for (const id of peerTargets) {
      const peerLoc = lookup(id);

      if (!peerLoc) return true;
      if (peerLoc.path.length <= 1) continue;
      if (!delLocs) {
        delLocs = new Map();
        for (const delId of delTargets) {
          const loc = lookup(delId);

          if (!loc) return true;
          delLocs.set(delId, loc);
        }
      }
      for (const [delId, delLoc] of delLocs) {
        if (
          delId !== id &&
          peerLoc.root === delLoc.root &&
          peerLoc.path.length > delLoc.path.length &&
          delLoc.path.every((seg, i) => seg === peerLoc.path[i])
        ) {
          return true;
        }
      }
    }

    return false;
  };

  return (
    !peerCouldBeDeletedInline(aSteps, bSteps) &&
    !peerCouldBeDeletedInline(bSteps, aSteps)
  );
};

/**
 * Full 2D multi-step OT diamond tracking exact cell documents and
 * per-original-step outcomes (`applied` | `satisfied`).
 *
 * @internal
 */
const validateSingleSideSteps = (
  base: JsonEditorValue,
  steps: readonly V4Step[]
): void => {
  let hasCreate = false;

  for (const step of steps) {
    assertV4Step(step);
    if (isElementCreatingStep(step)) hasCreate = true;
  }
  if (!hasCreate) return;
  const scoped = tryScopeBaseForV4Rebase(base, steps, []);

  applyV4Steps(
    scoped ? scoped.scopedBase : base,
    scoped ? scoped.aSteps : steps
  );
};

export type { ValidateReplayChildren };

const tryAbsorbDeletedSubtree = (
  baseState: MutableV4State,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[]
): boolean => {
  const removedIds = collectRemovedStepIds(bSteps);

  if (aSteps.length === 0 || removedIds.size === 0) return false;
  const isUnderRemoved = (id: string): boolean => {
    for (
      let cursor: string | null = id;
      cursor !== null;
      cursor = baseState.idMap.get(cursor)?.parentId ?? null
    ) {
      if (removedIds.has(cursor)) return true;
    }

    return false;
  };
  const createdIds = new Set<string>();

  for (const step of aSteps) {
    if (
      step.op === 'create_root' ||
      step.op === 'delete_root' ||
      step.op === 'patch_record' ||
      ((step.op === 'insert_node' || step.op === 'move_node') &&
        'root' in step.to)
    ) {
      return false;
    }
    const refs = referencedElementIds(step);

    if (
      refs.length === 0 ||
      refs.some((id) => !createdIds.has(id) && !isUnderRemoved(id))
    ) {
      return false;
    }
    if (step.op === 'insert_node' || step.op === 'wrap_inline') {
      collectElementIds([step.node], createdIds);
    } else if (step.op === 'split_node') {
      createdIds.add(step.newId);
    }
  }

  return true;
};

const derivePolicyOptions = (
  aDoc: readonly V4Step[],
  bDoc: readonly V4Step[],
  options: V4RebaseOptions
): Readonly<{
  effectiveB: readonly V4Step[];
  rebaseOpts: V4RebaseOptions;
}> => {
  const isHistory = options.policy === 'history';
  const { editCreatesWrapper, editMutatesAfterMove, editReinsertsRemoved } =
    classifyHistoryEditSteps(aDoc);

  let effectiveB: readonly V4Step[] = bDoc;

  if (isHistory) {
    const aRemovedIds = collectRemovedStepIds(aDoc);
    const bothRemovedIds =
      aRemovedIds.size > 0
        ? new Set(
            bDoc
              .filter((s) => s.op === 'remove_node' && aRemovedIds.has(s.id))
              .map((s) => (s as Extract<V4Step, { op: 'remove_node' }>).id)
          )
        : null;

    if (bothRemovedIds && bothRemovedIds.size > 0) {
      effectiveB = bDoc.filter(
        (s) =>
          !(
            (isDocFreeTextStep(s) && bothRemovedIds.has(s.target)) ||
            (s.op === 'set_props' && bothRemovedIds.has(s.id))
          )
      );
    }
  }

  const bRemovedIds = collectRemovedStepIds(effectiveB);
  const shared: V4RebaseOptions = {
    ...options,
    ...(!editCreatesWrapper && bRemovedIds.size > 0
      ? { historyRemovedIds: bRemovedIds }
      : {}),
    historyRejoinOnMove: options.historyRejoinOnMove ?? true,
    insertTieBreak: options.insertTieBreak ?? (options.exact ? 'a' : 'b'),
    preservePeerTextInRemoved:
      options.preservePeerTextInRemoved ?? !editCreatesWrapper,
  };

  if (isHistory) {
    const bInsertedIds = new Set<string>();
    const bJoinSourceIds = new Set<string>();
    const bSplitsById = new Map<
      string,
      Extract<V4Step, { op: 'split_node' }>
    >();
    const bInsertTextAt = new Map<string, Set<number>>();

    for (const s of effectiveB) {
      if (
        s.op === 'insert_node' &&
        !('offset' in s.to) &&
        typeof s.node.id === 'string' &&
        s.node.id.length > 0
      ) {
        bInsertedIds.add(s.node.id);
      } else if (s.op === 'join_nodes') {
        bJoinSourceIds.add(s.source);
      } else if (s.op === 'split_node') {
        bSplitsById.set(s.id, s);
      } else if (s.op === 'insert_text') {
        let offsets = bInsertTextAt.get(s.target);

        if (!offsets) bInsertTextAt.set(s.target, (offsets = new Set()));
        offsets.add(s.offset);
      }
    }

    const historySplitTailTargets = new Set<string>();
    const historyRightBiasSplits = new Set<string>();

    for (const [splitId, split] of bSplitsById) {
      if (bInsertTextAt.get(splitId)?.has(split.at)) {
        historySplitTailTargets.add(splitId);
      }
      if (
        (!bInsertTextAt.has(splitId) &&
          bInsertTextAt.get(split.newId)?.has(0)) ||
        aDoc.some(
          (s, i) =>
            s.op === 'delete_text' &&
            s.target === splitId &&
            s.offset === split.at &&
            aDoc[i + 1]?.op === 'insert_text' &&
            (aDoc[i + 1] as Extract<V4Step, { op: 'insert_text' }>).target ===
              splitId &&
            (aDoc[i + 1] as Extract<V4Step, { op: 'insert_text' }>).offset ===
              split.at
        )
      ) {
        historyRightBiasSplits.add(splitId);
      }
    }

    return {
      effectiveB,
      rebaseOpts: {
        ...shared,
        ...(!editCreatesWrapper && bInsertedIds.size > 0
          ? { historyInsertedIds: bInsertedIds }
          : {}),
        ...(!editCreatesWrapper && bJoinSourceIds.size > 0
          ? { historyJoinSourceIds: bJoinSourceIds }
          : {}),
        ...(historyRightBiasSplits.size > 0 ? { historyRightBiasSplits } : {}),
        ...(historySplitTailTargets.size > 0
          ? { historySplitTailTargets }
          : {}),
        dropBOnTargetDeleted:
          options.dropBOnTargetDeleted ?? !editReinsertsRemoved,
        formatConflictWinner: options.formatConflictWinner ?? 'a',
        historyRemoveOverMove:
          options.historyRemoveOverMove ??
          (!editCreatesWrapper && !editMutatesAfterMove),
        satisfyEmptyJoinRemove: options.satisfyEmptyJoinRemove ?? true,
      },
    };
  }

  let { rejoinMoveTargetContainers } = options;

  if (!rejoinMoveTargetContainers && isCleanJoinBatchForWrap(bDoc, true)) {
    const containers = new Set(
      aDoc
        .filter(
          (s): s is Extract<V4Step, { op: 'insert_node' }> =>
            s.op === 'insert_node' &&
            !('offset' in s.to) &&
            typeof s.node.id === 'string' &&
            s.node.id.length > 0
        )
        .map((s) => s.node.id as string)
    );

    if (containers.size > 0) rejoinMoveTargetContainers = containers;
  }

  const aRefillsRemovedContainer =
    options.anchor === true &&
    !editCreatesWrapper &&
    !editMutatesAfterMove &&
    bRemovedIds.size > 0 &&
    !aDoc.some((s) => s.op === 'remove_node') &&
    aDoc.some(
      (s) =>
        s.op === 'insert_node' &&
        'id' in s.to &&
        !('offset' in s.to) &&
        bRemovedIds.has(s.to.id)
    );

  return {
    effectiveB,
    rebaseOpts: {
      ...shared,
      ...(options.anchor ? { deduplicateEqualInserts: true } : {}),
      ...(options.aStepsAuthoritative === true
        ? { dropBOnTargetDeleted: true }
        : {}),
      ...(aRefillsRemovedContainer
        ? { historyRemoveOverMove: true, satisfyEmptyJoinRemove: true }
        : {}),
      ...(rejoinMoveTargetContainers ? { rejoinMoveTargetContainers } : {}),
    },
  };
};

const collectHistoryUnwrapNeighbors = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[]
):
  | ReadonlyMap<
      string,
      Readonly<{ nextIds: readonly string[]; prevIds: readonly string[] }>
    >
  | undefined => {
  const bRemovedIds = collectRemovedStepIds(bSteps);

  if (bRemovedIds.size === 0) return undefined;
  const candidateInserts = aSteps.filter(
    (step): step is Extract<V4Step, { op: 'insert_node' }> =>
      step.op === 'insert_node' &&
      !('offset' in step.to) &&
      'id' in step.to &&
      bRemovedIds.has(step.to.id) &&
      typeof step.node.id === 'string' &&
      step.node.id.length > 0
  );

  if (candidateInserts.length === 0) return undefined;
  const state = createMutableV4State(base);
  const result = new Map<
    string,
    Readonly<{ nextIds: readonly string[]; prevIds: readonly string[] }>
  >();
  const collectEdgeIds = (node: JsonNode, fromEnd: boolean, out: string[]) => {
    if (!isElementNode(node)) return;
    if (typeof node.id === 'string' && node.id.length > 0) out.push(node.id);
    const { children } = node;
    const step = fromEnd ? -1 : 1;

    for (
      let i = fromEnd ? children.length - 1 : 0;
      fromEnd ? i >= 0 : i < children.length;
      i += step
    ) {
      const child = children[i];

      if (child && isElementNode(child)) {
        collectEdgeIds(child, fromEnd, out);
        break;
      }
    }
  };

  for (const ins of candidateInserts) {
    if (!('id' in ins.to) || 'offset' in ins.to) continue;
    const children = state.idMap.get(ins.to.id)?.node.children;

    if (!children) continue;
    const prevIds: string[] = [];
    const nextIds: string[] = [];

    for (
      let i = Math.min(ins.to.index - 1, children.length - 1);
      i >= 0;
      i -= 1
    ) {
      collectEdgeIds(getDefined(children[i]), true, prevIds);
    }
    for (let i = Math.max(ins.to.index, 0); i < children.length; i += 1) {
      collectEdgeIds(getDefined(children[i]), false, nextIds);
    }
    if (prevIds.length > 0 || nextIds.length > 0) {
      result.set(ins.node.id as string, { nextIds, prevIds });
    }
  }

  return result.size > 0 ? result : undefined;
};

const isEmptyContainerSubtree = (node: JsonNode): boolean => {
  if (!isElementNode(node) || isTextBearingElement(node)) return false;

  return node.children.every((child) => isEmptyContainerSubtree(child));
};

const matchReplacementSubtreeIds = (
  oldNode: JsonNode,
  newNode: JsonNode,
  idMap: Map<string, string>,
  allowRootTypeDiff: boolean
): boolean => {
  if (!isElementNode(oldNode) || !isElementNode(newNode)) {
    return jsonEqual(oldNode, newNode);
  }
  if (
    oldNode.children.length !== newNode.children.length ||
    (!allowRootTypeDiff &&
      (oldNode.type !== newNode.type ||
        !jsonEqual(
          { ...nodeProps(oldNode), id: undefined },
          { ...nodeProps(newNode), id: undefined }
        )))
  ) {
    return false;
  }
  if (
    typeof oldNode.id === 'string' &&
    oldNode.id.length > 0 &&
    typeof newNode.id === 'string' &&
    newNode.id.length > 0
  ) {
    idMap.set(oldNode.id, newNode.id);
  }

  return oldNode.children.every((child, i) => {
    const next = newNode.children[i];

    return (
      next !== undefined &&
      matchReplacementSubtreeIds(child, next, idMap, false)
    );
  });
};

const tryReplaceSamePlaceRemoval = (
  base: JsonEditorValue,
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  workB: readonly V4Step[],
  origB: readonly V4Step[],
  options: V4RebaseOptions,
  scoped: ScopedRebasePlan | null
): Readonly<{
  aPrime: readonly V4Step[];
  bPrime: readonly V4Step[];
}> | null => {
  if (workA.length !== 2) return null;
  const [first, second] = workA;
  const insFirst = first?.op === 'insert_node' && second?.op === 'remove_node';
  const rem = insFirst ? second : first;
  const ins = insFirst ? first : second;

  if (
    rem?.op !== 'remove_node' ||
    ins?.op !== 'insert_node' ||
    !isElementNode(ins.node) ||
    typeof ins.node.id !== 'string' ||
    ins.node.id.length === 0 ||
    ins.node.id === rem.id
  ) {
    return null;
  }

  const oldLoc = createMutableV4State(workBase).idMap.get(rem.id);
  const sameIndex = (idx: number, oldIdx: number) =>
    idx === oldIdx || (insFirst && idx === oldIdx + 1);
  const samePlace =
    oldLoc !== undefined &&
    ('root' in ins.to
      ? oldLoc.parentId === null &&
        oldLoc.root === ins.to.root &&
        sameIndex(ins.to.index, oldLoc.index)
      : 'offset' in ins.to
        ? oldLoc.parentId === ins.to.id &&
          oldLoc.parent !== null &&
          isTextBearingElement(oldLoc.parent) &&
          inlineOffsetOf(oldLoc) === ins.to.offset
        : oldLoc.parentId === ins.to.id &&
          sameIndex(ins.to.index, oldLoc.index));

  if (!oldLoc || !samePlace) return null;

  const bRemovesOld = workB.some(
    (s) => s.op === 'remove_node' && s.id === rem.id
  );

  if (bRemovesOld) {
    if (
      oldLoc.node.type !== ins.node.type ||
      !jsonEqual(oldLoc.node.children, ins.node.children)
    ) {
      return null;
    }
    const replacementId = ins.node.id;
    const rewrite = (steps: readonly V4Step[]) =>
      steps.map((s) =>
        s.op === 'remove_node' && s.id === rem.id
          ? { id: replacementId, op: 'remove_node' as const }
          : s
      );
    const verified = tryVerifyReplaySteps(
      base,
      workBase,
      workA,
      workB,
      [],
      rewrite(workB),
      { ...options, replayValidation: undefined },
      scoped,
      []
    );

    return verified?.kind === 'steps'
      ? { aPrime: [], bPrime: rewrite(origB) }
      : null;
  }

  const idMap = new Map<string, string>();

  if (
    !matchReplacementSubtreeIds(oldLoc.node, ins.node, idMap, true) ||
    workB.some((s) => s.op === 'set_props' && s.id === rem.id) ||
    !workB.some((s) => referencedElementIds(s).some((ref) => idMap.has(ref)))
  ) {
    return null;
  }

  const remappedWorkB = remapV4StepsIds(workB, idMap);

  try {
    const afterAB = applyV4Steps(applyV4Steps(workBase, workA), remappedWorkB);
    const newLoc = createMutableV4State(afterAB).idMap.get(ins.node.id);

    if (!newLoc) return null;
    const aPrime: V4Step[] = [
      rem,
      { node: cloneJson(newLoc.node), op: 'insert_node', to: ins.to },
    ];
    const verified = tryVerifyReplaySteps(
      base,
      workBase,
      workA,
      workB,
      aPrime,
      remappedWorkB,
      options,
      scoped,
      []
    );

    return verified?.kind === 'steps'
      ? { aPrime, bPrime: remapV4StepsIds(origB, idMap) }
      : null;
  } catch {
    return null;
  }
};

const tryRebaseWrapAcrossPeerSplit = (
  base: JsonEditorValue,
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  workB: readonly V4Step[],
  rebaseOpts: V4RebaseOptions,
  scoped: ScopedRebasePlan | null
): PolicySpecialResult | null => {
  const split = workA[0];
  const wrapIns = workB[0];

  if (
    split?.op !== 'split_node' ||
    workB.length < 3 ||
    wrapIns?.op !== 'insert_node' ||
    'offset' in wrapIns.to ||
    !('id' in wrapIns.to) ||
    wrapIns.to.id !== split.id ||
    wrapIns.node.children.length !== 0 ||
    typeof wrapIns.node.id !== 'string' ||
    wrapIns.node.id.length === 0
  ) {
    return null;
  }
  const wrapperId = wrapIns.node.id;
  const baseState = createMutableV4State(workBase);
  const containerLoc = baseState.idMap.get(split.id);

  if (!containerLoc || isTextBearingElement(containerLoc.node)) return null;
  const leftSet = new Set<string>();
  let leftStart = Number.POSITIVE_INFINITY;
  let rightCount = 0;

  for (let i = 1; i < workB.length; i += 1) {
    const s = workB[i];

    if (
      s?.op !== 'move_node' ||
      'offset' in s.to ||
      !('id' in s.to) ||
      s.to.id !== wrapperId
    ) {
      return null;
    }
    const childLoc = baseState.idMap.get(s.id);

    if (!childLoc || childLoc.parentId !== split.id) return null;
    if (childLoc.index < split.at) {
      leftSet.add(s.id);
      if (childLoc.index < leftStart) leftStart = childLoc.index;
    } else {
      rightCount += 1;
    }
  }
  if (leftSet.size === 0 || rightCount === 0) return null;

  const wrappedLoc = createMutableV4State(
    applyV4Steps(workBase, workB)
  ).idMap.get(wrapperId);

  if (!wrappedLoc) return null;
  const wrappedOrder = wrappedLoc.node.children
    .map((c) => (isElementNode(c) && typeof c.id === 'string' ? c.id : null))
    .filter((id): id is string => id !== null);
  const orderedLeft = wrappedOrder.filter((id) => leftSet.has(id));
  const orderedRight = wrappedOrder.filter((id) => !leftSet.has(id));

  if (
    orderedLeft.length !== leftSet.size ||
    orderedRight.length !== rightCount ||
    wrappedOrder.slice(0, orderedLeft.length).some((id) => !leftSet.has(id))
  ) {
    return null;
  }
  const splitWrapperId = `${wrapperId}.split.${split.newId}`;
  const splitWrapB: V4Step[] = [
    { ...wrapIns, to: { id: split.id, index: leftStart } },
    ...orderedLeft.map((id, index) => ({
      id,
      op: 'move_node' as const,
      to: { id: wrapperId, index },
    })),
    {
      node: { ...cloneJson(wrapIns.node), id: splitWrapperId },
      op: 'insert_node' as const,
      to: { id: split.newId, index: 0 },
    },
    ...orderedRight.map((id, index) => ({
      id,
      op: 'move_node' as const,
      to: { id: splitWrapperId, index },
    })),
  ];
  const restA = workA.slice(1);

  try {
    const restRes =
      restA.length > 0
        ? runCoreV4Diamond(
            applyV4Steps(workBase, [split]),
            restA,
            splitWrapB,
            { ...rebaseOpts, replayValidation: undefined },
            true,
            null
          )
        : ({ aPrime: [], bPrime: splitWrapB, ok: true } as const);

    if (!restRes.ok) return null;

    return tryVerifyReplaySteps(
      base,
      workBase,
      workA,
      workB,
      [
        {
          at: orderedLeft.length,
          id: wrapperId,
          newId: splitWrapperId,
          op: 'split_node',
        },
        {
          at: leftStart + 1,
          id: split.id,
          newId: split.newId,
          op: 'split_node',
        },
        ...restRes.aPrime,
      ],
      restRes.bPrime,
      rebaseOpts,
      scoped,
      [wrapperId, splitWrapperId]
    );
  } catch {
    return null;
  }
};

const finalizeV4RebaseResult = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  finalA: readonly V4Step[],
  finalB: readonly V4Step[],
  bOutcomes: readonly V4StepOutcome[],
  skipAfter: boolean,
  workAfter?: JsonEditorValue
): V4RebaseNoAfterResult | V4RebaseResult =>
  skipAfter
    ? { aPrime: finalA, bOutcomes, bPrime: finalB, ok: true }
    : {
        aPrime: finalA,
        after: workAfter ?? applyV4Steps(applyV4Steps(base, aSteps), finalB),
        bOutcomes,
        bPrime: finalB,
        ok: true,
      };

const collectSplitIds = (steps: readonly V4Step[]): Set<string> | undefined => {
  let ids: Set<string> | undefined;

  for (const s of steps) {
    if (s.op === 'split_node' && s.newId.length > 0) {
      (ids ??= new Set()).add(s.newId);
    }
  }

  return ids;
};

const countWrapperChildren = (
  steps: readonly V4Step[]
): Set<string> | undefined => {
  const emptyWrappers = new Set<string>();
  const counts = new Map<string, number>();

  for (const s of steps) {
    if (
      s.op === 'insert_node' &&
      !('offset' in s.to) &&
      s.node.children.length === 0 &&
      typeof s.node.id === 'string' &&
      s.node.id.length > 0
    ) {
      emptyWrappers.add(s.node.id);
    }
    if (
      (s.op === 'insert_node' || s.op === 'move_node') &&
      'id' in s.to &&
      !('offset' in s.to) &&
      emptyWrappers.has(s.to.id)
    ) {
      counts.set(s.to.id, (counts.get(s.to.id) ?? 0) + 1);
    }
  }
  let extra: Set<string> | undefined;

  for (const [id, count] of counts) {
    if (count >= 2) (extra ??= new Set()).add(id);
  }

  return extra;
};

const runCoreV4Diamond = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options: V4RebaseOptions | undefined,
  skipAfter: boolean,
  precomputedScoped?: ScopedRebasePlan | null
): V4RebaseNoAfterResult | V4RebaseResult => {
  const scoped =
    precomputedScoped !== undefined
      ? precomputedScoped
      : tryScopeBaseForV4Rebase(base, aSteps, bSteps, options);
  const workBase = scoped ? scoped.scopedBase : base;
  const workA = scoped ? scoped.aSteps : aSteps;
  const workB = scoped ? scoped.bSteps : bSteps;
  const aSplitNewIds = collectSplitIds(workA);
  const bSplitNewIds = collectSplitIds(workB);
  const rowState = createMutableV4State(workBase);
  const needsAfterB = Boolean(options?.gridSpec);

  let bSplitAnchorAfter: Map<string, string> | undefined;

  if (options?.policy && bSplitNewIds) {
    const insertedById = new Map<
      string,
      Extract<V4Step, { op: 'insert_node' }>
    >();
    const movedById = new Map<string, Extract<V4Step, { op: 'move_node' }>>();

    for (const s of workB) {
      if (
        s.op === 'insert_node' &&
        !('offset' in s.to) &&
        typeof s.node.id === 'string' &&
        s.node.id.length > 0
      ) {
        insertedById.set(s.node.id, s);
      } else if (s.op === 'move_node' && !('offset' in s.to)) {
        movedById.set(s.id, s);
      }
    }
    for (const s of workB) {
      if (s.op !== 'split_node' || s.newId.length === 0) continue;
      const moveNew = movedById.get(s.newId);

      if (!moveNew || 'offset' in moveNew.to) continue;
      const insWrap =
        'id' in moveNew.to ? insertedById.get(moveNew.to.id) : undefined;
      const targetPlace: V4Place =
        insWrap && !('offset' in insWrap.to) ? insWrap.to : moveNew.to;
      const placedId =
        insWrap && !('offset' in insWrap.to) && 'id' in moveNew.to
          ? moveNew.to.id
          : s.newId;

      if ('offset' in targetPlace) continue;
      const targetContainer = containerKeyOfPlace(targetPlace);

      for (let curId: string | null = s.id; curId !== null;) {
        const loc = rowState.idMap.get(curId);

        if (!loc) break;
        const ancContainer =
          loc.parentId === null
            ? containerKeyOfRoot(loc.root)
            : containerKeyOfElement(loc.parentId);

        if (
          ancContainer === targetContainer &&
          targetPlace.index === loc.index + 1
        ) {
          (bSplitAnchorAfter ??= new Map()).set(placedId, curId);
          break;
        }
        curId = loc.parentId;
      }
    }
  }

  const aWrappersWithExtraChildren = options?.policy
    ? countWrapperChildren(workA)
    : undefined;
  const bWrappersWithExtraChildren = options?.policy
    ? countWrapperChildren(workB)
    : undefined;
  const diamondOptions =
    aSplitNewIds ||
    bSplitNewIds ||
    aWrappersWithExtraChildren ||
    bWrappersWithExtraChildren ||
    bSplitAnchorAfter
      ? {
          ...options,
          ...(aSplitNewIds ? { aSplitNewIds } : {}),
          ...(bSplitNewIds ? { bSplitNewIds } : {}),
          ...(aWrappersWithExtraChildren ? { aWrappersWithExtraChildren } : {}),
          ...(bWrappersWithExtraChildren ? { bWrappersWithExtraChildren } : {}),
          ...(bSplitAnchorAfter ? { bSplitAnchorAfter } : {}),
        }
      : options;

  countCoreWork('v4RebaseIndexedNodes', rowState.idMap.size);

  const diamond = transformStateStepArrays(
    rowState,
    workA,
    workB,
    diamondOptions,
    needsAfterB
  );

  if (!diamond.ok) return diamond;
  let finalA: readonly V4Step[] = diamond.aPrime;
  let finalB: readonly V4Step[] = diamond.bPrime;
  let workAfter: JsonEditorValue = workBase;

  if (options?.gridSpec) {
    const afterA = applyV4Steps(workBase, workA);
    const canonical = canonicalizeRebasedGrids({
      aPrime: finalA,
      aSteps: workA,
      afterA,
      afterB: finalizeMutableV4State(rowState, workBase),
      base: workBase,
      bPrime: finalB,
      bSteps: workB,
      gridSpec: options.gridSpec,
      merged: applyV4Steps(afterA, finalB),
    });

    if (!canonical.ok) return canonical;
    finalA = canonical.aPrime;
    finalB = canonical.bPrime;
    workAfter = canonical.after;
  } else if (!skipAfter) {
    workAfter = applyV4Steps(applyV4Steps(workBase, workA), finalB);
  }

  if (
    options?.replayValidation &&
    !validateRebasedStepsOnWorkBase(
      base,
      workBase,
      workA,
      finalB,
      options.replayValidation,
      scoped
    )
  ) {
    return { ok: false, reason: 'schema-invalid' };
  }

  if (scoped) {
    finalA = unmapScopedStepsAfter(finalA, workBase, workB, scoped.plans);
    finalB = unmapScopedStepsAfter(finalB, workBase, workA, scoped.plans);
    if (!skipAfter) {
      workAfter =
        spliceScopedAfterIntoBase(
          base,
          scoped.scopedBase,
          workAfter,
          scoped.plans
        ) ?? applyV4Steps(applyV4Steps(base, aSteps), finalB);
    }
  }

  return finalizeV4RebaseResult(
    base,
    aSteps,
    finalA,
    finalB,
    diamond.bOutcomes,
    skipAfter,
    skipAfter ? undefined : workAfter
  );
};

const tryDocFreeRebase = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options: V4RebaseOptions | undefined,
  allowTextUnderValidation: boolean
) => {
  const needsTrailingLeafTieBreak =
    options?.policy === 'replay' &&
    options.insertTieBreak === 'b' &&
    aSteps.some(
      (a) =>
        a.op === 'insert_text' &&
        a.offset > 0 &&
        bSteps.some(
          (b) =>
            b.op === 'insert_text' &&
            b.target === a.target &&
            b.offset === a.offset &&
            !jsonEqual(a.marks ?? {}, b.marks ?? {})
        )
    );

  const pureText =
    aSteps.every(isDocFreeTextStep) && bSteps.every(isDocFreeTextStep);

  if (
    needsTrailingLeafTieBreak ||
    options?.absorbDeleted ||
    (options?.gridSpec && !pureText) ||
    options?.keepEqualEdits ||
    (options?.replayValidation && !(allowTextUnderValidation && pureText)) ||
    !canUseDocFreeFastPath(base, aSteps, bSteps)
  ) {
    return null;
  }
  for (const s of aSteps) assertV4Step(s);
  for (const s of bSteps) assertV4Step(s);

  return rebaseDocFreeV4Steps(aSteps, bSteps, options);
};

export function rebaseV4Changes(
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options: V4RebaseOptions & Readonly<{ computeAfter: false }>
): V4RebaseNoAfterResult;
export function rebaseV4Changes(
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: Omit<V4RebaseOptions, 'computeAfter'> &
    Readonly<{ computeAfter?: true }>
): V4RebaseResult;
export function rebaseV4Changes(
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: V4RebaseOptions
): V4RebaseNoAfterResult | V4RebaseResult;
export function rebaseV4Changes(
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: V4RebaseOptions
): V4RebaseNoAfterResult | V4RebaseResult {
  const skipAfter = options?.computeAfter === false;

  if (aSteps.length === 0 || bSteps.length === 0) {
    const nonEmpty = aSteps.length === 0 ? bSteps : aSteps;

    if (skipAfter) validateSingleSideSteps(base, nonEmpty);

    return finalizeV4RebaseResult(
      base,
      aSteps,
      aSteps,
      bSteps,
      bSteps.map(() => 'applied' as const),
      skipAfter,
      skipAfter ? undefined : applyV4Steps(base, nonEmpty)
    );
  }
  if (aSteps.every(isRecordStep) && bSteps.every(isRecordStep)) {
    return rebaseRecordOnlyV4Steps(base, aSteps, bSteps, skipAfter);
  }

  if (options?.policy) {
    const aReg = aSteps.filter(isRecordStep);
    const bReg = bSteps.filter(isRecordStep);
    const aDoc =
      aReg.length > 0 ? aSteps.filter((s) => !isRecordStep(s)) : aSteps;
    const bDoc =
      bReg.length > 0 ? bSteps.filter((s) => !isRecordStep(s)) : bSteps;
    let nextAReg: readonly V4RecordStep[] = aReg;
    let nextBReg: readonly V4RecordStep[] = bReg;

    if (aReg.length > 0 || bReg.length > 0) {
      const regRes = rebaseRecordOnlyV4Steps(base, aReg, bReg, true);

      if (!regRes.ok) return regRes;
      nextAReg = regRes.aPrime.filter(isRecordStep);
      nextBReg = regRes.bPrime.filter(isRecordStep);
    }

    const withRecords = (
      aPrimeDoc: readonly V4Step[],
      bPrimeDoc: readonly V4Step[],
      bOutcomes: readonly V4StepOutcome[] = bPrimeDoc.map(
        () => 'applied' as const
      )
    ) =>
      finalizeV4RebaseResult(
        base,
        aSteps,
        [...aPrimeDoc, ...nextAReg],
        [...bPrimeDoc, ...nextBReg],
        [...bOutcomes, ...nextBReg.map(() => 'applied' as const)],
        skipAfter
      );

    if (aDoc.length === 0 || bDoc.length === 0) return withRecords(aDoc, bDoc);

    const { effectiveB, rebaseOpts } = derivePolicyOptions(aDoc, bDoc, options);
    const maybeRelocatedTextDelete =
      options.policy === 'history' &&
      extractPureHistoryDeleteText(effectiveB) !== null &&
      aDoc.some((s) => s.op === 'delete_text') &&
      aDoc.some((s) => s.op === 'insert_text');
    const docFree = maybeRelocatedTextDelete
      ? null
      : tryDocFreeRebase(base, aDoc, effectiveB, rebaseOpts, true);

    if (docFree) {
      return withRecords(docFree.aPrime, docFree.bPrime, docFree.bOutcomes);
    }

    const scoped = tryScopeBaseForV4Rebase(base, aDoc, effectiveB, rebaseOpts);
    const workBase = scoped ? scoped.scopedBase : base;
    const rawWorkA = scoped ? scoped.aSteps : aDoc;
    const rawWorkB = scoped ? scoped.bSteps : effectiveB;
    const workA = collapseSelfReinsertedSteps(
      workBase,
      rawWorkA,
      rawWorkB,
      options.isSetValued
    );
    const workB = collapseSelfReinsertedSteps(
      workBase,
      rawWorkB,
      rawWorkA,
      options.isSetValued
    );
    const effectiveScoped =
      scoped && (workA !== rawWorkA || workB !== rawWorkB)
        ? { ...scoped, aSteps: workA, bSteps: workB }
        : scoped;
    const effectiveDocA = !scoped && workA !== rawWorkA ? workA : aDoc;
    const effectiveDocB = !scoped && workB !== rawWorkB ? workB : effectiveB;
    const historyUnwrapNeighbors =
      rebaseOpts.historyUnwrapNeighbors ??
      collectHistoryUnwrapNeighbors(workBase, workA, workB);
    const effectiveRebaseOpts = historyUnwrapNeighbors
      ? { ...rebaseOpts, historyUnwrapNeighbors }
      : rebaseOpts;
    const unmapPair = (aPrime: readonly V4Step[], bPrime: readonly V4Step[]) =>
      scoped
        ? {
            aPrime: unmapScopedStepsAfter(
              aPrime,
              workBase,
              workB,
              scoped.plans
            ),
            bPrime: unmapScopedStepsAfter(
              bPrime,
              workBase,
              workA,
              scoped.plans
            ),
          }
        : { aPrime, bPrime };

    const replaced = tryReplaceSamePlaceRemoval(
      base,
      workBase,
      workA,
      workB,
      effectiveB,
      rebaseOpts,
      scoped
    );

    if (replaced) {
      return withRecords(
        replaced.aPrime.length > 0 && scoped
          ? unmapScopedStepsAfter(
              replaced.aPrime,
              workBase,
              workB,
              scoped.plans
            )
          : replaced.aPrime,
        replaced.bPrime
      );
    }
    if (
      options.absorbDeleted &&
      aReg.length === 0 &&
      tryAbsorbDeletedSubtree(createMutableV4State(workBase), workA, workB)
    ) {
      return withRecords([], bDoc);
    }

    const special: PolicySpecialResult | null =
      tryRebaseWrapAcrossPeerSplit(
        base,
        workBase,
        workA,
        workB,
        rebaseOpts,
        scoped
      ) ??
      (options.policy === 'history'
        ? tryFollowRelocatedHistoryTextDelete(
            base,
            workBase,
            workA,
            workB,
            rebaseOpts,
            scoped
          )
        : options.policy === 'replay'
          ? (tryRebaseSharedInlineFollowUp(
              workBase,
              workA,
              workB,
              rebaseOpts
            ) ??
            tryRebaseJoinWrapper(
              base,
              workBase,
              workA,
              workB,
              rebaseOpts,
              scoped
            ))
          : null);

    if (special) {
      if (special.kind === 'drop-all') {
        return withRecords(
          [...invertV4Steps(base, effectiveB), ...aDoc],
          [],
          []
        );
      }
      const restored = unmapPair(special.aPrime, special.bPrime);

      return withRecords(restored.aPrime, restored.bPrime);
    }

    const docRes = runCoreV4Diamond(
      base,
      effectiveDocA,
      effectiveDocB,
      effectiveRebaseOpts,
      true,
      effectiveScoped
    );

    if (!docRes.ok) {
      if (
        !options.deduplicateEqualRestores &&
        docRes.reason === 'move-conflict'
      ) {
        const aCreated = collectIntroducedIdsOfSteps(effectiveDocA);
        const bCreated = collectIntroducedIdsOfSteps(effectiveDocB);
        const colliding = [...bCreated].filter((id) => aCreated.has(id));
        const sameSplit = colliding.some((id) => {
          const aSplit = effectiveDocA.find(
            (s) => s.op === 'split_node' && s.newId === id
          );
          const bSplit = effectiveDocB.find(
            (s) => s.op === 'split_node' && s.newId === id
          );

          return (
            aSplit?.op === 'split_node' &&
            bSplit?.op === 'split_node' &&
            aSplit.id === bSplit.id &&
            aSplit.at === bSplit.at
          );
        });

        if (colliding.length > 0 && !sameSplit) {
          const docView = docViewFromMutableState(createMutableV4State(base));
          const aRoots = new Set(
            effectiveDocA.flatMap((s) => referencedRoots(docView, s))
          );

          if (
            effectiveDocB.some((s) =>
              referencedRoots(docView, s).some((r) => aRoots.has(r))
            )
          ) {
            const allUsed = collectAllValueElementIds(
              base,
              new Set([...aCreated, ...bCreated])
            );
            const mintFresh = (id: string) => {
              const dot = id.indexOf('.');
              const scope = dot > 0 ? id.slice(0, dot) : id;
              let n = 1;

              while (allUsed.has(`${scope}.${n}`)) n += 1;
              const fresh = `${scope}.${n}`;

              allUsed.add(fresh);
              return fresh;
            };
            const renameB = new Map(colliding.map((id) => [id, mintFresh(id)]));
            const renameA = new Map(colliding.map((id) => [id, mintFresh(id)]));
            const retryRes = runCoreV4Diamond(
              base,
              effectiveDocA,
              remapV4StepsIds(effectiveDocB, renameB),
              effectiveRebaseOpts,
              true
            );

            if (retryRes.ok) {
              const out = withRecords(
                remapV4StepsIds(retryRes.aPrime, renameA),
                retryRes.bPrime,
                retryRes.bOutcomes
              );

              return out.ok
                ? { ...out, idRemapA: renameA, idRemapB: renameB }
                : out;
            }
          }
        }
      }
      if (
        options.policy === 'history' &&
        effectiveB[0]?.op === 'join_nodes' &&
        aDoc.some(
          (s) =>
            s.op === 'remove_node' &&
            s.id ===
              (effectiveB[0] as Extract<V4Step, { op: 'join_nodes' }>).target
        )
      ) {
        const join = effectiveB[0];
        const sourceNode = createMutableV4State(workBase).idMap.get(
          join.source
        )?.node;
        const rewrite = (steps: readonly V4Step[]) =>
          steps
            .slice(1)
            .map((s) =>
              s.op === 'move_node' && s.id === join.target
                ? { ...s, id: join.source }
                : s
            );
        const rewrittenOrigB = rewrite(effectiveB);
        const wrapMove = rewrittenOrigB.find(
          (s): s is Extract<V4Step, { op: 'move_node' }> =>
            s.op === 'move_node' && s.id === join.source && 'id' in s.to
        );

        if (sourceNode && wrapMove && 'id' in wrapMove.to) {
          const nextAPrime: readonly V4Step[] = [
            { id: join.target, op: 'remove_node' },
            { node: cloneJson(sourceNode), op: 'insert_node', to: wrapMove.to },
          ];

          if (
            tryVerifyReplaySteps(
              base,
              workBase,
              workA,
              workB,
              nextAPrime,
              rewrite(workB),
              rebaseOpts,
              scoped,
              []
            )?.kind === 'steps'
          ) {
            return withRecords(nextAPrime, rewrittenOrigB);
          }
        }
      }
      if (
        options.policy === 'replay' &&
        isDropAllInlineRewriteAfterPeerSplitOrRemove(aDoc, effectiveB)
      ) {
        return withRecords(
          [...invertV4Steps(base, effectiveB), ...aDoc],
          [],
          []
        );
      }

      return docRes;
    }

    return withRecords(docRes.aPrime, docRes.bPrime, docRes.bOutcomes);
  }

  if (skipAfter) {
    const docFree = tryDocFreeRebase(base, aSteps, bSteps, options, false);

    if (docFree) return { ...docFree, ok: true };
  }

  return runCoreV4Diamond(base, aSteps, bSteps, options, skipAfter);
}

const collectStepChangedContainers = (
  stateBeforeStep: MutableV4State,
  step: V4Step,
  changedContainers: Set<string>,
  changedRoots: Set<string>
): void => {
  const markParentOf = (id: string) => {
    const loc = stateBeforeStep.idMap.get(id);

    if (loc) {
      if (loc.parentId !== null) {
        changedContainers.add(loc.parentId);
      } else {
        changedRoots.add(loc.root);
      }
    }
  };
  const markPlace = (to: V4Place) =>
    'id' in to ? changedContainers.add(to.id) : changedRoots.add(to.root);

  switch (step.op) {
    case 'remove_node': {
      markParentOf(step.id);
      return;
    }
    case 'join_nodes': {
      changedContainers.add(step.target);
      markParentOf(step.source);
      markParentOf(step.target);
      return;
    }
    case 'move_node': {
      markParentOf(step.id);
      markPlace(step.to);
      return;
    }
    case 'insert_node': {
      markPlace(step.to);
      if (
        isElementNode(step.node) &&
        typeof step.node.id === 'string' &&
        step.node.id.length > 0
      ) {
        changedContainers.add(step.node.id);
      }
      return;
    }
    case 'split_node': {
      changedContainers.add(step.id);
      if (step.newId.length > 0) changedContainers.add(step.newId);
      markParentOf(step.id);
      return;
    }
    case 'wrap_inline': {
      changedContainers.add(step.target);
      if (typeof step.node.id === 'string' && step.node.id.length > 0) {
        changedContainers.add(step.node.id);
      }
      return;
    }
    case 'unwrap_inline': {
      changedContainers.add(step.parent);
      return;
    }
    default: {
      for (const id of referencedElementIds(step)) changedContainers.add(id);
    }
  }
};

const validateReplayContainers = (
  state: MutableV4State,
  changedContainerIds: ReadonlySet<string>,
  validation: NonNullable<V4RebaseOptions['replayValidation']>,
  changedRoots?: ReadonlySet<string>,
  fullBase?: JsonEditorValue,
  scopedPlan?: ScopedRebasePlan | null
): boolean => {
  const { canContain, validateChildren } = validation;

  if (!canContain && !validateChildren) return true;
  if (validateChildren && changedRoots && changedRoots.size > 0) {
    let fullAfter: JsonEditorValue | null = null;

    for (const root of changedRoots) {
      const scopedChildren = mutableStateRootChildren(state, root);

      if (!scopedChildren) continue;
      let rootChildren: readonly JsonNode[] = scopedChildren;

      if (scopedPlan && fullBase) {
        const plan = scopedPlan.plans.get(root);

        if (plan && plan.rootSize <= 32) {
          fullAfter ??= spliceScopedAfterIntoBase(
            fullBase,
            scopedPlan.scopedBase,
            finalizeMutableV4State(state, scopedPlan.scopedBase),
            scopedPlan.plans
          );
          if (fullAfter) {
            rootChildren =
              root === 'main'
                ? fullAfter.children
                : (readNamedRootChildren(fullAfter.roots, root) ?? []);
          }
        } else {
          const nonGap = scopedChildren.filter(
            (n) => !(isElementNode(n) && n.type === '\0v4-gap')
          );
          const sample =
            nonGap.length === 0 && nonGap.length < scopedChildren.length
              ? (root === 'main'
                  ? fullBase.children
                  : (readNamedRootChildren(fullBase.roots, root) ?? [])
                ).find(
                  (_, idx) =>
                    !plan?.runs.some((run) => idx >= run.start && idx < run.end)
                )
              : undefined;

          rootChildren = sample ? [sample] : nonGap;
        }
      }
      if (!validateChildren(rootChildren, root, [])) return false;
    }
  }

  for (const id of changedContainerIds) {
    const loc = state.idMap.get(id);

    if (!loc || loc.node.type === '\0v4-gap') continue;
    if (canContain && loc.node.children.some((c) => !canContain(loc.node, c))) {
      return false;
    }
    if (validateChildren) {
      const ancestors: JsonNode[] = [];

      for (
        let cur = loc.parent;
        cur !== null;
        cur =
          typeof cur.id === 'string'
            ? (state.idMap.get(cur.id)?.parent ?? null)
            : null
      ) {
        ancestors.push(cur);
      }
      if (!validateChildren([loc.node], loc.root, ancestors)) return false;
    }
  }

  return true;
};

const applyAndValidateReplay = (
  fullBase: JsonEditorValue,
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  bPrime: readonly V4Step[],
  validation: V4RebaseOptions['replayValidation'],
  scopedPlan: ScopedRebasePlan | null,
  extraIds: readonly string[] = []
): MutableV4State | null => {
  try {
    const state = createMutableV4State(workBase);

    for (const step of workA) applyV4StepToState(state, step);
    const changedContainers = new Set<string>(extraIds);
    const changedRoots = new Set<string>();

    for (const step of bPrime) {
      if (validation) {
        collectStepChangedContainers(
          state,
          step,
          changedContainers,
          changedRoots
        );
      }
      applyV4StepToState(state, step);
    }
    if (
      validation &&
      (changedContainers.size > 0 || changedRoots.size > 0) &&
      !validateReplayContainers(
        state,
        changedContainers,
        validation,
        changedRoots,
        fullBase,
        scopedPlan
      )
    ) {
      return null;
    }

    return state;
  } catch {
    return null;
  }
};

const validateRebasedStepsOnWorkBase = (
  fullBase: JsonEditorValue,
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  bPrime: readonly V4Step[],
  validation: NonNullable<V4RebaseOptions['replayValidation']>,
  scopedPlan: ScopedRebasePlan | null
): boolean =>
  applyAndValidateReplay(
    fullBase,
    workBase,
    workA,
    bPrime,
    validation,
    scopedPlan
  ) !== null;

const isFilterableReplayStep = (step: V4Step): boolean =>
  step.op !== 'join_nodes' &&
  step.op !== 'move_node' &&
  step.op !== 'split_node';

const stripNodeIds = (node: JsonNode): unknown => {
  if (!isElementNode(node)) return node;
  const { children, id: _id, ...rest } = node;

  return { ...rest, children: children.map(stripNodeIds) };
};

const nodesEqualIgnoringIds = (left: JsonNode, right: JsonNode): boolean =>
  jsonEqual(stripNodeIds(left), stripNodeIds(right));

const docsConverge = (left: JsonEditorValue, right: JsonEditorValue): boolean =>
  jsonEqual(left.children, right.children) &&
  jsonEqual(left.roots ?? {}, right.roots ?? {});

const isCleanJoinBatchForWrap = (
  steps: readonly V4Step[],
  allowExistingMove = true
): boolean => {
  const joinIndex = steps.findIndex((s) => s.op === 'join_nodes');

  if (
    joinIndex === -1 ||
    steps.some((s, i) => i > joinIndex && s.op === 'join_nodes')
  ) {
    return false;
  }
  const joinStep = getDefined(steps[joinIndex]);

  if (joinStep.op !== 'join_nodes') return false;
  let moveCount = 0;

  for (let i = 0; i < steps.length; i += 1) {
    if (i === joinIndex) continue;
    const step = getDefined(steps[i]);

    if (
      i < joinIndex &&
      step.op === 'move_node' &&
      (step.id === joinStep.source || step.id === joinStep.target) &&
      !('offset' in step.to)
    ) {
      moveCount += 1;
      if (!allowExistingMove || moveCount > 1) return false;
      continue;
    }
    const allowed =
      step.op === 'delete_text' ||
      step.op === 'format_text' ||
      step.op === 'set_props' ||
      step.op === 'remove_node' ||
      (i > joinIndex && step.op === 'insert_node');

    if (!allowed) return false;
  }

  return true;
};

type PolicySpecialResult =
  | Readonly<{ kind: 'drop-all' }>
  | Readonly<{
      aPrime: readonly V4Step[];
      bPrime: readonly V4Step[];
      kind: 'steps';
    }>;

const tryVerifyReplaySteps = (
  base: JsonEditorValue,
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  workB: readonly V4Step[],
  aPrime: readonly V4Step[],
  bPrime: readonly V4Step[],
  options: V4RebaseOptions,
  scoped: ScopedRebasePlan | null,
  validateIds: readonly string[]
): PolicySpecialResult | null => {
  const viaA = applyAndValidateReplay(
    base,
    workBase,
    workA,
    bPrime,
    options.replayValidation,
    scoped,
    validateIds
  );

  if (!viaA) return null;
  try {
    const viaB = applyV4Steps(applyV4Steps(workBase, workB), aPrime);

    return docsConverge(finalizeMutableV4State(viaA, workBase), viaB)
      ? { aPrime, bPrime, kind: 'steps' }
      : null;
  } catch {
    return null;
  }
};

const extractPureHistoryDeleteText = (
  steps: readonly V4Step[]
): Extract<V4Step, { op: 'delete_text' }> | null => {
  if (steps.length === 0) return null;
  const last = getDefined(steps.at(-1));

  if (last.op !== 'delete_text' || last.length <= 0) return null;
  for (let i = 0; i < steps.length - 1; i += 1) {
    const step = getDefined(steps[i]);

    if (
      step.op !== 'format_text' ||
      step.target !== last.target ||
      step.offset < last.offset ||
      step.offset + step.length > last.offset + last.length
    ) {
      return null;
    }
  }

  return last;
};

const tryFollowRelocatedHistoryTextDelete = (
  base: JsonEditorValue,
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  workB: readonly V4Step[],
  options: V4RebaseOptions,
  scoped: ScopedRebasePlan | null
): PolicySpecialResult | null => {
  const delB = extractPureHistoryDeleteText(workB);

  if (!delB) return null;

  const stateA = createMutableV4State(workBase);
  const srcLoc = stateA.idMap.get(delB.target);

  if (!srcLoc || !isTextBearingElement(srcLoc.node)) return null;
  const bUnits = toV4TextStream(srcLoc.node.children).units.slice(
    delB.offset,
    delB.offset + delB.length
  );

  if (
    bUnits.length !== delB.length ||
    !bUnits.every((u) => u.kind === 'char')
  ) {
    return null;
  }

  const invalidatesTarget = (step: V4Step, target: string) =>
    (step.op === 'remove_node' && step.id === target) ||
    (step.op === 'split_node' && step.id === target) ||
    (step.op === 'join_nodes' &&
      (step.source === target || step.target === target));

  let trackedBOff = delB.offset;
  let matchedDeleteIdx = -1;
  let matchedDeleteStep: Extract<V4Step, { op: 'delete_text' }> | null = null;
  const spans: Array<{
    alive: boolean;
    length: number;
    start: number;
    stepIndices: number[];
    target: string;
  }> = [];

  for (let i = 0; i < workA.length; i += 1) {
    const step = getDefined(workA[i]);

    if (matchedDeleteIdx === -1) {
      if (step.op === 'insert_text' && step.target === delB.target) {
        if (step.offset <= trackedBOff) trackedBOff += step.text.length;
        else if (step.offset < trackedBOff + delB.length) return null;
      } else if (step.op === 'delete_text' && step.target === delB.target) {
        if (step.offset + step.length <= trackedBOff) {
          trackedBOff -= step.length;
        } else if (
          step.offset <= trackedBOff &&
          step.offset + step.length >= trackedBOff + delB.length
        ) {
          matchedDeleteIdx = i;
          matchedDeleteStep = step;
        } else if (step.offset < trackedBOff + delB.length) {
          return null;
        }
      } else if (invalidatesTarget(step, delB.target)) {
        return null;
      }
    }

    for (const span of spans) {
      if (!span.alive) continue;
      if (step.op === 'insert_text' && step.target === span.target) {
        if (step.offset <= span.start) span.start += step.text.length;
        else if (step.offset < span.start + span.length) span.alive = false;
      } else if (step.op === 'delete_text' && step.target === span.target) {
        if (step.offset + step.length <= span.start) span.start -= step.length;
        else if (step.offset < span.start + span.length) span.alive = false;
      } else if (
        step.op === 'format_text' &&
        step.target === span.target &&
        step.offset === span.start &&
        step.length === span.length
      ) {
        span.stepIndices.push(i);
      } else if (invalidatesTarget(step, span.target)) {
        span.alive = false;
      }
    }

    if (
      step.op === 'insert_text' &&
      step.target !== delB.target &&
      step.text.length === delB.length
    ) {
      spans.push({
        alive: true,
        length: step.text.length,
        start: step.offset,
        stepIndices: [i],
        target: step.target,
      });
    }

    try {
      applyV4StepToState(stateA, step);
    } catch {
      return null;
    }
  }

  if (matchedDeleteIdx === -1 || !matchedDeleteStep) return null;

  const matches = spans.filter((span) => {
    if (!span.alive) return false;
    const dstLoc = stateA.idMap.get(span.target);

    if (!dstLoc || !isTextBearingElement(dstLoc.node)) return false;
    const dstUnits = toV4TextStream(dstLoc.node.children).units.slice(
      span.start,
      span.start + span.length
    );

    return (
      dstUnits.length === bUnits.length &&
      dstUnits.every((u, idx) => {
        const bu = getDefined(bUnits[idx]);

        return (
          u.kind === 'char' &&
          bu.kind === 'char' &&
          u.ch === bu.ch &&
          jsonEqual(u.marks, bu.marks)
        );
      })
    );
  });

  if (matches.length !== 1) return null;
  const matchedSpan = getDefined(matches[0]);
  const droppedIndices = new Set<number>(matchedSpan.stepIndices);

  if (matchedDeleteStep.length === delB.length) {
    droppedIndices.add(matchedDeleteIdx);
  }

  const aPrime: V4Step[] = [];

  for (let i = 0; i < workA.length; i += 1) {
    if (droppedIndices.has(i)) continue;
    aPrime.push(
      i === matchedDeleteIdx
        ? {
            ...matchedDeleteStep,
            length: matchedDeleteStep.length - delB.length,
          }
        : getDefined(workA[i])
    );
  }

  return tryVerifyReplaySteps(
    base,
    workBase,
    workA,
    workB,
    aPrime,
    [
      {
        length: delB.length,
        offset: matchedSpan.start,
        op: 'delete_text',
        target: matchedSpan.target,
      },
    ],
    options,
    scoped,
    [delB.target, matchedSpan.target]
  );
};

const tryRebaseJoinWrapper = (
  base: JsonEditorValue,
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  workB: readonly V4Step[],
  options: V4RebaseOptions,
  scoped: ScopedRebasePlan | null
): PolicySpecialResult | null => {
  const joinStep = workB.find(
    (s): s is Extract<V4Step, { op: 'join_nodes' }> => s.op === 'join_nodes'
  );
  const firstInsert =
    joinStep && isCleanJoinBatchForWrap(workB)
      ? workA.find(
          (s): s is Extract<V4Step, { op: 'insert_node' }> =>
            s.op === 'insert_node' &&
            !('offset' in s.to) &&
            typeof s.node.id === 'string' &&
            s.node.id.length > 0
        )
      : undefined;
  const wrapperId =
    firstInsert && typeof firstInsert.node.id === 'string'
      ? firstInsert.node.id
      : null;
  const sourceMove =
    joinStep && wrapperId
      ? workA.find(
          (s): s is Extract<V4Step, { op: 'move_node' }> =>
            s.op === 'move_node' &&
            s.id === joinStep.source &&
            'id' in s.to &&
            s.to.id === wrapperId
        )
      : undefined;

  if (!joinStep || !firstInsert || !wrapperId || !sourceMove) return null;
  if (
    workB.length === 2 &&
    workB[0]?.op === 'move_node' &&
    workB[0].id === joinStep.source &&
    workA.length === 2 &&
    workA[0] === firstInsert &&
    firstInsert.node.children.length === 0 &&
    workA[1] === sourceMove
  ) {
    return tryVerifyReplaySteps(
      base,
      workBase,
      workA,
      workB,
      [],
      [...workB, { id: wrapperId, op: 'remove_node' }],
      options,
      scoped,
      [joinStep.target]
    );
  }
  const state = createMutableV4State(workBase);
  const targetLoc = state.idMap.get(joinStep.target);
  const sourceLoc = state.idMap.get(joinStep.source);

  if (
    workB.length === 1 &&
    targetLoc &&
    sourceLoc &&
    targetLoc.parentId === sourceLoc.parentId &&
    sourceLoc.index === targetLoc.index + 1 &&
    workA.every(
      (s) =>
        s === firstInsert ||
        (s.op === 'move_node' && 'id' in s.to && s.to.id === wrapperId)
    )
  ) {
    const aPrime = workA.map((s) =>
      s === firstInsert && !('offset' in s.to)
        ? {
            ...s,
            to: placeWithIndex(
              s.to,
              s.to.index > targetLoc.index ? s.to.index - 1 : s.to.index
            ),
          }
        : s === sourceMove
          ? { ...s, id: joinStep.target }
          : s
    );

    return tryVerifyReplaySteps(
      base,
      workBase,
      workA,
      workB,
      aPrime,
      [
        {
          id: joinStep.target,
          op: 'move_node',
          to: { id: wrapperId, index: 0 },
        },
        joinStep,
      ],
      options,
      scoped,
      [wrapperId, joinStep.target]
    );
  }

  return null;
};

const isOwnedByInlineSplit = (
  candidateId: unknown,
  ownerId: string
): candidateId is string => {
  if (typeof candidateId !== 'string') return false;
  if (candidateId === ownerId) return true;
  const prefix = `${ownerId}.split`;

  return (
    candidateId === prefix ||
    candidateId.startsWith(`${prefix}.`) ||
    (candidateId.startsWith(prefix) &&
      /^[0-9]+$/.test(candidateId.slice(prefix.length)))
  );
};

const tryRebaseSharedInlineFollowUp = (
  workBase: JsonEditorValue,
  workA: readonly V4Step[],
  workB: readonly V4Step[],
  options: V4RebaseOptions
): PolicySpecialResult | null => {
  if (workB.length < 2 || workB[0]?.op !== 'unwrap_inline') return null;
  const unwrapB = workB[0];
  const isRemnantWrap = (
    step: V4Step
  ): step is Extract<V4Step, { op: 'wrap_inline' }> & {
    node: { id: string };
  } =>
    step.op === 'wrap_inline' &&
    step.target === unwrapB.parent &&
    isOwnedByInlineSplit(step.node.id, unwrapB.id);

  if (
    workA[0]?.op === 'unwrap_inline' &&
    workA[0].id === unwrapB.id &&
    workA[0].parent === unwrapB.parent
  ) {
    const remnantIds: string[] = [];
    const survivingB: V4Step[] = [];

    for (let i = 1; i < workB.length; i += 1) {
      const step = getDefined(workB[i]);

      if (isRemnantWrap(step)) remnantIds.push(step.node.id);
      else survivingB.push(step);
    }
    if (remnantIds.length === 0) return null;
    try {
      const restA = workA.slice(1);
      const rebasedRest =
        restA.length > 0
          ? rebaseV4Changes(
              applyV4Steps(workBase, [getDefined(workA[0])]),
              restA,
              survivingB,
              {
                computeAfter: false,
                insertTieBreak: 'b',
                splitOverlappingInlineWrap: options.splitOverlappingInlineWrap,
              }
            )
          : { aPrime: [], bPrime: survivingB, ok: true as const };

      if (!rebasedRest.ok) return null;
      const aPrime: V4Step[] = [
        ...remnantIds.map((id) => ({
          id,
          op: 'unwrap_inline' as const,
          parent: unwrapB.parent,
        })),
        ...rebasedRest.aPrime,
      ];

      if (
        !docsConverge(
          applyV4Steps(applyV4Steps(workBase, workA), rebasedRest.bPrime),
          applyV4Steps(applyV4Steps(workBase, workB), aPrime)
        )
      ) {
        return null;
      }

      return rebasedRest.bPrime.length === 0
        ? { kind: 'drop-all' }
        : { aPrime, bPrime: rebasedRest.bPrime, kind: 'steps' };
    } catch {
      return null;
    }
  }

  if (
    workA.length === 1 &&
    workA[0]?.op === 'set_props' &&
    workA[0].id === unwrapB.id
  ) {
    const propStep = workA[0];
    const aPrimeByRemnant = new Map<
      string,
      Extract<V4Step, { op: 'set_props' }> | null
    >();
    const nextB: V4Step[] = [unwrapB];

    for (let i = 1; i < workB.length; i += 1) {
      const step = getDefined(workB[i]);

      if (isRemnantWrap(step)) {
        const remId = step.node.id;

        aPrimeByRemnant.set(remId, { ...propStep, id: remId });
        nextB.push({
          ...step,
          node: {
            ...applyPropDeltaToRecord(nodeProps(step.node), propStep),
            children: step.node.children,
            id: remId,
            type: step.node.type,
          },
        });
      } else if (step.op === 'set_props' && aPrimeByRemnant.has(step.id)) {
        const pending = aPrimeByRemnant.get(step.id);

        if (pending) {
          const transformed = transformSetPropsPair(pending, step);
          const nextAProp = transformed.aPrime[0];

          aPrimeByRemnant.set(
            step.id,
            nextAProp?.op === 'set_props' ? nextAProp : null
          );
          nextB.push(...transformed.bPrime);
        } else {
          nextB.push(step);
        }
      } else {
        if (
          (step.op === 'remove_node' ||
            step.op === 'unwrap_inline' ||
            step.op === 'split_node' ||
            step.op === 'join_nodes') &&
          referencedElementIds(step).some((refId) => aPrimeByRemnant.has(refId))
        ) {
          return null;
        }
        nextB.push(step);
      }
    }
    if (aPrimeByRemnant.size === 0) return null;
    const aPrime = [...aPrimeByRemnant.values()].filter(
      (p): p is Extract<V4Step, { op: 'set_props' }> => p !== null
    );

    try {
      return docsConverge(
        applyV4Steps(applyV4Steps(workBase, workA), nextB),
        applyV4Steps(applyV4Steps(workBase, workB), aPrime)
      )
        ? { aPrime, bPrime: nextB, kind: 'steps' }
        : null;
    } catch {
      return null;
    }
  }

  return null;
};

const isDropAllInlineRewriteAfterPeerSplitOrRemove = (
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[]
): boolean => {
  if (bSteps.length < 2 || bSteps[0]?.op !== 'unwrap_inline') return false;
  const unwrapB = bSteps[0];

  return (
    aSteps.some(
      (step) =>
        (step.op === 'remove_node' && step.id === unwrapB.id) ||
        (step.op === 'split_node' &&
          (step.id === unwrapB.id || step.id === unwrapB.parent))
    ) &&
    bSteps.every(
      (step, i) =>
        i === 0 || (step.op === 'wrap_inline' && step.target === unwrapB.parent)
    )
  );
};

const collectRemovedStepIds = (steps: readonly V4Step[]): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    if (step.op === 'remove_node') ids.add(step.id);
  }

  return ids;
};

const classifyHistoryEditSteps = (steps: readonly V4Step[]) => {
  const insertedContainers = new Set<string>();
  const wrappedIds = new Set<string>();
  const movedIds = new Set<string>();
  let editMutatesAfterMove = false;

  for (const s of steps) {
    if (
      s.op === 'insert_node' &&
      !('offset' in s.to) &&
      typeof s.node.id === 'string' &&
      s.node.id.length > 0
    ) {
      insertedContainers.add(s.node.id);
    } else if (s.op === 'move_node') {
      movedIds.add(s.id);
      if ('id' in s.to && insertedContainers.has(s.to.id)) {
        wrappedIds.add(s.id);
      }
    } else if (
      movedIds.size > 0 &&
      !editMutatesAfterMove &&
      referencedElementIds(s).some((id) => movedIds.has(id))
    ) {
      editMutatesAfterMove = true;
    }
  }

  return {
    editCreatesWrapper: wrappedIds.size > 0,
    editMutatesAfterMove,
    editReinsertsRemoved:
      insertedContainers.size > 0 &&
      steps.some((s) => s.op === 'remove_node' && insertedContainers.has(s.id)),
    wrappedIds,
  };
};
