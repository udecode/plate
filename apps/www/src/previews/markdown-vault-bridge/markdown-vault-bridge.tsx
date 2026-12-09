'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  ChevronDownIcon,
  FileTextIcon,
  GitCompareArrowsIcon,
  GitForkIcon,
  LockIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {
  BaseBoldPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseItalicPlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  NodeApi,
} from 'platejs';
import { createMarkdownBridgeCodec, MarkdownPlugin } from 'platejs/markdown';
import { createEditor, EditorRoot } from 'platejs/react';
import { BaseReferencePlugin } from 'platejs/reference';
import { memoryStorageAdapter } from 'platejs/sync/local';
import {
  CANONICAL_AUTHORITY_LOCK_PATH,
  type CloudSafeResult,
  createPlateDocProjection,
  createWorkspace,
  type FileReconcileResult,
  isCloudSafeReceipt,
  memoryFileSystemAdapter,
  normalizeVaultPath,
  openWorkspaceFilesystemBridge,
  parseDocId,
  type VaultPath,
} from 'platejs/workspace';
import * as React from 'react';
import remarkGfm from 'remark-gfm';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  applyExternalAgentClash,
  applyExternalAgentDisjointEdit,
  isAgentParagraph,
  nextClashPair,
  toggleFrontmatterPrivate,
  VAULT_NOTES,
} from '@/previews/markdown-vault-bridge/markdown-vault-bridge-value';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  createReferenceWorkspaceStore,
  ReferenceCombobox,
  ReferenceElement,
  ReferencePlugin,
  ReferenceWorkspaceProvider,
} from '@/registry/components/editor/reference';

// The bridge codec needs plugins no live editor owns; the visible editor uses the React kits.
const CODEC_PLUGINS = [
  MarkdownPlugin.configure({ initialState: { remarkPlugins: [remarkGfm] } }),
  BaseParagraphPlugin,
  BaseHeadingPlugin,
  BaseBoldPlugin,
  BaseItalicPlugin,
  BaseCodePlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BaseReferencePlugin.configure({
    initialState: { markdownFormat: 'wikilink' },
  }),
];

const EDITOR_PLUGINS = [
  MarkdownPlugin.configure({ initialState: { remarkPlugins: [remarkGfm] } }),
  ...BasicNodesKit,
  ...ListKit,
  ...LinkKit,
  ReferencePlugin.configure({
    component: ReferenceElement,
    initialState: { markdownFormat: 'wikilink' },
    slots: { afterEditable: ReferenceCombobox },
  }),
];

const BLOCK_ID_TAG = /<block\b[^>]*\bid=/g;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toVaultPath = (raw: string) => {
  const path = normalizeVaultPath(raw);
  if (!path) throw new RangeError(`Invalid vault path "${raw}".`);
  return path;
};

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const slugOf = (path: string) => fileName(path).replace(/\.md$/, '');

const boot = async () => {
  const fs = memoryFileSystemAdapter(
    Object.fromEntries(VAULT_NOTES.map((note) => [note.path, note.source]))
  );
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: EDITOR_PLUGINS }),
    projection: createPlateDocProjection(),
  });
  // Slug doc ids let `[[q4-pricing]]` resolve straight to its note.
  const opened = await openWorkspaceFilesystemBridge({
    codec: createMarkdownBridgeCodec({ plugins: CODEC_PLUGINS }),
    conflictPolicy: 'conflict-file',
    fs,
    pathToDocId: (path) => {
      const id = parseDocId(slugOf(path));
      if (!id) throw new RangeError(`No doc id for "${path}".`);
      return id;
    },
    storage: memoryStorageAdapter(),
    workspace,
  });
  if (!opened.ok) throw new Error(`Vault locked: ${opened.conflict.kind}`);
  const { results } = await opened.bridge.reconcileAll();
  const read = async (path: VaultPath) =>
    decoder.decode((await fs.readFile(path)) ?? new Uint8Array());
  const write = (path: VaultPath, text: string) =>
    fs.writeFile(path, encoder.encode(text));
  return {
    bridge: opened.bridge,
    fs,
    imported: results.length,
    read,
    references: createReferenceWorkspaceStore([]),
    workspace,
    write,
  };
};

type Runtime = Awaited<ReturnType<typeof boot>>;
type VaultEditor = NonNullable<
  ReturnType<ReturnType<Runtime['workspace']['doc']>['editor']>
>;
type Status = { kind: string; preserved: number; text: string };

