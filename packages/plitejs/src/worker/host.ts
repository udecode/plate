import type {
  DocumentChange,
  DocumentChangeJson,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { registerEditorTransactionGuard } from '../core/record-commit-enforcement';
import {
  createSelectionBookmark,
  resolveSelectionBookmark,
} from '../core/selection-bookmark';
import {
  computeFullSchemaWireFingerprint,
  SYNC_RULES,
} from '../core/sync-wire-schema';
import type { DecorationSource } from '../interfaces/decoration';
import type { Editor } from '../interfaces/editor';
import type { EditorSelection } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { systemClock, uuidForClock } from '../sync/wire/clock';
import { documentOf, sameDocument } from '../sync/wire/protocol';
import {
  diffSessionRecordSnapshots,
  digestOfDocument,
  extractSessionRecordSnapshot,
  type HistoryStep,
  mapBookmarkForward,
  setSelectionOnOwner,
} from './converge';
import { createHostDecorationSourceDriver } from './decorations';
import {
  advanceOwnerDecorationsToRevision,
  applyOwnerPatchToMap,
  compactDecorationOwnersBeforeEviction,
  type DecorationOwnerMap,
  type DecorationStep,
  mapRemoteDecorationThroughSteps,
  mergeDecorationPatches,
} from './decorations-map';
import {
  type ActiveSubmitContext,
  type ConnectedClient,
  handleHostClientMessage,
  type HostHandlerRuntime,
  type OutboundEnvelope,
} from './host-handlers';
import { bindRemoteEditorPort, type BoundRemotePort } from './port';
import {
  DEFAULT_MAX_DECORATIONS_PER_OWNER,
  DEFAULT_MAX_MESSAGE_BYTES,
  resolveLimitInt,
  WORKER_PROTOCOL_CHANNEL,
  WORKER_PROTOCOL_VERSION,
} from './protocol';
import {
  type ConnectRemoteClientOptions,
  type CreateRemoteEditorHostOptions,
  type RemoteDecoration,
  type RemoteDecorationPatch,
  type RemoteDecorationPatchInput,
  type RemoteEditorConnection,
  RemoteEditorError,
  type RemoteEditorHandlerMap,
  type RemoteEditorHost,
  type RemoteEditorPort,
  type RemoteSelectionEvent,
  type RemoteSelectionPayload,
  type RemoteSelectionSnapshot,
  type RemoteSessionRecordOp,
  type RemoteSessionRecordSnapshot,
  type WorkerHostFrame,
} from './types';

const DEFAULT_MAX_CLIENTS = 64;
const DEFAULT_MAX_HISTORY_ENTRIES = 256;
const ACK_DIGEST_INTERVAL = 16;

/**
 * Create an authoritative worker-side `RemoteEditorHost` over a headless `Editor`.
 *
 * Accepts 1..N `RemoteEditorPort` connections (dedicated Web Worker `self`,
 * `SharedWorker` `onconnect` ports, `MessageChannel`, Node `worker_threads`,
 * or `createJsonMessagePort`), rebases stale optimistic client submissions
 * through a bounded document history ring, broadcasts canonical `DocumentChange`
 * and `#1` record deltas from one post-publish guard thunk, streams ack-coalesced
 * `#5` decoration patches, mirrors `#23` selections, and serves causal RPCs.
 */
export const createRemoteEditorHost = <
  TEditor extends Editor<any, any> = Editor,
  THandlers extends RemoteEditorHandlerMap<TEditor> =
    RemoteEditorHandlerMap<TEditor>,
>(
  options: CreateRemoteEditorHostOptions<TEditor, THandlers>
): RemoteEditorHost<TEditor, THandlers> => {
  const { editor } = options;
  const ownerEditor = getEditorRuntimeOwner(editor);
  const hostId = options.hostId ?? `host:${uuidForClock(systemClock)}`;
  const hostInstanceId = `inst:${uuidForClock(systemClock)}`;
  const strictSchema = options.strictSchema ?? true;
  const syncSelectionToHost = options.syncSelectionToHost ?? 'single-client';
  const syncSessionRecords = options.syncSessionRecords ?? false;
  const maxClients = resolveLimitInt(
    options.limits?.maxClients,
    DEFAULT_MAX_CLIENTS,
    'maxClients'
  );
  const maxDecorationsPerOwner = resolveLimitInt(
    options.limits?.maxDecorationsPerOwner,
    DEFAULT_MAX_DECORATIONS_PER_OWNER,
    'maxDecorationsPerOwner'
  );
  const maxHistoryEntries = resolveLimitInt(
    options.limits?.maxHistoryEntries,
    DEFAULT_MAX_HISTORY_ENTRIES,
    'maxHistoryEntries',
    0
  );
  const maxMessageBytes = resolveLimitInt(
    options.limits?.maxMessageBytes,
    DEFAULT_MAX_MESSAGE_BYTES,
    'maxMessageBytes'
  );
  const handlers = (options.handlers ?? {}) as RemoteEditorHandlerMap<TEditor>;
  const schemaFingerprint = computeFullSchemaWireFingerprint(
    ownerEditor,
    SYNC_RULES
  );

  let closed = false;
  let revision = 0;
  let nextConnectionGen = 0;
  let activeSubmit: ActiveSubmitContext | null = null;
  let flushingOutbound = false;
  let lastSessionSnapshot: RemoteSessionRecordSnapshot = syncSessionRecords
    ? extractSessionRecordSnapshot(ownerEditor)
    : {};

  const historyRing: HistoryStep[] = [];
  const clients = new Map<string, ConnectedClient>();
  const outboundQueue: OutboundEnvelope[] = [];
  const decorationOwners = new Map<string, DecorationOwnerMap>();
  const sourceDrivers = new Set<
    Readonly<{ dispose: () => void; refreshAll: () => void }>
  >();
  const selectionListeners = new Set<(event: RemoteSelectionEvent) => void>();

  const emitError = (error: RemoteEditorError) => {
    try {
      options.onError?.(error);
    } catch {
      // Never let error observer throw inside host publication/transport loop.
    }
  };

  const emitSelectionEvent = (event: RemoteSelectionEvent) => {
    for (const listener of [...selectionListeners]) {
      try {
        listener(event);
      } catch (error) {
        emitError(
          new RemoteEditorError(
            'handler-error',
            error instanceof Error
              ? error.message
              : 'Selection listener failed.'
          )
        );
      }
    }
  };

  const safeSend = (
    client: ConnectedClient,
    frame: WorkerHostFrame
  ): boolean => {
    if (client.disconnected || closed) return false;

    try {
      return client.bound.post(frame);
    } catch (error) {
      emitError(
        new RemoteEditorError(
          'port-error',
          error instanceof Error ? error.message : 'Failed to post host frame.'
        )
      );

      return false;
    }
  };

  const flushOutboundQueue = () => {
    if (flushingOutbound) return;
    flushingOutbound = true;
    try {
      while (outboundQueue.length > 0) {
        if (closed) break;
        const next = outboundQueue.shift();

        if (!next) break;
        safeSend(next.client, next.frame);
      }
    } finally {
      flushingOutbound = false;
    }
  };

  const enqueueOutbound = (client: ConnectedClient, frame: WorkerHostFrame) => {
    if (client.disconnected || closed) return;
    outboundQueue.push({ client, frame });
  };

  const sendSerialized = (client: ConnectedClient, frame: WorkerHostFrame) => {
    enqueueOutbound(client, frame);
    flushOutboundQueue();
  };

  const buildDecorationStepsFromIndex = (
    startIndex: number
  ): DecorationStep[] => {
    const currentDoc = documentOf(ownerEditor.read.value());
    const result: DecorationStep[] = [];

    for (let i = startIndex; i < historyRing.length; i += 1) {
      const step = getDefined(historyRing[i]);
      const nextStep = historyRing[i + 1];

      result.push({
        afterDoc: nextStep ? nextStep.baseDoc : currentDoc,
        baseDoc: step.baseDoc,
        change: step.change,
        revision: step.revision,
      });
    }

    return result;
  };

  const getDecorationForwardStepsSince = (
    fromRev: number
  ): readonly DecorationStep[] | null => {
    if (fromRev === revision) return [];
    if (fromRev > revision || historyRing.length === 0) return null;
    const firstRev = getDefined(historyRing[0]).revision;

    if (fromRev + 1 < firstRev) return null;

    return buildDecorationStepsFromIndex(fromRev + 1 - firstRev);
  };

  const materializeOwnerReplacePatch = (
    owner: string,
    stepsCache: Map<number, readonly DecorationStep[] | null>
  ): RemoteDecorationPatch => {
    const ownerItems = decorationOwners.get(owner);
    const decorations = ownerItems
      ? [
          ...advanceOwnerDecorationsToRevision(
            ownerItems,
            revision,
            getDecorationForwardStepsSince,
            stepsCache
          ).values(),
        ]
      : [];

    if (ownerItems && ownerItems.size === 0) {
      decorationOwners.delete(owner);
    }

    return {
      decorations,
      mode: 'replace',
      owner,
      revision,
    };
  };

  const flushClientDecorations = (client: ConnectedClient) => {
    if (
      client.disconnected ||
      !client.welcomed ||
      client.decInFlightSeq !== null ||
      client.decPending.size === 0
    ) {
      return;
    }

    const pendingEntries = [...client.decPending.entries()];

    client.decPending.clear();

    const patches: RemoteDecorationPatch[] = [];
    const stepsCache = new Map<number, readonly DecorationStep[] | null>();

    for (const [owner, entry] of pendingEntries) {
      if (entry !== 'dirty' && entry.revision === revision) {
        patches.push(entry);
        continue;
      }

      if (
        entry !== 'dirty' &&
        entry.mode === 'patch' &&
        entry.revision !== undefined
      ) {
        let steps = stepsCache.get(entry.revision);

        if (steps === undefined && !stepsCache.has(entry.revision)) {
          steps = getDecorationForwardStepsSince(entry.revision);
          stepsCache.set(entry.revision, steps);
        }

        if (steps) {
          const nextUpsert: RemoteDecoration[] = [];
          const nextRemoveKeys = new Set<string>(entry.removeKeys);

          for (const dec of entry.upsert) {
            const mapped = mapRemoteDecorationThroughSteps(dec, steps);

            if (mapped) {
              nextUpsert.push(mapped);
            } else {
              nextRemoveKeys.add(dec.key);
            }
          }

          if (nextUpsert.length > 0 || nextRemoveKeys.size > 0) {
            patches.push({
              mode: 'patch',
              owner,
              removeKeys: [...nextRemoveKeys],
              revision,
              upsert: nextUpsert,
            });
          }
          continue;
        }
      }

      patches.push(materializeOwnerReplacePatch(owner, stepsCache));
    }

    if (patches.length === 0) return;

    const seq = client.decNextSeq;

    client.decNextSeq += 1;
    client.decInFlightSeq = seq;

    enqueueOutbound(client, {
      channel: WORKER_PROTOCOL_CHANNEL,
      patches,
      revision,
      seq,
      type: 'decorations',
      version: WORKER_PROTOCOL_VERSION,
    });
    flushOutboundQueue();
  };

  const queueDecorationPatchForAll = (patch: RemoteDecorationPatch) => {
    for (const client of clients.values()) {
      if (client.disconnected || !client.welcomed) continue;
      const existing = client.decPending.get(patch.owner);

      if (!existing || patch.mode === 'replace') {
        client.decPending.set(patch.owner, patch);
      } else if (existing !== 'dirty') {
        const combined = mergeDecorationPatches(existing, patch);

        client.decPending.set(patch.owner, combined ?? 'dirty');
      }
      flushClientDecorations(client);
    }
  };

  const setDecorations = (
    owner: string,
    patchInput: RemoteDecorationPatchInput
  ) => {
    if (closed) return;
    if (typeof owner !== 'string' || owner.length === 0) {
      throw new RemoteEditorError(
        'invalid-argument',
        'Decoration owner must be a non-empty string.'
      );
    }

    let ownerItems = decorationOwners.get(owner);

    if (!ownerItems) {
      ownerItems = new Map();
      decorationOwners.set(owner, ownerItems);
    }

    // Advance stored items to current revision for BOTH replace and patch
    // modes so jsonEqual compares coordinates in the same revision and dead
    // items never inflate maxDecorationsPerOwner.
    const flatMap = advanceOwnerDecorationsToRevision(
      ownerItems,
      revision,
      getDecorationForwardStepsSince
    );

    let wirePatch: RemoteDecorationPatch | null;

    try {
      wirePatch = applyOwnerPatchToMap(
        owner,
        flatMap,
        patchInput,
        maxDecorationsPerOwner,
        revision
      );
    } catch (error) {
      if (ownerItems.size === 0) {
        decorationOwners.delete(owner);
      }
      throw new RemoteEditorError(
        'limit-exceeded',
        error instanceof Error ? error.message : 'Decoration limit exceeded.'
      );
    }

    if (wirePatch) {
      ownerItems.clear();
      for (const [key, dec] of flatMap) {
        ownerItems.set(key, { dec, revision });
      }
    }

    if (ownerItems.size === 0) {
      decorationOwners.delete(owner);
    }

    if (wirePatch) {
      queueDecorationPatchForAll(wirePatch);
    }
  };

  const registerDecorationSource = (
    source: DecorationSource<TEditor>
  ): (() => void) => {
    if (closed) return () => {};

    const driver = createHostDecorationSourceDriver({
      editor,
      onUpdate: (owner, decorations) => {
        if (closed) return;
        setDecorations(owner, { decorations, mode: 'replace' });
      },
      source,
    });

    sourceDrivers.add(driver);

    return () => {
      if (!sourceDrivers.has(driver)) return;
      sourceDrivers.delete(driver);
      driver.dispose();
      if (!closed) {
        setDecorations(source.id, { decorations: [], mode: 'replace' });
      }
    };
  };

  const getHistorySince = (
    fromRevision: number
  ): readonly HistoryStep[] | null => {
    if (fromRevision === revision) return [];
    if (fromRevision > revision) return null;
    if (historyRing.length === 0) return null;

    const firstRev = getDefined(historyRing[0]).revision;

    if (fromRevision + 1 < firstRev) return null;

    const startIndex = fromRevision + 1 - firstRev;

    return historyRing.slice(startIndex);
  };

  const compactHostDecorationsBeforeEviction = (dropCount: number) => {
    if (decorationOwners.size === 0 || historyRing.length === 0) {
      return;
    }

    const targetRev =
      dropCount < historyRing.length
        ? getDefined(historyRing[dropCount]).revision - 1
        : revision;
    let needsCompaction = false;

    for (const ownerItems of decorationOwners.values()) {
      for (const item of ownerItems.values()) {
        if (item.revision < targetRev) {
          needsCompaction = true;
          break;
        }
      }
      if (needsCompaction) break;
    }

    if (!needsCompaction) return;

    compactDecorationOwnersBeforeEviction(
      decorationOwners,
      buildDecorationStepsFromIndex(0),
      dropCount,
      revision
    );
  };

  const appendHistory = (baseDoc: JsonEditorValue, change: DocumentChange) => {
    revision += 1;
    historyRing.push({
      baseDoc: documentOf(baseDoc),
      change,
      revision,
    });
    if (historyRing.length > maxHistoryEntries) {
      const dropCount = historyRing.length - maxHistoryEntries;

      compactHostDecorationsBeforeEviction(dropCount);
      historyRing.splice(0, dropCount);
    }
  };

  const shouldMirrorSelectionToHost = (): boolean => {
    if (syncSelectionToHost === true) return true;
    if (syncSelectionToHost === 'single-client') {
      return clients.size === 1;
    }

    return false;
  };

  const applyClientSelectionToHostEditor = (
    client: ConnectedClient,
    payload: RemoteSelectionPayload,
    fromRevision: number
  ) => {
    if (client.readOnly || !shouldMirrorSelectionToHost()) return;

    let resolved: EditorSelection | null = null;

    if (payload.selection === null) {
      resolved = null;
    } else if (fromRevision === revision) {
      resolved = payload.selection;
    } else if (payload.bookmark) {
      const steps = getHistorySince(fromRevision);

      if (steps) {
        const mapped = mapBookmarkForward(payload.bookmark, steps);

        if (mapped) {
          resolved = resolveSelectionBookmark(ownerEditor, mapped);
        }
      }
    }

    try {
      setSelectionOnOwner(ownerEditor, resolved, { tags: ['history-skip'] });
    } catch {
      // Ignore selection that cannot be resolved on current host state.
    }
  };

  const setClientSelection = (
    clientId: string,
    selection: EditorSelection | null
  ) => {
    const client = clients.get(clientId);

    if (!client || client.disconnected || !client.welcomed) return;

    const bookmark = selection
      ? createSelectionBookmark(ownerEditor, selection)
      : null;

    client.selection = {
      bookmark,
      clientId,
      revision,
      selection: selection ? cloneValue(selection) : null,
    };

    sendSerialized(client, {
      bookmark,
      channel: WORKER_PROTOCOL_CHANNEL,
      revision,
      selection: selection ? cloneValue(selection) : null,
      type: 'selection',
      version: WORKER_PROTOCOL_VERSION,
    });
  };

  // Single publication point: guard stages preflight metadata and returns a
  // post-publish thunk that advances revision/historyRing and emits ack/delta
  // strictly before notifyListeners (e.g. #29 calc follow-up commits).
  const releaseGuard = registerEditorTransactionGuard(
    ownerEditor,
    ({ after, before, change }) => {
      if (closed) return undefined;

      const submitCtx = activeSubmit;
      let changeJson: DocumentChangeJson | undefined;

      if (!change.empty) {
        changeJson = change.toJSON();
      }

      return () => {
        if (closed) return;

        let sessionOps: readonly RemoteSessionRecordOp[] | undefined;

        if (syncSessionRecords) {
          const nextSessionSnapshot = extractSessionRecordSnapshot(ownerEditor);
          const diff = diffSessionRecordSnapshots(
            lastSessionSnapshot,
            nextSessionSnapshot
          );

          lastSessionSnapshot = nextSessionSnapshot;
          if (diff.length > 0) {
            sessionOps = diff;
          }
        }

        const hasDocChange = !change.empty && changeJson !== undefined;
        const hasSessionChange =
          sessionOps !== undefined && sessionOps.length > 0;

        if (!hasDocChange && !hasSessionChange) {
          // Pure selection change on host editor: do not advance document revision.
          return;
        }

        if (hasDocChange) {
          appendHistory(before, change);
        }

        const publishedRev = revision;

        if (submitCtx && hasDocChange) {
          submitCtx.published = true;
          submitCtx.publishedRevision = publishedRev;
          if (activeSubmit === submitCtx) {
            activeSubmit = null;
          }
          const submittingClient = clients.get(submitCtx.clientId);
          const rewritten =
            submitCtx.rebased || !sameDocument(after, submitCtx.expectedAfter);
          const shouldIncludeDigest =
            rewritten || submitCtx.txSeq % ACK_DIGEST_INTERVAL === 0;
          const digest = shouldIncludeDigest
            ? digestOfDocument(after)
            : undefined;

          if (submittingClient && !submittingClient.disconnected) {
            submittingClient.lastSettledTxSeq = Math.max(
              submittingClient.lastSettledTxSeq,
              submitCtx.txSeq
            );
            enqueueOutbound(submittingClient, {
              ...(rewritten ? { appliedChange: changeJson } : {}),
              channel: WORKER_PROTOCOL_CHANNEL,
              ...(digest === undefined ? {} : { digest }),
              revision: publishedRev,
              rewritten,
              ...(hasSessionChange ? { sessionRecords: sessionOps } : {}),
              txSeq: submitCtx.txSeq,
              type: 'ack',
              version: WORKER_PROTOCOL_VERSION,
            });
          }

          for (const peer of clients.values()) {
            if (
              peer.disconnected ||
              !peer.welcomed ||
              peer.clientId === submitCtx.clientId
            ) {
              continue;
            }
            enqueueOutbound(peer, {
              change: changeJson,
              channel: WORKER_PROTOCOL_CHANNEL,
              revision: publishedRev,
              ...(hasSessionChange ? { sessionRecords: sessionOps } : {}),
              type: 'delta',
              version: WORKER_PROTOCOL_VERSION,
            });
          }
        } else {
          // Host-originated commit (calc, sync, plugin, RPC, or session-only update).
          for (const client of clients.values()) {
            if (client.disconnected || !client.welcomed) continue;
            enqueueOutbound(client, {
              ...(hasDocChange ? { change: changeJson } : {}),
              channel: WORKER_PROTOCOL_CHANNEL,
              revision: publishedRev,
              ...(hasSessionChange ? { sessionRecords: sessionOps } : {}),
              type: 'delta',
              version: WORKER_PROTOCOL_VERSION,
            });
          }
        }

        // Flush serialized outbound frames before any synchronous bridge
        // callback can trigger a nested commit.
        flushOutboundQueue();

        // Refresh reactive host DecorationSources on document mutations so
        // incremental patches stream right behind the commit delta.
        if (hasDocChange && sourceDrivers.size > 0) {
          for (const driver of [...sourceDrivers]) {
            try {
              driver.refreshAll();
            } catch (error) {
              emitError(
                new RemoteEditorError(
                  'handler-error',
                  error instanceof Error
                    ? error.message
                    : 'Decoration source refresh failed.'
                )
              );
            }
          }
        }
      };
    }
  );

  // Mount initial DecorationSources after guard registration; unwind cleanly if any source throws.
  if (options.decorations) {
    try {
      for (const source of options.decorations) {
        registerDecorationSource(source);
      }
    } catch (error) {
      closed = true;
      releaseGuard();
      for (const driver of [...sourceDrivers]) {
        driver.dispose();
      }
      sourceDrivers.clear();
      throw error;
    }
  }

  const disconnectClient = (client: ConnectedClient) => {
    if (client.disconnected) return;
    client.disconnected = true;
    client.bound.detach();
    clients.delete(client.clientId);

    if (client.selection !== null) {
      client.selection = null;
      emitSelectionEvent({ clientId: client.clientId, selection: null });
    }

    try {
      options.onClientDisconnect?.(client.clientId);
    } catch {
      // Never propagate disconnect callback errors.
    }
  };

  const handlerRuntime: HostHandlerRuntime<TEditor> = {
    applyClientSelectionToHostEditor,
    clients,
    decorationOwners,
    disconnectClient,
    editor,
    emitError,
    emitSelectionEvent,
    flushClientDecorations,
    getActiveSubmit: () => activeSubmit,
    getDecorationForwardStepsSince,
    getHistorySince,
    getRevision: () => revision,
    handlers,
    hostId,
    hostInstanceId,
    isClosed: () => closed,
    maxMessageBytes,
    onClientConnect: options.onClientConnect,
    ownerEditor,
    safeSend,
    schemaFingerprint,
    sendSerialized,
    setActiveSubmit: (ctx) => {
      activeSubmit = ctx;
    },
    setClientSelection,
    strictSchema,
    syncSessionRecords,
  };

  const connect = (
    port: RemoteEditorPort,
    connectOptions: ConnectRemoteClientOptions = {}
  ): RemoteEditorConnection => {
    if (closed) {
      throw new RemoteEditorError('closed', 'RemoteEditorHost is closed.');
    }
    if (clients.size >= maxClients) {
      throw new RemoteEditorError(
        'limit-exceeded',
        `RemoteEditorHost reached maxClients (${maxClients}).`
      );
    }

    const assignedId =
      connectOptions.clientId ?? `client:${uuidForClock(systemClock)}`;

    if (clients.has(assignedId)) {
      throw new RemoteEditorError(
        'invalid-argument',
        `Client "${assignedId}" is already connected.`
      );
    }

    nextConnectionGen += 1;
    const connectionGen = nextConnectionGen;
    const client: ConnectedClient = {
      bound: null as unknown as BoundRemotePort,
      clientId: assignedId,
      connectionGen,
      decInFlightSeq: null,
      decNextSeq: 1,
      decPending: new Map(),
      disconnected: false,
      lastSettledTxSeq: 0,
      readOnly: connectOptions.readOnly ?? false,
      selection: null,
      welcomed: false,
    };

    client.bound = bindRemoteEditorPort(port, {
      onClose: () => {
        disconnectClient(client);
      },
      onError: (error) => {
        emitError(error);
        disconnectClient(client);
      },
      onMessage: (data) => {
        handleHostClientMessage(handlerRuntime, client, connectOptions, data);
      },
      onMessageError: () => {
        emitError(
          new RemoteEditorError(
            'protocol-error',
            `Malformed message received from client "${client.clientId}".`
          )
        );
        disconnectClient(client);
      },
    });

    clients.set(client.clientId, client);

    // Emit host-ready beacon so late-attaching clients/bridges immediately send hello.
    safeSend(client, {
      channel: WORKER_PROTOCOL_CHANNEL,
      connectionGen,
      hostId,
      hostInstanceId,
      type: 'host-ready',
      version: WORKER_PROTOCOL_VERSION,
    });

    return {
      get clientId() {
        return client.clientId;
      },
      disconnect: () => disconnectClient(client),
    };
  };

  if (options.port) {
    connect(options.port);
  }

  return {
    close() {
      if (closed) return;
      // Notify connected peers before flipping closed so clients immediately
      // fail pending flush()/resync()/call() promises rather than hanging.
      for (const client of [...clients.values()]) {
        safeSend(client, {
          channel: WORKER_PROTOCOL_CHANNEL,
          code: 'closed',
          fatal: true,
          message: 'RemoteEditorHost was closed.',
          type: 'error',
          version: WORKER_PROTOCOL_VERSION,
        });
      }
      closed = true;
      outboundQueue.length = 0;
      releaseGuard();
      for (const driver of [...sourceDrivers]) {
        driver.dispose();
      }
      sourceDrivers.clear();
      for (const client of [...clients.values()]) {
        disconnectClient(client);
      }
      clients.clear();
      decorationOwners.clear();
      selectionListeners.clear();
      historyRing.length = 0;
    },
    connect,
    getClientSelection(clientId) {
      return clients.get(clientId)?.selection ?? null;
    },
    get id() {
      return hostId;
    },
    listClientSelections() {
      const map = new Map<string, RemoteSelectionSnapshot>();

      for (const [id, client] of clients) {
        if (client.selection !== null) {
          map.set(id, client.selection);
        }
      }

      return map;
    },
    registerDecorationSource,
    get revision() {
      return revision;
    },
    setClientSelection,
    setDecorations,
    subscribeSelections(listener) {
      selectionListeners.add(listener);

      return () => {
        selectionListeners.delete(listener);
      };
    },
  };
};
