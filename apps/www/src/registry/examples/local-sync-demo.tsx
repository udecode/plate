'use client';

import { cn } from 'cn';
import {
  LaptopIcon,
  PlugIcon,
  TabletIcon,
  UnplugIcon,
  XIcon,
} from 'lucide-react';
import {
  type Descendant,
  type Editor as PlateEditor,
  type Path,
  isTextNode,
  nodeText,
  sameValue,
  textInsert,
  valueGet,
  decorationFacet,
  provide,
} from 'platejs';
import {
  type EditorElementProps,
  createEditor,
  definePlugin,
  EditorElement,
  EditorRoot,
  ParagraphPlugin,
  nodeView,
} from 'platejs/react';
import {
  LOCAL_SYNC_INTERNAL_PORT,
  type LocalSyncApi,
  localSyncSubscribe,
  localSyncFlush,
  localSyncConflicts,
} from 'platejs/sync/local';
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
  type LocalSyncResolvedConflict,
  LocalSyncActionsMenu,
  LocalSyncConflicts,
  LocalSyncPeerReview,
  LocalSyncStatusBar,
  useLocalSyncConflicts,
} from '@/registry/components/editor/local-sync-status';

import {
  LOCAL_SYNC_DEVICES,
  LOCAL_SYNC_DOCS,
  LOCAL_SYNC_WINDOW_PATH,
  LOCAL_SYNC_WINDOW_TEXT,
} from './values/local-sync-value';

type DeviceEditor = PlateEditor;

type DeviceId = (typeof LOCAL_SYNC_DEVICES)[number]['id'];

type ResolutionOutcome = Readonly<{
  blockIndex: number;
  discarded: string;
  keptBy: string;
  loserId: DeviceId;
}>;

type PaneReviewContextValue = Readonly<{
  deviceId: DeviceId;
  editor: DeviceEditor;
  isLaptop: boolean;
  laptopName: string;
  laptopSync: LocalSyncApi;
  localName: string;
  onDismissOutcome: () => void;
  onResolved: (resolved: readonly LocalSyncResolvedConflict[]) => void;
  outcome: ResolutionOutcome | null;
  peerName: string;
}>;

const PaneReviewContext = React.createContext<PaneReviewContextValue | null>(
  null
);

function SyncParagraphElement(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  const ctx = React.useContext(PaneReviewContext);
  const blockIndex = props.path?.[0] ?? -1;

  if (!ctx) {
    return (
      <EditorElement {...props} className="m-0 px-0 py-1">
        {props.children}
      </EditorElement>
    );
  }

  return (
    <SyncParagraphWithContext
      blockIndex={blockIndex}
      ctx={ctx}
      elementProps={props}
    />
  );
}

function SyncParagraphWithContext({
  blockIndex,
  ctx,
  elementProps,
}: {
  blockIndex: number;
  ctx: PaneReviewContextValue;
  elementProps: EditorElementProps<typeof ParagraphPlugin>;
}) {
  const conflicts = useLocalSyncConflicts(ctx.laptopSync);
  const conflicted = conflicts.some((c) => c.path[0] === blockIndex);
  const showOutcome =
    !conflicted &&
    ctx.outcome?.loserId === ctx.deviceId &&
    ctx.outcome.blockIndex === blockIndex;

  if (conflicted) {
    return (
      <EditorElement
        {...elementProps}
        className="-mx-2.5 my-0.5 rounded-lg border border-amber-500/40 bg-amber-50 px-2.5 pt-2 pb-3 sm:-mx-3 sm:px-3 dark:border-amber-400/30 dark:bg-amber-400/10"
      >
        {elementProps.children}
        <div
          className="mt-2 border-t border-amber-500/25 pt-2"
          contentEditable={false}
        >
          {ctx.isLaptop ? (
            <LocalSyncConflicts
              editor={ctx.editor}
              embedded
              incomingName={ctx.peerName}
              localName={ctx.localName}
              onResolved={ctx.onResolved}
            />
          ) : (
            <LocalSyncPeerReview
              embedded
              localSync={ctx.laptopSync}
              reviewerName={ctx.laptopName}
            />
          )}
        </div>
      </EditorElement>
    );
  }

  return (
    <EditorElement {...elementProps} className="m-0 px-0 py-1">
      {elementProps.children}
      {showOutcome && ctx.outcome && (
        <div
          className="mt-1.5 flex flex-col gap-0.5 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs"
          contentEditable={false}
          data-slot="local-sync-outcome"
        >
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">
              {ctx.outcome.keptBy}&apos;s version kept
            </span>
            <Button
              aria-label="Dismiss resolution notice"
              className="ms-auto size-5 text-muted-foreground"
              data-local-sync-dismiss-outcome=""
              onClick={ctx.onDismissOutcome}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <XIcon className="size-3" />
            </Button>
          </div>
          <p className="text-muted-foreground">
            <span className="line-through">{ctx.outcome.discarded}</span>
          </p>
        </div>
      )}
    </EditorElement>
  );
}

