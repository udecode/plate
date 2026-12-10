import type {
  DocumentChange,
  DocumentChangeJson,
} from '../core/change/document-change';
import type { SelectionBookmark } from '../core/selection-bookmark';
import type {
  AtomicDecoration,
  BlockReplaceDecoration,
  BlockWidgetDecoration,
  DecorationSource,
  InlineReplaceDecoration,
  InlineWidgetDecoration,
  MarkDecoration,
  NodeDecoration,
} from '../interfaces/decoration';
import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import type { EditorJsonObject, EditorJsonValue } from '../interfaces/json';
import type { EditorSelection } from '../interfaces/selection';
import type { SyncClock } from '../sync/wire/clock';
import type {
  MessagePortEventLike,
  MessagePortLike,
} from '../sync/wire/multi-tab-types';

export type {
  DocumentChangeJson,
  MessagePortEventLike,
  MessagePortLike,
  SyncClock,
};

/** Structural Node `worker_threads.MessagePort` / `Worker` shape accepted alongside DOM `MessagePortLike`. */
export type NodeMessagePortLike = Readonly<{
  close?: () => void;
  off: (
    event: 'close' | 'error' | 'exit' | 'message' | 'messageerror',
    listener: (...args: readonly unknown[]) => void
  ) => void;
  on: (
    event: 'close' | 'error' | 'exit' | 'message' | 'messageerror',
    listener: (...args: readonly unknown[]) => void
  ) => void;
  postMessage: (data: unknown) => void;
  start?: () => void;
}>;

/** Runtime-neutral port accepted by `RemoteEditorHost` and `RemoteEditorClient`. */
export type RemoteEditorPort = MessagePortLike | NodeMessagePortLike;

/** Machine-readable error codes emitted by remote editor transport, admission, and RPC boundaries. */
export type RemoteEditorErrorCode =
  | 'aborted'
  | 'closed'
  | 'conflict'
  | 'handler-error'
  | 'invalid-argument'
  | 'limit-exceeded'
  | 'method-not-found'
  | 'port-error'
  | 'protocol-error'
  | 'read-only'
  | 'refused'
  | 'schema-mismatch'
  | 'stale-base'
  | 'timeout';

/** Typed error thrown or emitted by `RemoteEditorHost`, `RemoteEditorClient`, and port adapters. */
export class RemoteEditorError extends Error {
  readonly code: RemoteEditorErrorCode;

  constructor(
    code: RemoteEditorErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'RemoteEditorError';
    this.code = code;
  }
}

/** Host-authoritative `#1` session-scoped record mutation streamed to clients when `syncSessionRecords` is enabled. */
export type RemoteSessionRecordOp =
  | Readonly<{ action: 'drop'; id: string; recordSet: string }>
  | Readonly<{
      action: 'put';
      id: string;
      recordSet: string;
      value: EditorJsonObject;
    }>;

/** Serializable widget descriptor hydrated into a rendered widget on the client via `renderWidget`. */
export type RemoteWidgetDescriptor = Readonly<{
  key: string;
  owner: string;
  payload?: EditorJsonValue;
  widgetType: string;
}>;

/** Serializable inline widget decoration emitted by a worker host. */
export type RemoteInlineWidgetDecoration = Omit<
  InlineWidgetDecoration,
  'render' | 'value'
> &
  Readonly<{ payload?: EditorJsonValue; widgetType: string }>;

/** Serializable block widget decoration emitted by a worker host. */
export type RemoteBlockWidgetDecoration = Omit<
  BlockWidgetDecoration,
  'render' | 'value'
> &
  Readonly<{ payload?: EditorJsonValue; widgetType: string }>;

/** Serializable inline or block widget decoration emitted by a worker host. */
export type RemoteWidgetDecoration =
  | RemoteBlockWidgetDecoration
  | RemoteInlineWidgetDecoration;

/** Serializable inline replace decoration emitted by a worker host. */
export type RemoteInlineReplaceDecoration = Omit<
  InlineReplaceDecoration,
  'render' | 'value'
> &
  Readonly<{ payload?: EditorJsonValue; widgetType?: string }>;

