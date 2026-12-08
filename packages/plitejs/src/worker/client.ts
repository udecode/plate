import {
  DocumentChange,
  type DocumentChangeJson,
  documentChangeBetween,
} from '../core/change/document-change';
import type { JsonEditorValue } from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { registerEditorTransactionGuard } from '../core/public-state';
import { createElementIdMint } from '../core/reserved-element-id';
import {
  computeEditorWireSchemaFingerprint,
  SYNC_RULES,
} from '../core/schema-wire-fingerprint';
import { createSelectionBookmark } from '../core/selection-bookmark';
import {
  isOwnerComposing,
  subscribeOwnerComposition,
} from '../core/view-state';
import type { Editor } from '../interfaces/editor';
import { systemClock, uuidForClock } from '../sync/wire/clock';
import { documentOf, sameDocument, setValuedIn } from '../sync/wire/protocol';
import { drainHeldCompositionFrames, processHostFrame } from './client-frames';
import {
  enqueueLocalChange,
  requestResync,
  sendSelectionMirror,
} from './client-queue';
import {
  type ClientRuntimeState,
  DEFAULT_MAX_DECORATIONS_PER_OWNER,
  DEFAULT_MAX_HELD_COMPOSITION_BYTES,
  DEFAULT_MAX_HELD_COMPOSITION_EVENTS,
  DEFAULT_MAX_PENDING_BYTES,
  DEFAULT_MAX_PENDING_CHANGES,
  DEFAULT_REQUEST_TIMEOUT_MS,
  emitError,
  getCurrentLocalDoc,
  getForwardStepsSince,
  type HandshakeWaiter,
  hasPendingAtOrBefore,
  isCompositionHolding,
  MAX_HELLO_RETRIES,
  notifyDecorations,
  notifySnapshot,
  pendingBytesTotal,
  pendingCountTotal,
  type PrefixWaiter,
  safePost,
  suppressCapture,
} from './client-state';
import {
  digestOfDocument,
  setSelectionOnOwner,
  snapshotToEditorDocumentValue,
} from './converge';
import { createClientDecorationSource } from './decorations';
import { bindRemoteEditorPort, type BoundRemotePort } from './port';
import {
  DEFAULT_MAX_MESSAGE_BYTES,
  isWorkerChannelMessage,
  parseHostFrame,
  WORKER_PROTOCOL_CHANNEL,
  WORKER_PROTOCOL_VERSION,
} from './protocol';
import {
  type CreateRemoteEditorClientOptions,
  type RemoteCallArgs,
  type RemoteDecoration,
  type RemoteEditorClient,
  type RemoteEditorClientSnapshot,
  RemoteEditorError,
  type RemoteEditorMethodShapes,
  type RemoteSelectionPayload,
  type RemoteSubmitOptions,
  type RemoteSubmitResult,
} from './types';

/**
 * Create a UI-thread or headless `RemoteEditorClient` connected to a
 * `RemoteEditorHost` over any `RemoteEditorPort`.
 *
 * When `editor` is provided, local keystrokes commit immediately with 0 ms UI
 * latency, stream canonical V4 deltas via a single-in-flight + queued-tail
 * optimistic pipeline, preserve native carets via V4 `H'` rebase without
 * rollback, enforce `#26` rebased-write IME composition quarantine, mirror `#23`
 * selections, and project worker `#5` decoration patches through
 * `client.decorationSource`. When `editor` is omitted, runs as a confirmed-only
 * headless delta & RPC client.
 */
export const createRemoteEditorClient = <
  TEditor extends Editor<any, any> = Editor,
  TWidget = never,
  THandlers extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
