'use client';

import { cn } from 'cn';
import { Columns2Icon, GitCompareArrowsIcon } from 'lucide-react';
import type { EditorOptions } from 'platejs';
import { rootsReplace, valueOf } from 'platejs';
import { authoredEditor, authoredSetView } from 'platejs/authored';
import type { DocShareStoredRole } from 'platejs/labs/doc-share';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  CommentTaskAnchorsPlugin,
  CommentTasksPanel,
  setActiveCommentTaskAnchor,
  DocActiveSuggestionSync,
  DocPresenceStack,
  DocReviewSuggestionCard,
  DocumentExportButton,
  DocumentShareDialog,
  NamedVersionHistoryPanel,
  TwoDocCompareDialog,
} from '@/registry/components/editor/doc-share-dialog';
import { DOC_SHARE_ROLE_LABELS } from '@/registry/components/editor/doc-share-shell';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  actorForRole,
  createDocShareSeed,
  createLiveSpecValue,
  DOC_SHARE_PEOPLE,
  DOC_SHARE_USERS,
  type DocShareSeed,
  redlineSourceFor,
  resolveDocShareAccess,
  SHARE_BASE_URL,
  SPEC_TITLE,
  TASK_ANCHORS,
  TASK_THREAD_NOTES,
  VERSION_SNAPSHOTS,
} from './values/doc-share-value';

const PLUGINS = [
  ...BasicNodesKit,
  ...SuggestionKit,
  CommentTaskAnchorsPlugin.configure({
    initialState: { activeId: null, anchors: TASK_ANCHORS },
  }),
];

const roleLabel = (role: DocShareStoredRole) =>
  `${DOC_SHARE_ROLE_LABELS[role]} · ${DOC_SHARE_PEOPLE.find((p) => p.role === role)?.name.split(' ')[0]}`;

const threadIdAt = (target: EventTarget) =>
  target instanceof Element
    ? (target.closest('[data-thread-id]')?.getAttribute('data-thread-id') ??
      null)
    : null;

