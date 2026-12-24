'use client';

import { cn } from 'cn';
import { DatabaseIcon, UploadIcon } from 'lucide-react';
import {
  nodeText,
  childrenGet,
  nodesSet,
  pointsEnd,
  pointsStart,
  textDelete,
  textInsert,
  getPluginStore,
} from 'platejs';
import { EditorRoot, useCreateEditor, usePluginStore } from 'platejs/react';
import * as React from 'react';

import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import {
  BTN_CLS,
  CARD_CLS,
  highlightNotebookMarkdown,
  INITIAL_NOTEBOOK_DOC,
  type INITIAL_NOTEBOOK_STATE,
  NO_LIGATURES_CLS,
  SegmentedChoices,
  type SqlCellNode,
  SqlNotebookKit,
  SqlNotebookPlugin,
  type SqlNotebookState,
} from './sql-notebook-blocks';
import * as eng from './sql-notebook-engine';

export { toChartData } from './sql-notebook-engine';

type NotebookState = typeof INITIAL_NOTEBOOK_STATE;
/** The dot, then the label on either side of the `-WASM` that phones drop. */
const STATUS = {
  booting: ['bg-amber-500', 'Booting DuckDB', ''],
  offline: ['bg-rose-500', 'DuckDB', ' offline'],
  ready: ['bg-emerald-500', 'DuckDB', ''],
} as const;
const PRESET_OF: Record<string, eng.PresetDatasetId> = {
  csv: 'usage-billing',
  parquet: 'saas-revenue',
};
const DEFAULT_SOURCE: eng.DatasetSource = {
  kind: 'preset',
  presetId: 'saas-revenue',
  version: 1,
};

