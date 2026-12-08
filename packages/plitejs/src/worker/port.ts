import { cloneValue } from '../core/clone';
import { systemClock } from '../sync/wire/clock';
import {
  type CreateJsonMessagePortOptions,
  type CreateMemoryMessagePortPairOptions,
  type MemoryMessagePortPair,
  type MessagePortEventLike,
  type MessagePortLike,
  type NodeMessagePortLike,
  RemoteEditorError,
  type RemoteEditorPort,
} from './types';

const DEFAULT_JSON_PORT_MAX_BYTES = 4 * 1024 * 1024;

type ExtendedDomPort = MessagePortLike &
  Readonly<{
    addEventListener: (
      type: 'close' | 'error' | 'message' | 'messageerror',
      listener: (event: unknown) => void
    ) => void;
    removeEventListener: (
      type: 'close' | 'error' | 'message' | 'messageerror',
      listener: (event: unknown) => void
    ) => void;
  }>;

const isDomPort = (port: RemoteEditorPort): port is MessagePortLike =>
  typeof (port as MessagePortLike).addEventListener === 'function' &&
  typeof (port as MessagePortLike).removeEventListener === 'function';

const isNodePort = (port: RemoteEditorPort): port is NodeMessagePortLike =>
  typeof (port as NodeMessagePortLike).on === 'function' &&
  typeof (port as NodeMessagePortLike).off === 'function';

const utf8ByteLength = (text: string): number => {
  let bytes = 0;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);

    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7_ff) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);

      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
};

/** @internal */
export type BoundRemotePort = Readonly<{
  detach: () => void;
  post: (data: unknown) => boolean;
}>;

/**
 * Bind a DOM `MessagePort`/`Worker` or Node `worker_threads` port through one
 * normalized lifecycle, routing `message`, `messageerror`, `error`, `close`,
 * `exit`, and synchronous `postMessage` failures into idempotent handlers.
 *
 * @internal
 */
export const bindRemoteEditorPort = (
  port: RemoteEditorPort,
  handlers: Readonly<{
    onClose: (reason?: string) => void;
    onError: (error: RemoteEditorError) => void;
    onMessage: (data: unknown) => void;
    onMessageError: () => void;
  }>
): BoundRemotePort => {
  let detached = false;
  let closed = false;

  const triggerClose = (reason?: string) => {
    if (closed) return;
    closed = true;
    handlers.onClose(reason);
  };

  const domMessage = (event: MessagePortEventLike) => {
    if (detached) return;
    handlers.onMessage(event?.data);
  };

  const domMessageError = () => {
    if (detached) return;
    handlers.onMessageError();
  };

  const domError = (event: unknown) => {
    if (detached) return;
    const message =
      event instanceof Error
        ? event.message
        : typeof event === 'object' &&
            event !== null &&
            'message' in event &&
            typeof (event as { message?: unknown }).message === 'string'
          ? (event as { message: string }).message
          : 'Remote editor port error.';

    handlers.onError(new RemoteEditorError('port-error', message));
  };

  const domClose = () => {
    if (detached) return;
    triggerClose('port-closed');
  };

  const nodeMessage = (data: unknown) => {
    if (detached) return;
    handlers.onMessage(data);
  };

  const nodeError = (err: unknown) => {
    if (detached) return;
    const message =
      err instanceof Error ? err.message : 'Remote editor port error.';

    handlers.onError(
      new RemoteEditorError('port-error', message, {
        cause: err instanceof Error ? err : undefined,
      })
    );
  };

  const nodeClose = () => {
    if (detached) return;
    triggerClose('port-closed');
  };

  const nodeExit = (code: unknown) => {
    if (detached) return;
    const exitCode =
      typeof code === 'number' || typeof code === 'string' ? code : 0;

    triggerClose(`worker-exit:${exitCode}`);
  };

  const useDom = isDomPort(port);
  const useNode = isNodePort(port);

  if (!useDom && !useNode) {
    throw new RemoteEditorError(
      'invalid-argument',
      'Remote editor port must implement addEventListener/removeEventListener or on/off.'
    );
  }

  if (useDom) {
    const domPort = port as ExtendedDomPort;

    domPort.addEventListener('message', domMessage);
    domPort.addEventListener('messageerror', domMessageError);
    try {
      domPort.addEventListener('error', domError);
    } catch {
      // Some strict MessagePort shims only accept message/messageerror.
    }
    try {
      domPort.addEventListener('close', domClose);
    } catch {
      // Optional close event (MessagePort / custom JSON bridges).
    }
    // Node worker_threads.MessagePort implements both EventTarget and EventEmitter;
    // attach close/exit on Node emitter only when present so peer termination is observed.
    if (useNode) {
      port.on('close', nodeClose);
      port.on('exit', nodeExit);
    }
  } else {
    port.on('message', nodeMessage);
    port.on('messageerror', domMessageError);
    port.on('error', nodeError);
    port.on('close', nodeClose);
    port.on('exit', nodeExit);
  }
  port.start?.();

  const detach = () => {
    if (detached) return;
    detached = true;

    if (useDom) {
      const domPort = port as ExtendedDomPort;

      try {
        domPort.removeEventListener('message', domMessage);
        domPort.removeEventListener('messageerror', domMessageError);
      } catch {
        // Ignore teardown errors on already-disposed ports.
      }
      try {
        domPort.removeEventListener('error', domError);
      } catch {
        // Ignore optional listener teardown.
      }
      try {
        domPort.removeEventListener('close', domClose);
      } catch {
        // Ignore optional listener teardown.
      }
      if (useNode) {
        try {
          port.off('close', nodeClose);
          port.off('exit', nodeExit);
        } catch {
          // Ignore teardown errors.
        }
      }
    } else {
      try {
        port.off('message', nodeMessage);
        port.off('messageerror', domMessageError);
        port.off('error', nodeError);
        port.off('close', nodeClose);
        port.off('exit', nodeExit);
      } catch {
        // Ignore teardown errors.
      }
    }
  };

  const post = (data: unknown): boolean => {
    if (detached || closed) return false;

    try {
      port.postMessage(data);

      return true;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to post message to remote editor port.';

      handlers.onError(
        new RemoteEditorError('port-error', message, {
          cause: error instanceof Error ? error : undefined,
        })
      );
      triggerClose('post-failed');

      return false;
    }
  };

  return { detach, post };
};