const summarize = (result: FileReconcileResult, tags: string) => {
  if (result.status === 'merged') {
    return `3-way merged · ${result.preservedSpanCount} untouched spans preserved · ${tags}`;
  }
  if (result.status === 'flushed-to-disk') {
    return `Editor changes saved to disk · ${result.preservedSpanCount} untouched spans preserved · ${tags}`;
  }
  if (result.status === 'unchanged') {
    return result.echoDropped
      ? 'Already in sync · self-write echo suppressed'
      : 'Already in sync';
  }
  if (result.status === 'conflict') {
    return result.conflictPath
      ? `Saved non-destructive sidecar ${fileName(result.conflictPath)}`
      : `${result.conflicts.length} conflicts need review`;
  }
  if (result.status === 'blocked-private') {
    return `CloudSafe blocked upload (${result.detail})`;
  }
  if (result.status === 'deleted') return 'File removed on disk';
  if (result.status === 'authority-lost') {
    return `Another app took ${CANONICAL_AUTHORITY_LOCK_PATH}`;
  }
  if (result.status === 'error') return result.message;
  return `Disk edit pulled into the editor · ${result.preservedIds.length} block ids kept · ${tags}`;
};

const describe = (result: FileReconcileResult, diskText: string): Status => ({
  kind: result.status,
  preserved: 'preservedSpanCount' in result ? result.preservedSpanCount : 0,
  text: summarize(
    result,
    `${diskText.match(BLOCK_ID_TAG)?.length ?? 0} <block id> tags`
  ),
});

const describeCloudSafe = (cloudSafe: CloudSafeResult<unknown>): Status =>
  cloudSafe.ok
    ? {
        kind: 'cloudsafe-ready',
        preserved: 0,
        text: 'CloudSafe ready · receipt verified',
      }
    : {
        kind: 'cloudsafe-blocked',
        preserved: 0,
        text: `CloudSafe blocked upload (${cloudSafe.reason})`,
      };

const snapshotVault = async (runtime: Runtime, path: VaultPath) => {
  const { bridge, fs, read, references, workspace } = runtime;
  const stem = `${path.replace(/\.md$/, '')}.conflict-`;
  const [diskText, entries, record, cloudSafe, lock] = await Promise.all([
    read(path),
    fs.listFiles(),
    bridge.getRecord({ path }),
    bridge.checkCloudSafe({ path }),
    bridge.lock.verify(),
  ]);
  const readSidecars = Promise.all(
    entries
      .filter((entry) => entry.kind === 'file' && entry.path.startsWith(stem))
      .map(async (entry) => ({
        path: entry.path,
        text: await read(entry.path),
      }))
  );
  const readNotes = Promise.all(
    workspace.list().map(async (summary) => {
      const document = await workspace.readDocument(summary.id);
      if (document) {
        references.setDocument({
          document,
          id: summary.id,
          title: summary.title,
        });
      }
      return {
        backlinks: workspace.graph.backlinks(summary.id).length,
        id: summary.id,
        outgoing: workspace.graph.outgoing(summary.id).length,
        path: toVaultPath(`notes/${summary.id}.md`),
        title: summary.title,
      };
    })
  );
  const [sidecars, notes] = await Promise.all([readSidecars, readNotes]);
  return {
    cloudSafe,
    diskDirty: record?.lastBaseText !== diskText,
    diskText,
    lockHeld: lock.ok,
    notes,
    sidecars,
  };
};

type Snapshot = Awaited<ReturnType<typeof snapshotVault>>;

