import type { NamedRootKey, NodeKey } from '../../interfaces/editor';
import { getDefined } from '../../internal/get-defined';
import {
  assertNamedDocumentRootKey,
  readNamedRootChildren,
} from '../../internal/root-location';
import {
  cloneValue,
  isStructurallyImmutable,
  rememberDocumentNodes,
} from '../clone';
import {
  applyRecordOps,
  composeRecordOps,
  filterRecordOps,
  getValueRecords,
  hasRecord,
  hasValueRecords,
  invertRecordOps,
  NO_RECORD_OPS,
  type RecordOps,
  type RecordStore,
  recordOpsBetween,
  recordOpsFromJson,
  recordOpsToJson,
  showsValueRecords,
  showValueRecords,
  transformRecordOps,
  withValueRecords,
} from '../record-store';
import { assertEditorJsonValue } from '../value-codec';
import {
  classifyRootChange,
  type DocumentChangeRootClassification,
  isTrustedRootClassification,
} from './classification';
import {
  DocumentIndex,
  type NodeList,
  rootIndexOf,
  rootNodesOf,
} from './document-index';
import {
  cloneJson,
  deepFreeze,
  isRecord,
  jsonEqual,
  type JsonRecord,
} from './json';
import {
  copyRoot,
  copyRoots,
  hasRootNames,
  lazyRootOf,
  setLazyRoot,
  visitRootNames,
} from './lazy-root';
import {
  collapseElementPropertyWrites,
  type DocumentSetPropertyResolver,
  invertiblePropertyNode,
  RootChange,
  type TrackMode,
} from './root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
  type JsonPoint,
  PROPERTY_SECTION_LENGTH,
} from './tokens';
import type { PropertyModification } from './transform';
import { applyV4RecordSteps } from './v4/apply';
import { extractRegisterSteps, extractV4Between } from './v4/extract';
import type { GridSchemaSpec } from './v4/grid';
import { touchedIdsOfSteps } from './v4/ids';
import {
  invertV4RecordSteps,
  invertV4Steps,
  invertV4StepsIfSparse,
} from './v4/invert';
import {
  getValueIdLookup,
  lowerV4Steps,
  type ValueElementLocation,
  type ValueIdLookup,
} from './v4/lower';
import { rebaseV4Changes, type ValidateReplayChildren } from './v4/rebase';
import { collapseHistoryRecordSteps } from './v4/record-steps';
import type {
  V4EscalationReason,
  V4RebaseOptions,
  V4StepOutcome,
} from './v4/text-ot';
import {
  assertV4Steps,
  countV4BuilderFallbackDiff,
  type DocumentChangeJson,
  isInternalRecordSet,
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
  type V4RecordStep,
  v4RootLifecycle,
  type V4Step,
} from './v4/types';

export type { DocumentChangeJson, V4Step };

export {
  assertDocumentRootKey,
  isDocumentRootKey,
} from '../../internal/root-location';

const UNSAFE_OWN_KEY_NAMES: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function assertOwnKeyName(key: unknown): asserts key is string {
  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    UNSAFE_OWN_KEY_NAMES.has(key)
  ) {
    throw new Error(`Invalid document root key ${String(key)}.`);
  }
}

function assertDeletableRoot(root: string) {
  if (root === 'main') {
    throw new Error('Omit root to target the primary document.');
  }
  assertOwnKeyName(root);
}

const hasFunctions = (
  value: Record<PropertyKey, unknown>,
  keys: readonly PropertyKey[]
) => keys.every((key) => typeof value[key] === 'function');

const readStructuralSet = (value: unknown): readonly unknown[] | null => {
  if (!isRecord(value)) return null;
  const col = value as Record<PropertyKey, unknown>;

  if (
    !Number.isSafeInteger(col.size) ||
    (col.size as number) < 0 ||
    typeof Reflect.get(col, Symbol.iterator) !== 'function' ||
    !hasFunctions(col, ['has', 'values'])
  ) {
    return null;
  }

  try {
    const entries = [...(value as unknown as Iterable<unknown>)];
    const values = [
      ...Reflect.apply(col.values as () => Iterable<unknown>, col, []),
    ];
    const has = col.has as (entry: unknown) => unknown;
    const absent = Symbol('document-change-set-probe');

    if (
      entries.length !== col.size ||
      values.length !== entries.length ||
      Reflect.apply(has, col, [absent]) !== false ||
      values.some(
        (entry, index) =>
          !Object.is(entry, entries[index]) ||
          Reflect.apply(has, col, [entry]) !== true
      )
    ) {
      return null;
    }

    return entries;
  } catch {
    return null;
  }
};

const throwFrozenCollection = (kind: 'map' | 'set'): never => {
  throw new TypeError(`Cannot mutate a published DocumentChange ${kind}.`);
};

class ReadonlyMapView<K, V> implements ReadonlyMap<K, V> {
  readonly #m: Map<K, V>;
  constructor(entries: Iterable<readonly [K, V]>) {
    this.#m = new Map(entries);
    Object.freeze(this);
  }
  get size(): number {
    return this.#m.size;
  }
  clear(): never {
    return throwFrozenCollection('map');
  }
  delete(): never {
    return throwFrozenCollection('map');
  }
  set(): never {
    return throwFrozenCollection('map');
  }
  entries(): MapIterator<[K, V]> {
    return this.#m.entries();
  }
  keys(): MapIterator<K> {
    return this.#m.keys();
  }
  values(): MapIterator<V> {
    return this.#m.values();
  }
  get(key: K): V | undefined {
    return this.#m.get(key);
  }
  has(key: K): boolean {
    return this.#m.has(key);
  }
  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.#m[Symbol.iterator]();
  }
  forEach(
    cb: (value: V, key: K, map: ReadonlyMap<K, V>) => void,
    thisArg?: unknown
  ): void {
    for (const [k, v] of this.#m) cb.call(thisArg, v, k, this);
  }
}

class ReadonlySetView<T> implements ReadonlySet<T> {
  readonly #s: Set<T>;
  constructor(values: Iterable<T>) {
    this.#s = new Set(values);
    Object.freeze(this);
  }
  get size(): number {
    return this.#s.size;
  }
  add(): never {
    return throwFrozenCollection('set');
  }
  clear(): never {
    return throwFrozenCollection('set');
  }
  delete(): never {
    return throwFrozenCollection('set');
  }
  entries(): SetIterator<[T, T]> {
    return this.#s.entries();
  }
  keys(): SetIterator<T> {
    return this.#s.keys();
  }
  values(): SetIterator<T> {
    return this.#s.values();
  }
  has(value: T): boolean {
    return this.#s.has(value);
  }
  union<U>(other: ReadonlySetLike<U>): Set<T | U> {
    return this.#s.union(other);
  }
  intersection<U>(other: ReadonlySetLike<U>): Set<T & U> {
    return this.#s.intersection(other);
  }
  difference<U>(other: ReadonlySetLike<U>): Set<T> {
    return this.#s.difference(other);
  }
  symmetricDifference<U>(other: ReadonlySetLike<U>): Set<T | U> {
    return this.#s.symmetricDifference(other);
  }
  isSubsetOf(other: ReadonlySetLike<unknown>): boolean {
    return this.#s.isSubsetOf(other);
  }
  isSupersetOf(other: ReadonlySetLike<unknown>): boolean {
    return this.#s.isSupersetOf(other);
  }
  isDisjointFrom(other: ReadonlySetLike<unknown>): boolean {
    return this.#s.isDisjointFrom(other);
  }
  [Symbol.iterator](): SetIterator<T> {
    return this.#s[Symbol.iterator]();
  }
  forEach(
    cb: (value: T, value2: T, set: ReadonlySet<T>) => void,
    thisArg?: unknown
  ): void {
    for (const v of this.#s) cb.call(thisArg, v, v, this);
  }
}

const EMPTY_FROZEN_MAP: ReadonlyMap<never, never> = new ReadonlyMapView([]);
const EMPTY_FROZEN_SET: ReadonlySet<never> = new ReadonlySetView([]);

export const freezeReadonlyMap = <K, V>(
  entries: Iterable<readonly [K, V]>
): ReadonlyMap<K, V> => {
  if (Array.isArray(entries) && entries.length === 0) return EMPTY_FROZEN_MAP;
  const view = new ReadonlyMapView(entries);

  return view.size === 0 ? EMPTY_FROZEN_MAP : view;
};

const freezeReadonlySet = <T>(values: Iterable<T>): ReadonlySet<T> => {
  if (
    (Array.isArray(values) && values.length === 0) ||
    (values instanceof Set && values.size === 0)
  ) {
    return EMPTY_FROZEN_SET;
  }
  const view = new ReadonlySetView(values);

  return view.size === 0 ? EMPTY_FROZEN_SET : view;
};

const freezeRootClassification = (
  root: string,
  classification: DocumentChangeRootClassification
): DocumentChangeRootClassification => {
  if (isTrustedRootClassification(classification)) return classification;
  assertEditorJsonValue(
    classification,
    `Document change classification for root "${root}"`
  );
  if (
    !isRecord(classification) ||
    !Object.keys(classification).every((key) =>
      ['paths', 'properties', 'structure', 'text'].includes(key)
    ) ||
    !Array.isArray(classification.paths) ||
    !classification.paths.every(
      (path) =>
        Array.isArray(path) &&
        path.every((segment) => Number.isSafeInteger(segment) && segment >= 0)
    ) ||
    typeof classification.properties !== 'boolean' ||
    typeof classification.structure !== 'boolean' ||
    typeof classification.text !== 'boolean'
  ) {
    throw new Error(
      `Invalid document change classification for root "${root}".`
    );
  }

  return Object.freeze({
    paths: Object.freeze(
      classification.paths.map((path) => Object.freeze([...path]))
    ),
    properties: classification.properties,
    structure: classification.structure,
    text: classification.text,
  });
};

export const valueRoot = (
  value: JsonEditorValue,
  root: string
): readonly JsonNode[] => {
  if (root === 'main') return value.children;
  if (value.roots && Object.hasOwn(value.roots, root)) {
    return readNamedRootChildren(value.roots, root) ?? [];
  }

  return [];
};

export const valueRootIndex = (value: JsonEditorValue, root: string) =>
  root === 'main'
    ? rootIndexOf(value, 'children')
    : value.roots && Object.hasOwn(value.roots, root)
      ? rootIndexOf(value.roots, root)
      : DocumentIndex.fromValue([]);

export const valueRootNodes = (
  value: JsonEditorValue,
  root: string
): NodeList =>
  root === 'main'
    ? rootNodesOf(value, 'children')
    : value.roots && Object.hasOwn(value.roots, root)
      ? rootNodesOf(value.roots, root)
      : [];

const freezeAppliedRoot = (
  holder: Readonly<Record<string, unknown>>,
  key: string,
  source: Readonly<Record<string, unknown>> | undefined,
  beforeOf: () => DocumentIndex
) => {
  const index = lazyRootOf(holder, key);

  if (!index) {
    if (Object.hasOwn(holder, key)) {
      const value = holder[key];

      deepFreeze(value);
      if (Array.isArray(value)) rememberDocumentNodes(value);
    }

    return;
  }
  const input =
    source && !lazyRootOf(source, key) && Object.hasOwn(source, key)
      ? source[key]
      : undefined;

  if (Array.isArray(input) && isStructurallyImmutable(input)) {
    index.nodes.forEach((node) => deepFreeze(node));

    return;
  }
  for (const range of index.changedChildren(beforeOf())) {
    for (let at = range[2]; at < range[3]; at += 1) {
      deepFreeze(index.child(at));
    }
  }
};

const setChildren = (
  target: Record<string, unknown>,
  children: DocumentIndex | readonly JsonNode[]
) => {
  if (children instanceof DocumentIndex) {
    setLazyRoot(target, 'children', children);
  } else {
    target.children = children;
  }
};

const isPatchRecordStep = (step: V4Step): step is V4RecordStep =>
  step.op === 'patch_record';

/** @internal */
export type V4Source =
  | Readonly<{ kind: 'none'; registerSteps?: readonly V4RecordStep[] }>
  | Readonly<{
      fromLoweredV4?: boolean;
      kind: 'authoritative';
      steps: readonly V4Step[];
    }>
  | Readonly<{
      fromLoweredV4?: boolean;
      kind: 'heuristic';
      steps: readonly V4Step[];
    }>
  | Readonly<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      fromBuilder?: boolean;
      inverted?: boolean;
      isSetValued?: DocumentSetPropertyResolver;
      kind: 'snapshot';
      registerSteps?: readonly V4RecordStep[];
    }>
  | Readonly<{
      authoritative: boolean;
      fromLoweredV4?: boolean;
      kind: 'concat';
      left: V4Source;
      right: V4Source;
    }>
  | Readonly<{
      authoritative: boolean;
      before: JsonEditorValue;
      forward: DocumentChange;
      fromLoweredV4?: boolean;
      kind: 'inverse';
      registerSteps?: readonly V4RecordStep[];
    }>;

