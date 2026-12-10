import { readAuthoredView } from '../../core/authored-runtime';
import {
  DocumentChange,
  documentChangeBetween,
} from '../../core/change/document-change';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import { gridSchemaSpecOf } from '../../core/change/v4/grid';
import { cloneValue } from '../../core/clone';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import {
  mapCanonicalPresenceToLens,
  mapLensPresenceToCanonical,
  projectDocumentChangeFromSnapshots,
  projectDocumentWithLens,
} from '../../core/lens-change-project';
import {
  type MutationBudget,
  validateMutationBudget,
} from '../../core/mutation-budget';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { applyDocumentChange } from '../../core/public-state';
import { withRecordConstraintReplayExempt } from '../../core/record-constraints';
import { getValueRecords, withValueRecords } from '../../core/record-store';
import {
  createElementIdMint,
  type ElementIdMint,
} from '../../core/reserved-element-id';
import { areEditorSchemaIdentitiesEqual } from '../../core/schema-compiler/canonical';
import {
  getSchemaLensGraphValidator,
  isForwardSchemaTransition,
  isSchemaLensGraph,
  SchemaLensError,
  translateDocumentChangeWithSchemaLens,
  translateDocumentWithSchemaLens,
} from '../../core/schema-lens';
import { computeLegacyIdentityKeyOrderWireSchemaFingerprint } from '../../core/schema-wire-fingerprint';
import { DEFAULT_SENSITIVITY_LATTICE } from '../../core/sensitivity';
import {
  bindSharedRoom,
  registerSyncActorElementMint,
  registerSyncWriterScope,
} from '../../core/shared-room';
import {
  commitOrigin,
  isValidIdempotencyKey,
  isValidOrigin,
  TRIGGER_MAX_HOP_DEPTH,
  type CommitOrigin,
} from '../../core/trigger';
import { createAuthoredEditorView } from '../../editor-runtime-view';
import type { AnyEditor, Editor, Value } from '../../interfaces/editor';
import type { SchemaLens } from '../../interfaces/schema-lens';
import { registerTelemetryHost } from '../../telemetry/internal';
import {
  createWireChunkBudget,
  createWireChunkReceiver,
  createWireChunkSender,
  encodeChunkAbort,
  isChunkFrame,
  normalizeChunkBytes,
  normalizeMaxDocumentBytes,
  parseChunkFrame,
  SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
  SYNC_MAX_CHUNKED_CHANGE_BYTES,
} from '../wire/chunking';
import type { ErasureCertificate } from '../wire/crypto-shred';
import { isPlainObject, readRoomEventFrame } from '../wire/json';
import {
  encodePresenceServerFrame,
  parsePresenceClientFrame,
  readPresencePeerState,
  SYNC_PRESENCE_PREFIX,
  type SyncPresencePeerState,
  type SyncWireSelection,
} from '../wire/presence';
import {
  type SyncBlocksRequest,
  type SyncClientMessage,
  type SyncDocumentSnapshot,
  type SyncHello,
  type SyncReauth,
  type SyncReceipt,
  type SyncRoomEvent,
  type SyncServerMessage,
  type SyncSkeletonRequest,
  type SyncSubmit,
  type SyncSubmitRefusal,
  SYNC_CLOSE,
  SYNC_LENS_WRITER,
  SYNC_MAX_BEFORE_WELCOME_BYTES,
  SYNC_MAX_EVENT_BYTES,
  SYNC_MAX_MESSAGE_BYTES,
  SYNC_MAX_TOKEN_LENGTH,
  SYNC_PING,
  SYNC_PONG,
  SYNC_PROTOCOL,
  SYNC_RULES,
  digestOf,
  documentDigestOf,
  documentOf,
  measureMessage,
  sameDocument,
  setValuedIn,
  schemaFingerprintOf,
} from '../wire/protocol';
import {
  buildIndexedDocumentBlocks,
  pageIndexedSkeleton,
  sliceIndexedDocumentBlocks,
} from '../wire/skeleton';
import { systemClock, uuidForClock } from '../wire/transport';
import { type MalformedSubmit, readClientMessage } from './client-message';
import { isGrantExpired, readSyncGrant, type SyncGrant } from './grant';
import { seedOwnersOf } from './owners';
import {
  createRoomSlotController,
  isRoomDivergedFromPeek,
  withUncertainStorageWrite,
} from './room-slot';
import { createServerComplianceApi } from './server-compliance';
import {
  ABUSE_REFUSALS,
  CHECKPOINT_EVERY,
  DEFAULT_MAX_ACTOR_LEASES,
  IDLE_MS,
  MAX_ALLOWED_ACTOR_LEASES,
  MAX_CACHED_PEER_REFUSALS,
  MAX_WAITING,
  MAX_WAITING_BYTES,
  REMOTE,
  RETENTION_MS,
  SERVER_LEASE_ID_PATTERN,
  SERVER_WRITER,
  TERMINAL_PEER_REFUSALS,
  attempt,
  checkpointSchemaAt,
  entrySchemaAt,
  refusal,
  resolveRoomAuthored,
  sameGrantAuthorization,
  seedScopesOf,
  serverPresencePeerIdOf,
  valueOf,
} from './server-helpers';
import { createServerOutboxApi } from './server-outbox-api';
import { createServerPresenceController } from './server-presence';
import { createServerProjectionController } from './server-projection';
import {
  createServerSettlePipeline,
  type SettleTurnMeta,
} from './server-settle';
import {
  SYNC_FEDERATION_ORIGIN,
  type LoadedRoom,
  type Member,
  type Peer,
  type Slot,
  type SyncBroadcastMatch,
  type SyncConnect,
  type SyncConnectedPeer,
  type SyncConnectionSnapshot,
  type SyncGetDocumentOptions,
  type SyncPeerMatch,
  type SyncProjectedConnectionCursor,
  type SyncRefusedEvent,
  type SyncServer,
  type SyncServerEditorView,
  type SyncServerOptions,
  type SyncServerRunResult,
  type SyncServerTurnOptions,
  type SyncServerUpdateTransaction,
  type SyncSettledEvent,
} from './server-types';
import type {
  Checkpoint,
  ExpectedActorLease,
  OutboxIntent,
  StoredEntry,
  StoredReceipt,
  StoredRoom,
  SyncSchemaBoundary,
  SyncStorageExpected,
} from './storage';

export type { SyncAccess, SyncDelegatedActor, SyncGrant } from './grant';

export {
  SYNC_FEDERATION_ORIGIN,
  type SyncActorLeaseResult,
  type SyncAdmitContext,
  type SyncAdmitDecision,
  type SyncBeforeCompactContext,
  type SyncBroadcastMatch,
  type SyncConnect,
  type SyncConnectRequest,
  type SyncConnectedPeer,
  type SyncConnection,
  type SyncConnectionSnapshot,
  type SyncGetDocumentOptions,
  type SyncGetSkeletonOptions,
  type SyncLensContext,
  type SyncMigrateContext,
  type SyncPeerMatch,
  type SyncProjectedConnectionCursor,
  type SyncRefusedEvent,
  type SyncRequest,
  type SyncServer,
  type SyncServerApplyFederatedErasureOptions,
  type SyncServerApplyFederatedErasureResult,
  type SyncServerApplyFederatedInput,
  type SyncServerApplyFederatedResult,
  type SyncServerCryptoShredOptions,
  type SyncServerEDiscoveryOptions,
  type SyncServerEditorView,
  type SyncServerHostHooks,
  type SyncServerOptions,
  type SyncServerPresenceInput,
  type SyncServerPresenceOptions,
  type SyncServerRunResult,
  type SyncServerTurnOptions,
  type SyncSettledEvent,
  type SyncTriggerContext,
} from './server-types';

/**
 * The authority for sync rooms. It admits each batch once, in log order, and
 * answers every retry from the receipt it stored with the entry.
 */
