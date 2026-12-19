import type { DocumentValue, Editor, Range, Step } from '../../core';

export type SyncClock = number;

export type RemoteEditorErrorCode =
  | 'CLOSED'
  | 'INVALID_MESSAGE'
  | 'METHOD_NOT_FOUND'
  | 'TIMEOUT';

export class RemoteEditorError extends Error {
  readonly code: RemoteEditorErrorCode;

  constructor(code: RemoteEditorErrorCode, message: string) {
    super(message);
    this.name = 'RemoteEditorError';
    this.code = code;
  }
}

export type MessagePortEventLike = Readonly<{ data: unknown }>;

export type MessagePortLike = Readonly<{
  addEventListener?: (
    type: 'message',
    listener: (event: MessagePortEventLike) => void
  ) => void;
  close?: () => void;
  postMessage: (data: unknown) => void;
  removeEventListener?: (
    type: 'message',
    listener: (event: MessagePortEventLike) => void
  ) => void;
  start?: () => void;
}>;

export type NodeMessagePortLike = Readonly<{
  close?: () => void;
  off?: (type: 'message', listener: (data: unknown) => void) => void;
  on: (type: 'message', listener: (data: unknown) => void) => void;
  postMessage: (data: unknown) => void;
}>;

export type RemoteEditorPort = Readonly<{
  close: () => void;
  onMessage: (listener: (data: unknown) => void) => () => void;
  postMessage: (data: unknown) => void;
}>;

export type CreateJsonMessagePortOptions = Readonly<{
  port: MessagePortLike | NodeMessagePortLike;
}>;

export function createJsonMessagePort(
  options: CreateJsonMessagePortOptions
): RemoteEditorPort {
  const { port } = options;
  return {
    close() {
      port.close?.();
    },
    onMessage(listener) {
      if ('on' in port && typeof port.on === 'function') {
        const handler = (raw: unknown) => {
          listener(typeof raw === 'string' ? JSON.parse(raw) : raw);
        };
        port.on('message', handler);
        return () => port.off?.('message', handler);
      }
      const domPort = port as MessagePortLike;
      const handler = (event: MessagePortEventLike) => {
        const raw = event.data;
        listener(typeof raw === 'string' ? JSON.parse(raw) : raw);
      };
      domPort.addEventListener?.('message', handler);
      domPort.start?.();
      return () => domPort.removeEventListener?.('message', handler);
    },
    postMessage(data) {
      port.postMessage(JSON.stringify(data));
    },
  };
}

export type CreateMemoryMessagePortPairOptions = Readonly<{
  asyncDelivery?: boolean;
}>;

export type MemoryMessagePortPair = Readonly<{
  client: RemoteEditorPort;
  host: RemoteEditorPort;
}>;

export function createMemoryMessagePortPair(
  options: CreateMemoryMessagePortPairOptions = {}
): MemoryMessagePortPair {
  const clientListeners = new Set<(data: unknown) => void>();
  const hostListeners = new Set<(data: unknown) => void>();
  let closed = false;

  const deliver = (
    targets: Set<(data: unknown) => void>,
    data: unknown
  ): void => {
    if (closed) return;
    const cloned = JSON.parse(JSON.stringify(data));
    const emit = () => {
      if (closed) return;
      for (const listener of targets) listener(cloned);
    };
    if (options.asyncDelivery === false) {
      emit();
    } else {
      queueMicrotask(emit);
    }
  };

  return {
    client: {
      close() {
        closed = true;
        clientListeners.clear();
        hostListeners.clear();
      },
      onMessage(listener) {
        clientListeners.add(listener);
        return () => clientListeners.delete(listener);
      },
      postMessage(data) {
        deliver(hostListeners, data);
      },
    },
    host: {
      close() {
        closed = true;
        clientListeners.clear();
        hostListeners.clear();
      },
      onMessage(listener) {
        hostListeners.add(listener);
        return () => hostListeners.delete(listener);
      },
      postMessage(data) {
        deliver(clientListeners, data);
      },
    },
  };
}

export type DocumentChangeJson = Readonly<{
  revision: number;
  steps: readonly Step[];
}>;

export type RemoteSelectionPayload = Readonly<{
  selection: Range | null;
}>;

export type RemoteSelectionSnapshot = RemoteSelectionPayload &
  Readonly<{ revision: number }>;

