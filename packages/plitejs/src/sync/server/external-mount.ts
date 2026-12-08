import { TRIGGER_MAX_HOP_DEPTH } from '../../core/trigger';
import type { AnyEditor, Editor } from '../../interfaces/editor';
import {
  ackExternalPush,
  createExternalEntityState,
  type ExternalEntityState,
  type ExternalFieldConflict,
  type ExternalMountAdapter,
  type ExternalMountEntity,
  type ExternalMountOutboxPayload,
  externalMountOrigin,
  externalMountTopic,
  failExternalPush,
  type FieldOwnershipLedger,
  planExternalOutbound,
  type ReconcileExternalDeleteResult,
  reconcileExternalDelete,
  reconcileExternalInbound,
  type ReconcileExternalInboundResult,
} from '../wire/external-mount';
import type { SyncGrant, SyncServer, SyncServerEditorView } from './server';
import type {
  ClaimedOutboxIntent,
  OutboxBackoffPolicy,
  SyncOutboxNackItem,
} from './storage';

/** Atomic document-scoped binding reading/writing entity fields and `ExternalEntityState` inside one `SyncServer.run` turn. */
export type ServerExternalMountBinding<TEditor extends AnyEditor = Editor> =
  Readonly<{
    applyPatch: (
      view: SyncServerEditorView<TEditor>,
      entityId: string,
      patch: Readonly<Record<string, unknown>>,
      externalId: string
    ) => void;
    deleteLocal?: (
      view: SyncServerEditorView<TEditor>,
      entityId: string
    ) => void;
    detachLocal?: (
      view: SyncServerEditorView<TEditor>,
      entityId: string
    ) => void;
    findEntityIdByExternalId?: (
      view: SyncServerEditorView<TEditor>,
      externalId: string
    ) => string | null;
    readEntity: (
      view: SyncServerEditorView<TEditor>,
      entityId: string
    ) => Readonly<Record<string, unknown>> | null;
    readState: (
      view: SyncServerEditorView<TEditor>,
      entityId: string
    ) => ExternalEntityState | null;
    writeState: (
      view: SyncServerEditorView<TEditor>,
      state: ExternalEntityState
    ) => void;
  }>;

/** Options for `applyExternalMountInbound`. */
export type ApplyExternalMountInboundOptions<
  TEditor extends AnyEditor = Editor,
> = Readonly<{
  adapter: ExternalMountAdapter;
  binding: ServerExternalMountBinding<TEditor>;
  /** Optional external IDs reported deleted upstream. */
  deletes?: readonly string[];
  /** Inbound entity updates to reconcile atomically. */
  entities?: readonly ExternalMountEntity[];
  grant: SyncGrant;
  /** Initial trigger cascade depth stamped on the trusted inbound turn (default `0`). */
  hopDepth?: number;
  ledger: FieldOwnershipLedger;
  now?: number;
  /** When `true` and `adapter.ordering === 'unordered'`, refetches authoritative state via `adapter.fetchEntity`. */
  refetchUnordered?: boolean;
  room: string;
}>;

/** Outcome of one inbound entity reconciliation inside `applyExternalMountInbound`. */
export type ExternalMountInboundOutcome =
  | Readonly<{
      entityId: string;
      externalId: string;
      kind: 'entity';
      result: ReconcileExternalInboundResult;
    }>
  | Readonly<{
      entityId: string;
      externalId: string;
      kind: 'delete';
      result: ReconcileExternalDeleteResult;
    }>;

/** Result of `applyExternalMountInbound`. */
export type ApplyExternalMountInboundResult = Readonly<{
  conflicts: ReadonlyArray<
    Readonly<{
      conflicts: readonly ExternalFieldConflict[];
      entityId: string;
      externalId: string;
    }>
  >;
  ok: true;
  outcomes: readonly ExternalMountInboundOutcome[];
  revision: number | null;
  version: number | null;
}>;

const unorderedInboundChains = new Map<string, Promise<unknown>>();

const serializeUnorderedInbound = <T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> => {
  const prev = unorderedInboundChains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => undefined,
    () => undefined
  );

  unorderedInboundChains.set(key, tail);
  void tail.finally(() => {
    if (unorderedInboundChains.get(key) === tail) {
      unorderedInboundChains.delete(key);
    }
  });

  return next;
};

