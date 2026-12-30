'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  FileTextIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { DocumentJSON } from 'platejs';
import { byId, elementOf, hasEdits, point, select, valueOf } from 'platejs';
import { focusEditor, scrollEditorIntoView } from 'platejs/dom';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import {
  type ReferenceWorkspaceDocument,
  BacklinksPanel,
  createReferenceWorkspaceStore,
  ReferenceKit,
  ReferenceWorkspaceProvider,
} from '@/registry/components/editor/reference';

import {
  countDriftedCitations,
  extractDemoBlocks,
  INITIAL_WORKSPACE_DOCS,
  linkUnlinkedMention,
  toggleClauseFourRevision,
} from './values/reference-value';

const ReferenceDemoKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...ReferenceKit,
];

function DocumentEditor({
  doc,
  focusBlockId,
  focusSeq,
  onChange,
}: {
  doc: ReferenceWorkspaceDocument;
  focusBlockId?: string;
  focusSeq: number;
  onChange: (value: DocumentJSON) => void;
}) {
  const editor = useCreateEditor({
    initialValue: doc.document.children,
    plugins: ReferenceDemoKit,
  });

  // Backlink clicks land the caret on the citing block.
  React.useEffect(() => {
    if (!focusBlockId || focusSeq === 0) return undefined;
    const key = byId(editor, focusBlockId);
    const block = key ? elementOf(editor, key) : null;
    if (!block) return undefined;
    const start = point(block.start, block.root);
    editor.update((tx) => {
      select(tx, start);
    });
    focusEditor(editor);
    void scrollEditorIntoView(editor, start);
    return undefined;
  }, [editor, focusBlockId, focusSeq]);

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (hasEdits(receipt)) onChange(valueOf(editor));
      }),
    [editor, onChange]
  );

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-auto max-h-none flex-none @2xl:h-full @2xl:max-h-full @2xl:min-h-0 @2xl:flex-1 [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold">
        <EditorContainer className="flex-none overflow-visible @2xl:min-h-0 @2xl:flex-1 @2xl:overflow-y-auto">
          <Editor
            aria-label={doc.title}
            className="px-6 pt-2 pb-6 text-sm leading-relaxed"
            placeholder="Type [[ to cite another document or clause…"
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export default function ReferenceDemo() {
  const [store] = React.useState(() =>
    createReferenceWorkspaceStore(INITIAL_WORKSPACE_DOCS)
  );
  const docs = React.useSyncExternalStore(
    store.subscribe,
    store.listDocuments,
    store.listDocuments
  );
  const [activeId, setActiveId] = React.useState('doc-arch-spec');
  const [focus, setFocus] = React.useState<{
    blockId: string;
    docId: string;
    seq: number;
  } | null>(null);

  const activeDoc = docs.find((doc) => doc.id === activeId) ?? docs[0];
  const policy = docs.find((doc) => doc.id === 'doc-security-policy');
  const policyRevision = policy?.revision ?? 'v1';
  const isRevised = policyRevision === 'v2';
  const driftedCount = countDriftedCitations(docs);

  if (!activeDoc) return null;

  const toggleClauseFour = () => {
    if (policy) store.setDocument(toggleClauseFourRevision(policy));
  };

  return (
    <ReferenceWorkspaceProvider
      currentDocumentId={activeDoc.id}
      store={store}
      onNavigate={(docId, blockId) => {
        setActiveId(docId);
        setFocus((prev) =>
          blockId ? { blockId, docId, seq: (prev?.seq ?? 0) + 1 } : null
        );
      }}
    >
      <div
        className="@container mx-auto flex w-full max-w-5xl flex-col overflow-y-auto p-3 sm:p-4"
        data-slot="reference-demo"
      >
        <div className="flex shrink-0 flex-col overflow-hidden rounded-xl border bg-background shadow-xs @2xl:min-h-0 @2xl:flex-1">
          <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
            <div
              aria-label="Workspace documents"
              className="flex items-center gap-0.5 rounded-lg bg-muted/70 p-0.5"
              role="tablist"
            >
              {docs.map((doc) => (
                <button
                  key={doc.id}
                  aria-selected={doc.id === activeDoc.id}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs @3xl:px-2.5"
                  role="tab"
                  type="button"
                  onClick={() => setActiveId(doc.id)}
                >
                  <FileTextIcon className="hidden size-3.5 @3xl:block" />
                  {doc.title || 'Untitled'}
                </button>
              ))}
            </div>

            <div className="ms-auto flex items-center gap-2">
              <span
                aria-live="polite"
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-full border bg-background px-2.5 text-xs font-medium text-muted-foreground tabular-nums [&>svg]:size-3.5',
                  driftedCount > 0 &&
                    'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300',
                  driftedCount === 0 &&
                    isRevised &&
                    'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                )}
                data-slot="citation-status"
                data-state={driftedCount > 0 ? 'drifted' : 'synced'}
              >
                {driftedCount > 0 ? (
                  <>
                    <TriangleAlertIcon />
                    {driftedCount} drifted
                  </>
                ) : (
                  <>
                    <CheckIcon />
                    <span>
                      <span className="hidden @3xl:inline">Policy </span>
                      {policyRevision} · Synced
                    </span>
                  </>
                )}
              </span>
              <Button
                className="rounded-full px-3.5"
                size="sm"
                variant={isRevised ? 'outline' : 'default'}
                onClick={toggleClauseFour}
              >
                {isRevised ? <RotateCcwIcon /> : <RefreshCwIcon />}
                {isRevised ? 'Revert Clause 4' : 'Update Clause 4'}
              </Button>
            </div>
          </div>

          <div className="grid @2xl:min-h-0 @2xl:flex-1 @2xl:grid-cols-[minmax(0,1fr)_228px] @4xl:grid-cols-[minmax(0,1fr)_256px]">
            <div className="flex min-w-0 flex-col @2xl:min-h-[380px] in-data-[block-preview]:@2xl:min-h-0">
              <div className="px-4.5 pt-5">
                <input
                  aria-label="Document title"
                  className="w-full rounded-md bg-transparent px-1.5 py-0.5 text-2xl font-bold tracking-tight text-foreground transition-colors outline-none placeholder:text-muted-foreground hover:bg-muted/50 focus-visible:bg-muted/50"
                  placeholder="Untitled"
                  type="text"
                  value={activeDoc.title}
                  onChange={(event) =>
                    store.renameDocument(activeDoc.id, event.target.value)
                  }
                />
              </div>
              <DocumentEditor
                // Remount when Clause 4 changes underneath the open document.
                key={`${activeDoc.id}:${activeDoc.revision}`}
                doc={activeDoc}
                focusBlockId={
                  focus?.docId === activeDoc.id ? focus.blockId : undefined
                }
                focusSeq={focus?.docId === activeDoc.id ? focus.seq : 0}
                onChange={(document) => {
                  const latest = store.getDocument(activeDoc.id) ?? activeDoc;
                  store.setDocument({
                    ...latest,
                    blocks: extractDemoBlocks(document),
                    document,
                  });
                }}
              />
            </div>

            <BacklinksPanel
              className="rounded-none border-0 border-t bg-muted/20 @2xl:overflow-y-auto @2xl:border-t-0 @2xl:border-l"
              documentId={activeDoc.id}
              onLinkMention={(mention) => {
                const source = store.getDocument(mention.sourceDocumentId);
                const next =
                  source && linkUnlinkedMention(source, mention, activeDoc);
                if (next) store.setDocument(next);
              }}
            />
          </div>
        </div>
      </div>
    </ReferenceWorkspaceProvider>
  );
}
