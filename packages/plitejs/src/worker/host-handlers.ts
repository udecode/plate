import {
  DocumentChange,
  rebaseDocumentChange,
} from '../core/change/document-change';
import { isRecord, jsonEqual } from '../core/change/json';
import type { JsonEditorValue } from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import { EditorRefusalError } from '../core/refusal';
import {
  createSelectionBookmark,
  resolveSelectionBookmark,
} from '../core/selection-bookmark';
import { applyDocumentChange } from '../core/transaction-step';
import type { Editor } from '../interfaces/editor';
import type { EditorSelection } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { documentOf, rebaseOver } from '../sync/wire/protocol';
import {
  digestOfDocument,
  extractSessionRecordSnapshot,
  type HistoryStep,
  mapBookmarkForward,
  rebaseOptionsFor,
  snapshotToEditorDocumentValue,
} from './converge';
import {
  type DecorationOwnerMap,
  type DecorationStep,
  snapshotDecorations,
} from './decorations-map';
import type { BoundRemotePort } from './port';
import {
  inspectUntrustedPayload,
  isPositiveInt,
  isWorkerChannelMessage,
  parseClientFrame,
  WORKER_PROTOCOL_CHANNEL,
  WORKER_PROTOCOL_VERSION,
} from './protocol';
import {
  type ConnectRemoteClientOptions,
  type RemoteDecorationPatch,
  RemoteEditorError,
  type RemoteEditorErrorCode,
  type RemoteEditorHandlerMap,
  type RemoteRejectCode,
  type RemoteSelectionEvent,
  type RemoteSelectionPayload,
  type RemoteSelectionSnapshot,
  type WorkerClientFrame,
  type WorkerHostFrame,
} from './types';

/** @internal */
export type ActiveSubmitContext = {
  clientId: string;
  expectedAfter: JsonEditorValue;
  published: boolean;
  publishedRevision: number;
  rebased: boolean;
  txSeq: number;
};

/** @internal */
export type ConnectedClient = {
  bound: BoundRemotePort;
  clientId: string;
  connectionGen: number;
  decInFlightSeq: number | null;
  decNextSeq: number;
  decPending: Map<string, RemoteDecorationPatch | 'dirty'>;
  disconnected: boolean;
  lastSettledTxSeq: number;
  readOnly: boolean;
  selection: RemoteSelectionSnapshot | null;
  welcomed: boolean;
};

/** @internal */
export type OutboundEnvelope = Readonly<{
  client: ConnectedClient;
  frame: WorkerHostFrame;
}>;

/** @internal */
export type HostHandlerRuntime<TEditor extends Editor<any, any>> = Readonly<{
  applyClientSelectionToHostEditor: (
    client: ConnectedClient,
    payload: RemoteSelectionPayload,
    fromRevision: number
  ) => void;
  clients: Map<string, ConnectedClient>;
  decorationOwners: Map<string, DecorationOwnerMap>;
  disconnectClient: (client: ConnectedClient) => void;
  editor: TEditor;
  emitError: (error: RemoteEditorError) => void;
  emitSelectionEvent: (event: RemoteSelectionEvent) => void;
  flushClientDecorations: (client: ConnectedClient) => void;
  getActiveSubmit: () => ActiveSubmitContext | null;
  getDecorationForwardStepsSince: (
    fromRev: number
  ) => readonly DecorationStep[] | null;
  getHistorySince: (fromRevision: number) => readonly HistoryStep[] | null;
  getRevision: () => number;
  handlers: RemoteEditorHandlerMap<TEditor>;
  hostId: string;
  hostInstanceId: string;
  isClosed: () => boolean;
  maxMessageBytes: number;
  onClientConnect?: (clientId: string) => void;
  ownerEditor: Editor;
  safeSend: (client: ConnectedClient, frame: WorkerHostFrame) => boolean;
  schemaFingerprint: string;
  sendSerialized: (client: ConnectedClient, frame: WorkerHostFrame) => void;
  setActiveSubmit: (ctx: ActiveSubmitContext | null) => void;
  setClientSelection: (
    clientId: string,
    selection: EditorSelection | null
  ) => void;
  strictSchema: boolean;
  syncSessionRecords: boolean;
}>;

