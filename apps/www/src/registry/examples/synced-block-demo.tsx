'use client';

import {
  BaseBoldPlugin,
  BaseHeadingPlugin,
  BaseItalicPlugin,
  BaseParagraphPlugin,
  type EditorDocumentValue,
  type Value,
} from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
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
} from '@/registry/components/editor/synced-block';
import {
  applyStatusTrackerMutation,
  applyVoteMutation,
  buildComponentStateRoot,
  createStatusTrackerData,
  createVotingTableData,
  extractComponentStateFromRoot,
  SYNCED_BLOCK_TYPE,
  toSyncedRootKey,
} from '@/registry/components/editor/synced-block-engine';
import { unsyncSyncedBlockPortal } from '@/registry/components/editor/synced-block-plugin';
import { Toolbar } from '@/registry/components/editor/toolbar';

const PORTAL_ID = 'launch-brief';
const VOTE_ID = 'launch-date-vote';
const TRACKER_ID = 'launch-tracker';

const INITIAL_PORTAL_CONTENT: Value = [
  {
    children: [
      {
        text: 'Launch Readiness Gate: freeze public APIs, publish updated pricing, and complete final security sign-off.',
      },
    ],
    type: 'paragraph',
  },
];

const INITIAL_VOTE_ROOT = buildComponentStateRoot(
  'voting_table',
  createVotingTableData({
    options: [
      {
        id: 'opt-dec10',
        label: 'Ship Dec 10 (Fast Track)',
        owner: 'alice',
        votes: { alice: 1 },
      },
      {
        id: 'opt-dec17',
        label: 'Ship Dec 17 (Full Hardening)',
        owner: 'bob',
        votes: { bob: 1 },
      },
    ],
    quorum: 3,
    title: 'Q4 Release Window Vote',
    voteMode: 'single',
  })
) as unknown as Value;

const INITIAL_TRACKER_ROOT = buildComponentStateRoot(
  'status_tracker',
  createStatusTrackerData({
    items: [
      {
        dueDate: 'Dec 4',
        id: 'trk-1',
        owner: 'alice',
        status: 'completed',
        title: 'Finalize release notes',
      },
      {
        dueDate: 'Dec 6',
        id: 'trk-2',
        owner: 'bob',
        status: 'in_progress',
        title: 'Publish deployment guide',
      },
      {
        dueDate: 'Dec 8',
        id: 'trk-3',
        owner: 'carol',
        status: 'blocked',
        title: 'External security sign-off',
      },
    ],
    title: 'Launch Milestone Tracker',
  })
) as unknown as Value;

const ACTORS = [
  { id: 'alice', label: 'Alice (Owner)', canManageQuorum: true },
  { id: 'bob', label: 'Bob (Editor)', canManageQuorum: false },
  { id: 'carol', label: 'Carol (Reviewer)', canManageQuorum: false },
  { id: 'guest', label: 'External Guest (Restricted)', canManageQuorum: false },
] as const;

const createInitialEntries = (): Map<string, SyncedBlockWorkspaceEntry> =>
  new Map([
    [
      PORTAL_ID,
      {
        allowedActors: ['alice', 'bob', 'carol'],
        content: INITIAL_PORTAL_CONTENT,
        hosts: [
          { documentId: 'doc-a', isOriginal: true, title: 'Q4 Launch Plan' },
          { documentId: 'doc-b', title: 'Executive Brief' },
        ],
        revision: 1,
        syncedId: PORTAL_ID,
      },
    ],
    [
      VOTE_ID,
      {
        allowedActors: ['alice', 'bob', 'carol'],
        content: INITIAL_VOTE_ROOT,
        hosts: [
          { documentId: 'doc-a', isOriginal: true, title: 'Q4 Launch Plan' },
          { documentId: 'doc-b', title: 'Executive Brief' },
        ],
        revision: 1,
        syncedId: VOTE_ID,
      },
    ],
    [
      TRACKER_ID,
      {
        allowedActors: ['alice', 'bob', 'carol'],
        content: INITIAL_TRACKER_ROOT,
        hosts: [
          { documentId: 'doc-a', isOriginal: true, title: 'Q4 Launch Plan' },
          { documentId: 'doc-b', title: 'Executive Brief' },
        ],
        revision: 1,
        syncedId: TRACKER_ID,
      },
    ],
  ]);

