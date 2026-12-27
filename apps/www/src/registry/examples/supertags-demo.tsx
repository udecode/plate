'use client';

import {
  CheckIcon,
  ChevronsUpDownIcon,
  FileTextIcon,
  PlusIcon,
} from 'lucide-react';
import {
  type DocId,
  createWorkspace,
  parseDocId,
} from 'platejs/labs/workspace';
import { createWorkspaceQueryStore } from 'platejs/labs/workspace/query';
import {
  type SupertagDocumentRecord,
  type SupertagScalarValue,
  type WorkspaceButtonDefinition,
  parseSupertagBaseYaml,
  planWorkspaceButtonExecution,
} from 'platejs/labs/workspace/supertags';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import {
  createSupertagDocValue,
  readSupertagRecord,
  SupertagBaseView,
  SupertagPill,
  SupertagPropertyBar,
  SupertagsKit,
  SupertagsRuntimeProvider,
} from '@/registry/components/editor/supertags';
import {
  createSupertagWorkspaceProjection,
  patchDocSupertagProperty,
  toggleDocSupertag,
} from '@/registry/components/editor/supertags-plugin';

import {
  createSqliteWasmDriver,
  SUPERTAGS_DEMO_BASE_YAML,
  SUPERTAGS_DEMO_BUTTONS,
  SUPERTAGS_DEMO_DOCS,
  SUPERTAGS_DEMO_GENERATED_COLUMNS,
  SUPERTAGS_DEMO_REGISTRY,
} from './values/supertags-value';

const PLUGINS = [...BasicNodesKit, ...ListKit, ...SupertagsKit];
const REGISTRY = SUPERTAGS_DEMO_REGISTRY;
const NEW_PROJECT = SUPERTAGS_DEMO_BUTTONS[2];
const BASE_SPEC = parseSupertagBaseYaml(SUPERTAGS_DEMO_BASE_YAML).spec ?? {
  columns: [],
  filters: [],
  name: 'Sales Pipeline',
  viewType: 'table',
};

const boot = async () => {
  const store = await createWorkspaceQueryStore({
    driver: await createSqliteWasmDriver(),
    generatedColumns: SUPERTAGS_DEMO_GENERATED_COLUMNS,
    tokenizer: 'porter',
  });
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: PLUGINS }),
    projection: createSupertagWorkspaceProjection(REGISTRY),
  });
  for (const doc of SUPERTAGS_DEMO_DOCS) {
    workspace.create({
      id: doc.id,
      initialValue: doc.value,
      summary: doc.summary,
    });
  }
  await store.rebuild(workspace);
  const detach = store.attach(workspace, { reconcile: false });
  return { detach, store, workspace };
};

type Runtime = Awaited<ReturnType<typeof boot>>;

const readDocs = ({ workspace }: Runtime) =>
  workspace
    .list()
    .map((summary) =>
      readSupertagRecord(workspace.doc(summary.id).editor(), summary)
    );