const createReadOnlyError = (clientId: string): RemoteEditorError =>
  new RemoteEditorError(
    'read-only',
    `Read-only client "${clientId}" cannot mutate the host editor.`
  );

const createReadOnlyWriteBlocker = (clientId: string): unknown => {
  function throwReadOnly(): never {
    throw createReadOnlyError(clientId);
  }

  const blocker: unknown = new Proxy(throwReadOnly, {
    apply: throwReadOnly,
    construct: throwReadOnly,
    defineProperty: throwReadOnly,
    deleteProperty: throwReadOnly,
    get(_target, prop) {
      if (prop === 'then') return undefined;

      return blocker;
    },
    set: throwReadOnly,
    setPrototypeOf: throwReadOnly,
  });

  return blocker;
};

const READ_ONLY_EDITOR_ALLOWLIST = new Set<string>([
  'can',
  'id',
  'key',
  'plugin',
  'read',
  'subscribeCommit',
]);

const READ_ONLY_PORTAL_ALLOWLIST = new Set<string>(['installed', 'read']);

const createReadOnlyObjectFacade = <T extends object>(
  source: T,
  allowlist: ReadonlySet<string>,
  clientId: string,
  writeBlocker: unknown,
  readMember: (prop: string) => unknown
): T => {
  const throwReadOnly = (): never => {
    throw createReadOnlyError(clientId);
  };

  // Proxy an empty null-prototype shadow object instead of the live target so
  // Reflect.getOwnPropertyDescriptor, Object.getOwnPropertySymbols, and direct
  // property mutations can never reach non-allowlisted members or runtime slots.
  return new Proxy(Object.create(null) as T, {
    defineProperty: throwReadOnly,
    deleteProperty: throwReadOnly,
    get(_target, prop) {
      if (prop === 'then') return undefined;
      if (typeof prop === 'string' && allowlist.has(prop)) {
        return readMember(prop);
      }

      return writeBlocker;
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop === 'string' && allowlist.has(prop) && prop in source) {
        return {
          configurable: true,
          enumerable: true,
          value: readMember(prop),
          writable: false,
        };
      }

      return undefined;
    },
    getPrototypeOf() {
      return null;
    },
    has(_target, prop) {
      return typeof prop === 'string' && allowlist.has(prop) && prop in source;
    },
    ownKeys() {
      return [...allowlist].filter((key) => key in source);
    },
    set: throwReadOnly,
    setPrototypeOf: throwReadOnly,
  });
};

const createReadOnlyEditorFacade = <TEditor extends Editor<any, any>>(
  editor: TEditor,
  clientId: string
): TEditor => {
  const writeBlocker = createReadOnlyWriteBlocker(clientId);
  const readOnlyPlugin = (descriptor: unknown) => {
    const portal = Reflect.apply(editor.plugin, editor, [descriptor]) as object;

    return createReadOnlyObjectFacade(
      portal,
      READ_ONLY_PORTAL_ALLOWLIST,
      clientId,
      writeBlocker,
      (prop) => Reflect.get(portal, prop, portal)
    );
  };

  return createReadOnlyObjectFacade(
    editor,
    READ_ONLY_EDITOR_ALLOWLIST,
    clientId,
    writeBlocker,
    (prop) =>
      prop === 'plugin' ? readOnlyPlugin : Reflect.get(editor, prop, editor)
  );
};

const sendNoopAck = <TEditor extends Editor<any, any>>(
  rt: HostHandlerRuntime<TEditor>,
  client: ConnectedClient,
  txSeq: number,
  rewritten: boolean
) => {
  client.lastSettledTxSeq = Math.max(client.lastSettledTxSeq, txSeq);
  rt.sendSerialized(client, {
    channel: WORKER_PROTOCOL_CHANNEL,
    digest: digestOfDocument(rt.ownerEditor.read.value()),
    noop: true,
    revision: rt.getRevision(),
    rewritten,
    txSeq,
    type: 'ack',
    version: WORKER_PROTOCOL_VERSION,
  });
};

const failClientWithError = <TEditor extends Editor<any, any>>(
  rt: HostHandlerRuntime<TEditor>,
  client: ConnectedClient,
  code: RemoteEditorErrorCode,
  message: string,
  notifyHost: boolean
) => {
  rt.safeSend(client, {
    channel: WORKER_PROTOCOL_CHANNEL,
    code,
    fatal: true,
    message,
    type: 'error',
    version: WORKER_PROTOCOL_VERSION,
  });
  if (notifyHost) {
    rt.emitError(new RemoteEditorError(code, message));
  }
  rt.disconnectClient(client);
};

