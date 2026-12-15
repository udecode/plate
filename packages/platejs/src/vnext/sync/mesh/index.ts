import type { WireEnvelopeV4 } from '../protocol';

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
