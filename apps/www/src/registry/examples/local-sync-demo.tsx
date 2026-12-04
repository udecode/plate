'use client';

import {
  LockIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  UnplugIcon,
} from 'lucide-react';
import { NodeApi } from 'platejs';
import { createEditor, EditorRoot } from 'platejs/react';
import {
  type BlindRelayEnvelopePage,
  type BlindRelayTransport,
  createBlindRelay,
  createGenesisKeyEpoch,
  generateDeviceIdentity,
  LocalSyncPlugin,
  loopbackBlindRelayTransport,
  memoryStorageAdapter,
  rotateKeyEpoch,
} from 'platejs/sync/local';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { LocalSyncStatusBar } from '@/registry/components/editor/local-sync-status';
import {
  LOCAL_SYNC_DEVICES,
  LOCAL_SYNC_INITIAL_VALUE,
  LOCAL_SYNC_TITLE,
  LOCAL_SYNC_WINDOW_PATH,
  LOCAL_SYNC_WINDOW_TEXT,
} from '@/registry/examples/values/local-sync-value';

const SCOPE = { docId: 'ridge-station-4-field-brief', spaceId: 'ridge-ops' };

const boot = async () => {
  const relay = createBlindRelay();
  const ids = await Promise.all(
    LOCAL_SYNC_DEVICES.map((d) => generateDeviceIdentity(d))
  );
  const { epochRecord } = await createGenesisKeyEpoch({
    ...SCOPE,
    adminIdentity: ids[0],
    members: ids.map((id, i) => ({
      ...id.publicIdentity,
      role: i ? 'edit' : 'admin',
    })),
  });
  await relay.publishEpoch(epochRecord);
  const devices = LOCAL_SYNC_DEVICES.map((device, i) => {
    // Calls fail while unplugged, and live relay events wait for reconnect.
    const inner = loopbackBlindRelayTransport(relay, SCOPE);
    const held: Array<() => void> = [];
    let offline = false;
    const guard = <T,>(call: () => Promise<T>) =>
      offline ? Promise.reject(new Error('Device offline')) : call();
    const transport: BlindRelayTransport = {
      listEnvelopes: (o) => guard(() => inner.listEnvelopes(o)),
      listEpochs: () => guard(inner.listEpochs),
      publishEnvelope: (e) => guard(() => inner.publishEnvelope(e)),
      publishEpoch: (r) => guard(() => inner.publishEpoch(r)),
      subscribe: (listener) =>
        inner.subscribe((event) => {
          if (offline) held.push(() => listener(event));
          else listener(event);
        }),
    };
    const setOffline = (next: boolean) => {
      offline = next;
      if (!next) for (const replay of held.splice(0)) replay();
    };
    // The admin Laptop keeps conflicts for review; the Field iPad merges on its own.
    const sync = LocalSyncPlugin.create({
      docId: SCOPE.docId,
      e2ee: {
        identity: ids[i],
        initialEpochs: [epochRecord],
        relay: transport,
        spaceId: SCOPE.spaceId,
        trustedGenesisEpochId: epochRecord.epochId,
      },
      mergeStrategy: i ? 'auto' : 'keep-conflicts',
      storage: memoryStorageAdapter(),
    });
    const editor = createEditor({
      initialValue: structuredClone(LOCAL_SYNC_INITIAL_VALUE),
      plugins: [...BasicNodesKit, ...ListKit, sync],
    });
    return {
      ...device,
      editor,
      peer: LOCAL_SYNC_DEVICES[1 - i].name,
      setOffline,
    };
  });
  await Promise.all(devices.map((d) => d.editor.api.localSync.whenReady()));
  for (const { edit, editor, setOffline } of devices) {
    setOffline(true);
    const at = {
      offset: LOCAL_SYNC_WINDOW_TEXT.length,
      path: [...LOCAL_SYNC_WINDOW_PATH],
    };
    editor.update((tx) => tx.text.insert(edit, { at }));
  }
  await Promise.all(devices.map((d) => d.editor.api.localSync.flush()));
  let previousEpoch = epochRecord;
  const rotate = async () => {
    const next = await rotateKeyEpoch({ adminIdentity: ids[0], previousEpoch });
    await devices[0].editor.api.localSync.rotateEpoch(next.epochRecord);
    previousEpoch = next.epochRecord;
    return previousEpoch.seq;
  };
  const list = () => relay.listEnvelopes(SCOPE.spaceId, SCOPE.docId);
  return { devices, list, rotate };
};

type Runtime = Awaited<ReturnType<typeof boot>>;
type Envelopes = BlindRelayEnvelopePage['envelopes'];