/** Serializable block replace decoration emitted by a worker host. */
export type RemoteBlockReplaceDecoration = Omit<
  BlockReplaceDecoration,
  'render' | 'value'
> &
  Readonly<{ payload?: EditorJsonValue; widgetType?: string }>;

/** Serializable inline or block replace decoration emitted by a worker host. */
export type RemoteReplaceDecoration =
  | RemoteBlockReplaceDecoration
  | RemoteInlineReplaceDecoration;

/** Complete serializable `#5` decoration union transmitted across worker boundaries. */
export type RemoteDecoration =
  | AtomicDecoration
  | MarkDecoration
  | NodeDecoration
  | RemoteReplaceDecoration
  | RemoteWidgetDecoration;

/** Input accepted by `RemoteEditorHost.setDecorations(owner, patch)`. */
export type RemoteDecorationPatchInput =
  | Readonly<{ decorations: readonly RemoteDecoration[]; mode: 'replace' }>
  | Readonly<{
      mode: 'patch';
      removeKeys?: readonly string[];
      upsert?: readonly RemoteDecoration[];
    }>;

/** Wire decoration patch scoped to a single decoration owner namespace. */
export type RemoteDecorationPatch =
  | Readonly<{
      decorations: readonly RemoteDecoration[];
      mode: 'replace';
      owner: string;
      revision?: number;
    }>
  | Readonly<{
      mode: 'patch';
      owner: string;
      removeKeys: readonly string[];
      revision?: number;
      upsert: readonly RemoteDecoration[];
    }>;

/** Full decoration state for one owner carried in `welcome` and `snapshot` frames. */
export type RemoteDecorationOwnerState = Readonly<{
  decorations: readonly RemoteDecoration[];
  owner: string;
  revision?: number;
}>;

/** Serializable `#23` selection and durable bookmark pair mirrored over the wire. */
export type RemoteSelectionPayload = Readonly<{
  bookmark: SelectionBookmark | null;
  selection: EditorSelection | null;
}>;

/** Authoritative snapshot of one connected client's mirrored `#23` selection on the host. */
export type RemoteSelectionSnapshot = RemoteSelectionPayload &
  Readonly<{
    clientId: string;
    revision: number;
  }>;

/** Event fired when a connected client updates or clears its mirrored selection on the host. */
export type RemoteSelectionEvent = Readonly<{
  clientId: string;
  selection: RemoteSelectionSnapshot | null;
}>;

/** Execution context supplied to a worker host RPC handler. */
export type RemoteEditorHandlerContext<
  TEditor extends Editor<any, any> = Editor,
  TArgs = unknown,
> = Readonly<{
  args: TArgs;
  clientId: string;
  editor: TEditor;
  readOnly: boolean;
  revision: number;
  setClientSelection: (selection: EditorSelection | null) => void;
}>;

/** Typed worker host RPC handler callable from connected `RemoteEditorClient` instances. */
export type RemoteEditorHandler<
  TEditor extends Editor<any, any> = Editor,
  TArgs = unknown,
  TResult = unknown,
> = (
  context: RemoteEditorHandlerContext<TEditor, TArgs>
) => Promise<TResult> | TResult;

/** Map of named RPC handlers registered on a `RemoteEditorHost`. */
export type RemoteEditorHandlerMap<TEditor extends Editor<any, any> = Editor> =
  Readonly<Record<string, RemoteEditorHandler<TEditor, any, any>>>;

/** Abstract RPC method signature map used to type `RemoteEditorClient.call`. */
export type RemoteEditorMethodShapes = Readonly<
  Record<string, Readonly<{ args?: unknown; result: unknown }>>
>;

/** Extract client-callable RPC method shapes from a `RemoteEditorHost` or handler map. */
export type RemoteEditorMethodShapesOf<
  THostOrHandlers extends
    | RemoteEditorHandlerMap<any>
    | RemoteEditorHost<any, any>,