export type RemoteSelectionEvent = RemoteSelectionPayload &
  Readonly<{ revision: number }>;
export type RemoteSessionRecordOp = Readonly<{
  key: string;
  op: 'delete' | 'set';
  value?: unknown;
}>;

export type RemoteRejectCode = 'CONFLICT' | 'INVALID' | 'REJECTED';
export type RemoteRejectEvent = Readonly<{
  code: RemoteRejectCode;
  message?: string;
}>;
export type RemoteConflictEvent = Readonly<{
  localRevision: number;
  remoteRevision: number;
}>;

export type RemoteWidgetDescriptor = Readonly<{
  kind: string;
  props?: Readonly<Record<string, unknown>>;
}>;
export type RemoteInlineWidgetDecoration = Readonly<{
  kind: 'inline-widget';
  widget: RemoteWidgetDescriptor;
}>;
export type RemoteBlockWidgetDecoration = Readonly<{
  kind: 'block-widget';
  widget: RemoteWidgetDescriptor;
}>;
export type RemoteInlineReplaceDecoration = Readonly<{
  kind: 'inline-replace';
  range: Range;
}>;
export type RemoteBlockReplaceDecoration = Readonly<{
  kind: 'block-replace';
  range: Range;
}>;
export type RemoteReplaceDecoration =
  | RemoteBlockReplaceDecoration
  | RemoteInlineReplaceDecoration;
export type RemoteWidgetDecoration =
  | RemoteBlockWidgetDecoration
  | RemoteInlineWidgetDecoration;
export type RemoteDecoration = RemoteReplaceDecoration | RemoteWidgetDecoration;

export type RemoteDecorationOwnerState = Readonly<{
  decorations: readonly RemoteDecoration[];
  owner: string;
}>;
export type RemoteDecorationPatch = Readonly<{
  decorations: readonly RemoteDecoration[];
  owner: string;
}>;
export type RemoteDecorationPatchInput = Readonly<{
  decorations: readonly RemoteDecoration[];
  owner: string;
}>;

export type RemoteEditorMethodShapes = Record<
  string,
  Readonly<{ args: readonly unknown[]; result: unknown }>
>;
export type RemoteEditorMethodShapesOf<T> = T extends RemoteEditorMethodShapes
  ? T
  : RemoteEditorMethodShapes;
export type RemoteCallArgs<
  TMethods extends RemoteEditorMethodShapes,
  K extends keyof TMethods,
> = TMethods[K]['args'];
export type RemoteCallOptions = Readonly<{ timeoutMs?: number }>;

export type RemoteEditorHandlerContext = Readonly<{ editor: Editor }>;
export type RemoteEditorHandler<
  TArgs extends readonly unknown[] = readonly unknown[],
  TResult = unknown,
> = (
  ctx: RemoteEditorHandlerContext,
  ...args: TArgs
) => Promise<TResult> | TResult;
export type RemoteEditorHandlerMap<
  TMethods extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
> = {
  readonly [K in keyof TMethods]: RemoteEditorHandler<
    TMethods[K]['args'],
    TMethods[K]['result']
  >;
};

export type RemoteEditorHostLimits = Readonly<{ maxPendingCalls?: number }>;
export type RemoteEditorClientLimits = Readonly<{ maxPendingCalls?: number }>;
export type RemoteEditorClientStatus = 'closed' | 'connected' | 'connecting';

export type RemoteEditorClientSnapshot = Readonly<{
  revision: number;
  status: RemoteEditorClientStatus;
  value: DocumentValue;
}>;

export type RemoteSubmitOptions = Readonly<{ origin?: string }>;
export type RemoteSubmitResult = Readonly<{
  accepted: boolean;
  revision: number;
}>;

export type ConnectRemoteClientOptions = Readonly<{
  port: RemoteEditorPort;
}>;

export type CreateRemoteEditorHostOptions<
  TMethods extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
> = Readonly<{
  editor: Editor;
  handlers?: Partial<RemoteEditorHandlerMap<TMethods>>;
  limits?: RemoteEditorHostLimits;
}>;

export type RemoteEditorConnection = Readonly<{
  close: () => void;
}>;

export type RemoteEditorHost<
  _TMethods extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
> = Readonly<{
  attach: (port: RemoteEditorPort) => RemoteEditorConnection;
  close: () => void;
}>;

