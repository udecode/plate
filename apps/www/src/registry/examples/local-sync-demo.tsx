'use client';

import { cn } from 'cn';
import { LaptopIcon, PlugIcon, TabletIcon, UnplugIcon } from 'lucide-react';
import { insertText, ParagraphPlugin, valueOf } from 'platejs';
import { createEditor, EditorRoot } from 'platejs/react';
import { syncWhenSynced } from 'platejs/sync';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  createE2eeRoom,
  E2eeRoomConsole,
} from '@/registry/components/editor/e2ee-room-console';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import {
  type LocalSyncNotice,
  LocalSyncActionsMenu,
  LocalSyncStatusBar,
} from '@/registry/components/editor/local-sync-status';

import {
  LOCAL_SYNC_DEVICES,
  LOCAL_SYNC_DOCS,
  LOCAL_SYNC_WINDOW_PATH,
  LOCAL_SYNC_WINDOW_TEXT,
} from './values/local-sync-value';

type DeviceId = (typeof LOCAL_SYNC_DEVICES)[number]['id'];

const boot = async () => {
  const plugins = [...BasicNodesKit, ParagraphPlugin, ...ListKit];
  const room = await createE2eeRoom({
    devices: LOCAL_SYNC_DEVICES,
    docs: LOCAL_SYNC_DOCS,
    mount: (doc, sync, userId) =>
      createEditor({
        initialValue: structuredClone(doc.value),
        plugins: [...plugins, sync],
        userId,
      }),
    plugins,
    spaceId: 'ridge-ops',
  });
  const [brief] = room.docs;

  for (const { edit, editor, id } of brief.devices) {
    room.setOffline(id, true);
    const pos = editor.doc.point(
      [...LOCAL_SYNC_WINDOW_PATH],
      LOCAL_SYNC_WINDOW_TEXT.length
    );
    if (pos) {
      editor.update((tx) => insertText(tx, edit, { anchor: pos, focus: pos }));
    }
  }

  return room;
};

type Room = Awaited<ReturnType<typeof boot>>;

export default function LocalSyncDemo(): React.ReactNode {
  const [room, setRoom] = React.useState<Room>();
  const [docId, setDocId] = React.useState<string>(LOCAL_SYNC_DOCS[0].docId);
  const [online, setOnline] = React.useState<Record<DeviceId, boolean>>({
    ipad: false,
    laptop: false,
  });
  const onlineRef = React.useRef<Record<DeviceId, boolean>>({
    ipad: false,
    laptop: false,
  });
  const [syncingCount, setSyncingCount] = React.useState(0);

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
  const connect = (ids: ReadonlyArray<'ipad' | 'laptop'>, next: boolean) => {
    setSyncingCount((count) => count + 1);
    void (async () => {
      for (const id of ids) room.setOffline(id, !next);
      const nextOnline = {
        ...onlineRef.current,
        ...Object.fromEntries(ids.map((id) => [id, next])),
      } as Record<DeviceId, boolean>;
      onlineRef.current = nextOnline;
      setOnline(nextOnline);
      if (!next) return;
      const flushOrder: DeviceId[] = [...ids];
      for (const { id } of LOCAL_SYNC_DEVICES) {
        if (nextOnline[id] && !flushOrder.includes(id)) flushOrder.push(id);
      }
      for (const id of flushOrder) {
        for (const { devices } of room.docs) {
          const ed = devices.find((d) => d.id === id)?.editor;
          if (ed) await syncWhenSynced(ed);
        }
      }
    })().finally(() => setSyncingCount((count) => Math.max(0, count - 1)));
  };

  return (
    <div className="mx-auto w-full max-w-5xl p-4" data-local-sync-demo="">
      <div className="overflow-hidden rounded-xl border border-border bg-background">
        <RoomStage
          connect={connect}
          doc={doc}
          onActiveDocChange={setDocId}
          online={online}
          room={room}
          syncing={syncingCount > 0}
        />
      </div>
    </div>
  );
}

const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return (
    keysA.length === keysB.length &&
    keysA.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameValue(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key]
        )
    )
  );
};