> =
  THostOrHandlers extends RemoteEditorHost<any, infer THandlers>
    ? {
        readonly [K in keyof THandlers]: Readonly<{
          args: Parameters<THandlers[K]>[0]['args'];
          result: Awaited<ReturnType<THandlers[K]>>;
        }>;
      }
    : THostOrHandlers extends RemoteEditorHandlerMap<any>
      ? {
          readonly [K in keyof THostOrHandlers]: Readonly<{
            args: Parameters<THandlersFrom<THostOrHandlers>[K]>[0]['args'];
            result: Awaited<ReturnType<THandlersFrom<THostOrHandlers>[K]>>;
          }>;
        }
      : never;

type THandlersFrom<T> = T extends RemoteEditorHandlerMap<any> ? T : never;

/** Conditional rest-tuple requiring `args` whenever `undefined` does not extend `TArgs`. */
export type RemoteCallArgs<TArgs> = [undefined] extends [TArgs]
  ? [args?: TArgs, options?: RemoteCallOptions]
  : [args: TArgs, options?: RemoteCallOptions];

/** Options passed to `RemoteEditorHost.connect(port, options)`. */
export type ConnectRemoteClientOptions = Readonly<{
  clientId?: string;
  readOnly?: boolean;
}>;

/** Active client connection handle returned by `RemoteEditorHost.connect`. */
export type RemoteEditorConnection = Readonly<{
  readonly clientId: string;
  disconnect: () => void;
}>;

/** Resource and DoS bounds enforced by `RemoteEditorHost`. */
export type RemoteEditorHostLimits = Readonly<{
  maxClients?: number;
  maxDecorationsPerOwner?: number;
  maxHistoryEntries?: number;
  maxMessageBytes?: number;
}>;

/** Resource and DoS bounds enforced by `RemoteEditorClient`. */
export type RemoteEditorClientLimits = Readonly<{
  maxDecorationsPerOwner?: number;
  maxHeldCompositionBytes?: number;
  maxHeldCompositionEvents?: number;
  maxMessageBytes?: number;
  maxPendingBytes?: number;
  maxPendingChanges?: number;
}>;

/** Configuration options for `createRemoteEditorHost`. */
export type CreateRemoteEditorHostOptions<
  TEditor extends Editor<any, any> = Editor,
  THandlers extends RemoteEditorHandlerMap<TEditor> =
    RemoteEditorHandlerMap<TEditor>,
> = Readonly<{
  decorations?: ReadonlyArray<DecorationSource<TEditor>>;
  editor: TEditor;
  handlers?: THandlers;
  hostId?: string;
  limits?: RemoteEditorHostLimits;
  onClientConnect?: (clientId: string) => void;
  onClientDisconnect?: (clientId: string) => void;
  onError?: (error: RemoteEditorError) => void;
  port?: RemoteEditorPort;
  strictSchema?: boolean;
  syncSelectionToHost?: boolean | 'single-client';
  syncSessionRecords?: boolean;
}>;

/** Authoritative worker-side editor host streaming canonical deltas, decorations, selections, and RPCs. */
export type RemoteEditorHost<
  TEditor extends Editor<any, any> = Editor,
  THandlers extends RemoteEditorHandlerMap<TEditor> =
    RemoteEditorHandlerMap<TEditor>,
> = Readonly<{
  readonly _handlers?: THandlers;
  close: () => void;
  connect: (
    port: RemoteEditorPort,
    options?: ConnectRemoteClientOptions
  ) => RemoteEditorConnection;
  getClientSelection: (clientId: string) => RemoteSelectionSnapshot | null;
  readonly id: string;
  listClientSelections: () => ReadonlyMap<string, RemoteSelectionSnapshot>;
  registerDecorationSource: (source: DecorationSource<TEditor>) => () => void;
  readonly revision: number;
  setClientSelection: (
    clientId: string,
    selection: EditorSelection | null
  ) => void;
  setDecorations: (owner: string, patch: RemoteDecorationPatchInput) => void;
  subscribeSelections: (
    listener: (event: RemoteSelectionEvent) => void
  ) => () => void;
}>;

/** Lifecycle state of a `RemoteEditorClient`. */
export type RemoteEditorClientStatus =
  | 'closed'
  | 'connecting'
  | 'error'
  | 'ready';

