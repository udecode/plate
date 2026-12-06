import {
  getMultiTabHostInternal,
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
  type MultiTabMuxDial,
  type MultiTabMuxSocket,
  type MultiTabResourceHost,
} from './multi-tab-types';
import { SYNC_WEBSOCKET_PROTOCOL } from './protocol';
import type { Dial } from './transport';

/** Wire prefix for virtual-channel multiplexed frames (`m:o`, `m:d`, `m:c`). */
export const SYNC_MUX_PREFIX = 'm:';

/** Hard per-physical-socket cap on simultaneously open virtual channels. */
export const SYNC_MAX_MUX_CHANNELS = 512;

const CHANNEL_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export type ParsedMuxFrame =
  | Readonly<{ ch: string; kind: 'open'; meta: string }>
  | Readonly<{ ch: string; data: string; kind: 'data' }>
  | Readonly<{ ch: string; code?: number; kind: 'close' }>;

export const isValidMuxChannelId = (ch: string): boolean =>
  CHANNEL_ID_PATTERN.test(ch);

export const encodeMuxOpen = (ch: string, metaJson: string): string =>
  `${SYNC_MUX_PREFIX}o:${ch}:${metaJson}`;

export const encodeMuxData = (ch: string, data: string): string =>
  `${SYNC_MUX_PREFIX}d:${ch}:${data}`;

export const encodeMuxClose = (ch: string, code?: number): string =>
  code === undefined
    ? `${SYNC_MUX_PREFIX}c:${ch}`
    : `${SYNC_MUX_PREFIX}c:${ch}:${code}`;

export const parseMuxFrame = (text: string): ParsedMuxFrame | null => {
  if (!text.startsWith(SYNC_MUX_PREFIX) || text.length < 5) return null;
  const kindChar = text.charAt(2);

  if (text.charAt(3) !== ':') return null;

  if (kindChar === 'c') {
    const rest = text.slice(4);
    const sep = rest.indexOf(':');

    if (sep === -1) {
      return isValidMuxChannelId(rest) ? { ch: rest, kind: 'close' } : null;
    }
    const ch = rest.slice(0, sep);

    if (!isValidMuxChannelId(ch)) return null;
    const rawCode = rest.slice(sep + 1);
    const code = Number(rawCode);

    if (!Number.isSafeInteger(code) || code < 0) return null;

    return { ch, code, kind: 'close' };
  }

  if (kindChar === 'o' || kindChar === 'd') {
    const sep = text.indexOf(':', 4);

    if (sep === -1) return null;
    const ch = text.slice(4, sep);

    if (!isValidMuxChannelId(ch)) return null;
    const payload = text.slice(sep + 1);

    return kindChar === 'o'
      ? { ch, kind: 'open', meta: payload }
      : { ch, data: payload, kind: 'data' };
  }

  return null;
};

/** Options for `mountMultiTabSocket`. */
export type MountMultiTabSocketOptions = Readonly<{
  /** Elected coordinator or `SharedWorker` host owning the physical multiplexed socket. */
  host: MultiTabResourceHost;
  /** Optional namespace discriminator when mounting multiple distinct upstream URLs on one host (default `'default'`). */
  namespace?: string;
  /** Factory opening ONE physical text-frame multiplexed socket on the leader or `SharedWorker`. */
  openSocket: MultiTabMuxDial;
}>;

type MuxOpenRpcPayload = Readonly<{
  ch: string;
  meta: string;
}>;

type MuxFramePayload = Readonly<{
  ch: string;
  data: string;
}>;

type MuxClosePayload = Readonly<{
  ch: string;
  code?: number;
}>;

type MuxDownlinkEvent =
  | Readonly<{ ch: string; kind: 'open' }>
  | Readonly<{ ch: string; data: string; kind: 'data' }>
  | Readonly<{ ch: string; code?: number; kind: 'close' }>;

const muxServiceKey = (namespace: string): string => `mux-socket:${namespace}`;
const muxOpenMethod = (namespace: string): string => `mux:open:${namespace}`;
const muxSendTopic = (namespace: string): string => `mux:send:${namespace}`;
const muxCloseTopic = (namespace: string): string => `mux:close:${namespace}`;
const muxDownlinkTopic = (namespace: string): string =>
  `mux:downlink:${namespace}`;

/**
 * Creates a browser/standard WebSocket `MultiTabMuxDial` using `editor-sync.1`.
 * Mount with `mountMultiTabSocket` or pass to `coordinatedSyncTransport` / `coordinatedWorkspaceTransport`.
 */