const sendReject = <TEditor extends Editor<any, any>>(
  rt: HostHandlerRuntime<TEditor>,
  client: ConnectedClient,
  txSeq: number,
  code: RemoteRejectCode,
  message: string
) => {
  client.lastSettledTxSeq = Math.max(client.lastSettledTxSeq, txSeq);
  rt.sendSerialized(client, {
    channel: WORKER_PROTOCOL_CHANNEL,
    code,
    message,
    revision: rt.getRevision(),
    txSeq,
    type: 'reject',
    version: WORKER_PROTOCOL_VERSION,
  });
};

const sendSnapshot = <TEditor extends Editor<any, any>>(
  rt: HostHandlerRuntime<TEditor>,
  client: ConnectedClient,
  reason?: string,
  resyncId?: number
) => {
  const revision = rt.getRevision();
  const doc = snapshotToEditorDocumentValue(rt.ownerEditor.read.value());
  const digest = digestOfDocument(doc);
  const decs = snapshotDecorations(
    rt.decorationOwners,
    revision,
    rt.getDecorationForwardStepsSince
  );

  client.decInFlightSeq = null;
  client.decPending.clear();

  rt.sendSerialized(client, {
    channel: WORKER_PROTOCOL_CHANNEL,
    connectionGen: client.connectionGen,
    ...(decs.length > 0 ? { decorations: decs } : {}),
    digest,
    document: doc,
    lastSettledTxSeq: client.lastSettledTxSeq,
    ...(reason === undefined ? {} : { reason }),
    ...(resyncId === undefined ? {} : { resyncId }),
    revision,
    ...(rt.syncSessionRecords
      ? { sessionRecords: extractSessionRecordSnapshot(rt.ownerEditor) }
      : {}),
    type: 'snapshot',
    version: WORKER_PROTOCOL_VERSION,
  });
};

