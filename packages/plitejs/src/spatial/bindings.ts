import { defineIndex } from '../core/index-bootstrap';
import { readCommittedBucketIndex } from '../core/index-engine';
import { definePlugin } from '../core/plugin-definition';
import { registerEditorRecordCommitHook } from '../core/record-commit-enforcement';
import { defineRecordSet } from '../core/record-schema';
import {
  getRecordSetVersion,
  readRecord,
  recordOpsBetween,
  type RecordStore,
} from '../core/record-store';
import { property } from '../core/schema-definition';
import type { EditorUpdateTransaction } from '../interfaces/editor';
import type {
  EditorBucketIndex,
  EditorIndexReader,
  IndexReadRecordsApi,
} from '../interfaces/index-engine';
import type {
  PropertyStringDescriptor,
  RecordSetHandle,
  RecordValueOfSpec,
  SchemaRecordField,
  SchemaRecordSet,
} from '../interfaces/schema';

/** Error thrown when binding lifecycle hooks fail to converge within `maxIterations`. */
export class SpatialBindingCycleError extends Error {
  readonly iterations: number;
  readonly bindingSet: string;

  constructor(bindingSet: string, iterations: number) {
    super(
      `Spatial binding lifecycle for "${bindingSet}" exceeded ${iterations} iterations (possible hook cycle).`
    );
    this.name = 'SpatialBindingCycleError';
    this.bindingSet = bindingSet;
    this.iterations = iterations;
  }
}

type BindingRecordFields<
  TProps extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<
  {
    fromId: PropertyStringDescriptor<Readonly<{ required: true }>>;
    toId: PropertyStringDescriptor<Readonly<{ required: true }>>;
  } & TProps
>;

type BindingRecordSetSpec<
  TProps extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<{
  fields: BindingRecordFields<TProps>;
  mutable: true;
  ownerField?: string;
  scope: 'document';
  suggestWritable?: boolean;
}>;

/** Typed CRDT binding set handle carrying its `#1` record set and O(degree) `#2` reverse indexes. */
export type SpatialBindingSet<
  TName extends string = string,
  TFromSpec extends SchemaRecordSet = SchemaRecordSet,
  TToSpec extends SchemaRecordSet = SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>> = Readonly<
    Record<string, SchemaRecordField>
  >,
> = Readonly<{
  /** O(degree) `#2` bucket index of binding IDs keyed by `fromId`. */
  byFrom: EditorBucketIndex;
  /** O(degree) `#2` bucket index of binding IDs keyed by `toId`. */
  byTo: EditorBucketIndex;
  /** Source endpoint `#1` record set handle. */
  from: RecordSetHandle<string, TFromSpec>;
  /** Binding record set name. */
  name: TName;
  /** Underlying mutable document-scoped `#1` record set handle. */
  recordSet: RecordSetHandle<TName, BindingRecordSetSpec<TProps>>;
  /** Target endpoint `#1` record set handle. */
  to: RecordSetHandle<string, TToSpec>;
}>;

/** Specification for `defineBindingSet`. */
export type DefineBindingSetSpec<
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>> = Readonly<
    Record<never, SchemaRecordField>
  >,
> = Readonly<{
  from: RecordSetHandle<string, TFromSpec>;
  ownerField?: string;
  props?: TProps;
  suggestWritable?: boolean;
  to: RecordSetHandle<string, TToSpec>;
}>;

/**
 * Define a typed document-scoped `#1` CRDT binding set connecting `from -> to`
 * with built-in O(degree) `#2` reverse bucket indexes (`byFrom` and `byTo`).
 */
export function defineBindingSet<
  const TName extends string,
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  const TProps extends Readonly<Record<string, SchemaRecordField>> = Readonly<
    Record<never, SchemaRecordField>
  >,