export const webSocketMuxDial =
  (url: string): MultiTabMuxDial =>
  (events) => {
    let closed = false;
    const ws = new WebSocket(url, [SYNC_WEBSOCKET_PROTOCOL]);

    ws.addEventListener('open', () => {
      if (!closed) events.open();
    });
    ws.addEventListener('close', (event) => {
      if (!closed) {
        closed = true;
        events.closed(event.code);
      }
    });
    ws.addEventListener('message', (event) => {
      if (!closed && typeof event.data === 'string') {
        events.text(event.data);
      }
    });

    return {
      close: () => {
        if (closed) return;
        closed = true;
        ws.close();
      },
      send: (data) => {
        if (!closed && ws.readyState === WebSocket.OPEN) {
          ws.send(data);
        }
      },
    };
  };

/**
 * Mounts ONE physical multiplexed socket (`openSocket`) on a `MultiTabCoordinator`
 * or `MultiTabWorkerHost` so N tabs across M rooms share one upstream connection
 * while each tab retains its own isolated server peer.
 */
export const mountMultiTabSocket = (
  options: MountMultiTabSocketOptions
): (() => void) => {
  const namespace = options.namespace ?? 'default';
  const internal = getMultiTabHostInternal(options.host);
  const serviceKey = muxServiceKey(namespace);
  const downlinkTopic = muxDownlinkTopic(namespace);

  return internal.mountService(serviceKey, (ctx) => {
    let physical: MultiTabMuxSocket | null = null;
    let physicalOpen = false;
    let physicalClosed = false;
    const pendingOpens: Array<Readonly<{ ch: string; meta: string }>> = [];
    const channels = new Map<
      string,
      Readonly<{ meta: string; ownerTabId: string }>
    >();

    const closeAllVirtualChannels = (code?: number): void => {
      const entries = [...channels.entries()];

      channels.clear();
      pendingOpens.length = 0;
      for (const [ch, info] of entries) {
        ctx.sendToTab<MuxDownlinkEvent>(info.ownerTabId, downlinkTopic, {
          ch,
          ...(code === undefined ? {} : { code }),
          kind: 'close',
        });
      }
    };

    const ensurePhysicalSocket = (): void => {
      if (physical || physicalClosed || ctx.signal.aborted) return;
      physicalOpen = false;
      let openedSync = false;
      let closedSync = false;
      let closedSyncCode: number | undefined;
      let sock: MultiTabMuxSocket | null = null;

      const handleOpen = () => {
        if (
          physicalClosed ||
          ctx.signal.aborted ||
          !physical ||
          physical !== sock
        ) {
          return;
        }
        physicalOpen = true;
        const queued = pendingOpens.splice(0);

        for (const item of queued) {
          if (!channels.has(item.ch)) continue;
          physical.send(encodeMuxOpen(item.ch, item.meta));
          const owner = channels.get(item.ch);

          if (owner) {
            ctx.sendToTab<MuxDownlinkEvent>(owner.ownerTabId, downlinkTopic, {
              ch: item.ch,
              kind: 'open',
            });
          }
        }
      };

      const handleClosed = (code?: number) => {
        if (physical !== sock) return;
        physical = null;
        physicalOpen = false;
        closeAllVirtualChannels(code);
      };

      sock = options.openSocket({
        closed: (code) => {
          if (sock === null) {
            closedSync = true;
            closedSyncCode = code;

            return;
          }
          handleClosed(code);
        },
        open: () => {
          if (sock === null) {
            openedSync = true;

            return;
          }
          handleOpen();
        },
        text: (raw) => {
          if (physicalClosed || ctx.signal.aborted || physical !== sock) return;
          const parsed = parseMuxFrame(raw);

          if (!parsed) return;
          const owner = channels.get(parsed.ch);

          if (!owner) return;
          if (parsed.kind === 'data') {
            ctx.sendToTab<MuxDownlinkEvent>(owner.ownerTabId, downlinkTopic, {
              ch: parsed.ch,
              data: parsed.data,
              kind: 'data',
            });
          } else if (parsed.kind === 'close') {
            channels.delete(parsed.ch);
            ctx.sendToTab<MuxDownlinkEvent>(owner.ownerTabId, downlinkTopic, {
              ch: parsed.ch,
              ...(parsed.code === undefined ? {} : { code: parsed.code }),
              kind: 'close',
            });
          }
        },
      });
      physical = sock;
      if (closedSync) {
        handleClosed(closedSyncCode);
      } else if (openedSync) {
        handleOpen();
      }
    };

    const unregOpen = ctx.registerHandler<MuxOpenRpcPayload, { ok: true }>(
      muxOpenMethod(namespace),
      (payload, rpcCtx) => {
        if (!payload || !isValidMuxChannelId(payload.ch)) {
          throw new MultiTabCoordinatorError(
            'invalid-argument',
            'Invalid multiplexed channel ID.'
          );
        }
        const existing = channels.get(payload.ch);

        if (existing && existing.ownerTabId !== rpcCtx.senderId) {
          throw new MultiTabCoordinatorError(
            'invalid-argument',
            `Multiplexed channel "${payload.ch}" is owned by another tab.`
          );
        }
        if (!existing && channels.size >= SYNC_MAX_MUX_CHANNELS) {
          throw new MultiTabCoordinatorError(
            'rpc-error',
            `Exceeded maximum multiplexed channels (${SYNC_MAX_MUX_CHANNELS}).`
          );
        }
        channels.set(payload.ch, {
          meta: payload.meta,
          ownerTabId: rpcCtx.senderId,
        });
        try {
          ensurePhysicalSocket();
        } catch (error) {
          if (!existing) {
            channels.delete(payload.ch);
          }
          throw error;
        }
        if (physical && physicalOpen) {
          physical.send(encodeMuxOpen(payload.ch, payload.meta));
          ctx.sendToTab<MuxDownlinkEvent>(rpcCtx.senderId, downlinkTopic, {
            ch: payload.ch,
            kind: 'open',
          });
        } else if (physical) {
          pendingOpens.push({ ch: payload.ch, meta: payload.meta });
        } else {
          channels.delete(payload.ch);
          throw new MultiTabCoordinatorError(
            'rpc-error',
            'Multiplexed physical socket closed during open.'
          );
        }

        return { ok: true };
      }
    );

    const unsubSend =
      internal.subscribeTabMessages?.<MuxFramePayload>(
        muxSendTopic(namespace),
        ({ payload, senderId }) => {
          if (!payload || !physical || !physicalOpen) return;
          const owner = channels.get(payload.ch);

          if (!owner || owner.ownerTabId !== senderId) return;
          physical.send(encodeMuxData(payload.ch, payload.data));
        }
      ) ?? (() => {});

    const unsubClose =
      internal.subscribeTabMessages?.<MuxClosePayload>(
        muxCloseTopic(namespace),
        ({ payload, senderId }) => {
          if (!payload) return;
          const owner = channels.get(payload.ch);

          if (!owner || owner.ownerTabId !== senderId) return;
          channels.delete(payload.ch);
          if (physical && physicalOpen) {
            physical.send(encodeMuxClose(payload.ch, payload.code));
          }
          if (channels.size === 0 && physical) {
            const current = physical;

            physical = null;
            physicalOpen = false;
            try {
              current.close();
            } catch {
              // Ignore close errors.
            }
          }
        }
      ) ?? (() => {});

    const unsubDisconnect = ctx.onTabDisconnect((deadTabId) => {
      for (const [ch, owner] of [...channels.entries()]) {
        if (owner.ownerTabId !== deadTabId) continue;
        channels.delete(ch);
        if (physical && physicalOpen) {
          physical.send(encodeMuxClose(ch));
        }
      }
      if (channels.size === 0 && physical) {
        const current = physical;

        physical = null;
        physicalOpen = false;
        try {
          current.close();
        } catch {
          // Ignore close errors.
        }
      }
    });

    return () => {
      physicalClosed = true;
      unregOpen();
      unsubSend();
      unsubClose();
      unsubDisconnect();
      closeAllVirtualChannels();
      const current = physical;

      physical = null;
      physicalOpen = false;
      try {
        current?.close();
      } catch {
        // Ignore close errors.
      }
    };
  });
};