type PositionProjection = Readonly<{
  primary: RootChange | null;
  roots: ReadonlyMap<string, RootChange>;
}>;

type DocumentChangeInput = Readonly<{
  createRoots?: Iterable<string>;
  deleteRoots?: Iterable<string>;
  primary?: RootChange | null;
  primaryClassification?: DocumentChangeRootClassification | null;
  records?: RecordOps;
  rootClassifications?: ReadonlyMap<string, DocumentChangeRootClassification>;
  roots?: ReadonlyMap<string, RootChange>;
  unbound?: boolean;
  v4?: V4Source;
}>;

type DocumentChangeState = {
  primaryClassification: DocumentChangeRootClassification | null;
  projection: PositionProjection | null;
  records: RecordOps;
  rootClassifications: ReadonlyMap<string, DocumentChangeRootClassification>;
  v4: V4Source;
};

const NONE_V4_SOURCE: V4Source = Object.freeze({ kind: 'none' });
const EMPTY_REGISTER_STEPS: readonly V4RecordStep[] = Object.freeze([]);
const EMPTY_ROOT_SET: ReadonlySet<string> = Object.freeze(new Set<string>());

const materializedV4StepsOf = (v4: V4Source): readonly V4Step[] | null =>
  v4.kind === 'authoritative' || v4.kind === 'heuristic' ? v4.steps : null;

const isAuthoritativeV4Source = (v4: V4Source): boolean =>
  v4.kind === 'authoritative' ||
  ((v4.kind === 'concat' || v4.kind === 'inverse') && v4.authoritative);

const isLoweredV4Source = (v4: V4Source): boolean =>
  (v4.kind === 'authoritative' ||
    v4.kind === 'heuristic' ||
    v4.kind === 'concat' ||
    v4.kind === 'inverse') &&
  v4.fromLoweredV4 === true;

const createMaterializedV4Source = (
  steps: readonly V4Step[],
  authoritative: boolean,
  fromLoweredV4?: boolean
): V4Source => ({
  ...(fromLoweredV4 ? { fromLoweredV4: true } : {}),
  kind: authoritative ? 'authoritative' : 'heuristic',
  steps: Object.freeze([...steps]),
});

const createNoneV4Source = (
  registerSteps: readonly V4RecordStep[]
): V4Source =>
  registerSteps.length > 0
    ? { kind: 'none', registerSteps: Object.freeze([...registerSteps]) }
    : NONE_V4_SOURCE;

let constructDocumentChange: (input: DocumentChangeInput) => DocumentChange;
let readDocumentChangeState: (
  change: DocumentChange
) => DocumentChangeState | undefined;

const requireState = (change: DocumentChange): DocumentChangeState => {
  const state = readDocumentChangeState(change);

  if (!state) throw new TypeError('Invalid DocumentChange instance.');

  return state;
};

/** @internal */
export const isSameLazyDocumentValue = (
  left: JsonEditorValue,
  right: JsonEditorValue
): boolean => {
  if (left === right) return true;
  if (
    left.roots !== right.roots ||
    getValueRecords(left) !== getValueRecords(right)
  ) {
    return false;
  }
  const leftLazy = lazyRootOf(left, 'children');
  const rightLazy = lazyRootOf(right, 'children');

  if (leftLazy || rightLazy) return leftLazy === rightLazy;

  return left.children === right.children;
};

export type DocumentChangeMapPositionOptions<TRoot extends string = string> =
  Readonly<{
    association?: 'backward' | 'forward';
    /** Base document value for lowering an unbound v4 change. */
    base?: JsonEditorValue;
    /** Named secondary root. Omit for the primary root. */
    root?: NamedRootKey<TRoot>;
    track?: TrackMode;
  }>;

export type DocumentChangeIterChangedRangesOptions = Readonly<{
  /** Base document value for lowering an unbound v4 change. */
  base?: JsonEditorValue;
}>;

/**
 * Compact adjacent text steps and cancel exact insert-then-delete inverses on
 * sequential v4 step lists.
 *
 * @internal
 */
export const compactV4Steps = (steps: readonly V4Step[]): readonly V4Step[] => {
  if (steps.length === 0) return [];

  const out: V4Step[] = [];

  for (const step of steps) {
    const prev = out.at(-1);

    if (
      prev &&
      prev.op === 'insert_text' &&
      step.op === 'insert_text' &&
      prev.text.length > 0 &&
      step.text.length > 0 &&
      prev.target === step.target &&
      step.offset === prev.offset + prev.text.length &&
      jsonEqual(prev.marks ?? {}, step.marks ?? {})
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + step.text };
      continue;
    }

    if (
      prev &&
      prev.op === 'delete_text' &&
      step.op === 'delete_text' &&
      prev.length > 0 &&
      step.length > 0 &&
      prev.target === step.target
    ) {
      if (step.offset === prev.offset) {
        out[out.length - 1] = { ...prev, length: prev.length + step.length };
        continue;
      }
      if (step.offset + step.length === prev.offset) {
        out[out.length - 1] = {
          ...prev,
          length: prev.length + step.length,
          offset: step.offset,
        };
        continue;
      }
    }

    if (
      prev &&
      prev.op === 'insert_text' &&
      step.op === 'delete_text' &&
      prev.text.length > 0 &&
      step.length > 0 &&
      prev.target === step.target &&
      step.offset >= prev.offset &&
      step.offset + step.length <= prev.offset + prev.text.length
    ) {
      const localStart = step.offset - prev.offset;
      const remaining =
        prev.text.slice(0, localStart) +
        prev.text.slice(localStart + step.length);

      if (remaining.length > 0) {
        out[out.length - 1] = { ...prev, text: remaining };
        continue;
      }
      if (prev.offset > 0) {
        out.pop();
        continue;
      }
    }

    out.push(step);
  }

  return out;
};

/** @internal */
export const isUnboundV4DocumentChange = (change: DocumentChange): boolean =>
  requireState(change).projection === null;

/** @internal */
export const getDocumentChangeV4Source = (change: DocumentChange): V4Source =>
  requireState(change).v4;

/** @internal */
export const getAttachedV4Steps = (
  change: DocumentChange
): readonly V4Step[] | null => materializedV4StepsOf(requireState(change).v4);

/** @internal */
export const hasV4StepsSource = (change: DocumentChange): boolean =>
  requireState(change).v4.kind !== 'none';

/** @internal */
export const hasAttachedV4Steps = (change: DocumentChange): boolean =>
  materializedV4StepsOf(requireState(change).v4) !== null;

const collectRecordStepsFromV4Source = (
  v4: V4Source
): readonly V4RecordStep[] => {
  if (v4.kind === 'none') return v4.registerSteps ?? EMPTY_REGISTER_STEPS;
  if (v4.kind === 'authoritative' || v4.kind === 'heuristic') {
    const filtered = v4.steps.filter(isPatchRecordStep);

    return filtered.length > 0 ? filtered : EMPTY_REGISTER_STEPS;
  }
  if (v4.kind === 'snapshot') {
    if (v4.registerSteps) return v4.registerSteps;
    const extracted = v4.inverted
      ? invertV4Steps(
          v4.after,
          extractRegisterSteps(v4.after, v4.before)
        ).filter(isPatchRecordStep)
      : extractRegisterSteps(v4.before, v4.after);

    return extracted.length > 0 ? extracted : EMPTY_REGISTER_STEPS;
  }

  if (v4.kind === 'inverse') {
    return v4.registerSteps ?? EMPTY_REGISTER_STEPS;
  }

  const out: V4RecordStep[] = [];
  const stack: V4Source[] = [v4];

  while (stack.length > 0) {
    const cur = getDefined(stack.pop());

    if (cur.kind === 'concat') {
      stack.push(cur.right, cur.left);
    } else {
      for (const step of collectRecordStepsFromV4Source(cur)) out.push(step);
    }
  }

  return out.length > 0 ? out : EMPTY_REGISTER_STEPS;
};

/** @internal */
export const getV4RecordSteps = (
  change: DocumentChange
): readonly V4RecordStep[] =>
  collectRecordStepsFromV4Source(requireState(change).v4);

/** @internal */
export const hasV4RecordSteps = (change: DocumentChange): boolean =>
  getV4RecordSteps(change).length > 0;

const cloneChange = (
  change: DocumentChange,
  overrides: Readonly<{
    records?: RecordOps;
    v4?: V4Source;
  }> = {}
): DocumentChange => {
  const state = requireState(change);
  const nextV4 = overrides.v4 ?? state.v4;
  const nextRecords = overrides.records ?? state.records;

  const cloned =
    state.projection === null
      ? constructDocumentChange({
          createRoots: change.createRoots,
          deleteRoots: change.deleteRoots,
          records: nextRecords,
          unbound: true,
          v4: nextV4,
        })
      : constructDocumentChange({
          createRoots: change.createRoots,
          deleteRoots: change.deleteRoots,
          primary: state.projection.primary,
          primaryClassification: state.primaryClassification,
          records: nextRecords,
          rootClassifications: state.rootClassifications,
          roots: state.projection.roots,
          v4: nextV4,
        });

  const splitRightBiasAt = SPLIT_RIGHT_BIAS_AT.get(change);

  if (splitRightBiasAt) SPLIT_RIGHT_BIAS_AT.set(cloned, splitRightBiasAt);

  return cloned;
};

const snapshotV4Source = (v4: V4Source): V4Source => {
  if (v4.kind === 'authoritative' || v4.kind === 'heuristic') {
    return Object.isFrozen(v4.steps)
      ? v4
      : { ...v4, steps: Object.freeze([...v4.steps]) };
  }
  if (
    (v4.kind === 'none' || v4.kind === 'snapshot' || v4.kind === 'inverse') &&
    v4.registerSteps &&
    !Object.isFrozen(v4.registerSteps)
  ) {
    return { ...v4, registerSteps: Object.freeze([...v4.registerSteps]) };
  }

  return v4;
};

/**
 * Return a new immutable `DocumentChange` carrying an explicit `V4Source`.
 *
 * @internal
 */
export const withDocumentChangeV4 = (
  change: DocumentChange,
  v4: V4Source
): DocumentChange => cloneChange(change, { v4: snapshotV4Source(v4) });

const replaceRecordSteps = (
  change: DocumentChange,
  transform: (steps: readonly V4RecordStep[]) => readonly V4RecordStep[]
): DocumentChange => {
  const state = requireState(change);
  const existing = getV4RecordSteps(change);

  if (existing.length === 0) return change;
  const nextRecs = transform(existing);

  if (
    nextRecs.length === existing.length &&
    nextRecs.every((step, i) => step === existing[i])
  ) {
    return change;
  }

  if (state.v4.kind === 'none') {
    if (
      state.projection === null &&
      nextRecs.length === 0 &&
      state.records.size === 0
    ) {
      return DocumentChange.empty;
    }

    return cloneChange(change, { v4: createNoneV4Source(nextRecs) });
  }

  if (state.v4.kind === 'snapshot' || state.v4.kind === 'inverse') {
    return cloneChange(change, {
      v4: {
        ...state.v4,
        registerSteps:
          nextRecs.length > 0
            ? Object.freeze([...nextRecs])
            : EMPTY_REGISTER_STEPS,
      },
    });
  }

  const allSteps = getV4Steps(change);

  if (allSteps === null) {
    return cloneChange(change, { v4: createNoneV4Source(nextRecs) });
  }
  const docSteps = allSteps.filter((step) => !isPatchRecordStep(step));
  const nextSteps = [...docSteps, ...nextRecs];

  if (
    state.projection === null &&
    nextSteps.length === 0 &&
    state.records.size === 0
  ) {
    return DocumentChange.empty;
  }

  return cloneChange(change, {
    v4: createMaterializedV4Source(
      nextSteps,
      isAuthoritativeV4Source(state.v4),
      isLoweredV4Source(state.v4)
    ),
  });
};

/** @internal */
export const mapDocumentChangeRecordSteps = (
  change: DocumentChange,
  mapStep: (step: V4RecordStep) => V4RecordStep | null
): DocumentChange =>
  replaceRecordSteps(change, (steps) => {
    const out: V4RecordStep[] = [];

    for (const step of steps) {
      const mapped = mapStep(step);

      if (mapped !== null) out.push(mapped);
    }

    return out;
  });

/** @internal */
export const filterDocumentChangeRegisterKeys = (
  change: DocumentChange,
  keepKey: (key: string) => boolean
): DocumentChange =>
  mapDocumentChangeRecordSteps(change, (step) =>
    step.recordSet !== V4_REGISTER_SET || keepKey(step.id) ? step : null
  );

/** @internal */
export const collapseHistoryRegisterSteps = (
  change: DocumentChange
): DocumentChange =>
  replaceRecordSteps(change, (steps) =>
    steps.length < 2
      ? steps
      : collapseHistoryRecordSteps(steps).filter(isPatchRecordStep)
  );