function createNotebookController(editor: ReturnType<typeof useCreateEditor>) {
  const store = getPluginStore(editor, SqlNotebookPlugin);
  const dag = eng.createNotebookCalcDag(
    1,
    eng.DEFAULT_NOTEBOOK_FILTERS,
    eng.DEFAULT_SQL_CELLS
  );
  let client: eng.DuckDbWasmClient | null = null;
  let desired = DEFAULT_SOURCE;
  let [mounted, seq, ver, mounting] = [0, 0, 1, false];
  const patch = (p: Partial<NotebookState>) => store.set(p);
  const fail = (what: string, e?: unknown, extra?: Partial<NotebookState>) =>
    patch({
      notice: e instanceof Error ? `${what} ${e.message}` : what,
      ...extra,
    });

  /** Prose this notebook wrote, by role. Text the reader edited no longer matches, so it stays. */
  const written = new Map<string, keyof eng.NotebookProse>();
  const remember = (prose: eng.NotebookProse) => {
    written.set(prose.title, 'title').set(prose.note, 'note');
  };
  remember(eng.notebookProse('saas-revenue', store.get('table').fileName));

  function writeDocument(
    prose: eng.NotebookProse,
    cells: readonly eng.NotebookCellSpec[] = []
  ) {
    const sqlById = new Map(cells.map((c) => [c.id, c.sql]));
    mounting = true;
    try {
      // Undo must not bring back prose or SQL that describes another dataset. Text edits, unlike
      // replaced children, also keep the reader's own undo steps valid.
      editor.update({ history: 'skip' }, (tx) => {
        childrenGet(editor).forEach((raw, i) => {
          const n = raw as SqlCellNode;
          const sql = sqlById.get(n.cellId);
          if (sql !== undefined && sql !== n.sql) {
            nodesSet(tx, { sql }, { at: [i] });
          }
          const text = nodeText(n);
          const role = written.get(text);
          if (!role || prose[role] === text) return;
          const start = pointsStart(editor, [i]);
          const end = pointsEnd(editor, [i]);
          if (!start || !end) return;
          textDelete(tx, { at: { anchor: start, focus: end } });
          textInsert(tx, prose[role], { at: start });
        });
      });
    } finally {
      mounting = false;
    }
    remember(prose);
  }

  async function run(runSeq: number, force?: readonly string[] | true) {
    const cells = (childrenGet(editor) as SqlCellNode[])
      .filter((n) => n?.type === 'sqlQueryCell')
      .map((n) => ({ id: n.cellId, sql: n.sql }));
    const filters = store.get('filters');
    const byId = new Map(cells.map((c) => [c.id, c]));
    const { changedCellIds } = dag.sync(cells, filters, mounted || 1);
    const ids = force === true ? [...byId.keys()] : (force ?? changedCellIds);
    for (const id of ids) {
      if (seq !== runSeq) return;
      const cell = byId.get(id);
      if (!cell) continue;
      const v = client ? null : eng.validateNotebookSql(cell.sql);
      const res = client
        ? await client.query(cell.sql, filters)
        : v && !v.ok
          ? eng.createSqlError(v.message, v.code)
          : null;
      if (res && seq === runSeq) {
        patch({
          results: { ...store.get('results'), [id]: res },
          summary: dag.setCellResult(id, res),
        });
      }
    }
  }

  async function mount(source: eng.DatasetSource) {
    const previous = store.get('preset');
    const preset = source.kind === 'preset' ? source.presetId : 'custom';
    if (!client) {
      if (source.kind === 'preset') {
        const table = eng.createPresetTableMeta(source.presetId);
        writeDocument(eng.notebookProse(preset, table.fileName));
        patch({ notice: null, preset, table });
      } else if (store.get('status') === 'offline') {
        fail(`DuckDB-WASM is offline, so ${source.fileName} cannot open.`);
        return;
      } else {
        const table = { ...store.get('table'), fileName: source.fileName };
        patch({ preset, table });
      }
      desired = source;
      return;
    }
    patch({ preset });
    seq += 1;
    const runSeq = seq;
    try {
      const meta = await client.mount(source);
      if (seq !== runSeq) return;
      mounted = source.version;
      writeDocument(
        eng.notebookProse(preset, meta.fileName),
        eng.buildCellsForSchema(meta.columns)
      );
      const reset =
        source.version > 1 && source.kind !== 'preset'
          ? { filters: eng.DEFAULT_NOTEBOOK_FILTERS }
          : {};
      patch({ ...reset, table: meta });
      await run(runSeq, true);
      if (seq !== runSeq) return;
      patch({
        notice: null,
        status: 'ready',
      });
    } catch (error) {
      if (seq !== runSeq) return;
      // A file queued during boot can fail before any table exists to fall back on.
      if (!mounted && source.kind !== 'preset') await mount(DEFAULT_SOURCE);
      else patch({ preset: previous });
      const name = source.kind === 'preset' ? preset : source.fileName;
      fail(`Could not open ${name}.`, error, { status: 'ready' });
    }
  }

  const ctrl = {
    ingestFile: async (file: File) => {
      try {
        const bytes = file.name.toLowerCase().endsWith('.parquet')
          ? new Uint8Array(await file.arrayBuffer())
          : null;
        if (bytes && !eng.isParquetHeader(bytes)) {
          fail(`${file.name} needs a valid PAR1 Parquet header.`);
          return;
        }
        ver += 1;
        void mount(
          bytes
            ? { bytes, fileName: file.name, kind: 'parquet', version: ver }
            : {
                fileName: file.name,
                kind: 'csv',
                text: await file.text(),
                version: ver,
              }
        );
      } catch (error) {
        fail(`Could not read ${file.name}.`, error);
      }
    },
    loadPreset: (presetId: eng.PresetDatasetId) => {
      ver += 1;
      void mount({ kind: 'preset', presetId, version: ver });
    },
    patch,
    runCell: (cellId: string, sql: string) => {
      const i = childrenGet(editor).findIndex(
        (n) => (n as SqlCellNode).cellId === cellId
      );
      if (i !== -1 && (childrenGet(editor)[i] as SqlCellNode).sql !== sql) {
        editor.update((tx) => nodesSet(tx, { sql }, { at: [i] }));
      } else {
        seq += 1;
        void run(seq, [cellId]);
      }
    },
    setFilters: (p: Partial<eng.NotebookFilters>) => {
      patch({ filters: { ...store.get('filters'), ...p } });
      seq += 1;
      void run(seq);
    },
    start: () => {
      let dead = false;
      patch({ ctrl });
      const unsub = editor.subscribeCommit(() => {
        if (mounting) return;
        seq += 1;
        void run(seq);
      });
      void eng.bootDuckDbWasmClient().then(
        (c) => {
          if (dead) return void c.dispose();
          client = c;
          void mount(desired);
          return undefined;
        },
        (error: unknown) => {
          if (dead) return;
          fail('DuckDB-WASM failed to start.', error, { status: 'offline' });
        }
      );
      return () => {
        dead = true;
        unsub();
        void client?.dispose();
        client = null;
      };
    },
  };
  return ctrl;
}

