import type { WireEnvelopeV4 } from '../wire';

/** Peer participant registered on a local sync mesh hub. */
export interface MeshPeer {
  readonly id: string;
  readonly receive: (envelope: WireEnvelopeV4) => void;
}

/** In-memory deduplicating broadcast hub connecting mesh sync peers. */
export class SyncMeshHub {
  private readonly peers = new Map<string, { peer: MeshPeer }>();
  private readonly seenKeys = new Set<string>();

  join(peer: MeshPeer): () => void {
    const registration = { peer };
    this.peers.set(peer.id, registration);
    return () => {
      if (this.peers.get(peer.id) === registration) this.peers.delete(peer.id);
    };
  }

  broadcast(fromId: string, envelope: WireEnvelopeV4): void {
    const key = `${envelope.actorId}:${envelope.clientSeq}:${envelope.baseRevision}`;
    if (this.seenKeys.has(key)) return;
    this.seenKeys.add(key);
    for (const [id, { peer }] of this.peers) {
      if (id !== fromId) peer.receive(envelope);
    }
  }
}

/** Maximum batch count and byte size limits for mesh sync frames. */
export const MESH_FRAME_LIMITS = Object.freeze({
  maxEnvelopesPerBatch: 256,
  maxFrameBytes: 1_048_576,
});

/** Adapter exposing local oplog envelopes for peer-to-peer mesh synchronization. */
export interface OplogMeshSource {
  readonly applyRemote?: (
    envelopes: readonly WireEnvelopeV4[]
  ) => Promise<void> | void;
  readonly listEnvelopes: () =>
    | Promise<readonly WireEnvelopeV4[]>
    | readonly WireEnvelopeV4[];
}

/** Returns an oplog mesh source contract for mesh peer synchronization. */
export function createOplogMeshSource(
  source: OplogMeshSource
): OplogMeshSource {
  return source;
}

/** Bidirectional message transport used to exchange sync mesh payloads. */
export interface MeshTransport {
  readonly close?: () => void;
  readonly onMessage: (
    listener: (payload: Uint8Array | string) => void
  ) => () => void;
  readonly send: (payload: Uint8Array | string) => Promise<void> | void;
}

/** Wraps a WebRTC data channel as a sync mesh transport. */
export function dataChannelMeshTransport(channel: {
  readonly addEventListener?: (
    type: string,
    cb: (ev: { data: Uint8Array | string }) => void
  ) => void;
  readonly close?: () => void;
  readonly removeEventListener?: (
    type: string,
    cb: (ev: { data: Uint8Array | string }) => void
  ) => void;
  readonly send: (data: Uint8Array | string) => void;
}): MeshTransport {
  return {
    close: () => channel.close?.(),
    onMessage: (listener) => {
      const handler = (ev: { data: Uint8Array | string }) => listener(ev.data);
      channel.addEventListener?.('message', handler);
      return () => channel.removeEventListener?.('message', handler);
    },
    send: (payload) => {
      channel.send(payload);
    },
  };
}

/** Sends all envelopes from an oplog source across a mesh transport. */
export async function syncMeshPeer(
  source: OplogMeshSource,
  transport: MeshTransport
): Promise<Readonly<{ received: number; sent: number }>> {
  const envelopes = await source.listEnvelopes();
  let sent = 0;
  for (const env of envelopes) {
    await transport.send(JSON.stringify(env));
    sent += 1;
  }
  return { received: 0, sent };
}