export function MarkdownVaultBridgeWorkspace() {
  const [runtime, setRuntime] = React.useState<Runtime>();
  const [activePath, setActivePath] = React.useState(() =>
    toVaultPath(VAULT_NOTES[0].path)
  );
  const [editor, setEditor] = React.useState<VaultEditor | null>(null);
  const [snapshot, setSnapshot] = React.useState<Snapshot>();
  const [status, setStatus] = React.useState<Status>();
  const [localEdit, setLocalEdit] = React.useState(false);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [vaultOpen, setVaultOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  // Bridge writes land in the live editor too; only user typing counts as a local edit.
  const bridgeWriting = React.useRef(false);
  const diskEditSeq = React.useRef(0);
  const cloudSafeOk = React.useRef(true);

  React.useEffect(() => {
    let active = true;
    const ready = boot();
    void ready.then((next) => {
      if (!active) return;
      setRuntime(next);
      setStatus({
        kind: 'imported',
        preserved: 0,
        text: `Imported ${next.imported} Markdown notes · ${CANONICAL_AUTHORITY_LOCK_PATH} held`,
      });
    });
    return () => {
      active = false;
      void ready.then(async ({ bridge, workspace }) => {
        await bridge.destroy();
        workspace.destroy();
      });
    };
  }, []);

  React.useEffect(() => {
    const docId = parseDocId(slugOf(activePath));
    if (!runtime || !docId) return undefined;
    let active = true;
    void Promise.all([
      runtime.workspace.open(docId),
      snapshotVault(runtime, activePath),
    ]).then(([handle, next]) => {
      if (!active) return;
      setEditor(handle.editor());
      cloudSafeOk.current = next.cloudSafe.ok;
      setSnapshot(next);
      setLocalEdit(false);
    });
    return () => {
      active = false;
    };
  }, [runtime, activePath]);

  if (!runtime || !editor || !snapshot) return null;

  const { bridge, read, write } = runtime;
  const activeNote = snapshot.notes.find((note) => note.path === activePath);
  const blockIdTags = snapshot.diskText.match(BLOCK_ID_TAG)?.length ?? 0;
  const isPrivate = /^private:[ \t]*true\b/m.test(snapshot.diskText);
  const { cloudSafe, sidecars } = snapshot;
  const [sidecar] = sidecars;
  const diskLines = new Set(snapshot.diskText.split('\n'));
  const sidecarChanges = (sidecar?.text.split('\n') ?? [])
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => line.trim() && !diskLines.has(line));

  const run = async (task: () => Promise<Status>, { settle = false } = {}) => {
    setBusy(true);
    bridgeWriting.current = true;
    try {
      const next = await task();
      const updated = await snapshotVault(runtime, activePath);
      cloudSafeOk.current = updated.cloudSafe.ok;
      setSnapshot(updated);
      setStatus(next);
      if (settle) setLocalEdit(false);
    } finally {
      bridgeWriting.current = false;
      setBusy(false);
    }
  };

  const reconcile = async () => {
    const result = await bridge.reconcileFile(activePath);
    return describe(result, await read(activePath));
  };

  const agentEdit = () =>
    void run(async () => {
      await write(
        activePath,
        applyExternalAgentDisjointEdit(await read(activePath), activePath)
      );
      return {
        kind: 'agent-edit',
        preserved: 0,
        text: 'Claude Code edited the file on disk · reconcile to merge',
      };
    });

  const clash = () =>
    void run(
      async () => {
        const { children } = editor.read.value();
        const index = children.findIndex((block) =>
          isAgentParagraph(NodeApi.string(block), activePath)
        );
        const pair = nextClashPair(
          index === -1 ? '' : NodeApi.string(children[index])
        );
        if (index !== -1) {
          editor.update((tx) =>
            tx.nodes.replaceChildren([{ text: pair.editor }], {
              at: [index],
            })
          );
        }
        await write(
          activePath,
          applyExternalAgentClash(await read(activePath), activePath, pair.disk)
        );
        const next = await reconcile();
        setDrawerOpen(true);
        return next;
      },
      { settle: true }
    );

  const togglePrivate = () =>
    void run(async () => {
      await write(activePath, toggleFrontmatterPrivate(await read(activePath)));
      return describeCloudSafe(
        await bridge.checkCloudSafe({ path: activePath })
      );
    });

  const keepEditor = (path: VaultPath) =>
    void run(async () => {
      await runtime.fs.deleteFile(path);
      return {
        kind: 'kept-editor',
        preserved: 0,
        text: `Kept the editor version · removed ${fileName(path)}`,
      };
    });

  const adoptSidecar = (path: VaultPath, text: string) =>
    void run(
      async () => {
        await write(activePath, text);
        await runtime.fs.deleteFile(path);
        return reconcile();
      },
      { settle: true }
    );

  const editDisk = (text: string) => {
    diskEditSeq.current += 1;
    const seq = diskEditSeq.current;
    setSnapshot((prev) =>
      prev ? { ...prev, diskDirty: true, diskText: text } : prev
    );
    void write(activePath, text)
      .then(() => bridge.checkCloudSafe({ path: activePath }))
      .then((next) => {
        if (diskEditSeq.current !== seq) return;
        const flipped = cloudSafeOk.current !== next.ok;
        cloudSafeOk.current = next.ok;
        setSnapshot((prev) =>
          prev ? { ...prev, cloudSafe: next, diskDirty: true } : prev
        );
        if (flipped) setStatus(describeCloudSafe(next));
      });
  };

  return (
    <div
      className="mx-auto flex w-full max-w-5xl flex-col p-4"
      data-markdown-vault-bridge=""
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
        <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <Popover onOpenChange={setVaultOpen} open={vaultOpen}>
            <PopoverTrigger asChild>
              <Button
                className="min-w-0"
                data-vault-action="switch-note"
                size="sm"
                variant="ghost"
              >
                <FileTextIcon className="shrink-0 text-muted-foreground" />
                <MiddleTruncate className="font-mono text-xs">
                  {fileName(activePath)}
                </MiddleTruncate>
                <ChevronDownIcon className="shrink-0 text-muted-foreground" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 p-0">
              <div className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
                Vault · notes/
              </div>
              <ul className="p-1">
                {snapshot.notes.map((note) => (
                  <li key={note.id}>
                    <button
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                      data-vault-note={note.id}
                      onClick={() => {
                        setVaultOpen(false);
                        setActivePath(note.path);
                      }}
                      type="button"
                    >
                      <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="grid min-w-0 flex-1">
                        <span className="truncate">{note.title}</span>
                        <span className="flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground">
                          <MiddleTruncate>{fileName(note.path)}</MiddleTruncate>
                          <span className="shrink-0">
                            {`· ${note.outgoing} out · ${note.backlinks} backlinks`}
                          </span>
                        </span>
                      </span>
                      {note.path === activePath && (
                        <CheckIcon className="size-4 shrink-0" />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex items-center gap-2 border-t border-border px-3 py-2 font-mono text-xs text-muted-foreground">
                <LockIcon className="size-3" />
                {`${CANONICAL_AUTHORITY_LOCK_PATH} · ${snapshot.lockHeld ? 'held by this tab' : 'lost'}`}
              </div>
            </PopoverContent>
          </Popover>
          <Popover>
            <PopoverTrigger asChild>
              <button
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                  cloudSafe.ok
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                )}
                data-cloudsafe-state={cloudSafe.ok ? 'ready' : 'blocked'}
                type="button"
              >
                {cloudSafe.ok ? (
                  <ShieldCheckIcon className="size-3.5" />
                ) : (
                  <LockIcon className="size-3.5" />
                )}
                {cloudSafe.ok ? 'CloudSafe: Ready' : 'CloudSafe: Blocked'}
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 text-xs">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                <dt className="text-muted-foreground">File</dt>
                <dd className="flex min-w-0 font-mono">
                  <MiddleTruncate>{activePath}</MiddleTruncate>
                </dd>
                {cloudSafe.ok ? (
                  <>
                    <dt className="text-muted-foreground">Receipt</dt>
                    <dd>
                      {isCloudSafeReceipt(cloudSafe.receipt)
                        ? 'Verified, unforgeable'
                        : 'Rejected'}
                    </dd>
                    <dt className="text-muted-foreground">Disk SHA-256</dt>
                    <dd className="font-mono">
                      {cloudSafe.receipt.diskSha256.slice(0, 16)}…
                    </dd>
                  </>
                ) : (
                  <>
                    <dt className="text-muted-foreground">Reason</dt>
                    <dd className="font-mono text-rose-700 dark:text-rose-300">
                      {cloudSafe.reason}
                    </dd>
                    <dt className="text-muted-foreground">Detail</dt>
                    <dd>{cloudSafe.detail}</dd>
                  </>
                )}
                <dt className="text-muted-foreground">Lock</dt>
                <dd className="font-mono">
                  {snapshot.lockHeld ? 'Held' : 'Lost'}
                </dd>
              </dl>
            </PopoverContent>
          </Popover>
          <div className="ms-auto flex items-center gap-2">
            <Button
              data-vault-action="agent-edit"
              disabled={busy}
              onClick={agentEdit}
              size="sm"
              variant="outline"
            >
              <PlateAiIcon />
              Agent edit
            </Button>
            <Button
              data-vault-action="clash"
              disabled={busy}
              onClick={clash}
              size="sm"
              variant="outline"
            >
              <GitForkIcon />
              Clash
            </Button>
            <Button
              data-vault-action="reconcile"
              disabled={busy}
              onClick={() => void run(reconcile, { settle: true })}
              size="sm"
            >
              <GitCompareArrowsIcon />
              Reconcile
            </Button>
          </div>
        </div>
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <section className="flex min-h-104 min-w-0 flex-col lg:h-full lg:min-h-136">
            <header className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <b className="font-medium text-foreground">Editor</b>
              <span className="truncate">{activeNote?.title}</span>
              <span className="rounded-full bg-background px-2 py-0.5 ring-1 ring-border">
                {`${activeNote?.outgoing ?? 0} links · ${activeNote?.backlinks ?? 0} backlinks`}
              </span>
              {localEdit && (
                <span
                  className="ms-auto inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300"
                  data-local-edit=""
                >
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  Local edit
                </span>
              )}
            </header>
            <ReferenceWorkspaceProvider
              currentDocumentId={activeNote?.id}
              onNavigate={(ref) => {
                const target = snapshot.notes.find((note) => note.id === ref);
                if (target) setActivePath(target.path);
              }}
              store={runtime.references}
            >
              <EditorRoot
                editor={editor}
                key={activePath}
                onValueChange={() => {
                  if (!bridgeWriting.current) setLocalEdit(true);
                }}
              >
                <EditorContainer className="flex-1">
                  <Editor
                    aria-label="Vault editor"
                    className="size-full px-5 pt-4 pb-8 text-sm leading-relaxed sm:px-6 [&_h1]:mt-0 [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-4 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:tracking-tight"
                    variant="none"
                  />
                </EditorContainer>
              </EditorRoot>
            </ReferenceWorkspaceProvider>
          </section>
          <section className="flex min-h-104 min-w-0 flex-col lg:h-full lg:min-h-136">
            <header className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <b className="font-medium text-foreground">Disk</b>
              <MiddleTruncate className="font-mono">
                {fileName(activePath)}
              </MiddleTruncate>
              <Button
                className="font-mono"
                data-vault-action="toggle-private"
                disabled={busy}
                onClick={togglePrivate}
                size="xs"
                variant="outline"
              >
                {`private: ${isPrivate}`}
              </Button>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 font-mono',
                  blockIdTags === 0
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                )}
                data-zero-block-ids={blockIdTags === 0}
              >
                {`${blockIdTags} <block id>`}
              </span>
              {snapshot.diskDirty && (
                <span className="text-amber-700 dark:text-amber-300">
                  External edit ready
                </span>
              )}
              {sidecar && (
                <Button
                  className="ms-auto text-amber-700 dark:text-amber-300"
                  data-vault-action="open-sidecar"
                  onClick={() => setDrawerOpen(!drawerOpen)}
                  size="xs"
                  variant="ghost"
                >
                  <TriangleAlertIcon />
                  {`${sidecars.length} sidecar`}
                </Button>
              )}
            </header>
            <div className="flex min-h-0 flex-1 p-2">
              <textarea
                aria-label="Raw Markdown disk file"
                className="min-h-0 w-full flex-1 resize-none rounded-md bg-background px-3 py-1.5 font-mono text-xs leading-5 text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring/40"
                onChange={(event) => editDisk(event.target.value)}
                spellCheck={false}
                value={snapshot.diskText}
              />
            </div>
          </section>
        </div>
        {sidecar && drawerOpen && (
          <div
            className="border-t border-border bg-amber-500/5"
            data-conflict-path={sidecar.path}
          >
            <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
              <TriangleAlertIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <MiddleTruncate className="font-mono">
                {sidecar.path}
              </MiddleTruncate>
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-800 dark:text-amber-200">
                Non-destructive sidecar
              </span>
              <div className="ms-auto flex items-center gap-2">
                <Button
                  data-vault-action="keep-editor"
                  disabled={busy}
                  onClick={() => keepEditor(sidecar.path)}
                  size="xs"
                  variant="outline"
                >
                  Keep editor
                </Button>
                <Button
                  data-vault-action="use-sidecar"
                  disabled={busy}
                  onClick={() => adoptSidecar(sidecar.path, sidecar.text)}
                  size="xs"
                >
                  Use sidecar
                </Button>
              </div>
            </div>
            <ol className="border-t border-border py-2 font-mono text-xs leading-6">
              {sidecarChanges.map(({ line, number }) => (
                <li className="flex gap-3 px-5" key={number}>
                  <span className="w-6 shrink-0 text-right text-muted-foreground tabular-nums">
                    {number}
                  </span>
                  <span className="min-w-0 whitespace-pre-wrap text-amber-900 dark:text-amber-100">
                    {line}
                  </span>
                </li>
              ))}
            </ol>
            <details className="border-t border-border text-xs">
              <summary className="cursor-pointer px-5 py-2 text-muted-foreground">
                Full sidecar file
              </summary>
              <pre className="max-h-48 overflow-auto px-5 pb-3 font-mono leading-6 whitespace-pre-wrap text-muted-foreground">
                {sidecar.text}
              </pre>
            </details>
          </div>
        )}
        <div
          className="flex min-h-9 items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground"
          data-conflict-count={sidecars.length}
          data-preserved-spans={status?.preserved ?? 0}
          data-reconcile-status={status?.kind}
        >
          <GitCompareArrowsIcon className="size-3.5 shrink-0" />
          <span className="truncate">{status?.text}</span>
        </div>
      </div>
    </div>
  );
}
