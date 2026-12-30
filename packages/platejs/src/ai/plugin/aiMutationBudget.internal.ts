import { type DocumentJSON, isElementNode, type NodeJSON } from '../../core';
import { plainTextOfNodes, sameJsonValue } from './aiTree.internal';

export type MutationBudget = Readonly<{
  maxBytes?: number;
  maxDeletedBytes?: number;
  maxInsertedBytes?: number;
  maxOps?: number;
  maxSteps?: number;
  maxTouchedBlocks?: number;
}>;

type MutationBudgetKey = keyof MutationBudget;

export const validateMutationBudget = (
  budget: MutationBudget
): MutationBudget => {
  if (typeof budget !== 'object' || budget === null) {
    throw new RangeError('MutationBudget must be an object.');
  }
  const keys: MutationBudgetKey[] = [
    'maxBytes',
    'maxDeletedBytes',
    'maxInsertedBytes',
    'maxOps',
    'maxSteps',
    'maxTouchedBlocks',
  ];
  const normalized: Record<string, number> = {};
  for (const key of keys) {
    const value = budget[key];
    if (value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      !Number.isInteger(value) ||
      value < 0
    ) {
      throw new RangeError(
        `MutationBudget.${key} must be a non-negative integer.`
      );
    }
    normalized[key] = value;
  }
  return Object.freeze(normalized);
};

const utf8Bytes = (text: string): number =>
  new TextEncoder().encode(text).length;

export type MutationBudgetMetricKey =
  | 'bytes'
  | 'deletedBytes'
  | 'insertedBytes'
  | 'ops'
  | 'steps'
  | 'touchedBlocks';

export const evaluateMutationBudget = (
  change: {
    readonly deletedBytes?: number;
    readonly insertedBytes?: number;
    readonly ops?: number;
    readonly steps?: number;
    readonly touchedBlocks?: number;
  },
  budget: MutationBudget,
  options?: Readonly<{
    after?: DocumentJSON;
    before?: DocumentJSON;
    schema?: unknown;
  }>
):
  | Readonly<{ ok: true }>
  | Readonly<{
      exceeded: MutationBudgetMetricKey;
      limit: number;
      ok: false;
      usage: Record<MutationBudgetMetricKey, number>;
    }> => {
  let insertedBytes = change.insertedBytes ?? 0;
  let deletedBytes = change.deletedBytes ?? 0;
  let touchedBlocks = change.touchedBlocks ?? 0;

  if (
    options?.before &&
    options?.after &&
    touchedBlocks === 0 &&
    insertedBytes === 0 &&
    deletedBytes === 0
  ) {
    const beforeChildren = options.before.children;
    const afterChildren = options.after.children;
    const beforeById = new Map<string, NodeJSON>();
    const afterById = new Map<string, NodeJSON>();
    for (let i = 0; i < beforeChildren.length; i += 1) {
      const n = beforeChildren[i];
      const id = isElementNode(n) && typeof n.id === 'string' ? n.id : `#${i}`;
      beforeById.set(id, n);
    }
    for (let i = 0; i < afterChildren.length; i += 1) {
      const n = afterChildren[i];
      const id = isElementNode(n) && typeof n.id === 'string' ? n.id : `#${i}`;
      afterById.set(id, n);
    }
    for (const [id, bNode] of beforeById) {
      const aNode = afterById.get(id);
      if (!aNode) {
        touchedBlocks += 1;
        deletedBytes += utf8Bytes(plainTextOfNodes([bNode]));
      } else if (!sameJsonValue(bNode, aNode)) {
        touchedBlocks += 1;
        const bText = plainTextOfNodes([bNode]);
        const aText = plainTextOfNodes([aNode]);
        if (aText.length >= bText.length) {
          insertedBytes += utf8Bytes(aText) - utf8Bytes(bText);
        } else {
          deletedBytes += utf8Bytes(bText) - utf8Bytes(aText);
        }
        if (aText === bText) {
          insertedBytes += Math.max(1, utf8Bytes(aText));
        }
      }
    }
    for (const [id, aNode] of afterById) {
      if (!beforeById.has(id)) {
        touchedBlocks += 1;
        insertedBytes += utf8Bytes(plainTextOfNodes([aNode]));
      }
    }
  }

  const totalBytes = insertedBytes + deletedBytes;
  const usage: Record<MutationBudgetMetricKey, number> = {
    bytes: totalBytes,
    deletedBytes,
    insertedBytes,
    ops: change.ops ?? Math.max(1, touchedBlocks),
    steps: change.steps ?? Math.max(1, touchedBlocks),
    touchedBlocks,
  };

  const checks: ReadonlyArray<
    readonly [MutationBudgetKey, MutationBudgetMetricKey]
  > = [
    ['maxSteps', 'steps'],
    ['maxOps', 'ops'],
    ['maxTouchedBlocks', 'touchedBlocks'],
    ['maxInsertedBytes', 'insertedBytes'],
    ['maxDeletedBytes', 'deletedBytes'],
    ['maxBytes', 'bytes'],
  ];
  for (const [budgetKey, metricKey] of checks) {
    const limit = budget[budgetKey];
    if (limit !== undefined && usage[metricKey] > limit) {
      return { exceeded: metricKey, limit, ok: false, usage };
    }
  }
  return { ok: true };
};