>(
  name: TName,
  spec: DefineBindingSetSpec<TFromSpec, TToSpec, TProps>
): SpatialBindingSet<TName, TFromSpec, TToSpec, TProps> {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new TypeError('defineBindingSet name must be a non-empty string.');
  }
  if (spec.from.spec.scope === 'session') {
    throw new TypeError(
      `defineBindingSet("${name}") cannot bind session-scoped source set "${spec.from.name}".`
    );
  }
  if (spec.to.spec.scope === 'session') {
    throw new TypeError(
      `defineBindingSet("${name}") cannot bind session-scoped target set "${spec.to.name}".`
    );
  }
  if (
    spec.props &&
    (Object.hasOwn(spec.props, 'fromId') || Object.hasOwn(spec.props, 'toId'))
  ) {
    throw new TypeError(
      `defineBindingSet("${name}") reserves "fromId" and "toId" fields.`
    );
  }

  const fields = Object.freeze({
    ...(spec.props ?? ({} as TProps)),
    fromId: property.string({ required: true }),
    toId: property.string({ required: true }),
  }) as BindingRecordFields<TProps>;

  const recordSpec = Object.freeze({
    fields,
    mutable: true as const,
    ...(spec.ownerField === undefined ? {} : { ownerField: spec.ownerField }),
    scope: 'document' as const,
    ...(spec.suggestWritable === undefined
      ? {}
      : { suggestWritable: spec.suggestWritable }),
  }) as BindingRecordSetSpec<TProps>;

  const recordSet = defineRecordSet(name, recordSpec);

  const byFrom = defineIndex(`${name}:byFrom`, {
    from: recordSet,
    keys: (record) => {
      const { fromId } = record as Readonly<{ fromId?: unknown }>;

      return typeof fromId === 'string' && fromId.length > 0 ? [fromId] : [];
    },
  });

  const byTo = defineIndex(`${name}:byTo`, {
    from: recordSet,
    keys: (record) => {
      const { toId } = record as Readonly<{ toId?: unknown }>;

      return typeof toId === 'string' && toId.length > 0 ? [toId] : [];
    },
  });

  return Object.freeze({
    byFrom,
    byTo,
    from: spec.from,
    name,
    recordSet,
    to: spec.to,
  });
}

type BindingRecordValue<
  TProps extends Readonly<Record<string, SchemaRecordField>>,
> = RecordValueOfSpec<BindingRecordSetSpec<TProps>>;

/** One resolved binding record entry returned by `readBindingsFrom` / `readBindingsTo`. */
export type SpatialBindingEntry<
  TProps extends Readonly<Record<string, SchemaRecordField>> = Readonly<
    Record<string, SchemaRecordField>
  >,
> = Readonly<{
  id: string;
  record: BindingRecordValue<TProps>;
}>;

/** Minimal read surface shared by `editor.read`, `state`, `tx`, and `IndexReadContext`. */
export type SpatialBindingReader = Readonly<{
  index: EditorIndexReader;
  records: Pick<IndexReadRecordsApi, 'get' | 'has'>;
}>;

/** Options controlling whether binding lookups include edges whose source or target record is missing. */
export type ReadBindingsOptions = Readonly<{
  /** Include edges whose `fromId` or `toId` is absent (default `false`, filtering concurrent-delete orphans). */
  includeDangling?: boolean;
}>;

const readBindingsByDirection = <
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>>,
>(
  reader: SpatialBindingReader,
  bindings: SpatialBindingSet<string, TFromSpec, TToSpec, TProps>,
  bucket: EditorBucketIndex,
  endpointId: string,
  options?: ReadBindingsOptions
): ReadonlyArray<SpatialBindingEntry<TProps>> => {
  const includeDangling = options?.includeDangling === true;
  const ids = reader.index(bucket, endpointId);

  if (ids.length === 0) return Object.freeze([]);

  const result: Array<SpatialBindingEntry<TProps>> = [];

  for (const id of ids) {
    const record = reader.records.get(bindings.recordSet, id);

    if (!record) continue;
    const typed = record as unknown as BindingRecordValue<TProps>;
    const { fromId, toId } = typed as Readonly<{
      fromId: string;
      toId: string;
    }>;

    if (
      !includeDangling &&
      (!reader.records.has(bindings.from, fromId) ||
        !reader.records.has(bindings.to, toId))
    ) {
      continue;
    }

    result.push(Object.freeze({ id, record: typed }));
  }

  return Object.freeze(result);
};

