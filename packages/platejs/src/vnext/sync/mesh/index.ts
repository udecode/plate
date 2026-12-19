import type { WireEnvelopeV4 } from '../wire';

export interface MeshPeer {
  readonly id: string;
  readonly receive: (envelope: WireEnvelopeV4) => void;
}

export class SyncMeshHub {
  private readonly peers = new Map<string, MeshPeer>();
  private readonly seenKeys = new Set<string>();

  join(peer: MeshPeer): () => void {
    this.peers.set(peer.id, peer);
    return () => {
      this.peers.delete(peer.id);
    };
  }

  broadcast(fromId: string, envelope: WireEnvelopeV4): void {
    const key = `${envelope.actorId}:${envelope.clientSeq}:${envelope.baseRevision}`;
    if (this.seenKeys.has(key)) return;
    this.seenKeys.add(key);
    for (const [id, peer] of this.peers) {
      if (id !== fromId) peer.receive(envelope);
    }
  }
}

export const MESH_FRAME_LIMITS = Object.freeze({
  maxEnvelopesPerBatch: 256,
  maxFrameBytes: 1_048_576,
});

export interface OplogMeshSource {
  readonly applyRemote?: (
    envelopes: readonly WireEnvelopeV4[]
  ) => Promise<void> | void;
  readonly listEnvelopes: () =>
    | Promise<readonly WireEnvelopeV4[]>
    | readonly WireEnvelopeV4[];
}

export function createOplogMeshSource(
  source: OplogMeshSource
): OplogMeshSource {
  return source;
}

export interface MeshTransport {
  readonly close?: () => void;
  readonly onMessage: (
    listener: (payload: Uint8Array | string) => void
  ) => () => void;
  readonly send: (payload: Uint8Array | string) => Promise<void> | void;
}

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