const DOC_A_INITIAL: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Q4 Launch Plan' }],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Shared release gate, vote, and milestone tracker live-synced with Executive Brief.',
        },
      ],
      type: 'paragraph',
    },
    {
      childRoots: { body: toSyncedRootKey(PORTAL_ID) },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    },
    {
      childRoots: { body: toSyncedRootKey(VOTE_ID) },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    },
    {
      childRoots: { body: toSyncedRootKey(TRACKER_ID) },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    },
  ],
  roots: {
    [toSyncedRootKey(PORTAL_ID)]: INITIAL_PORTAL_CONTENT,
    [toSyncedRootKey(TRACKER_ID)]: INITIAL_TRACKER_ROOT,
    [toSyncedRootKey(VOTE_ID)]: INITIAL_VOTE_ROOT,
  },
};

const DOC_B_INITIAL: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Executive Brief' }],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Live summary for leadership. Any edit, vote, or status update syncs both ways.',
        },
      ],
      type: 'paragraph',
    },
    {
      childRoots: { body: toSyncedRootKey(PORTAL_ID) },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    },
    {
      childRoots: { body: toSyncedRootKey(VOTE_ID) },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    },
    {
      childRoots: { body: toSyncedRootKey(TRACKER_ID) },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    },
  ],
  roots: {
    [toSyncedRootKey(PORTAL_ID)]: INITIAL_PORTAL_CONTENT,
    [toSyncedRootKey(TRACKER_ID)]: INITIAL_TRACKER_ROOT,
    [toSyncedRootKey(VOTE_ID)]: INITIAL_VOTE_ROOT,
  },
};

const DEMO_PLUGINS = [
  BaseParagraphPlugin,
  BaseHeadingPlugin,
  BaseBoldPlugin,
  BaseItalicPlugin,
  ...SyncedBlockKit,
];

const REDACTED_PLACEHOLDER_ROOT: Value = [
  { children: [{ text: '' }], type: 'paragraph' },
];