const flattenV4Source = (v4: V4Source): readonly V4Step[] | null => {
  if (v4.kind === 'authoritative' || v4.kind === 'heuristic') return v4.steps;
  if (v4.kind === 'none') return null;

  const out: V4Step[] = [];
  const stack: V4Source[] = [v4];

  while (stack.length > 0) {
    const cur = getDefined(stack.pop());

    if (cur.kind === 'concat') {
      stack.push(cur.right, cur.left);
      continue;
    }
    if (cur.kind === 'inverse') {
      const forwardSteps = getV4Steps(cur.forward);

      if (forwardSteps === null) return null;
      const docForwardSteps = forwardSteps.filter(
        (step) => !isPatchRecordStep(step)
      );

      try {
        const lookup = sparseBoundLookupForChange(cur.forward, cur.before);
        const inverted =
          docForwardSteps.length > 0
            ? invertV4Steps(cur.before, docForwardSteps, { lookup })
            : [];

        for (const step of inverted) out.push(step);
        if (cur.registerSteps) {
          for (const reg of cur.registerSteps) out.push(reg);
        }
      } catch {
        if (cur.authoritative) return null;
        try {
          const fallback = extractV4Between(
            cur.forward.apply(cur.before),
            cur.before
          ).filter((step) => !isPatchRecordStep(step));

          for (const step of fallback) out.push(step);
          if (cur.registerSteps) {
            for (const reg of cur.registerSteps) out.push(reg);
          }
        } catch {
          return null;
        }
      }
      continue;
    }
    if (cur.kind === 'none') return null;
    if (cur.kind === 'authoritative' || cur.kind === 'heuristic') {
      for (const step of cur.steps) out.push(step);
      continue;
    }
    try {
      if (cur.fromBuilder) countV4BuilderFallbackDiff();
      const extracted = cur.inverted
        ? invertV4Steps(
            cur.after,
            extractV4Between(cur.after, cur.before, {
              isSetValued: cur.isSetValued,
            }),
            { lookup: sparseSnapshotLookup(cur.after, cur.before) }
          )
        : extractV4Between(cur.before, cur.after, {
            isSetValued: cur.isSetValued,
          });

      if (cur.registerSteps) {
        for (const step of extracted) {
          if (!isPatchRecordStep(step)) out.push(step);
        }
        for (const reg of cur.registerSteps) out.push(reg);
      } else {
        for (const step of extracted) out.push(step);
      }
    } catch {
      return null;
    }
  }

  return Object.freeze(out);
};

const MATERIALIZED_V4_STEPS = new WeakMap<V4Source, readonly V4Step[]>();

const readV4Steps = (
  change: DocumentChange,
  authoritativeOnly: boolean
): readonly V4Step[] | null => {
  const { v4 } = requireState(change);

  if (v4.kind === 'authoritative') return v4.steps;
  if (authoritativeOnly && !isAuthoritativeV4Source(v4)) return null;
  if (v4.kind === 'heuristic') return v4.steps;
  if (v4.kind === 'none') return null;

  const cached = MATERIALIZED_V4_STEPS.get(v4);

  if (cached !== undefined) return cached;

  const flattened = flattenV4Source(v4);

  if (flattened === null) return null;
  MATERIALIZED_V4_STEPS.set(v4, flattened);

  return flattened;
};

const loweredRootsForBase = (
  change: DocumentChange,
  state: DocumentChangeState,
  base: JsonEditorValue | undefined,
  method: 'iterChangedRanges' | 'mapPosition'
): ReadonlyMap<string, RootChange> | null => {
  if (state.projection === null) {
    if (!base) {
      throw new Error(
        `DocumentChange.${method} requires options.base for an unbound v4 change.`
      );
    }

    return lowerV4Steps(getV4Steps(change) ?? [], base, change).roots;
  }
  if (base !== undefined) {
    const steps =
      state.v4.kind === 'snapshot' && state.v4.before === base
        ? null
        : getV4Steps(change);

    if (steps) return lowerV4Steps(steps, base, change).roots;
  }

  return null;
};

/** @internal */
export const getAuthoritativeV4Steps = (
  change: DocumentChange
): readonly V4Step[] | null => readV4Steps(change, true);

/** @internal */
export const getDocumentChangeLazyBefore = (
  change: DocumentChange
): JsonEditorValue | undefined => {
  const { v4 } = requireState(change);

  return v4.kind === 'snapshot' ? v4.before : undefined;
};

/** @internal */
export const getV4Steps = (change: DocumentChange): readonly V4Step[] | null =>
  readV4Steps(change, false);

/**
 * Construct an unbound V4 `DocumentChange` with explicit provenance.
 * Callers MUST declare whether the steps are authoritative (direct ops/wire) or
 * heuristic (extracted from snapshot diffs).
 *
 * @internal
 */
export const createV4DocumentChange = (
  steps: readonly V4Step[],
  options: Readonly<{ authoritative: boolean; records?: RecordOps }>
): DocumentChange => {
  const validated = assertV4Steps(steps);
  const { createRoots, deleteRoots } = v4RootLifecycle(validated);

  return constructDocumentChange({
    createRoots,
    deleteRoots,
    records: options.records ?? NO_RECORD_OPS,
    unbound: true,
    v4: createMaterializedV4Source(validated, options.authoritative),
  });
};

/** @internal */
export const createRegisterDocumentChange = (
  steps: readonly V4RecordStep[]
): DocumentChange => {
  if (steps.length === 0) return DocumentChange.empty;

  const validated = assertV4Steps(steps) as readonly V4RecordStep[];

  return createInternalDocumentChange(new Map(), {
    v4: createMaterializedV4Source(validated, true),
  });
};

/** @internal */
export const bindV4DocumentChange = (
  change: DocumentChange,
  base: JsonEditorValue,
  options?: Readonly<{ lookup?: ValueIdLookup; rebind?: boolean }>
): DocumentChange => {
  const state = requireState(change);
  const previousAfter =
    state.projection !== null && options?.rebind ? change.apply(base) : null;
  const steps =
    options?.rebind || state.projection === null
      ? getV4Steps(change)
      : materializedV4StepsOf(state.v4);

  if (state.projection !== null && (!options?.rebind || steps === null)) {
    return change;
  }

  const resolvedSteps = steps ?? [];
  const lowered = lowerV4Steps(resolvedSteps, base, change, options);
  const bound = createInternalDocumentChange(lowered.roots, {
    classifications: lowered.classifications,
    createRoots: lowered.createRoots,
    deleteRoots: lowered.deleteRoots,
    records: state.records,
    v4: createMaterializedV4Source(
      resolvedSteps,
      isAuthoritativeV4Source(state.v4),
      true
    ),
  });

  if (previousAfter !== null && !jsonEqual(previousAfter, bound.apply(base))) {
    throw new Error('V4 change targets do not match the committed document.');
  }

  const splitRightBiasAt = SPLIT_RIGHT_BIAS_AT.get(change);

  if (splitRightBiasAt) SPLIT_RIGHT_BIAS_AT.set(bound, splitRightBiasAt);

  return bound;
};

/** @internal */
export const documentChangeFromV4JSON = (
  json: DocumentChangeJson
): DocumentChange => {
  assertEditorJsonValue(json, 'DocumentChange v4 JSON');

  if (
    !isRecord(json) ||
    json.version !== 4 ||
    !Object.keys(json).every((key) =>
      ['records', 'steps', 'version'].includes(key)
    )
  ) {
    throw new Error('Invalid DocumentChange v4 JSON.');
  }

  const steps =
    json.steps === undefined
      ? []
      : deepFreeze(cloneJson(assertV4Steps(json.steps)));
  const records =
    json.records === undefined
      ? NO_RECORD_OPS
      : recordOpsFromJson(json.records);

  if (records.has(V4_REGISTER_SET) || records.has(V4_RECORD_META_SET)) {
    throw new Error(
      'Raw record writes for internal record sets are not allowed; use patch_record steps.'
    );
  }

  return createV4DocumentChange(steps, { authoritative: true, records });
};

/** @internal */
export const documentChangeToV4JSON = (
  change: DocumentChange
): DocumentChangeJson => {
  let steps = getV4Steps(change);
  const state = requireState(change);

  if (steps === null) {
    const hasRoots =
      state.projection !== null &&
      (state.projection.primary !== null || state.projection.roots.size > 0);

    if (!hasRoots) {
      steps = [
        ...[...change.createRoots].map((root): V4Step => ({
          op: 'create_root',
          root,
        })),
        ...[...change.deleteRoots].map((root): V4Step => ({
          op: 'delete_root',
          root,
        })),
        ...getV4RecordSteps(change),
      ];
    } else {
      throw new Error(
        'DocumentChange.toJSON requires v4 steps; construct from a builder, DocumentChange.between, or DocumentChange.fromJSON.'
      );
    }
  }

  return {
    ...(state.records.size > 0
      ? { records: recordOpsToJson(state.records) }
      : {}),
    ...(steps.length > 0 ? { steps: cloneValue(steps) } : {}),
    version: 4,
  };
};

/** @internal */
export const getInternalDocumentRootChange = (
  change: DocumentChange,
  root: string
) => {
  const { projection } = requireState(change);

  if (!projection) return undefined;

  return root === 'main'
    ? (projection.primary ?? undefined)
    : projection.roots.get(root);
};

/** @internal */
export const getInternalDocumentChangeRecords = (
  change: DocumentChange
): RecordOps => requireState(change).records;

type DocumentReplacementRun = Readonly<{
  from: number;
  fromAfter: number;
  to: number;
  toAfter: number;
}>;
const DOCUMENT_REPLACEMENT_RUNS = new WeakMap<
  DocumentChange,
  Map<string, readonly DocumentReplacementRun[]>
>();

const documentReplacementRuns = (
  change: DocumentChange,
  root: string
): readonly DocumentReplacementRun[] => {
  let roots = DOCUMENT_REPLACEMENT_RUNS.get(change);

  if (!roots) {
    roots = new Map();
    DOCUMENT_REPLACEMENT_RUNS.set(change, roots);
  }
  const cached = roots.get(root);

  if (cached) return cached;
  const compact = getInternalDocumentRootChange(change, root);

  if (!compact) return [];

  const runs: DocumentReplacementRun[] = [];
  let before = 0;
  let after = 0;

  for (let index = 0; index < compact.sections.length;) {
    let length = compact.sections[index];
    let inserted = compact.sections[index + 1];

    index += 2;
    while (
      inserted >= 0 &&
      index < compact.sections.length &&
      compact.sections[index + 1] >= 0
    ) {
      length += compact.sections[index];
      inserted += compact.sections[index + 1];
      index += 2;
    }
    if (length > 0 && inserted > 0) {
      runs.push({
        from: before,
        fromAfter: after,
        to: before + length,
        toAfter: after + inserted,
      });
    }
    before += length;
    after += inserted < 0 ? length : inserted;
  }
  const result = Object.freeze(runs);

  roots.set(root, result);

  return result;
};

const firstRunEndingAfter = (
  runs: readonly DocumentReplacementRun[],
  from: number
) => {
  let low = 0;
  let high = runs.length;

  while (low < high) {
    const middle = (low + high) >>> 1;

    if (runs[middle].to <= from) low = middle + 1;
    else high = middle;
  }

  return low;
};

/** @internal */
export const isDocumentRangeReplacementSlice = (
  change: DocumentChange,
  root: string,
  readRange: () => readonly [number, number]
) => {
  const runs = documentReplacementRuns(change, root);

  if (!runs.length) return false;
  const [first, second] = readRange();

  if (first === second) return false;
  const from = Math.min(first, second);
  const to = Math.max(first, second);
  const run = runs[firstRunEndingAfter(runs, from)];

  return Boolean(
    run && run.from <= from && run.to >= to && (run.from < from || run.to > to)
  );
};

/** @internal */
export const mapDocumentRangeReplacement = (
  change: DocumentChange,
  root: string,
  first: number,
  second: number,
  associations: readonly [-1 | 1, -1 | 1]
): readonly [number, number] | null => {
  if (first === second) return null;
  const compact = getInternalDocumentRootChange(change, root);

  if (!compact) return null;
  const runs = documentReplacementRuns(change, root);

  if (!runs.length) return null;

  const from = Math.min(first, second);
  const to = Math.max(first, second);
  const low = firstRunEndingAfter(runs, from);
  const firstRun = runs[low];

  if (!firstRun || firstRun.from >= to) return null;

  let start = firstRun.fromAfter;
  let end = firstRun.toAfter;

  for (
    let index = low + 1;
    index < runs.length && runs[index].from < to;
    index += 1
  ) {
    start = Math.min(start, runs[index].fromAfter);
    end = Math.max(end, runs[index].toAfter);
  }
  if (!(firstRun.from <= from && firstRun.to >= to)) {
    const mappedFirst = compact.mapPos(first, associations[0]);
    const mappedSecond = compact.mapPos(second, associations[1]);

    if (mappedFirst === null || mappedSecond === null) return null;
    start = Math.min(start, mappedFirst, mappedSecond);
    end = Math.max(end, mappedFirst, mappedSecond);
  }

  return first < second ? [start, end] : [end, start];
};

