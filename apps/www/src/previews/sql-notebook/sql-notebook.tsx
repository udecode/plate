'use client';

import { cn } from 'cn';
import { DatabaseIcon, UploadIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor, usePluginStore } from 'platejs/react';
import * as React from 'react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import {
  BTN_CLS,
  CARD_CLS,
  INITIAL_NOTEBOOK_DOC,
  type INITIAL_NOTEBOOK_STATE,
  SegmentedChoices,
  type SqlCellNode,
  SqlNotebookKit,
  SqlNotebookPlugin,
} from './sql-notebook-blocks';
import * as eng from './sql-notebook-engine';

export { toChartData } from './sql-notebook-engine';

type NotebookState = typeof INITIAL_NOTEBOOK_STATE;
const PILL =
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-medium whitespace-nowrap';
const STATUS = {
  booting: ['bg-amber-500', 'Booting DuckDB'],
  offline: ['bg-rose-500', 'DuckDB offline'],
  ready: ['bg-emerald-500', 'DuckDB-WASM'],
} as const;
const PRESETS = [
  ['saas-revenue', '50k Parquet', 'sql-preset-parquet'],
  ['usage-billing', '50k CSV', 'sql-preset-csv'],
] as const;

function createNotebookController(editor: ReturnType<typeof useCreateEditor>) {
  const { store } = editor.plugin(SqlNotebookPlugin);
  const dag = eng.createNotebookCalcDag(
    1,
    eng.DEFAULT_NOTEBOOK_FILTERS,
    eng.DEFAULT_SQL_CELLS
  );
  let client: eng.DuckDbWasmClient | null = null;
  let desired: eng.DatasetSource = {
    kind: 'preset',
    presetId: 'saas-revenue',
    version: 1,
  };
  let [mounted, seq, ver, mounting] = [0, 0, 1, false];
  const patch = (p: Partial<NotebookState>) => store.set(p);
  const note = (text: string, err = false, extra?: Partial<NotebookState>) =>
    patch({ notice: [err, text], ...extra });
  const errOf = (e: unknown, fb: string) =>
    e instanceof Error ? e.message : fb;

  async function run(runSeq: number, force?: readonly string[] | true) {
    const cells = (editor.read.children() as SqlCellNode[])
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
    desired = source;
    const preset = source.kind === 'preset' ? source.presetId : 'custom';
    if (!client) {
      if (source.kind === 'preset') {
        patch({ preset, table: eng.createPresetTableMeta(source.presetId) });
      } else {
        note(`Queued ${source.fileName}`, false, { preset });
      }
      return;
    }
    patch({ preset });
    seq += 1;
    const [t0, runSeq] = [performance.now(), seq];
    try {
      const meta = await client.mount(source);
      if (seq !== runSeq) return;
      mounted = source.version;
      const byId = new Map(
        eng.buildCellsForSchema(meta.columns).map((c) => [c.id, c])
      );
      mounting = true;
      try {
        editor.update((tx) => {
          editor.read.children().forEach((raw, i) => {
            const n = raw as SqlCellNode;
            const u =
              n.type === 'sqlQueryCell' ? byId.get(n.cellId) : undefined;
            if (u && n.sql !== u.sql) tx.nodes.set({ sql: u.sql }, { at: [i] });
          });
        });
      } finally {
        mounting = false;
      }
      const reset =
        source.version > 1 ? { filters: eng.DEFAULT_NOTEBOOK_FILTERS } : {};
      patch({ ...reset, table: meta });
      await run(runSeq, true);
      if (seq !== runSeq) return;
      const ms = Math.max(0.5, Number((performance.now() - t0).toFixed(1)));
      if (source.version > 1) {
        note(
          `Mounted ${meta.fileName} · ${meta.rowCount.toLocaleString('en-US')} rows in ${ms} ms`,
          false,
          { status: 'ready' }
        );
      } else {
        patch({ status: 'ready' });
      }
    } catch (error) {
      if (seq === runSeq) note(errOf(error, 'Could not mount dataset.'), true);
    }
  }

  const ctrl = {
    ingestFile: async (file: File) => {
      try {
        const bytes = file.name.toLowerCase().endsWith('.parquet')
          ? new Uint8Array(await file.arrayBuffer())
          : null;
        if (bytes && !eng.isParquetHeader(bytes)) {
          note(`${file.name} needs a valid PAR1 Parquet header.`, true);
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
        note(errOf(error, `Could not read ${file.name}.`), true);
      }
    },
    loadPreset: (presetId: eng.PresetDatasetId) => {
      ver += 1;
      void mount({ kind: 'preset', presetId, version: ver });
    },
    patch,
    runCell: (cellId: string, sql: string) => {
      const i = editor.read
        .children()
        .findIndex((n) => (n as SqlCellNode).cellId === cellId);
      if (i !== -1 && (editor.read.children()[i] as SqlCellNode).sql !== sql) {
        editor.update((tx) => tx.nodes.set({ sql }, { at: [i] }));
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
          if (!dead) {
            note(
              `DuckDB-WASM failed: ${errOf(error, 'worker unavailable')}`,
              true,
              {
                status: 'offline',
              }
            );
          }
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
  const ui = usePluginStore(editor, SqlNotebookPlugin, (s) => s);
  const md =
    ui.viewMode === 'markdown'
      ? eng.serializeNotebookMarkdown(
          editor.read.children(),
          ui.table,
          ui.filters,
          ui.summary
        )
      : '';
  const [dotCls, engineLabel] = STATUS[ui.status];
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
      <header className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-b border-border/80 bg-background/95 px-3 py-1 select-none md:flex md:h-11 md:py-0">
        <div
          className={cn(
            PILL,
            'max-w-full min-w-0 shrink justify-self-start border-border/80 bg-muted/40'
          )}
          data-slot="sql-active-dataset"
        >
          <DatabaseIcon className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
          <MiddleTruncate className="max-w-[200px] font-mono">
            {ui.table.fileName}
          </MiddleTruncate>
          <span className="hidden shrink-0 pl-1 font-mono text-muted-foreground tabular-nums lg:inline">
            {ui.table.rowCount.toLocaleString('en-US')} rows ·{' '}
            {eng.formatBytes(ui.table.fileSizeBytes)}
          </span>
        </div>
        <div className="order-last col-span-2 -mx-3 -my-1 no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto px-3 py-1 sm:gap-1.5 md:order-none md:mx-0 md:flex-1 md:px-1">
          {PRESETS.map(([id, label, slot]) => (
            <button
              key={id}
              className={cn(
                PILL,
                ui.preset === id
                  ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                  : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
              )}
              data-slot={slot}
              type="button"
              onClick={() => ctrl.loadPreset(id)}
            >
              {label}
            </button>
          ))}
          <button
            className={`${PILL} border-dashed border-border text-muted-foreground hover:text-foreground`}
            data-slot="sql-upload-trigger"
            type="button"
            onClick={() => fileRef.current?.click()}
          >
            <UploadIcon className="size-3" />
            Drop file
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
          <span
            className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground"
            data-slot="sql-engine-badge"
          >
            <span className={cn('size-1.5 rounded-full', dotCls)} />
            {engineLabel}
          </span>
        </div>
        <SegmentedChoices
          items={{ notebook: 'Notebook', markdown: '.md' }}
          pfx="sql-view-"
          val={ui.viewMode}
          onPick={(v) =>
            ctrl.patch({ viewMode: v as NotebookState['viewMode'] })
          }
        />
      </header>
      {ui.notice && (
        <div
          className={cn(
            'flex shrink-0 items-center justify-between border-b px-3 py-1.5 text-xs',
            ui.notice[0]
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              : 'border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200'
          )}
          data-slot="sql-drop-notice"
        >
          <span className="truncate font-mono">{ui.notice[1]}</span>
          <button
            className="ml-3 shrink-0 underline opacity-75 hover:opacity-100"
            type="button"
            onClick={() => ctrl.patch({ notice: null })}
          >
            Dismiss
          </button>
        </div>
      )}
      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 px-3 py-2.5">
        <div
          className={cn(
            'mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col',
            CARD_CLS
          )}
        >
          {ui.viewMode === 'markdown' && (
            <div
              className="flex min-h-0 flex-1 flex-col"
              data-slot="sql-markdown-pane"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-4 py-2 text-xs">
                <span className="font-mono text-muted-foreground">
                  q4-revenue-notebook.md
                </span>
                <button
                  className={BTN_CLS}
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(md);
                    ctrl.patch({ notice: [false, 'Copied Markdown.'] });
                  }}
                >
                  Copy .md
                </button>
              </div>
              <pre
                className="min-h-0 flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap"
                data-slot="sql-markdown-source"
              >
                {md}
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
                  className="px-5 py-3 text-sm leading-relaxed sm:px-6 sm:py-3.5 [&_h1:first-child]:mt-0"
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
