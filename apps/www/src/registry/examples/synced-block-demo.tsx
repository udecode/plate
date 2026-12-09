'use client';

import { createEditor, type EditorDocumentValue, type Value } from 'platejs';
import { EditorRoot, LinkPlugin } from 'platejs/react';
import {
  createPlateDocProjection,
  createWorkspace,
  type DocId,
  formatDocUrl,
  parseDocId,
} from 'platejs/workspace';
import { WorkspaceProvider } from 'platejs/workspace/react';
import {
  buildComponentStateRoot,
  createStatusTrackerData,
  createVotingTableData,
  SYNCED_BLOCK_TYPE,
  type SyncedTransclusionScope,
  toSyncedRootKey,
} from 'platejs/workspace/synced-block';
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
  UnlinkedMentionsDrawer,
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
const DOC_SECURITY = requireDocId('security-policy');

const DEMO_PLUGINS = [
  ...BasicNodesKit,
  LinkPlugin.configure({
    component: WorkspaceDocLinkElement,
    initialState: { allowedSchemes: ['http', 'https', 'mailto', 'tel', 'doc'] },
  }),
  ...SyncedBlockKit,
];

const SHARED_BLOCKS: ReadonlyArray<
  readonly [id: string, scope: SyncedTransclusionScope]
> = [
  ['launch-gate', 'section'],
  ['launch-vote', 'block'],
  ['launch-tracker', 'block'],
];

const buildSharedRoots = (): Record<string, Value> => ({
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
  ) as unknown as Value,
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
  ) as unknown as Value,
});

const buildDocValue = (
  lead: string,
  note: string,
  role: 'embed' | 'source'
): EditorDocumentValue => ({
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
        'Engineering · v4.0 release. ',
        'Ships the sync engine, usage pricing, and tenant SSO per our zero-trust encryption controls.',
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
        'Leadership review · Dec 3. ',
        'Track Q4 Launch Plan readiness before approving the production ship window.',
        'embed'
      ),
      keywords: ['leadership', 'approval', 'sign-off'],
      summary: 'Executive sign-off brief tracking release readiness.',
      title: 'Executive Brief',
    },
    {
      aliases: ['Tenant Security Standard'],
      id: DOC_SECURITY,
      initialValue: {
        children: [
          {
            children: [
              {
                text: 'All production workspaces enforce tenant SSO, zero-trust encryption controls, and audit logging.',
              },
            ],
            id: 'sec-p1',
            type: 'paragraph',
          },
        ],
      },
      keywords: ['encryption', 'sso', 'zero-trust', 'audit'],
      summary: 'Zero-trust encryption controls, tenant SSO, and audit policy.',
      title: 'Security Policy',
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
        <div className="flex h-full min-h-0 w-full flex-col gap-3 p-3 md:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                Launch Workspace
              </span>
              <span aria-hidden="true">·</span>
              <span data-slot="workspace-backlink-count">
                {state.backlinkCount}{' '}
                {state.backlinkCount === 1 ? 'backlink' : 'backlinks'}
              </span>
            </div>
            <UnlinkedMentionsDrawer
              backlinkCount={state.backlinkCount}
              mentions={state.mentions}
              onConvert={state.convertMention}
              onDismiss={state.dismissMention}
              onNavigateDoc={setFocusedDoc}
            />
          </div>
          <div className="grid min-h-0 w-full flex-1 grid-cols-1 gap-3 md:grid-cols-2">
            {VISIBLE_DOCS.map(({ id, title }) => {
              const editor = workspace.doc(id).editor();
              if (!editor) return null;
              return (
                <section
                  className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xs transition-shadow data-active:border-primary/60 data-active:ring-2 data-active:ring-primary/15"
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
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          <span className="size-1.5 rounded-full bg-emerald-500 motion-safe:animate-pulse" />
                          Live
                        </span>
                      </div>
                      <SyncedBlockToolbarButton />
                    </Toolbar>
                    <EditorContainer className="min-h-0 flex-1 overflow-y-auto">
                      <EditorFrame>
                        <Editor className="px-5 pt-4 pb-6" variant="none" />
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