/** @internal */
export const getInternalDocumentChangeClassification = (
  change: DocumentChange,
  root: string
) => {
  const state = requireState(change);

  return root === 'main'
    ? (state.primaryClassification ?? undefined)
    : state.rootClassifications.get(root);
};

/** @internal */
export const mapInternalDocumentChangePosition = (
  change: DocumentChange,
  root: string,
  position: number,
  association: -1 | 1 = -1,
  track?: TrackMode
) =>
  change.mapPosition(position, {
    association: association === -1 ? 'backward' : 'forward',
    ...(root === 'main' ? {} : { root }),
    track,
  });

/** @internal */
export const hasInternalDocumentChangeRoot = (
  change: DocumentChange,
  root: string
) => getInternalDocumentRootChange(change, root) !== undefined;

/** @internal */
export const isInternalDocumentChangeNoop = (
  change: DocumentChange,
  value: JsonEditorValue
) => {
  if (
    change.createRoots.size !== 0 ||
    change.deleteRoots.size !== 0 ||
    getInternalDocumentChangeRecords(change).size !== 0
  ) {
    return false;
  }

  const registerSteps = getV4RecordSteps(change);

  if (registerSteps.length > 0) {
    const beforeRecords = getValueRecords(value);
    const only = registerSteps.length === 1 ? registerSteps[0] : undefined;

    if (only && only.action !== 'patch' && only.expectedWriteId === undefined) {
      if (only.action === 'put') return false;
      if (hasRecord(beforeRecords, only.recordSet, only.id)) return false;
    } else if (
      applyV4RecordSteps(beforeRecords, registerSteps) !== beforeRecords
    ) {
      return false;
    }
  }

  return [...getInternalDocumentChangeEntries(change)].every(
    ([root, rootChange]) => rootChange.isNoopOn(valueRootIndex(value, root))
  );
};

/** @internal */
export const isInternalRecordsOnlyChange = (change: DocumentChange) =>
  (getInternalDocumentChangeRecords(change).size > 0 ||
    hasV4RecordSteps(change)) &&
  change.createRoots.size === 0 &&
  change.deleteRoots.size === 0 &&
  getInternalDocumentChangeEntries(change).next().done === true;

/** @internal */
export const getInternalDocumentChangeRootKeys = (change: DocumentChange) =>
  Object.freeze(
    [...getInternalDocumentChangeEntries(change)].map(([root]) => root)
  );

/** @internal */
export const getInternalDocumentChangeRanges = (
  change: DocumentChange,
  root: string
) => {
  const ranges: Array<readonly [number, number, number, number]> = [];

  getInternalDocumentRootChange(change, root)?.iterChangedRanges((...range) => {
    ranges.push(Object.freeze(range));
  });

  return Object.freeze(ranges);
};

/** @internal */
export const mapInternalDocumentChangePoint = (
  change: DocumentChange,
  before: JsonEditorValue,
  after: JsonEditorValue,
  root: string,
  point: JsonPoint,
  association: -1 | 1
): JsonPoint | null => {
  if (change.deleteRoots.has(root)) return null;
  if (!hasInternalDocumentChangeRoot(change, root)) return point;

  try {
    const source = DocumentIndex.fromValue(valueRoot(before, root));
    const target = DocumentIndex.fromValue(valueRoot(after, root));
    const mapped = mapInternalDocumentChangePosition(
      change,
      root,
      source.positionAt(point),
      association
    );

    return mapped === null ? null : target.pointAt(mapped, association);
  } catch {
    return null;
  }
};

export function* getInternalDocumentChangeEntries(
  change: DocumentChange
): Generator<readonly [string, RootChange]> {
  const { projection } = requireState(change);

  if (!projection) return;
  if (projection.primary) yield ['main', projection.primary];
  yield* projection.roots;
}

export function* getInternalDocumentChangeClassificationEntries(
  change: DocumentChange
): Generator<readonly [string, DocumentChangeRootClassification]> {
  const state = requireState(change);

  if (state.primaryClassification) yield ['main', state.primaryClassification];
  yield* state.rootClassifications;
}

/** @internal */
export const isInternalTextOnlyDocumentChange = (
  change: DocumentChange
): boolean => {
  const roots = getInternalDocumentChangeRootKeys(change);
  const classifications = [
    ...getInternalDocumentChangeClassificationEntries(change),
  ];

  return (
    roots.length > 0 &&
    classifications.length === roots.length &&
    classifications.every(
      ([, kind]) => kind.text && !kind.properties && !kind.structure
    )
  );
};

/** @internal */
export const createInternalDocumentChange = (
  changes: ReadonlyMap<string, RootChange>,
  options: Readonly<{
    classifications?: ReadonlyMap<string, DocumentChangeRootClassification>;
    createRoots?: Iterable<string>;
    deleteRoots?: Iterable<string>;
    records?: RecordOps;
    v4?: V4Source;
  }> = {}
) => {
  const roots = new Map(changes);
  const classifications = new Map(options.classifications);
  const primary = roots.get('main') ?? null;
  const primaryClassification = classifications.get('main') ?? null;

  roots.delete('main');
  classifications.delete('main');

  return constructDocumentChange({
    createRoots: options.createRoots,
    deleteRoots: options.deleteRoots,
    primary,
    primaryClassification,
    records: options.records,
    rootClassifications: classifications,
    roots,
    v4: options.v4,
  });
};

/** @internal */
export const withDocumentChangeRecords = (
  change: DocumentChange,
  records: RecordOps
) => {
  const state = requireState(change);

  if (
    state.records === records ||
    (state.records.size === 0 && records.size === 0)
  ) {
    return change;
  }

  return cloneChange(change, { records });
};

/** @internal */
export const filterDocumentChangeRecordSets = (
  change: DocumentChange,
  keep: (set: string) => boolean,
  keepStep: (step: V4RecordStep) => boolean = (step) => keep(step.recordSet),
  keepEntry?: (set: string, id: string, value: string | null) => boolean
): DocumentChange => {
  const currentRecords = getInternalDocumentChangeRecords(change);
  const filteredRaw =
    currentRecords.size === 0
      ? change
      : withDocumentChangeRecords(
          change,
          filterRecordOps(currentRecords, keep, keepEntry)
        );

  return replaceRecordSteps(filteredRaw, (steps) => steps.filter(keepStep));
};

/** @internal */
export const withoutRetainedRecordSets = (
  change: DocumentChange,
  recordSets: ReadonlyMap<
    string,
    Readonly<{
      history?: 'retain' | 'undo';
      namedBy?: Readonly<{ set: string }>;
    }>
  >
): DocumentChange => {
  const patchedSets = new Set<string>();

  for (const step of getV4RecordSteps(change)) {
    if (step.action === 'patch') patchedSets.add(step.recordSet);
  }

  return filterDocumentChangeRecordSets(
    change,
    (set) => recordSets.get(set)?.history !== 'retain',
    (step) => {
      const spec = recordSets.get(step.recordSet);

      if (spec?.history !== 'retain') return true;

      return (
        step.action === 'put' &&
        spec.namedBy !== undefined &&
        patchedSets.has(spec.namedBy.set)
      );
    },
    (set, _id, value) => {
      const spec = recordSets.get(set);

      return (
        value !== null &&
        spec?.namedBy !== undefined &&
        patchedSets.has(spec.namedBy.set)
      );
    }
  );
};

/** @internal */
export const filterDocumentChangeRoots = (
  change: DocumentChange,
  keep: (root: string) => boolean
) =>
  createInternalDocumentChange(
    new Map(
      [...getInternalDocumentChangeEntries(change)].filter(([root]) =>
        keep(root)
      )
    ),
    {
      classifications: new Map(
        [...getInternalDocumentChangeClassificationEntries(change)].filter(
          ([root]) => keep(root)
        )
      ),
      createRoots: [...change.createRoots].filter(keep),
      deleteRoots: [...change.deleteRoots].filter(keep),
      records: getInternalDocumentChangeRecords(change),
    }
  );

const collectPropertyOnlyWrites = (
  change: DocumentChange,
  value: JsonEditorValue,
  elementsOnly: boolean
): ReadonlyArray<
  Readonly<{ keys: readonly string[]; path: readonly number[]; root: string }>
> | null => {
  if (change.createRoots.size > 0 || change.deleteRoots.size > 0) return null;

  const writes: Array<
    Readonly<{ keys: readonly string[]; path: readonly number[]; root: string }>
  > = [];

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    let index: DocumentIndex | undefined;
    let position = 0;

    for (let at = 0; at < rootChange.sections.length; at += 2) {
      const length = getDefined(rootChange.sections[at]);
      const inserted = getDefined(rootChange.sections[at + 1]);

      if (inserted >= 0) return null;
      if (inserted === PROPERTY_SECTION_LENGTH) {
        index ??= valueRootIndex(value, root);
        const node = invertiblePropertyNode(index, position, length);

        if (!node || (elementsOnly && node.kind !== 'element')) return null;
        if (!elementsOnly) {
          const modifications = rootChange.data[
            at / 2
          ] as readonly PropertyModification[];
          const keys = [...new Set(modifications.map(({ key }) => key))].sort();

          writes.push(
            Object.freeze({ keys: Object.freeze(keys), path: node.path, root })
          );
        }
      }
      position += length;
    }
  }

  return writes;
};

/** @internal */
export const documentChangeWritesOnlyElementProperties = (
  change: DocumentChange,
  value: JsonEditorValue
) =>
  [...getInternalDocumentChangeRecords(change).values()].every(
    (set) => set.size === 0
  ) && collectPropertyOnlyWrites(change, value, true) !== null;

/** @internal */
export const documentChangePropertyOnlyWrites = (
  change: DocumentChange,
  value: JsonEditorValue
) => collectPropertyOnlyWrites(change, value, false);

/** @internal */
export const collapseDocumentElementPropertyWrites = (
  change: DocumentChange,
  value: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver,
  { textLeaves = false }: Readonly<{ textLeaves?: boolean }> = {}
) =>
  createInternalDocumentChange(
    new Map(
      [...getInternalDocumentChangeEntries(change)].map(
        ([root, rootChange]) =>
          [
            root,
            collapseElementPropertyWrites(
              rootChange,
              valueRootIndex(value, root),
              isSetValued,
              root === 'main' ? null : root,
              textLeaves
            ),
          ] as const
      )
    ),
    {
      createRoots: change.createRoots,
      deleteRoots: change.deleteRoots,
      records: getInternalDocumentChangeRecords(change),
    }
  );

const mapBoundRootChanges = (
  change: DocumentChange,
  mapRoot: (root: string, rootChange: RootChange) => RootChange
): DocumentChange => {
  const nextRoots = new Map<string, RootChange>();
  let changed = false;

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    const next = mapRoot(root, rootChange);

    if (next !== rootChange) changed = true;
    nextRoots.set(root, next);
  }
  if (!changed) return change;

  const state = requireState(change);
  const result = createInternalDocumentChange(nextRoots, {
    classifications: new Map(
      getInternalDocumentChangeClassificationEntries(change)
    ),
    createRoots: change.createRoots,
    deleteRoots: change.deleteRoots,
    records: state.records,
    v4: state.v4,
  });
  const splitRightBiasAt = SPLIT_RIGHT_BIAS_AT.get(change);

  if (splitRightBiasAt) SPLIT_RIGHT_BIAS_AT.set(result, splitRightBiasAt);

  return result;
};

/** @internal */
export const bindDocumentChangeNodeKeys = (
  change: DocumentChange,
  target: JsonEditorValue,
  nodeKeyAt: (root: string, path: readonly number[]) => NodeKey | null
) =>
  mapBoundRootChanges(change, (root, rootChange) =>
    rootChange.withInsertedNodeKeys(valueRootIndex(target, root), (path) =>
      nodeKeyAt(root, path)
    )
  );

const touchedRootsOf = (change: DocumentChange) =>
  new Set([
    ...[...getInternalDocumentChangeEntries(change)].map(([root]) => root),
    ...change.createRoots,
    ...change.deleteRoots,
  ]);

const rootsComposeRebuilds = (
  first: DocumentChange,
  second: DocumentChange
): ReadonlySet<string> => {
  if (
    first.createRoots.size === 0 &&
    first.deleteRoots.size === 0 &&
    second.createRoots.size === 0 &&
    second.deleteRoots.size === 0
  ) {
    return EMPTY_ROOT_SET;
  }

  const secondRoots = touchedRootsOf(second);

  return new Set(
    [...touchedRootsOf(first)].filter(
      (root) =>
        secondRoots.has(root) &&
        (first.createRoots.has(root) ||
          first.deleteRoots.has(root) ||
          second.createRoots.has(root) ||
          second.deleteRoots.has(root))
    )
  );
};

