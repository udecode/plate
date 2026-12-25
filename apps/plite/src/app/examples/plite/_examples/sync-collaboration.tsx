'use client';

import { useEffect, useState } from 'react';

import { PeerPanel } from './sync-collaboration/peer-panel';
import {
  type ExampleRoom,
  PEERS,
  createExampleRoom,
} from './sync-collaboration/room';

const SyncCollaborationExample = () => {
  const [room, setRoom] = useState<ExampleRoom | null>(null);
  const [mounts, setMounts] = useState<Record<string, number>>({});

  useEffect(() => {
    const nextRoom = createExampleRoom();
    let active = true;

    queueMicrotask(() => {
      if (active) setRoom(nextRoom);
    });

    return () => {
      active = false;
      nextRoom.destroy();
    };
  }, []);

  if (!room) {
    return (
      <output className="flex min-h-screen items-center justify-center bg-muted text-sm text-muted-foreground">
        Starting a local collaboration room…
      </output>
    );
  }

  return (
    <main className="min-h-screen bg-muted px-4 py-5 text-foreground">
      <div className="mx-auto mb-4 max-w-7xl rounded-lg border border-border bg-card px-3 py-2 text-sm shadow-sm">
        <span className="font-medium">Claimed room schema: </span>
        <output
          data-schema-fingerprint={room.roomSchemaIdentity.fingerprint}
          data-test-id="sync-schema-room-claim"
        >
          {room.roomSchemaIdentity.id}@{room.roomSchemaIdentity.version}
        </output>
      </div>
      <div className="mx-auto grid max-w-7xl gap-4 lg:grid-cols-2">
        {PEERS.map((peer) => (
          <PeerPanel
            key={`${peer.id}:${mounts[peer.id] ?? 0}`}
            onRemount={() => {
              setMounts((current) => ({
                ...current,
                [peer.id]: (current[peer.id] ?? 0) + 1,
              }));
            }}
            peer={peer}
            room={room}
          />
        ))}
      </div>
    </main>
  );
};

export default SyncCollaborationExample;