function RoomStage({
  connect,
  doc,
  onActiveDocChange,
  online,
  room,
  syncing,
}: {
  connect: (ids: readonly DeviceId[], next: boolean) => void;
  doc: Room['docs'][number];
  onActiveDocChange: (docId: string) => void;
  online: Readonly<Record<DeviceId, boolean>>;
  room: Room;
  syncing: boolean;
}) {
  const [laptop] = doc.devices;
  const allOnline = online.laptop && online.ipad;
  const [converged, setConverged] = React.useState(false);
  const [settling, setSettling] = React.useState(false);

  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () =>
      room.docs.every(({ devices }) => {
        const first = valueOf(devices[0].editor);

        return devices
          .slice(1)
          .every(({ editor }) => sameValue(valueOf(editor), first));
      });
    const update = (fromCommit: boolean) => {
      const same = check();
      setConverged(same);
      if (same) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        setSettling(false);
      } else if (fromCommit && allOnline) {
        setSettling(true);
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          setSettling(false);
        }, 1500);
      }
    };

    update(false);
    const stops = room.docs.flatMap(({ devices }) =>
      devices.map(({ editor }) => editor.subscribe(() => update(true)))
    );

    return () => {
      if (timer !== null) clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [allOnline, room]);

  const syncState = !allOnline
    ? 'idle'
    : converged && !syncing
      ? 'synced'
      : syncing || settling
        ? 'syncing'
        : 'idle';
  const [notices, setNotices] = React.useState<
    Readonly<Partial<Record<DeviceId, LocalSyncNotice>>>
  >({});

  const showDeviceNotice = (id: DeviceId, notice: LocalSyncNotice) => {
    setNotices((prev) => ({ ...prev, [id]: notice }));
    setTimeout(() => {
      setNotices((prev) =>
        prev[id] === notice ? { ...prev, [id]: undefined } : prev
      );
    }, 1800);
  };

  return (
    <div>
      <E2eeRoomConsole
        activeDocId={doc.docId}
        adminOnline={online.laptop}
        newDevice={{ deviceId: 'ops-tablet', name: 'Ops tablet' }}
        onActiveDocChange={onActiveDocChange}
        onSync={() => connect(['ipad', 'laptop'], true)}
        room={room}
        syncState={syncState}
        syncing={syncing}
      />
      <div className="grid min-w-0 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {doc.devices.map((d) => (
          <DevicePane
            connect={connect}
            device={d}
            isLaptop={d.id === laptop.id}
            key={`${doc.docId}-${d.id}`}
            live={online[d.id]}
            notice={notices[d.id]}
            onNotice={showDeviceNotice}
          />
        ))}
      </div>
    </div>
  );
}

function DevicePane({
  connect,
  device: d,
  isLaptop,
  live,
  notice,
  onNotice,
}: {
  connect: (ids: readonly DeviceId[], next: boolean) => void;
  device: Room['docs'][number]['devices'][number];
  isLaptop: boolean;
  live: boolean;
  notice?: LocalSyncNotice;
  onNotice: (id: DeviceId, notice: LocalSyncNotice) => void;
}) {
  return (
    <EditorRoot editor={d.editor}>
      <section
        className="flex min-h-0 flex-col overflow-hidden lg:h-140"
        data-device={d.id}
      >
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
          {isLaptop ? (
            <LaptopIcon
              aria-hidden
              className={cn('size-3.5 shrink-0', d.iconClass)}
            />
          ) : (
            <TabletIcon
              aria-hidden
              className={cn('size-3.5 shrink-0', d.iconClass)}
            />
          )}
          <b className="font-medium text-foreground">{d.name}</b>
          <small>{d.role}</small>
          <div className="ms-auto flex items-center gap-0.5">
            <Button
              data-connection-action={live ? 'disconnect' : 'connect'}
              onClick={() => connect([d.id], !live)}
              size="xs"
              variant="ghost"
            >
              {live ? <UnplugIcon /> : <PlugIcon />}
              {live ? 'Go offline' : 'Reconnect'}
            </Button>
            <LocalSyncActionsMenu
              editor={d.editor}
              onNotice={(next) => onNotice(d.id, next)}
            />
          </div>
          <LocalSyncStatusBar
            className="basis-full"
            editor={d.editor}
            externalNotice={notice}
            offline={!live}
            showActions={false}
            showConflicts={false}
          />
        </header>
        <EditorContainer>
          <Editor
            aria-label={`${d.name} editor`}
            className="px-5 pt-4 pb-5 text-sm leading-relaxed sm:px-6 lg:min-h-full lg:pb-8 [&_h1]:mt-0 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight"
            variant="none"
          />
        </EditorContainer>
      </section>
    </EditorRoot>
  );
}