const composeV4Sources = (
  first: DocumentChange,
  second: DocumentChange
): V4Source => {
  const aState = requireState(first);
  const bState = requireState(second);
  const aNoContent = first.empty || isInternalRecordsOnlyChange(first);
  const bNoContent = second.empty || isInternalRecordsOnlyChange(second);
  const a = aState.v4;
  const b = bState.v4;

  if (a.kind === 'none' && b.kind === 'none') {
    return createNoneV4Source([
      ...collectRecordStepsFromV4Source(a),
      ...collectRecordStepsFromV4Source(b),
    ]);
  }
  if (a.kind === 'none') {
    const aRegs = collectRecordStepsFromV4Source(a);

    if (aNoContent) {
      if (aRegs.length > 0) {
        return {
          authoritative: isAuthoritativeV4Source(b),
          ...(isLoweredV4Source(b) ? { fromLoweredV4: true } : {}),
          kind: 'concat',
          left: createMaterializedV4Source(aRegs, true),
          right: b,
        };
      }

      return aState.records.size > 0 || first.empty
        ? b
        : createNoneV4Source(collectRecordStepsFromV4Source(b));
    }

    return createNoneV4Source([...aRegs, ...collectRecordStepsFromV4Source(b)]);
  }
  if (b.kind === 'none') {
    const bRegs = collectRecordStepsFromV4Source(b);

    if (bNoContent) {
      if (bRegs.length > 0) {
        return {
          authoritative: isAuthoritativeV4Source(a),
          ...(isLoweredV4Source(a) ? { fromLoweredV4: true } : {}),
          kind: 'concat',
          left: a,
          right: createMaterializedV4Source(bRegs, true),
        };
      }

      return bState.records.size > 0 || second.empty
        ? a
        : createNoneV4Source(collectRecordStepsFromV4Source(a));
    }

    return createNoneV4Source([...collectRecordStepsFromV4Source(a), ...bRegs]);
  }

  if (
    a.kind === 'snapshot' &&
    b.kind === 'snapshot' &&
    !a.inverted &&
    !b.inverted &&
    isSameLazyDocumentValue(a.after, b.before)
  ) {
    const registerSteps =
      a.registerSteps !== undefined || b.registerSteps !== undefined
        ? Object.freeze([
            ...collectRecordStepsFromV4Source(a),
            ...collectRecordStepsFromV4Source(b),
          ])
        : undefined;

    return {
      after: b.after,
      before: a.before,
      ...(a.fromBuilder || b.fromBuilder ? { fromBuilder: true } : {}),
      isSetValued: a.isSetValued ?? b.isSetValued,
      ...(registerSteps !== undefined ? { registerSteps } : {}),
      kind: 'snapshot',
    };
  }

  const bothAuth =
    (aNoContent || isAuthoritativeV4Source(a)) &&
    (bNoContent || isAuthoritativeV4Source(b));
  const bothLowered =
    (aNoContent || isLoweredV4Source(a)) &&
    (bNoContent || isLoweredV4Source(b));

  return {
    authoritative: bothAuth,
    ...(bothLowered ? { fromLoweredV4: true } : {}),
    kind: 'concat',
    left: a,
    right: b,
  };
};

export class DocumentChange {
  static readonly empty = new DocumentChange({});

  readonly createRoots: ReadonlySet<string>;
  readonly deleteRoots: ReadonlySet<string>;
  readonly #state: DocumentChangeState;