/** Read all outgoing bindings from `fromId` in O(degree), deterministically excluding dangling edges by default. */
export function readBindingsFrom<
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>>,
>(
  reader: SpatialBindingReader,
  bindings: SpatialBindingSet<string, TFromSpec, TToSpec, TProps>,
  fromId: string,
  options?: ReadBindingsOptions
): ReadonlyArray<SpatialBindingEntry<TProps>> {
  return readBindingsByDirection(
    reader,
    bindings,
    bindings.byFrom,
    fromId,
    options
  );
}

/** Read all incoming bindings pointing to `toId` in O(degree), deterministically excluding dangling edges by default. */
export function readBindingsTo<
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>>,
>(
  reader: SpatialBindingReader,
  bindings: SpatialBindingSet<string, TFromSpec, TToSpec, TProps>,
  toId: string,
  options?: ReadBindingsOptions
): ReadonlyArray<SpatialBindingEntry<TProps>> {
  return readBindingsByDirection(
    reader,
    bindings,
    bindings.byTo,
    toId,
    options
  );
}

/** Transactional lifecycle hooks invoked atomically at the end of local transactions. */
export type SpatialBindingHooks<
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<{
  onAfterChangeFrom?: (
    context: Readonly<{
      after: RecordValueOfSpec<TFromSpec>;
      before: RecordValueOfSpec<TFromSpec>;
      binding: BindingRecordValue<TProps>;
      bindingId: string;
      fromId: string;
      to: RecordValueOfSpec<TToSpec> | undefined;
      tx: EditorUpdateTransaction;
    }>
  ) => void;
  onAfterChangeTo?: (
    context: Readonly<{
      after: RecordValueOfSpec<TToSpec>;
      before: RecordValueOfSpec<TToSpec>;
      binding: BindingRecordValue<TProps>;
      bindingId: string;
      from: RecordValueOfSpec<TFromSpec> | undefined;
      toId: string;
      tx: EditorUpdateTransaction;
    }>
  ) => void;
  onBeforeDeleteFrom?: (
    context: Readonly<{
      binding: BindingRecordValue<TProps>;
      bindingId: string;
      from: RecordValueOfSpec<TFromSpec>;
      fromId: string;
      to: RecordValueOfSpec<TToSpec> | undefined;
      tx: EditorUpdateTransaction;
    }>
  ) => void;
  onBeforeDeleteTo?: (
    context: Readonly<{
      binding: BindingRecordValue<TProps>;
      bindingId: string;
      from: RecordValueOfSpec<TFromSpec> | undefined;
      to: RecordValueOfSpec<TToSpec>;
      toId: string;
      tx: EditorUpdateTransaction;
    }>
  ) => void;
  /**
   * Fires when `toId` is deleted in a transaction while `fromId` survives
   * (never fires when both `fromId` and `toId` are deleted in the same batch).
   */
  onBeforeIsolateTo?: (
    context: Readonly<{
      binding: BindingRecordValue<TProps>;
      bindingId: string;
      from: RecordValueOfSpec<TFromSpec>;
      fromId: string;
      to: RecordValueOfSpec<TToSpec>;
      toId: string;
      tx: EditorUpdateTransaction;
    }>
  ) => void;
}>;

/** Configuration for creating a binding lifecycle plugin with hooks and a transaction convergence limit. */
export type CreateBindingPluginSpec<
  TName extends string,
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>>,
> = Readonly<{
  bindings: SpatialBindingSet<TName, TFromSpec, TToSpec, TProps>;
  hooks?: SpatialBindingHooks<TFromSpec, TToSpec, TProps>;
  /** Maximum hook convergence rounds per transaction before throwing `SpatialBindingCycleError` (default `16`). */
  maxIterations?: number;
}>;

const readRawRecord = (
  store: RecordStore,
  setName: string,
  id: string
): Readonly<Record<string, unknown>> | undefined => {
  const version = getRecordSetVersion(store, setName);

  return readRecord(version, id);
};