>(
  options: CreateRemoteEditorClientOptions<TEditor, TWidget>
): RemoteEditorClient<TEditor, TWidget, THandlers> => {
  const clock = options.clock ?? systemClock;
  const attachedEditor = options.editor;
  const ownerEditor = attachedEditor
    ? getEditorRuntimeOwner(attachedEditor)
    : null;
  const initialDoc: JsonEditorValue | null = ownerEditor
    ? documentOf(ownerEditor.read.value())
    : null;
  const initialDigest: string | undefined = initialDoc
    ? digestOfDocument(initialDoc)
    : undefined;
  const schemaFingerprint: string | undefined = ownerEditor
    ? computeEditorWireSchemaFingerprint(ownerEditor, SYNC_RULES)
    : undefined;

  let resolveReady!: () => void;
  let rejectReady!: (error: RemoteEditorError) => void;
  let readySettled = false;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = () => {
      if (readySettled) return;
      readySettled = true;
      resolve();
    };
    rejectReady = (error) => {
      if (readySettled) return;
      readySettled = true;
      reject(error);
    };
  });

  // Prevent unhandled rejection if caller inspects status/onError instead of awaiting ready.
  void ready.catch(() => {});

  const state: ClientRuntimeState<TEditor, TWidget> = {
    acceptedConnectionGen: 0,
    acceptedHostId: null,
    activeResyncId: 0,
    applyHostSelection: options.applyHostSelection ?? true,
    boundPort: null as unknown as BoundRemotePort,
    cachedDocRef: null,
    cachedDocSnapshot: null,
    cachedEditorVersion: -1,
    cachedSnapshot: null,
    cancelHelloTimer: null,
    clientId: options.clientId ?? `client:${uuidForClock(clock)}`,
    clock,
    closed: false,
    confirmedDoc: initialDoc,
    confirmedHistory: [],
    confirmedRevision: 0,
    currentSelection: ownerEditor ? ownerEditor.read.selection.value() : null,
    decorationListeners: new Set(),
    decorationOwners: new Map(),
    deferredSelectionPending: false,
    failFatal: () => {},
    handshakeWaiters: new Set(),
    hasCompletedInitialHandshake: false,
    heldCompositionBytes: 0,
    heldCompositionFrames: [],
    heldOverflow: false,
    helloRetryCount: 0,
    inFlight: null,
    initialDigest,
    initialDoc,
    lastDecSeq: 0,
    lastSettledTxSeq: 0,
    maxDecorationsPerOwner:
      options.limits?.maxDecorationsPerOwner ??
      DEFAULT_MAX_DECORATIONS_PER_OWNER,
    maxHeldCompositionBytes:
      options.limits?.maxHeldCompositionBytes ??
      DEFAULT_MAX_HELD_COMPOSITION_BYTES,
    maxHeldCompositionEvents:
      options.limits?.maxHeldCompositionEvents ??
      DEFAULT_MAX_HELD_COMPOSITION_EVENTS,
    maxMessageBytes:
      options.limits?.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES,
    maxPendingBytes:
      options.limits?.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES,
    maxPendingChanges:
      options.limits?.maxPendingChanges ?? DEFAULT_MAX_PENDING_CHANGES,
    mirrorSelection: options.mirrorSelection ?? true,
    nextResyncId: 0,
    nextRpcId: 1,
    nextTxSeq: 1,
    options,
    ownerEditor,
    ownersEpoch: 0,
    pendingDecorationNotify: false,
    pendingRpcs: new Map(),
    prefixWaiters: new Set(),
    preWelcomeJournal: [],
    queuedTail: [],
    rejectedTxErrors: new Map(),
    rejectReady,
    repairMint: createElementIdMint(),
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    resolveReady,
    resyncInFlight: false,
    resyncWaiters: new Set(),
    revisionWaiters: new Set(),
    scheduleHelloRetry: () => {},
    schemaFingerprint,
    sendHello: () => {},
    snapshotListeners: new Set(),
    status: 'connecting',
    strictSchema: options.strictSchema ?? true,
    suppressCaptureDepth: 0,
    syncSessionRecords: options.syncSessionRecords ?? false,
  };

  const decorationSource = createClientDecorationSource<TEditor, TWidget>({
    getForwardStepsSince: (hostRev) => getForwardStepsSince(state, hostRev),
    getOwners: () => state.decorationOwners,
    getOwnersEpoch: () => state.ownersEpoch,
    id: `worker-client:${state.clientId}`,
    renderWidget: options.renderWidget,
    subscribeRefresh: (listener) => {
      state.decorationListeners.add(listener);

      return () => {
        state.decorationListeners.delete(listener);
      };
    },
  });

  let releaseGuard: (() => void) | null = null;
  let releaseComposition: (() => void) | null = null;

  const teardown = (reasonError: RemoteEditorError) => {
    if (state.closed) return;
    state.closed = true;
    if (state.status !== 'error') {
      state.status = 'closed';
    }
    if (state.cancelHelloTimer) {
      state.cancelHelloTimer();
      state.cancelHelloTimer = null;
    }
    releaseGuard?.();
    releaseComposition?.();
    state.boundPort.detach();

    rejectReady(reasonError);

    if (state.inFlight) {
      state.inFlight.rejectPromise?.(reasonError);
      state.inFlight = null;
    }
    for (const entry of state.queuedTail.splice(0)) {
      entry.rejectPromise?.(reasonError);
    }
    state.preWelcomeJournal.length = 0;
    state.heldCompositionFrames.length = 0;
    state.heldCompositionBytes = 0;

    for (const waiter of [...state.handshakeWaiters]) {
      state.handshakeWaiters.delete(waiter);
      waiter.reject(reasonError);
    }
    for (const waiter of [...state.prefixWaiters]) {
      state.prefixWaiters.delete(waiter);
      waiter.reject(reasonError);
    }
    for (const waiter of [...state.revisionWaiters]) {
      state.revisionWaiters.delete(waiter);
      waiter.reject(reasonError);
    }
    for (const waiter of [...state.resyncWaiters]) {
      state.resyncWaiters.delete(waiter);
      waiter.reject(reasonError);
    }
    for (const [id, rpc] of [...state.pendingRpcs]) {
      state.pendingRpcs.delete(id);
      rpc.cancelTimer?.();
      rpc.cleanupAbort?.();
      rpc.reject(reasonError);
    }

    notifySnapshot(state);
    notifyDecorations(state);
  };

  const failFatal = (error: RemoteEditorError) => {
    if (state.closed) return;
    state.status = 'error';
    rejectReady(error);
    teardown(error);
  };

  const sendHello = () => {
    if (state.closed || state.status !== 'connecting') return;
    const digestForHello = state.hasCompletedInitialHandshake
      ? undefined
      : state.initialDigest;

    safePost(state, {
      channel: WORKER_PROTOCOL_CHANNEL,
      clientId: state.clientId,
      ...(digestForHello === undefined
        ? {}
        : { initialDigest: digestForHello }),
      ...(state.schemaFingerprint === undefined
        ? {}
        : { schemaFingerprint: state.schemaFingerprint }),
      type: 'hello',
      version: WORKER_PROTOCOL_VERSION,
    });
  };

  const scheduleHelloRetry = () => {
    if (state.closed || state.status !== 'connecting') {
      return;
    }
    if (state.helloRetryCount >= MAX_HELLO_RETRIES) {
      state.cancelHelloTimer = clock.wait(1000, () => {
        state.cancelHelloTimer = null;
        if (state.closed || state.status !== 'connecting') return;
        const err = new RemoteEditorError(
          'timeout',
          'Remote editor host handshake timed out.'
        );

        emitError(state, err);
        failFatal(err);
      });

      return;
    }
    const delayMs = Math.min(50 * 2 ** state.helloRetryCount, 1000);

    state.helloRetryCount += 1;
    state.cancelHelloTimer = clock.wait(delayMs, () => {
      state.cancelHelloTimer = null;
      if (state.closed || state.status !== 'connecting') return;
      sendHello();
      scheduleHelloRetry();
    });
  };

  state.failFatal = failFatal;
  state.sendHello = sendHello;
  state.scheduleHelloRetry = scheduleHelloRetry;

  releaseGuard = ownerEditor
    ? registerEditorTransactionGuard(
        ownerEditor,
        ({ after, before, change, commit }) => {
          if (state.closed || state.suppressCaptureDepth > 0) return undefined;
          if (commit.tags.includes('collaboration')) return undefined;

          const hasDocChange = !change.empty;
          const hasSelectionChange = commit.selectionChanged;

          if (!hasDocChange && !hasSelectionChange) return undefined;

          let preWelcomeBytes = 0;

          if (hasDocChange && state.status === 'connecting') {
            preWelcomeBytes = JSON.stringify(change.toJSON()).length * 2;
            if (
              pendingCountTotal(state) >= state.maxPendingChanges ||
              pendingBytesTotal(state) + preWelcomeBytes > state.maxPendingBytes
            ) {
              const err = new RemoteEditorError(
                'limit-exceeded',
                'Pre-welcome local-echo journal exceeded configured limits.'
              );

              emitError(state, err);
              throw err;
            }
          }

          return () => {
            if (state.closed || state.suppressCaptureDepth > 0) return;

            const sel = ownerEditor.read.selection.value();
            const selPayload: RemoteSelectionPayload = {
              bookmark: sel ? createSelectionBookmark(ownerEditor, sel) : null,
              selection: sel ? cloneValue(sel) : null,
            };

            state.currentSelection = selPayload.selection;

            if (!hasDocChange) {
              if (!state.mirrorSelection) return;
              if (
                state.status === 'ready' &&
                state.inFlight === null &&
                state.queuedTail.length === 0 &&
                !isCompositionHolding(state)
              ) {
                sendSelectionMirror(state);
              } else {
                state.deferredSelectionPending = true;
              }
              notifySnapshot(state);

              return;
            }

            if (state.status === 'connecting') {
              state.preWelcomeJournal.push({
                after: documentOf(after),
                author: commit.author,
                baseBefore: documentOf(before),
                bytes: preWelcomeBytes,
                change,
                origin: commit.origin,
                selectionAfter: state.mirrorSelection ? selPayload : undefined,
              });
              notifySnapshot(state);

              return;
            }

            if (state.status !== 'ready') return;

            enqueueLocalChange(
              state,
              change,
              documentOf(before),
              documentOf(after),
              {
                author: commit.author,
                origin: commit.origin,
                selectionAfter: state.mirrorSelection ? selPayload : undefined,
              }
            );
          };
        }
      )
    : null;

  releaseComposition = ownerEditor
    ? subscribeOwnerComposition(ownerEditor, () => {
        if (!isOwnerComposing(ownerEditor)) {
          drainHeldCompositionFrames(state);
        }
      })
    : null;

  state.boundPort = bindRemoteEditorPort(options.port, {
    onClose: (reason) => {
      teardown(
        new RemoteEditorError(
          'closed',
          reason
            ? `Remote editor port closed (${reason}).`
            : 'Remote editor port closed.'
        )
      );
    },
    onError: (error) => {
      emitError(state, error);
      failFatal(error);
    },
    onMessage: (data) => {
      if (state.closed) return;
      if (!isWorkerChannelMessage(data)) return;

      const parsed = parseHostFrame(
        data,
        state.maxMessageBytes,
        state.maxDecorationsPerOwner
      );

      if (!parsed.ok) {
        const err = new RemoteEditorError('protocol-error', parsed.reason);

        emitError(state, err);
        failFatal(err);

        return;
      }

      try {
        processHostFrame(state, parsed.frame, parsed.bytes);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : 'Unexpected error processing host frame.';

        emitError(state, new RemoteEditorError('protocol-error', message));
        if (state.status === 'ready') {
          void requestResync(state, 'frame-apply-error').catch(() => {});
        } else {
          failFatal(new RemoteEditorError('protocol-error', message));
        }
      }
    },
    onMessageError: () => {
      const err = new RemoteEditorError(
        'protocol-error',
        'Malformed message received from remote editor host.'
      );

      emitError(state, err);
      failFatal(err);
    },
  });

  // Begin handshake immediately with bounded retries for late-attaching hosts.
  sendHello();
  scheduleHelloRetry();

  const waitForReadyHandshake = async (): Promise<void> => {
    if (state.closed) {
      throw new RemoteEditorError('closed', 'RemoteEditorClient is closed.');
    }
    if (state.status === 'ready') return;
    await new Promise<void>((resolve, reject) => {
      state.handshakeWaiters.add({ reject, resolve });
    });
  };

  const waitForPrefix = async (targetTxSeq: number): Promise<void> => {
    if (state.closed) {
      throw new RemoteEditorError('closed', 'RemoteEditorClient is closed.');
    }
    if (state.status !== 'ready') {
      await waitForReadyHandshake();
    }
    if (state.closed) {
      throw new RemoteEditorError('closed', 'RemoteEditorClient is closed.');
    }
    if (
      !hasPendingAtOrBefore(state, targetTxSeq) &&
      state.lastSettledTxSeq >= targetTxSeq
    ) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: PrefixWaiter = { reject, resolve, targetTxSeq };

      state.prefixWaiters.add(waiter);
    });
  };

  const getSnapshot = (): RemoteEditorClientSnapshot => {
    if (state.cachedSnapshot) return state.cachedSnapshot;

    const decMap = new Map<string, readonly RemoteDecoration[]>();

    for (const [owner, ownerMap] of state.decorationOwners) {
      const items: RemoteDecoration[] = [];

      for (const item of ownerMap.values()) {
        items.push(item.dec);
      }
      decMap.set(owner, items);
    }

    let docSnapshot = state.cachedDocSnapshot;

    if (ownerEditor) {
      const editorVersion = ownerEditor.read.runtime.snapshot().version;

      if (editorVersion !== state.cachedEditorVersion) {
        state.cachedEditorVersion = editorVersion;
        const doc = documentOf(ownerEditor.read.value());

        state.cachedDocRef = doc;
        state.cachedDocSnapshot = snapshotToEditorDocumentValue(doc);
        docSnapshot = state.cachedDocSnapshot;
      }
    } else {
      const doc = getCurrentLocalDoc(state);

      if (doc !== state.cachedDocRef) {
        state.cachedDocRef = doc;
        state.cachedDocSnapshot = doc
          ? snapshotToEditorDocumentValue(doc)
          : null;
        docSnapshot = state.cachedDocSnapshot;
      }
    }

    state.cachedSnapshot = Object.freeze({
      decorations: decMap,
      document: docSnapshot,
      heldCompositionCount: state.heldCompositionFrames.length,
      pendingCount: pendingCountTotal(state),
      revision: state.confirmedRevision,
      selection: state.currentSelection,
      status: state.status,
    });

    return state.cachedSnapshot;
  };

  const flush = async (): Promise<void> => {
    if (state.status !== 'ready') {
      await waitForReadyHandshake();
    }
    if (state.closed) {
      throw new RemoteEditorError('closed', 'RemoteEditorClient is closed.');
    }
    const watermark = state.nextTxSeq - 1;

    if (
      watermark <= state.lastSettledTxSeq &&
      state.inFlight === null &&
      state.queuedTail.length === 0
    ) {
      return;
    }
    await waitForPrefix(watermark);
  };

  const submit = async (
    changeInput: DocumentChange | DocumentChangeJson,
    submitOptions: RemoteSubmitOptions = {}
  ): Promise<RemoteSubmitResult> => {
    if (state.closed) {
      throw new RemoteEditorError('closed', 'RemoteEditorClient is closed.');
    }

    const change =
      changeInput instanceof DocumentChange
        ? changeInput
        : DocumentChange.fromJSON(changeInput);

    if (state.status !== 'ready') {
      await waitForReadyHandshake();
    }
    if (state.closed) {
      throw new RemoteEditorError('closed', 'RemoteEditorClient is closed.');
    }

    if (ownerEditor) {
      // Attached mode: commit through mirror editor and capture the ACTUAL
      // committed document state (including any mirror plugin normalizations or
      // synchronous follow-up commits) so mirror and host never diverge.
      const before = documentOf(ownerEditor.read.value());
      const beforeVersion = ownerEditor.read.runtime.snapshot().version;

      suppressCapture(state, () => {
        ownerEditor.update(
          {
            ...(submitOptions.author === undefined
              ? {}
              : { author: submitOptions.author }),
            ...(submitOptions.origin === undefined
              ? {}
              : { origin: submitOptions.origin }),
          },
          (tx) => {
            tx.changes.apply(change);
            if (submitOptions.selectionAfter !== undefined) {
              tx.selection.set(submitOptions.selectionAfter);
            }
          }
        );
      });

      if (state.closed) {
        throw new RemoteEditorError('closed', 'RemoteEditorClient is closed.');
      }

      const afterVersion = ownerEditor.read.runtime.snapshot().version;
      const actualAfter = documentOf(ownerEditor.read.value());
      let actualChange: DocumentChange = DocumentChange.empty;

      if (afterVersion > beforeVersion) {
        const committed = ownerEditor.read.lastCommit();

        actualChange = change;
        if (committed) {
          try {
            if (sameDocument(committed.changes.apply(before), actualAfter)) {
              actualChange = committed.changes;
            } else {
              actualChange = documentChangeBetween(before, actualAfter, {
                isSetValued: setValuedIn(ownerEditor),
              });
            }
          } catch {
            actualChange = documentChangeBetween(before, actualAfter, {
              isSetValued: setValuedIn(ownerEditor),
            });
          }
        } else if (!sameDocument(before, actualAfter)) {
          actualChange = documentChangeBetween(before, actualAfter, {
            isSetValued: setValuedIn(ownerEditor),
          });
        }
      }

      const sel = ownerEditor.read.selection.value();
      const selPayload: RemoteSelectionPayload | null =
        submitOptions.selectionAfter === undefined
          ? null
          : {
              bookmark: sel ? createSelectionBookmark(ownerEditor, sel) : null,
              selection: sel ? cloneValue(sel) : null,
            };

      return new Promise<RemoteSubmitResult>((resolve, reject) => {
        enqueueLocalChange(state, actualChange, before, actualAfter, {
          author: submitOptions.author,
          origin: submitOptions.origin,
          rejectPromise: reject,
          resolvePromise: resolve,
          selectionAfter:
            submitOptions.selectionAfter === undefined ? undefined : selPayload,
        });
      });
    }

    // Headless confirmed-only mode: capture baseRevision at submission time and
    // send directly to host via FIFO queue; host rebases against authoritative head.
    const baseDoc: JsonEditorValue = state.confirmedDoc ?? { children: [] };
    let afterDoc = baseDoc;

    try {
      afterDoc = change.apply(baseDoc);
    } catch {
      // Host validates and rebases against authoritative head.
    }

    return new Promise<RemoteSubmitResult>((resolve, reject) => {
      enqueueLocalChange(state, change, baseDoc, afterDoc, {
        author: submitOptions.author,
        origin: submitOptions.origin,
        rejectPromise: reject,
        resolvePromise: resolve,
        selectionAfter:
          submitOptions.selectionAfter === undefined
            ? undefined
            : {
                bookmark: null,
                selection: submitOptions.selectionAfter,
              },
      });
    });
  };

  const call = <K extends keyof THandlers & string>(
    method: K,
    ...rest: RemoteCallArgs<THandlers[K]['args']>
  ): Promise<THandlers[K]['result']> => {
    if (state.closed) {
      return Promise.reject(
        new RemoteEditorError('closed', 'RemoteEditorClient is closed.')
      );
    }

    const args = rest[0];
    const callOptions = rest[1];
    const signal = callOptions?.signal;
    const timeoutMs = callOptions?.timeoutMs ?? state.requestTimeoutMs;

    if (signal?.aborted) {
      return Promise.reject(
        new RemoteEditorError('aborted', `Remote call "${method}" aborted.`)
      );
    }

    return new Promise<THandlers[K]['result']>((resolve, reject) => {
      let settled = false;
      let activeRpcId: string | null = null;
      let activeHandshakeWaiter: HandshakeWaiter | null = null;
      let activePrefixWaiter: PrefixWaiter | null = null;
      let cancelRevisionWaiter: (() => void) | null = null;
      let cancelTimer: (() => void) | null = null;
      let cleanupAbort: (() => void) | null = null;

      const cleanup = () => {
        cancelTimer?.();
        cancelTimer = null;
        cleanupAbort?.();
        cleanupAbort = null;
        if (activeHandshakeWaiter) {
          state.handshakeWaiters.delete(activeHandshakeWaiter);
          activeHandshakeWaiter = null;
        }
        if (activePrefixWaiter) {
          state.prefixWaiters.delete(activePrefixWaiter);
          activePrefixWaiter = null;
        }
        if (cancelRevisionWaiter) {
          cancelRevisionWaiter();
          cancelRevisionWaiter = null;
        }
        if (activeRpcId) {
          state.pendingRpcs.delete(activeRpcId);
          activeRpcId = null;
        }
      };

      const finishResolve = (value: THandlers[K]['result']) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };

      const finishReject = (error: RemoteEditorError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        cancelTimer = clock.wait(timeoutMs, () => {
          finishReject(
            new RemoteEditorError(
              'timeout',
              `Remote call "${method}" timed out after ${timeoutMs} ms.`
            )
          );
        });
      }

      if (signal) {
        const onAbort = () => {
          finishReject(
            new RemoteEditorError('aborted', `Remote call "${method}" aborted.`)
          );
        };

        signal.addEventListener('abort', onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      const dispatchRpc = () => {
        if (settled) return;
        if (state.closed) {
          finishReject(
            new RemoteEditorError('closed', 'RemoteEditorClient is closed.')
          );

          return;
        }
        const id = `rpc:${state.nextRpcId}`;

        state.nextRpcId += 1;
        activeRpcId = id;

        state.pendingRpcs.set(id, {
          cancelTimer: () => {
            cancelTimer?.();
            cancelTimer = null;
          },
          cleanupAbort: () => {
            cleanupAbort?.();
            cleanupAbort = null;
          },
          onRevisionWaiter: (removeWaiter) => {
            cancelRevisionWaiter = removeWaiter;
          },
          reject: finishReject,
          resolve: (val) => finishResolve(val),
        });

        const posted = safePost(state, {
          ...(args === undefined ? {} : { args }),
          channel: WORKER_PROTOCOL_CHANNEL,
          id,
          method,
          type: 'rpc-request',
          version: WORKER_PROTOCOL_VERSION,
        });

        if (!posted) {
          finishReject(
            new RemoteEditorError(
              'closed',
              'RemoteEditorClient port is closed.'
            )
          );
        }
      };

      const beginPrefixGate = () => {
        if (settled) return;
        if (state.closed) {
          finishReject(
            new RemoteEditorError('closed', 'RemoteEditorClient is closed.')
          );

          return;
        }

        const watermarkTxSeq = state.nextTxSeq - 1;

        if (!hasPendingAtOrBefore(state, watermarkTxSeq)) {
          dispatchRpc();

          return;
        }

        // Register synchronously BEFORE any microtask yield so an incoming
        // reject cannot advance the watermark past this causal RPC waiter!
        const waiter: PrefixWaiter = {
          reject: (error) => {
            activePrefixWaiter = null;
            finishReject(error);
          },
          resolve: () => {
            activePrefixWaiter = null;
            dispatchRpc();
          },
          targetTxSeq: watermarkTxSeq,
        };

        activePrefixWaiter = waiter;
        state.prefixWaiters.add(waiter);
      };

      if (state.status === 'ready') {
        beginPrefixGate();
      } else {
        // Register synchronously on handshakeWaiters so welcome replays
        // preWelcomeJournal into queuedTail and lets beginPrefixGate() capture
        // the exact causal watermark BEFORE promoteNextQueued() sends anything.
        const waiter: HandshakeWaiter = {
          reject: (error) => {
            activeHandshakeWaiter = null;
            finishReject(error);
          },
          resolve: () => {
            activeHandshakeWaiter = null;
            beginPrefixGate();
          },
        };

        activeHandshakeWaiter = waiter;
        state.handshakeWaiters.add(waiter);
      }
    });
  };

  return {
    call,
    get clientId() {
      return state.clientId;
    },
    close() {
      if (state.closed) return;
      safePost(state, {
        channel: WORKER_PROTOCOL_CHANNEL,
        type: 'bye',
        version: WORKER_PROTOCOL_VERSION,
      });
      teardown(
        new RemoteEditorError('closed', 'RemoteEditorClient was closed.')
      );
    },
    decorationSource,
    flush,
    getSnapshot,
    ready,
    resync: () => requestResync(state, 'manual-resync'),
    get revision() {
      return state.confirmedRevision;
    },
    setSelection(selection) {
      if (state.closed) return;
      if (ownerEditor) {
        // Single authority: route through attached mirror editor.
        setSelectionOnOwner(ownerEditor, selection, { tags: ['history-skip'] });

        return;
      }

      state.currentSelection = selection ? cloneValue(selection) : null;
      if (
        state.status === 'ready' &&
        state.inFlight === null &&
        state.queuedTail.length === 0
      ) {
        sendSelectionMirror(state);
      } else {
        state.deferredSelectionPending = true;
      }
      notifySnapshot(state);
    },
    get status() {
      return state.status;
    },
    submit,
    subscribe(listener) {
      state.snapshotListeners.add(listener);

      return () => {
        state.snapshotListeners.delete(listener);
      };
    },
  };
};