export function createRemoteEditorHost<
  TMethods extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
>(
  options: CreateRemoteEditorHostOptions<TMethods>
): RemoteEditorHost<TMethods> {
  const connections = new Set<() => void>();
  let revision = 0;

  return {
    attach(port) {
      const handleMessage = async (msg: unknown) => {
        if (!msg || typeof msg !== 'object') return;
        const req = msg as {
          args?: unknown[];
          id?: string;
          method?: string;
          type?: string;
        };
        if (req.type === 'snapshot') {
          port.postMessage({
            id: req.id,
            result: { revision, value: options.editor.read.value() },
            type: 'response',
          });
          return;
        }
        if (req.type === 'call' && req.method) {
          const handler = options.handlers?.[req.method] as
            | ((ctx: RemoteEditorHandlerContext, ...args: unknown[]) => unknown)
            | undefined;
          if (!handler) {
            port.postMessage({
              code: 'METHOD_NOT_FOUND',
              error: `Unknown remote method "${req.method}"`,
              id: req.id,
              type: 'error',
            });
            return;
          }
          try {
            const result = await handler(
              { editor: options.editor },
              ...(req.args ?? [])
            );
            revision += 1;
            port.postMessage({ id: req.id, result, type: 'response' });
          } catch (error) {
            port.postMessage({
              code: 'INVALID_MESSAGE',
              error: error instanceof Error ? error.message : String(error),
              id: req.id,
              type: 'error',
            });
          }
        }
      };
      const unsub = port.onMessage((msg) => {
        void handleMessage(msg);
      });
      const close = () => {
        unsub();
        port.close();
        connections.delete(close);
      };
      connections.add(close);
      return { close };
    },
    close() {
      for (const close of [...connections]) {
        try {
          close();
        } catch {
          connections.delete(close);
        }
      }
    },
  };
}

export type CreateRemoteEditorClientOptions = Readonly<{
  limits?: RemoteEditorClientLimits;
  port: RemoteEditorPort;
}>;

export type RemoteEditorClient<
  TMethods extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
> = Readonly<{
  call: <K extends keyof TMethods & string>(
    method: K,
    ...args: RemoteCallArgs<TMethods, K>
  ) => Promise<TMethods[K]['result']>;
  close: () => void;
  snapshot: () => Promise<RemoteEditorClientSnapshot>;
}>;

export function createRemoteEditorClient<
  TMethods extends RemoteEditorMethodShapes = RemoteEditorMethodShapes,
>(options: CreateRemoteEditorClientOptions): RemoteEditorClient<TMethods> {
  let seq = 0;
  let closed = false;
  const pending = new Map<
    string,
    { reject: (err: Error) => void; resolve: (value: any) => void }
  >();

  const { port } = options;
  const unsub = port.onMessage((msg) => {
    if (!msg || typeof msg !== 'object') return;
    const res = msg as {
      code?: RemoteEditorErrorCode;
      error?: string;
      id?: string;
      result?: unknown;
      type?: string;
    };
    if (!res.id) return;
    const entry = pending.get(res.id);
    if (!entry) return;
    pending.delete(res.id);
    if (res.type === 'error') {
      entry.reject(
        new RemoteEditorError(
          res.code ?? 'INVALID_MESSAGE',
          res.error ?? 'Remote error'
        )
      );
    } else {
      entry.resolve(res.result);
    }
  });

  const request = (payload: Record<string, unknown>) =>
    new Promise<any>((resolve, reject) => {
      if (closed) {
        reject(new RemoteEditorError('CLOSED', 'Remote client is closed'));
        return;
      }
      seq += 1;
      const id = String(seq);
      pending.set(id, { reject, resolve });
      port.postMessage({ ...payload, id });
    });

  return {
    call(method, ...args) {
      return request({ args, method, type: 'call' });
    },
    close() {
      closed = true;
      unsub();
      port.close();
      for (const entry of pending.values()) {
        entry.reject(
          new RemoteEditorError('CLOSED', 'Remote client was closed')
        );
      }
      pending.clear();
    },
    async snapshot() {
      const res = (await request({ type: 'snapshot' })) as {
        revision: number;
        value: DocumentValue;
      };
      return {
        revision: res.revision,
        status: closed ? 'closed' : 'connected',
        value: res.value,
      };
    },
  };
}
