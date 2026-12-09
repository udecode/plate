/**
 * Standard frame-size limits (bytes) for mesh transports:
 * - `ble`: 244 bytes (BLE 4.2/5.x ATT_MTU=247 minus 3-byte ATT header)
 * - `webrtc`: 16,384 bytes (WebRTC SCTP conservative cross-browser message ceiling)
 * - `lan`: 65,536 bytes (LAN TCP/WebSocket frame ceiling)
 * - `min`: 200 bytes (hard protocol minimum)
 */
export const MESH_FRAME_LIMITS = Object.freeze({
  ble: 244,
  lan: 65_536,
  min: 200,
  webrtc: 16_384,
} as const);

/**
 * Abstract reliable, ordered, binary message-preserving duplex link for P2P and
 * server-to-server mesh synchronization (WebRTC SCTP, LAN sockets, BLE GATT,
 * MessagePort, or loopback).
 *
 * Every outbound `send(frame)` call is strictly bounded to `frame.byteLength <= frameSizeLimit`.
 * Transport-level message loss or corruption must close the link so callers can reconnect and resume.
 */
export type MeshTransport = Readonly<{
  close: (reason?: string) => void;
  /** Maximum binary frame size (bytes) guaranteed deliverable on this link (`>= 200`). */
  readonly frameSizeLimit: number;
  onClose?: (handler: (reason?: string) => void) => () => void;
  onMessage: (handler: (frame: Uint8Array) => void) => () => void;
  send: (frame: Uint8Array) => Promise<void> | void;
}>;

/** Structural WebRTC `RTCDataChannel` / binary `WebSocket` adapter target. */
export type MeshDataChannelLike = Readonly<{
  addEventListener: (
    type: 'close' | 'error' | 'message' | 'open',
    listener: (event: unknown) => void
  ) => void;
  bufferedAmount?: number;
  close: () => void;
  readyState: 'closed' | 'closing' | 'connecting' | 'open';
  removeEventListener: (
    type: 'close' | 'error' | 'message' | 'open',
    listener: (event: unknown) => void
  ) => void;
  send: (data: ArrayBuffer | Uint8Array) => void;
}>;

const assertValidFrameSizeLimit = (limit: number): number => {
  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < MESH_FRAME_LIMITS.min
  ) {
    throw new RangeError(
      `MeshTransport frameSizeLimit must be an integer >= ${MESH_FRAME_LIMITS.min} bytes.`
    );
  }

  return limit;
};

/**
 * Creates a connected in-memory pair of reliable, ordered binary `MeshTransport` endpoints
 * enforcing `frameSizeLimit` on every frame.
 */