/**
 * Applies inbound external entity updates and deletions atomically inside ONE
 * `SyncServer.run` settlement transaction with trusted `{ origin: 'mount:<id>', hopDepth }`,
 * keeping document fields and `ExternalEntityState` crash-consistent and fenced
 * against self-echo triggers.
 */
export const applyExternalMountInbound = <TEditor extends AnyEditor = Editor>(
  server: SyncServer<TEditor>,
  options: ApplyExternalMountInboundOptions<TEditor>
): Promise<ApplyExternalMountInboundResult> => {
  const execute = async (): Promise<ApplyExternalMountInboundResult> => {
    const origin = externalMountOrigin(options.adapter.id);
    const hopDepth = options.hopDepth ?? 0;
    const now = options.now ?? Date.now();
    const rawEntities = options.entities ?? [];
    const deletes = options.deletes ?? [];

    let resolvedEntities: readonly ExternalMountEntity[] = rawEntities;

    if (
      options.adapter.ordering === 'unordered' &&
      options.refetchUnordered !== false &&
      options.adapter.fetchEntity &&
      rawEntities.length > 0
    ) {
      const fetched: ExternalMountEntity[] = [];

      for (const item of rawEntities) {
        const fresh = await options.adapter.fetchEntity(item.externalId);

        if (fresh) {
          if (
            fresh.externalSeq === undefined &&
            fresh.externalVersion === undefined &&
            fresh.externalVector === undefined
          ) {
            throw new TypeError(
              `Unordered external mount "${options.adapter.id}" fetchEntity("${item.externalId}") must include externalSeq, externalVersion, or externalVector.`
            );
          }
          fetched.push(fresh);
        }
      }
      resolvedEntities = fetched;
    }

    if (resolvedEntities.length === 0 && deletes.length === 0) {
      return Object.freeze({
        conflicts: Object.freeze([]),
        ok: true,
        outcomes: Object.freeze([]),
        revision: null,
        version: null,
      });
    }

    const outcomes: ExternalMountInboundOutcome[] = [];
    const conflictSummary: Array<
      Readonly<{
        conflicts: readonly ExternalFieldConflict[];
        entityId: string;
        externalId: string;
      }>
    > = [];

    const runResult = await server.run(
      options.room,
      options.grant,
      (view) => {
        for (const incoming of resolvedEntities) {
          const mappedEntityId =
            incoming.clientEntityId ??
            options.binding.findEntityIdByExternalId?.(
              view,
              incoming.externalId
            ) ??
            incoming.entityId;
          const currentState =
            options.binding.readState(view, mappedEntityId) ??
            createExternalEntityState({
              entityId: mappedEntityId,
              externalId: incoming.externalId,
            });
          const localFields =
            options.binding.readEntity(view, mappedEntityId) ?? {};
          const reconciled = reconcileExternalInbound(currentState, {
            externalFields: incoming.fields,
            externalId: incoming.externalId,
            ...(incoming.externalSeq === undefined
              ? {}
              : { externalSeq: incoming.externalSeq }),
            ...(incoming.externalVector === undefined
              ? {}
              : { externalVector: incoming.externalVector }),
            ...(incoming.externalVersion === undefined
              ? {}
              : { externalVersion: incoming.externalVersion }),
            ledger: options.ledger,
            localFields,
            ...(incoming.originIdempotencyKey === undefined
              ? {}
              : { originIdempotencyKey: incoming.originIdempotencyKey }),
          });

          outcomes.push(
            Object.freeze({
              entityId: mappedEntityId,
              externalId: incoming.externalId,
              kind: 'entity',
              result: reconciled,
            })
          );

          if (reconciled.kind === 'conflict') {
            conflictSummary.push(
              Object.freeze({
                conflicts: reconciled.conflicts,
                entityId: mappedEntityId,
                externalId: incoming.externalId,
              })
            );
            if (Object.keys(reconciled.inboundPatch).length > 0) {
              options.binding.applyPatch(
                view,
                mappedEntityId,
                reconciled.inboundPatch,
                incoming.externalId
              );
            }
            options.binding.writeState(view, reconciled.state);
          } else if (reconciled.kind === 'applied') {
            options.binding.applyPatch(
              view,
              mappedEntityId,
              reconciled.inboundPatch,
              incoming.externalId
            );
            options.binding.writeState(view, reconciled.state);
          } else if (
            reconciled.kind === 'echo' &&
            reconciled.state !== currentState
          ) {
            options.binding.writeState(view, reconciled.state);
          }
        }

        for (const externalId of deletes) {
          const entityId =
            options.binding.findEntityIdByExternalId?.(view, externalId) ??
            externalId;
          const currentState = options.binding.readState(view, entityId);

          if (!currentState) continue;

          const localFields = options.binding.readEntity(view, entityId) ?? {};
          const delResult = reconcileExternalDelete(currentState, {
            ledger: options.ledger,
            localFields,
            now,
          });

          outcomes.push(
            Object.freeze({
              entityId,
              externalId,
              kind: 'delete',
              result: delResult,
            })
          );

          if (delResult.action === 'delete-local') {
            options.binding.deleteLocal?.(view, entityId);
          } else if (delResult.action === 'detach-local') {
            options.binding.detachLocal?.(view, entityId);
          }

          if (delResult.state !== currentState) {
            options.binding.writeState(view, delResult.state);
          }
        }
      },
      {
        hopDepth,
        origin,
      }
    );

    if (!runResult.ok) {
      const refusalReason =
        runResult.receipt.status === 'refused'
          ? runResult.receipt.reason
          : runResult.receipt.status;

      throw new Error(
        `applyExternalMountInbound refused for room "${options.room}": ${refusalReason}.`
      );
    }

    return Object.freeze({
      conflicts: Object.freeze(conflictSummary),
      ok: true,
      outcomes: Object.freeze(outcomes),
      revision: runResult.revision ?? null,
      version: runResult.version ?? null,
    });
  };

  if (options.adapter.ordering === 'unordered') {
    return serializeUnorderedInbound(
      `${options.room}:${options.adapter.id}`,
      execute
    );
  }

  return execute();
};