const handleSubmit = <TEditor extends Editor<any, any>>(
  rt: HostHandlerRuntime<TEditor>,
  client: ConnectedClient,
  frame: Extract<WorkerClientFrame, { type: 'submit' }>
) => {
  const { ownerEditor } = rt;

  // Exactly-once deduplication via monotonic txSeq watermark.
  if (frame.txSeq <= client.lastSettledTxSeq) {
    return;
  }

  if (client.readOnly) {
    sendReject(
      rt,
      client,
      frame.txSeq,
      'read-only',
      'Connection is read-only.'
    );

    return;
  }

  let change: DocumentChange;

  try {
    change = DocumentChange.fromJSON(frame.change);
  } catch (error) {
    sendReject(
      rt,
      client,
      frame.txSeq,
      'refused',
      error instanceof Error ? error.message : 'Invalid DocumentChange.'
    );

    return;
  }

  if (change.empty) {
    sendNoopAck(rt, client, frame.txSeq, false);

    return;
  }

  let changeToApply = change;
  let wasRebased = false;
  const rebasedPeerStepsForSelection: HistoryStep[] = [];

  if (frame.baseRevision !== rt.getRevision()) {
    const steps = rt.getHistorySince(frame.baseRevision);

    if (!steps) {
      sendReject(
        rt,
        client,
        frame.txSeq,
        'stale-base',
        `Submitted baseRevision ${frame.baseRevision} fell outside host history window (head ${rt.getRevision()}).`
      );

      return;
    }

    if (steps.length > 0) {
      const rebaseOpts = rebaseOptionsFor(ownerEditor);
      let curClientChange = change;
      let curPeerBase = getDefined(steps[0]).baseDoc;
      let curClientAfter: JsonEditorValue | null = null;

      try {
        curClientAfter = change.apply(curPeerBase);
      } catch {
        curClientAfter = null;
      }

      const rebased = rebaseOver(
        steps.map((step) => step.change),
        change,
        curPeerBase,
        rebaseOpts
      );

      if (rebased.kind !== 'rebased') {
        sendReject(
          rt,
          client,
          frame.txSeq,
          'conflict',
          `Host rebase conflict (${rebased.kind}).`
        );

        return;
      }

      // Compute peer steps rebased over client's original change so
      // submit.selectionAfter maps cleanly through peer edits ONLY (never
      // double-mapping through the client's own change).
      if (frame.selectionAfter !== undefined && curClientAfter !== null) {
        for (const step of steps) {
          const pair = rebaseDocumentChange(
            step.change,
            curClientChange,
            curPeerBase,
            rebaseOpts
          );

          if (pair.kind !== 'pair') {
            rebasedPeerStepsForSelection.length = 0;
            break;
          }
          rebasedPeerStepsForSelection.push({
            baseDoc: curClientAfter,
            change: pair.a,
            revision: step.revision,
          });
          try {
            curClientAfter = pair.a.apply(curClientAfter);
            curPeerBase = step.change.apply(curPeerBase);
          } catch {
            rebasedPeerStepsForSelection.length = 0;
            break;
          }
          curClientChange = pair.b;
        }
      }

      changeToApply = rebased.change;
      wasRebased = true;

      if (changeToApply.empty) {
        // Satisfied no-op after rebase: do not bump revision.
        sendNoopAck(rt, client, frame.txSeq, true);

        return;
      }
    }
  }

  let expectedAfter: JsonEditorValue;

  try {
    expectedAfter = changeToApply.apply(documentOf(ownerEditor.read.value()));
  } catch (error) {
    sendReject(
      rt,
      client,
      frame.txSeq,
      'conflict',
      error instanceof Error
        ? error.message
        : 'Change cannot apply at host head.'
    );

    return;
  }

  const submitCtx: ActiveSubmitContext = {
    clientId: client.clientId,
    expectedAfter,
    published: false,
    publishedRevision: rt.getRevision(),
    rebased: wasRebased,
    txSeq: frame.txSeq,
  };

  rt.setActiveSubmit(submitCtx);
  try {
    // Do NOT tag client submits with 'collaboration' so a sync-connected host
    // still uploads user edits to a remote network SyncServer.
    ownerEditor.update(
      {
        ...(frame.author === undefined ? {} : { author: frame.author }),
        ...(frame.origin === undefined ? {} : { origin: frame.origin }),
      },
      () => {
        applyDocumentChange(ownerEditor, changeToApply);
      }
    );
  } catch (error) {
    if (!submitCtx.published) {
      const code: RemoteRejectCode =
        error instanceof EditorRefusalError ? 'refused' : 'conflict';

      sendReject(
        rt,
        client,
        frame.txSeq,
        code,
        error instanceof Error ? error.message : 'Host rejected transaction.'
      );
    }
  } finally {
    if (rt.getActiveSubmit() === submitCtx) {
      rt.setActiveSubmit(null);
    }
  }

  const currentRev = rt.getRevision();

  if (submitCtx.published && frame.selectionAfter !== undefined) {
    const rawSel: RemoteSelectionPayload = frame.selectionAfter ?? {
      bookmark: null,
      selection: null,
    };
    let resolvedSel: RemoteSelectionPayload = rawSel;

    if (
      (submitCtx.rebased || currentRev !== submitCtx.publishedRevision) &&
      rawSel.selection !== null &&
      rawSel.bookmark !== null
    ) {
      // Map pre-rebase / pre-followup bookmark forward through rebased peer
      // steps (never through the client's own change) plus any follow-up
      // commits strictly after submitCtx.publishedRevision.
      const followUpSteps =
        currentRev > submitCtx.publishedRevision
          ? (rt.getHistorySince(submitCtx.publishedRevision) ?? [])
          : [];
      const mapSteps = [
        ...(submitCtx.rebased ? rebasedPeerStepsForSelection : []),
        ...followUpSteps,
      ];
      const mappedBm =
        mapSteps.length > 0
          ? mapBookmarkForward(rawSel.bookmark, mapSteps)
          : rawSel.bookmark;
      const resolved = mappedBm
        ? resolveSelectionBookmark(ownerEditor, mappedBm)
        : rawSel.bookmark.kind === 'record'
          ? null
          : resolveSelectionBookmark(ownerEditor, rawSel.bookmark);

      resolvedSel = resolved
        ? {
            bookmark: createSelectionBookmark(ownerEditor, resolved),
            selection: cloneValue(resolved),
          }
        : { bookmark: null, selection: null };
    }

    const snapshot: RemoteSelectionSnapshot = {
      bookmark: resolvedSel.bookmark,
      clientId: client.clientId,
      revision: currentRev,
      selection: resolvedSel.selection,
    };

    client.selection = snapshot;
    rt.applyClientSelectionToHostEditor(client, resolvedSel, currentRev);
    rt.emitSelectionEvent({ clientId: client.clientId, selection: snapshot });
  } else if (!submitCtx.published && client.lastSettledTxSeq < frame.txSeq) {
    // Transaction produced no document change after plugin/middleware handling.
    sendNoopAck(rt, client, frame.txSeq, true);
  }
};