const collectIncidentBindings = (
  beforeStore: RecordStore,
  currentStore: RecordStore,
  bindingSetName: string,
  committedLookup: (endpointId: string) => readonly string[],
  endpointIds: ReadonlySet<string>,
  field: 'fromId' | 'toId'
): Map<string, Readonly<Record<string, unknown>>> => {
  const incident = new Map<string, Readonly<Record<string, unknown>>>();

  // 1. O(degree) lookup from committed `#2` bucket index (avoids scanning all bindings).
  for (const endpointId of endpointIds) {
    for (const bindingId of committedLookup(endpointId)) {
      const current = readRawRecord(currentStore, bindingSetName, bindingId);

      if (current && current[field] === endpointId) {
        incident.set(bindingId, current);
      }
    }
  }

  // 2. O(delta) overlay for bindings created or patched in the current transaction.
  const bindingDiff = recordOpsBetween(beforeStore, currentStore).get(
    bindingSetName
  );

  if (bindingDiff) {
    for (const [bindingId, json] of bindingDiff) {
      if (json === null) {
        incident.delete(bindingId);
        continue;
      }
      const current = readRawRecord(currentStore, bindingSetName, bindingId);
      const endpoint = current?.[field];

      if (
        current &&
        typeof endpoint === 'string' &&
        endpointIds.has(endpoint)
      ) {
        incident.set(bindingId, current);
      }
    }
  }

  return incident;
};

/**
 * Create a plugin owning the binding record set schema and running
 * transactional local-only binding lifecycle hooks atomically at commit
 * finalization (with coalesced batch delete vs isolate semantics and cycle
 * rollback).
 */
export function createBindingPlugin<
  const TPluginName extends string,
  const TBindingName extends string,
  TFromSpec extends SchemaRecordSet,
  TToSpec extends SchemaRecordSet,
  TProps extends Readonly<Record<string, SchemaRecordField>>,