export const createSyncServer = <TEditor extends AnyEditor = Editor>({
  authorize,
  authored,
  checkpointEvery = CHECKPOINT_EVERY,
  chunkBytes,
  clock,
  editor: createEditor,
  holdTrustRoots,
  hostHooks,
  isGrantRevoked,
  lens: resolveLensOption,
  maxActorLeases = DEFAULT_MAX_ACTOR_LEASES,
  maxAggregateTransferBytes,
  maxChangeBytes = SYNC_MAX_MESSAGE_BYTES,
  maxDocumentBytes,
  migrate,
  onAdmit,
  onBeforeCompact,
  onError = (error) => {
    console.error('The sync room failed a turn.', error);
  },
  onRefused,
  onSettled,
  projectRead,
  projectionKey,
  retentionMs = RETENTION_MS,
  schemaLenses,
  sensitivityLattice: configuredSensitivityLattice,
  storage,
  triggers = [],
  unload: unloadAfter = 'idle',
}: SyncServerOptions<Value, readonly [], TEditor>): SyncServer<TEditor> => {
  if (schemaLenses !== undefined && !isSchemaLensGraph(schemaLenses)) {
    throw new TypeError(
      'SyncServerOptions.schemaLenses must be a SchemaLensGraph created with defineSchemaLensGraph().'
    );
  }
  const serverClock = clock ?? systemClock;
  const sensitivityLattice =
    configuredSensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const grantReadOptions = { sensitivityLattice } as const;
  const configuredHoldTrustRoots = holdTrustRoots
    ? [...holdTrustRoots]
    : undefined;
  const nowMs = () => serverClock.now();
  const waitUnref = (ms: number, fire: () => void): (() => void) => {
    if (clock) return clock.wait(ms, fire);
    const timer = setTimeout(fire, ms);

    unrefTimer(timer);

    return () => {
      clearTimeout(timer);
    };
  };
  const normalizePeerSchema = (peerSchema: string): string => {
    if (!schemaLenses) return peerSchema;

    return (
      attempt(() => schemaLenses.version(peerSchema)?.schema) ?? peerSchema
    );
  };
  const servesSchema = (room: LoadedRoom, peerSchema: string): boolean => {
    if (!room.serving) return false;
    const normalized = normalizePeerSchema(peerSchema);

    if (normalized === room.schema) return true;

    return Boolean(
      schemaLenses &&
      attempt(() => schemaLenses.resolve(room.schema, normalized))
    );
  };
  let cachedServerSchema: string | null = null;
  const getServerSchema = async (): Promise<string> => {
    if (cachedServerSchema !== null) return cachedServerSchema;
    const probe = createRoomEditor();

    try {
      cachedServerSchema = await schemaFingerprintOf(probe);

      return cachedServerSchema;
    } finally {
      probe.destroy();
    }
  };
  const resolveLensBetween = (
    fromSchema: string,
    toSchema: string
  ): SchemaLens | null => {
    if (fromSchema === toSchema) return null;

    return schemaLenses?.resolve(fromSchema, toSchema) ?? null;
  };
  const translateDocForPeer = (
    room: LoadedRoom,
    canonicalDoc: JsonEditorValue,
    peerSchema: string
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ ok: false }> => {
    if (peerSchema === room.schema) {
      return { document: canonicalDoc, ok: true };
    }
    const lens = resolveLensBetween(room.schema, peerSchema);

    if (!lens) return { ok: false };
    const translated = attempt(() =>
      documentOf(translateDocumentWithSchemaLens(canonicalDoc, lens))
    );

    if (!translated) return { ok: false };
    const validator = schemaLenses
      ? getSchemaLensGraphValidator(schemaLenses, peerSchema)
      : null;

    if (validator && !validator.validateDocument(translated)) {
      return { ok: false };
    }

    return { document: translated, ok: true };
  };
  if (!Number.isSafeInteger(checkpointEvery) || checkpointEvery < 1) {
    throw new RangeError(
      'checkpointEvery must be a positive safe whole number.'
    );
  }
  if (
    !Number.isSafeInteger(maxActorLeases) ||
    maxActorLeases < 1 ||
    maxActorLeases > MAX_ALLOWED_ACTOR_LEASES
  ) {
    throw new RangeError(
      `maxActorLeases must be an integer between 1 and ${MAX_ALLOWED_ACTOR_LEASES}.`
    );
  }
  if (!Array.isArray(triggers)) {
    throw new TypeError('SyncServerOptions.triggers must be an array.');
  }
  if (
    retentionMs !== null &&
    (typeof retentionMs !== 'number' ||
      !Number.isFinite(retentionMs) ||
      retentionMs < 0)
  ) {
    throw new RangeError(
      'retentionMs must be a non-negative finite number or null.'
    );
  }
  if (
    !Number.isSafeInteger(maxChangeBytes) ||
    maxChangeBytes <= 0 ||
    maxChangeBytes > SYNC_MAX_CHUNKED_CHANGE_BYTES
  ) {
    throw new RangeError(
      `maxChangeBytes must be a whole number from 1 to ${SYNC_MAX_CHUNKED_CHANGE_BYTES}.`
    );
  }
  const resolvedChunkBytes = normalizeChunkBytes(chunkBytes);
  const resolvedMaxDocumentBytes = normalizeMaxDocumentBytes(
    maxDocumentBytes,
    Math.max(SYNC_DEFAULT_MAX_DOCUMENT_BYTES, maxChangeBytes)
  );
  const resolvedAggregateBudgetBytes =
    maxAggregateTransferBytes !== undefined &&
    Number.isSafeInteger(maxAggregateTransferBytes) &&
    maxAggregateTransferBytes >= resolvedMaxDocumentBytes
      ? maxAggregateTransferBytes
      : Math.max(
          SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES,
          resolvedMaxDocumentBytes * 2
        );
  const chunkBudget = createWireChunkBudget(resolvedAggregateBudgetBytes);
  const effectiveCheckpointBytes = Math.max(
    SYNC_MAX_MESSAGE_BYTES,
    maxChangeBytes
  );
  const effectiveReadBytes = effectiveCheckpointBytes + maxChangeBytes;
  const effectiveMaxWaitingBytes = Math.max(
    MAX_WAITING_BYTES,
    maxChangeBytes + SYNC_MAX_BEFORE_WELCOME_BYTES
  );
  const effectiveMaxInboundLogicalBytes = Math.max(
    SYNC_MAX_MESSAGE_BYTES,
    maxChangeBytes + SYNC_MAX_BEFORE_WELCOME_BYTES
  );

  const createRoomEditor = () => {
    const editor = createEditor();

    bindSharedRoom(editor);

    return editor;
  };
  const reportError = (error: unknown) => {
    try {
      const reporter: (error: unknown) => unknown = onError;

      void Promise.resolve(reporter(error)).catch(() => {});
    } catch {
      // Never let a failing error reporter abort connection teardown.
    }
  };

  const slots = new Map<string, Slot>();

  const validateZeroRewrite = (
    candidate: JsonEditorValue,
    isSetValued: DocumentSetPropertyResolver
  ): boolean => {
    try {
      const probe: AnyEditor = createRoomEditor();
      const normalized = documentOf(candidate);

      probe.read.schema.assertDocument(normalized);

      const change = documentChangeBetween(valueOf(probe), normalized, {
        isSetValued,
      });

      if (!change.empty) {
        withRecordConstraintReplayExempt(() => {
          probe.update(REMOTE, () => {
            applyDocumentChange(getEditorRuntimeOwner(probe), change);
          });
        });
      }

      return sameDocument(valueOf(probe), normalized);
    } catch {
      return false;
    }
  };

  const load = async (name: string): Promise<LoadedRoom> => {
    const editor = createRoomEditor();
    const { authored: roomAuthored, hasAuthored } = resolveRoomAuthored(
      editor,
      authored
    );
    const schema = await schemaFingerprintOf(editor);
    const schemaIdentity = editor.read.schema.identity();
    const document = valueOf(editor);
    const isSetValued = setValuedIn(editor);
    const makeRoom = (stored: StoredRoom): LoadedRoom => ({
      actorMints: new Map(),
      authored: roomAuthored,
      checkpointed: stored.floor,
      editor,
      epoch: stored.epoch,
      estimatedDocBytes: null,
      floor: stored.floor,
      gridSpec: gridSchemaSpecOf(getCompiledEditorSchema(editor)),
      hasAuthored,
      head: stored.head,
      headEntry: null,
      isSetValued,
      logged: 0,
      name,
      pendingRollback: null,
      prevProjectionCache: new Map(),
      prevProjectionCacheVersion: -1,
      projectionCache: new Map(),
      projectionCacheVersion: -1,
      revision: stored.revision,
      rules: stored.rules,
      schema,
      schemaBoundaries: stored.schemaBoundaries ?? [],
      schemaIdentity: stored.schemaIdentity,
      serving: false,
      upgradeVersion: stored.upgradeVersion,
      value: document,
    });

    for (let loadAttempt = 0; loadAttempt < 8; loadAttempt += 1) {
      await storage.load(name, {
        checkpoint: { at: nowMs(), document, version: 0 },
        owners: () =>
          seedOwnersOf(
            roomAuthored.claimsIn(document),
            roomAuthored.decidedIn(document)
          ),
        rules: SYNC_RULES,
        schema,
        schemaIdentity,
        scopes: () => seedScopesOf(document),
      });

      const snapshot = await storage.readSnapshot(name);

      if (!snapshot) {
        throw new Error(`Room ${name} has no consistent snapshot at load.`);
      }

      let stored = snapshot.room;
      const room = makeRoom(stored);

      // Exact schema match: backfill legacy pre-Lane-2 rooms lacking schemaIdentity.
      if (stored.schema === schema) {
        if (stored.schemaIdentity === null) {
          const backfilled = await withUncertainStorageWrite(
            slots.get(name) ?? null,
            () =>
              storage.updateSchema(name, {
                expected: {
                  epoch: stored.epoch,
                  head: stored.head,
                  revision: stored.revision,
                },
                expectedSchema: stored.schema,
                rules: SYNC_RULES,
                schema,
                schemaIdentity,
                upgradeVersion: stored.upgradeVersion,
              })
          );

          if (!backfilled.ok) continue;
          stored = backfilled.room;
          room.revision = stored.revision;
          room.rules = stored.rules;
          room.schemaIdentity = stored.schemaIdentity;
        }

        const { baseValue } = replayEntries(
          name,
          snapshot.checkpoint,
          snapshot.entries,
          stored.head,
          stored.schemaBoundaries ?? [],
          stored.schema
        );

        room.value = baseValue;
        room.estimatedDocBytes = null;
        room.checkpointed = snapshot.checkpoint.version;
        room.logged = snapshot.logged;
        serveFromHead(room);

        return room;
      }

      // One-way repair for rooms saved under the non-canonical identity key order
      // wire hash (`fingerprint` serialized last): SHA-256 proves identity,
      // record contracts, records, and rules match verbatim.
      if (
        stored.rules <= SYNC_RULES &&
        areEditorSchemaIdentitiesEqual(stored.schemaIdentity, schemaIdentity) &&
        stored.schema ===
          computeLegacyIdentityKeyOrderWireSchemaFingerprint(
            editor,
            stored.rules
          )
      ) {
        const replaySchema =
          schemaLenses && !attempt(() => schemaLenses.version(stored.schema))
            ? schema
            : stored.schema;
        const { baseValue } = replayEntries(
          name,
          snapshot.checkpoint,
          snapshot.entries,
          stored.head,
          stored.schemaBoundaries ?? [],
          replaySchema
        );

        if (!validateZeroRewrite(baseValue, isSetValued)) {
          return room;
        }

        const promoted = await withUncertainStorageWrite(
          slots.get(name) ?? null,
          () =>
            storage.updateSchema(name, {
              expected: {
                epoch: stored.epoch,
                head: stored.head,
                revision: stored.revision,
              },
              expectedSchema: stored.schema,
              rules: SYNC_RULES,
              schema,
              schemaIdentity,
              upgradeVersion: stored.head,
            })
        );

        if (!promoted.ok) continue;

        const promotedRoom = makeRoom(promoted.room);

        promotedRoom.value = baseValue;
        promotedRoom.checkpointed = snapshot.checkpoint.version;
        promotedRoom.logged = snapshot.logged;
        serveFromHead(promotedRoom);

        return promotedRoom;
      }

      // Live schema-lens forward boundary promotion: preserves epoch, history, floor,
      // outbox, receipts, and deleted IDs without calling storage.reset().
      // Strictly forward-only (forbids warm older servers from downgrading a newer room).
      const isDescendingNamedVersion =
        stored.schemaIdentity?.kind === 'named' &&
        schemaIdentity.kind === 'named' &&
        stored.schemaIdentity.id === schemaIdentity.id &&
        stored.schemaIdentity.version > schemaIdentity.version;

      if (
        schemaLenses &&
        stored.rules <= SYNC_RULES &&
        !isDescendingNamedVersion
      ) {
        let forwardLens: SchemaLens | null = null;
        let resolvedFromSchema = stored.schema;

        try {
          if (isForwardSchemaTransition(schemaLenses, stored.schema, schema)) {
            forwardLens = schemaLenses.resolve(stored.schema, schema);
          } else if (
            stored.rules < SYNC_RULES &&
            stored.schemaIdentity !== null &&
            isForwardSchemaTransition(
              schemaLenses,
              stored.schemaIdentity,
              schema
            )
          ) {
            forwardLens = schemaLenses.resolve(stored.schemaIdentity, schema);
            resolvedFromSchema =
              schemaLenses.version(stored.schemaIdentity)?.schema ??
              stored.schema;
          }
        } catch {
          forwardLens = null;
        }

        if (forwardLens !== null) {
          const replayed = attempt(() =>
            replayEntries(
              name,
              snapshot.checkpoint,
              snapshot.entries,
              stored.head,
              stored.schemaBoundaries ?? [],
              resolvedFromSchema
            )
          );

          if (!replayed) return room;

          const translated = attempt(() =>
            documentOf(
              translateDocumentWithSchemaLens(replayed.baseValue, forwardLens)
            )
          );

          if (!translated || !validateZeroRewrite(translated, isSetValued)) {
            return room;
          }

          const expected = {
            epoch: stored.epoch,
            head: stored.head,
            revision: stored.revision,
          };
          const promoted = await withUncertainStorageWrite(
            slots.get(name) ?? null,
            () =>
              storage.updateSchema(name, {
                boundary: {
                  checkpoint: {
                    at: nowMs(),
                    document: translated,
                    version: stored.head,
                  },
                  fromSchema: resolvedFromSchema,
                  owners: seedOwnersOf(
                    roomAuthored.claimsIn(translated),
                    roomAuthored.decidedIn(translated)
                  ),
                  scopes: seedScopesOf(translated),
                  version: stored.head,
                },
                expected,
                expectedSchema: stored.schema,
                rules: SYNC_RULES,
                schema,
                schemaIdentity,
                upgradeVersion:
                  stored.rules === SYNC_RULES
                    ? stored.upgradeVersion
                    : stored.head,
              })
          );

          if (!promoted.ok) continue;

          const promotedRoom = makeRoom(promoted.room);

          promotedRoom.value = translated;
          promotedRoom.checkpointed = stored.head;
          promotedRoom.logged = 0;
          serveFromHead(promotedRoom);

          return promotedRoom;
        }
      }

      // Lineage-ordered ascending schema evolution: requires named identity,
      // matching lineage id, and non-decreasing version and rules.
      const from = stored.schemaIdentity;

      if (
        !from ||
        from.kind !== 'named' ||
        schemaIdentity.kind !== 'named' ||
        from.id !== schemaIdentity.id ||
        from.version > schemaIdentity.version ||
        stored.rules > SYNC_RULES
      ) {
        return room;
      }

      const { baseValue } = replayEntries(
        name,
        snapshot.checkpoint,
        snapshot.entries,
        stored.head
      );
      const expected = {
        epoch: stored.epoch,
        head: stored.head,
        revision: stored.revision,
      };

      if (from.version < schemaIdentity.version) {
        if (migrate) {
          let migrated: JsonEditorValue | null | undefined;

          try {
            migrated = await migrate({
              document: cloneValue(documentOf(baseValue)),
              from,
              room: name,
              to: schemaIdentity,
            });
          } catch (error) {
            reportError(error);

            return room;
          }

          if (
            !migrated ||
            typeof migrated !== 'object' ||
            !validateZeroRewrite(migrated, isSetValued)
          ) {
            return room;
          }

          const nextDoc = documentOf(migrated);

          if (sameDocument(nextDoc, baseValue) && stored.rules === SYNC_RULES) {
            const promoted = await withUncertainStorageWrite(
              slots.get(name) ?? null,
              () =>
                storage.updateSchema(name, {
                  expected,
                  expectedSchema: stored.schema,
                  rules: SYNC_RULES,
                  schema,
                  schemaIdentity,
                  upgradeVersion: stored.head,
                })
            );

            if (!promoted.ok) continue;
            const promotedRoom = makeRoom(promoted.room);

            promotedRoom.value = baseValue;
            promotedRoom.checkpointed = snapshot.checkpoint.version;
            promotedRoom.logged = snapshot.logged;
            serveFromHead(promotedRoom);

            return promotedRoom;
          }

          const resetResult = await withUncertainStorageWrite(
            slots.get(name) ?? null,
            () =>
              storage.reset(
                name,
                {
                  checkpoint: {
                    at: nowMs(),
                    document: nextDoc,
                    version: 0,
                  },
                  owners: () =>
                    seedOwnersOf(
                      roomAuthored.claimsIn(nextDoc),
                      roomAuthored.decidedIn(nextDoc)
                    ),
                  rules: SYNC_RULES,
                  schema,
                  schemaIdentity,
                  scopes: () => seedScopesOf(nextDoc),
                },
                expected
              )
          );

          if (!resetResult.ok) {
            if (resetResult.reason === 'legal-hold') {
              return room;
            }
            continue;
          }

          const migratedRoom = makeRoom(resetResult.room);

          migratedRoom.value = nextDoc;
          migratedRoom.checkpointed = 0;
          migratedRoom.logged = 0;
          serveFromHead(migratedRoom);

          return migratedRoom;
        }

        if (
          stored.rules !== SYNC_RULES ||
          !validateZeroRewrite(baseValue, isSetValued)
        ) {
          return room;
        }

        const promoted = await withUncertainStorageWrite(
          slots.get(name) ?? null,
          () =>
            storage.updateSchema(name, {
              expected,
              expectedSchema: stored.schema,
              rules: SYNC_RULES,
              schema,
              schemaIdentity,
              upgradeVersion: stored.head,
            })
        );

        if (!promoted.ok) continue;

        const promotedRoom = makeRoom(promoted.room);

        promotedRoom.value = baseValue;
        promotedRoom.checkpointed = snapshot.checkpoint.version;
        promotedRoom.logged = snapshot.logged;
        serveFromHead(promotedRoom);

        return promotedRoom;
      }

      // Same named version: allow rules-only promotion only when fingerprint is identical.
      if (
        from.fingerprint === schemaIdentity.fingerprint &&
        stored.rules < SYNC_RULES &&
        validateZeroRewrite(baseValue, isSetValued)
      ) {
        const promoted = await withUncertainStorageWrite(
          slots.get(name) ?? null,
          () =>
            storage.updateSchema(name, {
              expected,
              expectedSchema: stored.schema,
              rules: SYNC_RULES,
              schema,
              schemaIdentity,
              upgradeVersion: stored.head,
            })
        );

        if (!promoted.ok) continue;

        const promotedRoom = makeRoom(promoted.room);

        promotedRoom.value = baseValue;
        promotedRoom.checkpointed = snapshot.checkpoint.version;
        promotedRoom.logged = snapshot.logged;
        serveFromHead(promotedRoom);

        return promotedRoom;
      }

      return room;
    }

    throw new Error(`Room ${name} could not resolve concurrent schema update.`);
  };

  const serveFromHead = (room: LoadedRoom) => {
    const { editor, isSetValued, value } = room;
    const change = documentChangeBetween(
      valueOf(editor),
      withValueRecords({ ...value }, getValueRecords(value)),
      {
        isSetValued,
      }
    );

    if (!change.empty) {
      withRecordConstraintReplayExempt(() => {
        editor.update(REMOTE, () => {
          applyDocumentChange(getEditorRuntimeOwner(editor), change);
        });
      });
    }
    room.serving = sameDocument(valueOf(editor), value);
  };

  const renewEditor = (room: LoadedRoom) => {
    room.editor = createRoomEditor();
    serveFromHead(room);
  };

  const rollbackRoomEditor = (room: LoadedRoom, changes: DocumentChange) => {
    const inverse = attempt(() => changes.invert(room.value));

    if (!inverse) {
      renewEditor(room);

      return;
    }

    try {
      withRecordConstraintReplayExempt(() => {
        room.editor.update(REMOTE, () => {
          applyDocumentChange(getEditorRuntimeOwner(room.editor), inverse);
        });
      });
    } catch {
      renewEditor(room);

      return;
    }

    if (!sameDocument(valueOf(room.editor), room.value)) {
      renewEditor(room);
    }
  };

  const flushPendingRollback = (room: LoadedRoom) => {
    const pending = room.pendingRollback;

    if (!pending) return;

    room.pendingRollback = null;
    rollbackRoomEditor(room, pending);
  };

  const actorMintOf = (room: LoadedRoom, actor: string): ElementIdMint => {
    let mint = room.actorMints.get(actor);

    if (!mint) {
      mint = createElementIdMint();
      room.actorMints.set(actor, mint);
    }

    return mint;
  };

  const checkpointAt = async (name: string, version: number) => {
    const checkpoint = await storage.checkpoint(name, version);

    if (!checkpoint) {
      throw new Error(`Room ${name} has no checkpoint at ${version}.`);
    }

    return checkpoint;
  };

  const replayEntries = (
    name: string,
    checkpoint: Checkpoint,
    entries: readonly StoredEntry[],
    base: number,
    boundaries: readonly SyncSchemaBoundary[] = [],
    currentSchema?: string
  ) => {
    let baseValue: JsonEditorValue = checkpoint.document;
    let expectedVersion = checkpoint.version + 1;
    const gap: Array<Readonly<{ change: DocumentChange; writer: string }>> = [];

    if (boundaries.length === 0 || !currentSchema || !schemaLenses) {
      for (const entry of entries) {
        if (entry.version !== expectedVersion) {
          throw new Error(
            `Room ${name} entry log gap at version ${expectedVersion} (saw ${entry.version}).`
          );
        }
        expectedVersion += 1;

        const change = DocumentChange.fromJSON(entry.change);

        if (entry.version <= base) baseValue = change.apply(baseValue);
        else gap.push({ change, writer: entry.writer });
      }
      if (expectedVersion <= base) {
        throw new Error(
          `Room ${name} entry log ended at ${expectedVersion - 1} before base ${base}.`
        );
      }

      return { baseValue, gap };
    }

    let docSchema = checkpointSchemaAt(
      boundaries,
      currentSchema,
      checkpoint.version
    );
    let runningDoc = baseValue;

    for (const entry of entries) {
      if (entry.version !== expectedVersion) {
        throw new Error(
          `Room ${name} entry log gap at version ${expectedVersion} (saw ${entry.version}).`
        );
      }
      expectedVersion += 1;

      const eSchema = entrySchemaAt(boundaries, currentSchema, entry.version);
      const rawChange = DocumentChange.fromJSON(entry.change);

      if (eSchema !== docSchema) {
        const stepLens = resolveLensBetween(docSchema, eSchema);

        if (!stepLens) {
          throw new Error(
            `Room ${name} missing schema lens from ${docSchema} to ${eSchema} at version ${entry.version}.`
          );
        }
        runningDoc = documentOf(
          translateDocumentWithSchemaLens(runningDoc, stepLens)
        );
        docSchema = eSchema;
      }

      if (entry.version <= base) {
        runningDoc = rawChange.apply(runningDoc);
        baseValue = runningDoc;
      } else {
        let gapChange = rawChange;

        if (eSchema !== currentSchema) {
          const toCurrent = resolveLensBetween(eSchema, currentSchema);

          if (!toCurrent) {
            throw new Error(
              `Room ${name} missing schema lens from ${eSchema} to ${currentSchema} at gap version ${entry.version}.`
            );
          }
          gapChange = translateDocumentChangeWithSchemaLens({
            base: runningDoc,
            change: rawChange,
            lens: toCurrent,
          });
        }
        runningDoc = rawChange.apply(runningDoc);
        gap.push({ change: gapChange, writer: entry.writer });
      }
    }
    if (expectedVersion <= base) {
      throw new Error(
        `Room ${name} entry log ended at ${expectedVersion - 1} before base ${base}.`
      );
    }

    const nativeBaseValue = baseValue;
    const baseDocSchema =
      base === checkpoint.version
        ? checkpointSchemaAt(boundaries, currentSchema, checkpoint.version)
        : entrySchemaAt(boundaries, currentSchema, base);

    if (baseDocSchema !== currentSchema) {
      const toCurrent = resolveLensBetween(baseDocSchema, currentSchema);

      if (!toCurrent) {
        throw new Error(
          `Room ${name} missing schema lens from ${baseDocSchema} to ${currentSchema} at base ${base}.`
        );
      }
      baseValue = documentOf(
        translateDocumentWithSchemaLens(baseValue, toCurrent)
      );
    }

    return {
      baseValue,
      gap,
      nativeBaseSchema: baseDocSchema,
      nativeBaseValue,
    };
  };

  const replay = async (
    name: string,
    checkpoint: Checkpoint,
    base: number,
    boundaries: readonly SyncSchemaBoundary[] = [],
    currentSchema?: string
  ) =>
    replayEntries(
      name,
      checkpoint,
      await storage.entries(name, checkpoint.version),
      base,
      boundaries,
      currentSchema
    );

  const storedHistory = async (room: LoadedRoom, base: number) => {
    if (
      base < room.floor ||
      base < (await storage.reach(room.name, effectiveReadBytes))
    ) {
      return null;
    }

    const [at] = await storage.checkpoints(room.name, base);

    if (at === undefined) return null;

    return replay(
      room.name,
      await checkpointAt(room.name, at.version),
      base,
      room.schemaBoundaries,
      room.schema
    );
  };

  const historyOf = (room: LoadedRoom, base: number) =>
    base === room.head
      ? {
          baseValue: room.value,
          gap: [],
          nativeBaseSchema: room.schema,
          nativeBaseValue: room.value,
        }
      : storedHistory(room, base);

  const unload = (name: string, slot: Slot) => {
    if (slot.room !== null) {
      slot.lastKnownSchema = slot.room.schema;
    }
    slot.room = null;
    if (
      slots.get(name) === slot &&
      slot.connections.size === 0 &&
      slot.peers.size === 0 &&
      slot.pendingTurns === 0 &&
      slot.pendingObservers === 0 &&
      slot.serverPresence.size === 0
    ) {
      slot.idle?.();
      slot.idle = undefined;
      slots.delete(name);
    }
  };

  const unrefTimer = (timer: ReturnType<typeof setTimeout>) => {
    if (
      typeof timer === 'object' &&
      timer !== null &&
      'unref' in timer &&
      typeof timer.unref === 'function'
    ) {
      timer.unref();
    }
  };

  const touch = (name: string, slot: Slot) => {
    if (unloadAfter === 'host') return;
    slot.idle?.();
    slot.idle = waitUnref(IDLE_MS, () => {
      void enqueueSlotTurn(
        name,
        slot,
        () => {
          unload(name, slot);
        },
        { checkUnload: true, touchIdle: false }
      ).catch((error: unknown) => {
        reportError(error);
      });
    });
  };

  const slotOf = (name: string) => {
    let slot = slots.get(name);

    if (!slot) {
      slot = {
        actorGrantEpoch: new Map(),
        connections: new Set(),
        grantEpoch: 0,
        hookDepth: 0,
        hookTurns: [Promise.resolve()],
        hydratedLeases: false,
        lastKnownSchema: null,
        name,
        needsReconcile: false,
        observerChain: Promise.resolve(),
        peers: new Set(),
        pendingObservers: 0,
        pendingTurns: 0,
        room: null,
        serverPresence: new Map(),
        syncHookDepth: 0,
      };
      slots.set(name, slot);
    }

    return slot;
  };

  const serverHookToken = {};

  const roomSlot = createRoomSlotController({
    bringUp: (room, slot, excludePeer) => bringUp(room, slot, excludePeer),
    clearServerPresenceLeases: (name, slot, broadcast) =>
      clearServerPresenceLeases(name, slot, broadcast),
    flushPendingRollback: (room) => flushPendingRollback(room),
    hydrateSlotLeases: (name, slot, now) => hydrateSlotLeases(name, slot, now),
    initRestoredPeers: (room, slot, excludePeer) =>
      initRestoredPeers(room, slot, excludePeer),
    live: (peer, now) => live(peer, now),
    load: (name) => load(name),
    normalizeHydratedPresence: (slot, presence) =>
      normalizeHydratedPresence(slot, presence),
    nowMs: () => nowMs(),
    refuseOtherEpochs: (room, slot, excludePeer) =>
      refuseOtherEpochs(room, slot, excludePeer),
    serverHookToken,
    slotOf: (name) => slotOf(name),
    storage,
    touch: (name, slot) => touch(name, slot),
    unload: (name, slot) => unload(name, slot),
  });
  const {
    enqueueSlotTurn,
    inRoom,
    prepareSlotRoom,
    recoverSlotFailClosed,
    reloadSlotFromStorage,
    syncRoomOnPeek,
    writeTurn,
  } = roomSlot;

  const enqueueObserver = (name: string, fn: () => Promise<void> | void) => {
    const slot = slotOf(name);

    slot.pendingObservers += 1;
    slot.observerChain = slot.observerChain
      .then(() => fn())
      .catch((error: unknown) => {
        reportError(error);
      })
      .finally(() => {
        slot.pendingObservers -= 1;
        if (
          slot.pendingObservers === 0 &&
          slot.pendingTurns === 0 &&
          !slot.room &&
          slot.connections.size === 0 &&
          slot.peers.size === 0 &&
          slot.serverPresence.size === 0
        ) {
          unload(name, slot);
        }
      });
  };

  const emitSettled = (event: SyncSettledEvent) => {
    if (!onSettled) return;
    const frozen = Object.freeze({
      ...event,
      ...(event.change === undefined
        ? {}
        : { change: cloneValue(event.change) }),
      ...(event.entryMeta === undefined
        ? {}
        : { entryMeta: cloneValue(event.entryMeta) }),
      ...(event.outbox === undefined
        ? {}
        : { outbox: Object.freeze(cloneValue(event.outbox)) }),
    });

    enqueueObserver(event.room, () => onSettled(frozen));
  };

  const emitRefused = (event: SyncRefusedEvent) => {
    if (!onRefused) return;
    const frozen = Object.freeze(event);

    enqueueObserver(event.room, () => onRefused(frozen));
  };

  const live = (peer: Peer, now = nowMs()): boolean => {
    if (!peer.open) return false;
    if (peer.grant && isGrantExpired(peer.grant, now)) {
      peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

      return false;
    }

    return true;
  };

  const matchesPeer = (peer: Peer, match: SyncPeerMatch): boolean => {
    if (match.actor === undefined && match.peer === undefined) return false;
    if (match.peer !== undefined && peer.id !== match.peer) return false;
    if (match.actor !== undefined && peer.grant?.actor !== match.actor) {
      return false;
    }

    return true;
  };

  const freezeGrantForPredicate = (grant: SyncGrant): SyncGrant => {
    const meta =
      grant.meta === undefined
        ? undefined
        : Object.freeze(cloneValue(grant.meta));

    return grant.access === 'read'
      ? Object.freeze({
          ...grant,
          ...(meta === undefined ? {} : { meta }),
        })
      : Object.freeze({
          ...grant,
          ...(grant.delegatedActors === undefined
            ? {}
            : { delegatedActors: Object.freeze([...grant.delegatedActors]) }),
          ...(meta === undefined ? {} : { meta }),
        });
  };

  const refuseOtherEpochsForEpoch = (
    epoch: string,
    slot: Slot,
    excludePeer?: Peer
  ) => {
    const now = nowMs();

    for (const peer of [...slot.peers]) {
      if (peer === excludePeer || !live(peer, now)) continue;
      if (peer.welcomedEpoch === epoch) continue;
      peer.deliver({ epoch, reason: 'epoch', type: 'refused' });
      peer.teardown(SYNC_CLOSE.epoch, 'The room epoch changed.');
    }
  };

  const refuseOtherEpochs = (
    room: LoadedRoom,
    slot: Slot,
    excludePeer?: Peer
  ) => {
    refuseOtherEpochsForEpoch(room.epoch, slot, excludePeer);
  };

  const initRestoredPeers = (
    room: LoadedRoom,
    slot: Slot,
    excludePeer?: Peer
  ) => {
    const derivedCursor = Math.max(room.head - 1, 0);

    for (const peer of [...slot.peers]) {
      if (peer === excludePeer) continue;
      if (
        peer.grant !== null &&
        peer.lens === null &&
        (resolveLensOption || peer.grant.scope !== undefined)
      ) {
        const resolved = resolveGrantLens(room.name, peer.grant);

        if (!resolved.ok) {
          reportError(resolved.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');
          continue;
        }
        peer.lens = resolved.lens;
      }
      if (peer.sentThrough === null) {
        peer.sentThrough = derivedCursor;
      }
      // Seed delivered presence tracking once for restored lens peers so
      // post-hibernation disconnects still deliver presence_leave for peers visible
      // before wake without swallowing newly visible cursors on live peers.
      if (peer.lens !== null && peer.needsRestoredPresenceSeed) {
        peer.needsRestoredPresenceSeed = false;
        const now = nowMs();

        for (const [departedId, departedState] of peer.pendingColdLeaves) {
          const proj = presenceForRecipient(
            departedState,
            peer,
            room,
            room.name,
            false
          );

          if (hasVisiblePresence(proj) && live(peer, now)) {
            peer.sendRaw(
              encodePresenceServerFrame({
                peer: departedId,
                type: 'presence_leave',
              })
            );
          }
        }
        peer.pendingColdLeaves.clear();
        for (const [leaseId, lease] of slot.serverPresence) {
          if (lease.expiresAt <= now) continue;
          const proj = presenceForRecipient(
            lease.presence,
            peer,
            room,
            room.name
          );

          if (hasVisiblePresence(proj)) {
            peer.lastDeliveredPresence.set(leaseId, presenceDedupKey(proj));
          }
        }
        for (const other of slot.peers) {
          if (other === peer || !live(other, now) || other.presence === null) {
            continue;
          }
          const proj = presenceForRecipient(
            other.presence,
            peer,
            room,
            room.name
          );

          if (proj.selection !== null || proj.meta !== undefined) {
            peer.lastDeliveredPresence.set(other.id, presenceDedupKey(proj));
          }
        }
      }
    }
  };

  const { settleIn } = createServerSettlePipeline<TEditor>({
    advanceServerPresenceLeases: (
      name,
      slot,
      epoch,
      version,
      commit,
      beforeDoc,
      now
    ) =>
      advanceServerPresenceLeases(
        name,
        slot,
        epoch,
        version,
        commit,
        beforeDoc,
        now
      ),
    checkpointAt,
    checkpointEvery,
    effectiveCheckpointBytes,
    effectiveReadBytes,
    emitSettled,
    flushPendingRollback,
    getTelemetryHost: () => server,
    historyOf,
    hostHooks,
    maxChangeBytes,
    nowMs,
    onAdmit,
    onBeforeCompact,
    projectLensForRoom: (room, grant, lens) =>
      projectLensForRoom(room, grant, lens),
    recordPeerLensMapping: (peer, projected, canonical) =>
      recordPeerLensMapping(peer, projected, canonical),
    remapReservationThroughSteps: (reservation, steps, beforeDoc) =>
      remapReservationThroughSteps(reservation, steps, beforeDoc),
    renewEditor,
    replay,
    reportError,
    resolveLensBetween,
    resolvedMaxDocumentBytes,
    retentionMs,
    rollbackRoomEditor,
    schemaLenses,
    serverClock,
    serverHookToken,
    servesSchema,
    slots,
    storage,
    translateDocForPeer,
    triggers,
  });
  const {
    catchUpOf,
    isProjectedGrant,
    isReadOnlyProjectedGrant,
    makeProjectionToken,
    projectDocument,
    projectForRoom,
    projectLensForRoom,
    recordPeerLensMapping,
    resetPeerLensState,
    resolveGrantLens,
  } = createServerProjectionController({
    effectiveReadBytes,
    historyOf,
    projectRead,
    projectionKey,
    resolveLensBetween,
    resolveLensOption,
    resolvedMaxDocumentBytes,
    schemaLenses,
    sensitivityLattice,
    serverClock,
    storage,
    translateDocForPeer,
  });

  const {
    advanceServerPresenceLeases,
    broadcastPresenceLeavePeer,
    broadcastPresenceState,
    clearServerPresenceLeases,
    deliverPresenceState,
    hasProjectedPresenceFields,
    hasVisiblePresence,
    hydrateSlotLeases,
    maskProjectedPresence,
    normalizeHydratedPresence,
    presenceDedupKey,
    presenceForRecipient,
    pruneRoomActorLeases,
    remapReservationThroughSteps,
    setPresence,
    stripProjectedPresenceFields,
    stripSocketReservation,
  } = createServerPresenceController({
    enqueueSlotTurn,
    getCachedServerSchema: () => cachedServerSchema,
    grantReadOptions,
    hostHooks,
    isProjectedGrant,
    live,
    maxActorLeases,
    nowMs,
    projectLensForRoom,
    projectRead,
    reportError,
    resolveGrantLens,
    schemaLenses,
    slotOf,
    storage,
    syncRoomOnPeek,
    translateDocForPeer,
    unloadAfter,
    waitUnref,
  });
  const grantWireFields = (grant: SyncGrant) => ({
    access: grant.access,
    decide: grant.access === 'read' ? false : grant.decide,
    ...(grant.access !== 'read' &&
    grant.delegatedActors &&
    grant.delegatedActors.length > 0
      ? { delegatedActors: grant.delegatedActors }
      : {}),
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
  });

  const applyGrantTransition = async (
    name: string,
    slot: Slot,
    peer: Peer,
    nextGrant: SyncGrant
  ) => {
    const wasLens = peer.lens !== null;
    const wasReadProjected =
      !wasLens && isReadOnlyProjectedGrant(name, peer.grant);
    const wasProjected = wasLens || wasReadProjected;
    const nextLensResolved = resolveGrantLens(name, nextGrant);

    if (!nextLensResolved.ok) {
      reportError(nextLensResolved.error);
      peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');

      return;
    }

    const nextLens = nextLensResolved.lens;
    const willBeLens = nextLens !== null;
    const willBeReadProjected =
      !willBeLens && isReadOnlyProjectedGrant(name, nextGrant);
    const willBeProjected = willBeLens || willBeReadProjected;

    if (!wasProjected && !willBeProjected) {
      peer.grant = nextGrant;
      peer.lastProjected = null;
      resetPeerLensState(peer);
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        type: 'grant',
      });

      return;
    }

    let activeRoom: LoadedRoom;

    try {
      if (slot.room) {
        activeRoom = await prepareSlotRoom(name, slot, slot.room);
      } else {
        activeRoom = await reloadSlotFromStorage(name, slot, {
          bringUpPeers: true,
          excludePeer: peer,
          forceHydrateLeases: true,
        });
      }
    } catch (error) {
      if (slot.needsReconcile) {
        await recoverSlotFailClosed(name, slot);
      }
      throw error;
    }

    if (!live(peer, nowMs()) || peer.grant === null) return;
    if (!activeRoom.serving) {
      peer.deliver({ reason: 'schema', type: 'refused' });
      peer.teardown(
        SYNC_CLOSE.error,
        'The room schema is not served by this host.'
      );

      return;
    }

    if (!willBeProjected) {
      // projected (lens or read) -> canonical: deliver full snapshot (in peer's schema) BEFORE grant.
      const peerSchema = peer.schema || activeRoom.schema;
      const peerSnap = translateDocForPeer(
        activeRoom,
        documentOf(activeRoom.value),
        peerSchema
      );

      if (!peerSnap.ok) {
        peer.deliver({ reason: 'schema', type: 'refused' });
        peer.teardown(
          SYNC_CLOSE.refused,
          'Room document is incompatible with peer schema.'
        );

        return;
      }
      peer.clearPending('grant');
      peer.deliver({
        document: peerSnap.document,
        type: 'snapshot',
        version: activeRoom.head,
      });
      if (!live(peer, nowMs())) return;
      peer.grant = nextGrant;
      peer.lastProjected = null;
      resetPeerLensState(peer);
      peer.sentThrough = activeRoom.head;
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        type: 'grant',
      });
      if (live(peer, nowMs())) deliverPresenceState(slot, peer);

      return;
    }

    if (willBeLens && nextLens !== null) {
      const projected = projectLensForRoom(activeRoom, nextGrant, nextLens);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return;
      }

      const peerSchema = peer.schema || activeRoom.schema;
      const peerProjected = translateDocForPeer(
        activeRoom,
        projected.document,
        peerSchema
      );

      if (!peerProjected.ok) {
        peer.deliver({ reason: 'schema', type: 'refused' });
        peer.teardown(
          SYNC_CLOSE.refused,
          'Projected lens view is incompatible with peer schema.'
        );

        return;
      }

      const nextToken = makeProjectionToken();
      const nextProjectedVersion = wasLens ? peer.lensVersion + 1 : 0;

      peer.grant = nextGrant;
      peer.lens = nextLens;
      peer.lensVersion = nextProjectedVersion;
      peer.projectionToken = nextToken;
      peer.projectedToCanonical.clear();
      peer.canonicalToProjected.clear();
      peer.lastDeliveredPresence.clear();
      peer.pendingColdLeaves.clear();
      recordPeerLensMapping(peer, nextProjectedVersion, activeRoom.head);
      peer.lastCanonicalProjected = projected.document;
      peer.lastProjected = peerProjected.document;
      peer.sentThrough = activeRoom.head;
      if (peer.presence) {
        const sanitizedSel = mapCanonicalPresenceToLens(
          projected.snapshot,
          peer.presence.selection
        );

        if (sanitizedSel === null) {
          if (hasVisiblePresence(peer.presence)) {
            peer.presence = maskProjectedPresence(peer.presence);
            broadcastPresenceState(slot, peer, peer.presence);
          }
        } else if (hasProjectedPresenceFields(peer.presence)) {
          peer.presence = stripProjectedPresenceFields(peer.presence);
          broadcastPresenceState(slot, peer, peer.presence);
        }
      }
      peer.clearPending('grant');
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        projected: true,
        projectionToken: nextToken,
        type: 'grant',
      });
      if (!live(peer, nowMs())) return;
      peer.deliver({
        document: peerProjected.document,
        type: 'snapshot',
        version: nextProjectedVersion,
      });
      if (live(peer, nowMs())) {
        deliverPresenceState(slot, peer, true);
      }

      return;
    }

    // Legacy read-only projectRead transition.
    const projected = projectForRoom(activeRoom, nextGrant);

    if (!projected.ok) {
      reportError(projected.error);
      peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');

      return;
    }

    const peerSchema = peer.schema || activeRoom.schema;
    const translated = translateDocForPeer(
      activeRoom,
      projected.document,
      peerSchema
    );

    if (!translated.ok) {
      peer.deliver({ reason: 'schema', type: 'refused' });
      peer.teardown(
        SYNC_CLOSE.refused,
        'Read projection is incompatible with peer schema.'
      );

      return;
    }

    peer.grant = nextGrant;
    resetPeerLensState(peer);
    peer.lastCanonicalProjected = projected.document;
    peer.lastProjected = translated.document;
    peer.sentThrough = activeRoom.head;
    if (peer.presence && hasVisiblePresence(peer.presence)) {
      peer.presence = maskProjectedPresence(peer.presence);
      broadcastPresenceState(slot, peer, peer.presence);
    }
    peer.clearPending('grant');
    peer.emitSnapshot();
    peer.deliver({
      ...grantWireFields(nextGrant),
      projected: true,
      type: 'grant',
    });
    if (!live(peer, nowMs())) return;
    peer.deliver({
      document: translated.document,
      type: 'snapshot',
      version: activeRoom.head,
    });
    if (!wasReadProjected && live(peer, nowMs())) {
      deliverPresenceState(slot, peer, true);
    }
  };

  const bringUp = async (room: LoadedRoom, slot: Slot, excludePeer?: Peer) => {
    if (!room.serving) return;

    const now = nowMs();
    let prevMissed: SyncServerMessage | null | undefined;
    let sharedHeadEntryPayload: string | null = null;
    let sharedHeadEntryFrom: number | null = null;

    for (const peer of [...slot.peers]) {
      if (peer === excludePeer || peer.rejoining || !live(peer, now)) continue;

      const sentThrough = peer.sentThrough ?? Math.max(room.head - 1, 0);

      if (
        peer.grant !== null &&
        peer.lens === null &&
        (resolveLensOption || peer.grant.scope !== undefined)
      ) {
        const check = resolveGrantLens(room.name, peer.grant);

        if (!check.ok || check.lens !== null) {
          if (!check.ok) reportError(check.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');
          continue;
        }
      }

      if (peer.grant !== null && peer.lens !== null) {
        if (peer.lastProjected !== null && sentThrough === room.head) continue;

        const projected = projectLensForRoom(room, peer.grant, peer.lens);

        if (!projected.ok) {
          reportError(projected.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');
          continue;
        }
        if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
          continue;
        }

        const peerSchema = peer.schema || room.schema;
        const peerForeign = peerSchema !== room.schema;
        const peerProjectedRes = translateDocForPeer(
          room,
          projected.document,
          peerSchema
        );

        if (!peerProjectedRes.ok) {
          peer.deliver({ reason: 'schema', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.refused,
            'Projected lens view is incompatible with peer schema.'
          );
          continue;
        }
        const nextPeerDoc = peerProjectedRes.document;

        // Reconstruct lastCanonicalProjected / lastProjected on DO hibernation restore if missing.
        if (
          peer.lastProjected === null ||
          peer.lastCanonicalProjected === null
        ) {
          const baseHist =
            sentThrough === room.head
              ? { baseValue: room.value }
              : await historyOf(room, sentThrough);

          if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
            continue;
          }

          if (baseHist) {
            const peerLens = peer.lens;
            const restoredBase = attempt(() =>
              projectDocumentWithLens(room.editor, baseHist.baseValue, peerLens)
            );

            if (restoredBase) {
              const restoredCanonical = documentOf(restoredBase.document);
              const restoredPeer = translateDocForPeer(
                room,
                restoredCanonical,
                peerSchema
              );

              if (restoredPeer.ok) {
                peer.lastCanonicalProjected = restoredCanonical;
                peer.lastProjected = restoredPeer.document;
              }
            }
          }

          // If compacted past floor or unrecoverable, issue a fresh projected snapshot.
          if (
            peer.lastProjected === null ||
            peer.lastCanonicalProjected === null
          ) {
            const nextVer = peer.lensVersion + 1;
            const nextToken = makeProjectionToken();

            peer.lensVersion = nextVer;
            peer.projectionToken = nextToken;
            peer.projectedToCanonical.clear();
            peer.canonicalToProjected.clear();
            recordPeerLensMapping(peer, nextVer, room.head);
            peer.lastCanonicalProjected = projected.document;
            peer.lastProjected = nextPeerDoc;
            peer.sentThrough = room.head;
            peer.emitSnapshot();
            peer.deliver({
              ...grantWireFields(peer.grant),
              projected: true,
              projectionToken: nextToken,
              type: 'grant',
            });
            if (live(peer, nowMs())) {
              peer.deliver({
                document: nextPeerDoc,
                type: 'snapshot',
                version: nextVer,
              });
            }
            continue;
          }
        }

        if (sameDocument(peer.lastProjected, nextPeerDoc)) {
          // Hidden-only canonical commit: zero wire traffic, zero projected version bump,
          // and refresh the current projected version's canonical mapping so compaction
          // never expires an otherwise up-to-date lens peer.
          peer.lastCanonicalProjected = projected.document;
          peer.sentThrough = room.head;
          recordPeerLensMapping(peer, peer.lensVersion, room.head);
          continue;
        }

        const projectedDeltaV2 = projectDocumentChangeFromSnapshots(
          room.editor,
          peer.lastCanonicalProjected,
          projected.document
        );
        const projectedDelta = peerForeign
          ? attempt(() => {
              const toPeer = resolveLensBetween(room.schema, peerSchema);

              if (
                !toPeer ||
                !peer.lastCanonicalProjected ||
                !peer.lastProjected
              ) {
                return null;
              }

              return translateDocumentChangeWithSchemaLens({
                base: peer.lastCanonicalProjected,
                change: projectedDeltaV2,
                lens: toPeer,
                targetBase: peer.lastProjected,
              });
            })
          : projectedDeltaV2;

        if (!projectedDelta) {
          peer.deliver({ reason: 'schema', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.refused,
            'Projected lens delta is incompatible with peer schema.'
          );
          continue;
        }

        if (projectedDelta.empty) {
          peer.lastCanonicalProjected = projected.document;
          peer.lastProjected = nextPeerDoc;
          peer.sentThrough = room.head;
          recordPeerLensMapping(peer, peer.lensVersion, room.head);
          continue;
        }

        const prevProjectedVersion = peer.lensVersion;
        const nextProjectedVersion = prevProjectedVersion + 1;

        peer.lensVersion = nextProjectedVersion;
        peer.lastCanonicalProjected = projected.document;
        peer.lastProjected = nextPeerDoc;
        peer.sentThrough = room.head;
        recordPeerLensMapping(peer, nextProjectedVersion, room.head);
        peer.emitSnapshot();
        peer.deliver({
          entries: [
            {
              change: projectedDelta.toJSON(),
              seq: nextProjectedVersion,
              version: nextProjectedVersion,
              writer: SYNC_LENS_WRITER,
            },
          ],
          from: prevProjectedVersion,
          type: 'entries',
        });
        continue;
      }

      if (
        peer.grant !== null &&
        isReadOnlyProjectedGrant(room.name, peer.grant)
      ) {
        if (peer.lastProjected !== null && sentThrough === room.head) continue;

        const projected = projectForRoom(room, peer.grant);

        if (!projected.ok) {
          reportError(projected.error);
          peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');
          continue;
        }
        if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
          continue;
        }

        const peerSchema = peer.schema || room.schema;
        const peerProjected = translateDocForPeer(
          room,
          projected.document,
          peerSchema
        );

        if (!peerProjected.ok) {
          peer.deliver({ reason: 'schema', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.refused,
            'Read projection is incompatible with peer schema.'
          );
          continue;
        }
        if (
          peer.lastProjected !== null &&
          sameDocument(peer.lastProjected, peerProjected.document)
        ) {
          peer.sentThrough = room.head;
          continue;
        }

        peer.lastProjected = peerProjected.document;
        peer.sentThrough = room.head;
        peer.deliver({
          document: peerProjected.document,
          type: 'snapshot',
          version: room.head,
        });
        continue;
      }

      if (sentThrough === room.head) continue;

      const peerSchema = peer.schema || room.schema;
      const isForeignPeer = peerSchema !== room.schema;
      let missed: SyncServerMessage | 'schema-refused' | null;

      if (!isForeignPeer && sentThrough === room.head - 1) {
        if (room.headEntry) {
          missed = {
            entries: [room.headEntry],
            from: sentThrough,
            type: 'entries',
          };
        } else {
          if (prevMissed === undefined) {
            const c = await catchUpOf(room, sentThrough, room.schema);

            prevMissed = c === 'schema-refused' ? null : c;
          }
          missed = prevMissed;
        }
      } else {
        missed = await catchUpOf(room, sentThrough, peerSchema);
      }

      if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
        continue;
      }

      if (missed === 'schema-refused') {
        peer.deliver({ reason: 'schema', type: 'refused' });
        peer.teardown(
          SYNC_CLOSE.refused,
          'Room update is incompatible with peer schema.'
        );
        continue;
      }

      peer.sentThrough = room.head;
      if (missed) {
        let preSerialized: string | undefined;

        if (
          !isForeignPeer &&
          missed.type === 'entries' &&
          missed.entries.length === 1 &&
          missed.entries[0] === room.headEntry
        ) {
          if (sharedHeadEntryFrom !== sentThrough) {
            sharedHeadEntryFrom = sentThrough;
            sharedHeadEntryPayload = JSON.stringify(missed);
          }
          preSerialized = sharedHeadEntryPayload ?? undefined;
        }
        peer.deliver(missed, preSerialized);
      }
    }
  };

  const welcome = async (
    room: LoadedRoom,
    slot: Slot,
    peer: Peer,
    version: number | null,
    onJoined: (next: Readonly<{ epoch: string; schema: string }>) => void,
    helloDigest?: string,
    peerSchema: string = room.schema
  ): Promise<boolean> => {
    if (!live(peer, nowMs()) || peer.grant === null) return false;

    const resolvedLens = resolveGrantLens(room.name, peer.grant);

    if (!resolvedLens.ok) {
      reportError(resolvedLens.error);
      peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');

      return false;
    }

    if (resolvedLens.lens !== null) {
      const activeLens = resolvedLens.lens;
      const projected = projectLensForRoom(room, peer.grant, activeLens);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return false;
      }

      const peerProjected = translateDocForPeer(
        room,
        projected.document,
        peerSchema
      );

      if (!peerProjected.ok) {
        emitRefused({
          actor: peer.grant.actor,
          kind: 'join',
          peer: peer.id,
          reason: 'schema',
          room: room.name,
        });
        peer.deliver({ reason: 'schema', type: 'refused' });

        return false;
      }

      const digestMatches =
        version !== null &&
        helloDigest !== undefined &&
        (await documentDigestOf(peerProjected.document, serverClock)) ===
          helloDigest;

      if (!live(peer, nowMs()) || peer.grant === null) return false;

      const nextProjectedVersion =
        version === null ? 0 : digestMatches ? version : version + 1;
      const nextToken = makeProjectionToken();

      peer.rejoining = false;
      peer.schema = peerSchema;
      slot.peers.add(peer);
      peer.welcomedEpoch = room.epoch;
      peer.lens = activeLens;
      peer.lensVersion = nextProjectedVersion;
      peer.projectionToken = nextToken;
      peer.projectedToCanonical.clear();
      peer.canonicalToProjected.clear();
      peer.lastDeliveredPresence.clear();
      peer.pendingColdLeaves.clear();
      recordPeerLensMapping(peer, nextProjectedVersion, room.head);
      peer.sentThrough = room.head;
      peer.lastCanonicalProjected = projected.document;
      peer.lastProjected = peerProjected.document;
      onJoined({ epoch: room.epoch, schema: peerSchema });
      peer.deliver({
        ...grantWireFields(peer.grant),
        chunkBytes: resolvedChunkBytes,
        epoch: room.epoch,
        maxChangeBytes,
        maxDocumentBytes: resolvedMaxDocumentBytes,
        peer: peer.id,
        projected: true,
        projectionToken: nextToken,
        schema: peerSchema,
        type: 'welcome',
        version: nextProjectedVersion,
      });

      if (!digestMatches && live(peer, nowMs())) {
        peer.deliver({
          document: peerProjected.document,
          type: 'snapshot',
          version: nextProjectedVersion,
        });
      }

      if (live(peer, nowMs())) deliverPresenceState(slot, peer);

      return peer.open;
    }

    resetPeerLensState(peer);

    if (isReadOnlyProjectedGrant(room.name, peer.grant)) {
      const projected = projectForRoom(room, peer.grant);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');

        return false;
      }

      const peerProjected = translateDocForPeer(
        room,
        projected.document,
        peerSchema
      );

      if (!peerProjected.ok) {
        emitRefused({
          actor: peer.grant.actor,
          kind: 'join',
          peer: peer.id,
          reason: 'schema',
          room: room.name,
        });
        peer.deliver({ reason: 'schema', type: 'refused' });

        return false;
      }

      const skipSnapshot =
        version === room.head &&
        helloDigest !== undefined &&
        (await documentDigestOf(peerProjected.document, serverClock)) ===
          helloDigest;

      if (!live(peer, nowMs()) || peer.grant === null) return false;

      peer.rejoining = false;
      peer.schema = peerSchema;
      slot.peers.add(peer);
      peer.welcomedEpoch = room.epoch;
      peer.sentThrough = room.head;
      peer.lastProjected = peerProjected.document;
      // Record joined state before delivering welcome so synchronous presence frames are accepted.
      onJoined({ epoch: room.epoch, schema: peerSchema });
      peer.deliver({
        ...grantWireFields(peer.grant),
        chunkBytes: resolvedChunkBytes,
        epoch: room.epoch,
        maxChangeBytes,
        maxDocumentBytes: resolvedMaxDocumentBytes,
        peer: peer.id,
        projected: true,
        schema: peerSchema,
        type: 'welcome',
        version: room.head,
      });

      if (!skipSnapshot && live(peer, nowMs())) {
        peer.deliver({
          document: peerProjected.document,
          type: 'snapshot',
          version: room.head,
        });
      }
      if (live(peer, nowMs())) deliverPresenceState(slot, peer);

      return peer.open;
    }

    let missed = await catchUpOf(room, version, peerSchema);

    if (missed === 'schema-refused') {
      emitRefused({
        actor: peer.grant.actor,
        kind: 'join',
        peer: peer.id,
        reason: 'schema',
        room: room.name,
      });
      peer.deliver({ reason: 'schema', type: 'refused' });

      return false;
    }

    if (helloDigest !== undefined && version !== null) {
      if (missed === null && version === room.head) {
        const peerHead = translateDocForPeer(
          room,
          documentOf(room.value),
          peerSchema
        );

        if (!peerHead.ok) {
          emitRefused({
            actor: peer.grant.actor,
            kind: 'join',
            peer: peer.id,
            reason: 'schema',
            room: room.name,
          });
          peer.deliver({ reason: 'schema', type: 'refused' });

          return false;
        }
        if (
          (await documentDigestOf(peerHead.document, serverClock)) !==
          helloDigest
        ) {
          missed = {
            document: peerHead.document,
            type: 'snapshot',
            version: room.head,
          };
        }
      } else if (missed?.type === 'entries') {
        let baseMatches = false;

        try {
          const baseSnap = await storage.readSnapshot(room.name, version);

          if (baseSnap && baseSnap.room.epoch === room.epoch) {
            const { baseValue } = replayEntries(
              room.name,
              baseSnap.checkpoint,
              baseSnap.entries,
              version,
              room.schemaBoundaries,
              room.schema
            );
            const peerBase = translateDocForPeer(
              room,
              documentOf(baseValue),
              peerSchema
            );

            baseMatches =
              peerBase.ok &&
              (await documentDigestOf(peerBase.document, serverClock)) ===
                helloDigest;
          }
        } catch {
          baseMatches = false;
        }
        if (!baseMatches) {
          const peerHead = translateDocForPeer(
            room,
            documentOf(room.value),
            peerSchema
          );

          if (!peerHead.ok) {
            emitRefused({
              actor: peer.grant.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'schema',
              room: room.name,
            });
            peer.deliver({ reason: 'schema', type: 'refused' });

            return false;
          }
          missed = {
            document: peerHead.document,
            type: 'snapshot',
            version: room.head,
          };
        }
      }
    }

    if (!live(peer, nowMs()) || peer.grant === null) return false;

    peer.rejoining = false;
    peer.schema = peerSchema;
    slot.peers.add(peer);
    peer.welcomedEpoch = room.epoch;
    peer.sentThrough = room.head;
    peer.lastProjected = null;
    // Record joined state before delivering welcome so synchronous presence frames are accepted.
    onJoined({ epoch: room.epoch, schema: peerSchema });
    peer.deliver({
      ...grantWireFields(peer.grant),
      chunkBytes: resolvedChunkBytes,
      epoch: room.epoch,
      maxChangeBytes,
      maxDocumentBytes: resolvedMaxDocumentBytes,
      peer: peer.id,
      schema: peerSchema,
      type: 'welcome',
      version: room.head,
    });

    if (missed && live(peer, nowMs())) peer.deliver(missed);

    if (live(peer, nowMs())) deliverPresenceState(slot, peer);

    return peer.open;
  };

  const connect: SyncConnect = (host, request, restored) => {
    const keptJoined = restored?.kind === 'joined' ? restored : null;
    const keptPending = restored?.kind === 'pending' ? restored : null;
    const restoredGrant = keptJoined
      ? readSyncGrant(keptJoined.grant, undefined, grantReadOptions)
      : null;
    const peerId =
      keptJoined?.peer ?? keptPending?.peer ?? uuidForClock(serverClock);
    const since = keptPending?.since ?? nowMs();
    let joined: Readonly<{ epoch: string; schema: string }> | null =
      keptJoined && restoredGrant
        ? { epoch: keptJoined.epoch, schema: keptJoined.schema }
        : null;
    let refused = keptJoined?.refused ?? 0;
    const refusedSubmits = new Map<
      string,
      Readonly<{ code?: string; reason: SyncSubmitRefusal }>
    >();
    let queue: Promise<unknown> = Promise.resolve();
    const waiting: Array<Readonly<{ bytes: number; data: string }>> = [];
    let waitingBytes = 0;

    const currentSnapshot = (): SyncConnectionSnapshot => {
      if (!peer.open) return { kind: 'closed' };
      if (joined && peer.grant !== null) {
        const lensCursor: SyncProjectedConnectionCursor | undefined =
          peer.lens !== null && peer.projectionToken !== null
            ? {
                projectedVersion: peer.lensVersion,
                projectionToken: peer.projectionToken,
                ring: [...peer.projectedToCanonical.entries()],
                sentCanonicalVersion: peer.sentThrough ?? 0,
              }
            : undefined;

        return {
          epoch: joined.epoch,
          grant: peer.grant,
          ...(peer.installing ? { installing: true as const } : {}),
          kind: 'joined',
          ...(lensCursor !== undefined ? { lensCursor } : {}),
          peer: peer.id,
          presence: peer.presence,
          protocol: SYNC_PROTOCOL,
          refused,
          schema: joined.schema,
        };
      }

      return { kind: 'pending', peer: peer.id, since };
    };

    const emitSnapshot = () => {
      if (!host.onSnapshot) return;
      try {
        host.onSnapshot(currentSnapshot());
      } catch (error) {
        reportError(error);
      }
    };

    const leaveBroadcast = () => {
      const slot = slots.get(request.room);
      const removed = slot?.peers.delete(peer) ?? false;
      const previousPresence = peer.presence;

      peer.presence = null;
      if (removed && previousPresence !== null && slot) {
        broadcastPresenceLeavePeer(slot, peer.id, previousPresence);
      }
    };

    const close = () => {
      const wasOpen = peer.open;

      peer.open = false;
      peer.installing = false;
      joined = null;
      chunkSender.clear();
      chunkReceiver.reset();
      const slot = slots.get(request.room);

      slot?.connections.delete(peer);
      leaveBroadcast();
      if (wasOpen) emitSnapshot();

      if (slot && !slot.room) unload(request.room, slot);
    };

    const teardown = (code?: number, reason?: string) => {
      const wasOpen = peer.open;

      close();
      if (wasOpen) {
        try {
          host.close(code, reason);
        } catch {
          // Ignore teardown throws from already-closed sockets.
        }
      }
    };

    const restoredCursor = keptJoined?.lensCursor;
    const restoredLensResult =
      keptJoined && restoredGrant
        ? resolveGrantLens(request.room, restoredGrant)
        : { lens: null, ok: true as const };
    const restoreSnapshotInvalid =
      keptJoined !== null &&
      (keptJoined.installing === true || keptJoined.protocol !== SYNC_PROTOCOL);
    const restoreLensFailed =
      keptJoined !== null &&
      restoredGrant !== null &&
      (!restoredLensResult.ok ||
        (restoredCursor !== undefined) !== (restoredLensResult.lens !== null));
    const restoreFailed = restoreSnapshotInvalid || restoreLensFailed;
    const restoredLens =
      !restoreFailed && restoredLensResult.ok ? restoredLensResult.lens : null;
    const restoredProjectedToCanonical = new Map<number, number>();
    const restoredCanonicalToProjected = new Map<number, number>();

    if (restoredCursor && restoredLens !== null) {
      for (const [pVer, cVer] of restoredCursor.ring) {
        restoredProjectedToCanonical.set(pVer, cVer);
        restoredCanonicalToProjected.set(cVer, pVer);
      }
    }

    type OutboundMeta = Readonly<{
      kind: SyncServerMessage['type'];
    }>;
    let pendingSnapshotCount = 0;

    const syncInstallingFlag = () => {
      if (!peer.open) return;
      const next = pendingSnapshotCount > 0 || chunkSender.hasInFlight();

      if (peer.installing !== next) {
        peer.installing = next;
        emitSnapshot();
      }
    };

    const chunkReceiver = createWireChunkReceiver({
      budget: chunkBudget,
      maxBytes: effectiveMaxInboundLogicalBytes,
      maxChunkBytes: SYNC_MAX_MESSAGE_BYTES,
      now: nowMs,
    });

    const chunkSender = createWireChunkSender<OutboundMeta>({
      chunkBytes: resolvedChunkBytes,
      creditPool: host.creditPool,
      idPrefix: 's',
      maxQueuedBytes: Math.max(resolvedMaxDocumentBytes * 2, 32 * 1024 * 1024),
      onAbort: (meta) => {
        if (meta?.kind === 'snapshot') {
          pendingSnapshotCount = Math.max(0, pendingSnapshotCount - 1);
        }
        syncInstallingFlag();
      },
      onComplete: (meta) => {
        if (meta?.kind === 'snapshot') {
          pendingSnapshotCount = Math.max(0, pendingSnapshotCount - 1);
        }
        syncInstallingFlag();
      },
      onQueueOverflow: () => {
        teardown(SYNC_CLOSE.slow, 'The peer fell too far behind.');
      },
      onTransferStart: () => {
        syncInstallingFlag();
      },
      sendFrame: (wireFrame) => {
        if (!peer.open) return;
        try {
          host.send(wireFrame);
        } catch {
          close();
        }
      },
    });

    const peer: Peer = {
      abortInFlight: (reason) => {
        chunkSender.abortInFlight(reason);
      },
      canonicalToProjected: restoredCanonicalToProjected,
      clearPending: (reason) => {
        if (reason === 'grant') {
          const droppedSnapshots = chunkSender.dropQueued(
            (meta) => meta?.kind === 'snapshot'
          );

          if (droppedSnapshots > 0) {
            pendingSnapshotCount = Math.max(
              0,
              pendingSnapshotCount - droppedSnapshots
            );
          }
          chunkSender.dropQueued(
            (meta) =>
              meta?.kind === 'entries' ||
              meta?.kind === 'grant' ||
              meta?.kind === 'skeleton-response' ||
              meta?.kind === 'blocks-response'
          );
          chunkSender.abortInFlight(
            reason,
            (meta) =>
              meta?.kind === 'snapshot' ||
              meta?.kind === 'entries' ||
              meta?.kind === 'skeleton-response' ||
              meta?.kind === 'blocks-response'
          );
        } else {
          pendingSnapshotCount = 0;
          chunkSender.reset(reason ?? 'reset');
        }
        syncInstallingFlag();
      },
      deliver: (message, preSerialized) => {
        try {
          if (!peer.open) return;
          const payload = preSerialized ?? JSON.stringify(message);
          const meta: OutboundMeta = { kind: message.type };

          if (message.type === 'refused') {
            if (message.reason !== 'size') {
              pendingSnapshotCount = 0;
              chunkSender.reset(message.reason);
              syncInstallingFlag();
            }
            host.send(payload);

            return;
          }

          if (message.type === 'welcome') {
            chunkSender.enqueue({ meta, payload, unchunked: true });

            return;
          }

          if (message.type === 'snapshot') {
            pendingSnapshotCount += 1;
            chunkSender.coalesceTail(
              (m) => m?.kind === 'snapshot' || m?.kind === 'entries',
              { meta, payload },
              (droppedMeta) => {
                if (droppedMeta?.kind === 'snapshot') {
                  pendingSnapshotCount = Math.max(0, pendingSnapshotCount - 1);
                }
              }
            );
            syncInstallingFlag();

            return;
          }
          chunkSender.enqueue({ meta, payload });
          syncInstallingFlag();
        } catch {
          teardown();
        }
      },
      emitSnapshot,
      grant: restoreFailed ? null : restoredGrant,
      grantRevision: 0,
      id: peerId,
      installing: false,
      lastCanonicalProjected: null,
      lastDeliveredPresence: new Map(),
      lastProjected: null,
      lens: restoredLens,
      lensVersion: restoredCursor?.projectedVersion ?? 0,
      needsRestoredPresenceSeed: Boolean(
        keptJoined && restoredGrant && restoredLens !== null
      ),
      open: restored?.kind !== 'closed' && !restoreFailed,
      pendingColdLeaves: new Map(),
      presence: (() => {
        if (!keptJoined || !restoredGrant || keptJoined.presence === null) {
          return null;
        }
        const sanitizedRaw = readPresencePeerState(keptJoined.presence);

        if (!sanitizedRaw) return null;

        // Socket connections never own server-verified reservations or self-follow.
        const noRes = stripSocketReservation(sanitizedRaw);
        const sanitized =
          noRes.followPeerId === peerId
            ? (() => {
                const { followPeerId: _self, ...rest } = noRes;

                return rest;
              })()
            : noRes;

        if (isReadOnlyProjectedGrant(request.room, restoredGrant)) {
          return maskProjectedPresence(sanitized);
        }

        return restoredLens !== null
          ? stripProjectedPresenceFields(sanitized)
          : sanitized;
      })(),
      projectedToCanonical: restoredProjectedToCanonical,
      projectionToken: restoredCursor?.projectionToken ?? null,
      rejoining: false,
      schema: keptJoined?.schema ?? '',
      sendRaw: (data) => {
        if (!peer.open) return;
        try {
          host.send(data);
        } catch {
          close();
        }
      },
      sentThrough:
        keptJoined && restoredGrant
          ? (restoredCursor?.sentCanonicalVersion ?? null)
          : 0,
      teardown,
      welcomedEpoch: keptJoined && restoredGrant ? keptJoined.epoch : null,
    };

    if (restoreFailed) {
      if (!restoredLensResult.ok) reportError(restoredLensResult.error);
      try {
        host.close(
          SYNC_CLOSE.error,
          restoreSnapshotInvalid
            ? 'Session requires rejoin.'
            : 'Lens resolution failed.'
        );
      } catch {
        // Ignore teardown throws from already-closed sockets.
      }
    }

    if (peer.open) {
      const slot = slotOf(request.room);

      slot.connections.add(peer);
      if (keptJoined && restoredGrant) slot.peers.add(peer);
    }
    if (!restored) emitSnapshot();

    const dropJoined = () => {
      const wasJoined = joined !== null;

      joined = null;
      peer.grant = null;
      peer.lastProjected = null;
      peer.clearPending('drop');
      chunkReceiver.reset();
      leaveBroadcast();
      if (wasJoined) emitSnapshot();
    };

    const authorizeLive = async (token: string) => {
      const granted = await authorize({ room: request.room, token });

      return peer.open
        ? readSyncGrant(granted, nowMs(), grantReadOptions)
        : undefined;
    };

    const hello = async (message: SyncHello) => {
      if (!peer.open) return;

      if (message.protocol !== SYNC_PROTOCOL) {
        dropJoined();
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'protocol',
          room: request.room,
        });
        peer.deliver({ reason: 'protocol', type: 'refused' });

        return;
      }
      if (message.room !== request.room) {
        dropJoined();
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'room',
          room: request.room,
        });
        peer.deliver({ reason: 'room', type: 'refused' });

        return;
      }

      // An already-joined hello stays in slot.peers until inside inRoom and reuses the live grant.
      if (joined !== null && peer.grant !== null) {
        if (!live(peer, nowMs())) return;
        if (
          isGrantRevoked &&
          (await isGrantRevoked(peer.grant, { room: request.room }))
        ) {
          const { actor } = peer.grant;

          dropJoined();
          emitRefused({
            actor,
            kind: 'join',
            peer: peer.id,
            reason: 'unauthorized',
            room: request.room,
          });
          peer.deliver({ reason: 'unauthorized', type: 'refused' });
          peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant was revoked.');

          return;
        }
        peer.rejoining = true;

        try {
          await inRoom(request.room, async (room, slot) => {
            if (!live(peer, nowMs())) return;
            if (!servesSchema(room, message.schema)) {
              const actor = peer.grant?.actor;

              dropJoined();
              emitRefused({
                ...(actor === undefined ? {} : { actor }),
                kind: 'join',
                peer: peer.id,
                reason: 'schema',
                room: request.room,
              });
              peer.deliver({ reason: 'schema', type: 'refused' });
            } else if (message.epoch !== null && message.epoch !== room.epoch) {
              const actor = peer.grant?.actor;

              dropJoined();
              emitRefused({
                ...(actor === undefined ? {} : { actor }),
                epoch: room.epoch,
                kind: 'join',
                peer: peer.id,
                reason: 'epoch',
                room: request.room,
              });
              peer.deliver({
                epoch: room.epoch,
                reason: 'epoch',
                type: 'refused',
              });
            } else {
              const welcomed = await welcome(
                room,
                slot,
                peer,
                message.version,
                (next) => {
                  joined = next;
                },
                message.digest,
                normalizePeerSchema(message.schema)
              );

              if (!welcomed) {
                joined = null;
              } else if (joined && peer.open) {
                emitSnapshot();
              }
            }
          });
        } finally {
          peer.rejoining = false;
        }

        return;
      }

      const token = message.token ?? request.token;

      if (!token || token.length > SYNC_MAX_TOKEN_LENGTH) {
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'unauthorized',
          room: request.room,
        });
        peer.deliver({ reason: 'unauthorized', type: 'refused' });

        return;
      }

      // Per-peer and per-actor grant revision fence around authorize() with at most one re-authorize.
      for (let authTry = 0; authTry < 2; authTry += 1) {
        const epochBefore = slotOf(request.room).grantEpoch;
        const peerRevBefore = peer.grantRevision;
        const authorized = await authorizeLive(token);

        if (authorized === undefined) return;
        if (authorized === null) {
          emitRefused({
            kind: 'join',
            peer: peer.id,
            reason: 'unauthorized',
            room: request.room,
          });
          peer.deliver({ reason: 'unauthorized', type: 'refused' });

          return;
        }

        let retry = false;

        await inRoom(request.room, async (room, slot) => {
          if (!peer.open) return;
          const actorRev = slot.actorGrantEpoch.get(authorized.actor) ?? 0;

          if (peer.grantRevision !== peerRevBefore || actorRev > epochBefore) {
            if (authTry === 0) {
              retry = true;
            } else {
              emitRefused({
                actor: authorized.actor,
                kind: 'join',
                peer: peer.id,
                reason: 'unauthorized',
                room: request.room,
              });
              peer.deliver({ reason: 'unauthorized', type: 'refused' });
            }

            return;
          }
          if (isGrantExpired(authorized, nowMs())) {
            emitRefused({
              actor: authorized.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'unauthorized',
              room: request.room,
            });
            peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

            return;
          }
          if (!servesSchema(room, message.schema)) {
            emitRefused({
              actor: authorized.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'schema',
              room: request.room,
            });
            peer.deliver({ reason: 'schema', type: 'refused' });
          } else if (message.epoch !== null && message.epoch !== room.epoch) {
            emitRefused({
              actor: authorized.actor,
              epoch: room.epoch,
              kind: 'join',
              peer: peer.id,
              reason: 'epoch',
              room: request.room,
            });
            peer.deliver({
              epoch: room.epoch,
              reason: 'epoch',
              type: 'refused',
            });
          } else {
            peer.grant = authorized;
            const welcomed = await welcome(
              room,
              slot,
              peer,
              message.version,
              (next) => {
                joined = next;
              },
              message.digest,
              normalizePeerSchema(message.schema)
            );

            if (!welcomed) {
              joined = null;
            } else if (joined && peer.open) {
              emitSnapshot();
            }
          }
        });

        if (!retry) return;
      }
    };

    const reauth = async (message: SyncReauth) => {
      if (!live(peer, nowMs()) || !joined || peer.grant === null) return;

      const currentActor = peer.grant.actor;
      const peerRevBefore = peer.grantRevision;
      const nextGrant = await authorizeLive(message.token);

      if (nextGrant === undefined) return;

      const slot = slotOf(request.room);

      await enqueueSlotTurn(
        request.room,
        slot,
        async () => {
          if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
          if (peer.grantRevision !== peerRevBefore) {
            peer.deliver({
              ...grantWireFields(peer.grant),
              ...(peer.lens !== null
                ? {
                    projected: true as const,
                    ...(peer.projectionToken
                      ? { projectionToken: peer.projectionToken }
                      : {}),
                  }
                : isProjectedGrant(peer.grant, request.room)
                  ? { projected: true as const }
                  : {}),
              type: 'grant',
            });

            return;
          }
          if (nextGrant === null || nextGrant.actor !== currentActor) {
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            teardown(SYNC_CLOSE.unauthorized, 'Reauthorization failed.');

            return;
          }
          if (isGrantExpired(nextGrant, nowMs())) {
            teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

            return;
          }
          await applyGrantTransition(request.room, slot, peer, nextGrant);
        },
        { checkUnload: true, nestedKind: 'none' }
      );
    };

    const submit = async (message: SyncSubmit) => {
      if (!live(peer, nowMs())) return;
      if (refused >= MAX_WAITING) {
        teardown(SYNC_CLOSE.refused, 'Too many refused submits.');

        return;
      }
      if (!joined || peer.grant === null) {
        peer.deliver(refusal(message, 'hello', 0));

        return;
      }
      if (pendingSnapshotCount > 0) {
        // Drop submits received while a replacement snapshot is still streaming so
        // the client finishes installing the snapshot and rebases/resends cleanly
        // instead of stopping permanently on a spurious 'ahead' refusal.
        return;
      }

      await writeTurn(
        request.room,
        async (initialRoom, slot) => {
          let activeRoom = initialRoom;
          let receipt: SyncReceipt | null = null;
          let countAbuse = true;
          let storageConflicts = 0;
          let hookRetries = 0;

          while (true) {
            if (!live(peer, nowMs())) return;
            if (refused >= MAX_WAITING) {
              teardown(SYNC_CLOSE.refused, 'Too many refused submits.');

              return;
            }
            if (!joined || peer.grant === null) {
              peer.deliver(refusal(message, 'hello', 0));

              return;
            }

            const refusalKey = `${activeRoom.epoch}\0${message.writer}\0${message.seq}\0${message.digest}`;
            const priorRefusal = refusedSubmits.get(refusalKey);

            if (priorRefusal) {
              peer.deliver(
                refusal(
                  message,
                  priorRefusal.reason,
                  peer.lens !== null
                    ? peer.lensVersion
                    : (slot.room?.head ?? activeRoom.head),
                  priorRefusal.code
                )
              );

              return;
            }

            const startGrant = peer.grant;

            if (
              isGrantRevoked &&
              (await isGrantRevoked(startGrant, { room: request.room }))
            ) {
              emitRefused({
                actor: startGrant.actor,
                epoch: activeRoom.epoch,
                kind: 'submit',
                peer: peer.id,
                reason: 'grant',
                room: request.room,
                seq: message.seq,
                writer: message.writer,
              });
              peer.deliver(
                refusal(
                  message,
                  'grant',
                  peer.lens !== null
                    ? peer.lensVersion
                    : (slot.room?.head ?? activeRoom.head)
                )
              );
              teardown(SYNC_CLOSE.unauthorized, 'The sync grant was revoked.');

              return;
            }
            const member: Member = { ...joined, grant: peer.grant };
            const outcome = await settleIn(
              activeRoom,
              member,
              message,
              'peer',
              () => live(peer, nowMs()),
              () => !sameGrantAuthorization(startGrant, peer.grant),
              false,
              peer
            );

            if (outcome.kind === 'receipt') {
              ({ receipt } = outcome);
              countAbuse = outcome.countAbuse !== false;
              break;
            }

            if (outcome.kind === 'retry-hook') {
              hookRetries += 1;
              if (hookRetries >= 4) {
                receipt = refusal(
                  message,
                  'lost',
                  peer.lens !== null
                    ? peer.lensVersion
                    : (slot.room?.head ?? activeRoom.head)
                );
                countAbuse = false;
                break;
              }
              if (slot.room) {
                activeRoom = await prepareSlotRoom(
                  request.room,
                  slot,
                  slot.room
                );
                await bringUp(activeRoom, slot);
              } else {
                slot.needsReconcile = true;
                activeRoom = await reloadSlotFromStorage(request.room, slot, {
                  bringUpPeers: true,
                  forceHydrateLeases: true,
                });
              }
              if (!live(peer, nowMs()) || !joined || peer.grant === null) {
                return;
              }
              continue;
            }

            slot.room = null;
            storageConflicts += 1;
            if (storageConflicts >= 2) {
              teardown(
                SYNC_CLOSE.error,
                'The sync room encountered concurrent write contention.'
              );

              return;
            }

            slot.needsReconcile = true;
            activeRoom = await reloadSlotFromStorage(request.room, slot, {
              bringUpPeers: true,
              forceHydrateLeases: true,
            });
            if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
          }

          if (!receipt || !live(peer, nowMs())) return;

          if (receipt.status === 'accepted' || receipt.status === 'satisfied') {
            if (refused > 0) {
              refused = 0;
              emitSnapshot();
            }
            if (
              peer.lens === null &&
              receipt.status === 'accepted' &&
              peer.sentThrough === receipt.version - 1
            ) {
              peer.sentThrough = receipt.version;
            }
            peer.deliver(receipt);

            return;
          }

          if (receipt.status === 'refused') {
            if (
              receipt.reason !== 'epoch' &&
              receipt.retryAfterMs === undefined &&
              TERMINAL_PEER_REFUSALS.has(receipt.reason)
            ) {
              const refusalKey = `${activeRoom.epoch}\0${message.writer}\0${message.seq}\0${message.digest}`;

              if (refusedSubmits.size >= MAX_CACHED_PEER_REFUSALS) {
                const oldest = refusedSubmits.keys().next().value;

                if (oldest !== undefined) refusedSubmits.delete(oldest);
              }
              refusedSubmits.set(refusalKey, {
                ...('code' in receipt && receipt.code !== undefined
                  ? { code: receipt.code }
                  : {}),
                reason: receipt.reason,
              });
            }
            const isAbuse = countAbuse && ABUSE_REFUSALS.has(receipt.reason);

            if (isAbuse) {
              refused += 1;
              emitSnapshot();
            }
            emitRefused({
              ...(peer.grant ? { actor: peer.grant.actor } : {}),
              ...('code' in receipt && receipt.code !== undefined
                ? { code: receipt.code }
                : {}),
              ...('epoch' in receipt ? { epoch: receipt.epoch } : {}),
              kind: 'submit',
              peer: peer.id,
              reason: receipt.reason,
              room: request.room,
              seq: receipt.seq,
              writer: receipt.writer,
            });
            peer.deliver(receipt);
            if (isAbuse && refused >= MAX_WAITING) {
              teardown(SYNC_CLOSE.refused, 'Too many refused submits.');
            }

            return;
          }

          peer.deliver(receipt);
        },
        { excludePeer: peer }
      );
    };

    const resolvePeerAuthorizedView = async () => {
      if (!joined || peer.grant === null) return null;

      return await getAuthorizedProjectedDocument(request.room, {
        grant: peer.grant,
        ...(peer.schema && schemaLenses ? { schema: peer.schema } : {}),
      });
    };

    const handleSkeletonRequest = async (message: SyncSkeletonRequest) => {
      if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
      const grantBefore = peer.grant;
      const grantRevBefore = peer.grantRevision;
      const view = await resolvePeerAuthorizedView();

      if (
        !live(peer, nowMs()) ||
        peer.grant !== grantBefore ||
        peer.grantRevision !== grantRevBefore ||
        peer.grant === null
      ) {
        return;
      }
      if (!view) {
        peer.deliver({
          requestId: message.requestId,
          skeleton: null,
          type: 'skeleton-response',
        });

        return;
      }
      const indexed = buildIndexedDocumentBlocks(view.document, {
        revisionContext: view.revisionContext,
        schema: view.schema,
      });

      peer.deliver({
        requestId: message.requestId,
        skeleton: pageIndexedSkeleton(indexed, {
          limit: message.limit,
          start: message.start,
        }),
        type: 'skeleton-response',
      });
    };

    const handleBlocksRequest = async (message: SyncBlocksRequest) => {
      if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
      const grantBefore = peer.grant;
      const grantRevBefore = peer.grantRevision;
      const view = await resolvePeerAuthorizedView();

      if (
        !live(peer, nowMs()) ||
        peer.grant !== grantBefore ||
        peer.grantRevision !== grantRevBefore ||
        peer.grant === null
      ) {
        return;
      }
      if (!view) {
        peer.deliver({
          batch: null,
          requestId: message.requestId,
          type: 'blocks-response',
        });

        return;
      }
      const indexed = buildIndexedDocumentBlocks(view.document, {
        revisionContext: view.revisionContext,
        schema: view.schema,
      });

      peer.deliver({
        batch: sliceIndexedDocumentBlocks(indexed, message.query),
        requestId: message.requestId,
        type: 'blocks-response',
      });
    };

    const handle = async (message: MalformedSubmit | SyncClientMessage) => {
      if (!live(peer, nowMs())) return;
      if (message.type === 'hello') {
        peer.clearPending('rejoin');
        await hello(message);
      } else if (message.type === 'reauth') {
        await reauth(message);
      } else if (message.type === 'submit') {
        await submit(message);
      } else if (message.type === 'skeleton-request') {
        await handleSkeletonRequest(message);
      } else if (message.type === 'blocks-request') {
        await handleBlocksRequest(message);
      } else {
        refused += 1;
        emitSnapshot();
        emitRefused({
          ...(peer.grant ? { actor: peer.grant.actor } : {}),
          kind: 'submit',
          peer: peer.id,
          reason: 'invalid',
          room: request.room,
          seq: message.seq,
          writer: message.writer,
        });
        peer.deliver(
          refusal(
            message,
            'invalid',
            peer.lens !== null ? peer.lensVersion : (peer.sentThrough ?? 0)
          )
        );
        if (refused >= MAX_WAITING) {
          teardown(SYNC_CLOSE.refused, 'Too many refused submits.');
        }
      }
    };

    return {
      close,
      receive: (data) => {
        if (!live(peer, nowMs())) return Promise.resolve();
        if (data === SYNC_PING) {
          peer.sendRaw(SYNC_PONG);

          return Promise.resolve();
        }
        if (data.startsWith(SYNC_PRESENCE_PREFIX)) {
          if (!live(peer, nowMs()) || !joined || peer.grant === null) {
            return Promise.resolve();
          }

          const slot = slots.get(request.room);

          if (!slot || !slot.peers.has(peer)) {
            return Promise.resolve();
          }

          const frame = parsePresenceClientFrame(data);

          if (!frame) return Promise.resolve();

          let nextPresence: SyncPresencePeerState;

          if (peer.lens !== null) {
            const activeRoom = slot.room;
            let canonicalSelection: SyncWireSelection | null = null;
            const mappedCanonicalVersion = peer.projectedToCanonical.get(
              frame.version
            );
            const isAtCurrentLensHead =
              frame.version === peer.lensVersion &&
              activeRoom !== null &&
              (mappedCanonicalVersion === undefined ||
                mappedCanonicalVersion === activeRoom.head);
            const canonicalVersion =
              mappedCanonicalVersion ?? activeRoom?.head ?? 0;

            if (activeRoom && frame.selection !== null && isAtCurrentLensHead) {
              const proj = projectLensForRoom(
                activeRoom,
                peer.grant,
                peer.lens
              );

              if (proj.ok) {
                canonicalSelection = mapLensPresenceToCanonical(
                  proj.snapshot,
                  frame.selection
                );
              }
            }

            const allowMeta =
              peer.grant.access !== 'read' &&
              canonicalSelection !== null &&
              frame.meta !== undefined;

            nextPresence = {
              actor: peer.grant.actor,
              ...(allowMeta ? { meta: frame.meta } : {}),
              peer: peer.id,
              selection: canonicalSelection,
              version: canonicalVersion,
            };
          } else {
            const projectedSender = isReadOnlyProjectedGrant(
              request.room,
              peer.grant
            );
            const expectedColdSchema =
              slot.lastKnownSchema ?? cachedServerSchema;
            const schemaTranslatedSender =
              peer.schema !== '' &&
              (slot.room !== null
                ? peer.schema !== slot.room.schema
                : schemaLenses !== undefined &&
                  (expectedColdSchema === null ||
                    peer.schema !== expectedColdSchema));
            const sanitizedFollow =
              !projectedSender &&
              frame.followPeerId !== undefined &&
              frame.followPeerId !== peer.id
                ? frame.followPeerId
                : undefined;

            nextPresence = {
              actor: peer.grant.actor,
              ...(sanitizedFollow === undefined
                ? {}
                : { followPeerId: sanitizedFollow }),
              ...(!projectedSender && frame.meta !== undefined
                ? { meta: frame.meta }
                : {}),
              peer: peer.id,
              ...(!projectedSender && frame.pointer !== undefined
                ? { pointer: frame.pointer }
                : {}),
              ...(!projectedSender &&
              !schemaTranslatedSender &&
              frame.recordSelection !== undefined
                ? { recordSelection: frame.recordSelection }
                : {}),
              selection: projectedSender ? null : frame.selection,
              version: frame.version,
              ...(!projectedSender && frame.viewport !== undefined
                ? { viewport: frame.viewport }
                : {}),
            };
          }

          peer.presence = nextPresence;
          emitSnapshot();
          broadcastPresenceState(slot, peer, nextPresence);

          return Promise.resolve();
        }

        const enqueueLogicalPayload = (
          logicalData: string,
          maxAllowedBytes: number
        ): Promise<void> => {
          const bytes = measureMessage(logicalData, maxAllowedBytes);

          if (bytes === null) {
            emitRefused({
              ...(peer.grant ? { actor: peer.grant.actor } : {}),
              kind: peer.welcomedEpoch === null ? 'join' : 'submit',
              peer: peer.id,
              reason: 'size',
              room: request.room,
            });
            peer.deliver({ reason: 'size', type: 'refused' });

            return Promise.resolve();
          }
          if (
            waiting.length === MAX_WAITING ||
            waitingBytes + bytes > effectiveMaxWaitingBytes ||
            waiting.some((other) => other.data === logicalData)
          ) {
            return Promise.resolve();
          }

          waiting.push({ bytes, data: logicalData });
          waitingBytes += bytes;

          const run = queue.then(async () => {
            waiting.shift();
            waitingBytes -= bytes;

            if (!live(peer, nowMs())) return;
            const message = readClientMessage(logicalData);

            if (!message) return;
            try {
              await handle(message);
            } catch (error) {
              reportError(error);
              teardown(SYNC_CLOSE.error, 'The sync room failed a turn.');
            }
          });

          queue = run.catch(() => {});

          return run;
        };

        // Fast-path c: chunk framing runs outside waiting so MAX_WAITING never drops ACKs or chunks.
        if (isChunkFrame(data)) {
          if (peer.welcomedEpoch === null) {
            emitRefused({
              kind: 'join',
              peer: peer.id,
              reason: 'size',
              room: request.room,
            });
            peer.deliver({ reason: 'size', type: 'refused' });

            return Promise.resolve();
          }
          const parsedChunk = parseChunkFrame(data);

          if (!parsedChunk) return Promise.resolve();
          if (parsedChunk.kind === 'ack') {
            if (
              !chunkSender.onAck(parsedChunk.transferId, parsedChunk.ackedIndex)
            ) {
              peer.sendRaw(encodeChunkAbort(parsedChunk.transferId, 'wake'));
            }

            return Promise.resolve();
          }
          if (parsedChunk.kind === 'abort') {
            if (
              !chunkSender.onPeerAbort(
                parsedChunk.transferId,
                parsedChunk.reason
              )
            ) {
              chunkReceiver.receive(data);
            }

            return Promise.resolve();
          }
          if (
            parsedChunk.kind === 'start' &&
            peer.grant?.access === 'read' &&
            parsedChunk.totalBytes > 64 * 1024
          ) {
            peer.sendRaw(encodeChunkAbort(parsedChunk.transferId, 'size'));
            emitRefused({
              actor: peer.grant.actor,
              kind: 'submit',
              peer: peer.id,
              reason: 'size',
              room: request.room,
            });
            peer.deliver({ reason: 'size', type: 'refused' });

            return Promise.resolve();
          }
          const received = chunkReceiver.receive(data);

          if (received.kind === 'progress') {
            if (received.ackFrame) peer.sendRaw(received.ackFrame);

            return Promise.resolve();
          }
          if (received.kind === 'aborted') {
            if (received.abortFrame) peer.sendRaw(received.abortFrame);
            if (received.reason === 'size') {
              emitRefused({
                ...(peer.grant ? { actor: peer.grant.actor } : {}),
                kind: 'submit',
                peer: peer.id,
                reason: 'size',
                room: request.room,
              });
              peer.deliver({ reason: 'size', type: 'refused' });
            }

            return Promise.resolve();
          }
          if (received.kind === 'complete') {
            peer.sendRaw(received.ackFrame);

            return enqueueLogicalPayload(
              received.payload,
              effectiveMaxInboundLogicalBytes
            );
          }

          return Promise.resolve();
        }

        return enqueueLogicalPayload(
          data,
          peer.welcomedEpoch === null
            ? SYNC_MAX_BEFORE_WELCOME_BYTES
            : SYNC_MAX_MESSAGE_BYTES
        );
      },
    };
  };

  /**
   * Runs `fn` against the room editor at the latest head inside one serialized
   * room turn. Read-only turns return `{ ok: true, receipt: null, value }`
   * without touching storage; committing turns admit their change through the
   * same grant, schema, and broadcast pipeline as a connected peer.
   */
  type ParsedTurnOptions = Readonly<{
    budget?: MutationBudget;
    hopDepth?: number;
    idempotencyKey?: string;
    ifHead: Readonly<{
      epoch: string;
      revision?: number;
      version?: number;
    }> | null;
    lease: Readonly<{ generation: number; leaseId: string }> | null;
    origin?: string;
    respectReservations?: Readonly<{ leaseId?: string }>;
  }>;

  const parseTurnOptions = (
    options?: SyncServerTurnOptions
  ): ParsedTurnOptions => {
    if (options === undefined) {
      return { ifHead: null, lease: null };
    }
    if (!isPlainObject(options)) {
      throw new TypeError('Invalid sync server turn options.');
    }

    const budget =
      options.budget === undefined
        ? undefined
        : validateMutationBudget(options.budget);

    let respectReservations: Readonly<{ leaseId?: string }> | undefined;

    if (options.respectReservations !== undefined) {
      if (typeof options.respectReservations === 'boolean') {
        if (options.respectReservations) {
          respectReservations = Object.freeze({});
        }
      } else if (isPlainObject(options.respectReservations)) {
        for (const key of Object.keys(options.respectReservations)) {
          if (key !== 'leaseId') {
            throw new TypeError(
              `Unknown sync server respectReservations option "${key}".`
            );
          }
        }
        const rawLeaseId = options.respectReservations.leaseId;

        if (rawLeaseId !== undefined) {
          if (
            typeof rawLeaseId !== 'string' ||
            !SERVER_LEASE_ID_PATTERN.test(rawLeaseId)
          ) {
            throw new TypeError(
              'Sync server respectReservations.leaseId must be 1 to 64 characters matching [A-Za-z0-9._-].'
            );
          }
          respectReservations = Object.freeze({ leaseId: rawLeaseId });
        } else {
          respectReservations = Object.freeze({});
        }
      } else {
        throw new TypeError('Invalid sync server respectReservations option.');
      }
    }

    let ifHead: ParsedTurnOptions['ifHead'] = null;

    if (options.ifHead !== undefined) {
      const raw = options.ifHead;

      if (
        !isPlainObject(raw) ||
        typeof raw.epoch !== 'string' ||
        raw.epoch.length === 0 ||
        (raw.version === undefined && raw.revision === undefined)
      ) {
        throw new TypeError(
          'Sync server ifHead must have a non-empty string epoch and version and/or revision.'
        );
      }
      if (
        raw.version !== undefined &&
        (typeof raw.version !== 'number' ||
          !Number.isSafeInteger(raw.version) ||
          raw.version < 0)
      ) {
        throw new TypeError(
          'Sync server ifHead.version must be a non-negative safe integer.'
        );
      }
      if (
        raw.revision !== undefined &&
        (typeof raw.revision !== 'number' ||
          !Number.isSafeInteger(raw.revision) ||
          raw.revision < 0)
      ) {
        throw new TypeError(
          'Sync server ifHead.revision must be a non-negative safe integer.'
        );
      }
      ifHead = {
        epoch: raw.epoch,
        ...(raw.revision === undefined ? {} : { revision: raw.revision }),
        ...(raw.version === undefined ? {} : { version: raw.version }),
      };
    }

    let origin: string | undefined;
    let hopDepth: number | undefined;
    let idempotencyKey: string | undefined;

    if (options.cause !== undefined) {
      const { cause } = options;

      if (
        !isPlainObject(cause) ||
        typeof cause.epoch !== 'string' ||
        cause.epoch.length === 0 ||
        typeof cause.seq !== 'number' ||
        !Number.isSafeInteger(cause.seq) ||
        cause.seq < 1 ||
        !isValidOrigin(cause.origin) ||
        typeof cause.hopDepth !== 'number' ||
        !Number.isSafeInteger(cause.hopDepth) ||
        cause.hopDepth < 0 ||
        cause.hopDepth > TRIGGER_MAX_HOP_DEPTH
      ) {
        throw new TypeError('Invalid sync server turn cause.');
      }
      ({ hopDepth, origin } = cause);
      idempotencyKey = `cause:${cause.epoch}:${cause.seq}`;
    }

    if (options.origin !== undefined) {
      if (!isValidOrigin(options.origin)) {
        throw new TypeError(
          `Invalid sync server turn origin "${String(options.origin)}".`
        );
      }
      if (options.origin === SYNC_FEDERATION_ORIGIN) {
        throw new TypeError(
          `Sync server turn origin "${SYNC_FEDERATION_ORIGIN}" is reserved for applyFederated.`
        );
      }
      ({ origin } = options);
    }

    if (options.hopDepth !== undefined) {
      if (
        typeof options.hopDepth !== 'number' ||
        !Number.isSafeInteger(options.hopDepth) ||
        options.hopDepth < 0 ||
        options.hopDepth > TRIGGER_MAX_HOP_DEPTH
      ) {
        throw new RangeError(
          `Sync server turn hopDepth must be an integer between 0 and ${TRIGGER_MAX_HOP_DEPTH}.`
        );
      }
      ({ hopDepth } = options);
    }

    if (options.idempotencyKey !== undefined) {
      if (!isValidIdempotencyKey(options.idempotencyKey)) {
        throw new TypeError('Invalid sync server turn idempotencyKey.');
      }
      ({ idempotencyKey } = options);
    }

    let lease: ParsedTurnOptions['lease'] = null;

    if (options.lease !== undefined) {
      const rawLease = options.lease;

      if (
        !isPlainObject(rawLease) ||
        typeof rawLease.generation !== 'number' ||
        !Number.isSafeInteger(rawLease.generation) ||
        rawLease.generation < 1
      ) {
        throw new TypeError(
          'Sync server turn lease must specify a positive safe integer generation.'
        );
      }
      const leaseId = rawLease.leaseId ?? 'default';

      if (
        typeof leaseId !== 'string' ||
        !SERVER_LEASE_ID_PATTERN.test(leaseId)
      ) {
        throw new TypeError(
          'Sync server turn lease.leaseId must be 1 to 64 characters matching [A-Za-z0-9._-].'
        );
      }
      lease = { generation: rawLease.generation, leaseId };
    }

    return {
      ...(budget === undefined ? {} : { budget }),
      ...(hopDepth === undefined ? {} : { hopDepth }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ifHead,
      lease,
      ...(origin === undefined ? {} : { origin }),
      ...(respectReservations === undefined ? {} : { respectReservations }),
    };
  };

  const toDuplicateTurnResult = <T>(
    epoch: string,
    stored: StoredReceipt,
    revision: number,
    outbox: readonly OutboxIntent[],
    includeCanonical: boolean
  ): SyncServerRunResult<T> => ({
    duplicate: true,
    epoch,
    ok: true,
    ...(includeCanonical && outbox.length > 0 ? { outbox } : {}),
    receipt: {
      ...(includeCanonical && stored.published !== undefined
        ? { published: stored.published }
        : {}),
      seq: stored.key.seq,
      status: 'duplicate',
      ...(stored.txId === undefined ? {} : { txId: stored.txId }),
      type: 'receipt',
      version: stored.version,
      writer: stored.key.writer,
    },
    ...(includeCanonical ? { revision } : {}),
    version: stored.version,
  });

  function run<T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: Omit<SyncServerTurnOptions, 'cause' | 'idempotencyKey'> &
      Readonly<{ cause?: undefined; idempotencyKey?: undefined }>
  ): Promise<Exclude<SyncServerRunResult<T>, { duplicate: true }>>;
  function run<T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: SyncServerTurnOptions
  ): Promise<SyncServerRunResult<T>>;
  function run<T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: SyncServerTurnOptions
  ): Promise<SyncServerRunResult<T>> {
    let parsed: ParsedTurnOptions;

    try {
      parsed = parseTurnOptions(options);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }

    const {
      budget: turnBudget,
      hopDepth: optionHopDepth,
      idempotencyKey,
      ifHead,
      lease,
      origin: optionOrigin,
      respectReservations: turnRespectReservations,
    } = parsed;

    return writeTurn(
      name,
      async (initialRoom, slot): Promise<SyncServerRunResult<T>> => {
        let room = initialRoom;
        const checkedGrant = readSyncGrant(grant, nowMs(), grantReadOptions);
        let includeCanonical = true;
        const failRun = (
          receipt: SyncReceipt,
          revision?: number
        ): SyncServerRunResult<T> => {
          if (receipt.status === 'refused') {
            emitRefused({
              ...(checkedGrant ? { actor: checkedGrant.actor } : {}),
              ...('code' in receipt && receipt.code !== undefined
                ? { code: receipt.code }
                : {}),
              ...('epoch' in receipt ? { epoch: receipt.epoch } : {}),
              kind: 'run',
              reason: receipt.reason,
              room: name,
              seq: receipt.seq,
              writer: receipt.writer,
            });
          }

          const effectiveEpoch =
            'epoch' in receipt && receipt.epoch !== undefined
              ? receipt.epoch
              : room.epoch;

          return {
            epoch: effectiveEpoch,
            ok: false,
            receipt,
            ...(includeCanonical
              ? {
                  revision: revision === undefined ? room.revision : revision,
                }
              : {}),
          };
        };

        if (!checkedGrant) {
          return failRun(
            refusal({ seq: 0, writer: SERVER_WRITER }, 'grant', room.head)
          );
        }

        const writer = `server:${checkedGrant.actor}`;
        const nextSeq = async () =>
          (await storage.lastSeq(room.name, writer)) + 1;

        const runLensResolved = resolveGrantLens(name, checkedGrant);

        if (!runLensResolved.ok) {
          includeCanonical = false;
          reportError(runLensResolved.error);

          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const runLens = runLensResolved.lens;

        includeCanonical = runLens === null;

        // Refresh cached room if storage moved on another replica (including revision-only or schema updates).
        if (ifHead || idempotencyKey || lease) {
          const peeked = await storage.peek(room.name);

          if (peeked !== null && isRoomDivergedFromPeek(room, peeked)) {
            slot.room = null;
            if (ifHead && peeked.epoch !== ifHead.epoch) {
              return failRun(
                {
                  epoch: peeked.epoch,
                  reason: 'epoch',
                  seq: await nextSeq(),
                  status: 'refused',
                  type: 'receipt',
                  version: peeked.head,
                  writer,
                },
                peeked.revision
              );
            }
            slot.needsReconcile = true;
            room = await reloadSlotFromStorage(name, slot, {
              bringUpPeers: false,
              forceHydrateLeases: true,
            });
          }
        }

        if (ifHead && room.epoch !== ifHead.epoch) {
          return failRun({
            epoch: room.epoch,
            reason: 'epoch',
            seq: await nextSeq(),
            status: 'refused',
            type: 'receipt',
            version: room.head,
            writer,
          });
        }

        // Check durable turn idempotency BEFORE lease and head/revision fences so retries
        // of an already-committed turn return duplicate even after revision advances.
        if (idempotencyKey !== undefined) {
          const priorTurn = await storage.turnReceipt(
            room.name,
            room.epoch,
            checkedGrant.actor,
            idempotencyKey
          );

          if (priorTurn) {
            return toDuplicateTurnResult<T>(
              room.epoch,
              priorTurn.receipt,
              priorTurn.revision,
              priorTurn.outbox,
              runLens === null
            );
          }
        }

        let expectedLease: ExpectedActorLease | undefined;

        if (lease) {
          const now = nowMs();
          const leasePeer = serverPresencePeerIdOf(
            checkedGrant.actor,
            lease.leaseId
          );
          const activeLeases = await storage.listActorLeases(room.name, now);
          const active = activeLeases.find((item) => item.peer === leasePeer);

          if (
            !active ||
            active.generation !== lease.generation ||
            active.expiresAt <= now ||
            (active.epoch !== null && active.epoch !== room.epoch)
          ) {
            return failRun(
              refusal({ seq: await nextSeq(), writer }, 'lease', room.head)
            );
          }
          expectedLease = {
            generation: lease.generation,
            now,
            peer: leasePeer,
          };
        }

        if (
          ifHead &&
          ((ifHead.version !== undefined && room.head !== ifHead.version) ||
            (ifHead.revision !== undefined &&
              room.revision !== ifHead.revision))
        ) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'room-head', room.head)
          );
        }

        if (!room.serving) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'schema', room.head)
          );
        }

        if (runLens === null && projectRead && checkedGrant.access === 'read') {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const editor = room.editor as TEditor;
        const hasAuthored = readAuthoredView(editor) !== undefined;

        if (checkedGrant.access === 'suggest' && !hasAuthored) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const view = createAuthoredEditorView(editor, {
          authorId: checkedGrant.actor,
          ...(hasAuthored
            ? {
                authored: {
                  intent:
                    checkedGrant.access === 'suggest' ? 'propose' : 'edit',
                },
                ...(checkedGrant.access === 'suggest' && !checkedGrant.decide
                  ? { writePolicy: 'propose-only' as const }
                  : {}),
              }
            : {}),
          ...(runLens !== null ? { lens: runLens } : {}),
        }) as SyncServerEditorView<TEditor>;
        let changes: DocumentChange | undefined;
        let annotatedOrigin: CommitOrigin | undefined;
        const stop = editor.subscribeCommit((commit) => {
          const stamped = commit.annotations[commitOrigin.key] as
            | CommitOrigin
            | undefined;

          if (stamped && annotatedOrigin === undefined) {
            annotatedOrigin = stamped;
          }
          if (commit.changes.empty) return;
          changes = changes ? changes.compose(commit.changes) : commit.changes;
        });
        const stopScope = registerSyncWriterScope(editor, (actor) =>
          actor === checkedGrant.actor ? writer : null
        );
        const stopMint = registerSyncActorElementMint(editor, (actor) =>
          actor === checkedGrant.actor ? actorMintOf(room, actor) : null
        );

        let value: T;

        try {
          value = fn(view);
        } catch (error) {
          renewEditor(room);
          throw error;
        } finally {
          stopMint();
          stopScope();
          stop();
        }

        const resolvedOrigin =
          optionOrigin ??
          (annotatedOrigin && isValidOrigin(annotatedOrigin.origin)
            ? annotatedOrigin.origin
            : 'server');
        const resolvedHopDepth =
          optionHopDepth ??
          (annotatedOrigin &&
          Number.isSafeInteger(annotatedOrigin.hopDepth) &&
          annotatedOrigin.hopDepth >= 0
            ? Math.min(annotatedOrigin.hopDepth, TRIGGER_MAX_HOP_DEPTH)
            : 0);
        const resolvedRespectReservations =
          turnRespectReservations === undefined
            ? undefined
            : (() => {
                const excludeLeaseId =
                  turnRespectReservations.leaseId ?? lease?.leaseId;

                return excludeLeaseId === undefined
                  ? {}
                  : {
                      excludePeer: serverPresencePeerIdOf(
                        checkedGrant.actor,
                        excludeLeaseId
                      ),
                    };
              })();
        const turnMeta: SettleTurnMeta = {
          ...(turnBudget === undefined ? {} : { budget: turnBudget }),
          ...(expectedLease === undefined ? {} : { expectedLease }),
          hopDepth: resolvedHopDepth,
          origin: resolvedOrigin,
          ...(resolvedRespectReservations === undefined
            ? {}
            : { respectReservations: resolvedRespectReservations }),
          ...(idempotencyKey === undefined
            ? {}
            : {
                turnIdempotencyKey: {
                  actor: checkedGrant.actor,
                  key: idempotencyKey,
                },
              }),
        };

        if (!changes || changes.empty) {
          if (idempotencyKey === undefined) {
            return {
              epoch: room.epoch,
              ok: true,
              receipt: null,
              ...(runLens === null ? { revision: room.revision } : {}),
              value,
              version: room.head,
            };
          }
          if (checkedGrant.access === 'read') {
            return failRun(
              refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
            );
          }

          // Keyed zero-change turn settles a durable `satisfied` receipt so retries return `duplicate: true`.
          const emptySubmit = {
            base: room.head,
            change: DocumentChange.empty.toJSON(),
            ...(ifHead
              ? { exactHead: true as const, expectedEpoch: ifHead.epoch }
              : {}),
            seq: await nextSeq(),
            writer,
          };
          const emptyOutcome = await settleIn(
            room,
            { epoch: room.epoch, grant: checkedGrant, schema: room.schema },
            {
              ...emptySubmit,
              digest: await digestOf(emptySubmit, serverClock),
              type: 'submit',
            },
            'server',
            () => !isGrantExpired(checkedGrant, nowMs()),
            undefined,
            false,
            undefined,
            runLens,
            turnMeta
          );

          if (emptyOutcome.kind === 'duplicate-turn') {
            if (emptyOutcome.revision > room.revision) {
              slot.room = null;
            }

            return toDuplicateTurnResult<T>(
              room.epoch,
              emptyOutcome.receipt,
              emptyOutcome.revision,
              emptyOutcome.outbox,
              runLens === null
            );
          }
          if (emptyOutcome.kind === 'conflict') {
            slot.room = null;
            if (
              emptyOutcome.actual &&
              emptyOutcome.actual.epoch !== (ifHead?.epoch ?? room.epoch)
            ) {
              return failRun(
                {
                  epoch: emptyOutcome.actual.epoch,
                  reason: 'epoch',
                  seq: emptySubmit.seq,
                  status: 'refused',
                  type: 'receipt',
                  version: emptyOutcome.actual.head,
                  writer,
                },
                emptyOutcome.actual.revision
              );
            }

            return failRun(
              refusal(
                { seq: emptySubmit.seq, writer },
                ifHead ? 'room-head' : 'lost',
                emptyOutcome.actual?.head ?? room.head
              ),
              emptyOutcome.actual?.revision
            );
          }
          if (emptyOutcome.kind === 'retry-hook') {
            return failRun(
              refusal({ seq: emptySubmit.seq, writer }, 'room-head', room.head)
            );
          }
          if (
            !emptyOutcome.receipt ||
            emptyOutcome.receipt.status === 'refused'
          ) {
            return failRun(
              emptyOutcome.receipt ??
                refusal({ seq: emptySubmit.seq, writer }, 'grant', room.head)
            );
          }

          return {
            epoch: room.epoch,
            ok: true,
            receipt: emptyOutcome.receipt,
            ...(runLens === null ? { revision: room.revision } : {}),
            value,
            version: room.head,
          };
        }

        rollbackRoomEditor(room, changes);

        if (checkedGrant.access === 'read') {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const baseHead = room.head;
        const changeJson = changes.toJSON();
        let hookRetries = 0;

        while (true) {
          const submit = {
            base: baseHead,
            change: changeJson,
            ...(ifHead
              ? { exactHead: true as const, expectedEpoch: ifHead.epoch }
              : {}),
            seq: await nextSeq(),
            writer,
          };
          const outcome = await settleIn(
            room,
            { epoch: room.epoch, grant: checkedGrant, schema: room.schema },
            {
              ...submit,
              digest: await digestOf(submit, serverClock),
              type: 'submit',
            },
            'server',
            () => !isGrantExpired(checkedGrant, nowMs()),
            undefined,
            hookRetries > 0,
            undefined,
            runLens,
            turnMeta
          );

          if (outcome.kind === 'duplicate-turn') {
            if (outcome.revision > room.revision) {
              slot.room = null;
            }

            return toDuplicateTurnResult<T>(
              room.epoch,
              outcome.receipt,
              outcome.revision,
              outcome.outbox,
              runLens === null
            );
          }

          if (outcome.kind === 'retry-hook') {
            const nextRoom = slot.room
              ? await prepareSlotRoom(name, slot, slot.room)
              : await (() => {
                  slot.needsReconcile = true;

                  return reloadSlotFromStorage(name, slot, {
                    bringUpPeers: false,
                    forceHydrateLeases: true,
                  });
                })();

            if (nextRoom.epoch !== (ifHead?.epoch ?? room.epoch)) {
              return failRun(
                {
                  epoch: nextRoom.epoch,
                  reason: 'epoch',
                  seq: submit.seq,
                  status: 'refused',
                  type: 'receipt',
                  version: nextRoom.head,
                  writer,
                },
                nextRoom.revision
              );
            }
            if (ifHead) {
              return failRun(
                refusal(
                  { seq: submit.seq, writer },
                  'room-head',
                  nextRoom.head
                ),
                nextRoom.revision
              );
            }
            hookRetries += 1;
            if (hookRetries >= 4) {
              return failRun(
                refusal({ seq: submit.seq, writer }, 'lost', nextRoom.head),
                nextRoom.revision
              );
            }
            room = nextRoom;
            continue;
          }

          if (outcome.kind === 'conflict') {
            slot.room = null;
            if (
              outcome.actual &&
              outcome.actual.epoch !== (ifHead?.epoch ?? room.epoch)
            ) {
              return failRun(
                {
                  epoch: outcome.actual.epoch,
                  reason: 'epoch',
                  seq: submit.seq,
                  status: 'refused',
                  type: 'receipt',
                  version: outcome.actual.head,
                  writer,
                },
                outcome.actual.revision
              );
            }

            return failRun(
              refusal(
                { seq: submit.seq, writer },
                ifHead ? 'room-head' : 'lost',
                outcome.actual?.head ?? room.head
              ),
              outcome.actual?.revision
            );
          }

          const { receipt } = outcome;

          if (!receipt || receipt.status === 'refused') {
            return failRun(
              receipt ??
                refusal({ seq: submit.seq, writer }, 'grant', room.head)
            );
          }

          return {
            epoch: room.epoch,
            ok: true,
            ...(runLens === null && outcome.outbox && outcome.outbox.length > 0
              ? { outbox: outcome.outbox }
              : {}),
            receipt,
            ...(runLens === null ? { revision: room.revision } : {}),
            value,
            version: room.head,
          };
        }
      },
      { nestedKind: 'write' }
    );
  }

  /**
   * Runs `fn` on the room editor at the head, then admits its change as a
   * batch of its own, so a server edit passes the same checks a tab's does.
   */
  const update = (
    name: string,
    grant: SyncGrant,
    fn: (
      tx: SyncServerUpdateTransaction<TEditor>,
      view: SyncServerEditorView<TEditor>
    ) => void,
    options?: SyncServerTurnOptions
  ): Promise<SyncReceipt | null> =>
    run(
      name,
      grant,
      (view) => {
        (view as AnyEditor).update((tx) => {
          fn(tx as SyncServerUpdateTransaction<TEditor>, view);
        });
      },
      options
    ).then((outcome) => outcome.receipt);

  const resetEpochInTurn = async (
    name: string,
    slot: Slot,
    options?: Readonly<{
      at?: number;
      complianceEntry?: ErasureCertificate;
      expected?: SyncStorageExpected;
      holdEvalAt?: number;
    }>
  ): Promise<Readonly<{ alreadyApplied?: true; room: StoredRoom }>> => {
    try {
      const editor = createRoomEditor();
      const { authored: roomAuthored, hasAuthored } = resolveRoomAuthored(
        editor,
        authored
      );
      const schema = await schemaFingerprintOf(editor);
      const schemaIdentity = editor.read.schema.identity();
      const document = valueOf(editor);
      const resetResult = await withUncertainStorageWrite(slot, () =>
        storage.reset(
          name,
          {
            checkpoint: { at: options?.at ?? nowMs(), document, version: 0 },
            ...(options?.complianceEntry
              ? { complianceEntry: options.complianceEntry }
              : {}),
            ...(options?.holdEvalAt !== undefined
              ? { holdEvalAt: options.holdEvalAt }
              : {}),
            owners: () =>
              seedOwnersOf(
                roomAuthored.claimsIn(document),
                roomAuthored.decidedIn(document)
              ),
            rules: SYNC_RULES,
            schema,
            schemaIdentity,
            scopes: () => seedScopesOf(document),
          },
          options?.expected
        )
      );

      if (!resetResult.ok) {
        if (resetResult.reason === 'legal-hold') {
          throw new Error(
            `Room ${name} reset blocked by active WORM legal hold(s): [${resetResult.blockingHoldIds.join(', ')}].`
          );
        }
        throw new Error(`Room ${name} reset failed unexpectedly.`);
      }

      if (resetResult.alreadyApplied) {
        slot.room = null;
        slot.hydratedLeases = false;
        clearServerPresenceLeases(name, slot, false);
        refuseOtherEpochsForEpoch(resetResult.room.epoch, slot);

        return { alreadyApplied: true, room: resetResult.room };
      }

      const stored = resetResult.room;
      const room: LoadedRoom = {
        actorMints: new Map(),
        authored: roomAuthored,
        checkpointed: stored.floor,
        editor,
        epoch: stored.epoch,
        estimatedDocBytes: null,
        floor: stored.floor,
        gridSpec: gridSchemaSpecOf(getCompiledEditorSchema(editor)),
        hasAuthored,
        head: stored.head,
        headEntry: null,
        isSetValued: setValuedIn(editor),
        logged: 0,
        name,
        pendingRollback: null,
        prevProjectionCache: new Map(),
        prevProjectionCacheVersion: -1,
        projectionCache: new Map(),
        projectionCacheVersion: -1,
        revision: stored.revision,
        rules: stored.rules,
        schema,
        schemaBoundaries: [],
        schemaIdentity: stored.schemaIdentity,
        serving: false,
        upgradeVersion: stored.upgradeVersion,
        value: document,
      };

      serveFromHead(room);
      slot.room = room;
      slot.hydratedLeases = false;
      clearServerPresenceLeases(name, slot, false);
      refuseOtherEpochs(room, slot);

      return { room: stored };
    } catch (error) {
      const shouldRecover = slot.needsReconcile;

      slot.room = null;
      slot.hydratedLeases = false;
      if (shouldRecover) {
        await recoverSlotFailClosed(name, slot);
      }
      throw error;
    }
  };

  /**
   * Atomically resets a room's stored epoch and history to the current
   * schema's initial document, refusing any peers still attached to the prior
   * epoch so they reconnect cleanly.
   */
  const resetEpoch = (name: string): Promise<StoredRoom> => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const result = await resetEpochInTurn(name, slot);

        return result.room;
      },
      {
        checkUnload: true,
        nestedKind: 'write',
      }
    );
  };

  /**
   * Returns a frozen snapshot of live joined peers and their grants in `name`.
   */
  const listPeers = (name: string): readonly SyncConnectedPeer[] => {
    const slot = slots.get(name);

    if (!slot || slot.peers.size === 0) return Object.freeze([]);

    const now = nowMs();
    const result: SyncConnectedPeer[] = [];

    for (const peer of slot.peers) {
      if (
        !peer.open ||
        peer.grant === null ||
        isGrantExpired(peer.grant, now)
      ) {
        continue;
      }
      result.push(
        Object.freeze({
          grant: freezeGrantForPredicate(peer.grant),
          peer: peer.id,
        })
      );
    }

    return Object.freeze(result);
  };

  /**
   * Refuses and closes every connected peer in `name` matching `match` (or all
   * connected peers when `match` is omitted) inside the room's serialized turn
   * queue.
   */
  const disconnect = (
    name: string,
    match?: SyncBroadcastMatch
  ): Promise<void> => {
    if (
      match !== undefined &&
      typeof match !== 'function' &&
      !isPlainObject(match)
    ) {
      return Promise.reject(new TypeError('Invalid sync disconnect matcher.'));
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      () => {
        slot.grantEpoch += 1;
        if (match === undefined) {
          for (const peer of [...slot.connections]) {
            peer.grantRevision += 1;
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            peer.teardown(
              SYNC_CLOSE.unauthorized,
              'The sync session was disconnected.'
            );
          }

          return;
        }
        if (typeof match === 'function') {
          for (const peer of slot.connections) {
            if (peer.grant === null) {
              peer.grantRevision += 1;
            }
          }
          for (const peer of [...slot.peers]) {
            const now = nowMs();

            if (!peer.open || peer.grant === null || !live(peer, now)) {
              continue;
            }

            let matched = false;

            try {
              const verdict: unknown = match(
                freezeGrantForPredicate(peer.grant),
                peer.id
              );

              matched = verdict === true;
            } catch (error: unknown) {
              reportError(error);
              continue;
            }
            if (!matched || !slot.connections.has(peer) || !peer.open) {
              continue;
            }
            peer.grantRevision += 1;
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            peer.teardown(
              SYNC_CLOSE.unauthorized,
              'The sync session was disconnected.'
            );
          }

          return;
        }
        if (match.actor !== undefined) {
          slot.actorGrantEpoch.set(match.actor, slot.grantEpoch);
        }
        if (match.peer !== undefined && match.actor === undefined) {
          for (const peer of slot.connections) {
            if (peer.grant === null && peer.id === match.peer) {
              peer.grantRevision += 1;
            }
          }
        }
        for (const peer of [...slot.connections]) {
          if (!matchesPeer(peer, match)) continue;
          peer.grantRevision += 1;
          peer.deliver({ reason: 'unauthorized', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.unauthorized,
            'The sync session was disconnected.'
          );
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Updates the live grant of every connected peer in `name` matching `match`
   * inside the room's serialized turn queue and sends an updated `grant` frame.
   */
  const updateGrant = async (
    name: string,
    match: SyncPeerMatch,
    grant: SyncGrant
  ): Promise<void> => {
    const checked = readSyncGrant(grant, nowMs(), grantReadOptions);

    if (!checked) {
      throw new TypeError('Invalid or expired sync grant.');
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const now = nowMs();

        if (isGrantExpired(checked, now)) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        const matched: Peer[] = [];

        for (const peer of [...slot.connections]) {
          if (!matchesPeer(peer, match)) continue;
          if (!live(peer, now) || peer.grant === null) continue;
          if (peer.grant.actor !== checked.actor) {
            throw new TypeError(
              'Cannot change the actor of a connected sync peer.'
            );
          }
          matched.push(peer);
        }

        slot.grantEpoch += 1;
        if (match.actor !== undefined) {
          slot.actorGrantEpoch.set(match.actor, slot.grantEpoch);
        }
        if (match.peer !== undefined && match.actor === undefined) {
          for (const peer of slot.connections) {
            if (peer.grant === null && peer.id === match.peer) {
              peer.grantRevision += 1;
            }
          }
        }
        for (const peer of matched) {
          peer.grantRevision += 1;
          await applyGrantTransition(name, slot, peer, checked);
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Turn-free read of a room snapshot (at head or a historical version).
   * Fails closed when `projectRead` is configured unless `grant` or `raw: true`
   * is supplied.
   */
  const getDocument = async (
    name: string,
    options?: SyncGetDocumentOptions
  ): Promise<SyncDocumentSnapshot | null> => {
    const raw = options?.raw === true;
    const grantInput = options?.grant;

    if (raw && grantInput !== undefined) {
      throw new TypeError(
        'SyncServer.getDocument cannot specify both grant and raw: true.'
      );
    }
    if (
      (resolveLensOption || projectRead) &&
      !raw &&
      grantInput === undefined
    ) {
      throw new Error(
        'SyncServer.getDocument requires grant or raw: true when lens or projectRead is configured.'
      );
    }

    let checkedGrant: SyncGrant | null = null;

    if (grantInput !== undefined) {
      checkedGrant = readSyncGrant(grantInput, nowMs(), grantReadOptions);
      if (!checkedGrant) {
        throw new TypeError('Invalid or expired sync grant.');
      }
      if (
        isGrantRevoked &&
        (await isGrantRevoked(checkedGrant, { room: name }))
      ) {
        throw new Error('Sync grant has been revoked.');
      }
    }

    const requestedVersion = options?.version;

    if (
      requestedVersion !== undefined &&
      (!Number.isSafeInteger(requestedVersion) || requestedVersion < 0)
    ) {
      throw new RangeError(
        'SyncServer.getDocument version must be a non-negative safe whole number.'
      );
    }

    const slot = slots.get(name);
    let doc: JsonEditorValue;
    let epoch: string;
    let headRevision: number | undefined;
    let schema: string;
    let version: number;
    let validationEditor: AnyEditor | null = null;
    let useCachedRoom = false;

    if (requestedVersion === undefined && slot?.room && slot.room.serving) {
      const peeked = await storage.peek(name);

      if (
        peeked &&
        peeked.epoch === slot.room.epoch &&
        peeked.schema === slot.room.schema &&
        peeked.revision === slot.room.revision
      ) {
        useCachedRoom = true;
      }
    }

    const docLensResolved = checkedGrant
      ? resolveGrantLens(name, checkedGrant)
      : { lens: null, ok: true as const };

    if (!docLensResolved.ok) {
      throw docLensResolved.error;
    }

    const activeDocLens = docLensResolved.lens;
    const shouldProjectRead =
      activeDocLens === null &&
      Boolean(projectRead && checkedGrant && checkedGrant.access === 'read');
    const shouldProject = activeDocLens !== null || shouldProjectRead;

    if (useCachedRoom && slot?.room) {
      if (slot.room.pendingRollback) {
        flushPendingRollback(slot.room);
      }
      doc = documentOf(slot.room.value);
      ({ epoch, head: version, revision: headRevision, schema } = slot.room);
      validationEditor = slot.room.editor;
    } else {
      const snapshot = await storage.readSnapshot(name, requestedVersion);

      if (!snapshot) return null;

      const targetVersion = requestedVersion ?? snapshot.room.head;
      const { baseValue } = replayEntries(
        name,
        snapshot.checkpoint,
        snapshot.entries,
        targetVersion,
        snapshot.room.schemaBoundaries ?? [],
        snapshot.room.schema
      );

      doc = documentOf(baseValue);
      ({ epoch, schema } = snapshot.room);
      if (requestedVersion === undefined) {
        headRevision = snapshot.room.revision;
      }
      version = targetVersion;

      if (schemaLenses && (options?.schema === undefined || shouldProject)) {
        const serverSchema = await getServerSchema();

        if (schema !== serverSchema) {
          const toServerLens = schemaLenses.resolve(schema, serverSchema);

          if (!toServerLens) return null;
          try {
            doc = documentOf(
              translateDocumentWithSchemaLens(doc, toServerLens)
            );
          } catch {
            return null;
          }
          const validator = getSchemaLensGraphValidator(
            schemaLenses,
            serverSchema
          );

          if (validator && !validator.validateDocument(doc)) {
            return null;
          }
          schema = serverSchema;
        }
      }
    }

    let finalDoc = doc;
    let returnedVersion = version;

    if (activeDocLens !== null) {
      const editor = validationEditor ?? createRoomEditor();
      const projected = projectDocumentWithLens(editor, doc, activeDocLens);

      finalDoc = documentOf(projected.document);
      if (
        checkedGrant &&
        !docLensResolved.usedUserLens &&
        projectRead &&
        checkedGrant.access === 'read'
      ) {
        const redacted = projectDocument(editor, finalDoc, checkedGrant);

        if (!redacted.ok) {
          throw redacted.error;
        }
        finalDoc = redacted.document;
      }
      returnedVersion = 0;
    } else if (shouldProjectRead && checkedGrant) {
      const editor = validationEditor ?? createRoomEditor();
      const projected = projectDocument(editor, doc, checkedGrant);

      if (!projected.ok) {
        throw projected.error;
      }
      finalDoc = projected.document;
    } else {
      finalDoc = cloneValue(finalDoc);
    }

    let returnedSchema = schema;

    if (options?.schema !== undefined) {
      if (!schemaLenses) {
        throw new SchemaLensError(
          'no-path',
          'SyncServer.getDocument({ schema }) requires SyncServerOptions.schemaLenses.'
        );
      }
      const targetVersionInfo = schemaLenses.version(options.schema);

      if (!targetVersionInfo) {
        throw new SchemaLensError(
          'missing-version',
          'Requested schema version is not registered in SyncServerOptions.schemaLenses.'
        );
      }
      if (targetVersionInfo.schema !== schema) {
        const lens = schemaLenses.resolve(schema, targetVersionInfo.schema);

        if (!lens) {
          throw new SchemaLensError(
            'no-path',
            `No schema lens path from ${schema} to ${targetVersionInfo.schema}.`
          );
        }
        finalDoc = documentOf(translateDocumentWithSchemaLens(finalDoc, lens));
        const validator = getSchemaLensGraphValidator(
          schemaLenses,
          targetVersionInfo.schema
        );

        if (validator && !validator.validateDocument(finalDoc)) {
          throw new SchemaLensError(
            'invalid-target',
            `Translated document does not conform to requested schema "${targetVersionInfo.id}".`
          );
        }
        returnedSchema = targetVersionInfo.schema;
      }
    }

    const digest = await documentDigestOf(finalDoc, serverClock);

    return Object.freeze({
      digest,
      document: finalDoc,
      epoch,
      ...(shouldProject ? { projected: true as const } : {}),
      ...(!shouldProject && headRevision !== undefined
        ? { revision: headRevision }
        : {}),
      schema: returnedSchema,
      version: returnedVersion,
    });
  };

  const getAuthorizedProjectedDocument = async (
    name: string,
    options?: SyncGetDocumentOptions
  ): Promise<Readonly<{
    document: JsonEditorValue;
    revisionContext: string;
    schema: string;
  }> | null> => {
    const snap = await getDocument(name, options);

    if (!snap) return null;
    const grantKey =
      options && 'grant' in options && options.grant !== undefined
        ? `${
            projectionKey
              ? projectionKey(options.grant, { room: name })
              : options.grant.actor
          }${
            options.grant.scope !== undefined
              ? `\0scope:${JSON.stringify(options.grant.scope)}`
              : ''
          }`
        : 'canonical';

    return {
      document: snap.document,
      revisionContext: `${name}\0${snap.epoch}\0${snap.projected ? 'proj' : 'canon'}\0${grantKey}\0${snap.schema}`,
      schema: snap.schema,
    };
  };

  const getSkeleton: SyncServer<TEditor>['getSkeleton'] = async (
    name,
    options
  ) => {
    const view = await getAuthorizedProjectedDocument(name, options);

    if (!view) return null;
    const indexed = buildIndexedDocumentBlocks(view.document, {
      heightHints: options?.heightHints,
      revisionContext: view.revisionContext,
      schema: view.schema,
    });

    return pageIndexedSkeleton(indexed, {
      limit: options?.limit,
      start: options?.start,
    });
  };

  const getBlocks: SyncServer<TEditor>['getBlocks'] = async (
    name,
    query,
    options
  ) => {
    const view = await getAuthorizedProjectedDocument(name, options);

    if (!view) return null;
    const indexed = buildIndexedDocumentBlocks(view.document, {
      revisionContext: view.revisionContext,
      schema: view.schema,
    });

    return sliceIndexedDocumentBlocks(indexed, query);
  };

  /**
   * Pushes one ephemeral JSON event to live joined peers on this server
   * instance inside the room's serialized turn queue without writing storage.
   */
  const broadcast = async (
    name: string,
    event: SyncRoomEvent,
    match?: SyncBroadcastMatch
  ): Promise<void> => {
    const parsed = readRoomEventFrame(event, SYNC_MAX_EVENT_BYTES);

    if (!parsed) {
      throw new TypeError('Invalid sync room event.');
    }
    if (
      match !== undefined &&
      typeof match !== 'function' &&
      !isPlainObject(match)
    ) {
      throw new TypeError('Invalid sync broadcast matcher.');
    }

    const slot = slots.get(name);

    if (!slot || slot.peers.size === 0) return;

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        if (slot.peers.size === 0) return;

        let epoch = slot.room?.epoch ?? null;

        if (epoch === null) {
          const stored = await storage.peek(name);

          if (!stored) return;
          ({ epoch } = stored);
          refuseOtherEpochsForEpoch(epoch, slot);
        }

        for (const peer of [...slot.peers]) {
          const now = nowMs();

          if (peer.grant === null || peer.rejoining || !live(peer, now)) {
            continue;
          }
          if (peer.welcomedEpoch !== epoch) continue;
          // Fail closed under lens or projectRead: projected peers only receive room
          // events when the caller supplies an explicit predicate inspecting grant.
          if (
            (peer.lens !== null || isProjectedGrant(peer.grant, name)) &&
            typeof match !== 'function'
          ) {
            continue;
          }

          if (match !== undefined) {
            if (typeof match === 'function') {
              let allowed = false;

              try {
                const verdict: unknown = match(
                  freezeGrantForPredicate(peer.grant),
                  peer.id
                );

                if (
                  (typeof verdict === 'object' ||
                    typeof verdict === 'function') &&
                  verdict !== null &&
                  typeof (verdict as { then?: unknown }).then === 'function'
                ) {
                  void Promise.resolve(verdict).catch(reportError);
                  allowed = false;
                } else {
                  allowed = verdict === true;
                }
              } catch (error: unknown) {
                reportError(error);
                continue;
              }
              if (!allowed) continue;
              if (
                !slot.peers.has(peer) ||
                peer.grant === null ||
                peer.rejoining ||
                !live(peer, nowMs())
              ) {
                continue;
              }
            } else if (!matchesPeer(peer, match)) {
              continue;
            }
          }

          peer.sendRaw(parsed.frame);
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Acquires, renews, or clears (`presence: null`) a durable TTL-leased
   * headless actor presence slot in `SyncStorage` and broadcasts live presence.
   */
  const {
    ackOutbox,
    claimOutbox,
    commitProjectionCursor,
    discardDeadLetter,
    getProjectionCursor,
    listActorLeases,
    listOutbox,
    listOutboxRooms,
    nackOutbox,
    nextOutboxDeadline,
    readProjectionDelta,
    replayDeadLetter,
  } = createServerOutboxApi({
    getTelemetryHost: () => server,
    hostHooks,
    nowMs,
    replayEntries,
    storage,
  });

  hostHooks?.registerPruner?.((name, now) => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        await pruneRoomActorLeases(name, slot, now, true);
      },
      { checkUnload: true, nestedKind: 'control', touchIdle: false }
    );
  });

  const {
    applyFederated,
    applyFederatedErasure,
    applyHoldRecord,
    cryptoShred,
    exportEDiscoveryManifest,
    listComplianceLedger,
  } = createServerComplianceApi({
    configuredHoldTrustRoots,
    emitSettled,
    enqueueSlotTurn,
    nowMs,
    renewEditor,
    replayEntries,
    resetEpochInTurn,
    slotOf,
    storage,
    writeTurn,
  });

  const server: SyncServer<TEditor> = {
    ackOutbox,
    applyFederated,
    applyFederatedErasure,
    applyHoldRecord,
    broadcast,
    claimOutbox,
    commitProjectionCursor,
    connect,
    cryptoShred,
    discardDeadLetter,
    disconnect,
    exportEDiscoveryManifest,
    getBlocks,
    getDocument,
    getSkeleton,
    getProjectionCursor,
    listActorLeases,
    listComplianceLedger,
    listOutbox,
    listOutboxRooms,
    listPeers,
    nackOutbox,
    nextOutboxDeadline,
    readProjectionDelta,
    replayDeadLetter,
    resetEpoch,
    run,
    setPresence,
    update,
    updateGrant,
  };

  registerTelemetryHost(server);

  return server;
};