/** Options for `deliverExternalMountOutbox`. */
export type DeliverExternalMountOutboxOptions<
  TEditor extends AnyEditor = Editor,
> = Readonly<{
  adapter: ExternalMountAdapter;
  backoff?: OutboxBackoffPolicy;
  binding: ServerExternalMountBinding<TEditor>;
  /** Optional already-claimed intents; when omitted, claims from `server.claimOutbox`. */
  claimed?: readonly ClaimedOutboxIntent[];
  /** Delay in ms before re-checking a coalesced in-flight entity (default `1_000`). */
  coalesceRetryMs?: number;
  consumer: string;
  grant: SyncGrant;
  leaseMs?: number;
  ledger: FieldOwnershipLedger;
  limit?: number;
  now?: number;
  room: string;
}>;

/** Per-intent delivery outcome returned by `deliverExternalMountOutbox`. */
export type ExternalMountDeliveryEntry = Readonly<{
  entityId: string | null;
  followUpNeeded?: boolean;
  outcome:
    | 'acked-delete'
    | 'acked-noop'
    | 'acked-push'
    | 'dead-lettered'
    | 'retried';
  seq: number;
}>;

/** Aggregate result of `deliverExternalMountOutbox`. */
export type DeliverExternalMountOutboxResult = Readonly<{
  entries: readonly ExternalMountDeliveryEntry[];
}>;

const parseMountPayload = (
  payload: unknown
): ExternalMountOutboxPayload | null => {
  if (typeof payload !== 'object' || payload === null) return null;
  const candidate = payload as Record<string, unknown>;

  if (
    typeof candidate.entityId !== 'string' ||
    candidate.entityId.length === 0 ||
    typeof candidate.mountId !== 'string' ||
    candidate.mountId.length === 0
  ) {
    return null;
  }

  return {
    entityId: candidate.entityId,
    mountId: candidate.mountId,
  };
};

/**
 * Delivers entity-key outbox intents for an external mount by re-planning from
 * current authoritative room state (preventing stale-payload overwrites across
 * retries or DLQ replays), persisting single-in-flight push fencing before I/O,
 * and settling outcomes onto `ackOutbox` / `nackOutbox`.
 */
export const deliverExternalMountOutbox = async <
  TEditor extends AnyEditor = Editor,
