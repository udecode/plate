'use client';

import { cn } from 'cn';
import { DiffIcon, Grid2X2Icon, PlusIcon } from 'lucide-react';
import { createEditor, EditorRoot } from 'platejs/react';
import {
  createPlateDocProjection,
  createWorkspace,
  type DocId,
  type WorkspaceDelta,
} from 'platejs/workspace';
import { createWorkspaceQueryStore } from 'platejs/workspace/query';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { WorkspaceQueryPalette } from '@/registry/components/editor/workspace-query-bar';
import {
  createSqliteWasmDriver,
  DELIVERABLE_STATUSES,
  deliverableRecords,
  DeliverablesPlugin,
  formatBudget,
  WORKSPACE_QUERY_AGGREGATE,
  WORKSPACE_QUERY_DOCS,
  WORKSPACE_QUERY_FACETS,
  WORKSPACE_QUERY_GENERATED_COLUMNS,
} from '@/registry/examples/values/workspace-query-value';

const PLUGINS = [...BasicNodesKit, ...ListKit, DeliverablesPlugin];

const STATUS_STYLES: Readonly<Record<string, string>> = {
  active: 'bg-sky-500/10 text-sky-700 ring-sky-500/30 dark:text-sky-300',
  'at-risk':
    'bg-amber-500/10 text-amber-800 ring-amber-500/30 dark:text-amber-300',
  shipped:
    'bg-emerald-500/10 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300',
};