export default function LocalSyncDemo(): React.ReactNode {
  const [runtime, setRuntime] = React.useState<Runtime>();
  const [epochSeq, setEpochSeq] = React.useState(0);
  const [envelopes, setEnvelopes] = React.useState<Envelopes>([]);
  const [online, setOnline] = React.useState({ ipad: false, laptop: false });
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const ready = boot();
    void ready.then((next) => active && setRuntime(next));
    return () => {
      active = false;
      void ready.then(({ devices }) =>
        devices.forEach((d) => d.editor.destroy())
      );
    };
  }, []);

  if (!runtime) return null;
  const [laptop, ipad] = runtime.devices;
  const refresh = () =>
    void runtime.list().then((page) => setEnvelopes(page.envelopes));
  const track = async (task: () => Promise<void>) => {
    setBusy(true);
    await task().finally(() => setBusy(false));
    refresh();
  };
  // Devices flush in order: syncing Field iPad first lands its edit on the Laptop as a cold-merge conflict.
  const connect = (devices: Runtime['devices'], next: boolean) =>
    void track(async () => {
      for (const d of devices) d.setOffline(!next);
      const patch = Object.fromEntries(devices.map((d) => [d.id, next]));
      setOnline((prev) => ({ ...prev, ...patch }));
      if (!next) return;
      for (const d of devices) await d.editor.api.localSync.flush();
    });
  const rotate = () => void track(() => runtime.rotate().then(setEpochSeq));
  const phrases = runtime.devices.flatMap(({ editor }) =>
    editor.read.value().children.map((node) => NodeApi.string(node).trim())
  );
  const zeroPlaintext = envelopes.every(({ envelope: { ciphertext } }) =>
    phrases.every((text) => text.length < 8 || !ciphertext.includes(text))
  );

  return (
    <div className="mx-auto w-full max-w-5xl p-4" data-local-sync-demo="">
      <div className="overflow-hidden rounded-xl border border-border bg-background">
        <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <div className="flex min-w-0 basis-full items-center gap-2 sm:flex-1 sm:basis-auto">
            <ShieldCheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="truncate text-sm font-medium">
              {LOCAL_SYNC_TITLE}
            </span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              E2EE · Epoch {epochSeq}
            </span>
          </div>
          <Popover>
            <PopoverTrigger asChild>
              <Button data-local-sync-relay-trigger size="sm" variant="ghost">
                Relay ({envelopes.length})
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-0">
              <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm font-medium">
                Blind relay
                <span
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-xs text-emerald-700 dark:text-emerald-300"
                  data-local-sync-zero-plaintext={zeroPlaintext}
                >
                  <ShieldCheckIcon className="size-3" />
                  {zeroPlaintext ? 'Zero plaintext on relay' : 'Leak found'}
                </span>
              </div>
              <ul className="max-h-72 divide-y divide-border overflow-y-auto font-mono text-[11px] text-muted-foreground">
                {envelopes.length === 0 && (
                  <li className="px-3 py-3 font-sans text-xs">
                    No envelopes relayed yet. Click Sync via E2EE relay to send
                    encrypted updates.
                  </li>
                )}
                {envelopes.map(({ envelope: env, id }) => (
                  <li className="grid gap-0.5 px-3 py-2" key={id}>
                    <span className="font-sans text-xs text-foreground">{`${env.writerDeviceId === 'laptop' ? 'Laptop' : 'Field iPad'} · ${env.kind} · ${Math.floor((env.ciphertext.length * 3) / 4)} B · Ed25519 verified`}</span>
                    <span className="truncate">{`${env.ciphertext.slice(0, 32)}… epoch ${env.epochId.slice(0, 8)} iv ${env.iv.slice(0, 12)}`}</span>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
          <Button
            data-local-sync-action="rotate-epoch"
            disabled={busy || !online.laptop}
            onClick={rotate}
            size="sm"
            variant="outline"
          >
            <LockIcon data-icon="inline-start" />
            Rotate key
          </Button>
          <Button
            data-local-sync-action="sync-relay"
            disabled={busy}
            onClick={() => connect([ipad, laptop], true)}
            size="sm"
          >
            <RefreshCwIcon data-icon="inline-start" />
            Sync via E2EE relay
          </Button>
        </div>
        <div className="grid min-w-0 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          {runtime.devices.map((d) => {
            const live = online[d.id];
            return (
              <EditorRoot editor={d.editor} key={d.id}>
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
                      onClick={() => connect([d], !live)}
                      size="xs"
                      variant="ghost"
                    >
                      {live ? <UnplugIcon /> : <RefreshCwIcon />}
                      {live ? 'Go offline' : 'Reconnect'}
                    </Button>
                    <LocalSyncStatusBar
                      className="basis-full"
                      editor={d.editor}
                      epochSeq={epochSeq}
                      incomingLabel={`Take ${d.peer}`}
                      localLabel={`Keep ${d.name}`}
                      offline={!live}
                      onAction={refresh}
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