export default function SupertagsDemo() {
  const [runtime, setRuntime] = React.useState<Runtime>();
  const [activeId, setActiveId] = React.useState<DocId>(
    SUPERTAGS_DEMO_DOCS[0].id
  );
  const [docs, setDocs] = React.useState<SupertagDocumentRecord[]>([]);
  const [filterTag, setFilterTag] = React.useState(BASE_SPEC.filterTag);
  const [switcherOpen, setSwitcherOpen] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const ready = boot();
    void ready.then((next) => {
      if (!active) return;
      setRuntime(next);
      setDocs(readDocs(next));
    });
    return () => {
      active = false;
      void ready.then(async ({ detach, store, workspace }) => {
        detach();
        await store.close();
        workspace.destroy();
      });
    };
  }, []);

  React.useEffect(() => {
    if (!runtime) return undefined;
    return runtime.workspace.subscribeDeltas(() => setDocs(readDocs(runtime)));
  }, [runtime]);

  const editorOf = (docId: string) => {
    const id = parseDocId(docId);
    return id ? runtime?.workspace.doc(id).editor() : null;
  };
  const editor = runtime?.workspace.doc(activeId).editor();
  const activeDoc = docs.find((doc) => doc.docId === activeId);

  const openDoc = (docId: string) => {
    const id = parseDocId(docId);
    if (id) setActiveId(id);
  };

  const patchCell = (
    docId: string,
    field: string,
    value: SupertagScalarValue
  ) => {
    const target = editorOf(docId);
    if (!target) return;
    patchDocSupertagProperty(target, field, value);
    if (field === 'stage' && value === 'won') {
      patchDocSupertagProperty(target, 'status', 'done');
    }
  };

  const runButton = (
    button: WorkspaceButtonDefinition,
    sourceDocId: string
  ) => {
    const sourceDoc = docs.find((doc) => doc.docId === sourceDocId);
    if (!runtime || !sourceDoc) return;
    const plan = planWorkspaceButtonExecution({
      button,
      contextDocs: docs,
      newDocId: `project-${docs.length + 1}`,
      registry: REGISTRY,
      sourceDoc,
    });
    if (!plan.ok) return;
    if (plan.createdDoc) {
      const id = parseDocId(plan.createdDoc.docId);
      if (!id) return;
      runtime.workspace.create({
        id,
        initialValue: createSupertagDocValue(
          plan.createdDoc,
          'Roll out workspace-wide instant search across customer accounts with sub-50ms query indexing and saved filter presets.',
          [
            {
              checked: false,
              text: 'Define relevance ranking criteria with Solutions Engineering',
            },
            {
              checked: false,
              text: 'Ship beta index toggle to 5 design-partner workspaces',
            },
            {
              checked: false,
              text: 'Review p95 latency telemetry before general rollout',
            },
          ]
        ),
        summary: { title: plan.createdDoc.title },
      });
      setDocs(readDocs(runtime));
      setActiveId(id);
      if (filterTag && filterTag !== 'entity' && filterTag !== 'project') {
        setFilterTag('project');
      }
      return;
    }
    const { action } = button;
    const target = plan.nextTargetDoc && editorOf(plan.nextTargetDoc.docId);
    if (!plan.nextTargetDoc || !target) return;
    if (action.kind === 'addSupertag' || action.kind === 'removeSupertag') {
      toggleDocSupertag(target, action.tag, action.kind === 'addSupertag');
    } else if ('field' in action) {
      const value = plan.nextTargetDoc.properties[action.field] ?? null;
      patchCell(plan.nextTargetDoc.docId, action.field, value);
    }
  };

  return (
    <SupertagsRuntimeProvider
      value={{
        activeDocId: activeId,
        docs,
        onRunButton: runButton,
        onSelectTag: setFilterTag,
        registry: REGISTRY,
      }}
    >
      <div className="mx-auto w-full max-w-6xl p-3 sm:p-4">
        <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-background sm:h-184">
          <header className="flex min-h-11 items-center justify-between gap-2 border-b border-border px-3 py-1.5">
            <Popover onOpenChange={setSwitcherOpen} open={switcherOpen}>
              <PopoverTrigger
                aria-label="Switch workspace document"
                className="flex h-7 max-w-full min-w-0 items-center gap-2 rounded-md px-2 text-xs font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              >
                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">
                  {activeDoc?.title ?? 'Opening workspace…'}
                </span>
                <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-72 max-w-[calc(100vw-2rem)] p-1"
              >
                <div className="max-h-72 overflow-y-auto">
                  {docs.map((doc) => {
                    const active = doc.docId === activeId;
                    return (
                      <button
                        className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:bg-accent data-[state=active]:bg-accent data-[state=active]:font-medium"
                        data-state={active ? 'active' : 'idle'}
                        key={doc.docId}
                        onClick={() => {
                          openDoc(doc.docId);
                          setSwitcherOpen(false);
                        }}
                        type="button"
                      >
                        <CheckIcon
                          className={`size-3.5 shrink-0 ${active ? '' : 'invisible'}`}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {doc.title}
                        </span>
                        {doc.supertags[0] && (
                          <SupertagPill
                            className="shrink-0"
                            registry={REGISTRY}
                            tag={doc.supertags[0]}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>

            <button
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              disabled={!activeDoc}
              onClick={() =>
                activeDoc && runButton(NEW_PROJECT, activeDoc.docId)
              }
              type="button"
            >
              <PlusIcon className="size-3.5" />
              New <span className="font-mono">#project</span>
            </button>
          </header>

          <section className="flex min-h-0 flex-col sm:flex-[1.25]">
            {activeDoc && (
              <SupertagPropertyBar
                className="border-b border-border px-3.5 py-2 sm:px-8"
                doc={activeDoc}
                onPatchProperty={(field, value) =>
                  patchCell(activeDoc.docId, field, value)
                }
                onToggleTag={(tag, present) => {
                  if (editor) toggleDocSupertag(editor, tag, present);
                }}
                registry={REGISTRY}
              />
            )}
            {editor ? (
              <EditorRoot editor={editor} key={activeId}>
                <EditorContainer className="min-h-0 sm:flex-1 sm:overflow-y-auto">
                  <Editor
                    aria-label="Workspace document"
                    className="min-h-full w-full px-3.5 pt-3.5 pb-4 text-sm leading-relaxed sm:px-8 [&_blockquote]:my-1.5 [&_blockquote]:text-xs [&_blockquote]:text-muted-foreground [&_h1]:mt-0 [&_h1]:text-2xl [&_h3]:mt-2.5 [&_h3]:mb-1 [&_h3]:text-sm"
                    variant="none"
                  />
                </EditorContainer>
              </EditorRoot>
            ) : (
              <div className="flex flex-1 items-center justify-center py-12 text-xs text-muted-foreground">
                Opening workspace…
              </div>
            )}
          </section>

          <SupertagBaseView
            activeDocId={activeId}
            className="border-t border-border bg-muted/20 sm:flex-1"
            docs={docs}
            filterTag={filterTag}
            generatedColumns={SUPERTAGS_DEMO_GENERATED_COLUMNS}
            onFilterTagChange={setFilterTag}
            onOpenDoc={openDoc}
            onPatchCell={patchCell}
            registry={REGISTRY}
            spec={BASE_SPEC}
          />
        </div>
      </div>
    </SupertagsRuntimeProvider>
  );
}
