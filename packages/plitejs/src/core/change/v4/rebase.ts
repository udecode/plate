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
import { canonicalizeRebasedGrids } from './grid';
import { collectElementIds } from './ids';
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

      return delIsA
        ? { aPrime: shrunk, bOutcome: 'satisfied', bPrime: [], ok: true }
        : {
            aPrime: [],
            bOutcome: shrunk.length > 0 ? 'applied' : 'satisfied',
            bPrime: shrunk,
            ok: true,
          };
    }
    if (other.op === 'remove_node' && isInSubtree(doc, other.id, inlineId)) {
      return delIsA
        ? { aPrime: [del], bOutcome: 'satisfied', bPrime: [], ok: true }
        : { aPrime: [], bOutcome: 'applied', bPrime: [del], ok: true };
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
          return { aPrime: [del], bOutcome: 'satisfied', bPrime: [], ok: true };
        }

        return { ok: false, reason: 'target-deleted' };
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
  splitIsA: boolean
): V4PairTransform => {
  const splitInfo = doc.elements.get(split.id);

  if (!splitInfo) return { ok: false, reason: 'target-deleted' };

  const textBearing = isTextBearingElement(splitInfo.node);
  const splitContainer = containerKeyOfElementInfo(splitInfo);
  const splitSiblingIndex = splitInfo.index;

  const wrapResult = (
    splitPrime: readonly V4Step[],
    otherPrime: readonly V4Step[],
    otherOutcome: V4StepOutcome = 'applied'
  ): V4PairTransform =>
    splitIsA
      ? {
          aPrime: splitPrime,
          bOutcome: otherOutcome,
          bPrime: otherPrime,
          ok: true,
        }
      : {
          aPrime: otherPrime,
          bOutcome: splitPrime.length > 0 ? 'applied' : 'satisfied',
          bPrime: splitPrime,
          ok: true,
        };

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
      if (other.offset <= split.at) {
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

    return { ok: false, reason: 'inline-wrap-crossing' };
  }

  if (other.op === 'unwrap_inline' && other.id === split.id) {
    return { ok: false, reason: 'inline-wrap-crossing' };
  }

  if (other.op === 'unwrap_inline' && other.parent === split.id) {
    const inlineInfo = doc.elements.get(other.id);

    if (!inlineInfo || inlineInfo.inlineOffset === null) {
      return { ok: false, reason: 'target-deleted' };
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
    const otherSteps: V4Step[] = [other];

    if (!isEmptyPropDelta(forNewId)) {
      otherSteps.push({ ...forNewId, id: split.newId, op: 'set_props' });
    }

    return wrapResult([split], otherSteps);
  }

  if (other.op === 'insert_node') {
    // Inline insert into text-bearing split element
    if (textBearing && 'offset' in other.to && other.to.id === split.id) {
      if (other.to.offset <= split.at) {
        return wrapResult([{ ...split, at: split.at + 1 }], [other]);
      }

      return wrapResult(
        [split],
        [
          {
            ...other,
            to: { id: split.newId, offset: other.to.offset - split.at },
          },
        ]
      );
    }

    // Child insert into block-container split element
    if (
      !textBearing &&
      'id' in other.to &&
      'index' in other.to &&
      other.to.id === split.id
    ) {
      if (other.to.index <= split.at) {
        return wrapResult([{ ...split, at: split.at + 1 }], [other]);
      }

      return wrapResult(
        [split],
        [
          {
            ...other,
            to: { id: split.newId, index: other.to.index - split.at },
          },
        ]
      );
    }

    // Sibling insert in the same parent container as the split block
    if (
      !('offset' in other.to) &&
      containerKeyOfPlace(other.to) === splitContainer
    ) {
      if (other.to.index > splitSiblingIndex) {
        return wrapResult(
          [split],
          [{ ...other, to: placeWithIndex(other.to, other.to.index + 1) }]
        );
      }

      return wrapResult([split], [other]);
    }

    return wrapResult([split], [other]);
  }

  if (other.op === 'remove_node') {
    const remInfo = doc.elements.get(other.id);

    if (!remInfo) return { ok: false, reason: 'target-deleted' };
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
      return { ok: false, reason: 'move-conflict' };
    }

    const moveInfo = doc.elements.get(other.id);

    if (!moveInfo) return { ok: false, reason: 'target-deleted' };

    const fromSplit = moveInfo.parentId === split.id;
    const intoSplit = 'id' in other.to && other.to.id === split.id;

    if (fromSplit || intoSplit) {
      if (fromSplit && intoSplit) {
        return { ok: false, reason: 'move-conflict' };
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
      if (textBearing && 'offset' in other.to) {
        if (other.to.offset <= split.at) {
          return wrapResult([{ ...split, at: split.at + 1 }], [other]);
        }

        return wrapResult(
          [split],
          [
            {
              ...other,
              to: { id: split.newId, offset: other.to.offset - split.at },
            },
          ]
        );
      }
      if (!textBearing && 'index' in other.to) {
        if (other.to.index <= split.at) {
          return wrapResult([{ ...split, at: split.at + 1 }], [other]);
        }

        return wrapResult(
          [split],
          [
            {
              ...other,
              to: { id: split.newId, index: other.to.index - split.at },
            },
          ]
        );
      }

      return { ok: false, reason: 'move-conflict' };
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

      return { ok: false, reason: 'not-adjacent' };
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

      return { ok: false, reason: 'not-adjacent' };
    }
    const sourceInfo = doc.elements.get(other.source);

    if (sourceInfo && sourceInfo.parentId === split.id && !textBearing) {
      if (sourceInfo.index < split.at) {
        return wrapResult([{ ...split, at: split.at - 1 }], [other]);
      }
      if (sourceInfo.index === split.at) {
        // Target is at split.at - 1 and source is at split.at -> split separates them!
        return { ok: false, reason: 'not-adjacent' };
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

    if (sA.at <= sB.at) {
      const fixB = computeSplitPropsFixup(beforeProps, sA.props, sB.props);
      const bPrime: V4Step[] = [
        {
          at: sB.at - sA.at,
          id: sA.newId,
          newId: sB.newId,
          op: 'split_node',
          ...(fixB.props ? { props: fixB.props } : {}),
        },
        ...(fixB.unset
          ? [{ id: sB.newId, op: 'set_props' as const, unset: fixB.unset }]
          : []),
      ];

      return { aPrime: [sA], bOutcome: 'applied', bPrime, ok: true };
    }

    const fixA = computeSplitPropsFixup(beforeProps, sB.props, sA.props);
    const aPrime: V4Step[] = [
      {
        at: sA.at - sB.at,
        id: sB.newId,
        newId: sA.newId,
        op: 'split_node',
        ...(fixA.props ? { props: fixA.props } : {}),
      },
      ...(fixA.unset
        ? [{ id: sA.newId, op: 'set_props' as const, unset: fixA.unset }]
        : []),
    ];

    return { aPrime, bOutcome: 'applied', bPrime: [sB], ok: true };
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
    return { ok: false, reason: 'target-deleted' };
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
    joinIsA
      ? {
          aPrime: joinPrime,
          bOutcome: otherOutcome,
          bPrime: otherPrime,
          ok: true,
        }
      : {
          aPrime: otherPrime,
          bOutcome: joinPrime.length > 0 ? 'applied' : 'satisfied',
          bPrime: joinPrime,
          ok: true,
        };

  if (other.op === 'join_nodes') {
    if (other.target === join.target && other.source === join.source) {
      return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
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
      return { ok: false, reason: 'not-adjacent' };
    }

    return wrapResult([join], [other]);
  }

  if (other.op === 'set_props') {
    if (other.id === join.source) {
      if (isOnlyAuthoredSplitEndAdd(other)) {
        const retargeted: V4Step = { ...other, id: join.target };

        return joinIsA
          ? {
              aPrime: [join, retargeted],
              bOutcome: 'applied',
              bPrime: [retargeted],
              ok: true,
            }
          : {
              aPrime: [retargeted],
              bOutcome: 'applied',
              bPrime: [join, retargeted],
              ok: true,
            };
      }

      return { ok: false, reason: 'target-deleted' };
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

      if ('offset' in other.to) {
        return wrapResult(
          [join],
          [
            {
              ...other,
              to: { id: join.target, offset: other.to.offset + leftLen },
            },
          ]
        );
      }

      return wrapResult(
        [join],
        [
          {
            ...other,
            to: { id: join.target, index: other.to.index + leftLen },
          },
        ]
      );
    }

    if (
      !('offset' in other.to) &&
      containerKeyOfPlace(other.to) === joinContainer
    ) {
      if (other.to.index === sourceIndex) {
        if (options?.historyRejoinOnMove && !joinIsA) {
          return {
            aPrime: [other],
            bOutcome: 'applied',
            bPrime: [
              {
                id: join.source,
                op: 'move_node',
                to: placeWithIndex(other.to, sourceIndex),
              },
              join,
            ],
            ok: true,
          };
        }

        // Inserting strictly between target and source breaks adjacency!
        return { ok: false, reason: 'not-adjacent' };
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
        !joinIsA &&
        other.id === join.target &&
        !('offset' in other.to) &&
        (options?.historyRejoinOnMove === true ||
          ('id' in other.to &&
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
          return { ok: false, reason: 'not-adjacent' };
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

        return {
          aPrime: [{ ...other, to: nextOtherTo }, ...remEmpty],
          bOutcome: 'applied',
          bPrime: [
            { id: join.source, op: 'move_node', to: moveSourceTo },
            join,
            ...remEmpty,
          ],
          ok: true,
        };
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
        const backAfterTarget: V4Place =
          targetInfo.parentId === null
            ? { index: targetInfo.index + 1, root: targetInfo.root }
            : { id: targetInfo.parentId, index: targetInfo.index + 1 };

        return {
          aPrime: [],
          bOutcome: 'applied',
          bPrime: [
            { id: join.source, op: 'move_node', to: backAfterTarget },
            join,
          ],
          ok: true,
        };
      }

      return { ok: false, reason: 'not-adjacent' };
    }
    if ('id' in other.to && other.to.id === join.source) {
      const leftLen = getLeftLen();

      if ('offset' in other.to) {
        return wrapResult(
          [join],
          [
            {
              ...other,
              to: { id: join.target, offset: other.to.offset + leftLen },
            },
          ]
        );
      }

      return wrapResult(
        [join],
        [
          {
            ...other,
            to: { id: join.target, index: other.to.index + leftLen },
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
          return {
            aPrime: [other],
            bOutcome: 'applied',
            bPrime: [
              {
                id: join.source,
                op: 'move_node',
                to: placeWithIndex(other.to, sourcePosAfter),
              },
              join,
            ],
            ok: true,
          };
        }

        return { ok: false, reason: 'not-adjacent' };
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
  ): V4PairTransform =>
    remIsA
      ? {
          aPrime: remPrime,
          bOutcome: otherOutcome,
          bPrime: otherPrime,
          ok: true,
        }
      : {
          aPrime: otherPrime,
          bOutcome: remPrime.length > 0 ? 'applied' : 'satisfied',
          bPrime: remPrime,
          ok: true,
        };

  if (other.op === 'insert_text' && other.target === parentId) {
    if (other.offset > inlineOff) {
      return wrapResult([rem], [{ ...other, offset: other.offset - 1 }]);
    }

    return wrapResult([rem], [other]);
  }

  if (other.op === 'delete_text' && other.target === parentId) {
    const dEnd = other.offset + other.length;

    if (dEnd <= inlineOff) return wrapResult([rem], [other]);
    if (other.offset > inlineOff) {
      return wrapResult([rem], [{ ...other, offset: other.offset - 1 }]);
    }

    // delete_text covers the removed inline unit!
    const shrunk: V4Step[] =
      other.length > 1 ? [{ ...other, length: other.length - 1 }] : [];

    return wrapResult([], shrunk, shrunk.length > 0 ? 'applied' : 'satisfied');
  }

  if (other.op === 'format_text' && other.target === parentId) {
    if (other.length === 0) return wrapResult([rem], [other]);
    const fEnd = other.offset + other.length;

    if (fEnd <= inlineOff) return wrapResult([rem], [other]);
    if (other.offset > inlineOff) {
      return wrapResult([rem], [{ ...other, offset: other.offset - 1 }]);
    }

    const shrunk: V4Step[] =
      other.length > 1 ? [{ ...other, length: other.length - 1 }] : [];

    return wrapResult(
      [rem],
      shrunk,
      shrunk.length > 0 ? 'applied' : 'satisfied'
    );
  }

  if (other.op === 'wrap_inline' && other.target === parentId) {
    const wEnd = other.offset + other.length;

    if (wEnd <= inlineOff) return wrapResult([rem], [other]);
    if (other.offset > inlineOff) {
      return wrapResult([rem], [{ ...other, offset: other.offset - 1 }]);
    }

    return { ok: false, reason: 'inline-wrap-crossing' };
  }

  if (
    other.op === 'insert_node' &&
    'offset' in other.to &&
    other.to.id === parentId
  ) {
    if (other.to.offset > inlineOff) {
      return wrapResult(
        [rem],
        [{ ...other, to: { id: parentId, offset: other.to.offset - 1 } }]
      );
    }

    return wrapResult([rem], [other]);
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

  const aIds = new Set<string>();

  collectSubtreeIdsInto(a.node, aIds);
  if (aIds.size === 0) return false;

  return subtreeOverlapsElementIds(b.node, aIds);
};

/**
 * Complete `14 x 14` single-step pair transformer (`a` admitted before `b` on
 * exact cell document `doc`). Every pair either returns an exact TP-1
 * convergent `{ aPrime, bPrime, bOutcome }` or an explicit escalation reason.
 */
export const transformV4StepPair = (
  doc: DocSnapshotIndex,
  a: V4Step,
  b: V4Step,
  options?: V4RebaseOptions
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
      return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
    }

    return { ok: false, reason: 'root-content-diverged' };
  }

  if (
    options?.deduplicateEqualInserts &&
    a.op === 'insert_node' &&
    b.op === 'insert_node' &&
    placesEqual(a.to, b.to) &&
    nodesEqualIgnoringIds(a.node, b.node)
  ) {
    if (canonicalJsonString(a.node) === canonicalJsonString(b.node)) {
      return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
    }
    if (
      isElementNode(b.node) &&
      typeof b.node.id === 'string' &&
      b.node.id.length > 0
    ) {
      return {
        aPrime: [{ id: b.node.id, op: 'remove_node' }, a],
        bOutcome: 'satisfied',
        bPrime: [],
        ok: true,
      };
    }
  }

  if (stepsCreateCollidingElementId(a, b)) {
    return { ok: false, reason: 'move-conflict' };
  }

  // 1. Mutable record ops (patch_record)
  if (a.op === 'patch_record' || b.op === 'patch_record') {
    if (a.op !== 'patch_record' || b.op !== 'patch_record') {
      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    return transformV4RecordStepPair(doc.records, a, b);
  }

  // 2. Root lifecycle (create_root, delete_root)
  if (a.op === 'create_root' || b.op === 'create_root') {
    if (a.op === 'create_root' && b.op === 'create_root') {
      if (a.root === b.root) {
        return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    const createStep =
      a.op === 'create_root'
        ? a
        : (b as Extract<V4Step, { op: 'create_root' }>);
    const other = a.op === 'create_root' ? b : a;

    if (referencedRoots(doc, other).includes(createStep.root)) {
      return { ok: false, reason: 'root-conflict' };
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  if (a.op === 'delete_root' || b.op === 'delete_root') {
    if (a.op === 'delete_root' && b.op === 'delete_root') {
      if (a.root === b.root) {
        return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    const delIsA = a.op === 'delete_root';
    const delStep = delIsA ? a : (b as Extract<V4Step, { op: 'delete_root' }>);
    const other = delIsA ? b : a;

    if (referencedRoots(doc, other).includes(delStep.root)) {
      if (other.op === 'remove_node') {
        return delIsA
          ? { aPrime: [delStep], bOutcome: 'satisfied', bPrime: [], ok: true }
          : { aPrime: [], bOutcome: 'applied', bPrime: [delStep], ok: true };
      }

      return { ok: false, reason: 'target-deleted' };
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  // 3. remove_node vs everything
  if (a.op === 'remove_node' || b.op === 'remove_node') {
    if (a.op === 'remove_node' && b.op === 'remove_node') {
      if (a.id === b.id) {
        return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
      }
      if (isInSubtree(doc, b.id, a.id)) {
        return { aPrime: [a], bOutcome: 'satisfied', bPrime: [], ok: true };
      }
      if (isInSubtree(doc, a.id, b.id)) {
        return { aPrime: [], bOutcome: 'applied', bPrime: [b], ok: true };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    const remIsA = a.op === 'remove_node';
    const rem = remIsA ? a : (b as Extract<V4Step, { op: 'remove_node' }>);
    const other = remIsA ? b : a;
    const remInfo = doc.elements.get(rem.id);

    if (!remInfo) return { ok: false, reason: 'target-deleted' };

    // Any op referencing rem.id or its descendants -> target-deleted
    // (includes R1-R3 remove_node(p1/p2) vs join_nodes(p1, p2)!)
    for (const refId of referencedElementIds(other)) {
      if (isInSubtree(doc, refId, rem.id)) {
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
              return {
                aPrime: [],
                bOutcome: 'applied',
                bPrime: [rem],
                ok: true,
              };
            }
            if (options.historyRemovedIds?.has(other.id)) {
              return {
                aPrime: [],
                bOutcome: 'applied',
                bPrime: [{ id: other.id, op: 'remove_node' }, rem],
                ok: true,
              };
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

              return {
                aPrime: [
                  {
                    node: cloneJson(otherInfo.node),
                    op: 'insert_node',
                    to: nextTo,
                  },
                ],
                bOutcome: 'applied',
                bPrime: [rem],
                ok: true,
              };
            }
          }
          if (
            options.historyRemovedIds?.has(other.id) &&
            'id' in other.to &&
            isInSubtree(doc, other.to.id, rem.id)
          ) {
            return {
              aPrime: [{ id: other.id, op: 'remove_node' }],
              bOutcome: 'applied',
              bPrime: [rem],
              ok: true,
            };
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

          return {
            aPrime: escaped
              ? [rem, { id: other.id, op: 'remove_node' }]
              : [rem],
            bOutcome: 'satisfied',
            bPrime: [],
            ok: true,
          };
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
                cid === undefined ||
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
            const prevSib =
              remInfo.index > 0 ? siblings[remInfo.index - 1] : undefined;
            const nextSib =
              remInfo.index + 1 < siblings.length
                ? siblings[remInfo.index + 1]
                : undefined;
            const sibId = isSurvivingTextSib(prevSib)
              ? prevSib
              : isSurvivingTextSib(nextSib)
                ? nextSib
                : siblings.find(isSurvivingTextSib);

            if (sibId !== undefined) {
              const sibInfo = getDefined(doc.elements.get(sibId));
              const sibLen = elementStreamLength(sibInfo.node);
              const bPrime: V4Step[] = [];

              if (remInfo.index !== sibInfo.index + 1) {
                const afterIdx =
                  remInfo.index < sibInfo.index
                    ? sibInfo.index
                    : sibInfo.index + 1;
                const to: V4Place =
                  remInfo.parentId === null
                    ? { index: afterIdx, root: remInfo.root }
                    : { id: remInfo.parentId, index: afterIdx };

                bPrime.push({ id: rem.id, op: 'move_node', to });
              }
              bPrime.push({ op: 'join_nodes', source: rem.id, target: sibId });

              return {
                aPrime: [
                  {
                    ...(other.marks ? { marks: other.marks } : {}),
                    offset: sibLen,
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

            return { ok: false, reason: 'target-deleted' };
          }
          const insLen = other.text.length;
          const bPrime: V4Step[] = [];

          if (other.offset < baseLen) {
            bPrime.push({
              length: baseLen - other.offset,
              offset: other.offset + insLen,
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
          const remPlace: V4Place =
            remInfo.parentId === null
              ? { index: remInfo.index, root: remInfo.root }
              : { id: remInfo.parentId, index: remInfo.index };
          const revivedNode: JsonElementNode = {
            ...nodeProps(remInfo.node),
            children: [{ ...other.marks, text: other.text }],
            id: rem.id,
            type: remInfo.node.type,
          };

          return {
            aPrime: [{ node: revivedNode, op: 'insert_node', to: remPlace }],
            bOutcome: bPrime.length > 0 ? 'applied' : 'satisfied',
            bPrime,
            ok: true,
          };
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
          return { aPrime: [], bOutcome: 'applied', bPrime: [rem], ok: true };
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
            return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
          }
          if (remIsA && isTextBearingElement(remInfo.node)) {
            const targetInfo = doc.elements.get(other.target);

            if (targetInfo && isTextBearingElement(targetInfo.node)) {
              const remLen = elementStreamLength(remInfo.node);
              const targetLen = elementStreamLength(targetInfo.node);

              return {
                aPrime: [
                  {
                    length: remLen,
                    offset: targetLen,
                    op: 'delete_text',
                    target: other.target,
                  },
                ],
                bOutcome: 'satisfied',
                bPrime: [],
                ok: true,
              };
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
          return {
            aPrime: [rem],
            bOutcome: 'applied',
            bPrime: [{ id: other.source, op: 'remove_node' }],
            ok: true,
          };
        }
        if (
          options?.dropBOnTargetDeleted &&
          remIsA &&
          other.op !== 'remove_node' &&
          isFilterableReplayStep(other) &&
          (other.op !== 'unwrap_inline' ||
            isInSubtree(doc, other.parent, rem.id))
        ) {
          return { aPrime: [rem], bOutcome: 'satisfied', bPrime: [], ok: true };
        }

        return { ok: false, reason: 'target-deleted' };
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
      return transformSplitWithOther(other, rem, doc, !remIsA);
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

        return remIsA
          ? { aPrime: [rem], bOutcome: 'applied', bPrime: [shifted], ok: true }
          : { aPrime: [shifted], bOutcome: 'applied', bPrime: [rem], ok: true };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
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
        const shifted: V4Step = {
          ...other,
          to: placeWithIndex(other.to, nextIdx),
        };

        return remIsA
          ? { aPrime: [rem], bOutcome: 'applied', bPrime: [shifted], ok: true }
          : { aPrime: [shifted], bOutcome: 'applied', bPrime: [rem], ok: true };
      }
      if (
        'offset' in other.to &&
        remInfo.parentTextBearing &&
        remInfo.parentId === other.to.id &&
        remInfo.inlineOffset !== null &&
        other.to.offset > remInfo.inlineOffset
      ) {
        const shifted: V4Step = {
          ...other,
          to: { id: other.to.id, offset: other.to.offset - 1 },
        };

        return remIsA
          ? { aPrime: [rem], bOutcome: 'applied', bPrime: [shifted], ok: true }
          : { aPrime: [shifted], bOutcome: 'applied', bPrime: [rem], ok: true };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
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
    return transformSplitWithOther(a, b, doc, true);
  }
  if (b.op === 'split_node') {
    return transformSplitWithOther(b, a, doc, false);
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
        return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    const unwrapIsA = a.op === 'unwrap_inline';
    const unwrap = unwrapIsA
      ? a
      : (b as Extract<V4Step, { op: 'unwrap_inline' }>);
    const other = unwrapIsA ? b : a;
    const inlineInfo = doc.elements.get(unwrap.id);

    if (!inlineInfo || inlineInfo.inlineOffset === null) {
      return { ok: false, reason: 'target-deleted' };
    }

    const inlineOff = inlineInfo.inlineOffset;
    const innerLen = elementStreamLength(inlineInfo.node);

    // Ops targeting the unwrapped inline itself
    if (other.op === 'set_props' && other.id === unwrap.id) {
      return { ok: false, reason: 'target-deleted' };
    }
    if (other.op === 'move_node' && other.id === unwrap.id) {
      return { ok: false, reason: 'target-deleted' };
    }
    if (
      (other.op === 'insert_text' ||
        other.op === 'delete_text' ||
        other.op === 'format_text' ||
        other.op === 'wrap_inline') &&
      other.target === unwrap.id
    ) {
      if (other.op === 'format_text' && other.length === 0) {
        return { ok: false, reason: 'inline-wrap-crossing' };
      }

      const lifted: V4Step = {
        ...other,
        offset: inlineOff + other.offset,
        target: unwrap.parent,
      };

      return unwrapIsA
        ? { aPrime: [unwrap], bOutcome: 'applied', bPrime: [lifted], ok: true }
        : { aPrime: [lifted], bOutcome: 'applied', bPrime: [unwrap], ok: true };
    }
    if (
      other.op === 'insert_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.id
    ) {
      const lifted: V4Step = {
        ...other,
        to: { id: unwrap.parent, offset: inlineOff + other.to.offset },
      };

      return unwrapIsA
        ? { aPrime: [unwrap], bOutcome: 'applied', bPrime: [lifted], ok: true }
        : { aPrime: [lifted], bOutcome: 'applied', bPrime: [unwrap], ok: true };
    }
    if (
      other.op === 'move_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.id
    ) {
      return { ok: false, reason: 'inline-wrap-crossing' };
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
        const shifted: V4Step = {
          ...other,
          offset: other.offset + (innerLen - 1),
        };

        return unwrapIsA
          ? {
              aPrime: [unwrap],
              bOutcome: 'applied',
              bPrime: [shifted],
              ok: true,
            }
          : {
              aPrime: [shifted],
              bOutcome: 'applied',
              bPrime: [unwrap],
              ok: true,
            };
      }
      if (inlineOff >= wEnd) {
        return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
      }

      if (
        options?.splitOverlappingInlineWrap &&
        typeof other.node.id === 'string' &&
        other.node.id.length > 0
      ) {
        const grownWrap: V4Step = {
          ...other,
          length: other.length + (innerLen - 1),
        };
        const innerUnwrap: V4Step = {
          ...unwrap,
          parent: other.node.id,
        };

        return unwrapIsA
          ? {
              aPrime: [innerUnwrap],
              bOutcome: 'applied',
              bPrime: [grownWrap],
              ok: true,
            }
          : {
              aPrime: [grownWrap],
              bOutcome: 'applied',
              bPrime: [innerUnwrap],
              ok: true,
            };
      }

      return { ok: false, reason: 'inline-wrap-crossing' };
    }
    if (
      other.op === 'insert_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.parent
    ) {
      if (other.to.offset > inlineOff) {
        const shifted: V4Step = {
          ...other,
          to: {
            id: unwrap.parent,
            offset: other.to.offset + (innerLen - 1),
          },
        };

        return unwrapIsA
          ? {
              aPrime: [unwrap],
              bOutcome: 'applied',
              bPrime: [shifted],
              ok: true,
            }
          : {
              aPrime: [shifted],
              bOutcome: 'applied',
              bPrime: [unwrap],
              ok: true,
            };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }
    if (
      other.op === 'move_node' &&
      'offset' in other.to &&
      other.to.id === unwrap.parent
    ) {
      return { ok: false, reason: 'inline-wrap-crossing' };
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  // 8. wrap_inline vs everything remaining
  if (a.op === 'wrap_inline' || b.op === 'wrap_inline') {
    if (a.op === 'wrap_inline' && b.op === 'wrap_inline') {
      if (a.target !== b.target) {
        return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
      }

      const aEnd = a.offset + a.length;
      const bEnd = b.offset + b.length;

      if (
        aEnd <= b.offset &&
        !(a.length === 0 && b.length === 0 && a.offset === b.offset)
      ) {
        return {
          aPrime: [a],
          bOutcome: 'applied',
          bPrime: [{ ...b, offset: b.offset + (1 - a.length) }],
          ok: true,
        };
      }
      if (
        bEnd <= a.offset &&
        !(a.length === 0 && b.length === 0 && a.offset === b.offset)
      ) {
        return {
          aPrime: [{ ...a, offset: a.offset + (1 - b.length) }],
          bOutcome: 'applied',
          bPrime: [b],
          ok: true,
        };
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
            return {
              aPrime: [{ id: bId, op: 'unwrap_inline', parent: a.target }, a],
              bOutcome: 'satisfied',
              bPrime: [],
              ok: true,
            };
          }
          if (
            b.offset <= a.offset &&
            aEnd <= bEnd &&
            canContain &&
            canContain(b.node, a.node)
          ) {
            return {
              aPrime: [{ ...a, offset: a.offset - b.offset, target: bId }],
              bOutcome: 'applied',
              bPrime: [{ ...b, length: b.length - (a.length - 1) }],
              ok: true,
            };
          }
          if (
            a.offset <= b.offset &&
            bEnd <= aEnd &&
            canContain &&
            canContain(a.node, b.node)
          ) {
            return {
              aPrime: [{ ...a, length: a.length - (b.length - 1) }],
              bOutcome: 'applied',
              bPrime: [{ ...b, offset: b.offset - a.offset, target: aId }],
              ok: true,
            };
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

          if (hasRight) {
            const rightLen = aEnd - bEnd;
            let rightNode: JsonElementNode = a.node;

            if (hasLeft) {
              let splitProps: JsonRecord | null = null;

              if (pieceProps) {
                const targetInfo = doc.elements.get(a.target);

                if (targetInfo) {
                  const targetPath: number[] = [];
                  let cursor: ElementInfo | undefined = targetInfo;

                  while (cursor) {
                    targetPath.push(cursor.index);
                    cursor =
                      cursor.parentId !== null
                        ? doc.elements.get(cursor.parentId)
                        : undefined;
                  }
                  targetPath.reverse();
                  const rootNodes = doc.roots.get(targetInfo.root) ?? [];

                  splitProps = pieceProps(
                    a.node,
                    targetPath,
                    targetInfo.root,
                    rootNodes
                  );
                }
              }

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

            aPrime.push({
              length: rightLen,
              node: rightNode,
              offset: b.offset + 1,
              op: 'wrap_inline',
              target: a.target,
            });
            bPrime.push({
              length: rightLen,
              node: rightNode,
              offset: bEnd,
              op: 'wrap_inline',
              target: a.target,
            });
          }

          bPrime.push(b);

          if (hasLeft) {
            const leftLen = b.offset - a.offset;

            aPrime.push({
              length: leftLen,
              node: a.node,
              offset: a.offset,
              op: 'wrap_inline',
              target: a.target,
            });
            bPrime.push({
              length: leftLen,
              node: a.node,
              offset: a.offset,
              op: 'wrap_inline',
              target: a.target,
            });
          }

          return { aPrime, bOutcome: 'applied', bPrime, ok: true };
        }
      }

      return { ok: false, reason: 'inline-wrap-crossing' };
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
        return { ok: false, reason: 'inline-wrap-crossing' };
      }
      if (other.to.offset <= wStart) {
        const nextWrap: V4Step = { ...wrap, offset: wStart + 1 };

        return wrapIsA
          ? {
              aPrime: [nextWrap],
              bOutcome: 'applied',
              bPrime: [other],
              ok: true,
            }
          : {
              aPrime: [other],
              bOutcome: 'applied',
              bPrime: [nextWrap],
              ok: true,
            };
      }
      if (other.to.offset >= wEnd) {
        const nextIns: V4Step = {
          ...other,
          to: { id: wrap.target, offset: other.to.offset + (1 - wrap.length) },
        };

        return wrapIsA
          ? { aPrime: [wrap], bOutcome: 'applied', bPrime: [nextIns], ok: true }
          : {
              aPrime: [nextIns],
              bOutcome: 'applied',
              bPrime: [wrap],
              ok: true,
            };
      }

      return { ok: false, reason: 'inline-wrap-crossing' };
    }
    if (
      other.op === 'move_node' &&
      (('offset' in other.to && other.to.id === wrap.target) ||
        doc.elements.get(other.id)?.parentId === wrap.target)
    ) {
      return { ok: false, reason: 'inline-wrap-crossing' };
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  // 9. set_props vs remaining (insert_text, delete_text, format_text, insert_node, move_node, set_props)
  if (a.op === 'set_props' || b.op === 'set_props') {
    if (a.op === 'set_props' && b.op === 'set_props') {
      return { ...transformSetPropsPair(a, b), ok: true };
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  // 10. 1D text ops vs 1D text ops
  if (isTextStep(a) && isTextStep(b)) {
    if (a.target !== b.target) {
      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    if (
      options?.keepEqualEdits &&
      options.insertTieBreak === undefined &&
      a.op === 'insert_text' &&
      b.op === 'insert_text' &&
      a.offset === b.offset &&
      a.offset > 0
    ) {
      const targetInfo = doc.elements.get(a.target);

      if (targetInfo && isTextBearingElement(targetInfo.node)) {
        const leftUnit = toV4TextStream(targetInfo.node.children).units[
          a.offset - 1
        ];

        if (leftUnit?.kind === 'char') {
          const aMatchesLeft = jsonEqual(leftUnit.marks, a.marks ?? {});
          const bMatchesLeft = jsonEqual(leftUnit.marks, b.marks ?? {});

          if (bMatchesLeft && !aMatchesLeft) {
            return transformSameTargetTextPair(a, b, {
              ...options,
              insertTieBreak: 'b',
            });
          }
        }
      }
    }

    return transformSameTargetTextPair(a, b, options);
  }

  // 11. move_node vs remaining (move_node, insert_node, text ops)
  if (a.op === 'move_node' || b.op === 'move_node') {
    if (a.op === 'move_node' && b.op === 'move_node') {
      if (a.id === b.id) {
        if (placesEqual(a.to, b.to)) {
          return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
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
          return { aPrime: [], bOutcome: 'applied', bPrime: [b], ok: true };
        }

        if (
          info?.parentId !== null &&
          info?.parentId !== undefined &&
          options?.historyRemovedIds?.has(info.parentId) &&
          !('offset' in a.to) &&
          !('offset' in b.to)
        ) {
          return { aPrime: [a], bOutcome: 'satisfied', bPrime: [], ok: true };
        }

        return { ok: false, reason: 'move-conflict' };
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
        return { ok: false, reason: 'cycle' };
      }

      const infoA = doc.elements.get(a.id);
      const infoB = doc.elements.get(b.id);

      if (!infoA || !infoB) return { ok: false, reason: 'target-deleted' };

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
          return { ok: false, reason: 'move-conflict' };
        }

        return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
      }

      const destA = containerKeyOfPlace(a.to);
      const destB = containerKeyOfPlace(b.to);
      const childrenDestA = containerChildIds(doc, destA);
      const childrenDestB = containerChildIds(doc, destB);
      const kA = countRemainingBefore(childrenDestA, a.id, a.to.index, b.id);
      const kB = countRemainingBefore(childrenDestB, b.id, b.to.index, a.id);

      if (destA === destB) {
        if (kA <= kB) {
          return {
            aPrime: [{ ...a, to: placeWithIndex(a.to, kA) }],
            bOutcome: 'applied',
            bPrime: [{ ...b, to: placeWithIndex(b.to, kB + 1) }],
            ok: true,
          };
        }

        return {
          aPrime: [{ ...a, to: placeWithIndex(a.to, kA + 1) }],
          bOutcome: 'applied',
          bPrime: [{ ...b, to: placeWithIndex(b.to, kB) }],
          ok: true,
        };
      }

      return {
        aPrime: [{ ...a, to: placeWithIndex(a.to, kA) }],
        bOutcome: 'applied',
        bPrime: [{ ...b, to: placeWithIndex(b.to, kB) }],
        ok: true,
      };
    }

    const moveIsA = a.op === 'move_node';
    const move = moveIsA ? a : (b as Extract<V4Step, { op: 'move_node' }>);
    const other = moveIsA ? b : a;
    const moveInfo = doc.elements.get(move.id);

    if (!moveInfo) return { ok: false, reason: 'target-deleted' };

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
          return { ok: false, reason: 'move-conflict' };
        }

        return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
      }

      const oldC = containerKeyOfElementInfo(moveInfo);
      const destC = containerKeyOfPlace(move.to);
      const insC = containerKeyOfPlace(other.to);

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
        } else if (insIdxAfterRem <= move.to.index) {
          nextMoveIdx += 1;
        } else {
          nextInsIdx += 1;
        }
      }

      const nextMove: V4Step = {
        ...move,
        to: placeWithIndex(move.to, nextMoveIdx),
      };
      const nextIns: V4Step = {
        ...other,
        to: placeWithIndex(other.to, nextInsIdx),
      };

      return moveIsA
        ? {
            aPrime: [nextMove],
            bOutcome: 'applied',
            bPrime: [nextIns],
            ok: true,
          }
        : {
            aPrime: [nextIns],
            bOutcome: 'applied',
            bPrime: [nextMove],
            ok: true,
          };
    }

    // move_node vs 1D text step
    if (isTextStep(other)) {
      const touchesMovedTextParent =
        (moveInfo.parentTextBearing && moveInfo.parentId === other.target) ||
        ('offset' in move.to && move.to.id === other.target);

      if (touchesMovedTextParent) {
        return { ok: false, reason: 'move-conflict' };
      }

      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  // 12. insert_node vs remaining (insert_node, text ops)
  if (a.op === 'insert_node' && b.op === 'insert_node') {
    if (containerKeyOfPlace(a.to) !== containerKeyOfPlace(b.to)) {
      return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
    }

    const posA = 'offset' in a.to ? a.to.offset : a.to.index;
    const posB = 'offset' in b.to ? b.to.offset : b.to.index;

    if (posA <= posB) {
      return {
        aPrime: [a],
        bOutcome: 'applied',
        bPrime: [{ ...b, to: placeWithIndex(b.to, posB + 1) }],
        ok: true,
      };
    }

    return {
      aPrime: [{ ...a, to: placeWithIndex(a.to, posA + 1) }],
      bOutcome: 'applied',
      bPrime: [b],
      ok: true,
    };
  }

  if (a.op === 'insert_node' && isTextStep(b)) {
    if ('offset' in a.to && a.to.id === b.target) {
      return transformInlineInsertWithText(
        a as Extract<V4Step, { op: 'insert_node' }> & {
          to: Readonly<{ id: string; offset: number }>;
        },
        b,
        true
      );
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  if (isTextStep(a) && b.op === 'insert_node') {
    if ('offset' in b.to && b.to.id === a.target) {
      return transformInlineInsertWithText(
        b as Extract<V4Step, { op: 'insert_node' }> & {
          to: Readonly<{ id: string; offset: number }>;
        },
        a,
        false
      );
    }

    return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
  }

  return { aPrime: [a], bOutcome: 'applied', bPrime: [b], ok: true };
};

export type V4RebaseNoAfterResult =
  | Readonly<{
      aPrime: readonly V4Step[];
      bOutcomes: readonly V4StepOutcome[];
      bPrime: readonly V4Step[];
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
    const ids = new Set<string>();

    collectSubtreeIdsInto(step.node, ids);
    for (const id of ids) {
      if (idMap.has(id)) {
        throw new Error(
          `Cannot insert v4 node with existing live element id "${id}".`
        );
      }
    }
    return;
  }
  if (step.op === 'split_node') {
    if (step.newId.length > 0 && idMap.has(step.newId)) {
      throw new Error(
        `Cannot split v4 node with existing live id "${step.newId}".`
      );
    }
    return;
  }
  if (step.op === 'wrap_inline') {
    const wrapperId =
      typeof step.node.id === 'string' && step.node.id.length > 0
        ? step.node.id
        : null;

    if (wrapperId !== null && idMap.has(wrapperId)) {
      throw new Error(
        `Cannot wrap_inline with existing live element id "${wrapperId}".`
      );
    }
  }
};

const transformStateStepArrays = (
  state: MutableV4State,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: V4RebaseOptions
):
  | Readonly<{
      aPrime: readonly V4Step[];
      bPrime: readonly V4Step[];
      hadSatisfied: boolean;
      ok: true;
    }>
  | Readonly<{ ok: false; reason: V4EscalationReason }> => {
  if (bSteps.length === 0) {
    return { aPrime: aSteps, bPrime: [], hadSatisfied: false, ok: true };
  }
  if (aSteps.length === 0) {
    return { aPrime: [], bPrime: bSteps, hadSatisfied: false, ok: true };
  }

  let curA: readonly V4Step[] = aSteps;
  const bPrime: V4Step[] = [];
  let hadSatisfied = false;

  for (let bi = 0; bi < bSteps.length; bi += 1) {
    const bStep = getDefined(bSteps[bi]);
    const isLastB = bi === bSteps.length - 1;

    if (isLastB) {
      assertCreatedIdsAvailable(state.idMap, bStep);
    }

    const colState = isLastB ? state : cloneMutableV4State(state);
    const colDoc = docViewFromMutableState(colState);
    let curB: readonly V4Step[] = [bStep];
    const nextA: V4Step[] = [];

    for (let ai = 0; ai < curA.length; ai += 1) {
      const aStep = getDefined(curA[ai]);
      const isLastA = ai === curA.length - 1;

      if (curB.length === 0) {
        if (hasElementCreatingStepFrom(curA, ai)) {
          if (isLastA) {
            assertCreatedIdsAvailable(colState.idMap, aStep);
          } else {
            applyV4StepToState(colState, aStep);
          }
        } else {
          assertV4Step(aStep);
        }
        nextA.push(aStep);
        continue;
      }

      if (isLastA) {
        assertCreatedIdsAvailable(colState.idMap, aStep);
      }

      if (curB.length === 1) {
        const pairRes = transformV4StepPair(
          colDoc,
          aStep,
          getDefined(curB[0]),
          options
        );

        if (!pairRes.ok) return pairRes;
        if (pairRes.bOutcome === 'satisfied') hadSatisfied = true;
        nextA.push(...pairRes.aPrime);
        curB = pairRes.bPrime;
      } else {
        const subState = isLastA ? colState : cloneMutableV4State(colState);
        const nested = transformStateStepArrays(
          subState,
          [aStep],
          curB,
          options
        );

        if (!nested.ok) return nested;
        if (nested.hadSatisfied) hadSatisfied = true;
        nextA.push(...nested.aPrime);
        curB = nested.bPrime;
      }

      if (
        !isLastA &&
        (curB.length > 0 || hasElementCreatingStepFrom(curA, ai + 1))
      ) {
        applyV4StepToState(colState, aStep);
      }
    }

    if (!isLastB) {
      applyV4StepToState(state, bStep);
    }
    curA = nextA;
    bPrime.push(...curB);
  }

  return { aPrime: curA, bPrime, hadSatisfied, ok: true };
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

const rebaseDocFreeArrays = (
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: V4RebaseOptions
): Readonly<{
  aPrime: readonly V4Step[];
  bOutcomes: readonly V4StepOutcome[];
  bPrime: readonly V4Step[];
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
  if (aSteps.length === 1 && bSteps.length === 1) {
    const res = transformDocFreePair(
      getDefined(aSteps[0]),
      getDefined(bSteps[0]),
      options
    );

    if (!res) return null;

    return {
      aPrime: res.aPrime,
      bOutcomes: [res.bOutcome],
      bPrime: res.bPrime,
    };
  }

  let curA: readonly V4Step[] = aSteps;
  const bPrime: V4Step[] = [];
  const bOutcomes: V4StepOutcome[] = [];

  for (const bStep of bSteps) {
    let curB: readonly V4Step[] = [bStep];
    let hadSatisfied = false;
    const nextA: V4Step[] = [];

    for (const aStep of curA) {
      if (curB.length === 0) {
        nextA.push(aStep);
        continue;
      }
      const res =
        curB.length === 1
          ? (() => {
              const single = transformDocFreePair(
                aStep,
                getDefined(curB[0]),
                options
              );

              return single
                ? {
                    aPrime: single.aPrime,
                    bOutcomes: [single.bOutcome],
                    bPrime: single.bPrime,
                  }
                : null;
            })()
          : rebaseDocFreeArrays([aStep], curB, options);

      if (!res) return null;
      if (res.bOutcomes.includes('satisfied')) hadSatisfied = true;
      nextA.push(...res.aPrime);
      curB = res.bPrime;
    }

    curA = nextA;
    bPrime.push(...curB);
    bOutcomes.push(
      curB.length > 0 ? 'applied' : hadSatisfied ? 'satisfied' : 'applied'
    );
  }

  return { aPrime: curA, bOutcomes, bPrime };
};

/**
 * Pure O(|a| * |b|) diamond rebase for in-place text/prop steps that never
 * inspect document structure, avoiding full-root indexing on large roots.
 *
 * @internal
 */
export const rebaseDocFreeV4Steps = (
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options?: V4RebaseOptions
): Readonly<{
  aPrime: readonly V4Step[];
  bOutcomes: readonly V4StepOutcome[];
  bPrime: readonly V4Step[];
}> | null => {
  if (options?.keepEqualEdits) return null;
  if (!aSteps.every(isDocFreeStep) || !bSteps.every(isDocFreeStep)) {
    return null;
  }

  return rebaseDocFreeArrays(aSteps, bSteps, options);
};

const isRecordStep = (
  step: V4Step
): step is Extract<V4Step, { op: 'patch_record' }> =>
  step.op === 'patch_record';

const transformRecordStepArrays = (
  records: RecordStore,
  aSteps: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>>,
  bSteps: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>>
): Readonly<{
  aPrime: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>>;
  bPrime: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>>;
  hadSatisfied: boolean;
}> => {
  if (bSteps.length === 0) {
    return { aPrime: aSteps, bPrime: [], hadSatisfied: false };
  }
  if (aSteps.length === 0) {
    return { aPrime: [], bPrime: bSteps, hadSatisfied: false };
  }

  let rowRecords = records;
  let curA: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>> = aSteps;
  const bPrime: Array<Extract<V4Step, { op: 'patch_record' }>> = [];
  let hadSatisfied = false;

  for (let bi = 0; bi < bSteps.length; bi += 1) {
    const bStep = getDefined(bSteps[bi]);
    const isLastB = bi === bSteps.length - 1;
    let colRecords = rowRecords;
    let curB: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>> = [bStep];
    const nextA: Array<Extract<V4Step, { op: 'patch_record' }>> = [];

    for (let ai = 0; ai < curA.length; ai += 1) {
      const aStep = getDefined(curA[ai]);
      const isLastA = ai === curA.length - 1;

      if (curB.length === 0) {
        nextA.push(aStep);
        continue;
      }

      if (curB.length === 1) {
        const pair = transformV4RecordStepPair(
          colRecords,
          aStep,
          getDefined(curB[0])
        );

        if (pair.bOutcome === 'satisfied') hadSatisfied = true;
        nextA.push(...pair.aPrime);
        curB = pair.bPrime;
      } else {
        const nested = transformRecordStepArrays(colRecords, [aStep], curB);

        if (nested.hadSatisfied) hadSatisfied = true;
        nextA.push(...nested.aPrime);
        curB = nested.bPrime;
      }

      if (!isLastA && curB.length > 0) {
        colRecords = applyV4RecordStep(colRecords, aStep);
      }
    }

    if (!isLastB) {
      rowRecords = applyV4RecordStep(rowRecords, bStep);
    }
    curA = nextA;
    bPrime.push(...curB);
  }

  return { aPrime: curA, bPrime, hadSatisfied };
};

/**
 * Pure O(|a| * |b|) RecordStore-threaded diamond rebase for `patch_record`-only
 * batches, avoiding full-document tree cloning and ID indexing.
 */
const rebaseRecordOnlyV4Steps = (
  base: JsonEditorValue,
  aSteps: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>>,
  bSteps: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>>,
  skipAfter: boolean
): V4RebaseNoAfterResult | V4RebaseResult => {
  for (const step of aSteps) assertV4Step(step);
  for (const step of bSteps) assertV4Step(step);

  let rowRecords = getValueRecords(base);
  let curA: ReadonlyArray<Extract<V4Step, { op: 'patch_record' }>> = aSteps;
  const bPrime: Array<Extract<V4Step, { op: 'patch_record' }>> = [];
  const bOutcomes: V4StepOutcome[] = [];

  for (let bi = 0; bi < bSteps.length; bi += 1) {
    const bStep = getDefined(bSteps[bi]);
    const isLastB = bi === bSteps.length - 1;
    const res = transformRecordStepArrays(rowRecords, curA, [bStep]);

    bPrime.push(...res.bPrime);
    bOutcomes.push(
      res.bPrime.length > 0
        ? 'applied'
        : res.hadSatisfied
          ? 'satisfied'
          : 'applied'
    );
    curA = res.aPrime;
    if (!isLastB) {
      rowRecords = applyV4RecordStep(rowRecords, bStep);
    }
  }

  if (skipAfter) {
    return {
      aPrime: curA,
      bOutcomes,
      bPrime,
      ok: true,
    };
  }

  const afterA = applyV4Steps(base, aSteps);
  const after = applyV4Steps(afterA, bPrime);

  return {
    aPrime: curA,
    after,
    bOutcomes,
    bPrime,
    ok: true,
  };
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

const collectSubtreeIdsInto = (node: JsonNode, out: Set<string>) => {
  if (!isElementNode(node)) return;
  if (typeof node.id === 'string' && node.id.length > 0) out.add(node.id);
  for (const child of node.children) collectSubtreeIdsInto(child, out);
};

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
      const plan = plans.get(step.to.root);

      if (!plan) return null;
      let runIdx = -1;

      if (plan.gapIds.length === 0) {
        runIdx = 0;
      } else {
        for (let i = 0; i < plan.runs.length; i += 1) {
          const run = getDefined(plan.runs[i]);

          if (step.to.index >= run.start && step.to.index <= run.end) {
            runIdx = i;
            break;
          }
        }
        if (runIdx === -1) {
          const last = plan.runs.at(-1);

          if (
            last &&
            last.end === plan.rootSize &&
            step.to.index >= last.start
          ) {
            runIdx = plan.runs.length - 1;
          }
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
      const plan = plans.get(step.to.root);

      if (plan && plan.gapIds.length > 0) {
        needsGapSimulation = true;
        break;
      }
    }
  }
  if (!hasRootTarget) return steps;

  if (!needsGapSimulation) {
    let changed = false;
    const out = steps.map((step) => {
      if (
        (step.op === 'insert_node' || step.op === 'move_node') &&
        'root' in step.to
      ) {
        const plan = plans.get(step.to.root);
        const offset = plan ? getDefined(plan.hiddenBeforeRuns[0]) : 0;

        if (offset !== 0) {
          changed = true;

          return {
            ...step,
            to: { ...step.to, index: step.to.index + offset },
          };
        }
      }

      return step;
    });

    return changed ? out : steps;
  }

  const state = scopedStartFactory();
  const out: V4Step[] = [];

  for (const step of steps) {
    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to
    ) {
      const plan = plans.get(step.to.root);

      if (plan) {
        if (plan.gapIds.length === 0) {
          const offset = getDefined(plan.hiddenBeforeRuns[0]);

          out.push(
            offset !== 0
              ? { ...step, to: { ...step.to, index: step.to.index + offset } }
              : step
          );
        } else {
          const rootList = mutableStateRootChildren(state, step.to.root) ?? [];
          let pos = 0;
          let gapsBefore = 0;

          for (const node of rootList) {
            if (
              step.op === 'move_node' &&
              isElementNode(node) &&
              node.id === step.id
            ) {
              continue;
            }
            if (pos >= step.to.index) break;
            if (isElementNode(node) && node.type === '\0v4-gap') {
              gapsBefore += 1;
            }
            pos += 1;
          }
          const offset = getDefined(plan.hiddenBeforeRuns[gapsBefore]);

          out.push({
            ...step,
            to: { ...step.to, index: step.to.index + offset },
          });
        }
      } else {
        out.push(step);
      }
    } else {
      out.push(step);
    }
    applyV4StepToState(state, step);
  }

  return out;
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

  const scanSteps = (steps: readonly V4Step[], side: 'a' | 'b') => {
    const createdIds = new Set<string>();

    for (const step of steps) {
      if (step.op === 'create_root' || step.op === 'delete_root') return false;
      if (step.op === 'remove_node' || step.op === 'join_nodes') {
        remCount += 1;
        if (side === 'b' && step.op === 'remove_node' && bRemovedIds) {
          bRemovedIds.add(step.id);
        }
      } else if (step.op === 'insert_node' || step.op === 'split_node') {
        insCount += 1;
      } else if (step.op === 'move_node') {
        remCount += 1;
        insCount += 1;
      } else if (
        side === 'a' &&
        step.op === 'insert_text' &&
        aInsertTextTargets
      ) {
        aInsertTextTargets.add(step.target);
      }
      if (step.op === 'insert_node') {
        collectSubtreeIdsInto(step.node, createdIds);
        collectSubtreeIdsInto(step.node, allCreatedIds);
        if ('root' in step.to) {
          let list = rootTargets.get(step.to.root);

          if (!list) {
            list = [];
            rootTargets.set(step.to.root, list);
          }
          list.push(step.to.index);
        } else if (!createdIds.has(step.to.id)) {
          referencedIds.add(step.to.id);
        }
        continue;
      }
      if (step.op === 'split_node') {
        if (!createdIds.has(step.id)) referencedIds.add(step.id);
        if (step.newId.length > 0) {
          createdIds.add(step.newId);
          allCreatedIds.add(step.newId);
        }
        continue;
      }
      if (step.op === 'wrap_inline') {
        if (!createdIds.has(step.target)) referencedIds.add(step.target);
        const wrapperId = stepCreatedElementId(step);

        if (wrapperId !== null) {
          createdIds.add(wrapperId);
          allCreatedIds.add(wrapperId);
        }
        continue;
      }
      if (step.op === 'move_node') {
        if (!createdIds.has(step.id)) referencedIds.add(step.id);
        if ('root' in step.to) {
          let list = rootTargets.get(step.to.root);

          if (!list) {
            list = [];
            rootTargets.set(step.to.root, list);
          }
          list.push(step.to.index);
        } else if (!createdIds.has(step.to.id)) {
          referencedIds.add(step.to.id);
        }
        continue;
      }
      for (const id of referencedElementIds(step)) {
        if (!createdIds.has(id)) referencedIds.add(id);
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
      const isSurvivingSibAt = (idx: number, remIdx: number): boolean => {
        if (idx < 0 || idx >= rootSize || idx === remIdx) return false;
        const cand = childAt(idx);

        if (!cand || !isElementNode(cand) || !isTextBearingElement(cand)) {
          return false;
        }
        if (
          typeof cand.id === 'string' &&
          (bRemovedIds?.has(cand.id) ||
            options?.historyRemovedIds?.has(cand.id))
        ) {
          return false;
        }

        return true;
      };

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
        let sibIdx = -1;

        if (isSurvivingSibAt(remIdx - 1, remIdx)) {
          sibIdx = remIdx - 1;
        } else if (isSurvivingSibAt(remIdx + 1, remIdx)) {
          sibIdx = remIdx + 1;
        } else {
          for (let i = 0; i < rootSize; i += 1) {
            if (isSurvivingSibAt(i, remIdx)) {
              sibIdx = i;
              break;
            }
          }
        }
        if (sibIdx !== -1) {
          intervals.push({ end: sibIdx + 1, start: sibIdx });
        }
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
    if (cursor < fullChildren.length) {
      out.push(...fullChildren.slice(cursor));
    }

    return out;
  };

  let nextMain: readonly JsonNode[] | undefined;
  const mainPlan = plans.get('main');

  if (mainPlan) {
    const spliced = spliceRoot(base.children, scopedAfter.children, mainPlan);

    if (!spliced) return null;
    nextMain = spliced;
  }

  let nextRoots: Record<string, readonly JsonNode[]> | undefined;

  for (const [root, plan] of plans) {
    if (root === 'main') continue;
    const baseRoot = readNamedRootChildren(base.roots, root) ?? [];
    const scopedRoot = readNamedRootChildren(scopedAfter.roots, root) ?? [];
    const spliced = spliceRoot(baseRoot, scopedRoot, plan);

    if (!spliced) return null;
    nextRoots ??= base.roots
      ? (copyRoots({}, base.roots) as Record<string, readonly JsonNode[]>)
      : {};
    nextRoots[root] = spliced;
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
  const cached = COLD_BASE_ID_LOOKUP.get(base);

  if (cached) return cached;

  const map = new Map<string, CachedBaseLocation>();
  const walk = (root: string, nodes: readonly JsonNode[], prefix: number[]) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];

      if (!node || !isElementNode(node)) continue;
      const path = [...prefix, i];
      const id =
        typeof node.id === 'string' && node.id.length > 0 ? node.id : null;

      if (id) map.set(id, { path, root });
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

  const fn = (id: string) => map.get(id) ?? null;

  COLD_BASE_ID_LOOKUP.set(base, fn);
  return fn;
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
    let delTargets: Set<string> | null = null;

    for (const step of deletes) {
      if (step.op !== 'delete_text') continue;
      delTargets ??= new Set();
      delTargets.add(step.target);
    }
    if (!delTargets) return false;

    const peerTargets = new Set<string>();

    for (const step of peer) {
      for (const id of referencedElementIds(step)) {
        if (!delTargets.has(id) || delTargets.size > 1) {
          peerTargets.add(id);
        }
      }
    }
    if (peerTargets.size === 0) return false;

    lookup ??= lookupForDocFreeCheck(base);

    // Only nested peer targets (path.length > 1) can be inline descendants of a
    // delete_text target; top-level blocks (path.length === 1) never can.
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
        if (delId === id) continue;
        if (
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

  if (aSteps.length === 0) {
    if (skipAfter) {
      validateSingleSideSteps(base, bSteps);
      return {
        aPrime: [],
        bOutcomes: bSteps.map(() => 'applied' as const),
        bPrime: bSteps,
        ok: true,
      };
    }

    return {
      aPrime: [],
      after: applyV4Steps(base, bSteps),
      bOutcomes: bSteps.map(() => 'applied' as const),
      bPrime: bSteps,
      ok: true,
    };
  }
  if (bSteps.length === 0) {
    if (skipAfter) {
      validateSingleSideSteps(base, aSteps);
      return {
        aPrime: aSteps,
        bOutcomes: [],
        bPrime: [],
        ok: true,
      };
    }

    return {
      aPrime: aSteps,
      after: applyV4Steps(base, aSteps),
      bOutcomes: [],
      bPrime: [],
      ok: true,
    };
  }

  if (aSteps.every(isRecordStep) && bSteps.every(isRecordStep)) {
    return rebaseRecordOnlyV4Steps(base, aSteps, bSteps, skipAfter);
  }

  if (
    skipAfter &&
    !options?.gridSpec &&
    !options?.keepEqualEdits &&
    canUseDocFreeFastPath(base, aSteps, bSteps)
  ) {
    for (const step of aSteps) assertV4Step(step);
    for (const step of bSteps) assertV4Step(step);

    const docFree = rebaseDocFreeV4Steps(aSteps, bSteps, options);

    if (docFree) {
      return {
        aPrime: docFree.aPrime,
        bOutcomes: docFree.bOutcomes,
        bPrime: docFree.bPrime,
        ok: true,
      };
    }
  }

  const scoped = tryScopeBaseForV4Rebase(base, aSteps, bSteps, options);
  const workBase = scoped ? scoped.scopedBase : base;
  const workA = scoped ? scoped.aSteps : aSteps;
  const workB = scoped ? scoped.bSteps : bSteps;

  let curA: readonly V4Step[] = workA;
  const bPrime: V4Step[] = [];
  const bOutcomes: V4StepOutcome[] = [];
  const rowState = createMutableV4State(workBase);
  const needsAfterB = Boolean(options?.gridSpec);

  countCoreWork('v4RebaseIndexedNodes', rowState.idMap.size);

  for (let bi = 0; bi < workB.length; bi += 1) {
    const bStep = getDefined(workB[bi]);
    const isLastB = bi === workB.length - 1;
    const colState =
      !isLastB || needsAfterB ? cloneMutableV4State(rowState) : rowState;
    const res = transformStateStepArrays(colState, curA, [bStep], options);

    if (!res.ok) return res;
    bPrime.push(...res.bPrime);
    bOutcomes.push(
      res.bPrime.length > 0
        ? 'applied'
        : res.hadSatisfied
          ? 'satisfied'
          : 'applied'
    );
    curA = res.aPrime;
    if (!isLastB || needsAfterB) {
      applyV4StepToState(rowState, bStep);
    }
  }

  let finalA: readonly V4Step[] = curA;
  let finalB: readonly V4Step[] = bPrime;
  let workAfter: JsonEditorValue = workBase;

  if (options?.gridSpec) {
    const afterA = applyV4Steps(workBase, workA);
    const merged = applyV4Steps(afterA, bPrime);
    const canonical = canonicalizeRebasedGrids({
      aPrime: curA,
      aSteps: workA,
      afterA,
      afterB: finalizeMutableV4State(rowState, workBase),
      base: workBase,
      bPrime,
      bSteps: workB,
      gridSpec: options.gridSpec,
      merged,
    });

    if (!canonical.ok) return canonical;
    finalA = canonical.aPrime;
    finalB = canonical.bPrime;
    workAfter = canonical.after;
  } else if (!skipAfter) {
    const afterA = applyV4Steps(workBase, workA);

    workAfter = applyV4Steps(afterA, bPrime);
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

  if (skipAfter) {
    return {
      aPrime: finalA,
      bOutcomes,
      bPrime: finalB,
      ok: true,
    };
  }

  return {
    aPrime: finalA,
    after: workAfter,
    bOutcomes,
    bPrime: finalB,
    ok: true,
  };
}

export type ValidateReplayChildren = (
  children: readonly JsonNode[],
  root: string,
  ancestors: readonly JsonNode[]
) => boolean;

type ReplayCanContain = (parent: JsonNode, child: JsonNode) => boolean;

type ReplayPieceProps = (
  element: JsonNode,
  parent: readonly number[],
  root: string,
  nodes: readonly JsonNode[]
) => JsonRecord;

export type V4ReplayRebaseOptions = Readonly<{
  anchor?: boolean;
  aStepsAuthoritative?: boolean;
  canContain?: ReplayCanContain;
  hasIdInDoc?: (id: string) => boolean;
  isSetValued?: DocumentSetPropertyResolver;
  pieceProps?: ReplayPieceProps;
  validateChildren?: ValidateReplayChildren;
}>;

export type V4ReplayRebaseResult =
  | Readonly<{ kind: 'drop-all' }>
  | Readonly<{
      aPrime: readonly V4Step[];
      bPrime: readonly V4Step[];
      kind: 'steps';
    }>;

export type V4HistoryStepResolveInput = Readonly<{
  base: JsonEditorValue;
  canRemoveEmptyParent: boolean;
  deduplicateEqualRestores?: boolean;
  editAfter: JsonEditorValue;
  editDocSteps: readonly V4Step[];
  editRegSteps: readonly V4RecordStep[];
  exact: boolean;
  isSetValued: DocumentSetPropertyResolver;
  stepAfter: JsonEditorValue;
  stepDocSteps: readonly V4Step[];
  stepRegSteps: readonly V4RecordStep[];
}>;

export type V4HistoryStepResolveResult = Readonly<{
  nextEditSteps: readonly V4Step[];
  nextStepSteps: readonly V4Step[];
}>;

export const hasV4ReplayCandidateSteps = (
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[]
): boolean => {
  let aRemove = false;
  let aJoin = false;
  let aInsert = false;
  let aMove = false;
  let aInline = false;
  let aUnwrap = false;
  let aFollowUp = false;
  let aInsertTargets: Set<string> | null = null;

  for (const step of aSteps) {
    if (step.op === 'remove_node') aRemove = true;
    else if (step.op === 'join_nodes') aJoin = true;
    else if (step.op === 'insert_node') {
      aInsert = true;
      if ('offset' in step.to) aInline = true;
      else if ('id' in step.to) {
        aInsertTargets ??= new Set<string>();
        aInsertTargets.add(step.to.id);
      }
    } else if (step.op === 'move_node') aMove = true;
    else if (step.op === 'wrap_inline') aInline = true;
    else if (step.op === 'unwrap_inline') aUnwrap = true;
    else if (
      step.op === 'insert_text' ||
      step.op === 'delete_text' ||
      step.op === 'format_text' ||
      step.op === 'set_props' ||
      step.op === 'split_node'
    ) {
      aFollowUp = true;
    }
  }

  for (const step of bSteps) {
    if (aRemove) return true;
    if (
      step.op === 'remove_node' &&
      (aJoin || (aMove && aInsertTargets?.has(step.id) === true))
    ) {
      return true;
    }
    if (step.op === 'join_nodes' && aInsert && aMove) return true;
    if (
      (step.op === 'wrap_inline' ||
        (step.op === 'insert_node' && 'offset' in step.to)) &&
      aInline
    ) {
      return true;
    }
    if (step.op === 'unwrap_inline' && (aUnwrap || aInline || aFollowUp)) {
      return true;
    }
  }

  return (
    bSteps.some((s) => s.op === 'join_nodes') &&
    bSteps.some((s) => s.op === 'move_node') &&
    (aInsert || aRemove)
  );
};

const isFilterableReplayStep = (step: V4Step): boolean =>
  step.op !== 'join_nodes' &&
  step.op !== 'move_node' &&
  step.op !== 'split_node';

const collectStepChangedContainers = (
  stateBeforeStep: MutableV4State,
  step: V4Step,
  changedContainers: Set<string>,
  changedRoots: Set<string>
): void => {
  const markParentOf = (id: string) => {
    const loc = stateBeforeStep.idMap.get(id);

    if (!loc) return;
    if (loc.parentId !== null) changedContainers.add(loc.parentId);
    else changedRoots.add(loc.root);
  };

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
      if ('id' in step.to) changedContainers.add(step.to.id);
      else changedRoots.add(step.to.root);
      return;
    }
    case 'insert_node': {
      if ('id' in step.to) changedContainers.add(step.to.id);
      else changedRoots.add(step.to.root);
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
  options: V4ReplayRebaseOptions,
  changedRoots?: ReadonlySet<string>,
  fullBase?: JsonEditorValue,
  scopedPlan?: ScopedRebasePlan | null
): boolean => {
  const { canContain, validateChildren } = options;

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
          rootChildren = scopedChildren.filter(
            (n) => !(isElementNode(n) && n.type === '\0v4-gap')
          );
        }
      }
      if (!validateChildren(rootChildren, root, [])) return false;
    }
  }

  for (const id of changedContainerIds) {
    const loc = state.idMap.get(id);

    if (!loc) continue;
    const { node } = loc;

    if (node.type === '\0v4-gap') continue;
    if (canContain) {
      for (const child of node.children) {
        if (!canContain(node, child)) return false;
      }
    }
    if (validateChildren) {
      const parentAncestors: JsonNode[] = [];
      let cur = loc.parent;

      while (cur !== null) {
        parentAncestors.push(cur);
        const curId = typeof cur.id === 'string' ? cur.id : null;
        const parentLoc = curId ? state.idMap.get(curId) : undefined;

        cur = parentLoc ? parentLoc.parent : null;
      }
      if (!validateChildren([node], loc.root, parentAncestors)) return false;
    }
  }

  return true;
};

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
  let joinIndex = -1;

  for (let i = 0; i < steps.length; i += 1) {
    if (getDefined(steps[i]).op === 'join_nodes') {
      if (joinIndex !== -1) return false;
      joinIndex = i;
    }
  }
  if (joinIndex === -1) return false;
  const joinStep = getDefined(steps[joinIndex]);

  if (joinStep.op !== 'join_nodes') return false;

  const prev = joinIndex > 0 ? getDefined(steps[joinIndex - 1]) : null;
  const hasExistingMove = Boolean(
    prev &&
    prev.op === 'move_node' &&
    (prev.id === joinStep.source || prev.id === joinStep.target) &&
    'id' in prev.to
  );

  if (hasExistingMove && !allowExistingMove) return false;

  const moveStart = hasExistingMove ? joinIndex - 1 : joinIndex;

  for (let i = 0; i < moveStart; i += 1) {
    const { op } = getDefined(steps[i]);

    if (op !== 'delete_text' && op !== 'format_text' && op !== 'set_props') {
      return false;
    }
  }
  for (let i = joinIndex + 1; i < steps.length; i += 1) {
    const { op } = getDefined(steps[i]);

    if (
      op !== 'set_props' &&
      op !== 'delete_text' &&
      op !== 'format_text' &&
      op !== 'remove_node'
    ) {
      return false;
    }
  }

  return true;
};

const tryRebaseJoinWrapperSpecialCases = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options: V4ReplayRebaseOptions,
  scopedPlan?: ScopedRebasePlan | null
): V4ReplayRebaseResult | null => {
  if (!isCleanJoinBatchForWrap(bSteps)) return null;

  const joinStep = bSteps.find(
    (step): step is Extract<V4Step, { op: 'join_nodes' }> =>
      step.op === 'join_nodes'
  );

  if (!joinStep) return null;

  const scoped =
    scopedPlan !== undefined
      ? scopedPlan
      : tryScopeBaseForV4Rebase(base, aSteps, bSteps);
  const workBase = scoped ? scoped.scopedBase : base;
  const workA = scoped ? scoped.aSteps : aSteps;
  const workB = scoped ? scoped.bSteps : bSteps;
  const state = createMutableV4State(workBase);
  const targetLoc = state.idMap.get(joinStep.target);
  const sourceLoc = state.idMap.get(joinStep.source);

  if (!targetLoc || !sourceLoc) return null;

  // Case 1: peer removed target (or an ancestor of target) while b is a
  // previously wrapped split-undo join batch (has a leading move_node).
  if (
    workA.some((step) => step.op === 'remove_node') &&
    workB.some((step) => step.op === 'move_node' && step.id === joinStep.source)
  ) {
    const afterA = createMutableV4State(workBase);

    try {
      for (const step of workA) applyV4StepToState(afterA, step);
    } catch {
      return null;
    }
    if (!afterA.idMap.has(joinStep.target)) {
      const onlyJoinAndCleanup = workB.every(
        (step) =>
          step.op === 'join_nodes' ||
          (step.op === 'move_node' && step.id === joinStep.source) ||
          (step.op === 'remove_node' &&
            sourceLoc.parentId !== null &&
            step.id === sourceLoc.parentId)
      );

      if (onlyJoinAndCleanup) return { kind: 'drop-all' };
    }
  }

  // Case 2: peer wrapped source (and possibly later siblings) in a new wrapper
  // container (e.g. a min-2 container or a second quote wrapper).
  const firstInsert = workA.find(
    (step): step is Extract<V4Step, { op: 'insert_node' }> =>
      step.op === 'insert_node' &&
      !('offset' in step.to) &&
      typeof step.node.id === 'string' &&
      step.node.id.length > 0
  );

  if (!firstInsert || typeof firstInsert.node.id !== 'string') return null;
  const wrapperId = firstInsert.node.id;
  const sourceMoveInA = workA.find(
    (step): step is Extract<V4Step, { op: 'move_node' }> =>
      step.op === 'move_node' &&
      step.id === joinStep.source &&
      'id' in step.to &&
      step.to.id === wrapperId
  );

  if (!sourceMoveInA) return null;

  const checkAndReturn = (
    aPrime: readonly V4Step[],
    bPrime: readonly V4Step[],
    validateIds: readonly string[],
    verifyConvergence: boolean
  ): V4ReplayRebaseResult | null => {
    try {
      const viaA = createMutableV4State(workBase);

      for (const step of workA) applyV4StepToState(viaA, step);
      const changedContainers = new Set<string>(validateIds);
      const changedRoots = new Set<string>();

      for (const step of bPrime) {
        collectStepChangedContainers(
          viaA,
          step,
          changedContainers,
          changedRoots
        );
        applyV4StepToState(viaA, step);
      }
      if (verifyConvergence) {
        const viaB = createMutableV4State(workBase);

        for (const step of workB) applyV4StepToState(viaB, step);
        for (const step of aPrime) applyV4StepToState(viaB, step);
        if (
          !docsConverge(
            finalizeMutableV4State(viaA, workBase),
            finalizeMutableV4State(viaB, workBase)
          )
        ) {
          return null;
        }
      }
      if (
        !validateReplayContainers(
          viaA,
          changedContainers,
          options,
          changedRoots,
          base,
          scoped
        )
      ) {
        return null;
      }

      const finalA = scoped
        ? unmapScopedStepsAfter(aPrime, workBase, workB, scoped.plans)
        : aPrime;
      const finalB = scoped
        ? unmapScopedStepsAfter(bPrime, workBase, workA, scoped.plans)
        : bPrime;

      return {
        aPrime: finalA,
        bPrime: finalB,
        kind: 'steps',
      };
    } catch {
      return null;
    }
  };

  // Subcase 2a: b already moves source into target's parent (two quotes);
  // moving source out empties wrapperId, so prune wrapperId on bPrime.
  if (
    workB.length === 2 &&
    workB[0]?.op === 'move_node' &&
    workB[0].id === joinStep.source &&
    workB[1]?.op === 'join_nodes' &&
    workA.length === 2 &&
    workA[0] === firstInsert &&
    firstInsert.node.children.length === 0 &&
    workA[1] === sourceMoveInA
  ) {
    return checkAndReturn(
      [],
      [...workB, { id: wrapperId, op: 'remove_node' }],
      [joinStep.target],
      true
    );
  }

  // Subcase 2b: bare join_nodes where peer wrapped source (and later siblings)
  // in wrapperId; move target into wrapperId[0] and join so min-N stays valid.
  if (
    workB.length === 1 &&
    workB[0]?.op === 'join_nodes' &&
    targetLoc.parentId === sourceLoc.parentId &&
    sourceLoc.index === targetLoc.index + 1 &&
    workA.every(
      (step) =>
        step === firstInsert ||
        (step.op === 'move_node' && 'id' in step.to && step.to.id === wrapperId)
    )
  ) {
    const aPrime: V4Step[] = workA.map((step) => {
      if (step === firstInsert && !('offset' in step.to)) {
        return {
          ...step,
          to: placeWithIndex(
            step.to,
            step.to.index > targetLoc.index ? step.to.index - 1 : step.to.index
          ),
        };
      }

      return step === sourceMoveInA ? { ...step, id: joinStep.target } : step;
    });

    return checkAndReturn(
      aPrime,
      [
        {
          id: joinStep.target,
          op: 'move_node',
          to: { id: wrapperId, index: 0 },
        },
        joinStep,
      ],
      [wrapperId, joinStep.target],
      true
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
    (candidateId.startsWith(prefix) &&
      /^[0-9]+$/.test(candidateId.slice(prefix.length)))
  );
};

const tryRebaseSharedInlineFollowUp = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  options: V4ReplayRebaseOptions,
  scopedPlan?: ScopedRebasePlan | null
): V4ReplayRebaseResult | null => {
  if (bSteps.length < 2 || bSteps[0]?.op !== 'unwrap_inline') return null;

  const unwrapB = bSteps[0];

  // Case A: peer unwraps the same inline whose split remnants bSteps re-wraps
  // (optionally followed by additional peer edits in the same batch).
  if (
    aSteps[0]?.op === 'unwrap_inline' &&
    aSteps[0].id === unwrapB.id &&
    aSteps[0].parent === unwrapB.parent
  ) {
    const scoped =
      scopedPlan !== undefined
        ? scopedPlan
        : tryScopeBaseForV4Rebase(base, aSteps, bSteps);
    const workBase = scoped ? scoped.scopedBase : base;
    const workA = scoped ? scoped.aSteps : aSteps;
    const workB = scoped ? scoped.bSteps : bSteps;
    const remnantIds: string[] = [];
    const survivingB: V4Step[] = [];

    for (let i = 1; i < workB.length; i += 1) {
      const step = getDefined(workB[i]);

      if (
        step.op === 'wrap_inline' &&
        step.target === unwrapB.parent &&
        isOwnedByInlineSplit(step.node.id, unwrapB.id)
      ) {
        remnantIds.push(step.node.id);
      } else {
        survivingB.push(step);
      }
    }
    if (remnantIds.length === 0) return null;

    const unwrapRemnants: V4Step[] = remnantIds.map((id) => ({
      id,
      op: 'unwrap_inline',
      parent: unwrapB.parent,
    }));
    const restA = workA.slice(1);

    try {
      const afterUnwrap = applyV4Steps(workBase, [getDefined(workA[0])]);
      let finalB: readonly V4Step[] = survivingB;
      let aPrimeRest: readonly V4Step[] = [];

      if (restA.length > 0) {
        const rebasedRest = rebaseV4Changes(afterUnwrap, restA, survivingB, {
          computeAfter: false,
          insertTieBreak: 'b',
          splitOverlappingInlineWrap: {
            canContain: options.canContain,
            hasIdInDoc: options.hasIdInDoc,
            pieceProps: options.pieceProps,
          },
        });

        if (!rebasedRest.ok) return null;
        finalB = rebasedRest.bPrime;
        aPrimeRest = rebasedRest.aPrime;
      }

      const aPrime: V4Step[] = [...unwrapRemnants, ...aPrimeRest];
      const viaA = applyV4Steps(applyV4Steps(workBase, workA), finalB);
      const viaB = applyV4Steps(applyV4Steps(workBase, workB), aPrime);

      if (!docsConverge(viaA, viaB)) return null;
      if (finalB.length === 0) return { kind: 'drop-all' };

      const restoredA = scoped
        ? unmapScopedStepsAfter(aPrime, workBase, workB, scoped.plans)
        : aPrime;
      const restoredB = scoped
        ? unmapScopedStepsAfter(finalB, workBase, workA, scoped.plans)
        : finalB;

      return { aPrime: restoredA, bPrime: restoredB, kind: 'steps' };
    } catch {
      return null;
    }
  }

  // Case B: peer updates props (e.g. link URL) on the inline whose split
  // remnants bSteps unwraps and re-wraps; propagate props to every remnant.
  if (
    aSteps.length === 1 &&
    aSteps[0]?.op === 'set_props' &&
    aSteps[0].id === unwrapB.id
  ) {
    const scoped =
      scopedPlan !== undefined
        ? scopedPlan
        : tryScopeBaseForV4Rebase(base, aSteps, bSteps);
    const workBase = scoped ? scoped.scopedBase : base;
    const workA = scoped ? scoped.aSteps : aSteps;
    const workB = scoped ? scoped.bSteps : bSteps;
    const propStep = aSteps[0];
    const remnantIds: string[] = [];
    const remnantSet = new Set<string>();
    const aPrimeByRemnant = new Map<
      string,
      Extract<V4Step, { op: 'set_props' }> | null
    >();
    const nextB: V4Step[] = [];

    for (let i = 0; i < workB.length; i += 1) {
      const step = getDefined(workB[i]);

      if (
        i > 0 &&
        step.op === 'wrap_inline' &&
        step.target === unwrapB.parent &&
        isOwnedByInlineSplit(step.node.id, unwrapB.id)
      ) {
        const remId = step.node.id;

        remnantIds.push(remId);
        remnantSet.add(remId);
        aPrimeByRemnant.set(remId, { ...propStep, id: remId });
        const updatedProps = applyPropDeltaToRecord(
          nodeProps(step.node),
          propStep
        );

        nextB.push({
          ...step,
          node: {
            ...updatedProps,
            children: step.node.children,
            id: remId,
            type: step.node.type,
          },
        });
        continue;
      }
      if (i > 0 && step.op === 'set_props' && remnantSet.has(step.id)) {
        const pending = aPrimeByRemnant.get(step.id);

        if (pending) {
          const transformed = transformSetPropsPair(pending, step);
          const nextAProp = transformed.aPrime[0];

          aPrimeByRemnant.set(
            step.id,
            nextAProp && nextAProp.op === 'set_props' ? nextAProp : null
          );
          nextB.push(...transformed.bPrime);
        } else {
          nextB.push(step);
        }
        continue;
      }
      if (
        i > 0 &&
        (step.op === 'remove_node' ||
          step.op === 'unwrap_inline' ||
          step.op === 'split_node' ||
          step.op === 'join_nodes')
      ) {
        for (const refId of referencedElementIds(step)) {
          if (remnantSet.has(refId)) return null;
        }
      }
      nextB.push(step);
    }

    if (remnantIds.length === 0) return null;

    const aPrime: V4Step[] = [];

    for (const id of remnantIds) {
      const prop = aPrimeByRemnant.get(id);

      if (prop) aPrime.push(prop);
    }

    try {
      const viaA = applyV4Steps(applyV4Steps(workBase, workA), nextB);
      const viaB = applyV4Steps(applyV4Steps(workBase, workB), aPrime);

      if (!docsConverge(viaA, viaB)) return null;
    } catch {
      return null;
    }

    const restoredA = scoped
      ? unmapScopedStepsAfter(aPrime, workBase, workB, scoped.plans)
      : aPrime;
    const restoredB = scoped
      ? unmapScopedStepsAfter(nextB, workBase, workA, scoped.plans)
      : nextB;

    return {
      aPrime: restoredA,
      bPrime: restoredB,
      kind: 'steps',
    };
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

const tryScopeReplayPrefix = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  touchedRoots: ReadonlySet<string>
): JsonEditorValue | null => {
  const needed = new Set<string>();
  const created = new Set<string>();

  for (const step of [...aSteps, ...bSteps]) {
    if (
      step.op === 'create_root' ||
      step.op === 'delete_root' ||
      ((step.op === 'insert_node' || step.op === 'move_node') &&
        'root' in step.to)
    ) {
      return null;
    }
    if (step.op === 'insert_node') {
      collectElementIds([step.node], created);
    } else if (step.op === 'split_node' || step.op === 'wrap_inline') {
      const createdId = stepCreatedElementId(step);

      if (createdId) created.add(createdId);
    }
    for (const id of referencedElementIds(step)) {
      if (!created.has(id)) needed.add(id);
    }
  }
  if (needed.size === 0) return null;

  const found = new Set<string>();
  const scopedRoots: Record<string, JsonNode[]> = {};
  let scopedMain: JsonNode[] = [];

  for (const root of touchedRoots) {
    const list =
      root === 'main' ? base.children : readNamedRootChildren(base.roots, root);

    if (!list) continue;
    const kept: JsonNode[] = [];

    for (let i = 0; i < list.length && found.size < needed.size; i += 1) {
      const child = getDefined(list[i]);
      let matched = false;

      for (const id of collectElementIds([child])) {
        if (needed.has(id)) {
          found.add(id);
          matched = true;
        }
      }
      if (matched) kept.push(child);
    }
    if (root === 'main') scopedMain = kept;
    else if (kept.length > 0) scopedRoots[root] = kept;
  }

  if (found.size < needed.size) return null;

  return {
    children: scopedMain,
    ...(Object.keys(scopedRoots).length > 0 ? { roots: scopedRoots } : {}),
  };
};

export const rebaseV4ForReplay = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[],
  touchedRoots: ReadonlySet<string>,
  options: V4ReplayRebaseOptions = {}
): V4ReplayRebaseResult | null => {
  if (touchedRoots.size === 0) return null;
  if (!hasV4ReplayCandidateSteps(aSteps, bSteps)) return null;

  const scopedPlan = tryScopeBaseForV4Rebase(base, aSteps, bSteps);
  const sharedInline = tryRebaseSharedInlineFollowUp(
    base,
    aSteps,
    bSteps,
    options,
    scopedPlan
  );

  if (sharedInline) return sharedInline;

  const joinSpecial = tryRebaseJoinWrapperSpecialCases(
    base,
    aSteps,
    bSteps,
    options,
    scopedPlan
  );

  if (joinSpecial) return joinSpecial;

  const allowDropB = options.aStepsAuthoritative === true;

  let rejoinMoveTargetContainers: Set<string> | undefined;

  if (isCleanJoinBatchForWrap(bSteps, false)) {
    for (const step of aSteps) {
      if (
        step.op === 'insert_node' &&
        !('offset' in step.to) &&
        typeof step.node.id === 'string' &&
        step.node.id.length > 0
      ) {
        rejoinMoveTargetContainers ??= new Set<string>();
        rejoinMoveTargetContainers.add(step.node.id);
      }
    }
  }

  const workBase =
    scopedPlan?.scopedBase ??
    tryScopeReplayPrefix(base, aSteps, bSteps, touchedRoots) ??
    base;
  const workA = scopedPlan ? scopedPlan.aSteps : aSteps;
  const workB = scopedPlan ? scopedPlan.bSteps : bSteps;
  const needsValidation = Boolean(
    options.canContain || options.validateChildren
  );
  const { editCreatesWrapper, editMutatesAfterMove } =
    classifyHistoryEditSteps(workA);
  const bRemovedIds = collectRemovedStepIds(workB);
  const aRefillsRemovedContainer =
    options.anchor === true &&
    !editCreatesWrapper &&
    !editMutatesAfterMove &&
    bRemovedIds.size > 0 &&
    !workA.some((step) => step.op === 'remove_node') &&
    workA.some(
      (step) =>
        step.op === 'insert_node' &&
        'id' in step.to &&
        !('offset' in step.to) &&
        bRemovedIds.has(step.to.id)
    );
  const rebaseOpts: V4RebaseOptions = {
    computeAfter: false,
    ...(options.anchor ? { deduplicateEqualInserts: true } : {}),
    ...(allowDropB ? { dropBOnTargetDeleted: true } : {}),
    ...(aRefillsRemovedContainer
      ? {
          historyRemovedIds: bRemovedIds,
          historyRemoveOverMove: true,
          satisfyEmptyJoinRemove: true,
        }
      : {}),
    insertTieBreak: 'b',
    ...(rejoinMoveTargetContainers ? { rejoinMoveTargetContainers } : {}),
    splitOverlappingInlineWrap: {
      canContain: options.canContain,
      hasIdInDoc: options.hasIdInDoc,
      pieceProps: options.pieceProps,
    },
  };
  let rebased: V4RebaseNoAfterResult;

  try {
    rebased = rebaseV4Changes(workBase, workA, workB, rebaseOpts);
  } catch {
    return null;
  }

  if (!rebased.ok) {
    if (isDropAllInlineRewriteAfterPeerSplitOrRemove(aSteps, bSteps)) {
      return { kind: 'drop-all' };
    }

    return null;
  }
  if (rebased.bPrime.length === 0) return { kind: 'drop-all' };

  if (needsValidation) {
    try {
      const checkState = createMutableV4State(workBase);

      for (const step of workA) applyV4StepToState(checkState, step);
      const changedContainers = new Set<string>();
      const changedRoots = new Set<string>();

      for (const step of rebased.bPrime) {
        collectStepChangedContainers(
          checkState,
          step,
          changedContainers,
          changedRoots
        );
        applyV4StepToState(checkState, step);
      }
      if (
        (changedContainers.size > 0 || changedRoots.size > 0) &&
        !validateReplayContainers(
          checkState,
          changedContainers,
          options,
          changedRoots,
          base,
          scopedPlan
        )
      ) {
        return null;
      }
    } catch {
      return null;
    }
  }

  let finalA = rebased.aPrime;
  let finalB = rebased.bPrime;

  if (scopedPlan) {
    finalA = unmapScopedStepsAfter(finalA, workBase, workB, scopedPlan.plans);
    finalB = unmapScopedStepsAfter(finalB, workBase, workA, scopedPlan.plans);
  }

  return {
    aPrime: finalA,
    bPrime: finalB,
    kind: 'steps',
  };
};

const collectRemovedStepIds = (steps: readonly V4Step[]): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    if (step.op === 'remove_node') ids.add(step.id);
  }

  return ids;
};

const classifyHistoryEditSteps = (
  steps: readonly V4Step[]
): Readonly<{
  editCreatesWrapper: boolean;
  editMutatesAfterMove: boolean;
  editReinsertsRemoved: boolean;
}> => {
  const insertedContainers = new Set<string>();

  for (const step of steps) {
    if (
      step.op === 'insert_node' &&
      !('offset' in step.to) &&
      typeof step.node.id === 'string' &&
      step.node.id.length > 0
    ) {
      insertedContainers.add(step.node.id);
    }
  }
  const editCreatesWrapper =
    insertedContainers.size > 0 &&
    steps.some(
      (step) =>
        step.op === 'move_node' &&
        'id' in step.to &&
        insertedContainers.has(step.to.id)
    );
  const editReinsertsRemoved =
    insertedContainers.size > 0 &&
    steps.some(
      (step) => step.op === 'remove_node' && insertedContainers.has(step.id)
    );
  const movedIds = new Set<string>();
  let editMutatesAfterMove = false;

  for (const step of steps) {
    if (step.op === 'move_node') {
      movedIds.add(step.id);
    } else if (movedIds.size > 0) {
      for (const refId of referencedElementIds(step)) {
        if (movedIds.has(refId)) {
          editMutatesAfterMove = true;
          break;
        }
      }
    }
    if (editMutatesAfterMove) break;
  }

  return { editCreatesWrapper, editMutatesAfterMove, editReinsertsRemoved };
};

const wrapsAcrossPeerSplit = (
  editDocSteps: readonly V4Step[],
  stepDocSteps: readonly V4Step[]
): boolean => {
  const splitIds = new Set<string>();

  for (const step of editDocSteps) {
    if (step.op === 'split_node') splitIds.add(step.id);
  }
  if (splitIds.size === 0) return false;

  const insertedWrappers = new Set<string>();

  for (const step of stepDocSteps) {
    if (
      step.op === 'insert_node' &&
      'id' in step.to &&
      splitIds.has(step.to.id) &&
      typeof step.node.id === 'string'
    ) {
      insertedWrappers.add(step.node.id);
    }
  }
  if (insertedWrappers.size === 0) return false;

  let movedIntoWrapper = 0;

  for (const step of stepDocSteps) {
    if (
      step.op === 'move_node' &&
      'id' in step.to &&
      insertedWrappers.has(step.to.id)
    ) {
      movedIntoWrapper += 1;
    }
  }

  return movedIntoWrapper >= 2;
};

const tryRelocatedTextDeleteRebase = (
  base: JsonEditorValue,
  editDocSteps: readonly V4Step[],
  stepDocSteps: readonly V4Step[],
  editAfter: JsonEditorValue,
  stepAfter: JsonEditorValue
): Readonly<{
  editDoc: readonly V4Step[];
  stepDoc: readonly V4Step[];
}> | null => {
  let targetDel: Extract<V4Step, { op: 'delete_text' }> | null = null;

  for (const s of stepDocSteps) {
    if (s.op === 'delete_text') {
      if (targetDel !== null) return null;
      targetDel = s;
    } else if (s.op !== 'format_text') {
      return null;
    }
  }
  if (!targetDel) return null;
  for (const s of stepDocSteps) {
    if (
      s.op === 'format_text' &&
      (s.target !== targetDel.target ||
        s.offset < targetDel.offset ||
        s.offset + s.length > targetDel.offset + targetDel.length)
    ) {
      return null;
    }
  }
  const delIdx = editDocSteps.findIndex(
    (s) =>
      s.op === 'delete_text' &&
      s.target === targetDel.target &&
      s.offset === targetDel.offset &&
      s.length === targetDel.length
  );

  if (delIdx === -1) return null;

  const scoped = tryScopeBaseForV4Rebase(base, editDocSteps, stepDocSteps);
  const baseState = createMutableV4State(scoped ? scoped.scopedBase : base);
  const baseHost = baseState.idMap.get(targetDel.target)?.node;

  if (!baseHost || !isTextBearingElement(baseHost)) return null;

  const units = toV4TextStream(baseHost.children).units.slice(
    targetDel.offset,
    targetDel.offset + targetDel.length
  );

  if (
    units.length !== targetDel.length ||
    units.some((u) => u.kind !== 'char')
  ) {
    return null;
  }

  const firstMarks = units[0]?.kind === 'char' ? units[0].marks : {};

  if (
    !units.every((u) => u.kind === 'char' && jsonEqual(u.marks, firstMarks))
  ) {
    return null;
  }

  const deletedText = units
    .map((u) => (u.kind === 'char' ? u.ch : ''))
    .join('');

  let insIdx = editDocSteps.findIndex(
    (s, i) =>
      i !== delIdx &&
      s.op === 'insert_text' &&
      s.text === deletedText &&
      jsonEqual(s.marks ?? {}, firstMarks) &&
      (s.target !== targetDel.target || s.offset !== targetDel.offset)
  );
  let companionFmtIdx = -1;

  if (insIdx === -1) {
    for (let i = 0; i < editDocSteps.length; i += 1) {
      if (i === delIdx) continue;
      const s = editDocSteps[i];

      if (
        s?.op !== 'insert_text' ||
        s.text !== deletedText ||
        (s.target === targetDel.target && s.offset === targetDel.offset)
      ) {
        continue;
      }
      const nextStep = editDocSteps[i + 1];

      if (
        nextStep?.op === 'format_text' &&
        nextStep.target === s.target &&
        nextStep.offset === s.offset &&
        nextStep.length === s.text.length &&
        jsonEqual({ ...s.marks, ...nextStep.set }, firstMarks)
      ) {
        insIdx = i;
        companionFmtIdx = i + 1;
        break;
      }
    }
  }

  if (insIdx === -1) return null;

  const insStep = editDocSteps[insIdx];

  if (insStep?.op !== 'insert_text') return null;

  const destTarget = insStep.target;
  let destOffset = insStep.offset;

  for (
    let i = Math.max(insIdx, companionFmtIdx) + 1;
    i < editDocSteps.length;
    i += 1
  ) {
    const later = editDocSteps[i];

    if (!later) continue;
    if (later.op === 'insert_text' && later.target === destTarget) {
      if (later.offset <= destOffset) destOffset += later.text.length;
    } else if (later.op === 'delete_text' && later.target === destTarget) {
      if (later.offset + later.length <= destOffset) {
        destOffset -= later.length;
      } else if (later.offset < destOffset + targetDel.length) {
        return null;
      }
    } else if (
      later.op === 'split_node' ||
      later.op === 'join_nodes' ||
      later.op === 'remove_node'
    ) {
      return null;
    }
  }

  const nextStepDoc: readonly V4Step[] = [
    {
      length: targetDel.length,
      offset: destOffset,
      op: 'delete_text',
      target: destTarget,
    },
  ];
  const nextEditDoc = editDocSteps.filter(
    (_, i) => i !== delIdx && i !== insIdx && i !== companionFmtIdx
  );

  try {
    const viaEdit = applyV4Steps(editAfter, nextStepDoc);
    const viaStep = applyV4Steps(stepAfter, nextEditDoc);

    if (!docsConverge(viaEdit, viaStep)) return null;

    return { editDoc: nextEditDoc, stepDoc: nextStepDoc };
  } catch {
    return null;
  }
};

const tryRebaseHistoryJoinRecovery = (
  base: JsonEditorValue,
  editDocSteps: readonly V4Step[],
  stepDocSteps: readonly V4Step[],
  editAfter: JsonEditorValue,
  stepAfter: JsonEditorValue
): Readonly<{
  editDoc: readonly V4Step[];
  stepDoc: readonly V4Step[];
}> | null => {
  const scoped = tryScopeBaseForV4Rebase(base, editDocSteps, stepDocSteps);
  const workBase = scoped ? scoped.scopedBase : base;
  const baseState = createMutableV4State(workBase);
  const afterEditState = createMutableV4State(workBase);

  try {
    for (const step of scoped ? scoped.aSteps : editDocSteps) {
      applyV4StepToState(afterEditState, step);
    }
  } catch {
    return null;
  }

  // Case 1: undo of merged unwrap + split where peer removed join.target while
  // join.source survives; re-wrap surviving join.source in the restored wrapper.
  const firstJoin = stepDocSteps[0];

  if (
    firstJoin?.op === 'join_nodes' &&
    !afterEditState.idMap.has(firstJoin.target) &&
    afterEditState.idMap.has(firstJoin.source) &&
    editDocSteps.some(
      (step) => step.op === 'remove_node' && step.id === firstJoin.target
    )
  ) {
    const sourceNode = baseState.idMap.get(firstJoin.source)?.node;
    const rewrittenStep = stepDocSteps
      .slice(1)
      .map((step) =>
        step.op === 'move_node' && step.id === firstJoin.target
          ? { ...step, id: firstJoin.source }
          : step
      );
    const wrapMove = rewrittenStep.find(
      (step): step is Extract<V4Step, { op: 'move_node' }> =>
        step.op === 'move_node' && step.id === firstJoin.source
    );

    if (sourceNode && wrapMove && 'id' in wrapMove.to) {
      const nextEditDoc: readonly V4Step[] = [
        { id: firstJoin.target, op: 'remove_node' },
        {
          node: cloneJson(sourceNode),
          op: 'insert_node',
          to: wrapMove.to,
        },
      ];

      try {
        const viaEdit = applyV4Steps(editAfter, rewrittenStep);
        const viaStep = applyV4Steps(stepAfter, nextEditDoc);

        if (docsConverge(viaEdit, viaStep)) {
          return { editDoc: nextEditDoc, stepDoc: rewrittenStep };
        }
      } catch {
        // Fall through.
      }
    }
  }

  return null;
};

export const resolveV4HistoryStepsInternal = (
  input: V4HistoryStepResolveInput
): V4HistoryStepResolveResult | null => {
  const {
    base,
    canRemoveEmptyParent,
    deduplicateEqualRestores = false,
    editAfter,
    editDocSteps,
    editRegSteps,
    exact,
    stepAfter,
    stepDocSteps,
    stepRegSteps,
  } = input;

  let nextStepRegs: readonly V4RecordStep[] = stepRegSteps;
  let nextEditRegs: readonly V4RecordStep[] = editRegSteps;

  if (editRegSteps.length > 0 || stepRegSteps.length > 0) {
    let regRebase: V4RebaseNoAfterResult;

    try {
      regRebase = rebaseV4Changes(base, editRegSteps, stepRegSteps, {
        computeAfter: false,
      });
    } catch {
      return null;
    }

    if (!regRebase.ok) return null;
    nextEditRegs = regRebase.aPrime.filter(isRecordStep);
    nextStepRegs = regRebase.bPrime.filter(isRecordStep);
  }

  const editRemovedIds = new Set<string>();

  for (const step of editDocSteps) {
    if (step.op === 'remove_node') editRemovedIds.add(step.id);
  }

  const bothRemovedIds = new Set<string>();

  if (editRemovedIds.size > 0) {
    for (const step of stepDocSteps) {
      if (step.op === 'remove_node' && editRemovedIds.has(step.id)) {
        bothRemovedIds.add(step.id);
      }
    }
  }

  const effectiveStepDoc =
    bothRemovedIds.size > 0
      ? stepDocSteps.filter((step) => {
          if (
            (step.op === 'insert_text' ||
              step.op === 'delete_text' ||
              step.op === 'format_text') &&
            bothRemovedIds.has(step.target)
          ) {
            return false;
          }
          if (step.op === 'set_props' && bothRemovedIds.has(step.id)) {
            return false;
          }

          return true;
        })
      : stepDocSteps;

  if (editDocSteps.length === 2) {
    const [rem, ins] = editDocSteps;

    if (
      rem?.op === 'remove_node' &&
      ins?.op === 'insert_node' &&
      isElementNode(ins.node) &&
      typeof ins.node.id === 'string' &&
      ins.node.id.length > 0 &&
      ins.node.id !== rem.id &&
      effectiveStepDoc.some((s) => s.op === 'remove_node' && s.id === rem.id)
    ) {
      const scoped = tryScopeBaseForV4Rebase(
        base,
        editDocSteps,
        effectiveStepDoc
      );
      const workBase = scoped ? scoped.scopedBase : base;
      const workEdit = scoped ? scoped.aSteps : editDocSteps;
      const workStep = scoped ? scoped.bSteps : effectiveStepDoc;
      const workRem = workEdit[0];
      const workIns = workEdit[1];
      const baseState = createMutableV4State(workBase);
      const oldLoc =
        workRem?.op === 'remove_node'
          ? baseState.idMap.get(workRem.id)
          : undefined;
      const samePlace =
        oldLoc !== undefined &&
        workIns?.op === 'insert_node' &&
        ('root' in workIns.to
          ? oldLoc.parentId === null &&
            oldLoc.root === workIns.to.root &&
            oldLoc.index === workIns.to.index
          : 'offset' in workIns.to
            ? oldLoc.parentId === workIns.to.id &&
              oldLoc.parent !== null &&
              isTextBearingElement(oldLoc.parent) &&
              inlineOffsetOf(oldLoc) === workIns.to.offset
            : oldLoc.parentId === workIns.to.id &&
              oldLoc.index === workIns.to.index);

      if (
        oldLoc &&
        samePlace &&
        oldLoc.node.type === ins.node.type &&
        jsonEqual(oldLoc.node.children, ins.node.children)
      ) {
        const replacementId = ins.node.id;
        const rewrittenWorkStep = workStep.map((s) =>
          s.op === 'remove_node' && s.id === rem.id
            ? { id: replacementId, op: 'remove_node' as const }
            : s
        );

        try {
          const viaEdit = applyV4Steps(
            applyV4Steps(workBase, workEdit),
            rewrittenWorkStep
          );
          const workStepAfter = applyV4Steps(workBase, workStep);

          if (docsConverge(viaEdit, workStepAfter)) {
            const rewrittenStep = effectiveStepDoc.map((s) =>
              s.op === 'remove_node' && s.id === rem.id
                ? { id: replacementId, op: 'remove_node' as const }
                : s
            );

            return {
              nextEditSteps: [...nextEditRegs],
              nextStepSteps: [...rewrittenStep, ...nextStepRegs],
            };
          }
        } catch {
          // Fall through to standard rebase.
        }
      }
    }
  }

  let nextStepDoc: readonly V4Step[] = effectiveStepDoc;
  let nextEditDoc: readonly V4Step[] = editDocSteps;

  if (editDocSteps.length > 0 || effectiveStepDoc.length > 0) {
    if (wrapsAcrossPeerSplit(editDocSteps, effectiveStepDoc)) return null;

    const relocated = tryRelocatedTextDeleteRebase(
      base,
      editDocSteps,
      effectiveStepDoc,
      editAfter,
      stepAfter
    );

    if (relocated) {
      nextEditDoc = relocated.editDoc;
      nextStepDoc = relocated.stepDoc;
    } else {
      let docRebase: V4RebaseNoAfterResult;

      const { editCreatesWrapper, editMutatesAfterMove, editReinsertsRemoved } =
        classifyHistoryEditSteps(editDocSteps);
      const stepRemovedIds = collectRemovedStepIds(effectiveStepDoc);
      const stepInsertedIds = new Set<string>();
      const stepJoinSourceIds = new Set<string>();

      for (const step of effectiveStepDoc) {
        if (
          step.op === 'insert_node' &&
          !('offset' in step.to) &&
          typeof step.node.id === 'string' &&
          step.node.id.length > 0
        ) {
          stepInsertedIds.add(step.node.id);
        } else if (step.op === 'join_nodes') {
          stepJoinSourceIds.add(step.source);
        }
      }

      try {
        docRebase = rebaseV4Changes(base, editDocSteps, effectiveStepDoc, {
          ...(!editCreatesWrapper && stepInsertedIds.size > 0
            ? { historyInsertedIds: stepInsertedIds }
            : {}),
          ...(!editCreatesWrapper && stepJoinSourceIds.size > 0
            ? { historyJoinSourceIds: stepJoinSourceIds }
            : {}),
          ...(!editCreatesWrapper && stepRemovedIds.size > 0
            ? { historyRemovedIds: stepRemovedIds }
            : {}),
          canRemoveEmptyParent,
          computeAfter: false,
          deduplicateEqualRestores,
          dropBOnTargetDeleted: !editReinsertsRemoved,
          formatConflictWinner: 'a',
          historyRejoinOnMove: !editCreatesWrapper,
          historyRemoveOverMove: !editCreatesWrapper && !editMutatesAfterMove,
          insertTieBreak: exact ? 'a' : 'b',
          preservePeerTextInRemoved: !editCreatesWrapper,
          satisfyEmptyJoinRemove: true,
        });
      } catch {
        return null;
      }

      if (!docRebase.ok) {
        const special = tryRebaseHistoryJoinRecovery(
          base,
          editDocSteps,
          effectiveStepDoc,
          editAfter,
          stepAfter
        );

        if (!special) return null;
        nextEditDoc = special.editDoc;
        nextStepDoc = special.stepDoc;
      } else {
        nextEditDoc = docRebase.aPrime;
        nextStepDoc = docRebase.bPrime;
      }
    }
  }

  return {
    nextEditSteps: [...nextEditDoc, ...nextEditRegs],
    nextStepSteps: [...nextStepDoc, ...nextStepRegs],
  };
};