  private constructor(input: DocumentChangeInput) {
    this.createRoots = freezeReadonlySet(input.createRoots ?? []);
    this.deleteRoots = freezeReadonlySet(input.deleteRoots ?? []);

    for (const root of this.createRoots) assertNamedDocumentRootKey(root);
    for (const root of this.deleteRoots) assertDeletableRoot(root);
    for (const root of this.createRoots) {
      if (this.deleteRoots.has(root)) {
        throw new Error(`Invalid created root ${root}.`);
      }
    }

    const primary =
      input.primary && !input.primary.empty ? input.primary : null;
    const roots = freezeReadonlyMap(
      [...(input.roots ?? [])]
        .filter(([, change]) => !change.empty)
        .map(([root, change]) => {
          if (this.deleteRoots.has(root)) assertDeletableRoot(root);
          else assertNamedDocumentRootKey(root);

          return [root, change] as const;
        })
    );
    const primaryClassification =
      primary && input.primaryClassification
        ? freezeRootClassification('main', input.primaryClassification)
        : null;
    const rootClassifications = freezeReadonlyMap(
      [...(input.rootClassifications ?? [])]
        .filter(([root]) => roots.has(root))
        .map(([root, classification]) => {
          if (this.deleteRoots.has(root)) assertDeletableRoot(root);
          else assertNamedDocumentRootKey(root);

          return [
            root,
            freezeRootClassification(root, classification),
          ] as const;
        })
    );

    const records = freezeReadonlyMap(
      [...(input.records ?? NO_RECORD_OPS)]
        .filter(([, writes]) => writes.size > 0)
        .map(([set, writes]) => {
          assertOwnKeyName(set);

          return [set, freezeReadonlyMap(writes)] as const;
        })
    );

    this.#state = {
      primaryClassification,
      projection: input.unbound ? null : Object.freeze({ primary, roots }),
      records: records.size === 0 ? NO_RECORD_OPS : records,
      rootClassifications,
      v4: input.v4 ?? NONE_V4_SOURCE,
    };
    Object.freeze(this);
  }

  static {
    constructDocumentChange = (input) => new DocumentChange(input);
    readDocumentChangeState = (change) =>
      #state in change ? change.#state : undefined;
  }

  static between(before: JsonEditorValue, after: JsonEditorValue) {
    return documentChangeBetween(before, after, {});
  }

  get empty(): boolean {
    const state = this.#state;

    if (state.projection === null) {
      const steps = getV4Steps(this) ?? [];

      return steps.length === 0 && state.records.size === 0;
    }

    return (
      state.projection.primary === null &&
      state.projection.roots.size === 0 &&
      state.records.size === 0 &&
      this.createRoots.size === 0 &&
      this.deleteRoots.size === 0 &&
      !hasV4RecordSteps(this)
    );
  }

  static isDocumentChange(value: unknown): value is DocumentChange {
    if (value instanceof DocumentChange && #state in value) return true;

    try {
      if (
        !isRecord(value) ||
        typeof value.empty !== 'boolean' ||
        Object.hasOwn(value, 'changes') ||
        Object.hasOwn(value, 'classifications') ||
        Object.hasOwn(value, 'primary') ||
        Object.hasOwn(value, 'primaryClassification') ||
        Object.hasOwn(value, 'preserveEmptyRoots') ||
        Object.hasOwn(value, 'records') ||
        Object.hasOwn(value, 'rootClassifications') ||
        Object.hasOwn(value, 'roots') ||
        !hasFunctions(value, [
          'apply',
          'compose',
          'invert',
          'iterChangedRanges',
          'mapPosition',
          'toJSON',
        ])
      ) {
        return false;
      }

      const createRoots = readStructuralSet(value.createRoots);
      const deleteRoots = readStructuralSet(value.deleteRoots);

      if (!createRoots || !deleteRoots) return false;

      const advertised = Reflect.apply(
        value.toJSON as () => unknown,
        value,
        []
      );
      const decoded = DocumentChange.fromJSON(advertised as DocumentChangeJson);

      return (
        jsonEqual(advertised, decoded.toJSON()) &&
        jsonEqual(createRoots, [...decoded.createRoots]) &&
        jsonEqual(deleteRoots, [...decoded.deleteRoots]) &&
        decoded.empty === value.empty
      );
    } catch {
      return false;
    }
  }

  static fromJSON(json: DocumentChangeJson) {
    return documentChangeFromV4JSON(json);
  }

  compose(other: DocumentChange, value?: JsonEditorValue): DocumentChange {
    const otherState = requireState(other);

    if (this.empty) return other;
    if (other.empty) return this;

    if (this.#state.projection === null || otherState.projection === null) {
      const leftSteps = getV4Steps(this);
      const rightSteps = getV4Steps(other);

      if (leftSteps !== null && rightSteps !== null) {
        const compacted = compactV4Steps([...leftSteps, ...rightSteps]);
        const composedRecords = composeRecordOps(
          this.#state.records,
          otherState.records
        );

        if (compacted.length === 0 && composedRecords.size === 0) {
          return DocumentChange.empty;
        }

        return createV4DocumentChange(compacted, {
          authoritative:
            isAuthoritativeV4Source(this.#state.v4) &&
            isAuthoritativeV4Source(otherState.v4),
          records: composedRecords,
        });
      }
      if (!value) {
        throw new Error(
          'Composing an unbound v4 change with a bound change without v4 steps requires the source value.'
        );
      }

      const boundLeft = bindV4DocumentChange(this, value);
      const boundRight = bindV4DocumentChange(other, boundLeft.apply(value));

      return boundLeft.compose(boundRight, value);
    }

    const rebuilt = rootsComposeRebuilds(this, other);
    const records = composeRecordOps(this.#state.records, otherState.records);
    const changes = new Map<string, RootChange>();
    const classifications = new Map<string, DocumentChangeRootClassification>();
    const createRoots = new Set(
      [...this.createRoots, ...other.createRoots].filter(
        (root) => !rebuilt.has(root)
      )
    );
    const deleteRoots = new Set(
      [...this.deleteRoots, ...other.deleteRoots].filter(
        (root) => !rebuilt.has(root)
      )
    );

    if (rebuilt.size > 0 && !value) {
      throw new Error(
        `Composing overlapping lifecycle changes for root ${[...rebuilt][0]} requires the source value.`
      );
    }

    const rebuiltState =
      rebuilt.size > 0 && value
        ? {
            after: applyDocumentChangeValue(
              other,
              applyDocumentChangeValue(this, value)
            ),
            before: value,
          }
        : null;
    const roots = new Set([
      ...[...getInternalDocumentChangeEntries(this)].map(([root]) => root),
      ...[...getInternalDocumentChangeEntries(other)].map(([root]) => root),
      ...rebuilt,
    ]);

    for (const root of roots) {
      if (rebuiltState && rebuilt.has(root)) {
        const beforeDoc = valueRootIndex(rebuiltState.before, root);
        const afterDoc = valueRootIndex(rebuiltState.after, root);
        const change = RootChange.betweenChangedBlocks(beforeDoc, afterDoc, {
          root,
        });
        const existed = Object.hasOwn(rebuiltState.before.roots ?? {}, root);
        const exists = Object.hasOwn(rebuiltState.after.roots ?? {}, root);

        if (!change.empty) {
          changes.set(root, change);
          classifications.set(
            root,
            classifyRootChange(change, beforeDoc, afterDoc)
          );
        }
        if (!existed && exists) createRoots.add(root);
        if (existed && !exists) deleteRoots.add(root);
        continue;
      }

      const first = getInternalDocumentRootChange(this, root);
      const second = getInternalDocumentRootChange(other, root);
      const change =
        first && second ? first.compose(second) : (first ?? second);

      if (change && !change.empty) {
        changes.set(root, change);
        const classification = first
          ? second
            ? undefined
            : getInternalDocumentChangeClassification(this, root)
          : getInternalDocumentChangeClassification(other, root);

        if (classification) classifications.set(root, classification);
      }

      if (
        rebuiltState &&
        root !== 'main' &&
        !Object.hasOwn(rebuiltState.before.roots ?? {}, root) &&
        !deleteRoots.has(root)
      ) {
        createRoots.add(root);
      }
    }

    const composedV4 = composeV4Sources(this, other);
    const composed = createInternalDocumentChange(changes, {
      classifications,
      createRoots,
      deleteRoots,
      records,
      v4: composedV4,
    });

    return composed.empty ? DocumentChange.empty : composed;
  }

  iterChangedRanges(
    visit: (
      root: string | null,
      fromA: number,
      toA: number,
      fromB: number,
      toB: number
    ) => void,
    options: DocumentChangeIterChangedRangesOptions = {}
  ) {
    const roots =
      loweredRootsForBase(
        this,
        this.#state,
        options.base,
        'iterChangedRanges'
      ) ?? getInternalDocumentChangeEntries(this);

    for (const [root, change] of roots) {
      change.iterChangedRanges((...range) => {
        visit(root === 'main' ? null : root, ...range);
      });
    }
  }

  mapPosition<TRoot extends string = string>(
    position: number,
    options: DocumentChangeMapPositionOptions<TRoot> = {}
  ) {
    if (options.root !== undefined) {
      assertNamedDocumentRootKey(options.root);
    }
    const root = options.root ?? 'main';

    if (this.deleteRoots.has(root)) return null;

    const lowered = loweredRootsForBase(
      this,
      this.#state,
      options.base,
      'mapPosition'
    );
    const change = lowered
      ? lowered.get(root)
      : getInternalDocumentRootChange(this, root);

    return change
      ? change.mapPos(
          position,
          options.association === 'forward' ? 1 : -1,
          options.track
        )
      : position;
  }

  apply<T extends JsonEditorValue>(value: T): T {
    const isUnbound = this.#state.projection === null;
    const target = isUnbound ? bindV4DocumentChange(this, value) : this;
    const applied: Record<string, unknown> = applyDocumentChangeValue(
      target,
      value
    );

    for (const key of Object.keys(applied)) {
      if (key !== 'roots' || !isRecord(applied.roots)) {
        freezeAppliedRoot(applied, key, value, () =>
          rootIndexOf(value, key as 'children')
        );
        continue;
      }
      if (applied.roots === value.roots) {
        if (Object.isFrozen(value.roots)) continue;
        const clonedRoots: Record<string, unknown> = {};

        for (const root of visitRootNames(value.roots)) {
          if (lazyRootOf(value.roots, root)) {
            copyRoot(clonedRoots, root, value.roots, root);
          } else {
            const sourceRoot = readNamedRootChildren(value.roots, root);

            clonedRoots[root] =
              sourceRoot && !Object.isFrozen(sourceRoot)
                ? cloneValue(sourceRoot)
                : sourceRoot;
          }
        }
        applied.roots = clonedRoots;
      }
      const named = applied.roots as Record<string, unknown>;

      for (const root of visitRootNames(named)) {
        freezeAppliedRoot(named, root, value.roots, () =>
          valueRootIndex(value, root)
        );
      }
      Object.freeze(named);
    }

    const nextRecords = getValueRecords(applied);
    const recordStoreChanged = nextRecords !== getValueRecords(value);

    if (
      showsValueRecords(value) ||
      (isUnbound && hasV4RecordSteps(this) && recordStoreChanged)
    ) {
      if (value.records !== undefined && !recordStoreChanged) {
        applied.records = value.records;
        withValueRecords(applied, nextRecords);
      } else {
        showValueRecords(applied, nextRecords);
      }
    }

    return Object.freeze(applied) as T;
  }

  invert(value: JsonEditorValue) {
    return invertDocumentChangeWithMint(this, value);
  }

  toJSON(): DocumentChangeJson {
    return documentChangeToV4JSON(this);
  }
}

const createSparseDocLookup = (
  value: JsonEditorValue,
  visitRoots: (
    collectTouched: (root: string, from: number, to: number) => void
  ) => void
): ValueIdLookup => {
  let localMap: Map<string, ValueElementLocation> | null = null;

  return (id) => {
    if (localMap === null) {
      const built = new Map<string, ValueElementLocation>();
      const visitedByRoot = new Map<string, Set<number>>();
      const indexByRoot = new Map<string, DocumentIndex>();
      const collectIds = (
        root: string,
        node: JsonNode,
        path: readonly number[]
      ) => {
        if (!isElementNode(node)) return;
        if (typeof node.id === 'string' && node.id.length > 0) {
          built.set(node.id, { path, root });
        }
        for (let i = 0; i < node.children.length; i += 1) {
          const child = node.children[i];

          if (child) collectIds(root, child, [...path, i]);
        }
      };

      visitRoots((root, from, to) => {
        let docIndex = indexByRoot.get(root);

        if (!docIndex) {
          docIndex = valueRootIndex(value, root);
          indexByRoot.set(root, docIndex);
        }
        let visitedTop = visitedByRoot.get(root);

        if (!visitedTop) {
          visitedTop = new Set();
          visitedByRoot.set(root, visitedTop);
        }
        const lo = Math.max(0, Math.min(from, docIndex.length));
        const hi = Math.max(lo, Math.min(to, docIndex.length));

        for (const entry of docIndex.nodeRangesTouching(lo, hi)) {
          if (entry.path.length !== 1) continue;
          const topIdx = entry.path[0];

          if (topIdx === undefined || visitedTop.has(topIdx)) continue;
          visitedTop.add(topIdx);
          collectIds(root, docIndex.node([topIdx]), [topIdx]);
        }
      });
      localMap = built;
    }

    return localMap.get(id) ?? null;
  };
};

const sparseSnapshotLookup = (
  baseValue: JsonEditorValue,
  otherValue: JsonEditorValue
): ValueIdLookup => {
  let localMap: Map<string, ValueElementLocation> | null = null;

  return (id) => {
    if (localMap === null) {
      const built = new Map<string, ValueElementLocation>();
      const collectIds = (
        root: string,
        node: JsonNode,
        path: readonly number[]
      ) => {
        if (!isElementNode(node)) return;
        if (typeof node.id === 'string' && node.id.length > 0) {
          built.set(node.id, { path, root });
        }
        for (let i = 0; i < node.children.length; i += 1) {
          const child = node.children[i];

          if (child) collectIds(root, child, [...path, i]);
        }
      };

      const visitRoot = (root: string) => {
        if (
          root === 'main'
            ? isSameLazyRoot(baseValue, otherValue, 'children')
            : isSameLazyRoot(baseValue.roots, otherValue.roots, root)
        ) {
          return;
        }
        const hasOther =
          root === 'main' ||
          Boolean(otherValue.roots && Object.hasOwn(otherValue.roots, root));

        if (!hasOther) return;
        const baseIdx = valueRootIndex(baseValue, root);
        const otherIdx = valueRootIndex(otherValue, root);

        for (const [fromBase, toBase] of baseIdx.changedChildren(otherIdx)) {
          for (let topIdx = fromBase; topIdx < toBase; topIdx += 1) {
            const topNode = baseIdx.child(topIdx);

            if (topNode) collectIds(root, topNode, [topIdx]);
          }
        }
      };

      visitRoot('main');
      if (baseValue.roots !== otherValue.roots && baseValue.roots) {
        for (const root of visitRootNames(baseValue.roots)) {
          visitRoot(root);
        }
      }
      localMap = built;
    }

    return localMap.get(id) ?? null;
  };
};

const sparseBoundLookupForChange = (
  change: DocumentChange,
  value: JsonEditorValue
): ValueIdLookup =>
  createSparseDocLookup(value, (collectTouched) => {
    for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
      rootChange.iterChangedRanges((fromBefore, toBefore) =>
        collectTouched(root, fromBefore, toBefore)
      );
    }
  });

/** @internal */
export const invertDocumentChangeWithMint = (
  change: DocumentChange,
  value: JsonEditorValue,
  mintWriteId?: () => string
): DocumentChange => {
  const state = requireState(change);
  const invertedRecords = invertRecordOps(
    getValueRecords(value),
    state.records
  );

  if (state.projection === null) {
    const steps = getV4Steps(change) ?? [];

    return createV4DocumentChange(
      invertV4Steps(value, steps, { mintWriteId }),
      {
        authoritative: isAuthoritativeV4Source(state.v4),
        records: invertedRecords,
      }
    );
  }

  const deleteRoots = new Set([
    ...change.createRoots,
    ...[...getInternalDocumentChangeEntries(change)]
      .map(([root]) => root)
      .filter(
        (root) => root !== 'main' && !Object.hasOwn(value.roots ?? {}, root)
      ),
  ]);
  const createRoots = [...change.deleteRoots].filter((root) =>
    Object.hasOwn(value.roots ?? {}, root)
  );
  const changes = new Map(
    [...getInternalDocumentChangeEntries(change)].map(([root, rootChange]) => [
      root,
      rootChange.invert(valueRootIndex(value, root)),
    ])
  );

  for (const root of createRoots) {
    const restore = RootChange.betweenChangedBlocks(
      DocumentIndex.fromValue([]),
      DocumentIndex.fromValue(valueRoot(value, root))
    );

    if (restore.empty) changes.delete(root);
    else changes.set(root, restore);
  }

  let invertedV4: V4Source = NONE_V4_SOURCE;
  const { v4 } = state;

  if (
    v4.kind === 'authoritative' ||
    v4.kind === 'heuristic' ||
    v4.kind === 'concat' ||
    v4.kind === 'inverse'
  ) {
    const materialized = materializedV4StepsOf(v4);
    const sparseInv = materialized
      ? (() => {
          try {
            return invertV4StepsIfSparse(value, materialized, {
              lookup: sparseBoundLookupForChange(change, value),
              mintWriteId,
            });
          } catch {
            return null;
          }
        })()
      : null;

    if (sparseInv !== null) {
      invertedV4 = createMaterializedV4Source(
        sparseInv,
        isAuthoritativeV4Source(v4),
        isLoweredV4Source(v4)
      );
    } else {
      const forwardRegs = getV4RecordSteps(change);
      const invertedRegs =
        forwardRegs.length > 0
          ? Object.freeze(
              invertV4RecordSteps(
                getValueRecords(value),
                forwardRegs,
                mintWriteId
              )
            )
          : undefined;

      invertedV4 = {
        authoritative: isAuthoritativeV4Source(v4),
        before: value,
        forward: change,
        ...(isLoweredV4Source(v4) ? { fromLoweredV4: true } : {}),
        ...(invertedRegs && invertedRegs.length > 0
          ? { registerSteps: invertedRegs }
          : {}),
        kind: 'inverse',
      };
    }
  } else if (v4.kind === 'snapshot') {
    const matchesBefore = isSameLazyDocumentValue(value, v4.before);
    const snapBefore = matchesBefore ? v4.before : value;
    const snapAfter = matchesBefore ? v4.after : change.apply(value);
    const invRegSteps = v4.registerSteps
      ? Object.freeze(
          invertV4RecordSteps(
            getValueRecords(value),
            v4.registerSteps,
            mintWriteId
          )
        )
      : undefined;

    if (mintWriteId && hasV4RecordSteps(change)) {
      const forwardSteps = matchesBefore
        ? getV4Steps(change)
        : [
            ...extractV4Between(snapBefore, snapAfter, {
              isSetValued: v4.isSetValued,
            }).filter((step) => !isPatchRecordStep(step)),
            ...(v4.registerSteps ??
              extractRegisterSteps(snapBefore, snapAfter)),
          ];

      if (forwardSteps) {
        try {
          invertedV4 = createMaterializedV4Source(
            invertV4Steps(value, forwardSteps, { mintWriteId }),
            false
          );
        } catch {
          invertedV4 = {
            after: snapBefore,
            before: snapAfter,
            ...(matchesBefore && v4.inverted ? {} : { inverted: true }),
            ...(v4.isSetValued ? { isSetValued: v4.isSetValued } : {}),
            ...(invRegSteps && invRegSteps.length > 0
              ? { registerSteps: invRegSteps }
              : {}),
            kind: 'snapshot',
          };
        }
      }
    } else {
      invertedV4 = {
        after: snapBefore,
        before: snapAfter,
        ...(matchesBefore && v4.inverted ? {} : { inverted: true }),
        ...(v4.isSetValued ? { isSetValued: v4.isSetValued } : {}),
        ...(invRegSteps && invRegSteps.length > 0
          ? { registerSteps: invRegSteps }
          : {}),
        kind: 'snapshot',
      };
    }
  } else if (
    v4.kind === 'none' &&
    v4.registerSteps &&
    v4.registerSteps.length > 0
  ) {
    invertedV4 = createNoneV4Source(
      invertV4RecordSteps(getValueRecords(value), v4.registerSteps, mintWriteId)
    );
  }

  return createInternalDocumentChange(changes, {
    classifications: new Map(
      [...changes.keys()].flatMap((root) => {
        const classification = getInternalDocumentChangeClassification(
          change,
          root
        );

        return classification ? [[root, classification] as const] : [];
      })
    ),
    createRoots,
    deleteRoots,
    records: invertedRecords,
    v4: invertedV4,
  });
};

const isSameLazyRoot = (
  beforeHolder: Record<string, unknown> | undefined,
  afterHolder: Record<string, unknown> | undefined,
  key: string
): boolean => {
  if (!beforeHolder || !afterHolder) return false;
  if (!Object.hasOwn(beforeHolder, key) || !Object.hasOwn(afterHolder, key)) {
    return false;
  }
  const bLazy = lazyRootOf(beforeHolder, key);
  const aLazy = lazyRootOf(afterHolder, key);

  if (bLazy !== undefined && bLazy === aLazy) return true;
  const bVal = bLazy === undefined ? beforeHolder[key] : bLazy.builtValue;
  const aVal = aLazy === undefined ? afterHolder[key] : aLazy.builtValue;

  return bVal !== undefined && bVal === aVal;
};

export const documentChangeBetween = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  options: Readonly<{
    emptySetsAsValues?: boolean;
    isSetValued?: DocumentSetPropertyResolver;
    preserveElementIds?: boolean;
  }> = {}
) => {
  const roots =
    before.roots === after.roots
      ? new Set(['main'])
      : new Set([
          'main',
          ...visitRootNames(before.roots),
          ...visitRootNames(after.roots),
        ]);
  const changes = new Map<string, RootChange>();
  const classifications = new Map<string, DocumentChangeRootClassification>();
  const createRoots = new Set<string>();
  const deleteRoots = new Set<string>();

  for (const root of roots) {
    if (
      root === 'main'
        ? isSameLazyRoot(before, after, 'children')
        : isSameLazyRoot(before.roots, after.roots, root)
    ) {
      continue;
    }

    const beforeDoc = valueRootIndex(before, root);
    const afterDoc = valueRootIndex(after, root);
    const change = RootChange.betweenChangedBlocks(beforeDoc, afterDoc, {
      ...options,
      root: root === 'main' ? null : root,
    });

    if (!change.empty) {
      changes.set(root, change);
      classifications.set(
        root,
        classifyRootChange(change, beforeDoc, afterDoc)
      );
    }

    if (
      root !== 'main' &&
      !Object.hasOwn(before.roots ?? {}, root) &&
      Object.hasOwn(after.roots ?? {}, root)
    ) {
      createRoots.add(root);
    }
    if (
      root !== 'main' &&
      Object.hasOwn(before.roots ?? {}, root) &&
      !Object.hasOwn(after.roots ?? {}, root)
    ) {
      deleteRoots.add(root);
    }
  }

  const allRecords = hasValueRecords(after)
    ? recordOpsBetween(getValueRecords(before), getValueRecords(after))
    : NO_RECORD_OPS;
  const registerSteps =
    allRecords.has(V4_REGISTER_SET) || allRecords.has(V4_RECORD_META_SET)
      ? extractRegisterSteps(before, after)
      : [];
  let records = allRecords;

  if (
    registerSteps.length > 0 ||
    allRecords.has(V4_REGISTER_SET) ||
    allRecords.has(V4_RECORD_META_SET)
  ) {
    const stepIdsBySet = new Map<string, Set<string>>();

    for (const step of registerSteps) {
      let ids = stepIdsBySet.get(step.recordSet);

      if (!ids) {
        ids = new Set();
        stepIdsBySet.set(step.recordSet, ids);
      }
      ids.add(step.id);
    }
    const filtered = new Map<string, ReadonlyMap<string, string | null>>();

    for (const [set, entries] of allRecords) {
      if (isInternalRecordSet(set)) continue;
      const covered = stepIdsBySet.get(set);

      if (!covered) {
        filtered.set(set, entries);
        continue;
      }
      const remaining = new Map<string, string | null>();

      for (const [id, json] of entries) {
        if (!covered.has(id)) remaining.set(id, json);
      }
      if (remaining.size > 0) filtered.set(set, remaining);
    }
    records = filtered;
  }

  const v4: V4Source =
    registerSteps.length > 0 &&
    changes.size === 0 &&
    createRoots.size === 0 &&
    deleteRoots.size === 0
      ? createMaterializedV4Source(registerSteps, true)
      : {
          after,
          before,
          ...(options.isSetValued ? { isSetValued: options.isSetValued } : {}),
          ...(registerSteps.length > 0
            ? { registerSteps: Object.freeze(registerSteps) }
            : {}),
          kind: 'snapshot',
        };

  return createInternalDocumentChange(changes, {
    classifications,
    createRoots,
    deleteRoots,
    records,
    v4,
  });
};