const handleRpc = async <TEditor extends Editor<any, any>>(
  rt: HostHandlerRuntime<TEditor>,
  client: ConnectedClient,
  frame: Extract<WorkerClientFrame, { type: 'rpc-request' }>
) => {
  const handler = Object.hasOwn(rt.handlers, frame.method)
    ? rt.handlers[frame.method]
    : undefined;

  if (!handler) {
    rt.sendSerialized(client, {
      channel: WORKER_PROTOCOL_CHANNEL,
      errorCode: 'method-not-found',
      errorMessage: `Unknown remote editor method "${frame.method}".`,
      id: frame.id,
      ok: false,
      revision: rt.getRevision(),
      type: 'rpc-response',
      version: WORKER_PROTOCOL_VERSION,
    });

    return;
  }

  if (client.disconnected || rt.isClosed()) return;

  const handlerEditor = client.readOnly
    ? createReadOnlyEditorFacade(rt.editor, client.clientId)
    : rt.editor;

  try {
    const result = await handler({
      args: frame.args,
      clientId: client.clientId,
      editor: handlerEditor,
      readOnly: client.readOnly,
      revision: rt.getRevision(),
      setClientSelection: (selection) => {
        if (client.readOnly) {
          throw new RemoteEditorError(
            'read-only',
            `Read-only client "${client.clientId}" cannot mutate selections via RPC.`
          );
        }
        rt.setClientSelection(client.clientId, selection);
      },
    });

    if (!client.disconnected && !rt.isClosed()) {
      if (result !== undefined) {
        const checked = inspectUntrustedPayload(result, rt.maxMessageBytes);

        if (!checked.ok) {
          rt.sendSerialized(client, {
            channel: WORKER_PROTOCOL_CHANNEL,
            errorCode: 'handler-error',
            errorMessage: `Remote handler "${frame.method}" returned non-wire-safe result: ${checked.reason}`,
            id: frame.id,
            ok: false,
            revision: rt.getRevision(),
            type: 'rpc-response',
            version: WORKER_PROTOCOL_VERSION,
          });

          return;
        }
      }

      rt.sendSerialized(client, {
        channel: WORKER_PROTOCOL_CHANNEL,
        id: frame.id,
        ok: true,
        result,
        revision: rt.getRevision(),
        type: 'rpc-response',
        version: WORKER_PROTOCOL_VERSION,
      });
    }
  } catch (error) {
    if (!client.disconnected && !rt.isClosed()) {
      const errorCode: RemoteEditorErrorCode =
        error instanceof RemoteEditorError
          ? error.code
          : error instanceof EditorRefusalError
            ? 'refused'
            : 'handler-error';
      const errorMessage =
        error instanceof Error ? error.message : 'Remote handler failed.';

      rt.sendSerialized(client, {
        channel: WORKER_PROTOCOL_CHANNEL,
        errorCode,
        errorMessage,
        id: frame.id,
        ok: false,
        revision: rt.getRevision(),
        type: 'rpc-response',
        version: WORKER_PROTOCOL_VERSION,
      });
    }
  }
};

