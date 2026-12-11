import type { NamedRootKey, NodeKey } from '../../interfaces/editor';
import { getDefined } from '../../internal/get-defined';
import {
  assertNamedDocumentRootKey,
  readDocumentRootChildren,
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
  hasValueRecords,
  hasRecord,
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
import { deepFreeze, isRecord, jsonEqual, type JsonRecord } from './json';
import {
  copyFields,
  copyRoot,
  copyRoots,
  hasRootNames,
  lazyRootOf,
  visitRootNames,
  setLazyRoot,
} from './lazy-root';
import type { ReadBack } from './read-back';
import {
  getInternalDocumentChangeStepFirstAt,
  hasInternalDocumentChangeStepFirstAt,
  propagateRootStepFirstAt,
  withInternalDocumentChangeStepFirstAt,
  withRootChangeStepFirstAt,
} from './replay-step-order';
import {
  collapseElementPropertyWrites,
  type KeptWrap,
  RootChange,
  type DocumentSetPropertyResolver,
  type TrackMode,
  invertiblePropertyNode,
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
import { invertV4RecordSteps, invertV4Steps } from './v4/invert';
import {
  getValueIdLookup,
  lowerV4Steps,
  type ValueElementLocation,
  type ValueIdLookup,
} from './v4/lower';
import { rebaseV4Changes } from './v4/rebase';
import { collapseHistoryRecordSteps } from './v4/record-steps';
import {
  hasV4ReplayCandidateSteps,
  rebaseV4ForReplay as resolveV4Replay,
  resolveV4HistoryStepsInternal as resolveV4HistorySteps,
  type ValidateReplayChildren,
} from './v4/resolve-batch';
import type { V4EscalationReason, V4StepOutcome } from './v4/text-ot';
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

const unsafeOwnKeyNames: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function assertOwnKeyName(key: unknown): asserts key is string {
  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    unsafeOwnKeyNames.has(key)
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

const readStructuralCollection = (
  value: unknown,
  methods: readonly PropertyKey[]
): readonly unknown[] | null => {
  if (!isRecord(value)) return null;

  const collection = value as Record<PropertyKey, unknown>;

  if (
    !Number.isSafeInteger(collection.size) ||
    (collection.size as number) < 0 ||
    typeof Reflect.get(collection, Symbol.iterator) !== 'function' ||
    !hasFunctions(collection, methods)
  ) {
    return null;
  }

  try {
    const entries = [...(value as unknown as Iterable<unknown>)];

    return entries.length === collection.size ? entries : null;
  } catch {
    return null;
  }
};

const callStructuralCollectionMethod = (
  collection: Record<PropertyKey, unknown>,
  method: PropertyKey,
  args: readonly unknown[] = []
) => {
  const callback = collection[method];

  if (typeof callback !== 'function') {
    throw new TypeError('Invalid structural collection method.');
  }

  return Reflect.apply(callback, collection, args);
};

const readStructuralSet = (value: unknown): readonly unknown[] | null => {
  const entries = readStructuralCollection(value, ['has', 'values']);

  if (!entries || !isRecord(value)) return null;

  try {
    const values = [
      ...(callStructuralCollectionMethod(value, 'values') as Iterable<unknown>),
    ];
    const absent = Symbol('document-change-set-probe');

    if (
      values.length !== entries.length ||
      callStructuralCollectionMethod(value, 'has', [absent]) !== false ||
      values.some(
        (entry, index) =>
          !Object.is(entry, entries[index]) ||
          callStructuralCollectionMethod(value, 'has', [entry]) !== true
      )
    ) {
      return null;
    }

    return entries;
  } catch {
    return null;
  }
};

class FrozenDocumentChangeMap<K, V> extends Map<K, V> {
  override clear(): void {
    throw new TypeError('Cannot mutate a published DocumentChange map.');
  }
  override delete(_key: K): boolean {
    throw new TypeError('Cannot mutate a published DocumentChange map.');
  }
  override set(_key: K, _value: V): this {
    throw new TypeError('Cannot mutate a published DocumentChange map.');
  }
}

const createFrozenReadonlyMapProxy = <K, V>(
  source: Map<K, V>
): ReadonlyMap<K, V> => {
  Object.freeze(source);
  const view: ReadonlyMap<K, V> = new Proxy(source, {
    defineProperty() {
      throw new TypeError('Cannot mutate a published DocumentChange map.');
    },
    deleteProperty() {
      throw new TypeError('Cannot mutate a published DocumentChange map.');
    },
    get(target, property) {
      if (property === 'clear' || property === 'delete' || property === 'set') {
        return () => {
          throw new TypeError('Cannot mutate a published DocumentChange map.');
        };
      }
      if (property === 'forEach') {
        return (
          callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void,
          thisArg?: unknown
        ) => {
          target.forEach((value, key) => {
            callback.call(thisArg, value, key, view);
          });
        };
      }

      const value = Reflect.get(target, property, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
    set() {
      throw new TypeError('Cannot mutate a published DocumentChange map.');
    },
  });

  return view;
};

const createFrozenReadonlySetProxy = <T>(source: Set<T>): ReadonlySet<T> => {
  Object.freeze(source);
  const view: ReadonlySet<T> = new Proxy(source, {
    defineProperty() {
      throw new TypeError('Cannot mutate a published DocumentChange set.');
    },
    deleteProperty() {
      throw new TypeError('Cannot mutate a published DocumentChange set.');
    },
    get(target, property) {
      if (property === 'add' || property === 'clear' || property === 'delete') {
        return () => {
          throw new TypeError('Cannot mutate a published DocumentChange set.');
        };
      }
      if (property === 'forEach') {
        return (
          callback: (value: T, valueAgain: T, set: ReadonlySet<T>) => void,
          thisArg?: unknown
        ) => {
          target.forEach((value) => {
            callback.call(thisArg, value, value, view);
          });
        };
      }

      const value = Reflect.get(target, property, target);

      return typeof value === 'function' ? value.bind(target) : value;
    },
    set() {
      throw new TypeError('Cannot mutate a published DocumentChange set.');
    },
  });

  return view;
};

const EMPTY_FROZEN_DOCUMENT_CHANGE_MAP: ReadonlyMap<never, never> =
  createFrozenReadonlyMapProxy(new Map<never, never>());

const EMPTY_FROZEN_DOCUMENT_CHANGE_SET: ReadonlySet<never> =
  createFrozenReadonlySetProxy(new Set<never>());

export const freezeReadonlyMap = <K, V>(
  entries: Iterable<readonly [K, V]>
): ReadonlyMap<K, V> => {
  if (Array.isArray(entries) && entries.length === 0) {
    return EMPTY_FROZEN_DOCUMENT_CHANGE_MAP;
  }
  const map = new Map(entries);
  if (map.size === 0) {
    return EMPTY_FROZEN_DOCUMENT_CHANGE_MAP;
  }
  Object.setPrototypeOf(map, FrozenDocumentChangeMap.prototype);
  return Object.freeze(map);
};

const freezeReadonlySet = <T>(values: Iterable<T>): ReadonlySet<T> => {
  if (
    (Array.isArray(values) && values.length === 0) ||
    (values instanceof Set && values.size === 0)
  ) {
    return EMPTY_FROZEN_DOCUMENT_CHANGE_SET;
  }
  const source = new Set(values);
  if (source.size === 0) {
    return EMPTY_FROZEN_DOCUMENT_CHANGE_SET;
  }

  return createFrozenReadonlySetProxy(source);
};

const freezeRootClassification = (
  root: string,
  classification: DocumentChangeRootClassification
): DocumentChangeRootClassification => {
  if (isTrustedRootClassification(classification)) {
    return classification;
  }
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

export const valueRoot = <T>(
  value: Readonly<{
    children: readonly T[];
    roots?: Readonly<Record<string, readonly T[]>>;
  }>,
  root: string
): readonly T[] => readDocumentRootChildren(value, root) ?? [];

/** @internal */
export const valueRootIndex = (value: JsonEditorValue, root: string) =>
  root === 'main'
    ? rootIndexOf(value, 'children')
    : rootIndexOf(value.roots ?? {}, root);

/** @internal */
export const valueRootNodes = (
  value: JsonEditorValue,
  root: string
): NodeList =>
  root === 'main'
    ? rootNodesOf(value, 'children')
    : rootNodesOf(value.roots ?? {}, root);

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

type DocumentChangeInput = Readonly<{
  /** Preserves whether v4 steps are authoritative (defaults to `steps !== null`). */
  authoritative?: boolean;
  /** Named roots created by this change. */
  createRoots?: Iterable<string>;
  /** Named roots deleted by this change. */
  deleteRoots?: Iterable<string>;
  /** Change for the implicit primary document. */
  primary?: RootChange | null;
  /** Derived classification for the primary change. */
  primaryClassification?: DocumentChangeRootClassification | null;
  /** Record puts and drops, by record set. */
  records?: RecordOps;
  /** Derived classifications keyed only by named roots. */
  rootClassifications?: ReadonlyMap<string, DocumentChangeRootClassification>;
  /** Changes keyed only by named secondary roots. */
  roots?: ReadonlyMap<string, RootChange>;
  /** Explicit v4 steps when constructed directly from steps. */
  steps?: readonly V4Step[] | null;
  /** True when the change carries no eager positional projection. */
  unbound?: boolean;
}>;

/**
 * Compact positional projection derived from a committed or bound change
 * without retaining a `base` document pointer. Preserves unmerged sections
 * for lock guards and detached ID-less migration diffs.
 */
type PositionProjection = Readonly<{
  primary: RootChange | null;
  roots: ReadonlyMap<string, RootChange>;
}>;

type LazyV4SnapshotFallback = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  fromBuilder?: boolean;
  isSetValued?: DocumentSetPropertyResolver;
}>;

type V4StepTree =
  | readonly V4Step[]
  | DocumentChange
  | Readonly<{ inner: V4StepTree; registerSteps: readonly V4RecordStep[] }>
  | Readonly<{ left: V4StepTree; right: V4StepTree }>;

type V4Carrier =
  | Readonly<{ kind: 'none' }>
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
      isSetValued?: DocumentSetPropertyResolver;
      kind: 'snapshot';
    }>
  | Readonly<{
      attached?: boolean;
      authoritative: boolean;
      before?: JsonEditorValue;
      compute: (authoritativeOnly?: boolean) => readonly V4Step[] | null;
      fallback?: LazyV4SnapshotFallback;
      fromLoweredV4?: boolean;
      keepOnDowngrade?: boolean;
      kind: 'compute';
      resolveAuthoritative?: () => boolean;
    }>
  | Readonly<{
      attached?: boolean;
      authoritative: boolean;
      fromLoweredV4?: boolean;
      kind: 'compose';
      tree: V4StepTree;
    }>;

type RegisterCarrier =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'cached'; steps: readonly V4RecordStep[] }>
  | Readonly<{ kind: 'override'; steps: readonly V4RecordStep[] }>;

const NONE_V4_CARRIER: V4Carrier = Object.freeze({ kind: 'none' });
const NONE_REGISTER_CARRIER: RegisterCarrier = Object.freeze({ kind: 'none' });
const EMPTY_REGISTER_STEPS: readonly V4RecordStep[] = Object.freeze([]);

const materializedV4StepsOf = (v4: V4Carrier): readonly V4Step[] | null =>
  v4.kind === 'authoritative' || v4.kind === 'heuristic' ? v4.steps : null;

const isAuthoritativeV4Carrier = (v4: V4Carrier): boolean =>
  v4.kind === 'authoritative' ||
  ((v4.kind === 'compute' || v4.kind === 'compose') && v4.authoritative);

const isLoweredV4Carrier = (v4: V4Carrier): boolean =>
  v4.kind !== 'none' && v4.kind !== 'snapshot' && v4.fromLoweredV4 === true;

const createMaterializedV4Carrier = (
  steps: readonly V4Step[],
  authoritative: boolean,
  fromLoweredV4?: boolean
): V4Carrier => ({
  ...(fromLoweredV4 ? { fromLoweredV4: true } : {}),
  kind: authoritative ? 'authoritative' : 'heuristic',
  steps,
});

type LazyInverseSource = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  beforeIndexAt?: (root: string) => unknown;
  forward: DocumentChange;
  materialize: (
    forward: DocumentChange,
    before: JsonEditorValue,
    beforeIndexAt?: (root: string) => unknown
  ) => DocumentChange;
}>;

type DocumentChangeState = {
  lazyInverse: LazyInverseSource | null;
  primaryClassification: DocumentChangeRootClassification | null;
  projection: PositionProjection | null;
  records: RecordOps;
  registers: RegisterCarrier;
  rootClassifications: ReadonlyMap<string, DocumentChangeRootClassification>;
  v4: V4Carrier;
};

type DocumentChangeRootState = Readonly<{
  primary: RootChange | null;
  records: RecordOps;
  roots: ReadonlyMap<string, RootChange>;
}>;

const EMPTY_PROJECTION_ROOTS: ReadonlyMap<string, RootChange> =
  freezeReadonlyMap([]);

let constructDocumentChange: (input?: DocumentChangeInput) => DocumentChange;
let readDocumentChangeState: (
  change: DocumentChange
) => DocumentChangeState | undefined;

const peekDocumentChangeState = (
  change: DocumentChange
): DocumentChangeState => {
  const state = readDocumentChangeState(change);

  if (!state) throw new TypeError('Invalid DocumentChange instance.');

  return state;
};

const ensureMaterializedState = (
  state: DocumentChangeState
): DocumentChangeState => {
  const lazy = state.lazyInverse;

  if (!lazy) return state;
  const built = lazy.materialize(lazy.forward, lazy.before, lazy.beforeIndexAt);

  Object.assign(state, requireDocumentChangeState(built));
  state.lazyInverse = null;

  return state;
};

const requireDocumentChangeState = (
  change: DocumentChange
): DocumentChangeState =>
  ensureMaterializedState(peekDocumentChangeState(change));

/** @internal */
export const createLazyInverseDocumentChange = (
  source: LazyInverseSource
): DocumentChange => {
  const change = constructDocumentChange({});
  const state = peekDocumentChangeState(change);

  state.lazyInverse = source;
  state.registers = { kind: 'cached', steps: EMPTY_REGISTER_STEPS };

  return change;
};

const EMPTY_ROOT_SET: ReadonlySet<string> = Object.freeze(new Set<string>());

const PROJECTION_BASE_CHANGES = new WeakMap<
  JsonEditorValue,
  WeakSet<DocumentChange>
>();

/**
 * Record that `change`'s positional projection was derived directly from `base`
 * without retaining a strong pointer from `change` to `base`.
 *
 * @internal
 */
export const markDocumentChangeProjectionBase = (
  base: JsonEditorValue,
  change: DocumentChange
): void => {
  if (change.empty) return;

  let set = PROJECTION_BASE_CHANGES.get(base);

  if (!set) {
    set = new WeakSet<DocumentChange>();
    PROJECTION_BASE_CHANGES.set(base, set);
  }
  set.add(change);
};

const isDocumentChangeProjectionBase = (
  base: JsonEditorValue,
  change: DocumentChange
): boolean => PROJECTION_BASE_CHANGES.get(base)?.has(change) ?? false;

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

/** @internal */
export const peekLazyInverseSource = (
  change: DocumentChange
): LazyInverseSource | null => peekDocumentChangeState(change).lazyInverse;

const getDocumentChangeRootState = (
  change: DocumentChange
): DocumentChangeRootState => {
  const state = requireDocumentChangeState(change);

  return state.projection
    ? {
        primary: state.projection.primary,
        records: state.records,
        roots: state.projection.roots,
      }
    : {
        primary: null,
        records: state.records,
        roots: EMPTY_PROJECTION_ROOTS,
      };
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
 * sequential v4 step lists (used by unbound `DocumentChange.compose`).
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
        out[out.length - 1] = {
          ...prev,
          length: prev.length + step.length,
        };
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
      const localEnd = localStart + step.length;
      const remaining =
        prev.text.slice(0, localStart) + prev.text.slice(localEnd);

      if (remaining.length > 0) {
        out[out.length - 1] = { ...prev, text: remaining };
        continue;
      }
      // At offset 0, deleting the entire insert can empty a block that started
      // with a marked empty leaf (clearing its marks); only cancel when offset > 0.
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
  requireDocumentChangeState(change).projection === null;

const preserveExistingRecordSteps = (
  change: DocumentChange,
  state: DocumentChangeState
) => {
  if (
    state.registers.kind === 'none' &&
    materializedV4StepsOf(state.v4) !== null
  ) {
    const preserved = getV4RecordSteps(change);

    if (preserved.length > 0) {
      state.registers = { kind: 'cached', steps: preserved };
    }
  }
};

const attachMaterializedV4Steps = (
  change: DocumentChange,
  steps: readonly V4Step[],
  authoritative: boolean,
  options?: Readonly<{ fromLoweredV4?: boolean; mergeRegisters?: boolean }>
): DocumentChange => {
  const state = requireDocumentChangeState(change);
  const fromLoweredV4 =
    options?.fromLoweredV4 === true || isLoweredV4Carrier(state.v4);

  if (options?.mergeRegisters === true) {
    preserveExistingRecordSteps(change, state);
    commitResolvedV4Steps(state, steps, authoritative, fromLoweredV4);
  } else {
    const frozen = Object.freeze([...steps]);
    const registerSteps = frozen.filter(
      (step): step is V4RecordStep => step.op === 'patch_record'
    );

    state.v4 = createMaterializedV4Carrier(
      frozen,
      authoritative,
      fromLoweredV4
    );
    state.registers =
      registerSteps.length > 0
        ? { kind: 'cached', steps: Object.freeze(registerSteps) }
        : NONE_REGISTER_CARRIER;
  }

  return change;
};

/** @internal */
export const attachV4Steps = (
  change: DocumentChange,
  steps: readonly V4Step[],
  options?: Readonly<{ fromLoweredV4?: boolean; mergeRegisters?: boolean }>
): DocumentChange => attachMaterializedV4Steps(change, steps, true, options);

/**
 * Attach non-authoritative snapshot-extracted V4 steps without stamping them
 * authoritative.
 *
 * @internal
 */
export const attachHeuristicV4Steps = (
  change: DocumentChange,
  steps: readonly V4Step[],
  options?: Readonly<{ fromLoweredV4?: boolean; mergeRegisters?: boolean }>
): DocumentChange => attachMaterializedV4Steps(change, steps, false, options);

/** @internal */
export const attachLazyV4Steps = (
  change: DocumentChange,
  before: JsonEditorValue,
  after: JsonEditorValue,
  options: Readonly<{
    fromBuilder?: boolean;
    isSetValued?: DocumentSetPropertyResolver;
    overwrite?: boolean;
  }> = {}
): DocumentChange => {
  const state = requireDocumentChangeState(change);

  if (options.overwrite === true || state.v4.kind === 'none') {
    preserveExistingRecordSteps(change, state);
    state.v4 = {
      after,
      before,
      fromBuilder: options.fromBuilder,
      isSetValued: options.isSetValued,
      kind: 'snapshot',
    };
  }

  return change;
};

/** @internal */
export const getAttachedV4Steps = (
  change: DocumentChange
): readonly V4Step[] | null =>
  materializedV4StepsOf(requireDocumentChangeState(change).v4);

/** @internal */
export const hasV4StepsSource = (change: DocumentChange): boolean => {
  if (change.empty) return true;
  const peek = peekDocumentChangeState(change);

  if (peek.lazyInverse !== null) {
    return hasV4StepsSource(peek.lazyInverse.forward);
  }

  return peek.v4.kind !== 'none';
};

/** @internal */
export const hasAttachedV4Steps = (change: DocumentChange): boolean => {
  const { v4 } = requireDocumentChangeState(change);

  return (
    materializedV4StepsOf(v4) !== null ||
    ((v4.kind === 'compute' || v4.kind === 'compose') && v4.attached === true)
  );
};

/** @internal */
export const attachLazyV4Compute = (
  change: DocumentChange,
  compute: () => readonly V4Step[] | null,
  fallback?: LazyV4SnapshotFallback,
  options?: Readonly<{
    attached?: boolean;
    authoritative?: boolean;
    overwrite?: boolean;
  }>
): DocumentChange => {
  const state = requireDocumentChangeState(change);

  if (
    !change.empty &&
    (options?.overwrite === true || state.v4.kind === 'none')
  ) {
    const authoritative = options?.authoritative !== false;
    const fromLoweredV4 = isLoweredV4Carrier(state.v4);

    preserveExistingRecordSteps(change, state);
    state.v4 = {
      ...(authoritative && options?.attached !== false
        ? { attached: true }
        : {}),
      authoritative,
      ...(fallback ? { before: fallback.before, fallback } : {}),
      compute,
      ...(fromLoweredV4 ? { fromLoweredV4: true } : {}),
      kind: 'compute',
    };
  }

  return change;
};

/** @internal */
export const getV4RecordSteps = (
  change: DocumentChange
): readonly V4RecordStep[] => {
  const state = peekDocumentChangeState(change);

  if (state.lazyInverse !== null) return EMPTY_REGISTER_STEPS;
  if (state.registers.kind !== 'none') return state.registers.steps;
  const steps = materializedV4StepsOf(state.v4);

  if (steps === null) return EMPTY_REGISTER_STEPS;

  return steps.filter(
    (step): step is V4RecordStep => step.op === 'patch_record'
  );
};

/** @internal */
export const hasV4RecordSteps = (change: DocumentChange): boolean => {
  const state = requireDocumentChangeState(change);

  if (state.registers.kind !== 'none') return state.registers.steps.length > 0;

  return (
    materializedV4StepsOf(state.v4)?.some(
      (step) => step.op === 'patch_record'
    ) ?? false
  );
};

const cloneWithUpdatedRecordSteps = (
  change: DocumentChange,
  state: DocumentChangeState,
  nextSteps: readonly V4Step[] | null,
  nextReg: readonly V4RecordStep[],
  omitEmptyReg = false
): DocumentChange => {
  if (state.projection === null) {
    return createV4DocumentChange(nextSteps ?? [], {
      authoritative: isAuthoritativeV4Carrier(state.v4),
      records: state.records,
    });
  }

  const next = createInternalDocumentChange(
    new Map(getInternalDocumentChangeEntries(change)),
    {
      classifications: new Map(
        getInternalDocumentChangeClassificationEntries(change)
      ),
      createRoots: change.createRoots,
      deleteRoots: change.deleteRoots,
      records: state.records,
    }
  );
  const nextState = requireDocumentChangeState(next);

  if (nextSteps) {
    nextState.v4 = createMaterializedV4Carrier(
      Object.freeze(nextSteps),
      isAuthoritativeV4Carrier(state.v4),
      isLoweredV4Carrier(state.v4)
    );
    if (!omitEmptyReg || nextReg.length > 0) {
      nextState.registers = { kind: 'cached', steps: Object.freeze(nextReg) };
    }
  } else {
    copyV4StepsMetadata(change, next);
    nextState.registers = { kind: 'override', steps: Object.freeze(nextReg) };
  }

  return next;
};

/** @internal */
export const mapDocumentChangeRecordSteps = (
  change: DocumentChange,
  mapStep: (step: V4RecordStep) => V4RecordStep
): DocumentChange => {
  const existingReg = getV4RecordSteps(change);

  if (existingReg.length === 0) return change;

  let changed = false;
  const mappedReg = existingReg.map((step) => {
    const next = mapStep(step);

    if (next !== step) changed = true;

    return next;
  });

  if (!changed) return change;

  const state = requireDocumentChangeState(change);
  const existingSteps = materializedV4StepsOf(state.v4);
  const mappedSteps = existingSteps
    ? existingSteps.map((step) =>
        step.op === 'patch_record' ? mapStep(step) : step
      )
    : null;

  return cloneWithUpdatedRecordSteps(change, state, mappedSteps, mappedReg);
};

/** @internal */
export const filterDocumentChangeRegisterKeys = (
  change: DocumentChange,
  keepKey: (id: string) => boolean
): DocumentChange => {
  const existingReg = getV4RecordSteps(change);

  if (existingReg.length === 0) return change;

  const keptReg = existingReg.filter(
    (step) => step.recordSet !== V4_REGISTER_SET || keepKey(step.id)
  );

  if (keptReg.length === existingReg.length) return change;

  const state = requireDocumentChangeState(change);
  const existingSteps = materializedV4StepsOf(state.v4);
  const filteredSteps = existingSteps
    ? existingSteps.filter(
        (step) =>
          step.op !== 'patch_record' ||
          step.recordSet !== V4_REGISTER_SET ||
          keepKey(step.id)
      )
    : null;

  return cloneWithUpdatedRecordSteps(
    change,
    state,
    filteredSteps,
    keptReg,
    true
  );
};

/**
 * Collapse repeated `patch_record` steps for the same `(recordSet, id)`
 * produced when merging consecutive inverse history batches, composing per
 * field and preserving the first CAS `expectedWriteId` / `expectedWriteIds`.
 *
 * @internal
 */
export const collapseHistoryRegisterSteps = (
  change: DocumentChange
): DocumentChange => {
  const existingReg = getV4RecordSteps(change);

  if (existingReg.length < 2) return change;

  const collapsedReg = collapseHistoryRecordSteps(
    existingReg
  ) as readonly V4RecordStep[];

  if (
    collapsedReg.length === existingReg.length &&
    collapsedReg.every((step, index) => step === existingReg[index])
  ) {
    return change;
  }

  const state = requireDocumentChangeState(change);
  const existingSteps = materializedV4StepsOf(state.v4);
  const collapsedSteps = existingSteps
    ? collapseHistoryRecordSteps(existingSteps)
    : null;

  return cloneWithUpdatedRecordSteps(
    change,
    state,
    collapsedSteps,
    collapsedReg
  );
};

/** @internal */
export const copyV4StepsMetadata = (
  from: DocumentChange,
  to: DocumentChange
) => {
  const fromState = requireDocumentChangeState(from);
  const toState = requireDocumentChangeState(to);

  const stepFirstAt = getInternalDocumentChangeStepFirstAt(from);

  if (stepFirstAt) {
    withInternalDocumentChangeStepFirstAt(to, stepFirstAt);
  }

  if (fromState.registers.kind !== 'none') {
    toState.registers = fromState.registers;
  }
  if (fromState.v4.kind !== 'none') {
    toState.v4 = fromState.v4;
  }
};

const commitResolvedV4Steps = (
  state: DocumentChangeState,
  computed: readonly V4Step[],
  authoritative: boolean,
  fromLoweredV4?: boolean
): readonly V4Step[] => {
  const frozen = Object.freeze(
    state.registers.kind === 'none'
      ? [...computed]
      : [
          ...computed.filter((step) => step.op !== 'patch_record'),
          ...state.registers.steps,
        ]
  );

  state.v4 = createMaterializedV4Carrier(frozen, authoritative, fromLoweredV4);

  return frozen;
};

type ComposeResolveFrame =
  | V4StepTree
  | Readonly<{
      registerSteps: readonly V4RecordStep[];
      startIndex: number;
    }>;

const resolveLazyV4Compose = (
  state: DocumentChangeState,
  lazy: Extract<V4Carrier, { kind: 'compose' }>,
  authoritativeOnly: boolean
): readonly V4Step[] | null => {
  const flat: V4Step[] = [];
  const stack: ComposeResolveFrame[] = [lazy.tree];
  let allAuthoritative = lazy.authoritative;

  while (stack.length > 0) {
    const current = getDefined(stack.pop());

    if (current instanceof DocumentChange) {
      const steps = readV4Steps(current, authoritativeOnly);

      if (!isAuthoritativeV4Carrier(requireDocumentChangeState(current).v4)) {
        allAuthoritative = false;
      }
      if (!steps || (authoritativeOnly && !allAuthoritative)) {
        state.v4 = authoritativeOnly
          ? { ...lazy, attached: false, authoritative: false }
          : NONE_V4_CARRIER;
        return null;
      }
      for (const step of steps) flat.push(step);
    } else if ('startIndex' in current) {
      let write = current.startIndex;

      for (let i = current.startIndex; i < flat.length; i += 1) {
        const step = getDefined(flat[i]);

        if (step.op !== 'patch_record') {
          flat[write] = step;
          write += 1;
        }
      }
      flat.length = write;
      for (const step of current.registerSteps) flat.push(step);
    } else if ('inner' in current) {
      stack.push(
        {
          registerSteps: current.registerSteps,
          startIndex: flat.length,
        },
        current.inner
      );
    } else if ('left' in current) {
      stack.push(current.right, current.left);
    } else {
      for (const step of current) flat.push(step);
    }
  }

  return commitResolvedV4Steps(
    state,
    flat,
    allAuthoritative,
    lazy.fromLoweredV4
  );
};

const extractComposedV4Tree = (
  change: DocumentChange,
  state: DocumentChangeState
): V4StepTree | null => {
  if (change.empty) return [];
  const materialized = materializedV4StepsOf(state.v4);

  if (materialized !== null) return materialized;
  if (state.v4.kind === 'none') return null;
  if (state.v4.kind === 'compose') {
    return state.registers.kind === 'override'
      ? { inner: state.v4.tree, registerSteps: state.registers.steps }
      : state.v4.tree;
  }
  if (
    state.v4.kind === 'compute' &&
    state.v4.authoritative &&
    (state.v4.attached || state.v4.keepOnDowngrade)
  ) {
    // Resolve authoritative deferred builder/inverse ops without snapshot
    // fallback so grouped history merges release intermediate snapshots while
    // downgraded or snapshot-backed changes stay lazy.
    const steps = readV4Steps(change, true);

    if (steps !== null) return steps;
    if (requireDocumentChangeState(change).v4.kind === 'none') return null;
  }

  return change;
};

const resolveLazyV4Compute = (
  state: DocumentChangeState,
  lazy: Extract<V4Carrier, { kind: 'compute' }>,
  downgradeToSnapshot: boolean
): readonly V4Step[] | null => {
  state.v4 = NONE_V4_CARRIER;
  try {
    const computed = lazy.compute(downgradeToSnapshot);

    if (computed) {
      const nextAuthoritative =
        lazy.authoritative && (lazy.resolveAuthoritative?.() ?? true);

      if (downgradeToSnapshot && !nextAuthoritative) {
        state.v4 = lazy.keepOnDowngrade
          ? { ...lazy, attached: false, authoritative: false }
          : lazy.fallback
            ? { ...lazy.fallback, kind: 'snapshot' }
            : NONE_V4_CARRIER;
        return null;
      }

      return commitResolvedV4Steps(
        state,
        computed,
        nextAuthoritative,
        lazy.fromLoweredV4
      );
    }
  } catch {
    // Fall through to non-authoritative downgrade or snapshot fallback.
  }

  if (downgradeToSnapshot && lazy.keepOnDowngrade) {
    state.v4 = { ...lazy, attached: false, authoritative: false };
    return null;
  }
  if (!lazy.fallback) return null;
  if (downgradeToSnapshot) {
    state.v4 = { ...lazy.fallback, kind: 'snapshot' };
    return null;
  }

  return extractLazySnapshotSteps(state, lazy.fallback);
};

const extractLazySnapshotSteps = (
  state: DocumentChangeState,
  snapshot: LazyV4SnapshotFallback
): readonly V4Step[] | null => {
  try {
    if (snapshot.fromBuilder) countV4BuilderFallbackDiff();
    return commitResolvedV4Steps(
      state,
      extractV4Between(snapshot.before, snapshot.after, {
        isSetValued: snapshot.isSetValued,
      }),
      false
    );
  } catch {
    return null;
  }
};

const readV4Steps = (
  change: DocumentChange,
  authoritativeOnly: boolean
): readonly V4Step[] | null => {
  const state = requireDocumentChangeState(change);
  const { v4 } = state;

  if (authoritativeOnly && !isAuthoritativeV4Carrier(v4)) return null;
  if (v4.kind === 'authoritative' || v4.kind === 'heuristic') return v4.steps;
  if (v4.kind === 'none') return null;

  const steps =
    v4.kind === 'compose'
      ? resolveLazyV4Compose(state, v4, authoritativeOnly)
      : v4.kind === 'compute'
        ? resolveLazyV4Compute(state, v4, authoritativeOnly)
        : extractLazySnapshotSteps(state, v4);

  return !authoritativeOnly || isAuthoritativeV4Carrier(state.v4)
    ? steps
    : null;
};

const loweredRootsForBase = (
  change: DocumentChange,
  state: DocumentChangeState,
  base: JsonEditorValue | undefined,
  method: 'iterChangedRanges' | 'mapPosition',
  skipProjectionBase: boolean
): ReadonlyMap<string, RootChange> | null => {
  if (state.projection === null) {
    if (!base) {
      throw new Error(
        `DocumentChange.${method} requires options.base for an unbound v4 change.`
      );
    }
    return lowerV4Steps(materializedV4StepsOf(state.v4) ?? [], base, change)
      .roots;
  }
  if (
    base !== undefined &&
    (!skipProjectionBase || !isDocumentChangeProjectionBase(base, change))
  ) {
    const materialized = materializedV4StepsOf(state.v4);
    const steps =
      state.v4.kind === 'snapshot' && state.v4.before === base
        ? null
        : (materialized ?? getV4Steps(change));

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
  const { v4 } = requireDocumentChangeState(change);

  return v4.kind === 'snapshot' || v4.kind === 'compute'
    ? v4.before
    : undefined;
};

/** @internal */
export const getV4Steps = (change: DocumentChange): readonly V4Step[] | null =>
  readV4Steps(change, false);

/** @internal */
export const createV4DocumentChange = (
  steps: readonly V4Step[],
  options: Readonly<{ authoritative?: boolean; records?: RecordOps }> = {}
): DocumentChange => {
  const validated = assertV4Steps(steps);
  const { createRoots, deleteRoots } = v4RootLifecycle(validated);

  return constructDocumentChange({
    authoritative: options.authoritative,
    createRoots,
    deleteRoots,
    records: options.records ?? NO_RECORD_OPS,
    steps: Object.freeze([...validated]),
    unbound: true,
  });
};

/** @internal */
export const createRegisterDocumentChange = (
  steps: readonly V4RecordStep[]
): DocumentChange => {
  if (steps.length === 0) return DocumentChange.empty;

  const validated = assertV4Steps(steps) as readonly V4RecordStep[];
  const frozen = Object.freeze([...validated]);
  const change = createInternalDocumentChange(new Map());
  const state = requireDocumentChangeState(change);

  state.registers = { kind: 'cached', steps: frozen };
  state.v4 = { kind: 'authoritative', steps: frozen };

  return change;
};

/** @internal */
export const bindV4DocumentChange = (
  change: DocumentChange,
  base: JsonEditorValue,
  options?: Readonly<{ lookup?: ValueIdLookup; rebind?: boolean }>
): DocumentChange => {
  const state = requireDocumentChangeState(change);
  const previousAfter =
    state.projection !== null && options?.rebind ? change.apply(base) : null;
  const steps = options?.rebind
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
  });
  const boundState = requireDocumentChangeState(bound);

  boundState.v4 = createMaterializedV4Carrier(
    resolvedSteps,
    isAuthoritativeV4Carrier(state.v4),
    true
  );

  const registerSteps = resolvedSteps.filter(
    (step): step is V4RecordStep => step.op === 'patch_record'
  );

  if (registerSteps.length > 0) {
    boundState.registers = {
      kind: 'cached',
      steps: Object.freeze(registerSteps),
    };
  }

  const stepFirstAt = getInternalDocumentChangeStepFirstAt(change);

  if (stepFirstAt) {
    withInternalDocumentChangeStepFirstAt(bound, stepFirstAt);
  }

  if (previousAfter !== null && !jsonEqual(previousAfter, bound.apply(base))) {
    throw new Error('V4 change targets do not match the committed document.');
  }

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

  const steps = json.steps === undefined ? [] : assertV4Steps(json.steps);
  const records =
    json.records === undefined
      ? NO_RECORD_OPS
      : recordOpsFromJson(json.records);

  if (records.has(V4_REGISTER_SET) || records.has(V4_RECORD_META_SET)) {
    throw new Error(
      'Raw record writes for internal record sets are not allowed; use patch_record steps.'
    );
  }

  return createV4DocumentChange(steps, { records });
};

/** @internal */
export const documentChangeToV4JSON = (
  change: DocumentChange
): DocumentChangeJson => {
  let steps = getV4Steps(change);
  const state = getDocumentChangeRootState(change);

  if (steps === null) {
    if (state.primary === null && state.roots.size === 0) {
      const lifecycle: V4Step[] = [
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

      steps = lifecycle;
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

/**
 * Read one change through the private primary-root sentinel.
 *
 * @internal
 */
export const getInternalDocumentRootChange = (
  change: DocumentChange,
  root: string
) => {
  const state = getDocumentChangeRootState(change);

  return root === 'main' ? (state.primary ?? undefined) : state.roots.get(root);
};

/**
 * Read a change's record puts and drops.
 *
 * @internal
 */
export const getInternalDocumentChangeRecords = (
  change: DocumentChange
): RecordOps => peekDocumentChangeState(change).records;

type DocumentReplacementRun = Readonly<{
  from: number;
  to: number;
  fromAfter: number;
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

/**
 * Test whether an expanded range lies inside one atomic replacement without
 * covering all of it, so no inserted content corresponds to the range.
 *
 * @internal
 */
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

/** Map an expanded range to content inserted by the same atomic replacement. */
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
    index++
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

/**
 * Read one classification through the private primary-root sentinel.
 *
 * @internal
 */
export const getInternalDocumentChangeClassification = (
  change: DocumentChange,
  root: string
) => {
  const state = requireDocumentChangeState(change);

  return root === 'main'
    ? (state.primaryClassification ?? undefined)
    : state.rootClassifications.get(root);
};

/**
 * Map through an internal sentinel-keyed root.
 *
 * @internal
 */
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

/**
 * Test whether one internal root has a compact change.
 *
 * @internal
 */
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

    if (registerSteps.length === 1 && registerSteps[0]) {
      const only = registerSteps[0];

      if (only.action === 'put' && only.expectedWriteId === undefined) {
        return false;
      }
      if (only.action === 'drop' && only.expectedWriteId === undefined) {
        if (hasRecord(beforeRecords, only.recordSet, only.id)) {
          return false;
        }
      } else if (
        applyV4RecordSteps(beforeRecords, registerSteps) !== beforeRecords
      ) {
        return false;
      }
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

/**
 * List changed roots without exposing their compact changes.
 *
 * @internal
 */
export const getInternalDocumentChangeRootKeys = (change: DocumentChange) =>
  Object.freeze(
    [...getInternalDocumentChangeEntries(change)].map(([root]) => root)
  );

/**
 * Read changed token ranges without exposing compact sections.
 *
 * @internal
 */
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

/**
 * Map one JSON point between transaction snapshots.
 *
 * @internal
 */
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
    const position = source.positionAt(point);
    const mapped = mapInternalDocumentChangePosition(
      change,
      root,
      position,
      association
    );

    return mapped === null ? null : target.pointAt(mapped, association);
  } catch {
    return null;
  }
};

/**
 * Iterate changes through the private primary-root sentinel.
 *
 * @yields {readonly [string, RootChange]} The root identifier and its root change.
 * @internal
 */
export function* getInternalDocumentChangeEntries(
  change: DocumentChange
): Generator<readonly [string, RootChange]> {
  const state = getDocumentChangeRootState(change);

  if (state.primary) yield ['main', state.primary];
  yield* state.roots;
}

/**
 * Inspect already-bound root changes without forcing lazy/carried root
 * materialization (O(1) on deferred changes).
 *
 * @internal
 */
export const peekBoundDocumentChangeEntries = (
  change: DocumentChange
): ReadonlyArray<readonly [string, RootChange]> | null => {
  const { projection } = requireDocumentChangeState(change);

  if (!projection) return null;
  const out: Array<readonly [string, RootChange]> = [];

  if (projection.primary) out.push(['main', projection.primary]);
  for (const entry of projection.roots) out.push(entry);

  return out;
};

/**
 * Inspect already-attached V4 steps without forcing lazy compilation.
 *
 * @internal
 */
export const peekAttachedV4Steps = (
  change: DocumentChange
): readonly V4Step[] | null =>
  materializedV4StepsOf(requireDocumentChangeState(change).v4);

/**
 * Iterate classifications through the private primary-root sentinel.
 *
 * @yields {readonly [string, DocumentChangeRootClassification]} The root identifier and its classification.
 * @internal
 */
export function* getInternalDocumentChangeClassificationEntries(
  change: DocumentChange
): Generator<readonly [string, DocumentChangeRootClassification]> {
  const state = requireDocumentChangeState(change);

  if (state.primaryClassification) {
    yield ['main', state.primaryClassification];
  }
  yield* state.rootClassifications;
}

/** @internal */
export const isInternalTextOnlyDocumentChange = (
  change: DocumentChange
): boolean => {
  const lazy = peekDocumentChangeState(change).lazyInverse;

  if (lazy) return isInternalTextOnlyDocumentChange(lazy.forward);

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

/**
 * Construct from an internal sentinel-keyed root map.
 *
 * @internal
 */
export const createInternalDocumentChange = (
  changes: ReadonlyMap<string, RootChange>,
  options: Readonly<{
    classifications?: ReadonlyMap<string, DocumentChangeRootClassification>;
    createRoots?: Iterable<string>;
    deleteRoots?: Iterable<string>;
    records?: RecordOps;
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
  });
};

/**
 * The same change with other record puts and drops.
 *
 * @internal
 */
export const withDocumentChangeRecords = (
  change: DocumentChange,
  records: RecordOps
) => {
  const peek = peekDocumentChangeState(change);

  if (
    peek.records === records ||
    (peek.records.size === 0 && records.size === 0)
  ) {
    return change;
  }

  const state = ensureMaterializedState(peek);
  if (state.projection === null) {
    return createV4DocumentChange(materializedV4StepsOf(state.v4) ?? [], {
      authoritative: isAuthoritativeV4Carrier(state.v4),
      records,
    });
  }

  const next = createInternalDocumentChange(
    new Map(getInternalDocumentChangeEntries(change)),
    {
      classifications: new Map(
        getInternalDocumentChangeClassificationEntries(change)
      ),
      createRoots: change.createRoots,
      deleteRoots: change.deleteRoots,
      records,
    }
  );
  copyV4StepsMetadata(change, next);

  return next;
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
  const existingRecordSteps = getV4RecordSteps(filteredRaw);

  if (existingRecordSteps.length === 0) return filteredRaw;

  const keptRecordSteps = existingRecordSteps.filter(keepStep);

  if (keptRecordSteps.length === existingRecordSteps.length) return filteredRaw;

  const state = requireDocumentChangeState(filteredRaw);
  const existingSteps = materializedV4StepsOf(state.v4);
  const filteredSteps = existingSteps
    ? existingSteps.filter(
        (step) => step.op !== 'patch_record' || keepStep(step)
      )
    : null;

  return cloneWithUpdatedRecordSteps(
    filteredRaw,
    state,
    filteredSteps,
    keptRecordSteps,
    true
  );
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
export const withInternalDocumentRootChange = (
  change: DocumentChange,
  root: string,
  rootChange: RootChange
) =>
  createInternalDocumentChange(
    new Map([...getInternalDocumentChangeEntries(change), [root, rootChange]]),
    {
      classifications: new Map(
        [...getInternalDocumentChangeClassificationEntries(change)].filter(
          ([key]) => key !== root
        )
      ),
      createRoots: change.createRoots,
      deleteRoots: change.deleteRoots,
      records: getInternalDocumentChangeRecords(change),
    }
  );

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

const writesOnlyElementProperties = (
  change: RootChange,
  document: () => DocumentIndex
) => {
  let index: DocumentIndex | undefined;
  let position = 0;

  for (let at = 0; at < change.sections.length; at += 2) {
    const length = getDefined(change.sections[at]);
    const inserted = getDefined(change.sections[at + 1]);

    if (inserted >= 0) return false;
    if (inserted === PROPERTY_SECTION_LENGTH) {
      index ??= document();
      if (invertiblePropertyNode(index, position, length)?.kind !== 'element') {
        return false;
      }
    }
    position += length;
  }

  return true;
};

/** @internal */
export const documentChangeWritesOnlyElementProperties = (
  change: DocumentChange,
  value: JsonEditorValue
) =>
  change.createRoots.size === 0 &&
  change.deleteRoots.size === 0 &&
  [...getInternalDocumentChangeRecords(change).values()].every(
    (set) => set.size === 0
  ) &&
  [...getInternalDocumentChangeEntries(change)].every(([root, rootChange]) =>
    writesOnlyElementProperties(rootChange, () => valueRootIndex(value, root))
  );

/** @internal */
export const documentChangePropertyOnlyWrites = (
  change: DocumentChange,
  value: JsonEditorValue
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

        if (!node) return null;
        const modifications = rootChange.data[
          at / 2
        ] as readonly PropertyModification[];
        const keys = [...new Set(modifications.map(({ key }) => key))].sort();

        writes.push(
          Object.freeze({
            keys: Object.freeze(keys),
            path: node.path,
            root,
          })
        );
      }
      position += length;
    }
  }

  return writes;
};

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

/**
 * Carry target-document runtime identities inside inserted node slices.
 *
 * @internal
 */
export const bindDocumentChangeNodeKeys = (
  change: DocumentChange,
  target: JsonEditorValue,
  nodeKeyAt: (root: string, path: readonly number[]) => NodeKey | null
) => {
  const bound = createInternalDocumentChange(
    new Map(
      [...getInternalDocumentChangeEntries(change)].map(
        ([root, rootChange]) =>
          [
            root,
            rootChange.withInsertedNodeKeys(
              valueRootIndex(target, root),
              (path) => nodeKeyAt(root, path)
            ),
          ] as const
      )
    ),
    {
      classifications: new Map(
        getInternalDocumentChangeClassificationEntries(change)
      ),
      createRoots: change.createRoots,
      deleteRoots: change.deleteRoots,
      records: getInternalDocumentChangeRecords(change),
    }
  );
  copyV4StepsMetadata(change, bound);

  return bound;
};

const touchedRootsOf = (change: DocumentChange) =>
  new Set([
    ...[...getInternalDocumentChangeEntries(change)].map(([root]) => root),
    ...change.createRoots,
    ...change.deleteRoots,
  ]);

/**
 * Roots that one change creates or deletes while the other touches them.
 * `compose` rebuilds only those roots from the source value instead of
 * composing positions.
 *
 * @internal
 */
export const rootsComposeRebuilds = (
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

export class DocumentChange {
  static readonly empty = new DocumentChange();

  /** Named roots created by this change. */
  readonly createRoots: ReadonlySet<string>;
  /** Named roots deleted by this change. */
  readonly deleteRoots: ReadonlySet<string>;

  readonly #state: DocumentChangeState;

  private constructor(input: DocumentChangeInput = {}) {
    this.deleteRoots = freezeReadonlySet(input.deleteRoots ?? []);
    const assertChangedRoot = (root: string) => {
      if (this.deleteRoots.has(root)) {
        assertDeletableRoot(root);
      } else {
        assertNamedDocumentRootKey(root);
      }
    };

    for (const root of input.roots?.keys() ?? []) assertChangedRoot(root);

    const primary = input.primary?.empty ? null : (input.primary ?? null);
    const roots = freezeReadonlyMap(
      [...(input.roots ?? [])].filter(([, change]) => !change.empty)
    );
    const primaryClassification =
      primary && input.primaryClassification
        ? freezeRootClassification('primary', input.primaryClassification)
        : null;
    const rootClassifications = freezeReadonlyMap(
      [...(input.rootClassifications ?? [])]
        .map(([root, classification]) => {
          assertChangedRoot(root);

          return [root, classification] as const;
        })
        .filter(([root]) => roots.has(root))
        .map(([root, classification]) => [
          root,
          freezeRootClassification(root, classification),
        ])
    );
    this.createRoots = freezeReadonlySet(input.createRoots ?? []);

    for (const root of this.createRoots) assertNamedDocumentRootKey(root);
    for (const root of this.deleteRoots) assertDeletableRoot(root);

    for (const root of this.createRoots) {
      if (this.deleteRoots.has(root)) {
        throw new Error(`Invalid created root ${root}.`);
      }
    }

    const records = freezeReadonlyMap(
      [...(input.records ?? NO_RECORD_OPS)]
        .filter(([, writes]) => writes.size > 0)
        .map(([set, writes]) => {
          assertOwnKeyName(set);

          return [set, freezeReadonlyMap(writes)] as const;
        })
    );
    const initialSteps = input.steps ?? null;

    this.#state = {
      lazyInverse: null,
      primaryClassification,
      projection: input.unbound ? null : Object.freeze({ primary, roots }),
      records: records.size === 0 ? NO_RECORD_OPS : records,
      registers: NONE_REGISTER_CARRIER,
      rootClassifications,
      v4:
        initialSteps !== null
          ? createMaterializedV4Carrier(
              initialSteps,
              input.authoritative ?? true
            )
          : NONE_V4_CARRIER,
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

    if (state.lazyInverse !== null) {
      return state.lazyInverse.forward.empty;
    }

    if (state.projection === null) {
      const steps = materializedV4StepsOf(state.v4) ?? [];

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

  /** Validate a document change without relying on constructor identity. */
  static isDocumentChange(value: unknown): value is DocumentChange {
    if (value instanceof DocumentChange && #state in value) {
      return true;
    }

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

      if (!createRoots || !deleteRoots) {
        return false;
      }

      const advertised = Reflect.apply(
        value.toJSON as () => unknown,
        value,
        []
      );
      const decoded = DocumentChange.fromJSON(advertised as DocumentChangeJson);
      const canonical = decoded.toJSON();

      return (
        jsonEqual(advertised, canonical) &&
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

  /**
   * Compose sequential changes. Overlapping root lifecycle transitions require
   * the source value because deleting a root discards content that no
   * value-free change algebra can recover.
   */
  compose(other: DocumentChange, value?: JsonEditorValue): DocumentChange {
    const otherPeek = peekDocumentChangeState(other);

    if (this.empty) return other;
    if (other.empty) return this;

    const thisLazy = this.#state.lazyInverse;
    const otherLazy = otherPeek.lazyInverse;

    // inv(B).compose(inv(A)) === lazyInverse(A.compose(B), beforeA)
    if (
      thisLazy &&
      otherLazy &&
      isSameLazyDocumentValue(thisLazy.before, otherLazy.after)
    ) {
      const composedForward = otherLazy.forward.compose(
        thisLazy.forward,
        otherLazy.before
      );

      if (composedForward.empty) return DocumentChange.empty;
      if (
        composedForward.createRoots.size === 0 &&
        composedForward.deleteRoots.size === 0 &&
        getInternalDocumentChangeRecords(composedForward).size === 0 &&
        getV4RecordSteps(composedForward).length === 0
      ) {
        return createLazyInverseDocumentChange({
          after: thisLazy.after,
          before: otherLazy.before,
          beforeIndexAt: otherLazy.beforeIndexAt,
          forward: composedForward,
          materialize: otherLazy.materialize,
        });
      }
    }

    ensureMaterializedState(this.#state);
    const otherState = ensureMaterializedState(otherPeek);

    if (this.#state.projection === null || otherState.projection === null) {
      const leftSteps = getV4Steps(this);
      const rightSteps = getV4Steps(other);
      const bothAuthoritative =
        isAuthoritativeV4Carrier(this.#state.v4) &&
        isAuthoritativeV4Carrier(otherState.v4);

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
          authoritative: bothAuthoritative,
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
    const records = composeRecordOps(
      getInternalDocumentChangeRecords(this),
      getInternalDocumentChangeRecords(other)
    );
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
        const beforeDocument = valueRootIndex(rebuiltState.before, root);
        const afterDocument = valueRootIndex(rebuiltState.after, root);
        const change = RootChange.betweenChangedBlocks(
          beforeDocument,
          afterDocument,
          { root }
        );
        const existed = Object.hasOwn(rebuiltState.before.roots ?? {}, root);
        const exists = Object.hasOwn(rebuiltState.after.roots ?? {}, root);

        if (!change.empty) {
          changes.set(root, change);
          classifications.set(
            root,
            classifyRootChange(change, beforeDocument, afterDocument)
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

        // Paths from two changes use different document coordinates. Keep a
        // classification only when this root comes from one side unchanged;
        // consumers can derive exact final-coordinate ranges from the composed
        // RootChange or classify once against the transaction snapshots.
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

    const composed = createInternalDocumentChange(changes, {
      classifications,
      createRoots,
      deleteRoots,
      records,
    });
    const combinedRegisters = [
      ...getV4RecordSteps(this),
      ...getV4RecordSteps(other),
    ];

    if (composed.empty && combinedRegisters.length === 0) {
      return DocumentChange.empty;
    }

    const composedState = requireDocumentChangeState(composed);

    if (combinedRegisters.length > 0) {
      composedState.registers = {
        kind: 'cached',
        steps: Object.freeze(combinedRegisters),
      };
    }
    if (hasV4StepsSource(this) && hasV4StepsSource(other)) {
      const left = extractComposedV4Tree(this, this.#state);
      const right = extractComposedV4Tree(other, otherState);

      if (left && right) {
        const composedAttached =
          (this.empty || hasAttachedV4Steps(this)) &&
          (other.empty || hasAttachedV4Steps(other));
        const composedLowered =
          isLoweredV4Carrier(this.#state.v4) &&
          isLoweredV4Carrier(otherState.v4);

        composedState.v4 = {
          ...(composedAttached ? { attached: true } : {}),
          authoritative:
            (this.empty || isAuthoritativeV4Carrier(this.#state.v4)) &&
            (other.empty || isAuthoritativeV4Carrier(otherState.v4)),
          ...(composedLowered ? { fromLoweredV4: true } : {}),
          kind: 'compose',
          tree: { left, right },
        };
      }
    }

    return composed;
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
    if (
      this.#state.lazyInverse !== null &&
      (options.base === undefined ||
        isSameLazyDocumentValue(this.#state.lazyInverse.after, options.base))
    ) {
      this.#state.lazyInverse.forward.iterChangedRanges(
        (root, fromA, toA, fromB, toB) => {
          visit(root, fromB, toB, fromA, toA);
        }
      );
      return;
    }
    ensureMaterializedState(this.#state);

    const roots =
      loweredRootsForBase(
        this,
        this.#state,
        options.base,
        'iterChangedRanges',
        true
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

    ensureMaterializedState(this.#state);

    const lowered = loweredRootsForBase(
      this,
      this.#state,
      options.base,
      'mapPosition',
      false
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
    ensureMaterializedState(this.#state);

    if (this.#state.projection === null) {
      const steps = materializedV4StepsOf(this.#state.v4) ?? [];
      const recordOps = this.#state.records;
      const hasRegisterSteps = steps.some((step) => step.op === 'patch_record');
      const bound = bindV4DocumentChange(this, value);
      const applied = (
        hasRegisterSteps
          ? withDocumentChangeRecords(bound, NO_RECORD_OPS)
          : bound
      ).apply(value);

      if (!hasRegisterSteps) return applied;

      const withoutStaleRecords = copyFields({}, applied, ['records']);
      const afterRegisters = applyV4RecordSteps(getValueRecords(value), steps);
      const nextRecords =
        recordOps.size > 0
          ? applyRecordOps(afterRegisters, recordOps)
          : afterRegisters;

      if (showsValueRecords(value) || nextRecords !== getValueRecords(value)) {
        showValueRecords(withoutStaleRecords, nextRecords);
      } else {
        withValueRecords(withoutStaleRecords, nextRecords);
      }

      if (
        isRecord(withoutStaleRecords.roots) &&
        !Object.isFrozen(withoutStaleRecords.roots)
      ) {
        Object.freeze(withoutStaleRecords.roots);
      }

      return Object.freeze(withoutStaleRecords) as T;
    }

    const applied: Record<string, unknown> = applyDocumentChangeValue(
      this,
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
        if (Object.isFrozen(value.roots)) {
          continue;
        }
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
    if (showsValueRecords(value)) {
      const records = getValueRecords(applied);

      // A change that writes no record keeps the JSON it was given, so a key
      // never serializes every record again.
      if (value.records !== undefined && records === getValueRecords(value)) {
        applied.records = value.records;
        withValueRecords(applied, records);
      } else {
        showValueRecords(applied, records);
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

/** @internal */
export const invertDocumentChangeWithMint = (
  change: DocumentChange,
  value: JsonEditorValue,
  mintWriteId?: () => string
): DocumentChange => {
  const changeState = requireDocumentChangeState(change);

  if (changeState.projection === null) {
    const steps = materializedV4StepsOf(changeState.v4) ?? [];

    return createV4DocumentChange(
      invertV4Steps(value, steps, { mintWriteId }),
      {
        authoritative: isAuthoritativeV4Carrier(changeState.v4),
        records: invertRecordOps(getValueRecords(value), changeState.records),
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
    [...getInternalDocumentChangeEntries(change)].map(([root, rootChange]) => {
      const document = valueRootIndex(value, root);

      return [root, rootChange.invert(document)] as const;
    })
  );

  for (const root of createRoots) {
    const before = DocumentIndex.fromValue([]);
    const restored = DocumentIndex.fromValue(valueRoot(value, root));
    const restore = RootChange.betweenChangedBlocks(before, restored);

    if (restore.empty) changes.delete(root);
    else changes.set(root, restore);
  }

  const inverted = createInternalDocumentChange(changes, {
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
    records: invertRecordOps(
      getValueRecords(value),
      getInternalDocumentChangeRecords(change)
    ),
  });
  const registerSteps = getV4RecordSteps(change);
  const invertedRegisters =
    registerSteps.length > 0
      ? Object.freeze(
          invertV4RecordSteps(
            getValueRecords(value),
            registerSteps,
            mintWriteId
          )
        )
      : null;

  const invertedState = requireDocumentChangeState(inverted);

  if (invertedRegisters && invertedRegisters.length > 0) {
    invertedState.registers = { kind: 'cached', steps: invertedRegisters };
  }

  const sourceV4 = changeState.v4;

  if (
    sourceV4.kind === 'authoritative' ||
    sourceV4.kind === 'heuristic' ||
    sourceV4.kind === 'compute' ||
    sourceV4.kind === 'compose'
  ) {
    const sourceAuthoritative = isAuthoritativeV4Carrier(sourceV4);
    const sourceLowered = isLoweredV4Carrier(sourceV4);

    invertedState.v4 = {
      ...(sourceAuthoritative ? { attached: true } : {}),
      authoritative: sourceAuthoritative,
      compute: (authoritativeOnly = false) => {
        const resolvedSteps = authoritativeOnly
          ? getAuthoritativeV4Steps(change)
          : getV4Steps(change);

        if (authoritativeOnly && !isAuthoritativeV4Carrier(changeState.v4)) {
          return null;
        }
        if (!resolvedSteps) return null;

        const docOnlySteps = resolvedSteps.filter(
          (step) => step.op !== 'patch_record'
        );

        if (docOnlySteps.length === 0) {
          return invertedRegisters ?? [];
        }

        let localMap: Map<
          string,
          Readonly<{ path: readonly number[]; root: string }>
        > | null = null;
        const boundLookup = (id: string) => {
          if (localMap === null) {
            const built = new Map<
              string,
              Readonly<{ path: readonly number[]; root: string }>
            >();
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
                collectIds(root, getDefined(node.children[i]), [...path, i]);
              }
            };

            for (const [root, rootChange] of getInternalDocumentChangeEntries(
              change
            )) {
              const docIndex = valueRootIndex(value, root);
              const visitedTop = new Set<number>();

              rootChange.iterChangedRanges((fromBefore, toBefore) => {
                const ranges = docIndex.nodeRangesTouching(
                  fromBefore,
                  toBefore
                );

                for (const entry of ranges) {
                  if (entry.path.length !== 1) continue;
                  const topIdx = getDefined(entry.path[0]);

                  if (visitedTop.has(topIdx)) continue;
                  visitedTop.add(topIdx);
                  collectIds(root, docIndex.node([topIdx]), [topIdx]);
                }
              });
            }
            localMap = built;
          }

          return localMap.get(id) ?? null;
        };

        return invertV4Steps(value, docOnlySteps, {
          lookup: boundLookup,
        });
      },
      ...(sourceLowered ? { fromLoweredV4: true } : {}),
      keepOnDowngrade: true,
      kind: 'compute',
      resolveAuthoritative: () => isAuthoritativeV4Carrier(changeState.v4),
    };
  } else if (sourceV4.kind === 'snapshot') {
    // Invert through `invertV4Steps(value, getV4Steps(change))` so live
    // `change.invert(value)` and `DocumentChange.fromJSON(change.toJSON()).invert(value)`
    // produce identical V4 step order, falling back to the reverse snapshot diff
    // only when `value` cannot invert the forward steps directly.
    invertedState.v4 = {
      authoritative: false,
      before: sourceV4.after,
      compute: () => {
        const forwardSteps = getV4Steps(change);

        if (forwardSteps) {
          const docOnlySteps = forwardSteps.filter(
            (step) => step.op !== 'patch_record'
          );

          if (docOnlySteps.length === 0) {
            return invertedRegisters ?? [];
          }

          try {
            return invertV4Steps(value, docOnlySteps);
          } catch {
            // Fall back to snapshot diff below when `value` lacks targets.
          }
        }

        return extractV4Between(sourceV4.after, sourceV4.before, {
          isSetValued: sourceV4.isSetValued,
        });
      },
      kind: 'compute',
    };
  } else if (
    invertedRegisters &&
    changes.size === 0 &&
    createRoots.length === 0 &&
    deleteRoots.size === 0
  ) {
    invertedState.v4 = { kind: 'authoritative', steps: invertedRegisters };
  }

  return inverted;
};

export const documentChangeBetween = (
  before: JsonEditorValue,
  after: JsonEditorValue,
  options: Readonly<{
    emptySetsAsValues?: boolean;
    isSetValued?: DocumentSetPropertyResolver;
    preserveElementIds?: boolean;
  }>
) => {
  const sameRootsContainer = before.roots === after.roots;
  const roots = sameRootsContainer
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
    if (root === 'main') {
      const beforeMainLazy = lazyRootOf(before, 'children');
      const afterMainLazy = lazyRootOf(after, 'children');

      if (
        (beforeMainLazy !== undefined && beforeMainLazy === afterMainLazy) ||
        (beforeMainLazy === undefined &&
          afterMainLazy === undefined &&
          before.children === after.children) ||
        (beforeMainLazy !== undefined &&
          afterMainLazy === undefined &&
          beforeMainLazy.builtValue === after.children) ||
        (beforeMainLazy === undefined &&
          afterMainLazy !== undefined &&
          afterMainLazy.builtValue === before.children)
      ) {
        continue;
      }
    } else {
      const hasBefore = Object.hasOwn(before.roots ?? {}, root);
      const hasAfter = Object.hasOwn(after.roots ?? {}, root);

      if (hasBefore && hasAfter) {
        const beforeLazy = lazyRootOf(before.roots, root);
        const afterLazy = lazyRootOf(after.roots, root);

        if (beforeLazy !== undefined && beforeLazy === afterLazy) {
          continue;
        }

        const beforeRoot =
          beforeLazy === undefined
            ? readNamedRootChildren(before.roots, root)
            : beforeLazy.builtValue;
        const afterRoot =
          afterLazy === undefined
            ? readNamedRootChildren(after.roots, root)
            : afterLazy.builtValue;

        if (beforeRoot !== undefined && beforeRoot === afterRoot) {
          continue;
        }
      }
    }

    const beforeDocument = valueRootIndex(before, root);
    const afterDocument = valueRootIndex(after, root);
    const change = RootChange.betweenChangedBlocks(
      beforeDocument,
      afterDocument,
      {
        ...options,
        root: root === 'main' ? null : root,
      }
    );

    if (!change.empty) {
      changes.set(root, change);
      classifications.set(
        root,
        classifyRootChange(change, beforeDocument, afterDocument)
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
  const stepIdsBySet = new Map<string, Set<string>>();

  for (const step of registerSteps) {
    let ids = stepIdsBySet.get(step.recordSet);

    if (!ids) {
      ids = new Set();
      stepIdsBySet.set(step.recordSet, ids);
    }
    ids.add(step.id);
  }

  let records = allRecords;

  if (
    stepIdsBySet.size > 0 ||
    allRecords.has(V4_REGISTER_SET) ||
    allRecords.has(V4_RECORD_META_SET)
  ) {
    const filtered = new Map<string, ReadonlyMap<string, string | null>>();

    for (const [set, entries] of allRecords) {
      if (isInternalRecordSet(set)) continue;
      const coveredIds = stepIdsBySet.get(set);

      if (!coveredIds) {
        filtered.set(set, entries);
        continue;
      }

      const remaining = new Map<string, string | null>();

      for (const [id, json] of entries) {
        if (!coveredIds.has(id)) remaining.set(id, json);
      }
      if (remaining.size > 0) filtered.set(set, remaining);
    }
    records = filtered;
  }

  const created = createInternalDocumentChange(changes, {
    classifications,
    createRoots,
    deleteRoots,
    records,
  });

  const createdState = requireDocumentChangeState(created);

  if (registerSteps.length > 0) {
    const frozenRegisters = Object.freeze(registerSteps);

    createdState.registers = { kind: 'cached', steps: frozenRegisters };
    if (
      changes.size === 0 &&
      createRoots.size === 0 &&
      deleteRoots.size === 0
    ) {
      createdState.v4 = { kind: 'authoritative', steps: frozenRegisters };

      return created;
    }
  }

  createdState.v4 = {
    after,
    before,
    isSetValued: options.isSetValued,
    kind: 'snapshot',
  };

  return created;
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
  keptWrap: KeptWrap | null;
}>;

/** @internal */
export type DocumentRebase =
  | DocumentChangeConflict
  | (RebasedPair & Readonly<{ kind: 'pair' }>);

type RebaseOptions = Readonly<{
  crossedMoves?: 'first-wins';
  gridSpec?: GridSchemaSpec | null;
  isSetValued?: DocumentSetPropertyResolver;
  keepEqualEdits?: boolean;
  keepEqualInserts?: boolean;
  keepEqualMoves?: boolean;
  replay?: Readonly<{
    anchor?: boolean;
    canContain?: (parent: JsonNode, child: JsonNode) => boolean;
    carriesLift?: boolean;
    readBack?: ReadBack | null;
    pieceProps: (
      element: JsonNode,
      parent: readonly number[],
      root: string,
      nodes: NodeList
    ) => JsonRecord;
    validateChildren?: ValidateReplayChildren;
  }>;
}>;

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

const hasImplicitMissingRoot = (
  base: JsonEditorValue,
  steps: readonly V4Step[]
): boolean => {
  const createdRoots = new Set<string>();

  for (const step of steps) {
    if (step.op === 'create_root') {
      createdRoots.add(step.root);
      continue;
    }
    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to &&
      step.to.root !== 'main' &&
      !createdRoots.has(step.to.root) &&
      !Object.hasOwn(base.roots ?? {}, step.to.root)
    ) {
      return true;
    }
  }

  return false;
};

const tryV4StepsOf = (
  change: DocumentChange,
  base: JsonEditorValue,
  isSetValued?: DocumentSetPropertyResolver
): readonly V4Step[] | null => {
  if (!touchedTopBlocksHaveIds(change, base)) return null;

  const existing = getV4Steps(change);

  if (existing !== null) {
    return hasImplicitMissingRoot(base, existing) ? null : existing;
  }
  try {
    const steps = extractV4Between(base, change.apply(base), { isSetValued });

    return hasImplicitMissingRoot(base, steps) ? null : steps;
  } catch {
    return null;
  }
};

const nodeHasMissingId = (node: JsonNode): boolean => {
  if (!isElementNode(node)) return false;
  if (typeof node.id !== 'string' || node.id.length === 0) return true;

  return node.children.some(nodeHasMissingId);
};

const hasUnresolvedV4NodeId = (steps: readonly V4Step[]): boolean =>
  steps.some(
    (step) =>
      (step.op === 'insert_node' || step.op === 'wrap_inline') &&
      nodeHasMissingId(step.node)
  );

export const isLoweredV4DocumentChange = (change: DocumentChange): boolean =>
  isLoweredV4Carrier(requireDocumentChangeState(change).v4);

/** @internal */
export const hasAuthoritativeV4Source = (change: DocumentChange): boolean =>
  change.empty ||
  isAuthoritativeV4Carrier(requireDocumentChangeState(change).v4);

const tryReplayV4StepsOf = (
  change: DocumentChange,
  base: JsonEditorValue,
  isSetValued?: DocumentSetPropertyResolver
): Readonly<{ authoritative: boolean; steps: readonly V4Step[] }> | null => {
  const existing = getV4Steps(change);
  const authoritativeSource = hasAuthoritativeV4Source(change);

  if (existing !== null && !hasUnresolvedV4NodeId(existing)) {
    return { authoritative: authoritativeSource, steps: existing };
  }
  try {
    const extracted = extractV4Between(base, change.apply(base), {
      isSetValued,
    });

    return {
      authoritative:
        authoritativeSource &&
        existing !== null &&
        existing.some((step) => step.op === 'remove_node'),
      steps: extracted,
    };
  } catch {
    return existing
      ? { authoritative: authoritativeSource, steps: existing }
      : null;
  }
};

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

const stepTouchedIds = (step: V4Step): readonly string[] => {
  switch (step.op) {
    case 'insert_text':
    case 'delete_text':
    case 'format_text':
    case 'wrap_inline': {
      return [step.target];
    }
    case 'unwrap_inline': {
      return [step.parent, step.id];
    }
    case 'set_props':
    case 'remove_node':
    case 'split_node': {
      return [step.id];
    }
    case 'join_nodes': {
      return [step.target, step.source];
    }
    case 'insert_node': {
      return 'id' in step.to ? [step.to.id] : [];
    }
    case 'move_node': {
      return 'id' in step.to ? [step.id, step.to.id] : [step.id];
    }
    default: {
      return [];
    }
  }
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

  const state = requireDocumentChangeState(change);

  if (state.projection === null) {
    const steps = materializedV4StepsOf(state.v4) ?? [];

    for (const step of steps) {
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
      if (value && idRoots) {
        for (const id of stepTouchedIds(step)) {
          if (idRoots().get(id) === root) return true;
        }
      }
    }
  }

  return false;
};

const onlyLifecycleOnRoot = (
  change: DocumentChange,
  root: string,
  op: 'create_root' | 'delete_root',
  value: JsonEditorValue,
  idRoots: () => ReadonlyMap<string, string>
): boolean => {
  if (getInternalDocumentRootChange(change, root)) return false;

  const steps = tryV4StepsOf(change, value);

  if (!steps) return false;

  return steps.every((step) => {
    if (step.op === op && step.root === root) return true;
    if (
      (step.op === 'create_root' || step.op === 'delete_root') &&
      step.root === root
    ) {
      return false;
    }
    if (
      (step.op === 'insert_node' || step.op === 'move_node') &&
      'root' in step.to &&
      step.to.root === root
    ) {
      return false;
    }
    if (op === 'delete_root' && step.op === 'remove_node') {
      return true;
    }
    for (const id of stepTouchedIds(step)) {
      if (idRoots().get(id) === root) return false;
    }

    return true;
  });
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
  const getIdRoots = () => {
    if (!cachedIdRoots) cachedIdRoots = value ? idToRootMap(value) : new Map();

    return cachedIdRoots;
  };

  for (const root of candidates) {
    if (
      touchesRoot(a, root, value, getIdRoots) &&
      touchesRoot(b, root, value, getIdRoots)
    ) {
      // Pure idempotent v4 same-root pairs (`create_root × create_root` and
      // `delete_root × delete_root`) converge in `rebaseV4Changes`; asymmetric
      // races (`create × edit`, `delete × edit`, `create × delete`) and
      // non-empty concurrent root creations still conflict here.
      if (value) {
        const aCreates = a.createRoots.has(root);
        const bCreates = b.createRoots.has(root);
        const aDeletes = a.deleteRoots.has(root);
        const bDeletes = b.deleteRoots.has(root);

        if (
          aCreates &&
          bCreates &&
          !aDeletes &&
          !bDeletes &&
          onlyLifecycleOnRoot(a, root, 'create_root', value, getIdRoots) &&
          onlyLifecycleOnRoot(b, root, 'create_root', value, getIdRoots)
        ) {
          continue;
        }
        if (
          aDeletes &&
          bDeletes &&
          !aCreates &&
          !bCreates &&
          onlyLifecycleOnRoot(a, root, 'delete_root', value, getIdRoots) &&
          onlyLifecycleOnRoot(b, root, 'delete_root', value, getIdRoots)
        ) {
          continue;
        }
      }

      return { kind: 'root-lifecycle', root };
    }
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

const rebasedPair = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue,
  {
    crossedMoves,
    keepEqualEdits = false,
    keepEqualInserts,
    keepEqualMoves,
    replay,
  }: RebaseOptions,
  records: Readonly<{ first: RecordOps; second: RecordOps }>
): RebasedPair => {
  const roots = new Set([
    ...[...getInternalDocumentChangeEntries(a)].map(([root]) => root),
    ...[...getInternalDocumentChangeEntries(b)].map(([root]) => root),
  ]);
  const aChanges = new Map<string, RootChange>();
  const bChanges = new Map<string, RootChange>();
  const stepFirstAt = replay
    ? getInternalDocumentChangeStepFirstAt(a)
    : undefined;
  let restStepFirstAt: Map<string, ReadonlySet<number>> | undefined;
  let keptWrap: KeptWrap | null = null;

  for (const root of roots) {
    const aChange = getInternalDocumentRootChange(a, root);
    const bChange = getInternalDocumentRootChange(b, root);
    const rootStepFirstAt = stepFirstAt?.get(root);

    if (aChange && bChange) {
      if (rootStepFirstAt) withRootChangeStepFirstAt(aChange, rootStepFirstAt);

      const document = valueRootIndex(value, root);
      const transformed = RootChange.transformInDocument(
        aChange,
        bChange,
        document,
        {
          crossedMoves,
          keepEqualEdits,
          keepEqualInserts,
          keepEqualMoves,
          replay: replay && {
            anchor: replay.anchor,
            canContain: replay.canContain,
            carriesLift: replay.carriesLift,
            pieceProps: (element, parent, nodes) =>
              replay.pieceProps(element, parent, root, nodes),
            readBack: replay.readBack,
          },
        }
      );

      keptWrap ??= transformed.keptWrap ?? null;
      if (!transformed.a.empty) {
        aChanges.set(root, transformed.a);
        const nextRootStepFirstAt = propagateRootStepFirstAt(
          aChange,
          bChange,
          rootStepFirstAt
        );

        if (nextRootStepFirstAt?.size) {
          restStepFirstAt ??= new Map();
          restStepFirstAt.set(root, nextRootStepFirstAt);
        }
      }
      if (!transformed.b.empty) bChanges.set(root, transformed.b);
    } else if (aChange) {
      aChanges.set(root, aChange);
      if (rootStepFirstAt?.size) {
        restStepFirstAt ??= new Map();
        restStepFirstAt.set(root, rootStepFirstAt);
      }
    } else if (bChange) {
      bChanges.set(root, bChange);
    }
  }

  const rebasedA = createInternalDocumentChange(aChanges, {
    createRoots: a.createRoots,
    deleteRoots: a.deleteRoots,
    records: records.first,
  });
  const rebasedB = createInternalDocumentChange(bChanges, {
    createRoots: b.createRoots,
    deleteRoots: b.deleteRoots,
    records: records.second,
  });

  const aRegisters = getV4RecordSteps(a);
  const bRegisters = getV4RecordSteps(b);

  if (aRegisters.length > 0 || bRegisters.length > 0) {
    const regRebase = rebaseV4Changes(value, aRegisters, bRegisters, {
      computeAfter: false,
    });

    if (regRebase.ok) {
      const nextAReg = regRebase.aPrime.filter(
        (step): step is V4RecordStep => step.op === 'patch_record'
      );
      const nextBReg = regRebase.bPrime.filter(
        (step): step is V4RecordStep => step.op === 'patch_record'
      );

      if (nextAReg.length > 0) {
        const rebasedAState = requireDocumentChangeState(rebasedA);
        const frozenAReg = Object.freeze(nextAReg);

        rebasedAState.registers = { kind: 'cached', steps: frozenAReg };
        if (
          aChanges.size === 0 &&
          a.createRoots.size === 0 &&
          a.deleteRoots.size === 0
        ) {
          rebasedAState.v4 = { kind: 'authoritative', steps: frozenAReg };
        }
      }
      if (nextBReg.length > 0) {
        const rebasedBState = requireDocumentChangeState(rebasedB);
        const frozenBReg = Object.freeze(nextBReg);

        rebasedBState.registers = { kind: 'cached', steps: frozenBReg };
        if (
          bChanges.size === 0 &&
          b.createRoots.size === 0 &&
          b.deleteRoots.size === 0
        ) {
          rebasedBState.v4 = { kind: 'authoritative', steps: frozenBReg };
        }
      }
    }
  }

  if (restStepFirstAt?.size) {
    withInternalDocumentChangeStepFirstAt(rebasedA, restStepFirstAt);
  }

  return {
    a: rebasedA,
    b: rebasedB,
    keptWrap,
  };
};

/** @internal */
export const rebaseDocumentChange = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue,
  options: RebaseOptions = {}
): DocumentRebase => {
  const records = recordsRebasedOf(a, b);
  const lifecycle = lifecycleConflictOf(a, b, value);

  if (lifecycle) {
    return records.unequal.length > 0
      ? { ...lifecycle, records: records.unequal }
      : lifecycle;
  }
  if (records.unequal.length > 0) {
    return { kind: 'record', records: records.unequal };
  }

  const aSteps = tryV4StepsOf(a, value, options.isSetValued);
  const bSteps = tryV4StepsOf(b, value, options.isSetValued);

  if (aSteps !== null && bSteps !== null) {
    const res = rebaseV4Changes(value, aSteps, bSteps, {
      computeAfter: false,
      gridSpec: options.gridSpec,
    });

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

    return {
      a: createV4DocumentChange(res.aPrime, { records: records.first }),
      b: createV4DocumentChange(res.bPrime, { records: records.second }),
      bOutcomes: res.bOutcomes,
      keptWrap: null,
      kind: 'pair',
    };
  }

  return { kind: 'pair', ...rebasedPair(a, b, value, options, records) };
};

const rangesOverlapOrTouch = (
  first: ReadonlyArray<readonly [number, number]>,
  second: ReadonlyArray<readonly [number, number]>
) => {
  if (
    first.some(([aFrom, aTo]) =>
      second.some(([bFrom, bTo]) => !(aTo < bFrom || bTo < aFrom))
    )
  ) {
    return true;
  }

  if (first.length >= 2 && second.length >= 2) {
    const aMin = getDefined(first[0])[0];
    const aMax = getDefined(first.at(-1))[1];
    const bMin = getDefined(second[0])[0];
    const bMax = getDefined(second.at(-1))[1];

    return !(aMax < bMin || bMax < aMin);
  }

  return false;
};

const rootChangeRanges = (change: RootChange) => {
  const ranges: Array<readonly [number, number]> = [];

  change.iterChangedRanges((fromA, toA) => {
    ranges.push([fromA, toA]);
  });

  return ranges;
};

const touchingTopBlocksHaveIds = (
  docIndex: DocumentIndex,
  ranges: ReadonlyArray<readonly [number, number]>
) => {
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

  return true;
};

const hasCachedFollowUpReplay = (steps: readonly V4Step[] | undefined) =>
  steps !== undefined &&
  ((steps.some((step) => step.op === 'move_node') &&
    steps.some((step) => step.op === 'join_nodes')) ||
    (steps.some((step) => step.op === 'unwrap_inline') &&
      steps.some((step) => step.op === 'wrap_inline')));

const mayRebaseV4ForReplay = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue
): ReadonlySet<string> | null => {
  if (
    a.empty ||
    b.empty ||
    a.createRoots.size > 0 ||
    a.deleteRoots.size > 0 ||
    b.createRoots.size > 0 ||
    b.deleteRoots.size > 0
  ) {
    return null;
  }

  const aState = requireDocumentChangeState(a);
  const bState = requireDocumentChangeState(b);
  const cachedA = materializedV4StepsOf(aState.v4) ?? undefined;
  const cachedB = materializedV4StepsOf(bState.v4) ?? undefined;

  if (cachedA && cachedB && !hasV4ReplayCandidateSteps(cachedA, cachedB)) {
    return null;
  }

  const aUnbound = aState.projection === null;
  const bUnbound = bState.projection === null;

  if (aUnbound || bUnbound) {
    const roots = new Set<string>();
    const lookup = getValueIdLookup(value);
    const addStepRoots = (
      steps: readonly V4Step[] | null | undefined
    ): boolean => {
      if (!lookup || !steps) return false;
      let resolvedAllSteps = true;

      for (const step of steps) {
        let stepResolved = false;

        if ('to' in step) {
          if ('root' in step.to) {
            roots.add(step.to.root);
            stepResolved = true;
          } else {
            const loc = lookup(step.to.id);

            if (loc) {
              roots.add(loc.root);
              stepResolved = true;
            }
          }
        }
        if ('target' in step) {
          const loc = lookup(step.target);

          if (loc) {
            roots.add(loc.root);
            stepResolved = true;
          }
        }
        if ('id' in step) {
          const loc = lookup(step.id);

          if (loc) {
            roots.add(loc.root);
            stepResolved = true;
          }
        }
        if ('source' in step) {
          const loc = lookup(step.source);

          if (loc) {
            roots.add(loc.root);
            stepResolved = true;
          }
        }
        if ('parent' in step) {
          const loc = lookup(step.parent);

          if (loc) {
            roots.add(loc.root);
            stepResolved = true;
          }
        }
        if (step.op === 'create_root' || step.op === 'delete_root') {
          roots.add(step.root);
          stepResolved = true;
        }
        if (step.op === 'patch_record') {
          stepResolved = true;
        }
        if (!stepResolved) resolvedAllSteps = false;
      }

      return resolvedAllSteps;
    };

    let resolvedAll = true;

    if (!aUnbound) {
      for (const [root] of getInternalDocumentChangeEntries(a)) roots.add(root);
    } else if (!addStepRoots(cachedA)) {
      resolvedAll = false;
    }

    if (!bUnbound) {
      for (const [root] of getInternalDocumentChangeEntries(b)) roots.add(root);
    } else if (!addStepRoots(cachedB)) {
      resolvedAll = false;
    }

    if (!resolvedAll || roots.size === 0) {
      roots.add('main');
      for (const root of visitRootNames(value.roots)) roots.add(root);
    }

    if (roots.size === 0) return null;
    for (const root of roots) {
      const nodes = readDocumentRootChildren(value, root);

      if (nodes?.some(nodeHasMissingId)) return null;
    }

    return roots;
  }

  if (
    isInternalTextOnlyDocumentChange(a) &&
    isInternalTextOnlyDocumentChange(b)
  ) {
    return null;
  }

  const bFollowUp = hasCachedFollowUpReplay(cachedB);
  const candidateRoots = new Set<string>();

  for (const [root, aRoot] of getInternalDocumentChangeEntries(a)) {
    const bRoot = getInternalDocumentRootChange(b, root);

    if (!bRoot) continue;

    const aClass = getInternalDocumentChangeClassification(a, root);
    const bClass = getInternalDocumentChangeClassification(b, root);

    if (
      !bFollowUp &&
      aClass &&
      bClass &&
      !aClass.structure &&
      !bClass.structure
    ) {
      continue;
    }

    const aRanges = rootChangeRanges(aRoot);
    const bRanges = rootChangeRanges(bRoot);

    if (!bFollowUp && !rangesOverlapOrTouch(aRanges, bRanges)) {
      continue;
    }

    const docIndex = valueRootIndex(value, root);

    if (
      !touchingTopBlocksHaveIds(docIndex, aRanges) ||
      !touchingTopBlocksHaveIds(docIndex, bRanges)
    ) {
      return null;
    }

    candidateRoots.add(root);
  }

  if (candidateRoots.size === 0) return null;

  const allTouched = new Set<string>(candidateRoots);

  for (const [root] of getInternalDocumentChangeEntries(a)) {
    allTouched.add(root);
  }
  for (const [root] of getInternalDocumentChangeEntries(b)) {
    allTouched.add(root);
  }

  return allTouched;
};

const propagateDocumentStepFirstAt = (
  a: DocumentChange,
  b: DocumentChange,
  target: DocumentChange
) => {
  const stepFirstAt = getInternalDocumentChangeStepFirstAt(a);

  if (!stepFirstAt?.size) return;

  let nextStepFirstAt: Map<string, ReadonlySet<number>> | undefined;

  for (const [root, rootStepFirstAt] of stepFirstAt) {
    const aRoot = getInternalDocumentRootChange(a, root);
    const bRoot = getInternalDocumentRootChange(b, root);

    if (!aRoot) continue;
    const next = bRoot
      ? propagateRootStepFirstAt(aRoot, bRoot, rootStepFirstAt)
      : rootStepFirstAt;

    if (next?.size) {
      nextStepFirstAt ??= new Map();
      nextStepFirstAt.set(root, next);
    }
  }

  if (nextStepFirstAt?.size) {
    withInternalDocumentChangeStepFirstAt(target, nextStepFirstAt);
  }
};

const tryRebaseV4ForReplay = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue,
  options: RebaseOptions,
  records: Readonly<{ first: RecordOps; second: RecordOps }>
): RebasedPair | null => {
  const { replay } = options;

  if (!replay) return null;

  const touchedRoots = mayRebaseV4ForReplay(a, b, value);

  if (!touchedRoots) return null;

  const extractedA = tryReplayV4StepsOf(a, value, options.isSetValued);
  const extractedB = tryReplayV4StepsOf(b, value, options.isSetValued);

  if (extractedA === null || extractedB === null) return null;

  const aStepsAuthoritative = extractedA.authoritative;
  const rawASteps = extractedA.steps;
  const rawBSteps = extractedB.steps;

  const aRegisters = rawASteps.filter(
    (step): step is V4RecordStep => step.op === 'patch_record'
  );
  const bRegisters = rawBSteps.filter(
    (step): step is V4RecordStep => step.op === 'patch_record'
  );
  let nextARegisters: readonly V4RecordStep[] = aRegisters;
  let nextBRegisters: readonly V4RecordStep[] = bRegisters;

  if (aRegisters.length > 0 || bRegisters.length > 0) {
    const regRebase = rebaseV4Changes(value, aRegisters, bRegisters, {
      computeAfter: false,
    });

    if (!regRebase.ok) return null;
    nextARegisters = regRebase.aPrime.filter(
      (step): step is V4RecordStep => step.op === 'patch_record'
    );
    nextBRegisters = regRebase.bPrime.filter(
      (step): step is V4RecordStep => step.op === 'patch_record'
    );
  }

  const aDocSteps =
    aRegisters.length > 0
      ? rawASteps.filter((step) => step.op !== 'patch_record')
      : rawASteps;
  const bDocSteps =
    bRegisters.length > 0
      ? rawBSteps.filter((step) => step.op !== 'patch_record')
      : rawBSteps;

  let allDocIds: ReadonlySet<string> | null = null;
  const hasIdInDoc = (id: string): boolean => {
    const lookup = getValueIdLookup(value);

    if (lookup) return lookup(id) !== null;
    if (allDocIds === null) {
      allDocIds = new Set(idToRootMap(value).keys());
    }

    return allDocIds.has(id);
  };

  const rebasedV4 = resolveV4Replay(value, aDocSteps, bDocSteps, touchedRoots, {
    aStepsAuthoritative,
    canContain: replay.canContain,
    hasIdInDoc,
    isSetValued: options.isSetValued,
    pieceProps: replay.pieceProps,
    validateChildren: replay.validateChildren,
  });

  if (!rebasedV4) return null;

  try {
    if (rebasedV4.kind === 'drop-all') {
      const afterB = b.apply(value);
      const aPrimeSteps = [
        ...invertV4Steps(value, bDocSteps),
        ...aDocSteps,
        ...nextARegisters,
      ];
      let aPrime: DocumentChange;

      if (isUnboundV4DocumentChange(a) || isUnboundV4DocumentChange(b)) {
        aPrime = bindV4DocumentChange(
          createV4DocumentChange(aPrimeSteps, { records: records.first }),
          afterB
        );
      } else {
        const bDocOnly = createInternalDocumentChange(
          new Map(getInternalDocumentChangeEntries(b))
        );
        const aDocOnly = createInternalDocumentChange(
          new Map(getInternalDocumentChangeEntries(a))
        );
        const composedDoc = bDocOnly.invert(value).compose(aDocOnly, value);

        aPrime = createInternalDocumentChange(
          new Map(getInternalDocumentChangeEntries(composedDoc)),
          { records: records.first }
        );
        attachV4Steps(aPrime, aPrimeSteps);
        if (nextARegisters.length > 0) {
          requireDocumentChangeState(aPrime).registers = {
            kind: 'cached',
            steps: Object.freeze(nextARegisters),
          };
        }
      }

      const bPrime = createInternalDocumentChange(new Map(), {
        records: records.second,
      });

      attachV4Steps(bPrime, nextBRegisters);
      if (nextBRegisters.length > 0) {
        requireDocumentChangeState(bPrime).registers = {
          kind: 'cached',
          steps: Object.freeze(nextBRegisters),
        };
      }
      propagateDocumentStepFirstAt(a, b, aPrime);

      return { a: aPrime, b: bPrime, keptWrap: null };
    }

    if (rebasedV4.kind === 'filter-b') {
      const boundA = bindV4DocumentChange(a, value);
      const survivingChange = bindV4DocumentChange(
        createV4DocumentChange([...rebasedV4.survivingBSteps, ...bRegisters], {
          records: getInternalDocumentChangeRecords(b),
        }),
        value
      );
      const rebased = rebasedPair(
        boundA,
        survivingChange,
        value,
        options,
        records
      );
      const afterSurvivingB = survivingChange.apply(value);
      const afterB = b.apply(value);
      const undoDroppedSteps = invertV4Steps(
        afterSurvivingB,
        rebasedV4.droppedBSteps
      );
      const undoDropped = bindV4DocumentChange(
        createV4DocumentChange(undoDroppedSteps),
        afterB
      );
      const restored = undoDropped.apply(afterB);

      for (const root of touchedRoots) {
        if (
          !jsonEqual(
            valueRoot(restored, root),
            valueRoot(afterSurvivingB, root)
          )
        ) {
          return null;
        }
      }

      const aPrime = undoDropped.compose(rebased.a, afterB);

      attachLazyV4Steps(aPrime, afterB, aPrime.apply(afterB), {
        isSetValued: options.isSetValued,
      });
      propagateDocumentStepFirstAt(boundA, b, aPrime);

      return { a: aPrime, b: rebased.b, keptWrap: rebased.keptWrap };
    }

    const afterA = a.apply(value);
    const afterB = b.apply(value);
    const boundA = bindV4DocumentChange(
      createV4DocumentChange([...rebasedV4.aPrime, ...nextARegisters], {
        records: records.first,
      }),
      afterB
    );
    const boundB = bindV4DocumentChange(
      createV4DocumentChange([...rebasedV4.bPrime, ...nextBRegisters], {
        records: records.second,
      }),
      afterA
    );

    propagateDocumentStepFirstAt(a, b, boundA);

    return { a: boundA, b: boundB, keptWrap: null };
  } catch {
    return null;
  }
};

const rebindChangeNodeKeys = (
  target: DocumentChange,
  source: DocumentChange
): DocumentChange => {
  const elementKeys = new Map<string, NodeKey>();
  const textKeysByParent = new Map<string, NodeKey[]>();

  for (const [, rootChange] of getInternalDocumentChangeEntries(source)) {
    rootChange.collectInsertedNodeKeys(elementKeys, textKeysByParent);
  }
  if (elementKeys.size === 0 && textKeysByParent.size === 0) return target;

  let result = target;

  for (const [root, rootChange] of getInternalDocumentChangeEntries(target)) {
    const rebound = rootChange.applyNodeKeysById(elementKeys, textKeysByParent);

    if (rebound !== rootChange) {
      result = withInternalDocumentRootChange(result, root, rebound);
    }
  }

  if (result !== target) {
    copyV4StepsMetadata(target, result);
  }

  return result;
};

const sparseLookupForRebase = (
  targetValue: JsonEditorValue,
  appliedChange: DocumentChange,
  otherChange: DocumentChange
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
      const collectTouched = (
        root: string,
        docIndex: DocumentIndex,
        visitedTop: Set<number>,
        from: number,
        to: number
      ) => {
        const clampedFrom = Math.max(0, Math.min(from, docIndex.length));
        const clampedTo = Math.max(clampedFrom, Math.min(to, docIndex.length));

        for (const entry of docIndex.nodeRangesTouching(
          clampedFrom,
          clampedTo
        )) {
          if (entry.path.length !== 1) continue;
          const topIdx = entry.path[0];

          if (topIdx === undefined || visitedTop.has(topIdx)) continue;
          visitedTop.add(topIdx);
          collectIds(root, docIndex.node([topIdx]), [topIdx]);
        }
      };
      const roots = new Set([
        ...getInternalDocumentChangeRootKeys(appliedChange),
        ...getInternalDocumentChangeRootKeys(otherChange),
      ]);

      for (const root of roots) {
        const docIndex = valueRootIndex(targetValue, root);
        const visitedTop = new Set<number>();
        const appliedRoot = getInternalDocumentRootChange(appliedChange, root);
        const otherRoot = getInternalDocumentRootChange(otherChange, root);

        appliedRoot?.iterChangedRanges((_fB, _tB, fromAfter, toAfter) => {
          collectTouched(root, docIndex, visitedTop, fromAfter, toAfter);
        });
        otherRoot?.iterChangedRanges((fromBefore, toBefore) => {
          const mappedFrom = appliedRoot
            ? appliedRoot.mapPos(fromBefore, -1)
            : fromBefore;
          const mappedTo = appliedRoot
            ? appliedRoot.mapPos(toBefore, 1)
            : toBefore;

          if (mappedFrom === null || mappedTo === null) return;
          collectTouched(
            root,
            docIndex,
            visitedTop,
            Math.min(mappedFrom, mappedTo),
            Math.max(mappedFrom, mappedTo)
          );
        });
      }
      localMap = built;
    }

    return localMap.get(id) ?? null;
  };
};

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

  const editRoots = new Set([
    ...edit.createRoots,
    ...edit.deleteRoots,
    ...getInternalDocumentChangeRootKeys(edit),
  ]);
  const stepRoots = new Set([
    ...step.createRoots,
    ...step.deleteRoots,
    ...getInternalDocumentChangeRootKeys(step),
  ]);

  for (const root of edit.createRoots) {
    if (
      stepRoots.has(root) &&
      !(
        step.createRoots.has(root) &&
        !edit.deleteRoots.has(root) &&
        !step.deleteRoots.has(root)
      )
    ) {
      return true;
    }
  }
  for (const root of edit.deleteRoots) {
    if (stepRoots.has(root)) return true;
  }
  for (const root of step.createRoots) {
    if (
      editRoots.has(root) &&
      !(
        edit.createRoots.has(root) &&
        !edit.deleteRoots.has(root) &&
        !step.deleteRoots.has(root)
      )
    ) {
      return true;
    }
  }
  for (const root of step.deleteRoots) {
    if (editRoots.has(root)) return true;
  }

  return false;
};

/** @internal */
export const resolveV4HistoryDocumentChange = (
  base: JsonEditorValue,
  edit: DocumentChange,
  editAfter: JsonEditorValue,
  step: DocumentChange,
  stepAfter: JsonEditorValue,
  isSetValued: DocumentSetPropertyResolver,
  exact = false,
  canRemoveEmptyParent = false,
  deduplicateEqualRestores = false
): Readonly<{ a: DocumentChange; b: DocumentChange }> | null => {
  if (hasHistoryRootLifecycleConflict(edit, step)) return null;

  for (const root of edit.createRoots) {
    if (
      step.createRoots.has(root) &&
      !jsonEqual(valueRoot(editAfter, root), valueRoot(stepAfter, root))
    ) {
      return null;
    }
  }

  const hasExternalStepOrder = hasInternalDocumentChangeStepFirstAt(edit);

  if (hasExternalStepOrder) {
    const attachedStepFast = getV4Steps(step);

    if (
      !attachedStepFast ||
      attachedStepFast.length === 0 ||
      !attachedStepFast.every((item) => item.op === 'format_text')
    ) {
      return null;
    }
  }

  const attachedEdit = getV4Steps(edit);
  const attachedStep = getV4Steps(step);

  let editRawSteps: readonly V4Step[];
  let stepRawSteps: readonly V4Step[];

  try {
    editRawSteps =
      attachedEdit ??
      (edit.empty ? [] : extractV4Between(base, editAfter, { isSetValued }));
    stepRawSteps =
      attachedStep ??
      (step.empty ? [] : extractV4Between(base, stepAfter, { isSetValued }));
  } catch {
    return null;
  }

  const editRegSteps = getV4RecordSteps(edit);
  const stepRegSteps = getV4RecordSteps(step);
  const editDocSteps = editRawSteps.filter(
    (item) => item.op !== 'patch_record'
  );
  const stepDocSteps = stepRawSteps.filter(
    (item) => item.op !== 'patch_record'
  );

  if (
    !edit.empty &&
    editDocSteps.length === 0 &&
    editRegSteps.length === 0 &&
    getInternalDocumentChangeRecords(edit).size === 0
  ) {
    return null;
  }

  if (
    hasExternalStepOrder &&
    !editDocSteps.every((s) => s.op === 'format_text')
  ) {
    return null;
  }

  const resolved = resolveV4HistorySteps({
    base,
    canRemoveEmptyParent,
    deduplicateEqualRestores,
    editAfter,
    editDocSteps,
    editRegSteps,
    exact,
    isSetValued,
    stepAfter,
    stepDocSteps,
    stepRegSteps,
  });

  if (!resolved) return null;

  const records = {
    first: getInternalDocumentChangeRecords(edit),
    second: getInternalDocumentChangeRecords(step),
  };

  try {
    const b = rebindChangeNodeKeys(
      bindV4DocumentChange(
        createV4DocumentChange(resolved.nextStepSteps, {
          records: records.second,
        }),
        editAfter,
        { lookup: sparseLookupForRebase(editAfter, edit, step) }
      ),
      step
    );
    const a = rebindChangeNodeKeys(
      bindV4DocumentChange(
        createV4DocumentChange(resolved.nextEditSteps, {
          records: records.first,
        }),
        stepAfter,
        { lookup: sparseLookupForRebase(stepAfter, step, edit) }
      ),
      edit
    );

    return { a, b };
  } catch {
    return null;
  }
};

const tryRebaseV4DirectInternal = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue,
  options: RebaseOptions & Readonly<{ keepRecordWrites?: boolean }>,
  records: Readonly<{ first: RecordOps; second: RecordOps }>
): RebasedPair | null => {
  if (
    options.replay ||
    options.crossedMoves ||
    options.keepEqualInserts ||
    options.keepEqualMoves ||
    a.createRoots.size > 0 ||
    a.deleteRoots.size > 0 ||
    b.createRoots.size > 0 ||
    b.deleteRoots.size > 0
  ) {
    return null;
  }

  if (!hasAuthoritativeV4Source(a) || !hasAuthoritativeV4Source(b)) {
    return null;
  }

  const aSteps = getAuthoritativeV4Steps(a);
  const bSteps = getAuthoritativeV4Steps(b);

  if (aSteps === null || bSteps === null) return null;
  if (aSteps.length === 0 && bSteps.length === 0) return null;

  try {
    const res = rebaseV4Changes(value, aSteps, bSteps, {
      computeAfter: false,
      gridSpec: options.gridSpec,
      keepEqualEdits: options.keepEqualEdits,
    });

    if (!res.ok) return null;

    const aAfter = a.apply(value);
    const bAfter = b.apply(value);
    const boundA = rebindChangeNodeKeys(
      bindV4DocumentChange(
        createV4DocumentChange(res.aPrime, { records: records.first }),
        bAfter,
        { lookup: sparseLookupForRebase(bAfter, b, a) }
      ),
      a
    );
    const boundB = rebindChangeNodeKeys(
      bindV4DocumentChange(
        createV4DocumentChange(res.bPrime, { records: records.second }),
        aAfter,
        { lookup: sparseLookupForRebase(aAfter, a, b) }
      ),
      b
    );

    propagateDocumentStepFirstAt(a, b, boundA);

    return { a: boundA, b: boundB, keptWrap: null };
  } catch {
    return null;
  }
};

/** @internal */
export const transformInternalDocumentChange = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue,
  options: RebaseOptions & Readonly<{ keepRecordWrites?: boolean }> = {}
): RebasedPair => {
  const lifecycle = lifecycleConflictOf(a, b, value);

  if (lifecycle) {
    throw new Error(
      `Cannot transform concurrent root lifecycle changes for ${lifecycle.root}.`
    );
  }

  const records = options.keepRecordWrites
    ? {
        first: getInternalDocumentChangeRecords(a),
        second: getInternalDocumentChangeRecords(b),
      }
    : recordsRebasedOf(a, b);

  const rebasedV4 =
    tryRebaseV4ForReplay(a, b, value, options, records) ??
    tryRebaseV4DirectInternal(a, b, value, options, records);

  if (rebasedV4) return rebasedV4;

  const pair = rebasedPair(a, b, value, options, records);

  if (options.replay && !hasV4StepsSource(pair.a)) {
    const aAuthSteps = hasAuthoritativeV4Source(a)
      ? getAuthoritativeV4Steps(a)
      : null;
    const bSteps = getV4Steps(b);

    if (
      aAuthSteps &&
      bSteps &&
      bSteps.every(
        (step) =>
          step.op === 'insert_text' ||
          step.op === 'delete_text' ||
          step.op === 'format_text' ||
          step.op === 'set_props'
      ) &&
      !isUnboundV4DocumentChange(a) &&
      !isUnboundV4DocumentChange(b)
    ) {
      let disjoint = true;

      for (const [root, aRoot] of getInternalDocumentChangeEntries(a)) {
        const bRoot = getInternalDocumentRootChange(b, root);

        if (
          bRoot &&
          rangesOverlapOrTouch(rootChangeRanges(aRoot), rootChangeRanges(bRoot))
        ) {
          disjoint = false;
          break;
        }
      }
      if (disjoint) {
        attachV4Steps(pair.a, aAuthSteps);
      }
    }
  }

  return pair;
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

    if (root === 'main') {
      children = next;
    } else {
      setLazyRoot(ensureMutableRoots(), root, next);
    }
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

  if (roots && !hasRootNames(roots)) {
    roots = undefined;
  }

  const records = getInternalDocumentChangeRecords(change);
  const registerSteps = getV4RecordSteps(change);
  const nextValue: Record<string, unknown> = {};

  // Every field but records, whose read may serialize them: the store beside
  // the value carries them.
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

/**
 * Apply a change whose indexed results are already immutable.
 *
 * @internal
 */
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
    if (!Object.isFrozen(nextValue.roots)) {
      Object.freeze(nextValue.roots);
    }
  }

  return Object.freeze(nextValue);
};

/**
 * Internal pairwise convergence helper (first-wins on conflict, returning a
 * compensating `a` so both replay orders reach the same document).
 *
 * @internal
 */
export const transformDocumentChanges = (
  a: DocumentChange,
  b: DocumentChange,
  value: JsonEditorValue,
  options?: RebaseOptions
) => {
  const lifecycle = lifecycleConflictOf(a, b, value);

  if (lifecycle) {
    throw new Error(
      `Cannot transform concurrent root lifecycle changes for ${lifecycle.root}.`
    );
  }

  const aSteps = tryV4StepsOf(a, value, options?.isSetValued);
  const bSteps = tryV4StepsOf(b, value, options?.isSetValued);

  if (aSteps !== null && bSteps !== null) {
    const records = recordsRebasedOf(a, b);
    const res = rebaseV4Changes(value, aSteps, bSteps, {
      computeAfter: false,
      gridSpec: options?.gridSpec,
    });

    if (res.ok && records.unequal.length === 0) {
      let aOut = createV4DocumentChange(res.aPrime, {
        records: records.first,
      });
      let bOut = createV4DocumentChange(res.bPrime, {
        records: records.second,
      });

      if (!isUnboundV4DocumentChange(a) && !isUnboundV4DocumentChange(b)) {
        const aAfter = a.apply(value);
        const bAfter = b.apply(value);

        aOut = bindV4DocumentChange(aOut, bAfter);
        bOut = bindV4DocumentChange(bOut, aAfter);
      }

      return { a: aOut, b: bOut };
    }

    const aAfter = a.apply(value);
    const bAfter = b.apply(value);

    return {
      a: DocumentChange.between(bAfter, aAfter),
      b: DocumentChange.empty,
    };
  }

  const transformed = transformInternalDocumentChange(a, b, value);

  return { a: transformed.a, b: transformed.b };
};