/** @internal */
export type ConflictRecords = ReadonlyArray<
  Readonly<{ id: string; set: string }>
>;

/** @internal */
export type DocumentChangeConflict =
  | Readonly<{ kind: 'record'; records: ConflictRecords }>
  | Readonly<{
      kind: 'root-lifecycle';
      records?: ConflictRecords;
      root: string;
    }>
  | Readonly<{
      kind: 'v4-escalation';
      reason: V4EscalationReason;
      records?: ConflictRecords;
    }>;

type RebasedPair = Readonly<{
  a: DocumentChange;
  b: DocumentChange;
  bOutcomes?: readonly V4StepOutcome[];
  kind: 'pair';
}>;

/** @internal */
export type DocumentRebase = DocumentChangeConflict | RebasedPair;

/** @internal */
export type RebaseOptions = Readonly<{
  aAfter?: JsonEditorValue;
  absorbDeleted?: boolean;
  anchor?: boolean;
  bAfter?: JsonEditorValue;
  bindAfter?: boolean;
  canRemoveEmptyParent?: boolean;
  deduplicateEqualRestores?: boolean;
  exact?: boolean;
  gridSpec?: GridSchemaSpec | null;
  isSetValued?: DocumentSetPropertyResolver;
  keepEqualEdits?: boolean;
  keepRecordWrites?: boolean;
  policy?: 'history' | 'replay';
  replay?: Readonly<{
    anchor?: boolean;
    canContain?: (parent: JsonNode, child: JsonNode) => boolean;
    pieceProps?: (
      element: JsonNode,
      parent: readonly number[],
      root: string,
      nodes: NodeList
    ) => JsonRecord;
    validateChildren?: ValidateReplayChildren;
  }>;
}>;

const nodeHasMissingId = (node: JsonNode): boolean => {
  if (!isElementNode(node)) return false;
  if (typeof node.id !== 'string' || node.id.length === 0) return true;

  return node.children.some(nodeHasMissingId);
};

const touchedTopBlocksHaveIds = (
  change: DocumentChange,
  base: JsonEditorValue
): boolean => {
  if (change.empty) return true;

  for (const [root] of getInternalDocumentChangeEntries(change)) {
    if (root !== 'main' && !readNamedRootChildren(base.roots, root)) continue;
    const ranges = getInternalDocumentChangeRanges(change, root);

    if (ranges.length === 0) continue;
    const docIndex = valueRootIndex(base, root);
    const checked = new Set<number>();

    for (const [from, to] of ranges) {
      for (const entry of docIndex.nodeRangesTouching(from, to)) {
        if (entry.path.length !== 1) continue;
        const topIdx = getDefined(entry.path[0]);

        if (checked.has(topIdx)) continue;
        checked.add(topIdx);
        if (nodeHasMissingId(docIndex.node([topIdx]))) return false;
      }
    }
  }

  return true;
};

const hasUnresolvedV4NodeId = (steps: readonly V4Step[]): boolean =>
  steps.some(
    (step) =>
      (step.op === 'insert_node' || step.op === 'wrap_inline') &&
      nodeHasMissingId(step.node)
  );

export const isLoweredV4DocumentChange = (change: DocumentChange): boolean =>
  isLoweredV4Source(requireState(change).v4);

/** @internal */
export const hasAuthoritativeV4Source = (change: DocumentChange): boolean =>
  change.empty || isAuthoritativeV4Source(requireState(change).v4);

const idToRootMap = (value: JsonEditorValue): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  const walk = (root: string, nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        map.set(node.id, root);
      }
      walk(root, node.children);
    }
  };

  walk('main', value.children);
  if (value.roots) {
    for (const root of visitRootNames(value.roots)) {
      walk(root, readNamedRootChildren(value.roots, root) ?? []);
    }
  }

  return map;
};

const stepTargetsRoot = (
  step: V4Step,
  root: string,
  idRoots?: () => ReadonlyMap<string, string>
): boolean => {
  if (
    (step.op === 'create_root' || step.op === 'delete_root') &&
    step.root === root
  ) {
    return true;
  }
  if (
    (step.op === 'insert_node' || step.op === 'move_node') &&
    'root' in step.to &&
    step.to.root === root
  ) {
    return true;
  }
  if (idRoots) {
    for (const id of touchedIdsOfSteps([step])) {
      if (idRoots().get(id) === root) return true;
    }
  }

  return false;
};

const touchesRoot = (
  change: DocumentChange,
  root: string,
  value?: JsonEditorValue,
  idRoots?: () => ReadonlyMap<string, string>
) => {
  if (
    change.createRoots.has(root) ||
    change.deleteRoots.has(root) ||
    !!getInternalDocumentRootChange(change, root)
  ) {
    return true;
  }

  const state = requireState(change);

  if (state.projection !== null) return false;
  const steps = getV4Steps(change) ?? [];

  return steps.some((step) =>
    stepTargetsRoot(step, root, value ? idRoots : undefined)
  );
};

const onlyLifecycleOnRoot = (
  change: DocumentChange,
  root: string,
  op: 'create_root' | 'delete_root',
  value: JsonEditorValue,
  idRoots: () => ReadonlyMap<string, string>
): boolean => {
  if (getInternalDocumentRootChange(change, root)) return false;
  const steps = resolveStepsForRebase(
    change,
    value,
    undefined,
    undefined,
    undefined
  );

  return (
    steps !== null &&
    steps.every(
      (step) =>
        (step.op === op && step.root === root) ||
        (op === 'delete_root' && step.op === 'remove_node') ||
        !stepTargetsRoot(step, root, idRoots)
    )
  );
};

const lifecycleConflictOf = (
  a: DocumentChange,
  b: DocumentChange,
  value?: JsonEditorValue
): Extract<DocumentChangeConflict, { kind: 'root-lifecycle' }> | null => {
  const candidates = [
    ...a.createRoots,
    ...a.deleteRoots,
    ...b.createRoots,
    ...b.deleteRoots,
  ];

  if (candidates.length === 0) return null;

  let cachedIdRoots: ReadonlyMap<string, string> | null = null;
  const getIdRoots = () =>
    (cachedIdRoots ??= value ? idToRootMap(value) : new Map());

  for (const root of candidates) {
    if (
      !touchesRoot(a, root, value, getIdRoots) ||
      !touchesRoot(b, root, value, getIdRoots)
    ) {
      continue;
    }
    if (value) {
      const sameCreate =
        a.createRoots.has(root) &&
        b.createRoots.has(root) &&
        !a.deleteRoots.has(root) &&
        !b.deleteRoots.has(root);
      const sameDelete =
        a.deleteRoots.has(root) &&
        b.deleteRoots.has(root) &&
        !a.createRoots.has(root) &&
        !b.createRoots.has(root);
      const op = sameCreate ? 'create_root' : sameDelete ? 'delete_root' : null;

      if (
        op &&
        onlyLifecycleOnRoot(a, root, op, value, getIdRoots) &&
        onlyLifecycleOnRoot(b, root, op, value, getIdRoots)
      ) {
        continue;
      }
    }

    return { kind: 'root-lifecycle', root };
  }

  return null;
};

const recordsRebasedOf = (a: DocumentChange, b: DocumentChange) =>
  transformRecordOps(
    getInternalDocumentChangeRecords(a),
    getInternalDocumentChangeRecords(b)
  );

/** @internal */
export const unequalRecordPuts = (
  a: DocumentChange,
  b: DocumentChange
): ConflictRecords => recordsRebasedOf(a, b).unequal;

const rebindChangeNodeKeys = (
  target: DocumentChange,
  source: DocumentChange,
  idRemap?: ReadonlyMap<string, string>
): DocumentChange => {
  const elementKeys = new Map<string, NodeKey>();
  const textKeysByParent = new Map<string, NodeKey[]>();

  for (const [, rootChange] of getInternalDocumentChangeEntries(source)) {
    rootChange.collectInsertedNodeKeys(elementKeys, textKeysByParent);
  }
  if (elementKeys.size === 0 && textKeysByParent.size === 0) return target;
  if (idRemap) {
    for (const [oldId, newId] of idRemap) {
      const elemKey = elementKeys.get(oldId);

      if (elemKey !== undefined && !elementKeys.has(newId)) {
        elementKeys.set(newId, elemKey);
      }
      const textKeys = textKeysByParent.get(oldId);

      if (textKeys !== undefined && !textKeysByParent.has(newId)) {
        textKeysByParent.set(newId, textKeys);
      }
    }
  }

  return mapBoundRootChanges(target, (_root, rootChange) =>
    rootChange.applyNodeKeysById(elementKeys, textKeysByParent)
  );
};

const sparseLookupForRebase = (
  targetValue: JsonEditorValue,
  appliedChange: DocumentChange,
  otherChange: DocumentChange
): ValueIdLookup =>
  createSparseDocLookup(targetValue, (collectTouched) => {
    const roots = new Set([
      ...getInternalDocumentChangeRootKeys(appliedChange),
      ...getInternalDocumentChangeRootKeys(otherChange),
    ]);

    for (const root of roots) {
      const appliedRoot = getInternalDocumentRootChange(appliedChange, root);
      const otherRoot = getInternalDocumentRootChange(otherChange, root);

      appliedRoot?.iterChangedRanges((_fB, _tB, fromAfter, toAfter) =>
        collectTouched(root, fromAfter, toAfter)
      );
      otherRoot?.iterChangedRanges((fromBefore, toBefore) => {
        const mappedFrom = appliedRoot
          ? appliedRoot.mapPos(fromBefore, -1)
          : fromBefore;
        const mappedTo = appliedRoot
          ? appliedRoot.mapPos(toBefore, 1)
          : toBefore;

        if (mappedFrom !== null && mappedTo !== null) {
          collectTouched(
            root,
            Math.min(mappedFrom, mappedTo),
            Math.max(mappedFrom, mappedTo)
          );
        }
      });
    }
  });

const hasHistoryRootLifecycleConflict = (
  edit: DocumentChange,
  step: DocumentChange
): boolean => {
  if (
    edit.createRoots.size === 0 &&
    edit.deleteRoots.size === 0 &&
    step.createRoots.size === 0 &&
    step.deleteRoots.size === 0
  ) {
    return false;
  }

  const editRoots = touchedRootsOf(edit);
  const stepRoots = touchedRootsOf(step);
  const conflictsSide = (
    self: DocumentChange,
    other: DocumentChange,
    otherRoots: ReadonlySet<string>
  ) => {
    for (const root of self.createRoots) {
      if (
        otherRoots.has(root) &&
        !(
          other.createRoots.has(root) &&
          !self.deleteRoots.has(root) &&
          !other.deleteRoots.has(root)
        )
      ) {
        return true;
      }
    }
    for (const root of self.deleteRoots) {
      if (otherRoots.has(root)) return true;
    }

    return false;
  };

  return (
    conflictsSide(edit, step, stepRoots) || conflictsSide(step, edit, editRoots)
  );
};

