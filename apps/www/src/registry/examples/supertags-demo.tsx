'use client';

import { HashIcon, PlusIcon } from 'lucide-react';
import { createEditor, EditorRoot } from 'platejs/react';
import { type DocId, createWorkspace, parseDocId } from 'platejs/workspace';
import { createWorkspaceQueryStore } from 'platejs/workspace/query';
import * as React from 'react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  createSupertagDocValue,
  readSupertagRecord,
  SupertagBaseView,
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
} from '@/registry/examples/values/supertags-value';
import {
  type SupertagDocumentRecord,
  type SupertagScalarValue,
  type WorkspaceButtonDefinition,
  evaluateInlineFormula,
  parseSupertagBaseYaml,
  planWorkspaceButtonExecution,
} from '@/registry/lib/supertags-engine';

const PLUGINS = [...BasicNodesKit, ...SupertagsKit];
const REGISTRY = SUPERTAGS_DEMO_REGISTRY;
const ROLLUP = '=sum(#deal.amount where stage == "won")';
const NEW_PROJECT = SUPERTAGS_DEMO_BUTTONS[2];
const BASE_SPEC = parseSupertagBaseYaml(SUPERTAGS_DEMO_BASE_YAML).spec ?? {
  columns: [],
  filters: [],
  name: 'Workspace Objects',
  viewType: 'table',
};
const usd = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 0,
  notation: 'compact',
  style: 'currency',
});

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
  const rollup = evaluateInlineFormula(ROLLUP, { docs, registry: REGISTRY });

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
    if (target) patchDocSupertagProperty(target, field, value);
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
        initialValue: createSupertagDocValue(plan.createdDoc, 'Kickoff notes…'),
        summary: { title: plan.createdDoc.title },
      });
      setDocs(readDocs(runtime));
      setActiveId(id);
      return;
    }
    const { action } = button;
    const target = plan.nextTargetDoc && editorOf(plan.nextTargetDoc.docId);
    if (!plan.nextTargetDoc || !target) return;
    if (action.kind === 'addSupertag' || action.kind === 'removeSupertag') {
      toggleDocSupertag(target, action.tag, action.kind === 'addSupertag');
    } else if ('field' in action) {
      const value = plan.nextTargetDoc.properties[action.field] ?? null;
      patchDocSupertagProperty(target, action.field, value);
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
        <div className="flex h-184 flex-col overflow-hidden rounded-xl border border-border bg-background">
          <header className="flex min-h-11 flex-wrap items-center gap-1 border-b border-border px-2 py-1.5">
            <nav
              aria-label="Documents"
              className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
            >
              {docs.map((doc) => (
                <button
                  className="h-7 max-w-48 shrink-0 truncate rounded-md px-2.5 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-accent data-[state=active]:font-medium data-[state=active]:text-foreground"
                  data-state={doc.docId === activeId ? 'active' : 'idle'}
                  key={doc.docId}
                  onClick={() => openDoc(doc.docId)}
                  type="button"
                >
                  {doc.title}
                </button>
              ))}
            </nav>
            <span
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-emerald-500/10 px-2 font-mono text-xs text-emerald-700 tabular-nums dark:text-emerald-300"
              data-slot="workspace-rollup"
              title={ROLLUP}
            >
              <HashIcon className="size-3.5" />
              won ARR{' '}
              {typeof rollup.value === 'number'
                ? usd.format(rollup.value)
                : '—'}
            </span>
            <button
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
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

          <section className="flex min-h-0 flex-[2] flex-col">
            {activeDoc && (
              <SupertagPropertyBar
                className="border-b border-border px-5 py-2 sm:px-8"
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
                <EditorContainer className="min-h-0 flex-1">
                  <Editor
                    aria-label="Workspace document"
                    className="size-full px-5 pt-4 pb-8 text-sm leading-relaxed sm:px-8 [&_h1]:mt-0"
                    variant="none"
                  />
                </EditorContainer>
              </EditorRoot>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                Opening workspace…
              </div>
            )}
          </section>

          <SupertagBaseView
            activeDocId={activeId}
            className="flex-1 border-t border-border bg-muted/20"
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
