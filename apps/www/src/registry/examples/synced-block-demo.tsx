'use client';

import type { EditorDocumentValue, Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  SyncedBlockKit,
  SyncedBlockPlugin,
  SyncedBlockToolbarButton,
  type SyncedBlockWorkspaceEntry,
  SyncedBlockWorkspaceProvider,
  useSyncedBlockWorkspace,
} from '@/registry/components/editor/synced-block';
import {
  buildComponentStateRoot,
  createStatusTrackerData,
  createVotingTableData,
  parseSyncedRootKey,
  SYNCED_BLOCK_TYPE,
  toSyncedRootKey,
} from '@/registry/components/editor/synced-block-engine';
import {
  extractSyncedBlockIdsFromSlice,
  unsyncSyncedBlockPortal,
} from '@/registry/components/editor/synced-block-plugin';
import { Toolbar } from '@/registry/components/editor/toolbar';

// The engine types component-state roots as plain records; editor roots take Value.
const SHARED_CONTENT = {
  'launch-gate': [
    {
      children: [
        { bold: true, text: 'Launch Readiness Gate:' },
        { text: ' freeze the public API, publish pricing, pass security.' },
      ],
      type: 'paragraph',
    },
  ],
  'launch-vote': buildComponentStateRoot(
    'voting_table',
    createVotingTableData({
      options: [
        {
          id: 'dec10',
          label: 'Ship Dec 10 (Fast Track)',
          owner: 'alice',
          votes: { alice: 1 },
        },
        {
          id: 'dec17',
          label: 'Ship Dec 17 (Full Hardening)',
          owner: 'bob',
          votes: { bob: 1 },
        },
      ],
      quorum: 3,
      title: 'Q4 Release Window Vote',
    })
  ) as unknown as Value,
  'launch-tracker': buildComponentStateRoot(
    'status_tracker',
    createStatusTrackerData({
      items: (
        [
          ['notes', 'Release notes', 'alice', 'completed', 'Dec 4'],
          ['guide', 'Migration guide', 'bob', 'in_progress', 'Dec 6'],
          ['audit', 'Security audit', 'carol', 'blocked', 'Dec 8'],
        ] as const
      ).map(([id, title, owner, status, dueDate]) => ({
        dueDate,
        id,
        owner,
        status,
        title,
      })),
      title: 'Launch Milestone Tracker',
    })
  ) as unknown as Value,
};

const HOSTS = [
  { documentId: 'doc-a', isOriginal: true, title: 'Q4 Launch Plan' },
  { documentId: 'doc-b', title: 'Executive Brief' },
];

const INITIAL_ENTRIES = new Map<string, SyncedBlockWorkspaceEntry>(
  Object.entries(SHARED_CONTENT).map(([syncedId, content]) => [
    syncedId,
    { content, hosts: HOSTS, revision: 1, syncedId },
  ])
);

const createDocument = (lead: string, note: string): EditorDocumentValue => ({
  children: [
    {
      children: [
        { bold: true, text: lead },
        { italic: true, text: note },
      ],
      type: 'paragraph',
    },
    ...Object.keys(SHARED_CONTENT).map((syncedId) => ({
      childRoots: { body: toSyncedRootKey(syncedId) },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    })),
  ],
  roots: Object.fromEntries(
    Object.entries(SHARED_CONTENT).map(([id, root]) => [
      toSyncedRootKey(id),
      root,
    ])
  ),
});

const DOCUMENTS = [
  {
    id: 'doc-a',
    initialValue: createDocument(
      'Engineering · v4.0 release. ',
      'Ships the new sync engine, usage-based pricing, and SSO for every workspace.'
    ),
    title: 'Q4 Launch Plan',
  },
  {
    id: 'doc-b',
    initialValue: createDocument(
      'Leadership review · Dec 3. ',
      'Approve the ship window once the readiness gate and milestones are green.'
    ),
    title: 'Executive Brief',
  },
];

const DEMO_PLUGINS = [...BasicNodesKit, ...SyncedBlockKit];