export default function DocShareDemo() {
  const [doc, setDoc] = React.useState(() => createDocShareSeed(Date.now()));
  const [role, setRole] = React.useState<DocShareStoredRole>('owner');
  const [startValue, setStartValue] =
    React.useState<EditorOptions['initialValue']>(createLiveSpecValue);
  const [dialog, setDialog] = React.useState<'compare' | 'share' | null>(null);
  // `null` keeps the responsive default: open on desktop, closed on mobile.
  const [railOpen, setRailOpen] = React.useState<boolean | null>(null);
  const [railTab, setRailTab] = React.useState<'tasks' | 'versions'>('tasks');
  const [activeThread, setActiveThread] = React.useState<string | null>(null);
  const canvasRef = React.useRef<HTMLElement>(null);
  const patch = (next: Partial<DocShareSeed>) => setDoc({ ...doc, ...next });
  const { docId, spaceId } = doc.policy;
  const actorId = actorForRole(role);
  const access = resolveDocShareAccess(actorId, doc);
  const actor = { actorId, role: access.role };
  const suggestOnly = access.allowed && access.syncAccess === 'suggest';
  // A new user means a new editor, so it starts from the current document.
  const editor = useCreateEditor({
    initialValue: startValue,
    plugins: PLUGINS,
    userId: actorId,
  });
  const isDesktop = () => matchMedia('(min-width: 768px)').matches;
  const switchRole = (next: DocShareStoredRole) => {
    if (next === role) return;
    setStartValue(valueOf(editor));
    setRole(next);
  };

  React.useEffect(() => {
    authoredSetView(editor, { intent: suggestOnly ? 'propose' : 'edit' });
  }, [editor, suggestOnly]);

  React.useEffect(() => {
    setActiveCommentTaskAnchor(editor, activeThread);
  }, [editor, activeThread]);

  return (
    <UserDirectoryProvider initialUsers={DOC_SHARE_USERS}>
      <EditorRoot
        editor={authoredEditor(editor)}
        readOnly={!access.allowed || access.syncAccess === 'read'}
      >
        <DocActiveSuggestionSync />
        <div
          className="relative flex h-full min-h-[640px] flex-col bg-background"
          data-slot="doc-share-demo"
        >
          <header className="flex h-12 shrink-0 items-center gap-1.5 border-b px-3">
            <h1 className="hidden min-w-0 flex-1 truncate text-sm font-semibold sm:block">
              {SPEC_TITLE}
            </h1>
            <DocPresenceStack
              activeActorId={actorId}
              className="me-1 hidden md:flex"
              members={doc.members.filter((m) => m.role !== 'viewer')}
              onSelect={(member) => switchRole(member.role)}
            />
            <Select
              onValueChange={(next) =>
                next && switchRole(next as DocShareStoredRole)
              }
              value={role}
            >
              <SelectTrigger
                aria-label="View as"
                className="max-sm:me-auto"
                size="sm"
              >
                <SelectValue>{roleLabel(role)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {DOC_SHARE_PEOPLE.map((p) => (
                  <SelectItem key={p.role} value={p.role}>
                    {roleLabel(p.role)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <DocumentExportButton
              access={access}
              fileName="q4-security-launch-spec.txt"
              policy={doc.policy}
            />
            <Button
              aria-label="Compare documents"
              className="extend-touch-target"
              onClick={() => setDialog('compare')}
              size="sm"
              variant="ghost"
            >
              <GitCompareArrowsIcon />
              <span className="hidden sm:inline">Compare</span>
            </Button>
            <Button
              className="extend-touch-target"
              onClick={() => setDialog('share')}
              size="sm"
            >
              Share
            </Button>
            <Button
              aria-label="Tasks and versions"
              className="extend-touch-target"
              onClick={() => setRailOpen(!(railOpen ?? isDesktop()))}
              size="icon-sm"
              variant="ghost"
            >
              <Columns2Icon />
            </Button>
          </header>

          <div className="relative flex min-h-0 flex-1">
            <section
              className="flex min-w-0 flex-1 flex-col"
              data-doc-share-canvas=""
              onPointerLeave={() => setActiveThread(null)}
              onPointerOver={(event) =>
                setActiveThread(threadIdAt(event.target))
              }
              ref={canvasRef}
            >
              <SuggestionReviewBar
                className={
                  railTab === 'tasks' && railOpen !== false
                    ? 'md:[&_[aria-label^="Accept_suggestion"]]:hidden md:[&_[aria-label^="Reject_suggestion"]]:hidden md:[&_[data-slot=suggestion-review-meta]]:hidden'
                    : undefined
                }
              />
              <EditorContainer className="flex-1 bg-background">
                <Editor
                  aria-label={SPEC_TITLE}
                  className="mx-auto max-w-2xl px-6 pt-8 pb-24 text-[16px] leading-[1.7] sm:px-10 [&_h1]:mb-4 [&_h1]:text-3xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_p]:mb-3"
                  variant="none"
                />
              </EditorContainer>
            </section>
            <aside
              className={cn(
                'w-80 shrink-0 flex-col border-s bg-background p-3 max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-10 max-md:shadow-lg',
                railOpen === null
                  ? 'hidden md:flex'
                  : railOpen
                    ? 'flex'
                    : 'hidden'
              )}
              data-slot="doc-share-rail"
            >
              <Tabs
                className="min-h-0 flex-1"
                onValueChange={(value) =>
                  setRailTab(value === 'versions' ? 'versions' : 'tasks')
                }
                value={railTab}
              >
                <TabsList className="w-full">
                  <TabsTrigger value="tasks">Review</TabsTrigger>
                  <TabsTrigger value="versions">Versions</TabsTrigger>
                </TabsList>
                <TabsContent className="overflow-y-auto" value="tasks">
                  <DocReviewSuggestionCard
                    members={doc.members}
                    readOnly={!access.allowed || access.syncAccess === 'read'}
                  />
                  <CommentTasksPanel
                    activeThreadId={activeThread}
                    actor={actor}
                    anchorQuotes={TASK_ANCHORS}
                    docId={docId}
                    linkedThreadIds={Object.keys(TASK_ANCHORS)}
                    members={doc.members}
                    nowMs={doc.nowMs}
                    onTaskHover={setActiveThread}
                    onTaskSelect={(threadId) => {
                      if (!isDesktop()) setRailOpen(false);
                      setActiveThread(threadId);
                      canvasRef.current
                        ?.querySelector(`[data-thread-id="${threadId}"]`)
                        ?.scrollIntoView({
                          behavior: 'smooth',
                          block: 'center',
                        });
                    }}
                    onTasksChange={(tasks) => patch({ tasks })}
                    spaceId={spaceId}
                    tasks={doc.tasks}
                    threadNotes={TASK_THREAD_NOTES}
                  />
                </TabsContent>
                <TabsContent className="overflow-y-auto" value="versions">
                  <NamedVersionHistoryPanel
                    access={access}
                    docId={docId}
                    nowMs={doc.nowMs}
                    onRestore={({ snapshotRef = '' }) => {
                      const children = VERSION_SNAPSHOTS[snapshotRef];
                      if (children) {
                        editor.update((tx) => {
                          rootsReplace(tx, undefined, children);
                        });
                      }
                    }}
                    onVersionsChange={(versions) => patch({ versions })}
                    spaceId={spaceId}
                    versions={doc.versions}
                  />
                </TabsContent>
              </Tabs>
            </aside>
          </div>

          <DocumentShareDialog
            actor={actor}
            docTitle={SPEC_TITLE}
            links={doc.links}
            members={doc.members}
            nowMs={doc.nowMs}
            onLinksChange={(links) => patch({ links })}
            onMembersChange={(members) => patch({ members })}
            onOpenChange={(open) => setDialog(open ? 'share' : null)}
            onPolicyChange={(policy) => patch({ policy })}
            open={dialog === 'share'}
            policy={doc.policy}
            shareUrl={SHARE_BASE_URL}
          />
          <TwoDocCompareDialog
            onOpenChange={(open) => setDialog(open ? 'compare' : null)}
            open={dialog === 'compare'}
            plugins={BasicNodesKit}
            sources={[redlineSourceFor(actorId, doc)]}
            target={{
              access,
              docId,
              policy: doc.policy,
              spaceId,
              title: SPEC_TITLE,
            }}
          />
        </div>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