export const loopbackMeshTransportPair = (
  options?: Readonly<{ frameSizeLimit?: number }>
): readonly [MeshTransport, MeshTransport] => {
  const frameSizeLimit = assertValidFrameSizeLimit(
    options?.frameSizeLimit ?? MESH_FRAME_LIMITS.webrtc
  );
  let closed = false;
  const handlersA = new Set<(frame: Uint8Array) => void>();
  const handlersB = new Set<(frame: Uint8Array) => void>();
  const closeHandlersA = new Set<(reason?: string) => void>();
  const closeHandlersB = new Set<(reason?: string) => void>();
  const pendingForA: Uint8Array[] = [];
  const pendingForB: Uint8Array[] = [];
  let flushingA = false;
  let flushingB = false;

  const drain = (
    queue: Uint8Array[],
    handlers: Set<(frame: Uint8Array) => void>,
    setFlushing: (v: boolean) => void
  ): void => {
    if (closed) {
      queue.length = 0;
      setFlushing(false);

      return;
    }
    while (queue.length > 0 && handlers.size > 0) {
      if (closed) break;
      const next = queue.shift();

      if (!next) break;

      for (const fn of [...handlers]) {
        fn(next);
      }
    }
    setFlushing(false);
  };

  const scheduleA = (): void => {
    if (flushingA || closed || handlersA.size === 0) return;
    flushingA = true;
    queueMicrotask(() =>
      drain(pendingForA, handlersA, (v) => {
        flushingA = v;
      })
    );
  };

  const scheduleB = (): void => {
    if (flushingB || closed || handlersB.size === 0) return;
    flushingB = true;
    queueMicrotask(() =>
      drain(pendingForB, handlersB, (v) => {
        flushingB = v;
      })
    );
  };

  const closeBoth = (reason?: string): void => {
    if (closed) return;
    closed = true;
    pendingForA.length = 0;
    pendingForB.length = 0;
    for (const fn of [...closeHandlersA]) fn(reason);
    for (const fn of [...closeHandlersB]) fn(reason);
  };

  const makeEndpoint = (side: 'a' | 'b'): MeshTransport => {
    const ownHandlers = side === 'a' ? handlersA : handlersB;
    const ownCloseHandlers = side === 'a' ? closeHandlersA : closeHandlersB;
    const peerQueue = side === 'a' ? pendingForB : pendingForA;
    const schedulePeer = side === 'a' ? scheduleB : scheduleA;
    const scheduleOwn = side === 'a' ? scheduleA : scheduleB;

    return Object.freeze({
      close: closeBoth,
      frameSizeLimit,
      onClose: (handler: (reason?: string) => void) => {
        ownCloseHandlers.add(handler);
        if (closed) queueMicrotask(() => handler());

        return () => {
          ownCloseHandlers.delete(handler);
        };
      },
      onMessage: (handler: (frame: Uint8Array) => void) => {
        ownHandlers.add(handler);
        scheduleOwn();

        return () => {
          ownHandlers.delete(handler);
        };
      },
      send: (frame: Uint8Array) => {
        if (closed) {
          throw new Error('Cannot send on a closed MeshTransport.');
        }
        if (frame.byteLength > frameSizeLimit) {
          throw new RangeError(
            `MeshTransport frame (${frame.byteLength} bytes) exceeds frameSizeLimit (${frameSizeLimit} bytes).`
          );
        }
        peerQueue.push(frame.slice());
        schedulePeer();
      },
    });
  };

  return Object.freeze([makeEndpoint('a'), makeEndpoint('b')] as const);
};

/**
 * Wraps a WebRTC `RTCDataChannel` or binary `WebSocket` as a `MeshTransport`.
 * Defaults `frameSizeLimit` to `MESH_FRAME_LIMITS.webrtc` (`16_384` bytes).
 */
export const dataChannelMeshTransport = (
  channel: MeshDataChannelLike,
  options?: Readonly<{ frameSizeLimit?: number }>
): MeshTransport => {
  const frameSizeLimit = assertValidFrameSizeLimit(
    options?.frameSizeLimit ?? MESH_FRAME_LIMITS.webrtc
  );
  const messageHandlers = new Set<(frame: Uint8Array) => void>();
  const closeHandlers = new Set<(reason?: string) => void>();
  let closed = channel.readyState === 'closed';

  const onChannelMessage = (event: unknown): void => {
    if (closed) return;
    const raw =
      event && typeof event === 'object' && 'data' in event
        ? event.data
        : event;
    let bytes: Uint8Array | null = null;

    if (raw instanceof Uint8Array) {
      bytes = raw;
    } else if (raw instanceof ArrayBuffer) {
      bytes = new Uint8Array(raw);
    } else if (ArrayBuffer.isView(raw)) {
      bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    }
    if (!bytes) return;
    for (const fn of [...messageHandlers]) fn(bytes);
  };

  const onChannelClose = (): void => {
    if (closed) return;
    closed = true;
    channel.removeEventListener('message', onChannelMessage);
    channel.removeEventListener('close', onChannelClose);
    channel.removeEventListener('error', onChannelClose);
    for (const fn of [...closeHandlers]) fn('channel-closed');
  };

  channel.addEventListener('message', onChannelMessage);
  channel.addEventListener('close', onChannelClose);
  channel.addEventListener('error', onChannelClose);

  return Object.freeze({
    close: (reason?: string) => {
      if (closed) return;
      closed = true;
      channel.removeEventListener('message', onChannelMessage);
      channel.removeEventListener('close', onChannelClose);
      channel.removeEventListener('error', onChannelClose);
      try {
        channel.close();
      } catch {
        // Ignore close errors on already-closing channels.
      }
      for (const fn of [...closeHandlers]) fn(reason);
    },
    frameSizeLimit,
    onClose: (handler: (reason?: string) => void) => {
      closeHandlers.add(handler);
      if (closed) queueMicrotask(() => handler('channel-closed'));

      return () => {
        closeHandlers.delete(handler);
      };
    },
    onMessage: (handler: (frame: Uint8Array) => void) => {
      messageHandlers.add(handler);

      return () => {
        messageHandlers.delete(handler);
      };
    },
    send: (frame: Uint8Array) => {
      if (
        closed ||
        channel.readyState === 'closed' ||
        channel.readyState === 'closing'
      ) {
        throw new Error('Cannot send on a closed MeshDataChannel.');
      }
      if (frame.byteLength > frameSizeLimit) {
        throw new RangeError(
          `MeshTransport frame (${frame.byteLength} bytes) exceeds frameSizeLimit (${frameSizeLimit} bytes).`
        );
      }
      channel.send(frame);
    },
  });
};

