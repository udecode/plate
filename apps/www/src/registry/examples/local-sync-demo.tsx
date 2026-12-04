'use client';

import { RefreshCwIcon, UnplugIcon } from 'lucide-react';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  createE2eeRoom,
  E2eeRoomConsole,
} from '@/registry/components/editor/e2ee-room-console';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { LocalSyncStatusBar } from '@/registry/components/editor/local-sync-status';
import { RecoveryKitSheet } from '@/registry/components/editor/recovery-kit-sheet';
import {
  LOCAL_SYNC_DEVICES,
  LOCAL_SYNC_DOCS,
  LOCAL_SYNC_WINDOW_PATH,
  LOCAL_SYNC_WINDOW_TEXT,
} from '@/registry/examples/values/local-sync-value';

const boot = async () => {
  // One blind relay and one key epoch chain per linked doc; the Laptop is the room admin.
  const room = await createE2eeRoom({
    devices: LOCAL_SYNC_DEVICES,
    docs: LOCAL_SYNC_DOCS,
    mount: (doc, sync) =>
      createEditor({
        initialValue: structuredClone(doc.value),
        plugins: [...BasicNodesKit, ...ListKit, sync],
      }),
    spaceId: 'ridge-ops',
  });
  // Both devices go offline and each sets a different transfer window in the Field Brief.
  const [brief] = room.docs;

  for (const { edit, editor, id } of brief.devices) {
    room.setOffline(id, true);
    const at = {
      offset: LOCAL_SYNC_WINDOW_TEXT.length,
      path: [...LOCAL_SYNC_WINDOW_PATH],
    };
    editor.update((tx) => tx.text.insert(edit, { at }));
  }
  await Promise.all(brief.devices.map((d) => d.editor.api.localSync.flush()));

  return room;
};

type Room = Awaited<ReturnType<typeof boot>>;

export default function LocalSyncDemo(): React.ReactNode {
  const [room, setRoom] = React.useState<Room>();
  const [docId, setDocId] = React.useState<string>(LOCAL_SYNC_DOCS[0].docId);
  const [online, setOnline] = React.useState({ ipad: false, laptop: false });
  const [syncing, setSyncing] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const ready = boot();
    void ready.then((next) => active && setRoom(next));
    return () => {
      active = false;
      void ready.then((next) => next.destroy());
    };
  }, []);

  if (!room) return null;
  const doc = room.docs.find((d) => d.docId === docId) ?? room.docs[0];
  // Devices flush in order: syncing Field iPad first lands its edit on the Laptop as a cold-merge conflict.
  const connect = (ids: ReadonlyArray<'ipad' | 'laptop'>, next: boolean) => {
    setSyncing(true);
    void (async () => {
      for (const id of ids) room.setOffline(id, !next);
      const patch = Object.fromEntries(ids.map((id) => [id, next]));
      setOnline((prev) => ({ ...prev, ...patch }));
      if (!next) return;
      for (const id of ids) {
        for (const { devices } of room.docs) {
          await devices.find((d) => d.id === id)?.editor.api.localSync.flush();
        }
      }
    })().finally(() => setSyncing(false));
  };

  return (
    <div className="mx-auto w-full max-w-5xl p-4" data-local-sync-demo="">
      <div className="overflow-hidden rounded-xl border border-border bg-background">
        <E2eeRoomConsole
          activeDocId={doc.docId}
          adminOnline={online.laptop}
          newDevice={{ deviceId: 'ops-tablet', name: 'Ops tablet' }}
          onActiveDocChange={setDocId}
          onSync={() => connect(['ipad', 'laptop'], true)}
          room={room}
          syncing={syncing}
        >
          <RecoveryKitSheet
            phrase={room.recovery.phrase}
            spaceId={room.spaceId}
          />
        </E2eeRoomConsole>
        <div className="grid min-w-0 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          {doc.devices.map((d, i) => {
            const live = online[d.id];
            const peer = doc.devices[1 - i].name;
            return (
              <EditorRoot editor={d.editor} key={`${doc.docId}-${d.id}`}>
                <section
                  className="flex min-h-110 flex-col overflow-hidden lg:h-130"
                  data-device={d.id}
                >
                  <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
                    <span
                      aria-hidden
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: d.color }}
                    />
                    <b className="font-medium text-foreground">{d.name}</b>
                    <small>{d.role}</small>
                    <Button
                      className="ms-auto"
                      data-connection-action={live ? 'disconnect' : 'connect'}
                      onClick={() => connect([d.id], !live)}
                      size="xs"
                      variant="ghost"
                    >
                      {live ? <UnplugIcon /> : <RefreshCwIcon />}
                      {live ? 'Go offline' : 'Reconnect'}
                    </Button>
                    <LocalSyncStatusBar
                      className="basis-full"
                      editor={d.editor}
                      incomingLabel={`Take ${peer}`}
                      localLabel={`Keep ${d.name}`}
                      offline={!live}
                    />
                  </header>
                  <EditorContainer>
                    <Editor
                      aria-label={`${d.name} editor`}
                      className="size-full px-5 pt-4 pb-8 text-sm leading-relaxed sm:px-6 [&_h1]:mt-0 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight"
                      variant="none"
                    />
                  </EditorContainer>
                </section>
              </EditorRoot>
            );
          })}
        </div>
      </div>
    </div>
  );
}