// Shared leading words between the two offline edits so paragraph highlights
// match the conflict cards' differing span exactly.
const SHARED_EDIT_PREFIX = (() => {
  const [a, b] = LOCAL_SYNC_DEVICES.map(({ edit }) =>
    edit.trim().split(/\s+/u)
  );
  let i = 0;

  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;

  return i > 0 ? `${a.slice(0, i).join(' ')} ` : '';
})();

// Tints each device's offline edit until every device settles on one text.
const createEditReviewPlugin = (editors: readonly DeviceEditor[]) =>
  definePlugin({
    key: 'localSyncEditReview',
    build() {
      return [
        provide(decorationFacet, {
          decorate: {
            observe: ({
              refresh,
            }: {
              refresh: (opts: { nodeKeys: 'all' }) => void;
            }) => {
              const update = () => refresh({ nodeKeys: 'all' });
              const stops = editors.flatMap((editor) => [
                editor.subscribeCommit(update),
                localSyncSubscribe(editor, update),
              ]);

              return () => {
                for (const stop of stops) stop();
              };
            },
            read: ({
              entry: [node, path],
            }: {
              entry: readonly [Descendant, Path];
            }) => {
              if (!isTextNode(node)) return [];
              const conflicted = localSyncConflicts(editors[0]).some(
                (conflict) => conflict.path[0] === path[0]
              );
              const texts = editors.map((editor) => {
                const block = valueGet(editor).children[path[0]];

                return block && nodeText(block);
              });

              if (!conflicted && texts.every((text) => text === texts[0])) {
                return [];
              }

              return LOCAL_SYNC_DEVICES.flatMap(({ edit, id, tint }) => {
                const trimmed = edit.trim();
                const text = trimmed.startsWith(SHARED_EDIT_PREFIX)
                  ? trimmed.slice(SHARED_EDIT_PREFIX.length)
                  : trimmed;
                const start = node.text.indexOf(text);

                return start === -1
                  ? []
                  : [
                      {
                        attributes: {
                          className: cn(
                            'rounded-xs box-decoration-clone px-0.5 text-foreground',
                            tint
                          ),
                          'data-offline-edit': id,
                        },
                        key: id,
                        range: {
                          anchor: { offset: start, path },
                          focus: { offset: start + text.length, path },
                        },
                      },
                    ];
              });
            },
            static: false,
          },
          pluginKey: 'localSyncEditReview',
        }),
      ];
    },
  });