// Internal PMESH1 binary framing + bounded fragmentation (<= frameSizeLimit)

// ASCII 'P'
const PMESH_MAGIC = 0x50;
const FLAG_FRAGMENTED = 0x80;
const FLAG_LAST = 0x40;
const TYPE_MASK = 0x3f;
export const PMESH_HEADER_BYTES = 6;

export const MeshWireMsgType = {
  Auth: 2,
  ControlApplyDone: 5,
  Done: 9,
  Error: 10,
  Hello: 1,
  Meta: 4,
  PayloadChunk: 8,
  PayloadReq: 7,
  Rbsr: 3,
} as const;

type MeshWireMsgTypeValue =
  (typeof MeshWireMsgType)[keyof typeof MeshWireMsgType];

type FramedMeshMessage = Readonly<{
  payload: Uint8Array;
  type: MeshWireMsgTypeValue;
}>;

export type FramedMeshChannel = Readonly<{
  close: (reason?: string) => void;
  readonly frameSizeLimit: number;
  receive: (timeoutMs?: number) => Promise<FramedMeshMessage>;
  send: (type: MeshWireMsgTypeValue, payload: Uint8Array) => Promise<void>;
  setNegotiatedLimit: (limit: number) => void;
  stats: () => Readonly<{
    bytesReceived: number;
    bytesSent: number;
    framesReceived: number;
    framesSent: number;
  }>;
}>;

/**
 * Wraps a `MeshTransport` with ordered `PMESH1` binary framing and bounded
 * fragmentation/reassembly so logical messages (including `hello`, `auth`,
 * `LengthyAuthorisedEntry` metadata, Negentropy frames, and payload chunks)
 * never exceed `negotiatedFrameSizeLimit` even on 244-byte BLE links.
 */