export function SqlNotebookWorkbench({ className }: { className?: string }) {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const editor = useCreateEditor(
    {
      initialValue: structuredClone(INITIAL_NOTEBOOK_DOC),
      plugins: SqlNotebookKit,
    },
    []
  );
  const ctrl = React.useMemo(() => createNotebookController(editor), [editor]);
  React.useEffect(() => ctrl.start(), [ctrl]);
  const ui = usePluginStore(
    editor,
    SqlNotebookPlugin,
    (s: SqlNotebookState) => s
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const md =
    ui.viewMode === 'markdown'
      ? eng.serializeNotebookMarkdown(childrenGet(editor), ui)
      : '';
  const [dotCls, engineName, engineState] = STATUS[ui.status];
  const isQueued = ui.preset === 'custom' && ui.status !== 'ready';
  const onFile = (f?: File) => {
    if (f) void ctrl.ingestFile(f);
  };
  return (
    <div
      className={cn(
        'relative flex h-full min-h-0 w-full flex-col bg-background text-foreground',
        className
      )}
      data-slot="sql-notebook"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        onFile(e.dataTransfer.files?.[0]);
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/80 bg-background px-3.5 py-1.5 text-xs select-none sm:gap-x-3 sm:px-6 md:h-11 md:flex-nowrap md:py-0">
        <SegmentedChoices
          items={{ parquet: 'FY25 actuals', csv: 'FY26 forecast' }}
          label="Dataset"
          pfx="sql-preset-"
          val={
            Object.keys(PRESET_OF).find((k) => PRESET_OF[k] === ui.preset) ?? ''
          }
          onPick={(v) => ctrl.loadPreset(PRESET_OF[v])}
        />
        <span className="order-2 basis-full md:hidden" />
        <div
          aria-live="polite"
          className="flex min-w-0 flex-1 items-center gap-1.5 max-md:order-2"
          data-slot="sql-active-dataset"
        >
          <DatabaseIcon className="size-3.5 shrink-0 text-muted-foreground max-sm:hidden" />
          <MiddleTruncate className="font-mono">
            {ui.table.fileName}
          </MiddleTruncate>
          <span className="hidden shrink-0 font-mono text-muted-foreground tabular-nums lg:inline">
            {isQueued
              ? 'waiting for DuckDB-WASM'
              : `as sales · ${ui.table.rowCount.toLocaleString('en-US')} rows`}
          </span>
        </div>
        <span
          className="inline-flex shrink-0 items-center gap-1.5 font-medium whitespace-nowrap text-muted-foreground max-md:order-2"
          data-slot="sql-engine-badge"
        >
          <span className={cn('size-1.5 rounded-full', dotCls)} />
          <span>
            {engineName}
            <span className="max-sm:hidden">-WASM</span>
            {engineState}
          </span>
        </span>
        <div className="flex max-md:order-2">
          <SegmentedChoices
            items={{ notebook: 'Notebook', markdown: '.md' }}
            label="View"
            pfx="sql-view-"
            val={ui.viewMode}
            onPick={(v) =>
              ctrl.patch({ viewMode: v as NotebookState['viewMode'] })
            }
          />
        </div>
        <button
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 font-medium whitespace-nowrap text-foreground shadow-xs outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:ml-auto"
          data-slot="sql-upload-trigger"
          title="Upload or drop a CSV or Parquet file"
          type="button"
          onClick={() => fileRef.current?.click()}
        >
          <UploadIcon className="size-3.5" />
          Upload file
        </button>
        <input
          ref={fileRef}
          accept=".csv,.tsv,.parquet"
          aria-label="Upload CSV or Parquet file"
          className="hidden"
          data-slot="sql-file-input"
          type="file"
          onChange={(e) => {
            onFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </header>
      {ui.notice && (
        <div
          className="flex shrink-0 items-center justify-between border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-700 dark:text-rose-300"
          data-slot="sql-drop-notice"
          role="alert"
        >
          <span className="truncate">{ui.notice}</span>
          <button
            className="ml-3 shrink-0 underline opacity-75 hover:opacity-100"
            type="button"
            onClick={() => ctrl.patch({ notice: null })}
          >
            Dismiss
          </button>
        </div>
      )}
      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background p-0 sm:bg-muted/20 sm:px-3 sm:py-2">
        <div
          className={cn(
            'mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col',
            CARD_CLS,
            'max-sm:rounded-none max-sm:border-0 max-sm:shadow-none'
          )}
        >
          {ui.viewMode === 'markdown' && (
            <div
              className="flex min-h-0 flex-1 flex-col"
              data-slot="sql-markdown-pane"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-3.5 py-2 text-xs sm:px-6">
                <span className="font-mono text-muted-foreground">
                  {eng.markdownFileName(ui.preset, ui.table.fileName)}
                </span>
                <button
                  className={BTN_CLS}
                  type="button"
                  onClick={() => copyToClipboard(md)}
                >
                  {isCopied ? 'Copied' : 'Copy .md'}
                </button>
              </div>
              <pre
                className={cn(
                  'min-h-0 flex-1 overflow-auto px-3.5 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap sm:px-6 sm:py-3.5',
                  NO_LIGATURES_CLS
                )}
                data-slot="sql-markdown-source"
              >
                {highlightNotebookMarkdown(md)}
              </pre>
            </div>
          )}
          <EditorRoot editor={editor}>
            <EditorFrame
              className={cn(
                'min-h-0 flex-1 overflow-y-auto',
                ui.viewMode !== 'notebook' && 'hidden'
              )}
            >
              <EditorContainer className="h-auto min-h-full">
                <Editor
                  aria-label="SQL in Markdown BI Notebook"
                  className="px-3.5 py-2.5 text-sm leading-relaxed sm:px-6 sm:py-3.5 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight sm:[&_h1]:text-2xl [&_h1:first-child]:mt-0"
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </div>
      </main>
    </div>
  );
}