let nextChannelCounter = 0;

const mintMuxChannelId = (): string => {
  nextChannelCounter += 1;
  const cryptoObj = (
    globalThis as Readonly<{
      crypto?: Readonly<{
        getRandomValues?: (arr: Uint8Array) => Uint8Array;
      }>;
    }>
  ).crypto;
  let hex = '';

  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(6);

    cryptoObj.getRandomValues(bytes);
    for (const b of bytes) {
      hex += b.toString(16).padStart(2, '0');
    }
  } else {
    hex = Math.floor(Math.random() * 0xff_ff_ff_ff_ff_ff)
      .toString(16)
      .padStart(12, '0');
  }

  return `c-${hex}-${nextChannelCounter}`;
};

/**
 * Internal helper creating a virtual-channel `Dial` routed through a
 * `MultiTabCoordinator`'s mounted physical multiplexed socket.
 */
export const createCoordinatedMuxDial = (
  options: Readonly<{
    coordinator: MultiTabCoordinator;
    meta: string;
    namespace?: string;
    openSocket?: MultiTabMuxDial;
  }>
): Dial => {
  const namespace = options.namespace ?? 'default';
  const internal = getMultiTabHostInternal(options.coordinator);

  if (options.openSocket && !internal.hasService(muxServiceKey(namespace))) {
    mountMultiTabSocket({
      host: options.coordinator,
      namespace,
      openSocket: options.openSocket,
    });
  }

  return (events) => {
    const ch = mintMuxChannelId();
    const initialStatus = options.coordinator.status();
    let closed = false;
    let opened = false;
    let boundEpoch =
      initialStatus.role === 'leader' || initialStatus.role === 'follower'
        ? initialStatus.epoch
        : 0;
    let boundLeaderId: string | null =
      initialStatus.role === 'leader' || initialStatus.role === 'follower'
        ? initialStatus.leaderId
        : null;
    let boundAttachGen = internal.attachmentGeneration?.() ?? 0;
    const openAbort = new AbortController();
    const queuedFrames: string[] = [];

    const tearDown = (
      notifyClosed: boolean,
      code?: number,
      sendLeaderClose = false
    ) => {
      if (closed) return;
      closed = true;
      openAbort.abort();
      if (sendLeaderClose) {
        internal.sendToLeader?.<MuxClosePayload>(muxCloseTopic(namespace), {
          ch,
        });
      }
      unsubDownlink();
      unsubStatus();
      unsubResume();
      queuedFrames.length = 0;
      if (notifyClosed) {
        events.closed(code);
      }
    };

    const unsubDownlink =
      internal.subscribeLeaderTopic?.<MuxDownlinkEvent>(
        muxDownlinkTopic(namespace),
        (msg) => {
          if (closed) return;
          const { payload } = msg;

          if (!payload || payload.ch !== ch) return;
          if (payload.kind === 'open') {
            if (!opened) {
              opened = true;
              boundEpoch = msg.epoch;
              boundLeaderId = msg.leaderId;
              boundAttachGen =
                internal.attachmentGeneration?.() ?? boundAttachGen;
              events.open();
              const pending = queuedFrames.splice(0);

              for (const frame of pending) {
                if (closed) break;
                internal.sendToLeader?.<MuxFramePayload>(
                  muxSendTopic(namespace),
                  { ch, data: frame }
                );
              }
            }
          } else if (payload.kind === 'data') {
            if (!opened) {
              opened = true;
              boundEpoch = msg.epoch;
              boundLeaderId = msg.leaderId;
              boundAttachGen =
                internal.attachmentGeneration?.() ?? boundAttachGen;
              events.open();
            }
            events.text(payload.data);
          } else if (payload.kind === 'close') {
            tearDown(true, payload.code);
          }
        }
      ) ?? (() => {});

    const unsubStatus = options.coordinator.subscribeStatus((status) => {
      if (closed) return;
      if (status.role === 'closed') {
        tearDown(true);

        return;
      }
      const currentGen = internal.attachmentGeneration?.() ?? 0;

      if (
        boundEpoch === 0 &&
        (status.role === 'leader' || status.role === 'follower')
      ) {
        boundEpoch = status.epoch;
        boundLeaderId = status.leaderId;
        boundAttachGen = currentGen;

        return;
      }
      if (
        status.role === 'electing' ||
        (boundEpoch > 0 &&
          (status.epoch !== boundEpoch || status.leaderId !== boundLeaderId)) ||
        (boundAttachGen > 0 && currentGen !== boundAttachGen)
      ) {
        // Leader, epoch, or attachment changed (opened or still opening); close so transport redials cleanly.
        const sameLeaderEpochBump =
          status.leaderId !== null && status.leaderId === boundLeaderId;

        tearDown(true, undefined, sameLeaderEpochBump);
      }
    });

    const unsubResume =
      internal.onResume?.(() => {
        if (!closed) {
          tearDown(true);
        }
      }) ?? (() => {});

    void internal
      .request?.<MuxOpenRpcPayload, { ok: true }>(
        muxOpenMethod(namespace),
        { ch, meta: options.meta },
        { retryOnFailover: false, signal: openAbort.signal }
      )
      .then(() => {
        if (closed) {
          internal.sendToLeader?.<MuxClosePayload>(muxCloseTopic(namespace), {
            ch,
          });
        }
      })
      .catch(() => {
        tearDown(true);
      });

    return {
      close: () => {
        if (closed) return;
        tearDown(false, undefined, true);
      },
      send: (data) => {
        if (closed) return;
        if (!opened) {
          queuedFrames.push(data);

          return;
        }
        internal.sendToLeader?.<MuxFramePayload>(muxSendTopic(namespace), {
          ch,
          data,
        });
      },
    };
  };
};