export const createFramedMeshChannel = (
  transport: MeshTransport,
  options?: Readonly<{
    maxLogicalMessageBytes?: number;
    signal?: AbortSignal;
  }>
): FramedMeshChannel => {
  let effectiveLimit = assertValidFrameSizeLimit(transport.frameSizeLimit);
  const maxLogicalMessageBytes =
    options?.maxLogicalMessageBytes ?? 4 * 1024 * 1024;
  let sendSeq = 0;
  let bytesSent = 0;
  let bytesReceived = 0;
  let framesSent = 0;
  let framesReceived = 0;
  let closedReason: string | null = null;

  let activeFragSeq: number | null = null;
  let activeFragType: MeshWireMsgTypeValue | null = null;
  let activeFragExpectedIdx = 0;
  let activeFragParts: Uint8Array[] = [];
  let activeFragBytes = 0;

  const inboundQueue: FramedMeshMessage[] = [];
  let pendingWaiter: Readonly<{
    reject: (err: Error) => void;
    resolve: (msg: FramedMeshMessage) => void;
  }> | null = null;

  const failChannel = (reason: string): void => {
    if (closedReason !== null) return;
    closedReason = reason;
    if (pendingWaiter) {
      const w = pendingWaiter;

      pendingWaiter = null;
      w.reject(new Error(`Mesh channel closed: ${reason}`));
    }
  };

  const deliverLogical = (msg: FramedMeshMessage): void => {
    if (pendingWaiter) {
      const w = pendingWaiter;

      pendingWaiter = null;
      w.resolve(msg);
    } else {
      inboundQueue.push(msg);
    }
  };

  const stopMessage = transport.onMessage((frame) => {
    if (closedReason !== null) return;
    framesReceived += 1;
    bytesReceived += frame.byteLength;

    if (frame.byteLength < PMESH_HEADER_BYTES || frame[0] !== PMESH_MAGIC) {
      failChannel('invalid-frame-header');
      transport.close('invalid-frame-header');

      return;
    }
    const flagsAndType = frame[1];
    const isFrag = (flagsAndType & FLAG_FRAGMENTED) !== 0;
    const isLast = (flagsAndType & FLAG_LAST) !== 0;
    const msgType = (flagsAndType & TYPE_MASK) as MeshWireMsgTypeValue;
    const seq = (frame[2] << 8) | frame[3];
    const fragIdx = (frame[4] << 8) | frame[5];
    const body = frame.subarray(PMESH_HEADER_BYTES);

    if (!isFrag) {
      if (activeFragSeq !== null) {
        failChannel('interleaved-fragment');
        transport.close('interleaved-fragment');

        return;
      }
      if (body.byteLength > maxLogicalMessageBytes) {
        failChannel('message-too-large');
        transport.close('message-too-large');

        return;
      }
      deliverLogical({ payload: body.slice(), type: msgType });

      return;
    }

    if (activeFragSeq === null) {
      if (fragIdx !== 0) {
        failChannel('unexpected-fragment-index');
        transport.close('unexpected-fragment-index');

        return;
      }
      activeFragSeq = seq;
      activeFragType = msgType;
      activeFragExpectedIdx = 1;
      activeFragParts = [body.slice()];
      activeFragBytes = body.byteLength;
    } else {
      if (
        seq !== activeFragSeq ||
        msgType !== activeFragType ||
        fragIdx !== activeFragExpectedIdx
      ) {
        failChannel('fragment-sequence-mismatch');
        transport.close('fragment-sequence-mismatch');

        return;
      }
      activeFragParts.push(body.slice());
      activeFragBytes += body.byteLength;
      activeFragExpectedIdx += 1;
    }

    if (activeFragBytes > maxLogicalMessageBytes) {
      failChannel('fragmented-message-too-large');
      transport.close('fragmented-message-too-large');

      return;
    }

    if (isLast) {
      const assembled = new Uint8Array(activeFragBytes);
      let pos = 0;

      for (const part of activeFragParts) {
        assembled.set(part, pos);
        pos += part.byteLength;
      }
      const completedType = activeFragType;

      activeFragSeq = null;
      activeFragType = null;
      activeFragExpectedIdx = 0;
      activeFragParts = [];
      activeFragBytes = 0;
      deliverLogical({ payload: assembled, type: completedType });
    }
  });

  const stopClose = transport.onClose?.((reason) => {
    failChannel(reason ?? 'transport-closed');
  });

  const onAbort = (): void => {
    failChannel('aborted');
    transport.close('aborted');
  };

  if (options?.signal) {
    if (options.signal.aborted) {
      onAbort();
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  const cleanup = (): void => {
    stopMessage();
    stopClose?.();
    options?.signal?.removeEventListener('abort', onAbort);
  };

  const getClosedReason = (): string | null => closedReason;

  const send = async (
    type: MeshWireMsgTypeValue,
    payload: Uint8Array
  ): Promise<void> => {
    const initialClosed = getClosedReason();

    if (initialClosed !== null) {
      throw new Error(`Mesh channel closed: ${initialClosed}`);
    }
    const maxBody = effectiveLimit - PMESH_HEADER_BYTES;

    if (maxBody <= 0) {
      throw new RangeError(
        'Negotiated frameSizeLimit too small for PMESH1 header.'
      );
    }
    const seq = sendSeq & 0xff_ff;

    sendSeq = (sendSeq + 1) & 0xff_ff;

    if (payload.byteLength <= maxBody) {
      const frame = new Uint8Array(PMESH_HEADER_BYTES + payload.byteLength);

      frame[0] = PMESH_MAGIC;
      frame[1] = FLAG_LAST | (type & TYPE_MASK);
      frame[2] = (seq >>> 8) & 0xff;
      frame[3] = seq & 0xff;
      frame[4] = 0;
      frame[5] = 0;
      frame.set(payload, PMESH_HEADER_BYTES);
      framesSent += 1;
      bytesSent += frame.byteLength;
      await transport.send(frame);

      return;
    }

    const totalChunks = Math.ceil(payload.byteLength / maxBody);

    if (totalChunks > 0xff_ff) {
      throw new RangeError(
        'Logical message exceeds PMESH1 maximum fragment count.'
      );
    }
    for (let idx = 0; idx < totalChunks; idx += 1) {
      const currentClosedReason = getClosedReason();

      if (currentClosedReason !== null) {
        throw new Error(`Mesh channel closed: ${currentClosedReason}`);
      }
      const start = idx * maxBody;
      const end = Math.min(start + maxBody, payload.byteLength);
      const slice = payload.subarray(start, end);
      const isLast = idx + 1 === totalChunks;
      const frame = new Uint8Array(PMESH_HEADER_BYTES + slice.byteLength);

      frame[0] = PMESH_MAGIC;
      frame[1] =
        FLAG_FRAGMENTED | (isLast ? FLAG_LAST : 0) | (type & TYPE_MASK);
      frame[2] = (seq >>> 8) & 0xff;
      frame[3] = seq & 0xff;
      frame[4] = (idx >>> 8) & 0xff;
      frame[5] = idx & 0xff;
      frame.set(slice, PMESH_HEADER_BYTES);
      framesSent += 1;
      bytesSent += frame.byteLength;
      await transport.send(frame);
    }
  };

  const receive = (timeoutMs = 30_000): Promise<FramedMeshMessage> => {
    const queued = inboundQueue.shift();

    if (queued !== undefined) {
      return Promise.resolve(queued);
    }
    if (closedReason !== null) {
      return Promise.reject(new Error(`Mesh channel closed: ${closedReason}`));
    }

    return new Promise<FramedMeshMessage>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              if (pendingWaiter) {
                pendingWaiter = null;
                failChannel('timeout');
                transport.close('timeout');
                reject(new Error('Mesh channel receive timed out.'));
              }
            }, timeoutMs)
          : null;

      pendingWaiter = {
        reject: (err) => {
          if (timer !== null) clearTimeout(timer);
          reject(err);
        },
        resolve: (msg) => {
          if (timer !== null) clearTimeout(timer);
          resolve(msg);
        },
      };
    });
  };

  return Object.freeze({
    close: (reason?: string) => {
      cleanup();
      failChannel(reason ?? 'closed');
    },
    get frameSizeLimit() {
      return effectiveLimit;
    },
    receive,
    send,
    setNegotiatedLimit: (limit: number) => {
      effectiveLimit = Math.min(
        effectiveLimit,
        assertValidFrameSizeLimit(limit)
      );
    },
    stats: () =>
      Object.freeze({
        bytesReceived,
        bytesSent,
        framesReceived,
        framesSent,
      }),
  });
};