>(
  pluginName: TPluginName,
  spec: CreateBindingPluginSpec<TBindingName, TFromSpec, TToSpec, TProps>
) {
  const { bindings, hooks = {}, maxIterations = 16 } = spec;
  const fromSetName = bindings.from.name;
  const toSetName = bindings.to.name;
  const bindingSetName = bindings.recordSet.name;

  return definePlugin(pluginName, {
    activate(context) {
      const { editor } = context;
      const firedRoundsByTx = new WeakMap<object, number>();

      context.onCleanup(
        registerEditorRecordCommitHook(
          editor,
          ({ beforeRecords, committedRecords, draftRecords, round, tx }) => {
            if (round === 0) {
              firedRoundsByTx.set(tx, 0);
            }
            // Read committed `#2` bucket tables directly at `committedRecords` so hook
            // lookups remain O(degree + delta) even inside an active mutated draft.
            const committedByFrom = new Map<string, readonly string[]>();
            const committedByTo = new Map<string, readonly string[]>();
            const lookupCommittedFrom = (id: string): readonly string[] => {
              let cached = committedByFrom.get(id);

              if (!cached) {
                cached = readCommittedBucketIndex(
                  editor,
                  bindings.byFrom,
                  id,
                  committedRecords
                );
                committedByFrom.set(id, cached);
              }

              return cached;
            };
            const lookupCommittedTo = (id: string): readonly string[] => {
              let cached = committedByTo.get(id);

              if (!cached) {
                cached = readCommittedBucketIndex(
                  editor,
                  bindings.byTo,
                  id,
                  committedRecords
                );
                committedByTo.set(id, cached);
              }

              return cached;
            };

            const ops = recordOpsBetween(beforeRecords, draftRecords);
            const fromOps = ops.get(fromSetName);
            const toOps = ops.get(toSetName);

            if (!fromOps && !toOps) return;

            const droppedFrom = new Set<string>();
            const changedFrom = new Set<string>();

            if (fromOps) {
              for (const [id, json] of fromOps) {
                const hadBefore =
                  readRawRecord(beforeRecords, fromSetName, id) !== undefined;

                if (!hadBefore) continue;
                if (json === null) {
                  droppedFrom.add(id);
                } else {
                  changedFrom.add(id);
                }
              }
            }

            const droppedTo = new Set<string>();
            const changedTo = new Set<string>();

            if (toOps) {
              for (const [id, json] of toOps) {
                const hadBefore =
                  readRawRecord(beforeRecords, toSetName, id) !== undefined;

                if (!hadBefore) continue;
                if (json === null) {
                  droppedTo.add(id);
                } else {
                  changedTo.add(id);
                }
              }
            }

            if (
              droppedFrom.size === 0 &&
              changedFrom.size === 0 &&
              droppedTo.size === 0 &&
              changedTo.size === 0
            ) {
              return;
            }

            let countedThisRound = false;
            const recordRoundFiring = () => {
              if (countedThisRound) return;
              const nextFired = (firedRoundsByTx.get(tx) ?? 0) + 1;

              if (
                round === Number.POSITIVE_INFINITY ||
                nextFired > maxIterations
              ) {
                throw new SpatialBindingCycleError(
                  bindingSetName,
                  maxIterations
                );
              }

              firedRoundsByTx.set(tx, nextFired);
              countedThisRound = true;
            };

            const bindingsToAutoClean = new Map<
              string,
              Readonly<{ fromId?: string; toId?: string }>
            >();

            // 1. Handle deleted `to` endpoints (distinguishing batch delete vs isolate)
            //    without auto-dropping yet so `onBeforeDeleteFrom` still sees shared bindings.
            if (droppedTo.size > 0) {
              const incidentTo = collectIncidentBindings(
                committedRecords,
                draftRecords,
                bindingSetName,
                lookupCommittedTo,
                droppedTo,
                'toId'
              );
              const sortedIds = [...incidentTo.keys()].sort();

              for (const bindingId of sortedIds) {
                const binding = readRawRecord(
                  draftRecords,
                  bindingSetName,
                  bindingId
                );

                if (!binding) continue;
                const typedBinding =
                  binding as unknown as BindingRecordValue<TProps>;
                const { fromId, toId } = typedBinding as Readonly<{
                  fromId: string;
                  toId: string;
                }>;

                if (!droppedTo.has(toId)) continue;

                const beforeTo = readRawRecord(
                  beforeRecords,
                  toSetName,
                  toId
                ) as RecordValueOfSpec<TToSpec> | undefined;
                const currentFrom = tx.records.get(bindings.from, fromId);
                const fromAlsoDropped =
                  droppedFrom.has(fromId) || currentFrom === undefined;

                if (beforeTo && !fromAlsoDropped && hooks.onBeforeIsolateTo) {
                  recordRoundFiring();
                  hooks.onBeforeIsolateTo({
                    binding: typedBinding,
                    bindingId,
                    from: currentFrom,
                    fromId,
                    to: beforeTo,
                    toId,
                    tx,
                  });
                }

                const stillBinding = tx.records.get(
                  bindings.recordSet,
                  bindingId
                );

                if (
                  beforeTo &&
                  stillBinding &&
                  (stillBinding as Readonly<{ toId: string }>).toId === toId &&
                  hooks.onBeforeDeleteTo
                ) {
                  recordRoundFiring();
                  hooks.onBeforeDeleteTo({
                    binding:
                      stillBinding as unknown as BindingRecordValue<TProps>,
                    bindingId,
                    from: tx.records.get(bindings.from, fromId),
                    to: beforeTo,
                    toId,
                    tx,
                  });
                }

                bindingsToAutoClean.set(bindingId, { toId });
              }
            }

            // 2. Handle deleted `from` endpoints using the start-of-round binding snapshot
            //    so `onBeforeDeleteFrom` still fires even if `onBeforeDeleteTo` dropped the edge.
            if (droppedFrom.size > 0) {
              const incidentFrom = collectIncidentBindings(
                committedRecords,
                draftRecords,
                bindingSetName,
                lookupCommittedFrom,
                droppedFrom,
                'fromId'
              );
              const sortedIds = [...incidentFrom.keys()].sort();

              for (const bindingId of sortedIds) {
                const binding = readRawRecord(
                  draftRecords,
                  bindingSetName,
                  bindingId
                );

                if (!binding) continue;
                const typedBinding =
                  binding as unknown as BindingRecordValue<TProps>;
                const { fromId, toId } = typedBinding as Readonly<{
                  fromId: string;
                  toId: string;
                }>;

                if (!droppedFrom.has(fromId)) continue;

                const beforeFrom = readRawRecord(
                  beforeRecords,
                  fromSetName,
                  fromId
                ) as RecordValueOfSpec<TFromSpec> | undefined;

                if (beforeFrom && hooks.onBeforeDeleteFrom) {
                  recordRoundFiring();
                  hooks.onBeforeDeleteFrom({
                    binding: typedBinding,
                    bindingId,
                    from: beforeFrom,
                    fromId,
                    to: tx.records.get(bindings.to, toId),
                    tx,
                  });
                }

                const existing = bindingsToAutoClean.get(bindingId);

                bindingsToAutoClean.set(bindingId, {
                  ...existing,
                  fromId,
                });
              }
            }

            // 3. Auto-clean orphaned bindings that hooks neither dropped nor retargeted.
            for (const [bindingId, watched] of bindingsToAutoClean) {
              const afterHookBinding = tx.records.get(
                bindings.recordSet,
                bindingId
              );

              if (!afterHookBinding) continue;
              const typed = afterHookBinding as Readonly<{
                fromId: string;
                toId: string;
              }>;
              const orphanedTo =
                watched.toId !== undefined &&
                typed.toId === watched.toId &&
                !tx.records.has(bindings.to, watched.toId);
              const orphanedFrom =
                watched.fromId !== undefined &&
                typed.fromId === watched.fromId &&
                !tx.records.has(bindings.from, watched.fromId);

              if (orphanedTo || orphanedFrom) {
                recordRoundFiring();
                tx.records.drop(bindings.recordSet, bindingId);
              }
            }

            // 4. Handle changed surviving `from` endpoints.
            if (changedFrom.size > 0 && hooks.onAfterChangeFrom) {
              const incidentFrom = collectIncidentBindings(
                committedRecords,
                draftRecords,
                bindingSetName,
                lookupCommittedFrom,
                changedFrom,
                'fromId'
              );
              const sortedIds = [...incidentFrom.keys()].sort();

              for (const bindingId of sortedIds) {
                const binding = tx.records.get(bindings.recordSet, bindingId);

                if (!binding) continue;
                const typedBinding =
                  binding as unknown as BindingRecordValue<TProps>;
                const { fromId, toId } = typedBinding as Readonly<{
                  fromId: string;
                  toId: string;
                }>;

                if (!changedFrom.has(fromId)) continue;

                const beforeFrom = readRawRecord(
                  beforeRecords,
                  fromSetName,
                  fromId
                ) as RecordValueOfSpec<TFromSpec> | undefined;
                const afterFrom = readRawRecord(
                  draftRecords,
                  fromSetName,
                  fromId
                ) as RecordValueOfSpec<TFromSpec> | undefined;

                if (!beforeFrom || !afterFrom) continue;

                recordRoundFiring();
                hooks.onAfterChangeFrom({
                  after: afterFrom,
                  before: beforeFrom,
                  binding: typedBinding,
                  bindingId,
                  fromId,
                  to: tx.records.get(bindings.to, toId),
                  tx,
                });
              }
            }

            // 5. Handle changed surviving `to` endpoints.
            if (changedTo.size > 0 && hooks.onAfterChangeTo) {
              const incidentTo = collectIncidentBindings(
                committedRecords,
                draftRecords,
                bindingSetName,
                lookupCommittedTo,
                changedTo,
                'toId'
              );
              const sortedIds = [...incidentTo.keys()].sort();

              for (const bindingId of sortedIds) {
                const binding = tx.records.get(bindings.recordSet, bindingId);

                if (!binding) continue;
                const typedBinding =
                  binding as unknown as BindingRecordValue<TProps>;
                const { fromId, toId } = typedBinding as Readonly<{
                  fromId: string;
                  toId: string;
                }>;

                if (!changedTo.has(toId)) continue;

                const beforeTo = readRawRecord(
                  beforeRecords,
                  toSetName,
                  toId
                ) as RecordValueOfSpec<TToSpec> | undefined;
                const afterTo = readRawRecord(draftRecords, toSetName, toId) as
                  | RecordValueOfSpec<TToSpec>
                  | undefined;

                if (!beforeTo || !afterTo) continue;

                recordRoundFiring();
                hooks.onAfterChangeTo({
                  after: afterTo,
                  before: beforeTo,
                  binding: typedBinding,
                  bindingId,
                  from: tx.records.get(bindings.from, fromId),
                  toId,
                  tx,
                });
              }
            }
          }
        )
      );
    },
    schema: {
      records: {
        [bindings.recordSet.name]: bindings.recordSet.spec,
      },
    },
  });
}