function SyncedDocumentPane({
  id: documentId,
  initialValue,
  title,
}: Readonly<{
  id: string;
  initialValue: EditorDocumentValue;
  title: string;
}>) {
  const workspace = useSyncedBlockWorkspace();
  const entries = workspace?.entries;
  const applyingRemoteRef = React.useRef(false);
  const lastRootsRef = React.useRef<Record<string, Value>>({});
  const editor = useCreateEditor({ initialValue, plugins: DEMO_PLUGINS });

  React.useEffect(() => {
    editor.plugin(SyncedBlockPlugin).store.set({
      readSyncedBlock: (id) => {
        const entry = entries?.get(id);
        return Promise.resolve(
          entry && !entry.detached
            ? { content: entry.content, id, revision: entry.revision }
            : null
        );
      },
    });
  }, [editor, entries]);

  const handleValueChange = () => {
    if (applyingRemoteRef.current) return;
    for (const [key, root] of Object.entries(editor.read.value().roots ?? {})) {
      const syncedId = parseSyncedRootKey(key);
      if (!syncedId || lastRootsRef.current[key] === root) continue;
      lastRootsRef.current[key] = root;
      workspace?.onPublishRoot(syncedId, root, documentId);
    }
  };

  // Mirror remote edits in, and unwrap local portals once "Unsync all" detaches them.
  React.useEffect(() => {
    if (!entries) return;
    applyingRemoteRef.current = true;
    try {
      const blocks = [...editor.read.value().children.entries()].reverse();
      for (const [index, node] of blocks) {
        const slice = { content: [node], openEnd: 0, openStart: 0 };
        const ids = extractSyncedBlockIdsFromSlice(slice);
        const detached = ids.some((id) => entries.get(id)?.detached);
        if (detached) unsyncSyncedBlockPortal(editor, [index]);
      }
      const roots = editor.read.value().roots ?? {};
      const updates: Array<[string, Value]> = [];
      for (const { content, detached, syncedId } of entries.values()) {
        const key = toSyncedRootKey(syncedId);
        const current = roots[key];
        if (detached || !current || current === content) continue;
        if (lastRootsRef.current[key] === content) continue;
        updates.push([key, content]);
      }
      if (updates.length > 0) {
        editor.update((tx) => {
          for (const [key, content] of updates) {
            lastRootsRef.current[key] = content;
            tx.roots.replace(key, content);
          }
        });
      }
    } finally {
      applyingRemoteRef.current = false;
    }
  }, [editor, entries]);

  return (
    <section
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xs transition-shadow data-active:border-primary/60 data-active:ring-2 data-active:ring-primary/15"
      data-active={workspace?.activeDocumentId === documentId || undefined}
      data-slot={`synced-doc-pane-${documentId}`}
      onFocusCapture={() => workspace?.onNavigateHost?.(documentId)}
    >
      <EditorRoot editor={editor} onValueChange={handleValueChange}>
        <Toolbar className="justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold">{title}</span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <span className="size-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
              Live
            </span>
          </div>
          <SyncedBlockToolbarButton />
        </Toolbar>
        <EditorContainer>
          <EditorFrame>
            <Editor className="px-6 pt-4 pb-6" variant="none" />
          </EditorFrame>
        </EditorContainer>
      </EditorRoot>
    </section>
  );
}

export default function SyncedBlockDemo() {
  const [focusedDoc, setFocusedDoc] = React.useState('doc-a');
  const [entries, setEntries] = React.useState(INITIAL_ENTRIES);

  const patchEntry = (
    syncedId: string,
    patch: Partial<SyncedBlockWorkspaceEntry>,
    sourceDocId?: string
  ) =>
    setEntries((prev) => {
      const current = prev.get(syncedId);
      const content = patch.content ?? current?.content;
      if (!content || current?.content === patch.content) return prev;
      return new Map(prev).set(syncedId, {
        hosts: HOSTS.filter((host) => host.documentId === sourceDocId),
        syncedId,
        ...current,
        ...patch,
        content,
        revision: (current?.revision ?? 0) + 1,
      });
    });

  return (
    <SyncedBlockWorkspaceProvider
      activeActor="carol"
      activeDocumentId={focusedDoc}
      canManageQuorum={false}
      entries={entries}
      onNavigateHost={setFocusedDoc}
      onPublishRoot={(syncedId, content, sourceDocId) =>
        patchEntry(syncedId, { content }, sourceDocId)
      }
      onUnsyncAll={(syncedId) => patchEntry(syncedId, { detached: true })}
    >
      <div className="grid w-full grid-cols-1 gap-3 p-3 md:grid-cols-2 md:p-4">
        {DOCUMENTS.map((doc) => (
          <SyncedDocumentPane key={doc.id} {...doc} />
        ))}
      </div>
    </SyncedBlockWorkspaceProvider>
  );
}