/** Machine-readable reason why the host rejected an optimistic client submission. */
export type RemoteRejectCode =
  | 'conflict'
  | 'limit-exceeded'
  | 'read-only'
  | 'refused'
  | 'stale-base';

/** Notification delivered when the host rejects a submitted transaction. */
export type RemoteRejectEvent = Readonly<{
  code: RemoteRejectCode;
  message: string;
  revision: number;
  txSeq: number;
}>;

/** Notification delivered when optimistic rebase falls back to authoritative host convergence. */
export type RemoteConflictEvent = Readonly<{
  reason: string;
  revision: number;
  txSeq?: number;
}>;

/** Optional attribution and post-commit selection metadata for explicit `client.submit` calls. */
export type RemoteSubmitOptions = Readonly<{
  author?: string;
  origin?: string;
  selectionAfter?: EditorSelection | null;
}>;

/** Settled outcome returned by `RemoteEditorClient.submit`. */
export type RemoteSubmitResult =
  | Readonly<{ ok: true; revision: number; rewritten: boolean; txSeq: number }>
  | Readonly<{
      code: RemoteRejectCode;
      message: string;
      ok: false;
      revision: number;
      txSeq: number;
    }>;

/** Per-invocation timeout and cancellation options for `RemoteEditorClient.call`. */
export type RemoteCallOptions = Readonly<{
  signal?: AbortSignal;
  timeoutMs?: number;
}>;

/** Immutable state snapshot suitable for headless bridges and React `useSyncExternalStore`. */
export type RemoteEditorClientSnapshot = Readonly<{
  decorations: ReadonlyMap<string, readonly RemoteDecoration[]>;
  document: EditorDocumentValue | null;
  heldCompositionCount: number;
  pendingCount: number;
  revision: number;
  selection: EditorSelection | null;
  status: RemoteEditorClientStatus;
}>;

/** Configuration options for `createRemoteEditorClient`. */
export type CreateRemoteEditorClientOptions<
  TEditor extends Editor<any, any> = Editor,
  TWidget = never,
> = Readonly<{
  applyHostSelection?: boolean;
  clientId?: string;
  clock?: SyncClock;
  editor?: TEditor;
  limits?: RemoteEditorClientLimits;
  mirrorSelection?: boolean;
  onConflict?: (event: RemoteConflictEvent) => void;
  onError?: (error: RemoteEditorError) => void;
  onReject?: (event: RemoteRejectEvent) => void;
  port: RemoteEditorPort;
  renderWidget?: (descriptor: RemoteWidgetDescriptor) => TWidget;
  requestTimeoutMs?: number;
  strictSchema?: boolean;
  syncSessionRecords?: boolean;
}>;

/** UI-thread or headless remote editor client with optimistic local-echo queue and `#26` IME gate. */
export type RemoteEditorClient<
  TEditor extends Editor<any, any> = Editor,
  TWidget = never,
  THandlers extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
> = Readonly<{
  call: <K extends keyof THandlers & string>(
    method: K,
    ...rest: RemoteCallArgs<THandlers[K]['args']>
  ) => Promise<THandlers[K]['result']>;
  readonly clientId: string;
  close: () => void;
  readonly decorationSource: DecorationSource<TEditor, TWidget>;
  flush: () => Promise<void>;
  getSnapshot: () => RemoteEditorClientSnapshot;
  readonly ready: Promise<void>;
  resync: () => Promise<void>;
  readonly revision: number;
  setSelection: (selection: EditorSelection | null) => void;
  readonly status: RemoteEditorClientStatus;
  submit: (
    change: DocumentChange | DocumentChangeJson,
    options?: RemoteSubmitOptions
  ) => Promise<RemoteSubmitResult>;
  subscribe: (listener: () => void) => () => void;
}>;

/** Options for adapting a string-based bridge (React Native WebView, Electron IPC) into `RemoteEditorPort`. */
export type CreateJsonMessagePortOptions = Readonly<{
  close?: () => void;
  maxBytes?: number;
  onPeerClose?: (listener: () => void) => () => void;
  send: (serialized: string) => void;
  subscribe: (listener: (serialized: string) => void) => () => void;
}>;