const resolveStepsForRebase = (
  change: DocumentChange,
  base: JsonEditorValue,
  after: JsonEditorValue | undefined,
  isSetValued: DocumentSetPropertyResolver | undefined,
  policy: 'history' | 'replay' | undefined
): readonly V4Step[] | null => {
  if (change.empty) return [];
  if (!policy && !touchedTopBlocksHaveIds(change, base)) return null;

  const existing = getV4Steps(change);

  if (
    existing !== null &&
    !(policy === 'replay' && hasUnresolvedV4NodeId(existing))
  ) {
    return existing;
  }

  try {
    return extractV4Between(base, after ?? change.apply(base), { isSetValued });
  } catch {
    return policy === 'replay' ? existing : null;
  }
};

/** @internal */
export const rebaseDocumentChange = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue,
  options: RebaseOptions = {}
): DocumentRebase => {
  const policy = options.policy ?? (options.replay ? 'replay' : undefined);
  const records = options.keepRecordWrites
    ? {
        first: getInternalDocumentChangeRecords(a),
        second: getInternalDocumentChangeRecords(b),
        unequal: [] as ConflictRecords,
      }
    : recordsRebasedOf(a, b);

  if (policy === 'history') {
    if (hasHistoryRootLifecycleConflict(a, b)) {
      const root =
        [
          ...a.createRoots,
          ...a.deleteRoots,
          ...b.createRoots,
          ...b.deleteRoots,
        ][0] ?? 'main';

      return { kind: 'root-lifecycle', root };
    }
    for (const root of a.createRoots) {
      if (
        b.createRoots.has(root) &&
        !jsonEqual(
          valueRoot(options.aAfter ?? a.apply(value), root),
          valueRoot(options.bAfter ?? b.apply(value), root)
        )
      ) {
        return { kind: 'root-lifecycle', root };
      }
    }
  } else {
    const lifecycle = lifecycleConflictOf(a, b, value);

    if (lifecycle) {
      return records.unequal.length > 0
        ? { ...lifecycle, records: records.unequal }
        : lifecycle;
    }
  }

  if (records.unequal.length > 0) {
    return { kind: 'record', records: records.unequal };
  }

  const aSteps = resolveStepsForRebase(
    a,
    value,
    options.aAfter,
    options.isSetValued,
    policy
  );
  const bSteps = resolveStepsForRebase(
    b,
    value,
    options.bAfter,
    options.isSetValued,
    policy
  );

  if (aSteps === null || bSteps === null) {
    return { kind: 'v4-escalation', reason: 'target-deleted' };
  }

  let allDocIds: ReadonlySet<string> | null = null;
  const hasIdInDoc = (id: string): boolean => {
    const lookup = getValueIdLookup(value);

    if (lookup) return lookup(id) !== null;
    if (allDocIds === null) allDocIds = new Set(idToRootMap(value).keys());

    return allDocIds.has(id);
  };

  const { replay } = options;
  const splitRightBiasAt = getDocumentChangeSplitRightBiasAt(a);
  const v4Opts: V4RebaseOptions & Readonly<{ computeAfter: false }> = {
    ...(splitRightBiasAt ? { splitRightBiasAt } : {}),
    ...(options.absorbDeleted ? { absorbDeleted: true } : {}),
    ...((options.anchor ?? replay?.anchor) ? { anchor: true } : {}),
    ...(policy === 'replay'
      ? { aStepsAuthoritative: hasAuthoritativeV4Source(a) }
      : {}),
    ...(options.canRemoveEmptyParent ? { canRemoveEmptyParent: true } : {}),
    computeAfter: false,
    ...(options.deduplicateEqualRestores
      ? { deduplicateEqualRestores: true }
      : {}),
    ...(options.exact ? { exact: true } : {}),
    ...(options.gridSpec !== undefined ? { gridSpec: options.gridSpec } : {}),
    ...(options.isSetValued ? { isSetValued: options.isSetValued } : {}),
    ...(options.keepEqualEdits ? { keepEqualEdits: true } : {}),
    ...(policy ? { policy } : {}),
    ...(replay && (replay.canContain || replay.validateChildren)
      ? {
          replayValidation: {
            canContain: replay.canContain,
            validateChildren: replay.validateChildren,
          },
        }
      : {}),
    ...(replay
      ? {
          splitOverlappingInlineWrap: {
            canContain: replay.canContain,
            hasIdInDoc,
            pieceProps: replay.pieceProps,
          },
        }
      : {}),
  };

  let rebaseBase = value;
  let implicitRoots: Record<string, readonly JsonNode[]> | null = null;

  for (const steps of [aSteps, bSteps]) {
    const created = new Set<string>();

    for (const step of steps) {
      if (step.op === 'create_root') {
        created.add(step.root);
      } else if (
        (step.op === 'insert_node' || step.op === 'move_node') &&
        'root' in step.to &&
        step.to.root !== 'main' &&
        !created.has(step.to.root) &&
        !readNamedRootChildren(value.roots, step.to.root)
      ) {
        implicitRoots ??= { ...value.roots };
        implicitRoots[step.to.root] = [];
      }
    }
  }
  if (implicitRoots !== null) {
    rebaseBase = withValueRecords(
      { ...value, roots: implicitRoots },
      getValueRecords(value)
    );
  }

  let res;

  try {
    res = rebaseV4Changes(rebaseBase, aSteps, bSteps, v4Opts);
  } catch {
    return { kind: 'v4-escalation', reason: 'target-deleted' };
  }

  if (!res.ok) {
    if (res.reason === 'root-conflict') {
      const conflictingRoot =
        [
          ...a.createRoots,
          ...a.deleteRoots,
          ...b.createRoots,
          ...b.deleteRoots,
        ][0] ?? 'main';

      return { kind: 'root-lifecycle', root: conflictingRoot };
    }

    return { kind: 'v4-escalation', reason: res.reason };
  }

  let aOut = createV4DocumentChange(res.aPrime, {
    authoritative: hasAuthoritativeV4Source(a),
    records: records.first,
  });
  let bOut = createV4DocumentChange(res.bPrime, {
    authoritative: hasAuthoritativeV4Source(b),
    records: records.second,
  });

  if (options.bindAfter) {
    try {
      const aAfter = options.aAfter ?? a.apply(value);
      const bAfter = options.bAfter ?? b.apply(value);

      aOut = rebindChangeNodeKeys(
        bindV4DocumentChange(aOut, bAfter, {
          lookup: sparseLookupForRebase(bAfter, b, a),
        }),
        a,
        res.idRemapA
      );
      bOut = rebindChangeNodeKeys(
        bindV4DocumentChange(bOut, aAfter, {
          lookup: sparseLookupForRebase(aAfter, a, b),
        }),
        b,
        res.idRemapB
      );
    } catch {
      return { kind: 'v4-escalation', reason: 'target-deleted' };
    }
  }

  if (splitRightBiasAt) {
    const propagated = shiftSplitRightBiasThroughSteps(
      splitRightBiasAt,
      bSteps
    );

    if (propagated) withDocumentChangeSplitRightBiasAt(aOut, propagated);
  }

  return { a: aOut, b: bOut, bOutcomes: res.bOutcomes, kind: 'pair' };
};

const SPLIT_RIGHT_BIAS_AT = new WeakMap<
  DocumentChange,
  ReadonlyMap<string, ReadonlySet<number>>
>();

export const withDocumentChangeSplitRightBiasAt = (
  change: DocumentChange,
  spots: ReadonlyMap<string, ReadonlySet<number>>
): DocumentChange => {
  if (spots.size > 0 && !change.empty) SPLIT_RIGHT_BIAS_AT.set(change, spots);

  return change;
};

export const getDocumentChangeSplitRightBiasAt = (
  change: DocumentChange
): ReadonlyMap<string, ReadonlySet<number>> | undefined =>
  SPLIT_RIGHT_BIAS_AT.get(change);

const shiftSplitRightBiasThroughSteps = (
  spots: ReadonlyMap<string, ReadonlySet<number>>,
  steps: readonly V4Step[]
): ReadonlyMap<string, ReadonlySet<number>> | undefined => {
  if (spots.size === 0) return undefined;
  const next = new Map<string, Set<number>>();

  for (const [id, offsets] of spots) next.set(id, new Set(offsets));
  for (const step of steps) {
    if (step.op === 'insert_text') {
      const set = next.get(step.target);

      if (set) {
        const shifted = new Set<number>();

        for (const offset of set) {
          shifted.add(
            step.offset < offset ? offset + step.text.length : offset
          );
        }
        next.set(step.target, shifted);
      }
    } else if (step.op === 'delete_text') {
      const set = next.get(step.target);

      if (set) {
        const dEnd = step.offset + step.length;
        const shifted = new Set<number>();

        for (const offset of set) {
          if (dEnd <= offset) shifted.add(offset - step.length);
          else if (step.offset < offset) shifted.add(step.offset);
          else shifted.add(offset);
        }
        next.set(step.target, shifted);
      }
    } else if (step.op === 'remove_node') {
      next.delete(step.id);
    } else if (step.op === 'split_node') {
      const set = next.get(step.id);

      if (set) {
        const keep = new Set<number>();

        for (const offset of set) {
          if (step.at < offset) {
            let rightSet = next.get(step.newId);

            if (!rightSet) {
              rightSet = new Set();
              next.set(step.newId, rightSet);
            }
            rightSet.add(offset - step.at);
          } else {
            keep.add(offset);
          }
        }
        if (keep.size > 0) next.set(step.id, keep);
        else next.delete(step.id);
      }
    }
  }

  return next.size > 0 ? next : undefined;
};

export const applyDocumentChangeValue = <T extends JsonEditorValue>(
  change: DocumentChange,
  value: T,
  indexedAfter: ReadonlyMap<string, DocumentIndex> = new Map(),
  recordsAfter?: RecordStore
) => {
  let children: DocumentIndex | readonly JsonNode[] =
    lazyRootOf(value, 'children') ?? value.children;
  let roots: Record<string, unknown> | undefined = value.roots;
  let rootsCopied = false;
  const ensureMutableRoots = (): Record<string, unknown> => {
    if (!rootsCopied) {
      rootsCopied = true;
      roots = value.roots ? copyRoots({}, value.roots) : {};
    } else {
      roots ??= {};
    }

    return roots;
  };

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    const next =
      indexedAfter.get(root) ?? rootChange.apply(valueRootIndex(value, root));

    if (root === 'main') children = next;
    else setLazyRoot(ensureMutableRoots(), root, next);
  }

  for (const root of change.createRoots) {
    const targetRoots = ensureMutableRoots();

    if (!Object.hasOwn(targetRoots, root)) {
      targetRoots[root] = Object.freeze([]);
    }
  }

  for (const root of change.deleteRoots) {
    if (rootsCopied ? roots : value.roots) {
      delete ensureMutableRoots()[root];
    }
  }

  if (roots && !hasRootNames(roots)) roots = undefined;

  const records = getInternalDocumentChangeRecords(change);
  const registerSteps = getV4RecordSteps(change);
  const nextValue: Record<string, unknown> = {};

  for (const key of Object.keys(value)) {
    if (key === 'children') setChildren(nextValue, children);
    else if (key === 'roots') {
      if (roots !== undefined) nextValue.roots = roots;
    } else if (key !== 'records') nextValue[key] = value[key];
  }
  if (!Object.hasOwn(nextValue, 'children')) setChildren(nextValue, children);
  if (roots !== undefined) nextValue.roots = roots;
  if (records.size > 0 || registerSteps.length > 0 || hasValueRecords(value)) {
    let nextRecords = recordsAfter;

    if (nextRecords === undefined) {
      const baseRecords = getValueRecords(value);
      const afterRegisters =
        registerSteps.length > 0
          ? applyV4RecordSteps(baseRecords, registerSteps)
          : baseRecords;

      nextRecords =
        records.size > 0
          ? applyRecordOps(afterRegisters, records)
          : afterRegisters;
    }
    withValueRecords(nextValue, nextRecords);
  }

  return nextValue as T;
};

/** @internal */
export const applyDocumentChangeWithIndexes = <T extends JsonEditorValue>(
  change: DocumentChange,
  value: T,
  indexedAfter: ReadonlyMap<string, DocumentIndex>,
  recordsAfter?: RecordStore
): T => {
  const nextValue = applyDocumentChangeValue(
    change,
    value,
    indexedAfter,
    recordsAfter
  );

  if (nextValue.roots) {
    if (nextValue.roots === value.roots && !Object.isFrozen(value.roots)) {
      (nextValue as { roots: Record<string, unknown> }).roots = copyRoots(
        {},
        value.roots
      );
    }
    if (!Object.isFrozen(nextValue.roots)) Object.freeze(nextValue.roots);
  }

  return Object.freeze(nextValue);
};