const boot = async () => {
  const editorsByDoc = new Map<string, DeviceEditor[]>();
  // One blind relay and one key epoch chain per linked doc; the Laptop is the room admin.
  const room = await createE2eeRoom({
    devices: LOCAL_SYNC_DEVICES,
    docs: LOCAL_SYNC_DOCS,
    mount: (doc, sync) => {
      const editors = editorsByDoc.get(doc.docId) ?? [];
      const editor = createEditor({
        initialValue: structuredClone(doc.value),
        plugins: [
          ...BasicNodesKit,
          ParagraphPlugin,
          nodeView({
            component: SyncParagraphElement,
            hydrate: 'eager',
            type: ParagraphPlugin.key,
          }),
          ...ListKit,
          sync,
          createEditReviewPlugin(editors),
        ],
      });

      editorsByDoc.set(doc.docId, editors);
      editors.push(editor);

      return editor;
    },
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
    editor.update((tx) => textInsert(tx, edit, { at }));
  }
  await Promise.all(brief.devices.map((d) => localSyncFlush(d.editor)));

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
  // Devices flush in order: syncing Field iPad first lands its edit on the Laptop as a cold-merge conflict.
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
          if (ed) await localSyncFlush(ed);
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
  const [laptop, ipad] = doc.devices;
  const laptopSync = laptop.editor.getPort(LOCAL_SYNC_INTERNAL_PORT);
  if (!laptopSync) {
    throw new Error(`Missing local sync port for doc ${doc.docId}`);
  }
  const conflicts = useLocalSyncConflicts(laptopSync);
  const reviewing = conflicts.length > 0;
  const allOnline = online.laptop && online.ipad;
  const [converged, setConverged] = React.useState(false);
  const [settling, setSettling] = React.useState(false);

  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () =>
      room.docs.every(({ devices }) => {
        const first = valueGet(devices[0].editor);

        return devices
          .slice(1)
          .every(({ editor }) => sameValue(first, valueGet(editor)));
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
      devices.flatMap(({ editor }) => [
        editor.subscribeCommit(() => update(true)),
        localSyncSubscribe(editor, () => update(false)),
      ])
    );

    return () => {
      if (timer !== null) clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [allOnline, room]);

  const syncState = reviewing
    ? 'conflict'
    : !allOnline
      ? 'idle'
      : converged && !syncing
        ? 'synced'
        : syncing || settling
          ? 'syncing'
          : 'idle';
  const [outcomesByDoc, setOutcomesByDoc] = React.useState<
    Readonly<Record<string, ResolutionOutcome | null>>
  >({});
  const [notices, setNotices] = React.useState<
    Readonly<Partial<Record<DeviceId, LocalSyncNotice>>>
  >({});
  const outcome = outcomesByDoc[doc.docId] ?? null;
  const rootRef = React.useRef<HTMLDivElement>(null);

  const showDeviceNotice = (id: DeviceId, notice: LocalSyncNotice) => {
    setNotices((prev) => ({ ...prev, [id]: notice }));
    setTimeout(() => {
      setNotices((prev) =>
        prev[id] === notice ? { ...prev, [id]: undefined } : prev
      );
    }, 1800);
  };

  const setOutcome = (next: ResolutionOutcome | null) =>
    setOutcomesByDoc((prev) => ({ ...prev, [doc.docId]: next }));

  // Clear the paired resolution state on the next edit in either device.
  React.useEffect(() => {
    if (!outcome) return undefined;
    let armed = false;
    const timer = setTimeout(() => {
      armed = true;
    }, 300);
    const stops = doc.devices.map((device) =>
      device.editor.subscribeCommit(() => {
        if (armed) {
          setOutcomesByDoc((prev) => ({ ...prev, [doc.docId]: null }));
        }
      })
    );

    return () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [doc, outcome]);

  const handleResolved = (resolved: readonly LocalSyncResolvedConflict[]) => {
    const first = resolved[0];

    if (!first?.discardedText) return;
    const keptLaptop = first.choice === 'parent';

    setOutcome({
      blockIndex: first.conflict.path[0] ?? 0,
      discarded: first.discardedText,
      keptBy: keptLaptop ? laptop.name : ipad.name,
      loserId: keptLaptop ? ipad.id : laptop.id,
    });
  };

  const focusConflict = () => {
    const target = rootRef.current?.querySelector<HTMLElement>(
      '[data-slot="local-sync-conflicts"] [data-local-sync-resolve]'
    );

    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target?.focus();
  };

  return (
    <div ref={rootRef}>
      <E2eeRoomConsole
        activeDocId={doc.docId}
        adminOnline={online.laptop}
        conflictCount={conflicts.length}
        newDevice={{ deviceId: 'ops-tablet', name: 'Ops tablet' }}
        onActiveDocChange={onActiveDocChange}
        onResolveConflict={focusConflict}
        onSync={() => connect(['ipad', 'laptop'], true)}
        room={room}
        syncState={syncState}
        syncing={syncing}
      />
      <div className="grid min-w-0 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {doc.devices.map((d, i) => (
          <DevicePane
            connect={connect}
            device={d}
            isLaptop={d.id === laptop.id}
            key={`${doc.docId}-${d.id}`}
            laptopName={laptop.name}
            laptopSync={laptopSync}
            live={online[d.id]}
            notice={notices[d.id]}
            onDismissOutcome={() => setOutcome(null)}
            onNotice={showDeviceNotice}
            onResolved={handleResolved}
            outcome={outcome}
            peerName={doc.devices[1 - i].name}
            reviewing={reviewing}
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
  laptopName,
  laptopSync,
  live,
  notice,
  onDismissOutcome,
  onNotice,
  onResolved,
  outcome,
  peerName,
  reviewing,
}: {
  connect: (ids: readonly DeviceId[], next: boolean) => void;
  device: Room['docs'][number]['devices'][number];
  isLaptop: boolean;
  laptopName: string;
  laptopSync: LocalSyncApi;
  live: boolean;
  notice?: LocalSyncNotice;
  onDismissOutcome: () => void;
  onNotice: (id: DeviceId, notice: LocalSyncNotice) => void;
  onResolved: (resolved: readonly LocalSyncResolvedConflict[]) => void;
  outcome: ResolutionOutcome | null;
  peerName: string;
  reviewing: boolean;
}) {
  const reviewContext = React.useMemo<PaneReviewContextValue>(
    () => ({
      deviceId: d.id,
      editor: d.editor,
      isLaptop,
      laptopName,
      laptopSync,
      localName: d.name,
      onDismissOutcome,
      onResolved,
      outcome,
      peerName,
    }),
    [
      d.editor,
      d.id,
      d.name,
      isLaptop,
      laptopName,
      laptopSync,
      onDismissOutcome,
      onResolved,
      outcome,
      peerName,
    ]
  );

  return (
    <PaneReviewContext.Provider value={reviewContext}>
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
              peerReviewLabel={
                reviewing && !isLaptop ? 'Edit in review' : undefined
              }
              savedLabel={
                !reviewing && outcome
                  ? outcome.loserId === d.id
                    ? `${outcome.keptBy} kept`
                    : 'Resolved'
                  : undefined
              }
              showActions={false}
              showConflicts={false}
            />
          </header>
          <EditorContainer>
            <Editor
              aria-label={`${d.name} editor`}
              className={cn(
                'px-5 pt-4 text-sm leading-relaxed sm:px-6 [&_h1]:mt-0 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight',
                reviewing ? 'pb-4' : 'pb-5 lg:min-h-full lg:pb-8'
              )}
              variant="none"
            />
          </EditorContainer>
        </section>
      </EditorRoot>
    </PaneReviewContext.Provider>
  );
}