/** Options for `createMemoryMessagePortPair`. */
export type CreateMemoryMessagePortPairOptions = Readonly<{
  clone?: boolean;
  clock?: SyncClock;
  delayMs?: number;
}>;

/** Connected in-process pair of `RemoteEditorPort` endpoints for deterministic testing and embedded hosts. */
export type MemoryMessagePortPair = Readonly<{
  clientPort: RemoteEditorPort;
  hostPort: RemoteEditorPort;
}>;

export type RemoteSessionRecordSnapshot = Readonly<
  Record<string, Readonly<Record<string, EditorJsonObject>>>
>;

/** @internal */
export type WorkerClientFrame =
  | Readonly<{
      channel: 'editor-worker-v1';
      clientId: string;
      initialDigest?: string;
      schemaFingerprint?: string;
      type: 'hello';
      version: 1;
    }>
  | Readonly<{
      author?: string;
      baseRevision: number;
      change: DocumentChangeJson;
      channel: 'editor-worker-v1';
      origin?: string;
      selectionAfter?: RemoteSelectionPayload | null;
      txSeq: number;
      type: 'submit';
      version: 1;
    }>
  | Readonly<{
      bookmark: SelectionBookmark | null;
      channel: 'editor-worker-v1';
      revision: number;
      selection: EditorSelection | null;
      type: 'selection';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      seq: number;
      type: 'dec-ack';
      version: 1;
    }>
  | Readonly<{
      args?: unknown;
      channel: 'editor-worker-v1';
      id: string;
      method: string;
      type: 'rpc-request';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      reason?: string;
      resyncId?: number;
      type: 'resync';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      type: 'bye';
      version: 1;
    }>;

/** @internal */
export type WorkerHostFrame =
  | Readonly<{
      channel: 'editor-worker-v1';
      connectionGen: number;
      hostId: string;
      hostInstanceId?: string;
      type: 'host-ready';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      clientId: string;
      connectionGen: number;
      decorations?: readonly RemoteDecorationOwnerState[];
      digest: string;
      document?: EditorDocumentValue;
      hostId: string;
      hostInstanceId?: string;
      lastSettledTxSeq: number;
      revision: number;
      schemaFingerprint: string;
      selection?: RemoteSelectionPayload | null;
      sessionRecords?: RemoteSessionRecordSnapshot;
      type: 'welcome';
      version: 1;
    }>
  | Readonly<{
      appliedChange?: DocumentChangeJson;
      channel: 'editor-worker-v1';
      digest?: string;
      noop?: boolean;
      revision: number;
      rewritten: boolean;
      sessionRecords?: readonly RemoteSessionRecordOp[];
      txSeq: number;
      type: 'ack';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      code: RemoteRejectCode;
      message: string;
      revision: number;
      txSeq: number;
      type: 'reject';
      version: 1;
    }>
  | Readonly<{
      change?: DocumentChangeJson;
      channel: 'editor-worker-v1';
      revision: number;
      sessionRecords?: readonly RemoteSessionRecordOp[];
      sourceClientId?: string;
      txSeq?: number;
      type: 'delta';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      connectionGen: number;
      decorations?: readonly RemoteDecorationOwnerState[];
      digest: string;
      document: EditorDocumentValue;
      lastSettledTxSeq: number;
      reason?: string;
      resyncId?: number;
      revision: number;
      sessionRecords?: RemoteSessionRecordSnapshot;
      type: 'snapshot';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      patches: readonly RemoteDecorationPatch[];
      revision: number;
      seq: number;
      type: 'decorations';
      version: 1;
    }>
  | Readonly<{
      bookmark: SelectionBookmark | null;
      channel: 'editor-worker-v1';
      revision: number;
      selection: EditorSelection | null;
      type: 'selection';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      errorCode?: RemoteEditorErrorCode;
      errorMessage?: string;
      id: string;
      ok: boolean;
      result?: unknown;
      revision: number;
      type: 'rpc-response';
      version: 1;
    }>
  | Readonly<{
      channel: 'editor-worker-v1';
      code: RemoteEditorErrorCode;
      fatal?: boolean;
      message: string;
      type: 'error';
      version: 1;
    }>;
