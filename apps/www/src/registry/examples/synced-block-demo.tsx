'use client';

import {
  createEditor,
  type DocumentJSON,
  LinkPlugin,
  type NodeJSON,
} from 'platejs';
import {
  createPlateDocProjection,
  createWorkspace,
  type DocId,
  formatDocUrl,
  parseDocId,
  buildComponentStateRoot,
  createStatusTrackerData,
  createVotingTableData,
  SYNCED_BLOCK_TYPE,
  type SyncedTransclusionScope,
  toSyncedRootKey,
} from 'platejs/labs/workspace';
import { WorkspaceProvider } from 'platejs/labs/workspace/react';
import { EditorRoot, nodeView } from 'platejs/react';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  SyncedBlockKit,
  SyncedBlockToolbarButton,
  SyncedBlockWorkspaceProvider,
  useWorkspaceSyncedTransclusion,
  WorkspaceDocLinkElement,
} from '@/registry/components/editor/synced-block';
import { Toolbar } from '@/registry/components/editor/toolbar';

const requireDocId = (raw: string): DocId => {
  const id = parseDocId(raw);
  if (!id) throw new Error(`Invalid docId: ${raw}`);
  return id;
};

const DOC_LAUNCH = requireDocId('q4-launch-plan');
const DOC_BRIEF = requireDocId('executive-brief');

const DEMO_PLUGINS = [
  ...BasicNodesKit,
  LinkPlugin.configure({
    initialState: { allowedSchemes: ['http', 'https', 'mailto', 'tel', 'doc'] },
  }),
  nodeView({
    component: WorkspaceDocLinkElement,
    type: LinkPlugin.key,
  }),
  ...SyncedBlockKit,
];

const SHARED_BLOCKS: ReadonlyArray<
  readonly [id: string, scope: SyncedTransclusionScope]
> = [
  ['launch-vote', 'block'],
  ['launch-gate', 'section'],
  ['launch-tracker', 'block'],
];

const buildSharedRoots = (): Record<string, readonly NodeJSON[]> => ({
  [toSyncedRootKey('launch-gate')]: [
    {
      children: [
        { bold: true, text: 'Launch Readiness Gate:' },
        {
          text: ' freeze the public API, publish pricing, and complete the Security Policy sign-off.',
        },
      ],
      id: 'gate-p1',
      type: 'paragraph',
    },
  ],
  [toSyncedRootKey('launch-vote')]: buildComponentStateRoot(
    'voting_table',
    createVotingTableData({
      options: (
        [
          ['dec10', 'Ship Dec 10 (Fast Track)', 'alice'],
          ['dec17', 'Ship Dec 17 (Full Hardening)', 'bob'],
        ] as const
      ).map(([id, label, owner]) => ({
        id,
        label,
        owner,
        votes: { [owner]: 1 },
      })),
      quorum: 3,
      title: 'Q4 Release Window Vote',
    })
  ) as unknown as readonly NodeJSON[],
  [toSyncedRootKey('launch-tracker')]: buildComponentStateRoot(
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
  ) as unknown as readonly NodeJSON[],
});

const buildDocValue = (
  lead: string,
  note: string,
  role: 'embed' | 'source'
): DocumentJSON => ({
  children: [
    {
      children: [
        { bold: true, text: lead },
        { italic: true, text: note },
      ],
      id: role === 'source' ? 'launch-intro' : 'brief-intro',
      type: 'paragraph',
    },
    ...SHARED_BLOCKS.map(([blockId, scope]) => ({
      childRoots: { body: toSyncedRootKey(blockId) },
      children: [{ text: '' }],
      ...(role === 'embed'
        ? {
            docUrl: formatDocUrl({ blockId, id: DOC_LAUNCH }),
            sourceTitle: 'Q4 Launch Plan',
          }
        : {}),
      transclusionRole: role,
      transclusionScope: scope,
      type: SYNCED_BLOCK_TYPE,
    })),
  ],
  roots: buildSharedRoots(),
});

const createDemoWorkspace = () => {
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: DEMO_PLUGINS }),
    projection: createPlateDocProjection(),
  });
  const seedDocs = [
    {
      aliases: ['v4.0 Launch Plan'],
      id: DOC_LAUNCH,
      initialValue: buildDocValue(
        'Engineering · v4.0. ',
        'Vote, gate, and milestones stay live across both docs.',
        'source'
      ),
      keywords: ['release', 'pricing', 'milestones'],
      summary: 'Engineering release plan covering API freeze and rollout.',
      title: 'Q4 Launch Plan',
    },
    {
      aliases: ['Leadership Review'],
      id: DOC_BRIEF,
      initialValue: buildDocValue(
        'Leadership · Dec 3. ',
        'Live mirror of Q4 Launch Plan readiness for sign-off.',
        'embed'
      ),
      keywords: ['leadership', 'approval', 'sign-off'],
      summary: 'Executive sign-off brief tracking release readiness.',
      title: 'Executive Brief',
    },
  ];
  for (const doc of seedDocs) {
    workspace.create({
      id: doc.id,
      initialValue: doc.initialValue,
      summary: {
        aliases: doc.aliases,
        properties: { keywords: doc.keywords, summary: doc.summary },
        title: doc.title,
      },
    });
  }
  return workspace;
};

const VISIBLE_DOCS = [
  { id: DOC_LAUNCH, title: 'Q4 Launch Plan' },
  { id: DOC_BRIEF, title: 'Executive Brief' },
] as const;

export default function SyncedBlockDemo() {
  const [workspace] = React.useState(createDemoWorkspace);
  const [focusedDoc, setFocusedDoc] = React.useState<string>(DOC_LAUNCH);
  const state = useWorkspaceSyncedTransclusion(workspace, {
    destroyOnUnmount: true,
  });

  return (
    <WorkspaceProvider workspace={workspace}>
      <SyncedBlockWorkspaceProvider
        activeActor="carol"
        activeDocumentId={focusedDoc}
        canManageQuorum={false}
        entries={state.entries}
        onNavigateHost={setFocusedDoc}
        onPublishRoot={state.publishRoot}
        onUnsyncAll={state.unsyncAll}
        workspace={workspace}
      >
        <div className="flex h-full min-h-0 w-full flex-col p-2.5 md:p-4">
          <div className="grid min-h-0 w-full flex-1 grid-cols-1 gap-2.5 md:grid-cols-2 md:gap-3">
            {VISIBLE_DOCS.map(({ id, title }) => {
              const editor = workspace.doc(id).editor();
              if (!editor) return null;
              return (
                <section
                  className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-input bg-background shadow-2xs transition-colors data-active:border-foreground/25"
                  data-active={focusedDoc === id || undefined}
                  data-slot={`synced-doc-pane-${id}`}
                  key={id}
                  onFocusCapture={() => setFocusedDoc(id)}
                >
                  <EditorRoot editor={editor}>
                    <Toolbar className="shrink-0 justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-sm font-semibold">
                          {title}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          <span className="size-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
                          Live
                        </span>
                      </div>
                      <SyncedBlockToolbarButton />
                    </Toolbar>
                    <EditorContainer className="min-h-0 flex-1 overflow-y-auto">
                      <EditorFrame>
                        <Editor
                          className="px-3.5 pt-2 pb-4 text-sm sm:px-5 sm:pt-3 sm:pb-5 sm:text-base"
                          variant="none"
                        />
                      </EditorFrame>
                    </EditorContainer>
                  </EditorRoot>
                </section>
              );
            })}
          </div>
        </div>
      </SyncedBlockWorkspaceProvider>
    </WorkspaceProvider>
  );
}
