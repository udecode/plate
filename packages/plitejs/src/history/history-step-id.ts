import { SelectionApi, type Value } from '..';
import type { CarryProgram } from '../core/change/carry-program';
import type { ChangeFacts } from '../core/change/record';
import { MAIN_ROOT_KEY } from '../core/public-root';
import { isDocumentRootKey } from '../internal/root-location';
import type { Batch } from './history';
import type { FirstWrite } from './history-first-write';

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
): T =>
  !selection || SelectionApi.isNode(selection)
    ? selection
    : {
        ...selection,
        anchor: omitPrimaryPointRoot(selection.anchor),
        focus: omitPrimaryPointRoot(selection.focus),
      };

export const additionalRoot = (root: string | undefined) =>
  root && isDocumentRootKey(root) && root !== MAIN_ROOT_KEY ? root : undefined;

type StepIdentityMeta = {
  firstWrite?: FirstWrite;
  id?: string;
};

type BatchFallback = Batch | null | (() => Batch | null);

type BatchMeta = {
  facts?: ChangeFacts;
  fallback?: BatchFallback;
  identity?: object;
  program?: CarryProgram;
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

export const copyBatchMeta = <B extends Batch>(source: Batch, target: B): B => {
  const meta = BATCH_META.get(source);

  if (meta) BATCH_META.set(target, { ...meta });

  return target;
};
