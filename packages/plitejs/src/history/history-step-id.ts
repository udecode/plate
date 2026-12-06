import type {
  DocumentChange,
  EditorDocumentValue,
  HistoryScopeFilter,
  Value,
} from '..';
import type { CarriedRun } from '../core/change/carried-run';
import type { CarryProgram } from '../core/change/carry-program';
import type { ChangeFacts } from '../core/change/record';
import { MAIN_ROOT_KEY } from '../core/public-root';
import { isDocumentRootKey } from '../internal/root-location';
import type { Batch } from './history';
import type { FirstWrite } from './history-first-write';

export type HistoryStepAttribution = Readonly<{
  author?: string;
  origin?: string;
  timestamp?: number;
  txId?: string;
}>;

export type HistoryDeleteBoundary = Readonly<{
  adjacentAfter: string;
  adjacentBefore: string;
  junctionSpan?: number;
  offset: number;
  peerDeletesAtJunction?: readonly string[];
  target: string;
  text: string;
}>;

export type HistoryEntryRefusal = Readonly<{
  missingParents: readonly string[];
  reason: 'deleted-parent' | 'root-content-diverged';
  salvagedBase?: EditorDocumentValue;
  salvagedChange?: DocumentChange;
}>;

export const cloneFrozen = <T>(value: T): T => {
  const clone = structuredClone(value);
  const pending: object[] = clone && typeof clone === 'object' ? [clone] : [];
  const seen = new WeakSet<object>();

  while (pending.length > 0) {
    const item = pending.pop();

    if (!item || seen.has(item)) continue;
    seen.add(item);
    for (const nested of Object.values(item)) {
      if (nested && typeof nested === 'object') pending.push(nested);
    }
    Object.freeze(item);
  }

  return clone;
};

const omitPrimaryPointRoot = <T extends { readonly root?: string }>(
  point: T
) => {
  if (point.root !== MAIN_ROOT_KEY) return point;

  const { root: _root, ...rest } = point;

  return rest;
};