function SyncedDocumentPane({
  activeActorId,
  documentId,
  entries,
  highlighted,
  initialValue,
  onPublishRoot,
  title,
}: Readonly<{
  activeActorId: string;
  documentId: string;
  entries: ReadonlyMap<string, SyncedBlockWorkspaceEntry>;
  highlighted: boolean;
  initialValue: EditorDocumentValue;
  onPublishRoot: (
    syncedId: string,
    content: Value,
    sourceDocId: string
  ) => void;
  title: string;
}>) {
  const applyingRemoteRef = React.useRef(false);
  const lastRootsRef = React.useRef<Record<string, Value>>({});

  const editor = useCreateEditor({
    initialValue,
    plugins: DEMO_PLUGINS,
  });

  React.useEffect(() => {
    editor.plugin(SyncedBlockPlugin).store.set({
      readSyncedBlock: (id) => {
        const entry = entries.get(id);
        if (!entry || entry.detached) return Promise.resolve(null);
        return Promise.resolve({
          content: entry.content,
          detached: entry.detached,
          id: entry.syncedId,
          revision: entry.revision,
        });
      },
    });
  }, [editor, entries]);

  // Push local synced:* root edits to the shared workspace store
  const handleEditorChange = React.useCallback(() => {
    if (applyingRemoteRef.current) return;
    const { roots } = editor.read.value();
    if (!roots) return;
    for (const [key, rootVal] of Object.entries(roots)) {
      if (!key.startsWith('synced:')) continue;
      const id = key.slice('synced:'.length);
      const entry = entries.get(id);
      if (
        entry?.allowedActors &&
        !entry.allowedActors.includes(activeActorId)
      ) {
        continue;
      }
      if (lastRootsRef.current[key] !== rootVal) {
        lastRootsRef.current[key] = rootVal;
        onPublishRoot(id, rootVal, documentId);
      }
    }
  }, [activeActorId, documentId, editor, entries, onPublishRoot]);

  // Apply remote updates from sibling documents or Loop mutations, stripping denied roots
  // and unwrapping sibling portals when a component is detached via Unsync all.
  React.useEffect(() => {
    const doc = editor.read.value();
    const detachedRootKeys = new Set<string>();
    for (const [id, entry] of entries) {
      if (entry.detached) {
        detachedRootKeys.add(toSyncedRootKey(id));
      }
    }

    if (detachedRootKeys.size > 0) {
      const pathsToUnwrap: number[][] = [];
      for (let i = 0; i < doc.children.length; i += 1) {
        const node = doc.children[i] as Record<string, unknown>;
        const childRoots = node?.childRoots as
          | Record<string, unknown>
          | undefined;
        const bodyKey =
          typeof childRoots?.body === 'string' ? childRoots.body : null;
        if (
          node?.type === SYNCED_BLOCK_TYPE &&
          bodyKey !== null &&
          detachedRootKeys.has(bodyKey)
        ) {
          pathsToUnwrap.push([i]);
        }
      }
      if (pathsToUnwrap.length > 0) {
        applyingRemoteRef.current = true;
        try {
          for (let i = pathsToUnwrap.length - 1; i >= 0; i -= 1) {
            unsyncSyncedBlockPortal(editor, pathsToUnwrap[i]);
          }
        } finally {
          applyingRemoteRef.current = false;
        }
      }
    }

    const currentRoots = editor.read.value().roots ?? {};
    const updates: Array<[string, Value]> = [];
    for (const [id, entry] of entries) {
      if (entry.detached) continue;
      const rootKey = toSyncedRootKey(id);
      if (currentRoots[rootKey] === undefined) continue;
      const allowed =
        !entry.allowedActors || entry.allowedActors.includes(activeActorId);
      const targetContent = allowed ? entry.content : REDACTED_PLACEHOLDER_ROOT;
      if (
        currentRoots[rootKey] !== targetContent &&
        lastRootsRef.current[rootKey] !== targetContent
      ) {
        updates.push([rootKey, targetContent]);
      }
    }
    if (updates.length === 0) return;

    applyingRemoteRef.current = true;
    try {
      editor.update((tx) => {
        for (const [rootKey, content] of updates) {
          lastRootsRef.current[rootKey] = content;
          tx.roots.replace(rootKey, content);
        }
      });
    } finally {
      applyingRemoteRef.current = false;
    }
  }, [activeActorId, editor, entries]);

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border bg-background transition-shadow ${
        highlighted ? 'border-primary ring-2 ring-primary/25' : 'border-border'
      }`}
      data-slot={`synced-doc-pane-${documentId}`}
    >
      <EditorRoot editor={editor} onValueChange={handleEditorChange}>
        <Toolbar className="justify-between border-b border-border px-3 py-1.5">
          <span className="text-xs font-semibold text-foreground">{title}</span>
          <SyncedBlockToolbarButton />
        </Toolbar>
        <EditorContainer className="min-h-[420px]">
          <EditorFrame>
            <Editor
              className="px-5 py-4 text-sm"
              placeholder="Write document content..."
              variant="none"
            />
          </EditorFrame>
        </EditorContainer>
      </EditorRoot>
    </div>
  );
}

export default function SyncedBlockDemo() {
  const [activeActorId, setActiveActorId] =
    React.useState<(typeof ACTORS)[number]['id']>('alice');
  const [focusedDoc, setFocusedDoc] = React.useState<string>('doc-a');
  const [resetVersion, setResetVersion] = React.useState(0);
  const [entries, setEntries] = React.useState<
    Map<string, SyncedBlockWorkspaceEntry>
  >(() => createInitialEntries());

  const actorInfo = ACTORS.find((a) => a.id === activeActorId) ?? ACTORS[0];

  const handlePublishRoot = React.useCallback(
    (syncedId: string, content: Value) => {
      setEntries((prev) => {
        const current = prev.get(syncedId);
        if (current && current.content === content) return prev;
        const next = new Map(prev);
        next.set(syncedId, {
          allowedActors: current?.allowedActors ?? ['alice', 'bob', 'carol'],
          content,
          detached: current?.detached ?? false,
          hosts: current?.hosts ?? [
            { documentId: 'doc-a', isOriginal: true, title: 'Q4 Launch Plan' },
          ],
          revision: (current?.revision ?? 0) + 1,
          syncedId,
        });
        return next;
      });
    },
    []
  );

  const handleVoteMutate = React.useCallback(
    (syncedId: string, mutation: Parameters<typeof applyVoteMutation>[1]) => {
      setEntries((prev) => {
        const current = prev.get(syncedId);
        if (!current) return prev;
        const state = extractComponentStateFromRoot(current.content);
        if (state?.componentKind !== 'voting_table') return prev;
        const result = applyVoteMutation(state.componentData, mutation);
        if (!result.ok) return prev;
        const nextRoot = buildComponentStateRoot(
          'voting_table',
          result.data
        ) as unknown as Value;
        const next = new Map(prev);
        next.set(syncedId, {
          ...current,
          content: nextRoot,
          revision: current.revision + 1,
        });
        return next;
      });
    },
    []
  );

  const handleTrackerMutate = React.useCallback(
    (
      syncedId: string,
      mutation: Parameters<typeof applyStatusTrackerMutation>[1]
    ) => {
      setEntries((prev) => {
        const current = prev.get(syncedId);
        if (!current) return prev;
        const state = extractComponentStateFromRoot(current.content);
        if (state?.componentKind !== 'status_tracker') return prev;
        const result = applyStatusTrackerMutation(
          state.componentData,
          mutation
        );
        if (!result.ok) return prev;
        const nextRoot = buildComponentStateRoot(
          'status_tracker',
          result.data
        ) as unknown as Value;
        const next = new Map(prev);
        next.set(syncedId, {
          ...current,
          content: nextRoot,
          revision: current.revision + 1,
        });
        return next;
      });
    },
    []
  );

  const handleUnsyncAll = React.useCallback((syncedId: string) => {
    setEntries((prev) => {
      const current = prev.get(syncedId);
      if (!current) return prev;
      const next = new Map(prev);
      next.set(syncedId, {
        ...current,
        detached: true,
        revision: current.revision + 1,
      });
      return next;
    });
  }, []);

  const handleReset = () => {
    setEntries(createInitialEntries());
    setActiveActorId('alice');
    setFocusedDoc('doc-a');
    setResetVersion((prev) => prev + 1);
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Active actor:
          </span>
          {ACTORS.map((actor) => (
            <Button
              className="h-7 px-2.5 text-xs"
              key={actor.id}
              onClick={() => setActiveActorId(actor.id)}
              size="xs"
              type="button"
              variant={activeActorId === actor.id ? 'default' : 'outline'}
            >
              {actor.label}
            </Button>
          ))}
        </div>
        <Button
          className="h-7 px-2.5 text-xs"
          onClick={handleReset}
          size="xs"
          type="button"
          variant="ghost"
        >
          Reset demo
        </Button>
      </div>

      <SyncedBlockWorkspaceProvider
        activeActor={actorInfo.id}
        activeDocumentId={focusedDoc}
        canManageQuorum={actorInfo.canManageQuorum}
        entries={entries}
        onNavigateHost={(docId) => setFocusedDoc(docId)}
        onPublishRoot={handlePublishRoot}
        onStatusTrackerMutate={handleTrackerMutate}
        onUnsyncAll={handleUnsyncAll}
        onVoteMutate={handleVoteMutate}
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <SyncedDocumentPane
            activeActorId={activeActorId}
            documentId="doc-a"
            entries={entries}
            highlighted={focusedDoc === 'doc-a'}
            initialValue={DOC_A_INITIAL}
            key={`doc-a-${resetVersion}`}
            onPublishRoot={handlePublishRoot}
            title="Document A · Q4 Launch Plan"
          />
          <SyncedDocumentPane
            activeActorId={activeActorId}
            documentId="doc-b"
            entries={entries}
            highlighted={focusedDoc === 'doc-b'}
            initialValue={DOC_B_INITIAL}
            key={`doc-b-${resetVersion}`}
            onPublishRoot={handlePublishRoot}
            title="Document B · Executive Brief"
          />
        </div>
      </SyncedBlockWorkspaceProvider>
    </div>
  );
}