const boot = async () => {
  const store = await createWorkspaceQueryStore({
    driver: await createSqliteWasmDriver(),
    generatedColumns: WORKSPACE_QUERY_GENERATED_COLUMNS,
    tokenizer: 'porter',
  });
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({ initialValue, plugins: PLUGINS }),
    projection: createPlateDocProjection(),
  });
  for (const doc of WORKSPACE_QUERY_DOCS) {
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

const readDeliverables = (runtime: Runtime, docId: DocId) => {
  const editor = runtime.workspace.doc(docId).editor();
  const seed = WORKSPACE_QUERY_DOCS.find((doc) => doc.id === docId);
  return (seed?.deliverableIds ?? []).flatMap((id) => {
    const data = editor?.read.records.get(deliverableRecords, id);
    return data ? [{ ...data, id }] : [];
  });
};

type DeliverableRow = ReturnType<typeof readDeliverables>[number];

const describeDelta = (delta: WorkspaceDelta) => {
  let ops = 0;
  let body = false;
  for (const entry of delta.entries) {
    if (entry.kind !== 'upsert') continue;
    body ||= entry.bodyChanged;
    if (entry.recordDelta.kind !== 'ops') continue;
    for (const set of Object.values(entry.recordDelta.ops)) {
      ops += Object.keys(set).length;
    }
  }
  const parts = [`${delta.entries.length} doc`];
  if (body) parts.push('FTS5 text');
  if (ops) parts.push(`${ops} record op`);
  return { label: parts.join(' · '), seq: delta.deltaSeq };
};

const nextStatus = (status: string) =>
  DELIVERABLE_STATUSES[
    (DELIVERABLE_STATUSES.indexOf(status) + 1) % DELIVERABLE_STATUSES.length
  ];

export default function WorkspaceQueryDemo() {
  const [runtime, setRuntime] = React.useState<Runtime>();
  const [activeId, setActiveId] = React.useState(WORKSPACE_QUERY_DOCS[0].id);
  const [deliverables, setDeliverables] = React.useState<DeliverableRow[]>([]);
  const [delta, setDelta] = React.useState<ReturnType<typeof describeDelta>>();

  React.useEffect(() => {
    let active = true;
    const ready = boot();
    void ready.then((next) => {
      if (!active) return;
      setRuntime(next);
      setDeliverables(readDeliverables(next, WORKSPACE_QUERY_DOCS[0].id));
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
    return runtime.workspace.subscribeDeltas((next) => {
      setDelta(describeDelta(next));
      setDeliverables(readDeliverables(runtime, activeId));
    });
  }, [runtime, activeId]);

  const editor = runtime?.workspace.doc(activeId).editor();
  const activeDoc = WORKSPACE_QUERY_DOCS.find((doc) => doc.id === activeId);

  const selectDoc = (docId: DocId) => {
    setActiveId(docId);
    if (runtime) setDeliverables(readDeliverables(runtime, docId));
  };

  const patch = (id: string, set: Partial<Omit<DeliverableRow, 'id'>>) =>
    editor?.update((tx) => tx.records.patch(deliverableRecords, id, { set }));

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col p-3 sm:p-4">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
        <header className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2">
          <Grid2X2Icon className="size-4 shrink-0 text-muted-foreground" />
          <h2 className="text-sm font-semibold tracking-tight">
            Northstar Cloud · Q4 Release
          </h2>
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {activeDoc?.summary.title}
          </span>
          <span
            className={cn(
              'ms-auto inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 font-mono text-[11px] tabular-nums',
              delta
                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'bg-muted text-muted-foreground'
            )}
            data-slot="workspace-delta"
            data-state={delta ? 'live' : 'idle'}
            key={delta?.seq}
            title="Last workspace delta streamed into SQLite"
          >
            <DiffIcon className="size-3.5" />
            {delta
              ? `O(Δ) #${delta.seq} · ${delta.label}`
              : 'O(Δ) · type to stream'}
          </span>
        </header>

        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 divide-y divide-border lg:grid-cols-[360px_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
          {runtime ? (
            <WorkspaceQueryPalette
              activeDocId={activeId}
              className="min-h-112 lg:h-full lg:min-h-152"
              facets={WORKSPACE_QUERY_FACETS}
              formatMetric={(_metric, value) =>
                typeof value === 'number' ? formatBudget(value) : '–'
              }
              onRebuild={() => runtime.store.rebuild(runtime.workspace)}
              onSelectDoc={selectDoc}
              pageSize={4}
              recordAggregate={WORKSPACE_QUERY_AGGREGATE}
              store={runtime.store}
            />
          ) : (
            <div className="flex min-h-112 items-center justify-center text-xs text-muted-foreground lg:h-full lg:min-h-152">
              Loading SQLite…
            </div>
          )}

          <section className="flex min-h-112 min-w-0 flex-col lg:h-full lg:min-h-152">
            {editor && (
              <EditorRoot editor={editor} key={activeId}>
                <EditorContainer className="min-h-0 flex-1">
                  <Editor
                    aria-label="Workspace document"
                    className="size-full px-5 pt-4 pb-8 text-sm leading-relaxed sm:px-8 [&_h1]:mt-0"
                    variant="none"
                  />
                </EditorContainer>
              </EditorRoot>
            )}
            <footer
              className="border-t border-border bg-muted/30 px-3 py-2"
              data-slot="workspace-deliverables"
            >
              <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">
                Deliverables · click a status to update the rollup
              </h3>
              <ul className="grid gap-1">
                {deliverables.map((item) => (
                  <li
                    className="flex min-w-0 items-center gap-2 text-xs"
                    key={item.id}
                  >
                    <button
                      aria-label={`Status ${item.status}, change status`}
                      className={cn(
                        'h-6 w-17 shrink-0 rounded-full text-center font-medium ring-1 transition-colors outline-none ring-inset focus-visible:ring-2 focus-visible:ring-ring',
                        STATUS_STYLES[item.status] ??
                          'bg-muted text-muted-foreground ring-border'
                      )}
                      data-state={item.status}
                      onClick={() =>
                        patch(item.id, { status: nextStatus(item.status) })
                      }
                      type="button"
                    >
                      {item.status}
                    </button>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {item.title}
                    </span>
                    <span className="hidden truncate text-muted-foreground sm:inline">
                      {item.owner}
                    </span>
                    <span className="w-12 text-right font-mono tabular-nums">
                      {formatBudget(item.budget)}
                    </span>
                    <Button
                      aria-label={`Add $10k to ${item.title}`}
                      onClick={() =>
                        patch(item.id, { budget: item.budget + 10 })
                      }
                      size="xs"
                      variant="ghost"
                    >
                      <PlusIcon />
                      10k
                    </Button>
                  </li>
                ))}
              </ul>
            </footer>
          </section>
        </div>
      </div>
    </div>
  );
}