export const omitPrimarySelectionRoot = <T extends Batch['selectionAfter']>(
  selection: T
): T => {
  if (!selection) return selection;

  switch (selection.kind) {
    case 'node':
    case 'grid': {
      return selection;
    }

    case 'multi-range': {
      return Object.freeze({
        ...selection,
        ranges: Object.freeze(
          selection.ranges.map((range) =>
            Object.freeze({
              anchor: omitPrimaryPointRoot(range.anchor),
              focus: omitPrimaryPointRoot(range.focus),
            })
          )
        ),
      }) as unknown as T;
    }

    case 'text': {
      return {
        ...selection,
        anchor: omitPrimaryPointRoot(selection.anchor),
        focus: omitPrimaryPointRoot(selection.focus),
      } as unknown as T;
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

export const additionalRoot = (root: string | undefined) =>
  root && isDocumentRootKey(root) && root !== MAIN_ROOT_KEY ? root : undefined;

type StepIdentityMeta = {
  attribution?: HistoryStepAttribution;
  firstWrite?: FirstWrite;
  id?: string;
};

type BatchFallback = Batch | null | (() => Batch | null);

type BatchMeta = {
  carried?: readonly CarriedRun[];
  deleteBoundaries?: readonly HistoryDeleteBoundary[];
  facts?: ChangeFacts;
  fallback?: BatchFallback;
  identity?: object;
  program?: CarryProgram;
  refusal?: HistoryEntryRefusal;
  rest?: DocumentChange;
  unsettle?: DocumentChange;
};

const STEP_IDENTITY_META = new WeakMap<object, StepIdentityMeta>();
const BATCH_META = new WeakMap<Batch, BatchMeta>();

const ensureStepIdentityMeta = (step: object): StepIdentityMeta => {
  let meta = STEP_IDENTITY_META.get(step);

  if (!meta) {
    meta = {};
    STEP_IDENTITY_META.set(step, meta);
  }

  return meta;
};

const ensureBatchMeta = (batch: Batch): BatchMeta => {
  let meta = BATCH_META.get(batch);

  if (!meta) {
    meta = {};
    BATCH_META.set(batch, meta);
  }

  return meta;
};

const mintStepId = () =>
  btoa(String.fromCodePoint(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

export const knownHistoryStepId = (step: object) =>
  STEP_IDENTITY_META.get(step)?.id;

export const historyStepId = (step: object) => {
  const meta = ensureStepIdentityMeta(step);

  if (meta.id) return meta.id;

  const id = mintStepId();

  meta.id = id;

  return id;
};

export const stepFirstWriteOf = (step: object) =>
  STEP_IDENTITY_META.get(step)?.firstWrite;

export const setStepFirstWrite = (
  step: object,
  write: FirstWrite | undefined
) => {
  if (write === undefined) {
    const meta = STEP_IDENTITY_META.get(step);

    if (meta) delete meta.firstWrite;
    return;
  }

  ensureStepIdentityMeta(step).firstWrite = write;
};

export const withHistoryStep = <B extends Batch>(batch: B, step: object): B => {
  ensureBatchMeta(batch).identity = step;

  return batch;
};

export const historyStepOf = (batch: Batch) => BATCH_META.get(batch)?.identity;

export const withHistoryStepId = <B extends Batch>(
  batch: B,
  id: string | undefined
): B => {
  if (id === undefined) return batch;

  const step = {};

  STEP_IDENTITY_META.set(step, { id });

  return withHistoryStep(batch, step);
};

export const historyBatchStepId = (batch: Batch) => {
  let step = BATCH_META.get(batch)?.identity;

  if (!step) {
    step = {};
    withHistoryStep(batch, step);
  }

  return historyStepId(step);
};

export const withHistoryFacts = <B extends Batch>(
  batch: B,
  facts: ChangeFacts | undefined
): B => {
  if (facts) ensureBatchMeta(batch).facts = facts;

  return batch;
};

export const historyFactsOf = (batch: Batch) => BATCH_META.get(batch)?.facts;

export const withHistoryProgram = <B extends Batch>(
  batch: B,
  program: CarryProgram | undefined
): B => {
  if (program) ensureBatchMeta(batch).program = program;

  return batch;
};

export const historyProgramOf = (batch: Batch) =>
  BATCH_META.get(batch)?.program;

export const withHistoryFallback = <B extends Batch>(
  batch: B,
  fallback: BatchFallback
): B => {
  ensureBatchMeta(batch).fallback = fallback;

  return batch;
};

export const historyFallbackOf = <V extends Value>(
  batch: Batch<V>
): Batch<V> | null => {
  const meta = BATCH_META.get(batch);

  if (!meta) return null;

  const fallback = meta.fallback ?? null;

  if (typeof fallback !== 'function') return fallback;

  const mapped = fallback();

  meta.fallback = mapped;

  return mapped;
};

export const withHistoryUnsettle = <B extends Batch>(
  batch: B,
  unsettle: DocumentChange | undefined
): B => {
  if (unsettle === undefined) {
    const meta = BATCH_META.get(batch);

    if (meta) delete meta.unsettle;
    return batch;
  }

  ensureBatchMeta(batch).unsettle = unsettle;

  return batch;
};

export const historyUnsettleOf = (batch: Batch) =>
  BATCH_META.get(batch)?.unsettle;

export const withHistoryRest = <B extends Batch>(
  batch: B,
  rest: DocumentChange | undefined
): B => {
  if (rest === undefined) {
    const meta = BATCH_META.get(batch);

    if (meta) delete meta.rest;
    return batch;
  }

  ensureBatchMeta(batch).rest = rest;

  return batch;
};

export const historyRestOf = (batch: Batch) => BATCH_META.get(batch)?.rest;

export const withHistoryCarried = <B extends Batch>(
  batch: B,
  carried: readonly CarriedRun[] | undefined
): B => {
  if (carried === undefined) {
    const meta = BATCH_META.get(batch);

    if (meta) delete meta.carried;
    return batch;
  }

  const frozen =
    Object.isFrozen(carried) && carried.every((run) => Object.isFrozen(run))
      ? carried
      : Object.freeze(
          carried.map((run) =>
            Object.isFrozen(run) ? run : Object.freeze({ ...run })
          )
        );

  ensureBatchMeta(batch).carried = frozen;

  return batch;
};

export const historyCarriedOf = (batch: Batch) =>
  BATCH_META.get(batch)?.carried;

export const withHistoryBatchParts = <B extends Batch>(
  batch: B,
  parts: Readonly<{
    carried?: readonly CarriedRun[];
    rest?: DocumentChange;
    unsettle?: DocumentChange;
  }>
): B => {
  if ('unsettle' in parts) withHistoryUnsettle(batch, parts.unsettle);
  if ('rest' in parts) withHistoryRest(batch, parts.rest);
  if ('carried' in parts) withHistoryCarried(batch, parts.carried);

  return batch;
};

export const copyBatchMeta = <B extends Batch>(source: Batch, target: B): B => {
  const meta = BATCH_META.get(source);

  if (meta) BATCH_META.set(target, { ...meta });

  return target;
};

export const stepAttributionOf = (
  step: object | undefined
): HistoryStepAttribution | undefined =>
  step ? STEP_IDENTITY_META.get(step)?.attribution : undefined;

export const setStepAttribution = (
  step: object,
  attribution: HistoryStepAttribution | undefined
) => {
  if (
    !attribution ||
    (attribution.author === undefined &&
      attribution.origin === undefined &&
      attribution.txId === undefined &&
      attribution.timestamp === undefined)
  ) {
    const meta = STEP_IDENTITY_META.get(step);

    if (meta) delete meta.attribution;
    return;
  }

  ensureStepIdentityMeta(step).attribution = Object.freeze({
    ...(attribution.author !== undefined ? { author: attribution.author } : {}),
    ...(attribution.origin !== undefined ? { origin: attribution.origin } : {}),
    ...(attribution.timestamp !== undefined
      ? { timestamp: attribution.timestamp }
      : {}),
    ...(attribution.txId !== undefined ? { txId: attribution.txId } : {}),
  });
};

export const historyAttributionOf = (
  batch: Batch
): HistoryStepAttribution | undefined =>
  stepAttributionOf(historyStepOf(batch));

export const withHistoryAttribution = <B extends Batch>(
  batch: B,
  attribution: HistoryStepAttribution | undefined
): B => {
  if (!attribution) return batch;
  let step = historyStepOf(batch);

  if (!step) {
    step = {};
    withHistoryStep(batch, step);
  }
  setStepAttribution(step, attribution);

  return batch;
};

export const matchesHistoryScopeFilter = (
  attribution: HistoryStepAttribution | undefined,
  filter: HistoryScopeFilter | undefined
): boolean => {
  if (!filter) return true;
  if (
    filter.authors !== undefined &&
    (attribution?.author === undefined ||
      !filter.authors.includes(attribution.author))
  ) {
    return false;
  }
  if (
    filter.origins !== undefined &&
    (attribution?.origin === undefined ||
      !filter.origins.includes(attribution.origin))
  ) {
    return false;
  }
  if (
    filter.ignoredOrigins !== undefined &&
    attribution?.origin !== undefined &&
    filter.ignoredOrigins.includes(attribution.origin)
  ) {
    return false;
  }

  return true;
};

export const sameHistoryMergeScope = (
  a: HistoryStepAttribution | undefined,
  b: HistoryStepAttribution | undefined
): boolean => a?.author === b?.author && a?.origin === b?.origin;

export const historyDeleteBoundariesOf = (
  batch: Batch
): readonly HistoryDeleteBoundary[] | undefined =>
  BATCH_META.get(batch)?.deleteBoundaries;

export const withHistoryDeleteBoundaries = <B extends Batch>(
  batch: B,
  boundaries: readonly HistoryDeleteBoundary[] | undefined
): B => {
  if (!boundaries || boundaries.length === 0) {
    const meta = BATCH_META.get(batch);

    if (meta) delete meta.deleteBoundaries;
    return batch;
  }

  ensureBatchMeta(batch).deleteBoundaries = Object.freeze(
    boundaries.map((item) => Object.freeze({ ...item }))
  );

  return batch;
};

export const historyRefusalOf = (
  batch: Batch
): HistoryEntryRefusal | undefined => BATCH_META.get(batch)?.refusal;

export const withHistoryRefusal = <B extends Batch>(
  batch: B,
  refusal: HistoryEntryRefusal | undefined
): B => {
  if (!refusal) {
    const meta = BATCH_META.get(batch);

    if (meta) delete meta.refusal;
    return batch;
  }

  ensureBatchMeta(batch).refusal = Object.freeze({
    missingParents: Object.freeze([...refusal.missingParents]),
    reason: refusal.reason,
    ...(refusal.salvagedBase !== undefined
      ? { salvagedBase: refusal.salvagedBase }
      : {}),
    ...(refusal.salvagedChange !== undefined
      ? { salvagedChange: refusal.salvagedChange }
      : {}),
  });

  return batch;
};