>(
  server: SyncServer<TEditor>,
  options: DeliverExternalMountOutboxOptions<TEditor>
): Promise<DeliverExternalMountOutboxResult> => {
  const topic = externalMountTopic(options.adapter.id);
  const origin = externalMountOrigin(options.adapter.id);
  const scope = `${options.room}:${options.adapter.id}`;
  const currentNow = () => options.now ?? Date.now();
  const coalesceRetryMs = options.coalesceRetryMs ?? 1000;
  const inFlightTtlMs = options.leaseMs ?? 30_000;

  const claimed =
    options.claimed ??
    (await server.claimOutbox(options.room, {
      consumer: options.consumer,
      ...(options.leaseMs === undefined ? {} : { leaseMs: options.leaseMs }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      now: currentNow(),
      topics: [topic],
    }));

  if (claimed.length === 0) {
    return Object.freeze({ entries: Object.freeze([]) });
  }

  const entries: ExternalMountDeliveryEntry[] = [];

  for (const intent of claimed) {
    const parsed = parseMountPayload(intent.payload);
    const intentHopDepth = Math.min(intent.hopDepth, TRIGGER_MAX_HOP_DEPTH);

    if (!parsed || parsed.mountId !== options.adapter.id) {
      const nackItem: SyncOutboxNackItem = {
        error: 'invalid-mount-outbox-payload',
        kind: 'dead-letter',
        seq: intent.seq,
      };

      await server.nackOutbox(options.room, {
        backoff: options.backoff,
        claimToken: intent.claimToken,
        consumer: options.consumer,
        items: [nackItem],
        now: currentNow(),
      });
      entries.push(
        Object.freeze({
          entityId: parsed?.entityId ?? null,
          outcome: 'dead-lettered',
          seq: intent.seq,
        })
      );
      continue;
    }

    const { entityId } = parsed;

    // Step 1: Plan from CURRENT live state and atomically persist `inFlightPush` before I/O.
    let planResult: ReturnType<typeof planExternalOutbound> | null = null;
    const planNow = currentNow();

    const planRun = await server.run(
      options.room,
      options.grant,
      (view) => {
        const currentState =
          options.binding.readState(view, entityId) ??
          createExternalEntityState({ entityId });
        const localFields = options.binding.readEntity(view, entityId) ?? {};
        const planned = planExternalOutbound(currentState, {
          externalOrigin: origin,
          inFlightTtlMs,
          ledger: options.ledger,
          localFields,
          now: planNow,
          scope,
        });

        planResult = planned;
        if (planned.state !== currentState) {
          options.binding.writeState(view, planned.state);
        }
      },
      {
        hopDepth: intentHopDepth,
        origin,
      }
    );

    if (!planRun.ok || planResult === null) {
      const refusalReason = planRun.ok
        ? 'missing-plan'
        : `plan-refused:${
            planRun.receipt.status === 'refused'
              ? planRun.receipt.reason
              : planRun.receipt.status
          }`;

      await server.nackOutbox(options.room, {
        backoff: options.backoff,
        claimToken: intent.claimToken,
        consumer: options.consumer,
        items: [
          {
            error: refusalReason,
            kind: 'retry',
            seq: intent.seq,
          },
        ],
        now: currentNow(),
      });
      entries.push(
        Object.freeze({
          entityId,
          outcome: 'retried',
          seq: intent.seq,
        })
      );
      continue;
    }

    const planned = planResult as ReturnType<typeof planExternalOutbound>;

    if (planned.kind === 'noop' || planned.kind === 'suppressed') {
      await server.ackOutbox(options.room, {
        claimToken: intent.claimToken,
        consumer: options.consumer,
        now: currentNow(),
        seqs: [intent.seq],
      });
      entries.push(
        Object.freeze({
          entityId,
          outcome: 'acked-noop',
          seq: intent.seq,
        })
      );
      continue;
    }

    if (planned.kind === 'coalesced') {
      await server.nackOutbox(options.room, {
        backoff: options.backoff,
        claimToken: intent.claimToken,
        consumer: options.consumer,
        items: [
          {
            countAttempt: false,
            error: 'in-flight-coalesced',
            kind: 'retry',
            retryAfterMs: coalesceRetryMs,
            seq: intent.seq,
          },
        ],
        now: currentNow(),
      });
      entries.push(
        Object.freeze({
          entityId,
          outcome: 'retried',
          seq: intent.seq,
        })
      );
      continue;
    }

    if (planned.kind === 'delete') {
      if (!options.adapter.deleteExternal) {
        await server.ackOutbox(options.room, {
          claimToken: intent.claimToken,
          consumer: options.consumer,
          now: currentNow(),
          seqs: [intent.seq],
        });
        entries.push(
          Object.freeze({
            entityId,
            outcome: 'acked-noop',
            seq: intent.seq,
          })
        );
        continue;
      }

      let delOutcome: Awaited<
        ReturnType<NonNullable<ExternalMountAdapter['deleteExternal']>>
      >;

      try {
        delOutcome = await options.adapter.deleteExternal({
          entityId,
          expectedExternalVersion: planned.expectedExternalVersion,
          externalId: planned.externalId,
          idempotencyKey: planned.idempotencyKey,
        });
      } catch (error) {
        delOutcome = {
          error: error instanceof Error ? error.message : String(error),
          ok: false,
        };
      }

      if (delOutcome.ok) {
        const delSettleRun = await server.run(
          options.room,
          options.grant,
          (view) => {
            const currentState = options.binding.readState(view, entityId);

            if (!currentState) return;
            options.binding.writeState(
              view,
              Object.freeze({
                ...currentState,
                externalDeleteAcked: true,
                pendingDeleteKey: null,
                revision: currentState.revision + 1,
              })
            );
          },
          { hopDepth: intentHopDepth, origin }
        );

        if (!delSettleRun.ok) {
          const reason =
            delSettleRun.receipt.status === 'refused'
              ? delSettleRun.receipt.reason
              : delSettleRun.receipt.status;
          const nack = await server.nackOutbox(options.room, {
            backoff: options.backoff,
            claimToken: intent.claimToken,
            consumer: options.consumer,
            items: [
              {
                error: `delete-settle-refused:${reason}`,
                kind: 'retry',
                seq: intent.seq,
              },
            ],
            now: currentNow(),
          });
          const entry = nack.entries[0];

          entries.push(
            Object.freeze({
              entityId,
              outcome:
                entry?.outcome === 'dead-lettered'
                  ? 'dead-lettered'
                  : 'retried',
              seq: intent.seq,
            })
          );
          continue;
        }

        await server.ackOutbox(options.room, {
          claimToken: intent.claimToken,
          consumer: options.consumer,
          now: currentNow(),
          seqs: [intent.seq],
        });
        entries.push(
          Object.freeze({
            entityId,
            outcome: 'acked-delete',
            seq: intent.seq,
          })
        );
      } else {
        const nack = await server.nackOutbox(options.room, {
          backoff: options.backoff,
          claimToken: intent.claimToken,
          consumer: options.consumer,
          items: [
            delOutcome.fatal
              ? {
                  error: delOutcome.error,
                  kind: 'dead-letter',
                  seq: intent.seq,
                }
              : {
                  countAttempt: !delOutcome.rateLimited,
                  error: delOutcome.error,
                  kind: 'retry',
                  ...(delOutcome.retryAfterMs === undefined
                    ? {}
                    : { retryAfterMs: delOutcome.retryAfterMs }),
                  seq: intent.seq,
                },
          ],
          now: currentNow(),
        });
        const entry = nack.entries[0];

        entries.push(
          Object.freeze({
            entityId,
            outcome:
              entry?.outcome === 'dead-lettered' ? 'dead-lettered' : 'retried',
            seq: intent.seq,
          })
        );
      }
      continue;
    }

    // Step 2: Execute external push I/O.
    if (!options.adapter.push) {
      await server.run(
        options.room,
        options.grant,
        (view) => {
          const currentState = options.binding.readState(view, entityId);

          if (!currentState) return;
          const failed = failExternalPush(currentState, {
            idempotencyKey: planned.request.idempotencyKey,
          });

          if (failed.cleared) {
            options.binding.writeState(view, failed.state);
          }
        },
        { hopDepth: intentHopDepth, origin }
      );
      await server.nackOutbox(options.room, {
        backoff: options.backoff,
        claimToken: intent.claimToken,
        consumer: options.consumer,
        items: [
          {
            error: 'adapter-read-only',
            kind: 'dead-letter',
            seq: intent.seq,
          },
        ],
        now: currentNow(),
      });
      entries.push(
        Object.freeze({
          entityId,
          outcome: 'dead-lettered',
          seq: intent.seq,
        })
      );
      continue;
    }

    let pushResult: Awaited<
      ReturnType<NonNullable<ExternalMountAdapter['push']>>
    >;

    try {
      pushResult = await options.adapter.push(planned.request);
    } catch (error) {
      pushResult = {
        error: error instanceof Error ? error.message : String(error),
        ok: false,
      };
    }

    // Step 3: Atomically settle push ack/fail in document state, then ack/nack outbox.
    if (pushResult.ok) {
      let followUpNeeded = false;

      const ackRun = await server.run(
        options.room,
        options.grant,
        (view) => {
          const currentState = options.binding.readState(view, entityId);

          if (!currentState) return;
          const currentLocal = options.binding.readEntity(view, entityId) ?? {};
          const acked = ackExternalPush(currentState, {
            ...(pushResult.serverFields === undefined
              ? {}
              : { canonicalFields: pushResult.serverFields }),
            ...(pushResult.externalId === undefined
              ? {}
              : { externalId: pushResult.externalId }),
            ...(pushResult.externalSeq === undefined
              ? {}
              : { externalSeq: pushResult.externalSeq }),
            ...(pushResult.externalVector === undefined
              ? {}
              : { externalVector: pushResult.externalVector }),
            ...(pushResult.externalVersion === undefined
              ? {}
              : { externalVersion: pushResult.externalVersion }),
            idempotencyKey: planned.request.idempotencyKey,
            ledger: options.ledger,
            localFields: currentLocal,
          });

          followUpNeeded = acked.hasRemainingDirtyFields;
          if (acked.applied) {
            if (Object.keys(acked.serverPatch).length > 0) {
              options.binding.applyPatch(
                view,
                entityId,
                acked.serverPatch,
                acked.state.externalId ?? entityId
              );
            }
            options.binding.writeState(view, acked.state);
          }
        },
        { hopDepth: intentHopDepth, origin }
      );

      if (!ackRun.ok) {
        const reason =
          ackRun.receipt.status === 'refused'
            ? ackRun.receipt.reason
            : ackRun.receipt.status;
        const nack = await server.nackOutbox(options.room, {
          backoff: options.backoff,
          claimToken: intent.claimToken,
          consumer: options.consumer,
          items: [
            {
              error: `ack-settle-refused:${reason}`,
              kind: 'retry',
              seq: intent.seq,
            },
          ],
          now: currentNow(),
        });
        const entry = nack.entries[0];

        entries.push(
          Object.freeze({
            entityId,
            outcome:
              entry?.outcome === 'dead-lettered' ? 'dead-lettered' : 'retried',
            seq: intent.seq,
          })
        );
        continue;
      }

      await server.ackOutbox(options.room, {
        claimToken: intent.claimToken,
        consumer: options.consumer,
        now: currentNow(),
        seqs: [intent.seq],
      });
      entries.push(
        Object.freeze({
          entityId,
          ...(followUpNeeded ? { followUpNeeded: true } : {}),
          outcome: 'acked-push',
          seq: intent.seq,
        })
      );
    } else {
      await server.run(
        options.room,
        options.grant,
        (view) => {
          const currentState = options.binding.readState(view, entityId);

          if (!currentState) return;
          const failed = failExternalPush(currentState, {
            idempotencyKey: planned.request.idempotencyKey,
          });

          if (failed.cleared) {
            options.binding.writeState(view, failed.state);
          }
        },
        { hopDepth: intentHopDepth, origin }
      );

      const nack = await server.nackOutbox(options.room, {
        backoff: options.backoff,
        claimToken: intent.claimToken,
        consumer: options.consumer,
        items: [
          pushResult.fatal
            ? { error: pushResult.error, kind: 'dead-letter', seq: intent.seq }
            : {
                countAttempt: !pushResult.rateLimited,
                error: pushResult.error,
                kind: 'retry',
                ...(pushResult.retryAfterMs === undefined
                  ? {}
                  : { retryAfterMs: pushResult.retryAfterMs }),
                seq: intent.seq,
              },
        ],
        now: currentNow(),
      });
      const entry = nack.entries[0];

      entries.push(
        Object.freeze({
          entityId,
          outcome:
            entry?.outcome === 'dead-lettered' ? 'dead-lettered' : 'retried',
          seq: intent.seq,
        })
      );
    }
  }

  return Object.freeze({ entries: Object.freeze(entries) });
};