/**
 * Adapt a string-based bridge (React Native `WebView`, Electron IPC, or text socket)
 * into a bounded `RemoteEditorPort`.
 */
export const createJsonMessagePort = (
  options: CreateJsonMessagePortOptions
): RemoteEditorPort => {
  const maxBytes = options.maxBytes ?? DEFAULT_JSON_PORT_MAX_BYTES;

  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new RemoteEditorError(
      'invalid-argument',
      'createJsonMessagePort maxBytes must be a positive finite number.'
    );
  }

  const messageListeners = new Set<(event: MessagePortEventLike) => void>();
  const messageErrorListeners = new Set<
    (event: MessagePortEventLike) => void
  >();
  const closeListeners = new Set<(event: MessagePortEventLike) => void>();

  let closed = false;
  let unsubscribePeerClose: (() => void) | null = null;
  let unsubscribeMessages: (() => void) | null = null;

  const releaseSubscriptions = () => {
    unsubscribeMessages?.();
    unsubscribeMessages = null;
    unsubscribePeerClose?.();
    unsubscribePeerClose = null;
  };

  const notifyClose = () => {
    if (closed) return;
    closed = true;
    releaseSubscriptions();
    for (const listener of [...closeListeners]) {
      listener({});
    }
  };

  const handleSerialized = (serialized: string) => {
    if (closed) return;
    if (
      typeof serialized !== 'string' ||
      utf8ByteLength(serialized) > maxBytes
    ) {
      for (const listener of [...messageErrorListeners]) {
        listener({});
      }

      return;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(serialized);
    } catch {
      for (const listener of [...messageErrorListeners]) {
        listener({});
      }

      return;
    }

    for (const listener of [...messageListeners]) {
      listener({ data: parsed });
    }
  };

  const ensureSubscribed = () => {
    if (closed) return;
    if (!unsubscribeMessages) {
      unsubscribeMessages = options.subscribe(handleSerialized);
    }
    if (options.onPeerClose && !unsubscribePeerClose) {
      unsubscribePeerClose = options.onPeerClose(() => {
        notifyClose();
      });
    }
  };

  const releaseIfIdle = () => {
    if (
      messageListeners.size === 0 &&
      messageErrorListeners.size === 0 &&
      closeListeners.size === 0
    ) {
      releaseSubscriptions();
    }
  };

  const port: ExtendedDomPort = {
    addEventListener(type, listener) {
      if (type === 'message') {
        messageListeners.add(listener);
        ensureSubscribed();
      } else if (type === 'messageerror') {
        messageErrorListeners.add(listener);
        ensureSubscribed();
      } else if (type === 'close') {
        closeListeners.add(listener);
        ensureSubscribed();
      }
    },
    close() {
      if (closed) return;
      notifyClose();
      options.close?.();
    },
    postMessage(data) {
      if (closed) {
        throw new RemoteEditorError('closed', 'JSON message port is closed.');
      }

      const serialized = JSON.stringify(data);

      if (
        typeof serialized !== 'string' ||
        utf8ByteLength(serialized) > maxBytes
      ) {
        throw new RemoteEditorError(
          'limit-exceeded',
          `Serialized JSON frame exceeds maxBytes (${maxBytes}).`
        );
      }
      options.send(serialized);
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        messageListeners.delete(listener);
      } else if (type === 'messageerror') {
        messageErrorListeners.delete(listener);
      } else if (type === 'close') {
        closeListeners.delete(listener);
      }
      releaseIfIdle();
    },
    start() {
      // Messages flow immediately once subscribed.
    },
  };

  return port;
};

