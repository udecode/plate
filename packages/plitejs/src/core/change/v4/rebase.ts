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
import { rootIndexOf } from '../document-index';
import { cloneJson, jsonEqual, type JsonRecord } from '../json';
import { copyRoots, visitRootNames } from '../lazy-root';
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
  assertV4Step,
  isEmptyPropDelta,
  type V4Place,
  type V4PropDelta,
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
  delIsA: boolean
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
  joinIsA: boolean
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
    if (canonicalJsonString(a.node) === canonicalJsonString(b.node)) {
      return { aPrime: [], bOutcome: 'satisfied', bPrime: [], ok: true };
    }

    return { ok: false, reason: 'root-content-diverged' };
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
    const hit = transformDeleteTextWithDeletedInline(a, b, doc, true);

    if (hit) return hit;
  }
  if (b.op === 'delete_text') {
    const hit = transformDeleteTextWithDeletedInline(b, a, doc, false);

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
    return transformJoinWithOther(a, b, doc, true);
  }
  if (b.op === 'join_nodes') {
    return transformJoinWithOther(b, a, doc, false);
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

      return { ok: false, reason: 'inline-wrap-crossing' };
    }

    const wrapIsA = a.op === 'wrap_inline';
    const wrap = wrapIsA ? a : (b as Extract<V4Step, { op: 'wrap_inline' }>);
    const other = wrapIsA ? b : a;

    if (isTextStep(other) && other.target === wrap.target) {
      return transformWrapInlineWithText(wrap, other, wrapIsA);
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

const MAX_ROOT_WINDOW_SPAN = 16;

type ScopedRootPlan = Readonly<{
  gapIds: readonly string[];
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

const shiftStepsRootIndices = (
  steps: readonly V4Step[],
  shifts: ReadonlyMap<string, number>,
  sign: 1 | -1
): readonly V4Step[] => {
  let anyShift = false;

  for (const shift of shifts.values()) {
    if (shift !== 0) {
      anyShift = true;
      break;
    }
  }
  if (!anyShift) return steps;

  return steps.map((step) => {
    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to
    ) {
      const shift = shifts.get(step.to.root) ?? 0;

      if (shift !== 0) {
        return {
          ...step,
          to: { ...step.to, index: step.to.index + sign * shift },
        };
      }
    }

    return step;
  });
};

const tryScopeBaseForV4Rebase = (
  base: JsonEditorValue,
  aSteps: readonly V4Step[],
  bSteps: readonly V4Step[]
): ScopedRebasePlan | null => {
  const lookup = getValueIdLookup(base);

  if (!lookup) return null;

  const referencedIds = new Set<string>();
  const allCreatedIds = new Set<string>();
  const rootTargets = new Map<string, number[]>();

  const scanSteps = (steps: readonly V4Step[]) => {
    const createdIds = new Set<string>();

    for (const step of steps) {
      if (step.op === 'create_root' || step.op === 'delete_root') return false;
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

  if (!scanSteps(aSteps) || !scanSteps(bSteps)) return null;

  const touchedIndicesByRoot = new Map<string, Set<number>>();

  for (const id of referencedIds) {
    const loc = lookup(id);

    if (!loc || loc.path.length === 0) return null;
    let set = touchedIndicesByRoot.get(loc.root);

    if (!set) {
      set = new Set<number>();
      touchedIndicesByRoot.set(loc.root, set);
    }
    set.add(getDefined(loc.path[0]));
  }
  for (const id of allCreatedIds) {
    const loc = lookup(id);

    if (!loc || loc.path.length === 0) continue;
    let set = touchedIndicesByRoot.get(loc.root);

    if (!set) {
      set = new Set<number>();
      touchedIndicesByRoot.set(loc.root, set);
    }
    set.add(getDefined(loc.path[0]));
  }

  const allRoots = new Set<string>([
    ...touchedIndicesByRoot.keys(),
    ...rootTargets.keys(),
  ]);

  if (allRoots.size === 0) return null;

  const plans = new Map<string, ScopedRootPlan>();
  const shifts = new Map<string, number>();
  const scopedRootChildren = new Map<string, JsonNode[]>();
  let gapSeq = 0;

  for (const root of allRoots) {
    if (root !== 'main' && !readNamedRootChildren(base.roots, root)) {
      return null;
    }
    const index =
      root === 'main'
        ? rootIndexOf(base, 'children')
        : rootIndexOf(base.roots ?? {}, root);

    const idSet = touchedIndicesByRoot.get(root);
    const rootToList = rootTargets.get(root);

    const nodes: JsonNode[] = [];

    if (!rootToList || rootToList.length === 0) {
      const sorted = [...(idSet ?? [])].sort((left, right) => left - right);

      if (sorted.length === 0) continue;
      const runs: Array<{ end: number; start: number }> = [];
      const gapIds: string[] = [];

      for (const blockIdx of sorted) {
        if (blockIdx < 0 || blockIdx >= index.size) return null;
        const lastRun = runs.at(-1);

        if (lastRun && blockIdx === lastRun.end) {
          lastRun.end = blockIdx + 1;
        } else {
          if (lastRun) {
            const gapId = `\0v4-gap:${gapSeq}`;

            gapSeq += 1;
            gapIds.push(gapId);
            nodes.push({
              children: [{ text: '' }],
              id: gapId,
              type: '\0v4-gap',
            });
          }
          runs.push({ end: blockIdx + 1, start: blockIdx });
        }
        const child = index.child(blockIdx);

        if (!child) return null;
        nodes.push(child);
      }

      plans.set(root, { gapIds, runs, shift: 0 });
      shifts.set(root, 0);
    } else {
      let remCount = 0;
      let insCount = 0;

      for (const step of aSteps) {
        if (step.op === 'remove_node' || step.op === 'join_nodes') {
          remCount += 1;
        } else if (step.op === 'insert_node' || step.op === 'split_node') {
          insCount += 1;
        } else if (step.op === 'move_node') {
          remCount += 1;
          insCount += 1;
        }
      }
      for (const step of bSteps) {
        if (step.op === 'remove_node' || step.op === 'join_nodes') {
          remCount += 1;
        } else if (step.op === 'insert_node' || step.op === 'split_node') {
          insCount += 1;
        } else if (step.op === 'move_node') {
          remCount += 1;
          insCount += 1;
        }
      }

      let minIdx = index.size;
      let maxIdx = -1;

      if (idSet) {
        for (const i of idSet) {
          if (i < minIdx) minIdx = i;
          if (i > maxIdx) maxIdx = i;
        }
      }
      for (const toIdx of rootToList) {
        const low = Math.max(0, Math.min(index.size, toIdx - insCount - 1));

        if (low < minIdx) minIdx = low;
        const high = Math.min(index.size - 1, toIdx + remCount + 1);

        if (high > maxIdx) maxIdx = high;
      }
      if (minIdx > index.size) minIdx = 0;
      const windowEnd =
        maxIdx >= minIdx ? Math.min(index.size, maxIdx + 1) : minIdx;

      if (windowEnd - minIdx > MAX_ROOT_WINDOW_SPAN) return null;

      for (let i = minIdx; i < windowEnd; i += 1) {
        const child = index.child(i);

        if (!child) return null;
        nodes.push(child);
      }
      plans.set(root, {
        gapIds: [],
        runs: [{ end: windowEnd, start: minIdx }],
        shift: minIdx,
      });
      shifts.set(root, minIdx);
    }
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

  return {
    aSteps: shiftStepsRootIndices(aSteps, shifts, -1),
    bSteps: shiftStepsRootIndices(bSteps, shifts, -1),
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

  const scoped = tryScopeBaseForV4Rebase(base, aSteps, bSteps);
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
    const shifts = new Map<string, number>();

    for (const [root, plan] of scoped.plans) {
      shifts.set(root, plan.shift);
    }
    finalA = shiftStepsRootIndices(finalA, shifts, 1);
    finalB = shiftStepsRootIndices(finalB, shifts, 1);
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

export {
  hasV4ReplayCandidateSteps,
  rebaseV4ForReplay as resolveV4Replay,
  resolveV4HistoryStepsInternal as resolveV4HistorySteps,
  type ValidateReplayChildren,
} from './resolve-batch';
