import {
  type DocumentChange,
  getInternalDocumentChangeRecords,
} from '../../core/change/document-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import { applyV4Steps, elementStreamLength } from '../../core/change/v4/apply';
import type { V4Step } from '../../core/change/v4/types';

export type SyncSplitRightBias = Readonly<Record<string, readonly number[]>>;

const isSafeOffset = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isOptionalSplitRightBias = (
  value: unknown
): value is SyncSplitRightBias | undefined => {
  if (value === undefined) return true;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const entries = Object.entries(value);

  if (entries.length === 0 || entries.length > 256) return false;
  for (const [key, offsets] of entries) {
    if (
      key.length === 0 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      !Array.isArray(offsets) ||
      offsets.length === 0 ||
      offsets.length > 256 ||
      !offsets.every(isSafeOffset)
    ) {
      return false;
    }
  }

  return true;
};

const locateElementInList = (
  nodes: readonly JsonNode[],
  id: string
): JsonElementNode | null => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (node.id === id) return node;
    const nested = locateElementInList(node.children, id);

    if (nested) return nested;
  }

  return null;
};

const locateElementById = (
  doc: JsonEditorValue,
  id: string
): JsonElementNode | null => {
  const inMain = locateElementInList(doc.children, id);

  if (inMain) return inMain;
  if (!doc.roots) return null;
  for (const children of Object.values(doc.roots)) {
    const found = locateElementInList(children, id);

    if (found) return found;
  }

  return null;
};

const addSplitRightBiasSpot = (
  spots: Map<string, Set<number>>,
  id: string,
  offset: number
) => {
  let set = spots.get(id);

  if (!set) {
    set = new Set();
    spots.set(id, set);
  }
  set.add(offset);
};

const hasSourceZeroInsert = (steps: readonly V4Step[], source: string) =>
  steps.some(
    (step) =>
      (step.op === 'insert_text' &&
        step.target === source &&
        step.offset === 0) ||
      (step.op === 'insert_node' &&
        'id' in step.to &&
        step.to.id === source &&
        'offset' in step.to &&
        step.to.offset === 0)
  );

export const hasAuthoredRecordOps = (change: DocumentChange): boolean => {
  for (const recordSet of getInternalDocumentChangeRecords(change).keys()) {
    if (recordSet.startsWith('authored-')) return true;
  }

  return false;
};

export const seedSplitRightBiasSpots = (
  initial?: ReadonlyMap<string, ReadonlySet<number>>
): Map<string, Set<number>> => {
  const spots = new Map<string, Set<number>>();

  if (initial) {
    for (const [id, offsets] of initial) {
      if (offsets.size > 0) spots.set(id, new Set(offsets));
    }
  }

  return spots;
};

export const splitRightBiasToWire = (
  spots?: ReadonlyMap<string, ReadonlySet<number>>
): SyncSplitRightBias | undefined => {
  if (!spots || spots.size === 0) return undefined;

  const out: Record<string, number[]> = {};
  let hasAny = false;

  for (const [id, offsets] of spots) {
    if (offsets.size === 0) continue;
    out[id] = [...offsets].sort((a, b) => a - b);
    hasAny = true;
  }

  return hasAny ? out : undefined;
};

export const splitRightBiasFromWire = (
  wire?: SyncSplitRightBias
): ReadonlyMap<string, ReadonlySet<number>> | undefined => {
  if (!wire) return undefined;

  const spots = new Map<string, Set<number>>();

  for (const [id, offsets] of Object.entries(wire)) {
    if (offsets.length > 0) spots.set(id, new Set(offsets));
  }

  return spots.size > 0 ? spots : undefined;
};

export const updateSplitRightBiasSpots = ({
  allowNewJoin,
  beforeDoc,
  crossedSteps,
  movingIsFirst,
  movingSteps,
  spots,
}: Readonly<{
  allowNewJoin: boolean;
  beforeDoc: JsonEditorValue;
  crossedSteps: readonly V4Step[] | null;
  movingIsFirst: boolean;
  movingSteps: readonly V4Step[] | null;
  spots: Map<string, Set<number>>;
}>) => {
  if (!crossedSteps?.length) return;
  const hasJoin =
    allowNewJoin && crossedSteps.some((step) => step.op === 'join_nodes');

  if (spots.size === 0 && !hasJoin) return;

  let curDoc = beforeDoc;

  for (let i = 0; i < crossedSteps.length; i += 1) {
    const step = crossedSteps[i];

    if (step.op === 'insert_text') {
      const existing = spots.get(step.target);

      if (existing) {
        const next = new Set<number>();

        for (const offset of existing) {
          const shifts = movingIsFirst
            ? step.offset < offset
            : step.offset <= offset;

          next.add(shifts ? offset + step.text.length : offset);
        }
        spots.set(step.target, next);
      }
    } else if (step.op === 'delete_text') {
      const existing = spots.get(step.target);

      if (existing) {
        const dEnd = step.offset + step.length;
        const next = new Set<number>();

        for (const offset of existing) {
          if (dEnd <= offset) next.add(offset - step.length);
          else if (step.offset < offset) next.add(step.offset);
          else next.add(offset);
        }
        spots.set(step.target, next);
      }
    } else if (step.op === 'split_node') {
      const existing = spots.get(step.id);

      if (existing) {
        const keep = new Set<number>();

        for (const offset of existing) {
          if (step.at < offset) {
            addSplitRightBiasSpot(spots, step.newId, offset - step.at);
          } else {
            keep.add(offset);
          }
        }
        if (keep.size > 0) spots.set(step.id, keep);
        else spots.delete(step.id);
      }
    } else if (step.op === 'join_nodes') {
      const targetNode = locateElementById(curDoc, step.target);

      if (targetNode) {
        const leftLen = elementStreamLength(targetNode);
        const moved = spots.get(step.source);

        if (moved) {
          spots.delete(step.source);
          for (const offset of moved) {
            addSplitRightBiasSpot(spots, step.target, leftLen + offset);
          }
        }
        if (
          allowNewJoin &&
          movingSteps &&
          hasSourceZeroInsert(movingSteps, step.source)
        ) {
          addSplitRightBiasSpot(spots, step.target, leftLen);
        }
      }
    } else if (
      step.op === 'insert_node' &&
      'id' in step.to &&
      'offset' in step.to
    ) {
      const existing = spots.get(step.to.id);

      if (existing) {
        const next = new Set<number>();

        for (const offset of existing) {
          const shifts = movingIsFirst
            ? step.to.offset < offset
            : step.to.offset <= offset;

          next.add(shifts ? offset + 1 : offset);
        }
        spots.set(step.to.id, next);
      }
    } else if (step.op === 'remove_node') {
      spots.delete(step.id);
    }

    if (i + 1 < crossedSteps.length) {
      curDoc = applyV4Steps(curDoc, [step]);
    }
  }
};