/** @internal */
export const handleHostClientMessage = <TEditor extends Editor<any, any>>(
  rt: HostHandlerRuntime<TEditor>,
  client: ConnectedClient,
  connectOptions: ConnectRemoteClientOptions,
  data: unknown
) => {
  if (rt.isClosed() || client.disconnected) return;
  if (!isWorkerChannelMessage(data)) return;

  try {
    const parsed = parseClientFrame(data, rt.maxMessageBytes);

    if (!parsed.ok) {
      if (
        parsed.limitExceeded &&
        client.welcomed &&
        isRecord(data) &&
        data.type === 'submit' &&
        isPositiveInt(data.txSeq)
      ) {
        sendReject(rt, client, data.txSeq, 'limit-exceeded', parsed.reason);

        return;
      }
      failClientWithError(rt, client, 'protocol-error', parsed.reason, true);

      return;
    }

    const { frame } = parsed;

    if (frame.type === 'bye') {
      rt.disconnectClient(client);

      return;
    }

    if (frame.type === 'hello') {
      if (
        rt.strictSchema &&
        frame.schemaFingerprint !== undefined &&
        frame.schemaFingerprint !== rt.schemaFingerprint
      ) {
        failClientWithError(
          rt,
          client,
          'schema-mismatch',
          `Client schema fingerprint "${frame.schemaFingerprint}" does not match host "${rt.schemaFingerprint}".`,
          false
        );

        return;
      }

      if (
        !client.welcomed &&
        !connectOptions.clientId &&
        frame.clientId !== client.clientId &&
        !rt.clients.has(frame.clientId)
      ) {
        rt.clients.delete(client.clientId);
        client.clientId = frame.clientId;
        rt.clients.set(client.clientId, client);
      }

      const wasWelcomed = client.welcomed;
      const revision = rt.getRevision();

      client.welcomed = true;
      client.decInFlightSeq = null;
      client.decPending.clear();
      const doc = snapshotToEditorDocumentValue(rt.ownerEditor.read.value());
      const digest = digestOfDocument(doc);
      const digestMatches =
        frame.initialDigest !== undefined && frame.initialDigest === digest;
      const decs = snapshotDecorations(
        rt.decorationOwners,
        revision,
        rt.getDecorationForwardStepsSince
      );
      const hostSel = rt.ownerEditor.read.selection.value();
      const hostSelPayload: RemoteSelectionPayload | null =
        hostSel === null
          ? null
          : {
              bookmark: createSelectionBookmark(rt.ownerEditor, hostSel),
              selection: cloneValue(hostSel),
            };

      rt.safeSend(client, {
        channel: WORKER_PROTOCOL_CHANNEL,
        clientId: client.clientId,
        connectionGen: client.connectionGen,
        ...(decs.length > 0 ? { decorations: decs } : {}),
        digest,
        ...(digestMatches ? {} : { document: doc }),
        hostId: rt.hostId,
        hostInstanceId: rt.hostInstanceId,
        lastSettledTxSeq: client.lastSettledTxSeq,
        revision,
        schemaFingerprint: rt.schemaFingerprint,
        selection: hostSelPayload,
        ...(rt.syncSessionRecords
          ? { sessionRecords: extractSessionRecordSnapshot(rt.ownerEditor) }
          : {}),
        type: 'welcome',
        version: WORKER_PROTOCOL_VERSION,
      });

      if (!wasWelcomed) {
        try {
          rt.onClientConnect?.(client.clientId);
        } catch {
          // Ignore connect observer error.
        }
      }

      return;
    }

    if (!client.welcomed) {
      // Ignore non-hello frames arriving before handshake completes.
      return;
    }

    switch (frame.type) {
      case 'submit': {
        handleSubmit(rt, client, frame);
        break;
      }
      case 'selection': {
        const snapshot: RemoteSelectionSnapshot = {
          bookmark: frame.bookmark,
          clientId: client.clientId,
          revision: frame.revision,
          selection: frame.selection,
        };

        if (!jsonEqual(client.selection, snapshot)) {
          client.selection = snapshot;
          rt.applyClientSelectionToHostEditor(
            client,
            { bookmark: frame.bookmark, selection: frame.selection },
            frame.revision
          );
          rt.emitSelectionEvent({
            clientId: client.clientId,
            selection: snapshot,
          });
        }
        break;
      }
      case 'dec-ack': {
        if (
          client.decInFlightSeq !== null &&
          frame.seq >= client.decInFlightSeq
        ) {
          client.decInFlightSeq = null;
          rt.flushClientDecorations(client);
        }
        break;
      }
      case 'rpc-request': {
        void handleRpc(rt, client, frame);
        break;
      }
      case 'resync': {
        sendSnapshot(rt, client, frame.reason, frame.resyncId);
        break;
      }
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Malformed message handling failed on host.';

    failClientWithError(rt, client, 'protocol-error', message, true);
  }
};
