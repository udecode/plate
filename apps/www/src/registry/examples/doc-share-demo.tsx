'use client';

import { cn } from 'cn';
import { Columns2Icon, GitCompareArrowsIcon } from 'lucide-react';
import type { InitialValue } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  CommentTasksPanel,
  DocumentExportButton,
  DocumentShareDialog,
  NamedVersionHistoryPanel,
  TwoDocCompareDialog,
} from '@/registry/components/editor/doc-share-dialog';
import { DOC_SHARE_ROLE_LABELS } from '@/registry/components/editor/doc-share-static';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  actorForRole,
  createDocShareSeed,
  DOC_SHARE_PEOPLE,
  DOC_SHARE_USERS,
  type DocShareSeed,
  redlineSourceFor,
  resolveDocShareAccess,
  SHARE_BASE_URL,
  SPEC_TITLE,
  SPEC_VALUE,
  VERSION_SNAPSHOTS,
} from '@/registry/examples/values/doc-share-value';
import type { DocShareStoredRole } from '@/registry/lib/doc-share-engine';

const PLUGINS = [...BasicNodesKit, ...SuggestionKit];

export default function DocShareDemo() {
  const [doc, setDoc] = React.useState(() => createDocShareSeed(Date.now()));
  const [role, setRole] = React.useState<DocShareStoredRole>('owner');
  const [startValue, setStartValue] = React.useState<InitialValue>(SPEC_VALUE);
  const [dialog, setDialog] = React.useState<'compare' | 'share' | null>(null);
  // `null` keeps the responsive default: open on desktop, closed on mobile.
  const [railOpen, setRailOpen] = React.useState<boolean | null>(null);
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

  React.useEffect(() => {
    editor
      .plugin(AuthoredPlugin)
      .api.setView({ intent: suggestOnly ? 'propose' : 'edit' });
  }, [editor, suggestOnly]);

  return (
    <UserDirectoryProvider initialUsers={DOC_SHARE_USERS}>
      <EditorRoot
        editor={editor}
        readOnly={!access.allowed || access.syncAccess === 'read'}
      >
        <div
          className="relative flex h-full min-h-[640px] flex-col bg-background"
          data-slot="doc-share-demo"
        >
          <header className="flex h-12 shrink-0 items-center gap-1.5 border-b px-3">
            <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
              {SPEC_TITLE}
            </h1>
            <NativeSelect
              aria-label="View as"
              onChange={(event) => {
                setStartValue(editor.read.value());
                setRole(event.target.value as DocShareStoredRole);
              }}
              size="sm"
              value={role}
            >
              {DOC_SHARE_PEOPLE.map((p) => (
                <NativeSelectOption key={p.role} value={p.role}>
                  {DOC_SHARE_ROLE_LABELS[p.role]} · {p.name.split(' ')[0]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <DocumentExportButton
              access={access}
              fileName="q4-security-launch-spec.txt"
              policy={doc.policy}
            />
            <Button
              onClick={() => setDialog('compare')}
              size="sm"
              variant="outline"
            >
              <GitCompareArrowsIcon />
              <span className="hidden sm:inline">Compare</span>
            </Button>
            <Button onClick={() => setDialog('share')} size="sm">
              Share
            </Button>
            <Button
              aria-label="Tasks and versions"
              onClick={() =>
                setRailOpen(
                  !(railOpen ?? matchMedia('(min-width: 768px)').matches)
                )
              }
              size="icon-sm"
              variant="ghost"
            >
              <Columns2Icon />
            </Button>
          </header>

          <div className="relative flex min-h-0 flex-1">
            <section className="flex min-w-0 flex-1 flex-col">
              <SuggestionReviewBar />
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
              <Tabs className="min-h-0 flex-1" defaultValue="tasks">
                <TabsList className="w-full">
                  <TabsTrigger value="tasks">Tasks</TabsTrigger>
                  <TabsTrigger value="versions">Versions</TabsTrigger>
                </TabsList>
                <TabsContent className="overflow-y-auto" value="tasks">
                  <CommentTasksPanel
                    actor={actor}
                    docId={docId}
                    members={doc.members}
                    nowMs={doc.nowMs}
                    onTasksChange={(tasks) => patch({ tasks })}
                    spaceId={spaceId}
                    tasks={doc.tasks}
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
                        editor.update.value.replace({ children });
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
