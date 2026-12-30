'use client';

import { cn } from 'cn';
import { DatabaseIcon, UploadIcon } from 'lucide-react';
import {
  type ElementNode,
  getPluginStore,
  isElementNode,
  valueOf,
} from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';

import * as blocks from './sql-notebook-blocks';
import { createNotebookController } from './sql-notebook-controller';
import { highlightMarkdown } from './sql-notebook-highlight';
import * as model from './sql-notebook-model';

const STATUS = {
  booting: ['bg-amber-500', 'Booting DuckDB', ''],
  offline: ['bg-rose-500', 'DuckDB', ' offline'],
  ready: ['bg-emerald-500', 'DuckDB', ''],
} as const;

export function SqlNotebookWorkbench() {
  const editor = useCreateEditor(blocks.NOTEBOOK_EDITOR, []);
  const ctrl = React.useMemo(() => createNotebookController(editor), [editor]);
  React.useEffect(() => ctrl.start(), [ctrl]);
  const store = getPluginStore(
    editor,
    blocks.SqlNotebookPlugin as typeof blocks.SqlNotebookPlugin & {
      readonly __store?: model.NotebookState;
    }
  );
  const ui = React.useSyncExternalStore(
    store.subscribe,
    () => blocks.allState(store.get()),
    () => blocks.allState(store.get())
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const isMarkdown = ui.viewMode === 'markdown';
  const children = valueOf(editor).children.filter(
    (node): node is ElementNode => isElementNode(node)
  );
  const markdown = isMarkdown ? model.toMarkdown(children, ui) : '';
  const [dotCls, engineName, engineState] = STATUS[ui.status];
  const openFile = ([file]: FileList) => {
    if (file) void ctrl.mount(file);
  };
  return (
    <div
      className="relative flex h-full min-h-0 w-full flex-col bg-background text-foreground"
      data-slot="sql-notebook"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        openFile(e.dataTransfer.files);
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/80 bg-background px-3.5 py-1.5 text-xs select-none sm:gap-x-3 sm:px-6 md:h-11 md:flex-nowrap md:py-0">
        <blocks.SegmentedChoices
          items={['parquet', 'csv']}
          label="Dataset"
          slot="sql-preset"
          text={{ csv: 'FY26 forecast', parquet: 'FY25 actuals' }}
          value={ui.dataset}
          onPick={(preset) => void ctrl.mount(preset)}
        />
        <span className="order-2 basis-full md:hidden" />
        <div
          aria-live="polite"
          className="flex min-w-0 flex-1 items-center gap-1.5 font-mono max-md:order-2"
          data-slot="sql-active-dataset"
        >
          <DatabaseIcon className="size-3.5 shrink-0 text-muted-foreground max-sm:hidden" />
          <MiddleTruncate>{ui.loading ?? ui.table.fileName}</MiddleTruncate>
          <span className="hidden shrink-0 text-muted-foreground tabular-nums lg:inline">
            {ui.loading
              ? 'loading…'
              : `as sales · ${model.formatCount(ui.table.rowCount)}${ui.dataset === 'custom' ? '' : ' generated'} rows`}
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
          <blocks.SegmentedChoices
            items={['notebook', 'markdown']}
            label="View"
            slot="sql-view"
            text={{ markdown: '.md', notebook: 'Notebook' }}
            value={ui.viewMode}
            onPick={(viewMode) => ctrl.patch({ viewMode })}
          />
        </div>
        <label
          className="relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 font-medium whitespace-nowrap shadow-xs focus-within:ring-[3px] focus-within:ring-ring/50 hover:bg-muted max-md:ml-auto"
          data-slot="sql-upload-trigger"
          title="Upload or drop a CSV or Parquet file"
        >
          <UploadIcon className="size-3.5" />
          Upload file
          <input
            accept=".csv,.tsv,.parquet"
            className="sr-only"
            data-slot="sql-file-input"
            type="file"
            onChange={(e) => {
              if (e.target.files) openFile(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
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
      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden sm:bg-muted/20 sm:px-3 sm:py-2">
        <div
          className={`${blocks.CARD_CLS} mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col max-sm:rounded-none max-sm:border-0 max-sm:shadow-none`}
        >
          {isMarkdown && (
            <>
              <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-3.5 py-2 font-mono text-xs text-muted-foreground sm:px-6">
                {ui.table.fileName.replace(/\.\w+$/, '.md')}
                <button
                  className={blocks.BTN_CLS}
                  type="button"
                  onClick={() => copyToClipboard(markdown)}
                >
                  {isCopied ? 'Copied' : 'Copy .md'}
                </button>
              </div>
              <pre
                className={`min-h-0 flex-1 overflow-auto px-3.5 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap sm:px-6 sm:py-3.5 ${blocks.NO_LIGATURES_CLS}`}
                data-slot="sql-markdown-source"
              >
                {highlightMarkdown(markdown)}
              </pre>
            </>
          )}
          <EditorRoot editor={editor}>
            <EditorFrame
              className={cn(
                'min-h-0 flex-1 overflow-y-auto',
                isMarkdown && 'hidden'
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