/**
 * Create a connected in-process pair of `RemoteEditorPort` endpoints with optional
 * structured cloning and configurable deterministic delivery latency.
 */
export const createMemoryMessagePortPair = (
  options: CreateMemoryMessagePortPairOptions = {}
): MemoryMessagePortPair => {
  const shouldClone = options.clone ?? true;
  const delayMs = options.delayMs ?? 0;
  const clock = options.clock ?? systemClock;

  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new RemoteEditorError(
      'invalid-argument',
      'createMemoryMessagePortPair delayMs must be a non-negative finite number.'
    );
  }

  type EndpointState = {
    closed: boolean;
    closeListeners: Set<(event: MessagePortEventLike) => void>;
    messageErrorListeners: Set<(event: MessagePortEventLike) => void>;
    messageListeners: Set<(event: MessagePortEventLike) => void>;
    peer: EndpointState | null;
    queue: unknown[];
    started: boolean;
    timers: Set<() => void>;
  };

  const createState = (): EndpointState => ({
    closed: false,
    closeListeners: new Set(),
    messageErrorListeners: new Set(),
    messageListeners: new Set(),
    peer: null,
    queue: [],
    started: false,
    timers: new Set(),
  });

  const left = createState();
  const right = createState();

  left.peer = right;
  right.peer = left;

  const deliver = (target: EndpointState, payload: unknown) => {
    if (target.closed) return;
    if (!target.started || target.messageListeners.size === 0) {
      target.queue.push(payload);

      return;
    }
    for (const listener of [...target.messageListeners]) {
      listener({ data: payload });
    }
  };

  const flushQueue = (state: EndpointState) => {
    if (!state.started || state.closed || state.messageListeners.size === 0) {
      return;
    }
    while (state.queue.length > 0 && !state.closed) {
      const next = state.queue.shift();

      for (const listener of [...state.messageListeners]) {
        listener({ data: next });
      }
    }
  };

  const buildPort = (state: EndpointState): ExtendedDomPort => ({
    addEventListener(type, listener) {
      if (type === 'message') {
        state.messageListeners.add(listener);
        if (state.started) flushQueue(state);
      } else if (type === 'messageerror') {
        state.messageErrorListeners.add(listener);
      } else if (type === 'close') {
        state.closeListeners.add(listener);
      }
    },
    close() {
      if (state.closed) return;
      state.closed = true;
      for (const cancel of state.timers) cancel();
      state.timers.clear();
      state.queue.length = 0;

      const { peer } = state;

      if (peer && !peer.closed) {
        peer.closed = true;
        for (const cancel of peer.timers) cancel();
        peer.timers.clear();
        peer.queue.length = 0;
        for (const listener of [...peer.closeListeners]) {
          listener({});
        }
      }
    },
    postMessage(data) {
      if (state.closed || !state.peer || state.peer.closed) return;

      const payload = shouldClone ? cloneValue(data) : data;
      const target = state.peer;

      if (delayMs > 0) {
        const cancel = clock.wait(delayMs, () => {
          state.timers.delete(cancel);
          deliver(target, payload);
        });

        state.timers.add(cancel);
      } else {
        queueMicrotask(() => {
          deliver(target, payload);
        });
      }
    },
    removeEventListener(type, listener) {
      if (type === 'message') {
        state.messageListeners.delete(listener);
      } else if (type === 'messageerror') {
        state.messageErrorListeners.delete(listener);
      } else if (type === 'close') {
        state.closeListeners.delete(listener);
      }
    },
    start() {
      if (state.started) return;
      state.started = true;
      flushQueue(state);
    },
  });

  return {
    clientPort: buildPort(left),
    hostPort: buildPort(right),
  };
};
